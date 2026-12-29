'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parkedCounts } = require('../src/services/sale.service');

function basket(digits = 2) {
  const factor = 10 ** digits;
  return {
    sale_process: 'Hold', payment_status: 'Unpaid', idempotency_key: 'held-1',
    payment_pending: 461 / factor, sales_total: 461 / factor, channel: 'pos',
    sale_method: 'Live-Order', updated_date: new Date(), customer_name: 'Walk-In-Customer',
    currencyCode: ['JPY', '', 'EUR', 'KWD'][digits], currencyDigits: digits,
    items: [123, 215].map((unit, i) => ({
      item_id: String(i), item_name: 'Product ' + i, item_unit: 'Pc', item_quantity: 2 - i,
      unit_conversion: { factor: 1, base_unit: 'Pc', measured: false },
      pricing: { source: 'catalogue' }, unit_price: unit / factor, item_price: unit / factor,
      sale_inline_item_price: unit / factor, total_amount: unit * (2 - i) / factor,
    })),
  };
}

for (const digits of [0, 2, 3]) {
  test('count review preserves original lines and currency precision ' + digits, () => {
    const saved = basket(digits);
    const before = structuredClone(saved);
    const factor = 10 ** digits;
    assert.deepEqual(parkedCounts(saved, [1, 3]), {
      total: 768 / factor,
      lines: [
        { item_quantity: 1, total_amount: 123 / factor },
        { item_quantity: 3, total_amount: 645 / factor },
      ],
    });
    assert.deepEqual(saved, before);
    for (const counts of [[1], [1, 2, 3], [1.1, 1], [1, '1'], [0, 1], [-1, 1], [1, 100001]])
      assert.equal(parkedCounts(saved, counts), null);
  });
}

test('complex, changed or paid orders never qualify for counted cash changes', () => {
  const saved = basket();
  for (const patch of [
    { sale_extra_discount: 0.1 }, { tax: 1 }, { customer_id: 'buyer' }, { payment_status: 'Paid' },
    { sale_process: 'KOT' }, { dine_type: 'Dine-in' }, { coupon_code: 'SAVE' }, { tip_amount: 2 },
    { sales_total: 4.62, payment_pending: 4.62 }, { wallet_amount: 1 }, { currencyDigits: 1 },
  ]) assert.equal(parkedCounts({ ...saved, ...patch }, [1, 3]), null, JSON.stringify(patch));
  const [first, last] = saved.items;
  for (const patch of [
    { unit_conversion: { factor: 1, base_unit: 'kg', unit: 'kg', measured: true }, item_unit: 'kg' },
    { item_discount: 0.2 }, { item_id: last.item_id }, { total_amount: 2.45 },
    { pricing: { source: 'override' } }, { tax: 0.01 },
  ]) assert.equal(parkedCounts({ ...saved, items: [{ ...first, ...patch }, last] }, [1, 3]), null, JSON.stringify(patch));
});
