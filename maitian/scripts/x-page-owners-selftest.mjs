// 只关创建进程已退出的页面：活进程的页面、没登记的页面、常驻页都不动。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'x-page-owners-test-'));
process.env.X_PAGE_OWNERS = dir;
const { ownXPage, disownXPage, hasXPageMarks, closeDeadXPages } = await import('../src/x-page-owners.mjs');

// 已退出的进程号，用来冒充被结束的任务。
const gone = await new Promise(resolve => {
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  child.once('exit', () => resolve(child.pid));
});

const targets = new Map([
  ['resident', { targetId: 'resident', type: 'page', url: 'about:blank' }],
  ['live', { targetId: 'live', type: 'page', url: 'https://x.com/home' }],
  ['dead', { targetId: 'dead', type: 'page', url: 'https://x.com/home' }],
  ['stuck', { targetId: 'stuck', type: 'page', url: 'https://x.com/compose/post' }],
  ['dead2', { targetId: 'dead2', type: 'page', url: 'https://x.com/home' }],
]);
const closed = [];
const browser = {
  async send(method, params) {
    if (method === 'Target.getTargets') return { targetInfos: [...targets.values()] };
    if (method === 'Target.attachToTarget') return { sessionId: params.targetId };
    if (method === 'Page.enable') return {};
    if (method === 'Target.closeTarget') {
      if (params.targetId === 'stuck') throw Error('页面拒绝关闭');
      closed.push(params.targetId);
      targets.delete(params.targetId);
      return { success: true };
    }
    throw Error('测试不接受 ' + method);
  },
};

ownXPage('live');
fs.writeFileSync(path.join(dir, 'stuck.json'), JSON.stringify({ pid: gone, at: Date.now() }));
fs.writeFileSync(path.join(dir, 'dead.json'), JSON.stringify({ pid: gone, at: Date.now() }));
fs.writeFileSync(path.join(dir, 'dead2.json'), JSON.stringify({ pid: gone, at: Date.now() }));
fs.writeFileSync(path.join(dir, 'gone-target.json'), JSON.stringify({ pid: gone, at: Date.now() }));

assert.equal(hasXPageMarks(), true);
const first = await closeDeadXPages(browser);
assert.deepEqual(closed.sort(), ['dead', 'dead2']);
assert.equal(first.closed, 2);
assert.deepEqual(first.failed.map(item => item.targetId), ['stuck']);
assert.ok(targets.has('resident') && targets.has('live') && targets.has('stuck'), '常驻、活进程和失败的页面都要留着');
assert.ok(fs.existsSync(path.join(dir, 'live.json')), '活进程的登记要留着');
assert.ok(fs.existsSync(path.join(dir, 'stuck.json')), '没关掉的页面要留着登记，下一轮再关');
assert.ok(!fs.existsSync(path.join(dir, 'dead.json')) && !fs.existsSync(path.join(dir, 'dead2.json')), '关掉的页面要销登记');
assert.ok(!fs.existsSync(path.join(dir, 'gone-target.json')), '已不存在的页面要清掉登记');

targets.delete('stuck');
disownXPage('stuck');
disownXPage('live');
const second = await closeDeadXPages(browser);
assert.equal(second.closed, 0);
assert.deepEqual(second.failed, []);
assert.equal(hasXPageMarks(), false);
assert.ok(targets.has('resident') && !closed.includes('resident'), '常驻页从不关');

fs.rmSync(dir, { recursive: true, force: true });
console.log('x-page-owners-selftest: ok');
