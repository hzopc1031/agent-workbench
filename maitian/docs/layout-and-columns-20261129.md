# 麦田页面与 X 评论栏目验收

2026-11-29 21:50–22:05（北京时间），Codex。范围来自项目根 [后续要做的以及当前的问题.md](../../后续要做的以及当前的问题.md)，共五项。基线提交 `6d52988`。下列正式测试使用本机 8787、真实库和独立空白 Chrome，只允许回环 GET。提交和编辑评论的测试使用隔离 SQLite 与实际 HTTP 处理器。

| 测试 | 步骤与预期 | 实际结果 | 原始证据 |
| --- | --- | --- | --- |
| 账号卡片 | 打开账号与采集，在 1440、1204、880、390 px 核对 X 表单、两个账号和下方平台卡片的边界 | 旧页面四种宽度上下间距都是 0 px。修复后上下及账号之间均为 16 px，横向溢出 0 px | [修复前数据](../../evidence/layout-and-columns-20261129/before/results.json)、[1204 px 截图](../../evidence/layout-and-columns-20261129/after/1204-cards.png)、[390 px 截图](../../evidence/layout-and-columns-20261129/after/390-cards.png) |
| 评论列表 | 打开正式评论页，量首条高度、展开详情。隔离浏览器用双行正文验证换行和已发送链接 | 1440 px 从 368 降至 100 px，390 px 从 430 降至 143 px。正文保持换行，详情可展开查看原帖、回复对象、来源和回执 | [桌面](../../evidence/layout-and-columns-20261129/after/1440-comments.png)、[手机](../../evidence/layout-and-columns-20261129/after/390-comments.png)、[隔离结果](../../evidence/layout-and-columns-20261129/isolated-narrow/results.json) |
| 数据统计 | 开 1440 和 390 px 的数据统计页，核对历史指标、作品排行与今日统计的顺序 | 历史累计数据先显示，X 排行在今日汇总上方。今日缺失和部分采集状态沿用原始数据。修复前屏幕首先呈现今日摘要，易让已有历史数据被忽略 | [修复前](../../evidence/layout-and-columns-20261129/before/390-traffic.png)、[修复后](../../evidence/layout-and-columns-20261129/after/390-traffic.png) |
| X 按浏览量和点赞排序 | 鼠标点两种排序，逐行对照两账号 /api/overview 中的实际作品 ID 和指标。Peanut 翻到第二页再返回，点标题打开作品详情 | Peanut 269 篇，浏览量和点赞数分别有 269 和 233 篇，首位 2796 浏览、115 点赞。Suki 11 篇，分别有 11 和 7 篇，首位 895 浏览、37 点赞。未采到的值排在已知值之后，显示「暂无」 | [正式结果](../../evidence/layout-and-columns-20261129/after/results.json)、[第二页](../../evidence/layout-and-columns-20261129/after/1440-traffic-page-2.png)、[Suki 点赞](../../evidence/layout-and-columns-20261129/after/390-suki-traffic-likes.png) |
| 评论栏目 | 正式页切换「未填写栏目」和已有栏目，核对实时 AI 指令。隔离服务测试新任务漏填或错填校验、旧记录补填、组合筛选、刷新保持和旧请求防重 | 新评论必填 `input.column`，从帖子共用栏目选择。旧评论保留「未填写栏目」，可在详情补填。隔离测试编辑原 unknown 记录后读回同 ID、同状态，执行与防重信息保持 | [正式筛选](../../evidence/layout-and-columns-20261129/after/390-comment-filter.png)、[API 测试](../../evidence/layout-and-columns-20261129/selftests/comments.log)、[桌面隔离结果](../../evidence/layout-and-columns-20261129/isolated-suite/results.json) |

首次正式复测的 390 px 排行，长标题把指标列挤进了横向滚动区，保留[首轮截图](../../evidence/layout-and-columns-20261129/after-first-pass/390-traffic-likes.png)。调整表格列宽和标题换行后，1440 与 390 px 的排行横向溢出均为 0，两列指标同屏可读。最终 [390 px 点赞截图](../../evidence/layout-and-columns-20261129/after/390-traffic-likes.png)。

## 部署与复核

- 22:01 维护窗口空闲，SQLite 备份 `hub-before-20261129-220125-195.db`，进程 `5916 → 24416`，正式首页 200，发布契约 v4，评论契约 v2。最终表格列宽由服务直接读取的新 CSS 提供。 [维护回执](../../evidence/publish-redesign-20261123/maintenance-20261129-220125-195.json)
- 四组节点回归通过，桌面 18 个隔离 Chrome 场景通过，540 px 请求宽度下四项重点场景通过。正式 GET-only 审计保留 8 个修复前及 17 个修复后截图和数据。窗口验证完成后关闭，本次测试端口 19587 已退出。 [回归日志](../../evidence/layout-and-columns-20261129/selftests/)、[隔离总结果](../../evidence/layout-and-columns-20261129/isolated-suite/results.json)、[正式总结果](../../evidence/layout-and-columns-20261129/after/results.json)
- 实库 212 条评论和 212 条请求连同栏目、发布、准备、账号六张表，与备份逐行摘要一致。本次验收没有平台提交。 [摘要](../../evidence/layout-and-columns-20261129/protected-tables.json)
- 调用方若缓存旧版评论请求，需要重新读取 [评论 API](comments-api.md) 或页面「复制 AI 评论接入指令」，把 `input.column` 加入新任务。旧请求按原 ID 查看，历史未填栏目由用户按实际内容补录。

