import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export function unifiedConfigFile(explicit = process.env.WORKBENCH_CONFIG) {
  if (explicit) return path.resolve(explicit);
  const selected = path.join(root, '.local', 'active-config');
  return path.resolve(root, existsSync(selected) ? readFileSync(selected,'utf8').trim() : '.local/unified.json');
}
