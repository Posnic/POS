'use strict';

const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');

jest.mock('../../../src/services/data-sharing', () => ({
  scopeBranch: async (_, branchId) => branchId,
}));

const { walletCheckout, finishWallet } = require('../../../src/services/wallet-checkout');
let mongo, client, db, customer, context, claims;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } });
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('wallet_checkout');
  claims = db.collection('wallet_checkouts');
}, 90000);
afterAll(async () => {
  await client?.close();
  await mongo?.stop();
});

beforeEach(async () => {
  customer = { _id: new ObjectId(), branch_id: new ObjectId(), license: new ObjectId(),
    balance: 60, partial_balance: true };
  context = { licenseId: customer.license, branchId: customer.branch_id, branchSettings: { currencyCode: 'EUR' } };
  await db.collection('customers').insertOne(customer);
  await db.collection('transaction').insertOne({ customer_id: customer._id, license: customer.license,
    type: 'in', amount: 60, pending: 0 });
});
const draft = changes => ({
  customer_id: customer._id, customer_current_balance: 60, idempotencyKey: 'original',
  partial_check: true, sales_total: 40, partial_balance: 40, multi_payment: {}, wallet_amount: 40,
  ...changes,
});
const sale = () => ({
  license: customer.license, branch_id: customer.branch_id, customer_id: customer._id,
  sales_total: 40, partial_balance: 40, payment_status: 'Paid',
});

test('the wallet alone funds a sale exactly once even with duplicate responses', async () => {
  const doc = sale();
  const first = walletCheckout(db, context, draft());
  expect(await first.reserve(doc, 40)).toBeUndefined();
  const second = walletCheckout(db, context, draft({ idempotencyKey: 'second' }));
  expect(await second.reserve(sale(), 40)).toMatch(/pending/);
  await first.bind(doc);
  await db.collection('sales').insertOne(doc);
  await first.release();
  expect(doc.multi_payment).toEqual({ Wallet: 40 });
  const finish = () => finishWallet(db, context, doc._id);
  await Promise.all([finish(), finish(), finish()]);
  await finish();
  expect((await db.collection('customers').findOne({ _id: customer._id })).balance).toBe(20);
  expect(await db.collection('transaction').countDocuments({ sale_id: doc._id })).toBe(1);
  expect(await claims.findOne({ _id: customer._id })).toBeNull();
  expect(await second.reserve(sale(), 40)).toMatch(/review/);
  await second.release();
});

test('refuse mismatched totals, stale cached funds and different customers or branches', async () => {
  for (const changes of [{ customer_current_balance: 61 }, { partial_check: false }, { partial_balance: 20 },
    { customer_id: new ObjectId() }, { wallet_amount: 60 }, { multi_payment: { Cash: 40 } }]) {
    const entry = walletCheckout(db, context, draft(changes));
    expect(await entry.reserve(sale(), 40)).toMatch(/review/);
    await entry.release();
  }
  const foreign = walletCheckout(db, { ...context, branchId: new ObjectId() }, draft());
  expect(await foreign.reserve(sale(), 40)).toMatch(/review/);
  await foreign.release();
  await db.collection('transaction').insertOne({ type: 'out', amount: 1,
    customer_id: customer._id, license: customer.license });
  const stale = walletCheckout(db, context, draft());
  expect(await stale.reserve(sale(), 40)).toMatch(/review/);
  await stale.release();
  expect(await claims.findOne({ _id: customer._id })).toBeNull();
});

test('only unbound reviews can expire and an uncertain insert stays protected', async () => {
  const first = walletCheckout(db, context, draft());
  const doc = sale();
  await first.reserve(doc, 40);
  const key = { _id: customer._id };
  await claims.updateOne(key, { $set: { expires: new Date(0) } });
  const second = walletCheckout(db, context, draft({ idempotencyKey: 'next' }));
  const next = sale();
  expect(await second.reserve(next, 40)).toBeUndefined();
  await expect(first.bind(doc)).rejects.toThrow(/pending/);
  await first.release();
  await second.bind(next);
  await second.insertFailed(Error('connection lost'), next._id);
  await second.release();
  expect((await claims.findOne(key)).sale_id).toEqual(next._id);
  await second.insertFailed({ code: 11000 }, next._id);
  expect(await claims.findOne(key)).toBeNull();
});

