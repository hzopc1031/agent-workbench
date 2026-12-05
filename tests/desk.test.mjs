import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { application } from '../server.mjs';
import { createAutoloop, writeAutoloopJson } from '../src/autoloop.mjs';
import { failure, openStore } from '../src/store.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';
import { agentProfile, agentResult } from '../src/studio-agent.mjs';
import { agentDefinition, validateWorkflowGraph, workflowEventPrefix } from '../src/workflow-graph.mjs';
import { readSkillGuides, skillCatalog } from '../src/studio-skills.mjs';
import { requestDshPlan } from '../src/egg-bot.mjs';

const at = '2026-11-21T11:48:00.000Z';
async function fixture(t, config = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-test-'));
  const dbFile = path.join(dir, 'test.sqlite');
  let server;
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const getSource = async agent => ({
    agent, check: { state: agent === 'grok' ? 'unavailable' : 'partial', checkedAt: at, note: 'fixture', queueReadable: agent === 'codex' },
    ...(agent === 'codex' ? { projects: [{ cwd: dir, name: '演示项目', links: [{ id: 'thread-fixture', title: '示例会话', at }] }] } : {})
  });
  async function start() {
    const app = await application({ port: 0, workspace: dir, dbFile, getSource, autoloop: createAutoloop({ home: dir }), ...config });
    server = app.server;
    const base = await app.listen();
    return async (url, data, headers = {}) => {
      const response = await fetch(base + url, data === undefined ? { headers } : {
        method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(data)
      });
      const contentType = response.headers.get('Content-Type');
      return { status: response.status, data: contentType.includes('json') ? await response.json() : await response.text() };
    };
  }
  return { dir, request: await start(), restart: async () => {
    await new Promise(resolve => server.close(resolve));
    return start();
  } };
}

test('CodeBuddy and Claude can run in Agents, via native session resume and the scheduled command runner', async t => {
  const app = await fixture(t);
  const { request } = app;
  const directory = path.join(app.dir, 'CLI fixtures');
  await mkdir(directory);
  const session = randomUUID();
  const fixtureFile = path.join(directory, 'cli.cjs');
  await writeFile(fixtureFile, `
    const fs = require('node:fs');
    const [cli, ...flags] = process.argv.slice(2);
    if (!flags.includes('--print') || !flags.includes('plan')) process.exit(11);
    if (flags.includes('--resume') && flags[flags.indexOf('--resume')+1] !== '${session}') process.exit(12);
    const prompt = fs.readFileSync(0, 'utf8');
    const text = JSON.stringify(prompt.includes('你是工作室的通用助手 Egg Bot')
      ? {kind:'answer',message:cli+':egg'}
      : {status:'completed',output:cli+':'+(flags.includes('--resume')?'resume':prompt.includes('计划材料')?'scheduled':'first')});
    console.log(JSON.stringify(cli==='claude'?{type:'result',result:text,session_id:'${session}'}:{response:text,metadata:{sessionId:'${session}'}}));
  `);
  for (const cli of ['codebuddy', 'claude']) {
    const windows = process.platform === 'win32';
    const launcher = windows ? '@echo off\r\n"' + process.execPath + '" "%~dp0cli.cjs" ' + cli + ' %*\r\n'
      : '#!/bin/sh\nexec "' + process.execPath + '" "$(dirname "$0")/cli.cjs" ' + cli + ' "$@"\n';
    await writeFile(path.join(directory, cli + (windows ? '.cmd' : '')), launcher, { mode: 0o700 });
    const set = await request('/api/cli/directory', { cli, directory });
    assert.equal(set.status, 200, JSON.stringify(set.data));
    assert.equal((await request('/api/studio/egg/settings', { cli })).status, 200);
    const egg = await request('/api/studio/egg', { cli, prompt:'请告诉我工作室的用途' });
    assert.equal(egg.status, 200, JSON.stringify(egg.data));
    assert.equal(egg.data.message, cli+':egg');
    const agent = await request('/api/studio/agents', { name: '测试 ' + cli, provider: 'codex', cli, model: 'sonnet' });
    assert.equal(agent.status, 201);
    for (const mode of ['first','resume']) {
      const reply = await request('/api/studio/conversation', { kind:'agent', botId:agent.data.id, id:randomUUID(), prompt:'测试会话' });
      const chat = await request('/api/studio/conversation?kind=agent&id='+agent.data.id);
      const last = chat.data.messages.at(-1);
      assert.equal(reply.data.state, 'finished', JSON.stringify({ text:last.text, code:last.invocation?.exitCode, stderr:last.invocation?.stderr }));
      assert.equal(last.text, cli+':'+mode);
    }
    const rule = '定时 ' + cli;
    const scheduled = await request('/api/autoloop/rules', { botId:agent.data.id, rule:{ name:rule, when:{cron:'0 9 * * *'}, prompt:'计划材料' } });
    assert.equal(scheduled.status, 200, JSON.stringify(scheduled.data));
    const cfg = JSON.parse(await readFile(path.join(app.dir,'rules.json'),'utf8'));
    const runner = cfg.agents[cfg.rules.find(item=>item.name===rule).to];
    assert.equal(runner.use, 'command');
    const [file, ...args] = runner.command;
    const { stdout } = await promisify(execFile)(file,args.map(arg=>arg==='{prompt}'?'Agent 自动化中台按规则「'+rule+'」把这件活派给你。发生了：':arg),
      {cwd:app.dir,env:{ ...process.env,AGENT_AUTOLOOP_HOME:app.dir }});
    assert.match(stdout, new RegExp(cli+':scheduled'));
    const flow = await request('/api/studio/workflows',{name:'新 CLI '+cli,graph:{nodes:[{id:'draft',localAgent:{name:'本地写作',provider:'codex',cli},scope:'local'}],edges:[]}});
    assert.equal(flow.status, 201);
    assert.equal(flow.data.agentNodes[0].cli, cli);
  }
});

test('ZCode runs in Agents with its model pinned to the run, via native session resume and the scheduled command runner', async t => {
  const app = await fixture(t);
  const { request } = app;
  const directory = path.join(app.dir, 'ZCode Desktop');
  const session = randomUUID();
  await mkdir(path.join(directory, 'resources', 'glm'), { recursive: true });
  await writeFile(path.join(directory, 'resources', 'glm', 'zcode.cjs'), `
    const fs = require('node:fs');
    const args = process.argv.slice(2);
    const at = flag => { const i = args.indexOf(flag); return i < 0 ? null : args[i + 1]; };
    if (!at('-p') || !args.includes('plan') || !at('--disallowedTools')) process.exit(11);
    if (args.includes('--resume') && at('--resume') !== '${session}') process.exit(12);
    const picked = JSON.parse(fs.readFileSync(process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE, 'utf8')).config.defaultModelSelection;
    const model = picked.modelId + '@' + picked.options.reasoningLevel;
    const text = JSON.stringify(at('-p').includes('你是工作室的通用助手 Egg Bot')
      ? {kind:'answer',message:'zcode:egg'}
      : {status:'completed',output:'zcode:'+(args.includes('--resume')?'resume':at('-p').includes('计划材料')?'scheduled':'first')+':'+model});
    console.log(JSON.stringify({sessionId:'${session}',response:text}));
  `);
  // The signed-in provider is this machine's own; the pinned model and level are the workbench's.
  const previous = process.env.ZCODE_DATA_BASE_DIR;
  process.env.ZCODE_DATA_BASE_DIR = app.dir;
  t.after(() => { previous === undefined ? delete process.env.ZCODE_DATA_BASE_DIR : (process.env.ZCODE_DATA_BASE_DIR = previous); });
  const set = await request('/api/cli/directory', { cli: 'zcode', directory });
  assert.equal(set.status, 200, JSON.stringify(set.data));
  const choice = set.data.choices.find(cli => cli.id === 'zcode');
  assert.equal(choice.label, 'ZCode CLI（智谱）');
  assert.equal(choice.executable, path.join(directory, 'resources', 'glm', 'zcode.cjs'));
  assert.equal(choice.models[0], 'GLM-5.4$max');
  assert.equal((await request('/api/studio/egg/settings', { cli: 'zcode' })).status, 200);
  const egg = await request('/api/studio/egg', { cli: 'zcode', prompt:'请告诉我工作室的用途' });
  assert.equal(egg.status, 200, JSON.stringify(egg.data));
  assert.equal(egg.data.message, 'zcode:egg');
  const agent = await request('/api/studio/agents', { name: '测试 ZCode', provider: 'codex', cli: 'zcode', model: 'GLM-5.4$high' });
  assert.equal(agent.status, 201);
  for (const mode of ['first','resume']) {
    const reply = await request('/api/studio/conversation', { kind:'agent', botId:agent.data.id, id:randomUUID(), prompt:'测试会话' });
    const chat = await request('/api/studio/conversation?kind=agent&id='+agent.data.id);
    const last = chat.data.messages.at(-1);
    assert.equal(reply.data.state, 'finished', JSON.stringify({ text:last.text, code:last.invocation?.exitCode, stderr:last.invocation?.stderr }));
    assert.equal(last.text, 'zcode:'+mode+':GLM-5.4@high');
  }
  // Without a model the run uses GLM-5.4 at its highest level.
  const plain = await request('/api/studio/agents', { name: '默认模型 ZCode', provider: 'codex', cli: 'zcode' });
  await request('/api/studio/conversation', { kind:'agent', botId:plain.data.id, id:randomUUID(), prompt:'测试会话' });
  assert.equal((await request('/api/studio/conversation?kind=agent&id='+plain.data.id)).data.messages.at(-1).text, 'zcode:first:GLM-5.4@max');
  const rule = '定时 ZCode';
  const scheduled = await request('/api/autoloop/rules', { botId:agent.data.id, rule:{ name:rule, when:{cron:'0 9 * * *'}, prompt:'计划材料' } });
  assert.equal(scheduled.status, 200, JSON.stringify(scheduled.data));
  const cfg = JSON.parse(await readFile(path.join(app.dir,'rules.json'),'utf8'));
  const runner = cfg.agents[cfg.rules.find(item=>item.name===rule).to];
  assert.equal(runner.use, 'command');
  const [file, ...args] = runner.command;
  const { stdout } = await promisify(execFile)(file,args.map(arg=>arg==='{prompt}'?'Agent 自动化中台按规则「'+rule+'」把这件活派给你。发生了：':arg),
    {cwd:app.dir,env:{ ...process.env,AGENT_AUTOLOOP_HOME:app.dir }});
  assert.match(stdout, /zcode:scheduled:GLM-5\.4@high/);
  const flow = await request('/api/studio/workflows',{name:'ZCode 流程',graph:{nodes:[{id:'draft',localAgent:{name:'本地写作',provider:'codex',cli:'zcode'},scope:'local'}],edges:[]}});
  assert.equal(flow.status, 201);
  assert.equal(flow.data.agentNodes[0].cli, 'zcode');
});

test('a database saved before ZCode keeps its Agents and accepts ZCode afterwards', async t => {
  const app = await fixture(t);
  const old = (await app.request('/api/studio/agents', { name: '旧 Agent', provider: 'codex', cli: 'claude' })).data;
  const sqlite = new DatabaseSync(path.join(app.dir, 'test.sqlite'));
  try {
    sqlite.exec(`DROP TABLE studio_agent_cli;
      CREATE TABLE studio_agent_cli (
        agent_id TEXT PRIMARY KEY REFERENCES studio_agents(id) ON DELETE CASCADE,
        cli TEXT NOT NULL CHECK(cli IN ('codex','agy','dsh','codebuddy','claude'))
      );`);
    sqlite.prepare('INSERT INTO studio_agent_cli VALUES (?,?)').run(old.id, 'claude');
  } finally { sqlite.close(); }
  const request = await app.restart();
  assert.equal((await request('/api/studio/agents', { id: old.id, name: old.name, provider: 'codex' })).data.cli, 'claude');
  assert.equal((await request('/api/studio/agents', { name: 'ZCode Agent', provider: 'codex', cli: 'zcode' })).data.cli, 'zcode');
});

test('studio cards retain each schedule and mark only pauses reported by Autoloop', async t => {
  const rules = ['30 8,11,17 * * *', '0 15 * * *'].map((cron, i) => ({
    name: '排期' + i, botId: 'demo', botKind: 'agent', when: { cron }
  }));
  const configuration = { timezone: 'Asia/Shanghai', rules };
  let snapshot = { configuration, online: true, state: { lines: [{ name: '排期1', paused: { by: 'owner' } }], runs: [] } };
  const { request } = await fixture(t, { autoloop: { definitions: () => configuration, status: async () => snapshot } });
  async function cardRules() {
    await request('/api/autoloop');
    return (await request('/api/desk')).data.studio.botRules;
  }
  assert.deepEqual(await cardRules(), [rules[0], { ...rules[1], paused: true }]);
  snapshot = { online: false, configuration };
  assert.deepEqual(await cardRules(), rules);
});

