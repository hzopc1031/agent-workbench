import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fileDigest, loadToolPlugins, packageDigest, readManifest } from '../src/tool-plugins.mjs';
import { runPluginTool } from '../src/tool-plugin-host.mjs';
import { studioPluginGuides, studioTool, studioTools, toolPluginStatus } from '../src/studio-tool-catalog.mjs';
import { agentDefinition } from '../src/workflow-graph.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';

const cli = fileURLToPath(new URL('../scripts/tool-plugin.mjs', import.meta.url));
const root = mkdtempSync(path.join(tmpdir(), 'desk-plugin-'));
const pkg = path.join(root, 'pkg'), logs = path.join(root, 'logs'), registry = path.join(root, 'registry.json');
mkdirSync(path.join(pkg, 'plugin'), { recursive: true });
process.env.AGENT_DESK_TOOL_PLUGINS = registry;
process.env.AGENT_DESK_TOOL_LOGS = logs;

const script = `
const fs = require('node:fs'), path = require('node:path');
const req = JSON.parse(fs.readFileSync(0, 'utf8'));
const out = o => process.stdout.write(JSON.stringify(o));
process.stderr.write('log line for ' + req.tool + '\\n');
const own = path.join(process.cwd(), 'out');
if (req.runId === 'throw-case') throw Error('回复预览未通过核验');
if (req.tool === 'demo.make') {
  fs.mkdirSync(own, { recursive: true }); fs.writeFileSync(path.join(own, 'a.txt'), 'x');
  out({ ok: true, stop: req.runId==='empty', text: '已生成', fields: { topicId: 't-1', note: '素材' }, artifacts: [{ path: path.join(own, 'a.txt') }] });
} else if (req.tool === 'demo.save') {
  out({ ok: true, text: '已保存 ' + req.inputs.topic_id, fields: { saved: req.inputs.topic_id + '|' + req.inputs.text + '|' + req.runId } });
} else if (req.tool === 'demo.missing') {
  out({ ok: true, text: '少字段', fields: { other: '1' } });
} else if (req.tool === 'demo.escape') {
  out({ ok: true, text: '越界', fields: { saved: '1' }, artifacts: [{ path: path.join(process.cwd(), '..', 'elsewhere.txt') }] });
} else if (req.tool === 'demo.refuse') {
  out({ ok: false, error: { code: 'CHECK_FAILED', message: '体检未通过' }, fields: { checkResult: 'bad' } }); process.exitCode = 3;
} else if (req.tool === 'demo.slow') {
  setInterval(() => {}, 1000);
}`;
const io = (name, extra = {}) => ({ name, type: 'string', required: true, ...extra });
const tool = (id, extra = {}) => ({ id, name: id, description: '测试工具 ' + id, inputs: [], outputs: [io('saved')], timeoutMs: 10000,
  sideEffect: 'none', permissions: { read: ['${packageRoot}'], write: [] }, ...extra });
const manifest = {
  schemaVersion: 1, id: 'demo', name: '测试插件', version: '0.0.1',
  package: { root: '..', files: ['plugin/plugin.json', 'plugin/tool.cjs'] },
  command: { program: process.execPath, args: ['${pluginDir}/tool.cjs'], cwd: '${packageRoot}' },
  env: [],
  tools: [
    tool('demo.make', { acceptsSkills: true, outputs: [io('topicId'), io('note')], sideEffect: 'local-write', permissions: { read: [], write: ['${packageRoot}/out'] } }),
    tool('demo.save', { inputs: [io('topic_id', { source: 'tool', maxChars: 50 }), io('text', { maxChars: 20 })] }),
    tool('demo.missing'), tool('demo.escape', { sideEffect: 'local-write', permissions: { write: ['${packageRoot}/out'] } }),
    tool('demo.refuse'), tool('demo.slow', { timeoutMs: 1000 })
  ]
};
writeFileSync(path.join(pkg, 'plugin', 'plugin.json'), JSON.stringify(manifest, null, 2));
writeFileSync(path.join(pkg, 'plugin', 'tool.cjs'), script);
const manifestFile = path.join(pkg, 'plugin', 'plugin.json');
const register = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env } });
const entry = id => loadToolPlugins().tools.find(t => t.id === id);

test('registration needs --confirm and records the whole-package digest', () => {
  const dry = register('add', manifestFile);
  assert.equal(dry.status, 1);
  assert.match(dry.stdout, /demo\.save.*\n.*须工具节点绑定/);
  assert.equal(existsSync(registry), false);
  const done = register('add', manifestFile, '--confirm');
  assert.equal(done.status, 0, done.stderr);
  const saved = JSON.parse(readFileSync(registry, 'utf8')).plugins[0];
  assert.equal(saved.digest, packageDigest(readManifest(manifestFile)).digest);
  assert.ok(studioTools().some(t => t.id === 'demo.make' && t.plugin.id === 'demo' && !t.spec));
  assert.ok(studioTools().some(t => t.id === 'maitian.x-draft'));
  assert.deepEqual(agentDefinition({ toolId: 'demo.save' }).inputs, ['topic_id', 'text']);
  assert.equal(register('verify').status, 0);
});

test('Node 插件异常保留实际原因，通知不以版本号结尾', async () => {
  await assert.rejects(runPluginTool({tool:entry('demo.make'),runId:'throw-case',logDir:path.join(root,'failure-logs')}),
    e=>e.message.endsWith('Error: 回复预览未通过核验')&&!e.message.includes('Node.js v')&&e.message.split('\n')[0].includes('Error: 回复预览未通过核验'));
});

