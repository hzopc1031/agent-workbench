// First-party offline acceptance: no Chrome, network, real config or submission.
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {confirmXPublication,publicationMatches,xStatusUrl} from '../src/x-publication-proof.mjs';
import {fillXEditor,openXDraftSavePrompt} from '../src/x-draft-editor.mjs';
import {xPublishResumeAfter,xDraftResumeAfter} from '../src/prep-owner.mjs';
import {xDraftList} from '../src/x-draft-list.mjs';
import {xPageExpression} from '../src/x-rendered-text.mjs';
import vm from 'node:vm';

{
 const error='没有找到当前 X 编辑器的草稿保存入口';
 const op={kind:'draft',state:'unknown',startedAt:'2026-01-01T00:00:00Z',finishedAt:'2026-01-01T00:00:10Z'};
 const r={platform:'x',kind:'draft',state:'unknown',error,evidence:{editorClosed:true},operations:[op]};
 const editor={stage:'save-draft',error,at:'2026-01-01T00:00:01Z',finishedAt:'2026-01-01T00:00:09Z',
   submitted:false,draftSaved:false,editorClosed:true};
 assert.equal(xDraftResumeAfter(r,editor),op.finishedAt);
 for(const patch of [{draftSaveIntentAt:op.finishedAt},{draftEntry:'close-button'},{submitted:true},{draftSaved:true},
   {editorClosed:false},{at:'2025-01-01T00:00:00Z'},{error:'unknown'}])
   assert.equal(xDraftResumeAfter(r,{...editor,...patch}),undefined);
 for(const patch of [{state:'draft_saved'},{kind:'publish'},{operations:[op,op]},{operations:[]}])
   assert.equal(xDraftResumeAfter({...r,...patch},editor),undefined);
 assert.equal(xPublishResumeAfter(r),undefined);
}

{
 const clicks=[];
 const button=(name,innerText='')=>({innerText,disabled:false,getClientRects:()=>[{}],closest:()=>null,
  getAttribute:k=>k==='aria-label'&&name==='close'?'关闭':null,matches:()=>name==='close',click:()=>clicks.push(name)});
 const drafts=button('drafts','草稿'),close=button('close'),post=button('post','发帖');
 const composer={querySelectorAll:()=>[drafts,close,post]};
 const editor={tagName:'TEXTAREA',getClientRects:()=>[{}],closest:()=>composer};
 const globals={location:new URL('https://x.com/compose/post'),getComputedStyle:()=>({visibility:'visible'}),
  document:{querySelectorAll:()=>[editor]}};
 const open=images=>vm.runInNewContext(xPageExpression(openXDraftSavePrompt,['fixture',images]),globals);
 assert.equal(open(1),'drafts-button');
 assert.equal(open(0),'close-button');
 editor.tagName='DIV';
 assert.equal(open(1),'close-button');
 const tip={...close,closest:selector=>selector==='[data-testid="tooltip-content"]'?{}:null,click:()=>assert.fail('closed tooltip')};
 composer.querySelectorAll=()=>[drafts,tip,close,post];
 assert.equal(open(0),'close-button');
 composer.querySelectorAll=()=>[drafts,tip,post];
 assert.equal(open(0),false);
 editor.tagName='TEXTAREA';drafts.disabled=true;
 assert.equal(open(1),false);
 assert.deepEqual(clicks,['drafts','close','close','close']);
}

