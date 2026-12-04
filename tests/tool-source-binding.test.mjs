import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { application } from '../server.mjs';
import { createAutoloop } from '../src/autoloop.mjs';
import { studioTools } from '../src/studio-tool-catalog.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';

// A demo plugin shaped like pht: make -> topicId, save needs topic_id (source:"tool") and text.
const cli = fileURLToPath(new URL('../scripts/tool-plugin.mjs', import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), 'desk-srcbind-'));
const pkg = path.join(root, 'pkg');
mkdirSync(path.join(pkg, 'plugin'), { recursive: true });
process.env.AGENT_DESK_TOOL_PLUGINS = path.join(root, 'registry.json');
process.env.AGENT_DESK_TOOL_LOGS = path.join(root, 'logs');
const io = (name, extra = {}) => ({ name, type: 'string', required: true, ...extra });
const tool = (id, extra) => ({ id, name: id, description: '测试工具 ' + id, timeoutMs: 10000, sideEffect: 'none',
  permissions: { read: [], write: [] }, ...extra });
const manifest = { schemaVersion: 1, id: 'demo', name: '测试插件', version: '0.0.1', description: '测试插件说明',
  package: { root: '..', files: ['plugin/plugin.json', 'plugin/tool.cjs'] },
  command: { program: process.execPath, args: ['${pluginDir}/tool.cjs'], cwd: '${packageRoot}' }, env: [],
  tools: [
    tool('demo.make', { inputs: [io('hint',{required:false})], outputs: [io('topicId', { description: '素材包编号' })] }),
    tool('demo.save', { inputs: [io('topic_id', { source: 'tool', description: '决定写入哪个素材包' }), io('text')], outputs: [io('saved')] })
  ] };
writeFileSync(path.join(pkg, 'plugin', 'plugin.json'), JSON.stringify(manifest, null, 2));
writeFileSync(path.join(pkg, 'plugin', 'tool.cjs'), 'process.stdout.write("{}")');
const registered = spawnSync(process.execPath, [cli, 'add', path.join(pkg, 'plugin', 'plugin.json'), '--confirm'], { encoding: 'utf8', env: { ...process.env } });
assert.equal(registered.status, 0, registered.stderr);

