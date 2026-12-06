import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { writeFileSync as writeFileRaw } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { emptyRules, readAutoloopJson as read, writeAutoloopJson as write, createAutoloop } from '../src/autoloop.mjs';

test('status names a rules file the scheduler would refuse, and says nothing once the file is valid', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'agent-status-'));
  const base = 'http://127.0.0.1:8787/scheduler';
  try {
    write(home, 'config.json', { url: base, owner: 'owner-token' });
    const state = { lines: [], runs: [] };
    const service = createAutoloop({ home, base, request: async () => ({ ok: true, status: 200, json: async () => state }) });
    const file = emptyRules();
    file.agents.demo = { name: 'demo', worker: 'test', use: 'command', command: [process.execPath, '--version'], access: 'read' };
    file.rules = [{ name: '每天一稿', to: 'demo', cwd: home, when: { cron: '@daily 12:30' } }];
    write(home, 'rules.json', file);
    const fine = await service.status();
    assert.equal(fine.online, true);
    assert.equal(fine.rulesProblem, undefined);
    assert.equal(fine.configuration.rules[0].name, '每天一稿');

    // The same fault as on 2026-12-05: a rule whose Agent was never registered.
    file.rules.push({ name: 'AI 书房 · 草稿 · 手动触发', to: 'yiwen-workflow-4b36a8a8', cwd: home, when: { cron: '@daily 23:59' } });
    write(home, 'rules.json', file);
    const refused = await service.status();
    assert.equal(refused.online, true);
    assert.match(refused.rulesProblem, /AI 书房 · 草稿 · 手动触发.*不是已登记的 Agent/);

    writeFileRaw(path.join(home, 'rules.json'), '{broken');
    const unreadable = await service.status();
    assert.equal(unreadable.online, true);
    assert.ok(unreadable.rulesProblem);
    assert.equal(unreadable.configuration, null);
  } finally { await rm(home, { recursive: true, force: true }); }
});
