'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

test('dashboard loads payment dependencies before KOT without visiting reports', () => {
  const map = require('../frontend/pages_css_js_map.json');
  const scripts = map.dashboard.js;
  const money = scripts.indexOf('static/script/js/core/captain-money.js');
  const payments = scripts.indexOf('static/script/js/core/captain-payments.js');
  const kot = scripts.indexOf('static/script/js/modules/js/kot_v2.js');
  assert.ok(money >= 0 && payments > money && kot > payments);
  assert.ok(!map.lazy_reports.includes('static/script/js/core/captain-payments.js'), 'Reports must not recreate the payment module');
});

for (const status of [409, 422, 500, 0]) {
  test(`payment load reports HTTP ${status} separately from a lost connection`, async () => {
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://shop.invalid', runScripts: 'outside-only' });
    const w = dom.window;
    w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    const message = status === 409 ? 'Refresh the table payment details.' : 'Please retry.';
    w.PosnicPro = { local: { get: () => 'branch' }, post: (_options, _success, failure) => failure({ status, responseJSON: { error: { message } } }) };
    for (const name of ['captain-money.js', 'captain-payments.js']) w.eval(fs.readFileSync(path.join(__dirname, '../frontend/static/script/js/core', name), 'utf8'));
    await w.CaptainPayments.open('6');
    const text = w.document.querySelector('#captain-payments').textContent;
    if (status) {
      assert.ok(text.includes(message));
      assert.doesNotMatch(text, /Connect to the shop server/);
    } else assert.match(text, /Connect to the shop server/);
    dom.window.close();
  });
}

for (const closeReceipt of [false, true]) test('desktop guest payment preserves review and confirmed change; close receipt=' + closeReceipt, async () => {
  const dom = new JSDOM('<!doctype html><body></body>', { url:'https://shop.invalid', runScripts:'outside-only' });
  const w = dom.window;
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open',''); };
  w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  const requests = [];
  const plan = {id:'plan',table:'1',currency:'₹',totalMinor:10000,paidMinor:0,dueMinor:10000,enabled:true,version:0,methods:['Cash'],guests:[{name:'Guest 1',totalMinor:10000,paid:false}]};
  w.PosnicPro = {local:{get:()=> 'branch'}, post:(options, success)=> {
    const body=JSON.parse(options.data);
    requests.push({url:options.url,body});
    if(options.url.endsWith('/table')) success(plan);
    else if(options.url.endsWith('/record')) success({...plan,dueMinor:0,paidMinor:10000,confirmed:body.request_id,payments:[{id:body.request_id,method:'Cash',amountMinor:10000,receivedMinor:12000,changeMinor:2000,at:'2026-09-30T12:00:00Z',staff:'Captain'}]});
    else success({released:true});
  }};
  for(const name of ['captain-money.js','captain-payments.js']) w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',name),'utf8'));
  let successMessage;
  if (closeReceipt) w.addEventListener('captain:payment-recorded', event => { successMessage = event.detail.message; event.preventDefault(); });
  await w.CaptainPayments.open('1');
  const input=w.document.querySelector('#cp-received');input.value='120';input.dispatchEvent(new w.Event('input',{bubbles:true}));
  w.document.querySelector('[data-action=record]').click();
  assert.equal(requests.filter(r=>r.url.endsWith('/record')).length,0);
  assert.match(w.document.querySelector('.cp-review').textContent,/20\.00/);
  w.dispatchEvent(new w.Event('captain:back',{cancelable:true}));
  assert.equal(w.document.querySelector('#cp-received').value,'120');
  w.document.querySelector('[data-action=record]').click();
  w.document.querySelector('[data-action=record]').click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.filter(r=>r.url.endsWith('/record')).length,1);
  assert.match(w.document.querySelector('.cp-receipt').textContent,/Payment recorded/);
  assert.match(w.document.querySelector('.cp-receipt').textContent,/20\.00/);
  assert.equal(w.document.querySelector('[data-action=record]'),null);
  assert.equal(w.document.querySelector('#captain-payments').hasAttribute('open'), !closeReceipt);
  if (closeReceipt) assert.match(successMessage, /Change to return.*20\.00/);
  dom.window.close();
});

