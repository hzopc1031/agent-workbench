import { open, readFile, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const sharedDirectory = path.join(homedir(), '.dsh', 'skills');
export const skillIndex = path.join(sharedDirectory, 'README.md');
export const maxGuidesPerTurn = 3;
export const isSkillName = name => typeof name === 'string' && /^[\w-]{1,100}$/.test(name) && !name.startsWith('_');

function skillFile(reference) {
  if (typeof reference !== 'string' || reference.length > 1000 || /[\u0000-\u001f]/.test(reference) ||
    !path.isAbsolute(reference) || /^[\\/]{2}/.test(reference) || reference.split(/[\\/]/).includes('..') ||
    (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(reference) || reference.slice(2).includes(':')))) return null;
  const target = path.resolve(reference);
  return path.basename(target).toLowerCase() === 'skill.md' ? target : path.join(target, 'SKILL.md');
}

export function validateSkillReferences(references) {
  if (!Array.isArray(references)) throw Error('请填写技能名称或本机绝对路径');
  const normalized = references.map(reference => isSkillName(reference) ? reference : skillFile(reference));
  if (normalized.includes(null)) throw Error('请填写技能名称或本机绝对路径');
  const keys = normalized.map(reference => isSkillName(reference) || process.platform !== 'win32' ? reference : reference.toLowerCase());
  if (keys.length !== new Set(keys).size) throw Error('技能不能重复配置');
  return normalized;
}

async function readAddress(file) {
  const target = await realpath(file);
  if (path.relative(file, target) !== '') throw Error('技能路径已重定向');
  const handle = await open(target, 'r');
  try {
    const entry = await handle.stat();
    if (!entry.isFile() || entry.size > 256 * 1024) throw Error('技能文件无效或超过 256 KB');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}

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
    const items = await Promise.all(entries.filter(entry => entry.isDirectory() && isSkillName(entry.name)).map(async ({ name }) => {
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

export async function readSkillGuides(names, catalog, directory = sharedDirectory, { full = false } = {}) {
  const known = catalog && new Set(catalog.map(item => item.name));
  const selected = [...new Set(names)];
  if (!selected.length) return [];
  const root = await realpath(directory).catch(() => null);
  const index = root && await readFile(path.join(root, 'README.md'), 'utf8').catch(() => null);
  return Promise.all((full ? selected : selected.slice(0, maxGuidesPerTurn)).map(async name => {
    try {
      if (full && !isSkillName(name)) {
        const file = skillFile(name);
        if (!file) return { name, available: false };
        const text = await readAddress(file);
        return { name, available: true, text };
      }
      if (!root || index == null || (known && !known.has(name)) || !isSkillName(name)) return { name, available: false };
      const guide = await readGuide(root, name);
      const indexNotes = index.split(/\r?\n/).filter(line => line.includes('(' + name + '/') || line.includes('`' + name + '`'));
      const clipped = !full && guide.length > 12000;
      return { name, available: true, indexNotes: indexNotes.join('\n').slice(0, 2000), clipped,
        text: clipped ? guide.slice(0, 9000) + '\n[…节选…]\n' + guide.slice(-3000) : guide };
    } catch { return { name, available: false }; }
  }));
}

export function skillGuideText(guides = []) {
  return guides.filter(guide => guide.available).map(guide =>
    ['已配置技能 ' + guide.name + ' 的 SKILL.md', guide.indexNotes, guide.text].filter(Boolean).join('\n')).join('\n\n');
}
