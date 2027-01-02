'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { stockFact } = require('../src/services/business-stock-facts');
let mongo, client, db, BaseModel, repo;
before(async () => {
  mongo = await MongoMemoryServer.create({
    binary: process.env.MONGOMS_SYSTEM_BINARY
      ? { systemBinary: process.env.MONGOMS_SYSTEM_BINARY }
      : {},
  });
  process.env.MONGODB_URI = mongo.getUri('business_stock');
  client = await MongoClient.connect(process.env.MONGODB_URI);
  db = client.db('business_stock');
  BaseModel = require('../src/models/base.model');
  BaseModel.database = db;
  BaseModel.mongoClient = client;
  BaseModel._connectedUri = process.env.MONGODB_URI;
  repo = new (require('../src/repositories/item.repository'))();
});
after(async () => {
  await require('mongoose').disconnect();
  if (BaseModel?.mongoClient && BaseModel.mongoClient !== client)
    await BaseModel.mongoClient.close();
  await client?.close();
  await mongo?.stop();
});
async function fixture(track = true) {
  const license = new ObjectId(),
    branchId = new ObjectId();
  BaseModel.license = license;
  BaseModel.currentBranch = branchId;
  const row = {
    _id: new ObjectId(),
    license,
    branch_id: branchId,
    branch_access: [{ branch_id: branchId }],
    name: 'Rice',
    unit: 'kg',
    item_status: 'regular',
    track_inventory: track,
    negative_stock: false,
    available_quantity: 6,
    reorder_point: 5,
  };
  await db.collection('items').insertOne(row);
  const branch = { id: String(branchId), license: String(license), notificationRange: '2' };
  const read = async () =>
    stockFact(await db.collection('items').findOne({ _id: row._id }), branch);
  return { row, branch, read };
}
test('actual stock delta writer crosses a reorder point and restocking clears it without losing units', async () => {
  const f = await fixture();
  assert.equal((await f.read()).low, false);
  await repo.updateStock(f.row._id, -1.125, { reason: 'sale_inventory' });
  assert.deepEqual(await f.read(), {
    itemId: String(f.row._id),
    name: 'Rice',
    unit: 'kg',
    availableMilli: 4875,
    thresholdMilli: 5000,
    thresholdSource: 'item',
    low: true,
  });
  await repo.updateStock(f.row._id, 0.25);
  assert.equal((await f.read()).low, false);
  await repo.updateStock(f.row._id, -6);
  assert.equal((await f.read()).availableMilli, -875);
});
test('checkout deduction proofs stay outlet scoped and bounded under simultaneous reservations',async()=>{
  const {row}=await fixture();
  const scope={license:row.license,branch_id:row.branch_id};
  const reserve=identity=>repo.deductStockIfAvailable(row._id,0.5,identity);
  const read=()=>db.collection('items').findOne({_id:row._id});
  assert.equal(await reserve({...scope,license:new ObjectId()}),null);
  assert.equal(await reserve({...scope,branch_id:new ObjectId()}),null);
  assert.deepEqual(await read(),row);
  const replies=await Promise.all(Array.from({length:16},()=>reserve(scope)));
  assert.equal(replies.filter(Boolean).length,12);
  const saved=await read();
  assert.equal(saved.available_quantity,0);
  assert.equal(saved.stock_deduction_proofs.length,8);
  assert.equal(new Set(saved.stock_deduction_proofs.map(p=>String(p.id))).size,8);
  assert.deepEqual(saved.stock_deduction_proofs.map(p=>p.closing),[3.5,3,2.5,2,1.5,1,0.5,0]);
});
test('decimal text stock reserves once across tills and rejects malformed balances', async () => {
  const {row} = await fixture();
  const items = db.collection('items');
  const key = {_id: row._id};
  const reserve = () => repo.deductStockIfAvailable(row._id, 1);
  for (const value of [true, [2], '2units', '1e3', ' ', '9007199254740992', '0.999']) {
    await items.updateOne(key, {$set:{available_quantity:value}});
    assert.equal(await reserve(), null);
    assert.deepEqual((await items.findOne(key)).available_quantity, value);
  }
  await items.updateOne(key, {$set:{available_quantity:' 1.25 '}});
  const results = await Promise.all([reserve(), reserve()]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await items.findOne(key)).available_quantity, 0.25);
});
test('two tills restore separate reservations without overwriting each other', async () => {
  const {row} = await fixture();
  const items = db.collection('items');
  const key = {_id: row._id};
  const opening = (await items.findOne(key)).available_quantity;
  await repo.deductStockIfAvailable(row._id, 1);
  await repo.deductStockIfAvailable(row._id, 2);
  const results = await Promise.all([repo.restoreReservation(row._id, 1), repo.restoreReservation(row._id, 2)]);
  assert.deepEqual(results, [true, true]);
  assert.equal((await items.findOne(key)).available_quantity, opening);
});

