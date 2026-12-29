'use strict';
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const products = require('../src/services/mobile-products');
const mobile = require('../src/services/mobile-pos');
let server, client, db, req, license, branch, user;
before(async () => {
  server = await MongoMemoryServer.create();
  client = await MongoClient.connect(server.getUri());
  db = client.db('products');
});
after(async () => {
  await client?.close();
  await server?.stop();
});
beforeEach(async () => {
  await db.dropDatabase();
  license = new ObjectId();
  branch = new ObjectId();
  user = new ObjectId();
  await db
    .collection('branches')
    .insertOne({ _id: branch, license, module_mobile_pos_enable: true });
  req = {
    db,
    user: { _id: user, usertype: 'owner', username: 'Owner' },
    tenantContext: { licenseId: String(license), branchId: String(branch) },
    body: {
      id: 'product-test-00001',
      scope: {
        shopId: mobile.hash(String(license)).slice(0, 24),
        branchId: String(branch),
        staffId: String(user),
      },
      product: {
        name: 'Milk 1 L',
        barcode: '8900000000001',
        price: 6500,
        cost: 5000,
        mrp: 7000,
        opening: 12000,
        tracked: true,
        weighed: false,
        taxInclusive: true,
        available: true,
      },
    },
  };
});
test('product and opening stock are created once across concurrent retries; later sales are not overwritten', async () => {
  const [a, b] = await Promise.all([products.create(req), products.create(req)]);
  assert.equal(a.item.id, b.item.id);
  const where = { _id: new ObjectId(a.item.id) };
  assert.equal((await db.collection('items').findOne(where)).available_quantity, 12);
  await db.collection('items').updateOne(where, { $inc: { available_quantity: -2 } });
  await products.create(req);
  assert.equal((await db.collection('items').findOne(where)).available_quantity, 10);
  assert.equal(await db.collection('items').countDocuments(), 1);
  assert.equal(await db.collection('stocklogs').countDocuments(), 1);
  const log = await db.collection('stocklogs').findOne({});
  assert.equal(log.opening_balance, 0);
  assert.equal(log.closing_balance, 12);
  assert.equal(String(log.changed_by_userid), String(user));
});
test('interrupted creation recovers the opening audit without reapplying stock', async () => {
  await assert.rejects(
    products.create(req, {
      afterInsert: () => {
        throw Error('crash');
      },
    }),
    /crash/
  );
  assert.equal(await db.collection('stocklogs').countDocuments(), 0);
  await products.create(req);
  assert.equal(await db.collection('stocklogs').countDocuments(), 1);
  assert.equal((await db.collection('items').findOne({})).available_quantity, 12);
});
test('hidden and alternate barcode matches prevent accidental recreation', async () => {
  await db.collection('items').insertOne({
    _id: new ObjectId(),
    license,
    branch_id: branch,
    name: 'Hidden milk',
    available_for_sale: false,
    barcode_id: 'different',
    barcodes: ['8900000000001'],
  });
  await assert.rejects(products.create(req), { status: 409 });
  assert.equal(await db.collection('stocklogs').countDocuments(), 0);
});
test('changed replay, revoked permission and another branch are rejected', async () => {
  await products.create(req);
  req.body.product.opening = 20000;
  await assert.rejects(products.create(req), { status: 409 });
  req.body.product.opening = 12000;
  req.body.scope.branchId = String(new ObjectId());
  await assert.rejects(products.create(req), { status: 409 });
  req.user = { _id: user, usertype: 'employee', access: {} };
  await assert.rejects(products.create(req), { status: 403 });
});
test('explicit zero and fractional opening are supported; whole units reject fractions', async () => {
  req.body.product.opening = 0;
  await products.create(req);
  assert.equal((await db.collection('stocklogs').findOne({})).closing_balance, 0);
  req.body.id = 'product-test-00002';
  req.body.product.barcode = 'new';
  req.body.product.opening = 1250;
  await assert.rejects(products.create(req), { status: 400 });
  req.body.product.weighed = true;
  req.body.product.unit = 'kg';
  const result = await products.create(req);
  assert.equal(result.item.quantityScale, 1000);
  assert.equal(result.item.quantity, 1250);
});
test('category/supplier/tax choices are scoped; invalid references cannot create an item', async () => {
  const tax = new ObjectId();
  await db
    .collection('grouptax')
    .insertOne({ _id: tax, license, branch_id: branch, name: 'VAT 5%', rate: 5, tax_fields: [] });
  await db
    .collection('categories')
    .insertOne({ _id: new ObjectId(), license, branch_id: new ObjectId(), name: 'Other branch' });
  const options = await products.options(req);
  assert.equal(options.categories.length, 0);
  assert.equal(options.taxes[0].rate, 5);
  req.body.product.taxId = String(tax);
  const result = await products.create(req);
  assert.equal(result.item.taxBps, 500);
  req.body.id = 'product-test-00003';
  req.body.product.barcode = 'other';
  req.body.product.categoryId = String(new ObjectId());
  await assert.rejects(products.create(req), { status: 409 });
});
const receipt = require('../src/services/mobile-receipt-design');
test('product lookup includes hidden primary/alternate matches without requiring inventory mode', async () => {
  await db
    .collection('branches')
    .updateOne({ _id: branch }, { $set: { mobile_inventory_enabled: false } });
  await db.collection('items').insertMany([
    {
      _id: new ObjectId(),
      license,
      branch_id: branch,
      name: 'Hidden',
      barcode_id: 'other',
      barcodes: ['000123'],
      available_for_sale: false,
      selling_price: 12,
    },
    {
      _id: new ObjectId(),
      license,
      branch_id: branch,
      name: 'Available',
      barcode_id: '000123',
      selling_price: 15,
    },
    {
      _id: new ObjectId(),
      license,
      branch_id: new ObjectId(),
      name: 'Another branch',
      barcode_id: '000123',
    },
  ]);
  req.query = { barcode: '000123' };
  const result = await products.lookup(req);
  assert.equal(result.rows.length, 2);
  assert.equal(result.rows.filter((r) => !r.active).length, 1);
  assert.deepEqual(result.rows.map((r) => r.price).sort(), [1200, 1500]);
  req.user = { _id: user, usertype: 'employee', access: {} };
  await assert.rejects(products.lookup(req), { status: 403 });
});
test('receipt snapshot contains only printable branch data and reports unavailable assets', async () => {
  const contract = require('../src/helpers/receipt-design');
  const design = contract.normalize({
    version: 1,
    defaultFormat: '80',
    layouts: Object.fromEntries(
      Object.keys(contract.formats).map((k) => [
        k,
        {
          fontSize: 12,
          blocks: ['store', 'transaction', 'items', 'totals'].map((type) => ({
            id: type,
            type,
            enabled: true,
          })),
        },
      ])
    ),
  });
  const source = {
    receipt_designs: design,
    branch_name: 'Receipt shop',
    store_email: 'receipt@example.com',
    secret: 'must not leak',
  };
  const a = await receipt.profile(source);
  assert.equal(a.data.branch_name, 'Receipt shop');
  assert.equal(a.data.secret, undefined);
  assert.equal(a.assetsComplete, true);
  const b = await receipt.profile({ ...source, branch_name: 'Changed' });
  assert.notEqual(a.version, b.version);
  const missing = await receipt.profile({ ...source, logo: 'https://untrusted.example/logo.png' });
  assert.equal(missing.assetsComplete, false);
  assert.equal(missing.data.logo, undefined);
  assert.equal(await receipt.profile({ branch_name: 'Legacy' }), null);
  assert.equal(await receipt.profile({ receipt_designs: { broken: true } }), null);
});

