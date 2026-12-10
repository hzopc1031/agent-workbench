// Temporary SQLite and fully injected browser execution. Never visits X or sends comments.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {commentComposer} from '../src/x-comment-dom.mjs';
import {xPageExpression} from '../src/x-rendered-text.mjs';

{
 const visible={getClientRects:()=>[{}]};
 const menu={...visible,innerText:'@WorkDemo'};
 let article;
 const body={innerText:'target',contains:()=>false,querySelectorAll:()=>[],closest:()=>article};
 const author={pathname:'/other',innerText:'@other',closest:()=>article};
 const link={origin:'https://x.com',pathname:'/other/status/200',innerText:'1秒',closest:()=>article};
 article={querySelectorAll:selector=>selector.includes('whitespace-pre-wrap')?[body]:selector.startsWith('a[href^=')?[author]:selector==='a[href*="/status/"]'?[link]:[]};
 let clicks=0;
 const button={...visible,innerText:'回复',disabled:false,getAttribute:()=>null,click(){clicks++;}};
 const form={querySelectorAll:selector=>selector==='button'?[button]:[]};
 const editor={...visible,value:'',getAttribute:()=> '发布你的回复',closest:selector=>selector==='article'?article:form,
  focus(){document.activeElement=editor;}};
 let modal=false;
 const document={querySelector:selector=>selector.includes('账号菜单')?menu:null,querySelectorAll:selector=>
  selector==='main article form textarea'?[editor]:selector.includes('alertdialog')&&modal?[visible]:[]};
 const globals={document,location:new URL('https://x.com/other/status/200'),getComputedStyle:()=>({visibility:'visible'})};
 const run=(action,target={id:'200',handle:'other',content:'target'})=>
  vm.runInNewContext(xPageExpression(commentComposer,['200','other','WorkDemo','exact body',action,target]),globals);
 assert.equal(run('focus'),true);
 editor.value='exact body';
 assert.equal(run('read').ready,true);
 assert.equal(run('submit',{content:'changed target'}),null);
 globals.location=new URL('https://x.com/other/status/201');
 assert.equal(run('submit'),null);
 globals.location=new URL('https://x.com/other/status/200');
 link.pathname='/other/status/201';
 assert.equal(run('submit'),null);
 link.pathname='/other/status/200';
 modal=true;
 assert.equal(run('submit'),null);
 modal=false;
 assert.equal(run('focus'),null,'preserve an existing reply');
 assert.equal(clicks,0);
 assert.equal(run('submit'),true);
 assert.equal(clicks,1);
}
const home=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-comments-'));
process.env.MAITIAN_HOME=home;process.env.MAITIAN_CONFIG=path.join(home,'config.json');
fs.writeFileSync(process.env.MAITIAN_CONFIG,'{}');
const {createCommentService,normalizeComment,commentUrl}=await import('../src/comment-service.mjs');
const {executeXComment,verifyCommentContext}=await import('../src/x-comment-executor.mjs');
const {createCommentsHttp}=await import('../src/comments-http.mjs');
const {createXAccount,bindXAccount,initXAccounts}=await import('../src/x-accounts.mjs');
const {commentPage}=await import('../src/web/comment-page.js');
const db=new DatabaseSync(path.join(home,'comments.db')),config={xHandle:'WorkDemo',publishPrep:{x:{browserExecution:true}},l1:{x:{browserExecution:true}}};
initXAccounts(db);const extra=createXAccount(db,{label:'旅行账户'});bindXAccount(db,extra.id,'TravelDemo',config.xHandle);
const actor={runtime:'codex',sessionId:'offline-comment-test'},other={runtime:'dsh',sessionId:'offline-second-agent'};
let externalBusy=true,signed=true,calls=[],mode='success',verificationMode='bad';
const options={db,config,home,canUseAccount:()=>signed,isExternalBusy:()=>externalBusy,verify:async(r,ctx)=>{
 assert.equal(service.busy(),true);assert.equal(ctx.url,'https://x.com/workdemo/status/9999');
 return {verified:true,account:r.account,content:verificationMode==='bad'?'wrong':r.content,url:ctx.url,rootId:r.root.id,parentId:r.target.id,verifiedAt:new Date().toISOString()};
},execute:async(r,ctx)=>{
 calls.push(r.id);ctx.onStage('checking_target');
 if(mode==='before')throw Object.assign(Error('target unavailable'),{safeBeforeSubmit:true});
 await ctx.beforeSubmit();if(mode==='after')throw Error('response lost');
 return {verified:true,account:mode==='wrong'?'WrongUser':r.account,content:r.content,url:`https://x.com/${r.account}/status/${1000+calls.length}`,rootId:r.root.id,parentId:r.target.id,verifiedAt:new Date().toISOString()};
}};
let service=createCommentService(options);
const input=(requestId,content='离线评论正文',accountId='default')=>({platform:'x',accountId,rootUrl:'https://x.com/Author/status/100',targetUrl:'https://x.com/Other/status/200',content,requestId,column:'AI工具分享'});
try{
 for(const url of ['http://x.com/a/status/1','https://x.com/a/status/1?token=x','https://x.com/a/status/1#x','https://evil.test/a/status/1','https://x.com:443/a/status/1','file:///a','https://u:p@x.com/a/status/1'])assert.throws(()=>commentUrl(url));
 assert.throws(()=>normalizeComment({...input('bad'),accountId:undefined},config,db),/明确选择/);
 assert.throws(()=>normalizeComment({...input('bad'),submit:true},config,db),/不接受/);
 assert.throws(()=>normalizeComment({...input('bad'),rootUrl:'https://x.com/Author/status/200'},config,db),/作者不一致/);
 assert.throws(()=>service.enqueue(input('bad'),undefined));signed=false;assert.throws(()=>service.enqueue(input('loggedout'),actor),/登录/);signed=true;
 assert.throws(()=>service.enqueue({...input('no-column'),column:undefined},actor),{code:'COLUMN_REQUIRED'});
 assert.throws(()=>service.enqueue({...input('bad-column'),column:'任意自造栏目'},actor),/栏目/);
 const past={...input('expired'),submitBy:'2000-01-01T00:00:00.000Z'};
 assert.throws(()=>service.enqueue(past,actor),{code:'COMMENT_EXPIRED'});
 assert.throws(()=>service.enqueue({...past,submitBy:'invalid'},actor),{code:'INVALID_INPUT'});
 const first=service.enqueue(input('one'),actor),same=service.enqueue(input('one'),other),alias=service.enqueue(input('two'),other);
 assert.equal(first.id,same.id);assert.equal(first.id,alias.id);assert.equal(alias.actor.runtime,'codex');assert.equal(alias.deduplicated,true);assert.equal(calls.length,0);
 assert.equal(first.columnId,'ai-tools');assert.equal(first.column,'AI工具分享');
 assert.throws(()=>service.enqueue(input('two','different'),actor),/requestId/);
 const second=service.enqueue(input('other-account','离线评论正文',extra.id),actor);assert.notEqual(second.id,first.id);
 externalBusy=false;await service.drain();await service.drain();assert.equal(service.get(first.id).state,'sent');assert.equal(service.get(second.id).state,'sent');assert.equal(calls.length,2);
 assert.throws(()=>service.resume(first.id,actor),/禁止重跑/);
 externalBusy=true;const failed=service.enqueue(input('safe-retry','未提交失败样本'),actor);mode='before';externalBusy=false;await service.drain();assert.equal(service.get(failed.id).state,'failed');
 mode='success';service.resume(failed.id,other);await nextTurn();assert.equal(service.get(failed.id).state,'sent');assert.equal(service.get(failed.id).attempts.length,2);
 externalBusy=true;const unknown=service.enqueue(input('unknown','提交后失联样本'),actor);mode='after';externalBusy=false;await service.drain();assert.equal(service.get(unknown.id).state,'unknown');assert.equal(service.get(unknown.id).mayHaveSent,true);
 const count=calls.length;assert.equal(service.enqueue(input('unknown-new-id','提交后失联样本'),other).id,unknown.id);assert.equal(calls.length,count);assert.throws(()=>service.resume(unknown.id,actor));
 externalBusy=true;const wrong=service.enqueue(input('wrong','错误作者回执'),actor);mode='wrong';externalBusy=false;await service.drain();assert.equal(service.get(wrong.id).state,'unknown');
 const oldInput={...input('legacy','旧版评论'),column:undefined};
 const oldData=normalizeComment(oldInput,config,db),oldId=randomUUID();
 const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
 const oldHash=hash({...oldData,requestId:undefined});
 const oldRecord={...oldData,id:oldId,state:'sent',payloadHash:oldHash,actor,attempts:[{state:'sent'}]};
 db.prepare('INSERT INTO comment_jobs VALUES (?,?,?,?)').run(oldId,hash([oldData.account.toLowerCase(),oldData.target.id,oldData.content]),'sent',JSON.stringify(oldRecord));
 db.prepare('INSERT INTO comment_requests VALUES (?,?,?,?,?,?)').run('default',oldInput.requestId,oldId,oldHash,JSON.stringify(actor),new Date().toISOString());
 assert.equal(service.list({columnId:'unassigned',state:'sent',accountId:'default'}).records[0].id,oldId);
 assert.equal(service.enqueue(oldInput,actor).id,oldId);
 const edited=service.setColumn(oldId,'AI热点新闻');
 assert.equal(edited.columnId,'ai-news');assert.equal(edited.state,'sent');assert.equal(edited.payloadHash,oldHash);assert.deepEqual(edited.attempts,oldRecord.attempts);
 assert.equal(service.enqueue(oldInput,actor).id,oldId,'editing metadata preserves the original request');
 assert.equal(service.list({columnId:'ai-news',state:'sent',accountId:'default'}).total,1);
 assert.equal(service.list({columnId:'ai-news',state:'unknown',accountId:'default'}).total,0);
 assert.equal(service.list({columnId:'unassigned'}).total,0);
 assert.throws(()=>service.list({columnId:'invalid'}),{code:'INVALID_INPUT'});
 externalBusy=true;const cancelled=service.enqueue(input('cancel','取消样本'),actor);service.cancel(cancelled.id);assert.equal(service.get(cancelled.id).state,'cancelled');assert.throws(()=>service.cancel(first.id));
 const queued=service.enqueue(input('restart','重启前排队样本'),actor);
 const interrupted=service.enqueue(input('interrupted','重启前执行样本'),actor),raw=service.get(interrupted.id);raw.state='running';raw.submissionIntentAt=new Date().toISOString();raw.mayHaveSent=true;
 db.prepare('UPDATE comment_jobs SET state=?,record=? WHERE id=?').run(raw.state,JSON.stringify(raw),raw.id);
 service=createCommentService(options);assert.equal(service.get(queued.id).state,'paused');assert.equal(service.get(interrupted.id).state,'unknown');assert.equal(calls.length,count+1);
 assert.equal(service.list({accountId:extra.id}).total,1);assert.throws(()=>service.list({limit:1000}));assert.throws(()=>service.list({state:'fake'}));
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const html=commentPage(esc,service.list());assert.match(html,/原帖/);assert.match(html,/直接回复的评论/);assert.match(html,/查看发出的评论/);assert.match(html,/codex|Codex/);assert.match(html,/结果未知/);
 // HTTP layer rejects unsafe inputs and maintains the original task ID.
 const send=(res,status,data,type='application/json')=>{res.writeHead(status,{'content-type':type});res.end(type.startsWith('application/json')?JSON.stringify(data):data);};
 const route=createCommentsHttp({service,home,accounts:()=>[{id:'default',handle:'WorkDemo'}],send});
 const server=http.createServer((req,res)=>route(req,res,new URL(req.url,'http://localhost')).catch(e=>{res.writeHead(500);res.end(e.message);}));server.listen(0,'127.0.0.1');await once(server,'listening');
 try{
  const base='http://127.0.0.1:'+server.address().port;
  const request=async(p,body,headers={})=>{const r=await fetch(base+p,{...(body?{method:'POST',body:JSON.stringify(body)}:{}),headers:{...(body?{'content-type':'application/json',origin:base}:{}),...headers}});return {status:r.status,data:await r.json()};};
  const contract=(await request('/api/comments/contract')).data;
  assert.equal(contract.enqueueMeansSend,true);assert.equal(contract.version,2);assert.ok(contract.columns.some(c=>c.id==='ai-tools'));
  assert.equal((await request('/api/comments',{type:'enqueue',input:input('http'),actor},{origin:'https://evil.test'})).status,403);
  assert.equal((await request('/api/comments/contract',null,{'x-forwarded-for':'127.0.0.1'})).status,403);
  assert.equal((await request('/api/comments',{type:'enqueue',input:input('http'),actor,command:'no'})).status,400);
  const accepted=await request('/api/comments',{type:'enqueue',input:input('http','HTTP队列样本'),actor});assert.equal(accepted.status,202);
  const id=accepted.data.record.id;assert.equal((await request('/api/comments/record?id='+id)).data.record.id,id);
  assert.equal((await request('/api/comments',{type:'set-column',id,column:'AI实战详解'})).data.record.columnId,'ai-practice');
  assert.equal((await request('/api/comments?state=queued&columnId=ai-practice')).data.total,1);
  assert.equal((await request('/api/comments',{type:'cancel',id})).data.record.state,'cancelled');
  assert.equal((await request('/api/comments',{type:'resume',id:unknown.id,actor})).status,409);
  assert.equal((await request('/api/comments',{type:'verify',id:unknown.id,url:'https://x.com/Other/status/9999',actor})).status,400);
  assert.equal((await request('/api/comments',{type:'verify',id:unknown.id,url:'https://x.com/WorkDemo/status/9999',actor})).status,409,'busy read-only proof is not launched');
  assert.equal((await request('/api/comments/shot?id='+id+'&name=../../config')).status,400);
 }finally{await new Promise(r=>server.close(r));}
 externalBusy=false;const executionsBefore=calls.length,attemptsBefore=service.get(unknown.id).attempts;
 await service.verify(unknown.id,'https://x.com/WorkDemo/status/9999',other);assert.equal(service.get(unknown.id).state,'unknown');assert.equal(service.get(unknown.id).verificationChecks.at(-1).verified,false);
 verificationMode='good';const reconciled=await service.verify(unknown.id,'https://x.com/WorkDemo/status/9999',other);assert.equal(reconciled.state,'sent');assert.equal(reconciled.actor.runtime,'codex');assert.deepEqual(reconciled.attempts,attemptsBefore);assert.equal(reconciled.verificationChecks.length,2);assert.equal(calls.length,executionsBefore);assert.equal(reconciled.mayHaveSent,true);assert.throws(()=>service.resume(unknown.id,actor));
 await service.verify(unknown.id,reconciled.url,other);assert.equal(service.get(unknown.id).verificationChecks.length,2,'same sent proof is idempotent');
 // Browser orchestration is injected: verify one submit and exact root/parent/new reply.
 const task={...normalizeComment(input('flow','浏览器流程正文'),config,db),id:'fixture',startedAt:new Date().toISOString()};
 const card=(url,content='public context')=>({...commentUrl(url),content,createdAt:new Date().toISOString()});
 const root=card(task.root.url),parent=card(task.target.url),reply=card('https://x.com/WorkDemo/status/999',task.content);
 let submits=0,intents=0,typed='',currentUrl='',opened=false,afterSubmit=false,identityHandle=task.account,readers=0,readerUrl='',targetReads=0,rootVisible=true,proofReads=0,candidateSaved=false;
 const reader={goto:async url=>{readerUrl=url;},screenshot:async()=>{},evaluate:async fn=>{
  if(fn.name==='visibleXIdentity')return {handle:identityHandle,url:readerUrl,login:false};
  if(fn.name==='commentPageView'){proofReads++;return {url:readerUrl,cards:proofReads<3?[reply]:[root,parent,reply],toastUrls:[]};}
  assert.fail('Readonly proof must not open/type/submit');
 }};
 const page={withReadOnlyPage:async fn=>{assert.equal(candidateSaved,true);assert.equal(reader.type,undefined);readers++;return fn(reader);},goto:async url=>{assert.equal(afterSubmit,false,'Never navigate submitted composer');currentUrl=url;},type:async text=>{typed=text;},screenshot:async()=>{},evaluate:async(fn,...args)=>{
  if(fn.name==='visibleXIdentity')return {handle:identityHandle,url:currentUrl,login:false};
  if(fn.name==='commentPageView'){
   targetReads++;
   return {url:currentUrl,cards:rootVisible&&targetReads>2?[root,parent,...(afterSubmit?[reply]:[])]:[parent],toastUrls:afterSubmit?[reply.url]:[]};
  }
  if(fn.name==='openCommentTarget'){assert.equal(targetReads,3);opened=true;return true;}
  if(fn.name==='commentComposer'){assert.equal(opened,true);assert.equal(args[5].id,parent.id);assert.equal(args[5].content,parent.content);const action=args[4];if(action==='focus')return true;if(action==='submit'){assert.equal(typed,task.content);submits++;afterSubmit=true;return true;}return {ready:typed===task.content};}
  throw Error('Unexpected DOM function '+fn.name);
 }};
 const opts={config,db,withPage:async(r,c,fn)=>fn(page),wait:async()=>{}};
 const ctx={folder:home,beforeSubmit:()=>{intents++;},onStage:()=>{},onCandidate:url=>{assert.equal(url,reply.url.toLowerCase());candidateSaved=true;}};
 const proof=await executeXComment(task,ctx,opts);assert.equal(proof.verified,true);assert.equal(proof.parentId,'200');assert.equal(proof.rootId,'100');assert.equal(submits,1);assert.equal(intents,1);assert.equal(readers,1);assert.equal(proofReads,3,'wait for complete ancestors, not just reply');
 afterSubmit=false;rootVisible=false;opened=false;
 await assert.rejects(executeXComment(task,ctx,opts),/原帖关系/);assert.equal(opened,false);assert.equal(submits,1);assert.equal(intents,1);
 afterSubmit=false;identityHandle='OtherAccount';await assert.rejects(executeXComment(task,ctx,opts),/账户不符/);assert.equal(submits,1);
 assert.throws(()=>verifyCommentContext({url:reply.url,cards:[root,reply]},task,reply.url),/直接回复/);
 assert.throws(()=>verifyCommentContext({url:task.target.url,cards:[parent]},task),/原帖关系/);
 assert.throws(()=>verifyCommentContext({url:reply.url,cards:[root,parent,{...reply,content:'wrong'}]},task,reply.url),/全文/);
 console.log('COMMENTS PASS: required column, legacy compatibility, metadata-only editing, combined API filters, persistent queue, dedup, unknown locks, safe same-ID resume/history, HTTP guards, single simulated submit and receipt verification. No platform actions.');
}finally{db.close();}
