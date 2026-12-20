jest.mock('../../../src/models/base.model', () => ({ getDb: jest.fn() }));

const { ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const BaseModel = require('../../../src/models/base.model');
const review = require('../../../src/services/sale-register-review');

describe('register review on a replayed sale', () => {
  let server, connection;
  const sale = {
    _id: new ObjectId(),
    license: new ObjectId(),
    branch_id: new ObjectId(),
    cashregister_id: new ObjectId(),
  };
  const retry = () => review(sale, sale.branch_id, sale.license);

  beforeAll(async () => {
    server = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(server.getUri('sale-replay')).asPromise();
  }, 60000);

  afterAll(async () => {
    await connection?.close();
    await server?.stop();
  });

  test('an unlinked sale needs no lookup and a read failure preserves the warning', async () => {
    BaseModel.getDb.mockRejectedValueOnce(new Error('drawer unavailable'));
    expect(await review({})).toBe(false);
    expect(await review({ register_review_required: true })).toBe(true);
    expect(await retry()).toBe(true);
  });

  test('only one link on the original scoped register clears the warning', async () => {
    BaseModel.getDb.mockResolvedValue(connection.db);
    const shifts = connection.db.collection('cashregister');
    const link = { sale_id: String(sale._id) };
    const shift = {
      _id: sale.cashregister_id,
      branch_id: sale.branch_id,
      license: sale.license,
      register_status: 'Closed',
      register_sales: [link],
    };
    await shifts.insertOne({ ...shift, _id: new ObjectId(), register_status: 'Opened' });
    expect(await retry()).toBe(true);
    await shifts.insertOne(shift);
    expect(await retry()).toBe(false);
    for (const override of [
      { branch_id: new ObjectId() },
      { license: new ObjectId() },
      { register_sales: [{ sales_id: new ObjectId() }] },
      { register_sales: [link, { sales_id: sale._id }] },
    ]) {
      const doc = { ...shift, ...override };
      await shifts.replaceOne({ _id: shift._id }, doc);
      expect(await retry()).toBe(true);
      expect(await shifts.findOne({ _id: shift._id })).toEqual(doc);
    }
  });
});
