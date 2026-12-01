import { execFile } from 'node:child_process';
import { findCli } from './sources.mjs';

function executeCodex(cwd, prompt, cliDirectory, { schemaFile, ephemeral, sessionId } = {}) {
  const exe = findCli('codex', '.exe', cliDirectory);
  if (!exe) throw new Error('未找到 Codex CLI，请检查安装目录');
  const args = ['exec', ...(sessionId ? ['resume'] : []), '--json', '--skip-git-repo-check',
    ...(ephemeral ? ['--ephemeral'] : []), '--ignore-user-config',
    '-c', 'sandbox_mode="read-only"', '--model', 'gpt-6.2-sol', '-c', 'web_search="disabled"',
    ...['shell_tool', 'unified_exec', 'hooks', 'plugins'].flatMap(feature => ['--disable', feature]),
    ...(schemaFile ? ['--output-schema', schemaFile] : []), ...(sessionId ? [sessionId] : []), '-'];
  return new Promise((resolve, reject) => {
    const child = execFile(exe, args, { cwd, windowsHide: true, timeout: 60000, maxBuffer: 512 * 1024 }, (error, stdout) => {
      if (error) return reject(new Error(error.killed ? 'Codex CLI 执行超时' : 'Codex CLI 执行失败，请检查模型和连接'));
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

export async function runCodexText(cwd, prompt, cliDirectory, schemaFile) {
  return (await executeCodex(cwd, prompt, cliDirectory, { schemaFile, ephemeral: true })).text;
}

export function runCodexConversation(cwd, prompt, cliDirectory, sessionId) {
  return executeCodex(cwd, prompt, cliDirectory, { sessionId });
}
