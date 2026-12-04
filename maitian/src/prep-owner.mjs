export const duplicateContentMessage = '此 X 稿件与已有准备记录的内容相同，本稿未提交，请先核对原记录';

// Legacy duplicate checks could link one manuscript to an older preparation.
export function earlierXPreparation(post, platform, record) {
  return platform === 'x' && record && Number.isFinite(Date.parse(record.createdAt)) &&
    Date.parse(record.createdAt) < Date.parse(post.createdAt);
}

export function preparationForPost(post, platform, record) {
  if (!earlierXPreparation(post, platform, record)) return record;
  return {
    id: record.id, platform, accountId: record.accountId, account: record.account,
    state: 'failed', code: 'DUPLICATE_CONTENT', error: duplicateContentMessage,
    evidence: { submitted: false }, duplicateOf: record.id,
  };
}
