'use strict';

const {
  counterPolicy,
  matchesCounterMoney,
  policy,
  snapshot,
} = require('../../../src/utils/currency');

describe('currency recorded on new counter receipts', () => {
  test('a legacy rupee shop records INR without changing the original settings', () => {
    const branch = Object.freeze({ currency: '₹' });
    expect(counterPolicy(branch)).toEqual({ ...policy(branch), currencyCode: 'INR' });
    expect(snapshot(branch).currencyCode).toBe('');
    expect(policy(branch).currencyCode).toBe('');
  });

  test.each([
    { currency: '$' },
    { currency: '$', currencySymbol: '₹' },
    { currency: 'Rs.' },
    { currency: '₹', currencyCode: 'USD' },
    { currency: '₹', currency_code: 'KWD' },
    { currency: '₹', currencyCode: 'invalid' },
    { currency: 'Japan Yen / JPY or ¥' },
    {},
  ])('preserves declared currencies and does not guess ambiguous symbols %j', (branch) => {
    expect(counterPolicy(branch)).toEqual(policy(branch));
  });
});

describe('counter money review', () => {
  test.each([
    [{ currency: 'INR', digits: 2 }, { currency: '₹' }, true],
    [{ currency: 'JPY', digits: 0 }, { currency: 'JPY' }, true],
    [{ currency: 'KWD', digits: 3 }, { currencyCode: 'KWD' }, true],
    [{ currency: 'USD', digits: 2 }, { currency: 'INR' }, false],
    [{ currency: 'INR', digits: 2 }, { currency: 'INR', currencyDigits: 0 }, false],
    [{ currency: '', digits: 2 }, { currency: '$' }, false],
    [{ currency: 'USD', digits: '2' }, { currency: 'USD' }, false],
    [null, { currency: 'USD' }, false],
  ])('checks the exact code and scale %j against %j', (review, branch, result) => {
    expect(matchesCounterMoney(review, branch)).toBe(result);
  });
});
