'use strict';
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const BaseModel = require('../../../src/models/base.model');
const orders = require('../../../src/repositories/sale.repository');
jest.setTimeout(90000);

test('online checkout saves the capped total once and leaves the ordinary basket unchanged', async () => {
  const repl = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  const client = new MongoClient(repl.getUri());
  const previous = BaseModel.license;
  const license = new ObjectId();
  const branch_id = new ObjectId();
  const item = new ObjectId();
  try {
    await client.connect();
    const db = client.db('synthetic_checkout');
    BaseModel.license = license;
    jest.spyOn(BaseModel, 'getDb').mockResolvedValue(db);
    let number = 0;
    jest.spyOn(orders, 'generateSalesIdForBranch').mockImplementation(async () => 'QA-' + ++number);
    await db.collection('branches').insertOne({
      _id: branch_id,
      license,
      name: 'Test shop',
      online_ordering: { store_id: 'QAFOOD', mode: 'order' },
    });
    await db.collection('items').insertOne({
      _id: item,
      branch_id,
      license,
      name: 'Rice',
      selling_price: 100,
      tax: 0,
      tax_type: 'exclusive',
    });
    await db.collection('coupons').insertOne({
      branch_id,
      license,
      code: 'QA25',
      active: true,
      type: 'percent',
      value: 25,
      max_discount: 20,
      usage_limit: 1,
      times_used: 0,
    });
    const basket = {
      branch: String(branch_id),
      dine_type: 'Take away',
      order: 'Take away',
      items: [{ item_id: String(item), item_quantity: 1 }],
      coupon_code: 'QA25',
      idempotencyKey: 'qa-first-order',
    };
    const placed = await orders.createOnlineOrder(basket);
    if (!placed.status) throw Error(placed.message);
    const sale = await db.collection('sales').findOne({ license, branch_id });
    expect(sale).toMatchObject({ sales_total: 80, coupon_discount: 20 });
    const retry = await orders.createOnlineOrder(basket);
    expect(retry.status).toBe(true);
    const next = await orders.createOnlineOrder({ ...basket, idempotencyKey: 'qa-second-order' });
    expect(next.status).toBe(false);
    expect(next.data.state).toBe('coupon_refused');
    expect(await db.collection('sales').countDocuments()).toBe(1);
    const plain = await orders.createOnlineOrder({
      ...basket,
      coupon_code: '',
      idempotencyKey: 'qa-plain-order',
    });
    expect(plain.status).toBe(true);
    expect(await db.collection('sales').countDocuments({ sales_total: 100 })).toBe(1);
    expect(await db.collection('coupon_redemptions').countDocuments()).toBe(1);
    expect(
      await db.collection('coupon_redemptions').countDocuments({ sale_id: sale._id, discount: 20 })
    ).toBe(1);
    expect((await db.collection('coupons').findOne()).times_used).toBe(1);
  } finally {
    jest.restoreAllMocks();
    BaseModel.license = previous;
    await client.close();
    await repl.stop();
  }
});
