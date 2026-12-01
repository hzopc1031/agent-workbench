import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { autoloopHome } from '../src/autoloop.mjs';

const args = process.argv.slice(2);
const commands = new Set(['help', 'status', 'doctor', 'check', 'rules', 'runs', 'why', 'run', 'pause', 'resume', 'replay', 'stop', 'answer',
  'resolve', 'emit', 'tell', 'ask', 'mcp', 'key', 'backup']);
if (!commands.has(args[0] ?? 'help')) throw Error('此入口用于项目运行管理。启动用 npm run autoloop。');
const program = fileURLToPath(new URL('../vendor/agent-autoloop/bin/agent-autoloop.ts', import.meta.url));
const child = spawn(process.execPath, [program, ...args], { windowsHide: true, stdio: 'inherit',
  env: { ...process.env, AGENT_AUTOLOOP_HOME: autoloopHome, AGENT_AUTOLOOP_RULES: path.join(autoloopHome, 'rules.json') } });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
