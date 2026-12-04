import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { application } from '../server.mjs';
import { createAutoloop, writeAutoloopJson } from '../src/autoloop.mjs';
import { defaultRulesFile, loadEggRules, readEggRules } from '../src/egg-rules.mjs';

const scratch = mkdtempSync(path.join(tmpdir(), 'egg-rules-'));
const file = path.join(scratch, 'egg-rules.json');
const original = readFileSync(defaultRulesFile, 'utf8');
const edit = change => { const data = JSON.parse(original); change(data); writeFileSync(file, JSON.stringify(data, null, 2)); };
const ruleOf = (data, id) => data.rules.find(rule => rule.id === id);
process.env.AGENT_DESK_EGG_RULES = file;
writeFileSync(file, original);

test('the shipped rule file is valid, names no project, plugin or workflow, and the prompt carries none either', () => {
  const rules = readEggRules(defaultRulesFile);
  assert.deepEqual(rules.map(rule => rule.id), ['schedule.frequency-evidence', 'binding.tool-sourced-input', 'context.consult-before-wiring', 'outputs.agent-to-agent-full-output', 'outputs.tool-input-contract', 'outputs.tool-output-fields']);
  assert.equal(rules[0].onViolation, 'clarify');
  const names = /pht|maitian|麦田|xai|peanut|x 草稿|草稿投递|热点/i;
  assert.doesNotMatch(original, names);
  assert.doesNotMatch(readFileSync(new URL('../src/egg-bot.mjs', import.meta.url), 'utf8'), /pht|maitian|麦田|peanut|草稿投递|topic_id/i);
});

test('every malformed rule file is a clear error naming the file and the problem, and an edit applies without a restart', () => {
  const failsWith = (change, pattern) => { edit(change); assert.throws(() => loadEggRules(file), error => error.status === 503 && pattern.test(error.message) && error.message.includes(file)); };
  writeFileSync(file, '{ not json');
  assert.throws(() => loadEggRules(file), /不是有效的 JSON/);
  failsWith(data => { ruleOf(data, 'schedule.frequency-evidence').onViolation = 'ask'; }, /rules\[0\]\.onViolation.*clarify \/ reject \/ warn/);
  failsWith(data => { delete ruleOf(data, 'schedule.frequency-evidence').rationale; }, /缺少字段 rationale/);
  failsWith(data => { ruleOf(data, 'schedule.frequency-evidence').extra = 1; }, /不认识的字段 extra/);
  failsWith(data => { ruleOf(data, 'schedule.frequency-evidence').requirement.type = 'oral-advice'; }, /type 不受支持/);
  failsWith(data => { ruleOf(data, 'schedule.frequency-evidence').requirement.quotePattern = '(['; }, /quotePattern 不是有效的正则/);
  failsWith(data => { ruleOf(data, 'binding.tool-sourced-input').id = 'schedule.frequency-evidence'; }, /id 重复/);
  failsWith(data => { ruleOf(data, 'binding.tool-sourced-input').scope = 'anything'; }, /scope 必须是/);
  edit(data => { ruleOf(data, 'context.consult-before-wiring').enabled = false; });
  assert.deepEqual(loadEggRules(file).map(rule => rule.id), ['schedule.frequency-evidence', 'binding.tool-sourced-input', 'outputs.agent-to-agent-full-output', 'outputs.tool-input-contract', 'outputs.tool-output-fields']);
  writeFileSync(file, original);
  assert.equal(loadEggRules(file).length, 6);
});

