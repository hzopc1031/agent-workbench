// 账户类型：把平台账户归为一类，页面按类隔离显示。只存公开归属，不存凭据。
export const DEFAULT_GROUP='ai', GROUPS_KEY='maitian:account-groups';
export function accountGroups(db){
  let list;try{list=JSON.parse(db.prepare('SELECT value FROM meta WHERE key=?').get(GROUPS_KEY)?.value||'null');}catch{}
  return Array.isArray(list)&&list.length?list:[{id:DEFAULT_GROUP,name:'AI类'}];
}
export const saveAccountGroups=(db,list)=>db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)').run(GROUPS_KEY,JSON.stringify(list));
// accounts 形如 {x:['default'],xhs:['default']}；没写 accounts 的类型不隔离。
export const scopeOf=group=>group?.accounts?{x:group.accounts.x??[],platform:p=>(group.accounts[p]??[]).length>0}:null;
export const ownsPlatform=(scope,platform)=>!scope||scope.platform(platform);
export const ownsXAccount=(scope,id)=>!scope||scope.x.includes(id);
