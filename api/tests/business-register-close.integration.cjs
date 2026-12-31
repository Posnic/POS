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
test('checkout ownership reads stay bounded through a busy shift', async () => {
  const { repository, sessionId, user } = await fixture();
  const shifts = db.collection('cashregister');
  const key = { _id: new ObjectId(sessionId) };
  const check = (operator = user._id, device = 'till-a', acquire = false) =>
    repository.validateSessionOwner(sessionId, operator, device, { acquire });
  const before = await check();
  assert.equal(before.status, true);
  const rows = Array.from({ length: 2000 }, (_, i) => ({
    sales_id: new ObjectId(), sale_no: 'B-' + i, date: new Date(), register_amount: 50,
    register_paymentmode: 'Cash', multi_payment: { Cash: 50 },
  }));
  await shifts.updateOne(key, { $set: { register_sales: rows } });
  const full = await shifts.findOne(key);
  const { BSON } = require('mongodb');
  const after = await check();
  const bytes = BSON.calculateObjectSize(after.data);
  console.log('Register BSON bytes', BSON.calculateObjectSize(full), 'ownership bytes', bytes);
  assert.deepEqual(Object.keys(after.data).sort(), ['_id', 'current_user', 'current_user_id', 'lock_device_id']);
  assert.deepEqual(after, before);
  assert.deepEqual(await check(user._id, 'till-a', true), before);
  assert.equal((await check(new ObjectId())).status, false);
  assert.equal((await check(user._id, 'till-b')).status, false);
  assert.deepEqual(await shifts.findOne(key), full);
});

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
    status: 'unpaid',
    currencyCode: 'INR', currencyDigits: 2,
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
    currencyCode: 'INR', currencyDigits: 2,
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

test('invoice collection rejects a sale with unknown currency before touching either ledger', async () => {
  const { pay, shift, sale, invoice } = await collectible();
  await db.collection('sales').updateOne({ _id: invoice.sale_id }, { $unset: { currencyCode: '', currencyDigits: '' } });
  const before = [await sale(), await shift()];
  await assert.rejects(pay(), { statusCode: 409 });
  assert.deepEqual([await sale(), await shift()], before);
  assert.equal(await db.collection('transaction').countDocuments(), 0);
});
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
      const { reconciliation, rangeSummary } = require('../src/helpers/register-tally');
      assert.equal(reconciliation(original).total, 7);
      assert.equal(reconciliation(saved).total, 0);
      assert.equal(reconciliation(saved).received, 7);
      const combined = rangeSummary([original, saved]);
      assert.equal(combined.common_details.billedTotal, 7);
      assert.equal(combined.sale_details.find(row => row.payment_mode === 'Pending').sale_total, 0);
      assert.equal(combined.sale_details.find(row => row.payment_mode === 'Cash').sale_total, 7);
    } else {
      assert.equal(require('../src/helpers/register-tally').reconciliation(saved).total, 7);
      assert.equal(saved.register_sales[0].prior_register_total, undefined);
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
  assert.deepEqual(await rows.findOne(key), before);
});

test('credit list batches customer details and keeps mixed receipts scoped and ordered', async () => {
  const Credit = require('../src/services/credit.service');
  const credit = new Credit();
  const { branchId, user } = await fixture();
  const previous = [BaseModel.license, BaseModel.database];
  const reader = await MongoClient.connect(mongo.getUri(), { monitorCommands: true });
  try {
    BaseModel.license = user.license;
    BaseModel.database = reader.db(db.databaseName);
    const scope = { license: user.license, branch_id: new ObjectId(branchId) };
    const customers = Array.from({ length: 1001 }, (_, i) => ({
      ...scope, _id: new ObjectId(), name: 'Shop ' + i, phone: 'test-' + i, creditLimit: i + 10,
      creditLimitUnit: { amount: i + 10, currencyCode: 'INR', currencyDigits: 2 },
    }));
    await db.collection('customers').insertMany(customers);
    const sales = customers.map((c, i) => ({
      ...scope, _id: new ObjectId(), customer_id: c._id, sale_process: 'Add', currencyCode: 'INR', currencyDigits: 2,
      payment_status: 'Partialy Paid', payment_pending: i + 1, sales_total: i + 2,
      ...(i % 2 ? { _syncMeta: { src: 'remote' } } : {}),
    }));
    await db.collection('sales').insertMany(sales);
    await db.collection('transaction').insertMany(sales.filter(s => !s._syncMeta).map(s => ({
      ...scope, customer_id: s.customer_id, sale_id: String(s._id), pending: s.payment_pending,
    })));
    let lookups = 0;
    reader.on('commandStarted', ({ command }) => {
      if (command.find === 'customers') lookups++;
    });
    const start = performance.now();
    const { data } = await credit.outstanding(branchId);
    const elapsed = performance.now() - start;
    const single = performance.now();
    assert.equal(await credit.checkoutDue(customers[1000]._id), 1001);
    console.log('Credit scale', data.length, 'customer queries', lookups, 'list ms', elapsed.toFixed(1),
      'one balance ms', (performance.now() - single).toFixed(1));
    assert.equal(data.length, 1001);
    for (const [index, row] of data.entries()) {
      const n = 1000 - index;
      assert.equal(row.phone, 'test-' + n);
      assert.equal(row.credit_limit, n + 10);
      assert.equal(row.due, n + 1);
      assert.equal(row.canRemind, n % 2 === 0);
    }
    assert.ok(lookups <= 3, 'customer reads must be batched');
    assert.equal((await credit.outstanding(branchId, { minDue: 1000 })).data.length, 1);
  } finally {
    [BaseModel.license, BaseModel.database] = previous;
    await reader.close();
  }
});

