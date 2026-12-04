import assert from 'node:assert/strict';
import { test } from 'node:test';
import { githubDailySubmission } from '../src/github-daily.mjs';

const row = (repo, stars) => `<article class="Box-row"><h2><a href="/${repo}">Title</a></h2><span>${stars}</span></article>`;

test('GitHub 日榜按官方顺序整理，包含北京时间和实际当日星标', async () => {
  let calls = 0;
  const html = row('org/first', '123 stars today') + row('org/second', '1,020 stars today') + row('Org/First', '123 stars today')
    + row('owner/third', '9 stars today') + row('other/fourth', '2 stars today');
  const result = await githubDailySubmission({ at: '2026-12-03T20:00:00Z', pause: async () => {}, request: async url => {
    assert.equal(url, 'https://github.com/trending?since=daily');
    if (++calls === 1) return new Response('', { status: 503 });
    return new Response(html);
  } });
  const { submission, decision } = result.fields;
  assert.equal(decision, 'approved');
  assert.equal(submission.reviewOnly, false);
  assert.match(submission.title, /2026-12-04$/);
  assert.deepEqual(submission.sourceUrls.slice(1), ['https://github.com/org/first','https://github.com/org/second','https://github.com/owner/third']);
  assert.match(submission.content, /1\. org\/first 今日 \+123 星[\s\S]*2\. org\/second 今日 \+1020 星/);
});

test('没有有效榜单时不生成可以发布的稿件', async () => {
  let calls = 0;
  await assert.rejects(githubDailySubmission({ pause: async () => {}, request: async () => {
    calls++;
    return new Response(row('sample/repo', '1,600 stars this week'));
  } }), /没有可核验/);
  assert.equal(calls, 3);
});

test('缺当日星标的行会被跳过，只有一行有效也可生成热榜稿', async () => {
  const result = await githubDailySubmission({request: async () => new Response(
    row('a/no-daily','300 total stars') + row('b/usable','27 stars today') + row('B/Usable','27 stars today')
  )});
  assert.equal(result.fields.decision,'approved');
  assert.deepEqual(result.fields.submission.sourceUrls.slice(1),['https://github.com/b/usable']);
  assert.match(result.text,/1\. b\/usable 今日 \+27 星/);
});
