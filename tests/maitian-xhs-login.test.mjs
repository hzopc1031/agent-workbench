import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createPrepService } from '../maitian/src/publish-prep.mjs';
import { createPostService } from '../maitian/src/publish-posts.mjs';
import { statusLabel } from '../maitian/src/prep-status.mjs';
import { xhsAiProfile } from '../maitian/src/prep-window.mjs';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'maitian-xhs-login-'));
  const db = new DatabaseSync(':memory:');
  t.after(() => { db.close(); fs.rmSync(home,{recursive:true,force:true}); });
  const script = path.join(home,'xhs-publish','scripts','xhs.mjs');
  fs.mkdirSync(path.dirname(script),{recursive:true});
  fs.writeFileSync(script,"// offline fixture: opts['keep-browser']");
  const image = path.join(home,'image.png');
  fs.writeFileSync(image,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6WQAAAABJRU5ErkJggg==','base64'));
  const actor = {runtime:'codex',sessionId:'xhs-login-test'};
  const input = {title:'缓存实测',content:'旧正文',images:[image]};
  let child, args;
  const spawnChild = (_binary,jobArgs) => {
    args=jobArgs;
    child=new EventEmitter();
    child.stdout=new EventEmitter();
    child.stderr=new EventEmitter();
    return child;
  };
  const setup = () => {
    const prep=createPrepService({db,home,root:home,config:{},env:{MAITIAN_LOCAL_SKILLS:home,PUBLISH_SKILL_DATA:path.join(home,'profiles')},spawnChild});
    const posts=createPostService({db,home,config:{},prep});
    return {prep,posts};
  };
  const finish = (result,code=0) => {
    child.stdout.emit('data',JSON.stringify(result));
    child.emit('close',code);
  };
  const create = ({posts}) => {
    const post=posts.create(input,actor,{column:'AI实战详解',scheduledAt:new Date(Date.now()+60_000).toISOString()});
    const prepId=posts.check(post.id,'xhs',actor).post.editions.xhs.preparationId;
    finish({ok:true,offlineOnly:true});
    return {post,prepId};
  };
  return {home,db,actor,input,setup,create,finish,args:()=>args};
}

const loginCleanupFailure={ok:false,platform:'xiaohongshu',command:'post',
  code:'BROWSER_FAILED',operationCode:'LOGIN_REQUIRED',message:'浏览器关闭失败'};

test('小红书登录失败保留原编号，改稿后重新检查，草稿调用无提交开关', t => {
  const f=fixture(t), {prep,posts}=f.setup(), {post,prepId}=f.create({posts});
  posts.fill(post.id,'xhs',f.actor,'publish');
  f.finish(loginCleanupFailure,6);
  const failed=prep.get(prepId);
  assert.equal(failed.state,'login_required');
  assert.equal(statusLabel(failed.state),'待登录 · 未提交');
  assert.equal(failed.evidence.submitted,false);
  assert.equal(failed.failureEvidence.cleanupFailed,true);
  assert.match(failed.error,/需要登录/);
  const previousFile=prep.jobFile(prepId);
  const original=posts.update(post.id,'xhs',{...f.input,title:'修正版',content:'新正文'},f.actor);
  assert.equal(original.editions.xhs.preparationId,prepId);
  assert.equal(original.editions.xhs.needsPreparation,true);
  assert.equal(JSON.parse(fs.readFileSync(previousFile,'utf8')).content,'旧正文');
  assert.throws(()=>posts.fill(post.id,'xhs',f.actor,'draft'),/先检查/);
  posts.check(post.id,'xhs',f.actor);
  assert.equal(JSON.parse(fs.readFileSync(prep.jobFile(prepId),'utf8')).content,'新正文');
  f.finish({ok:true,offlineOnly:true});
  posts.fill(post.id,'xhs',f.actor,'draft');
  assert.equal(f.args().includes('--submit'),false);
  assert.equal(JSON.parse(fs.readFileSync(prep.jobFile(prepId),'utf8')).submit,false);
  assert.equal(prep.get(prepId).operations[1].failureEvidence.skillCode,'LOGIN_REQUIRED');
});

