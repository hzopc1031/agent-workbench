import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverTerminalReceipt } from '../src/workflow-receipt.mjs';
import { canonicalPostText } from '../src/maitian-public-reader.mjs';

test('核对同一轮末节点的原回执，保留前序输入输出',async()=>{
  const schedule={rule:'daily',at:'2026-06-01T08:00:00Z'},placement={workflowId:'w',nodeId:'b',terminal:true,schedule};
  const call={protocol:1,tool:'demo.send',runId:'a:b',inputs:{value:'稿件'},placement};
  const previous=[{id:'a',name:'写稿',state:'finished',input:'资料',output:'定稿'},
    {id:'b',name:'交稿',state:'failed',inputSent:true,input:JSON.stringify(call)}];
  const workflow={id:'w',graph:{nodes:[{id:'a',agentId:'x'},{id:'b',agentId:'y'}],edges:[{from:'a',to:'b'}]},
    agentNodes:[{id:'x'},{id:'y',execution:{toolId:call.tool}}]};
  const recorded=[], o={workflow,previous,schedule,onNode:v=>recorded.push(v),
    lookup:()=>({spec:{supportsReceiptReadback:true},sideEffect:'external-write'}),
    run:async value=>{assert.equal(value.placement.reconcileOnly,true);assert.deepEqual(value.inputs,call.inputs);return {text:'找到原编号',fields:{state:'published'}};}};
  assert.deepEqual(await recoverTerminalReceipt(o),{failed:false,text:'找到原编号'});
  assert.equal(recorded[0],previous[0]); assert.equal(recorded[1].state,'finished');
  assert.equal(await recoverTerminalReceipt({...o,schedule:{...schedule,at:'another'}}),null);
  assert.equal(await recoverTerminalReceipt({...o,lookup:()=>({spec:{}})}),null);
  assert.equal(await recoverTerminalReceipt({...o,run:async()=>({fields:{state:'not_attempted'}})}),null);

  workflow.graph.nodes.push({ id: 'notify', agentId: 'z', optional: true });
  workflow.graph.edges.push({ from: 'b', to: 'notify' });
  const ongoing = [{ id: 'notify', state: 'failed', output: '通知未发' }, ...previous];
  assert.deepEqual(await recoverTerminalReceipt({ ...o, previous: ongoing }), { failed: false, text: '找到原编号' });
  assert.ok(recorded.includes(ongoing[0]));
  assert.deepEqual(await recoverTerminalReceipt(o), { failed: false, text: '找到原编号' });
});
test('草稿回执恢复后将同一篇链接交给已绑定的通知节点',async()=>{
  const schedule={rule:'daily',at:'2026-06-01T08:00:00Z'};
  const call={protocol:1,tool:'editorial.deliver',runId:'a:d',inputs:{},
    placement:{workflowId:'w',nodeId:'d',terminal:true,schedule}};
  const draft={id:'d',agentId:'draft'};
  const notification={id:'n',agentId:'notice',optional:true};
  const workflow={id:'w',graph:{nodes:[draft,notification],edges:[{
    from:'d',to:'n',bindings:[{output:'reviewText',input:'text'},{output:'reviewKey',input:'dedupeKey'}],
    require:[{field:'state',equals:'awaiting-user-review'}]
  }]},agentNodes:[{id:'draft',execution:{toolId:'editorial.deliver'}},{id:'notice',execution:{toolId:'clawbot.notify'}}]};
  const result=await recoverTerminalReceipt({workflow,schedule,
    previous:[{id:'d',state:'failed',inputSent:true,input:JSON.stringify(call)}],onNode:()=>{},
    lookup:id=>({id,spec:{supportsReceiptReadback:true},sideEffect:'external-write'}),
    run:async ({tool,inputs})=>{
      if(tool.id==='editorial.deliver') return {text:'找到同一草稿',fields:{
        state:'awaiting-user-review',reviewText:'草稿链接',reviewKey:'x-draft:one'}};
      assert.equal(tool.id,'clawbot.notify');
      assert.deepEqual(inputs,{text:'草稿链接',dedupeKey:'x-draft:one'});
      return {text:'链接已入队'};
    }});
  assert.deepEqual(result,{failed:false,text:'找到同一草稿\n\n链接已入队'});
});
test('只复原真实外链，不忽略正文、空行或偷偷替换的链接', async()=>{
  const destination='https://example.org/news', href='https://t.co/abc';
  const tokens=[{t:'正文\n'},{href},{t:'\n\n结论'}], expected='正文\n'+destination+'\n\n结论';
  assert.equal((await canonicalPostText(tokens,expected,async()=>destination)).text,expected);
  await assert.rejects(canonicalPostText(tokens,expected,async()=>'https://example.org/other'),/目标/);
  await assert.rejects(canonicalPostText(tokens,expected.replace('结论','结语'),async()=>destination),/全文/);
  await assert.rejects(canonicalPostText(tokens,expected.replace('\n\n','\n'),async()=>destination),/全文/);
});
