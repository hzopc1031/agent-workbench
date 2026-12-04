import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { schedulerHttp } from '../src/scheduler-http.mjs';
for (const preview of [false, true]) test('single listener routes scheduler traffic, preview='+preview, async t=>{
  let handle; const calls=[];
  const server=createServer((q,s)=>handle(q,s));
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(r=>{server.close(r);server.closeAllConnections();}));
  const base='http://127.0.0.1:'+server.address().port+'/scheduler';
  handle=schedulerHttp(base,{async handle(req){
    calls.push({url:req.url,body:await req.text(),auth:req.headers.get('authorization')});
    return req.url.endsWith('/c/test') ? new Response(null,{status:303,headers:{location:'/c/test'}}) : Response.json({ok:true});
  }},preview);
  assert.equal((await fetch(base+'/healthz')).status,200);
  const r=await fetch(base+'/v1/events?x=1',{method:'POST',headers:{Authorization:'Bearer fixture'},body:'payload'});
  assert.equal(r.status,preview?405:200);
  if(!preview){
    assert.match(calls.at(-1).url,/\/v1\/events\?x=1$/);
    assert.equal(calls.at(-1).body,'payload');assert.equal(calls.at(-1).auth,'Bearer fixture');
    assert.equal((await fetch(base+'/c/test',{redirect:'manual'})).headers.get('location'),'/scheduler/c/test');
  }
  const count=calls.length;
  assert.equal((await fetch(base+'/healthz',{headers:{origin:'https://example.org'}})).status,403);
  assert.equal((await fetch(base+'/healthz',{headers:{'x-forwarded-for':'127.0.0.1'}})).status,403);
  assert.equal(calls.length,count);
});
