const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const source=fs.readFileSync('frontend/static/script/js/modules/js/kot_v2.js','utf8');
// These fixtures construct a restored round directly instead of using
// the order editor. Match the snapshot the editor writes before sending.
function saveFixtureRound(h){
    h.w.localStorage.setItem('posnic.kot-v2.draft:http://localhost:b:owner',JSON.stringify(h.app.state.draft));
}
function setup(){
 const dom=new JSDOM('<div id="v-pills-dashboard"></div><div id="kot" class="page_loader"></div>',{url:'http://localhost/#/kot_v2',runScripts:'outside-only'}),w=dom.window;
 w.$=require('jquery')(w);w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
 const calls=[],effects=[],errors=[];
 const sale={_id:'a'.repeat(24),table_number:'6',dine_type:'Dine-in',person_count:2,updated_date:'2026-10-05T06:00:00Z',created_date:'2026-10-05T06:00:00Z',payment_status:'Unpaid',sale_process:'KOT',sales_total:60,items:[{item_id:'tea',line_id:'original',item_name:'Tea',item_quantity:2,item_price:30}],restaurant_details:{rounds:[{id:'c0',items:[{id:'c0i0',line_key:'original',product:'tea',name:'Tea',quantity:2,served:0,remaining:2}]}]}};
 let search;
 w.PosnicPro={posCan:()=>true,i18n:{t:(_,fallback)=>fallback},local:{get:k=>({table_options:'enable',branch_id_set:'b',username:'owner',currencySign:'₹'}[k])},escapeHtml:s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),HideSideBarModal(){},alert:(_,m)=>errors.push(m),restaurantFeedback:{apply(){},load(){},play:k=>effects.push(k)},kot:{bindProductSearch:(_,callback)=>search=callback,editLine:(l,q)=>({product_id:l.item_id,line_id:l.line_id,quantity:q??l.item_quantity,price:l.item_price}),},kotWorkspace:{editPayload:(s,items)=>({order_id:s._id,items,seen_at:s.updated_date})}};
 for(const method of ['get','post','put'])w.PosnicPro[method]=(o,done,fail)=>{const body=typeof o.data==='string'?JSON.parse(o.data):o.data;calls.push({method,url:o.url,body});if(setup.failure&&method==='post'){fail({responseJSON:setup.failureResponse||{message:'Offline'}});return;}let data={};if(o.url==='captain/v1/tables')data={guestsRequired:setup.guestsRequired===true,roomVenues:setup.roomVenues||[],tables:[{id:'t6',tableorder_value:'6',status:'occupied',orders:[{id:sale._id}]},{id:'t7',tableorder_value:'7',status:'available',orders:[]}]};else if(o.url==='sales')data={list:sale.payment_status==='Paid'&&!sale.floor_lifecycle?[]:[sale],total:1};else if(o.url==='sales/'+sale._id)data=JSON.parse(JSON.stringify(sale));else if(o.url==='items/instantItemTax')data={id:'tax',rate:5,name:'GST'};else if(o.url==='items/instanceItemInsert')data={id:'instant',selling_price:25};done({type:'success',data});};
 const stub=w.PosnicPro.kot;
 const classic=fs.readFileSync('frontend/static/script/js/modules/js/kot.js','utf8');
 w.eval(classic.slice(0,classic.indexOf('\n};')+3));
 Object.assign(w.PosnicPro.kot,stub);
 w.CaptainMoney=require('../frontend/static/script/js/core/captain-money.js');
 w.eval(source);const app=w.PosnicPro.kot_v2;
 const click=async a=>{w.document.querySelector('[data-action="'+a+'"]').click();await flush();};
 return {dom,w,app,calls,effects,errors,sale,click,search:()=>search,close:()=>dom.window.close()};
}
test('add again stays in a durable draft, preserves original quantity, sends one additional line',async()=>{const h=setup();h.app.state.selected=h.sale._id;h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('again');h.w.document.querySelector('dialog form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.calls.filter(c=>c.method==='post').length,0);assert.equal(h.sale.items[0].item_quantity,2);assert.equal(h.app.state.draft.items[0].quantity,1);assert.notEqual(h.app.state.draft.items[0].line_id,'original');assert.ok(h.w.localStorage.length);await h.click('send');const sent=h.calls.find(c=>c.url==='sales/updateOrder');assert.equal(sent.body.items.length,2);assert.equal(sent.body.items[0].quantity,2);assert.equal(sent.body.items[1].quantity,1);assert.deepEqual(h.effects,['first','sent']);assert.equal(h.app.state.draft,null);h.close();});
test('table redraws reuse the recovery count until a journal changes or the operator reopens orders',async t=>{
 const h=setup();
 t.after(h.close);
 let reads=0,count=2;
 h.w.CaptainPayments={recovery(){
  reads++;
  return count?{id:'first',label:'Terrace 1',count}:null;
 }};
 const action=()=>h.w.document.querySelector('[data-action=resumePayment]');
 h.app.showDataTablePage();await flush();
 assert.equal(action().dataset.count,'2');
 await h.app.refresh();await h.app.refresh();
 assert.equal(reads,1);
 count=3;
 h.w.dispatchEvent(new h.w.StorageEvent('storage',{key:'posnic.payment:test'}));
 assert.equal(action().dataset.count,'3');
 count=1;
 h.w.dispatchEvent(new h.w.Event('captain:payment-unconfirmed'));
 assert.match(action().textContent,/Terrace 1/);
 count=0;
 h.app.showDataTablePage();await flush();
 assert.equal(action(),null);
});
test('off-menu creation validates before writing and never appends a delayed item to a different draft',async()=>{
 const h=setup();
 try{
  const doc=h.w.document;
  doc.documentElement.lang='de-DE';
  h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();
  await h.click('add');await h.click('offmenu');
  const form=doc.querySelector('dialog form'),fields=form.elements;
  const submit=()=>form.dispatchEvent(new h.w.Event('submit',{cancelable:true}));
  const writes=[];
  h.w.PosnicPro.post=(o,ok)=>writes.push({payload:JSON.parse(o.data),ok});
  for(const [name,price,qty,field] of [['   ','5','1','name'],['Tea','1,234','1','price'],
   ['Tea','1000001','1','price'],['Tea','25,50','0,0001','qty'],['Tea','25,50','1,2,3','qty']]){
   fields.namedItem('name').value=name;fields.price.value=price;fields.qty.value=qty;
   submit();await flush();
   assert.equal(doc.activeElement.name,field);
   assert.equal(writes.length,0);
  }
  fields.qty.value='٠٫٥';submit();submit();await flush();
  assert.equal(writes.length,1);
  assert.equal(writes[0].payload.items_selling_price,25.5);
  const first=h.app.state.draft;
  h.app.state.draft={...first,key:'another',table:'8',items:[]};
  writes[0].ok({type:'success',data:{id:'instant',selling_price:25.5}});await flush();
  assert.equal(first.items.length,0);
  assert.equal(h.app.state.draft.items.length,0);
  assert.ok(!doc.querySelector('dialog[open]'));
 }finally{h.close();}
});

test('quick price follows the ticket currency and keeps the service limit independent of portion limits',()=>{
 const h=setup();
 try{
  h.w.document.documentElement.lang='de-DE';
  const format=h.w.PosnicPro.kot.tableFormat({currencyCode:'KWD',currencyDigits:3});
  assert.equal(format.readQuickPrice('9,125'),9.125);
  assert.ok(Number.isNaN(format.readQuickPrice('9,1251')));
  assert.equal(format.readQuickPrice('1000000'),1000000);
  assert.ok(Number.isNaN(format.read('1000000')));
  const yen=h.w.PosnicPro.kot.tableFormat({currencyCode:'JPY',currencyDigits:0});
  assert.ok(Number.isNaN(yen.readQuickPrice('1,5')));
  assert.equal(yen.readQuickPrice('１２３'),123);
 }finally{h.close();}
});

test('off-menu creation does not submit a kitchen ticket',async()=>{const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();assert.equal(h.w.document.querySelector('[data-action=offmenu]'),null);await h.click('add');assert.ok(h.w.document.querySelector('.kv2-search-row [data-action=offmenu]'));await h.click('offmenu');h.w.document.querySelector('[name=name]').value='Soup';h.w.document.querySelector('[name=price]').value='25';h.w.document.querySelector('dialog form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.app.state.draft.items[0].name,'Soup');assert.equal(h.calls.filter(c=>c.url==='sales/updateOrder'||c.url==='sales/qrOrder').length,0);const payload=h.calls.find(c=>c.url==='items/instanceItemInsert').body;assert.equal(payload.quick_sale_default_tax,true);assert.equal(payload.quick_sale_tax.rate,5);h.close();});
test('failed send retains immutable request and has no success animation',async()=>{const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});setup.failure=true;await h.click('send');const saved=JSON.stringify(h.app.state.draft.intent);await h.click('send');assert.equal(JSON.stringify(h.app.state.draft.intent),saved);assert.equal(h.effects.includes('sent'),false);assert.equal(h.errors.length,2);setup.failure=false;h.close();});
test('serving a portion targets the exact round without opening confirmation',async()=>{const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('serve');assert.equal(h.w.document.querySelector('dialog'),null);assert.deepEqual(h.calls.find(c=>c.url==='sales/serveKitchenItems').body.items,[{id:'c0i0',quantity:1}]);h.close();});
test('settled order is cleared after refresh and active filter is first',async()=>{const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();h.sale.payment_status='Paid';await h.app.refresh();assert.equal(h.app.state.selected,null);assert.equal(h.app.state.sale,null);assert.equal(h.w.document.querySelector('.kv2-floor nav button').textContent,'Active');h.close();});
test('floor query includes partial payments until fully settled',async()=>{const h=setup();h.sale.payment_status='Pending';h.app.showDataTablePage();await flush();const filters=JSON.parse(h.calls.find(c=>c.url==='sales').body.filters);assert.deepEqual(filters.$or[0].payment_status,{$nin:['Paid','Cancelled']});assert.equal(h.app.state.sales.length,1);h.close();});
test('customer changes during an additional round persist on its saved order',async()=>{const h=setup();h.w.$.fn.autocomplete=function(){return this;};h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');await h.click('customer');h.w.document.querySelector('[data-customer-mode=new]').click();h.w.document.querySelector('[name=name]').value='Guest';h.w.document.querySelector('[name=phone]').value='9876543210';h.w.document.querySelector('dialog form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();const saved=h.calls.find(c=>c.url==='sales/orderCustomer');assert.equal(saved.body.saleId,h.sale._id);assert.equal(saved.body.name,'Guest');assert.equal(h.app.state.draft.customer.name,'Guest');assert.equal(h.calls.some(c=>c.url==='sales/updateOrder'),false);h.close();});
test('empty orders offer a table picker with distinct available and occupied choices',async()=>{const h=setup();h.sale.payment_status='Paid';h.app.showDataTablePage();await flush();assert.match(h.w.document.querySelector('.kv2-welcome').textContent,/No active orders/);await h.click('new');const d=h.w.document.querySelector('.kv2-seating-dialog');assert.equal(d.querySelector('[name=table]').value,'t7');assert.equal(d.querySelector('[value=t6]').disabled,true);d.querySelector('[data-guests="6"]').click();assert.equal(d.querySelector('[name=guests]').value,'6');assert.equal(d.querySelector('[data-guests="6"]').getAttribute('aria-pressed'),'true');const input=d.querySelector('[name=guests]');input.value='3';input.dispatchEvent(new h.w.Event('input'));assert.equal(d.querySelector('[data-guests="3"]').getAttribute('aria-pressed'),'true');assert.equal(d.querySelector('[data-guests="6"]').getAttribute('aria-pressed'),'false');assert.equal(h.calls.filter(c=>c.method==='post').length,0);h.close();});
test('catalogue selection reviews quantity and notes before adding to the unsent round',async()=>{const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();h.app.state.catalogueLoaded=true;h.app.state.catalogue=[{item_id:'tea',item_name:'Tea',selling_price:30}];await h.click('add');await h.click('pick');const d=h.w.document.querySelector('.kv2-product-dialog');assert.ok(d);d.querySelector('[name=qty]').value='3';d.querySelector('[name=note]').value='Less sugar';d.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.app.state.draft.items[0].quantity,3);assert.equal(h.app.state.draft.items[0].item_description,'Less sugar');assert.equal(h.calls.some(c=>c.url==='sales/updateOrder'||c.url==='sales/qrOrder'),false);h.close();});
test('zero-price catalogue items request a price before they enter the draft',async()=>{const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();h.app.state.catalogueLoaded=true;h.app.state.catalogue=[{item_id:'special',item_name:'Special',selling_price:0}];await h.click('add');await h.click('pick');const d=h.w.document.querySelector('.kv2-product-dialog');assert.equal(h.w.document.activeElement.name,'price');d.querySelector('[name=price]').value='125';d.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.app.state.draft.items[0].price,125);assert.equal(h.calls.some(c=>c.url==='sales/updateOrder'||c.url==='sales/qrOrder'),false);h.close();});

test('confirmed price rejection unlocks the draft so an item can be removed',async()=>{const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});setup.failure=true;setup.failureResponse={message:'Price changed',data:{state:'item_price_mismatch',expected_price:12}};try{await h.click('send');assert.equal(h.app.state.draft.intent,undefined);assert.equal(h.app.state.draft.items.length,1);await h.click('removeDraft');assert.equal(h.app.state.draft.items.length,0);assert.equal(h.effects.includes('sent'),false);}finally{setup.failure=false;setup.failureResponse=null;h.close();}});
test('revisiting with a saved draft opens its review without losing the round',async()=>{const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});h.app.showDataTablePage();await flush();assert.equal(h.app.state.expanded,false);assert.equal(h.app.state.filter,'active');assert.equal(h.app.state.sales.length,1);assert.equal(h.app.state.draft.items.length,1);await h.click('expand');assert.equal(h.app.state.expanded,true);assert.equal(h.app.state.draft.items.length,1);h.close();});

test('refresh gives immediate busy feedback, prevents repeat clicks and confirms only successful loads',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();
 const original=h.w.PosnicPro.get;let finish,fail,requests=0;
 h.w.PosnicPro.get=(o,done,reject)=>{if(o.url==='captain/v1/tables'){requests++;finish=()=>original(o,done,reject);fail=()=>reject({responseJSON:{message:'Offline'}});}else original(o,done,reject);};
 const button=()=>h.w.document.querySelector('[data-action=refresh]');
 button().click();assert.equal(button().dataset.feedback,'loading');assert.equal(button().disabled,true);button().click();assert.equal(requests,1);
 finish();await flush();assert.equal(button().dataset.feedback,'success');assert.equal(button().disabled,false);assert.equal(button().getAttribute('aria-busy'),'false');
 button().click();fail();await flush();assert.equal(button().dataset.feedback,'error');assert.equal(button().disabled,false);assert.ok(h.errors.includes('Offline'));h.close();
});

test('floor service uses localized counts, isolated progress and a dish-specific name in RTL',async t=>{
 const h=setup();t.after(()=>h.close());
 const doc=h.w.document, ar=JSON.parse(fs.readFileSync('languages/ar.json','utf8'));
 doc.documentElement.lang='ar-EG';doc.documentElement.dir='rtl';
 h.w.PosnicPro.i18n.t=(key,fallback)=>ar[key]||fallback;
 const line=h.sale.restaurant_details.rounds[0].items[0];
 line.name='شاي T-2';line.quantity=3;line.remaining=2;line.served=1;
 h.app.showDataTablePage();await flush();await h.click('table');
 const row=doc.querySelector('[data-action=serve]');
 assert.equal(row.textContent.trim(),ar.lang_kot_serve_portion+' ١ · \u2066١/٣\u2069');
 assert.ok(row.getAttribute('aria-label').includes(line.name));
 assert.equal(doc.querySelector('[data-action=pending]').textContent.trim(),ar.lang_kot_portions_pending+' · ٢');
 assert.equal(doc.querySelector('[data-action=serveAll]').textContent.trim(),ar.lang_serve_all);
});

test('service separates allergy tags and free text from ordinary preparation notes',async t=>{
 const h=setup();t.after(()=>h.close());
 const doc=h.w.document,line=h.sale.restaurant_details.rounds[0].items[0];
 Object.assign(line,{course:'Dessert',note:'No sugar',allergies:['milk','tree-nuts'],allergy_note:'بدون <nuts>'});
 h.app.showDataTablePage();await flush();await h.click('table');
 const warning=doc.querySelector('.kv2-line .kv2-allergy');
 assert.equal(warning.textContent,'Allergy note · milk · tree-nuts · بدون <nuts>');
 assert.equal(warning.querySelectorAll('bdi').length,3);
 assert.equal(warning.querySelector('nuts'),null);
 assert.equal(doc.querySelector('.kv2-line small').textContent,'No sugar · Dessert');
 line.allergies=[];line.allergy_note='';await h.app.refresh();
 assert.equal(doc.querySelector('.kv2-allergy'),null);
});

test('a lost held-course reply checks the actual line before reporting Sent and never serves it',async t=>{
 const h=setup();t.after(()=>h.close());
 const doc=h.w.document,P=h.w.PosnicPro,line=h.sale.restaurant_details.rounds[0].items[0];
 line.held=true;
 h.app.showDataTablePage();await flush();await h.click('table');
 const fired=[];
 P.post=(options,_done,fail)=>{
    fired.push(options.url);
    line.held=false;
    fail({status:0});
 };
 const action=doc.querySelector('[data-action=serve]');
 action.focus();action.click();await flush();
 assert.deepEqual(fired,['sales/fireKitchenItems']);
 assert.equal(line.served,0);
 assert.ok(h.effects.includes('sent'));
 assert.ok(!h.effects.includes('served'));
 assert.equal(doc.activeElement.dataset.action,'pending');
 assert.equal(doc.querySelector('[data-held]'),null);
});

test('a lost release and failed refresh leave a read-only retry, including after filtering',async t=>{
 const h=setup();t.after(()=>h.close());
 const doc=h.w.document,P=h.w.PosnicPro,line=h.sale.restaurant_details.rounds[0].items[0];
 line.held=true;
 h.app.showDataTablePage();await flush();await h.click('table');
 const fired=[],get=P.get;
 P.post=(options,_done,fail)=>{fired.push(options.url);fail({status:0});};
 P.get=(_options,_done,fail)=>fail({status:0});
 await h.click('serve');
 await h.click('pending');
 const action=()=>doc.querySelector('[data-action=serve]');
 assert.equal(action().textContent,'Refresh orders');
 await h.click('serve');
 assert.equal(action().textContent,'Refresh orders');
 P.get=get;
 await h.click('serve');
 assert.equal(action().textContent,'Send now');
 assert.deepEqual(fired,['sales/fireKitchenItems']);
 assert.ok(!h.effects.includes('sent')&&!h.effects.includes('served'));
});

test('a different dish cannot confirm an interrupted send even with the same round index',async t=>{
 const h=setup();t.after(()=>h.close());
 const P=h.w.PosnicPro,line=h.sale.restaurant_details.rounds[0].items[0];
 line.held=true;
 h.app.showDataTablePage();await flush();await h.click('table');
 P.post=(_options,_done,fail)=>{line.held=false;line.line_key='new';fail({status:0});};
 await h.click('serve');
 assert.ok(!h.effects.includes('sent')&&!h.effects.includes('served'));
 assert.ok(!h.errors.some(msg=>msg.startsWith('Sent')));
});

