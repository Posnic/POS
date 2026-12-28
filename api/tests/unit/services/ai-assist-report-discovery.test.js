'use strict';

jest.mock('../../../src/models/base.model', () => function MockBaseModel() {});
const {
  reportCapabilities,
  reportGates,
  availableReports,
} = require('../../../src/services/ai-assist-report-capabilities');
const { clarify } = require('../../../src/services/ask-posnic-routing');
const staff = require('../../../src/services/ai-assist-staff-activity');

const keys = Object.keys(reportCapabilities);
const grants = Object.fromEntries(
  Object.values(reportGates)
    .flat()
    .map((key) => [key, true])
);

test('the report catalog is immutable, complete and closed by default', () => {
  expect(Object.keys(availableReports(grants))).toEqual(keys);
  expect(availableReports()).toEqual({});
  expect(availableReports({})).toEqual({});
  expect(availableReports(Object.create(grants))).toEqual({});
  expect(Object.isFrozen(reportCapabilities)).toBe(true);
  expect(Object.isFrozen(reportGates)).toBe(true);
});

test.each(keys)(
  '%s requires each current permission even when all other permissions are granted',
  (key) => {
    const spec = reportCapabilities[key];
    const expected = [spec.permission || 'reportAllowed'];
    const catalogRankings = [
      'productRevenue',
      'productMargin',
      'negativeProductMargin',
      'zeroTaxSales',
      'productProfit',
      'productLoss',
      'slow',
      'unsold',
      'stockHealth',
    ];
    if ([...catalogRankings, 'performance', 'items', 'categories', 'salesByTender'].includes(key))
      expected.push('rankingSalesAllowed');
    if (catalogRankings.includes(key)) expected.push('catalogReportAllowed');
    if (key === 'dailyDiscounts' || key === 'dailyRefunds') expected.push('rankingSalesAllowed');
    if (['grossProfit', 'grossMargin', 'costOfGoodsSold'].includes(key))
      expected.push('rankingSalesAllowed');
    if (['netProfit', 'financialSummary', 'netMargin'].includes(key))
      expected.push('netEarningsAllowed');
    if (['cancelledInvoices', 'reversalReview', 'cancellationPatterns'].includes(key))
      expected.push('invoiceModuleAllowed');
    if (key === 'customer') expected.push('customerRevenueAllowed');
    if (key === 'salesForecast') expected.push('salesHistoryAllowed');
    if (key === 'tax') expected.push('taxReportAllowed');
    if (key === 'bill' || key === 'latest') expected.push('invoiceReportAllowed');
    if (key === 'employee') expected.push('employeeReportAllowed');
    if (staff.supports(spec.intent)) expected.push('staffActivityAllowed');
    expect(reportGates[key]).toEqual(expected);
    expect(Object.isFrozen(spec)).toBe(true);
    expect(Object.isFrozen(reportGates[key])).toBe(true);
    expect(availableReports(Object.fromEntries(expected.map((gate) => [gate, true])))[key]).toBe(
      spec.description
    );
    for (const gate of expected) {
      for (const invalid of [
        undefined,
        null,
        false,
        'false',
        'true',
        1,
        {},
        Promise.resolve(true),
      ]) {
        expect(Object.hasOwn(availableReports({ ...grants, [gate]: invalid }), key)).toBe(false);
      }
    }
  }
);

test.each([{}, Object.create(grants), { reportAllowed: 'false' }, { reportAllowed: 1 }])(
  'prior sales context and provider proposals cannot restore a missing permission %#',
  async (context) => {
    context.lastReport = { intent: 'sales', period: 'today' };
    for (const plan of [
      { report: 'total', period: 'today' },
      {
        toolUse: {
          name: 'commerce_review',
          input: { reports: ['salesByTender', 'dailyTrend'], period: 'today' },
        },
      },
    ]) {
      const requests = [];
      const result = await clarify(
        'Daily sales and how people paid today',
        'report',
        context,
        async (request) => {
          requests.push(JSON.parse(request.prompt));
          return { status: true, data: { text: JSON.stringify(plan) } };
        }
      );
      expect(result.tool).toBeUndefined();
      expect(result.suggestions).toEqual([]);
      for (const prompt of requests) {
        expect(Object.keys(prompt.reports || {})).toEqual([]);
        expect(prompt.lastReport).toBeFalsy();
      }
    }
  }
);

test('every registered report exposes a closed, independently usable planner schema', () => {
  const { reportParameters } = require('../../../src/services/ai-assist-report-capabilities');
  const ajv = new (require('ajv'))();
  const namedCustomers = [
    'customer',
    'loyaltyPoints',
    'customerSuggestions',
    'customerPurchases',
    'customerStatement',
  ];
  for (const key of keys) {
    const schema = reportParameters(key);
    const validate = ajv.compile(schema);
    const input = { report: key };
    const person =
      key === 'employee' ? 'employeeName' : namedCustomers.includes(key) ? 'customerName' : null;
    if (person) {
      expect(validate(input)).toBe(false);
      for (const bad of ['', '   ', 'a'.repeat(101), {}, true])
        expect(validate({ ...input, [person]: bad })).toBe(false);
      input[person] = 'River';
    }
    expect(validate(input)).toBe(true);
    expect(validate({ ...input, report: 'unknown' })).toBe(false);
    expect(validate({ ...input, period: 'tomorrow' })).toBe(key === 'outstandingOrders');
    for (const field of [
      'employeeName',
      'customerName',
      'branch_id',
      'user',
      'query',
      'action',
      'license',
    ]) {
      if (field !== person) expect(validate({ ...input, [field]: 'other' })).toBe(false);
    }
    if (
      [
        'compareBranchStock',
        'suggestTransfers',
        'salesForecast',
        'loyaltyPoints',
        'supplierBalances',
      ].includes(key)
    )
      expect(validate({ ...input, period: 'today' })).toBe(false);
    if (schema.properties.period) {
      schema.properties.period.enum.push('unexpected');
      expect(reportParameters(key).properties.period.enum).not.toContain('unexpected');
    }
  }
  for (const key of ['constructor', '__proto__', 'unknown'])
    expect(() => reportParameters(key)).toThrow();
});

test('ranking suggestions and the planner reflect the current sales and item grants', async () => {
  for (const [sales, items] of [
    [false, true],
    [true, false],
    [true, true],
  ]) {
    const context = {
      reportAllowed: true,
      rankingSalesAllowed: sales,
      catalogReportAllowed: items,
    };
    let offered;
    const result = await clarify(
      'Can I see a sales report please?',
      'report',
      context,
      async (request) => {
        offered = JSON.parse(request.prompt).reports;
        return { status: false };
      }
    );
    expect(Object.hasOwn(offered, 'items')).toBe(sales);
    expect(result.suggestions.includes('Show top products')).toBe(sales);
    expect(Object.hasOwn(offered, 'productRevenue')).toBe(sales && items);
    expect(Object.hasOwn(offered, 'stockHealth')).toBe(sales && items);
    expect(Object.hasOwn(offered, 'performance')).toBe(sales);
    expect(Object.hasOwn(offered, 'lowStock')).toBe(items);
  }
});
