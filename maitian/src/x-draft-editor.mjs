import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { visibleXIdentity } from './l1-x-dom.mjs';
import {home} from './l1-config.mjs';
import {matchesSharedXRoute} from './x-shared-routes.mjs';
import {confirmXPublication,xSubmissionSignal,xPublishedCards,expandXPost,revealXPostMedia} from './x-publication-proof.mjs';
import {visiblePostTokens} from './x-publication-text.mjs';
import {renderedXEditorText,renderedXText,xPageExpression} from './x-rendered-text.mjs';
import {closeOwnedXTarget,watchXBeforeUnload} from './x-owned-target.mjs';
import {xDraftList,xDraftsUrl} from './x-draft-list.mjs';
import {ownXPage,disownXPage} from './x-page-owners.mjs';

const port = 9336;
const xHome = 'https://x.com/home';
const compose = 'https://x.com/compose/post';
// 新版前端的编辑框是 textarea，旧版是 contentEditable 的 div，两者都认。
export const editorSelector = '[data-testid="tweetTextarea_0"], textarea[aria-multiline="true"]';
const humanDelay = () => delay(1000 + Math.floor(Math.random() * 4000));
export const fileSelector = 'input[type="file"][data-testid="fileInput"], input[type="file"][accept*="image/"]';

export function isDedicatedXProfile(value, browserPort=9336) {
  if(matchesSharedXRoute(value,browserPort))return true;
  if(typeof value==='string'&&Number.isInteger(browserPort)&&browserPort>=9410&&browserPort<9500){
    const id=path.basename(value).match(/^chrome-profile-l1-(x-[a-f0-9]{24})$/)?.[1];
    return !!id&&path.resolve(value)===path.resolve(home,'chrome-profile-l1-'+id);
  }
  if(browserPort!==9336)return false;
  return typeof value === 'string' && path.isAbsolute(value) && !/^(?:\\\\|\/\/)/.test(value) &&
    /[\\/]agent-publish[\\/]x[\\/]chrome-profile$/i.test(path.normalize(value));
}

export async function queryDedicatedXBrowserOwner(expectedProfile,browserPort=9336) {
  if(!isDedicatedXProfile(expectedProfile,browserPort))throw Error('X专用浏览器路由未登记');
  if (process.platform !== 'win32') throw new Error('X 文图填写需要 Windows 专用 Chrome');
  const powershell = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  const getOwner = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'try {',
    'Import-Module NetTCPIP -ErrorAction Stop',
    '$s = @(Get-NetTCPConnection -State Listen -LocalPort '+browserPort+')',
    "if ($s.Count -ne 1 -or $s[0].LocalAddress -ne '127.0.0.1') { throw 'listener' }",
    "$p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $s[0].OwningProcess)",
    `$m = [regex]::Matches($p.CommandLine, '--user-data-dir=(?:"([^"]+)"|([^ ]+))')`,
    "if ($p.Name -ne 'chrome.exe' -or $m.Count -ne 1) { throw 'profile' }",
    '[pscustomobject]@{pid=$p.ProcessId;profile=($m[0].Groups[1].Value+$m[0].Groups[2].Value)} | ConvertTo-Json -Compress',
    '} catch {',
    '[pscustomobject]@{message=$_.Exception.Message;id=$_.FullyQualifiedErrorId;category=[string]$_.CategoryInfo.Category} | ConvertTo-Json -Compress',
    'exit 1',
    '}',
  ].join('\n');
  let owner;
  try {
    const { execFile } = await import('node:child_process');
    const { stdout } = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', getOwner], { windowsHide: true, timeout: 8000 });
    owner = JSON.parse(stdout);
  } catch (error) {
    let detail = error.code ?? error.name;
    try {
      const { message, id, category } = JSON.parse(error.stdout);
      if ([message, id, category].every(value => typeof value === 'string')) {
        const safe = message.split(/\r?\n/, 1)[0]
          .replace(/(?:command\s*line|cookie|authorization|password|passwd|secret|token|api[-_ ]?key|口令|密码|命令行|chrome\.exe|\s--).*$/i, '[已脱敏]');
        const codes = [category, id].filter(value => /^[\w,. -]+$/.test(value));
        detail = [safe, ...codes].filter(Boolean).join(' / ');
        // 端口没人监听时 PowerShell 报的是一长串类名，直接说人话。
        if (/^CmdletizationQuery_NotFound\b/.test(id ?? '')) detail = `端口 ${browserPort} 没有监听，专用 Chrome 没在运行`;
      }
    } catch { /* Child diagnostics may be unavailable if PowerShell could not start. */ }
    throw new Error(`X 专用 Chrome ${browserPort} 的进程归属检查未通过（${detail}）`);
  }
  if (!Number.isInteger(owner?.pid) || !isDedicatedXProfile(owner.profile,browserPort) ||
    path.resolve(owner.profile).toLowerCase() !== path.resolve(expectedProfile).toLowerCase()) {
    throw new Error('X 专用 Chrome profile 与配置不匹配');
  }
  return owner;
}

