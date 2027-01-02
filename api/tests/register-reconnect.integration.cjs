'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { MongoMemoryServer, MongoMemoryReplSet } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
// Explicit checkout dependency: this exercises the shipped agent and Gateway,
// rather than a test implementation of their document transport.
const root = process.env.POSNIC_BUSINESS_TEST_GATEWAY_ROOT;
assert.ok(root, 'Set POSNIC_BUSINESS_TEST_GATEWAY_ROOT to the Gateway checkout');
const express = require(path.join(root, 'apps/sync-gateway/node_modules/express'));
const { MongoClient: SyncMongoClient } = require(
  path.join(root, 'apps/sync-agent/node_modules/mongodb')
);
const { createSyncRouter } = require(path.join(root, 'apps/sync-gateway/src/routes/sync'));
const { pushCollection, pushUndated, pullCollection } = require(
  path.join(root, 'apps/sync-agent/src/sync')
);
const { SyncState } = require(path.join(root, 'apps/sync-agent/src/state'));
let mongo, client, syncClient, server, source, syncSource, destination, cloud, gatewayUrl;
const branchId = new ObjectId();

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
  syncClient = await SyncMongoClient.connect(mongo.getUri());
  source = client.db('register_source');
  const BaseModel = require('../src/models/base.model');
  BaseModel.mongoClient = client;
  BaseModel.database = source;
  syncSource = syncClient.db('register_source');
  destination = syncClient.db('register_destination');
  cloud = client.db('register_cloud');
  await cloud.collection('branches').insertOne({ _id: branchId });
  const app = express();
  app.use(express.json({ limit: '25mb' }));
  // Identity is injected only in this transport fixture; deployment auth is
  // covered separately by the Gateway's device authentication tests.
  app.use((req, res, next) => {
    req.device = {
      deviceId: req.headers.authorization === 'Bearer source' ? 'source' : 'destination',
      tenantDb: cloud.databaseName,
      branches: [String(branchId)],
    };
    next();
  });
  app.use('/v1/sync', createSyncRouter(syncClient));
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  gatewayUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  const BaseModel = require('../src/models/base.model');
  BaseModel.database = null;
  BaseModel.mongoClient = null;
  await client?.close();
  await syncClient?.close();
  await mongo?.stop();
});

