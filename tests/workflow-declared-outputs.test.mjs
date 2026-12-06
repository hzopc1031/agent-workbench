import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runStudioWorkflow } from '../src/studio-runner.mjs';

// Agent 节点交给 Agent 节点时没有工具契约可查：节点声明、且被下游连线用到的输出，
// 必须写进给模型的 outputFields 并在本节点核验（书房选题曾自创字段名，写稿节点按声明的名字取不到）。
const graph = { nodes: [{ id: 'topic', agentId: 'a' }, { id: 'write', agentId: 'b' }],
  edges: [{ from: 'topic', to: 'write', bindings: ['scene', 'readerNextQuestion', 'work'].map(name => ({ output: name, input: name })) }] };
const agentNodes = [{ id: 'a', name: '选题', execution: { inputs: [], outputs: ['scene', 'readerNextQuestion', 'work', 'unused'] } },
  { id: 'b', name: '写稿', execution: { textOnly: true, inputs: ['scene', 'readerNextQuestion', 'work'] } }];
const fields = { scene: '一幕', readerNextQuestion: '追问', work: '作品', unused: '没有连线用它' };

test('下游是 Agent 的节点：被连线用到的声明输出会告诉模型，并原样交给下游', async () => {
  const prompts = [];
  const result = await runStudioWorkflow({ workflow: { id: 'w', graph, agentNodes }, directoryFor: () => '', readHistory: async () => ({}),
    execute: async options => {
      prompts.push(options.input);
      if (options.agent.id === 'a') return { text: '选题', fields };
      assert.deepEqual(options.inputs, { scene: '一幕', readerNextQuestion: '追问', work: '作品' });
      return { text: '成稿' };
    } });
  assert.equal(result.failed, false);
  assert.match(prompts[0], /"outputFields":\[\{"name":"scene"\},\{"name":"readerNextQuestion"\},\{"name":"work"\}\]/);
});

test('模型自创字段名、没交被连线用到的声明输出时，本节点就报缺少必填输出，不再拖到下游', async () => {
  let topic;
  const result = await runStudioWorkflow({ workflow: { id: 'w', graph, agentNodes }, directoryFor: () => '', readHistory: async () => ({}),
    onNode: node => { if (node.id === 'topic') topic = node; },
    execute: async options => options.agent.id === 'a' ? { text: '选题', fields: { scene: '一幕', reader_question: '追问' } } : { text: '成稿' } });
  assert.equal(result.failed, true);
  assert.equal(topic.state, 'failed');
  assert.match(topic.output, /缺少必填输出：readerNextQuestion、work/);
});
