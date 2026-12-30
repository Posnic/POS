const directory = require('../../../src/services/ai-assist-directory-query');
const { reportCapabilities } = require('../../../src/services/ai-assist-report-capabilities');
const reports = Object.keys(reportCapabilities).map((name) => ({ name }));
const actions = require('../../../src/services/ai-assist-action-registry').manifest();

test('directory includes each registered operation under at least one business area', () => {
  const seen = new Set();
  for (const area of [
    'Sales',
    'Inventory',
    'Customers',
    'Products',
    'Purchasing',
    'Employees',
    'Finance',
    'Payments',
    'Marketing',
    'Promotions',
    'Pricing',
    'Loyalty',
    'Cash Book',
    'Business',
  ]) {
    const query = directory.request('What can you do with ' + area + '?');
    expect(query.area).toBe(area);
    const result = directory.filter({ reports, actions }, query, reportCapabilities);
    for (const entry of [...result.actions, ...result.reports]) seen.add(entry);
  }
  expect([...actions, ...reports].filter((r) => !seen.has(r))).toEqual([]);
});
test('marketing topics narrow the authorized campaign list without adding permissions', () => {
  for (const topic of ['marketing', 'campaigns', 'customer messages']) {
    const query = directory.request('Which ' + topic + ' actions can I use?');
    expect(query).toEqual({ area: 'Marketing', kind: 'actions' });
    expect(
      directory.filter({ reports, actions }, query, reportCapabilities).actions.map((a) => a.name)
    ).toEqual(['campaign']);
    const restricted = actions.filter((a) => a.name !== 'campaign');
    expect(
      directory.filter({ reports, actions: restricted }, query, reportCapabilities).actions
    ).toEqual([]);
  }
});
test('a new report can opt into multiple areas and still requires a catalog grant', () => {
  const report = { name: 'regionalDemand' };
  const registry = { regionalDemand: { topics: ['Sales', 'Inventory'] } };
  for (const area of ['sales', 'stock']) {
    const query = directory.request('Which ' + area + ' reports can I use?');
    for (const allowed of [[], [report]])
      expect(directory.filter({ reports: allowed, actions }, query, registry)).toEqual({
        reports: allowed,
        actions: [],
      });
  }
});
test.each([
  'Show sales for today',
  'List overdue customers',
  'Which reports should I email?',
  'List scheduled reports',
  'Show stock reports for June',
  'Show my sales reports for this week',
  'How do I delete sales?',
  'What can you do with supplier accounts and tax?',
])('leaves operational requests alone: %s', (q) => {
  expect(directory.request(q)).toBeUndefined();
});
test('inventory discovery follows outlet report categories and the authorized list', () => {
  const query = directory.request('Show inventory reports');
  const available = [{ name: 'missingBarcodes' }, { name: 'lowStock' }];
  expect(
    directory.filter({ reports: available, actions: [] }, query, reportCapabilities).reports
  ).toEqual(available);
  expect(directory.filter({ reports: [], actions: [] }, query, reportCapabilities).reports).toEqual(
    []
  );
});

describe('saved reports use current discovery permissions', () => {
  const {
    reportHistoryAllowed,
    reportGates,
    availableReports,
    commerceReports,
  } = require('../../../src/services/ai-assist-report-capabilities');
  const all = Object.fromEntries(
    Object.values(reportGates)
      .flat()
      .map((k) => [k, true])
  );
  test.each(Object.keys(reportCapabilities))('%s follows each required grant', (key) => {
    const { intent, profile, sections = [] } = reportCapabilities[key];
    const payload = { intent, customer_profile: profile };
    expect(reportHistoryAllowed(all, payload)).toBe(true);
    const children = Object.keys(reportCapabilities).filter((k) =>
      sections.includes(reportCapabilities[k].intent)
    );
    for (const name of [key, ...children]) {
      for (const gate of reportGates[name]) {
        const current = { ...all, [gate]: false };
        expect(availableReports(current)).not.toHaveProperty(name);
        expect(reportHistoryAllowed(current, payload)).toBe(false);
        expect(reportHistoryAllowed({ ...all, [gate]: 1 }, payload)).toBe(false);
      }
    }
  });
  test('each combined report retains all component grants', () => {
    for (const key of commerceReports) {
      const other = commerceReports.find((k) => k !== key);
      const payload = {
        intent: 'commerce_review',
        components: [key, other].map((k) => reportCapabilities[k].intent),
      };
      expect(reportHistoryAllowed(all, payload)).toBe(true);
      for (const gate of reportGates[key])
        expect(reportHistoryAllowed({ ...all, [gate]: false }, payload)).toBe(false);
    }
    expect(
      reportHistoryAllowed(all, {
        intent: 'commerce_review',
        components: ['daily_sales', 'unknown'],
      })
    ).toBe(false);
    expect(
      reportHistoryAllowed(all, { intent: 'customer_revenue', customer_profile: 'unknown' })
    ).toBe(false);
  });
});

test('new module categories and report topics are searchable without granting access', () => {
  const moduleAction = { name: 'repairOrder', category: 'Repair Desk' };
  const report = { name: 'repairTime' };
  const registry = { repairTime: { category: 'Service Centre', topics: ['Repair Desk'] } };
  const topics = directory.topicIndex(registry, [moduleAction]);
  const q = directory.request('What can you do with repair desk?', topics);
  expect(q).toEqual({ area: 'Repair Desk', kind: 'tasks' });
  const granted = { actions: [moduleAction], reports: [report] };
  expect(directory.filter(granted, q, registry)).toEqual(granted);
  expect(directory.filter({ actions: [], reports: [] }, q, registry)).toEqual({
    actions: [],
    reports: [],
  });
  const onlyReport = directory.request('Show me service centre reports', topics);
  expect(onlyReport).toEqual({ area: 'Service Centre', kind: 'reports' });
  expect(directory.filter(granted, onlyReport, registry)).toEqual({
    actions: [],
    reports: [report],
  });
  expect(directory.request('Show repair desk reports for yesterday', topics)).toBeUndefined();
  expect(directory.request('Which repair actions can I use?', topics)).toBeUndefined();
});

test('short directory changes accept a single topic or task type without absorbing business requests', () => {
  expect(directory.refinement('What about stock?')).toEqual({ area: 'Inventory' });
  expect(directory.refinement('and Payables?')).toEqual({ area: 'Payables' });
  expect(directory.refinement('Just the reports')).toEqual({ kind: 'reports' });
  expect(directory.refinement('Actions instead')).toEqual({ kind: 'actions' });
  for (const q of [
    'What about today?',
    'What about sales yesterday?',
    'And 5 Coke?',
    'Only unpaid',
    'Show sales',
    'Run the tax report',
    'What about stock and sales?',
  ])
    expect(directory.refinement(q)).toBeUndefined();
});
