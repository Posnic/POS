const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const {create}=require('../frontend/static/script/js/modules/js/order-journal');
const source=fs.readFileSync('frontend/static/script/js/modules/js/order-recovery.js','utf8');
function app(header=false,url='https://shop.test'){
 const dom=new JSDOM('<div id="sales_new"><h4 class="page-title">Sale</h4></div>',{url,runScripts:'outside-only'});
 const w=dom.window;if(header)w.document.querySelector('#sales_new').insertAdjacentHTML('beforeend','<div id="sale-header-actions"><button id="billing_outlets_open">Billing outlets</button></div>');w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const scope={server:'shop',branch:'branch',user:'staff'};
 const journal=create(w.localStorage,()=>scope);
 const entry=journal.save({idempotencyKey:'request-1',table_number:'T1',sales_total:200,items:[{item_name:'<img src=x onerror=alert(1)>',item_quantity:2,item_note:'no salt'}]});
 const calls=[],alerts=[];
 w.PosnicPro={sales:{submissionJournal:()=>journal,guardDiscountApproval:(params,proceed)=>proceed()},alert:(...args)=>alerts.push(args),post:(...args)=>calls.push(args)};
 w.$=fn=>fn();w.eval(source);
 return {dom,w,scope,journal,entry,calls,alerts,recovery:w.PosnicPro.orderRecovery};
}
test('review renders stored values as text and retries the exact payload only once',()=>{
 const a=app();a.recovery.show();
 assert.equal(a.w.document.querySelectorAll('img').length,0);
 assert.match(a.w.document.querySelector('dialog').textContent,/no salt/);
 a.recovery.retry(a.entry);a.recovery.retry(a.entry);
 assert.equal(a.calls.length,1);assert.deepEqual(JSON.parse(a.calls[0][0].data),a.entry.payload);
 a.calls[0][1]({type:'success',data:{_id:'sale-1'}});
 assert.equal(a.journal.pending().length,0);assert.equal(a.w.document.querySelector('#desktop-pending-orders').hidden,true);
 a.dom.window.close();
});
test('failed retry leaves the original record available for another attempt',()=>{
 const a=app();a.recovery.retry(a.entry);a.calls[0][2]();
 assert.equal(a.journal.pending().length,1);a.recovery.retry(a.entry);assert.equal(a.calls.length,2);a.dom.window.close();
});

test('confirmed no-write rejection releases pending retry and preserves its rejected payload',()=>{
 const a=app();let resets=0;a.w.PosnicPro.sales.resetOrderRequest=()=>{resets++;};
 a.recovery.show();a.recovery.retry(a.entry);
 a.calls[0][2]({responseJSON:{type:'error',data:{submission_outcome:'not_saved',request_id:a.entry.id}}});
 assert.equal(a.journal.pending().length,0);assert.equal(resets,1);
 assert.match(a.w.document.querySelector('dialog').textContent,/No pending submissions/);
 a.dom.window.close();
});
test('account change while manager approval is open prevents submission',()=>{
 const a=app();let approval;
 a.w.PosnicPro.sales.guardDiscountApproval=(params,proceed)=>{approval=proceed;};
 a.recovery.retry(a.entry);a.scope.user='other';approval();
 assert.equal(a.calls.length,0);a.scope.user='staff';assert.equal(a.journal.pending().length,1);a.dom.window.close();
});
test('normal sale submission in flight cannot be resent from recovery',()=>{
 const a=app();a.w.PosnicPro.sales.submissionInProgress=true;a.recovery.retry(a.entry);assert.equal(a.calls.length,0);a.dom.window.close();
});

test('recovery uses localized labels and readable inherited headings in RTL',()=>{
 const a=app();a.w.document.documentElement.dir='rtl';
 a.w.PosnicPro.i18n={t:(key,fallback)=>key==='lang_pending_submissions'?'طلبات معلقة':fallback};
 a.recovery.show();const dialog=a.w.document.querySelector('dialog');
 assert.equal(dialog.dir,'rtl');assert.equal(dialog.querySelector('h4').textContent,'طلبات معلقة');
 assert.equal(dialog.querySelector('h4').style.color,'inherit');
 assert.equal(dialog.querySelector('button').style.minHeight,'44px');a.dom.window.close();
});

