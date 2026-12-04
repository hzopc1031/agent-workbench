// Record each spawn/execFile from the same values passed to the child process.
// The UI shows this object; it is not reconstructed later from a second description.
import { readFileSync, readdirSync, realpathSync, existsSync } from 'node:fs';
import path from 'node:path';
import { safeText } from './store.mjs';

const secretName = /(?:^|_)(KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|AUTHORIZATION|AUTH|CREDENTIAL|PRIVATE|APIKEY|API_KEY|PAT|BEARER)S?$/i;
const proxyName = /^(?:https?|all)_proxy$/i;

function looksSecret(value) {
  return /Bearer\s+\S+|\b(?:sk[-_]|github_pat_|gh[pousr]_)[A-Za-z0-9_-]{20,}/.test(value);
}

export function publicEnv(env = {}) {
  return Object.keys(env).sort().map(name => {
    const value = env[name] == null ? '' : String(env[name]);
    if (secretName.test(name) || proxyName.test(name) || looksSecret(value)) return { name, value: '[已隐藏]' };
    return { name, value: safeText(value) };
  });
}

// Same quoting Node uses when it builds a Windows command line (unless verbatim).
export function windowsCommandLine(file, args = [], verbatim = false) {
  const parts = [file, ...args].map(String);
  if (verbatim) return parts.join(' ');
  return parts.map(word => {
    if (word === '') return '""';
    if (!/[ \t"]/.test(word)) return word;
    return '"' + word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
  }).join(' ');
}

function schemaFromArgs(args, schemaFile, schemaText) {
  const flag = args.indexOf('--output-schema');
  const file = schemaFile ?? (flag >= 0 ? args[flag + 1] : null) ?? null;
  let schema = schemaText ?? null;
  if (schema == null && file) {
    try { schema = readFileSync(file, 'utf8'); } catch { schema = null; }
  }
  return { schemaFile: file ? safeText(String(file)) : null, schema: schema != null ? safeText(schema) : null };
}

export function processLayer({
  role = '', file, args = [], cwd, env, stdin, schemaFile, schema, patchFile, patch,
  timeoutMs = null, pid = null, exitCode = null, signal = null, startedAt = null, finishedAt = null,
  stdout = null, stderr = null, commandLine = null, commandLineSource = null,
  windowsVerbatim = false, source = 'spawn', unavailable = []
} = {}) {
  const list = args.map(item => safeText(String(item)));
  const schemaPart = schemaFromArgs(list, schemaFile, schema);
  const missing = [...unavailable];
  const line = commandLine != null
    ? safeText(String(commandLine))
    : (file ? windowsCommandLine(file, list, windowsVerbatim) : '');
  return {
    role,
    source,
    file: file ? safeText(String(file)) : '',
    args: list,
    cwd: cwd ? safeText(String(cwd)) : '',
    env: Array.isArray(env) ? env : (env == null ? [] : publicEnv(env)),
    envRecorded: Object.hasOwn(arguments[0] ?? {}, 'envRecorded') ? Boolean(arguments[0].envRecorded) : env != null,
    stdin: stdin == null ? null : safeText(String(stdin)),
    ...schemaPart,
    ...(patchFile && { patchFile: safeText(String(patchFile)) }),
    ...(patch != null && { patch: safeText(String(patch)) }),
    timeoutMs: timeoutMs == null ? null : Number(timeoutMs),
    pid: pid == null ? null : Number(pid),
    exitCode: exitCode == null ? null : Number(exitCode),
    signal: signal == null ? null : String(signal),
    startedAt: startedAt ? safeText(String(startedAt)) : null,
    finishedAt: finishedAt ? safeText(String(finishedAt)) : null,
    stdout: stdout == null ? null : safeText(String(stdout)),
    stderr: stderr == null ? null : safeText(String(stderr)),
    commandLine: line,
    commandLineSource: commandLineSource || (windowsVerbatim ? 'verbatim' : 'node-windows-quote'),
    windowsVerbatim: Boolean(windowsVerbatim),
    ...(missing.length && { unavailable: missing })
  };
}

export function cliInvocation(input = {}) {
  const processes = Array.isArray(input.processes) && input.processes.length
    ? input.processes.map(item => (item && item.file != null) || item?.args ? processLayer(item) : item)
    : (input.file || input.args || input.stdin != null || input.unavailable ? [processLayer(input)] : []);
  const first = processes[0] || {};
  const missing = [...(input.unavailable || [])];
  if (!processes.length && !missing.length) missing.push('这一轮没记录完整的 CLI 调用。');
  return {
    source: input.source || first.source || 'spawn',
    // Keep the first layer at the top level so older UI and tests still read file/args/stdin.
    file: first.file || '',
    args: first.args || [],
    cwd: first.cwd || '',
    env: first.env || [],
    envRecorded: first.envRecorded ?? false,
    stdin: first.stdin ?? null,
    schemaFile: first.schemaFile ?? null,
    schema: first.schema ?? null,
    ...(first.patchFile && { patchFile: first.patchFile }),
    ...(first.patch != null && { patch: first.patch }),
    timeoutMs: first.timeoutMs ?? null,
    pid: first.pid ?? null,
    exitCode: first.exitCode ?? null,
    startedAt: first.startedAt ?? null,
    finishedAt: first.finishedAt ?? null,
    stdout: first.stdout ?? null,
    stderr: first.stderr ?? null,
    commandLine: first.commandLine || '',
    processes,
    ...(missing.length && { unavailable: missing })
  };
}

export function finalizeLayer(layer, extra = {}) {
  return processLayer({ ...layer, ...extra, env: extra.env ?? (layer.envRecorded === false ? null : undefined) });
}

// Attach listeners to the same child that was just spawned or execFile'd.
export function watchChild(child, layer, { stdin, onUpdate } = {}) {
  const startedAt = new Date().toISOString();
  let stdout = '', stderr = '';
  const read = stream => {
    if (!stream) return;
    stream.on?.('data', chunk => {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      if (stream === child.stdout) stdout += text;
      else stderr += text;
    });
  };
  read(child.stdout);
  read(child.stderr);
  const snapshot = extra => cliInvocation({
    ...layer,
    pid: child.pid ?? layer.pid,
    startedAt: layer.startedAt || startedAt,
    stdout,
    stderr,
    ...extra
  });
  const notify = extra => {
    const recorded = snapshot(extra);
    try { onUpdate?.(recorded); } catch { /* A preview failure must not kill the CLI. */ }
    return recorded;
  };
  child.once?.('spawn', () => notify({ pid: child.pid, startedAt }));
  return {
    snapshot,
    notify,
    finish(extra = {}) {
      return notify({
        pid: child.pid ?? layer.pid,
        startedAt: layer.startedAt || startedAt,
        finishedAt: new Date().toISOString(),
        stdout,
        stderr,
        ...extra
      });
    }
  };
}

export function invocationFromInput(actual) {
  if (actual && typeof actual === 'object' && !Array.isArray(actual)
    && (typeof actual.file === 'string' || Array.isArray(actual.processes))) {
    const layer = actual.processes?.[0] ?? actual;
    const arg = layer.args?.find(value => typeof value === 'string' && value.startsWith('--print='));
    const input = layer.stdin || (arg ? arg.slice('--print='.length) : '');
    return { input, inputSent: true, invocation: actual };
  }
  return { input: safeText(actual), inputSent: true };
}

function readText(file) {
  try { return readFileSync(file, 'utf8'); } catch { return null; }
}

export function readAutoloopCliInvocation(home, runId) {
  if (!Number.isSafeInteger(Number(runId)) || Number(runId) < 1) {
    return { source: 'autoloop-command-file', unavailable: ['轮次编号无效，无法读取 Autoloop 命令记录。'] };
  }
  try {
    const root = realpathSync(path.join(home, 'worker', 'runs'));
    const prefix = Number(runId) + '-';
    const attempts = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()
      && entry.name.startsWith(prefix) && /^\d+$/.test(entry.name.slice(prefix.length)));
    attempts.sort((a, b) => Number(b.name.slice(prefix.length)) - Number(a.name.slice(prefix.length)));
    if (!attempts.length) {
      return cliInvocation({
        source: 'autoloop-command-file',
        unavailable: ['Autoloop 轮次目录不在本机工作台 runtime 中，拿不到这次实际启动命令。']
      });
    }
    const directory = path.join(root, attempts[0].name);
    const files = readdirSync(directory).filter(name => /^command-\d+\.json$/i.test(name));
    files.sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]));
    if (!files.length) {
      return cliInvocation({
        source: 'autoloop-command-file',
        unavailable: ['Autoloop 轮次目录里没有 command-N.json。工作台没有执行这次 spawn，因此拿不到实际命令、参数和环境变量。']
      });
    }
    const turn = files[0].match(/\d+/)[0];
    const commandPath = realpathSync(path.join(directory, files[0]));
    const relative = path.relative(root, commandPath);
    if (path.isAbsolute(relative) || relative.split(path.sep)[0] !== attempts[0].name) {
      return cliInvocation({ source: 'autoloop-command-file', unavailable: ['Autoloop 命令记录路径无效。'] });
    }
    const recorded = JSON.parse(readFileSync(commandPath, 'utf8'));
    const argv = Array.isArray(recorded.argv) ? recorded.argv.map(String) : [];
    const stdout = readText(path.join(directory, `stdout-${turn}.log`));
    const stderr = readText(path.join(directory, `stderr-${turn}.log`));
    const exitText = readText(path.join(directory, `exit-${turn}`));
    const exitCode = exitText != null && /^-?\d+$/.test(exitText.trim()) ? Number(exitText.trim()) : null;
    const spawnPath = path.join(directory, `spawn-${turn}.json`);
    const hookLayers = existsSync(spawnPath) ? (() => {
      try {
        const raw = JSON.parse(readFileSync(spawnPath, 'utf8'));
        return (Array.isArray(raw) ? raw : [raw]).map(item => processLayer(item));
      } catch { return []; }
    })() : [];
    const adapterLayer = processLayer({
      role: 'Autoloop 适配器写入的 argv',
      source: 'autoloop-command-file',
      file: argv[0] || '',
      args: argv.slice(1),
      cwd: recorded.cwd,
      env: null,
      stdin: null,
      stdout,
      stderr,
      exitCode,
      commandLineSource: 'argv-record',
      unavailable: [
        '这是 Autoloop 写入的命令记录（worker 用这份 argv 启动）。环境变量没有写进这份文件。提示词在命令参数末尾，没有单独的 stdin。'
      ]
    });
    const processes = hookLayers.length ? hookLayers : [adapterLayer];
    if (!hookLayers.length) {
      try {
        // Same function Autoloop run.ts uses before spawn. This is computed, then labeled as such.
        const loader = '../vendor/agent-autoloop/host/command.ts';
        processes.push({ _compute: loader, argv, cwd: recorded.cwd, stdout, stderr, exitCode });
      } catch { /* Applied below if the import is available. */ }
    }
    const missing = hookLayers.length
      ? []
      : ['Windows 上实际还有 worker → node run.ts --supervise → powershell windows.ps1 → 再 commandLine 后 spawn。本轮没有 spawn-N.json，中间进程的 PID 和当时的环境变量拿不到。stdout/stderr 来自 Autoloop 为该轮保存的日志（子进程 inherit）。'];
    return finalizeAutoloop(processes, recorded, { stdout, stderr, exitCode, missing, hookLayers });
  } catch {
    return cliInvocation({
      source: 'autoloop-command-file',
      unavailable: ['读取 Autoloop 命令记录失败，拿不到这次实际启动命令。']
    });
  }
}

