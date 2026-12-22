'use strict';

const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { loyaltyCheckout } = require('../../../src/services/loyalty-checkout');

jest.mock('../../../src/services/data-sharing', () => ({
  scopeBranch: async (_, branchId) => branchId,
}));

let mongo, client, db, customer, context, claims;
const LoyaltyService = require('../../../src/services/loyalty.service');
const BaseModel = require('../../../src/models/base.model');
const service = new LoyaltyService();
service.getConfig = async () => ({
  enabled: true, redeem_points: 2, redeem_value: 1, max_redeem_percent: 50, earn_points: 1, earn_amount: 5,
});
const checkout = (points = 20, ctx = context) => loyaltyCheckout(db, service, ctx, points);
const draft = (key) => ({ customer_id: customer._id, idempotencyKey: key, loyalty_expected_value: 10 });
const document = (sale) => ({ sales_total: 10, ...sale, license: customer.license, branch_id: customer.branch_id });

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
  BaseModel.license = customer.license;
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
  await expect(entry.settle({ ...doc, _id: new ObjectId() })).resolves.toBeNull();
  await expect(entry.settle({ ...doc, sales_total: 9 })).rejects.toThrow(/unavailable/i);
  await expect(entry.settle({ ...doc, status: 'refunded' })).rejects.toThrow(/unavailable/i);
  expect((await claims.findOne({ _id: customer._id })).sale_id).toEqual(doc._id);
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

async function savedSale() {
  const entry = checkout();
  const sale = draft('retry');
  await expect(entry.price(sale, 20)).resolves.toBeUndefined();
  const doc = document({ ...sale, created_by_id: new ObjectId() });
  await entry.bind(doc);
  await db.collection('sales').insertOne(doc);
  return doc;
}

test('rejected replacement restores redeemed points without earning on the abandoned bill', async () => {
  const getDb = jest.spyOn(BaseModel, 'getDb').mockResolvedValue(db);
  try {
    const exchange = require('../../../src/services/exchange-points');
    const returns = require('../../../src/services/loyalty-return');
    const doc = await savedSale();
    await checkout().settle(doc, context);
    doc.items = [{ total_amount: 20 }];
    const branch = { branch_id: doc.branch_id, license: doc.license };
    const adjustment = await returns.quote(db, doc, 10, doc.items);
    const account = async () => (await db.collection('customers').findOne({ _id: doc.customer_id })).loyalty;
    const rules = { enabled: true, earn_amount: 5, earn_points: 1,
      tiers: [{ name: 'Base', threshold: 0, multiplier: 1 }, { name: 'Plus', threshold: 2, multiplier: 3 }] };
    const input = { wallet: await account(), rules, adjustment };
    const quote = exchange.price(input, 15);
    expect(quote.movements).toEqual({ restored: 20, removed: 2, earned: 3 });
    expect(exchange.price({ ...input, rules: { ...rules, enabled: false } }, 15).award).toBeNull();
    const id = new ObjectId();
    const plan = exchange.prepare(quote, doc.customer_id, id, context);
    const row = { returnObjId: new ObjectId(), points_reversed: 2, points_restored: 20,
      itemsTotalAmount: 10, exchange: { currencyCode: 'INR', replacement_id: String(id) } };
    expect(await exchange.reserve(db, doc, plan, adjustment)).toBe(true);
    expect(await exchange.returnReady(db, branch, plan)).toBe(true);
    expect(await exchange.returnReady(db, branch, { ...plan, token: new ObjectId() })).toBe(false);
    expect(await exchange.postReturn(db, branch, plan, doc, { ...row, points_restored: 10 })).toBe(false);
    expect((await account()).points).toBe(2);
    await Promise.all(Array.from({ length: 6 }, () => exchange.postReturn(db, branch, plan, doc, row)));
    expect(await account()).toMatchObject({ points: 20, pointsEarned: 0, pointsRedeemed: 0, tier: 'Base' });
    expect(await db.collection('loyalty_ledger').countDocuments({ customer_id: doc.customer_id })).toBe(4);
    expect(await db.collection('loyalty_ledger').countDocuments({ sale_id: id })).toBe(0);
    await exchange.release(db, branch, plan);
    expect(await exchange.postReturn(db, branch, plan, doc, row)).toBe(false);
  } finally {
    getDb.mockRestore();
  }
});

