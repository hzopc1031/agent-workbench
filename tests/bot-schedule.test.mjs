import test from 'node:test';
import assert from 'node:assert/strict';
import { botSchedule } from '../src/bot-schedule.mjs';

test('a retried round preserves the newest real tick for its own rule', () => {
  const now = Date.parse('2026-12-04T03:24:00.000Z'), rule = { name: '原帖回复 · 每小时' };
  const tick = (at, name = rule.name, source = 'schedule') =>
    ({ source, type: 'schedule.tick', id: name + '@' + at });
  const old = tick('2026-12-04T02:00:00.000Z'), current = tick('2026-12-04T03:00:00.000Z');
  const wrong = tick('2026-12-04T03:20:00.000Z','另一个任务');
  const manuallySupplied = tick('2026-12-04T03:21:00.000Z', rule.name, 'manual');
  const future = tick('2026-12-04T04:00:00.000Z');
  assert.deepEqual(botSchedule(rule,[current,wrong,old,manuallySupplied,future],now),
    { rule:rule.name, at:'2026-12-04T03:00:00.000Z' });
  assert.deepEqual(botSchedule(rule,[wrong,manuallySupplied,future],now),{rule:rule.name,at:null});
});

test('an owner-dispatched manual run can use only its locally approved past slot', () => {
  const now = Date.parse('2026-12-08T02:00:00.000Z');
  const rule = { name: 'AI 新闻早报 · 每天 08:00' };
  const manualSlot = { rule: rule.name, at: '2026-12-08T00:00:00.000Z', reason: '正式执行 2026-12-08 08:00' };
  const event = { source: 'schedule', type: 'run.manual', id: 'manual:123', detail: manualSlot.reason };
  assert.deepEqual(botSchedule(rule, [event], now, manualSlot), { rule: rule.name, at: manualSlot.at, manual: true });
  assert.equal(botSchedule(rule, [event], now).at, null);
  assert.equal(botSchedule(rule, [event], now, { ...manualSlot, rule: '另一任务' }).at, null);
  assert.equal(botSchedule(rule, [event], now, { ...manualSlot, at: '2026-12-09T00:00:00.000Z' }).at, null);
  assert.equal(botSchedule(rule, [{ ...event, source: 'local' }], now, manualSlot).at, null);
  assert.equal(botSchedule(rule, [{ ...event, detail: '普通预览' }], now, manualSlot).at, null);
});
