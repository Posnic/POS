'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { ObjectId } = require('mongodb');

test('cash exchange references survive the sale writer and only an exact pair can reconcile', async (t) => {
  const server = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  const mongoose = require('mongoose');
  t.after(async () => {
    try {
      await mongoose.disconnect();
    } finally {
      await server.stop();
    }
  });
  process.env.MONGODB_URI = server.getUri('exchange_links');
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false });
  const Sale = require('../src/models/sale.model');
  const repo = require('../src/repositories/sale.repository');
  const sales = Sale.collection;
  const id = () => new ObjectId();
  const scope = { license: id(), branch_id: id() };
  const actor = id(),
    register = String(id()),
    source = id(),
    replacement = id(),
    refund = id(),
    request = String(id());
  const money = { currencyCode: 'INR', currencyDigits: 2 };
  const terms = { price: 60, difference: 20, direction: 'collect' };
  const origin = {
    sale_id: String(source),
    number: 'OLD-1',
    return_id: 'RFS' + refund,
    return_object_id: String(refund),
    credit: 40,
    ...terms,
    completed: false,
  };
  const link = { ...terms, ...money, replacement_id: String(replacement), completed: false };
  const sale = {
    ...scope,
    ...money,
    sales_id: 'NEW-1',
    created_by_id: actor,
    cashregister_id: register,
    payment_mode: 'Cash',
    multi_payment: { Cash: 60 },
    payment_status: 'Paid',
    sales_total: 60,
  };
  const block = {
    returnArray: {
      returnObjId: refund,
      returnId: origin.return_id,
      itemsTotalAmount: 40,
      cashregister_id: register,
      exchange: link,
    },
  };
  const transaction = {
    return_obj_id: refund,
    return_id: origin.return_id,
    till_request_id: request,
    created_by: actor,
    cashregister_id: register,
    amount: 40,
  };
  const original = {
    ...scope,
    ...money,
    _id: source,
    sales_id: origin.number,
    payment_status: 'Paid',
    payment_mode: 'Cash',
    sales_total: 120,
    multi_payment: { Cash: 120 },
    items_return: [block],
    return_refund_transactions: [transaction],
  };
  await sales.insertOne(original);
  const key = { ...scope, actor, register, source, replacement, request };
  const insert = () =>
    repo.createSaleUnique(
      { ...sale },
      async () => {
        throw Error('unexpected number retry');
      },
      { reservedSaleId: replacement, exchangeOrigin: origin }
    );
  // Fail only after MongoDB acknowledges the replacement insert.
  const nativeInsert = sales.insertOne;
  let inserted = 0;
  sales.insertOne = async function (...args) {
    await nativeInsert.apply(this, args);
    inserted++;
    throw Object.assign(Error('lost ACK'), { name: 'MongoNetworkError' });
  };
  try {
    await assert.rejects(insert(), /lost ACK/);
  } finally {
    sales.insertOne = nativeInsert;
  }
  assert.equal(inserted, 1);
  const saved = await sales.findOne({ _id: replacement });
  assert.deepEqual(saved.exchange_origin, origin);
  const { readCashPair } = require('../src/services/till-exchange-links');
  const check = (overrides) => readCashPair(sales, { ...key, ...overrides });
  assert.equal(await check(), null);
  await sales.updateOne(
    { _id: source },
    { $set: { 'items_return.0.returnArray.exchange.completed': true } }
  );
  assert.equal(await check(), null);
  await sales.updateOne({ _id: replacement }, { $set: { 'exchange_origin.completed': true } });
  const before = await sales.find({}).sort({ _id: 1 }).toArray();
  const expected = {
    original: 'OLD-1',
    replacement: 'NEW-1',
    returnId: origin.return_id,
    ...terms,
    credit: 40,
    ...money,
  };
  for (const result of await Promise.all([check(), check(), check()]))
    assert.deepEqual(result, expected);
  assert.deepEqual(await sales.find({}).sort({ _id: 1 }).toArray(), before);
  for (const patch of [
    { license: id() },
    { branch_id: id() },
    { actor: id() },
    { request: String(id()) },
    { register: String(id()) },
    { replacement: source },
  ]) {
    assert.equal(await check(patch), null);
  }
  for (const [target, patch] of [
    [source, { is_deleted: true }],
    [source, { payment_status: 'Unpaid' }],
    [replacement, { payment_correction_pending: true }],
    [source, { refund_reconciliation_pending: { return_id: origin.return_id } }],
    [source, { 'items_return.0.returnArray.itemsTotalAmount': 42 }],
    [source, { 'items_return.0.returnArray.exchange.replacement_id': String(id()) }],
    [source, { 'items_return.0.returnArray.review_required': ['drawer'] }],
    [source, { 'return_refund_transactions.0.amount': 41 }],
    [source, { 'return_refund_transactions.1': transaction }],
    [source, { 'items_return.1': block }],
    [replacement, { currencyDigits: 3 }],
    [replacement, { currencyCode: 'USD' }],
    [replacement, { customer_id: id() }],
    [replacement, { assist_posting_pending: true }],
    [replacement, { 'exchange_origin.number': 'OTHER' }],
    [replacement, { 'exchange_origin.return_object_id': String(id()) }],
    [replacement, { 'multi_payment.Cash': 61 }],
    [replacement, { sales_total: 61 }],
    [replacement, { 'exchange_origin.difference': 21 }],
  ]) {
    const row = await sales.findOne({ _id: target });
    await sales.updateOne({ _id: target }, { $set: patch });
    assert.equal(await check(), null, JSON.stringify(Object.keys(patch)));
    await sales.replaceOne({ _id: target }, row);
  }
  await assert.rejects(
    repo.create({ ...sale, sales_id: 'forged', exchange_origin: origin }),
    /exchange/i
  );
  await assert.rejects(
    repo.create({ ...sale, 'exchange_origin.sale_id': String(source) }),
    /exchange/i
  );
  await assert.rejects(
    repo.createSaleUnique(sale, null, { exchangeOrigin: origin }),
    /reservation/i
  );
  for (const patch of [
    { credit: 40.001 },
    { direction: 'refund' },
    { completed: true },
    { return_id: 'wrong' },
    { difference: 0 },
  ]) {
    await assert.rejects(
      repo.create({ ...sale }, { reservedSaleId: id(), exchangeOrigin: { ...origin, ...patch } }),
      /exchange/i
    );
  }
  assert.equal(await sales.countDocuments(), 2);
});
