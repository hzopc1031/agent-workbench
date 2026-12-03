import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { packageDigest, readManifest, readRegistry } from './tool-plugins.mjs';

const bridge = fileURLToPath(new URL('./clawbot-bridge.mjs', import.meta.url));
const required = ['src/bind.mjs', 'src/qr.mjs', 'src/state.mjs', 'src/weixin.mjs', 'src/worker.mjs'];
const error = (status, message) => Object.assign(Error(message), { status });

function registeredPackage() {
  const entry = readRegistry().plugins.find(item => item.id === 'clawbot');
  if (!entry || entry.enabled === false) throw error(404, '请先登记并启用微信 ClawBot 通知插件');
  const loaded = readManifest(entry.manifest);
  const { digest, files } = packageDigest(loaded);
  if (loaded.manifest.id !== entry.id || digest !== entry.digest || !required.every(path => files.some(file => file.path === path)))
    throw error(409, '插件包不可用，请重新登记当前版本');
  return loaded.packageRoot;
}

export function clawbotAdmin({ packageRoot = registeredPackage, launch = (root, action) => fork(bridge, [root, action], {
  execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true
}) } = {}) {
  let child, inspected = false, qr, revision = 0;
  let connection = {}, phase = 'loading';

  const status = () => ({ ...connection, phase, ...(qr && { qrRevision: revision }) });
  function stop() {
    const process = child;
    child = undefined;
    if (process?.connected) process.disconnect();
    qr = undefined;
  }

  function begin(root, action) {
    stop();
    phase = action === 'bind' ? 'starting' : 'loading';
    const process = launch(root, action);
    child = process;
    process.on('message', message => {
      if (child !== process) return;
      if (message.type === 'status') {
        const { bound, active, ready, running } = message;
        connection = { bound: !!bound, active: !!active, ready: !!ready, running: !!running };
      } else if (message.type === 'qr') {
        qr = message.svg;
        revision++;
        phase = 'scan';
      } else if (message.type === 'phase') {
        phase = message.phase;
        if (phase !== 'pin') qr = undefined;
      }
    });
    const finish = () => {
      if (child !== process) return;
      stop();
      if (['starting', 'scan', 'pin', 'loading', 'verifying'].includes(phase)) phase = 'failed';
    };
    process.on('error', finish);
    process.once('exit', finish);
  }

  function resume() {
    if (inspected) return;
    inspected = true;
    try { begin(packageRoot(), 'resume'); }
    catch { phase = 'unavailable'; }
  }

  return {
    resume,
    close() { stop(); inspected = false; connection = {}; phase = 'loading'; },
    status() { resume(); return status(); },
    image() {
      if (!qr) throw error(404, '当前没有可用的绑定二维码');
      return qr;
    },
    change(input) {
      const root = packageRoot();
      if (input.action === 'bind') {
        if (inspected && ['loading', 'starting', 'scan', 'pin', 'verifying'].includes(phase)) return status();
        if (connection.active) throw error(409, '微信已经绑定');
        inspected = true;
        begin(root, 'bind');
      } else if (input.action === 'pin') {
        if (phase !== 'pin' || !child?.connected) throw error(409, '当前未等待验证码');
        if (typeof input.pin !== 'string' || !/^\d{4,8}$/.test(input.pin)) throw error(400, '请输入微信显示的 4–8 位数字');
        phase = 'verifying';
        qr = undefined;
        child.send({ type: 'pin', pin: input.pin }, () => {});
      } else if (input.action === 'cancel') {
        if (['starting', 'scan', 'pin', 'verifying'].includes(phase)) {
          stop();
          phase = 'idle';
        }
      } else if (input.action === 'resume') {
        if (child) return status();
        inspected = true;
        begin(root, 'resume');
      } else throw error(400, '未知的微信连接操作');
      return status();
    }
  };
}
