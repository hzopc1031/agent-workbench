const initialized=new WeakSet();
const labels={queued:'排队中',paused:'已暂停',running:'执行中',sent:'已发送并核验',failed:'未发送',unknown:'结果未知，请核对',cancelled:'已取消'};
const progressLabels={checking_account:'正在核验账户',checking_target:'正在核验回复对象',writing:'正在填写',submitting:'正在提交',verifying:'正在核验评论及回复关系'};
const time=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'—';
const publicLink=(esc,url,text)=>/^https:\/\/x\.com\/[A-Za-z0-9_]+\/status\/\d+$/.test(url||'')?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`:'';

function filterColumns(esc,columns,selected=''){
 return '<option value="">全部栏目</option><option value="unassigned"'+(selected==='unassigned'?' selected':'')+'>未填写栏目</option>'
  +columns.map(c=>`<option value="${esc(c.id)}"${c.id===selected?' selected':''}>${esc(c.name)}</option>`).join('');
}
function commentDetails(esc,r,columns){
 const differentTarget=r.root.id!==r.target.id;
 return `<details class="comment-details"><summary>详情</summary>
   <div class="comment-detail-content">
     <p class="comment-links">${publicLink(esc,r.root.url,'原帖')}${differentTarget?' · '+publicLink(esc,r.target.url,'直接回复的评论'):''}${r.url?' · '+publicLink(esc,r.url,'查看发出的评论'):''}</p>
     ${r.error?`<p class="comment-error" role="alert">${esc(r.error)}</p>`:''}
     ${r.context?`<div class="comment-source"><p>回复对象原文快照</p><p>原帖 @${esc(r.context.root.handle)}</p><div class="copy">${esc(r.context.root.content)}</div>
       ${differentTarget?`<p>直接回复的评论 @${esc(r.context.target.handle)}</p><div class="copy">${esc(r.context.target.content)}</div>`:''}</div>`:''}
     <p class="note">AI · ${esc(r.actor?.name||r.actor?.runtime||'未记录')} / ${esc(r.actor?.sessionId||'')} · 任务 ${esc(r.requestId)}</p>
     <p class="note">记录 ${esc(r.id)} · 执行器 ${esc(r.executor?.name||'尚未执行')} · 提交 ${esc(time(r.submissionIntentAt))} · 核验 ${esc(time(r.verifiedAt))}</p>
     <p class="comment-links">${r.submissionIntentAt?`<a href="/api/comments/shot?id=${encodeURIComponent(r.id)}&name=before" target="_blank" rel="noopener">提交前原图</a>`:''}
       ${r.state==='sent'?`<a href="/api/comments/shot?id=${encodeURIComponent(r.id)}&name=after" target="_blank" rel="noopener">核验原图</a>`:''}</p>
     ${columns.length?`<form class="comment-column-form" data-comment-edit-column="${esc(r.id)}">
       <label>栏目 <select name="column" required><option value="" disabled ${r.columnId?'':'selected'}>请选择</option>
         ${columns.map(c=>`<option value="${esc(c.name)}"${c.id===r.columnId?' selected':''}>${esc(c.name)}</option>`).join('')}</select></label>
       <button type="submit" class="btn">保存栏目</button>
     </form>`:''}
   </div></details>`;
}
function commentRow(esc,r,columns){
 return `<article class="comment-record" data-comment-record="${esc(r.id)}" data-column-id="${esc(r.columnId||'')}">
   <div class="comment-record-head"><strong>@${esc(r.account)}</strong><time>${esc(time(r.createdAt))}</time>
     <span class="comment-column-label">${esc(r.column||'未填写栏目')}</span>
     <span class="status-tag" data-state="${esc(r.state)}">${esc(labels[r.state]||r.state)}</span></div>
   <p class="comment-content">${esc(r.content)}</p>
   ${r.progress&&r.state==='running'?`<p class="note" role="status">${esc(progressLabels[r.progress]||r.progress)}</p>`:''}
   <div class="comment-row-tools">${commentDetails(esc,r,columns)}
     ${['queued','paused'].includes(r.state)?`<button type="button" class="btn" data-comment-cancel="${esc(r.id)}">取消待发送任务</button>`:''}</div>
 </article>`;
}
export function commentRows(esc,data){
 return `<p class="note comment-count">共 ${data.total} 条${data.total?' · 当前显示 '+(data.offset+1)+'–'+Math.min(data.total,data.offset+data.limit):''}</p>
   <div class="panel comment-records">${data.records.map(r=>commentRow(esc,r,data.columns||[])).join('')||'<p class="note comment-empty">暂无符合条件的评论。</p>'}</div>
   <div class="work-pagination"><button class="btn" data-comment-page="${Math.max(0,data.offset-data.limit)}" ${data.offset===0?'disabled':''}>上一页</button>
   <button class="btn" data-comment-page="${data.offset+data.limit}" ${data.offset+data.limit>=data.total?'disabled':''}>下一页</button></div>`;
}
export function commentPage(esc,data){
 return `<main class="comment-page"><header class="publish-heading"><div><h1 class="h1">X 评论</h1></div>
   <a class="btn" href="#/agents/egg">打开 Egg Bot</a></header>
   <section class="panel comment-filters" aria-label="筛选评论">
     <label>状态 <select data-comment-state><option value="">全部状态</option>${Object.entries(labels).map(([state,label])=>`<option value="${state}">${label}</option>`).join('')}</select></label>
     <label>栏目 <select data-comment-column>${filterColumns(esc,data.columns||[])}</select></label>
     <p class="note" data-comment-message role="status"></p>
   </section>
   <div data-comment-list>${commentRows(esc,data)}</div></main>`;
}
export function initCommentPage({esc,api,toast,accountId}){
 const root=document.querySelector('.comment-page');
 if(!root||initialized.has(root))return;
 initialized.add(root);
 let offset=0,loading=false,revision=0;
 const stateSelect=root.querySelector('[data-comment-state]');
 const columnSelect=root.querySelector('[data-comment-column]');
 const message=root.querySelector('[data-comment-message]');
 const refresh=async()=>{
  if(loading||!root.isConnected)return;
  loading=true;
  const requested=revision;
  const params=new URLSearchParams({accountId,state:stateSelect.value,columnId:columnSelect.value,offset});
  try{
   const data=await api('/api/comments?'+params);
   if(!root.isConnected||requested!==revision)return;
   if(offset>0&&offset>=data.total){
    offset=Math.max(0,Math.ceil(data.total/data.limit)-1)*data.limit;
    revision++;
    return;
   }
   root.querySelector('[data-comment-list]').innerHTML=commentRows(esc,data);
   columnSelect.innerHTML=filterColumns(esc,data.columns||[],columnSelect.value);
   message.textContent='';
  }catch(error){
   if(root.isConnected&&requested===revision)message.textContent=error.message;
  }finally{
   loading=false;
   if(requested!==revision)void refresh();
  }
 };
 const requestRefresh=()=>{revision++;void refresh();};
 async function write(payload){
  const r=await fetch('/api/comments',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
  const data=await r.json();
  if(!r.ok)throw Error(data.error);
 }
 root.addEventListener('change',event=>{
  if(event.target!==stateSelect&&event.target!==columnSelect)return;
  offset=0;
  requestRefresh();
 });
 root.addEventListener('submit',async event=>{
  const form=event.target.closest('[data-comment-edit-column]');
  if(!form)return;
  event.preventDefault();
  const button=form.querySelector('button');
  if(button.disabled)return;
  button.disabled=true;
  try{
   await write({type:'set-column',id:form.dataset.commentEditColumn,column:form.elements.column.value});
   toast('栏目已保存');
   requestRefresh();
  }catch(error){toast(error.message);}finally{button.disabled=false;}
 });
 root.addEventListener('click',async event=>{
  const page=event.target.closest('[data-comment-page]');
  if(page&&!page.disabled){offset=Number(page.dataset.commentPage);requestRefresh();return;}
  const cancel=event.target.closest('[data-comment-cancel]');
  if(!cancel||cancel.disabled)return;
  cancel.disabled=true;
  try{await write({type:'cancel',id:cancel.dataset.commentCancel});requestRefresh();}
  catch(error){toast(error.message);}finally{cancel.disabled=false;}
 });
 const timer=setInterval(()=>{
  if(!root.isConnected){clearInterval(timer);return;}
  if(!document.hidden&&!root.querySelector('details[open]')&&!root.contains(document.activeElement))void refresh();
 },4000);
}
