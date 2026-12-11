import fs from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { withL1Browser, pause } from './l1-browser.mjs';
import { l1Account } from './l1-account.mjs';
import { dbPath } from './l1-config.mjs';
import { loginTimeoutMs, waitForVisibleLogin } from './l1-login.mjs';
import { reportL1Progress } from './l1-progress.mjs';
import {dayWindow, inDayWindow} from './l1-collection-window.mjs';
import {beijingDay} from './l1-config.mjs';
import {bindConfiguredX} from './x-accounts.mjs';
import { visibleXIdentity, visibleXLoginNotice, visibleXFollowers, visibleXPosts, visibleXMetricLabel, scrollXProfile, xNumber, parseXLabel, selectXPosts } from './l1-x-dom.mjs';


export async function assertXAccount(page, account, wait = pause) {
  if(!/^[A-Za-z0-9_]{1,15}$/.test(account || ''))throw new Error('X 预期账号未配置');
  for (let i = 0; i < 6; i++) {
    const identity = await page.evaluate(visibleXIdentity);
    if (identity.handle && identity.handle.replace(/^@/, '').toLowerCase() === account.toLowerCase() &&
        new RegExp(`^https://x\\.com/(?:home|${account}(?:/status/\\d+)?)/?$`,'i').test(identity.url)) return;
    if (identity.handle) throw new Error(`停止：可见登录账号 ${identity.handle} 不是 @${account}；本次 X 未写库`);
    if (i < 5) await wait();
  }
  throw new Error(`停止：无法确认可见登录账号为 @${account}；本次 X 未写库`);
}

export async function loginX(config, { waitLogin = false, manualLogin=false, manualSignIn, withBrowser=withL1Browser, bind=bindConfiguredX } = {}) {
 if(config._sharedXRoute){reportL1Progress('checking_login');await withBrowser(config,async page=>{await assertXAccount(page,l1Account(config,'x'));},'x');reportL1Progress('identity_confirmed');console.log('已确认专用 Chrome 账号');return;}
  if(manualLogin){
    const {nativeLoginX}=await import('./x-native-login.mjs');const handle=await nativeLoginX(config);bind(config,handle);reportL1Progress('identity_confirmed');console.log(`X原生登录已核验：@${handle}`);return;
  }
  const account=config._xAccountRoute?config._xAccountRoute.handle:l1Account(config,'x');
  let verifiedHandle,reused=false;
  const verify=identity=>{
    const handle=identity.handle?.replace(/^@/,'');
    if(!/^[A-Za-z0-9_]{1,15}$/.test(handle||'')||identity.url!=='https://x.com/home')return false;
    if(account&&handle.toLowerCase()!==account.toLowerCase())throw Error(`停止：可见登录账号 @${handle} 不是 @${account}；未绑定、未写库`);
    verifiedHandle=handle;return true;
  };
  if (!waitLogin && !process.stdin.isTTY) throw new Error('X 登录需要交互终端');
  const timeoutMs = waitLogin ? loginTimeoutMs() : null;
  if(manualSignIn) await manualSignIn(config,timeoutMs);
  await withBrowser(config, async page => {
  // The signed-in home is the identity entry; a public profile preview proves no login.
    // Enter the official sign-in route only when the visible page requires login.
    reportL1Progress('checking_login');
    await page.goto('https://x.com/home');
    await page.bringToFront?.().catch(() => reportL1Progress('window_unavailable'));
    const current = await page.evaluate(visibleXIdentity);
    if (new URL(current.url).origin !== 'https://x.com') throw new Error('停止：X页面来源不符；未确认登录');
    if (current.handle) {
      if(!verify(current))throw Error('没有核实官方/home上的当前登录账号');
      reused=true;

      return;
    }
    if(manualSignIn) throw new Error('尚未确认 X 登录。请在专用窗口完成 X 验证并进入首页，再核验账号。');
    if (!current.login) throw new Error('当前X页面没有提供可确认的账号或登录入口；未确认登录，请查看专用窗口');
    if (!/^\/i\/(?:flow\/login|jf\/onboarding)(?:\/|$)/.test(new URL(current.url).pathname)) await page.goto('https://x.com/i/flow/login');
    if (waitLogin) {
      reportL1Progress('waiting_login', timeoutMs);
      console.log(`请在专用窗口${account?'登录 @'+account:'自行登录X账户'}；自动轮询当前账号切换器，无需回车，超时 ${timeoutMs} 毫秒。`);
      await waitForVisibleLogin(page, visibleXIdentity, identity => {
        return verify(identity);
      }, timeoutMs,{readNotice:visibleXLoginNotice,onNotice:message=>reportL1Progress('login_notice',{message})});
    } else {
      const terminal = createInterface({ input: process.stdin, output: process.stdout });
      try { await terminal.question(`请在该窗口${account?'登录 @'+account:'自行登录X账户'}。完成后回车校验并关闭专用 Chrome：`); }
      finally { terminal.close(); }
      await page.goto('https://x.com/home');if(!verify(await page.evaluate(visibleXIdentity)))throw Error('未确认登录账号');
    }

  }, 'x');
  bind(config,verifiedHandle);
  console.log(`X 登录校验成功：@${verifiedHandle}；${reused?'已复用本专用窗口的登录状态；':''}本次专用窗口已结束。`);
  reportL1Progress('identity_confirmed');
}

