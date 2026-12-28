'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { copyDocument } = require('../api/src/helpers/receipt-picker');

const branch = {
  branch_name: 'Sample shop', time_zone: 'Asia/Kolkata', currencyCode: 'INR', currencyDigits: 2,
};
const sale = {
  sales_id: 'R-1', date: new Date('2026-01-02T20:30:00Z'), currencyCode: 'INR',
  currencyDigits: 2, items: [{ item_name: 'Tea', item_price: 20, item_quantity: 2,
    total_amount: 36, cost_price: 9876 }], sales_total: 36, discount: 4,
  customer_phone: 'private-phone', customer_address: 'private-address', customer_email: 'private-email',
  sales_description: 'private-note', payment_description: 'private-reference',
  captain_payments: [{method:'Cash',amount:36,reference:'private-payment'}],
};
const payments = [{ method: 'Cash', amount: 36 }];

test('Receipt copy uses saved amounts, outlet time and guest fields only', () => {
  const data = copyDocument(sale, branch, payments);
  assert.equal(data.receipt_date, '03/01/2026 02:00');
  assert.equal(data.items_subtotal, 40);
  assert.equal(data.discount, 4);
  assert.equal(data.items_total, 36);
  assert.equal(data.receipt_line_rows[0].amount, 40);
  assert.doesNotMatch(JSON.stringify(data), /private-|9876/);
  assert.equal(sale.customer_phone, 'private-phone');
});

test('Missing rates, mismatched totals and stale tender cannot produce a copy', () => {
  const item = sale.items[0];
  for (const changes of [
    {items: [{...item, item_price: undefined}]}, {items: [{...item, item_price: 0}]},
    {items: []}, {date: null}, {discount: 5}, {sales_total: 40},
  ]) assert.equal(copyDocument({...sale,...changes}, branch, payments), null);
  assert.equal(copyDocument(sale,branch,[{method:'Cash',amount:40}]), null);
});

test('Saved printer choices survive, a kitchen default is never guessed and four-inch paper matches', async () => {
  const { destinations } = await import('../frontend/modern/receipt-output.mjs');
  const printer = {
    getDocumentSettings: async () => ({sales:[
      {name:'default',pageSize:'80mm'}, {name:'Counter',pageSize:'80mm'},
      {name:'Wide',pageSize:'100mm'}, {name:'Kitchen',pageSize:'58mm'},
    ]}),
    getDefault: async ()=>' Kitchen ',
  };
  const kot = {getConfig: async ()=>({printers:[{name:'kitchen'}]})};
  for (const [format,chosen] of [['80','Counter'],['112','Wide'],['58','Kitchen']]){
    const options = await destinations(format,printer,kot);
    assert.equal(options.length,2);
    assert.equal(options[0].target.name,chosen);
    assert.equal(options[1].file,true);
  }
  const none = await destinations('a4',printer,kot);
  assert.equal(none.length,1);
  assert.equal(none[0].file,true);
});
