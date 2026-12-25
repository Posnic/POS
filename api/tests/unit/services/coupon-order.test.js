'use strict';
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const CouponService = require('../../../src/services/coupon.service');
const { COUPON_TYPE } = require('../../../src/constants/coupon.constants');
jest.setTimeout(90000);
let repl, client, db;
const service = new CouponService();
const license = new ObjectId();
const branch_id = new ObjectId();
const quote = { code: 'QA25', couponId: new ObjectId(), discount: 25 };
beforeAll(async () => {
  repl = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  client = await new MongoClient(repl.getUri()).connect();
  db = client.db('qa_coupon');
  await db.createCollection('sales');
  await db.createCollection('coupon_redemptions');
  await db.collection('coupons').insertOne({
    _id: quote.couponId,
    code: quote.code,
    license,
    branch_id,
    active: true,
    type: COUPON_TYPE.FIXED,
    value: 25,
    usage_limit: 1,
    times_used: 0,
  });
});
afterAll(async () => {
  await client?.close();
  await repl?.stop();
});
function submit(reference, fail = false) {
  const order = {
    license,
    branch_id,
    sales_id: reference,
    single_use_coupon: String(quote.couponId),
    coupon_discount: 25,
  };
  return service.commitOrder(db, order, quote, 100, async (session) => {
    const saved = await db.collection('sales').insertOne(order, { session });
    if (fail) throw new Error('Synthetic cancellation');
    return saved;
  });
}
test('a cancelled commit leaves the complete allowance available', async () => {
  await expect(submit('QA-A', true)).rejects.toThrow('Synthetic cancellation');
  expect(await db.collection('sales').countDocuments()).toBe(0);
  expect(await db.collection('coupon_redemptions').countDocuments()).toBe(0);
  expect((await db.collection('coupons').findOne()).times_used).toBe(0);
});
test('one available use yields one matching order and ledger entry', async () => {
  const outcomes = await Promise.allSettled([submit('QA-B'), submit('QA-C')]);
  expect(outcomes.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(await db.collection('sales').countDocuments()).toBe(1);
  expect(await db.collection('coupon_redemptions').countDocuments()).toBe(1);
  const sale = await db.collection('sales').findOne();
  const ledger = await db.collection('coupon_redemptions').findOne();
  expect(String(ledger.sale_id)).toBe(String(sale._id));
  expect(ledger.discount).toBe(sale.coupon_discount);
  expect((await db.collection('coupons').findOne()).times_used).toBe(1);
});
