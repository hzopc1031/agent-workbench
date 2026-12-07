// Prepare the manifest for the specific local columns. Registration stays an explicit operator action.
import { fileURLToPath } from 'node:url';
import { existsSync,readFileSync,writeFileSync,mkdirSync } from 'node:fs';
import path from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
const file='.local/editorial/plugin.json';
const replyFile='.local/x-reply-round.json';

// p 是本机栏目登记，reply 是回复候选配置（没有就不带该工具）。导出供测试核对输入定义与实现、流程连线是否一致。
export function columnManifest(p, reply) {
  if (!p.length || p.some(v=>!path.isAbsolute(v.jobs))) throw Error('先配置本机栏目及投递目录');
  const manifest={schemaVersion:1,id:'editorial',name:'麦田栏目交稿',version:'1.0.0',package:{root:'../..',files:[
    file,'src/maitian-column.mjs','src/maitian-draft-reader.mjs','src/maitian-public-reader.mjs','src/x-links.mjs','src/github-daily.mjs',
    'maitian/src/x-publication-text.mjs',
    'src/x-reply-reader.mjs','scripts/column-tool.mjs','.local/maitian-columns.json']},
    env:['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','NO_PROXY','NODE_USE_ENV_PROXY','MAITIAN_ORIGIN','MAITIAN_REPO'],
    command:{program:process.execPath,args:['${packageRoot}/scripts/column-tool.mjs'],cwd:'${packageRoot}'},
    tools:[{id:'editorial.deliver',name:'麦田 · 栏目交稿',description:'按此工作流在本机登记的账号、栏目和定时权限投递并核验。手动画布只预览。',
      timeoutMs:300000,sideEffect:'external-write',supportsReceiptReadback:true,inputs:[
        {name:'submission',type:'json',required:true,description:'完整定稿对象，title、content（含原始来源链接）、author、sourceUrls（原始网址数组）、format（post 或 article）、images（本轮已获准的图片绝对路径数组）、reviewOnly（本篇只审稿时为 true）。有核实的 X 来源原帖时，可附 sourceReply：{url, conversationId, draft}，url 同时纳入 sourceUrls，conversationId 来自真实 X 读取，draft 为简短拟回复。需图片时不得默默删减。'},
        // 必须与 deliverColumn 的「没有 decision 或 approved 都放行」一致：写稿流程只连 submission，写必填会让所有存稿节点报缺少输入。
        {name:'decision',type:'string',required:false,description:'经独立核验时填 approved，未通过整步返回 nothing 或 blocked；不接则按放行处理。'}],
      outputs:[...['state','postId'].map(name=>({name,type:'string',required:true})),
        {name:'reviewText',type:'string',required:true,description:'核验后的 X 草稿箱入口及稿件开头。有合格 X 来源原帖时附预填回复。'},
        {name:'reviewKey',type:'string',required:true,description:'按草稿固定编号去重的通知键。'}],
      permissions:{write:[...new Set(p.map(v=>v.jobs))],read:[...new Set(p.flatMap(v=>[v.jobs,v.activationFile,...v.checkFiles,...(v.weightModule?[v.weightModule]:[])]))],
        network:{hosts:['127.0.0.1:8787','127.0.0.1:9336','x.com','t.co']},spawn:[]}},
      {id:'editorial.github-daily',name:'读取 GitHub 今日热榜',description:'读取 GitHub 官方 Trending 日榜，按榜单顺序保留前十项并生成中文介绍，定时档附四张信息卡。',
        // 取榜 2 秒左右，模型写前十介绍实测约 200 秒（内部上限 180 秒），再加渲染；50 秒会在模型写完前把进程杀掉。
        timeoutMs:300000,sideEffect:'none',inputs:[],outputs:[{name:'submission',type:'json',required:true},{name:'decision',type:'string',required:true}],
        permissions:{read:[],write:[],spawn:[],network:{hosts:['github.com']}}}]};
  if (reply) {
    if (!path.isAbsolute(reply.database)) throw Error('回复通知记录须指定本地绝对路径');
    manifest.env.push('USERPROFILE','APPDATA','LOCALAPPDATA','CODEX_HOME',
      'AGENT_DESK_TOOL_PLUGINS','AGENT_DESK_TOOL_LOGS','AGENT_WORKBENCH_ORIGIN');
    manifest.package.files.push(replyFile, '.local/editorial/reply-round.mjs');
    manifest.tools.push({id:'editorial.x-reply-round',name:'筛选 X 原帖并生成微信回复链接',
      acceptsSkills:true,
      description:'从已配置的三个公开帖子分类里筛合格原帖并生成拟回复；缺哪一栏就只发其余栏，三栏全缺才不发。正常定时把本轮选中的链接合成一条微信；手动仅预览。',
      timeoutMs:420000,sideEffect:'external-write',inputs:[],outputs:[{name:'state',type:'string',required:true},{name:'noticeId',type:'string',required:true}],
      permissions:{read:[path.join(root,replyFile)],write:[reply.database],spawn:['本机 CLI','专用 X 浏览器','已绑定 ClawBot 工具'],
        network:{hosts:['x.com','127.0.0.1:9336','127.0.0.1:8787','ilinkai.weixin.qq.com','is.gd']}}});
  }
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const p=Object.values(JSON.parse(readFileSync(path.join(root,'.local/maitian-columns.json'),'utf8')));
  const reply=existsSync(path.join(root,replyFile)) ? JSON.parse(readFileSync(path.join(root,replyFile),'utf8')) : null;
  mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
  writeFileSync(path.join(root,file),JSON.stringify(columnManifest(p, reply),null,2)+'\n');
  console.log(file);
}
