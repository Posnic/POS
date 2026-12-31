'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const source = read('frontend/static/script/js/modules/js/registers.js');
function screen(realHelpers = false) {
  const dom = new JSDOM(read('frontend/modules/settings_write.html'), { runScripts: 'outside-only', url: 'https://example.invalid/' });
  const w = dom.window;
  w.eval(read('frontend/static/script/js/jquery.min.js'));
  const $ = w.jQuery;
  // Rendering plugins unrelated to request lifecycle; jQuery and settings DOM are real.
  $.fn.editable = function () { return this; };
  $.fn.number = function (value) { return this.text(Number(value).toFixed(2)); };
  const requests = [], writes = [], storage = new Map();
  w.console.log = () => {};
  w.console.error = () => {};
  w.PosnicPro = { posCan: () => true, local: { get: k => storage.get(k), set: (k,v) => storage.set(k,v) },
    get: (params, success, failure) => requests.push({ params, success, failure }),
    request: (...args) => writes.push(args), i18n: { t: (k, fallback) => fallback } };
  const method = source.slice(source.indexOf('    canMoveCash: function'), source.indexOf('    viewDenomination: function'));
  const share = source.slice(source.indexOf('    showInvoiceShare: function'),source.indexOf('    printSummaryFrame: function'));
  w.eval('PosnicPro.registers = {' + method + share + '};');
  const close = source.slice(source.indexOf('    registercloseFormSubmit: function'), source.indexOf('    printRegisterscreen: function'));
  w.eval('Object.assign(PosnicPro.registers, {' + close + '});');
  Object.assign(w.PosnicPro.registers, { initRegisterDenominationButtons() {}, viewDenomination() {}, checkDenominationAccess() {} });
  if (realHelpers) {
    for (const file of ['bootstrap.min.js', 'jquery.number.min.js', 'plugins/bootstrap-xeditable/js/bootstrap-editable.min.js']) {
      w.eval(read('frontend/static/script/js/' + file));
    }
    w.PosnicPro.sales = {};
    const sales = read('frontend/static/script/js/modules/js/sales.js');
    w.eval(read('frontend/static/script/js/modules/js/cash-denominations.js'));
    w.eval(sales.slice(sales.indexOf('PosnicPro.sales.defaultDenominations = function'), sales.indexOf('/* A sale carries a register session')));
    w.eval(source);
  }
  return { $, requests, writes, storage, registers: w.PosnicPro.registers, dom };
}
function data(overrides = {}) {
  return Object.assign({ _id: 'session', register_id: 'till', register_name: 'Test till',
    current_user: 'Test owner', opening_float: 5, payment_note: '',
    cashInOutDetail: [], countedAmount: [], register_sales: [], paymentTally: { Cash: 15 } }, overrides);
}
function respond(s, value) { s.requests.at(-1).success({ type: 'success', data: value }); }
function loaded(s) {
  assert.equal(s.$('.loadingSpinner').length, 0);
  assert.equal(s.$('.register-load-error').length, 0);
  assert.equal(s.registers.reportReady, true);
  assert.equal(s.$('#register_cloeButton').prop('disabled'), false);
}
function failed(s) {
  assert.equal(s.$('.loadingSpinner').length, 0);
  assert.equal(s.$('.register-load-error').length, 1);
  assert.equal(s.$('.register_details_data').css('display'), 'none');
  assert.equal(s.$('#register_cloeButton').prop('disabled'), true);
  s.registers.registercloseFormSubmit();
  assert.equal(s.writes.length, 0);
}
test('cash received on a prior shift bill does not become another sale', () => {
  const s = screen();
  s.registers.cashReportRegister('till');
  respond(s, data({opening_float:100,billedTotal:0,paymentTally:{Cash:140}}));
  loaded(s);
  assert.equal(s.$('#register_total_sales').text(),'0.00');
  assert.equal(s.$('#payment_receive').text(),'40.00');
  s.dom.window.close();
});

test('invoice collections reconcile as receipts without counting another sale', () => {
  const s = screen();
  s.registers.cashReportRegister('till');
  respond(s, data({opening_float:100,invoice_collections:[{amount:15},{amount:'35'}],paymentTally:{Cash:115,Card:35}}));
  loaded(s);
  assert.equal(s.$('#register_total_sales').text(),'0.00');
  assert.equal(s.$('#payment_receive').text(),'50.00');
  assert.equal(s.$('#net_receipt').text(),'50.00');
  assert.equal(s.$('.register-invoice-share').text(),'Invoices · 50.00');
  s.registers.cashReportRegister('till');
  respond(s,data());
  loaded(s);
  assert.equal(s.$('.register-invoice-share').length,0);
  s.dom.window.close();
});

test('invoice counter checks the original receipt across drawer changes before taking another payment', () => {
  const s = screen(), w = s.dom.window;
  const invoice = read('frontend/static/script/js/modules/js/invoices.js');
  s.$('body').append(read('frontend/modules/invoices.html'));
  w.PosnicPro.post = (...args) => s.writes.push(args);
  w.PosnicPro.alert = () => {};
  w.eval(read('frontend/static/script/js/modules/js/order-journal.js'));
  w.eval(invoice);
  const ui = w.PosnicPro.invoices;
  ui._current = {_id:'invoice',balance:50,payment_revision:2};
  ui._booked = () => true;
  ui._money = String;
  s.storage.set('cash_register_id','drawer-A');
  ui.payOpen();
  s.$('#ie_pay_amount').val('15');
  ui.payConfirm();
  ui.payConfirm();
  assert.equal(s.writes.length,1);
  const body = JSON.parse(s.writes[0][0].data);
  assert.deepEqual([body.method,body.amount,body.register_id,body.payment_revision],['Cash',15,'drawer-A',2]);
  s.writes[0][2]({responseText:''});
  s.storage.set('cash_register_id','drawer-B');
  ui.payConfirm();
  const check = { request_id: body.request_id, register_id: 'drawer-A' };
  assert.equal(s.writes[1][0].url, 'invoices/invoice/payment-status');
  assert.deepEqual(JSON.parse(s.writes[1][0].data),check);
  s.writes[1][2]({responseText:''});
  ui.payClose();
  ui.payOpen();
  ui.payConfirm();
  assert.equal(s.writes[2][0].url, 'invoices/invoice/payment-status');
  assert.deepEqual(JSON.parse(s.writes[2][0].data),check);
  s.writes[2][1]({ type:'success', data:{ amount:15 } });
  ui._current = { _id:'invoice', balance:35, payment_revision:3 };
  ui.payOpen();
  ui.payConfirm();
  assert.equal(s.writes[3][0].url, 'invoices/invoice/payment');
  const next = JSON.parse(s.writes[3][0].data);
  assert.notEqual(next.request_id,body.request_id);
  assert.equal(next.register_id,'drawer-B');
  assert.equal(next.amount,35);
  assert.equal(next.payment_revision,3);
  w.close();
});

