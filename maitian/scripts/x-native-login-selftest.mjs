// No Chrome/network/production configuration. Exercise manual confirmation and
// browser preservation, then strict identity verification after user closure.
import assert from 'node:assert/strict';import {EventEmitter} from 'node:events';
import {nativeLoginX,nativeXArgs,verifyNativeSession} from '../src/x-native-login.mjs';
const settings={binary:'fixture-chrome',profile:'D:/fixture/chrome-profile-l1-x-aaaaaaaaaaaaaaaaaaaaaaaa',port:9497};
const config={_xAccountRoute:{handle:null},l1:{x:{proxy:'http://127.0.0.1:12334'}}};
const args=nativeXArgs(config,settings);assert.equal(args.at(-1),'https://x.com/home');assert.ok(args.includes('--proxy-server=http://127.0.0.1:12334'));assert.ok(!args.some(a=>/remote-debugging|enable-automation|load-extension/.test(a)));
const control=()=>Object.assign(new EventEmitter(),{connected:true});
let open=false,queries=0,launches=0,verifications=0;const c=control(),stages=[];
const handle=await nativeLoginX(config,{settings,control:c,query:async()=>{queries++;return open?[{pid:123,native:true}]:[];},launch:(binary,argv,options)=>{launches++;assert.deepEqual(argv,args);assert.equal(options.detached,true);open=true;const child=new EventEmitter();child.unref=()=>{};child.kill=()=>assert.fail('Never kill native Chrome');return child;},wait:async()=>{},verify:async()=>{assert.equal(open,false);verifications++;return 'NewUser';},report:stage=>{stages.push(stage);if(stage==='native_login')queueMicrotask(()=>c.emit('message',{type:'l1:confirm-login'}));if(stage==='native_close_required'){assert.equal(verifications,0);open=false;queueMicrotask(()=>c.emit('message',{type:'l1:confirm-login'}));}}});
assert.equal(handle,'NewUser');assert.equal(launches,1);assert.equal(verifications,1);assert.deepEqual(stages,['native_login','native_close_required','checking_login']);assert.equal(queries,4);assert.equal(c.listenerCount('message'),0);
const cancel=control();let keptOpen=true;
await assert.rejects(nativeLoginX(config,{settings,control:cancel,showWindow:async()=>{},query:async()=>[{pid:123,native:true}],launch:()=>assert.fail('Reuse native window without opening/navigating'),verify:()=>assert.fail('Never verify before explicit confirmation'),report:s=>{if(s==='native_login')queueMicrotask(()=>cancel.emit('message',{type:'l1:cancel-login'}));}}),/取消登录确认/);assert.equal(keptOpen,true);
await assert.rejects(nativeLoginX(config,{settings,control:control(),query:async()=>[{pid:123,native:false}],launch:()=>assert.fail('Do not reuse old controlled browser')}),/上一轮受控浏览器/);
const gone=control();await assert.rejects(nativeLoginX(config,{settings,control:gone,showWindow:async()=>{},query:async()=>[{pid:123,native:true}],report:s=>{if(s==='native_login')queueMicrotask(()=>gone.emit('disconnect'));}}),/断开/);
const page=(identity)=>({goto:async u=>assert.equal(u,'https://x.com/home'),evaluate:async fn=>fn.name==='visibleXIdentity'?identity:null});
assert.equal(await verifyNativeSession({},null,()=>{},{withBrowser:async(c,fn)=>fn(page({handle:'@SukiCode',url:'https://x.com/home',login:false}))}),'SukiCode');
await assert.rejects(verifyNativeSession({},'Expected',()=>{},{withBrowser:async(c,fn)=>fn(page({handle:'Other',url:'https://x.com/home',login:false}))}),/不符/);
await assert.rejects(verifyNativeSession({},null,()=>{},{withBrowser:async(c,fn)=>fn(page({handle:null,url:'https://x.com/i/flow/login',login:true}))}),/没有确认登录/);
console.log('NATIVE LOGIN PASS: ordinary Chrome args, zero authentication control, explicit confirmation, close-required guard, native reuse, stop/disconnect preserves browser, old controlled window rejected, strict /home identity only after closure. Offline only.');
