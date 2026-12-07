import { conditionHolds } from './egg-rules.mjs';
import { studioTool } from './studio-tool-catalog.mjs';
import { validateSkillReferences } from './studio-skills.mjs';
import { executionClis } from './cli-types.mjs';

export const maxWorkflowNodes = 20;
export const workflowEventPrefix = 'WORKFLOW_NODE ';

function fieldName(value) {
  if (typeof value !== 'string' || !/^[\p{L}_][\p{L}\p{N}_-]{0,39}$/u.test(value) || Object.hasOwn(Object.prototype, value))
    throw Error('字段名须为 1 至 40 个字、字母、数字、下划线或短横线，以文字或下划线开头');
  return value;
}

export function agentDefinition(value = {}, { allowUnavailableTool = false } = {}) {
  if (!value || Array.isArray(value) || typeof value !== 'object') throw Error('Agent 执行配置无效');
  const task = value.task ?? '';
  if (typeof task !== 'string' || task.length > 8000) throw Error('预设任务最多 8000 字');
  if (value.textOnly !== undefined && typeof value.textOnly !== 'boolean') throw Error('写作模式须为布尔值');
  if (value.timeoutMinutes !== undefined && !(Number.isInteger(value.timeoutMinutes) && value.timeoutMinutes > 0))
    throw Error('运行时长上限须为正整数分钟');
  if (value.editorialDraft !== undefined && typeof value.editorialDraft !== 'boolean') throw Error('纯文本定稿模式须为布尔值');
  if (value.editorialDraft && (!value.textOnly || value.toolId)) throw Error('纯文本定稿须由纯写作 Agent 执行');
  const base = { task: task.trim(), ...(value.skills !== undefined && { skills: validateSkillReferences(value.skills) }),
    ...(value.timeoutMinutes !== undefined && { timeoutMinutes: value.timeoutMinutes }),
    ...(value.textOnly && { textOnly: true }), ...(value.editorialDraft && { editorialDraft: true }) };
  function fields(list = []) {
    if (!Array.isArray(list) || list.length > 16 || new Set(list).size !== list.length) throw Error('最多允许 16 个不重复字段');
    return list.map(fieldName);
  }
  if (value.toolId) {
    let tool;
    try { tool = studioTool(value.toolId); }
    catch (error) {
      // A stored Agent keeps loading when its plugin is disabled or changed; running it fails with the reason.
      if (!allowUnavailableTool || typeof value.toolId !== 'string') throw error;
      return { ...base, toolId: value.toolId, inputs: fields(value.inputs), outputs: fields(value.outputs) };
    }
    return { ...base, toolId: tool.id, inputs: [...tool.inputs], outputs: [...tool.outputs] };
  }
  const outputs = fields(value.outputs);
  if (outputs.includes('output')) throw Error('output 已表示完整产物，请另取输出字段名');
  return { ...base, inputs: fields(value.inputs), outputs };
}

export function workflowPosition(index) {
  return { x: 24 + (index % 8) * 244, y: 24 + Math.floor(index / 8) * 128 };
}

export function linearWorkflow(agentIds) {
  const nodes = agentIds.map((agentId, index) => ({ id: 'step-' + (index + 1), agentId, name: '', ...workflowPosition(index) }));
  return { nodes, edges: nodes.slice(1).map((node, index) => ({ from: nodes[index].id, to: node.id })) };
}

export function orderedWorkflow({ nodes, edges }) {
  const incoming = new Map(nodes.map(node => [node.id, []]));
  for (const edge of edges) incoming.get(edge.to).push(edge.from);
  const ready = new Set();
  const ordered = [];
  while (ordered.length < nodes.length) {
    const node = nodes.find(item => !ready.has(item.id) && incoming.get(item.id).every(parent => ready.has(parent)));
    if (!node) throw Error('连线形成了循环，请移除其中一条');
    ready.add(node.id);
    ordered.push({ ...node, parents: incoming.get(node.id) });
  }
  return ordered;
}

