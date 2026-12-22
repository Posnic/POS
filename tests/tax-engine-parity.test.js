/*
 * Cross-repo tax engine parity (TAX ROADMAP T1).
 *
 * The api engine and its frontend port must answer IDENTICALLY - the same
 * vectors run through both files, every output field compared exactly.
 * Edit one without the other and this goes red; that is the whole guard
 * that lets the frontend's three former copies die.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const api = require('../api/src/services/tax-engine');
const fe = require('../frontend/static/script/js/core/tax-engine');

const VECTORS = [];
for (const taxType of ['exclusive', 'inclusive']) {
  for (const itemTax of [0, 5, 12, 18, 28, 3.5]) {
    for (const disc of [
      { discountAmount: 0, discountPercentage: 0 },
      { discountAmount: 10, discountPercentage: 0 },
      { discountAmount: 0, discountPercentage: 10 },
      { discountAmount: 2.5, discountPercentage: 0 },
      { discountAmount: 0, discountPercentage: 33.33 },
    ]) {
      for (const qty of [1, 3, 0.75]) {
        VECTORS.push({
          sellingPrice: 199.99,
          itemQuantity: qty,
          itemAmount: 199.99 * qty,
          itemTax,
          taxType,
          gstAmount: 0,
          ...disc,
        });
      }
    }
  }
}
// The legacy GST-amount fallback shapes.
VECTORS.push(
  { sellingPrice: 100, itemQuantity: 2, itemAmount: 200, itemTax: 0, taxType: '', discountAmount: 0, discountPercentage: 10, gstAmount: 5.28 },
  { sellingPrice: 50, itemQuantity: 1, itemAmount: 50, itemTax: 0, taxType: '', discountAmount: 0, discountPercentage: 100, gstAmount: 1 }
);

test(`api engine and frontend port agree on every field across ${VECTORS.length} vectors`, () => {
  for (const v of VECTORS) {
    const a = api.computeLineTax(v);
    const f = fe.computeLineTax(v);
    assert.deepStrictEqual(f, a, 'divergence on vector ' + JSON.stringify(v));
  }
});

test('weighed lines round exact half-cent taxes up after applying discounts', () => {
  // Independent integer calculation for three quarters of a unit at 5%.
  // Tax is 1/21 of an inclusive price or 1/20 of an exclusive price.
  for (const [taxType, cents, percent, expected] of [
    ['inclusive', 5642, 0, 202],
    ['inclusive', 8260, 10, 266],
    ['inclusive', 7672, 25, 206],
    ['exclusive', 5480, 0, 206],
    ['exclusive', 13200, 10, 446],
    ['exclusive', 8480, 25, 239],
  ]) {
    const denominator = 4 * 100 * (taxType === 'inclusive' ? 21 : 20);
    for (const delta of [-1, 0, 1]) {
      const numerator = (cents + delta) * 3 * (100 - percent);
      const rounded = Math.floor((numerator + denominator / 2) / denominator);
      if (!delta) {
        assert.equal(numerator % denominator, denominator / 2);
        assert.equal(rounded, expected);
      }
      const price = (cents + delta) / 100;
      for (const engine of [api, fe]) {
        const result = engine.computeLineTax({
          sellingPrice: price, itemQuantity: 0.75, itemAmount: price * 0.75,
          taxType, itemTax: 5, discountPercentage: percent, currencyFactor: 100,
        });
        assert.equal(result.taxForItem, rounded / 100, [taxType, cents, percent, delta].join('/'));
      }
    }
  }
});

test('both engines expose the same surface', () => {
  assert.deepStrictEqual(Object.keys(fe).sort(), Object.keys(api).sort());
  assert.strictEqual(fe.round2(30.505), api.round2(30.505));
});

test('whole units match an independent integer tax calculation at each currency precision', () => {
  for (const factor of [1, 10, 100, 1000]) {
    for (const minor of [1, 10, 105, 19999, 78541]) {
      for (const rate of [350, 500, 1825, 2800]) {
        for (const qty of [1, 3, 12]) {
          const price = minor / factor;
          const numerator = BigInt(minor * qty) * BigInt(rate);
          const roundedTax = Number((numerator + 5000n) / 10000n) / factor;
          const gross = Number(BigInt(minor * qty) * 10000n + numerator) / (factor * 10000);
          for (const engine of [api, fe]) {
            const result = engine.computeLineTax({
              sellingPrice: price, itemAmount: price * qty, itemQuantity: qty,
              taxType: 'exclusive', itemTax: rate / 100, currencyFactor: factor,
            });
            assert.strictEqual(result.total, gross);
            assert.strictEqual(result.taxForItem, roundedTax);
          }
        }
      }
    }
  }
});

test('currency precision also applies to discounts, weighed goods and gross unit pricing', () => {
  for (const currencyFactor of [1, 10, 1000]) {
    for (const roundGrossUnit of [false, true]) {
      for (const v of VECTORS) {
        const line = { ...v, currencyFactor, roundGrossUnit };
        assert.deepStrictEqual(fe.computeLineTax(line), api.computeLineTax(line), JSON.stringify(line));
      }
    }
  }
});
