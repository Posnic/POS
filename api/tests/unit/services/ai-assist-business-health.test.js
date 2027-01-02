'use strict';

// Router tests use a supplied capability context and never load tenant settings.
jest.spyOn(require('../../../src/models/base.model').prototype, 'initializeDB').mockResolvedValue();
afterAll(() => jest.restoreAllMocks());
const health = require('../../../src/services/ai-assist-business-health');
const { classifyGap, clarify } = require('../../../src/services/ask-posnic-routing');

const question = 'How do earnings, the value of stock and unpaid bills look this month?';
const provider = (report) => async () => ({
  status: true,
  data: {
    text: JSON.stringify({ toolUse: { name: 'report', input: { report, period: 'this month' } } }),
  },
});

test('a combined request preserves three dimensions and the requested period', async () => {
  expect(classifyGap(question, 'profit')).toBe('report');
  const result = await clarify(
    question,
    'report',
    { businessHealthAllowed: true },
    provider('businessHealth')
  );
  expect(result.tool).toMatchObject({ intent: 'business_health', period: 'this month' });
});

test('a single financial statement cannot replace combined results', async () => {
  const result = await clarify(
    question,
    'report',
    { businessHealthAllowed: true },
    provider('financialSummary')
  );
  expect(result.tool).toBeUndefined();
});

test('missing permissions exclude the composite report even if the provider requests it', async () => {
  const result = await clarify(
    question,
    'report',
    { businessHealthAllowed: false },
    provider('businessHealth')
  );
  expect(result.tool).toBeUndefined();
});

test.each(['all branches', 'next quarter', 'cash only', 'for employees', 'except returns'])(
  'does not silently discard a filter for %s',
  (filter) => {
    expect(health.supported(question + ' ' + filter)).toBe(false);
  }
);

test.each([
  'Pay unpaid balances from the profit on stock',
  'Show stock valuation',
  'Open unpaid balances',
])('avoids taking over unrelated requests such as %s', (text) => {
  expect(health.composite(text)).toBe(false);
});
