import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runBackgroundCli } from '../src/headless-cli.mjs';
import { findZcode, readZcodeResult, runZcode, zcodeModels, zcodeSelection } from '../src/zcode-cli.mjs';

const entry = path.join('resources', 'glm', 'zcode.cjs');
const bundled = path.join('resources', 'config', 'provider', 'zcode-builtin.json');
const bigmodel = 'account:bigmodel-individual-coding-plan', zai = 'account:zai-team-coding-plan';
const catalog = { schemaVersion: 1, revision: 'fixture', config: {
  providerConfigRules: { providerRules: [
    { providerId: bigmodel, config: { builtinModelIds: ['GLM-5.4', 'GLM-5.3', 'GLM-5.3-Flash'] } },
    { providerId: zai, config: { builtinModelIds: ['GLM-5.3', 'GLM-5.4', 'GLM-5.1'] } } ] },
  modelConfigRules: { builtinProviderModelRules: [
    ...['GLM-5.4', 'GLM-5.3', 'GLM-5.3-Flash'].map(modelId => ({ modelId, providerId: bigmodel, config: { enabled: true } })),
    { modelId: 'GLM-5.3', providerId: zai, config: { enabled: true } },
    { modelId: 'GLM-5.4', providerId: zai, config: { enabled: true } },
    { modelId: 'GLM-5.1', providerId: zai, config: { enabled: false } } ] } } };
// The fake CLI records what the workbench passed and answers with the ZCode JSON result shape.
const fake = `
  const fs = require('node:fs');
  const args = process.argv.slice(2);
  const at = flag => { const i = args.indexOf(flag); return i < 0 ? null : args[i + 1]; };
  const attach = at('--attach');
  const body = attach ? fs.readFileSync(attach, 'utf8') : at('-p');
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.appendFileSync(process.env.WORKBENCH_TEST_ZCODE_LOG, JSON.stringify({ args, body, attach: Boolean(attach), resume: at('--resume'),
    selection: read(process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE).config.defaultModelSelection,
    activePath: process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE ?? null,
    builtin: process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE ? read(process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE).config : null,
    bundledPath: process.env.ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE ?? null,
    env: Object.keys(process.env).filter(key => /^ZCODE_/.test(key)).sort(),
    proxyEnv: Object.keys(process.env).filter(key => /^(HTTPS?_PROXY|ALL_PROXY|NO_PROXY|NODE_USE_ENV_PROXY)$/i.test(key)).sort() }) + '\\n');
  console.log(JSON.stringify({ sessionId: 'sess-fixture', traceId: 'trace-fixture',
    response: 'zcode:' + (attach ? 'attached:' + body.length : at('--resume') ? 'resume' : 'first') }));
`;
const failing = `process.stderr.write('ZCode Built-in skipped (not-due)\\nError: Select a model before sending a message (traceId: t)\\n'); process.exit(1);`;

async function install(t, root, script, name = 'ZCode') {
  const app = path.join(root, name);
  for (const file of [entry, bundled]) await mkdir(path.dirname(path.join(app, file)), { recursive: true });
  await writeFile(path.join(app, entry), script);
  await writeFile(path.join(app, bundled), JSON.stringify(catalog));
  return app;
}

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'agent-workbench-zcode-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const user = path.join(root, 'user'), home = path.join(root, 'zcode-home');
  const config = path.join(home, '.zcode', 'v2', 'provider_config.json'), log = path.join(root, 'calls.jsonl');
  for (const dir of [path.dirname(config), user]) await mkdir(dir, { recursive: true });
  await writeFile(config, JSON.stringify({ schemaVersion: 1, config: { providerConfigRules: { providerRules: [] },
    modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
    defaultModelSelection: { providerId: zai, modelId: 'GLM-5.3' } } }));
  // Discovery and config must not depend on what this machine has installed or signed in to.
  const names = ['ZCODE_DATA_BASE_DIR', 'ZCODE_WINDOWS_APP_INSTALL_DIR', 'PATH', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'WORKBENCH_TEST_ZCODE_LOG',
    'ZCODE_OFFICIAL_ENDPOINT', 'ZCODE_PERSONAL_PROVIDER_CONFIG_FILE', 'ZCODE_BUILTIN_PROVIDER_CONFIG_FILE', 'ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE'];
  const previous = Object.fromEntries(names.map(name => [name, process.env[name]]));
  Object.assign(process.env, { ZCODE_DATA_BASE_DIR: home, APPDATA: path.join(root, 'none'), LOCALAPPDATA: path.join(root, 'none'),
    USERPROFILE: user, HOME: user, PATH: root, WORKBENCH_TEST_ZCODE_LOG: log, ZCODE_OFFICIAL_ENDPOINT: 'desktop-host-endpoint' });
  delete process.env.ZCODE_WINDOWS_APP_INSTALL_DIR;
  t.after(() => { for (const name of names) previous[name] === undefined ? delete process.env[name] : (process.env[name] = previous[name]); });
  const calls = async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { root, user, home, config, calls, app: await install(t, root, fake) };
}

