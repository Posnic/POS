'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync('frontend/static/script/js/modules/js/kot-workspace.js', 'utf8');
function setup(overrides = {}) {
  const dom = new JSDOM('<div id="kot_table_details"><div class="kot-item"><button class="kot-modify-btn" data-sale-id="sale"></button><button class="kot-serve-all"></button></div></div>', {url:'https://shop.invalid',runScripts:'outside-only'});
  const w = dom.window;
  w.$ = require('jquery')(w);
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
  const calls = [];
  w.PosnicPro = {escapeHtml: s => s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),i18n:{t:(_,s)=>s},local:{get:()=> 'branch'},alert:(_type,message)=>calls.push({error:message}),kot:{editLine:line=>({...line}),currentTableNumber:'6',loadTableDetails:()=>{},loadTables:()=>{}}, ...overrides};
  for (const method of ['get','post','put']) if (!w.PosnicPro[method]) w.PosnicPro[method] = (options,done) => {calls.push({method,...options,body:typeof options.data==='string'?JSON.parse(options.data):options.data});done({type:'success',data:{}});};
  w.eval(source);
  return {dom,w,calls,app:w.PosnicPro.kotWorkspace};
}
const flush = () => new Promise(resolve=>setImmediate(resolve));
test('individual serving uses the exact KOT round line and absolute quantity; held items fire separately',async()=>{
  const {dom,w,calls,app}=setup();
  app.mount({_id:'sale',restaurant_details:{rounds:[{items:[{id:'c0i0',name:'Tea',quantity:2,served:1,remaining:1},{id:'c1i0',name:'Tea',quantity:3,served:0,remaining:3,held:true}]}]}});
  const buttons=[...w.document.querySelectorAll('.kot-workspace-line button')];
  buttons[0].click();buttons[0].click();await flush();
  assert.equal(calls.length,1);assert.deepEqual(calls[0].body.items,[{id:'c0i0',quantity:2}]);
  buttons[1].click();await flush();assert.equal(calls[1].url,'sales/fireKitchenItems');assert.deepEqual(calls[1].body.items,['c1i0']);
  dom.window.close();
});
test('table summary follows exact dish lines and removes stale warnings on refresh',()=>{
  const {dom,w,app}=setup();
  const parent=w.document.querySelector('.kot-item');
  parent.insertAdjacentHTML('afterbegin','<div data-dish-line="a"></div><div data-dish-line="b"></div>');
  const sale={_id:'sale',items:[{line_id:'b',item_name:'Tea',allergies:['milk']},{line_id:'a',item_name:'Tea'}]};
  app.mount(sale);app.mount(sale);
  assert.equal(parent.querySelectorAll('[data-dish-line] bdi').length,1);
  assert.equal(parent.querySelector('[data-dish-line="b"] bdi').textContent,'milk');
  sale.items.push({line_id:'b',item_name:'Tea'});
  app.mount(sale);
  assert.equal(parent.querySelector('[data-dish-line] .kot-workspace-allergy'),null);
  dom.window.close();
});
test('progress separates allergy tags from preparation and omits unused space',()=>{
  const {dom,w,app}=setup();
  const line={id:'a',name:'Tea',quantity:1,served:0,remaining:1};
  app.mount({_id:'sale',restaurant_details:{rounds:[{items:[
    {...line,note:'Warm',allergies:['milk','<img>'],allergy_note:'بدون مكسرات'}, {...line,id:'b'}
  ]}]}});
  const [first,plain]=w.document.querySelectorAll('.kot-workspace-line');
  assert.equal(first.querySelector('small').textContent,'Warm');
  assert.deepEqual([...first.querySelectorAll('.kot-workspace-allergy bdi')].map(el=>el.textContent),['milk','<img>','بدون مكسرات']);
  assert.equal(first.querySelector('img'),null);
  assert.equal(plain.querySelector('.kot-workspace-allergy,small'),null);
  dom.window.close();
});
test('notes preserve line identity, modifiers, allergies, prices and observed revision',async()=>{
  const sale={_id:'sale',updated_date:'2026-10-05T06:00:00Z',items:[{line_id:'line-one',item_name:'Tea <img src=x>',price:10,modifiers:[{id:'sugar'}],allergies:['milk'],item_quantity:2}],extra_discount:5,extra_discount_type:'percent'};
  const {dom,w,calls,app}=setup({get:(_o,done)=>done({type:'success',data:sale})});
  await app.notes('sale');
  assert.equal(w.document.querySelector('dialog img'),null);
  assert.equal(w.document.querySelector('dialog .kot-workspace-allergy bdi').textContent,'milk');
  assert.equal(w.document.querySelector('[name=allergy0]').value,'');
  w.document.querySelector('[name=note0]').value='No sugar';
  w.document.querySelector('form').dispatchEvent(new w.Event('submit',{cancelable:true}));await flush();
  const saved=calls[0].body;assert.equal(saved.seen_at,sale.updated_date);assert.equal(saved.items[0].line_id,'line-one');assert.deepEqual(saved.items[0].allergies,['milk']);assert.equal(saved.items[0].item_description,'No sugar');assert.equal(saved.extra_discount,5);assert.equal('person_count' in saved,false);
  dom.window.close();
});
test('payment controls remain absent when collection is not enabled',async()=>{
  const {dom,w,app}=setup();w.CaptainPayments={available:async()=>false};
  app.mount({_id:'sale',table_number:'6'});await flush();
  assert.doesNotMatch(w.document.body.textContent,/Split payment|Collect payment/);dom.window.close();
});
test('a failed service request retains controls and surfaces the server error',async()=>{
  const {dom,w,calls,app}=setup({post:(_o,done)=>done({type:'error',message:'Order changed'})});
  app.mount({_id:'sale',restaurant_details:{rounds:[{items:[{id:'c0i0',name:'Tea',quantity:1,served:0,remaining:1}]}]}});
  const button=w.document.querySelector('.kot-workspace-line button');button.click();await flush();assert.equal(button.disabled,false);assert.equal(calls[0].error,'Order changed');dom.window.close();
});

