import { failure, safeText } from './store.mjs';
import { enrichAutoloopInvocation } from './cli-invocation.mjs';
import { isBackgroundCli } from './cli-types.mjs';

const ruleFields = new Set(['name', 'when', 'prompt', 'skill', 'title', 'group', 'parallel', 'maxActive', 'resume', 'tell', 'emits', 'channels']);
const positiveId = value => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw failure(400, '编号无效');
  return id;
};
const name = (value, limit = 120) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) throw failure(400, '缺少名称或长度无效');
  return value.trim();
};
const nativeActions = { rule: ['pause', 'resume', 'replay', 'run'], run: ['cancel'], card: ['answer', 'resolve'] };

export function automationRoutes({ autoloop, store, defaultProjectId, executableFor, workflowCommandFor, assertAvailable }) {
  const pendingRules = new Set();
  async function save(input) {
    const { projectId, rule } = input;
    if (!rule || typeof rule !== 'object' || Array.isArray(rule) || Object.keys(rule).some(key => !ruleFields.has(key)))
      throw failure(400, '规则字段不正确');
    const kind = input.botKind ?? 'agent', id = name(input.botId ?? input.agentId, 80);
    if (!['agent', 'workflow'].includes(kind)) throw failure(400, '无法识别 Bot 类型');
    assertAvailable(kind, id);
    store.assertBotRunnable(kind,id);
    const bot = kind === 'agent' ? store.studioAgent(id) : store.studioWorkflow(id);
    if (bot.builtin) throw failure(400, '请选择执行任务的普通 Bot');
    const project = store.assertProject(projectId ? name(projectId, 80) : defaultProjectId);
    const executable = kind === 'agent' ? executableFor(bot.cli) : null;
    const workflowCommand = kind === 'workflow' || isBackgroundCli(bot.cli) || bot.execution?.toolId || bot.execution?.skills?.length
      ? workflowCommandFor(bot.id, kind) : null;
    if (kind === 'agent' && !executable) throw failure(409, '请在 CLI 设置中确认启动文件');
    if (kind === 'workflow' && (!bot.agentNodes.length || bot.agentNodes.some(agent => agent.builtin || !executableFor(agent.cli))))
      throw failure(409, '工作流须引用已配置执行 CLI 的普通 Agent');
    if (typeof rule.prompt === 'string' && rule.prompt.length > 8000) throw failure(400, '规则任务说明过长');
    const pending = { kind, id };
    pendingRules.add(pending);
    try {
      const stored = await autoloop.saveRule({ rule: { ...rule, name: name(rule.name) }, kind, bot, executable, workflowCommand, cwd: project.cwd });
      if (kind === 'agent') store.importAgentPresets(autoloop.definitions?.()?.rules ?? []);
      return stored;
    } finally { pendingRules.delete(pending); }
  }

  function control(input) {
    if (input.confirmed !== true || !Object.hasOwn(nativeActions, input.target) || !nativeActions[input.target].includes(input.action))
      throw failure(400, '请确认 Autoloop 操作');
    const target = input.target, id = target === 'rule' ? encodeURIComponent(name(input.id)) : positiveId(input.id);
    if (target === 'rule' && ['resume','replay','run'].includes(input.action)) {
      const rule = autoloop.definitions().rules.find(r => r.name === input.id);
      if (rule?.botId) store.assertBotRunnable(rule.botKind,rule.botId);
    }
    const optionalFields = { pause: ['reason', 'until'], run: ['reason', 'subject'], replay: ['since'],
      answer: ['choice', 'text'], resolve: ['reason'] };
    const fields = Object.fromEntries((Object.hasOwn(optionalFields, input.action) ? optionalFields[input.action] : [])
      .filter(key => input[key] !== undefined && input[key] !== '').map(key => [key, input[key]]));
    return autoloop.call(`/v1/${target}s/${id}/${input.action}`, fields);
  }

  return {
    isSavingRule: (kind, id) => [...pendingRules].some(entry => entry.kind === kind && entry.id === id),
    save,
    async get(key, params) {
      if (key === '/api/autoloop') return autoloop.status();
      if (key === '/api/autoloop/run') {
        const id = positiveId(params.get('id'));
        const facts = await autoloop.call(`/v1/runs/${id}/why`);
        let cliInvocation = autoloop.cliInvocation?.(id) ?? {
          source: 'autoloop-command-file',
          unavailable: ['当前工作台适配器没有提供 Autoloop 命令记录，拿不到这次实际启动命令。']
        };
        try { cliInvocation = await enrichAutoloopInvocation(cliInvocation); } catch { /* Keep the raw command file record. */ }
        return { ...facts, cliInvocation };
      }
      if (key === '/api/autoloop/event') return autoloop.call(`/v1/events/${positiveId(params.get('id'))}`, undefined, true);
      if (key === '/api/autoloop/runs') {
        const before = params.get('before');
        const rule = params.get('rule');
        const query = new URLSearchParams({ ...(rule ? { rule: name(rule) } : {}), ...(before ? { before: positiveId(before) } : {}) });
        return autoloop.call('/v1/' + (rule ? 'runs?' : 'state?') + query);
      }
      throw failure(404, 'Autoloop 接口不存在');
    },
    async post(key, input) {
      if (key === '/api/autoloop/rules') return save(input);
      if (key === '/api/autoloop/action') return control(input);
      if (key === '/api/autoloop/event' && input.confirmed === true) {
        const { id, type, subject, summary, detail, link } = input;
        return autoloop.call('/v1/events', { id, type, subject, summary, detail, link }, true);
      }
      if (key === '/api/autoloop/tell' && input.confirmed === true) {
        return autoloop.call('/v1/tell', { key: input.key, text: input.text }, true);
      }
      throw failure(404, 'Autoloop 接口不存在');
    }
  };
}

export function importAutoloopRuns(snapshot, store, projectId) {
  const state = snapshot.state;
  if (!snapshot.online || !state) return;
  for (const run of state.runs) {
    const agent = 'autoloop';
    const id = 'autoloop/' + run.id;
    const report = (kind, label, body, at, suffix = kind) => {
      if (!at) return;
      try { store.addReport({ projectId, agent, runId: id, eventId: id + '/' + suffix, kind,
        title: safeText(run.rule + ' · ' + label).slice(0, 120), body: safeText(body).slice(0, 4000), at }); }
      catch (error) { if (error.status !== 409) throw error; }
    };
    report('stage', '开始执行', 'Autoloop 已将任务交给 ' + run.agent, run.claimedAt);
    if (['done', 'nothing'].includes(run.state))
      report('finished', run.state === 'nothing' ? '无新结果' : '结束汇报', run.summary || '本轮没有留下摘要。', run.finishedAt);
    if (['failed', 'canceled', 'cancelled', 'unknown'].includes(run.state))
      report('blocked', '任务中断', run.error || run.state, run.finishedAt ?? run.claimedAt, run.state);
  }
}
