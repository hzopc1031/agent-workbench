import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { application } from '../server.mjs';
import { clawbotAdmin } from '../src/clawbot-admin.mjs';

test('plugin binding serves a private QR, accepts a PIN, activates the worker and supports cancellation', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'workbench-clawbot-'));
  mkdirSync(path.join(root, 'src'));
  const modules = {
    bind: `export async function bindSelf({ store, show, askPin }) {
      show('fake'); if (await askPin() !== '012345') throw Error('bad PIN'); store.bind();
    }`,
    qr: `export const qrSvg = () => '<svg xmlns="http://www.w3.org/2000/svg"/>';`,
    weixin: 'export const makeWeixinClient = () => ({});',
    state: `export function openClawStore() {
      let bound = false, running = false;
      return { bind: () => { bound = true; }, running: value => { running = value; },
        overview: () => ({ bound, active: bound, ready: running, running, token: 'private' }), close() {} };
    }`,
    worker: `export async function runClawbot({ store, signal }) {
      store.running(true);
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      store.running(false);
    }`
  };
  for (const [name, source] of Object.entries(modules)) writeFileSync(path.join(root, 'src', name + '.mjs'), source);
  const { server, listen } = await application({ dbFile: ':memory:', port: 0,
    clawbot: clawbotAdmin({ packageRoot: () => root }) });
  const url = await listen();
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    rmSync(root, { recursive: true, force: true });
  });
  const endpoint = url + '/api/plugins/clawbot';
  const status = () => fetch(endpoint).then(result => result.json());
  const change = (action, input) => fetch(endpoint, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: url }, body: JSON.stringify({ confirmed: true, action, ...input }) });
  async function waitFor(predicate) {
    for (let attempt = 0; attempt < 60; attempt++) {
      const state = await status();
      if (predicate(state)) return state;
      await delay(50);
    }
    assert.fail('Expected ClawBot state did not arrive');
  }

  await waitFor(value => value.phase === 'idle' && !value.bound);
  assert.equal((await change('pin', { pin: '012345' })).status, 409);
  assert.equal((await change('bind')).status, 200);
  const first = await waitFor(value => value.phase === 'pin');
  const image = await fetch(endpoint + '/qr');
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('cache-control'), 'no-store');
  assert.match(image.headers.get('content-security-policy'), /sandbox/);
  assert.match(await image.text(), /^<svg /);
  assert.equal((await fetch(endpoint + '/qr', { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await change('cancel')).status, 200);
  assert.equal((await fetch(endpoint + '/qr')).status, 404);
  assert.equal((await change('bind')).status, 200);
  const second = await waitFor(value => value.phase === 'pin');
  assert.ok(second.qrRevision > first.qrRevision);
  assert.equal((await change('pin', { pin: 'abc' })).status, 400);
  assert.equal((await change('pin', { pin: '012345' })).status, 200);
  const bound = await waitFor(value => value.bound && value.running && value.ready);
  assert.deepEqual(bound, { bound: true, active: true, ready: true, running: true, phase: 'idle' });
  assert.equal((await fetch(endpoint + '/qr')).status, 404);
  assert.equal((await change('bind')).status, 409);
});