test('synced credit informs the balance without creating a second reminder sender', async () => {
  const Credit = require('../src/services/credit.service');
  const credit = new Credit();
  const { branchId, user } = await fixture();
  const previous = BaseModel.license;
  BaseModel.license = user.license;
  try {
    const customer = new ObjectId();
    const scope = { license: user.license, branch_id: new ObjectId(branchId), customer_id: customer };
    await db.collection('customers').insertOne({
      _id: customer, license: user.license, name: 'Synthetic', phone: '0000',
    });
    const sales = db.collection('sales'), ledger = db.collection('transaction');
    const bill = {
      ...scope, _id: new ObjectId(), sale_process: 'Add', currencyCode: 'INR', currencyDigits: 2, payment_status: 'Partialy Paid',
      sales_total: 80, payment_pending: 5, _syncMeta: { src: 'remote' },
    };
    await sales.insertOne(bill);
    await sales.insertMany([
      { ...bill, _id: new ObjectId(), license: new ObjectId() },
      { ...bill, _id: new ObjectId(), sale_process: 'Hold' },
      { ...bill, _id: new ObjectId(), training: true },
    ]);
    const list = async () => (await credit.outstanding(branchId)).data;
    const dry = () => credit.sendReminder(customer, { branchId, dryRun: true });
    assert.equal(await credit.dueFor(customer), 5);
    assert.equal((await list())[0].due, 5);
    assert.equal((await list())[0].canRemind, false);
    assert.equal((await dry()).data.status, 'skipped_unverified');
    const row = { ...scope, sale_id: String(bill._id), pending: 5 };
    await ledger.insertOne(row);
    assert.equal(await credit.checkoutDue(customer), 5);
    assert.equal((await dry()).data.status, 'skipped_unverified');
    await sales.updateOne({ _id: bill._id }, { $unset: { _syncMeta: '' } });
    assert.equal((await list())[0].canRemind, true);
    assert.equal((await dry()).data.due, 5);
    for (const conflict of [
      { currencyCode: 'INR', currencyDigits: 2, currency_code: 'USD' },
      { currencyCode: 'INR', currencyDigits: 2, currency_digits: 3 },
    ]) {
      await ledger.replaceOne({ _id: row._id }, { ...row, ...conflict });
      assert.equal((await list())[0].canRemind, false);
      assert.equal((await dry()).data.status, 'skipped_unverified');
    }
    await ledger.replaceOne({ _id: row._id }, row);
    await sales.updateOne({ _id: bill._id }, { $set: { currency_code: 'USD' } });
    assert.equal((await list())[0].due, null);
    assert.equal((await dry()).data.status, 'skipped_currency');
    assert.equal((await credit.checkCreditLimit(customer, 1, branchId)).code, 'CREDIT_CURRENCY_REVIEW');
    await sales.updateOne({ _id: bill._id }, { $unset: { currency_code: '' } });
    // The same bad amount in two records must not become a rounded reminder.
    await sales.updateOne({ _id: bill._id }, { $set: { payment_pending: 5.004 } });
    await ledger.updateOne({ _id: row._id }, { $set: { pending: 5.004 } });
    assert.equal((await list())[0].due, null);
    assert.equal((await dry()).data.status, 'skipped_currency');
    assert.equal((await credit.checkCreditLimit(customer, 1, branchId)).code, 'CREDIT_CURRENCY_REVIEW');
    await sales.updateOne({ _id: bill._id }, { $set: { payment_pending: 5 } });
    await ledger.updateOne({ _id: row._id }, { $set: { pending: 5 } });
    const [restored] = await list();
    assert.equal(restored.due, 5);
    assert.equal(restored.canRemind, true);
    await ledger.updateOne({ _id: row._id }, { $set: { pending: 9 } });
    assert.equal((await list())[0].due, 5);
    assert.equal((await dry()).data.status, 'skipped_unverified');
    await sales.updateOne({ _id: bill._id }, { $set: { payment_status: 'Paid', payment_pending: 0 } });
    assert.equal(await credit.checkoutDue(customer), 0);
    assert.deepEqual(await list(), []);
    assert.equal((await dry()).data.sent, 0);
    await ledger.insertOne({ ...scope, pending: 3, currencyCode: 'INR', currencyDigits: 2 });
    await sales.insertOne({ ...bill, _id: new ObjectId(), branch_id: new ObjectId() });
    assert.equal(await credit.checkoutDue(customer), 8);
    assert.equal((await list())[0].due, 3);
    assert.equal((await credit.outstanding(branchId, { minDue: 3 })).data.length, 0);
    assert.equal(await db.collection('reminder_sends').countDocuments(), 1);
  } finally {
    BaseModel.license = previous;
  }
});

