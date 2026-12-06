# 写稿节点默认独立（设计约定，合并需审核）

2026-12-05 定。写稿是最需要反复打磨的环节，默认把研究/选题和写稿分成两个节点。确实需要合并时，先交 Liu 审核，同意后再改。

## 结构

研究/选题（带工具）→ 写稿（纯文本）→ 投递 → 通知。

- 研究节点：联网、读文件、查重；只交研究字段，不写正文。
- 写稿节点：`textOnly`，只挂 `post-writing`；只依据上游字段写，不查资料。

## 字段契约

研究节点输出、写稿节点输入，固定六个：

`material`、`sourceUrls`、`keyDetails`、`boundaries`、`work`、`dedup`

字段缺失时写稿节点直接报「未提供必填输入」，不许自行补资料。

## 为什么

写稿独立后，可以用「用上一轮输入测试」在同一份材料上反复改稿；合并成一步时每跑一次题目和材料都会变，无法打磨。

## 禁止

- 合并研究与写稿前必须先经 Liu 审核。
- 不把 `post-writing` 挂到研究节点上。
- 新增写稿流程照此结构建，写稿节点 id 用 `write`（同一工作流内唯一）。

## 变更后自检

每条流程读回：写稿节点 `textOnly:true`、`skills` 只含 `post-writing`、输入为上述六字段（新建流程是一个 `research`，六项在它里面，见下节）；研究节点不含 `post-writing`。

改完跑 `node scripts/check-write-nodes.mjs`：只读正式库，列出每个带存稿步骤（`editorial.deliver`、`maitian.x-draft`）的任务合规与否，有不合规的退出码为 1。它额外查一条：交给存稿步骤的文字必须来自写稿节点。这条规矩只在本文档和 `AGENTS.md` 里，保存工作流时系统不检查（`config/egg-rules.json` 里只有连线规则）。12-06 18:20 之前脚本只查用 `editorial.deliver` 的任务，「AI 新闻」用 `maitian.x-draft`，没被查到。

## 两个 Agent 之间交完整产物（2026-12-06 补）

项目规则 `outputs.agent-to-agent-full-output`（`config/egg-rules.json`，违反即拒绝保存）：Agent 到 Agent 的连线绑定的是上游的完整产物 `output`，不能绑命名字段。所以新建流程时，研究节点到写稿节点那条线不能按上面的「六字段分别绑定」来建，保存会被 422 拒绝。

新流程的做法（18:09 已在「AI 新闻 · 每小时一条」上建好）：

- 研究节点返回 `{"status":"completed","output":{...}}`，`output` 是对象，六项材料放在这个对象里：`material`、`sourceUrls`、`keyDetails`、`boundaries`、`work`、`dedup`。
- 连线绑定 `output → research`，写稿节点只有一个输入 `research`。运行器把对象原样传给下游（`studio-agent.mjs` 的 `agentResult` 把非字符串的 `output` 记为 `value`，`studio-runner.mjs` 的 `boundProduct` 原样取用）。

存量 7 条流程仍是六字段分别绑定。它们保存时连线没变，违规只给警告（`store.mjs` 的 `bindingsUnchanged`），运行不受影响；改成完整产物的试点另行安排。

## 执行记录：「AI 新闻 · 每小时一条」（2026-12-06 18:09）

这条任务 17:35 新建时把评审和写稿合在一个节点「评审与写稿」，没挂 `post-writing`，节点任务自带一套相反的写法（第一句交代谁做了什么、两到三段像转述新闻）。18:10 Liu 看到它发的微信，问是谁发的、X 格式是不是忘了。18:09 拆成规范结构，改的是任务数据，没有改代码，不用重启：

新闻取材（工具）→ 评审选题（只选、只整理材料，产物是六项对象）→ 写稿（`write`，`textOnly`，只挂 `post-writing`）→ 保存 X 草稿（`maitian.x-draft`）→ 微信通知。

实测（正式页面点「运行」，18:10–18:14）：新闻取材 1 秒；评审选题 93 秒，选中 MSRA 开源 Agent 框架 Freehand 那条，产物六项齐全；写稿 90 秒，标题从「把预设工具全拆了只留 bash」这个反常做法加一个数字开口，有自己的态度和理由，报道没说的（沙箱怎么隔）标了不写；保存 X 草稿 34 秒，稿件 `ea13cee6-c7be-4dce-b745-2c328028f042`，麦田栏目 AI热点新闻；微信通知已入队。页面显示「手动运行 · 已完成 · 总耗时 3 分 39 秒」。

说明：这个任务用 `maitian.x-draft`，手动运行也会真的存草稿并发微信（`editorial.deliver` 手动只预览）；微信通知文字是「标题 + 麦田稿件编号」，不是稿件全文。当天 17:24–18:14 它一共存了 7 条草稿，都未发布。
