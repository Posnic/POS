'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { randomUUID } = require('node:crypto');
const { owner } = require('../src/services/owner');
const { ensureCloudReportingIndexes } = require('../src/services/business-cloud-reports');
test('owner golden day, separation, journal, replay and concurrent dispatch', async (t) => {
  const rs = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  t.after(() => rs.stop());
  const client = await MongoClient.connect(rs.getUri());
  t.after(() => client.close());
  require('../src/models/base.model').mongoClient = client;
  const db = client.db('owner_test'),
    license = new ObjectId();
  const branches = ['North', 'South', 'Central'].map((branch_name) => ({
    _id: new ObjectId(),
    license,
    branch_name,
    stock_management_log: true,
  }));
  const [from, to, central] = branches.map((b) => String(b._id));
  const users = ['requester', 'approver'].map((username) => ({
    _id: new ObjectId(),
    username,
    license,
    activate: true,
    usertype: 'admin',
    access: { item: { read: true, write: true } },
    branch_access: branches.map((b) => ({ branch_id: b._id })),
  }));
  await db.collection('users').insertMany(users);
  await db.collection('branches').insertMany(branches);
  const context = {
    businessId: String(license),
    branches: branches.map((b) => ({
      id: String(b._id),
      name: b.branch_name,
      timezone: 'Europe/London',
      currency: 'GBP',
      currencyDigits: 2,
    })),
    capabilities: ['overview.read', 'stock.read', 'tenders.read'],
  };
  await db.collection('owner_grants').insertMany(
    users.flatMap((user) =>
      context.branches.map((b) => ({
        userId: user._id,
        license,
        verified: true,
        expiresAt: new Date(Date.now() + 600000),
        branchId: b.id,
        currency: 'GBP',
        companyId: b.id === central ? 'B' : 'A',
        singleWriter: true,
        actions: [
          'summary',
          'report',
          'cash',
          'stock',
          'transfers',
          'request',
          'approve',
          'dispatch',
          'receive',
          'cancel',
          'cost',
          'hold',
          'writeoff',
        ],
      }))
    )
  );
  const call = (action, body = {}, i = 0) =>
    owner(db, { user: users[i], session: { authenticatedAt: new Date() } }, context, action, body);
  await ensureCloudReportingIndexes(db);
  const date = new Date(),
    businessDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/London' }).format(date);
  const sales = branches.map((b, i) => ({
    license,
    branch_id: b._id,
    date,
    sales_total: [90, 40, 30][i],
    sale_process: 'Add',
    payment_status: 'Paid',
  }));
  sales.push({
    ...sales[0],
    date: new Date(+date - 86400000),
    items_return_total: 20,
    items_return: [
      { returnArray: { returnObjId: new ObjectId(), returnDate: date, itemsTotalAmount: 20 } },
    ],
  });
  await db.collection('sales').insertMany(sales);
  await db.collection('cashregister').insertOne({
    license,
    branch_id: branches[0]._id,
    register_name: 'North 1',
    register_status: 'Closed',
    register_closedate: date,
    closing_expected: 120,
    closing_counted: 117,
  });
  const { rows } = await call('summary', { businessDate });
  assert.equal(
    rows.reduce((n, b) => n + b.netMinor, 0),
    14000
  );
  assert.equal(
    rows.filter((b) => b.companyId === 'A').reduce((n, b) => n + b.netMinor, 0),
    11000
  );
  assert.equal(rows.find((b) => b.name === 'North').cashVarianceMinor, -300);
  assert.equal((await call('report', { branchId: from, businessDate })).companyId, 'A');
  const items = branches.slice(0, 2).map((b, i) => ({
    _id: new ObjectId(),
    license,
    branch_id: b._id,
    itemid: 'TEA',
    name: 'Tea',
    unit: 'ea',
    available_quantity: i ? 3 : 20,
    track_inventory: true,
  }));
  await db.collection('items').insertMany(items);
  await db.collection('owner_variants').insertOne({
    license,
    sku: 'TEA',
    unit: 'ea',
    companyId: 'A',
    simple: true,
    currency: 'GBP',
    costMinor: 200,
    items: items.map((p) => p._id),
  });
  const post = (action, data, i) => call(action, { operationId: randomUUID(), ...data }, i);
  const draft = (quantity) => ({
    version: 0,
    from,
    to,
    lines: [{ sku: 'TEA', quantity }],
    reason: 'restock',
  });
  await assert.rejects(post('request', { ...draft(1), to: central }), { status: 403 });
  const prepare = async (quantity) => {
    const { id } = await post('request', draft(quantity));
    await assert.rejects(post('approve', { id, version: 1 }), { status: 403 });
    await post('approve', { id, version: 1 }, 1);
    return id;
  };
  const balances = async () =>
    Promise.all(
      items.map(
        async (p) => (await db.collection('items').findOne({ _id: p._id })).available_quantity
      )
    );
  const id = await prepare(6);
  await post('dispatch', { id, version: 2 });
  assert.deepEqual(await balances(), [14, 3]);
  await db.collection('items').updateOne({ _id: items[1]._id }, { $set: { name: 'Tea renamed' } });
  await db.collection('owner_variants').updateOne({ license }, { $set: { costMinor: 300 } });
  const receipt = {
    id,
    version: 3,
    operationId: randomUUID(),
    lines: [{ sku: 'TEA', quantity: 4 }],
  };
  await call('receive', receipt);
  await call('receive', receipt);
  assert.deepEqual(await balances(), [14, 7]);
  const partial = await call('detail', { id });
  assert.equal(partial.lines[0].unitCostMinor, 200);
  assert.equal(partial.lines[0].inTransit, 2);
  await assert.rejects(call('stock', { branchId: [to], q: 'TEA' }), { status: 422 });
  await assert.rejects(call('stock', { branchId: to, q: {} }), { status: 422 });
  assert.equal((await call('stock', { branchId: to, q: 'TEA' })).items[0].incoming, 2);
  assert.equal(
    (await call('movements', { branchId: to, itemId: String(items[1]._id) })).movements[0].after,
    '7'
  );
  await assert.rejects(call('statement', { branchId: from, businessDate }), { status: 403 });
  assert.equal(
    (await call('operation', { operationId: receipt.operationId })).lines[0].received,
    4
  );
  await assert.rejects(post('receive', { ...receipt, operationId: randomUUID(), version: 4 }), {
    status: 409,
  });
  await post('receive', { id, version: 4, lines: [{ sku: 'TEA', quantity: 2 }] });
  assert.deepEqual(await balances(), [14, 9]);
  assert.equal(await db.collection('stocklogs').countDocuments({ reference: id }), 3);
  await db.collection('items').updateOne({ _id: items[1]._id }, { $set: { name: 'Tea' } });
  const ids = await Promise.all([prepare(14), prepare(14)]);
  const race = await Promise.allSettled(ids.map((id) => post('dispatch', { id, version: 2 })));
  assert.equal(race.filter((r) => r.status === 'fulfilled').length, 1);
  assert.deepEqual(await balances(), [0, 9]);
  const winner = race.find((r) => r.status === 'fulfilled').value;
  const damage = { id: winner.id, version: 3, lines: [{ sku: 'TEA', quantity: 0, damaged: 14 }] };
  const original = await db.collection('owner_variants').findOne({ license });
  await db
    .collection('owner_variants')
    .updateOne({ license }, { $set: { items: [items[0]._id, new ObjectId()] } });
  await assert.rejects(post('receive', damage), { status: 422 });
  await post('hold', { id: winner.id, version: 3, reason: 'mapping changed' });
  await db.collection('owner_variants').replaceOne({ license }, original);
  assert.equal((await post('receive', { ...damage, version: 4 })).status, 'disputed');
  await post('writeoff', { id: winner.id, version: 5, reason: 'verified breakage' }, 1);
  const late = { id: winner.id, version: 5, reason: 'second counter' };
  await assert.rejects(post('writeoff', late), { status: 409 });
  await assert.rejects(post('approve', { id: winner.id, version: 1 }), { status: 403 });
  const grantKey = { license, userId: users[1]._id, branchId: to };
  const grantsForDamage = db.collection('owner_grants');
  await grantsForDamage.updateOne(grantKey, { $pull: { actions: 'writeoff' } });
  await assert.rejects(post('writeoff', late, 1), { status: 403 });
  await grantsForDamage.updateOne(grantKey, { $addToSet: { actions: 'writeoff' } });
  await assert.rejects(post('writeoff', { ...late, version: 6 }), { status: 403 });
  await assert.rejects(post('writeoff', { ...late, id: String(new ObjectId()) }), { status: 403 });
  assert.deepEqual(await balances(), [0, 9]);
  assert.equal((await call('history', { id: winner.id })).events.length, 6);
  await db
    .collection('items')
    .updateOne({ _id: items[0]._id }, { $set: { available_quantity: 60 } });
  const long = await prepare(60);
  await post('dispatch', { id: long, version: 2 });
  for (let n = 0; n < 60; n++)
    await post('receive', { id: long, version: 3 + n, lines: [{ sku: 'TEA', quantity: 1 }] });
  const page = await call('history', { id: long });
  assert.equal(page.events.length, 50);
  assert.equal(
    (await call('history', { id: long, before: page.events.at(-1).version })).events.length,
    13
  );
  assert.deepEqual(await balances(), [0, 69]);
  const second = items.map((p) => ({
    ...p,
    _id: new ObjectId(),
    itemid: 'B',
    name: 'Biscuits',
    available_quantity: 2,
  }));
  await db.collection('items').insertMany(second);
  await db
    .collection('owner_variants')
    .insertOne({ ...original, _id: new ObjectId(), sku: 'B', items: second.map((p) => p._id) });
  const multi = await post('request', {
    ...draft(1),
    lines: [
      { sku: 'B', quantity: 1 },
      { sku: 'TEA', quantity: 1 },
    ],
  });
  await post('approve', { id: multi.id, version: 1 }, 1);
  await assert.rejects(post('dispatch', { id: multi.id, version: 2 }), { status: 409 });
  assert.equal(
    (await db.collection('items').findOne({ _id: second[0]._id })).available_quantity,
    2
  );
  assert.equal(await db.collection('stocklogs').countDocuments({ reference: multi.id }), 0);
  assert.equal(
    await db.collection('owner_outbox').countDocuments({}),
    await db.collection('owner_operations').countDocuments({})
  );
  const lookup = { branchId: from, itemId: String(items[0]._id) };
  const logs = db.collection('stocklogs');
  const movement = {
    license,
    branch_id: branches[0]._id,
    view_item_id: items[0]._id,
    stocklog: true,
    created_date: new Date(),
    count: 1,
  };
  await logs.insertMany(Array.from({ length: 100 }, () => ({ ...movement, _id: new ObjectId() })));
  await logs.insertMany([
    { ...movement, branch_id: branches[1]._id },
    { ...movement, view_item_id: items[1]._id },
    { ...movement, license: new ObjectId() },
  ]);
  const expected = await logs
    .find({ license, branch_id: movement.branch_id, view_item_id: items[0]._id, stocklog: true })
    .sort({ _id: -1 })
    .toArray();
  const first = await call('movements', lookup);
  assert.equal(first.movements.length, 50);
  assert.equal(first.nextCursor, String(expected[49]._id));
  await logs.insertOne({ ...movement });
  const secondPage = await call('movements', { ...lookup, cursor: first.nextCursor });
  assert.equal(secondPage.movements.length, 50);
  const third = await call('movements', { ...lookup, cursor: secondPage.nextCursor });
  assert.equal(third.nextCursor, null);
  assert.deepEqual(
    [...first.movements, ...secondPage.movements, ...third.movements].map((row) => row.id),
    expected.map((row) => String(row._id))
  );
  for (const cursor of [null, '', 'bad', [first.nextCursor]]) {
    await assert.rejects(call('movements', { ...lookup, cursor }), { status: 422 });
  }
  await db.collection('owner_grants').deleteMany({ branchId: from });
  await assert.rejects(post('writeoff', late), { status: 403 });
  await assert.rejects(call('movements', { ...lookup, cursor: first.nextCursor }), { status: 403 });
  await assert.rejects(call('detail', { id }), { status: 403 });
  await assert.rejects(call('stock', { branchId: from, q: 'TEA' }), { status: 403 });
  await db
    .collection('owner_grants')
    .updateMany({ branchId: central }, { $set: { currency: 'USD' } });
  context.branches[2].currency = 'USD';
  const scoped = await call('summary', { businessDate });
  assert.deepEqual(scoped.rows.map((r) => r.currency).sort(), ['GBP', 'USD']);
  assert.ok(scoped.rows.every((r) => !r.name.includes('North') && !Object.hasOwn(r, 'tax')));
  await db.collection('owner_grants').deleteMany({ branchId: central });
  assert.equal((await call('summary', { businessDate })).rows.length, 1);
  await db.collection('owner_grants').deleteMany({});
  await assert.rejects(call('summary'), { status: 403 });
});

