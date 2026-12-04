import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { application } from '../server.mjs';
import { createAutoloop, writeAutoloopJson } from '../src/autoloop.mjs';
import { cliInvocation, cliPrimaryLayer, cliRawText, invocationFromInput, publicEnv, readAutoloopCliInvocation } from '../src/cli-invocation.mjs';
import { cliStdin } from '../src/studio-agent.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';

const secret = 'sk-testsecretvalue00000000000000000000';
const preamble = '本轮通过后台 codex exec 运行，不会带上已打开的浏览器连接。\n\n';

test('publicEnv hides secret names and token-shaped values', () => {
  const env = publicEnv({
    PATH: '/usr/bin',
    OPENAI_API_KEY: 'plain-but-named-secret',
    CODEX_HOME: 'D:\\codex',
    NOTE: 'Bearer abcdefghijklmnop',
    HTTPS_PROXY: 'http://user:example@proxy.invalid:8080',
    HARMLESS: 'hello'
  });
  const byName = Object.fromEntries(env.map(item => [item.name, item.value]));
  assert.equal(byName.PATH, '/usr/bin');
  assert.equal(byName.CODEX_HOME, 'D:\\codex');
  assert.equal(byName.HARMLESS, 'hello');
  assert.equal(byName.OPENAI_API_KEY, '[已隐藏]');
  assert.equal(byName.NOTE, '[已隐藏]');
  assert.equal(byName.HTTPS_PROXY, '[已隐藏]');
});

test('cliInvocation records the same spawn values and redacts tokens', () => {
  const args = ['exec', '--model', 'gpt-6.2-sol', '--output-schema', 'D:\\tmp\\schema.json', '-'];
  const stdin = '任务正文，token=Bearer ' + secret;
  const schema = '{"type":"object"}';
  const recorded = cliInvocation({
    file: 'D:\\codex\\codex.exe',
    args,
    cwd: 'D:\\work',
    env: { PATH: 'C:\\Windows', GH_TOKEN: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789' },
    stdin,
    schemaFile: 'D:\\tmp\\schema.json',
    schema
  });
  assert.equal(recorded.file, 'D:\\codex\\codex.exe');
  assert.deepEqual(recorded.args, args);
  assert.equal(recorded.cwd, 'D:\\work');
  assert.equal(recorded.stdin.includes('任务正文'), true);
  assert.equal(recorded.stdin.includes('[已隐藏]'), true);
  assert.equal(recorded.stdin.includes(secret), false);
  assert.equal(recorded.stdin.includes('Bearer '), false);
  assert.equal(recorded.schema, schema);
  assert.equal(recorded.schemaFile, 'D:\\tmp\\schema.json');
  assert.equal(recorded.envRecorded, true);
  const token = recorded.env.find(item => item.name === 'GH_TOKEN');
  assert.equal(token.value, '[已隐藏]');
  assert.ok(!JSON.stringify(recorded).includes('ghp_abcdefghijklmnopqrstuvwxyz0123456789'));
});

test('stripped vendor preamble is what gets recorded as stdin', () => {
  const prompt = '{"name":"采集","task":"写选题"}';
  const assembled = preamble + prompt;
  const stdin = cliStdin(prompt, assembled);
  assert.equal(stdin, prompt);
  const recorded = cliInvocation({ file: 'codex', args: ['exec', '-'], cwd: '/tmp', env: {}, stdin });
  assert.equal(recorded.stdin, prompt);
  assert.equal(recorded.stdin.includes('本轮通过后台'), false);
});

test('readAutoloopCliInvocation uses the command file and does not invent env or stdin', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'agent-workbench-auto-cmd-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const missing = readAutoloopCliInvocation(home, 3);
  assert.equal(missing.source, 'autoloop-command-file');
  assert.match(missing.unavailable.join(''), /拿不到这次实际启动命令/);
  const dir = path.join(home, 'worker', 'runs', '3-1');
  await mkdir(dir, { recursive: true });
  const argv = ['C:\\\\codex\\\\codex.exe', 'exec', '--sandbox', 'read-only', '本轮通过后台 vendor 仍保留的提示词'];
  await writeFile(path.join(dir, 'command-1.json'), JSON.stringify({ argv, cwd: 'D:\\\\agent', exit: 0 }));
  const recorded = readAutoloopCliInvocation(home, 3);
  assert.equal(recorded.file, argv[0]);
  assert.deepEqual(recorded.args, argv.slice(1));
  assert.equal(recorded.cwd, 'D:\\\\agent');
  assert.equal(recorded.envRecorded, false);
  assert.equal(recorded.stdin, null);
  const notes = [recorded.unavailable, ...(recorded.processes || []).map(item => item.unavailable)].flat().filter(Boolean).join(' ');
  assert.match(notes, /环境变量/);
  assert.match(notes, /stdin|没有单独/);
  assert.ok(recorded.processes.length >= 1);
});

