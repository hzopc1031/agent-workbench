import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { loadEggRules } from './egg-rules.mjs';
import { requiredInputNames } from './studio-tool-catalog.mjs';
import { agentDefinition, assertOutputFieldRules, assertToolInputSources, fillDefaultBindings, linearWorkflow, validateWorkflowGraph } from './workflow-graph.mjs';
import { executionClis } from './cli-types.mjs';

const now = () => new Date().toISOString();
export const digest = text => createHash('sha256').update(text).digest('hex');
export const projectKey = cwd => {
  const windows = path.win32.isAbsolute(cwd) && /^[a-z]:|^\\\\/i.test(cwd);
  const key = windows ? path.win32.resolve(cwd).toLowerCase() : path.resolve(cwd);
  return digest(key).slice(0, 24);
};

export const agents = ['codex', 'dsh', 'grok'];
export { executionClis };
const cliChoicesSql = executionClis.map(cli => "'" + cli + "'").join(',');
export const taskStates = ['pending', 'running', 'blocked', 'review', 'done'];
export const reportKinds = ['stage', 'blocked', 'decision', 'finished'];
const eggBotId = 'system-egg-bot';
// 账户类型的默认值；类型清单由麦田写进同一个库的 meta 表。
export const DEFAULT_GROUP = 'ai';
const eggDescription = '告诉 Egg Bot 你想达到什么结果。它能回答问题、查阅本机技能、创建 Bot，也能接着调整已有 Agent 或工作流。';
export function failure(status, text) { return Object.assign(new Error(text), { status }); }

export function safeText(raw) {
  return String(raw).replace(/Bearer\s+[^\s]+|\b(?:sk[-_]|github_pat_|gh[pousr]_)[A-Za-z0-9_-]{20,}/g, '[已隐藏]');
}