test('numeric and legacy string amounts render identical accurate totals', () => {
  for (const stringify of [v => v, String]) {
    const s = screen();
    s.registers.cashReportRegister('till');
    const payload = data({ opening_float: stringify(5),
      cashInOutDetail: [{cashin_amount: stringify(10), cashout_amount: stringify(2)}],
      countedAmount: [{paymenttype: 'cash', value: stringify(25)}],
      register_sales: [{registerItems_return_total: stringify(2), register_amount: stringify(12), register_paymentmode: 'Cash'}],
      paymentTally: {Cash: stringify(25), Card: stringify(3)} });
    const original = JSON.stringify(payload);
    respond(s, payload);
    loaded(s);
    assert.equal(s.$('#register_refund').text(), '2.00');
    assert.equal(s.$('#register_total_sales').text(), '15.00');
    assert.equal(s.$('#payment_receive').text(), '17.00');
    assert.equal(s.$('#counted_cash_amount').text(), '25.00');
    assert.equal(JSON.stringify(payload), original, 'do not mutate API data');
    s.dom.window.close();
  }
});
test('invalid amounts never display partial editable totals or allow close', () => {
  for (const value of ['bad', '', null, {}, 'Infinity']) {
    const s = screen();
    s.registers.cashReportRegister('till');
    respond(s, data({countedAmount: [{paymenttype:'cash', value}]}));
    failed(s);
    s.dom.window.close();
  }
});
test('failed response, malformed data and non-JSON HTTP failure stop loading and allow retry', () => {
  for (const fail of [r => r.success({type:'error'}), r => r.success(null),
    r => r.success({type:'success',data:null}), r => r.failure({responseText:'<html>Error</html>'}),
    r => r.failure({statusText:'timeout'})]) {
    const s = screen();
    s.registers.cashReportRegister('till');
    assert.equal(s.requests[0].params.timeout, 20000);
    fail(s.requests[0]);
    failed(s);
    s.$('.register-load-error button').trigger('click');
    assert.equal(s.requests.length, 2);
    assert.equal(s.$('.loadingSpinner').length, 1);
    respond(s, data());
    loaded(s);
    s.dom.window.close();
  }
});
test('late response from previous selection cannot replace current register or remove its loader', () => {
  const s = screen();
  s.registers.cashReportRegister('old-till');
  s.registers.cashReportRegister('new-till');
  s.requests[0].success({type:'success', data:data({_id:'old-session'})});
  assert.equal(s.$('.loadingSpinner').length, 1);
  assert.equal(s.storage.get('cash_register_id'), undefined);
  respond(s, data({_id:'new-session'}));
  loaded(s);
  s.requests[0].failure({});
  assert.equal(s.storage.get('cash_register_id'), 'new-session');
  loaded(s);
  s.dom.window.close();
});

test('a rendering plugin failure leaves no spinner or partially usable close form', () => {
  const s = screen();
  s.registers.initRegisterDenominationButtons = () => { throw new Error('plugin failed'); };
  s.registers.cashReportRegister('till');
  respond(s, data());
  failed(s);
  s.dom.window.close();
});

test('refresh disables closing until the new report succeeds, then uses its session ID', () => {
  const s = screen();
  s.registers.cashReportRegister('old-till');
  respond(s, data({_id: 'old-session'}));
  s.registers.cashReportRegister('new-till');
  s.registers.registercloseFormSubmit();
  assert.equal(s.writes.length, 0);
  respond(s, data({_id: 'new-session'}));
  s.registers.registercloseFormSubmit();
  assert.equal(s.writes.length, 1);
  assert.equal(JSON.parse(s.writes[0][0].data).cash_register_id, 'new-session');
  s.dom.window.close();
});

test('count an opening float or a collected invoice even with no new sales', t => {
  const s = screen(true);
  t.after(() => s.dom.window.close());
  s.dom.window.PosnicPro.sales.SaleDenomination = [{amount:'10'}];
  for (const [opening, cash, invoices] of [[100,100,0],[0,30,30],[100,130,30]]) {
    s.registers.cashReportRegister('till');
    respond(s, data({opening_float:opening,invoice_collections:invoices?[{amount:invoices}]:[],paymentTally:{Cash:cash}}));
    loaded(s);
    assert.equal(s.$('#register_total_sales').text(),'0.00');
    const note = s.$('#register_render_amount input[data-face="10"]');
    assert.equal(note.prop('disabled'),false);
    note.val(String(cash/10)).trigger('input');
    assert.equal(s.$('#denomTotal').text(),cash.toFixed(2));
    assert.equal(s.$('#apply_register_count').prop('disabled'),false);
    assert.equal(s.$('#close_cash_counted').text(),'—');
    assert.equal(s.$('.register-invoice-share').length,Number(invoices>0));
  }
});

test('a register note waits for confirmation, reads back once and ignores a replaced shift', t => {
  const s = screen(true);
  const w = s.dom.window;
  t.after(() => w.close());
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  w.HTMLDialogElement.prototype.close = function () { this.open = false; };
  s.storage.set('userid','cashier');
  s.storage.set('branch_id_set','branch');
  s.storage.set('cash_register_id','session');
  const render = note => {
    s.registers.cashReportRegister('till');
    respond(s,data({payment_note:note}));
    loaded(s);
  };
  const launch = () => s.$('#register-note-open');
  const draft = text => s.$('#register_add_payment_description').val(text).trigger('input');
  const submit = () => s.$('#register-note-dialog .btn-primary').trigger('click');
  render('Previously saved');
  launch().trigger('click');
  const text = '交接 <b>cash</b>';
  draft(text);
  submit();
  submit();
  s.registers.registercloseFormSubmit();
  assert.equal(s.writes.length,1);
  assert.equal(s.writes[0][0].url,'registers/registerPaymentNote');
  assert.deepEqual(JSON.parse(s.writes[0][0].data),{id:'session',note:text});
  assert.match(launch().text(),/Previously saved/);
  s.writes[0][2]({status:409});
  assert.equal(s.requests.length,1);
  assert.equal(s.$('#register_add_payment_description').val(),text);
  assert.equal(s.$('#register-note-dialog .btn-primary').text(),'Retry');
  submit();
  s.writes[1][2]({status:0});
  assert.equal(s.requests.at(-1).params.data.id,'till');
  assert.equal(s.registers.notePending,true);
  respond(s,data({payment_note:text}));
  assert.equal(s.writes.length,2);
  assert.equal(s.registers.notePending,false);
  assert.ok(launch().text().includes(text));
  assert.equal(launch().find('b').length,0);
  launch().trigger('click');
  draft('');
  submit();
  s.writes[2][1]({type:'success'});
  assert.equal(launch().text(),'+ Payment Note');
  launch().trigger('click');
  draft('Late');
  submit();
  render('New shift');
  s.writes[3][1]({type:'success'});
  assert.equal(launch().length,1);
  assert.match(launch().text(),/New shift/);
  assert.equal(s.$('#register-note-dialog').length,1);
  launch().trigger('click');
  assert.equal(s.$('#register_add_payment_description').prop('readOnly'),false);
  draft('Discard me');
  s.$('#register-note-dialog footer .btn-outline-primary').trigger('click');
  assert.equal(s.$('#register_add_payment_description').val(),'New shift');
  launch().trigger('click');
  draft('Pending branch');
  submit();
  s.storage.set('branch_id_set','other');
  s.writes[4][2]({status:0});
  assert.equal(s.registers.notePending,false);
  assert.equal(s.$('#register-note-dialog').prop('open'),false);
  assert.equal(s.$('#register_add_payment_description').val(),'');
  assert.equal(launch().prop('disabled'),true);
  assert.equal(s.requests.length,3);
});

test('only a fresh return from the active user, branch and shift puts counting first', t => {
  const s = screen(true);
  const w = s.dom.window;
  t.after(() => w.close());
  s.storage.set('userid','cashier');
  s.storage.set('branch_id_set','branch');
  s.storage.set('cash_register_id','session');
  let entry;
  Object.defineProperty(w,'sessionStorage',{value:{
    getItem: key => key === 'posnic.register.fromSale.v1' && entry,
    removeItem: () => { entry = null; }
  }});
  const source = {user:'cashier',branch:'branch',shift:'session',at:Date.now()};
  const first = () => s.$('#register_overview_row,.register_details_data').first().attr('id');
  function render() {
    s.registers.cashReportRegister('till');
    respond(s,data());
    loaded(s);
  }
  for (const wrong of [null,{user:'other'},{branch:'other'},{shift:'other'},{at:Date.now()-130000}]) {
    entry = wrong && JSON.stringify({...source,...wrong});
    render();
    assert.equal(first(),'register_overview_row');
    assert.equal(s.$('#register-back-sale').length,0);
  }
  entry = JSON.stringify(source);
  render();
  assert.equal(entry,null);
  assert.equal(s.$('#register_overview_row,.register_details_data').first().hasClass('register_details_data'),true);
  render();
  assert.equal(s.$('#register-back-sale').length,1);
  let prompts = 0;
  w.confirm = () => { prompts++; return false; };
  const coin = s.$('#register_render_amount input').first();
  coin.val('3').trigger('input');
  s.registers.countPending = true;
  s.$('#register-back-sale').trigger('click');
  assert.equal(prompts,0);
  s.registers.countPending = false;
  s.$('#register-back-sale').trigger('click');
  assert.equal(prompts,1);
  assert.equal(coin.val(),'3');
  s.storage.set('userid','other');
  render();
  assert.equal(first(),'register_overview_row');
  assert.equal(s.$('#register-back-sale').length,0);
  assert.equal(s.writes.length,0);
});

