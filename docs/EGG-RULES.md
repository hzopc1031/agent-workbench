# Egg Bot 项目规则文件

## 位置
- 规则：`config/egg-rules.json`（环境变量 `AGENT_DESK_EGG_RULES` 可指向别的文件，测试用）
- 格式：`config/egg-rules.schema.json`（文件里的 `$schema` 指向它）
- 代码：`src/egg-rules.mjs`（读取、校验、判断），`src/workflow-graph.mjs`（保存时的接线检查），`server.mjs`（每轮注入和方案检查）

## 字段
| 字段 | 含义 |
| --- | --- |
| `id` | 点分唯一标识，如 `schedule.frequency-evidence` |
| `scope` | `plan.schedule` 检查方案里的定时；`workflow.binding` 检查工作流接线；`plan.context` 只给 Egg 当上下文要求 |
| `condition` | 何时适用：`{field, operator, value?}`，`field` 是点路径（`[]` 表示任一元素），`operator` 为 `present` / `absent` / `equals` |
| `requirement` | 必须满足的要求，按 `type`：`evidence-quote`（该字段必须有用户原话依据，原话要匹配 `quotePattern`）、`input-source-binding`（`source` 等于 `inputSource` 的输入只能接 `from` 指定的工具节点输出）、`consult-context`（动手前先读 `sources` 列出的上下文） |
| `onViolation` | `clarify` 回到用户确认；`reject` 拒绝，返回 422；`warn` 照做，只在结果里带 `warnings` |
| `rationale` | 为什么有这条规则，会写进拒绝原因 |
| `enabled` | `false` 即停用，不进入 Egg 上下文，也不参与检查 |

规则文本是结构化条件，不写口语。不要在这个文件里写具体项目、插件或工作流名称。

## 怎么用
1. 每轮 Egg 请求都会重新读文件，把启用的规则原样放进上下文 `rules`，提示词只要求「必须遵守 rules 中的条目」。改文件不用重启。
2. 方案出来后、保存前，服务端用同一份规则检查：
   - `evidence-quote`：方案的 `evidence` 里要有该字段的 `{field, quote}`，quote 必须逐字出现在本轮 prompt 或同一对话里用户之前的话中，并匹配 `quotePattern`。不满足时按 `onViolation` 处理。`clarify` 会把本轮记为 `clarify`（和 Egg 自己提问一样，用户在原对话里回复即可），不保存任何东西，不写 Autoloop 规则。
   - `input-source-binding`：所有保存工作流的入口（Egg、画布手动保存、本地化、分享）统一检查，违反返回 422 并说明节点、输入和规则。
3. 保存工作流时，`reject` 和 `clarify` 都是拒绝保存，`warn` 不拦截。
4. 规则文件缺失、不是 JSON、字段不合格、id 重复、正则无效时，Egg 请求和工作流保存返回 503，错误里写明文件路径和第几条规则的什么问题；`/api/studio/contract` 的 `rulesError` 同步给出原因。不会静默忽略。

## clarify 为什么两层并行
Egg 看到 `clarify` 规则时应自己返回 `kind=clarify` 提问；它仍然给了没有依据的定时时，服务端兜底拒绝保存并把原因作为问题返回。这样不依赖模型自觉，也不会默认填一个频率。

## 输出字段
- `outputs.agent-to-agent-full-output`：下游是 Agent 时，连线必须绑定完整产物 `output`，上游不要为此定义命名字段。违反则保存时 422。
- `outputs.tool-input-contract`：下游是工具时，上游按该工具 `inputSpecs` 的名称、类型和格式说明定义并填写字段；字段名和类型须与 `inputSpecs` 一致。Agent 定义了却没有被任何工具节点消费的命名输出也会被拒绝。
- `outputs.tool-output-fields`：上游是工具、下游是 Agent 时，连线须绑定该工具 `outputSpecs` 里声明的字段（可绑多项），不能绑完整产物 `output`。工具的完整产物只是一句简短说明，内容在字段里。违反则保存时 422，错误信息列出可绑定的字段。
- 运行时：只有下游工具需要的字段才会进入 `outputFields`，并且带上 type、required、description；下游全是 Agent 时不要求填写 `fields`。