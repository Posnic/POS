'use strict';
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer, MongoMemoryReplSet } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const BaseModel = require('../src/models/base.model');
const { createBusinessAccess } = require('../src/services/business-access');
const { readRegisterClose } = require('../src/services/business-register-close');
const { prepareDesktopRegisterSummary } = require('../src/services/business-register-summary');
let mongo, client, db, RegisterRepository;
before(async () => {
  const replica = process.env.POSNIC_TEST_REPLICA === '1';
  const Server = replica ? MongoMemoryReplSet : MongoMemoryServer;
  mongo = await Server.create({
    ...(replica ? { replSet: { count: 1 } } : {}),
    binary: process.env.MONGOMS_SYSTEM_BINARY
      ? { systemBinary: process.env.MONGOMS_SYSTEM_BINARY }
      : {},
  });
  client = await MongoClient.connect(mongo.getUri());
  BaseModel.mongoClient = client;
  BaseModel.database = client.db('close_bootstrap');
  RegisterRepository = require('../src/repositories/register.repository');
});
beforeEach(() => {
  db = client.db('register_close_' + new ObjectId());
  BaseModel.database = db;
});
after(async () => {
  await client?.close();
  await mongo?.stop();
  BaseModel.mongoClient = null;
  BaseModel.database = null;
});
async function fixture() {
  const license = new ObjectId(),
    branch = {
      _id: new ObjectId(),
      license,
      branch_name: 'Central',
      currency: 'INR',
      time_zone: 'Asia/Kolkata',
    };
  const user = {
    _id: new ObjectId(),
    license,
    activate: true,
    usertype: 'cashier',
    branch_access: [{ branch_id: branch._id }],
    access: { dashboard: { read: true, financials: true } },
  };
  await db.collection('branches').insertOne(branch);
  await db.collection('users').insertOne(user);
  const context = await createBusinessAccess(db).contextFor(user),
    branchId = String(branch._id);
  const repository = new RegisterRepository({
    branchId: branch._id,
    licenseId: license,
    user,
    getCollection: async (name) => db.collection(name),
    getSelectFields: () => ({}),
  });
  const opened = await repository.registeraddInsert({
    register_Id: String(new ObjectId()),
    register_name: 'Main till',
    opening_float: '100',
    lock_device_id: 'till-a',
  });
  assert.equal(opened.status, true);
  return { repository, context, branchId, sessionId: opened.data, user };
}
test('the actual close writer creates a stable scoped fact only after authorized close', async () => {
  const f = await fixture();
  assert.equal(await readRegisterClose(db, f.context, f.branchId, f.sessionId), null);
  const refused = await f.repository.registercloseUpdate({
    cash_register_id: f.sessionId,
    lock_device_id: 'wrong-till',
  });
  assert.equal(refused.statusCode, 409);
  assert.equal(await readRegisterClose(db, f.context, f.branchId, f.sessionId), null);
  const closed = await f.repository.registercloseUpdate({
    cash_register_id: f.sessionId,
    lock_device_id: 'till-a',
  });
  assert.equal(closed.status, true);
  const fact = await readRegisterClose(db, f.context, f.branchId, f.sessionId);
  assert.equal(fact.sessionId, f.sessionId);
  assert.equal(fact.registerName, 'Main till');
  assert.equal(fact.closedAt, closed.data.register_closedate.toISOString());
  assert.equal(Date.parse(fact.eligibleAt) - Date.parse(fact.closedAt), 600000);
  assert.equal('closing_expected' in fact, false);
  const duplicate = await f.repository.registercloseUpdate({
    cash_register_id: f.sessionId,
    lock_device_id: 'till-a',
  });
  assert.equal(duplicate.statusCode, 409);
  assert.deepEqual(await readRegisterClose(db, f.context, f.branchId, f.sessionId), fact);
  const source = await db.collection('cashregister').findOne({ _id: new ObjectId(f.sessionId) });
  const next = await f.repository.registeraddInsert({
    register_Id: String(source.register_id),
    register_name: 'Main till',
    opening_float: '100',
    lock_device_id: 'till-a',
  });
  assert.equal(next.status, true);
  assert.notEqual(next.data, f.sessionId);
  assert.equal(await readRegisterClose(db, f.context, f.branchId, next.data), null);
  // Another session may be open in this branch. This fact makes no branch-close claim.
  assert.deepEqual(await readRegisterClose(db, f.context, f.branchId, f.sessionId), fact);
});
test('source rechecks reject lost access and withdraw a reopened or removed close', async () => {
  const f = await fixture();
  assert.equal(
    (
      await f.repository.registercloseUpdate({
        cash_register_id: f.sessionId,
        lock_device_id: 'till-a',
      })
    ).status,
    true
  );
  assert.ok(await readRegisterClose(db, f.context, f.branchId, f.sessionId));
  await db.collection('users').updateOne({ _id: f.user._id }, { $set: { access: {} } });
  const current = await createBusinessAccess(db).contextFor(
    await db.collection('users').findOne({ _id: f.user._id })
  );
  await assert.rejects(readRegisterClose(db, current, f.branchId, f.sessionId), {
    code: 'access_denied',
  });
  await assert.rejects(readRegisterClose(db, f.context, String(new ObjectId()), f.sessionId), {
    code: 'access_denied',
  });
  assert.equal(
    await readRegisterClose(
      db,
      { ...f.context, businessId: String(new ObjectId()) },
      f.branchId,
      f.sessionId
    ),
    null
  );
  await db
    .collection('cashregister')
    .updateOne({ _id: new ObjectId(f.sessionId) }, { $set: { register_status: 'Opened' } });
  assert.equal(await readRegisterClose(db, f.context, f.branchId, f.sessionId), null);
  await db.collection('cashregister').deleteOne({ _id: new ObjectId(f.sessionId) });
  assert.equal(await readRegisterClose(db, f.context, f.branchId, f.sessionId), null);
});

