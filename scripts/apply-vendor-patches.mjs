// Applies the repository's local patches to the pinned Autoloop submodule.
// The upstream commit stays pinned in the gitlink; patches only change the submodule working tree,
// so nothing is ever committed or pushed to the upstream repository.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const vendor = path.join(root, 'vendor', 'agent-autoloop');
const dir = path.join(root, 'patches', 'agent-autoloop');
const git = (...args) => execFileSync('git', ['-C', vendor, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();

export function applyVendorPatches({ log = console.log } = {}) {
  if (!existsSync(path.join(vendor, '.git'))) throw Error('先运行 git submodule update --init');
  const patches = existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.patch')).sort() : [];
  for (const name of patches) {
    const file = path.join(dir, name);
    try {
      git('apply', '--reverse', '--check', file);
      log('已应用 ' + name);
      continue;
    } catch {}
    git('apply', '--check', file);
    git('apply', file);
    log('应用 ' + name);
  }
  return patches;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) applyVendorPatches();
