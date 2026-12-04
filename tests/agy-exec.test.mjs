import test from 'node:test';
import assert from 'node:assert/strict';
import { agyPrintTimedOut, completedAgyText } from '../src/agy-exec.mjs';

test('a complete headless response can be used after CLI cleanup', () => {
  const result = { status:'SUCCESS', response:' 定稿 ', conversation_id:'session' };
  assert.deepEqual(completedAgyText(JSON.stringify(result),false),{text:'定稿',sessionId:'session'});
  assert.deepEqual(completedAgyText('{"event":"started"}\n'+JSON.stringify({event:'result',result}),true),
    {text:'定稿',sessionId:'session'});
  assert.equal(completedAgyText('{"event":"started"}',true),null);
  assert.equal(completedAgyText(JSON.stringify({...result,denied_actions:[{action:'command'}]}),false),null);
  assert.equal(completedAgyText(JSON.stringify(result).slice(0,-1),false),null);
});

test('a vendor print timeout can accompany a success envelope', () => {
  assert.equal(agyPrintTimedOut('AGY_ERROR: {"status":"DEADLINE_EXCEEDED","reason":"print_timeout"}'), true);
  assert.equal(agyPrintTimedOut('warning: slash command expansion is disabled'), false);
});
