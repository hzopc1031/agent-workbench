import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { readManifest, readRegistry } from './tool-plugins.mjs';

// Liu 2026-12-05 定：调度失败不重试，并直接通知本人。内核的失败通知卡片只进工作室，
// 这里把新出现的失败通知转进微信插件的发件箱，由既有 ClawBot 通道发出。
const seen = new Set();
let seeded = false;

export function outboxFile() {
  const entry = readRegistry().plugins.find(item => item.id === 'clawbot');
  if (!entry || entry.enabled === false) throw Error('微信 ClawBot 通知插件未登记或已停用');
  return path.join(readManifest(entry.manifest).packageRoot, '.local', 'clawbot.sqlite');
}

const reason = card => /卡在：([^（]+)/.exec(card.text ?? '')?.[1] ?? String(card.text ?? '').slice(0, 80);

export function notifyAutoloopFailures(snapshot, { file = outboxFile(), now = Date.now, seed } = {}) {
  const cards = snapshot.online ? snapshot.state?.cards ?? [] : [];
  // 进程启动后第一轮只认卡片，不补发历史失败；微信侧再由 source_id 去重兜住重启。
  if (!seeded) {
    seeded = true;
    if (seed !== false) { for (const card of cards) seen.add(card.id); return []; }
  }
  const fresh = cards.filter(card => card.kind === 'notice' && !seen.has(card.id));
  if (!fresh.length) return [];
  const db = new DatabaseSync(file);
  try {
    const pushed = [];
    for (const card of fresh) {
      seen.add(card.id);
      const text = `「${card.title}」没跑成：${reason(card)}`;
      db.prepare("INSERT INTO outbox(id,source_id,text,state,created_at,updated_at) VALUES (?,?,?,'queued',?,?) ON CONFLICT(source_id) DO NOTHING")
        .run('awb-' + randomUUID(), 'autoloop-fail/' + card.id, text, now(), now());
      pushed.push(text);
    }
    return pushed;
  } finally { db.close(); }
}
