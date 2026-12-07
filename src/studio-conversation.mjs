import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { failure, safeText } from './store.mjs';
import { workflowEventPrefix } from './workflow-graph.mjs';
import { studioTargetPattern } from './autoloop.mjs';
import { agentProfile, manualAgentInputs } from './studio-agent.mjs';
import { pendingDraft, verifyRecordedDraft } from './studio-runner.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validSession = (cli, id) => uuid.test(id ?? '') || (cli === 'dsh' && /^session-[a-z0-9-]{4,96}$/i.test(id ?? ''));
const running = new Set(['queued', 'claimed']);

export function studioConversation({ store, autoloop, run, assertAvailable, workspaces, workspace, skillsDirectory, verifyReceipt = verifyRecordedDraft }) {
  const capturedWorkflowRuns = new Set();
  function find(kind, id) {
    if (typeof id !== 'string' || id.length > 80 || !['agent', 'workflow'].includes(kind))
      throw failure(400, 'Bot 不正确');
    const bot = kind === 'agent' ? store.studioAgent(id) : store.studioWorkflow(id);
    if (bot.builtin) throw failure(400, '请打开普通 Bot 的对话');
    return bot;
  }

  function capture(current, runId) {
    if (!current.online) return;
    for (const item of current.state.runs) {
      const id = 'autoloop/' + item.id;
      if (runId && id !== runId) continue;
      const binding = studioTargetPattern.exec(item.agent);
      if (!binding || !uuid.test(binding[2])) continue;
      const [, kind, botId] = binding;
      const output = autoloop.output?.(item, kind);
      const terminalKey = item.finishedAt && id + '/' + item.finishedAt;
      if (kind === 'workflow' && !capturedWorkflowRuns.has(terminalKey)) {
        const nodes = autoloop.workflowNodes?.(item);
        if (nodes) {
          store.saveWorkflowNodes(botId, id, nodes);
          if (terminalKey) {
            if (capturedWorkflowRuns.size >= 500) capturedWorkflowRuns.delete(capturedWorkflowRuns.values().next().value);
            capturedWorkflowRuns.add(terminalKey);
          }
        }
      }
      const error = safeText(item.error ?? '');
      store.saveChatAutomation(kind, botId, {
        id, role: 'bot', at: item.finishedAt ?? item.createdAt, state: item.state,
        label: (item.manual ? '手动运行' : '自动运行') + ' · #' + item.id,
        text: output ?? safeText(item.summary ?? ''), summaryOnly: !output && Boolean(item.summary),
        error: kind === 'workflow' && error.includes(workflowEventPrefix) ? '工作流未完成，请查看节点输出。' : error
      });
    }
  }

  function conversationTurns(kind, id) {
    return [...store.chatTurns(kind, id), ...(kind === 'agent' ? store.studioRuns(id) : [])]
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }

  async function get(kind, id) {
    const bot = find(kind, id);
    const taskText = bot.execution?.task?.trim();
    const messages = conversationTurns(kind, id).flatMap(turn => [
      ...(/^运行(预设)?任务/.test(turn.prompt ?? '') || (taskText && turn.prompt?.trim() === taskText) ? [] : [{ id: turn.id + '/user', role: 'user', at: turn.created_at, text: turn.prompt }]),
      { id: turn.id + '/bot', role: 'bot', at: turn.updated_at, text: turn.output, state: turn.state, label: 'AI',
        ...(turn.invocation && { invocation: JSON.parse(turn.invocation) }) }
    ]);
    const upstream = await autoloop.status();
    capture(upstream);
    const automatic = store.chatAutomations(kind, id);
    const withNodes = kind === 'workflow' ? new Set(store.workflowNodeRuns(id).map(row => row.run_id)) : new Set();
    const all = [...messages, ...automatic].sort((a, b) => b.at.localeCompare(a.at))
      .map(message => withNodes.has(message.id) ? { ...message, hasNodes: true } : message);
    return { kind, bot: { id: bot.id, name: bot.name }, messages: all,
      active: messages.some(item => item.state === 'running') || (upstream.online && automatic.some(item => running.has(item.state))) };
  }

  function runDetails(run, nodes, native) {
    const active = (nodes ?? []).filter(item => item.state && item.state !== 'waiting');
    if (run.state === 'queued' && (native?.attempts > 0 || active.length > 0)) {
      return { ...run, state: 'retrying', ...(native?.notBefore && { retryAt: native.notBefore }) };
    }
    if (active.length && active.every(item => item.startedAt && item.finishedAt)) {
      const startedAt = active.map(item => item.startedAt).sort()[0];
      const finishedAt = active.map(item => item.finishedAt).sort().at(-1);
      return { ...run, startedAt, finishedAt };
    }
    return { ...run, startedAt: run.startedAt ?? native?.claimedAt ?? null, finishedAt: run.finishedAt ?? null };
  }

  function displayNode(item, run) {
    return run?.state && !['running', 'claimed'].includes(run.state) && item.state === 'running'
      ? { ...item, state: 'interrupted' } : item;
  }

  async function nodes(id, run, node) {
    find('workflow', id);
    if (run != null && (!run || run.length > 100 || (node != null && !/^[\w-]{1,80}$/.test(node))))
      throw failure(400, '轮次或节点编号无效');
    const live = run == null || run.startsWith('autoloop/') ? await autoloop.status() : null;
    if (live) capture(live, run);
    const status = new Map((live?.state?.runs ?? []).map(item => ['autoloop/' + item.id, item]));
    if (run == null) {
      return { runs: store.workflowRunHistory(id).map(item => runDetails(item, store.workflowNodes(id, item.id), status.get(item.id))) };
    }
    const native = status.get(run);
    const recorded = store.workflowNodes(id, run);
    const detail = native?.state === 'claimed' && native.claimedAt && recorded.some(item => item.startedAt) &&
      recorded.every(item => !item.startedAt || Date.parse(item.startedAt) < Date.parse(native.claimedAt)) ? [] : recorded;
    const [entry] = store.workflowRunHistory(id, run);
    const summary = entry && runDetails(entry, detail, native);
    return { ...(summary && { run: summary }), nodes: (node == null ? detail : detail.filter(item => item.id === node))
      .map(item => receiptAction(displayNode(item, summary), run)) };
  }

  function receiptAction(node, run) {
    return run.endsWith('/bot') && pendingDraft(node) ? { ...node, canVerifyReceipt: true } : node;
  }

  async function verifyNode({ botId, runId, nodeId }) {
    find('workflow', botId);
    if (typeof runId !== 'string' || !runId.endsWith('/bot') || !uuid.test(runId.slice(0, -4))
      || typeof nodeId !== 'string') throw failure(400, '请选择已记录的手动运行节点');
    const original = store.workflowNodes(botId, runId).find(item => item.id === nodeId);
    if (original?.receiptCheckedAt) return { node: original };
    const draft = pendingDraft(original);
    if (!draft) throw failure(409, '此节点没有待核验的草稿回执');
    const receipt = await verifyReceipt(draft, runId);
    if (receipt.fields?.state !== 'draft_saved' || receipt.fields.postId !== draft.postId) throw failure(409, '原稿的保存结果仍待核验');
    return { node: store.recordNodeVerification(botId, runId, nodeId, original, receipt) };
  }

  async function nodeHistory(id, node, cursor) {
    const bot = find('workflow', id);
    if (!bot.graph.nodes.some(item => item.id === node)) throw failure(404, '工作流节点不存在');
    let at = null, run = null;
    if (cursor != null) {
      const match = /^(\d{4}-\d{2}-\d{2}T[^|]{1,43})\|([\w/-]{1,100})$/.exec(cursor);
      if (!match || !Number.isFinite(Date.parse(match[1]))) throw failure(400, '历史分页位置无效');
      [, at, run] = match;
    } else capture(await autoloop.status());
    const pageSize = 12;
    const rows = store.workflowNodeHistory(id, node, at, run, pageSize + 1);
    const page = rows.slice(0, pageSize);
    const last = page.at(-1);
    return { entries: page.map(({ detail, ...entry }) => {
      const item = displayNode(JSON.parse(detail), entry);
      return { ...entry, node: receiptAction(item, entry.id) };
    }),
      next: rows.length > pageSize ? last.at + '|' + last.id : null };
  }

  async function send({ kind, botId, id, prompt, background, revision, preset = false, inputs }, workflowRun = false) {
    if (typeof id !== 'string' || !uuid.test(id)) throw failure(400, '请求编号无效');
    const bot = find(kind, botId);
    assertAvailable(kind, botId);
    store.assertBotRunnable(kind, botId);
    const rules = autoloop.definitions?.()?.rules ?? [];
    if (preset && (preset !== true || kind !== 'agent')) throw failure(400, '请选择普通 Agent 的预设任务');
    if (workflowRun) {
      if (revision !== bot.updated_at) throw failure(409, '工作流配置已更新，请重新打开画布');
      if (!bot.graph.nodes.length || bot.agentNodes.some(agent => agent.builtin)) throw failure(400, '请先保存至少一个可执行节点');
    } else if (preset) {
      if (prompt != null && (typeof prompt !== 'string' || prompt.length > 16000)) throw failure(400, '补充材料最多 16000 字');
      prompt = safeText(prompt?.trim() ?? '');
      inputs = manualAgentInputs(agentProfile(bot, rules, workspace), inputs, prompt);
      if (Object.values(inputs).includes(prompt)) prompt = '';
    } else if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 16000) throw failure(400, '请输入 1 至 16000 字');
    const cli = kind === 'agent' ? bot.cli : 'workflow';
    const message = workflowRun ? safeText(bot.description || '按已保存的节点配置执行工作流。')
      : preset ? ['运行任务', prompt, ...Object.entries(inputs).map(([name,value]) => name + '：'
        + (typeof value === 'string' ? value : JSON.stringify(value)))].filter(Boolean).join('\n') : safeText(prompt.trim());
    const previous = workflowRun || preset ? [] : conversationTurns(kind, botId)
      .filter(turn => turn.state === 'finished' || (bot.execution?.toolId && turn.state === 'failed')).slice(0, 5);
    const sessionId = previous[0]?.cli === cli && validSession(cli, previous[0].session_id) ? previous[0].session_id : null;
    const fallbackHistory = [...previous].reverse().map(turn => ({ user: turn.prompt.slice(0, 1200), bot: turn.output.slice(0, 2500) }));
    const history = sessionId ? [] : fallbackHistory;
    const { existing, turn } = store.createChatTurn({ id, kind, botId, cli, prompt: message });
    if (existing) return { id, state: turn.state };
    async function complete() {
      const stages = new Map();
      let result;
      try {
        let automatic;
        if (!workflowRun && !preset) {
          capture(await autoloop.status());
          automatic = store.chatAutomations(kind, botId).find(item => !running.has(item.state) && item.text);
        }
        const execOpts = { kind, bot, runId: id, prompt: message, history, automation: automatic?.text.slice(0, 8000), sessionId, workflowRun,
          ...(kind === 'workflow' && { modelOrder: store.modelOrder() }),
          ...(kind === 'agent' && bot.execution?.toolId && { placement: { workflowId: botId, nodeId: botId, terminal: true, schedule: { at: new Date().toISOString() } } }),
          workspace, skillsDirectory, rules, preset, inputs, provided: preset ? prompt : undefined,
          checkRunnable: agentId => {
            store.assertBotRunnable(kind, botId);
            if (agentId) store.assertBotRunnable('agent',agentId);
          },
          cwd: path.join(workspaces, bot.id), directoryFor: cli => store.cliDirectory(cli), onNode: stage => {
            if (kind !== 'workflow') return;
            stages.set(stage.id, { ...stages.get(stage.id), ...stage });
            store.saveWorkflowNodes(botId, id + '/bot', [...stages.values()]);
          } };
        try {
          execOpts.checkRunnable();
          result = await run(execOpts);
        } catch (firstError) {
          // A stale CLI session falls back to a fresh session with the recent history; timeouts and login errors do not.
          if (!sessionId || /超时|登录|凭据|unauthenticated/i.test(firstError?.message ?? '')) throw firstError;
          execOpts.checkRunnable();
          result = await run({ ...execOpts, sessionId: null, history: fallbackHistory });
        }
        if (typeof result?.text !== 'string' || !result.text.trim()) throw Error('CLI 未发回结果');
      } catch (error) {
        store.finishChatTurn(id, 'failed', safeText(error?.message ?? '运行失败').slice(0, 4000), null, error?.invocation ?? result?.invocation ?? null);
        return { id, state: 'failed' };
      }
      const reply = safeText(result.text.trim());
      const state = result.failed ? 'failed' : 'finished';
      store.finishChatTurn(id, state, reply,
        validSession(cli, result.sessionId) ? result.sessionId : null, result.invocation ?? null);
      return { id, state };
    }
    if (background !== true) return complete();
    void complete().catch(error => console.error('工作流结果写入失败：' + safeText(error.message)));
    return { id, state: 'running' };
  }

  // Reruns one node on the inputs of its last full round with the saved config. Nothing is recorded and nothing reaches the next nodes.
  async function testNode({ botId, nodeId, revision }) {
    const bot = find('workflow', botId);
    const node = bot.graph.nodes.find(item => item.id === nodeId);
    if (!node) throw failure(404, '工作流节点不存在');
    if (revision !== bot.updated_at) throw failure(409, '工作流配置已更新，请重新打开画布');
    assertAvailable('workflow', botId);
    store.assertBotRunnable('workflow', botId);
    const parents = bot.graph.edges.filter(edge => edge.to === nodeId).map(edge => edge.from);
    for (const entry of store.workflowNodeHistory(botId, nodeId, null, null, 50)) {
      const records = store.workflowNodes(botId, entry.id);
      const own = records.find(record => record.id === nodeId);
      // A research node has no upstream. Its input is the evidence and the draft of its last full round.
      const material = node.researchDraft && own?.state === 'finished' && own.fields?.submission && { research: own.output, draft: own.fields.submission };
      if (!material && !(own && ['finished', 'failed'].includes(own.state) && parents.every(parent => records.some(record => record.id === parent)))) continue;
      return run({ kind: 'workflow', bot, runId: randomUUID(), workflowRun: true, replay: { nodeId, material, records },
        modelOrder: store.modelOrder(),
        rules: autoloop.definitions?.()?.rules ?? [], workspace, skillsDirectory,
        cwd: path.join(workspaces, bot.id), directoryFor: cli => store.cliDirectory(cli),
        checkRunnable: agentId => { store.assertBotRunnable('workflow', botId); if (agentId) store.assertBotRunnable('agent', agentId); } });
    }
    throw failure(409, '这个节点还没有运行记录，请先运行一次工作流');
  }

  return { get, send, capture, nodes, nodeHistory, verifyNode, testNode,
    runWorkflow: ({ botId, id, revision }) => send({ kind: 'workflow', botId, id, revision, background: true }, true) };
}
