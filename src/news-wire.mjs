// 从公开新闻源取材，按报道时间筛选并按事件聚类。
// 只做取数，不判断能不能发；选题、质量与热度评审交给下游 Agent 节点。

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export const newsSources = [
  { name: '量子位', type: 'rss', url: 'https://www.qbitai.com/feed' },
  { name: '澎湃科技', type: 'html', url: 'https://www.thepaper.cn/channel_119908' },
  { name: '新华网科技', type: 'html', url: 'http://www.news.cn/tech/' },
  { name: '网易科技', type: 'html', url: 'https://tech.163.com/' },
  { name: '凤凰科技', type: 'html', url: 'https://tech.ifeng.com/' },
  { name: '凤凰资讯', type: 'html', url: 'https://news.ifeng.com/' },
  { name: '东方财富', type: 'html', url: 'https://finance.eastmoney.com/' },
  { name: '钛媒体', type: 'html', url: 'https://www.tmtpost.com/' },
  { name: '新浪科技', type: 'html', url: 'https://tech.sina.com.cn/' },
  { name: 'TechCrunch', type: 'rss', url: 'https://techcrunch.com/category/artificial-intelligence/feed/' },
  { name: 'The Verge', type: 'rss', url: 'https://www.theverge.com/rss/ai-artificial-intelligence/index.xml' },
  { name: 'WIRED', type: 'rss', url: 'https://www.wired.com/feed/tag/ai/latest/rss' },
  { name: '财联社', type: 'html', url: 'https://www.cls.cn/', articlePath: /^\/detail\/\d+$/, publishedAt: clsPublishedAt },
  { name: 'IT之家', type: 'rss', url: 'https://www.ithome.com/rss/', filterTopic: true },
  { name: '博客园 AI', type: 'html', url: 'https://www.cnblogs.com/cate/ai', articlePath: /^\/[^/]+\/p\/\d+(?:\.html)?$/, dedicatedTopic: true },
  { name: 'NVIDIA 官方博客', type: 'rss', url: 'https://blogs.nvidia.com/feed/', filterTopic: true }
];

const AI_WORDS = /\bAI\b|AIGC|人工智能|大模型|智能体|模型|算力|芯片|机器人|Agent|GPT|Gemini|Claude|DeepSeek|OpenAI|Anthropic|NeurIPS|\b(?:open|language|foundation|reasoning|diffusion) models?\b|英伟达|写作|编程助手/i;
const AI_PEOPLE = /黄仁[勋勳]|Jensen Huang|[馬马]斯克|Elon Musk|奥[尔爾]?特曼|Sam Altman|阿莫[代迪伊]|Dario Amodei|哈萨比斯|Demis Hassabis|李[飞飛][飞飛]|Fei-Fei Li|梁文[锋鋒]|杨植麟|闫俊杰|卡帕西|Andrej Karpathy|苏茨克维|Ilya Sutskever|辛顿|Geoffrey Hinton|杨立昆|Yann LeCun|扎克伯格|Mark Zuckerberg/i;

const entities = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ', '&ldquo;': '“', '&rdquo;': '”', '&mdash;': '—', '&middot;': '·' };

export function plain(html = '') {
  return String(html).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&[a-z]+;|&#39;/gi, item => entities[item] ?? ' ')
    .replace(/\s+/g, ' ').trim();
}

