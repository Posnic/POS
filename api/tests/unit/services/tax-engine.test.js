'use strict';

/**
 * The line-tax engine's contract (T1). These vectors pin the six field-
 * proven branches to hand-computed values from the exact formulas in
 * sale.service.js:357-551. A call site swapped onto the engine must keep
 * this suite AND the full sale suite green - that is the parity gate.
 */

const { computeLineTax } = require('../../../src/services/tax-engine');

const line = (over) => ({
  sellingPrice: 100,
  itemQuantity: 2,
  itemAmount: 200,
  itemTax: 0,
  taxType: '',
  discountAmount: 0,
  discountPercentage: 0,
  ...over,
});

describe('computeLineTax - the six branches, hand-computed', () => {
  test('exclusive + amount discount', () => {
    // subTotal = 200 - 10*2 = 180; tax = 18% of 180 = 32.4; total 212.4
    const r = computeLineTax(line({ itemTax: 18, taxType: 'exclusive', discountAmount: 10 }));
    expect(r.tax).toBeCloseTo(32.4, 10);
    expect(r.total).toBeCloseTo(212.4, 10);
    expect(r.discount).toBe(20);
    expect(r.subtotal).toBe(200);
    expect(r.taxForItem).toBe(32.4);
  });

  test('inclusive + amount discount', () => {
    // tax_price = 100*18/118 = 15.254237...; net unit = 84.745763...
    // net line = 169.491525; after discount 149.491525
    // total = 149.491525 * 1.18 = 176.4; tax = 26.9084746...
    const r = computeLineTax(line({ itemTax: 18, taxType: 'inclusive', discountAmount: 10 }));
    expect(r.total).toBeCloseTo(176.4, 6);
    expect(r.tax).toBeCloseTo(26.9084745762711, 8);
    expect(r.discount).toBe(20);
    expect(r.taxForItem).toBe(26.91);
  });

  test('exclusive + percent discount', () => {
    // after 10%: 180; tax 32.4; total 212.4; discount 20; subtotal 200
    const r = computeLineTax(line({ itemTax: 18, taxType: 'exclusive', discountPercentage: 10 }));
    expect(r.total).toBeCloseTo(212.4, 10);
    expect(r.tax).toBeCloseTo(32.4, 10);
    expect(r.discount).toBeCloseTo(20, 10);
    expect(r.subtotal).toBeCloseTo(200, 10);
  });

  test('inclusive + percent discount', () => {
    // net line 169.491525; discount 16.9491525; taxable 152.542372
    // tax = 27.4576271; TOTAL stays the discounted gross: 180
    const r = computeLineTax(line({ itemTax: 18, taxType: 'inclusive', discountPercentage: 10 }));
    expect(r.total).toBeCloseTo(180, 10);
    expect(r.tax).toBeCloseTo(27.457627118644, 8);
    expect(r.discount).toBeCloseTo(16.9491525423729, 8);
    expect(r.subtotal).toBeCloseTo(169.491525423729, 8);
  });

  test('exclusive, no discount', () => {
    const r = computeLineTax(line({ itemTax: 18, taxType: 'exclusive' }));
    expect(r.total).toBeCloseTo(236, 10);
    expect(r.tax).toBeCloseTo(36, 10);
    expect(r.subtotal).toBe(200);
  });

  test('inclusive, no discount', () => {
    // total = gross 200; net = 169.491525; tax = 30.5084746
    const r = computeLineTax(line({ itemTax: 18, taxType: 'inclusive' }));
    expect(r.total).toBe(200);
    expect(r.tax).toBeCloseTo(30.5084745762712, 8);
    expect(r.subtotal).toBeCloseTo(169.491525423729, 8);
  });

  test('discount only, no tax (amount and percent)', () => {
    const a = computeLineTax(line({ discountAmount: 10 }));
    expect(a).toMatchObject({ total: 180, tax: 0, discount: 20, subtotal: 200 });
    const p = computeLineTax(line({ discountPercentage: 10 }));
    expect(p).toMatchObject({ total: 180, tax: 0, discount: 20, subtotal: 200 });
  });

  test('plain line - nothing at all', () => {
    expect(computeLineTax(line({}))).toMatchObject({
      total: 200,
      tax: 0,
      taxForItem: 0,
      discount: 0,
      subtotal: 200,
    });
  });

  test('legacy fallback: rate-less line carrying a GST amount reconstructs the PHP shape', () => {
    // 10% discount on 200 -> lineTotal 180, gst 5.28
    // afterDiscountBeforeTax = 174.72; baseBeforeDiscount = 194.1333...
    // discount = 19.41333...; effective rate = 5.28/174.72*100 = 3.02
    const r = computeLineTax(line({ discountPercentage: 10, gstAmount: 5.28 }));
    expect(r.total).toBeCloseTo(180, 10);
    expect(r.tax).toBe(5.28);
    expect(r.taxForItem).toBe(5.28);
    expect(r.discount).toBeCloseTo(19.4133333333333, 8);
    expect(r.subtotal).toBeCloseTo(194.133333333333, 8);
    expect(r.effectiveTax).toBe(3.02);
    expect(r.effectiveTaxType).toBe('inclusive');
  });

  test('exclusive tax uses exact unit multiplication while preserving raw tax for the basket', () => {
    const input = {
      sellingPrice: 19.95,
      itemAmount: 19.95 * 3,
      itemQuantity: 3,
      itemTax: 10,
      taxType: 'exclusive',
    };
    const r = computeLineTax(input);
    expect(r.total).toBe(65.835);
    expect(r.tax).toBe(5.985);
    expect(r.taxForItem).toBe(5.99);
    expect(computeLineTax({ ...input, itemAmount: 50 }).total).toBe(55);
    expect(computeLineTax({ ...input, currencyFactor: 1000 }).taxForItem).toBe(5.985);
  });

  test.each([1, 100, 1000, 10000])(
    'discounted weighed goods reconcile at currency factor %i',
    (factor) => {
      // 0.75 × 54.80 less 1.00 at 20% exclusive tax.
      const base = {
        currencyFactor: factor,
        sellingPrice: 5480 / factor,
        itemAmount: (5480 / factor) * 0.75,
        itemQuantity: 0.75,
        itemTax: 20,
      };
      const fixed = computeLineTax({
        ...base,
        taxType: 'exclusive',
        discountAmount: 100 / factor,
        discountPercentage: 25,
      });
      expect(fixed.total).toBe(4842 / factor);
      expect(fixed.taxForItem).toBe(807 / factor);
      expect(fixed.discount).toBe(75 / factor);
      // A tax-inclusive unit of 120 contains 20 tax. Reducing the net
      // price by 10 per unit should give the same result as 10 percent.
      const inclusive = {
        ...base,
        sellingPrice: 12000 / factor,
        itemAmount: (12000 / factor) * 0.75,
        taxType: 'inclusive',
      };
      for (const args of [{ discountPercentage: 10 }, { discountAmount: 1000 / factor }]) {
        const priced = computeLineTax({ ...inclusive, ...args });
        expect(priced.total).toBe(8100 / factor);
        expect(priced.taxForItem).toBe(1350 / factor);
        expect(priced.subtotal).toBe(7500 / factor);
        expect(priced.discount).toBe(750 / factor);
      }
      const half = computeLineTax({
        ...base,
        sellingPrice: 1800 / factor,
        itemQuantity: 0.5,
        itemAmount: 900 / factor,
        itemTax: 5,
        taxType: 'exclusive',
        discountPercentage: 10,
      });
      expect(half.taxForItem).toBe(41 / factor);
      expect(half.total).toBe(850.5 / factor);
    }
  );

  test('weighed prices retain precision through inclusive and exclusive line tax', () => {
    let checked = 0;
    for (const factor of [1, 100, 1000, 10000]) {
      for (const price of [101, 812, 1624, 5480, 8060, 10101, 12141, 23890]) {
        for (const grams of [1, 125, 375, 500, 750, 999, 1250, 2500]) {
          for (const bp of [500, 750, 1000, 1200, 1800, 2000]) {
            for (const taxType of ['inclusive', 'exclusive']) {
              const sellingPrice = price / factor,
                itemQuantity = grams / 1000;
              const result = computeLineTax({
                currencyFactor: factor,
                sellingPrice,
                itemQuantity,
                itemAmount: sellingPrice * itemQuantity,
                itemTax: bp / 100,
                taxType,
              });
              const base = BigInt(price * grams);
              const rate = BigInt(bp);
              const divisor = 1000n * (taxType === 'inclusive' ? 10000n + rate : 10000n);
              const rounded = (base * rate + divisor / 2n) / divisor;
              expect(result.taxForItem).toBe(Number(rounded) / factor);
              expect(result.total).toBe(
                Number(base * (10000n + rate)) / Number(divisor * BigInt(factor))
              );
              checked++;
            }
          }
        }
      }
    }
    expect(checked).toBe(3072);
  });

  test('exclusive lines, payable and whole-unit rounding agree with an independent integer calculation', () => {
    const { calculateSaleHeader, sumSaleLines } = require('../../../src/services/sale-header');
    const halfUp = (value, divisor) => Math.floor((value + divisor / 2) / divisor);
    let count = 0;
    const errors = [];
    for (const currencyDigits of [0, 2, 3, 4]) {
      const factor = 10 ** currencyDigits;
      const settings = { currencyDigits };
      for (const cents of [
        1, 5, 15, 25, 35, 99, 105, 145, 1995, 3105, 9999, 10005, 11015, 99055, 99999, 123456,
      ]) {
        for (const itemQuantity of [1, 2, 3, 7, 13]) {
          for (const bp of [100, 250, 500, 750, 1000, 1250, 1800, 2800]) {
            const sellingPrice = cents / factor;
            const line = computeLineTax({
              sellingPrice,
              itemQuantity,
              itemTax: bp / 100,
              taxType: 'exclusive',
              currencyFactor: factor,
              itemAmount: sellingPrice * itemQuantity,
            });
            const taxUnits = cents * itemQuantity * bp;
            const amount = sumSaleLines([line, { total: 525 / factor }], 'total');
            const gross = (cents * itemQuantity + 525) * 10000 + taxUnits;
            for (const discount of [0, 500, 1000, 2500]) {
              const due = halfUp(gross * (10000 - discount), 100000000);
              for (const roundOff of [false, true]) {
                const bill = calculateSaleHeader(
                  { extra_discount_type: 'percent', extra_discount: discount / 100 },
                  amount,
                  { branchSettings: settings, roundOff }
                );
                const expected = roundOff ? halfUp(due, factor) * factor : due;
                count++;
                if (
                  line.taxForItem !== halfUp(taxUnits, 10000) / factor ||
                  bill.salesTotalForDoc !== expected / factor ||
                  bill.roundOffForDoc !== (expected - due) / factor ||
                  bill.beforeManualDiscountForDoc !== halfUp(gross, 10000) / factor
                ) {
                  errors.push({
                    currencyDigits,
                    cents,
                    itemQuantity,
                    bp,
                    discount,
                    roundOff,
                    amount,
                    expected,
                    actual: bill.salesTotalForDoc,
                    rounding: bill.roundOffForDoc,
                  });
                }
              }
            }
          }
        }
      }
    }
    expect(count).toBe(20480);
    expect(errors.slice(0, 5)).toEqual([]);
  });

  test('the deliberate asymmetry: stored line tax rounds, raw tax does not', () => {
    const r = computeLineTax(line({ itemTax: 18, taxType: 'inclusive' }));
    expect(r.taxForItem).toBe(30.51);
    expect(r.tax).not.toBe(r.taxForItem);
  });
});
