// Real ordinary Chrome, fresh temporary profile, about:blank only. No CDP,
// platform request or credentials. Close only this verified blank test window.
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {spawn,execFile} from 'node:child_process';import {fileURLToPath} from 'node:url';
import {nativeXArgs,queryNativeBrowser} from '../src/x-native-login.mjs';
const settings={binary:'C:/Program Files/Google/Chrome/Application/chrome.exe',profile:path.join(fs.mkdtempSync(path.join(os.tmpdir(),'maitian-native-')),'chrome-profile-l1-x-ffffffffffffffffffffffff'),port:9497};
const args=nativeXArgs({},settings);args[args.length-1]='about:blank';args.splice(args.length-1,0,'--disable-background-networking');
const child=spawn(settings.binary,args,{detached:true,stdio:'ignore',windowsHide:false});let error;child.once('error',e=>error=e);child.unref();
let owner,shown=false;
const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
const run=argv=>new Promise((resolve,reject)=>execFile(ps,['-NoProfile','-NonInteractive',...argv],{encoding:'utf8',windowsHide:true,timeout:10000},(e,o)=>e?reject(e):resolve(o.trim())));
try{
 for(let i=0;i<30;i++){if(error)throw error;const rows=await queryNativeBrowser(settings);if(rows.length){owner=rows[0];break;}await new Promise(r=>setTimeout(r,150));}
 assert.ok(owner);assert.equal(owner.native,true);assert.ok(!args.some(a=>/remote-debugging|enable-automation/.test(a)));
 await run(['-File',fileURLToPath(new URL('./show-l1-browser.ps1',import.meta.url)),'-BrowserPid',String(owner.pid),'-Profile',settings.profile,'-Port','0','-Binary',settings.binary]);shown=true;
}finally{
 if(owner){const check=await queryNativeBrowser(settings);assert.equal(check[0]?.pid,owner.pid);await run(['-Command',`$p=Get-Process -Id ${owner.pid}; if(!$p.CloseMainWindow()){throw 'Could not close own blank fixture'}`]);
  for(let i=0;i<30&&(await queryNativeBrowser(settings)).length;i++)await new Promise(r=>setTimeout(r,100));
  assert.equal((await queryNativeBrowser(settings)).length,0);
 }
}
console.log(JSON.stringify({ok:true,native:true,shown,portFlag:false,automationFlag:false,scope:'fresh temporary about:blank; no CDP or platform navigation; verified own window closed'}));
