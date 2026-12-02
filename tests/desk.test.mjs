import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { application } from '../server.mjs';
import { createAutoloop, writeAutoloopJson } from '../src/autoloop.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';
import { workflowEventPrefix } from '../src/workflow-graph.mjs';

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
    const app = await application({ port: 0, workspace: dir, dbFile, getSource, ...config });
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

  await request('/api/studio/agents', { id: egg.id, name: egg.name, provider: 'dsh' });
  const after = await app.restart();
  let { studio } = (await after('/api/desk')).data;
  assert.equal(studio.agents.length, 1);
  assert.equal(studio.agents[0].provider, 'dsh');
  assert.equal(studio.agents[0].pinned_at, first.pinned_at);
  assert.equal(studio.workflows[0].pinned_at, flowPin.pinned_at);
  const clear = (await after('/api/studio/pin', { ...pin, pinned: false })).data;
  assert.equal(clear.pinned_at, null);
  ({ studio } = (await (await app.restart())('/api/desk')).data);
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
        steps: [{ id: prompt === '无效引用' ? 'unknown' : existing.id },
          { name: prompt === '重名工作流' ? '应当回滚' : '阻塞汇总', description: '汇总阻塞', provider: 'dsh' }]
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
  assert.deepEqual(contract.availableAgents, [{ id: agent.data.project.id, name: first.name, provider: 'codex' }]);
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
  assert.deepEqual(studio.agents.map(node => node.name).sort(), ['Egg Bot', '进度巡查', '阻塞汇总'].sort());
  assert.equal(studio.workflows[0].agentNodes[1].id, workflow.data.project.agentNodes[1].id);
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
  assert.equal((await app.request('/api/studio/egg/settings', { cli: 'grok' })).status, 400);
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
  const base = 'http://127.0.0.1:3350';
  writeAutoloopJson(home, 'config.json', { url: base, owner: 'fixture-owner', source: { key: 'fixture-source' } });
  const calls = [], loadedRules = new Map();
  const autoloop = createAutoloop({ home, base, request: async (url, options) => {
    const route = new URL(url).pathname;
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
    eggPlan: async ({ prompt, availableAgents }) => prompt === 'workflow'
      ? { kind: 'workflow', name: '日报', description: '整理日报', steps: [{ id: availableAgents[0].id }], cron: '0 9 * * *' }
      : { kind: 'agent', name: '每小时巡查', description: '只读核对', provider: 'codex', cron: '0 * * * *' }
  });
  const request = app.request;
  const { data: agent } = await request('/api/studio/egg', { prompt: 'agent' });
  const { data: workflow } = await request('/api/studio/egg', { prompt: 'workflow' });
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

test('workflow graphs preserve reusable nodes, execute dependencies, and retain manual and scheduled node output', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'workflow-stages-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const calls = [];
  const base = 'http://127.0.0.1:3350';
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
      if (input.includes('独立节点的指令')) return '独立输出';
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
  const thread = '/api/studio/conversation?kind=workflow&id=' + legacy.id;
  runningCheck = async () => {
    const { nodes } = (await request(endpoint + run + '/bot')).data;
    assert.equal(nodes.length, 5);
    assert.equal(nodes[0].state, 'running');
    assert(nodes.slice(1).every(node => node.state === 'waiting'));
  };
  assert.equal((await request('/api/studio/conversation', { kind: 'workflow', botId: legacy.id, id: run, prompt: '开始' })).data.state, 'finished');
  assert.match(calls[1], /起点输出/);
  assert.doesNotMatch(calls[2], /A输出/);
  assert.match(calls[3], /A输出/);
  assert.match(calls[3], /B输出/);
  assert.doesNotMatch(calls[4], /起点输出|A输出|B输出/);
  assert.equal((await request(thread)).data.messages.find(message => message.id === run + '/bot').hasNodes, true);
  assert.deepEqual((await request(endpoint + run + '/bot')).data.nodes.map(node => node.output), ['起点输出', 'A输出', 'B输出', '汇合结果', '独立输出']);

  failBranch = true;
  const failed = randomUUID();
  assert.equal((await request('/api/studio/conversation', { kind: 'workflow', botId: legacy.id, id: failed, prompt: '再试' })).data.state, 'failed');
  assert.deepEqual((await request(endpoint + failed + '/bot')).data.nodes.map(node => node.state),
    ['finished', 'finished', 'failed', 'skipped', 'finished']);

  const nativeLog = path.join(home, 'worker', 'runs', '54-1');
  await mkdir(nativeLog, { recursive: true });
  await writeFile(path.join(nativeLog, 'stderr-1.log'), [
    { id: 'start', name: '起点', state: 'running', output: '' }, { id: 'start', name: '起点', state: 'finished', output: '定时节点输出' },
  ].map(item => workflowEventPrefix + JSON.stringify(item)).join('\n'));
  await writeFile(path.join(nativeLog, 'stdout-1.log'), '定时轮次汇总');
  nativeRun = { id: 54, agent: 'agent-workbench-workflow-' + legacy.id, state: 'done', manual: false, createdAt: at, finishedAt: at };
  assert.equal((await request(thread)).data.messages.find(message => message.id === 'autoloop/54').hasNodes, true);
  offline = true;
  const after = await app.restart();
  const persisted = (await after('/api/desk')).data.studio.workflows.find(flow => flow.id === legacy.id);
  assert.deepEqual(persisted.graph, graph);
  assert.equal((await after(endpoint + 'autoloop/54')).data.nodes[0].output, '定时节点输出');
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
  const base = 'http://127.0.0.1:3350';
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
