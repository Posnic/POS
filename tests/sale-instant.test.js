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

const { reviewedSaleTime } = require('../api/src/helpers/sale-instant');
const now = new Date('2026-12-01T12:00:00Z');
const selection = {zone:'Asia/Kathmandu',minute:'2026-01-01T00:00'};
const branch = {time_zone:selection.zone};

test('branch midnight is independent of the terminal clock and stays part of the request', () => {
  assert.equal(reviewedSaleTime(selection,branch,now).toISOString(),'2025-12-31T18:15:00.000Z');
  const fingerprint = require('../api/src/utils/order-request-fingerprint');
  const order = {modern_sale_time:selection};
  assert.notEqual(fingerprint(order),fingerprint({}));
  assert.notEqual(fingerprint(order),fingerprint({modern_sale_time:{...selection,minute:'2026-01-01T00:01'}}));
});

test('editing is rechecked against current branch settings', () => {
  for (const settings of [null,{}, {time_zone:'UTC'}, ...[false,'false'].map(allow_sale_date_edit =>
    ({...branch,allow_sale_date_edit}))])
    assert.equal(reviewedSaleTime(selection,settings,now),null);
});

test('invalid, ambiguous, nonexistent and future wall times cannot be confirmed', () => {
  const zone = 'America/New_York';
  for (const minute of [null, '', '2026-02-29T01:00','2026-03-08T02:30','2026-11-01T01:30',
    '2026-12-01T07:01','2026-11-02T00:00Z','2026-11-02T00:00:00'])
    assert.equal(reviewedSaleTime({zone,minute},{time_zone:zone},now),null,minute);
  assert.equal(reviewedSaleTime({zone,minute:'2026-12-01T07:00'},{time_zone:zone},now).getTime(),now.getTime());
});

test('Modern clock uses Gregorian 24-hour values including midnight', async () => {
  const { shopMinute } = await import('../frontend/modern/sale-time.mjs');
  assert.equal(shopMinute(selection.zone,new Date('2025-12-31T18:15:55Z')),selection.minute);
});
