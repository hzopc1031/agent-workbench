import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import { startTencentTunnel } from '../src/tencent-tunnel.mjs';

// The shared relay handles passwords, sessions and the unified local application.
// Its HTTP-only mode lets this process own the single reverse tunnel.
process.argv.push('--no-tunnel');
// MAITIAN_REPO can override the bundled relay.
await import(process.env.MAITIAN_REPO
  ? pathToFileURL(path.join(path.resolve(process.env.MAITIAN_REPO), 'scripts', 'maitian-remote-view.mjs')).href
  : '../maitian/scripts/maitian-remote-view.mjs');
await setImmediate();

const tunnel = startTencentTunnel();
process.once('exit', tunnel.stop);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
