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
  await db.collection('categories').insertOne({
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
    item_barcode: i >= 6 && i < 9 ? '000P2' : '',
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
  // Stop after the second persisted anchor, before its stock log is acknowledged.
  const Stock = require('../../src/repositories/stock-log.repository');
  const write = Stock.prototype.createStockLog;
  let calls = 0;
  const interrupted = t.mock.method(Stock.prototype, 'createStockLog', async function (...args) {
    return ++calls === 2 ? { status: false } : write.apply(this, args);
  });
  const partial = await call({ mode: 'apply', rows, token: p.token });
  interrupted.mock.restore();
  assert.deepEqual(partial.applied, [2, 5]);
  assert.equal(partial.pending, 1);
  assert.equal(partial.errors[0].row, 5);
  assert.equal((await preview(rows)).pending, 1);
  const itemsForSync = db.collection('items');
  const interruptedItem = await itemsForSync.findOne({ linked_pending_history: { $exists: true } });
  const afterCheckpoint = (item) =>
    itemsForSync.findOne({ _id: item._id, updated_date: { $gt: item.updated_date } });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(await call({ mode: 'repair' }), { repaired: 1, pending: 0 });
  const repaired = await afterCheckpoint(interruptedItem);
  assert.ok(repaired, 'History repair must be visible to the next sync scan');
  assert.equal(repaired.linked_pending_history, undefined);
  const event = interruptedItem.linked_pending_history;
  const recoveredLog = await db.collection('stocklogs').findOne({ _id: event.id });
  assert.deepEqual(recoveredLog.created_date, event.stock.date);
  assert.ok(recoveredLog.updated_date > interruptedItem.updated_date);
  assert.deepEqual(await call({ mode: 'repair' }), { repaired: 0, pending: 0 });
  await assert.rejects(call({ mode: 'apply', rows, token: p.token }), /Preview again/);
  const retry = await call({ mode: 'preview', rows, allocationSeed: p.allocationSeed });
  assert.deepEqual(retry.errors, []);
  assert.equal(retry.rows.filter((r) => r.kind === 'skip').length, 2);
  const resumed = await call({ mode: 'apply', rows, token: retry.token });
  assert.deepEqual(resumed.errors, []);
  assert.equal(resumed.applied.length, 13);
  assert.equal(await db.collection('stocklogs').countDocuments(), 15);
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
  const edited = await afterCheckpoint(repaired);
  assert.ok(edited, 'Parent edit must be visible to the next sync scan');
  assert.equal(edited.variant_catalog_parent.name, 'New parent');
  await assert.rejects(
    call({ mode: 'apply', rows: staleChild, token: stale.token }),
    /Preview again/
  );
  assert.deepEqual(await receipts(), current);
  const renamed = await exported();
  for (const r of first) {
    const now = renamed.find((x) => x.item_id === r.item_id);
    const expected = { ...r };
    if (r.item_id === String(edited._id)) {
      assert.notEqual(now.version, r.version);
      expected.version = now.version;
    }
    assert.deepEqual(
      now,
      r.item_sku === 'P1' ? { ...expected, parent_name: 'New parent', item_barcode: '009984' } : r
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

  const items = db.collection('items');
  for (const start of [6, 0]) {
    const family = rows.slice(start, start + 3);
    const [anchor, target, sibling] = p.rows.slice(start, start + 3);
    const edit = [
      { action: 'update', item_sku: anchor.parentSku, sku: target.sku, selling_price: 21 },
    ];
    const stale = await preview(edit);
    assert.ok(stale.token);
    assert.equal(
      (await items.updateOne({ itemid: anchor.sku }, { $set: { del_status: 1 } })).modifiedCount,
      1
    );
    const snapshot = () => items.find().sort({ _id: 1 }).toArray();
    const before = await snapshot();
    const history = await receipts();
    for (const batch of [
      family,
      rows,
      [...family].reverse(),
      [...rows].reverse(),
      family.map((r) => ({ ...r, item_sku: 'NEW', product: r.product })),
      family.map((r) => ({ ...r, item_sku: anchor.parentSku, product: 'Other' })),
    ]) {
      const refused = await preview(batch);
      assert.equal(refused.token, null, 'Deleted option must not be re-created');
      assert.ok(refused.errors.length);
    }
    await assert.rejects(call({ mode: 'apply', rows: edit, token: stale.token }), /Preview again/);
    const append = {
      action: 'append',
      item_sku: anchor.parentSku,
      sku: 'OTHER-' + start,
      attributes: family[0].attributes,
      selling_price: 22,
    };
    assert.equal((await preview([append])).token, null);
    assert.ok(
      (await preview([{ ...append, attributes: [{ axis: 'Size', value: 'Large' }] }])).token
    );
    assert.equal(
      (
        await preview([
          { action: 'update', item_sku: anchor.parentSku, sku: '', product: 'Rename' },
        ])
      ).token,
      null
    );
    const survivors = (await exported()).filter((r) => r.item_sku === anchor.parentSku);
    assert.equal(survivors.length, 2);
    assert.ok(survivors.every((r) => r.parent_name === family[0].product));
    assert.ok(survivors.every((r) => r.item_barcode === family[0].item_barcode));
    const selected = await call({ mode: 'export', item_id: survivors[1].item_id });
    assert.deepEqual(selected.rows, survivors);
    assert.deepEqual(new Set(survivors.map((r) => r.sku)), new Set([target.sku, sibling.sku]));
    assert.ok(survivors.every((r) => r.current_stock === 4 && r.group_sku !== anchor.sku));
    assert.deepEqual(
      (await preview(survivors)).rows.map((r) => r.kind),
      ['skip', 'skip']
    );
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await receipts(), history);
    await save(edit, await preview(edit));
    assert.equal((await items.findOne({ itemid: target.sku })).selling_price, 21);
    assert.deepEqual(
      (await snapshot()).filter((r) => r.itemid !== target.sku),
      before.filter((r) => r.itemid !== target.sku)
    );
    const updated = await items.findOne({ itemid: target.sku });
    assert.equal(updated.available_quantity, 4);
    assert.equal(updated.variant_catalog_parent, undefined);
    assert.deepEqual((await receipts())[1], history[1]);
    assert.equal((await preview([{ ...edit[0], sku: anchor.sku }])).token, null);
  }
  const outside = await items.findOne({ itemid: p.rows[6].sku });
  await items.insertOne({
    ...outside,
    _id: id(),
    branch_id: id(),
    branch_access: [],
    variant_group_id: id(),
  });
  assert.equal((await exported()).filter((r) => r.item_sku === 'P2').length, 2);
  await items.updateMany(
    { itemid: { $in: p.rows.slice(7, 9).map((r) => r.sku) } },
    { $set: { is_deleted: true } }
  );
  assert.equal(
    (await preview(rows.slice(6, 9).map((r) => ({ ...r, product: 'Other' })))).token,
    null
  );
  assert.equal(
    (await preview([{ action: 'update', item_sku: 'P1', sku: 'EXPLICIT', barcode: 'p2' }])).token,
    null
  );
  assert.equal(
    (await preview([{ action: 'update', item_sku: 'P1', sku: '', item_barcode: 'P2' }])).token,
    null
  );
  const reusedBarcode = [{ action: 'update', item_sku: 'P1', sku: 'EXPLICIT', barcode: '000P2' }];
  assert.equal((await preview(reusedBarcode)).token, null);
});
