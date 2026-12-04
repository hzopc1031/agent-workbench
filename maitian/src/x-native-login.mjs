// The authentication window is ordinary Chrome: no CDP, script, polling, timeout
// or programmatic form action. User closes it and explicitly asks for verification.
import path from 'node:path';import {fileURLToPath} from 'node:url';
import {spawn,execFile} from 'node:child_process';
import {browserSettings,browserProxyArgs,withL1Browser,pause} from './l1-browser.mjs';
import {reportL1Progress} from './l1-progress.mjs';
import {visibleXIdentity,visibleXLoginNotice} from './l1-x-dom.mjs';
import {l1Account} from './l1-account.mjs';

function helper(name,args){
 return new Promise((resolve,reject)=>execFile(path.join(process.env.SystemRoot||'C:/Windows','System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('../scripts/'+name,import.meta.url)),...args],{windowsHide:true,encoding:'utf8',timeout:10000},(error,stdout)=>error?reject(Error('专用浏览器归属或窗口操作失败，请查看该账户窗口')):resolve(stdout)));
}
export async function queryNativeBrowser({profile,binary}){
 const rows=JSON.parse(await helper('query-x-native-browser.ps1',['-Profile',profile,'-Binary',binary]));
 if(!Array.isArray(rows)||rows.length>1||rows.some(r=>!Number.isInteger(r.pid)||typeof r.native!=='boolean'))throw Error('专用浏览器归属不唯一');return rows;
}
export function nativeXArgs(config,settings,startUrl='https://x.com/home'){
 if(!/^https:\/\/x\.com\/home$/.test(startUrl))throw Error('原生登录只打开官方/home');
 return [`--user-data-dir=${settings.profile}`,'--new-window','--no-first-run','--no-default-browser-check',...browserProxyArgs(config,'x'),startUrl];
}
export async function verifyNativeSession(config,expected,report,{withBrowser=withL1Browser,wait=pause}={}){
 return withBrowser(config,async page=>{
  await page.goto('https://x.com/home');
  for(let i=0;i<12;i++){
   const identity=await page.evaluate(visibleXIdentity),handle=identity.handle?.replace(/^@/,'');
   if(handle&&!/^[A-Za-z0-9_]{1,15}$/.test(handle))throw Error('可见账号格式不可核验');
   if(handle&&expected&&handle.toLowerCase()!==expected.toLowerCase())throw Error('可见登录账户不符，未绑定');
   if(handle&&identity.url==='https://x.com/home')return handle;
   if(identity.login){const message=await page.evaluate(visibleXLoginNotice).catch(()=>null);if(message)report('login_notice',{message});throw Error('没有确认登录成功，请重新在原生窗口完成登录');}
   await wait(250,350);
  }
  throw Error('未读到官方/home的唯一当前账号，未绑定');
 },'x');
}
export async function nativeLoginX(config,{settings=browserSettings(config,'x'),query=queryNativeBrowser,launch=spawn,verify=verifyNativeSession,showWindow,control=process,report=reportL1Progress,wait=pause}={}){
 if(!control?.on||!control?.connected)throw Error('原生登录需要工作台确认入口');
 let queued,resolveAction,verifying=false,launchError;
 const next=()=>queued?Promise.resolve(queued).then(v=>{queued=null;return v;}):new Promise(r=>resolveAction=r);
 const signal=value=>{if(resolveAction){const r=resolveAction;resolveAction=null;r(value);}else queued=value;};
 const show=async()=>{
  const rows=await query(settings);if(rows.length!==1||!rows[0].native)throw Error('原生窗口未打开');
  if(showWindow)return showWindow(settings,rows[0]);
  await helper('show-l1-browser.ps1',['-BrowserPid',String(rows[0].pid),'-Profile',settings.profile,'-Port','0','-Binary',settings.binary]);
 };
 const onControl=m=>{
  if(m?.type==='l1:cancel-login')signal('cancel');
  else if(m?.type==='l1:confirm-login'&&!verifying)signal('confirm');
  else if(m?.type==='l1:show-window'&&!verifying)void show().then(()=>report('window_shown'),()=>report('window_unavailable'));
 };
 const disconnected=()=>signal('disconnect');control.on('message',onControl);control.once('disconnect',disconnected);
 try{
  const rows=await query(settings);if(rows.some(r=>!r.native))throw Error('该账户上一轮受控浏览器仍打开，请结束旧任务后重试');
  if(!rows.length){
   const child=launch(settings.binary,nativeXArgs(config,settings),{detached:true,stdio:'ignore',windowsHide:false});
   child.once('error',e=>{launchError=e;signal('launch-error');});child.unref?.();await wait(200,250);if(launchError)throw Error('原生Chrome未启动');
   let ready=false;for(let i=0;i<20;i++){const current=await query(settings);if(current.length===1&&current[0].native){ready=true;break;}if(current.length)throw Error('原生窗口归属不符');if(launchError)break;await wait(200,250);}if(!ready)throw Error('未确认原生Chrome启动，请检查该账户窗口');
  }else{
   await show().catch(()=>{});
  }
  report('native_login');
  for(;;){
   const action=await next();
   if(action==='cancel')throw Error('已取消登录确认；原生窗口由本人保留或关闭');
   if(action==='disconnect')throw Error('工作台已断开，原生窗口由本人保留或关闭');
   if(action==='launch-error')throw Error('原生Chrome未启动');
   if(action!=='confirm')continue;
   if((await query(settings)).length){report('native_close_required');continue;}
   verifying=true;report('checking_login');
   const expected=config._xAccountRoute?config._xAccountRoute.handle:l1Account(config,'x');
   return await verify(config,expected,report);
  }
 }finally{control.removeListener('message',onControl);control.removeListener('disconnect',disconnected);}
}
