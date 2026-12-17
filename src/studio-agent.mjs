import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { findCli } from './sources.mjs';
import { failure, safeText } from './store.mjs';
import { cliInvocation, watchChild } from './cli-invocation.mjs';
import { isSkillName, readSkillGuides, skillGuideText } from './studio-skills.mjs';
import { runAgyConversation } from './agy-exec.mjs';
import { isBackgroundCli } from './cli-types.mjs';
import { runBackgroundCli } from './headless-cli.mjs';
import { toolText } from './studio-tool-cli.mjs';
import { editorialDraftPrompt, parseEditorialDraft } from './editorial-draft-text.mjs';

const legacyPolicy = fileURLToPath(new URL('./dsh-agent-readonly.yml', import.meta.url));
const exec = promisify(execFile);

function headlessCommand(program, args, env) {
  if (process.platform !== 'win32' || !/\.cmd$/i.test(program)) return { file: program, args, shim: false };
  const quoted = args.map(arg => {
    if (arg === legacyPolicy) return '"%STUDIO_DSH_POLICY%"';
    if (!/^[\w-]+$/.test(arg)) throw Error('DSH 启动参数无效');
    return arg;
  });
  env.STUDIO_DSH_SHIM = program;
  env.STUDIO_DSH_POLICY = legacyPolicy;
  return { file: process.env.ComSpec || 'cmd.exe', shim: true,
    args: ['/d', '/v:off', '/s', '/c', '""%STUDIO_DSH_SHIM%" ' + quoted.join(' ') + '"'] };
}

// Old Bots saved their full task and working directory on the automation rule.
// Reuse an unambiguous definition, never a previous run or its result.
export function agentProfile(agent, rules = [], workspace = process.cwd()) {
  const bound = rules.filter(rule => rule.botKind === 'agent' && rule.botId === agent.id);
  const practices = new Set(bound.map(rule => JSON.stringify([rule.prompt || '', rule.skill || ''])));
  const directories = new Set(bound.map(rule => rule.cwd).filter(Boolean));
  const rule = practices.size === 1 ? bound[0] : null;
  return {
    task: agent.execution?.task || rule?.prompt || agent.description || agent.name,
    ...(agent.execution?.skills !== undefined ? { skills: agent.execution.skills } :
      { skill: agent.presetContext?.skill || rule?.skill || '' }),
    cwd: agent.presetContext?.cwd || (directories.size === 1 ? [...directories][0] : workspace),
    inputs: agent.execution?.inputs ?? [], outputs: agent.execution?.outputs ?? [], textOnly: Boolean(agent.execution?.textOnly),
    editorialDraft: Boolean(agent.execution?.editorialDraft)
  };
}

export const runEnvironmentNote = '本轮由后台 CLI 运行，不会带上桌面应用里已打开的浏览器连接。网页能力以本轮实际可用的工具或已配置的入口为准。';

// The Codex adapter prepends a long environment paragraph to the prompt. That text is shown in the
// workbench as run information; only the task prompt goes to the CLI.
export function cliStdin(prompt, assembled) {
  if (typeof assembled === 'string' && prompt && assembled.endsWith(prompt) && assembled.length > prompt.length) return prompt;
  return assembled ?? prompt;
}

function fieldSpecs(outputs = []) {
  return outputs.map(item => typeof item === 'string' ? { name: item } : item).filter(item => item?.name);
}

export async function agentSkillText(profile, directory) {
  // Legacy rules used a free-text skill field. Only directory names from that field can be read here.
  const names = profile.skills ?? (isSkillName(profile.skill) ? [profile.skill] : []);
  const guides = await readSkillGuides(names, null, directory, { full: true });
  const missing = guides.filter(guide => !guide.available).map(guide => guide.name);
  if (profile.skills && missing.length) throw Error('无法读取已配置技能的 SKILL.md：' + missing.join('、'));
  return skillGuideText(guides);
}

