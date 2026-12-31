'use strict';

// Only the synthetic register fixture starts this worker. No real shop connection.
const assert = require('node:assert/strict');
const { MongoClient, ObjectId } = require('mongodb');
const BaseModel = require('../../src/models/base.model');

async function run() {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const { uri, database, register_id, id, mode } = JSON.parse(raw);
  assert.match(uri, /^mongodb:\/\/127\.0\.0\.1:\d+\/(?:\?replicaSet=[\w-]+)?$/);
  assert.match(database, /^register_close_[a-f0-9]{24}$/);
  const client = await MongoClient.connect(uri);
  try {
    BaseModel.mongoClient = client;
    const db = (BaseModel.database = client.db(database));
    const controller = require('../../src/controllers/invoices.controller');
    const register = await db.collection('cashregister').findOne({ _id: new ObjectId(register_id) });
    const user = await db.collection('users').findOne({ _id: register.current_user_id });
    const req = {
      params: { id },
      user,
      headers: { 'x-device-id': 'counter-' + user.username },
      body: { register_id },
    };
    const res = {
      code: 200,
      status(code) { this.code = code; return this; },
      json(data) { this.result = data; },
    };
    if (mode === 'interrupt') {
      const drawer = require('../../src/services/invoice-register');
      const publish = drawer.publish;
      drawer.publish = async (...args) => {
        await publish(...args);
        // Exit only this disposable process, after the drawer acknowledged its write.
        process.exit(73);
      };
      Object.assign(req.body, {
        request_id: 'cold-restart-cash', payment_revision: 0, method: 'Cash', amount: 15,
      });
      await controller.payment(req, res);
      assert.fail('expected the drawer publication boundary');
    }
    const scope = { branchId: user.branch_id, licenseId: user.license, userId: user._id };
    const detail = await require('../../src/helpers/counter-quotes').read(
      { id, expectedBranch: String(user.branch_id), expectedUser: String(user._id) },
      { set() {}, json(value) { return value; }, sendStatus(code) { return code; } },
      scope, { write: true, buyers: true, zone: 'UTC', registerId: register_id,
        currencyCode: 'INR', digits: 2 }, true, true
    );
    assert.equal(detail.previewRevision, undefined);
    assert.equal(detail.collectible, undefined);
    if (mode === 'other') {
      assert.deepEqual(detail.check, { blocked: true });
      assert.ok(!JSON.stringify(detail).includes('cold-restart-cash'));
      return;
    }
    // No browser pointer or input amount. Recover the identity from the issuing register.
    assert.equal(detail.check.request_id, 'cold-restart-cash');
    req.body.request_id = detail.check.request_id;
    await controller.paymentStatus(req, res);
    assert.equal(res.code, 200);
    assert.equal(res.result.data.amount, 15);
  } finally {
    await client.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
