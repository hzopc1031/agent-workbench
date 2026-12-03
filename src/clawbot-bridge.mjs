import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// The host starts this child only for a registered package whose digest still matches.
// The IPC interface needs only display state, the QR image, and the user's PIN.
const [root, action] = process.argv.slice(2);
const control = new AbortController();
process.on('disconnect', () => control.abort());
const load = name => import(pathToFileURL(path.join(root, 'src', name + '.mjs')).href);
const send = message => { if (process.connected) process.send(message, () => {}); };
const phase = value => send({ type: 'phase', phase: value });
let store, interval;

function publish() {
  if (!store || !process.connected) return;
  const { bound, active, ready, running } = store.overview();
  send({ type: 'status', bound, active, ready, running });
}

function askPin(signal) {
  if (signal.aborted) return Promise.reject(signal.reason);
  phase('pin');
  return new Promise((resolve, reject) => {
    const abort = () => { process.off('message', receive); reject(signal.reason); };
    const receive = message => {
      if (message.type !== 'pin') return;
      process.off('message', receive);
      signal.removeEventListener('abort', abort);
      resolve(message.pin);
    };
    process.on('message', receive);
    signal.addEventListener('abort', abort, { once: true });
  });
}

try {
  const [{ bindSelf }, { qrSvg }, { openClawStore }, { makeWeixinClient }, { runClawbot }] =
    await Promise.all(['bind', 'qr', 'state', 'weixin', 'worker'].map(load));
  const client = makeWeixinClient();
  store = openClawStore();
  publish();
  if (action === 'bind') {
    if (store.overview().running || store.overview().active) throw Error('微信连接已在使用');
    const signal = AbortSignal.any([control.signal, AbortSignal.timeout(8 * 60 * 1000)]);
    await bindSelf({ store, client, signal, show: value => send({ type: 'qr', svg: qrSvg(value) }),
      askPin: () => askPin(signal) });
    publish();
  }
  phase('idle');
  if (store.overview().active) {
    interval = setInterval(publish, 1500);
    while (store.overview().running && store.overview().active)
      await delay(1500, undefined, { signal: control.signal });
    if (!control.signal.aborted && store.overview().active) {
      const run = runClawbot({ store, client, signal: control.signal });
      publish();
      await run;
    }
  }
} catch {
  if (!control.signal.aborted) phase('failed');
} finally {
  clearInterval(interval);
  try { publish(); } catch { /* preserve the failure already reported by the child */ }
  store?.close();
  if (process.connected) process.disconnect();
}
