// Tool plugins: externally maintained tools that the workbench runs as separate
// child processes. A plugin is registered in .local/tool-plugins.json with the
// digest of its whole package (manifest plus every file it declares). Any change
// to the package invalidates the registration until it is registered again.
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, statSync, mkdirSync, writeFileSync, renameSync, copyFileSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const pluginProtocol = 1;
export const defaultRegistryFile = fileURLToPath(new URL('../.local/tool-plugins.json', import.meta.url));
const sideEffects = new Set(['none', 'local-write', 'external-write']);
const sources = new Set(['any', 'tool']);
const maxTimeoutMs = 30 * 60 * 1000;

export function registryFile() {
  return process.env.AGENT_DESK_TOOL_PLUGINS || defaultRegistryFile;
}

function fieldName(value, where) {
  if (typeof value !== 'string' || !/^[\p{L}_][\p{L}\p{N}_-]{0,39}$/u.test(value) || Object.hasOwn(Object.prototype, value))
    throw Error(where + ' 字段名无效：' + value);
  return value;
}

function fieldList(list, where, { outputs = false } = {}) {
  if (!Array.isArray(list) || list.length > 16) throw Error(where + ' 最多 16 个字段');
  const names = list.map(spec => {
    if (!spec || typeof spec !== 'object') throw Error(where + ' 字段声明无效');
    const name = fieldName(spec.name, where);
    if (outputs && name === 'output') throw Error(where + '：output 是保留名');
    if (spec.type && !['string', 'json'].includes(spec.type)) throw Error(where + ' 只支持 string 或 json：' + name);
    if (spec.maxChars !== undefined && !(Number.isInteger(spec.maxChars) && spec.maxChars > 0)) throw Error(where + ' maxChars 无效：' + name);
    if (!outputs && spec.source !== undefined && !sources.has(spec.source)) throw Error(where + ' source 只能是 any 或 tool：' + name);
    return name;
  });
  if (new Set(names).size !== names.length) throw Error(where + ' 字段重名');
  return names;
}

// Text files are hashed with CRLF folded to LF so a Git checkout that changes
// line endings does not look like a code change. Binary files are hashed as is.
export function fileDigest(file) {
  let bytes = readFileSync(file);
  if (!bytes.includes(0)) bytes = Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
  return createHash('sha256').update(bytes).digest('hex');
}

export function readManifest(manifestPath) {
  const file = path.resolve(manifestPath);
  const raw = readFileSync(file, 'utf8');
  if (raw.charCodeAt(0) === 0xfeff) throw Error('plugin.json 不能带 BOM');
  const manifest = JSON.parse(raw);
  validateManifest(manifest);
  const pluginDir = path.dirname(file);
  const packageRoot = path.resolve(pluginDir, manifest.package.root ?? '.');
  return { file, manifest, pluginDir, packageRoot };
}

export function validateManifest(m) {
  if (!m || typeof m !== 'object') throw Error('清单无效');
  if (m.schemaVersion !== 1) throw Error('只支持 schemaVersion 1');
  if (typeof m.id !== 'string' || !/^[a-z][a-z0-9-]{1,30}$/.test(m.id)) throw Error('插件 id 须为小写字母、数字或短横线');
  if (m.id === 'maitian') throw Error('插件 id 与内置工具冲突');
  for (const key of ['name', 'version']) if (typeof m[key] !== 'string' || !m[key].trim()) throw Error('清单缺少 ' + key);
  if (!m.package || !Array.isArray(m.package.files) || !m.package.files.length) throw Error('清单须在 package.files 列出整个插件包');
  for (const f of m.package.files) if (typeof f !== 'string' || path.isAbsolute(f) || f.split(/[\\/]/).includes('..'))
    throw Error('package.files 须为包内相对路径：' + f);
  if (!m.command || typeof m.command.program !== 'string' || !Array.isArray(m.command.args)) throw Error('清单缺少 command');
  if (m.env !== undefined && (!Array.isArray(m.env) || m.env.some(v => typeof v !== 'string'))) throw Error('env 须为变量名列表');
  if (!Array.isArray(m.tools) || !m.tools.length) throw Error('清单没有工具');
  const ids = new Set();
  for (const t of m.tools) {
    if (typeof t.id !== 'string' || !t.id.startsWith(m.id + '.') || !/^[a-z0-9.-]+$/.test(t.id)) throw Error('工具 id 须以 ' + m.id + '. 开头：' + t.id);
    if (ids.has(t.id)) throw Error('工具 id 重复：' + t.id);
    ids.add(t.id);
    if (typeof t.name !== 'string' || typeof t.description !== 'string') throw Error(t.id + ' 缺少名称或说明');
    if (t.acceptsSkills !== undefined && typeof t.acceptsSkills !== 'boolean') throw Error(t.id + ' acceptsSkills 须为布尔值');
    fieldList(t.inputs ?? [], t.id + ' 输入');
    fieldList(t.outputs ?? [], t.id + ' 输出', { outputs: true });
    if (!(t.outputs ?? []).length) throw Error(t.id + ' 须声明输出（output schema）');
    if (!Number.isInteger(t.timeoutMs) || t.timeoutMs < 1000 || t.timeoutMs > maxTimeoutMs) throw Error(t.id + ' timeoutMs 须在 1 秒到 30 分钟之间');
    if (!sideEffects.has(t.sideEffect)) throw Error(t.id + ' sideEffect 无效');
    const write = t.permissions?.write;
    if (!Array.isArray(write)) throw Error(t.id + ' 须声明 permissions.write（只读工具写 []）');
    if (t.sideEffect === 'none' && write.length) throw Error(t.id + ' 声明无副作用却有写目录');
  }
  return m;
}