test('desktop preparation observes grace, includes older-invoice refunds and rejects ambiguous return sessions', async () => {
  const f = await fixture(),
    priorDesktop = process.env.POSNIC_DESKTOP;
  const branch = { ...f.context.branches[0], license: f.context.businessId };
  try {
    delete process.env.POSNIC_DESKTOP;
    await assert.rejects(prepareDesktopRegisterSummary(db, branch, f.sessionId), {
      code: 'desktop_required',
    });
    process.env.POSNIC_DESKTOP = '1';
    const source = await db.collection('cashregister').findOne({ _id: new ObjectId(f.sessionId) });
    await db.collection('sales').insertOne({
      _id: new ObjectId(),
      license: source.license,
      branch_id: source.branch_id,
      cashregister_id: f.sessionId,
      date: source.register_opendate,
      updated_date: source.register_opendate,
      sale_process: 'Add',
      sales_total: '100.00',
      items_return_total: 0,
      items_return: [],
    });
    const closed = await f.repository.registercloseUpdate({
      cash_register_id: f.sessionId,
      lock_device_id: 'till-a',
    });
    assert.equal(closed.status, true);
    await assert.rejects(prepareDesktopRegisterSummary(db, branch, f.sessionId), {
      code: 'close_grace_pending',
    });
    const now = () => closed.data.register_closedate.getTime() + 11 * 60000;
    const first = await prepareDesktopRegisterSummary(db, branch, f.sessionId, { now });
    assert.equal(first.billedSalesMinor, 10000);
    assert.equal(first.completedSales, 1);
    assert.equal(first.sourceComplete, false);
    const oldId = new ObjectId(),
      oldDate = new Date(source.register_opendate.getTime() - 86400000);
    await db.collection('sales').insertOne({
      _id: oldId,
      license: source.license,
      branch_id: source.branch_id,
      cashregister_id: String(new ObjectId()),
      date: oldDate,
      updated_date: closed.data.register_closedate,
      sale_process: 'PartialReturn',
      sales_total: '50.00',
      items_return_total: '20.00',
      items_return: [
        {
          returnArray: {
            returnObjId: new ObjectId(),
            returnDate: closed.data.register_closedate,
            itemsTotalAmount: '20.00',
          },
        },
      ],
    });
    await assert.rejects(prepareDesktopRegisterSummary(db, branch, f.sessionId, { now }), {
      code: 'return_register_unavailable',
    });
    // Contract fixture only: the current refund writer does not yet provide this field.
    await db
      .collection('sales')
      .updateOne(
        { _id: oldId },
        { $set: { 'items_return.0.returnArray.cashregister_id': f.sessionId } }
      );
    const second = await prepareDesktopRegisterSummary(db, branch, f.sessionId, { now });
    assert.equal(second.billedSalesMinor, 10000);
    assert.equal(second.refundsMinor, 2000);
    assert.equal(second.salesAfterReturnsMinor, 8000);
    assert.equal(second.completedSales, 1);
    assert.equal(second.sourceDocuments, 2);
    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(
      prepareDesktopRegisterSummary(db, branch, f.sessionId, { now, signal: cancelled.signal }),
      { code: 'cancelled' }
    );
  } finally {
    if (priorDesktop === undefined) delete process.env.POSNIC_DESKTOP;
    else process.env.POSNIC_DESKTOP = priorDesktop;
  }
});