test('receipt reconciliation checks exact units without changing ordinary register rounding', () => {
  const { tally } = require('../src/helpers/register-tally');
  for (const [currencyCode, currencyDigits, amount, extra] of [
    ['JPY', 0, '12', '12.01'], ['INR', 2, '12.02', '12.024'],
    ['KWD', 3, '12.003', '12.0034'], ['CLF', 4, '12.0005', '12.00054'],
  ]) {
    const unit = { currencyCode, currencyDigits };
    const read = (value, exact) => tally({
      register_sales: [{ register_amount: value, register_paymentmode: 'Cash' }],
    }, unit, { exact }).get('cash');
    const expected = Math.round(Number(amount) * 10 ** currencyDigits);
    assert.equal(read(amount, true), expected);
    assert.equal(read(Number(amount), true), expected);
    assert.equal(read(extra, false), expected);
    assert.throws(() => read(extra, true), /precision/);
    assert.throws(() => read(Number(extra), true), /amount/);
  }
});

test('cash collection rejects stale and ambiguous receipts and replaces one pending entry once', async () => {
  const Credit = require('../src/services/credit.service');
  const { sessionId, branchId, user } = await fixture();
  const license = user.license, branch_id = new ObjectId(branchId);
  const previous = [BaseModel.license, BaseModel.currentBranch];
  BaseModel.license = license;
  BaseModel.currentBranch = branch_id;
  try {
    const buyer = new ObjectId(), sale = new ObjectId();
    await db.collection('customers').insertOne({ _id: buyer, license, branch_id, name: 'Test' });
    const sales = db.collection('sales'), registers = db.collection('cashregister');
    const shift = { _id: new ObjectId(sessionId) };
    const receipt = {
      _id: sale, branch_id, license, sales_id: 'C-12', created_by_id: user._id,
      customer_id: buyer, customer_name: 'Test', cashregister_id: String(sessionId),
      currencyCode: 'INR', currencyDigits: 2, channel: 'pos', updated_date: new Date(),
      idempotency_key: 'desktop-sale-123', payment_status: 'Unpaid', sales_total: 40,
      payment_pending: 40, payment_mode: '', wallet_amount: 0, partial_balance: 0,
      partial_check: false, sale_process: 'Add', sale_method: 'Live-Order',
      kitchen_required: false, was_kot_proceeded: false, items_return_total: 0,
      items: [{ item_name: 'Tea', item_quantity: 1 }],
    };
    await sales.insertOne(receipt);
    await registers.updateOne(shift, { $push: { register_sales: {
      sales_id: sale, register_amount: 40, register_paymentmode: 'Pending',
    } } });
    const read = (args = {}) => Credit.counterReceipt({
      db, license, branchId: branch_id, userId: user._id, deviceId: 'till-a', session: {},
      registerId: String(sessionId), number: 'C-12', currency: 'INR', digits: 2, ...args,
    });
    const partlyPaid = {
      ...receipt, _id: new ObjectId(), sales_id: 'C-13', payment_status: 'Partialy Paid',
      partial_check: true, partial_balance: 35, payment_pending: 5, payment_mode: 'Cash',
      multi_payment: { Cash: 35 }, idempotency_key: 'desktop-sale-124',
    };
    await sales.insertOne(partlyPaid);
    const review = (extra = {}) => read({ number: 'C-13', ...extra });
    const ledger = db.collection('transaction');
    const entry = {
      _id: new ObjectId(), license, branch_id, sale_id: String(partlyPaid._id), customer_id: buyer,
      type: 'out', amount: 0, sale_total: 40, pending: 5,
    };
    const unpaid = await registers.findOne(shift);
    const row = {
      sales_id: partlyPaid._id, sale_no: 'C-13', register_paymentmode: 'Cash',
      register_amount: 35, multi_payment: { Cash: 35 }, register_pending: 5,
    };
    const postRows = (...extra) => registers.updateOne(shift, {
      $set: { register_sales: [...unpaid.register_sales, ...extra] },
    });
    await postRows(row);
    assert.equal(await review(), null);
    await ledger.insertOne(entry);
    await postRows();
    assert.equal(await review(), null, 'a receipt without its cash posting is ambiguous');
    for (const change of [{ register_pending: 6 }, { register_pending: 5.004 }, { register_amount: 35.001 },
      { register_amount: '35.000000000000001' },
      { multi_payment: { Cash: 35.002 } }, { currency_code: 'USD' }, { currency_digits: 3 },
      { register_amount: 36 }, { multi_payment: { Card: 35 } },
      { sale_no: 'C-14' }, { currencyCode: 'EUR' }, { register_paymentmode: 'Pending' }]) {
      await postRows({ ...row, ...change });
      assert.equal(await review(), null, JSON.stringify(change));
    }
    await postRows(row, { ...row, sales_id: String(partlyPaid._id) });
    assert.equal(await review(), null);
    await postRows(row);
    const original = await registers.findOne(shift);
    const details = await review();
    assert.equal(details.readOnly, true);
    assert.deepEqual([details.total, details.paid, details.due], [40, 35, 5]);
    assert.equal(details.revision, undefined);
    assert.equal(await review({ confirmation: details }), null);
    // A branch change cannot relabel a stored amount, even if the numbers match.
    for (const unit of [{ currencyCode: 'INR', currencyDigits: 2 }, { currency_code: 'INR', currency_digits: 2 }]) {
      await ledger.replaceOne({ _id: entry._id }, { ...entry, ...unit });
      assert.deepEqual(await review(), details);
    }
    const accepted = [];
    for (const change of [{ currencyCode: 'USD' }, { currencyDigits: 3 },
      { currency_code: 'USD' }, { currency_digits: 0 },
      { currencyCode: 'INR', currency_code: 'USD' }, { currencyDigits: 2, currency_digits: 3 },
      { pending: 5.004 }, { pending: 4.999 }]) {
      await ledger.replaceOne({ _id: entry._id }, { ...entry, ...change });
      if (await review() !== null) accepted.push(change);
    }
    await ledger.replaceOne({ _id: entry._id }, entry);
    await sales.updateOne({ _id: partlyPaid._id }, { $set: { payment_pending: 5.004 } });
    if (await review() !== null) accepted.push({ payment_pending: 5.004 });
    await sales.replaceOne({ _id: partlyPaid._id }, partlyPaid);
    assert.deepEqual(accepted, [], 'Do not present mismatched balances to the cashier');
    for (const change of [{ pending: 4 }, { customer_id: new ObjectId() }, { branch_id: new ObjectId() },
      { is_deleted: true }, { amount: 35 }, { type: 'in' }, { sale_total: 41 }]) {
      await ledger.replaceOne({ _id: entry._id }, { ...entry, ...change });
      assert.equal(await review(), null);
    }
    await ledger.replaceOne({ _id: entry._id }, entry);
    await ledger.insertOne({ ...entry, _id: new ObjectId(), sale_id: partlyPaid._id });
    assert.equal(await review(), null);
    assert.deepEqual(await registers.findOne(shift), original);
    assert.deepEqual(await sales.findOne({ _id: partlyPaid._id }), partlyPaid);
    await postRows();
    const confirmation = await read();
    assert.equal(confirmation.due, 40);
    const guard = await RegisterRepository.creditPosting(db, receipt, String(sessionId), 0, 40);
    assert.ok(guard);
    await registers.updateOne(shift, { $set: { 'register_sales.0.register_amount': 41 } });
    await assert.rejects(new RegisterRepository().beginParkedCheckout({
      registerId: String(sessionId), branchId: branch_id, licenseId: license, userId: user._id,
      deviceId: 'till-a', saleId: String(sale), sourceRegisterId: String(sessionId), postingGuard: guard,
      entry: { sales_id: sale, register_amount: 40, register_paymentmode: 'Cash' },
    }), /Check the open register/);
    assert.equal(await read(), null);
    assert.equal(await read({ confirmation }), null);
    assert.deepEqual((await registers.findOne(shift)).parked_checkout_locks || [], []);
    assert.equal((await sales.findOne({ _id: sale })).payment_status, 'Unpaid');
    await registers.updateOne(shift, { $set: { 'register_sales.0.register_amount': 40 } });
    for (const args of [{ userId: new ObjectId() }, { branchId: new ObjectId() },
      { session: { _id: new ObjectId() } }, { currency: 'EUR' },
      { confirmation: { ...confirmation, total: 41 } }]) assert.equal(await read(args), null);
    const duplicate = new ObjectId();
    await sales.insertOne({ ...receipt, _id: duplicate });
    assert.equal(await read(), null);
    await sales.deleteOne({ _id: duplicate });
    await sales.updateOne({ _id: sale }, { $set: { customer_name: 'Changed' } });
    assert.equal(await read({ confirmation }), null);
    assert.deepEqual((await registers.findOne(shift)).parked_checkout_locks || [], []);
    const current = await read();
    assert.equal(current.cashTender, true);
    for (const received of [null, '50', 39.99, 40.001, Infinity, Number.MAX_SAFE_INTEGER]) {
      assert.equal(await read({ confirmation: { ...current, received } }), null);
    }
    assert.deepEqual((await registers.findOne(shift)).parked_checkout_locks || [], []);
    const tender = { ...current, received: 50.25 };
    const both = await Promise.allSettled([read({ confirmation: tender }), read({ confirmation: tender })]);
    const collected = both.find(r => r.value?.total === 40)?.value;
    assert.equal(collected.received, 50.25);
    assert.equal(collected.change, 10.25);
    const settled = await sales.findOne({ _id: sale });
    assert.equal(settled.cash_received, 50.25);
    assert.equal(settled.change_due, 10.25);
    assert.deepEqual(settled.multi_payment, { Cash: 40 });
    assert.equal(both.filter(r => r.value?.total === 40).length, 1);
    assert.equal(await read({ confirmation: current }), null);
    const saved = await registers.findOne(shift);
    assert.equal(saved.register_sales.length, 1);
    assert.equal(saved.register_sales[0].register_paymentmode, 'Cash');
    assert.equal(saved.parked_checkout_locks.length, 0);
    assert.equal((await sales.findOne({ _id: sale })).payment_pending, 0);
  } finally {
    [BaseModel.license, BaseModel.currentBranch] = previous;
  }
});