test('workflow node keeps the invocation object passed at spawn time', async () => {
  const invocation = cliInvocation({
    file: 'C:\\\\codex\\\\codex.exe',
    args: ['exec', '--json', '--sandbox', 'read-only', '-'],
    cwd: 'D:\\\\ws',
    env: { PATH: 'C:\\\\Windows', API_KEY: 'hidden-by-name' },
    stdin: '{"name":"选题","task":"写十条候选"}'
  });
  const workflow = {
    agentNodes: [{ id: 'a1', name: '选题', description: '选题', provider: 'codex', cli: 'codex',
      execution: { task: '写十条候选' } }],
    graph: { nodes: [{ id: 'n1', name: '选题', agentId: 'a1', x: 0, y: 0 }], edges: [] }
  };
  const seen = [];
  await runStudioWorkflow({
    workflow,
    directoryFor: () => '',
    execute: async ({ onInput, input }) => {
      const recorded = cliInvocation({
        file: invocation.file, args: invocation.args, cwd: invocation.cwd, env: { PATH: 'C:\\Windows', API_KEY: 'hidden-by-name' }, stdin: input
      });
      onInput(recorded);
      seen.recorded = recorded;
      return { text: '候选完成' };
    },
    onNode: stage => seen.push(structuredClone(stage))
  });
  const running = seen.find(item => item.state === 'running' && item.inputSent);
  const finished = seen.find(item => item.state === 'finished');
  assert.equal(running.input, seen.recorded.stdin);
  assert.match(running.input, /本节点任务：/);
  assert.deepEqual(running.invocation, seen.recorded);
  assert.deepEqual(finished.invocation, seen.recorded);
  assert.equal(finished.invocation.env.find(item => item.name === 'API_KEY').value, '[已隐藏]');
});

test('invocationFromInput keeps plain tool input as text, not a fake command', () => {
  const payload = JSON.stringify({ tool: 'maitian.x-draft', inputs: { manuscript: '正文' } }, null, 2);
  const recorded = invocationFromInput(payload);
  assert.equal(recorded.input, payload);
  assert.equal(recorded.invocation, undefined);
});

test('Antigravity print mode retains the actual node input even with empty stdin', () => {
  const call = cliInvocation({ file:'agy.exe', args:['--print=上游材料', '--output-format','json'], stdin:'' });
  assert.equal(invocationFromInput(call).input,'上游材料');
});

