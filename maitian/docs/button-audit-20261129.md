# 麦田逐项实测与缺陷复验

2026-11-29 20:06–20:24，北京时间。开始时正式版本 `3535564`，麦田 `127.0.0.1:8787`。以 Chrome 鼠标操作、页面读回、请求回执和原始窗口截图为证。正式库的读取和隔离库的写入都记入本表。涉及平台发布、登录或采集的写请求在本轮拦截或采用隔离执行器，不计作新的平台成功。

十项缺陷已修复。正式页面及拦截请求复验共 212 项，212 项通过。包括 1440px 与 390px 两种窗口的 114 项常规检查、50 项重启后扩展检查、6 项异常回执检查、42 项总览按钮检查。四个临时 Chrome 测试端口已退出。[计数和关闭证据](../../evidence/button-audit-20261129/summary.json)

此外，隔离真实 Chrome 场景桌面、窄屏各 18 项通过，视频工程和原生平台设置两组补测通过，完整本地回归 41 项通过。初跑在浏览器关闭和取消时序有两项失败，保留原日志，同一版本允许正常本机隔离 Chrome 运行后全部通过。[完整回归](../../evidence/button-audit-20261129/selftests-escalated/results.json)，[初次回归](../../evidence/button-audit-20261129/selftests-final/results.json)

20:21 使用既有维护脚本备份并重启，PID `16860 → 10808`，契约 v4，首页 HTTP 200。新页面及四个静态脚本的正式响应与源码逐字节一致。11/28 的零点批次结果仍为部分成功。[维护及备份路径](../../evidence/button-audit-20261129/maintenance.json)，[重启后读回](../../evidence/button-audit-20261129/post-restart.json)

## 已复现的问题

| 编号 | 复现与证据 | 修复后的预期 |
| --- | --- | --- |
| 01 | 登录范围选 Suki，从作品库进一条 Suki 作品，点「采集」及「取链接」。两个请求均无 `accountId`，服务端原路径回退 `default`。两次点击在抵达服务前拦截。见扩展原始结果的 `suki-click-collect` 和 `suki-click-sync`。 | 以作品公开链接或同条作品的观测账号匹配本机账号。按钮显示 @账号，请求传对应 ID。从 Peanut 视图直接打开 Suki 作品也应发出 Suki ID。 |
| 02 | 在全部平台点「登录与采集」，普通平台 URL 已变更，但卡片在桌面视口下方约 1091px，手机更远。hash 处理覆盖定位滚动。 | 点各入口时把对应卡片滚进当前视野。 |
| 03 | 同一入口的 X 走 `#/system/x`，页面连定位节点都没有。与 02 共用一个入口。 | X 账户区有对应锚点，点击定位到 X 账户区。 |
| 04 | 作品详情「准备发布」能跳转，但目的页忽略了来源作品。 | 「查看发布入口」保留作品名和返回链接，说明由 AI 提交原稿。 |
| 05 | 展开「采集范围与运行说明」。正式接口返回 `provider: workbench`，文字仍说 Codex 必须运行。 | 实际配置为麦田后台时，只列电脑和麦田服务所需状态。 |
| 06 | 浏览器设为美国洛杉矶，在视频号登记输入北京时间 `11/28 12:15`。浏览器发出 `20:15Z`，应为 `04:15Z`。拦截请求未写库。 | 输入按北京时间计算，与浏览器系统时区无关。 |
| 07 | 正式发布状态页的控件清单里没有「视频工程」，但直接访问原路由可打开，且工具文档保留该入口。 | 发布状态页可点击进入视频工程。 |
| 08 | 将失败筛选请求延迟 950ms，随后立即选「已发送」。实际只发出失败筛选请求，页面下拉显示「已发送」，列表仍为 13 条 `failed`。 | 前一响应不覆盖新的筛选。最新请求跟进，列表与最终选择一致。 |
| 09 | 视频号登记页输入标题、日期和链接，复现接口返回 400 时输入归零、面板收起。本测试在浏览器层返回相同格式的已知业务错误。 | 错误在原表单显示，可直接修正所填内容。 |
| 10 | 打开不存在的原稿记录链接，原页面只显示通用发布说明。 | 明确提示目标记录未找到，定时刷新后提示仍在。 |

原始证据按上述编号在以下文件内检索用例 ID。[正式首轮](../../evidence/button-audit-20261129/production/results.json)，[正式扩展首轮](../../evidence/button-audit-20261129/extended/results.json)，[异常路径首轮](../../evidence/button-audit-20261129/edges/results.json)。每条结果带 UTC 时间、期望、实际值和相应截图文件名。浏览器实际点击用于按钮、链接和折叠面板，下拉选项用浏览器控件的 change 事件，截图为 Chrome 直接输出的原始 PNG。

## 功能与控件台账

