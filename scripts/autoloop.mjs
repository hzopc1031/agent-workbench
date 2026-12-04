import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { unifiedConfigFile } from '../src/unified-config.mjs';

const args = process.argv.slice(2);
const commands = new Set(['help', 'status', 'doctor', 'check', 'rules', 'runs', 'why', 'run', 'pause', 'resume', 'replay', 'stop', 'answer',
  'resolve', 'emit', 'tell', 'ask', 'mcp', 'key', 'backup']);
if (!commands.has(args[0] ?? 'help')) throw Error('此入口用于项目运行管理。请用 npm start 启动工作台。');
const program = fileURLToPath(new URL('../vendor/agent-autoloop/bin/agent-autoloop.ts', import.meta.url));
const config = JSON.parse(readFileSync(unifiedConfigFile(), 'utf8'));
if (config.mode !== 'live') throw Error('管理命令仅支持正式合并配置');
const child = spawn(process.execPath, [program, ...args], { windowsHide: true, stdio: 'inherit',
  env: { ...process.env, AGENT_AUTOLOOP_HOME: config.autoloopHome, AGENT_AUTOLOOP_RULES: config.rulesFile, AGENT_AUTOLOOP_DB: config.database } });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
