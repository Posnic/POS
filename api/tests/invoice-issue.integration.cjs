'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const BaseModel = require('../src/models/base.model');
const Repository = require('../src/repositories/invoice.repository');
const booking = require('../src/services/invoice-booking');
const mirror = require('../src/services/invoice-sync');

test('invoice booking excludes competing writers and recovers a committed sale', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  const db = client.db('invoice_issue');
  const invoices = db.collection('invoices');
  const sales = db.collection('sales');
  t.mock.method(BaseModel, 'getDb', async () => db);
  t.mock.method(BaseModel.prototype, 'initializeDB', async () => db);
  t.mock.method(BaseModel.prototype, 'getCollection', async name => db.collection(name));
  const engine = require('../src/services/sale.service');
  t.mock.method(engine, 'enrichSaleContext', async ctx => ctx);
  const repo = new Repository();
  const branch_id = new ObjectId();
  const license = new ObjectId();
  const ctx = { branchId: branch_id, licenseId: license, userId: new ObjectId() };
  const customer_id = new ObjectId();
  await db.collection('customers').insertOne({ _id: customer_id, branch_id, license, name: 'Bakery' });
  const items = [{ item_id: new ObjectId(), item_name: 'Tea', qty: 1, unit_price: 25 }];
  async function draft() {
    const result = await invoices.insertOne({
      branch_id, license, status: 'draft', customer_id, items, total: 25, subtotal: 25,
      updated_date: new Date(), invoice_id: 'INV-' + await invoices.countDocuments(),
    });
    return result.insertedId;
  }
  const issue = id => booking.issueInvoice(String(id), ctx);
  const first = await draft();
  let calls = 0;
  let atInsert;
  let reject = false;
  // Use the real invoice repository and mirror. Substitute only the till's
  // sale engine so the second writer can run at a deterministic point.
  t.mock.method(engine, 'processSale', async (payload, id, process, scope, options) => {
    calls++;
    if (reject) return { status: false, message: 'Out of stock' };
    if (atInsert) {
      const run = atInsert;
      atInsert = null;
      await run();
    }
    const sale = {
      _id: options?.invoiceInsert?.() || new ObjectId(),
      branch_id, license, source_invoice_id: new ObjectId(payload.source_invoice_id),
      sales_id: 'S-' + calls, sales_total: 25, payment_status: 'Unpaid',
    };
    await sales.insertOne(sale);
    return { status: true, data: { _id: sale._id, sale_number: sale.sales_id } };
  });
  const sync = mirror.syncSale;
  t.mock.method(mirror, 'syncSale', async () => ({ synced: false }), { times: 1 });
  assert.equal((await issue(first)).data.mirrored, false);
  assert.equal((await issue(first)).status, true);
  assert.equal(await sales.countDocuments(), 1, 'retry after missing mirror must not rebook');
  assert.equal((await invoices.findOne({ _id: first })).status, 'unpaid');

  const second = await draft();
  atInsert = async () => {
    assert.equal((await issue(second)).status, false);
    assert.equal((await repo.deleteInvoice(second, ctx)).status, false);
    assert.equal((await repo.transition(second, 'cancel', {}, ctx)).status, false);
    assert.equal((await repo.upsertInvoice({ items }, second, ctx)).status, false);
  };
  assert.equal((await issue(second)).status, true);
  assert.equal(await sales.countDocuments({ source_invoice_id: second }), 1);
  assert.equal(calls, 2);
  const third = await draft();
  reject = true;
  assert.equal((await issue(third)).status, false);
  reject = false;
  assert.equal((await issue(third)).status, true);
  const fourth = await draft();
  const prior = await sales.insertOne({ branch_id, license, sales_id: 'OLD',
    source_invoice_id: fourth, sales_total: 25, payment_status: 'Unpaid' });
  assert.equal((await issue(fourth)).data.sale_id, String(prior.insertedId));
  assert.equal(await sales.countDocuments({ source_invoice_id: fourth }), 1);
  assert.equal((await sync(prior.insertedId)).synced, true);

  const fifth = await draft();
  const before = calls;
  const checkOnly = await booking.issueInvoice(String(fifth), { ...ctx, checkIssueOnly: true });
  assert.equal(checkOnly.status, false);
  assert.equal((await invoices.findOne({ _id: fifth })).issue_pending, undefined);
  const stale = await booking.issueInvoice(String(fifth), { ...ctx, reviewedAt: new Date(1).toISOString() });
  assert.equal(stale.status, false);
  assert.equal(calls, before);
  const pendingId = new ObjectId();
  await invoices.updateOne({ _id: fifth }, { $set: { issue_pending: pendingId } });
  await sales.insertOne({ source_invoice_id: fifth, branch_id: new ObjectId(), license, _id: pendingId });
  assert.equal((await issue(fifth)).status, false);
  assert.equal(calls, before);
  assert.equal(String((await invoices.findOne({ _id: fifth })).issue_pending), String(pendingId));

  const conflict = await draft();
  await sales.insertMany(['A', 'B'].map(sales_id => ({
    license, branch_id, sales_id, source_invoice_id: conflict, payment_status: 'Unpaid',
  })));
  assert.equal((await issue(conflict)).status, false);
  assert.equal(calls, before);
  const scoped = await draft();
  const customers = db.collection('customers');
  const elsewhere = new ObjectId();
  for (const changes of [{ license: new ObjectId() }, { branch_id: elsewhere }, { is_deleted: true }]) {
    await customers.updateOne({ _id: customer_id }, { $set: { license, branch_id, is_deleted: false, ...changes } });
    assert.equal((await issue(scoped)).status, false, 'require an active customer visible to this shop and branch');
    assert.equal((await invoices.findOne({ _id: scoped })).issue_pending, undefined);
    assert.equal(calls, before);
  }
  await customers.updateOne({ _id: customer_id }, { $set: {
    branch_id: elsewhere, branch_access: [{ branch_id }], is_deleted: false,
  } });
  assert.equal((await issue(scoped)).status, true, 'honor explicit branch access');
  const customerQueue = require('../src/services/credit.service');
  const unlock = await new customerQueue().beginCheckout(license, customer_id);
  let entered = false;
  const competing = new customerQueue().beginCheckout(license, customer_id).then(release => {
    entered = true;
    release();
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(entered, false);
  unlock();
  await competing;
  assert.equal(entered, true);
});
