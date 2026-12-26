'use strict';

const { ObjectId } = require('mongodb');
jest.mock('../../../src/services/ask-posnic-platform.service', () => ({
  getPreferences: jest.fn(),
  saveMessage: jest.fn(),
  audit: jest.fn(),
}));
jest.mock('../../../src/services/ai-assist-supplier-prices', () => ({
  canRead: (req, prefs) => prefs.financial,
}));
jest.mock('../../../src/services/ai-assist-operator', () => ({
  allowed: (user, module, action) => user[module]?.[action],
}));
jest.mock('../../../src/services/demo-data', () => ({ filterFor: async () => ({}) }));
const platform = require('../../../src/services/ask-posnic-platform.service');
const review = require('../../../src/services/ai-assist-order-check');
let req, prefs, orders, aggregate, branch, receipt, order, itemId, res;
const ask = (suffix = '', kind = 'order_match') =>
  review.fromChat(req, 'Compare supplier invoices against purchase orders ' + suffix, prefs, kind);
const exportRequest = (result) => ({
  report_branch: result.scope.branch_id,
  intent: result.intent,
  ...result.purchase_export,
});
beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({ now: new Date('2026-04-01T00:05:00+05:30') });
  prefs = { financial: true };
  platform.getPreferences.mockResolvedValue(prefs);
  platform.saveMessage.mockResolvedValue('sample-chat');
  itemId = new ObjectId();
  const supplier = new ObjectId();
  receipt = {
    _id: new ObjectId(),
    supplier_id: supplier,
    receiving_id: 'R1',
    receiving_status: 'Received',
    items: [{ item_id: itemId, item_price: 10, item_quantity: 2.125 }],
    invoice_total_declared: 21.25,
    total_amount: 21.25,
  };
  order = {
    _id: new ObjectId(),
    supplier_id: supplier,
    supplier_name: 'Hill Farm',
    po_id: 'PO1',
    order_date: new Date('2026-03-31T23:58:00+05:30'),
    items: [{ item_id: itemId, item_name: 'Tea', qty_ordered: 2.125, unit_cost: 10 }],
    links: [receipt],
  };
  orders = [order];
  aggregate = jest.fn(() => ({ toArray: async () => orders.slice() }));
  branch = jest.fn().mockResolvedValue({ time_zone: 'Asia/Kolkata' });
  const collections = {
    branches: { findOne: branch },
    purchase_orders: { aggregate },
    receivings: {},
  };
  req = {
    tenantContext: { branchId: new ObjectId(), licenseId: new ObjectId() },
    assistAccess: { cloud: true },
    user: { _id: new ObjectId(), receiving: { read: true } },
    body: {},
    db: { collection: (name) => collections[name] },
  };
  res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
});
afterEach(() => jest.useRealTimers());

