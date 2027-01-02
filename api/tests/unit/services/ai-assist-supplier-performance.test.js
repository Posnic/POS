'use strict';
const { ObjectId } = require('mongodb');
jest.mock('../../../src/services/demo-data', () => ({ filterFor: async () => ({}) }));
const performanceReport = require('../../../src/services/ai-assist-supplier-performance');
let req, orders, logs, aggregate, stock, order, receipt, arrival, supplier, item;
const read = (
  question = 'Supplier performance for the past 7 days',
  kind = 'supplier_performance',
  prior
) => performanceReport.read(req, question, kind, prior);
beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-03-10T02:00:00Z') });
  const branchId = new ObjectId(),
    licenseId = new ObjectId();
  supplier = new ObjectId();
  item = new ObjectId();
  receipt = {
    _id: new ObjectId(),
    supplier_id: supplier,
    receiving_id: 'R1',
    receiving_status: 'Received',
    items: [{ item_id: item, item_quantity: 2.5 }],
  };
  order = {
    _id: new ObjectId(),
    po_id: 'PO1',
    supplier_id: supplier,
    supplier_name: 'Orchard',
    expected_date: new Date('2026-03-08T00:00:00Z'),
    items: [{ item_id: item, qty_ordered: 2.5 }],
    links: [receipt],
    status: 'closed',
  };
  arrival = {
    reference: 'R1',
    view_item_id: item,
    item_quantity: 2.5,
    date: new Date('2026-03-09T03:59:59Z'),
  };
  orders = [order];
  logs = [arrival];
  aggregate = jest.fn(() => ({ toArray: async () => orders }));
  stock = jest.fn(() => logs);
  const tables = {
    branches: { findOne: async () => ({ time_zone: 'America/New_York' }) },
    purchase_orders: { aggregate },
    stocklogs: { aggregate: stock },
  };
  req = { tenantContext: { branchId, licenseId }, db: { collection: (name) => tables[name] } };
});
afterEach(() => jest.useRealTimers());

test('rolling windows cover local dates through the current instant across daylight saving', async () => {
  const period = performanceReport.periodRange('past 7 days', 'America/New_York');
  expect(period.start_date.toISOString()).toBe('2026-03-03T05:00:00.000Z');
  expect(period.end_date.toISOString()).toBe('2026-03-10T02:00:00.000Z');
  const result = await read();
  expect(result.period).toBe('2026-03-03 to 2026-03-09');
  const [pipeline] = aggregate.mock.calls[0];
  const expected_date = {
    $gte: new Date('2026-03-03T00:00:00Z'),
    $lt: new Date('2026-03-10T00:00:00Z'),
  };
  expect(pipeline[0].$match.expected_date).toEqual(expected_date);
  expect(pipeline.find((s) => s.$unionWith).$unionWith.pipeline[0].$match.expected_date).toEqual(
    expected_date
  );
  expect(result.presentations[1].rows[0].slice(2)).toEqual([
    '2026-03-08',
    '2026-03-08',
    'On time',
    0,
  ]);
  expect(result.purchase_sources).toEqual({
    orders: [String(order._id)],
    receipts: [String(receipt._id)],
  });
});

test.each(['last 1 day', 'past 1 day', 'today'])('one outlet date for %s', async (phrase) => {
  expect((await read(phrase)).period).toBe('2026-03-09 to 2026-03-09');
});

test.each([
  'last 0 days',
  'last 1000 days',
  'past 1.5 days',
  'last 7 days and 30 days',
  'last 7 days except today',
  'last 7 days excluding weekends',
  'last 7 days and yesterday',
])('declines %s before reading records', async (phrase) => {
  const report = await read('Supplier performance ' + phrase);
  expect(report.answer).toMatch(/cannot apply/);
  expect(aggregate).not.toHaveBeenCalled();
});

