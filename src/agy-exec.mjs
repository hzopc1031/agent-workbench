import { execFile } from 'node:child_process';
import { findCli } from './sources.mjs';
import { watchChild, windowsCommandLine } from './cli-invocation.mjs';
import { clearScratchHome, scratchHome, scratchHomeEnv } from './cli-skill-visibility.mjs';

let cachedAgyModels = [];
let lastAgyModelFetch = 0;
let fetchingAgyModels = false;

function parseAgyModelsOutput(stdout) {
  const found = [];
  for (const rawLine of String(stdout || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^(fetching|available|model|name|id|---|===|error|please)/i.test(line)) continue;
    const token = line.replace(/^[*•-]\s*/, '').split(/\s+/)[0];
    if (token && /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,79}$/.test(token) && !found.includes(token)) {
      found.push(token);
    }
  }
  return found.slice(0, 30);
}

const fallbackAgyModels = [
  'gemini-4-neon-high', 'gemini-4-neon-medium', 'gemini-4-neon-low',
  'gemini-4-carbon-high', 'gemini-4-hydrogen-high',
  'claude-opus-5-5-high', 'claude-sonnet-5-5-high'
];

export function getCachedAgyModels(cliDirectory) {
  const exe = findCli('agy', '.exe', cliDirectory);
  const now = Date.now();
  if (exe && !fetchingAgyModels && now - lastAgyModelFetch > 30_000) {
    fetchingAgyModels = true;
    lastAgyModelFetch = now;
    execFile(exe, ['models'], { windowsHide: true, timeout: 6000, maxBuffer: 128 * 1024 }, (error, stdout) => {
      fetchingAgyModels = false;
      if (!error && stdout) {
        const parsed = parseAgyModelsOutput(stdout);
        if (parsed.length) cachedAgyModels = parsed;
      }
    });
  }
  return cachedAgyModels.length ? cachedAgyModels : (exe ? fallbackAgyModels : []);
}

function parseAgyEnvelope(stdout, schemaFile, streamed) {
  const raw = String(stdout || '').trim();
  if (!raw) throw new Error('Antigravity CLI 未返回可用的结果');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  const finalEvent = streamed ? raw.split(/\r?\n/).filter(line => line.startsWith('{'))
    .map(line => JSON.parse(line)).findLast(event => event.event === 'result') : null;
  if (streamed && !finalEvent?.result) throw new Error('Antigravity CLI 未返回完整的执行结果');
  if (finalEvent || (start !== -1 && end > start)) {
    const parsed = finalEvent?.result ?? JSON.parse(raw.slice(start, end + 1));
    if (parsed.error || (parsed.status && parsed.status !== 'SUCCESS')) {
      const msg = String(parsed.error || parsed.status || '');
      if (/auth|sign in|login|credential/i.test(msg)) {
        throw new Error('Antigravity CLI (agy) 尚未登录，请在服务器终端运行 agy 完成 Google 账号登录');
      }
      throw new Error('Antigravity CLI 执行失败：' + msg);
    }
    const text = schemaFile && parsed.structured_output && typeof parsed.structured_output === 'object'
      ? JSON.stringify(parsed.structured_output)
      : String(parsed.response ?? '').trim();
    if (!text) {
      if (Array.isArray(parsed.denied_actions) && parsed.denied_actions.some(item => item?.action === 'command'))
        throw new Error('Antigravity 后台请求的命令未获授权，未生成正文。');
      throw new Error('Antigravity CLI 未返回有效文本');
    }
    return { text, sessionId: parsed.conversation_id ?? null };
  }
  return { text: raw, sessionId: null };
}

export function agyPrintTimedOut(stderr) {
  return /AGY_ERROR:[^\r\n]*"reason"\s*:\s*"print_timeout"/.test(String(stderr ?? ''));
}

export function completedAgyText(stdout, streamed) {
  try {
    const raw = stdout.trim();
    if (!raw) return null;
    const result = streamed
      ? raw.split(/\r?\n/).filter(line => line.startsWith('{')).map(line => JSON.parse(line))
          .findLast(event => event.event === 'result')?.result
      : JSON.parse(raw);
    if (result?.status !== 'SUCCESS' || result.error || result.denied_actions?.length ||
        typeof result.response !== 'string' || !result.response.trim()) return null;
    return { text:result.response.trim(), sessionId:result.conversation_id ?? null };
  } catch { return null; }
}