test('a journal write after tally invalidates close on standalone MongoDB', async () => {
  const f = await fixture();
  const rows = db.collection('cashregister');
  const filter = { _id: new ObjectId(f.sessionId) };
  const request = { cash_register_id: f.sessionId, lock_device_id: 'till-a' };
  const get = f.repository.model.getCollection;
  f.repository.model.getCollection = async () => ({
    findOne: async (...args) => {
      const snapshot = await rows.findOne(...args);
      await rows.updateOne(filter, { $push: { cashInOutDetail: { cashin_amount: 5 } } });
      return snapshot;
    },
    updateOne: (...args) => rows.updateOne(...args),
  });
  assert.equal((await f.repository.registercloseUpdate(request)).statusCode, 409);
  assert.equal((await rows.findOne(filter)).register_status, 'Opened');
  f.repository.model.getCollection = get;
  assert.equal((await f.repository.registercloseUpdate(request)).data.closing_expected, 105);
});

test('20 consecutive shifts reconcile net tender and admit only one close each', async () => {
  const f = await fixture();
  const rows = db.collection('cashregister');
  const first = await rows.findOne({ _id: new ObjectId(f.sessionId) });
  const open = {
    register_Id: String(first.register_id),
    opening_float: '100',
    register_name: 'Main till',
    lock_device_id: 'till-a',
  };
  const seen = new Set();
  for (let i = 0; i < 20; i++) {
    const attempts = await Promise.all([0, 1].map(() => f.repository.registeraddInsert(open)));
    const id = attempts.find((r) => r.status).data;
    for (const attempt of attempts)
      if (attempt.status) assert.equal(attempt.data, id);
      else assert.equal(attempt.statusCode, 409);
    assert.ok(!seen.has(id));
    seen.add(id);
    const filter = { _id: new ObjectId(id) };
    assert.equal(await rows.countDocuments({ register_status: 'Opened' }), 1);
    await rows.updateOne(filter, {
      $set: {
        register_sales: [
          { register_paymentmode: 'Cash', register_amount: 50 - 8 },
          { multi_payment: { Cash: 10, Card: 30 }, register_amount: 40 },
          { register_paymentmode: 'Cash', register_amount: -7 },
        ],
        cashInOutDetail: [{ cashin_amount: 5 }, { cashout_amount: 12 }],
        countedAmount: [{ paymenttype: 'Cash', value: '136.50' }],
      },
    });
    const close = { cash_register_id: id, lock_device_id: 'till-a', require_close_reason: true };
    assert.equal((await f.repository.registercloseUpdate(close)).statusCode, 409);
    close.closing_reason = 'Count verified twice';
    for (const reviewed_cash of [
      { expected: 138, counted: null },
      { expected: 138, counted: 0 },
      { expected: 137, counted: 136.5 },
    ]) {
      const stale = await f.repository.registercloseUpdate({ ...close, reviewed_cash });
      assert.equal(stale.statusCode, 409);
    }
    close.reviewed_cash = { expected: 138, counted: 136.5 };
    const results = await Promise.all([0, 1].map(() => f.repository.registercloseUpdate(close)));
    assert.equal(results.filter((r) => r.status).length, 1);
    const saved = await rows.findOne(filter);
    const history = await f.repository.registerSaleDetailsPage({ id }, {});
    assert.equal(history.paymentTally['cash-expected-amount'], 138);
    assert.equal(history.paymentTally['cash-counted-amount'], 136.5);
    assert.equal(history.paymentTally['cash-difference-amount'], -1.5);
    assert.equal(history.paymentTally['card-expected-amount'], 30);
    assert.equal(history.paymentTally['card-counted-amount'], null);
    const reprint = await f.repository.getCashRegisterModel(id);
    assert.deepEqual(reprint.data.reconciliation.rows, [
      { method: 'cash', expected: 138, counted: 136.5, difference: -1.5 },
      { method: 'card', expected: 30, counted: null, difference: null },
    ]);
    const range = {
      register_id: first.register_id,
      starting_date: new Date(0),
      ending_date: new Date(Date.now() + 60000),
    };
    const report = await f.repository.getRegisterReportDetailsPage(range);
    const totals = report.data.common_details;
    assert.equal(totals.expected_cash, 138 * (i + 1));
    assert.equal(totals.counted_amount, 136.5 * (i + 1));
    assert.equal(totals.difference, -1.5 * (i + 1));
    assert.equal(
      report.data.sale_details.find((r) => r.payment_mode === 'CreditCard').sale_total,
      30 * (i + 1)
    );
    const list = await f.repository.registerReportPage(range);
    assert.equal(list.list[0].register_amount, 138);
    assert.equal(list.list[0].difference, -1.5);
    assert.equal(saved.closing_reason, 'Count verified twice');
    assert.equal(saved.closing_expected, 138);
    assert.equal(saved.closing_counted, 136.5);
    assert.equal(saved.over_short, -1.5);
    assert.deepEqual(saved.closing_tenders, [
      { method: 'cash', amount: 138 },
      { method: 'card', amount: 30 },
    ]);
    assert.equal(
      (await f.repository.registeraddInsert({ ...open, resume_session_id: id })).statusCode,
      409
    );
    assert.equal(await rows.countDocuments({ register_status: 'Opened' }), 0);
  }
});

