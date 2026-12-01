# Agent Workbench

Agent 工作台

在一个本地工作台管理 Agent 和工作流项目，查看进展、阻塞和结束汇报。

## 本机运行

需要 Node.js 24。克隆后运行 `git submodule update --init` 检出固定版本的 Autoloop。

运行 `npm start`，打开 [本机工作台](http://127.0.0.1:3351/)；依赖及数据库由 Node 自带。页面有「同步来源」，同步和查询均为只读采集，查询历史和本地记录保存在忽略目录 `.local/`。

工作室是项目入口。「新建项目」可选择 Agent 或工作流。Agent 项目是全局节点，为它选择数据来源后，多个工作流项目可以引用它。修改 Agent 后，各处引用会显示新配置。本机同步到的路径从「管理工作目录」查看，用于查询、规划和关联会话。

在工作室的 Agent 分类打开 **Egg Bot**。输入一句描述并点击「生成并创建」，工作台会用选定的 CLI 按当前创建规则生成 Agent 或工作流，并保存到 SQLite。工作流优先引用已有全局 Agent，需要新建的 Agent 会一起保存。创建后也可手动编辑配置。

- 「Egg Bot → 配置 CLI」选择生成项目用的 Codex 或 DSH。默认 Codex，选择会保存。
- 左侧「CLI 设置」集中配置各自的安装目录。填启动文件所在目录，留空使用 PATH 自动查找。
- 其他本地 AI 可先运行 `node scripts/studio.mjs contract` 核对实际支持的字段和已有 Agent，再运行 `node scripts/studio.mjs create "要创建的 Agent 或工作流"`。这与 Egg Bot 使用同一个创建接口。

普通 Agent 在新建或编辑时可指定执行 CLI。点普通 Bot 卡片打开会话，可以接着问、运行已绑定的预设任务，并阅读手动和定时结果。卡片下方的「编辑」打开配置。工作流在画布添加、拖动、连接节点，进会话展开各轮的「节点输出」。

Agent 和工作流统一叫 Bot。Bot 的「定时规则」显示绑定规则和下次执行，删除 Bot 会移除绑定规则。原生自动化用 `npm run autoloop` 启动。规则和连接说明见 [Autoloop](docs/AUTOLOOP.md)。

每张卡片右下角有「置顶」或「取消置顶」按钮。置顶卡片会在当前列表排到前面，显示「已置顶」，选择保存到本机。

工作室右上的「统一询问」按所选工作目录和来源汇总进展。「目录规划下发」把任务写入所选目录的规划，满足条件时也能明确选择并确认通知 Codex 原会话。「管理工作目录」查看、登记本机目录和对应的 Agent 会话。

## 给 Agent 上报

从「工作室 → 管理工作目录」打开对应目录。地址中 `#directories/` 后是目录 ID，汇报接口继续用 `projectId` 接收这个值。准备一个 UTF-8 JSON 文件，通过 `node scripts/report.mjs submit <文件>` 提交。

```json
{
  "projectId": "<工作目录 ID>",
  "agent": "codex",
  "runId": "同一轮的固定编号",
  "eventId": "本条汇报的唯一编号",
  "kind": "stage",
  "title": "已完成第一阶段",
  "body": "简要记录进展及证据路径。"
}
```

`agent` 可为 `codex`、`dsh`、`grok`，`kind` 可为 `stage`、`blocked`、`decision`、`finished`。可选 `taskId` 关联本地任务。重试保留原 `eventId`。需要人工答复时用 `decision`，之后执行 `node scripts/report.mjs answer <agent> <eventId>` 读回答复。相同轮次的阶段更新会合并显示，但完整时间线可读。


## 本机配置与测试

先在本机配置所需的 Codex CLI 或 DSH CLI。工作台可单独指定各 CLI 安装目录。通过 `DSH_HOME` 可指定 DSH 数据目录，默认读取当前用户目录下的 `.dsh`。

运行 `npm test` 执行测试。
