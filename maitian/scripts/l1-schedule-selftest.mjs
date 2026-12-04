// A stale ACTIVE marker must never survive actual task deletion/pause/rebinding.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import {readCollectionSchedule} from '../src/l1-schedule.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-schedule-'));
const home=path.join(root,'home'),codexHome=path.join(root,'codex'),id='midnight-fixture';
const file=path.join(codexHome,'automations',id,'automation.toml');
fs.mkdirSync(path.join(home,'data'),{recursive:true});fs.mkdirSync(path.dirname(file),{recursive:true});
const config={status:'ACTIVE',automationId:id,automationName:'麦田零点采集昨日作品',targetThreadId:'fixture-thread',timezone:'Asia/Shanghai',time:'00:00'};
const actual={id,kind:'heartbeat',name:config.automationName,status:'ACTIVE',rrule:'FREQ=DAILY;BYHOUR=0;BYMINUTE=0;BYSECOND=0',target_thread_id:config.targetThreadId};
const saveConfig=(changes={})=>fs.writeFileSync(path.join(home,'data','l1-schedule.json'),JSON.stringify({...config,...changes}));
const save=(changes={})=>fs.writeFileSync(file,Object.entries({...actual,...changes}).map(([k,v])=>`${k} = ${JSON.stringify(v)}`).join('\n'));
const read=(opts={})=>readCollectionSchedule({home,codexHome,offsetMinutes:-480,...opts});
try{
  assert.equal(read().state,'unconfigured');
  fs.writeFileSync(path.join(home,'data/l1-schedule.json'),'null');assert.equal(read().state,'unconfirmed');
  saveConfig();assert.equal(read().state,'missing');assert.equal(read().enabled,false,'old ACTIVE marker is insufficient');
  save();assert.equal(read().enabled,true);
  fs.unlinkSync(file);assert.equal(read().enabled,false,'deletion is detected immediately without service restart');
  save({status:'PAUSED'});assert.equal(read().state,'paused');
  for(const rrule of ['FREQ=DAILY;BYHOUR=12;BYMINUTE=0;BYSECOND=0','FREQ=WEEKLY;BYHOUR=0;BYMINUTE=0;BYSECOND=0',actual.rrule+';COUNT=1',actual.rrule+';FREQ=DAILY']){
    save({rrule});assert.equal(read().enabled,false,rrule);
  }
  save({target_thread_id:'archived-or-other-thread'});assert.equal(read().state,'mismatch');
  save({name:'other task'});assert.equal(read().enabled,false);
  save({kind:'cron'});assert.equal(read().enabled,false);
  save();fs.appendFileSync(file,'\nstatus = "ACTIVE"');assert.equal(read().state,'unconfirmed');
  save();assert.equal(read({offsetMinutes:0}).enabled,false);
  saveConfig({automationId:'../outside'});assert.equal(read().enabled,false);
  saveConfig({targetThreadId:null});assert.equal(read().enabled,false,'legacy bindings require explicit confirmation');
  saveConfig();assert.equal(read({read:()=>{throw Object.assign(Error('denied'),{code:'EACCES'});}}).enabled,false);
  saveConfig({status:'PAUSED'});assert.equal(read().state,'disabled');
  saveConfig();save();
  // Root page's window.escape is legacy URL encoding, not an HTML escape helper.
  const context=vm.createContext({escape:()=>'%uBROKEN'});
  vm.runInContext(fs.readFileSync(new URL('../src/web/health.js',import.meta.url),'utf8'),context);
  context.health={mode:'l1',schedule:read()};
  assert.match(vm.runInContext('healthLights(health)',context),/零点定时已启用/);
  fs.unlinkSync(file);context.health.schedule=read();
  const missing=vm.runInContext('healthLights(health)',context);
  assert.match(missing,/任务已丢失/);assert.doesNotMatch(missing,/零点定时已启用/);
  context.health.schedule={enabled:false,reason:'<unsafe>"'};
  assert.doesNotMatch(vm.runInContext('healthLights(health)',context),/<unsafe>/);
  console.log('SCHEDULE PASS: stale marker, live deletion/pause, exact binding/timezone, malformed/unreadable definitions and truthful UI.');
}finally{fs.rmSync(root,{recursive:true,force:true});}
