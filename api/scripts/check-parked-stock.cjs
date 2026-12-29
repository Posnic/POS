'use strict';
// Standalone only. A new loopback mongod with no inherited connection string.
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
async function main() {
  assert.ok(process.env.QA_MONGOD);
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  const server = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.QA_MONGOD },
    instance: { ip: '127.0.0.1' },
  });
  let client;
  try {
    process.env.MONGODB_URI = server.getUri('ParkTraining');
    assert.ok(process.env.MONGODB_URI.startsWith('mongodb://127.0.0.1:'));
    client = await MongoClient.connect(process.env.MONGODB_URI);
    const db = client.db(),
      id = () => new ObjectId(),
      branch_id = id(),
      license = id();
    const Base = require('../src/models/base.model');
    Base.database = db;
    Base._connectedUri = null;
    const run = require('../src/utils/request-context').runWithRequestContext;
    const sales = require('../src/repositories/sale.repository');
    const hold = require('../src/services/parked-stock');
    assert.equal(await Base.getDb(), db);
    const scope = { branch_id, license };
    const stock = db.collection('items'),
      bills = db.collection('sales');
    const itemId = id();
    await stock.insertOne({ _id: itemId, ...scope, track_inventory: true, available_quantity: 7 });
    const available = async () => (await stock.findOne({ _id: itemId })).available_quantity;
    const seed = async () => {
      const sale = {
        _id: id(),
        ...scope,
        parked_stock_local: true,
        sale_process: 'Hold',
        payment_status: 'Unpaid',
        items: [
          { item_id: itemId, item_quantity: 1, unit_conversion: { factor: 2 } },
          { item_id: itemId, item_quantity: 1 },
        ],
      };
      await hold.record(db, sale._id, scope, [{ itemId, quantity: 3 }]);
      await bills.insertOne(sale);
      return sale;
    };
    const cancel = (sale, outlet = branch_id, tenant = license) =>
      run({ currentBranch: outlet, license: tenant, loggedUser: id() }, () =>
        sales.deleteSales([sale._id])
      );
    const sale = await seed();
    await cancel(sale, id());
    await cancel(sale, branch_id, id());
    assert.equal(await available(), 7);
    assert.equal(await bills.countDocuments({ _id: sale._id }), 1);
    const results = await Promise.all([cancel(sale), cancel(sale)]);
    assert.ok(results.some((r) => r.status === true));
    assert.equal(await available(), 10);
    assert.equal(await bills.countDocuments({ _id: sale._id }), 0);
    console.log(
      'PASS other outlet and tenant denied, concurrent cancellation returned three units once'
    );
    const changed = await seed();
    await bills.updateOne({ _id: changed._id }, { $set: { 'items.0.item_quantity': 2 } });
    await assert.rejects(hold.claim(db, changed), { statusCode: 409 });
    await assert.rejects(hold.claim(db, await bills.findOne({ _id: changed._id })), {
      statusCode: 409,
    });
    const paid = await seed();
    await bills.updateOne(
      { _id: paid._id },
      { $set: { payment_status: 'Paid', sale_process: 'Add' } }
    );
    await assert.rejects(hold.claim(db, paid), { statusCode: 409 });
    const stale = await run({ currentBranch: branch_id, license, loggedUser: id() }, () =>
      sales.deleteSales([paid._id], { expectedHold: true })
    );
    assert.equal(stale.statusCode, 409);
    assert.equal(await bills.countDocuments({ _id: paid._id }), 1);
    const interrupted = await seed();
    await hold.claim(db, interrupted);
    const retried = await cancel(interrupted);
    assert.equal(retried.status, false);
    assert.equal(await available(), 10);
    assert.equal(await bills.countDocuments({ _id: interrupted._id }), 1);
    console.log(
      'PASS changed and paid cart not claimed, interrupted cancellation retained for review'
    );
  } finally {
    await client?.close();
    await server.stop();
  }
}
main().catch((e) => {
  console.error(
    e.name,
    e.message.slice(0, 100),
    e.stack.split('\n').find((l) => l.includes('check-parked-stock'))
  );
  process.exitCode = 1;
});
