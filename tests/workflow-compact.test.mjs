import test from 'node:test';
import assert from 'node:assert/strict';
import { runStudioWorkflow } from '../src/studio-runner.mjs';
import { githubDailyDelivery } from '../src/workflow-github-delivery.mjs';
import { recoverTerminalReceipt } from '../src/workflow-receipt.mjs';
const evidence={posts:[],drafts:[],account:'example'};
const submission={title:'示例一',titleCandidates:['示例一','示例二','示例三'],content:'示例一\n正文 https://example.org',sourceUrls:['https://example.org'],author:'作者',format:'post',images:[],reviewOnly:true};
const workflow={id:'w',graph:{nodes:[{id:'writer',agentId:'a',researchDraft:true},{id:'review',agentId:'b'}],edges:[{from:'writer',to:'review',bindings:[{output:'output',input:'draftPackage'}]}]},agentNodes:[{id:'a',execution:{inputs:[]}},{id:'b',execution:{inputs:['draftPackage']}}]};
test('研究写稿只读一次历史，一次模型调用；审稿获得同稿、核源材料及原始查重记录',async()=>{
  let reads=0;const calls=[];
  const r=await runStudioWorkflow({workflow,directoryFor:()=>'',readHistory:async()=>{reads++;return {fields:{evidence}}},execute:async o=>{
    calls.push(o.placement.nodeId);
    if(o.agent.id==='a'){assert.ok(o.prompt.includes(JSON.stringify(evidence)));return {text:'一手原文',fields:{submission}}}
    assert.deepEqual(o.inputs.draftPackage,{submission,sourceBrief:'一手原文',xHistory:evidence});return {text:'核对完成'};
  }});assert.equal(r.failed,false);assert.equal(reads,1);assert.deepEqual(calls,['writer','review']);
});
test('无查重证据、没有合格选题或稿件不是仅存草稿，都不会继续',async()=>{
  for(const how of ['no-history','no-topic','not-draft']){
    const calls=[];const r=await runStudioWorkflow({workflow,directoryFor:()=>'',readHistory:async()=>({fields:how==='no-history'?{}:{evidence}}),execute:async o=>{
      calls.push(o.agent.id);return how==='no-topic'?{text:'无合格选题',stop:true}:{text:'稿件',fields:{submission:{...submission,reviewOnly:false}}};
    }});assert.deepEqual(calls,how==='no-history'?[]:['a']);assert.equal(r.failed,how!=='no-topic');
  }
});
test('热榜合并节点复用已登记的工具和原稿，未核准时不投递',async()=>{
  for(const decision of ['approved','nothing']){
    const calls=[];const placement={workflowId:'w',nodeId:'d',terminal:true};
    const p=githubDailyDelivery({placement,runId:'r'},id=>({id}),async o=>{calls.push(o.tool.id);assert.equal(o.placement,placement);
      if(o.tool.id==='editorial.github-daily')return {fields:{submission,decision}};
      assert.equal(o.inputs.submission,submission);return {text:'预览',fields:{state:'preview'}};
    });if(decision==='approved'){assert.equal((await p).fields.state,'preview');assert.equal(calls.length,2)}
    else{await assert.rejects(p);assert.equal(calls.length,1)}
  }
});
test('合并热榜节点出现未知回执时只核对原稿，不重新读榜或发布',async()=>{
  const schedule={rule:'daily',at:'2026-12-01T04:30:00Z'},placement={workflowId:'w',nodeId:'d',terminal:true,schedule};
  const call={protocol:1,tool:'editorial.deliver',inputs:{submission,decision:'approved'},runId:'r:d',placement};
  const r=await recoverTerminalReceipt({workflow:{id:'w',graph:{nodes:[{id:'d',agentId:'x'}],edges:[]},agentNodes:[{id:'x',execution:{toolId:'workbench.github-daily-delivery'}}]},
    previous:[{id:'d',state:'failed',inputSent:true,input:JSON.stringify(call)}],schedule,onNode:()=>{},lookup:id=>({id,spec:{supportsReceiptReadback:true},sideEffect:'external-write'}),
    run:async o=>{assert.equal(o.tool.id,'editorial.deliver');assert.ok(o.placement.reconcileOnly);assert.deepEqual(o.inputs,call.inputs);return {text:'原帖已核实',fields:{state:'published'}}}});
  assert.equal(r.failed,false);
});
test('研究与写稿分开的流程：研究节点只读取 X 历史、只交研究字段，不要求草稿',async()=>{
  const names=['material','sourceUrls','keyDetails','boundaries','work','dedup'];
  const material=Object.fromEntries(names.map((name,i)=>[name,'研究'+i]));
  const split={id:'s',graph:{nodes:[{id:'source',agentId:'a',researchDraft:true},{id:'write',agentId:'b'}],
    edges:[{from:'source',to:'write',bindings:names.map(name=>({output:name,input:name}))}]},
    agentNodes:[{id:'a',execution:{inputs:[]}},{id:'b',execution:{textOnly:true,inputs:names}}]};
  let reads=0;const calls=[];
  const r=await runStudioWorkflow({workflow:split,directoryFor:()=>'',readHistory:async()=>{reads++;return {fields:{evidence}}},
    execute:async o=>{calls.push(o.agent.id);
      if(o.agent.id==='a'){assert.ok(o.prompt.includes(JSON.stringify(evidence)));assert.doesNotMatch(o.prompt,/fields\.submission/);return {text:'研究材料',fields:material}}
      assert.deepEqual(o.inputs,material);return {text:'成稿',fields:{submission}};}});
  assert.equal(reads,1);assert.deepEqual(calls,['a','b']);assert.equal(r.failed,false);
});
