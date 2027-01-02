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
  client = await MongoClient.connect(mongo.getUri(), { monitorCommands: true });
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
for (const source of ['remote', 'synthetic-device']) {
  test('an imported open register is not a local checkout session: ' + source, async () => {
    const f = await fixture();
    const shifts = db.collection('cashregister');
    const key = { _id: new ObjectId(f.sessionId) };
    const meta = { src: source, at: new Date() };
    await shifts.updateOne(key, { $set: { _syncMeta: meta } });
    const original = await shifts.findOne(key);
    const repo = f.repository;
    const id = String(f.sessionId);
    const device = { lock_device_id: 'till-a' };
    assert.equal((await repo.validateSessionOwner(id, f.user._id, 'till-a')).status, false);
    for (const lock_device_id of ['till-a', 'till-b']) {
      const resume = await repo.registeraddInsert({
        register_Id: String(original.register_id),
        lock_device_id,
        resume_session_id: id,
      });
      assert.equal(resume.statusCode, 409);
    }
    assert.equal(
      (await repo.registerPaymentNoteModel({ ...device, id, note: 'Test' })).status,
      false
    );
    assert.equal(
      (
        await repo.registerDenomsubmitModel({
          ...device,
          register_id: id,
          denomination_values: [{ cash: '100', value: '1', amount: '100' }],
        })
      ).status,
      false
    );
    assert.equal((await repo.deleteCashDenominationModel({ ...device, id })).status, false);
    assert.equal(
      (
        await repo.registerCountedAmount({
          ...device,
          register_row_Id: id,
          payment_Type: 'Cash',
          countedAmount: 100,
        })
      ).status,
      false
    );
    repo.model.user.usertype = 'owner';
    const close = await repo.registercloseUpdate({
      cash_register_id: id,
      lock_device_id: 'till-b',
      closing_reason: 'Test override',
    });
    assert.equal(close.statusCode, 409);
    assert.deepEqual(await shifts.findOne(key), original);
    assert.equal(await shifts.countDocuments({ register_id: original.register_id }), 1);
  });
}
test('the issuing API still permits the same cashier to move browsers', async () => {
  const f = await fixture();
  const row = await db.collection('cashregister').findOne({ _id: new ObjectId(f.sessionId) });
  const result = await f.repository.registeraddInsert({
    register_Id: String(row.register_id),
    lock_device_id: 'till-b',
    resume_session_id: String(f.sessionId),
  });
  assert.equal(result.transferred, true);
  assert.equal(
    (await f.repository.validateSessionOwner(f.sessionId, f.user._id, 'till-a')).status,
    false
  );
  assert.equal(
    (await f.repository.validateSessionOwner(f.sessionId, f.user._id, 'till-b')).status,
    true
  );
});
test('a worksheet change and the eventual close advance the branch sync cursor', async () => {
  const f = await fixture();
  const shifts = db.collection('cashregister');
  const key = { _id: new ObjectId(f.sessionId) };
  const device = { lock_device_id: 'till-a' };
  const before = new Date('2024-01-01T00:00:00Z');
  const syncable = () => shifts.findOne({ ...key, updated_date: { $gt: before } });
  const reset = () => shifts.updateOne(key, { $set: { updated_date: before } });
  await reset();
  const saved = await f.repository.registerDenomsubmitModel({
    ...device,
    register_id: f.sessionId,
    denomination_values: [{ cash: '10', value: '10', amount: '100' }],
  });
  assert.equal(saved.status, true);
  assert.ok(await syncable(), 'worksheet save missing after checkpoint');
  await reset();
  const remove = (lock_device_id) =>
    f.repository.deleteCashDenominationModel({ id: f.sessionId, lock_device_id });
  assert.equal((await remove('wrong-till')).status, false);
  assert.equal(await syncable(), null);
  assert.equal((await remove('till-a')).status, true);
  assert.deepEqual((await syncable())?.cashDenomDetail, []);
  await reset();
  const note = await f.repository.registerPaymentNoteModel({
    ...device,
    id: f.sessionId,
    note: 'Synthetic count',
  });
  assert.equal(note.status, true);
  assert.equal((await syncable())?.payment_note, 'Synthetic count');
  for (const countedAmount of [90, 100]) {
    await reset();
    const result = await f.repository.registerCountedAmount({
      ...device,
      register_row_Id: f.sessionId,
      payment_Type: 'Cash',
      countedAmount,
    });
    assert.equal(result.status, true);
    assert.equal((await syncable())?.countedAmount[0].value, countedAmount);
  }
  await reset();
  const closed = await f.repository.registercloseUpdate({
    ...device,
    cash_register_id: f.sessionId,
  });
  assert.equal(closed.status, true);
  assert.equal((await syncable())?.register_status, closed.data.register_status);
});
test('a register keeps one complete worksheet across retries and rejects stale till writes', async () => {
  const f = await fixture();
  const sheet = (count, extra = {}) => ({
    register_id: f.sessionId,
    lock_device_id: 'till-a',
    denomination_values: [{ cash: '0.25', value: String(count), amount: String(count / 4) }],
    ...extra,
  });
  const save = (count, extra) => f.repository.registerDenomsubmitModel(sheet(count, extra));
  const read = () => db.collection('cashregister').findOne({ _id: new ObjectId(f.sessionId) });
  assert.equal((await save(1)).status, true);
  const results = await Promise.all([save(2), save(2), save(3)]);
  assert.ok(results.every((r) => r.status));
  const saved = (await read()).cashDenomDetail;
  assert.equal(saved.length, 1);
  assert.ok(['2', '3'].includes(saved[0][0][0].value));
  assert.equal((await save(4, { lock_device_id: 'other' })).statusCode, 409);
  assert.equal((await save(4, { denomination_values: [] })).statusCode, 400);
  for (const key of ['branchId', 'licenseId']) {
    const original = f.repository.model[key];
    f.repository.model[key] = new ObjectId();
    assert.equal((await save(4)).statusCode, 409);
    f.repository.model[key] = original;
  }
  assert.deepEqual((await read()).cashDenomDetail, saved);
  assert.equal(
    (
      await f.repository.registercloseUpdate({
        cash_register_id: f.sessionId,
        lock_device_id: 'till-a',
      })
    ).status,
    true
  );
  assert.equal((await save(5)).statusCode, 409);
  assert.deepEqual((await read()).cashDenomDetail, saved);
});
test('worksheet removal accepts legacy keys, rejects a different device and preserves the cash count', async () => {
  const f = await fixture();
  const shifts = db.collection('cashregister');
  const key = { _id: new ObjectId(f.sessionId) };
  const countedAmount = [{ amount: 140 }];
  const other = { remove_id: new ObjectId() };
  const sheets = [{ remove_id: String(f.sessionId) }, { remove_id: key._id }, other];
  await shifts.updateOne(key, { $set: { countedAmount, cashDenomDetail: sheets } });
  const remove = (device) =>
    f.repository.deleteCashDenominationModel({ id: f.sessionId, lock_device_id: device });
  assert.equal((await remove('till-b')).status, false);
  assert.deepEqual((await shifts.findOne(key)).cashDenomDetail, sheets);
  assert.equal((await remove('till-a')).status, true);
  assert.equal((await remove('till-a')).status, true);
  const shift = await shifts.findOne(key);
  assert.deepEqual(shift.cashDenomDetail, [other]);
  assert.deepEqual(shift.countedAmount, countedAmount);
});
test('closing a shift requests journal acknowledgement on the final register write', async (t) => {
  const f = await fixture();
  const writes = [];
  const observe = ({ command, databaseName }) => {
    if (databaseName !== db.databaseName || command.update !== 'cashregister') return;
    for (const { q, u } of command.updates) {
      if (String(q._id) === f.sessionId && u.$set?.register_closedate) {
        writes.push(command.writeConcern?.j);
      }
    }
  };
  client.on('commandStarted', observe);
  t.after(() => client.off('commandStarted', observe));
  const result = await f.repository.registercloseUpdate({
    cash_register_id: f.sessionId,
    lock_device_id: 'till-a',
  });
  assert.equal(result.status, true);
  assert.deepEqual(writes, [true]);
});
test('the actual close writer creates a stable scoped fact only after authorized close', async () => {
  const f = await fixture();
  assert.equal(await readRegisterClose(db, f.context, f.branchId, f.sessionId), null);
  const shifts = db.collection('cashregister');
  const key = { _id: new ObjectId(f.sessionId) };
  assert.ok((await shifts.findOne(key)).updated_date instanceof Date);
  // Simulate a database clock ahead of the closing process.
  const checkpoint = new Date(Date.now() + 60000);
  await shifts.updateOne(key, { $set: { updated_date: checkpoint } });
  const refused = await f.repository.registercloseUpdate({
    cash_register_id: f.sessionId,
    lock_device_id: 'wrong-till',
  });
  assert.equal(refused.statusCode, 409);
  assert.deepEqual((await shifts.findOne(key)).updated_date, checkpoint);
  assert.equal(await readRegisterClose(db, f.context, f.branchId, f.sessionId), null);
  const closed = await f.repository.registercloseUpdate({
    cash_register_id: f.sessionId,
    lock_device_id: 'till-a',
  });
  assert.equal(closed.status, true);
  const revision = (await shifts.findOne(key)).updated_date;
  assert.ok(revision > checkpoint);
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
  assert.deepEqual((await shifts.findOne(key)).updated_date, revision);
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

test('history lists upgraded and legacy shifts without adding different currencies', async () => {
  const f = await fixture();
  const shifts = db.collection('cashregister');
  const stored = await shifts.findOne({ _id: new ObjectId(f.sessionId) });
  const start = new Date('2026-01-02T10:00:00Z');
  const rows = [
    { currencyCode: 'KWD', currencyDigits: 3, closing_expected: 140.125 },
    { currencyCode: 'JPY', currencyDigits: 0, closing_expected: 140 },
    { closing_expected: 140.12 },
  ].map((fields, i) => ({
    _id: new ObjectId(),
    branch_id: stored.branch_id,
    license: stored.license,
    current_user_id: stored.current_user_id,
    register_id: stored.register_id,
    register_status: 'Closed',
    register_opendate: new Date(+start + i * 60000),
    register_closedate: new Date(+start + i * 60000 + 1000),
    opening_float: 100,
    register_sales: [],
    ...fields,
  }));
  await shifts.insertMany(rows);
  const range = {
    register_id: stored.register_id,
    starting_date: start,
    ending_date: new Date(+start + 180000),
  };
  const report = await f.repository.registerReportPage(range);
  assert.equal(report.status, true);
  assert.deepEqual(
    report.list.map((r) => [r.currencyCode, r.digits, r.register_amount]),
    [
      ['', 2, 140.12],
      ['JPY', 0, 140],
      ['KWD', 3, 140.125],
    ]
  );
  assert.deepEqual(report.data, []);
  const history = await f.repository.registerSaleDetailsPage({ id: String(rows[0]._id) }, {});
  assert.equal(history.details.currencyCode, 'KWD');
  assert.equal(history.reconciliation.digits, 3);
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

const sync = require('../src/services/invoice-sync');
async function collectible() {
  const f = await fixture(),
    branch_id = new ObjectId(f.branchId),
    license = f.user.license;
  const session = await db.collection('cashregister').findOne({ _id: new ObjectId(f.sessionId) });
  await db
    .collection('branches')
    .updateOne(
      { _id: branch_id },
      { $set: { cash_register_enable: true, register: [{ register_id: session.register_id }] } }
    );
  const invoice = {
    _id: new ObjectId(),
    branch_id,
    license,
    status: 'issued',
    total: 50,
    balance: 50,
    sale_id: new ObjectId(),
  };
  await db.collection('invoices').insertOne(invoice);
  await db.collection('sales').insertOne({
    _id: invoice.sale_id,
    source_invoice_id: invoice._id,
    branch_id,
    license,
    sale_process: 'Add',
    payment_status: 'Unpaid',
    sales_total: 50,
    payment_pending: 50,
    partial_balance: 0,
  });
  const ctx = {
    branchId: branch_id,
    licenseId: license,
    userId: f.user._id,
    userName: 'Tester',
    counterPayment: true,
    deviceId: 'till-a',
  };
  const pay = (extra = {}, context = {}) =>
    sync.recordPayment(
      invoice,
      {
        amount: 15,
        method: 'Cash',
        register_id: String(session._id),
        request_id: 'collect-first',
        payment_revision: 0,
        ...extra,
      },
      { ...ctx, ...context }
    );
  const close = () =>
    f.repository.registercloseUpdate({ cash_register_id: f.sessionId, lock_device_id: 'till-a' });
  const shift = () => db.collection('cashregister').findOne({ _id: session._id });
  const sale = () => db.collection('sales').findOne({ _id: invoice.sale_id });
  return { pay, close, shift, sale, invoice, branch_id, license };
}
test('invoice collections credit the receiving shift once without creating another sale', async () => {
  const { pay, close, shift, sale } = await collectible();
  const paid = await pay();
  assert.equal(paid.status, true, paid.message);
  assert.equal((await pay()).data.already, true);
  assert.equal((await pay({ register_id: String(new ObjectId()) })).status, false);
  const card = await pay({
    method: 'Card',
    amount: 35,
    request_id: 'collect-card',
    payment_revision: 1,
  });
  assert.equal(card.status, true, card.message);
  assert.equal((await sale()).payment_pending, 0);
  const result = await close();
  assert.equal(result.status, true, result.message);
  assert.equal(result.data.closing_expected, 115);
  assert.equal(result.data.closing_tenders.find((r) => r.method === 'card').amount, 35);
  assert.equal((await shift()).register_sales.length, 0);
  assert.equal((await shift()).invoice_collections.length, 2);
  assert.equal((await pay()).data.already, true);
});

test('invoice collection refuses a stale counter and leaves disabled outlets independent', async () => {
  const { pay, shift, sale, branch_id } = await collectible();
  for (const [data, context] of [
    [{ register_id: '' }, {}],
    [{ register_id: '', method: 'Card' }, {}],
    [{ method: 'Pending' }, {}],
    [{ register_id: String(new ObjectId()) }, {}],
    [{}, { deviceId: 'other' }],
    [{}, { userId: new ObjectId() }],
    [{ amount: 15.007 }, {}],
  ]) {
    await assert.rejects(pay(data, context), { statusCode: 409 });
  }
  assert.equal((await sale()).payment_pending, 50);
  await db
    .collection('branches')
    .updateOne({ _id: branch_id }, { $set: { cash_register_enable: false } });
  assert.equal((await pay()).status, true);
  assert.equal((await sale()).payment_pending, 35);
  assert.equal((await shift()).invoice_collections, undefined);
});
test('invoice collection fences close while committing and recovers a lost response without recharging', async () => {
  const { pay, close, shift, sale } = await collectible();
  const drawer = require('../src/services/invoice-register');
  const original = drawer.publish;
  let blocked;
  try {
    drawer.publish = async () => {
      blocked = await close();
      throw Error('lost response');
    };
    await assert.rejects(pay(), /lost response/);
  } finally {
    drawer.publish = original;
  }
  assert.equal(blocked.statusCode, 409);
  assert.equal((await sale()).payment_pending, 35);
  assert.equal((await shift()).invoice_collections.length, 1);
  assert.equal((await pay()).status, true);
  assert.equal((await pay({ request_id: 'stale' })).status, false);
  assert.equal((await shift()).invoice_collections.length, 1);
  assert.equal((await close()).data.closing_expected, 115);
});
test('invoice collection orphan recovery prevents a delayed sale claim after close', async () => {
  const { pay, close, shift, sale } = await collectible();
  const drawer = require('../src/services/invoice-register');
  const original = drawer.reserve;
  let result;
  try {
    drawer.reserve = async (...args) => {
      const lock = await original(...args);
      assert.equal((await close()).statusCode, 409);
      await db
        .collection('cashregister')
        .updateOne(
          { _id: (await shift())._id },
          { $set: { 'invoice_payment_locks.0.started': new Date(Date.now() - 150000) } }
        );
      assert.equal((await close()).statusCode, 409);
      result = await close();
      return lock;
    };
    assert.equal((await pay()).status, false);
  } finally {
    drawer.reserve = original;
  }
  assert.equal(result.data.closing_expected, 100);
  assert.equal((await sale()).payment_pending, 50);
  assert.equal((await shift()).invoice_collections, undefined);
});
test('invoice collection competing partial payments can consume the reviewed balance only once', async () => {
  const { pay, close, shift, sale } = await collectible();
  const results = await Promise.all([pay(), pay({ request_id: 'other' })]);
  assert.equal(results.filter((r) => r.status).length, 1);
  assert.equal((await sale()).invoice_payment_receipts.length, 1);
  const row = await shift();
  assert.equal(row.invoice_payment_locks.length, 0);
  assert.equal(row.invoice_collections.length, 1);
  assert.equal((await close()).data.closing_expected, 115);
  const { reconciliation, rangeSummary } = require('../src/helpers/register-tally');
  const saved = await shift();
  const summary = reconciliation(saved);
  assert.equal(summary.total, 0);
  assert.equal(summary.received, 15);
  assert.equal(summary.transactions, 0);
  const range = rangeSummary([saved]);
  assert.equal(range.common_details.collections, 15);
  assert.equal(range.sale_details.find((r) => r.payment_mode === 'Pending').sale_total, 0);
});

test('a delayed payment replaces pending once or posts to the next shift after close', async () => {
  for (const handoff of [false, true]) {
    const f = await fixture();
    const tills = db.collection('cashregister');
    const source = new ObjectId(f.sessionId);
    const sale = new ObjectId();
    const pending = { sales_id: sale, register_paymentmode: 'Pending', register_amount: 7 };
    await tills.updateOne({ _id: source }, { $push: { register_sales: pending } });
    const close = (cash_register_id) =>
      f.repository.registercloseUpdate({ cash_register_id, lock_device_id: 'till-a' });
    const args = {
      saleId: sale,
      licenseId: f.user.license,
      branchId: new ObjectId(f.branchId),
      deviceId: 'till-a',
      userId: f.user._id,
      registerId: f.sessionId,
      sourceRegisterId: f.sessionId,
      sourceProcess: 'KOT',
      entry: { ...pending, register_paymentmode: 'Cash' },
    };
    const prior = await tills.findOne({ _id: source });
    if (handoff) {
      assert.equal((await close(f.sessionId)).status, true);
      const next = await f.repository.registeraddInsert({
        register_Id: String(prior.register_id),
        register_name: 'Main till',
        opening_float: '100',
        lock_device_id: 'till-a',
      });
      assert.equal(next.status, true);
      args.registerId = next.data;
    }
    const target = new ObjectId(args.registerId);
    const claim = await f.repository.beginParkedCheckout(args);
    await assert.rejects(f.repository.beginParkedCheckout(args));
    await db.collection('sales').insertOne({
      _id: sale,
      branch_id: args.branchId,
      license: args.licenseId,
      payment_status: 'Paid',
      cashregister_id: args.registerId,
      sales_total: 7,
      payment_mode: 'Cash',
      parked_checkout_attempt: claim.attempt,
    });
    // Lost acknowledgement between sale save and register publication.
    assert.equal((await close(args.registerId)).status, false);
    assert.equal((await close(args.registerId)).status, true);
    const saved = await tills.findOne({ _id: target });
    assert.equal(saved.closing_expected, 107);
    assert.equal(saved.register_sales.length, 1);
    assert.equal(saved.register_sales[0].register_paymentmode, 'Cash');
    if (handoff) {
      const original = await tills.findOne({ _id: source });
      assert.equal(original.closing_expected, 100);
      assert.deepEqual(original.register_sales, [pending]);
    }
  }
});

test('stalled kitchen payment cannot save after the claim expires and a partial retry posts once', async () => {
  const f = await fixture();
  const tills = db.collection('cashregister'),
    sales = db.collection('sales');
  const sale = new ObjectId(),
    session = new ObjectId(f.sessionId);
  const entry = { sales_id: sale, register_amount: 7, register_paymentmode: 'Pending' };
  const scope = { license: f.user.license, branch_id: new ObjectId(f.branchId) };
  await tills.updateOne({ _id: session }, { $push: { register_sales: entry } });
  await sales.insertOne({ ...scope, _id: sale, sale_process: 'KOT', payment_status: 'Unpaid' });
  const args = {
    registerId: f.sessionId,
    sourceRegisterId: f.sessionId,
    sourceProcess: 'KOT',
    saleId: sale,
    userId: f.user._id,
    deviceId: 'till-a',
    licenseId: scope.license,
    branchId: scope.branch_id,
    entry: { ...entry, register_paymentmode: 'Cash', register_amount: 3 },
    partial: true,
  };
  await assert.rejects(
    f.repository.beginParkedCheckout({ ...args, sourceRegisterId: String(new ObjectId()) })
  );
  await assert.rejects(f.repository.beginParkedCheckout({ ...args, deviceId: 'wrong' }));
  const first = await f.repository.beginParkedCheckout(args);
  await tills.updateOne(
    { _id: session },
    { $set: { 'parked_checkout_locks.0.started': new Date(Date.now() - 300000) } }
  );
  const close = () =>
    f.repository.registercloseUpdate({ cash_register_id: f.sessionId, lock_device_id: 'till-a' });
  assert.equal((await close()).status, false);
  const stale = await sales.updateOne(
    { _id: sale, parked_checkout_attempt: null },
    { $set: { parked_checkout_attempt: first.attempt } }
  );
  assert.equal(stale.matchedCount, 0);
  const previous = (await sales.findOne({ _id: sale })).parked_checkout_attempt;
  const retry = await f.repository.beginParkedCheckout({ ...args, previous });
  await sales.updateOne(
    { _id: sale, parked_checkout_attempt: previous },
    {
      $set: {
        parked_checkout_attempt: retry.attempt,
        payment_status: 'Partialy Paid',
        cashregister_id: f.sessionId,
        sales_total: 7,
        partial_balance: 3,
        payment_mode: 'Cash',
      },
    }
  );
  assert.equal((await close()).status, false);
  assert.equal((await close()).status, true);
  const final = await tills.findOne({ _id: session });
  assert.equal(final.closing_expected, 103);
  assert.deepEqual(final.register_sales, [args.entry]);
});

test('active register and reprint share the outlet calendar, including nested sale times', async () => {
  const f = await fixture();
  const rows = db.collection('cashregister');
  const key = { _id: new ObjectId(f.sessionId) };
  const opened = new Date('2026-12-26T03:20:00.298Z');
  const sold = new Date('2026-12-26T03:22:02.340Z');
  const closed = new Date('2026-12-26T03:23:15.282Z');
  const sale = { date: sold, register_paymentmode: 'Cash', register_amount: 42 };
  await rows.updateOne(key, { $set: { register_opendate: opened, register_sales: [sale] } });
  const shift = await rows.findOne(key);
  const RegisterModel = require('../src/models/register.model');
  const model = new RegisterModel();
  f.repository.model.fields = model.fields;
  f.repository.model.getSelectFields = model.getSelectFields.bind(model);
  f.repository.model.timeZone = 'America/New_York';
  const active = await f.repository.cashRegisterOpenManualModel(String(shift.register_id));
  assert.equal(active.data.register_opendate, '12/25/2026 10:20 pm');
  assert.equal(active.data.register_sales[0].date, '12/25/2026 10:22 pm');
  await rows.updateOne(key, { $set: { register_closedate: closed, register_status: 'Closed' } });
  const before = await rows.findOne(key);
  const reprint = await f.repository.getCashRegisterModel(f.sessionId);
  assert.equal(reprint.data.register_opendate, active.data.register_opendate);
  assert.equal(reprint.data.register_closedate, '12/25/2026 10:23 pm');
  assert.equal(reprint.data.register_sales[0].date, active.data.register_sales[0].date);
  f.repository.model.timeZone = 'Asia/Kolkata';
  const india = await f.repository.getCashRegisterModel(f.sessionId);
  assert.equal(india.data.register_closedate, '12/26/2026 08:53 am');
  assert.equal(india.data.register_sales[0].date, '12/26/2026 08:52 am');
  assert.deepEqual(await rows.findOne(key), before);
});
test('a changed cashier assignment takes effect before checkout or resume', async () => {
  const f = await fixture();
  const users = db.collection('users');
  const actor = { _id: f.user._id };
  const key = { _id: new ObjectId(f.sessionId) };
  const shifts = db.collection('cashregister');
  const before = await shifts.findOne(key);
  const validate = () => f.repository.validateSessionOwner(f.sessionId, actor._id, 'till-a');
  const resume = () => f.repository.registeraddInsert({
    register_Id: String(before.register_id),
    resume_session_id: String(f.sessionId),
    lock_device_id: 'till-b',
  });
  assert.equal((await validate()).status, true);
  for (const registers of [[new ObjectId()], 'invalid']) {
    await users.updateOne(actor, { $set: { registers } });
    assert.equal((await validate()).status, false);
    assert.equal((await resume()).statusCode, 403);
    assert.deepEqual(await shifts.findOne(key), before);
  }
  await users.updateOne(actor, { $set: { registers: [{ register_id: before.register_id }] } });
  assert.equal((await validate()).status, true);
  await users.updateOne(actor, { $set: { disabled: true } });
  assert.equal((await validate()).status, false);
  await users.deleteOne(actor);
  assert.equal((await validate()).status, false);
  assert.equal((await resume()).statusCode, 403);
  assert.deepEqual(await shifts.findOne(key), before);
});

test('turning off drawers blocks opening and handoff but permits reconciliation', async () => {
  const f = await fixture();
  const shifts = db.collection('cashregister');
  const key = { _id: new ObjectId(f.sessionId) };
  const before = await shifts.findOne(key);
  const request = { cash_register_id: f.sessionId, lock_device_id: 'till-a' };
  const branch = { _id: new ObjectId(f.branchId) };
  await db.collection('branches').updateOne(branch, { $set: { cash_register_enable: false } });
  for (const register of [before.register_id, new ObjectId()]) {
    const result = await f.repository.registeraddInsert({
      register_Id: String(register), lock_device_id: 'till-b', opening_float: '10',
    });
    assert.equal(result.statusCode, 403);
  }
  assert.deepEqual(await shifts.findOne(key), before);
  assert.equal(await shifts.countDocuments(), 1);
  assert.equal((await f.repository.registercloseUpdate(request)).data.closing_expected, 100);
  assert.equal((await shifts.findOne(key)).register_status, 'Closed');
});
for (const parked of [false, true]) {
  test(`drawer handoff waits for ${parked ? 'parked' : 'new'} checkout settlement`, async () => {
    const f = await fixture();
    const drawers = db.collection('cashregister');
    const key = { _id: new ObjectId(f.sessionId) };
    const shift = await drawers.findOne(key);
    const sale = new ObjectId();
    const args = {
      registerId: f.sessionId,
      branchId: shift.branch_id,
      licenseId: shift.license,
      userId: f.user._id,
      deviceId: 'till-a',
      sale,
      saleId: sale,
      entry: { sales_id: sale, register_amount: 42, register_paymentmode: 'Cash' },
    };
    const resume = (device) =>
      f.repository.registeraddInsert({
        register_Id: String(shift.register_id),
        lock_device_id: device,
        opening_float: '0',
      });
    const writer = parked
      ? await f.repository.beginParkedCheckout(args)
      : await f.repository.reserveCheckout(args);
    assert.ok(writer);
    const pending = await drawers.findOne(key);
    assert.equal((await resume('till-b')).statusCode, 409);
    assert.deepEqual(await drawers.findOne(key), pending);
    assert.equal((await resume('till-a')).status, true);
    await writer.finish('S1');
    assert.equal((await resume('till-b')).status, true);
    const moved = await drawers.findOne(key);
    assert.equal(moved.lock_device_id, 'till-b');
    assert.equal(moved.device_transfers.length, 1);
    assert.equal(moved.register_sales.filter((r) => sale.equals(r.sales_id)).length, 1);
    assert.equal(await f.repository.reserveCheckout({ ...args, sale: new ObjectId() }), null);
  });
}
test('fresh and parked payments recheck drawer permission after opening', async () => {
  const f = await fixture();
  const drawers = db.collection('cashregister');
  const key = { _id: new ObjectId(f.sessionId) };
  const before = await drawers.findOne(key);
  const args = {
    registerId: f.sessionId,
    branchId: before.branch_id,
    licenseId: before.license,
    userId: f.user._id,
    deviceId: 'till-a',
    sale: new ObjectId(),
    saleId: new ObjectId(),
    entry: { register_amount: 42, register_paymentmode: 'Cash' },
  };
  const denied = async () => {
    assert.equal(await f.repository.reserveCheckout(args), null);
    await assert.rejects(f.repository.beginParkedCheckout(args), { statusCode: 403 });
    assert.deepEqual(await drawers.findOne(key), before);
  };
  const users = db.collection('users');
  const cashier = { _id: f.user._id };
  await users.updateOne(cashier, { $set: { registers: [{ register_id: new ObjectId() }] } });
  await denied();
  await users.updateOne(cashier, { $unset: { registers: '' } });
  const branch = { _id: before.branch_id };
  const branches = db.collection('branches');
  await branches.updateOne(branch, { $set: { cash_register_enable: false } });
  await denied();
  await branches.updateOne(branch, { $set: { cash_register_enable: true, register: [] } });
  await denied();
  await branches.updateOne(branch, { $set: { register: [{ register_id: before.register_id }] } });
  const writer = await f.repository.reserveCheckout(args);
  assert.ok(writer);
  await writer.cancel();
});

async function pendingDrawer() {
  const f = await fixture();
  const drawers = db.collection('cashregister'), products = db.collection('items');
  const key = { _id: new ObjectId(f.sessionId) };
  const original = await drawers.findOne(key);
  const scope = { license: original.license, branch_id: original.branch_id };
  const item = new ObjectId();
  await products.insertOne({ _id: item, ...scope, available_quantity: 8, track_inventory: true });
  const attempt = {
    registerId: f.sessionId, branchId: scope.branch_id, licenseId: scope.license,
    userId: f.user._id, deviceId: 'till-a', sale: new ObjectId(),
    entry: { register_amount: 42, register_paymentmode: 'Cash' },
    reservedStock: [{ itemId: item, quantity: 2 }],
  };
  const writer = await f.repository.reserveCheckout(attempt);
  assert.ok(writer);
  return {
    writer, item, products, attempt, scope,
    read: () => drawers.findOne(key),
    balance: async () => (await products.findOne({ _id: item })).available_quantity,
    age: () => drawers.updateOne(key, { $set: { 'checkout_locks.0.started': new Date(Date.now() - 300000) } }),
    close: (device = 'till-a') => f.repository.registercloseUpdate({
      cash_register_id: f.sessionId, lock_device_id: device,
    }),
  };
}

test('an expired checkout before insert restores stock and fences a delayed writer', async () => {
  const f = await pendingDrawer();
  assert.equal((await f.close()).statusCode, 409);
  assert.equal(await f.balance(), 8);
  await f.age();
  // Inventory can be downloaded even though the drawer must be local.
  await f.products.updateOne({ _id: f.item }, { $set: { '_syncMeta.src': 'remote' } });
  const before = await f.read();
  assert.equal((await f.close('wrong-device')).statusCode, 409);
  assert.deepEqual(await f.read(), before);
  await db.collection('items').updateOne({ _id:f.item }, { $inc:{ available_quantity: -1 } });
  assert.equal((await f.close()).statusCode, 409);
  assert.equal(await f.balance(), 9);
  const restored = await f.products.findOne({ _id: f.item });
  assert.deepEqual(restored.parked_stock, {});
  assert.equal(restored.parked_stock_revision, 1);
  assert.equal(restored._syncMeta.src, 'remote');
  assert.deepEqual((await f.read()).parked_stock_cleanup, []);
  assert.equal(await f.writer.beginInsert(), false);
  assert.equal((await f.read()).checkout_locks.length, 0);
  assert.equal((await f.read()).register_sales.length, 0);
  assert.equal((await f.close()).data.closing_expected, 100);
  assert.equal(await f.balance(), 9);
});

test('an insert in progress stays reserved irrespective of age until the original invoice exists', async () => {
  const f = await pendingDrawer();
  assert.equal(await f.writer.beginInsert(), true);
  await f.age();
  assert.equal((await f.close()).statusCode, 409);
  assert.equal(await f.balance(), 8);
  assert.equal((await f.read()).checkout_locks.length, 1);
  await db.collection('sales').insertOne({ ...f.scope, _id: f.attempt.sale,
    cashregister_id: f.attempt.registerId, sales_id: 'C1' });
  assert.equal((await f.close('wrong-device')).statusCode, 409);
  assert.equal((await f.read()).register_sales.length, 0);
  assert.equal((await f.close()).statusCode, 409);
  assert.equal((await f.writer.finish('C1')).matchedCount, 0);
  assert.equal((await f.close()).data.closing_expected, 142);
  assert.equal(await f.balance(), 8);
});

test('interrupted stock release resumes without a second credit', async (t) => {
  const f = await pendingDrawer();
  await f.age();
  const stock = require('../src/services/parked-sale-stock');
  const finish = stock.finish;
  t.mock.method(stock, 'finish', async (...args) => {
    await finish(...args);
    throw new Error('Interrupted after stock movement');
  }, { times: 1 });
  await f.close().catch(error => assert.match(error.message, /Interrupted after stock movement/));
  assert.equal(await f.balance(), 10);
  assert.equal((await f.read()).checkout_locks[0].phase, 'releasing');
  assert.equal(await f.writer.beginInsert(), false);
  await Promise.all([f.close(), f.close()]);
  assert.equal(await f.balance(), 10);
  const drawer = await f.read();
  assert.equal(drawer.checkout_locks.length, 0);
  assert.equal(drawer.checkout_recoveries.length, 1);
  assert.deepEqual(drawer.parked_stock_cleanup, []);
});

test('a lost insert permission reply permits exactly one writer', async (t) => {
  const f = await pendingDrawer();
  const proto = Object.getPrototypeOf(db.collection('cashregister'));
  const update = proto.updateOne;
  t.mock.method(proto, 'updateOne', async function (...args) {
    const result = await update.apply(this, args);
    throw new Error('Reply lost after claim');
  }, { times: 1 });
  assert.equal(await f.writer.beginInsert(), true);
  assert.equal(await f.writer.beginInsert(), false);
  await f.age();
  assert.equal((await f.close()).statusCode, 409);
  assert.equal(await f.balance(), 8);
});

for (const action of ['note', 'save', 'delete']) {
  test('a late ' + action + ' cannot change a closed register', async () => {
    const { repository, sessionId } = await fixture();
    const rows = db.collection('cashregister');
    const key = { _id: new ObjectId(sessionId) };
    const data = { id: sessionId, register_id: sessionId, lock_device_id: 'till-a' };
    const save = (amount) =>
      repository.registerDenomsubmitModel({ ...data, denomination_values: [amount] });
    assert.equal((await save(100)).status, true);
    assert.equal(
      (await repository.registerPaymentNoteModel({ ...data, note: 'verified' })).status,
      true
    );
    const closed = await repository.registercloseUpdate({
      cash_register_id: sessionId,
      lock_device_id: 'till-a',
    });
    assert.equal(closed.status, true);
    const snapshot = await rows.findOne(key);
    const updates = {
      note: () => repository.registerPaymentNoteModel({ ...data, note: 'late' }),
      save: () => save(0),
      delete: () => repository.deleteCashDenominationModel(data),
    };
    const result = await updates[action]();
    assert.equal(result.status, false);
    assert.equal(result.statusCode, 409);
    assert.deepEqual(await rows.findOne(key), snapshot);
  });
}

test('concurrent worksheet saves replace one sheet and preserve unrelated legacy entries', async () => {
  const { repository, sessionId } = await fixture();
  const rows = db.collection('cashregister');
  const key = { _id: new ObjectId(sessionId) };
  const legacy = { remove_id: new ObjectId(), 0: [7] };
  await rows.updateOne(key, {
    $set: { cashDenomDetail: [legacy, { remove_id: String(sessionId), 0: [9] }] },
  });
  const data = { register_id: sessionId, lock_device_id: 'till-a' };
  const saves = await Promise.all(
    [0, 20, 40, 60].map((amount) =>
      repository.registerDenomsubmitModel({ ...data, denomination_values: [amount] })
    )
  );
  assert.ok(saves.every((result) => result.status));
  const saved = await rows.findOne(key);
  assert.equal(saved.cashDenomDetail.length, 2);
  assert.deepEqual(saved.cashDenomDetail[1], legacy);
  assert.ok([0, 20, 40, 60].includes(saved.cashDenomDetail[0][0][0]));
  assert.equal((await repository.deleteCashDenominationModel(data)).status, true);
  assert.deepEqual((await rows.findOne(key)).cashDenomDetail, [legacy]);
});

test('only the current device can change the shift note and worksheet after handoff', async () => {
  const { repository, sessionId } = await fixture();
  const rows = db.collection('cashregister');
  const key = { _id: new ObjectId(sessionId) };
  const original = await rows.findOne(key);
  const resumed = await repository.registeraddInsert({
    register_Id: String(original.register_id),
    register_name: 'Main till',
    opening_float: 900,
    resume_session_id: sessionId,
    lock_device_id: 'till-b',
  });
  assert.equal(String(resumed.data), String(sessionId));
  const data = { id: sessionId, register_id: sessionId, lock_device_id: 'till-b' };
  const stale = { ...data, lock_device_id: 'till-a' };
  const sheet = (d) => repository.registerDenomsubmitModel({ ...d, denomination_values: [50] });
  const note = (d) => repository.registerPaymentNoteModel({ ...d, note: 'count verified' });
  assert.equal((await sheet(data)).status, true);
  const before = await rows.findOne(key);
  assert.equal(before.opening_float, original.opening_float);
  assert.equal((await note(stale)).statusCode, 409);
  assert.equal((await sheet(stale)).statusCode, 409);
  assert.equal((await repository.deleteCashDenominationModel(stale)).statusCode, 409);
  assert.deepEqual(await rows.findOne(key), before);
  assert.equal((await note(data)).status, true);
  assert.equal((await repository.deleteCashDenominationModel(data)).status, true);
});

for (const type of ['in', 'out']) {
  test('mixed movement reverses only ' + type + ' and retains the other correction', async () => {
    const f = await fixture();
    const rows = db.collection('cashregister');
    const load = () => rows.findOne({ _id: new ObjectId(f.sessionId) });
    const report = () =>
      require('../src/services/ai-assist-till-withdrawals').read(
        { db, tenantContext: { licenseId: f.user.license, branchId: new ObjectId(f.branchId) } },
        { start_date: new Date(0), end_date: new Date(Date.now() + 1000) },
        { currencyCode: 'INR', currencyDigits: 2 }
      );
    const move = { lock_device_id: 'till-a', movement_id: 'mixed-entry-01' };
    const posted = await f.repository.registerInOutDetail({
      ...move,
      cash_register_id: f.sessionId,
      in_amount: '0.70',
      out_amount: '0.80',
    });
    assert.equal(posted.status, true);
    const original = (await load()).cashInOutDetail[0];
    const reverse = (side) =>
      f.repository.deleteCashInOut({
        ...move,
        register_id: f.sessionId,
        index: 0,
        type: side,
        reason: 'Duplicate',
      });
    for (const invalid of [undefined, 'both', '']) {
      assert.equal((await reverse(invalid)).statusCode, 409);
    }
    assert.equal((await load()).cashInOutDetail.length, 1);
    const attempts = await Promise.all([reverse(type), reverse(type)]);
    assert.equal(attempts.filter((a) => a.status).length, 1);
    const after = await load();
    assert.equal(f.repository._expectedCashAtClose(after), type === 'in' ? 99.2 : 100.7);
    assert.deepEqual(after.cashInOutDetail[0], original);
    assert.equal((await reverse(type)).statusCode, 409);
    assert.match((await report()).answer, type === 'in' ? /INR 0\.80/ : /No recorded/);
    assert.equal((await reverse(type === 'in' ? 'out' : 'in')).status, true);
    assert.match((await report()).answer, /No recorded/);
    const final = await load();
    assert.equal(final.cashInOutDetail.length, 3);
    assert.equal(f.repository._expectedCashAtClose(final), 100);
  });
}

test('legacy full reversal of a mixed movement blocks either side', async () => {
  const f = await fixture();
  const rows = db.collection('cashregister');
  const filter = { _id: new ObjectId(f.sessionId) };
  const recorded_at = new Date();
  const entries = [
    { recorded_at, cashin_amount: 3, cashout_amount: 8 },
    { recorded_at, cashin_amount: 8, cashout_amount: 3, reversal_of: 0, reason: 'Void' },
  ];
  await rows.updateOne(filter, { $set: { cashInOutDetail: entries } });
  for (const type of ['in', 'out']) {
    const result = await f.repository.deleteCashInOut({
      register_id: f.sessionId,
      lock_device_id: 'till-a',
      index: 0,
      type,
      reason: 'Retry',
    });
    assert.equal(result.statusCode, 409);
  }
  assert.deepEqual((await rows.findOne(filter)).cashInOutDetail, entries);
});
