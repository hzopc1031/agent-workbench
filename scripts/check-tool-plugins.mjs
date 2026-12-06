// 自检：各插件能否加载；再用本机流程核对每个插件节点的输入接线。
// 工具改了必填项（重新生成清单）或流程改了连线之后跑一次，两边对不上会在这里点名，不用等定时轮失败。
// 用法：node scripts/check-tool-plugins.mjs [插件登记文件] [工作台数据库]
import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {loadToolPlugins} from '../src/tool-plugins.mjs';

const file = process.argv[2] || '.local/live-20261204/tool-plugins.json';
const { tools, plugins, errors } = loadToolPlugins(file);
for (const p of plugins) console.log(p.state === 'ok' ? '✓' : '✗', p.id, p.tools?.join(',') || p.error || '', p.state === 'ok' ? (p.rules ? '｜规则文件 ' + p.rules : '｜无规则文件') : '');
if (errors.length) {
  console.log('\n需要重新登记：' + errors.map(e => e.plugin).join('、'));
  console.log('重新登记：POST /agents/api/plugins/preview → 拿 digest → POST /agents/api/plugins/register');
}
// 流程连线 × 工具输入定义：必填的都要接上，接了的都得是工具真有的输入。
const specs = new Map(tools.map(tool => [tool.id, tool.spec]));
const dbFile = process.argv[3] || '.local/live-20261204/merged.db';
const mismatches = [];
if (existsSync(dbFile)) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  const names = new Map(db.prepare('SELECT id, name FROM studio_workflows').all().map(row => [row.id, row.name]));
  for (const row of db.prepare('SELECT workflow_id, definition FROM workflow_graphs').all()) {
    const graph = JSON.parse(row.definition);
    for (const node of graph.nodes ?? []) {
      const spec = specs.get(node.localAgent?.execution?.toolId);
      if (!spec) continue;
      const wired = (graph.edges ?? []).filter(edge => edge.to === node.id).flatMap(edge => (edge.bindings ?? []).map(binding => binding.input));
      const known = (spec.inputs ?? []).map(field => field.name);
      const where = `${names.get(row.workflow_id) ?? row.workflow_id} · ${node.name}`;
      for (const field of spec.inputs ?? []) if (field.required && !wired.includes(field.name)) mismatches.push(`${where}：${spec.id} 的必填输入 ${field.name} 没接上线`);
      for (const input of wired) if (!known.includes(input)) mismatches.push(`${where}：连线接了 ${spec.id} 没有的输入 ${input}`);
    }
  }
}
for (const line of mismatches) console.log('✗', line);
if (mismatches.length) console.log(`\n${mismatches.length} 处流程接线和工具输入对不上：改流程连线，或改工具输入定义后重新生成清单。`);
process.exitCode = errors.length || mismatches.length ? 1 : 0;