test('a device transfer preserves zero float and rejects old-device and post-close writes', async () => {
  const f = await fixture();
  const rows = db.collection('cashregister');
  const register_Id = String(new ObjectId());
  const request = { register_Id, register_name: 'Second', opening_float: 0, lock_device_id: 'a' };
  const opened = await f.repository.registeraddInsert(request);
  const resumed = await f.repository.registeraddInsert({
    ...request,
    resume_session_id: opened.data,
    opening_float: 90,
    lock_device_id: 'b',
  });
  assert.equal(resumed.data, opened.data);
  const note = { id: opened.data, note: 'Verified', lock_device_id: 'b' };
  const count = {
    register_row_Id: opened.data,
    payment_Type: 'Cash',
    countedAmount: 0,
    lock_device_id: 'b',
  };
  for (const device of ['a', 'b']) {
    assert.equal(
      (await f.repository.registerPaymentNoteModel({ ...note, lock_device_id: device })).status,
      device === 'b'
    );
    assert.equal(
      (await f.repository.registerCountedAmount({ ...count, lock_device_id: device })).status,
      device === 'b'
    );
  }
  const closed = await f.repository.registercloseUpdate({
    cash_register_id: opened.data,
    lock_device_id: 'b',
  });
  assert.equal(closed.data.closing_expected, 0);
  assert.equal(closed.data.closing_counted, 0);
  assert.equal(
    (await f.repository.registerPaymentNoteModel({ ...note, note: 'late' })).status,
    false
  );
  assert.equal(
    (await f.repository.registerCountedAmount({ ...count, countedAmount: 5 })).status,
    false
  );
  const saved = await rows.findOne({ _id: new ObjectId(opened.data) });
  assert.equal(saved.payment_note, 'Verified');
  assert.equal(saved.opening_float, 0);
});