function localDefinition(value, cleanText, defaultCli) {
  if (!value || typeof value.name !== 'string' || !value.name.trim() || value.name.trim().length > 100)
    throw Error('请填写局部 Agent 的名称，最多 100 字');
  const description = value.description ?? '';
  if (typeof description !== 'string' || description.trim().length > 600) throw Error('局部 Agent 职责最多 600 字');
  const cli = value.cli ?? defaultCli ?? (value.provider === 'dsh' ? 'dsh' : 'codex');
  const provider = value.provider ?? (value.cli === 'dsh' ? 'dsh' : 'codex');
  if (!['codex','dsh','grok'].includes(provider) || !executionClis.includes(cli)) throw Error('局部 Agent 的来源或执行 CLI 无效');
  const model = typeof value.model === 'string' ? value.model.trim() : value.model;
  if (model !== undefined && (typeof model !== 'string' || !/^[A-Za-z0-9._:/$-]{0,80}$/.test(model)))
    throw Error('局部 Agent 的模型名称格式无效');
  const execution = agentDefinition(value.execution);
  execution.task = cleanText(execution.task);
  // A tool runs the node itself, so the node keeps no model.
  return { name: cleanText(value.name.trim()), description: cleanText(description.trim()), provider, cli,
    ...(!execution.toolId && model !== undefined && { model }), execution };
}

// Save-time check for the rules of type input-source-binding (config/egg-rules.json). It mirrors the run:
// tool-plugin-host.checkInputs refuses an input whose declared source is not met, and studio-runner marks an
// input 'tool' only when the upstream node of that binding runs a tool (execution.toolId).
// describe(node) returns { name, execution }. Unknown or disabled tools are skipped.
export function assertToolInputSources(graph, describe, rules = []) {
  const described = graph.nodes.map(node => ({ node, ...describe(node) }));
  const byId = new Map(described.map(item => [item.node.id, item]));
  for (const rule of rules) {
    const { inputSource } = rule.requirement;
    if (!conditionHolds({ nodes: described.map(({ name, execution }) => ({ name, execution })) }, rule.condition)) continue;
    for (const { node, name, execution } of described) {
      if (!execution?.toolId) continue;
      let tool;
      try { tool = studioTool(execution.toolId); } catch { continue; }
      const guarded = new Set((tool.spec?.inputs ?? []).filter(field => field.source === inputSource).map(field => field.name));
      if (!guarded.size) continue;
      const incoming = graph.edges.filter(edge => edge.to === node.id);
      incoming.forEach((edge, index) => {
        const bindings = edge.bindings ?? [{ output: 'output', input: execution.inputs?.length === 1 && incoming.length === 1
          ? execution.inputs[0] : 'input' + (index + 1) }];
        for (const { input, output } of bindings) {
          const from = byId.get(edge.from);
          if (!guarded.has(input) || from?.execution?.toolId) continue;
          throw Error('节点「' + (name || node.id) + '」的输入 ' + input + '（source 为 ' + inputSource + '）只能绑定工具节点的输出，但现在接的是「'
            + (from?.name || edge.from) + '」的 ' + (output === 'output' ? '完整产物' : output) + '（不是工具节点）。规则 ' + rule.id + '：' + rule.rationale);
        }
      });
    }
  }
}


