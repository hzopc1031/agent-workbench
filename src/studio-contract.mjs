import { agents, executionClis } from './store.mjs';

export const studioLimits = { prompt: 2000, name: 100, description: 600, references: 20 };

export const studioCreation = {
  agent: { fields: ['name', 'description', 'provider', 'cli', 'model'], providers: agents, clis: executionClis, defaultProvider: 'codex',
    scope: '全局 Agent 可被多个工作流引用。provider 表示采集来源。普通 Agent 可按 cli（codex / agy / dsh / gemini）和可选 model 执行任务。' },
  workflow: { fields: ['name', 'description', 'steps'], minimumGeneratedSteps: 1,
    references: '按描述保存初始执行顺序。已有全局 Agent 用真实 ID 引用，也可在同一次创建中添加新节点。保存后可在工作流编辑器调整布局和连线。',
    runtime: '按连线执行节点，向下一步传递其直接上游输出；逐节点结果写入同一轮会话。',
    unsupported: ['运行时条件表达式', '自动调用业务工具'] },
  automation: { runtime: 'Autoloop', agent: '在新增 Agent 时可保存明确要求的 Cron 定时。工作台的自动化页支持 Cron 或事件规则。',
    fields: ['cron', 'scheduledTask'], timezone: 'Asia/Shanghai' },
  generation: { endpoint: '/api/studio/egg', input: ['prompt', 'cli（可选，校验当前所选 CLI）'],
    scope: '生成 CLI 是 Egg Bot 自己的设置。被创建 Agent 可使用独立的采集来源和执行 CLI。保存会创建项目定义。' },
  limits: studioLimits
};
