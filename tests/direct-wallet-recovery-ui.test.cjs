'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom');
const create=require('../frontend/static/script/js/modules/js/direct-wallet-recovery');
const instance='wallet-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',customer='b'.repeat(24);
function fixture(storage){const dom=new JSDOM('<main></main>',{url:'http://localhost'}),scope={server:'local',actorId:'cashier',branchId:'branch',customerId:customer},calls=[];let current=scope,reply=async()=>{throw Error('lost');};storage=storage||dom.window.localStorage;const options={container:dom.window.document.querySelector('main'),scope,currentScope:()=>current,storage,locks:{request:async(k,o,fn)=>fn()},uuid:()=>id,request:async(...args)=>{if(args[1].endsWith('/context'))return {type:'success',data:{customerId:customer,serverInstance:instance}};calls.push(args);return reply(...args);}};let view=create(options);return {dom,scope,calls,storage,get view(){return view;},reply(fn){reply=fn;},switch(){current={...scope,branchId:'other'};},reopen(){view.close();view=create(options);view.reopen();},close(){view.close();dom.window.close();}};}
const input={id:customer,amount:'50',type:'in'};
test('lost response persists original, reopen checks only, missing retry keeps ID and amount',async()=>{
 const f=fixture();try{await f.view.submit('add',input);assert.equal(f.calls.length,1);assert.equal(f.calls[0][2].requestId,id);f.reopen();assert.equal(f.calls.length,1);
 f.reply(async()=>({type:'success',data:{id,customerId:customer,state:'missing',operation:null,serverInstance:instance}}));await f.view.check();assert.equal(f.calls[1][0],'GET');
 f.reply(async()=>({type:'success',data:190}));f.dom.window.document.querySelector('[data-action=retry]').click();await new Promise(r=>setImmediate(r));assert.deepEqual(f.calls[2][2],f.calls[0][2]);
 await f.view.submit('add',{...input,amount:'99'});assert.equal(f.calls.length,3);assert.match(f.dom.window.document.body.textContent,/190/);f.reopen();assert.match(f.dom.window.document.body.textContent,/190/);
 }finally{f.close();}
});
test('storage failure prevents transmission',async()=>{const f=fixture({getItem:()=>null,setItem(){throw Error('full');}});try{await f.view.submit('add',input);assert.equal(f.calls.length,0);assert.match(f.dom.window.document.body.textContent,/could not be stored/);}finally{f.close();}});
test('held result exposes no retry and changed scope cannot clear original',async()=>{
 const f=fixture();try{await f.view.submit('add',input);f.reply(async()=>({type:'success',data:{id,customerId:customer,state:'review',operation:'add'}}));await f.view.check();assert.equal(f.dom.window.document.querySelector('[data-action=retry]'),null);const original=f.storage.getItem(f.storage.key(0));f.reply(async()=>{f.switch();return {type:'success',data:{id,customerId:customer,state:'saved',operation:'add',savedBalance:50}};});await f.view.check();assert.equal(f.storage.getItem(f.storage.key(0)),original);assert.equal(f.dom.window.document.querySelector('main').textContent,'');}finally{f.close();}
});
test('foreign saved result never clears original request',async()=>{const f=fixture();try{await f.view.submit('add',input);f.reply(async()=>({type:'success',data:{id:'other',customerId:customer,state:'saved',operation:'add',savedBalance:50}}));await f.view.check();assert.match(f.dom.window.document.body.textContent,/Check the saved result/);assert.ok(f.storage.length);}finally{f.close();}});

