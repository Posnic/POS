'use strict';

const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const BaseModel = require('../../../src/models/base.model');
const LoyaltyService = require('../../../src/services/loyalty.service');
const { LEDGER_TYPE } = require('../../../src/constants/loyalty.constants');

let mem, client, db, customers;
const license = new ObjectId();
beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  client = await MongoClient.connect(mem.getUri());
  db = client.db('loyalty_replay');
  customers = db.collection('customers');
  jest.spyOn(BaseModel, 'getDb').mockResolvedValue({
    collection: (name) => (name === 'customers' ? customers : db.collection(name)),
  });
  BaseModel.license = license;
}, 60000);

afterAll(async () => {
  jest.restoreAllMocks();
  await client?.close();
  await mem?.stop();
});

test.each(
  [LEDGER_TYPE.EARN, LEDGER_TYPE.REDEEM].flatMap((type) => [
    [type, 0.5, 0.5],
    [type, 1, 0.5],
    [type, 0.5, 1],
  ])
)(
  'a delayed %s reversal at share %s after %s cannot change points twice',
  async (type, delayed, first) => {
    const sale = new ObjectId(),
      customer = new ObjectId(),
      source = new ObjectId();
    const earned = type === LEDGER_TYPE.EARN;
    const counter = earned ? 'pointsEarned' : 'pointsRedeemed';
    await customers.insertOne({ _id: customer, license, loyalty: { points: 100, [counter]: 40 } });
    const ledger = db.collection('loyalty_ledger');
    await ledger.insertOne({
      _id: source,
      license,
      sale_id: sale,
      customer_id: customer,
      type,
      points: earned ? 40 : -40,
      value: 20,
    });
    const reverse = (share) =>
      new LoyaltyService().reverse(sale, {}, { returnedShare: share, returnId: 'test-' + share });
    // Hold the first worker after it read the ledger, then let another worker
    // publish the reversal and remove its pending instruction before resuming.
    const write = customers.findOneAndUpdate.bind(customers);
    const spy = jest
      .spyOn(customers, 'findOneAndUpdate')
      .mockImplementationOnce(async (...args) => {
        await reverse(first);
        return write(...args);
      });
    try {
      await reverse(delayed);
    } finally {
      spy.mockRestore();
    }
    const balance = async () => (await customers.findOne({ _id: customer })).loyalty;
    const count = () => ledger.countDocuments({ sale_id: sale, type: LEDGER_TYPE.REVERSE });
    const expected = 40 * Math.max(delayed, first);
    expect((await balance()).points).toBe(100 + (earned ? -expected : expected));
    expect((await balance())[counter]).toBe(40 - expected);
    expect(await count()).toBe(first < delayed ? 2 : 1);
    await reverse(1);
    await reverse(1);
    expect((await balance()).points).toBe(earned ? 60 : 140);
    expect((await balance())[counter]).toBe(0);
    expect(await count()).toBe(first === 1 ? 1 : 2);
  }
);

test.each(['ordinary', 'interrupted'])(
  'full cancellation restores earned and redeemed totals once (%s)',
  async (mode) => {
    const sale = new ObjectId(),
      customer = new ObjectId();
    const svc = new LoyaltyService();
    const ledger = db.collection('loyalty_ledger');
    await customers.insertOne({
      _id: customer,
      license,
      loyalty: { points: 80, pointsEarned: 10, pointsRedeemed: 30 },
    });
    const original = { license, customer_id: customer, sale_id: sale };
    await ledger.insertMany([
      { ...original, type: LEDGER_TYPE.EARN, points: 10, value: 0 },
      { ...original, type: LEDGER_TYPE.REDEEM, points: -30, value: 30 },
    ]);
    if (mode === 'interrupted') {
      const spy = jest.spyOn(svc, '_entry').mockRejectedValueOnce(new Error('ledger offline'));
      await expect(svc.reverse(sale)).rejects.toThrow('ledger offline');
      spy.mockRestore();
    }
    const result = await svc.reverse(sale);
    expect(result.status).toBe(true);
    if (mode === 'ordinary') expect(result.data.reversed).toBe(2);
    await svc.reverse(sale);
    expect((await customers.findOne({ _id: customer })).loyalty).toMatchObject({
      points: 100,
      pointsEarned: 0,
      pointsRedeemed: 0,
    });
    expect(await ledger.countDocuments({ ...original, type: LEDGER_TYPE.REVERSE })).toBe(2);
    expect((await svc.reverse(sale)).data.reversed).toBe(0);
  }
);

test('a mismatched wallet license cannot receive a cancellation', async () => {
  const sale = new ObjectId(),
    customer = new ObjectId();
  await customers.insertOne({ _id: customer, license: new ObjectId(), loyalty: { points: 80 } });
  const ledger = db.collection('loyalty_ledger');
  await ledger.insertOne({
    license,
    customer_id: customer,
    sale_id: sale,
    type: LEDGER_TYPE.EARN,
    points: 10,
  });
  await expect(new LoyaltyService().reverse(sale)).rejects.toThrow('Cannot reconcile');
  expect((await customers.findOne({ _id: customer })).loyalty.points).toBe(80);
  expect(await ledger.countDocuments({ sale_id: sale })).toBe(1);
});

