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
  } finally {
    dom.window.close();
  }
});
