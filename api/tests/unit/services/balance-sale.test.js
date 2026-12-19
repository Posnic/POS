'use strict';

const { ObjectId } = require('mongodb');
const { reviewOrSettle } = require('../../../src/services/balance-sale');

function fixture(fields = {}, ledger = [{ pending: 28 }]) {
  const scope = { deviceId: 'original', userId: new ObjectId(), licenseId: new ObjectId(), branchId: new ObjectId() };
  const sale = {
    _id: new ObjectId(), sales_id: 'S-4', branch_id: scope.branchId, license: scope.licenseId,
    customer_id: new ObjectId(), customer_name: 'Buyer', sale_process: 'Add',
    partial_check: 'true', partial_balance: 12, payment_pending: 28, payment_status: 'Partialy Paid',
    sales_total: 40, multi_payment: { Cash: 12 },
    items: [{ item_id: new ObjectId(), item_name: 'Bread', item_quantity: 1 }],
    ...fields,
  };
  const matches = [sale];
  const updateOne = jest.fn(async () => ({ matchedCount: 1 }));
  const db = { collection: name => ({
    find: filter => ({ limit: () => ({ toArray: async () => name === 'sales' ?
      matches.filter(row => Object.keys(filter).every(key => String(row[key]) === String(filter[key]))) :
      ledger }) }),
    findOne: async () => sale, updateOne,
  }) };
  const save = jest.fn(async (payload, id, action, context, options) => {
    sale.balance_collection_id = options.balanceCash.receipt;
    Object.assign(sale, { payment_pending: 0, partial_balance: 40, payment_status: 'Paid', updated_date: new Date() });
    return { status: true };
  });
  const review = () => reviewOrSettle(db, scope, { sale_number: sale.sales_id }, false, save);
  const settle = input => reviewOrSettle(db, scope, {
    sale_number: sale.sales_id, settle_balance: String(sale._id), sales_total: 28, idempotencyKey: 'attempt', ...input,
  }, true, save);
  return { scope, sale, matches, review, settle, save, updateOne };
}

test.each([
  { cashregister_id: 'other' }, { table_number: '4' }, { wallet_amount: 3 }, { tip_amount: 1 },
  { items_return: [{}] }, { sale_process: 'Hold' }, { payment_pending: 25 }, { multi_payment: { Cash: 8 } },
])('refuses incompatible receipts %j', async fields => {
  expect((await fixture(fields).review()).status).toBe(409);
});

test('requires exactly one authorized receipt and matching ledger row', async () => {
  const { scope, sale, matches, review } = fixture();
  matches.push({ ...sale, _id: new ObjectId() });
  expect((await review()).status).toBe(404);
  matches.pop();
  scope.branchId = new ObjectId();
  expect((await review()).status).toBe(404);
  for (const ledger of [[], [{ pending: 29 }], [{ pending: 28 }, { pending: 28 }]])
    expect((await fixture({}, ledger).review()).status).toBe(409);
});

test('only a matching cashier and request can recover the original payment', async () => {
  const { scope, review, settle, save } = fixture();
  const { revision, paid, due } = (await review()).body;
  expect([paid, due]).toEqual([12, 28]);
  expect((await settle({ revision, sales_total: 40 })).status).toBe(409);
  expect((await settle({ revision, customer_id: 'other', items: [] })).status).toBe(200);
  expect(save.mock.calls[0][0]).toMatchObject({ customer_name: 'Buyer', multi_payment: { Cash: 28 } });
  expect((await settle({ revision })).status).toBe(200);
  expect((await settle({ revision, idempotencyKey: 'another' })).status).toBe(409);
  scope.userId = new ObjectId();
  expect((await settle({ revision })).status).toBe(409);
  expect(save).toHaveBeenCalledTimes(1);
});

test('a changed bill cannot use the old review', async () => {
  const { sale, review, settle, save } = fixture();
  const { revision } = (await review()).body;
  sale.items[0].item_quantity = 2;
  expect((await settle({ revision })).body.data).toEqual({ submission_outcome: 'not_saved', request_id: 'attempt' });
  expect(save).not.toHaveBeenCalled();
});

