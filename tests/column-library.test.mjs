import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { application, registryFollows } from '../server.mjs';
import { createAutoloop } from '../src/autoloop.mjs';
import { openStore } from '../src/store.mjs';
import { initPrepColumns, managePrepColumn } from '../maitian/src/prep-columns.mjs';

const groups = [
  { id: 'ai', name: 'AI类', accounts: { x: ['default'] } },
  { id: 'daily', name: '日常类', accounts: { x: ['x-daily'] } }
];

// 两个账户类型各有一个同名的「日常水贴」，各挂一个使用它的任务。
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-columns-')), dbFile = path.join(dir, 'test.sqlite');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const raw = new DatabaseSync(dbFile);
  raw.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)');
  raw.prepare('INSERT INTO meta VALUES (?,?)').run('maitian:account-groups', JSON.stringify(groups));
  initPrepColumns(raw);
  for (const group of ['ai', 'daily']) managePrepColumn(raw, { type: 'create', input: { name: '日常水贴', description: '出摊' } }, group);
  assert.throws(() => managePrepColumn(raw, { type: 'create', input: { name: '日常水贴', description: '重复' } }, 'ai'), /同名/);
  raw.close();
  const store = openStore(dbFile);
  const ai = store.saveStudioWorkflow({ name: 'AI任务', description: '', agentIds: [], accountGroup: 'ai', category: '日常水贴' });
  const daily = store.saveStudioWorkflow({ name: '日常任务', description: '', agentIds: [], accountGroup: 'daily', category: '日常水贴' });
  const columnGroups = () => {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try { return db.prepare('SELECT account_group FROM publish_columns WHERE name=? ORDER BY rowid').all('日常水贴').map(row => row.account_group); }
    finally { db.close(); }
  };
  return { dir, dbFile, store, ai, daily, columnGroups };
}

test('同名栏目只在同一账户类型内不允许，两个类型可以各有一个', async t => {
  const { store, ai, daily, columnGroups } = await fixture(t);
  assert.deepEqual(columnGroups(), ['ai', 'daily']);
  assert.equal(store.studioWorkflow(ai.id).category, '日常水贴');
  assert.equal(store.studioWorkflow(daily.id).category, '日常水贴');
  store.close();
});

test('删除栏目只删本类型的那一个，并把本类型使用它的任务变为未分类', async t => {
  const { store, ai, daily, columnGroups } = await fixture(t);
  store.deletePublishColumn('日常水贴', 'ai');
  assert.deepEqual(columnGroups(), ['daily']);
  assert.equal(store.studioWorkflow(ai.id).category, '');
  assert.equal(store.studioWorkflow(daily.id).category, '日常水贴');
  store.close();
});

test('栏目改名时只改本类型任务的分类，并给出受影响的工作流', async t => {
  const { store, ai, daily } = await fixture(t);
  assert.deepEqual(store.followColumnRename('日常水贴', '闲聊', 'ai'), [ai.id]);
  assert.equal(store.studioWorkflow(ai.id).category, '闲聊');
  assert.equal(store.studioWorkflow(daily.id).category, '日常水贴');
  store.close();
});

test('保存任务时没带分类就保留原分类，带了才改', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-category-')), dbFile = path.join(dir, 'test.sqlite');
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
  const save = (body, group = 'ai') => fetch(base + '/api/studio/workflows', { method: 'POST',
    headers: { Origin: base, 'Content-Type': 'application/json', 'X-Account-Group': group }, body: JSON.stringify(body) });
  const categoryOf = async name => {
    const { studio } = await (await fetch(base + '/api/desk', { headers: { 'X-Account-Group': 'ai' } })).json();
    return studio.workflows.find(workflow => workflow.name === name).category;
  };
  const { id } = await (await save({ name: '任务甲', description: '', agentIds: [], category: 'AI干货' })).json();
  assert.equal(await categoryOf('任务甲'), 'AI干货');
  // 维护脚本重存任务时只提交名称和画布，不带分类。
  const resaved = await save({ id, name: '任务甲', description: '', agentIds: [] });
  assert.equal(resaved.status, 200);
  assert.equal(await categoryOf('任务甲'), 'AI干货');
  assert.equal((await save({ id, name: '任务甲', description: '', agentIds: [], category: 'AI热点新闻' })).status, 200);
  assert.equal(await categoryOf('任务甲'), 'AI热点新闻');
});

test('旧结构的栏目表启动时自动换成按账户类型，没有工作台登记就归默认类型', () => {
  const db = new DatabaseSync(':memory:');
  // 只带麦田自己的表、没有工作台 studio_settings 的库。
  db.exec('CREATE TABLE publish_columns(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE,record TEXT NOT NULL)');
  db.prepare('INSERT INTO publish_columns VALUES (?,?,?)').run('c1', '旧栏目', JSON.stringify({ id: 'c1', name: '旧栏目', description: 'd', revision: 1 }));
  initPrepColumns(db);
  assert.deepEqual(db.prepare('SELECT account_group,name FROM publish_columns').all().map(row => [row.account_group, row.name]), [['ai', '旧栏目']]);
  initPrepColumns(db);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM publish_columns').get().n, 1);
  db.close();
});

test('发布登记里的栏目跟着任务分类走，没有登记或未分类的任务不动', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-registry-')), file = path.join(dir, 'maitian-columns.json');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = { registered: { column: '旧栏目', times: ['08:00'] }, uncategorized: { column: '保持' } };
  await writeFile(file, JSON.stringify(before));
  registryFollows({ botCategory: (kind, id) => ({ registered: '新栏目', uncategorized: '' })[id] }, ['registered', 'uncategorized', 'unregistered'], file);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { registered: { column: '新栏目', times: ['08:00'] }, uncategorized: { column: '保持' } });
});
