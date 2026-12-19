'use strict';

const { available, accepts } = require('../../../src/services/modern-tenders');
const branch = { _id: 'branch-a', license: 'shop', enable_multi_payment: true, payment_methods_initialized: true };
const rows = ['Cash', 'Card', 'Shop voucher', 'Wallet', 'Qrpay', 'Razorpay', 'Mixed', 'Card,Cash']
  .map(payment_field => ({ payment_field })).concat({ payment_field: 'Cheque', enabled: false });
const db = { collection(name) {
  expect(name).toBe('payment_method');
  return { find(query) {
    expect(query).toEqual({ license: 'shop', branch_id: 'branch-a' });
    return { toArray: async () => rows };
  } };
} };

test('manual methods require explicit opt-in and preserve branch, disabled and provider boundaries', async () => {
  for (const value of [undefined, false, 'false'])
    expect(await available(db, { ...branch, enable_multi_payment: value })).toEqual({ cash: true, manual: [] });
  expect(await available(db, branch)).toEqual({ cash: true, manual: ['Card', 'Shop voucher'] });
});

test('accept only positive allocations with the same currently configured methods', async () => {
  const allocation = { payment_mode: 'Cash, Card', multi_payment: { Cash: 50, Card: 70 } };
  expect(await accepts(db, branch, allocation)).toBe(true);
  expect(await accepts(db, { ...branch, enable_multi_payment: false }, allocation)).toBe(false);
  expect(await accepts(db, branch, { ...allocation, payment_mode: 'Cash' })).toBe(false);
  for (const multi_payment of [{ Cheque: 50 }, { Card: 0 }, { Card: -1 }, { Wallet: 15, Card: 105 }])
    expect(await accepts(db, branch, { payment_mode: Object.keys(multi_payment).join(', '), multi_payment })).toBe(false);
});
