// Runs one plugin tool in its own child process: JSON on stdin, one JSON object
// on stdout, logs on stderr. The host validates inputs, enforces the timeout,
// checks declared outputs and declared write roots, and keeps a log per call.
// Permissions are declared and checked afterwards; the child is not sandboxed.
import { spawn, execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expandPath, packageDigest, pluginProtocol, toolLogDir } from './tool-plugins.mjs';
import { cliInvocation, watchChild } from './cli-invocation.mjs';

const maxStdout = 1024 * 1024;
const maxStderr = 16 * 1024;
const alwaysEnv = ['SystemRoot', 'SYSTEMROOT', 'windir', 'PATH', 'Path', 'PATHEXT', 'TEMP', 'TMP', 'COMSPEC', 'ComSpec'];
const redact = text => String(text).replace(/Bearer\s+[^\s]+|\b(?:sk[-_]|github_pat_|gh[pousr]_)[A-Za-z0-9_-]{20,}/g, '[已隐藏]');

function inside(file, root) {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}

function fail(message, extra = {}) { return Object.assign(Error(message), extra); }

export function checkInputs(spec, inputs, inputSources = {}) {
  const values = {};
  for (const field of spec.inputs ?? []) {
    const value = inputs[field.name];
    if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) {
      if (field.required) throw fail('插件工具缺少输入：' + field.name);
      continue;
    }
    if ((field.type ?? 'string') === 'string' && typeof value !== 'string') throw fail('输入 ' + field.name + ' 须为文字');
    const size = typeof value === 'string' ? value.length : JSON.stringify(value).length;
    if (field.maxChars && size > field.maxChars) throw fail('输入 ' + field.name + ' 超过 ' + field.maxChars + ' 字');
    if (field.source === 'tool' && inputSources[field.name] !== 'tool')
      throw fail('输入 ' + field.name + ' 会决定写盘位置，须由工作流里的工具节点绑定，不接受模型或手工给出');
    values[field.name] = value;
  }
  return values;
}

function killTree(child) {
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  else child.kill('SIGKILL');
}

function writeLog(dir, record) {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const target = path.join(dir, day);
    mkdirSync(target, { recursive: true });
    const name = (record.runId || 'run').replace(/[^\w.-]+/g, '_').slice(0, 120) + '__' + record.tool + '.json';
    writeFileSync(path.join(target, name), JSON.stringify(record, null, 2));
    return path.join(target, name);
  } catch { return null; }
}

