import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { toolText } from './studio-tool-cli.mjs';
import { deliveryFolder } from './maitian-column.mjs';

const source = 'https://github.com/trending?since=daily';
const dateInBeijing = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short' });
const configURL = new URL('../.local/github-daily.json', import.meta.url);
const columnsURL = new URL('../.local/maitian-columns.json', import.meta.url);
const text = value => (value ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// 卡片版面固定，超宽会渲染失败：总评只放得下三行，各介绍字段沿用提示词里的字数上限。
// 模型偶尔超写，按句读截到上限。
export function clipCardText(value, max) {
  const whole = String(value ?? '').trim();
  if (whole.length <= max) return whole;
  const head = whole.slice(0, max), cut = Math.max(...'。！？，；'.split('').map(mark => head.lastIndexOf(mark)));
  return cut > 0 ? head.slice(0, cut) + (/[，；]/.test(head[cut]) ? '。' : head[cut]) : head;
}

export function githubDailyEntries(html) {
  const rows = html.matchAll(/<article\b[^>]*class="[^"]*\bBox-row\b[^"]*"[^>]*>([\s\S]*?)<\/article>/g);
  const entries = [];
  const seen = new Set();
  for (const [, row] of rows) {
    const name = row.match(/<h2\b[^>]*>\s*<a\b[^>]*href="\/([\w.-]+\/[\w.-]+)"/)?.[1];
    const today = row.match(/([\d,]+)\s+stars? today\b/i)?.[1]?.replace(/,/g, '');
    if (!name || !today || !Number.isSafeInteger(Number(today)) || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const description = text(row.match(/<p class="col-9[^"]*">([\s\S]*?)<\/p>/)?.[1]);
    const lang = text(row.match(/itemprop="programmingLanguage">([^<]+)</)?.[1]) || '其他';
    const totalStars = text(row.match(/href="[^"]*\/stargazers"[\s\S]*?>([\s\S]*?)<\/a>/)?.[1]);
    entries.push({ name, description, lang, totalStars, today: Number(today) });
    if (entries.length === 10) break;
  }
  return entries;
}

async function cardCopy(config, entries) {
  const prompt = '你在为 X 账号的「GitHub 今日热榜」帖写中文介绍。输入是官方日榜前十的仓库事实（repo、英文描述、语言、总星、今日新增星）。'
    + '对每个仓库写：one_liner（一句话说清它是做什么的，不超过24个汉字宽）、what（解决什么问题，不超过24个字）、who（适合谁用，不超过16个字）、take（一个具体亮点或值得注意的点，不超过20个字）。'
    + '另写 judgment：对今天榜单整体的判断，50~70个汉字（含标点，超宽会放不下），要有观点，不要空话套话。只用输入事实，不虚构功能。一律简体中文，专有名词和仓库名保留原文。'
    + '只返回 JSON：{"judgment":"...","projects":[{"repo":"owner/repo","one_liner":"...","what":"...","who":"...","take":"..."}]}，projects 按输入顺序、数量一致。\n\n'
    + JSON.stringify(entries.map(({ name, description, lang, totalStars, today }) => ({ repo: name, description, lang, totalStars, today })));
  const { text: reply } = await toolText({ agent:{ cli:config.cli, model:config.model }, cliDirectory:config.cliDirectory,
    prompt, textOnly:true, timeoutMs:180_000 });
  const parsed = JSON.parse(reply.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1'));
  const byRepo = new Map(parsed.projects.map(item => [item.repo, item]));
  return {
    judgment: String(parsed.judgment ?? ''),
    project(repo) {
      const item = byRepo.get(repo);
      if (!item?.one_liner || !item.what || !item.who || !item.take) throw Error('执行 Agent 未返回 ' + repo + ' 的完整介绍');
      return item;
    }
  };
}

function renderCards(config, folder, date, input) {
  const cardInput = path.join(folder, 'render_input.json');
  writeFileSync(cardInput, JSON.stringify(input, null, 2), 'utf8');
  const prefix = 'x_gh_' + date.replace(/\D/g, '');
  const ran = spawnSync(process.execPath, [config.renderer, '--input', cardInput, '--out', folder,
    '--date', date.slice(5).replace('-', '.'), '--title', 'GitHub热榜', '--prefix', prefix], { encoding: 'utf8', windowsHide: true });
  if (ran.status !== 0) {
    const lines = (ran.stderr || ran.stdout || '').trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    throw Error('榜单配图渲染失败：' + (lines.find(line => /^Error/.test(line)) ?? lines.slice(0, 4).join(' ')));
  }
  return [1, 2, 3, 4].map(n => path.join(folder, prefix + '_' + n + '.png'));
}

export async function githubDailySubmission({ at = new Date(), placement, request = fetch, pause = delay,
  config, policies, writeCopy = cardCopy, render = renderCards } = {}) {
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
  const settings = config ?? JSON.parse(readFileSync(configURL, 'utf8'));
  const copy = await writeCopy(settings, entries);
  const title = 'GitHub 今日热榜 · ' + date;
  const sourceUrls = [source, ...entries.map(entry => 'https://github.com/' + entry.name)];
  const blocks = entries.map(({ name, lang, totalStars, today }, index) => {
    const item = copy.project(name);
    return `${index + 1}. ${name}（${lang} · ${totalStars} 星 · 今日 +${today.toLocaleString('en-US')}）\n${item.one_liner}\n${sourceUrls[index + 1]}`;
  });
  const content = [title, ...blocks, '完整日榜 ' + source].join('\n');
  const submission = { title, content, author: 'GitHub Trending', sourceUrls, format: 'post', images: [], reviewOnly: false };
  // 只有定时触发才有本轮投递目录：把中文文案做成四张 1080×1350 信息卡随稿交付。
  if (placement?.schedule) {
    const policy = (policies ?? JSON.parse(readFileSync(columnsURL, 'utf8')))[placement.workflowId];
    if (!policy?.jobs) throw Error('工作流没有登记 GitHub 日榜栏目目录');
    const { folder } = deliveryFolder(policy, placement.schedule.at);
    mkdirSync(folder, { recursive: true });
    submission.images = render(settings, folder, date, {
      date, date_short: date.slice(5).replace('-', '.'), card_title: 'GitHub热榜',
      judgment: clipCardText(copy.judgment, 105), source: 'GitHub Trending 日榜 · ' + date,
      projects: entries.map(({ name, lang, totalStars, today }, index) => {
        const item = copy.project(name);
        return { rank: index + 1, repo: name, lang, stars: totalStars, today_n: today,
          today: '+' + today.toLocaleString('en-US'), one_liner: clipCardText(item.one_liner, 24), what: clipCardText(item.what, 24),
          who: clipCardText(item.who, 16), take: clipCardText(item.take, 20) };
      })
    });
  }
  return { text: content, fields: { decision: 'approved', submission } };
}
