'use strict';

const { ObjectId } = require('mongodb');
const { reviewOrSettle } = require('../../../src/services/balance-sale');

function fixture(fields = {}, ledger = [{ pending: 28 }]) {
  const scope = { userId: new ObjectId(), licenseId: new ObjectId(), branchId: new ObjectId() };
  const sale = {
    _id: new ObjectId(), sales_id: 'S-4', branch_id: scope.branchId, license: scope.licenseId,
    customer_id: new ObjectId(), customer_name: 'Buyer', sale_process: 'Add',
    partial_check: 'true', partial_balance: 12, payment_pending: 28, payment_status: 'Partialy Paid',
    sales_total: 40, multi_payment: { Cash: 12 },
    items: [{ item_id: new ObjectId(), item_name: 'Bread', item_quantity: 1 }],
    ...fields,
  };
  const matches = [sale];
  const db = { collection: name => ({
    find: filter => ({ limit: () => ({ toArray: async () => name === 'sales' ?
      matches.filter(row => Object.keys(filter).every(key => String(row[key]) === String(filter[key]))) :
      ledger }) }),
    findOne: async () => sale,
  }) };
  const save = jest.fn(async (payload, id, action, context, options) => {
    sale.balance_collection_id = options.balanceCash.receipt;
    sale.payment_pending = 0;
    return { status: true };
  });
  const review = () => reviewOrSettle(db, scope, { sale_number: sale.sales_id }, false, save);
  const settle = input => reviewOrSettle(db, scope, {
    sale_number: sale.sales_id, settle_balance: String(sale._id), sales_total: 28, idempotencyKey: 'attempt', ...input,
  }, true, save);
  return { scope, sale, matches, review, settle, save };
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