test('a legacy scheduled Agent keeps its own preset in both the studio and the graph after rule removal', async t => {
  const rules = [];
  const autoloop = { definitions: () => ({ rules }), status: async () => ({ online: false }) };
  const received = [];
  const app = await fixture(t, { autoloop, conversationText: async turn => {
    received.push([turn.preset, turn.inputs, agentProfile(turn.bot, turn.rules, turn.workspace).task]);
    return { text: '本轮数据' };
  } });
  const bot = (await app.request('/api/studio/agents', { name: '采集', description: '简短说明', provider: 'codex' })).data;
  const flow = (await app.request('/api/studio/workflows', { name: '复用', agentIds: [bot.id] })).data;
  const preset = '调用已有的只读工具采集，保留原文链接。';
  rules.push({ botId: bot.id, botKind: 'agent', name: '每小时', prompt: preset, cwd: app.dir });
  const request = await app.restart();
  rules.length = 0;
  const desk = (await request('/api/desk')).data.studio;
  const ref = desk.workflows.find(item => item.id === flow.id).agentNodes[0];
  assert.equal(ref.id, bot.id);
  assert.equal(ref.execution.task, preset);
  assert.equal(ref.presetContext.cwd, app.dir);
  const result = await request('/api/studio/conversation', { kind: 'agent', botId: bot.id, id: randomUUID(), preset: true });
  assert.equal(result.data.state, 'finished');
  assert.deepEqual(received, [[true, {}, preset]]);
  const conflicts = ['任务甲','任务乙'].map(prompt => ({ botKind: 'agent', botId: bot.id, prompt }));
  assert.equal(agentProfile(bot, conflicts).task, bot.description);
});

test('DAG field bindings preserve complete typed data and a file reference across branches and joins', async () => {
  const agent = (id, inputs = [], outputs = []) => ({ id, name: id, cli: 'codex', execution: { task: '独立任务 ' + id, inputs, outputs } });
  const agents = [agent('collect', [], ['主题', '计数']), agent('review', ['素材']), agent('merge', ['校验','计数'])];
  const graph = { nodes: agents.map(a => ({ id: a.id, agentId: a.id })), edges: [
    { from:'collect', to:'review', bindings:[{ output:'主题', input:'素材' }] },
    { from:'collect', to:'merge', bindings:[{ output:'计数', input:'计数' }] },
    { from:'review', to:'merge', bindings:[{ output:'output', input:'校验' }] }
  ] };
  const record = { title:'第一手资料', content:'文'.repeat(20000), file: { path:'output/素材.md' }, flag:false };
  const calls = [], states = new Map();
  const result = await runStudioWorkflow({ workflow:{ description:'这个说明不要进入节点任务', agentNodes:agents, graph },
    directoryFor: () => null, onNode: row => states.set(row.id, row), execute: async ({ agent, input, outputs }) => {
      const task = JSON.parse(input.split('\n').at(-1)).task;
      assert.ok(!task.includes('这个说明不要进入节点任务'));
      const items = task.includes('本轮上游输入（资料）：\n') ? JSON.parse(task.split('本轮上游输入（资料）：\n')[1]) : [];
      calls.push([agent.id, items.map(i => [i.nodeId,i.input,i.value])]);
      const receipt = agent.id === 'collect' ? { output:'采集完成', fields:{ 主题:record, 计数:0 } }
        : agent.id === 'review' ? { output:{ verified:true, file:record.file } } : { output:'已汇合' };
      return agentResult(JSON.stringify({ status:'completed', ...receipt }), outputs);
    } });
  assert.equal(result.failed, false);
  assert.deepEqual(calls, [['collect',[]],['review',[['collect','素材',record]]],
    ['merge',[['collect','计数',0],['review','校验',{verified:true,file:record.file}]]]]);
  assert.equal(states.get('collect').fields.主题.content.length, 20000);
  const invalid = structuredClone(graph);
  invalid.edges[2].bindings[0].input = '计数';
  assert.throws(() => validateWorkflowGraph(invalid, String), /重复绑定/);
});

test('missing inputs, malformed receipts and blocked agents stop dependent work while independent roots run', async t => {
  const nodes = ['root','writer','other'].map(id => ({id, agentId:id}));
  const graph = {nodes, edges:[{from:'root',to:'writer',bindings:[{output:'output',input:'素材'}]}]};
  for (const receipt of ['等待候选或原文', '{"status":"blocked","output":"公开来源无法核对"}',
    '{"status":"completed","output":""}']) {
    const calls = [], stages = new Map();
    const result = await runStudioWorkflow({ workflow:{graph,agentNodes:nodes.map(n => ({id:n.id, name:n.id, cli:'codex'}))},
      directoryFor: () => '', onNode: node => stages.set(node.id,node), execute: async ({agent, outputs}) => {
        calls.push(agent.id);
        return agent.id === 'root' ? agentResult(receipt, outputs) : '独立分支完成';
      } });
    assert.deepEqual(calls, ['root','other']);
    assert.equal(result.failed,true);
    assert.equal(stages.get('root').state,'failed');
    assert.equal(stages.get('writer').state,'skipped');
    assert.equal(stages.get('other').state,'finished');
    assert.ok(stages.get('root').startedAt && stages.get('root').finishedAt);
    assert.ok(stages.get('writer').startedAt && stages.get('writer').finishedAt);
    assert.ok(stages.get('other').startedAt && stages.get('other').finishedAt);
  }
  const turns = [];
  const app = await fixture(t, {conversationText: async turn => {turns.push(turn); return {text:'稿件'};}});
  const bot = (await app.request('/api/studio/agents', { name:'写稿', provider:'codex',
    execution:{task:'依据给定素材生成稿件',inputs:['素材'],outputs:[]} })).data;
  const payload = {kind:'agent',botId:bot.id,id:randomUUID(),preset:true};
  assert.equal((await app.request('/api/studio/conversation', payload)).status,400);
  assert.equal((await app.request('/api/studio/conversation', {...payload, inputs:{素材:'原始材料'}})).data.state,'finished');
  const sources = [{ title: '材料', scores: [0, false] }];
  assert.equal((await app.request('/api/studio/conversation', {
    ...payload, id: randomUUID(), inputs: { 素材: sources }
  })).data.state, 'finished');
  assert.equal((await app.request('/api/studio/conversation', {
    ...payload, id: randomUUID(), prompt: '直接给的材料', inputs: { 素材: '' }
  })).data.state, 'finished');
  assert.deepEqual(turns.map(turn => turn.inputs), [{素材:'原始材料'}, {素材:sources}, {素材:'直接给的材料'}]);
  assert.deepEqual(agentResult('{"status":"completed","output":null,"fields":{"文件":{"path":"本轮.md"}}}').value,
    { 文件: { path: '本轮.md' } });
});

test('Egg Bot persists a generated fork and join with data mappings to global Agent references', async t => {
  const app = await fixture(t, {eggPlan: async ({availableAgents}) => ({
    kind:'workflow',name:'两路素材',description:'交叉核验材料',
    steps:[{id:availableAgents[0].id,upstream:[]},{id:availableAgents[0].id,upstream:[]},
      {name:'综合',description:'用两份材料写稿',provider:'codex', inputs:['甲','乙'],
       upstream:[{step:1,output:'output',input:'甲'},{step:2,output:'output',input:'乙'}]}]
  })});
  const agent = (await app.request('/api/studio/agents',{name:'供稿',provider:'codex'})).data;
  const answer = await app.request('/api/studio/egg',{prompt:'建两路取材的工作流'});
  assert.equal(answer.status,201);
  const flow = (await (await app.restart())('/api/desk')).data.studio.workflows[0];
  assert.deepEqual(flow.graph.nodes.slice(0,2).map(item=>item.agentId),[agent.id,agent.id]);
  assert.deepEqual(flow.graph.edges, [
    {from:'step-1',to:'step-3',bindings:[{output:'output',input:'甲'}]},
    {from:'step-2',to:'step-3',bindings:[{output:'output',input:'乙'}]}]);
  assert.deepEqual(flow.agentNodes.find(item=>item.name==='综合').execution.inputs,['甲','乙']);
});

test('Egg discovers local skills including multiline descriptions, without loading executable content', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'studio-catalog-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await mkdir(path.join(dir,'weekly-review'));
  await writeFile(path.join(dir,'weekly-review','SKILL.md'),'---\nname: weekly-review\ndescription: >-\n  整理工作记录。\n  按日期汇总。\n---\n正文内容');
  assert.deepEqual(await skillCatalog(dir),[]);
  await writeFile(path.join(dir,'README.md'),'[周报](weekly-review/SKILL.md) 收集周一到周日\n其他条目');
  const catalog = await skillCatalog(dir);
  assert.deepEqual(catalog,[{name:'weekly-review',description:'整理工作记录。 按日期汇总。'}]);
  const [guide, missing] = await readSkillGuides(['weekly-review', 'weekly-review', '../other'], catalog, dir);
  assert.match(guide.text,/正文内容/);
  assert.equal(guide.indexNotes,'[周报](weekly-review/SKILL.md) 收集周一到周日');
  assert.equal(missing.available,false);
  await rename(path.join(dir,'weekly-review','SKILL.md'),path.join(dir,'weekly-review','archived.md'));
  assert.equal((await readSkillGuides(['weekly-review'],catalog,dir))[0].available,false);
});

test('default execution CLI persists independently of Egg and is used only for new Agents', async t => {
  const app = await fixture(t, {
    listEggClis: () => ['codex', 'dsh', 'agy'].map(id => ({ id, available: true })),
    eggPlan: async ({ defaultAgentCli }) => {
      assert.equal(defaultAgentCli, 'agy');
      return { kind: 'agent', name: 'Egg 新建', description: '使用全局默认' };
    }
  });
  const { request } = app;
  const old = (await request('/api/studio/agents', { name: '旧 Agent', provider: 'dsh', cli: 'dsh' })).data;
  const sqlite = new DatabaseSync(path.join(app.dir, 'test.sqlite'));
  try { sqlite.prepare('DELETE FROM studio_agent_cli WHERE agent_id=?').run(old.id); }
  finally { sqlite.close(); }
  assert.equal((await request('/api/cli/default')).data.cli, 'codex');
  assert.equal((await request('/api/cli/default', { cli: 'gemini' })).status, 400);
  assert.equal((await request('/api/cli/default', { cli: 'agy' })).data.cli, 'agy');
  const after = await app.restart();
  const desk = (await after('/api/desk')).data;
  assert.equal(desk.egg.cli, 'codex');
  assert.equal(desk.studio.defaultCli, 'agy');
  assert.equal(desk.studio.agents.find(agent => agent.id === old.id).cli, 'dsh');
  assert.equal((await after('/api/studio/agents', { id: old.id, name: old.name, provider: 'codex' })).data.cli, 'dsh');
  assert.equal((await after('/api/studio/agents', { id: old.id, name: old.name, provider: 'codex', cli: 'codex' })).data.cli, 'codex');
  assert.equal((await after('/api/studio/agents', { name: '新全局', provider: 'codex' })).data.cli, 'agy');
  assert.equal((await after('/api/studio/egg', { prompt: '创建 Agent' })).data.project.cli, 'agy');
  const graph = { nodes: [{ id: 'local-step', scope: 'local', localAgent: { name: '新局部', model: 'gemini-4-neon-high' } }], edges: [] };
  const flow = (await after('/api/studio/workflows', { name: '有局部的画布', graph })).data;
  assert.equal(flow.agentNodes[0].cli, 'agy');
  assert.equal(flow.agentNodes[0].model, 'gemini-4-neon-high');
  await after('/api/cli/default', { cli: 'codex' });
  delete graph.nodes[0].localAgent.model;
  const edited = await after('/api/studio/workflows', { id: flow.id, revision: flow.updated_at, name: flow.name, graph });
  assert.equal(edited.data.agentNodes[0].cli, 'agy');
  assert.equal(edited.data.agentNodes[0].model, 'gemini-4-neon-high');
  graph.nodes[0].localAgent.model = '';
  const cleared = await after('/api/studio/workflows', { id: flow.id, revision: edited.data.updated_at, name: flow.name, graph });
  assert.equal(cleared.data.agentNodes[0].model, '');
});

