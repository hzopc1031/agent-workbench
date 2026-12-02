// Register and check workbench tool plugins.
//   node scripts/tool-plugin.mjs list
//   node scripts/tool-plugin.mjs inspect <plugin.json>
//   node scripts/tool-plugin.mjs add <plugin.json> --confirm     (also re-registers after a change)
//   node scripts/tool-plugin.mjs verify                          (exit 1 when any plugin is broken)
//   node scripts/tool-plugin.mjs disable|enable|remove <id> --confirm
// Registration records the digest of the whole plugin package. Restart is not
// needed: the workbench reads the registry each time it lists or runs tools.
import { builtinTools } from '../src/studio-tool-catalog.mjs';
import { expandPath, loadToolPlugins, packageDigest, readManifest, registerPlugin, registryFile, removePlugin, setPluginEnabled } from '../src/tool-plugins.mjs';

const [command, target, ...rest] = process.argv.slice(2);
const confirm = rest.includes('--confirm') || target === '--confirm';
const file = registryFile();

function describe(loaded) {
  const { manifest } = loaded, { digest, files } = packageDigest(loaded);
  const lines = [`插件 ${manifest.id} ${manifest.version}「${manifest.name}」`, `清单 ${loaded.file}`, `包根 ${loaded.packageRoot}`,
    `启动 ${manifest.command.program} ${manifest.command.args.map(a => a.includes('${') ? expandPath(a, loaded) : a).join(' ')}`,
    `包摘要 ${digest}（${files.length} 个文件，文本行尾统一为 LF 后计算）`];
  for (const t of manifest.tools) {
    const p = t.permissions ?? {};
    lines.push(`- ${t.id}「${t.name}」 副作用=${t.sideEffect} 超时=${t.timeoutMs / 1000}s`,
      `  输入 ${(t.inputs ?? []).map(i => i.name + (i.source === 'tool' ? '(须工具节点绑定)' : '')).join('、') || '无'}`,
      `  输出 ${t.outputs.map(o => o.name).join('、')}`,
      `  写入 ${(p.write ?? []).map(w => expandPath(w, loaded)).join('；') || '无'}`,
      `  网络 ${(p.network?.hosts ?? []).join('、') || '无'}  启动程序 ${(p.spawn ?? []).join('、') || '无'}`);
  }
  return { text: lines.join('\n'), digest };
}

function fail(message) { console.error(message); process.exit(1); }

if (command === 'list' || command === 'verify') {
  const { plugins } = loadToolPlugins(file);
  console.log('登记文件 ' + file);
  if (!plugins.length) console.log('（没有登记的插件）');
  for (const p of plugins) console.log(`${p.id}\t${p.state}${p.version ? '\t' + p.version : ''}${p.tools ? '\t' + p.tools.join(',') : ''}${p.error ? '\t' + p.error : ''}`);
  if (command === 'verify' && plugins.some(p => p.state === 'error')) process.exit(1);
} else if (command === 'inspect' || command === 'add') {
  if (!target || target.startsWith('--')) fail('请给出 plugin.json 路径');
  const loaded = readManifest(target);
  const { text, digest } = describe(loaded);
  console.log(text);
  if (command === 'add') {
    if (!confirm) fail('\n核对上面的权限后，加 --confirm 才会登记。');
    try { registerPlugin(loaded.file, { expectDigest: digest, file, builtinIds: builtinTools.map(b => b.id) }); }
    catch (error) { fail(error.message); }
    console.log('\n已登记到 ' + file + '（写入前已备份）');
  }
} else if (['disable', 'enable', 'remove'].includes(command)) {
  if (!target || target.startsWith('--')) fail('请给出插件 id');
  if (!confirm) fail('加 --confirm 才会修改登记');
  try {
    if (command === 'remove') removePlugin(target, { file });
    else setPluginEnabled(target, command === 'enable', { file });
  } catch (error) { fail(error.message); }
  console.log('已' + { disable: '停用', enable: '启用', remove: '移除' }[command] + ' ' + target);
} else {
  console.log('用法：list | verify | inspect <plugin.json> | add <plugin.json> --confirm | disable|enable|remove <id> --confirm');
  process.exit(command ? 1 : 0);
}
