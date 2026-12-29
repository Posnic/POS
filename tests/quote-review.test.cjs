'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const review = require('../api/src/services/quote-review');

const item = '665500000000000000000001';
const doc = {
  currencyCode: 'USD', currencyDigits: 2,
  status: 'accepted',
  updated_date: new Date('2026-01-01T00:00Z'),
  valid_until: new Date('2026-03-08T00:00Z'),
  total: 42,
  items: [
    {
      item_id: item,
      qty: 2,
      unit_price: 20,
      line_total: 42,
      tax_value: 5,
      tax_amount: 2,
      tax_type: 'exclusive',
    },
  ],
};
const access = { convert: true, buyers: true, currencyCode: 'USD', digits: 2 };

test('missing, incomplete or conflicting currency cannot authorize a quote conversion', () => {
  for (const fields of [
    { currencyCode: undefined, currencyDigits: undefined },
    { currencyCode: undefined, currencyDigits: 2 },
    { currencyCode: 'USD', currencyDigits: null },
    { currencyCode: 'EUR' }, { currencyDigits: 3 },
  ]) assert.equal(review.available({ ...doc, ...fields }, access), false);
  assert.equal(review.available(doc, access), true);
});

test('quote pricing changes only after the final local date, including DST and fractional offsets', () => {
  for (const [zone, boundary] of [
    ['America/New_York', '2026-03-09T04:00Z'],
    ['Asia/Kathmandu', '2026-03-08T18:15Z'],
  ]) {
    const rev = (instant) => review.revision(doc, zone, new Date(instant));
    const midnight = Date.parse(boundary);
    assert.equal(rev(midnight - 1), rev(midnight - 12 * 3600000));
    assert.notEqual(rev(midnight - 1), rev(midnight));
    assert.equal(rev(midnight), rev(midnight + 1));
    const fixed = { ...doc, valid_until: null };
    assert.equal(
      review.revision(fixed, zone, new Date(midnight - 1)),
      review.revision(fixed, zone, new Date(midnight))
    );
  }
});

test('only actionable catalogue quotes show checkout', () => {
  assert.equal(review.available(doc, access), true);
  for (const flag of ['convert', 'buyers'])
    assert.ok(!review.available(doc, { ...access, [flag]: false }));
  for (const fields of [
    { status: 'converted' },
    { sale_pending: item },
    { invoice_id: item },
    { items: [] },
    { customer_name: 'Missing customer link' },
    { items: [...doc.items, ...doc.items] },
    { items: [{ ...doc.items[0], kind: 'custom' }] },
    { items: [{ ...doc.items[0], qty: 1.5 }] },
  ]) {
    assert.ok(!review.available({ ...doc, ...fields }, access));
  }
});

test('equal grand totals do not conceal tax, quantity, product or unit price changes', () => {
  const source = { doc, draft: { quote_price_honoured: true } };
  const line = {
    itemId: item,
    unitPrice: 20,
    total: 42,
    quantity: 2,
    taxRate: 5,
    taxAmount: 2,
    taxType: 'exclusive',
  };
  const pricing = { items: [line], header: { salesTotalForDoc: 42 } };
  assert.ok(review.matches(source, pricing));
  for (const change of [
    { itemId: 'another' },
    { quantity: 1 },
    { unitPrice: 21 },
    { total: 41 },
    { taxAmount: 1 },
    { taxRate: 4 },
    { taxType: 'inclusive' },
  ]) {
    const altered = { ...pricing, items: [{ ...line, ...change }] };
    assert.ok(!review.matches(source, altered));
    assert.notEqual(review.decision(pricing), review.decision(altered));
  }
});