test('configured skills reach CLI stdin for presets, chat, workflow nodes and scheduled Agent runs', async t => {
  const sandbox = await mkdtemp(path.join(tmpdir(), 'workbench-skills-'));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const skillsDirectory = path.join(sandbox, '.dsh', 'skills');
  await mkdir(skillsDirectory, { recursive: true });
  const names = ['fixture-first', 'fixture-second', 'fixture-third', 'fixture-fourth'];
  const marker = '需要保留的 SKILL.md 正文关键句';
  const external = path.join(sandbox, '自选 技能');
  const externalFile = path.join(external, 'SKILL.md');
  const externalMarker = '明确通过地址加载的技能';
  await mkdir(external);
  await writeFile(externalFile, '# 自选技能\n' + externalMarker);
  const guide = path.join(skillsDirectory, names[0], 'SKILL.md');
  await writeFile(path.join(skillsDirectory, 'README.md'), '[说明](fixture-first/SKILL.md) 索引条目');
  for (const name of names) {
    await mkdir(path.join(skillsDirectory, name));
    await writeFile(path.join(skillsDirectory, name, 'SKILL.md'), '# ' + name + '\n最后一节');
  }
  await writeFile(guide, '甲'.repeat(9200) + '\n' + marker + '\n' + '乙'.repeat(3300));
  const fake = path.join(sandbox, process.platform === 'win32' ? 'dsh.cmd' : 'dsh');
  await writeFile(path.join(sandbox, 'dsh-fixture.cjs'), [
    'const fs = require("node:fs"), path = require("node:path");',
    'if (process.argv.includes("--help")) console.log("--permission-mode --approval-policy");',
    'else {',
    '  const prompt = fs.readFileSync(0, "utf8");',
    '  fs.appendFileSync(path.join(__dirname, "stdin.jsonl"), JSON.stringify(prompt) + "\\n");',
    '  console.log(JSON.stringify({ type: "final", reason: { kind: "completed" }, text: JSON.stringify({ status: "completed", output: "fixture-ok" }) }));',
    '}'
  ].join('\n'));
  const shim = process.platform === 'win32'
    ? '@echo off\r\n"' + process.execPath + '" "%~dp0dsh-fixture.cjs" %*\r\n'
    : '#!/bin/sh\nexec "' + process.execPath + '" "$(dirname "$0")/dsh-fixture.cjs" "$@"\n';
  await writeFile(fake, shim, { mode: 0o700 });
  const app = await fixture(t, { skillsDirectory,
    listEggClis: () => [{ id: 'dsh', available: true, executable: fake }],
    eggPlan: async () => ({ kind: 'agent', name: 'Egg 技能', description: '技能执行', cli: 'dsh', skills: [names[0]] })
  });
  const { request } = app;
  assert.deepEqual((await request('/api/studio/skills')).data.skills.map(item => item.name).sort(), [...names].sort());
  assert.ok((await request('/api/studio/contract')).data.creation.agent.fields.includes('skills'));
  assert.deepEqual((await request('/api/studio/egg', { prompt: '创建带技能的 Agent' })).data.project.execution.skills, [names[0]]);
  assert.equal((await request('/api/cli/directory', { cli: 'dsh', directory: sandbox })).status, 200);
  const configured = [...names, externalFile];
  const definition = { name: '定时技能 Agent', provider: 'dsh', cli: 'dsh', execution: { task: '执行预设任务', skills: [...names, external] } };
  const make = await request('/api/studio/agents', definition);
  assert.equal(make.status, 201);
  const { id } = make.data;
  assert.deepEqual(make.data.execution.skills, configured);
  const partialEdit = await request('/api/studio/agents', { ...definition, id, execution: { task: definition.execution.task } });
  assert.deepEqual(partialEdit.data.execution.skills, configured);
  for (const invalid of ['fixture-first', ['../fixture'], ['missing'], [names[0], names[0]], [external, externalFile],
    [path.join(sandbox, 'missing', 'SKILL.md')], ['https://example.org/SKILL.md'], ['//server/share/SKILL.md']])
    assert.equal((await request('/api/studio/agents', { ...definition, id, execution: { skills: invalid } })).status, 400);
  const runPreset = () => request('/api/studio/conversation', { kind: 'agent', botId: id, id: randomUUID(), preset: true });
  assert.equal((await runPreset()).data.state, 'finished');
  assert.equal((await request('/api/studio/run', { id: randomUUID(), agentId: id })).data.state, 'finished');
  assert.equal((await request('/api/studio/conversation', { kind: 'agent', botId: id, id: randomUUID(), prompt: '用户本轮提问' })).data.state, 'finished');
  const workflow = (await request('/api/studio/workflows', { name: '技能画布', graph: { nodes: [
    { id: 'reference', agentId: id, instructions: '全局节点预设' },
    { id: 'own', scope: 'local', localAgent: { ...definition, name: '局部节点' } }
  ], edges: [] } })).data;
  assert.deepEqual(workflow.agentNodes.map(node => node.execution.skills), [configured, configured]);
  const runId = randomUUID();
  assert.equal((await request('/api/studio/workflow-run', { botId: workflow.id, id: runId, revision: workflow.updated_at })).status, 202);
  let nodes;
  for (let turn = 0; turn < 200; turn++) {
    nodes = (await request('/api/studio/workflow-nodes?' + new URLSearchParams({ id: workflow.id, run: runId + '/bot' }))).data.nodes;
    if (nodes?.length === 2 && nodes.every(node => ['finished', 'failed'].includes(node.state))) break;
    await delay(50);
  }
  assert.deepEqual(nodes?.map(node => node.state), ['finished', 'finished']);
  for (const node of nodes) assert.ok(node.invocation.stdin.includes(marker));

  const sched = await request('/api/autoloop/rules', { botId: id,
    rule: { name: '夹具定时', when: { cron: '0 9 * * *' }, prompt: '此规则的专属任务' } });
  assert.equal(sched.status, 200);
  const rules = async () => JSON.parse(await readFile(path.join(app.dir, 'rules.json'), 'utf8'));
  const file = await rules();
  assert.equal(file.rules[0].skill, names.join(', '));
  const [program, ...args] = file.agents[file.rules[0].to].command;
  const updatedMarker = '重读后的技能正文';
  await writeFile(guide, marker + '\n' + updatedMarker);
  const { stdout } = await promisify(execFile)(program, args.map(arg => arg === '{prompt}'
    ? 'Agent 自动化中台按规则「夹具定时」把这件活派给你。发生了：' : arg), {
    cwd: app.dir, env: { ...process.env, AGENT_AUTOLOOP_HOME: app.dir, HOME: sandbox, USERPROFILE: sandbox }
  });
  assert.match(stdout, /fixture-ok/);
  const capture = async () => (await readFile(path.join(sandbox, 'stdin.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  const prompts = await capture();
  assert.equal(prompts.length, 6);
  for (const prompt of prompts) {
    for (const name of names) assert.ok(prompt.includes('已配置技能 ' + name + ' 的 SKILL.md'));
    assert.ok(prompt.includes(marker));
    assert.ok(prompt.includes(externalMarker));
    assert.ok(prompt.includes('索引条目'));
  }
  assert.match(prompts[2], /用户本轮提问/);
  assert.match(prompts[3], /全局节点预设/);
  assert.match(prompts[5], /此规则的专属任务/);
  assert.ok(prompts[5].includes(updatedMarker));
  await rm(guide);
  assert.equal((await runPreset()).data.state, 'failed');
  assert.equal((await capture()).length, 6);
  const cleared = await request('/api/studio/agents', { ...definition, id, execution: { task: '执行预设任务', skills: [] } });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.data.execution.skills, []);
  const clearedRules = await rules();
  assert.equal(clearedRules.rules[0].skill, undefined);
  assert.equal(clearedRules.agents[file.rules[0].to].use, 'dsh');
  assert.deepEqual(clearedRules.rules[0].when, file.rules[0].when);
  const reassigned = await request('/api/studio/agents', { ...definition, id, execution: { ...definition.execution, skills: [names[1]] } });
  assert.equal(reassigned.status, 200);
  const existingRule = await rules();
  assert.deepEqual(existingRule.rules[0], { ...clearedRules.rules[0], skill: names[1] });
  assert.equal(existingRule.agents[file.rules[0].to].use, 'command');
});

test('Egg discovers tools and extends the original workflow in place, rolling back invalid bindings and stale edits', async t => {
  let pending;
  const app = await fixture(t, { eggPlan:async ({ prompt, availableWorkflows, availableTools, availableAgents }) => {
    const flow = availableWorkflows[0], tool = availableTools[0];
    if (prompt === '并发修改') await pending();
    const existing = availableAgents.find(agent => agent.execution.toolId === tool.id);
    return {kind:'append',workflowId:flow.id,afterNodeId:flow.graph.nodes.at(-1).id,
      steps:[{ id: existing?.id, scope:'global', name:'投递', description:'交付原稿', provider:'codex', toolId:tool.id,
        upstream:[{step:0,output:prompt === '错误输入' ? '错' : tool.inputs[0],input:prompt === '错误输入' ? '错' : tool.inputs[0]}] }]};
  } });
  const request = app.request;
  const writer = (await request('/api/studio/agents',{name:'供稿',provider:'codex'})).data;
  const flow = (await request('/api/studio/workflows',{name:'原工作流',agentIds:[writer.id]})).data;
  const submit = prompt => request('/api/studio/egg', { prompt });
  assert.equal((await submit('错误输入')).status,422);
  assert.equal((await request('/api/studio/contract')).data.availableAgents.length,1);
  pending = async () => assert.equal((await request('/api/studio/workflows',
    {id:flow.id,name:'新名字',description:'同时更新',graph:flow.graph,revision:flow.updated_at})).status,200);
  assert.equal((await submit('并发修改')).status,409);
  const updated = (await submit('追加交稿')).data;
  assert.equal(updated.change,'append');
  assert.equal(updated.project.id,flow.id);
  assert.deepEqual(updated.project.graph.nodes[0],{...flow.graph.nodes[0],instructions:''});
  const saved = (await (await app.restart())('/api/studio/contract')).data;
  assert.equal(saved.availableWorkflows.length,1);
  assert.equal(saved.availableAgents.length,2);
  const graph = saved.availableWorkflows[0].graph;
  assert.deepEqual(graph.edges[0],{from:graph.nodes[0].id,to:graph.nodes[1].id,bindings:[{output:'manuscript',input:'manuscript'}]});
  assert.deepEqual(saved.availableAgents.find(a => a.name==='投递').execution.outputs,saved.availableTools[0].outputs);
});

test('rechecking a failed draft verifies only the recorded manuscript and retains the initial receipt after restart', async t => {
  const id = randomUUID(), postId = randomUUID(), payload = JSON.stringify({ tool:'maitian.x-draft', inputs:{manuscript:'这篇定稿'} });
  const error = '麦田草稿状态 unknown，请核对原回执\n麦田稿件：' + postId;
  let verified = 0, ran = 0;
  const app = await fixture(t, {
    conversationText: async ({onNode}) => {
      ran++;
      onNode({id:'step-1',name:'投递',state:'failed',input:payload,output:error});
      return {failed:true,text:error};
    },
    verifyReceipt: async draft => {
      assert.deepEqual(draft,{manuscript:'这篇定稿',postId}); verified++;
      return {text:'原稿已核实',fields:{postId,preparationId:'p1',state:'draft_saved'}};
    }
  });
  const agent = (await app.request('/api/studio/agents',{name:'投递',provider:'codex'})).data;
  const flow = (await app.request('/api/studio/workflows',{name:'成稿交付',agentIds:[agent.id]})).data;
  await app.request('/api/studio/workflow-run',{botId:flow.id,id,revision:flow.updated_at});
  const target = {botId:flow.id,runId:id+'/bot',nodeId:'step-1'};
  const historyUrl = '/api/studio/workflow-node-history?' + new URLSearchParams({id:flow.id,node:'step-1'});
  assert.equal((await app.request(historyUrl)).data.entries[0].node.canVerifyReceipt,true);
  assert.equal((await app.request('/api/studio/workflow-node-receipt',{...target,nodeId:'missing'})).status,409);
  const checked = await app.request('/api/studio/workflow-node-receipt',target);
  assert.equal(checked.data.node.priorOutput,error);
  const request = await app.restart();
  assert.equal((await request('/api/studio/workflow-node-receipt',target)).data.node.output,'原稿已核实');
  const entry = (await request(historyUrl)).data.entries[0];
  assert.deepEqual([entry.state,entry.node.state,ran,verified],['finished','finished',1,1]);
});

test('read-only query keeps unknown coverage and restores project planning after restart', async t => {
  const app = await fixture(t);
  const { request } = app;
  const desk = (await request('/api/sync', {})).data;
  const projectId = desk.projects[0].id;
  const task = (await request('/api/tasks', { projectId, title: '整理上线计划', body: '', agent: '' })).data;
  assert.equal(task.state, 'pending');
  const result = (await request('/api/query', { question: '还有什么没做？', projectId: '', agent: '' })).data;
  assert.equal(result.result.projects[0].tasks[0].title, '整理上线计划');
  assert.equal(result.result.sources.find(s => s.agent === 'grok').state, 'unavailable');
  assert.equal(result.result.projects[0].activity[0].title, '示例会话');
  const after = await app.restart();
  assert.deepEqual((await after('/api/query?id=' + result.id)).data, result);
  assert.equal((await after('/api/desk')).data.tasks[0].id, task.id);
  await after('/api/tasks/status', { id: task.id, state: 'done' });
  assert.equal((await after('/api/query', { question: '还有什么没做？' })).data.result.counts.matches, 0);
});

test('same run folds stage updates, preserves the finish, and records only the first answer', async t => {
  const { request } = await fixture(t);
  const projectId = (await request('/api/desk')).data.projects[0].id;
  const base = { projectId, agent: 'dsh', runId: 'fixture-run', kind: 'stage', title: '进展', body: '已记录' };
  const stage = (await request('/api/reports', { ...base, eventId: 'stage-1', at })).data;
  const latest = (await request('/api/reports', { ...base, eventId: 'stage-2', at: '2026-11-21T11:50:00.000Z' })).data;
  const finish = (await request('/api/reports', { ...base, eventId: 'finish', kind: 'finished' })).data;
  const need = (await request('/api/reports', { ...base, eventId: 'need', kind: 'decision' })).data;
  assert.equal((await request('/api/reports', { ...base, eventId: 'stage-1', at })).data.id, stage.id);
  assert.equal((await request('/api/reports', { ...base, eventId: 'stage-1', at, body: '不同' })).status, 409);
  const { reports } = (await request('/api/desk')).data;
  assert.equal(reports[0].id, need.id);
  assert.equal(reports.find(r => r.id === latest.id).count, 2);
  assert.ok(reports.some(r => r.id === finish.id));
  assert.equal((await request('/api/timeline?id=' + latest.id)).data.length, 4);
  assert.equal((await request('/api/reports/answer', { id: need.id, body: '继续处理' })).status, 201);
  assert.equal((await request('/api/reports/answer', { id: need.id, body: '另一个答复' })).status, 409);
  assert.equal((await request('/api/reports/answer/read', { agent: 'dsh', eventId: 'need' })).data.answer.body, '继续处理');
});

test('planning and original-thread notification are separate and prevent duplicate sends', async t => {
  let sends = 0;
  const { request } = await fixture(t, { sendCodex: async ({ beforeSend }) => {
    sends++; beforeSend();
    return { state: 'unknown', receipt: 'fixture uncertainty' };
  } });
  const projectId = (await request('/api/sync', {})).data.projects[0].id;
  const plan = { id: randomUUID(), action: 'plan', title: '分阶段整理', targets: [{ projectId }] };
  assert.equal((await request('/api/dispatch', plan)).data.targets[0].state, 'planned');
  assert.equal((await request('/api/dispatch', plan)).status, 201);
  assert.equal((await request('/api/desk')).data.tasks.length, 1);
  const notify = { ...plan, id: randomUUID(), action: 'notify', targets: [{ projectId, threadId: 'thread-fixture' }] };
  assert.equal((await request('/api/dispatch', notify)).status, 400);
  const first = await request('/api/dispatch', { ...notify, confirmed: true });
  assert.equal(first.data.targets[0].state, 'unknown');
  const second = await request('/api/dispatch', { ...notify, confirmed: true });
  assert.equal(second.data.targets[0].state, 'unknown');
  assert.equal(sends, 1);
});

test('loopback API rejects foreign origins, cross-site reads and forwarded requests', async t => {
  const { request } = await fixture(t);
  assert.equal((await request('/')).status, 200);
  assert.equal((await request('/api/desk', undefined, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await request('/api/sync', {}, { Origin: 'https://example.test' })).status, 403);
  assert.equal((await request('/api/desk', undefined, { 'X-Forwarded-For': '127.0.0.1' })).status, 403);
});

test('a global Agent is reused by two saved workflows and runs only its configured source', async t => {
  const collected = [];
  const app = await fixture(t, { getSource: async (agent, options) => {
    collected.push({ agent, includeUpdates: options?.includeUpdates });
    return { agent, check: { state: 'partial', checkedAt: at, note: 'isolated fixture' } };
  } });
  const { request } = app;
  const initial = (await request('/api/desk')).data.studio;
  assert.deepEqual(initial.agents.map(a => [a.name, a.builtin, a.pinned_at]), [['Egg Bot', true, null]]);
  assert.deepEqual(initial.workflows, []);
  const agentResponse = await request('/api/studio/agents', { name: '项目巡查', provider: 'dsh', description: '可重用' });
  assert.equal(agentResponse.status, 201);
  const { id: agentId } = agentResponse.data;
  assert.equal((await request('/api/studio/agents', { name: '项目巡查', provider: 'codex' })).status, 409);
  const first = (await request('/api/studio/workflows', { name: '每日巡查', agentIds: [agentId] })).data;
  const second = (await request('/api/studio/workflows', { name: '周收尾', agentIds: [agentId] })).data;
  const failedEdit = await request('/api/studio/workflows', { id: first.id, name: first.name, agentIds: ['invalid'] });
  assert.equal(failedEdit.status, 400);
  const empty = (await request('/api/studio/workflows', { name: '待配置', agentIds: [] })).data;
  assert.equal((await request('/api/query', { question: '看进展', workflowId: empty.id })).status, 400);

  const before = (await request('/api/query', { question: '看进展', workflowId: first.id, agent: 'grok' })).data;
  assert.deepEqual(collected, [{ agent: 'dsh', includeUpdates: true }]);
  assert.deepEqual(before.result.sources.map(source => source.agent), ['dsh']);
  assert.deepEqual(before.result.workflow.nodes, [{ id: agentId, name: '项目巡查', provider: 'dsh' }]);
  const updated = await request('/api/studio/agents', { id: agentId, name: '统一巡查', provider: 'codex' });
  assert.equal(updated.status, 200);

  const after = await app.restart();
  const { studio } = (await after('/api/desk')).data;
  assert.equal(studio.agents.find(a => a.id === agentId).reference_count, 2);
  for (const id of [first.id, second.id]) {
    const workflow = studio.workflows.find(row => row.id === id);
    assert.deepEqual(workflow.agentNodes.map(item => [item.id, item.name]), [[agentId, '统一巡查']]);
  }
  const replay = (await after('/api/query?id=' + before.id)).data;
  assert.equal(replay.result.workflow.nodes[0].name, '项目巡查');
  const next = (await after('/api/query', { question: '看进展', workflowId: second.id })).data;
  assert.equal(collected.at(-1).agent, 'codex');
  assert.deepEqual(next.result.sources.map(source => source.agent), ['codex']);
});

test('existing Egg Bot references and pins for either project type survive restart', async t => {
  const app = await fixture(t);
  const { request } = app;
  const [egg] = (await request('/api/desk')).data.studio.agents;
  assert.equal(egg.name, 'Egg Bot');
  assert.equal(egg.pinned_at, null);
  const flow = (await request('/api/studio/workflows', { name: 'Egg Bot 参考', agentIds: [egg.id] })).data;
  assert.equal(flow.agentNodes[0].id, egg.id);
  assert.equal((await request('/api/studio/pin', { kind: 'workflow', id: egg.id, pinned: true })).status, 404);
  assert.equal((await request('/api/studio/pin', { kind: 'agent', id: egg.id, pinned: 'true' })).status, 400);
  const pin = { kind: 'agent', id: egg.id, pinned: true };
  const first = (await request('/api/studio/pin', pin)).data;
  assert.ok(first.pinned_at);
  assert.deepEqual((await request('/api/studio/pin', pin)).data, first);
  const flowPin = (await request('/api/studio/pin', { kind: 'workflow', id: flow.id, pinned: true })).data;
  assert.ok(flowPin.pinned_at);

  await request('/api/studio/agents', { id: egg.id, name: egg.name, provider: 'dsh',
    description:'告诉 Egg Bot 你想做什么。它会查找工作室里的 Agent、工作流、工具和本机技能，创建 Bot，也能给已有工作流接上新步骤。' });
  const after = await app.restart();
  let { studio } = (await after('/api/desk')).data;
  assert.equal(studio.agents.length, 1);
  assert.equal(studio.agents[0].provider, 'dsh');
  assert.equal(studio.agents[0].description,egg.description);
  assert.equal(studio.agents[0].pinned_at, first.pinned_at);
  assert.equal(studio.workflows[0].pinned_at, flowPin.pinned_at);
  const clear = (await after('/api/studio/pin', { ...pin, pinned: false })).data;
  assert.equal(clear.pinned_at, null);
  await after('/api/studio/agents',{id:egg.id,name:egg.name,provider:'dsh',description:'自定义介绍'});
  ({ studio } = (await (await app.restart())('/api/desk')).data);
  assert.equal(studio.agents[0].description,'自定义介绍');
  assert.equal(studio.agents[0].pinned_at, null);
  assert.equal(studio.workflows[0].pinned_at, flowPin.pinned_at);
});

test('Egg Bot creates local projects and saves generated workflow nodes atomically', async t => {
  const first = { name: '进度巡查', description: '整理进度', provider: 'codex' };
  const app = await fixture(t, {
    eggPlan: async ({ prompt, availableAgents }) => {
      assert.ok(!availableAgents.some(agent => agent.name === 'Egg Bot'));
      if (prompt === '新建 Agent') return { kind: 'agent', ...first };
      if (prompt === '需要澄清') return { kind: 'clarify', clarification: '请补充用途。' };
      const existing = availableAgents.find(agent => agent.name === first.name);
      return {
        kind: 'workflow', name: '研发周报', description: '整理进展和阻塞',
        steps: [{ id: prompt === '无效引用' ? 'unknown' : existing.id, instructions: '从输入中提取项目进展及阻塞。' },
          { name: prompt === '重名工作流' ? '应当回滚' : '阻塞汇总', description: '汇总阻塞', instructions: '按上一步的阻塞清单写周报。', provider: 'dsh' }]
      };
    }
  });
  const create = prompt => app.request('/api/studio/egg', { prompt });
  assert.equal((await app.request('/api/studio/egg', { prompt: '新建 Agent' }, { Origin: 'https://example.com' })).status, 403);
  assert.equal((await create('需要澄清')).status, 422);
  const agent = await create('新建 Agent');
  assert.equal(agent.status, 201);
  assert.equal(agent.data.project.name, first.name);
  const contract = (await app.request('/api/studio/contract')).data;
  assert.equal(contract.creation.generation.endpoint, '/api/studio/egg');
  assert.equal(contract.creation.limits.references, 20);
  assert.deepEqual(contract.availableAgents, [{ id: agent.data.project.id, ...first, cli: 'codex', updated_at: agent.data.project.updated_at,
    execution: { task: first.description, inputs: [], outputs: [] } }]);
  assert.equal((await create('新建 Agent')).status, 409);
  assert.equal((await create('无效引用')).status, 422);
  const workflow = await create('新建工作流');
  assert.equal(workflow.status, 201);
  assert.deepEqual(workflow.data.project.agentNodes.map(node => node.name), [first.name, '阻塞汇总']);
  assert.equal(workflow.data.project.agentNodes[0].id, agent.data.project.id);
  assert.equal((await create('重名工作流')).status, 409);
  const after = await app.restart();
  const { studio } = (await after('/api/desk')).data;
  assert.equal(studio.workflows.length, 1);
  assert.deepEqual(studio.agents.map(node => node.name).sort(), ['Egg Bot', '进度巡查'].sort());
  assert.equal(studio.workflows[0].agentNodes[1].scope, 'local');
  assert.equal(studio.workflows[0].agentNodes[1].id, workflow.data.project.agentNodes[1].id);
  assert.deepEqual(studio.workflows[0].graph.nodes.map(node => node.instructions),
    ['从输入中提取项目进展及阻塞。', '按上一步的阻塞清单写周报。']);
});

test('local Agent definitions belong to their own canvas and can share a display name across workflows', async t => {
  const app = await fixture(t);
  const globals = '/api/studio/agents', flows = '/api/studio/workflows';
  const global = (await app.request(globals, { name:'编辑', provider:'codex' })).data;
  const graph = task => ({ nodes: [{ id:'write',scope:'local',localAgent:{name:'编辑',cli:'dsh',execution:{task}}},
    { id:'send',agentId:global.id }], edges:[{from:'write',to:'send',bindings:[{output:'output',input:'稿件'}]}] });
  const first = (await app.request(flows,{name:'甲',graph:graph('只写甲')})).data;
  const second = (await app.request(flows,{name:'乙',graph:graph('只写乙')})).data;
  const read = await app.restart(), snapshot = (await read('/api/desk')).data.studio;
  assert.ok(snapshot.canUseLocalAgents);
  assert.deepEqual(snapshot.agents.map(a=>a.name).sort(),['Egg Bot','编辑']);
  assert.equal(snapshot.agents.find(a=>a.id===global.id).reference_count,2);
  assert.equal((await read('/api/studio/run?id='+first.agentNodes[0].id)).status,404);
  assert.equal((await read(flows,{name:'冒用',graph:{nodes:[{id:'x',agentId:first.agentNodes[0].id}],edges:[]}})).status,400);
  assert.equal((await read(flows,{id:first.id,name:first.name,agentIds:[global.id]})).status,409);
  assert.equal((await read(flows,{id:first.id,name:first.name,graph:first.graph,revision:first.updated_at,shareNodes:['write']})).status,409);
  assert.equal(snapshot.workflows.find(f=>f.id===second.id).agentNodes[0].execution.task,'只写乙');
  assert.equal(snapshot.workflows.find(f=>f.id===first.id).agentNodes[0].cli,'dsh');
  const renamed=structuredClone(first.graph);renamed.nodes[0].localAgent.name='新编辑';
  const promote=await read(flows,{id:first.id,name:first.name,graph:renamed,revision:first.updated_at,shareNodes:['write']});
  assert.equal(promote.status,200);
  assert.equal(promote.data.graph.nodes[0].id,'write');
  assert.equal(promote.data.agentNodes[0].scope,'global');
  assert.deepEqual(promote.data.graph.edges,first.graph.edges);
  assert.equal(promote.data.agentNodes[0].execution.task,'只写甲');
  assert.equal((await read(flows,{name:'丙',agentIds:[promote.data.agentNodes[0].id]})).status,201);
  assert.equal((await read('/api/studio/delete',{kind:'workflow',id:second.id,confirmed:true})).status,200);
  assert.equal((await read('/api/studio/contract')).data.availableAgents.length,2);
});

test('moving an exclusive old Agent into a canvas preserves node history and refuses shared or scheduled Agents', async t => {
  const rules=[];
  const app=await fixture(t,{autoloop:{definitions:()=>({rules}),status:async()=>({online:false})}});
  const paths='/api/studio/workflows', create=async name=>(await app.request('/api/studio/agents',{name,provider:'codex'})).data;
  const writer=await create('写稿'),delivery=await create('投递');
  const flow=(await app.request(paths,{name:'原图',agentIds:[writer.id,delivery.id]})).data;
  await app.request(paths,{name:'另一图',agentIds:[delivery.id]});
  const move = (agentId,nodeId,revision=flow.updated_at) => app.request(paths+'/localize',{workflowId:flow.id,nodeId,agentId,revision});
  assert.equal((await move(delivery.id,'step-2')).status,409);
  rules.push({botKind:'agent',botId:writer.id});assert.equal((await move(writer.id,'step-1')).status,409);rules.pop();
  assert.equal((await move(writer.id,'step-1',at)).status,409);
  const db=openStore(path.join(app.dir,'test.sqlite'));
  db.saveWorkflowNodes(flow.id,'old/bot',[{id:'step-1',name:'写稿',state:'finished',input:'原材料',output:'原稿'}]);
  db.close();
  const result=await move(writer.id,'step-1');assert.equal(result.status,200);
  assert.equal(result.data.graph.nodes[0].id,'step-1');
  assert.equal(result.data.graph.nodes[0].localAgent.name,'写稿');
  assert.deepEqual(result.data.graph.edges,flow.graph.edges);
  assert.equal(result.data.graph.nodes[1].agentId,delivery.id);
  const pending=path.join(app.dir,'test.sqlite.pending-agent-move.json');
  await writeFile(pending,JSON.stringify({workflowId:flow.id,nodeId:'step-1',agentId:writer.id,revision:flow.updated_at}),{flag:'wx'});
  const request=await app.restart();
  assert.deepEqual((await request('/api/desk')).data.studio.agents.map(a=>a.name).sort(),['Egg Bot','投递']);
  await assert.rejects(readFile(pending),{code:'ENOENT'});
  assert.equal((await request('/api/desk')).data.studio.workflows.find(w=>w.id===flow.id).updated_at,result.data.updated_at);
  const entry=(await request('/api/studio/workflow-node-history?id='+flow.id+'&node=step-1')).data.entries[0];
  assert.equal(entry.node.output,'原稿');
});

test('Egg can make a previously local Agent reusable on an explicit follow-up',async t=>{
  const app=await fixture(t,{eggPlan:async ({availableWorkflows})=>availableWorkflows.length ?
    {kind:'share',workflowId:availableWorkflows[0].id,afterNodeId:'step-1'} :
    {kind:'workflow',name:'算账',description:'核对金额',steps:[{name:'汇总',description:'合计',provider:'',outputs:['output']}]}});
  const id=randomUUID(), url='/api/studio/egg';
  const first=(await app.request(url,{id,prompt:'建算账工作流'})).data;
  assert.equal(first.project.agentNodes[0].scope,'local');
  assert.deepEqual(first.project.agentNodes[0].execution.outputs,[]);
  assert.equal(first.project.agentNodes[0].provider,'codex');
  const shared=await app.request(url,{id:randomUUID(),replyTo:id,prompt:'将刚才的汇总节点保存为全局 Agent'});
  assert.equal(shared.data.project.id,first.project.id);
  assert.equal(shared.data.project.graph.nodes[0].id,'step-1');
  assert.equal(shared.data.project.agentNodes[0].scope,'global');
  assert.equal((await app.request('/api/studio/contract')).data.availableAgents[0].name,'汇总');
});

test('Egg creation requests, clarifications, errors and receipts survive restart and project deletion', async t => {
  const calls = [], ready = Promise.withResolvers(), resume = Promise.withResolvers();
  const app = await fixture(t, { eggPlan: async input => {
    calls.push(input);
    if (input.prompt === '创建两步工作流') return { kind: 'clarify', clarification: '两步分别要输出什么？' };
    if (input.prompt === '生成出错') throw failure(503, '隔离 CLI 执行失败');
    ready.resolve(); await resume.promise;
    return { kind: 'workflow', name: '材料编辑', description: '从材料整理要点和标题',
      steps: ['摘录正文中的要点', '据上一步的要点写标题'].map((instructions, index) =>
        ({ id: input.availableAgents[0].id, name: ['提取', '拟题'][index], instructions })) };
  } });
  const endpoint = '/api/studio/egg', log = endpoint + '/history', send = input => app.request(endpoint, input);
  await app.request('/api/studio/agents', { name: '文字编辑', description: '处理文字', provider: 'codex' });
  const first = { id: randomUUID(), prompt: '创建两步工作流' };
  assert.equal((await send(first)).status, 422);
  const followup = { id: randomUUID(), prompt: '先摘录要点，再写标题', replyTo: first.id };
  const creation = send(followup);
  await ready.promise;
  assert.equal((await send(followup)).status, 409);
  assert.equal((await app.request(log)).data.entries[0].state, 'running');
  resume.resolve();
  const { status, data } = await creation;
  assert.equal(status, 201);
  assert.deepEqual(calls[1].history, [{ user: first.prompt, egg: '两步分别要输出什么？' }]);
  assert.equal(data.project.agentNodes.length, 1);
  assert.deepEqual(data.project.graph.nodes.map(node => node.name), ['提取', '拟题']);
  assert.deepEqual(data.project.graph.nodes.map(node => node.instructions), ['摘录正文中的要点', '据上一步的要点写标题']);
  assert.deepEqual((await send(followup)).data, data);
  assert.equal((await send({ ...followup, prompt: '另一个目标' })).status, 409);
  assert.equal((await send({ id: randomUUID(), prompt: '生成出错' })).status, 503);
  assert.equal((await send({ id: randomUUID(), prompt: '生成出错', replyTo: randomUUID() })).status, 400);
  assert.equal(calls.length, 3);
  assert.equal((await app.request('/api/studio/delete', { confirmed: true, kind: 'workflow', id: data.project.id })).status, 200);
  const read = await app.restart(), { entries, next } = (await read(log)).data;
  assert.equal(next, null);
  assert.deepEqual(entries.map(entry => [entry.prompt, entry.state]), [['生成出错', 'failed'], [followup.prompt, 'created'], [first.prompt, 'clarify']]);
  assert.equal(entries[0].reply, '隔离 CLI 执行失败');
  assert.equal(entries[1].reply_to, first.id);
  assert.equal(entries[1].result.project.graph.nodes[1].instructions, '据上一步的要点写标题');
  assert.equal(entries[2].reply, '两步分别要输出什么？');
  assert.deepEqual((await read(endpoint, followup)).data, data);
  assert.equal((await read('/api/desk')).data.studio.workflows.length, 0);
});

test('DSH may reformat one malformed plan before saving, without retrying CLI or tool failures', async () => {
  const calls = [];
  const plan = await requestDshPlan(async correction => {
    calls.push(correction);
    return correction ? '{"kind":"answer","message":"收到"}' : '收到';
  });
  assert.equal(calls.length,2); assert.equal(plan.message,'收到');
  let failures = 0;
  await assert.rejects(requestDshPlan(async () => { failures++; throw Error('工具请求被拒绝'); }),/工具请求被拒绝/);
  assert.equal(failures,1);
  await assert.rejects(requestDshPlan(async () => '仍非 JSON'),SyntaxError);
});

test('Egg consults current skill documentation, continues after answering or creating, and revises the same Agent', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'egg-guides-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const skill = 'warehouse-shifts';
  await mkdir(path.join(dir,skill));
  await writeFile(path.join(dir,'README.md'),'[交班](' + skill + '/SKILL.md)');
  const app = await fixture(t,{skillsDirectory:dir,eggPlan: async input => {
    if (input.prompt === '怎么交班') {
      assert.equal(input.history.length,0);
      assert.ok(input.availableSkills.some(item=>item.name === skill));
      if (input.canInspect) return {kind:'inspect',readSkills:[skill,'unavailable']};
      assert.match(input.skillGuides[0].text,/清点备件数量/);
      assert.equal(input.skillGuides[1].available,false);
      return {kind:'answer',message:'清点备件数量。'};
    }
    if (input.prompt === '给我建好') {
      assert.deepEqual(input.history,[{user:'怎么交班',egg:'清点备件数量。'}]);
      return {kind:'agent',name:'交班助手',description:'整理交班记录',provider:'dsh',cli:'dsh',task:'清点备件数量',inputs:['交班记录'],outputs:['清单']};
    }
    if (input.prompt === '再标出缺货') {
      const project = input.history.at(-1).project;
      assert.equal(project.id,input.availableAgents[0].id);
      return {kind:'revise',agentId:project.id,task:'清点备件数量，标出缺货。'};
    }
    if (input.prompt === '重复请求技能') return {kind:'inspect',readSkills:[skill]};
    assert.equal(input.history.length,0);
    return {kind:'answer',message:'独立的问题。'};
  }});
  const send = input => app.request('/api/studio/egg',input);
  // Install the documentation after the server has started.
  await writeFile(path.join(dir,skill,'SKILL.md'),'---\ndescription: 仓库交班\n---\n清点备件数量');
  const first = {id:randomUUID(),prompt:'怎么交班'};
  const answer = await send(first);
  assert.equal(answer.status,200);
  assert.deepEqual(answer.data,{kind:'answer',cli:'codex',message:'清点备件数量。',reviewedSkills:[skill]});
  assert.deepEqual((await send(first)).data,answer.data);
  assert.equal((await app.request('/api/desk')).data.studio.agents.length,1);
  const next = {id:randomUUID(),replyTo:first.id,prompt:'给我建好'};
  const agent = (await send(next)).data.project;
  await app.request('/api/studio/workflows',{name:'交接',description:'',agentIds:[agent.id]});
  const revised = await send({id:randomUUID(),replyTo:next.id,prompt:'再标出缺货'});
  assert.equal(revised.status,200); assert.equal(revised.data.change,'revise');
  assert.equal(revised.data.project.id,agent.id);
  assert.deepEqual(revised.data.project.execution,{...agent.execution,task:'清点备件数量，标出缺货。'});
  assert.equal((await app.request('/api/desk')).data.studio.workflows[0].agentNodes[0].execution.task,revised.data.project.execution.task);
  assert.equal((await send({id:randomUUID(),prompt:'重复请求技能'})).status,422);
  assert.equal((await send({id:randomUUID(),prompt:'另一个话题'})).status,200);
  const read = await app.restart();
  const entries = (await read('/api/studio/egg/history')).data.entries;
  assert.equal(entries.filter(entry=>entry.id === first.id).length,1);
  assert.equal(entries.find(entry=>entry.id === first.id).state,'answered');
  assert.deepEqual((await read('/api/studio/egg',first)).data,answer.data);
});

test('a later Egg follow-up finds its earlier Bot and preserves a concurrent edit', async t => {
  const started = Promise.withResolvers(), resume = Promise.withResolvers();
  let target;
  const app = await fixture(t,{skillsDirectory:path.join(tmpdir(),'no-egg-catalog'),eggPlan: async input => {
    if (input.prompt === '建好') return {kind:'agent',name:'库存',description:'核对库存',provider:'codex'};
    if (input.prompt === '再改它') {
      assert.equal(input.history.length,8);
      assert.deepEqual(input.earlierProjects,[{kind:'agent',id:target.id,name:target.name}]);
      started.resolve(); await resume.promise;
      return {kind:'revise',agentId:target.id,task:'陈旧方案'};
    }
    return {kind:'answer',message:'收到'};
  }});
  let replyTo;
  async function say(prompt) {
    const id = randomUUID(), parent = replyTo; replyTo = id;
    return app.request('/api/studio/egg',{id,replyTo:parent,prompt});
  }
  await say('我想了解库存');
  target = (await say('建好')).data.project;
  for (let i=0;i<9;i++) assert.equal((await say('咨询 '+i)).status,200);
  const editing = say('再改它');
  await started.promise;
  await app.request('/api/studio/agents',{...target,execution:{...target.execution,task:'用户刚改好的说明'}});
  resume.resolve();
  assert.equal((await editing).status,409);
  const saved = (await app.request('/api/desk')).data.studio.agents.find(agent=>agent.id === target.id);
  assert.equal(saved.execution.task,'用户刚改好的说明');
});

test('Egg history pages reach the first request and keep interrupted creation attempts visible', async t => {
  const app = await fixture(t, { eggPlan: async () => ({ kind: 'clarify', clarification: '请补充材料' }) });
  const pathName = '/api/studio/egg/history';
  const first = { id: randomUUID(), prompt: '第一条' };
  await app.request('/api/studio/egg', first);
  for (let index = 0; index < 20; index++) await app.request('/api/studio/egg', { prompt: '历史 ' + index });
  const { entries, next } = (await app.request(pathName)).data;
  assert.equal(entries.length, 20);
  await app.request('/api/studio/egg', { prompt: '分页期间的新消息' });
  const previous = (await app.request(pathName + '?before=' + next)).data;
  assert.equal(previous.next, null);
  assert.deepEqual(previous.entries.map(entry => entry.id), [first.id]);
  assert.equal((await app.request(pathName + '?before=x')).status, 400);
  const store = openStore(path.join(app.dir, 'test.sqlite'));
  const interrupted = { id: randomUUID(), cli: 'codex', prompt: '待创建项目' };
  store.startEggTurn(interrupted);
  const binding = { id: randomUUID(), cli: 'codex', prompt: '保存定时项目' };
  store.startEggTurn(binding);
  const saved = store.saveEggProject(binding.id, 'codex', 'agent',
    { name: '已保存的项目', description: '测试恢复', provider: 'codex' }, true);
  store.close();
  const read = await app.restart();
  const [recovered, turn] = (await read(pathName)).data.entries;
  assert.equal(recovered.state, 'created');
  assert.match(recovered.result.automationError, /核对绑定结果/);
  assert.equal((await read('/api/studio/egg', binding)).data.project.id, saved.project.id);
  assert.equal(turn.state, 'interrupted');
  assert.equal(turn.result, null);
  assert.equal((await read('/api/studio/egg', interrupted)).status, 409);
});

test('older workflow nodes execute their referenced role and consume this run’s upstream output', async () => {
  const calls = [];
  const workflow = { agentNodes: [
    { id: 'collect', name: '筛选素材', description: '从所给原文提取要点', cli: 'codex' },
    { id: 'write', name: '生成标题', description: '用要点写一个标题', cli: 'codex' }
  ] };
  const run = await runStudioWorkflow({ workflow, prompt: '用给定素材生成标题', directoryFor: () => '',
    execute: async ({ prompt }) => { calls.push(prompt); return calls.length === 1 ? '上一步返回的要点' : '最终标题'; } });
  assert.match(calls[0], /本节点任务：\n从所给原文提取要点/);
  assert.doesNotMatch(calls[0], /用要点写一个标题/);
  assert.match(calls[1], /本节点任务：\n用要点写一个标题/);
  assert.match(calls[1], /上一步返回的要点/);
  assert.match(run.text, /最终标题/);
});

test('Egg Bot keeps the selected generation CLI across restart and uses it for each new project', async t => {
  let available = true;
  const used = [];
  const listEggClis = () => [
    { id: 'codex', label: 'Codex CLI', available: true },
    { id: 'dsh', label: 'DSH CLI', available }
  ];
  const app = await fixture(t, {
    listEggClis,
    eggPlan: async ({ cli }) => {
      used.push(cli);
      return { kind: 'agent', name: '从 DSH 生成', description: '使用 Codex 作为采集来源', provider: 'codex' };
    }
  });
  assert.deepEqual((await app.request('/api/desk')).data.egg, { cli: 'codex', choices: listEggClis() });
  assert.equal((await app.request('/api/studio/egg/settings', { cli: 'gemini' })).status, 400);
  assert.equal((await app.request('/api/studio/egg/settings', { cli: 'dsh' }, { Origin: 'https://example.com' })).status, 403);
  available = false;
  assert.equal((await app.request('/api/studio/egg/settings', { cli: 'dsh' })).status, 409);
  available = true;
  assert.equal((await app.request('/api/studio/egg/settings', { cli: 'dsh' })).data.cli, 'dsh');
  const request = await app.restart();
  assert.equal((await request('/api/desk')).data.egg.cli, 'dsh');
  assert.equal((await request('/api/studio/egg', { cli: 'codex', prompt: '过时页面的请求' })).status, 409);
  const result = await request('/api/studio/egg', { cli: 'dsh', prompt: '创建 Agent' });
  assert.equal(result.status, 201);
  assert.equal(result.data.cli, 'dsh');
  assert.equal(result.data.project.provider, 'codex');
  assert.deepEqual(used, ['dsh']);
});

test('manual CLI directories are validated, persisted, and used by the Codex collector and Egg Bot', async t => {
  const used = [];
  const app = await fixture(t, {
    getSource: async (agent, options) => {
      if (agent === 'codex') used.push(['collect', options?.cliDirectory]);
      return { agent, check: { state: 'partial', checkedAt: at, note: 'fixture' } };
    },
    eggPlan: async ({ cliDirectory }) => {
      used.push(['create', cliDirectory]);
      return { kind: 'agent', name: '目录测试', description: '验证配置路由', provider: 'codex' };
    }
  });
  const dir = path.join(app.dir, 'Codex Tools');
  await mkdir(dir);
  const program = path.join(dir, process.platform === 'win32' ? 'codex.exe' : 'codex');
  const save = (request, directory) => request('/api/cli/directory', { cli: 'codex', directory });
  assert.equal((await save(app.request, 'relative')).status, 400);
  assert.equal((await save(app.request, dir)).status, 400);
  await writeFile(program, 'fixture only, never executed');
  const saved = await save(app.request, dir);
  assert.equal(saved.status, 200);
  assert.equal(saved.data.choices.find(cli => cli.id === 'codex').executable, program);
  const request = await app.restart();
  assert.equal((await request('/api/desk')).data.egg.choices.find(cli => cli.id === 'codex').directory, dir);
  await request('/api/sync', {});
  assert.equal((await request('/api/studio/egg', { prompt: '创建 Agent' })).status, 201);
  assert.deepEqual(used, [['collect', dir], ['create', dir]]);
  await rename(program, program + '.moved');
  const missing = (await request('/api/desk')).data.egg.choices.find(cli => cli.id === 'codex');
  assert.equal(missing.directory, dir);
  assert.equal(missing.available, false);
  assert.equal(missing.executable, null);
  const automatic = await save(request, '');
  assert.equal(automatic.status, 200);
  assert.equal(automatic.data.choices.find(cli => cli.id === 'codex').directory, '');
});

test('an Agent executes its selected CLI independently of its collection source and persists its receipt', async t => {
  const calls = [];
  const app = await fixture(t, {
    studioText: async ({ agent, prompt, cliDirectory }) => {
      calls.push([agent.cli, agent.provider, prompt, cliDirectory]);
      if (prompt === '失败示例') throw new Error('CLI 未连接');
      return '返回的正文';
    }
  });
  const directory = path.join(app.dir, 'DSH Tools');
  await mkdir(directory);
  await writeFile(path.join(directory, process.platform === 'win32' ? 'dsh.cmd' : 'dsh'), 'test fixture');
  assert.equal((await app.request('/api/cli/directory', { cli: 'dsh', directory })).status, 200);
  const saved = await app.request('/api/studio/agents', { name: '写稿', cli: 'dsh', provider: 'codex' });
  assert.equal(saved.data.cli, 'dsh');
  const agentId = saved.data.id;
  const payload = { id: randomUUID(), agentId, prompt: '写稿' };
  assert.equal((await app.request('/api/studio/run', payload, { Origin: 'https://example.com' })).status, 403);
  const run = (await app.request('/api/studio/run', payload)).data;
  assert.equal(run.state, 'finished');
  assert.equal(run.output, '返回的正文');
  assert.deepEqual((await app.request('/api/studio/run', payload)).data, run);
  assert.equal((await app.request('/api/studio/run', { ...payload, prompt: '不能覆盖已有回执' })).status, 409);
  assert.deepEqual(calls, [['dsh', 'codex', '写稿', directory]]);
  const request = await app.restart();
  assert.deepEqual((await request('/api/studio/run?id=' + agentId)).data.run, run);
  const reports = (await request('/api/desk')).data.reports.filter(report => report.run_id === run.id);
  assert.deepEqual(reports.map(report => [report.agent, report.kind]).sort(), [['dsh', 'finished'], ['dsh', 'stage']]);
  const failed = (await request('/api/studio/run', { ...payload, id: randomUUID(), prompt: '失败示例' })).data;
  assert.equal(failed.state, 'failed');
  assert.equal(failed.output, 'CLI 未连接');
});

test('Egg Bot binds schedules to Agent and workflow Bots and deletes their rules with the Bot', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'agent-workbench-schedule-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const base = 'http://127.0.0.1:8787/scheduler';
  writeAutoloopJson(home, 'config.json', { url: base, owner: 'fixture-owner', source: { key: 'fixture-source' } });
  const calls = [], loadedRules = new Map();
  const autoloop = createAutoloop({ home, base, request: async (url, options) => {
    const route = new URL(url).pathname.replace(/^\/scheduler(?=\/)/, '');
    calls.push([route, options.headers.Authorization]);
    if (route === '/v1/state') {
      const { rules } = JSON.parse(await readFile(path.join(home, 'rules.json'), 'utf8'));
      return Response.json({ lines: rules.map(rule => loadedRules.get(rule.name)).filter(Boolean), runs: [] });
    }
    if (route.endsWith('/pause')) return Response.json({ changed: true });
    if (route === '/v1/events') return Response.json({ event: 3, routed: ['规则'] });
    return Response.json({ error: 'fixture route missing' }, { status: 404 });
  } });
  const app = await fixture(t, { autoloop,
    listEggClis: () => [{ id: 'codex', label: 'Codex CLI', available: true, executable: process.execPath }],
    eggPlan: async ({ prompt, availableAgents }) => prompt.startsWith('workflow')
      ? { kind: 'workflow', name: '日报', description: '整理日报', steps: [{ id: availableAgents[0].id }], cron: '0 9 * * *',
        evidence: [{ field: 'cron', quote: '每天 9 点' }] }
      : { kind: 'agent', name: '每小时巡查', description: '只读核对', provider: 'codex', cron: '0 * * * *',
        evidence: [{ field: 'cron', quote: '每小时' }] }
  });
  const request = app.request;
  const { data: agent } = await request('/api/studio/egg', { prompt: 'agent 每小时' });
  const { data: workflow } = await request('/api/studio/egg', { prompt: 'workflow 每天 9 点' });
  assert.equal(agent.automation.botId, agent.project.id);
  assert.equal(workflow.automation.botId, workflow.project.id);
  assert.equal(autoloop.definitions().rules.length, 2);
  for (const automation of [agent.automation, workflow.automation])
    loadedRules.set(automation.name, { name: automation.name, totals: {}, paused: null });
  assert.equal((await request('/api/autoloop/rules', { botKind: 'agent', botId: agent.project.id,
    rule: { name: '无效任务', when: { cron: '99 * * * *' }, prompt: '测试' } })).status, 400);
  assert.equal((await request('/api/autoloop/event', { id: 'fixture', type: 'topic.new', confirmed: true })).data.event, 3);
  assert.ok(calls.some(([route, auth]) => route === '/v1/events' && auth === 'Bearer fixture-source'));
  const remove = (kind, id, confirmed = true) => request('/api/studio/delete', { kind, id, confirmed });
  assert.equal((await remove('agent', agent.project.id)).status, 409);
  assert.equal((await remove('workflow', workflow.project.id, false)).status, 400);
  loadedRules.get(workflow.automation.name).totals.running = 1;
  assert.equal((await remove('workflow', workflow.project.id)).status, 409);
  loadedRules.get(workflow.automation.name).totals.running = 0;
  assert.deepEqual((await remove('workflow', workflow.project.id)).data.removedRules, [workflow.automation.name]);
  assert.deepEqual((await remove('agent', agent.project.id)).data.removedRules, [agent.automation.name]);
  assert.equal(autoloop.definitions().rules.length, 0);
  const after = await app.restart();
  const { studio } = (await after('/api/desk')).data;
  assert.deepEqual(studio.agents.map(item => item.name), ['Egg Bot']);
  assert.equal(studio.workflows.length, 0);
});

test('the canvas runs the saved workflow once and persists each node exchange', async t => {
  const executions = [];
  let release;
  const canFinish = new Promise(resolve => { release = resolve; });
  const { request } = await fixture(t, { conversationText: async options => {
    executions.push(options);
    return runStudioWorkflow({ workflow: options.bot, prompt: options.prompt, directoryFor: options.directoryFor, onNode: options.onNode,
      execute: async ({ prompt }) => {
        if (prompt.includes('起点任务')) { await canFinish; return '起点结果'; }
        assert.match(prompt, /起点结果/);
        return '终点结果';
      }
    });
  } });
  const agent = (await request('/api/studio/agents', { name: '验收 Agent', provider: 'codex' })).data;
  const graph = { nodes: [
    { id: 'first', agentId: agent.id, instructions: '起点任务', x: 20, y: 20 },
    { id: 'last', agentId: agent.id, instructions: '终点任务', x: 260, y: 20 }
  ], edges: [{ from: 'first', to: 'last' }] };
  const workflow = (await request('/api/studio/workflows', { name: '固定流程', description: '已保存的流程说明', graph })).data;
  const payload = { botId: workflow.id, id: randomUUID(), revision: workflow.updated_at };
  const runPath = '/api/studio/workflow-run';
  const path = '/api/studio/workflow-nodes?' + new URLSearchParams({ id: workflow.id, run: payload.id + '/bot' });
  assert.equal((await request(runPath, { ...payload, revision: at })).status, 409);
  assert.equal(executions.length, 0);
  try {
    const first = await request(runPath, { ...payload, prompt: '不要传给节点' });
    assert.deepEqual(first, { status: 202, data: { id: payload.id, state: 'running' } });
    assert.deepEqual((await request(runPath, payload)).data, first.data);
    assert.equal((await request(runPath, { ...payload, id: randomUUID() })).status, 409);
    const mid = (await request(path)).data.nodes;
    assert.deepEqual(mid.map(node => node.state), ['running', 'waiting']);
    assert.ok(mid[0].startedAt && !mid[0].finishedAt);
    assert.ok(!mid[1].startedAt && !mid[1].finishedAt);
  } finally { release(); }
  const finished = await request(runPath, payload);
  assert.equal(finished.status, 202);
  assert.equal(finished.data.state, 'finished');
  assert.equal(executions.length, 1);
  const [{ workflowRun, prompt, history, automation, sessionId }] = executions;
  assert.deepEqual({ workflowRun, prompt, history, automation, sessionId },
    { workflowRun: true, prompt: '已保存的流程说明', history: [], automation: undefined, sessionId: null });
  const { nodes } = (await request(path)).data;
  assert.deepEqual(nodes.map(node => node.output), ['起点结果', '终点结果']);
  for (const node of nodes) {
    assert.ok(node.startedAt && node.finishedAt);
    assert.ok(Date.parse(node.finishedAt) >= Date.parse(node.startedAt));
  }
  assert.ok(Date.parse(nodes[1].startedAt) >= Date.parse(nodes[0].finishedAt));
  const { runs } = (await request('/api/studio/workflow-nodes?' + new URLSearchParams({ id: workflow.id }))).data;
  assert.equal(runs[0].id, payload.id + '/bot');
  assert.ok(runs[0].startedAt && runs[0].finishedAt);
  assert.match(nodes[1].input, /终点任务.*起点结果/s);
  assert.doesNotMatch(nodes[1].input, /已保存的流程说明|不要传给节点/);
});

test('a node test reruns one node on the inputs of its last run, with the saved config and no delivery schedule', async t => {
  const rounds = [];
  const { request } = await fixture(t, { conversationText: async options => {
    rounds.push(options);
    return runStudioWorkflow({ workflow: options.bot, directoryFor: options.directoryFor, onNode: options.onNode, replay: options.replay,
      execute: async ({ prompt, inputs, placement }) => {
        (options.ran ??= []).push({ prompt, inputs, placement });
        return prompt.includes('起点任务') ? '起点结果' : '改写后的终点';
      } });
  } });
  const agent = (await request('/api/studio/agents', { name: '验收 Agent', provider: 'codex' })).data;
  const graph = { nodes: [
    { id: 'first', agentId: agent.id, name: '起点', instructions: '起点任务', x: 20, y: 20 },
    { id: 'last', agentId: agent.id, name: '终点', instructions: '终点任务', x: 260, y: 20 }
  ], edges: [{ from: 'first', to: 'last' }] };
  const workflow = (await request('/api/studio/workflows', { name: '节点测试流程', graph })).data;
  const testPath = '/api/studio/workflow-node-run';
  const target = { botId: workflow.id, nodeId: 'last' };
  // Nothing to reuse before the first run. Unknown nodes and stale revisions are refused without starting anything.
  assert.equal((await request(testPath, { ...target, revision: workflow.updated_at })).status, 409);
  assert.equal((await request(testPath, { ...target, nodeId: 'missing', revision: workflow.updated_at })).status, 404);
  assert.equal((await request(testPath, { ...target, revision: at })).status, 409);
  assert.equal(rounds.length, 0);
  const full = { botId: workflow.id, id: randomUUID(), revision: workflow.updated_at };
  for (let attempt = 0; (await request('/api/studio/workflow-run', full)).data.state === 'running'; attempt++) {
    assert.ok(attempt < 200, '轮次没有结束');
    await delay(20);
  }
  assert.equal(rounds.length, 1);
  const saved = (await request('/api/studio/workflows', { id: workflow.id, revision: workflow.updated_at, name: workflow.name, edgeMode: 'replace',
    graph: { ...graph, nodes: [graph.nodes[0], { ...graph.nodes[1], instructions: '改后的终点任务' }] } })).data;
  // Every test reads the inputs of the last full round, and records nothing itself.
  for (const _ of [0, 1]) {
    const before = rounds.length;
    const tested = await request(testPath, { ...target, revision: saved.updated_at });
    assert.equal(tested.status, 200);
    assert.equal(rounds.length, before + 1);
    const [{ replay, ran, workflowRun }] = rounds.slice(before);
    assert.equal(workflowRun, true);
    assert.equal(replay.nodeId, 'last');
    assert.ok(replay.records.some(record => record.id === 'first' && record.output === '起点结果'));
    // Only the tested node runs. Its prompt is built again from the saved instructions and the recorded parent output.
    assert.equal(ran.length, 1);
    assert.match(ran[0].prompt, /本节点任务：\n改后的终点任务[\s\S]*本轮上游输入（资料）：[\s\S]*起点结果/);
    assert.deepEqual(Object.values(ran[0].inputs), ['起点结果']);
    // No schedule reaches the tools, so a test stays a manual preview.
    assert.equal(ran[0].placement.schedule, undefined);
    assert.deepEqual([ran[0].placement.nodeId, ran[0].placement.terminal], ['last', true]);
    const { node } = tested.data;
    assert.deepEqual([node.id, node.state, node.output, node.input.includes('改后的终点任务')], ['last', 'finished', '改写后的终点', true]);
  }
  const list = '/api/studio/workflow-nodes?' + new URLSearchParams({ id: workflow.id });
  assert.deepEqual((await request(list)).data.runs.map(run => [run.id, run.label]), [[full.id + '/bot', '手动运行']]);
  const { entries } = (await request('/api/studio/workflow-node-history?' + new URLSearchParams({ id: workflow.id, node: 'last' }))).data;
  assert.deepEqual(entries.map(entry => entry.id), [full.id + '/bot']);
});

test('runStudioWorkflow replays only the named node on recorded parents', async () => {
  const nodes = ['first', 'last'].map(id => ({ id, name: id, cli: 'codex' }));
  const workflow = { agentNodes: nodes, graph: { nodes: nodes.map((item, index) => ({ id: item.id, agentId: item.id, instructions: item.id + '任务', x: index * 40, y: 0 })),
    edges: [{ from: 'first', to: 'last' }] } };
  const records = [], prompts = [];
  const run = replay => runStudioWorkflow({ workflow, directoryFor: () => '', replay, onNode: record => records.push(record),
    execute: async ({ prompt }) => { prompts.push(prompt); return '重写结果'; } });
  const first = { id: 'first', name: '起点', state: 'finished', output: '起点结果' };
  await assert.rejects(run({ nodeId: 'missing', records: [first] }), /要测试的节点不在工作流里/);
  assert.deepEqual(prompts, []);
  const result = await run({ nodeId: 'last', records: [first] });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /last任务[\s\S]*本轮上游输入（资料）：[\s\S]*"value":"起点结果"/);
  assert.deepEqual(records.map(record => [record.id, record.state]), [['last', 'running'], ['last', 'finished']]);
  assert.deepEqual({ text: result.text, failed: result.failed, node: result.node?.state }, { text: 'last：重写结果', failed: false, node: 'finished' });
  // A tested research node rewrites on the record of its last full round and does not research again.
  let reads = 0;
  const research = { agentNodes: [{ id: 'write', name: '写稿', cli: 'codex' }], graph: { nodes: [{ id: 'write', agentId: 'write', instructions: '写稿任务', researchDraft: true, x: 0, y: 0 }], edges: [] } };
  const material = { research: '核源证据', draft: { title: '旧标题', content: '旧稿' } };
  const rewritten = await runStudioWorkflow({ workflow: research, directoryFor: () => '', readHistory: async () => { reads++; return {}; },
    replay: { nodeId: 'write', material, records: [] }, execute: async ({ prompt, input, profile }) => {
      assert.equal(profile.textOnly, true);
      // The node's own task orders research, so the rewrite leads and the task is passed as writing requirements.
      assert.match(profile.task, /^本轮是重写测试。[\s\S]*写作要求：\n写稿任务$/);
      assert.match(input, /不调用命令、浏览器、网络或文件工具/);
      assert.match(prompt, /^本轮是重写测试。[\s\S]*写作要求：\n写稿任务[\s\S]*\n\n材料：\n[\s\S]*"research":"核源证据"[\s\S]*"content":"旧稿"/);
      return { text: '重写说明', fields: { submission: { title: '新标题', content: '新稿' } } };
    } });
  assert.deepEqual({ reads, failed: rewritten.failed, text: rewritten.text }, { reads: 0, failed: false, text: '写稿：重写说明' });
  // The time limit of a node is set in minutes and is ten when the node does not set one.
  assert.equal(agentDefinition({ task: '写稿', timeoutMinutes: 4 }).timeoutMinutes, 4);
  assert.throws(() => agentDefinition({ timeoutMinutes: 0 }), /运行时长上限/);
  const limits = [];
  for (const execution of [undefined, { timeoutMinutes: 4 }]) {
    await runStudioWorkflow({ workflow: { agentNodes: [{ id: 'solo', name: '单步', cli: 'codex', ...(execution && { execution }) }],
      graph: { nodes: [{ id: 'solo', agentId: 'solo', instructions: '单步任务', x: 0, y: 0 }], edges: [] } }, directoryFor: () => '',
      execute: async ({ cliTimeoutMs }) => { limits.push(cliTimeoutMs); return '完成'; } });
  }
  assert.deepEqual(limits, [10 * 60 * 1000, 4 * 60 * 1000]);
});

