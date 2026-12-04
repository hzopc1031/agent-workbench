import {beijingDay} from './l1-config.mjs';
import {previousBeijingDay} from './l1-collection-window.mjs';

const prefix='l1:midnight:run:';

export function createCollectionScheduler({db,readSchedule,run,now=()=>new Date(),errorMessage=error=>error.message}){
  const claim=db.prepare('INSERT OR IGNORE INTO meta (key,value) VALUES (?,?)');
  const save=db.prepare('UPDATE meta SET value=? WHERE key=?');
  const latest=db.prepare('SELECT value FROM meta WHERE key GLOB ? ORDER BY key DESC LIMIT 1');
  const running=db.prepare("SELECT key,value FROM meta WHERE key GLOB ? AND json_extract(value,'$.state')='running'");
  let runningNow=false;

  function status(){
    const schedule=readSchedule();
    const row=latest.get(prefix+'*');
    return {...schedule,lastRun:row?JSON.parse(row.value):null,running:runningNow};
  }

  // Called only after the single workbench listener is acquired.
  function recover(){
    for(const {key,value} of running.all(prefix+'*')){
      const record=JSON.parse(value);
      save.run(JSON.stringify({...record,state:'interrupted',endedAt:now().toISOString(),error:'上次零点采集随麦田停止而中断'}),key);
    }
  }

  async function tick(){
    const schedule=readSchedule();
    if(!schedule.enabled||schedule.provider!=='workbench'||runningNow)return;
    const started=now();
    const scheduledAt=new Date(beijingDay(started)+'T00:00:00+08:00').toISOString();
    const date=previousBeijingDay(started);
    const key=prefix+date;
    let record={source:'workbench',date,scheduledAt,startedAt:started.toISOString(),state:'running',platforms:{}};
    if(!claim.run(key,JSON.stringify(record)).changes)return;
    runningNow=true;
    const persist=()=>save.run(JSON.stringify(record),key);
    try{
      const result=await run(started,progress=>{
        record={...record,platforms:progress.platforms};
        persist();
      });
      const platforms=Object.values(result.platforms);
      const state=result.skipped?'skipped':platforms.every(p=>p.ok)?'succeeded':platforms.some(p=>p.ok)?'partial':'failed';
      record={...record,...result,startedAt:started.toISOString(),state};
    }catch(error){
      record={...record,state:'failed',error:errorMessage(error),endedAt:now().toISOString()};
    }finally{
      runningNow=false;
      persist();
    }
  }
  return {status,recover,tick};
}
