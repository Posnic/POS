'use strict';
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
jest.mock('../../../src/sync/outbox', () => ({ enqueue: jest.fn() }));
jest.mock('../../../src/sync/nudge', () => ({ nudgeSyncAgent: jest.fn() }));
jest.mock('../../../src/helpers/bill-notify', () => ({ notifyBillRequested: jest.fn() }));
jest.mock('../../../src/repositories/print-job.repository', () => ({
  queuePrintJob: jest.fn(async () => ({ status: true })),
}));
const service = require('../../../src/services/captain-payments');
const guard = require('../../../src/services/captain-payment-guard');
let mem, db, branch, license, user, sale, Register, salesRepository;
const Base = require('../../../src/models/base.model');
beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri('captain-payments'));
  db = mongoose.connection.db;
  // Native repositories start connecting at import. Bind them to this suite's
  // temporary database before loading either module, including isolated runs.
  Base.database = db;
  Register = require('../../../src/repositories/register.repository');
  salesRepository = require('../../../src/repositories/sale.repository');
}, 60000);
afterAll(async () => {
  Base.database = null;
  await mongoose.disconnect();
  await mem?.stop();
});
beforeEach(async () => {
  await db.dropDatabase();
  branch = new ObjectId();
  license = new ObjectId();
  user = new ObjectId();
  await db.collection('branches').insertOne({
    _id: branch,
    license,
    country: 'India',
    currency: '₹',
    captain_payments: { enabled: true, methods: ['Cash', 'Card', 'Upi'], printReceipt: false },
  });
  sale = {
    _id: new ObjectId(),
    branch_id: branch,
    license,
    table_number: 'T1',
    sale_process: 'KOT',
    date: new Date('2026-10-06T18:20:00Z'),
    created_date: new Date('2026-10-06T18:20:00Z'),
    payment_status: 'Unpaid',
    sales_sub_total: 100,
    sales_total: 105,
    tax: 5,
    items: [{ item_name: 'Soup', item_quantity: 2, item_base_price: 50, item_tax: 5 }],
  };
  await db.collection('sales').insertOne(sale);
});
test.each([
  'same',
  'newer',
  'preview',
  'other outlet',
  'other company',
  'other user',
  'other device',
])('parked checkout recovery respects edit ownership and scope (%s)', async (mode) => {
  const repo = new Register({ getCollection: (name) => db.collection(name) });
  const sales = db.collection('sales'),
    tills = db.collection('cashregister');
  const key = { _id: sale._id };
  await sales.updateOne(key, { $set: { sale_process: 'Hold' } });
  const original = await guard.beginEdit(db, sale);
  const session = {
    _id: new ObjectId(),
    license,
    branch_id: branch,
    register_status: 'Opened',
    current_user_id: user,
    lock_device_id: 'till-a',
    register_sales: [],
  };
  await tills.insertOne(session);
  const context = {
    saleId: sale._id,
    registerId: session._id,
    branchId: branch,
    licenseId: license,
    userId: user,
    deviceId: 'till-a',
  };
  const checkout = await repo.beginParkedCheckout({
    ...context,
    editToken: original.token,
    entry: {},
  });
  await tills.updateOne(
    { _id: session._id },
    {
      $set: { 'parked_checkout_locks.0.started': new Date(Date.now() - 121000) },
    }
  );
  if (mode === 'newer') {
    await original();
    await guard.beginEdit(db, sale);
  }
  const before = await sales.findOne(key),
    tillBefore = await tills.findOne({ _id: session._id });
  expect(before.captain_edit_token).toBeTruthy();
  if (mode === 'other outlet') context.branchId = new ObjectId();
  if (mode === 'other company') context.licenseId = new ObjectId();
  if (mode === 'other user') context.userId = new ObjectId();
  if (mode === 'other device') context.deviceId = 'till-b';
  await repo.checkParkedAttempt({ ...context, readOnly: mode === 'preview' });
  const after = await sales.findOne(key),
    tillAfter = await tills.findOne({ _id: session._id });
  if (mode === 'same' || mode === 'newer') {
    expect(tillAfter.parked_checkout_locks).toEqual([]);
    expect(after.parked_checkout_attempt).toBeTruthy();
    expect(after.parked_checkout_attempt).not.toBe(checkout.attempt);
    expect(after.captain_edit_token).toBe(mode === 'same' ? undefined : before.captain_edit_token);
    expect(after.captain_edit_until).toEqual(
      mode === 'same' ? undefined : before.captain_edit_until
    );
    expect(after.payment_status).toBe('Unpaid');
    expect(tillAfter.register_sales).toEqual([]);
  } else {
    expect(after).toEqual(before);
    expect(tillAfter).toEqual(tillBefore);
  }
});

const req = (body = {}) => ({
  db,
  tenantContext: { branchId: branch, licenseId: license },
  user: { _id: user, name: 'Staff', role: 'manager' },
  body: { branchId: String(branch), table_number: 'T1', ...body },
});
const pay = (plan, overrides = {}) =>
  req({
    planId: plan.id,
    version: plan.version,
    guest: null,
    amountMinor: plan.dueMinor,
    receivedMinor: plan.dueMinor,
    method: 'Cash',
    request_id: require('crypto').randomUUID(),
    ...overrides,
  });

test.each([false, true])(
  'desktop paid sale deletion retains evidence and restores tracked stock once (%s)',
  async (tracked) => {
    const itemId = new ObjectId();
    if (tracked) {
      await db
        .collection('items')
        .insertOne({ _id: itemId, license, track_inventory: true, available_quantity: 8 });
      sale.items[0].item_id = itemId;
      await db.collection('sales').updateOne({ _id: sale._id }, { $set: { items: sale.items } });
    }
    const plan = await service.prepare({ ...req(), captainPaymentDesktop: true });
    const payment = { ...pay(plan), captainPaymentDesktop: true };
    await service.record(payment);
    await db.collection('cashregister').insertOne({
      branch_id: branch,
      license,
      register_sales: [{ sales_id: sale._id, multi_payment: { Cash: 105 } }],
    });
    Base.currentBranch = branch;
    Base.license = license;
    Base.loggedUser = user;
    await db
      .collection('branches')
      .updateOne({ _id: branch }, { $set: { module_recyclebin_enable: true } });
    const getDb = jest.spyOn(Base, 'getDb').mockResolvedValue(db);
    const getCollection = jest
      .spyOn(Base.prototype, 'getCollection')
      .mockImplementation(async (name) => db.collection(name));
    const changeLog = jest.spyOn(Base.prototype, 'changeLog').mockResolvedValue({ status: true });
    try {
      await db
        .collection('branches')
        .updateOne({ _id: branch }, { $set: { module_recyclebin_enable: false } });
      const blocked = await salesRepository.deleteSales([String(sale._id)], {
        requireRecycleBackup: true,
      });
      expect(blocked).toMatchObject({ status: false, statusCode: 409 });
      expect((await db.collection('captain_payment_plans').findOne({ _id: plan.id })).state).toBe(
        'paid'
      );
      expect(
        (await db.collection('sales').findOne({ _id: sale._id })).captain_edit_token
      ).toBeUndefined();
      await db
        .collection('branches')
        .updateOne({ _id: branch }, { $set: { module_recyclebin_enable: true } });
      const result = await salesRepository.deleteSales([String(sale._id)], {
        requireRecycleBackup: true,
      });
      expect(result.status).toBe(true);
      expect(await db.collection('sales').findOne({ _id: sale._id })).toBeNull();
      const backup = await db.collection('recycle_bin').findOne({ _id: sale._id });
      expect(backup).toMatchObject({ document_name: 'sales', payment_status: 'Paid' });
      expect(backup.captain_edit_until).toBeUndefined();
      const journal = await db.collection('captain_payment_plans').findOne({ _id: plan.id });
      expect(journal.state).toBe('deleted');
      expect(journal.payments).toHaveLength(1);
      expect(
        (await db.collection('cashregister').findOne({ branch_id: branch })).register_sales
      ).toEqual([]);
      expect(
        (await salesRepository.deleteSales([String(sale._id)], { requireRecycleBackup: true }))
          .status
      ).toBe(true);
      if (tracked)
        expect((await db.collection('items').findOne({ _id: itemId })).available_quantity).toBe(10);
      await expect(service.record(payment)).rejects.toMatchObject({ status: 409 });
      expect(await db.collection('sales').findOne({ _id: sale._id })).toBeNull();
    } finally {
      getDb.mockRestore();
      getCollection.mockRestore();
      changeLog.mockRestore();
    }
  }
);

