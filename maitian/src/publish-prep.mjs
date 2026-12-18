// L1 发布层：独立的准备与显式小红书发布，公众号始终仅草稿。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import { spawn } from 'node:child_process';
import { redactL1 } from './l1-web.mjs';
import { xDraftBundle } from './prep-bundle.mjs';
import { xhsWindow } from './prep-window.mjs';
import { l1Account } from './l1-account.mjs';
import { fillXEditor, isDedicatedXProfile } from './x-draft-editor.mjs';
import { normalizePrepAgent } from './prep-agent.mjs';
import {prepColumn,initPrepColumns,readPrepColumns} from './prep-columns.mjs';
import { finishXhsDraft } from './prep-xhs-draft.mjs';
import {duplicateContentMessage,xPublishResumeAfter,xDraftResumeAfter} from './prep-owner.mjs';
import {validateEdition,xEditionText} from './platform-rules.mjs';
import {wechatRichJob} from './prep-wechat.mjs';
import {skillText,skillError,stderrTail} from './prep-skill-errors.mjs';
import {accountId,xAccountConfig} from './x-accounts.mjs';

export const BROWSER_BLOCK = '此平台的专用浏览器操作已由本地配置停用；不会改用其它账号、profile 或旧发布引擎。';
export function prepCapabilities(config = {}, env = process.env) {
  const root = env.MAITIAN_LOCAL_SKILLS || path.join(os.homedir(), '.dsh', 'skills');
  return Object.fromEntries(['x', 'xhs', 'wechat'].map(platform => {
    const script = platform === 'x' ? null : path.join(root, platform === 'xhs' ? 'xhs-publish' : 'wechat-publish', 'scripts', `${platform}.mjs`);
    const installed = script ? fs.existsSync(script) : true;
    // 安装检查只读脚本，不读取 accounts.json、profile 或凭据。
    const keepWindow = platform !== 'xhs' || (installed && fs.readFileSync(script, 'utf8').includes("opts['keep-browser']"));
    // 原compare/9368审批拒绝不是这些已授权专用通道的通用禁令。
    // 显式false仍由维护者控制；身份核验是独立的只读通道。
    const settings = config.publishPrep?.[platform];
    const enabled = config.publishPrep?.browserExecution !== false && (platform === 'x'
      ? settings?.browserExecution === true && isDedicatedXProfile(settings.browserProfile,settings.browserPort??9336)
      : settings?.browserExecution !== false && installed && keepWindow);
    const inspectEnabled = config.l1?.[platform]?.browserExecution !== false;
    const draft = platform === 'wechat' ? { supported: true, label: '保存公众号草稿（不发表）' }
      : platform === 'xhs' ? { supported: installed, label: '保存小红书草稿箱（填完关闭页面自动保存，不发布）' }
      : { supported: enabled, label: enabled ? '保存 X 草稿箱（不发布）' : 'X 专用编辑器未启用；启用后才可填写或存草稿' };
    return [platform, { script, installed, browserEnabled: enabled, inspectEnabled, publishEnabled: platform==='xhs' ? true : platform==='x' ? enabled : false, draft,
      mode: platform === 'x' ? '正文和最多4张图可下载为文图包；编辑器填写须显式启用专用 Chrome，仅填写不发布' : platform === 'xhs' ? '本地 xhs-publish，固定 --account ai；只填写留窗，由本人点击发布' : '本地 wechat-publish，只保存草稿并核对成功提示',
      reason: platform === 'x' ? enabled ? '已启用专用 Chrome 填写；执行时重新核验账号、空白编辑页和完整文图，填好后由本人处理。' : 'X 编辑器填写未启用；需在本地配置启用并指定专用 Chrome，仍可下载文图包。' : !installed ? '本地 DSH skill 未安装；不回退旧 hub' : !keepWindow ? '本地 skill 不支持保留窗口，未适配' : enabled ? '使用本地技能专用窗口；执行时核验可见账号。登录、素材检查和本次保存回执决定结果。' : BROWSER_BLOCK }];
  }));
}
function text(value, name, max, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new Error(`${name} 必须为${required ? '非空' : ''}文字，最多 ${max} 字符`);
  return value.trim();
}

function prepSource(source,columns) {
  if (!source || typeof source !== 'object' || Array.isArray(source) || Object.keys(source).some(key => !['project', 'column', 'category', 'runId','agent'].includes(key))) {
    throw new Error('稿件来源只接受项目、栏目、运行编号和AI来源；兼容历史分类字段');
  }
  const project = text(source.project, '来源项目', 100, true);
  const column = prepColumn(source.column,columns);
  const category = source.category===undefined ? undefined : text(source.category, '历史分类', 60);
  const runId = text(source.runId, '运行编号', 120, true);
  if ([project, column, category??''].some(value => /[\x00-\x1f\x7f]/.test(value)) || !/^[\w.:@-]+$/.test(runId)) throw new Error('来源或运行编号格式不对');
  return {project, column, runId,...(category===undefined?{}:{category}),...(source.agent?{agent:normalizePrepAgent(source.agent)}:{})};
}

