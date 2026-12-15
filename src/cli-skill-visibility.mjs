import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

// 用户级技能库 ~/.agents/skills 是各 CLI 启动时的公共扫描源（2026-12-15 实测：agy 103、zcode 118、
// codex 174、grok 130）。无头任务的技能已按节点配置附在提示词里，自动发现只会混入无关技能，
// 所以这类 CLI 每次启动把家目录换成只含其登录目录链接的临时目录，跑完删除。新接入一个 CLI 时
// 在 loginLinks 里加一行登录目录即可。Node 的递归删除把目录链接当链接本身删除，不会跟进真实登录目录。
const loginLinks = { agy: ['.gemini'], grok: ['.grok'] };

export async function scratchHome(cli) {
  const home = await mkdtemp(path.join(tmpdir(), 'workbench-home-'));
  for (const name of loginLinks[cli] ?? []) await symlink(path.join(homedir(), name), path.join(home, name), 'junction');
  return home;
}

export function clearScratchHome(home) {
  return home ? rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}) : Promise.resolve();
}

export function scratchHomeEnv(home, env = process.env) {
  return { ...env, USERPROFILE: home, HOME: home };
}
