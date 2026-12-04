import {setTimeout as delay} from 'node:timers/promises';

// Closing is asynchronous. Send the close once and wait for the exact target.
export function watchXBeforeUnload(){
  const pending=new Set();
  return {
    observe({method,sessionId,params}){
      if(method==='Page.javascriptDialogOpening'&&params?.type==='beforeunload')pending.add(sessionId);
      if(method==='Page.javascriptDialogClosed')pending.delete(sessionId);
      if(method==='Target.detachedFromTarget')pending.delete(params?.sessionId);
    },
    async accept(send,sessionId){
      if(!sessionId||!pending.delete(sessionId))return false;
      await send('Page.handleJavaScriptDialog',{accept:true},sessionId);
      return true;
    }
  };
}

export async function closeOwnedXTarget(browser,targetId,{wait=delay,sessionId}={}){
  const exists=async()=>(await browser.send('Target.getTargets')).targetInfos.some(target=>target.targetId===targetId);
  if(!await exists())return;
  const close=()=>browser.send('Target.closeTarget',{targetId});
  const accept=()=>browser.acceptBeforeUnload?.(sessionId)?.catch(()=>false);
  await accept();
  if(!await exists())return;
  const result=await close();
  for(let i=0;i<12;i++){
    if(!await exists())return;
    if(await accept()&&await exists())await close();
    await wait(250);
  }
  throw Error(result?.success===false?'关闭本次 X 页面未成功':'本次 X 页面仍打开');
}
