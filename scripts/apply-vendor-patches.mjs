import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const vendor = path.join(root, 'vendor', 'agent-autoloop');
const dir = path.join(root, 'patches', 'agent-autoloop');
// Distributed as a tracked source tree. Always apply relative to the outer repository.
const git = (...args) => execFileSync('git', ['-C', root, 'apply', '--directory=vendor/agent-autoloop', ...args],
  { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

export function applyVendorPatches({ log = console.log } = {}) {
  if (!existsSync(path.join(vendor, 'host', 'server.ts'))) throw Error('缺少仓库内的 Autoloop 源码');
  const patches = existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.patch')).sort() : [];
  for (const name of patches) {
    const file = path.join(dir, name);
    try {
      git('--reverse', '--check', file);
      log('已应用 ' + name);
      continue;
    } catch {}
    git('--check', file);
    git(file);
    log('应用 ' + name);
  }
  return patches;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) applyVendorPatches();