test('restaurant deletion excludes concurrent payment replay and preserves failure locks', async () => {
  const plan = await service.prepare({ ...req(), captainPaymentDesktop: true });
  const payment = { ...pay(plan), captainPaymentDesktop: true };
  await service.record(payment);
  const saved = await db.collection('sales').findOne({ _id: sale._id });
  const stalePlan = await db.collection('captain_payment_plans').findOne({ _id: plan.id });
  const deletion = require('../../../src/services/restaurant-sale-delete');
  const first = await deletion.begin(db, saved);
  await expect(
    service.reconcile(db, await service.scope({ ...req(), captainPaymentDesktop: true }), stalePlan)
  ).rejects.toMatchObject({ status: 409 });
  await expect(deletion.begin(db, saved)).rejects.toMatchObject({ statusCode: 409 });
  await expect(service.record(payment)).rejects.toMatchObject({ status: 409 });
  await first.finish({ started: false, completed: false });
  expect((await service.record(payment)).dueMinor).toBe(0);
  const second = await deletion.begin(db, await db.collection('sales').findOne({ _id: sale._id }));
  await second.finish({ started: true, completed: false });
  await expect(deletion.begin(db, saved)).rejects.toMatchObject({
    statusCode: 409,
    message: expect.stringContaining('previous deletion needs review'),
  });
  expect(
    (await db.collection('captain_payment_plans').findOne({ _id: plan.id })).payments
  ).toHaveLength(1);
});

test('restaurant deletion refuses shared, foreign and missing payment journals', async () => {
  const plan = await service.prepare({ ...req(), captainPaymentDesktop: true });
  await service.record({ ...pay(plan), captainPaymentDesktop: true });
  const saved = await db.collection('sales').findOne({ _id: sale._id });
  const deletion = require('../../../src/services/restaurant-sale-delete');
  await expect(deletion.begin(db, { ...saved, license: new ObjectId() })).rejects.toMatchObject({
    statusCode: 409,
  });
  await db
    .collection('captain_payment_plans')
    .updateOne({ _id: plan.id }, { $push: { sales: { _id: new ObjectId() } } });
  await expect(deletion.begin(db, saved)).rejects.toMatchObject({ statusCode: 409 });
  await db.collection('captain_payment_plans').deleteOne({ _id: plan.id });
  await expect(deletion.begin(db, saved)).rejects.toMatchObject({ statusCode: 409 });
  expect(
    (await db.collection('sales').findOne({ _id: sale._id })).captain_edit_token
  ).toBeUndefined();
});

test('unset collection defaults to all methods and reserves edits against payment preparation', async () => {
  await db.collection('branches').updateOne({ _id: branch }, { $unset: { captain_payments: '' } });
  expect((await service.scope(req())).options).toMatchObject({
    enabled: true,
    methods: ['Cash', 'Card', 'Upi'],
  });
  const finishEdit = await guard.beginEdit(db, sale);
  expect(typeof finishEdit).toBe('function');
  await expect(service.prepare(req())).rejects.toMatchObject({ status: 409 });
  await finishEdit();
  expect((await service.prepare(req())).dueMinor).toBe(10500);
});

test('saved payment preferences override defaults', () => {
  expect(
    service.settings({ captain_payments: { enabled: false, methods: ['Cash'] } })
  ).toMatchObject({ enabled: false, methods: ['Cash'] });
  expect(
    service.settings({ captain_payments: { enabled: true, methods: ['Card'] } })
  ).toMatchObject({ enabled: true, methods: ['Card'] });
});

test('desktop can prepare and settle a table when phone collection is disabled', async () => {
  await db.collection('branches').updateOne(
    { _id: branch },
    {
      $set: { module_captain_enable: false, 'captain_payments.enabled': false },
    }
  );
  await expect(service.prepare(req())).rejects.toMatchObject({ status: 403 });
  const plan = await service.prepare({ ...req(), captainPaymentDesktop: true });
  expect(plan.enabled).toBe(true);
  expect(plan.methods).toEqual(['Cash', 'Card', 'Upi']);
  const paid = await service.record({ ...pay(plan), captainPaymentDesktop: true });
  expect(paid.dueMinor).toBe(0);
  expect((await db.collection('sales').findOne({ _id: sale._id })).payment_status).toBe('Paid');
  expect((await db.collection('sales').findOne({ _id: sale._id })).payment_description).toBe(
    'Payment recorded'
  );
  await expect(
    guard.beginEdit(db, await db.collection('sales').findOne({ _id: sale._id }))
  ).rejects.toMatchObject({
    status: 409,
    message: expect.stringContaining('restaurant bill is already paid'),
  });
});

test.each([false, 0, '0', 'false'])('disabled Captain module %s blocks the default', (disabled) => {
  expect(service.settings({ module_captain_enable: disabled }).enabled).toBe(false);
});

test('individual takeaway payment targets only the selected sale and keeps preparation open', async () => {
  const other = {
    ...sale,
    _id: new ObjectId(),
    table_number: '',
    dine_type: 'Take away',
    sales_id: 'TA-2',
  };
  await db.collection('sales').insertOne(other);
  await db
    .collection('sales')
    .updateOne(
      { _id: sale._id },
      { $set: { table_number: '', dine_type: 'Take away', sales_id: 'TA-1' } }
    );
  const input = req({ saleId: String(sale._id) });
  const bill = await require('../../../src/services/captain-bill').read({
    ...req(),
    query: { saleId: String(sale._id) },
  });
  expect(bill.orderIds).toEqual([String(sale._id)]);
  expect(bill.dueMinor).toBe(10500);
  const plan = await service.prepare(input);
  expect(plan.table).toBe('Take Away TA-1');
  expect(plan.dueMinor).toBe(10500);
  expect(plan.guests[0].name).toBe('Take Away TA-1');
  expect((await service.prepare(input)).id).toBe(plan.id);
  const first = await service.record(pay(plan));
  const stored = await db.collection('sales').findOne({ _id: sale._id });
  expect(stored.payment_status).toBe('Paid');
  expect(stored.date).toEqual(new Date(first.payments[0].at));
  expect(stored.settled_at).toEqual(stored.date);
  expect(stored.order_date).toEqual(sale.date);
  expect(stored.created_date).toEqual(sale.created_date);
  expect(stored.floor_closed_at).toBeUndefined();
  expect((await db.collection('sales').findOne({ _id: other._id })).payment_status).toBe('Unpaid');
});