test('a table move retries the same durable request after an uncertain completion',async()=>{
  const moves=[];let attempts=0;
  const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url.includes('tables')?{tables:[{id:'destination',tableorder_value:'7',status:'available'}]}:{_id:'sale',person_count:5,dine_type:'Dine-in'}}),post:(o,done,fail)=>{
    moves.push({url:o.url,body:JSON.parse(o.data)});
    if(o.url.endsWith('/complete') && attempts++===0)fail({responseJSON:{message:'Connection interrupted'}});else done({type:'success',data:{}});
  }});
  await app.move('sale');w.document.querySelector('[name=table]').value='destination';
  const submit=()=>w.document.querySelector('form').dispatchEvent(new w.Event('submit',{cancelable:true}));
  submit();await flush();assert.equal(w.localStorage.length,1);assert.match(w.document.querySelector('[role=alert]').textContent,/Connection interrupted/);
  submit();await flush();assert.equal(moves.length,3);assert.equal(moves[0].body.request_id,moves[2].body.request_id);assert.equal(moves[0].body.guests,5);assert.equal(w.localStorage.length,0);dom.window.close();
});

test('transfer is read-only until the reviewed amounts are confirmed',async()=>{
  const requests=[];
  const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url.includes('tables')?{canMerge:true,tables:[{id:'destination',tableorder_value:'7',status:'available'}]}:{_id:'sale',restaurant_details:{rounds:[{items:[{id:'c0i0',name:'Tea',quantity:2,served:0}]}]}}}),post:(o,done)=>{
    requests.push({url:o.url,body:JSON.parse(o.data)});
    if(o.url.endsWith('/complete'))return done({state:'completed',sourceId:'sale',destinationId:'other',requestId:JSON.parse(o.data).requestId});
    done({type:'success',data:{sourceId:'sale',revision:'a'.repeat(64),totalMinor:2000,currencySymbol:'₹',currencyDigits:2,source:{totalMinor:1000},destination:{totalMinor:1000}}});
  }});
  await app.transfer('sale');
  const button=w.document.querySelector('[type=submit]');
  const quantity=w.document.querySelector('[name=qty0]');
  assert.equal(button.disabled,true);
  quantity.value='1';quantity.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(button.disabled,true);
  const table=w.document.querySelector('[name=table]');
  table.value='destination';table.dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(button.disabled,false);
  const submit=()=>w.document.querySelector('form').dispatchEvent(new w.Event('submit',{cancelable:true}));
  submit();await flush();assert.equal(requests.length,1);assert.ok(requests[0].url.endsWith('/preview'));assert.equal(w.localStorage.length,0);
  assert.match(w.document.querySelector('dialog').textContent,/₹10\.00/);
  submit();await flush();assert.ok(requests[1].url.endsWith('/complete'));assert.equal(requests[1].body.revision,'a'.repeat(64));assert.deepEqual(requests[1].body.items,[{id:'c0i0',quantity:1,servedQuantity:0}]);assert.equal(w.localStorage.length,0);dom.window.close();
});

test('merge registers a legacy custom source in the current branch only after Save',async()=>{
 const writes=[];
 const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url.includes('tables')?{canMerge:true,tables:[{id:'dest',tableorder_value:'T1',orders:[{id:'target',paid:false}]}]}:{_id:'source',table_number:'66',person_count:6,dine_type:'Dine-in'}}),post:(o,done)=>{writes.push({url:o.url,body:JSON.parse(o.data)});done({type:'success',data:{}});}});
 await app.move('source',true);assert.equal(writes.length,0);w.document.querySelector('[name=table]').value='dest';w.document.querySelector('[name=table]').dispatchEvent(new w.Event('change'));w.document.querySelector('form').dispatchEvent(new w.Event('submit',{cancelable:true}));await flush();
 assert.equal(writes[0].url,'captain/v1/tables/temporary');assert.deepEqual(writes[0].body,{branchId:'branch',tableorder_value:'66'});assert.equal(writes[1].url,'captain/v1/tables/merge/prepare');assert.equal(writes[1].body.targetOrderId,'target');assert.equal(writes[2].url,'captain/v1/tables/move/complete');dom.window.close();
});

test('move offers custom destination when floor is full and retries the same resolved table',async()=>{
 const writes=[];let fail=true;
 const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url.includes('tables')?{tables:[{id:'src',tableorder_value:'66',status:'occupied'}]}:{_id:'source',table_number:'66',person_count:2}}),post:(o,done,bad)=>{writes.push({url:o.url,body:JSON.parse(o.data)});if(o.url.endsWith('/complete')&&fail)bad({responseJSON:{message:'Offline'}});else done({type:'success',data:o.url.endsWith('/temporary')?{id:'custom-id'}:{}});}});
 await app.move('source');assert.equal(w.document.querySelector('select').value,'custom');assert.equal(writes.length,0);w.document.querySelector('[name=customTable]').value='a12';const submit=()=>w.document.querySelector('form').dispatchEvent(new w.Event('submit',{cancelable:true}));submit();await flush();assert.equal(writes[0].body.tableorder_value,'A12');assert.equal(writes[1].body.primaryId,'custom-id');fail=false;submit();await flush();assert.equal(writes.filter(x=>x.url.endsWith('/temporary')).length,1);assert.equal(writes[2].body.request_id,writes[3].body.request_id);dom.window.close();
});

