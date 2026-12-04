// Only public x-publish registrations. No browser data or credentials are read.
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';
export const xSkillRoot=()=>path.join(process.env.MAITIAN_LOCAL_SKILLS||path.join(os.homedir(),'.dsh','skills'),'x-publish');
export const sameXProfile=(a,b)=>typeof a==='string'&&typeof b==='string'&&path.resolve(a).toLowerCase()===path.resolve(b).toLowerCase();
export function registeredXRoutes(){
 const file=path.join(xSkillRoot(),'accounts.json');if(!fs.existsSync(file))return [];
 const data=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
 if(!data.accounts||typeof data.accounts!=='object'||Array.isArray(data.accounts))throw Error('本地X公开账号注册表无效');
 const ports=new Set(),profiles=new Set(),handles=new Set();
 return Object.entries(data.accounts).map(([key,r])=>{
  if(!/^[a-z0-9_-]{1,60}$/i.test(key)||!r||! /^[a-z0-9_-]+$/i.test(r.dataDir||'')||!Number.isInteger(r.port)||r.port<1024||r.port>65535)throw Error('本地X公开路由无效');
  if(key==='peanut'&&(r.port!==9336||r.dataDir!=='x')||key==='suki'&&(r.port!==9337||r.dataDir!=='x-suki'))throw Error('本地X受保护路由不符');
  const profile=path.resolve(process.env.PUBLISH_SKILL_DATA||'D:/AIInfra/agent-publish',r.dataDir,'chrome-profile');
  const handle=r.expectedHandle?.replace(/^@/,'')||null;
  if(handle&&!/^[A-Za-z0-9_]{1,15}$/.test(handle))throw Error('本地X预期身份无效');
  if(ports.has(r.port)||profiles.has(profile.toLowerCase())||handle&&handles.has(handle.toLowerCase()))throw Error('本地X路由或身份重复');
  ports.add(r.port);profiles.add(profile.toLowerCase());if(handle)handles.add(handle.toLowerCase());
  const proxy=r.proxy||'http://127.0.0.1:12334',u=new URL(proxy);
  if(!['http:','https:','socks5:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||!['','/'].includes(u.pathname))throw Error('本地X代理配置无效');
  return {key,label:typeof r.label==='string'?r.label.slice(0,100):key,handle,profile,port:r.port,proxy};
 });
}
export function sharedXRoute(key){const route=registeredXRoutes().find(r=>r.key===key);if(!route?.handle)throw Error('该本地X入口尚未登记可核验的预期身份');return route;}
export function matchesSharedXRoute(profile,port,handle){
 return registeredXRoutes().find(r=>r.port===port&&sameXProfile(r.profile,profile)&&(!handle||r.handle?.toLowerCase()===handle.toLowerCase()));
}
