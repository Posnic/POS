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
    BaseModel.license = null;
    jest.spyOn(BaseModel, 'getDb').mockResolvedValue(db);
    jest.spyOn(BaseModel.prototype, 'initializeDB').mockResolvedValue(db);
    jest
      .spyOn(BaseModel.prototype, 'getCollection')
      .mockImplementation(async (name) => db.collection(name));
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
    const controller = require('../../../src/controllers/online-ordering.controller');
    // The public ordering page has no signed-in till. Resolve the shop from its address.
    let offer;
    await controller.previewCoupon(
      { params: { storeId: 'QAFOOD' }, body: { code: 'QA25' } },
      {
        status() {
          return this;
        },
        json(payload) {
          offer = payload;
        },
      }
    );
    expect(offer).toMatchObject({
      type: 'success',
      data: { code: 'QA25', value: 25, max_discount: 20 },
    });
    expect(BaseModel.license).toBeNull();
    const checkout = async (body) => {
      const req = {
        params: { storeId: String(branch_id) },
        body: structuredClone(body),
        headers: {},
        get: () => '',
        ip: '127.0.0.1',
      };
      const response = { statusCode: 200 };
      await controller.createOrder(req, {
        status(code) {
          response.statusCode = code;
          return this;
        },
        json(payload) {
          Object.assign(response, payload);
        },
      });
      return response;
    };
    const preview = await checkout(basket);
    expect(preview.statusCode).toBe(409);
    expect(preview.data).toMatchObject({ state: 'coupon_review', total: 80, saving: 20 });
    const newQuote = await orders.createOnlineOrder(
      {
        ...basket,
        coupon_review: preview.data.reference,
        items: [{ item_id: String(item), item_quantity: 2 }],
      },
      { reviewCoupon: true }
    );
    expect(newQuote.data).toMatchObject({ state: 'coupon_review', total: 180, saving: 20 });
    expect(newQuote.data.reference).not.toBe(preview.data.reference);

    const offers = db.collection('coupons');
    await offers.updateOne({ code: 'QA25' }, { $set: { max_discount: 15 } });
    const repriced = await checkout({ ...basket, coupon_review: preview.data.reference });
    expect(repriced.statusCode).toBe(409);
    expect(repriced.data).toMatchObject({ state: 'coupon_review', total: 85, saving: 15 });
    expect(repriced.data.reference).not.toBe(preview.data.reference);
    await offers.updateOne({ code: 'QA25' }, { $set: { max_discount: 20 } });

    expect(await db.collection('sales').countDocuments()).toBe(0);
    expect(await db.collection('coupon_redemptions').countDocuments()).toBe(0);
    expect((await db.collection('coupons').findOne()).times_used).toBe(0);
    basket.coupon_review = preview.data.reference;
    const [placed, concurrent] = await Promise.all([
      orders.createOnlineOrder(structuredClone(basket), { reviewCoupon: true }),
      checkout(basket),
    ]);
    expect(concurrent.statusCode).toBe(200);
    expect(concurrent.type).toBe('success');
    expect(placed.data).toMatchObject({ total: 80, discount: 20 });
    expect(concurrent.data).toMatchObject({ total: 80, discount: 20 });
    expect(concurrent.data.sale_id).toEqual(placed.data.sale_id);
    if (!placed.status) throw Error(placed.message);
    const sale = await db.collection('sales').findOne({ license, branch_id });
    expect(sale).toMatchObject({ sales_total: 80, coupon_discount: 20 });
    const retry = await orders.createOnlineOrder(basket);
    expect(retry.status).toBe(true);
    expect(retry.data.total).toBe(80);
    const changed = await orders.createOnlineOrder({
      ...basket,
      items: [{ item_id: String(item), item_quantity: 2 }],
    });
    expect(changed.status).toBe(false);
    expect(changed.data.state).toBe('coupon_refused');
    expect((await db.collection('sales').findOne({ _id: sale._id })).sales_total).toBe(80);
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

    const sales = db.collection('sales');
    await sales.updateOne(
      { _id: sale._id },
      { $set: { transaction_id: 'qa-awaiting-confirmation' } }
    );
    expect((await orders.cancelCustomerOrder(sale)).status).toBe(false);
    expect((await db.collection('coupons').findOne()).times_used).toBe(1);
    const pending = await sales.findOne({ _id: sale._id });
    const review = await orders.cancelCustomerOrder(pending);
    expect(review.data.requested).toBe(true);
    const held = await sales.findOne({ _id: sale._id });
    expect(held.cancel_requested).toBe(true);
    expect((await orders.cancelCustomerOrder(held, { alreadyKnown: true })).status).toBe(false);
    expect((await sales.findOne({ _id: sale._id })).payment_status).toBe('Unpaid');
    expect((await db.collection('coupons').findOne()).times_used).toBe(1);
    await sales.updateOne({ _id: sale._id }, { $set: { transaction_id: '', payment_pending: 80 } });
    const confirmed = await sales.findOne({ _id: sale._id });
    const cancelled = await Promise.all([
      orders.cancelCustomerOrder(confirmed, { alreadyKnown: true }),
      orders.cancelCustomerOrder(confirmed, { alreadyKnown: true }),
    ]);
    expect(cancelled.filter((outcome) => outcome.status)).toHaveLength(1);
    expect((await sales.findOne({ _id: sale._id })).payment_status).toBe('Cancelled');
    expect((await db.collection('coupons').findOne()).times_used).toBe(0);
    expect(
      await db.collection('coupon_redemptions').countDocuments({ sale_id: sale._id, voided: true })
    ).toBe(1);
    const replacement = await orders.createOnlineOrder({
      ...basket,
      idempotencyKey: 'qa-replacement',
    });
    expect(replacement.status).toBe(true);
    expect((await db.collection('coupons').findOne()).times_used).toBe(1);
    const live = await sales.findOne({ payment_status: 'Unpaid', coupon_code: 'QA25' });
    expect(live.coupon_pricing.lineDiscountMinor).toEqual([2000]);
    const change = [{ item_id: String(item), quantity: 2 }];
    const edited = await orders.changeCustomerOrderItems(live, change);
    expect(edited.status).toBe(true);
    expect(edited.data.total).toBe(180);
    expect(await sales.findOne({ _id: live._id })).toMatchObject({
      coupon_discount: 20,
      sales_total: 180,
      discount: 20,
    });
    expect(await db.collection('coupon_redemptions').findOne({ sale_id: live._id })).toMatchObject({
      discount: 20,
      bill_total: 200,
    });
    expect((await db.collection('coupons').findOne()).times_used).toBe(1);
    const stale = await orders.changeCustomerOrderItems(live, [
      { item_id: String(item), quantity: 3 },
    ]);
    expect(stale.status).toBe(false);
    expect((await sales.findOne({ _id: live._id })).sales_total).toBe(180);
    await db.collection('coupons').updateOne({ code: 'QA25' }, { $set: { min_spend: 150 } });
    const current = await sales.findOne({ _id: live._id });
    const CouponService = require('../../../src/services/coupon.service');
    expect(current.coupon_pricing.paidMinor).toBe(18000);
    const sold = current.items[0];
    const key = String(sold.line_id || sold.item_id || sold.item || sold.id || sold._id);
    const one = new Map([[key, 1]]);
    const partial = CouponService.refund(current, new Map(), one);
    expect(partial).toMatchObject({ amount: 90, remaining: 90 });
    const afterFirst = { ...current, items_return: [{ returnArray: { itemsTotalAmount: 90 } }] };
    expect(CouponService.refund(afterFirst, one, one)).toMatchObject({ amount: 90, remaining: 0 });
    const under = await orders.changeCustomerOrderItems(current, [
      { item_id: String(item), quantity: 1 },
    ]);
    expect(under.status).toBe(false);
    expect((await sales.findOne({ _id: live._id })).sales_total).toBe(180);
    expect(
      (await db.collection('coupon_redemptions').findOne({ sale_id: live._id })).bill_total
    ).toBe(200);

    // A guest can claim the second place in a two-place campaign.
    const coupons = new CouponService();
    const budgetId = new ObjectId();
    await db.collection('coupons').insertOne({
      _id: budgetId,
      branch_id,
      license,
      code: 'QA5',
      active: true,
      type: 'fixed',
      value: 5,
      min_spend: 5,
      usage_limit: 2,
      discount_budget: { total: 1000, each: 500, limit: 2 },
    });
    const quote = () => coupons.validate('QA5', { billTotal: 100, branchId: branch_id }, license);
    await sales.insertOne({ license, single_use_coupon: String(budgetId) + ':0000001' });
    const remaining = await quote();
    expect(remaining.data).toMatchObject({
      discount: 5,
      singleUseCoupon: String(budgetId) + ':0000002',
    });
    await sales.insertOne({ license, single_use_coupon: remaining.data.singleUseCoupon });
    expect((await quote()).valid).toBe(false);
  } finally {
    jest.restoreAllMocks();
    BaseModel.license = previous;
    await client.close();
    await repl.stop();
  }
});