test('merge shows source and destination and includes unregistered custom orders without writes before confirmation',async()=>{
 const writes=[];
 const source={_id:'source',table_number:'66',person_count:2,dine_type:'Dine-in',items:[{item_quantity:7}]};
 const target={_id:'target',table_number:'33',person_count:3,dine_type:'Dine-in',items:[{item_quantity:1}]};
 const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url==='sales'?{list:[source,target],total:2}:o.url.includes('tables')?{canMerge:true,tables:[]}:source}),post:(o,done)=>{writes.push({url:o.url,body:JSON.parse(o.data)});done({type:'success',data:{id:'registered'}});}});
 await app.move('source',true);
 assert.match(w.document.querySelector('.kot-merge-source').textContent,/Table 66.*2 Guests.*7 Items/);
 assert.equal(w.document.querySelector('[type=submit]').disabled,true);
 const select=w.document.querySelector('select');select.value='legacy:target';select.dispatchEvent(new w.Event('change'));
 assert.match(w.document.querySelector('.kot-merge-preview').textContent,/Table 33.*3 Guests.*1 Items/);
 assert.equal(w.document.querySelector('[type=submit]').textContent,'Merge tables · \u206833\u2069');
 assert.equal(writes.length,0);
 w.document.querySelector('form').dispatchEvent(new w.Event('submit',{cancelable:true}));await flush();
 assert.equal(writes[0].body.tableorder_value,'33');assert.equal(writes[2].body.targetOrderId,'target');assert.equal(writes[2].body.primaryId,'registered');dom.window.close();
});

test('restricted merge never loads other bills or opens a picker',async t=>{
 const reads=[];
 const {dom,w,app,calls}=setup({get:(o,done)=>{
   reads.push(o.url);
   done({type:'success',data:o.url.includes('tables')?{canMerge:false,tables:[]}:{_id:'source'}});
 }});
 t.after(()=>dom.window.close());
 await assert.rejects(app.move('source',true),/permission/i);
 assert.deepEqual(reads,['sales/source','captain/v1/tables']);
 assert.equal(w.document.querySelector('dialog'),null);
 assert.equal(calls.length,0);
});
test('ticket identifiers stay isolated and cannot create markup in a merge preview',async t=>{
 const source={_id:'source',table_number:'66',sales_id:'K-<em>831</em>'};
 const target={_id:'target',table_number:'33',sales_id:'K-913'};
 const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url==='sales'?
   {list:[source,target],total:2}:o.url.includes('tables')?{canMerge:true,tables:[]}:source})});
 t.after(()=>dom.window.close());
 await app.move('source',true);
 const select=w.document.querySelector('select');
 select.value='legacy:target';
 select.dispatchEvent(new w.Event('change'));
 assert.equal(w.document.querySelector('.kot-merge-source em'),null);
 assert.equal(w.document.querySelector('.kot-merge-source small bdi').textContent,source.sales_id);
 assert.equal(w.document.querySelector('.kot-merge-preview small bdi').textContent,target.sales_id);
});
test('merge empty state explains missing destinations and cannot submit',async()=>{
 const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url==='sales'?{list:[]}:o.url.includes('tables')?{canMerge:true,tables:[]}:{_id:'source',table_number:'66'}})});
 await app.move('source',true);assert.match(w.document.querySelector('dialog').textContent,/No other open table orders/);assert.equal(w.document.querySelector('[type=submit]').disabled,true);dom.window.close();
});

test('saved merge can be retried when the target no longer appears in the current choices',async()=>{
 const {dom,w,calls,app}=setup({get:(o,done)=>done({type:'success',data:o.url==='sales'?{list:[]}:o.url.includes('tables')?{canMerge:true,tables:[]}:{_id:'source',table_number:'66'}})});
 const intent={request_id:'same-request',orderId:'source',primaryId:'destination',tableIds:['destination'],targetOrderId:'target'};
 w.localStorage.setItem('posnic.kot.merge:https://shop.invalid:branch:source',JSON.stringify(intent));
 await app.move('source',true);assert.equal(w.document.querySelector('[type=submit]').disabled,false);
 w.document.querySelector('form').dispatchEvent(new w.Event('submit',{cancelable:true}));await flush();
 assert.equal(calls[0].body.request_id,'same-request');assert.equal(calls[0].body.targetOrderId,'target');dom.window.close();
});

test('compact transfer bounds quantities, reviews direction and supports editing before confirmation',async()=>{
 const requests=[];
 const sale={_id:'sale',table_number:'66',restaurant_details:{rounds:[{items:[{id:'c0i0',name:'Tea',quantity:2,served:1}]}]}};
 const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url.includes('tables')?{canMerge:true,tables:[{id:'destination',tableorder_value:'33',status:'available'}]}:sale}),post:(o,done)=>{requests.push({url:o.url,body:JSON.parse(o.data)});done({type:'success',data:{sourceId:'sale',revision:'a'.repeat(64),totalMinor:2000,currencySymbol:'₹',currencyDigits:2,source:{totalMinor:1000},destination:{totalMinor:1000}}});}});
 await app.transfer('sale');assert.equal(w.document.querySelector('.kot-action-context').textContent,'Table 66');
 const plus=w.document.querySelector('[data-step="0:1"]');plus.click();plus.click();plus.click();
 assert.equal(w.document.querySelector('[name=qty0]').value,'2');assert.equal(w.document.querySelector('[name=served0]').value,'1');
 const destination=w.document.querySelector('[name=table]');
 destination.value='destination';
 destination.dispatchEvent(new w.Event('change',{bubbles:true}));
 assert.equal(w.document.querySelector('[type=submit]').disabled,false);
 w.document.querySelector('form').dispatchEvent(new w.Event('submit',{cancelable:true}));await flush();
 assert.match(w.document.querySelector('.kot-transfer-direction').textContent,/Table 66.*Table 33/);
 assert.match(w.document.querySelector('.kot-transfer-review').textContent,/2 × Tea/);
 const back=[...w.document.querySelectorAll('footer button')].find(b=>b.textContent==='Back');back.click();
 assert.equal(w.document.querySelector('[name=qty0]').value,'2');assert.equal(w.document.querySelector('[name=table]').value,'destination');
 assert.equal(requests.length,1);assert.ok(requests[0].url.endsWith('/preview'));assert.equal(w.localStorage.length,0);dom.window.close();
});