test('real denomination and editable plugins load a normal report', () => {
  const s = screen(true);
  s.registers.cashReportRegister('till');
  respond(s, data());
  loaded(s);
  s.dom.window.close();
});

test('worksheet reload keeps saved coins, precise totals, keyboard edits and confirmed cash separate', () => {
  const s = screen(true);
  s.dom.window.PosnicPro.sales.SaleDenomination = [{amount:'1'}, {amount:'0.25'}];
  s.registers.cashReportRegister('till');
  respond(s, data({currencyCode:'KWD',currencyDigits:3,
    cashDenomDetail:[{remove_id:'session',0:[{cash:'0.005',value:'3',amount:'0.015'}]}]}));
  loaded(s);
  s.registers.checkDenominationAccess(15);
  const coin = s.$('#register_render_amount input[data-face="0.25"]');
  assert.equal(s.$('#denomTotal').text(),'0.015');
  coin.val('3').trigger('input');
  assert.equal(s.$('#denomTotal').text(),'0.765');
  coin.trigger(s.$.Event('keydown',{key:'ArrowUp'}));
  assert.equal(s.$('#denomTotal').text(),'1.015');
  assert.equal(s.$('#close_cash_counted').text(),'—');
  coin.val('1.5').trigger('input');
  assert.equal(s.$('#apply_register_count').prop('disabled'),true);
  assert.equal(s.$('#denomTotal').text(),'—');
  coin.val('1').trigger('input');
  s.dom.window.PosnicPro.record_id = 'unrelated-document';
  s.registers.saveDenominationData();
  s.registers.saveDenominationData();
  assert.equal(s.writes.length,1);
  const write = JSON.parse(s.writes[0][0].data);
  assert.equal(write.register_id,'session');
  s.writes[0][1]({ type: 'success', message: 'Saved' });
  assert.equal(s.$('#register-sheet-status').text(), 'Saved.');
  s.$('#register_render_amount input:first').val('4').trigger('input');
  assert.equal(s.$('#register-sheet-status').text(), '');
  assert.deepEqual(write.denomination_values,[{cash:'0.005',value:'3',amount:'0.015'},{cash:'0.25',value:'1',amount:'0.250'}]);
  s.dom.window.close();
});

test('valid multi-payment reports do not require an unused single-payment amount', () => {
  const s = screen(true);
  s.registers.cashReportRegister('till');
  respond(s, data({register_sales:[{multi_payment:{cash:10,card:5}, registerItems_return_total:0}], paymentTally:{Cash:15,Card:5}}));
  loaded(s);
  assert.equal(s.$('#register_total_sales').text(), '15.00');
  s.dom.window.close();
});

test('HTTP errors expose escaped server detail and retry submits a new request', () => {
  const s = screen();
  s.registers.cashReportRegister('till');
  s.requests[0].failure({status:404,responseJSON:{message:'Register is not opened <script>bad()</script>'}});
  failed(s);
  assert.equal(s.$('.register-load-detail script').length, 0);
  assert.match(s.$('.register-load-detail').text(), /Register is not opened/);
  s.$('.register-load-error button').trigger('click');
  assert.equal(s.requests.length, 2);
  respond(s, data());
  loaded(s);
  s.dom.window.close();
});

test('one-sided movements render and repeated close submits once', () => {
  const s = screen();
  s.registers.cashReportRegister('till');
  respond(s, data({cashInOutDetail: [{cashin_amount: 5}, {cashout_amount: 12}]}));
  loaded(s);
  s.registers.registercloseFormSubmit();
  s.registers.registercloseFormSubmit();
  assert.equal(s.writes.length, 1);
  s.dom.window.close();
});

test('a branch change or another tab selecting a different shift prevents stale close', () => {
  const s = screen();
  s.registers.cashReportRegister('till');
  respond(s, data());
  s.storage.set('cash_register_id', 'other');
  s.registers.registercloseFormSubmit();
  s.storage.set('cash_register_id', 'session');
  s.storage.set('branch_id_set', 'another-branch');
  s.registers.registercloseFormSubmit();
  assert.equal(s.writes.length, 0);
  s.dom.window.close();
});

test('an absent count stays unknown and explicit zero requires a discrepancy reason', () => {
  for (const counted of [false, true]) {
    const s = screen();
    s.registers.cashReportRegister('till');
    respond(s, data({countedAmount: counted ? [{paymenttype:'cash',value:0}] : []}));
    loaded(s);
    const difference = s.$('#diffrent_cash_amount').text();
    if (counted) {
      assert.ok(Number(difference) < 0);
      s.dom.window.PosnicPro.alert = () => {};
      s.registers.registercloseFormSubmit();
      assert.equal(s.writes.length, 0);
      assert.equal(s.$('#close_reason_required').prop('hidden'),false);
      assert.equal(s.$('#register_close_reason').attr('aria-invalid'),'true');
      s.$('#register_close_reason').val('Count verified twice').trigger('input');
      assert.equal(s.$('#register_close_reason').attr('aria-invalid'),undefined);
      s.registers.registercloseFormSubmit();
      assert.equal(JSON.parse(s.writes[0][0].data).closing_reason, 'Count verified twice');
    } else {
      assert.equal(difference, '—');
      assert.equal(s.$('#counted_cash_amount').text(), '—');
    }
    s.dom.window.close();
  }
});

test('range CSV keeps cash variance separate from split card and cheque', () => {
  const s = screen();
  const w = s.dom.window;
  const $ = s.$;
  $('#register_report_value,.view_register_report_daterange').remove();
  $('body').append('<input id="register_report_value" value="till"><input class="view_register_report_daterange" value="a-b">');
  $.fn.select2 = () => [{element:{attributes:{'data-register-id':{value:'till'}}}}];
  let csv;
  w.PosnicPro.JSONToCSVConvertor = rows => { csv = rows[0]; };
  const report = read('frontend/static/script/js/modules/js/report_registers.js');
  w.eval(report.slice(report.indexOf('PosnicPro.registerproductreport = {'), report.indexOf('    registerProductTabClick: function')) + '};');
  w.PosnicPro.registerproductreport.registerproductreportTable('CSV');
  s.requests[0].success({type:'success',data:{
    common_details:{opening_float:100,expected_cash:138,counted_amount:136.5,difference:-1.5,digits:2,transactions:3,refunds:7,collections:15},
    cash_details:[{cashin_amount:5,cashout_amount:12}],
    sale_details:[{payment_mode:'Cash',sale_total:45},{payment_mode:'CreditCard',sale_total:30}]
  }});
  assert.deepEqual([csv.totalSale,csv.paymentReceived,csv.netSale],[60,82,75]);
  assert.deepEqual([csv.expectedAmount,csv.actualAmount,csv.difference,csv.cash,csv.card,csv.cheque,csv['no.of.transaction']],[138,136.5,-1.5,45,30,0,3]);
  s.dom.window.close();
});

test('branch change and daily reminders lead to reconciliation without posting a close', () => {
  const dom = new JSDOM(read('frontend/modules/register_write.html'), {
    runScripts: 'outside-only', url: 'https://example.invalid/dashboard.html#/dashboard',
  });
  try {
    const w = dom.window;
    const attempts = [];
    w.PosnicPro = { registers: {
      registercloseFormSubmit: () => attempts.push('close'),
      branchChangeCloseRegisterFormSubmit: () => attempts.push('branch'),
    } };
    for (const id of ['branch_register_swipe', 'register_time_track']) {
      w.location.hash = '#/dashboard';
      const button = w.document.querySelector('#' + id + ' .modal-footer button:last-child');
      w.eval(button.getAttribute('onclick'));
      assert.deepEqual(attempts, []);
      assert.equal(w.location.hash, '#/registers');
    }
  } finally {
    dom.window.close();
  }
});

test('the register displays a historical count under the server reconciliation key', () => {
  const s = screen();
  try {
    s.registers.cashReportRegister('till');
    respond(s, data({ paymentTally: { Cash: 15, Card: 55 },
      countedAmount: [{ paymenttype: 'Credit Card', tenderKey: 'card', value: 50 }] }));
    loaded(s);
    assert.equal(s.$('#counted_card_amount').text(), '50.00');
    assert.equal(s.$('#diffrent_card_amount').text(), '-5.00');
    assert.equal(s.$('#counted_cash_amount').text(), '—');
  } finally { s.dom.window.close(); }
});

