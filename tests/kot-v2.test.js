const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const source=fs.readFileSync('frontend/static/script/js/modules/js/kot_v2.js','utf8');
function setup(){
 const dom=new JSDOM('<div id="v-pills-dashboard"></div><div id="kot" class="page_loader"></div>',{url:'http://localhost/#/kot_v2',runScripts:'outside-only'}),w=dom.window;
 w.$=require('jquery')(w);w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
 const calls=[],effects=[],errors=[];
 const sale={_id:'a'.repeat(24),table_number:'6',dine_type:'Dine-in',person_count:2,updated_date:'2026-10-05T06:00:00Z',created_date:'2026-10-05T06:00:00Z',payment_status:'Unpaid',sale_process:'KOT',sales_total:60,items:[{item_id:'tea',line_id:'original',item_name:'Tea',item_quantity:2,item_price:30}],restaurant_details:{rounds:[{id:'c0',items:[{id:'c0i0',line_key:'original',product:'tea',name:'Tea',quantity:2,served:0,remaining:2}]}]}};
 let search;
 w.PosnicPro={i18n:{t:(_,fallback)=>fallback},local:{get:k=>({table_options:'enable',branch_id_set:'b',username:'owner',currencySign:'₹'}[k])},escapeHtml:s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),HideSideBarModal(){},alert:(_,m)=>errors.push(m),restaurantFeedback:{apply(){},load(){},play:k=>effects.push(k)},kot:{bindProductSearch:(_,callback)=>search=callback,editLine:(l,q)=>({product_id:l.item_id,line_id:l.line_id,quantity:q??l.item_quantity,price:l.item_price}),},kotWorkspace:{editPayload:(s,items)=>({order_id:s._id,items,seen_at:s.updated_date})}};
 for(const method of ['get','post','put'])w.PosnicPro[method]=(o,done,fail)=>{const body=typeof o.data==='string'?JSON.parse(o.data):o.data;calls.push({method,url:o.url,body});if(setup.failure&&method==='post'){fail({responseJSON:setup.failureResponse||{message:'Offline'}});return;}let data={};if(o.url==='captain/v1/tables')data={guestsRequired:setup.guestsRequired===true,roomVenues:setup.roomVenues||[],tables:[{id:'t6',tableorder_value:'6',status:'occupied',orders:[{id:sale._id}]},{id:'t7',tableorder_value:'7',status:'available',orders:[]}]};else if(o.url==='sales')data={list:sale.payment_status==='Paid'&&!sale.floor_lifecycle?[]:[sale],total:1};else if(o.url==='sales/'+sale._id)data=JSON.parse(JSON.stringify(sale));else if(o.url==='items/instantItemTax')data={id:'tax',rate:5,name:'GST'};else if(o.url==='items/instanceItemInsert')data={id:'instant',selling_price:25};done({type:'success',data});};
 w.eval(source);const app=w.PosnicPro.kot_v2;
 const click=async a=>{w.document.querySelector('[data-action="'+a+'"]').click();await flush();};
 return {dom,w,app,calls,effects,errors,sale,click,search:()=>search,close:()=>dom.window.close()};
}
test('add again stays in a durable draft, preserves original quantity, sends one additional line',async()=>{const h=setup();h.app.state.selected=h.sale._id;h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('again');h.w.document.querySelector('dialog form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.calls.filter(c=>c.method==='post').length,0);assert.equal(h.sale.items[0].item_quantity,2);assert.equal(h.app.state.draft.items[0].quantity,1);assert.notEqual(h.app.state.draft.items[0].line_id,'original');assert.ok(h.w.localStorage.length);await h.click('send');const sent=h.calls.find(c=>c.url==='sales/updateOrder');assert.equal(sent.body.items.length,2);assert.equal(sent.body.items[0].quantity,2);assert.equal(sent.body.items[1].quantity,1);assert.deepEqual(h.effects,['first','sent']);assert.equal(h.app.state.draft,null);h.close();});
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
test('an empty draft does not block a different table',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');h.app.state.filter='all';await h.click('expand');h.w.document.querySelector('[data-table="t7"]').click();await flush();assert.equal(h.app.state.draft,null);assert.ok(h.w.document.querySelector('.kv2-seating-dialog'));assert.equal(h.errors.length,0);h.close();
});

test('opening table orders waits for an explicit table selection',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();assert.equal(h.app.state.selected,null);assert.equal(h.app.state.sale,null);assert.ok(h.w.document.querySelector('.kv2-welcome'));await h.click('table');assert.equal(h.app.state.selected,h.sale._id);assert.ok(h.w.document.querySelector('[data-action=add]'));h.close();
});

test('sad chef plays only after a successful order cancellation',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');
 const cancel=async()=>{await h.click('actions');h.w.document.querySelector('[data-action=cancel]').click();await flush();const d=h.w.document.querySelector('dialog');d.querySelector('[name=reason]').value='Duplicate order';d.querySelector('[type=submit]').click();await flush();};
 setup.failure=true;try{await cancel();assert.equal(h.effects.includes('cancelled'),false);h.w.document.querySelector('dialog [data-close]').click();}finally{setup.failure=false;}
 await cancel();assert.equal(h.effects.filter(e=>e==='cancelled').length,1);assert.equal(h.calls.filter(c=>c.url==='sales/updateOrder').at(-1).body.status,'cancelled');h.close();
});