test('takeaway target rejects dine-in and foreign-branch sale IDs', async () => {
  await expect(service.prepare(req({ saleId: String(sale._id) }))).rejects.toMatchObject({
    status: 409,
  });
  await db
    .collection('sales')
    .updateOne({ _id: sale._id }, { $set: { dine_type: 'Take away', branch_id: new ObjectId() } });
  await expect(service.prepare(req({ saleId: String(sale._id) }))).rejects.toMatchObject({
    status: 409,
  });
});
test('mixed cash and card commits once and projects exact tender amounts', async () => {
  const plan = await service.prepare(req());
  const payment = pay(plan, {
    method: 'Mixed',
    receivedMinor: 11000,
    tenders: [
      { method: 'Cash', amountMinor: 10000, receivedMinor: 10500 },
      {
        method: 'Card',
        amountMinor: 500,
        receivedMinor: 500,
        verified: true,
        reference: 'terminal-1',
        printReference: true,
      },
    ],
  });
  const first = await service.record(payment);
  const retry = await service.record(payment);
  expect(first.dueMinor).toBe(0);
  expect(retry.payments).toHaveLength(1);
  expect(retry.payments[0].changeMinor).toBe(500);
  const stored = await db.collection('sales').findOne({ _id: sale._id });
  expect(stored.multi_payment).toEqual({ Cash: 100, Card: 5 });
  expect(stored.captain_payments[0].tenders[1]).toMatchObject({
    reference: 'terminal-1',
    printReference: true,
  });
  expect(stored.date).toEqual(new Date(first.payments[0].at));
  expect(stored.settled_at).toEqual(stored.date);
  expect(stored.payment_status).toBe('Paid');
  expect(stored.items).toEqual(sale.items);
  payment.body.tenders[1].reference = 'changed';
  await expect(service.record(payment)).rejects.toMatchObject({ status: 409 });
});

test('invalid mixed totals or unverified card leave the payment journal untouched', async () => {
  const plan = await service.prepare(req());
  for (const tenders of [
    [
      { method: 'Cash', amountMinor: 10000, receivedMinor: 10000 },
      { method: 'Card', amountMinor: 400, receivedMinor: 400, verified: true },
    ],
    [
      { method: 'Cash', amountMinor: 10000, receivedMinor: 10000 },
      { method: 'Card', amountMinor: 500, receivedMinor: 500 },
    ],
  ])
    await expect(service.record(pay(plan, { method: 'Mixed', tenders }))).rejects.toThrow();
  const stored = await db.collection('captain_payment_plans').findOne({ _id: plan.id });
  expect(stored.payments).toEqual([]);
});

test.each([false, true])(
  'mixed payment across sales preserves totals and follows auto-print=%s',
  async (enabled) => {
    const second = { ...sale, _id: new ObjectId() };
    await db.collection('sales').insertOne(second);
    const design = { thermal: { blocks: [] } };
    await db
      .collection('branches')
      .updateOne({ _id: branch }, { $set: { printall: enabled, receipt_designs: design } });
    const queue = require('../../../src/repositories/print-job.repository').queuePrintJob;
    queue.mockClear();
    const plan = await service.prepare(req());
    expect(plan.dueMinor).toBe(21000);
    const input = pay(plan, {
      method: 'Mixed',
      tenders: [
        { method: 'Cash', amountMinor: 10000, receivedMinor: 10000 },
        {
          method: 'Card',
          amountMinor: 11000,
          receivedMinor: 11000,
          verified: true,
          reference: 'terminal-2',
        },
      ],
    });
    await service.record(input);
    await service.record(input);
    const sales = await db.collection('sales').find({}).toArray();
    const totals = { Cash: 0, Card: 0 };
    for (const saved of sales) {
      expect(saved.payment_status).toBe('Paid');
      expect(saved.paid_amount).toBe(105);
      expect(saved.items).toEqual(sale.items);
      expect(Object.values(saved.multi_payment).reduce((a, b) => a + b, 0)).toBe(105);
      for (const [method, amount] of Object.entries(saved.multi_payment)) totals[method] += amount;
      expect(saved.captain_payments).toHaveLength(1);
      expect(saved.captain_payments[0].tenders.reduce((sum, t) => sum + t.amount, 0)).toBe(105);
    }
    expect(totals).toEqual({ Cash: 100, Card: 110 });
    expect(queue).toHaveBeenCalledTimes(enabled ? 2 : 0);
    if (enabled) {
      expect(queue.mock.calls[1][0].ticketKey).toBe(queue.mock.calls[0][0].ticketKey);
      expect(queue.mock.calls[0][0].payload.receiptDocument).toMatchObject({
        receipt_designs: design,
        multi_payment: { Cash: 100, Card: 110 },
        items_total: 210,
      });
    }
  }
);

test('records once across duplicate and concurrent retries without changing items', async () => {
  const plan = await service.prepare(req());
  expect(plan.dueMinor).toBe(10500);
  const input = pay(plan, { receivedMinor: 11000 });
  const results = await Promise.all([
    service.record(input),
    service.record(input),
    service.record(input),
  ]);
  expect(results.every((r) => r.dueMinor === 0 && r.payments.length === 1)).toBe(true);
  const saved = await db.collection('sales').findOne({ _id: sale._id });
  expect(saved.paid_amount).toBe(105);
  expect(saved.payment_status).toBe('Paid');
  expect(saved.items).toEqual(sale.items);
  expect(results[0].payments[0].changeMinor).toBe(500);
  await db
    .collection('branches')
    .updateOne({ _id: branch }, { $set: { 'captain_payments.enabled': false } });
  expect((await service.record(input)).confirmed).toBe(input.body.request_id);
});

