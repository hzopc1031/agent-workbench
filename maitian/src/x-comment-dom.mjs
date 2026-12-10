// Serialized into the owned X tab. Read only visible public content and controls.
import {renderedXText, modernPage, modernArticle, modernReplyLabel} from './x-rendered-text.mjs';
export function commentPageView(){
 const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
 if(modernPage()){
  const cards=[...(document.querySelector('main')?.querySelectorAll('article')||[])].filter(visible).map(modernArticle).filter(Boolean)
   .map(a=>({id:a.id,handle:a.handle.toLowerCase(),url:a.url,content:a.content.replace(/\r\n?/g,'\n'),createdAt:a.createdAt}));
  const toastUrls=[...document.querySelectorAll('[role="alert"] a[href]')].filter(visible).map(a=>a.href).filter(u=>/^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}\/status\/[1-9]\d{0,24}$/.test(u));
  return {url:location.href,cards,toastUrls};
 }
 const column=document.querySelector('[data-testid="primaryColumn"]')||document.querySelector('main');
 const cards=[];
 for(const article of column?.querySelectorAll('article')||[]){
  if(!visible(article))continue;
  const owned=e=>e.closest('article')===article&&!e.closest('[data-testid="quoteTweet"],div[role="link"]');
  const times=[...article.querySelectorAll('time')].filter(e=>visible(e)&&owned(e));
  const links=times.map(t=>({time:t,url:t.closest('a[href]')?.href})).filter(x=>/^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}\/status\/[1-9]\d{0,24}$/.test(x.url||''));
  const ids=[...new Set(links.map(x=>x.url.split('/').at(-1)))];if(ids.length!==1)continue;
  const link=links[0],m=/^https:\/\/x\.com\/([^/]+)\/status\/(\d+)$/.exec(link.url);
  const texts=[...article.querySelectorAll('[data-testid="tweetText"]')].filter(e=>visible(e)&&owned(e));
  if(texts.length!==1)continue;
  cards.push({id:m[2],handle:m[1].toLowerCase(),url:link.url,content:renderedXText(texts[0]).replace(/\r\n?/g,'\n'),createdAt:link.time.getAttribute('datetime')});
 }
 const toastUrls=[...document.querySelectorAll('[role="alert"] a[href]')].filter(visible).map(a=>a.href).filter(u=>/^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}\/status\/[1-9]\d{0,24}$/.test(u));
 return {url:location.href,cards,toastUrls};
}
export function openCommentTarget(targetId,targetHandle){
 if(modernPage()){
  const seen=e=>e?.getClientRects().length>0;
  const target=String(targetHandle).toLowerCase();
  const articles=[...(document.querySelector('main')?.querySelectorAll('article')||[])].filter(seen).filter(a=>{
   const m=modernArticle(a);return m&&m.id===String(targetId)&&m.handle.toLowerCase()===target;
  });
  if(articles.length!==1)return false;
  const [article]=articles;
  const buttons=[...article.querySelectorAll('button[aria-label]')].filter(b=>seen(b)&&b.closest('article')===article&&modernReplyLabel(b.getAttribute('aria-label')));
  if(buttons.length!==1||buttons[0].disabled||buttons[0].getAttribute('aria-disabled')==='true')return false;
  const [button]=buttons;
  button.scrollIntoView({block:'center'});button.click();return true;
 }
 const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
 const column=document.querySelector('[data-testid="primaryColumn"]')||document.querySelector('main');
 const matches=[...column?.querySelectorAll('article')||[]].filter(article=>visible(article)&&[...article.querySelectorAll('time')].some(t=>{
  if(t.closest('article')!==article||t.closest('[data-testid="quoteTweet"],div[role="link"]'))return false;
  return t.closest('a[href]')?.href?.toLowerCase()===`https://x.com/${targetHandle}/status/${targetId}`.toLowerCase();
 }));
 if(matches.length!==1)return false;
 const article=matches[0],buttons=[...article.querySelectorAll('[data-testid="reply"]')].filter(b=>visible(b)&&b.closest('article')===article&&!b.closest('[data-testid="quoteTweet"],div[role="link"]'));
 if(buttons.length!==1)return false;
 buttons[0].scrollIntoView({block:'center'});buttons[0].click();return true;
}
export function commentComposer(targetId,targetHandle,account,content,action,expectedTarget,submitBy){
 if(modernPage()){
  const seen=e=>e?.getClientRects().length>0&&getComputedStyle(e).visibility==='visible';
  const no=reason=>action==='diagnose'?{ready:false,reason}:null;
  const menu=document.querySelector('button[aria-label="账号菜单"],button[aria-label="Account menu"]');
  if(!seen(menu))return no('account_menu_missing');
  const handles=[...new Set((menu.innerText.match(/@[A-Za-z0-9_]{1,15}/g)||[]).map(h=>h.slice(1).toLowerCase()))];
  if(handles.length!==1||handles[0]!==account.toLowerCase())return no('account_mismatch');
  const modal=[...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(seen);
  const selector=modal?'[role="dialog"] textarea':'main article form textarea';
  const editors=[...document.querySelectorAll(selector)].filter(e=>seen(e)&&/回复|Reply/i.test(e.getAttribute('aria-label')||''));
  if(editors.length!==1)return no(editors.length>1?'multiple_editors':'editor_missing');
  const [editor]=editors;
  const scope=editor.closest(modal?'[role="dialog"]':'form');
  if([...scope.querySelectorAll('[role="alert"], [aria-busy="true"], button[aria-label^="移除 "], button[aria-label^="Remove "]')].some(seen))return no('composer_busy_or_blocked');
  const expectedUrl=('https://x.com/'+targetHandle+'/status/'+targetId).toLowerCase();
  if(!modal){
   const article=editor.closest('article');
   const target=article&&modernArticle(article);
   if(location.href.toLowerCase()!==expectedUrl||target?.url.toLowerCase()!==expectedUrl||
      target.content!==expectedTarget?.content)return no('target_link_mismatch');
  }else{
   const previews=[...scope.querySelectorAll('article')].map(modernArticle).filter(Boolean);
   if(previews.length){
    if(previews.length!==1||previews[0].url.toLowerCase()!==expectedUrl)return no('target_link_mismatch');
   }else{
    if(!expectedTarget||String(expectedTarget.id)!==String(targetId)||expectedTarget.handle!==targetHandle||!expectedTarget.content)return no('target_snapshot_invalid');
    const background=[...(document.querySelector('main')?.querySelectorAll('article')||[])].filter(a=>!a.closest('[role="dialog"]')).map(modernArticle).filter(Boolean).filter(a=>a.url.toLowerCase()===expectedUrl);
    const expectedBody=String(expectedTarget.content).replace(/\r\n?/g,'\n');
    if(background.length!==1||background[0].handle.toLowerCase()!==String(targetHandle).toLowerCase()||!background[0].content.startsWith(expectedBody))return no('background_target_unverified');
   }
  }
  const text=editor.value||'';
  const buttons=[...scope.querySelectorAll('button')].filter(b=>seen(b)&&/^(回复|发布|发帖|Reply|Post)$/.test((b.innerText||'').trim()));
  const [button]=buttons;
  const ready=text===content&&buttons.length===1&&!button.disabled&&button.getAttribute('aria-disabled')!=='true';
  if(action==='diagnose')return text.trim()?no('existing_draft'):{ready:true,reason:'focus_not_confirmed'};
  if(action==='focus'){if(text.trim())return null;editor.focus();return document.activeElement===editor;}
  if(action==='submit'){if(!ready)return null;if(submitBy&&Date.now()>Date.parse(submitBy))return 'expired';button.click();return true;}
  return {empty:!text.trim(),ready,text};
 }
 const visible=e=>!!e&&e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden';
 const reject=reason=>action==='diagnose'?{ready:false,reason}:null;
 const menu=document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
 if(!visible(menu))return reject('account_menu_missing');
 const handles=[...(menu.innerText.match(/@[A-Za-z0-9_]{1,15}/g)||[]).map(h=>h.slice(1)),...menu.querySelectorAll('[data-testid^="UserAvatar-Container-"]')].map(e=>typeof e==='string'?e:e.getAttribute('data-testid').replace('UserAvatar-Container-','')).map(h=>h.toLowerCase());
 const identities=[...new Set(handles)];if(identities.length!==1||identities[0]!==account.toLowerCase())return reject('account_mismatch');
 // X nests dialog wrappers around one composer. Count actual editors, not wrappers.
 const editors=[...document.querySelectorAll('[role="dialog"] [data-testid="tweetTextarea_0"]')].filter(e=>visible(e)&&e.isContentEditable);
 const dialog=editors.length===1?editors[0].closest('[role="dialog"]'):null;
 if(!dialog)return reject(editors.length>1?'multiple_editors':'editor_missing');
 const articles=scope=>[...scope.querySelectorAll('article')].filter(a=>visible(a)&&!a.closest('[data-testid="quoteTweet"],div[role="link"]'));
 // X can render the target preview beside the inner editor wrapper but
 // still inside the nearest common reply dialog. Never search outside it.
 const parentDialog=dialog.parentElement?.closest('[role="dialog"]');
 const scope=!articles(dialog).length&&parentDialog&&articles(parentDialog).length===1?parentDialog:dialog;
 if([...scope.querySelectorAll('[data-testid="attachments"], [role="alert"], [aria-busy="true"]')].some(visible))return reject('composer_busy_or_blocked');
 const targetLinks=articles(scope).flatMap(a=>[...a.querySelectorAll('time')]).filter(t=>visible(t)&&!t.closest('[data-testid="quoteTweet"],div[role="link"]')).map(t=>t.closest('a[href]')?.href?.toLowerCase()).filter(Boolean);
 const targets=[...new Set(targetLinks)];
 const expectedUrl=`https://x.com/${targetHandle}/status/${targetId}`.toLowerCase();
 if(targets.length){if(targets.length!==1||targets[0]!==expectedUrl)return reject('target_link_mismatch');}
 else {
  // Reply previews omit the status anchor. Bind the complete preview to the
  // previously verified target and its still-present exact background link.
  if(!expectedTarget||expectedTarget.id!==targetId||expectedTarget.handle!==targetHandle||!expectedTarget.content||!Number.isFinite(Date.parse(expectedTarget.createdAt)))return reject('target_snapshot_invalid');
  const column=document.querySelector('[data-testid="primaryColumn"]')||document.querySelector('main');
  const backgrounds=[...column?.querySelectorAll('article')||[]].filter(a=>visible(a)&&!a.closest('[role="dialog"]')&&[...a.querySelectorAll('time')].some(t=>t.closest('article')===a&&!t.closest('[data-testid="quoteTweet"],div[role="link"]')&&t.closest('a[href]')?.href?.toLowerCase()===expectedUrl));
  // The detail page can render more blank lines than the reply preview.
  const comparableText=text=>text.replace(/\r\n?/g,'\n').replace(/\n{3,}/g,'\n\n');
  const expectedBody=comparableText(expectedTarget.content);
  const matches=(article,mediaPreview=false)=>{
   const own=e=>e.closest('article')===article&&!e.closest('[data-testid="quoteTweet"],div[role="link"]');
   const texts=[...article.querySelectorAll('[data-testid="tweetText"]')].filter(e=>visible(e)&&own(e));
   const times=[...article.querySelectorAll('time')].filter(e=>visible(e)&&own(e));
   const authors=[...article.querySelectorAll('a[href]')].filter(e=>visible(e)&&own(e)&&!e.closest('[data-testid="tweetText"]')).map(a=>a.href.toLowerCase());
   const avatars=[...article.querySelectorAll('[data-testid^="UserAvatar-Container-"]')].filter(e=>visible(e)&&own(e)).map(e=>e.getAttribute('data-testid').slice('UserAvatar-Container-'.length).toLowerCase());
   const body=texts.length===1?comparableText(renderedXText(texts[0])):null;
   // X appends its media short URL to an unlinked reply preview. Only that
   // suffix may differ, with owned media on the verified background post.
   const mediaText=mediaPreview&&body?.startsWith(expectedBody)&&/^\s+https:\/\/\s*pic\.x\.com\/[A-Za-z0-9]+$/.test(body.slice(expectedBody.length));
   return (body===expectedBody||mediaText)&&times.length===1&&times[0].getAttribute('datetime')===expectedTarget.createdAt&&new Set(avatars).size===1&&avatars[0]===targetHandle.toLowerCase()&&authors.includes(`https://x.com/${targetHandle}`.toLowerCase());
  };
  if(backgrounds.length!==1||!matches(backgrounds[0]))return reject('background_target_unverified');
  const photo=[...backgrounds[0].querySelectorAll('a[href]')].some(a=>visible(a)&&a.closest('article')===backgrounds[0]&&!a.closest('[data-testid="quoteTweet"],div[role="link"]')&&a.href.toLowerCase().startsWith(expectedUrl+'/photo/')&&/^\d+$/.test(a.href.split('/').pop())&&a.querySelector('[data-testid="tweetPhoto"],img[src*="pbs.twimg.com/media/"]'));
  const video=[...backgrounds[0].querySelectorAll('[data-testid="videoPlayer"] [data-testid="videoComponent"] video')].some(v=>visible(v)&&v.closest('article')===backgrounds[0]&&!v.closest('[data-testid="quoteTweet"],div[role="link"]'));
  const previews=articles(scope);
  if(previews.length!==1||!matches(previews[0],photo||video))return reject(previews.length?'target_preview_unverified':'target_preview_missing');
 }
 const editor=editors[0],text=renderedXText(editor).replace(/\r\n?/g,'\n');
 const buttons=[...dialog.querySelectorAll('[data-testid="tweetButton"], [data-testid="tweetButtonInline"]')].filter(visible);
 const ready=text===content&&buttons.length===1&&!buttons[0].disabled&&buttons[0].getAttribute('aria-disabled')!=='true';
 if(action==='diagnose')return text.trim()?reject('existing_draft'):{ready:true,reason:'focus_not_confirmed'};
 if(action==='focus'){if(text.trim())return null;editor.focus();return document.activeElement===editor;}
 if(action==='submit'){if(!ready)return null;if(submitBy&&Date.now()>Date.parse(submitBy))return 'expired';buttons[0].click();return true;}
 return {empty:!text.trim(),ready,text};
}