test('Egg turn and Autoloop run API persist the recorded invocation', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'agent-workbench-cli-inv-'));
  const home = path.join(dir, 'autoloop');
  writeAutoloopJson(home, 'config.json', { url: 'http://127.0.0.1:8787/scheduler', owner: 'fixture-owner', source: { key: 'fixture-source' } });
  const argv = ['C:\\\\codex\\\\codex.exe', 'exec', '--model', 'gpt-6.2-sol', '-'];
  await mkdir(path.join(home, 'worker', 'runs', '9-1'), { recursive: true });
  await writeFile(path.join(home, 'worker', 'runs', '9-1', 'command-1.json'), JSON.stringify({ argv, cwd: 'D:\\\\scheduled', exit: 0 }));
  const invocation = cliInvocation({
    file: 'C:\\\\codex\\\\codex.exe',
    args: ['exec', '--json', '--output-schema', 'schema.json', '-'],
    cwd: dir,
    env: { PATH: '/bin', OPENAI_API_KEY: secret },
    stdin: '用户只说了一句：每天收集 AI 热点。',
    schemaFile: 'schema.json',
    schema: '{"type":"object"}'
  });
  const autoloop = createAutoloop({ home, base: 'http://127.0.0.1:8787/scheduler', request: async url => {
    const pathName = new URL(url).pathname.replace(/^\/scheduler(?=\/)/, '');
    if (pathName === '/v1/state') return Response.json({ lines: [], runs: [] });
    if (pathName === '/v1/runs/9/why') return Response.json({ id: 9, rule: '定时', facts: ['fixture'] });
    return Response.json({ error: 'fixture' }, { status: 404 });
  } });
  const app = await application({
    port: 0, workspace: dir, dbFile: path.join(dir, 'test.sqlite'), autoloop,
    getSource: async agent => ({ agent, check: { state: 'partial', checkedAt: '2026-12-02T00:00:00.000Z', note: 'fixture' }, projects: [] }),
    eggPlan: async ({ onInvocation, prompt }) => {
      onInvocation?.(invocation);
      return { kind: 'answer', message: '已记下：' + prompt, agentId: '', workflowId: '', afterNodeId: '', toolId: '',
        name: '', description: '', provider: '', cli: '', cron: '', scheduledTask: '', task: '',
        inputs: [], outputs: [], steps: [], clarification: '', evidence: [], readSkills: [] };
    }
  });
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); await rm(dir, { recursive: true, force: true }); });
  const base = await app.listen();
  const request = async (url, data) => {
    const response = await fetch(base + url, data === undefined ? {} : { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    return { status: response.status, data: await response.json() };
  };
  const created = await request('/api/studio/egg', { prompt: '每天收集 AI 热点。' });
  assert.equal(created.status, 200);
  assert.equal(created.data.kind, 'answer');
  assert.deepEqual(created.data.cliInvocations[0], invocation);
  assert.equal(created.data.cliInvocations[0].env.find(item => item.name === 'OPENAI_API_KEY').value, '[已隐藏]');
  const history = await request('/api/studio/egg/history');
  const entry = history.data.entries[0];
  assert.deepEqual(entry.result.cliInvocations[0].args, invocation.args);
  assert.equal(entry.result.cliInvocations[0].stdin, invocation.stdin);

  const why = await request('/api/autoloop/run?id=9');
  assert.equal(why.status, 200);
  assert.equal(why.data.rule, '定时');
  assert.equal(why.data.cliInvocation.file, argv[0]);
  assert.deepEqual(why.data.cliInvocation.args, argv.slice(1));
  assert.equal(why.data.cliInvocation.envRecorded, false);
  assert.match(why.data.cliInvocation.unavailable.join(''), /拿不到|没有写进记录|没有单独的 stdin/);
});
﻿test('cliRawText is only the commandLine and stdin, with secrets already redacted', () => {
  const stdin = "first line\nO'Reilly and '@ should stay verbatim\n";
  const recorded = cliInvocation({
    file: 'D:\\codex\\codex.exe',
    args: ['exec', '--json', '-c', 'sandbox_mode="read-only"', '--output-schema', 'D:\\tmp\\schema.json', '-'],
    cwd: "D:\\work\\O'Reilly",
    env: {
      PATH: 'C:\\Windows',
      OPENAI_API_KEY: secret,
      'ProgramFiles(x86)': 'C:\\Program Files (x86)'
    },
    stdin,
    schemaFile: 'D:\\tmp\\schema.json',
    schema: '{\n  "type": "object"\n}\n',
    timeoutMs: 15000,
    pid: 17588,
    exitCode: 0,
    stdout: 'ok'
  });
  const commandLine = 'D:\\codex\\codex.exe exec --json -c "sandbox_mode=\\"read-only\\"" --output-schema D:\\tmp\\schema.json -';
  const text = cliRawText(recorded);
  assert.equal(text, commandLine + '\n' + stdin);
  assert.equal(text.includes(secret), false);
  assert.equal(text.startsWith('Set-Location'), false);
  assert.equal(text.includes('$env:'), false);
  assert.equal(text.includes('# stdin'), false);
  assert.equal(text.includes('pid 17588'), false);
  assert.equal(text.includes('cwd '), false);
});

test('cliRawText does not invent a commandLine or stdin that was not recorded', () => {
  const text = cliRawText({
    file: 'C:\\Windows\\System32\\cmd.exe',
    args: ['/s', '/c', 'echo'],
    cwd: '',
    env: [],
    envRecorded: false,
    stdin: null,
    commandLine: 'C:\\Windows\\System32\\cmd.exe /s /c echo'
  });
  assert.equal(text, 'C:\\Windows\\System32\\cmd.exe /s /c echo');
});

test('cliPrimaryLayer uses the last layer that actually started the CLI', () => {
  const invocation = cliInvocation({
    processes: [
      { role: 'supervisor', file: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', args: ['-File', 'run.ps1'], stdin: null },
      { role: '工作台 spawn', file: 'D:\\codex\\codex.exe', args: ['exec', '-'], cwd: 'D:\\work', stdin: 'task body' }
    ]
  });
  const primary = cliPrimaryLayer(invocation);
  assert.equal(primary.file, 'D:\\codex\\codex.exe');
  assert.equal(cliRawText(primary), primary.commandLine + '\n' + 'task body');
});
