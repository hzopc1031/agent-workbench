import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { application } from '../server.mjs';
import { autoloopHome, autoloopWorker, createAutoloop, emptyRules, writeAutoloopJson } from '../src/autoloop.mjs';

// The live port and database are untouched. The two ephemeral ports use separate authenticated stores.
await mkdir(autoloopHome, { recursive: true });
const home = await mkdtemp(path.join(autoloopHome, 'verification-'));
const probe = path.join(home, 'probe.mjs');
await writeFile(probe, `import {readFileSync} from 'node:fs';
const input=JSON.parse(readFileSync(process.env.AGENT_AUTOLOOP_CONTEXT,'utf8'));
if (input.answers?.length) console.log('AGENT_WORKBENCH_AUTOMATION_ANSWERED');
else console.log('测试等待一次答复\\n\`\`\`agent-autoloop\\n' + JSON.stringify({ask:[{title:'验收是否继续',text:'请选择继续',key:'test-ask',options:['继续','停止']}]}) + '\\n\`\`\`');
`);
const rules = emptyRules();
rules.agents.probe = { name: '验收执行器', worker: autoloopWorker, use: 'command', command: [process.execPath, probe], access: 'read' };
rules.rules.push({ name: '验收事件', to: 'probe', when: { source: 'local', types: ['verification.event'] }, cwd: home });
writeAutoloopJson(home, 'rules.json', rules);
process.env.AGENT_AUTOLOOP_HOME = home;
process.env.AGENT_AUTOLOOP_RULES = path.join(home, 'rules.json');
const { addKey, db } = await import('../vendor/agent-autoloop/host/runtime.ts');
const { serve } = await import('../vendor/agent-autoloop/host/http.ts');
const { hubClient } = await import('../vendor/agent-autoloop/protocol/client.ts');
const { createWorker } = await import('../vendor/agent-autoloop/worker/worker.ts');
const hub = serve(0);
await once(hub, 'listening');
const base = 'http://127.0.0.1:' + hub.address().port;
const workerKey = addKey('worker', autoloopWorker);
writeAutoloopJson(home, 'config.json', { url: base, owner: addKey('owner', 'owner'), source: { key: addKey('source', 'local') } });
const stop = new AbortController();
const worker = createWorker({ hub: hubClient(base, workerKey), name: autoloopWorker, capacity: 3, log: () => {} });
const working = worker.run(stop.signal).catch(error => { if (!stop.signal.aborted) throw error; });
const app = await application({ dbFile: path.join(home, 'workbench.sqlite'), port: 0, autoloop: createAutoloop({ home, base }) });
const desk = await app.listen();

async function request(route, body) {
  const options = body ? { method: 'POST', headers: { Origin: desk, 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
  const response = await fetch(desk + route, options);
  const reply = await response.json();
  assert.ok(response.ok, route + ' ' + JSON.stringify(reply));
  return reply;
}
const action = (target, action, id, more = {}) => request('/api/autoloop/action', { target, action, id, confirmed: true, ...more });
const state = async () => (await request('/api/autoloop')).state;
async function waitFor(label, find, timeout = 110000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const current = await state();
    const result = find(current);
    if (result) return result;
    await delay(600);
  }
  const current = await state();
  throw Error(label + '未达成，轮次：' + JSON.stringify(current.runs.map(({ id, rule, state, error }) => ({ id, rule, state, error }))));
}

try {
  const cron = await request('/api/studio/egg', { prompt: '新建一个 Agent 类型的 Bot，名称为定时验收。CLI 用 Codex。每分钟自动运行一次，任务仅输出 AGENT_WORKBENCH_AUTOMATION_CRON_TEXT。' });
  assert.equal(cron.automation?.when.cron, '* * * * *');
  const second = await request('/api/studio/agents', { name: '复核验收', cli: 'dsh', provider: 'dsh', description: '复述上一步结果里的验收标识。' });
  const flow = await request('/api/studio/workflows', { name: '多步验收', agentIds: [cron.project.id, second.id] });
  // Allow the worker to load the rule before the real clock tick. It recurs an hour later.
  const minute = new Date(Math.ceil((Date.now() + 12000) / 60000) * 60000).getUTCMinutes();
  await request('/api/autoloop/rules', { botKind: 'workflow', botId: flow.id, rule: { name: '验收工作流', when: { cron: minute + ' * * * *' },
    prompt: '按保存的工作流执行两个节点。' } });
  await waitFor('规则加载', snapshot => snapshot.lines.some(line => line.name === '验收工作流'), 12000);
  await action('rule', 'pause', '验收事件');
  const event = { id: 'agent-workbench-verification', type: 'verification.event', confirmed: true };
  const held = await request('/api/autoloop/event', event);
  assert.deepEqual(held.routed, []);
  const resume = await action('rule', 'resume', '验收事件');
  assert.equal(resume.paused.skipped.count, 1);
  await action('rule', 'replay', '验收事件', { since: resume.paused.since });
  assert.equal((await request('/api/autoloop/event', event)).duplicate, true);
  const card = await waitFor('待决定卡片', snapshot => snapshot.cards.find(item => item.title === '验收是否继续'), 20000);
  await action('card', 'answer', card.id, { choice: 0 });
  const answered = await waitFor('答复后续跑', snapshot => snapshot.runs.find(run => run.summary.includes('AGENT_WORKBENCH_AUTOMATION_ANSWERED')), 25000);
  const workflow = await waitFor('真实定时工作流', snapshot => snapshot.runs.find(run =>
    run.rule === '验收工作流' && run.state === 'done' && !run.manual), 240000);
  assert.match(workflow.summary, /AGENT_WORKBENCH_AUTOMATION_CRON_TEXT/);
  // Capture worker logs through the same run-history route the canvas opens.
  await request('/api/studio/workflow-nodes?id=' + flow.id);
  const stages = (await request('/api/studio/workflow-nodes?id=' + flow.id + '&run=autoloop/' + workflow.id)).nodes;
  assert.deepEqual(stages.map(stage => stage.state), ['finished','finished']);
  assert.ok(stages[1].input.includes(stages[0].output));
  const scheduled = await waitFor('真实定时触发', snapshot => snapshot.runs.find(run => run.rule === cron.automation.name && run.state === 'done' && !run.manual));
  assert.match(scheduled.summary, /AGENT_WORKBENCH_AUTOMATION_CRON_TEXT/);
  const facts = await request('/api/autoloop/run?id=' + scheduled.id);
  const history = await request('/api/autoloop/runs?rule=' + encodeURIComponent(cron.automation.name));
  assert.ok(history.runs.some(run => run.id === scheduled.id));
  assert.ok((await request('/api/desk')).reports.some(report => report.run_id === 'autoloop/' + scheduled.id && report.kind === 'finished'));
  const deletion = await request('/api/studio/delete', { kind: 'workflow', id: flow.id, confirmed: true });
  assert.deepEqual(deletion.removedRules, ['验收工作流']);
  await waitFor('删除后原生规则卸载', snapshot => !snapshot.lines.some(line => line.name === '验收工作流'), 12000);
  const evidence = { native: true, scheduledRun: scheduled.id, workflowRun: workflow.id, answeredRun: answered.id,
    history: history.runs.length, auditFacts: facts.facts?.length ?? null, reports: true, deletedBoundRules: deletion.removedRules };
  console.log(JSON.stringify(evidence));
} finally {
  stop.abort();
  hub.close();
  hub.closeAllConnections();
  await new Promise(resolve => app.server.close(resolve));
  await working;
  db.close();
}
