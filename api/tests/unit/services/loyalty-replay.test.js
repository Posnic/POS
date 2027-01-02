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
