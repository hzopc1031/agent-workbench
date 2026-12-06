export const xDraftsUrl = 'https://x.com/compose/post/unsent/drafts';

export function xReplyUrl(postId, draft) {
  const intent = new URL('https://x.com/intent/tweet');
  intent.searchParams.set('in_reply_to', postId);
  intent.searchParams.set('text', draft);
  return intent.href;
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

export function xDraftReviewNotice(id, submission, name, task) {
  const replyUrl = xSourceReplyUrl(submission);
  const firstLine = submission.content.trim().split(/\r?\n/, 1)[0];
  const excerpt = [...firstLine];
  const locator = excerpt.slice(0, 36).join('') + (excerpt.length > 36 ? '…' : '');
  const lines = [(name ? '【' + name + '】' : '') + (task ? task + ' · ' : '') + 'X 草稿箱 ' + xDraftsUrl, '稿件开头：' + locator];
  if (replyUrl) lines.push('回复来源原帖 ' + replyUrl);
  return { reviewUrl: xDraftsUrl, replyUrl, reviewText: lines.join('\n'), reviewKey: 'x-draft:' + id };
}