const quick = require('../src/services/quick-stock');
test('Quick Stock gates, exact lookup, opening, retry, concurrent receipts, reduction and audit', async () => {
  await quick.lookup(req);
  for (const stock_management of [false, 'false']) {
    await db.collection('branches').updateOne({ _id: branch }, { $set: { stock_management } });
    await assert.rejects(quick.lookup(req), /Enable stock management/);
    await assert.rejects(quick.save(req), /Enable stock management/);
  }
  assert.equal(await db.collection('items').countDocuments(), 0);
  await db
    .collection('branches')
    .updateOne(
      { _id: branch },
      { $set: { stock_management: true, module_mobile_pos_enable: false } }
    );
  const lookup = (q) => quick.lookup({ ...req, query: { q } });
  assert.equal((await lookup('00001')).rows.length, 0);
  req.body.product.barcode = '00001';
  const made = await quick.save(req);
  const clerk = {
    ...req,
    user: { _id: user, usertype: 'staff', access: { item: { read: true, write: true } } },
    query: { q: '00001' },
  };
  const visible = await quick.lookup(clerk);
  assert.equal(visible.prices, false);
  assert.equal('cost' in visible.rows[0], false);
  await assert.rejects(
    quick.save({
      ...clerk,
      body: { scope: req.body.scope, mode: 'receive', selling: 5000, previous: 65 },
    }),
    /Manager/
  );
  await quick.save(req);
  assert.equal((await db.collection('stocklogs').findOne({})).process, 'Quick Stock opening');
  assert.equal((await lookup('00001')).rows[0].quantity, 12000);
  await db.collection('items').updateOne({}, { $set: { barcodes: ['00002'] } });
  assert.equal((await lookup('00002')).exact, true);
  const save = (id, fields = {}) =>
    quick.save({
      ...req,
      body: {
        id: 'quick-stock-' + id,
        scope: req.body.scope,
        itemId: made.item.id,
        mode: 'receive',
        reason: 'Receiving',
        quantity: 1000,
        ...fields,
      },
    });
  await assert.rejects(save('wrong', { scope: {} }), /changed/);
  await assert.rejects(save('zero', { quantity: 0 }), /Invalid/);
  await assert.rejects(save('fraction', { quantity: 1500 }), /whole/);
  await Promise.all([save('a'), save('a'), save('b')]);
  await save('a');
  assert.equal(
    (await save('c', { mode: 'loss', reason: 'Damaged', selling: 6900, previous: 65 })).state,
    'complete'
  );
  assert.equal((await save('d', { mode: 'loss', quantity: 99000 })).state, 'conflict');
  const row = await db.collection('items').findOne({});
  assert.equal(row.selling_price, 69);
  assert.equal(row.company_price, 50);
  const priceOnly = { priceOnly: true, quantity: 0, selling: 7300, previous: 69 };
  await save('price', priceOnly);
  await save('price', priceOnly);
  assert.equal(await db.collection('price_history').countDocuments(), 2);
  assert.equal((await db.collection('items').findOne({})).selling_price, 73);
  assert.equal((await db.collection('items').findOne({})).available_quantity, 13);
  await db
    .collection('items')
    .updateOne({}, { $set: { selling_price_hold_until: new Date(Date.now() + 60000) } });
  assert.equal((await save('hold', { previous: 73, selling: 7500 })).state, 'conflict');
  assert.equal(row.available_quantity, 13);
  assert.equal(await db.collection('stocklogs').countDocuments(), 4);
  await assert.rejects(quick.lookup({ ...req, user: { _id: user, usertype: 'staff' } }), /access/);
});

