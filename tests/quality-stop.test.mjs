import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentInput, agentResult } from '../src/studio-agent.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';

// A quality gate that is not met ends the run as "nothing to do" (Autoloop reads a first line starting 没事可做 that way),
// never as a failure that would be retried or raise a card.
const nodes = ['collect', 'gate', 'write', 'save'].map(id => ({ id, agentId: id }));
const graph = { nodes, edges: [
  { from: 'collect', to: 'gate', bindings: [{ output: 'output', input: '清单' }] },
  { from: 'gate', to: 'write', bindings: [{ output: 'output', input: '选题' }] },
  { from: 'write', to: 'save', bindings: [{ output: 'output', input: '稿' }] }] };

async function run(receipts) {
  const calls = [], stages = new Map();
  const result = await runStudioWorkflow({ workflow: { graph, agentNodes: nodes.map(n => ({ id: n.id, name: n.id, cli: 'codex' })) },
    directoryFor: () => '', onNode: node => stages.set(node.id, node), execute: async ({ agent, outputs }) => {
      calls.push(agent.id);
      return agentResult(receipts[agent.id] ?? '{"status":"completed","output":"完成"}', outputs);
    } });
  return { calls, stages, result };
}

test('status nothing is a stop, not a failure', () => {
  const reply = agentResult('{"status":"nothing","output":"质量未达标：可读评论 0 条"}', ['topic_id']);
  assert.equal(reply.stop, true);
  assert.notEqual(reply.failed, true);
  assert.match(reply.text, /可读评论 0 条/);
  assert.match(agentInput({ name: 'a' }, { task: 't' }, 'x', []), /nothing/);
});

test('a gate that is not met skips everything below it and ends the run as nothing to do', async () => {
  const { calls, stages, result } = await run({ gate: '{"status":"nothing","output":"质量未达标：候选 2 可读评论 0 条（门槛 3）"}' });
  assert.deepEqual(calls, ['collect', 'gate']);
  assert.equal(stages.get('collect').state, 'finished');
  assert.equal(stages.get('gate').state, 'finished');
  assert.equal(stages.get('write').state, 'skipped');
  assert.equal(stages.get('save').state, 'skipped');
  assert.match(stages.get('write').output, /上游判定本轮不继续/);
  assert.equal(result.failed, false);
  assert.match(result.text.split('\n')[0], /^没事可做：.*质量未达标：候选 2 可读评论 0 条/);
  assert.match(result.text, /已完成：collect/);
});

test('a gate that passes runs the whole chain, and a real blocker is still a failure', async () => {
  const ok = await run({});
  assert.deepEqual(ok.calls, ['collect', 'gate', 'write', 'save']);
  assert.equal(ok.result.failed, false);
  assert.doesNotMatch(ok.result.text, /^没事可做/);
  const blocked = await run({ gate: '{"status":"blocked","output":"公开来源无法读取"}' });
  assert.equal(blocked.result.failed, true);
  assert.equal(blocked.stages.get('write').state, 'skipped');
});
