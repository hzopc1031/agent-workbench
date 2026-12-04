import { studioTool } from './studio-tool-catalog.mjs';
import { runPluginTool } from './tool-plugin-host.mjs';
import { randomUUID } from 'node:crypto';

async function recoverDraftNotice({workflow,sink,checked,schedule,onNode,lookup,run}) {
  if (checked.fields?.state !== 'awaiting-user-review') return '';
  const {reviewText,reviewKey}=checked.fields;
  if (!reviewText || !reviewKey) return '';
  const node=workflow.graph.nodes.find(node=>node.optional &&
    workflow.agentNodes.find(agent=>agent.id===node.agentId)?.execution?.toolId==='clawbot.notify');
  if (!node) return '';
  const incoming=workflow.graph.edges.filter(edge=>edge.to===node.id);
  if (incoming.length!==1 || incoming[0].from!==sink.id ||
    !incoming[0].bindings?.some(binding=>binding.output==='reviewText' && binding.input==='text') ||
    !incoming[0].bindings?.some(binding=>binding.output==='reviewKey' && binding.input==='dedupeKey') ||
    incoming[0].require?.some(({field,equals})=>!checked.fields[field] ||
      (equals!==undefined && String(checked.fields[field])!==equals))) return '';
  const previous={...node,output:'',finishedAt:new Date().toISOString()};
  try {
    const result=await run({tool:lookup('clawbot.notify'),inputs:{text:reviewText,dedupeKey:reviewKey},
      runId:'draft-notice-'+randomUUID(),placement:{schedule}});
    onNode({...previous,state:'finished',output:result.text,fields:result.fields});
    return result.text;
  } catch (error) {
    onNode({...previous,state:'failed',output:error.message});
    return '微信通知未入队：'+error.message;
  }
}

// On native retry, only read back an already-invoked terminal plugin.
// The original upstream products and CLI invocations remain visible in the canvas.
export async function recoverTerminalReceipt({ workflow, previous, schedule, onNode, lookup=studioTool, run=runPluginTool }) {
  if (!schedule?.at || !previous?.length) return null;
  const {nodes,edges}=workflow.graph;
  const required = new Set(nodes.filter(node => !node.optional).map(node => node.id));
  const sinks = nodes.filter(node => required.has(node.id) && !edges.some(edge => edge.from === node.id && required.has(edge.to)));
  if (sinks.length !== 1 || [...required].some(id => !previous.some(stage => stage.id === id)) ||
      previous.some(stage => !nodes.some(node => node.id === stage.id))) return null;
  const sink=sinks[0], last=previous.find(p=>p.id===sink.id), parents=previous.filter(p=>p.id!==sink.id);
  if (last.state !== 'failed' || !last.inputSent ||
      parents.some(p => required.has(p.id) && (p.state !== 'finished' || p.stop))) return null;
  const toolId=workflow.agentNodes.find(n=>n.id===sink.agentId)?.execution?.toolId;
  if (!toolId) return null;
  let call; try { call=JSON.parse(last.input); } catch { return null; }
  const old=call.placement;
  const deliveryTool=toolId==='workbench.github-daily-delivery'?'editorial.deliver':toolId;
  if (call.protocol!==1 || call.tool!==deliveryTool || !old?.terminal || old.workflowId!==workflow.id || old.nodeId!==sink.id ||
    old.schedule?.rule!==schedule.rule || old.schedule?.at!==schedule.at || !call.runId) return null;
  const tool=lookup(deliveryTool);
  if (!tool.spec?.supportsReceiptReadback || tool.sideEffect!=='external-write') return null;
  let checked,failed,invocation;
  try {
    checked=await run({ tool,inputs:call.inputs,runId:'readback-'+randomUUID(),placement:{...old,reconcileOnly:true},
      onInput:value=>{invocation=value;} });
    if (checked.fields?.state==='not_attempted') return null;
  } catch (e) { failed=e; }
  for (const p of parents) onNode(p);
  const text=failed?'核对原回执未完成：'+failed.message:checked.text;
  onNode({...last,state:failed?'failed':'finished',output:text,finishedAt:new Date().toISOString(),
    ...(invocation&&{invocation}),...(checked?.fields&&{fields:checked.fields})});
  const notice=failed?'':await recoverDraftNotice({workflow,sink,checked,schedule,onNode,lookup,run});
  return {text:notice?text+'\n\n'+notice:text,failed:!!failed};
}
