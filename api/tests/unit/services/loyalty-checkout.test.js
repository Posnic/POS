'use strict';

const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { loyaltyCheckout } = require('../../../src/services/loyalty-checkout');

jest.mock('../../../src/services/data-sharing', () => ({
  scopeBranch: async (_, branchId) => branchId,
}));

let mongo, client, db, customer, context, claims;
const service = {
  getConfig: async () => ({ enabled: true, redeem_points: 2, redeem_value: 1, max_redeem_percent: 50 }),
};
const checkout = (points = 20, ctx = context) => loyaltyCheckout(db, service, ctx, points);
const draft = (key) => ({ customer_id: customer._id, idempotencyKey: key, loyalty_expected_value: 10 });
const document = (sale) => ({ ...sale, license: customer.license, branch_id: customer.branch_id });

beforeAll(async () => {
  mongo = await MongoMemoryServer.create({ instance: { launchTimeout: 60000 } });
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('loyalty_checkout');
  claims = db.collection('loyalty_checkouts');
}, 90000);
afterAll(async () => {
  await client?.close();
  await mongo?.stop();
});
beforeEach(async () => {
  customer = { _id: new ObjectId(), branch_id: new ObjectId(), license: new ObjectId(), loyalty: { points: 20 } };
  context = { licenseId: customer.license, branchId: customer.branch_id };
  await db.collection('customers').insertOne(customer);
});

test('only one independent checkout can spend the balance and a rejected checkout releases it', async () => {
  const attempts = Array.from({ length: 8 }, () => checkout());
  const replies = await Promise.all(attempts.map((entry, i) => entry.price(draft(String(i)), 20)));
  expect(replies.filter((r) => r === undefined)).toHaveLength(1);
  expect(replies.filter((r) => /another sale/i.test(r))).toHaveLength(7);
  await Promise.all(attempts.map((entry) => entry.release()));
  expect(await claims.findOne({ _id: customer._id })).toBeNull();
});

test('a stale worker cannot bind or release after expiry and takeover', async () => {
  const first = checkout();
  const sale = draft('first');
  await first.price(sale, 20);
  await claims.updateOne({ _id: customer._id }, { $set: { expires: new Date(0) } });
  const second = checkout();
  await expect(second.price(draft('second'), 20)).resolves.toBeUndefined();
  await expect(first.bind(document(sale))).rejects.toThrow(/another sale/i);
  await first.release();
  expect((await claims.findOne({ _id: customer._id })).request).toBe('second');
});

test('a bound sale cannot expire or lose its claim on a lost response', async () => {
  const entry = checkout();
  const sale = draft('one');
  await entry.price(sale, 20);
  const doc = document(sale);
  await entry.bind(doc);
  await entry.insertFailed(new Error('lost response'));
  await entry.release();
  await claims.updateOne({ _id: customer._id }, { $set: { expires: new Date(0) } });
  await expect(checkout().price(draft('one'), 20)).rejects.toThrow(/another sale/i);
  await expect(checkout().price(draft('two'), 20)).resolves.toMatch(/another sale/i);
  await entry.posted({ _id: new ObjectId() }, { status: true, data: { points: 20 } });
  expect((await claims.findOne({ _id: customer._id })).sale_id).toEqual(doc._id);
  await entry.posted(doc, { status: true, data: { points: 20 } });
  expect(await claims.findOne({ _id: customer._id })).toBeNull();
});

test('reject a changed quote, available points, or cap without silently reducing the request', async () => {
  for (const [basis, value, points] of [[20, 9, 20], [19, 10, 20], [100, 11, 22], [0, 10, 20], [50, 10, 2.5]]) {
    const entry = checkout(points);
    await expect(entry.price({ ...draft('one'), loyalty_expected_value: value }, basis))
      .resolves.toMatch(/unavailable/i);
    await entry.release();
  }
});

test('customer visibility follows the owning branch and explicit access within the license', async () => {
  const branchId = new ObjectId();
  const other = { ...context, branchId };
  await expect(checkout(20, other).price(draft('one'), 20)).resolves.toMatch(/unavailable/i);
  await expect(checkout(20, { ...context, licenseId: new ObjectId() }).price(draft('one'), 20))
    .resolves.toMatch(/unavailable/i);
  expect(await claims.findOne({ _id: customer._id })).toBeNull();
  await db.collection('customers').updateOne({ _id: customer._id }, { $set: { branch_access: [{ branch_id: branchId }] } });
  await expect(checkout(20, other).price(draft('one'), 20)).resolves.toBeUndefined();
  await expect(checkout().price(draft('two'), 20)).resolves.toMatch(/another sale/i);
});
