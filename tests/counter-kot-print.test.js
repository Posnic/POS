'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const tick = () => new Promise(resolve => setTimeout(resolve, 20));
const sale = { sales_id: 'KOT-1', print_jobs: [{ type: 'new', items: [
  { item_name: 'Soup <hot>', item_quantity: 2, item_note: '<script>salt</script>', item_price: 100 },
] }] };
function setup() {
  const dom = new JSDOM('<div id="kot-print-feedback" hidden></div><input type="checkbox" id="kot-counter-auto"><select id="kot-counter-width"><option>80</option><option>58</option></select>', { url: 'http://localhost/', runScripts: 'outside-only' });
  const w = dom.window, $ = require('jquery')(w), calls = [], prints = [], prefs = { branch_id_set: 'shop' };
  w.$ = $;
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  const response = { state: 'ready', token: 'token', sale };
  w.PosnicPro = { escapeHtml: value => $('<i>').text(value).html(),
    i18n: { t: (_key, fallback) => fallback }, local: { get: k => prefs[k], set: (k, v) => { prefs[k] = v; } },
    post: (params, done) => { const body = JSON.parse(params.data); calls.push(body); done({ type: 'success', data: body.action === 'prepare' ? response : { state: body.action } }); },
  };
  w.electronAPI = { kot: { printTicket: async ticket => { prints.push(ticket); return { available: true, success: true }; } } };
  w.eval(fs.readFileSync(path.join(__dirname, '../frontend/static/script/js/core/kot-print.js'), 'utf8'));
  return { dom, w, $, calls, prints, prefs, response, api: w.PosnicPro.kotPrint };
}
test('counter projection and browser tickets keep amendments distinct from new portions',t=>{
  const s=setup();t.after(()=>s.dom.window.close());
  const {ticket}=require('../api/src/repositories/counter-kot-print.repository');
  const {kotJobKey}=require('../api/src/utils/kot-job-key');
  const base={item_name:'Soup',item_quantity:2,item_price:400,customer_phone:'PRIVATE',payment:'PRIVATE',
    allergies:['milk','<i>nuts</i>'],allergy_note:'No milk <script>',course:'Main',seat:3,spice_level:2};
  const jobs=[
    {type:'modified',timestamp:'2026-12-01',items:[
      {...base,process:'amend',item_description:'Less salt\nNo onion'},
      {item_name:'Tea',item_quantity:1,process:'add',spice_level:0},
    ],preparation_note:'Serve together'},
    {type:'modified',items:[],preparation_note:'Table <5>',note_only:true},
    {type:'modified',items:[],preparation_note:'',note_only:true},
    {type:'modified',items:[{item_name:'Rice',instruction_only:true,spice_level:true}]},
  ];
  const payload=ticket({_id:'k1',print_jobs:jobs,customer:'PRIVATE',preparation_note:'Later instructions'});
  assert.doesNotMatch(JSON.stringify(payload),/PRIVATE|item_price|payment/);
  assert.deepEqual(payload.print_jobs.map(job=>job.key),jobs.map(job=>kotJobKey('k1',job)));
  assert.equal(payload.print_jobs[0].items[0].instruction_only,true);
  assert.equal(payload.print_jobs[0].items[1].instruction_only,undefined);
  for(const width of ['58','80']){
    const html=s.api.render(payload,width);
    const doc=new s.w.DOMParser().parseFromString(html,'text/html');
    const [mixed,note,cleared,legacy]=doc.querySelectorAll('section');
    const [amend,add]=mixed.querySelectorAll('.item');
    assert.match(amend.textContent,/Preparation update.*Do not add another item/);
    assert.match(amend.textContent,/Seat 3.*Course · Main/);
    assert.match(amend.textContent,/Allergy note.*milk.*No milk <script>/);
    assert.match(amend.textContent,/Spice · 2\/3/);
    assert.match(amend.textContent,/Less salt\nNo onion/);
    assert.match(amend.textContent,/Quantity 2/);
    assert.doesNotMatch(amend.textContent,/×/);
    assert.match(add.textContent,/Tea.*× 1/);
    assert.doesNotMatch(add.textContent,/Spice|Preparation update/);
    assert.match(mixed.textContent,/Serve together/);
    assert.equal(note.querySelector('h1').textContent,'Kitchen note');
    assert.equal(mixed.querySelector('h1').textContent,'Running Order');
    assert.match(note.textContent,/Do not add another item.*Table <5>/);
    assert.match(cleared.textContent,/Kitchen note cleared/);
    assert.doesNotMatch(cleared.textContent,/Later instructions/);
    assert.match(legacy.textContent,/Do not add another item/);
    assert.match(legacy.textContent,/Kitchen note · —/);
    assert.doesNotMatch(legacy.textContent,/Spice/);
    assert.equal(doc.querySelector('script,i'),null);
  }
});

