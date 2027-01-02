'use strict';
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const BaseModel = require('../src/models/base.model');
const { createBusinessAccess } = require('../src/services/business-access');
const { readRegisterClose } = require('../src/services/business-register-close');
const { prepareDesktopRegisterSummary } = require('../src/services/business-register-summary');
let mongo, client, db, RegisterRepository;
before(async () => {
  mongo = await MongoMemoryServer.create({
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
  assert.deepEqual(await rows.findOne(key), before);
});
