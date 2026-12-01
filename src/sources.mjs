import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { digest, projectKey, safeText } from './store.mjs';
import { indexLogs, readVisible } from './dsh-log.mjs';

const clock = () => new Date().toISOString();
function asDate(value) {
  const numeric = typeof value === 'number' && value < 1e12 ? value * 1000 : value;
  const date = new Date(numeric ?? NaN);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
const directory = cwd => {
  try { return typeof cwd === 'string' && path.isAbsolute(cwd) && path.dirname(cwd) !== cwd && statSync(cwd).isDirectory(); }
  catch { return false; }
};
export function findCli(name, windowsExtension, cliDirectory) {
  const exe = process.platform === 'win32' ? name + windowsExtension : name;
  const directories = cliDirectory ? [cliDirectory] : (process.env.PATH ?? '').split(path.delimiter);
  return directories.filter(Boolean).map(dir => path.resolve(dir.replace(/^"|"$/g, ''), exe)).find(file => {
    try { return statSync(file).isFile(); } catch { return false; }
  });
}

export async function withCodex(fn, { options = [], cwd, cliDirectory } = {}) {
  const exe = findCli('codex', '.exe', cliDirectory);
  if (!exe) throw new Error('未找到 Codex CLI');
  const processHandle = spawn(exe, ['app-server', '--stdio', ...options],
    { cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const lines = createInterface({ input: processHandle.stdout });
  const events = new EventEmitter();
  const pending = new Map();
  let serial = 0, closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const operation of pending.values()) {
      clearTimeout(operation.timer);
      operation.reject(new Error('Codex 连接已关闭'));
    }
    pending.clear();
    events.emit('closed');
  };
  processHandle.on('error', close);
  processHandle.on('exit', close);
  processHandle.stdin.on('error', close);
  lines.on('line', text => {
    let message;
    try { message = JSON.parse(text); } catch { return; }
    if (message.id === undefined && message.method) {
      events.emit('notification', message.method, message.params);
      return;
    }
    const operation = pending.get(message.id);
    if (!operation) return;
    pending.delete(message.id);
    clearTimeout(operation.timer);
    if (message.error) operation.reject(new Error('Codex 未接受该请求'));
    else operation.resolve(message.result);
  });
  const rpc = (method, params = {}) => new Promise((resolve, reject) => {
    if (closed) return reject(new Error('Codex 连接不可用'));
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('Codex 请求超时'));
    }, 4500);
    pending.set(id, { resolve, reject, timer });
    processHandle.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  try {
    await rpc('initialize', {
      clientInfo: { name: 'agent-workbench-local', title: 'Agent 工作台', version: '0.1.0' },
      capabilities: { experimentalApi: true }
    });
    processHandle.stdin.write('{"jsonrpc":"2.0","method":"initialized"}\n');
    return await fn(rpc, events);
  } finally {
    close();
    lines.close();
    processHandle.stdin.end();
    processHandle.kill();
  }
}

// Extract only explicitly labelled status lines from visible assistant replies.
function reportedStatuses(turns) {
  const labels = new Set();
  const results = [];
  for (const turn of turns) {
    const at = asDate(turn.completedAt ?? turn.startedAt);
    for (const item of [...(turn.items ?? [])].reverse()) {
      if (item.type !== 'agentMessage' || typeof item.text !== 'string') continue;
      for (const line of item.text.split('\n')) {
        const match = line.match(/^\s*(?:[-*]\s+)?(?:\*\*)?(已完成|待处理|待办|正在进行|下一步|阻塞|待确认)(?:\*\*)?\s*[:：]\s*(?:\*\*)?(.+)/);
        if (!match || labels.has(match[1]) || /cookie|token|secret|password|api.?key|密码|凭据|私钥/i.test(match[2])) continue;
        labels.add(match[1]);
        results.push({ label: match[1], text: safeText(match[2]).slice(0, 240), at });
        if (results.length >= 4) return results;
      }
    }
  }
  return results;
}

