'use strict';

const {
  supplierOrder,
  costMatchesCurrency,
} = require('../../../src/services/ai-assist-inventory-chat');

describe('purchase order fields', () => {
  test.each([
    ['Draft a PO for five Teas to send to Far Hills', 'five Teas'],
    ['Prepare a purchase order from supplier Far Hills for ३ Soap and ४ Oats', '३ Soap and ४ Oats'],
    ['Can we, um, draft a PO for 6xSoap, going to Far Hills?', '6xSoap'],
    [
      'Make a PO with Far Hills for 2 Tea at ₹25 and 1 Coffee @ 35',
      '2 Tea at ₹25 and 1 Coffee @ 35',
    ],
    ['Far Hills के लिए दो Tea का खरीद आदेश तैयार करें।', 'दो Tea'],
    ['Far Hills-க்கு நான்கு Tea PO உருவாக்கவும்.', 'நான்கு Tea'],
    ['Buy 3 x Soap @ 23 from Far Hills', '3 x Soap @ 23'],
  ])('preserves the supplier and entire basket in %s', (text, lines) => {
    expect(supplierOrder(text)).toEqual({ name: 'Far Hills', lines });
  });

  test.each([
    'Show purchase orders for Far Hills',
    'Do not order 3 Soap from Far Hills',
    'Cancel my PO for 2 Tea from Far Hills',
    'What did Far Hills supply last month?',
    'List 5 overdue purchase orders from Far Hills',
    'Buy low stock items from Far Hills',
  ])('keeps other requests out of the draft path for %s', (text) => {
    expect(supplierOrder(text)).toBeNull();
  });

  test.each([
    ['25.50 each', 'INR', true],
    ['₹35', 'USD', false],
    ['12 rs', 'USD', false],
    ['2 x Tea @ $3.50', 'INR', false],
    ['3 x Soap at INR 70', 'INR', true],
    ['3 x Soap at $8', 'USD', true],
    ['3 x Soap at $8', '', false],
    ['3 x Tea at ₹10 and 4 x Soap at $8', 'USD', false],
  ])('checks price markers in %s against %s', (price, currency, valid) => {
    expect(costMatchesCurrency(price, currency)).toBe(valid);
  });
});
