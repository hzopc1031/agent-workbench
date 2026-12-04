import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {application} from '../server.mjs';
import {createAutoloop} from '../src/autoloop.mjs';

test('batch switches the complete studio and scheduled runner without changing the rule or graph edges',async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'cli-all-'));
  const loop=createAutoloop({home:dir,rulesFile:path.join(dir,'rules.json')});
  const app=await application({dbFile:path.join(dir,'desk.sqlite'),workspace:dir,autoloop:loop,
    listEggClis:()=>['codex','dsh','agy'].map(id=>({id,available:id!=='agy',executable:process.execPath}))});
  const base=await app.listen();
  t.after(async()=>{await new Promise(r=>app.server.close(r));await rm(dir,{recursive:true,force:true})});
  const req=async(p,data)=>{const r=await fetch(base+p,data&&{method:'POST',headers:{Origin:base,'content-type':'application/json'},body:JSON.stringify(data)});return [r.status,await r.json()]};
  const ok=async(p,data)=>{const [s,v]=await req(p,data);assert.ok(s<300,JSON.stringify(v));return v};
  const g=await ok('/api/studio/agents',{name:'Global',provider:'codex',cli:'codex',model:'old'});
  await ok('/api/studio/egg/settings',{cli:'codex',model:'old'});
  await ok('/api/studio/workflows',{name:'Flow',graph:{nodes:[{id:'step',scope:'local',localAgent:{name:'Local',cli:'codex',model:'old'}},{id:'next',agentId:g.id}],edges:[{from:'step',to:'next'}]}});
  await ok('/api/autoloop/rules',{botId:g.id,rule:{name:'Schedule',prompt:'test',when:{cron:'0 9 * * *'}}});
  const rules=async()=>JSON.parse(await readFile(path.join(dir,'rules.json'),'utf8'));
  const before=await rules(), flow=(await ok('/api/desk')).studio.workflows[0];
  assert.equal((await req('/api/cli/all',{cli:'agy'}))[0],409);
  assert.deepEqual(await ok('/api/cli/all',{cli:'dsh'}),{cli:'dsh',globals:1,locals:1});
  const {studio,egg}=await ok('/api/desk'), f=studio.workflows[0];
  assert.equal(studio.defaultCli,'dsh');assert.equal(egg.cli,'dsh');assert.ok(!egg.model);
  assert.ok(studio.agents.every(a=>a.cli==='dsh'&&!a.model));assert.ok(f.agentNodes.every(a=>a.cli==='dsh'&&!a.model));
  assert.notEqual(f.updated_at,flow.updated_at);assert.deepEqual(f.graph.edges,flow.graph.edges);
  const after=await rules();assert.deepEqual(after.rules,before.rules);assert.equal(after.agents[after.rules[0].to].use,'dsh');
  await ok('/api/studio/egg/settings',{cli:'dsh',model:'kept'});
  assert.deepEqual(await ok('/api/cli/all',{cli:'dsh'}),{cli:'dsh',globals:0,locals:0});
  assert.equal((await ok('/api/desk')).egg.model,'kept');
  const setup=await ok('/api/cli/all',{cli:'agy',allowMissing:true});
  assert.equal(setup.cli,'agy');
  const pending=await rules();
  assert.equal(pending.agents[pending.rules[0].to].use,'command');
  assert.deepEqual(pending.rules,before.rules);
});