test('custom tender labels keep independent editors, counts and text on reload', () => {
  const s = screen();
  try {
    s.$.fn.editable = function (options) {
      if (typeof options === 'object') this.data('editor', options);
      return this;
    };
    const paymentTally = { Cash: 15, 'Gift card': 10, Gift_card: 20, 'Qr / 店 (A)': 30,
      'Club "gold" & <express>': 40 };
    const amounts = Object.entries(paymentTally);
    s.registers.cashReportRegister('till');
    respond(s, data({ paymentTally }));
    loaded(s);
    const rows = s.$('#payment_tally_tbody tr');
    assert.equal(rows.length, amounts.length);
    assert.equal(new Set(rows.find('[id]').toArray().map(el => el.id)).size, rows.find('[id]').length);
    const countedAmount = [];
    for (const [i, [name, value]] of amounts.entries()) {
      const row = rows.eq(i);
      assert.equal(row.find('th').text(), name);
      assert.equal(row.find('th express').length, 0);
      const editor = row.find('a').data('editor');
      assert.ok(editor, name);
      editor.url({ value: String(value + 1) });
      const [request, done] = s.writes.at(-1);
      const payload = JSON.parse(request.data);
      assert.equal(payload.payment_Type, name.toLowerCase());
      assert.equal(payload.countedAmount, value + 1);
      done({ type: 'success' });
      editor.success(null, String(value + 1));
      assert.equal(row.find('[id^=diffrent_]').text(), '1.00');
      countedAmount.push({ paymenttype: name.toLowerCase(), value: value + 1 });
    }
    s.$('#register_close_reason').val('Recounted');
    s.registers.registercloseFormSubmit();
    assert.deepEqual(JSON.parse(s.writes.at(-1)[0].data).reviewed_tenders,
      amounts.slice(1).map(([name, expected]) => ({ method: name.toLowerCase(), expected, counted: expected + 1 })));
    s.registers.cashReportRegister('till');
    respond(s, data({ paymentTally, countedAmount }));
    loaded(s);
    assert.deepEqual(s.$('#payment_tally_tbody a').toArray().map(el => el.textContent).join('/'),
      '16.00/11.00/21.00/31.00/41.00');
  } finally { s.dom.window.close(); }
});

test('opening cash separates review from confirmation and locks an in-flight shift request', () => {
  const s = screen(true);
  const w = s.dom.window;
  try {
    const users = read('frontend/static/script/js/modules/js/users.js');
    w.eval('PosnicPro.users = {' + users.slice(users.indexOf('    openingFloatError: function'),
      users.indexOf('    fillRegisterSelect: function')) + '};');
    s.storage.set('branch_id_set', 'branch');
    s.registers.renderOverview({ register_data: [{ register_name: 'Counter 704', register_id: '704' }] });
    const opener = s.$('.register-open-btn')[0];
    opener.focus();
    s.registers.promptOpen(0);
    const field = s.$('#register_open_float');
    const dialog = s.$('#register_open_modal');
    const confirm = dialog.find('.modal-footer .btn-primary');
    const enter = options => new w.KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true, ...options
    });
    field.val('125,50');
    for (const options of [{ isComposing: true }, { repeat: true }, { ctrlKey: true }]) {
      field[0].dispatchEvent(enter(options));
      assert.equal(w.document.activeElement, field[0]);
    }
    field[0].dispatchEvent(enter());
    assert.equal(w.document.activeElement, confirm[0]);
    assert.equal(confirm[0].dispatchEvent(enter({ repeat: true })), false);
    assert.equal(s.writes.length, 0);
    s.registers.confirmOpen();
    s.registers.confirmOpen();
    assert.equal(s.writes.length, 1);
    assert.equal(JSON.parse(s.writes[0][0].data).opening_float, '125.50');
    assert.equal(dialog.attr('aria-busy'), 'true');
    assert.equal(confirm.prop('disabled'), true);
    assert.equal(field.prop('disabled'), true);
    dialog.modal('hide');
    assert.ok(dialog.hasClass('show'));
    s.writes[0][2]({status: 400, responseJSON: {data: { field: 'opening_float', digits: 0 }}});
    assert.equal(dialog.attr('aria-busy'), 'false');
    assert.equal(field.prop('disabled'), false);
    assert.equal(confirm.prop('disabled'), false);
    assert.equal(w.document.activeElement, field[0]);
    assert.equal(field.val(), '125,50');
    assert.equal(field.attr('aria-invalid'), 'true');
    dialog.modal('hide');
    assert.equal(w.document.activeElement, opener);
    assert.equal(s.storage.has('cash_register_id'), false);
  } finally { w.close(); }
});

test('only the exact owned local session is current when multiple tills are open', () => {
  const s = screen(true);
  try {
    const sessions = ['703', '704'].map(register_id => ({
      register_id, register_name: 'Counter ' + register_id, in_use: true, in_use_by_me: true,
      resume_required: false, resume_session_id: 'session-' + register_id
    }));
    s.storage.set('branch_id_set', 'branch');
    s.storage.set('cash_register_id', 'session-704');
    s.storage.set('register_id', '704');
    s.storage.set('userRegisterStatus', 'Open');
    const show = () => s.registers.renderOverview({ register_data: sessions });
    show();
    const current = '#register_overview_body tr[aria-current=true]';
    assert.equal(s.$(current + ' th').text(), 'Counter 704');
    assert.equal(s.$(current + ' button').length, 0);
    assert.equal(s.$('#register-overview-action-0').text(), 'Resume');
    s.registers.promptOpen(0);
    assert.equal(s.dom.window.document.activeElement, s.$('#register_open_modal .modal-footer .btn-primary')[0]);
    s.registers.confirmOpen();
    const body = JSON.parse(s.writes[0][0].data);
    assert.equal(body.register_Id, '703');
    assert.equal(body.resume_session_id, 'session-703');
    assert.equal(body.opening_float, 0);
    s.storage.set('branch_id_set', 'other branch');
    s.writes[0][1]({type:'success',data:'session-703'});
    assert.equal(s.storage.get('cash_register_id'), 'session-704');
    assert.equal(s.$('#register_open_modal').hasClass('show'), false);
    s.storage.set('register_id', '703');
    show();
    assert.equal(s.$(current).length, 0);
    s.storage.set('register_id', '704');
    sessions[1].read_only = true;
    show();
    assert.equal(s.$(current).length, 0);
    assert.equal(s.$('#register-overview-action-1').length, 0);
  } finally { s.dom.window.close(); }
});

test('overview names actions by register, omits unavailable actions and ignores late branches', () => {
  const s = screen(true);
  try {
    s.storage.set('branch_id_set', 'first');
    s.registers.renderOverview();
    s.storage.set('branch_id_set', 'second');
    const rows = [
      { register_name: 'Mirror', read_only: true },
      { register_name: 'Busy', in_use: true, in_use_by: 'A <B>' },
      { register_name: 'متجر <A> 704', register_id: '704' },
      { register_name: 'South', register_id: '701', in_use: true, in_use_by_me: true,
        resume_session_id: 'original' }
    ];
    s.registers.renderOverview({register_data: rows});
    respond(s, {register_data: [{register_name: 'Other outlet'}]});
    const list = s.$('#register_overview_body tr');
    assert.equal(list.length, 4);
    assert.equal(list.find('button').length, 2);
    assert.equal(list.eq(0).find('button').length + list.eq(1).find('button').length, 0);
    assert.match(list.eq(1).text(), /A <B>/);
    for (const i of [2,3]) {
      const row = list.eq(i);
      const action = row.find('button');
      assert.equal(row.find('th').text(), rows[i].register_name);
      assert.equal(action.attr('aria-labelledby'), action.attr('id') + ' ' + row.find('th').attr('id'));
      assert.equal(action.text(), i === 2 ? 'Open' : 'Resume');
    }
    s.storage.set('branch_id_set', 'third');
    s.registers.promptOpen(2);
    assert.equal(s.$('#register_open_modal').hasClass('show'), false);
    assert.equal(s.writes.length, 0);
  } finally { s.dom.window.close(); }
});