| 位置 | 操作步骤和验收结果 | 原始证据 |
| --- | --- | --- |
| 顶栏与总览 | 点 7 个工作台导航，检查 URL 和当前高亮。切换 Suki 后核对实际 `xAccount` 查询和返回账号。两种宽度各点 18 个时间轴作品，以及管理平台、零点回执、完整统计 3 个入口。项目调度台 3351 返回连接拒绝，站点转化配置为关闭。 | [扩展复验](../../evidence/button-audit-20261129/extended-final/results.json)，[总览按钮](../../evidence/button-audit-20261129/home-controls/results.json)，[调度台探测](../../evidence/button-audit-20261129/project-dashboard.json) |
| 数据统计 | 依次展开全量、历史累计/跨日、采集范围，切换作品后比对标题。 | [正式复验](../../evidence/button-audit-20261129/production-retest/results.json) |
| 作品库 | 下一页、上一页、无结果搜索、重置、筛 X、点作品、返回。检查作品标题和链接传参。 | [正式复验](../../evidence/button-audit-20261129/production-retest/results.json)，[扩展复验](../../evidence/button-audit-20261129/extended-final/results.json) |
| 发布日历 | 上周、下周、回本周、从日历点开作品。 | [正式复验](../../evidence/button-audit-20261129/production-retest/results.json) |
| 发布状态、栏目 | 展开栏目管理、逐个打开编辑、取消编辑、收起、逐个栏目筛选、打开一条失败回执、读回真实剪贴板。创/改栏目的真正数据库写入和刷新通过隔离库验收。 | [正式复验](../../evidence/button-audit-20261129/production-retest/results.json)，[隔离桌面](../../evidence/button-audit-20261129/desktop/results.json)，[隔离窄屏](../../evidence/button-audit-20261129/narrow/results.json) |
| 评论 | 两宽度各筛全状态、前后翻页、复制接入指令、展开首页已加载评论的详情，各读取 92 个 PNG 链接。取消待发、回复框错目标/错账户拦截走隔离。评论原帖/回复关系以已有回执记录为依据。 | [正式复验](../../evidence/button-audit-20261129/production-retest/results.json)，[异常复验](../../evidence/button-audit-20261129/edges-retest/results.json)，[隔离评论](../../evidence/button-audit-20261129/desktop/comments/results.json) |
| 账号与采集 | 四个高级折叠区、八个「登录与采集」入口、平台表单时间参数、Suki 两按钮的账号参数。新增 X 槽、接入已有账号、显示/确认/取消登录、常用平台添加/移除、保存账号名、作品登记和状态刷新，在隔离库/模拟执行器验证。 | [扩展复验](../../evidence/button-audit-20261129/extended-final/results.json)，[原生平台](../../evidence/button-audit-20261129/native-platform-final/after/results.json)，[隔离桌面](../../evidence/button-audit-20261129/desktop/results.json)，[隔离窄屏](../../evidence/button-audit-20261129/narrow/results.json) |
| 视频工程 | 正式历史面板、助手 ZIP、返回发布状态。真实 Chrome 读取实际 MP4 和封面，在隔离工作台执行校验、下载、错误影片拒绝、预填回执和作品关联。预填扩展由隔离模拟响应，未打开外部创作页。 | [扩展复验](../../evidence/button-audit-20261129/extended-final/results.json)，[视频复验](../../evidence/button-audit-20261129/video-final/video/results.json)，[运行日志](../../evidence/button-audit-20261129/video-final.log) |
| 后台零点采集 | 当日已发生的独立后台运行记录仍可读。此次验证页面说明及既有回执，未等待到 11/30 的自然触发。 | [正式复验](../../evidence/button-audit-20261129/production-retest/results.json)，[后台运维证据](acceptance-matrix-20261128.md#麦田后台定时复测2026-11-29北京时间) |
| 外部平台链路 | 本轮没有新发公开帖或评论，没有接管登录窗口。已有 Suki 实发、两号身份检查、一次 Suki 实采及之前评论核验仍以各自原始记录为准。此轮不能据此认定全部平台的登录、正式采集、发布和评论都通过。 | [之前实测台账](acceptance-matrix-20261128.md) |

## 复跑办法

项目根目录运行 `evidence/button-audit-20261129/production-audit.mjs`（Node），分别传 `--retest`、`--extended --retest --final`、`--edges --retest` 和 `--home-controls`。原始首轮和复测用不同子目录。测试浏览器使用空白独立配置，脚本最终关闭该浏览器。测试不发送账号凭据，正式页面写请求在浏览器通道拦截。除逐个操作的总览时间轴外，重复列表按钮按控件行为和代表性真实记录验证，页面完整清单在每轮 JSON 的 `inventory` 中。条件性「切到窗口」本轮正式库未出现可激活记录。页面曾显示的历史平台已登录状态不等于这轮重新认证。
