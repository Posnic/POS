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
async function report(page = 1, customerId) {
  const result = await repository.getCustomerOutstandingReport({
    branchIds: [String(outlet)],
    reportLicense: license,
    customerId,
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
  const result = await report(1, String(customer));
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
test('a receipt arriving first stays visible exactly once when its ledger catches up', async () => {
  await sales.insertOne({ ...receipt, customer_name: 'Invoice buyer' });
  for (const stage of ['before', 'after', 'reopen']) {
    if (stage === 'after')
      await ledger.insertOne({
        ...debt,
        sale_id: String(receipt._id),
        customer_name: 'Invoice buyer',
      });
    const data = await report();
    expect(data.total).toBe(1);
    expect(data.list[0]).toMatchObject({
      id: String(customer),
      name: 'Invoice buyer',
      pending: 9,
      due: 9,
    });
    expect(data.totals).toEqual({ pending: 9, due: 9 });
  }
  expect(await ledger.countDocuments()).toBe(1);
  expect(await sales.countDocuments()).toBe(1);
});
test('one linked sale plus one receipt-only sale, excluding holds, other outlets and inactive sales', async () => {
  await ledger.insertOne({ ...debt });
  const excluded = [
    { branch_id: new ObjectId() },
    { license: new ObjectId() },
    { sale_process: 'Hold' },
    { sale_process: 'KOT' },
    { training: '1' },
    { deleted: 1 },
    { is_deleted: 'true' },
    { is_training: true },
    { status: 'voided' },
    { payment_status: 'Paid' },
    { customer_id: null },
    { sale_process: 'FullReturn' },
  ];
  await sales.insertMany([
    { ...receipt },
    { ...receipt, _id: new ObjectId(), payment_status: 'Unpaid', payment_pending: 7 },
    ...excluded.map((change) => ({ ...receipt, _id: new ObjectId(), ...change })),
  ]);
  const data = await report();
  expect(data.total).toBe(1);
  expect(data.totals).toEqual({ pending: 16, due: 16 });
});
test('a missing receipt currency is flagged and cannot contaminate verified totals', async () => {
  await sales.insertOne({ ...receipt, currencyCode: null });
  const data = await report();
  expect(data.total).toBe(1);
  expect(data.totals).toEqual({ pending: null, due: null });
});
test('an invoice-only customer filter holds even when another buyer also has debts', async () => {
  await sales.insertMany([
    { ...receipt },
    { ...receipt, _id: new ObjectId(), customer_id: new ObjectId(), payment_pending: 18 },
  ]);
  const result = await repository.getCustomerOutstandingReport({
    branchIds: [String(outlet)],
    reportLicense: license,
    customerId: String(customer),
  });
  expect(result.data.total).toBe(1);
  expect(result.data.totals).toEqual({ pending: 9, due: 9 });
});
test.each(['Partialy Paid', 'Partially Paid', 'Pending'])(
  'receipt-only %s remains visible until payment',
  async (payment_status) => {
    await sales.insertOne({ ...receipt, payment_status });
    expect((await report()).totals).toEqual({ due: 9, pending: 9 });
    await sales.updateOne(
      { _id: receipt._id },
      { $set: { payment_status: 'Paid', payment_pending: 0 } }
    );
    expect((await report()).total).toBe(0);
    // A delayed ledger never reopens the amount as collectible.
    await ledger.insertOne({ ...debt });
    expect((await report()).totals).toEqual({ due: null, pending: null });
    await ledger.updateOne({ sale_id: receipt._id }, { $set: { pending: 0 } });
    expect((await report()).total).toBe(0);
  }
);
test('late conflicting receipt on a later page withholds the summary across pages', async () => {
  await sales.insertMany([
    { ...receipt, created_date: new Date(1000) },
    {
      ...receipt,
      _id: new ObjectId(),
      customer_id: new ObjectId(),
      currencyCode: 'INR',
      created_date: new Date(0),
    },
  ]);
  const first = await report();
  expect(first.total).toBe(2);
  expect(first.list[0]).toMatchObject({ id: String(customer), pending: 9, due: 9 });
  expect(first.totals).toEqual({ due: null, pending: null });
  expect((await report(2)).list[0]).toMatchObject({ pending: null, due: null });
});

const outstandingCustomers = require('../../../src/helpers/outstanding-customers');
async function history(skip = 0, limit = 10) {
  const match = {
    ...scope,
    license: { $in: [license, String(license)] },
    branch_id: { $in: [outlet, String(outlet)] },
  };
  const [result] = await ledger
    .aggregate(outstandingCustomers(match, usd, { saleMatch: match, skip, limit }))
    .toArray();
  return result;
}
test('history reconciles one bill before and after delivery without transferring private fields', async () => {
  await sales.insertOne({
    ...receipt,
    sales_total: 25,
    sales_id: 'INV-073',
    internal_notes: 'internal',
  });
  const first = await history();
  expect(first.rows).toHaveLength(1);
  expect(first.rows[0]).toMatchObject({
    receiptNumber: 'INV-073',
    invoiceOnly: true,
    sale_total: 25,
    pending: 9,
  });
  expect(first.rows[0]).not.toHaveProperty('internal_notes');
  expect(first.totals[0]).toMatchObject({ count: 1, due: 9, totalAmountDue: 0, dueReview: false });
  await ledger.insertOne({
    ...debt,
    description: 'Preserve note',
    license: String(license),
    branch_id: String(outlet),
    wallet_attachment: { content: 'omit' },
    wallet_parent_v1: 'omit',
  });
  const after = await history();
  expect(after.rows).toHaveLength(1);
  expect(after.rows[0]).toMatchObject({
    receiptNumber: 'INV-073',
    description: 'Preserve note',
    sale_total: 25,
    pending: 9,
  });
  expect(after.rows[0]).not.toHaveProperty('wallet_attachment.content');
  expect(after.rows[0]).not.toHaveProperty('wallet_parent_v1');
  expect(after.totals[0]).toMatchObject({ count: 1, due: 9, totalAmountDue: 0, dueReview: false });
  await ledger.insertOne({ ...debt });
  expect((await history()).totals[0].dueReview).toBe(true);
});
test('history pages retain ledger rows, count and due without importing another outlet', async () => {
  await sales.insertMany([
    { ...receipt, sales_id: 'INV-073' },
    { ...receipt, _id: new ObjectId(), branch_id: new ObjectId() },
  ]);
  await ledger.insertMany(
    [1, 2].map((amount) => ({ ...scope, ...usd, type: 'in', amount, wallet_unit_v1: true }))
  );
  const pages = await Promise.all([0, 1, 2, 3].map((skip) => history(skip, 1)));
  expect(pages.map((x) => x.rows.length)).toEqual([1, 1, 1, 0]);
  for (const page of pages)
    expect(page.totals[0]).toMatchObject({ count: 3, totalAmountDue: 3, due: 9, dueReview: false });
  const rows = pages.flatMap((x) => x.rows);
  expect(new Set(rows.map((x) => String(x._id || x.sale_id))).size).toBe(3);
  expect(rows.find((x) => x.invoiceOnly).sale_total).toBeNull();
});
test('history withholds a mismatched invoice currency', async () => {
  await sales.insertOne({ ...receipt, currencyCode: 'JPY' });
  expect((await history()).totals[0].dueReview).toBe(true);
});

async function exportHistory() {
  return ledger
    .aggregate(
      outstandingCustomers(scope, usd, { saleMatch: scope, skip: 5, limit: 1, exportAll: true })
    )
    .toArray();
}
test('CSV ignores stale page bounds and rechecks conflicts beyond the visible page', async () => {
  await sales.insertOne({ ...receipt, sales_id: 'INV-073', sales_total: 25 });
  const wallet = { ...scope, ...usd, wallet_unit_v1: true, type: 'in', amount: 1 };
  await ledger.insertMany([
    { ...debt },
    { ...wallet, wallet_attachment: { content: 'private' }, transaction_image: 'omit' },
    { ...wallet },
  ]);
  const exported = await exportHistory();
  expect(exported).toHaveLength(3);
  for (const { row, totals } of exported) {
    expect(totals).toMatchObject({
      count: 3,
      totalPendingAmount: 9,
      totalAmountDue: 2,
      dueReview: false,
    });
    expect(row).not.toHaveProperty('wallet_attachment');
    expect(row).not.toHaveProperty('transaction_image');
  }
  expect(exported[2].row.receiptNumber).toBe('INV-073');
  await ledger.insertOne({ ...debt });
  expect((await exportHistory())[0].totals.dueReview).toBe(true);
});
test('CSV can exceed one BSON document without dropping entries', async () => {
  const text = 'x'.repeat(9000);
  await ledger.insertMany(
    Array.from({ length: 1900 }, (_, i) => ({
      ...scope,
      ...usd,
      type: 'in',
      amount: 1,
      wallet_unit_v1: true,
      description: i + text,
    }))
  );
  const exported = await exportHistory();
  expect(exported).toHaveLength(1900);
  expect(exported[0].totals).toMatchObject({ count: 1900, totalAmountDue: 1900, dueReview: false });
  expect(exported.reduce((n, entry) => n + entry.row.description.length, 0)).toBeGreaterThan(
    16 * 1024 * 1024
  );
}, 30000);
async function checkout() {
  return ledger.aggregate(outstandingCustomers(scope, usd, { totalsOnly: true })).toArray();
}
test('checkout reads the same due before and after ledger arrival without returning customer or invoice details', async () => {
  await sales.insertOne({ ...receipt, sales_id: 'INV-073', sales_total: 25 });
  const expected = [{ totalAmountDue: 0, totalPendingAmount: 9, dueReview: false }];
  expect(await checkout()).toEqual(expected);
  await ledger.insertOne({ ...debt });
  expect(await checkout()).toEqual(expected);
  await ledger.insertOne({ ...debt });
  expect((await checkout())[0].dueReview).toBe(true);
});
test('checkout retains wallet-only credit and excludes other outlets', async () => {
  await ledger.insertOne({ ...scope, ...usd, type: 'in', wallet_unit_v1: true, amount: 5 });
  await sales.insertOne({ ...receipt, branch_id: new ObjectId() });
  expect(await checkout()).toEqual([
    { totalAmountDue: 5, totalPendingAmount: 0, dueReview: false },
  ]);
  await sales.insertOne({ ...receipt, _id: new ObjectId(), currencyCode: 'INR' });
  expect((await checkout())[0].dueReview).toBe(true);
});
