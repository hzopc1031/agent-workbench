import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { canonicalPostText, visiblePostTokens } from '../maitian/src/x-publication-text.mjs';

export { canonicalPostText };

export async function readMaitianPublicPost({account,manuscript,imageCount,url,submissionIntentAt}) {
  const base=process.env.MAITIAN_REPO?pathToFileURL(path.resolve(process.env.MAITIAN_REPO,'src')+path.sep):new URL('../maitian/src/',import.meta.url);
  const load=name=>import(new URL(name+'.mjs',base));
  const [{sharedXRoute},{withSharedXBrowser},{xPublishedCards,expandXPost,revealXPostMedia,publicationMatches},{visibleXIdentity}]=
    await Promise.all(['x-shared-routes','x-shared-browser','x-publication-proof','l1-x-dom'].map(load));
  const route=sharedXRoute('peanut');
  if (account!==route.handle||route.port!==9336||!url.startsWith('https://x.com/'+account+'/status/')||!/^\d+$/.test(url.split('/status/')[1])) throw Error('原帖地址或账号路由不符');
  const cleanup=[];
  // 图片帖发出后渲染慢：每张图多给 3.2 秒读取预算，避免把还没渲染完当成对不上。
  const attempts=16+(imageCount??0)*8;
  const proof=await withSharedXBrowser(route,async page=>{
    await page.goto(url);
    for(let i=0;i<attempts;i++){
      const identity=await page.evaluate(visibleXIdentity);
      if(identity.login) throw Error('原帖核验账号尚未登录');
      const cards=(await page.evaluate(xPublishedCards)).filter(c=>c.url===url);
      if(identity.handle?.replace(/^@/,'').toLowerCase()===account.toLowerCase() && identity.url===url && cards.length===1){
        const c=cards[0];
        if(c.truncated)await page.evaluate(expandXPost,url);
        else if(c.imageCount!==imageCount)await page.evaluate(revealXPostMedia,url);
        else {
          const tokens=await page.evaluate(visiblePostTokens,url);
          if(tokens?.length){
            const htmlLinks=tokens.filter(t=>t.href).map(t=>t.href);
            if(JSON.stringify(htmlLinks)!==JSON.stringify(c.links.map(l=>l.href)))throw Error('原帖可见链接已变化');
            const {text,links}=await canonicalPostText(tokens,manuscript,async href=>{
              const response=await fetch(href,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(8000)});
              return response.status>=300&&response.status<400?response.headers.get('location'):null;
            });
            if(publicationMatches([{...c,text}],{account,text:manuscript,imageCount,submissionIntentAt}).length!==1)throw Error('原帖身份、发表时间或附件数量未核实');
            return {publicVerified:true,account,url,imageCount,links,verifiedAt:new Date().toISOString()};
          }
        }
      }
      await delay(400);
    }
    throw Error('未取得唯一、可核验的公开原帖');
  },{onCleanup:c=>cleanup.push(c)});
  if(!cleanup.length||cleanup.some(v=>!v.closed))throw Error('原帖已核对，但未确认本轮查看页关闭');
  return {...proof,cleanup};
}
