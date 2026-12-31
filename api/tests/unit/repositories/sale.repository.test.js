'use strict';

/**
 * Unit tests for src/repositories/sales.repository.js
 * SINGLETON export — module.exports = new SalesRepository()
 * ~9045 lines, 25+ methods, uses both Mongoose models and native MongoDB driver
 */

jest.mock('mongoose', () => {
  const ObjectIdMock = jest.fn((id) => ({
    toString: () => String(id),
    toHexString: () => String(id),
    equals: (o) => String(id) === String(o),
  }));
  ObjectIdMock.isValid = jest.fn(() => true);
  return { Types: { ObjectId: ObjectIdMock }, Schema: { Types: { ObjectId: ObjectIdMock } } };
});

jest.mock('mongodb', () => {
  const m = jest.fn((id) => ({ toString: () => String(id), toHexString: () => String(id) }));
  m.isValid = jest.fn(() => true);
  return { ObjectId: m };
});

jest.mock('../../../src/utils/helpers', () => ({
  formatDate: jest.fn((d) => (d ? new Date(d).toISOString() : null)),
}));

jest.mock('../../../src/constants', () => ({
  PAYMENT_STATUS: { PAID: 'paid', UNPAID: 'unpaid', PARTIAL: 'partial', PENDING: 'pending' },
  SALE_STATUS: { ACTIVE: 'active', CANCELLED: 'cancelled' },
}));

jest.mock('../../../src/repositories/stock-log.repository', () =>
  jest.fn().mockImplementation(() => ({
    createStockLog: jest.fn().mockResolvedValue({ status: true }),
  }))
);

const collections = {};
const mkCol = () => ({
  findOne: jest.fn().mockResolvedValue(null),
  find: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
  findOneAndUpdate: jest.fn().mockResolvedValue(null),
  createIndex: jest.fn().mockResolvedValue('ok'),
  updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
  updateMany: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
  deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
  countDocuments: jest.fn().mockResolvedValue(0),
  aggregate: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
  insertOne: jest.fn().mockResolvedValue({ insertedId: 'fake-id' }),
});

jest.mock('../../../src/models/base.model', () => {
  const mkColLocal = () => ({
    findOne: jest.fn().mockResolvedValue(null),
    find: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
    findOneAndUpdate: jest.fn().mockResolvedValue(null),
    createIndex: jest.fn().mockResolvedValue('ok'),
    updateOne: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    updateMany: jest.fn().mockResolvedValue({ matchedCount: 1, modifiedCount: 1 }),
    deleteMany: jest.fn().mockResolvedValue({ deletedCount: 1 }),
    countDocuments: jest.fn().mockResolvedValue(0),
    aggregate: jest.fn().mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) }),
    insertOne: jest.fn().mockResolvedValue({ insertedId: 'fake-id' }),
  });

  const db = {
    collection: jest.fn().mockImplementation((name) => {
      if (!collections[name]) collections[name] = mkColLocal();
      return collections[name];
    }),
  };

  function MockBaseModel(c) {
    this.collectionName = c;
  }
  MockBaseModel.prototype.getCollection = jest.fn().mockImplementation((name) => {
    if (!collections[name]) collections[name] = mkColLocal();
    return Promise.resolve(collections[name]);
  });
  MockBaseModel.prototype.getDb = jest.fn().mockResolvedValue(db);
  MockBaseModel.prototype.changeLog = jest.fn().mockResolvedValue({});
  MockBaseModel.prototype.startingDate = jest.fn((d) => (d ? new Date(d) : new Date('2026-01-01')));
  MockBaseModel.prototype.endingDate = jest.fn((d) => (d ? new Date(d) : new Date('2026-12-31')));
  MockBaseModel.getDb = jest.fn().mockResolvedValue(db);
  MockBaseModel.license = null;
  MockBaseModel.currentBranch = null;
  MockBaseModel.loggedUser = null;
  MockBaseModel.loggedUserName = null;
  MockBaseModel.currentTimeZone = 'Asia/Kolkata';
  MockBaseModel.deletedDocumentBackup = jest.fn().mockResolvedValue({});
  MockBaseModel.simplifyFields = jest.fn((doc) => ({ ...doc }));
  return MockBaseModel;
});

const createQueryMock = (result) => {
  const chain = {
    populate: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(result),
    exec: jest.fn().mockResolvedValue(result),
  };
  chain.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return chain;
};

const MockSaleModel = jest.fn().mockImplementation((data) => ({
  ...data,
  save: jest.fn().mockResolvedValue({ _id: 'sale-id', ...data }),
}));

MockSaleModel.find = jest.fn().mockReturnValue(createQueryMock([]));
MockSaleModel.findOne = jest.fn().mockReturnValue(createQueryMock(null));
MockSaleModel.findById = jest.fn().mockReturnValue(createQueryMock(null));
MockSaleModel.paginate = jest.fn().mockResolvedValue({ docs: [], totalDocs: 0, totalPages: 0 });
MockSaleModel.aggregate = jest.fn().mockResolvedValue([]);
MockSaleModel.countDocuments = jest.fn().mockResolvedValue(0);

jest.mock('../../../src/models/sale.model', () => MockSaleModel);

const salesRepository = require('../../../src/repositories/sale.repository');
const BaseModel = require('../../../src/models/base.model');
const StockLogsRepository = require('../../../src/repositories/stock-log.repository');
const mongoose = require('mongoose');

const FAKE_ID = '64f9a1c2e3b4d5e6f7000001';
const FAKE_BRANCH = '64f9a1c2e3b4d5e6f7000002';
const FAKE_LICENSE = '64f9a1c2e3b4d5e6f7000003';
const FAKE_CUSTOMER = '64f9a1c2e3b4d5e6f7000004';
const FAKE_ITEM = '64f9a1c2e3b4d5e6f7000005';

describe('wallet settlement', () => {
  test.each([
    ['INR', 2, 5, 3, 3],
    ['INR', 2, 9, 3, 3, { currencyCode: 'USD' }],
    ['INR', 2, 9, 3, 3, { currencyDigits: 3 }],
    ['JPY', 0, 500, 250, 251],
    ['KWD', 3, 1.001, 0.501, 0.501],
  ])(
    'checks the full %s selection before posting a debit',
    async (currencyCode, currencyDigits, balance, a, b, mismatch = null) => {
      const customers = {
        findOne: jest.fn().mockResolvedValue({ _id: FAKE_CUSTOMER, balance }),
        updateOne: jest.fn(),
      };
      const sale = (_id, due) => ({
        _id,
        customer_id: FAKE_CUSTOMER,
        currencyCode,
        currencyDigits,
        payment_status: 'Unpaid',
        sale_process: 'Add',
        payment_pending: due,
      });
      const sales = {
        findOne: jest
          .fn()
          .mockResolvedValueOnce(sale(FAKE_ID, a))
          .mockResolvedValueOnce({ ...sale(FAKE_ITEM, b), ...mismatch }),
        updateOne: jest.fn(),
      };
      const transaction = {
        findOne: async () => null,
        aggregate: () => ({ toArray: async () => [{ balance }] }),
        updateOne: jest.fn(),
      };
      const branches = {
        findOne: jest
          .fn()
          .mockResolvedValue({ currency_code: currencyCode, currency_digits: currencyDigits }),
      };
      BaseModel.getDb.mockResolvedValueOnce({
        collection: (name) => ({ sales, transaction, customers, branches })[name],
      });
      const result = await salesRepository.salesPaymentCloseModel({
        id: FAKE_CUSTOMER,
        license: FAKE_LICENSE,
        branch_id: FAKE_BRANCH,
        sales: [
          { id: FAKE_ID, amount: a },
          { id: FAKE_ITEM, amount: b },
        ],
      });
      expect(result.message).toBe(mismatch ? 'WALLET_CURRENCY_CHANGED' : 'WALLET_FUNDS_CHANGED');
      expect(branches.findOne).toHaveBeenCalledTimes(1);
      expect(sales.updateOne).not.toHaveBeenCalled();
      expect(transaction.updateOne).not.toHaveBeenCalled();
      expect(customers.updateOne).not.toHaveBeenCalled();
    }
  );

  test.each(['missing', 'duplicate', 'wrong amount', 'different customer'])(
    'refuses settlement if the previous wallet debit is %s',
    async (problem) => {
      const customers = {
        findOne: async () => ({ _id: FAKE_CUSTOMER, balance: 3 }),
        updateOne: jest.fn(),
      };
      const branches = { findOne: async () => ({ currency: 'INR' }) };
      const sales = {
        findOne: async () => ({
          _id: FAKE_ID,
          customer_id: FAKE_CUSTOMER,
          payment_status: 'Partialy Paid',
          sale_process: 'Add',
          currencyCode: 'INR',
          currencyDigits: 2,
          partial_balance: 2,
          wallet_amount: 2,
          payment_pending: 3,
        }),
        updateOne: jest.fn(),
      };
      const entry = {
        _id: FAKE_ITEM,
        type: 'out',
        amount: problem === 'wrong amount' ? 1 : 2,
        customer_id: problem === 'different customer' ? FAKE_ITEM : FAKE_CUSTOMER,
      };
      const entries =
        problem === 'missing' ? [] : problem === 'duplicate' ? [entry, entry] : [entry];
      const transaction = {
        find: () => ({ limit: () => ({ toArray: async () => entries }) }),
        updateOne: jest.fn(),
      };
      BaseModel.getDb.mockResolvedValueOnce({
        collection: (name) => ({ sales, transaction, customers, branches })[name],
      });
      const result = await salesRepository.salesPaymentCloseModel({
        id: FAKE_CUSTOMER,
        license: FAKE_LICENSE,
        branch_id: FAKE_BRANCH,
        sales: [{ id: FAKE_ID, amount: 3, paidamount: 2 }],
      });
      expect(result.message).toBe('order_changed');
      expect(sales.updateOne).not.toHaveBeenCalled();
      expect(transaction.updateOne).not.toHaveBeenCalled();
      expect(customers.updateOne).not.toHaveBeenCalled();
    }
  );

  test('a failed writer releases its wallet without delaying another customer', async () => {
    const { withWalletWrite } = require('../../../src/helpers/customer-wallet');
    const events = [];
    let finish;
    const gate = new Promise((resolve) => {
      finish = resolve;
    });
    const first = withWalletWrite(FAKE_LICENSE, FAKE_CUSTOMER, async () => {
      events.push('first');
      await gate;
      throw new Error('cancelled');
    });
    const second = withWalletWrite(FAKE_LICENSE, FAKE_CUSTOMER.toUpperCase(), async () =>
      events.push('second')
    );
    await withWalletWrite(FAKE_LICENSE, FAKE_ITEM, async () => events.push('other'));
    expect(events).toEqual(['first', 'other']);
    finish();
    await expect(first).rejects.toThrow('cancelled');
    await second;
    expect(events).toEqual(['first', 'other', 'second']);
  });

  test('refuses an incomplete replicated wallet before touching any sale or debit', async () => {
    const customers = {
      findOne: jest.fn().mockResolvedValue({
        _id: FAKE_CUSTOMER,
        balance: 5,
        _syncMeta: { src: 'remote' },
      }),
      updateOne: jest.fn(),
    };
    const sales = { findOne: jest.fn(), updateOne: jest.fn() };
    const transaction = { aggregate: () => ({ toArray: async () => [] }), updateOne: jest.fn() };
    BaseModel.getDb.mockResolvedValueOnce({
      collection: (name) => ({ sales, transaction, customers })[name],
    });
    const result = await salesRepository.salesPaymentCloseModel({
      id: FAKE_CUSTOMER,
      license: FAKE_LICENSE,
      branch_id: FAKE_BRANCH,
      sales: [{ id: FAKE_ID, amount: 3, paidamount: 0 }],
    });
    expect(result).toMatchObject({ status: false, message: 'WALLET_HISTORY_MISMATCH' });
    expect(sales.updateOne).not.toHaveBeenCalled();
    expect(transaction.updateOne).not.toHaveBeenCalled();
    expect(customers.updateOne).not.toHaveBeenCalled();
  });
});