test('recover an interrupted checkout once and fence competing closes', async () => {
  const f = await fixture();
  const rows = db.collection('cashregister');
  const key = { _id: new ObjectId(f.sessionId) };
  const session = await rows.findOne(key);
  const args = {
    registerId: f.sessionId,
    branchId: session.branch_id,
    licenseId: session.license,
    userId: f.user._id,
    deviceId: 'till-a',
    sale: new ObjectId(),
    entry: { register_amount: 42, register_paymentmode: 'Cash' },
  };
  const close = { cash_register_id: f.sessionId, lock_device_id: 'till-a' };
  const writer = await f.repository.reserveCheckout(args);
  assert.ok(writer);
  assert.equal(await f.repository.reserveCheckout(args), null);
  assert.equal((await f.repository.registercloseUpdate(close)).statusCode, 409);
  await db.collection('sales').insertOne({
    _id: args.sale,
    license: session.license,
    branch_id: session.branch_id,
    cashregister_id: f.sessionId,
    sales_id: 'S1',
  });
  assert.equal((await f.repository.registercloseUpdate(close)).statusCode, 409);
  assert.equal((await writer.finish('S1')).matchedCount, 0);
  assert.equal((await rows.findOne(key)).register_sales.length, 1);
  assert.equal((await f.repository.registercloseUpdate(close)).data.closing_expected, 142);
  assert.equal(await f.repository.reserveCheckout({ ...args, sale: new ObjectId() }), null);
});

test('movements retain their original posting and reject racing cash-outs and duplicate corrections', async () => {
  const f = await fixture();
  const post = {
    cash_register_id: f.sessionId,
    lock_device_id: 'till-a',
    movement_id: 'first-movement',
    in_amount: 5,
  };
  assert.equal((await f.repository.registerInOutDetail(post)).status, true);
  assert.equal((await f.repository.registerInOutDetail(post)).duplicate, true);
  const reverse = {
    register_id: f.sessionId,
    lock_device_id: 'till-a',
    index: 0,
    reason: 'Duplicate entry',
  };
  const corrections = await Promise.all([0, 1].map(() => f.repository.deleteCashInOut(reverse)));
  assert.equal(corrections.filter((r) => r.status).length, 1);
  const paid = await Promise.all(
    [0, 1].map((i) =>
      f.repository.registerInOutDetail({
        ...post,
        movement_id: 'out-movement-' + i,
        in_amount: 0,
        out_amount: '75.25',
      })
    )
  );
  assert.equal(paid.filter((r) => r.status).length, 1);
  const session = await db.collection('cashregister').findOne({ _id: new ObjectId(f.sessionId) });
  assert.equal(session.cashInOutDetail.length, 3);
  assert.equal(session.cashInOutDetail[0].cashin_amount, 5);
  assert.equal(session.cashInOutDetail[1].reason, reverse.reason);
  assert.equal((await f.repository.registercloseUpdate(post)).data.closing_expected, 24.75);
  assert.equal((await f.repository.deleteCashInOut({ ...reverse, index: 2 })).status, false);
});