function prepPublication(receipt, platform, source, input) {
  if (platform !== 'x' || !source || input.test || input.episodeId || !receipt || typeof receipt !== 'object' || Array.isArray(receipt) || Object.keys(receipt).some(key => !['url','publishedAt','verifiedAt'].includes(key))) {
    throw new Error('仅支持来源项目已读回的 X 普通帖回执');
  }
  const match = typeof receipt.url==='string' && /^https:\/\/x\.com\/([A-Za-z0-9_]{1,15})\/status\/(\d{1,25})$/.exec(receipt.url);
  if (!match) throw new Error('请提供核对过的 X 公开原帖链接');
  const time = value => typeof value==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
  const published = time(receipt.publishedAt), verified = time(receipt.verifiedAt);
  if (!Number.isFinite(published) || !Number.isFinite(verified) || published>verified || verified>Date.now()) throw new Error('请提供实际发布时间及随后核对原帖的时间');
  return {url:receipt.url, account:match[1], postId:match[2], publishedAt:new Date(published).toISOString(), verifiedAt:new Date(verified).toISOString()};
}
export function normalizePrep(input, config = {}, columns) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !['x', 'xhs', 'wechat'].includes(input.platform)) throw new Error('仅支持 X、小红书图文、公众号');
  if (Object.keys(input).some(k => !['platform','accountId', 'title', 'content', 'caption','digest','author','cover','coverImage','coverFromBody','imagePositions','htmlFile','inlineImages','video','version', 'images', 'topics', 'promotionReview', 'episodeId', 'test', 'source', 'publication'].includes(k))) throw new Error('发布准备包含不支持的字段（不接受 submit、命令或凭据）');
  const source = input.source === undefined ? null : prepSource(input.source,columns);
  const platform = input.platform;
  if(input.accountId!==undefined&&(platform!=='x'||!accountId(input.accountId)))throw Error('accountId 仅用于X账户');
  const publication = input.publication === undefined ? null : prepPublication(input.publication, platform, source, input);
  const title = text(input.title ?? '', '标题', 500, platform !== 'x');
  const content = text(input.content, '正文', 100000, true);
  const images = input.images ?? [], topics = input.topics ?? [];
  if (!Array.isArray(images) || images.length > (platform === 'x' ? 4 : platform==='xhs'?18:20) || (platform === 'xhs' && !images.length)) throw new Error('小红书需要 1–18 张本地图；X 最多4张；公众号最多20张');
  let totalBytes=0;
  const files = images.map(file => {
    if (typeof file !== 'string' || !path.isAbsolute(file) || /^(?:\\\\|\/\/)/.test(file) || !/\.(png|jpe?g|webp)$/i.test(file)) throw new Error('图片必须为本机绝对路径 PNG/JPEG/WebP，不接受网络共享路径');
    const stat=fs.statSync(file); totalBytes+=stat.size;
    if (!stat.isFile() || !stat.size || stat.size>32*1024*1024 || totalBytes>64*1024*1024) throw new Error('图片必须为非空文件，单图不超过32MB、整组不超过64MB');
    const fd=fs.openSync(file,'r'), head=Buffer.alloc(12);
    try { fs.readSync(fd,head,0,12,0); } finally { fs.closeSync(fd); }
    const ext=path.extname(file).toLowerCase();
    if (!(ext==='.png' ? head.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])) : ext==='.webp' ? head.toString('ascii',0,4)==='RIFF' && head.toString('ascii',8,12)==='WEBP' : head[0]===255 && head[1]===216 && head[2]===255)) throw new Error('图片扩展名与文件头不符');
    return path.resolve(file);
  });
  if (!Array.isArray(topics) || topics.length > 10 || topics.some(t => typeof t !== 'string' || t.length > 40)) throw new Error('话题格式不对');
  if (input.test != null && typeof input.test !== 'boolean') throw new Error('test 必须为布尔值');
  if (input.episodeId != null && (typeof input.episodeId !== 'string' || input.episodeId.length > 200)) throw new Error('作品 ID 无效');
  // 审阅声明原样交给本地 skill 验证，不补造“已看图”记录。
  if (input.promotionReview != null && (typeof input.promotionReview !== 'object' || Array.isArray(input.promotionReview))) throw new Error('promotionReview 格式不对');
  const job = { title, content, images: files, topics, submit: false,
    ...(platform === 'wechat' ? {caption:text(input.digest ?? input.caption ?? '', '摘要',1000),author:text(input.author??'','作者',200)} : {}),
    ...(platform === 'xhs' ? { account: 'ai', promotionReview: input.promotionReview ?? {} } : {}) };
  if (input.test && !/^【测试(?:稿)?】/.test(job.title)) job.title = `【测试】${job.title}`;
  if (input.test && !/勿发布|勿发表/.test(job.content)) job.content = `工作台改版测试稿，请勿发布\n${content}`;
  const cover=input.cover??input.coverImage??(platform==='xhs'?files[0]:null);
  if(cover!=null){if(typeof cover!=='string'||!path.isAbsolute(cover)||/^(?:\\\\|\/\/)/.test(cover)||! /\.(png|jpe?g|webp)$/i.test(cover)||!fs.statSync(cover).isFile())throw Error('封面须为本机图片');normalizePrep({platform:'x',content:'封面检查',images:[cover]});job.coverImage=path.resolve(cover);if(platform==='xhs'){const index=files.indexOf(job.coverImage);job.images=index<0?[job.coverImage,...files]:[files[index],...files.slice(0,index),...files.slice(index+1)];}}
  if(platform==='wechat')job.coverFromBody=true;
  if(input.htmlFile!=null){if(platform!=='wechat'||!path.isAbsolute(input.htmlFile)||! /\.html?$/i.test(input.htmlFile)||!fs.statSync(input.htmlFile).isFile())throw Error('HTML须为本机公众号正文文件');job.htmlFile=input.htmlFile;}
  if(input.inlineImages!=null){if(!job.htmlFile||!Array.isArray(input.inlineImages)||input.inlineImages.length>20)throw Error('章节图片需要HTML且最多20张');job.inlineImages=input.inlineImages.map(im=>{if(!im||! /^[\w-]{1,64}$/.test(im.id)||!path.isAbsolute(im.file)||! /\.(png|jpe?g|webp)$/i.test(im.file)||!fs.statSync(im.file).isFile())throw Error('章节图片格式不正确');return {id:im.id,file:im.file};});}
  if(input.imagePositions!=null){if(platform!=='wechat'||!Array.isArray(input.imagePositions)||input.imagePositions.length>20||input.imagePositions.some(p=>!p||!files.includes(p.image)||!Number.isInteger(p.afterParagraph)||p.afterParagraph<0))throw Error('正文图片位置格式不正确');job.imagePositions=input.imagePositions;}
  const validation=validateEdition(platform,{...job,images:[...job.images,...(job.inlineImages??[]).map(im=>im.file)],video:input.video},config);
  if(!publication&&!validation.ok)throw Error(validation.issues.map(i=>i.message).join('；'));
  if(platform==='x')job.content=xEditionText(job);
  const wechatCover=platform==='wechat'?job.coverImage:undefined;
  if(platform==='wechat')delete job.coverImage;
  return { platform, ...(input.accountId&&input.accountId!=='default'?{accountId:input.accountId}:{}), job, ...(wechatCover?{wechatCover}:{}), episodeId: input.episodeId || null, test: input.test === true, ...(source ? {source} : {}), ...(publication ? {publication} : {}) };
}
export function prepCommand(platform, kind, { script, jobFile }) {
  if (!['xhs', 'wechat'].includes(platform) || !['check', 'execute', 'draft', 'publish'].includes(kind)) throw new Error('只支持检查、填写、存草稿和显式发布');
  if(platform==='wechat'&&kind==='publish')throw Error('公众号仅存草稿，不能发布');
  if(platform==='wechat'&&kind==='execute')return [fileURLToPath(new URL('./prep-wechat-run.mjs',import.meta.url)),script,jobFile];
  if(platform==='xhs'&&kind==='publish')return [script,'post','--job',jobFile,'--account','ai','--submit'];
  // 小红书草稿：填完后由 skill 关闭浏览器，页面关闭即自动存草稿（官方页面没有存草稿按钮）。
  if(platform==='xhs'&&kind==='draft')return [script,'post','--job',jobFile,'--account','ai','--keep-browser'];
  return [script, kind === 'check' ? platform === 'xhs' ? 'preflight' : 'check' : 'post', '--job', jobFile,
    ...(platform === 'xhs' ? kind === 'check' ? ['--kind', 'post', '--account', 'ai'] : ['--account', 'ai', '--keep-browser'] : [])];
}
export function acceptPrepResult(platform, kind, code, result) {
  if(!['check','execute','draft','publish'].includes(kind))throw Error('只支持检查、填写、存草稿和显式发布');
  if(platform==='xhs'&&kind==='publish'){
    if(code!==0||result?.ok!==true)throw new Error('小红书发布回执不可用；结果未知，先核对原笔记，勿重跑');
    if(result.submitted===true)return 'published';
    // skill 发布前查到同标题笔记会跳过提交，这是已有稿，不是未知。
    if(result.alreadyPublished===true)return 'already_exists';
    throw new Error('小红书发布回执不符合提交成功约束；结果未知，先核对原笔记，勿重跑');
  }
  if (code !== 0 || result?.ok !== true || result?.submitted === true) throw new Error('本地 skill 失败或回执不符合只准备约束；先人工核对页面，勿直接重跑');
  if (kind === 'check') {
    if (!(platform === 'xhs' ? result.offlineOnly === true : result.offline === true)) throw new Error('缺少离线检查证明');
    return 'checked';
  }
  if (platform === 'xhs' && kind === 'draft') {
    if (result.submitted !== false || result.dryRun !== true) throw new Error('小红书草稿回执不符合未提交约束；先核对草稿箱');
    return 'draft_saved';
  }
  if (platform === 'wechat' && result.savedAsDraft === true && result.submitted === false) return 'draft_saved';
  if (platform === 'xhs' && result.dryRun === true && result.submitted === false) return 'awaiting_user';
  throw new Error('缺少填好 / 草稿保存证明，状态保持未确认');
}