describe('returnProductReportPage', () => {
  test('reads returned products from the page and totals all matching rows', async () => {
    const collection = (await BaseModel.getDb()).collection('sales');
    collection.aggregate.mockReturnValue({
      toArray: jest.fn().mockResolvedValue([
        {
          rows: [
            {
              _id: { item_id: FAKE_ITEM, item_name: 'Returned product' },
              item_quantity: 2,
              total_amount: 30,
            },
          ],
          totals: [{ products: 6, quantity: 10, amount: 120 }],
        },
      ]),
    });
    const result = await salesRepository.returnProductReportPage(
      { branchid: FAKE_BRANCH },
      { limit: 1, page: 2 }
    );
    expect(result.status).toBe(true);
    expect(result.list).toEqual([
      { _id: FAKE_ITEM, name: 'Returned product', item_quantity: 2, total_amount: 30 },
    ]);
    expect(result.summary).toEqual({ quantity: 10, amount: 120 });
    expect(result.pagination).toEqual({ page: 2, limit: 1, total: 6, pages: 6 });
    const pipeline = collection.aggregate.mock.calls.at(-1)[0];
    const facet = pipeline.at(-1).$facet;
    expect(facet.rows).toEqual([
      { $sort: { total_amount: -1, '_id.item_id': 1 } },
      { $skip: 1 },
      { $limit: 1 },
    ]);
    expect(facet.totals[0].$group.amount).toEqual({ $sum: '$total_amount' });
    expect(facet.totals[0].$group.quantity).toEqual({ $sum: '$item_quantity' });
    expect(pipeline.find((stage) => stage.$match).$match.$and[0]).toHaveProperty('branch_id.$in');
  });

  test.each([[], [{ rows: [], totals: [] }]])(
    'handles empty aggregate results: %j',
    async (...args) => {
      const report = args.length === 0 ? [] : args;
      const collection = (await BaseModel.getDb()).collection('sales');
      collection.aggregate.mockReturnValue({ toArray: jest.fn().mockResolvedValue(report) });
      const result = await salesRepository.returnProductReportPage({ branchid: FAKE_BRANCH });
      expect(result.status).toBe(true);
      expect(result.list).toEqual([]);
      expect(result.pagination.total).toBe(0);
      expect(result.summary).toEqual({ quantity: 0, amount: 0 });
    }
  );
});

