import { readFile, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const sharedDirectory = path.join(homedir(), '.dsh', 'skills');
export const skillIndex = path.join(sharedDirectory, 'README.md');
export const maxGuidesPerTurn = 3;

async function readGuide(root, name) {
  const relative = path.join(name, 'SKILL.md');
  const file = await realpath(path.join(root, relative));
  if (path.relative(root, file) !== relative) throw Error('技能目录已变更');
  return readFile(file, 'utf8');
}

export async function skillCatalog(directory = sharedDirectory) {
  try {
    const root = await realpath(directory);
    await readFile(path.join(root, 'README.md'), 'utf8');
    const entries = await readdir(root, { withFileTypes: true });
    const items = await Promise.all(entries.filter(entry => entry.isDirectory() && /^[\w-]+$/.test(entry.name)
      && !entry.name.startsWith('_')).map(async ({ name }) => {
      try {
        const file = await readGuide(root, name);
        const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(file)?.[1];
        const match = header?.match(/^description:[ \t]*([^\r\n]*)((?:\r?\n[ \t]+[^\r\n]*)*)/m);
        const value = match?.[1]?.trim();
        const description = /^[>|][-+]?$/.test(value ?? '') ? match[2].trim().replace(/\s+/g, ' ') : value?.replace(/^["']|["']$/g, '');
        return { name, ...(description && { description: description.slice(0, 145) }) };
      } catch { return null; }
    }));
    return items.filter(Boolean).sort((a,b) => a.name.localeCompare(b.name));
  } catch { return []; }
}

export async function readSkillGuides(names, catalog, directory = sharedDirectory) {
  const known = new Set(catalog.map(item => item.name));
  const root = await realpath(directory).catch(() => null);
  const index = root && await readFile(path.join(root, 'README.md'), 'utf8').catch(() => null);
  return Promise.all([...new Set(names)].slice(0, maxGuidesPerTurn).map(async name => {
    if (!root || index == null || !known.has(name) || !/^[\w-]+$/.test(name)) return { name, available: false };
    try {
      const guide = await readGuide(root, name);
      const indexNotes = index.split(/\r?\n/).filter(line => line.includes('(' + name + '/') || line.includes('`' + name + '`'));
      const clipped = guide.length > 12000;
      return { name, available: true, indexNotes: indexNotes.join('\n').slice(0, 2000), clipped,
        text: clipped ? guide.slice(0, 9000) + '\n[…节选…]\n' + guide.slice(-3000) : guide };
    } catch { return { name, available: false }; }
  }));
}
