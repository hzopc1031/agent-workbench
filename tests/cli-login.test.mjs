import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {zcodeLoginSession} from '../src/zcode-login.mjs';
import {launchInteractiveLogin} from '../src/cli-login.mjs';
import {zcodeBundleArgs} from '../src/zcode-cli.mjs';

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

test('desktop login receives the shipped catalog when launched outside the desktop',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'login-catalog-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:3}));
  const bundle=path.join(dir,'resources','glm','zcode.cjs');
  const config=path.join(dir,'resources','config','provider','zcode-builtin.json');
  await mkdir(path.dirname(bundle),{recursive:true}); await mkdir(path.dirname(config),{recursive:true});
  await writeFile(config,'{"packaged":true}');
  await writeFile(bundle,`const fs=require('node:fs');
    if(!process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE || !fs.existsSync(process.env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE)
      || JSON.parse(fs.readFileSync(process.env.ZCODE_BUILTIN_PROVIDER_BUNDLED_CONFIG_FILE)).packaged!==true)process.exit(3);
    console.log(JSON.stringify({status:'ready'}))`);
  const s=zcodeLoginSession();t.after(()=>s.cancel());s.start(bundle,'bigmodel');await wait(s,'confirmed');
  assert.deepEqual(zcodeBundleArgs(bundle),[bundle]);
  if(process.platform==='win32'){
    const arch='win32-'+process.arch+'-msvc';
    const native=path.join(dir,'resources','app.asar.unpacked','node_modules','@napi-rs','keyring-'+arch,'keyring.'+arch+'.node');
    await mkdir(path.dirname(native),{recursive:true});await writeFile(native,'fixture (never loaded)');
    const args=zcodeBundleArgs(bundle);assert.equal(args[0],'--require');assert.equal(path.basename(args[1]),'zcode-desktop-keyring.cjs');assert.equal(args[2],bundle);
  }
});
test('credential store failures return a specific reason without exposing raw stderr',async t=>{
  const p=await fixture(t,"process.stderr.write('Error: System credential storage is unavailable. private diagnostic');process.exitCode=1");
  const s=zcodeLoginSession();t.after(()=>s.cancel());s.start(p,'bigmodel');
  assert.deepEqual(await wait(s,'failed'),{phase:'failed',region:'bigmodel',reason:'credentialStore'});
});