test('pending recovery sits before Billing outlets outside the sale heading',()=>{
 const a=app(true);const parent=a.w.document.getElementById('sale-header-actions');
 assert.deepEqual([...parent.children].map(x=>x.id),['desktop-pending-orders','billing_outlets_open']);
 assert.equal(a.w.document.querySelector('.page-title button'),null);
 a.dom.window.close();
});

test('explicit pending review opens once, with no automatic retry or payment',()=>{
 const a=app(true,'https://shop.test/dashboard.html?other=ok&reviewPending=1#/sales/new');
 assert.equal(a.w.location.search,'?other=ok');
 assert.equal(a.w.location.hash,'#/sales/new');
 assert.equal(a.w.document.activeElement.id,'desktop-recovery-title');
 assert.equal(a.calls.length,0);
 assert.equal(a.journal.pending().length,1);
 a.dom.window.close();
 const normal=app(true,'https://shop.test/dashboard.html#/sales/new');
 assert.equal(normal.w.document.querySelector('dialog'),null);
 assert.equal(normal.calls.length,0);
 normal.dom.window.close();
});

test('other tabs changing unrelated preferences do not interrupt a pending review',()=>{
 const a=app(true,'https://shop.test/dashboard.html?reviewPending=1#/sales/new');
 const {document}=a.w;
 const header=document.activeElement;
 const retry=document.querySelector('dialog section button');
 for(const target of [header,retry]){
  target.focus();
  a.w.dispatchEvent(new a.w.StorageEvent('storage',{key:'theme',newValue:'dark'}));
  assert.equal(document.activeElement,target);
  assert.equal(a.calls.length,0);
 }
 a.dom.window.close();
});

test('a change of branch removes the previous order without focusing another retry',()=>{
 const a=app(true,'https://shop.test/dashboard.html?reviewPending=1#/sales/new');
 const {document}=a.w;
 document.querySelector('dialog section button').focus();
 a.scope.branch='other';
 a.journal.save({idempotencyKey:'two',items:[{item_name:'Tea',item_quantity:1}],sales_total:4});
 a.w.dispatchEvent(new a.w.StorageEvent('storage',{key:'branch_id_set',newValue:'other'}));
 assert.doesNotMatch(document.querySelector('dialog').textContent,/no salt/);
 assert.match(document.querySelector('dialog').textContent,/Tea/);
 assert.equal(document.activeElement.id,'desktop-recovery-title');
 assert.equal(a.calls.length,0);
 a.dom.window.close();
});

test('confirmation in another tab retires the focused retry without submitting again',()=>{
 const a=app(true,'https://shop.test/dashboard.html?reviewPending=1#/sales/new');
 const {document}=a.w;
 document.querySelector('dialog section button').focus();
 a.journal.confirm(a.entry,{type:'success',data:{_id:'sale-1'}});
 a.w.dispatchEvent(new a.w.StorageEvent('storage'));
 assert.equal(document.querySelector('dialog section button'),null);
 assert.equal(document.activeElement.id,'desktop-recovery-title');
 assert.equal(document.querySelector('#desktop-pending-orders').hidden,true);
 assert.equal(a.calls.length,0);
 a.dom.window.close();
});

