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
    w.PosnicPro = { commonDate() {} };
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