test.each([
  'for last month',
  'during PREVIOUS MONTH',
  'in Last   Month',
  'for last\nmonth',
  'last\tmonth',
])('scopes %s by local order date and includes later deliveries', async (suffix) => {
  const result = await ask(suffix);
  expect(result.period).toBe('last_month');
  expect(result.scope).toMatchObject({
    from: '2026-02-28T18:30:00.000Z',
    to: '2026-03-31T18:29:59.999Z',
    timezone: 'Asia/Kolkata',
  });
  const [pipeline] = aggregate.mock.calls[0];
  const { branchId, licenseId } = req.tenantContext;
  expect(pipeline[0].$match).toMatchObject({
    branch_id: branchId,
    license: licenseId,
    order_date: { $gte: new Date(result.scope.from), $lte: new Date(result.scope.to) },
  });
  const links = pipeline.at(-1).$lookup;
  expect(links.pipeline[0].$match).toMatchObject({ branch_id: branchId, license: licenseId });
  expect(links.pipeline[0].$match.date).toBeUndefined();
  expect(result.presentation.rows[0].at(-1)).toBe('2026-03-31');
  expect(result.purchase_sources).toBeUndefined();
  req.body = exportRequest(result);
  await review.checkExport(req, res);
  expect(res.json).toHaveBeenCalledWith({
    type: 'success',
    data: { check: req.body.check, views: [result.presentation], period: 'last_month' },
  });
});
test.each([
  'for today and yesterday',
  'from last month',
  'last week and this week',
  'for last month only',
  'for supplier 12',
  'for PO-123',
])('declines unsupported filter %s without widening the query', async (suffix) => {
  const result = await ask(suffix);
  expect(result.answer).toMatch(/cannot apply that filter/);
  expect(result.presentation).toBeUndefined();
  expect(aggregate).not.toHaveBeenCalled();
});
test('split quantities include returns that reduced the received balance', async () => {
  receipt.items[0].item_quantity = 1;
  receipt.items_return = [
    {
      returnArray: {
        returnValue: [{ item_id: itemId, item_quantity: 0.125, reduces_received_balance: true }],
      },
    },
  ];
  order.links.push({ ...receipt, _id: new ObjectId(), receiving_id: 'R2', items_return: [] });
  const result = await ask();
  expect(result.presentation.rows).toEqual([
    [
      'PO1',
      'Hill Farm',
      'R1, R2',
      'Matched',
      'R1 recorded 21.25, invoiced 21.25; R2 recorded 21.25, invoiced 21.25',
    ],
  ]);
  expect((await ask('', 'order_exceptions')).presentation).toBeUndefined();
  expect(order.links).toHaveLength(2);
});
test.each([
  [0.5, 'Matched'],
  [0.51, 'Invoice total differs'],
])('checks declared total at a difference of %s', async (delta, status) => {
  receipt.invoice_total_declared += delta;
  expect((await ask()).presentation.rows[0][3]).toBe(status);
});
test('shows the receipt behind a missing invoice total without certifying a match', async () => {
  delete receipt.invoice_total_declared;
  const result = await ask();
  expect(result.presentation.rows[0].slice(3)).toEqual([
    'Receipts agree · Invoice unchecked',
    'R1 invoice total missing',
  ]);
  expect(result.answer).toContain('0 matched.');
});
test('distinguishes short delivery, changed supplier and changed cost without saving a correction', async () => {
  receipt.items[0].item_quantity = 1.125;
  receipt.items[0].item_price = 12;
  receipt.supplier_id = new ObjectId();
  order.status = 'closed';
  const result = await ask('', 'order_exceptions');
  expect(result.presentation.rows[0].slice(3)).toEqual([
    'Supplier differs · Unit cost differs · Closed short',
    'R1 recorded 21.25, invoiced 21.25; Tea cost 10 → 12; Tea 2.125 → 1.125',
  ]);
  expect(order.items[0].unit_cost).toBe(10);
});
test.each(['unavailable', 'stock pending'])(
  'does not claim a shortage with %s links',
  async (state) => {
    if (state === 'unavailable') order.unavailable = [{ missing: true }];
    else receipt.stock_movement_pending = true;
    receipt.items[0].item_quantity = 0;
    const row = (await ask()).presentation.rows[0];
    expect(row[3]).toMatch(/Unverified quantities|Unfinished stock movement/);
    expect(row[4]).toBe('—');
  }
);
test.each(['actor', 'amount', 'date', 'branch', 'capability', 'permission', 'invalid'])(
  'revalidates export after a change to %s',
  async (change) => {
    const result = await ask('yesterday');
    req.body = exportRequest(result);
    if (change === 'actor') req.user._id = new ObjectId();
    if (change === 'amount') receipt.total_amount = 30;
    if (change === 'date') jest.advanceTimersByTime(86400000);
    if (change === 'branch') req.tenantContext.branchId = new ObjectId();
    if (change === 'invalid') req.body.window = 'yesterday and today';
    if (change === 'permission') req.user.receiving.read = false;
    if (change === 'capability') prefs.financial = false;
    if (['permission', 'capability'].includes(change)) {
      await expect(review.checkExport(req, res)).rejects.toMatchObject({ statusCode: 403 });
      expect(res.json).not.toHaveBeenCalled();
    } else {
      await review.checkExport(req, res);
      expect(res.status).toHaveBeenCalledWith(
        change === 'branch' ? 403 : change === 'invalid' ? 400 : 409
      );
      expect(res.json.mock.calls[0][0].data).toBeUndefined();
    }
  }
);

test.each(['visible', 'receipt', 'order', 'wrong outlet', 'malformed', 'offline', 'permission'])(
  'saved report visibility depends on every source · %s',
  async (change) => {
    const payload = await ask();
    payload.purchase_sources = { orders: [String(order._id)], receipts: [String(receipt._id)] };
    if (change === 'malformed') payload.purchase_sources.orders = ['bad'];
    if (change === 'wrong outlet') payload.scope.branch_id = String(new ObjectId());
    if (change === 'offline') req.assistAccess.cloud = false;
    if (change === 'permission') prefs.financial = false;
    const lookups = [];
    for (const [name, doc, hidden] of [
      ['purchase_orders', order, 'order'],
      ['receivings', receipt, 'receipt'],
    ]) {
      req.db.collection(name).find = (filter) => {
        lookups.push(filter);
        return { maxTimeMS: () => (change === hidden ? [] : [{ _id: doc._id }]) };
      };
    }
    const canShow = await review.savedAccess(req, prefs, [
      { messages: [{ role: 'assistant', payload }] },
    ]);
    expect(canShow(payload)).toBe(change === 'visible');
    expect(lookups).toHaveLength(['visible', 'receipt', 'order'].includes(change) ? 2 : 0);
    for (const filter of lookups) {
      expect(filter).toMatchObject({
        branch_id: req.tenantContext.branchId,
        license: req.tenantContext.licenseId,
        training: { $ne: true },
      });
    }
  }
);

