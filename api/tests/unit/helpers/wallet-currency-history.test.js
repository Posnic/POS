'use strict';

const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const Base = require('../../../src/models/base.model');
const sales = require('../../../src/repositories/sale.repository');
const { walletUnitDifference, checkoutWallet } = require('../../../src/helpers/customer-wallet');

let server, client, db, ledger;
const license = new ObjectId(),
  branch_id = new ObjectId(),
  customer_id = new ObjectId();
const scope = { license, branch_id, customer_id };
const usd = { currencyCode: 'USD', currencyDigits: 2, currencySymbol: '$' };
const difference = () => walletUnitDifference(ledger, customer_id, license, branch_id, usd);
const checkout = () =>
  checkoutWallet(db, {
    license,
    branchId: branch_id,
    customerId: customer_id,
    displayed: 5,
    currency: usd,
    total: 1,
    paid: 1,
  });
const pay = (id) =>
  sales.salesPaymentCloseModel({
    license,
    branch_id,
    id: String(customer_id),
    sales: [{ id: String(id), amount: 1, paidamount: 0 }],
  });

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
  db = client.db('wallet');
  ledger = db.collection('transaction');
  jest.spyOn(Base, 'getDb').mockResolvedValue(db);
}, 60000);

afterAll(async () => {
  jest.restoreAllMocks();
  await client?.close();
  await server?.stop();
}, 60000);

beforeEach(async () => {
  await db.dropDatabase();
  await db.collection('branches').insertOne({ _id: branch_id, license, currency: 'USD' });
  await db.collection('customers').insertOne({ _id: customer_id, license, branch_id, balance: 5 });
});

const bill = () => ({
  ...scope,
  ...usd,
  _id: new ObjectId(),
  sales_total: 1,
  sale_process: 'Add',
  payment_status: 'Unpaid',
  payment_pending: 1,
  partial_balance: 0,
});

test('unverified funds survive a currency change without funding checkout or an existing bill', async () => {
  const branches = db.collection('branches');
  await branches.updateOne({ _id: branch_id }, { $set: { currency: 'INR' } });
  const old = { ...scope, type: 'in', amount: 5 };
  await ledger.insertOne(old);
  await branches.updateOne({ _id: branch_id }, { $set: { currency: 'USD' } });
  const sale = bill();
  await db.collection('sales').insertOne(sale);
  expect((await difference()).entry).toEqual({ code: null, digits: null });
  expect(await checkout()).toBeNull();
  expect(await pay(sale._id)).toMatchObject({ status: false, message: 'WALLET_UNIT_CONFLICT' });
  expect(await ledger.find().toArray()).toEqual([old]);
  expect(await db.collection('sales').findOne()).toEqual(sale);
  expect((await db.collection('customers').findOne()).balance).toBe(5);
});

test('fully spent history does not block new funds or conceal a stamped mismatch', async () => {
  await ledger.insertMany([
    { ...scope, type: 'in', amount: 0.1 },
    { ...scope, type: 'in', amount: 0.2 },
    { ...scope, type: 'out', amount: 0.3 },
    { ...scope, type: 'in', amount: 5, ...usd, wallet_unit_v1: true },
    { ...scope, type: 'in', amount: 10, branch_id: new ObjectId() },
    { ...scope, type: 'in', amount: 10, license: new ObjectId() },
  ]);
  expect(await difference()).toBeNull();
  expect(await checkout()).toMatchObject({ amount: 1 });
  await ledger.insertOne({
    ...scope,
    type: 'out',
    amount: 1,
    ...usd,
    wallet_unit_v1: true,
    currencyCode: 'INR',
  });
  expect((await difference()).entry.code).toBe('INR');
});

test('a repaired debit keeps the original currency even when retry runs after an outlet change', async () => {
  await ledger.insertOne({ ...scope, type: 'in', amount: 5, ...usd, wallet_unit_v1: true });
  const sale = bill();
  await db.collection('sales').insertOne(sale);
  expect(await pay(sale._id)).toMatchObject({ status: true, data: 4 });
  const key = { sale_id: sale._id };
  const original = await ledger.findOne(key);
  expect(original).toMatchObject({ wallet_unit_v1: true, currencyCode: 'USD', currencyDigits: 2 });
  await ledger.deleteOne(key);
  await db.collection('branches').updateOne({ _id: branch_id }, { $set: { currency: 'INR' } });
  expect(await pay(sale._id)).toMatchObject({ status: true, data: 4 });
  expect(await pay(sale._id)).toMatchObject({ status: true, data: 4 });
  expect(await ledger.find(key).toArray()).toEqual([original]);
});

test('an unverified deposit cannot be offset across outlets or by an unrelated stamped debit', async () => {
  const other = new ObjectId();
  await ledger.insertMany([
    { ...scope, type: 'in', amount: 5, currencyCode: 'USD' },
    { ...scope, type: 'out', amount: 5, branch_id: other },
    { ...scope, type: 'out', amount: 5, ...usd, wallet_unit_v1: true },
  ]);
  const units = await walletUnitDifference(ledger, customer_id, license, branch_id, usd, {
    customer_id,
    license,
    branch_id: { $in: [branch_id, other] },
  });
  expect(units.entry).toEqual({ code: null, digits: null });
  expect(await difference()).toEqual(units);
});

test.each([true, false])(
  'unverified deposits take priority over a reference rate, foreign first %s',
  async (foreignFirst) => {
    const foreign = {
      ...scope,
      ...usd,
      type: 'in',
      amount: 1,
      wallet_unit_v1: true,
      currencyCode: 'INR',
      currencySymbol: '₹',
    };
    const unknown = { ...scope, type: 'in', amount: 4 };
    await ledger.insertMany(foreignFirst ? [foreign, unknown] : [unknown, foreign]);
    expect(await difference()).toMatchObject({
      unverified: true,
      entry: { code: null, digits: null },
    });
    expect(await checkout()).toBeNull();
    expect(await ledger.countDocuments()).toBe(2);
    await ledger.insertOne({ ...scope, type: 'out', amount: 4 });
    expect(await difference()).toEqual({
      entry: { code: 'INR', digits: 2 },
      outlet: { code: 'USD', digits: 2 },
    });
  }
);
