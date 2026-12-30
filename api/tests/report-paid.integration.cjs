'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');

test('sales report preserves branch-local time and configured date order', () => {
  let clock = 'enable';
  const PosnicPro = { local: { get: () => clock } };
  const source = path.resolve(
    __dirname,
    '../../frontend/static/script/js/modules/js/report_sales.js'
  );
  vm.runInNewContext(fs.readFileSync(source, 'utf8'), {
    PosnicPro,
    moment: require('moment-timezone'),
    document: {},
    $: () => ({ ready() {}, on() {} }),
  });
  const display = PosnicPro.salereport.displayDate;
  assert.equal(display('30/12/2026 17:11'), '30/12/2026 5:11 PM');
  assert.equal(display('03/08/2026 00:00'), '03/08/2026 12:00 AM');
  assert.equal(display('2026/12/30 12:00'), '2026/12/30 12:00 PM');
  clock = 'disable';
  assert.equal(display('12/30/2026 17:11'), '12/30/2026');
});

test('payment report counts only receipts with a partial collection', async () => {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  try {
    await client.connect();
    const db = client.db('report_payments');
    process.env.MONGODB_URI = server.getUri('report_payments');
    const BaseModel = require('../src/models/base.model');
    BaseModel.database = db;
    BaseModel.mongoClient = client;
    BaseModel._connectedUri = process.env.MONGODB_URI;
    const repo = require('../src/repositories/sale.repository');
    const branch = new ObjectId();
    const sale = {
      branch_id: branch,
      date: new Date('2026-12-30T13:11:00Z'),
      items_total: 4,
      payment_mode: 'Cash',
      partial_balance: 4,
      payment_pending: 0,
      payment_status: 'Paid',
    };
    const report = async () => {
      const result = await repo.getPaymentSaleTypeReport({
        branchid: [String(branch)],
        starting_date: '2026/12/30 12:00 AM',
        ending_date: '2026/12/30 11:59 PM',
      });
      assert.equal(result.status, true);
      return Object.fromEntries(result.data.payment.map((row) => [row.sales_payment_mode, row]));
    };
    await db.collection('sales').insertOne({ ...sale });
    const { Cash } = await report();
    assert.equal(Cash.sales_payment, 4);
    assert.equal(Cash.partial_amount, 0);
    assert.equal(Cash.outstanding_amount, 0);
    await db.collection('sales').insertMany([
      { ...sale, payment_status: 'Unpaid', payment_pending: 4 },
      { ...sale, multi_payment: { Cash: 2, Card: 2 } },
      {
        ...sale,
        payment_status: 'Partialy Paid',
        payment_pending: 2,
        partial_balance: 2,
        multi_payment: { Cash: 1, Card: 1 },
      },
      { ...sale, payment_status: null, payment_pending: 3, partial_balance: 1 },
      {
        ...sale,
        branch_id: new ObjectId(),
        payment_status: 'Partialy Paid',
        payment_pending: 1,
        partial_balance: 3,
      },
    ]);
    const totals = await report();
    assert.equal(totals.Cash.partial_amount, 2);
    assert.equal(totals.Card.partial_amount, 1);
    assert.equal(totals.Cash.outstanding_amount, 8);
  } finally {
    await client.close();
    await server.stop();
  }
});
