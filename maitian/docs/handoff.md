## 2026-12-10 任务结束后清理 X 专用浏览器里的任务页面

问题：被取消/被杀掉的任务没跑到 `finally`，X 专用浏览器里留下编辑页、搜索页、回复页窗口，一天下来同一个 Chrome 进程里堆出好几个窗口（实测 9336 Peanut 3 个窗口、9337 Suki 1 个窗口 6 个标签）。浏览器进程上限本来只有 2 个（每账号一个），多出来的是页面。

改动：
- 新增 `src/x-page-owners.mjs`：建任务页时把创建进程登记到 `%TEMP%\dsh-x-pages\<targetId>.json`，页面关掉就销登记；`closeDeadXPages` 只关创建进程已退出的页面，常驻启动页（不登记）和活进程的页面不动，单页关不掉记进 `failed` 继续处理其余页面。
- `src/x-shared-browser.mjs`、`src/x-draft-editor.mjs`：新建操作页/编辑页时登记；正常关闭时销登记；交给人工核对的窗口（`handedOff`）销登记、不参与自动清理。
- `unified.mjs`：收到 `/scheduler/v1/runs/<id>/result` 且存在登记时调用 `sweepXPages`，连上正在监听的 9336/9337 关掉死进程留下的页面，日志写 `X 陈旧页面已清理：<key> N 个`。
- `.local/suki-greeting/tick.mjs`：`openAccount` 开的页面同样登记、关闭时销登记；插件已重登记（摘要 `85df9267ce5d90b87c257f7f94ec9cf07d05781c5cdbfbf665498280c90c1337`）。

验证：
- 新增 `scripts/x-page-owners-selftest.mjs` 通过：活进程页保留、常驻页不动、未登记页不动、已关页面销登记、单个页面关不掉不中断其余。
- platform-rules、prep-status、l1-web、x-shared-accounts、x-resident-browser、x-multi-account、comment-browser、x-editor-readback、x-publication-proof 通过。
- 正式 8787 重启到 PID 39084（`/`、`/agents/` 200，`/api/integration/health` ok:true，scheduler 挂在同端口）。
- 真实浏览器验收：经工作台服务拉起 9336（PID 20432），另开一个任务窗口并把登记写成已退出进程，再向 `/scheduler/v1/runs/999999/result` 发一次请求（返回 401 也会触发收尾）→ 12 秒内该窗口被关闭、登记清除、常驻 `about:blank` 保留；服务日志出现「X 陈旧页面已清理：peanut 1 个」。测试完关闭测试浏览器，9336/9337 现均未运行。

未完成与已知：
- `scripts/prep-columns-selftest.mjs` 有一条既有断言不匹配（期望 `/已存在/`，实际「本账户类型已有同名栏目」），本轮未改这些文件，未修。
- Suki 造型/热帖等流程自己 `closeOwned` 的页面仍未登记，只有打招呼这一条纳入了自动清理。
- 真实的「被杀轮次」场景要等 12-11 07:00 之后才会出现，届时核对日志里的清理记录。

## 2026-12-10 X 新版草稿与图文路径

