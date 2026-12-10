import { setTimeout as delay } from 'node:timers/promises';
import { registeredXRoutes } from '../maitian/src/x-shared-routes.mjs';
import { connectDedicatedBrowser } from '../maitian/src/x-draft-editor.mjs';
import { withOwnedXPage } from '../maitian/src/x-shared-browser.mjs';
import { visibleXIdentity } from '../maitian/src/l1-x-dom.mjs';

const origin = process.env.MAITIAN_ORIGIN || 'http://127.0.0.1:8787';
export const xHistoryRoute = '/api/integration/x-history';
export const xHistoryHeader = 'x-workbench-private-x-history';

export async function readMaitianXHistoryWithRetry() {
  try { return await readMaitianXHistory(); }
  catch (error) {
    // A profile timeline or drafts box that X served without its rows is read once more from a new page.
    if (!/响应超时.*Page\.navigate|X 草稿箱未出现可读条目或空状态|无法读取账号主页可见的已发帖/.test(error.message)) throw error;
    await delay(1500);
    return readMaitianXHistory();
  }
}

export async function toolMaitianXHistory() {
  if (!process.env.MAITIAN_X_HISTORY_ORIGIN) return readMaitianXHistoryWithRetry();
  const response = await fetch(process.env.MAITIAN_X_HISTORY_ORIGIN + xHistoryRoute, {
    headers:{ [xHistoryHeader]:'1' }, signal:AbortSignal.timeout(100_000), redirect:'error'
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || '无法读取本机 X 查重资料');
  return result;
}

async function readPage(page, selector, argument, message) {
  for (let attempt = 0; attempt < 16; attempt++) {
    const data = await page.evaluate(selector, argument);
    if (data) return data;
    await delay(1000);
  }
  // What X showed instead of the rows, so a refused timeline can be told from a slow one.
  const shown = await page.evaluate(() => ({ path: location.pathname, tweets: document.querySelectorAll('article').length,
    notice: [...document.querySelectorAll('[data-testid="emptyState"],[role="alert"]')].map(el => el.innerText).join(' ').replace(/\s+/g, ' ').slice(0, 120) }));
  throw Error(message + '（页面：' + JSON.stringify(shown) + '）');
}

function postRows(handle) {
  if (location.pathname.toLowerCase() !== '/' + handle.toLowerCase()) return null;
  const prefix = '/' + handle.toLowerCase() + '/status/';
  const rows = [...document.querySelectorAll('article')].flatMap(article => {
    const time = article.querySelector('time[datetime]');
    if (time) {
      const link = time.closest('a[href]');
      if (!link?.pathname.toLowerCase().startsWith(prefix)) return [];
      const text = article.querySelector('[data-testid="tweetText"]')?.innerText;
      if (!text) return [];
      const sources = [...article.querySelectorAll('[data-testid="tweetText"] a[href]')]
        .map(a => a.href).filter(url => url.startsWith('https://')).slice(0, 5);
      return [{ url: link.href, at: time.dateTime, preview: text.trim().slice(0, 220), sources }];
    }
    // 新版前端没有 data-testid 和 <time>：链接取 status 地址，正文取头三行之后的几行。
    const link = [...article.querySelectorAll('a[href*="/status/"]')].map(a => new URL(a.href, location.href))
      .find(u => u.pathname.toLowerCase().startsWith(prefix));
    if (!link) return [];
    const lines = (article.innerText || '').split('\n').map(line => line.trim()).filter(Boolean);
    const text = lines.slice(3).filter(line => !/^\d+(?:[.,]\d+)?[万KM]?$/.test(line) && !/^回复\s*@/.test(line)).join('\n');
    if (!text) return [];
    return [{ url: link.href, at: '', preview: text.trim().slice(0, 220), sources: [] }];
  });
  return rows.length ? { rows } : null;
}

function draftRows() {
  if (location.pathname !== '/compose/post/unsent/drafts') return null;
  const dialog = [...document.querySelectorAll('[role="dialog"]')].find(el =>
    el.getClientRects().length && el.querySelector('a[href="/compose/post/unsent/drafts"]'));
  if (!dialog) return null;
  const empty = dialog.querySelector('[data-testid="emptyState"]');
  const heading = empty?.querySelector('[data-testid="empty_state_header_text"]')?.innerText.trim();
  const description = empty?.querySelector('[data-testid="empty_state_body_text"]')?.innerText;
  if (empty?.getClientRects().length && /^(保留想法|hold that thought|save your ideas|no drafts)$/i.test(heading ?? '') &&
      /草稿|draft/i.test(description ?? '')) return { rows: [], explicitEmpty: true };
  const items = [...dialog.querySelectorAll('button[role="button"]')].filter(row =>
    row.getClientRects().length && row.innerText.trim().length >= 12 && getComputedStyle(row).visibility === 'visible');
  if (!items.length) {
    // 新版前端没有 testid：草稿页把整页文字当一个整体读，只要出现草稿就算有。
    const text = (dialog.innerText || '').trim();
    if (!text) return null;
    if (/还没有草稿|暂无草稿|No drafts/i.test(text)) return { rows: [], explicitEmpty: true };
    const body = text.split('\n').map(line => line.trim())
      .filter(line => line && !/^(草稿|未发送的帖子|预排期|Drafts|Unscheduled|Scheduled)$/.test(line)).join('\n');
    if (!body) return null;
    return { explicitEmpty: false, rows: [{ preview: body.slice(0, 4000) }] };
  }
  return { explicitEmpty: false, rows: items.map(row => ({ preview: row.innerText.trim().slice(0, 220) })) };
}

export async function readMaitianXHistory({ request = fetch, connect = connectDedicatedBrowser } = {}) {
  const response = await request(origin + '/api/prep/contract', { signal: AbortSignal.timeout(7000), redirect: 'error' });
  if (!response.ok) throw Error('无法读取麦田 X 账号配置');
  const contract = await response.json();
  const account = contract.xAccounts?.find(a => a.id === contract.defaultXAccount)?.handle;
  const route = registeredXRoutes().find(entry => account && entry.handle?.toLowerCase() === account.toLowerCase());
  if (!route) throw Error('麦田默认 X 账号没有已登记的专用浏览器');
  const browser = await connect(route.profile, route.port);
  let pageClosed = false;
  try {
    const result = await withOwnedXPage(browser, async page => {
      await page.goto('https://x.com/home');
      for (let attempt = 0; attempt < 16; attempt++) {
        const actual = await page.evaluate(visibleXIdentity);
        if (actual.login || (actual.handle && actual.handle.replace(/^@/, '').toLowerCase() !== account.toLowerCase()))
          throw Error('麦田所选 X 账号的登录身份不符');
        if (actual.handle && actual.url === 'https://x.com/home') break;
        if (attempt === 15) throw Error('无法核实 X 首页登录账号');
        await delay(400);
      }
      await page.goto('https://x.com/' + account);
      const posts = new Map();
      for (let pageNumber = 0; pageNumber < 6; pageNumber++) {
        const current = await readPage(page, postRows, account, '无法读取账号主页可见的已发帖');
        for (const row of current.rows) posts.set(row.url, row);
        if (posts.size >= 24 || pageNumber === 5) break;
        await page.evaluate(() => { window.scrollBy(0, Math.floor(window.innerHeight * 1.6)); return true; });
        await delay(750);
      }
      await page.goto('https://x.com/compose/post/unsent/drafts');
      const drafts = await readPage(page, draftRows, null, 'X 草稿箱未出现可读条目或空状态');
      const evidence = { account, checkedAt: new Date().toISOString(), posts: [...posts.values()].slice(0, 24),
        drafts: drafts.rows, draftBoxEmpty: drafts.explicitEmpty,
        coverage: '已核实登录账号。已发限主页最多 24 条首屏及滚动可见帖子，草稿为普通帖子草稿箱当前可见条目。' };
      return { text: `已核对 @${account} 主页 ${evidence.posts.length} 条、草稿 ${evidence.drafts.length} 条。`, fields: { evidence } };
    }, { onCleanup: item => { pageClosed = item.closed; } });
    if (!pageClosed) throw Error('未确认本轮的 X 查重标签已关闭');
    return result;
  } finally { browser.close(); }
}
