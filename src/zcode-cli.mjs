import { execFile } from 'node:child_process';
import { copyFileSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { findCli } from './sources.mjs';
import { backgroundClis } from './cli-types.mjs';
import { watchChild, windowsCommandLine } from './cli-invocation.mjs';

const label = backgroundClis.zcode;
// ZCode takes the model of an unattended run from defaultModelSelection of the personal provider config.
const defaultProvider = 'account:bigmodel-individual-coding-plan';
const officialModels = ['GLM-5.4', 'GLM-5.3', 'GLM-5.3-Flash'];
const levels = ['max', 'high', 'low'];
// 节点技能由工作台拼进提示词；禁掉 Skill 工具同时移除启动时扫描到的全库清单（2026-12-15 实测 118 个 → 无）。
const disallowedTools = 'Bash,Edit,Write,mcp__node_repl__js,Skill';
const attachedPrompt = '附件 prompt.md 是本轮的完整任务说明。请阅读它，按其中的要求作答，只输出它要求的结果。';
const readJson = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const isFile = file => { try { return statSync(file).isFile(); } catch { return false; } };

// The desktop app ships zcode.cjs under its install directory and puts no launcher on PATH.
const bundles = root => [root, path.join(root, 'resources', 'glm')].map(dir => path.join(dir, 'zcode.cjs')).filter(isFile);
const launcher = location => ['zcode', 'zcode.cjs'].map(name => findCli(name, name === 'zcode' ? '.exe' : '', location)
  || (process.platform === 'win32' && findCli(name, '.cmd', location))).find(Boolean);

export function findZcode(directory) {
  // zcode.exe and the desktop ZCode.exe differ only by case: prefer the bundled entry beside it.
  const desktop = root => bundles(root)[0] ?? null;
  if (directory) return desktop(directory) || launcher(directory) || null;
  const onPath = ['', path.join(homedir(), '.local', 'bin'), ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] : [])]
    .map(launcher).find(Boolean);
  if (onPath) return desktop(path.dirname(onPath)) ?? onPath;
  return [process.env.ZCODE_WINDOWS_APP_INSTALL_DIR, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'ZCode')]
    .filter(Boolean).map(desktop).find(Boolean) ?? null;
}

const zcodeHome = () => path.join(process.env.ZCODE_DATA_BASE_DIR?.trim() || homedir(), '.zcode', 'v2');
const personalConfig = () => path.join(zcodeHome(), 'provider_config.json');
const configuredSelection = () => readJson(personalConfig())?.config?.defaultModelSelection ?? null;

function catalog(program) {
  const { active, bundled } = builtinPaths(program);
  return readJson(active ?? bundled ?? '');
}

// The bundled entry cannot find its own catalog: the desktop host passes both paths.
// The active file is the user's own when present, otherwise a scratch copy that the CLI may refresh.
function builtinPaths(program) {
  const root = path.join(zcodeHome(), 'runtime', 'provider');
  let cached = [];
  try {
    cached = readdirSync(root, { recursive: true }).filter(name => name.endsWith('zcode-builtin.json'))
      .map(name => path.join(root, name)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  } catch { /* the CLI has not cached the catalog yet */ }
  const bundled = program ? path.join(path.dirname(program), '..', 'config', 'provider', 'zcode-builtin.json') : '';
  return { active: cached[0] ?? null, bundled: isFile(bundled) ? bundled : null };
}

// The Windows desktop distribution ships the OS keyring next to app.asar,
// outside the standalone CLI module's package search path.
export function zcodeBundleArgs(program) {
  if (!/\.cjs$/i.test(program)) return [];
  const native = process.platform === 'win32' && path.basename(program).toLowerCase() === 'zcode.cjs'
    && path.join(path.dirname(program),'..','app.asar.unpacked','node_modules','@napi-rs',
      'keyring-win32-' + process.arch + '-msvc','keyring.win32-' + process.arch + '-msvc.node');
  return native && isFile(native)
    ? ['--require', fileURLToPath(new URL('./zcode-desktop-keyring.cjs',import.meta.url)),program] : [program];
}

export function prepareZcodeCatalog(program, scratch, env) {
  const {active, bundled} = builtinPaths(program);
  if (!active && !bundled) return;
  const target = active ?? path.join(scratch,'zcode-builtin.json');
  if (!active) copyFileSync(bundled,target);
  env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = target;
  if (bundled && bundled !== target) env.ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE = bundled;
}

export function zcodeModels(program) {
  const providerId = configuredSelection()?.providerId ?? defaultProvider;
  const config = catalog(program)?.config ?? {};
  const provider = (config.providerConfigRules?.providerRules ?? []).find(rule => rule.providerId === providerId);
  const enabled = new Set((config.modelConfigRules?.builtinProviderModelRules ?? [])
    .filter(rule => rule.providerId === providerId && rule.config?.enabled !== false).map(rule => rule.modelId));
  const models = (provider?.config?.builtinModelIds ?? []).filter(model => enabled.has(model));
  return (models.length ? models : officialModels).flatMap(model => levels.map(level => model + '$' + level));
}

// A model is "GLM-5.4$max", a bare model id at its highest level, or ZCode's own picker value "provider/model$level".
export function zcodeSelection(model) {
  const value = String(model ?? '').trim();
  const parts = value.match(/^(?:([\w:@.\[\]-]{1,120})\/)?([\w.\[\]-]{1,80})(?:\$([a-z]{1,10}))?$/i);
  if (value && !parts) throw Error('模型或会话编号无效');
  return { providerId: parts?.[1] ?? configuredSelection()?.providerId ?? defaultProvider,
    modelId: parts?.[2] ?? officialModels[0], options: { reasoningLevel: parts?.[3] ?? levels[0] } };
}

export function readZcodeResult(stdout, stderr) {
  const lines = String(stderr ?? '').split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !/^(?:Experimental)?Warning\b|ZCode Built-in\b/.test(line));
  const detail = (lines.find(line => /^Error:/.test(line)) ?? lines[0])?.replace(/^Error:\s*/, '');
  let result = null;
  try { result = JSON.parse(String(stdout ?? '').trim() || 'null'); } catch { /* reported below */ }
  const text = result?.response;
  if (typeof text === 'string' && text.trim()) return { text: text.trim(), sessionId: typeof result.sessionId === 'string' ? result.sessionId : null };
  if (/select a model|no available models|login|sign in|unauthori[sz]ed|unauthenticated|credential/i.test(detail ?? ''))
    throw Error(label + ' 没有可用模型，请先在本机终端运行 zcode login 完成智谱账号授权。');
  throw Error(label + (detail ? ' 未完成本轮：' + detail.slice(0, 300) : ' 未返回正文，请检查安装、登录及运行记录。'));
}

