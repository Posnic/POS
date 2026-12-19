'use strict';

const { collection } = require('../../../src/services/sale-collection');

const sale = {
  sale_process: 'Add', customer_id: 'buyer', sales_total: 40, payment_status: 'Partialy Paid',
  partial_balance: 12, payment_pending: 28, multi_payment: { Card: 12 },
};
const receipt = {
  customer_id: 'buyer', collect_balance: 28, partial_balance: '28.00', multi_payment: { Cash: 28 },
};

test('collecting the balance adds the new amount and preserves previous methods', () => {
  expect(collection(sale, receipt, 40)).toEqual({
    partial_check: 'true', partial_balance: 40, payment_mode: 'Card, Cash',
    multi_payment: { Card: 12, Cash: 28 },
  });
  expect(collection(sale, { ...receipt, partial_balance: 5, multi_payment: { Card: 5 } }, 40))
    .toMatchObject({ partial_balance: 17, multi_payment: { Card: 17 } });
  expect(sale.multi_payment).toEqual({ Card: 12 });
});

test('a second collection must still match the balance that was reviewed', () => {
  expect(collection({ ...sale, payment_pending: 23, partial_balance: 17, multi_payment: { Card: 17 } }, receipt, 40)).toBeNull();
  for (const change of [{ payment_status: 'Paid' }, { sale_process: 'Hold' }, { sale_process: 'KOT' },
    { customer_id: 'other' }, { multi_payment: { Card: 10 } }, { sales_total: 35 }])
    expect(collection({ ...sale, ...change }, receipt, 40)).toBeNull();
  for (const change of [{ partial_balance: 0 }, { partial_balance: 29 }, { unpaid: true },
    { wallet_check: 'true' }, { multi_payment: { Wallet: 28 } }, { multi_payment: { Cash: 27.99 } }])
    expect(collection(sale, { ...receipt, ...change }, 40)).toBeNull();
});

test('a fully unpaid sale ignores provisional allocations', () => {
  expect(collection({ ...sale, payment_status: 'Unpaid', partial_balance: 0, payment_pending: 40 },
    { ...receipt, collect_balance: 40 }, 40)).toMatchObject({ partial_balance: 28, multi_payment: { Cash: 28 } });
});