test('an incomplete or mismatched transfer preview never arms confirmation on retry',async t=>{
 const requests=[];
 const sale={_id:'sale',table_number:'66',restaurant_details:{rounds:[{items:[{id:'tea',name:'Tea',quantity:2}]}]}};
 const valid={sourceId:'sale',revision:'a'.repeat(64),currencySymbol:'₹',currencyDigits:2,
   totalMinor:6000,source:{totalMinor:3000},destination:{totalMinor:3000}};
 const attempts=[{destination:null},{sourceId:'other'},{revision:''},{totalMinor:7000},
   {currencyDigits:99},{source:{totalMinor:NaN}},{destination:{totalMinor:-1}},{}];
 const {dom,w,app}=setup({
   get:(o,done)=>done({type:'success',data:o.url.includes('tables')?
     {canMerge:true,tables:[{id:'to',tableorder_value:'33',status:'available'}]}:sale}),
   post:(o,done)=>{requests.push(o.url);done({type:'success',data:{...valid,...attempts.shift()}});}
 });
 t.after(()=>dom.window.close());
 await app.transfer('sale');
 const q=s=>w.document.querySelector(s);
 q('[name=table]').value='to';q('[data-step="0:1"]').click();
 const count=attempts.length;
 for(let i=1;i<=count;i++){
   q('[type=submit]').click();await flush();
   assert.equal(requests.length,i);
   assert.ok(requests.every(url=>url.endsWith('/preview')));
   assert.equal(w.localStorage.length,0);
   if(attempts.length){
     assert.equal(q('[name=qty0]').value,'1');
     assert.equal(q('[role=alert]').textContent,'Please retry');
     assert.equal(q('.kot-transfer-totals'),null);
   }
 }
 assert.match(q('.kot-transfer-totals').textContent,/₹30.00/);
});
test('transfer review isolates table labels and keeps exact minor units and destination guests',async t=>{
 const sale={_id:'sale',table_number:'66',restaurant_details:{rounds:[{items:[{id:'tea',name:'Tea',quantity:2}]}]}};
 const preview={sourceId:'sale',revision:'b'.repeat(64),currencySymbol:'د.ك ',currencyDigits:3,
   totalMinor:Number.MAX_SAFE_INTEGER,source:{totalMinor:Number.MAX_SAFE_INTEGER-1},destination:{totalMinor:1}};
 const {dom,w,app}=setup({
   get:(o,done)=>done({type:'success',data:o.url.includes('tables')?
     {canMerge:true,tables:[{id:'to',tableorder_value:'شرق <em>12</em>',status:'available'}]}:sale}),
   post:(o,done)=>done(preview)
 });
 t.after(()=>dom.window.close());
 await app.transfer('sale');
 const q=s=>w.document.querySelector(s);
 q('[name=table]').value='to';q('[name=guests]').value='3';q('[data-step="0:1"]').click();
 q('[type=submit]').click();await flush();
 assert.equal(q('.kot-transfer-direction em'),null);
 assert.match(q('.kot-transfer-direction').textContent,/شرق <em>12<\/em>.*Guests3/);
 assert.deepEqual([...w.document.querySelectorAll('.kot-transfer-totals bdi')].map(n=>n.textContent),
   ['د.ك 9007199254740.990','د.ك 0.001']);
});
test('uncertain item transfer keeps its saved intent and cannot go back to change quantities',async()=>{
 const requests=[];let fail=true;
 const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url.includes('tables')?{canMerge:true,tables:[{id:'destination',tableorder_value:'33',status:'available'}]}:{_id:'sale',table_number:'66',restaurant_details:{rounds:[{items:[{id:'i',name:'Tea',quantity:1,served:0}]}]}}}),post:(o,done,bad)=>{requests.push({url:o.url,body:JSON.parse(o.data)});if(o.url.endsWith('/complete')&&fail)bad({responseJSON:{message:'Offline'}});
 else if(o.url.endsWith('/complete'))return done({state:'completed',sourceId:'sale',destinationId:'other',requestId:JSON.parse(o.data).requestId});
 else done({type:'success',data:{sourceId:'sale',revision:'a'.repeat(64),totalMinor:1000,currencySymbol:'₹',currencyDigits:2,source:{totalMinor:0},destination:{totalMinor:1000}}});}});
 await app.transfer('sale');w.document.querySelector('[name=table]').value='destination';w.document.querySelector('[data-step="0:1"]').click();
 const submit=()=>w.document.querySelector('form').dispatchEvent(new w.Event('submit',{cancelable:true}));submit();await flush();submit();await flush();
 const back=[...w.document.querySelectorAll('footer button')].find(b=>b.textContent==='Back');assert.equal(back.hidden,true);back.click();assert.equal(w.document.querySelector('[name=qty0]'),null);assert.equal(w.localStorage.length,1);
 assert.equal(w.document.activeElement.textContent,'Retry');
 assert.match(w.document.querySelector('[role=alert]').textContent,/Offline.*Retry the saved transfer/);
 fail=false;submit();await flush();assert.deepEqual(requests[1].body,requests[2].body);assert.equal(w.localStorage.length,0);dom.window.close();
});

test('a saved transfer stays intact on a mismatched reply, competing window or branch switch',async t=>{
 const sent=[];
 let branch='branch';
 const {dom,w,app}=setup({
   local:{get:k=>k==='branch_id_set'?branch:'user'},
   get:(o,done)=>done(o.url.includes('tables')?{canMerge:true,tables:[]}:{_id:'sale'}),
   post:(o,done)=>{
     sent.push(JSON.parse(o.data));
     done({state:'completed',requestId:'different',sourceId:'sale',destinationId:'other'});
   }
 });
 t.after(()=>dom.window.close());
 const key='posnic.kot.transfer:'+w.location.origin+':branch:sale';
 const saved=JSON.stringify({branchId:branch,orderId:'sale',requestId:'unchanged'});
 w.localStorage.setItem(key,saved);
 await app.transfer('sale');
 const click=async()=>{w.document.querySelector('[type=submit]').click();await flush();};
 await click();
 assert.equal(sent.length,1);
 assert.equal(w.localStorage.getItem(key),saved);
 assert.ok(w.document.querySelector('dialog').open);
 w.localStorage.setItem(key,'another-window');
 await click();
 assert.equal(sent.length,1);
 assert.equal(w.localStorage.getItem(key),'another-window');
 w.document.querySelector('dialog').close();
 w.localStorage.setItem(key,saved);
 await app.transfer('sale');
 branch='other';
 await click();
 assert.equal(sent.length,1);
 assert.equal(w.localStorage.getItem(key),saved);
 assert.equal(w.document.querySelector('dialog'),null);
});