// 账号验证后才读取登记，readOnly 避免读阶段创建库或改变 schema。
export async function registeredXPosts(account) {
  if(!/^[A-Za-z0-9_]{1,15}$/.test(account || ''))throw new Error('X 预期账号未配置');
  if (!fs.existsSync(dbPath)) return [];
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare("SELECT t.url,s.project FROM tasks t LEFT JOIN snapshots s ON s.episode_id=t.episode_id WHERE t.platform='x'").all().flatMap(row => {
      const match = row.url?.match(new RegExp(`^https://x\\.com/${account}/status/(\\d+)$`,'i'));
      if (!match) return [];
      let project = {}; try { project = JSON.parse(row.project || '{}'); } catch { /* 仍可按已登记 URL 读指标 */ }
      return [{ id: match[1], url: `https://x.com/${account}/status/${match[1]}`, text: project.text || project.platforms?.x?.text || '', created_at: project.created_at || project.platforms?.x?.created_at || null }];
    });
  } finally { db.close(); }
}
async function persistX(observation) {
  const store = await import('./l1-store.mjs');
  return store.transaction(() => store.saveObservation(observation));
}

// 依赖注入只用于离线模拟；默认入口始终启动已核验归属的 X 专用 Chrome。
export async function collectX(config, { withBrowser = withL1Browser, wait = pause, readRegistered = registeredXPosts, persist = persistX, now = () => new Date(), history = false, date, until, targets, timeoutMs=600000 } = {}) {
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>600000)throw Error('X采集时限无效');
  const deadline=Date.now()+timeoutMs;
  const timedOut=()=>Error('X采集超过时间上限，已停止本次更新；未写入本次数据，请查看专用页面后重试');
  const bounded=async task=>{
    const remaining=deadline-Date.now();if(remaining<=0)throw timedOut();
    let timer;
    try{return await Promise.race([Promise.resolve().then(task),new Promise((_,reject)=>{timer=setTimeout(()=>reject(timedOut()),remaining);})]);}
    finally{clearTimeout(timer);}
  };
  const originalWait=wait;wait=()=>bounded(originalWait);
  reportL1Progress('collecting',timeoutMs);
  const account=l1Account(config,'x'), PROFILE=`https://x.com/${account}`;
  const window = history || targets ? null : dayWindow(date || beijingDay(now()), until || now());
  if(targets?.some(p=>!/^\d+$/.test(p.id)||p.url?.toLowerCase()!==`${PROFILE}/status/${p.id}`.toLowerCase()))
    throw new Error('同龄采样仅接受已登记的本人 X 作品链接');
  async function readMetrics(page,posts){
    let completed=0;
    for(const post of posts){
      reportL1Progress('reading_posts',{completed,total:posts.length});
      await wait(); await page.goto(post.url); await assertXAccount(page,account,wait);
      let label=null;
      for(let i=0;i<3&&!label;i++){await wait();label=await page.evaluate(visibleXMetricLabel,post.id,account);}
      Object.assign(post,parseXLabel(label),{precision:'chrome/page rendered aria-label; rounded counts possible'});
      reportL1Progress('reading_posts',{completed:++completed,total:posts.length});
    }
  }
  const select = (cards, started) => {
    const selected = selectXPosts(cards, started, account, window);
    if (window) selected.posts = selected.posts.filter(p => inDayWindow(p.created_at, window));
    return selected;
  };
  const observation = await bounded(()=>withBrowser(config, async rawPage => {
    const page={goto:(...args)=>bounded(()=>rawPage.goto(...args)),evaluate:(...args)=>bounded(()=>rawPage.evaluate(...args))};
    await page.goto(PROFILE); await assertXAccount(page, account, wait);
    if(targets){
      const posts=targets.map(post=>({...post}));
      await readMetrics(page,posts);
      await page.goto(PROFILE); await assertXAccount(page,account,wait);
      return {platform:'x',account,captured_at:now().toISOString(),source:'age/visible-posts',posts};
    }
    const started = now(), registered = (await readRegistered(account)).filter(p => !window || inDayWindow(p.created_at, window));
    let followers = null;
    for (let i = 0; i < 6 && followers == null; i++) {
      await wait();
      const numbers = [...new Set((await page.evaluate(visibleXFollowers, account)).map(xNumber).filter(n => n != null))];
      if (numbers.length === 1) followers = numbers[0];
    }
    // 主页虚拟列表逐轮去重；遇到旧置顶不停止；持续看到旧时间线且无新近期帖才停止。
    // 主页偶发整页不出帖（工作流读 X 历史也会遇到）：整页为空时重读一次再判定。
    const cards = new Map(); let complete = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) { await page.goto(PROFILE); await assertXAccount(page, account, wait); }
      let stagnant = 0, oldRounds = 0, atEnd = false; complete = false;
      for (let round = 0; round < 120; round++) {
        reportL1Progress('discovering', {round:round+1});
        await wait(); await assertXAccount(page, account, wait);
        const batch = await page.evaluate(visibleXPosts);
        const before = cards.size;
        for (const card of batch) cards.set(card.id || JSON.stringify(card), card);
        stagnant = cards.size === before ? stagnant + 1 : 0;
        const selected = select(batch, started);
        reportL1Progress('discovering', {round:round+1,completed:select([...cards.values()],started).posts.length});
        const older = window ? batch.some(p => !p.pinned && p.author?.toLowerCase()===account.toLowerCase() && p.permalinkAuthor?.toLowerCase()===account.toLowerCase() && ['original','quote'].includes(p.kind) && Date.parse(p.created_at)<Date.parse(window.start)) : selected.skipped.outsideWindow > 0;
        oldRounds = batch.length && !selected.posts.length && older ? oldRounds + 1 : 0;
        if ((stagnant >= 3 && atEnd) || oldRounds >= 3) { complete = true; break; }
        if(stagnant>=8)throw Error('X作品列表连续8轮没有加载新内容，已停止本次更新；未写入本次数据，请检查专用页面或网络后重试');
        atEnd = await page.evaluate(scrollXProfile);
      }
      if (cards.size) break;
    }
    if (!cards.size || !complete) throw new Error('X 主页为空或达到低频遍历上限；本次 X 未写库');
    if (![...cards.values()].some(p=>/^\d+$/.test(p.id||'') && p.author?.toLowerCase()===account.toLowerCase() && p.permalinkAuthor?.toLowerCase()===account.toLowerCase() && ['original','quote'].includes(p.kind))) throw new Error('X 未读到可核验的本人作品；不把页面结构缺失当作当天0篇');
    const selected = select([...cards.values()], started);
    const posts = new Map(registered.map(p => [p.id, p]));
    for (const post of selected.posts) posts.set(post.id, { ...posts.get(post.id), ...post });
    const collectedPosts = [...posts.values()];
    await readMetrics(page,collectedPosts);
    const metricCoverage = Object.fromEntries(['views','likes'].map(key =>
      [key,collectedPosts.filter(post => Number.isFinite(post[key])).length]));
    if (collectedPosts.length && Object.values(metricCoverage).some(count=>count<collectedPosts.length)) {
      console.warn(`X ${account} 指标覆盖：浏览量 ${metricCoverage.views}/${collectedPosts.length}，点赞数 ${metricCoverage.likes}/${collectedPosts.length}`);
    }
    await wait(); await page.goto(PROFILE); await assertXAccount(page, account, wait);
    console.log(`X ${account}：${window ? window.date+'（北京时间）' : '历史近30天'} ${selected.posts.length} 篇；日期未知跳过 ${selected.skipped.unknownTime}；补读 ${posts.size} 篇；粉丝 ${followers ?? 'NULL'}`);
    return { platform: 'x', account, accountId:config._xAccountRoute?.id, captured_at: now().toISOString(), source: 'chrome/page', followers, posts: collectedPosts, ...(window ? {collection:{...window, metricCoverage, complete:selected.skipped.unknownTime===0,unknownDates:selected.skipped.unknownTime}} : {}) };
  }, 'x', {sharedWindow:true}));
  // 浏览器阶段与最终账号校验全部成功、关闭本次 Chrome 后才打开可写数据库。
  reportL1Progress('saving');
  return persist(observation);
}