test('a mixed settlement retry creates one real receipt job with the configured template', async () => {
  const queue = require('../../../src/repositories/print-job.repository').queuePrintJob;
  const actualQueue = jest.requireActual(
    '../../../src/repositories/print-job.repository'
  ).queuePrintJob;
  const design = { thermal: { blocks: [{ type: 'text', text: 'Test shop receipt' }] } };
  await db
    .collection('branches')
    .updateOne({ _id: branch }, { $set: { printall: true, receipt_designs: design } });
  queue.mockImplementation(actualQueue);
  try {
    const plan = await service.prepare(req());
    const input = pay(plan, {
      method: 'Mixed',
      tenders: [
        { method: 'Cash', amountMinor: 10000, receivedMinor: 10000 },
        { method: 'Card', amountMinor: 500, receivedMinor: 500, verified: true },
      ],
    });
    await service.record(input);
    await service.record(input);
    const jobs = await db.collection('printjobs').find({ branch_id: branch }).toArray();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].ticket_key).toBe('captain-payment:' + input.body.request_id + ':1');
    expect(jobs[0].payload.receiptDocument).toMatchObject({
      receipt_designs: design,
      multi_payment: { Cash: 100, Card: 5 },
      items_total: 105,
    });
  } finally {
    queue.mockImplementation(async () => ({ status: true }));
  }
});
test('split guest payments retain the exact remainder and reject competing stale payments', async () => {
  const snapshot = require('../../../src/services/guest-bill.service').snapshotFrom(
    [sale],
    await db.collection('branches').findOne({ _id: branch }),
    'T1'
  );
  const plan = await service.prepare(
    req({ revision: snapshot.revision, plan: { mode: 'equal', guests: ['A', 'B', 'C'] } })
  );
  expect(plan.guests.map((g) => g.totalMinor)).toEqual([3500, 3500, 3500]);
  const first = await service.record(
    pay(plan, { guest: 0, amountMinor: 3500, receivedMinor: 3500 })
  );
  expect(first.dueMinor).toBe(7000);
  const partial = await db.collection('sales').findOne({ _id: sale._id });
  expect(partial.date).toEqual(sale.date);
  expect(partial.settled_at).toBeUndefined();
  await expect(
    service.record(pay(plan, { guest: 1, amountMinor: 3500, receivedMinor: 3500 }))
  ).rejects.toMatchObject({ status: 409 });
  await expect(
    guard.mutable(db, await db.collection('sales').findOne({ _id: sale._id }))
  ).rejects.toMatchObject({ status: 409 });
  const rest = await service.record(pay(first, { method: 'Card' }));
  expect(rest.dueMinor).toBe(0);
  const saved = await db.collection('sales').findOne({ _id: sale._id });
  expect(saved.multi_payment).toEqual({ Cash: 35, Card: 70 });
  expect(saved.date).toEqual(new Date(rest.payments[rest.payments.length - 1].at));
  expect(saved.created_date).toEqual(sale.created_date);
});
test('cancel releases an untouched bill and interrupted preparation recovers', async () => {
  const plan = await service.prepare(req());
  await service.release(req({ planId: plan.id }));
  expect(
    (await db.collection('sales').findOne({ _id: sale._id })).captain_payment_plan
  ).toBeUndefined();
  const next = await service.prepare(req());
  await db
    .collection('captain_payment_plans')
    .updateOne(
      { _id: next.id },
      { $set: { state: 'preparing', createdAt: new Date(Date.now() - 120000) } }
    );
  expect((await service.prepare(req())).dueMinor).toBe(10500);
});
test('permissions, branch scope, disabled methods and tampered totals fail closed', async () => {
  const denied = req();
  denied.user.role = 'staff';
  await expect(service.prepare(denied)).rejects.toMatchObject({ status: 403 });
  await expect(service.prepare(req({ branchId: String(new ObjectId()) }))).rejects.toMatchObject({
    status: 403,
  });
  const plan = await service.prepare(req());
  await expect(service.record(pay(plan, { amountMinor: 1 }))).rejects.toMatchObject({
    status: 409,
  });
  await expect(service.record(pay(plan, { method: 'Crypto' }))).rejects.toMatchObject({
    status: 403,
  });
  await db
    .collection('branches')
    .updateOne({ _id: branch }, { $set: { 'captain_payments.enabled': false } });
  await expect(service.record(pay(plan))).rejects.toMatchObject({ status: 403 });
});
test('a journal committed before a lost response repairs the sale on retry', async () => {
  const plan = await service.prepare(req()),
    input = pay(plan);
  const original = db.collection.bind(db);
  let failed = false;
  const collection = original('sales');
  const update = collection.updateOne.bind(collection);
  collection.updateOne = async (filter, change, ...args) => {
    if (change.$set?.captain_payment_version && !failed) {
      failed = true;
      throw new Error('Disconnected');
    }
    return update(filter, change, ...args);
  };
  db.collection = (name, ...args) => (name === 'sales' ? collection : original(name, ...args));
  await expect(service.record(input)).rejects.toThrow('Disconnected');
  db.collection = original;
  expect((await service.record(input)).payments).toHaveLength(1);
  expect((await original('sales').findOne({ _id: sale._id })).paid_amount).toBe(105);
});
test('a receipt queue failure retains one payment and retries the same receipt ticket', async () => {
  await db.collection('branches').updateOne({ _id: branch }, { $set: { printall: true } });
  const queue = require('../../../src/repositories/print-job.repository').queuePrintJob;
  queue.mockClear();
  queue.mockResolvedValueOnce({ status: false });
  const plan = await service.prepare(req()),
    input = pay(plan);
  await expect(service.record(input)).rejects.toThrow('receipt is pending');
  expect((await service.record(input)).payments).toHaveLength(1);
  expect(queue.mock.calls[0][0].ticketKey).toBe(queue.mock.calls[1][0].ticketKey);
  expect(queue.mock.calls[1][0].payload.title).not.toBe('PAYMENT RECEIPT');
  expect(queue.mock.calls[1][0].payload.receiptDocument).toMatchObject({
    receipt_settled: true,
    items_total: 105,
    payment_mode: 'Cash',
  });
});
test('a live edit prevents collecting against the old totals', async () => {
  const finish = await guard.beginEdit(db, sale);
  await expect(service.prepare(req())).rejects.toMatchObject({ status: 409 });
  await finish();
  expect((await service.prepare(req())).dueMinor).toBe(10500);
});
test('releasing and recreating a bill invalidates stale confirmations', async () => {
  const original = await service.prepare(req());
  await service.release(req({ planId: original.id }));
  const next = await service.prepare(req());
  expect(next.id).not.toBe(original.id);
  await expect(service.record(pay(original))).rejects.toMatchObject({ status: 409 });
});
test('desktop can finish a partial Captain bill after collection is disabled', async () => {
  const snapshot = require('../../../src/services/guest-bill.service').snapshotFrom(
    [sale],
    await db.collection('branches').findOne({ _id: branch }),
    'T1'
  );
  const plan = await service.prepare(
    req({ revision: snapshot.revision, plan: { mode: 'equal', guests: ['A', 'B'] } })
  );
  const first = await service.record(
    pay(plan, { guest: 0, amountMinor: 5250, receivedMinor: 5250 })
  );
  await db
    .collection('branches')
    .updateOne({ _id: branch }, { $set: { 'captain_payments.enabled': false } });
  const desk = req();
  desk.captainPaymentDesktop = true;
  expect((await service.prepare(desk)).dueMinor).toBe(5250);
  const input = pay(first);
  input.captainPaymentDesktop = true;
  expect((await service.record(input)).dueMinor).toBe(0);
});
test('linked drawer totals follow guest tenders without duplicate register entries', async () => {
  await db.collection('cashregister').insertOne({
    branch_id: branch,
    license,
    register_sales: [{ sales_id: sale._id, register_amount: 105 }],
  });
  const plan = await service.prepare(req());
  const input = pay(plan);
  await service.record(input);
  await service.record(input);
  const register = await db.collection('cashregister').findOne({ branch_id: branch });
  expect(register.register_sales).toHaveLength(1);
  expect(register.register_sales[0].multi_payment).toEqual({ Cash: 105 });
});
test('version and request ID operators cannot bypass duplicate-payment protection', async () => {
  const plan = await service.prepare(req());
  for (const version of [1, { $gte: 0 }, '0', -1])
    await expect(service.record(pay(plan, { version }))).rejects.toMatchObject({ status: 409 });
  await expect(
    service.record(pay(plan, { request_id: [require('crypto').randomUUID()] }))
  ).rejects.toMatchObject({ status: 422 });
  expect(
    (await db.collection('captain_payment_plans').findOne({ _id: plan.id })).payments
  ).toHaveLength(0);
});

