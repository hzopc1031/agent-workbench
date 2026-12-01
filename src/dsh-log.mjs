import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { zstdDecompressSync } from 'node:zlib';
import { projectKey } from './store.mjs';

export function indexLogs(base, ids) {
  const files = new Map(), sessions = path.join(base, 'sessions');
  for (const group of readdirSync(sessions, { withFileTypes: true })) {
    if (!group.isDirectory() || group.isSymbolicLink()) continue;
    const groupPath = path.join(sessions, group.name);
    for (const dir of readdirSync(groupPath, { withFileTypes: true })) {
      if (!dir.isDirectory() || dir.isSymbolicLink() || !ids.has(dir.name)) continue;
      const folder = path.join(groupPath, dir.name);
      const candidates = readdirSync(folder).filter(name => /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(name))
        .sort((a, b) => Number(b.match(/\.v(\d+)/)?.[1] ?? 0) - Number(a.match(/\.v(\d+)/)?.[1] ?? 0));
      if (!candidates.length) continue;
      const file = path.join(folder, candidates[0]);
      let stat;
      try { stat = lstatSync(file); } catch { continue; }
      if (stat.isFile() && stat.size > 0 && stat.size <= 8 * 1024 * 1024
        && (!files.has(dir.name) || files.get(dir.name).mtime < stat.mtimeMs)) {
        files.set(dir.name, { file, mtime: stat.mtimeMs });
      }
    }
  }
  return files;
}

export function readVisible(file, id, cwd) {
  const bytes = readFileSync(file), decoder = new StringDecoder('utf8');
  const messages = [];
  let rest = '', total = 0, header, latestAt = null;
  function consume(line) {
    if (!line.trim()) return;
    const item = JSON.parse(line);
    if (!header) {
      header = item;
      if (item.type !== 'session' || item.version !== 4 || item.id !== id || !item.cwd
        || projectKey(item.cwd) !== projectKey(cwd)) throw new Error('会话归属或日志格式未核实');
    }
    latestAt = item.time ?? latestAt;
    if (item.type !== 'assistant/message') return;
    const parts = item.data?.message?.content;
    if (!Array.isArray(parts)) return;
    const text = parts.filter(part => part.type === 'text' && typeof part.text === 'string')
      .map(part => part.text).join('\n');
    messages.push({ completedAt: item.time, items: [{ type: 'agentMessage', text }] });
    if (messages.length > 4) messages.shift();
  }
  function frame(buffer) {
    total += buffer.length;
    if (total > 16 * 1024 * 1024) throw new Error('日志超过读取限额');
    const lines = (rest + decoder.write(buffer)).split('\n');
    rest = lines.pop();
    lines.forEach(consume);
  }
  if (file.endsWith('.zstd')) {
    for (let offset = 0; offset < bytes.length;) {
      const result = zstdDecompressSync(bytes.subarray(offset), { info: true, maxOutputLength: 8 * 1024 * 1024 });
      if (!result.engine.bytesWritten) throw new Error('日志帧未前进');
      frame(result.buffer);
      offset += result.engine.bytesWritten;
    }
  } else frame(bytes);
  const tail = rest + decoder.end();
  if (tail) {
    // The active session may be halfway through appending a record.
    try { consume(tail); } catch (error) { if (!header || !(error instanceof SyntaxError)) throw error; }
  }
  if (!header) throw new Error('没有日志头');
  return { latestAt, messages: messages.reverse() };
}
