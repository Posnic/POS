'use strict';
const { review, scope } = require('../../../src/services/checkout-discounts');
const { computeLineTax } = require('../../../src/services/tax-engine');
const { DEFAULT_ROLES } = require('../../../src/constants/roles.constants');
const { canPos } = require('../../../src/utils/pos-permission.util');

const line = (automatic, applied, amount = false, factor = 100, tax = 0, type = 'exclusive') => {
  const calc = (value) =>
    computeLineTax({
      sellingPrice: 1000,
      itemQuantity: 2,
      itemAmount: 2000,
      itemTax: tax,
      taxType: type,
      currencyFactor: factor,
      discountPercentage: amount ? 0 : value,
      discountAmount: amount ? value : 0,
    }).total;
  return {
    item: { item_id: 'a', item_quantity: 2 },
    baseline: calc(automatic),
    total: calc(applied),
    discountPercentage: amount ? 0 : applied,
    discountAmount: amount ? applied : 0,
    cataloguePercentage: amount ? 0 : automatic,
    catalogueAmount: amount ? automatic : 0,
  };
};

test.each([1, 100, 1000])(
  'catalogue discounts are independent of currency precision %i',
  (factor) => {
    for (const type of ['inclusive', 'exclusive'])
      for (const tax of [0, 5, 20])
        for (const amount of [true, false]) {
          const l = line(amount ? 100 : 10, amount ? 100 : 10, amount, factor, tax, type);
          expect(review([l], {})).toEqual({ changes: [], percent: 0 });
          if (!tax) expect(l.total).toBe(1800);
        }
  }
);
test('replacement and cart discounts use incremental net savings, not client totals', () => {
  const manual = line(0, 10);
  expect(review([manual], { automatic: true, sales_sub_total: 9999999 }).percent).toBeCloseTo(10);
  expect(review([line(10, 19)], {}).percent).toBeCloseTo(10);
  expect(review([line(100, 190, true)], {}).percent).toBeCloseTo(10);
  expect(review([line(10, 10)], { extra_discount: 180 }).percent).toBeCloseTo(10);
  expect(
    review([line(10, 19)], { extra_discount: 10, extra_discount_type: 'percent' }).percent
  ).toBeCloseTo(19);
  expect(
    review(
      [manual],
      {},
      { sale_process: 'Hold', items: [{ ...manual.item, item_discount_percentage: 10 }] }
    ).changes
  ).toHaveLength(1);
});
test('discount authority remains explicit for cashiers and custom staff', () => {
  for (const role of DEFAULT_ROLES) {
    expect(canPos({ access: { pos: role.pos } }, 'discount_apply')).toBe(
      ['owner', 'admin', 'store_manager', 'shift_supervisor'].includes(role.key)
    );
  }
  expect(canPos({ access: { pos: {} } }, 'discount_apply')).toBe(false);
  expect(canPos({ access: {} }, 'discount_apply')).toBe(true);
});
test('approval scope changes with the branch, basket, customer or retry identity', () => {
  const payload = {
    idempotencyKey: 'one',
    items: [{ item_id: 'a', item_quantity: 2 }],
    extra_discount: 30,
  };
  const branch = 'a'.repeat(24);
  const key = scope(branch, payload);
  expect(key).toMatch(/^a{24}\.[a-f0-9]{64}$/);
  expect(scope('b'.repeat(24), payload)).not.toBe(key);
  expect(scope(null, payload)).toBeNull();
  expect(scope({ branch_id: branch }, payload)).toBeNull();
  expect(scope(branch, { ...payload, email: 'sample@example.org' })).toBe(key);
  for (const change of [
    { idempotencyKey: 'two' },
    { customer_id: 'new' },
    { extra_discount: 31 },
    { items: [{ item_id: 'a', item_quantity: 1 }] },
  ])
    expect(scope(branch, { ...payload, ...change })).not.toBe(key);
});
