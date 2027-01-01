'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { readReceipt } = require('../src/services/extension-receipts');
let mongo, client, db;
before(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('extension_receipts');
});
after(async () => {
  await client?.close();
  await mongo?.stop();
});
async function fixture() {
  const scope = { license: new ObjectId(), branchId: new ObjectId() };
  const productId = String(new ObjectId()),
    stockOperationId = 'a'.repeat(64);
  const actor = { userId: String(new ObjectId()), permissions: ['read'] };
  const result = {
    kind: 'pending',
    reference: 'basket-1',
    stockOperationId,
    customer: 'Sample customer',
    createdAt: '2026-10-01T10:15:00Z',
    valueMinor: 150,
    lines: [{ productId, description: 'Candle', quantityMilli: 1500, priceMinor: 100 }],
  };
  const descriptor = {
    id: 'posnic.example',
    packageDigest: 'd'.repeat(64),
    initialState: {},
    readReceipt: async () => structuredClone(result),
  };
  await db.collection('extension_installations').insertOne({
    license: scope.license, branch_id: scope.branchId, extensionId: descriptor.id,
    packageDigest: descriptor.packageDigest, enabled: true,
  });
  await db
    .collection('branches')
    .insertOne({
      _id: scope.branchId,
      license: scope.license,
      branch_name: 'Sample Shop',
      currency: 'GBP',
      time_zone: 'Europe/London',
      branch_gstin_number: 'Sample VAT',
    });
  await db
    .collection('extension_stock_commands')
    .insertOne({
      _id: stockOperationId,
      license: scope.license,
      branch_id: scope.branchId,
      extensionId: descriptor.id,
      phase: 'committed',
      lines: [{ itemId: productId, quantityMilli: 2000 }],
    });
  return {
    scope,
    actor,
    descriptor,
    result,
    input: { db, scope, actor, descriptor, request: { adjustmentId: 'basket-1' } },
  };
}
test('pending receipt uses saved quantities and normal shop details without creating a sale', async () => {
  const f = await fixture();
  f.input.request.items_total = 99999;
  const printed = await readReceipt(f.input);
  assert.equal(printed.kind, 'pending');
  assert.equal(printed.document.branch_name, 'Sample Shop');
  assert.equal(printed.document.items_total, 1.5);
  assert.equal(printed.document.items[0].item_quantity, 1.5);
  assert.equal(printed.document.created_date, '01/10/2026, 11:15');
  assert.equal(printed.document.pending_goods_receipt, true);
  assert.equal(printed.document.sales_id, undefined);
  assert.equal(printed.document.payment_status, 'Pending');
  assert.equal(await db.collection('sales').countDocuments(), 0);
  await db
    .collection('extension_stock_commands')
    .updateOne(
      { _id: f.result.stockOperationId },
      { $set: { phase: 'cleared' }, $unset: { lines: '' } }
    );
  await assert.rejects(readReceipt(f.input), { code: 'extension_receipt_unavailable' });
  await db.collection('extension_stock_commands').deleteMany({});
});
test('receipt quantities, totals and cross-company references cannot bypass host facts', async () => {
  const f = await fixture();
  f.result.lines[0].quantityMilli = 3000;
  f.result.valueMinor = 300;
  await assert.rejects(readReceipt(f.input), { code: 'extension_receipt_quantity_unavailable' });
  f.result.lines[0].quantityMilli = 1000;
  f.result.valueMinor = 999;
  await assert.rejects(readReceipt(f.input), { code: 'extension_receipt_total_invalid' });
  await assert.rejects(
    readReceipt({ ...f.input, scope: { ...f.scope, license: new ObjectId() } }),
    { code: 'extension_receipt_unavailable' }
  );
  await db.collection('extension_stock_commands').deleteMany({});
});
test('paid receipt requires an existing paid core sale owned by this extension and shop', async () => {
  const f = await fixture();
  const saleId = new ObjectId();
  f.descriptor.readReceipt = async () => ({ kind: 'paid', saleId: String(saleId) });
  await assert.rejects(readReceipt(f.input), { code: 'extension_receipt_unavailable' });
  await db
    .collection('sales')
    .insertOne({
      _id: saleId,
      license: f.scope.license,
      branch_id: f.scope.branchId,
      extension_id: f.descriptor.id,
      payment_status: 'Paid',
    });
  assert.deepEqual(await readReceipt(f.input), { kind: 'paid', saleId: String(saleId) });
  await db.collection('extension_stock_commands').deleteMany({});
});