async function codexSnapshot({ includeUpdates, projectId, cliDirectory } = {}) {
  return withCodex(async rpc => {
    const readPages = async (method, extra) => {
      let cursor, pages = 0;
      const data = [];
      do {
        const result = await rpc(method, { ...extra, limit: 100, ...(cursor ? { cursor } : {}) });
        if (!Array.isArray(result?.data)) throw new Error('项目或会话清单格式未知');
        data.push(...result.data);
        if (result.nextCursor && result.nextCursor === cursor) throw new Error('清单游标无进展');
        cursor = result.nextCursor;
      } while (cursor && ++pages < 4);
      return { data, truncated: Boolean(cursor) };
    };
    const [registered, threads] = await Promise.allSettled([
      readPages('project/list', {}),
      readPages('thread/list', { archived: false, useStateDbOnly: true })
    ]);
    if (registered.status !== 'fulfilled' && threads.status !== 'fulfilled')
      throw new Error('项目和会话均无法读取');
    const index = new Map();
    const insert = (cwd, title) => {
      const id = projectKey(cwd);
      if (!index.has(id)) index.set(id, { cwd, name: safeText(title || path.basename(cwd)).slice(0, 120), links: [] });
      return index.get(id);
    };
    const projectRows = registered.value?.data ?? [];
    for (const project of projectRows) {
      for (const root of project.roots ?? []) {
        if (directory(root.path)) insert(root.path, project.name);
      }
    }
    const threadRows = threads.value?.data ?? [];
    for (const thread of threadRows) {
      if (!thread.id || thread.parentThreadId || thread.attachedToThreadId || !directory(thread.cwd)) continue;
      insert(thread.cwd).links.push({
        id: thread.id, title: safeText(thread.name || '未命名会话').slice(0, 120),
        at: asDate(thread.updatedAt)
      });
    }
    let queueReadable = false;
    const sample = [...index.values()].find(p => p.links.length)?.links[0];
    if (sample) {
      try { queueReadable = Array.isArray((await rpc('thread/queue/list', { threadId: sample.id, limit: 1 })).data); }
      catch { /* Do not enable notification if the queue cannot be checked. */ }
    }
    const scope = [
      registered.status === 'fulfilled' ? '已读取 CLI 项目' : 'CLI 项目列表未核实',
      threads.status === 'fulfilled' ? '已读取本机非归档会话的元数据' : '会话列表未核实',
      registered.value?.truncated || threads.value?.truncated ? '清单仍有后续页' : null
    ].filter(Boolean).join('，');
    const updates = [];
    let read = 0, requested = 0;
    if (includeUpdates) {
      const eligible = [...index.entries()]
        .filter(([id]) => !projectId || id === projectId)
        .map(([id, project]) => ({ projectId: id, link: project.links[0] })).filter(item => item.link);
      eligible.sort((a, b) => (b.link.at ?? '').localeCompare(a.link.at ?? ''));
      const recent = eligible.slice(0, 16);
      requested = eligible.length;
      for (let start = 0; start < recent.length; start += 4) {
        await Promise.all(recent.slice(start, start + 4).map(async ({ projectId, link }) => {
          try {
            const response = await rpc('thread/turns/list', {
              threadId: link.id, limit: 3, sortDirection: 'desc', itemsView: 'full'
            });
            if (!Array.isArray(response?.data)) return;
            read++;
            for (const item of reportedStatuses(response.data))
              updates.push({ ...item, projectId, agent: 'codex', threadId: link.id, title: link.title, at: item.at ?? link.at });
          } catch { /* Unavailable history is represented in the coverage count. */ }
        }));
      }
    }
    return {
      projects: [...index.values()],
      check: { state: 'partial', note: scope + (includeUpdates ? '。读取了 ' + read + '/' + requested
        + ' 个项目最近会话的近三轮，仅摘录明确标注的状态。' : '。') + '活动时间不能判定任务完成。', queueReadable },
      updates,
      preserveLinks: threads.status !== 'fulfilled'
    };
  }, { cliDirectory });
}