test('transfer with no free destination explains the empty state and cannot submit',async()=>{
 const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url.includes('tables')?{canMerge:true,tables:[]}:{_id:'sale',table_number:'66'}})});
 await app.transfer('sale');assert.match(w.document.querySelector('dialog').textContent,/No available tables/);assert.equal(w.document.querySelector('[type=submit]').disabled,true);dom.window.close();
});

test('the offline dashboard previews exact shares using the same bill math as the API',async t=>{
 const scripts=require('../frontend/pages_css_js_map.json').dashboard.js;
 const asset='../api/src/utils/guest-bill-split.js';
 assert.ok(scripts.includes(asset));
 assert.ok(scripts.indexOf(asset)<scripts.indexOf('static/script/js/modules/js/kot-workspace.js'));
 const snapshot={guests:2,revision:'original',totalMinor:7101,currencyCode:'INR',currencyDigits:2,currencySymbol:'₹',
   lines:[{id:'a',quantity:2,name:'Tea',amountMinor:6000,components:[{key:'base',minor:6200},{key:'discount',minor:-200}]},
     {id:'b',quantity:1,name:'Coffee',amountMinor:1101,components:[{key:'base',minor:1000},{key:'tax',minor:101}]}]};
 const {w,app}=setup({get:(_,done)=>done(snapshot)});
 t.after(()=>w.close());
 for(const file of ['static/script/js/core/captain-money.js',asset])w.eval(fs.readFileSync('frontend/'+file,'utf8'));
 const opened=[];
 w.CaptainPayments={open:async(...args)=>opened.push(args)};
 await app.split('6');
 const q=s=>w.document.querySelector(s);
 const amounts=()=>[...w.document.querySelectorAll('[data-share-minor]')].map(e=>Number(e.dataset.shareMinor));
 assert.deepEqual(amounts(),[3551,3550]);
 const input=q('[name=guests]');
 input.value='20';input.dispatchEvent(new w.Event('input'));
 assert.equal(amounts().length,20);
 assert.equal(amounts().reduce((a,b)=>a+b,0),7101);
 input.value='';input.dispatchEvent(new w.Event('input'));assert.deepEqual(amounts(),[]);
 input.value='2';input.dispatchEvent(new w.Event('input'));
 const mode=q('[name=mode]');mode.value='items';mode.dispatchEvent(new w.Event('change'));
 const assign=(line,guest)=>{
   q('[data-dish="'+line+'"]').click();
   q('.kot-share-picker [role=group] button:nth-child('+(guest+1)+')').click();
 };
 assign(0,1);assign(1,1);
 assert.deepEqual(amounts(),[]);
 q('[type=submit]').click();await flush();
 assert.equal(opened.length,0);
 assert.match(q('[role=alert]').textContent,/Guest 2/);
 assign(1,2);
 assert.deepEqual(amounts(),[6000,1101]);
 q('[type=submit]').click();await flush();
 assert.equal(opened.length,1);
 const plan=opened[0][2].plan;
 assert.deepEqual(require('../api/src/utils/guest-bill-split').split(snapshot,JSON.parse(JSON.stringify(plan))).map(g=>g.totalMinor),[6000,1101]);
});
test('a route change while reading the split snapshot never opens an old bill',async t=>{
 let reply;
 const {w,app}=setup({get:(_,done)=>{reply=done;}});
 t.after(()=>w.close());
 const opening=app.split('6');
 w.location.hash='new-ticket';
 reply({guests:2,lines:[]});
 await opening;
 assert.equal(w.document.querySelector('dialog'),null);
});

test('item shares cannot be sent to another branch and equal shares ignore earlier item choices',async t=>{
 let current='branch';
 const snapshot={guests:2,revision:'original',lines:[{id:'a',name:'Coffee',quantity:1}]};
 const {w,app}=setup({local:{get:()=>current},get:(_,done)=>done({type:'success',data:snapshot})});
 t.after(()=>w.close());
 const opened=[];
 w.CaptainPayments={open:async(...args)=>opened.push(args)};
 await app.split('6');
 const doc=w.document,mode=doc.querySelector('[name=mode]');
 const submit=()=>doc.querySelector('dialog form').dispatchEvent(new w.Event('submit',{cancelable:true}));
 mode.value='items';mode.dispatchEvent(new w.Event('change'));
 doc.querySelector('[data-dish]').click();
 doc.querySelector('.kot-share-picker [role=group] button:nth-child(2)').click();
 mode.value='equal';mode.dispatchEvent(new w.Event('change'));
 current='elsewhere';submit();await flush();
 assert.equal(opened.length,0);
 assert.ok(doc.querySelector('[role=alert]').textContent);
 current='branch';submit();await flush();
 assert.equal(opened[0][2].plan.mode,'equal');
 assert.deepEqual(Object.keys(opened[0][2].plan.allocations),[]);
});

