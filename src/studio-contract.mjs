import { agents, executionClis } from './store.mjs';

export const studioLimits = { prompt: 2000, reply: 6000, name: 100, description: 600, references: 20 };

// Read-only digest of Autoloop rules bound to a Bot, for Egg Bot's context. Never edits rules.
export function ruleSummaries(rules = [], paused = new Set(), names = new Map()) {
  return rules.filter(rule => rule.botId).slice(0, 40).map(rule => ({
    name: rule.name, botKind: rule.botKind, botId: rule.botId, bot: names.get(rule.botKind + '/' + rule.botId) ?? '',
    cron: rule.when?.cron ?? null, ...(!rule.when?.cron && { when: rule.when ?? null }), enabled: !paused.has(rule.name) }));
}

export const studioCreation = {
  agent: { fields: ['name', 'description', 'provider', 'cli', 'model', 'task', 'inputs', 'outputs', 'toolId', 'skills'], providers: agents, clis: executionClis, defaultProvider: 'codex',
    settings: { endpoint: '/api/studio/agents', execution: ['task','inputs','outputs','toolId','skills'],
      defaultCli: '/api/cli/default', skillCatalog: '/api/studio/skills' },
    skills: '创建时用 skills 列出 availableSkills 中需要的准确目录名。工作台在每次执行时读取相应的 SKILL.md。',
    tools: '按用户目标查询 availableTools。需要确定的外部动作时绑定匹配的 toolId，沿用工具声明的输入和输出。普通 CLI 任务留空。',
    scope: '全局 Agent 独立运行和工作流调用共用其执行 CLI（codex / agy / dsh）、可选 model、预设任务和工具。inputs 为空可直接运行。provider 用于读取历史。' },
  workflow: { fields: ['name', 'description', 'steps'], minimumGeneratedSteps: 1,
    references: '每步有自己的 instructions。在工作流中创建的 Agent 默认 scope=local，直接保存在当前画布。明确要求跨工作流复用的新步骤填 scope=global。引用工作室已有 Agent 时填其真实 id。独立 Agent 项目进入工作室。',
    share: '明确要求把某个已有局部节点加入工作室时用 kind=share，workflowId 和 afterNodeId 指定原画布和节点。其他工作流随后可引用它。',
    runtime: '画布按 DAG 直接运行，根节点沿用 Agent 预设，依赖节点按 upstream 绑定本轮字段。完整产物字段为 output。节点留存实际输入、输出和失败原因。',
    append: 'kind=append，在 availableWorkflows 中按名称与图定位 workflowId 和 afterNodeId，仅给出新增 steps。其 upstream.step=0 引用挂接点，1 起引用本次新节点。原节点、连线、运行历史和规则均保留。',
    unsupported: ['运行时条件表达式'] },
  automation: { runtime: 'Autoloop', agent: '在新增 Agent 时可保存明确要求的 Cron 定时。工作台的自动化页支持 Cron 或事件规则。',
    fields: ['cron', 'scheduledTask'], timezone: 'Asia/Shanghai' },
  generation: { endpoint: '/api/studio/egg', history: '/api/studio/egg/history',
    input: ['prompt', 'cli（可选）', 'id（可选的请求 UUID）', 'replyTo（可选，继续某次已答复的对话）'],
    discovery: '按用户目标主动检索当次目录，按需用 inspect 查阅技能索引条目与正文。安装新技能后，下一轮就会看到。',
    actions: 'answer 回答咨询或指出已有配置，clarify 询问缺少的业务决定。agent 或 workflow 创建 Bot，revise 更新原 Agent 的任务说明，append 接续原工作流。',
    scope: '生成 CLI 是 Egg Bot 自己的设置。被创建 Agent 可使用独立的采集来源和执行 CLI。保存会创建项目定义。' },
  limits: studioLimits
};