test('register identity and opening timestamp remain isolated text in RTL', () => {
  const s = screen();
  try {
    s.dom.window.document.documentElement.dir = 'rtl';
    s.registers.cashReportRegister('till');
    respond(s, data({ register_name: 'فرع <B> 4', register_opendate: '12/29/2026 09:25 am' }));
    loaded(s);
    assert.equal(s.$('#register_name').text(), 'فرع <B> 4');
    assert.equal(s.$('#register_name').children().length, 0);
    assert.equal(s.$('#register_name').attr('dir'), 'auto');
    assert.equal(s.$('#open_date').attr('dir'), 'auto');
    assert.equal(s.$('#open_date').text(), '12/29/2026 09:25 am');
  } finally { s.dom.window.close(); }
});

test('a stale close offers a focused report refresh without resubmitting the close', () => {
  const s = screen();
  try {
    s.registers.cashReportRegister('till');
    respond(s, data({ paymentTally: { Cash: 15, Card: 55 } }));
    s.registers.registercloseFormSubmit();
    const [request, , fail] = s.writes[0];
    assert.deepEqual(JSON.parse(request.data).reviewed_tenders, [{ method: 'card', expected: 55, counted: null }]);
    fail({ status: 409, responseJSON: { data: { code: 'REGISTER_REVIEW_CHANGED' }, message: 'Review again' } });
    const retry = s.$('.register-load-error button');
    assert.equal(s.dom.window.document.activeElement, retry[0]);
    assert.equal(s.$('#register_cloeButton').prop('disabled'), true);
    retry.trigger('click');
    assert.equal(s.requests.length, 2);
    s.requests.at(-1).failure({ status: 503 });
    s.$('.register-load-error button').trigger('click');
    assert.equal(s.requests.length, 3);
    respond(s, data({ paymentTally: { Cash: 15, Card: 55 }, countedAmount: [{ paymenttype: 'card', value: 0 }] }));
    loaded(s);
    assert.equal(s.writes.length, 1);
    assert.equal(s.$('#counted_card_amount').text(), '0.00');
    const panel = s.$('.register-tally-changes');
    assert.equal(s.dom.window.document.activeElement, panel[0]);
    assert.match(panel.text(), /Card.*Counted.*—.*0[.]00/);
    assert.doesNotMatch(panel.text(), /Cash/);
    s.registers.cashReportRegister('till');
    respond(s, data());
    assert.equal(s.$('.register-tally-changes').length, 0);
  } finally { s.dom.window.close(); }
});

test('a refreshed tally shows changed methods only for the same shift and currency', () => {
  for (const [next, visible, changedUser] of [[{}, true], [{}, false, true],
    [{_id: 'replacement'}, false], [{currencyCode: 'USD'}, false],
    [{currencyDigits: 2}, false]]) {
    const s = screen();
    try {
      const start = { currencyCode: 'KWD', currencyDigits: 3 };
      const method = 'Gift <express> / 店';
      s.registers.cashReportRegister('till');
      respond(s, data({ ...start, paymentTally: { Cash: 15, [method]: 4.125, Card: 10 } }));
      s.registers.registercloseFormSubmit();
      s.writes[0][2]({ status: 409, responseJSON: { data: { code: 'REGISTER_REVIEW_CHANGED' } } });
      s.$('.register-load-error button').trigger('click');
      if (changedUser) s.storage.set('userid', 'other operator');
      respond(s, data({ ...start, paymentTally: { Cash: 16, Card: 10, Upi: 2 }, ...next }));
      loaded(s);
      const panel = s.$('.register-tally-changes');
      assert.equal(panel.length, visible ? 1 : 0);
      if (visible) {
        assert.match(panel.text(), /Cash.*15[.]000.*16[.]000/);
        assert.match(panel.text(), /Gift <express> .+4[.]125.*—/);
        assert.match(panel.text(), /Upi.*—.*2[.]000/);
        assert.equal(panel.find('express').length, 0);
        assert.doesNotMatch(panel.text(), /Card/);
      }
    } finally { s.dom.window.close(); }
  }
});

test('a pending or unconfirmed count cannot be closed with the previous value', () => {
  const s = screen();
  s.$.fn.editable = function (options) {
    if (typeof options === 'object') this.data('editor', options);
    return this;
  };
  s.registers.cashReportRegister('till');
  respond(s, data());
  const editor = s.$('#counted_cash_amount').data('editor');
  editor.url({value:'12'});
  s.registers.registercloseFormSubmit();
  assert.equal(s.writes.length, 1);
  assert.equal(s.$('#register_cloeButton').prop('disabled'), true);
  let scrolled = null;
  s.dom.window.HTMLElement.prototype.scrollIntoView = function (options) {
    scrolled = [this.classList.contains('register-load-error'), options.block];
  };
  s.writes[0][2]({status:0});
  assert.deepEqual(scrolled, [true, 'center']);
  assert.equal(s.dom.window.document.activeElement, s.$('.register-load-error button')[0]);
  s.registers.registercloseFormSubmit();
  assert.equal(s.writes.length, 1);
  s.$('.register-load-error button').trigger('click');
  assert.equal(s.requests.length, 2);
  respond(s, data({countedAmount:[{paymenttype:'cash', value:12}]}));
  loaded(s);
  s.$('#register_close_reason').val('Recounted');
  s.registers.registercloseFormSubmit();
  assert.deepEqual(JSON.parse(s.writes[1][0].data).reviewed_cash, {expected:15, counted:12});
  s.dom.window.close();
});

test('recount opens the current cash editor only and ignores stale or pending shifts', () => {
  const s = screen();
  const opens = [];
  s.$.fn.editable = function (action) {
    if (action === 'show') opens.push(this.attr('id'));
    return this;
  };
  for (const id of ['first','second']) {
    s.registers.cashReportRegister(id);
    respond(s, data({_id:id,register_id:id,paymentTally:{Cash:15,Card:2}}));
  }
  const edit = s.$('#close_cash_edit');
  s.registers.countPending = true;
  edit.trigger('click');
  s.registers.countPending = false;
  edit.trigger('click');
  assert.deepEqual(opens, ['counted_cash_amount']);
  s.$('#counted_cash_amount').trigger('hidden', ['cancel']);
  assert.equal(s.dom.window.document.activeElement, edit[0]);
  s.storage.set('cash_register_id','other');
  edit.trigger('click');
  assert.equal(opens.length,1);
  assert.equal(s.writes.length,0);
  s.dom.window.close();
});

test('close review separates a missing count from zero and preserves branch precision', () => {
  const s = screen();
  for (const [currencyCode,currencyDigits,expected,counted,difference] of [
    ['JPY',0,310,null,'—'], ['KWD',3,1.235,1.234,'KWD -0.001'], ['USD',2,20,20,'USD 0.00']
  ]) {
    s.registers.cashReportRegister('till');
    respond(s, data({currencyCode, currencyDigits, paymentTally:{Cash:expected},
      countedAmount:counted === null ? [] : [{paymenttype:'cash',value:counted}]}));
    loaded(s);
    const needsReason = counted !== null && expected !== counted;
    assert.equal(s.$('label[for="register_close_reason"]').text().trim(), 'Reason for cash difference');
    assert.equal(s.$('#close_reason_required').prop('hidden'), !needsReason);
    assert.equal(s.$('#register_close_reason').attr('aria-required'), String(needsReason));
    assert.equal(s.$('#close_cash_review').prop('hidden'),false);
    assert.equal(s.$('#close_cash_expected').text(), currencyCode+' '+expected.toFixed(currencyDigits));
    assert.equal(s.$('#close_cash_counted').text(), counted === null ? '—' : currencyCode+' '+counted.toFixed(currencyDigits));
    assert.equal(s.$('#close_cash_difference').text(),difference);
  }
  s.registers.cashReportRegister('till');
  respond(s, data({paymentTally:{Card:12}}));
  assert.equal(s.$('#close_cash_review').prop('hidden'), true);
  assert.equal(s.$('#close_cash_counted').text(), '—');
  s.dom.window.close();
});

