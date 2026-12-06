// 自检：插件包摘要与登记是否一致。改过插件包内任何文件都要重新登记。
import {loadToolPlugins} from '../src/tool-plugins.mjs';

const file = process.argv[2] || '.local/live-20261204/tool-plugins.json';
const { plugins, errors } = loadToolPlugins(file);
for (const p of plugins) console.log(p.state === 'ok' ? '✓' : '✗', p.id, p.tools?.join(',') || p.error || '', p.state === 'ok' ? (p.rules ? '｜规则文件 ' + p.rules : '｜无规则文件') : '');
if (errors.length) {
  console.log('\n需要重新登记：' + errors.map(e => e.plugin).join('、'));
  console.log('重新登记：POST /agents/api/plugins/preview → 拿 digest → POST /agents/api/plugins/register');
}
process.exitCode = errors.length ? 1 : 0;
