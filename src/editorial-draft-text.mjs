const noDraft = '质量未达标：';

export function editorialDraftPrompt(task, skillText = '') {
  return '根据本轮已核实的资料写一则原创中文 X 稿件。保留具体用途、证据、限制、来源与署名。'
    + '只用纯文本，不调用工具或输出 JSON。先逐行写「标题：」「备选标题：」「备选标题：」「来源作者：」「选题理由：」。'
    + '若资料已确认一个可回复的 X 原帖，可以另写「原帖：」和「拟回复：」。随后单独一行写「正文：」，下一行开始只放正文，保留来源完整网址。'
    + '正文不重复标题，含标题最多 850 个可见字符。缺少合格材料时只写「质量未达标：」和具体原因。需要额外图片但材料未提供时写「需要素材：」和需求。'
    // The writing node has no tools, so its configured writing skill is attached here instead of being read by the CLI.
    // Only the method applies; the reply keeps the fixed layout above.
    + (skillText ? '\n\n写法按下面附上的写作技能：只取其中找判断、写正文、起标题和去 AI 味的要求。它讲的交付格式、机器校验、盲测、配图制作和发布在本节点不做，输出格式只以上面为准。\n\n' + skillText : '')
    + '\n\n' + task;
}

export function parseEditorialDraft(raw, outputs) {
  const text = raw.trim().replace(/\r\n/g, '\n');
  if (text.startsWith(noDraft)) return { text, stop: true };
  if (text.startsWith('需要素材：')) return { text, failed: true };
  const boundary = /(?:^|\n)正文[：:]\s*\n/.exec(text);
  if (!boundary) throw Error('写稿回执缺少独立的正文段落');
  const headers = [...text.slice(0, boundary.index).matchAll(/^(标题|备选标题|来源作者|选题理由|原帖|拟回复)[：:]([^\r\n]+)$/gm)];
  const values = key => headers.filter(item => item[1] === key).map(item => item[2].trim()).filter(Boolean);
  const [title] = values('标题'), [author] = values('来源作者'), [rationale] = values('选题理由');
  const titles = [title, ...values('备选标题')];
  const body = text.slice(boundary.index + boundary[0].length).trim();
  const urls = [...new Set(body.match(/https?:\/\/[^\s<>"，。；、！？）】]+/gu) ?? [])];
  if (!body || !author || !rationale || !urls.length || titles.some(item => !item) || titles.length !== 3 || new Set(titles).size !== 3)
    throw Error('写稿回执缺少定稿、三条标题、署名、来源或选题依据');
  const content = title + '\n\n' + body;
  const submission = { title, content, author, sourceUrls: urls, format: 'post', images: [], reviewOnly: true, titleCandidates: titles };
  const [url] = values('原帖'), [draft] = values('拟回复');
  const status = url && /^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}\/status\/([1-9]\d{9,19})$/.exec(url);
  if (status && draft && urls.includes(url)) submission.sourceReply = { url, conversationId: status[1], draft };
  const products = { submission, manuscript: content, rationale };
  const fields = Object.fromEntries(outputs.map(item => typeof item === 'string' ? item : item.name)
    .filter(name => Object.hasOwn(products, name)).map(name => [name, products[name]]));
  return { text, fields, value: { ...submission, rationale } };
}