test('pending review keeps the original monetary context outside the retry payload',()=>{
 const a=app();
 const {document}=a.w;
 const payload={idempotencyKey:'money',sales_total:'1245.125',items:[]};
 const original=a.journal.save(payload,{currency:'KWD',digits:3,extra:'do not store'});
 const retry=a.journal.save(payload,{currency:'EUR',digits:2});
 assert.deepEqual(retry.money,{currency:'KWD',digits:3});
 assert.deepEqual(original.payload,payload);
 a.w.PosnicPro.local={get:key=>({language_code:'ar',currencySign:'€',timezone:'Asia/Kuwait'})[key]};
 a.recovery.show();
 const sections=document.querySelectorAll('dialog section');
 assert.doesNotMatch(sections[0].textContent,/€|KWD/);
 assert.equal(sections[0].querySelector('[data-t=lang_total] + bdi').textContent,'200');
 assert.match(sections[0].textContent,/Currency: Unavailable/);
 assert.doesNotMatch(sections[1].textContent,/Unavailable/);
 assert.equal(sections[1].querySelector('bdi').textContent,new Intl.NumberFormat('ar',
  {style:'currency',currency:'KWD',minimumFractionDigits:3,maximumFractionDigits:3}).format(1245.125));
 const when=sections[1].querySelector('time');
 assert.equal(when.dateTime,new Date(original.createdAt).toISOString());
 assert.equal(when.textContent,new Intl.DateTimeFormat('ar',{dateStyle:'medium',timeStyle:'long',timeZone:'Asia/Kuwait'}).format(original.createdAt));
 sections[1].querySelector('button').click();
 assert.deepEqual(JSON.parse(a.calls[0][0].data),payload);
 a.dom.window.close();
});

test('zero decimals, bad locale settings and legacy amounts never prevent review',()=>{
 const a=app();
 a.w.PosnicPro.local={get:()=> 'invalid / zone'};
 a.journal.save({idempotencyKey:'yen',sales_total:500},{currency:'JPY',digits:0});
 a.journal.save({idempotencyKey:'old',sales_total:'1.2345'},{currency:'EUR',digits:2});
 a.recovery.show();
 const sections=a.w.document.querySelectorAll('dialog section');
 assert.equal(sections.length,3);
 const when=sections[1].querySelector('time');
 assert.equal(when.textContent,new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'long',timeZone:'UTC'}).format(new Date(when.dateTime)));
 assert.equal(sections[1].querySelector('bdi').textContent,new Intl.NumberFormat(undefined,{style:'currency',currency:'JPY'}).format(500));
 assert.match(sections[2].textContent,/1\.2345/);
 assert.equal(a.calls.length,0);
 a.dom.window.close();
});

test('a held order stays on the unpaid endpoint through reload, retry and duplicate clicks',()=>{
 const a=app();
 try {
  const payload={idempotencyKey:'park-1',sales_total:120,items:[{item_name:'Coffee',item_quantity:2}]};
  const entry=a.journal.saveHold(payload);
  assert.equal(entry.version,2);
  assert.throws(()=>a.journal.save(payload));
  assert.throws(()=>a.journal.saveHold(a.entry.payload));
  const reloaded=create(a.w.localStorage,()=>a.scope).pending().find(e=>e.id==='park-1');
  a.recovery.show();
  assert.match(a.w.document.querySelector('dialog').textContent,/hold sale/i);
  a.recovery.retry({...reloaded,operation:undefined});
  assert.equal(a.calls.length,0);
  a.recovery.retry(reloaded);
  a.recovery.retry(reloaded);
  assert.equal(a.calls.length,1);
  assert.equal(a.calls[0][0].url,'sales/hold');
  assert.deepEqual(JSON.parse(a.calls[0][0].data),payload);
  a.calls[0][1]({type:'success',data:{_id:'hold-1'}});
  assert.deepEqual(a.journal.pending().map(e=>e.id),['request-1']);
 }finally{a.dom.window.close();}
});

test('hide and restore survive reload, never post, and preserve the original sale',()=>{
 const a=app(), doc=a.w.document;
 a.recovery.show();
 const header=doc.querySelector('#desktop-pending-orders');
 doc.querySelector('[data-t="lang_hide"]').click();
 assert.equal(a.journal.pending().length,0);
 assert.equal(header.hidden,false);
 assert.match(header.textContent,/Pending submissions .0.*Hidden .1/);
 assert.equal(doc.querySelector('[data-t="lang_retry"]'),null);
 assert.equal(doc.activeElement.id,'desktop-recovery-title');
 const reloaded=create(a.w.localStorage,()=>a.scope);
 assert.deepEqual(reloaded.pending(true)[0].payload,a.entry.payload);
 a.recovery.retry(a.entry);
 assert.equal(a.calls.length,0);
 a.recovery.show();
 doc.querySelector('summary').click();
 doc.querySelector('[data-t="lang_restore_title"]').click();
 assert.deepEqual(reloaded.pending(),[a.entry]);
 assert.equal(a.calls.length,0);
 assert.equal(header.textContent,'Pending submissions (1)');
 a.dom.window.close();
});