// Two distinct cashier/device sessions sharing one authoritative branch database.
async function invoiceTills() {
  const { getRequestDeviceId } = require('../src/utils/device-id.util');
  const controller = require('../src/controllers/invoices.controller');
  const { branch_id, license, invoice, shift, sale } = await collectible();
  const customer_id = new ObjectId();
  await db.collection('customers').insertOne({ _id: customer_id, license, branch_id, balance: 0 });
  await db.collection('sales').updateOne({ _id: invoice.sale_id }, { $set: { customer_id } });
  await db.collection('invoices').updateOne({ _id: invoice._id }, { $set: { customer_id } });
  const first = await shift();
  const operator = (id, username) => ({
    _id: id, username, branch_id, license, usertype: 'cashier', activate: true,
    branch_access: [{ branch_id }], access: { sales: { read: true, write: true } },
  });
  const a = operator(first.current_user_id, 'Cashier A'), b = operator(new ObjectId(), 'Cashier B');
  const headers = user => ({ 'x-device-id': 'counter-' + user.username });
  const device = user => getRequestDeviceId({ headers: headers(user) });
  await db.collection('users').replaceOne({ _id: a._id }, a);
  await db.collection('users').insertOne(b);
  await db.collection('cashregister').updateOne({ _id: first._id }, { $set: { lock_device_id: device(a) } });
  const other = new ObjectId();
  await db.collection('branches').updateOne({ _id: branch_id }, { $push: { register: { register_id: other } } });
  const repository = new RegisterRepository({
    branchId: branch_id, licenseId: license, user: b, getCollection: async name => db.collection(name),
    getSelectFields: () => ({}),
  });
  const opened = await repository.registeraddInsert({
    register_Id: String(other), register_name: 'Second till', opening_float: '200', lock_device_id: device(b),
  });
  assert.equal(opened.status, true, opened.message);
  function counter(user, session) {
    const register_id = String(session);
    const call = async (action, body, overrides = {}) => {
      const req = { user: { ...user, ...overrides }, headers: headers(user), params: { id: String(invoice._id) }, query: {}, body };
      const res = { code: 200, status(n) { this.code = n; return this; }, json(value) { this.body = value; } };
      await controller[action](req, res);
      return { code: res.code, ...res.body };
    };
    return {
      register_id,
      pay: (request_id, extra = {}) => call('payment', { request_id, register_id, payment_revision: 0, method: 'Cash', amount: 15, ...extra }),
      check: (request_id, overrides = {}) => call('paymentStatus', { register_id, request_id }, overrides),
      classic: (action, body = {}) => call(action, body),
      async browse(query = {}, options = {}) {
        const scope = { branchId: branch_id, licenseId: license, userId: user._id };
        const res = { set() {}, json(data) { return data; }, sendStatus(code) { return code; } };
        return require('../src/helpers/counter-quotes').read(
          { expectedBranch: String(branch_id), expectedUser: String(user._id), ...query },
          res, scope, { write: true, buyers: true, zone: 'UTC', registerId: register_id,
            currencyCode: 'INR', digits: 2, ...options }, true, true
        );
      },
      shift: () => db.collection('cashregister').findOne({ _id: new ObjectId(register_id) }),
    };
  }
  async function state() {
    return {
      sale: await sale(),
      invoice: await db.collection('invoices').findOne({ _id: invoice._id }),
      ledger: await db.collection('transaction').find({ customer_id }).sort({ type: 1 }).toArray(),
      registers: await db.collection('cashregister').find().sort({ _id: 1 }).toArray(),
      customer: await db.collection('customers').findOne({ _id: customer_id }),
    };
  }
  return { a: counter(a, first._id), b: counter(b, opened.data), state };
}