test('a lost reply followed by a different release never repeats the first stock credit', async () => {
  const {row} = await fixture();
  const items = db.collection('items');
  const key = {_id: row._id};
  const opening = (await items.findOne(key)).available_quantity;
  await repo.deductStockIfAvailable(row._id, 1);
  await repo.deductStockIfAvailable(row._id, 2);
  const prototype = Object.getPrototypeOf(items);
  const original = prototype.updateOne;
  let interrupted = false, other;
  try {
    prototype.updateOne = async function(filter, change, ...args) {
      const result = await original.call(this, filter, change, ...args);
      if (!interrupted && this.collectionName === 'items' && row._id.equals(filter._id)) {
        interrupted = true;
        other = await repo.restoreReservation(row._id, 2);
        throw new Error('Lost the first acknowledgement after the competing release');
      }
      return result;
    };
    assert.equal(await repo.restoreReservation(row._id, 1), false);
  } finally {
    prototype.updateOne = original;
  }
  assert.equal(other, true);
  assert.equal((await items.findOne(key)).available_quantity, opening);
});

test('actual conditional deduction permits only one competing sale and recognizes legacy explicit tracking', async () => {
  const f = await fixture('true');
  const results = await Promise.all([
    repo.deductStockIfAvailable(f.row._id, 4),
    repo.deductStockIfAvailable(f.row._id, 4),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await f.read()).availableMilli, 2000);
  assert.equal((await f.read()).low, true);
  assert.equal(await repo.deductStockIfAvailable(f.row._id, 3), null);
  assert.equal((await f.read()).availableMilli, 2000);
});
test('untracked products are excluded and changing catalogue scope cannot reuse a single branch fact', async () => {
  const f = await fixture('false');
  assert.equal(await f.read(), null);
  assert.equal(await repo.deductStockIfAvailable(f.row._id, 1), null);
  await db
    .collection('items')
    .updateOne(
      { _id: f.row._id },
      { $set: { track_inventory: true, branch_access: [{ branch_id: new ObjectId() }] } }
    );
  await assert.rejects(f.read(), { code: 'ambiguous_branch_stock' });
});

test('BSON double increment noise is normalized without accepting finer-than-thousandth quantities', async () => {
  const f = await fixture();
  await repo.updateStock(f.row._id, -0.1);
  await repo.updateStock(f.row._id, -0.2);
  assert.equal((await f.read()).availableMilli, 5700);
  await db
    .collection('items')
    .updateOne({ _id: f.row._id }, { $set: { available_quantity: 5.7001 } });
  await assert.rejects(f.read(), { code: 'invalid_stock_quantity' });
});