for (const earlier of [6000, 5999]) test('final bill breakdown requires reconciled payments, earlier=' + earlier, async t => {
  const dom = new JSDOM('<body></body>', { url:'https://shop.invalid', runScripts:'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open',''); };
  w.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  const plan = {id:'plan',table:'1',currency:'₹',totalMinor:7101,paidMinor:6000,dueMinor:1101,
    enabled:true,version:1,methods:['Cash'],guests:[
      {name:'First',totalMinor:6000,paid:true},{name:'Second',totalMinor:1101,paid:false}
    ],payments:[{id:'first',method:'Card',amountMinor:earlier}]};
  w.PosnicPro = {local:{get:()=> 'branch'}, post:(options, success)=> {
    if (!options.url.endsWith('/record')) return success(plan);
    const body=JSON.parse(options.data);
    success({...plan,dueMinor:0,paidMinor:7101,confirmed:body.request_id,
      payments:[...plan.payments,{...body,id:body.request_id,changeMinor:0}]});
  }};
  for (const name of ['captain-money.js','captain-payments.js'])
    w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',name),'utf8'));
  let result;
  w.addEventListener('captain:payment-recorded',e=>{result=e.detail;e.preventDefault();});
  await w.CaptainPayments.open('1');
  for (let i=0;i<2;i++) w.document.querySelector('[data-action=record]').click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(result.amountText,/11\.01/);
  if (earlier===6000) {
    assert.match(result.billText,/71\.01/);
    assert.match(result.priorText,/60\.00/);
  } else {
    assert.equal(result.billText,undefined);
    assert.equal(result.priorText,undefined);
  }
});

for (const field of ['username','branch_id_set','server']) test('direct table recovery checks '+field+' before display and retry',async t=>{
 const dom=new JSDOM('<body></body>',{url:'https://shop.invalid',runScripts:'outside-only'});
 t.after(()=>dom.window.close());
 const w=dom.window,doc=w.document;
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const key='posnic.payment:https://shop.invalid:east:815';
 const pending={base:'https://shop.invalid',operator:'cashier',body:{
  branchId:'east',request_id:'attempt',planId:'plan',amountMinor:1101,receivedMinor:2000,method:'Cash'
 }};
 const plan={table:'815',id:'plan',currency:'₹',dueMinor:1101,guests:[{name:'Private guest',totalMinor:1101}]};
 const journal=JSON.stringify({pending,plan});
 w.localStorage.setItem(key,journal);
 const identity={username:'cashier',branch_id_set:'east'},original=identity[field],posts=[];
 w.PosnicPro={local:{get:k=>identity[k]},post:(o,ok,bad)=>{posts.push(o);bad({status:0});}};
 for(const name of ['captain-money.js','captain-payments.js']) w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',name),'utf8'));
 const retry=()=>doc.querySelector('footer [data-action=record]');
 const blocked=(count=0)=>{
  assert.equal(posts.length,count);
  assert.equal(w.localStorage.getItem(key),journal);
  assert.equal(retry(),null);
  assert.doesNotMatch(doc.querySelector('dialog').textContent,/Private guest|11[.]01|20[.]00|815/);
  assert.match(doc.querySelector('.cp-pending').textContent,/original cashier/i);
  assert.equal(doc.activeElement,doc.querySelector('.cp-pending h3'));
  doc.querySelector('footer [data-action=close]').click();
 };
 if(field==='server'){
  w.PosnicPro.post=(o,ok,bad)=>{posts.push(o);bad({status:423});};
  await w.CaptainPayments.open('815','east');
  retry().click();
  await new Promise(resolve=>setImmediate(resolve));
  blocked(1);
  return;
 }
 identity[field]='other';
 await w.CaptainPayments.open('815','east');
 blocked();
 identity[field]=original;
 await w.CaptainPayments.open('815','east');
 assert.match(doc.querySelector('.cp-pending').textContent,/Private guest/);
 identity[field]='other';
 retry().click();
 blocked();
 identity[field]=original;
 await w.CaptainPayments.open('815','east');
 retry().click();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(posts.length,1);
 assert.deepEqual(JSON.parse(posts[0].data),pending.body);
});

for (const field of ['username','branch_id_set']) test('change to '+field+' during confirmation leaves no payment or journal',async t=>{
 const dom=new JSDOM('<body></body>',{url:'https://shop.invalid',runScripts:'outside-only'});
 t.after(()=>dom.window.close());
 const w=dom.window,doc=w.document;
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const identity={username:'cashier',branch_id_set:'east'},posts=[];
 const plan={id:'plan',table:'815',currency:'₹',totalMinor:1101,paidMinor:0,dueMinor:1101,enabled:true,
   version:0,methods:['Cash'],guests:[{name:'Private guest',totalMinor:1101,paid:false}]};
 w.PosnicPro={local:{get:k=>identity[k]},post:(o,ok)=>{posts.push(o.url);ok(plan);}};
 for(const name of ['captain-money.js','captain-payments.js']) w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',name),'utf8'));
 await w.CaptainPayments.open('815','east');
 const act=()=>doc.querySelector('footer [data-action=record]');
 act().click();
 assert.ok(doc.querySelector('.cp-review'));
 identity[field]='other';
 act().click();
 assert.equal(act(),null);
 assert.match(doc.querySelector('.cp-pending').textContent,/Refresh the table payment details/);
 doc.querySelector('footer [data-action=close]').click();
 assert.equal(posts.length,1);
 assert.match(posts[0],/tablePayments\/table$/);
 assert.equal(w.localStorage.length,0);
});