async function oneCollection(state, register, key) {
  const { sale, invoice, ledger, registers, customer } = await state();
  assert.equal(customer.balance, 0);
  assert.equal(sale.wallet_amount, 15);
  assert.equal(ledger.find(row => row.type === 'out').pending, 35);
  assert.equal(registers.length, 2);
  assert.equal(sale.invoice_payment_pending, undefined);
  assert.equal(sale.payment_pending, 35);
  assert.deepEqual(sale.invoice_payment_receipts.map(row => [row.requestId, String(row.register_id), row.amount]), [[key, register, 15]]);
  assert.deepEqual(invoice.payments.map(row => [row.request_id, row.amount]), [[key, 15]]);
  assert.equal(invoice.balance, 35);
  assert.equal(invoice.payment_revision, 1);
  assert.deepEqual(ledger.map(row => [row.type, row.amount]), [['in', 15], ['out', 15]]);
  for (const drawer of registers) {
    assert.deepEqual((drawer.invoice_collections || []).map(row => [row.request_id, row.amount]),
      String(drawer._id) === register ? [[key, 15]] : []);
    assert.equal(drawer.invoice_payment_locks?.length || 0, 0);
  }
}

test('invoice collection on two tills accepts a reviewed balance once and refuses stale replay', async () => {
  const { a, b, state } = await invoiceTills();
  const replies = await Promise.all([a.pay('first-a'), b.pay('first-b')]);
  assert.equal(replies.filter(r => r.type === 'success').length, 1, JSON.stringify(replies));
  const [winner, other, key] = replies[0].type === 'success' ? [a, b, 'first-a'] : [b, a, 'first-b'];
  await oneCollection(state, winner.register_id, key);
  const before = await state();
  assert.equal((await winner.check(key)).data.amount, 15);
  assert.equal((await winner.pay(key)).data.already, true);
  assert.equal((await other.check(key)).code, 409);
  assert.equal((await other.pay('stale')).type, 'error');
  assert.equal((await winner.check(key, { branch_id: new ObjectId() })).code, 404);
  assert.equal((await winner.check(key, { license: new ObjectId() })).code, 404);
  assert.equal((await winner.check(key, { access: { sales: { read: true } } })).code, 403);
  assert.deepEqual(await state(), before);
});

