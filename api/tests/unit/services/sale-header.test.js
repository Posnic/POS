'use strict';
const { calculateSaleHeader, percentageSplit } = require('../../../src/services/sale-header');

describe('canonical sale header used by checkout and decision previews', () => {
  test.each([
    [0, 105, 10, 95],
    [2, 10.35, 1.03, 9.32],
    [2, 60.05, 6, 54.05],
    [3, 1.035, 0.103, 0.932],
    [4, 0.1035, 0.0103, 0.0932],
  ])(
    'posted discount reconciles with the checkout total at %i decimals',
    (currencyDigits, subtotal, discount, total) => {
      const header = calculateSaleHeader(
        { extra_discount: 10, extra_discount_type: 'percent' },
        subtotal,
        { roundOff: false, branchSettings: { currencyDigits } }
      );
      expect(header.salesTotalForDoc).toBe(total);
      expect(header.salesExtraDiscount).toBe(discount);
      const factor = 10 ** currencyDigits;
      expect(Math.round(discount * factor) + Math.round(total * factor)).toBe(
        Math.round(subtotal * factor)
      );
    }
  );
  test('manual, coupon and loyalty discounts reduce the same running amount in order', () => {
    const result = calculateSaleHeader(
      {
        extra_discount: 10,
        coupon_code: ' welcome ',
        coupon_discount_value: 5,
        loyalty_redeem_value: 5,
        loyalty_redeem_points: 50,
      },
      100,
      { roundOff: false }
    );
    expect(result).toMatchObject({
      salesExtraDiscount: 10,
      couponCode: 'WELCOME',
      couponDiscountValue: 5,
      loyaltyRedeemValue: 5,
      loyaltyRedeemPoints: 50,
      salesTotalForDoc: 80,
      itemsTotalForDoc: 80,
      roundOffForDoc: 0,
    });
  });
  test('percentage discounts preserve raw calculation before the existing branch round-off rule', () => {
    const data = { extra_discount: 12.5, extra_discount_type: 'percent' };
    expect(calculateSaleHeader(data, 199.99, { roundOff: false })).toMatchObject({
      salesTotalForDoc: 174.99,
      itemsTotalForDoc: 174.99,
      roundOffForDoc: 0,
    });
    expect(calculateSaleHeader(data, 199.99, { roundOff: true })).toMatchObject({
      salesTotalForDoc: 175,
      itemsTotalForDoc: 175,
      roundOffForDoc: 0.01,
    });
  });
  test('validated coupon and loyalty values cannot each spend the original total again', () => {
    expect(
      calculateSaleHeader({ coupon_discount_value: 80, loyalty_redeem_value: 80 }, 100, {
        roundOff: false,
      })
    ).toMatchObject({ couponDiscountValue: 80, loyaltyRedeemValue: 20, salesTotalForDoc: 0 });
  });
  test('tips and display totals do not alter the server-calculated sale amount', () => {
    expect(
      calculateSaleHeader({ sales_total: 99999, tip_amount: 25, tip_in_total: 'true' }, 100, {
        roundOff: false,
      }).salesTotalForDoc
    ).toBe(100);
  });
});

test.each([-1, 101, Infinity, 'bad', '20abc'])('rejects invalid percent discount %s', (value) => {
  expect(() =>
    calculateSaleHeader({ extra_discount: value, extra_discount_type: 'percent' }, 100, {})
  ).toThrow();
});
test('full discount leaves additional charges payable and never discounts them', () => {
  expect(
    calculateSaleHeader({ extra_discount: 100, extra_discount_type: 'percent' }, 100, {
      outletCharge: 20.05,
    }).salesTotalForDoc
  ).toBe(20.05);
  expect(() => calculateSaleHeader({ extra_discount: 101 }, 100, {})).toThrow();
});

test('line aggregation preserves decimal ties, signs, tiny quantities and item order', () => {
  const { sumSaleLines } = require('../../../src/services/sale-header');
  const sum = (values) =>
    sumSaleLines(
      values.map((total) => ({ total })),
      'total'
    );
  expect(sum([65.835, 6.3])).toBe(72.135);
  expect(sum([6.3, 65.835])).toBe(72.135);
  expect(sum([0.1, 0.2, -0.3])).toBe(0);
  expect(sum([1e-7, 1e-7])).toBe(2e-7);
  expect(sum([1e21, -1e21, 0.01])).toBe(0.01);
  expect(sum([1, NaN])).toBeNaN();
});

test('decimal half units survive binary multiplication without moving nearby amounts', () => {
  const { roundSaleTotal } = require('../../../src/services/sale-header');
  expect(roundSaleTotal(71.085, false)).toEqual({ total: 71.09, roundOff: 0 });
  expect(roundSaleTotal(71.085, true)).toEqual({ total: 71, roundOff: -0.09 });
  expect(roundSaleTotal(71.08499999999998, false).total).toBe(71.08);
  expect(roundSaleTotal(1.005, false).total).toBe(1.01);
  expect(roundSaleTotal(1.0005, false, 3).total).toBe(1.001);
});

test('rounding normalizes currency precision before nearest-unit rounding', () => {
  const { roundSaleTotal } = require('../../../src/services/sale-header');
  expect(roundSaleTotal(100.499999999, true)).toEqual({ total: 101, roundOff: 0.5 });
  expect(roundSaleTotal(100.49, true)).toEqual({ total: 100, roundOff: -0.49 });
  expect(roundSaleTotal(100.5, false)).toEqual({ total: 100.5, roundOff: 0 });
  expect(roundSaleTotal(100.5, undefined)).toEqual({ total: 100.5, roundOff: 0 });
});

test('percentage target preserves the exact payable amount when the displayed rate repeats', () => {
  const result = calculateSaleHeader(
    { extra_discount: 16.6666666667, extra_discount_type: 'percent' },
    1200,
    {}
  );
  expect(result.salesTotalForDoc).toBe(1000);
  expect(result.salesExtraDiscount).toBeCloseTo(200, 2);
  expect(result.extraDiscount).toBe(16.6666666667);
});

test.each([
  [0, 1200, 16.6666666667, 1000],
  [3, 1.2, 16.6666666667, 1],
  [2, 100, 0.005, 100],
  [2, 100, 0.005001, 99.99],
  [2, 100, 1e-7, 100],
])(
  'payable with %i digits on %f at %f percent conserves the subtotal',
  (currencyDigits, subtotal, rate, total) => {
    const result = calculateSaleHeader(
      { extra_discount: rate, extra_discount_type: 'percent' },
      subtotal,
      { roundOff: false, branchSettings: { currencyDigits } }
    );
    expect(result.salesTotalForDoc).toBe(total);
    expect(result.salesExtraDiscount + result.salesTotalForDoc).toBeCloseTo(subtotal, 8);
    expect(percentageSplit(subtotal, rate, currencyDigits)).toEqual({
      payable: result.salesTotalForDoc,
      discount: result.salesExtraDiscount,
    });
  }
);
