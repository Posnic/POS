'use strict';

/*
 * The manager-approval cap on discounts, and the parsing bug that broke it.
 *
 * The sale screen sends totals as DISPLAY text taken straight from the
 * totals row - "1,459.00", not 1459. Number.parseFloat stops at the comma
 * and yields 1, so a 34-rupee line discount was measured as 3400% of the
 * bill. Every discounted sale over a thousand rupees therefore demanded
 * manager approval, including for an owner whose cap is 100%.
 *
 * The cap was broken in exactly the direction that matters: it passed the
 * small bills and blocked the large ones.
 */

const {
  estimateManualDiscountPct: estimate,
} = require('../../../src/controllers/sales.controller');

describe('manual discount percentage estimate', () => {
  test('the estimator is actually exported - otherwise everything below is vacuous', () => {
    expect(typeof estimate).toBe('function');
  });

  test("the owner's real bill: 34 off 1,459.00 is 2.3%, not 3400%", () => {
    const pct = estimate({
      sales_sub_total: '1,459.00',
      items: [
        { item_id: 'a', item_discount: 0, item_discount_percentage: 0 },
        { item_id: 'b', item_discount: '34', item_discount_percentage: 0 },
      ],
    });
    expect(pct).toBeCloseTo(2.33, 1);
    expect(pct).toBeLessThan(100);
  });

  test('a plain number subtotal behaves identically', () => {
    const formatted = estimate({
      sales_sub_total: '1,459.00',
      items: [{ item_id: 'b', item_discount: '34' }],
    });
    const plain = estimate({
      sales_sub_total: 1459,
      items: [{ item_id: 'b', item_discount: 34 }],
    });
    expect(formatted).toBeCloseTo(plain, 6);
  });

  test('a European-formatted total parses too', () => {
    // "1.459,00" - dot groups thousands, comma is the decimal
    const pct = estimate({
      sales_sub_total: '1.459,00',
      items: [{ item_id: 'b', item_discount: '34' }],
    });
    expect(pct).toBeCloseTo(2.33, 1);
  });

  test('a currency-prefixed total parses', () => {
    const pct = estimate({
      sales_sub_total: '₹ 1,459.00',
      items: [{ item_id: 'b', item_discount: '34' }],
    });
    expect(pct).toBeCloseTo(2.33, 1);
  });

  test('a genuinely deep discount is still reported as deep', () => {
    // the cap must keep working - this is not a licence to discount freely
    const pct = estimate({
      sales_sub_total: '1,000.00',
      items: [{ item_id: 'b', item_discount: '800' }],
    });
    expect(pct).toBeCloseTo(80, 1);
  });

  test('a percentage line discount is taken at face value', () => {
    const pct = estimate({
      sales_sub_total: '5,000.00',
      items: [{ item_id: 'b', item_discount_percentage: '40' }],
    });
    expect(pct).toBeCloseTo(40, 1);
  });

  test('a percent-typed bill discount counts as that percent', () => {
    const pct = estimate({
      sales_sub_total: '2,500.00',
      extra_discount: '15',
      extra_discount_type: 'percent',
      items: [],
    });
    expect(pct).toBeCloseTo(15, 1);
  });

  test('an amount-typed bill discount is measured against the real subtotal', () => {
    const pct = estimate({
      sales_sub_total: '2,000.00',
      extra_discount: '100',
      extra_discount_type: 'price',
      items: [],
    });
    expect(pct).toBeCloseTo(5, 1);
  });
});

describe('cashier guidance and final sale approval', () => {
  const sales = require('../../../src/controllers/sales.controller');
  const payload = { extra_discount: 10, extra_discount_type: 'price', sales_sub_total: 80 };
  test.each([
    [true, 0, false],
    [true, 12.5, false],
    [true, 12, true],
    [false, 0, true],
  ])('apply %s with cap %s requires approval %s', (allowed, cap, expected) => {
    const user = {
      usertype: 'cashier',
      access: { pos: { discount_apply: allowed, discount_max_percent: cap } },
    };
    expect(sales.manualDiscountPolicy(user, payload).needsApproval).toBe(expected);
    expect(sales.discountNeedsApproval({ user }, payload, { discounts: [payload] })).toBe(expected);
    expect(sales.discountNeedsApproval({ user }, payload, { discounts: [] })).toBe(false);
  });
});

test('the original fixed discount can cross the cap when quantity is reduced', () => {
  const sales = require('../../../src/controllers/sales.controller');
  const user = { usertype: 'cashier', access: { pos: { discount_apply: true, discount_max_percent: 10 } } };
  const review = sales.retailDiscountReview({ user });
  const priced = {
    header: { extraDiscount: 6, salesExtraDiscount: 6, salesTotalForDoc: 34 },
    items: [{ quantity: 1 }], lineDiscount: 0, orderDiscountType: 'price', subtotal: 40,
  };
  expect(review.check(priced)).toBe(false);
  expect(review.policy).toEqual({ needsApproval: true, cap: 10, percent: 15 });
  expect(review.check({ ...priced, subtotal: 80, items: [{ quantity: 2 }] })).toBe(true);
  expect(review.check({ ...priced, orderDiscountType: 'percent' })).toBe(true);
});

test('count all fixed selling-unit discounts together with a fixed order discount', () => {
  expect(estimate({
    sales_sub_total: 80,
    items: [{ item_quantity: '2', sale_inline_discount_value: 4 }],
    extra_discount: 2,
    extra_discount_type: 'price',
  })).toBe(12.5);
});

test('invoice cap compares all reductions to gross and preserves the line percent ceiling', () => {
  const user = { usertype: 'cashier', access: { pos: { discount_apply: true, discount_max_percent: 5 } } };
  const { allowLines } = require('../../../src/controllers/invoice-pricing')({ user });
  const line = { qty: 2, unit_price: 50, discount: { type: 'amount', value: 5, computed: 5 } };
  expect(allowLines({ items: [line], subtotal: 95 })).toBe(true);
  expect(allowLines({ items: [line], discount: { computed: 0.01 } })).toBe(false);
  const percent = { ...line, discount: { type: 'percent', value: 4, computed: 4 } };
  expect(allowLines({ items: [percent], discount: { computed: 2 } })).toBe(false);
  expect(allowLines({ items: [percent], charges: [{ sign: -1, computed: 2 }] })).toBe(false);
  expect(allowLines({ items: [percent], discount: { computed: 1 } })).toBe(true);
  expect(allowLines({ items: [{...line, unit_price: 500, discount: null},
    { ...percent, discount: { type: 'percent', value: 10, computed: 10 } }] })).toBe(false);
});
