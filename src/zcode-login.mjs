import { spawn } from 'node:child_process';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Only expose the vendor authorization link and session state. Never relay CLI
// output, account details, or credentials to the browser or application logs.
export function zcodeLoginSession({ timeoutMs = 10 * 60_000 } = {}) {
  let active, state = {phase:'idle'};
  const status = () => ({...state});
  function stop(phase) {
    if (!active || active.stopped) return status();
    const run = active;
    run.stopped = true;
    state = {phase,region:run.region};
    if (run.shim && run.child.pid)
      spawn('taskkill.exe',['/PID',String(run.child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'}).once('error',()=>run.child.kill());
    else run.child.kill();
    return status();
  }
  function start(program,region) {
    if (active) return status();
    if (!path.isAbsolute(program) || !['bigmodel','zai'].includes(region)) throw Error('智谱登录参数有误');
    const cwd = mkdtempSync(path.join(tmpdir(),'zcode-login-'));
    const shim = process.platform === 'win32' && /\.cmd$/i.test(program), bundle = /\.cjs$/i.test(program);
    const args = ['login',region,'--no-browser','--json'];
    const env = Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(PATH|PATHEXT|SystemRoot|WINDIR|ComSpec|TEMP|TMP|TMPDIR|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|LANG|LC_ALL|ZCODE_DATA_BASE_DIR|HTTPS?_PROXY|ALL_PROXY|NO_PROXY)$/i.test(k)));
    if (shim) env.WORKBENCH_ZCODE_LOGIN = program;
    let child;
    try {
      child = spawn(bundle ? process.execPath : shim ? process.env.ComSpec || 'cmd.exe' : program,
        bundle ? [program,...args] : shim ? ['/d','/v:off','/s','/c','""%WORKBENCH_ZCODE_LOGIN%" '+args.join(' ')+'"'] : args,
        {cwd,env,windowsHide:true,windowsVerbatimArguments:shim,stdio:['ignore','pipe','pipe']});
    } catch { rmdirSync(cwd); state = {phase:'failed',region}; return status(); }
    const run = active = {child,region,shim,stopped:false};
    state = {phase:'starting',region};
    let result = '', line = '', expectUrl = false;
    const timer = setTimeout(()=>stop('expired'),timeoutMs);
    timer.unref?.();
    child.stderr.setEncoding('utf8').on('data',chunk=>{
      if (run.stopped) return;
      line += chunk;
      if (line.length > 65536) { stop('failed'); return; }
      const parts = line.split(/\r?\n/); line = parts.pop();
      for (const part of parts) {
        if (expectUrl && part.trim()) {
          try {
            const url = new URL(part.trim());
            if (url.protocol !== 'https:' || url.username || url.password || url.port ||
                !/(^|\.)(bigmodel\.cn|z\.ai)$/.test(url.hostname)) throw Error();
            state = {phase:'waiting',region,url:url.href};
          } catch { stop('failed'); return; }
          expectUrl = false;
        } else if (part.trim()==='Open this URL to sign in:') expectUrl = true;
      }
    });
    child.stdout.setEncoding('utf8').on('data',chunk=>{
      if (run.stopped) return;
      result += chunk; if(result.length>65536) stop('failed');
    });
    child.once('error',()=>{ if(!run.stopped) state={phase:'failed',region}; });
    child.once('close',code=>{
      clearTimeout(timer);
      if (!run.stopped) {
        let ready = false;
        try { ready = code === 0 && JSON.parse(result).status === 'ready'; } catch {}
        state = {phase:ready?'confirmed':'failed', region};
      }
      result = line = ''; active = undefined;
      try { rmdirSync(cwd); } catch {}
    });
    return status();
  }
  return {status,start,cancel:()=>stop('cancelled')};
}