test('pending portions include held dishes but bulk service never fires them',async t=>{
 const h=setup();t.after(()=>h.close());
 const doc=h.w.document,lines=h.sale.restaurant_details.rounds[0].items;
 lines.push({...lines[0],name:'Dessert',id:'held',held:true,quantity:1,remaining:1});
 h.app.showDataTablePage();await flush();await h.click('table');
 const pending=()=>doc.querySelector('[data-action=pending]');
 const all=()=>doc.querySelector('[data-action=serveAll]');
 assert.match(pending().textContent,/Pending · 3/);
 await h.click('pending');
 assert.equal(pending().getAttribute('aria-pressed'),'true');
 assert.equal(doc.activeElement,pending());
 assert.match(doc.querySelector('[data-action=serve][data-held]').getAttribute('aria-label'),/Send now.*Dessert/);
 const post=h.w.PosnicPro.post;
 h.w.PosnicPro.post=(o,ok,fail)=>{lines[0].served=2;lines[0].remaining=0;post(o,ok,fail);};
 all().focus();await h.click('serveAll');
 const writes=h.calls.filter(c=>c.method==='post');
 assert.equal(writes.length,1);
 assert.deepEqual(writes[0].body.items,[{id:'c0i0',quantity:2}]);
 assert.equal(all().disabled,true);assert.ok(all().hidden);
 assert.equal(doc.activeElement,pending());
 assert.match(pending().textContent,/Pending · 1/);
 assert.equal(doc.querySelectorAll('[data-action=serve]').length,1);
});

test('portion shortcuts reject auto-repeat and leave moved focus alone after a failed request',async t=>{
 const h=setup();t.after(()=>h.close());
 const doc=h.w.document;
 h.app.showDataTablePage();await flush();await h.click('table');
 const action=doc.querySelector('[data-action=serve]');
 const key=new h.w.KeyboardEvent('keydown',{key:'Enter',repeat:true,cancelable:true,bubbles:true});
 action.dispatchEvent(key);assert.ok(key.defaultPrevented);
 let reject;
 h.w.PosnicPro.post=(_o,_ok,fail)=>{reject=fail;};
 action.focus();action.click();
 const other=doc.querySelector('[data-action=pending]');
 other.focus();reject({responseJSON:{message:'Offline'}});await flush();
 assert.equal(doc.activeElement,other);
 assert.equal(action.disabled,false);
 assert.ok(!h.effects.includes('served'));
});

test('serve shows immediate pending feedback, confirms the portion and restores retry after failure',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();
 const post=h.w.PosnicPro.post;let done,fail,count=0;h.w.PosnicPro.post=(o,success,reject)=>{count++;done=()=>{const line=h.sale.restaurant_details.rounds[0].items[0];line.served=1;line.remaining=1;post(o,success,reject);};fail=()=>reject({responseJSON:{message:'Offline'}});};
 const button=()=>h.w.document.querySelector('[data-action=serve]');button().click();assert.equal(button().disabled,true);assert.equal(button().getAttribute('aria-busy'),'true');assert.ok(button().classList.contains('kv2-serving'));button().click();assert.equal(count,1);
 done();await flush();assert.match(button().textContent,/1\/2/);assert.ok(button().classList.contains('kv2-serve-saved'));assert.equal(button().disabled,false);
 button().click();fail();await flush();assert.equal(button().disabled,false);assert.equal(button().getAttribute('aria-busy'),null);assert.match(button().textContent,/1\/2/);assert.equal(h.w.document.querySelector('.kv2-serving'),null);h.close();
});

test('takeaway card uses its short number and elapsed minutes advance without rebuilding the order',async()=>{
 const h=setup();h.sale.dine_type='Take away';h.sale.token_id='8';h.sale.takeaway_number=8;h.sale.sales_id='S-LONG-00008';h.sale.created_date=new Date(Date.now()-14*60000).toISOString();h.app.showDataTablePage();await flush();
 const root=h.w.document.querySelector('#kot_v2');Object.defineProperty(root,'offsetParent',{get:()=>h.w.document.body});Object.defineProperty(h.w.document,'hidden',{get:()=>false});
 const card=root.querySelector('[data-table^="takeaway-"]');assert.match(card.textContent,/Takeaway 8/);assert.doesNotMatch(card.textContent,/S-LONG/);const before=root.innerHTML;const now=h.w.Date.now;
 h.w.Date.now=()=>now()+2*60000;h.w.document.dispatchEvent(new h.w.Event('visibilitychange'));assert.match(card.querySelector('[data-elapsed]').textContent,/16 min/);assert.equal(card.dataset.age,'waiting');assert.equal(root.querySelector('[data-table^="takeaway-"]'),card);
 h.w.Date.now=()=>now()+17*60000;h.w.document.dispatchEvent(new h.w.Event('visibilitychange'));assert.equal(card.dataset.age,'late');h.close();
});

test('draft table selection resumes the same round without an error or send',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});const draft=h.app.state.draft;await h.click('expand');await h.click('table');assert.equal(h.app.state.expanded,false);assert.equal(h.app.state.draft,draft);assert.equal(h.errors.length,0);assert.equal(h.calls.some(c=>c.method==='post'),false);h.close();
});
test('changing tables offers review or explicit discard and preserves uncertain sends',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
 const other=async()=>{h.app.state.filter='all';h.app.state.expanded=false;await h.click('expand');h.w.document.querySelector('[data-table="t7"]').click();await flush();};
 await other();let d=h.w.document.querySelector('dialog');assert.match(d.textContent,/Naan/);d.querySelector('[type=submit]').click();await flush();assert.equal(h.app.state.expanded,false);assert.equal(h.app.state.draft.items.length,1);
 h.app.state.draft.intent={key:'pending'};await other();d=h.w.document.querySelector('dialog');assert.doesNotMatch(d.querySelector('footer').textContent,/Discard/);d.querySelector('[data-close]').click();delete h.app.state.draft.intent;
 await other();d=h.w.document.querySelector('dialog');Array.from(d.querySelectorAll('button')).find(b=>b.textContent==='Discard draft').click();await flush();assert.equal(h.app.state.draft,null);assert.ok(h.w.document.querySelector('.kv2-seating-dialog'));assert.equal(h.calls.some(c=>c.method==='post'),false);h.close();
});
test('an explicit ticket link bypasses only an empty saved-bill editor',async t=>{
 const h=setup();t.after(()=>h.close());
 const key='posnic.kot-v2.draft:http://localhost:b:owner';
 const empty={key:'existing',saleId:'b'.repeat(24),table:'7',items:[]};
 for(const extra of [{items:[{name:'Tea',quantity:1,price:25}]},{intent:{id:'pending'}},
  {saleId:null,guests:3},{extensionField:'retain'},{}]){
  const stored=JSON.stringify({...empty,...extra});
  h.app.state.draft=null;h.w.localStorage.setItem(key,stored);
  h.app.showDataTablePage(h.sale._id);await flush();
  if(Object.keys(extra).length){
   assert.equal(h.w.localStorage.getItem(key),stored);
   assert.ok(h.app.state.draft);
  }else{
   assert.equal(h.app.state.draft,null);
   assert.equal(h.w.localStorage.getItem(key),null);
   assert.equal(h.app.state.sale._id,h.sale._id);
  }
 }
 assert.equal(h.calls.filter(c=>c.method==='post').length,0);
});

test('an empty draft does not block a different table',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');h.app.state.filter='all';await h.click('expand');h.w.document.querySelector('[data-table="t7"]').click();await flush();assert.equal(h.app.state.draft,null);assert.ok(h.w.document.querySelector('.kv2-seating-dialog'));assert.equal(h.errors.length,0);h.close();
});

test('opening table orders waits for an explicit table selection',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();assert.equal(h.app.state.selected,null);assert.equal(h.app.state.sale,null);assert.ok(h.w.document.querySelector('.kv2-welcome'));await h.click('table');assert.equal(h.app.state.selected,h.sale._id);assert.ok(h.w.document.querySelector('[data-action=add]'));h.close();
});

test('sad chef plays only after a successful reviewed order cancellation',async t=>{
 const h=setup();
 t.after(()=>h.close());
 const P=h.w.PosnicPro,doc=h.w.document;
 h.w.eval(fs.readFileSync('frontend/static/script/js/modules/js/kothistory.js','utf8'));
 h.sale.order_revision=h.sale.updated_date;
 P.posCan=()=>true;
 const get=P.get;
 P.get=(o,...args)=>get(typeof o==='string'?{url:o}:o,...args);
 h.app.showDataTablePage();await flush();await h.click('table');
 let failWrite=true;
 const put=P.put;
 P.put=(o,done,fail)=>failWrite?fail({responseJSON:{message:'Offline'}}):put(o,done,fail);
 const cancel=async()=>{
    await h.click('actions');await h.click('cancel');
    const d=doc.querySelector('#kot-history-detail');
    assert.ok(d.open);
    d.querySelector('textarea').value='   ';
    d.querySelector('[data-confirm-cancel]').click();
    assert.ok(d.open);
    d.querySelector('details button').click();
    assert.equal(d.querySelector('textarea').value,'Customer requested');
    assert.ok(d.open);
    d.querySelector('[data-confirm-cancel]').click();
    await flush();
 };
 await cancel();
 assert.equal(h.effects.includes('cancelled'),false);
 failWrite=false;
 await cancel();
 assert.equal(h.effects.filter(e=>e==='cancelled').length,1);
 const writes=h.calls.filter(c=>c.url==='sales/updateOrder');
 assert.equal(writes.length,1);
 assert.equal(writes[0].body.status,'cancelled');
 assert.equal(writes[0].body.change_reason,'Customer requested');
});

test('confirmed order conflict unlocks and reconciles the draft instead of trapping saved retries',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});const key=h.app.state.draft.key;
 setup.failure=true;setup.failureResponse={message:'order_changed'};try{await h.click('send');assert.equal(h.app.state.draft.intent,undefined);assert.notEqual(h.app.state.draft.key,key);assert.equal(h.app.state.draft.items.length,1);assert.equal(h.effects.includes('sent'),false);await h.click('removeDraft');assert.equal(h.app.state.draft.items.length,0);}finally{setup.failure=false;setup.failureResponse=null;h.close();}
});

test('customer entry waits for pending-send recovery and opens automatically after rejection is reconciled',async()=>{
 const h=setup();h.w.$.fn.autocomplete=function(){return this;};h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});h.app.state.draft.intent={url:'sales/updateOrder',body:{}};
  saveFixtureRound(h);
 await h.click('customer');assert.equal(h.w.document.querySelector('[name=phone]'),null);assert.match(h.w.document.querySelector('dialog').textContent,/previous submission/);
 setup.failure=true;setup.failureResponse={message:'order_changed'};try{h.w.document.querySelector('dialog [type=submit]').click();await flush();assert.ok(h.w.document.querySelector('[name=phone]'));assert.equal(h.app.state.draft.items.length,1);assert.equal(h.app.state.draft.intent,undefined);}finally{setup.failure=false;setup.failureResponse=null;h.close();}
});


test('occupied-table refusal unlocks both new and restored sends for confirmed discard without another write',async()=>{
 for(const restored of [false,true]){
  const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
  const d=h.app.state.draft;delete d.saleId;d.table='6';d.dineType='Dine-in';const key=d.key;
  if(restored)d.intent={url:'sales/qrOrder',body:{idempotencyKey:key}};
  saveFixtureRound(h);
  setup.failure=true;setup.failureResponse={message:'Table 6 already has an open order. Add to it, or settle it first.'};
  try{await h.click('send');assert.equal(d.intent,undefined);assert.notEqual(d.key,key);assert.equal(d.items.length,1);assert.equal(h.effects.includes('sent'),false);const writes=h.calls.filter(c=>c.method==='post').length;await h.click('discard');
  assert.equal(h.app.state.draft,d);
  const confirm=h.w.document.querySelector('dialog[open] footer button');
  assert.equal(confirm.textContent,'Discard draft');
  confirm.click();await flush();
  assert.equal(h.app.state.draft,null);assert.equal(h.calls.filter(c=>c.method==='post').length,writes);}finally{setup.failure=false;setup.failureResponse=null;h.close();}
 }
});

test('send recovery closes after an occupied-table rejection and allows confirmed discard',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
 const d=h.app.state.draft;delete d.saleId;d.table='6';d.intent={url:'sales/qrOrder',body:{idempotencyKey:d.key}};
  saveFixtureRound(h);
 setup.failure=true;setup.failureResponse={message:'Table 6 already has an open order. Add to it, or settle it first.'};
 try{await h.click('discard');h.w.document.querySelector('dialog[open] [type=submit]').click();await flush();assert.equal(h.w.document.querySelector('dialog[open]'),null);assert.equal(d.intent,undefined);await h.click('discard');
  assert.equal(h.app.state.draft,d);
  const confirm=h.w.document.querySelector('dialog[open] footer button');
  assert.equal(confirm.textContent,'Discard draft');
  confirm.click();await flush();
  assert.equal(h.app.state.draft,null);}finally{setup.failure=false;setup.failureResponse=null;h.close();}
});


test('off-menu entry checks a saved send before collecting fields or creating a product',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
 h.app.state.draft.intent={url:'sales/updateOrder',body:{}};
  saveFixtureRound(h);
 await h.click('offmenu');assert.equal(h.w.document.querySelector('dialog[open] [name=price]'),null);assert.match(h.w.document.querySelector('dialog[open]').textContent,/previous submission/);assert.equal(h.calls.some(c=>c.url==='items/instanceItemInsert'),false);
 setup.failure=true;setup.failureResponse={message:'order_changed'};
 try{h.w.document.querySelector('dialog[open] [type=submit]').click();await flush();assert.equal(h.app.state.draft.intent,undefined);setup.failure=false;await h.click('offmenu');h.w.document.querySelector('dialog[open] [name=name]').value='Soup';h.w.document.querySelector('dialog[open] [name=price]').value='25';h.w.document.querySelector('dialog[open] form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.app.state.draft.items.length,2);assert.equal(h.calls.filter(c=>c.url==='items/instanceItemInsert').length,1);assert.equal(h.w.document.querySelector('dialog[open]'),null);}finally{setup.failure=false;setup.failureResponse=null;h.close();}
});

test('floor counts distinguish one, many and omitted guests and respect operator language',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const doc=h.w.document;
    h.sale.table_quantity=1;
    h.sale.person_count=1;
    h.app.showDataTablePage();
    await flush();
    await h.click('table');
    const counts=()=>doc.querySelector('.kv2-table small').textContent;
    assert.equal(counts(),'1 item · 1 guest');
    assert.match(doc.querySelector('.kv2-order header small').textContent,/1 guest/);
    h.sale.table_quantity=2.5;
    h.sale.person_count=3;
    await h.app.refresh();
    assert.equal(counts(),'2.5 items · 3 guests');
    h.sale.person_count=0;
    await h.app.refresh();
    assert.equal(counts(),'2.5 items');
    doc.documentElement.lang='de_DE';
    h.w.PosnicPro.i18n.t=(key,defaultText)=>key==='lang_items'?'Artikel':defaultText;
    await h.app.refresh();
    assert.equal(counts(),'Artikel 2,5');
    doc.documentElement.lang='ar';
    h.w.PosnicPro.i18n.t=(key,defaultText)=>key==='lang_items'?'أصناف':defaultText;
    await h.app.refresh();
    assert.equal(counts(),'أصناف '+new Intl.NumberFormat('ar').format(2.5));
    assert.ok(doc.querySelector('.kv2-table small bdi'));
});

test('floor Actions transfers only the selected ticket and never treats an unknown choice as cancellation',async t=>{
    const h=setup();
    t.after(()=>h.close());
    h.app.showDataTablePage();
    await flush();
    await h.click('table');
    const doc=h.w.document;
    const calls=[];
    h.w.PosnicPro.kotWorkspace.transfer=async id=>calls.push(id);
    const reviews=[];
    h.w.PosnicPro.kothistory={cancel:(...args)=>reviews.push(args)};
    await h.click('actions');
    const oldChoice=doc.querySelector('#kv2-actions-menu [data-action=transfer]');
    const selected=h.app.state.sale;
    h.app.state.sale={...selected,_id:'another-ticket'};
    oldChoice.click();
    h.app.state.sale=selected;
    await flush();
    assert.deepEqual(calls,[]);
    assert.equal(doc.querySelector('dialog'),null);
    for(const action of ['transfer','unknown','cancel']){
        await h.click('actions');
        const choice=doc.querySelector('#kv2-actions-menu [data-action=transfer]');
        choice.dataset.action=action;
        choice.click();
        await flush();
        assert.equal(doc.querySelector('dialog'),null,action);
        assert.equal(reviews.length,action==='cancel'?1:0);
        assert.deepEqual(calls,[h.sale._id]);
    }
    const [id,origin,valid,,options]=reviews[0];
    assert.equal(id,h.sale._id);
    assert.equal(origin,doc.querySelector('.kv2-order [data-action=actions]'));
    assert.equal(options.requireReason,true);
    assert.ok(options.reasons.includes('Duplicate order'));
    assert.equal(valid(),true);
    h.w.PosnicPro.aclLoaded=()=>true;
    h.w.PosnicPro.checkAccess=(_module,access)=>access==='read';
    assert.equal(valid(),false);
    h.w.PosnicPro.checkAccess=()=>true;
    h.app.state.sale={...selected,_id:'other'};
    assert.equal(valid(),false);
    h.app.state.sale=selected;
    h.w.location.hash='#/kot_v2/other';
    assert.equal(valid(),false);
    assert.equal(h.calls.some(c=>c.method==='post'||c.method==='put'),false);
});

test('actions opens an anchored icon list and Escape restores trigger focus',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('actions');const menu=h.w.document.querySelector('#kv2-actions-menu');assert.ok(menu);assert.equal(h.w.document.querySelector('dialog'),null);assert.equal(menu.querySelectorAll('button svg').length,5);assert.ok(menu.querySelector('[data-action=cancel].kv2-danger'));menu.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));assert.equal(h.w.document.activeElement.dataset.action,'guests');menu.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(h.w.document.querySelector('#kv2-actions-menu'),null);assert.equal(h.w.document.activeElement.dataset.action,'actions');h.close();
});

test('kitchen payment success dismisses the receipt in favour of a message and animation',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();
 Object.defineProperty(h.w.document.querySelector('#kot_v2'),'offsetParent',{get:()=>h.w.document.body});
 const event=new h.w.CustomEvent('captain:payment-recorded',{cancelable:true,detail:{message:'Payment recorded · Change to return: ₹20.00'}});
 assert.equal(h.w.dispatchEvent(event),false);await flush();
 assert.ok(h.errors.includes('Payment recorded · Change to return: ₹20.00'));assert.ok(h.effects.includes('payment'));h.close();
});

test('visible Split payment opens the selected unpaid table once and is absent when paid',async()=>{
 const h=setup();
 try {
  const calls=[];
  h.w.CaptainPayments={open:()=>assert.fail('must review shares first')};
  h.w.PosnicPro.kotWorkspace.split=async key=>calls.push(key);
  h.app.showDataTablePage();await flush();await h.click('table');
  await h.click('split');
  assert.deepEqual(calls,[h.sale.table_number]);
  h.sale.payment_status='Paid';await h.app.refresh();
  assert.equal(h.w.document.querySelector('.kv2-order [data-action=split]'),null);
 } finally {h.close();}
});

test('compact order menu keeps both print destinations separate and ignores repeated clicks',async t=>{
 const h=setup();t.after(()=>h.close());
 const doc=h.w.document,prints=[];
 h.app.showDataTablePage();await flush();await h.click('table');
 h.w.PosnicPro.kot.printKOTReceipt=id=>prints.push(['bill',id]);
 h.w.PosnicPro.kot.printKOTSlip=id=>prints.push(['kitchen',id]);
 const show=async()=>{
  doc.querySelector('.kv2-order').classList.add('kv2-compact-bill');
  await h.click('actions');
  return doc.querySelector('#kv2-actions-menu');
 };
 for(const action of ['printBill','printKOT']){
  const menu=await show();
  const button=menu.querySelector('[data-action='+action+']');
  assert.equal(menu.querySelectorAll('[data-action='+action+']').length,1);
  assert.equal(menu.querySelector('button:last-child').dataset.action,'cancel');
  button.click();button.click();await flush();
  assert.equal(doc.querySelector('#kv2-actions-menu'),null);
 }
 assert.deepEqual(prints,[['bill',h.sale._id],['kitchen',h.sale._id]]);
});