const selection = (providerId, modelId, reasoningLevel) => ({ providerId, modelId, options: { reasoningLevel } });

test('ZCode is found from the desktop install directory or a launcher on PATH, never the desktop executable', async t => {
  const { app, root, user } = await fixture(t);
  const program = path.join(app, entry);
  await writeFile(path.join(app, 'ZCode.exe'), 'the desktop app, never the CLI');
  assert.equal(findZcode(app), program);
  assert.equal(findZcode(path.join(app, 'resources', 'glm')), program);
  assert.equal(findZcode(root), null);
  // Without a directory the install location comes from PATH or the desktop session.
  assert.equal(findZcode(''), null);
  process.env.ZCODE_WINDOWS_APP_INSTALL_DIR = app;
  assert.equal(findZcode(''), program);
  delete process.env.ZCODE_WINDOWS_APP_INSTALL_DIR;
  assert.equal(findZcode(''), null);
  if (process.platform !== 'win32') return;
  // zcode.exe differs from the desktop ZCode.exe only by case.
  process.env.PATH = app;
  assert.equal(findZcode(''), program);
  process.env.PATH = user;
  await writeFile(path.join(user, 'zcode.cmd'), 'fixture only, never executed');
  assert.equal(findZcode(''), path.join(user, 'zcode.cmd'));
});

test('the model list follows the signed-in provider and each run pins provider, model and reasoning level', async t => {
  const { app, config } = await fixture(t);
  const program = findZcode(app);
  assert.deepEqual(zcodeModels(program).slice(0, 4), ['GLM-5.3$max', 'GLM-5.3$high', 'GLM-5.3$low', 'GLM-5.4$max']);
  assert.ok(!zcodeModels(program).some(model => model.startsWith('GLM-5.1')), 'disabled models are not offered');
  assert.deepEqual(zcodeSelection(''), selection(zai, 'GLM-5.4', 'max'));
  assert.deepEqual(zcodeSelection('GLM-5.4'), selection(zai, 'GLM-5.4', 'max'));
  assert.deepEqual(zcodeSelection(' GLM-5.3$high '), selection(zai, 'GLM-5.3', 'high'));
  assert.deepEqual(zcodeSelection(bigmodel + '/GLM-5.3-Flash$low'), selection(bigmodel, 'GLM-5.3-Flash', 'low'));
  // A CLI that has not signed in yet still offers the official models of the default plan.
  await writeFile(config, JSON.stringify({ schemaVersion: 1, config: { providerConfigRules: { providerRules: [] }, modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] } } }));
  assert.equal(zcodeModels(program)[0], 'GLM-5.4$max');
  assert.deepEqual(zcodeSelection('GLM-5.4$high'), selection(bigmodel, 'GLM-5.4', 'high'));
  await rm(path.join(app, bundled));
  assert.deepEqual(zcodeModels(program).slice(0, 3), ['GLM-5.4$max', 'GLM-5.4$high', 'GLM-5.4$low']);
});

