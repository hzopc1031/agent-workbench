import test from 'node:test';
import assert from 'node:assert/strict';
import { anchorItems, articleExcerpt, articlePublishedAt, clusterNews, collectNews, newsWireTool, plain, recentPosts, rssItems } from '../src/news-wire.mjs';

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

test('全部新闻源失败时记录各来源错误，供独立研究继续', async () => {
  const request = async () => new Response('no', { status: 500 });
  const issues = [];
  assert.deepEqual(await collectNews({ request, issues }), []);
  assert(issues.length > 1 && issues.every(item => /HTTP 500/.test(item.reason)));
});

test('newsWireTool 返回候选字段与简报文本', async () => {
  const request = async url => {
    if (url.includes('qbitai.com/feed'))
      return new Response(feed, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    if (url.includes('qbitai.com/2026/12'))
      return new Response('<html><body><p>MSRA 开源了一个 Agent 框架，用 bash 就能跑。'
        + '用于筛选的文章包含更多细节。'.repeat(40) + '</p></body></html>', { status: 200 });
    return new Response('', { status: 404 });
  };
  const result = await newsWireTool({ request, recent: { urls: new Set(), titles: [] } });
  assert.equal(result.fields.candidates.length, 1);
  assert.match(result.fields.candidates[0].excerpt, /MSRA 开源了一个 Agent 框架/);
  assert.equal(result.fields.candidates[0].excerpt.length, 240);
  assert(!Object.hasOwn(result.fields.candidates[0], 'summary'));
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
        return new Response('<meta property="article:published_time" content="' + new Date(freshDate).toISOString() + '"><p>公开报道的正文会在进入候选之后补充给评审节点。</p>');
    }
  };
  const candidates = await collectNews({ request });
  assert.equal(candidates.length, 10);
  assert.deepEqual(candidates[0].sources, ['凤凰资讯', '东方财富']);
  assert.match(candidates[1].title, /梁文锋/);
  assert.match(candidates[1].excerpt, /公开报道/);
});

test('08:00 截止按调度时间，旧稿和缺发布时间的网页不入选，来源失败不挡其他来源', async () => {
  const until = '2026-12-09T00:00:00.000Z', from = '2026-12-08T00:00:00.000Z';
  const request = async url => {
    if (url === 'https://www.thepaper.cn/channel_119908') return new Response([
      '<a href="/1">模型亮相公开开发环境</a>', '<a href="/2">智能体行业独立论文问世</a>',
      '<a href="/3">发布人工智能有关法规</a>', '<a href="/4">大型芯片公司停止扩张</a>'
    ].join(''));
    if (url === 'https://www.thepaper.cn/1') return new Response('<script type="application/ld+json">{"datePublished":"2026-12-08T08:00:00+08:00"}</script>');
    if (url === 'https://www.thepaper.cn/2') return new Response('<meta content="' + until + '" property="article:published_time">');
    if (url === 'https://www.thepaper.cn/3') return new Response('<meta property="article:modified_time" content="' + from + '">');
    if (url === 'https://www.thepaper.cn/4') return new Response('<meta name="pubdate" content="2026-12-08 07:59:59">');
    return new Response('', {status: 503});
  };
  const { fields } = await newsWireTool({ request, placement: { schedule: { at: until } }, recent: { urls: new Set(), titles: [] } });
  assert.deepEqual(fields.window, { from, until });
  assert.deepEqual(fields.candidates.map(c => c.url), ['https://www.thepaper.cn/1']);
  assert(fields.issues.some(issue => issue.url === 'https://www.thepaper.cn/3'));
  assert(fields.issues.some(issue => issue.source === '量子位'));
  assert.equal(articlePublishedAt('<meta name="pubdate" content="2026-12-08">','+08:00'), null);
});

test('已确认发布的链接整簇不再进候选，并带出已发布标题', async () => {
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
  assert.match(result.text, /最近 24 小时没有核实到新的候选报道/);
});

