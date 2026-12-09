'use strict';
const { clarify, classifyGap } = require('../../../src/services/ask-posnic-routing');
test('the interpreter can suggest only a known report and period', async () => {
  const provider = (plan) => async () => ({ status: true, data: { text: JSON.stringify(plan) } });
  const ask = (plan) => clarify('What moved the most this week?', 'report', {}, provider(plan));
  expect((await ask({ report: 'items', period: 'this week' })).suggestions).toEqual([
    'Show top products this week',
  ]);
  for (const plan of [
    { report: 'create_sale', period: 'today' },
    { report: 'total', period: 'custom date' },
  ])
    expect((await ask(plan)).mode).toBe('clarification');
});
test('plain totals, guide questions and filtered totals take different paths', () => {
  expect(classifyGap('Show total sales today', 'sales')).toBeNull();
  expect(classifyGap('How do I make a sale?', 'unknown')).toBeNull();
  expect(classifyGap('Show sales for Maya today', 'sales')).toBe('report');
  expect(classifyGap('Please remove the customer credit limit', 'unknown')).toBe('action');
});
