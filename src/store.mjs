import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { linearWorkflow } from './workflow-graph.mjs';

const now = () => new Date().toISOString();
export const digest = text => createHash('sha256').update(text).digest('hex');
export const projectKey = cwd => {
  const windows = path.win32.isAbsolute(cwd) && /^[a-z]:|^\\\\/i.test(cwd);
  const key = windows ? path.win32.resolve(cwd).toLowerCase() : path.resolve(cwd);
  return digest(key).slice(0, 24);
};

export const agents = ['codex', 'dsh', 'grok'];
export const executionClis = ['codex', 'agy', 'dsh'];
export const taskStates = ['pending', 'running', 'blocked', 'review', 'done'];
export const reportKinds = ['stage', 'blocked', 'decision', 'finished'];
const eggBotId = 'system-egg-bot';
const eggDescription = '描述你想要的 Agent 或工作流，Egg Bot 会生成并保存到工作室。';
export function failure(status, text) { return Object.assign(new Error(text), { status }); }

export function safeText(raw) {
  return String(raw).replace(/Bearer\s+[^\s]+|\b(?:sk[-_]|github_pat_|gh[pousr]_)[A-Za-z0-9_-]{20,}/g, '[已隐藏]');
}

export function openStore(file, { readOnly = false } = {}) {
  const db = new DatabaseSync(file, { enableForeignKeyConstraints: true, readOnly });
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
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
      agent TEXT, title TEXT NOT NULL, body TEXT NOT NULL, state TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reports (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
      agent TEXT NOT NULL, task_id TEXT REFERENCES tasks(id), run_id TEXT NOT NULL,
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
      external_id TEXT NOT NULL DEFAULT '', state TEXT NOT NULL, receipt TEXT, task_id TEXT REFERENCES tasks(id),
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
    CREATE TABLE IF NOT EXISTS studio_agent_cli (
      agent_id TEXT PRIMARY KEY REFERENCES studio_agents(id) ON DELETE CASCADE,
      cli TEXT NOT NULL CHECK(cli IN ('codex','agy','dsh'))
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
    CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project_id, updated_at);
  `);
    const cliTableSql = q("SELECT sql FROM sqlite_master WHERE type='table' AND name='studio_agent_cli'").get()?.sql ?? '';
    if (cliTableSql && (!cliTableSql.includes("'agy'") || cliTableSql.includes("'gemini'"))) {
      db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE studio_agent_cli_v2 (
          agent_id TEXT PRIMARY KEY REFERENCES studio_agents(id) ON DELETE CASCADE,
          cli TEXT NOT NULL CHECK(cli IN ('codex','agy','dsh'))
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
    q('UPDATE studio_agents SET description=? WHERE id=? AND description=?')
      .run(eggDescription, eggBotId, '工作室内置的全局 Agent，可供工作流引用。默认读取 Codex 的记录。');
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
    q('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?)').run(id, projectId, agent, title, body, state, at, at);
    return q('SELECT * FROM tasks WHERE id=?').get(id);
  }

  function updateTask(id, state) {
    if (!q('UPDATE tasks SET state=?,updated_at=? WHERE id=?').run(state, now(), id).changes)
      throw failure(404, '任务不存在');
    return q('SELECT * FROM tasks WHERE id=?').get(id);
  }

  function addReport({ projectId, agent, taskId = null, runId, eventId, kind, title, body, at }) {
    assertProject(projectId);
    if (taskId && !q('SELECT 1 FROM tasks WHERE id=? AND project_id=?').get(taskId, projectId))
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
        FROM reports r JOIN projects p ON p.id=r.project_id LEFT JOIN tasks t ON t.id=r.task_id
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
  const studioAgentRow = agent => ({ ...agent, builtin: agent.id === eggBotId });

  function studioAgent(id) {
    const agent = q(`SELECT a.*, ${selectedCli} FROM studio_agents a
      LEFT JOIN studio_agent_cli c ON c.agent_id=a.id
      LEFT JOIN studio_agent_model m ON m.agent_id=a.id
      WHERE a.id=? AND NOT EXISTS (SELECT 1 FROM studio_deleted_agents d WHERE d.agent_id=a.id)`).get(id);
    if (!agent) throw failure(404, '全局 Agent 不存在');
    return studioAgentRow(agent);
  }

  function studioAgents() {
    return q(`SELECT a.*, ${selectedCli}, p.pinned_at, COUNT(w.workflow_id) AS reference_count
      FROM studio_agents a LEFT JOIN workflow_agents w ON w.agent_id=a.id
      LEFT JOIN studio_agent_cli c ON c.agent_id=a.id
      LEFT JOIN studio_agent_model m ON m.agent_id=a.id
      LEFT JOIN studio_pins p ON p.agent_id=a.id
      WHERE NOT EXISTS (SELECT 1 FROM studio_deleted_agents d WHERE d.agent_id=a.id) GROUP BY a.id ORDER BY a.name`).all()
      .map(studioAgentRow);
  }

  function writeStudioAgent({ id, name, provider, description, cli, model }) {
    if (id) studioAgent(id);
    const duplicate = q('SELECT id FROM studio_agents WHERE name=?').get(name);
    if (duplicate && duplicate.id !== id) throw failure(409, '已存在同名 Agent：' + name);
    const key = id || randomUUID();
    q(`INSERT INTO studio_agents VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,provider=excluded.provider,
       description=excluded.description,updated_at=excluded.updated_at`).run(key, name, provider, description, now());
    if (cli) q(`INSERT INTO studio_agent_cli VALUES (?,?) ON CONFLICT(agent_id)
      DO UPDATE SET cli=excluded.cli`).run(key, cli);
    if (model !== undefined) {
      if (model) q(`INSERT INTO studio_agent_model VALUES (?,?) ON CONFLICT(agent_id)
        DO UPDATE SET model=excluded.model`).run(key, model);
      else q('DELETE FROM studio_agent_model WHERE agent_id=?').run(key);
    }
    return studioAgent(key);
  }

  function withAgentRefs(workflow) {
    const agentNodes = q(`SELECT a.*, ${selectedCli} FROM workflow_agents wa JOIN studio_agents a ON a.id=wa.agent_id
      LEFT JOIN studio_agent_cli c ON c.agent_id=a.id
      LEFT JOIN studio_agent_model m ON m.agent_id=a.id WHERE wa.workflow_id=? ORDER BY wa.position`).all(workflow.id)
      .map(studioAgentRow);
    const saved = q('SELECT definition FROM workflow_graphs WHERE workflow_id=?').get(workflow.id);
    return { ...workflow, agentNodes, graph: saved ? JSON.parse(saved.definition) : linearWorkflow(agentNodes.map(agent => agent.id)) };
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

  function finishChatTurn(id, state, output, session = null) {
    return q("UPDATE studio_chat_turns SET state=?,output=?,session_id=?,updated_at=? WHERE id=? AND state='running' RETURNING *")
      .get(state, output, session, now(), id);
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

  function recentConversations() {
    const activeAgents = new Map(studioAgents().filter(a => !a.builtin).map(a => [a.id, a]));
    const activeWorkflows = new Map(q('SELECT * FROM studio_workflows').all().map(w => [w.id, w]));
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

  function writeStudioWorkflow({ id, name, description, agentIds, graph, revision }) {
    const current = id ? studioWorkflow(id) : null;
    if (current && revision !== undefined && revision !== current.updated_at)
      throw failure(409, '工作流已更新，请重新打开编辑');
    const references = graph ? [...new Set(graph.nodes.map(node => node.agentId))] : agentIds;
    const duplicate = q('SELECT id FROM studio_workflows WHERE name=?').get(name);
    if (duplicate && duplicate.id !== id) throw failure(409, '已存在同名工作流：' + name);
    for (const agentId of references) {
      try { studioAgent(agentId); } catch { throw failure(400, '引用的全局 Agent 不存在'); }
    }
    const key = id || randomUUID();
    q(`INSERT INTO studio_workflows VALUES (?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,
        updated_at=excluded.updated_at`).run(key, name, description, now());
    q('DELETE FROM workflow_agents WHERE workflow_id=?').run(key);
    const insert = q('INSERT INTO workflow_agents VALUES (?,?,?)');
    references.forEach((agentId, position) => insert.run(key, agentId, position));
    if (graph) q(`INSERT INTO workflow_graphs VALUES (?,?) ON CONFLICT(workflow_id) DO UPDATE SET definition=excluded.definition`)
      .run(key, JSON.stringify(graph));
    else if (current && JSON.stringify(current.agentNodes.map(agent => agent.id)) !== JSON.stringify(references))
      q('DELETE FROM workflow_graphs WHERE workflow_id=?').run(key);
    return studioWorkflow(key);
  }

  function saveEggWorkflow({ name, description, steps }) {
    return tx(() => {
      const agentIds = steps.map(step => step.id || writeStudioAgent(step).id);
      return writeStudioWorkflow({ name, description, agentIds });
    });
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

  function deleteStudioBot(kind, id) {
    return tx(() => {
      const bot = assertBotDeletable(kind, id);
      if (kind === 'workflow') q('DELETE FROM studio_workflows WHERE id=?').run(id);
      else {
        q('INSERT INTO studio_deleted_agents VALUES (?,?,?)').run(id, bot.name, now());
        q('DELETE FROM studio_pins WHERE agent_id=?').run(id);
        q('UPDATE studio_agents SET name=? WHERE id=?').run('已删除-' + id, id);
      }
      return { id, kind, name: bot.name };
    });
  }

  const studioSetting = key => q('SELECT value FROM studio_settings WHERE key=?').get(key)?.value;
  const setStudioSetting = (key, value) => q('INSERT INTO studio_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, value);

  return {
    close: () => db.close(), project, projects, assertProject, saveSource, sources, task, updateTask,
    tasks: () => q('SELECT * FROM tasks ORDER BY updated_at DESC LIMIT 1000').all(),
    addReport, reportGroups, timeline, markRead, answer, findAnswer, saveQuery, getQuery,
    queryHistory: () => q(`SELECT id,input,created_at,json_extract(result,'$.workflow.id') AS workflow_id,
      json_extract(result,'$.workflow.name') AS workflow_name FROM queries ORDER BY created_at DESC,rowid DESC LIMIT 30`).all(),
    makeDispatch, readDispatch, setTarget, recoverDispatches,
    studioAgent, studioWorkflow, saveEggWorkflow, setStudioPin, latestStudioRun, makeStudioRun, finishStudioRun, recoverStudioRuns,
    assertBotDeletable, deleteStudioBot,
    chatTurns, createChatTurn, finishChatTurn, recoverChatTurns, saveChatAutomation, chatAutomations, recentConversations,
    saveWorkflowNodes: (workflowId, runId, nodes) => q(`INSERT INTO workflow_run_nodes VALUES (?,?,?,?)
      ON CONFLICT(workflow_id,run_id) DO UPDATE SET nodes=excluded.nodes,updated_at=excluded.updated_at
      WHERE nodes<>excluded.nodes`).run(workflowId, runId, JSON.stringify(nodes), now()),
    workflowNodeRuns: workflowId => q('SELECT run_id FROM workflow_run_nodes WHERE workflow_id=? ORDER BY updated_at DESC LIMIT 110').all(workflowId),
    workflowNodes: (workflowId, runId) => JSON.parse(q('SELECT nodes FROM workflow_run_nodes WHERE workflow_id=? AND run_id=?')
      .get(workflowId, runId)?.nodes ?? '[]'),
    studioRuns: id => q('SELECT * FROM studio_agent_runs WHERE agent_id=? ORDER BY created_at DESC,rowid DESC LIMIT 12').all(id),
    eggCli: () => studioSetting('egg_cli') ?? 'codex',
    setEggCli: cli => setStudioSetting('egg_cli', cli),
    eggModel: () => studioSetting('egg_model') ?? '',
    setEggModel: model => setStudioSetting('egg_model', model ?? ''),
    cliDirectory: cli => studioSetting('cli_directory/' + cli) ?? '',
    setCliDirectory: (cli, directory) => setStudioSetting('cli_directory/' + cli, directory),
    saveStudioAgent: input => tx(() => writeStudioAgent(input)),
    saveStudioWorkflow: input => tx(() => writeStudioWorkflow(input)),
    studio: () => ({ canRunAgents: true, agents: studioAgents(), workflows: q(`SELECT w.*,p.pinned_at FROM studio_workflows w
      LEFT JOIN studio_pins p ON p.workflow_id=w.id ORDER BY w.name`).all().map(withAgentRefs) }),
    dispatchHistory: () => q('SELECT id FROM dispatches ORDER BY created_at DESC,rowid DESC LIMIT 25').all().map(r => readDispatch(r.id))
  };
}