test('split cash UPI and card is reviewed and retried as one immutable payment',async()=>{
 const dom=new JSDOM('<body></body>',{url:'https://shop.invalid',runScripts:'outside-only'}),w=dom.window;
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const plan={id:'plan',currency:'₹',totalMinor:100000,paidMinor:0,dueMinor:100000,enabled:true,version:0,methods:['Cash','Upi','Card'],guests:[{name:'Bill',totalMinor:100000,paid:false}]};const records=[];let fail=true;
 w.PosnicPro={local:{get:()=> 'branch'},post:(o,ok,bad)=>{const b=JSON.parse(o.data);if(o.url.endsWith('/record')){records.push(b);if(fail)bad({status:0});else ok({...plan,dueMinor:0,paidMinor:100000,confirmed:b.request_id,payments:[{...b,id:b.request_id,changeMinor:b.receivedMinor-b.amountMinor}]});}else ok(plan);}};
 for(const f of ['captain-money.js','captain-payments.js'])w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',f),'utf8'));
 await w.CaptainPayments.open('1');w.document.querySelector('[data-method=Mixed]').click();
 const input=(m,f,v)=>{const e=w.document.querySelector('[data-tender="'+m+'"][data-field="'+f+'"]');if(e.type==='checkbox')e.checked=v;else e.value=v;e.dispatchEvent(new w.Event('input',{bubbles:true}));};
 const focus=m=>w.document.querySelector('[data-tender="'+m+'"][data-field=amount]').dispatchEvent(new w.FocusEvent('focusin',{bubbles:true}));
 input('Cash','amount','300');focus('Upi');assert.equal(w.document.querySelector('[data-tender=Upi][data-field=amount]').value,'700');
 input('Upi','amount','400');focus('Card');assert.equal(w.document.querySelector('[data-tender=Card][data-field=amount]').value,'300');
 assert.match(w.document.querySelector('#cp-split-remaining').textContent,/0.00/);
 focus('Cash');assert.equal(w.document.querySelector('[data-tender=Cash][data-field=amount]').value,'300');
 input('Cash','amount','500');input('Cash','received','600');input('Upi','amount','300');input('Card','amount','100');
 w.document.querySelector('[data-action=record]').click();assert.equal(w.document.querySelector('.cp-review'),null);assert.equal(records.length,0);
 input('Card','amount','200');w.document.querySelector('[data-action=record]').click();assert.equal(w.document.querySelector('.cp-review'),null);
 input('Upi','verified',true);input('Card','verified',true);w.document.querySelector('[data-action=record]').click();assert.match(w.document.querySelector('.cp-review').textContent,/500.00/);assert.match(w.document.querySelector('.cp-review').textContent,/300.00/);assert.match(w.document.querySelector('.cp-review').textContent,/200.00/);assert.match(w.document.querySelector('.cp-review').textContent,/100.00/);assert.equal(records.length,0);
 w.document.querySelector('[data-action=back]').click();assert.equal(w.document.querySelector('[data-tender=Cash][data-field=amount]').value,'500');w.document.querySelector('[data-action=record]').click();w.document.querySelector('[data-action=record]').click();await new Promise(r=>setImmediate(r));assert.equal(records.length,1);assert.equal(records[0].method,'Mixed');assert.equal(records[0].receivedMinor,110000);assert.deepEqual(records[0].tenders.map(t=>t.amountMinor),[50000,30000,20000]);
 const recovery=()=>{
  const section=w.document.querySelector('.cp-pending');
  assert.ok(section,'show the original attempt when confirmation is missing');
  assert.equal(w.document.activeElement,section.querySelector('h3'));
  assert.match(section.textContent,/do not collect the money again/);
  assert.match(section.textContent,/Bill/);
  assert.doesNotMatch(section.closest('dialog').textContent,/Collect payment/);
  assert.equal(section.closest('dialog').getAttribute('aria-label'),'Payment details');
  for(const value of ['500.00','600.00','300.00','200.00'])assert.ok(section.textContent.includes(value));
  assert.equal(w.document.querySelector('.cp-balance, [data-method], [data-guest], input'),null);
  assert.equal(w.document.querySelector('footer [data-action=close]').textContent,'Close');
 };
 recovery();
 w.document.querySelector('footer [data-action=close]').click();
 const original=w.CaptainPayments.recovery();
 assert.equal(original.table,'1');
 const current=w.PosnicPro.local.get;
 for(const key of ['username','branch_id_set']){
  w.PosnicPro.local.get=k=>k===key?'different':current(k);
  assert.equal(w.CaptainPayments.recovery(),null);
  assert.equal(await w.CaptainPayments.resume(original.id),false);
 }
 w.PosnicPro.local.get=current;
 assert.equal(await w.CaptainPayments.resume('not-the-saved-attempt'),false);
 const key=w.localStorage.key(0), saved=JSON.parse(w.localStorage.getItem(key));
 assert.equal(original.count,1);
 for(let i=2;i<=12;i++){
  saved.plan.table='Terrace '+i;
  saved.pending.body.request_id='synthetic-'+i;
  w.localStorage.setItem(key.slice(0,-1)+i,JSON.stringify(saved));
 }
 assert.equal(w.CaptainPayments.recovery().count,12);
 assert.equal(await w.CaptainPayments.resume(original.id),true);
 const search=w.document.querySelector('#cp-filter');
 assert.equal(w.document.activeElement,search);
 assert.equal(w.document.querySelectorAll('[data-recover]').length,12);
 search.value='RACE 12';search.dispatchEvent(new w.Event('input',{bubbles:true}));
 assert.equal(w.document.querySelectorAll('[data-recover]:not([hidden])').length,1);
 const stale=w.document.querySelector('[data-recover]:not([hidden])');
 w.localStorage.removeItem(key.slice(0,-1)+12);
 stale.click();
 assert.equal(records.length,1);
 assert.equal(w.document.querySelector('dialog').open,false);
 for(let i=2;i<12;i++)w.localStorage.removeItem(key.slice(0,-1)+i);
 assert.equal(await w.CaptainPayments.resume(original.id),true);
 recovery();
 assert.equal(records.length,1);
 fail=false;w.document.querySelector('[data-action=record]').click();await new Promise(r=>setImmediate(r));assert.deepEqual(records[1],records[0]);assert.equal(w.CaptainPayments.recovery(),null);assert.match(w.document.querySelector('.cp-receipt').textContent,/UPI/);assert.equal(w.document.querySelector('[data-action=record]'),null);dom.window.close();
});
for(const scenario of ['unallocated cash','fresh verification after editing a reference']){
 test('split protects against '+scenario,async t=>{
  const dom=new JSDOM('<body></body>',{url:'https://shop.invalid',runScripts:'outside-only'});
  const w=dom.window,doc=w.document,requests=[];
  t.after(()=>w.close());
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  const plan={id:'plan',currency:'₹',currencyDigits:2,totalMinor:10000,paidMinor:0,dueMinor:10000,enabled:true,
   methods:['Cash','Upi','Card'],guests:[{name:'Table 6',totalMinor:10000,paid:false}]};
  w.PosnicPro={local:{get:()=> 'branch'},post:(o,ok)=>{requests.push(o.url);ok(plan);}};
  for(const f of ['captain-money.js','captain-payments.js'])w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',f),'utf8'));
  const get=s=>doc.querySelector(s);
  const input=(method,field,value)=>{
   const el=get('[data-tender='+method+'][data-field='+field+']');
   if(field==='verified')el.checked=value;else el.value=value;
   el.dispatchEvent(new w.Event('input',{bubbles:true}));
  };
  await w.CaptainPayments.open('6');
  get('[data-method=Mixed]').click();
  input('Cash','amount','0');
  input('Upi','amount','60');input('Card','amount','40');
  input('Upi','verified',true);input('Card','verified',true);
  const missingCash=scenario==='unallocated cash';
  if(missingCash){
   input('Cash','received','20');
   assert.equal(get('#cp-cash-summary strong').textContent,'—');
  }else input('Card','reference','QA-2');
  get('[data-action=record]').click();
  const correction=get(missingCash?'[data-tender=Cash][data-field=amount]':'[data-tender=Card][data-field=verified]');
  assert.equal(doc.activeElement,correction);
  assert.equal(correction.getAttribute('aria-invalid'),'true');
  assert.equal(!!get('.cp-review'),false);
  assert.equal(requests.length,1);
 });
}

