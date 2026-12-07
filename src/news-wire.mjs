// 每小时取材：抓国内新闻平台与英文科技媒体的 AI 报道，按事件聚类，附正文摘要。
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
  { name: 'WIRED', type: 'rss', url: 'https://www.wired.com/feed/tag/ai/latest/rss' }
];

const AI_WORDS = /AI|人工智能|大模型|智能体|模型|算力|芯片|机器人|Agent|GPT|Gemini|Claude|DeepSeek|OpenAI|Anthropic|英伟达|写作|编程助手/i;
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
  for (const [, block] of String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)) {
    const title = plain(block.match(/<title>([\s\S]*?)<\/title>/)?.[1]);
    const link = plain(block.match(/<link>([\s\S]*?)<\/link>/)?.[1]);
    if (!title || !/^https?:\/\//.test(link)) continue;
    const date = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ?? block.match(/<updated>([\s\S]*?)<\/updated>/)?.[1];
    const time = date && !Number.isNaN(Date.parse(date)) ? new Date(date).toISOString() : null;
    items.push({ title, url: new URL(link, base).href, source, time, summary: plain(block.match(/<description>([\s\S]*?)<\/description>/)?.[1]) });
  }
  return items;
}

export function anchorItems(html, source, base) {
  const seen = new Set(), items = [];
  for (const [, href, raw] of String(html).matchAll(/<a\b[^>]*href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/g)) {
    // 门户列表常把发布时间拼在标题后面，例如「… 16:03」。
    const title = plain(raw).replace(/\s+\d{1,2}:\d{2}$/, '');
    if (title.length < 8 || title.length > 80 || !/[\u4e00-\u9fa5]/.test(title) || !(AI_WORDS.test(title) || AI_PEOPLE.test(title))) continue;
    let url;
    try { url = new URL(href, base).href; } catch { continue; }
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
    return { title: first.title, url: first.url, urls: cluster.items.map(item => item.url), time: first.time, summary: first.summary, sources: cluster.sources };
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

export async function collectNews({ at = new Date(), request = fetch, detailLimit = 12, used = new Set() } = {}) {
  const lists = await Promise.allSettled(newsSources.map(async source => {
    const html = await grab(source.url, request);
    return source.type === 'rss' ? rssItems(html, source.name, source.url) : anchorItems(html, source.name, source.url);
  }));
  const cutoff = at.getTime() - 24 * 3600 * 1000;
  const items = lists.flatMap(list => list.status === 'fulfilled' ? list.value : [])
    .filter(item => !item.time || Date.parse(item.time) >= cutoff);
  if (!items.length) throw Error('所有新闻源本轮都没有取到 AI 报道');
  // 同一件事可能从别的平台被抓到：只要这一簇里有一条链接已经存过稿，整簇都不再进候选。
  const candidates = pickCandidates(clusterNews(items).filter(cluster => !cluster.urls.some(url => used.has(url))));
  await Promise.allSettled(candidates.slice(0, detailLimit).map(async candidate => {
    candidate.excerpt = articleExcerpt(await grab(candidate.url, request));
  }));
  return candidates.map(candidate => ({ ...candidate, excerpt: candidate.excerpt ?? candidate.summary ?? '' }));
}

const maitian = process.env.MAITIAN_ORIGIN || 'http://127.0.0.1:8787';
const urlPattern = /https?:\/\/[^\s，。；）)\]】]+/g;

// 一小时一条，别把同一篇稿子连发：最近 24 小时的草稿里出现过的链接和标题都带出来。
export async function recentPosts(at = new Date()) {
  const response = await fetch(maitian + '/api/prep/posts', { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Error('读不到已存草稿：HTTP ' + response.status);
  const { posts = [] } = await response.json();
  const cutoff = at.getTime() - 24 * 3600 * 1000;
  const recent = posts.filter(post => Date.parse(post.createdAt) >= cutoff)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 12);
  return {
    urls: new Set(recent.flatMap(post => [...String(post.master?.content ?? '').matchAll(urlPattern)].map(match => match[0]))),
    titles: recent.map(post => post.master?.title).filter(Boolean)
  };
}

export async function newsWireTool({ at = new Date(), request = fetch, recent = null } = {}) {
  const written = recent ?? (await recentPosts(at));
  const candidates = await collectNews({ at, request, used: written.urls });
  if (!candidates.length) return { text: '最近 24 小时没有新的 AI 报道。', fields: { candidates: [], recentlyWritten: written.titles } };
  const text = candidates.map((item, index) => (index + 1) + '. [' + item.sources.join(' / ') + '] ' + item.title
    + '\n   ' + item.url + (item.time ? '\n   ' + item.time : '')).join('\n');
  return { text, fields: { candidates, recentlyWritten: written.titles } };
}
