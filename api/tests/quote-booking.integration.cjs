'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const revision = require('../src/utils/quote-revision');

let mongo, client, db, BaseModel, mongoose, service;
before(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  process.env.MONGODB_URI = mongo.getUri('quote_booking');
  client = await MongoClient.connect(process.env.MONGODB_URI);
  db = client.db('quote_booking');
  BaseModel = require('../src/models/base.model');
  BaseModel.database = db;
  BaseModel.mongoClient = client;
  BaseModel._connectedUri = process.env.MONGODB_URI;
  mongoose = require('mongoose');
  await mongoose.connect(process.env.MONGODB_URI);
  service = require('../src/services/sale.service');
});
after(async () => {
  await mongoose?.disconnect();
  if (BaseModel?.mongoClient && BaseModel.mongoClient !== client)
    await BaseModel.mongoClient.close();
  await client?.close();
  await mongo?.stop();
});
test('two tills cannot book the same quote or delete it during payment', async t => {
  const scope = { license: new ObjectId(), branchId: new ObjectId(), actorId: new ObjectId() };
  BaseModel.license = scope.license;
  BaseModel.currentBranch = scope.branchId;
  BaseModel.loggedUser = scope.actorId;
  const branch = {
    _id: scope.branchId,
    license: scope.license,
    branch_name: 'Test shop',
    currency: 'GBP',
    time_zone: 'Europe/London',
    roundOff: false,
    stock_management: true,
  };
  await db.collection('branches').insertOne(branch);
  const item = {
    _id: new ObjectId(),
    license: scope.license,
    branch_id: scope.branchId,
    branch_access: [{ branch_id: scope.branchId }],
    name: 'Candle',
    item_name: 'Candle',
    itemid: 'CANDLE',
    selling_price: 1,
    company_price: 0.5,
    tax: 0,
    available_quantity: 12,
    track_inventory: true,
    item_status: 'regular',
    negative_stock: false,
  };
  await db.collection('items').insertOne(item);
  const context = {
    licenseId: String(scope.license),
    branchId: String(scope.branchId),
    userId: String(scope.actorId),
    userName: 'Manager',
    branchName: 'Test shop',
    salesPrefix: 'INV',
    stockManagement: true,
    roundOff: false,
    branchSettings: branch,
  };
  const payload = {
    sales_total: 1,
    payment_mode: 'Cash',
    sale_process: 'add',
    items: [{ item_id: String(item._id), item_quantity: 1 }],
  };
  const quotes = db.collection('quotes'), sales = db.collection('sales');
  const repo = new (require('../src/repositories/quote.repository'))();
  const quote = { _id: new ObjectId(), license: scope.license, branch_id: scope.branchId, status: 'open',
    updated_date: new Date(), total: 1, items: [{ item_id: item._id, qty: 1, unit_price: 1 }] };
  await quotes.insertOne(quote);
  const command = (record,key) => ({ ...structuredClone(payload), source_quote_id: String(record._id),
    source_quote_revision: revision(record), quote_price_honoured: true, idempotencyKey: key });
  const pay = (request, options) => service.processSale(structuredClone(request), '', 'Add', context, options);
  const stock = async () => (await db.collection('items').findOne({ _id: item._id })).available_quantity;
  const snapshot = async fields => {
    const record = { ...quote, _id:new ObjectId(), ...fields };
    await quotes.insertOne(record);
    return record;
  };
  const load = (doc, ctx = context) => require('../src/services/quote-booking').prepare(ctx, {
    id: String(doc._id), revision: revision(doc),
  });
  assert.equal(await load(quote, { ...context, branchId: String(new ObjectId()) }), null);
  assert.equal(await load(quote, { ...context, licenseId: String(new ObjectId()) }), null);
  const first = command(quote, 'quote-sale-attempt-01');
  const second = command(quote, 'quote-sale-attempt-02');
  assert.equal((await pay({ ...first, source_quote_revision: 'stale' })).status, false);
  let checked = false;
  const guard = async () => {
    const pending = await quotes.findOne();
    assert.ok(pending.sale_pending);
    assert.equal((await repo.deleteQuote(quote._id, context, revision(pending))).status, false);
    assert.equal((await repo.transition(quote._id, 'cancel', {}, context)).status, false);
    assert.equal((await repo.transition(quote._id, 'invoice', { invoice_id: new ObjectId() }, context, quote)).status, false);
    assert.equal((await pay(second)).status, false);
    checked = true;
    throw new Error('Synthetic refusal');
  };
  const declined = await pay(first, { beforeCommit: guard });
  assert.ok(checked, JSON.stringify(declined));
  assert.equal(declined.status, false);
  assert.deepEqual(await quotes.findOne(), quote);
  assert.equal(await stock(), 12);
  const answers = await Promise.all([pay(first), pay(second)]);
  assert.equal(answers.filter(r=>r.status).length, 1, JSON.stringify(answers));
  const winner = answers[0].status ? first : second;
  assert.equal(await stock(), 11);
  assert.equal(await sales.countDocuments(), 1);
  const saved = await sales.findOne();
  const marked = await quotes.findOne();
  assert.equal(marked.status, 'converted');
  assert.deepEqual(saved._id, marked.converted_sale_id);
  assert.deepEqual(saved.source_quote_id, quote._id);
  assert.equal(saved.quote_price_honoured, true);
  assert.equal(marked.sale_pending, undefined);
  await quotes.updateOne({}, { $set: { status:'open', sale_pending:saved._id }, $unset: { converted_sale_id:'' } });
  const replay = await pay(winner);
  assert.equal(replay.data?.duplicate, true, JSON.stringify(replay));
  assert.equal((await quotes.findOne()).status,'converted');
  assert.equal(await stock(), 11);
  assert.equal(await sales.countDocuments(), 1);

  assert.equal(await load(await quotes.findOne()), null);
  const mixed = await snapshot({ items: [...quote.items, { kind: 'custom', item_name: 'Setup', qty: 1 }] });
  assert.equal(await load(mixed), null);
  const priced = await snapshot({
    items: [{ ...quote.items[0], qty: 2, discount: { type: 'amount', value: 0.5, computed: 0.5 } }],
    discount: { type: 'percent', value: 10, computed: 0.15 },
    charges: [{ name: 'Delivery', sign: 1, computed: 2 }, { name: 'Credit', sign: -1, computed: 1 }],
    total: 2.35,
  });
  const { draft } = await load(priced);
  assert.equal(draft.items[0].sale_inline_discount_value, 0.25);
  assert.equal(draft.extra_discount, 0.15);
  assert.deepEqual(draft.charges.map(c => c.amount), [2, -1]);
  assert.equal(await load({ ...priced, total: 1 }), null);
  assert.equal(await stock(), 11);
  const unitQuote = await snapshot({});
  const box = { unit: 'Box', factor: 6, price: 1, whole_units: true };
  await db.collection('items').updateOne({ _id: item._id }, { $set: { selling_units: [box] } });
  const substituted = command(unitQuote, 'quote-wrong-unit');
  Object.assign(substituted.items[0], { item_unit: box.unit, line_id: 'box' });
  const rejected = await pay(substituted);
  assert.equal(rejected.status, false);
  assert.equal(rejected.message, 'Review the updated quotation.');
  const baseQuantity = require('../src/services/quote-booking').baseQuantity;
  assert.equal(baseQuantity({ item_unit: 'Pack' }, { unit: 'Pc', base_unit: 'Pc', factor: 1 }), false);
  assert.equal(baseQuantity({}, { unit: 'Pack', base_unit: 'Pc', factor: 1 }), false);
  assert.equal(baseQuantity({}, { unit: 'Pc', base_unit: 'Pc', factor: 1 }), true);
  assert.equal(await stock(), 11);
  assert.deepEqual(await quotes.findOne({ _id: unitQuote._id }), unitQuote);
  assert.equal(await sales.countDocuments(), 1);
  await db.collection('items').updateOne({ _id: item._id }, { $unset: { selling_units: '' } });
  const mismatch = await snapshot({ total: 2 });
  assert.equal((await pay(command(mismatch, 'quote-mismatch'))).status, false);
  assert.equal(await stock(), 11);
  const lapsed = await snapshot({ valid_until:new Date('2020-01-01'), total: 2 });
  assert.equal((await pay(command(lapsed, 'expired-promise'))).status, false);
  const expiredDraft = (await load(lapsed)).draft;
  assert.equal(expiredDraft.quote_price_honoured, false);
  assert.equal(expiredDraft.items[0].sale_inline_item_price, undefined);
  const today = await pay({ ...command(lapsed, 'expired-today'), quote_price_honoured:false });
  assert.equal(today.status, true, JSON.stringify(today));
  assert.equal((await sales.findOne({ source_quote_id:lapsed._id })).quote_price_honoured, false);
  assert.equal(await stock(), 10);

  const repository = require('../src/repositories/sale.repository');
  const create = repository.createSaleUnique.bind(repository);
  const lost = await snapshot({});
  const stub = t.mock.method(repository, 'createSaleUnique', async (...args) => {
    await create(...args);
    throw Error('Synthetic lost insert acknowledgement');
  });
  const ack = await pay(command(lost, 'quote-lost-ack'));
  assert.equal(ack.status, true, JSON.stringify(ack));
  assert.equal((await quotes.findOne({ _id:lost._id })).status, 'converted');
  assert.equal(await sales.countDocuments({ source_quote_id:lost._id }), 1);
  assert.equal(await stock(), 9);
  stub.mock.restore();
  const unknown = await snapshot({});
  t.mock.method(repository, 'createSaleUnique', async () => { throw Error('Synthetic unknown insert'); });
  assert.equal((await pay(command(unknown, 'quote-unknown'))).status, false);
  const waiting = await quotes.findOne({ _id:unknown._id });
  assert.ok(waiting.sale_pending);
  assert.equal(await load(waiting), null);
  assert.equal((await repo.transition(unknown._id, 'check-sale', {}, context)).status, false);
  assert.equal((await pay(command(unknown, 'quote-unknown-again'))).status, false);
  assert.deepEqual(await quotes.findOne({ _id:unknown._id }), waiting);
  assert.equal(await stock(), 8);
});
