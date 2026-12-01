import { spawn, execFile } from 'node:child_process';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { findCli } from './sources.mjs';

const disabledEntries = [
  'tool-plugin-manager', 'tool-working-directory', 'tool-bash', 'tool-pwsh', 'tool-jobs',
  'tool-fs', 'tool-fs-search', 'tool-skill', 'tool-subagent-control', 'tool-subagent-list-agents',
  'tool-subagent', 'tool-subagent-fork', 'tool-workflow', 'tool-todo', 'tool-goal', 'tool-web',
  'permission', 'session-log-deepseek', 'session-telemetry-otel'
];
// One launch only. The installed headless profile can reuse its normal account
// while the Egg request stays text-only and uses an isolated working directory.
const overlay = [
  '- id: sandbox-policy', '  config:', '    mode: read-only',
  '- id: approval', '  config:', '    policy: never',
  '- id: tools', '  config:', '    mode: native',
  ...disabledEntries.flatMap(id => ['- id: ' + id, '  disabled: true']),
  ...['credentials', 'authorization', 'deepseek-account'].flatMap(id => ['- id: ' + id, '  disabled: false']),
  ''
].join('\n');

function runDsh(cwd, patchFile, input, cliDirectory) {
  const shim = findCli('dsh', '.cmd', cliDirectory);
  if (!shim) throw new Error('未找到 DSH CLI');
  const windows = process.platform === 'win32';
  // Only fixed arguments go through cmd.exe. The description is passed as UTF-8 stdin.
  const file = windows ? process.env.ComSpec || 'cmd.exe' : shim;
  const args = windows
    ? ['/d', '/s', '/c', '""%AGENT_WORKBENCH_EGG_DSH_SHIM%" headless --patch "%AGENT_WORKBENCH_EGG_DSH_PATCH%" --json -"']
    : ['headless', '--patch', patchFile, '--json', '-'];
  const env = windows ? { ...process.env, AGENT_WORKBENCH_EGG_DSH_SHIM: shim, AGENT_WORKBENCH_EGG_DSH_PATCH: patchFile } : process.env;
  return new Promise((resolve, reject) => {
    const processHandle = spawn(file, args, {
      cwd, env, windowsHide: true, windowsVerbatimArguments: windows, stdio: ['pipe', 'pipe', 'pipe']
    });
    let stdout = '', stderr = '', stopped = '';
    const stop = reason => {
      if (stopped) return;
      stopped = reason;
      if (windows && processHandle.pid) {
        execFile('taskkill.exe', ['/pid', String(processHandle.pid), '/t', '/f'], { windowsHide: true, timeout: 3500 },
          error => { if (error && processHandle.exitCode === null) processHandle.kill(); });
      } else processHandle.kill();
    };
    const timer = setTimeout(() => stop('DSH CLI 执行超时'), 60000);
    processHandle.stdin.on('error', () => {});
    processHandle.on('error', () => {
      clearTimeout(timer);
      reject(new Error('DSH CLI 无法启动'));
    });
    processHandle.stdout.setEncoding('utf8').on('data', chunk => {
      if (stopped) return;
      stdout += chunk;
      if (stdout.length > 512 * 1024) stop('DSH 返回内容超出上限');
    });
    processHandle.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-16384); });
    processHandle.on('close', code => {
      clearTimeout(timer);
      if (stopped) return reject(new Error(stopped));
      if (code !== 0) return reject(new Error(stderr.includes('MISSING_CREDENTIAL')
        ? 'DSH CLI 缺少当前模型的认证' : 'DSH CLI 执行失败，请检查模型和连接'));
      try {
        const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
        if (events.some(event => event.type === 'tool_call' || event.type === 'error'))
          throw new Error('unexpected DSH event');
        const final = events.at(-1);
        if (final?.type !== 'final' || typeof final.text !== 'string' || !final.text.trim())
          throw new Error('no DSH final event');
        resolve(final.text.trim().replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, '$1'));
      } catch {
        reject(new Error('DSH CLI 未返回可用的结果'));
      }
    });
    processHandle.stdin.end(input, 'utf8');
  });
}

export async function dshEggText(cwd, input, cliDirectory) {
  const patchFile = path.join(cwd, 'egg-headless.yml');
  await writeFile(patchFile, overlay, { flag: 'wx' });
  try { return await runDsh(cwd, patchFile, input, cliDirectory); }
  finally { await unlink(patchFile); }
}