test('exchange reserves the reviewed customer and posts both receipts only once across retries', async () => {
  const getDb = jest.spyOn(BaseModel, 'getDb').mockResolvedValue(db);
  try {
    const exchange = require('../../../src/services/exchange-points');
    const returns = require('../../../src/services/loyalty-return');
    const doc = await savedSale();
    await checkout().settle(doc, context);
    doc.items = [{ total_amount: 20 }];
    const branch = { branch_id: doc.branch_id, license: doc.license };
    const adjustment = await returns.quote(db, doc, 10, doc.items);
    const account = async () => (await db.collection('customers').findOne({ _id: doc.customer_id })).loyalty;
    const rules = { enabled: true, earn_amount: 5, earn_points: 1,
      tiers: [{ name: 'Base', threshold: 0, multiplier: 1 }, { name: 'Plus', threshold: 2, multiplier: 3 }] };
    const input = { wallet: await account(), rules, adjustment };
    const quote = exchange.price(input, 15);
    expect(quote.movements).toEqual({ restored: 20, removed: 2, earned: 3 });
    expect(exchange.price({ ...input, rules: { ...rules, enabled: false } }, 15).award).toBeNull();
    const id = new ObjectId();
    const plan = exchange.prepare(quote, doc.customer_id, id, context);
    const replacement = { ...branch, _id: id, customer_id: doc.customer_id, sales_total: 15,
      loyalty_award: plan.award, items: [{ total_amount: 15 }] };
    const row = { returnObjId: new ObjectId(), points_reversed: 2, points_restored: 20,
      itemsTotalAmount: 10, exchange: { currencyCode: 'INR' } };
    expect(await exchange.reserve(db, doc, plan, { ...adjustment, restored: 5 })).toBe(false);
    expect(await exchange.reserve(db, doc, { ...plan, before: 100 }, adjustment)).toBe(false);
    expect(await exchange.reserve(db, doc, plan, adjustment)).toBe(true);
    expect(await exchange.reserve(db, doc, plan, adjustment)).toBe(false);
    const post = (bill = replacement) => exchange.post(db, branch, plan, doc, bill, row);
    expect(await post({ ...replacement, customer_id: new ObjectId() })).toBe(false);
    expect((await account()).points).toBe(2);
    await Promise.all(Array.from({ length: 6 }, () => post()));
    expect(await account()).toMatchObject({ points: 23, pointsEarned: 3, pointsRedeemed: 0, tier: 'Plus' });
    expect(await db.collection('loyalty_ledger').countDocuments({ customer_id: doc.customer_id })).toBe(5);
    await exchange.release(db, branch, plan);
    expect(await post()).toBe(false);
    expect((await returns.quote(db, replacement, 15, replacement.items)).points).toBe(3);
  } finally {
    getDb.mockRestore();
  }
});