function dshSnapshot({ includeUpdates, projectId } = {}) {
  const base = process.env.DSH_HOME || path.join(homedir(), '.dsh');
  const manifest = JSON.parse(readFileSync(path.join(base, 'storages', 'workspace.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (manifest.unit?.version !== 2 || !Array.isArray(manifest.global?.workspaceIds))
    throw new Error('DSH 工作区格式未核实');
  const archived = new Set(manifest.global.archivedSessionIds ?? []);
  const projects = [];
  for (const id of manifest.global.workspaceIds) {
    const workspace = manifest.tables?.workspaces?.[id];
    if (!directory(workspace?.path)) continue;
    projects.push({
      cwd: workspace.path, name: safeText(workspace.title || path.basename(workspace.path)).slice(0, 120),
      links: (workspace.sessionIds ?? []).filter(session => typeof session === 'string' && !archived.has(session))
        .map(session => ({ id: session, title: '登记会话' }))
    });
  }
  const updates = [];
  let read = 0, requested = 0;
  if (includeUpdates) {
    const selected = projects.filter(p => !projectId || projectKey(p.cwd) === projectId).filter(p => p.links.length);
    let files;
    try { files = indexLogs(base, new Set(selected.flatMap(p => p.links.map(link => link.id)))); }
    catch { files = new Map(); }
    requested = selected.length;
    for (const p of selected.slice(0, 16)) {
      const sources = p.links.filter(link => files.has(link.id))
        .sort((a, b) => files.get(b.id).mtime - files.get(a.id).mtime);
      for (const link of sources.slice(0, 3)) {
        try {
          const result = readVisible(files.get(link.id).file, link.id, p.cwd);
          read++;
          link.at = asDate(result.latestAt);
          for (const item of reportedStatuses(result.messages)) updates.push({
            ...item, projectId: projectKey(p.cwd), agent: 'dsh', threadId: link.id,
            title: link.title, at: item.at ?? link.at
          });
          break;
        } catch { /* Coverage shows the project if no recent candidate could be read. */ }
      }
    }
  }
  return {
    projects, updates, check: {
      state: 'partial',
      note: '已读取 DSH 登记项目与会话。' + (includeUpdates ? '读取了 ' + read + '/' + requested
        + ' 个项目的近期可读会话，只摘录明确标注的状态。' : '') + '实时活动未核实。',
      observedAt: asDate(statSync(path.join(base, 'storages', 'workspace.json')).mtimeMs)
    }
  };
}

function grokSnapshot() {
  const file = path.join(homedir(), '.agent-workbench-bridge', 'grok', 'poll.json');
  if (!existsSync(file)) return { check: { state: 'unavailable', note: '未见本机轮询记录。可接收主动汇报。' } };
  return {
    check: {
      state: 'partial', observedAt: asDate(statSync(file).mtimeMs),
      note: '只读取了本机桥接文件的更新时间，实时领取和执行未核实。'
    }
  };
}

const adapters = { codex: codexSnapshot, dsh: dshSnapshot, grok: grokSnapshot };
export async function collect(agent, options) {
  try {
    const snapshot = await adapters[agent](options);
    return { agent, ...snapshot, check: { ...snapshot.check, checkedAt: clock() } };
  } catch {
    return { agent, check: { state: 'unavailable', note: '本次无法读取。已有记录仍可查看。', checkedAt: clock() } };
  }
}

export async function pushCodex({ threadId, cwd, key, text, beforeSend, cliDirectory }) {
  try {
    return await withCodex(async rpc => {
      const { thread } = await rpc('thread/read', { threadId, includeTurns: false });
      if (!thread?.cwd || projectKey(thread.cwd) !== projectKey(cwd))
        return { state: 'failed', receipt: '原会话目录已变化，投递已停止。' };
      const h = digest(key);
      const clientUserMessageId = h.slice(0, 8) + '-' + h.slice(8, 12) + '-5' + h.slice(13, 16)
        + '-8' + h.slice(17, 20) + '-' + h.slice(20, 32);
      const list = async () => {
        const result = await rpc('thread/queue/list', { threadId, limit: 100 });
        if (!Array.isArray(result?.data)) throw new Error('无法读回原会话队列');
        return result.data.find(row => row.clientUserMessageId === clientUserMessageId);
      };
      const sameContent = row => row?.id && row.input?.[0]?.text === text;
      const prior = await list();
      if (prior) return sameContent(prior)
        ? { state: 'queued', receipt: prior.id }
        : { state: 'unknown', receipt: '同一通知编号的队列内容不一致。' };
      beforeSend();
      try {
        await rpc('thread/queue/add', { threadId, input: [{ type: 'text', text, text_elements: [] }], clientUserMessageId });
        const current = await list();
        if (sameContent(current)) return { state: 'queued', receipt: current.id };
      } catch { /* Receipt is uncertain and must not be retried automatically. */ }
      return { state: 'unknown', receipt: '未读回对应队列记录。请先核实原会话。' };
    }, { cliDirectory });
  } catch {
    return { state: 'failed', receipt: '无法核对原会话或队列，未发起提交。' };
  }
}
