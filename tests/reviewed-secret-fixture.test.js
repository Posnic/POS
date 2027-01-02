'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isReviewedFixture } = require('../scripts/scan-git-history');
const fixture = ['api/scripts/ask-posnic-ui-check.js'];
test('reviewed mocked UI token is classified only at its exact path and literal', () => {
  assert.equal(isReviewedFixture('secret-shaped assignment', 'synthetic-only', fixture), true);
  assert.equal(isReviewedFixture('secret-shaped assignment', 'different-credential', fixture), false);
  assert.equal(isReviewedFixture('secret-shaped assignment', 'synthetic-only', ['api/src/auth.js']), false);
  assert.equal(isReviewedFixture('secret-shaped assignment', 'synthetic-only', []), false);
});
test('reviewed fixture cannot downgrade high-signal credential rules', () => {
  for (const rule of ['private key block', 'GitHub token', 'AWS access key id', 'connection string with credentials'])
    assert.equal(isReviewedFixture(rule, 'synthetic-only', fixture), false);
});
test('stock ledger prefix is reviewed only in the two historical cancellation blobs', () => {
  const path = ['api/src/services/hold-cancellation.js'];
  const rule = 'secret-shaped assignment';
  for (const sha of ['f10540395e8e58ce8f99bbff2de8043b842a6cb7', '827c05ecf25d18e85603e02e29902329497bd11b']) {
    assert.equal(isReviewedFixture(rule, 'cancel_hold_', path, sha), true);
    assert.equal(isReviewedFixture(rule, 'cancel_hold_', [], sha), false);
    assert.equal(isReviewedFixture(rule, 'another-value', path, sha), false);
    assert.equal(isReviewedFixture('GitHub token', 'cancel_hold_', path, sha), false);
  }
  assert.equal(isReviewedFixture(rule, 'cancel_hold_', path, 'unknown'), false);
});
