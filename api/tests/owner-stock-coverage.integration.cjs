'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { owner } = require('../src/services/owner');
const { ensureCloudReportingIndexes } = require('../src/services/business-cloud-reports');
const { createDesktopReportingWorker } = require('../src/services/business-reporting-worker');

test('owner low stock distinguishes unverified quantities from a checked zero', async (t) => {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  t.after(async () => {
    try {
      await client.close();
    } finally {
      await server.stop();
    }
  });
  await client.connect();
  for (const key of ['POSNIC_DESKTOP', 'POSNIC_BUSINESS_LOCAL_REPORTING']) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = '1';
  }
  for (const scenario of ['unknown', 'healthy', 'mixed']) {
    const db = client.db('owner_coverage_' + scenario);
    await ensureCloudReportingIndexes(db);
    const license = new ObjectId();
    const id = new ObjectId();
    const identity = {
      user: { _id: new ObjectId(), license, usertype: 'super_admin' },
      session: { ownerRead: { branchIds: [String(id)], expiresAt: new Date(Date.now() + 600000) } },
    };
    const context = {
      businessId: String(license),
      branches: [id, new ObjectId()].map((branch, i) => ({
        id: String(branch),
        name: i ? 'Outside' : 'North',
        timezone: 'UTC',
        currency: 'GBP',
        currencyDigits: 2,
      })),
      capabilities: ['overview.read', 'stock.read'],
    };
    const read = async (body = {}) => {
      const { rows } = await owner(db, identity, context, 'summary', body);
      assert.deepEqual(
        rows.map((r) => r.branchId),
        [String(id)]
      );
      return rows[0];
    };
    await db
      .collection('branches')
      .insertOne({ _id: id, license, currency: 'GBP', time_zone: 'UTC' });
    const item = {
      branch_id: id,
      license,
      track_inventory: true,
      item_status: 'regular',
      name: 'Tea',
      unit: 'ea',
      available_quantity: 8,
    };
    if (scenario !== 'healthy') await db.collection('items').insertOne({ ...item });
    if (scenario !== 'unknown')
      await db
        .collection('items')
        .insertOne({ ...item, name: 'Coffee', reorder_point: scenario === 'mixed' ? 10 : 3 });
    assert.equal((await read()).lowStock, null);
    assert.equal(await db.collection('business_reporting_requests').countDocuments(), 1);
    const worker = createDesktopReportingWorker(db);
    await worker.tick();
    const row = await read();
    assert.deepEqual(row.stockCoverage, {
      verified: scenario === 'unknown' ? 0 : 1,
      unavailable: scenario === 'healthy' ? 0 : 1,
    });
    if (scenario === 'unknown') assert.equal(row.lowStock, null);
    else {
      assert.equal(row.lowStock.count, scenario === 'healthy' ? 0 : 1);
      assert.deepEqual(
        row.lowStock.items.map((item) => item.name),
        scenario === 'healthy' ? [] : ['Coffee']
      );
    }
    assert.equal(
      (await read({ businessDate: new Date(Date.now() - 86400000).toISOString().slice(0, 10) }))
        .stockCoverage,
      undefined
    );
    context.capabilities = ['overview.read'];
    assert.equal((await read()).stockCoverage, undefined);
    assert.equal((await read()).lowStock, undefined);
  }
});

test('measured lookup preserves thousandths and grants without changing whole-unit clients', async (t) => {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  t.after(async () => {
    try {
      await client.close();
    } finally {
      await server.stop();
    }
  });
  const db = client.db('measured');
  const license = new ObjectId(),
    user = { _id: new ObjectId(), license },
    branch_id = new ObjectId();
  const branchId = String(branch_id);
  const context = {
    businessId: String(license),
    branches: [{ id: branchId, currency: 'GBP', currencyDigits: 2 }],
    capabilities: ['stock.read'],
  };
  const grant = {
    license,
    userId: user._id,
    branchId,
    currency: 'GBP',
    companyId: 'A',
    actions: ['stock', 'cost'],
    verified: true,
    expiresAt: new Date(Date.now() + 60000),
  };
  await db.collection('owner_grants').insertOne(grant);
  await db
    .collection('branches')
    .insertOne({ _id: branch_id, license, notification_range: '1.500' });
  const item = {
    _id: new ObjectId(),
    license,
    branch_id,
    itemid: 'RICE',
    name: 'Rice',
    unit: 'kg',
    item_status: 'regular',
    track_inventory: true,
    available_quantity: '1.250',
  };
  await db.collection('items').insertOne(item);
  await db
    .collection('owner_variants')
    .insertOne({
      license,
      items: [item._id],
      companyId: 'A',
      currency: 'GBP',
      simple: true,
      unit: 'kg',
      sku: 'RICE',
      costMinor: 200,
    });
  const lookup = async (quantityScale = '1000') =>
    (
      await owner(db, { user }, context, 'stock', {
        branchId,
        q: 'RICE',
        ...(quantityScale && { quantityScale }),
      })
    ).items[0];
  const legacy = await lookup(null);
  assert.equal(legacy.onHand, null);
  assert.equal(legacy.availableMilli, undefined);
  assert.equal(legacy.valueMinor, undefined);
  const first = await lookup();
  assert.equal(first.availableMilli, 1250);
  assert.equal(first.thresholdMilli, 1500);
  assert.equal(first.low, true);
  assert.equal(first.valueMinor, 250);
  await assert.rejects(lookup('100'), { status: 422 });
  const update = (values) => db.collection('items').updateOne({ _id: item._id }, { $set: values });
  await update({ available_quantity: 0.1 + 0.2, reorder_point: '0.299' });
  const next = await lookup();
  assert.equal(next.availableMilli, 300);
  assert.equal(next.low, false);
  assert.equal(next.valueMinor, 60);
  await update({ available_quantity: 0.001 });
  assert.equal((await lookup()).valueMinor, undefined);
  await update({ available_quantity: -0.125 });
  const negative = await lookup();
  assert.equal(negative.availableMilli, -125);
  assert.equal(negative.low, true);
  assert.equal(negative.valueMinor, undefined);
  await update({ available_quantity: '1.0001' });
  assert.equal((await lookup()).availableMilli, null);
  await update({ available_quantity: 2, pending_stock_journals: [{}] });
  const pending = await lookup();
  assert.equal(pending.availableMilli, null);
  assert.equal(pending.valueMinor, undefined);
  assert.equal(pending.low, undefined);
  await update({ available_quantity: 2, pending_stock_journals: [] });
  assert.equal((await lookup(null)).valueMinor, 400);
  await db
    .collection('owner_grants')
    .updateOne({ _id: grant._id }, { $set: { actions: ['stock'] } });
  const restricted = await lookup();
  assert.equal(restricted.availableMilli, 2000);
  assert.equal(restricted.valueMinor, undefined);
  assert.equal(restricted.unitCostMinor, undefined);
  await db.collection('owner_grants').deleteOne({ _id: grant._id });
  await assert.rejects(lookup(), { status: 403 });
});
