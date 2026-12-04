// Offline source/IPC/SQLite/UI guards. No browser, network or real credentials.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {cleanLoginNotice,saveXLoginNotice,loginNoticeKey} from '../src/x-login-notice.mjs';
import {launchL1} from '../src/l1-web.mjs';
import {EventEmitter} from 'node:events';

assert.equal(cleanLoginNotice('抱歉，目前不允许你登录。'),'抱歉，目前不允许你登录。');
const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();const saved=[];
const record=launchL1({type:'login',platform:'x',accountId:'x-aaaaaaaaaaaaaaaaaaaaaaaa'},{root:'fixture',spawnChild:()=>child,save:r=>saved.push(r)});
child.emit('message',{type:'l1:progress',stage:'login_notice',message:'抱歉，目前不允许你登录。'});assert.equal(record.loginNotice.message,'抱歉，目前不允许你登录。');assert.equal(record.done,false);assert.equal(record.progress.stage,'starting');child.emit('close',1);assert.equal(record.loginNotice.message,'抱歉，目前不允许你登录。');assert.equal(record.ok,false);
const db=new DatabaseSync(':memory:');db.exec('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT)');
assert.ok(saveXLoginNotice(db,'x-aaaaaaaaaaaaaaaaaaaaaaaa',record.loginNotice));assert.equal(db.prepare('SELECT value FROM meta WHERE key=?').get(loginNoticeKey('default')),undefined);assert.equal(saveXLoginNotice(db,'default',{message:'bad date'}),false);db.close();

const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const scope=vm.createContext({esc,when:t=>t,document:{addEventListener(){}}});vm.runInContext(fs.readFileSync(new URL('../src/web/x-accounts-ui.js',import.meta.url),'utf8'),scope);
const html=scope.xLoginNoticeHTML({...record.loginNotice,message:'<script>not executable</script>'},record,'logged_out');assert.match(html,/role="alert"/);assert.ok(!html.includes('<script>'));assert.match(scope.xLoginNoticeHTML(record.loginNotice,{startedAt:'later'},'logged_out'),/此前登录/);
const restored=scope.xLoginNoticeHTML(record.loginNotice,record,'logged_in');assert.match(restored,/<details/);assert.match(restored,/已恢复登录/);assert.doesNotMatch(restored,/role="alert"| open/);assert.match(restored,/抱歉，目前不允许你登录/);
console.log('LOGIN NOTICE PASS: sanitized IPC, account persistence, original/historical labels and escaped visible alert; no debugger hooks remain.');