test.each(['before', 'partial', 'complete'])('recover %s posting only on the original receipt', async stage => {
  const getDb = jest.spyOn(BaseModel, 'getDb').mockResolvedValue(db);
  try {
    const returns = require('../../../src/services/loyalty-return');
    const doc = await savedSale();
    await checkout().settle(doc, context);
    const userId = new ObjectId();
    const scope = { ...context, userId, customerAccess: true };
    const items = [{ total_amount: 20 }];
    const plan = await returns.quote(db, { ...doc, items }, 10, items);
    const returnObjId = new ObjectId();
    const row = { returnObjId, itemsTotalAmount: 10, returnValue: items, points_reversed: 2,
      points_restored: 20, review_required: ['loyalty', 'stock', 'register'] };
    const fields = { items_return: [{ returnArray: row }], items: [], items_return_total: 10,
      sale_process: 'FullReturn', payment_status: 'Paid' };
    const sales = db.collection('sales');
    const match = { _id: doc._id };
    await sales.updateOne(match, { $set: fields });
    if (stage === 'complete') await returns.post(db, doc, plan, returnObjId, scope);
    if (stage === 'partial') {
      const original = LoyaltyService.prototype._entry;
      const spy = jest.spyOn(LoyaltyService.prototype, '_entry').mockImplementationOnce(original)
        .mockRejectedValueOnce(new Error('interrupted'));
      await expect(returns.post(db, doc, plan, returnObjId, scope)).rejects.toThrow('interrupted');
      spy.mockRestore();
    }
    const command = { id: String(doc._id), returnId: String(returnObjId), points: 2, restored: 20 };
    for (const bad of [{ customerAccess: false }, { branchId: new ObjectId() }, { licenseId: new ObjectId() }])
      expect(await returns.finish(db, { ...scope, ...bad }, command)).toBe(false);
    for (const bad of [{ points: 1 }, { restored: 21 }, { returnId: String(new ObjectId()) }])
      expect(await returns.finish(db, scope, { ...command, ...bad })).toBe(false);
    const sale = await sales.findOne(match);
    expect(await returns.recovery(db, { ...sale, return_refund_lock: { token: 'busy' } })).toBeNull();
    expect(await returns.recovery(db, { ...sale, items_return_total: 9 })).toBeNull();
    expect(await returns.finish(db, scope, command)).toBe(true);
    expect(await returns.finish(db, scope, command)).toBe(false);
    const fixed = await sales.findOne(match);
    expect(fixed.items_return[0].returnArray.review_required).toEqual(['stock', 'register']);
    expect(fixed.items_return[0].returnArray.points_recovery.user_id).toEqual(userId);
    expect(await db.collection('loyalty_ledger').countDocuments({ sale_id: doc._id })).toBe(4);
    expect(await claims.findOne({ _id: customer._id })).toBeNull();
    const buyer = await db.collection('customers').findOne({ _id: customer._id });
    expect(buyer.loyalty).toMatchObject({ points: 20, pointsEarned: 0, pointsRedeemed: 0 });
  } finally {
    getDb.mockRestore();
  }
});

test('redeemed points return cumulatively across uneven refunds without replaying the award', async () => {
  const getDb = jest.spyOn(BaseModel, 'getDb').mockResolvedValue(db);
  try {
    const returns = require('../../../src/services/loyalty-return');
    const doc = await savedSale();
    doc.items = [6.67, 6.67, 6.66].map(total_amount => ({ total_amount }));
    doc.items_return = [];
    const first = [doc.items[0]];
    expect(await returns.quote(db, doc, 3.33, first)).toBe(false);
    await checkout().settle(doc, context);
    const buyers = db.collection('customers');
    await buyers.updateOne({ _id: customer._id }, { $set: { branch_id: new ObjectId() } });
    expect(await returns.quote(db, doc, 3.33, first)).toBe(false);
    await buyers.updateOne({ _id: customer._id }, { $set: { branch_access: [{ branch_id: doc.branch_id }] } });
    expect(await returns.quote(db, { ...doc, loyalty_redeem_points: 19 }, 3.33, first)).toBe(false);
    expect(await returns.quote(db, { ...doc, loyalty_award: { ...doc.loyalty_award, debit: new ObjectId() } },
      3.33, first)).toBe(false);
    for (const [index, amount] of [3.33, 3.34, 3.33].entries()) {
      const returned = [doc.items[0]];
      const plan = await returns.quote(db, doc, amount, returned);
      expect(plan).toMatchObject({ restored: [7, 6, 7][index], points: [1, 1, 0][index] });
      const id = new ObjectId();
      await Promise.all(Array.from({ length: 4 }, () => returns.post(db, doc, plan, id, context)));
      doc.items_return.push({ returnArray: { returnObjId: id, returnValue: returned,
        points_restored: plan.restored, points_reversed: plan.points } });
      doc.items_return_total = [3.33, 6.67, 10][index];
      doc.items.shift();
      if (!index) {
        doc.items_return[0].returnArray.points_restored++;
        expect(await returns.quote(db, doc, 3.34, [doc.items[0]])).toBe(false);
        doc.items_return[0].returnArray.points_restored--;
      }
    }
    const buyer = await db.collection('customers').findOne({ _id: customer._id });
    expect(buyer.loyalty).toMatchObject({ points: 20, pointsEarned: 0, pointsRedeemed: 0 });
    const ledger = await db.collection('loyalty_ledger').find({ sale_id: doc._id, type: 'reverse' }).toArray();
    expect(ledger.map(row => row.points)).toEqual([7, -1, 6, -1, 7]);
    expect(ledger.filter(row => row.points > 0).reduce((sum, row) => sum + row.value, 0)).toBe(10);
    expect(await claims.findOne({ _id: customer._id })).toBeNull();
  } finally {
    getDb.mockRestore();
  }
});

