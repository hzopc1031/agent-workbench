// Shared dedicated Chrome may have pages opened by a user or another task.
import fs from 'node:fs';import path from 'node:path';import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import os from 'node:os';
import {sharedXRoute,sameXProfile,xSkillRoot} from './x-shared-routes.mjs';
import {visibleXIdentity} from './l1-x-dom.mjs';
import {reportL1Progress} from './l1-progress.mjs';
import {xPageExpression} from './x-rendered-text.mjs';
import {closeOwnedXTarget} from './x-owned-target.mjs';
export async function sharedXDriver(){return import(pathToFileURL(path.join(xSkillRoot(),'scripts/lib/cdp.mjs')).href);}

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export async function withLaunchedXBrowser(route,fn,{driver,connect,wait=delay,onCleanup=()=>{}}={}){
 driver||=await sharedXDriver();
 // Chrome can discard about:blank fragments given on the command line.
 const marker=path.join(os.tmpdir(),'maitian-x-startup-'+randomUUID()+'.html');
 fs.writeFileSync(marker,'<!doctype html><meta charset="utf-8">',{flag:'wx'});
 const startUrl=pathToFileURL(marker).href;
 let browser,startup;
 try{
  const started=await driver.launch({port:route.port,profile:route.profile,proxy:route.proxy,startUrl});
  const owner=await driver.verifyBrowserProfile(route.port,route.profile);
  if(!Number.isInteger(started.pid)||owner.pids?.[0]!==started.pid||!sameXProfile(owner.profile,route.profile))throw Error('X共享浏览器归属已变化');
  connect||=(await import('./x-draft-editor.mjs')).connectDedicatedBrowser;
  browser=await connect(route.profile,route.port);
  if(browser.pid!==started.pid)throw Error('X共享浏览器连接身份变化');
  if(started.reused===false){
   for(let i=0;i<12;i++){
    const matches=(await browser.send('Target.getTargets')).targetInfos.filter(target=>target.type==='page'&&target.url===startUrl);
    if(matches.length===1){startup=matches[0].targetId;break;}
    if(matches.length>1)break;
    await wait(200);
   }
  }
  return await fn(browser,startup);
 }finally{
  try{
   if(startup){
    let closed=false,error;
    try{await closeOwnedXTarget(browser,startup,{wait});closed=true;}catch(failure){
     // Chrome can exit when the last window closes, ending the CDP connection.
     error=failure.message;
     const current=await driver.verifyBrowserProfile(route.port,route.profile,{allowAbsent:true}).catch(()=>null);
     closed=current?.listening===false;
    }
    onCleanup({kind:'startup',targetId:startup,closed,...(closed?{}:{error})});
    if(!closed)console.warn('X 本次启动页清理未确认：'+error);
   }
  }finally{
   browser?.close();
   try{fs.unlinkSync(marker);}catch(error){console.warn('X 任务临时页文件清理失败：'+error.code);}
  }
 }
}

export async function withOwnedXPage(browser,fn,{startup,wait=delay,newWindow=false,onCleanup=()=>{}}={}){
 let target=startup,sessionId;
 try{
  target||=(await browser.send('Target.createTarget',{url:'about:blank',...(newWindow?{newWindow:true}:{})})).targetId;
  if(!target)throw Error('未取得本轮X独立标签');
  ({sessionId}=await browser.send('Target.attachToTarget',{targetId:target,flatten:true}));
  if(!sessionId)throw Error('未取得本轮X独立会话');
  const send=(m,p={})=>browser.send(m,p,sessionId);
  await send('Page.enable');await send('Runtime.enable');
  const page={
   async goto(url){const r=await send('Page.navigate',{url});if(r.errorText)throw Error('X页面导航失败');await wait(1500);},
   async evaluate(f,...args){const r=await send('Runtime.evaluate',{expression:xPageExpression(f,args),returnByValue:true,awaitPromise:true,userGesture:true});if(r.exceptionDetails)throw Error('X可见页面读取失败');return r.result?.value;},
   type:text=>send('Input.insertText',{text}),
   async screenshot(file){if(!path.isAbsolute(file))throw Error('截图需本机绝对路径');const r=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(file,Buffer.from(r.data,'base64'));return file;}
  };
  return await fn(page);
 }finally{
  if(target&&target!==startup){
   try{await closeOwnedXTarget(browser,target,{wait,sessionId});onCleanup({kind:'page',targetId:target,closed:true});}
   catch(error){onCleanup({kind:'page',targetId:target,closed:false,error:error.message});console.warn('X 本次操作页清理未确认：'+error.message);}
  }
 }
}

export async function withSharedXBrowser(routeInput,fn,{driver,connect,wait=delay,newWindow=false,onCleanup}={}){
 const route=sharedXRoute(routeInput.key);
 if(!sameXProfile(route.profile,routeInput.profile)||route.port!==routeInput.port||route.handle.toLowerCase()!==routeInput.handle.toLowerCase())throw Error('X共享入口与公开注册表不一致');
 return withLaunchedXBrowser(route,(browser,startup)=>withOwnedXPage(browser,async raw=>{
  const page={evaluate:raw.evaluate,screenshot:raw.screenshot,async goto(url){
   const u=new URL(url);
   if(u.origin!=='https://x.com'||u.username||u.password||u.search||u.hash||!(/^\/home\/?$/.test(u.pathname)||new RegExp(`^/${route.handle}(?:/status/\\d+)?/?$`,'i').test(u.pathname)))throw Error('共享X只读导航范围不符');
   return raw.goto(url);
  }};
  // Verify /home before reading data or opening an editor.
  await page.goto('https://x.com/home');
  for(let i=0;i<20;i++){
   const v=await page.evaluate(visibleXIdentity),actual=v.handle?.replace(/^@/,'');
   if(v.login){reportL1Progress('login_expired');throw Error('该账户登录已失效，请在原专用Chrome手动登录后重新检查');}
   if(actual&&actual.toLowerCase()!==route.handle.toLowerCase()){reportL1Progress('login_expired');throw Error('共享Chrome当前账号不符，未接入/执行');}
   if(actual&&v.url==='https://x.com/home')return fn(page,{pid:browser.pid,send:(...a)=>browser.send(...a),close(){},acceptBeforeUnload:browser.acceptBeforeUnload});
   await wait(300);
  }
  throw Error('未确认共享Chrome的/home当前账号');
 },{startup,wait,newWindow,onCleanup}),{driver,connect,wait,onCleanup});
}
