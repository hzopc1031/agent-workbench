export const maxWorkflowNodes = 20;
export const workflowEventPrefix = 'WORKFLOW_NODE ';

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

export function validateWorkflowGraph(graph, cleanText) {
  if (!Array.isArray(graph?.nodes) || graph.nodes.length > maxWorkflowNodes || !Array.isArray(graph.edges)
    || graph.edges.length > maxWorkflowNodes * (maxWorkflowNodes - 1) / 2) throw Error('节点或连线格式不正确，最多 20 个节点');
  const ids = new Set();
  const nodes = graph.nodes.map((node, index) => {
    if (typeof node?.id !== 'string' || !/^[\w-]{1,80}$/.test(node.id) || ids.has(node.id)
      || typeof node.agentId !== 'string' || !/^[\w-]{1,80}$/.test(node.agentId)) throw Error('节点编号或 Agent 引用无效');
    if (node.name !== undefined && (typeof node.name !== 'string' || node.name.trim().length > 100)) throw Error('节点名称最多 100 字');
    if (node.instructions !== undefined && (typeof node.instructions !== 'string' || node.instructions.trim().length > 500))
      throw Error('节点任务最多 500 字');
    const position = workflowPosition(index);
    for (const axis of ['x', 'y']) {
      if (node[axis] === undefined) continue;
      if (!Number.isInteger(node[axis]) || node[axis] < 0 || node[axis] > 4000) throw Error('节点坐标超出画布');
      position[axis] = node[axis];
    }
    ids.add(node.id);
    return { id: node.id, agentId: node.agentId, name: cleanText(node.name?.trim() ?? ''),
      instructions: cleanText(node.instructions?.trim() ?? ''), ...position };
  });
  const links = new Set();
  const edges = graph.edges.map(edge => {
    if (!ids.has(edge?.from) || !ids.has(edge?.to) || edge.from === edge.to) throw Error('请选择两个不同的有效节点');
    const key = edge.from + '/' + edge.to;
    if (links.has(key)) throw Error('该连线已存在');
    links.add(key);
    return { from: edge.from, to: edge.to };
  });
  const result = { nodes, edges };
  orderedWorkflow(result);
  return result;
}
