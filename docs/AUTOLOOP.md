# Bot 与 Autoloop

Agent 和工作流统称 Bot。工作室继续按 Agent 与工作流分类。一个 Bot 可以绑定多条 Cron 或事件规则。规则使用 Bot 的持久 ID 绑定。Agent 由 Autoloop 的原生 CLI 调度。工作流在手动会话和 Autoloop 调度中都按保存的连线传递结果。

## 页面操作

- 在 Egg Bot 描述「创建一个每天 9 点整理指定资料的 Bot」，生成成功后，响应会明确显示 Bot 与定时规则各自的保存结果。
- 工作室卡片显示 Cron、事件触发或绑定条数。点普通 Bot 卡片主体进会话，点卡片的「编辑」可查看「定时规则」、下次运行、暂停状态和绑定记录。点工作流卡片的「编辑」直接进入编排画布。
- 已绑定规则在 Bot 会话内用「运行预设任务」手动发起。自动化页面提供定时与事件规则、独立规则的立即运行、暂停、恢复、补跑、终止、轮次追溯和待决定卡片。规则高级设置使用原生字段，支持 `skill`、`resume`、`group`、`parallel`、`maxActive`、`tell`、`emits` 和 `channels`。
- 删除 Bot 会暂停并清除绑定规则，确认中台卸载后再从工作室移除 Bot。原轮次和汇报保留。有执行中或结果未知的自动化时先核对原轮次。一个 Agent 仍被工作流引用时，保留该工作流的定义并提示先解除引用。

## Bot 会话

- 手动预设和定时触发使用规则里的提示词，按轮次与对话回复一起显示。定时结果有本地 worker 最终输出时展示有效正文和可点击链接。只收到摘要时，消息内会标明。会话及读到的结果保存到工作台 SQLite。
- 直接发消息使用当次文字，工作台带入最近一条可用的自动化结果。Codex 追问通过 `codex exec resume` 续用同一会话，独立于 Autoloop 定时执行的会话。长会话可触发 Codex CLI 自动上下文压缩。DSH 和普通工作流追问由工作台附上最近五轮成功问答。[CLI 配置说明](https://learn.chatgpt.com/docs/config-file/config-reference#model_auto_compact_token_limit)

## 工作流编排和节点输出

- 从画布上方选择 Agent 添加节点。一个 Agent 可重复引用，每个节点可有自己的名称和任务。拖动节点的手柄可移动节点位置。选中节点，在右侧选择上游并点「连接」，可以布置多条支线和多个上游汇合。已有线性工作流按原顺序转换为连线。
- 工作流按依赖顺序执行。每个节点读取与它直接相连的上游输出。某节点失败时，依赖它的节点标注为跳过，其他可执行节点继续。连线拒绝形成循环。当前按拓扑顺序串行执行，未提供运行时条件表达式。
- 在工作流会话中展开轮次下的「节点输出」，可看节点等待、执行、完成、失败或跳过，以及本轮输出。手动消息和定时轮次使用相同展示。已采集节点结果落盘。长输出超过 16,000 字会标明截断，旧轮次以原有记录为准。

## 原生范围与运行方式

中台使用旧版已验证的 `8e60f0474da01535b037ea5f4634004b3cf64ef4`，固定源代码位于 `vendor/agent-autoloop`。检出仓库时初始化该 Git 子模块。

- 现有 `npm start` 启动工作台 `127.0.0.1:3351`。`npm run autoloop` 启动原生中台 `127.0.0.1:3350`。中台运行数据保存在本项目 `runtime/`，初始规则为空。只在本项目 `runtime/` 内使用原版私有目录权限。
- 中台通过原生内核保存 Cron、事件、队列、去重、轮次取消、待决定答复、预约复查和会话续接。工作台自动镜像真实轮次的开始、结束和可观测中断。原生手动续接和各家适配器的能力以实际配置为准。失败时整轮显示失败，节点结果可查，重跑目前从整轮开始。
- 事件插件、任意已配置的原生 Agent 插件、外部 worker、Webhook 来源、通知通道、外部定时观察项、凭据角色及 MCP 使用中台原生配置。页面显示已配置项及连接状态。`node scripts/autoloop.mjs` 提供 `status`、`doctor`、`check`、`runs`、`why`、`emit`、`tell`、`ask`、`mcp` 和本地运维命令。原生系统配置、外部平台授权和专门凭据留在中台私有目录。
- 编辑本地原生 `runtime/rules.json` 时，用 `node scripts/autoloop.mjs check <草稿>` 校验，再通过原生热重载生效。普通页面只允许登记本机工作室中的 Bot 和已登记工作目录。Native Agent 的 CLI 路径取自当前工作台设置，修改启动目录后重新保存相关规则可更新路径。工作流执行时读取最新 CLI 目录。
- 运行 `npm test` 验证工作台。`node scripts/verify-autoloop.mjs` 在 `runtime/verification-*` 用两套回环临时端口和隔离库验证真实内核，包含短 Codex、DSH 任务。测试只生成验证文本。

原生接口与扩展参见 [固定版协议](https://github.com/KKKKhazix/agent-autoloop/blob/8e60f0474da01535b037ea5f4634004b3cf64ef4/docs/protocol.md) 和 [插件文档](https://github.com/KKKKhazix/agent-autoloop/blob/8e60f0474da01535b037ea5f4634004b3cf64ef4/docs/plugins.md)。