test('an old count callback cannot unlock a different report, and saved zero is reviewed', () => {
  const s = screen();
  s.$.fn.editable = function (options) {
    if (typeof options === 'object') this.data('editor', options);
    return this;
  };
  for (const id of ['first','second']) {
    s.registers.cashReportRegister(id);
    respond(s, data({_id:id, register_id:id}));
    s.$('#counted_cash_amount').data('editor').url({value:'0'});
  }
  s.writes[0][1]({type:'success'});
  assert.equal(s.$('#close_cash_counted').text(), '—');
  s.registers.registercloseFormSubmit();
  assert.equal(s.writes.length, 2);
  assert.equal(s.$('#register_cloeButton').prop('disabled'), true);
  s.writes[1][1]({type:'success'});
  loaded(s);
  assert.equal(s.$('#close_cash_counted').text(), '0.00');
  assert.equal(s.$('#close_cash_difference').text(), '-15.00');
  s.$('#register_close_reason').val('Zero confirmed');
  s.registers.registercloseFormSubmit();
  const close = JSON.parse(s.writes[2][0].data);
  assert.equal(close.cash_register_id, 'second');
  assert.deepEqual(close.reviewed_cash, {expected:15, counted:0});
  s.dom.window.close();
});

test('register report Today follows the outlet day across midnight, DST and branch changes', t => {
  const { dom, $ } = screen();
  t.after(() => dom.window.close());
  const w = dom.window;
  for (const script of ['moment.js', 'moment-timezone-with-data.min.js', 'daterangepicker.min.js']) {
    w.eval(read('frontend/static/script/js/' + script));
  }
  $('body').html(read('frontend/modules/registerReport.html'));
  const period = $('.view_register_report_daterange');
  const dashboard = read('frontend/static/script/js/modules/js/dashboard.js');
  const init = dashboard.slice(dashboard.indexOf('    datePicker: function'), dashboard.indexOf('    /*', dashboard.indexOf("        $('.report-period').each")));
  w.eval('PosnicPro.dashboard = {' + init + '};');
  let zone = 'America/New_York';
  w.PosnicPro.timeZone = () => zone;
  const check = (utc, date) => {
    w.moment.now = () => Date.parse(utc);
    w.PosnicPro.dashboard.datePicker();
    assert.equal(period.val(), date + ' 12:00 AM - ' + date + ' 11:59 PM');
    const picker = period.data('daterangepicker');
    assert.equal(picker.maxDate.format('YYYY/MM/DD'), date);
    return picker;
  };
  check('2026-12-26T02:16:06Z', '2026/12/25');
  check('2026-12-26T05:00:00Z', '2026/12/26');
  check('2026-11-01T06:30:00Z', '2026/11/01');
  check('2026-03-08T07:30:00Z', '2026/03/08');
  const picker = check('2026-03-09T03:59:00Z', '2026/03/08');
  assert.equal(picker.ranges.Yesterday[0].format('YYYY/MM/DD'), '2026/03/07');
  zone = 'Asia/Kolkata';
  check('2026-03-09T03:59:00Z', '2026/03/09');
});

test('visible report CSV includes signed cash variance, distinct card and unknown counts', async () => {
  const s = screen();
  const { $, dom } = s;
  const w = dom.window;
  w.eval(read('frontend/static/script/js/jquery.number.min.js'));
  const app = w.PosnicPro;
  const core = read('frontend/static/script/js/core/PosnicPro.js');
  const report = read('frontend/static/script/js/modules/js/report_registers.js');
  $('body').html(read('frontend/modules/registerReport.html'));
  // jsdom has no viewport. Supply layout only for the active report table.
  Object.defineProperty($('#view_registerreport')[0], 'offsetWidth', { value: 800 });
  $('#register_report_value').html('<option data-register-id="till" value="till">Test</option>');
  $('.view_register_report_daterange').val('a-b');
  $.fn.select2 = () => [{ element: $('#register_report_value option')[0] }];
  w.eval('Object.assign(PosnicPro, {' +
    core.slice(core.indexOf('    appendReportTableBody: function'), core.indexOf('    appendViewDataTableBody: function')) +
    core.slice(core.indexOf('    reportExport: {'), core.indexOf('    reportPages: [')) + '});');
  w.eval(report.slice(0, report.indexOf('PosnicPro.registerproductreport = {')));
  app.paging = () => {};
  app.convertDate = () => 'Today';
  s.storage.set('currencySign', 'INR');
  w.Blob = Blob;
  let file;
  app.reportExport._download = blob => { file = blob; };
  app.registerreport.registerreportTable();
  const row = {id:'one', register_name:'Test', opening_float:100, register_amount:138,
    counted_cash:136.5, difference:-1.5, digits:2, tenders:[{method:'card',expected:30}]};
  respond(s, { list:[row, {...row, id:'two', counted_cash:null, difference:null, tenders:[]},
    {...row, id:'three', currencyCode:'KWD', digits:3, register_amount:140.125, counted_cash:138.625}],
    total:3, total_pages:1, current_page:1, per_page:5, data:[] });
  app.reportExport.csv('#registerreport_new', {filename:'test'});
  const lines = (await file.text()).split(/\r?\n/).filter(line => line.includes(','));
  assert.match(lines[0], /Counted,Difference,Card/i);
  assert.match(lines[1], /INR 138\.00,INR 136\.50,INR -1\.50,INR 30\.00$/);
  assert.match(lines[2], /INR 138\.00,—,—,—$/);
  assert.match(lines[3], /KWD 140\.125,KWD 138\.625,KWD -1\.500,KWD 30\.000$/);
  dom.window.close();
});

test('register and general share the heading tools without duplicating or stealing controls', async t => {
  const s = screen();
  const w = s.dom.window;
  t.after(() => w.close());
  const $ = s.$;
  $('body').append('<div id="sales_new" style="display:none"><div class="sale-header-time"></div></div>' +
    '<div id="sales" style="display:none"><div class="sales-history-tools"></div></div>' +
    '<button id="ai-assist-launch"></button><div id="elsewhere"></div>');
  const sales = read('frontend/static/script/js/modules/js/sales.js');
  const start = sales.indexOf('// The bottom corner belongs');
  assert.ok(start > 0);
  const settle = () => new Promise(resolve => w.setTimeout(resolve, 10));
  $('#settings').show();
  w.eval(sales.slice(start));
  // The tools are installed by a jQuery ready handler. Wait behind that
  // handler instead of racing DOMContentLoaded on a busy test machine.
  await new Promise(resolve => $(() => resolve()));
  await settle();
  const tools = '#settings .settings-heading-tools';
  const ai = $('#ai-assist-launch')[0];
  assert.equal($(tools).find('#ai-assist-launch')[0],ai);
  $('#v-pills-general').removeClass('active');
  $('#v-pills-cashregister').addClass('active');
  const desktop = $('<button id="posnic-desktop-fab"></button>').appendTo('body')[0];
  await settle();
  assert.deepEqual(Array.from($(tools).children()),[ai,desktop]);
  $('#v-pills-cashregister').removeClass('active');
  await settle();
  assert.equal(desktop.parentNode,w.document.body);
  $('#elsewhere').append(ai);
  $('#v-pills-cashregister').addClass('active');
  await settle();
  assert.equal(ai.parentNode.id,'elsewhere');
  assert.equal(desktop.parentNode,$(tools)[0]);
  $('#settings').hide();
  $('#sales_new').show();
  await settle();
  assert.equal(desktop.parentNode,$('.sale-header-time')[0]);
  assert.equal($('#posnic-desktop-fab').length,1);
});

