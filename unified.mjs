import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { unifiedConfigFile } from './src/unified-config.mjs';
import { embedScheduler } from './src/unified-scheduler.mjs';
import { localRequestAllowed } from './maitian/src/web-auth.mjs';
import { hasXPageMarks } from './maitian/src/x-page-owners.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const loopback = '127.0.0.1';
function reply(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
}
async function listen(server, port) {
  server.listen(port, loopback);
  await once(server, 'listening');
  return `http://${loopback}:${server.address().port}`;
}
function close(server) {
  return server?.listening ? new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }) : Promise.resolve();
}

// 一轮跑完，把上一批被结束的任务留在 X 专用浏览器里的页面关掉；正在跑的页面按进程还活着，不动。
let xSweepRunning = false;
async function sweepXPages() {
  if (xSweepRunning) return;
  xSweepRunning = true;
  try {
    const [{ registeredXRoutes }, { connectDedicatedBrowser }, { closeDeadXPages }] = await Promise.all([
      import('./maitian/src/x-shared-routes.mjs'), import('./maitian/src/x-draft-editor.mjs'), import('./maitian/src/x-page-owners.mjs')]);
    for (const route of registeredXRoutes()) {
      const probe = await fetch(`http://127.0.0.1:${route.port}/json/version`, { signal: AbortSignal.timeout(2000) }).catch(() => null);
      if (!probe?.ok) continue;
      const browser = await connectDedicatedBrowser(route.profile, route.port);
      try {
        const { closed } = await closeDeadXPages(browser);
        if (closed) console.log(`X 陈旧页面已清理：${route.key} ${closed} 个`);
      } finally { browser.close(); }
    }
  } catch (error) { console.error('X 页面清理失败：' + error.message); }
  finally { xSweepRunning = false; }
}

