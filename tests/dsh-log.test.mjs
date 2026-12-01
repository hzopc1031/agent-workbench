import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import { readVisible } from '../src/dsh-log.mjs';

test('joined DSH frames preserve text across a UTF-8 break, and a mismatched workspace is rejected', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-dsh-'));
  try {
    const log = path.join(dir, 'session.jsonl.zstd');
    const head = { type: 'session', version: 4, id: 'test-dsh', cwd: dir };
    const event = { type: 'assistant/message', time: '2026-11-30T12:00:00Z', data: {
      message: { content: [{ type: 'text', text: '下一步：接续测试' }, { type: 'reasoning', text: '不对外摘录' }] }
    } };
    const bytes = Buffer.from(JSON.stringify(head) + '\n' + JSON.stringify(event) + '\n{"partial"');
    const cut = bytes.indexOf(Buffer.from('续')) + 1;
    await writeFile(log, Buffer.concat([zstdCompressSync(bytes.subarray(0, cut)), zstdCompressSync(bytes.subarray(cut))]));
    assert.deepEqual(readVisible(log, 'test-dsh', dir).messages[0].items, [{ type: 'agentMessage', text: '下一步：接续测试' }]);
    assert.throws(() => readVisible(log, 'test-dsh', path.dirname(dir)), /归属/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