test('hiding one entry never affects another branch, a busy retry or a different order',()=>{
 const a=app(),doc=a.w.document;
 a.journal.saveHold({idempotencyKey:'hold',items:[]});
 a.recovery.show();
 a.scope.branch='other';
 doc.querySelector('[data-t="lang_hide"]').click();
 a.scope.branch='branch';
 assert.equal(a.journal.pending().length,2);
 a.recovery.retry(a.entry);
 assert.equal(doc.querySelector('[data-t="lang_hide"]').disabled,true);
 a.calls[0][2]({responseJSON:{type:'error',data:{submission_outcome:'not_saved',request_id:'other'}}});
 assert.equal(a.journal.pending().length,2);
 doc.querySelector('[data-t="lang_hide"]').click();
 assert.equal(a.journal.pending()[0].operation,'hold');
 assert.equal(doc.querySelector('#desktop-pending-orders').textContent,'Pending submissions (1)');
 a.dom.window.close();
});

test('missing item releases only the identified request and keeps the reason visible',()=>{
 const a=app();
 a.w.PosnicPro.sales._orderRequestId='another-cart';
 a.w.PosnicPro.sales.resetOrderRequest=()=>assert.fail('unrelated cart reset');
 a.recovery.show();
 a.recovery.retry(a.entry);
 a.calls[0][2]({responseJSON:{type:'error',message:'Item removed',data:{submission_outcome:'not_saved',request_id:a.entry.id}}});
 assert.equal(a.journal.pending(true).length,0);
 assert.equal(a.w.document.querySelector('dialog [role="alert"]').textContent,'Not saved · Item removed');
 assert.equal(a.w.document.querySelector('#desktop-pending-orders').hidden,true);
 assert.equal(a.alerts.length,0);
 a.dom.window.close();
});

test('a long submission keeps its actions visible and all lines available',()=>{
 const a=app();
 a.journal.save({idempotencyKey:'long',items:Array.from({length:16},(_,i)=>({item_name:'Line '+i}))});
 a.recovery.show();
 const lines=a.w.document.querySelector('section details');
 assert.equal(lines.open,false);
 assert.equal(lines.querySelector('summary').textContent,'Items (16)');
 assert.equal(lines.parentNode.querySelectorAll('button').length,2);
 lines.querySelector('summary').click();
 assert.equal(lines.querySelectorAll('li').length,16);
 a.dom.window.close();
});
test('pending checkout only dispatches a fresh paid counter sale for the same register', async t=>{
 const a=app(true);
 t.after(()=>a.dom.window.close());
 const sales=fs.readFileSync('frontend/static/script/js/modules/js/sales.js','utf8');
 a.w.eval(sales.slice(sales.indexOf('PosnicPro.sales.openPaidDrawer ='),sales.indexOf('PosnicPro.sales._num =')));
 const attempts=[];
 a.w.electronAPI={cashDrawer:{afterSale:async id=>{attempts.push(id);return {success:true};}}};
 let register='shift';
 a.w.PosnicPro.sales.saleRegisterId=()=>register;
 const submit=(key,options={})=>{
  const payload={idempotencyKey:key,register_id:'shift',sale_process:options.process};
  const entry=options.hold?a.journal.saveHold(payload):a.journal.save(payload);
  register='shift';
  a.recovery.retry(entry);
  if(options.switch)register='other';
  const id=key.padStart(24,'0');
  a.calls.at(-1)[1]({type:'success',data:{sales_id:id,drawerSale:options.noMarker?undefined:id,duplicate:options.duplicate}});
  assert.ok(!a.journal.pending().some(item=>item.id===key));
 };
 submit('1',{duplicate:true});
 submit('2',{hold:true});
 submit('3',{switch:true});
 submit('4',{process:'KOT'});
 submit('5',{noMarker:true});
 assert.deepEqual(attempts,[]);
 submit('6');
 submit('7',{process:'Add'});
 assert.deepEqual(attempts,['6'.padStart(24,'0'),'7'.padStart(24,'0')]);
});
for (const field of ['server','branch','user']) {
 test('late paid recovery after changing '+field+' stays with the original till', t=>{
  const a=app(true);
  t.after(()=>a.dom.window.close());
  const attempts=[];
  a.w.PosnicPro.sales.saleRegisterId=()=> 'shift';
  a.w.PosnicPro.sales.openPaidDrawer=data=>attempts.push(data);
  const entry=a.journal.save({idempotencyKey:'late-paid',register_id:'shift',sale_process:'Add'});
  const original=a.scope[field];
  const id='a'.repeat(24);
  a.recovery.retry(entry);
  assert.equal(a.calls.length,1);
  a.scope[field]='other';
  a.calls[0][1]({type:'success',data:{sales_id:id,drawerSale:id}});
  assert.deepEqual(attempts,[]);
  assert.equal(a.journal.pending().length,0);
  a.scope[field]=original;
  const pending=a.journal.pending().find(item=>item.id===entry.id);
  assert.ok(pending);
  a.recovery.retry(pending);
  assert.equal(a.calls.length,2);
  assert.equal(a.calls[1][0].data,a.calls[0][0].data);
  a.calls[1][1]({type:'success',data:{sales_id:id,duplicate:true}});
  assert.ok(!a.journal.pending().some(item=>item.id===entry.id));
  assert.deepEqual(attempts,[]);
 });
}