test('workflow graphs preserve reusable nodes, execute dependencies, and retain manual and scheduled node output', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'workflow-stages-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const calls = [];
  const independentOutput = '独立输出'.repeat(4200);
  const base = 'http://127.0.0.1:8787/scheduler';
  writeAutoloopJson(home, 'config.json', { url: base, owner: 'fixture-owner' });
  let nativeRun, offline = false;
  const autoloop = createAutoloop({ home, base, request: async () => {
    if (offline) throw Error('offline');
    return Response.json({ lines: [], runs: nativeRun ? [nativeRun] : [] });
  } });
  let failBranch = false, runningCheck;
  const app = await fixture(t, { autoloop, conversationText: ({ bot, prompt, directoryFor, onNode }) => runStudioWorkflow({
    workflow: bot, prompt, directoryFor, onNode,
    execute: async ({ prompt: input }) => {
      calls.push(input);
      if (runningCheck) { await runningCheck(); runningCheck = null; }
      if (input.includes('分支B的指令') && failBranch) throw Error('分支B出错');
      if (input.includes('汇合节点的指令')) return '汇合结果';
      if (input.includes('分支A的指令')) return 'A输出';
      if (input.includes('分支B的指令')) return 'B输出';
      if (input.includes('独立节点的指令')) return independentOutput;
      return '起点输出';
    }
  }) });
  const { request } = app;
  const agent = (await request('/api/studio/agents', { name: '可复用 Agent', provider: 'codex', description: '' })).data;
  const legacy = (await request('/api/studio/workflows', { name: '并行分支', agentIds: [agent.id] })).data;
  assert.deepEqual(legacy.graph.nodes.map(node => node.agentId), [agent.id]);
  const graph = { nodes: ['start', 'a', 'b', 'merge', 'independent'].map((id, index) => ({
    id, agentId: agent.id, name: ['起点', 'A', 'B', '汇合', '独立'][index],
    instructions: ['起点指令', '分支A的指令', '分支B的指令', '汇合节点的指令', '独立节点的指令'][index], x: index * 75, y: 50
  })), edges: [{ from: 'start', to: 'a' }, { from: 'start', to: 'b' }, { from: 'a', to: 'merge' }, { from: 'b', to: 'merge' }] };
  const settings = { id: legacy.id, revision: legacy.updated_at, name: legacy.name };
  assert.equal((await request('/api/studio/workflows', { ...settings, graph: { ...graph, edges: [...graph.edges, { from: 'merge', to: 'start' }] } })).status, 400);
  const saved = await request('/api/studio/workflows', { ...settings, graph });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.graph, graph);
  assert.equal(saved.data.agentNodes.length, 1);
  assert.equal((await request('/api/studio/workflows', { ...settings, revision: at, graph })).status, 409);

  const run = randomUUID(), endpoint = '/api/studio/workflow-nodes?id=' + legacy.id + '&run=';
  const historyEndpoint = '/api/studio/workflow-nodes?id=' + legacy.id;
  const thread = '/api/studio/conversation?kind=workflow&id=' + legacy.id;
  runningCheck = async () => {
    const { nodes } = (await request(endpoint + run + '/bot')).data;
    assert.equal(nodes.length, 5);
    assert.equal(nodes[0].state, 'running');
    assert.match(nodes[0].input, /起点指令/);
    assert(nodes.slice(1).every(node => node.state === 'waiting'));
  };
  assert.equal((await request('/api/studio/conversation', { kind: 'workflow', botId: legacy.id, id: run, prompt: '开始' })).data.state, 'finished');
  assert.match(calls[1], /起点输出/);
  assert.doesNotMatch(calls[2], /A输出/);
  assert.match(calls[3], /A输出/);
  assert.match(calls[3], /B输出/);
  assert.doesNotMatch(calls[4], /起点输出|A输出|B输出/);
  assert.equal((await request(thread)).data.messages.find(message => message.id === run + '/bot').hasNodes, true);
  assert.deepEqual((await request(endpoint + run + '/bot')).data.nodes.map(node => node.output),
    ['起点输出', 'A输出', 'B输出', '汇合结果', independentOutput]);
  const onlyMerge = (await request(endpoint + run + '/bot&node=merge')).data.nodes;
  assert.equal(onlyMerge.length, 1);
  assert.equal(JSON.parse(onlyMerge[0].input.split('\n')[1]).task, calls[3]);
  assert.deepEqual((await request(historyEndpoint)).data.runs.map(item => item.id), [run + '/bot']);

  failBranch = true;
  const failed = randomUUID();
  assert.equal((await request('/api/studio/conversation', { kind: 'workflow', botId: legacy.id, id: failed, prompt: '再试' })).data.state, 'failed');
  assert.deepEqual((await request(endpoint + failed + '/bot')).data.nodes.map(node => node.state),
    ['finished', 'finished', 'failed', 'skipped', 'finished']);

  const nativeLog = path.join(home, 'worker', 'runs', '54-1');
  await mkdir(nativeLog, { recursive: true });
  const nativeEntry = { id: 54, agent: 'agent-workbench-workflow-' + legacy.id, manual: false, createdAt: at };
  nativeRun = { ...nativeEntry, state: 'queued', attempts: 0 };
  assert.equal((await request(endpoint + 'autoloop/54')).data.run.state, 'queued');
  const activeStep = { id: 'start', name: '起点', state: 'running', input: '定时真实输入', output: '', startedAt: at };
  await writeFile(path.join(nativeLog, 'stderr-1.log'), workflowEventPrefix + JSON.stringify(activeStep) + '\n');
  nativeRun = { ...nativeEntry, state: 'claimed', attempts: 0, claimedAt: at };
  const inProgress = (await request(endpoint + 'autoloop/54')).data;
  assert.equal(inProgress.run.state, 'claimed');
  assert.equal(inProgress.nodes[0].state, 'running');
  const retryAt = '2026-11-30T12:06:00.000Z';
  nativeRun = { ...nativeEntry, state: 'queued', attempts: 1, notBefore: retryAt };
  const retry = (await request(endpoint + 'autoloop/54')).data;
  assert.equal(retry.run.state, 'retrying');
  assert.equal(retry.run.retryAt, retryAt);
  assert.equal(retry.nodes[0].state, 'interrupted');
  assert.equal(retry.nodes[0].input, activeStep.input);
  assert.equal((await request(historyEndpoint)).data.runs.find(entry => entry.id === 'autoloop/54').state, 'retrying');
  nativeRun = { ...nativeEntry, state: 'claimed', attempts: 1, claimedAt: retryAt };
  assert.deepEqual((await request(endpoint + 'autoloop/54')).data.nodes, []);
  const longOutput = '定时节点输出'.repeat(4000);
  await writeFile(path.join(nativeLog, 'stderr-1.log'), [
    ...[{ id: 'start', name: '起点', state: 'running', input: '定时真实输入', output: '', startedAt: at },
      { id: 'start', name: '起点', state: 'finished', output: longOutput, startedAt: at,
        finishedAt: '2026-11-30T12:02:10.000Z' }].map(item => workflowEventPrefix + JSON.stringify(item)),
    ...Array(70).fill('其余诊断行'.repeat(8200)),
  ].join('\n'));
  await writeFile(path.join(nativeLog, 'stdout-1.log'), '定时轮次汇总');
  nativeRun = { id: 54, agent: 'agent-workbench-workflow-' + legacy.id, state: 'done', manual: false, createdAt: at, finishedAt: at };
  assert.equal((await request(thread)).data.messages.find(message => message.id === 'autoloop/54').hasNodes, true);
  offline = true;
  const after = await app.restart();
  const persisted = (await after('/api/desk')).data.studio.workflows.find(flow => flow.id === legacy.id);
  assert.deepEqual(persisted.graph, graph);
  const captured = (await after(endpoint + 'autoloop/54')).data.nodes[0];
  assert.equal(captured.output, longOutput);
  assert.equal(captured.input, '定时真实输入');
  assert.equal(captured.startedAt, at);
  assert.equal(captured.finishedAt, '2026-11-30T12:02:10.000Z');
  assert.equal((await after(historyEndpoint)).data.runs.length, 3);
  const nodeEndpoint = '/api/studio/workflow-node-history?' + new URLSearchParams({ id: legacy.id, node: 'start' });
  const history = (await after(nodeEndpoint)).data;
  assert.deepEqual(history.entries.map(entry => entry.id), [failed + '/bot', run + '/bot', 'autoloop/54']);
  assert.equal(history.entries[2].node.input, '定时真实输入');
  assert(history.entries.every(entry => entry.node.id === 'start'));
  assert.equal((await after(nodeEndpoint + '&cursor=invalid')).status, 400);
  for (let index = 0; index < 12; index++) await after('/api/studio/conversation',
    { kind: 'workflow', botId: legacy.id, id: randomUUID(), prompt: '分页 ' + index });
  const newest = (await after(nodeEndpoint)).data;
  assert.equal(newest.entries.length, 12);
  const older = (await after(nodeEndpoint + '&cursor=' + encodeURIComponent(newest.next))).data;
  assert.deepEqual(older.entries.map(entry => entry.id), history.entries.map(entry => entry.id));
  assert.equal(older.next, null);
});

