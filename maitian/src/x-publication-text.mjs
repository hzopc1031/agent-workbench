// X may visually wrap a URL across lines and show an ellipsis or omit www.
// Keep all surrounding text verbatim. Restore only independently verified links.
export async function canonicalPostText(tokens, expected, lookup) {
  const original=new Set(expected.match(/https?:\/\/[^\s<>"\u3000]+/g) ?? []);
  const links={}, parts=[];
  for (const token of tokens) {
    if (typeof token.t==='string') { parts.push(token.t); continue; }
    const href=token.href;
    const destination=original.has(href)?href:/^https:\/\/t\.co\/[a-zA-Z0-9]+$/.test(href)?await lookup(href):null;
    if (!original.has(destination)) throw Error('原帖链接的实际目标与定稿不一致');
    links[href]=destination; parts.push(destination);
  }
  if (parts.join('')!==expected) throw Error('公开原帖与定稿全文不一致');
  return {text:expected,links};
}

export function visiblePostTokens(url) {
  const bodies=[...document.querySelectorAll('article')].filter(a=>a.getClientRects().length).flatMap(article=>{
    if([...article.querySelectorAll('time')].some(t=>t.closest('article')===article && t.closest('a')?.href===url)){
      const body=[...article.querySelectorAll('[data-testid="tweetText"]')].find(e=>e.closest('article')===article &&
        !e.closest('[data-testid="quoteTweet"],div[role="link"]'));
      return body?[body]:[];
    }
    const post=modernArticle(article);
    return post?.url===url?[post.body]:[];
  });
  if (bodies.length!==1) return null;
  const [body]=bodies;
  const tokens=[];
  function walk(n) {
    if (n.nodeType===3) { tokens.push({t:n.textContent}); return; }
    if (n.nodeType!==1) return;
    const s=getComputedStyle(n);
    if (s.display==='none'||s.visibility==='hidden') return;
    if (n.tagName==='A') {tokens.push({href:n.href});return;}
    if (n.tagName==='BR') {tokens.push({t:'\n'});return;}
    if (n.tagName==='IMG') {if(n.src.includes('/emoji/'))tokens.push({t:n.alt});return;}
    for(const c of n.childNodes) walk(c);
  }
  walk(body);return tokens;
}