test('a lost cash reply waits for the matching entry and a read retry never resends cash', t => {
  const s = screen(true);
  t.after(() => s.dom.window.close());
  const $ = s.$;
  s.storage.set('cash_register_id','session');
  s.storage.set('branch_id_set','branch');
  s.registers.cashReportRegister('till');
  respond(s,data());
  loaded(s);
  $.expr.pseudos.visible = el => ['hide_show_cashbutton','cash_button_Incheck'].includes(el.id);
  $('#cash_button_in').trigger('click');
  $('#cash_button_amount').val('5');
  $('#cash_button_note').val('Change');
  const submit = () => s.registers.registerInOutSubmit();
  submit();
  submit();
  assert.equal(s.writes.length,1);
  assert.equal($('#cash_button_amount').prop('readOnly'),true);
  const id = JSON.parse(s.writes[0][0].data).movement_id;
  s.writes[0][2]({status:0});
  s.requests.at(-1).failure({status:503});
  assert.doesNotMatch($('.register-load-error').text(),/No changes were made/);
  $('.register-load-error button').trigger('click');
  respond(s,data({cashInOutDetail:[{movement_id:'other',cashin_amount:5}]}));
  loaded(s);
  assert.equal(s.writes.length,1);
  assert.equal($('#cash_button_amount').val(),'5');
  assert.equal($('#cash_button_note').val(),'Change');
  assert.equal($('#cash-movement-status').attr('role'),'alert');
  submit();
  assert.equal(JSON.parse(s.writes[1][0].data).movement_id,id);
  s.writes[1][2]({status:0});
  respond(s,data({cashInOutDetail:[{movement_id:id,cashin_amount:5}]}));
  loaded(s);
  assert.equal($('#cash-movement-status').attr('role'),'status');
  assert.equal($('#cash_button_note').val(),'');
  assert.equal($('#cash_button_in .movement-check').length,1);
  assert.equal(s.writes.length,2);
  $('#cash_button_in').trigger('click');
  $('#cash_button_amount').val('5');
  $('#cash_button_note').val('Change');
  submit();
  assert.notEqual(JSON.parse(s.writes[2][0].data).movement_id,id);
  s.writes[2][2]({status:409,responseJSON:{message:'Rejected'}});
  respond(s,data());
  assert.equal($('#cash-movement-status').text(),'Rejected');
  assert.equal($('#cash_button_amount').val(),'5');
  s.registers.cashReportRegister('another');
  respond(s,data({_id:'replacement'}));
  assert.equal($('#cash_button_amount').val(),'');
  assert.equal($('#cash-movement-status').length,0);
});

test('cash permissions leave history readable and discard an inaccessible draft', t => {
  const s = screen(true);
  const w = s.dom.window;
  t.after(() => w.close());
  let allowed = true;
  w.PosnicPro.posCan = action => action === 'cash_in_out' && allowed;
  s.storage.set('cash_register_id','session');
  const render = () => {
    s.registers.cashReportRegister('till');
    respond(s, data({cashInOutDetail: [
      {cashin_amount:5}, {cashout_amount:5,reversal_of:0,reason:'Correction'}, {cashin_amount:7}
    ]}));
    loaded(s);
  };
  render();
  assert.equal(s.$('.delete-cashinout-btn').length,1);
  s.$('#cash_button_in').trigger('click');
  s.$('#cash_button_note').val('Draft');
  allowed = false;
  s.$('.delete-cashinout-btn').trigger('click');
  assert.equal(s.$('#confirm_delete_cashinout').data('session'),undefined);
  s.$('#confirm_delete_cashinout').data('session','session');
  s.$('#cash_reversal_reason').val('Correction');
  s.$('#confirm_delete_cashinout').trigger('click');
  assert.equal(s.writes.length,0);
  render();
  assert.equal(s.$('.buttoncashed').prop('hidden'),true);
  assert.equal(s.$('#cash_button_note').val(),'');
  assert.equal(s.$('.delete-cashinout-btn').length,0);
  assert.equal(s.$('.cashinout-row').length,3);
  assert.equal(s.$('.cashinout-row td[title="Correction"]').length,2);
  assert.notEqual(s.$('.cashinout-row td[title="Correction"]').css('display'),'none');
  assert.match(s.$('.cash_Intable').text(),/7\.00/);
  allowed = true;
  render();
  assert.equal(s.$('.buttoncashed').prop('hidden'),false);
  assert.equal(s.$('.delete-cashinout-btn').length,1);
});