async function commandLineFromVendor(argv) {
  const { commandLine } = await import('../vendor/agent-autoloop/host/command.ts');
  return commandLine(argv);
}

function finalizeAutoloop(processes, recorded, { stdout, stderr, exitCode, missing, hookLayers }) {
  const pending = processes.filter(item => item._compute);
  const rest = processes.filter(item => !item._compute);
  // Synchronous path: if vendor import was not inlined, leave a marker layer only when hook is absent.
  const computed = [];
  if (!hookLayers.length) computed.push(processLayer({
    role: '按 Autoloop commandLine() 从 argv 计算的实际 spawn（工作台未执行这次 spawn，故无 PID）',
    source: 'autoloop-commandLine',
    file: recorded.argv?.[0] || '',
    args: (recorded.argv || []).slice(1),
    cwd: recorded.cwd,
    env: null,
    stdin: null,
    stdout,
    stderr,
    exitCode,
    commandLineSource: 'pending-commandLine',
    unavailable: ['这一层的可执行文件可能还要经 commandLine 解析 .cmd。工作台会在读取时套用与 Autoloop 相同的函数。']
  }));
  return cliInvocation({
    source: 'autoloop-command-file',
    processes: hookLayers.length ? hookLayers : [rest[0], ...computed],
    unavailable: missing
  });
}

