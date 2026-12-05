import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { notifyAutoloopFailures } from '../src/clawbot-failures.mjs';

const snap = cards => ({ online: true, state: { cards } });
const notice = (id, text = '没跑完（卡在：未完成节点：写稿（完整原因：agent-autoloop why 9）），不再自动重试。') =>
  ({ id, kind: 'notice', state: 'open', title: 'AI实战详解', text });
const ask = { id: 9, kind: 'ask', state: 'open', title: '问题', text: '要你决定' };

test('a new failure notice goes to the wechat outbox once, by card id', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'clawbot-failures-'));
  const file = path.join(dir, 'clawbot.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE outbox(
    id TEXT PRIMARY KEY, source_id TEXT UNIQUE NOT NULL, text TEXT NOT NULL, state TEXT NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, try_generation INTEGER, started_by TEXT, reason TEXT, message_id TEXT)`);
  const options = { file };
  // 不删临时目录：Windows 上 SQLite 的 WAL 句柄释放晚于断言，rm 会 EBUSY。
  assert.deepEqual(notifyAutoloopFailures(snap([notice(1), ask]), options), []);
  assert.deepEqual(notifyAutoloopFailures(snap([notice(1), notice(2), ask]), options),
    ['「AI实战详解」没跑成：未完成节点：写稿']);
  assert.deepEqual(notifyAutoloopFailures(snap([notice(2)]), options), []);
  assert.deepEqual(db.prepare('SELECT source_id, text, state FROM outbox ORDER BY id').all().map(r => ({ ...r })),
    [{ source_id: 'autoloop-fail/2', text: '「AI实战详解」没跑成：未完成节点：写稿', state: 'queued' }]);
});
