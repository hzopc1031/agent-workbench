import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {openStore} from '../src/store.mjs';
import {zcodeAccount} from '../src/zcode-account.mjs';

test('login badge survives restart only for the same CLI and unchanged local credential file',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'zcode-status-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'test.sqlite'),program='test.cjs',region='bigmodel',verifiedAt=new Date().toISOString();
  const state=(r,p=program,stamp='marker')=>zcodeAccount(p,r,{phase:'idle'},()=>stamp);
  assert.equal(state(null).status,'unverified');
  const store=openStore(file);
  store.saveZcodeReceipt({program,region,verifiedAt,stamp:'marker',user:'not persisted',url:'not persisted'});store.close();
  const reopened=openStore(file);const r=reopened.zcodeReceipt();reopened.close();
  assert.deepEqual(r,{program,region,verifiedAt,stamp:'marker'});
  assert.deepEqual(state(r),{status:'confirmed',region,verifiedAt});
  assert.equal(state(r,'other.cjs').status,'unverified');
  assert.equal(state(r,program,'changed').status,'unverified');
  assert.equal(state(r,program,null).status,'unverified');
  assert.deepEqual(zcodeAccount(program,r,{phase:'waiting',region:'zai'}),{status:'pending',region:'zai'});
});
