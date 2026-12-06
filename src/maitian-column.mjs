import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { readMaitianXDraft, verifyMaitianXDraftRetained } from './maitian-draft-reader.mjs';
import { readMaitianPublicPost } from './maitian-public-reader.mjs';
import { xDraftsUrl, xDraftReviewNotice, shortXLink } from './x-links.mjs';

const policyFile = fileURLToPath(new URL('../.local/maitian-columns.json', import.meta.url));
const origin = process.env.MAITIAN_ORIGIN || 'http://127.0.0.1:8787';
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const noNotice = { reviewText: '', reviewKey: '' };

export async function columnCopyWeight(workflowId, content, policies) {
  if (!workflowId) return null;
  let policy;
  try { policy = (policies ?? read(policyFile))[workflowId]; }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!policy?.weightModule) return null;
  const { xWeightedCount } = await import(pathToFileURL(policy.weightModule));
  return { value: xWeightedCount(content), limit: policy.maxWeight };
}

function save(file, value, exclusive = false) {
  const tmp = exclusive ? file : file + '.' + randomUUID();
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  if (!exclusive) renameSync(tmp, file);
}
async function api(route, body) {
  const r = await fetch(origin + '/api/prep/' + route, { redirect: 'error', signal: AbortSignal.timeout(body?.type === 'fill' ? 100000 : 20000),
    ...(body && { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  const data = await r.json();
  if (!r.ok || data.ok === false) throw Error('麦田 ' + r.status + ' ' + JSON.stringify(data.error ?? data.message));
  return data;
}

// Round folder shared by image-producing tools and delivery, so both compute the
// same directory from the same policy fields.
export function deliveryFolder(policy, at, now = Date.now) {
  const time = at ? Date.parse(at) : now();
  const effectiveTime = Number.isFinite(time) ? time : now();
  const [day, clock] = new Intl.DateTimeFormat('sv-SE', { timeZone: policy.timezone, year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', hourCycle:'h23' }).format(effectiveTime).split(' ');
  return { time: effectiveTime, day, clock, folder: path.join(policy.jobs, day, clock.replace(':','')) };
}

// Only the native scheduler supplies placement.schedule. None of the publishing
// authority (account, mode, time, destination directory) comes from model output.
export async function deliverColumn({ inputs, placement, runId, policies, request = api, readDraft = readMaitianXDraft,
  verifyRetention = verifyMaitianXDraftRetained, readPublic = readMaitianPublicPost, now = Date.now, pause = delay, short = shortXLink }) {
  const { submission: s, decision } = inputs ?? {};
  // 是否值得发由工作流自己决定。这里只挡明确否定的结果（核稿判 nothing/blocked）；
  // 没有 decision 字段或 approved 都放行，避免为了过这道字段再补一个假节点。
  if (decision && !['approved'].includes(decision)) throw Error('上游判定本轮不投递：' + decision);
  if (!s || typeof s !== 'object' || typeof s.title !== 'string' || !s.title.trim() || typeof s.content !== 'string' || !s.content.trim() ||
    typeof s.author !== 'string' || !s.author.trim() || !Array.isArray(s.sourceUrls) || !s.sourceUrls.length ||
    !s.sourceUrls.every(url => typeof url === 'string' && /^https?:\/\/[^\s]+$/u.test(url)) ||
    !s.sourceUrls.some(url => s.content.includes(url)) || !Array.isArray(s.images) || typeof s.reviewOnly !== 'boolean') throw Error('定稿缺少完整正文、署名、来源、素材清单或审核范围');
  const columnPolicies = policies ?? read(policyFile);
  const p = columnPolicies[placement?.workflowId];
  // 能力开关写在栏目登记里，改登记即改行为，不需要改代码。
  const maxImages = Number.isInteger(p?.maxImages) ? p.maxImages : 4;
  if (s.format !== 'post' && !p?.allowArticle)
    throw Error('当前栏目只登记了普通 X 帖能力。要发长文，在该栏目登记里打开 allowArticle。');
  const bookkeeping = p?.afterDeliveryTool && p.afterDeliveryTool === placement?.nextTool;
  if (!p || (!placement?.terminal && !bookkeeping) || placement.nodeId !== p.nodeId || !['draft','publish'].includes(p.mode)) throw Error('此节点未登记栏目投递权限');
  if (!placement.reconcileOnly) {
    const weight = await columnCopyWeight(placement.workflowId, s.content, columnPolicies);
    if (weight && weight.value > weight.limit)
      throw Error(`超过本栏 X 正文计权限制（${weight.value}/${weight.limit}），本轮未投递`);
  }
  // 什么时候发由 Agent 工作台决定：调度器触发会带 placement.schedule，此时真投递；
  // 人工点「运行」不带 schedule，只做预览，避免调试时误入草稿箱。
  // 时点、规则名、启用开关一律不在这里重复判断。
  if (!placement.schedule && !placement.reconcileOnly)
    return { text: '手动预览，未投递。\n\n' + s.content, fields: { state:'preview', postId:'', ...noNotice } };
  const { time: effectiveTime, day, clock, folder } = deliveryFolder(p, placement.schedule?.at, now);
  const slot = day + '/' + clock, runKey = p.keyPrefix + slot;
  const receipt = path.join(folder, 'workflow-delivery.json');
  const beforeCutover = p.publishFrom && !(effectiveTime >= Date.parse(p.publishFrom));
  const mode = s.reviewOnly || beforeCutover ? 'draft' : p.mode;
  if (p.reviewOrigin && p.draftOnly !== false && mode !== 'draft') throw Error('该栏目登记为只允许存草稿；要直接发布，把登记里的 draftOnly 改成 false。');
  if (s.images.length > maxImages) throw Error('本栏目最多支持 ' + maxImages + ' 张图片（登记可改）');
  const historyFile = path.join(p.jobs, 'history.json');
  const digest = createHash('sha256').update(s.content).digest('hex');
  const images = s.images.map(file => {
    if (typeof file !== 'string' || !path.isAbsolute(file) || file.startsWith('\\\\') ||
      path.relative(folder,file).startsWith('..') || path.isAbsolute(path.relative(folder,file))) throw Error('素材路径不属于本轮目录');
    const full = realpathSync(file), rel = path.relative(realpathSync(folder), full);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || !/\.(jpg|jpeg|webp|png)$/i.test(full) || !statSync(full).isFile()) throw Error('图片必须是本轮目录中已核验的素材');
    return full;
  });
  const contract = await request('contract');
  const accounts = contract.xPublishAccounts.filter(item => item.handle === p.handle);
  if (accounts.length !== 1 || !contract.columns.some(item => item.name === p.column) || !contract.fillModes.includes(mode) ||
    (mode === 'publish' && !contract.publishPlatforms.includes('x'))) throw Error('麦田栏目、账号或投递方式未核实');
  const accountId = accounts[0].id;
  const actor = { runtime:'other', name:'Agent 工作台', sessionId:runId, basis:'declared' };
  const note = p.slotPrefix + slot + ' | Agent 工作台';
  function journal(record, status, extra = {}) {
    const h = read(historyFile);
    const previous = h.runs.find(v => v.runKey === runKey);
    if (previous && (previous.deliveryNote !== note || previous.textSha256 !== digest ||
      (previous.maitianPostId && previous.maitianPostId !== record.postId))) throw Error('原台账的运行键已被其他稿件占用，未覆盖');
    const entry = { runKey, status, deliveryNote:note, account:p.handle, column:p.column, title:s.title, author:s.author,
      sourceUrl:s.sourceUrls[0],sourceAliases:s.sourceUrls,textSha256:digest, mode, maitianPostId:record.postId ?? null,
      maitianPreparationId:record.preparationId ?? null, ...extra };
    if (previous) Object.assign(previous,entry); else h.runs.push(entry);
    save(historyFile,h);
  }
  let saved;
  try { saved = read(receipt); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (placement.reconcileOnly && !saved) return { text:'此时段没有投递意向',fields:{state:'not_attempted',postId:'',...noNotice} };
  if (placement.reconcileOnly && (!saved.postId || !saved.preparationId || saved.stage === 'created'))
    throw Error('本时段已经开始交稿，缺少可核验的准备编号；没有重复投递');
  if (saved && (saved.digest !== digest || saved.mode !== mode || saved.runKey !== runKey)) throw Error('本时段已有另一份交稿记录，不重复提交');
  if (!saved) {
    const history = read(historyFile);
    if (!Array.isArray(history.runs) || history.runs.some(row => [runKey,slot,p.slotPrefix+slot].includes(row.runKey))) throw Error('原栏目历史已占用此时段或不可读，不补投');
    for (const file of p.checkFiles) {
      const previous = JSON.stringify(read(file));
      if (previous.includes(digest) || (!p.recurringSources && s.sourceUrls.some(url => previous.includes(JSON.stringify(url)))))
        throw Error('来源或正文已在历史或待审名单，本轮不重复投递');
    }
    const status = await request('status');
    if (status.rows.some(r => r.kind === 'post' && (r.note?.includes(p.slotPrefix + slot) || r.title === s.title))) throw Error('麦田已有本时段或同标题稿件，请核对原 ID');
    mkdirSync(folder, { recursive:true });
    saved = { runKey, digest, mode, at:new Date(effectiveTime).toISOString(), actor, accountId, submission:s, stage:'creating' };
    save(receipt, saved, true);
    // Reserve the source in the existing cross-slot history before a request
    // can escape. An ambiguous create/fill must also block a later slot.
    journal(saved,'pending-create');
    const made = await request('posts', { type:'create', column:p.column, accountId, note, actor, scheduledAt:new Date(now()+600000).toISOString(),
      input:{ title:s.title, content:s.content, images } });
    if (!made.post?.id) throw Error('建稿结果未知，保留原时段不重建');
    saved.postId = made.post.id; saved.stage = 'created'; save(receipt, saved); journal(saved,'prepared');
  }
  if (!saved.postId) throw Error('原建稿结果未知，请按运行键核对麦田，不重建');
  const id = saved.postId, route = 'posts/record?id=' + encodeURIComponent(id);
  function edition(post) {
    const x = post?.editions?.x;
    if (!x || post.id !== id || post.note !== note || post.column !== p.column || (post.accountId || 'default') !== accountId ||
      post.master?.content !== s.content || x.content !== s.content || x.title !== s.title || JSON.stringify(x.images ?? []) !== JSON.stringify(images) ||
      x.video || x.topics?.length) throw Error('账号、原稿、X 定稿或附件不一致，未继续');
    return x;
  }
  let x = edition((await request(route)).post);
  if (saved.stage === 'created') {
    const checked = await request('posts', { type:'check', platform:'x', id, actor });
    x = edition(checked.post);
    if (!checked.validation?.ok || !x.preparationId || !['prepared','checked'].includes(x.state)) throw Error('麦田稿件检查未通过');
    // Atomic cross-process fence. A lost fill response is never retried.
    if (read(p.activationFile).active !== true) throw Error('交付前栏目已停用，没有发送');
    save(receipt + '.intent', { id, mode }, true);
    saved.preparationId = x.preparationId; saved.stage = 'dispatched'; save(receipt, saved);
    journal(saved,'awaiting-receipt');
    try { await request('posts', { type:'fill', platform:'x', id, mode, actor, accountId }); }
    catch (error) {
      journal(saved,'unknown');
      if (error.name !== 'TimeoutError') throw error;
      // The platform may have accepted the click while the HTTP client timed out.
      // Continue through the same read-only receipt path and never send another fill.
    }
  }
  for (let i = 0; i < 100; i++) {
    x = edition((await request(route)).post);
    const r = x.record, e = r?.evidence;
    let url = r?.url || e?.url || '';
    if (!saved.preparationId || x.preparationId !== saved.preparationId || r?.id !== saved.preparationId) throw Error('准备记录编号不符，沿原 ID 核查');
    let readback;
    if (mode === 'draft' && x.state === 'unknown' && r.error === '草稿列表未读到唯一全文匹配的记录' &&
      r.operations?.length === 1 && r.operations[0].kind === 'draft' && r.operations[0].state === 'unknown') {
      // For this specific truncated-preview case the existing owned-page
      // reader reopens the candidate. It never edits the draft or fills it again.
      readback = await readDraft({account:p.handle,manuscript:s.content,imageCount:images.length});
    }
    const draft = mode === 'draft' && ((x.state === 'draft_saved' && e?.savedAsDraft === true && e.submitted === false && e.imageCount === images.length) ||
      (readback?.account === p.handle && readback.textMatches === true && readback.imageCount === images.length));
    if (mode==='publish' && x.state==='unknown' && e?.submitted===true && e.publicVerified!==true && e.candidateUrls?.length===1 &&
      r.operations?.length===1 && r.operations[0].kind==='publish' && e.verificationCheck?.issues?.length===1 && e.verificationCheck.issues[0]==='full_text') {
      readback=await readPublic({account:p.handle,manuscript:s.content,imageCount:images.length,url:e.candidateUrls[0],submissionIntentAt:e.submissionIntentAt});
      if (readback?.publicVerified===true && readback.account===p.handle && readback.imageCount===images.length && readback.url===e.candidateUrls[0]) url=readback.url;
      else throw Error('未核实本篇唯一公开链接和完整文图');
    }
    const published = mode === 'publish' && ((x.state === 'published' && e?.publicVerified === true) || readback?.publicVerified===true) && e?.submitted === true &&
      new URL('https://x.com/' + p.handle + '/status/').href === url.replace(/\d+$/, '') && /\d+$/.test(url);
    if (draft || published) {
      if (draft && p.verifyDraftRetention) {
        try {
          const proof = await verifyRetention({ account:p.handle, manuscript:s.content });
          if (proof.account !== p.handle || proof.retained !== true) throw Error('X 草稿未核实留存');
          saved.draftRetention = proof;
        } catch (error) {
          journal(saved, 'draft-retention-unverified', { maitianState:x.state });
          throw Error(error.message + '。仅核查原稿 ' + id);
        }
      }
      const state = draft ? 'awaiting-user-review' : 'published';
      const { reviewUrl, replyUrl, ...notice } = draft && p.reviewOrigin ? await xDraftReviewNotice(id,saved.submission,p.column,placement?.name,short) : noNotice;
      saved.stage = state; saved.evidence = readback ?? e; saved.maitianState = x.state;
      if (reviewUrl) saved.reviewUrl = reviewUrl;
      if (replyUrl) saved.replyUrl = replyUrl;
      save(receipt, saved);
      journal(saved,state,{published,url:published ? url : null,maitianState:x.state,...(reviewUrl && {reviewUrl})});
      const summary = published ? '已发布：' + url : notice.reviewText || '已存草稿，等待审核。草稿箱入口 ' + xDraftsUrl;
      return { text: summary + '\n麦田稿件：' + id + '\n\n' + s.content, fields:{ postId:id, state, ...notice } };
    }
    if (!['running','prepared','checked'].includes(x.state)) {
      journal(saved,'unknown',{maitianState:x.state}); throw Error('麦田状态 ' + x.state + '，未核实成功；仅核对原稿 ' + id);
    }
    await pause(2000);
  }
  throw Error('麦田尚未返回可核实结果，仅核对原稿 ' + id);
}