test('item shares survive mode and count edits, and removed guests require reassignment',async t=>{
 const snapshot={guests:12,revision:'original',lines:[
  {id:'a:1',quantity:2,name:'Tea <hot>'},{id:'a:2',quantity:1,name:'Tea <hot>'}
 ]};
 const {w,app}=setup({get:(_,done)=>done({type:'success',data:snapshot})});
 t.after(()=>w.close());
 const opened=[];
 w.CaptainPayments={open:async(...args)=>opened.push(args)};
 await app.split('6');
 const doc=w.document,get=s=>doc.querySelector(s);
 const change=(selector,value)=>{
  const el=get(selector);el.value=value;el.dispatchEvent(new w.Event('change',{bubbles:true}));
 };
 const submit=()=>get('dialog form').dispatchEvent(new w.Event('submit',{cancelable:true,bubbles:true}));
 change('[name=mode]','items');
 const row=i=>get('[data-dish="'+i+'"]');
 const key=key=>doc.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
 const filter=value=>{
  const input=get('.kot-share-picker input');input.value=value;
  input.dispatchEvent(new w.Event('input',{bubbles:true}));
 };
 row(0).click();
 assert.equal(doc.querySelectorAll('.kot-share-picker [role=group] button').length,13);
 filter('ESt 1');key('ArrowDown');key('ArrowDown');key('Escape');
 assert.equal(doc.activeElement,row(0));assert.equal(row(0).textContent,'Share equally');
 row(0).click();filter('est 12');key('Enter');
 assert.equal(row(0).textContent,'Guest 12');
 assert.equal(row(1).textContent,'Share equally');
 assert.equal(get('hot'),null);
 change('[name=mode]','equal');change('[name=mode]','items');
 assert.equal(row(0).textContent,'Guest 12');
 change('[name=guests]','2');
 submit();await flush();
 assert.equal(opened.length,0);
 assert.equal(doc.activeElement,row(0));
 assert.equal(row(0).getAttribute('aria-invalid'),'true');
 row(0).click();filter('2');key('Enter');
 row(1).click();get('.kot-share-picker [role=group] button:nth-child(2)').click();
 change('[name=guests]','3');change('[name=guests]','2');
 submit();await flush();
 assert.equal(opened.length,1);
 const [table,branch,{revision,plan}]=opened[0];
 assert.deepEqual([table,branch,revision],['6','branch','original']);
 assert.deepEqual(JSON.parse(JSON.stringify(plan.allocations)),{'a:1':[0,1],'a:2':[1,0]});
});

test('guest picker keeps table context, supports presets and custom counts, and validates before saving',async()=>{
 const {dom,w,calls,app}=setup({get:(_o,done)=>done({type:'success',data:{_id:'sale',table_number:'66',person_count:5}})});
 await app.covers('sale');
 assert.match(w.document.querySelector('.kot-action-context').textContent,/Table 66/);
 const input=w.document.querySelector('[name=guests]');
 assert.equal(w.document.querySelector('[data-guests="5"]').getAttribute('aria-pressed'),'true');
 w.document.querySelector('[data-guests="8"]').click();assert.equal(input.value,'8');assert.equal(calls.length,0);
 input.value='13';input.dispatchEvent(new w.Event('input'));
 assert.equal(w.document.querySelectorAll('[aria-pressed=true]').length,0);
 w.document.querySelector('[data-guest-step="1"]').click();assert.equal(input.value,'14');
 const submit=()=>w.document.querySelector('form').dispatchEvent(new w.Event('submit',{cancelable:true}));
 input.value='1.5';submit();await flush();assert.equal(calls.length,0);
 input.value='14';submit();await flush();assert.equal(calls[0].body.guests,14);assert.equal(calls[0].body.orderId,'sale');
 dom.window.close();
});

test('uncertain guest changes retain the submitted count and operation across reopening',async t=>{
 const calls=[];
 let pending,online=false;
 const {dom,w,app}=setup({
   get:(o,done)=>done({type:'success',data:{_id:'sale',sales_id:'K-815',table_number:'66',person_count:2}}),
   post:(o,done,bad)=>{
     const body=JSON.parse(o.data);
     calls.push(o.url);
     if(o.url.endsWith('/status')){
       assert.equal(body.request_id,pending.request_id);
       if(!online)return bad({});
       return done({...pending,state:'pending'});
     }
     if(!pending){pending=body;return bad({});}
     assert.deepEqual(body,pending);
     done({...pending,state:'completed'});
   }
 });
 t.after(()=>dom.window.close());
 const q=s=>w.document.querySelector(s);
 await app.covers('sale');
 assert.equal(w.document.activeElement,q('[name=guests]'));
 assert.equal(q('h3 bdi').textContent,'K-815');
 q('[data-guests="4"]').click();
 q('[type=submit]').click();await flush();
 assert.equal(w.localStorage.length,1);
 assert.equal(q('[type=submit]').textContent,'Retry');
 q('[data-close]').click();
 online=true;
 await app.covers('sale');
 assert.equal(q('[name=guests]').value,'4');
 assert.equal(q('[name=guests]').disabled,true);
 q('[type=submit]').click();await flush();
 assert.equal(w.localStorage.length,0);
 assert.equal(q('dialog'),null);
 assert.equal(calls.filter(url=>url.endsWith('/guests')).length,2);
});

test('a lost guest count acknowledgement checks status without repeating a completed change',async t=>{
 let submitted;
 const {dom,w,app}=setup({
   get:(o,done)=>done({_id:'sale',table_number:'66',person_count:2}),
   post:(o,done,bad)=>{
     if(o.url.endsWith('/status'))return done({...submitted,state:'completed'});
     assert.equal(submitted,undefined);
     submitted=JSON.parse(o.data);
     bad({});
   }
 });
 t.after(()=>dom.window.close());
 await app.covers('sale');
 w.document.querySelector('[data-guests="3"]').click();
 w.document.querySelector('[type=submit]').click();await flush();
 assert.equal(submitted.guests,3);
 assert.equal(w.localStorage.length,0);
 assert.equal(w.document.querySelector('dialog'),null);
});