async function purchaseFixture() {
  const f = await fixture();
  BaseModel.loggedUser = new ObjectId();
  BaseModel.loggedUserName = 'Stock test';
  await db.collection('branches').insertOne({
    _id: f.row.branch_id,
    license: f.row.license,
    stock_management: true,
    notification_range: '2',
  });
  const Receiving = require('../src/models/receiving.model');
  const data = {
    supplier_id: String(new ObjectId()),
    status: 'Received',
    items: [{ item_id: String(f.row._id), item_quantity: 2.125, item_tax: 0 }],
  };
  return { ...f, Receiving, data };
}
test('controller receiving model adds only received goods, applies edit differences and reverses a void', async () => {
  const f = await purchaseFixture();
  const created = await f.Receiving.receivingInsertUpdate(f.data, null);
  assert.equal(created.status, true, created.message);
  assert.equal((await f.read()).availableMilli, 8125);
  assert.equal(created.data.receiving_status, 'Received');
  const id = created.data.receiving_id;
  f.data.items[0].item_quantity = 3;
  let edited = await f.Receiving.receivingInsertUpdate(f.data, id);
  assert.equal(edited.status, true, edited.message);
  assert.equal((await f.read()).availableMilli, 9000);
  edited = await f.Receiving.receivingInsertUpdate(f.data, id);
  assert.equal(edited.status, true, edited.message);
  assert.equal((await f.read()).availableMilli, 9000);
  f.data.items[0].item_quantity = 1;
  edited = await f.Receiving.receivingInsertUpdate(f.data, id);
  assert.equal(edited.status, true, edited.message);
  assert.equal((await f.read()).availableMilli, 7000);
  const voided = await f.Receiving.voidReceiving(id, 'Supplier cancelled');
  assert.equal(voided.status, true, voided.message);
  assert.equal((await f.read()).availableMilli, 6000);
  assert.equal((await f.Receiving.voidReceiving(id, 'Repeated')).status, false);
  assert.equal((await f.read()).availableMilli, 6000);
});
test('Open orders report their saved status and leave actual inventory unchanged', async () => {
  const f = await purchaseFixture();
  f.data.status = 'Open';
  const created = await f.Receiving.receivingInsertUpdate(f.data, null);
  assert.equal(created.status, true, created.message);
  assert.equal(created.data.receiving_status, 'Open');
  assert.equal((await f.read()).availableMilli, 6000);
  const received = await f.Receiving.receivePartial(created.data.receiving_id, { all: true });
  assert.equal(received.status, true, received.message);
  assert.equal((await f.read()).availableMilli, 8125);
});

test('controller partial receiving moves only arrivals and a void reverses the received portion', async () => {
  const f = await purchaseFixture();
  f.data.status = 'Ordered';
  const created = await f.Receiving.receivingInsertUpdate(f.data, null);
  assert.equal(created.status, true, created.message);
  assert.equal((await f.read()).availableMilli, 6000);
  const id = created.data.receiving_id;
  const partial = await f.Receiving.receivePartial(id, {
    lines: [{ item_id: String(f.row._id), qty: 0.125 }],
  });
  assert.equal(partial.status, true, partial.message);
  assert.equal((await f.read()).availableMilli, 6125);
  const voided = await f.Receiving.voidReceiving(id, 'Partial delivery cancelled');
  assert.equal(voided.status, true, voided.message);
  assert.equal((await f.read()).availableMilli, 6000);
});

test('already counted purchase keeps the invoice, never adds or reverses stock on edit or void', async () => {
  const f = await purchaseFixture();
  await db.collection('items').updateOne({ _id: f.row._id }, { $set: { company_price: 4 } });
  const created = await f.Receiving.receivingInsertUpdate({ ...f.data, add_to_stock: false }, null);
  assert.equal(created.status, true, created.message);
  const id = created.data.receiving_id;
  const invoice = () => db.collection('receivings').findOne({ _id: new ObjectId(id) });
  const saved = await invoice();
  assert.equal(saved.receiving_status, 'Received');
  assert.equal(saved.add_to_stock, false);
  assert.equal(saved.total_amount, 8.5);
  assert.equal((await f.read()).availableMilli, 6000);
  f.data.items[0].item_quantity = 5;
  const edit = await f.Receiving.receivingInsertUpdate(f.data, id);
  assert.equal(edit.status, true, edit.message);
  assert.equal((await invoice()).total_amount, 20);
  assert.equal((await invoice()).add_to_stock, false);
  const changed = await f.Receiving.receivingInsertUpdate({ ...f.data, add_to_stock: true }, id);
  assert.equal(changed.status, false);
  const voided = await f.Receiving.voidReceiving(id, 'Duplicate supplier invoice');
  assert.equal(voided.status, true, voided.message);
  assert.equal((await invoice()).receiving_status, 'Cancelled');
  assert.equal((await f.read()).availableMilli, 6000);
  assert.equal(await db.collection('stocklogs').countDocuments({ license: f.row.license }), 0);
});

