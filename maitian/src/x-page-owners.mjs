// X 专用浏览器里，任务自己开的页面记下创建进程；进程不在了，下一轮就把这些页面关掉。
// 常驻启动页不登记，所以不会被清；还在跑的进程的页面也不动，多任务并行时不会互相拆台。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeOwnedXTarget } from './x-owned-target.mjs';

const folder = () => process.env.X_PAGE_OWNERS || path.join(os.tmpdir(), 'dsh-x-pages');

export function hasXPageMarks() {
  const dir = folder();
  return fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
}

export function ownXPage(targetId) {
  fs.mkdirSync(folder(), { recursive: true });
  fs.writeFileSync(path.join(folder(), targetId + '.json'), JSON.stringify({ pid: process.pid, at: Date.now() }));
}

export function disownXPage(targetId) {
  try { fs.unlinkSync(path.join(folder(), targetId + '.json')); } catch { /* 已经不在 */ }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

// 关掉创建进程已退出的页面；单个失败只记下来，继续处理其余页面。
export async function closeDeadXPages(browser) {
  if (!hasXPageMarks()) return { closed: 0, failed: [] };
  const dir = folder();
  const pages = new Set((await browser.send('Target.getTargets')).targetInfos
    .filter(target => target.type === 'page').map(target => target.targetId));
  let closed = 0;
  const failed = [];
  for (const file of fs.readdirSync(dir)) {
    const targetId = file.replace(/\.json$/, '');
    if (!pages.has(targetId)) { disownXPage(targetId); continue; }
    let owner;
    try { owner = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { continue; }
    if (!Number.isInteger(owner.pid) || alive(owner.pid)) continue;
    try {
      const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
      await browser.send('Page.enable', {}, sessionId);
      await closeOwnedXTarget(browser, targetId, { sessionId });
      disownXPage(targetId);
      closed++;
    } catch (error) {
      failed.push({ targetId, error: error.message });
    }
  }
  return { closed, failed };
}