{
 const createRow=innerText=>{
  const body={innerText,getClientRects:()=>[{}],querySelectorAll:()=>[]};
  const button={getClientRects:()=>[{}],scrollIntoView(){},getBoundingClientRect:()=>({x:10,y:20,width:100,height:50}),contains:n=>n===button};
  const row={matches:s=>s==='li',getClientRects:()=>[{}],querySelector:s=>s.startsWith(':scope')?button:body};
  return {row,button};
 };
 const text='Exact draft body\n\nWith a second paragraph.';
 const first=createRow(text), similar=createRow('Exact draft body\n\nWith another paragraph.');
 let rows=[first.row,similar.row];
 const dialog={getClientRects:()=>[{}],querySelector:s=>s.startsWith('a[')?{}:null,querySelectorAll:()=>rows,innerText:''};
 const globals={location:new URL('https://x.com/compose/post/unsent/drafts'),getComputedStyle:()=>({visibility:'visible'}),
  document:{querySelectorAll:()=>[dialog],elementFromPoint:()=>first.button}};
 const read=(...args)=>JSON.parse(JSON.stringify(vm.runInNewContext(xPageExpression(xDraftList,args),globals)));
 assert.deepEqual(read(text,true),{matches:1,rows:2,previewLength:text.length,point:{x:60,y:45}});
 assert.deepEqual(read('Exact draft body',true),{matches:0,rows:2});
 rows.push(createRow(text).row);
 assert.deepEqual(read(text,true),{matches:2,rows:3});
 assert.equal(read().rows.length,3);
}
import {watchXBeforeUnload} from '../src/x-owned-target.mjs';
import {DatabaseSync} from 'node:sqlite';import {createPrepService} from '../src/publish-prep.mjs';
import {writePreparationLink} from '../src/l1-inspect.mjs';
const stamp=new Date().toISOString(),expected={account:'Example',text:'完整正文\n第二段',imageCount:0,submissionIntentAt:stamp,beforeIds:['old']};
const card={id:'123456',url:'https://x.com/Example/status/123456',author:'Example',permalinkAuthor:'Example',text:expected.text,imageCount:0,createdAt:stamp,repost:false,reply:false};
assert.equal(xStatusUrl('https://x.com/home','Example'),null);assert.equal(xStatusUrl('https://evil.test/Example/status/123','Example'),null);assert.equal(xStatusUrl('/Other/status/123','Example'),null);
assert.equal(xStatusUrl('/Example/status/123?s=20','Example').url,'https://x.com/Example/status/123');assert.equal(xStatusUrl('/i/status/123','Example').id,'123');
assert.equal(publicationMatches([card],expected).length,1);
for(const wrong of [{author:'Other'},{permalinkAuthor:'Other'},{text:'相似正文'},{imageCount:1},{createdAt:'2020-01-01T00:00:00Z'},{createdAt:'2099-01-01T00:00:00Z'},{reply:true},{repost:true},{id:'old',url:'https://x.com/Example/status/old'}])assert.equal(publicationMatches([{...card,...wrong}],expected).length,0);
function readerFixture({deleted=false,wrong=false,ambiguous=false,cleanupFail=false}={}){
 let url='about:blank',closed=0;const visits=[];return {visits,get closed(){return closed;},reader:{goto:async value=>{url=value;visits.push(value);},identity:async()=>({handle:wrong?'Other':'Example',url}),cards:async()=>deleted?[]:ambiguous?[card,{...card,id:'654321',url:'https://x.com/Example/status/654321'}]:[card],close:async()=>{closed++;if(cleanupFail)throw Error('cleanup failed');},screenshot:async()=>{}}};
}
for(const mode of ['toast-link','no-link','no-toast','cleanup-failure']){
 const f=readerFixture({cleanupFail:mode==='cleanup-failure'}),states=[];let polls=0;
 const receipt=await confirmXPublication({expected,sourceSignal:async()=>{polls++;return {url:'https://x.com/home',success:mode!=='no-toast',message:'Your post was sent',links:mode==='toast-link'?[card.url]:[]};},openReader:async()=>f.reader,onEvidence:s=>states.push(s),wait:async()=>{},rounds:4});
 assert.equal(receipt.url,card.url);assert.equal(receipt.publicVerified,true);assert.equal(f.closed,1);assert.ok(f.visits.includes(card.url));
 if(mode==='no-link')assert.equal(f.visits[0],'https://x.com/Example');
 if(mode==='cleanup-failure')assert.equal(states.at(-1).readerCleanupFailed,true);
 assert.ok(polls<=4);
}
for(const mode of ['deleted','wrong','ambiguous']){
 const f=readerFixture({deleted:mode==='deleted',wrong:mode==='wrong',ambiguous:mode==='ambiguous'}),states=[];
 await assert.rejects(confirmXPublication({expected,sourceSignal:async()=>({url:'https://x.com/home',success:true,message:'Your post was sent',links:[]}),openReader:async()=>f.reader,onEvidence:s=>states.push(s),wait:async()=>{},rounds:3}),/未核实|账户不符|无法唯一/);
 assert.equal(f.closed,1);assert.ok(states.some(s=>s.submitted===true));assert.equal(states.at(-1).publicVerified,false);
}
const longExpected={...expected,text:'这是用于核验长帖预览的完整内容。'.repeat(40)},longCard={...card,text:'这是用于核验长帖预览的完整内容。'.repeat(40)};let longUrl='';
const longProof=await confirmXPublication({expected:longExpected,sourceSignal:async()=>({url:'https://x.com/home',success:true,message:'Your post was sent',links:[]}),openReader:async()=>({goto:async url=>{longUrl=url;},identity:async()=>({handle:'Example',url:longUrl}),cards:async()=>[{...longCard,text:longUrl.includes('/status/')?longExpected.text:longExpected.text.slice(0,90)+'…'}],close:async()=>{}}),wait:async()=>{},rounds:3});assert.equal(longProof.url,card.url);
{
 const wanted={...longExpected,imageCount:4};
 let url='',refreshes=0,revealed=0;
 const result=await confirmXPublication({expected:wanted,sourceSignal:async()=>({url:'https://x.com/home',success:false,links:[]}),
  openReader:async()=>({goto:async value=>{url=value;},identity:async()=>({handle:'Example',url}),
   refresh:async()=>{assert.equal(url,'https://x.com/Example');refreshes++;},
   cards:async()=>url==='https://x.com/Example'
    ?refreshes?[{...longCard,text:wanted.text.slice(0,90)+'…',imageCount:0,truncated:true}]:[]
    :[{...longCard,imageCount:revealed?4:3}],
   revealMedia:async value=>{assert.equal(value,card.url);revealed++;},close:async()=>{}}),
  wait:async()=>{},rounds:15});
 assert.equal(result.url,card.url);
 assert.equal(result.imageCount,4);
 assert.equal(refreshes,1);
 assert.equal(revealed,1);
}
// 图片帖渲染慢：预算随图片数增加，前几轮图片还没出来不算没发出去。
{
 const imgExpected={...expected,imageCount:2},imgCard={...card,imageCount:2};
 let roundsSeen=0;
 const imgProof=await confirmXPublication({expected:imgExpected,sourceSignal:async()=>({url:'https://x.com/home',success:true,message:'Your post was sent',links:[card.url]}),
  openReader:async()=>({goto:async()=>{},identity:async()=>({handle:'Example',url:card.url}),
   cards:async()=>{roundsSeen++;return roundsSeen<8?[{...imgCard,imageCount:0}]:[imgCard];},close:async()=>{}}),
  wait:async()=>{},rounds:4});
 assert.equal(imgProof.imageCount,2);assert.ok(roundsSeen>=8);
}
const fullUrl='https://example.org/research/very-long-paper-title',shortUrl='https://t.co/abcDEF',visible='example.org/research/very-lo…';
for(const correct of [true,false]){
 let expanded=false,shownUrl='',resolves=0,closed=false;
 const states=[], wanted={...longExpected,text:longExpected.text+'\n'+fullUrl};
 const action=confirmXPublication({expected:wanted,sourceSignal:async()=>({url:'https://x.com/home',success:true,links:[card.url]}),
  openReader:async()=>({goto:async url=>{shownUrl=url;},identity:async()=>({handle:'Example',url:shownUrl}),
   cards:async()=>[{...longCard,truncated:!expanded,text:expanded?longExpected.text+'\n'+visible:longExpected.text.slice(0,80)+'…',links:[{href:shortUrl,label:visible}]}],
   expand:async url=>{assert.equal(url,card.url);assert.equal(expanded,false);expanded=true;return true;},close:async()=>{closed=true;}}),
  wait:async()=>{},rounds:4,resolveShortLink:async href=>{assert.equal(href,shortUrl);resolves++;return correct?fullUrl:'https://example.org/different';},onEvidence:s=>states.push(s)});
 if(correct)assert.equal((await action).url,card.url);
 else {await assert.rejects(action,/未核实/);assert.deepEqual(states.at(-1).verificationCheck.issues,['full_text']);}
 assert.equal(resolves,1);assert.ok(expanded&&closed);
}
{
 const otherUrl='https://example.org/research/second-article',otherShort='https://t.co/otherPost';
 const source={...expected,text:'第一条 '+fullUrl+'\n第二条 '+otherUrl};
 const linkList=[{href:shortUrl,label:visible},{href:otherShort,label:visible}];
 const observed={...card,text:'第一条 '+visible+'\n第二条 '+visible,links:linkList};
 const output=await confirmXPublication({expected:source,sourceSignal:async()=>({success:true,links:[card.url]}),
  openReader:async()=>({goto:async()=>{},identity:async()=>({handle:'Example',url:card.url}),cards:async()=>[observed],
   tokens:async()=>[{t:'第一条 '},{href:shortUrl},{t:'\n第二条 '},{href:otherShort}],close:async()=>{}}),
  resolveShortLink:async href=>href===shortUrl?fullUrl:otherUrl,rounds:2,wait:async()=>{}});
 assert.equal(output.publicVerified,true);
}
const dialogs=watchXBeforeUnload(),handled=[];
dialogs.observe({method:'Page.javascriptDialogOpening',sessionId:'ours',params:{type:'beforeunload'}});
dialogs.observe({method:'Page.javascriptDialogOpening',sessionId:'other',params:{type:'confirm'}});
const sendDialog=async(...args)=>handled.push(args);
assert.equal(await dialogs.accept(sendDialog,'other'),false);assert.equal(await dialogs.accept(sendDialog,'unrelated'),false);
assert.equal(await dialogs.accept(sendDialog,'ours'),true);assert.deepEqual(handled,[['Page.handleJavaScriptDialog',{accept:true},'ours']]);
// Exercise the actual editor boundary: one submit click, separate reader/session,
// no navigation of the editor, owned windows close on either outcome.
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6WQAAAABJRU5ErkJggg==','base64');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-publish-proof-'));
function fakeBrowser(deleted,{draft=false,failCleanup=false}={}){
  const events=[];let created=0,typed=false,readerUrl='about:blank',clicks=0,readinessChecks=0,editorClosed=false,readerClosed=false,broughtToFront=0;
  return {events,get clicks(){return clicks;},get readinessChecks(){return readinessChecks;},get broughtToFront(){return broughtToFront;},pid:123,close(){events.push(['disconnect']);},async send(method,p={},session){
  events.push([method,p,session]);
  if(method==='SystemInfo.getProcessInfo')return {processInfo:[{type:'browser',id:123}]};
  if(method==='Target.getTargets')return {targetInfos:[
   {targetId:'old',type:'page',url:'https://x.com/home'},
   ...(created&&!editorClosed?[{targetId:'editor',type:'page',url:'https://x.com/compose/post'}]:[]),
   ...(created>1&&!readerClosed?[{targetId:'reader',type:'page',url:readerUrl}]:[]),
  ]};
  if(method==='Target.createTarget'){if(created===1)assert.notEqual(p.background,true,'核验页不能开在后台标签：X 在看不见的页面里不渲染图片');return {targetId:++created===1?'editor':'reader'};}
  if(method==='Target.attachToTarget')return {sessionId:p.targetId+'-session'};
  if(method==='Target.closeTarget'){
   assert.ok(['reader','editor'].includes(p.targetId),'never close an old window');
   if(p.targetId==='editor'){
    if(failCleanup)return {success:false};
    editorClosed=true;
   }else readerClosed=true;
   return {success:true};
  }
  if(method==='Page.enable'||method==='Runtime.enable')return {};
  if(method==='Input.insertText'){assert.equal(session,'editor-session');assert.equal(p.text,expected.text);typed=true;return {};}
  if(method==='Page.captureScreenshot')return {data:png.toString('base64')};
  if(method==='Page.bringToFront'){assert.equal(session,'reader-session','只有核验页需要置到最前');broughtToFront++;return {};}
  if(method==='Page.navigate'){assert.equal(session,'reader-session','never navigate the submit editor');readerUrl=p.url;return {};}
  if(method==='Input.dispatchMouseEvent'){
   assert.equal(session,'reader-session');
   if(p.type==='mouseReleased')readerUrl=readerUrl.endsWith('/unsent/drafts')?'https://x.com/compose/post':'https://x.com/compose/post/unsent/drafts';
   return {};
  }
  if(method==='Runtime.evaluate'){
   const e=p.expression;let value;
   if(e.includes('function visibleXIdentity('))value={handle:'Example',url:session==='reader-session'?readerUrl:'https://x.com/compose/post'};
   else if(e.includes('function editorView('))value=draft&&clicks&&session==='editor-session'?null:e.includes('"focus"')?true:{empty:!typed,ready:typed,textMatches:typed,imageCount:0,clip:{x:0,y:0,width:300,height:300}};
   else if(e.includes('function xPublishedCards('))value=session==='editor-session'||deleted?[]:[{...card,createdAt:new Date().toISOString()}];
   else if(e.includes('function xSubmissionSignal('))value={url:'https://x.com/home',success:true,message:'Your post was sent. You have 1 hour to make any edits.',links:[]};
   else if(draft&&session==='reader-session')value={matches:1,point:{x:30,y:40},previewLength:expected.text.length};
   else if(draft&&e.includes('function openXDraftSavePrompt('))value='close-button';
   else if(draft&&e.includes('discard-only')){if(e.includes('...[true]'))clicks++;value=true;}
   else if(e.includes('function clickXPublish(')){
    const evidence=JSON.parse(fs.readFileSync(path.join(root,deleted?'deleted':'success','x-editor.json')));
    if(e.endsWith(',false]);})()')){
     assert.equal(evidence.submissionIntentAt,undefined);
     value=++readinessChecks>2;
    }else{
     assert.ok(e.endsWith(',true]);})()'));
     assert.ok(readinessChecks>2);
     assert.equal(evidence.mayHaveSent,true);
     assert.ok(evidence.submissionIntentAt);
     clicks++;
     value=true;
    }
   }
   else assert.fail('unexpected browser evaluation');return {result:{value}};
  }
  assert.fail('Unexpected operation '+method);
 }};
}
for(const deleted of [false,true]){
 const folder=path.join(root,deleted?'deleted':'success');fs.mkdirSync(folder);const browser=fakeBrowser(deleted),input={account:'Example',profile:'D:/fixture/agent-publish/x/chrome-profile',job:{submit:false,content:expected.text,images:[]},folder};
 const action=fillXEditor(input,async()=>browser,{publish:true,waitHuman:async()=>{},publicationWait:async()=>{},publicationRounds:3});
 if(deleted)await assert.rejects(action,e=>e.publicationEvidence?.submitted===true&&e.publicationEvidence?.publicVerified===false&&e.xCleanup?.editorClosed===true&&e.xCleanup?.readerClosed===true);
 else {const receipt=await action;assert.equal(receipt.url,card.url);assert.equal(receipt.publicVerified,true);assert.equal(receipt.editorClosed,true);assert.equal(receipt.readerClosed,true);assert.ok(browser.broughtToFront>=1,'核验页每次打开都要置到最前，X 才加载图片');}
 assert.equal(browser.clicks,1);
 assert.equal(browser.readinessChecks,3);
 assert.deepEqual(browser.events.filter(([m])=>m==='Target.closeTarget').map(([,p])=>p.targetId),['reader','editor']);
 assert.ok(!browser.events.some(([m])=>m==='Browser.close'));
 const evidence=JSON.parse(fs.readFileSync(path.join(folder,'x-editor.json')));assert.equal(evidence.submitted,true);assert.equal(evidence.mayHaveSent,true);assert.ok(!evidence.publishToast);assert.equal(evidence.publicVerified,!deleted);
}
for(const failCleanup of [false,true]){
 const folder=path.join(root,failCleanup?'draft-cleanup-failed':'draft-saved');fs.mkdirSync(folder);
 const browser=fakeBrowser(false,{draft:true,failCleanup});
 const input={account:'Example',profile:'D:/fixture/agent-publish/x/chrome-profile',job:{submit:false,content:expected.text,images:[]},folder};
 const result=await fillXEditor(input,async()=>browser,{saveDraft:true,waitHuman:async()=>{}});
 assert.equal(browser.clicks,1);
 assert.equal(result.draftSaved,true,'cleanup error must not rewrite a verified save');
 assert.equal(result.editorClosed,!failCleanup);
 assert.deepEqual(browser.events.filter(([m])=>m==='Target.closeTarget').map(([,p])=>p.targetId),['reader','editor']);
 const evidence=JSON.parse(fs.readFileSync(path.join(folder,'x-editor.json')));
 assert.equal(evidence.editorClosed,!failCleanup);
}
const earlyFolder=path.join(root,'early-failure');fs.mkdirSync(earlyFolder);
const early=fakeBrowser(false),earlySend=early.send;
early.send=(method,...args)=>method==='Target.attachToTarget'?Promise.reject(Error('editor attach failed')):earlySend(method,...args);
await assert.rejects(fillXEditor({account:'Example',profile:'D:/fixture/agent-publish/x/chrome-profile',job:{submit:false,content:expected.text,images:[]},folder:earlyFolder},async()=>early,{publish:true}),e=>e.xCleanup?.editorClosed===true);
assert.deepEqual(early.events.filter(([m])=>m==='Target.closeTarget').map(([,p])=>p.targetId),['editor']);
const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT)');
const service=createPrepService({db,home:root,root,config:{xHandle:'Example',publishPrep:{x:{browserExecution:true,browserProfile:'D:/fixture/agent-publish/x/chrome-profile'}}},canUseXAccount:()=>true,runX:async()=>{throw Object.assign(Error('公开结果未核实'),{publicationEvidence:{submitted:true,mayHaveSent:true,submissionIntentAt:stamp,platformFeedback:{message:'Your post was sent',observedAt:stamp},candidateUrls:[],publicVerified:false}});}});
const pending=service.create({platform:'x',content:'offline evidence propagation'});service.start(pending.id,'publish',undefined,undefined,'default');await new Promise(r=>setImmediate(r));const receipt=service.get(pending.id);assert.equal(receipt.state,'unknown');assert.equal(receipt.evidence.submitted,true);assert.equal(receipt.evidence.publicVerified,false);assert.match(receipt.note,/已收到平台发送提示/);assert.throws(()=>service.start(pending.id,'publish',undefined,undefined,'default'),/核对|重跑/);
assert.equal(xPublishResumeAfter(receipt),undefined);
assert.throws(()=>service.start(pending.id,'publish',undefined,undefined,'default',receipt.operations.at(-1).finishedAt),/回执已变更/);

