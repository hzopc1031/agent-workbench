import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const x = 'https://x.com';
const home = x + '/home';
const source = process.env.MAITIAN_REPO
  ? pathToFileURL(path.join(path.resolve(process.env.MAITIAN_REPO), 'src') + path.sep)
  : new URL('../maitian/src/', import.meta.url);

function permittedReplies() {
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
  const column = document.querySelector('[data-testid="primaryColumn"]') ?? document.querySelector('main');
  const links = [];
  // 新版前端没有 data-testid：回复按钮看 aria-label，链接取 status 地址。
  if (!document.querySelector('[data-testid="tweetText"]')) {
    for (const card of column?.querySelectorAll('article') ?? []) {
      if (!visible(card)) continue;
      const link = [...card.querySelectorAll('a[href*="/status/"]')].map(node => node.href)
        .find(href => /^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}\/status\/[1-9]\d{9,19}$/.test(href));
      if (!link) continue;
      const reply = [...card.querySelectorAll('button[aria-label]')].find(node => /回复/.test(node.getAttribute('aria-label') || ''));
      if (!reply || reply.disabled || reply.getAttribute('aria-disabled') === 'true') continue;
      links.push([link.toLowerCase(), true]);
    }
    return links;
  }
  for (const card of column?.querySelectorAll('article') ?? []) {
    if (!visible(card)) continue;
    const own = node => node.closest('article') === card && !node.closest('[data-testid="quoteTweet"],div[role="link"]');
    if ([...card.querySelectorAll('[data-testid="placementTracking"], [data-testid="socialContext"]')]
      .some(node => own(node) && /promoted|广告|推广|スポンサー/iu.test(node.innerText))) continue;
    const buttons = [...card.querySelectorAll('button[data-testid="reply"]')].filter(node => own(node) && visible(node));
    if (buttons.length !== 1 || buttons[0].disabled || buttons[0].getAttribute('aria-disabled') === 'true') continue;
    const link = [...card.querySelectorAll('time')].find(node => own(node) && visible(node))?.closest('a[href]')?.href;
    if (/^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}\/status\/[1-9]\d{9,19}$/.test(link ?? '')) {
      const expanded = ![...card.querySelectorAll('[data-testid="tweet-text-show-more-link"]')].some(own);
      links.push([link.toLowerCase(), expanded]);
    }
  }
  return links;
}

async function visibleIdentity(page, view, expected, location) {
  for (let attempt = 0; attempt < 16; attempt++) {
    const actual = await page.evaluate(view);
    const account = actual.handle?.replace(/^@/, '').toLowerCase();
    if (actual.login || (account && account !== expected.toLowerCase())) throw Error('X 专用浏览器未登录或账号不符');
    if (account && new URL(actual.url).origin === x && new URL(actual.url).pathname === location) return;
    await delay(350);
  }
  throw Error('未能核实 X 页面和登录账户');
}

async function loadCards(page, visibleXPosts) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const cards = await page.evaluate(visibleXPosts);
    if (cards.length) return cards;
    if (await page.evaluate(() => Boolean(document.querySelector('[data-testid="emptyState"]')))) return [];
    await delay(1000);
  }
  throw Error('X 搜索未返回可读取的公开结果');
}

export async function collectXReplyCandidates({ accountKey, queries, cutoff, excluded }) {
  const load = name => import(new URL(name + '.mjs', source));
  const [{ sharedXRoute }, { withLaunchedXBrowser, withOwnedXPage }, { visibleXIdentity, visibleXPosts }] = await Promise.all(
    ['x-shared-routes','x-shared-browser','l1-x-dom'].map(load));
  const route = sharedXRoute(accountKey);
  const minimum = cutoff - 36 * 60 * 60 * 1000;
  const since = new Date(minimum).toISOString().slice(0, 10);
  const cleanup = [];
  const results = await withLaunchedXBrowser(route, (browser, startup) => withOwnedXPage(browser, async page => {
    await page.goto(home);
    await visibleIdentity(page, visibleXIdentity, route.handle, '/home');
    const groups = {};
    for (const [category, query] of Object.entries(queries)) {
      const url = new URL('/search', x);
      url.searchParams.set('q', `${query} -filter:replies -filter:retweets since:${since}`);
      url.searchParams.set('f', 'live');
      await page.goto(url.href);
      await visibleIdentity(page, visibleXIdentity, route.handle, '/search');
      const found = new Map();
      const needsDetail = new Map();
      for (let screen = 0; screen < 2; screen++) {
        const cards = await loadCards(page, visibleXPosts);
        if (!cards.length) break;
        const permitted = new Map(await page.evaluate(permittedReplies));
        for (const card of cards) {
          const date = Date.parse(card.created_at);
          if (card.kind !== 'original' || !card.url || !permitted.has(card.url.toLowerCase()) ||
            card.permalinkAuthor?.toLowerCase() === route.handle.toLowerCase() || excluded.has(card.id) || date < minimum || date > cutoff ||
            !Number.isFinite(date) || !card.text?.trim() || card.text.length > 4000) continue;
          const candidate = { id:card.id, url:card.url, author:card.permalinkAuthor, at:card.created_at, text:card.text, language:card.language };
          if (permitted.get(card.url.toLowerCase())) found.set(card.id, candidate);
          else needsDetail.set(card.id, candidate);
        }
        if (found.size >= 8 || screen === 1) break;
        await page.evaluate(() => window.scrollBy({ top: innerHeight * .75, behavior:'instant' }));
        await delay(500);
      }
      for (const candidate of [...needsDetail.values()].slice(0, category === 'practice' ? 6 : 3)) {
        if (found.size >= 10 || found.has(candidate.id)) continue;
        await page.goto(candidate.url);
        const cards = await loadCards(page, visibleXPosts);
        const card = cards.find(item => item.id === candidate.id && item.url === candidate.url);
        const permitted = new Map(await page.evaluate(permittedReplies));
        if (card?.text?.trim() && card.text.length <= 4000 && permitted.get(candidate.url.toLowerCase())) {
          found.set(candidate.id, { ...candidate, text:card.text, language:card.language });
        }
      }
      groups[category] = [...found.values()].slice(0, 10);
    }
    return groups;
  }, { startup, onCleanup:item=>cleanup.push(item) }), { onCleanup:item=>cleanup.push(item) });
  if (!cleanup.length || cleanup.some(item=>!item.closed)) throw Error('未确认本轮的 X 读取标签已关闭');
  return results;
}
