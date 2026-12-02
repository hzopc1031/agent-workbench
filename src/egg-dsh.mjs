import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { findCli } from './sources.mjs';
import { cliInvocation, watchChild } from './cli-invocation.mjs';

const disabledEntries = [
  'tool-plugin-manager', 'tool-working-directory', 'tool-bash', 'tool-pwsh', 'tool-jobs',
  'tool-fs', 'tool-fs-search', 'tool-skill', 'tool-subagent-control', 'tool-subagent-list-agents',
  'tool-subagent', 'tool-subagent-fork', 'tool-workflow', 'tool-todo', 'tool-goal', 'tool-web', 'plan-mode',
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

function runDsh(cwd, patchFile, input, cliDirectory, sessionId, onInvocation) {
  const shim = findCli('dsh', '.cmd', cliDirectory);
  if (!shim) throw new Error('未找到 DSH CLI');
  const windows = process.platform === 'win32';
  // Only fixed arguments go through cmd.exe. The description is passed as UTF-8 stdin.
  const file = windows ? process.env.ComSpec || 'cmd.exe' : shim;
  if (sessionId && !/^[a-z\d-]{1,100}$/i.test(sessionId)) throw Error('DSH 会话编号无效');
  const args = windows
    ? ['/d', '/s', '/c', '""%AGENT_WORKBENCH_EGG_DSH_SHIM%" headless --patch "%AGENT_WORKBENCH_EGG_DSH_PATCH%" --json ' + (sessionId ? '--session-id ' + sessionId + ' ' : '') + '-"']
    : ['headless', '--patch', patchFile, '--json', ...(sessionId ? ['--session-id', sessionId] : []), '-'];
  const env = windows ? { ...process.env, AGENT_WORKBENCH_EGG_DSH_SHIM: shim, AGENT_WORKBENCH_EGG_DSH_PATCH: patchFile } : process.env;
  return new Promise((resolve, reject) => {
    const layer = { file, args, cwd, env, stdin: input, patchFile, patch: overlay, timeoutMs: 60000, windowsVerbatim: windows, role: 'Egg DSH spawn' };
    const processHandle = spawn(file, args, {
      cwd, env, windowsHide: true, windowsVerbatimArguments: windows, stdio: ['pipe', 'pipe', 'pipe']
    });
    const watched = watchChild(processHandle, layer, { onUpdate: recorded => { try { onInvocation?.(recorded); } catch (error) { processHandle.kill(); reject(error); } } });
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
      const finished = watched.finish({ exitCode: code ?? null, signal: stopped ? 'stopped' : null, stdout, stderr });
      if (stopped) return reject(Object.assign(new Error(stopped), { invocation: finished }));
      if (code !== 0) return reject(Object.assign(new Error(stderr.includes('MISSING_CREDENTIAL')
        ? 'DSH CLI 缺少当前模型的认证' : 'DSH CLI 执行失败，请检查模型和连接'), { invocation: finished }));
      let events;
      try { events = stdout.trim().split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)); }
      catch { return reject(Object.assign(new Error('DSH CLI 的事件记录无法读取'), { invocation: finished })); }
      if (events.some(event => event.type === 'error')) return reject(Object.assign(new Error('DSH CLI 返回了错误事件'), { invocation: finished }));
      const toolEvent = events.find(event => event.type === 'tool_call');
      if (toolEvent) {
        const tool = /^[\w.-]{1,80}$/.test(toolEvent.tool) ? ' ' + toolEvent.tool : '';
        return reject(Object.assign(new Error('DSH CLI 在文字任务中请求了工具' + tool), { invocation: finished }));
      }
      const final = events.findLast(event => event.type === 'final');
      if (!final || (final.reason?.kind && final.reason.kind !== 'completed') || typeof final.text !== 'string' || !final.text.trim())
        return reject(Object.assign(new Error('DSH CLI 没有给出完整的最终答复'), { invocation: finished }));
      resolve({ text: final.text.trim().replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, '$1'),
        sessionId: events.find(event => event.type === 'session')?.sessionId ?? sessionId ?? null, invocation: finished });
    });
    processHandle.stdin.end(input, 'utf8');
  });
}

export async function runDshTextWithSession(cwd, input, cliDirectory, sessionId, onInvocation) {
  const patchFile = path.join(cwd, 'egg-headless-' + randomUUID() + '.yml');
  await writeFile(patchFile, overlay, { flag: 'wx' });
  try { return await runDsh(cwd, patchFile, input, cliDirectory, sessionId, onInvocation); }
  finally { await unlink(patchFile); }
}

export async function dshEggText(cwd, input, cliDirectory, onInvocation) {
  return (await runDshTextWithSession(cwd, input, cliDirectory, undefined, onInvocation)).text;
}
