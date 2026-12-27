const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');

test('collect imported credit through the authenticated sales API and preserve it during sync', async (t) => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  let server = null;
  const mongo = await MongoMemoryServer.create();
  t.after(async () => {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
  });
  process.env.MONGODB_URI = mongo.getUri('import_credit_test');
  await mongoose.connect(process.env.MONGODB_URI);

  const db = mongoose.connection.db;
  const BaseModel = require('../src/models/base.model');
  BaseModel.database = db;
  BaseModel.mongoClient = mongoose.connection.getClient();
  BaseModel._connectedUri = process.env.MONGODB_URI;
  const app = require('../app');
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  const id = () => new mongoose.Types.ObjectId();
  const { postExternalSale } = require('../src/services/extension-external-sales');
  const ObjectId = mongoose.Types.ObjectId;
  const license = id(),
    branchId = id(),
    userId = String(id()),
    productId = String(id());
  const descriptor = {
    id: 'example.marketplace',
    packageDigest: 'f'.repeat(64),
    requiredCapabilities: ['sales.external-posting.v1'],
  };
  const approval = {
    license,
    branch_id: branchId,
    extensionId: descriptor.id,
    packageDigest: descriptor.packageDigest,
    connectorReaderId: 'e'.repeat(24),
    externalSales: {
      enabled: true,
      writerId: userId,
      activatedAt: '2020-01-01T00:00:00Z',
      currency: 'HKD',
      provider: 'Example',
    },
  };
  const event = () => ({
    eventId: '1'.repeat(64),
    sourceReference: 'ORDER-1',
    provider: 'Example',
    currency: 'HKD',
    recognizedAt: '2020-01-02T01:00:00.000Z',
    totalMinor: 1900,
    lines: [
      {
        productId,
        quantity: 2,
        unitPriceMinor: 1000,
        discountMinor: 100,
        taxMinor: 0,
        totalMinor: 1900,
      },
    ],
  });

  const customerId = new ObjectId();
  await db.collection('branches').insertOne({ _id: branchId, license, currency: 'HKD' });
  await db.collection('items').insertOne({
    _id: new ObjectId(productId),
    license,
    branch_id: branchId,
    name: 'Test item',
    unit: 'unit',
    company_price: 4,
    available_quantity: 10,
    item_status: 'active',
  });
  await db.collection('customers').insertOne({
    _id: customerId,
    license,
    branch_id: branchId,
    name: 'Marketplace debtor',
    partial_balance: true,
  });
  const creditApproval = {
    ...approval,
    externalSales: {
      ...approval.externalSales,
      receivableCustomerId: String(customerId),
      saleDateBasis: 'order',
    },
  };
  const input = {
    ...event(),
    sourceOrder: { reference: 'ORDER-1', orderedAt: '2020-01-01T22:10:00.000Z' },
  };
  const args = {
    db,
    scope: { license, branchId },
    descriptor,
    actor: { userId },
    approval: creditApproval,
    input,
  };
  await postExternalSale(args);
  const sale = await db.collection('sales').findOne({});

  async function operator(name, write) {
    const _id = id();
    await db.collection('users').insertOne({
      _id,
      license,
      username: name,
      email: name + '@example.test',
      activate: true,
      usertype: 'staff',
      branch_access: [{ branch_id: branchId }],
      access: { sales: { read: true, write } },
    });
    return require('../src/middleware/auth').signToken(String(_id));
  }
  const cashier = await operator('cashier', true),
    viewer = await operator('viewer', false);
  async function call(token, body, expected = 200) {
    const path = body ? 'sales/credit-collection/' : 'sales/';
    const res = await fetch(
      'http://127.0.0.1:' + server.address().port + '/api/' + path + String(sale._id),
      {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + token,
          'Content-Type': 'application/json',
          'x-branch-id': String(branchId),
        },
        body: JSON.stringify(body),
      }
    );
    const result = await res.json();
    assert.equal(res.status, expected, result.message);
    return result.data;
  }
  // The order belongs to 2 January HKT. Exclude it from 1 January even on a UTC host.
  for (const [day, expected] of [
    ['01', 0],
    ['02', 1],
  ]) {
    const filters = JSON.stringify({
      date: {
        $gte: new Date('2020-01-' + day + 'T00:00:00+08:00').toISOString(),
        $lte: new Date('2020-01-' + day + 'T23:59:59.999+08:00').toISOString(),
      },
    });
    const query = new URLSearchParams({
      filters,
      customerLookup: String(customerId),
      include_summary: 'true',
    });
    const response = await fetch(
      'http://127.0.0.1:' + server.address().port + '/api/sales?' + query,
      {
        headers: { Authorization: 'Bearer ' + cashier, 'x-branch-id': String(branchId) },
      }
    );
    assert.equal(response.status, 200);
    const data = (await response.json()).data;
    assert.equal(data.total, expected);
    if (expected) {
      assert.equal(data.list[0].order_reference, 'ORDER-1');
      assert.equal(data.list[0].order_currency, 'HKD');
      assert.equal(data.summary.count, 0);
      assert.equal(data.summary.completedCount, 1);
      assert.equal(data.summary.currencies[0].completedTotal, 19);
      assert.equal(data.summary.currencies[0].outstanding, 19);
    }
  }
  const term = { $regex: '^order-1$', $options: 'i' };
  for (const search of [
    { sales_id: term },
    { $or: [{ sales_id: term }, { customer_name: term }] },
  ]) {
    const query = new URLSearchParams({ filters: JSON.stringify(search) });
    const result = await fetch(
      'http://127.0.0.1:' + server.address().port + '/api/sales?' + query,
      {
        headers: { Authorization: 'Bearer ' + cashier, 'x-branch-id': String(branchId) },
      }
    );
    assert.equal(result.status, 200);
    assert.equal((await result.json()).data.list[0].order_reference, 'ORDER-1');
  }
  const first = {
    customer_id: String(customerId),
    method: 'Bank transfer',
    amount: 10,
    expected_balance: 19,
    payment_revision: 0,
    request_id: 'qa-first',
    register_id: null,
  };
  await call(viewer, first, 403);
  const branches = db.collection('branches');
  await branches.updateOne(
    { _id: branchId },
    { $set: { cash_register_enable: true, register: [{ register_id: id() }] } }
  );
  await call(cashier, first, 409);
  assert.equal(await db.collection('transaction').countDocuments({ type: 'in' }), 0);
  await branches.updateOne({ _id: branchId }, { $set: { cash_register_enable: false } });
  assert.equal((await call(cashier)).payment_pending, 19);
  assert.equal((await call(cashier, first)).balance, 9);
  assert.equal((await call(cashier, first)).already, true);
  await call(cashier, { ...first, amount: 1, request_id: 'stale' }, 409);
  await postExternalSale(args);
  const partial = await call(cashier);
  assert.equal(partial.payment_pending, 9);
  assert.equal(partial.credit_payment_revision, 1);
  assert.equal(
    (
      await call(cashier, {
        ...first,
        amount: 9,
        expected_balance: 9,
        payment_revision: 1,
        request_id: 'qa-final',
      })
    ).balance,
    0
  );
  await postExternalSale(args);
  assert.equal((await call(cashier)).payment_status, 'Paid');
  const paid = await fetch(
    'http://127.0.0.1:' + server.address().port + '/api/sales?include_summary=true',
    {
      headers: { Authorization: 'Bearer ' + cashier, 'x-branch-id': String(branchId) },
    }
  );
  assert.deepEqual((await paid.json()).data.summary.currencies[0].payments, [
    { method: 'Bank transfer', amount: 19 },
  ]);
  assert.equal(await db.collection('transaction').countDocuments({ type: 'in' }), 2);
  assert.equal(await db.collection('sales').countDocuments(), 1);
  assert.equal(await db.collection('invoices').countDocuments(), 0);
});