test('a pending refund prevents close and a same-shift split preserves the original tender', async () => {
  const f = await fixture();
  const invoice = {
    _id: new ObjectId(),
    branch_id: new ObjectId(f.branchId),
    license: f.user.license,
    payment_status: 'Paid',
    payment_mode: 'Cash, Card',
    sales_total: 90,
    multi_payment: { Cash: 40, Card: 50 },
  };
  const entry = {
    sales_id: invoice._id,
    register_paymentmode: invoice.payment_mode,
    multi_payment: invoice.multi_payment,
    register_amount: 90,
  };
  const where = { _id: new ObjectId(f.sessionId) };
  await db.collection('cashregister').updateOne(where, { $push: { register_sales: entry } });
  const lock = await require('../src/services/business-return-register').reserveRefund(
    db,
    {
      id: f.sessionId,
      actor: f.user._id,
      device: 'till-a',
      invoice,
      returnId: 'qa-partial',
      amount: 36,
      digits: 2,
      at: new Date(),
    },
    {}
  );
  const close = { cash_register_id: f.sessionId, lock_device_id: 'till-a' };
  assert.equal((await f.repository.registercloseUpdate(close)).statusCode, 409);
  await lock.finish({ items_return_total: 36, sale_process: 'PartialReturn' });
  const saved = await db.collection('cashregister').findOne(where);
  assert.deepEqual(saved.refund_postings[0].original, entry);
  assert.deepEqual(saved.register_sales[0].multi_payment, { Cash: 24, Card: 30 });
  assert.equal((await f.repository.registercloseUpdate(close)).data.closing_expected, 124);
});

test('overnight close belongs once to the closing day in list, export and totals', async () => {
  const f = await fixture();
  const rows = db.collection('cashregister');
  const filter = { _id: new ObjectId(f.sessionId) };
  f.repository.model.timeZone = 'America/New_York';
  const active = await f.repository.registerReportPage({
    starting_date: new Date(0),
    ending_date: new Date(Date.now() + 60000),
  });
  assert.equal(active.list[0].id, String(f.sessionId));
  await f.repository.registercloseUpdate({
    cash_register_id: f.sessionId,
    lock_device_id: 'till-a',
  });
  await rows.updateOne(filter, {
    $set: {
      register_opendate: new Date('2026-11-01T03:59:00Z'),
      register_closedate: new Date('2026-11-02T04:59:59.999Z'),
    },
  });
  const range = {
    register_id: (await rows.findOne(filter)).register_id,
    starting_date: new Date('2026-11-01T04:00:00Z'),
    ending_date: new Date('2026-11-02T04:59:59.999Z'),
  };
  const detail = await f.repository.getRegisterReportDetailsPage(range);
  assert.equal(detail.data.common_details.expected_cash, 100);
  const list = await f.repository.registerReportPage(range);
  assert.equal(list.list[0].close_date, '11/01/2026 11:59 pm');
  const history = await f.repository.registerSaleDetailsPage({ id: f.sessionId }, {});
  assert.equal(history.details.register_closedate, list.list[0].close_date);
  const prior = await f.repository.registerReportPage({
    ...range,
    starting_date: new Date(0),
    ending_date: new Date(+range.starting_date - 1),
  });
  assert.equal(prior.list.length, 0);
});

test('manager recovery needs a reason and preserves the cashier and device history', async () => {
  const f = await fixture();
  const rows = db.collection('cashregister');
  const filter = { _id: new ObjectId(f.sessionId) };
  const original = await rows.findOne(filter);
  const transfer = {
    register_Id: String(original.register_id),
    resume_session_id: f.sessionId,
    lock_device_id: 'till-b',
  };
  for (let i = 0; i < 2; i++)
    assert.equal((await f.repository.registeraddInsert(transfer)).status, true);
  const manager = { ...f.user, _id: new ObjectId(), usertype: 'manager' };
  f.repository.model.user = manager;
  const close = {
    cash_register_id: f.sessionId,
    lock_device_id: 'office',
    request_user_role: 'manager',
    closing_reason: '  ',
  };
  assert.equal((await f.repository.registercloseUpdate(close)).statusCode, 409);
  close.closing_reason = 'Till offline, counted with cashier';
  assert.equal((await f.repository.registercloseUpdate(close)).status, true);
  const saved = await rows.findOne(filter);
  assert.equal(String(saved.current_user_id), String(f.user._id));
  assert.equal(String(saved.register_closed_by), String(manager._id));
  assert.equal(saved.closing_reason, close.closing_reason);
  assert.equal(saved.closing_override, true);
  assert.equal(saved.device_transfers.length, 1);
  assert.equal(saved.device_transfers[0].from, 'till-a');
  assert.equal(saved.device_transfers[0].to, 'till-b');
  assert.equal(String(saved.device_transfers[0].actor), String(f.user._id));
  assert.equal(saved.opening_float, 100);
});

