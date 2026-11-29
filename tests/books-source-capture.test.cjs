'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{createHash}=require('node:crypto'),{create}=require('../src/books-source-capture');
const grant={capture:true,connectionId:'a'.repeat(64),revision:'capture-1'};
function record(value,total=10){const sourceId={kind:'string',value},sourceJson=JSON.stringify({sourceId,values:{sales_total:total}});return {sourceId,sourceJson,revision:createHash('sha256').update(sourceJson).digest('hex')};}
const page=(data,next_cursor=null)=>({schema:'posnic.sale-source-page.v1',data,meta:{count:data.length,next_cursor}});
function fixture(overrides={}){const originals=new Map(),reads=[];let rows=[record('A')];const worker=create({authorize:async()=>grant,readPage:async query=>{reads.push(query);return page(rows);},enqueue:async(r,g)=>{const key=JSON.stringify([g.connectionId,r.sourceId,r.revision]);originals.set(key,r);return {...r,connectionId:g.connectionId,state:'pending'};},...overrides});return {worker,originals,reads,setRows:value=>rows=value};}
test('capture requires separate opt-in, and rescan retains new revisions without replacing old originals',async()=>{
 const off=fixture({authorize:async()=>({enabled:true,connectionId:grant.connectionId,revision:grant.revision})});await off.worker.runOnce();assert.equal(off.reads.length,0);assert.equal(off.worker.status().state,'awaiting_opt_in');
 const f=fixture();await f.worker.runOnce();await f.worker.runOnce();assert.equal(f.originals.size,1);f.setRows([record('A',20),record('earlier insert')]);await f.worker.runOnce();assert.equal(f.originals.size,3);assert.equal(f.worker.status().scans,3);assert.ok(f.reads.every(r=>r.cursor===null));await f.worker.stop();
});
test('failed retention retries the same page and advances only after every original is confirmed',async()=>{
 const reads=[],saved=[];let fail=true;const f=fixture({readPage:async q=>{reads.push(q.cursor);return page([record('A'),record('B')],'bmV4dA');},enqueue:async(r,g)=>{if(r.sourceId.value==='B'&&fail)throw Error('Disk full');saved.push(r.sourceId.value);return {...r,connectionId:g.connectionId,state:'pending'};}});
 await f.worker.runOnce();assert.equal(f.worker.status().state,'needs_attention');fail=false;await f.worker.runOnce();await f.worker.runOnce();assert.deepEqual(reads,[null,null,'bmV4dA']);assert.deepEqual(saved,['A','A','B']);assert.equal(f.worker.status().state,'needs_attention');await f.worker.stop();
});
test('revocation while reading prevents retention and a new consent restarts from the beginning',async()=>{
 let current=grant;const reads=[];const f=fixture({authorize:async()=>current,readPage:async q=>{reads.push(q.cursor);current=null;return page([record('A')],'bmV4dA');}});await f.worker.runOnce();assert.equal(f.originals.size,0);assert.equal(f.worker.status().state,'authorization_changed');current={...grant,revision:'capture-2'};await f.worker.runOnce();assert.deepEqual(reads,[null,null]);await f.worker.stop();
});
test('stop drains one retention, prevents the next and overlapping passes share work',async()=>{
 let entered,release;const started=new Promise(r=>entered=r),saved=[];const f=fixture({readPage:async()=>page([record('A'),record('B')]),enqueue:async(r,g)=>{saved.push(r.sourceId.value);entered();await new Promise(resolve=>release=resolve);return {...r,connectionId:g.connectionId,state:'pending'};}});
 const first=f.worker.runOnce();assert.equal(f.worker.runOnce(),first);await started;let stopped=false;const stop=f.worker.stop().then(()=>stopped=true);await Promise.resolve();assert.equal(stopped,false);release();await Promise.all([first,stop]);assert.deepEqual(saved,['A']);assert.equal(f.worker.status().state,'stopped');await f.worker.runOnce();assert.deepEqual(saved,['A']);
});
test('invalid page or mismatched retained identity cannot advance the scan',async()=>{
 for(const bad of [page([record('A'),record('A')]),page([{...record('A'),sourceJson:'{}'}]),page([], 'bmV4dA'),page(Array.from({length:26},(_,i)=>record(String(i))))]){const f=fixture({readPage:async()=>bad});await f.worker.runOnce();assert.equal(f.originals.size,0);assert.equal(f.worker.status().state,'needs_attention');await f.worker.stop();}
 const f=fixture({enqueue:async(r)=>({...r,connectionId:'b'.repeat(64),state:'pending'})});await f.worker.runOnce();await f.worker.runOnce();assert.ok(f.reads.every(q=>q.cursor===null));assert.equal(f.worker.status().scans,0);await f.worker.stop();
});