test('a partial receipt can skip stock, and receiving the rest respects the original choice', async () => {
  const f = await purchaseFixture();
  const created = await f.Receiving.receivingInsertUpdate({ ...f.data, status: 'Open' }, null);
  const id = created.data.receiving_id;
  const partial = await f.Receiving.receivePartial(id, {
    add_to_stock: false,
    lines: [{ item_id: String(f.row._id), qty: 0.125 }],
  });
  assert.equal(partial.status, true, partial.message);
  assert.equal(partial.data.receiving_status, 'Partial');
  const changed = await f.Receiving.receivePartial(id, { all: true, add_to_stock: true });
  assert.equal(changed.status, false);
  const remainder = await f.Receiving.receivePartial(id, { all: true });
  assert.equal(remainder.status, true, remainder.message);
  assert.equal(remainder.data.receiving_status, 'Received');
  const invoice = await db.collection('receivings').findOne({ _id: new ObjectId(id) });
  assert.equal(invoice.items[0].qty_received, 2.125);
  assert.equal(invoice.add_to_stock, false);
  assert.equal((await f.read()).availableMilli, 6000);
  assert.equal(await db.collection('stocklogs').countDocuments({ license: f.row.license }), 0);
});

test('linked PO receipt keeps supplier cost without duplicating stock even with logging off', async () => {
  const f = await purchaseFixture();
  await db
    .collection('branches')
    .updateOne({ _id: f.row.branch_id }, { $set: { stock_management: false } });
  const order = {
    _id: new ObjectId(),
    license: f.row.license,
    branch_id: f.row.branch_id,
    supplier_id: new ObjectId(f.data.supplier_id),
    items: [{ item_id: f.row._id, unit_cost: 8, qty_ordered: 2.125 }],
  };
  await db.collection('purchase_orders').insertOne(order);
  const result = await f.Receiving.receivingInsertUpdate(
    {
      ...f.data,
      source_po_id: String(order._id),
      add_to_stock: false,
    },
    null
  );
  assert.equal(result.status, true, result.message);
  const receipt = await db.collection('receivings').findOne({ source_po_id: order._id });
  assert.equal(receipt.total_amount, 17);
  assert.equal((await f.read()).availableMilli, 6000);
  assert.equal(await db.collection('stocklogs').countDocuments({ license: f.row.license }), 0);
});

test('malformed stock choices are rejected and previous purchases default to normal stock', async () => {
  const f = await purchaseFixture();
  assert.equal(
    (await f.Receiving.receivingInsertUpdate({ ...f.data, add_to_stock: 'false' }, null)).status,
    false
  );
  const result = await f.Receiving.receivingInsertUpdate({ ...f.data, status: 'Open' }, null);
  const id = result.data.receiving_id;
  await db
    .collection('receivings')
    .updateOne({ _id: new ObjectId(id) }, { $unset: { add_to_stock: '' } });
  const received = await f.Receiving.receivePartial(id, { all: true });
  assert.equal(received.status, true, received.message);
  assert.equal((await f.read()).availableMilli, 8125);
  assert.equal(
    (await f.Receiving.receivingInsertUpdate({ ...f.data, add_to_stock: false }, id)).status,
    false
  );
  assert.equal((await f.read()).availableMilli, 8125);
});

