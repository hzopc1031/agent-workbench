import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { formatXReplyRound, runXReplyRound } from '../src/x-reply-round.mjs';
import { shortXLink } from '../src/x-links.mjs';

const keys = ['news','leaders','practice'];
const ids = ['2128180097371021401','2128180097371021402','2128180097371021403'];
const groups = Object.fromEntries(keys.map((key,index)=>[key,[{id:ids[index],author:key}]]));
const selection = keys.map((category,index)=>({category,id:ids[index],draft:'这个做法在低延迟场景也适用吗？'}));
const tick = { rule:'每小时回复候选', at:'2026-12-03T10:00:00Z' };
const placement = { workflowId:'my-agent', nodeId:'my-agent', schedule:tick };
const shortener = made => async url => { made.push(url); return 'https://is.gd/s' + made.length; };

test('一条微信只放三栏各一条：原帖和预填回复都换成短链', async () => {
  const made = [];
  const { ids: selected, message } = await formatXReplyRound(groups, selection, shortener(made));
  assert.deepEqual(selected, ids);
  const lines = message.split('\n');
  assert.equal(lines.length, 10);
  for (const [index, at] of [[0, 2], [1, 5], [2, 8]]) {
    assert.match(lines[at - 1], new RegExp('^' + { news:'AI 新闻', leaders:'人物动态', practice:'实用干货' }[keys[index]] + ' · @'));
    assert.equal(lines[at], '原帖 https://is.gd/s' + (index * 2 + 1));
    assert.equal(lines[at + 1], '回复 https://is.gd/s' + (index * 2 + 2));
    assert.equal(made[index * 2], `https://x.com/${keys[index]}/status/${ids[index]}`);
    const reply = new URL(made[index * 2 + 1]);
    assert.equal(reply.origin + reply.pathname, 'https://x.com/intent/tweet');
    assert.equal(reply.searchParams.get('in_reply_to'), ids[index]);
    assert.equal(reply.searchParams.get('text'), selection[index].draft);
  }
  assert.equal(await formatXReplyRound(groups, [{ ...selection[0], id: ids[2] }, ...selection.slice(1)], shortener([])), null);
  assert.equal(await formatXReplyRound(groups, [{ ...selection[0], draft: '消息'.repeat(60) }, ...selection.slice(1)], shortener([])), null);
});

test('缺一栏就只发另外两栏，单栏也可以', async () => {
  const two = await formatXReplyRound(groups, selection.slice(0, 2), shortener([]));
  assert.deepEqual(two.ids, ids.slice(0, 2));
  assert.equal(two.message.split('\n').length, 7);
  assert.match(two.message, /^AI 新闻 · @news$/m);
  assert.doesNotMatch(two.message, /实用干货/);
  const one = await formatXReplyRound({ practice: groups.practice }, [selection[2]], shortener([]));
  assert.deepEqual(one.ids, [ids[2]]);
  assert.equal(one.message.split('\n').length, 4);
  assert.equal(await formatXReplyRound(groups, [], shortener([])), null);
  assert.equal(await formatXReplyRound(groups, [selection[0], { ...selection[0] }], shortener([])), null);
});

test('短链只接受 is.gd 返回的短地址', async () => {
  const asked = [];
  const short = await shortXLink('https://x.com/a/status/1', { request: async url => { asked.push(url); return new Response('https://is.gd/abc123\n'); } });
  assert.equal(short, 'https://is.gd/abc123');
  assert.equal(asked[0], 'https://is.gd/create.php?format=simple&url=' + encodeURIComponent('https://x.com/a/status/1'));
  await assert.rejects(shortXLink('https://x.com/a/status/1', { request: async () => new Response('Error: blocked') }), /短链/);
  await assert.rejects(shortXLink('https://x.com/a/status/1', { request: async () => new Response('https://evil.example/x') }), /短链/);
  await assert.rejects(shortXLink('https://x.com/a/status/1', { request: async () => new Response('', { status: 500 }) }), /短链/);
});

test('指定中文的两栏只收中文原帖，人物栏可保留英文', async () => {
  const mixed = Object.fromEntries(keys.map((key, index)=>[key, [{ ...groups[key][0],
    language:index === 1 ? 'en' : 'zh-CN' }]]));
  mixed.news.unshift({ id:'2128180097371021404', author:'english', language:'en' });
  const options = {
    config:{ queries:{news:'news',leaders:'leaders',practice:'practice'}, chineseOriginals:['news','practice'] },
    collect:async ({queries})=>{
      assert.deepEqual(queries,{news:'news lang:zh',leaders:'leaders',practice:'practice lang:zh'});
      return mixed;
    },
    choose:async candidates=>selection.filter(entry=>candidates[entry.category]?.some(post=>post.id===entry.id)),
    short:shortener([])
  };
  assert.equal((await runXReplyRound(options)).fields.state,'preview');
  mixed.practice[0].language='en';
  const two=await runXReplyRound(options);
  assert.equal(two.fields.state,'preview');
  assert.match(two.text,/本轮缺：实用干货/);
  assert.doesNotMatch(two.text,/实用干货 · @/);
  mixed.news = mixed.news.map(post=>({ ...post, language:'en' }));
  const one=await runXReplyRound(options);
  assert.equal(one.fields.state,'preview');
  assert.match(one.text,/人物动态 · @leaders/);
  assert.doesNotMatch(one.text,/AI 新闻 · @/);
});

test('定时同一小时只进一次微信队列；缺一栏照发，三栏都空才不发', async t=>{
  const root=mkdtempSync(path.join(tmpdir(),'x-reply-round-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const config={enabled:true,agentId:placement.workflowId,rule:tick.rule,queries:{news:'news',leaders:'leaders',practice:'practice'},
    database:path.join(root,'rounds.sqlite')};
  const calls=[];
  const options={ config,placement,skillText:'按具体细节接话',now:()=>Date.parse(tick.at),ready:async()=>true,short:async url=>'https://is.gd/'+url.length, collect:async ({excluded})=>{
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
  const partial=await runXReplyRound({...options,collect:async()=>({...groups,news:[]})});
  assert.equal(partial.fields.noticeId,'awb-1');
  assert.match(partial.text,/本轮缺：AI 新闻/);
  assert.doesNotMatch(calls[0],/AI 新闻 · @/);
  assert.equal(calls.length,1);
  assert.equal((await runXReplyRound(options)).fields.noticeId,'awb-1');
  assert.equal((await runXReplyRound(options)).fields.noticeId,'awb-1');
  assert.equal(calls.length,1);
  const next = { ...placement, schedule:{...tick,at:'2026-12-03T11:00:00Z'} };
  const second = await runXReplyRound({...options,placement:next,now:()=>Date.parse(next.schedule.at),
    collect:async ({excluded})=>{
      assert.deepEqual([...excluded],[ids[1],ids[2]]);
      return Object.fromEntries(keys.map(key=>[key,groups[key].filter(post=>!excluded.has(post.id))]));
    }});
  assert.equal(second.fields.state,'queued');
  assert.equal(calls.length,2);
  assert.match(calls[1],/AI 新闻 · @news/);
  assert.doesNotMatch(calls[1],/人物动态|实用干货/);
  await assert.rejects(runXReplyRound({...options,placement:{...placement,workflowId:'other'}}),/未核实/);
});
