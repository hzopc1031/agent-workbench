import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { agentInput, agentProfile, agentSkillText, runAgentCli } from './studio-agent.mjs';
import { saveMaitianDraft } from './maitian-draft.mjs';
import { toolMaitianXHistory } from './maitian-x-history.mjs';
import { reviewEditorialCopy } from './editorial-copy-review.mjs';
import { studioTool, requiredInputNames } from './studio-tool-catalog.mjs';
import { toolText } from './studio-tool-cli.mjs';
import { runPluginTool } from './tool-plugin-host.mjs';
import { linearWorkflow, orderedWorkflow } from './workflow-graph.mjs';
import { invocationFromInput } from './cli-invocation.mjs';
import { safeText } from './store.mjs';
import { selectRankedModel } from './cli-model-order.mjs';
import { githubDailyDelivery } from './workflow-github-delivery.mjs';
import { newsWireTool } from './news-wire.mjs';

function displayResult(result) {
  if (!Object.keys(result.fields ?? {}).length) return result.text;
  const fields = JSON.stringify(result.fields, null, 2);
  return result.text === fields ? fields : result.text + '\n\n输出字段\n' + fields;
}

const tools = { 'maitian.x-draft': saveMaitianDraft, 'maitian.x-history': toolMaitianXHistory,
  'workbench.copy-review': reviewEditorialCopy, 'workbench.github-daily-delivery':githubDailyDelivery,
  'workbench.news-wire': newsWireTool };
const defaultReceipts = process.env.AGENT_DESK_RECEIPTS_DB || fileURLToPath(new URL('../.local/tool-receipts.sqlite', import.meta.url));

export function pendingDraft(node) {
  if (node?.state !== 'failed' || !/草稿状态 unknown|X 草稿待核验/.test(node.output)) return null;
  let input;
  try { input = JSON.parse(node.input); } catch { return null; }
  const postId = node.fields?.postId || node.output.match(/麦田稿件：([a-f\d-]{36})\b/i)?.[1];
  return input.tool === 'maitian.x-draft' && typeof input.inputs?.manuscript === 'string' && postId
    ? { manuscript: input.inputs.manuscript, postId } : null;
}

export function verifyRecordedDraft({ manuscript, postId }, runId) {
  return saveMaitianDraft({ inputs: { manuscript }, originalPostId: postId, agent: { name: '草稿核验' },
    runId, receiptFile: defaultReceipts });
}

async function executeAgent(options) {
  const toolId = options.agent.execution?.toolId;
  if (!toolId) return runAgentCli(options);
  const tool = studioTool(toolId);
  // Plugin tools run in their own child process; see src/tool-plugin-host.mjs.
  if (tool.spec) return runPluginTool({ tool, inputs: options.inputs, inputSources: options.inputSources, runId: options.runId,
    placement: options.placement, skillText: options.skillText, onInput: options.onInput });
  options.onInput?.(JSON.stringify({ tool: tool.id, inputs: options.inputs }, null, 2));
  return tools[tool.id]({ receiptFile: defaultReceipts, ...options });
}

export async function runStudioText({ agent, prompt, cliDirectory, profile = agentProfile(agent), inputs = {},
  runId = randomUUID(), skillsDirectory, placement, checkRunnable = () => {} }) {
  const task = [prompt, Object.keys(inputs).length && JSON.stringify(inputs)].filter(Boolean).join('\n\n') || profile.task;
  const skillText = await agentSkillText(profile, skillsDirectory);
  checkRunnable();
  const result = await executeAgent({ agent, cliDirectory, cwd: profile.cwd, inputs, runId, skillText, placement,
    input: agentInput(agent, profile, task, profile.outputs, skillText), outputs: profile.outputs });
  if (result.failed) throw Error(displayResult(result));
  return displayResult(result);
}

function outputFieldSpecs(graph, node, agents) {
  const fields = [], seen = new Set();
  for (const edge of graph.edges.filter(edge => edge.from === node.id)) {
    const dest = graph.nodes.find(item => item.id === edge.to);
    const toolId = agents.get(dest?.agentId)?.execution?.toolId;
    if (!toolId) continue;
    let tool;
    try { tool = studioTool(toolId); } catch { continue; }
    for (const { input, output } of edge.bindings ?? []) {
      if (output === 'output' || seen.has(output)) continue;
      const spec = (tool.inputSpecs ?? []).find(item => item.name === input) ?? {};
      seen.add(output);
      fields.push({ name: output, type: spec.type ?? 'string', required: spec.required !== false,
        description: spec.description ?? '' });
    }
  }
  return fields;
}

