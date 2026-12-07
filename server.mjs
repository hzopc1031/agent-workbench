import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync, readFileSync, renameSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { botPauseControl } from './src/bot-pause.mjs';
import { DEFAULT_GROUP, agents, executionClis, failure, openStore, reportKinds, safeText, taskStates } from './src/store.mjs';
import { collect, pushCodex } from './src/sources.mjs';
import { eggClis, generateEggPlan } from './src/egg-bot.mjs';
import { zcodeLoginSession } from './src/zcode-login.mjs';
import { zcodeAccount, zcodeFileStamp } from './src/zcode-account.mjs';
import { findZcode } from './src/zcode-cli.mjs';
import { launchInteractiveLogin } from './src/cli-login.mjs';
import { checkPlanRules, loadEggRules } from './src/egg-rules.mjs';
import { ruleSummaries, studioCreation, studioLimits } from './src/studio-contract.mjs';
import { studioPluginGuides, studioTools, toolPluginStatus } from './src/studio-tool-catalog.mjs';
import { maxGuidesPerTurn, readSkillGuides, skillCatalog, validateSkillReferences } from './src/studio-skills.mjs';
import { isBackgroundCli } from './src/cli-types.mjs';
import { cliQuota } from './src/cli-quota.mjs';
import { notifyAutoloopFailures } from './src/clawbot-failures.mjs';
import { runStudioConversation, runStudioText } from './src/studio-runner.mjs';
import { agentProfile, manualAgentInputs } from './src/studio-agent.mjs';
import { createAutoloop } from './src/autoloop.mjs';
import { pluginRoutes } from './src/plugin-admin.mjs';
import { automationRoutes, importAutoloopRuns } from './src/autoloop-http.mjs';
import { studioConversation } from './src/studio-conversation.mjs';
import { preserveGraphDetails, validateWorkflowGraph } from './src/workflow-graph.mjs';
import { summarize } from './src/summary.mjs';
import { xReplyUrl } from './src/x-links.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const host = '127.0.0.1';
const mime = { '/': 'text/html', '/app.js': 'text/javascript', '/style.css': 'text/css' };
const assets = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css' };
const xReplyLinksPath = '/api/x-reply-links';
function value(data, field, max, optional = false) {
  if (optional && data[field] === undefined) return '';
  if (typeof data[field] !== 'string') throw failure(400, '缺少或无法识别字段 ' + field);
  const out = safeText(data[field].trim());
  if (optional && !out) return '';
  if (!out || out.length > max) throw failure(400, '字段 ' + field + ' 超出允许长度或为空');
  return out;
}
function modelName(data, field) {
  const input = value(data, field, 80, true);
  // "$" joins ZCode's reasoning level to its model, as in GLM-5.4$max.
  if (input && !/^[A-Za-z0-9._:/$-]{1,80}$/.test(input)) throw failure(400, '模型名称格式无效');
  return input;
}
function choice(data, field, options, optional = false) {
  const input = value(data, field, 32, optional);
  if (input && !options.includes(input)) throw failure(400, '无法识别字段 ' + field);
  return input || null;
}
function object(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw failure(400, '需要 JSON 对象');
  return input;
}
function plannedExecution(step, fallback) {
  // The CLI may explicitly list the full result alongside named fields.
  const outputs = Array.isArray(step.outputs) ? step.outputs.filter(name => name !== 'output') : step.outputs;
  return { task: step.task || fallback, inputs: step.inputs, outputs, toolId: step.toolId,
    ...(step.skills?.length && { skills: step.skills }) };
}
function selectedSkills(names, previous = []) {
  if (names === undefined) return [];
  try { return validateSkillReferences(names).filter(name => !previous.includes(name)); }
  catch (error) { throw failure(400, error.message); }
}
function requireCatalogSkills(names, catalog) {
  const known = new Set(catalog.map(item => item.name));
  const missing = names.filter(name => !known.has(name));
  if (missing.length) throw failure(400, '本机技能目录未找到：' + [...new Set(missing)].join('、'));
}
async function requireReadableSkills(refs, directory) {
  const guides = await readSkillGuides(refs, null, directory, { full: true });
  const missing = guides.filter(guide => !guide.available).map(guide => guide.name);
  if (missing.length) throw failure(400, '无法读取技能的 SKILL.md：' + missing.join('、'));
}
async function body(req, maxBytes) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''))
    throw failure(415, '需要 JSON 请求');
  let chunks = [], bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes <= maxBytes) chunks.push(chunk);
  }
  if (bytes > maxBytes) throw failure(413, '请求内容过长');
  try { return object(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
  catch { throw failure(400, 'JSON 内容有误'); }
}
const json = value => JSON.stringify(value);
function send(res, status, payload, type = 'application/json', panel = false) {
  res.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': panel ? 'SAMEORIGIN' : 'DENY', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': type === 'image/svg+xml' ? "default-src 'none'; frame-ancestors 'none'; sandbox"
      : "default-src 'self'; frame-ancestors " + (panel ? "'self'" : "'none'") + "; base-uri 'none'; form-action 'self'; object-src 'none'"
  });
  res.end(type === 'application/json' ? json(payload) : payload);
}

// 任务的分类就是它的发布栏目：登记文件里的 column 跟着工作流分类走，改分类即改发布目标。
export function registryFollows(store, workflowIds, file = fileURLToPath(new URL('.local/maitian-columns.json', import.meta.url))) {
  let registry;
  try { registry = JSON.parse(readFileSync(file, 'utf8')); } catch { return; }
  let changed = false;
  for (const workflowId of workflowIds) {
    const column = store.botCategory('workflow', workflowId);
    if (registry[workflowId] && column && registry[workflowId].column !== column) { registry[workflowId].column = column; changed = true; }
  }
  if (changed) writeFileSync(file, JSON.stringify(registry, null, 2) + '\n');
}

