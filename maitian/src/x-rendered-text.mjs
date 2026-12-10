// Shared by serialized DOM readers. Never removes emoji from expected content.
export function renderedXText(element){
 if(!element)return '';
 if(![...element.querySelectorAll('img[alt]')].some(i=>i.src.includes('/emoji/')))return element.innerText;
 const read=n=>{
  if(n.nodeType===3)return n.textContent;
  if(n.nodeType!==1)return '';
  const css=getComputedStyle(n);if(css.display==='none'||css.visibility==='hidden')return '';
  if(n.tagName==='BR')return '\n';
  if(n.tagName==='IMG')return n.src.includes('/emoji/')?n.getAttribute('alt')||'':'';
  return [...n.childNodes].map(read).join('');
 };
 return read(element);
}
// Draft.js represents a blank paragraph as a block with a placeholder BR.
export function renderedXEditorText(editor){
 const blocks=[...editor.querySelectorAll('[data-block="true"]')];
 if(!blocks.length)return renderedXText(editor);
 return blocks.map(block=>!block.textContent&&block.querySelector('br')&&!block.querySelector('img')
  ?'':renderedXText(block)).join('\n');
}
// 2026-12 起 X 给部分账号发了新版前端：没有 data-testid、没有 <time datetime>，回复框是 textarea。
// 这三个帮助函数跟着序列化一起送进页面，别装到 window 上。
export const modernPage = () => !document.querySelector('[data-testid="tweetText"]');
export const modernReplyLabel = label => /^(?:回复|Reply)(?:[：:\s]|$)|[。.!]\s*(?:回复|Reply)$/i.test(label || '');
export const modernTime = text => {
 const label = (text || '').trim();
 const absolute = /^(\d{1,2}):(\d{2})\s*·\s*(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(label);
 if (absolute) {
  const [, hour, minute, year, month, day] = absolute.map(Number);
  const date = new Date(year, month - 1, day, hour, minute);
  if (date.getMonth() === month - 1 && date.getDate() === day && date.getHours() === hour && date.getMinutes() === minute) return date.toISOString();
 }
 const m = /^(\d+)\s*(秒|分钟|小时|天|周|个月|月|s|m|h|d|w)(?:前)?$/i.exec(label);
 if (m) {
  const unit = {秒:1e3,分钟:60e3,小时:3600e3,天:86400e3,周:604800e3,个月:2592000e3,月:2592000e3,s:1e3,m:60e3,h:3600e3,d:86400e3,w:604800e3}[m[2].toLowerCase()];
  const date = new Date(Date.now() - Number(m[1]) * unit);
  if (Number.isFinite(date.getTime())) return date.toISOString();
 }
 const day = /^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日$/.exec(label);
 if (day) {
  const now = new Date(), year = day[1] ? Number(day[1]) : now.getFullYear();
  const date = new Date(year, Number(day[2]) - 1, Number(day[3]));
  if (!day[1] && date > now) date.setFullYear(year - 1);
  if (date.getMonth() === Number(day[2]) - 1 && date.getDate() === Number(day[3])) return date.toISOString();
 }
 return null;
};
export const modernArticle = article => {
 const own = el => el.closest('article') === article;
 const body = [...article.querySelectorAll('.whitespace-pre-wrap.letterforms-chirp')].find(own);
 const authorLink = [...article.querySelectorAll('a[href^="/"]')].find(a => own(a) && /^\/@?[A-Za-z0-9_]{1,15}$/.test(a.pathname) &&
  a.innerText.trim().toLowerCase() === '@' + a.pathname.slice(1).toLowerCase());
 const author = authorLink?.pathname.slice(1);
 if (!author || !body) return null;
 const status = [...article.querySelectorAll('a[href*="/status/"]')].find(a => own(a) && !body.contains(a) && a.origin === 'https://x.com' &&
  /^\/[A-Za-z0-9_]{1,15}\/status\/\d+$/.test(a.pathname) && a.pathname.split('/')[1].toLowerCase() === author.toLowerCase());
 if (!status) return null;
 const [, handle, , id] = status.pathname.split('/');
 const label = status.innerText;
 const context = [...article.querySelectorAll('span,div')].filter(el => own(el) && !el.children.length && !body.contains(el))
  .map(el => el.innerText.trim());
 const imageCount = [...article.querySelectorAll('a[href*="/photo/"]')].filter(a => own(a) &&
  a.pathname.toLowerCase().startsWith(status.pathname.toLowerCase() + '/photo/') && [...a.querySelectorAll('img')].some(i => i.naturalWidth > 0 && i.getClientRects().length)).length;
 const showMore = [...article.querySelectorAll('a[href],button')].find(a => own(a) && /^(?:Show more|显示更多|展开更多)$/i.test(a.innerText.trim()) && (body.contains(a) || a.pathname === status.pathname));
 return { id, handle, author, url: status.origin + status.pathname, body, content: (renderedXText(body) || '').trim(),
  createdAt: modernTime(label), minutePrecision: /·/.test(label), imageCount, showMore,
  pinned:context.some(t=>/^(置顶|已置顶|Pinned)$/i.test(t)),
  repost:context.some(t=>/转帖了|已转帖|转推了|reposted|retweeted/i.test(t)),
  reply:context.some(t=>/^(回复|Replying to)\s*@/i.test(t)) };
};
// Explicit lexical dependency: browser functions are serialized, so their module
// imports do not travel with fn.toString(). Do not install anything on window.
export function xPageExpression(fn,args=[]){return `(()=>{const renderedXText=${renderedXText.toString()};const renderedXEditorText=${renderedXEditorText.toString()};const modernPage=${modernPage.toString()};const modernReplyLabel=${modernReplyLabel.toString()};const modernTime=${modernTime.toString()};const modernArticle=${modernArticle.toString()};return (${fn.toString()})(...${JSON.stringify(args)});})()`;}