test('a shift synced before disconnection publishes its offline journal and close once', async () => {
  const Register = require('../src/repositories/register.repository');
  const license = new ObjectId(),
    user = new ObjectId();
  await source
    .collection('users')
    .insertOne({ _id: user, license, activate: true, usertype: 'cashier' });
  await source.collection('branches').insertOne({ _id: branchId, license, currency: 'INR' });
  const repo = new Register({
    branchId,
    licenseId: license,
    user: { _id: user, usertype: 'cashier' },
    getCollection: (name) => source.collection(name),
  });
  const open = {
    register_Id: String(new ObjectId()),
    register_name: 'Reconnect',
    lock_device_id: 'one',
    opening_float: 100,
  };
  const opened = await repo.registeraddInsert(open);
  assert.equal(opened.status, true);
  const key = { _id: new ObjectId(opened.data) };
  const collection = 'cashregister';
  const sourceConfig = { gatewayUrl, deviceToken: 'source' };
  const destinationConfig = { gatewayUrl, deviceToken: 'destination' };
  const push = async () => {
    const state = new SyncState(syncSource);
    return (
      (await pushCollection(syncSource, state, sourceConfig, collection)) +
      (await pushUndated(syncSource, state, sourceConfig, collection))
    );
  };
  const pull = () =>
    pullCollection(destination, new SyncState(destination), destinationConfig, collection);
  assert.equal(await push(), 1);
  assert.equal(await pull(), 1);
  const remote = () => client.db('register_destination').collection(collection).findOne(key);
  assert.equal((await remote()).register_status, 'Opened');

  // Neither the agent nor the Gateway is contacted during the local writes.
  const sale = new ObjectId();
  const checkout = await repo.reserveCheckout({
    registerId: opened.data,
    branchId,
    licenseId: license,
    userId: user,
    deviceId: 'one',
    sale,
    entry: { register_amount: 42, register_paymentmode: 'Cash' },
  });
  assert.ok(checkout);
  await source.collection('sales').insertOne({
    _id: sale,
    license,
    branch_id: branchId,
    sales_id: 'R1',
    cashregister_id: opened.data,
    sales_total: 42,
    payment_mode: 'Cash',
    updated_date: new Date(),
  });
  assert.equal((await checkout.finish('R1')).matchedCount, 1);
  assert.equal((await checkout.finish('R1')).matchedCount, 0);
  const control = { cash_register_id: opened.data, lock_device_id: 'one' };
  const move = { ...control, movement_id: 'reconnect-payin', in_amount: 5 };
  const attempts = await Promise.all([
    repo.registerInOutDetail(move),
    repo.registerInOutDetail(move),
  ]);
  assert.ok(attempts.every((result) => result.status));
  assert.equal(attempts.filter((result) => result.duplicate).length, 1);
  assert.equal((await repo.registerInOutDetail({ ...move, in_amount: 6 })).statusCode, 409);
  const wrongTill = await repo.registerCountedAmount({
    register_row_Id: opened.data,
    payment_Type: 'Cash',
    countedAmount: 999,
    lock_device_id: 'two',
  });
  assert.equal(wrongTill.statusCode, 409);
  assert.equal((await repo.registerInOutDetail(move)).duplicate, true);
  assert.equal(
    (
      await repo.registerCountedAmount({
        register_row_Id: opened.data,
        payment_Type: 'Cash',
        countedAmount: 146,
        lock_device_id: 'one',
      })
    ).status,
    true
  );
  const close = await repo.registercloseUpdate({ ...control, closing_reason: 'Count checked' });
  assert.equal(close.data.closing_expected, 147);
  assert.equal((await remote()).register_status, 'Opened');
  const interrupted = new SyncState(syncSource);
  interrupted.setPushSince = async () => {
    throw Error('Stopped before checkpoint');
  };
  await assert.rejects(
    pushCollection(syncSource, interrupted, sourceConfig, collection),
    /Stopped before checkpoint/
  );
  assert.equal((await cloud.collection(collection).findOne(key)).register_status, 'Closed');
  assert.equal(await push(), 1, 'the previously synced register must leave the offline till');
  assert.equal(await pull(), 1);
  assert.equal(
    await pushCollection(syncSource, new SyncState(syncSource), sourceConfig, 'sales'),
    1
  );
  assert.equal(
    await pullCollection(destination, new SyncState(destination), destinationConfig, 'sales'),
    1
  );
  assert.equal(
    await pushCollection(syncSource, new SyncState(syncSource), sourceConfig, 'sales'),
    0
  );
  assert.equal(
    await client
      .db('register_destination')
      .collection('sales')
      .countDocuments({ cashregister_id: opened.data }),
    1
  );
  const saved = await remote();
  assert.equal(saved.register_status, 'Closed');
  assert.equal(saved.closing_expected, 147);
  assert.equal(saved.closing_counted, 146);
  assert.equal(saved.over_short, -1);
  assert.equal(saved.register_sales.length, 1);
  assert.equal(saved.cashInOutDetail.length, 1);
  assert.equal(String(saved.register_sales[0].sales_id), String(sale));
  assert.equal(await push(), 0);
  assert.equal(await pull(), 0);
  assert.equal(
    await pushCollection(destination, new SyncState(destination), destinationConfig, collection),
    0
  );
  // Upgrade a legacy shift that already passed the agent's undated cursor.
  const legacy = await repo.registeraddInsert(open);
  assert.equal(legacy.status, true);
  assert.notEqual(legacy.data, opened.data);
  const next = { _id: new ObjectId(legacy.data) };
  await source.collection(collection).updateOne(next, { $unset: { updated_date: '' } });
  assert.equal(await push(), 1);
  assert.equal(await pull(), 1);
  const readNew = () => client.db('register_destination').collection(collection).findOne(next);
  assert.equal((await readNew()).opening_float, 100);
  const sendChange = async () => {
    assert.equal(await push(), 1);
    assert.equal(await pull(), 1);
    assert.equal(await push(), 0);
    return readNew();
  };
  const resumed = await repo.registeraddInsert({
    ...open,
    opening_float: 700,
    lock_device_id: 'two',
    resume_session_id: legacy.data,
  });
  assert.equal(resumed.data, legacy.data);
  const moved = await sendChange();
  assert.equal(moved.opening_float, 100);
  assert.equal(moved.lock_device_id, 'two');
  assert.equal(moved.device_transfers.length, 1);
  const repeat = await repo.registeraddInsert({
    ...open,
    lock_device_id: 'two',
    resume_session_id: legacy.data,
  });
  assert.equal(repeat.data, legacy.data);
  assert.equal(await push(), 0);
  const splitSale = new ObjectId();
  const payment = await repo.reserveCheckout({
    registerId: legacy.data,
    branchId,
    licenseId: license,
    userId: user,
    deviceId: 'two',
    sale: splitSale,
    entry: {
      register_amount: 40,
      register_paymentmode: 'Cash, Card',
      multi_payment: { Cash: 10, Card: 30 },
    },
  });
  assert.ok(payment);
  assert.equal((await sendChange()).checkout_locks.length, 1);
  await source.collection('sales').insertOne({
    _id: splitSale,
    license,
    branch_id: branchId,
    sales_id: 'R2',
    cashregister_id: legacy.data,
    sales_total: 40,
    payment_mode: 'Cash, Card',
    multi_payment: { Cash: 10, Card: 30 },
    updated_date: new Date(),
  });
  assert.equal((await payment.finish('R2')).matchedCount, 1);
  assert.equal(
    await pushCollection(syncSource, new SyncState(syncSource), sourceConfig, 'sales'),
    1
  );
  assert.equal(
    await pullCollection(destination, new SyncState(destination), destinationConfig, 'sales'),
    1
  );
  assert.equal(
    await client
      .db('register_destination')
      .collection('sales')
      .countDocuments({ cashregister_id: legacy.data }),
    1
  );
  const posted = await sendChange();
  assert.equal(posted.checkout_locks.length, 0);
  assert.deepEqual(posted.register_sales[0].multi_payment, { Cash: 10, Card: 30 });
  // A drawer reservation can sync before the invoice writer returns. Only the
  // originating till can retire it, and only after the writer loses its token.
  const { reserveRefund, recoverRefund } = require('../src/services/business-return-register');
  const sales = source.collection('sales');
  const registers = source.collection(collection);
  const token = new ObjectId().toHexString();
  await sales.updateOne({ _id: splitSale }, { $set: { return_refund_lock: { token } } });
  const invoice = await sales.findOne({ _id: splitSale });
  await reserveRefund(source, {
    id: legacy.data,
    actor: user,
    device: 'two',
    invoice,
    lockToken: token,
    returnObjId: new ObjectId(),
    returnId: new ObjectId(),
    amount: 5,
    digits: 2,
    at: new Date(),
  });
  const pendingReplica = await sendChange();
  assert.equal(pendingReplica.refund_locks.length, 1);
  const held = await registers.findOne(next);
  const pending = held.refund_locks[0];
  const recover = () => recoverRefund({ registers, sales }, held, pending, user, 'Reconnect');
  assert.equal(await recover(), false);
  await sales.updateOne({ _id: splitSale }, { $unset: { return_refund_lock: '' } });
  const peer = client.db('register_destination');
  assert.equal(
    await recoverRefund(
      { registers: peer.collection(collection), sales: peer.collection('sales') },
      pendingReplica,
      pendingReplica.refund_locks[0],
      user,
      'Reconnect'
    ),
    false
  );
  assert.deepEqual(await readNew(), pendingReplica);
  assert.equal(await recover(), true);
  assert.equal(await recover(), false);
  const reconciled = await sendChange();
  assert.equal(reconciled.refund_locks.length, 0);
  assert.equal(reconciled.refund_cancellations.length, 1);
  assert.equal(reconciled.refund_cancellations[0].outcome, 'invoice_not_written');
  assert.equal(reconciled.refund_postings?.length || 0, 0);
  assert.deepEqual(reconciled.register_sales, posted.register_sales);
  const control2 = { cash_register_id: legacy.data, lock_device_id: 'two' };
  const deposit = { ...control2, movement_id: 'legacy-deposit', in_amount: 5 };
  assert.equal((await repo.registerInOutDetail(deposit)).status, true);
  assert.equal((await sendChange()).cashInOutDetail.length, 1);
  assert.equal((await repo.registerInOutDetail(deposit)).duplicate, true);
  assert.equal(await push(), 0);
  assert.equal(
    (
      await repo.registerCountedAmount({
        register_row_Id: legacy.data,
        payment_Type: 'Cash',
        countedAmount: 115,
        lock_device_id: 'two',
      })
    ).status,
    true
  );
  assert.equal((await sendChange()).countedAmount[0].value, 115);
  assert.equal((await repo.registercloseUpdate(control2)).status, true);
  const finalized = await sendChange();
  assert.equal(finalized.register_status, 'Closed');
  assert.equal(finalized.closing_expected, 115);
  assert.equal(finalized.over_short, 0);
  assert.deepEqual(await remote(), saved);

  // A device isolated before the close must retain its own unsent cash,
  // without reopening the authoritative shift in either direction.
  const third = await repo.registeraddInsert(open);
  assert.equal(third.status, true);
  assert.equal(await push(), 1);
  assert.equal(await pull(), 1);
  const edge = client.db('register_destination');
  await edge
    .collection('users')
    .insertOne({ _id: user, license, activate: true, usertype: 'cashier' });
  await edge.collection('branches').insertOne({ _id: branchId, license, currency: 'INR' });
  const other = new Register({
    branchId,
    licenseId: license,
    user: { _id: user, usertype: 'cashier' },
    getCollection: (n) => edge.collection(n),
  });
  const thirdId = { _id: new ObjectId(third.data) };
  // An imported shift is read-only, even if its source still looks open.
  const imported = await edge.collection(collection).findOne(thirdId);
  assert.ok(imported._syncMeta.src);
  const resume = { ...open, lock_device_id: 'two', resume_session_id: third.data };
  assert.equal((await other.registeraddInsert(resume)).statusCode, 409);
  assert.deepEqual(await edge.collection(collection).findOne(thirdId), imported);

  // A restored backup of the original local till can have legitimate unsent
  // writes. Exercise that fork separately without changing the replica marker.
  const offline = client.db('register_offline');
  const offlineSync = syncClient.db(offline.databaseName);
  await offline
    .collection('users')
    .insertOne({ _id: user, license, activate: true, usertype: 'cashier' });
  await offline.collection('branches').insertOne({ _id: branchId, license, currency: 'INR' });
  await offline
    .collection(collection)
    .insertOne(await source.collection(collection).findOne(thirdId));
  const restored = new Register({
    branchId,
    licenseId: license,
    user: { _id: user, usertype: 'cashier' },
    getCollection: (n) => offline.collection(n),
  });
  const control3 = { cash_register_id: third.data, lock_device_id: 'one' };
  assert.equal((await repo.registercloseUpdate(control3)).status, true);
  assert.equal(await push(), 1);
  const frozen = await cloud.collection(collection).findOne(thirdId);
  assert.equal(frozen.register_status, 'Closed');
  assert.equal((await restored.registeraddInsert(resume)).status, true);
  assert.equal(
    (
      await restored.registerInOutDetail({
        ...control3,
        lock_device_id: 'two',
        movement_id: 'offline-2-credit',
        in_amount: 5,
      })
    ).status,
    true
  );
  const unsent = await offline.collection(collection).findOne(thirdId);
  assert.equal(unsent.cashInOutDetail.length, 1);
  await assert.rejects(
    pushCollection(offlineSync, new SyncState(offlineSync), destinationConfig, collection),
    (e) => e.status === 409
  );
  await assert.rejects(
    pullCollection(offlineSync, new SyncState(offlineSync), destinationConfig, collection),
    { code: 'REGISTER_SYNC_CONFLICT' }
  );
  assert.deepEqual(await offline.collection(collection).findOne(thirdId), unsent);
  assert.deepEqual(await cloud.collection(collection).findOne(thirdId), frozen);
  assert.equal(await pull(), 1);
  assert.equal((await edge.collection(collection).findOne(thirdId)).register_status, 'Closed');
});

