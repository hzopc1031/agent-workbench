export const duplicateContentMessage = '此 X 稿件与已有准备记录的内容相同，本稿未提交，请先核对原记录';

// Explicit manual continuation only. A lost acknowledgement after Save cannot qualify.
export function xDraftResumeAfter(record, editor) {
  const op = record?.operations?.at(-1);
  if (record?.platform === 'x' && record.state === 'unknown' && record.kind === 'draft' &&
      !record.url && !record.publication && record.operations?.length === 1 &&
      op.kind === 'draft' && op.state === 'unknown' && record.evidence?.editorClosed === true &&
      record.error === '没有找到当前 X 编辑器的草稿保存入口' && editor?.error === record.error &&
      editor.stage === 'save-draft' && editor.editorClosed === true && editor.submitted === false &&
      editor.draftSaved === false && !editor.draftSaveIntentAt && !editor.draftEntry &&
      Date.parse(op.startedAt) <= Date.parse(editor.at) && Date.parse(editor.at) <= Date.parse(editor.finishedAt) &&
      Date.parse(editor.finishedAt) <= Date.parse(op.finishedAt)) return op.finishedAt;
}

export function xPublishResumeAfter(record) {
  const operation = record?.operations?.at(-1), evidence = record?.evidence;
  if (record?.platform === 'x' && ['failed', 'unknown'].includes(record.state) && !record.url && !record.publication &&
    operation?.kind === 'publish' && operation.state === record.state && operation.finishedAt &&
    evidence?.submitted === false && evidence.mayHaveSent === false &&
    (evidence.editorClosed === true || evidence.editorCreated === false || record.code === 'X_EDITOR_OCCUPIED')) return operation.finishedAt;
}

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
