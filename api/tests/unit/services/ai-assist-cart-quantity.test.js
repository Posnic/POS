'use strict';
jest.mock('../../../src/models/base.model', () => function MockBaseModel() {});
const { cartQuantity } = require('../../../src/services/ai-assist-order-lines');

test.each([
  ['Actually make it three instead', 'it', 0, 3],
  ['Could you set it to twenty-one?', 'it', 0, 21],
  ['Set Tea 2 qty to २', 'Tea 2', 0, 2],
  ['Update the quantity of Juice 500 ml to மூன்று', 'Juice 500 ml', 0, 3],
  ['Lower the quantity of Sugar by 0.125', 'Sugar', -1, 0.125],
  ['Add one more', 'it', 1, 1],
  ['one less please', 'it', -1, 1],
  ['Two fewer of SKU 0010', 'SKU 0010', -1, 2],
  ['Increase TEA-3 by 1.05', 'TEA-3', 1, 1.05],
  ['Make Cola 300 four', 'Cola 300', 0, 4],
])('sets or adjusts draft quantities for %s', (question, text, direction, count) => {
  expect(cartQuantity(question)).toEqual({ text, direction, count });
});

test.each([
  'Make sale Cola 300',
  'Make purchase one Coke 300',
  'Change price to 20',
  'Increase stock by one',
  'Reduce cost by 5',
  'Make discount 5',
  'Increase TEA by 5%',
  'Set payment to 10',
  'Make it three and charge my card',
  'Add one Coke',
  'remove one more',
  'Set the date to 12',
])('keeps other operations separate for %s', (question) => {
  expect(cartQuantity(question)).toBeNull();
});

test.each(['1.2345', '1e3', '-3', '2 and print', '2%', '1/2', 'NaN'])(
  'never truncates %s to a valid quantity',
  (raw) => {
    expect(cartQuantity('Set TEA quantity to ' + raw).count).toBeNull();
  }
);