test('recovery after writing the debit preserves the original tender split and pending debt', async () => {
  const doc = { ...sale(), sales_total: 100, partial_balance: 75, payment_status: 'Partialy Paid' };
  const entry = walletCheckout(db, context, draft({
    wallet_amount: 60, sales_total: 100, partial_balance: 75, multi_payment: { Cash: 15 },
  }));
  expect(await entry.reserve(doc, 100)).toBeUndefined();
  await entry.bind(doc);
  await db.collection('sales').insertOne(doc);
  const claim = await claims.findOne({ _id: customer._id });
  await db.collection('transaction').insertOne({
    _id: claim.token, customer_id: customer._id, branch_id: customer.branch_id, license: customer.license,
    type: 'out', amount: 60, pending: 25, sale_total: 100, sale_id: doc._id,
  });
  await expect(finishWallet(db, context, doc._id)).resolves.toBe(0);
  expect(await db.collection('transaction').countDocuments({ sale_id: doc._id })).toBe(1);
  expect(doc.multi_payment).toEqual({ Cash: 15, Wallet: 60 });
  expect((await db.collection('customers').findOne({ _id: customer._id })).balance).toBe(0);
});

test('wallet amounts follow the branch currency and never inflate the bill', () => {
  const { walletOffer } = require('../../../src/services/wallet-checkout');
  for (const [currencyCode, balance, due, remaining] of [
    ['JPY', 75, 100, 25], ['EUR', 0.1, 0.3, 0.2], ['KWD', 0.125, 1, 0.875],
  ]) expect(walletOffer({ ...customer, balance }, due, { currencyCode })).toEqual({
    available: balance, amount: balance, remaining,
  });
  expect(walletOffer({ ...customer, partial_balance: false }, 40)).toBeUndefined();
});

async function paidWallet() {
  const doc = sale();
  const checkout = walletCheckout(db, context, draft());
  await checkout.reserve(doc, 40);
  await checkout.bind(doc);
  await db.collection('sales').insertOne(doc);
  await finishWallet(db, context, doc._id);
  return doc;
}

test('concurrent wallet return reservations and callbacks cannot repeat a credit', async () => {
  const { account, reserve } = require('../../../src/services/wallet-return');
  const doc = await paidWallet();
  const current = await account(db, doc, context);
  const payload = { wallet_revision: current.version, refund_allocation: { Cash: 0, Wallet: 15 } };
  const start = () => reserve(db, doc, context.branchSettings, payload, new ObjectId());
  const active = (await Promise.all([start(), start()])).filter(Boolean);
  expect(active).toHaveLength(1);
  const attempt = () => active[0].complete();
  expect((await Promise.all([attempt(), attempt()])).filter(Boolean)).toHaveLength(1);
  expect(await attempt()).toBe(false);
  expect(await db.collection('transaction').countDocuments({ type: 'in', sale_id: doc._id })).toBe(1);
  expect((await db.collection('customers').findOne({ _id: customer._id })).balance).toBe(35);
  expect(await claims.findOne({ _id: customer._id })).toBeNull();
});

test('an intervening balance change is preserved and the unresolved credit is held for review', async () => {
  const { account, reserve } = require('../../../src/services/wallet-return');
  const doc = await paidWallet();
  const current = await account(db, doc, context);
  const payload = { wallet_revision: current.version, refund_allocation: { Cash: 0, Wallet: 15 } };
  const id = new ObjectId();
  const claim = await reserve(db, doc, context.branchSettings, payload, id);
  await db.collection('customers').updateOne({ _id: customer._id }, { $inc: { balance: 2 } });
  expect(await claim.complete()).toBe(false);
  expect(await claim.complete()).toBe(false);
  expect((await claims.findOne({ _id: customer._id })).refund_id).toEqual(id);
  expect(await db.collection('transaction').countDocuments({ type: 'in', sale_id: doc._id })).toBe(1);
  expect((await db.collection('customers').findOne({ _id: customer._id })).balance).toBe(22);
  expect(await account(db, doc, context)).toBeNull();
  expect(await walletCheckout(db, context, draft({idempotencyKey:'next'})).reserve(sale(), 40)).toMatch(/pending/);
});

test('an abandoned checkout stops blocking a refund only after expiry and cannot bind afterwards', async () => {
  const { account, reserve, inspect } = require('../../../src/services/wallet-return');
  const doc = await paidWallet();
  const next = walletCheckout(db, context, draft({
    wallet_amount: 20, customer_current_balance: 20, multi_payment: { Cash: 20 },
  }));
  const replacement = sale();
  expect(await next.reserve(replacement, 40)).toBeUndefined();
  const key = { _id: customer._id };
  expect(await account(db, doc, context)).toBeNull();
  await claims.updateOne(key, { $set: { expires: new Date(0) } });
  const expired = await claims.findOne(key);
  const current = await account(db, doc, context);
  expect(current).not.toBeNull();
  expect(await claims.findOne(key)).toEqual(expired);
  const payload = { wallet_revision: current.version, refund_allocation: { Cash: 0, Wallet: 15 } };
  const id = new ObjectId();
  const refund = await reserve(db, doc, context.branchSettings, payload, id);
  expect(await claims.findOne(key)).toMatchObject({ refund_id: id });
  expect(await inspect(db, doc, context)).toEqual({ pending: true });
  await expect(next.bind(replacement)).rejects.toThrow(/pending/);
  await next.release();
  expect(await refund.complete()).toBe(true);
  expect((await db.collection('customers').findOne(key)).balance).toBe(35);
  expect(await claims.findOne(key)).toBeNull();
});