test('recorded table shares keep service, receipts and collection without inviting a new split',async()=>{
 const h=setup();
 try {
  Object.assign(h.sale,{partial_check:true,payment_pending:13.39,paid_amount:67.50,sales_total:80.89,
   captain_payment_plan:'plan',captain_payments:[{id:'p'}]});
  h.app.showDataTablePage();await flush();await h.click('table');
  const find=a=>h.w.document.querySelector('.kv2-order [data-action="'+a+'"]');
  for(const action of ['split','move','merge','again','editLine','cancelLine','discount','add','customer','charges','notes'])
   assert.equal(!!find(action),false,action);
  for(const action of ['pay','serve','actions','tab'])assert.ok(find(action),action);
  await h.click('actions');
  const menu=h.w.document.querySelector('#kv2-actions-menu');
  assert.deepEqual([...menu.querySelectorAll('button')].map(el=>el.dataset.action),['printBill','printKOT','handover']);
  const prints=[];
  h.w.PosnicPro.kot.printKOTReceipt=id=>prints.push(['bill',id]);
  h.w.PosnicPro.kot.printKOTSlip=id=>prints.push(['kitchen',id]);
  menu.querySelector('[data-action=printBill]').click();await flush();
  await h.click('actions');
  h.w.document.querySelector('#kv2-actions-menu [data-action=printKOT]').click();await flush();
  assert.deepEqual(prints,[['bill',h.sale._id],['kitchen',h.sale._id]]);
  h.w.document.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'F2',bubbles:true}));
  assert.ok(!h.app.state.draft);
  assert.match(h.w.document.querySelector('.kv2-order footer').textContent,/Remaining balance.*13[.,]39/);
 }finally{h.close();}
});

test('a credit balance alone does not reserve an ordinary bill',async()=>{
 const h=setup();
 try {
  Object.assign(h.sale,{partial_check:true,payment_pending:40.44,paid_amount:40.45,sales_total:80.89});
  h.app.showDataTablePage();await flush();await h.click('table');
  for(const action of ['add','split','editLine','discount','actions','pay'])
   assert.ok(h.w.document.querySelector('.kv2-order [data-action="'+action+'"]'),action);
 }finally{h.close();}
});

test('a paused split refreshes only the matching table and puts the unpaid balance beside Pay',async()=>{
 const h=setup();
 try {
  h.app.showDataTablePage();await flush();await h.click('table');
  const doc=h.w.document;
  Object.defineProperty(doc.querySelector('#kot_v2'),'offsetParent',{get:()=>doc.body});
  const pause=(branchId,table)=>h.w.dispatchEvent(new h.w.CustomEvent('captain:payment-paused',{detail:{branchId,table}}));
  const start=h.calls.length;
  pause('other','6');pause('b','7');await flush();
  assert.equal(h.calls.length,start);
  Object.assign(h.sale,{partial_check:true,payment_pending:40.44,paid_amount:40.45,sales_total:80.89});
  pause('b','6');await flush();
  assert.equal(doc.activeElement,doc.querySelector('.kv2-order [data-action=pay]'));
  assert.match(doc.querySelector('.kv2-order footer').textContent,/Remaining balance.*40[.,]44/);
  assert.match(doc.querySelector('.kv2-bill-summary').textContent,/Total.*80[.,]89.*Paid.*40[.,]45/);
 }finally{h.close();}
});

test('partial collection keeps Continue, final collection shows change once and focuses the receipt',async()=>{
 const h=setup();
 try {
  h.app.showDataTablePage();await flush();await h.click('table');
  const doc=h.w.document;
  Object.defineProperty(doc.querySelector('#kot_v2'),'offsetParent',{get:()=>doc.body});
  const notify=remaining=>h.w.dispatchEvent(new h.w.CustomEvent('captain:payment-recorded',{
   cancelable:true,detail:{remaining,method:'Cash',amountText:'₹80,89',changeText:'₹19,11',message:'Payment recorded'}
  }));
  assert.equal(notify(500),true);
  assert.equal(h.app.state.selected,h.sale._id);
  assert.equal(doc.querySelector('.kv2-paid'),null);
  assert.equal(notify(0),false);await flush();
  assert.equal(doc.activeElement,doc.querySelector('.kv2-paid h2'));
  const text=doc.querySelector('.kv2-paid').textContent;
  assert.match(text,/Table 6 · Payment recorded/);
  assert.match(text,/Cash · ₹80,89/);
  assert.equal(doc.querySelector('.kv2-settled'),null);
  assert.equal(text.split('₹19,11').length,2);
  assert.equal(h.errors.includes('Payment recorded'),false);
 } finally {h.close();}
});

test('a recovered payment identifies the settled table even after it disappears from open orders',async t=>{
 const h=setup();
 t.after(h.close);
 h.app.showDataTablePage();await flush();
 const doc=h.w.document;
 Object.defineProperty(doc.querySelector('#kot_v2'),'offsetParent',{get:()=>doc.body});
 assert.equal(h.app.state.sale,null);
 const notify=(table,displayTable)=>h.w.dispatchEvent(new h.w.CustomEvent('captain:payment-recorded',{
  cancelable:true,detail:{table,displayTable,remaining:0,method:'Cash',amountText:'₹11.01',message:'Payment recorded'}
 }));
 assert.equal(notify('Patio <B>', 'Patio <B>'),false);await flush();
 const heading=()=>doc.querySelector('.kv2-paid h2');
 assert.match(heading().textContent,/Table Patio <B> · Payment recorded/);
 assert.equal(heading().querySelector('b'),null);
 assert.equal(notify('takeaway:private-id','Take Away T-42'),false);await flush();
 assert.match(heading().textContent,/Take Away T-42 · Payment recorded/);
 assert.equal(notify('takeaway:private-id'),false);await flush();
 assert.doesNotMatch(heading().textContent,/private-id/);
});

test('confirmed payment leaves a persistent success state until the cashier chooses a table',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');
 Object.defineProperty(h.w.document.querySelector('#kot_v2'),'offsetParent',{get:()=>h.w.document.body});
 h.w.dispatchEvent(new h.w.CustomEvent('captain:payment-recorded',{cancelable:true,detail:{remaining:0,message:'Payment recorded'}}));await flush();
 for(let i=0;i<2;i++){
  await h.app.refresh();assert.equal(h.app.state.selected,null);assert.equal(h.app.state.sale,null);
  assert.match(h.w.document.querySelector('.kv2-welcome').textContent,/Table 6.*Payment recorded/);
  assert.equal(h.w.document.querySelector('[data-action=pay]'),null);
 }
 assert.equal(h.app.state.sales.length,1);await h.click('table');assert.equal(h.app.state.selected,h.sale._id);assert.equal(h.app.state.paymentMessage,'');assert.ok(h.w.document.querySelector('[data-action=pay]'));h.close();
});

test('custom names cannot bypass occupied-table checks before choosing dishes',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('new');
 const modal=h.w.document.querySelector('dialog');modal.querySelector('[name=custom]').value='6';modal.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
 assert.equal(h.app.state.draft,null);assert.match(modal.querySelector('[role=alert]').textContent,/no longer available/);assert.equal(h.calls.some(c=>c.method==='post'),false);h.close();
});

test('a refused occupied table can be changed without losing draft items, notes or customer',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
 const d=h.app.state.draft;d.saleId=null;d.table='6';d.guests=3;d.dineType='Dine-in';d.items[0].item_description='No onion';d.customer={name:'Guest',phone:'123'};
  saveFixtureRound(h);
 setup.failure=true;setup.failureResponse={message:'Table 6 already has an open order. Add to it, or settle it first.'};
 try{await h.click('send');assert.equal(d.intent,undefined);assert.ok(h.w.document.querySelector('[data-action=changeDraftTable]'));}finally{setup.failure=false;setup.failureResponse=null;}
 const priorKey=d.key;await h.click('changeDraftTable');const modal=h.w.document.querySelector('dialog');assert.equal(modal.querySelector('[name=guests]').value,'3');modal.querySelector('[value=t7]').checked=true;modal.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
 assert.equal(h.app.state.draft,d);assert.equal(d.table,'7');assert.equal(d.tableId,'t7');assert.equal(d.items[0].item_description,'No onion');assert.equal(d.customer.name,'Guest');assert.equal(d.guests,3);assert.notEqual(d.key,priorKey);assert.equal(d.tableConflict,undefined);assert.equal(h.calls.filter(c=>c.method==='post').length,1);h.close();
});

test('table availability is checked again if another device takes it while the picker is open',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('new');
 const original=h.w.PosnicPro.get;h.w.PosnicPro.get=(options,done,fail)=>original(options,result=>{if(options.url==='captain/v1/tables')result.data.tables.find(t=>t.id==='t7').status='occupied';done(result);},fail);
 const modal=h.w.document.querySelector('dialog');modal.querySelector('[value=t7]').checked=true;modal.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
 assert.equal(h.app.state.draft,null);assert.match(modal.querySelector('[role=alert]').textContent,/no longer available/);assert.equal(h.calls.some(c=>c.method==='post'),false);h.close();
});

test('customer chooser separates search, new details and walk-in with explicit actions',async()=>{
 const h=setup();let searchConfig;h.w.$.fn.autocomplete=function(config){if(typeof config==='object')searchConfig=config;return this;};h.app.showDataTablePage();await flush();await h.click('table');await h.click('customer');
 const modal=h.w.document.querySelector('dialog'),submit=modal.querySelector('[type=submit]');
 assert.equal(modal.querySelector('[data-customer-panel=new]').hidden,true);assert.equal(submit.disabled,true);
 searchConfig.onSelect({version:0,data:{id:'person',name:'Anita',phone:'123'}});assert.equal(submit.disabled,false);assert.equal(submit.textContent,'Use this customer');assert.match(modal.querySelector('[data-selected-customer]').textContent,/Anita/);
 modal.querySelector('#kv2-customer-search').dispatchEvent(new h.w.Event('input'));assert.equal(submit.disabled,true);
 modal.querySelector('[data-customer-mode=new]').click();assert.equal(modal.querySelector('[data-customer-panel=new]').hidden,false);assert.equal(submit.textContent,'Add to order');
 modal.querySelector('[data-customer-mode=walkin]').click();assert.equal(submit.textContent,'Use walk-in customer');modal.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
 const saved=h.calls.find(c=>c.url==='sales/orderCustomer').body;assert.equal(saved.customerId,undefined);assert.equal(saved.name,'');assert.equal(saved.phone,'');h.close();
});

test('table action dialogs retain selected table context while new-order picker does not inherit it',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('discount');
 assert.equal(h.w.document.querySelector('.kv2-action-context').textContent,'Table 6');h.w.document.querySelector('dialog').close();
 await h.click('new');assert.equal(h.w.document.querySelector('dialog .kv2-action-context'),null);h.close();
});

test('opening KOT again clears the previous table until an explicit table click',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();
 assert.equal(h.app.state.sale,null);assert.ok(h.w.document.querySelector('.kv2-welcome'));
 await h.click('table');assert.equal(h.app.state.sale._id,h.sale._id);
 const reads=h.calls.filter(c=>c.url==='sales/'+h.sale._id).length;
 h.app.showDataTablePage();await flush();await h.app.refresh();
 assert.equal(h.app.state.selected,null);assert.equal(h.app.state.sale,null);
 assert.ok(h.w.document.querySelector('.kv2-welcome'));assert.equal(h.w.document.querySelector('[data-action=pay]'),null);
 assert.equal(h.calls.filter(c=>c.url==='sales/'+h.sale._id).length,reads);
 await h.click('table');assert.equal(h.app.state.sale._id,h.sale._id);h.close();
});

test('confirmed payment art follows the actual tender and clears when an order is opened', async () => {
 const h=setup();h.app.showDataTablePage();await flush();
 Object.defineProperty(h.w.document.querySelector('#kot_v2'),'offsetParent',{get:()=>h.w.document.body});
 for (const method of ['Cash','Card','Upi','Mixed']) {
  h.w.dispatchEvent(new h.w.CustomEvent('captain:payment-recorded',{cancelable:true,detail:{method,message:'Payment recorded'}}));await flush();
  assert.equal(h.w.document.querySelector('[data-payment-art]').getAttribute('data-payment-art'),method);
  assert.equal(h.w.document.querySelector('.kv2-cloche'),null);
  assert.match(h.w.document.querySelector('.kv2-welcome h2').textContent,method==='Mixed'?/Payment recorded/:new RegExp(method==='Upi'?'UPI':method));
 }
 h.app.showDataTablePage();await flush();assert.equal(h.w.document.querySelector('[data-payment-art]'),null);h.close();
});

test('takeaway opens with guest count focused and selected, and add-again and discount do likewise', async()=>{
 const h=setup();
 try {
 const selected=[];h.w.HTMLInputElement.prototype.select=function(){selected.push(this);};
 h.app.showDataTablePage();await flush();await h.click('takeaway');
 let input=h.w.document.querySelector('dialog [name=guests]');assert.equal(input.value,'');assert.equal(h.w.document.activeElement,input);assert.ok(selected.includes(input));
 h.w.document.querySelector('dialog').close();h.app.state.selected=h.sale._id;await h.app.refresh();
 await h.click('again');input=h.w.document.querySelector('dialog [name=qty]');assert.equal(input.value,'1');assert.equal(h.w.document.activeElement,input);assert.ok(selected.includes(input));
 h.w.document.querySelector('dialog').close();await h.click('discount');input=h.w.document.querySelector('dialog [name=amount]');assert.equal(h.w.document.activeElement,input);assert.ok(selected.includes(input));
 } finally {h.close();}
});

