import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boundProduct, runStudioWorkflow } from '../src/studio-runner.mjs';
import { validateWorkflowGraph, preserveGraphDetails } from '../src/workflow-graph.mjs';

test('boundProduct keeps the longer field copy when output is only a short summary', () => {
  const table = '编号｜作者｜类别\n01｜甲｜痛点｜开头';
  assert.equal(boundProduct({ output: '已归类 4 条', fields: { commentPlan: table } }, 'output', 'commentPlan'), table);
  assert.equal(boundProduct({ output: table, fields: { commentPlan: '短' } }, 'output', 'commentPlan'), table);
  assert.equal(boundProduct({ output: table }, 'output', 'commentPlan'), table);
  assert.equal(boundProduct({ fields: { state: 'draft_saved' } }, 'state', 'state'), 'draft_saved');
});

const clean = value => value;
test('stage overview groups nodes without changing executable dependencies and survives older editors',()=>{
  const nodes=['a','b','c'].map(id=>({id,agentId:id}));
  const edges=[{from:'a',to:'b'},{from:'b',to:'c',require:[{field:'review',equals:'approved'}]}];
  const stages=[{name:'准备',nodes:['a']},{name:'交付',nodes:['b','c']}];
  const graph=validateWorkflowGraph({nodes,edges,stages},clean);
  assert.deepEqual(graph.stages,stages);assert.deepEqual(graph.edges,edges);
  const edit=preserveGraphDetails({nodes:nodes.slice(1),edges:edges.slice(1)},graph,{replaceEdges:true});
  assert.deepEqual(validateWorkflowGraph(edit,clean).stages,[stages[1]]);
  assert.throws(()=>validateWorkflowGraph({...graph,stages:[...stages,stages[0]]},clean),/重复/);
});
test('a cut downstream is not launched as a new root, and manual coordinates survive validation', async () => {
  const graph = validateWorkflowGraph({layout:'manual', nodes:[
    {id:'a',agentId:'a',x:-350,y:4200}, {id:'b',agentId:'b',awaitingConnection:true}, {id:'c',agentId:'c'}
  ], edges:[{from:'b',to:'c'}]}, clean);
  assert.equal(graph.layout,'manual'); assert.equal(graph.nodes[0].x,-350); assert.equal(graph.nodes[0].y,4200);
  const agentNodes = graph.nodes.map(({id}) => ({id,name:id,cli:'codex'}));
  const calls=[], stages=new Map();
  await runStudioWorkflow({workflow:{agentNodes,graph},directoryFor:()=>'',execute:async({agent})=>{calls.push(agent.id);return 'OK'},
    onNode:stage=>stages.set(stage.id,stage)});
  assert.deepEqual(calls,['a']); assert.match(stages.get('b').output,/上游已断开/); assert.equal(stages.get('c').state,'skipped');
  graph.edges.push({from:'a',to:'b'});
  assert.equal(validateWorkflowGraph(graph,clean).nodes[1].awaitingConnection,undefined);
});
test('reconnecting endpoints in the full canvas does not restore a removed wire condition', () => {
  const nodes = [{id:'a'},{id:'b'},{id:'c'}];
  const old = {from:'a',to:'b',bindings:[{output:'output',input:'data'}],require:[{field:'ready'}]};
  const incoming = {nodes,edges:[{...old,to:'c'},{from:'a',to:'b'}]};
  const saved = {nodes,edges:[old]};
  assert.deepEqual(preserveGraphDetails(incoming,saved,{replaceEdges:true}).edges,incoming.edges);
  assert.deepEqual(preserveGraphDetails(incoming,saved).edges[1],old);
});
const local = (id, name, execution) => ({
  id, scope: 'local', agentId: 'local:' + id, name,
  localAgent: { name, description: name, provider: 'codex', cli: 'codex', execution }
});

