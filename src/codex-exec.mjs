import { execFile } from 'node:child_process';
import { findCli } from './sources.mjs';
import { cliInvocation, watchChild } from './cli-invocation.mjs';

// The fifth argument of the exported helpers accepts a model name (string), an invocation
// callback (function) or an options object { model, onInvocation }.
export function codexOptions(value) {
  if (typeof value === 'function') return { onInvocation: value };
  if (typeof value === 'string') return value ? { model: value } : {};
  return value && typeof value === 'object' ? value : {};
}

function executeCodex(cwd, prompt, cliDirectory, { schemaFile, ephemeral, sessionId, classification = false, onInvocation, model } = {}) {
  const exe = findCli('codex', '.exe', cliDirectory);
  if (!exe) throw new Error('未找到 Codex CLI，请检查安装目录');
  const chosenModel = model || process.env.CODEX_MODEL || 'gpt-6.2-sol';
  const args = ['exec', ...(sessionId ? ['resume'] : []), '--json', '--skip-git-repo-check',
    ...(ephemeral ? ['--ephemeral'] : []), '--ignore-user-config',
    '-c', 'sandbox_mode="read-only"', '--model', chosenModel, '-c', 'web_search="disabled"',
    '-c', 'skills.include_instructions=false',
    ...(classification ? ['-c', 'model_reasoning_effort="low"'] : schemaFile ? ['-c', 'model_reasoning_effort="medium"'] : []),
    ...['shell_tool', 'unified_exec', 'hooks', 'plugins'].flatMap(feature => ['--disable', feature]),
    ...(schemaFile ? ['--output-schema', schemaFile] : []), ...(sessionId ? [sessionId] : []), '-'];
  return new Promise((resolve, reject) => {
    const timeout = schemaFile ? 150000 : 120000;
    const layer = { file: exe, args, cwd, env: process.env, stdin: prompt, schemaFile, timeoutMs: timeout, role: 'Egg/Codex execFile' };
    let watched;
    const child = execFile(exe, args, { cwd, windowsHide: true, timeout, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const finished = watched.finish({
        exitCode: error && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? (error.killed ? null : error.code ?? 1) : 0,
        signal: error?.killed ? 'timeout' : null,
        stdout: stdout ?? '',
        stderr: stderr ?? ''
      });
      if (error) {
        const detail = String(stderr || stdout || '');
        const message = error.killed ? 'Codex CLI 执行超时'
          : /unauthorized|login|auth|token|401/i.test(detail) ? 'Codex CLI 登录凭据已过期，请重新执行 codex login'
          : 'Codex CLI 执行失败，请检查模型和连接';
        return reject(Object.assign(new Error(message), { invocation: finished }));
      }
      try {
        const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
        const message = events.findLast(event => event.type === 'item.completed' && event.item?.type === 'agent_message');
        if (!events.some(event => event.type === 'turn.completed') || !message?.item.text?.trim())
          throw new Error('no completed reply');
        const started = events.find(event => event.type === 'thread.started');
        resolve({ text: message.item.text.trim(), sessionId: started?.thread_id ?? sessionId ?? null, invocation: finished });
      } catch {
        reject(Object.assign(new Error('Codex CLI 未返回可用的结果'), { invocation: finished }));
      }
    });
    watched = watchChild(child, layer, { onUpdate: recorded => { try { onInvocation?.(recorded); } catch (error) { child.kill(); reject(error); } } });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt, 'utf8');
  });
}

export async function runCodexText(cwd, prompt, cliDirectory, schemaFile, options) {
  return (await executeCodex(cwd, prompt, cliDirectory, { ...codexOptions(options), schemaFile, ephemeral: true })).text;
}

export function runCodexTextWithSession(cwd, prompt, cliDirectory, _sessionId, options) {
  return executeCodex(cwd, prompt, cliDirectory, { ...codexOptions(options), ephemeral: true, classification: true });
}

export function runCodexConversation(cwd, prompt, cliDirectory, sessionId, options) {
  return executeCodex(cwd, prompt, cliDirectory, { ...codexOptions(options), sessionId });
}
