// Parsing does not require the database connections opened by checkout controllers.
jest.mock('../../../src/models/base.model', () => class {});
jest.mock('../../../src/controllers/dashboard.controller', () => ({}));
jest.mock('../../../src/controllers/sales.controller', () => ({}));
const { parse } = require('../../../src/services/ai-assist-cash-sales');

describe('cash checkout command boundaries', () => {
  test.each([
    ['Could we do this: actually, process a sale of three Tea with cash payment', 'three Tea'],
    ['I’d like to sell 3 Green Tea for cash', '3 Green Tea'],
    ['2 Tea and 4 Coffee ka cash sale karo', '2 Tea and 4 Coffee'],
    ['3 Tea-க்கு கேஷ் சேல் செய்யவும்', '3 Tea'],
    ['4 Coffee की कैश सेल रिकॉर्ड करो', '4 Coffee'],
  ])('retains the entire basket from %s', (text, basket) => {
    expect(parse(text).orderText).toBe(basket);
  });
  test.each([
    "Don't process a sale for 3 Tea with cash payment",
    'Could you check if we can process a sale for Tea with cash payment?',
    '2 Tea ya Coffee ka cash sale karo',
    '2 Tea ka cash sale mat karo',
    '2 Tea-க்கு கேஷ் சேல் வேண்டாம்',
    '2 Tea ka cash sale record karo if available',
    '2 Tea ka cash sale record karo aur refund karo',
    'Process a sale for 2 Tea with cash payment or credit',
    'Show cash sales for Tea',
  ])('declines an uncertain or non-checkout request %s', (text) => {
    expect(parse(text)).toBeNull();
  });
});

describe('checkout tender clauses', () => {
  test.each([
    ['customer paid ₹1,00,000.50 cash', '100000.50', true],
    ['received 1,234,567.00 in cash', '1234567.00', false],
    ['cash received: INR 2,300.50', '2300.50', true],
    ['cash tendered 20.125', '20.125', false],
    ['the customer gave me Rs. 1,000 cash', '1000', true],
    ['paid in cash ₹250.50.', '250.50', true],
  ])('separates the explicit tender in %s', (tail, amount, rupees) => {
    expect(parse('Sell 2 Lemon Tea, ' + tail)).toEqual({
      orderText: '2 Lemon Tea',
      tender: { amount, rupees },
    });
  });
  test.each([
    'customer has not paid 500 cash',
    'cash received: -100',
    'paid ₹1,23 cash',
    'cash received 1.2.3',
    'customer paid 1,20,00 cash',
    'paid 450 by card',
    'if paid 450 cash',
    'received 1.00001 cash',
    'gave me 25 cash or card',
    'cash received: ₹100 and ₹20',
    'customer paid 1,000 cash yesterday',
    'customer paid 100 cash as deposit',
  ])('does not propose a cash amount for %s', (tail) => {
    expect(parse('Sell 1 Tea, ' + tail)?.tender?.amount).toBeUndefined();
  });
});

describe('split payment amount grouping', () => {
  test.each([
    ['Sell 1 Tea split INR 1,00,000.50 cash and the balance via UPI', '100000.50', true],
    ['Sell 1 Tea pay cash 1,234,567.125 and the rest by UPI', '1234567.125', false],
    ['Sell two Tea split cash Rs. 1,20,000 and remaining by UPI', '120000', true],
    ['Sell 2 Tea split the rest via UPI, 12,345.6789 in cash', '12345.6789', false],
  ])('preserves the exact amount in %s', (question, amount, rupees) => {
    expect(parse(question)).toMatchObject({
      tender: {
        split: [
          { method: 'cash', amount, rupees },
          { method: 'UPI', remainder: true },
        ],
      },
    });
  });
  test('keeps commas between methods distinct from commas within amounts', () => {
    expect(parse('Sell 1 Tea pay 1,200 cash,500 card, and the rest via UPI')).toEqual({
      orderText: '1 Tea',
      tender: {
        split: [
          { method: 'cash', amount: '1200', rupees: false },
          { method: 'card', amount: '500', rupees: false },
          { method: 'UPI', remainder: true },
        ],
      },
    });
  });
  test.each(['1,23', '2,34,56', '1,234,56', '1,,000', '12,34.56', '1.20,000', '1,000.00123'])(
    'does not convert malformed grouping %s into a payment',
    (amount) => {
      expect(parse('Sell 1 Tea split ' + amount + ' cash and the rest by UPI')).toBeNull();
    }
  );
});
