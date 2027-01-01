'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { runWithTenant } = require('../src/db/tenant-context');

test('annual GST includes each line once, within the selected India days and branch', async () => {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  const original = process.env.MONGODB_URI;
  try {
    process.env.MONGODB_URI = server.getUri('annual_test');
    const receiving = require('../src/models/receiving.model');
    await client.connect();
    const db = client.db('annual_test');
    const branch = new ObjectId();
    const license = new ObjectId();
    const line = { total_amount: 118, tax: 18, igst_tax: 0, cgst_tax: 9, sgst_tax: 9 };
    const interstate = { ...line, igst_tax: 18, cgst_tax: 0, sgst_tax: 0 };
    const zero = { total_amount: 50, tax: 0, igst_tax: 0, cgst_tax: 0, sgst_tax: 0 };
    const row = { branch_id: branch, license, gst: 'enable', date: new Date('2026-06-10'),
      items: [line, line] };
    const sale = { ...row, customer_gst_type: 'consumer', items_subtotal: 200 };
    const purchase = { ...row, supplier_gst_type: 'regular', receiving_status: 'Received' };
    const last = new Date('2026-12-31T18:29:59.999Z');
    const next = new Date('2026-12-31T18:30:00Z');
    await db.collection('sales').insertMany([
      sale, sale, { ...sale, customer_gst_type: 'regular', items: [interstate, zero], items_subtotal: 150 },
      { ...sale, date: last, customer_gst_type: 'composite' },
      { ...sale, date: next }, { ...sale, branch_id: new ObjectId() },
      { ...sale, license: new ObjectId() }, { ...sale, payment_status: 'Cancelled' },
      { ...sale, del_status: 1 },
    ].map((record, i) => ({ ...record, sales_id: 'S' + i })));
    await db.collection('receivings').insertMany([
      purchase, { ...purchase, date: last, items: [interstate] },
      { ...purchase, supplier_gst_type: 'composite' },
      { ...purchase, date: next }, { ...purchase, del_status: true },
      { ...purchase, receiving_status: 'Ordered' }, { ...purchase, branch_id: new ObjectId() },
    ].map((record, i) => ({ ...record, receiving_id: 'P' + i })));
    const report = (branchId) => runWithTenant({ db, connection: db },
      () => receiving.gstNineReportPage({
        branch_id: branchId.toHexString(), license: license.toHexString(),
        starting_date: '01/1/2026', ending_date: '12/31/2026',
      }));
    const result = await report(branch);
    assert.equal(result.status, true, result.message);
    assert.deepEqual(result.data, {
      sub_amount: 400, igst: 0, cgst: 36, sgst: 36,
      sale_sub_amount: 300, sale_igst: 18, sale_cgst: 18, sale_sgst: 18,
      zero_sub_amount: 50, zero_igst: 0, zero_cgst: 0, zero_sgst: 0,
      purchase_igst: 18, purchase_cgst: 18, purchase_sgst: 18,
      purchase_subamount: 300, composite_subtotal: 200,
    });
    const empty = await report(new ObjectId());
    assert.equal(empty.status, true);
    assert.ok(Object.values(empty.data).every(value => value === 0));
  } finally {
    await require('../src/models/base.model').closeConnection();
    if (original === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = original;
    await client.close();
    await server.stop();
  }
});
