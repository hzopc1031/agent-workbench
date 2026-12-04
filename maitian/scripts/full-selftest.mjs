// First-party test orchestrator. These tests use fixtures/temporary databases or blank Chrome.
// This does NOT claim real platform publication/comment/login acceptance.
import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const out=path.resolve(process.argv[2]||path.join(root,'_local-full-selftest'));fs.mkdirSync(out,{recursive:true});
const names=fs.readdirSync(path.join(root,'scripts')).filter(n=>n.endsWith('-selftest.mjs')&&n!=='full-selftest.mjs').sort();
const result={startedAt:new Date().toISOString(),level:'offline-or-isolated-browser',actualPlatformSubmission:false,results:[]};let next=0;
const serialBrowsers=new Set(['l1-browser-close-selftest.mjs','l1-browser-control-selftest.mjs','x-native-browser-selftest.mjs']);let browserQueue=Promise.resolve();
const bundles=new Map();
async function prepareBundle(workbench){
 const key=String(workbench);if(!bundles.has(key))bundles.set(key,new Promise(resolve=>{
  const args=[path.join(root,'scripts/prepare-bilibili-publisher.mjs'),...(workbench?['--workbench']:[])];
  const p=spawn(process.execPath,args,{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});let log='';
  p.stdout.on('data',b=>{log+=b;});p.stderr.on('data',b=>{log+=b;});p.on('error',e=>resolve({error:e.message}));
  p.on('close',code=>{fs.writeFileSync(path.join(out,'prepare-bundle-'+key+'.log'),log);try{const value=JSON.parse(log.trim().split(/\r?\n/).at(-1));resolve(code===0?value:{error:log});}catch{resolve({error:log});}});
 }));return bundles.get(key);
}
async function worker(){
 while(next<names.length){const name=names[next++],startedAt=new Date().toISOString();
  let release;const prior=browserQueue;if(serialBrowsers.has(name)){browserQueue=new Promise(r=>{release=r;});await prior;}
  let extra=[];
  if(['bilibili-prefill-selftest.mjs','video-prefill-workbench-selftest.mjs'].includes(name)){
    const bundle=await prepareBundle(name.startsWith('video-'));
    if(bundle.error){release?.();result.results.push({name,startedAt,ok:false,error:'Prepared bundle prerequisite failed',detail:bundle.error});continue;}
    extra=[bundle.directory];
  }
  const item=await new Promise(resolve=>{
   const child=spawn(process.execPath,[path.join(root,'scripts',name),...extra],{cwd:root,windowsHide:true,stdio:['ignore','pipe','pipe']});let log='',timedOut=false;
   child.stdout.on('data',b=>{log+=b;});child.stderr.on('data',b=>{log+=b;});
   const timer=setTimeout(()=>{timedOut=true;child.kill();},90000);
   child.once('error',e=>{clearTimeout(timer);resolve({name,startedAt,ok:false,error:e.message});});
   child.once('close',code=>{clearTimeout(timer);const file=path.join(out,name+'.log');fs.writeFileSync(file,log);resolve({name,startedAt,endedAt:new Date().toISOString(),ok:code===0&&!timedOut,code,timedOut,log:file});});
  });release?.();result.results.push(item);fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(item));
 }
}
await Promise.all([worker(),worker()]);result.endedAt=new Date().toISOString();result.passed=result.results.filter(r=>r.ok).length;result.failed=result.results.filter(r=>!r.ok).length;
fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({total:result.results.length,passed:result.passed,failed:result.failed}));if(result.failed)process.exitCode=1;