test('dates the last required fraction of the delivery using the outlet day', async () => {
  arrival.item_quantity = 2;
  logs.unshift({ ...arrival, item_quantity: 0.5, date: new Date('2026-03-09T04:00:00Z') });
  const result = await read();
  expect(result.presentations[0].rows[0]).toEqual(['Orchard', 1, '0.0%', 1, '1.0', 0, 0]);
  expect(result.presentations[1].rows[0].slice(3)).toEqual(['2026-03-09', 'Late', 1]);
});

test('an extra delivery after completion does not make the order late', async () => {
  receipt.items[0].item_quantity = 3;
  logs.push({ ...arrival, item_quantity: 0.5, date: new Date('2026-03-09T04:01:00Z') });
  expect((await read()).presentations[1].rows[0][4]).toBe('On time');
});

test.each([
  'pending',
  'hidden',
  'missing',
  'reversed',
  'future',
  'supplier',
  'quantity',
  'different item',
  'unknown status',
  'empty receipt',
  'native return',
])('excludes unreliable arrival evidence from the rate for %s', async (problem) => {
  if (problem === 'pending') receipt.stock_movement_pending = true;
  if (problem === 'hidden') order.unavailable = [{ missing: true }];
  if (problem === 'missing') logs = [];
  if (problem === 'reversed') arrival.reversed = true;
  if (problem === 'future') arrival.date = new Date(Date.now() + 60000);
  if (problem === 'supplier') receipt.supplier_id = new ObjectId();
  if (problem === 'quantity') receipt.items[0].item_quantity = 2.501;
  if (problem === 'different item') arrival.view_item_id = new ObjectId();
  if (problem === 'unknown status') receipt.receiving_status = 'Unconfirmed';
  if (problem === 'empty receipt') {
    receipt.items = [];
    logs = [];
    order.status = 'ordered';
  }
  if (problem === 'native return') {
    order.native = true;
    receipt.receiving_status = 'PartialReturn';
  }
  const report = await read();
  expect(report.presentations[1].rows[0][4]).toBe('Unverified');
  expect(report.presentations[0].rows[0].slice(2)).toEqual(['—', 0, '—', 0, 1]);
});

test('separates due today and overdue from late completions and skips missing suppliers', async () => {
  order.status = 'ordered';
  order.links = [];
  orders.push(
    { ...order, po_id: 'PO2', expected_date: new Date('2026-03-09') },
    { ...order, supplier_id: null }
  );
  const result = await read();
  expect(result.presentations[0].rows).toEqual([['Orchard', 2, '—', 0, '—', 1, 0, 1]]);
  expect(result.presentations[0].note).toContain('Excluded 1 without supplier ID');
  expect(result.presentations[1].rows.map((r) => r[4])).toEqual(['Due today', 'Overdue']);
});

test('preserves a repeat-late request across a rolling follow-up', async () => {
  arrival.date = new Date('2026-03-09T04:00:01Z');
  const prompt = 'Which suppliers frequently deliver late?';
  expect(performanceReport.intent(prompt)).toBe('late_suppliers');
  const first = await read(prompt, 'late_suppliers');
  expect(first.repeat_late).toBe(true);
  expect(first.presentations).toBeUndefined();
  const next = 'What about the last 14 days?';
  expect(performanceReport.continuation.test(next)).toBe(true);
  orders.push({
    ...order,
    po_id: 'PO2',
    _id: new ObjectId(),
    links: [{ ...receipt, _id: new ObjectId(), receiving_id: 'R2' }],
  });
  logs.push({ ...arrival, reference: 'R2' });
  const result = await read(next, 'late_suppliers', first);
  expect(result.presentations[0].rows[0].slice(1, 5)).toEqual([2, '0.0%', 2, '1.0']);
  expect(result.presentations[1].supplierGroups).toEqual([0, 0]);
});

test('refuses to rank a truncated sample before loading stock movements', async () => {
  orders = Array(1001).fill(order);
  expect((await read()).answer).toMatch(/partial sample/);
  expect(stock).not.toHaveBeenCalled();
});