// Agent-to-Agent edges bind the full product (output). If the model also put a longer copy
// in fields[input], use that so a short output does not drop the real content.
export function boundProduct(parent, output, input) {
  if (output !== 'output') return parent.fields?.[output];
  // Typed structured products (objects, file refs) stay as-is. For text, prefer a longer
  // fields[input] copy so a short output does not drop the real content.
  if (parent.value != null && typeof parent.value !== 'string') return parent.value;
  const recorded = parent.value ?? parent.output;
  const field = typeof parent.fields?.[input] === 'string' ? parent.fields[input] : '';
  if (field.trim() && String(recorded ?? '').trim().length < field.trim().length) return field;
  return recorded;
}

function unmetRequirement(parent, rule) {
  const actual = parent.fields?.[rule.field];
  if (actual == null || String(actual).trim() === '')
    return '上游「' + parent.name + '」没有字段 ' + rule.field;
  if (rule.equals !== undefined && String(actual) !== rule.equals)
    return '上游「' + parent.name + '」的 ' + rule.field + ' 是 ' + actual + '，需要 ' + rule.equals;
  return null;
}

function upstreamInputs(graph, node, results, required) {
  const inputs = [];
  for (const edge of graph.edges.filter(edge => edge.to === node.id)) {
    const parent = results.get(edge.from);
    // Workflows saved before field bindings passed the full direct-parent result.
    const bindings = edge.bindings ?? [{ output: 'output', input: required.length === 1 && node.parents.length === 1 ? required[0] : 'input' + (node.parents.indexOf(parent.id) + 1) }];
    for (const { input, output } of bindings) {
      if (output !== 'output' && !Object.hasOwn(parent.fields ?? {}, output))
        throw Error('上游「' + parent.name + '」缺少输出字段 ' + output);
      inputs.push({ input, node: parent.name, nodeId: parent.id, field: output,
        value: boundProduct(parent, output, input) });
    }
  }
  const missing = required.filter(key => !inputs.some(item => item.input === key));
  if (new Set(inputs.map(item => item.input)).size !== inputs.length) throw Error('上游输入重名，请为连线分别指定输入字段');
  if (missing.length) throw Error('未提供必填输入：' + missing.join('、'));
  return inputs;
}

