const test = require('node:test');
const assert = require('node:assert/strict');
const { saleInstant } = require('../api/src/helpers/sale-instant');

test('Classic wall time uses the branch zone with both picker hour formats', () => {
  for (const hour of ['1', '01']) {
    assert.equal(saleInstant('2026/01/01 '+hour+':20 AM', 'Asia/Kathmandu').toISOString(),
      '2025-12-31T19:35:00.000Z');
  }
  assert.equal(saleInstant('2026/01/01 12:00 PM','Asia/Kolkata').toISOString(),
    '2026-01-01T06:30:00.000Z');
});

test('explicit offsets and Date inputs are already instants', () => {
  const iso = '2026-01-01T12:15:00+05:45';
  for (const value of [iso,new Date(iso)]) {
    assert.equal(saleInstant(value,'America/Toronto').toISOString(), '2026-01-01T06:30:00.000Z');
  }
});

test('invalid calendar dates, unknown zones and missing spring minutes cannot roll forward', () => {
  assert.equal(saleInstant('2026/03/08 02:30 AM','America/New_York'), null);
  assert.equal(saleInstant('2026/02/29 02:30 AM','Asia/Kathmandu'), null);
  assert.equal(saleInstant('2026/02/28 02:30 AM','Unknown/Zone'), null);
});

test('the same repeated clock minute preserves which occurrence was being edited', () => {
  for (const hour of ['05','06']) {
    const reference = new Date('2026-11-01T'+hour+':30:19Z');
    const actual = saleInstant('2026/11/01 1:30 AM','America/New_York',reference);
    assert.equal(actual.toISOString(), '2026-11-01T'+hour+':30:00.000Z');
  }
});
