import test from 'node:test';
import assert from 'node:assert/strict';
import { backgroundFlags } from '../src/headless-cli.mjs';

const valueAfter = (flags, name) => flags[flags.indexOf(name) + 1];

test('grok text-only calls run one turn without tools', () => {
  const flags = backgroundFlags({ cli: 'grok', model: 'grok-4.7', textOnly: true });
  assert.equal(valueAfter(flags, '--output-format'), 'json');
  assert.equal(valueAfter(flags, '--max-turns'), '2');
  assert.equal(valueAfter(flags, '--disallowed-tools'), 'Shell,Execute,StrReplace,AskQuestion');
  assert.ok(flags.includes('--disable-web-search'));
  assert.equal(valueAfter(flags, '--model'), 'grok-4.7');
  assert.ok(!flags.includes('--resume'));
});

test('grok research calls keep tools and can resume', () => {
  const flags = backgroundFlags({ cli: 'grok', model: 'grok-4.7', sessionId: 'abc', textOnly: false });
  assert.ok(!flags.includes('--max-turns'));
  assert.ok(!flags.includes('--disallowed-tools'));
  assert.equal(flags[flags.indexOf('--resume') + 1], 'abc');
});

test('other background CLIs keep the plan-mode allow list', () => {
  const flags = backgroundFlags({ cli: 'claude', model: 'sonnet', textOnly: true });
  assert.equal(valueAfter(flags, '--permission-mode'), 'plan');
  assert.equal(valueAfter(flags, '--model'), 'sonnet');
});
