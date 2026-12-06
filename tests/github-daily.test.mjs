import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { githubDailySubmission, githubDailyEntries, clipCardText } from '../src/github-daily.mjs';

const row = (repo, stars, { desc = 'A useful repo', lang = 'TypeScript', total = '31,655' } = {}) =>
  `<article class="Box-row"><h2 class="h3"><a href="/${repo}">${repo}</a></h2>` +
  `<p class="col-9 color-fg-muted my-1">${desc}</p>` +
  `<span itemprop="programmingLanguage">${lang}</span>` +
  `<a href="/${repo}/stargazers"><svg/>${total}</a>` +
  `<span>${stars} stars today</span></article>`;

const copyStub = async (config, entries) => ({
  judgment: '今天的榜单以工程效率工具为主。',
  project: repo => {
    if (!entries.some(entry => entry.name === repo)) throw Error('未知仓库 ' + repo);
    return { one_liner: repo + ' 的中文一句话介绍', what: '解决一个具体问题', who: '后端工程师', take: '今日增速最快' };
  }
});

test('GitHub 日榜按官方顺序整理前十，正文带每仓库中文介绍', async () => {
  let calls = 0;
  const html = row('org/first', '123', { desc: 'First useful repo' }) + row('org/second', '1,020', { total: '8,100' })
    + row('Org/First', '123') + row('owner/third', '9', { lang: 'Go' })
    + row('other/fourth', '2 stars this week') + row('owner/fifth', '5');
  const result = await githubDailySubmission({ at: '2026-12-03T20:00:00Z', pause: async () => {}, writeCopy: copyStub, request: async url => {
    assert.equal(url, 'https://github.com/trending?since=daily');
    if (++calls === 1) return new Response('', { status: 503 });
    return new Response(html);
  } });
  const { submission, decision } = result.fields;
  assert.equal(decision, 'approved');
  assert.equal(submission.reviewOnly, false);
  assert.match(submission.title, /2026-12-04$/);
  assert.deepEqual(submission.sourceUrls, ['https://github.com/trending?since=daily', 'https://github.com/org/first',
    'https://github.com/org/second', 'https://github.com/owner/third', 'https://github.com/owner/fifth']);
  assert.match(submission.content, /1\. org\/first（TypeScript · 31,655 星 · 今日 \+123）\norg\/first 的中文一句话介绍\nhttps:\/\/github.com\/org\/first/);
  assert.match(submission.content, /2\. org\/second（TypeScript · 8,100 星 · 今日 \+1,020）/);
  assert.match(submission.content, /3\. owner\/third（Go · 31,655 星 · 今日 \+9）/);
  assert.match(submission.content, /完整日榜 https:\/\/github.com\/trending\?since=daily$/);
  assert.deepEqual(submission.images, []);
});

test('定时触发时把前十和中文文案渲染成四张本轮目录内的信息卡', async t => {
  const policy = { jobs: 'D:/tmp/gh-jobs' };
  let rendered;
  const result = await githubDailySubmission({ at: '2026-12-03T20:00:00Z', writeCopy: copyStub, policies: { wf: policy },
    placement: { workflowId: 'wf', schedule: { at: '2026-12-03T20:00:00Z' } },
    request: async () => new Response(row('org/first', '1,830', { total: '45,201' }) + Array.from({ length: 9 }, (_, i) => row(`org/r${i + 2}`, '10')).join('')),
    render: (config, folder, date, input) => {
      rendered = { folder, date, input };
      return [1, 2, 3, 4].map(n => path.join(folder, 'x_gh_20261204_' + n + '.png'));
    } });
  assert.equal(rendered.folder, 'D:\\tmp\\gh-jobs\\2026-12-04\\0400');
  assert.equal(rendered.date, '2026-12-04');
  assert.equal(rendered.input.card_title, 'GitHub热榜');
  assert.equal(rendered.input.judgment, '今天的榜单以工程效率工具为主。');
  assert.equal(rendered.input.projects.length, 10);
  assert.deepEqual(rendered.input.projects[0], { rank: 1, repo: 'org/first', lang: 'TypeScript', stars: '45,201', today_n: 1830,
    today: '+1,830', one_liner: 'org/first 的中文一句话介绍', what: '解决一个具体问题', who: '后端工程师', take: '今日增速最快' });
  assert.equal(rendered.input.projects[9].repo, 'org/r10');
  assert.equal(rendered.input.projects[9].rank, 10);
  assert.deepEqual(result.fields.submission.images, [1, 2, 3, 4].map(n => path.join(rendered.folder, 'x_gh_20261204_' + n + '.png')));
});

