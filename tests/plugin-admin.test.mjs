import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkManifestPath, listPlugins, packageDigest, pluginDetail, previewPlugin, readManifest, recentToolLogs,
  registerPlugin, removePlugin, setPluginEnabled } from '../src/tool-plugins.mjs';
import { application } from '../server.mjs';
import { createAutoloop } from '../src/autoloop.mjs';

const root = mkdtempSync(path.join(tmpdir(), 'desk-plugin-admin-'));
const pkg = path.join(root, 'pkg'), logs = path.join(root, 'logs'), registry = path.join(root, 'state', 'registry.json');
mkdirSync(path.join(pkg, 'plugin'), { recursive: true });
process.env.AGENT_DESK_TOOL_PLUGINS = registry;
process.env.AGENT_DESK_TOOL_LOGS = logs;
const io = name => ({ name, type: 'string', required: true });
const manifest = {
  schemaVersion: 1, id: 'demo', name: '测试插件', version: '0.0.1',
  package: { root: '..', files: ['plugin/plugin.json', 'plugin/tool.cjs'] },
  command: { program: process.execPath, args: ['${pluginDir}/tool.cjs'], cwd: '${packageRoot}' }, env: [],
  tools: [{ id: 'demo.make', name: '生成', description: '生成', inputs: [{ ...io('topic'), maxChars: 40 }], outputs: [io('saved')], timeoutMs: 5000,
    sideEffect: 'local-write', permissions: { read: ['${packageRoot}'], write: ['${packageRoot}/out'], network: { hosts: ['example.com'], note: '取数' } } }]
};
const manifestFile = path.join(pkg, 'plugin', 'plugin.json');
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
writeFileSync(path.join(pkg, 'plugin', 'tool.cjs'), 'process.stdout.write("{}")');
const backups = () => existsSync(path.join(root, 'state', 'tool-plugin-backups')) ? readdirSync(path.join(root, 'state', 'tool-plugin-backups')).length : 0;

test('only an existing local plugin.json is accepted as a manifest path', () => {
  assert.throws(() => checkManifestPath('plugin/plugin.json'), /绝对路径/);
  assert.throws(() => checkManifestPath(path.join(pkg, 'plugin', 'tool.cjs')), /plugin\.json/);
  assert.throws(() => checkManifestPath(path.join(root, 'nope', 'plugin.json')), /找不到/);
  assert.throws(() => checkManifestPath(''), /完整路径/);
  assert.equal(checkManifestPath(manifestFile), manifestFile);
});

test('preview shows expanded permissions and digest, register refuses a package changed after preview', () => {
  const preview = previewPlugin(manifestFile);
  assert.equal(preview.change, 'new');
  assert.equal(preview.digest, packageDigest(readManifest(manifestFile)).digest);
  assert.deepEqual(preview.tools[0].permissions.write, [path.join(pkg, 'out')]);
  assert.deepEqual(preview.tools[0].permissions.network, ['example.com']);
  assert.equal(existsSync(registry), false, 'preview never writes');
  assert.throws(() => registerPlugin(manifestFile, { expectDigest: 'f'.repeat(64) }), /重新预览/);
  assert.equal(existsSync(registry), false);
  registerPlugin(manifestFile, { expectDigest: preview.digest });
  assert.equal(previewPlugin(manifestFile).change, 'same');
  assert.equal(listPlugins()[0].state, 'ok');
});

test('state changes and removal back up the registry first', () => {
  const before = backups();
  setPluginEnabled('demo', false);
  assert.equal(listPlugins()[0].state, 'disabled');
  assert.equal(backups(), before + 1);
  assert.ok(existsSync(registry + '.bak'));
  setPluginEnabled('demo', true);
  assert.equal(listPlugins()[0].state, 'ok');
  assert.throws(() => setPluginEnabled('ghost', true), /没有登记/);
  writeFileSync(path.join(pkg, 'plugin', 'tool.cjs'), 'process.stdout.write("{ }")');
  assert.equal(listPlugins()[0].state, 'error');
  const again = previewPlugin(manifestFile);
  assert.equal(again.change, 'update');
  registerPlugin(manifestFile, { expectDigest: again.digest });
  assert.equal(listPlugins()[0].state, 'ok');
});

test('detail lists only this plugin\'s recent calls, newest first', () => {
  const day = path.join(logs, '2026-12-02');
  mkdirSync(day, { recursive: true });
  const log = (name, plugin, at, exitCode) => writeFileSync(path.join(day, name), JSON.stringify({ at, runId: 'r', tool: plugin + '.make', plugin,
    version: '0.0.1', durationMs: 1200, exitCode, timedOut: false, stderr: 'a\nb', result: 'ok' }));
  log('1.json', 'demo', '2026-12-02T01:00:00Z', 0); log('2.json', 'demo', '2026-12-02T02:00:00Z', 1); log('3.json', 'other', '2026-12-02T03:00:00Z', 0);
  const records = recentToolLogs('demo');
  assert.deepEqual(records.map(r => r.exitCode), [1, 0]);
  const detail = pluginDetail('demo');
  assert.equal(detail.package.tools[0].inputs[0].maxChars, 40);
  assert.equal(detail.logs.length, 2);
});

