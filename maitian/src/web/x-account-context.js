// Shared by the independent homepage and the inner pages. No platform operations.
// 账户类型决定整站看到哪些账户；X 账户只在同一类型有多个 X 账户时再选。
let selectedGroup='ai',selectedXAccount='default';try{selectedGroup=localStorage.getItem('maitian:account-group')||'ai';selectedXAccount=localStorage.getItem('maitian:x-account')||'default';}catch{}
async function api(p) {
  if(/^\/api\/(?:overview|prep\/status|episode)(?:\?|$)/.test(p))p+=(p.includes('?')?'&':'?')+'xAccount='+encodeURIComponent(selectedXAccount)+'&group='+encodeURIComponent(selectedGroup);
  const r = await fetch(p); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
  const data=await r.json();
  // 类型换了以后，原记住的 X 账户可能不在这一类里，以服务端选中的为准。
  if(p.startsWith('/api/overview')&&data.xAccountId)selectXAccount(data.xAccountId);
  return data;
}
function selectXAccount(id) {
  selectedXAccount=id;
  try{localStorage.setItem('maitian:x-account',id);}catch{}
}
function selectGroup(id) {
  selectedGroup=id;selectXAccount('default');
  try{localStorage.setItem('maitian:account-group',id);}catch{}
  location.reload();
}
addEventListener('storage',event=>{if(event.key==='maitian:x-account')selectedXAccount=event.newValue||'default';if(event.key==='maitian:account-group')location.reload();});
document.addEventListener('change',event=>{
  if(event.target.matches('[data-group-select]'))return selectGroup(event.target.value);
  if(!event.target.matches('[data-x-account-select]'))return;selectXAccount(event.target.value);location.reload();
});
function xAccountPicker(O){return `${(O.accountGroups||[]).length>1?`<label class="x-account-picker">账户类型 <select data-group-select aria-label="查看账户类型">${O.accountGroups.map(g=>`<option value="${esc(g.id)}" ${g.id===O.accountGroupId?'selected':''}>${esc(g.name)}</option>`).join('')}</select></label>`:''}${(O.xAccounts||[]).length>1?`<label class="x-account-picker">X账户 <select data-x-account-select aria-label="查看X账户">${O.xAccounts.map(a=>`<option value="${esc(a.id)}" ${a.id===O.xAccountId?'selected':''}>${esc(a.handle?'@'+a.handle:a.label+'（未登录）')}</option>`).join('')}</select></label>`:''}`;}
