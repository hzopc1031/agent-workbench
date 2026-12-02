import { execFile } from 'node:child_process';
import { findCli } from './sources.mjs';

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

function parseAgyEnvelope(stdout, schemaFile) {
  const raw = String(stdout || '').trim();
  if (!raw) throw new Error('Antigravity CLI 未返回可用的结果');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) {
    const parsed = JSON.parse(raw.slice(start, end + 1));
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
    if (!text) throw new Error('Antigravity CLI 未返回有效文本');
    return { text, sessionId: parsed.conversation_id ?? null };
  }
  return { text: raw, sessionId: null };
}

function executeAgy(cwd, prompt, cliDirectory, { schemaFile, sessionId, model } = {}) {
  const exe = findCli('agy', '.exe', cliDirectory);
  if (!exe) throw new Error('未找到 Antigravity CLI (agy)，请检查安装目录');
  const chosenModel = model || process.env.AGY_MODEL || '';
  const args = [
    '--print=' + prompt,
    '--output-format', 'json',
    '--mode', 'plan',
    '--disable-slash-commands',
    ...(chosenModel ? ['--model', chosenModel] : []),
    ...(schemaFile ? ['--json-schema', schemaFile] : []),
    ...(sessionId ? ['--conversation', sessionId] : [])
  ];
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args, { cwd, windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const msg = String(stderr || stdout || '');
        if (error.killed) return reject(new Error('Antigravity CLI 执行超时'));
        if (/auth|sign in|login|credential|unauthenticated/i.test(msg)) {
          return reject(new Error('Antigravity CLI (agy) 尚未登录，请在服务器终端运行 agy 完成 Google 账号登录'));
        }
        return reject(new Error('Antigravity CLI 执行失败，请检查登录状态、模型和网络连接'));
      }
      try {
        resolve(parseAgyEnvelope(stdout, schemaFile));
      } catch (parseError) {
        reject(new Error(parseError.message || 'Antigravity CLI 未返回可用的结果'));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end();
  });
}

export async function runAgyText(cwd, prompt, cliDirectory, schemaFile, model) {
  const { text } = await executeAgy(cwd, prompt, cliDirectory, { schemaFile, model });
  return text.replace(/^```(?:json)?\s*([\s\S]+?)\s*```$/i, '$1').trim();
}

export function runAgyConversation(cwd, prompt, cliDirectory, sessionId, model) {
  return executeAgy(cwd, prompt, cliDirectory, { sessionId, model });
}