test('movement rows distinguish equal amounts and show a safe linked correction', t => {
  const s = screen();
  t.after(() => s.dom.window.close());
  s.registers.cashReportRegister('till');
  const label = 'Change <b>desk</b> · 交接';
  const reason = 'Counted twice <i>float</i>';
  respond(s, data({currencyCode:'INR',cashInOutDetail:[
    {cashin_amount:5,cashin_description:'Change'},
    {cashin_amount:5,cashin_description:label},
    {cashout_amount:5,reversal_of:1,reason},
    {cashin_amount:5,cashin_description:'Counter B'}
  ]}));
  loaded(s);
  const incoming = s.$('.cash_Intable tr');
  assert.equal(incoming.length,3);
  assert.equal(incoming.eq(1).find('.movement-note').text(),label);
  assert.equal(incoming.eq(1).find('button').length,0);
  assert.equal(incoming.eq(1).find('.register-reversed').text(),'Reversed');
  assert.equal(s.$('.cash_Outtable .movement-note').text(),reason);
  assert.match(s.$('.cash_Outtable .register-reversed').text(),/#2/);
  assert.equal(s.$('.movement-note b,.movement-note i').length,0);
  assert.match(incoming.eq(0).find('button').attr('aria-label'),/#1.*INR 5.00.*Change/);
  assert.match(incoming.eq(2).find('button').attr('aria-label'),/#4.*INR 5.00.*Counter B/);
});

test('refused correction restores only a matching movement draft for the same cashier', t => {
  const s = screen(true);
  t.after(() => s.dom.window.close());
  s.storage.set('cash_register_id','session');
  s.storage.set('userid','one');
  const render = (id, movement) => {
    s.registers.cashReportRegister('till', movement);
    respond(s, data({cashInOutDetail:[{cashin_amount:5,movement_id:id}]}));
    loaded(s);
    return s.$('.delete-cashinout-btn');
  };
  render('a');
  const movement = {owner:s.$('#hide_show_cashbutton').data('movementOwner'), id:'a', type:'in',
    reversal:0, reason:'Extra float', refusal:'Check <em>entry</em>'};
  const same = render('a',movement);
  assert.equal(same.data('reasonDraft'),'Extra float');
  assert.equal(same.attr('aria-describedby'),'cash-movement-status');
  assert.equal(s.$('#cash-movement-status').text(),movement.refusal);
  assert.equal(s.$('#cash-movement-status em').length,0);
  assert.equal(render('b',movement).data('reasonDraft'),undefined);
  s.storage.set('userid','two');
  assert.equal(render('a',movement).data('reasonDraft'),undefined);
  assert.equal(s.$('#cash-movement-status').length,0);
  assert.equal(s.writes.length,0);
});

test('carried totals are visible without attributing them to the cashier or offering reversal', () => {
  const s = screen();
  s.registers.cashReportRegister('till');
  respond(s, data({cashInOutDetail: [
    {legacy_summary:true, cashin_amount:'15.75', cashout_amount:4.25},
    {cashout_amount:10}
  ]}));
  loaded(s);
  const rows = s.$('.cashinout-row');
  assert.equal(rows.length, 3);
  assert.match(rows.eq(0).text(), /15\.75/);
  assert.match(rows.eq(1).text(), /4\.25/);
  assert.doesNotMatch(rows.slice(0,2).text(), /Test owner/);
  assert.equal(rows.find('.delete-cashinout-btn').length, 1);
  assert.equal(rows.find('.delete-cashinout-btn').closest('tr').attr('data-index'), '1');
  s.dom.window.close();
});

test('register history defaults to the active physical till and rejects stale outlet IDs', () => {
  const { $, dom, requests, storage } = screen();
  const w = dom.window;
  const app = w.PosnicPro;
  $('body').html(read('frontend/modules/registerReport.html'));
  const source = read('frontend/static/script/js/modules/js/report_registers.js');
  w.eval(source.slice(0, source.indexOf('$(document).ready')));
  const selected = [];
  app.registerreport.registerreportTable = () => selected.push($('#register_report_value').val());
  storage.set('branch_id_set', 'one');
  storage.set('RegisterId', '701');
  storage.set('register_id', '703');
  storage.set('cash_register_id', 'shift');
  const list = ids => ids.map(id => ({ register_id: id, register_name: 'Till ' + id }));
  app.registerroot.registerLoad();
  requests[0].success({ type: 'success', data: list(['701', '702', '703']) });
  assert.deepEqual(selected, ['703']);
  storage.set('branch_id_set', 'two');
  app.registerroot.registerLoad();
  requests[1].success({ type: 'success', data: list(['801', '802']) });
  assert.deepEqual(selected, ['703', '801']);
  assert.equal(storage.get('register_id'), '703');
  dom.window.close();
});

test('report picker rejects late outlet loads and retries without showing another till', () => {
  const s = screen();
  const { $, dom, requests, storage } = s;
  const w = dom.window;
  const app = w.PosnicPro;
  $('body').html(read('frontend/modules/registerReport.html'));
  const source = read('frontend/static/script/js/modules/js/report_registers.js');
  w.eval(source.slice(0, source.indexOf('$(document).ready')));
  let loads = 0;
  app.registerreport.registerreportTable = () => { loads++; };
  app.registerproductreport.registerproductreportTable = () => assert.fail('hidden summary requested');
  storage.set('branch_id_set', 'one');
  app.registerroot.registerLoad();
  storage.set('branch_id_set', 'two');
  app.registerroot.registerLoad();
  assert.equal(requests[1].params.data.branch, 'two');
  const response = name => ({ type: 'success', data: [{ register_id: name, register_name: name }] });
  requests[1].success(response('QA <North>'));
  requests[0].success(response('Wrong'));
  assert.equal($('#register_report_value option').text(), 'QA <North>');
  assert.equal(loads, 1);
  app.registerroot.registerLoad();
  requests[2].failure({});
  assert.equal($('#register_report_value option').length, 0);
  $('.register-report-error button').first().trigger('click');
  assert.equal(requests.length, 4);
  requests[3].success({ type: 'success', data: [] });
  assert.equal(loads, 1);
  assert.equal($('.register-report-error').length, 0);
  dom.window.close();
});

test('a late summary cannot export or render after a branch change, even for the same register id', () => {
  const { $, dom, requests, storage } = screen();
  const w = dom.window;
  const app = w.PosnicPro;
  $('body').html(read('frontend/modules/registerReport.html'));
  const source = read('frontend/static/script/js/modules/js/report_registers.js');
  w.eval(source.slice(0, source.indexOf('$(document).ready')));
  // Some layouts omit the optional summary tab.
  $('#registerreport_new').append('<div class="loader-table-register"></div>');
  $('#register_report_value').append(new w.Option('Till', 'till', true, true));
  $('#register_report_value option').attr('data-register-id', 'till');
  $('.view_register_report_daterange').val('a-b');
  $.fn.select2 = () => [{ element: $('#register_report_value option')[0] }];
  storage.set('branch_id_set', 'one');
  app.registerproductreport.registerReportCsv();
  storage.set('branch_id_set', 'two');
  requests[0].success({ type: 'success', get data() { throw Error('stale response consumed'); } });
  assert.equal($('.loader-table-register .loadingSpinner').length, 0);
  app.registerproductreport.registerproductreportTable();
  requests[1].failure({});
  $('.loader-table-register .register-report-error button').trigger('click');
  assert.equal(requests.length, 3);
  requests[2].success({ type: 'success', data: { common_details: {} } });
  assert.equal($('.loader-table-register .register-report-error,.loader-table-register .loadingSpinner').length, 0);
  dom.window.close();
});

test('the report register search browses 12 tills and supports partial search, arrows, Enter and Escape', () => {
  const { $, dom, requests, storage } = screen();
  const w = dom.window;
  const app = w.PosnicPro;
  $('body').html(read('frontend/modules/registerReport.html'));
  w.eval(read('frontend/static/script/js/plugins/select2/select2.min.js'));
  const source = read('frontend/static/script/js/modules/js/report_registers.js');
  w.eval(source.slice(0, source.indexOf('$(document).ready')));
  app.registerreport.registerreportTable = () => {};
  const panel = $('<dialog open class="lf-report-dialog">').appendTo('body');
  const fields = $('<div class="lf-dialog-fields">').appendTo(panel);
  const label = $('<label for="register_report_value">Select Register</label>').appendTo(fields);
  app.i18n.t = (key, fallback) => key === 'lang_select_register' ? 'اختر الصندوق' : fallback;
  const picker = $('#register_report_value').appendTo(fields).select2({ width: '100%', dropdownParent: panel });
  $('<footer>').appendTo(panel);
  const css = read('frontend/static/style/css/custom.css');
  $('<style>').text(css.slice(css.indexOf('.lf-report-dialog .lf-entity'), css.indexOf('@container', css.indexOf('.lf-report-dialog .lf-entity')))).appendTo('head');
  storage.set('branch_id_set', 'QA');
  storage.set('RegisterId', '3');
  app.registerroot.registerLoad();
  requests[0].success({ type: 'success', data: Array.from({ length: 12 }, (_, i) =>
    ({ register_id: String(i + 1), register_name: 'Counter ' + (i + 1) + ' QA' })) });
  assert.equal(label.text(), 'اختر الصندوق');
  assert.equal(picker.attr('aria-label'), label.text());
  assert.equal(picker.val(), '3');
  const open = () => { $('.select2-selection').trigger($.Event('mousedown', { which: 1 })); };
  const key = which => $('.select2-search__field').trigger($.Event('keydown', { which, keyCode: which }));
  const options = () => $('.select2-results__option[aria-selected]');
  open();
  assert.equal(options().length, 12);
  // The native modal clips a floating menu beyond its bottom edge.
  const menu = panel.children('.select2-container--open');
  assert.equal(menu.length, 1);
  assert.equal(menu.css('position'), 'static');
  assert.equal(menu.find('.select2-dropdown').css('position'), 'static');
  assert.equal(panel.find('footer').css('order'), '1');
  $('.select2-search__field').val('TER 1').trigger('input');
  assert.equal(options().length, 4);
  key(40);
  key(27);
  assert.equal(picker.val(), '3');
  open();
  assert.equal(w.document.activeElement, panel.find('.select2-search__field')[0]);
  // Select2 schedules a second focus on the closed selection. It can run
  // after Escape, Enter and the first few characters of the next query.
  const field = panel.find('.select2-search__field')[0];
  $(field).val('ter ').trigger('input');
  const selection = picker.next('.select2').find('.select2-selection')[0];
  selection.focus();
  assert.equal(w.document.activeElement, field);
  assert.equal(field.value, 'ter ');
  // Touch keyboards and paste can insert an entire query without a keydown.
  $('.select2-search__field').val('ter 1').trigger('input');
  assert.equal(options().length, 4);
  key(40);
  key(13);
  assert.equal(picker.val(), '10');
  assert.equal(w.document.activeElement, selection);
  open();
  options().last().trigger('mouseup');
  assert.equal(picker.val(), '12');
  dom.window.close();
});

test('worksheet removal locks close and resubmission, recovers on failure and ignores stale callbacks', () => {
  const s = screen(true);
  const { $, registers: reg, writes } = s;
  const alerts = [];
  s.dom.window.PosnicPro.alert = (...args) => alerts.push(args);
  $('body').append($(read('frontend/modules/register_write.html')).filter('#delete_denomination_modal'));
  function load(count) {
    reg.cashReportRegister('till');
    respond(s, data({currencyCode:'INR',currencyDigits:2,
      cashDenomDetail:[{remove_id:'session',0:[{cash:'10',value:String(count)}]}]}));
    reg.checkDenominationAccess(15);
  }
  load(3);
  $('#register_render_amount input[data-face="10"]').val('4').trigger('input');
  reg.deleteCashcalculation();
  assert.equal($('#register_delete_amount').text(),'INR 30.00');
  reg.deleteDenominationConfirmed();
  reg.deleteDenominationConfirmed();
  reg.saveDenominationData();
  assert.equal(writes.length,1);
  assert.equal(writes[0][0].method,'DELETE');
  assert.deepEqual(JSON.parse(writes[0][0].data),{id:'session'});
  assert.equal($('#register_cloeButton').prop('disabled'),true);
  writes[0][2]({responseText:'offline'});
  assert.equal(alerts.length,1);
  assert.equal($('#denomTotal').text(),'40.00');
  assert.equal($('#register_delete_confirm').prop('disabled'),false);
  assert.equal($('#register_cloeButton').prop('disabled'),false);
  reg.deleteDenominationConfirmed();
  assert.equal(writes.length,2);
  load(7);
  writes[1][1]({type:'success'});
  reg.deleteDenominationConfirmed();
  assert.equal(writes.length,2);
  assert.equal(alerts.length,1);
  assert.equal($('#denomTotal').text(),'70.00');
  s.dom.window.close();
});
