import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';
import { startTencentTunnel } from '../src/tencent-tunnel.mjs';

// This drill uses an ephemeral loopback forward, a private SSH connection and a test-only HTTP response.
const exec = promisify(execFile);
const cloud = async command => (await exec('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', 'tencent', command],
  { windowsHide: true, timeout: 15000 })).stdout.trim();
const listen = server => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => resolve(server.address().port));
});
async function eventually(probe, timeout) {
  const deadline = performance.now() + timeout;
  while (performance.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await wait(500);
  }
  throw Error('Timed out waiting for the isolated SSH forward');
}

const target = (await exec('ssh', ['-G', 'tencent'], { windowsHide: true })).stdout;
const address = /^hostname (\S+)$/m.exec(target.replaceAll('\r', ''))?.[1];
assert.equal(net.isIP(address), 4);
const remotePort = Number(await cloud(`python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'`));
assert.ok(Number.isInteger(remotePort) && remotePort > 1024 && remotePort < 65536 && remotePort !== 18787);
const socketId = async () => /\bino:(\d+)/.exec(await cloud(`ss -H -lnte '( sport = :${remotePort} )'`))?.[1];
const readForward = () => cloud(`curl --noproxy '*' -fsS --max-time 2 'http://127.0.0.1:${remotePort}/'`);
const marker = randomUUID();
const relay = http.createServer((req, res) => { res.end(marker); });
const relayPort = await listen(relay);
const links = [];
const proxy = net.createServer(local => {
  const remote = net.connect({ host: address, port: 22 });
  const link = { local, remote, stalled: false };
  links.push(link);
  local.pipe(remote); remote.pipe(local);
  local.on('error', () => local.destroy());
  remote.on('error', () => remote.destroy());
  local.once('close', () => { if (!link.stalled) remote.destroy(); });
  remote.once('close', () => { if (!link.stalled) local.destroy(); });
});
const proxyPort = await listen(proxy);
let connected = 0;
const tunnel = startTencentTunnel({ localPort: relayPort, remotePort,
  connect: args => spawn('ssh', ['-o', `HostKeyAlias=${address}`, '-o', 'HostName=127.0.0.1', '-p', String(proxyPort), ...args],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }),
  log: message => { console.error(message); if (message === '腾讯云转发已连接') connected++; }
});

try {
  await eventually(() => connected, 30000);
  assert.equal(await readForward(), marker);
  const oldSocket = await socketId();
  assert.ok(oldSocket);
  const stalled = links.at(-1);
  const start = performance.now();
  stalled.stalled = true;
  stalled.local.unpipe(stalled.remote); stalled.remote.unpipe(stalled.local);
  // Keep both TCP sockets open and discard bytes only on this fixture connection.
  stalled.local.resume(); stalled.remote.resume();
  await assert.rejects(readForward(), error => error.code === 28);
  let releasedAfter;
  await eventually(async () => {
    const current = await socketId();
    if (current === oldSocket) return false;
    releasedAfter ??= Math.ceil((performance.now() - start) / 1000);
    return current && connected >= 2;
  }, 75000);
  assert.equal(await readForward(), marker);
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), remoteBind: '127.0.0.1', remotePort,
    previousConnectionTimedOut: true, previousListenerReplaced: true, releasedWithinSeconds: releasedAfter,
    samePortHttpRecoveredWithinSeconds: Math.ceil((performance.now() - start) / 1000), manualRestart: false }));
} finally {
  tunnel.stop();
  for (const { local, remote } of links) { local.destroy(); remote.destroy(); }
  proxy.close(); relay.close();
}
