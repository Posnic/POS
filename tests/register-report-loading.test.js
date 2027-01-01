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

test('cash submission ignores double clicks and retains its ID until the till confirms', t => {
  const { $, dom, writes, registers } = screen(true);
  t.after(() => dom.window.close());
  const alerts = [];
  dom.window.PosnicPro.alert = (type, message) => alerts.push({ type, message });
  $('#reg_upd_id').val('drawer-one');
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
  submit();
  assert.equal(key(1), key(0));
  writes[1][1]({ type: 'success', message: 'Saved' });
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
    options.counted_cash_amount.success(null, '15');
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
    edit.success(null,'15');
    s.writes[0][2]({status:0});
    failedCount();
    function failedCount() {
      assert.equal(s.registers.reportReady,false);
      assert.match(s.$('.register-load-error').text(),/Count not confirmed/);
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
  const confirm = () => $('#confirm_delete_cashinout').trigger('click');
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
    register_id: 'session', index: 1, movement_id: 'movement-test-123', movement_revision: 2, type: 'out'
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