test('large guest list browses and filters without changing the payer until confirmed',async t=>{
 const dom=new JSDOM('<body></body>',{url:'https://shop.invalid',runScripts:'outside-only'});
 const w=dom.window,doc=w.document,requests=[];
 t.after(()=>w.close());
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const guests=Array.from({length:12},(_,i)=>({name:'Guest '+(i+1),totalMinor:100,paid:i===0}));
 const plan={id:'plan',table:'99',currency:'€',currencyDigits:2,dueMinor:1100,paidMinor:100,enabled:true,
   methods:['Cash'],guests};
 w.PosnicPro={local:{get:()=> 'branch'},post:(o,ok)=>{requests.push(o.url);ok(plan);}};
 for(const f of ['captain-money.js','captain-payments.js'])w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',f),'utf8'));
 const get=s=>doc.querySelector(s);
 const type=v=>{const el=get('#cp-filter');el.value=v;el.dispatchEvent(new w.Event('input',{bubbles:true}));};
 const press=key=>doc.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
 await w.CaptainPayments.open('99');
 assert.equal(doc.activeElement,get('#cp-filter'));
 assert.equal(doc.querySelectorAll('[data-guest]').length,12);
 assert.equal(get('[data-guest="0"]'),null);
 type('eST 1');press('ArrowDown');
 assert.equal(doc.activeElement.dataset.guest,'9');
 press('ArrowDown');assert.equal(doc.activeElement.dataset.guest,'10');
 press('Escape');assert.equal(doc.activeElement,get('#cp-filter'));
 assert.equal(get('#cp-filter').value,'');
 assert.equal(get('[data-guest][aria-pressed=true]').dataset.guest,'');
 type('No such guest');
 assert.equal(get('.cp-guests [role=status]').hidden,false);
 press('Enter');assert.equal(doc.activeElement,get('#cp-filter'));
 type('EsT 12');press('Enter');
 assert.equal(get('[data-guest][aria-pressed=true]').dataset.guest,'11');
 assert.equal(doc.activeElement,get('#cp-received'));
 assert.equal(Number(doc.activeElement.value),1);
 get('[data-guest="4"] span').click();
 assert.equal(get('[data-guest][aria-pressed=true]').dataset.guest,'4');
 assert.equal(requests.length,1);
});