test('a previous operator cannot change the guest count after an outlet switch',async t=>{
 let outlet='one';
 const {dom,w,app,calls}=setup({local:{get:()=>outlet},get:(o,done)=>done({_id:'sale',person_count:1})});
 t.after(()=>dom.window.close());
 await app.covers('sale');
 w.document.querySelector('[data-guests="4"]').click();
 outlet='two';
 w.document.querySelector('[type=submit]').click();await flush();
 assert.equal(calls.length,0);
 assert.equal(w.localStorage.length,0);
});
test('handover opens a searchable staff list, requires a choice and submits only that recipient', async()=>{
  const staff=[{id:'a',name:'Arun',username:'captain@example.com'},{id:'b',name:'Bala <img src=x>',username:'manager@example.com'}];
  const {dom,w,calls,app}=setup({get:(o,done)=>done({type:'success',data:o.url==='sales/handoverStaff'?staff:{_id:'sale',table_number:'45'}})});
  await app.handover('sale');
  const search=w.document.querySelector('[data-staff-search]');
  const rows=[...w.document.querySelectorAll('.kot-staff-choice')];
  const submit=w.document.querySelector('[type=submit]');
  assert.equal(w.document.activeElement,search);assert.equal(rows.length,2);assert.ok(rows.every(row=>!row.hidden));assert.equal(submit.disabled,true);
  assert.match(w.document.querySelector('h3').textContent,/45/);assert.equal(w.document.querySelector('img'),null);
  search.value='MANAGER@';search.dispatchEvent(new w.Event('input'));
  assert.equal(rows[0].hidden,true);assert.equal(rows[1].hidden,false);
  search.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',cancelable:true}));
  assert.equal(submit.disabled,false);assert.equal(calls.length,0);
  search.value='missing';search.dispatchEvent(new w.Event('input'));
  assert.equal(submit.disabled,true);assert.equal(w.document.querySelector('[data-staff-empty]').hidden,false);
  search.value='';search.dispatchEvent(new w.Event('input'));rows[0].querySelector('input').click();
  submit.click();await flush();assert.equal(calls[0].body.staffId,'a');assert.equal(calls[0].body.saleId,'sale');
  dom.window.close();
});

test('handover is bound to the outlet, operator and ticket that opened the picker',async t=>{
 const staff=Array.from({length:17},(_,i)=>({id:String(i),name:'Crew '+i,username:'crew'+i+'@example.invalid'}));
 const active={userid:'one',branch_id_set:'outlet'};
 const {dom,w,app,calls}=setup({
   local:{get:k=>active[k]},
   get:(o,done)=>done({type:'success',data:o.url==='sales/handoverStaff'?staff:
     {_id:'sale',table_number:'45',sales_id:'K-457',assigned_staff:{id:'3',name:'Crew 3'}}})
 });
 t.after(()=>dom.window.close());
 const q=s=>w.document.querySelector(s);
 await app.handover('sale');
 const search=q('[data-staff-search]');
 search.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowUp',cancelable:true}));
 assert.equal(w.document.activeElement.value,'16');
 w.document.activeElement.click();
 assert.match(q('.kot-handover-summary').textContent,/Crew 3.*crew16@/);
 assert.equal(q('h3 bdi').textContent,'K-457');
 for(const k of Object.keys(active)){
   const old=active[k];
   active[k]='changed';
   q('[type=submit]').click();await flush();
   assert.equal(calls.length,0);
   assert.match(q('[role=alert]').textContent,/retry/i);
   active[k]=old;
 }
 w.location.hash='another-order';
 q('[type=submit]').click();await flush();
 assert.equal(calls.length,0);
});
test('handover retry after an uncertain response keeps its request and requires the assigned recipient',async t=>{
 const staff=[{id:'next',name:'Eve'}],writes=[];
 const {dom,w,app}=setup({
   get:(o,done)=>done({type:'success',data:o.url==='sales/handoverStaff'?staff:
     {_id:'sale',table_number:'45',client:{staff_id:'origin'}}}),
   post:(o,done)=>{writes.push(JSON.parse(o.data));done({staff:{id:writes.length===1?'wrong':'next'}});}
 });
 t.after(()=>dom.window.close());
 await app.handover('sale');
 const q=s=>w.document.querySelector(s);
 q('[name=staff]').click();
 q('[type=submit]').click();await flush();
 assert.ok(q('dialog').open);
 assert.match(q('[role=alert]').textContent,/retry/i);
 q('[type=submit]').click();await flush();
 assert.deepEqual(writes[0].reviewed,{staffId:'origin',revision:0,table:'45'});
 assert.equal(writes.length,2);
 assert.deepEqual(writes[1],writes[0]);
 assert.equal(q('dialog'),null);
});

test('handover with no eligible staff explains the empty list and cannot submit',async()=>{
  const {dom,w,app}=setup({get:(o,done)=>done({type:'success',data:o.url==='sales/handoverStaff'?[]:{_id:'sale'}})});
  await app.handover('sale');assert.equal(w.document.querySelector('[type=submit]').disabled,true);
  assert.match(w.document.querySelector('[data-staff-empty]').textContent,/No staff available/);dom.window.close();
});

test('order edits retain fixed and percentage discounts from older saved bills',t=>{
  const {dom,app}=setup();
  t.after(()=>dom.window.close());
  for(const [saved,expected] of [['price','amount'],['fixed','amount'],['percentage','percent'],['amount','amount'],['percent','percent']]){
    const payload=app.editPayload({_id:'s',order_revision:'rev',extra_discount_type:saved,extra_discount:12.5,discount_description:'delay'},[]);
    assert.equal(payload.extra_discount_type,expected);
    assert.equal(payload.extra_discount,12.5);
    assert.equal(payload.discount_description,'delay');
    assert.equal(payload.seen_at,'rev');
  }
});