test.each(['sale_id', 'refund_id', 'refund_sale_id', 'started'])('never reclaim an expired claim with %s', async field => {
  const { account, reserve } = require('../../../src/services/wallet-return');
  const doc = await paidWallet();
  const current = await account(db, doc, context);
  const row = { _id: customer._id, license: customer.license, branch_id: customer.branch_id,
    token: new ObjectId(), request: 'old', expires: new Date(0), [field]: new ObjectId() };
  await claims.insertOne(row);
  expect(await account(db, doc, context)).toBeNull();
  expect(await reserve(db, doc, context.branchSettings, { wallet_revision: current.version,
    refund_allocation: { Cash: 0, Wallet: 15 } }, new ObjectId())).toBeNull();
  const checkout = walletCheckout(db, context, draft({ idempotencyKey: 'next' }));
  expect(await checkout.reserve(sale(), 40)).toMatch(/pending/);
  await checkout.release();
  expect(await claims.findOne({ _id: customer._id })).toEqual(row);
});

test('a completed wallet change just before acquisition invalidates the refund without binding it', async () => {
  const { account, reserve } = require('../../../src/services/wallet-return');
  const doc = await paidWallet();
  const current = await account(db, doc, context);
  const concurrent = {
    collection: name => name !== 'wallet_checkouts' ? db.collection(name) : {
      findOne: (...args) => claims.findOne(...args),
      deleteOne: (...args) => claims.deleteOne(...args),
      async replaceOne(...args) {
        await db.collection('customers').updateOne({ _id: customer._id }, { $inc: { balance: 5 } });
        await db.collection('transaction').insertOne({ type: 'in', amount: 5,
          customer_id: customer._id, license: customer.license });
        return claims.replaceOne(...args);
      },
    },
  };
  expect(await reserve(concurrent, doc, context.branchSettings, {
    wallet_revision: current.version, refund_allocation: { Cash: 0, Wallet: 15 },
  }, new ObjectId())).toBeNull();
  expect(await claims.findOne({ _id: customer._id })).toBeNull();
  expect(await db.collection('transaction').countDocuments({ sale_id: doc._id })).toBe(1);
  expect((await db.collection('customers').findOne({ _id: customer._id })).balance).toBe(25);
});

test('refund binds the replacement debit before releasing the account, even if sale insertion is interrupted', async () => {
  const { account, reserve } = require('../../../src/services/wallet-return');
  const doc = await paidWallet();
  const current = await account(db, doc, context);
  const payload = { wallet_revision: current.version, refund_allocation: { Cash: 0, Wallet: 40 } };
  const transfer = { saleId: new ObjectId(), customer: String(customer._id), total: 70, amount: 60 };
  for (const invalid of [{ customer: String(new ObjectId()) }, { amount: 61 }, { amount: 59 }]) {
    expect(await reserve(db, doc, context.branchSettings, payload, new ObjectId(), { ...transfer, ...invalid })).toBeNull();
    expect(await claims.findOne({ _id: customer._id })).toBeNull();
  }
  const claim = await reserve(db, doc, context.branchSettings, payload, new ObjectId(), transfer);
  const competing = walletCheckout(db, context, draft({ idempotencyKey: 'other-till' }));
  expect(await competing.reserve(sale(), 40)).toMatch(/pending/);
  expect(await claim.complete()).toBe(true);
  await claim.release();
  expect(await claim.complete()).toBe(false);
  const key = { _id: customer._id };
  const bound = await claims.findOne(key);
  expect(bound.sale_id).toEqual(transfer.saleId);
  expect(bound.expires).toBeUndefined();
  expect(await competing.reserve(sale(), 40)).toMatch(/pending/);
  await expect(finishWallet(db, context, transfer.saleId)).rejects.toThrow(/pending/);
  expect(await claims.findOne(key)).toEqual(bound);
  expect((await db.collection('customers').findOne(key)).balance).toBe(60);
  await db.collection('sales').insertOne({ ...sale(), _id: transfer.saleId, wallet_amount: 60,
    sales_total: 70, partial_balance: 70, payment_pending: 0, multi_payment: { Wallet: 60, Cash: 10 } });
  expect(await finishWallet(db, context, transfer.saleId)).toBe(0);
  await finishWallet(db, context, transfer.saleId);
  expect(await db.collection('transaction').countDocuments({ sale_id: transfer.saleId })).toBe(1);
  expect(await db.collection('transaction').countDocuments({ sale_id: doc._id, type: 'in' })).toBe(1);
  expect((await db.collection('customers').findOne(key)).balance).toBe(0);
  expect(await claims.findOne(key)).toBeNull();
});