test('actual deposit and removal handlers store IDs and preserve an uncertain original',async()=>{
 const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');const source=fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/modules/js/customers.js'),'utf8');
 const dom=new JSDOM('<main><form id="transaction_add_list_form"><input id="customerTransaction_id"></form><div id="customer_wallet_entry_panel"></div></main>',{url:'http://localhost'}),$=require('jquery')(dom.window);$('#customerTransaction_id').val(customer);
 const calls=[];let amount='50';const P={userACL:{customer:{write:true}},local:{get:key=>key==='userid'?'cashier':'branch'},i18n:{t:(_,fallback)=>fallback},getFormData:()=>({id:customer,amount,type:'in'}),alert(){},get(options,ok){ok({type:'success',data:{customerId:customer,serverInstance:instance}});},request(options,ok,fail){calls.push(options);fail(Error('lost'));},delete(options,ok,fail){calls.push(options);fail(Error('lost'));}};
 const context={document:dom.window.document,$,PosnicPro:P,currentHash:'customers/'+customer,API_URL:'http://local/',window:{createDirectWalletRecovery:options=>create({...options,storage:dom.window.localStorage,locks:{request:async(k,o,fn)=>fn()},uuid:()=>id})}};
 const a=source.indexOf('    openDirectWalletRecovery: function'),b=source.indexOf('\n    },',source.indexOf('    transaction: function',a))+7;
 P.customers=vm.runInNewContext('({'+source.slice(a,b)+'})',context);
 const c=source.indexOf('    removeTransactionDetails: function'),d=source.indexOf('\n    },',c)+7;P.transactiondetails=vm.runInNewContext('({'+source.slice(c,d)+'})',context);
 try{assert.equal(P.customers.transaction(),false);await new Promise(r=>setImmediate(r));assert.equal(calls.length,1);assert.equal(JSON.parse(calls[0].data).requestId,id);amount='99';P.customers.transaction();await new Promise(r=>setImmediate(r));assert.equal(calls.length,1);assert.match(dom.window.document.body.textContent,/50/);
 P.customers._directWalletRecovery.close();dom.window.localStorage.clear();P.transactiondetails.deleteConfirmation=true;P.transactiondetails.removeTransactionDetails('c'.repeat(24));await new Promise(r=>setImmediate(r));assert.equal(calls.length,2);assert.equal(calls[1].method,'DELETE');assert.equal(JSON.parse(calls[1].data).requestId,id);assert.equal(JSON.parse(calls[1].data).customer_id,customer);
 }finally{P.customers._directWalletRecovery?.close();dom.window.close();}
});

test('two views share one saved original under browser-style exclusive locking',async()=>{
 const dom=new JSDOM('<main id="one"></main><main id="two"></main>',{url:'http://localhost'}),scope={server:'local',actorId:'cashier',branchId:'branch',customerId:customer};let queue=Promise.resolve(),sent=0;
 const locks={request(k,o,fn){const task=queue.then(fn);queue=task.catch(()=>{});return task;}};
 const options={scope,currentScope:()=>scope,storage:dom.window.localStorage,locks,uuid:()=>id,request:async(method,url)=>{if(url.endsWith('/context'))return {type:'success',data:{customerId:customer,serverInstance:instance}};sent++;throw Error('lost');}};
 const one=create({...options,container:dom.window.document.getElementById('one')}),two=create({...options,container:dom.window.document.getElementById('two')});
 try{await Promise.all([one.submit('add',input),two.submit('add',{...input,amount:'99'})]);assert.equal(sent,1);assert.equal(JSON.parse(dom.window.localStorage.getItem(dom.window.localStorage.key(0))).body.amount,'50');}finally{one.close();two.close();dom.window.close();}
});

test('missing request on a replacement server stays held without a retry button',async()=>{
 const f=fixture();try{await f.view.submit('add',input);f.reply(async()=>({type:'success',data:{id,customerId:customer,state:'missing',operation:null,serverInstance:'wallet-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'}}));await f.view.check();assert.equal(f.dom.window.document.querySelector('[data-action=retry]'),null);assert.match(f.dom.window.document.body.textContent,/needs review/);assert.equal(f.calls.filter(c=>c[0]==='POST').length,1);}finally{f.close();}
});

test('changing API endpoint within the same browser cannot replace another saved original',async()=>{
 const f=fixture();let other;try{await f.view.submit('add',input);const scope={...f.scope,server:'another-port'};other=create({container:f.dom.window.document.querySelector('main'),scope,currentScope:()=>scope,storage:f.storage,locks:{request:async(k,o,fn)=>fn()},uuid:()=>id,request:async()=>{throw Error('Must not contact replacement server');}});await other.submit('add',input);assert.equal(f.storage.length,1);assert.match(f.dom.window.document.body.textContent,/could not be stored or verified/);}finally{other?.close();f.close();}
});