async function fixture(t, config = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-eggrules-'));
  const home = path.join(dir, 'autoloop');
  writeAutoloopJson(home, 'config.json', { url: 'http://127.0.0.1:8787/scheduler', owner: 'fixture-owner', source: { key: 'fixture-source' } });
  const autoloop = createAutoloop({ home, base: 'http://127.0.0.1:8787/scheduler', request: async url =>
    new URL(url).pathname === '/v1/state' ? Response.json({ lines: [], runs: [] }) : Response.json({ error: 'fixture' }, { status: 404 }) });
  const app = await application({ port: 0, workspace: dir, dbFile: path.join(dir, 'test.sqlite'), autoloop,
    getSource: async agent => ({ agent, check: { state: 'partial', checkedAt: '2026-12-02T00:00:00.000Z', note: 'fixture' }, projects: [] }), ...config });
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  const base = await app.listen();
  const request = async (url, data) => {
    const response = await fetch(base + url, data === undefined ? {} : { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    return { status: response.status, data: await response.json() };
  };
  return { request, autoloop };
}
const step = name => ({ scope: 'local', name, description: name, instructions: name, provider: 'codex', cli: 'codex', inputs: [], outputs: [], upstream: [] });
const plan = (cron, evidence) => ({ kind: 'workflow', name: '日报' + randomUUID().slice(0, 4), description: '整理', steps: [step('整理')], cron, scheduledTask: '整理', evidence });
const workflows = request => request('/api/desk').then(({ data }) => data.studio.workflows.length);

test('a schedule without its frequency in the user words is turned into a question and nothing is saved', async t => {
  const next = { plan: null };
  const { request, autoloop } = await fixture(t, { eggPlan: async () => next.plan });
  const vague = '创建工作流，定时从AI拉3个热点';
  const cases = [
    ['no evidence at all', plan('0 * * * *', []), /没有指出用户原话里的依据/],
    ['quote that says nothing about frequency', plan('0 * * * *', [{ field: 'cron', quote: '定时' }]), /没有给出「cron」所需的具体内容/],
    ['quote that is not in the user words', plan('0 9 * * *', [{ field: 'cron', quote: '每天 9 点' }]), /不在用户的原话里/]
  ];
  for (const [label, body, pattern] of cases) {
    next.plan = body;
    const result = await request('/api/studio/egg', { id: randomUUID(), prompt: vague });
    assert.equal(result.status, 422, label);
    assert.match(result.data.error, /^需要先确认：/);
    assert.match(result.data.error, pattern);
    assert.match(result.data.error, /schedule\.frequency-evidence/);
    assert.equal((await request('/api/studio/egg/history')).data.entries[0].state, 'clarify', label);
  }
  assert.equal(await workflows(request), 0);
  assert.equal(autoloop.definitions().rules.length, 0);
});

test('the frequency can come from the user answer or from an earlier user message, and then the schedule is saved as given', async t => {
  const next = { plan: null };
  const { request, autoloop } = await fixture(t, { eggPlan: async () => next.plan });
  const first = randomUUID();
  next.plan = { kind: 'clarify', clarification: '多久运行一次？' };
  assert.equal((await request('/api/studio/egg', { id: first, prompt: '创建工作流，定时从AI拉3个热点' })).status, 422);
  next.plan = plan('0 9 * * *', [{ field: 'cron', quote: '每天 9 点' }]);
  const answer = await request('/api/studio/egg', { id: randomUUID(), replyTo: first, prompt: '每天 9 点' });
  assert.equal(answer.status, 201);
  assert.equal(answer.data.automation.when.cron, '0 9 * * *');
  assert.equal(autoloop.definitions().rules.length, 1);
  // The quote may also come from an earlier user message of the same topic.
  const second = randomUUID();
  next.plan = { kind: 'clarify', clarification: '要不要加配图？' };
  assert.equal((await request('/api/studio/egg', { id: second, prompt: '再建一个工作流，每周一 8:30 汇总' })).status, 422);
  next.plan = plan('30 8 * * 1', [{ field: 'cron', quote: '每周一 8:30' }]);
  const later = await request('/api/studio/egg', { id: randomUUID(), replyTo: second, prompt: '不用配图' });
  assert.equal(later.status, 201);
  assert.equal(later.data.automation.when.cron, '30 8 * * 1');
});

test('plans without a schedule are not touched by the schedule rule', async t => {
  const { request } = await fixture(t, { eggPlan: async () => plan('', []) });
  assert.equal((await request('/api/studio/egg', { id: randomUUID(), prompt: '创建工作流' })).status, 201);
});

test('onViolation decides what happens, enabled=false turns a rule off, and a broken file stops the turn with its reason', async t => {
  const { request } = await fixture(t, { eggPlan: async () => plan('0 * * * *', []) });
  const prompt = '创建工作流，定时从AI拉3个热点';
  edit(data => { ruleOf(data, 'schedule.frequency-evidence').onViolation = 'reject'; });
  const rejected = await request('/api/studio/egg', { id: randomUUID(), prompt });
  assert.equal(rejected.status, 422);
  assert.doesNotMatch(rejected.data.error, /^需要先确认/);
  assert.equal((await request('/api/studio/egg/history')).data.entries[0].state, 'failed');
  edit(data => { ruleOf(data, 'schedule.frequency-evidence').onViolation = 'warn'; });
  const warned = await request('/api/studio/egg', { id: randomUUID(), prompt });
  assert.equal(warned.status, 201);
  assert.match(warned.data.warnings[0], /schedule\.frequency-evidence/);
  edit(data => { ruleOf(data, 'schedule.frequency-evidence').enabled = false; });
  assert.equal((await request('/api/studio/egg', { id: randomUUID(), prompt })).status, 201);
  writeFileSync(file, '{ broken');
  const stopped = await request('/api/studio/egg', { id: randomUUID(), prompt });
  assert.equal(stopped.status, 503);
  assert.match(stopped.data.error, /Egg 规则文件不是有效的 JSON/);
  assert.equal((await request('/api/studio/contract')).data.rulesError.includes('不是有效的 JSON'), true);
  writeFileSync(file, original);
});

test('Egg receives the enabled rules verbatim', async t => {
  let seen;
  const { request } = await fixture(t, { eggPlan: async context => { seen = context; return { kind: 'answer', message: '好' }; } });
  edit(data => { ruleOf(data, 'context.consult-before-wiring').enabled = false; });
  await request('/api/studio/egg', { id: randomUUID(), prompt: '有什么规则' });
  const expected = JSON.parse(readFileSync(file, 'utf8')).rules.filter(rule => rule.enabled);
  assert.deepEqual(seen.rules, expected);
  assert.equal(seen.rules.length, 5);
  writeFileSync(file, original);
});
