'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{create}=require('../src/books-source-dispatcher');
const connectionId='a'.repeat(64),grant={enabled:true,connectionId,revision:'consent-1'};
function fixture(overrides={}){let clockId=0;const timers=new Map(),delivered=[];const rows=Array.from({length:7},(_,i)=>({id:String(i).padStart(64,'0'),connectionId,state:'pending'}));const worker=create({authorize:async()=>grant,list:async()=>rows,deliver:async id=>{delivered.push(id);rows.find(r=>r.id===id).state='received';},setTimer:(fn,delay)=>{timers.set(++clockId,{fn,delay});return clockId;},clearTimer:id=>timers.delete(id),...overrides});return {worker,timers,delivered,rows};}
test('dispatcher defaults stopped, bounds each pass and ignores other connections',async()=>{
 const f=fixture();assert.equal(f.timers.size,0);await f.worker.runOnce();assert.equal(f.delivered.length,0);
 f.rows.push({id:'f'.repeat(64),connectionId:'b'.repeat(64),state:'pending'});f.worker.start();assert.equal(f.timers.size,1);
 const firstTimer=[...f.timers.entries()][0];f.timers.delete(firstTimer[0]);firstTimer[1].fn();
 await Promise.all([f.worker.runOnce(),f.worker.runOnce()]);assert.equal(f.delivered.length,5);assert.equal(f.timers.size,1);assert.equal([...f.timers.values()][0].delay,60000);
 await f.worker.runOnce();assert.equal(f.delivered.length,7);await f.worker.stop();assert.equal(f.timers.size,0);assert.equal(f.worker.status().state,'stopped');
});
test('consent changes during a pass stop subsequent deliveries',async()=>{
 let checks=0;const f=fixture({authorize:async()=>++checks<=2?grant:{...grant,revision:'new-consent'}});f.worker.start();await f.worker.runOnce();assert.equal(f.delivered.length,1);assert.equal(f.worker.status().state,'authorization_changed');await f.worker.stop();
 const disabled=fixture({authorize:async()=>null,list:async()=>{throw Error('Must not list');}});disabled.worker.start();await disabled.worker.runOnce();assert.equal(disabled.worker.status().state,'awaiting_opt_in');assert.equal(disabled.worker.status().failures,0);await disabled.worker.stop();
});
test('stop waits for started delivery and prevents the next original',async()=>{
 let release,entered;const started=new Promise(r=>entered=r),sent=[];const f=fixture({deliver:async id=>{sent.push(id);entered();await new Promise(r=>release=r);}});f.worker.start();const pass=f.worker.runOnce();await started;let stopped=false;const stopping=f.worker.stop().then(()=>{stopped=true;});await Promise.resolve();assert.equal(stopped,false);assert.throws(()=>f.worker.start(),/Wait/);release();await Promise.all([pass,stopping]);assert.equal(sent.length,1);assert.equal(f.timers.size,0);assert.equal(f.worker.status().state,'stopped');
});
test('failed delivery retains original and backs off without overlapping retries',async()=>{
 let bad=true,sent=[];const f=fixture({deliver:async id=>{sent.push(id);if(bad)throw Error('Lost response');}});f.worker.start();for(let i=0;i<6;i++)await f.worker.runOnce();assert.equal(new Set(sent).size,1);assert.equal([...f.timers.values()][0].delay,900000);assert.equal(f.worker.status().failures,6);
 bad=false;await f.worker.runOnce();assert.equal([...f.timers.values()][0].delay,60000);assert.equal(f.worker.status().failures,0);await f.worker.stop();
});
test('disable while authorization is pending prevents any send',async()=>{
 let release;const f=fixture({authorize:()=>new Promise(r=>release=r)});f.worker.start();const pass=f.worker.runOnce();await Promise.resolve();const stopped=f.worker.stop();release(grant);await Promise.all([pass,stopped]);assert.equal(f.delivered.length,0);assert.equal(f.timers.size,0);
});
