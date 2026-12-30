'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { owner } = require('../src/services/owner');

test('recovery checks the authorized receipt, drawer and movement independently without replay', async (t) => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    try {
      await client.close();
    } finally {
      await mongo.stop();
    }
  });
  await client.connect();

  const db = client.db('training');
  const license = new ObjectId(),
    branch_id = new ObjectId(),
    item = new ObjectId();
  const base = { date: new Date(), license, branch_id, currencyCode: 'INR', currencyDigits: 2 };
  const drawer = {
    ...base,
    _id: new ObjectId(),
    register_status: 'Closed',
    closing_expected: 424,
    closing_counted: 422,
    over_short: -2,
  };
  const sale = {
    ...base,
    _id: new ObjectId(),
    sales_id: 'training-11',
    sale_process: 'Add',
    payment_status: 'Paid',
    payment_mode: 'Cash',
    items_return: [],
    cashregister_id: String(drawer._id),
    items: [{ item_id: String(item), item_quantity: 3 }],
    sales_total: 414,
    tax: 14,
    items_return_total: 0,
  };
  const movement = {
    date: base.date,
    license,
    branch_id,
    _id: new ObjectId(),
    reference: sale.sales_id,
    view_item_id: item,
    count: '-3',
    action: 'subtract',
    process: 'Add Sale',
  };
  const copy = { sale, movement, drawer };
  const branchId = String(branch_id);
  const read = { branchIds: [branchId], expiresAt: new Date(Date.now() + 60000) };
  const identity = { user: { license, usertype: 'super_admin' }, session: { ownerRead: read } };
  const context = {
    businessId: String(license),
    branches: [{ id: branchId, currency: 'INR', currencyDigits: 2 }],
    capabilities: ['overview.read', 'tenders.read', 'stock.read'],
  };
  const compare = (data = copy, verify) =>
    owner(db, identity, context, 'compareRecovery', { branchId, copy: data }, verify);
  const check = async (receipt, shift, stock) =>
    assert.deepEqual(await compare(), { receipt, shift, stock, reviewRequired: true });
  const sales = db.collection('sales'),
    shifts = db.collection('cashregister'),
    logs = db.collection('stocklogs');
  await sales.insertMany([
    {
      ...sale,
      _id: new ObjectId(),
      sales_id: 'training-10',
      cashregister_id: String(new ObjectId()),
    },
    { ...sale, _id: new ObjectId(), branch_id: new ObjectId() },
    { ...sale, _id: new ObjectId(), license: new ObjectId() },
  ]);
  await check('missing', 'missing', 'missing');
  await sales.insertOne(sale);
  await check('matched', 'missing', 'missing');
  await logs.insertOne(movement);
  await check('matched', 'missing', 'matched');
  await shifts.insertOne(drawer);
  await check('matched', 'matched', 'matched');
  await check('matched', 'matched', 'matched');
  assert.equal(await sales.countDocuments(), 4);
  assert.equal(await shifts.countDocuments(), 1);
  assert.equal(await logs.countDocuments(), 1);
  for (const patch of [
    { training: true },
    { training: 'true' },
    { is_training: true },
    { deleted: true },
    { is_deleted: true },
  ]) {
    await sales.replaceOne({ _id: sale._id }, { ...sale, ...patch });
    await check('conflict', 'matched', 'matched');
    await assert.rejects(compare({ ...copy, sale: { ...sale, ...patch } }), { status: 422 });
  }
  await sales.replaceOne({ _id: sale._id }, sale);
  await check('matched', 'matched', 'matched');
  await sales.updateOne({ _id: sale._id }, { $set: { tax: 10 } });
  await shifts.updateOne({}, { $set: { closing_counted: 424, over_short: 0 } });
  await logs.updateOne({}, { $set: { count: '-4' } });
  await check('conflict', 'conflict', 'conflict');
  await sales.replaceOne({ _id: sale._id }, sale);
  await logs.replaceOne({}, movement);
  await sales.insertOne({ ...sale, _id: new ObjectId() });
  await logs.insertOne({ ...movement, _id: new ObjectId() });
  await check('conflict', 'conflict', 'conflict');
  for (const patch of [
    { currencyCode: 'USD' },
    { cashregister_id: String(new ObjectId()) },
    { items_return_total: 1 },
    { payment_mode: 'Card' },
    { date: new Date(0) },
    { sales_id: { value: 2 } },
    { branch_id: new ObjectId() },
  ]) {
    await assert.rejects(compare({ ...copy, sale: { ...sale, ...patch } }), { status: 422 });
  }
  identity.user.usertype = 'admin';
  await assert.rejects(compare(), { status: 403 });
  identity.user.usertype = 'super_admin';
  const rights = context.capabilities;
  for (const cap of rights) {
    context.capabilities = rights.filter((c) => c !== cap);
    await assert.rejects(compare(), { status: 403 });
  }
  context.capabilities = rights;
  read.branchIds = [];
  await assert.rejects(compare(), { status: 403 });
  read.branchIds = [branchId];
  await assert.rejects(
    compare(copy, async () => {
      read.expiresAt = new Date(0);
    }),
    { status: 403 }
  );
  await assert.rejects(compare(), { status: 403 });
});