test('manager close cannot race a device transfer after reading the journal', async () => {
  const f = await fixture();
  const rows = db.collection('cashregister');
  const id = new ObjectId(f.sessionId);
  f.repository.model.user = { ...f.user, usertype: 'manager', _id: new ObjectId() };
  f.repository.model.getCollection = async () => ({
    findOne: (...args) => rows.findOne(...args),
    updateOne: async (...args) => {
      await rows.updateOne({ _id: id }, { $set: { lock_device_id: 'till-b' } });
      return rows.updateOne(...args);
    },
  });
  const result = await f.repository.registercloseUpdate({
    cash_register_id: f.sessionId,
    lock_device_id: 'office',
    request_user_role: 'manager',
    closing_reason: 'Count verified',
  });
  assert.equal(result.statusCode, 409);
  assert.equal((await rows.findOne({ _id: id })).register_status, 'Opened');
});

test('deleting a receipt leaves posted cash and the frozen close history intact', async () => {
  const f = await fixture();
  const scope = { license: f.user.license, branch_id: new ObjectId(f.branchId) };
  const rows = db.collection('cashregister');
  const filter = { _id: new ObjectId(f.sessionId) };
  const sales = db.collection('sales');
  const repository = require('../src/repositories/sale.repository');
  BaseModel.currentBranch = scope.branch_id;
  BaseModel.license = scope.license;
  BaseModel.loggedUser = f.user._id;
  await db
    .collection('branches')
    .updateOne({ _id: scope.branch_id }, { $set: { module_recyclebin_enable: true } });
  const ids = [new ObjectId(), new ObjectId()];
  const entries = ids.map((sales_id) => ({
    sales_id,
    register_paymentmode: 'Cash',
    register_amount: 21,
  }));
  await sales.insertMany(
    ids.map((_id) => ({
      ...scope,
      _id,
      payment_status: 'Paid',
      cashregister_id: f.sessionId,
      sales_total: 21,
      items: [],
    }))
  );
  await rows.updateOne(filter, { $set: { register_sales: entries } });
  const remove = async (id) => {
    const result = await repository.deleteSales([String(id)], { requireRecycleBackup: true });
    assert.equal(result.status, true, result.message);
    assert.equal(await sales.countDocuments({ _id: id }), 0);
    assert.equal(await db.collection('recycle_bin').countDocuments({ _id: id }), 1);
  };
  await remove(ids[0]);
  const open = await rows.findOne(filter);
  const close = await f.repository.registercloseUpdate({
    cash_register_id: f.sessionId,
    lock_device_id: 'till-a',
  });
  assert.equal(close.status, true);
  const before = await f.repository.getCashRegisterModel(f.sessionId);
  await remove(ids[1]);
  const after = await f.repository.getCashRegisterModel(f.sessionId);
  assert.deepEqual(after.data.reconciliation, before.data.reconciliation);
  assert.deepEqual(open.register_sales, entries);
  assert.deepEqual((await rows.findOne(filter)).register_sales, entries);
  assert.equal(close.data.closing_expected, 142);
  assert.equal(after.data.reconciliation.transactions, 2);
});