test('a single submission keeps Close on the same row after Retry and Hide',t=>{
 const a=app();
 t.after(()=>a.dom.window.close());
 a.recovery.show();
 const dialog=a.w.document.querySelector('dialog');
 const buttons=Array.from(dialog.querySelectorAll('button'));
 assert.deepEqual(buttons.map(b=>b.textContent),['Retry','Hide','Close']);
 assert.ok(buttons.every(b=>b.parentNode===buttons[0].parentNode));
 buttons[2].click();
 assert.equal(dialog.open,false);
 assert.equal(a.calls.length,0);
 assert.equal(a.journal.pending().length,1);
});

test('review uses the submitted cash portion for split change and keeps the journal intact',t=>{
 const a=app();
 t.after(()=>a.dom.window.close());
 const payload={idempotencyKey:'split',sales_total:14.115,multi_payment:{Cash:4.115,UPI:12},cash_received:10};
 a.journal.save(payload,{currency:'KWD',digits:3});
 const before=a.journal.pending();
 a.w.PosnicPro.local={get:key=>key==='language_code'?'ar':undefined};
 a.recovery.show();
 const cash=a.w.document.querySelector('.recovery-cash');
 const format=new Intl.NumberFormat('ar',{style:'currency',currency:'KWD'});
 assert.deepEqual([...cash.querySelectorAll('bdi')].map(n=>n.textContent),[4.115,12,10,5.885].map(n=>format.format(n)));
 assert.deepEqual(a.journal.pending(),before);
 assert.equal(a.calls.length,0);
});

test('review omits ambiguous, unpaid and unrepresentable cash figures',t=>{
 const a=app();
 t.after(()=>a.dom.window.close());
 const money={currency:'USD',digits:2};
 const bill={sales_total:3,multi_payment:{Cash:3},cash_received:5};
 a.journal.saveHold({...bill,idempotencyKey:'held'},money);
 a.journal.save({...bill,idempotencyKey:'legacy'});
 [{cash_received:2},{cash_received:3.333},{cash_received:null},{cash_received:'5x'},
  {multi_payment:{Cash:2,' cash':1}},{multi_payment:{Card:3}},{multi_payment:{Cash:2,Other:1}},
  {multi_payment:{Cash:2,UPI:1,Upi:1}},{multi_payment:{Cash:2,Card:-1}},{unpaid:true},
  {partial_check:'true'},{wallet_check:true},{table_number:'2'},{sale_process:'Edit'}]
 .forEach((change,i)=>a.journal.save({...bill,...change,idempotencyKey:'case-'+i},money));
 a.recovery.show();
 assert.equal(a.w.document.querySelectorAll('.recovery-cash').length,0);
 assert.equal(a.calls.length,0);
});