test('changing customer modes keeps new details separate and rejects delayed selections',async t=>{
 const h=setup();t.after(()=>h.close());
 let config;
 h.w.$.fn.autocomplete=function(value){if(typeof value==='object')config=value;return this;};
 h.app.showDataTablePage();await flush();await h.click('table');
 Object.assign(h.app.state.sale,{customer_id:'saved',customer_name:'Anita',customer_phone:'123'});
 await h.click('customer');
 const modal=h.w.document.querySelector('dialog'),get=sel=>modal.querySelector(sel);
 const choose=mode=>get('[data-customer-mode='+mode+']').click();
 const stale={version:0,data:{id:'late',name:'Delayed',phone:'987'}};
 choose('new');
 assert.equal(h.w.document.activeElement,get('[name=name]'));
 assert.equal(get('[name=name]').value,'');
 assert.equal(get('[name=phone]').value,'');
 get('[name=name]').value='New guest';
 get('[name=phone]').value='456';
 choose('find');
 config.onSelect(stale);
 assert.equal(get('[type=submit]').disabled,true);
 choose('new');
 config.onSelect(stale);
 get('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
 const saved=h.calls.find(c=>c.url==='sales/orderCustomer').body;
 assert.equal(saved.customerId,undefined);
 assert.equal(saved.name,'New guest');
 assert.equal(saved.phone,'456');
});

test('reopening an unsaved guest focuses their name and isolates mixed-script search results',async t=>{
 const h=setup();t.after(()=>h.close());
 let config;
 h.w.$.fn.autocomplete=function(value){if(typeof value==='object')config=value;return this;};
 h.app.showDataTablePage();await flush();await h.click('table');
 Object.assign(h.app.state.sale,{customer_id:null,customer_name:'ريم',customer_phone:'+123'});
 await h.click('customer');
 const modal=h.w.document.querySelector('dialog');
 assert.equal(h.w.document.activeElement,modal.querySelector('[name=name]'));
 assert.equal(h.w.document.activeElement.value,'ريم');
 assert.equal(modal.querySelector('[name=phone]').value,'+123');
 const result=h.w.document.createElement('div');
 result.innerHTML=config.formatResult({data:{name:'ريم <img>',phone:'+123 <em>'}});
 assert.equal(result.querySelector('img,em'),null);
 assert.equal(result.querySelector('bdi[dir=ltr]').textContent,'+123 <em>');
});

test('staff without customer read start with order-only details and cannot browse',async t=>{
 const h=setup();t.after(()=>h.close());
 h.w.PosnicPro.userACL={customer:{read:false}};
 let browsed=false;
 h.w.$.fn.autocomplete=function(action){if(action==='onValueChange')browsed=true;return this;};
 h.app.showDataTablePage();await flush();await h.click('table');
 Object.assign(h.app.state.sale,{customer_id:'saved',customer_name:'Existing',customer_phone:'123'});
 await h.click('customer');
 const modal=h.w.document.querySelector('dialog'),find=modal.querySelector('[data-customer-mode=find]');
 assert.equal(find.hidden,true);
 assert.equal(modal.querySelector('[name=name]').value,'');
 assert.equal(modal.querySelector('[name=phone]').value,'');
 find.click();
 assert.equal(browsed,false);
 assert.equal(modal.querySelector('[data-customer-panel=find]').hidden,true);
 modal.querySelector('[data-customer-mode=walkin]').click();
 assert.equal(modal.querySelector('[type=submit]').disabled,false);
});

test('customer suggestions expose the full twelve-row page inside the form and ignore stale searches',async()=>{
 const h=setup();let config,initial=false;
 try {
 h.w.$.fn.autocomplete=function(value){if(typeof value==='object')config=value;if(value==='onValueChange')initial=true;return this;};
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('customer');
 const modal=h.w.document.querySelector('dialog');assert.equal(initial,true);assert.equal(config.minChars,0);assert.equal(config.appendTo,modal.querySelector('[data-customer-results]'));assert.ok(config.appendTo.closest('section'));
 const requests=[];h.w.PosnicPro.get=(o,done)=>requests.push({o,done});let defaults;
 config.lookup('',r=>defaults=r);assert.equal(requests[0].o.url,'customers/getCustomersAjaxList');assert.equal(requests[0].o.data.picker,'1');assert.equal(requests[0].o.data.limit,12);
 requests[0].done({type:'success',data:{suggestions:Array.from({length:12},(_,i)=>({id:'id'+i,name:'Customer '+i,phone:'123'}))}});await flush();assert.equal(defaults.suggestions.length,12);assert.equal(defaults.suggestions[0].data.id,'id0');
 let old=false,latest=false;config.lookup('a',()=>old=true);config.lookup('ab',()=>latest=true);
 requests[2].done({suggestions:[{id:'new',name:'Ab'}]});await flush();requests[1].done({suggestions:[{id:'old',name:'A'}]});await flush();assert.equal(latest,true);assert.equal(old,false);
 } finally {h.close();}
});

test('after sending, the matching round keeps its place when another till adds a later round',async t=>{
 const h=setup();t.after(()=>h.close());
 h.app.showDataTablePage();await flush();await h.click('table');
 await h.click('again');
 const doc=h.w.document;
 doc.querySelector('dialog form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));
 await flush();
 const mine=h.app.state.draft.items[0].line_id;
 h.w.PosnicPro.post=(o,ok)=>{
  assert.equal(o.url,'sales/updateOrder');
  for(const [id,line_key] of [['c1',mine],['c2','other']]){
   h.sale.restaurant_details.rounds.push({id,items:[{id:id+'i0',line_key,name:'Tea',quantity:1,remaining:1,served:0}]});
  }
  ok({type:'success',data:{}});
 };
 await h.click('send');
 const rounds=doc.querySelectorAll('.kv2-round');
 assert.equal(rounds.length,3);
 assert.ok(rounds[1].querySelector('.kv2-round-feedback'));
 assert.equal(rounds[2].querySelector('.kv2-round-feedback'),null);
 assert.equal(h.effects.filter(effect=>effect==='sent').length,1);
});

test('bill breakdown shows saved tax labels, charges and the full discount',async()=>{
 const h=setup();h.sale.items[0].tax_name='GST';h.sale.items[0].tax_rate=5;h.sale.items[0].tax_amount=3;h.sale.tax=3;h.sale.charges=[{name:'Parcel',amount:10}];h.sale.discount=2;h.sale.sale_extra_discount=4;
 h.app.showDataTablePage();await flush();await h.click('table');const bill=h.w.document.querySelector('.kv2-breakdown');assert.match(bill.textContent,/GST \(5%\)/);assert.match(bill.textContent,/Parcel/);assert.match(bill.textContent,/₹10.00/);assert.match(bill.textContent,/Discount ₹6.00/);assert.ok(bill.querySelector('[data-action=charges]'));h.close();
});
test('compact bill distinguishes real kitchen instructions from an empty note',async t=>{
 const h=setup();t.after(()=>h.close());
 const doc=h.w.document;
 h.app.showDataTablePage();await flush();await h.click('table');
 assert.ok(doc.querySelector('.kv2-bill-notes .kv2-empty-note'));
 assert.ok(doc.querySelector('.kv2-bill-actions [data-action=notes]'));
 const note='بدون حليب · Tea <hot>';
 h.sale.restaurant_details={preparation_note:note};
 await h.app.refresh();
 assert.equal(doc.querySelector('.kv2-bill-notes .kv2-empty-note'),null);
 assert.equal(doc.querySelector('.kv2-bill-notes bdi').textContent,note);
 assert.ok(doc.querySelector('.kv2-bill-actions [data-action=notes]'));
});

test('unnamed saved tax uses one local label and isolates amounts from mixed-script charge names',async t=>{
 const h=setup();t.after(()=>h.close());
 h.w.PosnicPro.i18n.t=(key,fallback)=>key==='lang_module_tax'?'الضريبة':fallback;
 Object.assign(h.sale.items[0],{tax_name:'',tax_rate:5,tax_amount:3});
 Object.assign(h.sale,{tax:3,charges:[{name:'تغليف <Pack>',amount:12}]});
 h.app.showDataTablePage();await flush();await h.click('table');
 const bill=h.w.document.querySelector('.kv2-bill-summary');
 assert.equal(bill.textContent.split('الضريبة').length,2);
 assert.match(bill.textContent,/الضريبة \(5%\)/);
 assert.equal(bill.querySelector('pack'),null);
 assert.ok([...bill.querySelectorAll('span bdi')].some(el=>el.textContent==='تغليف <Pack>'));
 assert.equal(bill.querySelectorAll('b bdi[translate=no]').length,bill.querySelectorAll('p').length);
});
for(const mode of ['save','print','reject','printer','refresh','stale','switch']) {
 test('discount save and bill printing stay separate after '+mode,async t=>{
  const h=setup();t.after(h.close);
  const p=h.w.PosnicPro,doc=h.w.document,prints=[];
  const get=p.get;
  let writes=0;
  p.post=(o,ok,bad)=>{
   assert.equal(o.url,'sales/updateOrder');
   writes++;
   if(mode==='reject')return bad({responseJSON:{message:'Rejected'}});
   const update=JSON.parse(o.data);
   Object.assign(h.sale,{extra_discount:mode==='stale'?9:update.extra_discount,
    extra_discount_type:update.extra_discount_type,discount_description:update.discount_description});
   if(mode==='refresh')p.get=(_o,_ok,fail)=>fail({responseJSON:{message:'Offline'}});
   ok({type:'success'});
  };
  p.receiptDesigner={async printSale(sale,paper,bill,options){
   if(mode==='switch')h.w.location.hash='#/customers';
   options.beforeDispatch();
   prints.push({sale,paper,bill,options});
   if(mode==='printer')throw Error('Disconnected');
  }};
  h.app.showDataTablePage();await flush();await h.click('table');await h.click('discount');
  const modal=doc.querySelector('dialog'),form=modal.querySelector('form');
  const save=modal.querySelector('[type=submit]'),print=modal.querySelector('[data-save-print]');
  assert.ok(print);assert.notEqual(save,print);
  modal.querySelector('[name=amount]').value='10';
  modal.querySelector('[name=reason]').value='Service delay';
  const button=mode==='save'?save:print;
  button.click();button.click();
  await flush();await flush();
  p.get=get;
  assert.equal(writes,1);
  assert.equal(prints.length,['print','printer'].includes(mode)?1:0);
  if(prints.length){
   assert.equal(prints[0].sale.extra_discount,10);
   assert.equal(prints[0].sale._id,h.sale._id);
   assert.equal(prints[0].bill,true);
   assert.equal(prints[0].options.preserveWorkspace,true);
   assert.equal(prints[0].options.propagateFailure,true);
  }
  assert.equal(modal.open,mode==='reject');
  if(mode==='reject'){
   assert.ok(!print.disabled&&!save.disabled);
   assert.match(form.querySelector('[role=alert]').textContent,/Rejected/);
  }
  if(['printer','refresh','stale'].includes(mode))assert.match(h.errors.join(' '),/Saved/);
 });
}

test('bill discounts keep a fixed price distinct from a percentage across currencies',async t=>{
 const h=setup();t.after(()=>h.close());
 h.w.document.documentElement.lang='de';
 const yen=h.w.PosnicPro.kot.tableFormat({currencyCode:'JPY',currencyDigits:0});
 assert.equal(yen.readDiscount('١٢٫٥',true),12.5);
 assert.equal(yen.readDiscount('12,50',true),12.5);
 assert.equal(yen.readDiscount('0',false),0);
 assert.equal(yen.readDiscount('125',false),125);
 assert.ok(Number.isNaN(yen.readDiscount('12,5',false)));
 for(const raw of ['100,01','1.111','-1','1e2',''])assert.ok(Number.isNaN(yen.readDiscount(raw,true)),raw);
 Object.assign(h.sale,{extra_discount:25,extra_discount_type:'price'});
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('discount');
 assert.equal(h.w.document.querySelector('dialog [name=type]').value,'amount');
 assert.equal(h.w.document.querySelector('dialog [name=amount]').value,'25');
});

test('charge input accepts local currency digits and rejects grouping, excess precision and invalid numbers',t=>{
 const h=setup();t.after(()=>h.close());
 h.w.document.documentElement.lang='de';
 const euro=h.w.PosnicPro.kot.tableFormat({currencyCode:'EUR',currencyDigits:2});
 assert.equal(euro.readCharge('12,40'),12.4);
 assert.equal(euro.readCharge('١٢٫٤٠'),12.4);
 for(const input of ['0','1.234','1.000,00','12,','1e2','-1','NaN','1 000'])assert.ok(Number.isNaN(euro.readCharge(input)),input);
 const yen=h.w.PosnicPro.kot.tableFormat({currencyCode:'JPY',currencyDigits:0});
 assert.equal(yen.readCharge('100'),100);
 assert.ok(Number.isNaN(yen.readCharge('10,5')));
});

test('same-name charges preserve their own tax when deleting a row and leave system charges to the server',async t=>{
 const h=setup();t.after(()=>h.close());
 const row={name:'Handling',amount:20,taxed:true,tax_amount:1,tax_name:'VAT 5',source:'manual'};
 const second={...row,tax_name:'VAT 10',tax_amount:2};
 Object.assign(h.sale,{charges:[{name:'Delivery',amount:30,source:'outlet'},row,second,
    {name:'Parcel',amount:12,source:'parcel'}]});
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('charges');
 const modal=h.w.document.querySelector('.kv2-charge-dialog');
 assert.equal(modal.querySelectorAll('.kv2-charge-row').length,2);
 assert.equal(modal.querySelector('[data-add-charge]').hidden,true);
 modal.querySelector('[data-remove-charge]').click();
 assert.equal(modal.querySelector('[name=charge-name]'),h.w.document.activeElement);
 assert.equal(modal.querySelector('option:checked').textContent,'VAT 10');
 modal.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
 assert.deepEqual(h.calls.find(c=>c.url==='sales/updateOrder').body.charges,[second]);
});

test('automatic charges and transfer allocations do not offer an unusable charge editor',async t=>{
 const h=setup();t.after(()=>h.close());
 h.sale.charges=[{name:'Parcel',amount:15,source:'parcel'}];
 h.app.showDataTablePage();await flush();await h.click('table');
 const button=()=>h.w.document.querySelector('.kv2-order [data-action=charges]');
 assert.equal(button(),null);
 assert.match(h.w.document.querySelector('.kv2-bill-summary').textContent,/Parcel/);
 h.sale.charges=[{name:'Packing',amount:20,source:'manual'}];
 h.sale.captain_transfer_allocation={};
 await h.app.refresh();
 assert.equal(button(),null);
});

test('additional charges save named values with revision',async()=>{
 const h=setup();const localGet=h.w.PosnicPro.local.get;h.w.PosnicPro.local.get=k=>k==='general_settings'?'{"custom_charges_enable":true}':localGet(k);h.app.showDataTablePage();await flush();await h.click('table');await h.click('charges');const d=h.w.document.querySelector('dialog');assert.ok(d);d.querySelector('[name=charge-name]').value='Parcel';d.querySelector('[name=charge-amount]').value='10';d.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();const request=h.calls.find(c=>c.url==='sales/updateOrder');assert.equal(request.body.charges[0].amount,10);assert.equal(request.body.charges[0].name,'Parcel');assert.equal(request.body.seen_at,h.sale.updated_date);h.close();
});

test('group tax components share the saved tax amount without adding it twice',async()=>{
 const h=setup();Object.assign(h.sale.items[0],{tax:5,tax_amount:3.01,tax_fields:[{tax_name:'CGST',tax_value:2.5},{tax_name:'SGST',tax_value:2.5}]});h.sale.tax=3.01;
 h.app.showDataTablePage();await flush();await h.click('table');const rows=h.w.document.querySelectorAll('.kv2-tax-detail');assert.equal(rows.length,2);assert.match(rows[0].textContent,/CGST \(2.5%\).*1.51/);assert.match(rows[1].textContent,/SGST \(2.5%\).*1.50/);h.close();
});

test('additional charges respect the existing disabled setting',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');assert.equal(h.w.document.querySelector('[data-action=charges]'),null);assert.equal(h.calls.some(c=>c.url==='setting/getTaxAjaxList'),false);h.close();
});

test('paid takeaway remains selectable without offering payment or price editing',async()=>{
 const h=setup();h.sale.dine_type='Take away';h.sale.floor_lifecycle=true;h.sale.payment_status='Paid';h.sale.sale_process='Add';
 h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();
 assert.equal(h.app.state.sale._id,h.sale._id);assert.equal(h.w.document.querySelector('[data-action=pay]'),null);assert.equal(h.w.document.querySelector('[data-action=add]'),null);
 assert.match(h.w.document.querySelector('[data-action=serveAll]').textContent,/Given to customer/);
 const filters=JSON.parse(h.calls.find(c=>c.url==='sales').body.filters);assert.equal(filters.floor_closed_at.$exists,false);assert.ok(filters.$or.some(f=>f.floor_lifecycle===true));h.close();
});

test('choosing table and guests does not navigate until Next; pax can be omitted',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('new');
 const d=h.w.document.querySelector('.kv2-seating-dialog');
 d.querySelector('[value=t7]').click();d.querySelector('[data-guests="3"]').click();await flush();
 assert.equal(h.app.state.draft,null);assert.equal(d.open,true);
 d.querySelector('[name=guests]').value='';
 assert.equal(d.querySelector('[name=guests]').required,false);
 d.querySelector('[type=submit]').click();await flush();
 assert.equal(h.app.state.draft.table,'7');assert.equal(h.app.state.draft.guests,0);
 h.close();
});

test('rooms accept a typed number but wait for Next and preserve charge agreement',async()=>{
 setup.roomVenues=[{code:'hotel',name:'Our hotel',room_charge:{enabled:true,percent:5,name:'Room service'}}];
 const h=setup();try {
 h.app.showDataTablePage();await flush();await h.click('rooms');
 const d=h.w.document.querySelector('dialog');d.querySelector('[name=unit]').value='35B';
 assert.equal(h.app.state.draft,null);
 assert.equal(d.querySelector('[name=venue]').type,'hidden');
 assert.equal(h.w.document.activeElement.name,'unit');
 assert.equal(d.querySelector('[name=acceptCharge]').checked,true);
 d.querySelector('[data-guests="3"]').click();
 assert.equal(h.app.state.draft,null);
 d.querySelector('[type=submit]').click();await flush();
 assert.equal(h.app.state.draft.unit,'35B');assert.equal(h.app.state.draft.roomChargeAccepted,true);assert.equal(h.app.state.draft.guests,3);
 h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});await h.click('send');
 const request=h.calls.find(c=>c.url==='sales/qrOrder');assert.equal(request.body.venue,'hotel');assert.equal(request.body.unit,'35B');assert.equal(request.body.room_charge_accepted,true);
 } finally {setup.roomVenues=null;h.close();}
});


async function draftRound(t) {
    const h=setup();
    t.after(()=>h.close());
    h.app.showDataTablePage();
    await flush();
    h.app.state.selected=h.sale._id;
    await h.app.refresh();
    await h.click('add');
    h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
    return h;
}

test('the send preflight refuses a different, moved, closed or paid bill without losing the round',async t=>{
    const h=await draftRound(t);
    const {app,w,sale}=h;
    const draft=JSON.stringify(app.state.draft);
    for(const change of [{table_number:'7'},{_id:'another'},{floor_closed_at:'now'},
        {payment_status:'Paid'},{payment_status:'Cancelled'},{order_state:'rejected'},
        {order_state:'cancelled'},{sale_process:'Add'}]){
        w.PosnicPro.get=(opts,done)=>done({type:'success',data:{...sale,...change}});
        await h.click('send');
        assert.equal(h.calls.filter(c=>c.method==='post').length,0,JSON.stringify(change));
        assert.equal(JSON.stringify(app.state.draft),draft);
        assert.equal(w.document.querySelector('[data-action=send]').disabled,false);
    }
});

test('sending guards unfinished search, repeated submissions and a lost response',async t=>{
    const h=await draftRound(t);
    const {app,w}=h,doc=w.document;
    const search=doc.querySelector('#kv2-search');
    const send=()=>doc.querySelector('[data-action=send]');
    Object.defineProperty(doc.querySelector('#kot_v2'),'offsetParent',{value:doc.body});
    const shortcut=()=>doc.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',ctrlKey:true,bubbles:true}));
    const requests=[];
    w.PosnicPro.post=(o,done,fail)=>requests.push({body:o.data,done,fail});
    search.value='Coffee';
    shortcut();
    await flush();
    assert.equal(requests.length,0);
    assert.equal(doc.activeElement,search);
    search.value='';
    shortcut();
    await flush();
    assert.equal(send().disabled,true);
    assert.equal(send().getAttribute('aria-busy'),'true');
    send().click();
    shortcut();
    await flush();
    assert.equal(requests.length,1);
    requests[0].fail({responseJSON:{message:'Offline'}});
    await flush();
    assert.match(send().textContent,/Retry saved send/);
    assert.ok(doc.querySelector('[data-action=rebase]'));
    assert.ok(app.state.draft.intent);
    assert.equal(send().disabled,false);
    await h.click('send');
    assert.equal(requests.length,2);
    assert.equal(requests[1].body,requests[0].body);
    requests[1].done({type:'success',data:{}});
    await flush();
    assert.equal(app.state.draft,null);
    assert.equal(h.effects.filter(x=>x==='sent').length,1);
});

test('unconfirmed new order offers only its original retry and keeps the saved note as text', async () => {
 const h=setup();
 try {
  h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');
  h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
  const d=h.app.state.draft;delete d.saleId;d.table='6';d.items[0].item_description='<em>Plain</em>';
  saveFixtureRound(h);
  setup.failure=true;await h.click('send');
  const view=h.w.document.querySelector('.kv2-pending-round');
  assert.deepEqual([...view.querySelectorAll('button')].map(b=>b.dataset.action),['send']);
  assert.match(view.querySelector('[role=status]').textContent,/Retry the same request/);
  assert.equal(view.querySelector('li small').textContent,'<em>Plain</em>');
  assert.equal(d.intent.body.idempotencyKey,d.key);
 } finally {setup.failure=false;h.close();}
});

test('blocked draft exposes review latest order directly without resending accepted dishes', async () => {
 const h=setup();
 try {
  h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');
  h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
  setup.failure=true;await h.click('send');setup.failure=false;
  const line=h.app.state.draft.items[0];
  h.sale.items.push({item_id:line.product_id,line_id:line.line_id,item_quantity:line.quantity,item_price:line.price});
  const posts=h.calls.filter(c=>c.method==='post').length;
  assert.equal(h.w.document.querySelector('.kv2-editor [data-action=discard]'),null);
  const view=h.w.document.querySelector('.kv2-pending-round');
  assert.equal(h.w.document.activeElement.id,'kv2-recovery');
  assert.equal(view.querySelector('input, .kv2-menu, [data-action=qty], [data-action=customer]'),null);
  assert.match(view.querySelector('li').textContent,/Naan/);
  assert.ok(h.app.state.draft.intent);
  await h.click('rebase');
  assert.equal(h.w.document.querySelector('dialog'),null);
  assert.equal(h.app.state.draft,null);
  assert.equal(h.app.state.sale._id,h.sale._id);
  assert.equal(h.app.state.sale.items.length,2);
  assert.equal(h.calls.filter(c=>c.method==='post').length,posts);
  assert.equal(h.w.document.activeElement.dataset.action,'add');
  assert.equal(h.sale.items.length,2);
 } finally {setup.failure=false;h.close();}
});


test('review ignores unrelated bills and gives only remaining dishes a fresh request key',async t=>{
    const h=await draftRound(t);
    const {app,w,sale}=h;
    h.search()({item_id:'rice',selling_price:12,item_name:'Rice'},1,()=>{});
    w.PosnicPro.post=(_o,_done,fail)=>fail({responseJSON:{message:'Offline'}});
    await h.click('send');
    const before=JSON.stringify(app.state.draft);
    const {key,items}=app.state.draft;
    const accepted={line_id:items[0].line_id,item_quantity:1,item_id:'new',item_name:'Naan',item_price:10};
    const latest={...sale,items:[...sale.items,accepted]};
    for(const invalid of [{...latest,_id:'other'},{...latest,items:null}]){
        w.PosnicPro.get=(_o,done)=>done({type:'success',data:invalid});
        await h.click('rebase');
        assert.equal(JSON.stringify(app.state.draft),before);
        assert.equal(app.state.sale._id,sale._id);
    }
    w.PosnicPro.get=(_o,done)=>done({type:'success',data:latest});
    await h.click('rebase');
    assert.notEqual(app.state.draft.key,key);
    assert.equal(app.state.draft.intent,undefined);
    assert.equal(app.state.draft.items.length,1);
    assert.equal(app.state.draft.items[0].name,'Rice');
    assert.equal(w.document.activeElement.id,'kv2-search');
});

test('a settled bill found during recovery never exposes open ticket controls',async t=>{
    const h=await draftRound(t);
    h.w.PosnicPro.post=(_o,_done,fail)=>fail({responseJSON:{message:'Offline'}});
    await h.click('send');
    const line=h.app.state.draft.items[0];
    h.sale.items.push({line_id:line.line_id,item_quantity:line.quantity});
    h.sale.payment_status='Paid';
    await h.click('rebase');
    assert.equal(h.app.state.draft,null);
    assert.equal(h.app.state.sale,null);
    assert.equal(h.w.document.querySelector('[data-action=add]'),null);
});

test('seating rejection unlocks the retained round after reading the current sale', async () => {
 const h=setup();
 try {
  h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');
  h.search()({item_id:'rice',selling_price:150,item_name:'Sambar Rice'},1,()=>{});
  const key=h.app.state.draft.key;
  setup.failure=true;setup.failureResponse={message:'The seating group changed. Refresh this order.'};
  await h.click('send');
  assert.equal(h.app.state.draft.intent,undefined);
  assert.notEqual(h.app.state.draft.key,key);
  assert.equal(h.app.state.draft.items.length,1);
  assert.equal(h.app.state.draft.items[0].name,'Sambar Rice');
  assert.equal(h.calls.filter(c=>c.method==='post').length,1);
  const doc=h.w.document;
  assert.equal(doc.querySelectorAll('.kv2-editor [data-action=discard]').length,1);
  await h.click('discard');
  assert.match(doc.querySelector('dialog').textContent,/Sambar Rice/);
  assert.equal(doc.activeElement.type,'submit');
  doc.activeElement.click();await flush();
  assert.equal(h.app.state.draft.items.length,1);
  await h.click('discard');
  doc.querySelector('dialog footer button').click();await flush();
  assert.equal(h.app.state.draft,null);
  assert.equal(h.sale.items.length,1);
 } finally {setup.failure=false;setup.failureResponse=undefined;h.close();}
});


