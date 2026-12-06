import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseAgyUsage,codexQuota,parseZcodeQuota,zcodeQuota,saveZcodeKey,cliQuota,parseGrokUsage} from '../src/cli-quota.mjs';

test('normalizes grok usage json',()=>{
  const {items,plan}=parseGrokUsage({status:'ok',plan:'Premium',period:'weekly',usedPercent:5.612,resetsAt:'2026-12-12T10:50:44Z'});
  assert.equal(plan,'Premium');
  assert.deepEqual(items,[{label:'周额度',percent:94,resetAt:'2026-12-12T10:50:44Z'}]);
  assert.throws(()=>parseGrokUsage({status:'error',error:'boom'}),/boom/);
});

test('parses agy usage lines and drops epoch resets',()=>{
  const items=parseAgyUsage('Gemini Models\tWeekly Limit Remaining\t92%\t2026-12-12T23:00:26Z\nGemini Models\tFive Hour Limit Remaining\t70%\t2026-12-06T04:00:26Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z\n');
  assert.deepEqual(items,[{label:'Gemini Models·Weekly',percent:92,resetAt:'2026-12-12T23:00:26Z'},
    {label:'Gemini Models·Five Hour',percent:70,resetAt:'2026-12-06T04:00:26Z'},
    {label:'Claude and GPT models·Weekly',percent:100,resetAt:'1970-01-01T00:00:00Z'}]);
});

test('normalizes codex usage response',async()=>{
  const dir=await mkdtemp(path.join(tmpdir(),'codex-'));
  const home=dir;
  await mkdir(path.join(home,'.codex'));
  await writeFile(path.join(home,'.codex','auth.json'),JSON.stringify({tokens:{access_token:'tok',account_id:'acct'}}));
  const original=global.fetch;
  global.fetch=async()=>({ok:true,status:200,json:async()=>({plan_type:'prolite',rate_limit:{primary_window:{used_percent:11,limit_window_seconds:604800,reset_at:1797038609}}})});
  try{
    const quota=await codexQuota(home);
    assert.equal(quota.plan,'prolite');
    assert.deepEqual(quota.items,[{label:'周额度',percent:89,resetAt:new Date(1797038609*1000).toISOString()}]);
  } finally { global.fetch=original; await rm(dir,{recursive:true,force:true}); }
});

test('orders zcode token limits as 5-hour then weekly',()=>{
  const {items,level}=parseZcodeQuota({data:{level:'pro',limits:[
    {type:'TIME_LIMIT',percentage:7},{type:'TOKENS_LIMIT',percentage:44,nextResetTime:200},{type:'TOKENS_LIMIT',percentage:53,nextResetTime:100}]}});
  assert.equal(level,'pro');
  assert.deepEqual(items,[{label:'5小时额度',percent:47,resetAt:new Date(100).toISOString()},{label:'周额度',percent:56,resetAt:new Date(200).toISOString()}]);
});

test('zcode quota reads saved key and rethrows missing key',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'zcode-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const keyFile=path.join(dir,'zcode-quota.json');
  await assert.rejects(zcodeQuota(keyFile),/API Key/);
  await saveZcodeKey(keyFile,'k123');
  const original=global.fetch;
  global.fetch=async(url,init)=>{calls.push(init.headers.Authorization);return {ok:true,status:200,json:async()=>({data:{level:'glide',limits:[{type:'TOKENS_LIMIT',percentage:20,nextResetTime:1000}]}})};};
  const calls=[];
  try{
    const quota=await zcodeQuota(keyFile);
    assert.deepEqual(calls,['k123']);
    assert.deepEqual(quota.items,[{label:'额度',percent:80,resetAt:new Date(1000).toISOString()}]);
    const merged=await cliQuota('zcode',null,keyFile);
    assert.equal(merged.cli,'zcode');assert.ok(merged.fetchedAt);
  } finally { global.fetch=original; }
});

test('serves quota over http and saves zcode key',async t=>{
  const {application}=await import('../server.mjs');
  const dir=await mkdtemp(path.join(tmpdir(),'quota-http-'));
  const app=await application({dbFile:path.join(dir,'desk.sqlite'),workspace:dir,
    quotaKeyFile:path.join(dir,'zcode-quota.json'),
    listEggClis:()=>['agy','codex','grok','zcode'].map(id=>({id,available:id==='agy',executable:id==='agy'?process.execPath:null}))});
  const base=await app.listen();
  t.after(async()=>{await new Promise(r=>app.server.close(r));await rm(dir,{recursive:true,force:true})});
  const req=async(p,data)=>{const r=await fetch(base+p,{method:'POST',headers:{Origin:base,'content-type':'application/json'},body:JSON.stringify(data)});return [r.status,await r.json()]};
  const [s1,b1]=await req('/api/cli/quota',{cli:'zcode'});
  assert.equal(s1,409);assert.match(b1.error,/API Key/);
  const original=global.fetch;
  const remote=(url,init)=>String(url).includes('127.0.0.1')||String(url).includes('localhost') ? original(url,init)
    : {ok:true,status:200,json:async()=>({success:false,msg:'认证失败'})};
  global.fetch=remote;
  try{
    const [s2,b2]=await req('/api/cli/quota',{cli:'zcode',key:'abc'});
    assert.equal(s2,409);assert.match(b2.error,/认证失败/);
  } finally { global.fetch=original; }
  const [s3,b3]=await req('/api/cli/quota',{cli:'agy'});
  assert.equal(s3,409);assert.match(b3.error,/agy/);
  assert.equal((await req('/api/cli/quota',{cli:'dsh'}))[0],400);
});
