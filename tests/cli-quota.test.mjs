import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createCipheriv,randomBytes,createHash} from 'node:crypto';
import {parseAgyUsage,codexQuota,parseZcodeQuota,zcodeQuota,fetchZcodeQuota,parseGrokUsage,decryptZcodeValue} from '../src/cli-quota.mjs';

test('normalizes grok usage json',()=>{
  const {items,plan}=parseGrokUsage({status:'ok',plan:'Premium',period:'weekly',usedPercent:5.612,resetsAt:'2026-12-12T10:50:44Z'});
  assert.equal(plan,'Premium');
  assert.deepEqual(items,[{label:'周额度',remaining:100-5.612,percent:94,resetAt:'2026-12-12T10:50:44Z'}]);
  assert.throws(()=>parseGrokUsage({status:'error',error:'boom'}),/boom/);
});

test('parses agy usage groups into chinese labels',()=>{
  const items=parseAgyUsage({status:'SUCCESS',command:{data:{groups:[
    {name:'Gemini Models',buckets:[
      {id:'gemini-weekly',window:'weekly',remaining_fraction:0.8783,reset_time:'2026-12-12T23:00:26Z'},
      {id:'gemini-5h',window:'5h',remaining_fraction:0.5446,reset_time:'2026-12-06T04:00:26Z'}]},
    {name:'Claude and GPT models',buckets:[
      {id:'3p-weekly',window:'weekly',remaining_fraction:1,reset_time:'1970-01-01T00:00:00Z'}]}]}}});
  assert.deepEqual(items,[
    {label:'Gemini 模型（含 neon/carbon/hydrogen/编排器）·周额度',pool:'Gemini Models',remaining:0.8783*100,percent:88,resetAt:'2026-12-12T23:00:26Z'},
    {label:'Gemini 模型·5小时额度',pool:'Gemini Models',remaining:0.5446*100,percent:54,resetAt:'2026-12-06T04:00:26Z'},
    {label:'Claude/GPT 模型（含 opus/sonnet 5.5）·周额度',pool:'Claude and GPT models',remaining:100,percent:100,resetAt:'1970-01-01T00:00:00Z'}]);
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

test('orders zcode limits as 5-hour then weekly and skips TIME_LIMIT',()=>{
  const {items,level}=parseZcodeQuota({data:{level:'pro',limits:[
    {type:'TIME_LIMIT',percentage:7},{type:'CREDIT_LIMIT',percentage:44,nextResetTime:200},{type:'TOKENS_LIMIT',percentage:53,nextResetTime:100}]}});
  assert.equal(level,'pro');
  assert.deepEqual(items,[{label:'5小时额度',percent:47,resetAt:new Date(100).toISOString()},{label:'周额度',percent:56,resetAt:new Date(200).toISOString()}]);
});

test('decrypts zcode credential values and queries with the recovered token',async()=>{
  const key=randomBytes(32);
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);
  const ct=Buffer.concat([cipher.update('my-token','utf8'),cipher.final()]);
  const tag=cipher.getAuthTag();
  const value='enc:v2:os:'+createHash('sha256').update(key).digest('hex').slice(0,12)
    +':'+iv.toString('base64url')+'.'+tag.toString('base64url')+'.'+ct.toString('base64url');
  assert.equal(decryptZcodeValue(key,value),'my-token');
  const original=global.fetch;
  const auths=[];
  global.fetch=async(url,init)=>{auths.push(init.headers.Authorization);return {ok:true,status:200,json:async()=>({data:{level:'pro',limits:[{type:'CREDIT_LIMIT',percentage:20,nextResetTime:1000}]}})};};
  try{
    const quota=await fetchZcodeQuota(key,value);
    assert.deepEqual(auths,['Bearer my-token']);
    assert.deepEqual(quota.items,[{label:'额度',percent:80,resetAt:new Date(1000).toISOString()}]);
  } finally { global.fetch=original; }
});

test('zcode quota without credentials file reports login needed',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'zcode-empty-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await assert.rejects(zcodeQuota({credentialsFile:path.join(dir,'none.json')}),/网页登录/);
});

test('serves quota over http',async t=>{
  const {application}=await import('../server.mjs');
  const dir=await mkdtemp(path.join(tmpdir(),'quota-http-'));
  const app=await application({dbFile:path.join(dir,'desk.sqlite'),workspace:dir,
    listEggClis:()=>['agy','codex','grok','zcode'].map(id=>({id,available:id==='agy',executable:id==='agy'?process.execPath:null}))});
  const base=await app.listen();
  t.after(async()=>{await new Promise(r=>app.server.close(r));await rm(dir,{recursive:true,force:true})});
  const req=async(p,data)=>{const r=await fetch(base+p,{method:'POST',headers:{Origin:base,'content-type':'application/json'},body:JSON.stringify(data)});return [r.status,await r.json()]};
  const original=global.fetch;
  const remote=(url,init)=>String(url).includes('127.0.0.1')||String(url).includes('localhost') ? original(url,init)
    : {ok:true,status:200,json:async()=>({success:false,msg:'认证失败'})};
  global.fetch=remote;
  try{
    const [s1]=await req('/api/cli/quota',{cli:'zcode'});
    assert.equal(s1,409);
    const [s3,b3]=await req('/api/cli/quota',{cli:'agy'});
    assert.equal(s3,409);assert.match(b3.error,/agy/);
    assert.equal((await req('/api/cli/quota',{cli:'dsh'}))[0],400);
  } finally { global.fetch=original; }
});