export async function enrichAutoloopInvocation(record) {
  if (!record?.processes?.some(item => item.commandLineSource === 'pending-commandLine' || item._compute)) return record;
  try {
    const { commandLine } = await import('../vendor/agent-autoloop/host/command.ts');
    const adapter = record.processes[0];
    const argv = [adapter.file, ...adapter.args];
    const [program, args] = commandLine(argv);
    const computed = processLayer({
      role: '按 Autoloop run.ts 相同的 commandLine() 从 argv 得到的 spawn 参数',
      source: 'autoloop-commandLine',
      file: program,
      args,
      cwd: adapter.cwd,
      env: null,
      stdin: null,
      stdout: adapter.stdout,
      stderr: adapter.stderr,
      exitCode: adapter.exitCode,
      commandLineSource: 'autoloop-commandLine',
      unavailable: ['这一层是用与 Autoloop run.ts 相同的函数从命令记录计算的，不是另写的命令。工作台没有执行这次 spawn，所以没有 PID。']
    });
    return cliInvocation({
      source: record.source,
      processes: [adapter, computed],
      unavailable: record.unavailable || []
    });
  } catch {
    return record;
  }
}


// The visible raw block is exactly: commandLine, then a newline, then stdin.
// Nothing else is added. Secrets are already redacted in the recorded fields.
export function cliPrimaryLayer(invocation = {}) {
  const layers = (invocation.processes && invocation.processes.length) ? invocation.processes : [invocation];
  for (let i = layers.length - 1; i >= 0; i--) {
    if (layers[i] && (layers[i].commandLine || layers[i].file)) return layers[i];
  }
  return layers[layers.length - 1] || invocation;
}

export function cliRawText(layer = {}) {
  const line = layer.commandLine || '';
  if (layer.stdin == null) return line;
  if (!line) return String(layer.stdin);
  return line + '\n' + layer.stdin;
}
