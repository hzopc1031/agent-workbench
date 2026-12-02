import { closeSync, fstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { safeText } from './store.mjs';
import { workflowEventPrefix } from './workflow-graph.mjs';

const maxBytes = 4 * 1024 * 1024;
const maxText = 24000;

function readTail(file) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size, start = Math.max(0, size - maxBytes);
    const result = Buffer.alloc(size - start);
    const bytes = readSync(fd, result, 0, result.length, start);
    const data = result.subarray(0, bytes).toString('utf8');
    return start ? data.slice(data.indexOf('\n') + 1) : data;
  } finally { closeSync(fd); }
}

function finalReply(raw, kind) {
  if (kind === 'workflow') return raw;
  const events = raw.split(/\r?\n/).flatMap(line => {
    try { return [JSON.parse(line)]; } catch { return []; }
  });
  if (events.some(event => event?.type === 'turn.completed'))
    return events.findLast(event => event?.type === 'item.completed' && event.item?.type === 'agent_message')?.item.text;
  const dshFinal = events.findLast(event => event?.type === 'final' && event.reason?.kind === 'completed')?.text;
  if (dshFinal) return dshFinal;
  const envelope = events.findLast(event => typeof event?.response === 'string' && event.response.trim());
  if (envelope) return envelope.response;
  if (!events.length && raw.trim()) return raw;
  return undefined;
}

function readLogs(home, runId, stream, decode) {
  if (!Number.isSafeInteger(runId) || runId < 1) return null;
  try {
    const root = realpathSync(path.join(home, 'worker', 'runs'));
    const prefix = runId + '-';
    const attempts = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()
      && entry.name.startsWith(prefix) && /^\d+$/.test(entry.name.slice(prefix.length)));
    attempts.sort((a, b) => Number(b.name.slice(prefix.length)) - Number(a.name.slice(prefix.length)));
    if (!attempts.length) return null;
    const directory = path.join(root, attempts[0].name);
    const pattern = new RegExp('^' + stream + '-(\\d+)\\.log$');
    const logs = readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isFile() && pattern.test(entry.name));
    logs.sort((a, b) => Number(b.name.slice(7, -4)) - Number(a.name.slice(7, -4)));
    for (const log of logs) {
      const file = realpathSync(path.join(directory, log.name));
      const relative = path.relative(root, file);
      if (path.isAbsolute(relative) || relative.split(path.sep)[0] !== attempts[0].name) continue;
      const decoded = decode(readTail(file));
      if (decoded) return decoded;
    }
  } catch { /* The run may be on another worker or its log may have expired. */ }
  return null;
}

export function readAutoloopOutput(home, run, kind) {
  if (run.state !== 'done') return null;
  return readLogs(home, run.id, 'stdout', source => {
    const reply = finalReply(source, kind);
    const content = typeof reply === 'string' ? safeText(reply.split(/^```agent-autoloop\s*$/m)[0].trim()) : '';
    return content.length <= maxText ? content : content.slice(0, maxText) + '\n\n（结果过长，已截断）';
  });
}

export function readAutoloopWorkflowNodes(home, run) {
  if (run.state === 'queued') return null;
  return readLogs(home, run.id, 'stderr', source => {
    const nodes = new Map();
    for (const line of source.split(/\r?\n/)) {
      if (!line.startsWith(workflowEventPrefix)) continue;
      let item;
      try { item = JSON.parse(line.slice(workflowEventPrefix.length)); } catch { continue; }
      if (!item || typeof item.id !== 'string' || !/^[\w-]{1,80}$/.test(item.id)
        || typeof item.name !== 'string' || typeof item.output !== 'string'
        || !['waiting', 'running', 'finished', 'failed', 'skipped'].includes(item.state)) continue;
      nodes.set(item.id, { id: item.id, name: safeText(item.name).slice(0, 100),
        state: item.state, output: safeText(item.output).slice(0, 16100) });
    }
    return nodes.size ? [...nodes.values()] : null;
  });
}