test('manual printing uses the kitchen bridge and confirms only after success', async () => {
  const s = setup();
  await s.api.print('id');
  assert.equal(s.prints.length, 1);
  assert.deepEqual(s.calls.map(c => c.action), ['prepare', 'renew', 'confirm']);
  assert.equal(s.$('#kot-print-feedback button').length, 0);
  assert.match(s.$('#kot-print-feedback').text(), /Sent to printer/);
  s.dom.window.close();
});

test('a queued Windows job is not confirmed as printed or offered a duplicate', async () => {
  const s = setup();
  s.w.electronAPI.kot.printTicket = async () => ({ available: true, success: false, pending: true, status: 'Queued', error: 'Printer disconnected' });
  await s.api.print('id');
  assert.deepEqual(s.calls.map(c => c.action), ['prepare', 'renew']);
  assert.match(s.$('#kot-print-feedback').text(), /Printer disconnected/);
  assert.equal(s.$('#kot-print-confirm').length, 0);
  s.dom.window.close();
});
test('auto is off by default; enabling it affects only this branch and counter', async () => {
  const s = setup();
  s.api.afterSave('id'); await tick();
  assert.equal(s.calls.length, 0);
  assert.equal(s.$('#kot-print-feedback').prop('hidden'), true);
  s.api.restore();
  assert.equal(s.$('#kot-print-feedback').prop('hidden'), true);
  s.$('#kot-counter-auto').prop('checked', true).trigger('change');
  s.api.afterSave('id'); await tick();
  assert.equal(s.prints.length, 1);
  s.prefs.branch_id_set = 'other';
  s.api.afterSave('other-order'); await tick();
  assert.equal(s.prints.length, 1);
  s.dom.window.close();
});
test('a refused printer is not acknowledged or sent to the receipt printer', async () => {
  const s = setup();
  s.w.electronAPI.kot.printTicket = async () => ({ available: true, success: false, error: 'offline' });
  await s.api.print('id');
  assert.deepEqual(s.calls.map(c => c.action), ['prepare', 'renew']);
  assert.match(s.$('#kot-print-confirm').text(), /offline/);
  s.$('#kot-print-confirm button').last().trigger('click'); await tick();
  assert.equal(s.calls.at(-1).action, 'release');
  s.dom.window.close();
});
test('already printed does not produce paper without the explicit copy action', async () => {
  const s = setup(); s.response.state = 'printed';
  await s.api.print('id');
  assert.equal(s.prints.length, 0);
  const button = s.$('#kot-print-feedback button').filter((_, el) => el.textContent === 'Reprint a copy');
  assert.equal(button.length, 1);
  assert.equal(s.$('#kot-print-feedback button').length, 1);
  s.response.state = 'copy'; delete s.response.token;
  button.trigger('click'); await tick();
  assert.equal(s.calls.at(-1).copy, true);
  assert.equal(s.prints.length, 1);
  s.dom.window.close();
});
test('browser rendering has kitchen notes, escaped content and no money', () => {
  const s = setup();
  const html = s.api.render(sale, '58');
  assert.match(html, /width:48mm/);
  assert.match(html, /Soup &lt;hot&gt;/);
  assert.match(html, /&lt;script&gt;salt/);
  assert.doesNotMatch(html, /<script>|100|item_price/);
  const duplicate = s.api.render({ ...sale, print_jobs: [{ ...sale.print_jobs[0], type: 'copy' }] }, '80');
  assert.match(duplicate, /DUPLICATE KOT - Do not prepare again/);
  assert.doesNotMatch(html, /DUPLICATE KOT|Do not prepare again/);
  s.dom.window.close();
});

