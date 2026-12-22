'use strict';

const { spokenAmount } = require('../../../src/services/ai-assist-spoken-amount');

describe('spoken payment amounts', () => {
  test.each([
    ['a lakh', '100000'],
    ['one lac and a thousand', '101000'],
    ['two lakhs and fifty', '200050'],
    ['one crore nine lakh ten thousand and five', '10910005'],
    ['two crores ninety-nine lacs ninety-nine thousand nine hundred ninety-nine', '29999999'],
    ['nine hundred ninety nine thousand', '999000'],
    ['a hundred and five', '105'],
  ])('keeps the denomination and paise separate for %s', (words, amount) => {
    expect(spokenAmount(words)).toEqual({ amount, rupees: false });
    expect(spokenAmount(words + ' rupees and five paise')).toEqual({
      amount: amount + '.05',
      rupees: true,
    });
  });

  test.each([
    'one lakh and',
    'two lakh and a',
    'one crore and and one lakh',
    'one lakh one hundred thousand',
    'one crore one hundred lakh',
    'one lakh lakh',
    'one lakh one crore',
    'a thousand lakh',
    'one crore rupees and a lakh paise',
    'one or two lakh',
    'one lakh refund',
    'one lakh minus one',
    'two lakh fifty paise',
    'one lakh and a half',
  ])('declines an ambiguous or incomplete amount of %s', (words) => {
    expect(spokenAmount(words)).toBeUndefined();
  });
});
