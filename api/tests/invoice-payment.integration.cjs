'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const BaseModel = require('../src/models/base.model');

test('one invoice receipt survives competing cashiers, dropped writes and response loss', async t => {
  const mongo = await MongoMemoryServer.create();
  const client = new MongoClient(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  const db = client.db('payments');
  const collections = Object.fromEntries(['invoices', 'sales', 'transaction', 'customers'].map(n => [n, db.collection(n)]));
  const { sales, transaction, customers } = collections;
  const docs = collections.invoices;
  const local = { collection: name => collections[name] || db.collection(name) };
  t.mock.method(BaseModel, 'getDb', async () => local);
  t.mock.method(BaseModel.prototype, 'initializeDB', async () => local);
  t.mock.method(BaseModel.prototype, 'getCollection', async name => local.collection(name));
  const invoices = require('../src/controllers/invoices.controller');
  const branch_id = new ObjectId();
  const license = new ObjectId();
  const user = { _id: new ObjectId(), branch_id, license, username: 'test', access: { sale: { write: true } } };
  async function setup() {
    const _id = new ObjectId(), sale_id = new ObjectId(), customer_id = new ObjectId();
    await customers.insertOne({ _id: customer_id, branch_id, license, balance: 0 });
    await sales.insertOne({
      _id: sale_id, customer_id, branch_id, license, source_invoice_id: _id, sales_total: 100,
      payment_status: 'Unpaid', partial_balance: 0, wallet_amount: 0, payment_pending: 100,
    });
    await docs.insertOne({
      _id, sale_id, branch_id, license, invoice_id: 'INV-42', status: 'unpaid', total: 100,
      balance: 100, paid_amount: 0, updated_date: new Date(),
    });
    const payment = { amount: 30, method: 'Cash', request_id: String(new ObjectId()), expectedBalance: 100 };
    const pay = (body = payment, actor = user) => invoices.payment({
      user: actor, params: { id: String(_id) }, body,
    }, { status() { return this; }, json(v) { return v; } });
    async function verify(amount = 30, count = 1) {
      const sale = await sales.findOne({ _id: sale_id });
      const invoice = await docs.findOne({ _id });
      const receipts = await transaction.find({ customer_id, type: 'in' }).toArray();
      const debts = await transaction.find({ customer_id, type: 'out' }).toArray();
      assert.equal(receipts.length, count, 'one incoming receipt per operation');
      assert.equal(debts.length, 1);
      assert.equal(receipts.reduce((n, r) => n + r.amount, 0), amount);
      assert.equal(debts[0].amount, amount);
      assert.equal(debts[0].pending, 100 - amount);
      assert.equal(sale.payment_pending, 100 - amount);
      assert.equal(sale.wallet_amount, amount);
      assert.equal(invoice.balance, 100 - amount);
      assert.equal(invoice.status, amount === 100 ? 'paid' : 'partial');
      assert.equal(invoice.payments.at(-1).balance_after, 100 - amount);
      assert.equal(invoice.payments.length, count);
      assert.equal(invoice.pending_receipt, undefined);
      assert.equal((await customers.findOne({ _id: customer_id })).balance, 0);
    }
    return { pay, payment, verify, _id, sale_id, customer_id };
  }
  const first = await setup();
  const check = { request_id: first.payment.request_id, checkOnly: true };
  assert.equal((await first.pay(check)).type, 'error');
  for (const permission of ['sale', 'sales']) {
    assert.equal((await first.pay(first.payment, {
      ...user, access: { [permission]: { write: false } },
    })).type, 'error');
  }
  await sales.updateOne({ _id: first.sale_id }, { $set: { branch_id: new ObjectId() } });
  assert.equal((await first.pay()).type, 'error');
  await sales.updateOne({ _id: first.sale_id }, { $set: { branch_id } });
  assert.equal((await docs.findOne({ _id: first._id })).pending_receipt, undefined);
  assert.equal(await transaction.countDocuments(), 0);
  assert.equal((await first.pay()).type, 'success');
  assert.equal((await first.pay()).type, 'success');
  await first.verify();
  assert.equal((await first.pay({ ...first.payment, amount: 5 })).type, 'error');
  assert.equal((await first.pay({ ...first.payment, request_id: String(new ObjectId()) })).type, 'error');
  assert.equal((await first.pay(first.payment, { ...user, branch_id: new ObjectId() })).type, 'error');
  await first.verify();
  const next = { ...first.payment, expectedBalance: 70, amount: 70, request_id: String(new ObjectId()) };
  assert.equal((await first.pay(next)).type, 'success');
  assert.equal((await first.pay(next)).type, 'success');
  await first.verify(100, 2);
  const race = await setup();
  const answers = await Promise.all([race.pay(), race.pay({ ...race.payment, request_id: String(new ObjectId()) })]);
  assert.equal(answers.filter(a => a.type === 'success').length, 1);
  await race.verify();
  for (const [collection, method, target, label] of [
    [docs, 'updateOne', 1, 'reservation'],
    [sales, 'updateOne', 1, 'sale'],
    [transaction, 'insertOne', 1, 'receipt'],
    [transaction, 'insertOne', 2, 'debit'],
    [transaction, 'updateOne', 1, 'debit total'],
    [customers, 'updateOne', 1, 'customer'],
    [docs, 'updateOne', 2, 'mirror'],
    [docs, 'updateOne', 3, 'final note'],
  ]) {
    const attempt = await setup();
    let writes = 0;
    const original = collection[method].bind(collection);
    const stub = t.mock.method(collection, method, async (...args) => {
      const result = await original(...args);
      if (++writes === target) throw new Error('simulated lost confirmation');
      return result;
    });
    await attempt.pay();
    stub.mock.restore();
    assert.ok(writes >= target, label);
    assert.equal((await attempt.pay({ request_id: String(new ObjectId()), checkOnly: true })).type, 'error');
    assert.equal((await attempt.pay({ ...attempt.payment, amount: 25 })).type, 'error');
    const resume = await attempt.pay({ request_id: attempt.payment.request_id, checkOnly: true });
    assert.equal(resume.type, 'success', label + ' ' + resume.message);
    await attempt.verify();
    t.diagnostic('Recovered after ' + label);
  }
});
