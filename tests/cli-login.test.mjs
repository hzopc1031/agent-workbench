import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {zcodeLoginSession} from '../src/zcode-login.mjs';
import {launchInteractiveLogin} from '../src/cli-login.mjs';

async function fixture(t,body){
  const dir=await mkdtemp(path.join(tmpdir(),'login-fixture-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const program=path.join(dir,'login.cjs');await writeFile(program,body);return program;
}
async function wait(s,phase) {
  for(let i=0;i<200;i++){if(s.status().phase===phase)return s.status();await delay(15)}
  assert.fail('expected '+phase+', got '+s.status().phase);
}
test('ZCode displays a validated URL and returns only the confirmed outcome',async t=>{
  const p=await fixture(t,`if(process.argv.slice(2).join(' ')!=='login bigmodel --no-browser --json')process.exit(2);
    process.stderr.write('Open this URL to sign in:\\nhttps://big');
    setTimeout(()=>process.stderr.write('model.cn/authorize\\n'),30);
    setTimeout(()=>console.log(JSON.stringify({status:'ready',user:{email:'private'}})),280)`);
  const s=zcodeLoginSession();t.after(()=>s.cancel());
  assert.equal(s.start(p,'bigmodel').phase,'starting');
  const pending=await wait(s,'waiting');assert.equal(pending.url,'https://bigmodel.cn/authorize');
  assert.deepEqual(s.start(p,'zai'),pending);
  assert.deepEqual(await wait(s,'confirmed'),{phase:'confirmed',region:'bigmodel'});
});
test('rejects untrusted login links and supports cancellation',async t=>{
  const fake=url=>fixture(t,`console.error('Open this URL to sign in:\\n'+${JSON.stringify(url)});setTimeout(()=>{},5000)`);
  const s=zcodeLoginSession();t.after(()=>s.cancel());s.start(await fake('https://bigmodel.cn.invalid/auth'),'bigmodel');
  assert.deepEqual(await wait(s,'failed'),{phase:'failed',region:'bigmodel'});
  const b=zcodeLoginSession();t.after(()=>b.cancel());b.start(await fake('https://chat.z.ai/auth'),'zai');
  await wait(b,'waiting');b.cancel();await delay(75);assert.equal(b.status().phase,'cancelled');
});
test('interactive login dispatches only fixed provider commands',{skip:process.platform!=='win32'},async()=>{
  for(const cli of ['codex','agy','claude','codebuddy']){
    let call;const r=await launchInteractiveLogin(cli,process.execPath,async(...v)=>{call=v});
    assert.equal(r.phase,'opened');assert.equal(call[2].env.WB_AUTH_PROGRAM,process.execPath);
    assert.ok(!call[1].at(-1).includes(process.execPath));
  }
  await assert.rejects(launchInteractiveLogin('unknown',process.execPath),/缺少/);
});
