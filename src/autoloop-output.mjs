import { closeSync, fstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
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

function readLogs(home, runId, stream, decode, attempt) {
  if (!Number.isSafeInteger(runId) || runId < 1) return null;
  try {
    const root = realpathSync(path.join(home, 'worker', 'runs'));
    const prefix = runId + '-';
    const attempts = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()
      && entry.name.startsWith(prefix) && /^\d+$/.test(entry.name.slice(prefix.length))
      && (attempt == null || entry.name === prefix + attempt));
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
      const decoded = decode(file);
      if (decoded) return decoded;
    }
  } catch { /* The run may be on another worker or its log may have expired. */ }
  return null;
}

export function readAutoloopOutput(home, run, kind) {
  if (run.state !== 'done') return null;
  return readLogs(home, run.id, 'stdout', file => {
    const source = readTail(file);
    const reply = finalReply(source, kind);
    const content = typeof reply === 'string' ? safeText(reply.split(/^```agent-autoloop\s*$/m)[0].trim()) : '';
    return content.length <= maxText ? content : content.slice(0, maxText) + '\n\n（结果过长，已截断）';
  });
}

export function readAutoloopWorkflowNodes(home, run, attempt) {
  if (run.state === 'queued' && !attempt) return null;
  return readLogs(home, run.id, 'stderr', file => {
    const nodes = new Map();
    function consume(line) {
      if (!line.startsWith(workflowEventPrefix)) return;
      let item;
      try { item = JSON.parse(line.slice(workflowEventPrefix.length), (_, value) => typeof value === 'string' ? safeText(value) : value); }
      catch { return; }
      if (!item || typeof item.id !== 'string' || !/^[\w-]{1,80}$/.test(item.id)
        || typeof item.name !== 'string' || typeof item.output !== 'string'
        || !['waiting', 'running', 'finished', 'failed', 'skipped'].includes(item.state)) return;
      nodes.set(item.id, { id: item.id, name: safeText(item.name).slice(0, 100),
        state: item.state, output: safeText(item.output),
        ...(item.stop === true && { stop: true }),
        ...(typeof item.startedAt === 'string' && Number.isFinite(Date.parse(item.startedAt)) && { startedAt: item.startedAt }),
        ...(typeof item.finishedAt === 'string' && Number.isFinite(Date.parse(item.finishedAt)) && { finishedAt: item.finishedAt }),
        ...(typeof item.inputSent === 'boolean' && { inputSent: item.inputSent }),
        ...(Object.hasOwn(item, 'value') && { value: item.value }),
        ...(item.fields && typeof item.fields === 'object' && !Array.isArray(item.fields) && { fields: item.fields }),
        ...(nodes.get(item.id)?.input !== undefined && { input: nodes.get(item.id).input }),
        ...(typeof item.input === 'string' && { input: safeText(item.input) }),
        ...(item.invocation && typeof item.invocation === 'object' && !Array.isArray(item.invocation) && { invocation: item.invocation }) });
    }
    const fd = openSync(file, 'r');
    try {
      const buffer = Buffer.alloc(65536);
      const decoder = new StringDecoder('utf8');
      const size = fstatSync(fd).size;
      let rest = '';
      for (let offset = 0; offset < size;) {
        const sizeRead = readSync(fd, buffer, 0, Math.min(buffer.length, size - offset), offset);
        if (!sizeRead) break;
        offset += sizeRead;
        const lines = (rest + decoder.write(buffer.subarray(0, sizeRead))).split('\n');
        rest = lines.pop();
        lines.forEach(consume);
      }
      consume(rest + decoder.end());
    } finally { closeSync(fd); }
    return nodes.size ? [...nodes.values()] : null;
  }, attempt);
}
