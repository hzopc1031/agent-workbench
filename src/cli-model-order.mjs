import { cliQuota } from './cli-quota.mjs';
import { isBackgroundCli } from './cli-types.mjs';
import { findBackgroundCli } from './headless-cli.mjs';
import { findCli } from './sources.mjs';

function executableFor(cli, directory) {
  return isBackgroundCli(cli) ? findBackgroundCli(cli, directory)
    : findCli(cli, cli === 'dsh' ? '.cmd' : '.exe', directory);
}

function remainingQuota(candidate, items) {
  if (candidate.cli === 'agy') {
    const model = candidate.model || process.env.AGY_MODEL || '';
    const pool = /gemini|neon|carbon|hydrogen|orchestrat/i.test(model) ? 'Gemini Models'
      : /claude|opus|sonnet|gpt/i.test(model) ? 'Claude and GPT models' : null;
    if (pool) items = items.filter(item => item.pool === pool);
    else if (new Set(items.map(item => item.pool)).size > 1) return null;
  }
  const values = items.map(item => 'remaining' in item ? item.remaining : item.percent).filter(Number.isFinite);
  return values.length ? Math.min(...values) : null;
}

export async function selectRankedModel(order, agent, directoryFor, { locate = executableFor, read = cliQuota } = {}) {
  const quotas = new Map();
  let unverified;
  for (const candidate of order.models) {
    const { cli } = candidate;
    if (agent.execution?.editorialDraft && cli !== 'agy') continue;
    if (!quotas.has(cli)) {
      const program = locate(cli, directoryFor(cli));
      if (!program) quotas.set(cli, null);
      else if (['agy', 'codex', 'grok', 'zcode'].includes(cli)) {
        const quota = await read(cli, program).catch(() => ({ items: [] }));
        quotas.set(cli, quota.items);
      } else quotas.set(cli, []);
    }
    const items = quotas.get(cli);
    if (!items) continue;
    const remaining = remainingQuota(candidate, items);
    if (remaining === null) unverified ??= candidate;
    else if (remaining >= order.minimum) return candidate;
  }
  if (unverified) return unverified;
  throw Error('没有可执行的排序模型。请检查 CLI 安装和额度，剩余额度需达到 ' + order.minimum + '%。');
}