test('regional cash keeps review separate and rejects ambiguous split amounts before recording', async t=>{
 const dom=new JSDOM('<html lang="de-DE"><body></body></html>',{url:'https://shop.invalid',runScripts:'outside-only'});
 const w=dom.window,doc=w.document,requests=[];
 t.after(()=>w.close());
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const plan={id:'plan',table:'99',currency:'€',currencyDigits:2,dueMinor:8089,paidMinor:0,enabled:true,
   methods:['Cash','Card'],guests:[{name:'Table 99',totalMinor:8089,paid:false}]};
 w.PosnicPro={local:{get:()=> 'branch'},post:(o,ok)=>{requests.push(o.url);ok(plan);}};
 for(const f of ['captain-money.js','captain-payments.js'])w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',f),'utf8'));
 const get=s=>doc.querySelector(s);
 const type=(s,v)=>{const el=get(s);el.value=v;el.dispatchEvent(new w.Event('input',{bubbles:true}));};
 const enter=()=>doc.activeElement.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 await w.CaptainPayments.open('99');
 assert.equal(get('.cp-guests'),null);
 assert.equal(doc.activeElement,get('#cp-received'));
 assert.equal(doc.activeElement.value,'80,89');
 for(const bad of ['8e3','100,001','10.0,0','-100','100,']){
  type('#cp-received',bad);enter();
  assert.equal(get('.cp-review'),null);
  assert.equal(get('#cp-cash-summary strong').textContent,'—');
 }
 type('#cp-received','１００,００');enter();enter();
 assert.equal(doc.activeElement,get('.cp-review h3'));
 assert.ok(get('.cp-review').textContent.includes('19,11'));
 get('[data-action=back]').click();
 assert.equal(get('#cp-received').value,'１００,００');
 get('[data-method=Mixed]').click();
 const cash='[data-tender=Cash][data-field=amount]',card='[data-tender=Card][data-field=amount]';
 type(cash,'20,');get(card).focus();
 assert.equal(get(card).value,'');
 assert.equal(get('#cp-split-remaining').textContent,'—');
 type(cash,'٢٠٫٥');get(cash).focus();get(card).focus();
 assert.equal(get(card).value,'60,39');
 assert.ok(get('#cp-split-remaining').textContent.includes('0,00'));
 assert.equal(requests.length,1);
});

