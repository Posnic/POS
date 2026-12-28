'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../frontend/static/script/js/modules/js/order-journal.js');

test('wallet payment keeps currency precision and journals only the reviewed split', async () => {
  const { walletPayment } = await import('../frontend/modern/tender.mjs');
  const draft = { customer_id: 'selected', idempotencyKey: 'review-one' };
  for (const [currency, digits, total, available, amount, remaining] of [
    ['JPY', 0, 120, 200, 120, 0],
    ['INR', 2, 200, 70, 70, 130],
    ['KWD', 3, 1.005, 0.125, 0.125, 0.88],
  ]) {
    const wallet = { currency, digits, available, amount, remaining };
    const result = walletPayment(draft, total, { ...wallet, extra: 'omit' }, currency, digits);
    assert.deepEqual(result.payments, remaining ? { Wallet: amount, Cash: remaining } : { Wallet: amount });
    assert.deepEqual(result.draft.counter_wallet, wallet);
    assert.equal(result.draft.partial_balance, total);
    const storage = new Map();
    const journal = create({
      getItem: k => storage.get(k) || null, setItem: (k, v) => storage.set(k, v),
      key: i => [...storage.keys()][i], get length() { return storage.size; },
    }, () => ({ server: 'fixture', branch: 'local', user: 'cashier' }));
    const payload = { ...result.draft, sales_total: total, multi_payment: result.payments,
      payment_mode: Object.keys(result.payments).join(', ') };
    journal.save(payload, { currency, digits });
    assert.deepEqual(journal.pending()[0].payload, payload);
    assert.deepEqual(journal.save(payload).payload, payload);
    assert.throws(() => journal.save({ ...payload, multi_payment: { Cash: total } }));
    assert.equal(journal.pending().length, 1);
    for (const invalid of [{ amount: 0 }, { available: 0 }, { currency: 'USD' },
      { digits: 4 }, { remaining: remaining + 1 }, { available: Infinity }, { amount: amount + 0.00001 }]) {
      assert.equal(walletPayment(draft, total, { ...wallet, ...invalid }, currency, digits), null);
    }
    assert.equal(walletPayment({}, total, wallet, currency, digits), null);
  }
});

test('wallet-only confirmation omits zero cash while split confirmations show cash and change', async () => {
  const { saleConfirmation } = await import('../frontend/modern/tender.mjs');
  const message = (amount, change) => saleConfirmation((key, fallback) => fallback, String,
    { total: 200, wallet: { amount, remaining: 200 - amount }, change });
  assert.doesNotMatch(message(200, 0), /Cash|Change to return/);
  assert.match(message(70, 70), /Wallet 70 .*Cash 130 .*Change to return 70 .*Sale total 200/);
});
