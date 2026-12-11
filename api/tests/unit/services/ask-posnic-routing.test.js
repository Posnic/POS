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
  expect(
    (await clarify(question, 'action', { commands: ['add_customer'] }, provider('2025550101')))
      .suggestions
  ).toEqual(['Add customer Rowan 2025550101']);
  expect(
    (await clarify(question, 'action', { commands: ['add_customer'] }, provider('2025550199')))
      .suggestions
  ).toEqual([]);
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
    { commands: ['add_customer'] },
    ask
  );
  expect(result.suggestions).toEqual(['Add customer Rowan 2025550101']);
  expect(result.mode).toBe('model_action_preview');
});

test('a disabled model tool is omitted and its unsolicited plan is ignored', async () => {
  const question = 'Please register Rowan with number 2025550101';
  const result = await clarify(
    question,
    'action',
    { mode: 'read', commands: [], reportAllowed: false },
    async (input) => {
      expect(input.tools.map((tool) => tool.toolSpec.name)).toEqual(['outside_scope', 'clarify']);
      return {
        status: true,
        data: {
          text: JSON.stringify({
            command: 'customer',
            arguments: { name: 'Rowan', phone: '2025550101' },
          }),
        },
      };
    }
  );
  expect(result.suggestions).toEqual([]);
  expect(result.proposedTool).toBeUndefined();
});

test('Assist accepts interactive POS operators and rejects service identities', () => {
  const { requireOperator, allowed } = require('../../../src/services/ai-assist-operator');
  const user = {
    role: 'admin',
    access: { sales: { write: false }, pos_manager_approval: ['reprint_receipt'] },
  };
  expect(allowed(user, 'sales', 'write')).toBe(false);
  expect(allowed(user, 'pos', 'reprint_receipt')).toBe(false);
  for (const identity of [
    { isScopedApiToken: true },
    { isApiKey: true },
    { headers: { 'x-api-key': 'fixture' } },
  ]) {
    const response = { status: jest.fn().mockReturnThis(), json: jest.fn() },
      next = jest.fn();
    requireOperator({ user, headers: {}, ...identity }, response, next);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  }
});

test('an action referencing a sale cannot fall through to an unrelated report', async () => {
  const question = 'Could you take back the latest receipt?';
  expect(classifyGap(question, 'recent_sales')).toBe('action');
  const context = { commands: ['receipt_review'] };
  const run = (text, target, operation = 'return') =>
    clarify(text, 'action', context, async () => ({
      status: true,
      data: {
        text: JSON.stringify({ toolUse: { name: 'receipt_review', input: { target, operation } } }),
      },
    }));
  expect((await run(question, 'latest')).receiptReview).toEqual({ field: 'return' });
  expect((await run('Refund this bill', 'current')).receiptReview).toBeUndefined();
  expect((await run('Refund bill ABC', 'latest')).receiptReview).toBeUndefined();
  expect((await run('Void the last sale', 'latest')).receiptReview).toBeUndefined();
});
