import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createAutoloop, readAutoloopJson, writeAutoloopJson, validateAutoloopRules } from './autoloop.mjs';

const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const settings = ({ name, when, ...rest }) => rest;
const requestFile = 'pending-daily-merge.json';

export function dailyMergePlan(file, names) {
  if (!Array.isArray(names) || new Set(names).size !== names.length || names.length < 2) throw Error('请选择至少两条不同规则');
  const rules = names.map(name => file.rules.find(rule => rule.name === name));
  if (rules.some(r => !r) || rules.some(r => JSON.stringify(settings(r)) !== JSON.stringify(settings(rules[0])))) throw Error('规则绑定或任务内容不同');
  const times = new Set();
  for (const rule of rules) {
    const m = /^(\d{1,2}) (\d+(?:,\d+)*) \* \* \*$/.exec(rule.when.cron);
    if (!m || +m[1] > 59 || m[2].split(',').some(h => +h > 23)) throw Error('仅支持固定的每日时点');
    for (const h of m[2].split(',')) times.add(h.padStart(2, '0') + ':' + m[1].padStart(2, '0'));
  }
  return { names, before: fingerprint(rules), cron: '@daily ' + [...times].sort().join(',') };
}

// Only run after this process has loaded the patched scheduler. Keep the first
// native identity, including its original pause and run history.
export async function applyPendingDailyMerge(home, hub = createAutoloop({ home })) {
  const plan = readAutoloopJson(home, requestFile);
  if (!plan || plan.state !== 'pending') return;
  let state;
  for (let i = 0; i < 12; i++) {
    try { state = await hub.call('/v1/state'); break; } catch { await sleep(500); }
  }
  if (!state) throw Error('无法读取工作台定时状态');
  const file = readAutoloopJson(home, 'rules.json');
  const primary = file.rules.find(r => r.name === plan.names[0]);
  if (primary?.when?.cron === plan.cron && plan.names.slice(1).every(n => !file.rules.some(r => r.name === n))) {
    const live = state.lines.find(l => l.name === primary.name);
    if (live?.every !== '每天 ' + plan.cron.slice(7).split(',').join('、') || state.lines.some(l => plan.names.slice(1).includes(l.name))) throw Error('待调度器确认合并');
    writeAutoloopJson(home, requestFile, { ...plan, state: 'applied' }); return;
  }
  const actual = dailyMergePlan(file, plan.names);
  if (actual.before !== plan.before || actual.cron !== plan.cron) throw Error('待合并的规则已被编辑，保留原状');
  for (const name of plan.names) {
    const line = state.lines.find(l => l.name === name);
    if (!line?.paused || line.paused.reason !== plan.reason || line.paused.until || line.totals?.running || line.totals?.queued || line.totals?.unknown) throw Error('规则状态已改变，保留原状');
  }
  const next = { ...file, rules: file.rules.filter(r => !plan.names.slice(1).includes(r.name))
    .map(r => r.name === primary.name ? { ...r, when: { cron: actual.cron } } : r) };
  await validateAutoloopRules(next);
  if (fingerprint(readAutoloopJson(home, 'rules.json')) !== fingerprint(file)) throw Error('配置已更新，保留原状');
  writeAutoloopJson(home, 'rules.before-daily-merge.json', file);
  writeAutoloopJson(home, 'rules.json', next);
  for (let i = 0; i < 15; i++) {
    const live = await hub.call('/v1/state');
    const first = live.lines.find(l => l.name === primary.name);
    if (first?.paused && first.every === '每天 ' + plan.cron.slice(7).split(',').join('、') && !live.lines.some(l => plan.names.slice(1).includes(l.name))) {
      writeAutoloopJson(home, requestFile, { ...plan, state: 'applied' }); return;
    }
    await sleep(400);
  }
  throw Error('规则已保存，等待调度读回');
}
