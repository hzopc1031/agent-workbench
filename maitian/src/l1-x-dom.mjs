import {inDayWindow} from './l1-collection-window.mjs';
import {renderedXText} from './x-rendered-text.mjs';
// 序列化到 Runtime.evaluate 的函数只读取已渲染 DOM；不读取 storage/框架状态或调用 X 接口。
export function visibleXIdentity() {
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
  // 只认当前账号切换器，不把正在浏览的主页作者当作登录账号。
  // 旧版是 SideNav_AccountSwitcher_Button；新版没有 testid，只有 aria-label「账号菜单」。
  const controls = [...document.querySelectorAll('[data-testid="SideNav_AccountSwitcher_Button"], button[aria-label="账号菜单"]')].filter(visible);
  const signals = controls.flatMap(el => {
    const tagged = (el.innerText || '').match(/@[A-Za-z0-9_]+/g) || [];
    const names = [...el.querySelectorAll('[data-testid="UserScreenName"]')].filter(visible)
      .map(node => node.innerText.trim()).filter(text => /^[A-Za-z0-9_]{1,15}$/.test(text));
    // Collapsed navigation renders only the avatar. Its explicit test id belongs
    // to the current account switcher; profile/tweet avatars outside it never count.
    const avatars = [...el.querySelectorAll('[data-testid^="UserAvatar-Container-"]')].filter(visible)
      .map(node => node.getAttribute('data-testid')?.match(/^UserAvatar-Container-([A-Za-z0-9_]{1,15})$/)?.[1]).filter(Boolean);
    return [...tagged,...names,...avatars];
  });
  const normalize = value => value.replace(/^@/,'').toLowerCase();
  const handles = signals.filter((value,index)=>signals.findIndex(other=>normalize(other)===normalize(value))===index);
  const login = [...document.querySelectorAll('input[autocomplete="username"], [data-testid="loginButton"], a[href="/i/flow/login"]')].some(visible) ||
    /电子邮箱或用户名|Phone, email, or username|手机号码、邮箱地址或用户名/.test(document.body?.innerText || '') && [...document.querySelectorAll('input[type="text"],input[name="text"]')].some(visible);
  const loginRoute = /^https:\/\/x\.com\/i\/(?:flow\/login|jf\/onboarding)(?:\/|[?#]|$)/i.test(location.href);
  return { handle: handles.length === 1 ? handles[0] : null, url: location.href, login: !handles.length && (login || loginRoute) };
}
export function visibleXLoginNotice(){
 if(location.origin!=='https://x.com'||!/^\/i\/(?:flow\/login|jf\/onboarding)(?:\/|$)/.test(location.pathname))return null;
 const notices=[...document.querySelectorAll('[role="alert"],[aria-live="assertive"]')].filter(e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=='hidden').map(e=>e.innerText.trim()).filter(Boolean);
 return notices.length?notices.at(-1).slice(0,2000):null;
}

export function visibleXFollowers(account) {
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
  return [...document.querySelectorAll('a[href$="/verified_followers"],a[href$="/followers"]')]
    .filter(visible).filter(a => new RegExp(`^/${account}/(?:verified_followers|followers)$`,'i').test(new URL(a.href, location.href).pathname))
    .map(a => a.innerText.trim());
}

export function visibleXPosts() {
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
  const result = [];
  // 2026-12 起 X 给部分账号发了新版前端：没有 data-testid，正文没有标记，时间只有「8秒」「3小时」这种相对文本。
  // 这里按结构读：作者链接、status 链接、头三行（名字/@账号/时间）、其余当正文。
  if (!document.querySelector('[data-testid="tweetText"]')) {
    const relative = text => {
      const m = /^(\d+)\s*(秒|分钟|小时|天|周|个月|月)/.exec(text);
      if (m) {
        const unit = { 秒: 1e3, 分钟: 60e3, 小时: 3600e3, 天: 86400e3, 周: 7 * 86400e3, 个月: 30 * 86400e3, 月: 30 * 86400e3 }[m[2]];
        return new Date(Date.now() - Number(m[1]) * unit).toISOString();
      }
      const md = /^(\d{1,2})月(\d{1,2})日/.exec(text);
      if (md) {
        const now = new Date();
        let at = new Date(now.getFullYear(), Number(md[1]) - 1, Number(md[2]));
        if (at > now) at = new Date(now.getFullYear() - 1, Number(md[1]) - 1, Number(md[2]));
        return at.toISOString();
      }
      return null;
    };
    for (const article of document.querySelectorAll('article')) {
      if (!visible(article)) continue;
      const link = [...article.querySelectorAll('a[href*="/status/"]')]
        .map(node => new URL(node.href, location.href)).find(u => /^\/[A-Za-z0-9_]+\/status\/\d+$/.test(u.pathname));
      if (!link) continue;
      const author = [...article.querySelectorAll('a[href]')].map(node => new URL(node.href, location.href).pathname)
        .map(path => path.match(/^\/([A-Za-z0-9_]+)$/)?.[1]).find(Boolean) || null;
      const lines = (article.innerText || '').split('\n').map(line => line.trim()).filter(Boolean);
      const head = lines.slice(0, 3);
      const rest = lines.slice(3).filter(line => !/^\d+(?:[.,]\d+)?[万KM]?$/.test(line) && !/^(置顶|已置顶|Pinned)$/i.test(line));
      const repost = /转帖了|已转帖|转推了|reposted|retweeted/i.test(head.join(' '));
      const reply = /^回复\s*@/.test(rest[0] || '');
      const body = rest.filter(line => !/^回复\s*@/.test(line));
      const [, author2, , id] = link.pathname.split('/');
      result.push({ id, author, permalinkAuthor: author2, url: `https://x.com/${author2}/status/${id}`,
        created_at: relative(head[2] || ''), text: body.join('\n'), language: null,
        pinned: false, kind: repost ? 'repost' : reply ? 'reply' : 'original' });
    }
    return result;
  }
  for (const article of document.querySelectorAll('article')) {
    if (!visible(article)) continue;
    const owned = el => el.closest('article') === article && !el.closest('[data-testid="quoteTweet"],div[role="link"]');
    const header = [...article.querySelectorAll('[data-testid="User-Name"]')].find(el => visible(el) && owned(el));
    const authorLinks = header ? [...header.querySelectorAll('a[href]')].filter(visible) : [];
    const author = authorLinks.map(a => new URL(a.href, location.href).pathname.match(/^\/([A-Za-z0-9_]+)$/)?.[1]).find(Boolean) || null;
    // 主帖的 time/permalink 必须来自主帖头；排除引用卡片中的链接/时间。
    const time = [...article.querySelectorAll('time')].find(el => visible(el) && owned(el));
    const link = time?.closest('a[href]') || [...article.querySelectorAll('a[href]')].find(el => visible(el) && owned(el) && !el.closest('[data-testid="tweetText"]') && /^\/[A-Za-z0-9_]+\/status\/\d+$/.test(new URL(el.href, location.href).pathname));
    let match = null;
    if (link) { const u = new URL(link.href, location.href); if (['x.com', 'www.x.com', 'twitter.com'].includes(u.hostname)) match = u.pathname.match(/^\/([A-Za-z0-9_]+)\/status\/(\d+)$/); }
    const context = [...article.querySelectorAll('[data-testid="socialContext"]')].filter(el => visible(el) && owned(el)).map(el => el.innerText).join(' ');
    const repost = /reposted|retweeted|转推|转帖|转发了|已转帖|リポスト/i.test(context) || [...article.querySelectorAll('[data-testid="socialContext"] [data-testid="retweet"]')].some(el => visible(el) && owned(el));
    // 回复提示是正文外的渲染文本；正文中提到 “Replying to” 不算回复。
    const reply = [...article.querySelectorAll('[data-testid="replyingTo"], div, span')].some(el => visible(el) && owned(el) && !el.closest('[data-testid="tweetText"]') && !el.querySelector('[data-testid="tweetText"]') &&
      (el.getAttribute('data-testid') === 'replyingTo' || /^(?:Replying to\s+@|回复\s*@|返信先[:：])/i.test((el.innerText || '').trim())));
    const body = [...article.querySelectorAll('[data-testid="tweetText"]')].find(el => owned(el));
    const text = renderedXText(body);
    const quote = [...article.querySelectorAll('[data-testid="quoteTweet"],div[role="link"]')].some(el => visible(el) &&
      [...el.querySelectorAll('a[href]')].some(a => visible(a) && /^\/[A-Za-z0-9_]+\/status\/\d+$/.test(new URL(a.href, location.href).pathname)));
    result.push({ id: match?.[2] || null, author, permalinkAuthor: match?.[1] || null,
      url: match ? `https://x.com/${match[1]}/status/${match[2]}` : null,
      created_at: time?.getAttribute('datetime') || null, text, language: body?.getAttribute('lang') || null, pinned:/pinned|置顶/i.test(context), kind: repost ? 'repost' : reply ? 'reply' : quote ? 'quote' : 'original' });
  }
  return result;
}

export function visibleXMetricLabel(id, account) {
  const visible = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden'; };
  for (const article of document.querySelectorAll('article')) {
    if (!visible(article)) continue;
    // 目标必须是主帖时间链接，不能仅因引用卡片含目标 permalink 而选中别的 article。
    const times = [...article.querySelectorAll('time')].filter(el => visible(el) && el.closest('article') === article && !el.closest('[data-testid="quoteTweet"],div[role="link"]'));
    const matched = times.some(el => {
      const a = el.closest('a[href]'); if (!a) return false;
      const u = new URL(a.href, location.href);
      return ['x.com', 'www.x.com', 'twitter.com'].includes(u.hostname) && u.pathname.toLowerCase() === `/${account}/status/${id}`.toLowerCase();
    });
    if (!matched) continue;
    const owned = el => visible(el) && el.closest('article') === article && !el.closest('[data-testid="quoteTweet"],div[role="link"]');
    const group = [...article.querySelectorAll('[role="group"][aria-label]')].find(owned);
    const metricButtons = ['reply','retweet','unretweet','like','unlike','bookmark','removeBookmark'];
    const buttons = [...article.querySelectorAll('button[data-testid][aria-label]')]
      .filter(el => owned(el) && metricButtons.includes(el.getAttribute('data-testid')));
    // Keep the aggregate label first. Visible action labels supply fields that it omits.
    return [group, ...buttons].map(el => el?.getAttribute('aria-label')).filter(Boolean).join('，') || null;
  }
  return null;
}

export function scrollXProfile() {
  const el = document.scrollingElement || document.documentElement;
  const atEnd = el.scrollTop + innerHeight >= el.scrollHeight - 12;
  // Smooth animation stops in hidden Chrome tabs; discovery must progress there too.
  window.scrollBy({ top: Math.max(400, innerHeight * 0.7), behavior: 'instant' });
  return atEnd;
}

// 与原 metrics.num 的公开数值换算一致，缺项一律 null。
export function xNumber(value) {
  if (value == null) return null;
  const m = String(value).replace(/,/g, '').trim().match(/^(\d+(?:\.\d+)?)\s*([万亿KMW])?(?:\s|$)/i);
  return m ? Math.round(Number(m[1]) * ({ 万: 1e4, 亿: 1e8, k: 1e3, m: 1e6, w: 1e4 }[(m[2] || '').toLowerCase()] || 1)) : null;
}
export function parseXLabel(label) {
  const fields = {
    views: 'views?|次观看|次查看|次浏览',
    likes: 'likes?|个赞|次点赞|喜欢(?:次数)?',
    comments: 'repl(?:y|ies)|(?:条|次)?回复',
    favorites: 'bookmarks?|(?:次|个)?书签',
    shares: 'reposts?|retweets?|次转帖|次转推',
  };
  return Object.fromEntries(Object.entries(fields).map(([key, names]) => [key, xNumber((String(label || '').match(new RegExp(`([\\d,.]+\\s*[KMW万亿]?)\\s*(?:${names})(?=\\b|[\\p{P}\\s]|$)`, 'iu')) || [])[1])]));
}

export function selectXPosts(cards, now = new Date(), account, window = null) {
  if(!/^[A-Za-z0-9_]{1,15}$/.test(account || ''))throw new Error('需要已校验的 X 预期账号');
  const posts = new Map(), skipped = { unknownTime: 0, outsideWindow: 0, excluded: 0 };
  for (const card of cards) {
    if (!/^\d+$/.test(card.id || '') || card.author?.toLowerCase() !== account?.toLowerCase() || card.permalinkAuthor?.toLowerCase() !== account?.toLowerCase() || !['original', 'quote'].includes(card.kind)) { skipped.excluded++; continue; }
    if (!card.created_at || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(card.created_at) || !Number.isFinite(Date.parse(card.created_at))) { skipped.unknownTime++; continue; }
    const age = new Date(now).getTime() - Date.parse(card.created_at);
    if (window ? !inDayWindow(card.created_at, window) : age < 0 || age > 30 * 86400000) { skipped.outsideWindow++; continue; }
    posts.set(card.id, { ...card, url: `https://x.com/${account}/status/${card.id}` });
  }
  return { posts: [...posts.values()], skipped };
}
