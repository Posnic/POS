'use strict';

const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const DashboardModel = require('../../../src/models/dashboard.model');

let server, client, ledger;
const branch = new ObjectId();
const license = new ObjectId();
const customer = new ObjectId();

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
  ledger = client.db('pending_dashboard').collection('transaction');
  const entry = (index, changes = {}) => ({
    branch_id: branch,
    license,
    customer_id: new ObjectId(),
    customer_name: 'Buyer ' + index,
    updated_date: new Date(Date.UTC(2025, 0, index)),
    type: 'in',
    amount: 0,
    pending: 2,
    ...changes,
  });
  await ledger.insertMany([
    entry(10, { branch_id: new ObjectId() }),
    entry(11, { license: new ObjectId() }),
    entry(12, { pending: 0 }),
    entry(1, { customer_id: customer, amount: 10, pending: 0 }),
    entry(2),
    entry(3),
    entry(4),
    entry(5),
    entry(6, {
      customer_id: customer,
      customer_name: 'Buyer 1',
      branch_id: String(branch),
      license: String(license),
      type: 'out',
      amount: 7,
      pending: 5,
    }),
  ]);
}, 30000);

afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  await client?.close();
  await server?.stop();
});

function dashboard() {
  jest
    .spyOn(DashboardModel.prototype, 'initializeDB')
    .mockResolvedValue(client.db('pending_dashboard'));
  const model = new DashboardModel();
  model.branchId = branch;
  model.licenseId = license;
  jest.spyOn(model, 'getCollection').mockResolvedValue(ledger);
  jest.spyOn(console, 'log').mockImplementation(() => {});
  return model;
}

test('only reads the scoped aggregation once without sampling or logging ledger entries', async () => {
  const model = dashboard();
  const counts = jest.spyOn(ledger, 'countDocuments');
  const sample = jest.spyOn(ledger, 'findOne');
  const aggregate = jest.spyOn(ledger, 'aggregate');
  const result = await model.getPendingActivitiesModel({});
  expect(result.status).toBe(true);
  expect(counts.mock.calls.length).toBe(0);
  expect(sample.mock.calls.length).toBe(0);
  expect(aggregate.mock.calls.length).toBe(1);
  expect(console.log.mock.calls.length).toBe(0);
});

test('shows four latest outstanding customers with the original wallet and due amounts', async () => {
  const result = await dashboard().getPendingActivitiesModel({});
  expect(result.data.map((row) => row.name)).toEqual(['Buyer 1', 'Buyer 5', 'Buyer 4', 'Buyer 3']);
  expect(result.data[0]).toEqual({
    id: String(customer),
    name: 'Buyer 1',
    wallet: 3,
    pending: 5,
    due: 5,
    outstandingCustomersModal: false,
  });
});

test.each(['branchId', 'licenseId'])('skips ledger access without %s', async (key) => {
  const model = dashboard();
  model[key] = null;
  const result = await model.getPendingActivitiesModel({});
  expect(result.status).toBe(false);
  expect(result.data).toBeNull();
  expect(model.getCollection).not.toHaveBeenCalled();
});
