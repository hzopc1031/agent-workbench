// Mirror X's already-decoded form errors. Never inspect auth bodies or inputs.

export function cleanLoginNotice(value){
 if(typeof value!=='string'||value.length>4000)return null;
 const text=value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'')
  .replace(/https?:\/\/[^\s<>"']+/gi,'[链接]')
  .replace(/\b(?:authorization|cookie|set-cookie|password|token|secret)\s*[:=]\s*[^\s,;]+/gi,'[凭据已隐藏]')
  .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,'[邮箱]')
  .replace(/[A-Za-z0-9_=-]{32,}/g,'[标识已隐藏]').replace(/\d{6,}/g,'[号码]').trim().slice(0,500);
 return text||null;
}
export function loginNoticeKey(id){
 if(id!=='default'&&!/^x-[a-f0-9]{24}$/.test(id))throw Error('Invalid X account');
 return `l1:login-notice:x:${id}`;
}
export function saveXLoginNotice(db,id,notice){
 const message=cleanLoginNotice(notice?.message);
 if(!message||!Number.isFinite(Date.parse(notice.observedAt))||!Number.isFinite(Date.parse(notice.attemptStartedAt)))return false;
 const value={platform:'x',message,observedAt:notice.observedAt,attemptStartedAt:notice.attemptStartedAt,basis:notice.basis==='diagnostic_verified'?'diagnostic_verified':'platform_feedback'};
 db.prepare('INSERT OR REPLACE INTO meta (key,value) VALUES (?,?)').run(loginNoticeKey(id),JSON.stringify(value));return true;
}