test('仅对账能匹配旧运行的登录回执，其他未知结果继续锁定', t => {
  const f=fixture(t), current=f.setup();
  const start=new Date('2026-12-18T02:26:38Z');
  const end=new Date('2026-12-18T02:26:43Z');
  const save=f.db.prepare('UPDATE publish_preparations SET record=? WHERE id=?');
  const row=(result,mtime=start,kind='publish',elapsedEnd=end)=>{
    const item=current.prep.create({platform:'xhs',...f.input,content:String(Math.random())});
    Object.assign(item,{state:'unknown',kind,operations:[{kind,state:'unknown',
      startedAt:start.toISOString(),finishedAt:elapsedEnd.toISOString()}]});
    save.run(JSON.stringify(item),item.id);
    const receipt=path.join(path.dirname(current.prep.jobFile(item.id)),'receipt.json');
    fs.writeFileSync(receipt,JSON.stringify(result));
    fs.utimesSync(receipt,mtime,mtime);
    return item.id;
  };
  const matched=row(loginCleanupFailure);
  const stale=row(loginCleanupFailure,new Date(start.valueOf()-60_000));
  const unknown=row({...loginCleanupFailure,operationCode:'PUBLISH_FAILED'});
  const clicked=row({...loginCleanupFailure,submissionAttempted:true});
  const storageFailure={ok:false,platform:'xiaohongshu',command:'post',code:'USAGE',
    message:`UNKNOWN: unknown error, mkdir '${path.join(f.home,'profiles')}'`,promotionPreflight:{ready:true,phase:'final'}};
  const mount=row(storageFailure,start,'draft',new Date(start.valueOf()+160));
  const lateMount=row(storageFailure,start,'draft');
  const {prep}=f.setup();
  assert.equal(prep.get(matched).state,'login_required');
  assert.equal(prep.get(matched).operations[0].state,'unknown');
  assert.equal(prep.get(matched).operations[0].reconciledState,'login_required');
  assert.equal(fs.existsSync(path.join(path.dirname(prep.jobFile(matched)),`receipt-before-upload-${start.valueOf()}.json`)),true);
  assert.equal(prep.get(mount).state,'blocked_before_upload');
  for(const id of [stale,unknown,clicked,lateMount]){
    assert.equal(prep.get(id).state,'unknown');
    assert.throws(()=>prep.start(id,'draft'),/禁止直接重跑/);
  }
});

test('小红书浏览器连接的结构化前置失败不冒充登录或提交失败', t => {
  const f=fixture(t), {prep,posts}=f.setup(), {post,prepId}=f.create({posts});
  posts.fill(post.id,'xhs',f.actor,'draft');
  f.finish({ok:false,platform:'xiaohongshu',command:'post',code:'BROWSER_FAILED',
    stage:'before_upload',submissionAttempted:false,submitted:false,message:'专用窗口无法连接'},6);
  const failed=prep.get(prepId);
  assert.equal(failed.state,'blocked_before_upload');
  assert.equal(failed.evidence.submitted,false);
  assert.match(failed.error,/专用窗口无法连接/);
});

test('麦田窗口核验调用技能的 AI 账号目录解析并传递本地配置', async t => {
  const f=fixture(t);
  const util=path.join(f.home,'xhs-publish','scripts','lib','util.mjs');
  fs.mkdirSync(path.dirname(util),{recursive:true});
  fs.writeFileSync(util,`
import path from 'node:path';
export function readAccounts() { return { ai:'configured-ai', house:'configured-house' }; }
export function resolveAccount(config, alias) { return config[alias]; }
export function profileDir(account, env) { return path.join(env.PUBLISH_SKILL_DATA,account,'chrome-profile'); }
`);
  const result=await xhsAiProfile({MAITIAN_LOCAL_SKILLS:f.home,PUBLISH_SKILL_DATA:f.home});
  assert.equal(result,path.join(f.home,'configured-ai','chrome-profile'));
});