export async function startUnified(options) {
  const preview = options.mode !== 'live';
  const { database, maitianConfig, maitianHome, autoloopHome, agentWorkspace, rulesFile,
    copyCheck, port = preview ? 18787 : 8787, pluginRegistry } = options;
  for (const value of [database, maitianConfig, maitianHome, autoloopHome, agentWorkspace, rulesFile])
    if (!value || !path.isAbsolute(value)) throw Error('配置中的数据库及运行目录必须使用绝对路径');
  if (!existsSync(database) || !existsSync(maitianConfig) || !existsSync(rulesFile)) throw Error('缺少数据库、麦田配置或定时规则');
  if (copyCheck && ![copyCheck.program, copyCheck.script].every(file => typeof file === 'string' && path.isAbsolute(file) && existsSync(file)))
    throw Error('文案检查须配置既有解释器和脚本的绝对路径');
  if (!preview && path.resolve(rulesFile) === path.join(path.resolve(autoloopHome), 'rules.json'))
    throw Error('正式合并须使用已迁移的独立定时规则文件');
  if (!preview && (!Number.isSafeInteger(port) || port <= 0))
    throw Error('正式运行须指定工作台端口');
  const check = new DatabaseSync(database, { readOnly: true });
  try {
    const known = check.prepare('SELECT name FROM sqlite_schema WHERE type=\'table\'').all().map(row => row.name);
    if (!['publish_posts','agent_tasks','studio_workflows','facts'].every(name => known.includes(name)))
      throw Error('数据库尚未合并麦田、Agent 和 Autoloop 数据');
    if (check.prepare('PRAGMA foreign_key_check').all().length) throw Error('统一数据库存在外键问题');
  } finally { check.close(); }

  let ready = false, media, agent, embedded, databaseHandle, xHistory, pendingXHistory, sharedBrowser;
  const handle = async (req,res) => {
    if (!ready) return reply(res, 503, { error: '工作台正在启动' });
    if (preview && !['GET','HEAD'].includes(req.method)) return reply(res, 405, { error:'本地合并预览只读' });
    const route = req.url.split('?')[0];
    if (route.startsWith('/scheduler/')) {
      await embedded.handle(req, res);
      if (req.method === 'POST' && /^\/scheduler\/v1\/runs\/[1-9]\d*\/result$/.test(route) && hasXPageMarks()) void sweepXPages();
      return;
    }
    if (route === sharedBrowser.xBrowserRoute) {
      // 定时轮次里的进程被调度器的作业对象管着，轮次结束整棵进程树会被结束；
      // 常驻的专用 Chrome 只能由这里（服务进程）代为启动，才活得过那一轮。
      if (!localRequestAllowed(req) || req.headers[sharedBrowser.xBrowserHeader] !== '1')
        return reply(res,403,{error:'该入口仅供本机工作流使用'});
      if (preview || req.method !== 'GET') return reply(res,405,{error:'该入口仅供正式工作台使用'});
      const ask = new URL(req.url,'http://127.0.0.1');
      try { return reply(res,200,await sharedBrowser.launchRegisteredXBrowser(ask.searchParams.get('key'),ask.searchParams.get('startUrl'))); }
      catch (error) { return reply(res,502,{error:error.message}); }
    }
    if (route === xHistory.xHistoryRoute) {
      if (!localRequestAllowed(req) || req.headers[xHistory.xHistoryHeader] !== '1')
        return reply(res,403,{error:'该入口仅供本机工作流读取'});
      if (preview || req.method !== 'GET') return reply(res,405,{error:'该入口仅供正式工作台只读'});
      pendingXHistory ??= xHistory.readMaitianXHistoryWithRetry().finally(() => { pendingXHistory = undefined; });
      try { return reply(res,200,await pendingXHistory); }
      catch (error) { return reply(res,502,{error:error.message}); }
    }
    if (route === '/api/integration/health') {
      if (!localRequestAllowed(req)) return reply(res,403,{error:'仅允许本机同源请求'});
      return reply(res,200,{ ok:true, preview, pid:process.pid, scheduler:embedded.origin });
    }
    try { await media.handle(req,res,{agentRoute:(r,s)=>agent.handle(r,s,{mount:'/agents'})}); }
    catch (error) {
      console.error(error.message);
      if (!res.headersSent) reply(res,500,{error:'工作台处理失败'});
      else res.end();
    }
  };
  const web = createServer(handle);
  let stopped;
  function stop() {
    stopped ??= (async () => {
      ready = false;
      await close(web);
      await embedded?.close();
      databaseHandle?.close();
    })();
    return stopped;
  }
  try {
    const origin = await listen(web, port);
    const agentOrigin = origin + '/agents';
    mkdirSync(maitianHome, { recursive:true });
    Object.assign(process.env, { MAITIAN_HOME:maitianHome, MAITIAN_CONFIG:maitianConfig, MAITIAN_DB:database,
      MAITIAN_REPO:path.join(root,'maitian'), AGENT_WORKBENCH_DB:database, MAITIAN_ORIGIN:origin,
      AGENT_WORKBENCH_ORIGIN:agentOrigin, AGENT_DESK_RECEIPTS_DB:database,
      AGENT_DESK_TOOL_LOGS:path.join(path.dirname(database),'tool-logs'), MAITIAN_X_HISTORY_ORIGIN:origin });
    if (pluginRegistry) process.env.AGENT_DESK_TOOL_PLUGINS = pluginRegistry;
    if (copyCheck) Object.assign(process.env, { WORKBENCH_COPY_CHECK_PROGRAM:copyCheck.program, WORKBENCH_COPY_CHECK_SCRIPT:copyCheck.script });
    embedded = await embedScheduler({ home:autoloopHome, rulesFile, database, origin:origin + '/scheduler', preview });
    const [mediaModule, { application }, databaseModule] = await Promise.all([
      import('./maitian/src/web.mjs'), import('./server.mjs'), import('./maitian/src/db.mjs')
    ]);
    media = mediaModule;
    xHistory = await import('./src/maitian-x-history.mjs');
    sharedBrowser = await import('./maitian/src/x-shared-browser.mjs');
    databaseHandle = databaseModule.db;
    const clawbot = preview ? { resume() {}, close() {}, status:()=>({ phase:'preview', running:false }),
      image() { throw Object.assign(Error('预览不启动微信连接'), {status:404}); } } : undefined;
    agent = await application({ dbFile:database, workspace:agentWorkspace, autoloop:embedded.autoloop,
      resumeClawbot:!preview, clawbot });
    agent.activate(web,{background:!preview});
    if (!preview) media.initializeWeb();
    ready = true;
    if (!preview) media.startWebTimers(web);
    await embedded.startWorker();
    return { origin, agentOrigin, schedulerOrigin:embedded.origin, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const configFile = unifiedConfigFile(process.argv[2]);
  const options = JSON.parse(readFileSync(configFile,'utf8'));
  const app = await startUnified(options);
  console.log(JSON.stringify({ origin:app.origin, agentOrigin:app.agentOrigin, schedulerOrigin:app.schedulerOrigin, pid:process.pid }));
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => { void app.stop().catch(error=>console.error(error.message)); });
}
