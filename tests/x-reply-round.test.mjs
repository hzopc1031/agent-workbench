import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { formatXReplyRound, runXReplyRound } from '../src/x-reply-round.mjs';

const keys = ['news','leaders','practice'];
const ids = ['2128180097371021401','2128180097371021402','2128180097371021403'];
const groups = Object.fromEntries(keys.map((key,index)=>[key,[{id:ids[index],author:key}]]));
const selection = keys.map((category,index)=>({category,id:ids[index],draft:'这个做法在低延迟场景也适用吗？'}));
const tick = { rule:'每小时回复候选', at:'2026-12-03T10:00:00Z' };
const placement = { workflowId:'my-agent', nodeId:'my-agent', schedule:tick };

test('一条微信只放新闻、人物、干货各一条，原帖 ID 与拟回复都可读回', () => {
  const { message } = formatXReplyRound(groups,selection);
  const lines = message.split('\n');
  assert.equal(lines.length,7);
  assert.match(lines[1],/^AI 新闻 /);
  assert.match(lines[3],/^人物动态 /);
  assert.match(lines[5],/^实用干货 /);
  for (const [index, line] of [lines[2],lines[4],lines[6]].entries()) {
    const link = new URL(line);
    assert.equal(link.origin + link.pathname,'https://x.com/intent/tweet');
    assert.equal(link.searchParams.get('in_reply_to'),ids[index]);
    assert.equal(link.searchParams.get('text'),selection[index].draft);
  }
  assert.equal(formatXReplyRound(groups,selection.slice(0,2)),null);
  assert.equal(formatXReplyRound(groups,[{...selection[0],id:ids[2]},...selection.slice(1)]),null);
  assert.equal(formatXReplyRound(groups,[{...selection[0],draft:'消息'.repeat(60)},...selection.slice(1)]),null);
});

test('定时同一小时只进一次微信队列，手动预览和缺类都不发送', async t=>{
  const root=mkdtempSync(path.join(tmpdir(),'x-reply-round-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const config={enabled:true,agentId:placement.workflowId,rule:tick.rule,queries:{news:'news',leaders:'leaders',practice:'practice'},
    database:path.join(root,'rounds.sqlite')};
  const calls=[];
  const options={ config,placement,skillText:'按具体细节接话',now:()=>Date.parse(tick.at),ready:async()=>true, collect:async ({excluded})=>{
    if (excluded.size) assert.deepEqual([...excluded],ids);
    return groups;
  },choose:async (_groups,_config,skillText)=>{
    assert.equal(skillText,'按具体细节接话');
    return selection;
  },notify:async ({message},binding)=>{
    assert.equal(binding.schedule.rule,tick.rule);
    calls.push(message);
    return {state:'queued',noticeId:'awb-1'};
  } };
  assert.equal((await runXReplyRound({...options,placement:undefined})).fields.state,'preview');
  assert.equal((await runXReplyRound({...options,ready:async()=>false})).fields.state,'nothing');
  assert.equal((await runXReplyRound({...options,collect:async()=>({...groups,news:[]})})).fields.state,'nothing');
  assert.equal((await runXReplyRound(options)).fields.noticeId,'awb-1');
  assert.equal((await runXReplyRound(options)).fields.noticeId,'awb-1');
  const next = { ...placement, schedule:{...tick,at:'2026-12-03T11:00:00Z'} };
  assert.equal((await runXReplyRound({...options,placement:next,now:()=>Date.parse(next.schedule.at),
    collect:async ({excluded})=>{
      assert.deepEqual([...excluded],ids);
      return Object.fromEntries(keys.map(key=>[key,groups[key].filter(post=>!excluded.has(post.id))]));
    }})).fields.state,'nothing');
  assert.equal(calls.length,1);
  await assert.rejects(runXReplyRound({...options,placement:{...placement,workflowId:'other'}}),/未核实/);
});
