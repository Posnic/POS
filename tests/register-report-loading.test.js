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
  const close = source.slice(source.indexOf('    registercloseFormSubmit: function'), source.indexOf('    branchChangeCloseRegisterFormSubmit: function'));
  w.eval('Object.assign(PosnicPro.registers, {' + close + '});');
  Object.assign(w.PosnicPro.registers, { initRegisterDenominationButtons() {}, viewDenomination() {}, checkDenominationAccess() {} });
  if (realHelpers) {
    for (const file of ['bootstrap.min.js', 'jquery.number.min.js', 'plugins/bootstrap-xeditable/js/bootstrap-editable.min.js']) {
      w.eval(read('frontend/static/script/js/' + file));
    }
    w.PosnicPro.sales = {};
    const sales = read('frontend/static/script/js/modules/js/sales.js');
    w.eval(sales.slice(sales.indexOf('var POSNIC_DENOMINATION_SETS ='), sales.indexOf('/* A sale carries a register session')));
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

test('a missing count has no variance while an explicit zero records a shortage', () => {
  const s = screen(true);
  s.registers.cashReportRegister('till');
  respond(s, data({paymentTally:{Cash:145,Card:25},countedAmount:[{paymenttype:'card',value:'0'}]}));
  loaded(s);
  assert.equal(s.$('#counted_cash_amount').text(), '—');
  assert.equal(s.$('#diffrent_cash_amount').text(), '—');
  assert.equal(Number(s.$('#counted_card_amount').text()), 0);
  assert.equal(s.$('#diffrent_card_amount').text(), '-25.00');
  assert.equal(s.writes.length, 0);
  s.dom.window.close();
});

test('closing requires the same reviewed shift and passes the reviewed counts', () => {
  const s = screen(true);
  s.registers.cashReportRegister('till');
  respond(s, data({countedAmount:[{paymenttype:'Cash',value:'0'}]}));
  loaded(s);
  let warning;
  s.dom.window.PosnicPro.alert = (_, message) => { warning = message; };
  s.storage.set('cash_register_id','replacement');
  s.registers.registercloseFormSubmit();
  assert.match(warning,/register changed/i);
  assert.equal(s.writes.length,0);
  s.storage.set('cash_register_id','session');
  s.registers.registercloseFormSubmit();
  assert.deepEqual(JSON.parse(s.writes[0][0].data),{cash_register_id:'session',reviewed_counts:{cash:0}});
  s.dom.window.close();
});