let calls=0;
const resumeService=createPrepService({db,home:root,root,config:{xHandle:'Example',publishPrep:{x:{browserExecution:true,browserProfile:'D:/fixture/agent-publish/x/chrome-profile'}}},canUseXAccount:()=>true,
  runX:async()=>{
    if (++calls===1) throw Object.assign(Error('没有点发帖'),{publicationEvidence:{submitted:false,mayHaveSent:false,publicVerified:false},xCleanup:{editorClosed:true}});
    return {submitted:true,publicVerified:true,url:card.url};
  }});
const resumable=resumeService.create({platform:'x',content:'offline original to resume'});
resumeService.start(resumable.id,'publish',undefined,undefined,'default');
await new Promise(r=>setImmediate(r));
let previous=resumeService.get(resumable.id);
assert.equal(previous.state,'failed');
assert.match(previous.note,/未提交/);
// The old release persisted identical evidence under unknown.
previous.state=previous.operations.at(-1).state='unknown';
db.prepare('UPDATE publish_preparations SET record=? WHERE id=?').run(JSON.stringify(previous),previous.id);
const resumeAfter=xPublishResumeAfter(previous);
assert.ok(resumeAfter);
assert.throws(()=>resumeService.start(resumable.id,'publish',undefined,undefined,'default','old'),/回执已变更/);
assert.throws(()=>resumeService.start(resumable.id,'publish',undefined,undefined,'default'),/重跑/);
assert.equal(resumeService.start(resumable.id,'publish',undefined,undefined,'default',resumeAfter).state,'running');
assert.throws(()=>resumeService.start(resumable.id,'publish',undefined,undefined,'default',resumeAfter),/在运行/);
await new Promise(r=>setImmediate(r));
const resumed=resumeService.get(resumable.id);
assert.equal(resumed.state,'published');
assert.equal(resumed.operations.length,2);
assert.equal(resumed.operations[0].finishedAt,resumeAfter);
assert.equal(resumed.operations[0].evidence.submitted,false);
assert.equal(resumed.operations[1].state,'published');
assert.equal(calls,2);

