'use strict';

const { matches } = require('../../../src/services/ai-assist-checkout-record');

function receipt(total = 33.5, currencyCode = 'INR', currencyDigits = 2) {
  const bill = {
    customerId: 'buyer',
    currencyCode,
    currencyDigits,
    total,
    tax: 0,
    lines: [{ item_id: 'tea', qty: 2, unit_price: total / 2 }],
  };
  const sale = {
    sales_id: 'INV-1',
    customer_id: 'buyer',
    created_by_id: 'operator',
    sale_process: 'Add',
    payment_status: 'Paid',
    payment_mode: 'Cash',
    currencyCode,
    currencyDigits,
    partial_balance: total,
    payment_pending: 0,
    sales_total: total,
    items_total: total,
    extra_discount: 0,
    sale_extra_discount: 0,
    tax: 0,
    items: [
      {
        item_id: 'tea',
        item_quantity: 2,
        item_price: total / 2,
        item_discount: 0,
        item_discount_percentage: 0,
      },
    ],
  };
  return { bill, sale };
}

test.each([undefined, null, false, 0, '0'])(
  'active receipt remains recoverable with deletion flag %p',
  (flag) => {
    const { sale, bill } = receipt();
    expect(
      matches(
        { ...sale, is_deleted: flag, items_return: [], items_return_total: 0 },
        bill,
        'operator'
      )
    ).toBe(true);
  }
);
test.each([
  ['is_deleted', true],
  ['is_deleted', 1],
  ['is_deleted', '1'],
  ['sales_id', '  '],
  ['items_return', [{}]],
  ['items_return', {}],
  ['number_of_items_return', 1],
  ['items_return_total', 1],
  ['items_return_total', -1],
  ['items_return_total', 'unknown'],
  ['refund_reconciliation_pending', true],
  ['payment_correction_pending', true],
  ['assist_posting_pending', true],
  ['created_by_id', 'another'],
  ['customer_id', 'other'],
  ['payment_mode', 'Card'],
  ['payment_status', 'Unpaid'],
  ['sale_process', 'Hold'],
  ['sales_total', 33.51],
  ['items_total', 33.51],
  ['tax', 0.01],
  ['tax', null],
  ['extra_discount', 1],
  ['sale_extra_discount', 1],
  ['payment_pending', 0.01],
  ['partial_balance', 33.49],
  ['currencyCode', 'USD'],
  ['currencyDigits', 3],
  ['multi_payment', { Cash: 33.5 }],
])('refuses changed receipt %s = %p', (key, value) => {
  const { sale, bill } = receipt();
  expect(matches({ ...sale, [key]: value }, bill, 'operator')).toBe(false);
});
test.each(['item_id', 'item_quantity', 'item_price', 'item_discount', 'item_discount_percentage'])(
  'compares line %s',
  (key) => {
    const { sale, bill } = receipt();
    sale.items[0][key] = 99;
    expect(matches(sale, bill, 'operator')).toBe(false);
  }
);
test('missing cashier identifiers cannot establish ownership', () => {
  const { sale, bill } = receipt();
  delete sale.created_by_id;
  expect(matches(sale, bill, undefined)).toBe(false);
});
test.each([
  ['item_id', 'item_id', undefined],
  ['qty', 'item_quantity', 0],
  ['qty', 'item_quantity', -1],
  ['qty', 'item_quantity', '2'],
  ['unit_price', 'item_price', undefined],
  ['unit_price', 'item_price', -1],
])(
  'matching malformed %s is not evidence of a saved checkout (%p, %p)',
  (reviewKey, savedKey, value) => {
    const { sale, bill } = receipt();
    bill.lines[0][reviewKey] = value;
    sale.items[0][savedKey] = value;
    expect(matches(sale, bill, 'operator')).toBe(false);
  }
);
test('does not throw on a missing historical line', () => {
  const { sale, bill } = receipt();
  expect(matches(sale, { ...bill, lines: [null] }, 'operator')).toBe(false);
});
test('uses the stored discount in both the review and the chat summary', () => {
  const { sale, bill } = receipt(90);
  const discounted = {
    ...sale,
    extra_discount: 10,
    extra_discount_type: 'percent',
    sale_extra_discount: 10,
  };
  expect(matches(discounted, { ...bill, discountPercent: 10, discountValue: 10 }, 'operator')).toBe(
    true
  );
  expect(
    matches(discounted, { ...bill, discount_percent: 10, discount_value: 10 }, 'operator')
  ).toBe(true);
  expect(
    matches(
      { ...discounted, extra_discount_type: 'amount' },
      { ...bill, discount_percent: 10, discount_value: 10 },
      'operator'
    )
  ).toBe(false);
});
test.each([
  ['JPY', 0, 701, 700, 1],
  ['INR', 2, 0.3, 0.1, 0.2],
  ['KWD', 3, 15.439, 10.005, 5.434],
  ['CLF', 4, 2.0001, 2, 0.0001],
])('compares exact split amounts in %s minor units', (code, digits, total, cash, card) => {
  const { sale, bill } = receipt(total, code, digits);
  const split = { Cash: cash, Card: card };
  const mixed = { ...sale, payment_mode: 'Mixed', multi_payment: split };
  expect(matches(mixed, { ...bill, allocation: { Card: card, Cash: cash } }, 'operator')).toBe(
    true
  );
  expect(matches(mixed, { ...bill, allocation: { Card: cash, Cash: card } }, 'operator')).toBe(
    false
  );
  expect(
    matches(
      { ...mixed, cash_received: total, change_due: 0 },
      { ...bill, allocation: split },
      'operator'
    )
  ).toBe(false);
});
test.each([
  { Cash: 33.5 },
  { Cash: 33.5, Card: 0 },
  { Cash: 40, Card: -6.5 },
  { Cash: 20, Card: 13.49 },
  { Cash: 20.001, Card: 13.499 },
  { Cash: '20', Card: 13.5 },
  [20, 13.5],
  { Cash: 1e30, Card: 0.01 },
])('rejects an invalid split even if both snapshots agree: %p', (allocation) => {
  const { sale, bill } = receipt();
  expect(
    matches(
      { ...sale, payment_mode: 'Mixed', multi_payment: allocation },
      { ...bill, allocation },
      'operator'
    )
  ).toBe(false);
});
test.each([null, NaN, Infinity, -1, 33.501, '33.50', 1e30])(
  'rejects an invalid stored total %p',
  (total) => {
    const { sale, bill } = receipt(total);
    expect(matches(sale, bill, 'operator')).toBe(false);
  }
);
test('distinguishes precision of raw tax from posted cash and change', () => {
  const { sale, bill } = receipt();
  const paid = { ...sale, tax: 0.104, cash_received: 50, change_due: 16.5 };
  const reviewed = { ...bill, tax: 0.1 };
  expect(matches(paid, reviewed, 'operator')).toBe(true);
  for (const change of [
    { tax: 0.105 },
    { cash_received: 50.001 },
    { cash_received: 1e30 },
    { change_due: 16.501 },
    { cash_received: null },
    { change_due: -1 },
  ]) {
    expect(matches({ ...paid, ...change }, reviewed, 'operator')).toBe(false);
  }
});
test.each(['Hold', 'Credit'])('requires the full balance to remain unpaid for %s', (kind) => {
  const { sale, bill } = receipt();
  const hold = kind === 'Hold';
  const unpaid = {
    ...sale,
    payment_mode: hold ? '' : 'Credit',
    sale_process: hold ? 'Hold' : 'Add',
    payment_status: 'Unpaid',
    partial_balance: 0,
    payment_pending: 33.5,
  };
  expect(matches(unpaid, { ...bill, credit: !hold }, 'operator', hold)).toBe(true);
  expect(
    matches(
      { ...unpaid, cash_received: 34, change_due: 0 },
      { ...bill, credit: !hold },
      'operator',
      hold
    )
  ).toBe(false);
});