test('compact notes search does not save, discard fields, or submit twice during a pending request',async t=>{
  const items=Array.from({length:12},(_,i)=>({line_id:'l'+i,item_name:'Tea '+i,item_quantity:1,
    ...(i===11?{allergies:['milk'],allergy_note:'nuts'}:{})}));
  const sale={_id:'s',items,table_number:'7',preparation_note:'Guest'};
  let release,finishRefresh,refreshes=0,prints=0;
  const writes=[];
  const {app,w,dom}=setup({get:(_,ok)=>ok({type:'success',data:sale}),
    put:(request,ok)=>{writes.push(JSON.parse(request.data));release=ok;},
    kotPrint:{afterSave(){prints++;}}});
  t.after(()=>dom.window.close());
  await app.notes('s',{current:()=>true,reload:()=>new Promise(done=>finishRefresh=done),saved(){refreshes++;}});
  const q=selector=>w.document.querySelector(selector),search=q('input[type=search]');
  const term=value=>{search.value=value;search.dispatchEvent(new w.Event('input'));};
  assert.equal(w.document.activeElement,q('[name=note]'));
  const press=(control,key)=>control.dispatchEvent(new w.KeyboardEvent('keydown',{key,cancelable:true,bubbles:true}));
  const active=()=>q('.kot-note-list [aria-pressed=true]');
  assert.equal(q('dialog details'),null);
  assert.equal(q('fieldset:not([hidden])').id,'kot-note-line-0');
  press(search,'ArrowDown');
  assert.equal(w.document.activeElement,active());
  press(active(),'End');
  assert.equal(active().getAttribute('aria-controls'),'kot-note-line-11');
  press(active(),'ArrowUp');
  assert.equal(active().getAttribute('aria-controls'),'kot-note-line-10');
  active().click();
  assert.equal(w.document.activeElement,q('[name=note10]'));
  q('[name=note10]').value='Without ice';
  q('[name=note10]').dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.match(active().textContent,/Without ice/);
  term('EA 11');
  assert.match(q('.kot-note-list button:not([hidden])').textContent,/milk, nuts/);
  assert.equal(w.document.querySelectorAll('.kot-note-list button:not([hidden])').length,1);
  q('[name=note11]').value='No sugar';
  term('unmatched');
  assert.ok(!q('section [role=status]').hidden);
  search.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',cancelable:true}));
  assert.equal(search.value,'');
  assert.equal(writes.length,0);
  term('Tea 4');
  const seat=q('[name=seat11]');
  seat.value='101';
  q('[type=submit]').click();
  assert.equal(writes.length,0);
  assert.equal(search.value,'');
  assert.equal(q('.kot-note-list [aria-pressed=true]').getAttribute('aria-controls'),seat.closest('fieldset').id);
  assert.equal(seat.closest('fieldset').hidden,false);
  assert.equal(seat.getAttribute('aria-invalid'),'true');
  assert.equal(q('[role=alert] bdi[dir=ltr]').textContent,'0–99');
  seat.value='0';
  seat.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(q('[role=alert]').textContent,'');
  term('Tea 4');
  q('[type=submit]').click();
  q('[type=submit]').click();
  q('[data-close]').click();
  assert.equal(q('dialog').open,true);
  assert.equal(writes.length,1);
  assert.equal(writes[0].items[10].item_description,'Without ice');
  assert.equal(writes[0].items[11].item_description,'No sugar');
  assert.deepEqual(writes[0].items[11].allergies,['milk']);
  release({type:'success'});await flush();
  assert.equal(q('dialog').open,true);
  assert.equal(q('[type=submit]').disabled,true);
  finishRefresh();await flush();
  assert.equal(refreshes,1);
  assert.equal(prints,1);
  assert.equal(q('dialog'),null);
});

test('compact kitchen edit keeps the draft after a failed save and guards an outlet switch',async t=>{
  let current=true,writes=0;
  const sale={_id:'s',items:[{item_name:'Tea'}]};
  const {app,w,dom}=setup({get:(_,ok)=>ok({type:'success',data:sale}),
    put:(_,ok,fail)=>{writes++;fail({responseJSON:{message:'Order changed'}});}});
  t.after(()=>dom.window.close());
  const options={current:()=>current,saved:()=>assert.fail('failed write')};
  await app.notes('s',options);
  const q=selector=>w.document.querySelector(selector);
  assert.equal(q('input[type=search]'),null);
  q('[name=note]').value='Extra hot';
  q('[type=submit]').click();await flush();
  assert.equal(q('[role=alert]').textContent,'Order changed');
  assert.equal(q('[name=note]').value,'Extra hot');
  current=false;
  q('[type=submit]').click();await flush();
  assert.equal(writes,1);
  assert.equal(q('dialog').open,true);
});

test('move cannot race cancellation or submit twice while the reservation is being confirmed',async t=>{
 const writes=[];let release;
 const {dom,w,app}=setup({
   get:(o,done)=>done({type:'success',data:o.url.includes('tables')?
      {tables:[{id:'to',tableorder_value:'Patio 113',status:'available'}]}:
      {_id:'sale',table_number:'1',table_id:'from',person_count:2}}),
   post:(o,ok)=>{writes.push(o.url);if(o.url.endsWith('prepare'))release=ok;else ok({type:'success',data:{}});}
 });
 t.after(()=>dom.window.close());
 await app.move('sale');
 const q=s=>w.document.querySelector(s);
 q('select').value='to';q('select').dispatchEvent(new w.Event('change'));
 assert.match(q('button[type=submit]').textContent,/Patio 113/);
 q('button[type=submit]').click();
 q('[data-close]').click();
 q('button[type=submit]').click();
 assert.equal(q('dialog').open,true);
 assert.deepEqual(writes,['captain/v1/tables/move/prepare']);
 release({type:'success',data:{}});await flush();
 assert.deepEqual(writes,['captain/v1/tables/move/prepare','captain/v1/tables/move/complete']);
 assert.equal(w.localStorage.length,0);
});
test('a different outlet cannot receive an old table selection',async t=>{
 let outlet='one';
 const {dom,w,app,calls}=setup({local:{get:()=>outlet},
   get:(o,done)=>done({type:'success',data:o.url.includes('tables')?
      {tables:[{id:'to',tableorder_value:'2',status:'available'}]}:
      {_id:'sale',table_number:'1',table_id:'from',person_count:2}})});
 t.after(()=>dom.window.close());
 await app.move('sale');
 w.document.querySelector('select').value='to';
 outlet='two';
 w.document.querySelector('button[type=submit]').click();await flush();
 assert.equal(w.localStorage.length,0);
 assert.equal(calls.length,0);
 assert.match(w.document.querySelector('[role=alert]').textContent,/retry/i);
});
