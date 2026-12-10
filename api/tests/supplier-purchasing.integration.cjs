const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { DEFAULT_ROLES } = require('../src/constants/roles.constants');

test('separate staff order, receive two deliveries, match an invoice and settle it from two tills', async (t) => {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET = randomBytes(32).toString('hex');
  process.env.SESSION_SECRET = randomBytes(32).toString('hex');
  const mongo = await MongoMemoryServer.create();
  t.after(() => mongo.stop());
  process.env.MONGODB_URI = mongo.getUri('purchasing_test');
  await mongoose.connect(process.env.MONGODB_URI);
  t.after(() => mongoose.disconnect());
  const db = mongoose.connection.db;
  const BaseModel = require('../src/models/base.model');
  BaseModel.database = db;
  BaseModel.mongoClient = mongoose.connection.getClient();
  BaseModel._connectedUri = process.env.MONGODB_URI;
  const app = require('../app');
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const id = () => new mongoose.Types.ObjectId();
  const license = id(),
    branch = id(),
    item = id(),
    supplier = id();
  await db.collection('branches').insertOne({
    _id: branch,
    license,
    country: 'Kenya',
    currency_code: 'KES',
    branch_name: 'Shop',
  });
  await db.collection('items').insertOne({
    _id: item,
    license,
    branch_id: branch,
    name: 'Bolt',
    company_price: 100,
    track_inventory: true,
    available_quantity: 10,
  });
  async function login(role, username) {
    const preset = DEFAULT_ROLES.find((r) => r.key === role);
    const _id = id();
    await db.collection('users').insertOne({
      _id,
      license,
      username,
      email: username + '@example.test',
      usertype: 'staff',
      branch_access: [{ branch_id: branch }],
      access: { ...preset.access, pos: preset.pos },
    });
    return jwt.sign({ id: String(_id) }, process.env.JWT_SECRET, { expiresIn: '5m' });
  }
  const buyer = await login('purchasing_buyer', 'buyer'),
    receiver = await login('purchasing_receiver', 'receiver');
  const tillA = await login('accounts_payable', 'accounts-a'),
    tillB = await login('accounts_payable', 'accounts-b');
  async function call(token, route, body, expected = 200) {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, expected, JSON.stringify(result));
    return result.data;
  }
  const order = {
    supplier_name: 'Supplier',
    supplier_id: String(supplier),
    status: 'ordered',
    items: [{ item_id: String(item), item_name: 'Bolt', qty_ordered: 2, unit_cost: 100 }],
  };
  await call(receiver, 'purchaseOrders', order, 403);
  const po = await call(buyer, 'purchaseOrders', order);
  const route = 'purchaseOrders/' + po.id + '/bills';
  const delivery = {
    supplier_name: 'Supplier',
    supplier_id: String(supplier),
    source_po_id: po.id,
    status: 'Received',
    date: '2026-12-01',
    payment_mode: 'Cash',
    exclusive_tax: 'off',
    discount: '0',
    tax: '0',
    print: 'off',
    items: [
      {
        item_id: String(item),
        item_name: 'Bolt',
        purchase_unit_cost: 100,
        item_unit: 'ea',
        item_quantity: '1',
        item_tax: 0,
        total_amount: '100',
      },
    ],
  };
  await call(buyer, 'receivings', delivery, 403);
  await call(tillA, 'receivings', delivery, 403);
  for (const expected of ['partial', 'closed']) {
    await call(receiver, 'receivings', delivery);
    assert.equal((await call(buyer, 'purchaseOrders/' + po.id)).status, expected);
  }
  const receipts = (await call(tillA, route)).receipts;
  assert.equal(receipts.length, 2);
  assert.ok(receipts.every((receipt) => receipt.payment_mode === 'On account'));
  const attachment = {
    name: 'invoice.pdf',
    content: Buffer.from('%PDF-1.4\nfixture\n%%EOF').toString('base64'),
  };
  const invoice = {
    invoiceNumber: 'V-42',
    invoiceDate: '2026-12-01',
    dueDate: '2026-12-20',
    amount: 200,
    receiptIds: receipts.map((r) => r._id),
    attachment,
  };
  await call(receiver, route, invoice, 403);
  await call(tillA, route, { ...invoice, amount: 199 }, 400);
  await call(
    tillA,
    route,
    { ...invoice, attachment: { name: 'invoice.pdf', content: 'bm90IGEgcGRm' } },
    400
  );
  const orders = db.collection('purchase_orders');
  const orderFilter = { _id: new mongoose.Types.ObjectId(po.id) };
  await orders.updateOne(orderFilter, { $set: { 'items.0.unit_cost': 90 } });
  await call(tillA, route, invoice, 400);
  await orders.updateOne(orderFilter, { $set: { 'items.0.unit_cost': 100 } });
  const bill = await call(tillA, route, invoice);
  assert.equal(bill.attachment.content, undefined);
  const path = route + '/' + bill.id;
  assert.equal((await call(tillB, path + '/attachment')).content, attachment.content);
  await call(buyer, path + '/attachment', undefined, 403);
  await call(tillA, route, invoice, 409);
  const payment = {
    method: 'Bank transfer',
    source: 'Bank',
    date: '2026-12-02',
    reference: 'ref-1',
    amount: 120,
    requestId: 'payment-first-001',
  };
  await call(receiver, path + '/payments', payment, 403);
  await call(tillA, path + '/payments', payment);
  await call(tillA, path + '/payments', payment);
  assert.equal((await call(tillB, route)).supplierBalances[0].outstandingMinor, 8000);
  await call(
    tillB,
    path + '/payments',
    { ...payment, requestId: 'payment-other-002', amount: 20 },
    409
  );
  const last = { ...payment, amount: 80, reference: 'ref-2', requestId: 'payment-final-003' };
  await Promise.all([
    call(tillA, path + '/payments', last),
    call(
      tillB,
      path + '/payments',
      { ...last, amount: 90, reference: 'ref-3', requestId: 'payment-over-004' },
      409
    ),
  ]);
  const final = await call(tillB, route);
  assert.equal(final.supplierBalances[0].outstandingMinor, 0);
  assert.equal(final.bills[0].payments.length, 2);
  assert.equal(final.bills[0].status, 'Paid');
  assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity, 12);
  process.env.POSNIC_DESKTOP = '1';
  try {
    await call(tillB, path + '/payments', last, 409);
    await call(tillB, route, undefined, 409);
  } finally {
    delete process.env.POSNIC_DESKTOP;
  }
});