describe('SalesRepository', () => {
  test('history preserves edit version and combined seating identity for Captain', async () => {
    const created = new Date('2026-09-30T10:00:00Z'),
      updated = new Date('2026-09-30T10:10:00Z');
    const doc = {
      _id: FAKE_ID,
      created_date: created,
      updated_date: updated,
      seating_request_id: 'seating-request-0001',
      seating_primary_id: 'table-1',
      seating_table_ids: ['table-1', 'table-2'],
      paper_order: {
        id: '12345678-1234-1234-1234-123456789abc',
        bucket: 'private-test',
        key: 'private-key',
      },
      items: [],
    };
    const result = await salesRepository.getOrderHistoryModel(
      FAKE_BRANCH,
      50,
      1,
      'pending',
      FAKE_ID,
      { SaleModel: { find: () => createQueryMock([doc]) } }
    );
    expect(result.status).toBe(true);
    expect(result.data.orders[0].paper_order).toEqual({ id: doc.paper_order.id });
    expect(result.data.orders[0]).toMatchObject({
      created_date: created,
      updated_date: updated,
      seating_request_id: doc.seating_request_id,
      seating_primary_id: 'table-1',
      seating_table_ids: ['table-1', 'table-2'],
    });
  });

  test('history exposes the tracked transfer discount and preservation capability', async () => {
    const doc = {
      _id: FAKE_ID,
      extra_discount: 0,
      sale_extra_discount: 0,
      items: [{ item_id: FAKE_ITEM, item_name: 'Corn', item_quantity: 1, item_base_price: 100 }],
    };
    const side = {
      lines: [
        {
          lineKey: FAKE_ITEM,
          quantity: 1,
          amountMinor: 9000,
          billDiscountMinor: 1000,
          components: [
            { key: 'base', minor: 10000 },
            { key: 'discount', minor: -1000 },
          ],
        },
      ],
      components: { base: 10000, discount: -1000 },
      totalMinor: 9000,
    };
    require('../../../src/services/captain-transfer-projection').applyMoney(
      doc,
      doc,
      { currencyCode: 'INR' },
      side
    );
    const result = await salesRepository.getOrderHistoryModel(
      FAKE_BRANCH,
      50,
      1,
      'pending',
      FAKE_ID,
      { SaleModel: { find: () => createQueryMock([doc]) } }
    );
    expect(result.data.orders[0]).toMatchObject({
      transfer_allocated: true,
      extra_discount: 10,
      extra_discount_type: 'amount',
      total_amount: 90,
    });
    expect(doc.extra_discount).toBe(0);
  });

  describe('myDayModel complete totals', () => {
    test('counts every sale after 300 while limiting only the recent list', async () => {
      const docs = Array.from({ length: 325 }, (_, i) => ({
        _id: String(i),
        sales_total: 10,
        table_number: 'T1',
      }));
      const query = createQueryMock(docs);
      query.limit.mockImplementation((limit) => {
        query.lean.mockResolvedValue(docs.slice(0, limit));
        return query;
      });
      const model = { find: jest.fn(() => query) };
      const result = await salesRepository.myDayModel(FAKE_BRANCH, FAKE_ID, new Date(), {
        SaleModel: model,
      });
      expect(result).toMatchObject({ total: 3250, orders: 325, cancelled: 0 });
      expect(result.tables).toEqual([{ table: 'T1', total: 3250, orders: 325 }]);
      expect(result.recent).toHaveLength(20);
      expect(model.find.mock.calls[0][0].license).toBe(FAKE_LICENSE);
    });
    test('cancellation representations never increase sales and explicit zero totals stay zero', async () => {
      const docs = [
        { _id: '1', sales_total: 100, payment_status: 'Cancelled' },
        { _id: '2', sales_total: 100, order_state: 'cancelled' },
        { _id: '3', sales_total: 100, sale_process: 'Cancel' },
        { _id: '4', sales_total: 0, total: 99 },
      ];
      const result = await salesRepository.myDayModel(FAKE_BRANCH, FAKE_ID, new Date(), {
        SaleModel: { find: () => createQueryMock(docs) },
      });
      expect(result).toMatchObject({ total: 0, orders: 1, cancelled: 3 });
      expect(result.recent.filter((row) => row.cancelled)).toHaveLength(3);
      expect(result.recent[3].total_amount).toBe(0);
    });
    test('paid totals combine full payments and desktop/Captain partial payments without cancelled amounts', async () => {
      const docs = [
        { _id: '1', sales_total: 100, payment_status: 'Paid' },
        { _id: '2', sales_total: 100, payment_status: 'Unpaid', partial_balance: '25' },
        {
          _id: '3',
          sales_total: 100,
          payment_status: 'Unpaid',
          paid_amount: 40,
          partial_balance: 40,
        },
        { _id: '4', sales_total: 100, payment_status: 'Cancelled', paid_amount: 100 },
        {
          _id: '5',
          sales_total: 100,
          payment_status: 'Unpaid',
          paid_amount: 0,
          partial_balance: 75,
        },
        { _id: '6', sales_total: 100, payment_status: 'Unpaid', paid_amount: 150 },
      ];
      const result = await salesRepository.myDayModel(FAKE_BRANCH, FAKE_ID, new Date(), {
        SaleModel: { find: () => createQueryMock(docs) },
      });
      expect(result).toMatchObject({ total: 500, paid_total: 265, orders: 5, cancelled: 1 });
    });
    test('database failure propagates instead of reporting an empty day', async () => {
      const query = createQueryMock([]);
      query.lean.mockRejectedValue(new Error('database offline'));
      await expect(
        salesRepository.myDayModel(FAKE_BRANCH, FAKE_ID, new Date(), {
          SaleModel: { find: () => query },
        })
      ).rejects.toThrow('database offline');
    });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});

    BaseModel.license = FAKE_LICENSE;
    BaseModel.currentBranch = FAKE_BRANCH;
    BaseModel.loggedUser = FAKE_ID;
    BaseModel.loggedUserName = 'Test User';
    BaseModel.currentTimeZone = 'Asia/Kolkata';

    // Reset all collection mocks
    Object.keys(collections).forEach((name) => {
      const col = collections[name];
      if (col && typeof col.findOne === 'function') {
        if (col.findOne && typeof col.findOne.mockResolvedValue === 'function')
          col.findOne.mockResolvedValue(null);
        if (col.find && typeof col.find.mockReturnValue === 'function')
          col.find.mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) });
        if (col.updateOne && typeof col.updateOne.mockResolvedValue === 'function')
          col.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
        if (col.updateMany && typeof col.updateMany.mockResolvedValue === 'function')
          col.updateMany.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
        if (col.deleteMany && typeof col.deleteMany.mockResolvedValue === 'function')
          col.deleteMany.mockResolvedValue({ deletedCount: 1 });
        if (col.countDocuments && typeof col.countDocuments.mockResolvedValue === 'function')
          col.countDocuments.mockResolvedValue(0);
        if (col.aggregate && typeof col.aggregate.mockReturnValue === 'function')
          col.aggregate.mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) });
        if (col.insertOne && typeof col.insertOne.mockResolvedValue === 'function')
          col.insertOne.mockResolvedValue({ insertedId: FAKE_ID });
      }
    });

    // A fixed per-till code ("DEV1") so bill-number tests are deterministic,
    // and clear the cached tag / one-time index flags between tests.
    salesRepository.constructor._deviceTag = undefined;
    salesRepository.constructor._deviceCode = undefined;
    salesRepository.constructor._branchCodes = undefined;
    salesRepository.constructor._salesIdIndexEnsured = false;
    salesRepository.constructor._countersIndexEnsured = false;
    if (!collections.device_meta) collections.device_meta = mkCol();
    collections.device_meta.findOne.mockResolvedValue({ _id: 'device_tag', tag: 'DEV1' });

    // Reset Mongoose model mocks
    MockSaleModel.find.mockReturnValue(createQueryMock([]));
    MockSaleModel.findOne.mockReturnValue(createQueryMock(null));
    MockSaleModel.findById.mockReturnValue(createQueryMock(null));
    MockSaleModel.paginate.mockResolvedValue({ docs: [], totalDocs: 0, totalPages: 0 });
    MockSaleModel.aggregate.mockResolvedValue([]);
    MockSaleModel.countDocuments.mockResolvedValue(0);

    // Reset mongoose ObjectId mock to avoid test pollution
    mongoose.Types.ObjectId.isValid.mockReturnValue(true);

    // Reset singleton defaultModel to force re-evaluation via getModel
    salesRepository.defaultModel = null;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('constructor & getModel', () => {
    test('singleton has getModel method', () => {
      expect(typeof salesRepository.getModel).toBe('function');
    });
    test('getModel returns injected SaleModel', () => {
      const customModel = jest.fn();
      const r = salesRepository.getModel(customModel);
      expect(r).toBe(customModel);
    });
    test('getModel caches default model', () => {
      const m1 = salesRepository.getModel();
      expect(m1).toBe(MockSaleModel);
      expect(salesRepository.defaultModel).toBe(MockSaleModel);
    });
  });

  describe('create', () => {
    test('creates and saves document', async () => {
      const data = { customer: FAKE_CUSTOMER, total: 100 };
      const instance = { ...data, save: jest.fn().mockResolvedValue({ _id: FAKE_ID, ...data }) };
      MockSaleModel.mockImplementation(() => instance);

      const r = await salesRepository.create(data);
      expect(MockSaleModel).toHaveBeenCalledWith(data);
      expect(instance.save).toHaveBeenCalled();
      expect(r).toEqual(instance);
    });
  });

  describe('paginate', () => {
    test('delegates to Model.paginate', async () => {
      const filter = { customer: FAKE_CUSTOMER };
      const options = { limit: 10, page: 1 };
      const expected = { docs: [], totalDocs: 0 };
      MockSaleModel.paginate.mockResolvedValue(expected);

      const r = await salesRepository.paginate(filter, options);
      expect(MockSaleModel.paginate).toHaveBeenCalledWith(filter, { ...options, lean: true });
      expect(options).toEqual({ limit: 10, page: 1 });
      expect(r).toEqual(expected);
    });
  });

  describe('getById', () => {
    test('returns null when no id', async () => {
      const r = await salesRepository.getById(null);
      expect(r).toBeNull();
    });
    test('reads are TENANT-SCOPED: findOne carries license and branch, never a bare findById', async () => {
      // The old contract was Model.findById(id); the repository now refuses
      // to read across tenants - the stronger contract is the one to pin.
      const doc = { _id: FAKE_ID, total: 100 };
      MockSaleModel.findOne.mockReturnValue(createQueryMock(doc));
      const r = await salesRepository.getById(FAKE_ID);
      expect(MockSaleModel.findOne).toHaveBeenCalledWith({
        _id: FAKE_ID,
        license: FAKE_LICENSE,
        branch_id: FAKE_BRANCH,
      });
      expect(MockSaleModel.findById).not.toHaveBeenCalled();
      expect(r).toEqual(doc);
    });
  });

  describe('findById', () => {
    test('returns null when no id', async () => {
      const r = await salesRepository.findById(null);
      expect(r).toBeNull();
    });
    test('applies projection and populate over the tenant-scoped read', async () => {
      const doc = { _id: FAKE_ID, total: 100 };
      const q = createQueryMock(doc);
      MockSaleModel.findOne.mockReturnValue(q);
      const r = await salesRepository.findById(FAKE_ID, {
        projection: 'total',
        populate: 'customer',
      });
      expect(MockSaleModel.findOne).toHaveBeenCalledWith({
        _id: FAKE_ID,
        license: FAKE_LICENSE,
        branch_id: FAKE_BRANCH,
      });
      expect(q.select).toHaveBeenCalledWith('total');
      expect(r).toEqual(doc);
    });
    test('supports array populate', async () => {
      const doc = { _id: FAKE_ID };
      const q = createQueryMock(doc);
      MockSaleModel.findOne.mockReturnValue(q);
      await salesRepository.findById(FAKE_ID, { populate: ['customer', 'branch'] });
      expect(q.populate).toHaveBeenCalledTimes(2);
    });
  });

  describe('save', () => {
    test('returns null when no sale', async () => {
      const r = await salesRepository.save(null);
      expect(r).toBeNull();
    });
    test('calls sale.save()', async () => {
      const sale = { _id: FAKE_ID, save: jest.fn().mockResolvedValue({ _id: FAKE_ID }) };
      const r = await salesRepository.save(sale);
      expect(sale.save).toHaveBeenCalled();
      expect(r).toEqual({ _id: FAKE_ID });
    });
  });

  describe('updateWalletAmount', () => {
    test('updates wallet amount successfully', async () => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
      const r = await salesRepository.updateWalletAmount(FAKE_ID, 50.5);
      expect(collections.sales.updateOne).toHaveBeenCalled();
      expect(r).toBe(true);
    });
    test('returns false when no match', async () => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.updateOne.mockResolvedValue({ matchedCount: 0, modifiedCount: 0 });
      const r = await salesRepository.updateWalletAmount(FAKE_ID, 50);
      expect(r).toBe(false);
    });
    test('returns false on exception', async () => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.updateOne.mockRejectedValue(new Error('fail'));
      const r = await salesRepository.updateWalletAmount(FAKE_ID, 50);
      expect(r).toBe(false);
    });
  });

  describe('aggregate', () => {
    test('delegates to Model.aggregate', async () => {
      const pipeline = [{ $match: {} }];
      MockSaleModel.aggregate.mockResolvedValue([{ total: 100 }]);
      const r = await salesRepository.aggregate(pipeline);
      expect(MockSaleModel.aggregate).toHaveBeenCalledWith(pipeline);
      expect(r).toEqual([{ total: 100 }]);
    });
  });

  describe('find', () => {
    test('delegates with projection', async () => {
      const docs = [{ _id: FAKE_ID }];
      MockSaleModel.find.mockReturnValue(createQueryMock(docs));
      const r = await salesRepository.find({ customer: FAKE_CUSTOMER }, 'total');
      expect(MockSaleModel.find).toHaveBeenCalledWith({ customer: FAKE_CUSTOMER });
      expect(r).toEqual(docs);
    });
  });

  describe('findOne', () => {
    test('delegates with projection', async () => {
      const doc = { _id: FAKE_ID };
      MockSaleModel.findOne.mockReturnValue(createQueryMock(doc));
      const r = await salesRepository.findOne({ _id: FAKE_ID }, 'total');
      expect(MockSaleModel.findOne).toHaveBeenCalledWith({ _id: FAKE_ID });
      expect(r).toEqual(doc);
    });
  });

  describe('countDocuments', () => {
    test('delegates to Model.countDocuments', async () => {
      MockSaleModel.countDocuments.mockResolvedValue(5);
      const r = await salesRepository.countDocuments({ status: 'active' });
      expect(MockSaleModel.countDocuments).toHaveBeenCalledWith({ status: 'active' });
      expect(r).toBe(5);
    });
  });

  describe('getSaleForReceipt', () => {
    test('returns null when no id', async () => {
      const r = await salesRepository.getSaleForReceipt(null);
      expect(r).toBeNull();
    });
    test('finds by id or sales_id with branch populate', async () => {
      const doc = { _id: FAKE_ID };
      MockSaleModel.findOne.mockReturnValue(createQueryMock(doc));
      const r = await salesRepository.getSaleForReceipt(FAKE_ID);
      expect(MockSaleModel.findOne).toHaveBeenCalledWith({
        $or: [{ _id: FAKE_ID }, { sales_id: FAKE_ID }],
      });
      expect(r).toEqual(doc);
    });
  });

  describe('getSaleForCustomerPrint', () => {
    test('returns null when no id', async () => {
      const r = await salesRepository.getSaleForCustomerPrint(null);
      expect(r).toBeNull();
    });
    test('finds with item populate', async () => {
      const doc = { _id: FAKE_ID, items: [] };
      MockSaleModel.findOne.mockReturnValue(createQueryMock(doc));
      const r = await salesRepository.getSaleForCustomerPrint(FAKE_ID);
      expect(MockSaleModel.findOne).toHaveBeenCalledWith({
        $or: [{ _id: FAKE_ID }, { sales_id: FAKE_ID }],
      });
      expect(r).toEqual(doc);
    });
  });

  describe('getLastSaleForBranch', () => {
    test('delegates to Model.findOne with sort', async () => {
      const doc = { _id: FAKE_ID };
      MockSaleModel.findOne.mockReturnValue(createQueryMock(doc));
      const r = await salesRepository.getLastSaleForBranch(FAKE_BRANCH, FAKE_LICENSE);
      expect(MockSaleModel.findOne).toHaveBeenCalledWith({
        branch_id: FAKE_BRANCH,
        license: FAKE_LICENSE,
      });
      expect(r).toEqual(doc);
    });
  });

  describe('generateSalesIdForBranch', () => {
    test('throws when no branchId', async () => {
      await expect(salesRepository.generateSalesIdForBranch()).rejects.toThrow(
        'branchId is required'
      );
    });
    test('generates first sales id', async () => {
      if (!collections.branches) collections.branches = mkCol();
      if (!collections.sales) collections.sales = mkCol();
      if (!collections.counters) collections.counters = mkCol();
      collections.branches.findOne.mockResolvedValue(null);
      collections.counters.findOne.mockResolvedValue(null);
      collections.sales.find.mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) });
      collections.counters.findOneAndUpdate.mockResolvedValue({ seq: 1 });
      const r = await salesRepository.generateSalesIdForBranch(FAKE_BRANCH);
      expect(r).toBe('S-DEV1-000001');
    });
    test('seeds from the highest issued number, not the last inserted sale', async () => {
      // The merge case that produced real duplicates: an older-numbered sale
      // inserted last. The seed scans for the maximum, so insertion order is
      // irrelevant.
      if (!collections.branches) collections.branches = mkCol();
      if (!collections.sales) collections.sales = mkCol();
      if (!collections.counters) collections.counters = mkCol();
      collections.branches.findOne.mockResolvedValue(null);
      collections.counters.findOne.mockResolvedValue(null);
      collections.sales.find.mockReturnValue({
        toArray: jest
          .fn()
          .mockResolvedValue([{ sales_id: 'SID000042' }, { sales_id: 'SID000007' }]),
      });
      collections.counters.findOneAndUpdate.mockResolvedValue({ seq: 43 });
      const r = await salesRepository.generateSalesIdForBranch(FAKE_BRANCH);
      expect(collections.counters.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'sales_id' }),
        /* Empty: this shop has not asked to number by year. The row carries
           the period it is counting so a roll-over can be spotted without a
           second counter, and empty is what every existing row means. */
        { $setOnInsert: { seq: 42, period_key: '' } },
        { upsert: true }
      );
      expect(r).toBe('S-DEV1-000043');
    });
    test('uses custom prefix', async () => {
      if (!collections.branches) collections.branches = mkCol();
      if (!collections.counters) collections.counters = mkCol();
      collections.branches.findOne.mockResolvedValue({ sales_prefix: 'SAL' });
      collections.counters.findOne.mockResolvedValue({ seq: 7 });
      collections.counters.findOneAndUpdate.mockResolvedValue({ seq: 8 });
      const r = await salesRepository.generateSalesIdForBranch(FAKE_BRANCH);
      expect(r).toBe('SAL-DEV1-000008');
    });
    test('two simultaneous callers get distinct numbers', async () => {
      if (!collections.branches) collections.branches = mkCol();
      if (!collections.counters) collections.counters = mkCol();
      collections.branches.findOne.mockResolvedValue(null);
      collections.counters.findOne.mockResolvedValue({ seq: 4 });
      collections.counters.findOneAndUpdate
        .mockResolvedValueOnce({ seq: 5 })
        .mockResolvedValueOnce({ seq: 6 });
      const [a, b] = await Promise.all([
        salesRepository.generateSalesIdForBranch(FAKE_BRANCH),
        salesRepository.generateSalesIdForBranch(FAKE_BRANCH),
      ]);
      expect([a, b].sort()).toEqual(['S-DEV1-000005', 'S-DEV1-000006']);
    });
  });

  describe('one counter per branch, whichever door the order came through', () => {
    // The indexed series lookup streams rows. The legacy branch lookup uses toArray.
    const cursor = (rows) => ({
      [Symbol.iterator]: () => rows.values(),
      toArray: async () => rows,
    });
    /*
     * The bug the owner photographed: "E11000 duplicate key error ...
     * unique_sales_id_per_license dup key: { ..., sales_id: 'S-G0YI-000027' }"
     * on every order, from the page and from the assistant alike.
     */
    test("the counter is keyed by the BRANCH's licence, not by whatever the caller happens to hold", async () => {
      if (!collections.branches) collections.branches = mkCol();
      if (!collections.counters) collections.counters = mkCol();
      collections.branches.findOne.mockResolvedValue({ license: FAKE_LICENSE });
      collections.counters.findOne.mockResolvedValue({ seq: 26 });
      collections.counters.findOneAndUpdate.mockResolvedValue({ seq: 27 });

      await salesRepository.generateSalesIdForBranch(FAKE_BRANCH);

      const key = collections.counters.findOneAndUpdate.mock.calls[0][0];
      expect(key).toMatchObject({ kind: 'sales_id', branch_key: String(FAKE_BRANCH) });
      expect(key.license_key).toBe(String(FAKE_LICENSE));
      expect(key.license_key).not.toBe('');
    });

    test('a counter that has fallen behind catches up in one step, and never goes backwards', async () => {
      if (!collections.branches) collections.branches = mkCol();
      if (!collections.sales) collections.sales = mkCol();
      if (!collections.counters) collections.counters = mkCol();
      collections.branches.findOne.mockResolvedValue({ license: FAKE_LICENSE });
      /* The counter says 5; the branch has actually issued up to 27. */
      collections.counters.findOne.mockResolvedValue({ seq: 5 });
      collections.sales.find.mockReturnValue(
        cursor([{ sales_id: 'S-G0YI-000027' }, { sales_id: 'S-G0YI-000009' }])
      );
      collections.counters.findOneAndUpdate.mockResolvedValue({ seq: 28 });

      const id = await salesRepository.generateSalesIdForBranch(FAKE_BRANCH, { reseed: true });

      expect(collections.counters.updateOne).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'sales_id' }),
        /* The period is stamped alongside, or catching up would leave the row
           claiming a year it is no longer counting and the very next bill
           would roll over a second time. */
        { $max: { seq: 27 }, $set: { period_key: '' } },
        { upsert: true }
      );
      expect(id).toBe('S-DEV1-000028');
    });

    test('a taken bill number is taken again; the customer never sees the collision', async () => {
      if (!collections.branches) collections.branches = mkCol();
      if (!collections.sales) collections.sales = mkCol();
      if (!collections.counters) collections.counters = mkCol();
      collections.branches.findOne.mockResolvedValue({ license: FAKE_LICENSE });
      collections.counters.findOne.mockResolvedValue({ seq: 27 });
      collections.sales.find.mockReturnValue(cursor([{ sales_id: 'S-G0YI-000027' }]));
      collections.counters.findOneAndUpdate.mockResolvedValue({ seq: 28 });

      const taken = Object.assign(new Error('E11000 duplicate key error'), {
        code: 11000,
        keyPattern: { license: 1, sales_id: 1 },
      });
      const col = {
        insertOne: jest
          .fn()
          .mockRejectedValueOnce(taken)
          .mockResolvedValue({ insertedId: FAKE_ID }),
      };
      const document = { sales_id: 'S-G0YI-000027', invoice_number: 'S-G0YI-000027' };

      const result = await salesRepository.insertSaleWithFreshNumber(col, document, FAKE_BRANCH);

      expect(result).toEqual({ insertedId: FAKE_ID });
      expect(col.insertOne).toHaveBeenCalledTimes(2);
      expect(document.sales_id).toBe('S-DEV1-000028');
      expect(document.invoice_number).toBe('S-DEV1-000028');
    });

    test('anything that is not a duplicate bill number is raised, so one order never becomes two', async () => {
      const sameOrderTwice = Object.assign(new Error('E11000 duplicate key error'), {
        code: 11000,
        keyPattern: { idempotency_key: 1 },
      });
      const col = { insertOne: jest.fn().mockRejectedValue(sameOrderTwice) };
      await expect(
        salesRepository.insertSaleWithFreshNumber(col, { sales_id: 'S-1' }, FAKE_BRANCH)
      ).rejects.toThrow('E11000');
      expect(col.insertOne).toHaveBeenCalledTimes(1);
    });

    test('a number that stays taken gives up rather than looping', async () => {
      if (!collections.branches) collections.branches = mkCol();
      if (!collections.sales) collections.sales = mkCol();
      if (!collections.counters) collections.counters = mkCol();
      collections.branches.findOne.mockResolvedValue({ license: FAKE_LICENSE });
      collections.counters.findOne.mockResolvedValue({ seq: 1 });
      collections.sales.find.mockReturnValue(cursor([]));
      collections.counters.findOneAndUpdate.mockResolvedValue({ seq: 2 });
      const taken = Object.assign(new Error('E11000 duplicate key error sales_id'), {
        code: 11000,
        keyPattern: { license: 1, sales_id: 1 },
      });
      const col = { insertOne: jest.fn().mockRejectedValue(taken) };
      await expect(
        salesRepository.insertSaleWithFreshNumber(col, { sales_id: 'S-1' }, FAKE_BRANCH, {
          attempts: 3,
        })
      ).rejects.toThrow('E11000');
      expect(col.insertOne).toHaveBeenCalledTimes(3);
    });
  });

  describe('bill-number uniqueness (per-till tagging)', () => {
    test('buildSalesId puts the till code between the prefix and the number', async () => {
      const id = await salesRepository.buildSalesId('SID', 45);
      expect(id).toBe('SID-DEV1-000045');
    });

    test('two tills with different codes never collide on the same number', async () => {
      salesRepository.constructor._deviceTag = 'AAAA';
      const a = await salesRepository.buildSalesId('SID', 5);
      salesRepository.constructor._deviceTag = 'BBBB';
      const b = await salesRepository.buildSalesId('SID', 5);
      expect(a).toBe('SID-AAAA-000005');
      expect(b).toBe('SID-BBBB-000005');
      expect(a).not.toBe(b);
    });

    test('buildSalesId falls back to the untagged form when no code is available', async () => {
      jest.spyOn(salesRepository, 'deviceTag').mockResolvedValue('');
      const id = await salesRepository.buildSalesId('SID', 7);
      expect(id).toBe('SID000007');
    });

    test('deviceTag generates and stores a code once, then caches it', async () => {
      salesRepository.constructor._deviceTag = undefined;
      collections.device_meta.findOne
        .mockResolvedValueOnce(null) // none stored yet
        .mockResolvedValueOnce({ _id: 'device_tag', tag: 'Z9Q2' }); // after upsert
      const t1 = await salesRepository.deviceTag();
      expect(t1).toBe('Z9Q2');
      expect(collections.device_meta.updateOne).toHaveBeenCalled();

      collections.device_meta.findOne.mockClear();
      const t2 = await salesRepository.deviceTag(); // served from cache
      expect(t2).toBe('Z9Q2');
      expect(collections.device_meta.findOne).not.toHaveBeenCalled();
    });

    test('isDuplicateSalesIdError matches only a sales_id duplicate key', () => {
      expect(
        salesRepository.isDuplicateSalesIdError({ code: 11000, message: 'E11000 dup: sales_id_1' })
      ).toBe(true);
      expect(
        salesRepository.isDuplicateSalesIdError({ code: 11000, keyPattern: { sales_id: 1 } })
      ).toBe(true);
      expect(
        salesRepository.isDuplicateSalesIdError({
          code: 11000,
          message: 'dup: billing_transaction_id_1',
        })
      ).toBe(false);
      expect(salesRepository.isDuplicateSalesIdError({ code: 121 })).toBe(false);
      expect(salesRepository.isDuplicateSalesIdError(null)).toBe(false);
      expect(
        salesRepository.isDuplicateSalesIdError({
          code: 11000,
          keyPattern: { license: 1, billing_transaction_id: 1 },
          message: 'duplicate billing_transaction_id: sales_id-34',
        })
      ).toBe(false);
    });

    test('createSaleUnique retries with the next number on a clash, then succeeds', async () => {
      const dup = new Error('E11000 dup: sales_id_1');
      dup.code = 11000;
      const spy = jest.spyOn(salesRepository, 'create');
      spy.mockRejectedValueOnce(dup).mockResolvedValueOnce({ _id: 'ok' });
      const nextId = jest.fn().mockResolvedValue('S-DEV1-000006');
      const data = { sales_id: 'S-DEV1-000005' };

      const r = await salesRepository.createSaleUnique(data, nextId);
      expect(r._id).toBe('ok');
      expect(nextId).toHaveBeenCalledTimes(1);
      expect(data.sales_id).toBe('S-DEV1-000006'); // number was bumped for the retry
    });

    test('createSaleUnique rethrows a non-duplicate error unchanged', async () => {
      jest.spyOn(salesRepository, 'create').mockRejectedValue(new Error('disk full'));
      await expect(salesRepository.createSaleUnique({}, jest.fn())).rejects.toThrow('disk full');
    });
  });

  describe('readable document numbers (SB1D1)', () => {
    test('deviceCode reads the gateway-assigned code from device_meta, caching a real one', async () => {
      collections.device_meta.findOne.mockResolvedValue({ _id: 'device_code', code: 'D3' });
      expect(await salesRepository.deviceCode()).toBe('D3');
    });

    test('deviceCode is empty (not cached) until a code has been assigned', async () => {
      collections.device_meta.findOne.mockResolvedValue(null);
      expect(await salesRepository.deviceCode()).toBe('');
      // A later assignment is then picked up without a restart.
      collections.device_meta.findOne.mockResolvedValue({ code: 'D5' });
      expect(await salesRepository.deviceCode()).toBe('D5');
    });

    test('branchCode ranks branches by creation order, oldest = B1', async () => {
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.find.mockReturnValue({
        toArray: jest.fn().mockResolvedValue([
          { _id: 'young', created_date: '2026-05-01' },
          { _id: 'old', created_date: '2025-01-01' },
          { _id: 'mid', created_date: '2025-09-01' },
        ]),
      });
      expect(await salesRepository.branchCode('old')).toBe('B1');
      expect(await salesRepository.branchCode('mid')).toBe('B2');
      expect(await salesRepository.branchCode('young')).toBe('B3');
    });

    test('buildDocNumber uses the readable scheme when branch and device codes exist', async () => {
      jest.spyOn(salesRepository, 'branchCode').mockResolvedValue('B1');
      jest.spyOn(salesRepository, 'deviceCode').mockResolvedValue('D2');
      expect(await salesRepository.buildDocNumber('S', 'anyBranch', 45)).toBe('SB1D2-000045');
      // A return carries the R- prefix on top of the S/P base.
      expect(await salesRepository.buildDocNumber('S', 'anyBranch', 12, { isReturn: true })).toBe(
        'R-SB1D2-000012'
      );
      // Purchases use P.
      expect(await salesRepository.buildDocNumber('P', 'anyBranch', 8)).toBe('PB1D2-000008');
    });

    test('buildDocNumber falls back to the till-tagged number when a code is missing', async () => {
      jest.spyOn(salesRepository, 'branchCode').mockResolvedValue('B1');
      jest.spyOn(salesRepository, 'deviceCode').mockResolvedValue(''); // no device code yet
      expect(
        await salesRepository.buildDocNumber('S', 'anyBranch', 45, { fallbackPrefix: 'SID' })
      ).toBe('SID-DEV1-000045');
    });
  });

  describe('salePage', () => {
    test('returns paginated results', async () => {
      const docs = [{ _id: FAKE_ID }];
      MockSaleModel.find.mockReturnValue(createQueryMock(docs));
      MockSaleModel.countDocuments.mockResolvedValue(1);
      const r = await salesRepository.salePage({}, { limit: 10, page: 1 }, FAKE_BRANCH);
      expect(r.status).toBe(true);
      expect(r.data.list).toEqual(
        docs.map((doc) => ({
          ...doc,
          kitchen_rounds: [],
          item_transfer: true,
          preparation_notes: true,
        }))
      );
      expect(r.data.total).toBe(1);
    });
    test('returns empty results', async () => {
      MockSaleModel.find.mockReturnValue(createQueryMock([]));
      MockSaleModel.countDocuments.mockResolvedValue(0);
      const r = await salesRepository.salePage({}, { limit: 10, page: 1 }, null);
      expect(r.status).toBe(true);
      expect(r.data.list).toEqual([]);
    });
    test('returns error on exception', async () => {
      MockSaleModel.find.mockImplementation(() => {
        throw new Error('fail');
      });
      const r = await salesRepository.salePage({}, {}, null);
      expect(r.status).toBe(false);
    });
  });

  describe('getLegacyDetails', () => {
    test.each([
      ['Hold', 'Unpaid', 'KWD', 3, true],
      ['Hold', 'Unpaid', 'INR', 3, true],
      ['Hold', 'Unpaid', 'INR', 2, false],
      ['Hold', 'Unpaid', undefined, undefined, false],
      ['Edit', 'Paid', 'KWD', 3, false],
    ])(
      'checks parked currency on direct reads of %s %s %s %s',
      async (sale_process, payment_status, currencyCode, currencyDigits, conflict) => {
        collections.sales.findOne.mockResolvedValueOnce({
          _id: FAKE_ID,
          branch_id: FAKE_BRANCH,
          items: [],
          created_date: new Date(),
          sale_process,
          payment_status,
          currencyCode,
          currencyDigits,
          parked_currency_conflict: { parkedCurrency: 'OLD' },
        });
        collections.branches.findOne.mockResolvedValueOnce({
          _id: FAKE_BRANCH,
          currencyCode: 'INR',
          currencyDigits: 2,
        });
        const result = await salesRepository.getLegacyDetails(FAKE_ID);
        expect(result.status).toBe(true);
        if (conflict) {
          expect(result.data.parked_currency_conflict).toEqual({
            currencyChanged: true,
            parkedCurrency: currencyCode,
            parkedDigits: currencyDigits,
            outletCurrency: 'INR',
            outletDigits: 2,
          });
        } else {
          expect(result.data).not.toHaveProperty('parked_currency_conflict');
        }
      }
    );

    test.each([
      ['Paid', '2026-10-14T03:35:00Z', '2026-10-14T03:20:00Z', '09:05 am'],
      ['Paid', null, '2026-10-14T03:35:00Z', '09:05 am'],
      ['Unpaid', null, '2026-10-14T03:20:00Z', '08:50 am'],
      ['Partialy Paid', null, '2026-10-14T03:20:00Z', '08:50 am'],
    ])(
      'receipt clock for %s uses saved settlement %s, preserving order time',
      async (status, settled, date, clock) => {
        if (!collections.branches) collections.branches = mkCol();
        collections.branches.findOne.mockResolvedValue({
          _id: FAKE_BRANCH,
          time_zone: 'Asia/Kolkata',
        });
        const snapshot = {
          _id: FAKE_ID,
          branch_id: FAKE_BRANCH,
          items: [],
          payment_status: status,
          created_date: new Date('2026-10-14T03:20:00Z'),
          date: new Date(date),
          settled_at: settled ? new Date(settled) : undefined,
          updated_date: new Date('2026-10-14T05:00:00Z'),
        };
        const format = require('../../../src/utils/helpers').formatDate;
        const realFormat = jest.requireActual('../../../src/utils/helpers').formatDate;
        format
          .mockImplementationOnce(realFormat)
          .mockImplementationOnce(realFormat)
          .mockImplementationOnce(realFormat);
        const result = await salesRepository.getLegacyDetails(FAKE_ID, { snapshot });
        expect(result.status).toBe(true);
        expect(result.data.receipt_date).toBe('10/14/2026 ' + clock);
        expect(result.data.created_date).toBe('10/14/2026 08:50 am');
        expect(snapshot.created_date.toISOString()).toBe('2026-10-14T03:20:00.000Z');
      }
    );

    test('renders an authorized recycle snapshot without loading a live sale', async () => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.findOne.mockClear();
      const snapshot = {
        _id: FAKE_ID,
        branch_id: FAKE_BRANCH,
        sales_id: 'DELETED-1',
        items: [],
        sales_total: 168,
      };
      const result = await salesRepository.getLegacyDetails(FAKE_ID, { snapshot });
      expect(result.status).toBe(true);
      expect(result.data.sales_id).toBe('DELETED-1');
      expect(collections.sales.findOne).not.toHaveBeenCalled();
    });

    test('receipt creation time uses the sale branch even after date simplification', async () => {
      if (!collections.sales) collections.sales = mkCol();
      if (!collections.branches) collections.branches = mkCol();
      const created = new Date('2026-10-11T01:49:09Z');
      collections.sales.findOne.mockResolvedValue({
        _id: FAKE_ID,
        branch_id: FAKE_BRANCH,
        items: [],
        created_date: created,
      });
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        time_zone: 'Europe/London',
      });
      BaseModel.simplifyFields.mockImplementationOnce((doc) => ({
        ...doc,
        created_date: '10/11/2026 01:49 am',
      }));
      const format = require('../../../src/utils/helpers').formatDate;
      format
        .mockImplementationOnce(jest.requireActual('../../../src/utils/helpers').formatDate)
        .mockImplementationOnce(jest.requireActual('../../../src/utils/helpers').formatDate);
      const result = await salesRepository.getLegacyDetails(FAKE_ID);
      expect(result.status).toBe(true);
      expect(result.data.created_date).toBe('10/11/2026 02:49 am');
      expect(result.data.receipt_date_order).toBe('mdy');
      expect(created.toISOString()).toBe('2026-10-11T01:49:09.000Z');
    });
    test('preserves the precise edit revision separately from display dates', async () => {
      if (!collections.sales) collections.sales = mkCol();
      const updated = new Date('2026-10-05T08:12:10.987Z');
      collections.sales.findOne.mockResolvedValue({
        _id: FAKE_ID,
        branch_id: FAKE_BRANCH,
        items: [],
        updated_date: updated,
      });
      BaseModel.simplifyFields.mockImplementationOnce((doc) => ({
        ...doc,
        updated_date: '2026-10-05 13:42:10',
      }));
      const result = await salesRepository.getLegacyDetails(FAKE_ID);
      expect(result.status).toBe(true);
      expect(result.data.order_revision).toBe('2026-10-05T08:12:10.987Z');
      expect(result.data.updated_date).toBe('2026-10-05 13:42:10');
    });
    test.each(['India', 'United States', undefined])(
      'receipt licensing uses the current outlet country (%s), not stale sale data',
      async (country) => {
        if (!collections.sales) collections.sales = mkCol();
        if (!collections.branches) collections.branches = mkCol();
        collections.sales.findOne.mockResolvedValue({
          _id: FAKE_ID,
          branch_id: FAKE_BRANCH,
          license: FAKE_LICENSE,
          items: [],
          country: 'India',
        });
        collections.branches.findOne.mockResolvedValue({
          country,
          table_options: true,
          branch_fssai_number: '12345678901234',
          receipt_designs: { version: 1 },
          menu_dayparts: [],
        });
        const result = await salesRepository.getLegacyDetails(FAKE_ID);
        expect(result.status).toBe(true);
        expect(result.data.country).toBe(country);
        expect(result.data.branch_fssai_number).toBe('12345678901234');
      }
    );

    test.each(['data:image/png;base64,current', ''])(
      'receipt reads the current branch footer, including removal: %s',
      async (image) => {
        if (!collections.sales) collections.sales = mkCol();
        collections.sales.findOne.mockResolvedValue({
          _id: FAKE_ID,
          sales_id: 'S001',
          branch_id: FAKE_BRANCH,
          items: [],
          footer_image: 'data:image/png;base64,old',
          footer_image_caption: 'Old caption',
        });
        if (!collections.branches) collections.branches = mkCol();
        collections.branches.findOne.mockResolvedValue({
          _id: FAKE_BRANCH,
          footer_image: image,
          footer_image_caption: image ? 'Scan our shop' : '',
        });
        const result = await salesRepository.getLegacyDetails(FAKE_ID);
        expect(result.status).toBe(true);
        expect(result.data.footer_image).toBe(image);
        expect(result.data.footer_image_caption).toBe(image ? 'Scan our shop' : '');
      }
    );

    test('returns error for invalid id', async () => {
      mongoose.Types.ObjectId.isValid.mockReturnValueOnce(false);
      const r = await salesRepository.getLegacyDetails('bad-id');
      expect(r.status).toBe(false);
      expect(r.message).toBe('Invalid sale id');
    });
    test('returns not found when no document', async () => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.findOne.mockResolvedValue(null);
      const r = await salesRepository.getLegacyDetails(FAKE_ID);
      expect(r.status).toBe(false);
      expect(r.message).toBe('Sale not found');
    });
    test.each([
      [1720, 1806, 1390, 1459.5, 'UPI'],
      [1000, 1050, 1040, 1092, 'UPI'],
      [3144.285714285714, 3301.5, 2750, 2887.5, 'Card'],
      [0, 0, 100, 105, 'Cash'],
    ])(
      'receipt uses saved bill %s/%s instead of stale aliases',
      async (subtotal, total, oldSub, oldTotal, method) => {
        const saleDoc = {
          _id: FAKE_ID,
          sales_id: 'TEST-BILL',
          branch_id: FAKE_BRANCH,
          license: FAKE_LICENSE,
          sale_process: 'KOT',
          payment_status: 'Paid',
          items: [],
          sales_total: total,
          sales_sub_total: subtotal,
          total: oldTotal,
          subtotal: oldSub,
          items_total: oldTotal,
          items_subtotal: oldSub,
          multi_payment: { [method]: total },
        };
        collections.sales = mkCol();
        collections.sales.findOne.mockResolvedValue(saleDoc);
        collections.branches = mkCol();
        collections.branches.findOne.mockResolvedValue({ _id: FAKE_BRANCH });
        const result = await salesRepository.getLegacyDetails(FAKE_ID);
        expect(result.status).toBe(true);
        expect(result.data.items_total).toBe(total);
        expect(result.data.items_subtotal).toBe(subtotal);
        expect(result.data.total).toBe(total);
        expect(result.data.subtotal).toBe(subtotal);
        expect(result.data.multi_payment).toEqual({ [method]: total });
        expect(collections.sales.updateOne).not.toHaveBeenCalled();
      }
    );

    test('receipt keeps remaining-item totals for returned sales', async () => {
      const saleDoc = {
        _id: FAKE_ID,
        sales_id: 'TEST-RETURN',
        branch_id: FAKE_BRANCH,
        license: FAKE_LICENSE,
        sale_process: 'Return',
        items: [],
        sales_total: 1806,
        sales_sub_total: 1720,
        items_total: 1050,
        items_subtotal: 1000,
      };
      collections.sales = mkCol();
      collections.sales.findOne.mockResolvedValue(saleDoc);
      collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({ _id: FAKE_BRANCH });
      const result = await salesRepository.getLegacyDetails(FAKE_ID);
      expect(result.status).toBe(true);
      expect(result.data.items_total).toBe(1050);
      expect(result.data.items_subtotal).toBe(1000);
    });

    test('returns normalized sale doc', async () => {
      const saleDoc = {
        _id: { toString: () => FAKE_ID },
        sales_id: 'S001',
        customer_id: FAKE_CUSTOMER,
        items: [],
        branch_id: FAKE_BRANCH,
        license: FAKE_LICENSE,
        gst: 'enable',
      };
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.findOne.mockResolvedValue(saleDoc);
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        state: 'KA',
        country: 'India',
        indian_gst: 'gst_on',
        branch_gstin_number: 'GSTIN123',
      });
      if (!collections.customers) collections.customers = mkCol();
      collections.customers.findOne.mockResolvedValue({
        _id: FAKE_CUSTOMER,
        name: 'Customer1',
        balance: 100,
        partial_balance: false,
      });
      const r = await salesRepository.getLegacyDetails(FAKE_ID);
      expect(r).toBeDefined();
      expect(r).toHaveProperty('status');
      expect(r).toHaveProperty('data');
    });
  });

  describe('deleteSales', () => {
    test('a conflicting snapshot blocks the whole batch before any new tombstone or stock change', async () => {
      const docs = [{ _id: FAKE_ID }, { _id: FAKE_ITEM }];
      collections.sales = mkCol();
      collections.sales.find.mockReturnValue({ toArray: jest.fn().mockResolvedValue(docs) });
      collections.recycle_bin = mkCol();
      collections.recycle_bin.findOne.mockResolvedValueOnce({ _id: FAKE_ITEM });
      const result = await salesRepository.deleteSales([FAKE_ID, FAKE_ITEM], {
        requireRecycleBackup: true,
      });
      expect(result).toMatchObject({
        status: false,
        statusCode: 409,
        message: expect.stringMatching(/already.*Recycle Bin/i),
      });
      expect(BaseModel.deletedDocumentBackup).not.toHaveBeenCalled();
      expect(BaseModel.prototype.changeLog).not.toHaveBeenCalled();
      expect(collections.sales.deleteMany).not.toHaveBeenCalled();
      expect(collections.cashregister.updateMany).not.toHaveBeenCalled();
    });
    test('does not delete or adjust records when the required backup fails', async () => {
      const saleDoc = { _id: FAKE_ID, items: [], partial_check: false };
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.find.mockReturnValue({ toArray: jest.fn().mockResolvedValue([saleDoc]) });
      BaseModel.deletedDocumentBackup.mockResolvedValueOnce({ status: false });
      const result = await salesRepository.deleteSales([FAKE_ID], { requireRecycleBackup: true });
      expect(result.status).toBe(false);
      expect(collections.sales.deleteMany).not.toHaveBeenCalled();
      expect(collections.cashregister.updateMany).not.toHaveBeenCalled();
    });
    test('returns error for empty array', async () => {
      const r = await salesRepository.deleteSales([]);
      expect(r.status).toBe(false);
      expect(r.message).toBe('No IDs provided');
    });
    test('returns error for no valid IDs', async () => {
      mongoose.Types.ObjectId.isValid.mockReturnValue(false);
      const r = await salesRepository.deleteSales(['bad']);
      expect(r.status).toBe(false);
      expect(r.message).toBe('No valid IDs provided');
    });
    test.each([true, false])('restores tracked stock with logging %s', async (logging) => {
      const saleDoc = {
        _id: FAKE_ID,
        branch_id: FAKE_BRANCH,
        items: [{ item_id: FAKE_ITEM, item_quantity: 2.5 }],
        partial_check: false,
      };
      collections.sales = mkCol();
      collections.sales.find.mockReturnValue({ toArray: jest.fn().mockResolvedValue([saleDoc]) });
      collections.items = mkCol();
      collections.items.findOneAndUpdate.mockResolvedValue({
        available_quantity: 10,
        track_inventory: true,
      });
      collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({ stock_management_log: logging });
      const result = await salesRepository.deleteSales([FAKE_ID]);
      expect(result.status).toBe(true);
      expect(collections.items.findOneAndUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ track_inventory: { $in: [true, 'true'] } }),
        [
          {
            $set: {
              available_quantity: {
                $round: [{ $add: [{ $ifNull: ['$available_quantity', 0] }, 2.5] }, 9],
              },
              updated_date: expect.any(Date),
            },
          },
        ],
        { returnDocument: 'before', includeResultMetadata: false }
      );
      const logger = StockLogsRepository.mock.results.at(-1).value;
      expect(logger.createStockLog).toHaveBeenCalledTimes(logging ? 1 : 0);
      if (logging)
        expect(logger.createStockLog).toHaveBeenCalledWith(
          expect.objectContaining({
            opening_balance: 10,
            closing_balance: 12.5,
          })
        );
    });

    test('held sales never restore stock', async () => {
      collections.sales = mkCol();
      collections.sales.find.mockReturnValue({
        toArray: jest.fn().mockResolvedValue([
          {
            _id: FAKE_ID,
            sale_process: 'Hold',
            items: [{ item_id: FAKE_ITEM, item_quantity: 2 }],
          },
        ]),
      });
      collections.items = mkCol();
      const result = await salesRepository.deleteSales([FAKE_ID]);
      expect(result.status).toBe(true);
      expect(collections.items.updateOne).not.toHaveBeenCalled();
      expect(collections.items.findOneAndUpdate).not.toHaveBeenCalled();
    });

    test('deletes sales successfully', async () => {
      const saleDoc = {
        _id: FAKE_ID,
        customer_id: FAKE_CUSTOMER,
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
        partial_check: false,
      };
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.find.mockReturnValue({ toArray: jest.fn().mockResolvedValue([saleDoc]) });
      if (!collections.items) collections.items = mkCol();
      collections.items.findOne.mockResolvedValue({
        available_quantity: 10,
        track_inventory: false,
      });
      const r = await salesRepository.deleteSales([FAKE_ID]);
      expect(r.status).toBe(true);
      expect(collections.items.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('itemSaleDetailsPage', () => {
    test('returns empty when no item_id', async () => {
      const r = await salesRepository.itemSaleDetailsPage({}, {});
      expect(r.status).toBe(true);
      expect(r.data.sale).toEqual([]);
      expect(r.data.return).toEqual([]);
    });
    test('returns error on exception', async () => {
      MockSaleModel.aggregate.mockImplementation(() => {
        throw new Error('fail');
      });
      const r = await salesRepository.itemSaleDetailsPage({ item_id: FAKE_ITEM }, {});
      expect(r.status).toBe(false);
    });
  });

  describe('markKitchenPrintedModel', () => {
    test('returns error for empty ids', async () => {
      const r = await salesRepository.markKitchenPrintedModel([]);
      expect(r.status).toBe(false);
      expect(r.message).toBe('Invalid saleIds provided.');
    });
    test('marks sales as printed', async () => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.findOne.mockResolvedValue({ _id: FAKE_ID, changes: [{}, {}] });
      collections.sales.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
      const r = await salesRepository.markKitchenPrintedModel([FAKE_ID]);
      expect(r.status).toBe(true);
      expect(r.data.modified_count).toBe(1);
    });
    test('returns error on exception', async () => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.findOne.mockResolvedValue({ _id: FAKE_ID, changes: [{}] });
      collections.sales.updateOne.mockRejectedValue(new Error('fail'));
      const r = await salesRepository.markKitchenPrintedModel([FAKE_ID]);
      expect(r.status).toBe(false);
    });
  });

  describe('createOnlineOrder', () => {
    test.each(['paid', 'completed', ' PAID ', 'cash'])(
      'public orders cannot claim payment or a manual discount (%s)',
      async (payment_status) => {
        collections.branches = mkCol();
        collections.branches.findOne.mockResolvedValue({
          _id: FAKE_BRANCH,
          name: 'Main',
          online_ordering: { store_id: 'SHOP1', mode: 'order' },
        });
        collections.sales = mkCol();
        collections.sales.insertOne.mockResolvedValue({ insertedId: FAKE_ID });
        collections.items = mkCol();
        collections.items.findOne.mockResolvedValue({
          _id: FAKE_ITEM,
          branch_id: FAKE_BRANCH,
          name: 'Test',
          selling_price: 100,
          tax: 0,
          tax_type: 'exclusive',
        });
        const result = await salesRepository.createOnlineOrder({
          branch: FAKE_BRANCH,
          items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
          payment_status,
          kiosk_discount_amount: 99999,
          kiosk_discount_description: 'Forged discount',
          trustedCheckout: true,
          staffOrder: true,
        });
        expect(result.status).toBe(true);
        const saved = collections.sales.insertOne.mock.calls[0][0];
        expect(saved).toMatchObject({
          payment_status: 'Unpaid',
          total: 100,
          extra_discount: 0,
          discount: 0,
          discount_description: '',
        });
        expect(result.data.payment_status).toBe('Unpaid');
      }
    );

    test('guarded checkout retains payment and manual discount support', async () => {
      collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        online_ordering: { store_id: 'SHOP1', mode: 'order' },
      });
      collections.sales = mkCol();
      collections.sales.insertOne.mockResolvedValue({ insertedId: FAKE_ID });
      collections.items = mkCol();
      collections.items.findOne.mockResolvedValue({
        _id: FAKE_ITEM,
        branch_id: FAKE_BRANCH,
        name: 'Test',
        selling_price: 100,
        tax: 0,
        tax_type: 'exclusive',
      });
      const result = await salesRepository.createOnlineOrder(
        {
          branch: FAKE_BRANCH,
          items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
          payment_status: 'paid',
          kiosk_discount_amount: 10,
          kiosk_discount_description: 'Manager discount',
        },
        { trustedCheckout: true }
      );
      expect(result.status).toBe(true);
      expect(collections.sales.insertOne.mock.calls[0][0]).toMatchObject({
        payment_status: 'Paid',
        total: 90,
        extra_discount: 10,
        discount_description: 'Manager discount',
      });
    });

    test.each([
      [true, 95, 0.5],
      [false, 94.5, 0],
      [undefined, 94.5, 0],
    ])('restaurant creation honours saved rounding %s', async (roundOff, total, adjustment) => {
      collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        roundOff,
        online_ordering: { store_id: 'SHOP1', mode: 'order' },
      });
      collections.sales = mkCol();
      collections.sales.insertOne.mockResolvedValue({ insertedId: FAKE_ID });
      collections.items = mkCol();
      collections.items.findOne.mockResolvedValue({
        _id: FAKE_ITEM,
        branch_id: FAKE_BRANCH,
        name: 'Paratha',
        selling_price: 45,
        tax: 5,
        tax_type: 'exclusive',
      });
      const result = await salesRepository.createOnlineOrder(
        {
          branch: FAKE_BRANCH,
          kiosk_table_no: 'T1',
          items: [{ item_id: FAKE_ITEM, item_quantity: 2, item_price: 45 }],
        },
        { staffOrder: true }
      );
      expect(result.status).toBe(true);
      expect(collections.sales.insertOne.mock.calls[0][0]).toMatchObject({
        sales_total: total,
        total,
        round_off: adjustment,
        sales_round_off: adjustment,
      });
    });

    test.each([
      ['zero-price fish', { selling_price: 0 }, 500],
      ['open-price fish', { selling_price: 100, open_price: true }, 500],
      ['quick-sale cake', { selling_price: 200, item_status: 'instant' }, 200],
    ])(
      'Captain %s keeps the amount through the automatic kitchen ticket',
      async (_label, product, entered) => {
        collections.branches = mkCol();
        collections.branches.findOne.mockResolvedValue({
          _id: FAKE_BRANCH,
          name: 'Main',
          online_ordering: { store_id: 'SHOP1', mode: 'order' },
        });
        collections.sales = mkCol();
        collections.sales.insertOne.mockResolvedValue({ insertedId: FAKE_ID });
        collections.items = mkCol();
        collections.items.findOne.mockResolvedValue({
          _id: FAKE_ITEM,
          name: 'Custom dish',
          tax: 0,
          tax_type: 'exclusive',
          branch_id: FAKE_BRANCH,
          ...product,
        });
        const result = await salesRepository.createOnlineOrder(
          {
            branch: FAKE_BRANCH,
            kiosk_table_no: 'T1',
            items: [{ item_id: FAKE_ITEM, item_quantity: 2, item_price: entered }],
          },
          { staffOrder: true }
        );
        expect(result.status).toBe(true);
        const saved = collections.sales.insertOne.mock.calls[0][0];
        expect(saved.items[0].priced_at_table).toBe(entered);
        expect(saved.changes[0].items[0].priced_at_table).toBe(entered);
        const printed = require('../../../../src/escpos-kot').renderKitchenTicket({
          title: 'New Order',
          items: saved.changes[0].items,
        });
        expect(Buffer.from(printed).toString('latin1')).toContain('Rs ' + entered);
        const screen = require('../../../src/helpers/kitchen-rounds').tickets(saved);
        expect(screen[0].items[0].priced_at_table).toBe(entered);
      }
    );

    test('returns error when no branch', async () => {
      const r = await salesRepository.createOnlineOrder({});
      expect(r.status).toBe(false);
      expect(r.message).toBe('Branch is required');
    });
    test('returns error when branch not found', async () => {
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue(null);
      const r = await salesRepository.createOnlineOrder({ branch: FAKE_BRANCH });
      expect(r.status).toBe(false);
      expect(r.message).toBe('Branch not found');
    });
    test('a branch that never configured QR refuses anonymous orders', async () => {
      // The endpoint is anonymous by design; the online identity is the opt-in.
      // Without this, any branch's raw ObjectId - no secret - was enough for
      // a stranger to put orders on its kitchen queue.
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({ _id: FAKE_BRANCH, name: 'Main' });
      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        items: [
          { item_id: FAKE_ITEM, item_name: 'Test', item_quantity: 1, item_price: 10, gst: 1 },
        ],
      });
      expect(r.status).toBe(false);
      expect(r.message).toMatch(/not enabled for this branch/);
      expect(r.data.state).toBe('disabled');
    });
    /*
     * THE SHAPE THIS FILE GOT WRONG.
     *
     * branch.kiosk is declared as an Array, seeded as an array, and written by
     * the settings screen with arrayFilters. Every write path produces an
     * array. This suite mocked an object, so `!branchDoc.kiosk.store_id` -
     * undefined on a real array - passed here and refused every order in
     * production. Nobody noticed because live kiosk traffic still goes to the
     * legacy PHP API.
     *
     * The array case is now the one that proves ordering works, and the object
     * case is kept only to show the resolver still tolerates it.
     */
    test('the array shape the settings screen actually writes can order', async () => {
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        online_ordering: { store_id: 'SHOP1', mode: 'order' },
      });
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.insertOne.mockResolvedValue({ insertedId: FAKE_ID });
      if (!collections.items) collections.items = mkCol();
      collections.items.findOne.mockResolvedValue({
        _id: FAKE_ITEM,
        name: 'Test',
        selling_price: 10,
        tax: 0,
        tax_type: 'exclusive',
        branch_id: FAKE_BRANCH,
      });
      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        items: [
          { item_id: FAKE_ITEM, item_name: 'Test', item_quantity: 1, item_price: 10, gst: 1 },
        ],
      });
      expect(r.status).toBe(true);
      expect(r.data.sale_id).toBeDefined();
    });
    test('the table on the printed code reaches the ticket, and so does the note on a line', async () => {
      /*
       * A code printed for table five sent the venue fields and not the
       * table, so a QR order from the shop's own floor reached the kitchen
       * with no table on it. And the line's description carried the
       * catalogue blurb instead of what the customer typed.
       */
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        online_ordering: { store_id: 'SHOP1', mode: 'order' },
      });
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.insertOne.mockResolvedValue({ insertedId: FAKE_ID });
      if (!collections.items) collections.items = mkCol();
      collections.items.findOne.mockResolvedValue({
        _id: FAKE_ITEM,
        name: 'Paneer Tikka',
        description: 'Charred on skewers, with mint chutney',
        selling_price: 280,
        tax: 0,
        tax_type: 'exclusive',
        branch_id: FAKE_BRANCH,
      });
      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        table: '5',
        fulfilment: 'dine_in',
        note: 'null',
        items: [{ item_id: FAKE_ITEM, item_quantity: 1, item_note: 'less spicy' }],
      });
      expect(r.status).toBe(true);
      const doc = collections.sales.insertOne.mock.calls[0][0];
      expect(doc.table_number).toBe('5');
      expect(doc.items[0].item_description).toBe('less spicy');
      /* The word "null" is what a page stores when it stores nothing. */
      expect(doc.notes).toBe('');
    });

    test('a line with no note prints no blurb', async () => {
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        online_ordering: { store_id: 'SHOP1', mode: 'order' },
      });
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.insertOne.mockResolvedValue({ insertedId: FAKE_ID });
      if (!collections.items) collections.items = mkCol();
      collections.items.findOne.mockResolvedValue({
        _id: FAKE_ITEM,
        name: 'Paneer Tikka',
        description: 'Charred on skewers, with mint chutney',
        selling_price: 280,
        tax: 0,
        tax_type: 'exclusive',
        branch_id: FAKE_BRANCH,
      });
      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        fulfilment: 'delivery',
        customer_name: 'Asha',
        customer_address: '12, Beach Road',
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
      });
      expect(r.status).toBe(true);
      const doc = collections.sales.insertOne.mock.calls[0][0];
      expect(doc.items[0].item_description).toBe('');
      expect(doc.customer_name).toBe('Asha');
      expect(doc.customer_address).toBe('12, Beach Road');
    });

    test('a dish the shop took off the online channel is refused by name', async () => {
      /* The menu and the ordering page both leave it out; reaching here with
         one is a stale tab or a direct post, and the kitchen must not see it
         either way. */
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        online_ordering: { store_id: 'SHOP1', mode: 'order' },
      });
      if (!collections.items) collections.items = mkCol();
      collections.items.findOne.mockResolvedValue({
        _id: FAKE_ITEM,
        name: 'Staff Meal',
        selling_price: 10,
        tax: 0,
        tax_type: 'exclusive',
        branch_id: FAKE_BRANCH,
        channel_off: ['online'],
      });
      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        items: [
          { item_id: FAKE_ITEM, item_name: 'Staff Meal', item_quantity: 1, item_price: 10, gst: 0 },
        ],
      });
      expect(r.status).toBe(false);
      expect(r.data.state).toBe('item_not_on_channel');
      expect(r.message).toMatch(/Staff Meal/);
    });
    test('menu mode refuses orders however they are addressed', async () => {
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        online_ordering: { store_id: 'SHOP1', mode: 'menu' },
      });
      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
      });
      expect(r.status).toBe(false);
      expect(r.data.state).toBe('menu_only');
    });
    test('a live pause refuses orders and says when it lifts', async () => {
      if (!collections.branches) collections.branches = mkCol();
      const until = new Date(Date.now() + 30 * 60000);
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        online_ordering: { store_id: 'SHOP1', paused_until: until },
      });
      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
      });
      expect(r.status).toBe(false);
      expect(r.data.state).toBe('paused');
    });
    test('creates QR order successfully', async () => {
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        online_ordering: { store_id: 'SHOP1' },
      });
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.insertOne.mockResolvedValue({ insertedId: FAKE_ID });
      // Prices come from the ITEM MASTER now, not the anonymous payload -
      // the order refuses items it cannot verify, so the lookup must answer.
      if (!collections.items) collections.items = mkCol();
      collections.items.findOne.mockResolvedValue({
        _id: FAKE_ITEM,
        name: 'Test',
        selling_price: 10,
        tax: 0,
        tax_type: 'exclusive',
      });
      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        items: [
          { item_id: FAKE_ITEM, item_name: 'Test', item_quantity: 1, item_price: 10, gst: 1 },
        ],
      });
      expect(r.status).toBe(true);
      expect(r.data.sale_id).toBeDefined();
    });

    /*
     * ORDERS FROM SOMEBODY ELSE'S BUILDING.
     *
     * A restaurant with nine tables ties up with the hotel across the road.
     * The hotel's rooms order through the same storefront and are not the same
     * orders: the room pays the agreed markup, the hotel is owed its cut, and
     * the food has to get to a room number rather than a table.
     *
     * These are the money tests. A markup that quietly becomes a commission,
     * or a table billed to a hotel, is an argument with a partner business
     * rather than a bug report.
     */
    const ROYAL = {
      code: 'RC',
      name: 'Royal Club Hotel',
      unit_label: 'Room',
      ask_floor: true,
      address: '12 Beach Road',
      delivery_note: 'Use the service lift',
      price_adjust_percent: 10,
      commission_percent: 10,
    };

    /* The settings live in several documents, each found by the key it holds,
       so the mock has to answer by key rather than with one canned document. */
    const settingsHolding = (docs) => {
      if (!collections.settings) collections.settings = mkCol();
      collections.settings.findOne.mockImplementation(async (filter) => {
        const key = Object.keys(filter || {})[0];
        return key in docs ? { [key]: docs[key] } : null;
      });
    };

    const openShopSelling = (price) => {
      if (!collections.branches) collections.branches = mkCol();
      collections.branches.findOne.mockResolvedValue({
        _id: FAKE_BRANCH,
        name: 'Main',
        online_ordering: { store_id: 'SHOP1', mode: 'order' },
      });
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.insertOne.mockResolvedValue({ insertedId: FAKE_ID });
      if (!collections.items) collections.items = mkCol();
      collections.items.findOne.mockResolvedValue({
        _id: FAKE_ITEM,
        name: 'Biryani',
        selling_price: price,
        tax: 0,
        tax_type: 'exclusive',
      });
    };

    const placed = () => collections.sales.insertOne.mock.calls[0][0];

    test('a hotel room pays the markup, and the hotel is owed its cut', async () => {
      openShopSelling(280);
      settingsHolding({ partner_venues: [ROYAL] });

      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        venue: 'RC',
        unit: '123',
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
      });

      expect(r.status).toBe(true);
      expect(r.data.total).toBe(308);
      expect(placed().venue_commission).toBe(30.8);
      expect(placed().venue.venue_name).toBe('Royal Club Hotel');
    });

    test('the shop own table pays the house price and owes nobody', async () => {
      openShopSelling(280);
      settingsHolding({ partner_venues: [ROYAL] });

      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        kiosk_table_no: '5',
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
      });

      expect(r.data.total).toBe(280);
      expect(placed().venue).toBeNull();
      expect(placed().venue_commission).toBe(0);
      expect(placed().table_number).toBe('5');
    });

    /*
     * A code printed before the settings changed must not become a phantom
     * markup. House price and no commission is the safe direction: a customer
     * charged the normal price is a bad QR code, a customer charged a markup
     * nobody agreed is a complaint.
     */
    test('a venue nobody recognises rejects the order instead of guessing a price', async () => {
      openShopSelling(280);
      settingsHolding({ partner_venues: [ROYAL] });

      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        venue: 'GONE',
        unit: '9',
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
      });

      expect(r).toMatchObject({ status: false, data: { state: 'pricing_rule_unavailable' } });
      expect(collections.sales.insertOne).not.toHaveBeenCalled();
    });

    /*
     * THE ONE THE DESTINATION STEP EXISTS FOR.
     *
     * A guest photographs the code in room 123 and sends it to a friend in
     * 456. Record only what the link said and the food goes to the wrong room,
     * with nothing anywhere showing that the link and the guest disagreed.
     */
    test('the room the customer confirmed beats the room the link named', async () => {
      openShopSelling(100);
      settingsHolding({ partner_venues: [ROYAL] });

      await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        venue: 'RC',
        unit: '123',
        destination: { unit: '456', floor: '4' },
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
      });

      expect(placed().venue.unit).toBe('456');
      expect(placed().venue.label).toBe('Royal Club Hotel, Room 456, floor 4');
      /* Copied onto the order, not looked up when the ticket prints: a note
         that changes next month must not rewrite what tonight's driver was
         told. */
      expect(placed().venue.delivery_note).toBe('Use the service lift');
    });

    test('a delivery fee is added to the total, not folded into the food', async () => {
      openShopSelling(200);
      settingsHolding({ channel_charges: { delivery: { fee: 40 } } });

      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        fulfilment: 'delivery',
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
      });

      expect(r.data.total).toBe(240);
      expect(r.data.delivery_fee).toBe(40);
      /* The food is still the food. A report that cannot separate them cannot
         tell a busy kitchen from an expensive courier. */
      expect(placed().sales_sub_total).toBe(200);
    });

    test('an order under the minimum is refused before anything is charged', async () => {
      openShopSelling(100);
      settingsHolding({ channel_charges: { delivery: { fee: 40, min_order: 300 } } });

      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        fulfilment: 'delivery',
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
      });

      expect(r.status).toBe(false);
      expect(r.data.state).toBe('below_minimum');
      expect(r.data.minimum).toBe(300);
    });

    test('a shop with no venues and no fees is unaffected by any of it', async () => {
      /* The common case, and the one that must cost nothing: one dining room,
         no partners, no delivery. */
      openShopSelling(280);
      settingsHolding({});

      const r = await salesRepository.createOnlineOrder({
        branch: FAKE_BRANCH,
        items: [{ item_id: FAKE_ITEM, item_quantity: 1 }],
      });

      expect(r.data.total).toBe(280);
      expect(r.data.delivery_fee).toBe(0);
      expect(placed().venue).toBeNull();
    });
  });

  /*
   * THE QUEUE BEHIND THE ALARM.
   *
   * A shop in manual mode holds every incoming online order until a person
   * accepts it. The kitchen has not been told, so no ticket printed and the
   * sales list is not where anybody would look - this queue is the only place
   * those orders exist on a screen.
   */
  describe('pendingOnlineOrders', () => {
    const rows = (list) => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({
          limit: jest.fn().mockReturnValue({
            toArray: jest.fn().mockResolvedValue(list),
          }),
        }),
      });
    };

    test('it asks for the four things a person has to see: undecided orders, the cancellations and changes customers asked for, and one they already made', async () => {
      /*
       * The first three are the same job - somebody deciding - so they belong
       * in one queue. A second screen is a screen nobody opens.
       *
       * The third arrived when the owner asked why an order past its window
       * offered nothing but Cancel. If a customer may ask for the whole order
       * to be called off, they may ask for two of something to be three.
       *
       * THE FOURTH IS NOT A DECISION AT ALL, and that is why it was missing.
       * A customer who cancels INSIDE the window does not ask for anything -
       * the order simply goes - and the only thing ever told about it was the
       * printer, over the desktop process bus. No badge, no chime, no row
       * anywhere. Owner: "when i asked cancel, deskto didnt show anthing."
       * It is the worse of the two cases: the ticket printed the moment the
       * order landed, so somebody may be cooking it. It rides in this queue
       * until a person has seen it, and then leaves.
       */
      rows([]);
      await salesRepository.pendingOnlineOrders({ branchId: FAKE_BRANCH });
      const filter = collections.sales.find.mock.calls[0][0];
      expect(filter.$or).toEqual([
        { order_state: 'pending' },
        { cancel_requested: true, sale_process: 'KOT' },
        { 'change_requested.at': { $exists: true }, sale_process: 'KOT' },
        { cancel_seen: false, customer_cancelled_at: { $exists: true } },
      ]);
    });

    test('the oldest is first, because that customer has waited longest', async () => {
      rows([]);
      await salesRepository.pendingOnlineOrders({ branchId: FAKE_BRANCH });
      const chain = collections.sales.find.mock.results[0].value;
      expect(chain.sort).toHaveBeenCalledWith({ created_date: 1 });
    });

    test('a hotel order reads as the hotel and the room, not as a code', async () => {
      /* Somebody at a till has three seconds to decide. "Royal Club Hotel,
         Room 123" is a decision; "rc/123" is a lookup. */
      rows([
        {
          _id: FAKE_ID,
          sales_id: 'SID1',
          venue: { label: 'Royal Club Hotel, Room 123', venue_name: 'Royal Club Hotel' },
          items: [{ item_name: 'Biryani', item_quantity: 2 }],
          total: 308,
        },
      ]);
      const r = await salesRepository.pendingOnlineOrders({});
      expect(r.data[0].destination).toBe('Royal Club Hotel, Room 123');
      expect(r.data[0].items[0].name).toBe('Biryani');
    });

    test('a table order still reads as its table', async () => {
      rows([{ _id: FAKE_ID, table_number: '5', items: [], total: 280 }]);
      const r = await salesRepository.pendingOnlineOrders({});
      expect(r.data[0].destination).toBe('5');
    });
  });

  /*
   * THE REPORT THAT MAKES A TIE-UP POSSIBLE.
   *
   * At the end of the month somebody has to work out what the hotel is owed.
   * Doing it from a sales list is an evening of arithmetic and a
   * disagreement, because the hotel has its own number and neither side can
   * check the other's.
   */
  describe('commissionReport', () => {
    const aggregates = function (venueRows, partnerRows) {
      if (!collections.sales) collections.sales = mkCol();
      let call = 0;
      collections.sales.aggregate.mockImplementation(function () {
        call += 1;
        return { toArray: jest.fn().mockResolvedValue(call === 1 ? venueRows : partnerRows) };
      });
    };

    const range = { starting_date: '2026-01-01', ending_date: '2026-01-31', branchid: [] };

    test('a hotel is one row, with what it brought in and what it is owed', async () => {
      aggregates(
        [{ _id: 'rc', name: 'Royal Club Hotel', orders: 40, sales: 12320, commission: 1120 }],
        []
      );
      const r = await salesRepository.commissionReport(range);
      expect(r.status).toBe(true);
      expect(r.data.rows[0].name).toBe('Royal Club Hotel');
      expect(r.data.rows[0].commission).toBe(1120);
      /* What the shop actually keeps: the number the report exists for. */
      expect(r.data.rows[0].net).toBe(11200);
    });

    /*
     * A shop can owe a hotel and an aggregator on the same day. They are
     * unrelated deals, and one report answers one question: what is going out
     * of this month's takings.
     */
    test('venues and aggregators are both counted, and told apart', async () => {
      aggregates(
        [{ _id: 'rc', name: 'Royal Club Hotel', orders: 10, sales: 3000, commission: 300 }],
        [{ _id: 'swiggy', orders: 20, sales: 9000, commission: 2250 }]
      );
      const r = await salesRepository.commissionReport(range);
      expect(
        r.data.rows.map(function (row) {
          return row.kind;
        })
      ).toEqual(['venue', 'partner']);
      expect(r.data.totals.commission).toBe(2550);
      expect(r.data.totals.orders).toBe(30);
    });

    test('a month with no partners at all is an empty report, not an error', async () => {
      aggregates([], []);
      const r = await salesRepository.commissionReport(range);
      expect(r.status).toBe(true);
      expect(r.data.rows).toEqual([]);
      expect(r.data.totals.commission).toBe(0);
    });
  });

  describe('decideOnOrder', () => {
    const held = (state) => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.findOne.mockResolvedValue({
        _id: FAKE_ID,
        order_state: state,
        branch_id: FAKE_BRANCH,
      });
    };

    test('accepting a held order records it and prints the ticket', async () => {
      held('pending');
      const r = await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'accepted' });
      expect(r.status).toBe(true);
      expect(r.data.state).toBe('accepted');
      expect(r.data.printed).toBe(true);
    });

    test('rejecting one records it and prints nothing', async () => {
      held('pending');
      const r = await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'rejected' });
      expect(r.data.state).toBe('rejected');
      expect(r.data.printed).toBe(false);
    });

    /*
     * THE ONE THAT COSTS FOOD.
     *
     * A double-tap on a slow screen is the ordinary way this happens, and two
     * tickets for one order is two lots of it cooked.
     */
    test('accepting twice does not print twice', async () => {
      held('accepted');
      const r = await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'accepted' });
      expect(r.status).toBe(true);
      expect(r.data.printed).toBe(false);
    });

    /* Rejecting food the kitchen has already started is a conversation and
       then a void, which is a different operation with a different audit
       trail. This must not quietly stand in for it. */
    test('an accepted order cannot be rejected out from under the kitchen', async () => {
      held('accepted');
      const r = await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'rejected' });
      expect(r.status).toBe(false);
      expect(r.data.state).toBe('accepted');
    });

    test('an order that is not there is said so, not silently accepted', async () => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.findOne.mockResolvedValue(null);
      const r = await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'accepted' });
      expect(r.status).toBe(false);
      expect(r.message).toBe('Order not found');
    });

    test('an order decision treats its id and tenant as literal values', async () => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.findOne.mockResolvedValue(null);
      await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'accepted' });

      const filter = collections.sales.findOne.mock.calls.at(-1)[0];
      expect(filter._id.$eq.toString()).toBe(FAKE_ID);
      expect(filter.license).toEqual({ $eq: FAKE_LICENSE });
      expect(filter.branch_id).toEqual({ $eq: FAKE_BRANCH });
    });

    /*
     * ACCEPTING HAS TO GET THE ORDER OUT OF THE QUEUE.
     *
     * Owner, with two orders on the screen and a screenshot of both: "online
     * order even i accept it not working... nothing happening in develop."
     *
     * Nothing was erroring. The order simply came back. An order sits in this
     * queue for FOUR different reasons (see pendingOnlineOrders) and only one
     * of them is "waiting to be accepted" - but the card looks the same for
     * two of them, so the button sends the word for a new order and the
     * server routed it to the approval state machine. If the state was
     * already `accepted` the machine correctly said "no change" and reported
     * success, and whatever had really put the row in the queue was never
     * cleared. Press it forever; it never leaves.
     */
    const queuedBecause = (over) => {
      if (!collections.sales) collections.sales = mkCol();
      collections.sales.findOne.mockResolvedValue({
        _id: FAKE_ID,
        branch_id: FAKE_BRANCH,
        order_state: 'accepted',
        sale_process: 'KOT',
        items: [],
        ...over,
      });
    };

    test('a change request with an EMPTY list still clears when accepted', async () => {
      /*
       * The exact shape on his screen. The queue holds an order on
       * `change_requested.at`; the card decides which buttons to draw on
       * `change_requested.items.length`, so an empty list reads as an
       * ordinary new order and sends `accepted` - a word this branch did not
       * answer to.
       */
      queuedBecause({ change_requested: { items: [], at: new Date() } });
      const r = await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'accepted' });
      expect(r.status).toBe(true);

      /* The row no longer matches the clause that put it in the queue... */
      const cleared = collections.sales.updateOne.mock.calls.find(
        (c) => c[1].$set && 'change_requested' in c[1].$set
      );
      expect(cleared[1].$set.change_requested).toBeNull();

      /* ...and it was ACCEPTED, not cancelled. An empty list handed to
         changeCustomerOrderItems means "the order is now nothing", so the
         first version of this fix would have cancelled an order somebody
         pressed "Accept and print" on. */
      expect(r.data.cancelled).toBeUndefined();
    });

    test('a change request is cleared by the refuse button too, whichever word it sends', async () => {
      queuedBecause({ change_requested: { items: [], at: new Date() } });
      const r = await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'rejected' });

      /*
       * What matters is that the row stops matching the clause that queued
       * it. The state machine may still refuse the state change itself - an
       * order the kitchen has already started cannot be rejected out from
       * under it, which is a separate and deliberate rule - but the request
       * is answered either way, so the card does not come back forever.
       */
      const cleared = collections.sales.updateOne.mock.calls.find(
        (c) => c[1].$set && 'change_requested' in c[1].$set
      );
      expect(cleared[1].$set.change_requested).toBeNull();
      expect(r).toBeDefined();
    });

    test('a cancellation request clears on the same button', async () => {
      queuedBecause({ cancel_requested: true });
      const r = await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'rejected' });
      expect(r.status).toBe(true);
      const written = collections.sales.updateOne.mock.calls.at(-1)[1].$set;
      expect(written.cancel_requested).toBe(false);
    });

    /*
     * AND THE ONE THE PROJECTION HID.
     *
     * decideOnOrder reads `cancel_seen` and `customer_cancelled_at` to answer
     * "the customer already called this off, so either button means seen".
     * Neither field was in its projection, so the read came back without
     * them, `undefined === false` was false, and that branch could never fire
     * - an order the customer had cancelled fell through to the state machine
     * and stuck in the queue exactly like the others.
     */
    test('an order the customer already cancelled is acknowledged, not re-decided', async () => {
      queuedBecause({ cancel_seen: false, customer_cancelled_at: new Date() });
      const r = await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'accepted' });
      expect(r.status).toBe(true);
      expect(r.data.seen).toBe(true);
      const written = collections.sales.updateOne.mock.calls.at(-1)[1].$set;
      expect(written.cancel_seen).toBe(true);
    });

    test('the read asks for every field the decisions are made on', async () => {
      /* A field read but not projected is undefined, and a branch that turns
         on it is dead code that no test of its logic can catch. */
      held('pending');
      await salesRepository.decideOnOrder({ saleId: FAKE_ID, decision: 'accepted' });
      const projection = collections.sales.findOne.mock.calls.at(-1)[1].projection;
      for (const field of [
        'order_state',
        'cancel_requested',
        'change_requested',
        'cancel_seen',
        'customer_cancelled_at',
      ]) {
        expect(projection[field]).toBe(1);
      }
    });
  });

  test('return product details map the paginated report rows without an undefined variable', async () => {
    if (!collections.sales) collections.sales = mkCol();
    collections.sales.aggregate.mockReturnValue({
      toArray: jest.fn().mockResolvedValue([
        {
          rows: [
            {
              _id: { item_id: FAKE_ID, item_name: 'Rice', sales_id: 'TEST-RETURN' },
              item_quantity: 2,
              total_amount: 100,
            },
          ],
          totals: [{ employees: 1, sales: 1, amount: 100 }],
        },
      ]),
    });
    const result = await salesRepository.returnProductReportPage({}, {});
    expect(result.status).toBe(true);
    expect(result.list).toEqual([
      { _id: FAKE_ID, name: 'Rice', item_quantity: 2, total_amount: 100 },
    ]);
  });

  describe('itemExpiryReportPage', () => {
    test('returns paginated expiry report', async () => {
      if (!collections.items) collections.items = mkCol();
      collections.items.countDocuments.mockResolvedValue(1);
      collections.items.find.mockReturnValue({
        toArray: jest.fn().mockResolvedValue([
          {
            name: 'Item1',
            available_quantity: 5,
            category_name: 'Cat',
            items_expiry_date: new Date(),
          },
        ]),
      });
      const r = await salesRepository.itemExpiryReportPage(
        { starting_date: '2026-01-01', ending_date: '2026-12-31', branchid: FAKE_BRANCH },
        {}
      );
      expect(r.status).toBe(true);
      expect(r.list).toBeDefined();
    });
    test('returns error on exception', async () => {
      if (!collections.items) collections.items = mkCol();
      collections.items.countDocuments.mockImplementation(() => {
        throw new Error('fail');
      });
      const r = await salesRepository.itemExpiryReportPage({}, {});
      expect(r.status).toBe(false);
    });
  });

  /*
   * getNewSaleModel: the multi-till poller's "has anything been sold?" probe.
   *
   * It used to call Model.getNewSaleModel(), which no model has ever defined.
   * The route in front of it 403'd everyone - it sat in the no-auth block
   * while demanding a permission - so the call never ran and the TypeError
   * behind it stayed hidden until the route was fixed.
   */
  describe('getNewSaleModel', () => {
    const mkModel = (doc) => ({
      findOne: jest.fn().mockReturnValue({
        sort: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue(doc),
      }),
    });

    test('it returns the newest sale id for the poller to compare', async () => {
      const Model = mkModel({ _id: 'abc123' });
      const r = await salesRepository.getNewSaleModel({ SaleModel: Model });
      expect(r.status).toBe(true);
      expect(r.data.sales_document_id).toBe('abc123');
    });

    test('it asks for the NEWEST, and for one field only', async () => {
      /* This runs on a timer while the sales list is open, so the query has to
         stay the cheapest thing that answers the question. */
      const Model = mkModel({ _id: 'abc123' });
      await salesRepository.getNewSaleModel({ SaleModel: Model });

      const chain = Model.findOne.mock.results[0].value;
      expect(chain.sort).toHaveBeenCalledWith({ created_date: -1 });
      expect(chain.select).toHaveBeenCalledWith({ _id: 1 });
    });

    test('it is scoped to the branch, not the whole collection', async () => {
      const Model = mkModel({ _id: 'abc123' });
      await salesRepository.getNewSaleModel({ SaleModel: Model });
      const query = Model.findOne.mock.calls[0][0];
      expect(query.branch_id).toBeDefined();
    });

    test('a branch with no sales yet answers null, not an error', async () => {
      /* A till that has not sold anything today is normal. The poller stores
         null and waits, which is exactly right. */
      const Model = mkModel(null);
      const r = await salesRepository.getNewSaleModel({ SaleModel: Model });
      expect(r.status).toBe(true);
      expect(r.data.sales_document_id).toBeNull();
    });

    test('a database error is reported rather than thrown at the poller', async () => {
      const Model = {
        findOne: jest.fn(() => {
          throw new Error('connection lost');
        }),
      };
      const r = await salesRepository.getNewSaleModel({ SaleModel: Model });
      expect(r.status).toBe(false);
    });
  });
});

