import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { application } from '../server.mjs';
import { createAutoloop, writeAutoloopJson, readAutoloopJson, studioTarget } from '../src/autoloop.mjs';

async function start(t, rules = []) {
  const dir = mkdtempSync(path.join(tmpdir(), 'desk-delete-'));
  let removed = 0;
  const autoloop = { definitions: () => ({ rules }), status: async () => ({ online: false }), removeBotRules: async () => { removed++; return []; } };
  const app = await application({ port: 0, workspace: dir, dbFile: path.join(dir, 'db.sqlite'), autoloop,
    getSource: async agent => ({ agent, check: { state: 'unavailable', checkedAt: new Date().toISOString(), note: 'x' } }) });
  const base = await app.listen();
  t.after(() => new Promise(resolve => app.server.close(resolve)));
  const call = async (url, data) => {
    const response = await fetch(base + url, data === undefined ? {} : { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    return { status: response.status, data: await response.json() };
  };
  return { dir, call, removed: () => removed };
}
const agent = (call, name) => call('/api/studio/agents', { name, provider: 'codex', description: '测试' }).then(r => r.data);
const flow = (call, name, agentIds) => call('/api/studio/workflows', { name, agentIds }).then(r => r.data);
const cards = async call => (await call('/api/desk')).data.studio;

test('a temporary workflow is deleted only after its name is typed again, with an export first', async t => {
  const { dir, call } = await start(t);
  const worker = await agent(call, '临时节点');
  const temp = await flow(call, '临时删除测试', [worker.id]);
  const keep = await flow(call, '保留的工作流', [worker.id]);
  const preview = await call('/api/studio/delete-preview', { kind: 'workflow', id: temp.id });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.data.blockers, []);
  assert.deepEqual(preview.data.rules, []);
  assert.deepEqual(preview.data.references, ['临时节点']);
  assert.equal((await call('/api/studio/delete-card', { kind: 'workflow', id: temp.id, confirmName: '临时删除测试' })).status, 400, 'confirmed flag is required');
  assert.equal((await call('/api/studio/delete-card', { kind: 'workflow', id: temp.id, confirmed: true, confirmName: '临时删除' })).status, 400);
  assert.ok((await cards(call)).workflows.some(item => item.id === temp.id), 'wrong name deletes nothing');
  const done = await call('/api/studio/delete-card', { kind: 'workflow', id: temp.id, confirmed: true, confirmName: '临时删除测试' });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.ok(existsSync(done.data.backup) && done.data.backup.startsWith(path.join(dir, 'deleted-bots')));
  const exported = JSON.parse(readFileSync(done.data.backup, 'utf8'));
  assert.equal(exported.record.name, '临时删除测试');
  const after = await cards(call);
  assert.deepEqual(after.workflows.map(item => item.id), [keep.id], 'only the temp workflow is gone');
  assert.ok(after.agents.some(item => item.id === worker.id), 'the referenced global Agent stays');
});

test('cards that must not go are refused by the server: Egg Bot and an Agent still referenced by a workflow', async t => {
  const rules = [];
  const { call, removed } = await start(t, rules);
  const worker = await agent(call, '被引用的 Agent');
  await flow(call, '引用它的工作流', [worker.id]);
  rules.push({ name: '每小时', botKind: 'agent', botId: worker.id, when: { cron: '0 * * * *' } });
  const attempt = (kind, id, name) => call('/api/studio/delete-card', { kind, id, confirmed: true, confirmName: name });
  const egg = await attempt('agent', 'system-egg-bot', 'Egg Bot');
  assert.equal(egg.status, 409); assert.match(egg.data.error, /Egg Bot/);
  const used = await attempt('agent', worker.id, '被引用的 Agent');
  assert.equal(used.status, 409); assert.match(used.data.error, /引用它的工作流/);
  assert.equal(removed(), 0, 'bound rules stay when a blocker still applies');
  assert.deepEqual((await call('/api/studio/delete-preview', { kind: 'agent', id: worker.id })).data.rules.map(r => r.name), ['每小时']);
  assert.ok((await cards(call)).agents.some(item => item.id === worker.id));
});

test('an unreferenced, unbound Agent can be deleted by name', async t => {
  const { call } = await start(t);
  const lone = await agent(call, '孤立 Agent');
  const done = await call('/api/studio/delete-card', { kind: 'agent', id: lone.id, confirmed: true, confirmName: '孤立 Agent' });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.ok(!(await cards(call)).agents.some(item => item.id === lone.id));
});

const sha = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const refused = async () => { throw Object.assign(new Error('refused'), { cause: { code: 'ECONNREFUSED' } }); };

test('deleting a temporary Bot also removes only its Autoloop rules, after backing them up', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'desk-delete-rules-'));
  writeAutoloopJson(dir, 'config.json', { url: 'http://127.0.0.1:1', owner: 'fixture-owner' });
  const autoloop = createAutoloop({ home: dir, base: 'http://127.0.0.1:1', request: refused });
  const app = await application({ port: 0, workspace: dir, dbFile: path.join(dir, 'db.sqlite'), autoloop,
    getSource: async agent => ({ agent, check: { state: 'unavailable', checkedAt: new Date().toISOString(), note: 'x' } }) });
  const base = await app.listen();
  t.after(() => new Promise(resolve => app.server.close(resolve)));
  const call = async (url, data) => {
    const response = await fetch(base + url, data === undefined ? {} : { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    return { status: response.status, data: await response.json() };
  };
  const target = (await call('/api/studio/agents', { name: '临时规则 Bot', provider: 'codex', description: '将被删除' })).data;
  const keep = (await call('/api/studio/agents', { name: '保留规则 Bot', provider: 'codex', description: '应留下' })).data;
  await autoloop.saveRule({ kind: 'agent', bot: target, executable: process.execPath, cwd: dir,
    rule: { name: '临时规则', when: { cron: '15 * * * *' }, prompt: '只读核对临时 Bot' } });
  await autoloop.saveRule({ kind: 'agent', bot: keep, executable: process.execPath, cwd: dir,
    rule: { name: '保留规则', when: { cron: '0 9 * * *' }, prompt: '只读核对保留 Bot' } });
  const before = readAutoloopJson(dir, 'rules.json');
  const keepRule = before.rules.find(rule => rule.name === '保留规则');
  const keepAgent = before.agents[studioTarget('agent', keep.id)];
  const keepRuleSha = sha(keepRule), keepAgentSha = sha(keepAgent), fileSha = sha(JSON.stringify(before));
  assert.deepEqual([...new Set(before.rules.map(rule => rule.name))].sort(), ['临时规则', '保留规则'].sort());

  const preview = await call('/api/studio/delete-preview', { kind: 'agent', id: target.id });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.data.blockers, []);
  assert.deepEqual(preview.data.rules.map(rule => rule.name), ['临时规则']);

  const done = await call('/api/studio/delete-card', { kind: 'agent', id: target.id, confirmed: true, confirmName: '临时规则 Bot' });
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.deepEqual(done.data.removedRules, ['临时规则']);
  const exported = JSON.parse(readFileSync(done.data.backup, 'utf8'));
  assert.equal(exported.record.name, '临时规则 Bot');
  assert.equal(exported.impact.rules[0].name, '临时规则');
  assert.equal(exported.impact.rules[0].when.cron, '15 * * * *');

  const after = readAutoloopJson(dir, 'rules.json');
  assert.deepEqual(after.rules.map(rule => rule.name), ['保留规则']);
  assert.equal(sha(after.rules[0]), keepRuleSha, 'the kept rule is byte-for-byte unchanged');
  assert.equal(sha(after.agents[studioTarget('agent', keep.id)]), keepAgentSha, 'the kept agent entry is unchanged');
  assert.ok(!after.rules.some(rule => rule.name === '临时规则'));
  assert.ok(!after.agents[studioTarget('agent', target.id)]);
  assert.notEqual(sha(JSON.stringify(after)), fileSha);
  const names = (await call('/api/desk')).data.studio.agents.map(item => item.name);
  assert.ok(names.includes('保留规则 Bot'));
  assert.ok(!names.includes('临时规则 Bot'));
});
