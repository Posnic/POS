'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildSaleImportEnvelope,
  evaluateIdempotency,
} = require('../connectors/sdk/external-sale-idempotency');
const fixture = require('./fixtures/shopify/orders.json');

// Synthetic inbox only. Never posts payments, returns, stock or live sales.
function inbox() {
  const sales = new Map();
  const events = new Map();
  const cancelled = new Set();
  const refunded = new Map();

  function receive(
    { store, branch, catalogue, order },
    { event, state, refundMinor, refundCurrency },
  ) {
    const { lines, discountMinor, taxMinor, shippingMinor, totalMinor } = order;
    const money = (n) => Number.isSafeInteger(n) && n >= 0;
    if (
      !lines.length ||
      lines.some((line) => !Object.hasOwn(catalogue, line.variant))
    )
      return 'REVIEW_PRODUCT';
    if (
      ![discountMinor, taxMinor, shippingMinor, totalMinor, refundMinor].every(
        money,
      ) ||
      lines.some(
        (line) =>
          !money(line.unitMinor) ||
          !Number.isSafeInteger(line.quantity) ||
          line.quantity <= 0,
      )
    )
      return 'REVIEW_AMOUNT';
    // This fixture reconciles EUR cents only, without conversion.
    if (
      order.currency !== 'EUR' ||
      (refundMinor > 0 && refundCurrency !== order.currency)
    )
      return 'REVIEW_CURRENCY';

    const subtotal = lines.reduce(
      (sum, line) => sum + line.unitMinor * line.quantity,
      0,
    );
    if (
      !Number.isSafeInteger(subtotal) ||
      discountMinor > subtotal ||
      subtotal - discountMinor + taxMinor + shippingMinor !== totalMinor ||
      refundMinor > totalMinor ||
      totalMinor === 0
    )
      return 'REVIEW_AMOUNT';

    const envelope = buildSaleImportEnvelope({
      provider: 'shopify',
      store,
      externalOrderId: order.id,
      payload: {
        ...order,
        branch,
        lines: lines.map((line) => ({ ...line, sku: catalogue[line.variant] })),
      },
    });
    const key = envelope.idempotencyKey;
    const previous = sales.get(key);
    const result = evaluateIdempotency({
      existingRecord: previous,
      incomingEnvelope: envelope,
    });
    if (result.outcome === 'PAYLOAD_MUTATED_CONFLICT') return 'REVIEW_CHANGE';

    const delivery = JSON.stringify([store, event]);
    const fingerprint = JSON.stringify([
      key,
      envelope.payloadHash,
      state,
      refundMinor,
    ]);
    const seen = events.get(delivery);
    if (seen)
      return seen.fingerprint === fingerprint
        ? ['DUPLICATE', ...seen.status]
        : 'REVIEW_CHANGE';
    const refund =
      refundMinor === 0
        ? 'NONE'
        : refundMinor === totalMinor
          ? 'FULL'
          : 'PARTIAL';
    const lastRefund = refunded.get(key) ?? 0;
    if (
      refundMinor < lastRefund ||
      (cancelled.has(key) && state !== 'CANCELLED')
    )
      return 'REVIEW_SEQUENCE';
    let action;
    if (state === 'CANCELLED' && refundMinor === lastRefund) {
      cancelled.add(key);
      action = previous ? 'REVIEW_CANCELLATION' : 'CANCEL';
    } else if (state === 'PENDING' && !previous && !refundMinor) {
      action = 'WAIT';
    } else if (state === 'PAID' && !refundMinor) {
      action = result.outcome === 'DUPLICATE_RETRY' ? 'DUPLICATE' : 'IMPORT';
      if (action === 'IMPORT')
        sales.set(key, { ...envelope, saleId: 'sale-' + (sales.size + 1) });
    } else if (
      previous &&
      ((state === 'PARTIALLY_REFUNDED' && refund === 'PARTIAL') ||
        (state === 'REFUNDED' && refund === 'FULL'))
    ) {
      action = refundMinor === lastRefund ? 'DUPLICATE' : 'REVIEW_REFUND';
      refunded.set(key, refundMinor);
    } else return 'REVIEW_SEQUENCE';
    const status = [sales.has(key) ? 'PAID' : 'UNPAID', refund];
    events.set(delivery, { fingerprint, status });
    return [action, ...status];
  }
  return { receive, sales, refunded };
}

const [pending, paid, , , partial, , full] = fixture.deliveries;

