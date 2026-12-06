import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { columnCopyWeight, deliverColumn } from '../src/maitian-column.mjs';
function setup(t, mode, postId = 'P') {
  const jobs = mkdtempSync(path.join(os.tmpdir(),'studio-column-'));
  t.after(()=>rmSync(jobs,{recursive:true,force:true}));
  const activationFile = path.join(jobs,'active.json'), history = path.join(jobs,'history.json');
  writeFileSync(activationFile,'{"active":true}'); writeFileSync(history,'{"runs":[]}');
  const at = '2026-06-01T08:00:00.000Z', rule = '定时';
  const policies = { w:{ nodeId:'end', rule, mode, handle:'demo', column:'专栏', jobs, activationFile, times:['16:00'],
    timezone:'Asia/Shanghai', keyPrefix:'', slotPrefix:'column:', checkFiles:[history] } };
  const placement = { workflowId:'w',nodeId:'end',terminal:true,schedule:{ at,rule } };
  const submission = { title:'样稿', content:'原稿 https://example.org/one', sourceUrls:['https://example.org/one'], author:'作者', images:[],reviewOnly:false,format:'post' };
  let post; const writes = [];
  async function request(route,b) {
    if (route === 'contract') return { columns:[{name:'专栏'}],xPublishAccounts:[{id:'default',handle:'demo'}],fillModes:['publish','draft'],publishPlatforms:['x'] };
    if (route === 'status') return { rows:[] };
    if (!b) return { post };
    writes.push(b);
    if (b.type === 'create') {
      post = { id:postId, accountId:'default', note:b.note,column:b.column,master:b.input,editions:{x:{...b.input,state:'prepared'}} };
    } else if (b.type === 'check') {
      Object.assign(post.editions.x,{preparationId:'A',record:{id:'A'}}); return {post,validation:{ok:true}};
    } else if (b.type === 'fill') {
      const x = post.editions.x;
      x.state = b.mode === 'draft' ? 'draft_saved':'published';
      x.record = {id:'A', url:'https://x.com/demo/status/123',evidence:b.mode === 'draft' ? {savedAsDraft:true,submitted:false,imageCount:0} : {submitted:true,publicVerified:true}};
    }
    return { post };
  }
  return { opts:{ inputs:{submission,decision:'approved'},placement,policies,request,now:()=>Date.parse(at),runId:'qa'},writes,history,jobs,post:()=>post };
}
for(const mode of ['publish','draft']) test('定时栏目按已有权限交稿并按原 ID 去重 '+mode,async t=>{
  const f=setup(t,mode);
  const first=await deliverColumn(f.opts), again=await deliverColumn(f.opts);
  assert.deepEqual(first,again);
  assert.deepEqual(f.writes.map(x=>x.type),['create','check','fill']);
  assert.equal(f.writes.at(-1).mode,mode);
  assert.equal(JSON.parse(readFileSync(f.history)).runs.length,1);
});
test('正式投递与画布预览采用同一栏目正文计权上限', async t => {
  const f = setup(t, 'draft');
  const { opts } = f;
  const weightModule = path.join(f.jobs, 'weight.mjs');
  writeFileSync(weightModule, 'export const xWeightedCount = content => [...content].length;');
  Object.assign(opts.policies.w, { weightModule, maxWeight: 1 });
  const content = opts.inputs.submission.content;
  const weight = await columnCopyWeight('w', content, opts.policies);
  assert.deepEqual(weight, { value: [...content].length, limit: 1 });
  await assert.rejects(deliverColumn(opts), /X 正文计权限制/);
  await assert.rejects(deliverColumn({ ...opts, placement: { ...opts.placement, schedule: null } }), /X 正文计权限制/);
  const readback = await deliverColumn({ ...opts, placement: { ...opts.placement, reconcileOnly: true } });
  assert.equal(readback.fields.state, 'not_attempted');
  assert.deepEqual(f.writes, []);
});
test('交稿 HTTP 超时后只读回同一稿件的回执', async t => {
  const f = setup(t, 'publish');
  const request = async (route, body) => {
    const result = await f.opts.request(route, body);
    if (body?.type === 'fill') throw new DOMException('本机等待超时', 'TimeoutError');
    return result;
  };
  const result = await deliverColumn({ ...f.opts, request });
  assert.equal(result.fields.state, 'published');
  assert.deepEqual(f.writes.map(call => call.type), ['create', 'check', 'fill']);
});
test('核验入箱后发送 X 草稿箱与来源原帖短链、预填回复短链，按稿件编号去重',async t=>{
  const id='0a672973-8ab6-4e4d-9ab4-ef5ff985cdb7';
  const f=setup(t,'draft',id);
  const site='https://review.example.test:80';
  f.opts.policies.w.reviewOrigin=site;
  const sourceUrl='https://x.com/original/status/2030771823151853938';
  const reply='原帖中的对照实验很有意思。';
  f.opts.inputs.submission.sourceUrls.push(sourceUrl);
  f.opts.inputs.submission.sourceReply={url:sourceUrl,conversationId:'2030771823151853938',draft:reply};
  const made=[];
  const short=async url=>{ made.push(url); return 'https://is.gd/s'+made.length; };
  const result=await deliverColumn({...f.opts,short});
  assert.equal(result.fields.state,'awaiting-user-review');
  assert.equal(result.fields.reviewKey,'x-draft:'+id);
  const [taskLine, titleLine, draftsUrl, postLine, replyLine] = result.fields.reviewText.split('\n');
  assert.equal(taskLine, '专栏');
  assert.match(titleLine, /^原稿/);
  assert.equal(draftsUrl, 'https://x.com/compose/post/unsent/drafts');
  assert.equal(postLine, '原帖 https://is.gd/s1');
  assert.equal(replyLine, '回复 https://is.gd/s2');
  assert.equal(made[0], sourceUrl);
  const intent = new URL(made[1]);
  assert.equal(intent.origin + intent.pathname, 'https://x.com/intent/tweet');
  assert.equal(intent.searchParams.get('in_reply_to'),'2030771823151853938');
  assert.equal(intent.searchParams.get('text'),reply);
  assert.ok(!result.fields.reviewText.includes(site));
  assert.equal(f.writes.at(-1).mode,'draft');
  assert.equal(JSON.parse(readFileSync(f.history)).runs[0].reviewUrl,'https://x.com/compose/post/unsent/drafts');
  f.opts.policies.w.mode='publish';
  await assert.rejects(deliverColumn(f.opts),/只允许存草稿/);
  assert.equal(f.writes.filter(w=>w.type==='fill').length,1);
});
test('非 X 来源及引用到的评论不生成回复地址，仍交付已核验的草稿', async t=>{
  for (const source of [null, { url:'https://x.com/reviewer/status/2030777122223173639', conversationId:'2030771823151853938', draft:'回复内容' }]) {
    const f=setup(t,'draft');
    f.opts.policies.w.reviewOrigin='https://review.example.test';
    if (source) f.opts.inputs.submission.sourceUrls.push(source.url);
    f.opts.inputs.submission.sourceReply=source;
    const result=await deliverColumn(f.opts);
    assert.match(result.fields.reviewText,/专栏/);
    assert.doesNotMatch(result.fields.reviewText,/回复|intent/);
  }
});
test('草稿新标签复核失败时保留原回执，后续核实不重新存稿', async t=>{
  const f=setup(t,'draft');
  f.opts.policies.w.reviewOrigin='https://review.example.test';
  f.opts.policies.w.verifyDraftRetention=true;
  await assert.rejects(deliverColumn({...f.opts,verifyRetention:async()=>{ throw Error('草稿列表空'); }}),/草稿列表空。仅核查原稿/);
  assert.equal(JSON.parse(readFileSync(f.history)).runs[0].status,'draft-retention-unverified');
  const result=await deliverColumn({...f.opts,verifyRetention:async({account})=>({account,retained:true})});
  assert.equal(result.fields.state,'awaiting-user-review');
  assert.match(result.fields.reviewText,/专栏/);
  assert.equal(f.writes.filter(w=>w.type==='fill').length,1);
});
test('每日榜单可以复用官方来源，同日不重复发布', async t=>{
  const f=setup(t,'publish');
  f.opts.policies.w.recurringSources=true;
  writeFileSync(f.history,JSON.stringify({runs:[{sourceUrl:f.opts.inputs.submission.sourceUrls[0],textSha256:'older',runKey:'2026-05-31/16:00'}]}));
  const result=await deliverColumn(f.opts);
  assert.equal(result.fields.state,'published');
  assert.equal(result.fields.reviewText,'');
  await deliverColumn(f.opts);
  assert.equal(f.writes.filter(w=>w.type==='fill').length,1);
});
test('手动运行预览，错误的节点、审核和重复来源都不会外发', async t=>{
  const f=setup(t,'publish'), o=f.opts;
  assert.equal((await deliverColumn({...o,placement:{...o.placement,schedule:null}})).fields.state,'preview');
  for(const placement of [{...o.placement,nodeId:'other'},{...o.placement,terminal:false}])
    await assert.rejects(deliverColumn({...o,placement}));
  await assert.rejects(deliverColumn({...o,inputs:{...o.inputs,decision:'no'}}));
  writeFileSync(f.history,JSON.stringify({runs:[{sourceUrl:o.inputs.submission.sourceUrls[0]}]}));
  await assert.rejects(deliverColumn(o),/历史/); assert.equal(f.writes.length,0);
});

