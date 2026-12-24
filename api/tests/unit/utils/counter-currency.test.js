'use strict';

const { counterPolicy, policy, snapshot } = require('../../../src/utils/currency');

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
