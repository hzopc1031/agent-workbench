import path from 'node:path';
import { failure, safeText } from './store.mjs';
import { workflowEventPrefix } from './workflow-graph.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const running = new Set(['queued', 'claimed']);

export function studioConversation({ store, autoloop, run, assertAvailable, workspaces }) {
  function find(kind, id) {
    if (typeof id !== 'string' || id.length > 80 || !['agent', 'workflow'].includes(kind))
      throw failure(400, 'Bot 不正确');
    const bot = kind === 'agent' ? store.studioAgent(id) : store.studioWorkflow(id);
    if (bot.builtin) throw failure(400, '请打开普通 Bot 的对话');
    return bot;
  }

  function capture(current) {
    if (!current.online) return;
    for (const item of current.state.runs) {
      const binding = /^agent-workbench-(agent|workflow)-(.+)$/.exec(item.agent);
      if (!binding || !uuid.test(binding[2])) continue;
      const [, kind, botId] = binding;
      const output = autoloop.output?.(item, kind);
      const id = 'autoloop/' + item.id;
      const nodes = kind === 'workflow' ? autoloop.workflowNodes?.(item) : null;
      if (nodes) store.saveWorkflowNodes(botId, id, nodes);
      const error = safeText(item.error ?? '');
      store.saveChatAutomation(kind, botId, {
        id, role: 'bot', at: item.finishedAt ?? item.createdAt, state: item.state,
        label: (item.manual ? '手动运行' : '自动运行') + ' · #' + item.id,
        text: output ?? safeText(item.summary ?? ''), summaryOnly: !output && Boolean(item.summary),
        error: nodes && error.includes(workflowEventPrefix) ? '工作流未完成，请查看节点输出。' : error
      });
    }
  }

  function conversationTurns(kind, id) {
    return [...store.chatTurns(kind, id), ...(kind === 'agent' ? store.studioRuns(id) : [])]
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async function get(kind, id) {
    const bot = find(kind, id);
    const messages = conversationTurns(kind, id).flatMap(turn => [
      { id: turn.id + '/user', role: 'user', at: turn.created_at, text: turn.prompt },
      { id: turn.id + '/bot', role: 'bot', at: turn.updated_at, text: turn.output, state: turn.state, label: '对话回复' }
    ]);
    const upstream = await autoloop.status();
    capture(upstream);
    const automatic = store.chatAutomations(kind, id);
    const withNodes = kind === 'workflow' ? new Set(store.workflowNodeRuns(id).map(row => row.run_id)) : new Set();
    const all = [...messages, ...automatic].sort((a, b) => a.at.localeCompare(b.at))
      .map(message => withNodes.has(message.id) ? { ...message, hasNodes: true } : message);
    return { kind, bot: { id: bot.id, name: bot.name }, messages: all,
      active: messages.some(item => item.state === 'running') || (upstream.online && automatic.some(item => running.has(item.state))) };
  }

  function nodes(id, run) {
    find('workflow', id);
    if (typeof run !== 'string' || run.length > 100) throw failure(400, '轮次编号无效');
    return { nodes: store.workflowNodes(id, run) };
  }

  async function send({ kind, botId, id, prompt, background }) {
    if (typeof id !== 'string' || !uuid.test(id)) throw failure(400, '消息编号无效');
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 2000) throw failure(400, '请输入 1 至 2000 字');
    const bot = find(kind, botId);
    assertAvailable(kind, botId);
    const cli = kind === 'agent' ? bot.cli : 'workflow';
    const message = safeText(prompt.trim());
    const previous = conversationTurns(kind, botId).filter(turn => turn.state === 'finished').slice(0, 5);
    const sessionId = ['codex', 'agy'].includes(cli) && previous[0]?.cli === cli && uuid.test(previous[0].session_id ?? '') ? previous[0].session_id : null;
    const fallbackHistory = [...previous].reverse().map(turn => ({ user: turn.prompt.slice(0, 1200), bot: turn.output.slice(0, 2500) }));
    const history = sessionId ? [] : fallbackHistory;
    const { existing, turn } = store.createChatTurn({ id, kind, botId, cli, prompt: message });
    if (existing) return { id, state: turn.state };
    async function complete() {
      const stages = new Map();
      let result;
      try {
        capture(await autoloop.status());
        const automatic = store.chatAutomations(kind, botId).find(item => !running.has(item.state) && item.text);
        const execOpts = {
          kind, bot, prompt: message, history, automation: automatic?.text.slice(0, 8000), sessionId,
          cwd: path.join(workspaces, bot.id), directoryFor: cli => store.cliDirectory(cli), onNode: stage => {
            if (kind !== 'workflow') return;
            stages.set(stage.id, stage);
            store.saveWorkflowNodes(botId, id + '/bot', [...stages.values()]);
          }
        };
        try {
          result = await run(execOpts);
        } catch (firstError) {
          if (!sessionId || /超时|登录|凭据|unauthenticated/i.test(firstError?.message ?? '')) throw firstError;
          result = await run({ ...execOpts, sessionId: null, history: fallbackHistory });
        }
        if (typeof result?.text !== 'string' || !result.text.trim()) throw Error('CLI 未发回结果');
      } catch (error) {
        store.finishChatTurn(id, 'failed', safeText(error?.message ?? '运行失败').slice(0, 4000));
        return { id, state: 'failed' };
      }
      const reply = safeText(result.text.trim());
      const state = result.failed ? 'failed' : 'finished';
      store.finishChatTurn(id, state, reply.length > 24000 ? reply.slice(0, 24000) + '\n\n（结果过长，已截断）' : reply,
        uuid.test(result.sessionId ?? '') ? result.sessionId : null);
      return { id, state };
    }
    if (kind !== 'workflow' || background !== true) return complete();
    void complete().catch(error => console.error('工作流结果写入失败：' + safeText(error.message)));
    return { id, state: 'running' };
  }

  return { get, send, capture, nodes };
}