test('review lists submitted tenders without inventing cash handed over',t=>{
 const a=app();
 t.after(()=>a.dom.window.close());
 const money={currency:'USD',digits:2};
 for(const multi_payment of [{Cash:2,Card:3,Upi:5},{Card:6,UPI:4},{Card:10},{Cash:10}]){
  a.journal.save({idempotencyKey:JSON.stringify(multi_payment),sales_total:10,multi_payment},money);
 }
 a.recovery.show();
 const rows=[...a.w.document.querySelectorAll('.recovery-cash')];
 assert.deepEqual(rows.map(row=>[...row.querySelectorAll('[data-t]')].map(n=>n.dataset.t)),
  [['lang_cash','lang_card','lang_upi'],['lang_card','lang_upi'],['lang_card']]);
 assert.equal(a.calls.length,0);
});

test('only an explicit till handoff offers the next sale after confirmation',t=>{
 for(const handoff of [false,true]){
  const a=app(true,'https://shop.test/dashboard.html'+(handoff?'?reviewPending=1':'')+'#/sales/new');
  t.after(()=>a.dom.window.close());
  if(!handoff)a.recovery.show();
  a.recovery.retry(a.entry);
  a.calls[0][1]({type:'success',data:{_id:'private-id',sale_number:'T-10'}});
  const doc=a.w.document,link=doc.querySelector('#recovery-new-sale');
  assert.equal(!!link,handoff);
  if(!handoff)continue;
  assert.equal(doc.activeElement,link);
  assert.equal(link.href,'https://shop.test/keyboard-sale.html');
  assert.equal(doc.querySelector('#recovered-sale-number').textContent,'T-10');
  assert.ok(!doc.querySelector('dialog').textContent.includes('private-id'));
  assert.equal(link.dispatchEvent(new a.w.KeyboardEvent('keydown',{key:'Enter',repeat:true,cancelable:true})),false);
  assert.equal(a.calls.length,1);
 }
});

test('another pending order or a rejected retry never shows a saved confirmation',t=>{
 for(const state of ['multiple','hidden','failed','closed']){
  const a=app(true,'https://shop.test/dashboard.html?reviewPending=1#/sales/new');
  t.after(()=>a.dom.window.close());
  if(state==='multiple'||state==='hidden'){
   const other=a.journal.save({idempotencyKey:'two',items:[]});
   if(state==='hidden')a.journal.setHidden(other,true);
  }
  a.recovery.retry(a.entry);
  if(state==='closed')a.w.document.querySelector('dialog').close();
  if(state==='failed')a.calls[0][2]();
  else a.calls[0][1]({type:'success',data:{_id:'one'}});
  assert.equal(a.w.document.querySelector('#recovery-new-sale'),null);
 }
});

test('only a server-confirmed replay tells the cashier the original sale was found',t=>{
 for(const duplicate of [true,false,'true',1,undefined]){
  const a=app(true,'https://shop.test/dashboard.html?reviewPending=1#/sales/new');
  t.after(()=>a.dom.window.close());
  a.recovery.retry(a.entry);
  a.calls[0][1]({type:'success',data:{_id:'saved-id',duplicate,sale_number:'T-10'}});
  const doc=a.w.document,link=doc.querySelector('#recovery-new-sale');
  const found=doc.querySelector('#recovered-original-sale');
  assert.equal(!!found,duplicate===true);
  assert.equal(link.getAttribute('aria-describedby').split(' ').includes('recovered-original-sale'),duplicate===true);
  assert.equal(doc.activeElement,link);
  if(found)assert.match(found.textContent,/do not take payment again/i);
 }
});