test('required guests cannot be omitted in the dine-in picker and takeaway stays optional',async()=>{
 const h=setup();setup.guestsRequired=true;
 try {h.app.showDataTablePage();await flush();await h.click('new');
 const d=h.w.document.querySelector('dialog');const input=d.querySelector('[name=guests]');
 assert.equal(input.required,true);assert.equal(input.min,'1');d.querySelector('[name=table][value=t7]').checked=true;
 d.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.app.state.draft,null);
 d.querySelector('[data-close]').click();await h.click('takeaway');assert.equal(h.w.document.querySelector('[name=guests]').required,false);
 }finally{setup.guestsRequired=false;h.close();}
});

test('a missing heat choice cannot be inferred from product identity or replace explicit zero',async t=>{
 const h=setup();t.after(h.close);
 const item=h.sale.items[0],round=h.sale.restaurant_details.rounds[0].items[0];
 item.spice_level=2;
 delete item.line_id;
 round.line_key=item.item_id;
 h.app.showDataTablePage();await flush();await h.click('table');
 assert.equal(h.w.document.querySelector('.kv2-line [data-spice]'),null);
 item.line_id='original';round.line_key='original';round.spice_level=0;
 await h.app.refresh();
 assert.ok(h.w.document.querySelector('.kv2-line'));
 assert.equal(h.w.document.querySelector('.kv2-line [data-spice]'),null);
});

test('saved heat choices remain structured through review, repeat, draft edit and send',async t=>{
 for(const action of ['again','editLine']){
    const h=setup();t.after(h.close);
    const doc=h.w.document,P=h.w.PosnicPro;
    const spice=require('../api/src/utils/spice-level.js');
    for(const raw of [true,false,null,'',0,1,'2',3,4,1.2,{},['1']])
        assert.equal(P.kot.spiceLevel(raw),spice.levelOf(raw));
    assert.equal(P.kot.spiceLabel(true),'');
    assert.equal(P.kot.spiceLabel('2'),'Spice · Medium (2/3)');
    h.sale.items[0].spice_level=3;
    if(action==='again')h.sale.restaurant_details.rounds[0].items[0].spice_level='3';
    h.app.showDataTablePage();await flush();await h.click('table');
    assert.match(doc.querySelector('.kv2-line [data-spice]').textContent,/Spicy .3\/3/);
    await h.click(action);
    const modal=doc.querySelector('dialog');
    assert.match(modal.querySelector('[data-spice]').textContent,/Spicy/);
    assert.equal(modal.querySelector('[data-template="Less spicy"]'),null);
    if(action==='editLine'){
        const qty=modal.querySelector('[name=qty]');
        qty.value='3';qty.dispatchEvent(new h.w.Event('input'));
    }
    modal.querySelector('[type=submit]').click();await flush();
    assert.equal(h.app.state.draft.items[0].spice_level,3);
    assert.match(doc.querySelector('.kv2-draft-line [data-spice]').textContent,/Spicy/);
    await h.click('draftNote');
    const editor=doc.querySelector('.kv2-line-editor');
    assert.match(editor.querySelector('[data-spice]').textContent,/Spicy/);
    assert.equal(editor.querySelector('[data-template="Less spicy"]'),null);
    editor.querySelector('[data-template="No onion"]').click();
    assert.equal(doc.activeElement,editor.querySelector('[name=note]'));
    editor.querySelector('[type=submit]').click();await flush();
    await h.click('send');
    const updates=h.calls.filter(c=>c.url==='sales/updateOrder');
    assert.equal(updates.length,1);
    const extra=updates[0].body.items[1];
    assert.equal(extra.quantity,1);
    assert.equal(extra.spice_level,3);
    assert.equal(extra.item_description,'No onion');
 }
});

test('unchanged kitchen edits close without a new order update, draft or print request',async t=>{
 const h=setup();t.after(h.close);
 const doc=h.w.document;
 const note='\r\nTea · بدون سكر\r\n席 3';
 h.sale.restaurant_details.rounds[0].items[0].note=note;
 h.sale.items[0].item_description=note;
 const prints=[];
 h.w.PosnicPro.kotPrint={afterSave:id=>prints.push(id)};
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('editLine');
 const d=doc.querySelector('dialog'),field=d.querySelector('[name=note]'),submit=d.querySelector('[type=submit]');
 const original=field.value;
 assert.equal(original,note.replaceAll('\r\n','\n'));
 assert.equal(submit.textContent,'Done');
 field.value='';field.dispatchEvent(new h.w.Event('input'));
 assert.equal(submit.textContent,'Save changes');
 field.value=original;field.dispatchEvent(new h.w.Event('input'));
 assert.equal(submit.textContent,'Done');
 const reason=d.querySelector('[name=reason]');
 reason.value='Wrong item';
 submit.click();await flush();
 assert.ok(d.open);
 assert.equal(d.querySelector('[role=alert]').textContent,'No changes to save.');
 assert.equal(reason.value,'Wrong item');
 reason.value='';
 d.querySelector('[name=qty]').value='٢٫٠';
 submit.click();await flush();
 assert.ok(!d.open);
 assert.equal(h.calls.filter(c=>c.method==='post').length,0);
 assert.deepEqual(prints,[]);
 assert.ok(!h.app.state.draft);
});

test('legacy shared rows follow newest-first deductions without conflating separate orders of the same product',async t=>{
 const h=setup();
 t.after(()=>h.close());
 const doc=h.w.document,rounds=h.sale.restaurant_details.rounds,first=rounds[0].items[0];
 first.quantity=first.remaining=1;
 const latest={...first,id:'c1i0'};
 const separate={...first,id:'c2i0',line_key:'another'};
 rounds.push({id:'c1',items:[latest]},{id:'c2',items:[separate]});
 h.sale.items.push({...h.sale.items[0],line_id:'another',item_quantity:1});
 h.app.showDataTablePage();await flush();await h.click('table');
 const cancelIds=()=>Array.from(doc.querySelectorAll('[data-action=cancelLine]'),b=>b.dataset.line);
 assert.deepEqual(cancelIds(),['c1i0','c2i0']);
 await h.click('reviewRound');
 assert.equal(doc.activeElement.dataset.action,'editLine');
 assert.equal(doc.activeElement.dataset.line,'c1i0');
 assert.equal(doc.querySelector('dialog'),null);
 await h.click('editLine');
 const modal=doc.querySelector('dialog'),qty=modal.querySelector('[name=qty]');
 qty.value='0';qty.dispatchEvent(new h.w.Event('input'));
 assert.equal(qty.validity.valid,false);
 assert.match(modal.querySelector('[data-dish-error]').textContent,/KOT 2/);
 assert.equal(modal.querySelector('[name=reason]').required,false);
 assert.doesNotMatch(modal.querySelector('[name=note]').parentElement.textContent,/KOT 3/);
 modal.querySelector('[data-close]').click();await flush();
 latest.served=1;latest.remaining=0;
 await h.app.refresh();
 await h.click('pending');
 assert.deepEqual(cancelIds(),['c2i0']);
 assert.ok(doc.querySelector('[data-action=reviewRound]').disabled);
 assert.equal(h.calls.filter(c=>c.method==='post').length,0);
});

test('cancellation keeps served portions and requires a smaller remaining quantity before submission',async t=>{
 const h=setup();
 t.after(()=>h.close());
 const doc=h.w.document;
 const line=h.sale.restaurant_details.rounds[0].items[0];
 line.served=1;line.remaining=1;
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('cancelLine');
 const modal=doc.querySelector('dialog'),qty=modal.querySelector('[name=qty]');
 const error=doc.getElementById(qty.getAttribute('aria-describedby'));
 assert.equal(doc.getElementById(modal.getAttribute('aria-labelledby')),modal.querySelector('h3'));
 assert.equal(qty.value,'1');
 modal.querySelector('[name=reason]').value='Wrong table';
 for(const value of ['0.9','2','3','1x','']){
    qty.value=value;qty.dispatchEvent(new h.w.Event('input'));
    assert.equal(qty.validity.valid,false);
    assert.equal(qty.getAttribute('aria-invalid'),'true');
    assert.equal(error.hidden,false);
    assert.match(error.textContent,/1 ≤ Quantity < 2/);
    modal.querySelector('[type=submit]').click();await flush();
    assert.ok(modal.open);
    assert.equal(h.calls.filter(c=>c.url==='sales/updateOrder').length,0);
 }
 for(const value of ['١٫٥','1']){
    qty.value=value;qty.dispatchEvent(new h.w.Event('input'));
    assert.ok(qty.validity.valid && error.hidden);
    assert.equal(error.textContent,'');
    assert.equal(modal.querySelector('[name=reason]').value,'Wrong table');
 }
});

test('zeroing the last dish from edit or cancel requires review of that exact revision',async t=>{
 const h=setup();
 t.after(()=>h.close());
 const doc=h.w.document,P=h.w.PosnicPro;
 h.w.eval(fs.readFileSync('frontend/static/script/js/modules/js/kothistory.js','utf8'));
 P.posCan=()=>true;
 h.sale.order_revision=h.sale.updated_date;
 h.app.showDataTablePage();await flush();await h.click('table');
 for(const action of ['editLine','cancelLine']){
    await h.click(action);
    const d=doc.querySelector('dialog'),qty=d.querySelector('[name=qty]');
    const warning=d.querySelector('[data-last-dish]'),submit=d.querySelector('[type=submit]');
    assert.equal(qty.value,action==='cancelLine'?'0':'2');
    assert.equal(warning.hidden,action!=='cancelLine');
    assert.equal(d.querySelector('[data-reason-panel]').open,action==='cancelLine');
    assert.equal(d.querySelector('footer [data-close]').textContent,'Back');
    assert.equal(d.querySelector('[name=note]')===null,action==='cancelLine');
    assert.equal(d.querySelectorAll('[data-field=reason]').length,5);
    assert.ok(!d.querySelector('[data-field=reason]').closest('details').open);
    if(action==='editLine'){
        qty.value='3';qty.dispatchEvent(new h.w.Event('input'));
        assert.equal(submit.textContent,'Review before sending');
        assert.equal(d.querySelector('[data-quantity-change]').textContent,'2 → 3');
        qty.value='2';qty.dispatchEvent(new h.w.Event('input'));
        assert.equal(submit.textContent,'Done');
    }
    qty.value='1';qty.dispatchEvent(new h.w.Event('input'));
    assert.ok(warning.hidden);assert.equal(submit.textContent,'Save changes');
    assert.equal(d.querySelector('[data-quantity-change]').textContent,'2 → 1');
    assert.ok(d.querySelector('[data-reason-panel]').open);
    assert.ok(d.querySelector('[name=reason]').required);
    qty.value='0';qty.dispatchEvent(new h.w.Event('input'));
    assert.ok(!warning.hidden);assert.equal(submit.textContent,'Review change');
    submit.click();await flush();
    assert.ok(d.open);assert.equal(doc.querySelector('#kot-history-detail'),null);
    d.querySelector('[name=reason]').value='Customer changed their mind';
    submit.click();await flush();
    const ticket=doc.querySelector('#kot-history-detail');
    assert.equal(ticket.querySelector('textarea').value,'Customer changed their mind');
    assert.equal(h.calls.filter(c=>c.url==='sales/updateOrder').length,0);
    if(action==='editLine')ticket.querySelector('header button').click();
    else ticket.querySelector('[data-confirm-cancel]').click();
    await flush();
 }
 const sent=h.calls.filter(c=>c.url==='sales/updateOrder');
 assert.equal(sent.length,1);assert.equal(sent[0].body.status,'cancelled');
 assert.equal(sent[0].body.seen_at,h.sale.order_revision);
 assert.equal(sent[0].body.change_reason,'Customer changed their mind');assert.equal(sent[0].body.items[0].quantity,2);
});
test('partial reduction approval stays on its order and denial keeps the edited values',async t=>{
 const h=setup();t.after(()=>h.close());
 const P=h.w.PosnicPro,doc=h.w.document;
 let pending,prints=0;
 P.kotPrint={restore(){},afterSave:id=>{assert.equal(id,h.sale._id);prints++;}};
 P.posCan=()=>false;
 P.requireManagerApproval=(action,options,yes,no)=>{pending={action,options,yes,no};};
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('cancelLine');
 const d=doc.querySelector('dialog'),qty=d.querySelector('[name=qty]'),reason=d.querySelector('[name=reason]');
 qty.value='1';reason.value='One fewer';
 const submit=d.querySelector('[type=submit]');
 submit.click();await flush();
 assert.equal(pending.action,'void_sale');assert.equal(pending.options.saleId,h.sale._id);
 assert.match(pending.options.prompt,/Tea · 2 → 1/);assert.ok(!d.open);
 pending.no();await flush();
 assert.ok(d.open);assert.equal(qty.value,'1');assert.equal(reason.value,'One fewer');
 assert.equal(prints,0);assert.equal(h.calls.filter(c=>c.url==='sales/updateOrder').length,0);
 submit.click();await flush();
 pending.yes({approval_token:'synthetic'});pending.yes({approval_token:'second'});await flush();
 const writes=h.calls.filter(c=>c.url==='sales/updateOrder');
 assert.equal(writes.length,1);assert.equal(writes[0].body.approval_token,'synthetic');
 assert.equal(writes[0].body.items[0].quantity,1);assert.equal(prints,1);
 assert.equal(P._approvalToken,undefined);assert.equal(doc.querySelector('dialog'),null);
});

test('a late reduction approval cannot write into the next ticket',async t=>{
 const h=setup();t.after(()=>h.close());
 const P=h.w.PosnicPro;
 let approve;
 P.posCan=()=>false;
 P.requireManagerApproval=(_action,_options,yes)=>{approve=yes;};
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('cancelLine');
 const d=h.w.document.querySelector('dialog');
 d.querySelector('[name=qty]').value='1';d.querySelector('[name=reason]').value='One fewer';
 d.querySelector('[type=submit]').click();await flush();
 h.app.state.sale={...h.sale,_id:'other'};
 approve({approval_token:'synthetic'});await flush();
 assert.equal(d.isConnected,false);
 assert.equal(h.calls.filter(c=>c.url==='sales/updateOrder').length,0);
});

test('a saved dish is not offered for resubmission after a printer or refresh failure',async t=>{
 const h=setup();t.after(()=>h.close());
 const P=h.w.PosnicPro,doc=h.w.document;
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('cancelLine');
 const d=doc.querySelector('dialog');
 d.querySelector('[name=qty]').value='1';d.querySelector('[name=reason]').value='One fewer';
 let prints=0;
 P.kotPrint={afterSave:()=>{prints++;throw Error('Printer');}};
 P.get=(_o,_done,fail)=>fail({responseJSON:{message:'Offline'}});
 const submit=d.querySelector('[type=submit]');
 submit.click();submit.click();await flush();
 assert.equal(h.calls.filter(c=>c.url==='sales/updateOrder').length,1);
 assert.equal(prints,1);assert.equal(doc.querySelector('dialog'),null);
 assert.ok(h.errors.includes('Could not print the KOT.'));
 assert.ok(h.errors.includes('Saved. Refresh failed. Try again.'));
 assert.equal(doc.activeElement.dataset.action,'refresh');
});

test('a switched ticket cannot be reduced or cancelled from a previous dish editor',async t=>{
 const h=setup();t.after(()=>h.close());
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('cancelLine');
 const d=h.w.document.querySelector('dialog');
 d.querySelector('[name=reason]').value='Duplicate';
 d.querySelector('[name=qty]').value='1';
 h.app.state.sale={...h.sale,_id:'other'};
 d.querySelector('[type=submit]').click();await flush();
 assert.equal(d.querySelector('[role=alert]').textContent,'Unavailable');
 assert.equal(h.calls.filter(c=>c.url==='sales/updateOrder').length,0);
});
test('cancelling one dish preserves the other dishes and sends the reason',async()=>{
 const h=setup();try{h.sale.items.push({item_id:'rice',line_id:'rice',item_quantity:1,item_price:50});h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('cancelLine');
 const d=h.w.document.querySelector('dialog');d.querySelector('[name=reason]').value='Wrong item';d.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
 const sent=h.calls.find(c=>c.url==='sales/updateOrder');assert.equal(sent.body.status,undefined);assert.equal(sent.body.items.length,1);assert.equal(sent.body.items[0].product_id,'rice');assert.equal(sent.body.change_reason,'Wrong item');
 }finally{h.close();}
});

test('desktop room card uses room identity and venue on separate lines',async()=>{
 const h=setup();try {
 Object.assign(h.sale,{dine_type:'Room',table_number:'SA - 56',venue:{venue_name:'SA',unit:'56'}});
 h.app.showDataTablePage();await flush();
 const card=h.w.document.querySelector('.kv2-room');assert.ok(card);
 assert.match(card.querySelector('strong').textContent,/Room 56SA/);
 assert.equal(card.querySelector('strong small').textContent,'SA');
 assert.equal(card.querySelector('strong').textContent.includes('Table'),false);
 } finally {h.close();}
});
test('desktop room pax can stay empty and the charge can be removed',async()=>{
 setup.roomVenues=[{code:'a',name:'SA',room_charge:{enabled:true,percent:5,name:'Service'}},{code:'b',name:'Other',room_charge:{enabled:false}}];
 const h=setup();try {
 h.app.showDataTablePage();await flush();await h.click('rooms');const d=h.w.document.querySelector('dialog');
 const tiles=d.querySelectorAll('input[type=radio][name=venue]');
 assert.equal(tiles.length,2);assert.ok(tiles[0].checked);tiles[1].closest('label').click();
 assert.equal(new h.w.FormData(d.querySelector('form')).get('venue'),'b');
 assert.equal(d.querySelector('[name=acceptCharge]').checked,false);
 assert.equal(d.querySelector('[data-room-agreement]').hidden,true);
 tiles[0].click();
 assert.equal(d.querySelector('[name=acceptCharge]').checked,true);d.querySelector('[name=acceptCharge]').checked=false;
 d.querySelector('[name=unit]').value='207';d.querySelector('[type=submit]').click();await flush();
 assert.equal(h.app.state.draft.guests,0);assert.equal(h.app.state.draft.roomChargeAccepted,false);
 }finally{setup.roomVenues=null;h.close();}
});

test('partial cancellation preserves the kitchen note without exposing cooking controls',async()=>{
 const h=setup();try{
 h.sale.restaurant_details.rounds[0].items[0].note='No onion';
 h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('cancelLine');
 const d=h.w.document.querySelector('dialog');assert.equal(d.querySelector('[name=note]'),null);
 d.querySelector('[name=qty]').value='1';d.querySelector('[name=reason]').value='Guest reduced quantity';
 d.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
 const sent=h.calls.find(c=>c.url==='sales/updateOrder');assert.equal(sent.body.items[0].quantity,1);assert.equal(sent.body.items[0].item_description,'No onion');
 }finally{h.close();}
});