test.each([
  ['JPY', 0, 105],
  ['KWD', 3, 105000],
])(
  'payment journal uses %s precision and survives changed shop settings',
  async (currencyCode, currencyDigits, totalMinor) => {
    await db
      .collection('branches')
      .updateOne(
        { _id: branch },
        { $set: { currency_code: currencyCode, currency: currencyCode } }
      );
    const plan = await service.prepare(req());
    expect(plan).toMatchObject({ currencyCode, currencyDigits, dueMinor: totalMinor });
    await db
      .collection('branches')
      .updateOne({ _id: branch }, { $set: { currency_code: 'USD', currency: 'USD' } });
    const paid = await service.record(pay(plan));
    expect(paid.dueMinor).toBe(0);
    const saved = await db.collection('sales').findOne({ _id: sale._id });
    expect(saved.paid_amount).toBe(105);
  }
);

test('UPI QR requires manual verification, captures payee and retries after settings change', async () => {
  const upiPayee = { id: 'captain-test@invalid', name: 'Test Branch' };
  await db.collection('branches').updateOne(
    { _id: branch },
    {
      $set: {
        branch_upi_id: upiPayee.id,
        branch_upi_name: upiPayee.name,
      },
    }
  );
  const plan = await service.prepare(req());
  expect(plan.upiPayee).toEqual(upiPayee);
  const input = pay(plan, {
    method: 'Upi',
    upi: { ...upiPayee, verified: false },
    reference: 'test-utr',
  });
  await expect(service.record(input)).rejects.toThrow('Verify the received');
  input.body.upi.verified = true;
  const result = await service.record(input);
  expect(result.dueMinor).toBe(0);
  expect(result.payments[0].upi).toEqual({ ...upiPayee, verified: true });
  expect(result.payments[0].staff).toBe('Staff');
  expect(result.payments[0].reference).toBe('test-utr');
  await db
    .collection('branches')
    .updateOne({ _id: branch }, { $set: { branch_upi_id: 'changed@invalid' } });
  const retry = await service.record(input);
  expect(retry.payments).toHaveLength(1);
  input.body.upi.id = 'changed@invalid';
  await expect(service.record(input)).rejects.toThrow('already used');
});

test('UPI QR rejects stale receiving account and non-INR bills', async () => {
  await db.collection('branches').updateOne(
    { _id: branch },
    {
      $set: {
        branch_upi_id: 'captain-test@invalid',
        branch_upi_name: 'Test Branch',
      },
    }
  );
  const plan = await service.prepare(req());
  await expect(
    service.record(
      pay(plan, {
        method: 'Upi',
        upi: {
          id: 'other@invalid',
          name: 'Other Branch',
          verified: true,
        },
      })
    )
  ).rejects.toThrow('UPI details changed');
  await db
    .collection('captain_payment_plans')
    .updateOne({ _id: plan.id }, { $set: { 'snapshot.currencyCode': 'USD' } });
  await expect(
    service.record(pay(plan, { method: 'Upi', upi: { ...plan.upiPayee, verified: true } }))
  ).rejects.toThrow('Verify the received');
});

test('a restructure reservation cannot become a payment or be released as an empty bill', async () => {
  const locks = require('../../../src/services/captain-restructure-lock');
  const operation = await locks.reserve(
    db,
    { branchId: branch, license },
    {
      requestId: 'transfer-request-0001',
      actor: String(user),
      intent: { kind: 'transfer' },
      sales: [sale],
    }
  );
  await expect(service.prepare(req())).rejects.toMatchObject({ status: 409 });
  await expect(
    service.record(
      req({
        planId: operation._id,
        version: 0,
        request_id: 'payment-request-0001',
        guest: null,
        amountMinor: 10500,
        receivedMinor: 10500,
        method: 'Cash',
      })
    )
  ).rejects.toMatchObject({ status: 409, message: 'This order is being updated. Please retry.' });
  await expect(
    guard.mutable(db, await db.collection('sales').findOne({ _id: sale._id }))
  ).rejects.toMatchObject({ status: 409, message: 'This order is being updated. Please retry.' });
  const retained = await db.collection('captain_payment_plans').findOne({ _id: operation._id });
  expect(retained.payments).toEqual([]);
  expect(retained.stage).toBe('reserved');
  await locks.cancel(db, { branchId: branch, license }, 'transfer-request-0001', String(user));
  expect((await service.prepare(req())).dueMinor).toBe(10500);
});

test('closed transfer sources do not block collecting the next table bill', async () => {
  const closed = {
    ...sale,
    _id: new ObjectId(),
    items: [],
    sales_total: 0,
    sales_sub_total: 0,
    tax: 0,
    floor_closed_at: new Date(),
  };
  await db.collection('sales').insertOne(closed);
  const plan = await service.prepare(req());
  expect(plan.dueMinor).toBe(10500);
  await service.record(pay(plan));
  expect(await db.collection('sales').findOne({ _id: closed._id })).toEqual(closed);
  expect((await db.collection('sales').findOne({ _id: sale._id })).payment_status).toBe('Paid');
});

test('a table containing only a closed check cannot start collection', async () => {
  await db
    .collection('sales')
    .updateOne({ _id: sale._id }, { $set: { floor_closed_at: new Date() } });
  await expect(service.prepare(req())).rejects.toMatchObject({ status: 409 });
  expect(await db.collection('captain_payment_plans').countDocuments({})).toBe(0);
});

test('closure after payment snapshot cannot acquire a collection fence', async () => {
  const original = db.collection.bind(db);
  const plans = original('captain_payment_plans');
  const insert = plans.insertOne.bind(plans);
  plans.insertOne = async (...args) => {
    await original('sales').updateOne({ _id: sale._id }, { $set: { floor_closed_at: new Date() } });
    return insert(...args);
  };
  const input = req();
  input.db = { collection: (name) => (name === 'captain_payment_plans' ? plans : original(name)) };
  await expect(service.prepare(input)).rejects.toMatchObject({ status: 409 });
  expect((await original('sales').findOne({ _id: sale._id })).captain_payment_plan).toBeUndefined();
});