test('validateWorkflowGraph keeps require on a control edge, and the editor does not drop it', () => {
  const graph = validateWorkflowGraph({
    nodes: [
      local('save', '存草稿', { task: '存', toolId: 'maitian.x-draft', inputs: ['manuscript'], outputs: ['postId', 'state'] }),
      local('mark', '登记', { task: '登记', inputs: ['manuscript'] })
    ],
    edges: [{ from: 'save', to: 'mark', bindings: [], require: [{ field: 'state', equals: 'draft_saved' }, { field: 'postId' }] }]
  }, clean);
  assert.deepEqual(graph.edges[0].require, [{ field: 'state', equals: 'draft_saved' }, { field: 'postId' }]);
  assert.deepEqual(graph.edges[0].bindings, []);
  const preserved = preserveGraphDetails({
    nodes: graph.nodes.map(({ id, name }) => ({ id, name })),
    edges: [{ from: 'save', to: 'mark' }]
  }, graph);
  assert.deepEqual(preserved.edges[0].require, graph.edges[0].require);
  assert.deepEqual(preserved.edges[0].bindings, []);
});

async function run(saveReply) {
  const nodes = [
    { id: 'write', agentId: 'write', name: '写稿', cli: 'codex', execution: { outputs: ['manuscript'] } },
    { id: 'save', agentId: 'save', name: '存草稿', cli: 'codex', execution: { toolId: 'maitian.x-draft', inputs: ['manuscript'], outputs: ['postId', 'state'] } },
    { id: 'mark', agentId: 'mark', name: '登记', cli: 'codex', execution: { toolId: 'pht.save-draft', inputs: ['manuscript'] } }
  ];
  const calls = [];
  const stages = new Map();
  const result = await runStudioWorkflow({
    workflow: {
      agentNodes: nodes,
      graph: { nodes: nodes.map(({ id, agentId }) => ({ id, agentId })), edges: [
        { from: 'write', to: 'save', bindings: [{ output: 'manuscript', input: 'manuscript' }] },
        { from: 'write', to: 'mark', bindings: [{ output: 'manuscript', input: 'manuscript' }] },
        { from: 'save', to: 'mark', bindings: [], require: [{ field: 'state', equals: 'draft_saved' }, { field: 'postId' }] }
      ] }
    },
    directoryFor: () => '',
    onNode: node => stages.set(node.id, node),
    execute: async ({ agent, outputs }) => {
      calls.push(agent.id);
      if (agent.id === 'write') return { text: '稿', fields: { manuscript: '稿' } };
      if (agent.id === 'save') return saveReply;
      return { text: '已登记', fields: { status: 'saved' } };
    }
  });
  return { calls, stages, result };
}

test('register runs only when the X draft was saved and verified', async () => {
  const ok = await run({ text: '已存', fields: { postId: 'p1', state: 'draft_saved' } });
  assert.deepEqual(ok.calls, ['write', 'save', 'mark']);
  assert.equal(ok.stages.get('mark').state, 'finished');
});

test('register does not run when draft save finished without verification or failed', async () => {
  const unverified = await run({ text: '待核验', fields: { postId: 'p1', state: 'unknown' } });
  assert.deepEqual(unverified.calls, ['write', 'save']);
  assert.equal(unverified.stages.get('mark').state, 'failed');
  assert.match(unverified.stages.get('mark').output, /draft_saved/);
  const failed = await run({ failed: true, text: '保存失败', fields: { state: 'error' } });
  assert.deepEqual(failed.calls, ['write', 'save']);
  assert.equal(failed.stages.get('mark').state, 'skipped');
});

test('a short classify output still hands the full table to the writer', async () => {
  const table = '编号｜作者｜类别｜作用\n01｜甲｜痛点｜开头';
  const seen = [];
  await runStudioWorkflow({
    workflow: {
      agentNodes: [
        { id: 'classify', name: '归类', cli: 'codex' },
        { id: 'write', name: '写稿', cli: 'codex', execution: { inputs: ['commentPlan'], outputs: ['manuscript'] } }
      ],
      graph: { nodes: [{ id: 'classify', agentId: 'classify' }, { id: 'write', agentId: 'write' }],
        edges: [{ from: 'classify', to: 'write', bindings: [{ output: 'output', input: 'commentPlan' }] }] }
    },
    directoryFor: () => '',
    execute: async ({ agent, inputs }) => {
      if (agent.id === 'classify') return { text: '已归类 1 条', fields: { commentPlan: table } };
      seen.push(inputs.commentPlan);
      return { text: '稿', fields: { manuscript: '稿' } };
    }
  });
  assert.equal(seen[0], table);
});