test('reason shortcuts follow the operator language and keep a hand-written explanation',async t=>{
 const h=setup();
 t.after(()=>h.close());
 const P=h.w.PosnicPro,doc=h.w.document;
 const keys=['lang_kot_reason_customer_request','lang_kot_reason_entry_error','lang_kot_reason_duplicate_order',
    'lang_item_unavailable','lang_kot_reason_customer_left'];
 const packs=fs.readdirSync('languages').filter(file=>file.endsWith('.json') && (!file.startsWith('_') || file==='_english.json'));
 assert.ok(packs.includes('ar.json') && packs.includes('ta.json') && packs.includes('zh-TW.json'));
 h.app.showDataTablePage();await flush();await h.click('table');
 let options;
 P.kothistory={cancel:(_id,_origin,_valid,_refresh,config)=>options=config};
 for(const file of packs){
    const pack=JSON.parse(fs.readFileSync('languages/'+file,'utf8'));
    const labels=keys.map(key=>pack[key]);
    assert.ok(labels.every(label=>label?.trim() && label.length<=200),file);
    assert.equal(new Set(labels).size,5,file);
    P.i18n.t=(key,fallback)=>pack[key]||fallback;
    options=null;
    await h.click('actions');await h.click('cancel');
    assert.deepEqual(Array.from(options.reasons),labels,file);
 }
 const ar=JSON.parse(fs.readFileSync('languages/ar.json','utf8'));
 P.i18n.t=(key,fallback)=>ar[key]||fallback;
 await h.click('cancelLine');
 const d=doc.querySelector('dialog'),field=d.querySelector('[name=reason]');
 const shortcut=d.querySelector('[data-template]');
 assert.equal(shortcut.textContent,ar[keys[0]]);
 field.value='Table 12';
 shortcut.click();shortcut.click();
 assert.equal(field.value,'Table 12\n'+ar[keys[0]]);
 field.value='x'.repeat(199);
 shortcut.click();
 assert.equal(field.value,'x'.repeat(199));
 assert.match(d.querySelector('[role=alert]').textContent,/\/200/);
 assert.equal(doc.activeElement,field);
 assert.ok(!h.calls.some(c=>c.method==='put'||c.method==='post'));
});

test('cancellation reason shortcut fills the reason without submitting the order',async()=>{
 const h=setup();try{h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('cancelLine');
 const d=h.w.document.querySelector('dialog');d.querySelector('[data-template="Item unavailable"]').click();
 assert.equal(d.querySelector('[name=reason]').value,'Item unavailable');assert.equal(h.calls.filter(c=>c.method==='post').length,0);
 }finally{h.close();}
});

test('entering the restaurant route does not drop the initial table response',async()=>{
 const h=setup();
 try {
  h.app.showDataTablePage();
  h.w.dispatchEvent(new h.w.HashChangeEvent('hashchange'));
  await flush();
  assert.equal(h.app.state.floor.length,2);
 } finally { h.close(); }
});

for(const count of [4,5]) test('room venue selection and submission with '+count+' venues',async()=>{
 setup.roomVenues=Array.from({length:count},(_,i)=>({code:'v'+i,name:'Hotel '+i,room_charge:{enabled:i===3,percent:5,name:'Service'}}));
 const h=setup();try{
  h.app.showDataTablePage();await flush();await h.click('rooms');
  const d=h.w.document.querySelector('dialog'),select=d.querySelector('select[name=venue]');
  assert.equal(!!select,count>4);
  if(select){select.value='v3';select.dispatchEvent(new h.w.Event('change',{bubbles:true}));}
  else d.querySelectorAll('.kv2-venues strong')[3].click();
  assert.equal(d.querySelector('[data-room-agreement]').hidden,false);
  d.querySelector('[name=unit]').value='302';d.querySelector('[type=submit]').click();await flush();
  assert.equal(h.app.state.draft.venue,'v3');
 }finally{setup.roomVenues=null;h.close();}
});

test('reconnecting refreshes the open item picker without changing a pending round',async()=>{
 const h=setup();
 try {
  h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();
  h.app.state.catalogueLoaded=true;
  h.app.state.catalogue=[{item_id:'tea',item_name:'Tea',selling_price:30}];
  await h.click('add');
  const root=h.w.document.getElementById('kot_v2');
  Object.defineProperty(root,'offsetParent',{value:h.w.document.body});
  Object.defineProperty(h.w.document,'hidden',{value:false});
  root.querySelector('.kv2-product').focus();
  const before=JSON.stringify(h.app.state.draft);
  const requests=[];
  h.w.PosnicPro.get=(opts,done)=>{requests.push(opts.url);done({suggestions:opts.url.startsWith('items/')?[{data:{item_id:'tea',item_name:'Tea',selling_price:65}}]:[]});};
  h.w.dispatchEvent(new h.w.Event('online'));await flush();
  assert.match(root.querySelector('.kv2-menu').textContent,/65/);
  assert.equal(JSON.stringify(h.app.state.draft),before);
  const tile=root.querySelector('.kv2-product');
  assert.equal(h.w.document.activeElement,tile);
  h.w.dispatchEvent(new h.w.Event('online'));await flush();
  assert.equal(root.querySelector('.kv2-product'),tile);
  assert.equal(requests.filter(x=>x.startsWith('items/')).length,2);
 } finally { h.close(); }
});

test('a stalled kitchen entry retries only branch settings and handles a late reply once', async t => {
    const h=setup();
    t.after(()=>h.close());
    const {w,app}=h, doc=w.document;
    const get=w.PosnicPro.local.get, schedule=w.setTimeout;
    let active=false, expire;
    const requests=[];
    w.PosnicPro.local.get=k=>k==='table_options'?(active?'enable':null):get(k);
    w.PosnicPro.settings={viewSettings:id=>requests.push(id)};
    w.setTimeout=(fn,delay,...args)=>delay===15000?(expire=fn,777):schedule(fn,delay,...args);
    w.navigation={currentEntry:{index:1},entries:()=>[{url:'http://localhost/keyboard-sale.html'},{url:w.location.href}]};
    app.showDataTablePage(h.sale._id);
    assert.ok(doc.querySelector('[data-action=finderBack]'));
    assert.equal(doc.querySelector('[data-action=retrySettings]'),null);
    expire();
    assert.match(doc.querySelector('#kot_v2 [role=status]').textContent,/Try again/);
    await h.click('retrySettings');
    assert.deepEqual(requests,['b']);
    assert.equal(h.calls.length,0);
    assert.equal(doc.querySelector('#kot_v2 [role=status]').textContent,'Loading…');
    active=true;
    app.settingsLoaded();
    app.settingsLoaded();
    await flush();
    expire();
    assert.equal(h.calls.filter(c=>c.url==='sales/'+h.sale._id).length,1);
    assert.equal(doc.querySelector('[data-action=retrySettings]'),null);
    assert.ok(h.calls.every(c=>c.method==='get'));
});

test('late branch settings resume only the same visible kitchen link once', async () => {
    for(const change of ['same','disabled','branch','navigation','hidden']){
        const h=setup();
        try {
            const get=h.w.PosnicPro.local.get;
            let active=false;
            h.w.PosnicPro.local.get=k=>k==='table_options'?(active?'enable':'disable'):
                k==='branch_id_set' && active && change==='branch'?'other':get(k);
            h.app.showDataTablePage();
            assert.equal(h.calls.length,0);
            const status=()=>h.w.document.querySelector('#kot_v2 [role=status]')?.textContent;
            assert.equal(status(),'Loading…');
            active=change!=='disabled';
            if(change==='navigation')h.w.location.hash='#/dashboard';
            if(change==='hidden')h.w.document.querySelector('#kot_v2').style.display='none';
            h.app.settingsLoaded();
            h.app.settingsLoaded();
            if(change==='disabled'){
                assert.equal(status(),'Enable Restaurant to use table orders.');
                h.app.showDataTablePage();
                assert.equal(status(),'Enable Restaurant to use table orders.');
            }
            await flush();
            assert.equal(h.calls.filter(c=>c.url==='captain/v1/tables').length,change==='same'?1:0);
            assert.ok(h.calls.every(c=>c.method==='get'));
        } finally { h.close(); }
    }
});

test('return to table finder requires the previous local entry and protects an active draft',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app}=h;
    const control=()=>w.document.querySelector('[data-action="finderBack"]');
    let previous='https://elsewhere.invalid/keyboard-sale.html',returns=0;
    w.navigation={currentEntry:{index:1},entries:()=>[{url:previous},{url:w.location.href}]};
    w.history.back=()=>returns++;
    app.showDataTablePage();
    await flush();
    assert.equal(control(),null);
    previous='http://localhost/keyboard-sale.html';
    app.state.selected=h.sale._id;
    await app.refresh();
    assert.ok(control());
    app.state.busy=true;
    await h.click('finderBack');
    app.state.busy=false;
    assert.equal(returns,0);
    previous='http://localhost/dashboard.html';
    await h.click('finderBack');
    assert.equal(returns,0);
    previous='http://localhost/keyboard-sale.html';
    await h.click('finderBack');
    assert.equal(returns,1);
    app.state.draft={items:[]};
    await h.click('finderBack');
    assert.equal(returns,1);
    await app.refresh();
    assert.equal(control(),null);
});

test('ticket arrival leaves shortcuts scoped to the title and respects intervening focus',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app}=h, doc=w.document;
    w.navigation={currentEntry:{index:1},entries:()=>[{url:'http://localhost/keyboard-sale.html'},{url:w.location.href}]};
    const other=doc.createElement('input');
    doc.body.append(other);
    const open=()=>{
        app.showDataTablePage(h.sale._id);
        Object.defineProperty(doc.querySelector('#kot_v2'),'offsetParent',{value:doc.body,configurable:true});
    };
    open();
    other.focus();
    await flush();
    assert.equal(doc.activeElement,other);
    other.blur();
    open();
    await flush();
    const title=doc.querySelector('.kv2-order header h2');
    assert.equal(doc.activeElement,title);
    const back=doc.querySelector('[data-action="finderBack"]');
    assert.equal(back.getAttribute('aria-keyshortcuts'),'Escape');
    let returns=0;
    w.history.back=()=>returns++;
    const escape=(target,options={})=>target.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true,...options}));
    escape(title,{isComposing:true});
    escape(title,{repeat:true});
    escape(title,{ctrlKey:true});
    back.focus();
    assert.equal(back.querySelectorAll('bdi').length,1);
    assert.equal(back.getAttribute('aria-keyshortcuts'),'Escape');
    other.focus();
    assert.equal(back.hasAttribute('aria-keyshortcuts'),false);
    escape(other);
    assert.equal(returns,0);
    title.focus();
    escape(title);
    await flush();
    assert.equal(returns,1);
});

test('F2 uses the selected ticket, empty Escape returns to it and nonempty rounds survive',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app}=h,doc=w.document;
    w.navigation={currentEntry:{index:1},entries:()=>[{url:'http://localhost/keyboard-sale.html'},{url:w.location.href}]};
    const key=async key=>{
        doc.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
        await flush();
    };
    app.showDataTablePage(h.sale._id);
    Object.defineProperty(doc.querySelector('#kot_v2'),'offsetParent',{value:doc.body,configurable:true});
    await key('F2');
    assert.equal(app.state.draft,null,'loading must not create a draft');
    await key('F2');
    assert.equal(doc.activeElement.id,'kv2-search');
    assert.equal(app.state.draft.saleId,h.sale._id);
    assert.equal(app.state.draft.table,'6');
    const stale=h.search();
    const customer=app.state.draft.customer;
    app.state.draft.customer={name:'Customer B'};
    await key('Escape');
    assert.equal(app.state.draft.customer.name,'Customer B');
    app.state.draft.customer=customer;
    await key('Escape');
    assert.equal(app.state.draft,null);
    assert.equal(doc.activeElement,doc.querySelector('.kv2-order header h2'));
    assert.equal(doc.querySelector('[data-action=finderBack]').getAttribute('aria-keyshortcuts'),'Escape');
    await h.click('add');
    assert.equal(doc.activeElement.id,'kv2-search');
    const item={item_id:'tea',selling_price:30,item_name:'Tea'};
    stale(item,3,ok=>assert.equal(ok,false));
    assert.equal(app.state.draft.items.length,0);
    h.search()(item,2,ok=>assert.equal(ok,true));
    assert.equal(doc.activeElement.id,'kv2-search');
    await key('Escape');
    assert.equal(app.state.draft.items[0].quantity,2);
    assert.equal(app.state.draft.saleId,h.sale._id);
    assert.equal(h.calls.some(c=>c.method==='post'),false);
});

test('finder overlaps reads but shows no ticket actions before membership and revision checks',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app,sale}=h,doc=w.document;
    w.navigation={currentEntry:{index:1},entries:()=>[{url:'http://localhost/keyboard-sale.html'},{url:w.location.href}]};
    const requests=[];
    w.PosnicPro.get=(o,done,fail)=>requests.push({url:o.url,done,fail});
    app.showDataTablePage(sale._id);
    const details=()=>requests.filter(r=>r.url==='sales/'+sale._id);
    assert.equal(details().length,1);
    assert.equal(doc.querySelector('#kot_v2 [data-action=new]'),null);
    details()[0].done(sale);
    await flush();
    assert.equal(app.state.sale,null);
    const changed={...sale,updated_date:'2026-10-05T07:00:00Z',sales_total:120};
    requests.find(r=>r.url==='sales').done({list:[changed],total:1});
    requests.find(r=>r.url==='captain/v1/tables').done({tables:[]});
    await flush();
    assert.equal(details().length,2);
    assert.equal(app.state.sale,null);
    details()[1].done(changed);
    await flush();
    assert.equal(app.state.sale.sales_total,120);
    assert.ok(doc.querySelector('.kv2-order [data-action=add]'));
});

test('Escape can leave a slow finder read and late results cannot reopen the bill',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app,sale}=h,doc=w.document;
    w.navigation={currentEntry:{index:1},entries:()=>[{url:'http://localhost/keyboard-sale.html'},{url:w.location.href}]};
    let returned=0;
    w.history.back=()=>returned++;
    const get=w.PosnicPro.get;
    let finish;
    w.PosnicPro.get=(o,done,fail)=>{
        assert.equal(o.timeout,10000);
        if(o.url==='sales/'+sale._id)finish=()=>done(sale);
        else get(o,done,fail);
    };
    app.showDataTablePage(sale._id);
    Object.defineProperty(doc.querySelector('#kot_v2'),'offsetParent',{value:doc.body});
    for(let i=0;i<2;i++)doc.body.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(returned,1);
    finish();
    await flush();
    assert.equal(app.state.sale,null);
    assert.equal(doc.querySelector('.kv2-order'),null);
});

test('a failed finder read keeps the bill available to retry without a new order',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app,sale}=h,doc=w.document;
    w.navigation={currentEntry:{index:1},entries:()=>[{url:'http://localhost/keyboard-sale.html'},{url:w.location.href}]};
    const get=w.PosnicPro.get;
    w.PosnicPro.get=(o,done,fail)=>o.url==='sales/'+sale._id?fail({status:503}):get(o,done,fail);
    app.showDataTablePage(sale._id);
    await flush();
    assert.ok(doc.querySelector('[data-action=retryTicket]'));
    assert.equal(doc.querySelector('#kot_v2 [data-action=new]'),null);
    assert.equal(app.state.sale,null);
    w.PosnicPro.get=get;
    await h.click('retryTicket');
    assert.equal(app.state.sale._id,sale._id);
    assert.equal(app.state.draft,null);
    assert.ok(h.calls.every(c=>c.method==='get'));
});

test('a table lost between list and detail offers Escape instead of order actions',async t=>{
    for(const change of [{payment_status:'Paid'},{floor_closed_at:new Date()},{order_state:'rejected'},
        {order_state:'cancelled'},{_id:'other'},{dine_type:'Take away'}]){
        const h=setup();
        t.after(()=>h.close());
        const {w,app}=h,doc=w.document;
        w.navigation={currentEntry:{index:1},entries:()=>[{url:'http://localhost/keyboard-sale.html'},{url:w.location.href}]};
        const get=w.PosnicPro.get;
        w.PosnicPro.get=(o,done,fail)=>o.url==='sales/'+h.sale._id?
            done({type:'success',data:{...h.sale,...change}}):get(o,done,fail);
        app.showDataTablePage(h.sale._id);
        Object.defineProperty(doc.querySelector('#kot_v2'),'offsetParent',{value:doc.body,configurable:true});
        await flush();
        const title=doc.querySelector('.kv2-unavailable h2');
        assert.equal(title?.textContent,'Order · Unavailable');
        assert.equal(doc.activeElement,title);
        assert.equal(doc.querySelector('.kv2-order button'),null);
        assert.equal(app.state.selected,null);
        assert.equal(app.state.sale,null);
        assert.equal(app.state.sales.length,0);
        title.dispatchEvent(new w.KeyboardEvent('keydown',{key:'F2',bubbles:true}));
        await flush();
        assert.equal(app.state.draft,null);
        assert.equal(doc.activeElement,title);
        let returns=0;
        w.history.back=()=>returns++;
        title.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        await flush();
        assert.equal(returns,1);
        assert.ok(h.calls.every(call=>call.method==='get'));
    }
});

test('the selected bill keeps its public order number without exposing a database ID',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app,sale}=h, doc=w.document;
    sale.sales_id='K-204 <b>مطعم</b>';
    app.showDataTablePage(sale._id);
    await flush();
    const heading=()=>doc.querySelector('.kv2-order header h2');
    assert.equal(heading().querySelector('bdi').textContent,sale.sales_id);
    assert.equal(heading().querySelector('b'),null);
    assert.equal(doc.querySelector('.kv2-table .kv2-reference'),null);
    assert.equal(doc.querySelector('.kv2-order header small').textContent.includes('·  ·'),false);
    delete sale.sales_id;
    await app.refresh();
    assert.equal(heading().querySelector('.kv2-reference'),null);
    assert.equal(heading().textContent.includes(sale._id),false);
});

test('a list route from the till shows the floor, keeps table filters focused and protects the seating draft',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {app,w,calls}=h;
    const doc=w.document;
    w.navigation={currentEntry:{index:1},entries:()=>[{url:'http://localhost/keyboard-sale.html'},{url:w.location.href}]};
    app.showDataTablePage('kot_v2');
    await flush();
    assert.equal(app.state.selected,null);
    assert.equal(doc.querySelector('.kv2-unavailable,.kv2-order'),null);
    assert.ok(doc.querySelector('.kv2-floor-view [data-value="all"][aria-pressed="true"]'));
    assert.ok(doc.querySelector('[data-action="new"][aria-keyshortcuts="F2"]'));
    assert.equal(calls.some(c=>c.url==='sales/kot_v2'),false);
    doc.querySelector('[data-value=available]').click();
    await flush();
    assert.equal(doc.activeElement.dataset.value,'available');
    doc.querySelector('[data-table=t7]').click();
    await flush();
    assert.equal(doc.activeElement.name,'guests');
    const modal=doc.querySelector('dialog');
    modal.querySelector('[name=guests]').value='3';
    const get=w.PosnicPro.get;
    w.PosnicPro.get=(o,done,fail)=>o.url==='captain/v1/tables'?
        get(o,reply=>{reply.data.tables[1].status='occupied';reply.data.tableRequired=false;done(reply);},fail):get(o,done,fail);
    modal.querySelector('[type=submit]').click();
    await flush();
    assert.equal(modal.querySelector('[name=guests]').value,'3');
    assert.equal(modal.querySelector('[name=table]:checked'),null);
    assert.equal(modal.querySelector('[value=t7]').disabled,true);
    assert.equal(doc.activeElement.name,'custom');
    assert.match(modal.querySelector('[role=alert]').textContent,/Table 7/);
    assert.equal(app.state.draft,null);
    modal.querySelector('[data-close]').click();
    doc.querySelector('[data-table=t7]').click();
    await flush();
    const stale=doc.querySelector('dialog[open]') || doc.querySelector('dialog');
    assert.match(stale.querySelector('[role=alert]').textContent,/Unavailable/);
    stale.querySelector('[type=submit]').click();
    await flush();
    assert.equal(app.state.draft,null);
    assert.match(stale.querySelector('[role=alert]').textContent,/Choose a table/);
    assert.equal(calls.some(c=>c.method!=='get'),false);
});

