import { setTimeout as delay } from 'node:timers/promises';

const source = 'https://github.com/trending?since=daily';
const dateInBeijing = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });

export function githubDailyEntries(html) {
  const rows = html.matchAll(/<article\b[^>]*class="[^"]*\bBox-row\b[^"]*"[^>]*>([\s\S]*?)<\/article>/g);
  const entries = [];
  const seen = new Set();
  for (const [, row] of rows) {
    const name = row.match(/<h2\b[^>]*>\s*<a\b[^>]*href="\/([\w.-]+\/[\w.-]+)"/)?.[1];
    const stars = row.match(/([\d,]+)\s+stars? today\b/i)?.[1]?.replace(/,/g, '');
    if (!name || !stars || !Number.isSafeInteger(Number(stars)) || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    entries.push({ name, stars: Number(stars) });
    if (entries.length === 3) break;
  }
  return entries;
}

export async function githubDailySubmission({ at = new Date(), request = fetch, pause = delay } = {}) {
  const date = dateInBeijing.format(new Date(at));
  let entries;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await request(source, { redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Accept: 'text/html', 'Accept-Language': 'en-US', 'User-Agent': 'Agent Workbench' } });
      if (!response.ok) throw Error('GitHub Trending HTTP ' + response.status);
      entries = githubDailyEntries(await response.text());
      if (!entries.length) throw Error('GitHub 日榜没有可核验的项目与星标数据');
      break;
    } catch (error) {
      if (attempt === 2) throw error;
      await pause(1500 * (attempt + 1));
    }
  }
  const title = 'GitHub 今日热榜 · ' + date;
  const sourceUrls = [source, ...entries.map(entry => 'https://github.com/' + entry.name)];
  const lines = entries.map(({ name, stars }, index) => `${index + 1}. ${name} 今日 +${stars} 星 ${sourceUrls[index + 1]}`);
  const content = [title, ...lines, '完整日榜 ' + source].join('\n');
  return { text: content, fields: { decision: 'approved', submission: { title, content, author: 'GitHub Trending',
    sourceUrls, format: 'post', images: [], reviewOnly: false } } };
}