test('controller supplier return subtracts the returned amount from the stored stock fact', async () => {
  const f = await purchaseFixture();
  const created = await f.Receiving.receivingInsertUpdate(f.data, null);
  assert.equal(created.status, true, created.message);
  const returned = await f.Receiving.returnReceivingOrder({
    id: created.data.receiving_id,
    items_return: [
      {
        item_id: String(f.row._id),
        item_quantity: 2,
        return_quantity: 0.125,
        item_tax: 0,
      },
    ],
  });
  assert.equal(returned.status, true, returned.message);
  assert.equal((await f.read()).availableMilli, 8000);
});
test('variant family members retain their own stock and reorder state', async () => {
  const f = await fixture();
  const group = new ObjectId(),
    siblingId = new ObjectId();
  await db.collection('items').updateOne(
    { _id: f.row._id },
    {
      $set: {
        variant_group_id: group,
        variant_axis: 'Size',
        variant_value: 'Small',
        name: 'Rice Small',
      },
    }
  );
  await db.collection('items').insertOne({
    ...f.row,
    _id: siblingId,
    variant_group_id: group,
    variant_axis: 'Size',
    variant_value: 'Large',
    name: 'Rice Large',
    available_quantity: 10,
  });
  await repo.updateStock(f.row._id, -2);
  assert.equal((await f.read()).low, true);
  const sibling = stockFact(await db.collection('items').findOne({ _id: siblingId }), f.branch);
  assert.equal(sibling.name, 'Rice Large');
  assert.equal(sibling.availableMilli, 10000);
  assert.equal(sibling.low, false);
});

const {
  prepareDesktopStockSummary,
  MAX_DOCUMENTS,
} = require('../src/services/business-stock-summary');
async function desktopStock(f, options) {
  const previous = process.env.POSNIC_DESKTOP;
  process.env.POSNIC_DESKTOP = '1';
  try {
    return await prepareDesktopStockSummary(db, f.branch, options);
  } finally {
    if (previous === undefined) delete process.env.POSNIC_DESKTOP;
    else process.env.POSNIC_DESKTOP = previous;
  }
}
test('desktop stock preparation keeps unknown coverage separate from verified low stock and excludes foreign scope', async () => {
  const f = await purchaseFixture();
  await db.collection('items').insertMany([
    { ...f.row, _id: new ObjectId(), available_quantity: 2 },
    { ...f.row, _id: new ObjectId(), available_quantity: 'bad' },
    { ...f.row, _id: new ObjectId(), track_inventory: false },
    { ...f.row, _id: new ObjectId(), branch_access: [{ branch_id: new ObjectId() }] },
    { ...f.row, _id: new ObjectId(), license: new ObjectId(), available_quantity: -100 },
    {
      ...f.row,
      _id: new ObjectId(),
      branch_id: new ObjectId(),
      branch_access: [],
      available_quantity: -100,
    },
  ]);
  const result = await desktopStock(f);
  assert.equal(result.sourceComplete, false);
  assert.equal(result.lowItemCount, 1);
  assert.equal(result.lowItems.length, 1);
  assert.equal(result.listTruncated, false);
  assert.deepEqual(result.coverage, {
    scannedItems: 5,
    excludedItems: 1,
    verifiedItems: 2,
    unavailableItems: 2,
    reasons: { invalid_stock_quantity: 1, ambiguous_branch_stock: 1 },
  });
  assert.ok(Date.parse(result.preparedAt) >= Date.parse(result.observedFrom));
});
test('desktop stock preparation caps the list without misrepresenting the low count and refuses an over-budget scan', async () => {
  const f = await purchaseFixture();
  const rows = Array.from({ length: 105 }, () => ({
    ...f.row,
    _id: new ObjectId(),
    available_quantity: 0,
  }));
  await db.collection('items').insertMany(rows);
  const result = await desktopStock(f);
  assert.equal(result.lowItemCount, 105);
  assert.equal(result.lowItems.length, 100);
  assert.equal(result.listTruncated, true);
  assert.equal(result.sourceComplete, false);
  await db.collection('items').insertMany(
    Array.from({ length: MAX_DOCUMENTS - 105 }, () => ({
      ...f.row,
      _id: new ObjectId(),
      track_inventory: false,
    }))
  );
  await assert.rejects(desktopStock(f), { code: 'preparation_budget_exceeded' });
});
test('desktop stock preparation refuses Cloud execution before I/O and supports cancellation and elapsed budget', async () => {
  const f = await purchaseFixture();
  const previous = process.env.POSNIC_DESKTOP;
  delete process.env.POSNIC_DESKTOP;
  try {
    await assert.rejects(
      prepareDesktopStockSummary(
        {
          collection: () => {
            throw new Error('I/O');
          },
        },
        f.branch
      ),
      { code: 'desktop_required' }
    );
  } finally {
    if (previous !== undefined) process.env.POSNIC_DESKTOP = previous;
  }
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(desktopStock(f, { signal: controller.signal }), { code: 'cancelled' });
  let time = 0;
  await assert.rejects(
    desktopStock(f, {
      now: () => {
        time += 16000;
        return time;
      },
    }),
    { code: 'preparation_budget_exceeded' }
  );
});

