'use strict';

const service = require('../../../src/services/ask-posnic.service');

test.each([
  'Would you sum up our receipts for the previous month',
  'Please total up takings today',
  'Add up all our sales yesterday',
])('simple aggregation goes directly to the recorded total for %s', (question) => {
  expect(service.intentFrom(question)).toBe('recorded_total');
});
test.each([
  'Add up receipts from Kim yesterday',
  'Sum sales today excluding refunds',
  'Add up card and cash receipts separately',
  'Add up the sales for yesterday and today',
  'Add up all sales for Coke',
  'How do I add up receipts?',
  'Add a logo to the receipt header',
])('qualified requests and help cannot fall through to unfiltered totals for %s', (question) => {
  expect(service.intentFrom(question)).not.toBe('recorded_total');
});

test.each([
  ['Iss mahine ka net tax', 'month'],
  ['is hafte ki sales', 'week'],
  ['pichhle mahine ka kharcha', 'last_month'],
  ['पिछले सप्ताह की बिक्री', 'last_week'],
  ['इस साल का लाभ', 'year'],
  ['இந்த மாதம் வரி', 'month'],
  ['கடந்த ஆண்டில் வருமானம்', 'last_year'],
  ['நேற்றைய விற்பனை', 'yesterday'],
  ['இன்று வரி', 'today'],
  ['aaj sales', 'today'],
])('relative report period %s', (question, period) => {
  expect(service.periodFrom(question, undefined, 'last_year')).toBe(period);
  expect(service.periodFrom(question, 'week')).toBe('week');
});
test('ambiguous relative expressions do not invent a date', () => {
  expect(service.localPeriod('kal')).toBeUndefined();
  expect(service.localPeriod('இந்த மாதம் கடந்த மாதம்')).toBeUndefined();
});

