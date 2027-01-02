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
  const dom = new JSDOM(read('frontend/modules/settings_write.html'), { runScripts: 'outside-only' });
  const w = dom.window;
  w.eval(read('frontend/static/script/js/jquery.min.js'));
  const $ = w.jQuery;
  // Rendering plugins unrelated to request lifecycle; jQuery and settings DOM are real.
  $.fn.editable = function () { return this; };
  $.fn.number = function (value) { return this.text(Number(value).toFixed(2)); };
  const requests = [], writes = [], storage = new Map();
  w.console.log = () => {};
  w.console.error = () => {};
  w.PosnicPro = { local: { get: k => storage.get(k), set: (k,v) => storage.set(k,v) },
    get: (params, success, failure) => requests.push({ params, success, failure }),
    request: (...args) => writes.push(args), i18n: { t: (k, fallback) => fallback } };
  const method = source.slice(source.indexOf('    cashReportRegister: function'), source.indexOf('    viewDenomination: function'));
  w.eval('PosnicPro.registers = {' + method + '};');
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
test('invoice collections reconcile as receipts without counting another sale', () => {
  const s = screen();
  s.registers.cashReportRegister('till');
  respond(s, data({opening_float:100,invoice_collections:[{amount:15},{amount:'35'}],paymentTally:{Cash:115,Card:35}}));
  loaded(s);
  assert.equal(s.$('#register_total_sales').text(),'0.00');
  assert.equal(s.$('#payment_receive').text(),'50.00');
  assert.equal(s.$('#net_receipt').text(),'50.00');
  s.dom.window.close();
});

