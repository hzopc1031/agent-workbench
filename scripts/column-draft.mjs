import { readFileSync } from 'node:fs';
import { deliverColumn } from '../src/maitian-column.mjs';
import { studioTool } from '../src/studio-tool-catalog.mjs';
import { runPluginTool } from '../src/tool-plugin-host.mjs';

try {
  const at = process.argv[2];
  const policies = JSON.parse(readFileSync(new URL('../.local/maitian-columns.json', import.meta.url), 'utf8'));
  const standalone = Object.entries(policies).filter(([, policy]) => policy.standalone);
  if (standalone.length !== 1 || !at) throw Error('需要当前定时触发时间及唯一的独立栏目配置');
  const [[id, policy]] = standalone;
  if (policy.mode !== 'draft' || !policy.reviewOrigin) throw Error('独立栏目须配置为仅存草稿并交审');
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const submission = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
  const schedule = { at, rule: policy.rule };
  const runId = id + ':' + at;
  const draft = await deliverColumn({ inputs: {submission, decision:'approved'}, runId, policies,
    placement: {workflowId:id, nodeId:policy.nodeId, terminal:true, schedule} });
  const { reviewText, reviewKey } = draft.fields;
  if (draft.fields.state !== 'awaiting-user-review' || !reviewText || !reviewKey) throw Error('未核实本篇 X 草稿');
  try {
    const notice = await runPluginTool({tool:studioTool('clawbot.notify'), runId, placement:{schedule},
      inputs:{text:reviewText, dedupeKey:reviewKey}});
    console.log(JSON.stringify({draft, notice}));
  } catch (error) {
    console.log(JSON.stringify({draft, noticeError:error.message}));
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