test('local parked stock or a late register hold prevents desktop retirement', async (t) => {
  const fs = require('node:fs');
  const { randomUUID } = require('node:crypto');
  const { runRegisterSync } = require(path.join(root, 'apps/sync-agent/src/register-sync'));
  const { check } = require(path.join(root, 'apps/sync-agent/src/retirement-check'));
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'posnic-late-hold-'));
  const tenantDb = 'posnic_t_retire_training';
  const deviceId = 'training';
  const revision = 2;
  const config = {
    deviceId,
    managedRevision: revision,
    replica: { tenantDb, deviceId, revision, offline: ['one'] },
  };
  const identity = path.join(dir, 'identity');
  const vars = {
    POSNIC_MANAGED_PROFILE: identity,
    POSNIC_RETIREMENT_DB: tenantDb,
    POSNIC_RETIRE_LOCK_DB: tenantDb,
  };
  const prior = Object.keys(vars).map((key) => [key, process.env[key]]);
  t.after(() => {
    for (const [key, value] of prior) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    for (const name of ['identity', 'retired-v1.lock'])
      fs.rmSync(path.join(dir, name), { force: true });
    fs.rmdirSync(dir);
  });
  Object.assign(process.env, vars);
  fs.writeFileSync(
    identity,
    JSON.stringify({
      managed: true,
      tenantDb,
      deviceId,
      devicePolicy: { mode: 'selected', revision },
    })
  );
  const gate = require('../../src/retirement-gate')(dir);
  const local = client.db('late_register_hold');
  const agent = syncClient.db('late_register_hold');
  const state = new SyncState(agent);
  await state.setStatus({
    initialSyncComplete: true,
    replicaReady: { deviceId, revision, branches: ['one'] },
  });
  // A replica can see another till's held cart. Only the reserving writer
  // owns the local stock receipt and must remain available to settle it.
  const held = { _id: new ObjectId(), sale_process: 'Hold', parked_stock_local: true };
  await local.collection('sales').insertOne(held);
  const ticket = { deviceId, revision, expiresAt: Date.now() + 60000, id: randomUUID() };
  let backups = 0;
  const retire = (phase) =>
    gate.command(
      { ...ticket, phase },
      () => true,
      async () => {
        backups++;
        return { success: true, verifiedAtCreation: true };
      },
      local
    );
  assert.equal(await retire('hold'), 'held');
  assert.equal(await retire('backup'), 'verified');
  await require('../src/services/parked-stock').record(
    local,
    held._id,
    { branch_id: branchId, license: 'training' },
    new Map([['line', { itemId: new ObjectId(), quantity: 2 }]])
  );
  const readReservations = async () => {
    let result;
    await check(agent, config, ticket, async () => 0, (reply) => {
      result = reply.counts;
    });
    assert.ok(result);
    return result.parkedSales;
  };
  // Older agents report four counts. The desktop gate must protect both versions.
  const heldCount = await readReservations();
  if (heldCount !== undefined) assert.equal(heldCount, 1);
  assert.equal(await retire('commit'), 'blocked');
  assert.equal(fs.existsSync(path.join(dir, 'retired-v1.lock')), false);
  assert.equal(await retire('hold'), 'held');
  assert.equal(await retire('backup'), 'blocked');
  assert.equal(backups, 1);
  assert.ok(await local.collection('_local_parked_stock').findOne({ _id: held._id }));
  await local.collection('sales').updateOne(
    { _id: held._id },
    { $set: { sale_process: 'Add', payment_status: 'Paid' } }
  );

  for (const code of ['REGISTER_RECEIVER_INCOMPATIBLE', 'REGISTER_SYNC_CONFLICT', null]) {
    const task = { deviceId, revision, expiresAt: Date.now() + 60000, id: randomUUID() };
    const command = (phase) =>
      gate.command(
        { ...task, phase },
        () => true,
        async () => ({ success: true, verifiedAtCreation: true }),
        local
      );
    assert.equal(await command('hold'), 'held');
    assert.equal(await command('backup'), 'verified');
    const observations = [];
    await check(
      agent,
      config,
      task,
      async () => 0,
      (result) => observations.push(result.counts)
    );
    const expected = { rows: 0, markers: 0, openShifts: 0, replyQueues: 0 };
    if (heldCount !== undefined) expected.parkedSales = 0;
    assert.deepEqual(observations, [expected]);
    if (!code) {
      assert.equal(await command('commit'), 'locked');
      break;
    }
    await runRegisterSync(state, async () => {
      throw Object.assign(new Error('training'), { code });
    });
    assert.equal(await command('commit'), 'blocked');
    assert.equal(fs.existsSync(path.join(dir, 'retired-v1.lock')), false);
    assert.ok((await state.getStatus()).registerConflict);
    await runRegisterSync(state, async () => {});
    await state.setStatus({ failureKind: null });
  }
});
