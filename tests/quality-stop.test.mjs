import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentInput, agentResult } from '../src/studio-agent.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';
import { preserveGraphDetails, validateWorkflowGraph } from '../src/workflow-graph.mjs';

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
  // Antigravity reports its interim progress lines ahead of the final JSON object.
  const prefixed = agentResult('正在核对来源；等待子任务结果。\n{\n  "status": "completed",\n  "output": "正文",\n  "fields": {}\n}');
  assert.notEqual(prefixed.failed, true);
  assert.equal(prefixed.text, '正文');
  // 2026-12-09 16:00 娱乐热帖核源：CLI 先写进度说明，再把回执放进 ```json 围栏；结尾的围栏不能被当成回执内容。
  const fenced = agentResult('事实已从两个来源核实，正在交付。\n\n```json\n{\n  "status": "completed",\n  "output": "正文",\n  "fields": {}\n}\n```');
  assert.notEqual(fenced.failed, true);
  assert.equal(fenced.text, '正文');
  // 2026-12-15 搬运工轮 2915：完整的 JSON 回执后面又附了一段读取说明，一篇 9 分稿因此被当成没有回执丢掉。块外的文字不属于回执。
  const suffixed = agentResult('```json\n{"status":"completed","output":"ok","fields":{"ratings":[{"url":"https://x.com/a/status/1","stopPower":4}]}}\n```\n\n读取方式说明（非产物内容）：本会话无 shell 权限，含 "引号" 和 { 花括号 }。', ['ratings']);
  assert.notEqual(suffixed.failed, true);
  assert.equal(suffixed.fields.ratings.length, 1);
  // 2026-12-16 搬运工轮 3112：整份回执被一对反引号包着、只有一行，按行首找 "{" 找不到，一整轮被当成没有回执。
  const ticked = agentResult('`{"status":"completed","output":"ok","fields":{"ratings":[{"url":"https://x.com/a/status/1","stopPower":4}]}}`', ['ratings']);
  assert.notEqual(ticked.failed, true);
  assert.equal(ticked.fields.ratings.length, 1);
  // 2026-12-17 搬运工轮 3203：模型把原句里的英文双引号原样写进字符串，JSON 不合法，一整轮连同一篇 8.5 分稿被当成没有回执丢掉。
  const quoted = agentResult('{"status":"completed","output":"稿","fields":{"ratings":[{"url":"https://x.com/a/status/1","stopPower":2,"material":"原句「传说中的"大睡理论"」，观点。"},{"url":"https://x.com/a/status/2","stopPower":4,"material":"他说 \\"好\\",\\n然后走了"}]}}', ['ratings']);
  assert.notEqual(quoted.failed, true);
  assert.equal(quoted.fields.ratings[0].material, '原句「传说中的"大睡理论"」，观点。');
  assert.equal(quoted.fields.ratings[1].material, '他说 "好",\n然后走了');
  assert.equal(agentResult('{"status":"completed","output":"只有说明",}', ['ratings']).failed, true);
  // 同一天的娱乐热帖核源：命名输出写进了 output，fields 没给；值算交上来了，缺字段照旧报缺。
  const nested = agentResult('{"status":"completed","output":{"material":"材料","sourceUrls":["https://a.example"]}}', ['material','sourceUrls']);
  assert.notEqual(nested.failed, true);
  assert.equal(nested.fields.material, '材料');
  assert.equal(agentResult('{"status":"completed","output":{"material":"材料"}}', ['material','sourceUrls']).failed, true);
  // 同日 16:24 重跑：命名输出直接放在顶层，output 没有；值同样算交上来了。
  const topLevel = agentResult('{"status":"completed","material":"材料","sourceUrls":["https://a.example"]}', ['material','sourceUrls']);
  assert.notEqual(topLevel.failed, true);
  assert.equal(topLevel.fields.material, '材料');
  assert.equal(agentResult('{"status":"completed","material":"材料"}', ['material','sourceUrls']).failed, true);
  assert.equal(agentResult('只有进度说明，没有回执').failed, true);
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

const branched = { nodes: [...nodes, { id: 'prepare', agentId: 'prepare', optional: true },
  { id: 'notify', agentId: 'notify', optional: true }], edges: [...graph.edges,
  { from: 'gate', to: 'prepare', bindings: [{ output: 'output', input: '证据' }] },
  { from: 'prepare', to: 'notify', require: [{ field: 'key' }], bindings: [] }] };

async function branchRun(receipt, notification) {
  const stages = new Map();
  const result = await runStudioWorkflow({ workflow: { graph: branched,
    agentNodes: branched.nodes.map(n => ({ id: n.id, name: n.id, cli: 'codex' })) },
  directoryFor: () => '', onNode: node => stages.set(node.id, node), execute: async ({ agent }) => {
    if (agent.id === 'prepare') return receipt;
    if (agent.id === 'notify') return notification;
    return { text: '主流程完成' };
  } });
  return { result, stages };
}

test('optional notifications can stop, skip or fail without changing the main result', async () => {
  const noSource = await branchRun({ text: '没有符合条件的原帖', stop: true });
  assert.equal(noSource.stages.get('notify').state, 'skipped');
  assert.doesNotMatch(noSource.result.text, /^没事可做/);
  const skip = await branchRun({ text: '没有标识' });
  assert.equal(skip.stages.get('notify').state, 'skipped');
  assert.equal(skip.result.failed, false);
  const done = await branchRun({ text: '已整理', fields: { key: 'event:42' } }, { text: '已入队' });
  assert.equal(done.stages.get('notify').state, 'finished');
  const failure = await branchRun({ text: '已整理', fields: { key: 'event:42' } },
    { text: '通知队列不可写', failed: true });
  assert.equal(failure.stages.get('save').state, 'finished');
  assert.equal(failure.stages.get('notify').state, 'failed');
  assert.equal(failure.result.failed, false);
  assert.match(failure.result.text, /可选节点未完成：notify/);
});

test('saving preserves optional steps and rejects required dependencies on them', () => {
  const oldEditor = { ...branched, nodes: branched.nodes.map(({ optional, ...node }) => node) };
  const saved = validateWorkflowGraph(preserveGraphDetails(oldEditor, branched), value => value);
  assert.equal(saved.nodes.find(n => n.id === 'notify').optional, true);
  assert.throws(() => validateWorkflowGraph({ ...branched, edges: [...branched.edges, { from: 'notify', to: 'save' }] },
    value => value), /必需节点不能依赖可选节点/);
});
