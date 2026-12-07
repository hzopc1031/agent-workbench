import test from 'node:test';
import assert from 'node:assert/strict';
import { anchorItems, articleExcerpt, clusterNews, collectNews, newsWireTool, plain, rssItems } from '../src/news-wire.mjs';

// 摘要时间跟着当前时间走：写死日期会老化出 24 小时窗口，测试隔天就红。
const freshDate = new Date(Date.now() - 3600 * 1000).toUTCString();
const feed = `<?xml version="1.0" encoding="UTF-8"?><rss><channel>
<item><title>MSRA 开源 Agent 框架</title><link>https://www.qbitai.com/2026/12/515599.html</link>
<pubDate>${freshDate}</pubDate><description><![CDATA[一句话摘要]]></description></item>
<item><title>没有链接的条目</title><description>跳过</description></item>
</channel></rss>`;

test('rssItems 取标题、链接、时间与摘要，丢弃没有链接的条目', () => {
  const items = rssItems(feed, '量子位', 'https://www.qbitai.com/feed');
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'MSRA 开源 Agent 框架');
  assert.equal(items[0].url, 'https://www.qbitai.com/2026/12/515599.html');
  assert.equal(items[0].time, new Date(freshDate).toISOString());
  assert.equal(items[0].summary, '一句话摘要');
});

test('anchorItems 只留 AI 相关的中文标题，去掉标题尾巴上的时间', () => {
  const html = `<a href="/a/1">OpenAI 发布新一代推理模型 16:03</a>
<a href="https://x.example.com/b/2">世界杯决赛今晚开打</a>
<a href="/a/3">国家知识产权局发布人工智能专利指引</a>
<a href="/a/3">重复链接</a>`;
  const items = anchorItems(html, '网易科技', 'https://tech.163.com/');
  assert.deepEqual(items.map(item => item.title), ['OpenAI 发布新一代推理模型', '国家知识产权局发布人工智能专利指引']);
  assert.equal(items[0].url, 'https://tech.163.com/a/1');
  assert.equal(new Set(items.map(item => item.url)).size, items.length);
});

test('clusterNews 把同一事件的多家报道并成一条并记下覆盖源', () => {
  const items = [
    { title: 'OpenAI与Anthropic联合声明：发现密码系统底层数学弱点', source: '澎湃科技', url: 'https://a/1', time: '2026-12-06T02:00:00Z' },
    { title: 'OpenAI与Anthropic联合声明，发现密码系统底层数学弱点', source: '网易科技', url: 'https://a/2', time: '2026-12-06T03:00:00Z' },
    { title: '谷歌Antigravity周活跃用户突破500万', source: '凤凰科技', url: 'https://a/3', time: null }
  ];
  const clusters = clusterNews(items);
  assert.equal(clusters.length, 2);
  const merged = clusters.find(cluster => cluster.sources.includes('澎湃科技'));
  assert.deepEqual(merged.sources, ['澎湃科技', '网易科技']);
  assert.equal(merged.url, 'https://a/1');
});

test('articleExcerpt 取正文段落，跳过责任编辑之类的模板句', () => {
  const html = `<html><body><p>责任编辑：张三</p><p>OpenAI 与 Anthropic 表示，两家公司在密码学底层发现了新的数学弱点。</p>
<p class="x">声明称现有加密标准仍有效，只是需要更早迁移。</p><script>var a=1</script></body></html>`;
  const excerpt = articleExcerpt(html);
  assert.match(excerpt, /OpenAI 与 Anthropic/);
  assert.match(excerpt, /现有加密标准仍有效/);
  assert.ok(!excerpt.includes('责任编辑'));
});

test('plain 还原常见实体与去除标签', () => {
  assert.equal(plain('<b>AI&amp;算力</b>&nbsp;&#39;x&#39;'), "AI&算力 'x'");
});

test('collectNews 在全部来源失败时报错，不硬造候选', async () => {
  const request = async () => new Response('no', { status: 500 });
  await assert.rejects(collectNews({ request }), /都没有取到 AI 报道/);
});

test('newsWireTool 返回候选字段与简报文本', async () => {
  const request = async url => {
    if (url.includes('qbitai.com/feed'))
      return new Response(feed, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    if (url.includes('qbitai.com/2026/12'))
      return new Response('<html><body><p>MSRA 开源了一个 Agent 框架，用 bash 就能跑。</p></body></html>', { status: 200 });
    return new Response('', { status: 404 });
  };
  const result = await newsWireTool({ request, recent: { urls: new Set(), titles: [] } });
  assert.equal(result.fields.candidates.length, 1);
  assert.match(result.fields.candidates[0].excerpt, /MSRA 开源了一个 Agent 框架/);
  assert.match(result.text, /\[量子位\] MSRA 开源 Agent 框架/);
});

test('资讯和财经报道进入候选，AI 人物单源新闻能在普通单源标题中排到前面', async () => {
  const request = async url => {
    switch (url) {
      case 'https://www.thepaper.cn/channel_119908':
        return new Response(Array.from({ length: 22 }, (_, i) => `<a href="https://fixtures.test/${i}">${i}号机构：${String.fromCodePoint(0x4e00 + i).repeat(8)}模型</a>`).join(''));
      case 'https://news.ifeng.com/':
        return new Response('<a href="/c/1">质询黄仁勋多数议员被曝收Anthropic献金，合计超120万美元</a>');
      case 'https://finance.eastmoney.com/':
        return new Response('<a href="/a/1.html">质询黄仁勋多数议员被曝收Anthropic献金，合计超120万美元</a>'
          + '<a href="/a/2.html">梁文锋首次在行业论坛回应创业团队近况</a>');
      default:
        return new Response('<p>公开报道的正文会在进入候选之后补充给评审节点。</p>');
    }
  };
  const candidates = await collectNews({ request });
  assert.equal(candidates.length, 20);
  assert.deepEqual(candidates[0].sources, ['凤凰资讯', '东方财富']);
  assert.match(candidates[1].title, /梁文锋/);
  assert.match(candidates[1].excerpt, /公开报道/);
});

test('已经存过稿的链接整簇不再进候选，并带出最近写过的标题', async () => {
  const request = async url => {
    if (url.includes('qbitai.com/feed'))
      return new Response(feed, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    if (url.includes('qbitai.com/2026/12'))
      return new Response('<html><body><p>MSRA 开源了一个 Agent 框架，用 bash 就能跑。</p></body></html>', { status: 200 });
    return new Response('', { status: 404 });
  };
  const recent = { urls: new Set(['https://www.qbitai.com/2026/12/515599.html']), titles: ['昨天写过的标题'] };
  const result = await newsWireTool({ request, recent });
  assert.deepEqual(result.fields.candidates, []);
  assert.deepEqual(result.fields.recentlyWritten, ['昨天写过的标题']);
  assert.match(result.text, /最近 24 小时没有新的 AI 报道/);
});
