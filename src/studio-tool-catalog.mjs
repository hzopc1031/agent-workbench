// These contracts are shared by the Agent editor, Egg Bot and the executor.
// Built-in tools live here; tool plugins come from .local/tool-plugins.json
// (see src/tool-plugins.mjs and scripts/tool-plugin.mjs).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { loadToolPlugins, pluginRulesFile } from './tool-plugins.mjs';

export const builtinTools = [{
  id: 'maitian.x-draft', name: '麦田 · 保存 X 草稿',
  description: '将完整的纯文字定稿交给麦田。执行 CLI 按稿件主旨选择现有栏目，麦田在 Peanut（@PeanutPair）保存普通 X 草稿并读回。适用于已完成的 AI 稿件。',
  inputs: ['manuscript'], outputs: ['postId', 'preparationId', 'state', 'reviewText'],
  inputSpecs: [{ name: 'manuscript', type: 'string', required: true, source: 'any', description: '完整的纯文字定稿' }],
  outputSpecs: ['postId', 'preparationId', 'state'].map(name => ({ name, type: 'string', required: true, description: '' }))
    .concat([{ name: 'reviewText', type: 'string', required: true, description: '微信通知文字：「任务 · 栏目」、标题、草稿箱链接' }])
}, {
  id: 'maitian.x-history', name: '麦田 · 读取 X 发帖与草稿',
  description: '用麦田默认 X 账号的专用浏览器读取近期可见已发帖及原生草稿摘要，附账号和覆盖范围。仅用于选题查重。',
  inputs: [], outputs: ['evidence'], inputSpecs: [],
  outputSpecs: [{ name: 'evidence', type: 'json', required: true, description: '本轮实际可见的 X 已发和草稿查重资料' }]
}, {
  id: 'workbench.copy-review', name: '文案检查与标题盲测',
  description: '检查定稿并仅凭标题判断读者、做法和收获，返回检查回执。交付节点接在此节点下游时，才会受检查结果约束。',
  inputs: ['submission'], outputs: ['proof'],
  inputSpecs: [{ name: 'submission', type: 'json', required: true, source: 'any', description: '拟交付稿件，至少包含 title 和 content' }],
  outputSpecs: [{ name: 'proof', type: 'json', required: true, description: '实际文案检查和标题盲测通过回执' }]
}, {
  id:'workbench.news-wire',name:'AI 新闻取材',
  description:'读取指定的过去 24 小时 AI 新闻，返回有时间证据的事件候选、查重资料及采集缺口。',
  inputs:[],inputSpecs:[],outputs:['candidates','recentlyWritten','window','issues'],
  outputSpecs:[{name:'candidates',type:'json',required:true,description:'候选事件：标题、来源列表、原文链接、时间、正文摘要'},
    {name:'recentlyWritten',type:'json',required:true,description:'近三天已确认发布的新闻标题及简报小标题'},
    {name:'window',type:'json',required:true,description:'覆盖区间：from 包含，until 不含，均为带时区的 ISO 时间'},
    {name:'issues',type:'json',required:true,description:'抓取失败或发布时间未核实的独立条目和原因'}]
}, {
  id:'workbench.github-daily-delivery',name:'读取并交付 GitHub 日榜',
  description:'按官方日榜生成稿件，在同一节点按已有栏目权限交付并核验。手动运行仅预览。',
  inputs:[],inputSpecs:[],outputs:['state','postId','reviewText','reviewKey'],
  outputSpecs:['state','postId','reviewText','reviewKey'].map(name=>({name,type:'string',required:true,description:''}))
}];

// Full entries, including the plugin manifest, for the executor.
export function studioToolEntries() {
  const { tools } = loadToolPlugins();
  const seen = new Set(builtinTools.map(tool => tool.id));
  const builtins=builtinTools.filter(tool=>tool.id!=='workbench.github-daily-delivery' || ['editorial.github-daily','editorial.deliver'].every(id=>tools.some(t=>t.id===id)));
  return [...builtins, ...tools.filter(tool => !seen.has(tool.id) && seen.add(tool.id))];
}

// Public contracts for the editor, Egg Bot and the API.
export function studioTools() {
  return studioToolEntries().map(({ spec, loaded, digest, ...tool }) => tool);
}

export function requiredInputNames(toolId, names) {
  const specs = toolId ? studioToolEntries().find(tool => tool.id === toolId)?.inputSpecs : [];
  return names.filter(name => specs?.find(spec => spec.name === name)?.required !== false);
}

// What each registered plugin says about itself (manifest description plus a short README excerpt),
// so Egg Bot can understand a project from its own documents instead of from rules built into the prompt.
// The plugin's own RULES.md goes in whole: it must be read before using the plugin's tools.
export function studioPluginGuides() {
  const seen = new Set(), guides = [];
  for (const { loaded } of loadToolPlugins().tools) {
    const { manifest, packageRoot } = loaded;
    if (seen.has(manifest.id)) continue;
    seen.add(manifest.id);
    const readme = manifest.package.files.find(file => /^readme(\.\w+)?$/i.test(file.split(/[\\/]/).pop()));
    const text = file => { try { return readFileSync(path.resolve(packageRoot, file), 'utf8'); } catch { return ''; } };
    const excerpt = readme ? text(readme).slice(0, 1500) : '';
    const rules = pluginRulesFile(manifest) ? text(pluginRulesFile(manifest)).trim() : '';
    guides.push({ pluginId: manifest.id, name: manifest.name, version: manifest.version,
      description: String(manifest.description ?? '').slice(0, 600), ...(excerpt && { readmeExcerpt: excerpt }), ...(rules && { rules }) });
  }
  return guides;
}

export function toolPluginStatus() {
  const { plugins, errors } = loadToolPlugins();
  return { plugins, errors };
}

export function studioTool(id) {
  const tool = studioToolEntries().find(item => item.id === id);
  if (!tool) throw Error('工作台没有登记此执行工具：' + id);
  return tool;
}
