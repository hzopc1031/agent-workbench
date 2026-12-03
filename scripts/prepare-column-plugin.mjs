// Prepare the manifest for the specific local columns. Registration stays an explicit operator action.
import { fileURLToPath } from 'node:url';
import { readFileSync,writeFileSync,mkdirSync } from 'node:fs';
import path from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const p=Object.values(JSON.parse(readFileSync(path.join(root,'.local/maitian-columns.json'),'utf8')));
if (!p.length || p.some(v=>!path.isAbsolute(v.jobs))) throw Error('先配置本机栏目及投递目录');
const file='.local/editorial/plugin.json';
const manifest={schemaVersion:1,id:'editorial',name:'麦田栏目交稿',version:'1.0.0',package:{root:'../..',files:[
  file,'src/maitian-column.mjs','src/maitian-draft-reader.mjs','src/maitian-public-reader.mjs','src/x-links.mjs','src/github-daily.mjs','scripts/column-tool.mjs','.local/maitian-columns.json']},
  command:{program:process.execPath,args:['${packageRoot}/scripts/column-tool.mjs'],cwd:'${packageRoot}'},
  tools:[{id:'editorial.deliver',name:'麦田 · 栏目交稿',description:'按此工作流在本机登记的账号、栏目和定时权限投递并核验。手动画布只预览。',
    timeoutMs:300000,sideEffect:'external-write',supportsReceiptReadback:true,inputs:[
      {name:'submission',type:'json',required:true,description:'完整定稿对象，title、content（含原始来源链接）、author、sourceUrls（原始网址数组）、format（post 或 article）、images（本轮已获准的图片绝对路径数组）、reviewOnly（本篇只审稿时为 true）。有核实的 X 来源原帖时，可附 sourceReply：{url, conversationId, draft}，url 同时纳入 sourceUrls，conversationId 来自真实 X 读取，draft 为简短拟回复。需图片时不得默默删减。'},
      {name:'decision',type:'string',required:true,description:'经独立核验通过填 approved，未通过整步返回 nothing 或 blocked。'}],
    outputs:[...['state','postId'].map(name=>({name,type:'string',required:true})),
      {name:'reviewText',type:'string',required:true,description:'核验后的 X 草稿箱入口及稿件开头。有合格 X 来源原帖时附预填回复。'},
      {name:'reviewKey',type:'string',required:true,description:'按草稿固定编号去重的通知键。'}],
    permissions:{write:[...new Set(p.map(v=>v.jobs))],read:[...new Set(p.flatMap(v=>[v.jobs,v.activationFile,...v.checkFiles,...(v.weightModule?[v.weightModule]:[])]))],
      network:{hosts:['127.0.0.1:8787','127.0.0.1:9336','x.com','t.co']},spawn:[]}},
    {id:'editorial.github-daily',name:'读取 GitHub 今日热榜',description:'读取 GitHub 官方 Trending 日榜，按榜单顺序保留前三项并生成一条带日期、今日星标与来源的文字稿。',
      timeoutMs:50000,sideEffect:'none',inputs:[],outputs:[{name:'submission',type:'json',required:true},{name:'decision',type:'string',required:true}],
      permissions:{read:[],write:[],spawn:[],network:{hosts:['github.com']}}}]};
mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
writeFileSync(path.join(root,file),JSON.stringify(manifest,null,2)+'\n');
console.log(file);
