'use strict';
const { ObjectId } = require('mongodb');
const { review } = require('../../../src/services/modern-return');

function fixture(patch = {}) {
  const scope = {
    licenseId: new ObjectId(),
    branchId: new ObjectId(),
    register: { id: String(new ObjectId()) },
    branchSettings: { currency: 'INR' },
  };
  const sale = {
    _id: new ObjectId(),
    sales_id: 'TEST-1',
    sale_process: 'Add',
    payment_status: 'Paid',
    items: [
      {
        item_id: String(new ObjectId()),
        item_name: 'Croissant',
        item_quantity: 2,
        item_price: 40,
        total_amount: 80,
      },
    ],
    sales_total: 72,
    extra_discount_type: 'percent',
    extra_discount: 10,
    sale_extra_discount: 8,
    multi_payment: { Cash: 72 },
    items_return: [],
    ...patch,
  };
  const findOne = jest.fn(async () => sale);
  const db = {
    collection: (name) => {
      expect(name).toBe('sales');
      return { findOne };
    },
  };
  const id = String(sale._id);
  const call = (input = {}, record = false) => review(db, scope, { id, ...input }, record);
  return { scope, sale, call, findOne };
}

test('a scoped cash quote needs a separate unchanged confirmation and carries only authoritative lines', async () => {
  const { call, scope, sale, findOne } = fixture({ customer_phone: 'private', cost: 123 });
  const { body } = await call();
  expect(findOne).toHaveBeenCalledWith(
    expect.objectContaining({
      _id: sale._id,
      license: scope.licenseId,
      branch_id: scope.branchId,
      is_deleted: { $ne: true },
    })
  );
  expect(JSON.stringify(body)).not.toContain('private');
  const selected = { revision: body.revision, lines: [{ key: body.lines[0].key, quantity: 1 }] };
  expect((await call(selected, true)).status).toBe(409);
  const quote = await call(selected);
  expect(quote.body.amount).toBe(36);
  expect(quote.command).toBeUndefined();
  const confirmation = {
    ...selected,
    confirm: quote.body.confirm,
    refund_preview: 900,
    return_register_id: 'other',
  };
  const { command } = await call(confirmation, true);
  expect(command.refund_preview).toBe(36);
  expect(command.return_register_id).toBe(scope.register.id);
  expect(command.items_return[0].item_quantity).toBe(1);
  expect(
    (await call({ ...confirmation, lines: [{ key: body.lines[0].key, quantity: 2 }] }, true)).status
  ).toBe(409);
  sale.items[0].item_price = 41;
  expect((await call(confirmation, true)).status).toBe(409);
});

test.each([
  { multi_payment: { Cash: 50, Card: 22 } },
  { multi_payment: { Card: 72 } },
  { wallet_amount: 12 },
  { payment_status: 'Unpaid' },
  { payment_pending: 2 },
  { loyalty_redeem_points: 1 },
  { sale_process: 'FullReturn' },
  { payment_correction_pending: true },
  {
    items_return: [
      { returnArray: { returnId: 'R', itemsTotalAmount: 36, review_required: ['stock'] } },
    ],
  },
])('non-cash or unresolved bill stays read-only %j', async (patch) => {
  const { call } = fixture(patch);
  expect((await call()).body.unavailable).toBe(true);
  expect((await call({}, true)).status).toBe(409);
});

test('invalid quantities and duplicate lines cannot be confirmed', async () => {
  const { call } = fixture();
  const { body } = await call();
  const key = body.lines[0].key;
  for (const quantity of [0, 3, 0.0001, -1, '1']) {
    expect((await call({ revision: body.revision, lines: [{ key, quantity }] })).status).toBe(409);
  }
  expect(
    (
      await call({
        revision: body.revision,
        lines: [
          { key, quantity: 1 },
          { key, quantity: 1 },
        ],
      })
    ).status
  ).toBe(409);
});
