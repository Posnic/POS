'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { rows } = require('../api/src/helpers/sale-payment-summary');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

test('saved split shapes retain each allocation without double counting Captain totals', () => {
  const expected = [{ method: 'UPI', amount: 300 }, { method: 'Cash', amount: 200 }];
  for (const multi_payment of [{ Upi: 300, Cash: 200 }, '{"Upi":300,"Cash":200}', [{ method: 'upi', amount: 300 }, { method: 'cash', amount: 200 }]]) {
    assert.deepEqual(rows({ multi_payment, payment_mode: 'Upi', items_total: 500 }), expected);
  }
  assert.deepEqual(rows({ captain_payments: [{ method: 'Mixed', amount: 500, tenders: [{ method: 'upi', amount: 300 }, { method: 'cash', amount: 200 }] }] }), expected);
  assert.deepEqual(rows({ multi_payment: { Cash: 100, cash: 100, UPI: 0, Card: -10, Bad: 'bad' } }), [{ method: 'Cash', amount: 200 }]);
});

test('unpaid and historical mixed bills never invent collected money', () => {
  assert.deepEqual(rows({ captain_payments: { enabled: true, printReceipt: true } }), []);
  assert.deepEqual(rows({ multi_payment: { Cash: true, Card: false } }), []);
  assert.deepEqual(rows({ payment_mode: 'Cash', payment_status: 'Unpaid', items_total: 500 }), []);
  assert.deepEqual(rows({ payment_mode: 'Cash,UPI', payment_status: 'Paid', items_total: 500 }), []);
  assert.deepEqual(rows({ payment_mode: 'Cash', payment_status: 'Unpaid', partial_check: true, partial_balance: 200, items_total: 500 }), [{ method: 'Cash', amount: 200 }]);
  assert.deepEqual(rows({ payment_mode: 'Card', payment_status: 'Paid', sales_total: 500 }), [{ method: 'Card', amount: 500 }]);
});

test('background bill payload retains recorded payment allocations', () => {
  const { buildBillPayload } = require('../api/src/helpers/bill-payload');
  const sale = { sales_id: 'S-1', payment_status: 'Paid', payment_mode: 'Mixed', paid_amount: 500,
    multi_payment: { UPI: 300, Cash: 200 }, sales_total: 500, items: [] };
  assert.deepEqual(rows(buildBillPayload(sale, {}).receiptDocument), rows(sale));
});

test('receipt money retains legacy precision, zero decimals and safe fallback labels', () => {
  const { receiptMoney } = require('../api/src/helpers/receipt-design');
  assert.deepEqual(receiptMoney({currency_code:'JPY',currency_digits:0},'₹'),{label:'JPY',digits:0});
  assert.deepEqual(receiptMoney({currencyCode:'KWD',receipt_currency_digits:3},'₹'),{label:'KWD',digits:3});
  assert.deepEqual(receiptMoney({currency_type:'€',currencyDigits:7},'₹'),{label:'€',digits:2});
  assert.deepEqual(receiptMoney({currencyCode:'<x>'},'₹'),{label:'₹',digits:2});
});

