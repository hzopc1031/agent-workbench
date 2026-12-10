// First-party rendered acceptance. Chrome CLI only: no remote debugging port/pipe,
// extensions, existing browser/profile, platform URL or real account credentials.
// Isolated real HTTP handler/SQLite. Authentication fixture stays in memory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {once,EventEmitter} from 'node:events';
import {registerHooks} from 'node:module';
import {spawn} from 'node:child_process';
const supportedTests = ['unauth','invalid','home','midnight-schedule','traffic','system','prepare','prepare-flow','enabled-system','x-accounts','x-publish-accounts','x-login-notice','x-native-login','x-shared-accounts','x-publication-proof','comments'];
const tests = process.argv.length > 2 ? process.argv.slice(2) : supportedTests;
if (tests.some(test => !supportedTests.includes(test))) throw new Error('Unknown browser acceptance scenario');
const output=path.resolve(process.env.MAITIAN_QA_OUT || '_local-headless-accept');
const width=Number(process.env.MAITIAN_QA_WIDTH || 1440);
// 本机 Chrome CLI 会把更窄的窗口钳到 504px，截图却裁成请求尺寸，不能冒充手机验收。
if(!Number.isInteger(width) || width<540 || width>3840)throw new Error('QA width must be an integer between 540 and 3840; narrower mobile viewports need device emulation');
fs.mkdirSync(output,{recursive:true});
// Every scenario gets its own process/database/config. Earlier all-in-one runs let
// account, authentication and publication fixtures contaminate subsequent cases.
if(tests.length>1){
 const all={at:new Date().toISOString(),mode:'independent real-browser scenarios; isolated data, no platform submission',results:[]};
 for(const test of tests){
  const childOut=path.join(output,test);let log='';
  const child=spawn(process.execPath,[path.resolve('scripts/web-headless-accept.mjs'),test],{cwd:process.cwd(),env:{...process.env,MAITIAN_QA_OUT:childOut},windowsHide:true,stdio:['ignore','pipe','pipe']});
  child.stdout.on('data',b=>{log+=b;});child.stderr.on('data',b=>{log+=b;});
  const [code]=await once(child,'close');let evidence;
  try{evidence=JSON.parse(fs.readFileSync(path.join(childOut,'results.json'),'utf8'));}catch{evidence={results:[{test,ok:false,detail:'scenario produced no report',code}]};}
  fs.writeFileSync(path.join(output,test+'.log'),log);all.results.push(...evidence.results);console.log(JSON.stringify({test,ok:code===0&&evidence.results.every(r=>r.ok),code}));
  fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(all,null,2));
 }
 process.exit(all.results.some(r=>!r.ok)?1:0);
}
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'maitian-render-'));
const fixtureImage=path.join(folder,'draft-fixture.png');
fs.writeFileSync(fixtureImage,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6WQAAAABJRU5ErkJggg==','base64'));
process.env.MAITIAN_HOME=folder; process.env.MAITIAN_DB=path.join(folder,'hub.db');
process.env.MAITIAN_CONFIG=path.join(folder,'config.json');
const schedulerFixture=path.join(folder,'codex/automations/midnight-fixture/automation.toml');
if(tests.includes('midnight-schedule'))process.env.CODEX_HOME=path.join(folder,'codex');
fs.writeFileSync(process.env.MAITIAN_CONFIG,'{}');
const {config}=await import('../src/feishu.mjs');
config.web={key:'isolated-render-fixture'}; // Public test fixture, never read the user's configuration.
config.xHandle='PeanutPair';config.publishPrep={browserExecution:false};config.l1={x:{browserExecution:false},xhs:{account:'TwoPeanuts',browserExecution:false},wechat:{browserExecution:false}};
const {db,saveObservation}=await import('../src/l1-store.mjs');
db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)').run('l1:platform-selection',JSON.stringify(['x','xhs','wechat']));
saveObservation({platform:'x',account:'PeanutPair',captured_at:new Date().toISOString(),source:'isolated-test',followers:42,example:true,
  posts:[{id:'123',text:'隔离浏览器验收样本（假数据）',url:'https://x.com/PeanutPair/status/123',created_at:new Date().toISOString(),views:100}]});
if(tests.includes('traffic')){
 const now=new Date();
 const day=now.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'});
 const midnight=Date.parse(day+'T00:00:00+08:00');
 const post=(id,at,views,likes)=>({id,text:'日期边界样本 '+id,url:'https://x.com/PeanutPair/status/'+id,created_at:new Date(at).toISOString(),views,likes});
 saveObservation({platform:'x',account:'PeanutPair',captured_at:now.toISOString(),source:'isolated-test',followers:42,example:true,
  posts:[post('124',midnight-1000,1000,30),post('125',midnight+1000,80,15)]});
}
const oldObservation=new Date(Date.now()-2*864e5).toISOString();
saveObservation({platform:'xhs',account:'TwoPeanuts',captured_at:oldObservation,source:'isolated-test',example:true,
  posts:[{id:'stale-fixture',text:'旧观测（假数据）',created_at:oldObservation,views:12}]});
