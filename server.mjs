import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { agents, executionClis, failure, openStore, reportKinds, safeText, taskStates } from './src/store.mjs';
import { collect, pushCodex } from './src/sources.mjs';
import { eggClis, generateEggPlan } from './src/egg-bot.mjs';
import { studioCreation, studioLimits } from './src/studio-contract.mjs';
import { runStudioConversation, runStudioText } from './src/studio-runner.mjs';
import { createAutoloop } from './src/autoloop.mjs';
import { automationRoutes, importAutoloopRuns } from './src/autoloop-http.mjs';
import { studioConversation } from './src/studio-conversation.mjs';
import { validateWorkflowGraph } from './src/workflow-graph.mjs';
import { summarize } from './src/summary.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const host = '127.0.0.1';
const mime = { '/': 'text/html', '/app.js': 'text/javascript', '/style.css': 'text/css', '/workflow-studio.js': 'text/javascript' };
const assets = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css', '/workflow-studio.js': 'workflow-studio.js' };
function value(data, field, max, optional = false) {
  if (optional && data[field] === undefined) return '';
  if (typeof data[field] !== 'string') throw failure(400, '缺少或无法识别字段 ' + field);
  const out = safeText(data[field].trim());
  if (optional && !out) return '';
  if (!out || out.length > max) throw failure(400, '字段 ' + field + ' 超出允许长度或为空');
  return out;
}
function choice(data, field, options, optional = false) {
  const input = value(data, field, 32, optional);
  if (input && !options.includes(input)) throw failure(400, '无法识别字段 ' + field);
  return input || null;
}
function modelName(data, field) {
  const input = value(data, field, 80, true);
  if (input && !/^[A-Za-z0-9._:/-]{1,80}$/.test(input)) throw failure(400, '模型名称格式无效');
  return input;
}
function object(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure(400, '需要 JSON 对象');
  return input;
}
async function body(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''))
    throw failure(415, '需要 JSON 请求');
  let chunks = [], bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes <= 48 * 1024) chunks.push(chunk);
  }
  if (bytes > 48 * 1024) throw failure(413, '请求内容过长');
  try { return object(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
  catch { throw failure(400, 'JSON 内容有误'); }
}
const json = value => JSON.stringify(value);
function send(res, status, payload, type = 'application/json') {
  res.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'"
  });
  res.end(type === 'application/json' ? json(payload) : payload);
}

