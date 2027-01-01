'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { report } = require('../src/services/tax-reporting/report');
const { enqueue, status } = require('../src/services/tax-reporting/jobs');

test('local period, scope, cut-off, review identity and complete downloads', async () => {
  const server = await MongoMemoryServer.create();
  const client = new MongoClient(server.getUri());
  try {
    await client.connect();
    const db = client.db('synthetic_tax');
    const branchId = new ObjectId(),
      license = new ObjectId();
    const req = {
      db,
      user: { _id: new ObjectId() },
      tenantContext: { branchId, licenseId: license, validated: true },
      query: { from: '2026-02-01', through: '2026-02-28' },
    };
    const branch = {
      _id: branchId,
      license,
      time_zone: 'Asia/Kolkata',
      currency_value: [{ currency_text: 'INR' }],
      branch_gstin_number: 'test-registration',
    };
    await db.collection('branches').insertMany([branch, { ...branch, _id: new ObjectId() }]);
    const row = {
      branch_id: branchId,
      license,
      date: new Date('2026-01-31T18:30Z'),
      sale_process: 'Add',
      sales_total: 236,
      items: [1, 2].map(() => ({
        item_quantity: 1,
        total_amount: 118,
        tax_amount: 18,
        cgst_tax: 9,
        sgst_tax: 9,
      })),
    };
    await db
      .collection('sales')
      .insertMany([
        row,
        { ...row, branch_id: new ObjectId() },
        { ...row, license: new ObjectId() },
        { ...row, date: new Date('2026-02-28T18:30Z') },
      ]);
    const run = await report(req);
    assert.equal(run.observedTotals.sales.gross, '236');
    assert.equal(run.observedTotals.sales.tax, '36');
    assert.equal(run.totals.sales.tax, null);
    assert.equal(run.filingReady, false);
    assert.equal((await report(req)).fingerprint, run.fingerprint);
    const other = await db.collection('branches').findOne({ _id: { $ne: branchId } });
    const user = {
      _id: req.user._id,
      license,
      usertype: 'staff',
      branch_access: [{ branch_id: branchId }],
    };
    await db.collection('users').insertOne(user);
    const wide = { ...req, query: { ...req.query, outlets: 'registration' } };
    assert.deepEqual((await report(wide)).scope.branchIds, [String(branchId)]);
    await db
      .collection('users')
      .updateOne({ _id: user._id }, { $push: { branch_access: { branch_id: other._id } } });
    const both = await report(wide);
    assert.equal(both.scope.branchIds.length, 2);
    wide.body = { format: 'xlsx', fingerprint: both.fingerprint };
    const exportId = await enqueue(wide, both);
    await db
      .collection('users')
      .updateOne({ _id: user._id }, { $set: { branch_access: user.branch_access } });
    await assert.rejects(status({ ...req, query: { job: exportId.id } }), /Access changed/);
    for (const format of ['xlsx', 'pdf']) {
      req.body = { fingerprint: run.fingerprint, format };
      const { id } = await enqueue(req, run);
      assert.equal((await enqueue(req, run)).id, id);
      const query = { job: id };
      const poll = () => status({ ...req, query });
      await assert.rejects(status({ ...req, user: { _id: new ObjectId() }, query }), /unavailable/);
      await assert.rejects(
        status({
          ...req,
          tenantContext: { ...req.tenantContext, branchId: new ObjectId() },
          query,
        }),
        /Branch not found/
      );
      let job;
      for (let i = 0; i < 200; i++) {
        job = await poll();
        if (job.state !== 'preparing') break;
        await delay(50);
      }
      assert.equal(job.state, 'ready');
      const chunks = [];
      for (let part = 0; part < job.parts; part++)
        chunks.push(
          Buffer.from((await status({ ...req, query: { ...query, part } })).data, 'base64')
        );
      const data = Buffer.concat(chunks);
      assert.equal(data.length, job.bytes);
      assert.equal(createHash('sha256').update(data).digest('hex'), job.sha256);
      assert.equal(data.subarray(0, 2).toString(), format === 'xlsx' ? 'PK' : '%P');
    }
    await db.collection('sales').updateOne({ _id: row._id }, { $set: { sales_total: 300 } });
    await assert.rejects(enqueue(req, await report(req)), /Refresh/);
  } finally {
    await client.close();
    await server.stop();
  }
});