test('cash entry separates bill allocation, handed cash and live change in single and split payments', async () => {
 const dom=new JSDOM('<body></body>',{url:'https://shop.invalid',runScripts:'outside-only'}),w=dom.window;
 try {
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 const plan={id:'plan',currency:'₹',dueMinor:34300,enabled:true,methods:['Cash','Card'],guests:[{name:'Table 99',totalMinor:34300,paid:false}]};
 w.PosnicPro={local:{get:()=> 'branch'},post:(_o,ok)=>ok(plan)};
 for(const f of ['captain-money.js','captain-payments.js'])w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',f),'utf8'));
 await w.CaptainPayments.open('99');
 const enter=(selector,value)=>{const e=w.document.querySelector(selector);e.value=value;e.dispatchEvent(new w.Event('input',{bubbles:true}));};
 const summary=()=>w.document.querySelector('#cp-cash-summary').textContent;
 enter('#cp-received','555');assert.match(summary(),/Change to return.*212.00/);
 enter('#cp-received','300');assert.match(summary(),/Still to collect.*43.00/);
 w.document.querySelector('[data-action=exact-cash]').click();assert.equal(w.document.querySelector('#cp-received').value,'343.00');assert.match(summary(),/0.00/);
 w.document.querySelector('[data-method=Mixed]').click();
 assert.match(w.document.querySelector('.cp-split').textContent,/Left to allocate/);
 assert.match(w.document.querySelector('fieldset').textContent,/Cash towards bill.*Cash handed over/s);
 enter('[data-tender=Cash][data-field=amount]','343');enter('[data-tender=Cash][data-field=received]','555');assert.match(summary(),/Change to return.*212.00/);
 enter('[data-tender=Cash][data-field=amount]','300');assert.match(summary(),/255.00/);
 enter('[data-tender=Cash][data-field=received]','200');assert.match(summary(),/Still to collect.*100.00/);
 w.document.querySelector('[data-action=exact-cash]').click();assert.equal(w.document.querySelector('[data-tender=Cash][data-field=received]').value,'300');assert.match(summary(),/0.00/);
 } finally {w.close();}
});

for (const mode of ['browser', 'desktop', 'off', 'print-error']) test('payment auto print transport: '+mode, async () => {
 const dom=new JSDOM('<body></body>',{url:'https://shop.invalid',runScripts:'outside-only'}),w=dom.window;
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 if(mode==='desktop') w.electronAPI={};
 const records=[],prints=[],alerts=[];
 const plan={id:'plan',currency:'₹',totalMinor:10000,paidMinor:0,dueMinor:10000,enabled:true,version:0,methods:['Cash'],guests:[{name:'Bill',totalMinor:10000,paid:false}]};
 const doc={items_total:100,payment_mode:'Cash',receipt_settled:true};
 w.PosnicPro={local:{get:()=> 'branch'},alert:(...a)=>alerts.push(a),receiptDesigner:{printSale:async(...a)=>{prints.push(a);if(mode==='print-error')throw Error('Printer unavailable');}},post:(o,ok)=>{
  const b=JSON.parse(o.data);if(o.url.endsWith('/record')){records.push(b);ok({...plan,dueMinor:0,confirmed:b.request_id,payments:[{...b,id:b.request_id}],...(mode==='browser'||mode==='print-error'?{browserReceipt:doc}:{})});}else ok(plan);
 }};
 for(const f of ['captain-money.js','captain-payments.js'])w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',f),'utf8'));
 w.addEventListener('captain:payment-recorded',e=>e.preventDefault());
 await w.CaptainPayments.open('1');
 w.document.querySelector('[data-action=record]').click();w.document.querySelector('[data-action=record]').click();
 await new Promise(r=>setImmediate(r));
 assert.equal(records.length,1);
 assert.equal(records[0].receiptDelivery,mode==='desktop'?undefined:'browser');
 assert.equal(prints.length,mode==='browser'||mode==='print-error'?1:0);
 if(prints.length){assert.equal(prints[0][0],doc);assert.equal(prints[0][3].preserveWorkspace,true);}
 assert.equal(w.document.querySelector('#captain-payments').open,false);
 assert.equal(w.document.querySelector('[data-action=record]'),null,'printing cannot resubmit payment');
 if(mode==='print-error')assert.match(alerts[0][1],/Printer unavailable/);
 dom.window.close();
});

