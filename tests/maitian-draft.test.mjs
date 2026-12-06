import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { saveMaitianDraft } from '../src/maitian-draft.mjs';

async function fixture(t, fault) {
  const dir = await mkdtemp(path.join(tmpdir(), 'desk-draft-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [], inputs = { manuscript: '产品更新\n\n完整的稿件 ' + '甲'.repeat(2400) + '\nhttps://example.org/source' };
  let original;
  const request = async (route, body) => {
    if (route === 'contract') return { fillModes: ['draft'], columns: [{ name: '新闻' }], xPublishAccounts: [{ id: 'ai', handle: 'PeanutPair' }] };
    if (route === 'status') return { rows: original ? [{ kind:'post', id:original.id, note:original.note }] : [] };
    if (!body) { assert.equal(route, 'posts/record?id=m-1'); return { post: structuredClone(original) }; }
    calls.push(body.type);
    if (body.type === 'create') {
      assert.equal(body.accountId, 'ai');
      assert.equal(body.input.content, inputs.manuscript);
      original = { id:'m-1', accountId:'ai', column:body.column, note:body.note, master:body.input,
        editions:{ x:{ ...body.input, state:'editing' } } };
      if (fault === 'lost create') throw Error('建稿响应丢失');
    } else if (body.type === 'check') {
      Object.assign(original.editions.x, { state:'prepared', preparationId:'prep-1', record:{id:'prep-1'} });
      return { post:structuredClone(original), validation:{ok:true} };
    } else {
      assert.equal(body.type, 'fill');
      assert.equal(body.platform, 'x');
      assert.equal(body.mode, 'draft');
      assert.equal(body.accountId, 'ai');
      const x = original.editions.x;
      if (fault === 'lost fill') throw Error('连接中断');
      x.state = ['unknown','truncated preview'].includes(fault) ? 'unknown' : 'draft_saved';
      x.record.evidence = { savedAsDraft:true, submitted:fault === 'unverified' };
      if (fault === 'truncated preview') Object.assign(x.record, {
        error:'草稿列表未读到唯一全文匹配的记录',operations:[{kind:'draft',state:'unknown'}]
      });
    }
    return { post:structuredClone(original) };
  };
  const options = { request, inputs, agent:{ name:'交稿', cli:'codex' }, runId:'run-1', receiptFile:path.join(dir,'receipts.db'),
    chooseColumn:async () => ({name:'新闻'}), pollMs:1, timeoutMs:50 };
  return { run: (extra = {}) => saveMaitianDraft({ ...options, ...extra }), calls, options, dir };
}

test('X draft keeps the complete manuscript, records a verified receipt, and reuses it after concurrent deliveries and restart', async t => {
  const f = await fixture(t);
  const results = await Promise.allSettled([f.run(), f.run()]);
  assert.ok(results.some(result => result.status === 'fulfilled'));
  const receipt = await f.run();
  assert.deepEqual(receipt.fields, { postId:'m-1', preparationId:'prep-1', state:'draft_saved',
    reviewText:'新闻\n产品更新\nhttps://x.com/compose/post/unsent/drafts' });
  // A fresh local ledger reconciles the original by its remote content marker.
  await mkdir(path.join(f.dir, 'second'));
  assert.deepEqual((await f.run({ receiptFile:path.join(f.dir,'second','receipts.db') })).fields, receipt.fields);
  assert.deepEqual(f.calls, ['create','check','fill']);
});

test('the WeChat notice uses the same three lines as the column workflows: task · column, title, drafts box', async t => {
  const f = await fixture(t);
  const result = await f.run({ placement:{ name:'AI 新闻 · 每小时一条' } });
  assert.equal(result.fields.reviewText, 'AI 新闻 · 每小时一条 · 新闻\n产品更新\nhttps://x.com/compose/post/unsent/drafts');
});

test('a lost create response recovers the same Maitian manuscript', async t => {
  const f = await fixture(t, 'lost create');
  await assert.rejects(f.run(), /建稿响应丢失/);
  assert.equal((await f.run()).fields.state, 'draft_saved');
  assert.deepEqual(f.calls, ['create','check','fill']);
});

for (const fault of ['unknown', 'lost fill', 'unverified']) {
  test('an ambiguous or unverified draft never resubmits: ' + fault, async t => {
    const f = await fixture(t, fault);
    await assert.rejects(f.run(), error => {
      assert.match(error.message, /m-1/);
      if (fault === 'unknown') {
        assert.match(error.message, /X 草稿待核验/);
        assert.deepEqual(error.fields, { postId:'m-1', preparationId:'prep-1', state:'unknown' });
      }
      return true;
    });
    await assert.rejects(f.run(), /m-1/);
    assert.deepEqual(f.calls, ['create','check','fill']);
  });
}

test('an account mismatch or missing manuscript prevents any write', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run({ inputs: {} }), /完整文字/);
  await assert.rejects(f.run({ request:async route => {
    assert.equal(route,'contract');
    return { fillModes:['draft'], xPublishAccounts:[{id:'ai',handle:'sukicode'}] };
  } }), /PeanutPair/);
  assert.deepEqual(f.calls, []);
});

test('a shortened preview needs a matching account, complete reopened manuscript and zero attachments', async t => {
  const f = await fixture(t, 'truncated preview');
  const verify = async ({account, manuscript}) => {
    assert.equal(account, 'PeanutPair');
    assert.equal(manuscript, f.options.inputs.manuscript);
    return { account, textMatches:true, imageCount:0, checkedAt:'2026-12-01T00:00:00Z' };
  };
  for (const change of [{account:'sukicode'}, {textMatches:false}, {imageCount:1}]) {
    await assert.rejects(f.run({readDraft:async args => ({...await verify(args), ...change})}), /待核验/);
  }
  const result = await f.run({originalPostId:'m-1',readDraft:verify});
  assert.equal(result.fields.state,'draft_saved');
  assert.equal(result.fields.maitianState,'unknown');
  assert.deepEqual(f.calls,['create','check','fill']);
});

test('an explicit busy rejection is retried before dispatch and keeps one manuscript and draft', async t => {
  const f = await fixture(t);
  const rejected = new Set();
  const result = await f.run({request:async (route,body) => {
    if (body && !rejected.has(body.type)) {
      rejected.add(body.type);
      throw Object.assign(Error('已有操作正在运行'),{status:409,code:'BUSY'});
    }
    return f.options.request(route,body);
  }});
  assert.equal(result.fields.state,'draft_saved');
  assert.deepEqual([...rejected],['create','check','fill']);
  assert.deepEqual(f.calls,['create','check','fill']);
});

test('the column-picking CLI spawn is reported through onInvocation', async t => {
  const f = await fixture(t);
  const seen = [];
  const recorded = { file: 'codex.exe', args: ['exec', '-'], stdin: 'pick a column' };
  await f.run({ onInvocation: item => seen.push(item),
    chooseColumn: async ({ onInvocation }) => { onInvocation?.(recorded); return { name: '新闻' }; } });
  assert.deepEqual(seen, [recorded]);
});

test('a CLI session from the column picker keeps a runtime Maitian accepts', async t => {
  const f = await fixture(t);
  let actor;
  const request = f.options.request;
  await f.run({ chooseColumn: async () => ({ name: '新闻', sessionId: 'sess_abc123' }),
    request: async (route, body) => { if (body?.type === 'create') actor = body.actor; return request(route, body); } });
  assert.equal(actor.runtime, 'other');
  assert.equal(actor.sessionId, 'sess_abc123');
});
