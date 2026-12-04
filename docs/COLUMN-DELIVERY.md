# 定时工作流的栏目交稿

工作流可以将研究、写作和核稿放在各自的局部节点。写作节点把完整稿件放入 `submission`，核验节点把结论放入 `decision`。在两条连线的终点使用 `editorial.deliver`。核验不通过时结束本轮，无法核验时报告阻塞。手动画布允许预览稿件。

## 本机设置

在 `.local/maitian-columns.json` 中按工作流 ID 配置。每项包含末节点 ID（`nodeId`）、规则名称（`rule`）、时区和授权时点（`timezone`、`times`）、栏目和账号（`column`、`handle`）、授权方式（`mode` 为 `draft` 或 `publish`）、运行目录（`jobs`）、查重文件（`checkFiles`）、运行键和麦田备注前缀（`keyPrefix`、`slotPrefix`）。`activationFile` 指向具有布尔值 `active` 的本地切换记录。使用本机栏目计权限制时另设 `weightModule` 和 `maxWeight`。

运行目录中的 `history.json` 需要已有 `runs` 数组。每轮的原稿、麦田原 ID 和回执保存在该栏目的日期和时点目录。新栏目可以先初始化空台账；已有栏目的历史读取失败时应先修复读取。

写作节点应预留正文计权余量。独立核稿之前的「文案检查与标题盲测」和末端投递使用同一个栏目的计权配置。草稿及手动预览也遵守正式投递的长度。

配置完成后运行以下命令。插件包摘要覆盖执行代码、本机授权和清单。改变这些内容后需要重新核对并登记插件。

```sh
node scripts/prepare-column-plugin.mjs
node scripts/tool-plugin.mjs inspect .local/editorial/plugin.json
node scripts/tool-plugin.mjs add .local/editorial/plugin.json --confirm
node scripts/tool-plugin.mjs verify
```

## 运行和恢复

原生调度器提供时段和规则。模型输出不能选择目标账号、计划时段或扩大投递权限。单篇要求审核会收紧为草稿。当前使用麦田普通 X 帖接口，要求 Article 格式的稿件保留在节点记录并提示能力限制。

发送前写入本轮的独占意向文件。中途断线时优先用原稿 ID 查询，确定公开链接或同稿草稿回执后才记为完成。保留原编号及记录；没有证据时请勿删除意向文件、换号或重投。

同一原生轮次重试时，支持回执复核的末节点可以沿用前一次的输入及节点记录，只查询原编号。普通 X 帖遇到链接显示折行时，读回过程在独立查看页匹配账号、原帖、时间和附件数量，逐个验证可见短链接的目的地，比较完整正文。工作台单独保存麦田原状态和此次读回的证据。
