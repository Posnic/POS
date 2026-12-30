'use strict';
const { rankReports, focusReports } = require('../../../src/services/ai-assist-report-ranking');
const { availableReports } = require('../../../src/services/ai-assist-report-capabilities');
const reports = availableReports({
  employeeReportAllowed: true,
  reportAllowed: true,
  taxReportAllowed: true,
});
function payload(question, extra = {}) {
  return {
    prompt: JSON.stringify({ question, reports, ...extra }),
    system: 'router',
    tools: [
      {
        toolSpec: {
          name: 'report',
          description: 'report',
          inputSchema: { json: { properties: { report: { enum: Object.keys(reports) } } } },
        },
      },
      { toolSpec: { name: 'clarify' } },
    ],
  };
}
test('ranking preserves the authorized tool and report set without changing source definitions', () => {
  const original = payload('What is my net tax due after input credits?');
  const before = JSON.stringify(original);
  const result = focusReports(original);
  const { reports: short, otherReportKeys } = JSON.parse(result.prompt);
  expect(Object.keys(short)[0]).toBe('tax');
  expect([...Object.keys(short), ...otherReportKeys].sort()).toEqual(Object.keys(reports).sort());
  expect(result.tools[0].toolSpec.inputSchema).toBe(original.tools[0].toolSpec.inputSchema);
  expect(result.tools[1]).toBe(original.tools[1]);
  expect(JSON.stringify(original)).toBe(before);
  expect(result.prompt.length).toBeLessThan(original.prompt.length);
});
test('an inaccessible capability cannot appear through a discovery synonym', () => {
  const available = availableReports({ taxReportAllowed: false });
  expect(rankReports(available, 'show net tax payable and GST credits')).not.toContain('tax');
});
test.each([
  ['இந்த மாதம் கடை செலவுகளுக்கு முன் கிடைத்த லாபம்', 'before shop expenses'],
  ['இந்த மாதம் கடை செலவுகளுக்குப் பிறகு லாபம்', 'after shop expenses'],
  ['What was left before shop expenses after goods costs?', 'before shop expenses'],
  ['How much profit after overheads?', 'after shop expenses'],
])('narrow earnings tools retain the right basis for %s', (question, phrase) => {
  const source = payload(question, { reports: { grossProfit: 'Gross', netProfit: 'Net' } });
  const focused = focusReports(source);
  expect(focused.system).toContain(phrase);
  expect(focused.tools).toBe(source.tools);
  expect(focused.prompt).toBe(source.prompt);
  expect(focusReports(payload(question, { reports: { netProfit: 'Net' } })).system).toBe('router');
});
test('time intervals and customer frequency stay separate from scope', () => {
  const monthly = focusReports(payload('கடந்த ஆண்டு மாதந்தோறும் வருவாய் என்ன?'));
  expect(monthly.system).toContain('monthlyTrend');
  expect(rankReports(reports, 'மாதம் மாதமாக வருவாய் போக்கை')[0]).toBe('monthlyTrend');
  const count = focusReports(
    payload('Is mahine repeat customers kitne hain?', { reports: { segments: 'Frequency' } })
  );
  expect(count.system).toContain('this month');
  expect(count.system).toContain('Count repeat customers');
  expect(
    focusReports(payload('Ippothu stock?', { reports: { stockHealth: 'Inventory' } })).system
  ).toContain('snapshot');
});
test('a newly registered capability can surface without an alias', () => {
  expect(
    rankReports(
      { ...reports, bakery: 'Sourdough fermentation readiness' },
      'Check sourdough fermentation'
    )[0]
  ).toEqual('bakery');
});
test('ambiguous requests, narrow scopes and followups leave discovery untouched', () => {
  for (const source of [
    payload('can you'),
    payload('tax due and credits', { reports: { tax: 'GST' } }),
    payload('tax due and credits', { lastReport: { intent: 'sales' } }),
    { ...payload('a'), prompt: 'bad' },
  ]) {
    expect(focusReports(source)).toBe(source);
  }
});