test('parallel retries settle one wallet and one pair of entries under the original cashier', async () => {
  const doc = await savedSale();
  const replies = await Promise.all(Array.from({ length: 8 }, () => checkout().settle(doc, context)));
  expect(replies.filter(Boolean)).toHaveLength(1);
  const wallet = (await db.collection('customers').findOne({ _id: customer._id })).loyalty;
  expect(wallet).toMatchObject({ points: 2, pointsEarned: 2, pointsRedeemed: 20, lastRedemptionSale: doc._id });
  const rows = await db.collection('loyalty_ledger').find({ sale_id: doc._id }).sort({ date: 1 }).toArray();
  expect(rows.map(r => [r.points, r.balance_after])).toEqual([[-20, 0], [2, 2]]);
  for (const row of rows) {
    expect(row.changed_by_id).toEqual(doc.created_by_id);
    expect(row.license).toEqual(customer.license);
  }
  await expect(checkout().settle(doc, context)).resolves.toBeNull();
  await expect(checkout().receipt(doc)).resolves.toEqual({ redeemed: 20, earned: 2, balance: 2 });
  await expect(checkout().receipt({ ...doc, branch_id: new ObjectId() })).resolves.toBeNull();
  await expect(checkout().receipt({ ...doc, status: 'refunded' })).resolves.toBeNull();
});

test('a changed wallet, wrong scope, reversed sale or missing plan leaves the claim for review', async () => {
  const doc = await savedSale();
  for (const change of [{ license: new ObjectId() }, { branch_id: new ObjectId() },
    { status: 'refunded' }, { loyalty_redeem_points: 10 }, { loyalty_redeem_value: 1 }]) {
    await expect(checkout().settle({ ...doc, ...change }, context)).rejects.toThrow(/unavailable/i);
  }
  const customers = db.collection('customers');
  const key = { _id: customer._id };
  await customers.updateOne(key, { $inc: { 'loyalty.points': 3 } });
  await expect(checkout().settle(doc, context)).rejects.toThrow(/unavailable/i);
  await customers.updateOne(key, { $inc: { 'loyalty.points': -3 } });
  await claims.updateOne(key, { $unset: { posting: '' } });
  await expect(checkout().settle(doc, context)).rejects.toThrow(/unavailable/i);
  expect(await claims.findOne(key)).toBeTruthy();
  expect((await customers.findOne(key)).loyalty).toEqual({ points: 20 });
  expect(await db.collection('loyalty_ledger').countDocuments({ sale_id: doc._id })).toBe(0);
});