export function rssItems(xml, source, base) {
  const items = [];
  for (const [, , block] of String(xml).matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const title = plain(block.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
    const link = plain(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1] ?? block.match(/<link\b[^>]*\bhref=["']([^"']+)/i)?.[1]);
    if (!title || !/^https?:\/\//.test(link)) continue;
    const date = block.match(/<(?:pubDate|published)>([^<]+)<\//i)?.[1];
    const time = date && !Number.isNaN(Date.parse(date)) ? new Date(date).toISOString() : null;
    try {
      items.push({ title, url: new URL(link, base).href, source, time,
        summary: plain(block.match(/<(?:description|summary)\b[^>]*>([\s\S]*?)<\/(?:description|summary)>/i)?.[1]).slice(0, 600) });
    } catch { /* A malformed entry does not discard the rest of the feed. */ }
  }
  return items;
}

export function anchorItems(html, source, base, { articlePath, dedicatedTopic } = {}) {
  const seen = new Set(), items = [];
  for (const [, href, raw] of String(html).matchAll(/<a\b[^>]*href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    // 门户列表常把发布时间拼在标题后面，例如「… 16:03」。
    const title = plain(raw).replace(/\s+\d{1,2}:\d{2}$/, '');
    if (title.length < 8 || title.length > 80 || !/[\u4e00-\u9fa5]/.test(title)) continue;
    let url;
    try { url = new URL(href, base).href; } catch { continue; }
    if (articlePath && !articlePath.test(new URL(url).pathname)) continue;
    if (!dedicatedTopic && !(AI_WORDS.test(title) || AI_PEOPLE.test(title))) continue;
    if (!/^https?:/.test(url) || seen.has(url)) continue;
    seen.add(url);
    items.push({ title, url, source, time: null, summary: '' });
  }
  return items;
}

function bigrams(text) {
  const set = new Set();
  const clean = String(text).replace(/[\s\p{P}]/gu, '');
  for (let i = 0; i < clean.length - 1; i++) set.add(clean.slice(i, i + 2));
  return set;
}

function similarity(a, b) {
  let shared = 0;
  for (const gram of a) if (b.has(gram)) shared++;
  return shared / Math.max(1, Math.min(a.size, b.size));
}

// 同一件事常被多家同时转：标题二元组重合度高的并成一个事件，覆盖家数即热度信号。
export function clusterNews(items, threshold = 0.6) {
  const clusters = [];
  for (const item of items) {
    const grams = bigrams(item.title);
    const hit = clusters.find(cluster => similarity(grams, cluster.grams) >= threshold);
    if (hit) {
      hit.items.push(item);
      if (!hit.sources.includes(item.source)) hit.sources.push(item.source);
      continue;
    }
    clusters.push({ grams, items: [item], sources: [item.source] });
  }
  return clusters.map(cluster => {
    const first = cluster.items.slice().sort((a, b) => (a.time ?? '9') < (b.time ?? '9') ? -1 : 1)[0];
    return { title: first.title, url: first.url, urls: [...new Set(cluster.items.map(item => item.url))],
      time: first.time, summary: first.summary, excerpt: first.excerpt, sources: cluster.sources };
  });
}

export function pickCandidates(clusters, limit = 20) {
  return clusters
    .filter(cluster => cluster.sources.length > 0)
    .sort((a, b) => b.sources.length - a.sources.length
      || Number(AI_PEOPLE.test(b.title)) - Number(AI_PEOPLE.test(a.title))
      || (b.time ?? '').localeCompare(a.time ?? ''))
    .slice(0, limit);
}

async function grab(url, request) {
  const response = await request(url, { redirect: 'follow', signal: AbortSignal.timeout(12000),
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' } });
  if (!response.ok) throw Error('HTTP ' + response.status + ' ' + url);
  return response.text();
}

// 正文摘要只给评委看前 600 字，够判断讲的是什么事、有没有实际信息。
export function articleExcerpt(html) {
  const body = String(html).replace(/<(script|style|nav|header|footer)\b[\s\S]*?<\/\1>/gi, ' ');
  const paragraphs = [...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)]
    .map(match => plain(match[1]))
    .filter(text => text.length >= 20 && !/版权|责任编辑|免责声明|扫码|关注我们|原标题/.test(text));
  const joined = paragraphs.join(' ');
  if (joined) return joined.slice(0, 600);
  return plain(body.match(/<meta\b[^>]*name="description"[^>]*content="([^"]{20,})"/i)?.[1] ?? '');
}

export function articlePublishedAt(html, localOffset = '') {
  const keys = /^(?:article:published_time|bytedance:published_time|datePublished|pubdate|publishdate|publication_date|publish_time|originalpublicationdate)$/i;
  const dates = [...String(html).matchAll(/<meta\b[^>]+>/gi)].flatMap(([tag]) => {
    const attrs = Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)]
      .map(([, key, value]) => [key.toLowerCase(), value]));
    return keys.test(attrs.property ?? attrs.name ?? attrs.itemprop ?? '') ? [attrs.content ?? ''] : [];
  });
  dates.push(...[...String(html).matchAll(/"datePublished"\s*:\s*"([^"]+)"/gi)].map(([, value]) => value));
  for (const value of dates) {
    const date = value.trim().replace(' ', 'T');
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(date)) continue;
    const zone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(date) ? '' : localOffset;
    if (!zone && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(date)) continue;
    const time = Date.parse(date + zone);
    if (Number.isFinite(time)) return new Date(time).toISOString();
  }
  return null;
}

function clsPublishedAt(html) {
  const data = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!data) return null;
  try {
    const seconds = JSON.parse(data).props?.pageProps?.articleDetail?.ctime;
    const time = new Date(seconds * 1000);
    return Number.isFinite(seconds) && Number.isFinite(time.getTime()) ? time.toISOString() : null;
  } catch {
    return null; // A malformed article cannot establish its publication time.
  }
}

const dayMs = 24 * 60 * 60 * 1000;
const withinWindow = (time, end) => Date.parse(time) >= end - dayMs && Date.parse(time) < end;

export async function collectNews({ at = new Date(), request = fetch, detailLimit = 72, used = new Set(), issues = [] } = {}) {
  const end = at.getTime();
  const lists = await Promise.allSettled(newsSources.map(async source => {
    const html = await grab(source.url, request);
    const items = source.type === 'rss' ? rssItems(html, source.name, source.url) : anchorItems(html, source.name, source.url, source);
    return items.filter(item => (!item.time || withinWindow(item.time, end))
      && (!source.filterTopic || AI_WORDS.test(item.title) || AI_PEOPLE.test(item.title))).slice(0, 8)
      .map(item => ({ ...item, config: source }));
  }));
  const queues = lists.map((list, index) => {
    if (list.status === 'fulfilled') return list.value;
    issues.push({ source: newsSources[index].name, reason: list.reason.message });
    return [];
  });
  const unique = new Map();
  for (let rank = 0; rank < 8; rank++) {
    for (const queue of queues) {
      const item = queue[rank];
      if (item && !unique.has(item.url)) unique.set(item.url, item);
    }
  }
  const items = [...unique.values()].slice(0, detailLimit);
  const verified = [];
  for (let start = 0; start < items.length; start += 12) {
    const group = items.slice(start, start + 12);
    const details = await Promise.allSettled(group.map(item => grab(item.url, request)));
    details.forEach((detail, index) => {
      const item = group[index];
      if (detail.status === 'rejected') issues.push({ source: item.source, url: item.url, reason: detail.reason.message });
      const html = detail.status === 'fulfilled' ? detail.value : '';
      const time = articlePublishedAt(html, item.config.type === 'html' ? '+08:00' : '')
        ?? item.config.publishedAt?.(html) ?? item.time;
      if (!time && detail.status === 'fulfilled') issues.push({ source: item.source, url: item.url, reason: '未核实发布时间' });
      if (withinWindow(time, end)) verified.push({ ...item, time, excerpt: articleExcerpt(html) || item.summary });
    });
  }
  return pickCandidates(clusterNews(verified).filter(cluster => !cluster.urls.some(url => used.has(url))), 36);
}

const maitian = process.env.MAITIAN_ORIGIN || 'http://127.0.0.1:8787';
const urlPattern = /https?:\/\/[^\s，。；）)\]】]+/g;

// 带出近三天已发布版本的来源链接、标题和早报内的小标题。
export async function recentPosts(at = new Date(), request = fetch) {
  const response = await request(maitian + '/api/prep/posts', { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error('读不到已发布新闻历史：HTTP ' + response.status);
  const { posts = [] } = await response.json();
  const end = at.getTime();
  const cutoff = end - 3 * dayMs;
  const recent = posts.filter(post => post.column === 'AI热点新闻')
    .flatMap(post => Object.values(post.editions ?? {}))
    .filter(({ state, record }) => {
      const publishedAt = Date.parse(record?.publishedAt ?? record?.finishedAt);
      return state === 'published' && record && !record.test && publishedAt >= cutoff && publishedAt < end;
    });
  return {
    urls: new Set(recent.flatMap(({ content }) => [...String(content ?? '').matchAll(urlPattern)].map(match => match[0]))),
    titles: [...new Set(recent.flatMap(({ title, content }) => [title,
      ...[...String(content ?? '').matchAll(/^\d{1,2}(?:｜|\. )(.+)$/gm)].map(([, heading]) => heading)]).filter(Boolean))]
  };
}

export async function newsWireTool({ placement, at = new Date(placement?.schedule?.at ?? Date.now()), request = fetch, recent = null } = {}) {
  const written = recent ?? (await recentPosts(at));
  const issues = [];
  const stories = await collectNews({ at, request, used: written.urls, issues });
  // The research node opens the originals for shortlisted stories. Send one
  // short excerpt per story so the candidate list fits the CLI's direct input.
  const candidates = stories.map(({ summary, excerpt, ...story }) => ({ ...story, excerpt: excerpt.slice(0, 240) }));
  const window = { from: new Date(at.getTime() - dayMs).toISOString(), until: at.toISOString() };
  const headlines = candidates.map((item, index) => (index + 1) + '. [' + item.sources.join(' / ') + '] ' + item.title
    + '\n   ' + item.url + '\n   ' + item.time).join('\n');
  const failures = issues.map(issue => [issue.source, issue.url, issue.reason].filter(Boolean).join(' ')).join('\n');
  const text = [headlines || '最近 24 小时没有核实到新的候选报道。', failures && '取材缺口\n' + failures].filter(Boolean).join('\n\n');
  return { text, fields: { candidates, recentlyWritten: written.titles, window, issues } };
}