test.each([false, true])(
  'settlement follows POS auto-print=%s rather than the old Captain switch',
  async (enabled) => {
    const queue = require('../../../src/repositories/print-job.repository').queuePrintJob;
    queue.mockClear();
    const design = { thermal: { blocks: [] } };
    await db.collection('branches').updateOne(
      { _id: branch },
      {
        $set: {
          printall: enabled,
          'captain_payments.printReceipt': !enabled,
          receipt_designs: design,
        },
      }
    );
    const plan = await service.prepare(req());
    await service.record(pay(plan));
    expect(queue).toHaveBeenCalledTimes(enabled ? 1 : 0);
    if (enabled)
      expect(queue.mock.calls[0][0].payload.receiptDocument.receipt_designs).toEqual(design);
  }
);

test('auto-print choice is read at settlement, not when the payment screen opened', async () => {
  const queue = require('../../../src/repositories/print-job.repository').queuePrintJob;
  queue.mockClear();
  const plan = await service.prepare(req());
  await db.collection('branches').updateOne({ _id: branch }, { $set: { printall: true } });
  await service.record(pay(plan));
  expect(queue).toHaveBeenCalledTimes(1);
});

test('split settlement renders only the paid share through the branch template', async () => {
  const queue = require('../../../src/repositories/print-job.repository').queuePrintJob;
  queue.mockClear();
  await db.collection('branches').updateOne({ _id: branch }, { $set: { printall: true } });
  const snapshot = require('../../../src/services/guest-bill.service').snapshotFrom(
    [sale],
    await db.collection('branches').findOne({ _id: branch }),
    'T1'
  );
  const plan = await service.prepare(
    req({ revision: snapshot.revision, plan: { mode: 'equal', guests: ['A', 'B', 'C'] } })
  );
  const paid = await service.record(
    pay(plan, { guest: 0, amountMinor: 3500, receivedMinor: 4000 })
  );
  const payload = queue.mock.calls[0][0].payload;
  const receipt = require('../../../src/helpers/bill-payload').buildBillPayload(
    { ...sale, date: paid.payments[0].at },
    await db.collection('branches').findOne({ _id: branch })
  );
  expect(payload.date).toEqual(receipt.date);
  expect(payload.total).toBe(35);
  expect(payload.items[0].qty).toBeCloseTo(2 / 3);
  expect(Number.isFinite(payload.items[0].rate)).toBe(true);
  expect(payload.receiptDocument.items_total).toBe(35);
  expect(payload.receiptDocument.receipt_line_rows).toEqual(payload.items);
  expect(payload.receiptDocument.receipt_tax_rows).toEqual(payload.taxes);
  expect(payload.receiptDocument).toMatchObject({ received_amount: 40, change_amount: 5 });
});

test.each([undefined, 0])(
  'legacy unpaid desktop tender does not block collection (paid_amount %s)',
  async (paid) => {
    await db.collection('sales').updateOne(
      { _id: sale._id },
      {
        $set: {
          partial_check: false,
          partial_balance: 105,
          payment_pending: 105,
          payment_mode: 'Cash',
          multi_payment: { Cash: 105 },
          ...(paid === undefined ? {} : { paid_amount: paid }),
        },
      }
    );
    const bill = await require('../../../src/services/captain-bill').read({
      ...req(),
      query: { table: 'T1' },
    });
    expect(bill.paidMinor).toBe(0);
    expect(bill.dueMinor).toBe(10500);
    const plan = await service.prepare(req());
    expect(plan.dueMinor).toBe(10500);
    const result = await service.record(pay(plan, { method: 'Card' }));
    expect(result.dueMinor).toBe(0);
    const saved = await db.collection('sales').findOne({ _id: sale._id });
    expect(saved.multi_payment).toEqual({ Card: 105 });
    expect(saved.items).toEqual(sale.items);
  }
);

test.each([
  { paid_amount: 10, partial_check: false, partial_balance: 105, payment_pending: 105 },
  { partial_check: true, partial_balance: 10, payment_pending: 95 },
  { partial_check: false, partial_balance: 10, payment_pending: 95 },
])('existing payment evidence still blocks a new full collection: %j', async (fields) => {
  await db.collection('sales').updateOne({ _id: sale._id }, { $set: fields });
  await expect(service.prepare(req())).rejects.toMatchObject({ status: 409 });
  expect(await db.collection('captain_payment_plans').countDocuments()).toBe(0);
});

test('desktop and captain both honor the master disabled methods', async () => {
  await db
    .collection('branches')
    .updateOne({ _id: branch }, { $set: { payment_methods_initialized: true } });
  await db.collection('payment_method').insertMany([
    { branch_id: branch, license, payment_field: 'Cash', enabled: false },
    { branch_id: branch, license, payment_field: 'Card', enabled: true },
    { branch_id: branch, license, payment_field: 'Upi', enabled: false },
  ]);
  expect((await service.scope(req())).options.methods).toEqual(['Card']);
  expect((await service.scope({ ...req(), captainPaymentDesktop: true })).options.methods).toEqual([
    'Card',
  ]);
  const plan = await service.prepare(req());
  await expect(service.record(pay(plan))).rejects.toThrow();
});

test('editing a paid Captain bill explains returns without suggesting another collection', async () => {
  const plan = await service.prepare(req());
  await service.record(pay(plan));
  const saved = await db.collection('sales').findOne({ _id: sale._id });
  const journal = await db.collection('captain_payment_plans').findOne({ _id: plan.id });
  await expect(guard.beginEdit(db, saved)).rejects.toMatchObject({
    status: 409,
    message:
      'This restaurant bill is already paid. Use Return items to reverse the sale, or Correct payment to change the payment method.',
  });
  expect(await db.collection('sales').findOne({ _id: sale._id })).toEqual(saved);
  expect(await db.collection('captain_payment_plans').findOne({ _id: plan.id })).toEqual(journal);
});

test('a settled receipt retry belongs to its collecting cashier even in the same branch', async () => {
  const plan = await service.prepare(req());
  const request = { ...pay(plan), captainPaymentDesktop: true };
  const first = await service.record(request);
  const other = { ...request, user: { ...request.user, _id: new ObjectId() } };
  await expect(service.record(other)).rejects.toMatchObject({ status: 423 });
  const recovered = await service.record(request);
  expect(recovered.confirmed).toEqual(first.confirmed);
  expect(recovered.payments).toEqual(first.payments);
  const saved = await db.collection('sales').findOne({ _id: sale._id });
  expect(saved.captain_payments).toHaveLength(1);
  expect(saved.payment_status).toBe('Paid');
});

test('web settlement returns the paid receipt without queuing a duplicate, including a lost-response retry', async () => {
  await db.collection('branches').updateOne({ _id: branch }, { $set: { printall: true } });
  const queue = require('../../../src/repositories/print-job.repository').queuePrintJob;
  queue.mockClear();
  const plan = await service.prepare({ ...req(), captainPaymentDesktop: true });
  const request = {
    ...pay(plan, {
      receiptDelivery: 'browser',
      method: 'Card',
      reference: '234',
      printReference: true,
    }),
    captainPaymentDesktop: true,
  };
  const result = await service.record(request);
  expect(result.browserReceipt).toMatchObject({
    items_total: 105,
    paid_amount: 105,
    payment_mode: 'Card',
    captain_payments: [{ method: 'Card', amount: 105, reference: '234', printReference: true }],
    receipt_settled: true,
  });
  expect(result.browserReceipt.receipt_line_rows).toHaveLength(1);
  expect(queue).not.toHaveBeenCalled();
  const retried = await service.record(request);
  expect(retried.browserReceipt).toEqual(result.browserReceipt);
  expect(retried.payments).toHaveLength(1);
  expect(queue).not.toHaveBeenCalled();
});