// AGENT_WORKBENCH_DB names the database. Without it, an existing database from before the rename
// (.local/yiwen.sqlite) stays in use until .local/agent-workbench.sqlite exists.
export function defaultDbFile(base = root, env = process.env) {
  if (env.AGENT_WORKBENCH_DB) return path.resolve(env.AGENT_WORKBENCH_DB);
  const current = path.join(base, '.local', 'agent-workbench.sqlite'), legacy = path.join(base, '.local', 'yiwen.sqlite');
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

export async function application({
  dbFile = defaultDbFile(), port = 0,
  getSource = collect, sendCodex = pushCodex, eggPlan = generateEggPlan, listEggClis = eggClis, skillsDirectory,
  studioText = runStudioText, conversationText = runStudioConversation, verifyReceipt, workspace = root, autoloop = createAutoloop(),
  clawbot, resumeClawbot = false, registryFile = fileURLToPath(new URL('.local/maitian-columns.json', import.meta.url))
} = {}) {
  if (dbFile !== ':memory:') await mkdir(path.dirname(dbFile), { recursive: true });
  const store = openStore(dbFile);
  const zcodeLogin = zcodeLoginSession({onConfirmed:(program,region) =>
    store.saveZcodeReceipt({program,region,verifiedAt:new Date().toISOString(),stamp:zcodeFileStamp()})});
  const changeBotPause = botPauseControl(store,autoloop);
  const studioProjectId = store.project({ name: 'Agent 工作台', cwd: path.resolve(workspace) });
  let scanning, creatingEgg = false, autoloopTimer, importingAutoloop = false, activeListener = null;
  const deletingBots = new Set();
  function assertAvailable(kind, id) {
    if (deletingBots.has(kind + '/' + id)) throw failure(409, '该 Bot 正在删除');
  }
  const conversation = studioConversation({ store, autoloop, run: conversationText, verifyReceipt, assertAvailable, workspace,
    skillsDirectory, workspaces: path.resolve(path.dirname(dbFile), 'bot-conversations') });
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
    const choices = listEggClis(cliDirectories()).map(c => c.id === 'zcode' ? {...c,
      account:zcodeAccount(c.executable,store.zcodeReceipt(),zcodeLogin.status())} : c).map(c=>{
        const appliedModel=store.cliModel(c.id);
        return appliedModel ? {...c,appliedModel} : c;
      });
    return { cli: store.eggCli(), choices, ...(model ? { model } : {}) };
  };
  const zcodeAccountInfo = () => zcodeAccount(listEggClis === eggClis ? findZcode(store.cliDirectory('zcode'))
    : listEggClis(cliDirectories()).find(c=>c.id==='zcode')?.executable, store.zcodeReceipt(), zcodeLogin.status());
  const workflowCommandFor = (id, kind = 'workflow') => {
    if (dbFile === ':memory:') throw failure(409, '此定时任务需要可持久化的工作台数据库');
    return [process.execPath, path.join(root, 'scripts', 'run-bot-workflow.mjs'), path.resolve(dbFile), id, '{prompt}', kind];
  };
  const automations = automationRoutes({ autoloop, store, defaultProjectId: studioProjectId, assertAvailable,
    executableFor: cli => eggSettings().choices.find(option => option.id === cli)?.executable,
    workflowCommandFor });
  let pausedRules = new Map();
  function observeAutoloop(snapshot) {
    pausedRules = new Map((snapshot.online ? snapshot.state?.lines ?? [] : [])
      .filter(line => line.paused).map(line => [line.name, line.paused.reason || '']));
    importAutoloopRuns(snapshot, store, studioProjectId);
  }
  async function syncAutoloopReports() {
    if (importingAutoloop) return;
    importingAutoloop = true;
    try {
      const snapshot = await autoloop.status();
      // 一体化入口挂载的是外部 server，本模块自己的 server 不会 listen：判定要用 activate 收到的那个。
      if (activeListener?.listening) {
        observeAutoloop(snapshot);
        conversation.capture(snapshot);
        try { for (const text of notifyAutoloopFailures(snapshot)) console.error('失败通知已进微信队列：' + text); }
        catch (error) { console.error('失败通知进微信队列出错：' + error.message); }
        await changeBotPause.reconcile(snapshot);
      }
    } catch (error) { pausedRules.clear(); console.error('Autoloop 汇报同步失败：' + error.message); }
    finally { importingAutoloop = false; }
  }
  // 传入账户类型时只列这一类的 Bot。
  const studioCatalog = group => store.studio(group).agents.filter(agent => !agent.builtin)
    .map(({ id, name, provider, cli, description, execution, updated_at }) => ({ id, name, provider, cli, description, execution, updated_at }));
  const workflowCatalog = group => store.studio(group).workflows.map(({ id, name, description, graph, updated_at }) =>
    ({ id, name, description, graph, updated_at }));
  const plugins = pluginRoutes({ clawbot, usage: () => {
    const { agents: globals, workflows } = store.studio();
    const used = [];
    for (const agent of globals) if (!agent.builtin && agent.execution?.toolId)
      used.push({ kind: 'agent', id: agent.id, name: agent.name, toolId: agent.execution.toolId });
    for (const workflow of workflows) for (const agent of workflow.agentNodes ?? []) if (agent.execution?.toolId)
      used.push({ kind: 'workflow', id: workflow.id, name: workflow.name, node: agent.name ?? agent.id, toolId: agent.execution.toolId });
    return used;
  } });
  // 定时规则跟着它绑定的 Bot 归属；没绑定 Bot 的规则归 AI类。
  function ruleOwners() {
    const owners = new Map();
    let rules; try { rules = autoloop.definitions().rules; } catch { return owners; }
    for (const rule of rules) {
      let owner = DEFAULT_GROUP;
      if (rule.botId) try { owner = (rule.botKind === 'agent' ? store.studioAgent(rule.botId) : store.studioWorkflow(rule.botId)).account_group; } catch { /* 已删除的 Bot 留在默认类型 */ }
      owners.set(rule.name, owner);
    }
    return owners;
  }
  // 页面只看所选账户类型的规则、轮次和卡片；合计数字仍是全部规则的。
  function scopeAutoloop(snapshot, group) {
    const owners = ruleOwners(), mine = (item, field) => owners.get(item[field]) === group, state = snapshot.state;
    for (const [field, key] of Object.entries({ lines: 'name', runs: 'rule', cards: 'rule', recentCards: 'rule', pauses: 'name', timers: 'rule' }))
      if (Array.isArray(state?.[field])) state[field] = state[field].filter(item => mine(item, key));
    if (Array.isArray(state?.skipped)) state.skipped = state.skipped.map(item => ({ ...item, rules: item.rules.filter(name => owners.get(name) === group) })).filter(item => item.rules.length);
    if (Array.isArray(snapshot.configuration?.rules)) snapshot.configuration.rules = snapshot.configuration.rules.filter(rule => mine(rule, 'name'));
    return snapshot;
  }
  function studioSchedule(group) {
    try {
      const { rules, timezone } = autoloop.definitions(), owners = ruleOwners();
      return { scheduleTimezone: timezone, botRules: rules.filter(rule => rule.botId && (!group || owners.get(rule.name) === group))
        .map(({ name, botKind, botId, when }) => ({ name, botKind, botId, when, ...(pausedRules.has(name) && { paused: true, ...(pausedRules.get(name) && { pauseReason: pausedRules.get(name) }) }) })) };
    } catch { return { botRules: [] }; }
  }
  function moveAgentIntoNode(input) {
    const workflowId = value(input, 'workflowId', 80), nodeId = value(input, 'nodeId', 80);
    const agentId = value(input, 'agentId', 80), revision = value(input, 'revision', 48);
    assertAvailable('workflow', workflowId);
    assertAvailable('agent', agentId);
    if (automations.isSavingRule('agent', agentId) || autoloop.definitions().rules.some(rule => rule.botKind === 'agent' && rule.botId === agentId))
      throw failure(409, '该 Agent 已绑定或正在保存独立定时规则');
    return store.moveAgentIntoNode({ workflowId, nodeId, agentId, revision });
  }

  function applyPendingAgentMove() {
    if (dbFile === ':memory:') return;
    const file = dbFile + '.pending-agent-move.json';
    let content;
    try { content = readFileSync(file, 'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') console.error('读取画布迁移请求失败：' + error.message); return; }
    try {
      moveAgentIntoNode(JSON.parse(content));
      renameSync(file, file + '.' + randomUUID() + '.done');
    } catch (error) { console.error('画布迁移待核对：' + error.message); }
  }
  const data = group => {
    // 汇报和询问里，能认出所属工作流或规则的跟着它走，认不出的旧记录归 AI类。
    const owners = ruleOwners(), ownerOf = title => { const rule = [...owners.keys()].find(name => title.startsWith(name + ' ·')); return rule ? owners.get(rule) : DEFAULT_GROUP; };
    const studio = store.studio(group), workflows = new Set(studio.workflows.map(flow => flow.id));
    return {
    projects: store.projects(), sources: store.sources(), tasks: store.tasks(),
    reports: store.reportGroups().filter(item => !group || ownerOf(item.title) === group),
    queries: store.queryHistory().filter(run => !group || (run.workflow_id ? workflows.has(run.workflow_id) : group === DEFAULT_GROUP)),
    dispatches: store.dispatchHistory(), conversations: store.recentConversations(group), studio: { ...studio, ...studioSchedule(group), canChatBots: true, canPauseBots:true,
      canEditWorkflowGraph: true, canInspectWorkflowNodes: true, canViewWorkflowNodeHistory: true, canRunWorkflows: true,
      canViewEggHistory: true, canConsultEgg: true, canUseLocalAgents: true, agentNodeExecution: true, tools: studioTools(),
      defaultCli: store.defaultAgentCli(), modelOrder: store.modelOrder(), canSwitchAllClis: true, canApplyCliModel:true, canLoginClis:true, canConfigureSkills: true },
    egg: eggSettings(), autoloop: true
    };
  }

  async function createWithEgg(input, group) {
    const prompt = value(input, 'prompt', studioLimits.prompt), expectedCli = value(input, 'cli', 32, true);
    const id = value(input, 'id', 36, true) || randomUUID(), replyTo = value(input, 'replyTo', 36, true);
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) throw failure(400, '创建请求编号无效');
    const prior = store.eggTurn(id);
    if (prior) {
      if (prior.prompt !== prompt || (prior.reply_to || '') !== replyTo || (expectedCli && prior.cli !== expectedCli))
        throw failure(409, '创建请求编号已用于另一条消息');
      if (prior.state === 'created' || prior.state === 'answered') return prior.result;
      throw failure(prior.status === 202 ? 409 : prior.status, prior.reply || '本轮正在生成，请查看创建对话');
    }
    if (creatingEgg) throw failure(409, 'Egg Bot 正在生成另一个项目。');
    const cli = store.eggCli();
    if (expectedCli && cli !== expectedCli) throw failure(409, '生成 CLI 已更改，请重新打开 Egg Bot。');
    const history = [], pastProjects = new Map();
    for (let parent = replyTo; parent;) {
      const turn = store.eggTurn(parent);
      if (!['clarify', 'answered', 'created'].includes(turn?.state)) throw failure(400, '请选择 Egg Bot 已答复的消息');
      const exchange = { user: turn.prompt, egg: turn.reply };
      const project = turn.result?.project;
      if (project) {
        exchange.project = { id: project.id, name: project.name, kind: turn.result.kind };
        if (!pastProjects.has(project.id) && pastProjects.size < studioLimits.references) pastProjects.set(project.id, exchange.project);
      }
      if (history.length < 8) history.unshift(exchange);
      else if (!turn.reply_to) history[0] = exchange;
      parent = turn.reply_to;
    }
    store.startEggTurn({ id, replyTo, cli, prompt });
    creatingEgg = true;
    const reviewedSkills = [];
    const cliInvocations = [];
    const onInvocation = item => { cliInvocations.push(item); };
    const withInvocations = result => {
      if (cliInvocations.length) result.cliInvocations = cliInvocations;
      return result;
    };
    try {
      const rules = loadEggRules();
      const availableAgents = studioCatalog(group);
      const availableWorkflows = workflowCatalog(group);
      const availableSkills = await skillCatalog(skillsDirectory);
      const earlierProjects = [...pastProjects.values()].filter(project => !history.some(turn => turn.project?.id === project.id));
      let automationRules = [];
      try {
        const paused = new Set(((await autoloop.status?.())?.state?.lines ?? []).filter(line => line.paused).map(line => line.name));
        const names = new Map([...availableAgents.map(item => ['agent/' + item.id, item.name]), ...availableWorkflows.map(item => ['workflow/' + item.id, item.name])]);
        const owners = ruleOwners();
        automationRules = ruleSummaries(autoloop.definitions?.()?.rules.filter(rule => !group || owners.get(rule.name) === group), paused, names);
      } catch { /* The digest is optional context; the Egg turn must not depend on Autoloop. */ }
      const context = { cli, defaultAgentCli: store.defaultAgentCli(), prompt, history, availableAgents, availableWorkflows, availableTools: studioTools(), availablePlugins: studioPluginGuides(), automationRules, rules,
        availableSkills, ...(earlierProjects.length && { earlierProjects }), cliDirectory: store.cliDirectory(cli) };
      let plan = object(await eggPlan({ ...context, model: store.eggModel(), canInspect: true, onInvocation }));
      if (plan.kind === 'inspect') {
        if (!Array.isArray(plan.readSkills) || !plan.readSkills.length || plan.readSkills.length > maxGuidesPerTurn
          || !plan.readSkills.every(name => typeof name === 'string' && /^[\w-]{1,100}$/.test(name))) throw failure(422, '技能查阅请求无效');
        const skillGuides = await readSkillGuides(plan.readSkills, availableSkills, skillsDirectory);
        reviewedSkills.push(...skillGuides.filter(guide => guide.available).map(guide => guide.name));
        plan = object(await eggPlan({ ...context, model: store.eggModel(), canInspect: false, skillGuides, onInvocation }));
        if (plan.kind === 'inspect') throw failure(422, 'Egg Bot 查阅技能后未给出答复，请查看此轮记录');
      }
      const kind = choice(plan, 'kind', ['agent', 'workflow', 'append', 'revise', 'share', 'answer', 'clarify']);
      if (kind === 'answer') {
        const message = value(plan, 'message', studioLimits.reply);
        const result = withInvocations({ kind, cli, message, ...(reviewedSkills.length && { reviewedSkills }) });
        store.finishEggTurn(id, 'answered', 200, message, result);
        return result;
      }
      const clarification = value(plan, 'clarification', studioLimits.description, true);
      if (kind === 'clarify' || clarification) throw Object.assign(failure(422, clarification || '请补充要创建的项目用途。'), { clarification: true });
      // Project rules the program can judge mechanically (config/egg-rules.json) run before anything is saved.
      const violations = checkPlanRules(rules, plan, { prompt, history });
      const blocking = violations.find(item => item.onViolation !== 'warn');
      if (blocking) throw Object.assign(failure(422, blocking.onViolation === 'clarify'
        ? '需要先确认：' + blocking.message + '请在回复里补充。' : blocking.message), blocking.onViolation === 'clarify' ? { clarification: true } : {});
      const warnings = violations.map(item => item.message);
      if (kind === 'revise') {
        const agent = availableAgents.find(item => item.id === plan.agentId);
        if (!agent) throw failure(422, '未找到要修改的全局 Agent');
        assertAvailable('agent', agent.id);
        return store.recordEggProject(id, withInvocations(store.saveEggProject(id, cli, kind, { agent, task: value(plan, 'task', 8000) }, false, reviewedSkills)));
      }
      const editsWorkflow = kind === 'append' || kind === 'share';
      const target = editsWorkflow ? availableWorkflows.find(item => item.id === plan.workflowId) : null;
      if (editsWorkflow && !target) throw failure(422, '未找到要更新的已有工作流');
      if (kind === 'share') {
        assertAvailable('workflow', target.id);
        return store.recordEggProject(id, withInvocations(store.saveEggProject(id, cli, kind, { target, nodeId: value(plan, 'afterNodeId', 80) }, false, reviewedSkills)));
      }
      const name = target?.name ?? value(plan, 'name', studioLimits.name), description = target?.description ?? value(plan, 'description', studioLimits.description);
      const cron = value(plan, 'cron', 80, true), scheduledTask = value(plan, 'scheduledTask', studioLimits.prompt, true);
      async function created(definition) {
        if (target) assertAvailable('workflow', target.id);
        const result = withInvocations(store.saveEggProject(id, cli, kind, definition, Boolean(cron), reviewedSkills, group));
        if (warnings.length) result.warnings = warnings;
        if (!cron) return store.recordEggProject(id, result);
        const { project } = result;
        try {
          result.automation = await automations.save({ botKind: result.kind, botId: project.id, rule: {
            name: project.name + ' · 定时', when: { cron }, prompt: scheduledTask || project.execution?.task || description, tell: 'always'
          } });
        } catch (error) {
          result.automationError = safeText(error.message);
        }
        return store.recordEggProject(id, result);
      }
      if (kind === 'agent') {
        requireCatalogSkills(selectedSkills(plan.skills), availableSkills);
        return await created({ name, description, provider: choice(plan, 'provider', agents, true) || studioCreation.agent.defaultProvider,
          execution: plannedExecution(plan, scheduledTask || description),
          cli: choice(plan, 'cli', executionClis, true) });
      }
      if (!Array.isArray(plan.steps) || plan.steps.length < studioCreation.workflow.minimumGeneratedSteps)
        throw failure(422, '请描述至少一个工作流节点。');
      if (plan.steps.length > studioLimits.references)
        throw failure(422, '工作流最多可引用 ' + studioLimits.references + ' 个 Agent。');
      const known = new Map(availableAgents.map(agent => [agent.id, agent]));
      const steps = plan.steps.map(step => {
        const id = value(object(step), 'id', 80, true);
        const scope = choice(step, 'scope', ['local', 'global'], true);
        const task = value(step, 'instructions', 500, true);
        if (id) {
          if (scope === 'local') throw failure(422, '已有全局引用和新建局部 Agent 只能选择一种');
          if (!known.has(id)) throw failure(422, '工作流引用了未知的 Agent。');
          assertAvailable('agent', id);
          return { id, name: value(step, 'name', studioLimits.name, true), upstream: step.upstream,
            instructions: task };
        }
        const role = value(step, 'description', studioLimits.description);
        requireCatalogSkills(selectedSkills(step.skills), availableSkills);
        return { scope: scope || 'local', name: value(step, 'name', studioLimits.name), description: role, instructions: task,
          upstream: step.upstream, execution: plannedExecution(step, role),
          provider: choice(step, 'provider', agents, true) || studioCreation.agent.defaultProvider,
          cli: choice(step, 'cli', executionClis, true) || store.defaultAgentCli() };
      });
      return await created({ name, description, steps, target, afterNodeId: plan.afterNodeId });
    } catch (error) {
      if (store.eggTurn(id).state === 'running') store.finishEggTurn(id, error.clarification ? 'clarify' : 'failed', error.status ?? 500,
        error.status ? error.message : '生成失败，请查看工作台运行日志。',
        reviewedSkills.length || cliInvocations.length
          ? { ...(reviewedSkills.length && { reviewedSkills }), ...(cliInvocations.length && { cliInvocations }) }
          : null);
      throw error;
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
    store.assertBotRunnable('agent',agent.id);
    if (agent.builtin) throw failure(400, '请选择普通 Agent，Egg Bot 使用创建入口。');
    const prompt = value(input, 'prompt', studioLimits.prompt, true);
    const profile = agentProfile(agent, autoloop.definitions?.()?.rules, workspace);
    const inputs = manualAgentInputs(profile, input.inputs, prompt);
    const recordPrompt = [prompt || profile.task, Object.keys(inputs).length && JSON.stringify(inputs)].filter(Boolean).join('\n');
    const { existing, run } = store.makeStudioRun(id, agent, recordPrompt, studioProjectId);
    if (existing) return run;
    let state = 'finished', output;
    try {
      const result = await studioText({ agent, profile, inputs, runId: id, prompt: prompt || profile.task,
        checkRunnable: () => store.assertBotRunnable('agent',agent.id),
        cliDirectory: store.cliDirectory(agent.cli), skillsDirectory });
      if (typeof result !== 'string' || !result.trim()) throw new Error('执行 CLI 未返回结果。');
      output = safeText(result.trim());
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

  // Card delete: exports the record (and any bound Autoloop rules) to .local/deleted-bots,
  // then removes those rules through autoloop.removeBotRules and deletes the Bot.
  function cardImpact(kind, id) {
    const impact = store.botImpact(kind, id);
    let rules = [];
    try {
      rules = autoloop.definitions().rules.filter(rule => rule.botKind === kind && rule.botId === id)
        .map(({ name, when, to, prompt, cwd }) => ({ name, when, to, prompt, cwd }));
    } catch (error) { impact.blockers.push('无法读取 Autoloop 规则，不能确认是否绑定：' + safeText(error.message)); }
    return { ...impact, rules };
  }
  function exportDeletedBot(impact) {
    const dir = path.join(dbFile === ':memory:' ? path.join(tmpdir(), 'agent-workbench-deleted-bots') : path.dirname(path.resolve(dbFile)), 'deleted-bots');
    mkdirSync(dir, { recursive: true });
    const { agents: globals, workflows } = store.studio();
    const record = (impact.kind === 'workflow' ? workflows : globals).find(item => item.id === impact.id);
    const file = path.join(dir, impact.kind + '-' + impact.id + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
    writeFileSync(file, JSON.stringify({ exportedAt: new Date().toISOString(), impact, record }, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    return file;
  }
  async function deleteStudioCard(input) {
    const kind = choice(input, 'kind', ['agent', 'workflow']), id = value(input, 'id', 80);
    if (input.confirmed !== true) throw failure(400, '请先确认删除');
    assertAvailable(kind, id);
    const key = kind + '/' + id;
    deletingBots.add(key);
    try {
      const impact = cardImpact(kind, id);
      if (impact.blockers.length) throw Object.assign(failure(409, impact.blockers[0]), { impact });
      if (input.confirmName !== impact.name) throw failure(400, '请完整输入名称后再确认');
      const backup = exportDeletedBot(impact);
      const removedRules = await autoloop.removeBotRules(kind, id);
      return { ...store.deleteStudioBot(kind, id), backup, removedRules };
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

  async function handle(req, res, { mount = '' } = {}) {
    try {
      const actualPort = req.socket.localPort ?? port;
      const permitted = [host + ':' + actualPort, ...(mount ? ['localhost:' + actualPort] : [])];
      if (!permitted.includes(req.headers.host)) throw failure(403, '请使用本机工作台地址');
      const origin = 'http://' + req.headers.host;
      if (req.headers.forwarded || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'])
        throw failure(403, '仅接受本机直连');
      const url = new URL(req.url, origin);
      if (!req.url.startsWith('/') || url.origin !== origin) throw failure(400, '请求地址无效');
      if (mount && !url.pathname.startsWith(mount + '/')) throw failure(404, '页面不存在');
      const key = url.pathname.slice(mount.length), method = req.method;
      // 账户类型由顶栏选择，存在 meta 表的类型清单里；不传或未知时不过滤。
      const group = store.accountGroups().some(item => item.id === req.headers['x-account-group']) ? req.headers['x-account-group'] : undefined;
      if (assets[key] && method === 'GET') {
        const panel = !!mount && key === '/' && url.searchParams.get('panel') === '1';
        let payload = await readFile(path.join(root, 'public', assets[key]));
        if (key === '/') {
          const version = name => createHash('sha256').update(readFileSync(path.join(root, 'public', name))).digest('hex').slice(0, 10);
          payload = payload.toString('utf8')
            .replace(/\.\/style\.css(?:\?[^"']*)?/g, './style.css?v=' + version('style.css'))
            .replace(/\.\/app\.js(?:\?[^"']*)?/g, './app.js?v=' + version('app.js'));
          if (panel) payload = payload.replace('<body>', '<body class="integrated-agent-panel">').replace('<title>Agent 工作台</title>','<title>Agent工作室</title>');
          else if (mount) payload = payload.replace('<body>', '<body class="integrated-agent-entry">').replace('<div class="workspace-tools">',
            '<div class="workspace-tools"><a class="button secondary" href="/p#/prepare">麦田发布</a>');
        }
        return send(res, 200, payload, mime[key], panel);
      }
      if (!key.startsWith('/api/')) throw failure(404, '页面不存在');
      const site = req.headers['sec-fetch-site'];
      if ((site && site !== 'same-origin' && site !== 'none') || (req.headers.origin && req.headers.origin !== origin))
        throw failure(403, '请求来源不匹配');
      if (method === 'GET') {
        if (key === '/api/autoloop' || key.startsWith('/api/autoloop/')) {
          let result = await automations.get(key, url.searchParams);
          if (key === '/api/autoloop') observeAutoloop(result);
          if (group && key === '/api/autoloop') result = scopeAutoloop(result, group);
          if (group && key === '/api/autoloop/runs' && Array.isArray(result.runs)) {
            const owners = ruleOwners();
            result = { ...result, runs: result.runs.filter(run => owners.get(run.rule) === group) };
          }
          return send(res, 200, result);
        }
        if (key === '/api/desk') return send(res, 200, data(group));
        if (key === '/api/cli/zcode/account') return send(res, 200, zcodeAccountInfo());
        if (key === '/api/cli/zcode/login') return send(res, 200, {...zcodeLogin.status(), account:zcodeAccountInfo()});
        if (key === '/api/cli/default') return send(res, 200, { cli: store.defaultAgentCli() });
        if (key === '/api/cli/model-order') return send(res, 200, store.modelOrder());
        if (key === '/api/studio/skills') return send(res, 200, { skills: await skillCatalog(skillsDirectory) });
        if (key === '/api/health') return send(res, 200, { ok: true, service: 'agent-workbench' });
        if (key.startsWith(xReplyLinksPath + '/')) {
          const token = key.slice(xReplyLinksPath.length + 1);
          const link = /^[A-Za-z0-9_-]{22}$/.test(token) && store.findXReplyLink(token);
          if (!link) throw failure(404, '回复链接无效或已过期');
          return send(res, 200, { url: xReplyUrl(link.post_id, link.draft) });
        }
        if (key === '/api/studio/tool-plugins') return send(res, 200, toolPluginStatus());
        if (key === '/api/plugins/clawbot/qr') return send(res, 200, plugins.clawbotQr(), 'image/svg+xml');
        if (plugins.handles(key)) return send(res, 200, plugins.get(req, key, url.searchParams));
        if (key === '/api/studio/egg/history') {
          const before = url.searchParams.get('before');
          if (before !== null && (!/^\d+$/.test(before) || !Number.isSafeInteger(Number(before)) || Number(before) < 1))
            throw failure(400, '创建历史页码无效');
          return send(res, 200, store.eggHistory(Number(before)));
        }
        if (key === '/api/studio/columns') {
          try { return send(res, 200, { columns: JSON.parse(readFileSync(registryFile, 'utf8')) }); }
          catch (error) { return send(res, 200, { columns: {}, error: safeText(error.message) }); }
        }
        if (key === '/api/studio/contract') return send(res, 200, {
          creation: studioCreation, egg: { cli: store.eggCli() }, defaultAgentCli: store.defaultAgentCli(),
          availableAgents: studioCatalog(group), availableWorkflows: workflowCatalog(group),
          availableTools: studioTools(), availableSkills: await skillCatalog(skillsDirectory),
          ...(() => { try { return { rules: loadEggRules() }; } catch (error) { return { rulesError: error.message }; } })()
        });
        const id = url.searchParams.get('id') ?? '';
        if (key === '/api/studio/conversation') return send(res, 200, await conversation.get(url.searchParams.get('kind'), id));
        if (key === '/api/studio/workflow-nodes') return send(res, 200,
          await conversation.nodes(id, url.searchParams.get('run'), url.searchParams.get('node')));
        if (key === '/api/studio/workflow-node-history') return send(res, 200,
          await conversation.nodeHistory(id, url.searchParams.get('node'), url.searchParams.get('cursor')));
        if (key === '/api/studio/run') return send(res, 200, { run: store.latestStudioRun(id) });
        if (key === '/api/query') return send(res, 200, store.getQuery(id));
        if (key === '/api/timeline') return send(res, 200, store.timeline(id));
        if (key === '/api/dispatch') return send(res, 200, store.readDispatch(id));
      }
      if (method !== 'POST') throw failure(404, '接口不存在');
      const cliReport = ['/api/reports', '/api/reports/answer/read'].includes(key)
        && !site && !req.headers.origin && (req.headers['x-agent-workbench-local'] === '1' || req.headers['x-yiwen-local'] === '1');
      if (!cliReport && req.headers.origin !== origin) throw failure(403, '请从工作台提交');
      const input = await body(req, key === '/api/studio/workflows' ? 1024 * 1024 : 48 * 1024);
      if (key === xReplyLinksPath) {
        const postId = value(input, 'postId', 20);
        if (!/^[1-9][0-9]{0,19}$/.test(postId)) throw failure(400, 'X 帖子或评论 ID 格式无效');
        const draft = value(input, 'draft', 1000);
        return send(res, 200, { url: xReplyUrl(postId, draft) });
      }
      if (plugins.handles(key)) return send(res, 200, plugins.post(req, key, input));
      if (key === '/api/studio/columns') {
        // 栏目登记直接可改：账号、栏目、时点、模式、能力开关都在这里，不用手改 JSON。
        const file = registryFile;
        const columns = input.columns;
        if (!columns || typeof columns !== 'object' || Array.isArray(columns)) throw failure(400, 'columns 需要是对象');
        for (const [workflowId, entry] of Object.entries(columns)) {
          if (!entry || typeof entry !== 'object') throw failure(400, '栏目登记格式不对：' + workflowId);
          if (!Array.isArray(entry.times) || !entry.times.every(time => /^\d{1,2}:\d{2}$/.test(time)))
            throw failure(400, '时点要写成 08:30 这样的格式：' + workflowId);
          if (!['draft', 'publish'].includes(entry.mode)) throw failure(400, 'mode 只能是 draft 或 publish：' + workflowId);
        }
        writeFileSync(file, JSON.stringify(columns, null, 2) + '\n');
        return send(res, 200, { columns });
      }
      if (key === '/api/studio/column-library') {
        // 栏目库增删改：新建和改名改说明走麦田自己的接口（同名只在同一账户类型内不允许），删除按名字+类型。
        const action = choice(input, 'action', ['create', 'edit', 'delete']);
        const owner = group || DEFAULT_GROUP;
        if (action === 'delete') {
          const name = value(input, 'name', 40);
          store.deletePublishColumn(name, owner);
          return send(res, 200, { ok: true, deleted: name });
        }
        const name = value(input, 'name', 40), description = value(input, 'description', 500, true);
        const maitianOrigin = process.env.MAITIAN_ORIGIN || 'http://127.0.0.1:8787';
        const response = await fetch(maitianOrigin + '/api/prep/columns?group=' + encodeURIComponent(owner), { method: 'POST', headers: {
          Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({ type: action, id: input.id, revision: input.revision, input: { name, description } }) });
        const made = await response.json();
        if (!response.ok || made.ok === false) throw failure(response.status === 409 ? 409 : 400, made.error ?? '麦田拒绝了这次栏目修改');
        if (action === 'edit' && input.previousName && input.previousName !== made.column.name)
          registryFollows(store, store.followColumnRename(input.previousName, made.column.name, owner), registryFile);
        return send(res, 200, made);
      }
      if (key === '/api/studio/conversation') return send(res, 202, await conversation.send(input));
      if (key === '/api/studio/workflow-run') return send(res, 202, await conversation.runWorkflow(input));
      if (key === '/api/studio/workflow-node-run') return send(res, 200, await conversation.testNode(input));
      if (key === '/api/studio/workflow-node-receipt') return send(res, 200, await conversation.verifyNode(input));
      if (key.startsWith('/api/autoloop/')) return send(res, 200, await automations.post(key, input));
      if (key === '/api/sync') {
        await refresh();
        return send(res, 200, data(group));
      }
      if (key === '/api/query') {
        const question = value(input, 'question', 300);
        const projectId = value(input, 'projectId', 80, true) || null;
        if (projectId) store.assertProject(projectId);
        const workflowId = value(input, 'workflowId', 80, true);
        const workflow = workflowId ? store.studioWorkflow(workflowId) : null;
        const agent = workflow ? null : choice(input, 'agent', agents, true);
        const providers = workflow ? [...new Set(workflow.agentNodes.map(node => node.provider))] : null;
        if (providers && !providers.length) throw failure(400, '请先在画布添加 Agent 节点');
        const sourceUpdates = await refresh({ includeUpdates: true, projectId, agent, providers });
        const snapshot = data(group);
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
        const previous = id ? store.studioAgent(id) : null;
        const added = selectedSkills(input.execution?.skills, previous?.execution.skills);
        if (added.length) await requireReadableSkills(added, skillsDirectory);
        if (id) assertAvailable('agent', id);
        const saved = store.saveStudioAgent({
          id, name: value(input, 'name', studioLimits.name), provider: choice(input, 'provider', agents),
          cli: choice(input, 'cli', executionClis, true),
          model: input.model !== undefined ? modelName(input, 'model') : undefined,
          description: value(input, 'description', studioLimits.description, true), execution: input.execution, accountGroup: group,
          category: input.category === undefined ? undefined : value(input, 'category', 60, true)
        });
        if (id) {
          // Scheduled skill runs use the same runner that reads the Agent definition on each run.
          const executable = eggSettings().choices.find(option => option.id === saved.cli)?.executable;
          const workflowCommand = dbFile !== ':memory:' && (isBackgroundCli(saved.cli) || saved.execution.toolId || saved.execution.skills?.length)
            ? workflowCommandFor(saved.id, 'agent') : undefined;
          try { await autoloop.syncBotAgent?.({ kind: 'agent', bot: saved, executable, workflowCommand }); }
          catch (error) {
            if (isBackgroundCli(saved.cli) || saved.execution.skills !== undefined) saved.automationError = safeText(error.message);
          }
        }
        return send(res, id ? 200 : 201, saved);
      }
      if (key === '/api/studio/run') return send(res, 201, await executeStudioAgent(input));
      if (key === '/api/studio/delete') return send(res, 200, await deleteStudioBot(input));
      if (key === '/api/studio/pause') {
        const kind=choice(input,'kind',['agent','workflow']),id=value(input,'id',80);
        if(typeof input.paused!=='boolean')throw failure(400,'请指定暂停或恢复');
        assertAvailable(kind,id);
        if (automations.isSavingRule(kind,id)) throw failure(409,'正在保存定时规则，请稍后重试');
        const changed = await changeBotPause(kind,id,input.paused);
        if (changed.rules) observeAutoloop(await autoloop.status());
        return send(res,200,changed);
      }
      if (key === '/api/studio/delete-preview') return send(res, 200, cardImpact(choice(input, 'kind', ['agent', 'workflow']), value(input, 'id', 80)));
      if (key === '/api/studio/delete-card') return send(res, 200, await deleteStudioCard(input));
      if (key === '/api/studio/egg') {
        const result = await createWithEgg(input, group);
        return send(res, result.kind === 'answer' || result.change === 'revise' ? 200 : 201, result);
      }
      if (key === '/api/studio/egg/settings') {
        const { choices } = eggSettings();
        const cli = choice(input, 'cli', choices.map(option => option.id));
        if (!choices.find(option => option.id === cli).available) throw failure(409, '本机未找到该 CLI。');
        const previousCli = store.eggCli();
        store.setEggCli(cli);
        if (input.model !== undefined) store.setEggModel(modelName(input, 'model'));
        else if (cli !== previousCli) store.setEggModel(store.cliModel(cli));
        return send(res, 200, eggSettings());
      }
      if (key === '/api/cli/login') {
        const cli=choice(input,'cli',['codex','claude','codebuddy','agy','grok']);
        const option=eggSettings().choices.find(c=>c.id===cli);
        if(!option?.executable) throw failure(409,'请先安装该 CLI 或设置目录');
        return send(res,200,await launchInteractiveLogin(cli,option.executable));
      }
      if (key === '/api/cli/zcode/login') {
        if (input.action === 'cancel') return send(res,200,zcodeLogin.cancel());
        if (input.action !== 'start') throw failure(400,'请选择登录或取消');
        const region = choice(input,'region',['bigmodel','zai']);
        const program = eggSettings().choices.find(c => c.id === 'zcode')?.executable;
        if (!program) throw failure(409,'未找到智谱 CLI，请先设置安装目录');
        return send(res,200,zcodeLogin.start(program,region));
      }
      if (key === '/api/cli/model' || key === '/api/cli/all') {
        const cli = choice(input, 'cli', executionClis);
        const option = eggSettings().choices.find(c => c.id === cli);
        if (!option) throw failure(400,'未接入该 CLI');
        const modelOnly=key==='/api/cli/model', targetModel=modelOnly?modelName(input,'model'):store.cliModel(cli);
        if(modelOnly && (!targetModel || !option.models?.includes(targetModel)))throw failure(400,'该模型不在此 CLI 的模型列表中，请刷新后重试');
        if (!modelOnly && !option.available && input.allowMissing !== true) throw failure(409, '本机未找到所选 CLI，请确认安装前无法执行任务');
        const list = () => store.studio().agents.filter(a => !a.builtin);
        const agentsBefore = list();
        const entries = agentsBefore.filter(a => modelOnly ? a.cli===cli && a.model!==targetModel : a.cli !== cli).map(a => ({
          bot:{...a, cli, model:targetModel}, executable:option.executable,
          workflowCommand:dbFile !== ':memory:' && (!option.available || isBackgroundCli(cli) || a.execution.toolId || a.execution.skills?.length)
            ? workflowCommandFor(a.id,'agent') : undefined
        }));
        const commit = () => {
          if (JSON.stringify(agentsBefore) !== JSON.stringify(list())) throw failure(409,'Agent 刚刚发生变化，请重试');
          return modelOnly ? store.applyCliModel(cli,targetModel) : store.switchAllAgentClis(cli);
        };
        return send(res,200,await autoloop.switchAgentRunners(entries, commit));
      }
      if (key === '/api/cli/default') {
        const cli = choice(input, 'cli', executionClis);
        store.setDefaultAgentCli(cli);
        return send(res, 200, { cli });
      }
      if (key === '/api/cli/model-order') {
        const { minimum, models } = input;
        if (!Number.isInteger(minimum) || minimum < 1 || minimum > 100)
          throw failure(400, '最低额度须是 1 到 100 的整数百分比');
        if (!Array.isArray(models) || !models.length || models.length > 30)
          throw failure(400, '请保留 1 到 30 个排序模型');
        const candidates = models.map(item => {
          object(item);
          return { cli: choice(item, 'cli', executionClis), model: modelName(item, 'model') };
        });
        if (new Set(candidates.map(({ cli, model }) => cli + '/' + model)).size !== candidates.length)
          throw failure(400, '排序中有重复的 CLI 和模型');
        const order = { minimum, models: candidates };
        store.setModelOrder(order);
        return send(res, 200, order);
      }
      if (key === '/api/cli/quota') {
        const cli = choice(input, 'cli', ['agy', 'codex', 'grok', 'zcode']);
        const executable = eggSettings().choices.find(option => option.id === cli)?.executable;
        try {
          return send(res, 200, await cliQuota(cli, executable));
        } catch (error) { throw failure(409, error.message || '额度查询失败'); }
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
      if (key === '/api/studio/workflows/localize') {
        return send(res, 200, moveAgentIntoNode(input));
      }
      if (key === '/api/studio/workflows') {
        const id = value(input, 'id', 80, true);
        if (id) assertAvailable('workflow', id);
        const options = { id, name: value(input, 'name', studioLimits.name), description: value(input, 'description', studioLimits.description, true), accountGroup: group,
          category: input.category === undefined ? undefined : value(input, 'category', 60, true) };
        if (input.graph !== undefined) {
          // Editors without binding controls send bare { from, to } edges; keep what the saved graph already has.
          options.lenientBindings = Array.isArray(input.graph?.edges) && input.graph.edges.some(edge => edge && edge.bindings === undefined);
          let incoming = input.graph, saved;
          if (id) {
            try { saved = store.studioWorkflow(id).graph; } catch { saved = null; }
            incoming = preserveGraphDetails(incoming, saved, {replaceEdges:input.edgeMode === 'replace'});
          }
          try { options.graph = validateWorkflowGraph(incoming, safeText, store.defaultAgentCli()); }
          catch (error) { throw failure(400, error.message); }
          const previous = new Map(saved?.nodes.map(node => [node.id, node.localAgent?.execution?.skills]));
          const added = options.graph.nodes.flatMap(node => selectedSkills(node.localAgent?.execution?.skills, previous.get(node.id)));
          if (added.length) await requireReadableSkills(added, skillsDirectory);
          if (id) assertAvailable('workflow', id);
          options.shareNodes = input.shareNodes;
          for (const node of options.graph.nodes) {
            if (node.scope === 'local') continue;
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
        const savedFlow = store.saveStudioWorkflow(options);
        registryFollows(store, [savedFlow.id], registryFile);
        if (id && dbFile !== ':memory:') {
          const workflowCommand = workflowCommandFor(savedFlow.id);
          await autoloop.syncBotAgent?.({ kind: 'workflow', bot: savedFlow, workflowCommand }).catch(() => {});
        }
        return send(res, id ? 200 : 201, savedFlow);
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
      if (!res.headersSent) send(res, status, { error: status === 500 ? '处理失败，请查看本机运行日志' : error.message, ...(error.usedBy ? { usedBy: error.usedBy } : {}), ...(error.impact ? { impact: error.impact } : {}) });
    }
  }
  function activate(listener, { background = true } = {}) {
    activeListener = listener;
    listener.once('close', () => zcodeLogin.cancel());
    listener.once('close', () => { clearInterval(autoloopTimer); plugins.close(); store.close(); });
    if (!background) return;
    store.recoverDispatches();
    store.recoverStudioRuns(studioProjectId);
    store.recoverChatTurns();
    store.recoverEggTurns();
    listEggClis(cliDirectories());
    let rules;
    try { rules = autoloop.definitions?.()?.rules; }
    catch { console.error('未能读取定时规则，本次启动跳过旧 Agent 预设迁移。'); }
    if (rules?.length) store.importAgentPresets(rules);
    applyPendingAgentMove();
    autoloopTimer = setInterval(syncAutoloopReports, 12000).unref();
    if (resumeClawbot) plugins.resumeClawbot();
  }
  const server = createServer(handle);
  return { server, handle, activate, listen: () => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      try {
        activate(server);
        resolve('http://' + host + ':' + server.address().port);
      } catch (error) {
        server.close();
        reject(error);
      }
    });
  }) };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  throw Error('请用 npm start 和合并配置启动唯一工作台');
}