export function packageDigest({ manifest, packageRoot }) {
  const files = [...new Set(manifest.package.files.map(f => f.replace(/\\/g, '/')))].sort();
  const entries = files.map(rel => {
    const abs = path.resolve(packageRoot, rel);
    if (!existsSync(abs) || !statSync(abs).isFile()) throw Error('插件包缺少文件：' + rel);
    return { path: rel, sha256: fileDigest(abs) };
  });
  const digest = createHash('sha256').update(entries.map(e => e.path + '\0' + e.sha256 + '\n').join('')).digest('hex');
  return { digest, files: entries };
}

export function expandPath(value, loaded) {
  return path.resolve(String(value).replaceAll('${pluginDir}', loaded.pluginDir).replaceAll('${packageRoot}', loaded.packageRoot));
}

export function readRegistry(file = registryFile()) {
  if (!existsSync(file)) return { plugins: [] };
  const data = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(data.plugins)) throw Error('插件登记文件格式无效');
  return data;
}

function publicTool(t, loaded) {
  return {
    id: t.id, name: t.name, description: t.description,
    inputs: (t.inputs ?? []).map(i => i.name), outputs: t.outputs.map(o => o.name),
    // Field details for Egg Bot: type, required, who may supply it (source), and what it means.
    inputSpecs: (t.inputs ?? []).map(i => ({ name: i.name, type: i.type ?? 'string', required: !!i.required, source: i.source ?? 'any',
      description: String(i.description ?? '').slice(0, 200) })),
    outputSpecs: t.outputs.map(o => ({ name: o.name, type: o.type ?? 'string', required: o.required !== false,
      description: String(o.description ?? '').slice(0, 200) })),
    plugin: { id: loaded.manifest.id, version: loaded.manifest.version }, sideEffect: t.sideEffect
  };
}

// 插件自带的规则：包根目录的 RULES.md，列在 package.files 里。用到该插件的工具前必须读。
export function pluginRulesFile(manifest) {
  return manifest.package.files.find(file => /^rules\.md$/i.test(file.split(/[\\/]/).pop()));
}

// Loads every enabled, digest-matching plugin. Problems never throw: they are
// reported so one broken plugin cannot take the workbench down.
export function loadToolPlugins(file = registryFile()) {
  const tools = [], plugins = [], errors = [];
  let registry;
  try { registry = readRegistry(file); } catch (error) { return { tools, plugins, errors: [{ plugin: '', error: error.message }] }; }
  for (const entry of registry.plugins) {
    if (entry.enabled === false) { plugins.push({ id: entry.id, state: 'disabled' }); continue; }
    try {
      const loaded = readManifest(entry.manifest);
      if (entry.id && entry.id !== loaded.manifest.id) throw Error('清单 id 与登记不一致');
      const { digest } = packageDigest(loaded);
      for (const t of loaded.manifest.tools) tools.push({ ...publicTool(t, loaded), spec: t, loaded, digest });
      plugins.push({ id: loaded.manifest.id, version: loaded.manifest.version, state: 'ok', rules: pluginRulesFile(loaded.manifest) ?? '',
        tools: loaded.manifest.tools.map(t => t.id) });
    } catch (error) {
      plugins.push({ id: entry.id, state: 'error', error: error.message });
      errors.push({ plugin: entry.id, error: error.message });
    }
  }
  return { tools, plugins, errors };
}