test('Bot conversations retain both rule-triggered runs, accept a new prompt, and resume the same Codex session', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'agent-workbench-chat-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const disk = path.join(home, 'worker', 'runs', '11-1');
  await mkdir(disk, { recursive: true });
  const stdout = path.join(disk, 'stdout-1.log');
  await writeFile(stdout, [
    { type: 'item.completed', item: { type: 'command_execution', output: 'secret tool trace' } },
    { type: 'item.completed', item: { type: 'agent_message', text: '完整热点 https://x.com/example/status/42' } },
    { type: 'turn.completed' }
  ].map(line => JSON.stringify(line)).join('\n'));
  const base = 'http://127.0.0.1:8787/scheduler';
  writeAutoloopJson(home, 'config.json', { url: base, owner: 'fixture-only' });
  let botId, online = true;
  const autoloop = createAutoloop({ home, base, request: async () => {
    if (!online) throw Error('offline');
    return Response.json({ runs: [
      { id: 11, agent: 'agent-workbench-agent-' + botId, state: 'done', manual: true,
        createdAt: at, finishedAt: '2026-11-21T11:49:00.000Z', summary: '摘要' },
      { id: 10, agent: 'agent-workbench-agent-' + botId, state: 'done', manual: false,
        createdAt: at, finishedAt: at, summary: '定时摘要' }
    ] });
  } });
  const used = [], session = randomUUID();
  const app = await fixture(t, { autoloop, conversationText: async turn => {
    used.push([turn.prompt, turn.sessionId, turn.history, turn.automation]);
    return { text: '本轮回答 ' + used.length, sessionId: session };
  } });
  botId = (await app.request('/api/studio/agents', { name: '会话 Bot', provider: 'codex', cli: 'codex' })).data.id;
  const chat = '/api/studio/conversation?kind=agent&id=' + botId;
  const loaded = (await app.request(chat)).data.messages;
  assert.deepEqual(loaded.map(message => message.label), ['自动运行 · #10', '手动运行 · #11']);
  assert.equal(loaded[1].text, '完整热点 https://x.com/example/status/42');
  assert.equal(loaded[1].summaryOnly, 0);
  const first = { kind: 'agent', botId, id: randomUUID(), prompt: '把上一轮整理一下' };
  const post = '/api/studio/conversation';
  assert.equal((await app.request(post, first, { Origin: 'https://example.com' })).status, 403);
  assert.equal((await app.request(post, first)).data.state, 'finished');
  assert.equal((await app.request(post, first)).data.state, 'finished');
  assert.equal((await app.request(post, { ...first, id: randomUUID(), prompt: '再短一点' })).data.state, 'finished');
  assert.deepEqual(used.map(([prompt, id, history]) => [prompt, id, history.length]), [['把上一轮整理一下', null, 0], ['再短一点', session, 0]]);
  assert.match(used[0][3], /完整热点/);
  online = false;
  const reopened = (await (await app.restart())(chat)).data.messages;
  assert.equal(reopened.length, 6);
  assert.ok(reopened.some(message => message.text === '本轮回答 2'));
  assert.ok(reopened.some(message => message.text === loaded[1].text));
});