describe('AI Assist service', () => {
  test.each([
    ['Which day had the highest sales in the past 2 weeks?', 'peak_sales_day'],
    ['What hour had the most sales in the past two weeks?', 'peak_sales_hour'],
    ['Weekly sales for the last 2 weeks', 'weekly_sales'],
    ['Show me our latest receipt, no refund please', 'recent_sales'],
  ])('respects the requested operation and grouping for %s', (question, expected) => {
    expect(service.intentFrom(question)).toBe(expected);
  });
  test.each([
    'What should I record before the first live sale if my shop uses a cash drawer?',
    'Why should I record a cash expense paid from the drawer?',
  ])('routes the process question to published help: %s', (question) => {
    expect(service.intentFrom(question)).toBe('unknown');
  });
  test('last month uses the complete previous calendar month in the shop timezone', () => {
    expect(service.periodFrom('What were sales last month?')).toBe('last_month');
    expect(service.periodFrom('Compare sales this month versus last month')).toBe('month');
    const range = service.dateRange('last_month', 'Asia/Kolkata', new Date('2026-10-01T03:00:00Z'));
    expect(range.start_date.toISOString()).toBe('2026-08-31T18:30:00.000Z');
    expect(range.end_date.toISOString()).toBe('2026-09-30T18:29:59.999Z');
  });
  test('today and last week use outlet midnight rather than server midnight', () => {
    const at = new Date('2026-10-01T03:00:00Z');
    expect(service.dateRange('today', 'Asia/Kolkata', at).start_date.toISOString()).toBe(
      '2026-09-30T18:30:00.000Z'
    );
    const week = service.dateRange('last_week', 'Asia/Kolkata', at);
    expect(week.start_date.toISOString()).toBe('2026-09-19T18:30:00.000Z');
    expect(week.end_date.toISOString()).toBe('2026-09-26T18:29:59.999Z');
    expect(service.periodFrom('profit last year')).toBe('last_year');
  });
  test('explicit question periods override shop defaults and help does not become a sales report', () => {
    expect(service.periodFrom('profit this month', undefined, 'today')).toBe('month');
    expect(service.periodFrom('sales today', undefined, 'month')).toBe('today');
    expect(service.periodFrom('sales', undefined, 'week')).toBe('week');
    expect(service.intentFrom('How do I return a sale?')).toBe('refund_help');
    expect(service.intentFrom('How do I create a purchase order?')).toBe('unknown');
    expect(service.intentFrom('Where can I view sales reports?')).toBe('unknown');
    expect(service.intentFrom('Explain profit margins')).toBe('unknown');
  });
  test('routes common shop questions to trusted tools', () => {
    expect(service.intentFrom('How are sales today?')).toBe('sales');
    expect(service.intentFrom('What needs restocking?')).toBe('low_stock');
    expect(service.periodFrom('Show sales this month')).toBe('month');
    expect(service.intentFrom('Compare sales with the previous period')).toBe('comparison');
    expect(service.intentFrom('Show cash vs card payment mix')).toBe('payment_mix');
    expect(service.intentFrom('How much is overdue?')).toBe('receivables');
    expect(service.intentFrom('Prepare a stock count')).toBe('stock_count_action');
    expect(service.intentFrom('Create a WhatsApp campaign')).toBe('campaign_action');
    expect(service.intentFrom('How much GST was collected?')).toBe('tax');
    expect(service.intentFrom('Show hourly sales today')).toBe('hourly_sales');
    expect(service.intentFrom('Show daily sales this month')).toBe('daily_sales');
    expect(service.intentFrom('Show slow-moving products this month')).toBe('slow_items');
    expect(service.intentFrom('Which products have not sold this month?')).toBe('no_sale_items');
    expect(service.intentFrom('Show category performance')).toBe('category_performance');
    expect(service.intentFrom('Show customer segments this month')).toBe('customer_segments');
    expect(service.intentFrom('What should I reorder this week?')).toBe('reorder_suggestions');
    expect(service.intentFrom('Show reorder suggestions for next 14 days')).toBe(
      'reorder_suggestions'
    );
    expect(service.intentFrom('Show coupon promotion performance this month')).toBe(
      'promotion_performance'
    );
    expect(service.intentFrom('Coupon usage this week')).toBe('promotion_performance');
    expect(service.intentFrom('How do I create a coupon?')).toBe('unknown');
    expect(service.intentFrom('Prepare a sales draft')).toBe('sale_draft_action');
    expect(service.intentFrom('Prepare a supplier message')).toBe('supplier_message_action');
    expect(service.intentFrom('Draft a message to my supplier')).toBe('supplier_message_action');
    expect(service.intentFrom('Create a sale')).toBe('sale_checkout_action');
    expect(service.intentFrom('How do I create a sale?')).toBe('unknown');
  });

  test('formats sales from report values', () => {
    const result = service.answerOverview(
      'sales',
      { totals: { sales_amount: 123.45, sales_count: 3 }, topItems: [{ name: 'Tea' }] },
      'today'
    );
    expect(result.answer).toContain('123.45');
    expect(result.metrics).toContainEqual({ label: 'Top item', value: 'Tea' });
  });

  test('uses the complete low-stock count and previews items', () => {
    const result = service.answerOverview(
      'low_stock',
      { lowStock: { count: 7, items: [{ name: 'Milk', qty: 2 }] } },
      'today'
    );
    expect(result.answer).toBe('7 low-stock items · Lowest 1\nMilk · 2 on hand');
    expect(result.presentation.stats).toEqual([['Low-stock products', 7]]);
    expect(result.presentation.rows).toEqual([['Milk', 2]]);
    expect(result.metrics).toEqual([{ label: 'Milk', value: 2 }]);
  });

  test('does not reveal profit without the dashboard financial permission', () => {
    const result = service.answerOverview('profit', { financials: false }, 'month');
    expect(result.answer).toMatch(/does not have permission/i);
    expect(result.metrics).toEqual([]);
  });

  test('formats payment mix and top products from report output', () => {
    const overview = {
      paymentMix: [{ mode: 'Cash', pct: 60 }],
      topItems: [{ item_name: 'Tea', total_qty: 9 }],
    };
    expect(service.answerOverview('payment_mix', overview, 'today').metrics[0]).toEqual({
      label: 'Cash',
      value: '60.00%',
    });
    for (const question of [
      'which item most sales',
      'Which product has the most sales?',
      'What SKU sells the best this month?',
      'Which item has highest sales this week?',
      'Which product sold the most units today?',
      'Which SKU had the highest unit sales today?',
      'Which items had the highest quantity sold yesterday?',
    ])
      expect(service.intentFrom(question)).toBe('top_items');
    expect(service.intentFrom('Which item has the highest sales by revenue?')).toBe('unknown');
    expect(service.intentFrom('Tell me about item sales for Coke')).toBe('unknown');
    expect(service.intentFrom('Today what is maximum amount sales?')).toBe('largest_bill');
    expect(service.answerOverview('top_items', overview, 'today').answer).toContain('Tea: 9 sold');
    expect(service.answerOverview('top_items', overview, 'today').metrics[0]).toEqual({
      label: 'Tea',
      value: 9,
    });
  });

  test.each([null, undefined, NaN, Infinity, '42'])(
    'rejects unverified tax totals (%s)',
    (total_tax) => {
      expect(() => service.answerOverview('tax', { kpis: { total_tax } }, 'today')).toThrow(
        /tax summary/i
      );
    }
  );

  test.each([
    ['KWD', 1.234, 'KWD 1.234'],
    ['JPY', 0, 'JPY 0'],
  ])('formats tax in %s', (currency, total_tax, expected) => {
    const reply = service.answerOverview('tax', { kpis: { total_tax } }, 'today', currency);
    expect(reply.metrics[0].value).toBe(expected);
    expect(reply.answer).toContain(expected);
  });

  test('formats tax only from the report total', () => {
    expect(
      service.answerOverview('tax', { kpis: { total_tax: 42.25 } }, 'today').metrics[0]
    ).toEqual({ label: 'Tax collected', value: '42.25' });
  });
});

test('profit investigation reports measured component changes and checks cost coverage', () => {
  expect(service.intentFrom('Why is my profit decreasing?')).toBe('comparison');
  const current = {
    profit: { net_profit: 50, revenue: 200, cogs: 100, expenses: 50, cost_reliable: true },
  };
  const previous = {
    profit: { net_profit: 60, revenue: 180, cogs: 90, expenses: 30, cost_reliable: true },
  };
  const report = service.answerComparison(current, previous, 'profit');
  expect(report.presentations[1].rows).toContainEqual(['Operating expenses', 30, 50, 20]);
  current.profit.cost_reliable = false;
  expect(service.answerComparison(current, previous, 'profit').presentations).toBeUndefined();
});

test.each(['zero_stock', 'stock_received', 'sale_return', 'unregistered_report', undefined])(
  'overview cannot substitute sales figures for %s',
  (intent) => {
    expect(() =>
      service.answerOverview(intent, { totals: { sales_amount: 100, sales_count: 2 } }, 'today')
    ).toThrow(/report/i);
  }
);

test.each([
  {},
  { sales_days: ['Monday'], sales_amounts: [5] },
  { sales_count: -1, sales_amount: 10 },
  { sales_count: 1, sales_amount: NaN },
  { sales_count: 2, sales_amount: Infinity },
])('sales summaries reject incomplete totals %j', (totals) => {
  expect(() => service.answerOverview('sales', { totals }, 'today')).toThrow(/sales/i);
});