test('transfer pages retain older open work and recheck both endpoints on every read', async (t) => {
  const rs = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  const client = new MongoClient(rs.getUri());
  t.after(async () => {
    await client.close();
    await rs.stop();
  });
  await client.connect();
  const db = client.db('directory');
  const license = new ObjectId(),
    userId = new ObjectId();
  const [from, to, other] = Array.from({ length: 3 }, () => String(new ObjectId()));
  const branches = [from, to, other].map((id) => ({ id, currency: 'GBP' }));
  const grants = db.collection('owner_grants');
  await grants.insertMany(
    branches.map(({ id }) => ({
      branchId: id,
      userId,
      license,
      currency: 'GBP',
      verified: true,
      companyId: id === other ? 'B' : 'A',
      actions: ['transfers'],
      expiresAt: new Date(Date.now() + 600000),
    }))
  );
  const list = (data, capabilities = ['stock.read']) =>
    owner(
      db,
      { user: { _id: userId, license }, session: {} },
      { branches, capabilities },
      'list',
      data
    );
  await assert.rejects(list({ scope: 'open' }, []), { status: 403 });
  const orders = db.collection('owner_transfers');
  const row = {
    from,
    to,
    license,
    currency: 'GBP',
    companyId: 'A',
    status: 'cancelled',
    version: 1,
    timeline: [],
    lines: [{ sku: 'sample', cost: 12 }],
  };
  const states = ['transit', 'held', 'requested', 'approved', 'disputed'];
  const visible = Array.from({ length: 105 }, (_, i) => ({
    ...row,
    _id: new ObjectId(),
    status: states[i] || row.status,
  }));
  await orders.insertMany([
    ...visible,
    { ...row, to: other },
    { ...row, currency: 'USD' },
    { ...row, companyId: 'B' },
    { ...row, license: new ObjectId() },
  ]);
  const legacy = await list();
  assert.deepEqual(Object.keys(legacy), ['transfers']);
  assert.equal(legacy.transfers.length, 100);
  const open = await list({ scope: 'open' });
  assert.deepEqual(
    open.transfers.map((x) => x.status),
    [...states].reverse()
  );
  assert.equal(open.nextBefore, null);
  for (const body of [
    { scope: 'other' },
    { before: String(visible[0]._id) },
    { scope: 'all', before: ['invalid'] },
    { scope: 'open', before: 'x' },
  ])
    await assert.rejects(list(body), { status: 422 });
  const first = await list({ scope: 'all' });
  const ids = first.transfers.map((x) => x.id);
  assert.equal(ids.length, 25);
  assert.equal(first.nextBefore, ids[24]);
  assert.equal(first.transfers[0].lines[0].unitCostMinor, undefined);
  await orders.insertOne({ ...row });
  let before = first.nextBefore;
  for (let page = 2; before && page <= 5; page++) {
    const next = await list({ scope: 'all', before });
    ids.push(...next.transfers.map((x) => x.id));
    before = next.nextBefore;
  }
  assert.equal(before, null);
  assert.deepEqual(ids, visible.map((x) => String(x._id)).reverse());
  await grants.deleteOne({ branchId: from });
  assert.deepEqual((await list({ scope: 'all', before: first.nextBefore })).transfers, []);
});
