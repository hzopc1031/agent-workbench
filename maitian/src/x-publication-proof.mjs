// Rendered public proof only. This module has no submit, typing or platform API.
import {renderedXText,modernArticle} from './x-rendered-text.mjs';
import {canonicalPostText} from './x-publication-text.mjs';
export function xStatusUrl(value,account){
 try{const u=new URL(value,'https://x.com');if(u.origin!=='https://x.com'||u.username||u.password)return null;
  const m=u.pathname.match(/^\/([A-Za-z0-9_]{1,15}|i)\/(?:status)\/(\d+)\/?$/);
  if(!m||!['i',account.toLowerCase()].includes(m[1].toLowerCase()))return null;
  return {id:m[2],url:u.origin+u.pathname.replace(/\/$/,'')};
 }catch{return null;}
}
export function xSubmissionSignal(){
 const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
 const nodes=[...document.querySelectorAll('[data-testid="toast"],[role="alert"],[role="status"]')].filter(visible);
 const success=nodes.find(e=>/your post was sent|post was sent|帖子已发送|已发布|已发送/i.test(e.innerText||''));
 return {url:location.href,success:!!success,message:success?(success.innerText||'').slice(0,400):'',links:success?[...success.querySelectorAll('a[href]')].filter(visible).map(a=>a.href):[]};
}
export function xPublishedCards(){
 const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';const cards=[];
 for(const article of document.querySelectorAll('article')){
  if(!visible(article))continue;
  const own=e=>e.closest('article')===article&&!e.closest('[data-testid="quoteTweet"],div[role="link"]');
  const time=[...article.querySelectorAll('time')].find(e=>visible(e)&&own(e)),link=time?.closest('a[href]');
  if(!link){
   const post=modernArticle(article);
   if(post){
    const links=[...post.body.querySelectorAll('a[href]')].filter(visible).map(a=>({href:a.href,label:renderedXText(a)}));
    cards.push({id:post.id,url:post.url,author:post.author,permalinkAuthor:post.handle,text:post.content,links,
     truncated:!!post.showMore,imageCount:post.imageCount,createdAt:post.createdAt,minutePrecision:post.minutePrecision,repost:post.repost,reply:post.reply});
   }
   continue;
  }
  const u=new URL(link.href,location.href),m=u.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d+)\/?$/);
  if(u.origin!=='https://x.com'||!m)continue;
  const header=[...article.querySelectorAll('[data-testid="User-Name"]')].find(e=>visible(e)&&own(e));
  const author=header?[...header.querySelectorAll('a[href]')].filter(visible).map(e=>new URL(e.href,location.href).pathname.match(/^\/([A-Za-z0-9_]{1,15})$/)?.[1]).find(Boolean):null;
  const body=[...article.querySelectorAll('[data-testid="tweetText"]')].find(own);
  const links=body?[...body.querySelectorAll('a[href]')].filter(visible).map(a=>({href:a.href,label:renderedXText(a)})):[];
  const truncated=[...article.querySelectorAll('[data-testid="tweet-text-show-more-link"]')].some(e=>visible(e)&&own(e));
  const photos=[...article.querySelectorAll('[data-testid="tweetPhoto"]')].filter(e=>visible(e)&&own(e));
  const context=[...article.querySelectorAll('[data-testid="socialContext"],[data-testid="replyingTo"]')].filter(e=>visible(e)&&own(e)).map(e=>e.innerText).join(' ');
  const reply=[...article.querySelectorAll('[data-testid="replyingTo"],div,span')].some(e=>visible(e)&&own(e)&&!e.closest('[data-testid="tweetText"]')&&!e.querySelector('[data-testid="tweetText"]')&&/^(?:Replying to\s+@|回复\s*@|返信先[:：])/i.test((e.innerText||'').trim()));
  cards.push({id:m[2],url:u.origin+'/'+m[1]+'/status/'+m[2],author,permalinkAuthor:m[1],text:renderedXText(body),links,truncated,imageCount:photos.length,createdAt:time.getAttribute('datetime'),repost:/reposted|retweeted|转帖|转发了/i.test(context),reply});
 }
 return cards;
}
// Expand only the post currently being verified.
export function expandXPost(postUrl){
 if(location.origin!=='https://x.com'||location.pathname.toLowerCase()!==new URL(postUrl).pathname.toLowerCase())return false;
 const visible=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
 const isPost=e=>e&&e.origin==='https://x.com'&&e.pathname.toLowerCase()===location.pathname.toLowerCase();
 const matches=[];
 for(const article of document.querySelectorAll('article')){
  const own=e=>e.closest('article')===article&&!e.closest('[data-testid="quoteTweet"],div[role="link"]');
  if(![...article.querySelectorAll('time')].some(e=>visible(e)&&own(e)&&isPost(e.closest('a[href]')))){
   const post=modernArticle(article);
   if(post?.url.toLowerCase()===postUrl.toLowerCase()&&post.showMore?.tagName==='BUTTON'&&visible(post.showMore))matches.push(post.showMore);
   continue;
  }
  matches.push(...[...article.querySelectorAll('[data-testid="tweet-text-show-more-link"]')].filter(e=>{
   const link=e.closest('a[href]');
   return visible(e)&&own(e)&&(link?isPost(link):e.matches('button,[role="button"]'));
  }));
 }
 if(matches.length!==1)return false;
 matches[0].click();
 return true;
}