// Save-time checks for agent-to-agent-full-output, tool-input-contract and tool-output-fields (config/egg-rules.json).
// describe(node) returns { name, execution }. Unknown or disabled tools are skipped.
export function assertOutputFieldRules(graph, describe, rules = []) {
  const described = graph.nodes.map(node => ({ node, ...describe(node) }));
  const byId = new Map(described.map(item => [item.node.id, item]));
  const isTool = item => Boolean(item?.execution?.toolId);
  const subject = { nodes: described.map(({ name, execution }) => ({ name, execution })), edges: graph.edges ?? [] };
  const bindingsOf = (edge, dest) => {
    const incoming = graph.edges.filter(item => item.to === dest.node.id);
    return edge.bindings ?? [{ output: 'output', input: dest.execution?.inputs?.length === 1 && incoming.length === 1
      ? dest.execution.inputs[0] : 'input' }];
  };
  const suffix = rule => '规则 ' + rule.id + '：' + rule.rationale;
  for (const rule of rules) {
    if (!conditionHolds(subject, rule.condition)) continue;
    if (rule.requirement.type === 'agent-to-agent-full-output') {
      const expected = rule.requirement.binding;
      for (const edge of graph.edges) {
        const from = byId.get(edge.from), to = byId.get(edge.to);
        if (!from || !to || isTool(from) || isTool(to)) continue;
        for (const { output } of bindingsOf(edge, to)) {
          if (output !== expected) throw Error('节点「' + (from.name || edge.from) + '」到「' + (to.name || edge.to)
            + '」是 Agent 到 Agent 的连线，应绑定完整产物，现在绑的是字段 ' + output + '。' + suffix(rule));
        }
      }
    }
    if (rule.requirement.type === 'tool-output-fields') {
      for (const edge of graph.edges) {
        const from = byId.get(edge.from), to = byId.get(edge.to);
        if (!from || !to || !isTool(from) || isTool(to)) continue;
        let tool;
        try { tool = studioTool(from.execution.toolId); } catch { continue; }
        const declared = new Set((tool.outputSpecs ?? []).map(spec => spec.name));
        for (const { output, input } of bindingsOf(edge, to)) {
          const label = '工具节点「' + (from.name || edge.from) + '」到 Agent「' + (to.name || edge.to) + '」';
          if (output === 'output') throw Error(label + '绑的是完整产物（输入 ' + input + '）。工具的完整产物只是简短说明，'
            + '应按该工具 outputSpecs 绑定承载内容的字段：' + [...declared].join('、') + '。' + suffix(rule));
          if (!declared.has(output)) throw Error(label + '绑的字段 ' + output + ' 不在该工具 outputSpecs 里：'
            + [...declared].join('、') + '。' + suffix(rule));
        }
      }
    }
    if (rule.requirement.type === 'tool-input-contract') {
      for (const from of described) {
        if (isTool(from)) continue;
        const consumed = new Set();
        for (const edge of graph.edges.filter(item => item.from === from.node.id)) {
          const to = byId.get(edge.to);
          if (!to || !isTool(to)) continue;
          let tool;
          try { tool = studioTool(to.execution.toolId); } catch { continue; }
          const specs = new Map((tool.inputSpecs ?? []).map(spec => [spec.name, spec]));
          for (const { input, output } of bindingsOf(edge, to)) {
            const label = '节点「' + (from.name || from.node.id) + '」';
            const dest = '工具节点「' + (to.name || edge.to) + '」';
            if (output === 'output') throw Error(label + '把完整产物交给了' + dest + '的输入 ' + input
              + '。下游是工具时，应按该工具 inputSpecs 定义命名字段再绑定。' + suffix(rule));
            const spec = specs.get(input);
            if (!spec) throw Error(label + '的字段 ' + output + ' 绑到了' + dest + '的输入 ' + input
              + '，但该工具的 inputSpecs 没有这一项。' + suffix(rule));
            if (output !== input) throw Error(label + '绑到' + dest + '输入「' + input + '」的字段名是 ' + output
              + '，须与 inputSpecs 的名称一致。' + suffix(rule));
            if (spec.type && from.execution?.outputTypes?.[output] && from.execution.outputTypes[output] !== spec.type)
              throw Error(label + '的字段 ' + output + ' 类型是 ' + from.execution.outputTypes[output]
                + '，与' + dest + ' inputSpecs 的 ' + spec.type + ' 不一致。' + suffix(rule));
            consumed.add(output);
          }
        }
        for (const field of from.execution?.outputs ?? []) {
          if (!consumed.has(field)) throw Error('节点「' + (from.name || from.node.id) + '」定义了命名输出 ' + field
            + '，但没有被任何工具节点的输入消费。' + suffix(rule));
        }
      }
    }
  }
}