test('confirmed order conflict unlocks and reconciles the draft instead of trapping saved retries',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});const key=h.app.state.draft.key;
 setup.failure=true;setup.failureResponse={message:'order_changed'};try{await h.click('send');assert.equal(h.app.state.draft.intent,undefined);assert.notEqual(h.app.state.draft.key,key);assert.equal(h.app.state.draft.items.length,1);assert.equal(h.effects.includes('sent'),false);await h.click('removeDraft');assert.equal(h.app.state.draft.items.length,0);}finally{setup.failure=false;setup.failureResponse=null;h.close();}
});

test('customer entry waits for pending-send recovery and opens automatically after rejection is reconciled',async()=>{
 const h=setup();h.w.$.fn.autocomplete=function(){return this;};h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});h.app.state.draft.intent={url:'sales/updateOrder',body:{}};
 await h.click('customer');assert.equal(h.w.document.querySelector('[name=phone]'),null);assert.match(h.w.document.querySelector('dialog').textContent,/previous submission/);
 setup.failure=true;setup.failureResponse={message:'order_changed'};try{h.w.document.querySelector('dialog [type=submit]').click();await flush();assert.ok(h.w.document.querySelector('[name=phone]'));assert.equal(h.app.state.draft.items.length,1);assert.equal(h.app.state.draft.intent,undefined);}finally{setup.failure=false;setup.failureResponse=null;h.close();}
});


test('occupied-table refusal unlocks both new and restored sends so Cancel exits without another write',async()=>{
 for(const restored of [false,true]){
  const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
  const d=h.app.state.draft;delete d.saleId;d.table='6';d.dineType='Dine-in';const key=d.key;
  if(restored)d.intent={url:'sales/qrOrder',body:{idempotencyKey:key}};
  setup.failure=true;setup.failureResponse={message:'Table 6 already has an open order. Add to it, or settle it first.'};
  try{await h.click('send');assert.equal(d.intent,undefined);assert.notEqual(d.key,key);assert.equal(d.items.length,1);assert.equal(h.effects.includes('sent'),false);const writes=h.calls.filter(c=>c.method==='post').length;await h.click('discard');assert.equal(h.app.state.draft,null);assert.equal(h.calls.filter(c=>c.method==='post').length,writes);}finally{setup.failure=false;setup.failureResponse=null;h.close();}
 }
});

