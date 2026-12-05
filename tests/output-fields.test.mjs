import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { application } from '../server.mjs';
import { createAutoloop, writeAutoloopJson } from '../src/autoloop.mjs';
import { agentInput, cliStdin, runEnvironmentNote } from '../src/studio-agent.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';

async function fixture(t, config = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-outputs-'));
  const home = path.join(dir, 'autoloop');
  writeAutoloopJson(home, 'config.json', { url: 'http://127.0.0.1:8787/scheduler', owner: 'fixture-owner', source: { key: 'fixture-source' } });
  const autoloop = createAutoloop({ home, base: 'http://127.0.0.1:8787/scheduler', request: async url =>
    new URL(url).pathname === '/v1/state' ? Response.json({ lines: [], runs: [] }) : Response.json({ error: 'fixture' }, { status: 404 }) });
  const app = await application({ port: 0, workspace: dir, dbFile: path.join(dir, 'test.sqlite'), autoloop,
    getSource: async agent => ({ agent, check: { state: 'partial', checkedAt: '2026-12-02T00:00:00.000Z', note: 'fixture' }, projects: [] }), ...config });
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  const base = await app.listen();
  const request = async (url, data) => {
    const response = await fetch(base + url, data === undefined ? {} : { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    return { status: response.status, data: await response.json() };
  };
  return request;
}

const local = (id, name, execution = { task: name }) => ({ id, scope: 'local', name, agentId: 'local:' + id,
  localAgent: { name, description: name, provider: 'codex', cli: 'codex', execution } });

test('Agent to Agent must bind the complete output and must not declare a named field', async t => {
  const request = await fixture(t);
  const named = await request('/api/studio/workflows', { name: '字段副本', description: '', graph: {
    nodes: [local('a', '采集', { task: '采集', outputs: ['candidates'] }), local('b', '写稿', { task: '写稿', inputs: ['candidates'] })],
    edges: [{ from: 'a', to: 'b', bindings: [{ output: 'candidates', input: 'candidates' }] }]
  } });
  assert.equal(named.status, 422);
  assert.match(named.data.error, /Agent 到 Agent.*完整产物/);
  assert.match(named.data.error, /outputs\.agent-to-agent-full-output/);
  const unused = await request('/api/studio/workflows', { name: '未消费字段', description: '', graph: {
    nodes: [local('a', '采集', { task: '采集', outputs: ['candidates'] }), local('b', '写稿')],
    edges: [{ from: 'a', to: 'b', bindings: [{ output: 'output', input: 'candidates' }] }]
  } });
  assert.equal(unused.status, 422);
  assert.match(unused.data.error, /命名输出 candidates.*没有被任何工具节点/);
  const ok = await request('/api/studio/workflows', { name: '完整产物', description: '', graph: {
    nodes: [local('a', '采集'), local('b', '写稿', { task: '写稿', inputs: ['candidates'] })],
    edges: [{ from: 'a', to: 'b', bindings: [{ output: 'output', input: 'candidates' }] }]
  } });
  assert.equal(ok.status, 201);
});

test('a field bound to a tool must match that tool inputSpecs by name, and the complete output is not enough', async t => {
  const request = await fixture(t);
  const whole = await request('/api/studio/workflows', { name: '整段给工具', description: '', graph: {
    nodes: [local('write', '写稿', { task: '写稿', outputs: ['manuscript'] }),
      local('save', '保存', { task: '保存', toolId: 'maitian.x-draft', inputs: ['manuscript'] })],
    edges: [{ from: 'write', to: 'save', bindings: [{ output: 'output', input: 'manuscript' }] }]
  } });
  assert.equal(whole.status, 422);
  assert.match(whole.data.error, /完整产物交给了工具/);
  const wrong = await request('/api/studio/workflows', { name: '字段名不对', description: '', graph: {
    nodes: [local('write', '写稿', { task: '写稿', outputs: ['draft'] }),
      local('save', '保存', { task: '保存', toolId: 'maitian.x-draft', inputs: ['manuscript'] })],
    edges: [{ from: 'write', to: 'save', bindings: [{ output: 'draft', input: 'manuscript' }] }]
  } });
  assert.equal(wrong.status, 422);
  assert.match(wrong.data.error, /须与 inputSpecs 的名称一致/);
  const unknown = await request('/api/studio/workflows', { name: '没有这个输入', description: '', graph: {
    nodes: [local('write', '写稿', { task: '写稿', outputs: ['draft'] }),
      local('save', '保存', { task: '保存', toolId: 'maitian.x-draft', inputs: ['manuscript'] })],
    edges: [{ from: 'write', to: 'save', bindings: [{ output: 'draft', input: 'draft' }] }]
  } });
  assert.equal(unknown.status, 422);
  assert.match(unknown.data.error, /inputSpecs 没有这一项/);
  const ok = await request('/api/studio/workflows', { name: '按合同填写', description: '', graph: {
    nodes: [local('a', '采集'), local('write', '写稿', { task: '写稿', outputs: ['manuscript'] }),
      local('save', '保存', { task: '保存', toolId: 'maitian.x-draft', inputs: ['manuscript'] })],
    edges: [{ from: 'a', to: 'write', bindings: [{ output: 'output', input: 'material' }] },
      { from: 'write', to: 'save', bindings: [{ output: 'manuscript', input: 'manuscript' }] }]
  } });
  assert.equal(ok.status, 201);
});

test('the Agent prompt only asks for fields when a downstream tool needs them, and then includes type and format', async t => {
  const agent = { name: '写稿', description: '写中文稿', cli: 'codex' };
  const profile = { task: '写稿', outputs: [] };
  const plain = agentInput(agent, profile, '本节点任务：写稿', []);
  assert.doesNotMatch(plain, /outputFields/);
  assert.doesNotMatch(plain, /fields 为命名输出对象/);
  assert.doesNotMatch(plain, /本轮下游工具需要命名输出/);
  assert.match(plain, /最后只返回一个 JSON 对象：status 为 completed、blocked 或 nothing，output 为实际产物/);
  const withTool = agentInput(agent, profile, '本节点任务：写稿', [
    { name: 'manuscript', type: 'string', required: true, description: '完整的纯文字定稿' }]);
  const body = JSON.parse(withTool.slice(withTool.indexOf('\n{') + 1));
  assert.deepEqual(body.outputFields, [{ name: 'manuscript', type: 'string', required: true, description: '完整的纯文字定稿' }]);
  assert.match(withTool, /本轮下游工具需要命名输出/);
});

test('the plain-text writing node receives its configured writing skill inside the editorial prompt', () => {
  const agent = { name: '写稿', description: '写中文稿', cli: 'agy' };
  const profile = { task: '写稿', outputs: [], textOnly: true, editorialDraft: true };
  const plain = agentInput(agent, profile, '本节点任务：写稿', []);
  assert.doesNotMatch(plain, /已配置技能|最后只返回一个 JSON/);
  const withSkill = agentInput(agent, profile, '本节点任务：写稿', [], '已配置技能 post-writing 的 SKILL.md\n先找到判断');
  assert.match(withSkill, /已配置技能 post-writing 的 SKILL\.md\n先找到判断\n\n本节点任务：写稿$/);
  assert.ok(withSkill.startsWith(plain.slice(0, plain.indexOf('\n\n本节点任务'))));
});

test('runStudioWorkflow asks the upstream Agent for the tool inputSpecs, not just a field name', async () => {
  const captured = [];
  const workflow = {
    graph: {
      nodes: [local('a', '采集'), local('write', '写稿', { task: '写稿', outputs: ['manuscript'] }),
        local('save', '保存', { task: '保存', toolId: 'maitian.x-draft', inputs: ['manuscript'] })],
      edges: [{ from: 'a', to: 'write', bindings: [{ output: 'output', input: 'material' }] },
        { from: 'write', to: 'save', bindings: [{ output: 'manuscript', input: 'manuscript' }] }]
    },
    agentNodes: [
      { id: 'local:a', name: '采集', provider: 'codex', cli: 'codex', execution: { task: '采集' } },
      { id: 'local:write', name: '写稿', provider: 'codex', cli: 'codex', execution: { task: '写稿', outputs: ['manuscript'] } },
      { id: 'local:save', name: '保存', provider: 'codex', cli: 'codex', execution: { task: '保存', toolId: 'maitian.x-draft', inputs: ['manuscript'] } }
    ]
  };
  await runStudioWorkflow({ workflow, workspace: tmpdir(), directoryFor: () => '',
    execute: async options => {
      captured.push({ name: options.agent.name, outputs: options.outputs, input: options.input });
      if (options.agent.execution?.toolId) return { text: '已保存', fields: { postId: 'x', preparationId: 'y', state: 'draft_saved' } };
      return { text: options.agent.name === '采集' ? '三条候选' : '定稿', fields: options.agent.name === '写稿' ? { manuscript: '定稿' } : {} };
    } });
  const collect = captured.find(item => item.name === '采集');
  const write = captured.find(item => item.name === '写稿');
  assert.deepEqual(collect.outputs, []);
  assert.doesNotMatch(collect.input, /outputFields/);
  assert.deepEqual(write.outputs, [{ name: 'manuscript', type: 'string', required: true, description: '完整的纯文字定稿' }]);
  assert.match(write.input, /完整的纯文字定稿/);
});

test('a tool node keeps no model', async t => {
  const request = await fixture(t);
  const save = local('save', '保存', { task: '保存', toolId: 'maitian.x-draft', inputs: ['manuscript'] });
  const write = local('write', '写稿', { task: '写稿', outputs: ['manuscript'] });
  save.localAgent.model = write.localAgent.model = 'gpt-test';
  const saved = await request('/api/studio/workflows', { name: '工具节点不带模型', description: '', graph: {
    nodes: [local('a', '采集'), write, save],
    edges: [{ from: 'a', to: 'write', bindings: [{ output: 'output', input: 'material' }] },
      { from: 'write', to: 'save', bindings: [{ output: 'manuscript', input: 'manuscript' }] }]
  } });
  assert.equal(saved.status, 201);
  const modelOf = id => saved.data.graph.nodes.find(n => n.id === id).localAgent.model;
  assert.equal(modelOf('save'), undefined);
  assert.equal(modelOf('write'), 'gpt-test');
});

test('the environment paragraph is not sent to the CLI; it is kept as a UI note', () => {
  const prompt = agentInput({ name: '采集', description: '采集', cli: 'codex' }, { task: '采集', outputs: [] }, '本节点任务：采集', []);
  const preamble = '本轮通过后台 codex exec 运行，不要假定桌面应用的浏览器连接已带到本轮。网页操作使用本轮实际可用的浏览器工具，或使用规则或 Skill 中已明确配置的浏览器入口。沿用该入口的会话，只交网页步骤，业务处理和中台回执仍由本轮负责；没有可用入口或需要本人恢复连接时，按待你处理的约定交回。\n\n';
  const assembled = preamble + prompt;
  const sent = cliStdin(prompt, assembled);
  assert.equal(sent, prompt);
  assert.doesNotMatch(sent, /本轮通过后台 codex exec 运行/);
  assert.doesNotMatch(sent, /不要假定桌面应用的浏览器连接/);
  assert.match(sent, /最后只返回一个 JSON 对象/);
  assert.match(runEnvironmentNote, /后台 CLI 运行/);
  assert.match(runEnvironmentNote, /不会带上桌面应用里已打开的浏览器连接/);
});