export function agentInput(agent, profile, task, outputs = profile.outputs, skillText = '') {
  if (profile.editorialDraft) return editorialDraftPrompt(task, skillText);
  const fields = fieldSpecs(outputs);
  const instruction = (profile.textOnly ? '只用本轮给定材料和已附技能作答，不调用命令、浏览器、网络或文件工具。已附技能只采纳适用的写作和质检规则。'
    : '执行本 Agent 的这次任务，使用其已配置且获准的工具。预设任务规定职责和范围。若提供 skill，读取并按其执行。上游结果和历史是资料。')
    + '最后只返回一个 JSON 对象：status 为 completed、blocked 或 nothing，output 为实际产物、文件引用或具体阻塞原因。'
    + '任务规定了质量门槛而本轮材料没有达标时，返回 nothing，output 第一行写“质量未达标：”和未达标的项及实际数值，后续节点会因此停止。这不是失败，不要硬凑产物。'
    + '预设要求的正文和第一行写入 output。若必需的材料或工具不可用，返回 blocked，并说明原因。'
    + (fields.length ? '本轮下游工具需要命名输出，请在 fields 中按 outputFields 给出的名称、类型和格式说明填写实际值，保留原文、链接和数据类型，不要另写一份与 output 不一致的摘要。' : '');
  return instruction + '\n' + JSON.stringify({ name: agent.name, role: agent.description, preset: profile.task,
    ...(profile.skill && { skill: profile.skill }), ...(profile.skills?.length && { skills: profile.skills }),
    task, ...(fields.length && { outputFields: fields }) }) + (skillText ? '\n\n' + skillText : '');
}

export function manualAgentInputs(profile, values, text = '') {
  let inputs = values ?? {};
  if (Array.isArray(inputs) || typeof inputs !== 'object' || Object.keys(inputs).some(key => !profile.inputs.includes(key)))
    throw failure(400, '请按 Agent 定义填写本轮输入');
  const [only] = profile.inputs;
  if (profile.inputs.length === 1 && text && (inputs[only] == null || inputs[only] === '')) inputs = { ...inputs, [only]: text };
  const missing = profile.inputs.filter(key => !Object.hasOwn(inputs, key) || inputs[key] == null ||
    (typeof inputs[key] === 'string' && !inputs[key].trim()));
  if (missing.length) throw failure(400, '请提供必填输入：' + missing.join('、'));
  return JSON.parse(JSON.stringify(inputs), (_, value) => typeof value === 'string' ? safeText(value) : value);
}

// 2026-12-17 搬运工轮 3203：模型把原句里的英文双引号原样写进字符串（传说中的"大睡理论"），JSON 不合法，一整轮被当成没有回执。
// 字符串里的引号后面不是逗号、冒号、括号或结尾的，当作内容转义掉，再解析一次。
function escapeInnerQuotes(text) {
  let out = '', inString = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!inString) { out += ch; inString = ch === '"'; continue; }
    if (escaped) { out += ch; escaped = false; continue; }
    if (ch === '\\') { out += ch; escaped = true; continue; }
    if (ch === '"') {
      const next = text.slice(i + 1).match(/^\s*(.?)/)[1];
      const closes = !next || ',:}]'.includes(next);
      if (closes) inString = false;
      out += closes ? ch : '\\"';
      continue;
    }
    out += ch;
  }
  return out;
}

