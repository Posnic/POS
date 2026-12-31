'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

test('wallet close targets its own panel and a draft stays with one customer', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '../frontend', file), 'utf8');
  const dom = new JSDOM(read('modals/customer.html'), { runScripts: 'outside-only' });
  try {
    const w = dom.window;
    w.eval(read('static/script/js/jquery.min.js'));
    const $ = w.$;
    const src = read('static/script/js/modules/js/customers.js');
    const method = (name, next) => {
      const start = src.indexOf(name + ': function');
      const end = src.indexOf(next + ': function', start + 1);
      assert.ok(start >= 0 && end > start);
      return src.slice(start, end);
    };
    w.PosnicPro = { commonDate() {}, i18n: { t: (_, fallback) => fallback } };
    w.eval('PosnicPro.customers = {' + method('showTransaction', 'transaction') +
      method('transanctionClearForm', 'resetEditButton') + '};');
    const open = w.PosnicPro.customers.showTransaction;
    open('first');
    const close = $('#transaction_add_list_form button.infobar-settings-close');
    const panel = $('#infobar-settings-sidebar-' + close.data('id'));
    assert.ok(panel.hasClass('sidebarshow'));
    $('#transaction_amount').val('2');
    $('#transaction_notes').val('Deposit');
    const files = $('#transaction_image, #transaction_value_check, #get_transaction_image_value');
    assert.equal(files.length, 3);
    files.val('first.png');
    panel.removeClass('sidebarshow');
    $('#transactionSubmitForm').prop('disabled', true);
    open('first');
    assert.equal($('#transaction_amount').val(), '2');
    assert.equal($('#transactionSubmitForm').prop('disabled'), false);
    open('second');
    assert.equal($('#customerTransaction_id').val(), 'second');
    assert.equal(Number($('#transaction_amount').val()), 0);
    assert.equal($('#transaction_notes').val(), '');
    files.each((_, field) => assert.equal(field.value, ''));
  } finally {
    dom.window.close();
  }
});

test('switching customers ignores late report and receipt replies and respects hidden sections', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '../frontend/static/script/js', file), 'utf8');
  const dom = new JSDOM('<div id="c_doc_stats"></div><div id="c_doc_sales"></div>', { runScripts: 'outside-only' });
  try {
    const w = dom.window;
    w.eval(read('jquery.min.js'));
    const src = read('modules/js/customers.js');
    const start = src.indexOf('loadRecentSales: function');
    const end = src.indexOf('deleteAsk: function', start);
    assert.ok(start > 0 && end > start);
    const reads = [];
    w.PosnicPro = {
      local: { get: () => 'INR' },
      get: (params, success, failure) => reads.push({ params, success, failure }),
    };
    w.eval('PosnicPro.customers = {' + src.slice(start, end) + '};');
    const customers = w.PosnicPro.customers;
    customers._openDocId = 'first';
    customers.loadRecentSales('first', { partial_balance: true, credit_due: 0 });
    assert.equal(reads.length, 2);
    assert.equal(reads[1].params.data.customerLookup, 'first');
    assert.equal(w.$('#c_doc_stats').text(), '');
    customers._openDocId = 'second';
    customers.loadRecentSales('second', {
      credit_due: 5, can_view_recent_sales: false, can_view_sales_report: false,
    });
    assert.equal(reads.length, 2);
    for (const read of reads) {
      read.success({ data: { list: [{ sales_id: 'other', sales_payment: 90 }] } });
      read.failure();
    }
    assert.match(w.$('#c_doc_stats').text(), /5\.00/);
    assert.equal(w.$('#c_doc_sales').text(), '');
    const limited = { can_view_recent_sales: false, can_view_sales_report: false };
    customers.loadRecentSales('second', { ...limited, credit_due: 1.001, credit_currency: 'KWD', credit_digits: 3 });
    assert.match(w.$('#c_doc_stats').text(), /KWD\s1\.001/);
    customers.loadRecentSales('second', { ...limited, credit_due: null, credit_currency_review: true });
    assert.match(w.$('#c_doc_stats').text(), /Check currency/);
    assert.doesNotMatch(w.$('#c_doc_stats').text(), /KWD|INR|0\.00/);
    assert.equal(reads.length, 2);
  } finally {
    dom.window.close();
  }
});