test('closing the browser dialog never acknowledges the KOT without confirmation', async () => {
  const s = setup(); delete s.w.electronAPI;
  const pending = s.api.print('id');
  await tick();
  const frame = s.$('iframe');
  frame[0].contentWindow.focus = () => {};
  frame[0].contentWindow.print = () => frame[0].contentWindow.onafterprint();
  frame.trigger('load');
  await pending;
  assert.deepEqual(s.calls.map(c => c.action), ['prepare', 'renew']);
  assert.equal(s.$('#kot-print-confirm').length, 1);
  s.$('#kot-print-confirm button').first().trigger('click'); await tick();
  assert.equal(s.calls.at(-1).action, 'confirm');
  s.dom.window.close();
});

test('double clicks cannot send the same ticket twice', async () => {
  const s = setup(); let done;
  s.w.electronAPI.kot.printTicket = async ticket => { s.prints.push(ticket); return new Promise(resolve => { done = resolve; }); };
  const first = s.api.print('id'); await tick();
  await s.api.print('id');
  assert.equal(s.prints.length, 1);
  done({ available: true, success: true }); await first;
  s.dom.window.close();
});

test('a missing order never leaves a print action in the page banner', async () => {
  const s = setup(); let reject;
  s.w.PosnicPro.post = (_params, _done, failed) => { reject = failed; };
  const pending = s.api.print('missing-order');
  assert.match(s.$('#kot-print-feedback').text(), /Preparing KOT/);
  assert.equal(s.$('#kot-print-feedback button').length, 0);
  reject({ status: 404, responseJSON: { message: 'KOT order not found in this shop.' } });
  await pending;
  assert.match(s.$('#kot-print-feedback').text(), /not found in this shop/);
  assert.equal(s.$('#kot-print-feedback button').length, 0);
  assert.equal(s.$('#kot-print-feedback').hasClass('alert-danger'), true);
  assert.equal(s.$('#kot-print-feedback [role="alert"]').length, 1);
  assert.equal(s.prints.length, 0);
  s.api.restore();
  assert.equal(s.$('#kot-print-feedback').prop('hidden'), true);
  assert.equal(s.$('#kot-print-feedback').text(), '');
  s.dom.window.close();
});

test('an unfinished ticket retains only the confirmation recovery action', async () => {
  const s = setup();
  s.w.electronAPI.kot.printTicket = async () => ({ available: true, success: false, error: 'offline' });
  await s.api.print('id');
  s.$('#kot-print-confirm').trigger('cancel');
  const button = s.$('#kot-print-feedback button');
  assert.equal(button.length, 1);
  assert.equal(button.text(), 'Confirm KOT printing');
  button.trigger('click');
  assert.equal(s.$('#kot-print-confirm').length, 1);
  assert.match(s.$('#kot-print-confirm p').text(), /Confirm only after the ticket comes out/);
  assert.equal(s.calls.length, 2);
  s.$('#kot-print-confirm button').first().trigger('click'); await tick();
  assert.equal(s.calls.at(-1).action, 'confirm');
  assert.equal(s.$('#kot-print-feedback button').length, 0);
  s.dom.window.close();
});

test('browser KOT shows preparation amount without adding prices to ordinary dishes', () => {
 const s=setup();
 const html=s.api.render({print_jobs:[{type:'new',items:[
  {item_name:'Fish',item_quantity:2,priced_at_table:500},
  {item_name:'Tea',item_quantity:1,item_price:20}
 ]}]},'80');
 assert.match(html,/Amount: 500 each/);
 assert.doesNotMatch(html,/Amount: 20/);
 s.dom.window.close();
});

