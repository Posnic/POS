'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const orders = require('./fixtures/shopify/tax-prices.json');

// Normalized, single-currency snapshots only. No network or POS writes.
function mapOrder(order) {
  function minor(n) {
    assert.ok(Number.isSafeInteger(n) && n >= 0, 'invalid amount');
    return n;
  }
  const rounded = (base, rate) =>
    Math.floor(minor(base * minor(rate) + 5000) / 10000);
  assert.equal(typeof order.taxes_included, 'boolean');
  const taxLines = [];
  let discountMinor = 0,
    netMinor = 0,
    taxMinor = 0,
    roundingMinor = 0;
  for (const item of order.line_items) {
    assert.ok(minor(item.quantity) > 0);
    const price = minor(minor(item.priceMinor) * item.quantity);
    const discounted = minor(price - minor(item.discountMinor));
    const reported = item.tax_lines.reduce(
      (n, t) => minor(n + minor(t.amountMinor)),
      0,
    );
    const net = minor(
      order.taxes_included ? discounted - reported : discounted,
    );
    let rate = 0;
    for (const tax of item.tax_lines) {
      assert.equal(
        tax.amountMinor,
        rounded(net, tax.basisPoints),
        'tax mismatch',
      );
      taxLines.push([tax.title, tax.amountMinor]);
      rate = minor(rate + tax.basisPoints);
    }
    netMinor = minor(netMinor + net);
    discountMinor = minor(discountMinor + item.discountMinor);
    taxMinor = minor(taxMinor + reported);
    // The difference is already present in reported tax. Do not add it again.
    roundingMinor += reported - rounded(net, rate);
  }
  const totalMinor = minor(netMinor + taxMinor);
  assert.equal(totalMinor, minor(order.totalMinor), 'total mismatch');
  return {
    netMinor,
    discountMinor,
    taxLines,
    taxMinor,
    roundingMinor,
    totalMinor,
  };
}

for (const order of orders) {
  test('Shopify price mapping ' + order.id, () =>
    assert.deepEqual(mapOrder(order), order.expected),
  );
}

test('Both price bases preserve the same two rounded components without charging tax twice', () => {
  const [exclusive, inclusive] = orders;
  assert.equal(exclusive.taxes_included, false);
  assert.equal(inclusive.taxes_included, true);
  for (const order of [exclusive, inclusive]) {
    const mapped = mapOrder(order);
    assert.deepEqual(mapped.taxLines, [
      ['A', 50],
      ['B', 50],
    ]);
    assert.equal(mapped.roundingMinor, 1);
    assert.equal(mapped.netMinor, 991);
    assert.equal(mapped.totalMinor, 1091);
  }
});

test('Reject ambiguous pricing, inconsistent components and invalid discounts', () => {
  const [order] = orders;
  assert.throws(
    () => mapOrder({ ...order, taxes_included: undefined }),
    assert.AssertionError,
  );
  assert.throws(
    () => mapOrder({ ...order, totalMinor: 1090 }),
    /total mismatch/,
  );
  const changed = structuredClone(order);
  const line = changed.line_items[0];
  line.tax_lines[0].amountMinor--;
  line.tax_lines[1].amountMinor++;
  assert.throws(() => mapOrder(changed), /tax mismatch/);
  for (const discountMinor of [-1, 0.5, 1000]) {
    assert.throws(
      () =>
        mapOrder({
          ...order,
          line_items: [{ ...order.line_items[0], discountMinor }],
        }),
      /invalid amount/,
    );
  }
});
