import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { application } from '../server.mjs';
import { runStudioWorkflow } from '../src/studio-runner.mjs';
import { openStore } from '../src/store.mjs';

test('暂停与恢复只影响指定 Bot，手动和定时入口遵守同一状态', async t => {
  const home = mkdtempSync(path.join(tmpdir(), 'studio-pause-'));
  const dbFile = path.join(home,'desk.sqlite');
  const rules = [], lines = [], runs = [];
  const native = {definitions: () => ({rules}), online:true,
    status: async () => ({online:native.online, configuration:{rules}, state:{lines, runs, cards:[]}}),
    call: async (route,payload) => {
      const [, ,target,id,action] = route.split('/');
      if (target === 'runs') { assert.equal(action,'cancel'); runs.find(r=>r.id===+id).state='cancelled'; return {}; }
      const line = lines.find(l=>l.name===decodeURIComponent(id));
      if (action === 'pause') line.paused = {...payload, until:payload.until ?? null};
      else { assert.equal(action,'resume'); delete line.paused; }
      return {};
    }};
  const app = await application({dbFile, workspace:home, port:0, autoloop:native});
  const base = await app.listen();
  t.after(() => new Promise(r=>app.server.close(r)));
  async function api(route,body,status=200) {
    const response=await fetch(base+'/api/'+route,body ? {method:'POST',headers:{'content-type':'application/json',origin:base},body:JSON.stringify(body)} : {});
    const data=await response.json(); assert.equal(response.status,status,JSON.stringify(data)); return data;
  }
  const agent=await api('studio/agents',{name:'隔离 Agent',provider:'codex',description:'无外部任务'},201);
  const flow=await api('studio/workflows',{name:'隔离工作流',agentIds:[agent.id]},201);
  const toggle=(kind,id,paused,status)=>api('studio/pause',{kind,id,paused},status);
  const action=(id,action,status)=>api('autoloop/action',{target:'rule',id,action,confirmed:true},status);
  for (const [name,botId,botKind] of [['hourly',agent.id,'agent'],['independent',agent.id,'agent'],['temporary',agent.id,'agent'],['other',flow.id,'workflow']]) {
    rules.push({name,botId,botKind,when:{cron:'0 * * * *'}});
    lines.push({name,...(name==='independent'&&{paused:{reason:'用户单独关闭'}}),...(name==='temporary'&&{paused:{reason:'临时维护',until:'2099-01-01T00:00:00Z'}})});
  }
  runs.push({id:50,rule:'hourly',state:'queued'},{id:51,rule:'other',state:'queued'});
  assert.equal((await toggle('agent',agent.id,true)).rules,3);
  await toggle('agent',agent.id,true);
  assert.ok(lines[0].paused); assert.equal(lines[1].paused.reason,'用户单独关闭');
  assert.equal(runs[0].state,'cancelled'); assert.equal(runs[1].state,'queued'); assert.ok(!lines[3].paused);
  const reopened=openStore(dbFile,{readOnly:true});
  try { assert.equal(reopened.studioAgent(agent.id).paused,true); } finally { reopened.close(); }
  const desk=(await api('desk')).studio; assert.ok(desk.canPauseBots); assert.ok(desk.agents.find(a=>a.id===agent.id).paused);
  for (const cmd of ['resume','run','replay']) await action('hourly',cmd,409);
  await api('studio/run',{agentId:agent.id,id:randomUUID()},409);
  await api('studio/conversation',{kind:'agent',botId:agent.id,id:randomUUID(),prompt:'不应启动'},409);
  await api('autoloop/rules',{botKind:'agent',botId:agent.id,rule:{name:'新增规则'}},409);
  await api('studio/conversation?kind=agent&id='+agent.id);
  const worker=spawnSync(process.execPath,['scripts/run-bot-workflow.mjs',dbFile,agent.id,'','agent'],{encoding:'utf8'});
  assert.equal(worker.status,0); assert.match(worker.stdout,/没事可做：任务已暂停/);
  await toggle('workflow',flow.id,true);
  await api('studio/workflow-run',{id:randomUUID(),botId:flow.id,revision:flow.updated_at},409);
  await toggle('agent',agent.id,false);
  assert.ok(!lines[0].paused); assert.equal(lines[1].paused.reason,'用户单独关闭');
  assert.equal(lines[2].paused.reason,'临时维护'); assert.ok(lines[3].paused);
  await toggle('workflow',flow.id,false);
  native.online=false; await toggle('agent',agent.id,true,503);
  assert.equal((await api('desk')).studio.agents.find(a=>a.id===agent.id).pausePending,true);
  native.online=true; await toggle('agent',agent.id,true);
  assert.ok(!(await api('desk')).studio.agents.find(a=>a.id===agent.id).pausePending);
});

test('流程中途暂停后不启动后面的投递节点', async () => {
  let paused=false; const calls=[];
  const nodes=['prepare','deliver'].map(id=>({id,agentId:id}));
  const result=await runStudioWorkflow({workflow:{graph:{nodes,edges:[{from:'prepare',to:'deliver'}]},agentNodes:nodes.map(n=>({id:n.id,name:n.id,cli:'codex'}))},
    directoryFor:()=>'',checkRunnable:()=>{if(paused)throw Error('任务已暂停');},execute:async({agent})=>{
      calls.push(agent.id); paused=true; return {text:'完成',fields:{output:'完成'}};
    }});
  assert.deepEqual(calls,['prepare']); assert.match(result.text,/任务已暂停/);
});