/*
 * The item/category/customer details tables render row.items_total.toFixed(2)
 * on RAW sale documents. A demo-seeded sale (sales_total only) or an old
 * import without the denormalised totals white-paged the whole details view:
 * "Cannot read properties of undefined (reading 'toFixed')". Every row that
 * leaves these endpoints must be renderable.
 */
describe('_renderableSaleRows', () => {
  test('missing totals are answered from sales_total, returns from zero', () => {
    const rows = salesRepository._renderableSaleRows([
      { sales_id: 'S-DEMO-000001', sales_total: 149.999 },
      { sales_id: 'S-000002', items_total: 10, items_return_total: 2.5 },
      { sales_id: 'S-000003', total: 7 },
    ]);
    expect(rows[0].items_total).toBe(150);
    expect(rows[0].items_return_total).toBe(0);
    // rows that already carry totals keep them
    expect(rows[1].items_total).toBe(10);
    expect(rows[1].items_return_total).toBe(2.5);
    expect(rows[2].items_total).toBe(7);
    // and every row can be rendered the way the client renders it
    for (const r of rows) {
      expect(() => r.items_total.toFixed(2)).not.toThrow();
      expect(() => r.items_return_total.toFixed(2)).not.toThrow();
    }
  });

  test('junk shapes cost the number, never the page', () => {
    const rows = salesRepository._renderableSaleRows([
      { items_total: 'not-a-number', items_return_total: null },
    ]);
    expect(rows[0].items_total).toBe(0);
    expect(rows[0].items_return_total).toBe(0);
    expect(salesRepository._renderableSaleRows(null)).toEqual([]);
  });
});