test('plugin routes: workbench gate applies, preview before confirm, usage warning before disable/remove', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'desk-plugin-http-'));
  const app = await application({ port: 0, workspace: dir, dbFile: path.join(dir, 'db.sqlite'), autoloop: createAutoloop({ home: dir }),
    getSource: async agent => ({ agent, check: { state: 'unavailable', checkedAt: new Date().toISOString(), note: 'x' } }) });
  const base = await app.listen();
  t.after(() => new Promise(resolve => app.server.close(resolve)));
  const call = async (url, data, site = null, extra = {}) => {
    const headers = { ...(site ? { 'Sec-Fetch-Site': site } : {}), ...extra };
    const response = await fetch(base + url, data === undefined ? { headers } : { method: 'POST', body: JSON.stringify(data),
      headers: { Origin: base, 'Content-Type': 'application/json', ...headers } });
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await call('/api/plugins', undefined, null)).status, 200, 'the remote relay sends no Sec-Fetch-Site and must work like the local page');
  assert.equal((await call('/api/plugins', undefined, 'cross-site')).status, 403);
  assert.equal((await call('/api/plugins/remove', { id: 'demo', confirmed: true }, null, { Origin: 'http://evil.test' })).status, 403);
  const list = await call('/api/plugins');
  assert.equal(list.status, 200);
  assert.equal(list.data.plugins[0].id, 'demo');
  assert.equal((await call('/api/plugins/preview', { manifest: path.join(pkg, 'plugin', 'tool.cjs') })).status, 400);
  const preview = await call('/api/plugins/preview', { manifest: manifestFile });
  assert.equal(preview.data.change, 'same');
  assert.equal((await call('/api/plugins/register', { manifest: manifestFile, digest: preview.data.digest })).status, 400, 'needs confirmation');
  assert.equal((await call('/api/plugins/register', { manifest: manifestFile, digest: '0'.repeat(64), confirmed: true })).status, 409);
  assert.equal((await call('/api/plugins/register', { manifest: manifestFile, digest: preview.data.digest, confirmed: true })).status, 200);

  const agent = await fetch(base + '/api/studio/agents', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '用插件', provider: 'codex', description: 'x', execution: { toolId: 'demo.make' } }) });
  assert.equal(agent.status, 201, await agent.clone().text());
  const blocked = await call('/api/plugins/state', { id: 'demo', enabled: false, confirmed: true });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.usedBy[0].toolId, 'demo.make');
  assert.equal(listPlugins()[0].state, 'ok');
  assert.equal((await call('/api/plugins/state', { id: 'demo', enabled: false, confirmed: true, acknowledgeUsage: true })).status, 200);
  assert.equal(listPlugins()[0].state, 'disabled');
  assert.equal((await call('/api/plugins/state', { id: 'demo', enabled: true, confirmed: true })).status, 200);
  const detail = await call('/api/plugins/detail?id=demo');
  assert.equal(detail.data.usedBy.length, 1);
  assert.equal((await call('/api/plugins/remove', { id: 'demo', confirmed: true })).status, 409);
  assert.equal((await call('/api/plugins/remove', { id: 'demo', confirmed: true, acknowledgeUsage: true })).status, 200);
  assert.deepEqual(listPlugins(), []);
  assert.ok(JSON.parse(readFileSync(registry + '.bak', 'utf8')).plugins.length === 1, 'previous registry kept');
});

test('the workbench HTML points at versioned assets and never caches them', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'desk-plugin-assets-'));
  const app = await application({ port: 0, workspace: dir, dbFile: path.join(dir, 'db.sqlite'), autoloop: createAutoloop({ home: dir }),
    getSource: async agent => ({ agent, check: { state: 'unavailable', checkedAt: new Date().toISOString(), note: 'x' } }) });
  const base = await app.listen();
  t.after(() => new Promise(resolve => app.server.close(resolve)));
  const home = await fetch(base + '/');
  assert.equal(home.headers.get('cache-control'), 'no-store');
  const html = await home.text();
  assert.match(html, /href="\.\/style\.css\?v=[a-f0-9]{10}"/);
  assert.match(html, /src="\.\/app\.js\?v=[a-f0-9]{10}"/);
  const version = html.match(/app\.js\?v=([a-f0-9]{10})/)[1];
  const js = await fetch(base + '/app.js?v=' + version);
  assert.equal(js.status, 200);
  assert.equal(js.headers.get('cache-control'), 'no-store');
  assert.match(await js.text(), /function pluginsPage/);
});
