import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { application, defaultDbFile } from '../server.mjs';
import { createAutoloop, readAutoloopJson, studioTargetPattern, writeAutoloopJson, emptyRules } from '../src/autoloop.mjs';
import { codexOptions } from '../src/codex-exec.mjs';

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-merge-'));
  const home = path.join(dir, 'autoloop');
  writeAutoloopJson(home, 'config.json', { url: 'http://127.0.0.1:8787/scheduler', owner: 'fixture-owner', source: { key: 'fixture-source' } });
  const autoloop = createAutoloop({ home, base: 'http://127.0.0.1:8787/scheduler', request: async url =>
    new URL(url).pathname === '/v1/state' ? Response.json({ lines: [], runs: [] }) : Response.json({ error: 'fixture' }, { status: 404 }) });
  const app = await application({ port: 0, workspace: dir, dbFile: path.join(dir, 'test.sqlite'), autoloop,
    getSource: async agent => ({ agent, check: { state: 'partial', checkedAt: '2026-12-02T00:00:00.000Z', note: 'fixture' }, projects: [] }) });
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  const base = await app.listen();
  return async (url, data) => {
    const response = await fetch(base + url, data === undefined ? {} : { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    return { status: response.status, data: await response.json() };
  };
}

const local = (id, name, execution = { task: name }) => ({ id, scope: 'local', name, agentId: 'local:' + id,
  localAgent: { name, description: name, provider: 'codex', cli: 'codex', execution } });

test('the visual editor keeps local Agents and field bindings when it saves bare { from, to } edges', async t => {
  const request = await fixture(t);
  const created = await request('/api/studio/workflows', { name: '热点链路', description: '', graph: {
    nodes: [local('pick', '选题'), local('write', '写稿', { task: '写稿', outputs: ['manuscript'] }),
      local('save', '存草稿', { task: '保存', toolId: 'maitian.x-draft', inputs: ['manuscript'] })],
    edges: [{ from: 'pick', to: 'write', bindings: [{ output: 'output', input: 'input' }] },
      { from: 'write', to: 'save', bindings: [{ output: 'manuscript', input: 'manuscript' }] }]
  } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const flow = created.data;
  // What a { from, to }-only editor sends back: moved nodes, edges without bindings, node details it does not know dropped.
  const graph = { nodes: flow.graph.nodes.map(({ id, name, instructions, x, y }) => ({ id, name, instructions, x: x + 40, y })),
    edges: flow.graph.edges.map(({ from, to }) => ({ from, to })) };
  const saved = await request('/api/studio/workflows', { id: flow.id, name: flow.name, description: '', revision: flow.updated_at, graph });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const byId = new Map(saved.data.graph.nodes.map(node => [node.id, node]));
  assert.equal(byId.get('save').scope, 'local');
  assert.equal(byId.get('save').localAgent.execution.toolId, 'maitian.x-draft');
  assert.deepEqual(byId.get('write').localAgent.execution.outputs, ['manuscript']);
  assert.equal(byId.get('pick').x, flow.graph.nodes.find(node => node.id === 'pick').x + 40);
  const edge = saved.data.graph.edges.find(item => item.from === 'write' && item.to === 'save');
  assert.deepEqual(edge.bindings, [{ output: 'manuscript', input: 'manuscript' }]);
  assert.equal(saved.data.warnings, undefined);
});

test('a new bare edge from the visual editor gets default tool bindings and a rule conflict never blocks the save', async t => {
  const request = await fixture(t);
  const reviewer = await request('/api/studio/agents', { name: '复核', provider: 'codex', cli: 'codex', description: '复核结果' });
  assert.equal(reviewer.status, 201);
  const created = await request('/api/studio/workflows', { name: '存稿后复核', description: '', graph: {
    nodes: [local('write', '写稿', { task: '写稿', outputs: ['manuscript'] }),
      local('save', '存草稿', { task: '保存', toolId: 'maitian.x-draft', inputs: ['manuscript'] })],
    edges: [{ from: 'write', to: 'save', bindings: [{ output: 'manuscript', input: 'manuscript' }] }]
  } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const flow = created.data;
  const nodes = [...flow.graph.nodes.map(({ id, name, x, y }) => ({ id, name, x, y })), { id: 'check', agentId: reviewer.data.id, name: '', x: 600, y: 80 }];
  const edges = [...flow.graph.edges.map(({ from, to }) => ({ from, to })), { from: 'save', to: 'check' }];
  const saved = await request('/api/studio/workflows', { id: flow.id, name: flow.name, description: '', revision: flow.updated_at, graph: { nodes, edges } });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const added = saved.data.graph.edges.find(item => item.from === 'save' && item.to === 'check');
  assert.ok(added.bindings.length > 0);
  assert.ok(added.bindings.every(binding => binding.output !== 'output'));
  // Dropping the only consumer of a named output breaks a binding rule; the editor's save still succeeds with a warning.
  const broken = await request('/api/studio/workflows', { id: flow.id, name: flow.name, description: '', revision: saved.data.updated_at,
    graph: { nodes: saved.data.graph.nodes.map(({ id, name, x, y }) => ({ id, name, x, y })), edges: [{ from: 'save', to: 'check' }] } });
  assert.equal(broken.status, 200, JSON.stringify(broken.data));
  assert.match(broken.data.warnings.join('\n'), /manuscript/);
  // Explicit bindings from other callers are still checked strictly.
  const strict = await request('/api/studio/workflows', { name: '严格', description: '', graph: {
    nodes: [local('a', '采集', { task: '采集', outputs: ['candidates'] }), local('b', '写稿', { task: '写稿', inputs: ['candidates'] })],
    edges: [{ from: 'a', to: 'b', bindings: [{ output: 'candidates', input: 'candidates' }] }] } });
  assert.equal(strict.status, 422);
});

test('an installation from before the rename keeps its database, Autoloop targets and worker', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-legacy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, '.local'));
  assert.equal(defaultDbFile(dir, {}), path.join(dir, '.local', 'agent-workbench.sqlite'));
  await writeFile(path.join(dir, '.local', 'yiwen.sqlite'), '');
  assert.equal(defaultDbFile(dir, {}), path.join(dir, '.local', 'yiwen.sqlite'));
  assert.equal(defaultDbFile(dir, { AGENT_WORKBENCH_DB: path.join(dir, 'other.sqlite') }), path.join(dir, 'other.sqlite'));
  await writeFile(path.join(dir, '.local', 'agent-workbench.sqlite'), '');
  assert.equal(defaultDbFile(dir, {}), path.join(dir, '.local', 'agent-workbench.sqlite'));

  assert.deepEqual(studioTargetPattern.exec('yiwen-workflow-ab0d5a6b').slice(1), ['workflow', 'ab0d5a6b']);
  assert.deepEqual(studioTargetPattern.exec('agent-workbench-agent-x1').slice(1), ['agent', 'x1']);
  const home = path.join(dir, 'runtime');
  const id = 'ab0d5a6b-816f-49b7-ac98-7eff6e257ed4';
  const command = [process.execPath, 'scripts/run-bot-workflow.mjs', 'db.sqlite', id, '{prompt}', 'workflow'];
  writeAutoloopJson(home, 'config.json', { url: 'http://127.0.0.1:8787/scheduler', owner: 'o', worker: { name: 'yiwen-local', key: 'k' } });
  const rules = emptyRules();
  rules.agents['yiwen-workflow-' + id] = { name: '潜在热点', worker: 'yiwen-local', use: 'command', command, access: 'read', maxActive: 1, timeout: 25 };
  rules.rules.push({ name: '潜在热点 · 每两小时', when: { cron: '0 8-20/2 * * *' }, to: 'yiwen-workflow-' + id, prompt: '采集' });
  writeAutoloopJson(home, 'rules.json', rules);
  const autoloop = createAutoloop({ home, base: 'http://127.0.0.1:8787/scheduler', request: async () => Response.json({ lines: [], runs: [] }) });
  const bound = autoloop.definitions().rules.find(rule => rule.name === '潜在热点 · 每两小时');
  assert.equal(bound.botKind, 'workflow');
  assert.equal(bound.botId, id);
  await autoloop.saveRule({ rule: { name: '潜在热点 · 每两小时', when: { cron: '0 8-20/2 * * *' } }, kind: 'workflow',
    bot: { id, name: '潜在热点' }, workflowCommand: command, cwd: dir });
  const after = readAutoloopJson(home, 'rules.json');
  assert.deepEqual(Object.keys(after.agents), ['yiwen-workflow-' + id]);
  assert.equal(after.agents['yiwen-workflow-' + id].worker, 'yiwen-local');
  assert.equal(after.rules[0].to, 'yiwen-workflow-' + id);
  assert.equal(after.rules[0].when.cron, '0 8-20/2 * * *');
});

test('Codex helpers take a model name, an invocation callback or both as options', () => {
  const onInvocation = () => {};
  assert.deepEqual(codexOptions('gpt-6.1-sol'), { model: 'gpt-6.1-sol' });
  assert.deepEqual(codexOptions(onInvocation), { onInvocation });
  assert.deepEqual(codexOptions({ model: 'm', onInvocation }), { model: 'm', onInvocation });
  assert.deepEqual(codexOptions(undefined), {});
  assert.deepEqual(codexOptions(''), {});
});

test('local nodes without a node name are titled by their local Agent name when read back', async t => {
  const request = await fixture(t);
  const bare = (id, name) => ({ ...local(id, name), name: '' });
  const created = await request('/api/studio/workflows', { name: '无名节点', description: '', graph: {
    nodes: [bare('a', '采集'), bare('b', '写稿')], edges: [{ from: 'a', to: 'b', bindings: [{ output: 'output', input: 'input' }] }] } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const desk = await request('/api/desk');
  const flow = desk.data.studio.workflows.find(item => item.id === created.data.id);
  assert.deepEqual(flow.graph.nodes.map(node => node.name), ['采集', '写稿']);
});
test('editing a scheduled Codex bot retains its provisioned workspace only', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'native-workspace-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const api = createAutoloop({home}), bot = {id:'one',name:'demo',cli:'codex',description:'run'};
  const target = 'agent-workbench-agent-one';
  const params = {kind:'agent', bot, executable:'codex', cwd:home};
  const file = () => readAutoloopJson(home, 'rules.json');
  const rule = {name:'morning',when:{cron:'0 8 * * *'}};
  await api.saveRule({...params,rule});
  assert.equal(file().agents[target].access,'read');
  const setup = file();
  setup.agents[target].access='edit';
  writeAutoloopJson(home,'rules.json',setup);
  await api.syncBotAgent({...params, bot:{...bot, name:'renamed'}});
  assert.equal(file().agents[target].access,'edit');
  await api.saveRule({...params,rule:{...rule,prompt:'new'}});
  assert.equal(file().agents[target].access,'edit');
  await assert.rejects(api.saveRule({...params,cwd:path.join(home,'other'),rule:{...rule,name:'other'}}),/工作目录/);
  assert.equal(file().rules.length,1);
  await api.saveRule({...params,cwd:path.join(home,'other'),rule});
  assert.equal(file().agents[target].access,'read');
});
