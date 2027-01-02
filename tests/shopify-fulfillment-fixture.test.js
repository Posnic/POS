'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { store, order } = require('./fixtures/shopify/orders.json');
const fixture = require('./fixtures/shopify/fulfillment.json');

// Offline, single-line order example. No provider or inventory writes.
function review(previous, snapshot, ordered) {
  const { fulfillment_status: status, fulfilled } = snapshot;
  const warn = (warning) => ({ ...previous, warning });
  if (![null, 'partial', 'fulfilled'].includes(status))
    return warn('UNKNOWN_STATUS');
  const expected =
    fulfilled === 0 ? null : fulfilled === ordered ? 'fulfilled' : 'partial';
  if (
    !Number.isSafeInteger(fulfilled) ||
    fulfilled < 0 ||
    fulfilled > ordered ||
    status !== expected
  )
    return warn('QUANTITY_MISMATCH');
  if (previous && fulfilled < previous.fulfilled)
    return warn('FULFILLMENT_REGRESSION');
  const label =
    status === null
      ? 'Unfulfilled'
      : status === 'partial'
        ? 'Partially fulfilled'
        : 'Fulfilled';
  return { label, fulfilled };
}

const ordered = order.lines[0].quantity;
const byId = new Map(fixture.snapshots.map((s) => [s.id, s]));

test('Shopify fulfillment tracks cumulative quantities on the existing order', () => {
  assert.equal(fixture.store, store);
  assert.equal(fixture.order, order.id);
  assert.equal(order.lines.length, 1);
  assert.equal(byId.size, fixture.snapshots.length);
  let previous;
  for (const [index, label] of [
    'Unfulfilled',
    'Partially fulfilled',
    'Fulfilled',
  ].entries()) {
    const snapshot = byId.get('F' + (index + 1));
    assert.equal(snapshot.expected, label);
    previous = review(previous, snapshot, ordered);
    assert.deepEqual(previous, { label, fulfilled: index });
    assert.deepEqual(review(previous, snapshot, ordered), previous);
  }
  assert.deepEqual(review(undefined, byId.get('F3'), ordered), previous);
  assert.deepEqual(
    review(review(undefined, byId.get('F1'), ordered), byId.get('F3'), ordered),
    previous,
  );
});

test('A backward snapshot warns and preserves the last accepted fulfillment', () => {
  assert.deepEqual(
    fixture.transitions.map((t) => [t.from, t.to]),
    [
      ['F2', 'F1'],
      ['F3', 'F2'],
      ['F3', 'F1'],
    ],
  );
  for (const { from, to, warning } of fixture.transitions) {
    const prior = review(undefined, byId.get(from), ordered);
    assert.equal(warning, 'FULFILLMENT_REGRESSION');
    assert.deepEqual(review(prior, byId.get(to), ordered), {
      ...prior,
      warning,
    });
  }
});

test('Unknown or inconsistent Shopify snapshots require review without advancing the order', () => {
  const prior = review(undefined, byId.get('F2'), ordered);
  for (const [id, warning] of [
    ['F4', 'UNKNOWN_STATUS'],
    ['F5', 'QUANTITY_MISMATCH'],
  ]) {
    const snapshot = byId.get(id);
    assert.equal(snapshot.warning, warning);
    assert.deepEqual(review(prior, snapshot, ordered), { ...prior, warning });
  }
  for (const fulfilled of [-1, 0, 0.5, ordered, ordered + 1, '1', null]) {
    assert.deepEqual(
      review(prior, { fulfillment_status: 'partial', fulfilled }, ordered),
      { ...prior, warning: 'QUANTITY_MISMATCH' },
    );
  }
  assert.equal(
    review(prior, { fulfilled: 0 }, ordered).warning,
    'UNKNOWN_STATUS',
  );
});