export function validateWorkflowGraph(graph, cleanText, defaultCli) {
  if (!Array.isArray(graph?.nodes) || graph.nodes.length > maxWorkflowNodes || !Array.isArray(graph.edges)
    || graph.edges.length > maxWorkflowNodes * (maxWorkflowNodes - 1) / 2) throw Error('节点或连线格式不正确，最多 20 个节点');
  const ids = new Set();
  const optionalNodes = new Set();
  const nodes = graph.nodes.map((node, index) => {
    if (typeof node?.id !== 'string' || !/^[\w-]{1,80}$/.test(node.id) || ids.has(node.id)) throw Error('节点编号无效');
    const scope = node.scope ?? 'global';
    let agent;
    if (scope === 'local') {
      const agentId = 'local:' + node.id;
      if (node.agentId && node.agentId !== agentId) throw Error('局部 Agent 只能由所属节点定义');
      agent = { scope, agentId, localAgent: localDefinition(node.localAgent, cleanText, defaultCli) };
    } else {
      if (scope !== 'global' || node.localAgent !== undefined || typeof node.agentId !== 'string' || !/^[\w-]{1,80}$/.test(node.agentId))
        throw Error('全局 Agent 引用无效');
      agent = { agentId: node.agentId };
    }
    if (node.name !== undefined && (typeof node.name !== 'string' || node.name.trim().length > 100)) throw Error('节点名称最多 100 字');
    if (node.instructions !== undefined && (typeof node.instructions !== 'string' || node.instructions.trim().length > 500))
      throw Error('节点任务最多 500 字');
    if (node.optional !== undefined && typeof node.optional !== 'boolean') throw Error('节点的可选状态无效');
    if (node.useModelOrder !== undefined && typeof node.useModelOrder !== 'boolean') throw Error('节点的模型排序设置无效');
    if (node.researchDraft !== undefined && typeof node.researchDraft !== 'boolean') throw Error('查重研究写稿设置无效');
    if (node.researchDraft && (!agent.localAgent || agent.localAgent.execution?.toolId || agent.localAgent.execution?.textOnly))
      throw Error('查重研究写稿需要可读取来源的局部 Agent');
    if (node.optional) optionalNodes.add(node.id);
    const position = workflowPosition(index);
    for (const axis of ['x', 'y']) {
      if (node[axis] === undefined) continue;
      if (!Number.isInteger(node[axis]) || Math.abs(node[axis]) > 32000) throw Error('节点坐标超出画布');
      position[axis] = node[axis];
    }
    ids.add(node.id);
    return { id: node.id, ...agent, ...(node.optional && { optional: true }), ...(node.awaitingConnection === true && { awaitingConnection:true }), name: cleanText(node.name?.trim() ?? ''),
      instructions: cleanText(node.instructions?.trim() ?? ''), ...(node.researchDraft && {researchDraft:true}),
      ...(node.useModelOrder && !agent.localAgent?.execution.toolId && { useModelOrder: true }), ...position };
  });
  const links = new Set(), destinations = new Set();
  const edges = graph.edges.map(edge => {
    if (!ids.has(edge?.from) || !ids.has(edge?.to) || edge.from === edge.to) throw Error('请选择两个不同的有效节点');
    if (optionalNodes.has(edge.from) && !optionalNodes.has(edge.to)) throw Error('必需节点不能依赖可选节点');
    const key = edge.from + '/' + edge.to;
    if (links.has(key)) throw Error('该连线已存在');
    links.add(key);
    const result = { from: edge.from, to: edge.to };
    if (edge.bindings !== undefined) {
      if (!Array.isArray(edge.bindings) || edge.bindings.length > 16) throw Error('连线字段配置无效');
      result.bindings = edge.bindings.map(binding => {
        const output = fieldName(binding?.output), input = fieldName(binding?.input);
        const destination = edge.to + '/' + input;
        if (destinations.has(destination)) throw Error('输入字段重复绑定：' + input);
        destinations.add(destination);
        return { output, input };
      });
    }
    if (edge.require !== undefined) {
      if (!Array.isArray(edge.require) || edge.require.length > 8) throw Error('连线运行条件无效');
      result.require = edge.require.map(item => {
        if (!item || typeof item !== 'object') throw Error('连线运行条件无效');
        const rule = { field: fieldName(item.field) };
        if (item.equals !== undefined) {
          if (typeof item.equals !== 'string' || item.equals.length > 100) throw Error('连线运行条件无效');
          rule.equals = item.equals;
        }
        return rule;
      });
    }
    return result;
  });
  for (const node of nodes) if (node.awaitingConnection && edges.some(edge => edge.to === node.id)) delete node.awaitingConnection;
  const result = { nodes, edges, ...(graph.layout === 'manual' && {layout:'manual'}) };
  if (graph.stages !== undefined) {
    if (!Array.isArray(graph.stages) || graph.stages.length > maxWorkflowNodes) throw Error('阶段列表无效');
    const used = new Set();
    const stages = graph.stages.map(stage => {
      if (typeof stage?.name !== 'string' || !stage.name.trim() || stage.name.length > 60 ||
          !Array.isArray(stage.nodes) || stage.nodes.length > maxWorkflowNodes) throw Error('阶段名称或成员无效');
      const members = stage.nodes.filter(id => ids.has(id));
      for (const id of members) {
        if (used.has(id)) throw Error('节点不能重复归入阶段');
        used.add(id);
      }
      return {name:cleanText(stage.name.trim()),nodes:members};
    }).filter(stage=>stage.nodes.length);
    if (stages.length) result.stages=stages;
  }
  orderedWorkflow(result);
  return result;
}

