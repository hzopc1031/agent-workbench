import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';

const guard = readFileSync(new URL('./tencent-tunnel-heartbeat.py', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
// OpenSSH passes its remote command through the account's login shell.
const remoteCommand = "exec python3 -u -c '" + guard.replaceAll("'", "'\\''") + "'";
const openSsh = args => spawn('ssh', args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

export function startTencentTunnel({ remotePort = 18787, localPort = 18790, connect = openSsh,
  log = message => console.log(new Date().toISOString(), message) } = {}) {
  let child, heartbeat, reconnect, stopped = false;
  let delay = 1500;
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'ExitOnForwardFailure=yes', '-o', 'ForwardAgent=no',
    '-o', 'ControlMaster=no', '-o', 'ControlPath=none', '-o', 'ConnectTimeout=8',
    '-o', 'ServerAliveInterval=10', '-o', 'ServerAliveCountMax=2',
    '-R', `127.0.0.1:${remotePort}:127.0.0.1:${localPort}`, 'tencent', remoteCommand];

  function start() {
    const ssh = connect(args);
    child = ssh;
    let ready = false, lastReply = performance.now();
    let diagnostic = '';
    ssh.stderr.setEncoding('utf8').on('data', data => { diagnostic = (diagnostic + data).slice(-800); });
    ssh.on('error', error => { diagnostic = error.message; });
    ssh.stdin.on('error', () => ssh.kill());
    ssh.stdout.on('data', bytes => {
      for (const byte of bytes) {
        if (!ready && byte === 82) { // R confirms that the remote guard owns this SSH session.
          ready = true;
          delay = 1500;
          log('腾讯云转发已连接');
          ssh.stdin.write('.');
        } else if (!ready || byte !== 46) continue;
        lastReply = performance.now();
      }
    });
    heartbeat = setInterval(() => {
      if (performance.now() - lastReply > 25000) {
        diagnostic = 'SSH 心跳超时';
        ssh.kill();
      } else if (ready && ssh.stdin.writable) ssh.stdin.write('.');
    }, 5000);
    ssh.once('close', (code, signal) => {
      clearInterval(heartbeat);
      child = null;
      if (stopped) return;
      log(`腾讯云转发已断开 (${code ?? signal})，${delay / 1000} 秒后重连。${diagnostic.trim()}`);
      reconnect = setTimeout(start, delay);
      delay = Math.min(10000, delay * 2);
    });
  }
  start();
  return { stop() {
    stopped = true;
    clearTimeout(reconnect);
    clearInterval(heartbeat);
    child?.kill();
  } };
}
