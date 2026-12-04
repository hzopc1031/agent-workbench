# 麦田平台验收补查

2026-11-29，北京时间。接着[逐项实测](button-audit-20261129.md)核对未验收的外部平台。此前的 212 项按钮和接口检查保留为产品界面证据。此处使用正式回执和原始截图核对真实平台行为，不重复执行已有内容。

| 项目 | 已取得的真实证据 | 仍需确认 |
| --- | --- | --- |
| X Peanut 账号与采集 | 11/29 已有账号核验成功回执。零点补采该号 18 篇。 | 下一次定时批次。 |
| X Suki 账号与采集 | 账号核验通过，11/29 11:01 实际采集当天 8 篇，另有补采 2 篇。 | 下一次定时批次。 |
| X Peanut 发帖 | 今日 17:35 原稿 `2fea360b-92bc-4964-a763-cd6c88bcc195` 经过麦田一次提交，调用方在 X 核验了作者、全文、实际来源和公开帖 `2126973350933365170`。 | 麦田本条内置公开回执仍为 `unknown`，保留原记录，不重复提交。19:10 已登记的 `2126996918115148184` 是另外一条已发回执，不能用来核销这笔。 |
| X Suki 发帖 | 11/29 10:44，经正式麦田一次纯文发布，麦田与 X 均核验通过。Suki 双图草稿已有原草稿重开证据。 | 两个账号各自的正式配图提交矩阵尚未满。 |
| X Peanut / Suki 评论 | 正式 GET 回执存有 Peanut 136 条、Suki 48 条已发并核验。分别抽一条，确认只提交一次、账号一致、新评论 ID 对应原帖和直接父评论，原始核验图均 HTTP 200。 | 已证明两号实际执行；这次补查只读原回执，没有新增评论。 |
| 小红书、公众号 | 11/29 零点批次两平台均因未核实账号而结束。API 原先仍用 11/22 和 11/21 的确认记录显示「已登录」，复现状态不一致。 | 需本人在对应专用窗口完成核验后，逐个实采。小红书公开发布需要具体稿件批准，公众号只需存草稿并读回。 |
| 其他原生平台 | B站、抖音、视频号、YouTube、Instagram 近期没有本机已确认的登录回执。目前隔离浏览器已覆盖平台设置/登记等操作。 | 真实外部采集和视频预填需要已配置账号、对应素材及本人平台核验。 |
| 麦田自然零点采集 | 11/29 00:27 由麦田启动补采，实际完成状态为部分成功。当前已启用北京时间 00:00 后台定时。 | 11/30 00:00 后只读确认新批次实际时间和各平台结果。 |

证据：[两号和两国内平台当前回执](../../evidence/platform-followup-20261129/before.json)，[Peanut 评论原图](../../evidence/platform-followup-20261129/x-peanutpair-actual-comment.png)，[Suki 评论原图](../../evidence/platform-followup-20261129/x-sukicode-actual-comment.png)，[Peanut 当次调用方回执](<../../../AI发帖助手/publish-jobs/daily-ai-curation/2026-11-29/1730/执行记录.md>)，[Suki 发帖和采集台账](acceptance-matrix-20261128.md)。

## 登录提示修复

旧回执只匹配已知的账号核验失败，并要求它晚于历史确认。新回执由采集进程发出明确的「未核实」事件。由此显示「登录待确认」，保留以前确认的时间和原始错误。粉丝数据读取失败等普通异常不会把账号标成未登录。后来成功核验会恢复「已登录」。没有改动现有登录资料或历史采集回执。

20:37 备份并重启 `10808 → 26892`，首页 200、契约 v4。修复前 1440px 和 390px 的四次检查均复现，修复后四次均通过，展开各自的错误详情能读到原错误。首次复测窄屏沿用了桌面已展开的 DOM，再点导致合上。重新载入各个视口后四次均通过，保留前一次结果。正式接口核对了原采集失败、原零点回执、两号身份时间保持相同，独立测试 Chrome 端口已退出。41 项本地回归通过。[上线记录](../../evidence/platform-followup-20261129/maintenance.json)，[复现](../../evidence/platform-followup-20261129/browser-before/results.json)，[首次复测](../../evidence/platform-followup-20261129/browser/results.json)，[最终复测及原图](../../evidence/platform-followup-20261129/browser-final/results.json)，[正式读回](../../evidence/platform-followup-20261129/after.json)，[一致性核对](../../evidence/platform-followup-20261129/verified.json)，[本地回归](../../evidence/platform-followup-20261129/selftests/results.json)

## 正式平台登录和采集续办

20:49 由正式 8787 发起小红书登录核验。开始时 9340 对应的工作台采集专用 Chrome 未运行；新窗口由麦田启动。第一次真实页面要求登录，Liu 扫码后进入账号核验，但窗口先结束，原回执为失败。20:51 通过原入口、原专用目录重新检查，已确认 `TwoPeanuts` 真实登录，未要求重复扫码，接着触发当日采集。两轮登录和实际采集分别保留时间戳。[实时回执](../../evidence/platform-followup-20261129/live-xhs.jsonl)