test('sale sheet and designed receipts display the same split and escape method names', () => {
  const dom = new JSDOM('', { runScripts: 'outside-only' });
  const w = dom.window;
  w.$ = w.jQuery = require('jquery')(w);
  w.PosnicPro = { sales: {}, local: { get: k => k === 'currencySign' ? '₹' : '' }, i18n: { t: (_k, fallback) => fallback } };
  w.PosnicPro.escapeHtml = value => w.$('<span>').text(value).html();
  w.eval(read('api/src/helpers/sale-payment-summary.js'));
  w.eval(read('api/src/helpers/receipt-design.js'));
  w.eval(read('src/receipt-page-layout.js'));
  w.eval(read('frontend/static/script/js/core/receipt-designer.js'));
  const source = read('frontend/static/script/js/modules/js/sales.js');
  const start = source.indexOf('    buildSaleSheet: function');
  const end = source.indexOf('\n    },', start);
  w.eval('PosnicPro.sales.buildSaleSheet = ' + source.slice(source.indexOf('function', start), end + 6) + ';');
  const data = { sales_id: 'S-1', payment_status: 'Paid', payment_mode: 'Mixed', multi_payment: '{"Upi":300,"Cash":200}', items: [], items_total: 500, sales_total: 500 };
  data.receipt_designs = w.PosnicPro.receiptDesigner.defaults(data);
  for (const [sales_sub_total,expected] of [[undefined,'KWD 2.125'],[0,'KWD 0.000']]) {
    const sale = {...data,currencyCode:'KWD',currencyDigits:3,items_subtotal:2.125,sales_sub_total};
    const sheet = w.$('<div>').html(w.PosnicPro.sales.buildSaleSheet(sale));
    assert.equal(sheet.find('.lang_subtotal').closest('tr').find('td:last').text().replace(/\s+/g,' '),expected);
  }
  const htmls = [w.PosnicPro.sales.buildSaleSheet(data), ...['a4', '80', '58'].map(format => w.PosnicPro.receiptDesigner.render(data, format, false))];
  htmls.forEach(html => {
    const content = w.$('<div>').html(html).text();
    assert.match(content, /UPI\s*₹\s*300\.00/);
    assert.match(content, /Cash\s*₹\s*200\.00/);
    assert.doesNotMatch(content, /UPI\s*₹\s*500\.00/);
  });
  for (const [currencyCode,currencyDigits,amount,expected] of [
    ['KWD',3,2.125,'KWD 2.125'], ['JPY',0,500,'JPY 500'], ['EUR',2,21,'EUR 21.00']
  ]) {
    const sale = {...data,currencyCode,currencyDigits,items_total:amount,sales_total:amount,
      currency_type:'₹',multi_payment:{Cash:amount},items:[{item_name:'Tea',item_price:amount,item_quantity:1,total_amount:amount}]};
    const before = JSON.stringify(sale);
    const documents = [w.PosnicPro.sales.buildSaleSheet(sale),
      ...['a4','80','58'].map(format=>w.PosnicPro.receiptDesigner.render(sale,format,false))];
    for (const html of documents) {
      const doc = w.$('<div>').html(html);
      doc.find('style').remove();
      const text = doc.text().replace(/\s+/g,' ');
      assert.ok(text.includes('Cash'+expected) || text.includes('Cash '+expected),text);
      assert.ok(text.split(expected).length >= 3,text);
      assert.doesNotMatch(text,/₹|2\.13|500\.00/);
    }
    assert.equal(JSON.stringify(sale),before);
  }
  data.multi_payment = {'ROOM PENDING':500};
  data.captain_payments = [{method:'ROOM PENDING',amount:500,reference:'234 <script>bad</script>',printReference:true}];
  for (const format of ['a4','80','58']) {
    const receipt=w.$('<div>').html(w.PosnicPro.receiptDesigner.render(data,format,false));
    assert.match(receipt.text(), /ROOM PENDING · 234 <script>bad<\/script>/);
    assert.equal(receipt.find('script').length,0);
  }
  data.multi_payment = { '<img src=x onerror=alert(1)>': 500 };
  assert.equal(w.$('<div>').html(w.PosnicPro.sales.buildSaleSheet(data)).find('img').length, 0);
  dom.window.close();
});

test('desktop legacy card names and Captain card tenders use one Card total', () => {
  for (const method of ['CreditCard', 'Credit Card', 'DebitCard', 'Card']) {
    assert.deepEqual(rows({ payment_mode: method, payment_status: 'Paid', sales_total: 500 }), [{ method: 'Card', amount: 500 }]);
  }
  assert.deepEqual(rows({ multi_payment: { CreditCard: 100, Card: 50, Cash: 25 } }), [{ method: 'Card', amount: 150 }, { method: 'Cash', amount: 25 }]);
});

test('receipt reference is explicit opt-in and never changes payment reporting', () => {
  const { receiptRows } = require('../api/src/helpers/sale-payment-summary');
  const sale = {multi_payment:{'ROOM PENDING':473, Card:20}, captain_payments:[
    {method:'ROOM PENDING',amount:473,reference:'234',printReference:true},
    {method:'Card',amount:20,reference:'private-bank-ref'},
  ]};
  assert.deepEqual(receiptRows(sale), [{method:'ROOM PENDING · 234',amount:473},{method:'Card',amount:20}]);
  assert.deepEqual(rows(sale), [{method:'ROOM PENDING',amount:473},{method:'Card',amount:20}]);
  sale.captain_payments[0].printReference = 'true';
  assert.equal(receiptRows(sale)[0].method, 'ROOM PENDING');
  sale.captain_payments = [{tenders:[{method:'ROOM PENDING', reference:'234', printReference:true},{method:'Card',reference:'A\nB',printReference:true}]}];
  assert.equal(receiptRows(sale)[1].method, 'Card · A B');
});