同日补验：新版挂图后点左上角关闭只出现「放弃」，点右上角「草稿」会显示「保存帖子？」。Peanut 一图草稿已保存并同编号重开。麦田已接入该原生入口。[图文补验记录](../../evidence/x-frontend-20261210/验收.md#2026-12-10-图文实际入箱补验)。

Codex 复核 736d997、2ab9dd5、9e53e96、df90ced。已查实新版透明行按钮和重开 `draft_tweet_id` 路由，修复按行定位、同稿读回和读取查重历史。图文预填已读回，挂图后平台仅提供「放弃」的实际限制单独记录。正式服务与清理结果见 [本轮验收](../../evidence/x-frontend-20261210/验收.md)。

## 2026-12-09 残留 X 编辑页反复挡住存草稿

Suki 存草稿当天四次报 `X_EDITOR_OCCUPIED`（10:50、12:13、14:29、16:31），每次都是专用 Chrome 里留着上一次没关掉的 `/compose/post` 页。页面来自失败或被杀掉的填写/回复轮次，之前只能人工逐个关。

改动（`src/x-draft-editor.mjs`）：
- 编辑页占用时先读页里的字：空的（`tweetTextarea_0` 无内容）直接关掉再填；有字或读不到的照旧停下等人核对，错误码不变。
- 读页时先 `Runtime.enable` 再 `Runtime.evaluate`（之前扁平会话读不到，空页被当成有内容）。读取结果写进 `x-editor.json` 的 `editorChecks`。
- 「旧标签集合已变化」这条守卫跳过本次主动关掉的空页，否则关完必然误报 unknown。

验证：三组自测通过；正式 8787（PID 32408 起）真跑三轮 Suki 娱乐热帖：第一轮确认空页被读成空、关掉后填写成功但被旧标签守卫拦成 unknown（守卫已改）；第三轮核源→写稿→存草稿→微信通知全部通过，草稿 `draft_saved`（稿件 a810a0a2，Ziva 回归 NCIS 前传），微信 17:26 受理，Suki 浏览器里只剩 3 个非编辑页标签。

未验证：回复/打招呼轮次被杀掉后新留下的编辑页，本次没有重新制造。

## 2026-12-07 专用 Chrome 随轮次消失、「MSFT_NetTCPConnection」整点误报

「找不到任何匹配的 MSFT_NetTCPConnection 对象」是 Windows 在说 9336 端口没有监听，即专用 Chrome 没在运行；写稿流程查重用的只连接路径（`connectDedicatedBrowser`）因此失败。12-06 四次、12-07 两次（14:00、15:00），每次开工 1 秒多就报。

原因两层。① 调度器给每一轮定时任务套了作业对象（`vendor/agent-autoloop/worker/windows.ps1`，KILL_ON_JOB_CLOSE），轮次里拉起的 Chrome 在轮次结束时被系统一起结束。回复候选（每小时）和打招呼（每两分钟）都在自己的轮次里拉 Chrome，所以它一轮一死；只有工作台服务自己拉起的才留得住。② 整点时回复候选比写稿查重早 0.17 秒开工去拉 Chrome，查重的自愈逻辑查到「没有」后见端口已被占，就把第一次的「没查到」当结论报错。

真实环境对照（16:11，正式服务）：关掉共享 Chrome，在套了同样作业对象的轮次里直接拉起（进程 1444），轮次结束 3 秒后 Chrome 不在。时间线也吻合：14:02 的 Chrome 最后一次写会话 14:02:50.8，那一轮 14:02:53 结束。

改动：
- `src/x-shared-browser.mjs`：新增 `launchResidentXBrowser`——轮次里的流程不自己启动，请工作台服务的 `/api/integration/x-browser` 代为启动（服务不在轮次的作业对象里）；服务不理时回落自己启动。`launchRegisteredXBrowser` 是服务那一头：只认已登记的共享入口，起始页只认空白页或 `maitian-x-startup-<uuid>.html`。`withLaunchedXBrowser` 没注入 driver 时走这个入口；自测注入 driver 或 launch 时照旧。
- `src/x-draft-editor.mjs`：归属解析抽成 `resolveDedicatedXBrowserOwner`——查不到时端口空闲就拉起、有人监听就等（最多重查 20 次）；端口没监听的报错改成「端口 N 没有监听，专用 Chrome 没在运行」。
- 工作台根目录 `unified.mjs`：挂载上述入口，校验同源本机请求与私有请求头，只读预览返回 405。

验证：新增 `scripts/x-resident-browser-selftest.mjs`（离线）通过；x-publication-proof、platform-rules、prep-status、l1-web、publish-prep、x-multi-account、x-shared-accounts 七组既有自测通过。**正式环境**（脚本在 `AI自媒体工作台/.local/x-race-verify.mjs`、`x-service-selfheal.mjs`）：Chrome 不在时，套作业对象的轮次 A 走 `withLaunchedXBrowser` 4.3 秒成功，0.2 秒后开工的轮次 B 走 `readMaitianXHistory` 13.8 秒成功（今天 14:00、15:00 同一路径是 1 秒报错）；两轮都结束后 Chrome 在（进程 28820，父进程为工作台服务）。再关掉 Chrome 后请求 X 查重资料入口，16.4 秒返回，Chrome 由服务重新拉起（进程 4940）。入口不带请求头 403、未登记入口和任意起始页被拒。

未验证：修复后还没遇到真实的「整点 + Chrome 恰好不在」。今天 14:00、15:00 两档没有补跑。

上线：16:10:46 正式 8787 重启到 PID 27584（原 PID 17168 是另一窗口 15:44 启动的；停前在途轮次为空）。证据：项目根 `evidence/failure-analysis-20261206/验收.md` 第十八节。

## 2026-12-07 图片帖核验失败的真实原因：核验页开在后台标签

更正下一条的判断。12:30 的 GitHub 日榜不是「页面渲染慢、只等了 20 秒」，而是**核验查看页用 `background:true` 开成了后台标签页，X 在看不见的页面里根本不加载图片**，等多久都是 0 张。只读实测同一条原帖（https://x.com/PeanutPair/status/2129796222722683241）：后台标签页 3.9 秒读到卡片，图片 0 张，15 秒后页面被切到前台的同一瞬间变成 4 张；普通标签页 1.9 秒读到卡片，图片直接 4 张。后台页里 `tweetPhoto` 和媒体图都是 0 个，正文与卡片尺寸正常。文字帖没有图片，所以此前没有暴露；12-07 是第一次图文发布。证据：项目根 `evidence/failure-analysis-20261206/验收.md` 第十七节，脚本在 `AI自媒体工作台/.local/github-background-reader.mjs`、`github-hidden-dom.mjs`。

改动：`src/x-draft-editor.mjs` 的核验查看页改为 `background:false`，每次打开后 `Page.bringToFront` 置到最前（窗口被挡住时页面同样算看不见）。`scripts/x-publication-proof-selftest.mjs` 加两条检查：核验页不得开在后台标签，打开后必须置前。下一条里加长等待时间的改动保留，无害。

验证：`node --check` 通过；自测 x-publication-proof、platform-rules、prep-status、l1-web、publish-prep、x-multi-account 六组通过。**没有真实发帖验证**（不为测试往正式账号发内容），第一次真实验证是 12-08 12:30 的日榜档。上线：15:20:39 重启到 PID 22792（第一版）；15:28 第二次重启时合并脚本丢了启动路径里的反斜杠，停成功、启动失败，15:29:08 用 `.local/start-formal.ps1` 手动起成功，**PID 8200**，根首页、/p、/agents/、/scheduler/healthz、/agents/api/health 均 200，15:30:00 的定时档照常认领。

原记录处置（只读补证，未重发）：准备记录 `9d92bca3-809c-4fc7-a312-5bd6f03b57e9` 先由工作台只读核验公开原帖（4 图、11 条链接、全文一致），再用 `writePreparationLink` 写回：状态 published、带公开链接、`publicVerified: true`，原操作历史未改，留有 `readOnlyVerifications`。真实页面「发布状态」里这条显示「X · 已发布」并带「查看原帖」。

## 2026-12-07 图片帖公开核验等待

12:30 的 GitHub 日榜（4 图 + 10 条链接）发出后，X 已返回成功提示，但核验把 image_count、full_text 判为不符，记录落到 unknown，工作台报「没跑成」。事后用同一套读取器复查：图片 4 张、11 条链接都跳回原 URL、规范化全文与定稿一致，说明是刚发出时页面还没渲染完，而核验原来只等 20 秒。

改动：src/x-publication-proof.mjs 的 confirmXPublication 预算改成 rounds + 图片数 × 15（每张图多 7.5 秒）；工作台的 src/maitian-public-reader.mjs 回读次数同样按图片数加（每张 8 次，约 3.2 秒）。自测补了一条「前几轮没图、后面才齐」的图片帖用例。

验证：x-publication-proof-selftest 通过；三组自测（platform-rules、prep-status、l1-web）通过；用正式账号对 12:30 那篇复查返回 publicVerified:true（4 图、11 条链接）。原记录保持 unknown，未重发。

## 2026-12-07 远程中继转发账户类型请求头

Liu 从腾讯云外网进工作室，看到 AI 类和日常类的内容混在一起没有隔开；本机 127.0.0.1:8787 上正常。原因：`scripts/maitian-remote-view.mjs` 的 `forwardApplication` 只转发 accept、content-type、content-length、range 四个请求头，12-05 上线账户类型隔离后依赖的 X-Account-Group 被丢掉，服务端收不到类型就返回全部。已把这个头加进转发名单。

验证：停掉正式中继后，用临时密码（环境变量 MAITIAN_REMOTE_SETTINGS、MAITIAN_REMOTE_ORIGIN=http://127.0.0.1:18790，参数 --no-tunnel）起一个真实中继，登录后请求 /agents/api/desk：带日常类返回 1 条，带 AI 类返回 8 条，不带头返回 9 条、两类混杂。三组自测通过。08:57 正式中继重启（cmd 22972 → node 28548，监听 18790、18791；ssh 隧道 14768；云端 curl -sk https://127.0.0.1:80/ 返回 200）。重启会让外网登录全部失效，需要重新输访问密码。以后前端新增请求头，要同时加进这份转发名单。

## 2026-12-02 X 发帖核验与编辑页收尾

12 月 2 日三笔麦田回执收到 X 成功提示及候选链接，后来独立读取的账号主页和 X 公开 oEmbed 均能确认三个原帖及正文开头。旧版未保存详情页失配项。旧核验器缺少展开长帖和核对短链接实际目的地的步骤，隔离 Chrome 按三份原稿复现并通过修复。无法取得旧详情页全文，历史记录仍保留原状态。

麦田发帖及保存草稿任务结束后，核验成功、未确认或中途失败都会关闭本轮创建的编辑和核验页，并读回关闭状态。若该页已有 Chrome 离开提示，按本轮页面会话确认离开。真正关闭失败记入回执。X 结果仍待核实时锁住原记录，后续只能只读补证。无需另一次提交。本次验收用归档原稿、公开链接和隔离 Chrome，未重发、未关闭截图中另一个流程的编辑页。详细证据见 [排查与验收](../../evidence/x-editor-retention-20261202/排查记录.md)。

22:51 正式工作台已从 PID 26772 重启到 48752，发布页和契约 v4 读回通过。备份为 `hub-before-20261202-225129-667.db`。正式八笔历史记录各只有原操作。Liu 随后确认已手动关闭全部残留窗口。

## 2026-11-28 X 发帖回执修复

X 发帖只点击一次。优先使用本次成功提示里的公开链接，页面留在首页且提示无链接时，在新标签按账号、全文、图片数量及发布时间查找原帖。正文经 X 折叠或重排时，Drive 队列沿用独立原帖详情核验，将结果写回原稿。证据不足保持 `unknown`。公开链接写回只更新对应的 X 准备记录与关联状态，保留原操作历史。发布接口与状态结构沿用现有契约。

隔离测试覆盖了首页成功提示、直接原帖、主页兜底、错误作者、旧帖、重复候选及原记录补证。使用临时 SQLite 副本和本机 HTTP 复验 8 条历史已归档记录。同级项目证据见 [X 回执排查与修复](../evidence/x-publish-handoff-20261128/接手摘要.md)。

## 2026-11-28 Mac 新 X 账号首次登录

Codex 处理新增 X 账号在验证页停住的问题。两个实际账号均在各自的普通 Chrome 专用窗口由本人通过 X 验证，随后由麦田核验并绑定，页面均显示「已登录」。

Mac 上未绑定的 X 账号点击「登录账号」后，先打开普通专用 Chrome。进入 X 首页后可点「我已登录，核验账号」，也可以在专用窗口按 ⌘Q 退出。麦田在窗口退出后核验 X 首页的当前身份，并保存已确认的绑定。验证未通过时保留未绑定状态。原账号及已绑定账号仍走已有登录检查。

七组自测、普通 Chrome 启动参数的模拟检查和 18787 HTTP 验收通过。账号库备份为 `data/l1-local-accounts/backups/hub-before-x-manual-login-20261128-082147-219406.db`。18787 从 PID 21321 切换到 23800，已绑定的两个账号保留。8787 仍为 PID 2122。证据见同级项目目录 `../evidence/maitian-x-manual-login-2026-11-28/`。新增入口通过隔离验收，真实账号使用同一分阶段流程完成联调。

## 2026-11-28 本机 X 账号管理

Codex 修复了 18787 的 X 账号与采集入口。已核对两种失败回执，未配置的旧账号无法启动浏览器，托管账号的专用窗口在确认前关闭。账号页隐藏未配置的旧账号卡，并在托管账号卡直接显示失败原因。

误建且尚未绑定的 X 账号可以通过卡片上的「删除账户」移除。工作台在确认后删除相应槽位，专用 Chrome 资料目录保留。原账号、已绑定账号和操作进行中的账号受到保护。删除成功后，页面会清理对已删除账号的当前选择。

七组自测与隔离 Chromium 通过。实际页面在 1440px、390px 下验证，同时测试了确认弹窗、一次删除、保留已绑定账号及页面刷新。18787 账号数据库备份在 `data/l1-local-accounts/backups/hub-before-x-account-ui-20261128-074648-830600.db`。18787 从 PID 18416 切换到 21321，现有账号记录保留，8787 仍为 PID 2122。证据见同级项目目录 `../evidence/maitian-x-accounts-2026-11-28/`。真实 X 登录仍由本人在专用窗口完成，等待页面确认后再关闭窗口。

## 2026-11-28 Mac 开发分支接入

在独立工作树 `codex/maitian-l1-integration` 上，以 `l1-real` 的 `9314289` 为第一父提交，合入本机 `main` 的 `4a6423e` 和本机的 `doctor --only` 校验。L1 网页继续仅监听本机回环地址，启动日志只显示访问地址。网页冲突采用 L1 的界面和接口，飞书与知识站设置的旧系统页仍由原工作树提供。

新版保留本机发布助手的商店和本地加载逻辑，并接回 L1 的显式目录配置。视频预填扩展的打包脚本接受 `--plugin-dir`，可使用这台 Mac 上的发布助手 0.4.0 源码。文件读取和打包均在隔离环境验证。

Mac 隔离测试通过。Node 自测涵盖发布、X 多账号、回执状态、视频预填、鉴权和 `doctor` 参数。临时数据库与独立 Chromium 验证了工作台启动、1440px 和 390px 的页面及一次模拟 X 提交。证据见同级项目目录 `../evidence/maitian-l1-2026-11-28/`。现有 8787 服务仍从原工作树运行。此轮未迁移生产配置、数据库或浏览器会话，也未执行真实平台发布。

后续可在此分支迭代。真实发布联调仍需处理 Mac 上默认 X 账号的浏览器校验、小红书执行脚本依赖，以及两端的公开回执核对。

## 2026-11-27 19:06 原工作台HTTP服务恢复（X日常AI帖调用方）

本栏目正常19点读contract时127.0.0.1:8787连接拒绝10061，实时无监听；停服根因未核实。既有第一方codex-tasks/migration/Start-Maitian.ps1（位于父项目，非repo子目录）经PS/Node语法及路径核验后正常启动只HTTP的l1-web-server.mjs：LauncherPID6660、Node12408、ShowWindow0，contract v4/200及AI热点新闻等当前栏目读回。未停止原进程、改配置/数据库/权限、自启或零点自动化。随后本栏目X已发及外部回执ebe26d13-44a5-4654-83d6-87dd7208b45f核验通过；不称由工作台执行X。细证见D:/Ai Infra Tools/DeepSeek Harness/X日常AI帖/publish-jobs/hot-radar/2026-11-27/1900/execution-notes.md与workbench-start.json。以下零点任务消失调查结论仍有效。

# 交接文件（HANDOFF）

最后更新：2026-11-30 22:37（北京时间）。任何 AI 接手前先读本文件，再按文末「必读顺序」展开。

## 一句话现状

**2026-11-30 22:37 同步远端 `l1-real`**。本地 `a57baae` 与远端 `fd9b22e` 分叉，保留两边提交。合并 Windows 原生登录、已登记账户复用与远端 Mac 手动登录、移除未绑定账户。X 发布继续采用现有严格公开原帖读回，保留远端原记录回执校验及任务链接同步。X 点赞修复保持。复测在隔离工作树执行。 [同步记录](../../evidence/pull-20261130/同步记录.md)

**2026-11-30 21:46 X 点赞缺项已实采验收**。生产详情把计数写作「喜欢」「喜欢次数」「回复」「书签」。加上实测词形后，Peanut 11/30 原 17 篇全部取得五项指标，合计 54 赞、127 回复、3 收藏、2 转帖，桌面及手机正式页面的点赞排序也通过。其他日期未补采。Liu 的自动实测、推送和远端读回要求已写入 [项目 AGENTS](../AGENTS.md)。 [逐帖回执、截图和复现](x-metrics-20261130.md)

**2026-11-30 21:10 统计缺项排查**。Peanut 11/30 的 17 篇只有浏览量 2472 入库，点赞、回复、书签、转帖均缺失。已修复 X 中文标点解析，汇总缺项时补读本帖可见按钮上的明确计数。五组回归及隔离真实 Chrome 通过。未取得当前认证详情原标签，17 篇待正常采集后验收。小红书和公众号零点采的是 11/29（分别 4 篇、0 篇），11/30 日内尚无采集回执。现工作台下一次子进程采集会读取新代码。 [回执和证据](layout-and-columns-20261129.md#11-月-30-日指标缺失排查)

**2026-11-29 22:22 X 统计支持按天，账号卡片等高**。排行置顶，默认北京时间今天，可选择任意过去日期或全部历史，按最近采集到的累计浏览量或点赞数排序。正式入库 11/29 Suki 8 篇、Peanut 0 篇，Peanut 昨天 18 篇。桌面同排卡片等高，历史提示展开后仍对齐，手机单列。静态页面刷新生效，服务仍为 PID 24416。正式只读和北京时间临界用例已验收。 [证据及步骤](layout-and-columns-20261129.md#按发布日期排行与-x-卡片等高)

**2026-11-29 22:05 页面五项已上线并验收**。X 账号卡片四种宽度间距 16 px，评论紧凑换行，数据统计先展示历史，X 两账号可按浏览量或点赞排行，评论支持共用栏目、筛选和编辑。22:01 备份重启 `5916 → 24416`，正式 17 次截图取证，四组回归和 18 个桌面隔离场景通过。评论契约 v2 要求新任务带 `input.column`，缓存旧口令的 AI 重新读取或复制指令。旧评论未猜填，212 条正式评论原样，写入验收用隔离库。详见[步骤、截图和维护回执](layout-and-columns-20261129.md)。

**2026-11-29 21:36 公众号粉丝实采通过**。修复后台首页「总用户数」聚合卡片解析。21:32 备份重启 `27116 → 5916`，四组回归通过，21:35 正式实采和统计读回均为 17，今日作品 0 篇。草稿用 9335，与已登录的采集资料不同，本轮扫码等待超时；验收稿 `508c65f3-ec3d-4e40-ba92-bd9968d715c9` 已校验，未触发保存。小红书公开稿等待明确授权，其他平台暂无账号，11/30 自然零点未到。[补测证据](platform-followup-20261129.md#公众号粉丝与草稿补测)。

**2026-11-29 国内平台登录和实采完成**。小红书 `TwoPeanuts` 扫码后实采今日 4 篇，日期完整。公众号 `TwoPeanuts的AI` 21:07 扫码确认，首轮采集未进入发表记录达 120 轮。修复重复菜单节点、同组日期格式和末页识别，真实列表 6 页、四组关联回归通过。21:19 备份重启 `26892 → 27116` 后正式实采成功，当天 0 篇、日期未知 0，粉丝数量暂无。两平台采集窗口均已关闭。下一自然零点尚未发生。[实采细证](platform-followup-20261129.md#正式平台登录和采集续办)。

**2026-11-29 平台验收补查**。正式库确认 Peanut 与 Suki 各有真实发送并验收的评论回执，已保存两条原始核验图。Suki 实发、Peanut 由麦田一次提交后经调用方真实验帖均已有证；Peanut 17:35 原稿在麦田仍 `unknown`，沿原记录保留。小红书和公众号最近未通过账号核验、旧界面却显示已登录，已修掉：保留历史确认和原报错，最新显示登录待确认。41 项回归通过，20:37 备份重启 `10808 → 26892`，首页 200、契约 v4。小红书和公众号仍待本人完成专用窗口核验后实采，11/30 自然零点尚未发生。[平台证据与待办](platform-followup-20261129.md)

**2026-11-29 正式工作台逐项实测**。正式桌面和 390px 总计 212 个检查通过，复现并修复 10 个问题，涉及 Suki 作品操作走错账户、平台入口定位、来源作品上下文、零点说明、登记时区及错误保留、视频入口、评论筛选时序及无效发布链接提示。隔离桌面/窄屏分别 18 场景，视频/原生平台补测和 41 项本地回归通过。20:21 已备份重启 `16860 → 10808`，契约 v4、首页 200，复验后四个自建 Chrome 端口关闭。项目调度台 3351 当前拒绝连接。当前外部平台实发、认证、实际采集仍以前次回执为准，本轮暂无新增。详见[逐项台账](button-audit-20261129.md)。

**2026-11-29 Suki 三场未发与评论前置核验（Codex）**。早摊是旧编辑页阻断，上午已修复；午摊把当天同正文误挂昨日已发回执，晚摊发现重复后未建稿、未提交。Suki 项目模板第一行已加北京时间日期，9 个预览含跨月复测，实际 Antigravity 下次触发待读回。麦田新稿查重直接回 `409 DUPLICATE_CONTENT`，历史误关联只改显示；生产已核对今天午摊失败未提交、昨天原回执保留。评论 8 条均在提交前，历史没有记录具体失败判断；现补嵌套预览和详细原因，真实隔离 Chrome 仍能拦错对象，一次实际发送未做。41 项本地回归通过，19:52 备份并重启 `25784→16860`，[证据台账](acceptance-matrix-20261128.md)。无补发、补评与定时修改。

**2026-11-29 浏览器窗口收尾**。Liu 要求麦田运行完关闭自己打开的窗口。X 冷启动复用经唯一标记核实的启动页。账号检查、采集、评论与核验各自确认临时页退出。已开 Chrome 中原页面保留，采集继续使用适合滚动的独立窗口，原生登录和等待本人处理的编辑页继续留给本人。10:58 已备份重启到 PID 25784，首页 200、契约 v4。隔离真实 Chrome 的冷启动/复用通过、正式两号检查的窗口均 `0 → 1 → 0`；Suki 正式采集当日 8 篇，窗口也 `0 → 1 → 0`。41 项本地回归通过。本轮未公开发帖或发评论。详见[验收台账](acceptance-matrix-20261128.md)。

**2026-11-29 10:44 Suki 经正式麦田成功实发**。Liu 明确要求真实公开发布。本轮按「日常水贴」建新纯文稿 `a644d688-4887-4945-8a1d-33ca82d61ffb` / 准备 `3ce05226-5f22-4cfc-be27-46a640df20d4`，正式 `fill(mode:publish)` 一次，麦田 `published`，公开 [2126869750328484060](https://x.com/sukicode/status/2126869750328484060) 已验作者、全文、时间。实际确认自建编辑页关闭，原标签保留。此项在修复 `5eb59a5` 后实测，旧早摊未重跑。原图、HTTP回执、提交意图和最终记录见[验收台账](acceptance-matrix-20261128.md)。

**2026-11-29 Suki 早摊被旧编辑页拦截**。原稿 `b7dbda84-c32c-4b9f-83e3-d8595a77ac52` / 准备 `27d4058d-9fc7-446c-a7f7-fc71317a3259`，07:01 浏览器预检明示 `submitted:false`，没有本次编辑目标和提交意图。现场唯一编辑页是麦田夜间双图验收遗留，核对 PID、目标、Suki、空白与原草稿均满足后，只关闭该目标。代码在确认发布/保存后收尾自建编辑页，等待实际退出。旧页拦截以后显示 `X_EDITOR_OCCUPIED`、失败未发，原未知记录和操作历史保持。真实重开旧草稿读到全文、双图，核验页已退出，41 组本地回归通过。10:38 备份并重启，当前 PID 26672，原早摊没有补发。[验收台账](acceptance-matrix-20261128.md)。

**2026-11-29 麦田后台零点采集已上线**。Liu明确 Codex 只负责开发。定时由麦田后台运行，旧聊天调度已暂停。本机 `data/l1-schedule.json` v3 `provider:workbench`，北京时间 00:00 采昨日，运行结果按作品日期存 SQLite。11/29 00:27 自动补采 11/28，Peanut 18、Suki 2，小红书和公众号身份核验失败。00:32 和 00:40 备份重启后原回执相同，没有重跑，当前 PID 24416。41组自动化回归和正式桌面/手机结果已留证，11/30 自然跨日仍待验证。调度修复提交 `a86d35e`，全功能实测及证据索引见[验收台账](acceptance-matrix-20261128.md)。

**2026-11-29 00:40 X 草稿核验修复已上线**。Suki 原准备 `6a52c0ea-871a-47b5-b428-34c03bd4a589` 平台实际保存，旧麦田回执超时。新核验器独立窗口只读找到原草稿并重开，修正 Draft.js 空段占位符额外换行，完整正文和两图通过。保留原回执及证据，没有产生另一次保存或公开提交。Peanut 原准备 `89e6e6d0-4ee1-4fc4-bb7b-967a13c143e0` 在旧窗口只读图文复核通过，保存未执行。最终同版本41组回归通过，备份 `hub-before-20261129-004032-454.db`，服务 PID 24416、契约 v4，详见[验收台账](acceptance-matrix-20261128.md)。

**2026-11-28 23:23 全功能实测中（Codex）**：Liu要求所有功能实际测试并逐项留证。当前原采集失败已留证：120轮后结束，后台smooth不滚动已实证复现、instant正常；正在修复发现阶段停滞/截止时间和界面错误反馈。全平台验收尚未完成，唯一测试台账为[全功能实测](acceptance-matrix-20261128.md)，后续逐项登记时间、版本、步骤、实际结果、截图/回执与未覆盖条件，不把隔离模拟发送算平台实发。

**2026-11-28 22:26 零点采集已恢复并修复误报（Codex）**：官方heartbeat `automation` ACTIVE，已绑定当前麦田会话，每天北京时间00:00，下一次11/29采11/28。后端实时读真实定义并核对ID/名称/目标/启用/时刻/时区，缺失、暂停或不可读均不报启用；真实桌面1422/窄屏522的注册/暂停/删除刷新及正式GET-only页面通过。6组回归通过，源码已加载，9228→22260→19864，最终备份hub-before-20261128-222609-436.db，26表两次部署完全保持。修复验证按实际时间采11/27，X Peanut/Suki均成功；小红书未确认TwoPeanuts、公众号未确认预期登录，两者失败如实保留，不称全平台完成。未伪造午夜快照、未发表/评论/关注或补发，Suki暂停任务未改。首次真正零点触发尚未到时；电脑/Codex须运行，归档本会话前迁移任务。详细证据及下一步见[恢复记录](midnight-recovery-20261128.md)。修复按要求自动Git提交。

**2026-11-28 12:48 发帖/评论emoji读取bug已修复并真实验收（Codex）**：X把🤝渲染IMG，innerText漏字符导致全文校验失败；已统一renderedXText/xPageExpression到发表、采集、评论及编辑器，保留全部emoji和原严格校验。13回归/真实隔离DOM通过，原帖与原评论实际页面核验通过；原稿0f0d4bd9-34b8-4e92-8254-7d12fae4ab92→published，评论ee8460b7-384e-4792-ba36-0b8772ae47aa→sent，各原提交次数1、历史/AI来源保留，未重发；上一条本人已删不动。空闲重启20352→9228，备份hub-before-20261128-124508-355.db、contract4/200，25表部署保持，补验只改对应两记录和日志，审计全通过。正式GET-only页面显示帖已发布，评论接口返回sent，mutations空。修复按要求自动Git提交。[执行记录](../../evidence/x-publication-dom-20261128/执行记录.md)。


**2026-11-28 12:23 X发布回执bug已修复重启（Codex）**：原午摊已成功提示但只返回/home，导致外层unknown；本人已删除，原稿8ed6794f-8133-48d5-bf60-fde7a7eb365c/准备7760ba2d-8c09-4bc1-b5f8-da2a73d0a4bb保持unknown/一次提交，不补发/解锁/标当前公开成功。新实现保存意图、toast反馈和真实链接候选，独立自有只读标签核作者/全文/图片数/时间及status，未核实保持unknown；没有链接则主页候选回读，长帖预览不当正文完成。7项回归及真实隔离DOM通过，无新实发。正式3292→20352，backup hub-before-20261128-122334-911.db、contract4/200、25表摘要保持，两号可选。用户要求以后每次修复验证通过自动提交Git，已落盘。[执行记录](../../evidence/x-publication-receipt-20261128/执行记录.md)。


**2026-11-28 11:26 X账户入口已统一并上线（Codex）**：Suki沿原生活号ID已接入@sukicode/9337，Peanut default已接入@PeanutPair/9336；两号正式/home强验、检查登录/评论消费者只读与GET-only页面通过，发帖/评论contract均可选。登录、采集、取链接、发布、评论按同一已登记专用Chrome走；已接入卡无需重复登录/关窗确认，旧拒绝折叠保留。新增x_account_connections仅公共路由与身份，原ID/原profile/全部稿件评论/unknown锁保持，不复制凭据、不硬编码账户数。错号/失效/路由变化停止。正式22980→23320→3292，最终备份hub-before-20261128-112636-523.db、contract4/200；部署原24表保持，接入仅meta和x_accounts及新增2行连接变化。隔离回归/1422与522 UI通过；无实发或全量采集，零点未恢复。当前目标完成，后续本人刷新页面即可。[执行记录](../../evidence/x-account-unification-20261128/执行记录.md)。下列未绑定/独立槽为已被本条取代的历史状态。

**2026-11-28 Suki当前登录只读复核（Codex）**：用户已离开电脑，要求查是否登录。现有x-publish status --account suki真实/home核验loggedIn:true、actualHandle:sukicode、nickname:Suki、accountMatches:true，9337/精确x-suki profile，PID7344；仅本轮自有标签并已清理，没有重新登录/发送。麦田生活号9410是另一独立profile，API仍handle:null/logged_out、最后11/27拒绝，不代表Suki独立浏览器未登录；未擅自合并/复制登录态或改绑定。证据../../evidence/suki-login-status-20261128/status.json。此前“第二账户未登录”限麦田槽。
**2026-11-28 00:01 X原生手动登录已上线（Codex）**：登录只启/显示本槽普通Chrome，认证期间无CDP/enable-automation/脚本钩子/页面轮询/超时关窗；本人关闭窗口再点“确认登录”，才短时受控只读核/home绑定，停止等待/断连不关原生窗。上一版隐藏Debugger观测已移除，历史拒绝原文/时间保留。真实空白Chrome、离线控制/身份、1422/522隔离UI、必需回归与PS5通过；正式空闲维护15084→22980，backup hub-before-20261128-000031-275.db、contract4/200，24表摘要保持，GET-only页面ok/mutations空。生活号仍未登录绑定，未重试真实认证；X拒绝依据未证实，零点仍未恢复。下一步本人刷新→生活号登录→手动完成→关闭专用Chrome→确认登录。[执行记录](../../evidence/x-native-login-20261127/执行记录.md)。下列23:23隐藏观测为已取代的历史实现。

**2026-11-27 23:23 X登录拒绝原文已回显上线（Codex）**：账户卡显示X原文/时间、当前或此前登录标记，按账户持久化且刷新保留；手动X窗口流程不变，不输入/提交/重试，错误不当身份成功。当前原23:06真实拒绝已按证据/原轮次登记，仅一条meta增加、其余数据摘要不变。条件观测不暂停执行（真实9498空白夹具paused0）及当前公开源码匹配通过，六回归/1422与522隔离UI通过；正式6892→15084备份后GET-only页面已显示生活号原文，mutations=[]，仍未登录。未重试真实X登录，拒绝依据仍未知。[执行记录](../../evidence/x-login-notice-20261127/执行记录.md)。

**2026-11-27 23:06 X继续直接原因已查明、显示窗口已修复（Codex）**：X已解析校验errors.code明确为“抱歉，目前不允许你登录。”，HTTP200不等于校验通过，X页面未展示错误；拒绝依据未知，不断言账号错误/代理/自动化标记。已停止重复尝试，当前生活号尚未绑定。独立的显示窗口helper只允许旧9340–9347、拒绝9410缺口已修：允许9410–9499并强验动态profile格式及原归属，PS5/真实9499空白窗/三守卫/四回归通过；正式9410 show-login已window_shown，无服务重启。[原因结论](../../evidence/x-second-login-20261127/原因结论.md)，[窗口记录](../../evidence/show-account-window-20261127/执行记录.md)。


**2026-11-27 当前代码检查点（Codex，按Liu要求先提交）**：新账户显示窗口问题已定位但尚未修复：show-l1-browser.ps1的ValidateSet只含9340–9347，实际PS5调用以ParameterArgumentValidationError拒绝9410，UI误报暂未就绪。下一步扩展注册新槽端口并保留精确PID/profile验证，做真实空白独立窗口与既有回归验收。X继续已实测jf.x.com/onboarding/web/actions/finish_knowledge_check和api.x.com/1.1/flow/viewer.json均200但不推进，确切业务原因未证实。首轮14:43:40Z正常10分钟超时；第二轮14:45:54Z窗口关闭后结束，关闭者未核实；当前未绑定。没有提交/发布任何新内容。详细证据见根evidence/x-second-login-20261127/和evidence/show-account-window-20261127/。


**2026-11-27 新增X账户登录排查中（Codex）**：生活号槽x-6c4a2458a19795d39371ac08/9410未绑定，X账号确认knowledge_check点继续仍停原页；只读归属/脱敏状态已核，尚未证实原因。待本人尝试原生使用密码入口，AI不接触密码/验证码、不更换登录态、不重启或关闭当前窗口。证据[evidence](../../evidence/x-second-login-20261127/执行记录.md)。


**2026-11-27 22:05 原评论已公开并同ID补验sent（Codex）**：原ID d071adae-ee71-4323-b061-4cd2ebf7889b实际13:55:02Z已发，公开2126313854116474963作者/全文/root/parent核验通过；不能重发。修复提交页直接导航、候选未落盘及仅等新卡未等祖先的缺口；改独立自有标签完整核验并提供type:verify只读补验，unknown仍不能resume。五项回归/隔离Chrome通过，正式2692→6892、备份及上线前11表不变；随后通过正式verify沿原记录转sent，原3次attempts/提交意图/来源保持、其他10表不变，本轮没有发送。超时确切beforeunload/网络机制未证实。详见[执行记录](../../evidence/comment-verification-20261127/执行记录.md)。


**2026-11-27 21:50 评论回复框已修复上线（Codex）**：真实X嵌套dialog与预览time无链接导致旧核验始终失败；改为唯一编辑器、最近dialog，并以已核目标快照比对预览/背景全文、时间、作者及精确原链接，输入读回/提交前重复核验。真实@PeanutPair空白框focus:true、五项回归和隔离延迟/错目标等DOM通过；正式4372→2692，备份及11表/原记录完全保持。原ID d071adae-ee71-4323-b061-4cd2ebf7889b仍failed、mayHaveSent:false、2次尝试，本轮未输入/resume/发送；真实发送仍待原调用AI沿原ID续办。详见[执行记录](../../evidence/comment-composer-20261127/执行记录.md)。


**2026-11-27 21:23 评论no listener已修复上线（Codex）**：默认适配器原只连接，9336未监听即失败；现从本地x-publish公开配置精确匹配账户/profile/端口，复用或启动专用浏览器并强验PID，再用自有/home标签核账号。五项回归及真实只读@PeanutPair核验通过，自有标签关闭后9336仍200；正式19736→4372、备份及11表摘要保持，新contract.browserReadiness=reuse_or_start_dedicated。原ID d071adae-ee71-4323-b061-4cd2ebf7889b仍failed、mayHaveSent:false、无意图、1次尝试，未自动resume/发送，由原AI沿原ID继续。本轮未验证真实发送；浏览器先前为何退出未证实。详见[修复记录](../../evidence/comments-no-listener-20261127/执行记录.md)。

**2026-11-27 20:55 X评论接口和记录页已上线（Codex）**：AI选择账户/原帖/直接回复对象/正文，POST /api/comments enqueue请求发送；工作台持久排队、双层防重、校验身份/上下文并单次执行，成功须公开新评论全文/作者/父对象/原帖关系核验。unknown不重发，重启旧队列暂停。导航评论页支持关系、来源、状态、上下文快照和回执，可复制实时AI接入指令。六项回归、1422/522隔离UI及真实本地DOM测试通过；正式8772→19736，备份后原9表摘要保持、评论任务与请求均0，真实GET-onlyChrome页面渲染通过。尚未真实X实发验收、未发送评论，旧运行中AI不会自动改用接口；第二账户仍需用户登录，零点任务未恢复。接口见[comments-api.md](comments-api.md)，备份/测试/PS5辅助文件执行策略拦截详情见[执行记录](../../evidence/comments-20261127/执行记录.md)。

**2026-11-27 20:05 首页api未定义已修复（Codex）**：上轮独立board.html调用仅在mt.js定义的api/xAccountPicker，首页未加载，导致HTTP200但实际渲染失败。现抽为x-account-context.js，首页/内页共用；隔离Chrome首页先失败后通过，五组离线回归、桌面首页/数据页、窄屏522跨页多账户切换通过。正式GET-only新Chrome真实渲染ok:true、mutations:[]，已目视截图；HTML/静态200/no-store且源码一致，用户刷新即可。服务8772未重启、无正式数据/平台操作。评论模块依旧未开发；X多账户实现与真实第二账号待用户登录的边界保持。详细证据[首页修复记录](../../evidence/home-account-context-fix-20261127/执行记录.md)。

**2026-11-27 19:49 X通用多账户与发布必选账号已上线（Codex）**：用户自行新增账户，在独立窗口手动登录，以官方/home当前账号菜单绑定，账号不硬编码。登录/采集/粉丝/作品/发布归属隔离，旧default兼容。发布页每份可执行原稿必选已确认登录账号，选择→检查→固定目标→存草稿/发布；X fill必须accountId，后台拒绝空选、未登录/失效和目标不符，浏览器强验实际身份，unknown锁保留。13项回归及真实隔离Chrome桌面1422/窄屏522两组通过（最终平台执行mock）。正式两次备份更新12408→5320→8772，contract4新增xMultiAccount/requiredXFill；9张业务表行数/摘要完全一致，无新增正式测试数据。备份及证据见[执行记录](../../evidence/x-multi-account-20261127/执行记录.md)，接口见[x-multi-account-20261127.md](x-multi-account-20261127.md)。本轮无真实X登录/保存/发帖/评论；第二个真实账号待用户新增登录。评论可接现有浏览器自动化管理，模块未开发；零点任务未恢复。起始README及本页19:06外部补记保留，不并入本次提交。

**2026-11-27 零点任务消失根因已确认**：原automation是绑定旧会话01a1f8b8-b749-7410-a08f-8c299ef2f7da的heartbeat，11/23 10:02:03旧会话归档；安装中Codex26.1120.5083.0的handleArchivedThreadSideEffects→deleteArchivedHeartbeats→deleteAutomation会删除该会话定时。目录mtime同秒，原任务在toml和automations表均缺失，无迁移记录。原创建/更新成功回执、归档DB状态、业务事件日志、安装包静态代码及SHA256已交叉留证；未发现独立删除工具调用，不推断归档操作者。工作台只读旧ACTIVE标记而显示已启用，是第二个健康显示缺陷。详见项目根evidence/midnight-rootcause-20261127/原因结论.md、evidence.json、audit.mjs。11/26原因未明为历史。本轮按“去查明”只调查，未恢复/重建任务、反归档、补采、平台动作或重启。下一步若恢复，绑定当前保留主会话并核真实触发和结果；不能把恢复定义当采集成功，也不能只改旧标记。

**2026-11-26 21:35 零点采集核对**：用户截图X最近观测仍11/24。正式X最近成功为11/24 10:45手动更新；midnight报告仅目标11/21和11/22，X均失败，后续3个目标日无报告。本机实际automations目录没有旧id=automation定义，但data/l1-schedule.json仍ACTIVE，web.mjs只读旧标记而误报enabled；官方view仅渲染卡片，没有状态元数据。当前不能说零点正常执行，任务何时/为何缺失未证实。本轮仅诊断，未恢复/新建任务或补采，后续先核实官方任务状态和是否曾取消，避免重复恢复。详见项目根evidence/midnight-audit-20261126/核对记录.md、readback.json；历史“已ACTIVE”不是当前实况。

**2026-11-24 16:51 技术栈问答已核查**：DSH官方前端为React/TypeScript、Vite Web构建、CSS Modules与自有主题/控件、Zustand/Immer状态引擎、Cordis及typed UI Slots、HTTP RPC/事件流，桌面Electron。本机独立CLI安装包0.2.1-rc.5与官方master分开标注，未假定运行中桌面版本。详细依据及与当前原生JS工作台的差异见[DSH前端技术栈](dsh-frontend-stack-20261124.md)。仅分析/文档，无迁移、应用修改、安装、重启或平台动作；当前栏目修复状态如下。

**2026-11-24 10:46 管理栏目点击故障已修复（Codex，同会话）**：resize重复调用initPreparePage、重复绑定事件，同一点击展开后立即收起；隔离Chrome先失败后通过证明。WeakSet保证每个DOM根只初始化一次，新页面仍正常初始化。桌面1422/窄屏522 resize→新建→编辑→刷新→轮询保持通过，每场景恰好2次栏目写入（一创建一编辑）；三项必需回归及语法检查通过。正式/static/prepare-page.js返回200、与本地修复源码完全相同、Cache-Control:no-store，发布页200，现有页面刷新一次即可加载。维护脚本发现另一X采集运行而退出1，未停止或重启任何进程；本次前端静态文件已生效，无后端变更/数据库修改/平台动作，不需等采集或补重启。详见项目根evidence/column-click-fix-20261124/执行记录.md。此前“管理已验收”漏了resize场景，以本段修复结果为准；README与prep-xhs-draft既有改动保留。下一步：使用者刷新页面；本项无待实施项。

**2026-11-24 10:24 栏目管理已上线**：Liu新增「AI工具分享」，GitHub/Skill/工具/插件介绍归入。当前正式16行=新闻2、实战2、工具分享12（含保留测试记录）；改18条关联/原稿记录，内容和状态等摘要保持。栏目存在publish_columns，页面顶部“管理栏目”支持新建与编辑名称/说明，改名同步记录，revision防并发覆盖，重启不恢复旧名；AI和旧交稿均读取当前名单，不能再把两项/三项写死。正式20976→26956、v4/200，维护前一致性备份、五项回归及桌面1422/窄屏522真实表单验收通过。详见[栏目管理记录](column-management-20261124.md)及evidence/columns-tools-20261124/。没有平台动作，未覆盖README与prep-xhs-draft既有改动。后续若继续建设，先查contract.columns；旧两栏目段落是历史，不作为限制。

**2026-11-24 10:10 栏目统一已完成**：平台只定义「AI热点新闻」「AI实战详解」，通过contract.columns提供说明，AI按正文主旨精确选择；新原稿、元信息及旧单平台交稿均校验。现有页面16行已按内容整理为新闻2、实战14，含关联共25条底层记录，备份核对除栏目/审计/revision外完全保持，unknown不解除。新增本机type:columns仅变更栏目元信息并记录实际actor。栏目专项及4项相关回归通过，正式8787维护备份后20532→20976、v4/200。详见[本次栏目记录](columns-20261124.md)与项目根evidence/columns-20261124/。本会话只负责栏目，没有平台动作；既有README修改与prep-xhs-draft.mjs未覆盖。下一位AI先读契约columns，不再传AI新闻/每日AI精选等旧名。

**11月24日真实X发布补证**：原稿65dbca9d-75ec-4f67-ac9a-81f8db227fd0经正式HTTP `fill(mode:publish)` 单次发布成功，实际原帖2125013136176816253，独立只读核验全文/来源通过。但工作台回执误报unknown，已在同ID备注说明，禁止重发。执行证据见[本次记录](<D:/Ai Infra Tools/DeepSeek Harness/X日常AI帖/2026-11-24-工作台发布/执行记录.md>)。发布器等待location变为/status、延后只取body尾1000字，本轮/home未捕获成功提示；待完善成功回执与原ID只读核对收敛。本次未改代码、服务、配置、skill，未直接改库，未把unknown伪改published。以下“0条”和“未实测”为11月23日历史快照，不代表本轮实况。

2026-11-23 22:19 契约已改为可发布：`finalPublishPlatforms:["x","xhs"]`、`submit:true`、`fillModes:["fill","draft","publish"]`。接手时重新查接口，不用旧快照。

麦田工作台跑在 `http://127.0.0.1:8787`，`/api/prep/posts` 是唯一写入口；建稿必填栏目、计划时间、AI 来源。AI 用 `fill` 的 `mode` 决定：只填好留窗（fill）、存草稿（draft）或直接发布（publish，仅 X / 小红书）。公众号只能存草稿。库里现有发布记录 0 条（历史数据已于 2026-11-23 清理并留档）。

## 目录与关键文件

| 路径 | 作用 |
| --- | --- |
| `repo/` | 正式代码仓库（Git） |
| `repo/src/web.mjs` | 全部 HTTP 路由与写入口校验 |
| `repo/src/publish-posts.mjs` | v2 原稿模型：create/meta/update/generate/check/fill |
| `repo/src/publish-prep.mjs` | 平台执行层：检查、填写、存草稿、X 文包 |
| `repo/src/platform-rules.mjs` | 三平台字数/图片/封面规则（前后端共用） |
| `repo/src/prep-status.mjs` | 发布状态只读投影 |
| `repo/src/prep-agent.mjs` | AI 来源字段校验（codex/dsh/grok） |
| `repo/data/hub.db` | SQLite 正式库（已在 gitignore） |
| `repo/data/publish-prep/<id>/job.json` | 每篇平台任务快照 |
| `evidence/` | 验收证据、维护备份、清理归档 |
| `repo/docs/publish-api.md` | 接口契约与参数细节 |
| `repo/docs/ai-publish-prompt.md` | 可直接贴给外部 AI 的接入指令 |
| `repo/docs/publishing-status-20261123.md` | 发布入口按日进展 |
| `repo/docs/issue-register.md` | 正式问题台账 |

## 当前契约（v4）

`GET /api/prep/contract` 返回：`version:4`、`submit:true`、`finalPublishPlatforms:["x","xhs"]`、`publishPlatforms:["x","xhs"]`、`requiredCreate:["column","scheduledAt","actor"]`、`scheduledPublish:"recorded_only"`、`noteLimit:500`、`fillModes:["fill","draft","publish"]`。

写入口 `POST /api/prep/posts`，必须带 `Origin: http://127.0.0.1:8787`，仅本机 loopback，请求体 ≤128KB。

顶层字段白名单：`type,id,platform,platforms,input,actor,column,scheduledAt,note,mode`。顶层 `type:publish/submit` 仍拒绝；发布只能走 `fill` 的 `mode:"publish"`。

- `type:create`：必填 `column`（1–80 字）、`scheduledAt`（带时区 ISO、晚于当前时间、只记录不执行）、`actor`（`runtime` codex/dsh/grok，`grokbot` 为别名；`sessionId` 必须真实）。
- `type:meta`：只改 `column`/`scheduledAt`/`note`，至少一项。
- `type:update`：改完整平台版本（`platform` 可为 master）。
- `type:generate`：本机 Codex 按平台 skill 分平台改稿，202 仅表示启动。
- `type:check`：共用规则 + 本地 skill 离线检查；返回 `validation.ok`。
- `type:fill`：`mode` 必填，只能 `draft`（存草稿箱）或 `publish`（直接发布，仅 X、小红书；公众号会明确报错）。没有默认值，不传会 400。
- `input` 字段：`title,content,images,cover,topics,video,digest,caption,author,imagePositions,promotionReview`。

读接口：`record?id=`、`posts`、`bundle?id=`（X ZIP）、`asset?id=&platform=&index=`、`status`、`ai-prompt`。

## 平台边界（2026-11-23 实测状态）

| 平台 | 标题/正文/图 | 填写 | 仅存草稿 | 直接发布 |
| --- | --- | --- | --- | --- |
| X | 加权 280（premium 配置 25000）/ 无标题 / ≤4 图 | 填好留窗，`awaiting_user` | 支持，读到确认记 `draft_saved` | 支持 `publish`：点 Post 并读回 `/status/` 链接才算 `published`（**未实测真实发布**） |
| 小红书 | 20 / 1000 / 1–18 图 | 填好留窗，`awaiting_user` | 支持：填完关闭页面自动存草稿，`draft_saved`（2026-11-23 23:00 实测） | 支持 `publish`：调 `xhs-publish post --submit`，`submitted:true` 才记 `published`（**未实测真实发布**） |
| 公众号 | 32 / 50000 / 摘要120 / 作者16 / ≤20 图 | 仅存草稿 | 支持 | 不支持（skill 明确禁止发表），请求会报错说明 |

X 草稿验证：关闭编辑框 → 弹窗点「保存」→ 先读页面提示（saved to drafts / 已保存 / 草稿箱），没有再重开编辑框点右上角「Drafts」核对首行文字。两处都没有就记 `unknown`，不谎报。

**2026-11-23 22:11 实测通过**：测试稿 `5a18a6eb` 走 `check → fill(mode:draft)`，状态 `draft_saved`，核验方式 `drafts-panel`，@PeanutPair 的 Drafts「Unsent posts」里确有其文。证据：`evidence/x-draft-20261123/`（drafts-panel.png、x-editor.json）。踩坑记录：关闭后的确认按钮是 `[data-testid="confirmationSheetConfirm"]`，用 `[role="dialog"]` 文本匹配会漏；保存后页面不一定有 toast，必须用 Drafts 列表核验。X 草稿箱里现留 2 条【测试】草稿，待本人删除。

## 今天做过的改动（2026-11-23 晚）

2026-12-08 16:55 Agent 工作室 iframe 版本刷新：`src/web/health.js` 的 `renderAgentPanel` 给 `/agents/?panel=1` 加每次页面加载的 `v=Date.now()`，避免腾讯云中转继续用旧 `app.js`；页面本身已是 no-store。三组自测通过（platform-rules、prep-status、l1-web）。

2026-11-29 20:24 完成上述十项修复与页面复验，证据、备份和初次失败均在[逐项台账](button-audit-20261129.md)。

1. 建稿新增必填 `column`、`scheduledAt`、`actor`；新增 `note`（≤500 字）和 `type:meta`。
2. 发布状态页：栏目显示 + 按栏目筛选、备注展示、「复制 AI 接入指令」按钮与面板、`?ai=1` 自动展开。
3. 新增 `GET /api/prep/ai-prompt`，文本来自 `docs/ai-publish-prompt.md`，避免两份维护。
4. `fill` 增加 `mode:"draft"`：小红书走 `xhs-publish/scripts/save-draft.mjs`，公众号沿用原路径；X 也支持——填完关闭编辑框并保存，读到确认才记 `draft_saved`，未确认记 `unknown`。X 专用编辑器已启用（`browserExecution:true`），配置改前备份在 `evidence/publish-redesign-20261123/config-before-x-draft-*.json`。
5. 清理历史数据：先删 10 条缺栏目测试记录 + 2 条测试原稿，再按指示删剩余 10 条旧已发布 X 回执（已导出 `evidence/publish-redesign-20261123/removed-legacy-posts-*.json`）。当前记录 0 条。
6. 离线自测三组通过：`platform-rules-selftest`、`prep-status-selftest`、`l1-web-selftest`。
7. 2026-11-23 22:19 起 `mode` 增加 `publish`：X 由已验证编辑器填完后点 Post 并读回 `/status/` 链接；小红书调 `xhs-publish post --account ai --submit`，`submitted:true` 才记 `published`；公众号请求会明确报「只能存草稿」。契约改为 `submit:true`、`publishPlatforms:["x","xhs"]`，`Update-Maitian.ps1` 的启动后校验同步改为核对 `publishPlatforms`。真实发布尚未实测。
8. 2026-12-05 账户类型隔离。顶栏原「X账户」下拉换成「账户类型」（`src/web/x-account-context.js`，麦田两个页面壳共用），切换后整站只显示这一类账户。类型和各类拥有的账户在 `meta['maitian:account-groups']`（`src/account-groups.mjs`），常用平台按类型各记一份（`src/platform-registry.mjs`：原类型沿用 `l1:platform-selection`，其余 `l1:platform-selection:<类型id>`）。`/api/overview`、`/api/prep/status`、`/api/episode`、`/api/platforms`、`/api/l1/x-accounts` 认 `group` 参数：作品、粉丝、汇总、平台目录、X 账户和发布记录只留本类；X 作品按链接里的账号判断归属。新增 X 账户归当前类型。零点采集仍跑全部账户，不受页面类型影响；账号与采集页的零点采集记录只列本类。发布状态页的栏目筛选只列本类记录里出现过的栏目。麦田三组自测加 `x-multi-account-selftest`、`x-shared-accounts-selftest`、`l1-summary-selftest` 通过。

## 耗时（含 5–10 秒随机延迟）

- 公众号 1.5–2 分钟；小红书 2–2.5 分钟；X 1–1.5 分钟；三端同一篇约 4–5 分钟。

## 运维命令（Windows，仓库根执行）

```powershell
& 'D:\Ai Infra Tools\DeepSeek Harness\AI自媒体工作台\codex-tasks\migration\Start-Maitian.ps1' -Port 8787   # 启动
& .\scripts\Update-Maitian.ps1 -CheckOnly                                                                  # 只检查
& .\scripts\Update-Maitian.ps1 -Restart -Confirm:$false                                                    # 备份+重启
node scripts\platform-rules-selftest.mjs
node scripts\prep-status-selftest.mjs
node scripts\l1-web-selftest.mjs
```

`Update-Maitian.ps1` 会校验 8787 归属、任务空闲、做一致性备份（写入 `evidence/publish-redesign-20261123/hub-before-*.db`），只动 8787。

只读查库：

```powershell
@'
import {DatabaseSync} from 'node:sqlite';
const db=new DatabaseSync('data/hub.db',{readOnly:true});
console.log(db.prepare('SELECT COUNT(*) n FROM publish_posts').get(),db.prepare('SELECT COUNT(*) n FROM publish_preparations').get());
db.close();
'@ | node --input-type=module -
```

## 硬规则（别违反）

- 不发布、不传 submit/密码/Cookie/token；`publish`/`submit` 直接 403。
- 状态 `unknown` 一律停手人工核对，不换 ID 重建、不重跑。
- 旧记录缺栏目/AI 来源时不猜填；缺就显示未记录。
- 写库前先备份；不要手动改 `data/hub.db` 之外的方式绕锁。
- 不要用其他端口/其他 profile 绕过专用窗口（9333 小红书、9335 公众号、9336 X）。
- 证据和结论写回文档，不把模拟测试说成真实发布。

## 待办与下一步

12 月 2 日留存的 X 原记录如需更新，仅对原帖链接补齐实际完整正文、附件与原账号证据。旧浏览器快照不当作当前窗口清单。

当前以[验收台账](acceptance-matrix-20261128.md)和[逐项实测](button-audit-20261129.md)为准。下一自然零点验证麦田自行启动，两个国内平台在本人确认专用登录后再验证。另有项目调度台 3351 独立服务不可达。X 草稿保留原准备 ID，补验只读。下列为 11/23 历史待办。

1. 实测小红书 `mode:"draft"`：存草稿后到草稿箱核对，再决定是否加自动去重。
2. 决定 X 是否要接草稿（需账号核验方案），目前不支持。
3. 可选：小红书版本出现 URL/裸域名时判检查不通过（目前只在 skill 侧 strip）。
4. **最新晚间改动**的桌面/390px视觉验收需核对；11:33改版和15:50公众号修复阶段已经有相应截图验收，不将其整体记成从未做过。证据见项目根 `evidence/publish-redesign-20261123/最终回报.md`、`wechat-fix-回报.md`。
5. 公众号原路径在15:45单次保存成功并有草稿卡片只读补核；原skill的draftVerified:false如实保留。带晚间新增必填字段的完整链路尚待专门验收，不重跑旧unknown单或自动补建测试稿。

2026-12-05 账户类型隔离留下的待办（完整清单在项目根 `未完成事项交接.md`）：类型管理没有页面，加类型或挪账户只能改 `meta['maitian:account-groups']`；栏目没有归属，「管理栏目」在各类下都列出全部栏目；平台目录只列该类型拥有的平台，要启用新平台先改归属；小红书、公众号仍各只有一个账户；`l1-regression-selftest.mjs` 自 2026-12-04 的 a9f547d 起就失败（`renderAgentPanel` 用了 `classList.toggle`，测试桩只有 `add` 和 `remove`），未修。

## 本地持久化与协作记录

Liu于2026-11-23明确：“我可能因为额度问题，会和别的ai共同开发，因此需要把关键信息、进展都持久化到本地盘”；并要求“后续都要这么做”。这是持续执行要求，不仅本轮补一次文档。

唯一当前摘要为本文件。详细每日过程在 `publishing-status-20261123.md` 等按日文档，证据在项目根 `evidence/`；项目根INDEX和两级AGENTS均指向本页。新AI先读磁盘再执行。当前页面只填写/存草稿；上午的v3显式最终发布方案已被v4取代，不将其恢复成待办。旧记录清理已执行并留档，不重建已删除的本地回执。

### 2026-11-23 本次交接整理

- 执行者：Codex，会话 `01a205f3-3296-7510-8105-ad4e4d268422`；范围仅本地交接文档与规则，无业务代码/平台操作/服务重启。
- 已核对：最新磁盘交接、API、发布说明、按日进展、公众号修复证据；运行接口只读快照为v4和0条记录。Git HEAD当时为336b4e4，工作树有多项既有改动，未提交、重置或覆盖这些业务改动。
- 已补：持续更新的时机、必须记录的字段、证据位置、多AI协作边界和读回校验；修正根INDEX对上午过时待办的概括。
- 本次未占用任何业务开发任务；下一位AI按待办选择当次已获授权范围，先登记负责人/文件/状态再动手。不保证所有其他AI已读到本文件。

### 后续每阶段记录格式

在本文件维护当前摘要，详细过程另存证据，至少留下：

```text
日期与执行AI/真实会话：
本阶段目标、已确认需求和授权范围：
正在做/负责人/涉及文件：
已改内容与重要决定（含理由、被替代旧方案）：
验证方式与实际结果（模拟/真实、是否正式加载）：
真实任务ID、错误原文/退出码、证据及备份路径：
剩余事项、阻塞条件、下一步具体动作：
本地入口已读回；其他AI是否已读取：未核实/实际依据。
```

## 工作约定（Liu 2026-11-23 定，后续都这么做）

- 开工先读本文件，再 `Update-Maitian.ps1 -CheckOnly` 核对服务。
- 每次改动后更新本文件的「今天做过的改动」「待办」，发布入口相关再写 `publishing-status-20261123.md`。
- 三组自测通过才重启；重启后把 PID、备份路径、契约写进文档。
- 改动提交 Git；只讲摘要，关键结论必须落盘。

## 必读顺序

1. 本文件 → 2. `repo/docs/publish-api.md` → 3. `repo/docs/ai-publish-prompt.md` → 4. `repo/docs/publishing-status-20261123.md` → 5. `repo/docs/issue-register.md` 顶部。

项目调度台已接入总览与内页的共同导航。进入调度台时只更换内容区域，顶栏仍可切换其他模块。CLI 设置提供批量切换，管理员确认目标后同时更新已有 Agent、局部节点及新建默认值。

2026-12-04 Agent工作室已移至总览左侧。CLI 全量批量切换、智谱网页授权和其他 CLI 的登录或配置入口已上线，画布连线和箭头统一为灰色。165 项及麦田三项回归通过。正式 PID 39520，原报错的登录接口已返回 200；正式浏览器读回 6 个选项，4 个已检测到启动文件。账户最终授权由本人完成，未读取凭据或更改正式 CLI。验收见 evidence/cli-login-nav-20261204/。

2026-12-06 栏目按账户类型各自一套。`publish_columns` 增加 `account_group` 列，名称唯一从全库改为（账户类型 + 名称），AI类和日常类可以各有一个同名栏目。启动时自动把旧结构换成新结构：旧记录的类型取自工作台的 `column_group/<名>` 登记，没有登记或没有这张表就归 AI类。正式库 16:00 已完成转换，按工作台 12-05 的规则直接重启、未做备份；旧表结构见提交 6067366 之前的 `src/prep-columns.mjs`。`POST /api/prep/columns` 用网址里的 `group=` 决定栏目属于哪个类型，发布状态页的保存请求已带上；`GET /api/prep/status` 的 `columns` 只返回当前类型的栏目，并多带一个 `group` 字段。`/api/prep/contract`、评论页和 `ai-prompt` 仍返回全部类型的栏目，没改。

这条改动 16:00 上线时漏跑了本文件要求的三组自测，也没写这里的记录；16:15 工作台评审时发现并补上：三组自测和 `tests/` 12 项通过，新增的旧库升级用例在工作台 `tests/column-library.test.mjs`。正式页面（16:30，PID 22796）：AI类 下发布状态页的栏目管理只列 AI热点新闻、AI干货、日常水贴；接口 `?group=daily` 下新建的栏目落在 daily。没做：两个类型有同名栏目时，在其中一类改名不会回填历史稿件（只按名字分不清是哪一类的稿）。工作室一侧的对应改动和完整评审见工作台 `docs/CATEGORY-UNIFICATION.md`。

2026-12-06 发布状态页不再管理栏目。工作台 Liu 定栏目的新建、改名、删除只在 Agent 工作室做，发布状态页的「管理栏目」按钮和面板已删除（`src/web/prepare-page.js`、`src/web/mt.css`），页面上不再出现「管理栏目」。`POST /api/prep/columns` 接口不变，工作室经它改栏目，网址里带 `group=`。上一条写的「`GET /api/prep/status` 的 `columns` 只返回当前类型的栏目，并多带一个 `group` 字段」已撤回，恢复原样。`l1-web-selftest.mjs`、`prep-status-selftest.mjs` 改为断言页面没有栏目管理；`l1-layout-ui-accept.mjs`、`web-headless-accept.mjs` 去掉栏目管理的验收步骤。16:43 三组自测和 `tests/` 12 项通过。16:44 正式重启后页面核对（PID 2172）：发布状态页没有「管理栏目」，143 条记录和筛选照常。没跑通：`l1-layout-ui-accept.mjs`，以及 `web-headless-accept.mjs` 的 x-accounts、x-publication-proof 两项；用提交 2b3fdd9 单独检出、跳过已删除的栏目步骤后跑，卡在同样三处，是这轮之前就有的。