export async function runPluginTool({ tool, inputs = {}, inputSources = {}, runId = '', placement, skillText, logDir = toolLogDir(), onInput }) {
  const { spec, loaded } = tool;
  const values = checkInputs(spec, inputs, inputSources);
  // Re-check the whole package right before running: a change after loading must not run.
  packageDigest(loaded);
  const request = { protocol: pluginProtocol, tool: spec.id, runId, inputs: values, ...(placement && { placement }),
    ...(spec.acceptsSkills && skillText && { skillText }) };
  const m = loaded.manifest;
  const env = {};
  for (const key of [...alwaysEnv, ...(m.env ?? [])]) if (process.env[key] !== undefined) env[key] = process.env[key];
  env.PYTHONUTF8 = '1'; env.PYTHONIOENCODING = 'utf-8';
  const program = m.command.program.includes('${') ? expandPath(m.command.program, loaded) : m.command.program;
  const args = m.command.args.map(a => a.includes('${') ? expandPath(a, loaded) : a);
  const cwd = m.command.cwd ? expandPath(m.command.cwd, loaded) : loaded.packageRoot;
  const stdin = JSON.stringify(request);
  const timeoutMs = spec.timeoutMs;
  const layer = { file: program, args, cwd, env, stdin, timeoutMs, role: '插件工具进程' };
  onInput?.(cliInvocation(layer));
  const started = Date.now();
  const outcome = await new Promise(resolve => {
    let child;
    try { child = spawn(program, args, { cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (error) { return resolve({ spawnError: error.message }); }
    const watched = watchChild(child, layer, { onUpdate: recorded => onInput?.(recorded) });
    child.once('close', () => { /* watchChild also records; outcome handler below finalizes */ });
    let stdout = Buffer.alloc(0), stderr = '', overflow = false, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, spec.timeoutMs);
    child.stdout.on('data', chunk => {
      if (stdout.length + chunk.length > maxStdout) { overflow = true; killTree(child); return; }
      stdout = Buffer.concat([stdout, chunk]);
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-maxStderr); });
    child.on('error', error => { clearTimeout(timer); resolve({ spawnError: error.message, stderr }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, pid: child.pid, stdout: stdout.toString('utf8'), stderr, timedOut, overflow }); });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin, 'utf8');
  });
  onInput?.(cliInvocation({
    ...layer, pid: outcome.pid, exitCode: outcome.code ?? null, stdout: outcome.stdout ?? '', stderr: outcome.stderr ?? '',
    startedAt: new Date(started).toISOString(), finishedAt: new Date().toISOString(),
    signal: outcome.timedOut ? 'timeout' : null
  }));
  const record = { at: new Date().toISOString(), runId, tool: spec.id, plugin: m.id, version: m.version, digest: tool.digest,
    program, args, cwd, durationMs: Date.now() - started, inputs: JSON.parse(redact(JSON.stringify(values))),
    exitCode: outcome.code ?? null, timedOut: !!outcome.timedOut, stdout: redact(outcome.stdout ?? ''), stderr: redact(outcome.stderr ?? '') };
  const finish = (error) => { record.result = error ? { failed: error.message } : 'finished'; writeLog(logDir, record); if (error) throw error; };
  const stderrLines=(outcome.stderr || '').trim().split(/\r?\n/);
  const exception=/^Node\.js v[\d.]+$/.test(stderrLines.at(-1)) && stderrLines.findLast(line=>/^(?:[\w.$]*Error)(?: \[[\w_]+\])?: .+/.test(line));
  const tail=redact(exception || stderrLines.slice(-8).join('\n'));
  if (outcome.spawnError) finish(fail('插件进程无法启动：' + outcome.spawnError));
  if (outcome.timedOut) finish(fail('插件工具超时（' + Math.round(spec.timeoutMs / 1000) + ' 秒），已结束进程'));
  if (outcome.overflow) finish(fail('插件输出超过 1 MB，已结束进程'));
  let result = null;
  try { result = JSON.parse(outcome.stdout.trim()); } catch { result = null; }
  // A structured failure is reported even when the process exits non-zero.
  if (outcome.code !== 0 && result?.ok !== false) finish(fail('插件进程退出码 ' + outcome.code + (tail ? '：\n' + tail : '')));
  if (!result || typeof result !== 'object' || Array.isArray(result)) finish(fail('插件没有按协议返回 JSON' + (tail ? '：\n' + tail : '')));
  const fields = result.fields && typeof result.fields === 'object' && !Array.isArray(result.fields) ? result.fields : {};
  if (result.ok !== true) {
    const code = result.error?.code ? '[' + result.error.code + '] ' : '';
    finish(fail('插件报告失败：' + code + redact(result.error?.message ?? '未说明原因'), Object.keys(fields).length ? { fields } : {}));
  }
  const missing = spec.outputs.filter(o => {
    const v = fields[o.name];
    return v === undefined || v === null || ((o.type ?? 'string') === 'string' && typeof v !== 'string');
  }).map(o => o.name);
  if (missing.length) finish(fail('插件声明了但没有返回的输出：' + missing.join('、'), { fields }));
  const roots = (spec.permissions?.write ?? []).map(p => expandPath(p, loaded));
  const outside = (Array.isArray(result.artifacts) ? result.artifacts : [])
    .map(a => a?.path).filter(p => typeof p === 'string' && !roots.some(root => inside(p, root)));
  if (outside.length) finish(fail('插件写出的文件不在声明的写入范围内：' + outside.join('、'), { fields }));
  const warnings = Array.isArray(result.warnings) && result.warnings.length ? '\n提醒：' + result.warnings.join('；') : '';
  finish(null);
  return { text: redact(String(result.text || spec.name + ' 已完成')) + warnings, fields,
    ...(result.stop === true && { stop:true }) };
}
