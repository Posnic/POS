'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { runWithTenant } = require('../src/db/tenant-context');

test('February includes both India calendar edges and excludes adjacent months', async () => {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  try {
    process.env.MONGODB_URI = server.getUri('month_test');
    const sales = require('../src/repositories/sale.repository');
    const receiving = require('../src/controllers/receivings.controller');
    await client.connect();
    const db = client.db('month_test');
    const branch = new ObjectId();
    const license = new ObjectId();
    const query = { starting_date: '02/1/2024', ending_date: '02/29/2024' };
    const scope = { branch_id: branch.toHexString(), license: license.toHexString() };
    await db.collection('branches').insertMany([
      { _id: branch, license, branch_gstin_number: ' QA-SELECTED ' },
      { _id: new ObjectId(), license, branch_gstin_number: 'OTHER' },
    ]);
    const times = [
      '2024-01-31T18:29:59.999Z', '2024-01-31T18:30:00.000Z',
      '2024-02-29T18:29:59.999Z', '2024-02-29T18:30:00.000Z',
    ];
    for (const [index, instant] of times.entries()) {
      const amount = 100 * (index + 1);
      const line = { total_amount: amount * 1.18, tax: amount * 0.18,
        cgst_tax: amount * 0.09, sgst_tax: amount * 0.09, igst_tax: 0 };
      const row = { date: new Date(instant), branch_id: branch, license, gst: 'enable', items: [line] };
      await db.collection('sales').insertOne({ ...row, sales_id: 'S' + index, items_subtotal: amount });
      await db.collection('receivings').insertOne({ ...row, receiving_id: 'P' + index,
        receiving_status: 'Received', supplier_gst_type: 'regular', supplier_state: 'Goa' });
    }
    await runWithTenant({ db, connection: db }, async () => {
      const response = await sales.gstThreeReportPage({ ...scope, ...query, branch_state: 'Goa' });
      assert.equal(response.status, true, response.message);
      const req = { session: { branch_id: scope.branch_id }, user: {
        role: 'manager', license: scope.license }, query };
      const res = { status(code) { this.code = code; return this; }, json(body) { return body; } };
      await receiving.gstTwoReportTable({ ...req, user: { role: 'cashier', access: { report: { read: false } } } }, res);
      assert.equal(res.code, 403);
      const purchases = await receiving.gstTwoReportTable(req, res);
      assert.equal(res.code, 200, purchases.message);
      assert.equal(purchases.data.branch_gstin_number, 'QA-SELECTED');
      const other = await receiving.gstTwoReportTable({
        ...req, user: { ...req.user, license: new ObjectId().toHexString() },
      }, res);
      assert.equal(other.data.branch_gstin_number, '');
      assert.deepEqual(other.data.sales_data, []);
      assert.deepEqual({
        sales: response.data.sub_amount,
        purchases: purchases.data.sales_data.map(row => row.item_receiving_id).sort(),
      }, { sales: 500, purchases: ['P1', 'P2'] });
    });
  } finally {
    await require('../src/models/base.model').closeConnection();
    delete process.env.MONGODB_URI;
    await client.close();
    await server.stop();
  }
});