test('invoice counter preserves the same payment and session for a retry only', () => {
  const s = screen(), w = s.dom.window;
  const invoice = read('frontend/static/script/js/modules/js/invoices.js');
  s.$('body').append(read('frontend/modules/invoices.html'));
  w.PosnicPro.post = (...args) => s.writes.push(args);
  w.PosnicPro.alert = () => {};
  w.eval('PosnicPro.invoices = {' + invoice.slice(invoice.indexOf('    payOpen: function'),invoice.indexOf('    /* From the quote page:')) + '};');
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
  assert.deepEqual(JSON.parse(s.writes[1][0].data),body);
  s.writes[1][2]({responseText:''});
  ui.payOpen();
  ui.payConfirm();
  const next = JSON.parse(s.writes[2][0].data);
  assert.notEqual(next.request_id,body.request_id);
  assert.equal(next.register_id,'drawer-B');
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
  w.eval('PosnicPro.registerreport = {' + report.slice(report.indexOf('    historyCurrency:'),report.indexOf('    reportError:')) + '};');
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

test('cash submission ignores double clicks and retains its ID until the till confirms', t => {
  const s = screen(true);
  const { $, dom, writes, registers } = s;
  t.after(() => dom.window.close());
  const alerts = [];
  dom.window.PosnicPro.alert = (type, message) => alerts.push({ type, message });
  registers.cashReportRegister('till');
  respond(s, data({_id:'drawer-one'}));
  Object.defineProperty($('#cash_button_Incheck')[0], 'offsetWidth', {value:40});
  $('#cash_button_amount').val('5.25');
  const button = $('#cash_button_Incheck');
  assert.match(button.attr('onclick'), /registerInOutSubmit/);
  const submit = () => registers.registerInOutSubmit();
  const key = n => JSON.parse(writes[n][0].data).movement_id;
  submit();
  submit();
  assert.equal(writes.length, 1);
  assert.equal(button.prop('disabled'), true);
  assert.match(key(0), /^[a-f0-9]{32}$/);
  writes[0][2]({ responseText: '' });
  assert.equal(alerts[0].type, 'error');
  assert.equal(button.prop('disabled'), false);
  respond(s, data({_id:'drawer-one'}));
  submit();
  assert.equal(key(1), key(0));
  writes[1][1]({ type: 'success', message: 'Saved' });
  respond(s, data({_id:'drawer-one'}));
  assert.equal($('#cash_button_amount').val(), '');
  $('#cash_button_amount').val('5.25');
  submit();
  assert.notEqual(key(2), key(1));
});

test('register counts use drawer precision and distinguish an uncounted drawer from zero', () => {
  for (const [currencyDigits,expected,value,variance] of [[3,138.005,136.5,'-1.505'],[0,100,0,'-100'],[2,138,136.5,'-1.50']]) {
    const s = screen();
    try {
      s.registers.cashReportRegister('till');
      respond(s,data({currencyDigits,paymentTally:{Cash:expected,Card:30},countedAmount:[{paymenttype:'cash',value}]}));
      loaded(s);
      assert.equal(s.$('#expected_cash_amount').text(),expected.toFixed(currencyDigits));
      assert.equal(s.$('#counted_cash_amount').text(),value.toFixed(currencyDigits));
      assert.equal(s.$('#diffrent_cash_amount').text(),variance);
      assert.equal(s.$('#diffrent_card_amount').text(),'—');
    } finally { s.dom.window.close(); }
  }
});

test('close waits for a confirmed count and ignores a late response after switching tills', () => {
  const s = screen();
  const options = {};
  s.$.fn.editable = function(config) {
    if(typeof config === 'object') options[this.attr('id')] = config;
    return this;
  };
  try {
    s.registers.cashReportRegister('till');
    respond(s, data());
    options.counted_cash_amount.url({value:'15'});
    s.registers.registercloseFormSubmit();
    assert.equal(s.writes.length, 1);
    s.writes[0][1]({type:'success'});
    s.registers.registercloseFormSubmit();
    s.registers.registercloseFormSubmit();
    assert.equal(s.writes.length, 2);
    assert.deepEqual(JSON.parse(s.writes[1][0].data).reviewed_cash,{expected:15,counted:15});
    s.registers.cashReportRegister('other');
    respond(s,data({_id:'other-shift',register_id:'other'}));
    s.writes[1][1]({type:'success'});
    assert.equal(s.storage.get('cash_register_id'),'other-shift');
    loaded(s);
    s.storage.set('cash_register_id','different-tab');
    s.registers.registercloseFormSubmit();
    assert.equal(s.writes.length, 2);
  } finally {s.dom.window.close();}
});

test('lost count acknowledgement requires a fresh read before close', () => {
  const s = screen();
  let edit;
  s.$.fn.editable = function(config) {
    if(typeof config === 'object' && this.attr('id')==='counted_cash_amount') edit = config;
    return this;
  };
  try {
    s.registers.cashReportRegister('till');
    respond(s,data());
    assert.ok(edit.validate('1.002'));
    edit.url({value:'15'});
    s.writes[0][2]({status:0});
    failedCount();
    function failedCount() {
      assert.equal(s.registers.reportReady,false);
      assert.match(s.$('.register-load-error').text(),/Counted.*Check the register status/);
      assert.doesNotMatch(s.$('.register-load-error').text(),/No changes/);
      s.registers.registercloseFormSubmit();
      assert.equal(s.writes.length,1);
    }
    s.$('.register-load-error button').trigger('click');
    assert.equal(s.requests.length,2);
    respond(s,data({countedAmount:[{paymenttype:'cash',value:15}]}));
    loaded(s);
    assert.equal(s.$('#diffrent_cash_amount').text(),'0.00');
  } finally {s.dom.window.close();}
});

test('uncounted cash editor opens blank and accepts keyboard input inline', async () => {
  const s = screen(true);
  try {
    s.registers.cashReportRegister('till');
    respond(s,data());
    loaded(s);
    s.$('#counted_cash_amount').trigger('click');
    await new Promise(resolve => setTimeout(resolve, 50));
    const input = s.$('#payment_tally_tbody .editableform input');
    assert.equal(input.length,1);
    assert.equal(input.val(),'');
    assert.equal(input.attr('inputmode'),'decimal');
    input.val('0').trigger('input');
    s.$('#payment_tally_tbody .editable-submit').trigger('click');
    assert.equal(s.writes.length,1);
    assert.equal(Number(JSON.parse(s.writes[0][0].data).countedAmount),0);
    s.writes[0][1]({type:'success'});
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(s.$('#diffrent_cash_amount').text(),'-15.00');
  } finally {s.dom.window.close();}
});

test('cash difference requires a reason and approval follows the reviewed session', () => {
  const s = screen();
  const app = s.dom.window.PosnicPro;
  let approve;
  app.alert = () => {};
  app.posCan = () => false;
  app.requireManagerApproval = (action, context, accepted) => {
    assert.equal(action, 'register_close');
    approve = accepted;
  };
  try {
    s.registers.cashReportRegister('till');
    respond(s, data({ countedAmount: [{ paymenttype: 'cash', value: 0 }] }));
    s.registers.registercloseFormSubmit();
    assert.equal(s.writes.length, 0);
    assert.equal(approve, undefined);
    assert.equal(s.$('#register_close_reason').attr('aria-invalid'), 'true');
    s.$('#register_close_reason').val(' Recounted ');
    s.registers.registercloseFormSubmit();
    assert.equal(s.writes.length, 0);
    approve({ approval_token: 'synthetic' });
    const payload = JSON.parse(s.writes[0][0].data);
    assert.equal(payload.closing_reason, 'Recounted');
    assert.equal(payload.approval_token, 'synthetic');
    s.registers.cashReportRegister('other');
    respond(s, data({ _id: 'next', register_id: 'other' }));
    approve({ approval_token: 'old' });
    assert.equal(s.writes.length, 1);
    assert.equal(s.$('#register_close_reason').val(), '');
  } finally { s.dom.window.close(); }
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
  const row = {id:'one', register_name:'Test', currencyCode:'INR', opening_float:100, register_amount:138,
    counted_cash:136.5, difference:-1.5, digits:2, tenders:[{method:'card',expected:30}]};
  respond(s, { list:[row, {...row, id:'two', counted_cash:null, difference:null, tenders:[]},
    {...row, id:'three', currencyCode:'KWD', digits:3, register_amount:140.125, counted_cash:138.625},
    {...row, id:'four', currencyCode:''}],
    total:4, total_pages:1, current_page:1, per_page:5, data:[] });
  app.reportExport.csv('#registerreport_new', {filename:'test'});
  const lines = (await file.text()).split(/\r?\n/).filter(line => line.includes(','));
  assert.match(lines[0], /Counted,Difference,Card/i);
  assert.equal((lines[4].match(/Currency not recorded/g) || []).length, 1);
  assert.match(lines[4], /100\.00,138\.00,136\.50,-1\.50,30\.00$/);
  assert.equal($('#view_registerreport tbody tr:last a').text(), 'Test');
  assert.doesNotMatch(lines[4], /INR/);
  assert.match(lines[1], /INR 138\.00,INR 136\.50,INR -1\.50,INR 30\.00$/);
  assert.match(lines[2], /INR 138\.00,—,—,—$/);
  assert.match(lines[3], /KWD 140\.125,KWD 138\.625,KWD -1\.500,KWD 30\.000$/);
  dom.window.close();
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
  requests[2].failure({responseJSON:{data:{code:'REGISTER_CURRENCY_CONFLICT'}}});
  assert.match($('.loader-table-register [role=alert]').text(), /different or missing currency/);
  assert.equal($('.loader-table-register button').length, 0);
  app.registerproductreport.registerproductreportTable();
  requests[3].success({ type: 'success', data: { common_details: {} } });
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

test('cash correction stays bound to the displayed shift and reloads after a lost response', t => {
  const s = screen(true);
  t.after(() => s.dom.window.close());
  const { $, registers, dom, writes } = s;
  $('body').append(read('frontend/modules/register_write.html'));
  $.fn.modal = function () { return this; };
  const alerts = [];
  dom.window.PosnicPro.alert = type => alerts.push(type);
  registers.cashReportRegister('till');
  respond(s, data({ cashMovementRevision: 2, cashInOutDetail: [
    { cashin_amount: 1, cashout_amount: 0, legacy_summary: true },
    { cashin_amount: 0, cashout_amount: 3, movement_id: 'movement-test-123' }
  ] }));
  loaded(s);
  assert.equal($('.cash_Intable .delete-cashinout-btn').length, 0);
  const choose = () => $('.cash_Outtable .delete-cashinout-btn').first().trigger('click');
  const confirm = () => { $('#cash_reversal_reason').val('Wrong entry'); $('#confirm_delete_cashinout').trigger('click'); };
  choose();
  $('#reg_upd_id').val('other');
  confirm();
  assert.equal(writes.length, 0);
  $('#reg_upd_id').val('session');
  choose();
  confirm();
  confirm();
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(writes[0][0].data), {
    register_id: 'session', index: 1, movement_id: 'movement-test-123', movement_revision: 2, reason: 'Wrong entry', type: 'out'
  });
  writes[0][2]({ responseText: '' });
  assert.equal(alerts.at(-1), 'error');
  assert.equal(s.requests.length, 2);
  assert.equal(s.requests[1].params.data.id, 'till');
  respond(s, data({ cashMovementRevision: 3 }));
  loaded(s);
  assert.equal($('.delete-cashinout-btn').length, 0);
  confirm();
  assert.equal(writes.length, 1);
});

test('mixed cash reversal leaves only the other side available for correction', t => {
  const s = screen(true);
  t.after(() => s.dom.window.close());
  const { $, registers, writes } = s;
  $('body').append(read('frontend/modules/register_write.html'));
  $.fn.modal = function () { return this; };
  registers.cashReportRegister('till');
  respond(s, data({ cashInOutDetail: [
    { cashin_amount: 0.7, cashout_amount: 0.8, movement_id: 'mixed-entry-01' },
    { cashin_amount: 0, cashout_amount: 0.7, reversal_of: 0, reversal_type: 'in', reason: 'Duplicate' }
  ] }));
  loaded(s);
  assert.equal($('.delete-cashinout-btn').length, 1);
  $('.cash_Outtable .delete-cashinout-btn').trigger('click');
  $('#cash_reversal_reason').val('Duplicate payout');
  $('#confirm_delete_cashinout').trigger('click');
  assert.equal(writes.length, 1);
  const payload = JSON.parse(writes[0][0].data);
  assert.equal(payload.index, 0);
  assert.equal(payload.type, 'out');
});
