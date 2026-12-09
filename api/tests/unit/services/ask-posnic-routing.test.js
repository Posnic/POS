'use strict';
const { clarify, classifyGap } = require('../../../src/services/ask-posnic-routing');
test('the interpreter can suggest only a known report and period', async () => {
  const provider = (plan) => async () => ({ status: true, data: { text: JSON.stringify(plan) } });
  const ask = (plan) => clarify('What moved the most this week?', 'report', {}, provider(plan));
  expect((await ask({ report: 'items', period: 'this week' })).tool).toMatchObject({
    intent: 'top_items',
    period: 'this week',
  });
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

test('model-prepared actions are editable and require source-backed fields', async () => {
  const provider = (phone) => async () => ({
    status: true,
    data: { text: JSON.stringify({ command: 'customer', arguments: { name: 'Rowan', phone } }) },
  });
  const question = 'Please register Rowan with number 2025550101';
  expect((await clarify(question, 'action', {}, provider('2025550101'))).suggestions).toEqual([
    'Add customer Rowan 2025550101',
  ]);
  expect((await clarify(question, 'action', {}, provider('2025550199'))).suggestions).toEqual([]);
});

test('Bedrock tool arguments bind to a customer preview without writing', async () => {
  const ask = async () => ({
    status: true,
    data: {
      text: JSON.stringify({
        toolUse: { name: 'add_customer', input: { name: 'Rowan', phone: '2025550101' } },
      }),
    },
  });
  const result = await clarify(
    'Please put Rowan in my customer book with the number 2025550101.',
    'interpret',
    {},
    ask
  );
  expect(result.suggestions).toEqual(['Add customer Rowan 2025550101']);
  expect(result.mode).toBe('model_action_preview');
});