test('定时规则名与时段由工作台决定，麦田只按调度信息交付', async t=>{
  const f=setup(t,'publish'), o=f.opts;
  const out=await deliverColumn({...o,placement:{...o.placement,
    schedule:{...o.placement.schedule,rule:'别的规则名',at:'2026-12-04T12:00:00.000Z'}}});
  assert.equal(out.fields.state,'published');
});
test('单篇要求审稿降为草稿，Article 不降为普通帖', async t=>{
  const f=setup(t,'publish');
  await assert.rejects(deliverColumn({...f.opts,inputs:{...f.opts.inputs,submission:{...f.opts.inputs.submission,format:'article'}}}),/长文/);
  f.opts.inputs.submission.reviewOnly=true;
  await deliverColumn(f.opts); assert.equal(f.writes.at(-1).mode,'draft');
});
test('发布后可以接已登记的本地记账节点，分支或其他后续工具不会放行', async t => {
  const f = setup(t, 'publish');
  const { placement, policies } = f.opts;
  policies.w.afterDeliveryTool = 'pht.save-draft';
  placement.terminal = false;
  for (const nextTool of [undefined, 'another.tool']) {
    await assert.rejects(deliverColumn({ ...f.opts, placement: { ...placement, nextTool } }), /未登记/);
  }
  assert.equal(f.writes.length, 0);
  const result = await deliverColumn({ ...f.opts, placement: { ...placement, nextTool: 'pht.save-draft' } });
  assert.equal(result.fields.state, 'published');
  assert.equal(f.writes.filter(w => w.type === 'fill').length, 1);
});
test('切换发布模式时已到点的轮次仍按原草稿模式，后续时段直接发布', async t => {
  const before = setup(t, 'publish');
  before.opts.policies.w.publishFrom = '2026-06-01T12:00:00Z';
  assert.equal((await deliverColumn(before.opts)).fields.state, 'awaiting-user-review');
  const after = setup(t, 'publish');
  after.opts.policies.w.publishFrom = '2026-06-01T08:00:00Z';
  assert.equal((await deliverColumn(after.opts)).fields.state, 'published');
});
test('发送结果未知保留原 ID，再次运行只读核对', async t=>{
  const f=setup(t,'publish');
  const request=async (route,b)=>{
    const v=await f.opts.request(route,b);
    if(b?.type==='fill'){v.post.editions.x.state='unknown';throw Error('connection lost');} return v;
  };
  await assert.rejects(deliverColumn({...f.opts,request}),/connection lost/);
  await assert.rejects(deliverColumn({...f.opts,request}),/unknown/);
  assert.equal(f.writes.filter(v=>v.type==='fill').length,1);
});
test('未核对公开原帖不能登记为已发布', async t=>{
  const f=setup(t,'publish');
  const request=async (route,b)=>{
    const v=await f.opts.request(route,b);
    if(b?.type==='fill')v.post.editions.x.record.evidence.publicVerified=false;
    return v;
  };
  await assert.rejects(deliverColumn({...f.opts,request}),/未核实成功/);
  const [item]=JSON.parse(readFileSync(f.history)).runs;
  assert.equal(item.status,'unknown'); assert.equal(item.maitianPostId,'P'); assert.notEqual(item.published,true);
});
test('草稿截断只读重开核验，仍只有一次 fill',async t=>{
  const f=setup(t,'draft'); let reads=0;
  const request=async(route,b)=>{
    const v=await f.opts.request(route,b);
    if(b?.type==='fill')Object.assign(v.post.editions.x,{state:'unknown',record:{id:'A',
      error:'草稿列表未读到唯一全文匹配的记录',operations:[{kind:'draft',state:'unknown'}]}});
    return v;
  };
  const result=await deliverColumn({...f.opts,request,readDraft:async ({account,manuscript,imageCount})=>{
    reads++;assert.equal(manuscript,f.opts.inputs.submission.content);return {account,textMatches:true,imageCount};
  }});
  assert.equal(result.fields.state,'awaiting-user-review');assert.equal(reads,1);assert.equal(f.writes.filter(w=>w.type==='fill').length,1);
});
test('建稿回执丢失后下一时段也不会重投同一来源', async t=>{
  const f=setup(t,'draft'),o=f.opts;
  const request=(route,b)=>{if(b?.type==='create')throw Error('建稿连接中断');return o.request(route,b);};
  await assert.rejects(deliverColumn({...o,request}),/连接中断/);
  o.placement.schedule.at='2026-06-02T08:00:00.000Z'; o.now=()=>Date.parse(o.placement.schedule.at);
  await assert.rejects(deliverColumn(o),/历史/); assert.equal(f.writes.length,0);
});
test('回执恢复不建新稿，仅允许查询已经投递的原编号',async t=>{
 const f=setup(t,'publish'),placement={...f.opts.placement,reconcileOnly:true};
 assert.equal((await deliverColumn({...f.opts,placement})).fields.state,'not_attempted');assert.equal(f.writes.length,0);
 await deliverColumn(f.opts);
 const request=(route,body)=>{assert.equal(body,undefined);return f.opts.request(route);};
 assert.equal((await deliverColumn({...f.opts,request,placement})).fields.state,'published');
});
test('仅全文显示差异时核实发布回执，不重新 fill',async t=>{
 const f=setup(t,'publish'),url='https://x.com/demo/status/123';
 const request=async(route,b)=>{const v=await f.opts.request(route,b);if(b?.type==='fill') Object.assign(v.post.editions.x,{state:'unknown',record:{id:'A',operations:[{kind:'publish'}],
   evidence:{submitted:true,publicVerified:false,candidateUrls:[url],verificationCheck:{issues:['full_text']}}}});return v;};
 const readPublic=async({account,url,imageCount})=>({account,url,imageCount,publicVerified:true});
 assert.equal((await deliverColumn({...f.opts,request,readPublic})).fields.state,'published');
 assert.equal(JSON.parse(readFileSync(f.history)).runs[0].maitianState,'unknown');assert.equal(f.writes.filter(w=>w.type==='fill').length,1);
});