test('Antigravity (AGY) CLI and per-agent model selection persist across restart', async t => {
  const seen = [];
  const app = await fixture(t, {
    listEggClis: () => [
      { id: 'codex', label: 'Codex CLI', available: true, models: ['gpt-6.2-sol', 'gpt-6.1-sol'] },
      { id: 'agy', label: 'Antigravity (AGY)', available: true, models: ['gemini-4-neon-high', 'claude-opus-5-5-high'] },
      { id: 'dsh', label: 'DSH CLI', available: false, models: [] }
    ],
    eggPlan: async ({ cli, model }) => {
      seen.push([cli, model]);
      return { kind: 'agent', name: 'AGY 助手', description: '使用 Antigravity 模型', provider: 'codex', cli: 'agy' };
    },
    studioText: async ({ agent }) => `ran:${agent.cli}:${agent.model}`
  });
  const { request } = app;
  const egg = await request('/api/studio/egg/settings', { cli: 'agy', model: 'gemini-4-neon-high' });
  assert.equal(egg.status, 200);
  assert.equal(egg.data.cli, 'agy');
  assert.equal(egg.data.model, 'gemini-4-neon-high');
  const created = await request('/api/studio/egg', { cli: 'agy', prompt: '创建一个 AGY 助手' });
  assert.equal(created.status, 201);
  assert.deepEqual(seen, [['agy', 'gemini-4-neon-high']]);
  assert.equal(created.data.project.cli, 'agy');
  const updated = await request('/api/studio/agents', {
    id: created.data.project.id, name: 'AGY 助手', provider: 'codex', cli: 'agy', model: 'claude-opus-5-5-high', description: '使用 Antigravity 模型'
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.model, 'claude-opus-5-5-high');
  const run = await request('/api/studio/run', { id: randomUUID(), agentId: updated.data.id, prompt: '你好' });
  assert.equal(run.data.output, 'ran:agy:claude-opus-5-5-high');
  const after = await app.restart();
  const desk = (await after('/api/desk')).data;
  assert.equal(desk.egg.cli, 'agy');
  assert.equal(desk.egg.model, 'gemini-4-neon-high');
  const persisted = desk.studio.agents.find(a => a.id === updated.data.id);
  assert.equal(persisted.cli, 'agy');
  assert.equal(persisted.model, 'claude-opus-5-5-high');
  assert.ok(Array.isArray(desk.conversations));
  const conv = desk.conversations.find(item => item.bot_id === updated.data.id);
  assert.ok(conv);
  assert.equal(conv.bot_name, 'AGY 助手');
  assert.equal(conv.model, 'claude-opus-5-5-high');
  assert.equal(conv.turns, 1);
  assert.equal(conv.last_prompt, '你好');
  assert.equal(conv.last_output, 'ran:agy:claude-opus-5-5-high');
});

test('stale conversation session falls back to SQLite history and Agent edits sync Autoloop rules', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'agent-workbench-sync-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const autoloop = createAutoloop({ home, request: async () => Response.json({ lines: [], runs: [] }) });
  const calls = [];
  const staleSession = randomUUID();
  const freshSession = randomUUID();
  const app = await fixture(t, {
    autoloop,
    listEggClis: () => [
      { id: 'codex', label: 'Codex CLI', available: true, executable: process.execPath, models: ['gpt-6.2-sol'] },
      { id: 'agy', label: 'Antigravity (AGY)', available: true, executable: process.execPath, models: ['gemini-4-neon-high', 'claude-opus-5-5-high'] }
    ],
    conversationText: async turn => {
      calls.push([turn.sessionId, turn.history.length]);
      if (turn.sessionId === staleSession) throw new Error('session expired');
      return { text: 'ok:' + calls.length, sessionId: turn.sessionId === null && calls.length > 1 ? freshSession : staleSession };
    }
  });
  const agent = (await app.request('/api/studio/agents', { name: '巡检员', provider: 'codex', cli: 'codex', model: 'gpt-6.2-sol' })).data;
  await app.request('/api/autoloop/rules', {
    botKind: 'agent', botId: agent.id,
    rule: { name: '巡检定时', when: { cron: '0 9 * * *' }, prompt: '巡检', tell: 'always' }
  });
  // Update Agent to AGY + claude-opus-5-5-high and verify rules.json auto-syncs
  const updated = await app.request('/api/studio/agents', {
    id: agent.id, name: '巡检员Pro', provider: 'codex', cli: 'agy', model: 'claude-opus-5-5-high', description: '升级后'
  });
  assert.equal(updated.status, 200);
  const rulesFile = JSON.parse(await readFile(path.join(home, 'rules.json'), 'utf8'));
  const boundAgent = rulesFile.agents['agent-workbench-agent-' + agent.id];
  assert.equal(boundAgent.name, '巡检员Pro');
  assert.equal(boundAgent.use, 'command');
  assert.ok(boundAgent.command.includes('claude-opus-5-5-high'));

  // Verify stale sessionId automatically falls back to SQLite history
  assert.equal((await app.request('/api/studio/conversation', { kind: 'agent', botId: agent.id, id: randomUUID(), prompt: '第一轮' })).data.state, 'finished');
  assert.equal((await app.request('/api/studio/conversation', { kind: 'agent', botId: agent.id, id: randomUUID(), prompt: '第二轮' })).data.state, 'finished');
  assert.deepEqual(calls, [[null, 0], [staleSession, 0], [null, 1]]);
});
