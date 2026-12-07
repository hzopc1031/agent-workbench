// Isolated registrations, fake driver and fake service. No Chrome, no platform access.
// 常驻的专用 Chrome 要活得过定时轮次：轮次里不自己启动，交给工作台服务；只连接的流程查不到归属时等它起来。
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-resident-'));
process.env.MAITIAN_HOME=folder;process.env.MAITIAN_LOCAL_SKILLS=path.join(folder,'skills');process.env.PUBLISH_SKILL_DATA=path.join(folder,'dedicated');
const registry=path.join(folder,'skills/x-publish/accounts.json');fs.mkdirSync(path.dirname(registry),{recursive:true});
fs.writeFileSync(registry,JSON.stringify({accounts:{job:{dataDir:'x',port:9336,expectedHandle:'JobDemo'}}}));
const {registeredXRoutes}=await import('../src/x-shared-routes.mjs');
const {launchResidentXBrowser,launchRegisteredXBrowser,withLaunchedXBrowser,xBrowserRoute,xBrowserHeader}=await import('../src/x-shared-browser.mjs');
const {resolveDedicatedXBrowserOwner}=await import('../src/x-draft-editor.mjs');
const [route]=registeredXRoutes();const input={port:route.port,profile:route.profile,proxy:route.proxy,startUrl:'about:blank'};
const recording=()=>{const calls=[];const driver={async launch(value){calls.push(value);return {pid:321,reused:false};},async verifyBrowserProfile(){return {pids:[321],profile:route.profile};}};return {driver,calls};};

