import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { findCli } from './sources.mjs';
import { backgroundClis } from './cli-types.mjs';
import { watchChild } from './cli-invocation.mjs';
import { clearScratchHome, scratchHome, scratchHomeEnv } from './cli-skill-visibility.mjs';
import { findZcode, runZcode, zcodeModels } from './zcode-cli.mjs';

export function findBackgroundCli(cli, directory) {
  if (cli === 'zcode') return findZcode(directory);
  const names = cli === 'codebuddy' ? ['codebuddy', 'cbc'] : [cli];
  const locations = directory ? [directory] : ['', path.join(homedir(), '.local', 'bin'),
    ...(cli === 'grok' ? [path.join(homedir(), '.grok', 'bin')] : []),
    ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] : [])];
  for (const location of locations) {
    for (const name of names) {
      const file = findCli(name, '.exe', location) || (process.platform === 'win32' && findCli(name, '.cmd', location));
      if (file) return file;
    }
  }
  return null;
}

function grokModels() {
  try {
    const cache = JSON.parse(readFileSync(path.join(homedir(), '.grok', 'agent-host', 'models_cache.json'), 'utf8'));
    return Object.values(cache.models ?? {}).filter(item => item?.supportsAgent && typeof item?.name === 'string'
      && item.name !== 'default').map(item => item.name).slice(0, 12);
  } catch { return []; }
}

export const backgroundModels = (cli, directory) => cli === 'zcode'
  ? zcodeModels(findZcode(directory)) : cli === 'grok' ? grokModels() : ['sonnet', 'opus', 'haiku'];

function readResult(cli, stdout) {
  const values = String(stdout ?? '').trim();
  let messages;
  try { messages = [JSON.parse(values)].flat(); }
  catch {
    messages = values.split(/\r?\n/).flatMap(line => {
      try { return [JSON.parse(line)].flat(); } catch { return []; }
    });
  }
  const result = messages.findLast(item => item?.type === 'result' ||
    (cli === 'codebuddy' && typeof item?.response === 'string'));
  if (!result || result.is_error || result.error || (result.subtype && result.subtype.startsWith('error')))
    throw Error(backgroundClis[cli] + ' 未完成本轮，请检查登录、模型及运行记录。');
  const text = result.result ?? result.response ?? result.structured_output;
  if (text == null || (typeof text === 'string' && !text.trim())) throw Error(backgroundClis[cli] + ' 未返回正文。');
  const sessionId = result.session_id ?? result.sessionId ?? result.metadata?.session_id ?? result.metadata?.sessionId ??
    messages.findLast(item => typeof item?.session_id === 'string')?.session_id;
  return { text: typeof text === 'string' ? text.trim() : JSON.stringify(text), sessionId: sessionId ?? null };
}

export function backgroundFlags({ cli, model, sessionId, textOnly = false }) {
  // Grok research/write nodes need web fetch in headless; plan mode cannot approve tools.
  // Text-only calls must not touch tools: grok otherwise reads skills or writes files
  // and returns an intermediate sentence instead of the JSON the caller asked for.
  if (cli === 'grok') return ['-p', '--output-format', 'json', '--permission-mode', 'bypassPermissions', '--always-approve',
    ...(textOnly ? ['--max-turns', '2', '--disable-web-search', '--disallowed-tools', 'Shell,Execute,StrReplace,AskQuestion'] : []),
    ...(model ? ['--model', model] : []), ...(sessionId ? ['--resume', sessionId] : [])];
  return ['--print', '--input-format', 'text', '--output-format', 'json', '--permission-mode', 'plan',
    '--disallowedTools', 'Bash,Edit,Write,MultiEdit,NotebookEdit,EnterWorktree,ExitWorktree',
    ...(model ? ['--model', model] : []), ...(sessionId ? ['--resume', sessionId] : [])];
}

export async function runBackgroundCli({ cli, cwd, prompt, directory, model, sessionId, onInvocation, timeoutMs, textOnly = false }) {
  if (cli === 'zcode') return runZcode({ cwd, prompt, directory, model, sessionId, onInvocation, timeoutMs });
  const program = findBackgroundCli(cli, directory);
  if (!program) throw Error('未找到 ' + backgroundClis[cli] + '，请检查安装目录。');
  if ([model, sessionId].some(value => value && !/^[a-z0-9][\w./:@\[\]-]{0,159}$/i.test(value))) throw Error('模型或会话编号无效');
  const flags = backgroundFlags({ cli, model, sessionId, textOnly });
  // grok 也在启动时扫描用户级技能库，换临时家目录挡掉；zcode、codex 有各自的关闭开关。
  const home = cli === 'grok' ? await scratchHome('grok') : null;
  const shim = process.platform === 'win32' && /\.cmd$/i.test(program);
  const env = scratchHomeEnv(home, Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(AGENT_AUTOLOOP_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$)/i.test(key))));
  const file = shim ? (process.env.ComSpec || 'cmd.exe') : program;
  const args = shim ? ['/d', '/v:off', '/s', '/c', '""%WORKBENCH_BACKGROUND_CLI%" ' + flags.join(' ') + '"'] : flags;
  if (shim) env.WORKBENCH_BACKGROUND_CLI = program;
  const limit = timeoutMs ?? 10 * 60 * 1000;
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { cwd, env, windowsHide: true, windowsVerbatimArguments: shim,
      encoding: 'utf8', timeout: limit, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (home) clearScratchHome(home);
      const invocation = watched.finish({ exitCode: error ? error.code ?? null : 0, signal: error?.signal ?? null, stdout, stderr });
      try {
        if (error) throw Error(backgroundClis[cli] + (error.killed ? ' 执行超时。' : ' 执行失败，请检查安装、登录和运行记录。'));
        resolve({ ...readResult(cli, stdout), invocation });
      } catch (cause) { reject(Object.assign(cause, { invocation })); }
    });
    const watched = watchChild(child, { file, args, cwd, env, stdin: prompt, timeoutMs: limit, windowsVerbatim: shim, role: backgroundClis[cli] },
      { onUpdate: recorded => { try { onInvocation?.(recorded); } catch (error) { child.kill(); reject(error); } } });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt, 'utf8');
  });
}