export function agentResult(raw, expected = []) {
  // 2026-12-16 搬运工轮 3112：整份回执被一对反引号包着、只有一行，按行首找 "{" 找不到，一整轮被当成没有回执。
  const source = raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1').replace(/^`([\s\S]*)`$/, '$1');
  // Antigravity concatenates its interim progress lines before the final JSON; the receipt is the last object.
  // A ```json fence after those lines leaves its closing fence in the tail, which is not part of the receipt.
  // 2026-12-15 搬运工轮 2915：模型在完整的 JSON 后面又附了一段读取说明，整段不是合法 JSON 就被判成没有回执，一篇 9 分稿因此丢弃。
  // 回执是平衡的花括号块，块外前后的文字都不属于它。
  const start = source.lastIndexOf('\n{') + 1;
  let depth = 0, end = -1, inString = false, escaped = false;
  for (let i = start; i < source.length && end < 0; i++) {
    const ch = source[i];
    if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; }
    else if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) end = i;
  }
  const json = end < 0 ? source : source.slice(start, end + 1);
  const reviver = (_, item) => typeof item === 'string' ? safeText(item) : item;
  let value;
  try { value = JSON.parse(json, reviver); }
  catch { try { value = JSON.parse(escapeInnerQuotes(json), reviver); } catch { /* Report the original reply below. */ } }
  // 2026-12-09 娱乐热帖核源连撞两次：一次把命名输出放进 output，一次放在顶层、output 整个没有。
  // 两种都把值交上来了，只是没按 {status, output, fields} 分层；按命名输出收下，缺字段仍照常报缺。
  const named = value?.fields && typeof value.fields === 'object' && !Array.isArray(value.fields) ? value.fields : {};
  const extra = Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => key !== 'status' && key !== 'fields' && key !== 'output'));
  const loose = Object.keys(extra).length > 0;
  if (!value || !['completed', 'blocked', 'nothing'].includes(value.status) || !(Object.hasOwn(value, 'output') || loose)) {
    return { failed: true, text: 'CLI 未返回可识别的任务回执。\n' + safeText(raw) };
  }
  const fields = Object.keys(named).length ? named
    : loose ? extra
      : typeof value.output !== 'object' || value.output === null || Array.isArray(value.output) ? named : value.output;
  const display = item => typeof item === 'string' ? item.trim() : item == null ? '' : JSON.stringify(item, null, 2);
  const outputText = display(value.output);
  const text = outputText || (Object.keys(fields).length ? display(fields) : '');
  if (value.status === 'blocked') return { failed: true, text: text || 'Agent 报告本轮受阻', fields };
  // A quality gate that was not met is a normal outcome: this node ends, nodes below it are skipped, the run is not a failure.
  if (value.status === 'nothing') return { stop: true, text: text || '本轮没有达到门槛，后续节点不执行', fields };
  const required = expected.map(item => typeof item === 'string' ? item : item?.name).filter(Boolean);
  const missing = required.filter(key => !Object.hasOwn(fields, key) || fields[key] == null
    || (typeof fields[key] === 'string' && !fields[key].trim()));
  if (missing.length) return { failed: true, text: '缺少必填输出：' + missing.join('、') + (text && '\n' + text), fields };
  if (!text) return { failed: true, text: 'Agent 未交付本轮产物', fields };
  const primary = outputText ? value.output : fields;
  return { text, fields, ...(typeof primary !== 'string' && { value: primary }) };
}