test('checkout preserves quoted charges and header tax even at the same payable', () => {
  const charges = [6, 2].map((amount, i) => ({
    name: ['Delivery', 'Packing'][i],
    amount,
    taxed: false,
    source: 'quote',
  }));
  const source = {
    doc: { ...doc, tax_total: 2, total: 50 },
    draft: { quote_price_honoured: true, charges },
  };
  const pricing = {
    header: { salesTotalForDoc: 50 },
    tax: 2,
    charges,
    items: [
      {
        itemId: item,
        quantity: 2,
        unitPrice: 20,
        total: 42,
        taxAmount: 2,
        taxRate: 5,
        taxType: 'exclusive',
      },
    ],
  };
  assert.ok(review.matches(source, pricing));
  for (const change of [
    { tax: 0 },
    { charges: [] },
    { charges: charges.slice().reverse() },
    { charges: charges.map((c) => ({ ...c, amount: 4 })) },
    { charges: charges.map((c) => ({ ...c, name: 'Delivery' })) },
    { charges: charges.map((c) => ({ ...c, source: 'manual' })) },
    { charges: charges.map((c) => ({ ...c, taxed: true })) },
  ]) {
    const different = { ...pricing, ...change };
    assert.ok(!review.matches(source, different));
    assert.notEqual(review.decision(pricing), review.decision(different));
  }
});

test('quotation drafts only carry a reason for an active, honoured discount', async (t) => {
  const Quote = require('../api/src/repositories/quote.repository');
  const current = { ...doc, valid_until: null, counter_discount_note: '  Box · 箱  ' };
  const scope = { ...access, zone: 'UTC' };
  t.mock.method(Quote.prototype, 'listQuotes', async () => ({ status: true, data: [current] }));
  const prepare = () =>
    review.prepare({}, scope, {
      id: item,
      revision: review.revision(current, scope.zone),
    });
  assert.equal((await prepare()).draft.discount_description, undefined);
  current.discount = { computed: 2 };
  assert.equal((await prepare()).draft.discount_description, 'Box · 箱');
  const revision = review.revision(current, scope.zone);
  current.counter_discount_note = 'Revised';
  assert.equal(await review.prepare({}, scope, { id: item, revision }), null);
  current.charges = [{ name: 'Delivery', sign: 1, computed: 6 }];
  current.valid_until = new Date('2001-01-01T00:00Z');
  const expired = await prepare();
  assert.equal(expired.draft.discount_description, undefined);
  assert.equal(expired.draft.charges, undefined);
  assert.equal(expired.draft.extra_discount, 0);
});

test('a manual fee named Rounding stays a fee and only trusted counter rounding is reapplied', async (t) => {
  const Quote = require('../api/src/repositories/quote.repository');
  const fee = { name: 'Rounding', computed: 0.2, sign: 1 };
  const generated = { ...fee, source: 'rounding', sign: -1 };
  const current = { ...doc, valid_until: null, charges: [fee] };
  const scope = { ...access, zone: 'UTC' };
  t.mock.method(Quote.prototype, 'listQuotes', async () => ({ status: true, data: [current] }));
  const prepare = () =>
    review.prepare({}, scope, {
      id: item,
      revision: review.revision(current, scope.zone),
    });
  const manual = await prepare();
  assert.equal(manual.rounding, 0);
  assert.deepEqual(manual.draft.charges, [
    { name: 'Rounding', amount: 0.2, source: 'quote', taxed: false },
  ]);
  current.charges.push(generated);
  assert.equal(await prepare(), null);
  current.counter_revision = 'counter';
  const mixed = await prepare();
  assert.deepEqual(mixed.draft.charges, manual.draft.charges);
  assert.equal(mixed.rounding, -0.2);
  const pricing = {
    header: { salesTotalForDoc: 42, roundOffForDoc: -0.2 },
    items: [
      {
        itemId: item,
        quantity: 2,
        unitPrice: 20,
        total: 42,
        taxAmount: 2,
        taxRate: 5,
        taxType: 'exclusive',
      },
    ],
    charges: manual.draft.charges,
  };
  assert.ok(review.matches(mixed, pricing));
  const changed = { ...pricing, header: { ...pricing.header, roundOffForDoc: 0 } };
  assert.ok(!review.matches(mixed, changed));
  assert.notEqual(review.decision(pricing), review.decision(changed));
  current.charges = [generated, fee];
  assert.equal(await prepare(), null);
  current.charges = [{ ...fee, sign: -1 }];
  assert.equal(await prepare(), null);
});