test('web auto print off returns no document and phone cannot redirect counter receipts', async () => {
  const queue = require('../../../src/repositories/print-job.repository').queuePrintJob;
  queue.mockClear();
  const plan = await service.prepare(req());
  const paid = await service.record({
    ...pay(plan, { receiptDelivery: 'browser' }),
    captainPaymentDesktop: true,
  });
  expect(paid.browserReceipt).toBeUndefined();
  expect(queue).not.toHaveBeenCalled();
});

test('phone-supplied browser delivery is ignored and still queues exactly one receipt', async () => {
  await db.collection('branches').updateOne({ _id: branch }, { $set: { printall: true } });
  const queue = require('../../../src/repositories/print-job.repository').queuePrintJob;
  queue.mockClear();
  const plan = await service.prepare(req());
  const result = await service.record(pay(plan, { receiptDelivery: 'browser' }));
  expect(result.browserReceipt).toBeUndefined();
  expect(queue).toHaveBeenCalledTimes(1);
});

test('opted-in reference survives payment recovery and sale projection for reprints', async () => {
  const plan = await service.prepare(req());
  const request = pay(plan, { method: 'Card', reference: '234', printReference: true });
  const result = await service.record(request);
  expect(result.payments[0]).toMatchObject({ reference: '234', printReference: true });
  const saved = await db.collection('sales').findOne({ _id: sale._id });
  expect(saved.captain_payments[0]).toMatchObject({ reference: '234', printReference: true });
  expect(require('../../../src/helpers/sale-payment-summary').receiptRows(saved)[0].method).toBe(
    'Card · 234'
  );
  await service.record(request);
  expect((await db.collection('sales').findOne({ _id: sale._id })).captain_payments).toHaveLength(
    1
  );
  await expect(
    service.record({ ...request, body: { ...request.body, printReference: false } })
  ).rejects.toThrow('already used');
});

test.each(['id', 'string', 'legacy'])(
  'a linked closed shift rejects a guest payment before the payment journal changes (%s)',
  async (kind) => {
    const plan = await service.prepare(req());
    const closed = {
      branch_id: branch,
      license,
      register_status: 'Closed',
      register_sales: [
        {
          [kind === 'legacy' ? 'sale_id' : 'sales_id']: kind === 'id' ? sale._id : String(sale._id),
          register_amount: 105,
          register_paymentmode: 'Pending',
        },
      ],
    };
    await db.collection('cashregister').insertOne(closed);
    await expect(service.record(pay(plan))).rejects.toMatchObject({ status: 409 });
    expect(
      (await db.collection('captain_payment_plans').findOne({ _id: plan.id })).payments
    ).toEqual([]);
    expect(
      (await db.collection('cashregister').findOne({ _id: closed._id })).register_sales
    ).toEqual(closed.register_sales);
  }
);

test('a partial guest payment separates pending cash and keeps its linked till open until settled', async () => {
  const snapshot = require('../../../src/services/guest-bill.service').snapshotFrom(
    [sale],
    await db.collection('branches').findOne({ _id: branch }),
    'T1'
  );
  const plan = await service.prepare(
    req({ revision: snapshot.revision, plan: { mode: 'equal', guests: ['A', 'B'] } })
  );
  const till = {
    _id: new ObjectId(),
    branch_id: branch,
    license,
    register_status: 'Opened',
    opening_float: 100,
    current_user_id: user,
    lock_device_id: 'counter',
    register_sales: [
      { sale_id: String(sale._id), register_amount: 105, register_paymentmode: 'Pending' },
    ],
  };
  const rows = db.collection('cashregister');
  await rows.insertOne(till);
  const read = () => rows.findOne({ _id: till._id });
  const first = await service.record(
    pay(plan, { guest: 0, amountMinor: 5250, receivedMinor: 6000 })
  );
  const { reconciliation } = require('../../../src/helpers/register-tally');
  const report = reconciliation(await read());
  expect(report.rows[0]).toMatchObject({ method: 'cash', expected: 152.5 });
  expect(report.net).toBe(52.5);
  expect(report.total).toBe(105);
  const repo = new Register({
    getCollection: (name) => db.collection(name),
    branchId: branch,
    licenseId: license,
    user: { _id: user, usertype: 'cashier' },
  });
  const close = () =>
    repo.registercloseUpdate({ cash_register_id: String(till._id), lock_device_id: 'counter' });
  expect((await close()).statusCode).toBe(409);
  const rest = pay(first, { method: 'Card' });
  await service.record(rest);
  expect((await close()).data.closing_expected).toBe(152.5);
  const frozen = await read();
  await service.record(rest);
  expect((await read()).register_sales).toEqual(frozen.register_sales);
});

test.each(['before', 'after', 'cancel'])(
  'linked guest payment recovers an interrupted journal write (%s)',
  async (phase) => {
    const plan = await service.prepare(req());
    const rows = db.collection('cashregister');
    const key = { _id: new ObjectId() };
    await rows.insertOne({
      ...key,
      branch_id: branch,
      license,
      register_status: 'Opened',
      register_closedate: '',
      opening_float: 100,
      current_user_id: user,
      lock_device_id: 'counter',
      register_sales: [
        { sales_id: sale._id, register_amount: 105, register_paymentmode: 'Pending' },
      ],
    });
    const repo = new Register({
      getCollection: (name) => db.collection(name),
      branchId: branch,
      licenseId: license,
      user: { _id: user, usertype: 'cashier' },
    });
    const close = () =>
      repo.registercloseUpdate({ cash_register_id: String(key._id), lock_device_id: 'counter' });
    const input = pay(plan);
    const plans = db.collection('captain_payment_plans');
    const update = plans.updateOne.bind(plans);
    plans.updateOne = async (filter, change, ...args) => {
      if (!change.$push?.payments) return update(filter, change, ...args);
      expect((await close()).statusCode).toBe(409);
      if (phase === 'after') await update(filter, change, ...args);
      throw Error('Interrupted collection');
    };
    const isolated = {
      ...input,
      db: {
        collection: (name) => (name === 'captain_payment_plans' ? plans : db.collection(name)),
      },
    };
    await expect(service.record(isolated)).rejects.toThrow('Interrupted collection');
    expect((await close()).statusCode).toBe(409);
    if (phase === 'cancel') {
      await service.release(req({ planId: plan.id }));
      expect((await close()).data.closing_expected).toBe(100);
    } else {
      await service.record(input);
      await service.record(input);
      expect((await plans.findOne({ _id: plan.id })).payments).toHaveLength(1);
      expect((await close()).data.closing_expected).toBe(205);
    }
  }
);

