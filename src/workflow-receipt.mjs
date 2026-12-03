import { studioTool } from './studio-tool-catalog.mjs';
import { runPluginTool } from './tool-plugin-host.mjs';
import { randomUUID } from 'node:crypto';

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
  if (call.protocol!==1 || call.tool!==toolId || !old?.terminal || old.workflowId!==workflow.id || old.nodeId!==sink.id ||
    old.schedule?.rule!==schedule.rule || old.schedule?.at!==schedule.at || !call.runId) return null;
  const tool=lookup(toolId);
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
  return {text,failed:!!failed};
}