test('legacy snapshots are checked against a fresh report once per period', async () => {
  const original = await ask('yesterday');
  const changed = {
    ...original,
    purchase_export: { ...original.purchase_export, check: '0'.repeat(64) },
  };
  aggregate.mockClear();
  const messages = [original, changed].map((payload) => ({ role: 'assistant', payload }));
  const canShow = await review.savedAccess(req, prefs, [{ messages }]);
  expect(aggregate).toHaveBeenCalledTimes(1);
  expect(canShow(original)).toBe(true);
  expect(canShow(changed)).toBe(false);
});

test('a capped review omits the extra order and discloses the limit', async () => {
  orders = Array.from({ length: 101 }, (_, i) => ({
    ...order,
    _id: new ObjectId(),
    po_id: 'P-' + i,
  }));
  const result = await ask();
  expect(result.answer).toContain('Only the latest 100 orders');
  expect(result.presentation.rows).toHaveLength(100);
  expect(result.presentation.rows.at(-1)[0]).toBe('P-99');
});

test('invalid quantities and missing references never show as matched', async () => {
  order.items[0].qty_ordered = '2.1251';
  receipt.items[0].item_id = 'unknown';
  receipt.receiving_status = 'unspecified';
  const result = await ask('', 'order_exceptions');
  const status = result.presentation.rows[0][3];
  expect(status).toContain('Invalid order quantity');
  expect(status).toContain('Missing item ID');
  expect(status).toContain('Verify receipt status');
});

test('a report is not a command to create or pay an order', () => {
  expect(review.intent('Compare supplier invoices with purchase orders')).toBe('order_match');
  expect(review.intent('Show purchase order discrepancies')).toBe('order_exceptions');
  expect(review.discovery('Are the supplier deliveries different from the orders?')).toBe(true);
  for (const action of ['create', 'pay', 'cancel', 'send']) {
    const text = action + ' purchase orders and match supplier invoices';
    expect(review.intent(text)).toBeUndefined();
    expect(review.discovery(text)).toBe(false);
  }
});

test('rechecks identical windows once and does not show altered saved values', async () => {
  const snapshot = await ask('for the last 7 days');
  snapshot.purchase_sources = { orders: [String(order._id)], receipts: [String(receipt._id)] };
  req.db.collection('purchase_orders').find = () => ({ maxTimeMS: () => [order] });
  req.db.collection('receivings').find = () => ({ maxTimeMS: () => [receipt] });
  const altered = structuredClone(snapshot);
  altered.presentation.rows[0][3] = 'Outstanding';
  const stale = new Map();
  aggregate.mockClear();
  const chats = [snapshot, altered].map((payload) => ({
    messages: [{ role: 'assistant', payload }],
  }));
  const show = await review.savedAccess(req, prefs, chats, stale);
  expect(aggregate).toHaveBeenCalledTimes(1);
  expect(show(snapshot)).toBe(true);
  expect(show(altered)).toBe(false);
  expect([...stale.keys()]).toEqual([altered]);
  expect(stale.get(altered)).toBe('Match supplier invoices with purchase orders for last 7 days');
});

test('a saved date window expires after outlet midnight even with identical rows', async () => {
  const payload = await ask('for the last 7 days');
  const stale = new Map();
  jest.advanceTimersByTime(86400000);
  const show = await review.savedAccess(
    req,
    prefs,
    [{ messages: [{ role: 'assistant', payload }] }],
    stale
  );
  expect(show(payload)).toBe(false);
  expect(stale.has(payload)).toBe(true);
});

test('does not read reports for invalid historical filters', async () => {
  const payload = await ask();
  payload.purchase_export.window = 'last 7 days and today';
  aggregate.mockClear();
  const show = await review.savedAccess(req, prefs, [
    { messages: [{ role: 'assistant', payload }] },
  ]);
  expect(show(payload)).toBe(false);
  expect(aggregate).not.toHaveBeenCalled();
});