test('retry repairs only the reviewed customer debit with a conditional update', async () => {
  const original = { _id: new ObjectId(), pending: 28, amount: 0 };
  const { scope, sale, review, settle, updateOne, save } = fixture({}, [original]);
  const { revision } = (await review()).body;
  await settle({ revision });
  const replay = await settle({ revision });
  expect(replay.body.data.collection_review_required).toBeUndefined();
  expect(updateOne).toHaveBeenCalledWith({
    _id: original._id, sale_id: sale._id, branch_id: scope.branchId, license: scope.licenseId,
    customer_id: sale.customer_id, type: 'out', $expr: { $eq: ['$$ROOT', { $literal: original }] },
  }, { $set: { pending: 0, updated_date: sale.updated_date } });
  original.pending = 0;
  await settle({ revision });
  expect(save).toHaveBeenCalledTimes(1);
  expect(updateOne).toHaveBeenCalledTimes(1);
});

test.each(['changed', 'replaced', 'corrected', 'other device', 'missing', 'duplicate', 'lost shift'])(
  'recovery requests review without rewriting a %s record', async reason => {
    const ledger = [{ _id: new ObjectId(), pending: 28 }];
    const { scope, sale, review, settle, updateOne, save } = fixture({}, ledger);
    const { revision } = (await review()).body;
    await settle({ revision });
    if (reason === 'changed') ledger[0].pending = 15;
    if (reason === 'replaced') ledger[0]._id = new ObjectId();
    if (reason === 'corrected') sale.payment_correction_pending = true;
    if (reason === 'other device') scope.deviceId = 'other';
    if (reason === 'missing') ledger.pop();
    if (reason === 'duplicate') ledger.push({ ...ledger[0] });
    if (reason === 'lost shift') scope.registerUnavailable = true;
    const replay = await settle({ revision });
    expect(replay.body.data.collection_review_required).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(updateOne).not.toHaveBeenCalled();
  }
);

test('a lost ledger write race retains the saved receipt and flags manual review', async () => {
  const { review, settle, updateOne, save } = fixture();
  const { revision } = (await review()).body;
  await settle({ revision });
  updateOne.mockResolvedValueOnce({ matchedCount: 0 }).mockRejectedValueOnce(new Error('Unavailable'));
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await settle({ revision });
    expect(result.body.type).toBe('success');
    expect(result.body.data.collection_review_required).toBe(true);
  }
  expect(save).toHaveBeenCalledTimes(1);
});

test('manual collection requires an eligible reviewed method and the exact balance', async () => {
  const { scope, review, settle, save } = fixture();
  expect((await review()).body.manualRevision).toBeUndefined();
  scope.manualMethods = ['Card'];
  const { revision, manualRevision, manualMethods } = (await review()).body;
  expect(manualMethods).toEqual(['Card']);
  expect(manualRevision).not.toBe(revision);
  const payment = { revision: manualRevision, multi_payment: { Cash: 9.75, Card: 18.25 } };
  for (const invalid of [
    { ...payment, revision }, { revision: manualRevision },
    ...[null, {}, [], { Cash: 28 }, { Card: 27.99 }, { Card: 28.01 }, { Card: 28.001 },
      { Card: '28' }, { Card: 30, Cash: -2 }, { Wallet: 28 }, { Card: 8, Other: 20 }]
      .map(multi_payment => ({ revision: manualRevision, multi_payment })),
  ]) {
    expect((await settle(invalid)).body.data).toMatchObject({ submission_outcome: 'not_saved', request_id: 'attempt' });
  }
  scope.manualMethods = [];
  expect((await settle(payment)).status).toBe(409);
  expect(save).not.toHaveBeenCalled();
  scope.manualMethods = ['Card'];
  expect((await settle(payment)).status).toBe(200);
  expect(save.mock.calls[0][0]).toMatchObject({
    multi_payment: payment.multi_payment, payment_mode: 'Cash, Card', collect_balance: 28, partial_balance: 28,
  });
  // Recover a committed request before rechecking availability. The amount alone
  // cannot identify a receipt when another allocation would move drawer cash.
  scope.manualMethods = [];
  expect((await settle(payment)).status).toBe(200);
  expect((await settle({ ...payment, multi_payment: { Card: 28 } })).status).toBe(409);
  expect((await settle({ revision })).status).toBe(409);
  expect(save).toHaveBeenCalledTimes(1);
});