test('invoice collection on two tills leaves an interrupted claim to its original status check', async () => {
  const { a, b, state } = await invoiceTills();
  const drawer = require('../src/services/invoice-register');
  const publish = drawer.publish;
  try {
    drawer.publish = async () => { throw Error('simulated interruption before drawer posting'); };
    assert.equal((await a.pay('interrupted')).code, 500);
  } finally {
    drawer.publish = publish;
  }
  const pending = await state();
  assert.equal(pending.sale.invoice_payment_pending, 'interrupted');
  assert.equal(pending.invoice.balance, 50);
  assert.equal((await b.check('interrupted')).code, 409);
  assert.equal((await b.pay('other')).type, 'error');
  assert.equal((await a.pay(undefined)).type, 'error');
  assert.equal((await b.pay('interrupted')).type, 'error');
  assert.equal((await b.pay(undefined, { register_id: undefined })).type, 'error');
  assert.equal((await b.pay('interrupted', { register_id: undefined })).type, 'error');
  const after = await state();
  assert.equal(after.sale.invoice_payment_pending, 'interrupted', 'another payment cannot finalize the first till');
  assert.deepEqual(after, pending);
  const checks = await Promise.all([a.check('interrupted'), a.check('interrupted')]);
  assert.deepEqual(checks.map(r => r.code), [200, 200]);
  await oneCollection(state, a.register_id, 'interrupted');

  // Only a fresh review on the other till may collect the remaining amount.
  const rest = { payment_revision: 1, amount: 35 };
  assert.equal((await b.pay('remainder', rest)).type, 'success');
  const settled = await state();
  assert.equal(settled.invoice.balance, 0);
  assert.equal(settled.invoice.payment_revision, 2);
  assert.equal(settled.sale.payment_pending, 0);
  assert.equal(settled.sale.wallet_amount, 50);
  assert.equal(settled.customer.balance, 0);
  assert.deepEqual(settled.invoice.payments.map(row => [row.request_id, row.amount]),
    [['interrupted', 15], ['remainder', 35]]);
  assert.deepEqual(settled.ledger.filter(row => row.type === 'in').map(row => row.amount).sort((x, y) => x - y), [15, 35]);
  assert.deepEqual(settled.ledger.filter(row => row.type === 'out').map(row => [row.amount, row.pending]), [[50, 0]]);
  for (const [till, key, amount] of [[a, 'interrupted', 15], [b, 'remainder', 35]]) {
    const drawer = await till.shift();
    assert.deepEqual(drawer.invoice_collections.map(row => [row.request_id, row.amount]), [[key, amount]]);
    assert.equal(drawer.invoice_payment_locks?.length || 0, 0);
    assert.equal((await till.check(key)).data.amount, amount);
  }
  assert.equal((await b.pay('remainder', rest)).type, 'success');
  assert.deepEqual(await state(), settled);
});


test('invoice collection reports a post-claim register conflict as unconfirmed, not a new collection', async () => {
  const { a, state } = await invoiceTills();
  const drawer = require('../src/services/invoice-register');
  const publish = drawer.publish;
  try {
    drawer.publish = async () => { throw Object.assign(Error('register posting interrupted'), { statusCode: 409 }); };
    const result = await a.pay('interrupted');
    assert.equal((await state()).sale.invoice_payment_pending, 'interrupted');
    const beforeCheck = await state();
    assert.equal((await a.check('interrupted')).code, 503);
    assert.deepEqual(await state(), beforeCheck);
    assert.equal(result.code, 503, '409 would discard the original recovery reference');
  } finally {
    drawer.publish = publish;
  }
  assert.equal((await a.check('interrupted')).code, 200);
  await oneCollection(state, a.register_id, 'interrupted');
});

