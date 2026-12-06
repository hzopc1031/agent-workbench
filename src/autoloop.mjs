import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { failure, safeText } from './store.mjs';
import { readAutoloopOutput, readAutoloopWorkflowNodes } from './autoloop-output.mjs';
import { readAutoloopCliInvocation } from './cli-invocation.mjs';
import { isSkillName } from './studio-skills.mjs';

export const autoloopBase = 'http://127.0.0.1:8787/scheduler';
export const autoloopHome = fileURLToPath(new URL('../runtime/', import.meta.url));
export const autoloopCommit = '8e60f0474da01535b037ea5f4634004b3cf64ef4';
export const autoloopWorker = 'agent-workbench-local';
export const emptyRules = () => ({ timezone: 'Asia/Shanghai', sources: { local: { name: '工作台' } }, agents: {}, rules: [] });
const parser = () => import('../vendor/agent-autoloop/protocol/rules.ts');
export const studioTarget = (kind, id) => 'agent-workbench-' + kind + '-' + id;
// Installations created before the rename keep their targets (yiwen-<kind>-<id>) and worker (yiwen-local).
export const legacyStudioTarget = (kind, id) => 'yiwen-' + kind + '-' + id;
export const studioTargetPattern = /^(?:agent-workbench|yiwen)-(agent|workflow)-(.+)$/;
const studioBinding = target => {
  const match = studioTargetPattern.exec(target);
  return match ? { botKind: match[1], botId: match[2] } : {};
};
const targetIn = (file, kind, id) => Object.hasOwn(file.agents ?? {}, legacyStudioTarget(kind, id))
  || (file.rules ?? []).some(rule => rule.to === legacyStudioTarget(kind, id)) ? legacyStudioTarget(kind, id) : studioTarget(kind, id);

function withAgentSkills(rule, kind, bot) {
  if (kind !== 'agent' || bot.execution?.skills === undefined) return rule;
  const entry = { ...rule };
  const names = bot.execution.skills.filter(isSkillName);
  if (names.length) entry.skill = names.join(', ');
  else delete entry.skill;
  return entry;
}