const blockedBrowser=fakeBrowser(false);
const originalSend=blockedBrowser.send;
blockedBrowser.send=(method,...args)=>method==='Target.getTargets'
 ?Promise.resolve({targetInfos:[{targetId:'existing-editor',type:'page',url:'https://x.com/compose/post'}]})
 :originalSend(method,...args);
const blockedService=createPrepService({db,home:root,root,config:{xHandle:'Example',publishPrep:{x:{browserExecution:true,browserProfile:'D:/fixture/agent-publish/x/chrome-profile'}}},canUseXAccount:()=>true,
 runX:(input,_,opts)=>fillXEditor(input,async()=>blockedBrowser,opts)});
const blocked=blockedService.create({platform:'x',content:'offline editor occupied guard'});
blockedService.start(blocked.id,'publish',undefined,undefined,'default');
await new Promise(r=>setImmediate(r));
const stopped=blockedService.get(blocked.id);
assert.equal(stopped.state,'failed');
assert.equal(stopped.code,'X_EDITOR_OCCUPIED');
assert.deepEqual(stopped.evidence,{stage:'verify-browser',submitted:false,mayHaveSent:false});
assert.ok(!blockedBrowser.events.some(([method])=>['Target.createTarget','Target.closeTarget','Input.insertText'].includes(method)));
assert.throws(()=>blockedService.start(blocked.id,'publish',undefined,undefined,'default'),/核对|重跑/);
db.exec('CREATE TABLE logs(ts TEXT,episode_id TEXT,platform TEXT,action TEXT,result TEXT)');const beforeOps=JSON.stringify(receipt.operations);
const proof={ok:true,platform:'x',account:'Example',url:card.url,checkedAt:new Date().toISOString(),publicVerified:true};assert.throws(()=>writePreparationLink(db,pending.id,{...proof,account:'Other'}),/账号不符|账户不一致/);assert.equal(service.get(pending.id).state,'unknown');
writePreparationLink(db,pending.id,proof);const reconciled=service.get(pending.id);assert.equal(reconciled.state,'published');assert.equal(reconciled.evidence.publicVerified,true);assert.equal(JSON.stringify(reconciled.operations),beforeOps);assert.equal(reconciled.readOnlyVerifications[0].priorState,'unknown');assert.match(reconciled.readOnlyVerifications[0].priorError,/公开结果/);assert.match(reconciled.note,/本系统已提交X/);assert.equal(reconciled.error,undefined);db.close();
console.log('PUBLICATION PROOF PASS: toast link and no-link profile fallback; exact author/full text/media/time; old/reply/wrong/ambiguous/deleted rejection; intent and feedback persist; actual editor single click; separate read-only target; cleanup failure does not erase verified proof. Offline only.');
