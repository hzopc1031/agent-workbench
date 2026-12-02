import { execFile } from 'node:child_process';
import { findCli } from './sources.mjs';

function executeCodex(cwd, prompt, cliDirectory, { schemaFile, ephemeral, sessionId, model } = {}) {
  const exe = findCli('codex', '.exe', cliDirectory);
  if (!exe) throw new Error('未找到 Codex CLI，请检查安装目录');
  const chosenModel = model || process.env.CODEX_MODEL || 'gpt-6.2-sol';
  const args = ['exec', ...(sessionId ? ['resume'] : []), '--json', '--skip-git-repo-check',
    ...(ephemeral ? ['--ephemeral'] : []), '--ignore-user-config',
    '-c', 'sandbox_mode="read-only"', '--model', chosenModel, '-c', 'web_search="disabled"',
    ...['shell_tool', 'unified_exec', 'hooks', 'plugins'].flatMap(feature => ['--disable', feature]),
    ...(schemaFile ? ['--output-schema', schemaFile] : []), ...(sessionId ? [sessionId] : []), '-'];
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args, { cwd, windowsHide: true, timeout: 120000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const msg = String(stderr || stdout || '');
        if (error.killed) return reject(new Error('Codex CLI 执行超时'));
        if (/unauthorized|login|auth|token|401/i.test(msg)) return reject(new Error('Codex CLI 登录凭据已过期，请重新执行 codex login'));
        return reject(new Error('Codex CLI 执行失败，请检查模型和连接'));
      }
      try {
        const events = stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
        const message = events.findLast(event => event.type === 'item.completed' && event.item?.type === 'agent_message');
        if (!events.some(event => event.type === 'turn.completed') || !message?.item.text?.trim())
          throw new Error('no completed reply');
        const started = events.find(event => event.type === 'thread.started');
        resolve({ text: message.item.text.trim(), sessionId: started?.thread_id ?? sessionId ?? null });
      } catch {
        reject(new Error('Codex CLI 未返回可用的结果'));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt, 'utf8');
  });
}

export async function runCodexText(cwd, prompt, cliDirectory, schemaFile, model) {
  return (await executeCodex(cwd, prompt, cliDirectory, { schemaFile, ephemeral: true, model })).text;
}

export function runCodexConversation(cwd, prompt, cliDirectory, sessionId, model) {
  return executeCodex(cwd, prompt, cliDirectory, { sessionId, model });
}