test('pending, paid, duplicate, refund and cancellation deliveries preserve one original receipt', () => {
  const box = inbox();
  for (const delivery of fixture.deliveries) {
    assert.deepEqual(box.receive(fixture, delivery), delivery.expected);
    assert.equal(box.sales.size, delivery === pending ? 0 : 1);
  }
  const [record] = box.sales.values();
  assert.equal(record.externalOrderId, 'SYNTH-ORD-8801');
  assert.equal(record.payload.totalMinor, 11600);
  assert.equal(record.payload.lines[0].sku, 'SYNTH-SKU-001');
  assert.equal(record.saleId, 'sale-1');
  assert.equal(box.refunded.get(record.idempotencyKey), 11600);
});

test('a prepayment cancellation holds a delayed payment for review', () => {
  const box = inbox();
  assert.deepEqual(
    box.receive(fixture, fixture.cancelBeforePayment),
    fixture.cancelBeforePayment.expected,
  );
  assert.equal(box.receive(fixture, paid), 'REVIEW_SEQUENCE');
  assert.equal(box.sales.size, 0);
});

test('an unknown line prevents the entire sale even when it is free', () => {
  const box = inbox();
  const input = structuredClone(fixture);
  input.order.lines.push(input.unknownLine);
  assert.equal(box.receive(input, paid), 'REVIEW_PRODUCT');
  assert.equal(box.sales.size, 0);
  assert.deepEqual(box.receive(fixture, paid), paid.expected);
});

test('invalid totals and fractional minor units cannot become sales', () => {
  for (const change of [
    { totalMinor: 11599 },
    { taxMinor: 2100.5 },
    { discountMinor: -1 },
    { shippingMinor: 0 },
  ]) {
    const input = structuredClone(fixture);
    Object.assign(input.order, change);
    const box = inbox();
    assert.equal(box.receive(input, paid), 'REVIEW_AMOUNT');
    assert.equal(box.sales.size, 0);
  }
});

test('changed amounts, branch and reused delivery identifiers require review', () => {
  const box = inbox();
  box.receive(fixture, paid);
  const changed = structuredClone(fixture);
  changed.order.shippingMinor++;
  changed.order.totalMinor++;
  assert.equal(
    box.receive(changed, { ...paid, event: 'different' }),
    'REVIEW_CHANGE',
  );
  assert.equal(
    box.receive({ ...fixture, branch: 'other' }, paid),
    'REVIEW_CHANGE',
  );
  assert.equal(
    box.receive(fixture, { ...partial, event: paid.event }),
    'REVIEW_CHANGE',
  );
  assert.equal(box.sales.size, 1);
  assert.equal(box.refunded.size, 0);
});

test('refund snapshots cannot overpay, move backwards or create a missing sale', () => {
  const box = inbox();
  assert.equal(box.receive(fixture, full), 'REVIEW_SEQUENCE');
  assert.equal(box.sales.size, 0);
  box.receive(fixture, paid);
  assert.equal(
    box.receive(fixture, { ...full, refundMinor: 11601 }),
    'REVIEW_AMOUNT',
  );
  assert.deepEqual(box.receive(fixture, full), full.expected);
  assert.equal(box.receive(fixture, partial), 'REVIEW_SEQUENCE');
  assert.deepEqual(box.receive(fixture, { ...full, event: 'new' }), [
    'DUPLICATE',
    'PAID',
    'FULL',
  ]);
  assert.deepEqual([...box.refunded.values()], [11600]);
});

test('different stores may reuse the order and delivery IDs', () => {
  const box = inbox();
  box.receive(fixture, paid);
  assert.deepEqual(
    box.receive(
      { ...fixture, store: 'demo-west', branch: 'west-counter' },
      paid,
    ),
    paid.expected,
  );
  assert.equal(box.sales.size, 2);
});

test('missing or foreign currency cannot reserve a paid delivery', () => {
  for (const currency of [undefined, '', 'USD']) {
    const box = inbox();
    const input = structuredClone(fixture);
    input.order.currency = currency;
    assert.equal(box.receive(input, paid), 'REVIEW_CURRENCY');
    assert.equal(box.sales.size, 0);
    assert.deepEqual(box.receive(fixture, paid), paid.expected);
  }
});

test('refund snapshots must use the receipt currency before comparing amounts', () => {
  const box = inbox();
  box.receive(fixture, paid);
  box.receive(fixture, partial);
  for (const refundCurrency of [undefined, 'USD', 'JPY']) {
    assert.equal(
      box.receive(fixture, { ...full, refundCurrency }),
      'REVIEW_CURRENCY',
    );
    assert.deepEqual([...box.refunded.values()], [1600]);
  }
  assert.deepEqual(box.receive(fixture, full), full.expected);
  assert.deepEqual([...box.refunded.values()], [11600]);
  assert.equal(box.sales.size, 1);
});
