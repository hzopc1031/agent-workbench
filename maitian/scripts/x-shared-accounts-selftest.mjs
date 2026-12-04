// Isolated public registrations, database and injected browser. No platform access.
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-shared-'));
process.env.MAITIAN_HOME=folder;process.env.MAITIAN_DB=path.join(folder,'hub.db');process.env.MAITIAN_LOCAL_SKILLS=path.join(folder,'skills');process.env.PUBLISH_SKILL_DATA=path.join(folder,'dedicated');
const registry=path.join(folder,'skills/x-publish/accounts.json');fs.mkdirSync(path.dirname(registry),{recursive:true});
const registrations={accounts:{work:{dataDir:'work',port:9336,expectedHandle:'WorkDemo'},everyday:{dataDir:'everyday',port:9337,expectedHandle:'LifeDemo'}}};fs.writeFileSync(registry,JSON.stringify(registrations));
const {db}=await import('../src/l1-store.mjs');
const {initXAccounts,createXAccount,connectXAccount,xAccountConfig,resolveXRecord,listXAccounts}=await import('../src/x-accounts.mjs');
const {sharedXRoute}=await import('../src/x-shared-routes.mjs');const {withSharedXBrowser}=await import('../src/x-shared-browser.mjs');
const {browserSettings}=await import('../src/l1-browser.mjs');const {loginX}=await import('../src/l1-x.mjs');const {withSharedCommentPage}=await import('../src/x-comment-executor.mjs');
const config={xHandle:'WorkDemo',l1:{x:{browserExecution:true}},publishPrep:{x:{browserExecution:true}}};
initXAccounts(db);const slot=createXAccount(db,{label:'生活账户'}),route=sharedXRoute('everyday');
const makeDriver=()=>({launch:async input=>{assert.equal(input.port,9337);assert.equal(input.profile,route.profile);return {pid:321,reused:true};},verifyBrowserProfile:async()=>({pids:[321],profile:route.profile})});
function makeConnection(handle='LifeDemo',login=false){
 const commands=[];let opened=false;return {pid:321,commands,closed:false,close(){this.closed=true;},async send(method,params){commands.push([method,params]);
  if(method==='Target.createTarget'){opened=true;return {targetId:'own'};}
  if(method==='Target.getTargets')return {targetInfos:opened?[{targetId:'own'}]:[]};
  if(method==='Target.closeTarget'){assert.equal(params.targetId,'own');opened=false;return {success:true};}
  if(method==='Target.attachToTarget')return {sessionId:'own-session'};
  if(method==='Runtime.evaluate')return {result:{value:{handle,url:'https://x.com/home',login}}};return {};
 }};
}
for(const [handle,login] of [['OtherUser',false],[null,true],[null,false]]){
 const c=makeConnection(handle,login);let invoked=false;
 await assert.rejects(withSharedXBrowser(route,async()=>{invoked=true;},{driver:makeDriver(),connect:async()=>c,wait:async()=>{}}),/账号不符|登录已失效|未确认/);
 assert.equal(invoked,false);assert.equal(c.closed,true);assert.ok(c.commands.some(([m])=>m==='Target.closeTarget'));assert.ok(!c.commands.some(([m])=>m==='Browser.close'));
}
const c=makeConnection();await withSharedXBrowser(route,async(page,connection)=>{assert.equal(connection.pid,321);assert.equal(resolveXRecord(db,config,slot.id).handle,null);connectXAccount(db,config,slot.id,route.key,'LifeDemo');},{driver:makeDriver(),connect:async()=>c,wait:async()=>{}});
assert.equal(c.closed,true);assert.equal(c.commands.filter(([m])=>m==='Target.closeTarget').length,1);
const linked=resolveXRecord(db,config,slot.id);assert.equal(linked.profile,route.profile);assert.equal(linked.port,9337);assert.equal(linked.id,slot.id);assert.equal(linked.handle,'LifeDemo');
const stored=db.prepare('SELECT * FROM x_accounts WHERE id=?').get(slot.id);assert.equal(stored.profile,slot.profile,'original isolated profile retained, no credential copy');
const scoped=xAccountConfig(config,slot.id,db);assert.equal(scoped._sharedXRoute.key,'everyday');assert.equal(scoped.publishPrep.x.browserPort,9337);assert.equal(browserSettings(scoped,'x').shared,true);
const {prepCapabilities,createPrepService}=await import('../src/publish-prep.mjs');assert.equal(prepCapabilities(scoped).x.browserEnabled,true);
let publishedInput;const prep=createPrepService({db,home:folder,root:folder,config,canUseXAccount:id=>id===slot.id,runX:async input=>{publishedInput=input;return {submitted:true,url:'https://x.com/LifeDemo/status/123456'};}});
const post=prep.create({platform:'x',accountId:slot.id,content:'隔离共享账户路由验收',source:{project:'isolated',column:'AI工具分享',runId:'shared'}});
prep.start(post.id,'publish',undefined,undefined,slot.id);await new Promise(r=>setImmediate(r));assert.equal(prep.get(post.id).state,'published');assert.equal(publishedInput.account,'LifeDemo');assert.equal(publishedInput.port,9337);assert.equal(publishedInput.profile,route.profile);
let reused=false;await loginX(scoped,{manualLogin:true,withBrowser:async(c,fn)=>{reused=true;assert.equal(c._sharedXRoute.key,'everyday');return fn({evaluate:async()=>({handle:'LifeDemo',url:'https://x.com/home'})});}});assert.equal(reused,true);
const duplicate=createXAccount(db,{label:'duplicate'});assert.throws(()=>connectXAccount(db,config,duplicate.id,'everyday','LifeDemo'),/已经在另一/);assert.throws(()=>connectXAccount(db,config,slot.id,'work','WorkDemo'),/不可切换/);assert.throws(()=>connectXAccount(db,config,'default','work','LifeDemo'),/证明/);
connectXAccount(db,config,'default','work','WorkDemo');assert.equal(xAccountConfig(config,'default',db)._sharedXRoute.key,'work');assert.equal(listXAccounts(db,config).length,3);
const d=makeDriver();d.listAccounts=()=>({accounts:{arbitrary:{...route,expectedHandle:'LifeDemo'}}});
const commentConnection=makeConnection();
await withSharedCommentPage({account:'LifeDemo'},{profile:route.profile,port:9337},async()=>{},d,{connect:async()=>commentConnection,wait:async()=>{}});
assert.equal(commentConnection.commands.filter(([m])=>m==='Target.closeTarget').length,1);
const before=db.prepare('SELECT * FROM x_account_connections ORDER BY account_id').all();registrations.accounts.everyday.port=9338;fs.writeFileSync(registry,JSON.stringify(registrations));assert.throws(()=>resolveXRecord(db,config,slot.id),/公开路由发生变化/);assert.deepEqual(db.prepare('SELECT * FROM x_account_connections ORDER BY account_id').all(),before);
assert.throws(()=>connectXAccount(db,config,slot.id,'everyday','LifeDemo',route),/核验后公开X路由发生变化/);
db.close();console.log('SHARED ACCOUNTS PASS: public registration, wrong/unlogged/unknown identity blocks before binding, stable IDs and original profiles retained, both shared routes persisted, duplicate/switch/tamper rejection, login/collection/publish routing, 9337 comments and owned-tab-only cleanup. Offline injected browser.');
