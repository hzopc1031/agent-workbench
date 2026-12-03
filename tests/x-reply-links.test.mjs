import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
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

  let lastEndpoint, expiresAt;
  for (const [postId, draft] of [
    ['2030771823151853938', '帖子回复：中文 & 字符 😀'],
    ['2030777122223173639', '评论回复\n第二行 #话题']
  ]) {
    const response = await create(postId, draft);
    assert.equal(response.status, 201);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const link = await response.json();
    expiresAt = link.expiresAt;
    const landing = new URL(link.path, base + '/agents/');
    assert.equal(landing.pathname, '/agents/');
    assert.match(landing.hash, /^#reply\/[A-Za-z0-9_-]{22}$/);
    assert.ok(!landing.href.includes(postId));
    lastEndpoint = base + path + '/' + landing.hash.split('/')[1];
    assert.equal((await fetch(lastEndpoint, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    const target = new URL((await (await fetch(lastEndpoint)).json()).url);
    assert.equal(target.origin + target.pathname, 'https://x.com/intent/tweet');
    assert.equal(target.searchParams.get('in_reply_to'), postId);
    assert.equal(target.searchParams.get('text'), draft);
  }
  assert.equal((await fetch(base + path + '/missing')).status, 404);
  mock.timers.enable({ apis: ['Date'], now: new Date(expiresAt) });
  try { assert.equal((await fetch(lastEndpoint)).status, 404); }
  finally { mock.timers.reset(); }
});
