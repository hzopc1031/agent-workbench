import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { application } from '../server.mjs';
import { createAutoloop } from '../src/autoloop.mjs';
import { openStore } from '../src/store.mjs';
import { accountGroups, saveAccountGroups, scopeOf, ownsPlatform, ownsXAccount } from '../maitian/src/account-groups.mjs';
import { choosePlatform, selectedPlatforms } from '../maitian/src/platform-registry.mjs';
import { configuredSummaries } from '../maitian/src/l1-summary.mjs';
import { prepStatus } from '../maitian/src/prep-status.mjs';

const groups = [
  { id: 'ai', name: 'AI类', accounts: { x: ['default'], xhs: ['default'], wechat: ['default'] } },
  { id: 'daily', name: '日常类', accounts: { x: ['x-daily'] } }
];

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-groups-')), dbFile = path.join(dir, 'test.sqlite');
  // 类型清单平时由麦田写进同一个库的 meta 表。
  const db = new DatabaseSync(dbFile);
  db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)');
  db.prepare('INSERT INTO meta VALUES (?,?)').run('maitian:account-groups', JSON.stringify(groups));
  db.close();
  const getSource = async agent => ({ agent, check: { state: 'partial', checkedAt: '2026-12-05T00:00:00.000Z', note: 'fixture' }, projects: [] });
  const app = await application({ port: 0, workspace: dir, dbFile, getSource, autoloop: createAutoloop({ home: dir }) });
  t.after(async () => {
    if (app.server.listening) await new Promise(resolve => app.server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const base = await app.listen();
  return {
    request: async (url, data, group) => {
      const headers = { 'X-Account-Group': group };
      const response = await fetch(base + url, data === undefined ? { headers } : {
        method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data)
      });
      return { status: response.status, data: await response.json() };
    },
    addReport: title => {
      const store = openStore(dbFile);
      store.addReport({ projectId: store.projects()[0].id, agent: 'autoloop', runId: 'autoloop/1', eventId: 'legacy-1', kind: 'finished', title, body: '旧规则的汇报' });
      store.close();
    }
  };
}

test('账户类型没配置时不隔离，常用平台按类型各记一份', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)');
  assert.deepEqual(accountGroups(db), [{ id: 'ai', name: 'AI类' }]);
  saveAccountGroups(db, groups);
  assert.deepEqual(accountGroups(db), groups);
  const scope = scopeOf(groups[1]);
  assert.deepEqual([ownsPlatform(scope, 'x'), ownsPlatform(scope, 'xhs'), ownsXAccount(scope, 'x-daily'), ownsXAccount(scope, 'default')], [true, false, true, false]);
  assert.equal(ownsPlatform(scopeOf(groups[0]), 'wechat'), true);
  assert.equal(ownsPlatform(scopeOf({ id: 'ai', name: 'AI类' }), 'bilibili'), true);
});

test('常用平台和总览汇总是按账户类型各记一份的', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)');
  db.prepare('INSERT INTO meta VALUES (?,?)').run('l1:platform-selection', JSON.stringify(['x', 'xhs']));
  choosePlatform(db, 'x', true, 'daily');
  choosePlatform(db, 'wechat', true);
  assert.deepEqual(selectedPlatforms(db), ['x', 'xhs', 'wechat']);
  assert.deepEqual(selectedPlatforms(db, 'ai'), ['x', 'xhs', 'wechat']);
  assert.deepEqual(selectedPlatforms(db, 'daily'), ['x']);

  db.exec(`CREATE TABLE metrics (day TEXT, episode_id TEXT, platform TEXT, views INTEGER, likes INTEGER, comments INTEGER, favorites INTEGER, shares INTEGER, extra TEXT, collected_at TEXT);
    CREATE TABLE snapshots (episode_id TEXT PRIMARY KEY, taken_at TEXT, project TEXT); CREATE TABLE tasks (episode_id TEXT, platform TEXT, state TEXT)`);
  const names = group => configuredSummaries(db, {}, () => { throw new Error('未配置'); }, '2026-12-05', group).map(row => row.platform);
  assert.deepEqual(names(groups[0]), ['x', 'xhs', 'wechat']);
  assert.deepEqual(names(groups[1]), ['x']);
});

test('发布状态只留所选类型拥有的平台', () => {
  const post = { id: 'p1', editions: { x: {}, xhs: {} }, master: { title: '双平台稿' } }, record = { id: 'r1', platform: 'wechat', title: '公众号稿' };
  const rows = allowed => prepStatus({ posts: [post, { id: 'p2', editions: { wechat: {} } }], records: [record], allowed }).rows.map(row => row.id + ':' + row.items.map(item => item.platform).join('+'));
  assert.deepEqual(rows(undefined), ['p1:x+xhs', 'p2:wechat', 'r1:wechat']);
  assert.deepEqual(rows(new Set(['x'])), ['p1:x']);
});

test('工作室按账户类型隔离工作流和 Agent，新建的归当前类型', async t => {
  const { request, addReport } = await fixture(t);
  const created = await request('/api/studio/workflows', { name: '日常流程', graph: { nodes: [{ id: 'draft', localAgent: { name: '本地写作', provider: 'codex', cli: 'zcode' }, scope: 'local' }], edges: [] } }, 'daily');
  assert.equal(created.status, 201);
  const agent = await request('/api/studio/agents', { name: '日常 Agent', provider: 'codex', cli: 'zcode' }, 'daily');
  assert.equal(agent.status, 201);
  const legacy = await request('/api/studio/workflows', { name: '原有流程', graph: { nodes: [{ id: 'draft', localAgent: { name: '本地写作', provider: 'codex', cli: 'zcode' }, scope: 'local' }], edges: [] } });
  assert.equal(legacy.status, 201);

  const names = async (group, kind) => (await request('/api/desk', undefined, group)).data.studio[kind].filter(item => !item.builtin).map(item => item.name);
  assert.deepEqual(await names('daily', 'workflows'), ['日常流程']);
  assert.deepEqual(await names('ai', 'workflows'), ['原有流程']);
  assert.deepEqual((await names(undefined, 'workflows')).sort(), ['原有流程', '日常流程']);
  assert.deepEqual(await names('daily', 'agents'), ['日常 Agent']);
  assert.deepEqual(await names('ai', 'agents'), []);
  // 没记录归属的旧内容归 AI类；内置的 Egg Bot 两类共用；类型清单随列表下发。
  addReport('已删除的旧规则 · 结束汇报');
  const daily = (await request('/api/desk', undefined, 'daily')).data, all = (await request('/api/desk')).data;
  assert.equal(daily.studio.workflows[0].account_group, 'daily');
  assert.equal(all.studio.workflows.find(flow => flow.name === '原有流程').account_group, 'ai');
  for (const desk of [daily, all]) assert.deepEqual(desk.studio.agents.filter(item => item.builtin).map(item => item.id), ['system-egg-bot']);
  // 认不出所属规则的旧汇报归 AI类，统一询问的历史也一样。
  assert.equal(daily.reports.length, 0);
  assert.deepEqual((await request('/api/desk', undefined, 'ai')).data.reports.map(item => item.title), ['已删除的旧规则 · 结束汇报']);
  // 未知的类型按不传处理。
  assert.equal((await request('/api/desk', undefined, 'nobody')).data.studio.workflows.length, 2);
});