test('runs in a child process and returns declared fields', async () => {
  let input;
  const result = await runPluginTool({ tool: entry('demo.make'), runId: 'r1:n1', logDir: logs,
    skillText: '已配置技能正文', onInput: call => { input = JSON.parse(call.stdin); } });
  assert.equal(input.skillText, '已配置技能正文');
  assert.deepEqual(result.fields, { topicId: 't-1', note: '素材' });
  assert.equal(result.text, '已生成');
  const day = readdirSync(logs)[0];
  const log = JSON.parse(readFileSync(path.join(logs, day, readdirSync(path.join(logs, day))[0]), 'utf8'));
  assert.equal(log.tool, 'demo.make');
  assert.match(log.stderr, /log line for demo\.make/);
});

test('a successful plugin can end the current branch without a technical failure', async () => {
  assert.equal((await runPluginTool({tool:entry('demo.make'),runId:'empty',logDir:logs})).stop,true);
});

test('declared outputs, write roots, failures and timeouts are enforced', async () => {
  await assert.rejects(runPluginTool({ tool: entry('demo.missing'), logDir: logs }), /声明了但没有返回的输出：saved/);
  await assert.rejects(runPluginTool({ tool: entry('demo.escape'), logDir: logs }), /不在声明的写入范围内/);
  await assert.rejects(runPluginTool({ tool: entry('demo.refuse'), logDir: logs }), error =>
    /\[CHECK_FAILED\] 体检未通过/.test(error.message) && error.fields.checkResult === 'bad');
  const started = Date.now();
  await assert.rejects(runPluginTool({ tool: entry('demo.slow'), logDir: logs }), /超时/);
  assert.ok(Date.now() - started < 8000);
});

test('inputs that decide where to write must come from a tool node', async () => {
  const save = entry('demo.save');
  await assert.rejects(runPluginTool({ tool: save, inputs: { topic_id: 't', text: 'a' }, inputSources: { topic_id: 'agent', text: 'agent' }, logDir: logs }), /须由工作流里的工具节点绑定/);
  await assert.rejects(runPluginTool({ tool: save, inputs: { topic_id: 't', text: 'a' }, logDir: logs }), /须由工作流里的工具节点绑定/);
  await assert.rejects(runPluginTool({ tool: save, inputs: { topic_id: 't' }, inputSources: { topic_id: 'tool' }, logDir: logs }), /缺少输入：text/);
  await assert.rejects(runPluginTool({ tool: save, inputs: { topic_id: 't', text: 'x'.repeat(21) }, inputSources: { topic_id: 'tool' }, logDir: logs }), /超过 20 字/);
  const ok = await runPluginTool({ tool: save, inputs: { topic_id: 't', text: 'a' }, inputSources: { topic_id: 'tool' }, logDir: logs });
  assert.equal(ok.fields.saved, 't|a|');
});

test('workflow passes plugin fields downstream and marks tool-bound inputs', async () => {
  const node = (id, toolId) => ({ id, name: id, cli: 'codex', execution: agentDefinition({ toolId }) });
  const workflow = {
    agentNodes: [node('make', 'demo.make'), node('save', 'demo.save')],
    graph: { nodes: [{ id: 'n1', agentId: 'make', name: '', x: 0, y: 0 }, { id: 'n2', agentId: 'save', name: '', x: 0, y: 0 }],
      edges: [{ from: 'n1', to: 'n2', bindings: [{ output: 'topicId', input: 'topic_id' }, { output: 'note', input: 'text' }] }] }
  };
  const nodes = [];
  const result = await runStudioWorkflow({ workflow, runId: 'wf', directoryFor: () => '', onNode: n => nodes.push(n) });
  assert.equal(result.failed, false, result.text);
  const last = nodes.filter(n => n.id === 'n2').at(-1);
  assert.equal(last.fields.saved, 't-1|素材|wf:n2');
  assert.match(nodes.filter(n => n.id === 'n2' && n.inputSent).at(-1).input, /"tool":\s*"demo.save"/);
});

test('a plugin can carry RULES.md, and Egg Bot gets it in whole', () => {
  const dir = path.join(pkg, 'ruled');
  mkdirSync(path.join(dir, 'plugin'), { recursive: true });
  writeFileSync(path.join(dir, 'plugin', 'tool.cjs'), `const fs = require('node:fs'); JSON.parse(fs.readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify({ ok: true, text: '已生成', fields: { saved: '1' } }));`);
  const rules = '# 规则\n\n用到 ruled.make 之前先读这一条。\n';
  writeFileSync(path.join(dir, 'RULES.md'), rules);
  const file = path.join(dir, 'plugin', 'plugin.json');
  writeFileSync(file, JSON.stringify({ schemaVersion: 1, id: 'ruled', name: '带规则的测试插件', version: '0.0.1',
    package: { root: '..', files: ['plugin/plugin.json', 'plugin/tool.cjs', 'RULES.md'] },
    command: { program: process.execPath, args: ['${pluginDir}/tool.cjs'], cwd: '${packageRoot}' },
    tools: [tool('ruled.make')] }, null, 2));
  const done = register('add', file, '--confirm');
  assert.equal(done.status, 0, done.stderr);
  const guides = studioPluginGuides();
  assert.equal(guides.find(g => g.pluginId === 'ruled').rules, rules.trim());
  assert.equal(guides.find(g => g.pluginId === 'demo').rules, undefined);
  assert.equal(toolPluginStatus().plugins.find(p => p.id === 'ruled').rules, 'RULES.md');
});