export function readAutoloopJson(home, file) {
  try { return JSON.parse(readFileSync(path.join(home, file), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; return null; }
}

export function writeAutoloopJson(home, file, value) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const target = path.join(home, file), temporary = path.join(home, '.' + file + '.' + randomUUID());
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  try { renameSync(temporary, target); }
  finally { try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
}

export async function validateAutoloopRules(rules, now = Date.now()) {
  let parseRules;
  try { ({ parseRules } = await parser()); }
  catch { throw failure(503, 'Autoloop 固定版本源码未就绪'); }
  try { parseRules(JSON.stringify(rules), now, 'Asia/Shanghai'); }
  catch (error) { throw failure(400, safeText(error.message)); }
}

export function createAutoloop({ home = autoloopHome, request = fetch, base = autoloopBase,
  rulesFile = process.env.AGENT_AUTOLOOP_RULES || path.join(home, 'rules.json') } = {}) {
  const rulesDirectory = path.dirname(rulesFile), rulesName = path.basename(rulesFile);
  const readRules = () => readAutoloopJson(rulesDirectory, rulesName) ?? emptyRules();
  const writeRules = rules => writeAutoloopJson(rulesDirectory, rulesName, rules);
  const outputCache = new Map();

  function output(run, kind) {
    const key = `${run.id}/${run.finishedAt}`;
    if (outputCache.has(key)) return outputCache.get(key);
    const found = readAutoloopOutput(home, run, kind);
    if (found) {
      if (outputCache.size >= 120) outputCache.delete(outputCache.keys().next().value);
      outputCache.set(key, found);
    }
    return found;
  }

  async function call(route, payload, source = false) {
    let config;
    try { config = readAutoloopJson(home, 'config.json'); }
    catch { throw failure(503, 'Autoloop 本机配置无法读取'); }
    if (!config) throw failure(503, 'Autoloop 尚未初始化');
    const token = source ? config.source?.key : config.owner;
    if (config.url !== base || typeof token !== 'string' || !token)
      throw failure(503, 'Autoloop 本机连接配置不匹配');
    let res, data;
    try {
      res = await request(base + route, {
        method: payload === undefined ? 'GET' : 'POST', redirect: 'error', signal: AbortSignal.timeout(3500),
        headers: { Authorization: 'Bearer ' + token, ...(payload !== undefined && { 'Content-Type': 'application/json' }) },
        ...(payload !== undefined && { body: JSON.stringify(payload) })
      });
      data = await res.json();
    } catch {
      throw failure(503, payload === undefined ? 'Autoloop 当前未连通' : 'Autoloop 未返回回执，请先核对原规则、事件或轮次状态。');
    }
    if (!res.ok) throw failure(res.status >= 400 && res.status < 500 ? res.status : 502,
      res.status === 401 || res.status === 403 ? 'Autoloop 本机身份校验失败' : safeText(data?.error ?? 'Autoloop 请求失败'));
    return data;
  }

  function definitions() {
    const file = readRules();
    return {
      timezone: file.timezone ?? 'Asia/Shanghai', sources: Object.keys(file.sources), channels: Object.keys(file.channels ?? {}),
      rules: file.rules.map(rule => ({ ...rule, ...studioBinding(rule.to) }))
    };
  }

  async function status() {
    // A wrong rules file leaves the scheduler on its last valid rules, so the page says so instead of showing times that are not in effect.
    let configuration = null, rulesProblem;
    try { configuration = definitions(); await validateAutoloopRules(readRules()); }
    catch (error) { rulesProblem = error.message; }
    try { return { online: true, configuration, rulesProblem, state: await call('/v1/state') }; }
    catch (error) { return { online: false, configuration, rulesProblem, note: error.message }; }
  }

  let saving = Promise.resolve();
  function serialize(change) {
    const saved = saving.then(change);
    saving = saved.catch(() => {});
    return saved;
  }

  // The worker name comes from the running hub's config, so older installations keep their worker.
  const workerName = () => readAutoloopJson(home, 'config.json')?.worker?.name || autoloopWorker;

  function buildAgentEntry({ kind, bot, executable, workflowCommand, access = 'read' }) {
    const worker = workerName();
    const codexModel = bot.model || process.env.CODEX_MODEL || 'gpt-6.2-sol';
    const agyModel = bot.model || process.env.AGY_MODEL || '';
    return kind === 'workflow' || workflowCommand
      ? { name: bot.name, worker, use: 'command', command: workflowCommand, access: 'read', maxActive: 1, timeout: 25 }
      : bot.cli === 'agy'
        ? { name: bot.name, worker, use: 'command',
          command: [executable, '--print', '{prompt}', '--mode', 'plan', '--disable-slash-commands', ...(agyModel ? ['--model', agyModel] : [])],
          access: 'read', maxActive: 1, timeout: 25 }
        : { name: bot.name, worker, use: bot.cli, access,
          ...(bot.cli === 'codex' && { model: codexModel }), program: executable, maxActive: 1 };
  }

  // Native access belongs to a shared runner. Preserve a provisioned editable
  // workspace on ordinary edits, without extending it to another directory.
  function retainedAccess(file, to, bot, cwd, ruleName) {
    const current = file.agents[to];
    if (current?.use !== 'codex' || bot.cli !== 'codex' || current.access !== 'edit') return 'read';
    const rules = file.rules.filter(r => r.to === to);
    if (!rules.length) return 'read';
    if (cwd && rules.some(r => path.resolve(r.cwd) !== path.resolve(cwd))) {
      if (rules.some(r => r.name !== ruleName))
        throw failure(409, '这些定时规则共享可写工作目录，请为其他目录选择独立 Bot');
      return 'read';
    }
    return 'edit';
  }

  function saveRule({ rule, kind, bot, executable, workflowCommand, cwd }) {
    return serialize(async () => {
      const file = readRules(), to = targetIn(file, kind, bot.id);
      const existing = file.rules.find(candidate => candidate.name === rule.name);
      if (existing && existing.to !== to) throw failure(409, '已有同名规则，绑定到其他 Bot 或本地配置');
      file.agents[to] = buildAgentEntry({ kind, bot, executable, workflowCommand,
        access: kind === 'agent' && !workflowCommand ? retainedAccess(file, to, bot, cwd, rule.name) : 'read' });
      const task = rule.prompt || bot.execution?.task || bot.description;
      const entry = withAgentSkills({ ...rule, to, cwd, ...(task ? { prompt: task } : {}) }, kind, bot);
      if (entry.prompt === '') delete entry.prompt;
      file.rules = existing ? file.rules.map(candidate => candidate === existing ? entry : candidate) : [...file.rules, entry];
      await validateAutoloopRules(file);
      writeRules(file);
      return { name: entry.name, ...studioBinding(to), when: entry.when };
    });
  }

  function syncBotAgent({ kind, bot, executable, workflowCommand }) {
    return serialize(async () => {
      const file = readRules(), to = targetIn(file, kind, bot.id);
      if (!Object.hasOwn(file.agents, to)) return false;
      if (kind === 'workflow' && !workflowCommand) return false;
      const current = file.agents[to];
      const runner = current.use === 'command' && (current.command ?? []).some(part => String(part).includes('run-bot-workflow')) ? current.command : undefined;
      const backToNative = executable && !bot.execution?.toolId && bot.execution?.skills?.length === 0;
      const command = workflowCommand ?? (backToNative ? undefined : runner);
      const next = kind === 'agent' && !executable && !command ? current
        : buildAgentEntry({ kind, bot, executable, workflowCommand: command,
          access: kind === 'agent' && !command ? retainedAccess(file, to, bot) : 'read' });
      const rules = file.rules.map(rule => rule.to === to ? withAgentSkills(rule, kind, bot) : rule);
      if (JSON.stringify(current) === JSON.stringify(next) && JSON.stringify(file.rules) === JSON.stringify(rules)) return false;
      file.agents[to] = next;
      file.rules = rules;
      await validateAutoloopRules(file);
      writeRules(file);
      return true;
    });
  }

  // Update bound global runners together. Workflow commands already load their nodes from the DB.
  function switchAgentRunners(entries, commit) {
    return serialize(async () => {
      const before = readRules(), next = structuredClone(before);
      let changed = false;
      for (const { bot, executable, workflowCommand } of entries) {
        const to = targetIn(next, 'agent', bot.id);
        if (!Object.hasOwn(next.agents, to)) continue;
        const runner = buildAgentEntry({kind:'agent', bot, executable, workflowCommand,
          access:workflowCommand ? 'read' : retainedAccess(next, to, bot)});
        if (JSON.stringify(next.agents[to]) !== JSON.stringify(runner)) {
          next.agents[to] = runner; changed = true;
        }
      }
      if (!changed) return commit();
      await validateAutoloopRules(next);
      if (JSON.stringify(before) !== JSON.stringify(readRules())) throw failure(409,'定时配置刚刚发生变化，请重试');
      writeRules(next);
      try { return commit(); }
      catch (error) { writeRules(before); throw error; }
    });
  }

  function removeBotRules(kind, id) {
    return serialize(async () => {
      const file = readRules(), to = targetIn(file, kind, id);
      const names = file.rules.filter(rule => rule.to === to).map(rule => rule.name);
      if (!names.length && !Object.hasOwn(file.agents, to)) return [];
      const snapshot = await status();
      const active = rules => rules.some(line => names.includes(line.name) && (line.totals?.running || line.totals?.unknown));
      if (snapshot.online) {
        const lines = snapshot.state.lines;
        if (active(lines)) throw failure(409, '该 Bot 仍有执行中或结果未知的自动化轮次');
        for (const line of lines.filter(line => names.includes(line.name) && !line.paused))
          await call('/v1/rules/' + encodeURIComponent(line.name) + '/pause', { reason: '移除 Bot 的绑定规则' });
        if (active((await call('/v1/state')).lines)) throw failure(409, '规则已暂停，请先核对正在执行的轮次');
      } else {
        const reachable = await request(base + '/healthz', { redirect: 'error', signal: AbortSignal.timeout(1200) }).catch(error => {
          if (error.cause?.code === 'ECONNREFUSED') return false;
          throw failure(503, '无法判断 Autoloop 的运行状态');
        });
        if (reachable) throw failure(503, 'Autoloop 仍在运行，请先恢复本机连接');
      }
      if (JSON.stringify(readRules()) !== JSON.stringify(file)) throw failure(409, '规则文件刚刚被更新，请重新读取');
      file.rules = file.rules.filter(rule => rule.to !== to);
      if (file.elsewhere) file.elsewhere = file.elsewhere.filter(rule => rule.to !== to);
      delete file.agents[to];
      await validateAutoloopRules(file);
      writeRules(file);
      if (snapshot.online) {
        for (let tries = 0; tries < 25; tries++) {
          const current = await call('/v1/state');
          if (current.lines.every(line => !names.includes(line.name))) {
            for (const paused of current.pauses ?? []) if (names.includes(paused.name))
              await call('/v1/rules/' + encodeURIComponent(paused.name) + '/resume', {});
            return names;
          }
          await delay(160);
        }
        throw failure(503, '规则已从文件移除，正在等待 Autoloop 确认卸载');
      }
      return names;
    });
  }

  return { status, saveRule, syncBotAgent, switchAgentRunners, removeBotRules, call, definitions, output,
    workflowNodes: run => readAutoloopWorkflowNodes(home, run,
      run.state === 'queued' ? run.attempts : run.state === 'claimed' && Number.isSafeInteger(run.attempts) ? run.attempts + 1 : undefined),
    cliInvocation: runId => readAutoloopCliInvocation(home, runId) };
}