test('desktop renders only server supplied payment methods and escapes custom names', async () => {
 const dom = new JSDOM('<!doctype html><body></body>', {url:'https://shop.invalid',runScripts:'outside-only'}),w=dom.window;
 w.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
 const custom='Hotel "account"';
 w.PosnicPro={local:{get:()=> 'branch'},post:(_o,done)=>done({id:'plan',table:'1',currency:'INR',totalMinor:10000,paidMinor:0,dueMinor:10000,enabled:true,version:0,methods:[custom],guests:[{name:'Guest',totalMinor:10000,paid:false}]})};
 for(const name of ['captain-money.js','captain-payments.js']) w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',name),'utf8'));
 await w.CaptainPayments.open('1');
 const buttons=[...w.document.querySelectorAll('[data-method]')];assert.equal(buttons.length,1);assert.equal(buttons[0].dataset.method,custom);
 dom.window.close();
});

test('room reference print choice survives reopening by branch and method without reusing the room', async () => {
  const dom = new JSDOM('<body></body>', {url:'https://shop.invalid',runScripts:'outside-only'}), w=dom.window;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  const plan={id:'plan',currency:'₹',totalMinor:47300,paidMinor:0,dueMinor:47300,enabled:true,version:0,methods:['ROOM PENDING','Card'],guests:[{name:'Table 6A',totalMinor:47300,paid:false}]};
  const records=[];
  w.PosnicPro={local:{get:()=> 'branch'},post:(o,ok)=>{const b=JSON.parse(o.data); if(o.url.endsWith('/record')) {records.push(b);ok({...plan,confirmed:b.request_id,dueMinor:0,payments:[{...b,id:b.request_id}]});} else ok(plan);}};
  for(const f of ['captain-money.js','captain-payments.js'])w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',f),'utf8'));
  await w.CaptainPayments.open('6A','branch');
  const checkbox=()=>w.document.querySelector('[data-print-reference]');
  assert.equal(checkbox().checked,false);
  checkbox().checked=true;checkbox().dispatchEvent(new w.Event('change',{bubbles:true}));
  const ref=w.document.querySelector('#cp-reference'); ref.value='234';ref.dispatchEvent(new w.Event('input',{bubbles:true}));
  const verified=w.document.querySelector('#cp-verified');verified.checked=true;verified.dispatchEvent(new w.Event('change',{bubbles:true}));
  w.document.querySelector('[data-action=record]').click();
  w.document.querySelector('[data-action=back]').click();
  assert.equal(checkbox().checked,true); assert.equal(w.document.querySelector('#cp-reference').value,'234');
  w.document.querySelector('[data-action=record]').click();w.document.querySelector('[data-action=record]').click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(records[0].reference,'234');assert.equal(records[0].printReference,true);
  await w.CaptainPayments.open('7A','branch');
  assert.equal(checkbox().checked,true);assert.equal(w.document.querySelector('#cp-reference').value,'');
  w.document.querySelector('[data-method=Card]').click();assert.equal(checkbox().checked,false);
  w.document.querySelector('[data-method="ROOM PENDING"]').click();assert.equal(checkbox().checked,true);
  w.PosnicPro.local.get=k=>k==='branch_id_set'?'other-branch':'branch';
  await w.CaptainPayments.open('6A','other-branch');assert.equal(checkbox().checked,false);
  dom.window.close();
});

