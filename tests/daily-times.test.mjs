import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCron, nextRun, latestBefore, describeCron } from '../vendor/agent-autoloop/kernel/cron.ts';

test('a single daily rule fires only at its exact wall-clock pairs and catches up once', () => {
  const expr = '@daily 17:30,08:30,11:30,15:00,11:30';
  const c = parseCron(expr);
  const zone = 'Asia/Shanghai';
  assert.equal(describeCron(expr), '每天 08:30、11:30、15:00、17:30');
  let now = Date.parse('2026-12-02T23:00Z');
  for (const expected of ['03T00:30', '03T03:30', '03T07:00', '03T09:30', '04T00:30']) {
    now = nextRun(c, now, zone);
    assert.equal(now, Date.parse('2026-12-' + expected + ':00Z'));
  }
  assert.equal(latestBefore(c, Date.parse('2026-12-03T00:30Z'), Date.parse('2026-12-03T07:35Z'), zone), Date.parse('2026-12-03T07:00Z'));
  for (const s of ['@daily', '@daily 24:00', '@daily 15:60', '@daily 08:30,', '@daily 08:30,15']) assert.equal(parseCron(s), null);
});

test('two staged schedules merge on a real hub while retaining the existing pause', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { once } = await import('node:events');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const { emptyRules, readAutoloopJson: read, writeAutoloopJson: write, createAutoloop } = await import('../src/autoloop.mjs');
  const { dailyMergePlan, applyPendingDailyMerge } = await import('../src/daily-schedule-merge.mjs');
  const home = await mkdtemp(path.join(tmpdir(), 'agent-schedule-'));
  process.env.AGENT_AUTOLOOP_HOME = home;
  process.env.AGENT_AUTOLOOP_RULES = path.join(home, 'rules.json');
  const f = emptyRules(), names = ['schedule-A','schedule-B'], reason = '迁移待切换';
  f.agents.demo = { name:'demo',worker:'test',use:'command',command:[process.execPath,'--version'],access:'read' };
  f.rules = names.map((name,i) => ({ name, to:'demo', cwd:home, when:{cron:['30 8,11,17 * * *','0 15 * * *'][i]} }));
  write(home,'rules.json',f);
  const plan = { ...dailyMergePlan(f,names), reason,state:'pending' };
  write(home,'pending-daily-merge.json',plan);
  const { addKey, db } = await import('../vendor/agent-autoloop/host/runtime.ts');
  const { serve } = await import('../vendor/agent-autoloop/host/http.ts');
  const hub = serve(0);
  try {
    await once(hub,'listening');
    const base = 'http://127.0.0.1:'+hub.address().port;
    write(home,'config.json',{url:base,owner:addKey('owner','owner')});
    const service = createAutoloop({home,base});
    await service.call('/v1/rules/schedule-A/pause',{reason});
    await assert.rejects(applyPendingDailyMerge(home,service),/状态已改变/);
    assert.deepEqual(read(home,'rules.json'),f);
    await service.call('/v1/rules/schedule-B/pause',{reason});
    await applyPendingDailyMerge(home,service);
    const live=await service.call('/v1/state');
    assert.equal(live.lines.length,1);
    assert.equal(live.lines[0].paused.reason,reason);
    assert.equal(live.lines[0].every,'每天 08:30、11:30、15:00、17:30');
    assert.equal(read(home,'pending-daily-merge.json').state,'applied');
  } finally {
    hub.closeAllConnections(); await new Promise(resolve => hub.close(resolve)); db.close();
    await rm(home,{recursive:true,force:true,maxRetries:2});
  }
});