async function portIdle(port) {
  const { Socket } = await import('node:net');
  return new Promise(resolve => {
    const socket = new Socket();
    const done = value => { socket.destroy(); resolve(value); };
    socket.setTimeout(1500);
    socket.once('error', () => done(true));
    socket.once('timeout', () => done(false));
    socket.connect(port, '127.0.0.1', () => done(false));
  });
}

// 先查归属；查不到时把常驻的专用 Chrome 拉起来（或等别的任务拉起来）再查，查到了才返回。
export async function resolveDedicatedXBrowserOwner(expectedProfile,browserPort=9336,{query=queryDedicatedXBrowserOwner,idle=portIdle,launch,wait=delay}={}) {
  let last;
  try { return await query(expectedProfile,browserPort); }
  catch (error) { last = error; }
  // 没登记的路由不是「还没起来」，不必等。
  if (!isDedicatedXProfile(expectedProfile,browserPort)) throw last;
  // 电脑重启、专用窗口被关，或别的任务正在拉起（整点几个任务同时开工时最常见）：
  // 端口没人监听就拉起，有人监听就等。第一次的「没查到」往往只是别人刚拉起，不能当结论。
  if (await idle(browserPort)) {
    const route = matchesSharedXRoute(expectedProfile,browserPort);
    if (!route) throw last;
    launch||=(await import('./x-shared-browser.mjs')).launchResidentXBrowser;
    await launch(route,'about:blank');
  }
  for (let round=0;round<20;round++) {
    try { return await query(expectedProfile,browserPort); }
    catch (error) { last=error; if (round<19) await wait(500); }
  }
  throw last;
}

export async function connectDedicatedBrowser(expectedProfile,browserPort=9336) {
  const owner = await resolveDedicatedXBrowserOwner(expectedProfile,browserPort);
  const response = await fetch(`http://127.0.0.1:${browserPort}/json/version`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('X 专用 Chrome 调试入口不可用');
  const version = await response.json();
  if (!new RegExp(`^ws://127\\.0\\.0\\.1:${browserPort}/devtools/browser/[A-Za-z0-9-]+$`).test(version.webSocketDebuggerUrl)) {
    throw new Error('X 专用 Chrome 调试地址未核实');
  }
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  const pending = new Map();
  const dialogs=watchXBeforeUnload();
  let sequence = 0;
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('X 专用 Chrome 连接超时')), 5000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('X 专用 Chrome 连接失败')); }, { once: true });
    });
  } catch (error) {
    ws.close();
    throw error;
  }
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    dialogs.observe(message);
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    clearTimeout(item.timer);
    if (message.error) item.reject(new Error(`X 专用 Chrome 拒绝 ${item.method}`));
    else item.resolve(message.result);
  });
  ws.addEventListener('close', () => {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error('X 专用 Chrome 连接已关闭'));
    }
    pending.clear();
  });
  const browser={
    pid: owner.pid,
    close: () => ws.close(),
    acceptBeforeUnload: sessionId=>dialogs.accept(browser.send,sessionId),
    send(method, params = {}, sessionId) {
      return new Promise((resolve, reject) => {
        if (ws.readyState !== WebSocket.OPEN) return reject(new Error('X 专用 Chrome 连接不可用'));
        const id = ++sequence;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`X 专用 Chrome 响应超时（${method}）`));
        }, 12000);
        pending.set(id, { timer, resolve, reject, method });
        try {
          ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
        } catch {
          clearTimeout(timer);
          pending.delete(id);
          reject(new Error('X 专用 Chrome 发送命令失败'));
        }
      });
    },
  };
  return browser;
}

