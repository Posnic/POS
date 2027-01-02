'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {expiryIssue} = require('../../src/services/ai-assist-sale-values');

test('expiry keeps the labelled calendar date through the last valid outlet day', () => {
  for (const label of ['2028-02-29', '2028-02-29T00:00:00+05:30', '2028-02-29T23:59:59-08:00',
    new Date('2028-02-29T00:00:00.000Z')]) {
    assert.equal(expiryIssue(label, '2028-02-29'), '');
    assert.equal(expiryIssue(label, '2028-03-01'), 'Expired');
  }
  for (const empty of [null, undefined, '']) assert.equal(expiryIssue(empty, '2028-02-29'), '');
});

test('invalid timestamp suffixes cannot hide behind a valid expiry date', () => {
  for (const label of ['2035-01-01Trash', '2035-01-01T26:32Z', '2035-01-01T', '2035-01-01T09:30:00+25:61',
    '2035-02-29', '2035-01-01T12:00ZTest', false, new Date(NaN)]) {
    assert.equal(expiryIssue(label, '2028-02-29'), 'Check expiry date', String(label));
  }
});