test('a pre-upgrade reversal without a source id remains final', async () => {
  const sale = new ObjectId(),
    customer = new ObjectId();
  const row = { license, customer_id: customer, sale_id: sale };
  await customers.insertOne({ _id: customer, license, loyalty: { points: 100, pointsEarned: 0 } });
  const ledger = db.collection('loyalty_ledger');
  await ledger.insertMany([
    { ...row, type: LEDGER_TYPE.EARN, points: 10 },
    { ...row, type: LEDGER_TYPE.REVERSE, points: -10 },
  ]);
  expect((await new LoyaltyService().reverse(sale)).data.reversed).toBe(0);
  expect((await customers.findOne({ _id: customer })).loyalty.points).toBe(100);
  expect(await ledger.countDocuments(row)).toBe(2);
});

test('concurrent full cancellations restore one wallet once', async () => {
  const sale = new ObjectId(),
    customer = new ObjectId();
  const row = { license, customer_id: customer, sale_id: sale };
  await customers.insertOne({
    _id: customer,
    license,
    loyalty: { points: 80, pointsEarned: 10, pointsRedeemed: 30 },
  });
  const ledger = db.collection('loyalty_ledger');
  await ledger.insertMany([
    { ...row, type: LEDGER_TYPE.EARN, points: 10 },
    { ...row, type: LEDGER_TYPE.REDEEM, points: -30 },
  ]);
  await Promise.all(Array.from({ length: 6 }, () => new LoyaltyService().reverse(sale)));
  expect((await customers.findOne({ _id: customer })).loyalty).toMatchObject({
    points: 100,
    pointsEarned: 0,
    pointsRedeemed: 0,
    pendingReversals: {},
  });
  expect(await ledger.countDocuments({ ...row, type: LEDGER_TYPE.REVERSE })).toBe(2);
});

test('only a cancelled sale with unfinished work can resume at the original outlet', async () => {
  const sale = new ObjectId(),
    customer = new ObjectId(),
    branchId = new ObjectId();
  const row = { license, customer_id: customer, sale_id: sale, branch_id: branchId };
  const ledger = db.collection('loyalty_ledger');
  await customers.insertOne({
    _id: customer,
    license,
    loyalty: { points: 80, pointsEarned: 10, pointsRedeemed: 30 },
  });
  await ledger.insertMany([
    { ...row, type: LEDGER_TYPE.EARN, points: 10 },
    { ...row, type: LEDGER_TYPE.REDEEM, points: -30 },
  ]);
  const svc = new LoyaltyService();
  const resume = (outlet = branchId) =>
    new LoyaltyService().reverseCancellation(String(sale), { branchId: outlet }, { resume: true });
  expect(await resume()).toBe(false);
  jest.spyOn(svc, '_entry').mockRejectedValueOnce(new Error('ledger unavailable'));
  await expect(svc.reverseCancellation(sale, { branchId })).rejects.toThrow('ledger unavailable');
  const interrupted = await customers.findOne({ _id: customer });
  expect(await resume(new ObjectId())).toBe(false);
  await db.collection('sales').insertOne({ _id: sale, license, branch_id: branchId });
  expect(await resume()).toBe(false);
  await db.collection('sales').deleteOne({ _id: sale });
  expect(await customers.findOne({ _id: customer })).toEqual(interrupted);
  await Promise.all([resume(), resume(), resume()]);
  expect(await resume()).toBe(false);
  expect((await customers.findOne({ _id: customer })).loyalty).toMatchObject({
    points: 100,
    pointsEarned: 0,
    pointsRedeemed: 0,
    pendingReversals: {},
  });
  expect(await ledger.countDocuments({ ...row, type: LEDGER_TYPE.REVERSE })).toBe(2);
  expect(await ledger.countDocuments({ ...row, cancellation_pending: { $exists: true } })).toBe(0);
});

test('loyalty lookups reject structured identifiers and preserve legacy string branches', async () => {
  const svc = new LoyaltyService();
  await expect(svc.getConfig({ branch: 'other' })).rejects.toThrow(TypeError);
  await expect(svc.reverse([new ObjectId()])).rejects.toThrow(TypeError);
  await db.collection('loyalty_config').insertOne({ license, branch_id: 'legacy', earn_points: 7 });
  expect((await svc.getConfig('legacy')).earn_points).toBe(7);
});

test('invalid pending ledger identity cannot acknowledge a customer reversal', async () => {
  const sale = new ObjectId();
  const customer = new ObjectId();
  const pending = { saleId: sale, entryId: { invalid: true } };
  await customers.insertOne({
    _id: customer,
    license,
    loyalty: { points: 10, pendingReversals: { saved: pending } },
  });
  const ledger = db.collection('loyalty_ledger');
  await ledger.insertOne({
    license,
    customer_id: customer,
    sale_id: sale,
    type: LEDGER_TYPE.EARN,
    points: 10,
  });
  await expect(new LoyaltyService().reverse(sale)).rejects.toThrow(TypeError);
  expect((await customers.findOne({ _id: customer })).loyalty.pendingReversals.saved).toEqual(
    pending
  );
  expect(await ledger.countDocuments({ sale_id: sale })).toBe(1);
});