test('pending receipt rounds VAT at line quantity, retaining sub-penny unit precision', async () => {
 const f=await fixture();
 f.result.lines[0].quantityMilli=2000;
 f.result.lines[0].priceMinor=130;
 f.result.lines[0].priceSubminor=129600000;
 f.result.valueMinor=259;
 const printed=await readReceipt(f.input);
 assert.equal(printed.document.items_total,2.59);
 f.result.valueMinor=260;
 await assert.rejects(readReceipt(f.input),{code:'extension_receipt_total_invalid'});
 await db.collection('extension_stock_commands').deleteMany({});
});

test('a paid reference cannot outlive a namespace change during worker execution', async t => {
  const f = await fixture();
  t.after(() => db.collection('extension_stock_commands').deleteOne({ _id: f.result.stockOperationId }));
  const saleId = new ObjectId();
  await db.collection('sales').insertOne({
    _id: saleId, license: f.scope.license, branch_id: f.scope.branchId,
    extension_id: f.descriptor.id, payment_status: 'Paid',
  });
  f.descriptor.readReceipt = async () => {
    const key = require('node:crypto').createHash('sha256')
      .update([f.scope.license, f.scope.branchId, f.descriptor.id].join(':')).digest('hex');
    await db.collection('extension_namespaces').insertOne({
      _id: key, license: f.scope.license, branch_id: f.scope.branchId,
      extensionId: f.descriptor.id, revision: 1, data: {},
    });
    return { kind: 'paid', saleId: String(saleId) };
  };
  await assert.rejects(readReceipt(f.input), { code: 'extension_receipt_changed' });
});

for (const change of ['allocation', 'payment', 'provider', 'clear']) {
  test('pending receipt stops on a late change to ' + change, async t => {
    const f = await fixture();
    const movements = db.collection('extension_stock_commands');
    const payments = db.collection('extension_payments');
    const saleId = new ObjectId();
    const stockOperationId = f.result.stockOperationId;
    const filter = { _id: stockOperationId };
    const itemId = f.result.lines[0].productId;
    t.after(() => movements.deleteOne(filter));
    await movements.updateOne(filter, { $set: {
      allocationRevision: 1, remaining: { [itemId]: 500 },
      allocations: { [saleId]: { lines: [{ itemId, quantityMilli: 1500 }] } },
    } });
    await payments.insertOne({
      saleId, stockOperationId, license: f.scope.license, branch_id: f.scope.branchId,
      extensionId: f.descriptor.id, status: 'pending',
    });
    assert.equal((await readReceipt(f.input)).kind, 'pending');
    const branches = db.collection('branches');
    const original = branches.findOne.bind(branches);
    f.input.db = { collection: name => name !== 'branches' ? db.collection(name) : {
      async findOne(query) {
        if (change === 'allocation') await movements.updateOne(filter, {
          $inc: { allocationRevision: 1 }, $set: { remaining: { [itemId]: 0 } },
        });
        if (change === 'payment') await payments.updateOne({ saleId }, { $set: { status: 'submitting' } });
        if (change === 'provider') await payments.updateOne({ saleId }, { $set: { provider: { name: 'dojo' } } });
        if (change === 'clear') await movements.updateOne(filter, { $set: { phase: 'cleared' } });
        return original(query);
      },
    } };
    await assert.rejects(readReceipt(f.input), { code: 'extension_receipt_changed' });
  });
}

test('quarantine during receipt generation blocks disclosure without changing the sale', async t => {
  const f = await fixture();
  t.after(() => db.collection('extension_stock_commands').deleteOne({ _id: f.result.stockOperationId }));
  const sale = { _id: new ObjectId(), license: f.scope.license, branch_id: f.scope.branchId,
    extension_id: f.descriptor.id, payment_status: 'Paid' };
  await db.collection('sales').insertOne(sale);
  f.descriptor.readReceipt = async () => {
    await db.collection('extension_installations').updateOne(
      { license: f.scope.license, branch_id: f.scope.branchId, extensionId: f.descriptor.id },
      { $addToSet: { quarantinedDigests: f.descriptor.packageDigest } }
    );
    return { kind: 'paid', saleId: String(sale._id) };
  };
  await assert.rejects(readReceipt(f.input), { code: 'extension_version_quarantined' });
  assert.deepEqual(await db.collection('sales').findOne({ _id: sale._id }), sale);
});