test('Quick Stock ignores a legacy opt-out, preserves branch scope and identifies ambiguous variants', async () => {
  const setting = require('../src/models/setting.model').moduleToggleMap().quick_stock_enable;
  assert.equal(setting, undefined);
  await db
    .collection('branches')
    .updateOne({}, { $set: { quick_stock_enable: false, currency_digits: 3 } });
  req.body.digits = 3;
  req.body.product.price = 12555;
  await quick.save(req);
  const row = await db.collection('items').findOne({});
  assert.equal(row.selling_price, 12.555);
  await db.collection('items').insertMany([
    { ...row, _id: new ObjectId(), variant_value: 'Blue' },
    { ...row, _id: new ObjectId(), branch_id: new ObjectId(), branch_access: [] },
  ]);
  const result = await quick.lookup({ ...req, query: { q: row.barcode_id } });
  assert.equal(result.rows.length, 2);
  assert.equal(result.digits, 3);
  await assert.rejects(
    quick.lookup({ ...req, query: { targetBranchId: String(new ObjectId()) } }),
    /current branch/
  );
  await db.collection('items').updateOne({ _id: row._id }, { $set: { track_serial: true } });
  await assert.rejects(
    quick.save({
      ...req,
      body: {
        scope: req.body.scope,
        mode: 'receive',
        id: 'tracking-test-1',
        itemId: String(row._id),
        quantity: 1000,
        reason: 'Receiving',
      },
    }),
    /tracked items/
  );
});

