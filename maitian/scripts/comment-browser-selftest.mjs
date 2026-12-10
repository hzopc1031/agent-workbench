// Injected browser: prove the startup tab stays resident and only owned operation targets close.
import assert from 'node:assert/strict';
import {withSharedCommentPage} from '../src/x-comment-executor.mjs';

const profile='D:/AIInfra/agent-publish/x/chrome-profile';
const task={account:'WorkDemo'}, route={profile,port:9336};

function fixture({warm=false,pidChange=false,badListener=false,badRoute=false,attachFails=false}={}){
 const targets=new Map([['protected',{targetId:'protected',type:'page',url:'about:blank'}]]);
 const closes=[], navigations=[], launches=[];
 let next=0;
 const browser={
  pid:pidChange?456:123,
  close(){},
  async send(method,params,session){
   if(method==='Target.getTargets')return {targetInfos:[...targets.values()]};
   if(method==='Target.createTarget'){
    const targetId='page-'+ ++next;
    targets.set(targetId,{targetId,type:'page',url:params.url});
    return {targetId};
   }
   if(method==='Target.attachToTarget'){
    if(attachFails)throw Error('attach failed');
    return {sessionId:params.targetId};
   }
   if(method==='Target.closeTarget'){
    assert.notEqual(params.targetId,'protected');
    closes.push(params.targetId);
    targets.delete(params.targetId);
    return {success:true};
   }
   if(method==='Page.navigate'){navigations.push([session,params.url]);return {};}
   assert.ok(['Page.enable','Runtime.enable'].includes(method),method+' is outside this read-only test');
   return {};
  },
 };
 const driver={
  listAccounts:()=>({accounts:{work:{...route,expectedHandle:badRoute?'Wrong':'WorkDemo',proxy:'http://127.0.0.1:12334'}}}),
  async launch(input){
   assert.equal(input.profile,profile);
   assert.match(input.startUrl,/^file:\/\/\/.*\/maitian-x-startup-[0-9a-f-]+\.html$/);
   launches.push(input.startUrl);
   if(badListener)throw Error('profile mismatch on occupied port');
   if(!warm)targets.set('startup',{targetId:'startup',type:'page',url:input.startUrl});
   return {pid:123,reused:warm};
  },
  async verifyBrowserProfile(){return {pids:[123],listening:true,profile};},
 };
 return {targets,closes,navigations,launches,run:fn=>withSharedCommentPage(task,route,fn,driver,{connect:async()=>browser,wait:async()=>{}})};
}
for(const warm of [false,true]){
 const f=fixture({warm});
 const result=await f.run(async page=>{
  await page.goto('https://x.com/home');
  await page.withReadOnlyPage(async reader=>{
   assert.equal(reader.type,undefined);
   await reader.goto('https://x.com/WorkDemo/status/999');
  });
  return 'checked';
 });
 assert.equal(result,'checked');
 assert.equal(f.launches.length,1);
 const source='page-1',reader='page-2';
 assert.deepEqual(f.navigations.map(([id])=>id),warm?[source,reader]:['startup',source,reader]);
 assert.deepEqual(f.closes,[reader,source]);
 assert.deepEqual([...f.targets.keys()],warm?['protected']:['protected','startup']);
}
for(const options of [{badListener:true},{pidChange:true},{attachFails:true},{warm:true,attachFails:true}]){
 const f=fixture(options);
 await assert.rejects(f.run(async()=>assert.fail('Guard should reject before operation')),e=>e.code==='X_BROWSER_UNAVAILABLE');
 assert.deepEqual(f.closes,options.attachFails&&options.warm?['page-1']:[]);
}
const bad=fixture({badRoute:true});
await assert.rejects(bad.run(async()=>assert.fail()),e=>e.code==='X_BROWSER_ROUTE_MISMATCH');
assert.equal(bad.launches.length,0);
const failed=fixture({warm:true});
await assert.rejects(failed.run(async()=>{throw Object.assign(Error('identity mismatch'),{code:'ACCOUNT_MISMATCH'});}),e=>e.code==='ACCOUNT_MISMATCH');
assert.deepEqual(failed.closes,['page-1']);
console.log('COMMENT BROWSER PASS: exact routes and PID, resident startup tab preserved, separate owned editor and reader cleaned up. No platform action.');
