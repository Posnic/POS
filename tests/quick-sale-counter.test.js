'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { create } = require('../frontend/static/script/js/modules/js/order-journal');
const source = file => fs.readFileSync('frontend/static/script/js/' + file, 'utf8');
const sales = source('modules/js/sales.js');
const core = source('core/PosnicPro.js');

function till(t, options = {}, bootstrap = false) {
  const dom = new JSDOM('<body></body>', { url: 'https://example.test/#/sales/new', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  const $ = w.$ = w.jQuery = require('jquery')(w);
  w.eval(source('plugins/select2/select2.min.js'));
  $.expr.pseudos.visible = node => node.style.display !== 'none';
  if (bootstrap) w.eval(source('bootstrap.min.js'));
  else $.fn.modal = function () { this.addClass('show').trigger('shown.bs.modal'); return this; };
  const calls = [], prints = [];
  const owner = { server: 'example', user: 'cashier', branch: 'one' };
  const journal = create(w.localStorage, () => owner);
  const config = {
    enabled: true, branch: 'one', branchName: 'Test shop', name: 'Service', method: 'Cash',
    methods: ['Cash', 'Card', ...Array.from({length: 12}, (_, n) => 'Voucher ' + n)],
    money: { currencyCode: 'USD', currencyDigits: 2 }, tax: { id: '', value: 0 }, ...options,
  };
  w.API_URL = 'example';
  const app = w.PosnicPro = {
    userACL: {sales: {write:true}}, local: { get: name => name === 'branch_id_set' ? owner.branch : owner.user },
    i18n: {t: (_, text) => text, say: text => text},
    get: (_, success) => success({ type: 'success', data: config }),
    post: (...args) => calls.push(args),
    sales: { SaleAction: 'add', addSalesLineTable: [], submissionJournal: () => journal,
      saleRegisterId: () => 'shift', newOrderRequestId: () => w.crypto.randomUUID(), openPaidDrawer() {},
      parkedMenu: { printEnabled: value => value === true },
      view: { printSale: async id => { prints.push(id); throw Error('Queue unavailable'); } } },
  };
  w.eval(core.slice(core.indexOf('PosnicPro.quickSaleMethods ='), core.indexOf('\n};',core.indexOf('PosnicPro.quickSaleMethods ='))+3));
  const start = sales.indexOf('PosnicPro.sales.quickSale =');
  w.eval(sales.slice(start, sales.indexOf('\n})();',start)+6));
  const quick = app.sales.quickSale;
  quick.open();
  const amount = $('#quick_sale_amount'), method = $('#quick_sale_method_choice'), note = $('#quick_sale_note');
  const key = (control, key = 'Enter', init = {}) => control[0].dispatchEvent(new w.KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init }));
  return { w, $, calls, prints, config, quick, amount, method, note, key, journal, app, owner };
}

test('decimal units and keypad are exact, with no partial parse or overflow', t => {
  const { quick, amount, key } = till(t);
  for (const raw of ['0', '0.00', '-1', '1e3', '2.342', '1x', 'Infinity', '1000001', ''])
    assert.equal(quick.parseAmount(raw, 2), null);
  assert.equal(quick.parseAmount('25', 0), 25);
  assert.equal(quick.parseAmount('12,500', 3), 12.5);
  assert.equal(quick.parseAmount('12.5', 0), null);
  key(amount, 'ArrowDown', {code:'Numpad2'});
  key(amount, 'Delete', {code:'NumpadDecimal'});
  key(amount, 'Clear', {code:'Numpad5'});
  assert.equal(amount.val(), '2.5');
});

test('IME, repeats, other dialogs and concurrent touch cannot duplicate a payment', async t => {
  const { $, calls, prints, amount, method, note, key, journal } = till(t);
  amount.val('12.50');
  key(amount,'Enter',{isComposing:true}); key(amount,'Enter',{repeat:true});
  const dialog = $('<dialog open>').appendTo('body'); key(amount); dialog.remove();
  assert.equal(calls.length, 0);
  note.val('  one-off  '); key($('.select2-selection'),'ArrowDown');key(note);key(amount);
  $('#quick_sale_record').trigger('click');
  assert.equal(calls.length, 1);
  const data = JSON.parse(calls[0][0].data);
  assert.equal(data.items[0].item_name, 'one-off');
  assert.deepEqual(data.multi_payment, { Card: 12.5 });
  assert.equal(journal.pending().length, 1);
  const success = { type: 'success', data: { sales_id:'receipt', sale_number:'Q1', print:true } };
  calls[0][1](success); calls[0][1](success);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(journal.pending().length, 0);
  assert.equal(amount.val()+note.val(), '');assert.equal(method.val(), 'Cash');
  assert.match($('#quick_sale_added').text(), /Print failed/);assert.deepEqual(prints,['receipt']);
  $('#quick_sale_added button').trigger('click');await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(prints,['receipt','receipt']);assert.equal(calls.length,1);
  amount.val('12.50');note.val('   ');key(amount);
  const second=JSON.parse(calls[1][0].data);
  assert.notEqual(second.idempotencyKey,data.idempotencyKey);
  assert.equal(second.items[0].item_name,'Service');assert.equal(second.cash_received,12.5);
  calls[1][1]({type:'success',data:{sales_id:'second',print:false}});
  assert.equal(prints.length,2);
});