export async function application({
  dbFile = path.join(root, '.local', 'agent-workbench.sqlite'), port = 3351,
  getSource = collect, sendCodex = pushCodex, eggPlan = generateEggPlan, listEggClis = eggClis,
  studioText = runStudioText, conversationText = runStudioConversation, workspace = root, autoloop = createAutoloop()
} = {}) {
  if (dbFile !== ':memory:') await mkdir(path.dirname(dbFile), { recursive: true });
  const store = openStore(dbFile);
  const studioProjectId = store.project({ name: 'Agent 工作台', cwd: path.resolve(workspace) });
  let scanning, creatingEgg = false, autoloopTimer, importingAutoloop = false;
  const deletingBots = new Set();
  function assertAvailable(kind, id) {
    if (deletingBots.has(kind + '/' + id)) throw failure(409, '该 Bot 正在删除');
  }
  const conversation = studioConversation({ store, autoloop, run: conversationText, assertAvailable,
    workspaces: path.resolve(path.dirname(dbFile), 'bot-conversations') });
  const cliDirectories = () => Object.fromEntries(executionClis.map(cli => [cli, store.cliDirectory(cli)]));
  async function refresh(options) {
    // Each query or sync must retain its own scope.
    while (scanning) await scanning;
    const selected = options?.providers ?? agents;
    const codexDirectory = store.cliDirectory('codex');
    scanning = Promise.all(selected.map(agent => {
      const scope = options && (!options.agent || options.agent === agent) ? options : undefined;
      return getSource(agent, agent === 'codex' && codexDirectory ? { ...scope, cliDirectory: codexDirectory } : scope);
    })).then(snapshots => {
      for (const snapshot of snapshots) store.saveSource(snapshot);
      return snapshots.flatMap(snapshot => snapshot.updates ?? []);
    }).finally(() => { scanning = null; });
    return scanning;
  }
  const eggSettings = () => {
    const model = store.eggModel();
    return { cli: store.eggCli(), choices: listEggClis(cliDirectories()), ...(model ? { model } : {}) };
  };
  const automations = automationRoutes({ autoloop, store, defaultProjectId: studioProjectId, assertAvailable,
    executableFor: cli => eggSettings().choices.find(option => option.id === cli)?.executable,
    workflowCommandFor: id => {
      if (dbFile === ':memory:') throw failure(409, '工作流定时需要可持久化的工作台数据库');
      return [process.execPath, path.join(root, 'scripts', 'run-bot-workflow.mjs'), path.resolve(dbFile), id, '{prompt}'];
    } });
  async function syncAutoloopReports() {
    if (importingAutoloop) return;
    importingAutoloop = true;
    try {
      const snapshot = await autoloop.status();
      if (server.listening) {
        importAutoloopRuns(snapshot, store, studioProjectId);
        conversation.capture(snapshot);
      }
    } catch (error) { console.error('Autoloop 汇报同步失败：' + error.message); }
    finally { importingAutoloop = false; }
  }
  const studioCatalog = () => store.studio().agents.filter(agent => !agent.builtin)
    .map(({ id, name, provider }) => ({ id, name, provider }));
  function botRules() {
    try {
      return autoloop.definitions().rules.filter(rule => rule.botId).map(({ name, botKind, botId, when }) => ({ name, botKind, botId, when }));
    } catch { return []; }
  }
  const data = () => ({
    projects: store.projects(), sources: store.sources(), tasks: store.tasks(), reports: store.reportGroups(),
    queries: store.queryHistory(), dispatches: store.dispatchHistory(), conversations: store.recentConversations(),
    studio: { ...store.studio(), botRules: botRules(), canChatBots: true, canEditWorkflowGraph: true },
    egg: eggSettings(), autoloop: true
  });

  async function createWithEgg(prompt, expectedCli) {
    if (creatingEgg) throw failure(409, 'Egg Bot 正在生成另一个项目。');
    const cli = store.eggCli();
    if (expectedCli && cli !== expectedCli) throw failure(409, '生成 CLI 已更改，请重新打开 Egg Bot。');
    creatingEgg = true;
    try {
      const availableAgents = studioCatalog();
      const plan = object(await eggPlan({ cli, model: store.eggModel(), prompt, availableAgents, cliDirectory: store.cliDirectory(cli) }));
      const kind = choice(plan, 'kind', ['agent', 'workflow', 'clarify']);
      const clarification = value(plan, 'clarification', studioLimits.description, true);
      if (kind === 'clarify' || clarification) throw failure(422, clarification || '请补充要创建的项目用途。');
      const name = value(plan, 'name', studioLimits.name), description = value(plan, 'description', studioLimits.description);
      const cron = value(plan, 'cron', 80, true), scheduledTask = value(plan, 'scheduledTask', studioLimits.prompt, true);
      async function created(project) {
        if (!cron) return { kind, cli, project };
        try {
          const automation = await automations.save({ botKind: kind, botId: project.id, rule: {
            name: project.name + ' · 定时', when: { cron }, prompt: scheduledTask || description, tell: 'always'
          } });
          return { kind, cli, project, automation };
        } catch (error) {
          return { kind, cli, project, automationError: safeText(error.message) };
        }
      }
      if (kind === 'agent') {
        const project = store.saveStudioAgent({ name, description, provider: choice(plan, 'provider', agents),
          cli: choice(plan, 'cli', executionClis, true) });
        return await created(project);
      }
      if (!Array.isArray(plan.steps) || plan.steps.length < studioCreation.workflow.minimumGeneratedSteps)
        throw failure(422, studioCreation.workflow.runtime + '请描述至少一个要汇总的来源或 Agent。');
      if (plan.steps.length > studioLimits.references)
        throw failure(422, '工作流最多可引用 ' + studioLimits.references + ' 个 Agent。');
      const knownIds = new Set(availableAgents.map(agent => agent.id));
      const seen = new Set();
      const steps = plan.steps.map(step => {
        const id = value(object(step), 'id', 80, true);
        if (id) {
          if (!knownIds.has(id) || seen.has(id)) throw failure(422, '工作流引用了未知或重复的 Agent。');
          assertAvailable('agent', id);
          seen.add(id);
          return { id };
        }
        return { name: value(step, 'name', studioLimits.name), description: value(step, 'description', studioLimits.description),
          provider: choice(step, 'provider', agents), cli: choice(step, 'cli', executionClis, true) };
      });
      return await created(store.saveEggWorkflow({ name, description, steps }));
    } finally {
      creatingEgg = false;
    }
  }

  async function executeStudioAgent(input) {
    const id = value(input, 'id', 36);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      throw failure(400, '无效的运行编号');
    const agent = store.studioAgent(value(input, 'agentId', 80));
    assertAvailable('agent', agent.id);
    if (agent.builtin) throw failure(400, '请选择普通 Agent，Egg Bot 使用创建入口。');
    const prompt = value(input, 'prompt', studioLimits.prompt);
    const { existing, run } = store.makeStudioRun(id, agent, prompt, studioProjectId);
    if (existing) return run;
    let state = 'finished', output;
    try {
      const result = await studioText({ agent, prompt, cliDirectory: store.cliDirectory(agent.cli) });
      if (typeof result !== 'string' || !result.trim()) throw new Error('执行 CLI 未返回结果。');
      output = safeText(result.trim()).slice(0, 16000);
    } catch (error) {
      state = 'failed';
      output = safeText(error?.message || '执行 CLI 未完成。').slice(0, 16000);
    }
    return store.finishStudioRun(id, state, output, studioProjectId);
  }

  async function deleteStudioBot(input) {
    const kind = choice(input, 'kind', ['agent', 'workflow']), id = value(input, 'id', 80);
    if (input.confirmed !== true) throw failure(400, '需要确认删除 Bot 和绑定规则');
    assertAvailable(kind, id);
    store.assertBotDeletable(kind, id);
    const key = kind + '/' + id;
    deletingBots.add(key);
    try {
      const rules = await autoloop.removeBotRules(kind, id);
      return { ...store.deleteStudioBot(kind, id), removedRules: rules };
    } finally { deletingBots.delete(key); }
  }

  async function dispatch(input) {
    const action = choice(input, 'action', ['plan', 'notify']);
    const title = value(input, 'title', 120), description = value(input, 'body', 2000, true);
    const id = value(input, 'id', 36);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))
      throw failure(400, '无效的下发编号');
    if (!Array.isArray(input.targets) || !input.targets.length || input.targets.length > 25)
      throw failure(400, '请选择 1 至 25 个项目');
    if (action === 'notify' && input.confirmed !== true)
      throw failure(400, '请先确认具体通知目标');
    const targets = input.targets.map(target => ({
      projectId: value(object(target), 'projectId', 80),
      ...(action === 'notify' ? { threadId: value(target, 'threadId', 100) } : {})
    })).sort((a, b) => a.projectId.localeCompare(b.projectId));
    if (new Set(targets.map(t => t.projectId)).size !== targets.length) throw failure(400, '项目重复');
    const { existing, dispatch: recorded } = store.makeDispatch({ id, action, title, body: description, targets });
    if (existing || action === 'plan') return recorded;
    const cliDirectory = store.cliDirectory('codex');
    for (const target of targets) {
      const project = store.assertProject(target.projectId);
      const result = await sendCodex({
        threadId: target.threadId, cwd: project.cwd, key: id + '/' + target.projectId,
        cliDirectory,
        text: '来自「Agent 工作台」的通知\n\n' + title + (description ? '\n\n' + description : '') + '\n\n下发编号：' + id,
        beforeSend: () => store.setTarget(id, target.projectId, 'sending')
      }).catch(() => ({ state: 'unknown', receipt: '无法确认原会话是否收到。' }));
      store.setTarget(id, target.projectId, result.state, result.receipt);
    }
    return store.readDispatch(id);
  }

  const server = createServer(async (req, res) => {
    try {
      const actualPort = server.address()?.port ?? port;
      const authority = host + ':' + actualPort, origin = 'http://' + authority;
      if (req.headers.host !== authority) throw failure(403, '请使用本机工作台地址');
      if (req.headers.forwarded || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'])
        throw failure(403, '仅接受本机直连');
      const url = new URL(req.url, origin);
      if (!req.url.startsWith('/') || url.origin !== origin) throw failure(400, '请求地址无效');
      const key = url.pathname, method = req.method;
      if (assets[key] && method === 'GET') {
        const payload = await readFile(path.join(root, 'public', assets[key]));
        return send(res, 200, payload, mime[key]);
      }
      if (!key.startsWith('/api/')) throw failure(404, '页面不存在');
      const site = req.headers['sec-fetch-site'];
      if ((site && site !== 'same-origin' && site !== 'none') || (req.headers.origin && req.headers.origin !== origin))
        throw failure(403, '请求来源不匹配');
      if (method === 'GET') {
        if (key === '/api/autoloop' || key.startsWith('/api/autoloop/')) {
          const result = await automations.get(key, url.searchParams);
          if (key === '/api/autoloop') importAutoloopRuns(result, store, studioProjectId);
          return send(res, 200, result);
        }
        if (key === '/api/desk') return send(res, 200, data());
        if (key === '/api/health') return send(res, 200, { ok: true, service: 'agent-workbench' });
        if (key === '/api/studio/contract') return send(res, 200, {
          creation: studioCreation, egg: { cli: store.eggCli() }, availableAgents: studioCatalog()
        });
        const id = url.searchParams.get('id') ?? '';
        if (key === '/api/studio/conversation') return send(res, 200, await conversation.get(url.searchParams.get('kind'), id));
        if (key === '/api/studio/workflow-nodes') return send(res, 200, conversation.nodes(id, url.searchParams.get('run')));
        if (key === '/api/studio/run') return send(res, 200, { run: store.latestStudioRun(id) });
        if (key === '/api/query') return send(res, 200, store.getQuery(id));
        if (key === '/api/timeline') return send(res, 200, store.timeline(id));
        if (key === '/api/dispatch') return send(res, 200, store.readDispatch(id));
      }
      if (method !== 'POST') throw failure(404, '接口不存在');
      const cliReport = ['/api/reports', '/api/reports/answer/read'].includes(key)
        && !site && !req.headers.origin && req.headers['x-agent-workbench-local'] === '1';
      if (!cliReport && req.headers.origin !== origin) throw failure(403, '请从工作台提交');
      const input = await body(req);
      if (key === '/api/studio/conversation') return send(res, 202, await conversation.send(input));
      if (key.startsWith('/api/autoloop/')) return send(res, 200, await automations.post(key, input));
      if (key === '/api/sync') {
        await refresh();
        return send(res, 200, data());
      }
      if (key === '/api/query') {
        const question = value(input, 'question', 300);
        const projectId = value(input, 'projectId', 80, true) || null;
        if (projectId) store.assertProject(projectId);
        const workflowId = value(input, 'workflowId', 80, true);
        const workflow = workflowId ? store.studioWorkflow(workflowId) : null;
        const agent = workflow ? null : choice(input, 'agent', agents, true);
        const providers = workflow ? [...new Set(workflow.agentNodes.map(node => node.provider))] : null;
        if (providers && !providers.length) throw failure(400, '先为工作流引用至少一个全局 Agent');
        const sourceUpdates = await refresh({ includeUpdates: true, projectId, agent, providers });
        const snapshot = data();
        const result = summarize({
          input: question, projectId, agent, projects: snapshot.projects, tasks: snapshot.tasks,
          reports: snapshot.reports, sources: snapshot.sources, sourceUpdates, providers
        });
        if (workflow) result.workflow = {
          id: workflow.id, name: workflow.name, nodes: workflow.agentNodes.map(({ id, name, provider }) => ({ id, name, provider }))
        };
        return send(res, 201, store.saveQuery(question, result));
      }
      if (key === '/api/studio/agents') {
        const id = value(input, 'id', 80, true);
        if (id) assertAvailable('agent', id);
        const saved = store.saveStudioAgent({
          id, name: value(input, 'name', studioLimits.name), provider: choice(input, 'provider', agents),
          cli: choice(input, 'cli', executionClis, true),
          model: input.model !== undefined ? modelName(input, 'model') : undefined,
          description: value(input, 'description', studioLimits.description, true)
        });
        if (id) {
          const executable = eggSettings().choices.find(option => option.id === saved.cli)?.executable;
          await autoloop.syncBotAgent?.({ kind: 'agent', bot: saved, executable }).catch(() => {});
        }
        return send(res, id ? 200 : 201, saved);
      }
      if (key === '/api/studio/run') return send(res, 201, await executeStudioAgent(input));
      if (key === '/api/studio/delete') return send(res, 200, await deleteStudioBot(input));
      if (key === '/api/studio/egg') {
        return send(res, 201, await createWithEgg(value(input, 'prompt', studioLimits.prompt), value(input, 'cli', 32, true)));
      }
      if (key === '/api/studio/egg/settings') {
        const { choices } = eggSettings();
        const cli = choice(input, 'cli', choices.map(option => option.id));
        if (!choices.find(option => option.id === cli).available) throw failure(409, '本机未找到该 CLI。');
        const previousCli = store.eggCli();
        store.setEggCli(cli);
        if (input.model !== undefined) store.setEggModel(modelName(input, 'model'));
        else if (cli !== previousCli) store.setEggModel('');
        return send(res, 200, eggSettings());
      }
      if (key === '/api/cli/directory') {
        const { choices } = eggSettings();
        const cli = choice(input, 'cli', choices.map(option => option.id));
        if (typeof input.directory !== 'string') throw failure(400, '请填写安装目录，留空可恢复自动查找。');
        const supplied = value(input, 'directory', 1000, true);
        if (supplied && (!path.isAbsolute(supplied) || /["\x00-\x1f]/.test(supplied)
          || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(supplied))))
          throw failure(400, '请输入本机的绝对安装目录。');
        const directory = supplied ? path.normalize(supplied) : '';
        if (directory && !listEggClis({ ...cliDirectories(), [cli]: directory }).find(option => option.id === cli)?.available)
          throw failure(400, '在这个目录里找不到 ' + choices.find(option => option.id === cli).label + ' 的启动文件。');
        store.setCliDirectory(cli, directory);
        return send(res, 200, eggSettings());
      }
      if (key === '/api/studio/workflows') {
        const id = value(input, 'id', 80, true);
        if (id) assertAvailable('workflow', id);
        const options = { id, name: value(input, 'name', studioLimits.name), description: value(input, 'description', studioLimits.description, true) };
        if (input.graph !== undefined) {
          try { options.graph = validateWorkflowGraph(input.graph, safeText); }
          catch (error) { throw failure(400, error.message); }
          for (const node of options.graph.nodes) {
            assertAvailable('agent', node.agentId);
            if (store.studioAgent(node.agentId).builtin) throw failure(400, '请选择可执行的全局 Agent');
          }
          if (id) options.revision = value(input, 'revision', 48);
        } else {
          if (!Array.isArray(input.agentIds) || input.agentIds.length > studioLimits.references)
            throw failure(400, '最多引用 ' + studioLimits.references + ' 个全局 Agent');
          options.agentIds = input.agentIds.map(agentId => value({ agentId }, 'agentId', 80));
          options.agentIds.forEach(agentId => assertAvailable('agent', agentId));
          if (new Set(options.agentIds).size !== options.agentIds.length) throw failure(400, '全局 Agent 引用重复');
        }
        const saved = store.saveStudioWorkflow(options);
        if (id && dbFile !== ':memory:') {
          const workflowCommand = [process.execPath, path.join(root, 'scripts', 'run-bot-workflow.mjs'), path.resolve(dbFile), saved.id, '{prompt}'];
          await autoloop.syncBotAgent?.({ kind: 'workflow', bot: saved, workflowCommand }).catch(() => {});
        }
        return send(res, id ? 200 : 201, saved);
      }
      if (key === '/api/studio/pin') {
        if (typeof input.pinned !== 'boolean') throw failure(400, '需要明确的置顶状态');
        return send(res, 200, store.setStudioPin({
          id: value(input, 'id', 80), kind: choice(input, 'kind', ['agent', 'workflow']), pinned: input.pinned
        }));
      }
      if (key === '/api/projects') {
        const cwd = value(input, 'cwd', 1000);
        let valid = false;
        try { valid = path.isAbsolute(cwd) && statSync(cwd).isDirectory() && path.dirname(path.resolve(cwd)) !== path.resolve(cwd); }
        catch { /* Invalid regions should return a user-readable error. */ }
        if (!valid) throw failure(400, '请输入存在的本机项目目录');
        return send(res, 201, { id: store.project({ cwd: path.resolve(cwd), name: value(input, 'name', 120) }) });
      }
      if (key === '/api/tasks') return send(res, 201, store.task({
        projectId: value(input, 'projectId', 80), agent: choice(input, 'agent', agents, true),
        title: value(input, 'title', 120), body: value(input, 'body', 2000, true)
      }));
      if (key === '/api/tasks/status')
        return send(res, 200, store.updateTask(value(input, 'id', 80), choice(input, 'state', taskStates)));
      if (key === '/api/reports') {
        const at = value(input, 'at', 48, true);
        if (at && !Number.isFinite(Date.parse(at))) throw failure(400, '汇报时间无效');
        return send(res, 201, store.addReport({
          projectId: value(input, 'projectId', 80), agent: choice(input, 'agent', agents),
          taskId: value(input, 'taskId', 80, true) || null, runId: value(input, 'runId', 120),
          eventId: value(input, 'eventId', 160), kind: choice(input, 'kind', reportKinds),
          title: value(input, 'title', 120), body: value(input, 'body', 4000),
          at: at ? new Date(at).toISOString() : undefined
        }));
      }
      if (key === '/api/reports/read') {
        store.markRead(value(input, 'id', 80));
        return send(res, 200, { ok: true });
      }
      if (key === '/api/reports/answer')
        return send(res, 201, store.answer(value(input, 'id', 80), value(input, 'body', 2000)));
      if (key === '/api/reports/answer/read')
        return send(res, 200, { answer: store.findAnswer(choice(input, 'agent', agents), value(input, 'eventId', 160)) });
      if (key === '/api/dispatch') return send(res, 201, await dispatch(input));
      throw failure(404, '接口不存在');
    } catch (error) {
      const status = error.status ?? 500;
      if (status === 500) console.error(error.stack?.split('\n').slice(0, 3).join('\n'));
      if (!res.headersSent) send(res, status, { error: status === 500 ? '处理失败，请查看本机运行日志' : error.message });
    }
  });
  server.on('close', () => { clearInterval(autoloopTimer); store.close(); });
  return { server, listen: () => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      try {
        store.recoverDispatches();
        store.recoverStudioRuns(studioProjectId);
        store.recoverChatTurns();
        listEggClis(cliDirectories());
        autoloopTimer = setInterval(syncAutoloopReports, 12000).unref();
        resolve('http://' + host + ':' + server.address().port);
      } catch (error) {
        server.close();
        reject(error);
      }
    });
  }) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { listen } = await application();
  try { console.log('Agent 工作台已启动 ' + await listen()); }
  catch (error) { console.error('启动失败：' + error.message); process.exitCode = 1; }
}
