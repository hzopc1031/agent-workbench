import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { readManifest, readRegistry } from './tool-plugins.mjs';

// Liu 2026-12-05 定：调度失败不重试，并直接通知本人。内核的失败通知卡片只进工作室，
// 这里把失败通知转进微信插件的发件箱，由既有 ClawBot 通道发出。
// Liu 2026-12-06 定：所有失败任务都要有微信通知。进程重启后重新扫描 open 的失败卡片，
// 已发过的撞 outbox.source_id 唯一键自动跳过，重启前没发出的（含重启窗口期）会补上。
const seen = new Set();

export function outboxFile() {
  const entry = readRegistry().plugins.find(item => item.id === 'clawbot');
  if (!entry || entry.enabled === false) throw Error('微信 ClawBot 通知插件未登记或已停用');
  return path.join(readManifest(entry.manifest).packageRoot, '.local', 'clawbot.sqlite');
}

const reason = card => /卡在：([^（]+)/.exec(card.text ?? '')?.[1] ?? String(card.text ?? '').slice(0, 80);

export function notifyAutoloopFailures(snapshot, { file = outboxFile(), now = Date.now } = {}) {
  const cards = snapshot.online ? snapshot.state?.cards ?? [] : [];
  const fresh = cards.filter(card => card.kind === 'notice' && card.state === 'open' && !seen.has(card.id));
  if (!fresh.length) return [];
  const db = new DatabaseSync(file);
  try {
    const pushed = [];
    for (const card of fresh) {
      seen.add(card.id);
      const text = `「${card.title}」没跑成：${reason(card)}`;
      const { changes } = db.prepare("INSERT INTO outbox(id,source_id,text,state,created_at,updated_at) VALUES (?,?,?,'queued',?,?) ON CONFLICT(source_id) DO NOTHING")
        .run('awb-' + randomUUID(), 'autoloop-fail/' + card.id, text, now(), now());
      if (changes === 1) pushed.push(text);
    }
    return pushed;
  } finally { db.close(); }
}
