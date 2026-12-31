'use strict';

const { ObjectId } = require('mongodb');
const {
  walletUnitDifference,
  walletUnitConflict,
  walletBillCurrency,
  walletMismatch,
  walletSnapshot,
  settlementForRemoval,
} = require('../../../src/helpers/customer-wallet');

const customer = new ObjectId();
const license = new ObjectId();
const branch = new ObjectId();

test('currency review projects only validated units within the requested ledger scope', async () => {
  const outlet = { currencyCode: 'INR', currencyDigits: 2 };
  const filters = { customer_id: customer, license, branch_id: branch };
  const collection = {
    aggregate: jest.fn(() => ({ toArray: async () => [] })),
    findOne: jest
      .fn()
      .mockResolvedValueOnce({
        wallet_unit_v1: true,
        currencyCode: 'USD',
        currencyDigits: 3,
        amount: 50,
        customer_id: customer,
      })
      .mockResolvedValueOnce({ wallet_unit_v1: true, currencyCode: ['USD'], currencyDigits: 12 })
      .mockResolvedValueOnce(null),
  };
  const args = [collection, customer, license, branch, outlet, filters];
  expect(await walletUnitDifference(...args)).toEqual({
    entry: { code: 'USD', digits: 3 },
    outlet: { code: 'INR', digits: 2 },
  });
  expect(collection.findOne).toHaveBeenCalledWith(
    expect.objectContaining({ $and: [filters], $or: expect.any(Array) }),
    { projection: { wallet_unit_v1: 1, currencyCode: 1, currencyDigits: 1, _id: 0 } }
  );
  expect((await walletUnitDifference(...args)).entry).toEqual({ code: null, digits: null });
  expect(await walletUnitConflict(...args)).toBe(false);
  collection.aggregate.mockClear();
  collection.findOne.mockResolvedValueOnce({
    wallet_unit_v1: true,
    currencyCode: 'USD',
    currencyDigits: 2,
  });
  expect(await walletUnitConflict(...args)).toBe(true);
  expect(collection.aggregate).not.toHaveBeenCalled();
  expect(await walletUnitConflict(collection, customer, license, branch, null)).toBe(true);
});

function ledger() {
  const rows = [5, 3].map((amount) => ({
    _id: new ObjectId(),
    branch_id: branch,
    type: 'in',
    amount,
  }));
  return {
    rows,
    aggregate: jest.fn(() => ({
      toArray: async () => [{ balance: 8, entries: 2, highest: rows[1]._id }],
    })),
    find: jest.fn(() => rows),
  };
}

test('a synced balance must match individual manual deposits even when count, maximum ID and net agree', async () => {
  const tx = ledger();
  const session = {};
  const snapshot = await walletSnapshot(tx, customer, license, null, { session });
  const owner = { ...snapshot, _id: customer, _syncMeta: { src: 'issuer' } };
  expect(tx.find).toHaveBeenCalledWith(
    {
      customer_id: customer,
      license,
      sale_id: { $in: ['', null] },
    },
    {
      session,
      projection: { _id: 1, branch_id: 1, type: 1, amount: 1 },
      sort: { _id: 1 },
      batchSize: 512,
    }
  );
  expect(snapshot.wallet_history.manual_v1).toMatch(/^[a-f0-9]{64}$/);
  const original = tx.rows[0];
  tx.rows[0] = { ...original, _id: new ObjectId('000000000000000000000001') };
  expect(await walletMismatch(owner, tx, license)).toBe(true);
  tx.rows[0] = { ...original, branch_id: new ObjectId() };
  expect(await walletMismatch(owner, tx, license)).toBe(true);
  tx.rows[0] = { ...original, amount: 4 };
  tx.rows[1].amount = 4;
  expect(await walletMismatch(owner, tx, license)).toBe(true);
  tx.rows[0] = { ...original, description: 'Note only' };
  tx.rows[1].amount = 3;
  expect(await walletMismatch(owner, tx, license)).toBe(false);
});

test('branch totals, legacy snapshots and mismatched balances skip the extra history read', async () => {
  const tx = ledger();
  const totals = await walletSnapshot(tx, customer, license, branch);
  const owner = { ...totals, _id: customer, _syncMeta: { src: 'peer' } };
  expect(await walletMismatch(owner, tx, license)).toBe(false);
  owner.wallet_history.manual_v1 = 'incomplete';
  owner.balance = 6;
  expect(await walletMismatch(owner, tx, license)).toBe(true);
  expect(tx.find).not.toHaveBeenCalled();
});

test('incoming entries block spending even before an originating customer has a remote source', async () => {
  const tx = ledger();
  const local = {
    _id: customer,
    balance: 7,
    wallet_history: { entries: 2, highest: String(tx.rows[1]._id) },
  };
  expect(await walletMismatch(local, tx, license)).toBe(true);
  expect(
    await walletMismatch(
      { ...local, balance: 8, wallet_history: { entries: 0, highest: null } },
      tx,
      license
    )
  ).toBe(true);
  expect(await walletMismatch({ _id: customer, balance: 7 }, tx, license)).toBe(false);
});

test.each([
  [{}, false],
  [{ currency: '₹' }, false],
  [{ currency: '$' }, true],
  [{ currency_code: 'INR', currency_digits: 2 }, false],
  [{ currencyCode: 'USD' }, true],
  [{ currencyDigits: 9 }, true],
  [{ currencyCode: 'invalid' }, true],
])('checks historical bill %j against the outlet', (bill, changed) => {
  const outlet = { currencyCode: 'INR', currencySymbol: '₹', currencyDigits: 2 };
  expect(walletBillCurrency(bill, outlet).currencyChanged).toBe(changed);
  expect(walletBillCurrency(bill, null).currencyChanged).toBe(true);
});

test('a two-step wallet reversal requires the exact cumulative debit and identity', async () => {
  const at = new Date();
  const entry = { _id: new ObjectId(), type: 'out', amount: 5, updated_date: at };
  const sale = {
    _id: new ObjectId(),
    customer_id: customer,
    branch_id: branch,
    license,
    wallet_amount: 5,
    wallet_settlement: { at, amount: 3, total_debit: 5, debit_id: entry._id },
  };
  const tx = { find: () => ({ limit: () => ({ toArray: async () => [entry] }) }) };
  const db = {
    collection: (name) => (name === 'transaction' ? tx : { findOne: async () => ({ balance: 0 }) }),
  };
  expect(await settlementForRemoval(db, sale)).toBe(entry);
  entry.amount = 3;
  await expect(settlementForRemoval(db, sale)).rejects.toMatchObject({ statusCode: 409 });
  entry.amount = 5;
  entry._id = new ObjectId();
  await expect(settlementForRemoval(db, sale)).rejects.toMatchObject({ statusCode: 409 });
});