test('Modern table intent is consumed once and cannot replace a saved draft or cross a session',async t=>{
    for(const mode of ['saved','unreadable','invalid','expired','branch','operator','lost','valid']){
        const h=setup();
        t.after(()=>h.close());
        const {w,app}=h;
        const get=w.PosnicPro.local.get;
        w.PosnicPro.local.get=k=>k==='userid'?'u':get(k);
        w.navigation={currentEntry:{index:1},entries:()=>[{url:'http://localhost/keyboard-sale.html'},{url:w.location.href}]};
        const key='posnic.seat-choice.v1';
        w.sessionStorage.setItem(key,JSON.stringify({table:'7'.repeat(24),branch:mode==='branch'?'c':'b',
            guests:mode==='invalid'?1.5:mode==='valid'?undefined:3,
            user:mode==='operator'?'someone':'u',at:Date.now()-(mode==='expired'?62000:0)}));
        if(mode==='unreadable')w.localStorage.setItem('posnic.kot-v2.draft:http://localhost:b:owner','{');
        if(mode==='saved')w.localStorage.setItem('posnic.kot-v2.draft:http://localhost:b:owner',
            JSON.stringify({key:'existing',table:'Garden 2',guests:5,items:[]}));
        app.showDataTablePage('kot_v2');
        Object.defineProperty(w.document.querySelector('#kot_v2'),'offsetParent',{value:w.document.body,configurable:true});
        await flush();
        assert.equal(w.sessionStorage.getItem(key),null);
        assert.equal(!!w.document.querySelector('dialog'),mode==='valid'||mode==='lost',mode);
        if(mode==='lost'){
            assert.equal(w.document.querySelector('dialog [name=guests]').value,'3');
            assert.equal(app.state.draft,null);
        }
        if(mode==='unreadable')assert.equal(w.localStorage.getItem('posnic.kot-v2.draft:http://localhost:b:owner'),'{');
        if(mode==='saved'){
            assert.equal(app.state.draft.table,'Garden 2');
            assert.equal(app.state.draft.guests,5);
        }
        if(mode==='valid'){
            assert.equal(h.calls.filter(c=>c.url==='captain/v1/tables').length,1);
            assert.match(w.document.querySelector('dialog [role=alert]').textContent,/Unavailable/);
            w.document.querySelector('dialog').close();
            app.showDataTablePage('kot_v2');
            await flush();
            assert.equal(w.document.querySelector('dialog'),null);
        }
    }
});

test('fresh floor checks guest policy, capacity and closing before starting an empty draft',async t=>{
    for(const mode of ['required','smaller','closing','other tab','ready']){
        const h=setup();
        t.after(()=>h.close());
        const {w,app}=h;
        const table='8'.repeat(24);
        const local=w.PosnicPro.local.get;
        w.PosnicPro.local.get=k=>k==='userid'?'u':local(k);
        w.navigation={currentEntry:{index:1},entries:()=>[{url:'http://localhost/keyboard-sale.html'},{url:w.location.href}]};
        const guests=mode==='required'?0:3;
        w.sessionStorage.setItem('posnic.seat-choice.v1',JSON.stringify({table,branch:'b',user:'u',guests,at:Date.now()}));
        const saved='posnic.kot-v2.draft:http://localhost:b:owner';
        const get=w.PosnicPro.get;
        w.PosnicPro.get=(o,done,fail)=>get(o,response=>{
            if(o.url==='captain/v1/tables'){
                if(mode==='other tab')w.localStorage.setItem(saved,'{"key":"concurrent"}');
                response.data.guestsRequired=true;
                response.data.tables.push({id:table,tableorder_value:'Garden',status:'available',
                    closing:mode==='closing',max_capacity:mode==='smaller'?2:4,orders:[]});
            }
            done(response);
        },fail);
        app.showDataTablePage('kot_v2');
        Object.defineProperty(w.document.querySelector('#kot_v2'),'offsetParent',{value:w.document.body,configurable:true});
        await flush();
        assert.equal(h.calls.some(call=>call.method!=='get'),false);
        if(mode==='ready'){
            assert.equal(app.state.draft.guests,3);
            assert.equal(app.state.draft.tableId,table);
            assert.equal(app.state.draft.items.length,0);
            continue;
        }
        assert.equal(app.state.draft,null,mode);
        if(mode==='other tab')assert.equal(JSON.parse(w.localStorage.getItem(saved)).key,'concurrent');
        else {
            const count=w.document.querySelector('dialog [name=guests]');
            assert.equal(count.required,true);
            assert.equal(Number(count.value),guests);
            if(guests)assert.ok(w.document.querySelector('[data-guests="3"][aria-pressed=true]'));
            if(mode==='smaller'){
                const small=w.document.querySelector('.kv2-over-capacity small');
                assert.equal(small.textContent,'Maximum seats · 2');
                w.document.querySelector('[data-guests="2"]').click();
                assert.equal(w.document.querySelector('.kv2-over-capacity'),null);
            }
        }
    }
});

test('menu uses one tab stop, RTL arrows, and leaves autocomplete and typing alone',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {app,w}=h;
    app.showDataTablePage();
    await flush();
    app.state.selected=h.sale._id;
    await app.refresh();
    app.state.catalogueLoaded=true;
    app.state.catalogue=[{item_id:'tea',item_name:'Tea',selling_price:30,image:'item.svg'},
        {item_id:'juice',item_name:'Orange',selling_price:60,image:'/orange.png'},
        {item_id:'water',item_name:'Water',selling_price:10,icon:'💧'}];
    await h.click('add');
    const doc=w.document;
    const menu=doc.querySelector('.kv2-menu');
    assert.equal(doc.querySelector('.kv2-category-chips').childElementCount,0);
    menu.style.direction='rtl';
    menu.style.gridTemplateColumns='100px 100px';
    const search=doc.querySelector('#kv2-search');
    const key=(key,options={})=>doc.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',
        {key,bubbles:true,cancelable:true,...options}));
    assert.equal(menu.children[0].querySelector('.kv2-product-art'),null);
    assert.equal(menu.children[1].querySelector('img').getAttribute('src'),'/orange.png');
    assert.match(menu.children[2].textContent,/💧/);
    search.value='tea';
    assert.ok(key('ArrowDown'));
    search.value='';
    assert.ok(key('ArrowDown',{isComposing:true}));
    assert.equal(doc.activeElement,search);
    key('ArrowDown');
    assert.equal(doc.activeElement,menu.children[0]);
    key('ArrowLeft');
    assert.equal(doc.activeElement,menu.children[1]);
    key('ArrowDown');
    assert.equal(doc.activeElement,menu.children[2]);
    assert.equal(menu.querySelectorAll('[tabindex="0"]').length,1);
    key('Home');
    assert.equal(doc.activeElement,menu.children[0]);
    key('End');
    assert.equal(doc.activeElement,menu.children[2]);
    key('Escape');
    assert.equal(doc.activeElement,search);
    assert.equal(app.state.draft.items.length,0);
});

test('category controls appear when there is a choice and can reset a stale filter',async t=>{
    for(const stale of [false,true]){
        const h=setup();
        t.after(()=>h.close());
        const {app,w}=h;
        app.showDataTablePage();
        await flush();
        app.state.selected=h.sale._id;
        await app.refresh();
        app.state.catalogueLoaded=true;
        app.state.category=stale?'old':'';
        app.state.categories=stale?[]:[{id:'tea',name:'Tea'}];
        await h.click('add');
        const bar=w.document.querySelector('.kv2-category-chips');
        assert.equal(bar.children.length,stale?1:2);
        assert.equal(bar.firstElementChild.dataset.category,'');
        if(!stale)assert.equal(bar.lastElementChild.dataset.category,'tea');
        bar.firstElementChild.click();
        await flush();
        assert.equal(app.state.category,'');
    }
});

test('draft keyboard changes use the same line, preserve typed searches and never remove at one',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app}=h,doc=w.document;
    app.showDataTablePage();
    await flush();
    app.state.selected=h.sale._id;
    await app.refresh();
    await h.click('add');
    const add=()=>h.search()({item_id:'tea',item_name:'Tea',selling_price:30},1,()=>{});
    add();
    add();
    const search=doc.querySelector('#kv2-search');
    const key=async key=>{
        doc.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
        await flush();
    };
    search.focus();
    await key('ArrowUp');
    assert.equal(doc.activeElement.dataset.index,'1');
    await key('ArrowUp');
    assert.equal(doc.activeElement.dataset.index,'0');
    await key('-');
    assert.equal(app.state.draft.items.length,2);
    await key('+');
    assert.equal(doc.activeElement.textContent,'2');
    assert.equal(doc.querySelector('.kv2-draft-count').textContent,'3');
    assert.match(doc.querySelector('.kv2-round-total').textContent,/90/);
    search.value='espresso';
    await key('7');
    const modal=doc.querySelector('.kv2-line-editor');
    assert.equal(modal.querySelector('[name=qty]').value,'7');
    modal.querySelector('textarea').value='<b>No sugar</b>';
    modal.querySelector('[type=submit]').click();
    await flush();
    assert.equal(doc.activeElement.textContent,'7');
    assert.equal(doc.querySelector('.kv2-draft-line small').textContent,'<b>No sugar</b>');
    assert.equal(doc.querySelector('.kv2-draft-line small b'),null);
    assert.equal(app.state.draft.items[1].quantity,1);
    assert.equal(doc.querySelector('#kv2-search'),search);
    assert.equal(search.value,'espresso');
    assert.equal(JSON.parse(w.localStorage.getItem('posnic.kot-v2.draft:http://localhost:b:owner')).items[0].quantity,7);
    await h.click('removeDraft');
    assert.equal(doc.activeElement.dataset.action,'draftQuantity');
    assert.equal(doc.activeElement.textContent,'1');
    await h.click('removeDraft');
    assert.equal(doc.activeElement.id,'kv2-search');
    assert.equal(doc.activeElement.value,'espresso');
    assert.ok(doc.querySelector('[data-action=send]').disabled);
    assert.equal(h.calls.some(c=>c.method!=='get'),false);
});

test('an open note cannot replace a different saved round',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app}=h;
    app.showDataTablePage();
    await flush();
    app.state.selected=h.sale._id;
    await app.refresh();
    await h.click('add');
    h.search()({item_id:'tea',item_name:'Tea',selling_price:30},1,()=>{});
    await h.click('draftNote');
    const modal=w.document.querySelector('.kv2-line-editor');
    assert.equal(w.document.activeElement.name,'note');
    modal.querySelector('textarea').value='No sugar';
    const key='posnic.kot-v2.draft:http://localhost:b:owner';
    const newer=JSON.stringify({key:'other',items:[]});
    w.localStorage.setItem(key,newer);
    modal.querySelector('[type=submit]').click();
    await flush();
    assert.equal(w.localStorage.getItem(key),newer);
    assert.match(modal.querySelector('[role=alert]').textContent,/Reload/);
    assert.equal(app.state.draft.items[0].item_description,undefined);
});

test('note templates are optional and append once without replacing or truncating instructions',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {app,w}=h;
    app.showDataTablePage();
    await flush();
    app.state.selected=h.sale._id;
    await app.refresh();
    app.state.catalogueLoaded=true;
    app.state.catalogue=[{item_id:'tea',item_name:'Tea',selling_price:30}];
    await h.click('add');
    await h.click('pick');
    const modal=w.document.querySelector('dialog');
    const choices=modal.querySelector('details');
    const note=modal.querySelector('[name=note]');
    assert.equal(choices.open,false);
    note.value='No sugar';
    for(let i=0;i<2;i++){
        choices.open=true;
        choices.querySelector('[data-template="Less ice"]').click();
        assert.equal(note.value,'No sugar\nLess ice');
        assert.equal(choices.open,false);
        assert.equal(w.document.activeElement,note);
    }
    modal.querySelector('[type=submit]').click();
    await flush();
    assert.equal(app.state.draft.items[0].item_description,'No sugar\nLess ice');
    await h.click('draftNote');
    const editor=w.document.querySelector('.kv2-line-editor');
    const field=editor.querySelector('textarea');
    assert.equal(editor.querySelector('details').open,false);
    field.value='a'.repeat(500);
    editor.querySelector('[data-template="No ice"]').click();
    assert.equal(field.value,'a'.repeat(500));
    assert.match(editor.querySelector('[role=alert]').textContent,/500/);
});

test('shared table separates currency totals and opens the selected ticket at saved precision',async t=>{
 const h=setup();t.after(h.close);
 const doc=h.w.document;
 doc.documentElement.lang='de-DE';
 Object.assign(h.sale,{currencyDigits:3,currencyCode:'KWD',sales_total:12.345});
 h.app.showDataTablePage();await flush();await h.click('table');
 assert.match(doc.querySelector('.kv2-order footer strong').textContent,/12,345.*KWD/);
 const second={...h.sale,_id:'b'.repeat(24),currencyCode:'JPY',currencyDigits:0,sales_total:750};
 h.app.state.sales.push(second);
 h.app.state.floor[0].orders.push({id:second._id});
 await h.click('filter');
 const amounts=Array.from(doc.querySelectorAll('.kv2-table[data-table="t6"] b bdi'),node=>node.textContent);
 assert.equal(amounts.length,2);
 assert.match(amounts[0],/12,345.*KWD/);
 assert.match(amounts[1],/750.*(¥|JPY)/);
 await h.click('table');
 const choices=doc.querySelectorAll('dialog [data-action=selectOrder]');
 assert.equal(choices.length,2);
 assert.ok(choices[1].textContent.includes(amounts[1]));
});

test('fractional saved dishes retain served floor, localized entry and reduction reason',async t=>{
 const h=setup();t.after(h.close);
 const doc=h.w.document;
 doc.documentElement.lang='de-DE';
 h.sale.items[0].item_quantity=2.5;
 Object.assign(h.sale.restaurant_details.rounds[0].items[0],{quantity:2.5,served:1.25,remaining:1.25});
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('editLine');
 const d=doc.querySelector('dialog'),qty=d.querySelector('[name=qty]'),reason=d.querySelector('[name=reason]');
 const set=value=>{qty.value=value;qty.dispatchEvent(new h.w.Event('input'));};
 assert.equal(qty.value,'2,5');
 for(const value of ['1,0','1,2.5','0','-1','1e2','0,0000000000001']){
  set(value);assert.equal(qty.checkValidity(),false);
  assert.equal(d.querySelector('[data-last-dish]').hidden,true);
 }
 set('١٫٥');
 assert.ok(qty.checkValidity());
 assert.equal(d.querySelector('[data-quantity-change]').textContent,'2,5 → 1,5');
 assert.equal(reason.required,true);
 qty.dispatchEvent(new h.w.KeyboardEvent('keydown',{key:'ArrowDown'}));
 assert.equal(qty.value,'١٫٥');
 reason.value='Changed portion';d.querySelector('[type=submit]').click();await flush();
 const writes=h.calls.filter(c=>c.url==='sales/updateOrder');
 assert.equal(writes.length,1);
 assert.equal(writes[0].body.items[0].quantity,1.5);
 assert.equal(writes[0].body.change_reason,'Changed portion');
});

for(const change of ['branch','user','route','other draft','guest edit']){
    test('seating recheck must not overwrite a changed '+change,async t=>{
        const h=setup();
        t.after(()=>h.close());
        const {w,app}=h;
        app.showDataTablePage();
        await flush();
        await h.click('new');
        const modal=w.document.querySelector('.kv2-seating-dialog');
        modal.querySelector('[value=t7]').click();
        modal.querySelector('[data-guests="3"]').click();
        const get=w.PosnicPro.get;
        let finish;
        w.PosnicPro.get=(o,done,fail)=>get(o,data=>{
            if(o.url==='captain/v1/tables')finish=()=>done(data);
            else done(data);
        },fail);
        modal.querySelector('[type=submit]').click();
        assert.equal(typeof finish,'function');
        const saved='posnic.kot-v2.draft:http://localhost:b:owner';
        const local=w.PosnicPro.local.get;
        if(change==='branch')w.PosnicPro.local.get=k=>k==='branch_id_set'?'elsewhere':local(k);
        if(change==='user')w.PosnicPro.local.get=k=>k==='userid'?'other':local(k);
        if(change==='route')w.location.hash='#/sales';
        if(change==='other draft')w.localStorage.setItem(saved,'{"key":"newer"}');
        if(change==='guest edit')modal.querySelector('[data-guests="4"]').click();
        finish();
        await flush();
        assert.equal(app.state.draft,null);
        assert.equal(w.localStorage.getItem(saved),change==='other draft'?'{"key":"newer"}':null);
        assert.equal(w.localStorage.getItem('posnic.kot-v2.draft:http://localhost:elsewhere:owner'),null);
        assert.ok(modal.querySelector('[role=alert]').textContent);
        assert.equal(h.calls.some(call=>call.method!=='get'),false);
    });
}

for(const filled of [false,true]){
    test('a stale '+(filled?'discard confirmation':'empty round')+' cannot erase another tab’s draft',async t=>{
        const h=setup();
        t.after(()=>h.close());
        const {w,app}=h;
        app.showDataTablePage();
        await flush();
        app.state.selected=h.sale._id;
        await app.refresh();
        await h.click('add');
        if(filled){
            h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
            await h.click('discard');
        }
        const key='posnic.kot-v2.draft:http://localhost:b:owner';
        const replacement=JSON.stringify({key:'newer',items:[{name:'Cake'}]});
        w.localStorage.setItem(key,replacement);
        if(filled)w.document.querySelector('dialog footer button').click();
        else await h.click('discard');
        await flush();
        assert.equal(w.localStorage.getItem(key),replacement);
        assert.ok(app.state.draft);
        assert.ok(h.errors.length || w.document.querySelector('dialog [role=alert]')?.textContent);
    });
}

for(const point of ['add','send','read','accepted','refused','review','retry']){
    test('a replaced restaurant round survives '+point,async t=>{
        const h=setup();
        t.after(()=>h.close());
        const {app,w}=h;
        app.showDataTablePage();
        await flush();
        app.state.selected=h.sale._id;
        await app.refresh();
        await h.click('add');
        const add=()=>h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
        add();
        const key='posnic.kot-v2.draft:http://localhost:b:owner';
        const draft=app.state.draft;
        const newer=JSON.stringify({...draft,key:'later',items:[{name:'Tea',quantity:1}]});
        const replace=()=>w.localStorage.setItem(key,newer);
        const get=w.PosnicPro.get, post=w.PosnicPro.post;
        let writes=0;
        w.PosnicPro.get=(options,done,fail)=>get(options,value=>{
            if(point==='read' && options.url==='sales/'+h.sale._id)replace();
            done(value);
        },fail);
        w.PosnicPro.post=(options,done,fail)=>{
            writes++;
            if(point==='retry')return fail({responseJSON:{message:'Offline'}});
            if(point==='accepted' || point==='refused' || point==='review')replace();
            if(point==='refused')return fail({responseJSON:{message:'Check price',data:{state:'invalid_price'}}});
            if(point==='review')return fail({responseJSON:{message:'order_changed'}});
            return post(options,done,fail);
        };
        if(point==='retry')await h.click('send');
        if(['add','send','retry'].includes(point))replace();
        if(point==='add')add();
        else await h.click('send');
        assert.equal(w.localStorage.getItem(key),newer);
        assert.equal(writes,['add','send','read'].includes(point)?0:1);
        if(point==='add')assert.equal(draft.items.length,1);
        if(point==='accepted')assert.equal(app.state.draft,null);
    });
}

test('a changed round warns without taking focus and only the same saved round clears the warning',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app}=h;
    app.showDataTablePage();
    await flush();
    app.state.selected=h.sale._id;
    await app.refresh();
    await h.click('add');
    h.search()({item_id:'bread',selling_price:10,item_name:'Bread'},1,()=>{});
    const key='posnic.kot-v2.draft:http://localhost:b:owner';
    const original=w.localStorage.getItem(key);
    const query=s=>w.document.querySelector(s);
    const search=query('#kv2-search');
    search.focus();
    search.value='coff';
    const update=(key,value)=>{
        w.localStorage.setItem(key,value);
        w.dispatchEvent(new w.StorageEvent('storage',{key,newValue:value}));
    };
    update(key+'-another','{}');
    assert.equal(query('.kv2-round-conflict'),null);
    update(key,'{"key":"elsewhere"}');
    update(key,'{"key":"later"}');
    assert.equal(w.document.querySelectorAll('.kv2-round-conflict').length,1);
    assert.equal(query('.kv2-round-conflict button').textContent,'Reload');
    assert.ok(query('.kv2-editor [data-action=send]').disabled);
    assert.equal(w.document.activeElement,search);
    assert.equal(search.value,'coff');
    update(key,original);
    assert.equal(query('.kv2-round-conflict'),null);
    assert.equal(query('.kv2-editor [data-action=send]').disabled,false);
    assert.equal(h.calls.some(call=>call.method!=='get'),false);
});