let nativeFixture={open:true,launches:0,confirms:0,cancels:0},sharedAttempts=0,sharedSlot;
if(tests.includes('x-shared-accounts')){
 process.env.MAITIAN_LOCAL_SKILLS=path.join(folder,'skills');process.env.PUBLISH_SKILL_DATA=path.join(folder,'shared');
 const file=path.join(folder,'skills/x-publish/accounts.json');fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,JSON.stringify({accounts:{everyday:{label:'日常账户（隔离样本）',dataDir:'everyday',port:9337,expectedHandle:'LifeFixture'}}}));
}
if(tests.includes('x-native-login')||tests.includes('x-shared-accounts')){
 globalThis.__maitianQaSpawn=(_binary,args)=>{
  if(args.includes('--route-key')){
   if(args[0]!==path.resolve('scripts/x-connect-run.mjs')||args.at(-1)!==sharedSlot||args[2]!=='everyday')throw Error('Unexpected shared fixture route');
   const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.connected=true;
   setImmediate(async()=>{
    child.emit('message',{type:'l1:progress',stage:'checking_login'});sharedAttempts++;
    if(sharedAttempts===1){child.emit('message',{type:'l1:progress',stage:'login_expired'});child.stderr.emit('data','共享Chrome当前账号不符，未接入');child.emit('close',1);return;}
    const {connectXAccount}=await import('../src/x-accounts.mjs');connectXAccount(db,config,sharedSlot,'everyday','LifeFixture');
    child.emit('message',{type:'l1:progress',stage:'identity_confirmed'});child.emit('close',0);
   });return child;
  }
  if(!args.includes('--manual-login')||!args.includes('--login-x'))throw Error('Unexpected fixture execution');
  const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.connected=true;
  nativeFixture.open=true;nativeFixture.launches++;
  const progress=stage=>child.emit('message',{type:'l1:progress',stage});
  child.send=(message,callback)=>{callback?.();queueMicrotask(()=>{
   if(message.type==='l1:show-window')progress('window_shown');
   else if(message.type==='l1:confirm-login'){
    nativeFixture.confirms++;
    if(nativeFixture.open)progress('native_close_required');
    else {progress('checking_login');progress('identity_confirmed');child.connected=false;child.emit('close',0);}
   }else if(message.type==='l1:cancel-login'){nativeFixture.cancels++;child.stderr.emit('data','已取消登录确认；原生窗口由本人保留或关闭');child.connected=false;child.emit('close',1);}
  });};
  setImmediate(()=>progress('native_login'));return child;
 };
 registerHooks({load(url,context,next){const result=next(url,context);return url.endsWith('/src/l1-web.mjs')?{...result,source:String(result.source).replace('spawnChild = spawn','spawnChild = globalThis.__maitianQaSpawn || spawn')}:result;}});
}
const {handle}=await import('../src/web.mjs');
let current, report, accountWrites=0, publishWrites=0, fixturePost, fixtureTarget, commentWrites=0, violations=[];const authTargets=[];
// Added only to test responses; the production HTML and handler are unchanged.
function browserChecks(test, image) {
  const options=JSON.stringify({test,image,width});
  return `<script>(${async function({test,image,width}) {
    addEventListener('error',()=>sessionStorage.setItem('qa-error','page exception'));
    addEventListener('unhandledrejection',()=>sessionStorage.setItem('qa-error','unhandled rejection'));
    const check=(ok,name)=>{if(!ok)throw new Error(name);};
    const wait=async fn=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,100));}throw new Error('render wait');};
    const finish=async(ok,detail)=>{document.documentElement.dataset.qa=ok?'PASS':'FAIL';await fetch('/__qa/report',{method:'POST',body:JSON.stringify({ok,detail,path:location.pathname+location.hash,viewport:{innerWidth,clientWidth:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}})});};
    try {
      check(innerWidth<=width && innerWidth>=width-24,'actual viewport fits screenshot; native window borders may reduce client width');
      check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'no page-level horizontal overflow');
      const login=document.querySelector('input[type=password]');
      if(test==='unauth') {check(!!login,'login visible');check(document.querySelector('#returnTo').value==='/p#/system','hash retained');await finish(true,'未登录表单与系统深链');return;}
      if(test==='invalid') {
        if(document.querySelector('[role=alert]')) {check(!!login,'error does not authenticate');check(document.querySelector('#returnTo').value==='/p#/prepare','prepare deep link');await finish(true,'错误口令可见且保留准备页深链');return;}
        login.value='invalid-test-fixture';document.querySelector('form').requestSubmit();return;
      }
      if(login) {login.value='isolated-render-fixture';document.querySelector('form').requestSubmit();return;}
      await wait(()=>test==='home'||test==='midnight-schedule'||test==='x-accounts'&&location.pathname==='/'?!!document.querySelector('.hero'):!!document.querySelector('.h1'));
      check(!document.body.innerText.includes('出错了：'),'no render error');
      const expected=test==='home'||test==='midnight-schedule'||test==='x-accounts'&&sessionStorage.getItem('qa-account-home')?'/':test==='traffic'?'/p#/traffic':test==='comments'?'/p#/comments':test.endsWith('system')||test==='x-accounts'||test==='x-login-notice'||test==='x-native-login'||test==='x-shared-accounts'?'/p#/system':'/p#/prepare';
      check(location.pathname+location.hash===expected,'POST preserved route');
      if(!sessionStorage.getItem('qa-reloaded')){sessionStorage.setItem('qa-reloaded','1');location.reload();return;}
      if(test==='midnight-schedule'){
        const lights=()=>document.querySelector('.lights')?.textContent||'';
        check(lights().includes('任务已丢失'),'stale ACTIVE does not claim enabled');
        for(const [state,label] of [['ACTIVE','零点定时已启用'],['PAUSED','任务已暂停'],['missing','任务已丢失']]){
          await fetch('/__qa/schedule-state?state='+state);await load();
          check(lights().includes(label),'actual scheduler state: '+state);
          const overview=await(await fetch('/api/overview')).json();
          check(overview.health.schedule.enabled===(state==='ACTIVE'),'HTTP state agrees with rendered label');
        }
        await finish(true,'真实Chrome：旧ACTIVE标记、注册、暂停与删除均由真实定义读回，刷新准确呈现');return;
      }
      if(test==='x-publication-proof'){
        const mod=await import('/__qa/publication-dom'),fixture=document.createElement('section');
        fixture.innerHTML='<div data-testid="toast" role="status">Your post was sent. You have 1 hour to make any edits.<a href="https://x.com/Example/status/123456?s=20">View</a></div><article><div data-testid="quoteTweet"><a href="https://x.com/Other/status/999"><time datetime="2020-01-01">quoted</time></a><div data-testid="tweetText">quoted text</div><div data-testid="tweetPhoto"><img src="'+image+'" width="10" height="10"></div></div><div data-testid="User-Name"><a href="https://x.com/Example">Example</a></div><a href="https://x.com/Example/status/123456"><time datetime="'+new Date().toISOString()+'">now</time></a><div data-testid="tweetText">完整正文<br>第二段</div><div data-testid="tweetPhoto"><img src="'+image+'" width="10" height="10"></div></article>';
        document.body.append(fixture);const intent=new Date().toISOString(),expected={account:'Example',text:'完整正文\n第二段',imageCount:1,submissionIntentAt:intent,beforeIds:[]};
        const main=document.createElement('main');main.setAttribute('data-testid','primaryColumn');main.append(fixture.querySelector('article'));fixture.append(main);
        const body=[...main.querySelectorAll('[data-testid="tweetText"]')].at(-1);body.style.whiteSpace='pre-wrap';body.innerHTML='<span>完整正文</span><img src="/__qa/emoji/hand.png" alt="🤝" width="14" height="14"><span>\n\n第二段</span><img src="/__qa/emoji/skin.png" alt="🤝🏽" width="14" height="14"><img src="/__qa/emoji/zwj.png" alt="👩‍💻" width="14" height="14"><img src="/__qa/emoji/flag.png" alt="🇨🇳" width="14" height="14">';
        expected.text='完整正文🤝\n\n第二段🤝🏽👩‍💻🇨🇳';check(body.innerText!==expected.text,'reproduces actual X innerText emoji loss');
        const signal=mod.xSubmissionSignal();check(signal.success&&signal.links.length===1,'visible toast owns real View permalink');check(mod.xStatusUrl(signal.links[0],'Example').url==='https://x.com/Example/status/123456','query-free canonical observed link');
        const cards=mod.xPublishedCards();check(cards.length===1&&cards[0].id==='123456'&&cards[0].imageCount===1,'quoted link/photo/text excluded');check(mod.publicationMatches(cards,expected).length===1,'exact public text author timestamp and photo match');
        const comments=await import('/__qa/comment-dom');check(comments.commentPageView().cards[0].content===expected.text,'comments and publication share exact emoji text');
        fixture.insertAdjacentHTML('beforeend','<div data-testid="SideNav_AccountSwitcher_Button">@Example</div><div role="dialog"><article><a href="https://x.com/Example/status/123456"><time>target</time></a></article><div data-testid="tweetTextarea_0" contenteditable="true" style="white-space:pre-wrap">周末好<img src="/__qa/emoji/hand.png" alt="🤝" width="14" height="14"></div><button data-testid="tweetButton">Reply</button></div>');
        check(comments.commentComposer('123456','Example','Example','周末好🤝','read').ready,'comment editor reads emoji without changing content');check(!comments.commentComposer('123456','Example','Example','周末好','read').ready,'missing emoji is still a mismatch');fixture.querySelector('[role="dialog"]').remove();
        fixture.querySelector('[data-testid="toast"]').remove();const outside=document.createElement('p');outside.textContent='Your post was sent';fixture.append(outside);check(!mod.xSubmissionSignal().success,'body text alone is not a success toast');
        const article=fixture.querySelector('article');article.insertAdjacentHTML('beforeend','<span>Replying to @someone</span>');check(mod.publicationMatches(mod.xPublishedCards(),expected).length===0,'reply cannot match a new original post');article.lastChild.remove();
        article.querySelector('[data-testid="User-Name"] a').href='https://x.com/Other';check(mod.publicationMatches(mod.xPublishedCards(),expected).length===0,'wrong author rejected');
        fixture.remove();await finish(true,'真实Chrome DOM：复现IMG表情丢失；发帖/评论/编辑器保留emoji/肤色/ZWJ/国旗与换行；引用、回复、错号仍拒绝；隔离无平台动作');return;
      }
      if(test==='x-shared-accounts'){
        const card=()=>[...document.querySelectorAll('[data-x-account]')].find(c=>c.dataset.xAccount!=='default');
        if(!sessionStorage.getItem('qa-shared-done')){
          await wait(()=>!!card()?.querySelector('[data-x-connect]'));
          const submit=()=>{const f=card().querySelector('[data-x-connect]');check(!f.checkValidity(),'explicit route choice required');f.elements.namedItem('routeKey').value='everyday';f.requestSubmit();};
          submit();await wait(()=>!!card().querySelector('details'));check(card().textContent.includes('账号不符'),'wrong identity failure visible');
          check(card().innerText.includes('尚未登录绑定'),'failed check never binds');
          submit();await wait(()=>card().innerText.includes('@LifeFixture')&&!card().querySelector('[data-x-connect]'));
          check(card().innerText.includes('已接入现有专用Chrome')&&card().innerText.includes('检查登录'),'single shared account workflow');
          check(![...card().querySelectorAll('button')].some(b=>b.textContent==='确认登录'),'no close-and-confirm requirement for shared account');
          const contract=await (await fetch('/api/prep/contract')).json();check(contract.xPublishAccounts.some(a=>a.handle==='LifeFixture'),'verified account selectable for publication and comments');
          sessionStorage.setItem('qa-shared-id',card().dataset.xAccount);sessionStorage.setItem('qa-shared-done','1');location.reload();return;
        }
        check(card().dataset.xAccount===sessionStorage.getItem('qa-shared-id'),'stable workbench ID');check(card().innerText.includes('@LifeFixture')&&card().innerText.includes('已登录'),'shared binding and identity persist across refresh');
        check(document.querySelectorAll('[data-x-account]').length===2,'no duplicate account created');check(!sessionStorage.getItem('qa-error'),'no uncaught UI exceptions');
        await finish(true,'接入已有账户：必选、错号拒绝、重试核验绑定、统一入口、已登录可选、原ID/刷新保持；执行器mock');return;
      }
      if(test==='x-native-login'){
        const card=()=>document.querySelector('[data-x-account="default"]');
        const button=type=>[...card().querySelectorAll('[data-act]')].find(b=>JSON.parse(b.dataset.act).type===type);
        const stage=async value=>{await wait(()=>card().innerText.includes(value));};
        if(!sessionStorage.getItem('qa-native-done')){
          button('login').click();await wait(()=>!!button('confirm-login'));await stage('请在原生Chrome自行登录');
          check(button('cancel-login').textContent==='停止等待','native stop wording');
          button('confirm-login').click();await stage('请先关闭该账户');check(!!button('confirm-login'),'still awaiting closure');
          await fetch('/__qa/native-close',{method:'POST'});button('confirm-login').click();await wait(()=>!button('confirm-login'));await stage('登录已完成');
          button('login').click();await wait(()=>!!button('confirm-login'));await stage('请在原生Chrome自行登录');
          button('cancel-login').click();await wait(()=>!button('confirm-login'));await stage('登录已取消');
          sessionStorage.setItem('qa-native-done','1');location.reload();return;
        }
        check(!button('confirm-login')&&!button('cancel-login'),'finished controls stay removed after refresh');
        card().querySelector('details').open=true;
        check(card().innerText.includes('原生窗口由本人保留或关闭'),'native window retained cancellation receipt');
        check(!sessionStorage.getItem('qa-error'),'no uncaught UI exceptions');
        await finish(true,'原生登录→未关窗拒绝核验→关窗确认→停止等待→刷新恢复；真实HTTP/UI，执行器隔离mock');return;
      }
      if(test==='x-login-notice'){
        await wait(()=>!!document.querySelector('[data-x-login-notice]'));
        const notices=document.querySelectorAll('[data-x-login-notice]');check(notices.length===1,'notice scoped to one account');
        check(notices[0].getAttribute('role')==='alert'&&notices[0].innerText.includes('抱歉，目前不允许你登录。'),'original platform message visible');
        check(notices[0].innerText.includes('此前登录'),'old notice clearly labeled');check(!notices[0].querySelector('script'),'untrusted notice escaped');
        check(document.querySelector('[data-x-account="default"]').contains(notices[0]),'correct account owns notice');
        const cards=[...document.querySelectorAll('[data-x-account]')];check(cards.length===2&&!cards[1].querySelector('[data-x-login-notice]'),'other account has no leaked notice');
        const geometry=cards.map(card=>card.getBoundingClientRect());
        if(geometry[0].top===geometry[1].top)check(Math.abs(geometry[0].bottom-geometry[1].bottom)<1,'adjacent account cards align despite different notice lengths');
        check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'long notice wraps within constrained cards');
        await finish(true,'X原文/时间/历史标记、刷新恢复、转义、账户隔离和长文本换行通过；仅隔离测试数据');return;
      }
      if(test==='comments'){
        await wait(()=>document.querySelectorAll('[data-comment-record]').length===3);
        check(!!document.querySelector('a[href="/p#/comments"]'),'comment navigation present');
        const sent=document.querySelector('[data-comment-record^="11111111"]');
        sent.querySelector('summary').click();
        check(sent.innerText.includes('直接回复的评论')&&sent.innerText.includes('查看发出的评论'),'collapsed details reveal parent and reply links');
        sent.querySelector('summary').click();
        check(document.body.innerText.includes('<'+'script>unsafe<'+'/script>'),'untrusted content escaped');
        check(sent.querySelector('.comment-content').getBoundingClientRect().height>35,'multiline body preserves line breaks');
        const unknown=document.querySelector('[data-comment-record^="22222222"]');check(!unknown.querySelector('[data-comment-cancel]'),'unknown has no resend or cancel action');
        if(!sessionStorage.getItem('qa-comments-done')){
          const dom=await import('/__qa/comment-dom');
          const fixture=document.createElement('section');
          fixture.innerHTML='<div data-testid="SideNav_AccountSwitcher_Button">@PeanutPair<span data-testid="UserAvatar-Container-PeanutPair"></span></div><main data-testid="primaryColumn"><article><a href="https://x.com/author/status/100"><time datetime="2026-11-27T00:00:00Z">time</time></a><div data-testid="tweetText">root</div></article><article><a href="https://x.com/other/status/200"><time datetime="2026-11-27T00:00:00Z">time</time></a><div data-testid="tweetText">target</div><div data-testid="quoteTweet"><a href="https://x.com/quote/status/999"><time>quote</time></a><div data-testid="tweetText">quoted text</div><button data-testid="reply">quoted reply</button></div><button data-testid="reply" id="fixture-open">reply</button></article></main><div role="dialog"><article><a href="https://x.com/other/status/200"><time>target</time></a></article><div data-testid="tweetTextarea_0" contenteditable="true"></div><button data-testid="tweetButton">send</button></div>';
          document.body.append(fixture);let opened=0,submitted=0;fixture.querySelector('#fixture-open').onclick=()=>opened++;fixture.querySelector('[data-testid=tweetButton]').onclick=()=>submitted++;
          const view=dom.commentPageView();check(view.cards.map(c=>c.id).join(',')==='100,200','quoted card excluded from main identities');check(view.cards[1].content==='target','quoted text excluded');
          check(dom.openCommentTarget('200','other')&&opened===1,'reply chooses target own button once');
          check(dom.commentComposer('200','other','PeanutPair','exact body','focus')===true,'empty matching reply editor focused');
          fixture.querySelector('[contenteditable]').innerText='exact body';check(dom.commentComposer('200','other','PeanutPair','exact body','read').ready,'full text read back');
          check(dom.commentComposer('300','other','PeanutPair','exact body','submit')===null&&submitted===0,'wrong parent never submits');
          check(dom.commentComposer('200','other','WrongUser','exact body','submit')===null&&submitted===0,'wrong account never submits');
          check(dom.commentComposer('200','other','PeanutPair','exact body','submit')===true&&submitted===1,'single scoped submit');
          fixture.querySelector('[role=dialog]').remove();
          const targetArticle=fixture.querySelector('#fixture-open').closest('article');
          targetArticle.insertAdjacentHTML('afterbegin','<a href="https://x.com/other"><span data-testid="UserAvatar-Container-other">avatar</span></a>');
          const snapshot={id:'200',handle:'other',content:'target',createdAt:'2026-11-27T00:00:00Z'};
          const shell=document.createElement('div');shell.setAttribute('role','dialog');shell.innerHTML='<div role="dialog"><article><a href="https://x.com/other"><span data-testid="UserAvatar-Container-other">avatar</span></a><div data-testid="User-Name">@other</div><time datetime="2026-11-27T00:00:00Z">time without anchor</time><div data-testid="tweetText">target</div></article><section id="delayed-editor"></section><button data-testid="tweetButton">send</button></div>';fixture.append(shell);
          check(dom.commentComposer('200','other','PeanutPair','exact body','focus',snapshot)===null,'loading composer never passes');
          await new Promise(r=>setTimeout(()=>{shell.querySelector('#delayed-editor').innerHTML='<div data-testid="tweetTextarea_0" contenteditable="true"></div>';r();},30));
          check(dom.commentComposer('200','other','PeanutPair','exact body','focus',snapshot)===true,'nested dialogs and unlinked delayed preview accepted');
          for(const bad of [{...snapshot,content:'wrong'}, {...snapshot,createdAt:'2026-11-27T00:01:00Z'}, {...snapshot,id:'201'}, {...snapshot,handle:'wrong'}])check(dom.commentComposer('200','other','PeanutPair','exact body','focus',bad)===null,'wrong snapshot never passes');
          const preview=shell.querySelector('article'),avatar=preview.querySelector('[data-testid^="UserAvatar"]');avatar.setAttribute('data-testid','UserAvatar-Container-wrong');check(dom.commentComposer('200','other','PeanutPair','exact body','focus',snapshot)===null,'wrong preview author rejected');avatar.setAttribute('data-testid','UserAvatar-Container-other');
          const previewText=preview.querySelector('[data-testid="tweetText"]');
          const backgroundText=targetArticle.querySelector('[data-testid="tweetText"]');
          const spacedSnapshot={...snapshot,content:'target\n\n\n@grok'};
          backgroundText.innerText=spacedSnapshot.content;
          previewText.innerText='target\n\n@grok';
          check(dom.commentComposer('200','other','PeanutPair','','focus',spacedSnapshot)===true,'extra blank line in original is allowed');
          for(const changed of ['target\n@grok','target\n\n@other','target changed\n\n@grok']){
            previewText.innerText=changed;
            check(!dom.commentComposer('200','other','PeanutPair','','focus',spacedSnapshot),'paragraph or body changes still blocked');
          }
          previewText.innerText='target';backgroundText.innerText='target';
          const media=document.createElement('a');media.href='https://x.com/other/status/200/photo/1';media.innerHTML='<span data-testid="tweetPhoto">photo</span>';targetArticle.append(media);
          previewText.innerText='target https://pic.x.com/abc123';
          check(dom.commentComposer('200','other','PeanutPair','','focus',snapshot)===true,'own photo URL suffix accepted');
          media.href='https://x.com/other/status/201/photo/1';
          check(!dom.commentComposer('200','other','PeanutPair','','focus',snapshot),'other post photo rejected');
          media.href='https://x.com/other/status/200/photo/1';
          for(const wrong of ['target changed https://pic.x.com/abc123','target https://example.com/abc123']){previewText.innerText=wrong;check(!dom.commentComposer('200','other','PeanutPair','','focus',snapshot),'unrelated text or URL rejected');}
          media.remove();previewText.innerText='target https://pic.x.com/abc123';
          const player=document.createElement('div');player.dataset.testid='videoPlayer';player.innerHTML='<div data-testid="videoComponent"><video></video></div>';targetArticle.append(player);
          check(dom.commentComposer('200','other','PeanutPair','','focus',snapshot)===true,'own video URL suffix accepted');
          const quote=document.createElement('div');quote.dataset.testid='quoteTweet';targetArticle.append(quote);quote.append(player);
          check(!dom.commentComposer('200','other','PeanutPair','','focus',snapshot),'quoted video cannot validate a media suffix');
          quote.remove();check(!dom.commentComposer('200','other','PeanutPair','','focus',snapshot),'no owned media blocks short URL');
          previewText.innerText='target';
          targetArticle.querySelector('time').closest('a').href='https://x.com/other/status/201';check(dom.commentComposer('200','other','PeanutPair','exact body','focus',snapshot)===null,'changed background target rejected');targetArticle.querySelector('time').closest('a').href='https://x.com/other/status/200';
          const duplicate=shell.cloneNode(true);fixture.append(duplicate);check(dom.commentComposer('200','other','PeanutPair','exact body','focus',snapshot)===null,'two actual composers rejected');duplicate.remove();
          shell.querySelector('[contenteditable]').innerText='existing draft';check(dom.commentComposer('200','other','PeanutPair','exact body','focus',snapshot)===null,'nonempty draft preserved');
          shell.querySelector('[contenteditable]').innerText='exact body';check(dom.commentComposer('200','other','PeanutPair','exact body','read',snapshot).ready,'unlinked preview checked during readback');
          shell.querySelector('button').onclick=()=>submitted++;preview.querySelector('[data-testid="tweetText"]').innerText='changed target';check(dom.commentComposer('200','other','PeanutPair','exact body','submit',snapshot)===null&&submitted===1,'changed preview prevents submit');
          preview.querySelector('[data-testid="tweetText"]').innerText='target';check(dom.commentComposer('200','other','PeanutPair','exact body','submit',snapshot)===true&&submitted===2,'verified nested composer submits once in fixture');
          const inner=shell.querySelector('#delayed-editor');
          inner.setAttribute('role','dialog');
          inner.append(shell.querySelector('button'));
          inner.querySelector('[contenteditable]').innerText='';
          check(dom.commentComposer('200','other','PeanutPair','exact body','focus',snapshot)===true,'outer preview beside inner editor verified');
          preview.querySelector('[data-testid="tweetText"]').innerText='wrong outer preview';
          check(dom.commentComposer('200','other','PeanutPair','exact body','diagnose',snapshot).reason==='target_preview_unverified','specific rejection reason recorded');
          check(dom.commentComposer('200','other','PeanutPair','exact body','focus',snapshot)===null,'wrong outer preview still blocks focus');
          fixture.remove();
          document.querySelector('[data-comment-cancel]').click();await wait(()=>!document.querySelector('[data-comment-cancel]'));
          const select=document.querySelector('[data-comment-state]');select.value='unknown';select.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>document.querySelectorAll('[data-comment-record]').length===1);check(document.body.innerText.includes('未知结果样本'),'state filter');
          const unknownRow=()=>document.querySelector('[data-comment-record^="22222222"]');
          unknownRow().querySelector('summary').click();
          const form=unknownRow().querySelector('[data-comment-edit-column]');
          form.elements.column.value='AI工具分享';
          form.querySelector('button').click();
          await wait(()=>unknownRow()?.dataset.columnId==='ai-tools');
          check(unknownRow().innerText.includes('结果未知'),'column edit preserves unknown state');
          const column=document.querySelector('[data-comment-column]');
          column.value='ai-news';column.dispatchEvent(new Event('change',{bubbles:true}));
          await wait(()=>document.querySelector('.comment-empty'));
          column.value='ai-tools';column.dispatchEvent(new Event('change',{bubbles:true}));
          await wait(()=>unknownRow()?.dataset.columnId==='ai-tools');
          sessionStorage.setItem('qa-comments-done','1');location.reload();return;
        }
        check(!document.querySelector('[data-comment-cancel]'),'cancel persisted after refresh');
        check(unknown.dataset.columnId==='ai-tools'&&unknown.innerText.includes('AI工具分享'),'column edit persisted after refresh');
        check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'comment page fits viewport');
        await finish(true,'评论换行、展开详情、编辑栏目、栏目和状态组合筛选、取消、刷新及X定位均通过；平台隔离');return;
      }
      if(test==='x-publish-accounts') {
        if(!sessionStorage.getItem('qa-publish-submitted')){
          await wait(()=>!!document.querySelector('[data-x-publish]'));
          const form=document.querySelector('[data-x-publish]'),select=form.elements.namedItem('accountId');
          const choices=[...select.options].filter(o=>o.value);
          check(choices.length===2,'only the two confirmed signed-in accounts are selectable');
          check(choices.every(o=>/@DemoWork|@DemoTrip/.test(o.textContent)),'no legacy/unbound account in choices');
          check(select.required&&!select.value&&!form.checkValidity(),'explicit choice is required, no automatic default');
          select.value=choices.find(o=>o.textContent.includes('@DemoTrip')).value;
          sessionStorage.setItem('qa-publish-target',select.value);sessionStorage.setItem('qa-publish-submitted','1');
          form.querySelector('[data-x-mode="draft"]').click();return;
        }
        await wait(()=>!document.querySelector('[data-x-publish]'));
        check(document.querySelector('[data-x-account-select]').value===sessionStorage.getItem('qa-publish-target'),'view follows explicit target after execution');
        check(document.body.innerText.includes('已存草稿'),'mock receipt displayed after reload');
        await finish(true,'仅已登录账号可选、必选目标、选择→检查→执行及回执刷新；平台执行完全mock');return;
      }
      if(test==='x-accounts'&&location.pathname==='/'){
        check(document.querySelector('[data-x-account-select]').value===sessionStorage.getItem('qa-selected-account'),'independent homepage loads the same account context');
        check(!document.body.innerText.includes('页面加载失败'),'homepage has no context ReferenceError');
        const overview=await (await fetch('/api/overview?xAccount='+sessionStorage.getItem('qa-selected-account'))).json();
        check(!overview.episodes.some(e=>e.tasks.some(t=>t.platform==='x')),'homepage account does not inherit legacy X posts');
        await finish(true,'新增两账户→系统页选择/刷新→独立首页沿用选择与隔离数据，全程无平台动作');return;
      }
      if(test==='x-accounts') {
        await wait(()=>!!document.querySelector('[data-add-x-account]'));
        if(!sessionStorage.getItem('qa-accounts-done')) {
          for(const label of ['工作账户','旅行账户']) {
            const count=document.querySelectorAll('[data-x-account]').length;
            const form=document.querySelector('[data-add-x-account]');form.elements.namedItem('label').value=label;form.requestSubmit();
            await wait(()=>document.querySelectorAll('[data-x-account]').length===count+1);
          }
          const cards=[...document.querySelectorAll('[data-x-account]')];check(cards.length===3,'two user-created slots plus legacy account');
          for(const card of cards.slice(1))check(card.querySelector('[data-act*=collect]').disabled,'unbound account cannot collect');
          const picker=document.querySelector('[data-x-account-select]');check(picker.options.length===3,'account selector includes user accounts');
          sessionStorage.setItem('qa-selected-account',picker.options[2].value);sessionStorage.setItem('qa-accounts-done','1');
          picker.value=picker.options[2].value;picker.dispatchEvent(new Event('change',{bubbles:true}));return;
        }
        const selected=sessionStorage.getItem('qa-selected-account');
        check(document.querySelector('[data-x-account-select]').value===selected,'selection persisted after real reload');
        const overview=await (await fetch('/api/overview?xAccount='+selected)).json();
        check(overview.xAccountId===selected&&overview.xAccounts.length===3,'scoped API and slots persisted');
        check(!overview.episodes.some(e=>e.tasks.some(t=>t.platform==='x')),'new account does not display legacy X posts');
        check(document.querySelectorAll('[data-x-account]').length===3,'no duplicate form handlers');
        check(document.documentElement.scrollWidth<=document.documentElement.clientWidth+1,'no overflow with account selector');
        sessionStorage.setItem('qa-account-home','1');location.href='/';return;
      }
      if(test==='home'||test==='traffic') {
        const summary=document.querySelector('.account-summary');check(!!summary,'account summary visible');
        check(summary.innerText.includes('今日发布作品'),'daily cohort heading');
        if(test==='home')check(summary.querySelectorAll('.summary-account-card').length===3,'three configured platforms');
        else {
          for(const label of ['当日发文累计','当前作品累计','跨日快照增量','未证明全账号完整历史'])check(summary.textContent.includes(label),label);
          check(summary.querySelectorAll('tbody tr').length===9,'three platforms and preserved advanced scopes');
          const ids=()=>[...document.querySelectorAll('[data-traffic-work]')].map(t=>t.dataset.trafficWork.split(':').at(-1)).join(',');
          const button=async(name,key,expected)=>{
            document.querySelector('[data-traffic-'+name+'="'+key+'"]').click();
            await wait(()=>ids()===expected);
          };
          check(document.querySelector('[data-traffic-day="today"]').getAttribute('aria-pressed')==='true','defaults to Beijing today');
          check(ids()==='123,125','00:00:01 included and previous 23:59:59 excluded');
          await button('sort','likes','125,123');
          await button('day','yesterday','124');
          await button('day','all','124,125,123');
          const date=document.querySelector('#traffic-date');
          date.value='2000-01-01';date.dispatchEvent(new Event('change',{bubbles:true}));
          await wait(()=>!!document.querySelector('[data-traffic-empty]'));
          await button('day','today','125,123');
          await button('sort','views','123,125');
        }
        for(const label of ['当日未更新','尚无采集数据','当日已观测'])check(summary.innerText.includes(label),'freshness: '+label);
        check(summary.scrollHeight<=summary.clientHeight+2,'summary not vertically clipped');
      }
      if(test==='prepare') {
        const data=await(await fetch('/api/prep/status')).json();
        const legacy=document.querySelector('[data-record-id="legacy-wechat-fixture"]');
        check(legacy?.dataset.state==='unknown','legacy unknown shown and preserved');
        check(!legacy.closest('[data-status-row]').querySelector('[data-x-publish]'),'legacy unknown offers no resend');
        check(document.querySelector('[data-failure-record="legacy-wechat-fixture"]'),'unknown failure details visible');
        check(data.rows.some(r=>r.id==='project-x-fixture'),'published fixture appears in real status API');
        check(document.querySelector('a[href="https://x.com/PeanutPair/status/456"]'),'observed original permalink retained');
      }
      if(test.endsWith('system')) {
        for(const label of ['账号与采集','更新今日作品数据','采集范围与运行说明'])check(document.body.innerText.includes(label),label);
        const wechat=[...document.querySelectorAll('[data-act]')].find(button=>button.dataset.act.includes('"platform":"wechat"')&&button.textContent.trim()==='登录账号');
        check(!!wechat,'WeChat login entry');
        check(document.querySelectorAll('[data-act]').length===(test==='enabled-system'?9:6),'one login and one collection entry per platform; advanced checks retained');
        const a=document.querySelector('a[href="#/prepare"]');check(!!a,'prepare link');a.click();
        await wait(()=>!!document.querySelector('.status-page'));check(location.hash==='#/prepare','button navigation');
        location.hash='#/system';await wait(()=>document.querySelector('.h1')?.textContent==='账号与采集');
      }
      if(test==='prepare-flow') {
        check(!!document.querySelector('a[href="#/agents/egg"]'),'direct Egg Bot entry');
        check(!document.querySelector('[data-copy-prompt]'),'no clipboard handoff');
        check(!document.querySelector('#prep-form'),'retired manual form is not required by current read-only page');
        check(!document.querySelector('[data-column-manage]'),'column management lives in the Agent workspace');
      }
      check(!sessionStorage.getItem('qa-error'),'no uncaught JS errors');
      await finish(true,test+'：真实Chrome渲染、表单POST、cookie登录保持、刷新与交互');
    }catch(e){await finish(false,e.message);}
  }.toString()})(${options});</script>`;
}
const server=http.createServer(async(req,res)=>{
  if(req.url==='/auth'&&req.method==='POST'){
    let raw='';for await(const b of req)raw+=b;authTargets.push(new URLSearchParams(raw).get('returnTo'));
    req=Object.assign(Object.create(req),{[Symbol.asyncIterator]:async function*(){yield Buffer.from(raw);}});
  }
  if(req.url.startsWith('/__qa/schedule-state?')&&current==='midnight-schedule'){
    const state=new URL(req.url,'http://127.0.0.1').searchParams.get('state');
    if(state==='missing')fs.rmSync(schedulerFixture,{force:true});
    else if(['ACTIVE','PAUSED'].includes(state)){
      fs.mkdirSync(path.dirname(schedulerFixture),{recursive:true});
      const value={id:'midnight-fixture',kind:'heartbeat',name:'隔离零点采集',target_thread_id:'fixture-thread',status:state,rrule:'FREQ=DAILY;BYHOUR=0;BYMINUTE=0;BYSECOND=0'};
      fs.writeFileSync(schedulerFixture,Object.entries(value).map(([k,v])=>`${k} = ${JSON.stringify(v)}`).join('\n'));
    }else{res.writeHead(400);res.end();return;}
    res.end('fixture only');return;
  }
  if(req.url==='/__qa/x-rendered-text.mjs'&&['comments','x-publication-proof'].includes(current)){res.writeHead(200,{'content-type':'text/javascript'});res.end(fs.readFileSync(path.resolve('src/x-rendered-text.mjs')));return;}
  if(req.url==='/__qa/x-publication-text.mjs'&&current==='x-publication-proof'){res.writeHead(200,{'content-type':'text/javascript'});res.end(fs.readFileSync(path.resolve('src/x-publication-text.mjs')));return;}
  if(req.url.startsWith('/__qa/emoji/')&&current==='x-publication-proof'){res.writeHead(200,{'content-type':'image/png'});res.end(fs.readFileSync(fixtureImage));return;}
  if(req.url==='/__qa/publication-dom'&&current==='x-publication-proof'){res.writeHead(200,{'content-type':'text/javascript'});res.end(fs.readFileSync(path.resolve('src/x-publication-proof.mjs')));return;}
  if(req.url==='/__qa/native-close'&&current==='x-native-login'){nativeFixture.open=false;res.end('ok');return;}
  if(req.url==='/__qa/comment-dom'&&['comments','x-publication-proof'].includes(current)){res.writeHead(200,{'content-type':'text/javascript'});res.end(fs.readFileSync(path.resolve('src/x-comment-dom.mjs')));return;}
  if(req.url==='/__qa/report') {
    let body='';for await(const d of req)body+=d;
    try {const value=JSON.parse(body); report={ok:value.ok===true,detail:String(value.detail).slice(0,300),path:value.path,viewport:value.viewport};}catch{report={ok:false,detail:'invalid QA report'};}
    res.end('ok');return;
  }
  if((req.url.startsWith('/api/action')&&!['x-native-login','x-shared-accounts'].includes(current)) || (req.method==='POST' && req.url!=='/auth' && req.url!=='/api/prep' && !(['x-native-login','x-shared-accounts'].includes(current)&&req.url==='/api/action') && !(current==='comments'&&req.url==='/api/comments') && !(current==='x-publish-accounts'&&req.url==='/api/prep/posts') && !(current==='x-accounts'&&req.url==='/api/l1/x-accounts') && !(current.startsWith('columns')&&req.url==='/api/prep/columns'))) {
    violations.push('unexpected mutation');res.writeHead(403);res.end();return;
  }
  if(current==='comments'&&req.url==='/api/comments'&&req.method==='POST'){let raw='';for await(const chunk of req)raw+=chunk;const a=JSON.parse(raw);if(!['cancel','set-column'].includes(a.type)){violations.push('unexpected comment execution');res.writeHead(403);res.end();return;}commentWrites++;req=Object.assign(Object.create(req),{[Symbol.asyncIterator]:async function*(){yield Buffer.from(raw);}});}
  if(req.url==='/api/prep' && req.method==='POST') {
    // Only local create is allowed in rendered acceptance; never invoke a skill.
    let body='';for await(const d of req)body+=d;
    if(JSON.parse(body).type!=='create'){violations.push('unexpected skill');res.writeHead(403);res.end();return;}
    req=Object.assign(Object.create(req),{[Symbol.asyncIterator]:async function*(){yield Buffer.from(body);}});
  }
  if(req.url==='/api/l1/x-accounts'&&req.method==='POST')accountWrites++;
  if(current==='x-publish-accounts'&&req.url==='/api/prep/posts'&&req.method==='POST'){
    let raw='';for await(const chunk of req)raw+=chunk;const action=JSON.parse(raw);
    if(!['select-x-account','check','fill'].includes(action.type)||action.id!==fixturePost)throw Error('Unexpected account selection action');
    if(action.type==='fill'){
      if(action.mode!=='draft'||action.accountId!==fixtureTarget)throw Error('Wrong publishing target');
      const post=JSON.parse(db.prepare('SELECT record FROM publish_posts WHERE id=?').get(fixturePost).record);
      const row=db.prepare('SELECT record FROM publish_preparations WHERE id=?').get(post.editions.x.preparationId),record=JSON.parse(row.record);
      if(record.accountId!==fixtureTarget)throw Error('Prepared target differs from selection');
      record.state='draft_saved';record.note='isolated fixture: mocked draft receipt, no platform operation';
      db.prepare('UPDATE publish_preparations SET record=? WHERE id=?').run(JSON.stringify(record),record.id);publishWrites++;
      res.writeHead(202,{'content-type':'application/json'});res.end(JSON.stringify({ok:true}));return;
    }
    req=Object.assign(Object.create(req),{[Symbol.asyncIterator]:async function*(){yield Buffer.from(raw);}});
  }
  const end=res.end.bind(res);
  res.end=(body,...args)=>{
    if((typeof body==='string'||Buffer.isBuffer(body)) && /^<!doctype html/i.test(String(body)))body=String(body).replace('</body>',browserChecks(current,fixtureImage)+'</body>');
    return end(body,...args);
  };
  try{await handle(req,res);}catch{res.writeHead(500);res.end('test handler failure');}
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const binary=process.env.CHROME_PATH || [
  process.env.PROGRAMFILES && path.join(process.env.PROGRAMFILES,'Google/Chrome/Application/chrome.exe'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','/usr/bin/google-chrome',
].filter(Boolean).find(p=>fs.existsSync(p));
const evidence={at:new Date().toISOString(),mode:'Chrome headless CLI; isolated real handler and test data; no platform access or remote debugging',results:[]};
try {
  if(!binary)throw new Error('Chrome not found');
  for(const test of tests) {
    current=test;report=null;accountWrites=0;publishWrites=0;commentWrites=0;
    if(test==='x-shared-accounts'){const {createXAccount}=await import('../src/x-accounts.mjs');sharedSlot=createXAccount(db,{label:'生活账户（隔离样本）'}).id;}
    config.publishPrep.browserExecution=test==='enabled-system';
    if(test==='x-login-notice'){
      const {createXAccount}=await import('../src/x-accounts.mjs');createXAccount(db,{label:'另一账户（无提示）'});
      const {saveXLoginNotice}=await import('../src/x-login-notice.mjs');
      saveXLoginNotice(db,'default',{message:'抱歉，目前不允许你登录。'+(' 这是一段用于验证窄屏换行的隔离提示。'.repeat(10))+' <script>unsafe</script>',observedAt:new Date().toISOString(),attemptStartedAt:'2026-11-27T00:00:00Z'});
    }
    for(const p of ['x','xhs','wechat'])config.l1[p].browserExecution=test==='enabled-system'||test==='x-native-login'&&p==='x';
    if(test==='comments'){
      const at=new Date().toISOString(),actor={runtime:'codex',name:'Codex',sessionId:'offline-comments-ui'};
      for(const [n,state] of [['1','sent'],['2','unknown'],['3','queued']]){
        const id=n.repeat(8)+'-'+n.repeat(4)+'-'+n.repeat(4)+'-'+n.repeat(4)+'-'+n.repeat(12);
        const r={id,platform:'x',accountId:'default',account:'PeanutPair',state,requestId:'fixture-'+n,createdAt:at,actor,root:{id:'100',handle:'author',url:'https://x.com/author/status/100'},target:{id:'200',handle:'other',url:'https://x.com/other/status/200'},content:state==='unknown'?'<script>unsafe</script>未知结果样本':'隔离评论样本'+n+'\n第二行',...(state==='sent'?{columnId:'ai-news',url:'https://x.com/PeanutPair/status/901',verifiedAt:at}:{}),...(state==='unknown'?{error:'发送结果未确认，禁止重发'}:{})};
        db.prepare('INSERT INTO comment_jobs VALUES (?,?,?,?)').run(id,'ui-fixture-'+n,state,JSON.stringify(r));
      }
    }

    if(test==='x-publish-accounts'){
      const {createXAccount,bindXAccount}=await import('../src/x-accounts.mjs');
      for(const [label,handle] of [['工作登录样本','DemoWork'],['出行登录样本','DemoTrip'],['未登录样本',null]]){
        const a=createXAccount(db,{label});if(!handle)continue;bindXAccount(db,a.id,handle,config.xHandle);
        db.prepare('INSERT OR REPLACE INTO meta VALUES (?,?)').run('l1:web:identity:x:'+a.id,JSON.stringify({account:'@'+handle,profile:a.profile,status:'logged_in',confirmedAt:new Date().toISOString()}));
        if(handle==='DemoTrip')fixtureTarget=a.id;
      }
      const {createPostService}=await import('../src/publish-posts.mjs');const service=createPostService({db,config,home:folder,prep:{get(){throw Error('No preparation should exist yet');}}});
      fixturePost=service.create({title:'账户选择隔离验收',content:'仅临时数据库验收，不会操作任何平台。'},{runtime:'codex',sessionId:'isolated-browser-fixture'},{column:'AI工具分享',scheduledAt:new Date(Date.now()+36e5).toISOString()}).id;
    }
    if(test==='prepare') {
      const insert=db.prepare('INSERT INTO publish_preparations VALUES (?,?)');
      insert.run('legacy-wechat-fixture',JSON.stringify({id:'legacy-wechat-fixture',platform:'wechat',title:'旧草稿回执（假数据）',state:'unknown',kind:'execute',evidence:{submitted:null,savedAsDraft:false}}));
      insert.run('project-x-fixture',JSON.stringify({id:'project-x-fixture',platform:'x',title:'已发布回执（假数据）',state:'published',source:{project:'AI 精选项目',column:'每日 AI 精选',category:'AI 工具',runId:'fixture-run'},publishedAt:'2026-11-21T01:00:05Z',url:'https://x.com/PeanutPair/status/456',publication:{postId:'456'}}));
    }
    if(test==='midnight-schedule'){
      fs.mkdirSync(path.join(folder,'data'),{recursive:true});
      fs.writeFileSync(path.join(folder,'data/l1-schedule.json'),JSON.stringify({status:'ACTIVE',automationId:'midnight-fixture',automationName:'隔离零点采集',targetThreadId:'fixture-thread',timezone:'Asia/Shanghai',time:'00:00'}));
      fs.rmSync(schedulerFixture,{force:true});
    }
    const target=test==='home'||test==='midnight-schedule'?'/':test==='traffic'?'/p#/traffic':test==='comments'?'/p#/comments':test==='unauth'||test.endsWith('system')||test==='x-accounts'||test==='x-login-notice'||test==='x-native-login'||test==='x-shared-accounts'?'/p#/system':'/p#/prepare';
    const shot=path.join(output,test+'.png');
    const child=spawn(binary,['--headless=new','--incognito','--no-first-run','--no-default-browser-check','--disable-extensions','--disable-background-networking',
      `--window-size=${width},1800`,'--user-data-dir='+path.join(folder,'profile-'+test),'--screenshot='+shot,'--dump-dom','--timeout=18000',
      '--virtual-time-budget=12000','http://127.0.0.1:'+server.address().port+target],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    // DOM may contain fixture authentication fields. Consume without logging/writing it.
    child.stdout.resume();child.stderr.resume();let timedOut=false;
    const timer=setTimeout(()=>{timedOut=true;child.kill();},25000);
    const [code]=await once(child,'close');clearTimeout(timer);
    if(test==='prepare')db.prepare('DELETE FROM publish_preparations WHERE id IN (?,?)').run('legacy-wechat-fixture','project-x-fixture');
    const writesOk=(test!=='x-accounts'||accountWrites===2)&&(test!=='x-publish-accounts'||publishWrites===1)&&(test!=='comments'||commentWrites===2)&&(test!=='x-native-login'||nativeFixture.launches===2&&nativeFixture.confirms===2&&nativeFixture.cancels===1&&nativeFixture.open);
    const result={test,ok:code===0&&!timedOut&&report?.ok===true&&fs.existsSync(shot)&&writesOk,code,requestedTarget:target,authTargets,path:report?.path,detail:!writesOk?`Unexpected write counts accounts=${accountWrites}, comments=${commentWrites}; ${report?.detail||'no browser report'}`:report?.detail || 'browser did not confirm assertions',viewport:report?.viewport,screenshot:shot};
    evidence.results.push(result);console.log(JSON.stringify(result));
  }
  if(violations.length)throw new Error('test attempted forbidden operations');
}catch(e){evidence.results.push({test:'environment',ok:false,detail:e.code || e.message});}
finally {
  await new Promise(r=>server.close(r));db.close();
  fs.writeFileSync(path.join(output,'results.json'),JSON.stringify(evidence,null,2));
}
process.exitCode=evidence.results.some(r=>!r.ok)?1:0;