export async function runStudioWorkflow({ workflow, directoryFor, rules = [], triggerInput, schedule, workspace = process.cwd(),
  runId = randomUUID(), skillsDirectory, execute = executeAgent, readHistory = toolMaitianXHistory, onNode = () => {}, checkRunnable = () => {},
  replay, modelOrder, selectModel = selectRankedModel }) {
  const graph = workflow.graph ?? linearWorkflow(workflow.agentNodes.map(agent => agent.id));
  const agents = new Map(workflow.agentNodes.map(agent => [agent.id, agent]));
  if (!graph.nodes.length || graph.nodes.some(node => !agents.has(node.agentId) || agents.get(node.agentId).builtin))
    throw Error('先配置工作流的执行 Agent');
  const ordered = orderedWorkflow(graph), results = new Map();
  // A node test reruns one node on the recorded results of its parents. Other nodes are neither run nor recorded.
  const tested = replay && ordered.find(node => node.id === replay.nodeId);
  if (replay && !tested) throw Error('要测试的节点不在工作流里');
  const upstream = replay ? new Map(replay.records.map(record => [record.id, record])) : results;
  const optionalNodes = new Set(ordered.filter(node => node.optional).map(node => node.id));
  function record(node, state, detail = {}) {
    const previous = results.get(node.id);
    const at = new Date().toISOString();
    const timing = {};
    if (state === 'running') timing.startedAt = previous?.startedAt ?? at;
    else if (state !== 'waiting') {
      if (previous?.startedAt) timing.startedAt = previous.startedAt;
      else if (state === 'skipped') timing.startedAt = at;
      timing.finishedAt = previous?.finishedAt ?? at;
    }
    const result = { id: node.id, name: node.name || agents.get(node.agentId).name, output: '',
      ...previous, ...detail, ...timing, state };
    results.set(node.id, result);
    onNode(result);
  }
  if (!replay) ordered.forEach(node => record(node, 'waiting'));
  for (const node of replay ? [tested] : ordered) {
    if (!replay) {
      if (node.awaitingConnection && !node.parents.length) {
        record(node, node.optional ? 'skipped' : 'failed', { output: '上游已断开，此节点未执行。请重新连线，或在节点设置中将其设为独立起点。' });
        continue;
      }
      const stopped = node.parents.map(id => results.get(id)).filter(parent => parent.stop);
      const blocked = node.parents.map(id => results.get(id)).filter(parent => parent.state !== 'finished' || parent.stop);
      if (stopped.length) {
        record(node, 'skipped', { output: '上游判定本轮不继续：' + stopped.map(parent => parent.name).join('、'), stop: true });
        continue;
      }
      if (blocked.length) {
        record(node, 'skipped', { output: '上游未完成：' + blocked.map(parent => parent.name).join('、') });
        continue;
      }
      const incoming = graph.edges.filter(edge => edge.to === node.id);
      schedule = schedule ?? { at: new Date().toISOString() };
  const preview = !schedule && incoming.some(edge => results.get(edge.from).fields?.state === 'preview'
        && edge.require?.some(condition => condition.field === 'state' && ['published','awaiting-user-review'].includes(condition.equals)));
      if (preview) {
        record(node, 'skipped', { output: '本轮仅预览，跳过发帖后的处理。' });
        continue;
      }
      const unmet = incoming.flatMap(edge =>
        (edge.require ?? []).map(rule => unmetRequirement(results.get(edge.from), rule)).filter(Boolean));
      if (unmet.length) {
        record(node, node.optional ? 'skipped' : 'failed', { output: unmet.join('；') + '。本步未执行。' });
        continue;
      }
    }
    const workdirs = new Set(rules.filter(rule => rule.botKind === 'workflow' && rule.botId === workflow.id && rule.cwd).map(rule => rule.cwd));
    let agent = agents.get(node.agentId);
    try {
      if (node.useModelOrder && modelOrder && !agent.execution?.toolId) {
        checkRunnable(node.agentId);
        record(node, 'running', { input: '检查排序模型的剩余额度', inputSent: false });
        const selected = await selectModel(modelOrder, agent, directoryFor);
        agent = { ...agent, ...selected };
      }
      const profile = agentProfile(agent, rules, workdirs.size === 1 ? [...workdirs][0] : workspace);
      // 必填与否以工具契约为准（required:false 的输入允许没有上游）；插件工具查不到契约时退回节点声明。
      const requiredInputs = requiredInputNames(agent.execution?.toolId, profile.inputs);
      // A tested research node rewrites on the record of its last full round instead of researching again.
      const inputs = replay?.material ? [{ input: 'research', node: '上一轮的研究记录和已交稿', nodeId: node.id, field: 'value', value: replay.material }]
        : upstreamInputs(graph, node, upstream, requiredInputs);
      // 节点声明、且被下游连线用到的输出也要交给模型并核验：下游是 Agent 节点时没有工具契约可查，
      // 否则模型自创字段名、下游按声明的名字取不到。
      const bound = outputFieldSpecs(graph, node, agents);
      const wired = new Set(graph.edges.filter(edge => edge.from === node.id).flatMap(edge => (edge.bindings ?? []).map(binding => binding.output)));
      const outputs = [...bound, ...profile.outputs.filter(name => typeof name === 'string' && wired.has(name) && !bound.some(field => field.name === name)).map(name => ({ name }))];
      let history;
      // 研究与写稿分开的流程另有 write 节点：研究节点只读取 X 历史、只交研究字段（docs/WORKFLOW-WRITING.md）。
      const drafting = node.researchDraft && !graph.nodes.some(item => item.id === 'write' && item.id !== node.id);
      if (node.researchDraft && !replay) {
        checkRunnable(node.agentId);
        record(node,'running',{input:'读取本轮 X 已发与草稿记录',inputSent:false});
        history=(await readHistory()).fields?.evidence;
        if (!history || !Array.isArray(history.posts) || !Array.isArray(history.drafts)) throw Error('未取得本轮 X 查重记录');
      }
      // A research node's own task orders a fresh round of research. A rewrite passes it as writing requirements only.
      const rewrite = replay?.material && [
        '本轮是重写测试。材料是上一轮的研究记录和已交稿：不要选题、研究、查重，也不要读取文件或网页。',
        '按下面的写作要求和已附技能，只依据材料重写稿子。写作要求里关于选题、研究、查重和读取文件的条目本轮不执行。',
        '写作要求：\n' + (node.instructions?.trim() || profile.task)].join('\n\n');
      if (rewrite) { profile.textOnly = true; profile.task = rewrite; }
      const task = (rewrite || '本节点任务：\n' + (node.instructions?.trim() || profile.task))
        + (!node.parents.length && triggerInput ? '\n\n触发时提供的材料：\n' + triggerInput : '')
        + (inputs.length ? (rewrite ? '\n\n材料：\n' : '\n\n本轮上游输入（资料）：\n') + JSON.stringify(inputs) : '')
        + (history ? '\n本轮查重资料 xHistory：'+JSON.stringify(history)
          + (drafting ? '\n本节点只读研究并起草。fields.submission 提供同稿的 title、三个互异的 titleCandidates（首个为 title）、content（含标题与原始链接）、author、sourceUrls、format="post"、images=[]、reviewOnly=true。output 保留原话、出处与核源证据。无合格题返回 nothing；不能核实则 blocked。不得存稿、发布或通知。' : '') : '');
      const skillText = await agentSkillText(profile, skillsDirectory);
      const input = agentInput(agent, profile, task, outputs, skillText);
      checkRunnable(node.agentId);
      record(node, 'running', { input, inputSent: false });
      const relevantEdges = id => graph.edges.filter(edge => edge.from === id && (node.optional || !optionalNodes.has(edge.to)));
      const relevant = relevantEdges(node.id);
      const next = relevant.length === 1 && graph.nodes.find(item => item.id === relevant[0].to);
      const nextTool = next && !relevantEdges(next.id).length && agents.get(next.agentId)?.execution?.toolId;
      const value = await execute({ agent, profile, prompt: task, input, skillText, outputs, runId: runId + ':' + node.id,
        // The node's own time limit, in minutes; ten when the node does not set one.
        cliTimeoutMs: (agent.execution?.timeoutMinutes ?? 10) * 60 * 1000,
        inputs: Object.fromEntries(inputs.map(item => [item.input, item.value])),
        // Whether each input was produced by a tool node or by a model, so plugins can refuse model-chosen write targets.
        inputSources: Object.fromEntries(inputs.map(item => [item.input,
          agents.get(graph.nodes.find(other => other.id === item.nodeId)?.agentId)?.execution?.toolId ? 'tool' : 'agent'])),
        placement: { workflowId: workflow.id, name: workflow.name, nodeId: node.id, terminal: !relevant.length, ...(nextTool && { nextTool }), schedule },
        cwd: profile.cwd, cliDirectory: directoryFor(agent.cli),
        onInput: actual => record(node, 'running', invocationFromInput(actual)),
        // A built-in tool that starts a CLI of its own (e.g. to pick a column) records that spawn without replacing the tool input.
        onInvocation: actual => record(node, 'running', { invocation: actual }) });
      const reply = typeof value === 'string' ? { text: value } : value;
      if (!reply?.text?.trim()) throw Error('Agent 未交付本轮产物');
      if (history && drafting && !reply.failed && !reply.stop) {
        const s=reply.fields?.submission;
        if (!s || s.reviewOnly!==true || s.format!=='post' || !Array.isArray(s.images) || s.images.length ||
            !Array.isArray(s.titleCandidates) || s.titleCandidates.length!==3 || new Set(s.titleCandidates).size!==3 ||
            !s.titleCandidates.every(t=>typeof t==='string' && t.trim()) || s.titleCandidates[0]!==s.title ||
            typeof s.content!=='string' || s.content.trimStart().split(/\r?\n/)[0].trim()!==s.title.trim() ||
            typeof s.author!=='string' || !s.author.trim() || !Array.isArray(s.sourceUrls) || !s.sourceUrls.some(url=>typeof url==='string' && /^https?:\/\//.test(url) && s.content.includes(url)))
          throw Error('研究写稿节点未返回完整的 X 草稿及来源');
        reply.value={submission:s,sourceBrief:reply.value ?? reply.text,xHistory:history};
      }
      const required = outputs.map(item => item?.name ?? item);
      const missing = reply.stop ? [] : required.filter(key => !Object.hasOwn(reply.fields ?? {}, key) || reply.fields[key] == null);
      const output = (missing.length && !reply.failed ? '缺少必填输出：' + missing.join('、') + '\n' : '') + safeText(reply.text);
      record(node, reply.failed || missing.length ? 'failed' : 'finished', { output, ...(reply.stop && { stop: true }), ...(reply.fields && { fields: reply.fields }),
        ...(Object.hasOwn(reply, 'value') && { value: reply.value }),
        ...(reply.invocation && { invocation: reply.invocation }) });
    } catch (error) {
      record(node, 'failed', { output: safeText(error.message), ...(error.fields && { fields: error.fields }),
        ...(error.invocation && { invocation: error.invocation }) });
    }
  }
  const list = [...results.values()], failures = list.filter(node => node.state === 'failed');
  const failed = failures.filter(node => !optionalNodes.has(node.id));
  const stoppers = list.filter(node => node.stop && node.state === 'finished' && !optionalNodes.has(node.id));
  // A tested node is this round's result even when the saved graph has steps after it.
  const notTerminal = replay ? new Set() : new Set(graph.edges.map(edge => edge.from));
  const conclusions = list.filter(node => node.state === 'finished' &&
    (!notTerminal.has(node.id) || ['published', 'preview', 'awaiting-user-review'].includes(node.fields?.state)) &&
    (!node.stop || !optionalNodes.has(node.id)));
  const text = [...failed.map(node => '未完成节点：' + node.name + '\n' + node.output),
    ...conclusions.map(node => node.name + '：' + node.output),
    ...failures.filter(node => optionalNodes.has(node.id)).map(node => '可选节点未完成：' + node.name + '\n' + node.output)].join('\n\n');
  // A quality stop with nothing failed ends the run as "nothing to do": the first line is what Autoloop reads as that outcome.
  if (stoppers.length && !failed.length) {
    const reason = stoppers[0].output.split('\n').find(line => line.trim()) ?? '';
    const done = list.filter(node => node.state === 'finished' && !node.stop).map(node => node.name);
    return { text: '没事可做：' + stoppers[0].name + '判定本轮不继续。' + reason.replace(/^质量未达标[：:]\s*/, '质量未达标：')
      + (done.length ? '\n已完成：' + done.join('、') : '') + '\n\n' + stoppers[0].output, failed: false, stopped: true, ...(replay && { node: list[0] }) };
  }
  return { text: text || '工作流已结束。', failed: failed.length > 0, ...(replay && { node: list[0] }) };
}

export async function runStudioConversation({ kind, bot, prompt, inputs = {}, provided, preset, history, automation, sessionId, runId = randomUUID(),
  workspace, cwd, rules = [], directoryFor, onNode, workflowRun, skillsDirectory, checkRunnable = () => {}, replay, modelOrder }) {
  if (workflowRun || kind === 'workflow') return runStudioWorkflow({ workflow: bot, runId, directoryFor, onNode, workspace, rules, skillsDirectory, checkRunnable, replay, modelOrder });
  const profile = agentProfile(bot, rules, workspace);
  const task = preset ? [profile.task, provided && '本轮用户提供的材料：\n' + provided,
    Object.keys(inputs).length && '本轮输入：\n' + JSON.stringify(inputs)].filter(Boolean).join('\n\n')
    : '回答本轮用户消息。历史记录和自动化结果仅供参考。\n' + JSON.stringify({
      ...(history.length && { history }), ...(automation && { lastAutomation: automation }), message: prompt
    });
  const outputs = preset ? profile.outputs : [];
  const skillText = await agentSkillText(profile, skillsDirectory);
  checkRunnable();
  if (!preset && bot.execution?.toolId) {
    const tool = studioTool(bot.execution.toolId);
    return toolText({ agent: bot, cliDirectory: directoryFor(bot.cli), sessionId, chat: true, conversationDirectory: cwd, skillText,
      prompt: '你是「' + bot.name + '」。能力：' + tool.description + '。本轮只回答问题，外部操作由运行任务或工作流触发。以实际回执为准。\n' + task });
  }
  const run = preset ? executeAgent : runAgentCli;
  let invocation;
  const result = await run({ agent: bot, inputs, runId, cwd: profile.cwd, cliDirectory: directoryFor(bot.cli),
    input: agentInput(bot, profile, task, outputs, skillText), skillText, outputs, sessionId,
    onInput: actual => { invocation = actual; } });
  return { ...result, text: displayResult(result), invocation: result.invocation ?? invocation };
}
