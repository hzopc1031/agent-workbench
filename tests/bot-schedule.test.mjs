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