test('invoice collection list flags a pending sale without exposing another till’s recovery details', async () => {
  const { a, b, state } = await invoiceTills();
  const { invoice } = await state();
  const id = String(invoice._id);
  await db.collection('invoices').updateOne({ _id: invoice._id }, {
    $set: { invoice_id: 'INV-01', items: [{ item_name: 'Tea', qty: 1, unit_price: 50, line_total: 50 }] },
  });
  const before = await a.browse({ id });
  const drawer = require('../src/services/invoice-register'), publish = drawer.publish;
  try {
    drawer.publish = async () => { throw Error('synthetic interruption'); };
    assert.equal((await a.pay('pending-on-first')).code, 500);
  } finally {
    drawer.publish = publish;
  }
  const frozen = await state();
  for (const till of [a, b]) {
    const list = await till.browse();
    assert.equal(list.rows.find(row => row.id === id)?.status, 'collecting');
    assert.ok(!JSON.stringify(list).includes('pending-on-first'));
  }
  const original = await a.browse({ id });
  assert.equal(original.check.request_id, 'pending-on-first');
  assert.equal(original.previewRevision, undefined);
  assert.ok(before.previewRevision);
  assert.equal(await b.browse({ id, previewRevision: before.previewRevision }), 409);
  for (const options of [{}, { write: false, buyers: false }]) {
    const other = await b.browse({ id }, options);
    assert.deepEqual(other.check, { blocked: true });
    assert.ok(!JSON.stringify(other).includes('pending-on-first'));
    assert.equal(other.previewRevision, undefined);
  }
  assert.deepEqual(await state(), frozen);
  assert.equal((await a.check('pending-on-first')).code, 200);
  const row = (await b.browse()).rows.find(item => item.id === id);
  assert.equal(row.status, 'partial');
  assert.equal(row.balance, 35);
});

test('invoice collection list batches exact scoped sale links and never reads draft claims', async () => {
  const { pendingIds } = require('../src/helpers/counter-invoice-payments');
  const { invoice } = await collectible();
  const { branch_id, license } = invoice;
  const docs = Array.from({ length: 80 }, () => ({
    _id: new ObjectId(), status: 'partial', sale_id: new ObjectId(),
  }));
  docs[4].status = 'draft';
  docs[5].status = 'cancelled';
  const sales = docs.map((doc, i) => ({
    _id: doc.sale_id, branch_id, license, source_invoice_id: doc._id,
    invoice_payment_pending: i < 8 ? 'pending' : null,
  }));
  sales[0].branch_id = new ObjectId();
  sales[1].license = new ObjectId();
  sales[2].source_invoice_id = docs[7]._id;
  delete sales[3].source_invoice_id;
  sales[6].source_invoice_id = String(docs[6]._id);
  await db.collection('sales').insertMany(sales);
  const scope = { branchId: branch_id, licenseId: license };
  assert.deepEqual(await pendingIds(docs, scope), new Set([3, 6, 7].map(i => String(docs[i]._id))));
  assert.deepEqual(await pendingIds([], scope), new Set());
});

test('invoice collection Classic marks pending bills and prevents premature refresh or sharing', async () => {
  const { a, b, state } = await invoiceTills();
  const id = String((await state()).invoice._id);
  const drawer = require('../src/services/invoice-register'), publish = drawer.publish;
  try {
    drawer.publish = async () => { throw Error('interrupted drawer'); };
    assert.equal((await a.pay('cashier-a-pending')).code, 500);
  } finally { drawer.publish = publish; }
  const before = await state();
  const detail = await b.classic('getById');
  assert.equal(detail.code, 200);
  assert.equal(detail.data.payment_confirmation_pending, true);
  const list = await b.classic('list');
  assert.equal(list.data.find(row => String(row._id) === id).payment_confirmation_pending, true);
  assert.ok(!JSON.stringify([detail,list]).includes('cashier-a-pending'));
  assert.equal((await b.classic('transition',{action:'sync'})).code,409);
  // Empty body ensures this negative control cannot upload a file.
  assert.equal((await b.classic('share')).code,409);
  assert.deepEqual(await state(),before);
  assert.equal((await a.check('cashier-a-pending')).code,200);
  const refreshed = (await b.classic('getById')).data;
  assert.equal(refreshed.payment_confirmation_pending,undefined);
  assert.equal(refreshed.balance,35);
  assert.equal((await b.classic('transition',{action:'sync'})).code,200);
  await oneCollection(state,a.register_id,'cashier-a-pending');
});