test('open method search filters a substring, Escape cancels, Enter only selects', async t => {
  const { w, $, amount, note, method, key, calls } = till(t, {}, true);
  amount.val('25');
  note.val('Repair');
  method.select2('open');await new Promise(r => setTimeout(r, 25));
  $('.select2-search__field').val('CHER 11').trigger('input').trigger('keyup');
  await new Promise(r => setTimeout(r, 20));
  assert.equal($('.select2-results__option').length, 1);
  assert.equal($('.select2-results__option').first().text(), 'Voucher 11');
  $('.select2-search__field').trigger($.Event('keydown', {key: 'Enter', which:13, keyCode:13}));
  assert.equal(method.val(), 'Voucher 11');assert.equal(calls.length,0);
  method.select2('open');
  key($('.select2-search__field'),'Escape',{keyCode:27,which:27});
  assert.equal(method.val(), 'Voucher 11');
  assert.equal($('.select2-container--open').length, 0);
  assert.equal($('#quick_sale_modal.show').length, 1);
  assert.equal(amount.val(), '25');
  assert.equal(note.val(), 'Repair');
  assert.equal(calls.length, 0);
  assert.equal(w.document.activeElement, $('.select2-selection')[0]);
  key($('.select2-selection'));assert.equal(calls.length,1);
});

test('disabled default, occupied basket and outlet switch stay unpaid', t => {
  const { amount, method, calls, key, app, owner } = till(t,{method:'Disabled'});
  amount.val('25');key(amount);method.val('Cash');
  app.sales.addSalesLineTable.push({item_id:'already-here'});key(amount);
  app.sales.addSalesLineTable.pop();owner.branch='two';key(amount);
  assert.equal(calls.length,0);
});

test('uncertain submission retains its original journal entry and draft until reconciled', t => {
  const { key, amount, calls, journal, note, $ } = till(t);
  amount.val('25');note.val('Repair');key(amount);calls[0][2]({status:0});
  key(amount);$('#quick_sale_record').trigger('click');
  assert.equal(calls.length,1);assert.equal(journal.pending().length,1);
  assert.equal(amount.val(),'25');assert.equal(note.val(),'Repair');
  assert.match($('#quick_sale_error').text(),/Pending submissions/);
});

test('retry after timeout reuses the original payment and keeps reprint available inside recovery', async t => {
  const { w, $, app, amount, key, calls, prints, journal } = till(t);
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  app.sales.guardDiscountApproval = (_, next) => next();
  app.alert = () => {};
  w.eval(source('modules/js/order-recovery.js'));
  amount.val('12.50');
  key(amount);
  calls[0][2]({status:0});
  const [entry] = journal.pending();
  $('#quick_sale_modal').remove();
  app.orderRecovery.show();
  app.orderRecovery.retry(entry);
  app.orderRecovery.retry(entry);
  assert.equal(calls.length,2);
  assert.deepEqual(JSON.parse(calls[1][0].data),JSON.parse(calls[0][0].data));
  const reply = {type:'success',data:{sales_id:'existing',sale_number:'Q100',print:true,duplicate:true}};
  calls[1][1](reply);
  calls[1][1](reply);
  assert.equal(journal.pending().length,0);
  assert.deepEqual(prints,[]);
  const status = $('#desktop-order-recovery [role=status]');
  assert.match(status.text(),/Q100.*12.50.*Cash/);
  status.find('button').trigger('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(status.text(),/Print failed/);
  assert.deepEqual(prints,['existing']);
  assert.equal(calls.length,2);
});

test('only the matching definitive rejection unlocks a preserved draft', t => {
  const { amount, note, key, calls, journal } = till(t);
  amount.val('25'); note.val('Lamp repair'); key(note);
  const original = JSON.parse(calls[0][0].data);
  calls[0][2]({responseJSON:{type:'error',message:'Check register',
    data:{submission_outcome:'not_saved',request_id:original.idempotencyKey}}});
  assert.equal(journal.pending().length,0);
  assert.equal(note.val(),'Lamp repair');
  assert.equal(amount.val(),'25');
  key(amount);
  assert.equal(calls.length,2);
  assert.notEqual(JSON.parse(calls[1][0].data).idempotencyKey,original.idempotencyKey);
});

test('optional Quick Sale defaults stay disabled on denial without hiding service failures', t => {
  const dom = new JSDOM('<input id="quick_sale_name"><select id="quick_sale_method"></select>', {runScripts:'outside-only'});
  t.after(() => dom.window.close());
  const w = dom.window;
  const $ = w.$ = require('jquery')(w);
  const requests = [], alerts = [];
  w.PosnicPro = {
    get(params, success, fail) {
      assert.equal(params.url,'setting/getPaymentAll?quick_sale=1');
      assert.deepEqual(Array.from(params.quietStatuses), [403]);
      requests.push({success,fail});
    },
    i18n: {t: (_, fallback) => fallback}, alert: type => alerts.push(type),
    local: {get: () => 'north'}
  };
  w.jQuery = $;
  w.eval(source('plugins/select2/select2.min.js'));
  const start = core.indexOf('PosnicPro.quickSaleMethods =');
  w.eval(core.slice(start, core.indexOf('\n};', start) + 3));
  const js = source('modules/js/settings.js');
  const load = w.eval('({' + js.slice(js.indexOf('loadQuickSaleDefaults: function'),js.indexOf('quickSaleChanges: function')) + '}).loadQuickSaleDefaults');
  load(false);
  assert.equal(requests.length, 0);
  load(true);
  requests[0].fail({status:403});
  assert.equal($('#quick_sale_name:disabled, #quick_sale_method:disabled').length, 2);
  assert.deepEqual(alerts, []);
  load(true);
  requests[1].fail({status:503});
  assert.deepEqual(alerts, ['error']);
  load(true);
  requests[2].success({type:'success',canEdit:true,data:{branch:'north',name:'Counter',methods:['Cash'],method:'Cash'}});
  assert.equal($('#quick_sale_name:enabled').val(), 'Counter');
  assert.equal($('#quick_sale_method:enabled').length, 1);
});