test('只有窗口内已发布的正式版本占用新闻选题', async () => {
  const at = new Date('2026-12-08T04:00:00Z');
  const shared = { column: 'AI热点新闻', createdAt: '2026-12-01T02:00:00Z',
    master: { title: '未公开的原稿', content: 'https://example.org/master' } };
  const edition = (state, record = {}) => ({ state, record: { finishedAt: '2026-12-08T02:00:00Z', ...record },
    title: `稿件 ${state}`, content: `https://example.org/${state}` });
  const posts = [
    ...['draft_saved', 'unknown', 'failed', 'submitted', 'already_exists'].map(state => ({ ...shared, editions: { x: edition(state) } })),
    { ...shared },
    { ...shared, column: 'AI干货', editions: { x: edition('published') } },
    { ...shared, editions: { x: edition('published', { test: true }) } },
    { ...shared, editions: { x: edition('published', { publishedAt: '2026-12-08T04:00:00Z' }) } },
    { ...shared, editions: { x: edition('published', { publishedAt: '2026-12-05T03:59:59Z' }) } },
    { ...shared, editions: { x: { ...edition('published'), title: '已发早报',
      content: '1. 已报道的新闻\nhttps://example.org/published-news' }, xhs: edition('draft_saved') } },
    { ...shared, editions: { x: { ...edition('published', { publishedAt: '2026-12-05T04:00:00Z' }),
      title: '窗口起点的已发稿', content: 'https://example.org/at-start' } } }
  ];
  const result = await recentPosts(at, async () => Response.json({ posts }));
  assert.deepEqual(result.urls, new Set(['https://example.org/published-news', 'https://example.org/at-start']));
  assert.deepEqual(result.titles, ['已发早报', '已报道的新闻', '窗口起点的已发稿']);
});

test('新增媒体、独立作者与官方博客使用各自的原始发布时间', async () => {
  const until = '2026-12-08T02:00:00Z';
  const localTime = '2026-12-08T09:14:00+08:00';
  const secs = Date.parse(localTime) / 1000;
  const item = (title, url) => '<item><title>' + title + '</title><link>' + url + '</link><pubDate>'
    + new Date(localTime).toUTCString() + '</pubDate></item>';
  const pages = {
    'https://www.cls.cn/': '<a href="/detail/123">AI算力需求引发企业扩产</a>',
    'https://www.cls.cn/detail/123': '<script id="__NEXT_DATA__" type="application/json">'
      + JSON.stringify({ props: { pageProps: { articleDetail: { ctime: secs } } } }) + '</script>',
    'https://www.cnblogs.com/cate/ai': '<a href="/author/p/456">票据 OCR 上生产的实战细节</a><a href="/tags/">全部文章标签</a>',
    'https://www.cnblogs.com/author/p/456': '<meta property="bytedance:published_time" content="' + localTime + '">',
    'https://www.ithome.com/rss/': item('国产智能体发布全新版本', 'https://www.ithome.com/1/1.htm')
      + item('全新列车开始试运行', 'https://www.ithome.com/1/2.htm'),
    'https://blogs.nvidia.com/feed/': item('NVIDIA Open Models Invite Researchers to Break Ground Across Fields', 'https://blogs.nvidia.com/blog/neurips/')
  };
  const calls = [];
  const request = async url => {
    calls.push(url);
    return new Response(pages[url] ?? '', { status: 200 });
  };
  const results = await collectNews({ at: new Date(until), request });
  assert.deepEqual(results.flatMap(result => result.sources).sort(), ['IT之家', 'NVIDIA 官方博客', '博客园 AI', '财联社'].sort());
  assert(results.every(result => result.time === new Date(localTime).toISOString()));
  assert(!calls.includes('https://www.ithome.com/1/2.htm'));
  assert(!calls.includes('https://www.cnblogs.com/tags/'));
});
