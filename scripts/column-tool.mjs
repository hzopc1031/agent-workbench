import { deliverColumn } from '../src/maitian-column.mjs';
import { githubDailySubmission } from '../src/github-daily.mjs';
import { runXReplyRound } from '../.local/editorial/reply-round.mjs';
import { readFile } from 'node:fs/promises';
try {
  const chunks = [];
  for await (const part of process.stdin) chunks.push(part);
  const { protocol, tool, inputs, runId, placement, skillText } = JSON.parse(Buffer.concat(chunks));
  if (protocol !== 1 || !['editorial.deliver', 'editorial.github-daily', 'editorial.x-reply-round'].includes(tool)) throw Error('栏目插件请求无效');
  // Earlier desktop hosts have no placement field; their calls are preview-only.
  const result = tool === 'editorial.x-reply-round' ? await runXReplyRound({ placement, runId, skillText,
    config:JSON.parse(await readFile(new URL('../.local/x-reply-round.json', import.meta.url), 'utf8')) })
    : tool === 'editorial.github-daily' ? await githubDailySubmission({ at: placement?.schedule?.at, placement })
    : !placement ? { text: '预览，未投递。\n\n' + String(inputs?.submission?.content ?? ''), fields:{ state:'preview',postId:'',reviewText:'',reviewKey:'' } }
      : await deliverColumn({ inputs,runId,placement });
  console.log(JSON.stringify({ ok:true,...result }));
} catch (e) { console.log(JSON.stringify({ ok:false,error:{message:e.message} })); process.exitCode=1; }