describe('contrast related business measures during discovery', () => {
  const { reportGates } = require('../../../src/services/ai-assist-report-capabilities');
  const all = availableReports(
    Object.fromEntries(
      Object.values(reportGates)
        .flat()
        .map((k) => [k, true])
    )
  );
  test.each([
    ['Which SKU brought in the most revenue?', ['productRevenue']],
    ['Quels produits génèrent le plus de chiffre d’affaires ?', ['productRevenue']],
    ['Welcher Artikel hat den höchsten Umsatz?', ['productRevenue']],
    [
      'Welche Waren auf Lager haben sich diesen Monat überhaupt nicht verkauft?',
      ['unsold', 'slow', 'zeroStock'],
    ],
    ['कौन से आइटम स्टॉक में हैं पर नहीं बिके?', ['unsold', 'slow']],
    ['இன்று விற்காத பொருட்கள் எவை?', ['unsold', 'slow']],
    ['Artículos por debajo del nivel de reorden', ['lowStock', 'zeroStock']],
    ['Qual o valor médio de cada transação?', ['averageTransactionValue', 'averageCustomerSpend']],
    [
      'Montant moyen des tickets de caisse',
      ['averageTransactionValue', 'averageRevenuePerCalendarDay'],
    ],
    ['Todas las formas de pago, ventas totales', ['total', 'salesByTender']],
    ['Lucro antes das despesas gerais', ['grossProfit', 'netProfit']],
    ['Welche Artikel haben wir am häufigsten verkauft?', ['items']],
  ])('%s', (question, expected) => {
    const ranked = rankReports(all, question);
    expect(ranked).toEqual(expect.arrayContaining(expected));
    expect(ranked.length).toBeLessThanOrEqual(8);
    const limited = Object.fromEntries(Object.entries(all).filter(([k]) => k !== expected[0]));
    expect(rankReports(limited, question)).not.toContain(expected[0]);
  });
  test('new reports remain discoverable alongside overlapping concepts', () => {
    const expanded = { ...all, seasonal: 'Solstice festival vouchers' };
    const question =
      'Average ticket by customer, total all payment methods, unsold stock products, solstice festival vouchers';
    expect(rankReports(expanded, question)).toContain('seasonal');
  });
  test('no vocabulary match can insert an unavailable tool or change followup context', () => {
    const question = 'Welche Waren wurden nicht verkauft?';
    const source = payload(question, {
      reports: all,
      lastReport: { intent: 'no_sale_items', period: 'month' },
    });
    expect(focusReports(source)).toBe(source);
    const next = focusReports(payload(question, { reports: all }));
    const { reports: short, otherReportKeys } = JSON.parse(next.prompt);
    expect(Object.keys(short)).toContain('unsold');
    expect([...Object.keys(short), ...otherReportKeys].sort()).toEqual(Object.keys(all).sort());
  });
});

test('inventory and supplier concepts rank contrasts within the permitted registry', () => {
  const { metricAlternatives } = require('../../../src/services/ai-assist-report-concepts');
  const keys = [
    'supplierBalances',
    'inboundDeliveries',
    'zeroStock',
    'negativeStock',
    'stockValuation',
    'missingProductImages',
  ];
  for (const [q, first] of [
    ['Produtos sem fotos', 'missingProductImages'],
    ['Stock below zero', 'negativeStock'],
    ['Inventario sin unidades', 'zeroStock'],
    ['स्टॉक की कीमत', 'stockValuation'],
    ['Saldo pendiente de proveedores', 'supplierBalances'],
    ['சப்ளையரிடம் இருந்து வந்த பொருட்கள்', 'inboundDeliveries'],
  ]) {
    expect(metricAlternatives(q, keys)[0]).toBe(first);
    expect(
      metricAlternatives(
        q,
        keys.filter((k) => k !== first)
      )
    ).not.toContain(first);
  }
  expect(metricAlternatives('Sales today for 0 customers', keys)).toEqual([]);
});
test('a wide native catalogue keeps every authorized report available for unranked questions and follow-ups', () => {
  const { fitNativeReports } = require('../../../src/services/ai-assist-report-ranking');
  const data = payload('இன்றைய விற்பனையை கட்டண வகைப்படி பிரித்துக் காட்டவும்');
  const options = data.tools[0].toolSpec.inputSchema.json.properties.report.enum;
  const descriptions = Object.fromEntries(
    options.map((key) => [key, key + ' details '.repeat(100)])
  );
  const prior = { intent: 'recorded_total', period: 'yesterday', filters: { payment: 'cash' } };
  const body = { ...JSON.parse(data.prompt), reports: descriptions, lastReport: prior };
  const request = { ...data, prompt: JSON.stringify(body) };
  const original = JSON.stringify(request);
  const limit = 3200;
  expect(request.prompt.length).toBeGreaterThan(limit);
  const result = fitNativeReports(request, limit);
  expect(result.prompt.length).toBeLessThanOrEqual(limit);
  const after = JSON.parse(result.prompt);
  expect(after.question).toEqual(body.question);
  expect(after.lastReport).toEqual(prior);
  expect(after.reports.total).toEqual(descriptions.total);
  expect(result.tools).toBe(request.tools);
  expect(JSON.stringify(request)).toEqual(original);
  for (const [key, description] of Object.entries(after.reports))
    expect(description).toBe(descriptions[key]);
  expect(fitNativeReports(result, limit)).toBe(result);
  const incomplete = {
    ...request,
    prompt: JSON.stringify({ ...body, reports: { ...descriptions, missing: 'Unlisted' } }),
  };
  expect(fitNativeReports(incomplete, limit)).toBe(incomplete);
  const oversized = {
    ...request,
    prompt: JSON.stringify({ ...body, question: 'x'.repeat(limit) }),
  };
  expect(fitNativeReports(oversized, limit).prompt.length).toBeGreaterThan(limit);
});
