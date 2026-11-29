'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const create=require('../frontend/static/script/js/modules/js/sale-deletion-review');
const id='a'.repeat(24);
const saved={id,state:'release_pending',customer:'<img src=x onerror=alert(1)>',sales:[{id:'sale',reference:'INV-42'}],requestedAt:'2026-11-29T10:00:00.000Z',completedAt:'2026-11-29T10:01:00.000Z'};
function fixture(request,language='en'){
 const dom=new JSDOM('<main></main>'),container=dom.window.document.querySelector('main');let branch='one';
 const screen=create({container,request,currentScope:()=>({branch}),requestId:id,language:()=>language});
 return {dom,container,screen,switchBranch(){branch='two';}};
}
test('original result is rendered as text; refreshing sends only original GET',async()=>{
 const calls=[],f=fixture(async(...args)=>{calls.push(args);return {type:'success',data:saved};});
 await f.screen.load();assert.match(f.container.textContent,/customer still held/);assert.match(f.container.textContent,/INV-42/);assert.equal(f.container.querySelector('img'),null);
 await f.screen.load();assert.deepEqual(calls,[['GET','sale-deletions/'+id],['GET','sale-deletions/'+id]]);f.dom.window.close();
});
test('changed branch discards a late response',async()=>{
 let resolve;const f=fixture(()=>new Promise(r=>{resolve=r;}));const pending=f.screen.load();f.switchBranch();resolve({type:'success',data:saved});await pending;
 assert.doesNotMatch(f.container.textContent,/INV-42/);f.dom.window.close();
});
test('closing clears data and prevents late response from reopening',async()=>{
 let resolve;const f=fixture(()=>new Promise(r=>{resolve=r;}));const pending=f.screen.load();f.screen.close();resolve({type:'success',data:saved});await pending;
 assert.equal(f.container.textContent,'');f.dom.window.close();
});
test('failed refresh removes formerly verified details',async()=>{
 let fail=false;const f=fixture(async()=>{if(fail)throw Error('offline');return {type:'success',data:saved};});await f.screen.load();fail=true;await f.screen.load();
 assert.match(f.container.textContent,/Cannot verify/);assert.doesNotMatch(f.container.textContent,/INV-42/);f.dom.window.close();
});
for(const patch of [{id:'b'.repeat(24)},{state:'unexpected'},{completedAt:null},{sales:null}])test('unverified response cannot look completed '+JSON.stringify(patch),async()=>{
 const f=fixture(async()=>({type:'success',data:{...saved,...patch}}));await f.screen.load();assert.match(f.container.textContent,/Cannot verify/);assert.equal(f.container.querySelector('dl'),null);f.dom.window.close();
});
test('Arabic stopped result has correct direction and no mutation control',async()=>{
 const f=fixture(async()=>({type:'success',data:{...saved,state:'stopped',completedAt:null}}),'ar');await f.screen.load();assert.equal(f.container.firstElementChild.dir,'rtl');assert.match(f.container.textContent,/لم يبدأ الحذف/);assert.equal(f.container.querySelectorAll('button').length,1);f.dom.window.close();
});
test('double refresh cannot start a competing request',async()=>{
 let resolve,calls=0;const f=fixture(()=>{calls++;return new Promise(r=>{resolve=r;});});const pending=f.screen.load();await f.screen.load();assert.equal(calls,1);resolve({type:'success',data:saved});await pending;f.dom.window.close();
});

test('refresh after scope change clears old details without requesting another branch',async()=>{
 let calls=0;const f=fixture(async()=>{calls++;return {type:'success',data:saved};});await f.screen.load();f.switchBranch();await f.screen.load();
 assert.equal(f.container.textContent,'');assert.equal(calls,1);f.dom.window.close();
});
test('closed old screen cannot clear a replacement screen on late completion',async()=>{
 let resolve;const f=fixture(()=>new Promise(r=>{resolve=r;}));const pending=f.screen.load();f.screen.close();
 const replacement=f.dom.window.document.createElement('p');replacement.textContent='New screen';f.container.append(replacement);
 resolve({type:'success',data:saved});await pending;assert.equal(f.container.textContent,'New screen');f.dom.window.close();
});
