// Controlled failure paths only. Real hidden-tab acceptance is recorded separately.
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import vm from 'node:vm';import assert from 'node:assert/strict';
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-collect-progress-'));
process.env.MAITIAN_HOME=folder;process.env.MAITIAN_DB=path.join(folder,'hub.db');process.env.MAITIAN_CONFIG=path.join(folder,'config.json');
fs.writeFileSync(process.env.MAITIAN_CONFIG,JSON.stringify({xHandle:'PeanutPair'}));fs.writeFileSync(path.join(folder,'l1-accounts.local.json'),JSON.stringify({x:'PeanutPair'}));
const dom=await import('../src/l1-x-dom.mjs'),{collectX}=await import('../src/l1-x.mjs');
let writes=0,closed=0,rounds=0;
const config={history:false,date:'2026-11-28',until:'2026-11-28T15:00:00Z',now:()=>new Date('2026-11-28T15:00:00Z'),wait:async()=>{},readRegistered:async()=>[],persist:async()=>{writes++;}};
const card={id:'123',author:'PeanutPair',permalinkAuthor:'PeanutPair',created_at:'2026-11-28T01:00:00Z',pinned:false,kind:'original'};
const browser=async(_config,fn)=>{try{return await fn({goto:async()=>{},evaluate:async f=>{
 if(f===dom.visibleXIdentity)return {handle:'@PeanutPair',url:'https://x.com/PeanutPair'};
 if(f===dom.visibleXFollowers)return ['2 Followers'];if(f===dom.visibleXPosts){rounds++;return [card];}
 if(f===dom.scrollXProfile)return false;
}});}finally{closed++;}};
await assert.rejects(collectX({}, {...config,withBrowser:browser}),/连续8轮/);
assert.equal(rounds,9);assert.equal(writes,0);assert.equal(closed,1);
await assert.rejects(collectX({}, {...config,timeoutMs:25,withBrowser:async(_config,fn)=>{try{return await fn({goto:()=>new Promise(()=>{})});}finally{closed++;}}}),/超过时间上限/);
await new Promise(r=>setTimeout(r,10));assert.equal(writes,0);assert.equal(closed,2,'timeout closes the owned browser scope');
const context=vm.createContext({document:{addEventListener(){}},Date,esc:s=>String(s).replaceAll('<','&lt;'),logo:()=>'',platformLoginHTML:()=>'',when:()=>'',pendingAction:null});
vm.runInContext(fs.readFileSync(new URL('../src/web/x-accounts-ui.js',import.meta.url),'utf8'),context);
context.last={type:'collect',startedAt:new Date(Date.now()-70000).toISOString(),progress:{message:'正在查找作品',deadline:new Date().toISOString()}};
assert.match(vm.runInContext('xActionProgressHTML(last)',context),/已用 1 分/);
context.last.error='L1 DB=fixture\nL1 失败：列表没有加载 <unsafe>';
assert.match(vm.runInContext('xActionErrorHTML(last)',context),/role="alert"/);
assert.doesNotMatch(vm.runInContext('xActionErrorHTML(last)',context),/<unsafe>/);
context.O={actions:[{done:false}],xAccounts:[{id:'default',label:'X',sharedRoute:{key:'peanut'},handle:'PeanutPair',status:{state:'running',last:context.last}}]};
const html=vm.runInContext('xAccountCards(O)',context);assert.match(html,/正在更新…/);assert.doesNotMatch(html,/正在核验…/);
console.log('COLLECTION PROGRESS PASS: stalled discovery aborts without writes, hung navigation times out and closes owned scope, accurate buttons/timing and visible errors.');