// The XHS skill only reports LOGIN_REQUIRED before it fills or uploads a note.
// Its browser cleanup can wrap that code in BROWSER_FAILED.
function xhsFailureBeforeUpload(result) {
  if (result?.ok !== false || result.platform !== 'xiaohongshu' || result.command !== 'post' ||
      result.submitted === true || result.submissionAttempted || result.alreadyPublished || result.url) return null;
  const code = result.code === 'BROWSER_FAILED' && result.operationCode ? result.operationCode : result.code;
  if (code === 'LOGIN_REQUIRED') return 'login_required';
  if (result.stage === 'before_upload' && result.submissionAttempted === false && result.submitted === false) return 'blocked_before_upload';
  return null;
}

const xhsPreUploadStates = ['login_required','blocked_before_upload'];

function wechatFailureEvidence(code, result, stderr, error) {
  const bool = value => typeof value === 'boolean' ? value : null;
  const knownCode = value => typeof value==='string' && value ? skillText(value,80) : null;
  const saveConfirmed=result?.savedAsDraft===true && result?.submitted===false;
  const cleanupFailed=result?.code==='BROWSER_FAILED' && (saveConfirmed || knownCode(result?.operationCode)!==null);
  return {
    exitCode: Number.isInteger(code) ? code : null,
    receiptParsed: result !== undefined,
    resultOk: bool(result?.ok),
    submitted: bool(result?.submitted),
    savedAsDraft: bool(result?.savedAsDraft),
    skillCode: knownCode(result?.code) ?? 'UNKNOWN',
    message: skillText(result?.message ?? error?.message),
    hint: skillText(result?.hint),
    screenshot: typeof result?.screenshot==='string' ? skillText(result.screenshot) : null,
    stderrTail: stderr,
    ...(result?.errorName?{errorName:skillText(result.errorName,80)}:{}),
    ...(result?.operationMessage?{operationMessage:skillText(result.operationMessage)}:{}),
    operationCode: knownCode(result?.operationCode),
    saveConfirmed, cleanupFailed,
    draftVerified: bool(result?.draftVerified),
    stage: result===undefined ? 'receipt_unreadable' : result?.submitted===true ? 'unexpected_submission'
      : saveConfirmed ? 'saved_but_incomplete' : cleanupFailed ? 'operation_and_cleanup_failed' : 'save_unconfirmed',
  };
}