test('empty stock observations never claim completeness and configured branch thresholds come from storage', async () => {
  const f = await purchaseFixture();
  await db
    .collection('items')
    .updateOne(
      { _id: f.row._id },
      { $unset: { reorder_point: '' }, $set: { available_quantity: 3 } }
    );
  f.branch.notificationRange = '99';
  let result = await desktopStock(f);
  assert.equal(result.lowItemCount, 0);
  assert.equal(result.coverage.verifiedItems, 1);
  await db.collection('items').deleteOne({ _id: f.row._id });
  result = await desktopStock(f);
  assert.equal(result.coverage.scannedItems, 0);
  assert.equal(result.lowItemCount, 0);
  assert.equal(result.sourceComplete, false);
});
test('changing the branch reorder setting during preparation prevents publishing a mixed observation', async () => {
  const f = await purchaseFixture();
  let reads = 0;
  const interceptedDb = {
    collection(name) {
      if (name !== 'branches') return db.collection(name);
      return {
        async findOne(...args) {
          if (++reads === 2)
            await db
              .collection(name)
              .updateOne({ _id: f.row.branch_id }, { $set: { notification_range: '99' } });
          return db.collection(name).findOne(...args);
        },
      };
    },
  };
  const previous = process.env.POSNIC_DESKTOP;
  process.env.POSNIC_DESKTOP = '1';
  try {
    await assert.rejects(prepareDesktopStockSummary(interceptedDb, f.branch), {
      code: 'stock_settings_changed',
    });
  } finally {
    if (previous === undefined) delete process.env.POSNIC_DESKTOP;
    else process.env.POSNIC_DESKTOP = previous;
  }
});

test('legacy string and ObjectId stock identities sort canonically and duplicate logical items reject the snapshot', async () => {
  const f = await purchaseFixture();
  await db.collection('items').insertMany([
    { ...f.row, _id: 'f'.repeat(24), available_quantity: 0 },
    { ...f.row, _id: new ObjectId('0'.repeat(23) + '1'), available_quantity: 0 },
  ]);
  const result = await desktopStock(f);
  assert.deepEqual(
    result.lowItems.map((item) => item.itemId),
    ['0'.repeat(23) + '1', 'f'.repeat(24)]
  );
  await db.collection('items').insertOne({ ...f.row, _id: String(f.row._id) });
  await assert.rejects(desktopStock(f), { code: 'duplicate_stock_item' });
});


test('purchase rate is saved on the transaction without modifying catalogue cost', async () => {
  const f = await purchaseFixture();
  await db.collection('items').updateOne({_id:f.row._id},{$set:{company_price:20}});
  f.data.items[0].item_price=35;
  const created=await f.Receiving.receivingInsertUpdate(f.data,null);
  assert.equal(created.status,true,created.message);
  const id=created.data.receiving_id;
  let saved=await db.collection('receivings').findOne({_id:new ObjectId(id)});
  assert.equal(saved.items[0].item_price,35);
  assert.equal(saved.subtotal_amount,35*2.125);
  f.data.items[0].item_price=40;
  assert.equal((await f.Receiving.receivingInsertUpdate(f.data,id)).status,true);
  saved=await db.collection('receivings').findOne({_id:new ObjectId(id)});
  assert.equal(saved.items[0].item_price,40);
  assert.equal((await f.read()).availableMilli,8125);
  assert.equal((await db.collection('items').findOne({_id:f.row._id})).company_price,20);
});