test('line shares conserve the discount at the shop precision', () => {
  const CouponService = require('../../../src/services/coupon.service');
  const lines = [{ total: 1 }, { total: 1 }, { total: 1 }];
  expect(CouponService.allocation(lines, 1, { currencyDigits: 0 }).lineDiscountMinor).toEqual([
    0, 1, 0,
  ]);
  expect(CouponService.allocation(lines, 0.005, { currencyDigits: 3 }).lineDiscountMinor).toEqual([
    2, 1, 2,
  ]);
});

test('quantity allocation follows qualifying units and the cheapest free line, even across split prices', () => {
  const CouponService = require('../../../src/services/coupon.service');
  const { discountWeights, quote } = require('../../../src/services/coupon-quantity');
  const id = '123456789012345678901234';
  const lines = [
    { id, unit: 'each', qty: 2, total: 80 },
    { id, unit: 'each', qty: 1, total: 30 },
    { id, unit: 'case', qty: 1, total: 400 },
    { id: 'other', qty: 3, total: 270 },
  ];
  const shares = (rule) => {
    const weights = discountWeights(rule, lines);
    const { discount } = quote(rule, lines);
    const receipt = lines.map((line, i) => ({
      ...line,
      line_id: 'L' + i,
      item_quantity: line.qty,
    }));
    return CouponService.allocation(receipt, discount, { currencyDigits: 2 }, undefined, weights);
  };
  const free = shares({ kind: 'free', minimum: 2, free: 1, item: id });
  expect(free.lineDiscountMinor).toEqual([0, 3000, 0, 0]);
  expect(free.receipt.map((r) => r.paid)).toEqual([8000, 0, 40000, 27000]);
  expect(shares({ kind: 'percent', minimum: 3, percent: 10 }).lineDiscountMinor).toEqual([
    800, 300, 0, 2700,
  ]);
  expect(
    shares({ kind: 'selection', minimum: 1, percent: 15, items: [id] }).lineDiscountMinor
  ).toEqual([1200, 450, 6000, 0]);
});
