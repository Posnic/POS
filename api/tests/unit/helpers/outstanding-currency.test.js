'use strict';

const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const Customers = require('../../../src/repositories/customer.repository');

let server, client, db, ledger, sales;
const outlet = new ObjectId(),
  license = new ObjectId(),
  customer = new ObjectId();
const scope = { branch_id: outlet, license, customer_id: customer };
const usd = { currencyCode: 'USD', currencyDigits: 2 };
const receipt = {
  ...scope,
  ...usd,
  _id: new ObjectId(),
  sale_process: 'Add',
  payment_status: 'Partial',
  payment_pending: 9,
};
const debt = { ...scope, type: 'out', amount: 0, pending: 9, sale_id: receipt._id };
const repository = new Customers();
async function report(page = 1) {
  const result = await repository.getCustomerOutstandingReport({
    branchIds: [String(outlet)],
    reportLicense: license,
    page,
    limit: 1,
  });
  expect(result.status).toBe(true);
  return result.data;
}
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
  db = client.db('due_units');
  ledger = db.collection('transaction');
  sales = db.collection('sales');
  await db.collection('branches').insertOne({ _id: outlet, license, ...usd });
  jest.spyOn(repository, 'getCollection').mockImplementation(async (name) => db.collection(name));
}, 60000);
afterAll(async () => {
  jest.restoreAllMocks();
  await client?.close();
  await server?.stop();
}, 60000);
beforeEach(async () => {
  await ledger.deleteMany({});
  await sales.deleteMany({});
});

test.each([
  ['missing', null],
  ['another customer', { customer_id: new ObjectId() }],
  ['another shop', { license: new ObjectId() }],
  ['another outlet', { branch_id: new ObjectId() }],
  ['conflicting unit', { currencyCode: 'INR' }],
  ['conflicting alias', { currency_code: 'JPY' }],
  ['changed precision', { currencyDigits: 3 }],
  ['different amount', { payment_pending: 12 }],
  ['training', { training: true }],
  ['cancelled', { status: 'Cancelled' }],
  ['settled', { payment_status: 'Paid' }],
])('%s cannot validate a pending amount', async (_, change) => {
  await ledger.insertOne({ ...debt });
  if (change) await sales.insertOne({ ...receipt, ...change });
  const result = await report();
  expect(result.list[0]).toMatchObject({ due: null, pending: null });
  expect(result.totals).toEqual({ due: null, pending: null });
});

test('a repeated receipt link cannot double the debt', async () => {
  await ledger.insertMany([{ ...debt }, { ...debt, sale_id: String(receipt._id) }]);
  await sales.insertOne({ ...receipt });
  const result = await report();
  expect(result.list[0]).toMatchObject({ due: null, pending: null });
  expect(result.totals).toEqual({ due: null, pending: null });
});

test('receipt-only debt survives unresolved wallet entries, including off page', async () => {
  await sales.insertOne({ ...receipt });
  await ledger.insertMany([
    { ...debt, sale_id: String(receipt._id) },
    { ...scope, type: 'in', amount: 5 },
    { ...scope, ...usd, type: 'in', amount: 3, wallet_unit_v1: true },
    { ...scope, ...usd, type: 'in', amount: 1, currencyCode: 'INR', wallet_unit_v1: true },
    {
      ...scope,
      ...usd,
      customer_id: new ObjectId(),
      type: 'in',
      amount: 1,
      pending: 4,
      wallet_unit_v1: true,
      updated_date: new Date(),
    },
  ]);
  const a = await report(),
    b = await report(2);
  expect(a.list[0]).toMatchObject({ wallet: 1, pending: 4, due: 4 });
  expect(b.list[0]).toMatchObject({
    credit: null,
    debit: null,
    wallet: null,
    pending: 9,
    due: null,
  });
  expect(a.totals).toEqual({ due: null, pending: 13 });
  expect(b.totals).toEqual(a.totals);
});

test('a foreign debit cannot cancel a known credit', async () => {
  await ledger.insertMany([
    { ...scope, ...usd, type: 'in', amount: 5, wallet_unit_v1: true },
    { ...scope, ...usd, type: 'out', amount: 5, currencyCode: 'INR', wallet_unit_v1: true },
  ]);
  expect((await report()).list[0]).toMatchObject({ wallet: null, due: null });
});

test('a rename retains the latest name and one verified balance', async () => {
  await ledger.insertMany([
    {
      ...scope,
      ...usd,
      customer_name: 'Old',
      type: 'out',
      amount: 3,
      wallet_unit_v1: true,
      created_date: new Date(1000),
    },
    {
      ...scope,
      ...usd,
      customer_name: 'New',
      type: 'in',
      amount: 1,
      wallet_unit_v1: true,
      created_date: new Date(2000),
    },
  ]);
  const data = await report();
  expect(data.total).toBe(1);
  expect(data.list[0]).toMatchObject({ name: 'New', wallet: -2, due: 2 });
});
test.each([
  { currency_code: 'INR' },
  { currency_digits: 3 },
  { amount: 0.001 },
  { amount: Infinity },
  { wallet_unit_v1: false },
])('invalid wallet %j cannot contribute to totals', async (bad) => {
  await ledger.insertOne({
    ...scope,
    ...usd,
    type: 'in',
    amount: 1,
    pending: 4,
    wallet_unit_v1: true,
    ...bad,
  });
  const data = await report();
  expect(data.list[0]).toMatchObject({ wallet: null, due: null });
  expect(data.totals.due).toBeNull();
});
