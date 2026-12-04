import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createCollectionScheduler} from '../src/l1-schedule-runner.mjs';
import {readCollectionSchedule} from '../src/l1-schedule.mjs';
import {runMidnight} from './l1-midnight.mjs';

const db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)');
let at=new Date('2026-11-28T15:59:59Z'), enabled=false, calls=[];
const readSchedule=()=>readCollectionSchedule({
  home:'fixture',
  read:file=>{
    assert.match(file,/l1-schedule\.json$/,'no Codex definition is read by the workbench scheduler');
    return JSON.stringify({version:3,provider:'workbench',status:enabled?'ACTIVE':'PAUSED',time:'00:00',timezone:'Asia/Shanghai'});
  },
  offsetMinutes:0,
});
const options={db,readSchedule,now:()=>at,run:(now,onProgress)=>runMidnight({now,onProgress,services:{
  getStatus:()=>({platforms:{x:{selected:true,identity:{confirmedAt:'checked',account:'@fixture',profile:'fixture'}},xhs:{selected:true},wechat:{selected:false}}}),
  startCollection:action=>{
    calls.push(action);
    return {...action,startedAt:at.toISOString(),endedAt:at.toISOString(),done:true,ok:true,collection:{complete:true}};
  },
}})};
const scheduler=createCollectionScheduler(options);
try{
  await scheduler.tick();
  assert.equal(scheduler.status().lastRun,null);
  enabled=true;
  at=new Date('2026-11-28T16:00:00Z');
  await Promise.all([scheduler.tick(),scheduler.tick()]);
  let run=scheduler.status().lastRun;
  assert.equal(run.date,'2026-11-28');
  assert.equal(run.scheduledAt,'2026-11-28T16:00:00.000Z');
  assert.equal(run.state,'partial');
  assert.equal(run.platforms.x.ok,true);
  assert.equal(run.platforms.xhs.skipped,true);
  assert.equal(calls.length,1);
  const afterRestart=createCollectionScheduler(options);
  afterRestart.recover();
  await afterRestart.tick();
  assert.equal(calls.length,1,'service restart must not duplicate a date');
  at=new Date('2026-11-29T17:30:00Z');
  await afterRestart.tick();
  run=afterRestart.status().lastRun;
  assert.equal(run.date,'2026-11-29');
  assert.equal(run.scheduledAt,'2026-11-29T16:00:00.000Z');
  assert.equal(run.startedAt,'2026-11-29T17:30:00.000Z','late run retains actual time');
  assert.equal(calls.length,2);
  db.prepare('UPDATE meta SET value=? WHERE key=?').run(JSON.stringify({...run,state:'running'}),'l1:midnight:run:2026-11-29');
  afterRestart.recover();
  await afterRestart.tick();
  assert.equal(afterRestart.status().lastRun.state,'interrupted');
  assert.equal(calls.length,2,'stale running claim stays closed');
  console.log('SCHEDULE RUNNER PASS: wall clock, pause, Beijing rollover, late startup, concurrent claim, per-account results, restart and interrupted batch');
}finally{db.close();}