test('Cancel recovery closes after an occupied-table rejection and allows leaving the retained draft',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
 const d=h.app.state.draft;delete d.saleId;d.table='6';d.intent={url:'sales/qrOrder',body:{idempotencyKey:d.key}};
 setup.failure=true;setup.failureResponse={message:'Table 6 already has an open order. Add to it, or settle it first.'};
 try{await h.click('discard');h.w.document.querySelector('dialog[open] [type=submit]').click();await flush();assert.equal(h.w.document.querySelector('dialog[open]'),null);assert.equal(d.intent,undefined);await h.click('discard');assert.equal(h.app.state.draft,null);}finally{setup.failure=false;setup.failureResponse=null;h.close();}
});


test('off-menu entry checks a saved send before collecting fields or creating a product',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
 h.app.state.draft.intent={url:'sales/updateOrder',body:{}};
 await h.click('offmenu');assert.equal(h.w.document.querySelector('dialog[open] [name=price]'),null);assert.match(h.w.document.querySelector('dialog[open]').textContent,/previous submission/);assert.equal(h.calls.some(c=>c.url==='items/instanceItemInsert'),false);
 setup.failure=true;setup.failureResponse={message:'order_changed'};
 try{h.w.document.querySelector('dialog[open] [type=submit]').click();await flush();assert.equal(h.app.state.draft.intent,undefined);setup.failure=false;await h.click('offmenu');h.w.document.querySelector('dialog[open] [name=name]').value='Soup';h.w.document.querySelector('dialog[open] [name=price]').value='25';h.w.document.querySelector('dialog[open] form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.app.state.draft.items.length,2);assert.equal(h.calls.filter(c=>c.url==='items/instanceItemInsert').length,1);assert.equal(h.w.document.querySelector('dialog[open]'),null);}finally{setup.failure=false;setup.failureResponse=null;h.close();}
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
 searchConfig.onSelect({data:{id:'person',name:'Anita',phone:'123'}});assert.equal(submit.disabled,false);assert.equal(submit.textContent,'Use this customer');assert.match(modal.querySelector('[data-selected-customer]').textContent,/Anita/);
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

test('customer suggestions start with ten customers inside the form and ignore stale searches',async()=>{
 const h=setup();let config,initial=false;
 try {
 h.w.$.fn.autocomplete=function(value){if(typeof value==='object')config=value;if(value==='onValueChange')initial=true;return this;};
 h.app.showDataTablePage();await flush();await h.click('table');await h.click('customer');
 const modal=h.w.document.querySelector('dialog');assert.equal(initial,true);assert.equal(config.minChars,0);assert.equal(config.appendTo,modal.querySelector('[data-customer-results]'));assert.ok(config.appendTo.closest('section'));
 const requests=[];h.w.PosnicPro.get=(o,done)=>requests.push({o,done});let defaults;
 config.lookup('',r=>defaults=r);assert.equal(requests[0].o.url,'customers');assert.equal(requests[0].o.data.limit,10);
 requests[0].done({type:'success',data:{list:Array.from({length:12},(_,i)=>({_id:'id'+i,name:'Customer '+i,phone:'123'}))}});await flush();assert.equal(defaults.suggestions.length,10);assert.equal(defaults.suggestions[0].data.id,'id0');
 let old=false,latest=false;config.lookup('a',()=>old=true);config.lookup('ab',()=>latest=true);
 requests[2].done({suggestions:[{id:'new',name:'Ab'}]});await flush();requests[1].done({suggestions:[{id:'old',name:'A'}]});await flush();assert.equal(latest,true);assert.equal(old,false);
 } finally {h.close();}
});

test('bill breakdown shows saved tax labels, charges and the full discount',async()=>{
 const h=setup();h.sale.items[0].tax_name='GST';h.sale.items[0].tax_rate=5;h.sale.items[0].tax_amount=3;h.sale.tax=3;h.sale.charges=[{name:'Parcel',amount:10}];h.sale.discount=2;h.sale.sale_extra_discount=4;
 h.app.showDataTablePage();await flush();await h.click('table');const bill=h.w.document.querySelector('.kv2-breakdown');assert.match(bill.textContent,/GST \(5%\)/);assert.match(bill.textContent,/Parcel/);assert.match(bill.textContent,/₹10.00/);assert.match(bill.textContent,/Discount ₹6.00/);assert.ok(bill.querySelector('[data-action=charges]'));h.close();
});
test('additional charges save named values with revision',async()=>{
 const h=setup();const localGet=h.w.PosnicPro.local.get;h.w.PosnicPro.local.get=k=>k==='general_settings'?'{"custom_charges_enable":true}':localGet(k);h.app.showDataTablePage();await flush();await h.click('table');await h.click('charges');const d=h.w.document.querySelector('dialog');assert.ok(d);d.querySelector('[name=charge-name]').value='Parcel';d.querySelector('[name=charge-amount]').value='10';d.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();const request=h.calls.find(c=>c.url==='sales/updateOrder');assert.equal(request.body.charges[0].amount,10);assert.equal(request.body.charges[0].name,'Parcel');assert.equal(request.body.seen_at,h.sale.updated_date);h.close();
});

test('group tax components share the saved tax amount without adding it twice',async()=>{
 const h=setup();Object.assign(h.sale.items[0],{tax:5,tax_amount:3.01,tax_fields:[{tax_name:'CGST',tax_value:2.5},{tax_name:'SGST',tax_value:2.5}]});h.sale.tax=3.01;
 h.app.showDataTablePage();await flush();await h.click('table');const rows=h.w.document.querySelectorAll('.kv2-tax-detail');assert.equal(rows.length,2);assert.match(rows[0].textContent,/CGST \(2.5%\).*1.51/);assert.match(rows[1].textContent,/SGST \(2.5%\).*1.50/);h.close();
});

test('additional charges respect the existing disabled setting',async()=>{
 const h=setup();h.app.showDataTablePage();await flush();await h.click('table');await h.click('charges');assert.equal(h.w.document.querySelector('dialog'),null);assert.match(h.errors.at(-1),/Enable Custom charges/);h.close();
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


test('blocked draft exposes review latest order directly without resending accepted dishes', async () => {
 const h=setup();
 try {
  h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('add');
  h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
  setup.failure=true;await h.click('send');setup.failure=false;
  const line=h.app.state.draft.items[0];
  h.sale.items.push({item_id:line.product_id,line_id:line.line_id,item_quantity:line.quantity,item_price:line.price});
  const posts=h.calls.filter(c=>c.method==='post').length;
  await h.click('discard');
  const modal=h.w.document.querySelector('dialog');
  assert.ok(modal.querySelector('[data-action=reviewPendingOrder]'));
  assert.ok(h.app.state.draft.intent);
  modal.querySelector('[data-action=reviewPendingOrder]').click();await flush();
  assert.equal(h.w.document.querySelector('dialog'),null);
  assert.equal(h.app.state.draft.intent,undefined);
  assert.equal(h.app.state.draft.items.length,0);
  assert.equal(h.calls.filter(c=>c.method==='post').length,posts);
  await h.click('discard');assert.equal(h.app.state.draft,null);
  assert.equal(h.sale.items.length,2);
 } finally {setup.failure=false;h.close();}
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
  await h.click('discard');assert.equal(h.app.state.draft,null);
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

test('cancel item requires a reason and cancelling the last dish uses audited order cancellation',async()=>{
 const h=setup();try{h.app.showDataTablePage();await flush();h.app.state.selected=h.sale._id;await h.app.refresh();await h.click('cancelLine');
 const d=h.w.document.querySelector('dialog'),form=d.querySelector('form');assert.equal(d.querySelector('[name=qty]').value,'0');assert.equal(d.querySelector('[name=reason]').required,true);assert.equal(d.querySelector('[name=note]'),null);assert.equal(d.querySelector('[data-template="No onion"]'),null);assert.equal(d.querySelectorAll('[data-template]').length,5);
 form.dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();assert.equal(h.calls.filter(c=>c.method==='post').length,0);
 d.querySelector('[name=reason]').value='Customer changed their mind';form.dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();
 const sent=h.calls.find(c=>c.url==='sales/updateOrder');assert.equal(sent.body.status,'cancelled');assert.equal(sent.body.change_reason,'Customer changed their mind');assert.equal(sent.body.items[0].quantity,2);
 }finally{h.close();}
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
  const before=JSON.stringify(h.app.state.draft);
  const requests=[];
  h.w.PosnicPro.get=(opts,done)=>{requests.push(opts.url);done({suggestions:opts.url.startsWith('items/')?[{data:{item_id:'tea',item_name:'Tea',selling_price:65}}]:[]});};
  h.w.dispatchEvent(new h.w.Event('online'));await flush();
  assert.match(root.querySelector('.kv2-menu').textContent,/65/);
  assert.equal(JSON.stringify(h.app.state.draft),before);
  const tile=root.querySelector('.kv2-product');
  h.w.dispatchEvent(new h.w.Event('online'));await flush();
  assert.equal(root.querySelector('.kv2-product'),tile);
  assert.equal(requests.filter(x=>x.startsWith('items/')).length,2);
 } finally { h.close(); }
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
            active=change!=='disabled';
            if(change==='navigation')h.w.location.hash='#/dashboard';
            if(change==='hidden')h.w.document.querySelector('#kot_v2').style.display='none';
            h.app.settingsLoaded();
            h.app.settingsLoaded();
            await flush();
            assert.equal(h.calls.filter(c=>c.url==='captain/v1/tables').length,change==='same'?1:0);
            assert.ok(h.calls.every(c=>c.method==='get'));
        } finally { h.close(); }
    }
});

for (const uncertain of [false,true,'overlap']) test('capacity rejection '+(uncertain==='overlap'?'with occupancy details keeps an uncertain request':uncertain?'after a lost response keeps the original request':'retains ten guests and dishes for a new table'),async()=>{
 const h=setup();
 try{
  h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');
  h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
  const d=h.app.state.draft;
  Object.assign(d,{saleId:null,table:'6',tableId:'t6',guests:10,dineType:'Dine-in',customer:{name:'Guest',phone:'123'}});
  d.items[0].item_description='No onion';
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
  setup.failureResponse={message:'Choose a table with enough seats.',data:{state:'table_capacity_exceeded',capacity:5,...(uncertain==='overlap'?{table_number:'6',open_orders:1}:{})}};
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
  assert.equal(h.w.document.activeElement,modal.querySelector('[value=t7]'));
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
  assert.equal(sent.items[0].item_description,'No onion');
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
  const warning=modal.querySelector('[role=alert]');
  assert.equal(guests.getAttribute('aria-describedby'),warning.id);
  assert.match(warning.textContent,/Maximum seats · 5/);
  assert.match(modal.querySelector('.kv2-over-capacity small').textContent,/Maximum seats · 5/);
  guests.value='5';guests.dispatchEvent(new h.w.Event('input',{bubbles:true}));
  assert.equal(guests.checkValidity(),true);assert.equal(guests.hasAttribute('aria-invalid'),false);
  assert.equal(warning.textContent,'');
  modal.querySelector('[data-guests="10"]').click();
  assert.match(warning.textContent,/Maximum seats · 5/);
  modal.querySelector('[data-guests="5"]').click();
  assert.equal(warning.textContent,'');
  assert.equal(h.calls.some(c=>c.method==='post'),false);
 }finally{h.close();}
});

for (const typed of [true,false]) test('resolved capacity protects draft '+(typed?'for typed table':'after seats fall before Next'),async()=>{
 const h=setup();
 try {
  h.app.showDataTablePage();await flush();await h.click('table');await h.click('add');
  h.search()({item_id:'new',selling_price:10,item_name:'Naan'},1,()=>{});
  const d=h.app.state.draft;
  Object.assign(d,{saleId:null,table:'6',tableId:'t6',guests:10,dineType:'Dine-in',customer:{name:'Guest',phone:'123'}});
  d.items[0].item_description='No onion';

  setup.failure=true;
  setup.failureResponse={message:'Table 6 already has an open order. Add to it, or settle it first.'};
  await h.click('send');
  setup.failure=false;
  const snapshot=JSON.stringify(d);
  let limit=typed?5:10;
  const get=h.w.PosnicPro.get;
  h.w.PosnicPro.get=(opts,done,fail)=>get(opts,result=>{
   if(opts.url==='captain/v1/tables'){
    const table=result.data.tables.find(t=>t.id==='t7');
    table.tableorder_value='Patio 7';table.max_capacity=limit;
    result.data.tables.push({id:'t8',tableorder_value:'Garden 2',status:'available',max_capacity:12});
   }
   done(result);
  },fail);
  await h.click('changeDraftTable');
  const modal=h.w.document.querySelector('.kv2-seating-dialog');
  const submit=async()=>{modal.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true}));await flush();};
  if(typed){
   const custom=modal.querySelector('[name=custom]');
   custom.value='  patio 7  ';custom.dispatchEvent(new h.w.Event('input',{bubbles:true}));
  }else modal.querySelector('[value=t7]').click();
  limit=5;
  await submit();
  assert.equal(d.tableId,'t6');assert.equal(JSON.stringify(d),snapshot);
  assert.match(modal.querySelector('[role=alert]').textContent+' '+modal.querySelector('[name=guests]').validationMessage,/5/);
  modal.querySelector('[value=t8]').click();await submit();
  assert.equal(d.tableId,'t8');assert.equal(d.guests,10);
  assert.equal(d.customer.name,'Guest');assert.equal(d.items[0].item_description,'No onion');
  assert.equal(h.calls.filter(c=>c.method==='post').length,1);
 }finally{setup.failure=false;setup.failureResponse=null;h.close();}
});

async function modifierDraft(h) {
    h.sale.dine_type = 'Take away';
    h.sale.takeaway_number = 8;
    h.sale.token_id = '8';
    h.app.showDataTablePage();
    await flush();
    h.app.state.selected = h.sale._id;
    await h.app.refresh();
    await h.click('add');
    h.w.$.fn.modal = function (action) { return this.toggle(action === 'show'); };
    // Load the sales methods without installing the sale page's global handlers.
    const sales = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
    h.w.eval(sales.slice(0, sales.indexOf('\n};') + 3));
    h.w.PosnicPro.sales._loadModifierDefs = cb => cb([{
        id: 'milk', name: 'Milk', min: 1, max: 1,
        options: [{ name: 'Almond', price_delta: 3 }, { name: 'Oat', price_delta: 2 }],
    }]);
    return { item_id: 'coffee', item_name: 'Cafe creme', selling_price: 10, modifier_group_ids: ['milk'] };
}

test('takeaway edits require an option and send the selected surcharge and kitchen note once', async () => {
    const h = setup();
    try {
        const product = await modifierDraft(h);
        h.search()(product, 2, () => {});
        const $ = h.w.$;
        $('#mod_pick_confirm').click();
        assert.equal(h.app.state.draft.items.length, 0);
        $('.mod-pick').prop('checked', true);
        $('#mod_pick_confirm').click();
        assert.equal(h.app.state.draft.items.length, 0);
        $('.mod-pick').last().prop('checked', false);
        $('#mod_pick_confirm').click().click();
        assert.equal(h.app.state.draft.items.length, 1);
        assert.match($('.kv2-draft-name').text(), /26/);
        await h.click('send');
        const item = h.calls.find(c => c.url === 'sales/updateOrder').body.items.at(-1);
        assert.equal(item.price, 13);
        assert.equal(item.item_description, 'Almond');
        assert.equal(item.modifiers[0].name, 'Almond');
        assert.equal(item.modifiers[0].price_delta, 3);
    } finally { h.close(); }
});

test('new takeaway variable price keeps the entered base separate from the modifier', async () => {
    const h = setup();
    try {
        const product = await modifierDraft(h);
        const d = h.app.state.draft;
        delete d.saleId;
        d.dineType = 'Take away';
        d.table = '';
        h.search()({ ...product, open_price: true }, 1, () => {});
        const form = h.w.document.querySelector('dialog form');
        form.querySelector('[name=price]').value = '15';
        form.dispatchEvent(new h.w.Event('submit', { cancelable: true }));
        await flush();
        h.w.$('.mod-pick').last().prop('checked', true);
        h.w.$('#mod_pick_confirm').click();
        assert.match(h.w.$('.kv2-draft-name').text(), /17/);
        await h.click('send');
        const item = h.calls.find(c => c.url === 'sales/qrOrder').body.items[0];
        assert.equal(item.item_price, 15);
        assert.equal(item.modifiers[0].name, 'Oat');
        assert.equal(item.item_description, 'Oat');
    } finally { h.close(); }
});

test('missing options and late picks cannot silently add an unconfigured dish', async () => {
    const h = setup();
    try {
        const product = await modifierDraft(h);
        h.search()({ ...product, modifier_group_ids: ['milk', 'missing'] }, 1, () => {});
        assert.equal(h.app.state.draft.items.length, 0);
        assert.equal(h.w.$('#sale_modifier_modal').length, 0);
        h.search()(product, 1, () => {});
        h.app.state.draft.key = 'another-order';
        h.w.$('.mod-pick').first().prop('checked', true);
        h.w.$('#mod_pick_confirm').click();
        assert.equal(h.app.state.draft.items.length, 0);
    } finally { h.close(); }
});

test('catalogue keeps kitchen instructions and distinct choices for the same dish', async () => {
    const h = setup();
    try {
        const product = await modifierDraft(h);
        h.app.state.catalogueLoaded = true;
        h.app.state.catalogue = [product];
        await h.app.refresh();
        await h.click('pick');
        const dialog = h.w.document.querySelector('.kv2-product-dialog');
        dialog.querySelector('[name=note]').value = 'Less sugar';
        dialog.querySelector('form').dispatchEvent(new h.w.Event('submit', { cancelable: true }));
        await flush();
        const $ = h.w.$;
        $('.mod-pick').first().prop('checked', true);
        $('#mod_pick_confirm').click();
        h.search()(product, 1, () => {});
        $('.mod-pick').last().prop('checked', true);
        $('#mod_pick_confirm').click();
        const [first, second] = h.app.state.draft.items;
        assert.notEqual(first.line_id, second.line_id);
        assert.equal(first.item_description, 'Less sugar, Almond');
        assert.equal(first.price, 13);
        assert.equal(second.item_description, 'Oat');
        assert.equal(second.price, 12);
        assert.equal(h.calls.some(c => c.method === 'post'), false);
    } finally { h.close(); }
});

for (const action of ['again', 'editLine']) {
    test(action + ' repeats the entered price without charging an open-price extra twice', async () => {
        const h = setup();
        try {
            const item = h.sale.items[0];
            item.item_price = 18;
            item.modifiers = [{ group: 'Milk', name: 'Almond', price_delta: 3 }];
            item.pricing = { version: 1, selling_price: 18, source: 'variable', modifier_delta: 3 };
            const kot = fs.readFileSync('frontend/static/script/js/modules/js/kot.js', 'utf8');
            const bind = h.w.PosnicPro.kot.bindProductSearch;
            h.w.eval(kot.slice(0, kot.indexOf('    showDataTablePage:')) + '};');
            h.w.PosnicPro.kot.bindProductSearch = bind;
            h.app.showDataTablePage();
            await flush();
            h.app.state.selected = h.sale._id;
            await h.app.refresh();
            await h.click(action);
            const form = h.w.document.querySelector('dialog form');
            form.querySelector('[name=qty]').value = action === 'again' ? '1' : '3';
            form.dispatchEvent(new h.w.Event('submit', { cancelable: true }));
            await flush();
            assert.match(h.w.$('.kv2-draft-name').text(), /18/);
            await h.click('send');
            const lines = h.calls.find(c => c.url === 'sales/updateOrder').body.items;
            assert.equal(lines[0].price, 18);
            assert.equal(lines[1].price, 15);
            assert.equal(lines[1].modifiers[0].name, 'Almond');
            assert.equal(lines[1].draftExtras, undefined);
        } finally { h.close(); }
    });
}