test('a run passes the selection in a personal provider config, keeps desktop host settings out and reads the JSON result', async t => {
  const { app, home, calls } = await fixture(t);
  Object.assign(process.env, { ZCODE_PERSONAL_PROVIDER_CONFIG_FILE: 'desktop-host-personal', ZCODE_BUILTIN_PROVIDER_CONFIG_FILE: 'desktop-host-builtin' });
  // The zcode API and its token endpoint are domestic; the run must reach them direct,
  // never through a system proxy handed down in the environment (12-11 outage).
  const proxyNames = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY'];
  const proxyBefore = Object.fromEntries(proxyNames.map(name => [name, process.env[name]]));
  Object.assign(process.env, { HTTP_PROXY: 'http://127.0.0.1:12334', HTTPS_PROXY: 'http://127.0.0.1:12334', NO_PROXY: 'localhost', NODE_USE_ENV_PROXY: '1' });
  t.after(() => { for (const name of proxyNames) proxyBefore[name] === undefined ? delete process.env[name] : (process.env[name] = proxyBefore[name]); });
  const cwd = await mkdtemp(path.join(tmpdir(), 'agent-workbench-zcode-cwd-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const program = findZcode(app);
  const result = await runZcode({ cwd, prompt: '只回复两个字', directory: app, model: 'GLM-5.4$high', sessionId: 'sess-fixture' });
  assert.deepEqual({ text: result.text, sessionId: result.sessionId }, { text: 'zcode:resume', sessionId: 'sess-fixture' });
  assert.equal(result.invocation.processes[0].role, 'ZCode CLI（智谱）');
  const [first] = await calls();
  assert.deepEqual(first.selection, selection(zai, 'GLM-5.4', 'high'));
  assert.deepEqual(first.args, ['-p', '只回复两个字', '--disallowedTools', 'Bash,Edit,Write,mcp__node_repl__js,Skill', '--json', '--resume', 'sess-fixture']);
  assert.deepEqual(first.env, ['ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE', 'ZCODE_BUILTIN_PROVIDER_CONFIG_FILE', 'ZCODE_DATA_BASE_DIR', 'ZCODE_PERSONAL_PROVIDER_CONFIG_FILE']);
  assert.deepEqual(first.proxyEnv, [], 'proxy env vars never reach the zcode child');
  // Without a cached catalog the CLI gets a scratch copy of the bundled one that it may refresh.
  assert.deepEqual(first.builtin, catalog.config);
  assert.equal(first.bundledPath, path.join(app, bundled));
  assert.deepEqual([result.invocation.file, result.invocation.args[0]], [process.execPath, program]);
  const scratch = path.dirname(result.invocation.env.find(item => item.name === 'ZCODE_PERSONAL_PROVIDER_CONFIG_FILE').value);
  assert.equal(existsSync(scratch), false, 'the per-run provider config is removed');
  // The user's own catalog is reused, as the desktop app does.
  const active = path.join(home, '.zcode', 'v2', 'runtime', 'provider', 'win32-x86_64', '4.1.2', 'endpoint-fixture', 'zcode-builtin.json');
  await mkdir(path.dirname(active), { recursive: true });
  await writeFile(active, JSON.stringify(catalog));
  const cached = await runBackgroundCli({ cli: 'zcode', cwd, prompt: '第二轮', directory: app });
  assert.equal(cached.text, 'zcode:first');
  assert.deepEqual([(await calls()).at(-1).activePath, (await calls()).at(-1).bundledPath], [active, path.join(app, bundled)]);
  assert.equal(process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE, 'desktop-host-builtin');
  await assert.rejects(runZcode({ cwd, prompt: 'x', directory: app, sessionId: 'sess"bad' }), /模型或会话编号无效/);
});

test('a long prompt is attached as a file, and a .cmd launcher always carries it as a file', async t => {
  const { app, root, calls } = await fixture(t);
  const cwd = await mkdtemp(path.join(tmpdir(), 'agent-workbench-zcode-cwd-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const prompt = '长'.repeat(31_000);
  const long = await runZcode({ cwd, prompt, directory: app, model: '' });
  assert.equal(long.text, 'zcode:attached:31000');
  const [call] = await calls();
  assert.equal(call.body, prompt);
  assert.equal(call.attach, true);
  assert.ok(!call.args.includes(prompt) && call.args.includes('--attach'));
  assert.equal(existsSync(call.args.at(-1)), false, 'the attachment is removed with the run');
  if (process.platform !== 'win32') return;
  const shim = path.join(root, 'npm');
  await mkdir(shim);
  await writeFile(path.join(shim, 'zcode.cmd'), '@echo off\r\n"' + process.execPath + '" "%~dp0..' + path.sep + path.join('ZCode', entry) + '" %*\r\n');
  const text = 'short prompt "quoted" & piped';
  const short = await runBackgroundCli({ cli: 'zcode', cwd, prompt: text, directory: shim });
  assert.equal(short.text, 'zcode:attached:' + text.length);
  const last = (await calls()).at(-1);
  assert.equal(last.body, text);
  assert.ok(!last.args.join(' ').includes('quoted'), 'a .cmd command line never carries the prompt');
  assert.deepEqual(short.invocation.args.slice(0, 4), ['/d', '/v:off', '/s', '/c']);
  assert.equal(short.invocation.args.length, 5);
  assert.equal(short.invocation.processes[0].windowsVerbatim, true);
});

test('a missing CLI, a CLI that has not signed in and other CLI failures are reported', async t => {
  const { root } = await fixture(t);
  const cwd = await mkdtemp(path.join(tmpdir(), 'agent-workbench-zcode-cwd-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await assert.rejects(runZcode({ cwd, prompt: 'x', directory: root }), /未找到 ZCode CLI（智谱）.*安装目录/);
  const signedOut = await install(t, root, failing, 'SignedOut');
  await assert.rejects(runZcode({ cwd, prompt: 'x', directory: signedOut }), error => {
    assert.match(error.message, /没有可用模型.*zcode login/);
    assert.equal(error.invocation.exitCode, 1);
    assert.match(error.invocation.stderr, /Select a model/);
    return true;
  });
  assert.deepEqual(readZcodeResult(JSON.stringify({ sessionId: 'sess_1', response: ' 正文 ', traceId: 't' }), 'ExperimentalWarning: SQLite'),
    { text: '正文', sessionId: 'sess_1' });
  assert.throws(() => readZcodeResult('', 'Error: Provider Registry 中不存在 Model: x (traceId: t)'), /未完成本轮：Provider Registry 中不存在 Model: x/);
  assert.throws(() => readZcodeResult('not json', ''), /未返回正文/);
});