async function executeAgy(cwd, prompt, cliDirectory, { schemaFile, sessionId, model, onInvocation, textOnly,
  timeoutMs = textOnly ? 240_000 : 120_000 } = {}) {
  const exe = findCli('agy', '.exe', cliDirectory);
  if (!exe) throw new Error('未找到 Antigravity CLI (agy)，请检查安装目录');
  const chosenModel = model || process.env.AGY_MODEL || '';
  const printTimeoutSec = Math.floor((timeoutMs - 15000) / 1000);
  const options = [
    // 纯文本写稿：只读、严格权限，不给工具；其余节点要跑命令和改文件，
    // 无人值守下 AGY 会自动拒绝需审批的命令，因此显式放行并允许改文件。
    ...(textOnly
      ? ['--mode', 'plan', '--settings', JSON.stringify({ toolPermission: 'strict' })]
      : ['--mode', 'accept-edits', '--dangerously-skip-permissions']),
    '--disable-slash-commands',
    ...(textOnly && printTimeoutSec > 0 ? ['--print-timeout', `${printTimeoutSec}s`] : []),
    ...(chosenModel ? ['--model', chosenModel] : []),
    ...(schemaFile ? ['--json-schema', schemaFile] : []),
    ...(sessionId ? ['--conversation', sessionId] : [])
  ];
  const single = ['--print=' + prompt, '--output-format', 'json', ...options];
  // Leave room for Windows argv quoting and the executable path.
  const streamed = process.platform === 'win32' && windowsCommandLine(exe, single).length > 30_000;
  const args = streamed ? ['--input-format', 'stream-json', '--output-format', 'stream-json', ...options] : single;
  const stdin = streamed ? JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n' : '';
  // --disable-slash-commands 只关掉提示词里 /技能名 的展开，技能清单仍进系统提示；换临时家目录才能挡掉全库。
  const home = await scratchHome('agy');
  return new Promise((resolve, reject) => {
    let ready, cleanupTimer;
    const started = Date.now();
    const child = execFile(exe, args, { cwd, env: scratchHomeEnv(home), windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      clearScratchHome(home);
      clearTimeout(cleanupTimer);
      watched.finish({ exitCode: error ? error.code ?? null : 0, signal: error?.signal ?? null, stdout, stderr });
      if (agyPrintTimedOut(stderr)) return reject(new Error('Antigravity CLI 报告模型响应未完成（DEADLINE_EXCEEDED）'));
      if (error) {
        const msg = String(stderr || stdout || '');
        if (error.killed && textOnly) {
          const complete = ready ?? completedAgyText(stdout, streamed);
          if (complete) return resolve(complete);
        }
        if (error.killed) return reject(new Error('Antigravity CLI 执行超时'));
        if (/auth|sign in|login|credential|unauthenticated/i.test(msg)) {
          return reject(new Error('Antigravity CLI (agy) 尚未登录，请在服务器终端运行 agy 完成 Google 账号登录'));
        }
        return reject(new Error('Antigravity CLI 执行失败，请检查登录状态、模型和网络连接'));
      }
      try {
        resolve(parseAgyEnvelope(stdout, schemaFile, streamed));
      } catch (parseError) {
        reject(new Error(parseError.message || 'Antigravity CLI 未返回可用的结果'));
      }
    });
    const watched = watchChild(child, { file: exe, args, cwd, stdin, timeoutMs, schemaFile, role: 'Antigravity CLI' },
      { onUpdate: recorded => { try { onInvocation?.(recorded); } catch (error) { child.kill(); reject(error); } } });
    if (textOnly) {
      let transcript = '';
      child.stdout.on('data', chunk => {
        if (ready) return;
        transcript += chunk.toString();
        ready = completedAgyText(transcript, streamed);
        // A headless text-only CLI can emit its final result before its background handles close.
        if (ready && (printTimeoutSec <= 0 || Date.now() - started < printTimeoutSec * 1000))
          cleanupTimer = setTimeout(() => { if (child.exitCode === null) child.kill(); }, 750);
      });
    }
    child.stdin.on('error', () => {});
    child.stdin.end(stdin, 'utf8');
  });
}

export async function runAgyText(cwd, prompt, cliDirectory, schemaFile, model) {
  const { text } = await executeAgy(cwd, prompt, cliDirectory, { schemaFile, model });
  return text.replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, '$1').trim();
}

export function runAgyConversation(cwd, prompt, cliDirectory, sessionId, model, onInvocation, textOnly = false, timeoutMs) {
  return executeAgy(cwd, prompt, cliDirectory, { sessionId, model, onInvocation, textOnly, timeoutMs });
}