test('a credit limit review stays with its customer and cannot resubmit on a lost reply', t => {
  const dom = new JSDOM('<div id="c_doc_stats"></div>', { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window, writes = [];
  const read = file => fs.readFileSync(path.join(__dirname, '../frontend/static/script/js', file), 'utf8');
  w.eval(read('jquery.min.js'));
  w.PosnicPro = { i18n: { t: (_, fallback) => fallback }, put: (...args) => writes.push(args) };
  w.eval(read('modules/js/customers.js'));
  const view = w.PosnicPro.customers;
  const review = { customer: 'one', branchName: 'A & B', code: 'USD', digits: 2, previous: 500 };
  view._openDocId = 'one';
  view.reviewLimit('one', review);
  const $ = w.$;
  assert.equal($('input').val(), '');
  $('form').trigger('submit');
  assert.equal(writes.length, 0);
  $('input').val('25.50');
  $('form').trigger('submit').trigger('submit');
  assert.equal(writes.length, 1);
  assert.deepEqual(JSON.parse(writes[0][0].data), { reviewed: review, amount: '25.50' });
  view._openDocId = 'two';
  $('details').remove();
  view.reviewLimit('two', { ...review, customer: 'two' });
  writes[0][1]({ type: 'success', data: { amount: 25.5, currencyCode: 'USD', currencyDigits: 2 } });
  assert.equal($('[role=status]').text(), '');
  $('input').val('15');
  $('form').trigger('submit');
  writes[1][2]();
  assert.match($('[role=status]').text(), /Reopen/);
  $('form').trigger('submit');
  assert.equal(writes.length, 2);
});

function delayedWallet(t) {
  const read = file => fs.readFileSync(path.join(__dirname, '../frontend', file), 'utf8');
  const dom = new JSDOM(read('modals/customer.html'), { runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const w = dom.window;
  w.eval(read('static/script/js/jquery.min.js'));
  const $ = w.$;
  for (const file of ['moment.js', 'moment-timezone-with-data.min.js']) w.eval(read('static/script/js/' + file));
  const requests = [];
  w.PosnicPro = {
    timeZone: () => 'Asia/Kathmandu',
    commonDate() {}, alert() {}, i18n: { t: (_, fallback) => fallback, code: () => 'en' },
    local: { get: () => 'branch' },
    getFormData: form => Object.fromEntries(form.serializeArray().map(x => [x.name, x.value])),
    request: (params, success, fail) => requests.push({ params, success, fail }),
    requestImage: (method, url, data, type, success) => requests.push({ params: { url }, success }),
  };
  const src = read('static/script/js/modules/js/customers.js');
  w.eval('PosnicPro.customers = {' + src.slice(src.indexOf('walletError: function'), src.indexOf('resetEditButton: function')) + '};');
  const customers = w.PosnicPro.customers;
  customers.showTransaction('first');
  $('#transaction_amount').val('2');
  w.eval('PosnicPro.transactiondetails = {' + src.slice(src.indexOf('entryDetails: function'), src.indexOf('previewWalletImage: function')) + '};');
  return { customers, $, requests, local: w.PosnicPro.local, app: w.PosnicPro };
}

test('an upload for the previous wallet cannot submit another customer’s draft', t => {
  const { customers, $, requests } = delayedWallet(t);
  customers.transactionImageFormSubmit();
  customers.showTransaction('second');
  $('#transaction_amount').val('7');
  requests[0].success({ type: 'success', data: 'first.png' });
  assert.equal(requests.length, 1);
  assert.equal($('#transaction_image').val(), '');
  assert.equal($('#transaction_amount').val(), '7');
});

test('a late save cannot reset another wallet or its attachment', t => {
  const { customers, $, requests } = delayedWallet(t);
  customers.transaction();
  customers.showTransaction('second');
  $('#transaction_amount').val('7');
  $('#transaction_value_check').val('second.png');
  requests[0].success({ type: 'success', data: 2 });
  assert.equal($('#transaction_amount').val(), '7');
  assert.equal($('#transaction_value_check').val(), 'second.png');
});

test('reopening while pending prevents a second submit and refusal preserves the draft', t => {
  const { customers, $, requests } = delayedWallet(t);
  customers.transaction();
  customers.showTransaction('first');
  customers.transaction();
  assert.equal(requests.length, 1);
  assert.equal($('#transactionSubmitForm').prop('disabled'), true);
  requests[0].fail({ responseJSON: { code: 'WALLET_HISTORY_MISMATCH' } });
  assert.equal($('#transactionSubmitForm').prop('disabled'), false);
  assert.equal($('#transaction_amount').val(), '2');
});

test('a successful upload posts the captured values once and clears its attachment', t => {
  const { customers, $, requests } = delayedWallet(t);
  $('#transaction_value_check').val('ticket.png');
  customers.transactionImageFormSubmit();
  $('#transaction_amount').val('9');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].params.url, 'customers/transaction');
  const payload = requests[0].params.data;
  assert.equal(payload.get('amount'), '2');
  assert.equal(payload.get('id'), 'first');
  assert.equal(payload.get('transaction_value_check'), 'ticket.png');
  assert.ok(payload.has('ImageTransaction'));
  requests[0].success({ type: 'success', data: 2 });
  assert.equal(requests.length, 1);
  assert.equal($('#transaction_value_check').val(), '');
  assert.equal($('#transactionSubmitForm').prop('disabled'), false);
  assert.equal($('#customerTransaction_id').val(), 'first');
});

test('leaving and returning to a wallet invalidates the former upload', t => {
  const { customers, $, requests } = delayedWallet(t);
  customers.transactionImageFormSubmit();
  customers.showTransaction('second');
  customers.showTransaction('first');
  requests[0].success({ type: 'success', data: 'previous.png' });
  assert.equal(requests.length, 1);
  assert.equal($('#transactionSubmitForm').prop('disabled'), false);
  assert.equal(Number($('#transaction_amount').val()), 0);
});

test('upload failure releases the original wallet without creating a transaction', t => {
  const { customers, $, requests } = delayedWallet(t);
  customers.transactionImageFormSubmit();
  requests[0].fail({ status: 503 });
  assert.equal(requests.length, 1);
  assert.equal($('#transaction_amount').val(), '2');
  assert.equal($('#transaction_amount').prop('disabled'), false);
  assert.equal($('#transactionSubmitForm').prop('disabled'), false);
});

test('a branch change ignores a former wallet reply even for the same customer ID', t => {
  const { customers, $, requests, local } = delayedWallet(t);
  customers.transactionImageFormSubmit();
  local.get = () => 'other-branch';
  customers.showTransaction('first');
  requests[0].success({ type: 'success', data: 'other-branch.png' });
  assert.equal(requests.length, 1);
  assert.equal($('#transaction_image').val(), '');
  assert.equal(Number($('#transaction_amount').val()), 0);
});

test('wallet attachment rejects unsupported formats and clears stale preview information', t => {
  const { $, requests } = delayedWallet(t);
  const input = $('#upload_file_transaction')[0];
  const w = input.ownerDocument.defaultView;
  const source = fs.readFileSync(path.join(__dirname, '../frontend/static/script/js/modules/js/customers.js'), 'utf8');
  const start = source.indexOf("$('#wallet-attach').on('click'");
  const end = source.indexOf('$(function ()', start);
  assert.ok(start > 0 && end > start);
  w.eval(source.slice(start, end));
  assert.equal(input.accept, '.jpg,.jpeg,.png');
  for (const [name, type, size] of [
    ['bad.gif', 'image/gif', 4], ['bad.bmp', 'image/bmp', 5],
    ['wrong.png', 'image/gif', 6], ['big.jpg', 'image/jpeg', 5242880],
  ]) {
    $('#transaction_value_check').val('last.jpg');
    $('#wallet-file-name').text('last.jpg');
    Object.defineProperty(input, 'files', { configurable: true, value: [{ name, type, size }] });
    $(input).trigger('change');
    assert.equal(input.value, '');
    assert.equal($('#transaction_value_check').val(), '');
    assert.equal($('#wallet-file-name').text(), '');
    assert.equal($('#transaction_image_upload').prop('hidden'), true);
    assert.equal(requests.length, 0);
  }
});

test('wallet uses the outlet minute on both JSON and image submissions', t => {
  const { customers, $, requests } = delayedWallet(t);
  $('#transaction_date').val('2026/01/15 12:15 AM');
  customers.transaction();
  assert.equal(JSON.parse(requests[0].params.data).date, '2026-01-14T18:30:00.000Z');
  requests[0].fail({ status: 503 });
  $('#transaction_date').val('2026/01/15 12:15 PM');
  customers.transactionImageFormSubmit();
  assert.equal(requests[1].params.data.get('date'), '2026-01-15T06:30:00.000Z');
});

test('wallet rejects skipped, repeated or invalid clock readings before a request', t => {
  const { customers, $, requests, app } = delayedWallet(t);
  app.timeZone = () => 'America/New_York';
  for (const stamp of ['2026/03/08 02:15 AM', '2026/11/01 01:30 AM', '2026/02/29 01:00 PM']) {
    $('#transaction_date').val(stamp);
    customers.transaction();
    assert.equal(requests.length, 0);
    assert.equal($('#transaction_amount').val(), '2');
    assert.equal($('#wallet-entry-warning').prop('hidden'), false);
  }
  $('#transaction_date').val('2026/03/08 3:15 AM');
  customers.transaction();
  assert.equal(JSON.parse(requests[0].params.data).date, '2026-03-08T07:15:00.000Z');
});

test('wallet displays the entry date, respects numeric order and exports each repeated hour with its offset', t => {
  const { customers, app } = delayedWallet(t);
  const row = { date: '2026-01-14T18:30:00.000Z', updated_date: '2026-02-01T00:00:00Z' };
  app.local.get = key => key === 'dateformatset' ? 'dd/mm/yyyy' : 'disable';
  assert.equal(customers.walletDate(row), '15/01/2026');
  app.i18n.code = () => 'ar';
  app.local.get = () => 'enable';
  assert.doesNotMatch(customers.walletDate(row), /Thu|Jan|AM/);
  assert.ok(customers.walletDate(row).includes('\u00a0'));
  app.i18n.code = () => 'en';
  assert.match(customers.walletDate(row), /12:15\u00a0AM$/);
  assert.equal(customers.walletDate(row, true), '2026-01-15 00:15 +05:45');
  app.timeZone = () => 'America/New_York';
  assert.equal(customers.walletDate({ date: '2026-11-01T05:30:00Z' }, true), '2026-11-01 01:30 -04:00');
  assert.equal(customers.walletDate({ date: '2026-11-01T06:30:00Z' }, true), '2026-11-01 01:30 -05:00');
});

test('wallet differentiates a standalone debit and a linked sale in reports', t => {
  const { app } = delayedWallet(t);
  const info = app.transactiondetails.entryDetails;
  assert.equal(info({ type: 'out', sale_id: '' }).label, 'Debit');
  assert.equal(info({ type: 'out', sale_id: 'bill' }).label, 'Sale - Debit');
  assert.equal(info({ type: 'in', pending: 5 }).standalone, false);
  assert.equal(info({ type: 'in' }).label, 'Credit');
});

test('wallet review distinguishes unknown units from precision conflicts and clears old warnings', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '../frontend', file), 'utf8');
  const dom = new JSDOM(read('modals/customer.html'), { runScripts: 'outside-only' });
  try {
    const w = dom.window;
    w.eval(read('static/script/js/jquery.min.js'));
    const $ = w.$;
    const src = read('static/script/js/modules/js/customers.js');
    const start = src.indexOf('transactiondetailsTable: function');
    const end = src.indexOf('transactiondetailsreportexport: function', start);
    assert.ok(start > 0 && end > start);
    const requests = [];
    w.currentHash = 'customerreport/first';
    w.PosnicPro = {
      local: { get: () => 'outlet' },
      i18n: { t: (key, fallback) => key === 'lang_about_unavailable' ? 'غير متاح' : fallback },
      appendReportTableBody() {},
      get: (options, success, fail) => requests.push({ options, success, fail }),
    };
    w.eval('PosnicPro.transactiondetails = {' + src.slice(start, end) + '};');
    const readHistory = w.PosnicPro.transactiondetails.transactiondetailsTable;
    // Older servers may still return only the rows counted when the report opened.
    w.PosnicPro.JSONToCSVConvertor = () => assert.fail('Incomplete CSV must not download');
    for (const total of [0, 2]) {
      $('#view_transactiondetails').data('total', 1);
      readHistory('transactionreportexport');
      const job = requests.shift();
      assert.equal(job.options.data.history, 'csv');
      assert.equal(job.options.data.invoices, '1');
      job.success({ type: 'success', data: { table: { data: { total, list: total ? [{}] : [] } } } });
      assert.equal($('#history-retry').prop('hidden'), false);
    }
    const values = () => Array.from($('#history-mismatch .wallet-unit-warning bdi[dir="ltr"]'), el => el.textContent);
    const conflict = (code, digits) => ({
      code: 'WALLET_UNIT_CONFLICT',
      data: { walletCurrencyConflict: { entry: { code, digits }, outlet: { code: 'INR', digits: 2 } } },
    });
    readHistory();
    requests.shift().fail({ responseJSON: conflict(null, null) });
    assert.deepEqual(values(), ['غير متاح', 'INR']);
    assert.ok($('#customer_transaction dl').hasClass('d-none'));
    assert.equal($('#history-retry').prop('hidden'), false);
    assert.equal($('[data-id="transactionreportexport"]').prop('hidden'), true);
    readHistory();
    readHistory();
    requests.pop().success(conflict('INR', 3));
    requests.shift().success(conflict('USD', 2));
    assert.deepEqual(values(), ['INR #.000', 'INR #.00']);
    readHistory();
    assert.deepEqual(values(), []);
    assert.equal($('#customer_transaction dl').hasClass('d-none'), false);
    requests.shift().success(conflict('USD', 2));
    assert.deepEqual(values(), ['USD', 'INR']);
    assert.equal($('.wallet-review').length, 0);
    readHistory();
    const known = conflict('USD', 2);
    known.data.walletCurrencyConflict.canCompare = true;
    requests.shift().fail({ responseJSON: known });
    assert.equal(requests.length, 0);
    const compare = $('button.wallet-review');
    const panel = $('#wallet-review-rows');
    const quote = { data: { reference: { from: 'USD', to: 'INR', rate: 80, date: '2026-06-19' } } };
    compare.trigger('click');
    requests.shift().success(quote);
    assert.match(panel.text(), /1 USD ≈ 80 INR/);
    assert.equal(panel.find('time').attr('datetime'), '2026-06-19');
    panel.trigger($.Event('keydown', { key: 'Escape' }));
    assert.equal(w.document.activeElement, compare[0]);
    compare.trigger('click');
    compare.trigger('click');
    requests.shift().success(quote);
    assert.equal(panel.text(), '');
    compare.trigger('click');
    requests.shift().success({ data: { reference: null } });
    assert.doesNotMatch(panel.text(), /≈/);
    w.PosnicPro.customers = { walletDate: () => '01/01/2026' };
    w.PosnicPro.i18n.code = () => 'en_US';
    readHistory();
    const held = conflict(null, null);
    held.data.walletCurrencyConflict.canReview = true;
    requests.shift().fail({ responseJSON: held });
    const open = $('button.wallet-review');
    const rows = $('#wallet-review-rows');
    open.trigger('click');
    assert.equal(open.attr('aria-expanded'), 'true');
    const first = { data: { entries: [{ type: 'in', amount: 1234.5678 }], more: true, page: 1 } };
    requests.shift().success(first);
    assert.equal(rows.find('td:last').text(), '1,234.5678');
    assert.equal(rows.find('td:eq(1)').text(), 'Credit');
    assert.equal(rows.find('button:first').prop('disabled'), true);
    rows.find('button:last').trigger('click');
    requests.shift().fail({ status: 503 });
    assert.equal(rows.find('tbody').length, 0);
    const retry = rows.find('button');
    assert.match(retry.text(), /Retry.*Page 2/);
    assert.equal(w.document.activeElement, retry[0]);
    retry.trigger('click');
    retry.trigger('click');
    assert.equal(requests.length, 1);
    const response = requests.shift();
    assert.equal(response.options.data.page, 2);
    assert.equal(response.options.data.history, 'review');
    assert.equal(response.options.data.customer_id, 'first');
    assert.equal(response.options.data.branch[0], 'outlet');
    response.success({ data: { entries: [{ type: 'out', amount: 2 }], page: 2, more: false } });
    assert.equal(rows.find('td:eq(1)').text(), 'Debit');
    assert.equal(rows.find('button:last').prop('disabled'), true);
    rows.find('button:first').trigger('click');
    rows.find('[role="status"]').trigger($.Event('keydown', { key: 'Escape' }));
    requests.shift().success(first);
    assert.equal(rows.text(), '');
    assert.equal(rows.prop('hidden'), true);
    assert.equal(w.document.activeElement, open[0]);
    open.trigger('click');
    requests.shift().fail({});
    assert.match(rows.text(), /Retry/);
    for (const status of [403, 409]) {
      open.trigger('click');
      open.trigger('click');
      requests.shift().fail({ status });
      assert.equal(rows.find('button').length, 0);
      assert.equal(rows.find('td').length, 0);
    }
    open.trigger('click');
    open.trigger('click');
    readHistory();
    requests.shift().success(first);
    assert.equal($('.wallet-review').length, 0);

  } finally {
    dom.window.close();
  }
});

