'use strict';

const { ObjectId } = require('mongodb');
const { offer, correct } = require('../../../src/services/retail-correction');

const sale = {
  _id: new ObjectId(), customer_id: new ObjectId(), updated_date: new Date(),
  payment_mode: 'Cash', sales_total: 40, partial_balance: 40, multi_payment: { Cash: 40 },
  payment_pending: 0, payment_status: 'Paid', sale_process: 'Add', cashregister_id: 'shift',
  items: [{ item_id: new ObjectId(), item_unit: 'Pc', item_quantity: 1, unit_conversion: { whole_units: true } }],
};
const scope = { branchId: new ObjectId(), licenseId: new ObjectId(), register: { id: 'shift' }, branchSettings: {} };
const findOne = jest.fn(async () => sale);
const db = { collection: name => name === 'sales' ? { findOne } : { findOne: async () => null } };

test.each([
  { payment_mode: 'Card' }, { multi_payment: { Cash: 30, Card: 10 } }, { manual_card_amount: 1 },
  { channel: 'kiosk' }, { cashregister_id: 'other' }, { is_deleted: true }, { partial_balance: 20 },
  { payment_status: 'Unpaid' }, { sale_process: 'Hold' }, { items_return: [{}] }, { sale_process: 'PartialReturn' },
  { hold_settlement_id: 'paid' }, { balance_collection_id: 'paid' }, { payment_correction_pending: true },
  { exchange_origin: { sale_id: 'original' } }, { source_invoice_id: 'invoice' }, { source_quote_id: 'quote' }, { wallet_amount: 4 }, { coupon_code: 'test' },
  { discount: 5 }, { loyalty_redeem_points: 1 }, { captain_payment_plan: 'plan' }, { extension_stock_operation: {} },
])('withholds direct cash corrections for %j', async patch => {
  expect(await offer(db, { ...sale, ...patch }, scope)).toBeNull();
});

test('only offers reproducible discount terms and exposes no approval or notes', async () => {
  const item = { ...sale.items[0], item_discount: 2, sale_inline_discount_value: 2 };
  const original = { ...sale, items: [item], discount: 2, extra_discount: 10,
    extra_discount_type: 'percent', discount_description: 'Sample reason' };
  const details = await offer(db, original, scope);
  expect(details).toMatchObject({ order: { type: 'percent', value: 10 }, lines: [{ fixed: 2 }] });
  expect(details.discount_description).toBeUndefined();
  for (const patch of [
    { extra_discount_type: 'unknown' }, { items: [{ ...item, item_discount: 4 }] },
    { items: [{ ...item, sale_inline_discount_pervalue: 5 }] }, { extra_discount: -1 },
    { items: [{ ...item, sale_inline_discount_value: undefined }] },
  ]) expect(await offer(db, { ...original, ...patch }, scope)).toBeNull();
});

test.each(['transaction', 'loyalty_ledger'])('refuses a linked %s even after a receipt was opened', async name => {
  const linked = { collection: key => key === name ? { findOne: async () => ({}) } : db.collection(key) };
  const { revision } = await offer(db, sale, scope);
  const result = await correct(linked, scope, { id: String(sale._id), revision, quantities: [2], register_id: 'shift' }, false);
  expect(result.status).toBe(409);
});

test('rebuilds from branch snapshot, refuses changed terms and validates units before pricing', async () => {
  const { revision } = await offer(db, sale, scope);
  const input = { id: String(sale._id), register_id: 'shift', revision, quantities: [2],
    payment_mode: 'Card', extra_discount: 10, customer_id: 'other', sales_total: 0 };
  const price = jest.fn(async () => ({ status: true, data: { header: { salesTotalForDoc: 80 }, items: [{ total: 80 }] } }));
  for (const patch of [{ quantities: [] }, { quantities: [-1] }, { quantities: [1] }, { quantities: [1.5] },
    { quantities: [2, 3] }, { quantities: [100001] }, { revision: 'old' }, { register_id: 'other' }]) {
    expect((await correct(db, scope, { ...input, ...patch }, false, price)).status).toBeGreaterThanOrEqual(400);
  }
  expect(price).not.toHaveBeenCalled();
  const review = await correct(db, scope, input, false, price);
  expect(findOne).toHaveBeenCalledWith({ _id: sale._id, branch_id: scope.branchId, license: scope.licenseId });
  expect(review.body.total).toBe(80);
  await correct(db, scope, { ...input, ...review.body }, true, price);
  expect(price.mock.calls[1][0]).toMatchObject({ customer_id: String(sale.customer_id), extra_discount: 0,
    payment_mode: 'Cash', sales_total: 80, multi_payment: { Cash: 80 }, retail_original_total: 40,
    items: [{ item_id: String(sale.items[0].item_id), item_quantity: 2 }] });
  expect(price.mock.calls[1][4]).toMatchObject({ preview: false, retailCash: { pricing: review.body.pricing, snapshot: sale } });
  findOne.mockResolvedValueOnce({ ...sale, customer_name: 'Changed' });
  expect((await correct(db, scope, { ...input, ...review.body }, true, price)).status).toBe(409);
  expect(price).toHaveBeenCalledTimes(2);
});