test('purchase cutoff blocks staff edits and foreign branches; cloud admin can correct an older purchase', async () => {
  const f=await purchaseFixture();
  const created=await f.Receiving.receivingInsertUpdate(f.data,null),id=created.data.receiving_id;
  await db.collection('receivings').updateOne({_id:new ObjectId(id)},{$set:{created_date:new Date(Date.now()-3*86400000)}});
  await db.collection('branches').updateOne({_id:f.row.branch_id},{$set:{purchase_edit_days:0}});
  await db.collection('users').insertOne({_id:BaseModel.loggedUser,license:f.row.license,usertype:'staff'});
  f.data.items[0].item_quantity=3;
  let result=await f.Receiving.receivingInsertUpdate(f.data,id);
  assert.equal(result.status,false);assert.match(result.message,/outside this branch/);
  assert.equal((await f.read()).availableMilli,8125);
  assert.equal((await f.Receiving.voidReceiving(id, 'Correction')).status, false);
  await db.collection('users').updateOne({_id:BaseModel.loggedUser},{$set:{usertype:'admin'}});
  const previous=process.env.POSNIC_DESKTOP;
  try {
    process.env.POSNIC_DESKTOP='1';
    assert.equal((await f.Receiving.receivingInsertUpdate(f.data,id)).status,false);
    process.env.POSNIC_DESKTOP='0';
    result=await f.Receiving.receivingInsertUpdate(f.data,id);
    assert.equal(result.status,true,result.message);
    assert.equal((await f.read()).availableMilli,9000);
    BaseModel.currentBranch=new ObjectId();
    result=await f.Receiving.receivingInsertUpdate(f.data,id);
    assert.equal(result.status,false);assert.match(result.message,/not found in this branch/);
  } finally { if(previous===undefined)delete process.env.POSNIC_DESKTOP;else process.env.POSNIC_DESKTOP=previous; }
});


test('correction settings persist zero, preserve omitted fields and stamp the branch sync watermark', async () => {
  const f=await purchaseFixture();
  const Settings=require('../src/models/setting.model');
  const settings=new Settings();
  settings.setContext({branchId:f.row.branch_id,licenseId:f.row.license,user:{_id:BaseModel.loggedUser,usertype:'admin',branch_access:[{branch_id:f.row.branch_id}]}});
  const before=new Date('2020-01-01');
  await db.collection('branches').updateOne({_id:f.row.branch_id},{$set:{updated_date:before}});
  let result=await settings.updateCommonSettings({purchase_edit_days:'0',spoilage_edit_days:'7',sales_return_days:'14'});
  assert.equal(result.status,true,result.message);
  let branch=await db.collection('branches').findOne({_id:f.row.branch_id});
  assert.equal(branch.purchase_edit_days,0);assert.equal(branch.spoilage_edit_days,7);assert.equal(branch.sales_return_days,14);
  assert(branch.updated_date>before);
  result=await settings.updateCommonSettings({purchase_edit_days:''});
  assert.equal(result.status,true,result.message);
  branch=await db.collection('branches').findOne({_id:f.row.branch_id});
  assert.equal(branch.purchase_edit_days,'');assert.equal(branch.spoilage_edit_days,7);
  result=await settings.updateCommonSettings({spoilage_edit_days:'-1',sales_return_days:0});
  assert.equal(result.status,false);
  branch=await db.collection('branches').findOne({_id:f.row.branch_id});
  assert.equal(branch.spoilage_edit_days,7);assert.equal(branch.sales_return_days,14);
});


