import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { failure } from './store.mjs';

const args = {codex:['login'],claude:['auth','login'],agy:[],codebuddy:[],grok:['login']};
export async function launchInteractiveLogin(cli,program,run=promisify(execFile)) {
  if (!Object.hasOwn(args,cli) || !program || !path.isAbsolute(program)) throw failure(400,'缺少可用的登录程序');
  if(process.platform!=='win32') throw failure(409,'本机终端启动入口仅支持 Windows');
  const cwd=path.join(tmpdir(),'agent-workbench-account-setup');
  mkdirSync(cwd,{recursive:true});
  // The browser never supplies an executable path or shell arguments.
  const cmd='Start-Process -ErrorAction Stop -WindowStyle Normal -FilePath $env:WB_AUTH_PROGRAM -WorkingDirectory $env:WB_AUTH_CWD'
    +(args[cli].length ? " -ArgumentList '"+args[cli].join(' ')+"'" : '');
  await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],
    {windowsHide:true,timeout:15000,env:{...process.env,WB_AUTH_PROGRAM:program,WB_AUTH_CWD:cwd}}).catch(()=>{throw failure(502,'无法打开本机 CLI 登录窗口')});
  return {phase:'opened'};
}