const jobDigest = file => {
  const bytes=fs.readFileSync(file), job=JSON.parse(bytes);
  const files=[...job.images,...(job.inlineImages??[]).map(im=>im.file),...(job.coverImage?[job.coverImage]:[]),...(job.htmlFile?[job.htmlFile]:[])];
  return crypto.createHash('sha256').update(bytes).update(JSON.stringify(files.map(f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')))).digest('hex');
};
const contentDigestFor = data => crypto.createHash('sha256').update(JSON.stringify({
  ...data, job: { ...data.job, images: data.job.images.map(file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')) },
})).digest('hex');

export function createPrepService({ db, home, root, config, secrets = [], spawnChild = spawn, runX = fillXEditor, canUseXAccount=()=>false, env = process.env }) {
  initPrepColumns(db);
  // 单独表不改变原 hub 的 tasks 状态约定；准备完成绝不等于 published。
  db.exec('CREATE TABLE IF NOT EXISTS publish_preparations (id TEXT PRIMARY KEY, record TEXT NOT NULL)');
  const save = r => db.prepare('INSERT OR REPLACE INTO publish_preparations VALUES (?,?)').run(r.id, JSON.stringify(r));
  const get = id => { const row = db.prepare('SELECT record FROM publish_preparations WHERE id=?').get(id); if (!row) throw new Error('准备任务不存在'); return JSON.parse(row.record); };
  const list = () => db.prepare('SELECT record FROM publish_preparations ORDER BY rowid DESC LIMIT 30').all().map(row => JSON.parse(row.record));
  const jobFolder = id => path.join(home, 'data', 'publish-prep', id);
  const jobFile = id => {
    const revision = get(id).jobRevision;
    return path.join(jobFolder(id), revision ? `job-${revision}.json` : 'job.json');
  };
  const findPublication = db.prepare(`SELECT id FROM publish_preparations WHERE json_extract(record,'$.platform')='x'
    AND (json_extract(record,'$.publication.postId')=? OR lower(json_extract(record,'$.url'))=lower(?))`);
  // 重启时无法证明子进程已结束，标 unknown，禁止盲目重复上传 / 新建草稿。
  for (const {record} of db.prepare("SELECT record FROM publish_preparations WHERE json_extract(record,'$.state')='running'").all()) {
    const r=JSON.parse(record);
    r.state = 'unknown'; r.error = '服务重启，执行结果未确认；请人工核对平台后处理';
    const op=r.operations?.at(-1);if(op&&!op.finishedAt)Object.assign(op,{state:'unknown',interruptedAt:new Date().toISOString()});
    save(r);
  }

  function archiveXhsPreUploadReceipt(id, operation, receiptFile) {
    const archive = path.join(jobFolder(id), `receipt-before-upload-${Date.parse(operation.startedAt)}.json`);
    if (!fs.existsSync(archive)) fs.copyFileSync(receiptFile, archive, fs.constants.COPYFILE_EXCL);
  }

  function recordXhsPreUploadFailure(record, operation, result, state) {
    const code = result.operationCode || result.code;
    const message = state === 'login_required'
      ? '小红书 AI 号需要登录。此次未上传或提交，登录后可沿原稿重新检查或存草稿。'
      : `小红书在上传前停止：${redactL1(skillText(result.message),secrets)}`;
    record.state = state;
    record.error = message;
    record.note = message;
    record.evidence = {submitted:false, account:'ai'};
    record.failureEvidence = {
      skillCode:skillText(code,80), stage:'before_upload', message,
      ...(result.code === 'BROWSER_FAILED' && result.operationCode ? {
        cleanupFailed:true, cleanupMessage:redactL1(skillText(result.message),secrets),
      } : {}),
    };
    operation.failureEvidence = record.failureEvidence;
  }

  function legacyXhsStorageStop(op, result) {
    // The old image-draft path waited 2.5 seconds on the upload page before sending any files.
    if (op.kind !== 'draft' || Date.parse(op.finishedAt)-Date.parse(op.startedAt) >= 2500 ||
        Date.parse(op.finishedAt) < Date.parse(op.startedAt) ||
        result?.ok !== false || result.platform !== 'xiaohongshu' || result.command !== 'post' ||
        result.code !== 'USAGE' || result.submitted === true || result.submissionAttempted || result.url ||
        !result.promotionPreflight?.ready || result.promotionPreflight.phase !== 'final' ||
        (!env.PUBLISH_SKILL_DATA && !env.LOCALAPPDATA)) return null;
    const dataRoot = env.PUBLISH_SKILL_DATA || path.join(env.LOCALAPPDATA,'agent-publish');
    return result.message === `UNKNOWN: unknown error, mkdir '${dataRoot}'` ? 'blocked_before_upload' : null;
  }

  // Recover older rows only when the canonical receipt belongs to the last completed action.
  for (const {record} of db.prepare("SELECT record FROM publish_preparations WHERE json_extract(record,'$.platform')='xhs' AND json_extract(record,'$.state')='unknown'").all()) {
    const row = JSON.parse(record);
    const op = row.operations?.at(-1);
    if (row.readOnlyReceipt || row.url || !op || op.state !== 'unknown' || !op.finishedAt ||
        !['execute','draft','publish'].includes(op.kind) || row.kind !== op.kind) continue;
    const receiptFile = path.join(jobFolder(row.id), 'receipt.json');
    let result, state;
    try {
      const {mtimeMs} = fs.statSync(receiptFile);
      if (!(mtimeMs >= Date.parse(op.startedAt) && mtimeMs <= Date.parse(op.finishedAt) + 1)) continue;
      result = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
      state = xhsFailureBeforeUpload(result) || legacyXhsStorageStop(op,result);
      if (!state) continue;
      archiveXhsPreUploadReceipt(row.id, op, receiptFile);
    } catch { continue; }
    recordXhsPreUploadFailure(row, op, result, state);
    op.reconciledState = row.state;
    save(row);
  }

  function canReviseXhsPreparation(record) {
    return record.platform === 'xhs' && [...xhsPreUploadStates,'prepared','checked','check_failed'].includes(record.state) &&
      record.operations?.some(op => op.failureEvidence?.stage === 'before_upload' || op.failureEvidence?.skillCode === 'LOGIN_REQUIRED');
  }

  function reviseXhsPreparation(id, input) {
    const record = get(id);
    if (!canReviseXhsPreparation(record)) throw new Error('小红书准备记录当前不能更新');
    const data = normalizePrep(input,config,readPrepColumns(db));
    const contentDigest = contentDigestFor(data);
    const revision = crypto.randomUUID();
    fs.writeFileSync(path.join(jobFolder(id), `job-${revision}.json`), JSON.stringify(data.job,null,2));
    Object.assign(record,{state:'prepared',title:data.job.title,imageCount:data.job.images.length,
      jobRevision:revision,contentDigest,note:'已更新原小红书稿件，请重新检查'});
    for (const key of ['checkedDigest','evidence','failureEvidence','error']) delete record[key];
    save(record);
  }

  function savePublication(record, publication) {
    const {url, publishedAt} = publication;
    if (record.url && record.url.toLowerCase() !== url.toLowerCase()) throw new Error('此稿已经关联另一条公开原帖');
    if (record.publication) {
      if (record.publication.publishedAt !== publishedAt) throw new Error('原帖已有不同的发布时间');
      return record;
    }
    const existing = findPublication.get(publication.postId, url);
    if (existing && existing.id !== record.id) throw new Error('该原帖已关联另一条发布记录');
    Object.assign(record, {state:'published', url, publishedAt, publication, note:'来源项目已核对公开原帖'});
    delete record.error;
    save(record);
    return record;
  }
  function create(input, { rejectContentReuse = false } = {}) {
    if (db.prepare("SELECT 1 FROM publish_preparations WHERE json_extract(record,'$.state')='running'").get()) throw new Error('已有准备操作在运行');
    const scoped=input?.platform==='x'?xAccountConfig(config,input.accountId||'default',db):config;
    if(input?.platform==='x'&&input.accountId&&input.accountId!=='default')l1Account(scoped,'x');
    const {source, publication, wechatCover, ...data} = normalizePrep(input, scoped,readPrepColumns(db));
    if (publication && publication.account.toLowerCase() !== l1Account(scoped,'x').toLowerCase()) throw new Error('原帖与所选 X 账号不符');
    const contentDigest = contentDigestFor(data);
    const same = source
      ? db.prepare(`SELECT record FROM publish_preparations WHERE json_extract(record,'$.platform')=?
          AND json_extract(record,'$.source.project')=? AND json_extract(record,'$.source.column')=? AND json_extract(record,'$.source.runId')=?
          AND COALESCE(json_extract(record,'$.accountId'),'default')=?`)
        .get(data.platform, source.project, source.column, source.runId,data.accountId||'default')
      : db.prepare("SELECT record FROM publish_preparations WHERE json_extract(record,'$.contentDigest')=? AND json_extract(record,'$.source') IS NULL").get(contentDigest);
    if (same) {
      const record = JSON.parse(same.record);
      if (rejectContentReuse && !source) {
        throw Object.assign(Error(duplicateContentMessage+'（准备记录 '+record.id+'）'), { code: 'DUPLICATE_CONTENT' });
      }
      if (source && record.contentDigest !== contentDigest) {
        throw new Error('同一运行编号已收过不同稿件，请检查任务编号');
      }
      if(source?.agent && record.source?.agent && JSON.stringify(source.agent)!==JSON.stringify(record.source.agent))throw Error('同一交稿记录已有不同AI来源，不能覆盖');
      return publication ? savePublication(record, publication) : record;
    }
    if (data.episodeId) {
      const task = db.prepare('SELECT state FROM tasks WHERE episode_id=? AND platform=?').get(data.episodeId, data.platform);
      if (!task) throw new Error('该作品没有此平台任务');
      if (['published', 'scheduled', 'filled', 'awaiting_user', 'draft_saved','submitted','already_exists','unknown'].includes(task.state)) throw new Error('此作品已发布 / 已准备或结果未确认，禁止重复准备');
      if (db.prepare("SELECT 1 FROM publish_preparations WHERE json_extract(record,'$.episodeId')=? AND json_extract(record,'$.platform')=?").get(data.episodeId, data.platform)) throw new Error('该作品已有准备记录，请先核对原任务');
    }
    const id = crypto.randomUUID(), folder = jobFolder(id);
    if (publication && findPublication.get(publication.postId, publication.url)) throw new Error('该原帖已关联另一条发布记录');
    fs.mkdirSync(folder, { recursive: true });
    if(data.platform==='wechat'){Object.assign(data.job,wechatRichJob(data.job,wechatCover,folder));delete data.job.imagePositions;delete data.job.coverImage;}
    // X 下载包冻结素材，源文件后来改动不会改变已经准备的草稿。
    if (data.platform === 'x') data.job.images = data.job.images.map((file,i) => {
      const target=path.join(folder,`${String(i+1).padStart(2,'0')}${path.extname(file).toLowerCase()}`);
      fs.copyFileSync(file,target); return target;
    });
    fs.writeFileSync(path.join(folder, 'job.json'), JSON.stringify(data.job, null, 2));
    const r = { id, platform: data.platform,...(data.accountId?{accountId:data.accountId,account:l1Account(scoped,'x')}:{}), episodeId: data.episodeId, test: data.test, title: data.job.title,
      imageCount:data.job.images.length+(data.job.inlineImages?.length??0), contentDigest, state: 'prepared', createdAt: new Date().toISOString(),
      ...(source ? {source} : {}), note: source ? '项目已交稿，可在此核对后继续处理' : '本地任务已生成；未操作平台、未上传、未存平台草稿' };
    if (publication) return savePublication(r, publication);
    save(r); return r;
  }
  function startX(r, kind, cap, actor, scoped, resumeAfter) {
    if (!['execute','draft','publish'].includes(kind)) throw new Error('X 文图任务不运行本地 skill 离线检查');
    if (kind==='draft' && !cap.draft?.supported) throw new Error(cap.draft?.label||'X 草稿未启用');
    if (r.state === 'awaiting_user'||r.state === 'draft_saved'||r.state === 'published') return r;
    if (resumeAfter !== undefined) {
      const expected = kind === 'draft'
        ? xDraftResumeAfter(r, JSON.parse(fs.readFileSync(path.join(path.dirname(jobFile(r.id)), 'x-editor.json'), 'utf8')))
        : kind === 'publish' ? xPublishResumeAfter(r) : undefined;
      if (!resumeAfter || resumeAfter !== expected)
        throw new Error('原 X 操作未确认未提交，或回执已变更');
    } else if (r.state !== 'prepared') throw new Error('X 编辑器结果需本人核对，禁止直接重跑');
    if (!cap.browserEnabled) throw new Error(cap.reason);
    const file = jobFile(r.id), job = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (job.submit !== false || contentDigestFor({ platform: r.platform,...(r.accountId?{accountId:r.accountId}:{}), job, episodeId: r.episodeId, test: r.test }) !== r.contentDigest) {
      throw new Error('X 文图素材已变化，禁止填写');
    }
    const account = l1Account(scoped, 'x');
    if(r.account&&r.account.toLowerCase()!==account.toLowerCase())throw Error('稿件绑定账号与当前账号不一致');
    if(scoped._xAccountRoute&&kind==='execute')throw Error('新增X账户请选择存草稿或明确发布，避免关闭窗口后丢失未保存正文');
    const profile = scoped.publishPrep.x.browserProfile, port=scoped.publishPrep.x.browserPort??9336;
    r.state = 'running';
    r.kind = kind;
    if (resumeAfter) {
      Object.assign(r.operations.at(-1), { evidence:r.evidence, error:r.error });
      delete r.evidence;
      delete r.error;
      delete r.code;
    }
    const operation={kind,actor,...(r.accountId?{accountId:r.accountId,account}:{}),startedAt:new Date().toISOString()};
    r.operations=[...(r.operations??[]),operation];
    save(r);
    void (async () => {
      try {
        const input={account,profile,port,job,folder:path.dirname(file)}, options={saveDraft:kind==='draft',publish:kind==='publish'};
        const receipt = scoped._xAccountRoute&&runX===fillXEditor
          ? await (await import('./l1-browser.mjs')).withL1Browser(scoped,async (page,connection)=>runX(input,async()=>connection,options),'x')
          : await runX(input,undefined,options);
        if (kind === 'publish') {
          if (receipt?.submitted !== true || typeof receipt.url !== 'string' || !new RegExp(`^https://x\\.com/${account}/status/\\d+$`,'i').test(receipt.url)) {
            throw new Error('未读到 X 发布成功回执及公开链接，结果未确认；请到主页核对，勿重发');
          }
          r.state = 'published';
          r.evidence = { submitted: true, url: receipt.url, proof: receipt.proof, screenshot: receipt.screenshot };
          r.url = receipt.url;
          r.note = '已发布到 X，已读回公开链接。';
        } else if (receipt?.submitted !== false || receipt.editorFilled !== true || receipt.imageCount !== job.images.length) {
          throw new Error('缺少 X 编辑器完整文图回执');
        } else if (kind === 'draft') {
          if (receipt.draftSaved !== true) throw new Error('未读到 X 草稿保存确认，结果未确认；请到草稿箱核对');
          r.state = 'draft_saved';
          r.evidence = { submitted: false, savedAsDraft: true, imageCount: receipt.imageCount, screenshot: receipt.screenshot,
            ...(receipt.draftId?{draftId:receipt.draftId,draftUrl:receipt.draftUrl}:{}) };
          r.note = '已存 X 草稿箱（未发布）；请到 X 草稿箱核对，不要重复填写';
        } else {
          r.state = 'awaiting_user';
          r.evidence = receipt;
          r.note = '完整正文和图片已在 X 新编辑页读回，留给本人核对。';
        }
        if(receipt.publicVerified===true)Object.assign(r.evidence,{publicVerified:true,verifiedAt:receipt.verifiedAt});
        const cleanup=Object.fromEntries(['editorClosed','editorCleanupError','readerClosed','readerCleanupError']
          .filter(key=>key in receipt).map(key=>[key,receipt[key]]));
        if(Object.keys(cleanup).length)Object.assign(r.evidence,JSON.parse(redactL1(JSON.stringify(cleanup),secrets)));
        if(cleanup.editorClosed===false||cleanup.readerClosed===false)r.note+=' 本次 X 窗口关闭未确认。';
        if (r.episodeId) db.prepare('UPDATE tasks SET state=?,detail=?,url=COALESCE(?,url),updated_at=? WHERE episode_id=? AND platform=?')
          .run(r.state, r.note, r.url??null, new Date().toISOString(), r.episodeId, r.platform);
      } catch (error) {
        r.error = redactL1(error.message, secrets);
        if(error.code==='X_EDITOR_OCCUPIED'){
          r.state='failed';
          r.code=error.code;
          r.evidence={stage:'verify-browser',submitted:false,mayHaveSent:false};
          r.note='已有 X 编辑页，本次在填写前停止，未发送或存草稿。';
          Object.assign(operation,{code:r.code,stage:r.evidence.stage,mayHaveSent:false});
        }else if(error.code==='X_DRAFT_SAVE_UNAVAILABLE'){
          r.state='failed';
          r.code=error.code;
          r.evidence={stage:'save-draft',submitted:false,savedAsDraft:false};
          r.note='X 编辑器没有提供保存草稿选项。';
          Object.assign(operation,{code:r.code,stage:r.evidence.stage,mayHaveSent:false});
        }else if(error.publicationEvidence){
          r.evidence=JSON.parse(redactL1(JSON.stringify(error.publicationEvidence),secrets));
          const notSubmitted=r.evidence.submitted===false&&r.evidence.mayHaveSent===false;
          r.state=notSubmitted?'failed':'unknown';
          r.note=notSubmitted?'本次未提交 X 帖子。':r.evidence.submitted===true?'已收到平台发送提示；公开文图和链接尚未核实，请勿重发':'已尝试提交，公开结果尚未核实，请勿重发';
        }else r.state='unknown';
        if(error.xCleanup){
          r.evidence={...r.evidence,...JSON.parse(redactL1(JSON.stringify(error.xCleanup),secrets))};
          if(error.xCleanup.editorClosed===false||error.xCleanup.readerClosed===false)r.note=(r.note?r.note+' ':'')+'本次 X 窗口关闭未确认。';
        }
      } finally {
        r.finishedAt = new Date().toISOString();
        Object.assign(operation,{finishedAt:r.finishedAt,state:r.state});
        save(r);
      }
    })();
    return get(r.id);
  }
  function start(id, kind, caller, approval, selectedAccountId, resumeAfter) {
    const actor=caller===undefined?null:normalizePrepAgent(caller);
    if(db.prepare("SELECT 1 FROM publish_preparations WHERE json_extract(record,'$.state')='running'").get()) throw new Error('已有准备操作在运行');
    if (!['check', 'execute','draft','publish'].includes(kind)) throw new Error('不支持的动作');
    const r = get(id),scoped=r.platform==='x'?xAccountConfig(config,r.accountId||'default',db):config, cap = prepCapabilities(scoped, env)[r.platform];
    if(r.platform==='x'&&['draft','publish'].includes(kind)){
      if(typeof selectedAccountId!=='string')throw Error('请选择已登录的X发布账户');
      accountId(selectedAccountId);
      if(selectedAccountId!==(r.accountId||'default'))throw Error('所选X账户与稿件目标不一致，已有准备记录不能换号');
      if(!canUseXAccount(selectedAccountId))throw Error('所选X账户尚未确认登录或登录已失效，请先登录');
    }
    if(kind==='publish'){
      if(r.platform==='wechat')throw new Error('公众号本地 skill 只存草稿，不能直接发表；请先存草稿，再由本人在后台发表或群发');
      if(!cap.publishEnabled)throw new Error('此平台未启用直接发布');
    }
    if(kind==='draft'){
      if(r.platform==='wechat')kind='execute';
      else if(!cap.draft?.supported)throw new Error(cap.draft?.label||'此平台存草稿未启用');
    }
    if (r.readOnlyReceipt) throw new Error('历史回执只读；不能重新检查或上传');
    if (r.platform === 'x') return startX(r, kind, cap, actor,scoped,resumeAfter);
    if (resumeAfter !== undefined) throw new Error('仅 X 发布支持沿原记录继续');
    if (kind === 'execute' && ['awaiting_user','draft_saved'].includes(r.state)) {
      const current = jobDigest(jobFile(id));
      if (current === r.checkedDigest) return r;
      throw new Error('已填任务摘要变化，禁止重新上传；先核对原窗口');
    }
    if (['running', 'unknown', 'awaiting_user', 'draft_saved', 'published','submitted','already_exists', 'failed'].includes(r.state)) throw new Error('结果未确认或已到位；请人工核对，禁止直接重跑');
    if (kind !== 'check' && !cap.browserEnabled) throw new Error(cap.reason);
    if (kind !== 'check' && !['checked',...xhsPreUploadStates].includes(r.state)) throw new Error('必须先通过本地 skill 离线检查');
    if (kind !== 'check' && r.platform === 'xhs' && db.prepare("SELECT 1 FROM publish_preparations WHERE id<>? AND json_extract(record,'$.platform')='xhs' AND json_extract(record,'$.state') IN ('awaiting_user','unknown') AND COALESCE(json_extract(record,'$.windowReleased'),0)=0").get(id)) throw new Error('ai 专用窗口已有待手动发布或结果未知的任务；先核对现稿，禁止覆盖或新建另一份');
    if (!cap.installed) throw new Error(cap.reason);
    const file = jobFile(id), job = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (job.submit !== false || (r.platform === 'xhs' && job.account !== 'ai')) throw new Error('任务安全约束已改变，拒绝执行');
    const digest = jobDigest(file);
    if (kind !== 'check' && r.checkedDigest !== digest) throw new Error('任务已变化，必须重新检查');
    let executionFile=file;
    if(kind==='publish'){
      // skill 把 job.submit:false 视为禁止提交，发布要用一份 submit:true 的执行副本；原任务快照保持 submit:false。
      executionFile=path.join(path.dirname(file),'job.publish.json');
      fs.writeFileSync(executionFile, JSON.stringify({...job,submit:true},null,2));
    }
    let output = '', stderr = Buffer.alloc(0), stderrTruncated=false, done = false;
    const operation={kind,actor,startedAt:new Date().toISOString()};
    r.operations=[...(r.operations??[]),operation];
    r.state = 'running'; r.kind = kind; r.error = ''; save(r);
    const receiptFile = path.join(path.dirname(executionFile), 'receipt.json');
    const finish = async (code, error) => {
      if (done) return; done = true;
      let result;
      try {
        if (error) throw error;

        try { fs.writeFileSync(receiptFile, output || ''); } catch {}
        try { result = JSON.parse(output); } catch { throw new Error('本地 skill 回执不是有效 JSON；结果未确认'); }
        if (r.platform === 'xhs' && kind !== 'check' && xhsFailureBeforeUpload(result)) archiveXhsPreUploadReceipt(r.id, operation, receiptFile);
        if (kind === 'check' && result?.ok !== true) throw new Error('本地 skill 离线检查未通过；请检查素材、逐图审阅记录和图片哈希，不代表可上传');
        r.state = acceptPrepResult(r.platform, kind, code, result);
        if (r.platform === 'xhs') delete r.failureEvidence;
        if (kind === 'draft' && r.platform === 'xhs') {
          const draft = await finishXhsDraft({ title: r.title });
          if (!draft.verified) throw new Error('小红书草稿列表没有读到本篇，结果未确认；先核对草稿箱，勿重跑');
          r.draftVerified = true;
        }
        if (kind === 'check') r.checkedDigest = digest;
        r.note = kind === 'check' ? '本地 skill 离线检查通过；不代表平台验收' : kind === 'publish' ? (r.state === 'already_exists' ? '平台已有同标题笔记，未重复提交；请到笔记管理核对' : '已提交发布并读到成功回执；公开状态待核对') : kind === 'draft' ? '已填写并关闭页面，小红书自动存草稿；请到草稿箱核对' : r.platform === 'wechat' ? '已读到本次显式草稿保存成功回执；未发表' : '已填好，专用窗口留给你核对并亲自发布';
        if(kind==='publish'&&typeof result.url==='string')r.url=result.url;
        if (kind !== 'check' && r.episodeId) {
          db.prepare('UPDATE tasks SET state=?,detail=?,updated_at=? WHERE episode_id=? AND platform=?').run(r.state, r.note, new Date().toISOString(), r.episodeId, r.platform);
        }
        r.evidence = { submitted: result.submitted === false ? false : null,
          ...(Array.isArray(result.browserCleanup)?{browserCleanup:result.browserCleanup.map(item=>({remaining:Number.isInteger(item.remaining)?item.remaining:null,kept:item.kept===true}))}:{}),
          ...(typeof result.titleFinal==='string' ? {titleFinal:result.titleFinal.slice(0,100)} : {}),
          ...(typeof result.screenshot === 'string' && path.isAbsolute(result.screenshot) && !/^(?:\\\\|\/\/)/.test(result.screenshot) ? { screenshot: redactL1(skillText(result.screenshot),secrets) } : {}),
          ...(r.platform === 'xhs' ? { dryRun: result.dryRun === true, account: 'ai', keepBrowser: true } : {}),
          ...(r.platform === 'wechat' ? { savedAsDraft: result.savedAsDraft === true, draftVerified: result.draftVerified === true,
            confirmation:skillText(result.confirmation),bodyImageCount:result.bodyImageCount??null,coverBodyImageIndex:result.coverBodyImageIndex??null,
            skill:{code:skillText(result.code,80),message:redactL1(skillText(result.message),secrets),hint:redactL1(skillText(result.hint),secrets),stderrTail:redactL1(stderrTail(stderr.toString('utf8'),stderrTruncated),secrets)},
            draftListCheck:result.draftListCheck?{verified:result.draftListCheck.verified===true,matches:result.draftListCheck.matches??null,screenshot:skillText(result.draftListCheck.screenshot),error:skillText(result.draftListCheck.error)}:null } : {}) };
      } catch (e) {
        r.state = kind !== 'check' ? 'unknown' : 'check_failed';
        r.error = redactL1(skillText(e.message), secrets);
        if (r.platform === 'xhs') {
          delete r.evidence;
          delete r.failureEvidence;
          const state = kind === 'check' ? null : xhsFailureBeforeUpload(result);
          if (state) recordXhsPreUploadFailure(r, operation, result, state);
          else if (result?.ok === false) {
            r.failureEvidence = {
              skillCode:skillText(result.code,80),
              message:redactL1(skillText(result.message),secrets),
              ...(result.operationCode ? {operationCode:skillText(result.operationCode,80)} : {}),
            };
            operation.failureEvidence = r.failureEvidence;
          }
        }
        if (r.platform === 'wechat') {
          r.failureEvidence = wechatFailureEvidence(code, result,redactL1(stderrTail(stderr.toString('utf8'),stderrTruncated),secrets),e);
          for(const key of ['message','hint','screenshot','operationMessage'])if(r.failureEvidence[key])r.failureEvidence[key]=redactL1(r.failureEvidence[key],secrets);
          if(Array.isArray(result?.browserCleanup))r.failureEvidence.browserCleanup=result.browserCleanup.map(item=>({remaining:Number.isInteger(item.remaining)?item.remaining:null,kept:item.kept===true}));
          // 不把上一步离线检查的证据冒充本次执行回执。
          delete r.evidence;
          if(r.failureEvidence.saveConfirmed) r.evidence={submitted:false,savedAsDraft:true,draftVerified:result.draftVerified===true};
          const messages={receipt_unreadable:'公众号回执无法解析，保存结果未确认；先核对草稿箱，勿重建。',
            unexpected_submission:'公众号回执违反仅草稿约束；停止执行并核对平台，勿重跑。',
            saved_but_incomplete:'已收到显式草稿保存证明，但进程未完整成功；先核对浏览器收尾，勿重复建稿。',
            operation_and_cleanup_failed:'草稿保存未确认，且浏览器收尾失败；先核对草稿箱和专用窗口，勿重跑。',
            save_unconfirmed:'未收到有效的显式草稿保存证明；先核对草稿箱，勿重复建稿。'};
          r.error=(kind==='check'?'公众号离线检查失败；':messages[r.failureEvidence.stage]+' ')+r.failureEvidence.skillCode+'：'+r.failureEvidence.message;
        }
      }
      // 不保存原始stdout/DOM；仅白名单回执及脱敏后的stderr尾部。
      r.finishedAt = new Date().toISOString();
      Object.assign(operation,{finishedAt:r.finishedAt,state:r.state});
      save(r);
    };
    try {
      const args = prepCommand(r.platform, kind, { script: cap.script, jobFile: executionFile });
      const child = spawnChild(process.execPath, args,
        { cwd: root, env: { ...env, HUB_NO_WEB: '1', ...(r.platform==='wechat'?{PUBLISH_SKILL_DATA:'D:/AIInfra/agent-publish'}:{PUBLISH_SKILL_ARTIFACTS:path.join(jobFolder(id),'artifacts')}) }, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout?.on('data', d => { output += d; if (output.length > 2e6) { output = ''; finish(null, new Error('回执过大，结果未确认')); } });
      child.stderr?.on('data', d => {stderr=Buffer.concat([stderr,Buffer.from(d)]);if(stderr.length>65536){stderr=stderr.subarray(-65536);stderrTruncated=true;}});
      child.once('error', error => finish(null, Object.assign(new Error('本地 skill 进程启动失败：'+skillError(error).message),{code:error.code})));
      child.once('close', code => finish(code));
    } catch(error) { finish(null, new Error('本地 skill 进程启动失败：'+skillError(error).message)); }
    return get(id);
  }
  function uploadImage(name, bytes) {
    const ext = path.extname(name).toLowerCase();
    if (!['.png','.jpg','.jpeg','.webp'].includes(ext) || !bytes.length || bytes.length > 32*1024*1024) throw new Error('请选择不超过32MB的 PNG/JPEG/WebP 图片');
    const folder = path.join(home,'data','prep-assets'); fs.mkdirSync(folder,{recursive:true});
    const file = path.join(folder,crypto.randomUUID()+ext);
    fs.writeFileSync(file,bytes);
    try { normalizePrep({platform:'xhs',title:'素材校验',content:'素材校验',images:[file]}); }
    catch (e) { fs.unlinkSync(file); throw e; }
    return { path:file, sha256:crypto.createHash('sha256').update(bytes).digest('hex') };
  }
  return { create, get, list, start, jobFile, canReviseXhsPreparation, reviseXhsPreparation, uploadImage,
    releaseWindow: id => {
      const r=get(id);
      if(r.platform!=='xhs'||r.state!=='awaiting_user')throw new Error('仅已填待手动发布的任务可由本人确认解除占用；未知结果不能解除');
      r.windowReleased=true;r.windowReleasedAt=new Date().toISOString();save(r);return r;
    },
    window: async (id, activate) => {
      const r=get(id);
      if(r.platform!=='xhs' || !['awaiting_user','unknown'].includes(r.state)) throw new Error('仅已有小红书填写回执可核对留窗');
      if(r.windowReleased)throw new Error('此回执已由本人解除占用，不再关联当前窗口');
      const result=await xhsWindow({activate,expectedTitle:r.evidence?.titleFinal || r.title,env});
      r.windowEvidence={...result,checkedAt:new Date().toISOString()}; save(r); return result;
    }, busy: () => !!db.prepare("SELECT 1 FROM publish_preparations WHERE json_extract(record,'$.state')='running'").get(),
    bundle: id => { if (get(id).platform !== 'x') throw new Error('仅 X 提供文图包'); return xDraftBundle(JSON.parse(fs.readFileSync(jobFile(id),'utf8'))); },
    publicCapabilities: () => Object.fromEntries(Object.entries(prepCapabilities(config, env)).map(([p, { script, ...cap }]) => [p, cap])) };
}
