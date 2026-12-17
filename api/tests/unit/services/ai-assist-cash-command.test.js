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
  ])('declines an uncertain or non-checkout request %s', text => {
    expect(parse(text)).toBeNull();
  });
});