async function fixture(t, config = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-srcbind-'));
  const getSource = async agent => ({ agent, check: { state: 'partial', checkedAt: '2026-12-02T00:00:00.000Z', note: 'fixture' }, projects: [] });
  const app = await application({ port: 0, workspace: dir, dbFile: path.join(dir, 'test.sqlite'), getSource, autoloop: createAutoloop({ home: dir }), ...config });
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  const base = await app.listen();
  return async (url, data) => {
    const response = await fetch(base + url, data === undefined ? {} : { method: 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    return { status: response.status, data: await response.json() };
  };
}

const local = (id, name, execution = { task: name }) => ({ id, scope: 'local', name,
  localAgent: { name, description: name, provider: 'codex', cli: 'codex', execution } });
const graphOf = fromForTopic => ({
  nodes: [local('make', '采集', { toolId: 'demo.make' }), local('pick', '选题', { task: '选题', outputs: fromForTopic === 'make' ? ['text'] : ['topic_id'] }), local('save', '保存', { toolId: 'demo.save' })],
  edges: [{ from: 'make', to: 'pick', bindings: [{ output: 'topicId', input: 'topic' }] },
    { from: fromForTopic, to: 'save', bindings: [{ output: fromForTopic === 'make' ? 'topicId' : 'topic_id', input: 'topic_id' }] },
    ...(fromForTopic === 'make' ? [{ from: 'pick', to: 'save', bindings: [{ output: 'text', input: 'text' }] }] : [])]
});

test('a stored tool node may omit an input declared optional by its plugin',async()=>{
  const id='demo.make', workflow={agentNodes:[{id,name:id,cli:'codex',execution:{toolId:id,inputs:['hint']}}],
    graph:{nodes:[{id:'make',agentId:id}],edges:[]}};
  let calls=0;
  const r=await runStudioWorkflow({workflow,directoryFor:()=>'',execute:async ({inputs})=>{
    calls++; assert.deepEqual(inputs,{}); return {text:'ok',fields:{topicId:'test'}};
  }});
  assert.equal(r.failed,false); assert.equal(calls,1);
});

test('Egg sees source, required, type and description of every tool field', () => {
  const save = studioTools().find(item => item.id === 'demo.save');
  assert.deepEqual(save.inputs, ['topic_id', 'text']);
  assert.deepEqual(save.inputSpecs, [
    { name: 'topic_id', type: 'string', required: true, source: 'tool', description: '决定写入哪个素材包' },
    { name: 'text', type: 'string', required: true, source: 'any', description: '' }]);
  assert.deepEqual(save.outputSpecs, [{ name: 'saved', type: 'string', required: true, description: '' }]);
  assert.equal(studioTools().find(item => item.id === 'maitian.x-draft').inputSpecs[0].source, 'any');
});

test('saving a canvas refuses a source:"tool" input bound to a model step and accepts a tool step', async t => {
  const request = await fixture(t);
  const wrong = await request('/api/studio/workflows', { name: '绑错', description: '', graph: graphOf('pick') });
  assert.equal(wrong.status, 422);
  assert.match(wrong.data.error, /节点「保存」的输入 topic_id.*只能绑定工具节点的输出.*「选题」/);
  assert.equal((await request('/api/desk')).data.studio.workflows.length, 0);
  const right = await request('/api/studio/workflows', { name: '绑对', description: '', graph: graphOf('make') });
  assert.equal(right.status, 201);
  // Editing the saved flow into the wrong binding is refused as well and leaves the saved graph untouched.
  const saved = right.data;
  const bad = structuredClone(saved.graph);
  bad.edges = bad.edges.filter(edge => !(edge.to === 'save' && edge.from === 'make'));
  bad.edges.find(edge => edge.from === 'pick' && edge.to === 'save').bindings.push({ output: 'topic_id', input: 'topic_id' });
  const edit = await request('/api/studio/workflows', { id: saved.id, name: saved.name, description: '', graph: bad, revision: saved.updated_at });
  assert.equal(edit.status, 422);
  const stored = (await request('/api/desk')).data.studio.workflows.find(item => item.id === saved.id);
  assert.deepEqual(stored.graph.edges.find(edge => edge.to === 'save' && edge.bindings.some(link => link.input === 'topic_id')).from, 'make');
});

test('Egg refuses a plan that binds topic_id to a model step and keeps the reason in its history', async t => {
  const step = (name, extra = {}) => ({ scope: 'local', name, description: name, instructions: name, provider: 'codex', cli: 'codex',
    inputs: [], outputs: [], ...extra });
  const plan = topic => ({ kind: 'workflow', name: '素材流', description: '采集、选题、保存', steps: [
    step('采集', { toolId: 'demo.make', upstream: [] }),
    step('选题', { outputs: ['text'], upstream: [{ step: 1, output: 'topicId', input: 'topic' }] }),
    step('保存', { toolId: 'demo.save', upstream: [{ step: topic, output: topic === 1 ? 'topicId' : 'output', input: 'topic_id' },
      { step: 2, output: 'text', input: 'text' }] })] });
  let next = 2;
  const request = await fixture(t, { eggPlan: async () => plan(next) });
  const bad = await request('/api/studio/egg', { id: randomUUID(), prompt: '采集后选题再保存' });
  assert.equal(bad.status, 422);
  assert.match(bad.data.error, /只能绑定工具节点的输出/);
  const history = (await request('/api/studio/egg/history')).data.entries;
  assert.equal(history[0].state, 'failed');
  assert.match(history[0].reply, /topic_id.*「选题」/);
  assert.equal((await request('/api/desk')).data.studio.workflows.length, 0);
  next = 1;
  const good = await request('/api/studio/egg', { id: randomUUID(), prompt: '采集后选题再保存，这次绑对' });
  assert.equal(good.status, 201);
  const [make, , save] = good.data.project.graph.nodes;
  assert.ok(good.data.project.graph.edges.some(edge => edge.from === make.id && edge.to === save.id
    && edge.bindings.some(link => link.output === 'topicId' && link.input === 'topic_id')));
});

test('Egg context carries the tool field details and a read-only digest of bound Autoloop rules', async t => {
  let seen;
  let rules = [];
  const autoloop = { definitions: () => ({ rules }),
    status: async () => ({ online: true, state: { lines: [{ name: '每小时', paused: { since: '2026-12-02T00:00:00.000Z' } }] } }) };
  const request = await fixture(t, { autoloop, eggPlan: async context => { seen = context; return { kind: 'answer', message: '好' }; } });
  const workflow = await request('/api/studio/workflows', { name: '热点流', description: '', graph: graphOf('make') });
  rules = [{ name: '每小时', botKind: 'workflow', botId: workflow.data.id, when: { cron: '0 * * * *' }, prompt: '不应出现', to: 'agent-workbench-workflow-x' },
    { name: '本地规则', when: { cron: '5 * * * *' } }];
  assert.equal((await request('/api/studio/egg', { id: randomUUID(), prompt: '有哪些定时' })).status, 200);
  assert.deepEqual(seen.automationRules, [{ name: '每小时', botKind: 'workflow', botId: workflow.data.id, bot: '热点流', cron: '0 * * * *', enabled: false }]);
  assert.equal(JSON.stringify(seen.automationRules).includes('不应出现'), false);
  assert.equal(seen.availableTools.find(item => item.id === 'demo.save').inputSpecs[0].source, 'tool');
  assert.deepEqual(seen.availablePlugins, [{ pluginId: 'demo', name: '测试插件', version: '0.0.1', description: '测试插件说明' }]);
});

test('the rule file governs the save check: disabled lets the binding through, a broken file refuses the save with its reason', async t => {
  const rulesFile = path.join(root, 'rules-off.json');
  const data = JSON.parse(readFileSync(new URL('../config/egg-rules.json', import.meta.url), 'utf8'));
  data.rules.find(rule => rule.id === 'binding.tool-sourced-input').enabled = false;
  writeFileSync(rulesFile, JSON.stringify(data));
  const before = process.env.AGENT_DESK_EGG_RULES;
  process.env.AGENT_DESK_EGG_RULES = rulesFile;
  t.after(() => { if (before === undefined) delete process.env.AGENT_DESK_EGG_RULES; else process.env.AGENT_DESK_EGG_RULES = before; });
  const request = await fixture(t);
  assert.equal((await request('/api/studio/workflows', { name: '规则关闭', description: '', graph: graphOf('pick') })).status, 201);
  writeFileSync(rulesFile, '[]');
  const broken = await request('/api/studio/workflows', { name: '文件坏了', description: '', graph: graphOf('make') });
  assert.equal(broken.status, 503);
  assert.match(broken.data.error, /Egg 规则文件格式错误/);
});
