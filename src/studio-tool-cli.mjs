import { mkdir, mkdtemp, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runCodexConversation, runCodexTextWithSession } from './codex-exec.mjs';
import { runDshTextWithSession } from './egg-dsh.mjs';
import { runAgyConversation } from './agy-exec.mjs';
import { isBackgroundCli } from './cli-types.mjs';
import { runBackgroundCli } from './headless-cli.mjs';

// The CLI reasons about metadata and answers chat. Only the bound workbench
// tool has the ability to send a manuscript to another application.
export async function toolText({ agent, cliDirectory, prompt, chat, sessionId, conversationDirectory, onInvocation, skillText, textOnly, timeoutMs }) {
  if (skillText) prompt += '\n\n' + skillText;
  const directory = chat && conversationDirectory;
  const cwd = directory || await mkdtemp(path.join(tmpdir(), 'studio-tool-'));
  if (directory) await mkdir(directory, { recursive: true });
  try {
    if (isBackgroundCli(agent.cli)) return await runBackgroundCli({ cli: agent.cli, cwd, prompt, directory: cliDirectory,
      model: agent.model, sessionId: chat ? sessionId : null, onInvocation, timeoutMs });
    if (agent.cli === 'agy') return await runAgyConversation(cwd, prompt, cliDirectory, chat ? sessionId : null, agent.model, onInvocation, textOnly, timeoutMs);
    if (agent.cli === 'dsh') return await runDshTextWithSession(cwd, prompt, cliDirectory, sessionId, onInvocation);
    const run = chat ? runCodexConversation : runCodexTextWithSession;
    return await run(cwd, prompt, cliDirectory, sessionId, { model: agent.model || undefined, onInvocation });
  } finally { if (!directory) await rmdir(cwd).catch(() => {}); }
}