// ---- Registry management shared by scripts/tool-plugin.mjs and the plugin page ----

export function toolLogDir() {
  return process.env.AGENT_DESK_TOOL_LOGS || fileURLToPath(new URL('../.local/tool-logs/', import.meta.url));
}

// The web page may only point at an existing local plugin.json; nothing else is read or run.
export function checkManifestPath(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 1000 || value.includes('\0')) throw Error('请填写 plugin.json 的完整路径');
  const file = path.resolve(value.trim());
  if (!path.isAbsolute(value.trim()) || /^\\\\|^\/\//.test(value.trim())) throw Error('须为本机绝对路径，不接受网络路径');
  if (path.basename(file).toLowerCase() !== 'plugin.json') throw Error('只接受名为 plugin.json 的清单文件');
  if (!existsSync(file) || !statSync(file).isFile()) throw Error('本机找不到这个 plugin.json：' + file);
  const real = realpathSync(file);
  if (path.basename(real).toLowerCase() !== 'plugin.json') throw Error('只接受名为 plugin.json 的清单文件');
  return real;
}

function backupRegistry(file) {
  if (!existsSync(file)) return null;
  const dir = path.join(path.dirname(file), 'tool-plugin-backups');
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, 'tool-plugins-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
  copyFileSync(file, target);
  copyFileSync(file, file + '.bak');
  return target;
}

export function saveRegistry(registry, file = registryFile()) {
  mkdirSync(path.dirname(file), { recursive: true });
  const backup = backupRegistry(file);
  const temp = file + '.' + process.pid + '.tmp';
  writeFileSync(temp, JSON.stringify(registry, null, 2) + '\n', 'utf8');
  renameSync(temp, file);
  return backup;
}

function expandedTool(t, loaded) {
  const p = t.permissions ?? {};
  return { id: t.id, name: t.name, description: t.description, sideEffect: t.sideEffect, timeoutMs: t.timeoutMs,
    concurrency: t.concurrency ?? null, idempotency: t.idempotency ?? null,
    inputs: (t.inputs ?? []).map(i => ({ name: i.name, type: i.type ?? 'string', required: !!i.required, maxChars: i.maxChars ?? null,
      source: i.source ?? 'any', description: i.description ?? '' })),
    outputs: t.outputs.map(o => ({ name: o.name, type: o.type ?? 'string', required: o.required !== false, maxChars: o.maxChars ?? null, description: o.description ?? '' })),
    permissions: { read: (p.read ?? []).map(v => expandPath(v, loaded)), write: (p.write ?? []).map(v => expandPath(v, loaded)),
      network: p.network?.hosts ?? [], networkNote: p.network?.note ?? '', spawn: p.spawn ?? [] } };
}

function describePackage(loaded) {
  const { manifest } = loaded, { digest, files } = packageDigest(loaded);
  return { id: manifest.id, name: manifest.name, version: manifest.version, description: manifest.description ?? '',
    manifest: loaded.file, packageRoot: loaded.packageRoot,
    command: [manifest.command.program, ...manifest.command.args.map(a => a.includes('${') ? expandPath(a, loaded) : a)].join(' '),
    env: manifest.env ?? [], digest, files, tools: manifest.tools.map(t => expandedTool(t, loaded)) };
}

export function previewPlugin(manifestPath, { file = registryFile(), builtinIds = [] } = {}) {
  const loaded = readManifest(manifestPath);
  const pkg = describePackage(loaded);
  const registry = readRegistry(file);
  const existing = registry.plugins.find(p => p.id === pkg.id) ?? null;
  const conflicts = [];
  for (const t of pkg.tools) {
    if (builtinIds.includes(t.id)) conflicts.push(t.id + ' 与内置工具重名');
    const other = loadToolPlugins(file).tools.find(x => x.id === t.id && x.plugin.id !== pkg.id);
    if (other) conflicts.push(t.id + ' 已被插件 ' + other.plugin.id + ' 占用');
  }
  if (existing && path.resolve(existing.manifest) !== path.resolve(loaded.file))
    conflicts.push('已登记的 ' + pkg.id + ' 来自另一个清单：' + existing.manifest);
  const change = !existing ? 'new' : existing.digest === pkg.digest && existing.version === pkg.version ? 'same' : 'update';
  return { ...pkg, change, conflicts, existing: existing && { version: existing.version, digest: existing.digest,
    enabled: existing.enabled !== false, registeredAt: existing.registeredAt ?? null } };
}