export function revealXPostMedia(postUrl){
 const target=new URL(postUrl);
 if(location.origin!=='https://x.com'||location.pathname.toLowerCase()!==target.pathname.toLowerCase())return false;
 const articles=[...document.querySelectorAll('article')].filter(article=>{
  const own=e=>e.closest('article')===article&&!e.closest('[data-testid="quoteTweet"],div[role="link"]');
  return [...article.querySelectorAll('time')].some(e=>own(e)&&e.closest('a[href]')?.pathname.toLowerCase()===target.pathname.toLowerCase())||
   modernArticle(article)?.url.toLowerCase()===postUrl.toLowerCase();
 });
 if(articles.length!==1)return false;
 const article=articles[0],prefix=target.pathname.toLowerCase()+'/photo/';
 const pending=[...article.querySelectorAll('a[href*="/photo/"], [data-testid="tweetPhoto"]')].find(e=>{
  if(e.closest('article')!==article||e.closest('[data-testid="quoteTweet"],div[role="link"]'))return false;
  const link=e.closest('a[href]');
  if(link&&(link.origin!==location.origin||!link.pathname.toLowerCase().startsWith(prefix)))return false;
  return [...e.querySelectorAll('img')].some(img=>!img.complete||!img.naturalWidth);
 });
 if(!pending)return false;
 pending.scrollIntoView({block:'center'});
 return true;
}
const exactText=s=>typeof s==='string'?s.replace(/\r\n?/g,'\n').trim():null;
function publicationMismatches(c,expected,now,candidateOnly){
 const account=expected.account.toLowerCase(),start=Date.parse(expected.submissionIntentAt);
 if(!Number.isFinite(start))throw Error('缺少本次提交时间，不能核验公开帖子');
 const time=Date.parse(c.createdAt),u=xStatusUrl(c.url,expected.account),body=exactText(c.text),wanted=exactText(expected.text);
 return [
  [!u||u.id!==c.id,'permalink'],
  [expected.beforeIds?.includes(c.id),'already_visible_before_submit'],
  [c.author?.toLowerCase()!==account||c.permalinkAuthor?.toLowerCase()!==account,'author'],
  [c.repost||c.reply,'reply_or_repost'],
  [!candidateOnly&&c.imageCount!==expected.imageCount,'image_count'],
  [!Number.isFinite(time)||time+(c.minutePrecision?59999:0)<start-10000||time>now+30000,'timestamp'],
  [c.truncated&&!candidateOnly,'collapsed_text'],
  [body!==wanted&&!(candidateOnly&&body?.length>=64&&body.slice(0,64)===wanted?.slice(0,64)),'full_text']
 ].filter(([failed])=>failed).map(([,reason])=>reason);
}
export function publicationMatches(cards,expected,now=Date.now(),candidateOnly=false){
 return cards.filter(c=>publicationMismatches(c,expected,now,candidateOnly).length===0);
}
async function shortLinkDestination(href){
 const response=await fetch(href,{method:'HEAD',redirect:'manual',signal:AbortSignal.timeout(3500)});
 return response.status>=300&&response.status<400?response.headers.get('location'):null;
}
async function expandPublishedLinks(card,expected,lookup){
 const urls=new Set(expected.text.match(/https?:\/\/[^\s<>"\u3000]+/g)||[]);
 if(!urls.size)return card;
 let text=card.text;
 for(const {href,label} of (card.links||[]).slice(0,12)){
  // Verify the link destination before restoring the original URL in the text.
  if(!label||urls.has(label)||!text.includes(label)||text.indexOf(label)!==text.lastIndexOf(label))continue;
  const full=urls.has(href)?href:/^https:\/\/t\.co\/[A-Za-z0-9]+$/.test(href)?await lookup(href):null;
  if(urls.has(full)){
   const offset=text.indexOf(label);
   text=text.slice(0,offset)+full+text.slice(offset+label.length);
  }
 }
 return {...card,text};
}
async function verifyPublishedText(card,expected,lookup,readTokens){
 if(readTokens){
  const tokens=await readTokens(card.url);
  const links=tokens?.filter(token=>token.href).map(token=>token.href);
  if(tokens?.length&&JSON.stringify(links)===JSON.stringify(card.links.map(link=>link.href))){
   try{return {...card,...await canonicalPostText(tokens,expected.text,lookup)};}
   catch{/* The visible labels may still match the existing exact reconstruction checks. */}
  }
 }
 return expandPublishedLinks(card,expected,lookup);
}
export async function confirmXPublication({expected,sourceSignal,openReader,onEvidence=()=>{},wait=ms=>new Promise(r=>setTimeout(r,ms)),now=()=>Date.now(),rounds=40,resolveShortLink=shortLinkDestination}){
 let reader,readerUrl='',lastCheck,profileRounds=0;const candidates=new Map(),expanded=new Set(),destinations=new Map();let feedback=null;
 // 图片帖的图片和正文在刚发出时渲染得慢：每张图多给 7.5 秒预算，避免把「还没渲染完」判成没发出去。
 const limit=rounds+(expected.imageCount??0)*15;
 const lookup=href=>{
  if(!destinations.has(href))destinations.set(href,Promise.resolve().then(()=>resolveShortLink(href)).catch(()=>null));
  return destinations.get(href);
 };
 const persist=extra=>onEvidence({submissionIntentAt:expected.submissionIntentAt,mayHaveSent:true,submitted:feedback?true:null,platformFeedback:feedback,candidateUrls:[...candidates.values()],...extra});
 try{
  for(let i=0;i<limit;i++){
   const signal=await sourceSignal();
   if(signal.success&&!feedback){feedback={message:signal.message,observedAt:new Date(now()).toISOString()};persist();}
   for(const value of [...(signal.links||[]),signal.url]){const candidate=xStatusUrl(value,expected.account);if(candidate&&!expected.beforeIds?.includes(candidate.id)&&candidates.size<10)candidates.set(candidate.id,candidate.url);}
   persist();reader||=await openReader();
   const target=[...candidates.values()].at(-1)||`https://x.com/${expected.account}`;
   if(readerUrl!==target){await reader.goto(target);readerUrl=target;}
   else if(!candidates.size&&++profileRounds%10===0)await reader.refresh?.();
   const identity=await reader.identity(),actual=identity.handle?.replace(/^@/,'').toLowerCase();
   if(identity.login||actual&&actual!==expected.account.toLowerCase())throw Error('提交后核验的当前X账户不符或已退出');
   if(actual===expected.account.toLowerCase()){
    const visibleCards=await reader.cards(),current=xStatusUrl(identity.url,expected.account);
    const inspected=[];
    for(const card of visibleCards){
     if(card.id!==current?.id){inspected.push(card);continue;}
     const mismatch=publicationMismatches(card,expected,now(),false);
     if(card.truncated&&!expanded.has(card.id)&&await reader.expand?.(card.url))expanded.add(card.id);
     if(mismatch.includes('image_count'))await reader.revealMedia?.(card.url);
     inspected.push(mismatch.length===1&&mismatch[0]==='full_text'?await verifyPublishedText(card,expected,lookup,reader.tokens):card);
    }
    const subject=inspected.filter(c=>c.id===current?.id);
    lastCheck={view:current?'post':'profile',...(current?{postId:current.id}:{}),issues:subject.length===1?publicationMismatches(subject[0],expected,now(),false):[subject.length?'ambiguous_post':current?'post_not_visible':'permalink_not_reached']};
    const cards=publicationMatches(inspected,expected,now());
    const unique=[...new Map(cards.map(c=>[c.id,c])).values()];
    if(unique.length>1)throw Error('找到多条相同内容的近期帖子，无法唯一确认本次公开链接');
    if(unique.length===1){
     const card=unique[0];
     candidates.set(card.id,card.url);persist();
     if(current?.id===card.id&&current.url.toLowerCase()===card.url.toLowerCase()){
      const proof={submitted:true,publicVerified:true,url:card.url,account:expected.account,imageCount:card.imageCount,verifiedAt:new Date(now()).toISOString()};
      await reader.screenshot?.();persist({...proof,stage:'published'});return proof;
     }
    }
    // A truncated profile preview may suggest a candidate, never prove success.
    // The next iteration opens its observed permalink and requires full equality.
    if(!current&&!unique.length){
      const previews=publicationMatches(visibleCards,expected,now(),true);
      const recent=[...new Map(previews.map(c=>[c.id,c])).values()];
      if(recent.length>1)throw Error('多个近期长帖预览无法唯一定位，未确认公开结果');
      if(recent.length===1){candidates.set(recent[0].id,recent[0].url);persist();}
    }
   }else lastCheck={issues:['current_account_not_visible']};
   await wait(500);
  }
  throw Error(feedback?'已收到X发送成功提示，但未核实唯一公开链接及完整文图；请勿重发':'未核实X公开帖子及完整文图；发送结果未知，请勿重发');
 }catch(e){persist({publicVerified:false,verificationCheck:lastCheck});throw e;}
 finally{try{await reader?.close();}catch{onEvidence({readerCleanupFailed:true});}}
}
