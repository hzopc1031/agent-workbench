import { existsSync } from 'node:fs';
import { autoloopBase, autoloopHome, autoloopCommit, autoloopWorker, emptyRules,
  readAutoloopJson, writeAutoloopJson, validateAutoloopRules } from '../src/autoloop.mjs';
import path from 'node:path';
import { applyVendorPatches } from './apply-vendor-patches.mjs';

const listen = new URL(autoloopBase).host;
const existing = await fetch(autoloopBase + '/healthz', { signal: AbortSignal.timeout(1200) }).catch(error => {
  if (error.cause?.code !== 'ECONNREFUSED') throw Error('无法确认 3350 的监听状态');
  return null;
});
if (existing) {
  const health = await existing.json().catch(() => ({}));
  if (!existing.ok || !health.ok || health.commit !== autoloopCommit) throw Error('3350 已有其他服务');
  console.log('Autoloop 已在运行 ' + autoloopBase);
} else {
  if (!existsSync(new URL('../vendor/agent-autoloop/bin/agent-autoloop.ts', import.meta.url)))
    throw Error('Autoloop 固定版本源码未就绪');
  applyVendorPatches();
  process.env.AGENT_AUTOLOOP_HOME = autoloopHome;
  process.env.AGENT_AUTOLOOP_RULES = path.join(autoloopHome, 'rules.json');
  const rules = readAutoloopJson(autoloopHome, 'rules.json') ?? emptyRules();
  await validateAutoloopRules(rules);
  if (!readAutoloopJson(autoloopHome, 'rules.json')) writeAutoloopJson(autoloopHome, 'rules.json', rules);
  let config = readAutoloopJson(autoloopHome, 'config.json');
  if (!config) {
    const { addKey } = await import('../vendor/agent-autoloop/host/runtime.ts');
    config = { url: autoloopBase, hub: { listen, publicUrl: autoloopBase }, owner: addKey('owner', 'owner'),
      worker: { name: autoloopWorker, key: addKey('worker', autoloopWorker) },
      source: { name: 'local', key: addKey('source', 'local') } };
    writeAutoloopJson(autoloopHome, 'config.json', config);
  }
  if (config.url !== autoloopBase || config.hub?.listen !== listen) throw Error('Autoloop 仅使用原定的 3350 回环端口');
  const { up } = await import('../vendor/agent-autoloop/host/up.ts');
  const running = up();
  const { applyPendingDailyMerge } = await import('../src/daily-schedule-merge.mjs');
  await applyPendingDailyMerge(autoloopHome).catch(error => console.error('定时合并：' + error.message));
  await running;
}