// expectDigest is the digest the user saw in the preview; a package changed since then is refused.
export function registerPlugin(manifestPath, { expectDigest, file = registryFile(), builtinIds = [], allowReplaceSource = false } = {}) {
  const preview = previewPlugin(manifestPath, { file, builtinIds });
  if (expectDigest !== undefined && expectDigest !== preview.digest) throw Object.assign(Error('插件包在预览之后发生了变化，请重新预览后再确认'), { status: 409 });
  const blocking = preview.conflicts.filter(c => allowReplaceSource ? !c.startsWith('已登记的') : true);
  if (blocking.length) throw Object.assign(Error(blocking.join('；')), { status: 409 });
  const registry = readRegistry(file);
  const old = registry.plugins.find(p => p.id === preview.id);
  const entry = { id: preview.id, manifest: preview.manifest, version: preview.version, digest: preview.digest,
    enabled: old ? old.enabled !== false : true, registeredAt: new Date().toISOString() };
  const backup = saveRegistry({ ...registry, plugins: [...registry.plugins.filter(p => p.id !== preview.id), entry] }, file);
  return { entry, preview, backup };
}

export function setPluginEnabled(id, enabled, { file = registryFile() } = {}) {
  const registry = readRegistry(file);
  const entry = registry.plugins.find(p => p.id === id);
  if (!entry) throw Object.assign(Error('没有登记插件 ' + id), { status: 404 });
  entry.enabled = !!enabled;
  return { entry, backup: saveRegistry(registry, file) };
}

export function removePlugin(id, { file = registryFile() } = {}) {
  const registry = readRegistry(file);
  if (!registry.plugins.some(p => p.id === id)) throw Object.assign(Error('没有登记插件 ' + id), { status: 404 });
  registry.plugins = registry.plugins.filter(p => p.id !== id);
  return { backup: saveRegistry(registry, file) };
}

export function recentToolLogs(pluginId, { logDir = toolLogDir(), limit = 20, days = 14 } = {}) {
  if (!existsSync(logDir)) return [];
  const records = [];
  const dayDirs = readdirSync(logDir).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse().slice(0, days);
  for (const day of dayDirs) {
    for (const name of readdirSync(path.join(logDir, day))) {
      if (!name.endsWith('.json')) continue;
      try {
        const r = JSON.parse(readFileSync(path.join(logDir, day, name), 'utf8'));
        if (r.plugin !== pluginId) continue;
        records.push({ at: r.at, tool: r.tool, runId: r.runId, version: r.version, durationMs: r.durationMs, exitCode: r.exitCode,
          timedOut: !!r.timedOut, result: typeof r.result === 'string' ? r.result : r.result?.failed ? '失败：' + r.result.failed : '',
          stderrTail: String(r.stderr ?? '').trim().split(/\r?\n/).slice(-6).join('\n') });
      } catch { /* skip unreadable log */ }
    }
  }
  return records.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}

export function listPlugins({ file = registryFile() } = {}) {
  const registry = readRegistry(file);
  return registry.plugins.map(entry => {
    const base = { id: entry.id, manifest: entry.manifest, version: entry.version ?? '', digest: entry.digest ?? '',
      enabled: entry.enabled !== false, registeredAt: entry.registeredAt ?? null };
    try {
      const loaded = readManifest(entry.manifest);
      const { digest } = packageDigest(loaded);
      const changed = false;
      return { ...base, name: loaded.manifest.name, description: loaded.manifest.description ?? '', packageRoot: loaded.packageRoot,
        currentVersion: loaded.manifest.version, currentDigest: digest, tools: loaded.manifest.tools.map(t => t.id),
        state: entry.enabled === false ? 'disabled' : changed ? 'error' : 'ok',
        error: changed ? '插件包已变化（摘要不符），须重新登记后才能使用' : '' };
    } catch (error) {
      return { ...base, name: entry.id, tools: [], state: entry.enabled === false ? 'disabled' : 'error', error: error.message };
    }
  });
}

export function pluginDetail(id, { file = registryFile(), logDir = toolLogDir() } = {}) {
  const item = listPlugins({ file }).find(p => p.id === id);
  if (!item) throw Object.assign(Error('没有登记插件 ' + id), { status: 404 });
  let pkg = null;
  try { pkg = describePackage(readManifest(item.manifest)); } catch { /* reported by item.error */ }
  return { ...item, package: pkg, logs: recentToolLogs(id, { logDir }) };
}
