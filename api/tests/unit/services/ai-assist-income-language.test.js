'use strict';
const {
  incomeAfterCosts,
  expenseBasis,
  earningsRatio,
} = require('../../../src/services/ai-assist-income-language');
const stock = require('../../../src/services/ai-assist-stock-value');
const { rankReports } = require('../../../src/services/ai-assist-report-ranking');
const { availableReports } = require('../../../src/services/ai-assist-report-capabilities');
test.each([
  'अभी जो माल बचा है उसकी कुल खरीद लागत कितनी है?',
  'Inventory at cost',
  'How much stock is left at cost?',
  'Goods on hand at purchase cost',
  'How much capital is tied up in current inventory?',
])('retains inventory scope for %s', (question) => {
  expect(incomeAfterCosts(question)).toBe(false);
  expect(stock.measure(question)).toBe('cost');
});
test.each([
  'What was the profit after expenses per employee?',
  'Show product wise profit before overheads',
  'How much did we earn before expenses excluding delivery?',
  'Forecast earnings after expenses next month',
  'How much stock was left after expenses?',
  'Show my profit before rent',
  'What if profit after operating expenses rose 20%?',
])('does not collapse a scoped or hypothetical request to an outlet total for %s', (q) => {
  expect(expenseBasis(q)).toBeUndefined();
});
test.each([
  ['Profit before store costs', 'gross_profit'],
  ['Earnings after running costs', 'profit'],
  ['What fraction of revenue remains ahead of operating costs?', 'gross_profit'],
  ['Shop profit before and after overheads', 'financial_summary'],
])('preserves the basis of %s', (q, expected) => expect(expenseBasis(q)).toBe(expected));
test('keeps the authorized set and differentiates amount and percentage', () => {
  const q = 'What share of sales remained after goods costs but before overheads?';
  const restricted = availableReports({ reportAllowed: true });
  expect(rankReports(restricted, q)).not.toContain('grossMargin');
  const available = availableReports({ reportAllowed: true, rankingSalesAllowed: true });
  expect(earningsRatio(q)).toBe(true);
  expect(rankReports(available, q)[0]).toBe('grossMargin');
  delete available.grossMargin;
  expect(rankReports(available, q)).not.toContain('grossMargin');
  expect(earningsRatio('Profit after expenses')).toBe(false);
});