export function openStore(file, { readOnly = false } = {}) {
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: true, readOnly });
  if (!readOnly) {
    const legacyTasks = db.prepare("PRAGMA table_info('tasks')").all();
    const agentTasks = db.prepare("PRAGMA table_info('agent_tasks')").all();
    if (!agentTasks.length && legacyTasks.some(column => column.name === 'project_id'))
      db.exec('ALTER TABLE tasks RENAME TO agent_tasks');
  }
  const q = sql => db.prepare(sql);
  if (!readOnly) {
    db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, cwd TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS links (
      project_id TEXT NOT NULL REFERENCES projects(id), agent TEXT NOT NULL,
      external_id TEXT NOT NULL, title TEXT NOT NULL, observed_at TEXT, checked_at TEXT NOT NULL,
      PRIMARY KEY (project_id, agent, external_id)
    );
    CREATE TABLE IF NOT EXISTS agent_tasks (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
      agent TEXT, title TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
      agent TEXT NOT NULL, task_id TEXT REFERENCES agent_tasks(id), run_id TEXT NOT NULL,
      external_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      source_at TEXT NOT NULL, received_at TEXT NOT NULL, read_at TEXT,
      UNIQUE (agent, external_id)
    );
    CREATE TABLE IF NOT EXISTS queries (
      id TEXT PRIMARY KEY, input TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS answers (
      report_id TEXT PRIMARY KEY REFERENCES reports(id),
      body TEXT NOT NULL, answered_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS dispatches (
      id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, action TEXT NOT NULL,
      title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS targets (
      dispatch_id TEXT NOT NULL REFERENCES dispatches(id), project_id TEXT NOT NULL REFERENCES projects(id),
      external_id TEXT NOT NULL DEFAULT '', state TEXT NOT NULL, receipt TEXT, task_id TEXT REFERENCES agent_tasks(id),
      PRIMARY KEY (dispatch_id, project_id)
    );
    CREATE TABLE IF NOT EXISTS source_checks (
      agent TEXT PRIMARY KEY, data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS studio_agents (
      id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      provider TEXT NOT NULL, description TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS studio_workflows (
      id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      description TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_agents (
      workflow_id TEXT NOT NULL REFERENCES studio_workflows(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL REFERENCES studio_agents(id) ON DELETE RESTRICT,
      position INTEGER NOT NULL, PRIMARY KEY (workflow_id, agent_id), UNIQUE (workflow_id, position)
    );
    CREATE TABLE IF NOT EXISTS workflow_graphs (
      workflow_id TEXT PRIMARY KEY REFERENCES studio_workflows(id) ON DELETE CASCADE, definition TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_run_nodes (
      workflow_id TEXT NOT NULL, run_id TEXT NOT NULL, nodes TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (workflow_id, run_id)
    );
    CREATE TABLE IF NOT EXISTS studio_pins (
      agent_id TEXT UNIQUE REFERENCES studio_agents(id) ON DELETE CASCADE,
      workflow_id TEXT UNIQUE REFERENCES studio_workflows(id) ON DELETE CASCADE,
      pinned_at TEXT NOT NULL, CHECK ((agent_id IS NULL) <> (workflow_id IS NULL))
    );
    CREATE TABLE IF NOT EXISTS studio_settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS x_reply_links (
      token TEXT PRIMARY KEY, post_id TEXT NOT NULL, draft TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS studio_egg_turns (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, reply_to TEXT REFERENCES studio_egg_turns(id),
      cli TEXT NOT NULL, prompt TEXT NOT NULL, state TEXT NOT NULL, reply TEXT NOT NULL DEFAULT '',
      status INTEGER NOT NULL, result TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS studio_agent_cli (
      agent_id TEXT PRIMARY KEY REFERENCES studio_agents(id) ON DELETE CASCADE,
      cli TEXT NOT NULL CHECK(cli IN (${cliChoicesSql}))
    );
    CREATE TABLE IF NOT EXISTS studio_agent_model (
      agent_id TEXT PRIMARY KEY REFERENCES studio_agents(id) ON DELETE CASCADE,
      model TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS studio_agent_runs (
      id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES studio_agents(id),
      agent_name TEXT NOT NULL, cli TEXT NOT NULL, prompt TEXT NOT NULL,
      state TEXT NOT NULL, output TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS studio_deleted_agents (
      agent_id TEXT PRIMARY KEY REFERENCES studio_agents(id),
      original_name TEXT NOT NULL, deleted_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS studio_chat_turns (
      id TEXT PRIMARY KEY, bot_kind TEXT NOT NULL, bot_id TEXT NOT NULL, cli TEXT NOT NULL,
      prompt TEXT NOT NULL, state TEXT NOT NULL, output TEXT NOT NULL DEFAULT '', session_id TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS studio_chat_history ON studio_chat_turns(bot_kind, bot_id, created_at);
    CREATE TABLE IF NOT EXISTS studio_chat_automation (
      bot_kind TEXT NOT NULL, bot_id TEXT NOT NULL, id TEXT NOT NULL, at TEXT NOT NULL,
      state TEXT NOT NULL, label TEXT NOT NULL, text TEXT NOT NULL, summary_only INTEGER NOT NULL, error TEXT NOT NULL,
      PRIMARY KEY (bot_kind, bot_id, id)
    );
    CREATE INDEX IF NOT EXISTS studio_agent_run_history ON studio_agent_runs(agent_id, created_at);
    CREATE INDEX IF NOT EXISTS reports_group ON reports(project_id, agent, run_id, kind, received_at);
    CREATE INDEX IF NOT EXISTS tasks_project ON agent_tasks(project_id, updated_at);
  `);
    q('DELETE FROM x_reply_links WHERE expires_at<=?').run(Date.now());
    if (!q("PRAGMA table_info(studio_chat_turns)").all().some(column => column.name === 'invocation'))
      db.exec('ALTER TABLE studio_chat_turns ADD COLUMN invocation TEXT');
    const cliTableSql = q("SELECT sql FROM sqlite_master WHERE type='table' AND name='studio_agent_cli'").get()?.sql ?? '';
    if (cliTableSql && (executionClis.some(cli => !cliTableSql.includes("'" + cli + "'")) || cliTableSql.includes("'gemini'"))) {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE studio_agent_cli_v2 (
          agent_id TEXT PRIMARY KEY REFERENCES studio_agents(id) ON DELETE CASCADE,
          cli TEXT NOT NULL CHECK(cli IN (${cliChoicesSql}))
        );
        INSERT INTO studio_agent_cli_v2(agent_id, cli)
          SELECT agent_id, CASE WHEN cli='gemini' THEN 'agy' ELSE cli END FROM studio_agent_cli;
        DROP TABLE studio_agent_cli;
        ALTER TABLE studio_agent_cli_v2 RENAME TO studio_agent_cli;
        UPDATE studio_settings SET value='agy' WHERE key='egg_cli' AND value='gemini';
        DELETE FROM studio_settings WHERE key='cli_directory/gemini';
        COMMIT;
      `);
    }
    q('INSERT OR IGNORE INTO studio_agents(id,name,provider,description,updated_at) VALUES (?,?,?,?,?)')
      .run(eggBotId, 'Egg Bot', 'codex', eggDescription, now());
    q('UPDATE studio_agents SET description=? WHERE id=? AND description IN (?,?,?)')
      .run(eggDescription, eggBotId, '工作室内置的全局 Agent，可供工作流引用。默认读取 Codex 的记录。',
        '描述你想要的 Agent 或工作流，Egg Bot 会生成并保存到工作室。',
        '告诉 Egg Bot 你想做什么。它会查找工作室里的 Agent、工作流、工具和本机技能，创建 Bot，也能给已有工作流接上新步骤。');
  }
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function recoverDispatches() {
    q("UPDATE targets SET state='unknown',receipt='服务中断，提交结果需核实。' WHERE state='sending'").run();
    q("UPDATE targets SET state='failed',receipt='服务中断，未开始提交。' WHERE state='waiting'").run();
  }

  function project({ cwd, name }) {
    const id = projectKey(cwd);
    q('INSERT OR IGNORE INTO projects(id,name,cwd) VALUES (?,?,?)').run(id, name, cwd);
    return id;
  }

  function saveSource(snapshot) {
    tx(() => {
      q('INSERT INTO source_checks VALUES (?,?) ON CONFLICT(agent) DO UPDATE SET data=excluded.data')
        .run(snapshot.agent, JSON.stringify(snapshot.check));
      if (!snapshot.projects) return;
      if (!snapshot.preserveLinks) q('DELETE FROM links WHERE agent=?').run(snapshot.agent);
      const insert = q('INSERT OR REPLACE INTO links VALUES (?,?,?,?,?,?)');
      for (const item of snapshot.projects) {
        const id = project(item);
        for (const link of item.links ?? []) {
          insert.run(id, snapshot.agent, link.id, link.title, link.at ?? null, snapshot.check.checkedAt);
        }
      }
    });
  }

  function sources() {
    const byAgent = new Map(q('SELECT * FROM source_checks').all().map(r => [r.agent, JSON.parse(r.data)]));
    return agents.map(agent => ({ agent, ...(byAgent.get(agent) ?? { state: 'unavailable', note: '尚未采集' }) }));
  }

  function projects() {
    const index = new Map();
    for (const link of q('SELECT * FROM links ORDER BY observed_at DESC').all()) {
      if (!index.has(link.project_id)) index.set(link.project_id, []);
      index.get(link.project_id).push(link);
    }
    return q('SELECT * FROM projects ORDER BY name COLLATE NOCASE').all()
      .map(p => ({ ...p, links: index.get(p.id) ?? [] }));
  }

  function assertProject(id) {
    const row = q('SELECT * FROM projects WHERE id=?').get(id);
    if (!row) throw failure(404, '项目未登记');
    return row;
  }

  function task({ projectId, agent = null, title, body = '', state = 'pending' }) {
    assertProject(projectId);
    const id = randomUUID(), at = now();
    q('INSERT INTO agent_tasks VALUES (?,?,?,?,?,?,?,?)').run(id, projectId, agent, title, body, state, at, at);
    return q('SELECT * FROM agent_tasks WHERE id=?').get(id);
  }

  function updateTask(id, state) {
    if (!q('UPDATE agent_tasks SET state=?,updated_at=? WHERE id=?').run(state, now(), id).changes)
      throw failure(404, '任务不存在');
    return q('SELECT * FROM agent_tasks WHERE id=?').get(id);
  }

  function addReport({ projectId, agent, taskId = null, runId, eventId, kind, title, body, at }) {
    assertProject(projectId);
    if (taskId && !q('SELECT 1 FROM agent_tasks WHERE id=? AND project_id=?').get(taskId, projectId))
      throw failure(400, '任务与项目不匹配');
    const prior = q('SELECT * FROM reports WHERE agent=? AND external_id=?').get(agent, eventId);
    if (prior) {
      const same = prior.project_id === projectId && prior.task_id === taskId && prior.run_id === runId
        && prior.kind === kind && prior.title === title && prior.body === body && (!at || prior.source_at === at);
      if (!same) throw failure(409, '同一汇报编号已用于不同内容');
      return prior;
    }
    const id = randomUUID(), received = now();
    q('INSERT INTO reports VALUES (?,?,?,?,?,?,?,?,?,?,?,NULL)')
      .run(id, projectId, agent, taskId, runId, eventId, kind, title, body, at ?? received, received);
    return q('SELECT * FROM reports WHERE id=?').get(id);
  }

  function reportGroups() {
    return q(`
      WITH ranked AS (
        SELECT r.*, p.name AS project, t.title AS task, a.answered_at,
          COUNT(*) OVER (PARTITION BY r.project_id, r.agent, r.run_id, r.kind, CASE WHEN kind='stage' THEN '' ELSE r.id END) AS count,
          ROW_NUMBER() OVER (PARTITION BY r.project_id, r.agent, r.run_id, r.kind, CASE WHEN kind='stage' THEN '' ELSE r.id END
            ORDER BY r.source_at DESC, r.received_at DESC, r.rowid DESC) AS rank
        FROM reports r JOIN projects p ON p.id=r.project_id LEFT JOIN agent_tasks t ON t.id=r.task_id
        LEFT JOIN answers a ON a.report_id=r.id
      )
      SELECT * FROM ranked WHERE rank=1
      ORDER BY CASE WHEN kind='decision' AND answered_at IS NULL THEN 0 ELSE 1 END, source_at DESC, received_at DESC LIMIT 150
    `).all();
  }

  function timeline(id) {
    const r = q('SELECT * FROM reports WHERE id=?').get(id);
    if (!r) throw failure(404, '汇报不存在');
    return q(`SELECT r.*, a.body AS answer, a.answered_at FROM reports r LEFT JOIN answers a ON a.report_id=r.id
      WHERE project_id=? AND agent=? AND run_id=?
      ORDER BY source_at DESC, received_at DESC, r.rowid DESC LIMIT 150`).all(r.project_id, r.agent, r.run_id);
  }

  function answer(id, body) {
    if (!q("SELECT 1 FROM reports WHERE id=? AND kind='decision'").get(id)) throw failure(404, '待决定汇报不存在');
    const prior = q('SELECT * FROM answers WHERE report_id=?').get(id);
    if (prior && prior.body !== body) throw failure(409, '已记录过答复');
    if (prior) return prior;
    const at = now();
    q('INSERT INTO answers VALUES (?,?,?)').run(id, body, at);
    return { report_id: id, body, answered_at: at };
  }

  function findAnswer(agent, eventId) {
    return q(`SELECT a.body, a.answered_at, r.run_id FROM answers a JOIN reports r ON r.id=a.report_id
      WHERE r.agent=? AND r.external_id=?`).get(agent, eventId) ?? null;
  }

  function markRead(id) {
    if (!q('UPDATE reports SET read_at=COALESCE(read_at, ?) WHERE id=?').run(now(), id).changes)
      throw failure(404, '汇报不存在');
  }

  function saveQuery(input, result) {
    const row = { id: randomUUID(), input, result, created_at: now() };
    q('INSERT INTO queries VALUES (?,?,?,?)').run(row.id, input, JSON.stringify(result), row.created_at);
    return row;
  }

  function getQuery(id) {
    const row = q('SELECT * FROM queries WHERE id=?').get(id);
    if (!row) throw failure(404, '查询不存在');
    return { ...row, result: JSON.parse(row.result) };
  }

  function readDispatch(id) {
    const row = q('SELECT id,action,title,created_at FROM dispatches WHERE id=?').get(id);
    if (!row) throw failure(404, '下发记录不存在');
    const targets = q(`SELECT t.*,p.name AS project FROM targets t JOIN projects p ON p.id=t.project_id
      WHERE t.dispatch_id=? ORDER BY p.name`).all(id);
    return { ...row, targets };
  }

  function makeDispatch({ id, action, title, body, targets }) {
    const fingerprint = digest(JSON.stringify([action, title, body, targets]));
    return tx(() => {
      const prior = q('SELECT fingerprint FROM dispatches WHERE id=?').get(id);
      if (prior) {
        if (prior.fingerprint !== fingerprint) throw failure(409, '同一下发编号已用于不同内容');
        return { existing: true, dispatch: readDispatch(id) };
      }
      q('INSERT INTO dispatches VALUES (?,?,?,?,?,?)').run(id, fingerprint, action, title, body, now());
      for (const target of targets) {
        assertProject(target.projectId);
        if (action === 'notify' && !q("SELECT 1 FROM links WHERE project_id=? AND agent='codex' AND external_id=?")
          .get(target.projectId, target.threadId)) throw failure(400, '所选原会话不属于目标项目，请先同步');
        const item = action === 'plan' ? task({ projectId: target.projectId, title, body }) : null;
        q('INSERT INTO targets VALUES (?,?,?,?,?,?)').run(id, target.projectId, target.threadId ?? '',
          item ? 'planned' : 'waiting', null, item?.id ?? null);
      }
      return { existing: false, dispatch: readDispatch(id) };
    });
  }

  function setTarget(id, projectId, state, receipt = null) {
    q('UPDATE targets SET state=?,receipt=? WHERE dispatch_id=? AND project_id=?').run(state, receipt, id, projectId);
  }

  const selectedCli = "COALESCE(c.cli, CASE WHEN a.provider='dsh' THEN 'dsh' ELSE 'codex' END) AS cli, COALESCE(m.model, '') AS model";
  const cliModel = cli => studioSetting('cli_model/'+cli) || '';
  const modelOrder = () => {
    const saved = studioSetting('cli_model_order');
    if (saved) return JSON.parse(saved);
    const cli = studioSetting('default_agent_cli') ?? 'codex';
    return { minimum: 10, models: [{ cli, model: cliModel(cli) }] };
  };
  const defaultAgentCli = () => modelOrder().models[0].cli;
  const newAgentModel = cli => {
    const first = modelOrder().models[0];
    return first.cli === cli ? first.model : cliModel(cli);
  };
  const setModelOrder = order => setStudioSetting('cli_model_order', JSON.stringify(order));
  const botPause = (kind,id) => JSON.parse(studioSetting('bot_pause/'+kind+'/'+id) ?? 'null');
  function setBotPause(kind,id,state) {
    if (kind==='workflow') studioWorkflow(id); else if (kind==='agent') studioAgent(id); else throw failure(400,'未知 Bot 类型');
    setStudioSetting('bot_pause/'+kind+'/'+id,JSON.stringify(state));
  }
  function assertBotRunnable(kind,id) {
    if (botPause(kind,id)) throw failure(409,'任务已暂停，请先在工作室恢复');
  }
  function pauseFlags(kind,id) {
    const pause = botPause(kind,id);
    return pause ? {paused:true, ...(pause.pending && {pausePending:true})} : {};
  }
  // 没记录归属的 Agent 和工作流归 AI类（默认类型）。
  const studioAgentRow = agent => ({ ...agent, ...pauseFlags('agent',agent.id), scope: 'global', builtin: agent.id === eggBotId,
    account_group: studioSetting('account_group/agent/' + agent.id) ?? DEFAULT_GROUP,
    category: studioSetting('category/agent/' + agent.id) ?? '',
    execution: agentDefinition(JSON.parse(studioSetting('agent_execution/' + agent.id) ?? '{}'), { allowUnavailableTool: true }),
    presetContext: JSON.parse(studioSetting('agent_context/' + agent.id) ?? 'null') });

  function importAgentPresets(rules) {
    tx(() => {
      for (const agent of studioAgents()) {
        const bound = rules.filter(item => item.botKind === 'agent' && item.botId === agent.id);
        if (!bound.length || agent.builtin || agent.presetContext) continue;
        if (new Set(bound.map(({ cwd, prompt, skill }) => JSON.stringify([cwd, prompt, skill]))).size !== 1) continue;
        const { cwd, prompt, skill } = bound[0];
        if (!agent.execution.task && prompt) setStudioSetting('agent_execution/' + agent.id,
          JSON.stringify({ ...agent.execution, task: safeText(prompt) }));
        setStudioSetting('agent_context/' + agent.id, JSON.stringify({ cwd, skill }));
      }
    });
  }

  function studioAgent(id) {
    const agent = q(`SELECT a.*, ${selectedCli} FROM studio_agents a
      LEFT JOIN studio_agent_cli c ON c.agent_id=a.id
      LEFT JOIN studio_agent_model m ON m.agent_id=a.id
      WHERE a.id=? AND NOT EXISTS (SELECT 1 FROM studio_deleted_agents d WHERE d.agent_id=a.id)`).get(id);
    if (!agent) throw failure(404, '全局 Agent 不存在');
    return studioAgentRow(agent);
  }

  function studioAgents(group) {
    return q(`SELECT a.*, ${selectedCli}, p.pinned_at, COUNT(w.workflow_id) AS reference_count
      FROM studio_agents a LEFT JOIN workflow_agents w ON w.agent_id=a.id
      LEFT JOIN studio_agent_cli c ON c.agent_id=a.id
      LEFT JOIN studio_agent_model m ON m.agent_id=a.id
      LEFT JOIN studio_pins p ON p.agent_id=a.id
      WHERE NOT EXISTS (SELECT 1 FROM studio_deleted_agents d WHERE d.agent_id=a.id) GROUP BY a.id ORDER BY a.name`).all()
      .map(studioAgentRow).filter(agent => !group || agent.builtin || agent.account_group === group);
  }

  function writeStudioAgent({ id, name, provider, description, cli, model, execution, accountGroup, category }) {
    const previous = id ? studioAgent(id) : null;
    if (!previous && !model) model=newAgentModel(cli || defaultAgentCli());
    const duplicate = q('SELECT id FROM studio_agents WHERE name=?').get(name);
    if (duplicate && duplicate.id !== id) throw failure(409, '已存在同名 Agent：' + name);
    const key = id || randomUUID();
    q(`INSERT INTO studio_agents VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,provider=excluded.provider,
       description=excluded.description,updated_at=excluded.updated_at`).run(key, name, provider, description, now());
    if (!previous && accountGroup) setStudioSetting('account_group/agent/' + key, accountGroup);
    if (category !== undefined) setStudioSetting('category/agent/' + key, category);
    q(`INSERT INTO studio_agent_cli VALUES (?,?) ON CONFLICT(agent_id)
      DO UPDATE SET cli=excluded.cli`).run(key, cli || previous?.cli || defaultAgentCli());
    if (model !== undefined) {
      if (model) q(`INSERT INTO studio_agent_model VALUES (?,?) ON CONFLICT(agent_id)
        DO UPDATE SET model=excluded.model`).run(key, model);
      else q('DELETE FROM studio_agent_model WHERE agent_id=?').run(key);
    }
    if (execution !== undefined) {
      let definition;
      try { definition = agentDefinition(execution); } catch (error) { throw failure(400, error.message); }
      if (definition.skills === undefined && previous?.execution.skills !== undefined) definition.skills = previous.execution.skills;
      definition.task = safeText(definition.task);
      setStudioSetting('agent_execution/' + key, JSON.stringify(definition));
    }
    return studioAgent(key);
  }

  function withAgentRefs(workflow) {
    const globals = q(`SELECT a.*, ${selectedCli} FROM workflow_agents wa JOIN studio_agents a ON a.id=wa.agent_id
      LEFT JOIN studio_agent_cli c ON c.agent_id=a.id
      LEFT JOIN studio_agent_model m ON m.agent_id=a.id WHERE wa.workflow_id=? ORDER BY wa.position`).all(workflow.id)
      .map(studioAgentRow);
    const saved = q('SELECT definition FROM workflow_graphs WHERE workflow_id=?').get(workflow.id);
    const graph = saved ? JSON.parse(saved.definition) : linearWorkflow(globals.map(agent => agent.id));
    // The shared editor titles a node by node.name; local nodes carry their name on localAgent.
    for (const node of graph.nodes) if (node.scope === 'local' && !node.name && node.localAgent?.name) node.name = String(node.localAgent.name).slice(0, 100);
    const byId = new Map(globals.map(agent => [agent.id, agent]));
    const definitions = new Map();
    for (const node of graph.nodes) {
      const agent = node.scope === 'local' ? { ...node.localAgent, id: node.agentId, scope: 'local' } : byId.get(node.agentId);
      if (agent) definitions.set(agent.id, agent);
    }
    return { ...workflow, ...pauseFlags('workflow',workflow.id), account_group: studioSetting('account_group/workflow/' + workflow.id) ?? DEFAULT_GROUP,
      category: studioSetting('category/workflow/' + workflow.id) ?? '',
      agentNodes: [...definitions.values()], graph };
  }

  function latestStudioRun(agentId) {
    studioAgent(agentId);
    return q('SELECT * FROM studio_agent_runs WHERE agent_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1').get(agentId) ?? null;
  }

  function chatTurns(kind, id) {
    return q('SELECT * FROM studio_chat_turns WHERE bot_kind=? AND bot_id=? ORDER BY created_at DESC,rowid DESC LIMIT 50').all(kind, id);
  }

  function createChatTurn({ id, kind, botId, cli, prompt }) {
    return tx(() => {
      const prior = q('SELECT * FROM studio_chat_turns WHERE id=?').get(id);
      if (prior) {
        if (prior.bot_kind !== kind || prior.bot_id !== botId || prior.prompt !== prompt)
          throw failure(409, '消息编号已用于其他内容');
        return { existing: true, turn: prior };
      }
      if (q("SELECT 1 FROM studio_chat_turns WHERE bot_kind=? AND bot_id=? AND state='running'").get(kind, botId))
        throw failure(409, '这段对话正在等待回复');
      const at = now();
      q(`INSERT INTO studio_chat_turns(id, bot_kind, bot_id, cli, prompt, state, created_at, updated_at)
        VALUES (?,?,?,?,?,'running',?,?)`).run(id, kind, botId, cli, prompt, at, at);
      return { existing: false, turn: q('SELECT * FROM studio_chat_turns WHERE id=?').get(id) };
    });
  }

  function finishChatTurn(id, state, output, session = null, invocation = null) {
    return q("UPDATE studio_chat_turns SET state=?,output=?,session_id=?,invocation=?,updated_at=? WHERE id=? AND state='running' RETURNING *")
      .get(state, output, session, invocation ? JSON.stringify(invocation) : null, now(), id);
  }

  function recordNodeVerification(workflowId, runId, nodeId, original, receipt) {
    return tx(() => {
      const row = q('SELECT nodes FROM workflow_run_nodes WHERE workflow_id=? AND run_id=?').get(workflowId, runId);
      const nodes = JSON.parse(row?.nodes ?? '[]');
      const item = nodes.find(node => node.id === nodeId);
      if (item?.receiptCheckedAt) return item;
      if (item?.state !== 'failed' || item.input !== original.input || item.output !== original.output)
        throw failure(409, '原节点记录已变化，请重新打开');
      item.priorOutput = item.output;
      item.receiptCheckedAt = now();
      Object.assign(item, { state: 'finished', output: receipt.text, fields: receipt.fields });
      q('UPDATE workflow_run_nodes SET nodes=?,updated_at=? WHERE workflow_id=? AND run_id=?')
        .run(JSON.stringify(nodes), item.receiptCheckedAt, workflowId, runId);
      if (nodes.every(node => node.state === 'finished')) {
        const previous = q("SELECT output FROM studio_chat_turns WHERE id=? AND bot_kind='workflow' AND bot_id=? AND state='failed'")
          .get(runId.slice(0, -4), workflowId);
        if (previous) q("UPDATE studio_chat_turns SET state='finished',output=?,updated_at=? WHERE id=? AND state='failed'")
          .run('已核对原回执。\n' + receipt.text + '\n\n初次运行记录\n' + previous.output, item.receiptCheckedAt, runId.slice(0, -4));
      }
      return item;
    });
  }

  function recoverChatTurns() {
    q("UPDATE studio_chat_turns SET state='interrupted',output=?,updated_at=? WHERE state='running'")
      .run('服务已重启，原回复未确认。', now());
  }

  function saveChatAutomation(kind, botId, { id, at, state, label, text, summaryOnly, error }) {
    q(`INSERT INTO studio_chat_automation VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(bot_kind,bot_id,id) DO UPDATE SET
      at=excluded.at,state=excluded.state,label=excluded.label,error=excluded.error,
      text=CASE WHEN excluded.summary_only AND studio_chat_automation.text<>'' AND studio_chat_automation.summary_only=0
        THEN studio_chat_automation.text ELSE excluded.text END,
      summary_only=CASE WHEN excluded.summary_only AND studio_chat_automation.text<>'' AND studio_chat_automation.summary_only=0
        THEN 0 ELSE excluded.summary_only END
      WHERE studio_chat_automation.state<>excluded.state OR studio_chat_automation.at<>excluded.at OR
        studio_chat_automation.error<>excluded.error OR
        ((studio_chat_automation.summary_only=1 OR studio_chat_automation.text='') AND excluded.text<>'' AND excluded.summary_only=0)`)
      .run(kind, botId, id, at, state, label, text, Number(summaryOnly), error || '');
  }

  function chatAutomations(kind, botId) {
    return q(`SELECT id, at, state, label, text, summary_only AS summaryOnly, error, 'bot' AS role
      FROM studio_chat_automation WHERE bot_kind=? AND bot_id=? ORDER BY at DESC,rowid DESC LIMIT 50`).all(kind, botId);
  }

  function recentConversations(group) {
    const activeAgents = new Map(studioAgents(group).filter(a => !a.builtin).map(a => [a.id, a]));
    const activeWorkflows = new Map(q('SELECT * FROM studio_workflows').all().filter(w => !group || accountGroupOf(w.id) === group).map(w => [w.id, w]));
    const map = new Map();
    const touch = (kind, id, at, prompt, output, state, source) => {
      const bot = kind === 'agent' ? activeAgents.get(id) : activeWorkflows.get(id);
      if (!bot) return;
      const key = kind + '/' + id;
      const current = map.get(key) ?? {
        bot_kind: kind, bot_id: id, bot_name: bot.name,
        cli: kind === 'agent' ? bot.cli : 'workflow',
        model: kind === 'agent' ? (bot.model ?? '') : '',
        turns: 0, last_at: '', last_prompt: '', last_output: '', last_state: '', last_source: ''
      };
      current.turns += 1;
      if (!current.last_at || (at && at > current.last_at)) {
        current.last_at = at || '';
        current.last_prompt = (prompt || '').slice(0, 160);
        current.last_output = (output || '').slice(0, 220);
        current.last_state = state || '';
        current.last_source = source || '';
      }
      map.set(key, current);
    };
    for (const row of q('SELECT bot_kind, bot_id, prompt, output, state, updated_at FROM studio_chat_turns ORDER BY updated_at DESC LIMIT 200').all())
      touch(row.bot_kind, row.bot_id, row.updated_at, row.prompt, row.output, row.state, 'chat');
    for (const row of q('SELECT agent_id, prompt, output, state, updated_at FROM studio_agent_runs ORDER BY updated_at DESC LIMIT 100').all())
      touch('agent', row.agent_id, row.updated_at, row.prompt, row.output, row.state, 'manual');
    for (const row of q('SELECT bot_kind, bot_id, label, text, error, state, at FROM studio_chat_automation ORDER BY at DESC LIMIT 200').all())
      touch(row.bot_kind, row.bot_id, row.at, row.label, row.text || row.error, row.state, 'auto');
    return [...map.values()].sort((a, b) => b.last_at.localeCompare(a.last_at)).slice(0, 40);
  }

  function makeStudioRun(id, agent, prompt, projectId) {
    return tx(() => {
      const prior = q('SELECT * FROM studio_agent_runs WHERE id=?').get(id);
      if (prior) {
        if (prior.agent_id !== agent.id || prior.prompt !== prompt) throw failure(409, '运行编号已用于不同任务');
        return { run: prior, existing: true };
      }
      if (q("SELECT 1 FROM studio_agent_runs WHERE agent_id=? AND state='running'").get(agent.id))
        throw failure(409, '这个 Agent 正在运行，请等当前任务结束。');
      const at = now();
      q('INSERT INTO studio_agent_runs VALUES (?,?,?,?,?,?,?,?,?)')
        .run(id, agent.id, agent.name, agent.cli, prompt, 'running', '', at, at);
      addReport({ projectId, agent: agent.cli, runId: id, eventId: id + '/start', kind: 'stage',
        title: agent.name + ' · 已受理任务', body: prompt });
      return { existing: false, run: q('SELECT * FROM studio_agent_runs WHERE id=?').get(id) };
    });
  }

  function finishStudioRun(id, state, output, projectId) {
    return tx(() => {
      q("UPDATE studio_agent_runs SET state=?,output=?,updated_at=? WHERE id=? AND state='running'")
        .run(state, output, now(), id);
      const run = q('SELECT * FROM studio_agent_runs WHERE id=?').get(id);
      addReport({ projectId, agent: run.cli, runId: id, eventId: id + '/end',
        kind: state === 'finished' ? 'finished' : 'blocked', title: run.agent_name + (state === 'finished' ? ' · 完成任务' : ' · 任务中断'),
        body: output.slice(0, 4000) });
      return run;
    });
  }

  function recoverStudioRuns(projectId) {
    for (const { id } of q("SELECT id FROM studio_agent_runs WHERE state='running'").all())
      finishStudioRun(id, 'interrupted', '服务已重启，原任务的结果未确认。', projectId);
  }

  function studioWorkflow(id) {
    const workflow = q('SELECT * FROM studio_workflows WHERE id=?').get(id);
    if (!workflow) throw failure(404, '工作流不存在');
    return withAgentRefs(workflow);
  }

  function writeStudioWorkflow({ id, name, description, agentIds, graph, revision, shareNodes = [], lenientBindings = false, accountGroup, category }) {
    const current = id ? studioWorkflow(id) : null;
    if (current && revision !== undefined && revision !== current.updated_at)
      throw failure(409, '工作流已更新，请重新打开编辑');
    if (!graph && current?.graph.nodes.some(node => node.scope === 'local'))
      throw failure(409, '请在画布保存含有局部 Agent 的工作流');
    if (!Array.isArray(shareNodes) || shareNodes.length > 20 || new Set(shareNodes).size !== shareNodes.length)
      throw failure(400, '要设为全局的节点列表无效');
    for (const n of graph?.nodes ?? []) if (n.scope==='local' && !n.localAgent.model &&
        !current?.graph.nodes.some(old=>old.id===n.id && old.scope==='local' && old.localAgent.cli===n.localAgent.cli)) {
      const model=newAgentModel(n.localAgent.cli); if(model)n.localAgent.model=model;
    }
    for (const nodeId of shareNodes) {
      const node = graph?.nodes.find(item => item.id === nodeId);
      if (node?.scope !== 'local') throw failure(400, '请选择本画布的局部 Agent');
      node.agentId = writeStudioAgent({ ...node.localAgent, accountGroup: current?.account_group }).id;
      delete node.localAgent;
      delete node.scope;
    }
    const references = graph ? [...new Set(graph.nodes.filter(node => node.scope !== 'local').map(node => node.agentId))] : agentIds;
    const duplicate = q('SELECT id FROM studio_workflows WHERE name=?').get(name);
    if (duplicate && duplicate.id !== id) throw failure(409, '已存在同名工作流：' + name);
    for (const agentId of references) {
      try { studioAgent(agentId); } catch { throw failure(400, '引用的全局 Agent 不存在'); }
    }
    const warnings = [];
    if (graph) {
      try {
        const describe = node => {
          if (node.scope === 'local') return { name: node.name || node.localAgent.name, execution: node.localAgent.execution };
          const agent = studioAgent(node.agentId);
          return { name: node.name || agent.name, execution: agent.execution };
        };
        const bindingRules = loadEggRules().filter(rule => rule.scope === 'workflow.binding');
        if (lenientBindings) fillDefaultBindings(graph, describe);
        // Saves that leave every edge's bindings exactly as stored cannot fix binding rules
        // (the visual editor cannot edit bindings), so those violations downgrade to warnings.
        const bindingSig = edges => JSON.stringify(edges.map(edge => [edge.from, edge.to, edge.bindings ?? null]).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
        const bindingsUnchanged = Boolean(current && bindingSig(graph.edges) === bindingSig(current.graph.edges));
        try {
          assertToolInputSources(graph, describe, bindingRules.filter(rule => rule.requirement.type === 'input-source-binding'));
          assertOutputFieldRules(graph, describe, bindingRules.filter(rule => rule.requirement.type === 'agent-to-agent-full-output'
            || rule.requirement.type === 'tool-input-contract' || rule.requirement.type === 'tool-output-fields'));
        } catch (error) {
          // The visual editor cannot edit field bindings; its saves keep the graph and report the rule as a warning.
          if (!(lenientBindings || bindingsUnchanged) || error.status) throw error;
          warnings.push(error.message);
        }
      } catch (error) { throw failure(error.status ?? 422, error.message); }
    }
    const key = id || randomUUID();
    q(`INSERT INTO studio_workflows VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,
        updated_at=excluded.updated_at`).run(key, name, description,
          current ? new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString() : now());
    if (!current && accountGroup) setStudioSetting('account_group/workflow/' + key, accountGroup);
    if (category !== undefined) setStudioSetting('category/workflow/' + key, category);
    q('DELETE FROM workflow_agents WHERE workflow_id=?').run(key);
    const insert = q('INSERT INTO workflow_agents VALUES (?,?,?)');
    references.forEach((agentId, position) => insert.run(key, agentId, position));
    if (graph) q(`INSERT INTO workflow_graphs VALUES (?,?) ON CONFLICT(workflow_id) DO UPDATE SET definition=excluded.definition`)
      .run(key, JSON.stringify(graph));
    else if (current && JSON.stringify(current.agentNodes.map(agent => agent.id)) !== JSON.stringify(references))
      q('DELETE FROM workflow_graphs WHERE workflow_id=?').run(key);
    const saved = studioWorkflow(key);
    return warnings.length ? { ...saved, warnings } : saved;
  }

  const eggEntry = row => row && { ...row, result: row.result && JSON.parse(row.result) };
  const eggTurn = id => eggEntry(q('SELECT * FROM studio_egg_turns WHERE id=?').get(id));
  function startEggTurn({ id, replyTo, prompt, cli }) {
    const at = now();
    q(`INSERT INTO studio_egg_turns(id,reply_to,prompt,cli,state,status,created_at,updated_at)
       VALUES (?,?,?,?,'running',202,?,?)`).run(id, replyTo || null, prompt, cli, at, at);
  }
  function finishEggTurn(id, state, status, reply, result = null) {
    q('UPDATE studio_egg_turns SET state=?,status=?,reply=?,result=?,updated_at=? WHERE id=?')
      .run(state, status, safeText(reply), result && JSON.stringify(result), now(), id);
  }
  function recordEggProject(id, result, binding = false) {
    const rule = binding ? ' 正在保存定时规则。' : result.automation ? ' 已保存定时规则。'
      : result.automationError ? ' 定时规则需要核对。' + result.automationError : '';
    const status = binding ? 202 : result.change === 'revise' ? 200 : 201;
    finishEggTurn(id, binding ? 'binding' : 'created', status, (result.change ? '已更新「' : '已创建「') + result.project.name + '」。' + rule, result);
    return result;
  }
  function saveEggProject(id, cli, kind, definition, binding, reviewedSkills = [], accountGroup) {
    return tx(() => {
      let project;
      if (kind === 'agent') project = writeStudioAgent({ ...definition, accountGroup });
      else if (kind === 'revise') {
        const current = studioAgent(definition.agent.id);
        if (current.updated_at !== definition.agent.updated_at) throw failure(409, 'Agent 在本轮对话中已被修改，请按最新配置继续');
        project = writeStudioAgent({ ...current, execution: { ...current.execution, task: definition.task } });
      } else if (kind === 'share') {
        const { target, nodeId } = definition;
        project = writeStudioWorkflow({ ...target, graph: structuredClone(target.graph), revision: target.updated_at, shareNodes: [nodeId] });
      } else {
        const { name, description, steps, target, afterNodeId } = definition;
        const graph = target ? structuredClone(target.graph) : { nodes: [], edges: [] };
        const anchor = target && graph.nodes.find(node => node.id === afterNodeId);
        if (target && !anchor) throw failure(422, '要接续的节点不存在');
        const newNodes = linearWorkflow(steps.map(step => step.id || (step.scope === 'global' ? writeStudioAgent(step).id : ''))).nodes;
        newNodes.forEach((node, index) => {
          if (anchor) {
            node.id = randomUUID();
            node.x = Math.min(4000, anchor.x + 244 * (index + 1));
            node.y = anchor.y;
          }
          const step = steps[index];
          if (!node.agentId) {
            node.scope = 'local';
            node.localAgent = step;
          }
          node.instructions = step.instructions;
          if (step.id && step.name) node.name = step.name;
        });
        graph.nodes.push(...newNodes);
        const edgesToAdd = steps.flatMap((step, index) => {
          if (step.upstream === undefined) {
            const previous = newNodes[index - 1] || anchor;
            return previous ? [{ from: previous.id, to: newNodes[index].id }] : [];
          }
          if (!Array.isArray(step.upstream) || step.upstream.length > 32) throw failure(422, '节点的上游绑定无效');
          if (anchor && !step.upstream.length) throw failure(422, '新增步骤须连到所选节点或本次的前置步骤');
          const edges = new Map();
          for (const link of step.upstream) {
            if (!Number.isInteger(link?.step) || link.step < (anchor ? 0 : 1) || link.step > index) throw failure(422, '上游必须引用更早定义的步骤编号');
            const from = (link.step === 0 ? anchor : newNodes[link.step - 1]).id, to = newNodes[index].id;
            if (!edges.has(from)) edges.set(from, { from, to, bindings: [] });
            edges.get(from).bindings.push({ output: link.output || 'output', input: link.input || from });
          }
          return [...edges.values()];
        });
        graph.edges.push(...edgesToAdd);
        let validated;
        try { validated = validateWorkflowGraph(graph, safeText); } catch (error) { throw failure(422, error.message); }
        const addedIds = new Set(newNodes.map(node => node.id));
        for (const node of validated.nodes.filter(item => addedIds.has(item.id))) {
          const execution = node.scope === 'local' ? node.localAgent.execution : studioAgent(node.agentId).execution;
          if (!execution.toolId) continue;
          const bound = graph.edges.filter(edge => edge.to === node.id).flatMap(edge => edge.bindings?.map(link => link.input)
            ?? (execution.inputs.length === 1 ? execution.inputs : []));
          const missing = requiredInputNames(execution.toolId, execution.inputs).filter(key => !bound.includes(key));
          if (missing.length) throw failure(422, '工具节点缺少上游绑定：' + missing.join('、'));
        }
        try { project = writeStudioWorkflow({ name: target?.name ?? name, description: target?.description ?? description, accountGroup,
          ...(target && { id: target.id, revision: target.updated_at }), graph: validated }); }
        catch (error) { throw failure(error.status ?? 422, error.message); }
      }
      return recordEggProject(id, { kind: ['agent', 'revise'].includes(kind) ? 'agent' : 'workflow', cli, project,
        ...(['append', 'revise', 'share'].includes(kind) && { change: kind }), ...(reviewedSkills.length && { reviewedSkills }) }, binding);
    });
  }
  function recoverEggTurns() {
    tx(() => {
      q("UPDATE studio_egg_turns SET state='interrupted',status=409,reply=?,updated_at=? WHERE state='running'")
        .run('创建时服务中断，本轮没有保存项目。', now());
      for (const row of q("SELECT id,result FROM studio_egg_turns WHERE state='binding'").all())
        recordEggProject(row.id, { ...JSON.parse(row.result), automationError: '服务中断，请在 Bot 上核对绑定结果' });
    });
  }
  function eggHistory(before) {
    const rows = before ? q('SELECT * FROM studio_egg_turns WHERE seq < ? ORDER BY seq DESC LIMIT 21').all(before)
      : q('SELECT * FROM studio_egg_turns ORDER BY seq DESC LIMIT 21').all();
    const entries = rows.slice(0, 20).map(eggEntry);
    return { entries, next: rows.length > entries.length ? entries.at(-1).seq : null };
  }

  function setStudioPin({ kind, id, pinned }) {
    const table = kind === 'agent' ? 'studio_agents' : 'studio_workflows';
    const column = kind === 'agent' ? 'agent_id' : 'workflow_id';
    return tx(() => {
      if (kind === 'agent') studioAgent(id);
      else if (!q('SELECT id FROM ' + table + ' WHERE id=?').get(id)) throw failure(404, '项目不存在');
      if (pinned) q('INSERT INTO studio_pins(' + column + ',pinned_at) VALUES (?,?) ON CONFLICT(' + column + ') DO NOTHING')
        .run(id, now());
      else q('DELETE FROM studio_pins WHERE ' + column + '=?').run(id);
      return { id, kind, pinned_at: q('SELECT pinned_at FROM studio_pins WHERE ' + column + '=?').get(id)?.pinned_at ?? null };
    });
  }

  function assertBotDeletable(kind, id) {
    if (q("SELECT 1 FROM studio_chat_turns WHERE bot_kind=? AND bot_id=? AND state='running'").get(kind, id))
      throw failure(409, '这个 Bot 还在回复');
    if (kind === 'workflow') return studioWorkflow(id);
    const agent = studioAgent(id);
    if (agent.builtin) throw failure(400, 'Egg Bot 是内置创建助手');
    if (q('SELECT 1 FROM workflow_agents WHERE agent_id=?').get(id)) throw failure(409, '该 Agent 还被工作流引用，请先解除引用');
    if (q("SELECT 1 FROM studio_agent_runs WHERE agent_id=? AND state='running'").get(id))
      throw failure(409, '该 Agent 仍有手动任务在运行');
    return agent;
  }

  // What a card delete would touch; server.mjs adds the Autoloop rules.
  function botImpact(kind, id) {
    const bot = kind === 'workflow' ? studioWorkflow(id) : studioAgent(id);
    const blockers = [];
    const workflows = kind === 'agent'
      ? q('SELECT w.id,w.name FROM workflow_agents wa JOIN studio_workflows w ON w.id=wa.workflow_id WHERE wa.agent_id=? ORDER BY w.name').all(id) : [];
    if (kind === 'agent' && bot.builtin) blockers.push('Egg Bot 是系统内置的创建助手，不能删除');
    if (workflows.length) blockers.push('还被工作流引用：' + workflows.map(item => '「' + item.name + '」').join('、') + '。请先在工作流里解除引用');
    if (q("SELECT 1 FROM studio_chat_turns WHERE bot_kind=? AND bot_id=? AND state='running'").get(kind, id)) blockers.push('这个 Bot 还在回复');
    if (kind === 'agent' && q("SELECT 1 FROM studio_agent_runs WHERE agent_id=? AND state='running'").get(id)) blockers.push('该 Agent 仍有手动任务在运行');
    const count = (sql, ...args) => q(sql).get(...args).n;
    const history = kind === 'agent'
      ? { manualRuns: count('SELECT COUNT(*) n FROM studio_agent_runs WHERE agent_id=?', id),
        chatTurns: count("SELECT COUNT(*) n FROM studio_chat_turns WHERE bot_kind='agent' AND bot_id=?", id) }
      : { runs: count("SELECT COUNT(*) n FROM queries WHERE json_extract(result,'$.workflow.id')=?", id),
        nodeRecords: count('SELECT COUNT(*) n FROM workflow_run_nodes WHERE workflow_id=?', id),
        chatTurns: count("SELECT COUNT(*) n FROM studio_chat_turns WHERE bot_kind='workflow' AND bot_id=?", id) };
    const references = kind === 'workflow' ? bot.agentNodes.filter(agent => agent.scope !== 'local' && !agent.builtin).map(agent => agent.name) : [];
    return { kind, id, name: bot.name, blockers, workflows, history, references };
  }

  function deleteStudioBot(kind, id) {
    return tx(() => {
      const bot = assertBotDeletable(kind, id);
      if (kind === 'workflow') q('DELETE FROM studio_workflows WHERE id=?').run(id);
      else {
        archiveAgent(bot);
      }
      return { id, kind, name: bot.name };
    });
  }

  function archiveAgent(agent) {
    q('INSERT INTO studio_deleted_agents VALUES (?,?,?)').run(agent.id, agent.name, now());
    q('DELETE FROM studio_pins WHERE agent_id=?').run(agent.id);
    q('UPDATE studio_agents SET name=? WHERE id=?').run('已删除-' + agent.id, agent.id);
  }

  function moveAgentIntoNode({ workflowId, nodeId, agentId, revision }) {
    return tx(() => {
      const workflow = studioWorkflow(workflowId);
      const node = workflow.graph.nodes.find(item => item.id === nodeId);
      const receiptKey = 'workflow_agent_move/' + agentId;
      const receipt = JSON.stringify({ workflowId, nodeId, revision });
      if (node?.scope === 'local' && studioSetting(receiptKey) === receipt) return workflow;
      if (node?.scope === 'local' || !node || node.agentId !== agentId) throw failure(409, '节点的 Agent 引用已变更');
      const agent = studioAgent(agentId);
      const count = q('SELECT COUNT(*) AS n FROM workflow_agents WHERE agent_id=?').get(agentId).n;
      if (agent.builtin || count !== 1 || workflow.graph.nodes.filter(item => item.agentId === agentId).length !== 1)
        throw failure(409, '只能移入由该节点独占的全局 Agent');
      if (agent.presetContext || q('SELECT 1 FROM studio_pins WHERE agent_id=?').get(agentId)
        || q('SELECT 1 FROM studio_agent_runs WHERE agent_id=? LIMIT 1').get(agentId)
        || q("SELECT 1 FROM studio_chat_automation WHERE bot_kind='agent' AND bot_id=? LIMIT 1").get(agentId)
        || q("SELECT 1 FROM studio_chat_turns WHERE bot_kind='agent' AND bot_id=? LIMIT 1").get(agentId))
        throw failure(409, '该 Agent 有独立设置或会话记录，请保留全局 Agent，在画布新建局部节点');
      node.scope = 'local';
      delete node.agentId;
      node.localAgent = agent;
      const saved = writeStudioWorkflow({ ...workflow, revision, graph: validateWorkflowGraph(workflow.graph, safeText) });
      archiveAgent(agent);
      setStudioSetting(receiptKey, receipt);
      return saved;
    });
  }

  const studioSetting = key => q('SELECT value FROM studio_settings WHERE key=?').get(key)?.value;
  const setStudioSetting = (key, value) => q('INSERT INTO studio_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, value);
  const accountGroupOf = id => studioSetting('account_group/workflow/' + id) ?? DEFAULT_GROUP;
  const accountGroupList = () => { try { return JSON.parse(q("SELECT value FROM meta WHERE key='maitian:account-groups'").get()?.value ?? '[]'); } catch { return []; } };
  // 任务分类按栏目名引用。只取同一账户类型里指向这个名字的任务，另一个类型的同名栏目互不影响。
  const categoryKeys = (name, accountGroup) => q("SELECT key FROM studio_settings WHERE value=? AND key LIKE 'category/%'").all(name).map(row => row.key)
    .filter(key => { const [, kind, id] = key.split('/'); return (studioSetting('account_group/' + kind + '/' + id) ?? DEFAULT_GROUP) === accountGroup; });

  return {
    close: () => db.close(), project, projects, assertProject, saveSource, sources, task, updateTask,
    botCategory: (kind, id) => studioSetting('category/' + kind + '/' + id) ?? '',
    // 栏目库本体归麦田，同名只在同一账户类型内唯一。删除和改名由工作台同步任务分类。
    deletePublishColumn: (name, accountGroup) => tx(() => {
      const row = q('SELECT id FROM publish_columns WHERE name=? AND account_group=?').get(name, accountGroup);
      if (!row) throw failure(404, '栏目不存在：' + name);
      q('DELETE FROM publish_columns WHERE id=?').run(row.id);
      for (const key of categoryKeys(name, accountGroup)) q('DELETE FROM studio_settings WHERE key=?').run(key);
    }),
    followColumnRename: (from, to, accountGroup) => {
      const keys = categoryKeys(from, accountGroup);
      for (const key of keys) setStudioSetting(key, to);
      return keys.filter(key => key.startsWith('category/workflow/')).map(key => key.slice('category/workflow/'.length));
    },
    zcodeReceipt() {
      try { return JSON.parse(studioSetting('zcode_login_receipt') || 'null'); } catch { return null; }
    },
    saveZcodeReceipt: ({program,region,verifiedAt,stamp}) =>
      setStudioSetting('zcode_login_receipt', JSON.stringify({program,region,verifiedAt,stamp})),
    findXReplyLink(token) {
      return q('SELECT post_id, draft FROM x_reply_links WHERE token=? AND expires_at>?').get(token, Date.now());
    },
    tasks: () => q('SELECT * FROM agent_tasks ORDER BY updated_at DESC LIMIT 1000').all(),
    addReport, reportGroups, timeline, markRead, answer, findAnswer, saveQuery, getQuery,
    queryHistory: () => q(`SELECT id,input,created_at,json_extract(result,'$.workflow.id') AS workflow_id,
      json_extract(result,'$.workflow.name') AS workflow_name FROM queries ORDER BY created_at DESC,rowid DESC LIMIT 30`).all(),
    makeDispatch, readDispatch, setTarget, recoverDispatches,
    studioAgent, studioWorkflow, botPause, setBotPause, assertBotRunnable, setStudioPin, latestStudioRun, makeStudioRun, finishStudioRun, recoverStudioRuns,
    startEggTurn, finishEggTurn, recordEggProject, saveEggProject, recoverEggTurns, eggTurn, eggHistory,
    assertBotDeletable, botImpact, deleteStudioBot, moveAgentIntoNode,
    chatTurns, createChatTurn, finishChatTurn, recoverChatTurns, saveChatAutomation, chatAutomations, recentConversations, recordNodeVerification,
    saveWorkflowNodes: (workflowId, runId, nodes) => q(`INSERT INTO workflow_run_nodes VALUES (?,?,?,?)
      ON CONFLICT(workflow_id,run_id) DO UPDATE SET nodes=excluded.nodes,updated_at=excluded.updated_at
      WHERE nodes<>excluded.nodes`).run(workflowId, runId, JSON.stringify(nodes), now()),
    workflowNodeRuns: workflowId => q('SELECT run_id FROM workflow_run_nodes WHERE workflow_id=? ORDER BY updated_at DESC LIMIT 110').all(workflowId),
    workflowRunHistory: (workflowId, runId = null) => q(`SELECT c.id||'/bot' AS id,c.created_at AS at,c.state,'手动运行' AS label,
      c.created_at AS startedAt,
      CASE WHEN c.state IN ('finished','failed','interrupted') THEN c.updated_at END AS finishedAt
      FROM studio_chat_turns c WHERE c.bot_kind='workflow' AND c.bot_id=:workflowId AND (:runId IS NULL OR c.id||'/bot'=:runId)
      UNION ALL SELECT a.id,a.at,a.state,a.label, NULL AS startedAt, NULL AS finishedAt
      FROM studio_chat_automation a WHERE a.bot_kind='workflow' AND a.bot_id=:workflowId AND (:runId IS NULL OR a.id=:runId)
      ORDER BY at DESC,id DESC`).all({ workflowId, runId }),
    workflowNodeHistory: (workflowId, nodeId, beforeAt, beforeId, limit) => q(`
      WITH history AS (
        SELECT n.run_id AS id, COALESCE(c.created_at,a.at,n.updated_at) AS at,
          COALESCE(a.label,'手动运行') AS label, COALESCE(c.state,a.state) AS state, j.value AS detail
        FROM workflow_run_nodes n
        LEFT JOIN studio_chat_turns c ON c.id=substr(n.run_id,1,length(n.run_id)-4) AND c.bot_kind='workflow' AND c.bot_id=n.workflow_id
        LEFT JOIN studio_chat_automation a ON a.id=n.run_id AND a.bot_kind='workflow' AND a.bot_id=n.workflow_id
        JOIN json_each(n.nodes) j ON json_extract(j.value,'$.id')=?
        WHERE n.workflow_id=?
      ) SELECT * FROM history WHERE (? IS NULL OR (at,id)<(?,?)) ORDER BY at DESC,id DESC LIMIT ?`)
      .all(nodeId, workflowId, beforeAt, beforeAt, beforeId, limit),
    workflowNodes: (workflowId, runId) => JSON.parse(q('SELECT nodes FROM workflow_run_nodes WHERE workflow_id=? AND run_id=?')
      .get(workflowId, runId)?.nodes ?? '[]'),
    studioRuns: id => q('SELECT * FROM studio_agent_runs WHERE agent_id=? ORDER BY created_at DESC,rowid DESC LIMIT 12').all(id),
    eggCli: () => studioSetting('egg_cli') ?? 'codex',
    setEggCli: cli => setStudioSetting('egg_cli', cli),
    eggModel: () => studioSetting('egg_model') ?? '',
    setEggModel: model => setStudioSetting('egg_model', model ?? ''),
    defaultAgentCli,
    modelOrder,
    setModelOrder,
    cliModel,
    applyCliModel:(cli,model)=>tx(()=>{
      if (!executionClis.includes(cli) || !model) throw failure(400,'请选择 CLI 和模型');
      setStudioSetting('cli_model/'+cli,model);
      const egg=(studioSetting('egg_cli') ?? 'codex')===cli;
      if(egg)setStudioSetting('egg_model',model);
      let globals=0,locals=0;
      for(const a of studioAgents()) if(a.cli===cli && a.model!==model && (!a.builtin || egg)){
        writeStudioAgent({id:a.id,name:a.name,provider:a.provider,description:a.description,cli,model});
        if(!a.builtin)globals++;
      }
      for(const row of q('SELECT g.*,w.updated_at FROM workflow_graphs g JOIN studio_workflows w ON w.id=g.workflow_id').all()){
        const graph=JSON.parse(row.definition);let changed=false;
        // A tool node keeps no model.
        for(const n of graph.nodes) if(n.scope==='local' && !n.localAgent.execution?.toolId && n.localAgent.cli===cli && n.localAgent.model!==model){
          n.localAgent.model=model; locals++;changed=true;
        }
        if(changed){
          q('UPDATE workflow_graphs SET definition=? WHERE workflow_id=?').run(JSON.stringify(graph),row.workflow_id);
          q('UPDATE studio_workflows SET updated_at=? WHERE id=?').run(new Date(Math.max(Date.now(),Date.parse(row.updated_at)+1)).toISOString(),row.workflow_id);
        }
      }
      return {cli,model,globals,locals,egg};
    }),
    switchAllAgentClis: cli => tx(() => {
      if (!executionClis.includes(cli)) throw failure(400, '未知的 CLI');
      let globals = 0, locals = 0;
      for (const a of studioAgents()) if (a.cli !== cli) {
        writeStudioAgent({ id:a.id, name:a.name, description:a.description, provider:a.provider, cli, model:cliModel(cli) });
        if (!a.builtin) globals++;
      }
      if ((studioSetting('egg_cli') ?? 'codex') !== cli) setStudioSetting('egg_model', cliModel(cli));
      setStudioSetting('egg_cli', cli);
      setStudioSetting('default_agent_cli', cli);
      for (const row of q('SELECT g.*,w.updated_at FROM workflow_graphs g JOIN studio_workflows w ON w.id=g.workflow_id').all()) {
        const graph = JSON.parse(row.definition);
        let changed = false;
        for (const n of graph.nodes) if (n.scope === 'local' && n.localAgent.cli !== cli) {
          n.localAgent.cli = cli; if(n.localAgent.execution?.toolId) delete n.localAgent.model;
          else if(cliModel(cli)) n.localAgent.model=cliModel(cli); else delete n.localAgent.model; locals++; changed = true;
        }
        if (!changed) continue;
        q('UPDATE workflow_graphs SET definition=? WHERE workflow_id=?').run(JSON.stringify(graph), row.workflow_id);
        q('UPDATE studio_workflows SET updated_at=? WHERE id=?').run(new Date(Math.max(Date.now(), Date.parse(row.updated_at)+1)).toISOString(), row.workflow_id);
      }
      return { cli, globals, locals };
    }),
    setDefaultAgentCli: cli => {
      const order = modelOrder();
      const first = order.models.find(candidate => candidate.cli === cli) ?? { cli, model: cliModel(cli) };
      setModelOrder({ ...order, models: [first, ...order.models.filter(candidate => candidate !== first)] });
    },
    cliDirectory: cli => studioSetting('cli_directory/' + cli) ?? '',
    setCliDirectory: (cli, directory) => setStudioSetting('cli_directory/' + cli, directory),
    saveStudioAgent: input => tx(() => writeStudioAgent(input)),
    importAgentPresets,
    saveStudioWorkflow: input => tx(() => writeStudioWorkflow(input)),
    studio: group => ({ canRunAgents: true, agents: studioAgents(group), workflows: q(`SELECT w.*,p.pinned_at FROM studio_workflows w
      LEFT JOIN studio_pins p ON p.workflow_id=w.id ORDER BY w.name`).all().map(withAgentRefs).filter(flow => !group || flow.account_group === group) }),
    accountGroups: () => { const value = accountGroupList(); return Array.isArray(value) ? value : []; },
    dispatchHistory: () => q('SELECT id FROM dispatches ORDER BY created_at DESC,rowid DESC LIMIT 25').all().map(r => readDispatch(r.id))
  };
}