for(const timing of ['before record','late success','late timeout','late conflict','already resolved','storage failure','handover while waiting','null marker']){
 test('a shared ticket payment keeps the correct recovery request on '+timing,async t=>{
    const dom=new JSDOM('<body></body>',{url:'https://shop.invalid',runScripts:'outside-only'});
    const w=dom.window,doc=w.document;
    t.after(()=>w.close());
    w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    w.HTMLDialogElement.prototype.close=function(){this.open=false;};
    const plan={id:'plan',table:'815 · K-832',currency:'₹',totalMinor:7100,paidMinor:0,dueMinor:7100,
      enabled:true,version:0,methods:['Cash'],guests:[{name:'Bill',totalMinor:7100,paid:false}]};
    const calls=[],prints=[],recorded=[];
    const local={username:'cashier',branch_id_set:'east'};
    w.PosnicPro={local:{get:k=>local[k]},alert(){},receiptDesigner:{printSale:()=>prints.push(true)},
      post:(o,ok,fail)=>{
        if(o.url.endsWith('/record'))calls.push({body:JSON.parse(o.data),ok,fail});
        else ok(plan);
      }};
    for(const f of ['captain-money.js','captain-payments.js'])
      w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',f),'utf8'));
    w.addEventListener('captain:payment-recorded',e=>{recorded.push(e.detail);e.preventDefault();});
    const target='\u001fticket:'+'a'.repeat(24),key='posnic.payment:https://shop.invalid:east:'+target;
    const replacement=JSON.stringify({plan,pending:{operator:'cashier',base:'https://shop.invalid',
      body:{request_id:'next-request',branchId:'east',planId:'plan',amountMinor:7100,receivedMinor:7100,method:'Cash'}}});
    const click=async()=>{
      doc.querySelector('[data-action=record]').click();
      await new Promise(resolve=>setImmediate(resolve));
    };
    await w.CaptainPayments.open(target,'east');
    await click();
    if(timing==='before record')w.localStorage.setItem(key,replacement);
    if(timing==='null marker')w.localStorage.setItem(key,'null');
    if(timing==='handover while waiting'){
      let run;
      Object.defineProperty(w.navigator,'locks',{value:{request:(name,task)=>new Promise(resolve=>{
        run=()=>resolve(task());
      })}});
      await click();
      local.username='next-cashier';
      run();
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(calls.length,0);
      assert.equal(w.localStorage.getItem(key),null);
      return;
    }
    await click();
    if(timing==='before record'){
      assert.equal(calls.length,0);
      assert.equal(w.localStorage.getItem(key),replacement);
      assert.ok(doc.querySelector('.cp-pending'));
      return;
    }
    assert.equal(calls.length,1);
    assert.ok(w.localStorage.getItem(key));
    if(timing==='storage failure')w.Storage.prototype.removeItem=()=>{throw Error('busy');};
    else if(timing==='already resolved')w.localStorage.removeItem(key);
    else w.localStorage.setItem(key,replacement);
    const {body,ok,fail}=calls[0];
    const failed=timing==='late timeout'||timing==='late conflict';
    if(failed)fail({status:timing==='late timeout'?0:409});
    else ok({...plan,dueMinor:0,confirmed:body.request_id,payments:[{...body,id:body.request_id}],browserReceipt:{}});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(recorded.length,failed?0:1);
    assert.equal(prints.length,timing==='storage failure'?1:0);
    if(timing==='storage failure'||timing==='already resolved')assert.equal(w.CaptainPayments.recovery(),null);
    else assert.equal(w.localStorage.getItem(key),replacement);
 });
}

test('a competing payment closes the stale review without recording or releasing the other window’s plan',async t=>{
 const dom=new JSDOM('<body></body>',{url:'https://shop.invalid',runScripts:'outside-only'});
 const w=dom.window,doc=w.document;
 t.after(()=>w.close());
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
 const plan={id:'plan',table:'815 · K-832',currency:'₹',totalMinor:7100,dueMinor:7100,
   paidMinor:0,enabled:true,version:0,methods:['Cash'],guests:[{name:'Bill',totalMinor:7100,paid:false}]};
 const calls=[],refresh=[];
 const account={username:'operator',branch_id_set:'east'};
 w.addEventListener('captain:payment-review-changed',e=>refresh.push(e.detail.table));
 w.PosnicPro={local:{get:k=>account[k]},post:(o,ok)=>{
   calls.push(o.url);ok(plan);
 }};
 for(const f of ['captain-money.js','captain-payments.js'])
    w.eval(fs.readFileSync(path.join(__dirname,'../frontend/static/script/js/core',f),'utf8'));
 const ticket='\u001fticket:'+'a'.repeat(24);
 const key='posnic.payment:https://shop.invalid:east:'+ticket;
 const record=()=>doc.querySelector('#captain-payments [data-action=record]');
 const event=(name,area=w.localStorage)=>w.dispatchEvent(new w.StorageEvent('storage',{
   key:name,newValue:'{}',storageArea:area
 }));
 await w.CaptainPayments.open(ticket,'east');
 record().click();
 const stale=record();
 stale.focus();
 event(key+'2');event(key,w.sessionStorage);
 assert.equal(doc.activeElement,stale);
 event(key);
 assert.equal(record(),null);
 assert.equal(doc.activeElement,doc.querySelector('.cp-pending h3'));
 assert.equal(doc.querySelector('#captain-payments input'),null);
 assert.match(doc.querySelector('#captain-payments').textContent,/K-832/);
 doc.querySelector('#captain-payments [data-action=close]').click();
 assert.equal(calls.length,1);
 assert.deepEqual(refresh,[ticket]);
 await w.CaptainPayments.open(ticket,'east');
 assert.ok(record());
 account.username='next-operator';
 event(null);
 assert.equal(record(),null);
 assert.doesNotMatch(doc.querySelector('#captain-payments').textContent,/K-832/);
 doc.querySelector('#captain-payments [data-action=close]').click();
 assert.deepEqual(refresh,[ticket]);
 assert.equal(calls.length,2);
});
