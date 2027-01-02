'use strict';
jest.mock('../../../src/models/base.model', () => function MockBaseModel() {});
const { query, refinement, refine } = require('../../../src/services/ai-assist-stock-movements');
const previous = {
  intent: 'stock_movements',
  stock_item: 'BASIL',
  stock_item_id: 'a'.repeat(24),
  stock_direction: 'outgoing',
  stock_window: '2026-03-01 to 2026-03-07',
  scope: { branch_id: 'local' },
};
const next = (text, prior = previous) => refine(refinement(text), prior, 'local');

test.each([
  'Transfer 4 units',
  'Approve outgoing transfers',
  'Both and send to the manager',
  'What about incoming payments?',
  'How about sales for SKU BASIL?',
  'Delete SKU BASIL',
  'What about incoming at the other outlet?',
  'Only outgoing for SKU',
  'Incoming for SKU A and B',
  'Compare both months',
  'What about the customer?',
  'What about tomorrow?',
])('does not interpret %s as a stock filter', (text) => expect(next(text)).toBeUndefined());
test.each([
  null,
  { ...previous, intent: 'stock_received' },
  { ...previous, scope: { branch_id: 'elsewhere' } },
  { ...previous, stock_window: undefined },
])('does not assume a missing or unrelated report window', (prior) => {
  expect(next('What about incoming?', prior)).toBeUndefined();
});
test('changing SKU discards the old object ID but keeps the exact calendar range', () => {
  expect(next('And for SKU HERB-2?')).toEqual({
    item: 'HERB-2',
    itemId: undefined,
    direction: 'outgoing',
    when: previous.stock_window,
  });
});
test('a fresh report resets the selected filters', () => {
  expect(query('Show stock movements today')).toEqual({ item: '', when: 'today' });
  expect(query('Show outgoing stock transfers for TEA yesterday')).toEqual({
    item: 'TEA',
    when: 'yesterday',
    direction: 'outgoing',
  });
});
test('both requires a transfer context and a time-only correction retains the SKU', () => {
  expect(next('Both', { ...previous, stock_direction: 'outliers' })).toBeUndefined();
  expect(next('How about the past three days?')).toEqual({
    item: 'BASIL',
    itemId: previous.stock_item_id,
    direction: 'outgoing',
    when: 'past three days',
  });
});