test('卡片文字超宽时按句读截到上限，不交给渲染器报错', async () => {
  const long = '今日十席九席沾AI，重心明显在下沉：本地跑模型的项目同榜，门槛卷到了菜单栏和消费级硬件。另一条线是agent工具层在抢标准。';
  assert.equal(clipCardText(long, 60), '今日十席九席沾AI，重心明显在下沉：本地跑模型的项目同榜，门槛卷到了菜单栏和消费级硬件。');
  assert.equal(clipCardText('前端在抢标准，生成式界面规范同日上榜，谁定标准谁拿生态', 14), '前端在抢标准。');
  assert.equal(clipCardText('一二三四五六七八九十', 6), '一二三四五六');
  assert.equal(clipCardText('  短句。  ', 60), '短句。');
  const over = async (config, entries) => ({ judgment: long, project: () => ({ one_liner: long, what: long, who: long, take: long }) });
  await githubDailySubmission({ at: '2026-12-03T20:00:00Z', writeCopy: over, policies: { wf: { jobs: 'D:/tmp/gh-jobs' } },
    placement: { workflowId: 'wf', schedule: { at: '2026-12-03T20:00:00Z' } },
    request: async () => new Response(Array.from({ length: 10 }, (_, i) => row(`org/r${i + 1}`, '10')).join('')),
    render: (config, folder, date, input) => {
      assert.ok(input.judgment.length <= 105);
      for (const item of input.projects)
        assert.ok(item.one_liner.length <= 24 && item.what.length <= 24 && item.who.length <= 16 && item.take.length <= 20, item.repo);
      return [];
    } });
});

test('执行 Agent 少写一个仓库的介绍时整轮失败', async () => {
  const missing = async (config, entries) => ({ judgment: 'x', project: repo => { if (repo === entries[4].name) throw Error('执行 Agent 未返回 ' + repo + ' 的完整介绍'); return { one_liner: 'a', what: 'b', who: 'c', take: 'd' }; } });
  const html = Array.from({ length: 10 }, (_, i) => row(`org/r${i + 1}`, '10')).join('');
  await assert.rejects(githubDailySubmission({ writeCopy: missing, request: async () => new Response(html) }),
    /执行 Agent 未返回 org\/r5 的完整介绍/);
});

test('没有有效榜单时不生成可以发布的稿件', async () => {
  let calls = 0;
  await assert.rejects(githubDailySubmission({ writeCopy: copyStub, pause: async () => {}, request: async () => {
    calls++;
    return new Response(row('sample/repo', '1,600 stars this week'));
  } }), /没有可核验/);
  assert.equal(calls, 3);
});

test('缺当日星标的行会被跳过，只有一行有效也可生成热榜稿', async () => {
  const result = await githubDailySubmission({ writeCopy: copyStub, request: async () => new Response(
    row('a/no-daily', '300 total stars') + row('b/usable', '27') + row('B/Usable', '27')
  )});
  assert.equal(result.fields.decision, 'approved');
  assert.deepEqual(result.fields.submission.sourceUrls.slice(1), ['https://github.com/b/usable']);
  assert.match(result.text, /1\. b\/usable（TypeScript · 31,655 星 · 今日 \+27）/);
});

test('githubDailyEntries 解析描述、语言、总星，最多保留十项', () => {
  const html = row('a/one', '10', { desc: 'One <b>repo</b> about things', lang: 'Rust', total: '9,999' })
    + Array.from({ length: 12 }, (_, i) => row(`x/r${i + 1}`, '5')).join('');
  const entries = githubDailyEntries(html);
  assert.equal(entries.length, 10);
  assert.deepEqual(entries[0], { name: 'a/one', description: 'One repo about things', lang: 'Rust', totalStars: '9,999', today: 10 });
});
