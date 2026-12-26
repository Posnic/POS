'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

test('generated SKUs survive save, parent edit, child price and stock changes and replay', async (t) => {
  const mongo = await MongoMemoryServer.create({ instance: { ip: '127.0.0.1' } });
  t.after(async () => {
    await require('../../src/models/base.model').closeConnection();
    await mongoose.disconnect();
    await mongo.stop();
  });
  process.env.MONGODB_URI = mongo.getUri('synthetic_parent_import');
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false, autoCreate: false });
  const model = require('../../src/models/base.model');
  t.mock.method(require('../../src/sync/nudge'), 'nudgeSyncAgent', () => {});
  const linked = require('../../src/services/linked-variants');
  const Repo = require('../../src/repositories/item.repository');
  const repo = new Repo();
  const db = mongoose.connection.db;
  model.database = db;
  model.mongoClient = mongoose.connection.getClient();
  const id = () => new mongoose.Types.ObjectId();
  const branchId = id(),
    licenseId = id();
  const ctx = {
    branchId,
    licenseId,
    loggedUserId: id(),
    loggedUserName: 'Synthetic',
    user: { plan_access: { items: { import: 100 } } },
  };
  model.currentBranch = branchId;
  model.license = licenseId;
  const call = (body) => linked(repo, body, ctx);
  const preview = (rows) => call({ mode: 'preview', rows });
  const save = async (rows, p) => {
    assert.deepEqual(p.errors, []);
    const result = await call({ mode: 'apply', rows, token: p.token });
    assert.deepEqual(result.errors, []);
    assert.equal(result.applied.length, rows.length);
  };
  await db
    .collection('branches')
    .insertOne({ _id: branchId, license: licenseId, stock_management_log: true });
  await db
    .collection('categories')
    .insertOne({
      _id: id(),
      name: 'Department',
      branch_id: branchId,
      license: licenseId,
      is_active: true,
    });
  const rows = Array.from({ length: 15 }, (_, i) => ({
    action: 'create',
    subitems: true,
    category: 'Department',
    sale_mode: 'unit',
    product: 'Tea ' + Math.floor(i / 3),
    item_sku: i < 3 ? '' : 'P' + Math.floor(i / 3),
    sku: i === 4 ? 'EXPLICIT' : '',
    barcode: i === 3 ? '000334' : '',
    attributes: [{ axis: 'Size', value: 'Pack ' + (i % 3) }],
    selling_price: 10,
    company_price: 5,
    stock: 4,
  }));
  const p = await preview(rows);
  assert.deepEqual(p.errors, []);
  const repeated = await call({ mode: 'preview', rows, allocationSeed: p.allocationSeed });
  assert.deepEqual(repeated.rows, p.rows);
  await save(rows, p);
  const exported = async () => (await call({ mode: 'export' })).rows;
  const first = await exported();
  assert.equal(new Set(first.map((r) => r.item_sku)).size, 5);
  assert.equal(new Set(first.map((r) => r.sku)).size, 15);
  for (const r of p.rows)
    assert.ok(first.some((x) => x.sku === r.sku && x.item_sku === r.parentSku));
  const receipts = async () =>
    Promise.all(
      ['price_history', 'stocklogs'].map((n) => db.collection(n).find().sort({ _id: 1 }).toArray())
    );
  const parent = [
    { action: 'update', item_sku: 'P1', sku: '', product: 'New parent', item_barcode: '009984' },
  ];
  const current = await receipts();
  const staleChild = [{ action: 'update', item_sku: 'P1', sku: 'EXPLICIT', selling_price: 99 }];
  const stale = await preview(staleChild);
  assert.ok(stale.token);
  await save(parent, await preview(parent));
  await assert.rejects(
    call({ mode: 'apply', rows: staleChild, token: stale.token }),
    /Preview again/
  );
  assert.deepEqual(await receipts(), current);
  const renamed = await exported();
  for (const r of first) {
    const now = renamed.find((x) => x.item_id === r.item_id);
    assert.deepEqual(
      now,
      r.item_sku === 'P1' ? { ...r, parent_name: 'New parent', item_barcode: '009984' } : r
    );
  }
  const child = [
    {
      action: 'update',
      item_sku: 'P1',
      sku: 'EXPLICIT',
      selling_price: '13',
      stock: 0,
      current_stock: 4,
    },
  ];
  const bad = await preview([{ ...child[0], item_sku: 'P2' }]);
  assert.equal(bad.token, null);
  await save(child, await preview(child));
  const changed = await exported();
  for (const r of renamed) {
    const now = changed.find((x) => x.item_id === r.item_id);
    if (r.sku === 'EXPLICIT') {
      assert.equal(now.selling_price, 13);
      assert.equal(now.current_stock, 0);
      assert.equal(now.parent_name, 'New parent');
      assert.equal(now.item_barcode, '009984');
    } else assert.deepEqual(now, r);
  }
  const logs = await receipts();
  assert.equal(logs[0].length, 1);
  assert.equal(logs[1].length, 16);
  for (const input of [rows, changed, parent, child]) {
    const replay = await preview(input);
    assert.deepEqual(replay.errors, []);
    assert.equal(replay.rows.filter((x) => x.kind === 'skip').length, input.length);
  }
  assert.deepEqual(await receipts(), logs);
  assert.deepEqual(await exported(), changed);
});