// 序列化到新建编辑页，用可见控件定位正文和附件。
export function editorView(editorSelector, fileSelector, action, expectedText, expectedImages) {
  const draftId = action === 'reopened' && location.origin === 'https://x.com' && location.pathname === '/compose/post' &&
    !location.hash && /^\?draft_tweet_id=([A-Za-z0-9_-]{1,128})$/.exec(location.search)?.[1];
  const reopened = Boolean(draftId);
  if (location.href !== 'https://x.com/compose/post' && !reopened) return null;
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  const editors = [...document.querySelectorAll(editorSelector)].filter(el => (el.isContentEditable || el.tagName === 'TEXTAREA') && visible(el));
  // The home inline editor can also be rendered behind the compose dialog.
  const dialogEditors = editors.map(editor => ({ editor, composer: editor.closest('[role="dialog"]') }))
    .filter(({ composer }) => composer && visible(composer));
  if (dialogEditors.length !== 1) return null;
  const { editor, composer } = dialogEditors[0];
  if (editors.some(other => other !== editor && (other.value ?? other.innerText).trim())) return null;
  const inputs = composer?.querySelectorAll(fileSelector);
  if (inputs?.length !== 1) return null;
  const modern = editor.tagName === 'TEXTAREA';
  const removers = [...composer.querySelectorAll(modern ? 'button[aria-label]' : '[data-testid="removeMedia"], [data-testid="attachments"] [aria-label]')]
    .filter(el=>visible(el)&&(el.getAttribute('data-testid')==='removeMedia'||/^(?:Remove |移除(?:\s|媒体$))/i.test(el.getAttribute('aria-label')||'')));
  const images = modern
    ? [...new Set(removers.flatMap(button => [...(button.closest('.isolate.overflow-hidden')?.querySelectorAll('img') ?? [])]))].filter(visible)
    : [...composer.querySelectorAll('[data-testid="attachments"] img')].filter(visible);
  // 新版前端的进度条其实是字数计数器，只能看 aria-busy。
  const busy = modern
    ? [...composer.querySelectorAll('[aria-busy="true"]')].some(visible)
    : [...composer.querySelectorAll('[role="progressbar"], [aria-busy="true"]')].some(el => {
    if (!visible(el)) return false;
    // X renders determinate counters in the composer footer before any upload starts.
    const footer = el.parentElement?.querySelector('[data-testid="tweetButton"]');
    const toolbarCounter = el.closest('[role="toolbar"], [data-testid="toolBar"]') &&
      el.getAttribute('aria-valuemin') === '0' && el.querySelectorAll('circle').length === 3;
    const textCounter = (footer || toolbarCounter) && el.getAttribute('role') === 'progressbar' &&
      el.getAttribute('aria-valuemax') === '100' && /^\d+(?:\.\d+)?$/.test(el.getAttribute('aria-valuenow') || '') &&
      !el.closest('[data-testid="attachments"]');
    const idleNavigationBar=!el.closest('[data-testid="attachments"]')&&el.getAttribute('aria-valuemax')==='100'&&el.getAttribute('aria-valuenow')==='0'&&
      el.querySelector('[data-testid="progressBar-bar"]')?.getBoundingClientRect().width===0;
    return el.getAttribute('aria-busy') === 'true' || !textCounter&&!idleNavigationBar;
  });
  const errors = [...composer.querySelectorAll('[role="alert"], button[aria-label^="重试 "], button[aria-label^="Retry "]')].some(visible);
  const actual = (modern ? editor.value : renderedXEditorText(editor)).replace(/\r\n?/g, '\n');
  const empty = !actual.trim() && !removers.length && !images.length && !inputs[0].files.length && !busy && !errors;
  if (action === 'focus') {
    if (!empty) return false;
    editor.focus();
    return document.activeElement === editor;
  }
  if (action === 'input') return actual === expectedText && !busy && !errors && !removers.length &&
    !images.length && !inputs[0].files.length ? inputs[0] : null;
  const r = composer.getBoundingClientRect();
  const ready = actual === expectedText && removers.length === expectedImages && images.length === expectedImages &&
    images.every(image => image.complete && image.naturalWidth > 0) && !busy && !errors;
  return { empty, ready, modern, textMatches:actual===expectedText, removeCount:removers.length, busy,errors,imageCount: images.length,
    ...(reopened ? { draftId, draftUrl:location.href } : {}), clip: {
    x: Math.max(0, r.x) + scrollX, y: Math.max(0, r.y) + scrollY,
    width: Math.min(innerWidth, r.right) - Math.max(0, r.x),
    height: Math.min(innerHeight, r.bottom) - Math.max(0, r.y), scale: 1,
  } };
}

export function clickXPublish(editorSelector, click = true) {
  if (location.href !== 'https://x.com/compose/post') return false;
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  const editors = [...document.querySelectorAll(editorSelector)].filter(editor => visible(editor) && editor.closest('[role="dialog"]'));
  if (editors.length !== 1) return false;
  const composer = editors[0].closest('[role="dialog"]');
  const buttons = [...composer.querySelectorAll('button, [role="button"]')].filter(button =>
    visible(button) && (button.matches('[data-testid="tweetButton"], [data-testid="tweetButtonInline"]') ||
      /^(发帖|Post)$/i.test(button.innerText.trim())));
  if (buttons.length !== 1 || buttons[0].disabled || buttons[0].getAttribute('aria-disabled') === 'true') return false;
  if (click) buttons[0].click();
  return true;
}

