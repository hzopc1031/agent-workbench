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
export const modernTime = text => {
 const m = /^(\d+)\s*(秒|分钟|小时|天|周)/.exec(text || '');
 if (!m) return null;
 const unit = {秒:1e3,分钟:60e3,小时:3600e3,天:86400e3,周:7*86400e3}[m[2]];
 return new Date(Date.now() - Number(m[1]) * unit).toISOString();
};
export const modernArticle = article => {
 const link = [...article.querySelectorAll('a[href*="/status/"]')].map(a => new URL(a.href, location.href)).find(u => /^\/[A-Za-z0-9_]+\/status\/\d+$/.test(u.pathname));
 if (!link) return null;
 const [, handle, , id] = link.pathname.split('/');
 const author = [...article.querySelectorAll('a[href]')].map(a => new URL(a.href, location.href).pathname).map(p => p.match(/^\/([A-Za-z0-9_]+)$/)?.[1]).find(Boolean) || null;
 const lines = (article.innerText || '').split('\n').map(l => l.trim()).filter(Boolean);
 const head = lines.slice(0, 3);
 const rest = lines.slice(3).filter(l => !/^\d+(?:[.,]\d+)?[万KM]?$/.test(l));
 return { id, handle, author, url: `https://x.com/${handle}/status/${id}`, head, rest,
  createdAt: modernTime(head[2]), content: rest.filter(l => !/^回复\s*@/.test(l)).join('\n') };
};
// Explicit lexical dependency: browser functions are serialized, so their module
// imports do not travel with fn.toString(). Do not install anything on window.
export function xPageExpression(fn,args=[]){return `(()=>{const renderedXText=${renderedXText.toString()};const renderedXEditorText=${renderedXEditorText.toString()};const modernPage=${modernPage.toString()};const modernTime=${modernTime.toString()};const modernArticle=${modernArticle.toString()};return (${fn.toString()})(...${JSON.stringify(args)});})()`;}