describe('reversing a completed loyalty sale on its issuer', () => {
  let sale, ledger, buyer, current, reverse;
  beforeEach(async () => {
    jest.spyOn(BaseModel, 'getDb').mockResolvedValue(db);
    sale = new ObjectId();
    ledger = db.collection('loyalty_ledger');
    buyer = { _id: customer._id, license: customer.license };
    current = async () => (await db.collection('customers').findOne(buyer)).loyalty;
    reverse = () => service.reverse(sale, context);
    await db.collection('customers').updateOne(buyer, { $set: {
      loyalty: { points: 80, pointsEarned: 10, pointsRedeemed: 30 },
    } });
    const common = { sale_id: sale, customer_id: customer._id, branch_id: customer.branch_id, license: customer.license };
    await ledger.insertMany([{ ...common, type: 'earn', points: 10, value: 50 },
      { ...common, type: 'redeem', points: -30, value: 15 }]);
  });
  afterEach(() => jest.restoreAllMocks());

  test('partial returns use the issued tier and reject incomplete or ambiguous histories', async () => {
    const returns = require('../../../src/services/loyalty-return');
    const receipt = document({ _id: new ObjectId(), customer_id: customer._id, sales_total: 19.99 });
    await db.collection('sales').insertOne(receipt);
    await service.earn(customer._id, {
      saleId: receipt._id, amount: receipt.sales_total, recordAward: true, ctx: context,
      config: { enabled: true, earn_points: 1, earn_amount: 5, earn_rounding: 'floor', min_spend: 0,
        tiers: [{ threshold: 0, multiplier: 1 }, { threshold: 10, multiplier: 2 }] },
    });
    const bill = await db.collection('sales').findOne({ _id: receipt._id });
    expect(bill.loyalty_award.points).toBe(7);
    expect(await returns.quote(db, { ...bill, customer_id: 'invalid' }, 5)).toBe(false);
    expect(await returns.quote(db, { ...bill, branch_id: new ObjectId() }, 5)).toBe(false);
    expect(await returns.quote(db, { ...bill, loyalty_redeem_points: 1 }, 5)).toBe(false);
    expect(await returns.quote(db, { ...bill, loyalty_award: undefined }, 5)).toBeNull();
    expect(await returns.quote(db, { ...bill, items_return_total: 5 }, 5)).toBe(false);
    await claims.insertOne({ ...buyer, expires: new Date(Date.now() + 60000) });
    expect(await returns.quote(db, bill, 5)).toBe(false);
    await claims.updateOne(buyer, { $set: { expires: new Date(0) } });
    const plan = await returns.quote(db, bill, 4.99);
    expect(plan.points).toBe(1);
    const returnObjId = new ObjectId();
    await returns.post(db, bill, plan, returnObjId, context);
    await returns.post(db, bill, plan, returnObjId, context);
    expect((await current()).points).toBe(86);
    expect(await returns.quote(db, bill, 5)).toBe(false);
    const row = { returnObjId, points_reversed: 1 };
    const partial = { ...bill, items_return_total: 4.99, items_return: [{ returnArray: row }] };
    expect((await returns.quote(db, partial, 15)).points).toBe(6);
    row.review_required = ['loyalty'];
    expect(await returns.quote(db, partial, 15)).toBe(false);
    expect(await claims.findOne(buyer)).toBeNull();
  });

  test('restoring redeemed points decreases lifetime redemption and never changes a second time', async () => {
    expect((await reverse()).data.reversed).toBe(2);
    expect(await current()).toMatchObject({ points: 100, pointsEarned: 0, pointsRedeemed: 0 });
    expect((await reverse()).data.reversed).toBe(0);
    expect(await current()).toMatchObject({ points: 100, pointsEarned: 0, pointsRedeemed: 0 });
  });

  test('concurrent callbacks apply each inverse movement exactly once', async () => {
    await Promise.all(Array.from({ length: 8 }, reverse));
    expect(await ledger.countDocuments({ sale_id: sale, type: 'reverse' })).toBe(2);
    expect((await current()).points).toBe(100);
    expect(await claims.findOne(buyer)).toBeNull();
  });

  test('a lost second ledger write can finish without repeating either balance change', async () => {
    const entry = service._entry.bind(service);
    const fail = jest.spyOn(service, '_entry').mockImplementationOnce(entry)
      .mockRejectedValueOnce(Error('interrupted ledger'));
    await expect(reverse()).rejects.toThrow(/interrupted ledger/);
    fail.mockRestore();
    expect((await current()).points).toBe(100);
    expect(await checkout().price(draft('competing'), 20)).toMatch(/another sale/i);
    await reverse();
    expect(await ledger.countDocuments({ sale_id: sale, type: 'reverse' })).toBe(2);
    expect(await current()).toMatchObject({ points: 100, pointsEarned: 0, pointsRedeemed: 0 });
    expect(await claims.findOne(buyer)).toBeNull();
  });

  test('a different branch, another tenant and an unresolved checkout cannot change the balance', async () => {
    await service.reverse(sale, { ...context, branchId: new ObjectId() });
    expect((await current()).points).toBe(80);
    await claims.insertOne({ ...buyer, branch_id: context.branchId, sale_id: new ObjectId() });
    await expect(reverse()).rejects.toThrow(/review/i);
    expect((await current()).points).toBe(80);
    await claims.deleteOne(buyer);
    await db.collection('customers').updateOne(buyer, { $set: { license: new ObjectId() } });
    await expect(reverse()).rejects.toThrow(/review/i);
    expect(await ledger.countDocuments({ sale_id: sale, type: 'reverse' })).toBe(0);
  });
});
