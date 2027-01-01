'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { rangeSummary } = require('../api/src/helpers/register-tally');

test('a register range never combines currencies, missing codes or different precision', () => {
  const first = { currencyCode: 'INR', currencyDigits: 2, opening_float: 35 };
  const second = { ...first, opening_float: 45 };
  assert.equal(rangeSummary([first, second]).common_details.opening_float, 80);
  for (const change of [{currencyCode: 'GBP'}, {currencyCode: ''}, {currencyDigits: 3}]) {
    const altered = { ...second, ...change };
    for (const rows of [[first, altered], [altered, first]]) {
      assert.throws(() => rangeSummary(rows), { code: 'REGISTER_CURRENCY_CONFLICT' });
    }
  }
});

test('currency conflicts in a journal entry have the same report error code', () => {
  for (const entry of [{currencyCode: 'USD'}, {currencyDigits: 0}]) {
    const shift = { currencyCode: 'INR', currencyDigits: 2, opening_float: 35, register_sales: [entry] };
    assert.throws(() => rangeSummary([shift]), { code: 'REGISTER_CURRENCY_CONFLICT' });
  }
});

test('a single unlabelled legacy shift remains readable without summing unknown currencies', () => {
  const first = { opening_float: 35 };
  assert.equal(rangeSummary([first]).common_details.expected_cash, 35);
  for (const currencyCode of [undefined, null, '', ' ']) {
    const second = { currencyCode, opening_float: 45 };
    for (const rows of [[first, second], [second, first]]) {
      assert.throws(() => rangeSummary(rows), { code: 'REGISTER_CURRENCY_CONFLICT' });
    }
  }
});
