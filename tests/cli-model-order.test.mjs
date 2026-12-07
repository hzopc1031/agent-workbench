import assert from 'node:assert/strict';
import test from 'node:test';
import { selectRankedModel } from '../src/cli-model-order.mjs';
import { openStore } from '../src/store.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';
import { preserveGraphDetails, validateWorkflowGraph } from '../src/workflow-graph.mjs';

const gemini = { cli: 'agy', model: 'gemini-4-neon-high' };
const sonnet = { cli: 'agy', model: 'claude-sonnet-5-5' };
const codex = { cli: 'codex', model: 'gpt-6.2-sol' };
const agent = { id: 'writer', name: '写稿', cli: gemini.cli, model: gemini.model, execution: { task: '写稿' } };
const directoryFor = () => undefined;

test('checks the limiting window for each model family in order using the exact percentage', async () => {
  const calls = [];
  const options = { locate: cli => cli, read: async cli => {
    calls.push(cli);
    return { items: cli === 'agy' ? [
      { pool: 'Gemini Models', remaining: 58 },
      { pool: 'Gemini Models', remaining: 9.9, percent: 10 },
      { pool: 'Claude and GPT models', remaining: 10 }
    ] : [{ percent: 50 }] };
  } };
  assert.equal(await selectRankedModel({ minimum: 10, models: [gemini, sonnet, codex] }, agent, directoryFor, options), sonnet);
  assert.deepEqual(calls, ['agy']);
  assert.equal(await selectRankedModel({ minimum: 11, models: [gemini, sonnet, codex] }, agent, directoryFor, options), codex);
  assert.deepEqual(calls, ['agy', 'agy', 'codex']);
});

test('uses a candidate with unknown quota only when no verifiable candidate reaches the threshold', async () => {
  const options = { locate: cli => cli, read: async cli => {
    if (cli === 'agy') throw Error('额度查询失败');
    return { items: [{ percent: 20 }] };
  } };
  assert.equal(await selectRankedModel({ minimum: 20, models: [gemini, codex] }, agent, directoryFor, options), codex);
  assert.equal(await selectRankedModel({ minimum: 21, models: [gemini, codex] }, agent, directoryFor, options), gemini);
  await assert.rejects(selectRankedModel({ minimum: 21, models: [codex] }, agent, directoryFor, options), /21%/);
});

test('the first saved model is the creation default and the node flag can be removed', () => {
  const store = openStore(':memory:');
  try {
    store.setModelOrder({ minimum: 12, models: [gemini, codex] });
    assert.equal(store.defaultAgentCli(), 'agy');
    const created = store.saveStudioAgent({ name: '新 Agent', provider: 'codex', description: '' });
    assert.equal(created.cli, gemini.cli);
    assert.equal(created.model, gemini.model);
  } finally { store.close(); }
  const edges = [];
  const node = { id: 'write', agentId: 'writer' };
  const clean = value => value;
  const saved = validateWorkflowGraph({ nodes: [{ ...node, useModelOrder: true }], edges }, clean);
  assert.equal(saved.nodes[0].useModelOrder, true);
  assert.equal(validateWorkflowGraph(preserveGraphDetails({ nodes: [node], edges }, saved), clean).nodes[0].useModelOrder, true);
  const fixed = preserveGraphDetails({ nodes: [{ ...node, useModelOrder: false }], edges }, saved);
  assert.equal(validateWorkflowGraph(fixed, clean).nodes[0].useModelOrder, undefined);
});

test('workflow calls the selected model once and skips the dependent step when it fails', async () => {
  const graph = { nodes: [{ id: 'write', agentId: agent.id, useModelOrder: true }, { id: 'save', agentId: 'saver' }],
    edges: [{ from: 'write', to: 'save' }] };
  const calls = [], states = new Map();
  const result = await runStudioWorkflow({ workflow: { id: 'workflow', graph, agentNodes: [agent, { id: 'saver', name: '保存' }] },
    directoryFor, modelOrder: { minimum: 10, models: [gemini, codex] },
    selectModel: async () => codex, onNode: node => states.set(node.id, node.state),
    execute: async ({ agent: selected }) => { calls.push([selected.cli, selected.model]); throw Error('模型超时'); } });
  assert.equal(result.failed, true);
  assert.deepEqual(calls, [[codex.cli, codex.model]]);
  assert.deepEqual([...states], [['write', 'failed'], ['save', 'skipped']]);
});