test('customer Details shows only the current authorized wallet amount with its original precision', () => {
  const read = file => fs.readFileSync(path.join(__dirname, '../frontend', file), 'utf8');
  const dom = new JSDOM(read('modals/customer.html'), { runScripts: 'outside-only' });
  try {
    const w = dom.window;
    w.eval(read('static/script/js/jquery.min.js'));
    const $ = w.$;
    const src = read('static/script/js/modules/js/customers.js');
    const calls = [];
    let branch = 'one';
    w.currentHash = 'customers/view';
    w.PosnicPro = {
      local: { get: () => branch }, i18n: { code: () => 'de_DE', t: (_, fallback) => fallback },
      get: (options, success, fail) => calls.push({ options, success, fail }),
    };
    w.eval('PosnicPro.customers = {' + src.slice(src.indexOf('detailWallet: function'), src.indexOf('renderLoyalty: function')) + '};');
    const show = w.PosnicPro.customers.detailWallet;
    const amount = () => $('#customer_viewBalance').text();
    const response = { type: 'success', data: { currencyCode: 'KWD', wallet: 5.125, currencyDigits: 3 } };
    show('customer1', false);
    const earlier = calls.shift();
    show('customer2', false);
    const second = calls.shift();
    assert.equal(second.options.data.customer_id, 'customer2');
    assert.equal(second.options.data.history, 'checkout');
    assert.equal(second.options.data.branch[0], 'one');
    second.fail({ status: 409 });
    earlier.success(response);
    assert.equal(amount(), 'Needs review');
    show('customer2', false);
    calls.shift().fail({ status: 403 });
    assert.equal(amount(), 'Unavailable');
    assert.equal($('#customer_viewBalance button').length, 0);
    show('customer2', false);
    calls.shift().fail({ status: 503 });
    const retry = $('#customer_viewBalance button');
    assert.equal(retry.text(), 'Retry');
    retry.trigger('click');
    assert.equal(w.document.activeElement, $('#customer_viewBalance')[0]);
    assert.equal(calls.length, 1);
    calls.shift().success(response);
    assert.equal(amount(), 'KWD 5,125');
    show('customer2', false);
    branch = 'two';
    calls.shift().success(response);
    assert.doesNotMatch(amount(), /5,125/);
    show('customer3', true);
    assert.equal(calls.length, 0);
    $('#customer-detail-tab').trigger('shown.bs.tab');
    assert.equal(calls.length, 1);
    $('#customer-detail-tab').trigger('hide.bs.tab');
    calls.shift().success(response);
    assert.equal(amount(), '—');
  } finally { dom.window.close(); }
});