export function openXDraftSavePrompt(editorSelector, imageCount) {
  if (location.href !== 'https://x.com/compose/post') return false;
  const visible = el => el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible';
  const editors = [...document.querySelectorAll(editorSelector)].filter(editor => visible(editor) && editor.closest('[role="dialog"]'));
  if (editors.length !== 1) return false;
  const [editor] = editors;
  const composer = editor.closest('[role="dialog"]');
  const fromDrafts = editor.tagName === 'TEXTAREA' && imageCount > 0;
  const buttons = [...composer.querySelectorAll('button, [role="button"]')].filter(button => {
    if (!visible(button) || button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
    if (fromDrafts) return /^(草稿|Drafts)$/i.test((button.getAttribute('aria-label') || button.innerText).trim());
    // Long posts can also show a tooltip with its own Close button.
    return !button.closest('[data-testid="tooltip-content"]') &&
      button.matches('[data-testid="app-bar-close"], button[aria-label="关闭"], button[aria-label="Close"]');
  });
  if (buttons.length !== 1) return false;
  buttons[0].click();
  return fromDrafts ? 'drafts-button' : 'close-button';
}

function existingXEditor(url) {
  try {
    const u = new URL(url);
    return /(^|\.)(x|twitter)\.com$/i.test(u.hostname) && /^\/compose\/post\/?$/.test(u.pathname);
  } catch { return false; }
}

// 残留编辑页里有没有人写过的字。读不到就当有内容，宁可不关；读的结果记进证据，下次能看出是哪一步。
async function readEditorState(send, targetId, delay) {
  const out = { targetId, sessionId: null, occupied: null, error: null };
  try {
    const attached = await send('Target.attachToTarget', { targetId, flatten: true });
    out.sessionId = attached?.sessionId ?? null;
    if (!out.sessionId) { out.error = '没有取得调试会话'; return out; }
    await send('Runtime.enable', {}, out.sessionId).catch(() => {});
    for (let i = 0; i < 6; i++) {
      const result = await send('Runtime.evaluate', {
        expression: xPageExpression((selector) => {
          if (location.href !== 'https://x.com/compose/post') return null;
          const editors = [...document.querySelectorAll(selector)].filter(el => el.closest('[role="dialog"]') && el.getClientRects().length);
          if (editors.length !== 1) return null;
          const [editor] = editors;
          if (editor.closest('[role="dialog"]').querySelector('[data-testid="removeMedia"],button[aria-label^="移除 "],button[aria-label^="Remove "]')) return null;
          return Boolean((editor.value ?? editor.innerText).trim());
        }, [editorSelector]),
        returnByValue: true,
      }, out.sessionId);
      if (typeof result?.result?.value === 'boolean') { out.occupied = result.result.value; return out; }
      out.error = result?.exceptionDetails?.text ?? '未确认编辑框状态';
      if (delay) await delay(300);
    }
    return out;
  } catch (error) { out.error = error.message; return out; }
  finally { if (out.sessionId) await send('Target.detachFromTarget', { sessionId: out.sessionId }).catch(() => {}); }
}


// Read the saved draft in a separate window. A stale or unresponsive composer
// after Save must not be navigated, cleared or submitted a second time.
export async function verifySavedXDraft(browser,{account,text,imageCount=0,folder,retainedOnly=false,onCleanup=()=>{}}){
  const {targetId}=await browser.send('Target.createTarget',{url:'about:blank',background:false});
  if(!targetId)throw Error('没有取得草稿核验窗口');
  let receipt,sessionId;
  try{
    ({sessionId}=await browser.send('Target.attachToTarget',{targetId,flatten:true}));
    if(!sessionId)throw Error('没有取得草稿核验会话');
    const send=(method,params={})=>browser.send(method,params,sessionId);
    const read=async(fn,args=[])=>{
      const result=await send('Runtime.evaluate',{expression:xPageExpression(fn,args),returnByValue:true});
      if(result.exceptionDetails)throw Error('草稿核验页面读取失败');
      return result.result.value;
    };
    const goto=async url=>{
      const result=await send('Page.navigate',{url});
      if(result.errorText)throw Error('草稿核验页面导航失败');
      await delay(1000);
    };
    const waitFor=async(check,error)=>{
      for(let i=0;i<50;i++){
        const result=await check();
        if(result)return result;
        await delay(400);
      }
      throw Error(error);
    };
    const identity=async url=>{
      const value=await read(visibleXIdentity);
      if(value.login||value.handle&&value.handle.replace(/^@/,'').toLowerCase()!==account.toLowerCase())throw Error('草稿核验账号不符或未登录');
      return !!value.handle&&(!url||value.url===url);
    };
    const click=async({x,y})=>{
      await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
      await send('Input.dispatchMouseEvent',{type:'mouseReleased',x,y,button:'left',buttons:0,clickCount:1});
    };
    await send('Page.enable');
    await goto('https://x.com/home');
    await waitFor(()=>identity('https://x.com/home'),'未确认草稿核验窗口的当前账号');
    await send('Page.bringToFront');
    await goto(xDraftsUrl);
    const draft=await waitFor(async()=>{
      if(!await identity(xDraftsUrl))return null;
      const matched=await read(xDraftList,[text,!retainedOnly]);
      if(matched?.matches>1)throw Error('X 草稿箱有多条相同预览，无法唯一定位本篇');
      return (retainedOnly?matched?.matches===1:matched?.point)&&matched;
    },'草稿列表未读到唯一匹配的全文或长文预览');
    if(retainedOnly){receipt={account,retained:true,checkedAt:new Date().toISOString()};return receipt;}
    await click(draft.point);
    let proof;
    try{
      proof=await waitFor(async()=>{
        if(!await identity())return null;
        const view=await read(editorView,[editorSelector,fileSelector,'reopened',text,imageCount]);
        return view?.ready?{textMatches:view.textMatches,imageCount:view.imageCount,
          ...(view.draftId?{draftId:view.draftId,draftUrl:view.draftUrl}:{})}:null;
      },'重开草稿后未核实完整正文和附件');
    }catch(error){
      const state=await read((text,selector)=>({path:location.pathname,query:[...new URLSearchParams(location.search).keys()],
        inputs:document.querySelectorAll('[role="dialog"] '+selector.split(', ').join(', [role="dialog"] ')).length,
        dialogs:document.querySelectorAll('[role="dialog"]').length,alerts:document.querySelectorAll('[role="dialog"] [role="alert"]').length,
        editors:[...document.querySelectorAll('[role="dialog"] textarea')].map(el=>({length:el.value.length,textMatches:el.value===text,label:el.getAttribute('aria-label')}))}),[text,fileSelector]);
      throw Error(error.message+'（'+JSON.stringify(state)+'）',{cause:error});
    }
    receipt={...proof,account,previewLength:draft.previewLength,checkedAt:new Date().toISOString()};
    if(folder){
      const shot=await send('Page.captureScreenshot',{format:'png'});
      receipt.screenshot=path.join(folder,'x-draft-after.png');
      fs.writeFileSync(receipt.screenshot,Buffer.from(shot.data,'base64'));
    }
    return receipt;
  }finally{
    try{
      await closeOwnedXTarget(browser,targetId,{sessionId});
      if(receipt)receipt.readerClosed=true;
      onCleanup({readerClosed:true});
    }catch(error){
      if(receipt)Object.assign(receipt,{readerClosed:false,readerCleanupError:error.message});
      onCleanup({readerClosed:false,readerCleanupError:error.message});
    }
  }
}

// 只管理本次新建的目标。留窗或未确认时保留可能有内容的编辑页。
export async function fillXEditor({ account, profile, port:browserPort=9336, job, folder }, connect = connectDedicatedBrowser, { saveDraft = false, publish = false, waitHuman=humanDelay,publicationWait=ms=>delay(ms),publicationNow=()=>Date.now(),publicationRounds=40 } = {}) {
  if (!/^[A-Za-z0-9_]{1,15}$/.test(account) || !isDedicatedXProfile(profile,browserPort) || (connect===connectDedicatedBrowser && !matchesSharedXRoute(profile,browserPort)) || job.submit !== false ||
      !job.content.trim() || job.content.length > 25000 || job.images.length > 4) {
    throw new Error('X 文图草稿配置或素材未通过校验');
  }
  const evidence = { at: new Date().toISOString(), stage: 'verify-browser', submitted: false };
  const record = () => fs.writeFileSync(path.join(folder, 'x-editor.json'), JSON.stringify(evidence, null, 2));
  record();
  let browser,editorTarget,editorSession,receipt,failure;
  let handedOff=false;
  try {
    browser = await connect(profile,browserPort);
    const send = (...args) => browser.send(...args);
    const processes = await send('SystemInfo.getProcessInfo');
    if (!processes.processInfo.some(p => p.type === 'browser' && p.id === browser.pid)) {
      throw new Error('X 专用 Chrome PID 已变化');
    }
    evidence.pid = browser.pid;
    const tabs = async () => (await send('Target.getTargets')).targetInfos.filter(target => target.type === 'page');
    const oldTabs = await tabs();
    evidence.existingTabs = oldTabs.length;
    const occupied = oldTabs.filter(target => existingXEditor(target.url));
    if (occupied.length) {
      const checks = [];
      for (const target of occupied) checks.push(await readEditorState(send, target.targetId, ms=>new Promise(r=>setTimeout(r,ms))));
      const kept = checks.filter(check => check.occupied !== false).map(check => check.targetId);
      evidence.editorChecks = checks;
      if (kept.length) {
        evidence.code='X_EDITOR_OCCUPIED';
        evidence.mayHaveSent=false;
        evidence.occupiedTargets=kept;
        throw Object.assign(Error('专用 Chrome 已有 X 编辑页，本次未填写、未发送；请先核对该页'),{code:evidence.code});
      }
      record();
    }
    const text = job.content.replace(/\r\n?/g, '\n');
    const mediaAction = job.images.length > 0 && (saveDraft || publish);
    evidence.stage = 'open-new-editor';
    record();
    const { targetId } = await send('Target.createTarget', { url: mediaAction ? xHome : compose, background: false,newWindow:true });
    if (!targetId || oldTabs.some(target => target.targetId === targetId)) throw new Error('没有确认新建独立 X 标签');
    editorTarget=targetId;
    ownXPage(targetId);
    evidence.targetId=targetId;record();
    ({sessionId:editorSession}=await send('Target.attachToTarget',{targetId,flatten:true}));
    if (!editorSession) throw new Error('没有确认独立 X 标签调试会话');
    const command = (method, params) => send(method, params, editorSession);
    if(browser.acceptBeforeUnload)await command('Page.enable');
    const evaluate = async (fn, args = [], byValue = true, userGesture = false) => {
      const result = await command('Runtime.evaluate', {
        expression: xPageExpression(fn,args), returnByValue: byValue, userGesture,
      });
      if (result.exceptionDetails) throw new Error('X 编辑器可见控件检查失败');
      return byValue ? result.result.value : result.result.objectId;
    };
    const view = (action, byValue) => evaluate(editorView, [editorSelector, fileSelector, action, text, job.images.length], byValue);
    const waitFor = async (check, message, rounds = 40, interval = 250) => {
      for (let i = 0; i < rounds; i++) {
        const value = await check();
        if (value) return value;
        await delay(interval);
      }
      throw new Error(message);
    };
    const identity = async (url = compose) => {
      const result = await evaluate(visibleXIdentity);
      if (result.url !== url || result.login) return false;
      if (!result.handle) return false;
      if (result.handle.replace(/^@/, '').toLowerCase() !== account.toLowerCase()) throw new Error('X 可见账号与预期不符');
      return true;
    };
    if (mediaAction) {
      await command('Page.bringToFront');
      await waitFor(() => identity(xHome), '未核实 X 首页登录账号');
      const navigation = await command('Page.navigate',{url:compose});
      if (navigation.errorText) throw Error('X 发帖编辑器导航失败');
    }
    const before = await waitFor(async () => (await identity()) && await view(), '未核实 X 登录身份或唯一编辑框');
    if (!before.empty) throw new Error('新 X 编辑框已有内容或附件，请本人核对，停止填写');
    const shot = async (name, clip) => {
      if (!(clip.width > 0 && clip.height > 0)) throw new Error('X 编辑器不在可见区域');
      const result = await command('Page.captureScreenshot', { format: 'png', clip, fromSurface: true });
      const file = path.join(folder, name + '.png');
      fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
      return file;
    };
    evidence.before = await shot('x-editor-before', before.clip);
    evidence.stage = 'fill-text';
    record();
    if (!await identity() || !await view('focus')) {
      throw new Error('X 账号或空白编辑框已变化');
    }
    await waitHuman();
    await command('Input.insertText', { text });
    if (job.images.length) {
      const input = await waitFor(() => view('input', false), '未读回完整 X 正文或没有确认空附件区');
      if (!await identity()) throw new Error('设置附件前 X 身份已变化');
      evidence.stage = 'attach-images';
      record();
      await waitHuman();
      await command('DOM.setFileInputFiles', { objectId: input, files: job.images });
    }
    const after = await waitFor(async () => {
      const state = await view();
      evidence.readback=state?{textMatches:state.textMatches,imageCount:state.imageCount,removeCount:state.removeCount,busy:state.busy,errors:state.errors}:null;record();
      return state?.ready && state;
    }, '未读回完整 X 正文及已载入的全部图片，请本人核对新标签');
    if (!await identity()) throw new Error('读回时 X 身份已变化');
    evidence.after = await shot('x-editor-after', after.clip);
    evidence.stage = 'editor-filled';
    evidence.imageCount = after.imageCount;
    evidence.existingTabsPreserved = true;
    record();
    if (publish) {
      await waitHuman();
      // Local media previews can finish before X enables its publish control.
      await waitFor(async () => (await identity()) && (await view())?.ready &&
        await evaluate(clickXPublish,[editorSelector,false]),
      'X 未启用发帖按钮，原稿未提交', mediaAction ? 60 : 20, 500);
      const beforeIds=(await evaluate(xPublishedCards)).map(c=>c.id);
      evidence.stage = 'submitting';
      evidence.submissionIntentAt=new Date().toISOString();
      evidence.mayHaveSent=true;
      evidence.submitted=null;
      record();
      const clicked = await evaluate(clickXPublish,[editorSelector,true]);
      if (!clicked) {Object.assign(evidence,{mayHaveSent:false,submitted:false});record();throw new Error('未找到可用的 X 发布按钮，本次未提交');}
      evidence.stage='verifying';record();
      try{
        const proof=await confirmXPublication({
          wait:publicationWait,now:publicationNow,rounds:publicationRounds,
          expected:{account,text,imageCount:after.imageCount,submissionIntentAt:evidence.submissionIntentAt,beforeIds},
          sourceSignal:()=>evaluate(xSubmissionSignal),
          onEvidence:feedback=>{Object.assign(evidence,feedback);record();},
          async openReader(){
            // 核验页必须是当前可见的页面：X 只在看得见的页面里才加载图片，后台标签或被挡住的窗口里一张图都没有，图文帖会被判成 unknown。
            const {targetId:readerTarget}=await send('Target.createTarget',{url:'about:blank',background:false});
            if(!readerTarget||oldTabs.some(t=>t.targetId===readerTarget)||readerTarget===targetId)throw Error('没有取得独立核验标签');
            let readerSession;
            const closeReader=async()=>{
              try{await closeOwnedXTarget(browser,readerTarget,{sessionId:readerSession});evidence.readerClosed=true;}
              catch(error){Object.assign(evidence,{readerClosed:false,readerCleanupError:error.message});throw error;}
            };
            try{
              ({sessionId:readerSession}=await send('Target.attachToTarget',{targetId:readerTarget,flatten:true}));
              if(!readerSession)throw Error('没有取得独立核验会话');
              const readerCommand=(method,params={})=>send(method,params,readerSession);
              await readerCommand('Page.enable');await readerCommand('Runtime.enable');
              const read=async(fn,...args)=>{const r=await readerCommand('Runtime.evaluate',{expression:xPageExpression(fn,args),returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error('公开帖子读取失败');return r.result.value;};
              return {
                async goto(url){const r=await readerCommand('Page.navigate',{url});if(r.errorText)throw Error('公开帖子导航失败');await readerCommand('Page.bringToFront');await publicationWait(1000);},
                async refresh(){await readerCommand('Page.reload',{ignoreCache:true});await publicationWait(1000);},
                identity:()=>read(visibleXIdentity),cards:()=>read(xPublishedCards),tokens:url=>read(visiblePostTokens,url),
                expand:url=>read(expandXPost,url),
                revealMedia:url=>read(revealXPostMedia,url),
                async screenshot(){const r=await readerCommand('Page.captureScreenshot',{format:'png'});evidence.publicScreenshot=path.join(folder,'x-publication-verified.png');fs.writeFileSync(evidence.publicScreenshot,Buffer.from(r.data,'base64'));},
                close:closeReader
              };
            }catch(e){await closeReader().catch(()=>{});throw e;}
          }
        });
        receipt={...proof,editorFilled:true,screenshot:evidence.publicScreenshot||evidence.after};
        return receipt;
      }catch(e){e.publicationEvidence={submitted:evidence.submitted,mayHaveSent:evidence.mayHaveSent,submissionIntentAt:evidence.submissionIntentAt,platformFeedback:evidence.platformFeedback,candidateUrls:evidence.candidateUrls,publicVerified:false,verificationCheck:evidence.verificationCheck};throw e;}
    }
    if (saveDraft) {
      evidence.stage = 'save-draft';
      record();
      if (mediaAction && after.modern) {
        // A decoded image preview can precede the draft save option.
        await delay(5000);
        if (!await identity() || !(await view())?.ready) throw Error('保存前 X 账号、正文或图片未核实');
      }
      const entry = await evaluate(openXDraftSavePrompt,[editorSelector,after.imageCount],true,true);
      if (!entry) {
        evidence.draftSaved = false;
        record();
        throw new Error('没有找到当前 X 编辑器的草稿保存入口');
      }
      evidence.draftEntry=entry;
      record();
      const confirmDraft = click => evaluate(click => {
        const buttons = [...document.querySelectorAll('[role="dialog"] button, [role="dialog"] [role="button"], [role="alertdialog"] button, [role="alertdialog"] [role="button"]')]
          .filter(el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible' &&
            !el.disabled && el.getAttribute('aria-disabled') !== 'true' &&
            /^(?:save(?: draft)?|保存(?:为?草稿)?)$/i.test(el.innerText.trim()));
        if (!click && buttons.length === 0 && [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(dialog =>
          dialog.getClientRects().length && /^(?:丢弃帖子[?？]|Discard post[?？])/i.test(dialog.innerText.trim()) &&
          [...dialog.querySelectorAll('button')].some(button => /^(放弃|Discard)$/i.test(button.innerText.trim())))) return 'discard-only';
        if (buttons.length !== 1) return false;
        if (click) buttons[0].click();
        return true;
      },[click],true,click);
      const confirmation = await waitFor(() => confirmDraft(false), '等待 X 保存草稿确认超时').catch(async error => {
        const result=await command('Page.captureScreenshot',{format:'png'});
        evidence.saveDialogScreenshot=path.join(folder,'x-draft-confirmation.png');
        fs.writeFileSync(evidence.saveDialogScreenshot,Buffer.from(result.data,'base64'));
        throw error;
      });
      if (confirmation === 'discard-only') throw Object.assign(Error('当前 X 编辑器只提供「放弃」，没有保存草稿选项'), { code:'X_DRAFT_SAVE_UNAVAILABLE' });
      evidence.draftSaveIntentAt=new Date().toISOString();
      record();
      let saved;
      try{saved=await confirmDraft(true);}catch(error){evidence.draftSaveClickError=error.message;}
      if (saved===false) {
        evidence.draftSaved = false;
        record();
        throw new Error('没有出现 X 保存草稿确认，结果未确认；请到草稿箱核对');
      }
      evidence.stage='verify-saved-draft';
      evidence.draftSaveClickConfirmed=saved===true;
      record();
      await waitFor(async()=>!await view(),'点击保存后 X 编辑器尚未关闭，草稿结果待核验');
      const proof=await verifySavedXDraft(browser,{account,text,imageCount:after.imageCount,folder,onCleanup:result=>Object.assign(evidence,result)});
      evidence.stage = 'draft-saved';
      evidence.draftSaved=true;
      evidence.draftCheckedBy='reopened-draft';
      evidence.draftProof=proof;
      record();
      receipt={ submitted: false, editorFilled: true, draftSaved: true, imageCount: after.imageCount, screenshot: proof.screenshot,
        ...(proof.draftId?{draftId:proof.draftId,draftUrl:proof.draftUrl}:{}) };
      return receipt;
    }
    handedOff=true;
    return { submitted: false, editorFilled: true, imageCount: after.imageCount, screenshot: evidence.after };
  } catch(error){
    if(publish&&!error.publicationEvidence){
      error.publicationEvidence=evidence.submissionIntentAt
        ?{submitted:evidence.submitted,mayHaveSent:evidence.mayHaveSent,submissionIntentAt:evidence.submissionIntentAt,publicVerified:false}
        :{submitted:false,mayHaveSent:false,publicVerified:false,editorCreated:!!editorTarget};
    }
    failure=error;evidence.error=error.message;throw error;
  } finally {
    try{
      if(editorTarget&&!handedOff){
        try{
          await closeOwnedXTarget(browser,editorTarget,{sessionId:editorSession});
          disownXPage(editorTarget);
          evidence.editorClosed=true;
        }catch(error){
          evidence.editorClosed=false;
          evidence.editorCleanupError=error.message;
        }
      } else if(editorTarget) disownXPage(editorTarget);
      const cleanup=Object.fromEntries(['editorClosed','editorCleanupError','readerClosed','readerCleanupError']
        .filter(key=>key in evidence).map(key=>[key,evidence[key]]));
      if(receipt)Object.assign(receipt,cleanup);
      if(failure&&Object.keys(cleanup).length)failure.xCleanup=cleanup;
      evidence.finishedAt=new Date().toISOString();
      record();
    }finally{browser?.close();}
  }
}