test('till product creation rechecks outlet, role, currency, tax, duplicate codes and opening history', async () => {
  const tax = { _id: new ObjectId(), name: 'VAT', branch_id: branch, license, rate: 5 };
  await db.collection('grouptax').insertOne(tax);
  await db.collection('branches').updateOne({ _id: branch }, { $set: {
    default_tax: tax._id, currencyCode: 'KWD', currencyDigits: 3, tax_type: 'exclusive',
  } });
  req.query = { fromSale: '1' };
  const info = await quick.lookup(req);
  assert.equal(info.currency, 'KWD');
  assert.equal(info.digits, 3);
  assert.equal(info.defaultTax, String(tax._id));
  assert.equal(info.taxInclusive, false);
  Object.assign(req.body, { fromSale: true, digits: 3, currency: 'KWD', taxRate: 5 });
  Object.assign(req.body.product, { taxId: String(tax._id), taxInclusive: false });
  const send = changes => quick.save({ ...req, body: { ...req.body, ...changes } });
  const previous = process.env.POSNIC_SYNC_PAIRED;
  try {
    process.env.POSNIC_SYNC_PAIRED = '1';
    await assert.rejects(quick.lookup(req), { status: 403 });
    await assert.rejects(send({}), { status: 403 });
  } finally {
    if (previous === undefined) delete process.env.POSNIC_SYNC_PAIRED;
    else process.env.POSNIC_SYNC_PAIRED = previous;
  }
  const cashier = { ...req, user: { _id: user, usertype: 'staff', access: { item: { read: true, write: true } } } };
  await assert.rejects(quick.lookup(cashier), { status: 403 });
  await assert.rejects(quick.save(cashier), { status: 403 });
  await assert.rejects(send({ currency: 'BHD' }), { status: 409 });
  await assert.rejects(send({ scope: { ...req.body.scope, branchId: String(new ObjectId()) } }), { status: 409 });
  await assert.rejects(send({ taxRate: 12 }), { status: 409 });
  assert.equal(await db.collection('items').countDocuments(), 0);
  const ids = await Promise.all([send({}), send({})]);
  assert.equal(ids[0].item.id, ids[1].item.id);
  await assert.rejects(send({ id: 'other-request-for-same-barcode' }), {
    status: 409, rejectedBarcodeRequest: 'other-request-for-same-barcode',
  });
  await assert.rejects(send({ product: { ...req.body.product, price: 7777 } }),
    e => e.status === 409 && !e.rejectedBarcodeRequest);
  const row = await db.collection('items').findOne();
  assert.equal(row.selling_price, 6.5);
  assert.equal(row.tax, 5);
  assert.equal(row.tax_type, 'exclusive');
  assert.equal(await db.collection('items').countDocuments(), 1);
  assert.equal(await db.collection('stocklogs').countDocuments(), 1);
});

test('checkout reference pages advance independently and stay in the authorized outlet', async () => {
  const scope = { license, branch_id: branch };
  const rows = Array.from({ length: 1002 }, (_, i) => ({ ...scope, name: 'Shelf ' + i }));
  await db.collection('categories').insertMany([...rows, { ...scope, name: 'Other', branch_id: new ObjectId() },
    { ...scope, name: 'Deleted', is_deleted: true }, { ...scope, name: 'Other license', license: new ObjectId() }]);
  await db.collection('grouptax').insertMany(rows.slice(0, 1001).map(row => ({ ...row, rate: 2 })));
  const page = async query => (await quick.lookup({ ...req, query: { fromSale: '1', ...query } })).options;
  const first = await page({});
  assert.equal(first.categories.length, 1000);
  assert.equal(first.taxes.length, 1000);
  assert.ok(first.truncated);
  const last = await page({ categoryAfter: first.categoryAfter, taxAfter: first.taxAfter });
  assert.deepEqual(last.categories.map(x => x.name), ['Shelf 1000', 'Shelf 1001']);
  assert.deepEqual(last.taxes.map(x => x.name), ['Shelf 1000']);
  assert.equal(last.truncated, false);
  assert.equal((await page({ categoryAfter: 'end', taxAfter: first.taxAfter })).categories.length, 0);
  await assert.rejects(page({ taxAfter: { $ne: null } }), { status: 400 });
  await assert.rejects(page({ categoryAfter: 'garbage' }), { status: 400 });
});
