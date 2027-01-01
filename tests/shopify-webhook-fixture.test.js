'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, timingSafeEqual } = require('node:crypto');
const { key, raw, valid, invalid } = require('./fixtures/shopify/webhook.json');

// Synthetic example only. Capture the exact HTTP body bytes before JSON
// parsing or middleware changes whitespace, Unicode or the final newline.
// https://shopify.dev/docs/apps/build/webhooks/verify-deliveries
function receive(body, signature, emit) {
  if (!Buffer.isBuffer(body) || typeof signature !== 'string') return false;
  const expected = createHmac('sha256', key).update(body).digest('base64');
  const supplied = Buffer.from(signature);
  const reference = Buffer.from(expected);
  if (
    supplied.length !== reference.length ||
    !timingSafeEqual(supplied, reference)
  )
    return false;
  const order = JSON.parse(body.toString('utf8'));
  emit({ orderId: order.id });
  return true;
}

test('exact signed UTF-8 bytes produce one normalized event', () => {
  const events = [];
  assert.equal(
    receive(Buffer.from(raw), valid, (e) => events.push(e)),
    true,
  );
  assert.deepEqual(events, [{ orderId: '123' }]);
});

test('missing, malformed and mismatched signatures produce no event', () => {
  for (const signature of [
    undefined,
    '',
    invalid,
    valid.slice(1),
    valid + ' ',
    [valid],
  ]) {
    assert.equal(receive(Buffer.from(raw), signature, assert.fail), false);
  }
});

test('verification runs before parsing and requires the original bytes', () => {
  for (const changed of [
    raw.trim(),
    JSON.stringify(JSON.parse(raw)),
    raw.normalize('NFD'),
    '{',
  ]) {
    assert.equal(receive(Buffer.from(changed), valid, assert.fail), false);
  }
  assert.equal(receive(JSON.parse(raw), valid, assert.fail), false);
});