test('history keeps confirmation visible after Escape until the cashier confirms the named job', async t => {
  const s = setup(); t.after(()=>s.dom.window.close());
  const {w,$,api,calls}=s;
  w.location.hash='#/kothistory';
  $('<div id="kothistory_table_filter_buttons">').appendTo('body');
  w.electronAPI.kot.printTicket=async()=>({available:true,pending:true});
  await api.print('id');
  const reopen=()=>$('#kot-history-print-feedback button');
  assert.equal(reopen().length,1);
  assert.equal($('#kot-print-feedback').prop('hidden'),true);
  reopen().click();
  assert.equal(w.document.activeElement.id,'kot-print-confirm-title');
  assert.match($('#kot-print-confirm-title').text(),/KOT-1/);
  $('#kot-print-confirm').trigger('cancel');
  assert.equal(w.document.activeElement,reopen()[0]);
  assert.deepEqual(calls.map(c=>c.action),['prepare','renew']);
  reopen().click();
  $('#kot-print-confirm button').first().click();
  await tick();
  assert.deepEqual(calls.map(c=>c.action),['prepare','renew','confirm']);
  assert.equal(reopen().length,0);
});
test('changing branch during preparation cannot dispatch a stale kitchen job',async t=>{
  const s=setup();t.after(()=>s.dom.window.close());
  let respond;
  const post=s.w.PosnicPro.post;
  s.w.PosnicPro.post=(p,done)=>{respond=()=>post(p,done);};
  const job=s.api.print('id');
  s.w.PosnicPro.post=post;
  s.prefs.branch_id_set='other';
  s.api.restore();
  respond();
  await job;
  assert.equal(s.prints.length,0);
  assert.deepEqual(s.calls.map(c=>c.action),['prepare']);
  assert.equal(s.w.sessionStorage.getItem('kot_counter_pending_other'),null);
});

for (const phase of ['renew','bridge','confirm']) {
  test('a late '+phase+' result never finishes or replaces the new branch ticket',async t=>{
    const s=setup();t.after(()=>s.dom.window.close());
    let resume,ready;
    const paused=new Promise(resolve=>ready=resolve);
    const gate=new Promise(resolve=>resume=resolve);
    const post=s.w.PosnicPro.post;
    s.w.PosnicPro.post=(p,done)=>post(p,async data=>{
      if(JSON.parse(p.data).action===phase){ready();await gate;}
      done(data);
    });
    const bridge=s.w.electronAPI.kot.printTicket;
    s.w.electronAPI.kot.printTicket=async value=>{
      const result=await bridge(value);
      if(phase==='bridge'){ready();await gate;}
      return result;
    };
    const first=s.api.print('id');
    await paused;
    const other=JSON.stringify({id:'different',token:'new',sale:{sales_id:'KOT-2'}});
    s.w.sessionStorage.setItem('kot_counter_pending_other',other);
    s.prefs.branch_id_set='other';
    s.api.restore();
    resume();
    await first;
    assert.equal(s.prints.length,phase==='renew'?0:1);
    assert.equal(s.calls.filter(c=>c.action==='confirm').length,phase==='confirm'?1:0);
    assert.equal(s.w.sessionStorage.getItem('kot_counter_pending_other'),other);
    assert.match(s.$('#kot-print-feedback').text(),/KOT-2/);
    assert.doesNotMatch(s.$('#kot-print-feedback').text(),/KOT-1/);
  });
}

test('table orders restore one pending control after redraw without printing a second time', async t=>{
  const s=setup();t.after(()=>s.dom.window.close());
  const {w,$,api,calls}=s;
  w.location.hash='#/kothistory';
  $('<div id="kothistory_table_filter_buttons">').appendTo('body');
  w.electronAPI.kot.printTicket=async()=>({available:true,pending:true});
  await api.print('id');
  w.location.hash='#/kot_v2';
  const root=$('<div id="kot_v2" style="display:block">').appendTo('body')[0];
  const redraw=()=>{
    root.innerHTML='<div class="kv2-heading"></div><div class="kv2-workspace"></div>';
    api.mountFloor?.(root);
  };
  api.restore();
  redraw();
  const button=()=>$('#kot_v2 #kot-floor-print-feedback button');
  assert.equal(button().length,1);
  assert.match(root.textContent,/KOT-1/);
  redraw();
  assert.equal(button().length,1);
  button().click();
  assert.equal(w.document.activeElement.id,'kot-print-confirm-title');
  $('#kot-print-confirm').trigger('cancel');
  assert.equal(w.document.activeElement,button()[0]);
  assert.deepEqual(calls.map(c=>c.action),['prepare','renew']);
  s.prefs.branch_id_set='other';
  api.restore();redraw();
  assert.equal(button().length,0);
  assert.doesNotMatch(root.textContent,/KOT-1/);
});
