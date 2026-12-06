export const xDraftsUrl = 'https://x.com/compose/post/unsent/drafts';

export function xReplyUrl(postId, draft) {
  const intent = new URL('https://x.com/intent/tweet');
  intent.searchParams.set('in_reply_to', postId);
  intent.searchParams.set('text', draft);
  return intent.href;
}

// 微信里只能整条显示链接，长 intent 链接先换成短链再发。
export async function shortXLink(url, { request = fetch } = {}) {
  const response = await request('https://is.gd/create.php?format=simple&url=' + encodeURIComponent(url),
    { signal: AbortSignal.timeout(8000), redirect: 'error' });
  const short = (await response.text()).trim();
  if (!response.ok || !/^https:\/\/is\.gd\/[A-Za-z0-9]+$/.test(short)) throw Error('短链服务没有返回可用短链');
  return short;
}

function xPostId(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'].includes(url.hostname)) return null;
    return url.pathname.match(/^\/(?:i\/web\/status|[A-Za-z0-9_]{1,15}\/status)\/([1-9][0-9]{0,19})\/?$/)?.[1] ?? null;
  } catch { return null; }
}

export function xSourceReplyUrl(submission) {
  const source = submission.sourceReply;
  const postId = xPostId(source?.url);
  // X's conversation ID belongs to the original post. A nested reply has a different ID.
  if (!postId || postId !== source.conversationId || !submission.sourceUrls.some(url => postId === xPostId(url))) return '';
  const draft = typeof source.draft === 'string' ? source.draft.trim() : '';
  if (!draft || /[\r\n\u0000-\u001f]/u.test(draft) || [...draft].length > 140) return '';
  return xReplyUrl(postId, draft);
}

export async function xDraftReviewNotice(id, submission, name, task, short = shortXLink) {
  const replyUrl = xSourceReplyUrl(submission);
  const firstLine = submission.content.trim().split(/\r?\n/, 1)[0];
  const excerpt = [...firstLine];
  const locator = excerpt.slice(0, 36).join('') + (excerpt.length > 36 ? '…' : '');
  const lines = [[task, name].filter(Boolean).join(' · ') || 'X 草稿', locator, xDraftsUrl];
  // 有回复来源原帖时，原帖和预填回复都发短链。
  if (replyUrl) lines.push('原帖 ' + await short(submission.sourceReply.url), '回复 ' + await short(replyUrl));
  return { reviewUrl: xDraftsUrl, replyUrl, reviewText: lines.join('\n'), reviewKey: 'x-draft:' + id };
}