describe('complete activity totals', () => {
  function model(rows) {
    const cursor = {
      close: jest.fn().mockResolvedValue(),
      async *[Symbol.asyncIterator]() {
        yield* rows;
      },
    };
    return { cursor, Model: { find: jest.fn(() => ({ lean: () => ({ cursor: () => cursor }) })) } };
  }
  test('uses integer accumulation for every bill and closes the cursor', async () => {
    const { Model, cursor } = model(
      Array.from({ length: 1001 }, () => ({ sales_total: 0.1, items_return_total: 0.01 }))
    );
    expect(await salesRepository._saleActivityTotals(Model, { branch_id: 'one' })).toEqual([
      { currencyCode: '', currencyDigits: 2, total: 100.1, return_total: 10.01 },
    ]);
    expect(Model.find).toHaveBeenCalledWith({ branch_id: 'one' });
    expect(cursor.close).toHaveBeenCalledTimes(1);
  });
  test('empty history returns no currency groups', async () => {
    const { Model } = model([]);
    expect(await salesRepository._saleActivityTotals(Model, {})).toEqual([]);
  });
  test('invalid transfer allocation fails the report and still closes the cursor', async () => {
    const { Model, cursor } = model([{ captain_transfer_allocation: {} }]);
    await expect(salesRepository._saleActivityTotals(Model, {})).rejects.toThrow();
    expect(cursor.close).toHaveBeenCalledTimes(1);
  });
});