export async function runZcode({ cwd, prompt, directory, model, sessionId, onInvocation, timeoutMs = 10 * 60 * 1000 }) {
  const program = findZcode(directory);
  if (!program) throw Error('未找到 ' + label + '，请检查安装目录。');
  if (sessionId && !/^[a-z0-9][\w./:@\[\]-]{0,159}$/i.test(sessionId)) throw Error('模型或会话编号无效');
  const scratch = await mkdtemp(path.join(tmpdir(), 'agent-workbench-zcode-'));
  try {
    const config = path.join(scratch, 'provider_config.json');
    const personal = readJson(personalConfig()) ?? {};
    await writeFile(config, JSON.stringify({ ...personal, schemaVersion: 1, config: {
      providerConfigRules: { providerRules: [] }, modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
      ...personal.config, defaultModelSelection: zcodeSelection(model) } }));
    const bundle = /\.cjs$/i.test(program), shim = process.platform === 'win32' && /\.cmd$/i.test(program);
    const head = zcodeBundleArgs(program);
    // 计划模式会让模型去调 ExitPlanMode，无人批准时整轮零正文（见 tests 与 12-06 对照记录）；工具禁用清单已挡住副作用。
    const flags = (text, extra = []) => ['-p', text, '--disallowedTools', disallowedTools, '--json',
      ...(sessionId ? ['--resume', sessionId] : []), ...extra];
    const file = bundle ? process.execPath : shim ? (process.env.ComSpec || 'cmd.exe') : program;
    // The prompt is a command line value. Leave room for the Windows limit; a .cmd shim cannot carry it safely.
    const inline = !shim && windowsCommandLine(file, [...head, ...flags(prompt)]).length <= 30_000;
    const task = path.join(scratch, 'prompt.md');
    if (!inline) await writeFile(task, prompt);
    const values = flags(inline ? prompt : attachedPrompt, inline ? [] : ['--attach', task]);
    const args = shim ? ['/d', '/v:off', '/s', '/c', '""%WORKBENCH_BACKGROUND_CLI%" '
      + values.map(arg => /\s/.test(arg) ? '"' + arg + '"' : arg).join(' ') + '"'] : [...head, ...values];
    // A workbench started from a ZCode session must not hand its desktop endpoint to the unattended CLI.
    // Proxy env vars go too: the zcode API and its token endpoint are domestic (open.bigmodel.cn / bigmodel.cn);
    // through the local system proxy their connections were cut mid-run (12-11 evening, "other side closed",
    // retries until the node timeout), and the token request ignores no_proxy, so the child gets no proxy at all.
    // Foreign pages it fetches (GitHub, arXiv, HF) were verified reachable direct.
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => !/^(AGENT_AUTOLOOP_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|ZCODE_(?!DATA_BASE_DIR$))/i.test(key)
        && !/^(HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY|NODE_USE_ENV_PROXY)$/i.test(key)));
    env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = config;
    prepareZcodeCatalog(program,scratch,env);
    if (shim) env.WORKBENCH_BACKGROUND_CLI = program;
    return await new Promise((resolve, reject) => {
      const child = execFile(file, args, { cwd, env, windowsHide: true, windowsVerbatimArguments: shim,
        encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
        const invocation = watched.finish({ exitCode: error ? error.code ?? null : 0, signal: error?.signal ?? null, stdout, stderr });
        try {
          if (error?.killed) throw Error(label + ' 执行超时。');
          resolve({ ...readZcodeResult(stdout, stderr), invocation });
        } catch (cause) { reject(Object.assign(cause, { invocation })); }
      });
      const watched = watchChild(child, { file, args, cwd, env, timeoutMs, windowsVerbatim: shim, role: label },
        { onUpdate: recorded => { try { onInvocation?.(recorded); } catch (error) { child.kill(); reject(error); } } });
      child.stdin.on('error', () => {});
      child.stdin.end();
    });
  } finally { await rm(scratch, { recursive: true, force: true, maxRetries: 3 }).catch(() => {}); }
}