test('legacy paid-ins and paid-outs survive the first new movement, retry and close', async () => {
  const f = await fixture();
  const rows = db.collection('cashregister');
  const where = { _id: new ObjectId(f.sessionId) };
  const legacy = { cashin_amount: '15.75', cashout_amount: 4.25 };
  await rows.updateOne(where, { $set: legacy, $unset: { cashInOutDetail: '' } });
  const before = await rows.findOne(where);
  const model = new (require('../src/models/register.model'))();
  f.repository.model.getSelectFields = () => model.getSelectFields(model.fields);
  const report = async () =>
    (await f.repository.cashRegisterOpenManualModel(String(before.register_id))).data;
  const view = await report();
  const balance = await require('../src/services/ai-assist-registers').read(
    { db, tenantContext: { branchId: before.branch_id, licenseId: before.license } },
    { timeZone: 'Asia/Kolkata' },
    'cash_balance',
    'today'
  );
  assert.equal(balance.presentation.stats[1][1], '111.50');
  const reprint = await f.repository.getCashRegisterModel(f.sessionId);
  assert.equal(reprint.data.reconciliation.rows[0].expected, 111.5);
  assert.deepEqual(await rows.findOne(where), before);
  assert.equal(view.paymentTally.Cash, 111.5);
  assert.equal(view.cashInOutDetail[0].legacy_summary, true);
  const post = {
    cash_register_id: f.sessionId,
    lock_device_id: 'till-a',
    movement_id: 'legacy-out-001',
    out_amount: 10,
  };
  assert.equal((await f.repository.registerInOutDetail(post)).status, true);
  assert.equal((await f.repository.registerInOutDetail(post)).duplicate, true);
  assert.equal((await report()).paymentTally.Cash, 101.5);
  const correction = {
    register_id: f.sessionId,
    lock_device_id: 'till-a',
    reason: 'Verified count',
  };
  assert.equal((await f.repository.deleteCashInOut({ ...correction, index: 0 })).statusCode, 409);
  assert.equal((await f.repository.deleteCashInOut({ ...correction, index: 1 })).status, true);
  const closed = await f.repository.registercloseUpdate(post);
  assert.equal(closed.data.closing_expected, 111.5);
  const saved = await rows.findOne(where);
  assert.equal(saved.cashin_amount, legacy.cashin_amount);
  assert.equal(saved.cashout_amount, legacy.cashout_amount);
  assert.equal(saved.cashInOutDetail.length, 3);
  const summary = require('../src/helpers/register-tally').reconciliation(saved);
  assert.equal(summary.cashIn, 25.75);
  assert.equal(summary.cashOut, 14.25);
});

test('legacy totals remain in the close after an immediate paid-out without a report read', async () => {
  for (const detail of [undefined, null, []]) {
    const f = await fixture();
    const rows = db.collection('cashregister');
    const filter = { _id: new ObjectId(f.sessionId) };
    const update = { $set: { cashin_amount: 20, cashout_amount: 8 } };
    if (detail === undefined) update.$unset = { cashInOutDetail: '' };
    else update.$set.cashInOutDetail = detail;
    await rows.updateOne(filter, update);
    const request = { cash_register_id: f.sessionId, lock_device_id: 'till-a', out_amount: 5 };
    assert.equal((await f.repository.registerInOutDetail(request)).status, true);
    // An existing journal is authoritative even when empty.
    assert.equal(
      (await f.repository.registercloseUpdate(request)).data.closing_expected,
      detail ? 95 : 107
    );
  }
});

test('an old writer changing legacy totals invalidates a racing movement or close', async () => {
  for (const action of ['registerInOutDetail', 'registercloseUpdate']) {
    const f = await fixture();
    const rows = db.collection('cashregister');
    const filter = { _id: new ObjectId(f.sessionId) };
    await rows.updateOne(filter, { $set: { cashin_amount: 3 }, $unset: { cashInOutDetail: '' } });
    f.repository.model.getCollection = async () => ({
      findOne: async (...args) => {
        const row = await rows.findOne(...args);
        await rows.updateOne(filter, { $set: { cashout_amount: 12 } });
        return row;
      },
      updateOne: (...args) => rows.updateOne(...args),
    });
    const request = { cash_register_id: f.sessionId, lock_device_id: 'till-a', out_amount: 100 };
    assert.equal((await f.repository[action](request)).statusCode, 409);
    const saved = await rows.findOne(filter);
    assert.equal(saved.register_status, 'Opened');
    assert.equal(saved.cashInOutDetail, undefined);
  }
});