test.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
])(
  'replaying a Captain payment preserves a committed refund (same shift %s, mixed %s)',
  async (sameShift, mixed) => {
    const plan = await service.prepare(req());
    const input = mixed
      ? pay(plan, {
          method: 'Mixed',
          receivedMinor: 11000,
          tenders: [
            { method: 'Cash', amountMinor: 6000, receivedMinor: 6500 },
            {
              method: 'Card',
              amountMinor: 4500,
              receivedMinor: 4500,
              verified: true,
              reference: 'terminal-1',
            },
          ],
        })
      : pay(plan);
    const rows = db.collection('cashregister');
    const till = () => ({
      _id: new ObjectId(),
      branch_id: branch,
      license,
      register_status: 'Opened',
      opening_float: 100,
      current_user_id: user,
      lock_device_id: 'counter',
      register_sales: [],
    });
    const first = till();
    first.register_sales.push({
      sales_id: sale._id,
      register_amount: 105,
      registerItems_return_total: mixed ? '0.00' : 0,
      register_paymentmode: 'Pending',
    });
    await rows.insertOne(first);
    await service.record(input);
    const repo = new Register({
      getCollection: (name) => db.collection(name),
      branchId: branch,
      licenseId: license,
      user: { _id: user, usertype: 'cashier' },
    });
    const close = (session) =>
      repo.registercloseUpdate({
        cash_register_id: String(session._id),
        lock_device_id: 'counter',
      });
    const active = sameShift ? first : till();
    if (!sameShift) {
      expect((await close(first)).data.closing_expected).toBe(mixed ? 160 : 205);
      await rows.insertOne(active);
    }
    const invoice = await db.collection('sales').findOne({ _id: sale._id });
    const refund = await require('../../../src/services/business-return-register').reserveRefund(
      db,
      {
        id: String(active._id),
        actor: user,
        device: 'counter',
        invoice,
        returnId: 'qa-table-refund',
        amount: 35,
        digits: 2,
        at: new Date(),
      },
      {}
    );
    const read = () => rows.findOne({ _id: active._id });
    let before;
    const finishRefund = async () => {
      await refund.finish({ items_return_total: 35, sale_process: 'PartialReturn' });
      before = await read();
    };
    if (mixed) {
      // Delay the original payment just before its register write. The refund
      // commits after the replay read its plan and before Mongo applies it.
      const update = rows.updateMany.bind(rows);
      rows.updateMany = async (filter, change, ...args) => {
        if (change.$set?.['register_sales.$[entry].multi_payment']) await finishRefund();
        return update(filter, change, ...args);
      };
      await service.record({
        ...input,
        db: { collection: (name) => (name === 'cashregister' ? rows : db.collection(name)) },
      });
    } else await finishRefund();
    expect(before.register_sales[0].multi_payment).toEqual(
      mixed
        ? { Cash: sameShift ? 40 : -20, Card: sameShift ? 30 : -15 }
        : { Cash: sameShift ? 70 : -35 }
    );
    await service.record(input);
    const after = await read();
    const result = await close(active);
    expect(result.status).toBe(true);
    expect(after.register_sales).toEqual(before.register_sales);
    expect(after.refund_postings).toEqual(before.refund_postings);
    expect(after.updated_date).toEqual(before.updated_date);
    expect(result.data.closing_expected).toBe(
      mixed ? (sameShift ? 140 : 80) : sameShift ? 170 : 65
    );
    const closed = await read();
    await service.record(input);
    expect(await read()).toEqual(closed);
  }
);

test('desktop ticket collection leaves the adjacent bill at the same table untouched across retry', async () => {
  const other = { ...sale, _id: new ObjectId(), sales_id: 'K-302' };
  await db.collection('sales').insertOne(other);
  const input = {
    ...req({ table_number: undefined, ticketId: String(other._id) }),
    captainPaymentDesktop: true,
  };
  const original = await db.collection('sales').findOne({ _id: sale._id });
  const plan = await service.prepare(input);
  expect(plan.table).toBe('T1 · K-302');
  expect(plan.dueMinor).toBe(10500);
  expect((await service.prepare(input)).id).toBe(plan.id);
  await expect(service.prepare(req())).rejects.toMatchObject({ status: 409 });
  const payment = { ...pay(plan), captainPaymentDesktop: true };
  await service.record(payment);
  await service.record(payment);
  const paid = await db.collection('sales').findOne({ _id: other._id });
  expect(paid.payment_status).toBe('Paid');
  expect(paid.captain_payments).toHaveLength(1);
  expect(await db.collection('sales').findOne({ _id: sale._id })).toEqual(original);
  await expect(service.prepare(input)).rejects.toMatchObject({ status: 409 });
});

test('ticket selection rejects ambiguous, mobile, cancelled and cross-branch targets', async () => {
  const ticketId = String(sale._id);
  const input = { ...req({ table_number: undefined, ticketId }), captainPaymentDesktop: true };
  await expect(service.prepare(req({ ticketId }))).rejects.toMatchObject({ status: 403 });
  await expect(
    service.prepare({ ...req({ ticketId }), captainPaymentDesktop: true })
  ).rejects.toMatchObject({ status: 404 });
  await db.collection('sales').updateOne({ _id: sale._id }, { $set: { order_state: 'cancelled' } });
  await expect(service.prepare(input)).rejects.toMatchObject({ status: 409 });
  await db
    .collection('sales')
    .updateOne(
      { _id: sale._id },
      { $unset: { order_state: '' }, $set: { branch_id: new ObjectId() } }
    );
  await expect(service.prepare(input)).rejects.toMatchObject({ status: 409 });
});

test('competing table and single-ticket collections cannot reserve the same bill twice', async () => {
  const input = {
    ...req({ table_number: undefined, ticketId: String(sale._id) }),
    captainPaymentDesktop: true,
  };
  const results = await Promise.allSettled([service.prepare(input), service.prepare(req())]);
  const winners = results.filter((result) => result.status === 'fulfilled');
  expect(winners).toHaveLength(1);
  const planId = winners[0].value.id;
  const stored = await db.collection('sales').findOne({ _id: sale._id });
  expect(stored.captain_payment_plan).toBe(planId);
  await service.release(req({ planId }));
  const retry = await service.prepare(input);
  expect(retry.id).not.toBe(planId);
  expect(retry.dueMinor).toBe(10500);
});

test('a pending correction or an externally managed ticket cannot be taken over from history', async () => {
  const ticketId = String(sale._id);
  const input = { ...req({ table_number: undefined, ticketId }), captainPaymentDesktop: true };
  await expect(service.prepare({ ...req(), query: { ticketId } })).rejects.toMatchObject({
    status: 404,
  });
  for (const field of ['external_sale', 'payment_correction_pending']) {
    await db.collection('sales').updateOne({ _id: sale._id }, { $set: { [field]: true } });
    await expect(service.prepare(input)).rejects.toMatchObject({ status: 409 });
    await db.collection('sales').updateOne({ _id: sale._id }, { $unset: { [field]: '' } });
  }
  expect(await db.collection('captain_payment_plans').countDocuments()).toBe(0);
});
