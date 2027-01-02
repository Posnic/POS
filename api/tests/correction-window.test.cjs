'use strict';
const { test } = require('@jest/globals');
const assert = require('node:assert/strict');
const policy = require('../src/utils/correction-window');
const key = 'purchase_edit_days';
test('limits are opt-in; invalid values cannot silently disable them', () => {
  assert.equal(policy.normalize(''), '');
  assert.equal(policy.normalize('0'), 0);
  for (const value of [-1, 0.5, true, 'bad', 3651]) assert.throws(() => policy.normalize(value));
  policy.assertAllowed({ key, record: {} });
});
test('same-day limit follows branch midnight, not UTC or elapsed hours', () => {
  const branch = { [key]: 0, time_zone: 'Asia/Kolkata' };
  const record = { created_date: '2026-12-10T18:31:00Z' };
  policy.assertAllowed({ key, branch, record, now: new Date('2026-12-11T18:29:59Z') });
  assert.throws(
    () => policy.assertAllowed({ key, branch, record, now: new Date('2026-12-11T18:30:00Z') }),
    /outside/
  );
});
test('edits do not extend window; cutoff is inclusive and missing dates fail closed', () => {
  const branch = { [key]: 2, time_zone: 'UTC' },
    now = new Date('2026-12-11T20:00:00Z');
  policy.assertAllowed({ key, branch, now, record: { created_date: '2026-12-09' } });
  for (const record of [
    {},
    { created_date: 'bad' },
    { created_date: '2026-12-12' },
    { created_date: '2026-12-08', updated_date: now, date: now },
  ]) {
    assert.throws(() => policy.assertAllowed({ key, branch, now, record }), /outside/);
  }
});
test('purchase administrator exception is cloud-only and does not trust a missing actor', () => {
  assert.equal(policy.purchaseAdmin({ usertype: 'admin' }, false), true);
  assert.equal(policy.purchaseAdmin({ usertype: 'admin' }, true), false);
  assert.equal(policy.purchaseAdmin({ usertype: 'staff' }, false), false);
  assert.equal(policy.purchaseAdmin(null, false), false);
});