test('Arabic round text follows the operator language and isolates mixed customer and table names',async t=>{
    const h=setup();
    t.after(()=>h.close());
    const {w,app}=h;
    const doc=w.document;
    doc.documentElement.lang='ar';
    doc.documentElement.dir='rtl';
    const labels={
        lang_captain_collect_payment:'تحصيل الدفع',
        lang_print_bill:'طباعة الفاتورة',
        lang_kot_print_button:require('../languages/ar.json').lang_kot_print_button,
        lang_discount_title:'خصم',
        lang_action_title:'الإجراءات',
        lang_add_items:'إضافة أصناف',
        lang_kot_workspace_merge:'دمج الطاولات',
        lang_kot_workspace_note:'ملاحظة للمطبخ',
        lang_summary:'الملخص',
        lang_choose_customer_2:'اختر العميل',
        lang_walk_in_customer:'عميل عابر',
        lang_refresh_orders:'تحديث "الطلبات" & KOT',
        lang_last_updated:'آخر تحديث'
    };
    w.PosnicPro.i18n.t=(key,fallback)=>labels[key] || fallback;
    h.sale.table_number='شرفة A-14';
    h.sale.customer_name='ريم B-12';
    app.showDataTablePage();
    await flush();
    app.state.selected=h.sale._id;
    await app.refresh();
    const query=selector=>doc.querySelector(selector);
    assert.equal(query('.kv2-heading [data-action=refresh]').getAttribute('aria-label'),labels.lang_refresh_orders);
    assert.equal(query('.kv2-heading [data-action=refresh]').title,labels.lang_refresh_orders);
    assert.match(query('.kv2-heading small').textContent,/آخر تحديث/);
    assert.equal(query('.kv2-customer strong bdi').textContent,h.sale.customer_name);
    for (const [action,key] of Object.entries({pay:'lang_captain_collect_payment',printKOT:'lang_kot_print_button',
        printBill:'lang_print_bill',discount:'lang_discount_title',actions:'lang_action_title'}))
        assert.equal(query('.kv2-order [data-action='+action+'] span').textContent,labels[key]);
    assert.equal(query('.kv2-order [data-action=merge]').getAttribute('aria-label'),labels.lang_kot_workspace_merge);
    assert.equal(query('.kv2-order [data-action=add]').textContent,'＋ '+labels.lang_add_items);
    assert.equal(query('.kv2-breakdown summary').textContent,labels.lang_summary+' · '+labels.lang_kot_workspace_note);
    await h.click('add');
    assert.equal(query('.kv2-editor-table bdi').textContent,h.sale.table_number);
    assert.equal(query('.kv2-customer strong bdi').textContent,h.sale.customer_name);
    assert.equal(query('.kv2-customer [data-action=customer]').textContent,labels.lang_choose_customer_2);
});

test('activity separates instructions from new portions, formats outlet times and keeps both scroll positions',async t=>{
 const h=setup();t.after(()=>h.close());
 const doc=h.w.document;
 doc.documentElement.lang='en-GB';
 const details=h.sale.restaurant_details;
 details.time_zone='Asia/Kolkata';
 details.events=[
  {kind:'kot',at:'2026-12-31T22:00:00Z',sequence:1,actor:'A',items:[{action:'add',name:'Tea',quantity:2}]},
  {kind:'kot',at:'2026-12-31T22:01:00Z',sequence:2,actor:'A',items:[{action:'amend',name:'Tea',quantity:2,note:'<hot>'}],note:'No sugar'},
  {kind:'kot',at:'2026-12-31T22:02:00Z',sequence:3,actor:'B',items:[{action:'cancel',name:'Tea',quantity:1}],reason:'Changed order'},
  {kind:'handover',at:'2026-12-31T22:03:00Z',actor:'B',to:'ريم'},
  {kind:'bill_requested',at:'2026-12-31T22:04:00Z'},
  {kind:'bill_printed',at:'2026-12-31T22:05:00Z'},
  {kind:'served',at:null,items:[{name:'Tea',quantity:1}]}
 ];
 const original=JSON.stringify(details);
 h.app.showDataTablePage();await flush();await h.click('table');
 const list=()=>doc.querySelector('.kv2-lines');
 const toggle=async value=>{doc.querySelector('.kv2-tab[data-value='+value+']').click();await flush();};
 list().scrollTop=123;
 await toggle('activity');
 assert.equal(doc.activeElement.dataset.value,'activity');
 assert.equal(doc.activeElement.getAttribute('aria-pressed'),'true');
 const events=[...list().querySelectorAll('article')].map(el=>el.textContent);
 assert.match(events[0],/Bill printed/);
 assert.match(events[1],/Bill requested/);
 assert.match(events[2],/B → ريم/);
 assert.match(events[3],/Cancelled.*1 × Tea.*Changed order/);
 assert.match(events[4],/Changes.*Tea.*<hot>.*No sugar/);
 assert.doesNotMatch(events[4],/×/);
 assert.equal(list().querySelector('hot'),null);
 assert.match(events[5],/2027.*03:30.*Added.*2 × Tea/);
 assert.match(events[6],/Served.*Not recorded/);
 list().scrollTop=55;
 await toggle('order');
 assert.equal(list().scrollTop,123);
 await toggle('activity');
 assert.equal(list().scrollTop,55);
 assert.equal(JSON.stringify(details),original);
});
test('an empty activity log never implies that a dish was served',async t=>{
 const h=setup();t.after(()=>h.close());
 h.app.showDataTablePage();await flush();await h.click('table');
 h.w.document.querySelector('[data-value=activity]').click();await flush();
 assert.equal(h.w.document.querySelector('[data-activity]').textContent,'No activity yet.');
});

test('table activity checks access at use and returns to a freshly read ticket only once',async t=>{
    const h=setup(); t.after(h.close);
    const show=async()=>{h.app.showDataTablePage();await flush();};
    const history=()=>h.w.document.querySelector('[data-action="ticketHistory"]');
    await show();
    assert.equal(history(),null);
    const sales={read:true,write:true};
    h.w.PosnicPro.userACL={sales};
    await show();
    await h.click('table');
    sales.read=false;
    await h.click('ticketHistory');
    assert.equal(h.w.location.hash,'#/kot_v2');
    sales.read=true;
    await h.click('ticketHistory');
    assert.equal(h.w.location.hash,'#/kothistory');
    h.sale.person_count=5;
    h.w.location.hash='#/kot_v2';
    await show();
    assert.equal(h.app.state.sale.person_count,5);
    await show();
    assert.equal(h.app.state.selected,null);
    await h.click('table');
    await h.click('ticketHistory');
    h.sale.payment_status='Paid';
    h.w.location.hash='#/kot_v2';
    await show();
    assert.equal(h.app.state.sale,null);
    assert.equal(h.calls.some(c=>c.method!=='get'),false);
});

test('an unsent round survives activity history and a change of operator discards the selection',async t=>{
    const h=setup(); t.after(h.close);
    h.w.PosnicPro.userACL={sales:{read:true,write:true}};
    const show=async()=>{h.app.showDataTablePage();await flush();};
    await show();await h.click('table');await h.click('add');
    h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
    await h.click('expand');await h.click('ticketHistory');
    assert.equal(h.w.location.hash,'#/kothistory');
    h.w.location.hash='#/kot_v2';
    await show();
    assert.equal(h.app.state.draft.items.length,1);
    await h.click('ticketHistory');
    const get=h.w.PosnicPro.local.get;
    h.w.PosnicPro.local.get=k=>k==='username'?'another':get(k);
    h.w.location.hash='#/kot_v2';
    await show();
    assert.equal(h.app.state.draft,null);
    assert.equal(h.app.state.selected,null);
    assert.equal(h.calls.some(c=>c.method!=='get'),false);
});

test('return to order validates the immediate entry and permission again before navigating once',async t=>{
    const h=setup(); t.after(h.close);
    const {w,app}=h;
    const sales={read:true};
    w.PosnicPro.userACL={sales};
    const order={index:0,key:'order',url:w.location.href};
    w.navigation={currentEntry:order,entries:()=>[order]};
    let count=0;
    w.history.back=()=>count++;
    app.showDataTablePage();await flush();
    assert.equal(app.canReturnToOrder(),false);
    await h.click('ticketHistory');
    w.navigation.currentEntry={index:1,key:'activity'};
    assert.equal(app.canReturnToOrder(),true);
    sales.read=false;
    app.returnToOrder();
    sales.read=true;
    w.navigation.entries=()=>[{...order,key:'replaced'}];
    app.returnToOrder();
    w.navigation.entries=()=>[{...order,url:'http://localhost/#/sales'}];
    app.returnToOrder();
    assert.equal(count,0);
    w.navigation.entries=()=>[order];
    app.returnToOrder();app.returnToOrder();
    assert.equal(count,1);
});

test('return without Navigation API replaces only the saved local order hash',async t=>{
    const h=setup(); t.after(h.close);
    h.w.PosnicPro.userACL={sales:{read:true}};
    h.app.showDataTablePage();await flush();
    await h.click('table');
    await h.click('ticketHistory');
    h.app.returnToOrder();
    assert.equal(h.w.location.hash,'#/kot_v2');
    h.app.showDataTablePage();await flush();
    assert.equal(h.app.state.selected,h.sale._id);
    assert.equal(h.app.canReturnToOrder(),false);
});

test('editing from activity refuses unsent items, unreadable storage and revoked write access', async t=>{
    const h=setup();t.after(h.close);
    const sales={read:true,write:true};
    h.w.PosnicPro.userACL={sales};
    h.app.showDataTablePage();await flush();
    await h.click('table');await h.click('ticketHistory');
    const key='posnic.kot-v2.draft:http://localhost:b:owner';
    for (const value of ['{',JSON.stringify({items:[{name:'Naan'}],saleId:'b'.repeat(24)})]){
        h.w.localStorage.setItem(key,value);
        assert.equal(h.app.openFromHistory(h.sale._id),false);
        assert.equal(h.w.localStorage.getItem(key),value);
    }
    h.w.localStorage.removeItem(key);
    sales.write=false;
    assert.equal(h.app.openFromHistory(h.sale._id),false);
    sales.write=true;
    assert.equal(h.app.openFromHistory('../sales'),false);
    assert.equal(h.w.location.hash,'#/kothistory');
    assert.equal(h.app.openFromHistory(h.sale._id),true);
    assert.equal(h.w.location.hash,'#/kot_v2/'+h.sale._id);
    h.app.showDetails(h.sale._id);await flush();
    assert.equal(h.app.state.sale._id,h.sale._id);
    assert.equal(h.calls.some(c=>c.method!=='get'),false);
});

test('editing a ticket closed between the history list and detail never offers bill actions', async t=>{
    const h=setup();t.after(h.close);
    h.w.PosnicPro.userACL={sales:{read:true,write:true}};
    h.app.showDataTablePage();await flush();
    await h.click('ticketHistory');
    assert.equal(h.app.openFromHistory(h.sale._id),true);
    h.sale.floor_closed_at='2026-12-29T12:00:00Z';
    h.app.showDetails(h.sale._id);await flush();
    assert.equal(h.app.state.sale,null);
    assert.ok(h.w.document.querySelector('.kv2-unavailable'));
    assert.equal(h.w.document.querySelector('.kv2-order [data-action=pay]'),null);
});

for (const action of ['add','discount']) {
    test('history '+action+' opens the selected bill without posting',async t=>{
        const h=setup();t.after(h.close);
        const {app,w,sale}=h;
        w.PosnicPro.userACL={sales:{read:true,write:true}};
        app.showDataTablePage();await flush();
        await h.click('ticketHistory');
        assert.equal(app.openFromHistory(sale._id,action),true);
        app.showDetails(sale._id);await flush();
        if(action==='add'){
            assert.equal(app.state.draft.saleId,sale._id);
            assert.equal(w.document.activeElement.id,'kv2-search');
        }else{
            assert.ok(w.document.querySelector('.kv2-discount-dialog[open]'));
            assert.equal(app.state.draft,null);
        }
        assert.equal(h.calls.some(c=>c.method!=='get'),false);
    });
    test('history '+action+' cannot change a bill collected in part during navigation',async t=>{
        const h=setup();t.after(h.close);
        const {app,w,sale}=h;
        w.PosnicPro.userACL={sales:{read:true,write:true}};
        app.showDataTablePage();await flush();
        await h.click('ticketHistory');
        assert.equal(app.openFromHistory(sale._id,action),true);
        Object.assign(sale,{partial_check:true,payment_pending:20,captain_payment_plan:'plan'});
        app.showDetails(sale._id);await flush();
        assert.equal(app.state.draft,null);
        assert.equal(w.document.querySelector('.kv2-discount-dialog[open]'),null);
        assert.equal(h.calls.some(c=>c.method!=='get'),false);
    });
}

test('history cancellation requires a reason and loses authorization if a peer starts a round',async t=>{
    const h=setup();t.after(h.close);
    const {app,w,sale}=h;
    const reviews=[];
    w.PosnicPro.userACL={sales:{read:true,write:true}};
    w.PosnicPro.kothistory={cancel:(...args)=>reviews.push(args)};
    app.showDataTablePage();await flush();
    await h.click('ticketHistory');
    assert.equal(app.openFromHistory(sale._id,'cancel'),true);
    app.showDetails(sale._id);await flush();
    assert.equal(reviews.length,1);
    const [id,trigger,valid,,options]=reviews[0];
    assert.equal(id,sale._id);
    assert.equal(trigger.dataset.action,'actions');
    assert.equal(options.requireReason,true);
    assert.equal(valid(),true);
    const key='posnic.kot-v2.draft:http://localhost:b:owner';
    assert.equal(options.canCancel(),true);
    w.localStorage.setItem(key,'{');
    assert.equal(options.canCancel(),false);
    assert.equal(w.localStorage.getItem(key),'{');
    assert.equal(h.calls.some(c=>c.method!=='get'),false);
});

test('history payment targets the selected bill and a different bill cannot dismiss it',async t=>{
    const h=setup();t.after(h.close);
    const {app,w,sale}=h;
    const calls=[];
    w.PosnicPro.userACL={sales:{read:true,write:true}};
    w.CaptainPayments={open:(...args)=>calls.push(args)};
    w.history.replaceState(null,'','#/kot_v2/'+sale._id);
    app.showDetails(sale._id);await flush();
    const root=w.document.querySelector('#kot_v2');
    Object.defineProperty(root,'offsetParent',{get:()=>w.document.body});
    await h.click('ticketHistory');
    assert.equal(app.openFromHistory(sale._id,'pay'),true);
    app.showDetails(sale._id);await flush();
    assert.deepEqual(calls,[['\u001fticket:'+sale._id,'b']]);
    const recorded=id=>w.dispatchEvent(new w.CustomEvent('captain:payment-recorded',{
        cancelable:true,detail:{table:'\u001fticket:'+id,displayTable:'6 · K-832',remaining:0,amountText:'₹71'}
    }));
    assert.equal(recorded('b'.repeat(24)),true);
    assert.equal(app.state.sale._id,sale._id);
    assert.equal(recorded(sale._id),false);
    await flush();
    assert.match(root.querySelector('.kv2-paid h2').textContent,/K-832/);
    assert.doesNotMatch(root.textContent,/ticket:/);
});

for (const uncertain of [false,true]) test('capacity rejection '+(uncertain?'after a lost response keeps the original request':'retains ten guests and dishes for a new table'),async()=>{
 const h=setup();
 try{
  h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');
  h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
  const d=h.app.state.draft;
  Object.assign(d,{saleId:null,table:'6',tableId:'t6',guests:10,dineType:'Dine-in',customer:{name:'Guest',phone:'123'}});
  d.items[0].item_description='No onion';
  saveFixtureRound(h);
  const original=JSON.stringify(d.items),key=d.key;
  const get=h.w.PosnicPro.get;
  h.w.PosnicPro.get=(opts,done,fail)=>get(opts,result=>{
   if(opts.url==='captain/v1/tables')for(const table of result.data.tables)table.max_capacity=table.id==='t6'?5:10;
   done(result);
  },fail);
  setup.failure=true;
  if(uncertain){
   setup.failureResponse={message:'Connection interrupted'};
   await h.click('send');
   assert.ok(d.intent);
  }
  setup.failureResponse={message:'Choose a table with enough seats.',data:{state:'table_capacity_exceeded',capacity:5}};
  await h.click('send');
  const change=h.w.document.querySelector('[data-action=changeDraftTable]');
  if(uncertain){
   assert.ok(d.intent);assert.equal(d.key,key);assert.equal(change,null);
   const requests=h.calls.filter(c=>c.method==='post');
   assert.equal(requests.length,2);assert.deepEqual(requests[0].body,requests[1].body);
   return;
  }
  assert.equal(d.intent,undefined);assert.ok(change);
  assert.match(h.w.document.querySelector('.kv2-table-conflict').textContent,/5/);
  await h.click('changeDraftTable');
  const modal=h.w.document.querySelector('dialog');
  assert.equal(modal.querySelector('[name=guests]').value,'10');
  modal.querySelector('[value=t7]').checked=true;
  modal.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
  assert.equal(d.tableId,'t7');assert.equal(d.guests,10);assert.notEqual(d.key,key);
  assert.equal(d.customer.name,'Guest');assert.equal(d.customer.phone,'123');
  assert.equal(JSON.stringify(d.items),original);assert.equal(d.tableConflict,undefined);
  assert.equal(h.calls.filter(c=>c.method==='post').length,1);
  setup.failure=false;
  await h.click('send');
  const requests=h.calls.filter(c=>c.method==='post');
  assert.equal(requests.length,2);
  const sent=requests[1].body;
  assert.equal(sent.kiosk_table_id,'t7');assert.equal(sent.person_count,10);
  assert.equal(sent.customer_name,'Guest');assert.equal(sent.customerMobile,'123');
  assert.deepEqual(sent.items,requests[0].body.items);
  assert.notEqual(sent.idempotencyKey,requests[0].body.idempotencyKey);
 }finally{setup.failure=false;setup.failureResponse=null;h.close();}
});

test('capacity rejection is immediate for ten guests on a five-seat table and clears after correction',async()=>{
 const h=setup();
 try{
  const get=h.w.PosnicPro.get;
  h.w.PosnicPro.get=(opts,done,fail)=>get(opts,result=>{
   if(opts.url==='captain/v1/tables')for(const table of result.data.tables)table.max_capacity=5;
   done(result);
  },fail);
  h.app.showDataTablePage();await flush();await h.click('new');
  const modal=h.w.document.querySelector('.kv2-seating-dialog');
  const guests=modal.querySelector('[name=guests]');
  modal.querySelector('[value=t7]').click();
  guests.value='10';guests.dispatchEvent(new h.w.Event('input',{bubbles:true}));
  assert.equal(guests.checkValidity(),false);assert.match(guests.validationMessage,/Maximum seats · 5/);
  assert.equal(guests.getAttribute('aria-invalid'),'true');
  assert.match(modal.querySelector('.kv2-over-capacity small').textContent,/Maximum seats · 5/);
  guests.value='5';guests.dispatchEvent(new h.w.Event('input',{bubbles:true}));
  assert.equal(guests.checkValidity(),true);assert.equal(guests.hasAttribute('aria-invalid'),false);
  assert.equal(h.calls.some(c=>c.method==='post'),false);
 }finally{h.close();}
});
