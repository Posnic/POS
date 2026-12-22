'use strict';

const { capture, project } = require('../../../src/services/return-receipt');

function fixture() {
  const line = { item_name: 'Coffee', item_quantity: 2, total_amount: 12.25 };
  const sale = { _id: 'bill', sale_process: 'Add', sales_total: 12.25, items_total: 12.25,
    money: { currencyDigits: 3 }, items: [line], customer_phone: 'not copied' };
  const return_receipt_origin = capture(sale);
  const block = { returnId: 'R1', itemsTotalAmount: 6.125,
    returnValue: [{ ...line, item_quantity: 1 }], refund_allocation: { Cash: 1, Wallet: 5.125 } };
  return { ...sale, return_receipt_origin, sale_process: 'PartialReturn',
    items_return_total: 6.125, items_total: 6.125, items: block.returnValue, items_return: [{ returnArray: block }] };
}

test('reprint uses original prices and reconciles each recorded credit without changing the bill', () => {
  const sale = fixture();
  expect(sale.return_receipt_origin.customer_phone).toBeUndefined();
  expect(capture(sale)).toBeUndefined();
  const receipt = project(sale);
  expect(receipt.items_total).toBe(12.25);
  expect(receipt.items[0].item_quantity).toBe(2);
  expect(receipt.receipt_returns).toMatchObject({ refunded: 6.125, net: 6.125, digits: 3 });
  expect(sale.items[0].item_quantity).toBe(1);
  expect(sale.items_total).toBe(6.125);
});

test('refund lines retain the recorded selling unit without reading the current catalog', () => {
  const sale = fixture();
  sale.items_return[0].returnArray.returnValue[0].item_unit = ' kg ';
  expect(project(sale).receipt_returns.refunds[0].lines).toEqual([{ name: 'Coffee', quantity: 1, unit: 'kg' }]);
});

test.each([
  s => { delete s.return_receipt_origin; },
  s => { s.return_receipt_origin.id = 'other'; },
  s => { s.items_return_total++; },
  s => { s.sale_process = 'FullReturn'; },
  s => { s.items_return[0].returnArray.refund_allocation.Wallet++; },
  s => { s.items_return[0].returnArray.itemsTotalAmount = 1e40; },
])('missing or inconsistent original facts cannot produce a reprint %#', change => {
  const sale = fixture();
  change(sale);
  expect(project(sale)).toBeNull();
});