// Editors that only know { from, to } edges and plain node fields (the visual workflow studio) must not
// drop what the saved graph already carries: a node's local Agent definition and an edge's field bindings.
// Values the editor sends win; anything it leaves out is taken from the saved graph.
export function preserveGraphDetails(incoming, saved, { replaceEdges = false } = {}) {
  if (!incoming || !Array.isArray(incoming.nodes) || !Array.isArray(incoming.edges) || !saved) return incoming;
  if (incoming.stages === undefined && saved.stages) incoming={...incoming,stages:saved.stages};
  const savedNodes = new Map((saved.nodes ?? []).map(node => [node.id, node]));
  const byAgentId = new Map((saved.nodes ?? []).filter(node => node.scope === 'local').map(node => ['local:' + node.id, node]));
  const nodes = incoming.nodes.map(node => {
    if (!node || typeof node !== 'object') return node;
    const previous = savedNodes.get(node.id);
    if (previous) {
      const merged = { ...node };
      if (!replaceEdges && node.awaitingConnection === undefined && previous.awaitingConnection) merged.awaitingConnection = true;
      for (const key of ['scope', 'localAgent', 'agentId', 'optional','researchDraft','useModelOrder']) {
        if (merged[key] === undefined && previous[key] !== undefined) merged[key] = structuredClone(previous[key]);
      }
      if (merged.localAgent && previous.localAgent) {
        const { execution } = merged.localAgent;
        const skills = previous.localAgent.execution?.skills;
        const retained = execution === undefined ? previous.localAgent.execution
          : execution && skills !== undefined && execution.skills === undefined ? { ...execution, skills } : execution;
        const cli = merged.localAgent.cli ?? previous.localAgent.cli;
        const model = merged.localAgent.model ?? (cli === previous.localAgent.cli ? previous.localAgent.model : undefined);
        merged.localAgent = { ...merged.localAgent, cli, model,
          execution: retained };
      }
      if (merged.scope === 'local') merged.agentId = 'local:' + merged.id;
      return merged;
    }
    // A copy of a local node (new id, same local agent reference) becomes a local node of its own.
    const source = node.scope === undefined && typeof node.agentId === 'string' ? byAgentId.get(node.agentId) : null;
    if (source) {
      const copy = { ...node, scope: 'local', agentId: 'local:' + node.id, localAgent: structuredClone(source.localAgent),
        ...(source.useModelOrder && node.useModelOrder === undefined && { useModelOrder: true }) };
      return copy;
    }
    return node;
  });
  // The full canvas supplies its own edge metadata. A new wire may reuse the
  // endpoints of a deleted wire without inheriting its old delivery condition.
  if (replaceEdges) return { ...incoming, nodes };
  const savedEdges = new Map((saved.edges ?? []).map(edge => [edge.from + '/' + edge.to, edge]));
  const edges = incoming.edges.map(edge => {
    if (!edge || typeof edge !== 'object') return edge;
    const previous = savedEdges.get(edge.from + '/' + edge.to);
    let merged = edge;
    if (edge.bindings === undefined && previous?.bindings)
      merged = { ...merged, bindings: structuredClone(previous.bindings) };
    if (edge.require === undefined && previous?.require)
      merged = { ...merged, require: structuredClone(previous.require) };
    return merged;
  });
  return { ...(saved.layout === 'manual' && {layout:'manual'}), ...incoming, nodes, edges };
}

// New edges from such editors carry no bindings. Give tool edges the bindings their declared fields require:
// tool -> Agent binds every outputSpecs field, Agent -> tool binds every inputSpecs name to the same output name.
export function fillDefaultBindings(graph, describe) {
  const byId = new Map(graph.nodes.map(node => [node.id, { node, ...describe(node) }]));
  const toolOf = item => {
    if (!item?.execution?.toolId) return null;
    try { return studioTool(item.execution.toolId); } catch { return null; }
  };
  for (const edge of graph.edges) {
    if (edge.bindings !== undefined) continue;
    const from = byId.get(edge.from), to = byId.get(edge.to);
    const fromTool = toolOf(from), toTool = toolOf(to);
    if (fromTool && !toTool && fromTool.outputSpecs?.length)
      edge.bindings = fromTool.outputSpecs.slice(0, 16).map(spec => ({ output: spec.name, input: spec.name }));
    else if (toTool && !fromTool && toTool.inputSpecs?.length)
      edge.bindings = toTool.inputSpecs.slice(0, 16).map(spec => ({ output: spec.name, input: spec.name }));
  }
  return graph;
}