test('status endpoint moves stock once, refuses foreign branches and reverses cancellation', async () => {
  const f=await purchaseFixture();f.data.status='Ordered';
  const created=await f.Receiving.receivingInsertUpdate(f.data,null);
  const controller=require('../src/controllers/receivings.controller');
  const req={params:{id:created.data.receiving_id},body:{status:'received'},query:{},
    tenantContext:{branchId:String(f.row.branch_id),licenseId:String(f.row.license)},
    user:{_id:BaseModel.loggedUser,license:f.row.license,usertype:'staff',access:{receiving:{read:true,write:true,delete:true}},username:'Stock tester'}};
  let output,code=200;const res={status(n){code=n;return this;},json(body){output=body;return this;}};
  await controller.updateStatus(req,res);
  assert.equal(code,200,JSON.stringify(output));assert.equal((await f.read()).availableMilli,8125);
  assert.equal(output.data.status,'received');
  await controller.updateStatus(req,res);assert.equal((await f.read()).availableMilli,8125);
  req.tenantContext.branchId=String(new ObjectId());
  await controller.updateStatus(req,res);assert.equal(code,404);
  req.tenantContext.branchId=String(f.row.branch_id);req.body={status:'cancelled',reason:'Wrong delivery'};code=200;
  await controller.updateStatus(req,res);
  assert.equal(code,200,JSON.stringify(output));assert.equal((await f.read()).availableMilli,6000);
  assert.equal(output.data.status,'cancelled');
});


test('supplier invoice reference preserves leading zeros and survives edits from older clients', async () => {
  const f = await purchaseFixture();
  f.data.supplier_invoice_number = '  0007/HK-2026  ';
  const created = await f.Receiving.receivingInsertUpdate(f.data, null);
  assert.equal(created.status, true, created.message);
  const id = created.data.receiving_id;
  const read = () => db.collection('receivings').findOne({_id: new ObjectId(id)});
  assert.equal((await read()).supplier_invoice_number, '0007/HK-2026');
  delete f.data.supplier_invoice_number;
  assert.equal((await f.Receiving.receivingInsertUpdate(f.data, id)).status, true);
  assert.equal((await read()).supplier_invoice_number, '0007/HK-2026');
  f.data.supplier_invoice_number = 'x'.repeat(101);
  assert.equal((await f.Receiving.receivingInsertUpdate(f.data, id)).status, false);
  assert.equal((await read()).supplier_invoice_number, '0007/HK-2026');
  f.data.supplier_invoice_number = '';
  assert.equal((await f.Receiving.receivingInsertUpdate(f.data, id)).status, true);
  assert.equal((await read()).supplier_invoice_number, '');
});

test('deleting a separately counted invoice leaves inventory and the stock log alone', async () => {
  const f = await purchaseFixture();
  const created = await f.Receiving.receivingInsertUpdate({ ...f.data, add_to_stock: false }, null);
  assert.equal(created.status, true, created.message);
  const result = await f.Receiving.deleteReceivingCollectionData([created.data.receiving_id]);
  assert.equal(result.status, true, result.message);
  assert.equal(result.data, 1);
  assert.equal((await f.read()).availableMilli, 6000);
  assert.equal(await db.collection('stocklogs').countDocuments({ license: f.row.license }), 0);
});

test('two tills cannot settle one purchase with opposite stock choices', async () => {
  const f = await purchaseFixture();
  const created = await f.Receiving.receivingInsertUpdate({ ...f.data, status: 'Open' }, null);
  assert.equal(created.status, true, created.message);
  const id = created.data.receiving_id;
  const results = await Promise.all([false, true].map((flag) =>
    f.Receiving.receivePartial(id, { all: true, add_to_stock: flag })
  ));
  assert.equal(results.filter((result) => result.status).length, 1);
  const invoice = await db.collection('receivings').findOne({ _id: new ObjectId(id) });
  assert.equal(invoice.add_to_stock, results[1].status);
  assert.equal(invoice.stock_movement_pending, undefined);
  assert.equal((await f.read()).availableMilli, invoice.add_to_stock ? 8125 : 6000);
});