## 按发布日期排行与 X 卡片等高

2026-11-29 22:15–22:22（北京时间），基线 `3217c0d`。Liu 要求数据统计能按天查看当日发布的最热 X 帖子，并指出并排账号卡片高度不齐。

| 测试 | 步骤与预期 | 实际结果 | 证据 |
| --- | --- | --- | --- |
| 当日与历史排行 | 打开「数据统计」，默认看今天。点击昨天、全部历史，选日期，切换浏览量或点赞数。用两个账号的 /api/overview 核对作品 ID、北京时间和指标 | 正式 1440 和 390 px 一致。11 月 29 日 Suki 8 篇，最高 29 浏览、2 赞。Peanut 当天入库 0，昨天 18 篇，最高 320 浏览；空日显示所选日期暂无入库。全部历史翻到第二页后选择日期回到第一页 | [正式总结果](../../evidence/traffic-dates-20261129/live/results.json)、[Suki 手机排行](../../evidence/traffic-dates-20261129/live/390-suki-today-views.png)、[Peanut 昨天](../../evidence/traffic-dates-20261129/live/1440-peanut-yesterday.png) |
| 北京时间日界 | 在隔离库放入 23:59:59 和 00:00:01 的两篇，打开真实浏览器切换日期和排序 | 前一条只进入昨天，后一条进入今天。浏览量和点赞排序、全部历史、手工选日期后的空态均通过 | [隔离 Chrome 结果](../../evidence/traffic-dates-20261129/isolated-final/results.json) |
| 账号卡片等高 | 对照原状态，核对 1440、1204、880 px 的并排高度。在 1204 px 展开生活号历史登录提示，再测 390 px 单列 | 旧布局由各卡内容撑高，生活号多了一段历史登录提示。现在同一行上下对齐，1204 px 展开前均 443 px，展开后均 504 px。手机正常单列，卡间距 16 px | [1204 px](../../evidence/traffic-dates-20261129/live/1204-cards.png)、[展开后](../../evidence/traffic-dates-20261129/live/1204-cards-expanded.png)、[手机](../../evidence/traffic-dates-20261129/live/390-cards.png) |

日期筛选只作用于 X 作品排行。排行榜按帖子发布日期筛选，指标取最近一次采集的累计值，其他跨平台历史汇总仍显示整体数据。三组项目回归、三个隔离 Chrome 场景和正式只读审计通过。现服 8787 的 PID 24416 已直接提供更新后的页面和样式，刷新即可加载。正式测试使用新建临时浏览器，只读麦田，结束后已关闭。 [回归日志](../../evidence/traffic-dates-20261129/selftests/)

## 11 月 30 日指标缺失排查

2026-11-30 21:06–21:10（北京时间）。Liu 提供的排行和「今日发布作品」截图都指向 11 月 30 日。正式接口与只读 SQLite 回执对照如下。 [正式读回](../../evidence/missing-metrics-20261130/local-before.json)、[按天回执](../../evidence/missing-metrics-20261130/daily-receipts.json)

- Peanut 11 月 30 日 20:58 的采集写入 17 篇、2472 浏览，17 篇的点赞、回复、书签和转帖字段全部为 `null`。11 月 29 日的 18 篇日采集回执也只有浏览量。页面按接口显示「暂无」。
- 小红书和公众号没有 11 月 30 日当日发布作品的采集回执。11 月 30 日零点任务成功完成 11 月 29 日采集，小红书 4 篇，公众号 0 篇。小红书「当日部分更新」指 4 篇在当天零点获得新观测，作品的发布日期仍属于前一天。
- 旧 X 采集器只读汇总标签。复现了具体解析缺陷，中文 `、` 和 `。` 会让对应计数解析失败。例如 `2 条回复、3 次转帖、7 次点赞、4 个书签、734 次查看` 被旧解析器读成只有 734 浏览。现支持 Unicode 标点，汇总缺项时补读同一帖可见操作按钮上的明确数字。保留明确的零，隐藏控件、引用帖的数字、文字按钮均不计入。 [旧版失败](../../evidence/missing-metrics-20261130/parser-before.log)、[隔离 Chrome 读回](../../evidence/missing-metrics-20261130/chrome-fixture.json)
- 五组回归通过。独立未登录浏览器打开两篇公开帖后落到站点根路径，未取得这次采集时的实际详情标签，确切现场标签仍待核对。正式记录未补采。下次麦田启动 X 采集子进程时从磁盘读取新解析器，当前服务 PID 24416 可继续使用。 [公开读取结果](../../evidence/missing-metrics-20261130/public-before.json)、[X 回归](../../evidence/missing-metrics-20261130/l1-x.log)
