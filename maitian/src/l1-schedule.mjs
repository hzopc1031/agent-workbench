// Current settings belong to the workbench. Legacy definitions are read only during migration.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fields=['id','kind','name','status','rrule','target_thread_id'];
function definition(text){
  const out={};
  for(const key of fields){
    const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/).filter(line=>new RegExp(`^${key}\\s*=`).test(line));
    if(lines.length!==1)throw Error('invalid definition');
    out[key]=JSON.parse(lines[0].replace(/^[^=]+=\s*/,''));
    if(typeof out[key]!=='string')throw Error('invalid field');
  }
  return out;
}
function dailyMidnight(value){
  const rules={};
  for(const entry of value.replace(/^RRULE:/,'').split(';')){
    const [key,val,...extra]=entry.split('=');
    if(extra.length||!key||!val||key in rules)return false;
    rules[key]=val;
  }
  return Object.keys(rules).every(key=>['FREQ','INTERVAL','BYHOUR','BYMINUTE','BYSECOND'].includes(key))&&
    rules.FREQ==='DAILY'&&(!rules.INTERVAL||rules.INTERVAL==='1')&&rules.BYHOUR==='0'&&rules.BYMINUTE==='0'&&rules.BYSECOND==='0';
}

export function readCollectionSchedule({home,codexHome=process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),read=fs.readFileSync,offsetMinutes=new Date().getTimezoneOffset()}={}){
  const base={enabled:false,time:'00:00',timezone:'Asia/Shanghai'};
  const off=(state,reason)=>({...base,state,reason});
  let config;
  try{config=JSON.parse(read(path.join(home,'data','l1-schedule.json'),'utf8').replace(/^\uFEFF/,''));}
  catch(error){return off(error.code==='ENOENT'?'unconfigured':'unconfirmed',error.code==='ENOENT'?'尚未配置零点采集':'无法核实零点定时配置');}
  if(!config||typeof config!=='object'||Array.isArray(config))return off('unconfirmed','零点定时配置无效');
  if(config.version===3){
    if(config.provider!=='workbench'||config.timezone!==base.timezone||config.time!==base.time)return off('mismatch','麦田后台定时配置不符');
    if(config.status==='PAUSED')return {...off('paused','零点采集已暂停'),provider:'workbench'};
    if(config.status!=='ACTIVE')return off('unconfirmed','零点定时任务状态未知');
    return {...base,enabled:true,state:'active',provider:'workbench',reason:'麦田后台每日北京时间00:00采集昨日作品'};
  }
  if(config.status!=='ACTIVE')return off('disabled','零点采集未启用');
  if(!/^[A-Za-z0-9_-]{1,100}$/.test(config.automationId||''))return off('unconfirmed','零点定时绑定无效');
  let actual;
  try{actual=definition(read(path.join(codexHome,'automations',config.automationId,'automation.toml'),'utf8'));}
  catch(error){return off(error.code==='ENOENT'?'missing':'unconfirmed',error.code==='ENOENT'?'零点定时任务已丢失':'无法核实真实定时任务');}
  if(actual.id!==config.automationId||actual.kind!=='heartbeat'||!config.targetThreadId||actual.target_thread_id!==config.targetThreadId||!config.automationName||actual.name!==config.automationName)return off('mismatch','零点定时任务绑定不符');
  if(actual.status==='PAUSED')return off('paused','零点定时任务已暂停');
  if(actual.status!=='ACTIVE')return off('unconfirmed','零点定时任务状态未知');
  if(config.timezone!=='Asia/Shanghai'||config.time!=='00:00'||!dailyMidnight(actual.rrule)||offsetMinutes!==-480)return off('mismatch','零点定时时间或时区不符');
  return {...base,enabled:true,state:'active',automationId:actual.id,reason:'每日北京时间00:00；任务已注册，执行结果以采集回执为准'};
}