本机用于发布的专用资料与麦田默认采集资料是不同目录。此次采用麦田现有 9340（小红书）和 9342（公众号）的指定采集配置，不操作常用 Chrome、不读取或移动登录资料。两平台操作按麦田互斥约束串行。

20:54 小红书正式采集完成。当天范围从 00:00 至触发时 20:51，确认遍历完成，4 篇、累计浏览 75、1 点赞、1 收藏、无日期未知作品。[正式采集回执和统计](../../evidence/platform-followup-20261129/xhs-collection-verified.json)

20:54:15 公众号开始在独立专用窗口核验，20:54:25 读到明确的登录页，待本人用微信扫码并确认。[实时回执](../../evidence/platform-followup-20261129/live-wechat.jsonl)

20:55 把同一个公众号扫码窗口置前。20:58 当前仍等手机确认，预计 21:04 本轮登录超时。已核对小红书正式统计和采集回执均为 4 篇，9340 已关闭。公众号 9342 为本次仍在等待扫码的窗口。[正式统计及窗口读回](../../evidence/platform-followup-20261129/live-readback.json)

21:07 旧公众号窗口超时后按 Liu 要求从麦田重开。Liu 扫码确认，21:07:42 正式回执确认 `TwoPeanuts的AI`，随后在同一采集配置启动当日实采。[实时回执](../../evidence/platform-followup-20261129/live-wechat.jsonl)

21:13 首轮采集达到 120 轮，未写库。独立只读核验显示原「发表记录」匹配把同一个链接和子标签当作两个候选，始终停在后台首页。进入正确列表后又发现日期在作品容器的同组字段内，格式有「11月23日」及「星期二 11:34」。现以唯一可操作的父节点定位，按北京时间基准解析同组日期，并识别真实分页末页。真实只读检查成功走完第 1 到第 6 页。列表中范围内没有可识别稳定 ID 的行会标记覆盖不全。[首次失败](../../evidence/platform-followup-20261129/wechat-first-collection.json)，[定位证据](../../evidence/platform-followup-20261129/wechat-list-full.json)

21:19 四组关联回归通过，备份重启 `26892 → 27116`，首页 HTTP 200、契约 v4。用同一个已核验账号重新运行正式采集。[上线回执](../../evidence/platform-followup-20261129/wechat-maintenance.json)，[复测过程](../../evidence/platform-followup-20261129/wechat-fixed-collection.jsonl)

21:20:40 正式复测成功。从北京时间 00:00 至发起时 21:19 完成列表遍历，当日 0 篇、日期未知 0，工作台统计再次读回同为 0。平台粉丝总数此次未读到，保留暂无。小红书和公众号本轮自开的采集窗口均已关闭。[正式采集回执及窗口确认](../../evidence/platform-followup-20261129/wechat-collection-verified.json)

## 公众号粉丝与草稿补测

21:27 独立只读核验公众号后台首页。总用户数为 17，渲染为同一个卡片的「总用户数」和「17」两行。旁边的 37 是其他指标，旧提取器没有为 17 归因。修复首页卡片结构的读取，数据冲突仍保留未知。关联回归首次因夹具假设必须有四次身份检查失败。改为在实际末页后模拟换号，确保写入前检查仍能拒绝。21:32 四组测试通过并备份重启 `27116 → 5916`，接着用正式采集验收入库。[现场字段证据](../../evidence/platform-followup-20261129/wechat-fans-probe.json)，[首次回归](../../evidence/platform-followup-20261129/fans-l1-wechat-selftest.log)，[重启回执](../../evidence/platform-followup-20261129/fans-maintenance.json)

21:35:38 正式采集通过，公众号今日作品 0 篇，后台总用户数 17 已入库。生产统计 API 读回与微信后台独立值一致。9335 和 9342 均已退出。[实采过程](../../evidence/platform-followup-20261129/fans-collection.jsonl)，[生产读回](../../evidence/platform-followup-20261129/wechat-fans-verified.json)

公众号草稿使用发布专用配置 9335，和 9342 采集资料分开。原发布工具的实际工作标签显示扫码登录，打开新的同目录扫码窗后等待 300 秒超时，已关闭该窗口。内部验收稿 `508c65f3-ec3d-4e40-ba92-bd9968d715c9` 已通过麦田校验，准备 `ed15d213-fe83-43cb-818f-a901dfedbfca`。只待重新完成 9335 扫码，然后沿该原 ID 存草稿并读回。这次尚未触发草稿保存。[登录预检](../../evidence/platform-followup-20261129/wechat-draft-status.json)，[扫码结果](../../evidence/platform-followup-20261129/wechat-draft-login.json)，[麦田检查回执](../../evidence/platform-followup-20261129/wechat-draft-qa-prepare.json)

正式接口再次确认，B站、抖音、视频号、YouTube、Instagram 均无已配置账号。小红书公开发布仍待明确获准出稿，尚无本轮公开链接。11/30 的自然凌晨批次尚未到执行时间。