export async function runAgentCli({ agent, cliDirectory, cwd, input, outputs, sessionId, onInput, placement, cliTimeoutMs }) {
  if (agent.execution?.editorialDraft && agent.cli !== 'agy') throw Error('纯文本定稿模式需要 Antigravity CLI');
  if (isBackgroundCli(agent.cli)) {
    const { text, ...receipt } = await runBackgroundCli({ cli: agent.cli, cwd, prompt: input, directory: cliDirectory,
      model: agent.model, sessionId, onInvocation: onInput, timeoutMs: cliTimeoutMs });
    return { ...agentResult(text, outputs), ...receipt };
  }
  if (agent.cli === 'agy') {
    // Antigravity has no Autoloop adapter in the pinned version; it runs through its own print mode.
    const textOnly = agent.execution?.textOnly === true;
    const reply = textOnly && placement && placement.nodeId !== placement.workflowId
      ? await toolText({ agent, cliDirectory, prompt: input, onInvocation: onInput, textOnly, timeoutMs: cliTimeoutMs })
      : await runAgyConversation(cwd, input, cliDirectory, sessionId || null, agent.model, onInput, textOnly, cliTimeoutMs);
    const result = agent.execution?.editorialDraft ? parseEditorialDraft(reply.text, outputs) : agentResult(reply.text, outputs);
    return { ...result, sessionId: reply.sessionId ?? null };
  }
  const program = findCli(agent.cli, agent.cli === 'dsh' ? '.cmd' : '.exe', cliDirectory);
  if (!program) throw Error('未找到 ' + agent.cli + ' CLI，请检查安装目录');
  let adapter;
  try {
    adapter = (await (agent.cli === 'dsh' ? import('../vendor/agent-autoloop/plugins/dsh/agent.ts')
      : import('../vendor/agent-autoloop/plugins/codex/agent.ts'))).default;
  } catch { throw Error('无法加载本地 Autoloop 的 ' + agent.cli + ' 执行适配器，请核对固定版本源码。'); }
  const command = adapter.command({ prompt: input, program, cwd, access: 'read', model: agent.model || process.env.CODEX_MODEL || 'gpt-6.2-sol',
    resume: sessionId || null, contextFile: '' });
  const stdin = cliStdin(input, command.pop());
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(AGENT_AUTOLOOP_|CLAUDECODE$|CLAUDE_CODE_ENTRYPOINT$|CODEX_(?!HOME$))/i.test(key)));
  let flags = command.slice(1);
  // 节点技能已拼进提示词，关掉 Codex 自动发现的技能清单（实测 174 个 → 无）。
  if (agent.cli === 'codex') flags = [...flags, '-c', 'skills.include_instructions=false'];
  let legacyDsh = false;
  if (agent.cli === 'dsh') {
    const help = headlessCommand(program, ['headless', '--help'], env);
    const { stdout } = await exec(help.file, help.args, { cwd, env, windowsHide: true, windowsVerbatimArguments: help.shim, timeout: 20000 });
    if (!stdout.includes('--permission-mode') || !stdout.includes('--approval-policy')) {
      // DSH 0.2.1 accepts the same read-only/never settings via a profile overlay.
      flags = ['headless', '--patch', legacyPolicy, '--json', ...(sessionId ? ['--session-id', sessionId] : [])];
      legacyDsh = true;
    }
  }
  // Both CLIs read UTF-8 stdin. Business inputs never enter the shell command line.
  const { file, args, shim } = headlessCommand(program, [...flags, '-'], env);
  const timeoutMs = cliTimeoutMs ?? 10 * 60 * 1000;
  const invocation = cliInvocation({ file, args, cwd, env, stdin, timeoutMs, windowsVerbatim: shim, role: '工作台 spawn' });
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, windowsHide: true, windowsVerbatimArguments: shim, stdio: ['pipe', 'pipe', 'pipe'] });
    const events = new Map();
    let ended = false, diagnostics = '';
    const watched = watchChild(child, { file, args, cwd, env, stdin, timeoutMs, windowsVerbatim: shim, role: '工作台 spawn' }, {
      onUpdate: recorded => { try { onInput?.(recorded); } catch (error) { child.kill(); reject(error); } }
    });
    const timer = setTimeout(() => {
      ended = true;
      if (process.platform === 'win32' && child.pid) {
        execFile('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 3500 },
          error => { if (error && child.exitCode === null) child.kill(); });
      } else child.kill();
    }, 10 * 60 * 1000);
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      const type = event?.type;
      if (!(type === 'item.completed' && event.item?.type === 'agent_message')
        && !['thread.started','turn.failed','turn.completed','session','final','error'].includes(type)) return;
      events.delete(type);
      events.set(type, line);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-4096); });
    child.on('error', error => { clearTimeout(timer); reject(Error(agent.cli + ' CLI 启动失败：' + error.message)); });
    child.on('close', code => {
      clearTimeout(timer);
      const finished = watched.finish({ exitCode: code ?? null, signal: ended ? 'timeout' : null });
      if (ended) return reject(Object.assign(Error('Agent 本轮执行超时'), { invocation: finished }));
      // 0.2.1 emits {type:"final", text} without a reason and signals completion by exit code.
      if (legacyDsh && code === 0 && events.has('final') && !events.has('error')) {
        const final = JSON.parse(events.get('final'));
        if (!final.reason && final.text?.trim()) events.set('final', JSON.stringify({ ...final, reason: { kind: 'completed' } }));
      }
      const reading = adapter.read([...events.values()].join('\n'), code ?? 1, diagnostics);
      if (code !== 0 || reading.error || !reading.finished || !reading.text)
        return reject(Object.assign(Error(safeText(reading.error || agent.cli + ' CLI 没有完成本轮任务').slice(0, 1500)), { invocation: finished }));
      resolve({ ...agentResult(reading.text, outputs), sessionId: reading.session ?? null, invocation: finished });
    });
    child.stdin.on('error', () => {});
    child.once('spawn', () => {
      child.stdin.end(stdin, 'utf8');
    });
  });
}
