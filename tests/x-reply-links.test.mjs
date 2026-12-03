import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { application } from '../server.mjs';

test('X reply links retain each reply target and Unicode draft within the existing origin gate', async t => {
  const { server, listen } = await application({ dbFile: ':memory:', port: 0 });
  const base = await listen();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const path = '/api/x-reply-links';
  const create = (postId, draft, origin = base) => fetch(base + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ postId, draft }) });

  assert.equal((await create('2030771823151853938', '预填', 'https://other.example')).status, 403);
  assert.equal((await create('https://other.example', '预填')).status, 400);
  assert.equal((await create('2030771823151853938', '')).status, 400);

  for (const [postId, draft] of [
    ['2030771823151853938', '帖子回复：中文 & 字符 😀'],
    ['2030777122223173639', '评论回复\n第二行 #话题']
  ]) {
    const response = await create(postId, draft);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const link = await response.json();
    assert.deepEqual(Object.keys(link), ['url']);
    const target = new URL(link.url);
    assert.equal(target.origin + target.pathname, 'https://x.com/intent/tweet');
    assert.equal(target.searchParams.get('in_reply_to'), postId);
    assert.equal(target.searchParams.get('text'), draft);
  }
});

test('previously issued Workbench reply links resolve only while valid', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'workbench-replies-'));
  const dbFile = path.join(dir, 'links.sqlite');
  const { server, listen } = await application({ dbFile, port: 0 });
  const base = await listen();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });
  const current = 'a'.repeat(22), expired = 'b'.repeat(22);
  const db = new DatabaseSync(dbFile);
  try {
    const insert = db.prepare('INSERT INTO x_reply_links VALUES (?,?,?,?)');
    insert.run(current, '2030771823151853938', '旧链接预填', Date.now() + 60000);
    insert.run(expired, '2030771823151853938', '已过期', Date.now() - 1);
  } finally { db.close(); }
  const endpoint = base + '/api/x-reply-links/';
  assert.equal((await fetch(endpoint + current, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  const lookup = await fetch(endpoint + current);
  assert.equal(lookup.status, 200);
  assert.equal(new URL((await lookup.json()).url).searchParams.get('text'), '旧链接预填');
  assert.equal((await fetch(endpoint + expired)).status, 404);
});
