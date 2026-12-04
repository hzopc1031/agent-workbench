import { studioTool } from './studio-tool-catalog.mjs';
import { runPluginTool } from './tool-plugin-host.mjs';

// Keep both registered plugin permission checks. The saved delivery invocation
// contains the exact manuscript needed to reconcile an uncertain publication.
export async function githubDailyDelivery(options, lookup=studioTool, run=runPluginTool) {
  const {placement,runId,onInput} = options;
  if (!placement?.terminal) throw Error('热榜交付只能作为末端节点');
  const read=lookup('editorial.github-daily'), deliver=lookup('editorial.deliver');
  const report=await run({tool:read,inputs:{},placement,runId:runId+'/ranking'});
  if (report.fields?.decision!=='approved' || !report.fields?.submission) throw Error('热榜未返回经核验的原稿');
  return run({tool:deliver,inputs:{submission:report.fields.submission,decision:'approved'},placement,runId,onInput});
}