// 一、轮次里启动常驻 Chrome：交给工作台服务
{
 const local=recording();const asked=[];
 const service=await launchResidentXBrowser(route,'about:blank',{driver:local.driver,request:async(url,options)=>{asked.push([String(url),options]);return {ok:true,json:async()=>({pid:321,reused:false})};}});
 assert.deepEqual(service,{pid:321,reused:false});assert.equal(local.calls.length,0,'服务启动成功时本地不再启动');
 assert.equal(asked.length,1);const [url,options]=asked[0];
 assert.equal(new URL(url).pathname,xBrowserRoute);assert.equal(new URL(url).searchParams.get('key'),'job');assert.equal(new URL(url).searchParams.get('startUrl'),'about:blank');
 assert.equal(options.headers[xBrowserHeader],'1');
}
{
 // 服务连不上（单独跑脚本）：照旧自己启动
 const local=recording();const started=await launchResidentXBrowser(route,'about:blank',{driver:local.driver,request:async()=>{throw Error('connect ECONNREFUSED');}});
 assert.deepEqual(local.calls,[input]);assert.equal(started.pid,321);
}
{
 // 服务不受理（只读预览）：照旧自己启动
 const local=recording();await launchResidentXBrowser(route,'about:blank',{driver:local.driver,request:async()=>({ok:false})});
 assert.deepEqual(local.calls,[input]);
}
// 二、服务这一头：只认已登记的入口，起始页只认空白页或启动占位页
{
 const local=recording();
 await assert.rejects(launchRegisteredXBrowser('unknown','about:blank',{driver:local.driver}),/尚未登记/);
 await assert.rejects(launchRegisteredXBrowser('job','https://x.com/home',{driver:local.driver}),/起始页/);
 await assert.rejects(launchRegisteredXBrowser('job','file:///C:/tmp/other.html',{driver:local.driver}),/起始页/);
 assert.equal(local.calls.length,0);
 const marker='file:///C:/Users/demo/AppData/Local/Temp/maitian-x-startup-3f2a9c1e-8b7d-4e6f-9a0b-1c2d3e4f5a6b.html';
 assert.equal((await launchRegisteredXBrowser('job',marker,{driver:local.driver})).pid,321);
 assert.deepEqual(local.calls,[{...input,startUrl:marker}]);
}
// 三、withLaunchedXBrowser 默认走上面的启动入口；注入了 driver 才用 driver 自己启动
{
 const local=recording();const launched=[];
 const browser={pid:321,close(){},async send(method){if(method==='Target.getTargets')return {targetInfos:[]};return {};}};
 const seen=await withLaunchedXBrowser(route,async page=>page.pid,{driver:local.driver,launch:async(...args)=>{launched.push(args);return {pid:321,reused:false};},connect:async()=>browser,wait:async()=>{}});
 assert.equal(seen,321);assert.equal(launched.length,1);assert.equal(launched[0][0],route);assert.match(launched[0][1],/^file:\/\/\/.*\/maitian-x-startup-[0-9a-f-]{36}\.html$/);
 assert.equal(local.calls.length,0,'指定了启动入口时不再用 driver.launch');
}
{
 const local=recording();const browser={pid:321,close(){},async send(method){if(method==='Target.getTargets')return {targetInfos:[]};return {};}};
 await withLaunchedXBrowser(route,async()=>{}, {driver:local.driver,connect:async()=>browser,wait:async()=>{}});
 assert.equal(local.calls.length,1,'注入了 driver 就用 driver.launch');
}
// 四、只连接的流程：查不到归属时拉起或等别人拉起，再查到才返回
{
 const {driver,calls}=recording();let launches=0;
 const owner=await resolveDedicatedXBrowserOwner(route.profile,route.port,{query:async()=>({pid:321,profile:route.profile}),idle:async()=>{throw Error('不该判断端口');},launch:async()=>{launches++;}});
 assert.equal(owner.pid,321);assert.equal(launches,0);assert.equal(calls.length,0);
}
{
 const {driver}=recording();let launches=0,queries=0;
 const owner=await resolveDedicatedXBrowserOwner(route.profile,route.port,{query:async()=>{if(++queries===1)throw Error('端口 9336 没有监听');return {pid:321,profile:route.profile};},
  idle:async()=>true,launch:async(target,startUrl)=>{assert.equal(target.key,route.key);assert.equal(target.profile,route.profile);assert.equal(startUrl,'about:blank');launches++;}});
 assert.equal(owner.pid,321);assert.equal(launches,1,'端口没人监听：自己拉起一次');
}
{
 // 整点两个任务同时开工：别的任务正在拉起，端口已经有人监听。以前这里直接把第一次的「没查到」报出去。
 const {driver}=recording();let launches=0,queries=0;const waits=[];
 const owner=await resolveDedicatedXBrowserOwner(route.profile,route.port,{query:async()=>{if(++queries<3)throw Error('没查到');return {pid:321,profile:route.profile};},
  idle:async()=>false,launch:async()=>{launches++;},wait:async ms=>{waits.push(ms);}});
 assert.equal(owner.pid,321);assert.equal(launches,0,'别人正在拉起：不再重复启动');assert.equal(queries,3);assert.deepEqual(waits,[500]);
}
{
 const {driver}=recording();let queries=0;const waits=[];
 await assert.rejects(resolveDedicatedXBrowserOwner(route.profile,route.port,{query:async()=>{throw Error('第 '+(++queries)+' 次没查到');},idle:async()=>false,launch:async()=>{throw Error('不该启动');},wait:async ms=>{waits.push(ms);}}),/第 21 次没查到/);
 assert.equal(queries,21,'第一次加二十次重查');assert.equal(waits.length,19,'等够为止，不无限等');
}
{
 // 端口没人监听、但这条路由没登记：不启动，报第一次的原因
 await assert.rejects(resolveDedicatedXBrowserOwner(path.join(folder,'other/agent-publish/x/chrome-profile'),9336,{query:async()=>{throw Error('第一次的原因');},idle:async()=>true,launch:async()=>{throw Error('不该启动');}}),/第一次的原因/);
}
{
 // 连专用目录都不是：不必等，直接报原因
 let idles=0;
 await assert.rejects(resolveDedicatedXBrowserOwner('C:/Users/demo/Chrome',9336,{query:async()=>{throw Error('X专用浏览器路由未登记');},idle:async()=>{idles++;return true;},launch:async()=>{throw Error('不该启动');}}),/路由未登记/);
 assert.equal(idles,0);
}
fs.rmSync(folder,{recursive:true,force:true});
console.log('RESIDENT BROWSER PASS: turns hand the shared Chrome launch to the workbench service and fall back to a local launch when the service is absent or a driver is injected; the service launches registered routes only with a blank or startup page; connect-only flows launch an idle port, wait for a launch already in progress, give up after bounded retries, and never launch an unregistered route. Offline fake driver and service.');
