// Verify the existing dedicated Chrome before associating a stable workbench ID.
import {parseArgs} from 'node:util';
import {readConfig} from '../src/l1-config.mjs';
import {sharedXRoute} from '../src/x-shared-routes.mjs';
import {withSharedXBrowser} from '../src/x-shared-browser.mjs';
import {connectXAccount,resolveXRecord,accountId} from '../src/x-accounts.mjs';
import {reportL1Progress} from '../src/l1-progress.mjs';
try{
 const {values:a}=parseArgs({options:{'route-key':{type:'string'},'account-id':{type:'string'}}});
 const id=accountId(a['account-id']),route=sharedXRoute(a['route-key']),config=readConfig();
 const {db}=await import('../src/db.mjs');const row=resolveXRecord(db,config,id);
 if(row.handle&&row.handle.toLowerCase()!==route.handle.toLowerCase())throw Error('已绑定账户不能更换账号');
 reportL1Progress('checking_login');
 await withSharedXBrowser(route,async()=>connectXAccount(db,config,id,route.key,route.handle,route));
 reportL1Progress('identity_confirmed');console.log(`已接入现有专用Chrome：@${route.handle}；未重新登录，原窗口保留`);
}catch(e){console.error('接入失败：'+e.message);process.exitCode=1;}