test('invoice collection on a separate database cannot replay an imported sale during issuer recovery', async () => {
  const { runWithTenant } = require('../src/db/tenant-context');
  const policy = require('../src/sync/collections.json');
  const { a, b, state } = await invoiceTills();
  const { invoice } = await state();
  const id = String(invoice._id);
  await db.collection('invoices').updateOne({ _id: invoice._id }, {
    $set: { invoice_id: 'INV-01', items: [{ item_name: 'Tea', qty: 1, unit_price: 50, line_total: 50 }] },
  });
  const request = 'issuer-interrupted-receipt';
  const drawer = require('../src/services/invoice-register'), publish = drawer.publish;
  try {
    drawer.publish = async () => { throw Error('interrupted before drawer posting'); };
    assert.equal((await a.pay(request)).code, 500);
  } finally { drawer.publish = publish; }
  const interrupted = await state();
  assert.equal(interrupted.sale.invoice_payment_pending, request);
  assert.ok(policy.local_only.invoices);
  assert.equal(policy.synced.invoices, undefined);
  // Simulate branch snapshots only. Even the full pending sale must not authorize collection.
  const peerName = 'receipt_peer_' + new ObjectId();
  const peer = client.db(peerName);
  const collections = ['branches', 'users', 'customers', 'sales', 'cashregister'];
  for (const name of collections) {
    assert.ok(policy.synced[name]);
    await peer.collection(name).insertMany(await db.collection(name).find().toArray());
  }
  async function snapshot(remote) {
    return Promise.all([...collections, 'transaction', 'invoices'].map(name =>
      remote.collection(name).find().sort({ _id: 1 }).toArray()
    ));
  }
  async function cannotCollect() {
    const remote = await MongoClient.connect(mongo.getUri());
    try {
      const copy = remote.db(peerName);
      const before = await snapshot(copy);
      await runWithTenant({ db: copy }, async () => {
        assert.equal((await BaseModel.getDb()).databaseName, peerName);
        assert.equal((await b.classic('getById')).code, 404);
        assert.equal(await b.browse({ id }), 404);
        assert.equal((await a.check(request)).code, 404);
        assert.equal((await b.pay('peer-new-payment')).code, 404);
        assert.equal((await a.pay(request)).code, 404);
      });
      assert.deepEqual(await snapshot(copy), before);
    } finally { await remote.close(); }
  }
  await cannotCollect();
  assert.deepEqual(await state(), interrupted);
  const reconnect = await MongoClient.connect(mongo.getUri());
  try {
    await runWithTenant({ db: reconnect.db(db.databaseName) }, async () => {
      assert.equal((await b.browse({ id })).check.blocked, true);
      assert.equal((await a.check(request)).code, 200);
      assert.equal((await a.check(request)).code, 200);
    });
  } finally { await reconnect.close(); }
  await oneCollection(state, a.register_id, request);
  const paid = await state();
  await peer.collection('sales').replaceOne({ _id: invoice.sale_id }, paid.sale);
  await cannotCollect();
  assert.deepEqual(await state(), paid);
});

test('invoice collection with incomplete item data offers only recovery and refuses a document preview', async () => {
  const { a, b, state } = await invoiceTills();
  const { invoice } = await state();
  const id = String(invoice._id);
  const drawer = require('../src/services/invoice-register'), publish = drawer.publish;
  try {
    drawer.publish = async () => { throw Error('interrupted drawer'); };
    assert.equal((await a.pay('pending-missing-lines')).code, 500);
  } finally { drawer.publish = publish; }
  for (const fields of [{}, { items: [] }, { items: [null] }, { items: [{ qty: 1 }], charges: [null] }]) {
    await db.collection('invoices').updateOne({ _id: invoice._id }, { $set: fields });
    const before = await state();
    const recovery = await a.browse({ id });
    assert.equal(recovery.check.request_id, 'pending-missing-lines');
    assert.equal(recovery.previewRevision, undefined);
    assert.equal(recovery.collectible, undefined);
    assert.deepEqual(recovery.items, []);
    assert.equal(await a.browse({ id, previewRevision: '0'.repeat(64) }), 409);
    assert.deepEqual((await a.browse({ id }, { write: false, buyers: false })).check, { blocked: true });
    assert.deepEqual((await b.browse({ id })).check, { blocked: true });
    assert.deepEqual(await state(), before);
  }
  assert.equal((await a.check('pending-missing-lines')).code, 200);
  await oneCollection(state, a.register_id, 'pending-missing-lines');
  assert.equal(await a.browse({ id }), 409);
});

test('invoice collection recovers after a cold process restart between drawer posting and ledger update', async () => {
  const { spawn } = require('node:child_process');
  const { a, b, state } = await invoiceTills();
  const { invoice } = await state();
  await db.collection('invoices').updateOne({ _id: invoice._id }, {
    $set: { invoice_id: 'INV-01', items: [{ item_name: 'Tea', qty: 1, unit_price: 50, line_total: 50 }] },
  });
  async function run(till, mode) {
    const worker = spawn(process.execPath, [require.resolve('./fixtures/invoice-restart.cjs')], {
      windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'],
    });
    let errors = '';
    worker.stderr.on('data', chunk => { errors += chunk; });
    const closed = require('node:events').once(worker, 'close');
    worker.stdin.end(JSON.stringify({
      uri: mongo.getUri(), database: db.databaseName, register_id: till.register_id, id: String(invoice._id), mode,
    }));
    const [code] = await closed;
    assert.equal(code, mode === 'interrupt' ? 73 : 0, errors);
  }
  await run(a, 'interrupt');
  const pending = await state();
  assert.equal(pending.sale.invoice_payment_pending, 'cold-restart-cash');
  assert.equal(pending.invoice.balance, 50);
  assert.equal(pending.ledger.length, 0);
  assert.deepEqual((await a.shift()).invoice_collections.map(row => row.amount), [15]);
  await run(b, 'other');
  assert.deepEqual(await state(), pending);
  await run(a, 'recover');
  await oneCollection(state, a.register_id, 'cold-restart-cash');
  const confirmed = await state();
  assert.equal((await a.check('cold-restart-cash')).code, 200);
  assert.deepEqual(await state(), confirmed);
});
