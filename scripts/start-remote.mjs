import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import { startTencentTunnel } from '../src/tencent-tunnel.mjs';

// The shared relay handles passwords, sessions and both local HTTP listeners.
// Its HTTP-only mode lets this process own the single reverse tunnel.
process.argv.push('--no-tunnel');
// MAITIAN_REPO points at the local Maitian checkout; the default is the sibling project folder.
await import(process.env.MAITIAN_REPO
  ? pathToFileURL(path.join(path.resolve(process.env.MAITIAN_REPO), 'scripts', 'maitian-remote-view.mjs')).href
  : '../../AI自媒体工作台/repo/scripts/maitian-remote-view.mjs');
await setImmediate();

const tunnel = startTencentTunnel();
process.once('exit', tunnel.stop);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0));
