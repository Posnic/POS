'use strict';
/* global document */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const output = process.env.MOBILE_TEST_OUTPUT || path.resolve(__dirname, '../../tmp');
const fs = require('node:fs');
const rateLimit = require('express-rate-limit');
const crypto = require('node:crypto');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = crypto.randomBytes(32).toString('hex');
process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
let mongo, db, server, base, mobile, BaseModel, req, user, branch, item, token, snapshot;
const device = { device_id: 'mobile-integration-test', device_model: 'Test phone' };
const sessionStores = new Set();
before(
  async () => {
    mongo = await MongoMemoryServer.create({
      binary: fs.existsSync(path.resolve(__dirname, '../../mongodb/bin/mongod.exe'))
        ? { systemBinary: path.resolve(__dirname, '../../mongodb/bin/mongod.exe') }
        : {},
      instance: { dbName: 'mobile_test' },
    });
    process.env.MONGODB_URI = mongo.getUri();
    await mongoose.connect(process.env.MONGODB_URI);
    db = mongoose.connection.db;
    mobile = require('../src/services/mobile-pos');
    BaseModel = require('../src/models/base.model');
    await BaseModel.getDb();
    const license = new ObjectId(),
      branchId = new ObjectId(),
      userId = new ObjectId();
    branch = {
      _id: branchId,
      license,
      branch_name: 'Mobile test shop',
      cash_register_enable: false,
      time_zone: 'Asia/Kolkata',
      country: 'India',
      sales_prefix: 'M',
      currency_value: [{ currency_text: 'INR' }],
      mobile_pos: {
        enabled: true,
        offlineHours: 24,
        quickSale: true,
        quickTaxBps: 0,
        quickTaxInclusive: true,
        upiAccounts: [
          { id: 'upi1', name: 'Shop bank', vpa: 'shop@bank', active: true, verification: 'manual' },
        ],
        defaultUpiAccountId: 'upi1',
      },
    };
    user = {
      _id: userId,
      license,
      username: 'mobile-test',
      email: 'mobile@example.test',
      activate: true,
      usertype: 'owner',
      access: { sales: { read: true, write: true }, pos: { refund: true } },
      password: await require('bcryptjs').hash('test-password', 4),
      branch_access: [{ branch_id: branchId, branch_name: branch.branch_name }],
    };
    item = {
      _id: new ObjectId(),
      license,
      branch_id: branchId,
      name: 'Tea',
      selling_price: 10,
      tax: 5,
      tax_type: 'exclusive',
      plu_code: '12',
      track_inventory: true,
      available_quantity: 100,
    };
    await db.collection('branches').insertOne(branch);
    await db.collection('users').insertOne(user);
    await db.collection('items').insertOne(item);
    req = {
      db,
      user,
      handsetDevice: device.device_id,
      tenantContext: { licenseId: license, branchId },
    };
    BaseModel.license = license;
    BaseModel.currentBranch = branchId;
    const express = require('express'),
      app = express();
    app.get('/api/uploads/mobile-test-image.png', (r, s) => {
      assert.equal(r.headers.authorization, undefined);
      s.type('png').send(
        Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
          'base64'
        )
      );
    });
    app.use(express.json());
    app.use((req, res, next) => {
      res.on('finish', () => {
        if (req.sessionStore) sessionStores.add(req.sessionStore);
      });
      next();
    });
    if (process.env.MOBILE_FULL_APP === '1') app.use('/api', require('../app'));
    app.use(require('cookie-parser')());
    app.use(require('../src/middleware/csrf').protect);
    app.use((r, s, n) => {
      r.db = db;
      n();
    });
    app.post('/api/users/kioskMobileLogin', rateLimit({ windowMs: 60000, limit: 30 }), (r, s) =>
      require('../src/controllers/users.controller').kioskMobileLogin(r, s)
    );
    app.use('/api/branch-payments', require('../src/routes/branch-payments.routes'));
    app.use('/api/mobile/v1', require('../src/routes/mobile-pos.routes'));
    app.get('/api/runtime-info', (r, s) =>
      s.json(require('../src/utils/runtime-info').buildRuntimeInfo())
    );
    if (process.env.MOBILE_PREVIEW_DIR) app.use(express.static(process.env.MOBILE_PREVIEW_DIR));
    for (const ext of ['html', 'js', 'css']) {
      app.get('/api/mobile-pos-setup' + (ext === 'html' ? '' : '.' + ext), (r, s) =>
        s.sendFile(path.resolve(__dirname, '../src/routes/mobile-pos-setup.' + ext))
      );
    }
    app.use((e, r, s, n) => {
      s.status(e.statusCode || 500).json({ error: e.message });
    });
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    base = 'http://127.0.0.1:' + server.address().port + '/api';
  },
  { timeout: 60000 }
);
after(async () => {
  if (server) await new Promise((r) => server.close(r));
  for (const store of sessionStores) {
    if (store._baseStore) await store._baseStore.close();
    for (const nested of store._perShop?.values() || []) await nested.close();
  }
  await mongoose.disconnect();
  if (BaseModel?.mongoClient) await BaseModel.mongoClient.close();
  if (mongo) await mongo.stop();
});

async function call(route, body, credential = token, method) {
  const response = await fetch(base + route, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: {
      'Content-Type': 'application/json',
      ...(credential ? { Authorization: 'Bearer ' + credential } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}
function sale(overrides = {}) {
  const id = crypto.randomUUID();
  return {
    id,
    shopId: snapshot.shop.id,
    branchId: String(branch._id),
    staffId: String(user._id),
    snapshotVersion: snapshot.shop.snapshotVersion,
    createdAt: new Date().toISOString(),
    currency: 'INR',
    receipt: 'M001',
    training: false,
    sync: 'pending',
    cart: {
      id: crypto.randomUUID(),
      lines: [
        {
          id: crypto.randomUUID(),
          itemId: String(item._id),
          name: 'Tea',
          quantity: 2,
          price: 1000,
          taxBps: 500,
          taxInclusive: false,
        },
      ],
    },
    total: 2100,
    tax: 100,
    payment: { method: 'cash', received: 2500, change: 400 },
    ...overrides,
  };
}
test('real password login registers phone and downloads live branch catalogue', async () => {
  const login = await call(
    '/users/kioskMobileLogin',
    { username: user.username, password: 'test-password', device },
    null
  );
  assert.equal(login.status, 200, JSON.stringify(login.data));
  token = login.data.token;
  const result = await call('/mobile/v1/bootstrap');
  assert.equal(result.status, 200, JSON.stringify(result.data));
  snapshot = result.data;
  assert.equal(snapshot.shop.permissions.quickStock, true);
  assert.equal(snapshot.items[0].code, '12');
  assert.equal(snapshot.items[0].price, 1000);
  assert.equal(snapshot.shop.capabilities.saleSync, true);
  assert.deepEqual(snapshot.shop.historyPolicy, { days: 90, maxReceipts: 10000 });
});

test('branch Quick sale defaults refresh offline grants without silently choosing cash', async () => {
  const filter={_id:branch._id};
  const branches=db.collection('branches');
  const initial=await mobile.bootstrap(req);
  assert.equal(initial.shop.quickDefaults.method,'cash');
  try {
    await branches.updateOne(filter,{$set:{quick_sale_name:'  Lunch  ',quick_sale_method:'Unavailable'}});
    const current=await mobile.bootstrap(req);
    assert.notEqual(current.shop.snapshotVersion,initial.shop.snapshotVersion);
    assert.deepEqual(current.shop.quickDefaults,{name:'Lunch',method:'review'});
  } finally {
    await branches.updateOne(filter,{$unset:{quick_sale_name:'',quick_sale_method:''}});
  }
});
test('receipt timezone changes issue a new grant and invalid branch settings stay optional', async () => {
  assert.equal(snapshot.shop.timeZone, 'Asia/Kolkata');
  const setZone = (time_zone) =>
    db.collection('branches').updateOne({ _id: branch._id }, { $set: { time_zone } });
  try {
    await setZone('America/New_York');
    const next = await mobile.bootstrap(req);
    assert.equal(next.shop.timeZone, 'America/New_York');
    assert.notEqual(next.shop.snapshotVersion, snapshot.shop.snapshotVersion);
    await setZone('Unknown/Zone');
    assert.equal((await mobile.bootstrap(req)).shop.timeZone, undefined);
  } finally {
    await setZone(branch.time_zone);
  }
});
test('legacy instant products are absent from both mobile catalogues even with branch_id', async () => {
  const row = {...item, _id:new ObjectId(), item_status:'instant', name:'Hidden tea'};
  const products = db.collection('items');
  const before = await mobile.bootstrap({...req,query:{catalogue:'paged'}});
  await products.insertOne(row);
  try {
    const paged = await mobile.bootstrap({...req,query:{catalogue:'paged'}});
    assert.equal(paged.catalogue.count,before.catalogue.count);
    assert.deepEqual(paged.catalogue.pages,before.catalogue.pages);
    const full = await mobile.bootstrap({...req,query:{}});
    assert.ok(!full.items.some(entry => entry.id === String(row._id)));
    assert.equal(mobile.mapItem(row).active,false);
  } finally {
    await products.deleteOne({_id:row._id});
  }
});

test('trusted local till proves its own branch without receiving a bearer on discovery', async () => {
  assert.equal(snapshot.shop.capabilities.tillProof, true);
  assert.equal((await call('/mobile/v1/till-trust', {}, null)).status, 401);
  assert.equal((await call('/mobile/v1/till-trust', { branchId: 'foreign' })).status, 403);
  const response = await call('/mobile/v1/till-trust', {});
  assert.equal(response.status, 200, JSON.stringify(response.data.error));
  const { handle, secret, shopId, branchId, staffId } = response.data;
  assert.equal(branchId, snapshot.shop.branchId);
  const nonce = crypto.randomBytes(32).toString('hex');
  const url = '/mobile/v1/till-proof?handle=' + handle + '&nonce=' + nonce;
  const proof = await call(url, undefined, null);
  const mac = (status) =>
    crypto
      .createHmac('sha256', Buffer.from(secret, 'hex'))
      .update(['posnic-till-v1', handle, nonce, shopId, branchId, staffId, status].join(':'))
      .digest('hex');
  assert.deepEqual(proof.data, { status: 'active', proof: mac('active') });
  assert.equal((await call(url.replace(nonce, 'bad'), undefined, null)).status, 400);
  await db
    .collection('handsets')
    .updateOne({ device_id: device.device_id }, { $set: { revoked: true } });
  try {
    assert.deepEqual((await call(url, undefined, null)).data, {
      status: 'denied',
      proof: mac('denied'),
    });
  } finally {
    await db
      .collection('handsets')
      .updateOne({ device_id: device.device_id }, { $set: { revoked: false } });
  }
  await db
    .collection('mobile_pair_codes')
    .updateOne({ _id: 'travel:' + handle }, { $set: { expires: new Date(0) } });
  assert.equal((await call(url, undefined, null)).status, 404);
});

test('mobile wording resolves the signed-in branch and refuses caller-selected tenants', async () => {
  const { WordingProfiles } = require('../src/services/wording-profiles');
  const service = new WordingProfiles(db.collection('settings'), branch.license);
  const state = await service.save(
    {
      name: 'Mobile shop wording',
      locale: 'en',
      overrides: { 'posnic.lang_product': 'Item' },
      expectedRevision: 0,
    },
    String(user._id)
  );
  await service.publish(
    {
      id: state.profiles[0].id,
      expectedRevision: 1,
      branches: [String(branch._id)],
    },
    String(user._id),
    [String(branch._id)]
  );
  const result = await call('/mobile/v1/wording?locale=en');
  assert.equal(result.status, 200);
  assert.equal(result.data.branchId, String(branch._id));
  assert.equal(result.data.staffId, String(user._id));
  assert.equal(result.data.values.lang_product, 'Item');
  assert.equal((await call('/mobile/v1/wording?locale=en&branchId=' + new ObjectId())).status, 400);
  assert.equal((await call('/mobile/v1/wording?locale=invalid')).status, 400);
  assert.equal((await call('/mobile/v1/wording?locale=en', undefined, 'invalid')).status, 401);
});

test('mobile retention settings are validated and delivered in authenticated bootstrap', async () => {
  const original = await call('/mobile/v1/settings');
  const settings = {
    offlineHours: original.data.offlineHours,
    quickSale: original.data.quickSale,
    quickTaxBps: original.data.quickTaxBps,
    quickTaxInclusive: original.data.quickTaxInclusive,
    tillId: original.data.tillId,
  };
  assert.equal(
    (await call('/mobile/v1/settings', { ...settings, historyDays: 0, historyMaxReceipts: 10000 }))
      .status,
    422
  );
  assert.equal(
    (await call('/mobile/v1/settings', { ...settings, historyDays: 30, historyMaxReceipts: 99 }))
      .status,
    422
  );
  assert.equal(
    (await call('/mobile/v1/settings', { ...settings, historyDays: 30, historyMaxReceipts: 5000 }))
      .status,
    200
  );
  const updated = await call('/mobile/v1/bootstrap');
  assert.deepEqual(updated.data.shop.historyPolicy, { days: 30, maxReceipts: 5000 });
  // Legacy clients omit the fields; saving their other settings must preserve policy.
  assert.equal((await call('/mobile/v1/settings', settings)).status, 200);
  assert.equal((await call('/mobile/v1/settings')).data.historyDays, 30);
  await call('/mobile/v1/settings', { ...settings, historyDays: 90, historyMaxReceipts: 10000 });
});
test('mobile photo reading has a separate opt-in and legacy settings preserve it', async () => {
  const options = await call('/mobile/v1/photo-orders/options');
  assert.equal(options.status, 200);
  assert.equal(options.data.enabled, false);
  const current = (await call('/mobile/v1/settings')).data;
  const settings = {
    offlineHours: current.offlineHours,
    quickSale: current.quickSale,
    quickTaxBps: current.quickTaxBps,
    quickTaxInclusive: current.quickTaxInclusive,
    tillId: current.tillId,
  };
  assert.equal((await call('/mobile/v1/settings', { ...settings, photoOrders: true })).status, 200);
  assert.equal((await call('/mobile/v1/photo-orders/options')).data.enabled, true);
  await call('/mobile/v1/settings', settings);
  assert.equal((await call('/mobile/v1/photo-orders/options')).data.enabled, true);
  await call('/mobile/v1/settings', { ...settings, photoOrders: false });
  const denied = await call('/mobile/v1/photo-orders/recognize', {
    id: crypto.randomUUID(),
    original: 'invalid',
  });
  assert.equal(denied.status, 403);
});
test('paid cash sale lands in normal desktop sales and concurrent retry deducts stock once', async () => {
  const s = sale();
  const body = { idempotencyKey: s.id, sale: s };
  const replies = await Promise.all([
    call('/mobile/v1/sales', body),
    call('/mobile/v1/sales', body),
  ]);
  for (const reply of replies) assert.equal(reply.status, 200, JSON.stringify(reply.data));
  assert.equal(replies[0].data.serverId, replies[1].data.serverId);
  const saved = await db
    .collection('sales')
    .findOne({ _id: new ObjectId(replies[0].data.serverId) });
  assert.equal(saved.sales_total, 21);
  assert.equal(saved.payment_status, 'Paid');
  const summary = await require('../src/services/sales-history-summary')(
    require('../src/models/sale.model'),
    { _id: saved._id }
  );
  assert.equal(summary.count, 1);
  assert.equal(summary.currencies[0].currencyCode, 'INR');
  assert.equal(summary.currencies[0].currencyDigits, 2);
  assert.deepEqual(summary.currencies[0].payments, [{ method: 'Cash', amount: 21 }]);
  assert.equal(saved.cash_received, 25);
  assert.equal(saved.change_due, 4);
  assert.equal(saved.items[0].item_name, 'Tea');
  assert.equal(saved.wording_snapshot.schemaVersion, 1);
  assert.equal(saved.wording_snapshot.branchId, String(branch._id));
  assert.equal(saved.wording_snapshot.locales.en.values.lang_item, 'Item');
  assert.equal((await db.collection('items').findOne({ _id: item._id })).available_quantity, 98);
  const changed = await call('/mobile/v1/sales', {
    idempotencyKey: s.id,
    sale: { ...s, total: 2200 },
  });
  assert.equal(changed.status, 409);
  const printed = await call('/mobile/v1/print-jobs', {
    id: 'receipt:' + s.id,
    saleId: s.id,
    document: 'receipt',
  });
  assert.equal(printed.status, 200, JSON.stringify(printed.data));
  const duplicate = await call('/mobile/v1/print-jobs', {
    id: 'receipt:' + s.id,
    saleId: s.id,
    document: 'receipt',
  });
  assert.equal(duplicate.data.id, printed.data.id);
  assert.equal(await db.collection('printjobs').countDocuments(), 1);
  assert.equal((await call('/mobile/v1/print-jobs/' + s.id)).data.state, 'queued');
  for (const status of ['printing', 'needs_attention', 'done', 'failed']) {
    await db
      .collection('printjobs')
      .updateOne({ _id: new ObjectId(printed.data.id) }, { $set: { status } });
    const observed = await call('/mobile/v1/print-jobs/' + s.id);
    assert.equal(observed.status, 200);
    assert.deepEqual(observed.data, { saleId: s.id, state: status });
  }
  assert.equal(await db.collection('printjobs').countDocuments(), 1);
});
test('server interruption after stock effects resumes without another sale or decrement', async () => {
  const s = sale();
  req.body = { idempotencyKey: s.id, sale: s };
  await assert.rejects(
    mobile.ingest(req, {
      afterEffects: async () => {
        throw Error('simulated process failure');
      },
    }),
    /simulated/
  );
  const retry = await mobile.ingest(req);
  assert.ok(retry.serverId);
  assert.equal((await db.collection('items').findOne({ _id: item._id })).available_quantity, 96);
  assert.equal(await db.collection('sales').countDocuments(), 2);
});
test('mobile UPI requires a current Indian INR account even with a saved catalogue', async () => {
  const branches = db.collection('branches');
  const original = await branches.findOne({ _id: branch._id });
  const account = snapshot.shop.upiAccounts[0];
  const before = await db.collection('mobile_sales').countDocuments();
  const method = {
    _id: new ObjectId(),
    branch_id: branch._id,
    license: branch.license,
    payment_field: 'Upi',
  };
  await db.collection('payment_method').insertOne(method);
  try {
    for (const change of [
      { country: 'Singapore' },
      { country: 'India', currency_value: [{ currency_text: 'USD' }] },
      { country: 'India', currency_value: [], currency_text: '' },
      { country: '', sortname: '' },
      { payment_settings: { upiAccounts: [{ ...account, active: false }] } },
    ]) {
      await branches.replaceOne({ _id: branch._id }, { ...original, ...change });
      const s = sale({ payment: { method: 'upi', status: 'staff-confirmed', account } });
      const reply = await call('/mobile/v1/sales', { idempotencyKey: s.id, sale: s });
      assert.equal(reply.status, 403, JSON.stringify(change));
      const view = await call('/mobile/v1/bootstrap');
      assert.equal(view.status, 200);
      assert.equal(view.data.shop.permissions.manualUpi, false);
      assert.deepEqual(view.data.shop.upiAccounts, []);
      assert.equal(view.data.shop.paymentMethods.includes('upi'), false);
      assert.ok(view.data.shop.paymentMethods.includes('cash'));
    }
    await branches.replaceOne(
      { _id: branch._id },
      {
        ...original,
        payment_settings: { upiAccounts: [{ ...account, vpa: 'other@bank' }] },
      }
    );
    const stale = sale({ payment: { method: 'upi', status: 'staff-confirmed', account } });
    assert.equal(
      (await call('/mobile/v1/sales', { idempotencyKey: stale.id, sale: stale })).status,
      403
    );
    assert.equal(await db.collection('mobile_sales').countDocuments(), before);
    assert.equal(snapshot.shop.countryCode, 'IN');
    assert.equal(snapshot.shop.permissions.manualUpi, true);
  } finally {
    await branches.replaceOne({ _id: branch._id }, original);
    await db.collection('payment_method').deleteOne({ _id: method._id });
  }
});
test('quick sale, customer and staff-confirmed UPI use configured branch account', async () => {
  const s = sale({
    cart: {
      id: crypto.randomUUID(),
      customer: { id: 'customer-1', name: 'Sample customer', phone: '9876543210' },
      lines: [
        {
          id: crypto.randomUUID(),
          name: 'Quick sale',
          price: 3500,
          quantity: 1,
          taxBps: 0,
          taxInclusive: true,
        },
      ],
    },
    total: 3500,
    tax: 0,
    payment: {
      method: 'upi',
      account: snapshot.shop.upiAccounts[0],
      status: 'staff-confirmed',
      reference: 'test',
    },
  });
  const r = await call('/mobile/v1/sales', { idempotencyKey: s.id, sale: s });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(await db.collection('customers').countDocuments(), 1);
  const saved = await db.collection('sales').findOne({ _id: new ObjectId(r.data.serverId) });
  assert.equal(saved.payment_mode, 'Upi');
  assert.equal(saved.sales_total, 35);
  const branches = db.collection('branches');
  await branches.updateOne({ _id: branch._id }, { $set: { time_zone: 'America/New_York' } });
  let byBill;
  try {
    byBill = await mobile.receipts({ ...req, query: { q: saved.sales_id.toLowerCase() } });
  } finally {
    await branches.updateOne({ _id: branch._id }, { $set: { time_zone: branch.time_zone } });
  }
  assert.equal(byBill.receipts.length, 1);
  assert.equal(byBill.receipts[0].timeZone, 'Asia/Kolkata');
  assert.equal(byBill.receipts[0].createdAt, s.createdAt);
  assert.equal(byBill.receipts[0].receipt, s.receipt);
  assert.equal(byBill.receipts[0].billNumber, saved.sales_id);
  assert.equal(byBill.receipts[0].lines[0].amount, 3500);
  assert.equal(byBill.receipts[0].received, undefined);
  assert.equal(byBill.receipts[0].reference, undefined);
  const other = {
    ...req,
    user: { ...req.user, _id: new ObjectId() },
    query: { q: saved.sales_id },
  };
  assert.equal((await mobile.receipts(other)).receipts.length, 0);
  // A completed sale is an acknowledgement, not a new UPI collection.
  const original = await db.collection('branches').findOne({ _id: branch._id });
  try {
    await db
      .collection('branches')
      .updateOne({ _id: branch._id }, { $set: { country: 'Singapore' } });
    const replay = await call('/mobile/v1/sales', { idempotencyKey: s.id, sale: s });
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.data, r.data);
  } finally {
    await db.collection('branches').replaceOne({ _id: branch._id }, original);
  }
});
test('tampered prices, expired grant, foreign branch and missing auth are refused', async () => {
  let s = sale();
  s.cart.lines[0].price = 1;
  assert.equal((await call('/mobile/v1/sales', { idempotencyKey: s.id, sale: s })).status, 409);
  s = sale({ branchId: String(new ObjectId()) });
  assert.equal((await call('/mobile/v1/sales', { idempotencyKey: s.id, sale: s })).status, 403);
  s = sale({ createdAt: new Date(Date.now() + 48 * 3600000).toISOString() });
  assert.equal((await call('/mobile/v1/sales', { idempotencyKey: s.id, sale: s })).status, 409);
  assert.equal((await call('/mobile/v1/bootstrap', undefined, null)).status, 401);
});
test('held prices remain valid after a catalogue refresh', async () => {
  const s = sale();
  s.cart.lines[0].snapshotVersion = snapshot.shop.snapshotVersion;
  await db.collection('items').updateOne({ _id: item._id }, { $set: { selling_price: 12 } });
  const refreshed = await call('/mobile/v1/bootstrap');
  assert.equal(refreshed.status, 200);
  s.snapshotVersion = refreshed.data.shop.snapshotVersion;
  const result = await call('/mobile/v1/sales', { idempotencyKey: s.id, sale: s });
  assert.equal(result.status, 200, JSON.stringify(result.data));
  const saved = await db.collection('sales').findOne({ _id: new ObjectId(result.data.serverId) });
  assert.equal(saved.sales_total, 21);
  assert.equal(await db.collection('stocklogs').countDocuments(), 3);
});
test('cashier permissions and device revocation are enforced by the server', async () => {
  const staff = {
    ...user,
    _id: new ObjectId(),
    username: 'cashier-test',
    email: 'cashier@example.test',
    usertype: 'custom',
    access: { sales: { read: true, write: true }, pos: { quick_sale: false } },
  };
  await db.collection('users').insertOne(staff);
  const login = await call(
    '/users/kioskMobileLogin',
    {
      username: staff.username,
      password: 'test-password',
      device: { device_id: 'cashier-phone-123' },
    },
    null
  );
  assert.equal(login.status, 200);
  const result = await call('/mobile/v1/bootstrap', undefined, login.data.token);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.shop.permissions.quickStock, false);
  assert.equal(result.data.shop.permissions.quickSale, false);
  assert.equal(result.data.shop.permissions.customerWrite, false);
  assert.equal(result.data.shop.permissions.receiptPrint, false);
  assert.equal(result.data.shop.permissions.voidLine, false);
  assert.equal(
    (
      await call(
        '/mobile/v1/print-jobs',
        {
          id: 'denied-print-test',
          document: 'test',
        },
        login.data.token
      )
    ).status,
    403
  );
  assert.equal(
    (await call('/mobile/v1/settings', { enabled: true }, login.data.token)).status,
    403
  );
  assert.equal(
    (await call('/mobile/v1/devices/revoke', { device: 'cashier-phone-123' })).status,
    200
  );
  assert.equal((await call('/mobile/v1/bootstrap', undefined, login.data.token)).status, 403);
});
test('cloud authorization is bound to the approved phone and proof and is consumed once', async () => {
  const code = 'AABB1122CCDD',
    verifier = 'v'.repeat(43);
  await db.collection('mobile_pair_codes').insertOne({
    _id: mobile.hash(code),
    userId: user._id,
    branchId: branch._id,
    license: branch.license,
    expires: new Date(Date.now() + 60000),
    deviceId: 'cloud-phone-123',
    codeChallenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
  });
  const payload = { code, codeVerifier: verifier, device: { device_id: 'cloud-phone-123' } };
  assert.equal(
    (await call('/mobile/v1/pair', { ...payload, codeVerifier: 'x'.repeat(43) }, null)).status,
    401
  );
  assert.equal((await call('/mobile/v1/pair', { ...payload, device }, null)).status, 401);
  const pair = await call('/mobile/v1/pair', payload, null);
  assert.equal(pair.status, 200, JSON.stringify(pair.data));
  assert.equal((await call('/mobile/v1/bootstrap', undefined, pair.data.token)).status, 200);
  assert.equal((await call('/mobile/v1/pair', payload, null)).status, 401);
});

test('pairing code is single use and branch switch disables new mobile activity', async () => {
  const code = await call('/mobile/v1/pair-codes', {});
  assert.equal(code.status, 200, JSON.stringify(code.data));
  const pair = await call(
    '/mobile/v1/pair',
    { code: code.data.code, device: { device_id: 'paired-phone-123' } },
    null
  );
  assert.equal(pair.status, 200, JSON.stringify(pair.data));
  assert.equal((await call('/mobile/v1/bootstrap', undefined, pair.data.token)).status, 200);
  assert.equal((await call('/mobile/v1/pair', { code: code.data.code, device }, null)).status, 401);
  const config = await call('/mobile/v1/settings');
  assert.equal(config.status, 200);
  const Setting = require('../src/models/setting.model');
  const model = new Setting();
  model.setContext({ branchId: branch._id, licenseId: branch.license, user });
  assert.equal(
    (await model.updateBranchModules(branch._id, { module_mobile_pos_enable: false })).status,
    true
  );
  assert.equal((await call('/mobile/v1/bootstrap')).status, 403);
});
test(
  'desktop setup works with the real login cookie and CSRF protection',
  { skip: !process.env.MOBILE_PLAYWRIGHT_PATH },
  async () => {
    const { chromium } = require(process.env.MOBILE_PLAYWRIGHT_PATH);
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 1050, height: 900 } });
      await context.addCookies([
        { name: 'jwt', value: token, url: base, httpOnly: true, sameSite: 'Lax' },
      ]);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(base + '/mobile-pos-setup');
      await page.locator('#settings').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#enabled').count(), 0);
      assert.match(await page.locator('#feature-status').innerText(), /off/);
      await db
        .collection('branches')
        .updateOne({ _id: branch._id }, { $set: { module_mobile_pos_enable: true } });
      await page.reload();
      await page.locator('#settings').waitFor({ state: 'visible' });
      await page.getByRole('button', { name: 'Save settings' }).click();
      await page.getByRole('status').filter({ hasText: 'Saved.' }).waitFor();
      await page.getByRole('button', { name: 'Generate pairing code' }).click();
      await page.waitForFunction(() => document.getElementById('code').textContent.length > 8);
      await page
        .getByRole('img', { name: 'Scan to authorize the selected staff account' })
        .waitFor();
      await page.screenshot({
        path: path.join(output, 'mobile-pos-desktop-setup.png'),
        fullPage: true,
      });
      await page.reload();
      await page.locator('#settings').waitFor({ state: 'visible' });
      assert.match(await page.locator('#feature-status').innerText(), /enabled/);
      await page.goto(base + '/mobile-pos-setup?view=payments');
      await page.locator('#settings').waitFor({ state: 'visible' });
      await page.locator('.name').first().fill('Shared branch bank');
      await page.getByRole('button', { name: 'Save settings' }).click();
      await page.getByRole('status').filter({ hasText: 'Saved.' }).waitFor();
      const payments = await call('/branch-payments');
      assert.equal(payments.data.upiAccounts[0].name, 'Shared branch bank');
      assert.equal(
        (await call('/mobile/v1/bootstrap')).data.shop.upiAccounts[0].name,
        'Shared branch bank'
      );
      await page.screenshot({
        path: path.join(output, 'branch-payments.png'),
        fullPage: true,
      });
      const branches = db.collection('branches');
      const identity = { _id: branch._id };
      const original = await branches.findOne(identity);
      try {
        for (const [country, code] of [
          ['India', 'USD'],
          ['Singapore', 'SGD'],
          ['France', 'EUR'],
          ['', 'INR'],
        ]) {
          await branches.updateOne(identity, {
            $set: { country, currency_value: [{ currency_text: code }], currency_text: '' },
            $unset: { country_id: '', sortname: '' },
          });
          await page.goto(base + '/mobile-pos-setup');
          await page.locator('#settings').waitFor({ state: 'visible' });
          assert.equal(await page.locator('[data-nav=branchpayments]').isVisible(), false);
          assert.doesNotMatch(await page.locator('body').innerText(), /\bUPI\b/i);
          await page.goto(base + '/mobile-pos-setup?view=payments');
          await page
            .getByText('Receiving accounts are unavailable for this branch.')
            .waitFor({ state: 'visible', timeout: 6000 });
          assert.equal(await page.locator('#add').isVisible(), false);
          assert.doesNotMatch(
            await page.locator('body').innerText(),
            /\bUPI\b|Shared branch bank/i
          );
          if (country === 'Singapore')
            await page.screenshot({
              path: path.join(output, 'singapore-payments.png'),
            });
        }
      } finally {
        await branches.replaceOne(identity, original);
      }
      await page.reload();
      await page.locator('#add').waitFor({ state: 'visible' });
      assert.equal((await call('/branch-payments')).data.upiAccounts[0].name, 'Shared branch bank');
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
    }
  }
);

test(
  'real mobile UI signs in, sells offline, then synchronizes to desktop sales',
  { skip: !process.env.MOBILE_PREVIEW_DIR || !process.env.MOBILE_PLAYWRIGHT_PATH },
  async () => {
    const { chromium, expect } = require(
      process.env.MOBILE_PLAYWRIGHT_PATH.replace(/playwright$/, '@playwright/test')
    );
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('requestfailed', (r) =>
        console.log('REQUEST FAILED', r.url(), r.failure()?.errorText)
      );
      page.on('response', async (r) => {
        if (r.url().includes('/api/'))
          console.log(
            'API RESPONSE',
            r.status(),
            r.url(),
            r.status() >= 400 ? await r.text().catch(() => '[navigation completed]') : ''
          );
      });
      // This test also runs alone, without the earlier catalogue price-change scenario.
      await db.collection('items').updateOne(
        { _id: item._id },
        {
          $set: { image: '/uploads/mobile-test-image.png', selling_price: 12 },
        }
      );
      await page.goto(base.replace(/\/api$/, '/'));
      await page
        .getByRole('button', { name: 'Connect a local or Community shop', exact: true })
        .click();
      await page.getByTestId('manual-server').click();
      await page.getByTestId('server-input').fill(base);
      await page.getByTestId('choose-server-next').click();
      await page.getByRole('textbox', { name: 'Username', exact: true }).fill(user.username);
      await page.getByRole('textbox', { name: 'Password', exact: true }).fill('test-password');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      const product = page.getByTestId('item-' + String(item._id));
      await expect(product).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'PIN', exact: true })).toHaveCount(0);
      await expect(product.locator('img')).toHaveAttribute('src', /^data:image\/png/);
      await page.getByTestId('item-' + String(item._id)).click();
      const before = await db.collection('sales').countDocuments();
      await page.getByTestId('view-cart').click();
      if (process.env.MOBILE_CUSTOMER_LOOKUP === '1') {
        await db.collection('customers').insertOne({
          name: 'Tea shopper',
          phone: '9345678999',
          license: branch.license,
          branch_id: branch._id,
        });
        await page.getByRole('button', { name: /Add customer/ }).click();
        await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Tea shopper');
        await page.getByRole('button', { name: /Search branch/ }).click();
        await expect(page.getByText('Tea shopper', { exact: true })).toBeVisible();
        await expect(page.getByText(/9345678999/)).toHaveCount(0);
        await page.getByText('Tea shopper', { exact: true }).click();
        await expect(page.getByRole('button', { name: 'Tea shopper', exact: true })).toBeVisible();
      }
      await context.setOffline(true);
      await page.getByTestId('take-payment').click();
      await page.getByRole('button', { name: /^Cash ·/ }).click();
      await page.getByTestId('cash-received').fill('20');
      await page.getByTestId('finish-cash').click();
      await expect(page.getByRole('heading', { name: 'Sale saved' })).toBeVisible();
      assert.equal(await db.collection('sales').countDocuments(), before);
      await context.setOffline(false);
      await expect
        .poll(async () => db.collection('sales').countDocuments(), { timeout: 45000 })
        .toBe(before + 1);
      const receiptNumber = await page.getByTestId('receipt-number').innerText();
      const cloudIntent = await db
        .collection('mobile_sales')
        .findOne({ 'sale.receipt': receiptNumber });
      const saved = await db.collection('sales').findOne({ _id: cloudIntent.serverId });
      assert.ok(saved);
      assert.equal(saved.sales_total, 12.6);
      assert.equal(saved.payment_mode, 'Cash');
      if (process.env.MOBILE_CUSTOMER_LOOKUP === '1')
        assert.equal(saved.customer_name, 'Tea shopper');
      await page.screenshot({
        path: path.join(output, 'mobile-pos-live-sale.png'),
      });
      // Auto-sync can read the proof as soon as delivery becomes available.
      // Listen before publishing it. A second sync skips acknowledged receipts.
      const receivedAt = new Date().toISOString();
      const delivery = page.waitForResponse(async (response) => {
        if (!response.url().endsWith('/mobile/v1/delivery-status') || !response.ok()) return false;
        const data = await response.json();
        return data.receipts?.some((r) => r.id === cloudIntent.sale.id);
      });
      await db.collection('mobile_cloud_receipts').insertOne({
        _id: 'mobile:' + cloudIntent._id,
        saleId: String(cloudIntent.serverId),
        branchId: String(branch._id),
        authority: 'test-gateway',
        receivedAt,
      });
      await db.collection('mobile_cloud_capabilities').insertOne({
        _id: 'delivery:' + String(branch.license),
        protocol: 1,
        authority: 'test-gateway',
      });
      await page.getByRole('button', { name: 'Connection & sync', exact: true }).click();
      await page.getByRole('button', { name: 'Sync now', exact: true }).click();
      const proof = await (await delivery).json();
      assert.equal(proof.branchId, String(branch._id));
      assert.deepEqual(proof.receipts, [
        { id: cloudIntent.sale.id, serverId: String(cloudIntent.serverId), receivedAt },
      ]);
      assert.equal(await db.collection('sales').countDocuments(), before + 1);
      await expect(page.getByText('Received in cloud', { exact: true })).toBeVisible();
      await page.screenshot({
        path: path.join(output, 'mobile-cloud-delivery.png'),
      });
      await page.getByRole('tab', { name: 'Receipts', exact: true }).click();
      await page.getByText('Find an older receipt', { exact: true }).click();
      await page.getByRole('textbox').fill(receiptNumber);
      await page.getByRole('button', { name: 'Find an older receipt', exact: true }).click();
      await page.getByRole('button', { name: receiptNumber, exact: true }).click();
      await expect(page.getByRole('heading', { name: receiptNumber, exact: true })).toBeVisible();
      if (process.env.MOBILE_EXCHANGE === '1') {
        await page.getByTestId('exchange-open').click({ timeout: 5000 });
        await page.getByTestId('return-qty-0').fill('1');
        await page.getByTestId('exchange-query').fill('Tea');
        await page.getByTestId('exchange-search').click();
        await page.getByTestId('exchange-add-' + String(item._id)).click({ timeout: 5000 });
        await page.getByTestId('return-reason').fill('Different size');
        const previewResponse = page.waitForResponse(
          (r) => r.url().endsWith('/mobile/v1/returns/preview'),
          { timeout: 15000 }
        );
        const started = Date.now();
        await page.getByTestId('return-preview').click();
        assert.equal((await previewResponse).status(), 200);
        process.stdout.write('Exchange review ms ' + (Date.now() - started) + '\n');
        await expect(page.getByText('Even exchange', { exact: true })).toBeVisible();
        await page.screenshot({ path: path.join(output, 'exchange-preview.png') });
        await page.getByTestId('return-confirm').click();
        await expect(page.getByText(/Exchange recorded/)).toBeVisible();
        await page.screenshot({ path: path.join(output, 'exchange-saved.png') });
      } else if (process.env.MOBILE_CASH_RETURNS === '1') {
        await page.getByTestId('return-open').click({ timeout: 5000 });
        await page.getByTestId('return-qty-0').fill('1');
        await page.getByTestId('return-reason').fill('Wrong size');
        await page.getByTestId('return-preview').click();
        await expect(page.getByTestId('return-confirm')).toContainText(
          saved.sales_total.toFixed(2)
        );
        await page.getByTestId('return-confirm').click();
        await expect(page.getByText(/Cash refund recorded/)).toBeVisible();
        await page.screenshot({
          path: path.join(output, 'mobile-return-saved.png'),
        });
      }
      if (process.env.MOBILE_EXCHANGE === '1' || process.env.MOBILE_CASH_RETURNS === '1') {
        const history = await require('../src/services/mobile-inventory').history({
          ...req,
          params: { id: String(item._id) },
          query: {},
        });
        const returns = history.rows.filter(
          (r) => r.reason === 'Return Sale' && r.note === saved.sales_id
        );
        assert.equal(returns.length, 1);
        const sale = history.rows.find((r) => r.reason === 'Add Sale' && r.note === saved.sales_id);
        assert.equal(sale.actor, req.user.name || req.user.username);
      }
      await page.screenshot({
        path: path.join(output, 'mobile-server-receipt.png'),
      });
      // Web preview intentionally never persists bearer/PIN secrets. Reload with
      // API/image access unavailable verifies the durable non-secret image cache.
      await page.route('**/api/**', (route) => route.abort());
      await page.reload();
      await expect(product.locator('img')).toHaveAttribute('src', /^data:image\/png/);
      assert.deepEqual(errors, []);
    } finally {
      await browser.close();
      await db.collection('mobile_cloud_receipts').deleteMany({});
      await db.collection('mobile_cloud_capabilities').deleteMany({});
    }
  }
);

test('branch payments migrate legacy data and mobile settings cannot overwrite features or payments', async () => {
  await db
    .collection('branches')
    .updateOne({ _id: branch._id }, { $set: { module_mobile_pos_enable: true } });
  const original = await call('/branch-payments');
  assert.equal(original.status, 200);
  assert.equal(
    (await call('/branch-payments', { ...original.data, defaultUpiAccountId: 'missing' })).status,
    422
  );
  const accounts = {
    upiAccounts: [{ id: 'shared', name: 'Branch bank', vpa: 'branch@bank' }],
    defaultUpiAccountId: 'shared',
  };
  assert.equal((await call('/branch-payments', accounts)).status, 200);
  const config = (await call('/mobile/v1/settings')).data;
  assert.equal(
    (
      await call('/mobile/v1/settings', {
        ...config,
        enabled: false,
        upiAccounts: [],
        defaultUpiAccountId: '',
      })
    ).status,
    200
  );
  const updated = await db.collection('branches').findOne({ _id: branch._id });
  assert.equal(updated.module_mobile_pos_enable, true);
  assert.equal(updated.mobile_pos.upiAccounts, undefined);
  assert.equal(updated.payment_settings.defaultUpiAccountId, 'shared');
  assert.equal((await call('/mobile/v1/bootstrap')).data.shop.defaultUpiAccountId, 'shared');
});

for (const useLocal of [false, true])
  test(
    'account-first mobile UI opens Sell without mandatory PIN ' +
      (useLocal ? 'with a nearby LAN till advertised' : 'with only the cloud shop'),
    { skip: !process.env.MOBILE_PREVIEW_DIR || !process.env.MOBILE_PLAYWRIGHT_PATH },
    async () => {
      const { chromium, expect } = require(
        process.env.MOBILE_PLAYWRIGHT_PATH.replace(/playwright$/, '@playwright/test')
      );
      const browser = await chromium.launch({ headless: true });
      try {
        const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
        let request, pairedAt;
        const code = useLocal ? '112233445566' : 'ABCDEF123456';
        const enrolmentId = crypto.randomUUID();
        await context.route('https://www.posnic.com/api/mobile/**', async (route) => {
          const path = new URL(route.request().url()).pathname;
          if (path.endsWith('/authorize'))
            return route.fulfill({ contentType: 'text/html', body: '<p>Approved test device</p>' });
          const body = route.request().postDataJSON();
          if (path.endsWith('/requests')) {
            request = body;
            return route.fulfill({
              json: {
                request: 'r'.repeat(43),
                expiresIn: 900,
                authorizationUrl:
                  'https://www.posnic.com/api/mobile/authorize?request=' + 'r'.repeat(43),
              },
            });
          }
          assert.equal(
            crypto.createHash('sha256').update(body.codeVerifier).digest('base64url'),
            request.codeChallenge
          );
          await db.collection('mobile_pair_codes').insertOne({
            _id: mobile.hash(code),
            enrolmentId,
            userId: user._id,
            branchId: branch._id,
            license: branch.license,
            expires: new Date(Date.now() + 60000),
            deviceId: request.deviceId,
            codeChallenge: request.codeChallenge,
          });
          return route.fulfill({
            json: {
              baseUrl: 'https://mobile-test.example/api',
              code,
              localServers: useLocal
                ? [
                    {
                      name: 'Nearby till',
                      addresses: ['http://192.168.50.4:42590/api'],
                      code,
                      enrolmentId,
                    },
                  ]
                : [],
            },
          });
        });
        await context.route(
          /^(https:\/\/mobile-test\.example|http:\/\/192\.168\.50\.4:42590)\/api\//,
          async (route) => {
            const r = route.request();
            if (r.url().endsWith('/pair')) pairedAt = new URL(r.url()).hostname;
            const response = await fetch(base + new URL(r.url()).pathname.replace(/^\/api/, ''), {
              method: r.method(),
              headers: {
                'content-type': 'application/json',
                ...(r.headers().authorization ? { authorization: r.headers().authorization } : {}),
              },
              body: r.postData() || undefined,
            });
            await route.fulfill({
              status: response.status,
              contentType: 'application/json',
              body: await response.text(),
            });
          }
        );
        const page = await context.newPage();
        await page.goto(base.replace(/\/api$/, '/'));
        await expect(page.getByTestId('server-input')).toHaveCount(0);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await expect(page.getByTestId('item-' + String(item._id))).toBeVisible({
          timeout: 15000,
        });
        await expect(page.getByRole('textbox', { name: 'PIN', exact: true })).toHaveCount(0);
        assert.equal(request.intent, 'login');
        // Cloud sign-in retains its approved internet authority; LAN is an explicit later switch.
        assert.equal(pairedAt, 'mobile-test.example');
      } finally {
        await browser.close();
      }
    }
  );

test(
  'Features API persists Mobile POS independently and branch read returns the saved switch',
  { skip: process.env.MOBILE_FULL_APP !== '1' },
  async () => {
    const result = await call(
      '/setting/updateCommonSettings',
      {
        module_mobile_pos_enable: 'false',
        module_captain_enable: 'true',
        sales_prefix: 'M',
        receiving_prefix: 'R',
      },
      token,
      'PUT'
    );
    assert.equal(result.status, 200, JSON.stringify(result.data));
    const read = await call('/branches/getOneStore?id=' + branch._id);
    assert.equal(read.status, 200, JSON.stringify(read.data));
    assert.equal(read.data.data.module_mobile_pos_enable, false);
    assert.equal(read.data.data.module_captain_enable, true);
    assert.equal((await call('/mobile/v1/bootstrap')).status, 403);
    const payments = await call('/branch-payments');
    assert.equal(payments.data.defaultUpiAccountId, 'shared');
    const enabled = await call(
      '/setting/updateCommonSettings',
      { modules_only: true, module_mobile_pos_enable: true },
      token,
      'PUT'
    );
    assert.equal(enabled.status, 200, JSON.stringify(enabled.data));
    assert.equal((await call('/mobile/v1/bootstrap')).status, 200);
  }
);

test('manager denials and current user overrides protect mobile bootstrap and ingestion', async () => {
  const restricted = {
    ...user,
    usertype: 'manager',
    access: {
      sales: { write: true },
      customer: { write: false },
      pos: { quick_sale: false, void_line: false, reprint_receipt: false },
    },
  };
  const staffReq = { ...req, user: restricted };
  const result = await mobile.bootstrap(staffReq);
  assert.equal(result.shop.permissions.quickSale, false);
  assert.equal(result.shop.permissions.customerWrite, false);
  assert.equal(result.shop.permissions.voidLine, false);
  assert.equal(result.shop.permissions.receiptPrint, false);
  // A previously issued owner snapshot must not bypass current user denials.
  const quick = sale();
  delete quick.cart.lines[0].itemId;
  const customers = sale();
  customers.cart.customer = { id: 'test-customer', name: 'Test', phone: '' };
  const count = await db.collection('mobile_sales').countDocuments();
  await assert.rejects(
    () => mobile.ingest({ ...staffReq, body: { idempotencyKey: quick.id, sale: quick } }),
    /Quick sales are not permitted/
  );
  await assert.rejects(
    () => mobile.ingest({ ...staffReq, body: { idempotencyKey: customers.id, sale: customers } }),
    /Customer creation is not permitted/
  );
  assert.equal(await db.collection('mobile_sales').countDocuments(), count);
  await assert.rejects(
    () =>
      mobile.bootstrap({
        ...staffReq,
        user: { ...restricted, access: { sales: { write: false } } },
      }),
    /cannot use Mobile POS/
  );
});

test('a shared device cannot print another staff member receipt', async () => {
  const saleId = crypto.randomUUID();
  await db.collection('mobile_sales').insertOne({
    _id: mobile.hash(
      [String(branch.license), String(branch._id), device.device_id, saleId].join(':')
    ),
    state: 'complete',
    userId: new ObjectId(),
    serverId: new ObjectId(),
  });
  const result = await call('/mobile/v1/print-jobs', {
    id: 'receipt:' + saleId,
    saleId,
    document: 'receipt',
  });
  assert.equal(result.status, 409);
  assert.equal((await call('/mobile/v1/print-jobs/' + saleId)).status, 404);
});

test('owner pairs the selected staff identity without transferring owner privileges', async () => {
  const cashier = {
    ...user,
    _id: new ObjectId(),
    usertype: 'custom',
    username: 'pilot-cashier',
    email: 'pilot@example.test',
    access: { sales: { write: true }, pos: { quick_sale: false, reprint_receipt: false } },
  };
  await db.collection('users').insertOne(cashier);
  const settings = await call('/mobile/v1/settings');
  assert.ok(settings.data.pairingStaff.some((s) => s.id === String(cashier._id)));
  const issued = await call('/mobile/v1/pair-codes', { staffId: String(cashier._id) });
  assert.equal(issued.status, 200, JSON.stringify(issued.data));
  assert.equal(issued.data.staffId, String(cashier._id));
  const paired = await call(
    '/mobile/v1/pair',
    { code: issued.data.code, device: { device_id: 'staff-pair-pilot' } },
    null
  );
  assert.equal(paired.status, 200);
  const bootstrap = await call('/mobile/v1/bootstrap', undefined, paired.data.token);
  assert.equal(bootstrap.data.shop.staffId, String(cashier._id));
  assert.equal(bootstrap.data.shop.permissions.quickSale, false);
  assert.equal(bootstrap.data.shop.permissions.receiptPrint, false);
  assert.equal(
    (await call('/mobile/v1/pair-codes', { staffId: String(user._id) }, paired.data.token)).status,
    403
  );
  const foreign = {
    ...cashier,
    _id: new ObjectId(),
    license: new ObjectId(),
    username: 'foreign-pilot',
    email: 'foreign-pilot@example.test',
  };
  await db.collection('users').insertOne(foreign);
  assert.equal((await call('/mobile/v1/pair-codes', { staffId: String(foreign._id) })).status, 403);
  await db.collection('users').updateOne({ _id: cashier._id }, { $set: { branch_access: [] } });
  assert.equal((await call('/mobile/v1/pair-codes', { staffId: String(cashier._id) })).status, 403);
});

test('older receipt search is literal, paginated and limited to the cashier and branch', async () => {
  const prefix = 'receipt-lookup-';
  const ids = [];
  for (let n = 0; n < 53; n++) {
    const key = mobile.hash(prefix + n);
    ids.push(key);
    await db.collection('mobile_sales').insertOne({
      _id: key,
      license: branch.license,
      branchId: branch._id,
      userId: user._id,
      state: 'complete',
      created: new Date(1700000000000 + n),
      sale: sale({ receipt: prefix + '[literal].' + n }),
      serverId: new ObjectId(),
    });
  }
  const foreign = mobile.hash(prefix + 'foreign');
  ids.push(foreign);
  await db.collection('mobile_sales').insertOne({
    _id: foreign,
    license: branch.license,
    branchId: branch._id,
    userId: new ObjectId(),
    state: 'complete',
    created: new Date(),
    sale: sale({ receipt: prefix + '[literal].secret' }),
    serverId: new ObjectId(),
  });
  try {
    const first = await mobile.receipts({ ...req, query: { q: prefix + '[literal].' } });
    assert.equal(first.receipts.length, 50);
    assert.equal(first.receipts[0].received, sale().payment.received);
    assert.equal(first.receipts[0].change, sale().payment.change);
    assert.equal(first.receipts[0].receipt, prefix + '[literal].52');
    assert.ok(first.next);
    const second = await mobile.receipts({
      ...req,
      query: { q: prefix + '[literal].', before: first.next },
    });
    assert.equal(second.receipts.length, 3);
    assert.equal(second.next, null);
    assert.equal(new Set([...first.receipts, ...second.receipts].map((r) => r.id)).size, 53);
    assert.ok(!first.receipts.some((r) => r.receipt.includes('secret')));
    const none = await mobile.receipts({ ...req, query: { q: prefix + '.*' } });
    assert.equal(none.receipts.length, 0);
    await assert.rejects(mobile.receipts({ ...req, query: { before: 'bad' } }), /Invalid receipt/);
    await assert.rejects(
      mobile.receipts({ ...req, handsetDevice: null, query: {} }),
      /Receipt access/
    );
    await assert.rejects(
      mobile.receipts({ ...req, user: { ...user, usertype: 'staff', access: {} }, query: {} }),
      /Receipt access/
    );
  } finally {
    await db.collection('mobile_sales').deleteMany({ _id: { $in: ids } });
  }
});

test('paged catalogue exceeds 10k items, remains immutable, and binds pages to the authorized device', async () => {
  const added = Array.from({ length: 10017 }, (_, n) => ({
    _id: new ObjectId(),
    license: branch.license,
    branch_id: branch._id,
    name: 'Paged item ' + n,
    selling_price: 10,
    tax: 0,
    activate: true,
  }));
  await db.collection('items').insertMany(added);
  try {
    const first = await mobile.bootstrap({ ...req, query: { catalogue: 'paged' } });
    assert.ok(first.catalogue.count > 10000);
    assert.equal(
      first.catalogue.pages.reduce((n, p) => n + p.count, 0),
      first.catalogue.count
    );
    const grant = await db.collection('mobile_grants').findOne({ _id: first.shop.snapshotVersion });
    assert.equal(grant.items, undefined);
    assert.ok(grant.pages.length > 39);
    const params = { version: first.shop.snapshotVersion, page: '0' };
    const page = await mobile.cataloguePage({ ...req, params });
    assert.ok(page.items.length <= 256);
    await assert.rejects(
      mobile.cataloguePage({ ...req, params, handsetDevice: 'other-device' }),
      /Refresh the catalogue/
    );
    const target = added[0];
    const originalPrice = (
      await require('../src/services/mobile-catalogue').hydrate(db, grant, [String(target._id)])
    ).items[0].price;
    await db.collection('items').updateOne({ _id: target._id }, { $set: { selling_price: 20 } });
    const unchanged = (
      await require('../src/services/mobile-catalogue').hydrate(db, grant, [String(target._id)])
    ).items[0].price;
    assert.equal(unchanged, originalPrice);
    const fresh = await mobile.bootstrap({ ...req, query: { catalogue: 'paged' } });
    assert.notEqual(fresh.shop.snapshotVersion, first.shop.snapshotVersion);
    assert.ok(
      fresh.catalogue.pages.filter((p, index) => p.id === first.catalogue.pages[index]?.id).length >
        38
    );
    const transaction = sale({
      snapshotVersion: first.shop.snapshotVersion,
      total: 1000,
      tax: 0,
      cart: {
        id: crypto.randomUUID(),
        lines: [
          {
            id: crypto.randomUUID(),
            itemId: String(target._id),
            name: target.name,
            quantity: 1,
            price: 1000,
            taxBps: 0,
            taxInclusive: false,
          },
        ],
      },
      payment: { method: 'cash', received: 1000, change: 0 },
    });
    const accepted = await mobile.ingest({
      ...req,
      body: { idempotencyKey: transaction.id, sale: transaction },
    });
    assert.equal(accepted.saleId, transaction.id);
    await db.collection('items').updateOne({ _id: target._id }, { $set: { is_deleted: true } });
    const deleted = await mobile.bootstrap({ ...req, query: { catalogue: 'paged' } });
    assert.equal(deleted.catalogue.count, first.catalogue.count - 1);
  } finally {
    await db.collection('items').deleteMany({ _id: { $in: added.map((row) => row._id) } });
  }
});

test('cloud delivery requires explicit matching evidence and stays scoped to its issuing device', async () => {
  const intent = await db
    .collection('mobile_sales')
    .findOne({ userId: user._id, branchId: branch._id, state: 'complete' });
  const paid = intent.sale;
  const ack = intent.ack;
  const query = { ...req, body: { ids: [paid.id] } };
  assert.equal((await mobile.deliveryStatus(query)).available, false);
  const cap = {
    _id: 'delivery:' + String(branch.license),
    protocol: 1,
    authority: 'verified-gateway',
  };
  const proof = {
    _id: 'mobile:' + intent._id,
    saleId: ack.serverId,
    branchId: String(branch._id),
    authority: cap.authority,
    receivedAt: new Date().toISOString(),
  };
  try {
    await db.collection('mobile_cloud_capabilities').insertOne(cap);
    assert.deepEqual((await mobile.deliveryStatus(query)).receipts, []);
    await db.collection('mobile_cloud_receipts').insertOne({ ...proof, branchId: 'other' });
    assert.deepEqual((await mobile.deliveryStatus(query)).receipts, []);
    await db
      .collection('mobile_cloud_receipts')
      .updateOne({ _id: proof._id }, { $set: { branchId: proof.branchId, saleId: 'wrong' } });
    assert.deepEqual((await mobile.deliveryStatus(query)).receipts, []);
    await db.collection('mobile_cloud_receipts').updateOne({ _id: proof._id }, { $set: proof });
    assert.deepEqual((await mobile.deliveryStatus(query)).receipts, [
      { id: paid.id, serverId: ack.serverId, receivedAt: proof.receivedAt },
    ]);
    assert.deepEqual(
      (await mobile.deliveryStatus({ ...query, handsetDevice: 'other-device' })).receipts,
      []
    );
    assert.deepEqual(
      (await mobile.deliveryStatus({ ...query, user: { ...user, _id: new ObjectId() } })).receipts,
      []
    );
    assert.equal((await mobile.bootstrap(req)).shop.capabilities.cloudDelivery, true);
  } finally {
    await db.collection('mobile_cloud_receipts').deleteOne({ _id: proof._id });
    await db.collection('mobile_cloud_capabilities').deleteOne({ _id: cap._id });
  }
});

test('weighed items opt in to fixed quantities and replay has one stock effect', async () => {
  assert.equal(mobile.mapItem({ ...item, open_price: true }).requiresConfiguration, true);
  const weighted = {
    ...item,
    _id: new ObjectId(),
    name: 'Weighed rice',
    selling_price: 12.35,
    tax: 5,
    tax_type: 'exclusive',
    item_weight_machine_based: true,
    unit: 'kg',
    available_quantity: 10,
  };
  await db.collection('items').insertOne(weighted);
  try {
    const legacy = await mobile.bootstrap(req);
    assert.equal(
      legacy.items.find((row) => row.id === String(weighted._id)).requiresConfiguration,
      true
    );
    const modern = await mobile.bootstrap({ ...req, query: { quantity: 'fixed3' } });
    const product = modern.items.find((row) => row.id === String(weighted._id));
    assert.equal(product.requiresConfiguration, false);
    assert.equal(product.quantityScale, 1000);
    const transaction = sale({
      snapshotVersion: modern.shop.snapshotVersion,
      total: 162,
      tax: 8,
      cart: {
        id: crypto.randomUUID(),
        lines: [
          {
            id: crypto.randomUUID(),
            itemId: product.id,
            name: product.name,
            price: 1235,
            taxBps: 500,
            taxInclusive: false,
            quantity: 0.125,
            quantityScale: 1000,
            unit: 'kg',
          },
        ],
      },
      payment: { method: 'cash', received: 200, change: 38 },
    });
    const send = (paid) => mobile.ingest({ ...req, body: { idempotencyKey: paid.id, sale: paid } });
    const wrong = {
      ...transaction,
      id: crypto.randomUUID(),
      snapshotVersion: legacy.shop.snapshotVersion,
    };
    await assert.rejects(send(wrong), /catalogue/);
    const precision = {
      ...transaction,
      id: crypto.randomUUID(),
      cart: { ...transaction.cart, lines: [{ ...transaction.cart.lines[0], quantity: 0.1251 }] },
    };
    await assert.rejects(send(precision), /Quantity/);
    const ordinary = modern.items.find((row) => row.id === String(item._id));
    const forged = {
      ...transaction,
      id: crypto.randomUUID(),
      cart: {
        ...transaction.cart,
        lines: [
          {
            ...transaction.cart.lines[0],
            itemId: ordinary.id,
            price: ordinary.price,
            name: ordinary.name,
            taxBps: ordinary.taxBps,
            taxInclusive: ordinary.taxInclusive,
          },
        ],
      },
    };
    await assert.rejects(send(forged), /Quantity/);
    const ack = await send(transaction);
    assert.deepEqual(await send(transaction), ack);
    assert.equal(
      (await db.collection('items').findOne({ _id: weighted._id })).available_quantity,
      9.875
    );
    const stored = await db.collection('sales').findOne({ _id: new ObjectId(ack.serverId) });
    const line = stored.items[0];
    assert.equal(line.item_quantity, 0.125);
    assert.equal(line.item_unit, 'kg');
    assert.equal(line.total_amount, 1.62);
  } finally {
    await db.collection('items').deleteOne({ _id: weighted._id });
  }
});

test('cloud pair uses the scoped shop database and cannot consume another shop code', async () => {
  const express = require('express');
  const { enableMultiTenant, runWithTenant } = require('../src/db/tenant-context');
  const connection = mongoose.connection.useDb('mobile_cloud_pair_test', { useCache: true });
  const shopDb = connection.db;
  const code = 'ABCD99887766',
    verifier = 'p'.repeat(43);
  await shopDb.collection('users').insertOne({ ...user, usertype: 'owner', activate: true });
  await shopDb.collection('branches').insertOne({ ...branch, module_mobile_pos_enable: true });
  await shopDb.collection('mobile_pair_codes').insertOne({
    _id: mobile.hash(code),
    userId: user._id,
    branchId: branch._id,
    license: branch.license,
    expires: new Date(Date.now() + 60000),
    deviceId: 'cloud-scoped-phone',
    codeChallenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
  });
  const app = express();
  app.use(express.json());
  app.use((r, s, next) => {
    const selected = r.headers['x-test-shop'] === 'correct' ? connection : mongoose.connection;
    runWithTenant(
      { db: selected.db, connection: selected, secrets: { JWT_SECRET: process.env.JWT_SECRET } },
      next
    );
  });
  app.use(require('../src/db/request-db').attachDb);
  app.use('/mobile/v1', require('../src/routes/mobile-pos.routes'));
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  enableMultiTenant();
  try {
    const send = (shop) =>
      fetch('http://127.0.0.1:' + srv.address().port + '/mobile/v1/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-test-shop': shop },
        body: JSON.stringify({
          code,
          codeVerifier: verifier,
          device: { device_id: 'cloud-scoped-phone' },
        }),
      });
    assert.equal((await send('wrong')).status, 401);
    assert.equal(
      (await shopDb.collection('mobile_pair_codes').findOne({ _id: mobile.hash(code) })).usedAt,
      undefined
    );
    const paired = await send('correct');
    assert.equal(paired.status, 200, await paired.text());
    assert.ok(
      (await shopDb.collection('mobile_pair_codes').findOne({ _id: mobile.hash(code) })).usedAt
    );
    assert.equal((await send('correct')).status, 401);
  } finally {
    enableMultiTenant(false);
    await new Promise((resolve) => srv.close(resolve));
    await shopDb.dropDatabase();
  }
});

test('mobile snapshot sync carries disabled methods and still accepts a previously collected offline card payment', async () => {
  const savedBranch = await db.collection('branches').findOne({ _id: branch._id });
  await db.collection('items').replaceOne({ _id: item._id }, item, { upsert: true });
  try {
    await db
      .collection('branches')
      .updateOne({ _id: branch._id }, { $set: { payment_methods_initialized: true } });
    await db.collection('payment_method').insertMany([
      { branch_id: branch._id, license: branch.license, payment_field: 'Cash', enabled: false },
      { branch_id: branch._id, license: branch.license, payment_field: 'Card', enabled: true },
      { branch_id: branch._id, license: branch.license, payment_field: 'Upi', enabled: false },
    ]);
    const first = await call('/mobile/v1/bootstrap');
    assert.equal(first.status, 200);
    assert.deepEqual(first.data.shop.paymentMethods, ['card']);
    assert.equal(first.data.shop.permissions.manualUpi, false);
    assert.equal(first.data.shop.currency, 'INR');
    const pending = sale({
      snapshotVersion: first.data.shop.snapshotVersion,
      payment: { method: 'card', status: 'staff-confirmed', reference: 'terminal-42' },
    });
    await db
      .collection('payment_method')
      .updateOne({ branch_id: branch._id, payment_field: 'Card' }, { $set: { enabled: false } });
    await db.collection('branches').updateOne(
      { _id: branch._id },
      { $set: { currency_value: [{ currency_text: 'GBP' }] } }
    );
    const next = await call('/mobile/v1/bootstrap');
    assert.equal(next.data.shop.currency, 'GBP');
    assert.deepEqual(next.data.shop.paymentMethods, []);
    assert.notEqual(next.data.shop.snapshotVersion, first.data.shop.snapshotVersion);
    const rejected = sale({
      snapshotVersion: next.data.shop.snapshotVersion,
      currency: 'GBP',
      payment: { method: 'card', status: 'staff-confirmed' },
    });
    const refused = await call('/mobile/v1/sales', { idempotencyKey: rejected.id, sale: rejected });
    assert.equal(refused.status, 403, JSON.stringify(refused.data));
    const result = await call('/mobile/v1/sales', { idempotencyKey: pending.id, sale: pending });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    const stored = await db
      .collection('sales')
      .findOne({ _id: new ObjectId(result.data.serverId) });
    assert.equal(stored.payment_mode, 'Card');
    assert.equal(stored.currencyCode, 'INR');
    assert.equal(stored.currencyDigits, 2);
    assert.equal(stored.cash_received, undefined);
    assert.equal(stored.change_due, undefined);
    assert.match(stored.payment_description, /terminal-42/);
  } finally {
    await db
      .collection('payment_method')
      .deleteMany({ branch_id: branch._id, license: branch.license });
    await db.collection('branches').replaceOne({ _id: branch._id }, savedBranch);
  }
});

test('public mobile discovery exposes a shop name without credentials or internal identifiers', async () => {
  const result = await call('/mobile/v1/discovery', undefined, null);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data, { shopName: branch.branch_name });
});

test('new mobile product gets a signed sale catalogue; opening stock and sale each apply once', async () => {
  const receiptContract = require('../src/helpers/receipt-design');
  const receiptDesign = receiptContract.normalize({
    version: 1,
    defaultFormat: '80',
    layouts: Object.fromEntries(
      Object.keys(receiptContract.formats).map((k) => [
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
  await db
    .collection('branches')
    .updateOne({ _id: branch._id }, { $set: { receipt_designs: receiptDesign } });

  const before = (await call('/mobile/v1/bootstrap')).data;
  const body = {
    id: crypto.randomUUID(),
    scope: { shopId: before.shop.id, branchId: String(branch._id), staffId: String(user._id) },
    product: {
      name: 'New supermarket milk',
      barcode: '890newproduct',
      price: 6500,
      cost: 5000,
      mrp: 7000,
      opening: 12000,
      tracked: true,
      weighed: false,
      taxInclusive: true,
      available: true,
    },
  };
  const created = await call('/mobile/v1/products', body);
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const after = (await call('/mobile/v1/bootstrap')).data;
  assert.notEqual(after.shop.snapshotVersion, before.shop.snapshotVersion);
  assert.ok(after.items.some((i) => i.id === created.data.item.id));
  const purchase = sale({
    snapshotVersion: after.shop.snapshotVersion,
    cart: {
      id: crypto.randomUUID(),
      lines: [
        {
          id: crypto.randomUUID(),
          itemId: created.data.item.id,
          name: body.product.name,
          quantity: 1,
          price: 6500,
          taxBps: 0,
          taxInclusive: true,
          snapshotVersion: after.shop.snapshotVersion,
        },
      ],
    },
    total: 6500,
    tax: 0,
    payment: { method: 'cash', received: 6500, change: 0 },
  });
  const accepted = await call('/mobile/v1/sales', { idempotencyKey: purchase.id, sale: purchase });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.equal((await call('/mobile/v1/products', body)).status, 200);
  assert.equal(
    (await db.collection('items').findOne({ _id: new ObjectId(created.data.item.id) }))
      .available_quantity,
    11
  );
  assert.equal(
    await db.collection('stocklogs').countDocuments({
      view_item_id: new ObjectId(created.data.item.id),
      process: 'Mobile opening stock',
    }),
    1
  );
  assert.deepEqual(after.shop.receiptProfile.data.receipt_designs, receiptDesign);
  const print = await call('/mobile/v1/print-jobs', {
    id: 'receipt:' + purchase.id,
    saleId: purchase.id,
    document: 'receipt',
  });
  assert.equal(print.status, 200, JSON.stringify(print.data));
  const job = await db.collection('printjobs').findOne({ _id: new ObjectId(print.data.id) });
  assert.equal(job.payload.receiptDocument.receipt_settled, true);
  assert.deepEqual(job.payload.receiptDocument.receipt_designs, receiptDesign);
  assert.equal(job.payload.receiptDocument.payment_mode, 'Cash');
});

test('mobile UPI excludes other acceptance markets, non-INR and stale grants', async () => {
  const branches = db.collection('branches');
  const scope = { _id: branch._id };
  const original = await branches.findOne(scope);
  try {
    await branches.updateOne(scope, { $set: { enable_multi_payment: true } });
    const good = (await mobile.bootstrap(req)).shop;
    assert.equal(good.countryCode, 'IN');
    assert.equal(good.permissions.splitUpi, true);
    const account = good.upiAccounts[0];
    assert.ok(account);
    for (const [country, code] of [
      ['Singapore', 'INR'],
      ['United Arab Emirates', 'INR'],
      ['France', 'EUR'],
      ['India', 'USD'],
      ['India', ''],
      ['', 'INR'],
    ]) {
      await branches.updateOne(scope, {
        $set: { country, currency_value: [{ currency_text: code }], currency_text: '' },
        $unset: { sortname: '', country_id: '' },
      });
      const current = (await mobile.bootstrap(req)).shop;
      const receiving = await call('/branch-payments');
      assert.equal(receiving.data.upiAvailable, false, country + code);
      assert.deepEqual(receiving.data.upiAccounts, []);
      assert.equal(
        (await call('/branch-payments', { upiAccounts: [], defaultUpiAccountId: '' })).status,
        422
      );
      assert.equal((await call('/mobile/v1/settings')).data.canConfigureUpi, false);
      assert.equal(current.paymentMethods.includes('upi'), false, country + code);
      assert.equal(current.permissions.manualUpi, false);
      assert.equal(current.permissions.splitUpi, false);
      assert.deepEqual(current.upiAccounts, []);
      assert.equal(current.defaultUpiAccountId, undefined);
      for (const method of ['upi', 'split']) {
        const paid = sale({
          snapshotVersion: good.snapshotVersion,
          payment: {
            method,
            status: 'staff-confirmed',
            account,
            reference: 'test-removed',
            ...(method === 'split' ? { cashAmount: 1000, upiAmount: 1100 } : {}),
          },
        });
        await assert.rejects(
          mobile.ingest({ ...req, body: { sale: paid, idempotencyKey: paid.id } }),
          /disabled/
        );
      }
    }
  } finally {
    await branches.replaceOne(scope, original);
  }
});

test('a foreign branch cannot expose or save Indian UPI accounts', async () => {
  const previous = await db.collection('branches').findOne({ _id: branch._id });
  try {
    await db
      .collection('branches')
      .updateOne({ _id: branch._id }, { $set: { country: 'Hong Kong', sortname: 'IN' } });
    const view = await call('/branch-payments');
    assert.equal(view.status, 200);
    assert.equal(view.data.upiAvailable, false);
    assert.deepEqual(view.data.upiAccounts, []);
    assert.equal(
      (await call('/branch-payments', { upiAccounts: [], defaultUpiAccountId: '' })).status,
      422
    );
    const current = await db.collection('branches').findOne({ _id: branch._id });
    assert.deepEqual(current.payment_settings, previous.payment_settings);
    const mobileView = (await call('/mobile/v1/bootstrap')).data;
    assert.deepEqual(mobileView.shop.upiAccounts, []);
    assert.equal(mobileView.shop.permissions.manualUpi, false);
  } finally {
    await db
      .collection('branches')
      .updateOne(
        { _id: branch._id },
        { $set: { country: previous.country }, $unset: { sortname: '' } }
      );
  }
});

test('mobile cable discount is charged once from its downloaded catalogue', async () => {
  const cable = {
    ...item,
    _id: new ObjectId(),
    name: 'Data Cable',
    selling_price: 199,
    mrp_price: 199,
    discount_amount: 99,
    tax: 0,
    available_quantity: 8,
  };
  await db.collection('items').insertOne(cable);
  try {
    const grant = await mobile.bootstrap(req);
    const product = grant.items.find((row) => row.id === String(cable._id));
    assert.equal(product.requiresConfiguration, false);
    assert.equal(product.price, 10000);
    const charger = mobile.mapItem({ ...cable, selling_price: 299, discount_amount: '' });
    assert.equal(charger.price, 29900);
    assert.equal(charger.requiresConfiguration, false);
    assert.equal(
      mobile.mapItem({ ...cable, modifier_group_ids: ['required'] }).requiresConfiguration,
      true
    );
    assert.equal(mobile.mapItem({ ...cable, discount_amount: 200 }).requiresConfiguration, true);
    const percent = mobile.mapItem({ ...cable, discount_amount: '', discount_percentage: 10 });
    assert.equal(percent.price, 17910);
    assert.equal(percent.requiresConfiguration, false);
    assert.equal(
      mobile.mapItem({
        ...cable,
        selling_price: 1.01,
        discount_amount: '',
        discount_percentage: 10,
      }).requiresConfiguration,
      true
    );
    assert.equal(mobile.mapItem({ ...cable, tax: 5, tax_type: 'inclusive' }).price, 9505);
    const paid = sale({
      snapshotVersion: grant.shop.snapshotVersion,
      tax: 0,
      total: 20000,
      payment: { method: 'cash', received: 20000, change: 0 },
      cart: {
        id: crypto.randomUUID(),
        lines: [
          {
            id: crypto.randomUUID(),
            itemId: product.id,
            name: product.name,
            quantity: 2,
            price: product.price,
            taxBps: 0,
            taxInclusive: false,
            catalogueDiscount: { amount: 500 },
          },
        ],
      },
    });
    await db.collection('items').updateOne({ _id: cable._id }, { $set: { discount_amount: 10 } });
    const send = (paid) => mobile.ingest({ ...req, body: { idempotencyKey: paid.id, sale: paid } });
    const ack = await send(paid);
    assert.equal((await send(paid)).serverId, ack.serverId);
    const saved = await db.collection('sales').findOne({ _id: new ObjectId(ack.serverId) });
    assert.equal(saved.sales_total, 200);
    assert.equal(saved.discount, 198);
    assert.equal(saved.sales_sub_total, 398);
    assert.equal(saved.items[0].item_price, 199);
    assert.equal(saved.items[0].item_discount, 99);
    assert.equal(saved.items[0].total_amount, 200);
    assert.equal((await db.collection('items').findOne({ _id: cable._id })).available_quantity, 6);
    await assert.rejects(
      send({
        ...paid,
        id: crypto.randomUUID(),
        cart: { ...paid.cart, lines: [{ ...paid.cart.lines[0], price: 19900 }] },
      }),
      /catalogue/
    );
  } finally {
    await db.collection('items').deleteOne({ _id: cable._id });
  }
});

test('branch customer search masks phones, requires access and reuses one record on replay', async () => {
  const customers = db.collection('customers');
  const person = {
    _id: new ObjectId(),
    branch_id: branch._id,
    license: branch.license,
    name: 'Find [me]',
    phone: '9000012345',
  };
  const other = { ...person, _id: new ObjectId(), branch_id: new ObjectId() };
  const deleted = { ...person, _id: new ObjectId(), is_deleted: true };
  const inactive = { ...person, _id: new ObjectId(), status: 'inactive' };
  const foreign = { ...person, _id: new ObjectId(), license: new ObjectId() };
  await customers.insertMany([person, other, deleted, inactive, foreign]);
  const body = { query: '[me]' };
  const result = await mobile.searchCustomers({ ...req, body });
  assert.deepEqual(result.customers, [
    { id: 'branch_' + person._id, name: person.name, phone: '2345' },
  ]);
  assert.equal(
    (await mobile.searchCustomers({ ...req, body: { query: '12345' } })).customers.length,
    1
  );
  await assert.rejects(
    mobile.searchCustomers({ ...req, body, user: { ...user, usertype: 'staff', access: {} } }),
    /not permitted/
  );
  await assert.rejects(mobile.searchCustomers({ ...req, body: { query: '12' } }), /3 to 80/);
  const grant = await mobile.bootstrap(req);
  assert.equal(grant.shop.permissions.customerLookup, true);
  const paid = sale({ snapshotVersion: grant.shop.snapshotVersion });
  const send = () => mobile.ingest({ ...req, body: { idempotencyKey: paid.id, sale: paid } });
  for (const invalid of [other, deleted, inactive, foreign]) {
    paid.cart.customer = { ...result.customers[0], id: 'branch_' + invalid._id };
    await assert.rejects(send(), /no longer available/);
  }
  paid.cart.customer = { ...result.customers[0], name: 'Stale' };
  const count = await customers.countDocuments();
  const ack = await send();
  assert.equal((await send()).serverId, ack.serverId);
  assert.equal(await customers.countDocuments(), count);
  const saved = await db.collection('sales').findOne({ _id: new ObjectId(ack.serverId) });
  assert.equal(String(saved.customer_id), String(person._id));
  assert.equal(saved.customer_name, person.name);
  assert.equal(saved.customer_phone, person.phone);
});

test('mobile Quick sale returns use the paid line without creating stock movements', async () => {
  const returns = require('../src/services/mobile-returns');
  const actor = { ...req, user: { ...req.user, access: { sales: { write: true, read: true } } } };
  const grant = await mobile.bootstrap(req);
  const paid = sale({ snapshotVersion: grant.shop.snapshotVersion, receipt: 'mixed-quick-return' });
  const quick = {
    id: crypto.randomUUID(),
    name: 'Quick sale',
    price: 500,
    quantity: 1,
    taxBps: 0,
    taxInclusive: true,
  };
  paid.cart.lines.push(quick, { ...quick, id: crypto.randomUUID(), price: 300 });
  paid.total += 800;
  paid.payment.received += 800;
  const ack = await mobile.ingest({ ...req, body: { idempotencyKey: paid.id, sale: paid } });
  const read = async () =>
    (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts[0];
  const receipt = await read();
  const [tea, first, second] = receipt.lines;
  assert.equal(first.quickSale, true);
  assert.ok(first.returnKey);
  assert.notEqual(first.returnKey, second.returnKey);
  const preview = (key, count, damaged = false) =>
    returns.preview({
      ...actor,
      body: {
        journal: receipt.returnJournal,
        count,
        reason: 'Correction',
        selection: [{ key, quantity: 1, damaged }],
      },
    });
  const confirm = (review) => returns.confirm({ ...actor, body: { review: review.review } });
  await confirm(await preview(tea.returnKey, 0));
  const stock = async () =>
    (await db.collection('items').findOne({ _id: item._id })).available_quantity;
  const before = await stock();
  const movements = await db.collection('stocklogs').countDocuments();
  await assert.rejects(preview(first.returnKey, 1, true));
  await assert.rejects(preview(new ObjectId().toString(), 1));
  const review = await preview(first.returnKey, 1);
  assert.equal(review.items[0].returnKey, first.returnKey);
  assert.equal(review.amount, 500);
  const refunded = await confirm(review);
  assert.equal(refunded.amount, 500);
  assert.deepEqual(await confirm(review), refunded);
  const updated = await read();
  assert.equal(updated.lines[0].returnableQuantity, 1);
  assert.equal(updated.lines[1].returnableQuantity, 0);
  assert.equal(updated.lines[2].returnableQuantity, 1);
  await assert.rejects(preview(first.returnKey, 2));
  const remaining = await preview(second.returnKey, 2);
  assert.equal(remaining.items[0].returnKey, second.returnKey);
  assert.equal((await confirm(remaining)).amount, 300);
  assert.equal(await stock(), before);
  assert.equal(await db.collection('stocklogs').countDocuments(), movements);
  const bill = await db.collection('sales').findOne({ _id: new ObjectId(ack.serverId) });
  assert.equal(bill.items_return.length, 3);
  assert.equal(bill.items.length, 1);
  assert.equal(bill.sales_total, 29);
  assert.equal(bill.items_total, 10.5);
  assert.equal(bill.items_return_total, 18.5);
});

test('legacy mobile Quick sale refunds match only unique paid lines and preserve the remaining quantity', async () => {
  const returns = require('../src/services/mobile-returns');
  const actor = { ...req, user: { ...req.user, access: { sales: { write: true, read: true } } } };
  const grant = await mobile.bootstrap(req);
  for (const duplicate of [false, true]) {
    const quick = {
      id: crypto.randomUUID(),
      name: 'Quick sale',
      price: 500,
      quantity: duplicate ? 1 : 2,
      taxBps: 0,
      taxInclusive: true,
    };
    const paid = sale({
      snapshotVersion: grant.shop.snapshotVersion,
      receipt: 'legacy-quick-' + duplicate,
      cart: {
        id: crypto.randomUUID(),
        lines: duplicate ? [quick, { ...quick, id: crypto.randomUUID() }] : [quick],
      },
      total: 1000,
      tax: 0,
      payment: { method: 'cash', received: 1000, change: 0 },
    });
    const ack = await mobile.ingest({ ...req, body: { idempotencyKey: paid.id, sale: paid } });
    const filter = { _id: new ObjectId(ack.serverId) };
    await db.collection('sales').updateOne(filter, { $unset: { 'items.$[].line_id': '' } });
    const read = async () =>
      (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts[0];
    const receipt = await read();
    if (duplicate) {
      assert.ok(receipt.lines.every((line) => !line.returnKey));
      continue;
    }
    const movements = await db.collection('stocklogs').countDocuments();
    for (const count of [0, 1]) {
      const current = await read();
      assert.equal(current.lines[0].returnableQuantity, 2 - count);
      const review = await returns.preview({
        ...actor,
        body: {
          journal: current.returnJournal,
          count,
          reason: 'Correction',
          selection: [{ key: current.lines[0].returnKey, quantity: 1, damaged: false }],
        },
      });
      assert.equal(review.items[0].quickSale, true);
      assert.equal(review.items[0].returnKey, current.lines[0].returnKey);
      const result = await returns.confirm({ ...actor, body: { review: review.review } });
      assert.equal(result.amount, 500);
    }
    const bill = await db.collection('sales').findOne(filter);
    assert.equal(bill.items_total, 0);
    assert.equal(bill.items_return_total, 10);
    assert.equal((await read()).lines[0].returnableQuantity, 0);
    assert.equal(await db.collection('stocklogs').countDocuments(), movements);
  }
});

test('mobile partial cash return uses the sale ledger and rejects replay, foreign staff and duplicate units', async () => {
  const returns = require('../src/services/mobile-returns');
  const actor = { ...req, user: { ...req.user, access: { sales: { write: true, read: true } } } };
  const grant = await mobile.bootstrap(req);
  const paid = sale({ snapshotVersion: grant.shop.snapshotVersion, receipt: 'cash-return-test' });
  const ack = await mobile.ingest({ ...req, body: { idempotencyKey: paid.id, sale: paid } });
  const [receipt] = (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts;
  assert.ok(receipt.returnJournal);
  const body = {
    journal: receipt.returnJournal,
    count: receipt.returnIds.length,
    reason: 'Wrong size',
    selection: [{ key: receipt.lines[0].returnKey, quantity: 1, damaged: false }],
  };
  await assert.rejects(
    returns.preview({ ...actor, user: { ...actor.user, _id: new ObjectId() }, body }),
    /unavailable/
  );
  await assert.rejects(
    returns.preview({ ...actor, user: { ...actor.user, usertype: 'staff', access: {} }, body }),
    /till/
  );
  const stock = async () =>
    (await db.collection('items').findOne({ _id: item._id })).available_quantity;
  const before = await stock();
  assert.equal(returns.eligible(actor.user, { cash_register_enable: true, register: [{}] }), false);
  const bills = db.collection('sales');
  const billKey = { _id: new ObjectId(ack.serverId) };
  const original = await bills.findOne(billKey);
  const reviews = db.collection('mobile_return_reviews');
  for (const quantity of [1, 3, '2', 1.5]) {
    await bills.updateOne(billKey, { $set: { 'items.0.item_quantity': quantity } });
    const conflicting = await bills.findOne(billKey);
    await assert.rejects(returns.preview({ ...actor, body }), { status: 409 });
    const [held] = (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts;
    assert.equal(held.returnJournal, undefined);
    assert.equal(held.lines[0].returnKey, undefined);
    assert.equal(await reviews.countDocuments({ journal: receipt.returnJournal }), 0);
    assert.deepEqual(await bills.findOne(billKey), conflicting);
    await bills.replaceOne(billKey, original);
  }
  await bills.updateOne(billKey, { $set: { paid_amount: 20.99 } });
  const [disputed] = (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts;
  assert.equal(disputed.returnJournal, undefined);
  assert.equal(disputed.lines[0].returnKey, undefined);
  await assert.rejects(returns.preview({ ...actor, body }), { status: 409 });
  assert.equal(await reviews.countDocuments({ journal: receipt.returnJournal }), 0);
  await bills.replaceOne(billKey, original);
  const review = await returns.preview({ ...actor, body });
  const draftKey = { _id: new ObjectId(review.review) };
  const ready = await reviews.findOne(draftKey);
  const payments = db.collection('mobile_sales');
  const journalKey = { _id: receipt.returnJournal };
  const source = await payments.findOne(journalKey);
  await payments.updateOne(journalKey, { $set: { 'sale.payment.change': 401 } });
  await assert.rejects(
    returns.confirm({ ...actor, body: { review: review.review } }),
    { status: 409 }
  );
  assert.deepEqual(await reviews.findOne(draftKey), ready);
  assert.deepEqual(await bills.findOne(billKey), original);
  assert.equal(await stock(), before);
  await payments.replaceOne(journalKey, source);
  await assert.rejects(
    returns.confirm({ ...actor, handsetDevice: 'other-device', body: { review: review.review } }),
    /unavailable/
  );
  await assert.rejects(
    returns.confirm({
      ...actor,
      user: { ...actor.user, usertype: 'staff', access: {} },
      body: { review: review.review },
    }),
    /till/
  );
  assert.equal(review.amount, 1050);
  assert.equal(await stock(), before);
  const confirm = () => returns.confirm({ ...actor, body: { review: review.review, amount: 1 } });
  const outcome = await confirm();
  assert.equal(outcome.amount, 1050);
  assert.deepEqual(await confirm(), outcome);
  assert.equal(await stock(), before + 1);
  assert.equal(
    (await db.collection('sales').findOne({ _id: new ObjectId(ack.serverId) })).items_return.length,
    1
  );
  const [updated] = (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts;
  assert.deepEqual(updated.returnIds, [outcome.returnId]);
  assert.equal(updated.lines[0].quantity, 2);
  assert.equal(updated.lines[0].returnableQuantity, 1);
  assert.equal(updated.lines[0].returnKey, receipt.lines[0].returnKey);
  await assert.rejects(returns.preview({ ...actor, body }), /Refresh/);
  await assert.rejects(
    returns.preview({
      ...actor,
      body: { ...body, count: 1, selection: [{ ...body.selection[0], quantity: 2 }] },
    })
  );
  const partial = await bills.findOne(billKey);
  const remainingRequest = { ...actor, body: { ...body, count: 1 } };
  for (const [posted, detail] of [[21.01, 21.01], [10.5, 10.51]]) {
    await bills.updateOne(billKey, { $set: {
      'return_refund_transactions.0.amount': posted,
      'items_return.0.returnArray.itemsTotalAmount': detail,
    } });
    const [held] = (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts;
    assert.equal(held.returnJournal, undefined);
    assert.equal(held.lines[0].returnKey, undefined);
    await assert.rejects(returns.preview(remainingRequest), { status: 409 });
    await assert.rejects(confirm(), { status: 409 });
    assert.equal(await stock(), before + 1);
    await bills.replaceOne(billKey, partial);
  }
  const damaged = await returns.preview({
    ...actor,
    body: { ...body, count: 1, selection: [{ ...body.selection[0], damaged: true }] },
  });
  // Each recorded amount is valid by itself, but the reviewed 10.50
  // would exceed the newly remaining 10.49. Refuse before the claim.
  const nextKey = { _id: new ObjectId(damaged.review) };
  const priorReview = await reviews.findOne(nextKey);
  // A damaged final unit still requires an exact prior stock history.
  for (const delta of [
    { 'items.0.item_quantity': 2 },
    { 'items_return.0.returnArray.returnValue.0.item_quantity': 2 },
    { 'items_return.0.returnArray.returnValue.0.item_id': String(new ObjectId()) },
  ]) {
    await bills.updateOne(billKey, { $set: delta });
    const conflict = await bills.findOne(billKey);
    const logs = await db.collection('stocklogs').countDocuments();
    await assert.rejects(returns.confirm({ ...actor, body: { review: damaged.review } }), { status: 409 });
    await assert.rejects(returns.preview(remainingRequest), { status: 409 });
    assert.deepEqual(await reviews.findOne(nextKey), priorReview);
    assert.deepEqual(await bills.findOne(billKey), conflict);
    assert.equal(await stock(), before + 1);
    assert.equal(await db.collection('stocklogs').countDocuments(), logs);
    await bills.replaceOne(billKey, partial);
  }
  await bills.updateOne(billKey, { $set: {
    'return_refund_transactions.0.amount': 10.51,
    'items_return.0.returnArray.itemsTotalAmount': 10.51,
  } });
  const changed = await bills.findOne(billKey);
  await assert.rejects(returns.confirm({ ...actor, body: { review: damaged.review } }), { status: 409 });
  assert.deepEqual(await reviews.findOne(nextKey), priorReview);
  assert.deepEqual(await bills.findOne(billKey), changed);
  assert.equal(await stock(), before + 1);
  await bills.replaceOne(billKey, partial);
  const next = await returns.confirm({ ...actor, body: { review: damaged.review } });
  assert.equal(next.amount, 1050);
  const [closed] = (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts;
  assert.equal(closed.lines[0].quantity, 2);
  assert.equal(closed.lines[0].returnableQuantity, 0);
  assert.equal(closed.lines[0].returnKey, undefined);
  assert.equal(await stock(), before + 1);
});

test('weighed cash refunds preserve thousandths, remaining value and damage disposition', async (t) => {
  const items = db.collection('items');
  const rice = { ...item, _id: new ObjectId(), name: 'Rice by weight', selling_price: 10,
    tax: 5, tax_type: 'exclusive', item_weight_machine_based: true, unit: 'kg', available_quantity: 10 };
  const users = db.collection('users');
  const branches = db.collection('branches');
  const original = await branches.findOne({ _id: branch._id });
  const oldUser = await users.findOne({ _id: user._id });
  const logged = BaseModel.loggedUser;
  t.after(async () => {
    BaseModel.loggedUser = logged;
    await branches.replaceOne({ _id: branch._id }, original);
    await users.replaceOne({ _id: user._id }, oldUser);
    await items.deleteOne({ _id: rice._id });
  });
  await items.insertOne(rice);
  await users.updateOne({ _id: user._id }, { $set: { access: {
    sales: { read: true, write: true }, item: { read: true, write: true }, pos: { refund: true },
  } } });
  const fresh = await call('/mobile/v1/bootstrap?quantity=fixed3');
  const paid = sale({ receipt: 'QA-WEIGHT-CASH', snapshotVersion: fresh.data.shop.snapshotVersion,
    total: 315, tax: 15, cart: { id: crypto.randomUUID(), lines: [{
      id: crypto.randomUUID(), itemId: String(rice._id), name: rice.name, price: 1000,
      taxBps: 500, taxInclusive: false, quantity: 0.3, quantityScale: 1000, unit: 'kg',
    }] }, payment: { method: 'cash', received: 315, change: 0 } });
  const data = { idempotencyKey: paid.id, sale: paid };
  const sent = await call('/mobile/v1/sales', data);
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  const entry = await db.collection('mobile_sales').findOne({ 'sale.id': paid.id });
  const read = async () => (await call('/mobile/v1/receipts?q=QA-WEIGHT-CASH&cashRecovery=1&quantity=fixed3&digital=1')).data.receipts[0];
  const stock = async () => (await items.findOne({ _id: rice._id })).available_quantity;
  const preview = (quantity, count = 0, damaged = false) => call('/mobile/v1/returns/preview', {
    journal: entry._id, count, reason: 'Weighed return',
    selection: [{ key: String(rice._id), quantity, damaged }],
  });
  const confirm = (review) => call('/mobile/v1/returns/confirm', { review });
  assert.equal(await stock(), 9.7);
  const legacy = await call('/mobile/v1/receipts?q=QA-WEIGHT-CASH&cashRecovery=1');
  assert.equal(legacy.data.receipts[0].lines[0].returnKey, undefined);
  assert.equal((await read()).lines[0].returnableQuantity, 0.3);
  assert.equal((await read()).lines[0].quantityScale, 1000);
  for (const invalid of [0, -0.001, 0.0001, 0.301, '0.1']) assert.ok((await preview(invalid)).status >= 400);
  const first = await preview(0.125);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.amount, 131);
  assert.equal(first.data.items[0].returnKey, String(rice._id));
  const drafts = db.collection('mobile_return_reviews');
  const current = { _id: new ObjectId(first.data.review) };
  const snapshot = await drafts.findOne(current);
  const replacement = {
    snapshotVersion: paid.snapshotVersion, lines: paid.cart.lines, total: paid.total, tax: paid.tax,
  };
  const exchange = await call('/mobile/v1/returns/preview', {
    journal: entry._id, count: 0, reason: 'Weighed exchange', replacement,
    selection: [{ key: String(rice._id), quantity: 0.125, damaged: false }],
  });
  assert.equal(exchange.status, 409);
  assert.equal((await read()).canExchange, false);
  assert.deepEqual(await drafts.findOne(current), snapshot);
  assert.equal(await stock(), 9.7);
  const saved = await confirm(first.data.review);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.deepEqual((await confirm(first.data.review)).data, saved.data);
  assert.equal(await stock(), 9.825);
  assert.equal((await read()).lines[0].returnableQuantity, 0.175);
  const billStore = db.collection('sales');
  const billKey = { _id: entry.serverId };
  const afterFirst = await billStore.findOne(billKey);
  assert.ok((await preview(0.176, 1)).status >= 400);
  const last = await preview(0.175, 1, true);
  assert.equal(last.status, 200, JSON.stringify(last.data));
  assert.equal(last.data.amount, 184);
  const ready = await drafts.findOne({ _id: new ObjectId(last.data.review) });
  const final = await confirm(last.data.review);
  assert.equal(final.status, 200, JSON.stringify(final.data));
  assert.deepEqual((await confirm(last.data.review)).data, final.data);
  assert.equal(await stock(), 9.825);
  assert.equal((await read()).lines[0].returnKey, undefined);
  const bill = await db.collection('sales').findOne({ _id: entry.serverId });
  assert.deepEqual(bill.return_refund_transactions.map((r) => r.amount), [1.31, 1.84]);
  assert.equal(bill.items_return[1].returnArray.returnValue[0].restocked_quantity, 0);
  assert.deepEqual((await confirm(first.data.review)).data, saved.data);
  const reopened = await read();
  assert.equal(reopened.refundReviewRequired, undefined);
  assert.deepEqual(reopened.recordedCash.map((r) => r.amount).sort(), [131, 184]);
  const reviews = db.collection('mobile_return_reviews');
  const key = { _id: new ObjectId(first.data.review) };
  const stored = await reviews.findOne(key);
  // A restored bill must not let an old receipt screen issue a second refund.
  const staleDraft = { ...ready, _id: new ObjectId() };
  await reviews.insertOne(staleDraft);
  const beforeReviews = await reviews.find({ journal: entry._id }).sort({ _id: 1 }).toArray();
  const beforeLogs = await db.collection('stocklogs').countDocuments();
  await billStore.replaceOne(billKey, afterFirst);
  try {
    const held = await read();
    assert.equal(held.refundReviewRequired, true);
    assert.equal(held.lines[0].returnKey, undefined);
    assert.deepEqual(held.recordedCash.map((r) => r.amount), [131]);
    assert.equal((await preview(0.175, 1, true)).status, 409);
    assert.equal((await confirm(String(staleDraft._id))).status, 409);
    assert.deepEqual(await reviews.find({ journal: entry._id }).sort({ _id: 1 }).toArray(), beforeReviews);
    assert.deepEqual(await billStore.findOne(billKey), afterFirst);
    assert.equal(await stock(), 9.825);
    assert.equal(await db.collection('stocklogs').countDocuments(), beforeLogs);
  } finally {
    await reviews.deleteOne({ _id: staleDraft._id });
    await billStore.replaceOne(billKey, bill);
  }
  assert.equal(stored.payload.reason, undefined);
  assert.equal(stored.payload.items_return[0].item_quantity, 0.125);
  await reviews.updateOne(key, { $set: { 'payload.items_return.0.item_quantity': 0.126 } });
  assert.equal((await confirm(first.data.review)).status, 409);
  assert.equal((await read()).refundReviewRequired, true);
  assert.deepEqual(await db.collection('sales').findOne({ _id: entry.serverId }), bill);
  assert.equal(await stock(), 9.825);
  await reviews.replaceOne(key, stored);
});

test('damaged cash return refuses a changed receipt before claim and recovers an interrupted posting once', async (t) => {
  const returns = require('../src/services/mobile-returns');
  const actor = { ...req, user: { ...req.user, access: { sales: { write: true, read: true } } } };
  const grant = await mobile.bootstrap(req);
  const paid = sale({ snapshotVersion: grant.shop.snapshotVersion, receipt: 'damaged-retry' });
  const ack = await mobile.ingest({ ...req, body: { idempotencyKey: paid.id, sale: paid } });
  const read = async () =>
    (await mobile.receipts({ ...actor, query: { q: paid.receipt, digital: '1' } })).receipts[0];
  const receipt = await read();
  assert.equal(receipt.canMarkDamaged, true);
  const cashier = {
    ...actor,
    user: {
      ...actor.user,
      usertype: 'custom',
      access: {
        sales: { read: true, write: true },
        pos: { refund: true },
        item: { read: true, write: false },
      },
    },
  };
  const limited = (await mobile.receipts({
    ...cashier,
    query: { q: paid.receipt, digital: '1' },
  })).receipts[0];
  assert.equal(limited.returnJournal, receipt.returnJournal);
  assert.equal(limited.canMarkDamaged, false);
  const body = {
    journal: receipt.returnJournal,
    count: 0,
    reason: 'Damaged',
    selection: [{ key: receipt.lines[0].returnKey, quantity: 1, damaged: true }],
  };
  await assert.rejects(returns.preview({ ...cashier, body }), { status: 403 });
  let quote = await returns.preview({ ...actor, body });
  const callConfirm = (deps) => returns.confirm({ ...actor, body: { review: quote.review } }, deps);
  const reviews = db.collection('mobile_return_reviews'),
    review = { _id: new ObjectId(quote.review) };
  const bills = db.collection('sales'),
    id = { _id: new ObjectId(ack.serverId) };
  const state = async () =>
    JSON.stringify(
      await Promise.all(
        ['items', 'sales', 'stocklogs', 'cashregister'].map((name) =>
          db.collection(name).find().toArray()
        )
      )
    );
  const ready = await reviews.findOne(review);
  const journals = db.collection('mobile_sales');
  const source = await journals.findOne({ _id: body.journal });
  const unchangedBeforeHold = await state();
  // A previously opened screen must not start another return while a
  // different review on the same receipt is awaiting reconciliation.
  for (const phase of ['processing', 'settling', 'exchanging']) {
    const prior = { ...ready, _id: new ObjectId(), state: phase };
    await reviews.insertOne(prior);
    await assert.rejects(callConfirm(), { status: 409 });
    await assert.rejects(returns.preview({ ...actor, body }), { status: 409 });
    assert.deepEqual(await reviews.findOne(review), ready);
    assert.deepEqual(await reviews.findOne({ _id: prior._id }), prior);
    assert.equal(await state(), unchangedBeforeHold);
    await reviews.deleteOne({ _id: prior._id });
  }
  // A ready preview must never replace a prior settlement or payment plan.
  for (const extra of [
    { outcome: { review: quote.review, amount: 1050 } },
    { recovery: { review: quote.review, amount: 1050, cash: 1050, digital: 0 } },
    { refundKey: 'existing-attempt' },
  ]) {
    const conflict = { ...ready, ...extra };
    await reviews.replaceOne(review, conflict);
    await assert.rejects(callConfirm(), { status: 409 });
    assert.deepEqual(await reviews.findOne(review), conflict);
    assert.equal(await state(), unchangedBeforeHold);
  }
  await reviews.replaceOne(review, ready);
  for (const marker of [{ policyReview: true }, { policyReview: false }, { drawer: null }]) {
    await journals.updateOne({ _id: body.journal }, { $set: marker });
    assert.equal((await read())?.returnJournal, undefined);
    await assert.rejects(returns.preview({ ...actor, body }), { status: 409 });
    await assert.rejects(callConfirm(), { status: 409 });
    assert.deepEqual(await reviews.findOne(review), ready);
    assert.equal(await state(), unchangedBeforeHold);
    await journals.replaceOne({ _id: source._id }, source);
  }
  await assert.rejects(returns.preview({ ...actor, handsetDevice: 'another-phone', body }), {
    status: 409,
  });
  assert.equal(
    (
      await mobile.receipts({
        ...actor,
        handsetDevice: 'another-phone',
        query: { q: paid.receipt, digital: '1' },
      })
    ).receipts[0]?.returnJournal,
    undefined
  );
  for (const request of [{ destination: 'original' }, { exchange: 'other' }]) {
    await assert.rejects(returns.preview({ ...actor, body: { ...body, ...request } }), {
      status: 409,
    });
    await assert.rejects(
      returns.confirm({ ...actor, body: { review: quote.review, ...request } }),
      { status: 409 }
    );
  }
  assert.deepEqual(await reviews.findOne(review), ready);
  const branches = db.collection('branches');
  const original = await branches.findOne({ _id: branch._id });
  for (const register of [[], null, undefined]) {
    const update =
      register === undefined
        ? { $unset: { register: 1 }, $set: { cash_register_enable: true } }
        : { $set: { register, cash_register_enable: true } };
    await branches.updateOne({ _id: branch._id }, update);
    assert.equal((await read()).returnJournal, undefined);
    await assert.rejects(callConfirm(), { status: 403 });
    await branches.replaceOne({ _id: branch._id }, original);
  }
  assert.equal(await state(), unchangedBeforeHold);

  for (const [field, value] of [
    ['refund_reconciliation_pending', { return_id: 'prior', started_at: new Date() }],
    ['cashregister_id', null],
    ['refund_reconciliation_pending', false],
    ['payment_correction_pending', false],
    ['return_refund_lock', null],
  ]) {
    await bills.updateOne(id, { $set: { [field]: value } });
    const before = await state();
    assert.equal((await read()).returnJournal, undefined);
    await assert.rejects(returns.preview({ ...actor, body }), { status: 409 });
    await assert.rejects(callConfirm(), { status: 409 });
    assert.equal((await reviews.findOne(review)).state, 'ready');
    assert.deepEqual(await reviews.findOne(review), ready);
    assert.ok(before === (await state()));
    await bills.updateOne(id, { $unset: { [field]: 1 } });
  }
  const proto = Object.getPrototypeOf(reviews);
  const update = proto.updateOne;
  // The journal can change between the quote and the final locked check.
  for (const patch of [{ 'sale.payment.change': 401 }, { 'sale.payment.method': 'card' }]) {
    const changedPayment = t.mock.method(proto, 'updateOne', async function (query, change, ...rest) {
      const result = await update.call(this, query, change, ...rest);
      if (this.collectionName === 'mobile_return_reviews' && change.$set?.state === 'processing')
        await update.call(journals, { _id: source._id }, { $set: patch });
      return result;
    });
    try {
      await assert.rejects(callConfirm(), { status: 409 });
      assert.equal((await reviews.findOne(review)).state, 'rejected');
      assert.equal(await state(), unchangedBeforeHold);
    } finally {
      changedPayment.mock.restore();
      await journals.replaceOne({ _id: source._id }, source);
      await reviews.replaceOne(review, ready);
    }
  }
  const users = db.collection('users');
  const staffKey = { _id: user._id };
  const originalStaff = await users.findOne(staffKey);
  const phones = db.collection('handsets');
  const phoneKey = { device_id: device.device_id };
  const originalPhone = await phones.findOne(phoneKey);
  // Authorization can change after preview, including after a successful ready claim.
  for (const [collection, key, change] of [
    [users, staffKey, { usertype: 'custom', 'access.item.write': false }],
    [users, staffKey, { activate: false }],
    [users, staffKey, { branch_access: [] }],
    [users, staffKey, { 'access.pos.refund_max_amount': 5 }],
    [phones, phoneKey, { revoked: true }],
    [phones, phoneKey, { user_id: 'other' }],
    [phones, phoneKey, { branch_id: String(new ObjectId()) }],
    [users, staffKey, { usertype: 'custom', 'access.item.read': false }],
  ]) {
    const interrupt = t.mock.method(proto, 'updateOne', async function (query, op, ...rest) {
      const result = await update.call(this, query, op, ...rest);
      if (this.collectionName === 'mobile_return_reviews' && op.$set?.state === 'processing')
        await update.call(collection, key, { $set: change });
      return result;
    });
    try {
      await assert.rejects(callConfirm(), { status: 409 });
      assert.equal((await reviews.findOne(review)).state, 'rejected');
      assert.equal(await state(), unchangedBeforeHold);
    } finally {
      interrupt.mock.restore();
      await users.replaceOne(staffKey, originalStaff);
      await phones.replaceOne(phoneKey, originalPhone);
    }
    await reviews.replaceOne(review, ready);
  }
  // Another pending settlement can appear after the ready check.
  const concurrent = { ...ready, _id: new ObjectId(), state: 'settling' };
  const race = t.mock.method(proto, 'updateOne', async function (query, change, ...rest) {
    const result = await update.call(this, query, change, ...rest);
    if (this.collectionName === 'mobile_return_reviews' && change.$set?.state === 'processing')
      await reviews.insertOne(concurrent);
    return result;
  });
  await assert.rejects(callConfirm(), { status: 409 });
  race.mock.restore();
  assert.equal((await reviews.findOne(review)).state, 'rejected');
  assert.deepEqual(await reviews.findOne({ _id: concurrent._id }), concurrent);
  assert.equal(await state(), unchangedBeforeHold);
  await reviews.deleteOne({ _id: concurrent._id });
  await reviews.replaceOne(review, ready);
  // A changed plan must neither be posted nor cleared by this writer.
  for (const timing of ['before', 'after']) {
    const stale = t.mock.method(proto, 'updateOne', async function (query, change, ...rest) {
      const claim = this.collectionName === 'mobile_return_reviews' && change.$set?.state === 'processing';
      const alter = () => update.call(reviews, review, { $set: { recovery: { cash: 1049 } } });
      if (claim && timing === 'before') await alter();
      const result = await update.call(this, query, change, ...rest);
      if (claim && timing === 'after') await alter();
      return result;
    });
    await assert.rejects(callConfirm(), { status: 409 });
    stale.mock.restore();
    const held = await reviews.findOne(review);
    assert.equal(held.recovery.cash, 1049);
    assert.equal(held.state, timing === 'before' ? 'ready' : 'processing');
    await assert.rejects(callConfirm(), { status: 409 });
    assert.equal(await state(), unchangedBeforeHold);
    await reviews.replaceOne(review, ready);
  }
  const hook = t.mock.method(proto, 'updateOne', async function (query, change, ...rest) {
    const result = await update.call(this, query, change, ...rest);
    if (this.collectionName === 'mobile_return_reviews' && change.$set?.state === 'processing') {
      await update.call(bills, id, { $set: { return_refund_lock: { locked_at: new Date() } } });
    }
    return result;
  });
  const unchanged = await state();
  await assert.rejects(callConfirm(), { status: 409 });
  hook.mock.restore();
  assert.equal((await reviews.findOne(review)).state, 'rejected');
  await assert.rejects(callConfirm(), { status: 409 });
  await bills.updateOne(id, { $unset: { return_refund_lock: 1 } });
  assert.ok(unchanged === (await state()));
  // The mobile journal can be put on hold between claim and posting.
  quote = await returns.preview({ ...actor, body });
  const lateHold = t.mock.method(proto, 'updateOne', async function (query, change, ...rest) {
    const result = await update.call(this, query, change, ...rest);
    if (this.collectionName === 'mobile_return_reviews' && change.$set?.state === 'processing') {
      await update.call(journals, { _id: source._id }, { $set: { policyReview: true } });
    }
    return result;
  });
  await assert.rejects(callConfirm(), { status: 409 });
  lateHold.mock.restore();
  const refused = await reviews.findOne({ _id: new ObjectId(quote.review) });
  assert.equal(refused.state, 'rejected');
  assert.equal(refused.recovery, undefined);
  await assert.rejects(callConfirm(), { status: 409 });
  assert.equal(await state(), unchanged);
  await journals.replaceOne({ _id: source._id }, source);
  quote = await returns.preview({ ...actor, body });
  const stock = async () =>
    (await db.collection('items').findOne({ _id: item._id })).available_quantity;
  const opening = await stock();
  await assert.rejects(
    callConfirm({
      afterReturn: async () => {
        throw Error('simulated interrupted reply');
      },
    }),
    /simulated interrupted reply/
  );
  const pending = await read();
  assert.equal(pending.pendingRefund.review, quote.review);
  assert.equal(pending.pendingRefund.amount, 1050);
  const posted = await bills.findOne(id);
  const interruptedReview = { _id: new ObjectId(quote.review) };
  const detail = posted.items_return[0].returnArray.returnValue[0];
  assert.equal(detail.refund_condition, 'damaged');
  assert.equal(detail.restocked_quantity, 0);
  for (const fields of [
    { 'items_return.0.returnArray.returnValue.0.refund_condition': null },
    { 'items_return.0.returnArray.returnValue.0.restocked_quantity': 1 },
    { 'items_return.0.returnArray.returnValue.0.item_quantity': 2 },
    { 'return_refund_transactions.0.amount': 10.501 },
    { refund_reconciliation_pending: false },
    { payment_correction_pending: null },
    { billing_transaction_id: 'other-sale' },
    {
      return_refund_transactions: posted.return_refund_transactions.concat(
        posted.return_refund_transactions
      ),
    },
  ]) {
    await bills.updateOne(id, { $set: fields });
    const prior = await state();
    await assert.rejects(callConfirm(), { status: 409 });
    assert.equal((await reviews.findOne(interruptedReview)).state, 'processing');
    assert.equal(await state(), prior);
    await bills.replaceOne(id, posted);
  }
  const saved = await state();
  // A competing writer changes the recovery amount between proof and completion.
  // Preserve that claim for reconciliation instead of acknowledging stale cash.
  const exactClaim = await reviews.findOne(interruptedReview);
  const changedPlan = t.mock.method(proto, 'updateOne', async function (query, change, ...rest) {
    if (this.collectionName === 'mobile_return_reviews' && change.$set?.state === 'complete') {
      await update.call(reviews, interruptedReview, { $set: { 'recovery.cash': 1049 } });
    }
    return update.call(this, query, change, ...rest);
  });
  await assert.rejects(callConfirm(), { status: 409 });
  changedPlan.mock.restore();
  const held = await reviews.findOne(interruptedReview);
  assert.equal(held.state, 'processing');
  assert.equal(held.recovery.cash, 1049);
  assert.equal(await state(), saved);
  await reviews.replaceOne(interruptedReview, exactClaim);
  const [first, second] = await Promise.all([callConfirm(), callConfirm()]);
  assert.deepEqual(first, second);
  const completed = await reviews.findOne(interruptedReview);
  assert.equal(completed.state, 'complete');
  for (const fields of [
    { 'items_return.0.returnArray.returnValue.0.refund_condition': null },
    { 'items_return.0.returnArray.returnValue.0.restocked_quantity': 1 },
  ]) {
    await bills.updateOne(id, { $set: fields });
    await assert.rejects(callConfirm(), { status: 409 });
    assert.deepEqual(await reviews.findOne(interruptedReview), completed);
    await bills.replaceOne(id, posted);
  }
  for (const fields of [
    { 'outcome.amount': 9999 },
    { 'outcome.returnId': 'other-return' },
    { 'outcome.review': String(new ObjectId()) },
    { 'outcome.status': 'pending' },
  ]) {
    await reviews.updateOne(interruptedReview, { $set: fields });
    await assert.rejects(callConfirm(), { status: 409 });
    assert.equal(await state(), saved);
    await reviews.replaceOne(interruptedReview, completed);
  }
  assert.deepEqual(await callConfirm(), first);
  assert.equal(first.amount, 1050);
  assert.equal((await read()).pendingRefund, undefined);
  assert.equal((await bills.findOne(id)).return_refund_transactions.length, 1);
  assert.equal(await stock(), opening);
  assert.ok(saved === (await state()));
});

test('four tenders preserve two card payments, replay, history and printed amounts', async () => {
  const branches = db.collection('branches'),
    scope = { _id: branch._id },
    old = await branches.findOne(scope);
  const methods = db.collection('payment_method');
  const ids = ['Cash', 'Card', 'Bank Transfer'].map(() => new ObjectId());
  try {
    await branches.updateOne(scope, { $set: { enable_multi_payment: true } });
    await methods.insertMany(
      ['Cash', 'Card', 'Bank Transfer'].map((payment_field, i) => ({
        _id: ids[i],
        branch_id: branch._id,
        license: branch.license,
        payment_field,
        enabled: true,
      }))
    );
    const { shop } = await mobile.bootstrap(req);
    const rows = ['cash', 'card', 'transfer', 'card'].map((kind, i) => {
      const m = shop.tenderMethods.find((m) => m.kind === kind);
      const applied = [300, 1000, 600, 200][i];
      return {
        id: crypto.randomUUID(),
        methodId: m.id,
        kind,
        label: m.label,
        received: applied,
        applied,
        change: 0,
        reference: i ? 'test-' + i : '',
      };
    });
    const paid = sale({
      receipt: 'four-tenders',
      snapshotVersion: shop.snapshotVersion,
      payment: { method: 'multiple', rows },
    });
    const send = (sale) => mobile.ingest({ ...req, body: { sale, idempotencyKey: sale.id } });
    const modified = (data) =>
      send({
        ...paid,
        payment: { method: 'multiple', rows: [...rows.slice(0, 3), { ...rows[3], ...data }] },
      });
    await assert.rejects(modified({ reference: 'test-1' }), /references/);
    await assert.rejects(modified({ received: 201, change: 1 }), /amounts/);
    await assert.rejects(modified({ label: 'Cash' }), /disabled/);
    await assert.rejects(modified({ applied: 199, received: 199 }), /amounts/);
    const ack = await send(paid);
    assert.equal((await send(paid)).serverId, ack.serverId);
    const stored = await db.collection('sales').findOne({ _id: new ObjectId(ack.serverId) });
    assert.deepEqual(stored.multi_payment, { Cash: 3, Card: 12, 'Bank Transfer': 6 });
    assert.equal(stored.mobile_tenders.length, 4);
    const history = async (multiple) =>
      (await mobile.receipts({ ...req, query: { q: paid.receipt, multiple } })).receipts;
    assert.equal((await history('0')).length, 0);
    assert.deepEqual(
      (await history('1'))[0].tenders,
      rows.map(({ label, applied, change }) => ({ label, applied, change }))
    );
    const print = await call('/mobile/v1/print-jobs', {
      id: 'receipt:' + paid.id,
      saleId: paid.id,
      document: 'receipt',
    });
    assert.equal(print.status, 200);
    const job = await db.collection('printjobs').findOne({ _id: new ObjectId(print.data.id) });
    assert.deepEqual(
      job.payload.payments,
      rows.map((r) => ({ label: r.label, amount: r.applied / 100 }))
    );
    const changeSale = sale({
      receipt: 'cash-change',
      snapshotVersion: shop.snapshotVersion,
      payment: {
        method: 'multiple',
        rows: [
          { ...rows[1], reference: 'other-card', received: 300, applied: 300 },
          { ...rows[0], received: 2000, applied: 1800, change: 200 },
        ],
      },
    });
    await send(changeSale);
    const receipt = await call('/mobile/v1/print-jobs', {
      id: 'receipt:' + changeSale.id,
      saleId: changeSale.id,
      document: 'receipt',
    });
    const { payload } = await db.collection('printjobs').findOne({ _id: new ObjectId(receipt.data.id) });
    assert.equal(payload.change, 2);
    assert.deepEqual(payload.payments, [
      { label: 'Card', amount: 3 },
      { label: 'Cash', amount: 18 },
    ]);
    if (payload.receiptDocument) {
      assert.equal(payload.receiptDocument.received_amount, 23);
      assert.equal(payload.receiptDocument.change_amount, 2);
    }
    const actor = { ...req, user: { ...req.user, access: { sales: { write: true, read: true } } } };
    const receipts = async (q, cashRows = '1') =>
      (await mobile.receipts({ ...actor, query: { q, multiple: '1', digital: '1', cashRows } }))
        .receipts[0];
    assert.equal((await receipts(changeSale.receipt)).returnJournal, undefined);
    const cashSale = sale({
      receipt: 'cash-two-rows',
      snapshotVersion: shop.snapshotVersion,
      payment: {
        method: 'multiple',
        rows: [
          rows[0],
          { ...rows[0], id: crypto.randomUUID(), received: 2000, applied: 1800, change: 200 },
        ],
      },
    });
    const cashAck = await send(cashSale);
    assert.equal((await receipts(cashSale.receipt, '0')).returnJournal, undefined);
    const returns = require('../src/services/mobile-returns');
    for (let count = 0; count < 2; count++) {
      const original = await receipts(cashSale.receipt);
      assert.equal(original.cashRows, true);
      const body = {
        journal: original.returnJournal,
        count,
        reason: 'Wrong size',
        selection: [{ key: original.lines[0].returnKey, quantity: 1, damaged: false }],
      };
      const review = await returns.preview({ ...actor, body });
      assert.equal(review.amount, 1050);
      const confirm = () => returns.confirm({ ...actor, body: { review: review.review } });
      const outcome = await confirm();
      assert.equal(outcome.amount, 1050);
      assert.deepEqual(await confirm(), outcome);
    }
    assert.equal((await receipts(cashSale.receipt)).lines[0].returnableQuantity, 0);
    const returned = await db.collection('sales').findOne({ _id: new ObjectId(cashAck.serverId) });
    assert.equal(returned.sale_process, 'FullReturn');
    assert.deepEqual(
      returned.mobile_tenders.map((r) => r.applied),
      [300, 1800]
    );
    await methods.updateOne({ _id: ids[2] }, { $set: { enabled: false } });
    assert.equal((await send(paid)).serverId, ack.serverId);
    await assert.rejects(send({ ...paid, id: crypto.randomUUID() }), /disabled/);
  } finally {
    await methods.deleteMany({ _id: { $in: ids } });
    await branches.replaceOne(scope, old);
  }
});
test('branch-enabled cash and staff-confirmed UPI split balances, replays once and remains itemized', async () => {
  const branches = db.collection('branches');
  const scope = { _id: branch._id };
  const old = await branches.findOne(scope);
  try {
    await branches.updateOne(scope, { $set: { enable_multi_payment: true } });
    const grant = await mobile.bootstrap(req);
    assert.equal(grant.shop.permissions.splitUpi, true);
    const paid = sale({
      receipt: 'split-demo',
      snapshotVersion: grant.shop.snapshotVersion,
      payment: {
        method: 'split',
        cashAmount: 1000,
        upiAmount: 1100,
        status: 'staff-confirmed',
        account: grant.shop.upiAccounts[0],
        reference: 'test-only-1234',
      },
    });
    const send = (sale) => mobile.ingest({ ...req, body: { sale, idempotencyKey: sale.id } });
    await assert.rejects(
      send({ ...paid, payment: { ...paid.payment, upiAmount: 1101 } }),
      /split amounts/
    );
    await assert.rejects(
      send({ ...paid, payment: { ...paid.payment, reference: '' } }),
      /reference/
    );
    const ack = await send(paid);
    assert.equal((await send(paid)).serverId, ack.serverId);
    const stored = await db.collection('sales').findOne({ _id: new ObjectId(ack.serverId) });
    assert.equal(stored.payment_mode, 'Multiple');
    const print = await call('/mobile/v1/print-jobs', {
      id: 'receipt:' + paid.id,
      saleId: paid.id,
      document: 'receipt',
    });
    assert.equal(print.status, 200, JSON.stringify(print.data));
    const job = await db.collection('printjobs').findOne({ _id: new ObjectId(print.data.id) });
    assert.deepEqual(job.payload.payments, [
      { label: 'Cash', amount: 10 },
      { label: 'UPI (staff confirmed)', amount: 11 },
    ]);
    if (process.env.MOBILE_PRINT_EVIDENCE === '1')
      require('node:fs').writeFileSync(
        path.join(output, 'mobile-test-print.json'),
        JSON.stringify(job.payload)
      );
    assert.deepEqual(stored.multi_payment, { Cash: 10, Upi: 11 });
    const history = await mobile.receipts({ ...req, query: { split: '1', q: 'split-demo' } });
    assert.equal(history.receipts[0].upiAmount, 1100);
    assert.equal(history.receipts[0].cashAmount, 1000);
    // A retry of a saved payment stays idempotent. A new sale needs a current account.
    const settings = old.payment_settings ? 'payment_settings' : 'mobile_pos';
    try {
      await branches.updateOne(scope, { $set: { [settings + '.upiAccounts']: [] } });
      assert.equal((await send(paid)).serverId, ack.serverId);
      await assert.rejects(send({ ...paid, id: crypto.randomUUID() }), /disabled/);
    } finally {
      await branches.updateOne(scope, {
        $set: { [settings]: old[settings] },
      });
    }
    await branches.updateOne(scope, { $set: { enable_multi_payment: false } });
    await assert.rejects(send({ ...paid, id: crypto.randomUUID() }), /disabled/);
  } finally {
    await branches.updateOne(
      scope,
      old.enable_multi_payment === undefined
        ? { $unset: { enable_multi_payment: 1 } }
        : { $set: { enable_multi_payment: old.enable_multi_payment } }
    );
  }
});

test(
  'real four-payment checkout reaches the correct stock ledger once after a lost acknowledgement',
  { skip: !process.env.MOBILE_TENDER_SCREENSHOTS },
  async () => {
    const { chromium, expect } = require(
      process.env.MOBILE_PLAYWRIGHT_PATH.replace(/playwright$/, '@playwright/test')
    );
    const browser = await chromium.launch({ headless: true });
    const scope = { _id: branch._id };
    const branches = db.collection('branches');
    const old = await branches.findOne(scope);
    const methods = db.collection('payment_method');
    const ids = ['Cash', 'Card', 'Bank Transfer'].map(() => new ObjectId());
    const stock = async () =>
      (await db.collection('items').findOne({ _id: item._id })).available_quantity;
    const before = await stock();
    // The offline journey changes the shelf price. Keep this four-tender
    // fixture at 10 plus tax and restore only the price, never the stock.
    const items = db.collection('items');
    const shelf = await items.findOne({ _id: item._id });
    try {
      await items.updateOne({ _id: item._id }, { $set: { selling_price: 10 } });
      await methods.insertMany(
        ['Cash', 'Card', 'Bank Transfer'].map((payment_field, i) => ({
          _id: ids[i],
          branch_id: branch._id,
          license: branch.license,
          payment_field,
          enabled: true,
        }))
      );
      await branches.updateOne(scope, { $set: { enable_multi_payment: true } });
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(base.slice(0, -4));
      await page
        .getByRole('button', { name: 'Connect a local or Community shop', exact: true })
        .click();
      await page.getByTestId('manual-server').click();
      await page.getByTestId('server-input').fill(base);
      await page.getByTestId('choose-server-next').click();
      await page.getByRole('textbox', { name: 'Username', exact: true }).fill(user.username);
      await page.getByRole('textbox', { name: 'Password', exact: true }).fill('test-password');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByTestId('item-' + String(item._id)).click({ timeout: 10000 });
      await page.getByTestId('view-cart').click();

      page.setDefaultTimeout(6000);
      const click = (name) =>
        page.getByRole('button', { name, exact: typeof name === 'string' }).click();
      const capture = (name) =>
        page.screenshot({
          path: require('node:path').join(process.env.MOBILE_TENDER_SCREENSHOTS, name + '.png'),
        });
      await page.getByTestId('take-payment').click();
      await click(/^Split/);
      const cashRows = process.env.MOBILE_CASH_ROWS === '1';
      const entries = cashRows
        ? ['Cash', 'Cash', 'Cash', 'Cash']
        : ['Cash', 'Card', 'Bank Transfer', 'Card'];
      for (const [index, method] of entries.entries()) {
        await click('Add payment');
        await click(method);
        const input = page.getByRole('textbox', { name: 'Amount', exact: true });
        await expect(input).toHaveValue(['10.50', '7.50', '3.50', '1.50'][index]);
        await input.fill(['3', '4', '2', '1.50'][index]);
        await click('Save');
        if (method === 'Cash') await click(/^Cash received/);
        else {
          await page.getByRole('textbox', { name: 'Payment reference' }).fill('synthetic-' + index);
          await page.getByRole('switch', { name: 'I checked the merchant account' }).click();
          await click(/^Record staff-confirmed payment/);
        }
        await expect(page.getByText('Paid', { exact: true })).toHaveCount(index + 1);
      }
      await capture('four-payments');
      const replies = [];
      await page.route('**/mobile/v1/sales', async (route) => {
        const response = await route.fetch();
        const result = await response.json();
        replies.push({ status: response.status(), id: result.serverId });
        if (replies.length === 1) return route.abort('failed');
        return route.fulfill({ response });
      });
      await click(/^Record sale/);
      await expect.poll(() => replies.length).toBe(1);
      assert.equal(replies[0].status, 200);
      const number = await page.getByTestId('receipt-number').innerText();
      await capture('queued');
      await click('Connection & sync');
      await click('Sync now');
      await expect.poll(() => replies.length).toBe(2);
      assert.deepEqual(replies[0], replies[1]);
      assert.equal(await stock(), before - 1);
      const sale = await db
        .collection('sales')
        .findOne({ _id: new ObjectId(replies[0].id), branch_id: branch._id });
      assert.deepEqual(
        sale.multi_payment,
        cashRows ? { Cash: 10.5 } : { Cash: 3, Card: 5.5, 'Bank Transfer': 2 }
      );
      assert.deepEqual(
        sale.mobile_tenders.map((r) => r.applied),
        [300, 400, 200, 150]
      );
      if (cashRows) {
        await page.getByRole('tab', { name: 'Receipts', exact: true }).click();
        await click('Find an older receipt');
        await page.getByRole('textbox').fill(number);
        await click('Find an older receipt');
        await click(number);
        await page.getByTestId('return-open').click({ timeout: 6000 });
        await page.getByTestId('return-qty-0').fill('1');
        await page.getByTestId('return-reason').fill('Wrong size');
        const originalPreview = page.waitForRequest(
          (r) => r.url().endsWith('/mobile/v1/returns/preview')
        );
        await page.getByTestId('return-preview').click();
        await expect(page.getByTestId('return-confirm')).toContainText('10.50');
        await capture('cash-rows-review');
        const previewRequest = await originalPreview;
        const auth = { authorization: await previewRequest.headerValue('authorization') };
        const selection = previewRequest.postDataJSON();
        const reviews = db.collection('mobile_return_reviews');
        const ready = await reviews.findOne({ journal: selection.journal, state: 'ready' });
        const bills = db.collection('sales');
        const key = { _id: sale._id };
        const lookup = (digital) => page.request.get(base + '/mobile/v1/receipts', {
          headers: auth,
          params: { q: number, multiple: '1', digital, cashRows: '1', cashRecovery: '1' },
        });
        const confirmAgain = () => page.request.post(base + '/mobile/v1/returns/confirm', {
          headers: auth, data: { review: String(ready._id) },
        });
        const openingLogs = await db.collection('stocklogs').countDocuments();
        for (const changed of [
          { multi_payment: { Card: 10.5 } },
          { multi_payment: { Cash: 9, Card: 1.5 } },
          { 'mobile_tenders.0.applied': 299 },
          { 'mobile_tenders.0.id': sale.mobile_tenders[1].id },
          { 'mobile_tenders.0.change': 1 },
          { 'mobile_tenders.0.received': 301 },
          { paid_amount: 10.49 },
          { sales_total: 10.49 },
        ]) {
          await bills.updateOne(key, { $set: changed });
          try {
            const changedBill = await bills.findOne(key);
            const list = await lookup('1');
            assert.equal(list.status(), 200);
            const [receipt] = (await list.json()).receipts;
            assert.equal(receipt.returnJournal, undefined);
            assert.equal(receipt.lines[0].returnKey, undefined);
            const stale = await page.request.post(base + '/mobile/v1/returns/preview', {
              headers: auth, data: selection,
            });
            assert.equal(stale.status(), 409, JSON.stringify(changed));
            assert.equal((await confirmAgain()).status(), 409);
            assert.deepEqual(await reviews.findOne({ _id: ready._id }), ready);
            assert.deepEqual(await bills.findOne(key), changedBill);
            assert.equal(await db.collection('stocklogs').countDocuments(), openingLogs);
            assert.equal(await stock(), before - 1);
          } finally {
            await bills.replaceOne(key, sale);
          }
        }
        await page.getByTestId('return-confirm').click();
        await expect(page.getByText(/Cash refund recorded/)).toBeVisible();
        await capture('cash-rows-return');
        const savedReview = await reviews.findOne({ _id: ready._id });
        assert.equal((await confirmAgain()).status(), 200);
        const posted = await bills.findOne(key);
        const logs = await db.collection('stocklogs').countDocuments();
        await bills.replaceOne(key, sale);
        try {
          const repeat = await page.request.post(base + '/mobile/v1/returns/preview', {
            headers: auth, data: selection,
          });
          assert.equal(repeat.status(), 409);
          for (const digital of ['0', '1']) {
            const list = await lookup(digital);
            assert.equal(list.status(), 200);
            const [held] = (await list.json()).receipts;
            assert.equal(held.refundReviewRequired, true);
            assert.equal(held.returnJournal, undefined);
            assert.equal(held.lines[0].returnKey, undefined);
          }
          assert.deepEqual(await bills.findOne(key), sale);
          assert.deepEqual(await reviews.findOne({ _id: savedReview._id }), savedReview);
          assert.equal(await stock(), before);
          assert.equal(await db.collection('stocklogs').countDocuments(), logs);
        } finally {
          await bills.replaceOne(key, posted);
        }
        assert.equal(await stock(), before);
        assert.equal(
          (await db.collection('sales').findOne({ _id: sale._id })).sale_process,
          'FullReturn'
        );
        return;
      }
      const { reportPaymentEntries } = require('../src/helpers/reportable-sales');
      const reported = await db
        .collection('sales')
        .aggregate([
          { $match: { branch_id: branch._id, billing_transaction_id: sale.billing_transaction_id } },
          { $project: { _id: 0, methods: reportPaymentEntries() } },
        ])
        .toArray();
      assert.deepEqual(reported, [
        {
          methods: [
            { k: 'Cash', v: 3 },
            { k: 'Card', v: 5.5 },
            { k: 'Bank Transfer', v: 2 },
          ],
        },
      ]);
      await capture('reconciled');
    } finally {
      await items.updateOne({ _id: item._id }, { $set: { selling_price: shelf.selling_price } });
      await browser.close();
      await methods.deleteMany({ _id: { $in: ids } });
      await branches.replaceOne(scope, old);
    }
  }
);

test(
  'cash plus UPI screen charges only the balance and clears confirmation on edits',
  { skip: process.env.MOBILE_SPLIT !== '1' },
  async () => {
    const { chromium, expect } = require(
      process.env.MOBILE_PLAYWRIGHT_PATH.replace(/playwright$/, '@playwright/test')
    );
    const browser = await chromium.launch({ headless: true });
    const scope = { _id: branch._id };
    const branches = db.collection('branches');
    const old = await branches.findOne(scope);
    // The offline journey changes this fixture from 10 to 12. Check the actual
    // pre-adjustment shelf price in both standalone and combined runs.
    const shelf = await db.collection('items').findOne({ _id: item._id });
    try {
      await branches.updateOne(scope, { $set: { enable_multi_payment: true } });
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      await page.goto(base.slice(0, -4));
      await page
        .getByRole('button', { name: 'Connect a local or Community shop', exact: true })
        .click();
      await page.getByTestId('manual-server').click();
      await page.getByTestId('server-input').fill(base);
      await page.getByTestId('choose-server-next').click();
      await page.getByRole('textbox', { name: 'Username', exact: true }).fill(user.username);
      await page.getByRole('textbox', { name: 'Password', exact: true }).fill('test-password');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByTestId('item-' + String(item._id)).click({ timeout: 10000 });
      await page.getByTestId('view-cart').click();
      if (process.env.MOBILE_PRICE === '1') {
        await page.getByLabel('Selling price · Tea', { exact: true }).click({ timeout: 6000 });
        await page.getByTestId('adjust-price').fill('9');
        await page.getByTestId('price-reason').fill('Shelf label');
        await page.getByTestId('save-price').click();
        await expect(page.getByTestId('take-payment')).toContainText('9.45');
        await page.screenshot({
          path: path.join(output, 'price-review.png'),
        });
      }
      await page.getByTestId('take-payment').click();
      await page.getByText(/UPI \/ Cash/).click({ timeout: 6000 });
      const cash = page.getByTestId('split-cash');
      await cash.fill('3');
      const confirm = page.getByLabel('I checked the merchant account');
      const record = page.getByRole('button', { name: 'Record staff-confirmed payment' });
      await expect(record).toBeDisabled();
      await page
        .getByRole('textbox', { name: 'Payment reference', exact: true })
        .fill('qa-only-reference');
      await confirm.click();
      await expect(record).toBeEnabled();
      await cash.fill('5');
      await expect(record).toBeDisabled();
      await page
        .getByRole('textbox', { name: 'Payment reference', exact: true })
        .fill('qa-only-reference');
      await confirm.click();
      await page.screenshot({
        path: path.join(output, 'split-review.png'),
      });
      await record.click();
      await expect(page.getByTestId('receipt-number')).toBeVisible();
      await page.screenshot({
        path: path.join(output, 'split-saved.png'),
      });
      const receipt = await page.getByTestId('receipt-number').innerText();
      const find = () =>
        db.collection('sales').findOne({ sales_description: 'Mobile POS ' + receipt });
      await expect.poll(find).toBeTruthy();
      const saved = await find();
      if (process.env.MOBILE_PRICE === '1') {
        assert.ok([10, 12].includes(shelf.selling_price));
        assert.equal(saved.discount, shelf.selling_price - 9);
        assert.equal(saved.sales_total, 9.45);
        assert.equal(saved.items[0].mobile_price_review.reason, 'Shelf label');
      }
      assert.equal(saved.multi_payment.Cash, 5);
      assert.equal(saved.multi_payment.Upi, Number((saved.sales_total - 5).toFixed(2)));
    } finally {
      await browser.close();
      await branches.updateOne(
        scope,
        old.enable_multi_payment === undefined
          ? { $unset: { enable_multi_payment: 1 } }
          : { $set: { enable_multi_payment: old.enable_multi_payment } }
      );
    }
  }
);

test('mobile price adjustment checks grant, reason and live cap before recalculating tax', async () => {
  const actor = {
    ...req,
    user: { ...req.user, access: { ...req.user.access, pos: { discount_max_percent: 10 } } },
  };
  const grant = await mobile.bootstrap(actor);
  const paid = sale({
    snapshotVersion: grant.shop.snapshotVersion,
    total: 1890,
    tax: 90,
    payment: { method: 'cash', received: 2000, change: 110 },
  });
  const line = paid.cart.lines[0];
  line.price = 900;
  line.adjustment = { original: 1000, reason: 'Shelf label correction' };
  const send = (user = actor.user) =>
    mobile.ingest({ ...actor, user, body: { sale: paid, idempotencyKey: paid.id } });
  await assert.rejects(
    send({ ...actor.user, access: { pos: { discount_max_percent: 5 } } }),
    /approval/
  );
  await assert.rejects(
    send({ ...actor.user, access: { pos_manager_approval: ['discount_apply'] } }),
    /approval/
  );
  line.adjustment.reason = '';
  await assert.rejects(send(), /approval/);
  line.adjustment.reason = 'Shelf label correction';
  const ack = await send();
  const doc = await db.collection('sales').findOne({ _id: new ObjectId(ack.serverId) });
  assert.equal(doc.sales_total, 18.9);
  assert.equal(doc.discount, 2);
  assert.equal(doc.items[0].mobile_price_review.reason, 'Shelf label correction');
  assert.equal((await send()).serverId, ack.serverId);
});

test('split exchange reconciles a delayed UPI response without a second submission', async () => {
  const branches = db.collection('branches');
  const key = { _id: branch._id };
  const old = await branches.findOne(key);
  try {
    await branches.updateOne(key, { $set: {
      enable_multi_payment: true,
      payment_gateway: {
        name: 'razorpay', status: 'true',
        key: 'rzp_test_' + crypto.randomBytes(8).toString('hex'),
        secret: crypto.randomBytes(10).toString('hex'),
      },
    } });
    const { shop } = await mobile.bootstrap(req);
    const draft = sale({
      receipt: 'provider-exchange',
      snapshotVersion: shop.snapshotVersion,
      payment: { method: 'split', cashAmount: 1000, upiAmount: 1100,
        status: 'awaiting-provider', gatewayId: shop.razorpay.id },
    });
    const qrCode = {
      create: async (input) => ({ ...input, id: 'qr_Exchange', status: 'active', image_url: 'https://rzp.io/i/sample' }),
      fetchAllPayments: async () => ({ items: [{ id: 'pay_Exchange', method: 'upi', amount: 1100,
        amount_refunded: 0, currency: 'INR', captured: true, status: 'captured' }] }),
    };
    const send = () => mobile.ingest({ ...req, body: { sale: draft, idempotencyKey: draft.id } },
      { collectUpi: true, razorpay: { qrCode } });
    assert.equal((await send()).status, 'waiting');
    const ack = await send();
    assert.equal(ack.payment.status, 'verified');
    const returns = require('../src/services/mobile-returns');
    const [receipt] = (await mobile.receipts({ ...req, query: { q: draft.receipt, split: '1', digital: '1' } })).receipts;
    assert.equal(receipt.canExchange, true);
    const review = await returns.preview({ ...req, body: {
      journal: receipt.returnJournal, count: 0, reason: 'Size', destination: 'original',
      selection: [{ key: receipt.lines[0].returnKey, quantity: 1, damaged: false }],
      replacement: { snapshotVersion: draft.snapshotVersion, lines: draft.cart.lines, total: draft.total, tax: draft.tax },
    } });
    const replies = [];
    let visible = false;
    const payments = {
      fetchMultipleRefund: async () => ({ items: visible ? replies : [] }),
      refund: async (id, payload) => {
        replies.push({ ...payload, payment_id: id, currency: 'INR', id: 'rfnd_Exchange', status: 'processed' });
        throw Error('Lost reply');
      },
    };
    const confirm = (extra = {}) => returns.confirm({ ...req, body: {
      review: review.review, destination: 'original', exchange: review.replacement.receipt,
    } }, { razorpay: { payments }, ...extra });
    const stock = async () => (await db.collection('items').findOne({ _id: item._id })).available_quantity;
    const opening = await stock();
    const reviews = db.collection('mobile_return_reviews');
    const active = { _id: new ObjectId(review.review), state: 'exchanging' };
    const successor = { leaseId: crypto.randomUUID(), lease: new Date(Date.now() + 60000) };
    const originalJournal = db.collection('mobile_sales');
    const sourceKey = { _id: receipt.returnJournal };
    const source = await originalJournal.findOne(sourceKey);
    try {
      await assert.rejects(confirm({
        async afterReturn() {
          await originalJournal.updateOne(sourceKey, { $set: { 'ack.payment.reference': 'pay_Changed' } });
        },
      }), { status: 409 });
      assert.equal(await originalJournal.countDocuments({ exchangeFor: draft.receipt }), 0);
      assert.equal(await stock(), opening + 1);
      assert.ok(await reviews.findOne(active));
      assert.equal(replies.length, 0);
    } finally {
      await originalJournal.replaceOne(sourceKey, source);
    }
    // A replacement may finish after the original worker has lost its lease.
    // Only the new worker may advance the review and release its reservation.
    await assert.rejects(confirm({
      async afterEffects() {
        assert.equal((await reviews.updateOne(active, { $set: successor })).modifiedCount, 1);
      },
    }), { status: 409 });
    assert.equal(replies.length, 0);
    assert.ok(await reviews.findOne({ ...active, ...successor }));
    await assert.rejects(confirm(), { status: 409 });
    assert.equal(await stock(), opening - 1);
    const moved = await db.collection('stocklogs').countDocuments();
    await reviews.updateOne({ ...active, ...successor }, { $set: { lease: new Date(0) } });
    const rejectRetarget = async () => {
      const current = await reviews.findOne({ _id: active._id });
      for (const destination of [undefined, 'cash', 'other']) {
        await assert.rejects(
          returns.confirm(
            { ...req, body: { review: review.review, exchange: review.replacement.receipt, destination } },
            { razorpay: { payments } }
          ),
          { status: 409 }
        );
        assert.deepEqual(await reviews.findOne({ _id: active._id }), current);
      }
    };
    await rejectRetarget();
    assert.equal(replies.length, 0);
    const handsets = db.collection('handsets');
    const phone = await handsets.findOne({
      device_id: req.handsetDevice,
      user_id: String(user._id),
      branch_id: String(branch._id),
    });
    assert.ok(phone);
    try {
      await handsets.updateOne({ _id: phone._id }, { $set: { revoked: true } });
      await assert.rejects(confirm(), { status: 403 });
      assert.ok(await reviews.findOne(active));
      assert.equal(replies.length, 0);
      assert.equal(await db.collection('stocklogs').countDocuments(), moved);
    } finally {
      await handsets.replaceOne({ _id: phone._id }, phone);
    }
    const journals = db.collection('mobile_sales');
    const replacement = await journals.findOne({ exchangeFor: draft.receipt });
    const replacementKey = { _id: replacement._id };
    const invoices = db.collection('sales');
    const invoiceKey = { _id: replacement.serverId };
    const invoice = await invoices.findOne(invoiceKey);
    for (const [collection, target, original, patch] of [
      [journals, replacementKey, replacement, { exchangeReturn: 'RFS' + new ObjectId() }],
      [journals, replacementKey, replacement, { exchangeFor: 'Other receipt' }],
      [invoices, invoiceKey, invoice, { paid_amount: invoice.paid_amount + 1 }],
      [invoices, invoiceKey, invoice, { payment_correction_pending: true }],
    ]) {
      await collection.updateOne(target, { $set: patch });
      await assert.rejects(confirm(), { status: 409 });
      assert.ok(await reviews.findOne(active));
      assert.equal(replies.length, 0);
      assert.equal(await stock(), opening - 1);
      assert.equal(await db.collection('stocklogs').countDocuments(), moved);
      await collection.replaceOne(target, original);
    }
    assert.equal((await confirm()).status, 'pending');
    assert.equal(await db.collection('stocklogs').countDocuments(), moved);
    assert.equal(replies.length, 1);
    const after = await stock();
    assert.equal(after, opening - 1);
    const logs = await db.collection('stocklogs').countDocuments();
    const bills = await db.collection('sales').countDocuments();
    const hidden = await Promise.all([confirm(), confirm()]);
    assert.deepEqual(hidden.map((result) => result.status), ['pending', 'pending']);
    assert.equal(replies.length, 1);
    await rejectRetarget();
    const pending = await reviews.findOne({ _id: active._id });
    try {
      const late = await confirm({ razorpay: { payments: {
        async fetchMultipleRefund() {
          await handsets.updateOne({ _id: phone._id }, { $set: { revoked: true } });
          return { items: replies };
        },
      } } });
      assert.equal(late.status, 'pending');
      assert.deepEqual(await reviews.findOne({ _id: active._id }), pending);
    } finally {
      await handsets.replaceOne({ _id: phone._id }, phone);
    }
    visible = true;
    const settled = await confirm();
    assert.equal(settled.status, 'processed');
    assert.equal(settled.reference, 'rfnd_Exchange');
    await rejectRetarget();
    assert.deepEqual(await confirm(), settled);
    assert.equal(await stock(), after);
    assert.equal(await db.collection('stocklogs').countDocuments(), logs);
    assert.equal(await db.collection('sales').countDocuments(), bills);
    assert.equal(replies.length, 1);
  } finally {
    await branches.replaceOne(key, old);
  }
});

test('Razorpay binds one QR to the validated sale and books only a captured INR UPI payment', async () => {
  const branches = db.collection('branches'),
    scope = { _id: branch._id },
    old = await branches.findOne(scope);
  try {
    const payment_gateway = {
      name: 'razorpay',
      status: 'true',
      key: 'rzp_test_' + crypto.randomBytes(8).toString('hex'),
      secret: crypto.randomBytes(10).toString('hex'),
    };
    await branches.updateOne(scope, { $set: { payment_gateway, enable_multi_payment: true } });
    const { shop } = await mobile.bootstrap(req);
    assert.equal(shop.razorpay.test, true);
    assert.ok(!JSON.stringify(shop).includes(payment_gateway.secret));
    const draft = sale({
      receipt: 'provider-qr',
      snapshotVersion: shop.snapshotVersion,
      payment: {
        method: 'split',
        cashAmount: 1000,
        upiAmount: 1100,
        status: 'awaiting-provider',
        gatewayId: shop.razorpay.id,
      },
    });
    let creates = 0,
      items = [];
    const qrCode = {
      create: async (input) => {
        creates++;
        assert.equal(input.payment_amount, 1100);
        assert.equal(input.usage, 'single_use');
        return {
          ...input,
          id: 'qr_Sample1',
          status: 'active',
          image_url: 'https://rzp.io/i/sample',
        };
      },
      fetchAllPayments: async (qr) => {
        assert.equal(qr, 'qr_Sample1');
        return { items };
      },
    };
    const send = (s = draft, extra = {}) =>
      mobile.ingest(
        { ...req, body: { sale: s, idempotencyKey: s.id } },
        { collectUpi: true, razorpay: { qrCode }, ...extra }
      );
    await assert.rejects(send(draft, { collectUpi: false }), /endpoint/);
    await assert.rejects(
      send({ ...draft, payment: { ...draft.payment, reference: 'pay_fake' } }),
      /gateway/
    );
    assert.equal((await send()).status, 'waiting');
    assert.equal((await send()).status, 'waiting');
    await assert.rejects(send({ ...draft, receipt: 'changed' }), /different data/);
    const payment = {
      id: 'pay_Sample1',
      method: 'upi',
      amount: 1100,
      amount_refunded: 0,
      currency: 'INR',
      captured: true,
      status: 'captured',
    };
    for (const mismatch of [
      { amount: 2100 },
      { method: 'card' },
      { currency: 'USD' },
      { amount_refunded: 1 },
    ]) {
      items = [{ ...payment, ...mismatch }];
      await assert.rejects(send(), /needs review/);
    }
    items = [{ ...payment, status: 'authorized', captured: false }];
    assert.equal((await send()).status, 'checking');
    const journal = db.collection('mobile_sales');
    const row = await journal.findOne({ 'sale.id': draft.id });
    assert.equal(row.state, 'awaiting-upi');
    assert.equal(await db.collection('sales').countDocuments({ _id: row.serverId }), 0);
    items = [payment];
    const ack = await send();
    assert.equal(ack.payment.reference, payment.id);
    assert.equal(ack.payment.status, 'verified');
    assert.equal((await send()).serverId, ack.serverId);
    assert.equal(creates, 1);
    const stored = await db.collection('sales').findOne({ _id: row.serverId });
    assert.equal(stored.payment_description, 'Razorpay UPI: pay_Sample1');
    const returns = require('../src/services/mobile-returns');
    const lookup = async () =>
      (await mobile.receipts({ ...req, query: { q: draft.receipt, split: '1', digital: '1' } }))
        .receipts[0];
    const receipt = await lookup();
    assert.equal(receipt.verifiedUpi, payment.id);
    assert.ok(receipt.returnJournal);
    const body = {
      journal: receipt.returnJournal,
      count: 0,
      reason: 'Wrong size',
      destination: 'original',
      selection: [{ key: receipt.lines[0].returnKey, quantity: 1, damaged: false }],
    };
    const first = await returns.preview({ ...req, body });
    assert.equal(first.digital, 1050);
    assert.equal(first.cash, 0);
    const refunds = [];
    let attempts = 0;
    const payments = {
      fetchMultipleRefund: async () => ({ items: refunds }),
      refund: async (id, payload) => {
        assert.equal(id, payment.id);
        attempts++;
        const refund = {
          ...payload,
          payment_id: id,
          currency: 'INR',
          id: 'rfnd_Test' + attempts,
          status: 'processed',
        };
        refunds.push(refund);
        if (attempts === 1) throw Error('Lost response');
        return refund;
      },
    };
    const confirm = (review) =>
      returns.confirm(
        { ...req, body: { review, destination: 'original' } },
        { razorpay: { payments } }
      );
    const source = await journal.findOne({ _id: row._id });
    for (const change of [
      { 'sale.payment.reference': 'pay_Changed' },
      { 'sale.payment.upiAmount': 1099, 'sale.payment.cashAmount': 1001 },
      { 'sale.total': 2101 },
      { 'sale.payment.status': 'manual' },
      { 'sale.currency': 'USD' },
      { 'sale.payment.gatewayId': 'wrong' },
      { 'ack.payment.reference': 'pay_Other' },
      { 'ack.payment.upiAmount': 1099, 'ack.payment.cashAmount': 1001 },
    ]) {
      try {
        await journal.updateOne({ _id: row._id }, { $set: change });
        await assert.rejects(confirm(first.review), { status: 409 });
        assert.equal(attempts, 0);
        assert.deepEqual(await db.collection('sales').findOne({ _id: row.serverId }), stored);
        assert.equal(
          (await db.collection('mobile_return_reviews').findOne({ journal: row._id })).state,
          'ready'
        );
      } finally {
        await journal.replaceOne({ _id: row._id }, source);
      }
    }
    // Race a status request between the durable transition and first lookup.
    const digital = require('../src/services/mobile-digital-refunds');
    const originalSettle = digital.settle;
    let observed;
    let lookups = 0;
    const list = payments.fetchMultipleRefund;
    payments.fetchMultipleRefund = async () => {
      lookups++;
      return list();
    };
    digital.settle = async (...args) => {
      if (args[3]) observed = await confirm(first.review);
      return originalSettle(...args);
    };
    try {
      assert.equal((await confirm(first.review)).status, 'pending');
    } finally {
      digital.settle = originalSettle;
      payments.fetchMultipleRefund = list;
    }
    assert.equal(observed.status, 'pending');
    assert.equal(lookups, 1);
    assert.equal(attempts, 1);
    assert.equal((await lookup()).pendingRefund.review, first.review);
    // A provider acknowledgement alone cannot settle a changed source sale.
    try {
      await journal.updateOne({ _id: row._id }, { $set: { 'sale.payment.reference': 'pay_Changed' } });
      assert.equal((await confirm(first.review)).status, 'pending');
      assert.equal(attempts, 1);
    } finally {
      await journal.replaceOne({ _id: row._id }, source);
    }
    const settled = await confirm(first.review);
    assert.equal(settled.status, 'processed');
    assert.equal(settled.reference, 'rfnd_Test1');
    assert.deepEqual(await confirm(first.review), settled);
    assert.equal(attempts, 1);
    const reviews = db.collection('mobile_return_reviews');
    const prior = await reviews.findOne({ journal: row._id, state: 'complete' });
    for (const change of [
      { 'transfer.digital': 1049, 'outcome.digital': 1049, 'transfer.cash': 1, 'outcome.cash': 1 },
      { 'transfer.paymentId': 'pay_Wrong' },
      { 'outcome.reference': 'rfnd_Another' },
      { 'outcome.amount': 1049 },
      { 'transfer.upi': 1099 },
      { branchId: new ObjectId() },
    ]) {
      try {
        await reviews.updateOne({ _id: prior._id }, { $set: change });
        await assert.rejects(confirm(first.review), { status: change.branchId ? 404 : 409 });
        await assert.rejects(returns.preview({ ...req, body: { ...body, count: 1 } }), {
          status: 409,
        });
        assert.equal(attempts, 1);
        assert.equal(await reviews.countDocuments({ journal: row._id }), 1);
      } finally {
        await reviews.replaceOne({ _id: prior._id }, prior);
      }
    }
    // Older releases persisted just the provider identity and allocation.
    const compact = ({ paymentId, gatewayId, digital, cash }) => ({
      paymentId, gatewayId, digital, cash,
    });
    const priorKey = { _id: prior._id };
    await reviews.updateOne(priorKey, { $unset: { 'transfer.paid': '' } });
    await assert.rejects(confirm(first.review), { status: 409 });
    await reviews.updateOne(priorKey, { $set: { transfer: compact(prior.transfer) } });
    assert.deepEqual(await confirm(first.review), settled);
    const second = await returns.preview({ ...req, body: { ...body, count: 1 } });
    assert.equal(second.digital, 50);
    assert.equal(second.cash, 1000);
    // A list can lag behind an accepted refund. Keep both SDK and direct
    // requests on the same local adapter and lose the first POST response.
    const axios = require('axios');
    assert.equal(
      require.resolve('axios'),
      require.resolve('axios', { paths: [require.resolve('razorpay')] })
    );
    const adapter = axios.defaults.adapter;
    const requests = [];
    const accepted = new Map();
    let visible = false;
    const original = await reviews.findOne({ _id: new ObjectId(first.review) });
    const retry = () =>
      returns.confirm({ ...req, body: { review: second.review, destination: 'original' } });
    try {
      axios.defaults.adapter = async (config) => {
        if (config.method === 'get') {
          const result = [...accepted.values()][0];
          if (result && config.url.endsWith('/payments/' + payment.id + '/refunds/' + result.id)) {
            if (!visible) throw Error('Provider unreachable');
            return { data: result };
          }
          return { data: { items: visible ? [...accepted.values()] : [] } };
        }
        const key = config.headers.get('X-Refund-Idempotency');
        const payload = JSON.parse(config.data);
        requests.push({ key, payload, url: config.url });
        const identity = key || String(requests.length);
        if (!accepted.has(identity))
          accepted.set(identity, {
            ...payload,
            payment_id: payment.id,
            currency: 'INR',
            id: 'rfnd_Transport' + requests.length,
            status: 'processed',
          });
        if (requests.length === 1) throw Error('Lost provider reply');
        return { data: accepted.get(identity) };
      };
      assert.equal((await retry()).status, 'pending');
      const pending = await reviews.findOne({ _id: new ObjectId(second.review) });
      assert.deepEqual(await confirm(first.review), settled);
      assert.equal((await retry()).status, 'pending');
      assert.equal(requests.length, 1);
      assert.ok(pending.submittedAt instanceof Date);
      const settle = require('../src/services/mobile-digital-refunds').settle;
      const reopened = await lookup();
      assert.equal(reopened.pendingRefund.status, 'pending');
      assert.equal(reopened.pendingRefund.digital, 50);
      assert.equal(reopened.pendingRefund.reference, undefined);
      assert.equal(reopened.pendingRefund.returnId, undefined);
      assert.equal(reopened.returnJournal, undefined);
      assert.equal(reopened.pendingRefund.refundKey, undefined);
      assert.equal(reopened.cashReturnAllocations, undefined);
      assert.deepEqual(reopened.processedRefunds, [
        { returnId: settled.returnId, reference: settled.reference, digital: 1050 },
      ]);
      const key = { _id: pending._id };
      const posted = accepted.get(pending.refundKey);
      const full = Array.from({ length: 100 }, (_, i) => ({
        ...posted,
        receipt: 'other_' + i,
        id: 'rfnd_Other' + i,
      }));
      const checkProvider = (fetchMultipleRefund) =>
        settle(req, pending, { razorpay: { payments: { fetchMultipleRefund } } });
      const pages = [];
      const duplicate = await checkProvider(async (id, { skip, count }) => {
        pages.push([id, skip, count]);
        return { items: skip ? [{ ...posted, id: 'rfnd_Other' }] : [posted, ...full.slice(1)] };
      });
      assert.equal(duplicate.status, 'review');
      assert.deepEqual(pages, [[payment.id, 0, 100], [payment.id, 100, 100]]);
      assert.deepEqual(await reviews.findOne(key), pending);
      const reused = await checkProvider(async () => ({ items: [{ ...posted, id: original.refundId }] }));
      assert.equal(reused.status, 'pending');
      assert.deepEqual(await reviews.findOne(key), pending);
      const handoff = { leaseId: crypto.randomUUID(), lease: new Date(Date.now() + 60000) };
      const delayed = await checkProvider(async () => {
        await reviews.updateOne(key, { $set: handoff });
        return { items: [posted] };
      });
      assert.equal(delayed.status, 'pending');
      assert.deepEqual(await reviews.findOne(key), { ...pending, ...handoff });
      await reviews.replaceOne(key, pending);
      // Neither a crash before the first POST nor an old keyed review proves
      // that the provider received nothing. Both can only be looked up.
      const older = { ...pending };
      delete older.submittedAt;
      const reservation = digital.settlementLease();
      const legacyOwner = { ...older, transfer: compact(older.transfer), ...reservation };
      await reviews.replaceOne(key, legacyOwner);
      let unwanted = 0;
      const noRecord = {
        fetchMultipleRefund: async () => ({ items: [] }),
        refund: async () => { unwanted++; },
      };
      const held = await settle(req, legacyOwner, { razorpay: { payments: noRecord } }, reservation);
      assert.equal(held.status, 'pending');
      assert.equal(unwanted, 0);
      assert.equal((await reviews.findOne(key)).submittedAt, undefined);
      const unkeyed = { ...older, transfer: compact(older.transfer) };
      delete unkeyed.refundKey;
      await reviews.replaceOne(key, unkeyed);
      assert.equal((await settle(req, unkeyed)).status, 'review');
      assert.deepEqual(await reviews.findOne(key), unkeyed);
      const lookupOnlyLegacy = { fetchMultipleRefund: async () => ({ items: [posted] }) };
      assert.equal(
        (await settle(req, unkeyed, { razorpay: { payments: lookupOnlyLegacy } })).status,
        'processed'
      );
      assert.equal(requests.length, 1);
      await reviews.replaceOne(key, older);
      assert.equal((await retry()).status, 'pending');
      assert.deepEqual(await reviews.findOne(key), older);
      await reviews.replaceOne(key, pending);
      assert.equal(requests.length, 1);
      visible = true;
      posted.status = 'failed';
      const failed = await retry();
      assert.equal(failed.status, 'review');
      assert.equal(failed.providerFailed, true);
      const disputed = await lookup();
      assert.equal(disputed.pendingRefund.status, 'review');
      assert.equal(disputed.pendingRefund.providerFailed, true);
      assert.equal(disputed.pendingRefund.reference, undefined);
      assert.equal(disputed.returnJournal, undefined);
      assert.equal(disputed.cashReturnAllocations, undefined);
      assert.deepEqual(disputed.processedRefunds, reopened.processedRefunds);
      const failedReview = await reviews.findOne(key);
      assert.equal(failedReview.state, 'settling');
      assert.equal(failedReview.refundId, posted.id);
      try {
        await reviews.updateOne(key, { $unset: { refundId: '' } });
        const missingProof = await lookup();
        assert.equal(missingProof.refundReviewRequired, true);
        assert.equal(missingProof.pendingRefund, undefined);
        assert.equal(missingProof.returnJournal, undefined);
      } finally {
        await reviews.replaceOne(key, failedReview);
      }
      visible = false;
      assert.deepEqual(await retry(), failed);
      visible = true;
      posted.status = 'processed';
      posted.amount++;
      assert.deepEqual(await retry(), failed);
      assert.deepEqual(await lookup(), disputed);
      posted.amount--;
      assert.equal(requests.length, 1);
      const recovered = await retry();
      assert.equal(Object.hasOwn(recovered, 'providerFailed'), false);
      assert.equal(requests.length, 1);
      assert.equal(accepted.size, 1);
      assert.equal(recovered.reference, 'rfnd_Transport1');
      assert.equal(recovered.status, 'processed');
      assert.equal(recovered.cash, 1000);
      const shown = await lookup();
      assert.equal(shown.pendingRefund, undefined);
      assert.deepEqual(shown.processedRefunds, [
        { returnId: settled.returnId, reference: settled.reference, digital: 1050 },
        { returnId: recovered.returnId, reference: recovered.reference, digital: 50 },
      ]);
      assert.deepEqual(shown.cashReturnAllocations, [{ returnId: recovered.returnId, cash: 1000 }]);
      assert.deepEqual(await lookup(), shown);
      const bills = db.collection('sales');
      const billKey = { _id: row.serverId };
      const finalBill = await bills.findOne(billKey);
      try {
        for (const change of [
          { 'return_refund_transactions.0.amount': 0.01 },
          { return_refund_transactions: [], items_return: [] },
          { payment_correction_pending: true },
          { refund_reconciliation_pending: { return_id: settled.returnId } },
        ]) {
          await bills.updateOne(billKey, { $set: change });
          const suspect = await lookup();
          assert.equal(suspect.processedRefunds, undefined);
          assert.equal(suspect.cashReturnAllocations, undefined);
          assert.equal(suspect.refundReviewRequired, true);
          assert.equal(suspect.returnJournal, undefined);
          await bills.replaceOne(billKey, finalBill);
        }
      } finally {
        await bills.replaceOne(billKey, finalBill);
      }
      assert.deepEqual(await lookup(), shown);
      assert.equal(
        requests[0].url,
        'https://api.razorpay.com/v1/payments/' + payment.id + '/refund'
      );
      assert.match(requests[0].key, /^[0-9a-f-]{36}$/);
      assert.equal(requests[0].key, pending.refundKey);
      assert.notEqual(pending.refundKey, original.refundKey);
      visible = false;
      assert.equal(requests[0].payload.amount, 50);
      assert.equal(refunds[0].amount + requests[0].payload.amount, 1100);
      assert.deepEqual(await retry(), recovered);
      assert.equal(requests.length, 1);

      // A copied review lacks its own posted return even with a matching provider receipt.
      const legacy = { ...pending, _id: new ObjectId() };
      delete legacy.refundKey;
      await reviews.insertOne(legacy);
      assert.equal((await settle(req, legacy)).status, 'pending');
      assert.equal(requests.length, 1);
      const prior = { ...accepted.get(pending.refundKey), receipt: 'mobile_' + legacy._id };
      const lookupOnly = { fetchMultipleRefund: async () => ({ items: [prior] }) };
      assert.equal(
        (await settle(req, legacy, { razorpay: { payments: lookupOnly } })).status,
        'pending'
      );
      await reviews.deleteOne({ _id: legacy._id });
    } finally {
      axios.defaults.adapter = adapter;
    }
    const delayed = { ...draft, id: crypto.randomUUID() };
    assert.equal((await send(delayed, { cancel: true })).status, 'cancelled');
    assert.equal((await send(delayed)).status, 'cancelled');
    assert.equal(creates, 1);
    items = [];
    const cancelled = { ...draft, id: crypto.randomUUID() };
    assert.equal((await send(cancelled)).status, 'waiting');
    qrCode.fetch = async (id) => ({ id, status: 'active' });
    qrCode.close = async (id) => ({
      id,
      status: 'closed',
      payments_count_received: 0,
      payments_amount_received: 0,
      close_reason: 'on_demand',
    });
    assert.equal((await send(cancelled, { cancel: true })).status, 'cancelled');
    assert.equal((await send(cancelled)).status, 'cancelled');
    assert.equal(creates, 2);
    assert.deepEqual(stored.multi_payment, { Cash: 10, Upi: 11 });
  } finally {
    await branches.replaceOne(scope, old);
  }
});

test('restricted cashier needs a different active branch manager for the exact price and refund', async () => {
  const approvals = require('../src/services/mobile-approvals');
  const returns = require('../src/services/mobile-returns');
  const pin = String(crypto.randomInt(100000, 999999));
  const manager = {
    _id: new ObjectId(),
    activate: true,
    license: branch.license,
    branch_id: new ObjectId(),
    usertype: 'manager',
    username: 'Mobile approval QA',
    manager_pin: await require('bcryptjs').hash(pin, 4),
  };
  const users = db.collection('users');
  const actor = {
    ...req,
    user: {
      ...req.user,
      usertype: 'staff',
      access: {
        sales: { write: true, read: true },
        pos: { discount_apply: true, discount_max_percent: 5 },
        pos_manager_approval: ['price_override', 'refund'],
      },
    },
  };
  await users.insertOne(manager);
  try {
    const { shop } = await mobile.bootstrap(actor);
    assert.equal(shop.permissions.priceOverride, false);
    assert.equal(shop.permissions.managerPrice, true);
    const paid = sale({
      receipt: 'manager-qa',
      snapshotVersion: shop.snapshotVersion,
      total: 1890,
      tax: 90,
      payment: { method: 'cash', received: 2000, change: 110 },
    });
    paid.cart.id = paid.id;
    const line = paid.cart.lines[0];
    line.price = 900;
    line.snapshotVersion = shop.snapshotVersion;
    line.adjustment = { original: 1000, reason: 'Shelf label' };
    const approve = (managerPin) =>
      approvals.approvePrice({ ...actor, body: { cartId: paid.id, line, managerPin } });
    const submit = () => mobile.ingest({ ...actor, body: { sale: paid, idempotencyKey: paid.id } });
    await assert.rejects(submit(), /approval/);
    await assert.rejects(approve(pin), /denied/);
    await users.updateOne({ _id: manager._id }, { $set: { branch_id: branch._id } });
    await assert.rejects(approve('0000'), /denied/);
    const ticket = await approve(pin);
    line.adjustment.approval = ticket.approval;
    line.adjustment.reason = 'Wrong reason';
    await assert.rejects(submit(), /approval/);
    line.adjustment.reason = 'Shelf label';
    const ack = await submit();
    assert.ok(ack.serverId);
    const [receipt] = (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts;
    const quote = await returns.preview({
      ...actor,
      body: {
        journal: receipt.returnJournal,
        count: 0,
        reason: 'Exchange size',
        selection: [{ key: receipt.lines[0].returnKey, quantity: 1, damaged: false }],
      },
    });
    assert.equal(quote.managerRequired, true);
    const confirm = (managerPin) =>
      returns.confirm({ ...actor, body: { review: quote.review, managerPin } });
    await assert.rejects(confirm(), /PIN/);
    await assert.rejects(confirm('0000'), /denied/);
    const outcome = await confirm(pin);
    assert.equal(outcome.amount, quote.amount);
    assert.deepEqual(await confirm(), outcome);
    assert.equal(
      await db.collection('audit_log').countDocuments({ approved_by_user_id: manager._id }),
      2
    );
  } finally {
    await users.deleteOne({ _id: manager._id });
  }
});

test(
  'manager PIN authorises only reviewed handset price and return, without persisting credentials',
  { skip: process.env.MOBILE_MANAGER !== '1', timeout: 105000 },
  async () => {
    const { chromium, expect } = require(
      process.env.MOBILE_PLAYWRIGHT_PATH.replace(/playwright$/, '@playwright/test')
    );
    const browser = await chromium.launch({ headless: true });
    const users = db.collection('users');
    const pin = String(crypto.randomInt(100000, 999999));
    const managerId = new ObjectId();
    const cashierId = new ObjectId();
    try {
      await users.insertOne({
        _id: managerId,
        license: branch.license,
        activate: true,
        branch_id: branch._id,
        usertype: 'manager',
        username: 'approver',
        manager_pin: await require('bcryptjs').hash(pin, 4),
      });
      await users.insertOne({
        ...user,
        _id: cashierId,
        username: 'restricted',
        email: 'restricted@example.test',
        usertype: 'staff',
        access: {
          sales: { read: true, write: true },
          pos: { discount_apply: true },
          pos_manager_approval: ['price_override', 'refund'],
        },
      });
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
      page.setDefaultTimeout(10000);
      await page.goto(base.slice(0, -4));
      await page
        .getByRole('button', { name: 'Connect a local or Community shop', exact: true })
        .click();
      await page.getByTestId('manual-server').click();
      await page.getByTestId('server-input').fill(base);
      await page.getByTestId('choose-server-next').click();
      await page.getByRole('textbox', { name: 'Username', exact: true }).fill('restricted');
      await page.getByRole('textbox', { name: 'Password', exact: true }).fill('test-password');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      await page.getByTestId('item-' + String(item._id)).click();
      await page.getByTestId('view-cart').click();
      await page.getByLabel('Selling price · Tea', { exact: true }).click();
      await page.getByTestId('adjust-price').fill('9');
      await page.getByTestId('price-reason').fill('Shelf label');
      await expect(page.getByTestId('save-price')).toBeDisabled();
      await page.screenshot({ path: path.join(output, 'manager-price.png') });
      await page.getByTestId('price-pin').fill(pin);
      await page.getByTestId('save-price').click();
      await expect(page.getByTestId('take-payment')).toContainText('9.45');
      await page.getByTestId('take-payment').click();
      await page.getByRole('button', { name: /^Cash ·/ }).click();
      await page.getByTestId('finish-cash').click();
      const receiptNumber = await page.getByTestId('receipt-number').innerText();
      await expect
        .poll(
          async () =>
            db.collection('mobile_sales').countDocuments({ userId: cashierId, state: 'complete' }),
          { timeout: 30000 }
        )
        .toBe(1);
      const entry = await db.collection('mobile_sales').findOne({ userId: cashierId });
      assert.ok(!JSON.stringify(entry).includes('managerPin'));
      await page.getByRole('tab', { name: 'Receipts', exact: true }).click();
      await page.getByText('Find an older receipt', { exact: true }).click();
      await page.getByRole('textbox').fill(receiptNumber);
      await page.getByRole('button', { name: 'Find an older receipt', exact: true }).click();
      await page.getByRole('button', { name: receiptNumber, exact: true }).click();
      await page.getByTestId('return-open').click();
      await page.getByTestId('return-qty-0').fill('1');
      await page.getByTestId('return-reason').fill('Wrong size');
      await page.getByTestId('return-preview').click();
      await expect(page.getByTestId('return-confirm')).toBeDisabled();
      await page.screenshot({ path: path.join(output, 'manager-refund.png') });
      await page.getByTestId('refund-pin').fill(pin);
      await page.getByTestId('return-confirm').click();
      await expect(page.getByText(/Cash refund recorded/)).toBeVisible();
      await page.screenshot({
        path: path.join(output, 'manager-refund-saved.png'),
      });
    } finally {
      await browser.close();
      await users.deleteMany({ _id: { $in: [cashierId, managerId] } });
    }
  }
);

test('variant SKU and required modifiers preserve branch pricing, stock and distinct return lines', async () => {
  const set = new ObjectId(),
    group = new ObjectId();
  const small = {
    ...item,
    _id: new ObjectId(),
    name: 'Tea Small',
    plu_code: '41',
    variant_group_id: group,
    variant_axis: 'Size',
    variant_value: 'Small',
    variant_parent_name: 'Tea',
    modifier_group_ids: [set],
    tax: 0,
    available_quantity: 11,
  };
  const large = {
    ...small,
    _id: new ObjectId(),
    name: 'Tea Large',
    plu_code: '42',
    variant_value: 'Large',
    selling_price: 15,
  };
  const scope = { branch_id: branch._id, license: branch.license };
  await db.collection('items').insertMany([small, large]);
  await db.collection('modifier_groups').insertOne({
    ...scope,
    _id: set,
    name: 'Milk',
    min: 1,
    max: 1,
    options: [
      { name: 'Regular', price_delta: 0 },
      { name: 'Oat', price_delta: 2 },
    ],
  });
  try {
    const { shop, items } = await mobile.bootstrap({ ...req, query: { options: '1' } });
    const sku = items.find((i) => i.id === String(large._id));
    assert.equal(sku.variant.ids.length, 2);
    assert.equal(sku.groups[0].choices[1].delta, 200);
    assert.equal(
      (await mobile.bootstrap(req)).items.find((i) => i.id === sku.id).requiresConfiguration,
      true
    );
    const draft = sale({
      snapshotVersion: shop.snapshotVersion,
      receipt: 'options-qa',
      total: 3200,
      tax: 0,
      payment: { method: 'cash', received: 3200, change: 0 },
    });
    const line = {
      ...draft.cart.lines[0],
      itemId: sku.id,
      quantity: 1,
      price: 1700,
      taxBps: 0,
      name: 'Tea Large',
      picks: [[1]],
    };
    draft.cart.lines = [line, { ...line, id: crypto.randomUUID(), price: 1500, picks: [[0]] }];
    const send = () => mobile.ingest({ ...req, body: { sale: draft, idempotencyKey: draft.id } });
    for (const invalid of [[[]], [[1, 1]], [[2]], [[0]]]) {
      line.picks = invalid;
      await assert.rejects(send(), /option/);
    }
    line.picks = [[1]];
    const ack = await send();
    const saved = await db.collection('sales').findOne({ _id: new ObjectId(ack.serverId) });
    assert.equal(saved.items[0].modifiers[0].name, 'Oat');
    assert.equal(saved.items[0].line_id, line.id);
    assert.equal((await db.collection('items').findOne({ _id: large._id })).available_quantity, 9);
    const [receipt] = (await mobile.receipts({ ...req, query: { q: draft.receipt } })).receipts;
    const quote = await require('../src/services/mobile-returns').preview({
      ...req,
      body: {
        journal: receipt.returnJournal,
        count: 0,
        reason: 'Wrong milk',
        selection: [{ key: receipt.lines[0].returnKey, quantity: 1, damaged: false }],
      },
    });
    assert.equal(quote.amount, 1700);
    assert.equal(quote.items[0].returnKey, line.id);
    await require('../src/services/mobile-returns').confirm({
      ...req,
      body: { review: quote.review },
    });
    const [afterReturn] = (await mobile.receipts({ ...req, query: { q: draft.receipt } })).receipts;
    assert.equal(afterReturn.lines[0].returnableQuantity, 0);
    assert.equal(afterReturn.lines[0].returnKey, undefined);
    assert.equal(afterReturn.lines[1].returnableQuantity, 1);
    assert.equal(afterReturn.lines[1].returnKey, draft.cart.lines[1].id);
    const second = await require('../src/services/mobile-returns').preview({
      ...req,
      body: {
        journal: afterReturn.returnJournal,
        count: 1,
        reason: 'Check remaining modifier',
        selection: [{ key: afterReturn.lines[1].returnKey, quantity: 1, damaged: false }],
      },
    });
    assert.equal(second.items[0].returnKey, draft.cart.lines[1].id);
    assert.equal(second.amount, 1500);
    assert.equal((await db.collection('items').findOne({ _id: large._id })).available_quantity, 10);
    if (process.env.MOBILE_CHOICES === '1') {
      const { chromium, expect } = require(
        process.env.MOBILE_PLAYWRIGHT_PATH.replace(/playwright$/, '@playwright/test')
      );
      const browser = await chromium.launch({ headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        page.setDefaultTimeout(10000);
        await page.goto(base.slice(0, -4));
        await page
          .getByRole('button', { name: 'Connect a local or Community shop', exact: true })
          .click();
        await page.getByTestId('manual-server').click();
        await page.getByTestId('server-input').fill(base);
        await page.getByTestId('choose-server-next').click();
        await page.getByRole('textbox', { name: 'Username', exact: true }).fill(user.username);
        await page.getByRole('textbox', { name: 'Password', exact: true }).fill('test-password');
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.getByTestId('item-' + String(small._id)).click();
        await page.getByTestId('variant-' + String(large._id)).click();
        await expect(page.getByTestId('options-add')).toBeDisabled();
        await page.getByTestId('option-0-1').click();
        await expect(page.getByTestId('options-add')).toContainText('17');
        await page.screenshot({ path: path.join(output, 'variant-selection.png') });
        await page.getByTestId('options-add').click();
        await page.getByTestId('view-cart').click();
        await expect(page.getByText('Tea Large · Oat', { exact: true })).toBeVisible();
        await page.screenshot({ path: path.join(output, 'variant-cart.png') });
      } finally {
        await browser.close();
      }
    }
  } finally {
    await db.collection('items').deleteMany({ _id: { $in: [small._id, large._id] } });
    await db.collection('modifier_groups').deleteOne({ _id: set });
  }
});

test('linked exchange validates the replacement, recovers lost stock response and posts only once', async () => {
  const returns = require('../src/services/mobile-returns');
  const actor = { ...req, user: { ...req.user, access: { sales: { write: true, read: true } } } };
  const grant = await mobile.bootstrap(req);
  const paid = sale({ snapshotVersion: grant.shop.snapshotVersion, receipt: 'exchange-test' });
  await mobile.ingest({ ...req, body: { idempotencyKey: paid.id, sale: paid } });
  const [r] = (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts;
  const replacement = {
    snapshotVersion: paid.snapshotVersion,
    lines: paid.cart.lines,
    total: paid.total,
    tax: paid.tax,
  };
  const body = {
    journal: r.returnJournal,
    count: 0,
    reason: 'Size',
    selection: [{ key: r.lines[0].returnKey, quantity: 1, damaged: false }],
    replacement,
  };
  const stock = async () =>
    (await db.collection('items').findOne({ _id: item._id })).available_quantity;
  const before = await stock();
  await assert.rejects(
    returns.preview({ ...actor, body: { ...body, replacement: { ...replacement, total: 1 } } }),
    /totals/
  );
  const priorMovements = await db
    .collection('stocklogs')
    .distinct('_id', { view_item_id: item._id });
  const review = await returns.preview({ ...actor, body });
  assert.equal(review.amount, 1050);
  assert.equal(review.replacement.total, 2100);
  const confirm = (deps) =>
    returns.confirm(
      { ...actor, body: { review: review.review, exchange: review.replacement.receipt } },
      deps
    );
  await assert.rejects(
    returns.confirm({ ...actor, body: { review: review.review } }),
    /replacement/
  );
  assert.equal(await stock(), before);
  await assert.rejects(
    confirm({
      afterReturn() {
        throw Error('lost ledger response');
      },
    }),
    /lost ledger response/
  );
  assert.equal(await stock(), before + 1);
  const [recoverable] = (
    await mobile.receipts({ ...actor, query: { q: paid.receipt, digital: '1' } })
  ).receipts;
  assert.equal(recoverable.pendingRefund.review, review.review);
  // A competing result must not start the replacement or reopen the sale.
  const exchangeReviews = db.collection('mobile_return_reviews');
  const exchangeKey = { _id: new ObjectId(review.review) };
  const interrupted = await exchangeReviews.findOne(exchangeKey);
  const conflict = { ...interrupted, outcome: { amount: 1049, review: review.review } };
  await exchangeReviews.replaceOne(exchangeKey, conflict);
  await assert.rejects(confirm(), { status: 409 });
  assert.deepEqual(await exchangeReviews.findOne(exchangeKey), conflict);
  const [held] = (await mobile.receipts({ ...actor, query: { q: paid.receipt, digital: '1' } })).receipts;
  assert.equal(held.pendingRefund, undefined);
  assert.equal(held.returnJournal, undefined);
  assert.equal(await stock(), before + 1);
  await exchangeReviews.replaceOne(exchangeKey, interrupted);
  await assert.rejects(
    confirm({
      afterEffects() {
        throw Error('interrupted');
      },
    }),
    /interrupted/
  );
  const [pending] = (await mobile.receipts({ ...actor, query: { q: paid.receipt, digital: '1' } }))
    .receipts;
  assert.equal(pending.pendingRefund.replacement.receipt, review.replacement.receipt);
  const wrongReceipt = () =>
    returns.confirm({
      ...actor,
      body: { review: review.review, exchange: 'EX-' + new ObjectId() },
    });
  await assert.rejects(wrongReceipt(), { status: 409 });
  const outcome = await confirm();
  await assert.rejects(wrongReceipt(), { status: 409 });
  assert.deepEqual(await confirm(), outcome);
  assert.equal(await stock(), before - 1);
  const movements = await db
    .collection('stocklogs')
    .find({ view_item_id: item._id, _id: { $nin: priorMovements } })
    .sort({ created_date: -1, _id: -1 })
    .toArray();
  assert.equal(movements.length, 2);
  assert.deepEqual(
    movements.slice(0, 2).map((entry) => entry.process),
    ['Add Sale', 'Return Sale']
  );
  assert.equal(Number(movements[0].closing_balance), await stock());
  assert.equal(Number(movements[0].opening_balance), Number(movements[1].closing_balance));
  const [exchanged] = (await mobile.receipts({ ...actor, query: { q: paid.receipt } })).receipts;
  assert.equal(exchanged.lines[0].quantity, 2);
  assert.equal(exchanged.lines[0].returnableQuantity, 1);
  const replaced = (await mobile.receipts({ ...actor, query: { q: review.replacement.receipt } }))
    .receipts;
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].exchangeReturn, outcome.returnId);
  assert.equal(replaced[0].exchangeFor, paid.receipt);
  const history = async () => (await mobile.receipts({
    ...actor,
    query: { q: paid.receipt, digital: '1', cashRecovery: '1' },
  })).receipts[0];
  const linked = await history();
  assert.deepEqual(linked.recordedExchanges, [
    { returnId: outcome.returnId, amount: 1050, replacementTotal: 2100 },
  ]);
  assert.equal(linked.recordedCash, undefined);
  assert.equal(linked.refundReviewRequired, undefined);
  assert.equal(linked.lines[0].returnableQuantity, 1);
  assert.equal(exchanged.recordedExchanges, undefined);
  const journals = db.collection('mobile_sales');
  const bills = db.collection('sales');
  const replacementJournal = await journals.findOne({ exchangeReturn: outcome.returnId });
  const replacementBill = await bills.findOne({ _id: replacementJournal.serverId });
  const beforeHistory = await stock();
  const beforeHistoryLogs = await db.collection('stocklogs').countDocuments();
  const checkConflict = async (collection, saved, changes) => {
    const filter = { _id: saved._id };
    try {
      await collection.updateOne(filter, { $set: changes });
      const conflict = await history();
      assert.equal(conflict.refundReviewRequired, true, Object.keys(changes).join());
      assert.equal(conflict.recordedExchanges, undefined);
      assert.equal(conflict.recordedCash, undefined);
      assert.equal(conflict.returnJournal, undefined);
      assert.equal(conflict.pendingRefund, undefined);
    } finally {
      await collection.replaceOne(filter, saved);
    }
  };
  for (const changes of [
    { paid_amount: 20.99 },
    { 'items.0.item_quantity': 1 },
    { 'items.0.item_id': new ObjectId() },
    { 'items.0.item_price': 20 },
    { sales_total: 21.01 },
    { branch_id: new ObjectId() },
    { user_id: new ObjectId() },
    { license: new ObjectId() },
    { billing_transaction_id: 'mobile:unrelated' },
    { payment_correction_pending: { started_at: new Date() } },
    { cashregister_id: String(new ObjectId()) },
  ]) await checkConflict(bills, replacementBill, changes);
  for (const changes of [
    { exchangeReturn: 'RFS' + new ObjectId() },
    { exchangeFor: 'unrelated' },
    { 'lines.0.price': 999 },
    { 'lines.0.quantity': 1 },
    { 'lines.0': null },
    { state: 'processing' },
    { 'sale.total': 2099 },
    { 'sale.currency': 'USD' },
    { policyReview: true },
  ]) await checkConflict(journals, replacementJournal, changes);
  assert.deepEqual(await history(), linked);
  assert.equal(await stock(), beforeHistory);
  assert.equal(await db.collection('stocklogs').countDocuments(), beforeHistoryLogs);
  const byReturn = async (q) => (await mobile.receipts({ ...actor, query: { q } })).receipts;
  const [returnId] = exchanged.returnIds;
  assert.equal(returnId, outcome.returnId);
  assert.deepEqual(await byReturn(' ' + returnId.toLowerCase() + ' '), replaced);
  assert.deepEqual(await byReturn(returnId.slice(0, -1)), []);
  assert.deepEqual(await byReturn(returnId.slice(0, -1) + '.'), []);
});

test('offline quick sales respect the original permission and current branch preference', async () => {
  const set = async enabled => db.collection('branches').updateOne({_id:branch._id},
    {$set:{sales_save_quick_items:enabled}});
  const pay = async (grant,receiptOnly=false) => {
    const s=sale({snapshotVersion:grant.shop.snapshotVersion, total:2000,tax:0,
      payment:{method:'cash',received:2000,change:0}});
    Object.assign(s.cart.lines[0],{receiptOnly,itemId:'',name:'Special Juice',taxBps:0,taxInclusive:true,saveNamedQuick:true});
    const result=await call('/mobile/v1/sales',{idempotencyKey:s.id,sale:s});
    assert.equal(result.status,200,JSON.stringify(result.data));
  };
  const count=()=>db.collection('items').countDocuments({name:'Special Juice'});
  await set(false);
  const off=(await call('/mobile/v1/bootstrap')).data;
  await set(true);
  try {
    const on=(await call('/mobile/v1/bootstrap')).data;
    await pay(on,true);
    assert.equal(await count(),0);
    await pay(off);
    assert.equal(await count(),0);
    await pay(on);
    await pay(on);
    assert.equal(await count(),1);
  } finally {
    await set(false);
  }
});

test('paid mobile sale skips a bill number taken by another branch without double posting', async () => {
  const repository = require('../src/repositories/sale.repository');
  const sales = db.collection('sales');
  await repository._ensureSalesIdIndex(db);
  const taken = 'QA-' + crypto.randomUUID();
  await sales.insertOne({ license: branch.license, branch_id: new ObjectId(), sales_id: taken });
  const paid = sale({ receipt: 'QA-recovery' });
  const actor = { ...req, body: { sale: paid, idempotencyKey: paid.id } };
  const opening = async () => (await db.collection('items').findOne({ _id: item._id })).available_quantity;
  const before = await opening();
  let calls = 0;
  const billing = Object.create(repository);
  billing.generateSalesIdForBranch = async (id, options) => {
    if (++calls === 1) return taken;
    assert.equal(options.reseed, true);
    return repository.generateSalesIdForBranch(id, options);
  };
  const ack = await mobile.ingest(actor, { repository: billing });
  assert.equal(calls, 2);
  assert.equal((await mobile.ingest(actor)).serverId, ack.serverId);
  const saved = await sales.findOne({ _id: new ObjectId(ack.serverId) });
  assert.notEqual(saved.sales_id, taken);
  assert.equal(saved.sales_total, 21);
  assert.equal(await opening(), before - 2);
  assert.equal(await sales.countDocuments({ billing_transaction_id: saved.billing_transaction_id }), 1);
});

test('mobile bill retry is bounded and never renumbers a duplicate transaction', async () => {
  const repository = require('../src/repositories/sale.repository');
  for (const [field, expected] of [['billing_transaction_id', 1], ['sales_id', 5]]) {
    const paid = sale({ receipt: 'QA-conflict-' + field });
    const actor = { ...req, body: { sale: paid, idempotencyKey: paid.id } };
    const error = Object.assign(new Error('duplicate ' + field), {
      code: 11000,
      keyPattern: { license: 1, [field]: 1 },
    });
    let attempts = 0;
    const billing = Object.create(repository);
    billing.generateSalesIdForBranch = async (id, options) => {
      assert.equal(options.numberingContext.db, db);
      assert.equal(String(options.numberingContext.license), String(branch.license));
      return 'QA-' + ++attempts;
    };
    class Conflict {
      static findById() {
        return { lean: async () => null };
      }
      async save() {
        throw error;
      }
    }
    await assert.rejects(
      mobile.ingest(actor, { repository: billing, Sale: Conflict }),
      (e) => e === error
    );
    assert.equal(attempts, expected);
    const journal = await db.collection('mobile_sales').findOne({ 'sale.id': paid.id });
    assert.equal(journal.state, 'pending');
    assert.equal(await db.collection('sales').countDocuments({ _id: journal.serverId }), 0);
    // Once the injected conflict clears, retries must settle this exact invoice once.
    const ack = await mobile.ingest(actor);
    assert.equal(ack.serverId, String(journal.serverId));
    assert.deepEqual(await mobile.ingest(actor), ack);
    assert.equal((await db.collection('mobile_sales').findOne({ _id: journal._id })).state, 'complete');
    assert.equal(await db.collection('sales').countDocuments({ _id: journal.serverId }), 1);
  }
});

test('addressed receipt only accepts the selected counter and current attempt', async () => {
  const queue = require('../src/repositories/print-job.repository');
  const jobs = db.collection('printjobs');
  const target = 'a'.repeat(64);
  const other = 'b'.repeat(64);
  const id = new ObjectId();
  const branchId = new ObjectId();
  const tillId = 'counter:' + target;
  await jobs.insertOne({
    _id: id,
    branch_id: branchId,
    counter_id: target,
    till_id: tillId,
    kind: 'bill',
    payload: {},
    status: 'queued',
    attempts: 0,
    created_at: new Date(),
  });
  const claim = async (counterId, branch = branchId) => {
    const result = await queue.claimPrintJobs({ branchId: branch, tillId, counterId });
    assert.equal(result.status, true);
    return result.data.length;
  };
  const finish = async (counterId, attempt, ok = true) =>
    (await queue.finishPrintJob(id, { counterId, attempt, ok })).status;
  assert.equal(await claim(other), 0);
  assert.equal(await claim(undefined), 0);
  assert.equal(await claim(target, new ObjectId()), 0);
  assert.equal((await Promise.all([claim(target), claim(target)])).sort().join(), '0,1');
  assert.equal(await finish(other, 1), false);
  assert.equal(await finish(undefined, 1), false);
  assert.equal(await finish(target, 1, false), true);
  assert.equal(await claim(target), 0);
  assert.equal((await queue.jobsNeedingAttention({ branchId, counterId: other })).data.length, 0);
  assert.equal((await queue.resolveAttention(id, { counterId: other })).status, false);
  assert.equal((await queue.resolveAttention(id, { counterId: target })).status, true);
  assert.equal(await claim(target), 1);
  assert.equal(await finish(target, 1), false);
  assert.equal(await finish(target, 2), true);
  assert.equal(await finish(target, 2), true);
  assert.equal(await finish(target, 2, false), false);
  assert.equal(await claim(target), 0);
  assert.equal((await jobs.findOne({ _id: id })).status, 'done');
});

test('phone verifies a counter without paper before targeting a test job', async () => {
  const service = require('../src/services/mobile-receipt-counters');
  const counter = 'c'.repeat(64);
  const poll = {
    db,
    printCounter: counter,
    body: { branchId: String(branch._id), counterProtocol: 1, tillId: 'QA till' },
  };
  const root = '/mobile/v1/receipt-counters';
  const doc = { document: 'test', id: 'test-' + crypto.randomUUID() };
  const path = root + '/' + counter + '/print-jobs';
  const jobs = db.collection('printjobs');
  const before = await jobs.countDocuments();
  assert.equal(await service.poll(poll), null);
  assert.deepEqual((await call(root)).data.counters, [{ id: counter, name: 'QA till' }]);
  assert.equal((await call(path, doc)).status, 409);
  const check = await call(root + '/check', { counter });
  assert.equal(check.status, 200);
  const probe = await service.poll(poll);
  assert.equal(probe, check.data.id);
  assert.equal((await call(root + '/' + counter + '/' + probe)).data.state, 'waiting');
  const reply = { ...poll, body: { ...poll.body, probe, ready: true } };
  assert.equal(await service.reply({ ...reply, printCounter: 'd'.repeat(64) }), false);
  assert.equal(await service.reply(reply), true);
  assert.equal(await service.reply(reply), false);
  assert.equal((await call(root + '/' + counter + '/' + probe)).data.state, 'ready');
  assert.equal(await jobs.countDocuments(), before);
  const saved = await call(path, doc);
  assert.equal(saved.status, 200);
  assert.equal((await call(path, doc)).data.id, saved.data.id);
  assert.equal((await call('/mobile/v1/print-jobs', doc)).status, 409);
  assert.equal((await call(root + '/' + 'd'.repeat(64) + '/print-jobs', doc)).status, 409);
  assert.equal((await jobs.findOne({ _id: new ObjectId(saved.data.id) })).counter_id, counter);
  assert.equal(await jobs.countDocuments(), before + 1);
  const paid = sale({ id: crypto.randomUUID(), receipt: 'copy-' + Date.now() });
  const posted = await call('/mobile/v1/sales', { idempotencyKey: paid.id, sale: paid });
  assert.equal(posted.status, 200, JSON.stringify(posted.data));
  const id = 'receipt:' + paid.id;
  assert.equal((await call(path, { id, document: 'test' })).status, 400);
  const original = await call(path, { id, document: 'receipt', saleId: paid.id });
  const copy = root + '/' + counter + '/reprint/' + paid.id;
  const data = { confirm: true, completedJob: original.data.id };
  const status = async () => (await call('/mobile/v1/print-jobs/' + paid.id)).data;
  assert.equal((await call(copy, data)).status, 409);
  const mark = async (id, status) =>
    jobs.updateOne({ _id: new ObjectId(id) }, { $set: { status } });
  await mark(data.completedJob, 'needs_attention');
  assert.equal((await call(copy, data)).status, 409);
  await mark(data.completedJob, 'done');
  assert.equal((await status()).completedJob, data.completedJob);
  assert.equal((await call(copy, { ...data, confirm: false })).status, 400);
  assert.equal((await call(copy.replace(counter, 'd'.repeat(64)), data)).status, 409);
  const [first, retry] = await Promise.all([call(copy, data), call(copy, data)]);
  assert.equal(first.status, 200);
  assert.equal(first.data.id, retry.data.id);
  assert.equal((await status()).state, 'queued');
  await mark(first.data.id, 'done');
  assert.equal((await status()).completedJob, first.data.id);
  assert.equal((await call(copy, data)).data.id, first.data.id);
  assert.equal(await jobs.countDocuments({ receipt_root: new ObjectId(data.completedJob) }), 1);
});

test('desktop counter readiness uses the actual bill poll without sending paper', async () => {
  const previous = process.env.KIOSK_API_KEY;
  const key = crypto.randomBytes(32).toString('hex');
  const express = require('express');
  const endpoint = express();
  endpoint.use(express.json());
  endpoint.use((r, res, next) => {
    r.db = db;
    next();
  });
  endpoint.use('/sales', require('../src/routes/sales.routes'));
  const local = endpoint.listen(0, '127.0.0.1');
  await new Promise((resolve) => local.once('listening', resolve));
  try {
    process.env.KIOSK_API_KEY = key;
    const site = 'http://127.0.0.1:' + local.address().port;
    const Manager = require('../../src/bill-manager');
    const branchId = String(branch._id);
    const root = '/mobile/v1/receipt-counters';
    const manager = new Manager(
      { listPrinters: async () => [{ name: 'QA test', status: 0 }] },
      { branchId, tillId: 'Selected desk', findReceiptPrinter: async () => 'QA test' }
    );
    const attempts = [];
    manager._printOne = async (data) => {
      attempts.push(data._windowsBillJob);
      return { ok: true };
    };
    const poll = () => manager._drain(site, { key, timeoutMs: 4000 });
    await poll();
    const counter = (await call(root)).data.counters.find((c) => c.name === 'Selected desk');
    assert.ok(counter);
    const check = await call(root + '/check', { counter: counter.id });
    assert.equal(check.status, 200);
    const before = attempts.length;
    await poll();
    let state;
    for (let i = 0; i < 30; i++) {
      state = (await call(root + '/' + counter.id + '/' + check.data.id)).data.state;
      if (state !== 'waiting') break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.equal(state, 'ready');
    assert.equal(attempts.length, before);
    const saved = await call(root + '/' + counter.id + '/print-jobs', {
      id: 'test-' + crypto.randomUUID(),
      document: 'test',
    });
    assert.equal(saved.status, 200);
    await poll();
    await poll();
    assert.deepEqual(attempts.slice(before), [saved.data.id]);
    assert.equal(
      (await db.collection('printjobs').findOne({ _id: new ObjectId(saved.data.id) })).status,
      'done'
    );
  } finally {
    await new Promise((resolve) => local.close(resolve));
    if (previous === undefined) delete process.env.KIOSK_API_KEY;
    else process.env.KIOSK_API_KEY = previous;
  }
});
test('mobile item and sale discounts credit active branch staff once without changing the cashier', async () => {
  const team = require('../src/services/sales-team');
  const scope = team.scope(branch.license, branch._id);
  const doc = await team.read(db, scope);
  const person = { id: 'desk-a', name: 'Test Seller', code: 'A123', badge: 'aa11', active: true };
  const filter = { _id: doc._id };
  const saved = await db.collection('settings').findOne(filter);
  const before = user.access.pos.discount_apply;
  try {
    user.access.pos.discount_apply = true;
    await db
      .collection('branches')
      .updateOne({ _id: branch._id }, { $set: { sales_team_enable: true } });
    await db
      .collection('settings')
      .replaceOne(
        filter,
        {
          ...doc,
          people: [person, { ...person, id: 'old', code: 'B123', active: false }],
          mode: 'required',
        },
        { upsert: true }
      );
    const { shop } = await mobile.bootstrap(req);
    assert.equal(shop.saleActions.discount, true);
    assert.deepEqual(shop.saleActions.people, [{ id: person.id, name: person.name }]);
    const data = sale({
      snapshotVersion: shop.snapshotVersion,
      receipt: 'M-508db633-1',
      total: 1785,
      tax: 85,
      payment: { method: 'cash', received: 2000, change: 215 },
    });
    const line = { ...data.cart.lines[0], quantity: 1 };
    data.cart.lines = [
      {
        ...line,
        details: { discount: { kind: 'percent', value: 1000 }, receiptNote: 'Gift wrap' },
        savings: { item: 100, sale: 95 },
      },
      { ...line, id: crypto.randomUUID(), savings: { item: 0, sale: 105 } },
    ];
    data.cart.details = {
      sellerId: person.id,
      discount: { kind: 'fixed', value: 200 },
      receiptNote: 'Thanks',
      staffNote: 'PRIVATE948',
    };
    const send = (payload) =>
      mobile.ingest({ ...req, body: { sale: payload, idempotencyKey: payload.id } });
    const bad = structuredClone(data);
    bad.cart.lines[0].savings.sale++;
    await assert.rejects(send(bad), /allocations/);
    const other = structuredClone(data);
    other.cart.details.sellerId = 'old';
    await assert.rejects(send(other), /Invalid sale detail/);
    await db.collection('settings').updateOne(filter, { $set: { 'people.0.active': false } });
    await assert.rejects(send(data), /active salesperson/);
    await db.collection('settings').updateOne(filter, { $set: { 'people.0.active': true } });
    const ack = await send(data);
    assert.equal((await send(data)).serverId, ack.serverId);
    const stored = await db.collection('sales').findOne({ _id: new ObjectId(ack.serverId) });
    const lookup = require('../src/helpers/mobile-receipt-search');
    const bill = { $regex: '(?=.*m-508db633-1)', $options: 'i' };
    const all = { license: branch.license, $or: [{ sales_id: bill }, { customer_name: bill }] };
    const elsewhere = structuredClone({ $or: all.$or });
    elsewhere.license = branch.license;
    await lookup(db, elsewhere, [new ObjectId()]);
    assert.equal(elsewhere.$or.length, 2);
    await lookup(db, all, [branch._id]);
    assert.deepEqual((await db.collection('sales').findOne(all))._id, stored._id);
    const exact = {
      license: branch.license,
      sales_id: { $regex: '^M-508db633-1$', $options: 'i' },
      $or: [{ user_id: 'unrelated-cashier' }],
    };
    await lookup(db, exact, [branch._id]);
    assert.equal(await db.collection('sales').countDocuments(exact), 0);
    exact.$or = [{ user_id: stored.user_id }];
    assert.equal(await db.collection('sales').countDocuments(exact), 1);
    assert.equal(stored.salesperson_credit.id, person.id);
    assert.equal(String(stored.created_by_id), String(user._id));
    assert.equal(stored.sales_description, 'Thanks');
    const payload = require('../src/helpers/bill-payload');
    const receiptDoc = payload.receiptDocument(stored,branch,payload.buildBillPayload(stored,branch));
    assert.equal(receiptDoc.sales_description,'Thanks');
    assert.equal(receiptDoc.items[0].receipt_item_note,'Gift wrap');
    assert.ok(!JSON.stringify(receiptDoc).includes('PRIVATE948'));
    assert.equal(stored.items[0].item_description, 'Gift wrap');
    assert.equal(stored.discount, 3);
    assert.equal(stored.tax, 0.85);
    assert.equal(stored.sales_total, 17.85);
    assert.ok(!JSON.stringify(stored).includes('PRIVATE948'));
    const [r] = (await mobile.receipts({ ...req, query: { q: data.receipt } })).receipts;
    assert.equal(r.lines[0].returnKey, line.id);
    assert.equal(r.salesperson.id, person.id);
    assert.equal(r.receiptNote, 'Thanks');
    assert.equal(r.lines[0].receiptNote, 'Gift wrap');
    assert.equal(r.lines[0].itemSavings, 100);
    assert.equal(r.lines[0].saleSavings, 95);
    assert.ok(!JSON.stringify(r).includes('PRIVATE948'));
    const returns = require('../src/services/mobile-returns');
    const review = await returns.preview({
      ...req,
      body: {
        journal: r.returnJournal,
        count: 0,
        reason: 'Gift',
        selection: [{ key: r.lines[0].returnKey, quantity: 1, damaged: false }],
      },
    });
    assert.equal(review.amount, 845);
  } finally {
    if (before === undefined) delete user.access.pos.discount_apply;
    else user.access.pos.discount_apply = before;
    await db
      .collection('branches')
      .updateOne({ _id: branch._id }, { $unset: { sales_team_enable: '' } });
    if (saved) await db.collection('settings').replaceOne(filter, saved);
    else await db.collection('settings').deleteOne(filter);
  }
});

test('handset receipts flag an interrupted damaged cash refund without offering another payout', async () => {
  const paid = sale({ receipt: 'QA-DAMAGE' });
  const sent = await call('/mobile/v1/sales', { idempotencyKey: paid.id, sale: paid });
  assert.equal(sent.status, 200);
  const read = async (flags = 'digital=1') => {
    const response = await call('/mobile/v1/receipts?q=QA-DAMAGE&' + flags);
    assert.equal(response.status, 200);
    return response.data.receipts[0];
  };
  const plain = await read();
  assert.equal(plain.pendingRefund, undefined);
  const journal = await db.collection('mobile_sales').findOne({ 'sale.id': paid.id });
  const reviews = db.collection('mobile_return_reviews');
  const claim = {
    _id: new ObjectId(),
    license: journal.license,
    branchId: journal.branchId,
    userId: journal.userId,
    journal: journal._id,
    device: device.device_id,
    state: 'processing',
    amount: 10.5,
    payload: {
      sales_id: String(journal.serverId),
      items_return: [{ refund_condition: 'damaged' }],
    },
  };
  await reviews.insertOne(claim);
  const snapshotDb = async () =>
    JSON.stringify(
      await Promise.all(
        [
          'mobile_return_reviews',
          'mobile_sales',
          'sales',
          'cashregister',
          'items',
          'stocklogs',
        ].map((name) => db.collection(name).find().toArray())
      )
    );
  const before = await snapshotDb();
  const onReplacement = async (cashRecovery = '1') =>
    (await mobile.receipts({
      ...req,
      handsetDevice: 'other-registered-phone',
      query: { q: paid.receipt, digital: '1', cashRecovery },
    })).receipts[0];
  // The replacement phone sees the same bill but does not own the original sale.
  const otherPhone = await onReplacement('0');
  assert.equal(otherPhone.id, plain.id);
  assert.equal(otherPhone.receipt, plain.receipt);
  assert.equal(otherPhone.total, plain.total);
  for (const field of [
    'returnJournal', 'returnIds', 'canExchange', 'canMarkDamaged',
    'refundReviewRequired', 'pendingRefund', 'cashStatus', 'recordedCash',
  ]) assert.equal(otherPhone[field], undefined, field);
  assert.equal(otherPhone.lines.length, plain.lines.length);
  for (const line of otherPhone.lines) {
    assert.equal(line.returnKey, undefined);
    assert.equal(line.returnableQuantity, undefined);
  }
  assert.deepEqual(await onReplacement(), { ...otherPhone, refundReviewRequired: true });
  const [first, second] = await Promise.all([read(), read()]);
  assert.deepEqual(first.pendingRefund, {
    review: String(claim._id),
    amount: 1050,
    cash: 1050,
    digital: 0,
  });
  assert.equal(first.returnJournal, undefined);
  assert.equal(first.canExchange, undefined);
  assert.equal(first.returnIds, undefined);
  assert.deepEqual(first, second);
  assert.deepEqual(await read(''), plain);
  assert.ok(before === (await snapshotDb()));
  const change = (fields) => reviews.replaceOne({ _id: claim._id }, { ...claim, ...fields });
  for (const mismatch of [
    { branchId: new ObjectId() },
    { userId: new ObjectId() },
    { license: new ObjectId() },
    { device: 'other' },
    { state: 'complete' },
    { state: 'rejected' },
    { amount: 99 },
    { payload: { sales_id: String(new ObjectId()) } },
    { transfer: { digital: 1050 } },
    { replacement: {} },
  ]) {
    await change(mismatch);
    assert.deepEqual(await read(), plain);
    // An invalid amount still warrants a warning, never a suggested payout.
    assert.deepEqual(
      await onReplacement(),
      mismatch.amount ? { ...otherPhone, refundReviewRequired: true } : otherPhone
    );
  }
  // A damaged or incomplete amount is never proof that a refund settled.
  for (const amount of [0, -1, 10.501, 99, '10.50', null, NaN]) {
    await change({ amount });
    const snapshot = await snapshotDb();
    const flagged = await read('digital=1&cashRecovery=1');
    assert.equal(flagged.refundReviewRequired, true);
    assert.equal(flagged.pendingRefund, undefined);
    assert.equal(flagged.cashStatus, undefined);
    assert.equal(flagged.returnJournal, undefined);
    assert.equal(flagged.lines[0].returnKey, undefined);
    assert.deepEqual(await read(), plain);
    assert.ok(snapshot === (await snapshotDb()));
  }
  for (const foreign of [
    { device: 'another-phone' },
    { branchId: new ObjectId() },
    { license: new ObjectId() },
    { userId: new ObjectId() },
    { payload: { sales_id: String(new ObjectId()) } },
  ]) {
    await change({ amount: 0, ...foreign });
    assert.deepEqual(await read('digital=1&cashRecovery=1'), plain);
  }
  await change({});
  const other = { ...claim, _id: new ObjectId() };
  await reviews.insertOne(other);
  assert.equal((await read()).pendingRefund, undefined);
  assert.equal((await read()).refundReviewRequired, undefined);
  const held = await read('digital=1&cashRecovery=1');
  assert.equal(held.refundReviewRequired, true);
  assert.equal(held.returnJournal, undefined);
  assert.equal(held.pendingRefund, undefined);
  assert.equal(held.cashStatus, undefined);
  assert.equal(held.lines[0].returnKey, undefined);
  await reviews.deleteMany({ _id: { $in: [claim._id, other._id] } });
});
test('authenticated handset only reconciles a committed cash refund once after an interrupted reply', async (t) => {
  const branches = db.collection('branches'),
    users = db.collection('users');
  const original = await branches.findOne({ _id: branch._id });
  const oldUser = await users.findOne({ _id: user._id });
  const logged = BaseModel.loggedUser;
  t.after(async () => {
    BaseModel.loggedUser = logged;
    await branches.replaceOne({ _id: branch._id }, original);
    await users.replaceOne({ _id: user._id }, oldUser);
  });
  await branches.updateOne({ _id: branch._id }, { $set: { cash_register_enable: false } });
  await users.updateOne(
    { _id: user._id },
    {
      $set: {
        access: {
          sales: { read: true, write: true },
          item: { read: true, write: true },
          pos: { refund: true },
        },
      },
    }
  );
  const fresh = await call('/mobile/v1/bootstrap');
  const paid = sale({ receipt: 'QA-RETURN-052', snapshotVersion: fresh.data.shop.snapshotVersion });
  const sent = await call('/mobile/v1/sales', { idempotencyKey: paid.id, sale: paid });
  assert.equal(sent.status, 200);
  const bills = db.collection('sales'),
    reviews = db.collection('mobile_return_reviews');
  const key = { _id: new ObjectId(sent.data.serverId) };
  const journal = await db.collection('mobile_sales').findOne({ 'sale.id': paid.id });
  const stock = async () =>
    (await db.collection('items').findOne({ _id: item._id })).available_quantity;
  const before = await bills.findOne(key);
  const service = require('../src/services/sale.service');
  BaseModel.loggedUser = user._id;
  const payload = {
    sales_id: sent.data.serverId,
    items_return: [{ ...before.items[0], item_quantity: 1 }],
    expected_return_count: 0,
    round_off_check: false,
    reason: 'Synthetic',
  };
  const quote = await service.returnSalesOrder(payload, { preview: true });
  assert.equal(quote.status, true, JSON.stringify(quote));
  const claim = {
    _id: new ObjectId(),
    license: journal.license,
    branchId: journal.branchId,
    userId: journal.userId,
    device: device.device_id,
    journal: journal._id,
    state: 'processing',
    payload,
    amount: quote.data.return_amount,
    version: quote.data.receipt_version,
    expires: new Date(Date.now() + 60000),
  };
  const review = String(claim._id);
  await reviews.insertOne(claim);
  const confirm = (extra = {}) => call('/mobile/v1/returns/confirm', { review, ...extra });
  const refused = { ...claim, digest: journal.digest, cashReview: 1, state: 'rejected' };
  const closedKey = { _id: claim._id };
  const initialStock = await stock();
  const initialMovements = await db.collection('stocklogs').countDocuments();
  const initialRegisters = await db.collection('cashregister').find().toArray();
  await reviews.replaceOne(closedKey, refused);
  const closed = await confirm();
  assert.equal(closed.status, 409);
  assert.equal(closed.data.error.code, 'cash_review_closed');
  assert.equal(closed.data.error.review, review);
  assert.deepEqual(await confirm(), closed);
  assert.deepEqual(await reviews.findOne(closedKey), refused);
  for (const change of [
    { device: 'other' },
    { userId: new ObjectId() },
    { branchId: new ObjectId() },
    { license: new ObjectId() },
    { digest: 'changed' },
    { version: 'different' },
    { state: 'processing' },
    { state: 'ready' },
    { cashReview: 0 },
    { transfer: {} },
    { replacement: {} },
    { outcome: {} },
    { recovery: {} },
    { payload: { ...payload, sales_id: String(new ObjectId()) } },
    { payload: { ...payload, expected_return_count: 1 } },
  ]) {
    await reviews.replaceOne(closedKey, { ...refused, ...change });
    const ambiguous = await confirm();
    // The linked-return handler hides reviews from other devices and actors
    // before passing in-scope cash conflicts to the recovery handler.
    const field = Object.keys(change)[0];
    const outside = ['device', 'userId', 'branchId', 'license'].includes(field);
    assert.equal(ambiguous.status, outside ? 404 : 409, field);
    assert.equal(ambiguous.data.error.code, undefined);
    assert.equal(ambiguous.data.error.review, undefined);
  }
  assert.equal(await stock(), initialStock);
  assert.equal(await db.collection('stocklogs').countDocuments(), initialMovements);
  assert.deepEqual(await db.collection('cashregister').find().toArray(), initialRegisters);
  await reviews.replaceOne(closedKey, claim);
  assert.equal((await confirm()).status, 409);
  assert.deepEqual(await bills.findOne(key), before);
  const result = await service.returnSalesOrder(payload, {
    mobileReviewId: review,
    reviewDevice: device.device_id,
    expectedRefund: claim.amount,
    expectedVersion: claim.version,
    reviewExpires: claim.expires,
    beforeRefund: async () => true,
  });
  assert.equal(result.status, true, JSON.stringify(result));
  const opening = await stock();
  const recorded = await bills.findOne(key);
  const logs = await db.collection('stocklogs').countDocuments();
  const drawers = await db.collection('cashregister').find().toArray();
  assert.equal(recorded.return_refund_transactions.length, 1);
  const history = await require('../src/services/sales-history-summary')(
    require('../src/models/sale.model'),
    key
  );
  assert.equal(history.count, 1);
  assert.equal(history.currencies[0].currencyCode, 'INR');
  assert.equal(history.currencies[0].total, 10.5);
  assert.deepEqual(history.currencies[0].payments, [{ method: 'Cash', amount: 10.5 }]);
  const { saleContribution } = require('../src/services/business-metrics');
  const { entries } = saleContribution(recorded, {
    id: branch._id,
    license: branch.license,
    currency: 'INR',
    currencyDigits: 2,
    timezone: 'Asia/Kolkata',
  });
  assert.equal(entries.reduce((sum, e) => sum + e.billedSalesMinor, 0), 2100);
  assert.equal(entries.reduce((sum, e) => sum + e.refundsMinor, 0), 1050);
  await reviews.replaceOne(closedKey, refused);
  const contradictory = await confirm();
  assert.equal(contradictory.status, 409);
  assert.equal(contradictory.data.error.code, undefined);
  await reviews.replaceOne(closedKey, claim);
  // The same cashier may reopen this bill on a replacement phone after a lost reply.
  const replacementPhone = async (actor, cashRecovery = '1') =>
    (await mobile.receipts({
      ...req,
      user: actor,
      handsetDevice: 'new-mobile-device',
      query: { q: paid.receipt, digital: '1', cashRecovery },
    })).receipts[0];
  const actor = await users.findOne({ _id: user._id });
  const originalReceipt = await replacementPhone(actor, '0');
  assert.equal(originalReceipt.receipt, paid.receipt);
  assert.equal(originalReceipt.refundReviewRequired, undefined);
  assert.deepEqual(await replacementPhone(actor), { ...originalReceipt, refundReviewRequired: true });
  const restricted = { ...actor, usertype: 'staff', access: { sales: { read: true } } };
  assert.deepEqual(await replacementPhone(restricted), originalReceipt);
  assert.deepEqual(await bills.findOne(key), recorded);
  const legacy = await call('/mobile/v1/receipts?q=QA-RETURN-052&digital=1');
  assert.equal(legacy.data.receipts[0].returnJournal, undefined);
  const status = async () =>
    (await call('/mobile/v1/receipts?q=QA-RETURN-052&digital=1&cashRecovery=1')).data.receipts[0];
  const recoverable = await status();
  const findBill = async () =>
    (await call('/mobile/v1/receipts?digital=1&cashRecovery=1&q=' +
      encodeURIComponent(recorded.sales_id.toLowerCase()))).data.receipts;
  const [cash] = await findBill();
  assert.equal(cash?.receipt, paid.receipt);
  assert.equal(cash.billNumber, recorded.sales_id);
  assert.equal(cash.received, 2500);
  assert.equal(cash.change, 400);
  assert.equal(cash.pendingRefund.review, review);
  for (const fields of [
    { branch_id: new ObjectId() },
    { license: new ObjectId() },
    { user_id: new ObjectId() },
    { billing_transaction_id: 'mobile:unrelated' },
  ]) {
    await bills.updateOne(key, { $set: fields });
    assert.deepEqual(await findBill(), []);
    assert.equal((await status()).billNumber, undefined);
    await bills.replaceOne(key, recorded);
  }
  assert.equal(recoverable.returnJournal, journal._id);
  assert.equal(recoverable.pendingRefund.review, review);
  assert.equal(recoverable.lines[0].returnKey, undefined);
  assert.equal(legacy.data.receipts[0].cashStatus, undefined);
  const reference = recorded.return_refund_transactions[0].return_id;
  assert.deepEqual(recoverable.cashStatus, { returnId: reference, amount: 1050 });
  const check = (fields = {}) => call('/mobile/v1/returns/status', {
    journal: journal._id, returnId: reference, amount: 1050, ...fields,
  });
  for (const fields of [
    { amount: 1049 }, { amount: '1050' }, { journal: '0'.repeat(64) },
    { returnId: 'RFS' + new ObjectId() }, { review }, { destination: 'original' }, { replacement: {} },
  ]) assert.equal((await check(fields)).status, 409);
  assert.deepEqual(await reviews.findOne({ _id: claim._id }), claim);
  // A matching return amount cannot establish how much cash was actually paid.
  // A second posting for the other unit must fit the same original tender.
  const secondReturn = (amount, detailAmount = amount) => {
    const object = new ObjectId();
    const id = 'RFS' + object;
    const detail = recorded.items_return[0].returnArray;
    return {
      items: [],
      return_refund_transactions: [
        ...recorded.return_refund_transactions,
        {
          ...recorded.return_refund_transactions[0],
          mobile_review_id: String(new ObjectId()), return_obj_id: object, return_id: id, amount,
        },
      ],
      items_return: [
        ...recorded.items_return,
        { returnArray: {
          ...detail, returnId: id, returnObjId: object, itemsTotalAmount: detailAmount,
          returnValue: detail.returnValue.map((line) => ({ ...line, return_id: id })),
        } },
      ],
    };
  };
  // The amount and individual posting can agree even when the same unit is
  // still on the bill or a second posting reuses it.
  const verifyQuantityConflicts = async () => {
    const saved = await reviews.findOne({ _id: claim._id });
    const journalStore = db.collection('mobile_sales');
    const journalKey = { _id: journal._id };
    // The original handset basket and the priced journal must describe the same units.
    for (const fields of [
      { 'sale.cart.lines.0.quantity': 1 },
      { 'sale.cart.lines.0.quantityScale': 1000 },
      { 'sale.cart.lines.0.price': 999 },
      { 'lines.0.price': 999 },
      { 'sale.cart.lines.0.itemId': String(new ObjectId()) },
      { 'sale.cart.lines.0.id': crypto.randomUUID() },
      { 'sale.cart.lines': [] },
    ]) {
      await journalStore.updateOne(journalKey, { $set: fields });
      try {
        const held = await status();
        assert.equal((await check()).status, 409, JSON.stringify(fields));
        assert.equal((await confirm()).status, 409);
        assert.equal(held.refundReviewRequired, true);
        for (const field of ['returnJournal', 'cashStatus', 'recordedCash', 'returnIds'])
          assert.equal(held[field], undefined);
        assert.deepEqual(await reviews.findOne({ _id: claim._id }), saved);
        assert.deepEqual(await bills.findOne(key), recorded);
        assert.equal(await stock(), opening);
        assert.equal(await db.collection('stocklogs').countDocuments(), logs);
        assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
      } finally {
        await journalStore.replaceOne(journalKey, journal);
      }
    }
    const duplicate = secondReturn(10.5);
    for (const patch of [
      { 'items.0.item_quantity': 2 },
      { 'items.0.item_quantity': 0 },
      { 'items.0.item_quantity': '1' },
      { 'items.0.item_quantity': 1.001 },
      { ...duplicate, items: recorded.items },
    ]) {
      await bills.updateOne(key, { $set: patch });
      const conflicting = await bills.findOne(key);
      const held = await status();
      assert.equal((await check()).status, 409, JSON.stringify(patch));
      assert.equal((await confirm()).status, 409);
      assert.equal(held.refundReviewRequired, true);
      for (const field of ['returnJournal', 'cashStatus', 'recordedCash', 'returnIds'])
        assert.equal(held[field], undefined);
      assert.deepEqual(await reviews.findOne({ _id: claim._id }), saved);
      assert.deepEqual(await bills.findOne(key), conflicting);
      assert.equal(await stock(), opening);
      assert.equal(await db.collection('stocklogs').countDocuments(), logs);
      assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
      await bills.replaceOne(key, recorded);
    }
  };
  await verifyQuantityConflicts();
  // A valid second unit and a weighed line must still reconcile. This is a
  // status-only fixture: the changed quantities do not post any return.
  await bills.updateOne(key, { $set: secondReturn(10.5) });
  assert.deepEqual((await status()).cashStatus, recoverable.cashStatus);
  await bills.replaceOne(key, recorded);
  const journalKey = { _id: journal._id };
  const journalStore = db.collection('mobile_sales');
  await journalStore.updateOne(journalKey, { $set: {
    'lines.0.quantityScale': 1000, 'lines.0.quantity': 0.3,
    'sale.cart.lines.0.quantityScale': 1000, 'sale.cart.lines.0.quantity': 0.3,
  } });
  await reviews.updateOne({ _id: claim._id }, { $set: { 'payload.items_return.0.item_quantity': 0.1 } });
  await bills.updateOne(key, { $set: {
    'items.0.item_quantity': 0.2,
    'items_return.0.returnArray.returnValue.0.item_quantity': 0.1,
  } });
  assert.deepEqual((await status()).cashStatus, recoverable.cashStatus);
  await bills.updateOne(key, { $set: { 'items.0.item_quantity': 0.201 } });
  assert.equal((await status()).refundReviewRequired, true);
  assert.equal((await check()).status, 409);
  await journalStore.replaceOne(journalKey, journal);
  await reviews.replaceOne({ _id: claim._id }, claim);
  await bills.replaceOne(key, recorded);
  const verifyPaymentConflicts = async () => {
    const payments = db.collection('mobile_sales');
    const savedReview = await reviews.findOne({ _id: claim._id });
    for (const [collection, original, patch] of [
      [bills, recorded, secondReturn(10.51)],
      [bills, recorded, secondReturn(10.5, 10.51)],
      [bills, recorded, secondReturn(-1)],
      [bills, recorded, secondReturn(10.499)],
      [bills, recorded, secondReturn('10.50')],
      [bills, recorded, { items_return: secondReturn(10.5).items_return }],
      [bills, recorded, { return_refund_transactions: secondReturn(10.5).return_refund_transactions }],
      [bills, recorded, { paid_amount: 20.99 }],
      [bills, recorded, { sales_total: 20.99 }],
      [bills, recorded, { paid_amount: '21' }],
      [bills, recorded, { multi_payment: { Cash: 20, Upi: 1 } }],
      [payments, journal, { 'sale.payment.received': 2499 }],
      [payments, journal, { 'sale.payment.change': 401 }],
      [payments, journal, { 'sale.total': 2099, 'sale.payment.change': 401 }],
    ]) {
      const id = { _id: original._id };
      await collection.updateOne(id, { $set: patch });
      const conflicting = await collection.findOne(id);
      const held = await status();
      assert.equal((await check()).status, 409, JSON.stringify(patch));
      assert.equal(held.refundReviewRequired, true, JSON.stringify(patch));
      for (const field of ['cashStatus', 'returnJournal', 'pendingRefund'])
        assert.equal(held[field], undefined);
      // A missing second detail still leaves the first unit accounted for.
      // An extra returned unit without a matching decrease in remaining stock does not.
      if (savedReview.state === 'complete' && patch.return_refund_transactions) {
        assert.deepEqual(held.recordedCash, [{ returnId: reference, amount: 1050 }]);
        assert.deepEqual(held.returnIds, [reference]);
      } else {
        assert.equal(held.recordedCash, undefined);
        assert.equal(held.returnIds, undefined);
      }
      assert.equal((await confirm()).status, 409);
      assert.deepEqual(await reviews.findOne({ _id: claim._id }), savedReview);
      assert.deepEqual(await collection.findOne(id), conflicting);
      assert.equal(await stock(), opening);
      assert.equal(await db.collection('stocklogs').countDocuments(), logs);
      assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
      await collection.replaceOne(id, original);
    }
  };
  await verifyPaymentConflicts();
  assert.deepEqual(await status(), recoverable);
  const cashier = await users.findOne({ _id: user._id });
  for (const restriction of [{ 'access.pos.refund_max_amount': 10 }, { 'access.pos.refund': false }]) {
    await users.updateOne({ _id: user._id }, { $set: { usertype: 'custom', ...restriction } });
    assert.equal((await status()).cashStatus, undefined);
    assert.equal((await check()).status, 403);
    assert.deepEqual(await reviews.findOne({ _id: claim._id }), claim);
    await users.replaceOne({ _id: user._id }, cashier);
  }
  const handsets = require('../src/utils/handsets');
  assert.equal(await handsets.setRevoked(db, device.device_id, true, 'QA'), true);
  try {
    assert.equal((await check()).status, 403);
    assert.deepEqual(await reviews.findOne({ _id: claim._id }), claim);
  } finally {
    assert.equal(await handsets.setRevoked(db, device.device_id, false, 'QA'), true);
  }
  const recovery = { review, amount: 1050, digital: 0, cash: 1050 };
  await reviews.updateOne({ _id: claim._id }, { $set: { recovery } });
  const modern = await status();
  assert.equal(modern.returnJournal, journal._id);
  assert.equal(modern.canExchange, false);
  assert.equal(modern.lines[0].returnKey, undefined);
  for (const changed of [
    { amount: 1049 },
    { cash: 1049, digital: 1 },
    { review: String(new ObjectId()) },
    {
      replacement: {
        receipt: 'EX-' + review,
        total: 1050,
        items: [{ name: 'Tea', quantity: 1 }],
      },
    },
  ]) {
    await reviews.updateOne({ _id: claim._id }, { $set: { recovery: { ...recovery, ...changed } } });
    assert.equal((await status()).returnJournal, undefined);
    assert.equal((await check()).status, 409);
  }
  await reviews.updateOne({ _id: claim._id }, { $unset: { recovery: 1 } });
  for (const extra of [
    { replacement: {} },
    { exchange: 'EX' },
    { destination: 'original' },
    { amount: 1050 },
  ]) {
    assert.equal((await confirm(extra)).status, 409);
  }
  await branches.updateOne({ _id: branch._id }, { $set: { cash_register_enable: true } });
  assert.equal((await confirm()).status, 403);
  assert.equal((await check()).status, 403);
  assert.equal((await status()).returnJournal, undefined);
  await branches.updateOne({ _id: branch._id }, { $set: { cash_register_enable: false } });
  for (const fields of [
    { state: 'ready' },
    { state: 'settling' },
    { transfer: {} },
    { replacement: {} },
    { device: 'other' },
    { branchId: new ObjectId() },
    { userId: new ObjectId() },
    { license: new ObjectId() },
    { amount: 11 },
  ]) {
    await reviews.replaceOne({ _id: claim._id }, { ...claim, ...fields });
    // The full return handler hides reviews belonging to another session.
    const foreign = fields.device || fields.branchId || fields.userId || fields.license;
    assert.equal((await confirm()).status, foreign ? 404 : 409);
    assert.equal((await check()).status, 409);
  }
  await reviews.replaceOne({ _id: claim._id }, claim);
  for (const patch of [
    { 'items_return.0.returnArray.returnValue.0.item_quantity': 2 },
    { 'items_return.0.returnArray.returnValue.0.line_id': 'invalid key' },
    { 'items_return.0.returnArray.returnValue.0.refund_condition': 'damaged' },
    { 'items_return.0.returnArray.returnValue.0.item_id': new ObjectId() },
    { 'items_return.0.returnArray.returnValue.0.line_id': 'other-preparation' },
    { 'return_refund_transactions.0.amount': 10.501 },
    { 'items_return.0.returnArray.itemsTotalAmount': 10 },
    { 'items_return.0.returnArray.returnObjId': new ObjectId() },
    { 'return_refund_transactions.0.created_by': new ObjectId() },
    { payment_correction_pending: { started_at: new Date() } },
    { refund_reconciliation_pending: { started_at: new Date() } },
    { return_refund_lock: { locked_at: new Date() } },
    { 'return_refund_transactions.0.mobile_review_id': String(new ObjectId()) },
    {
      return_refund_transactions: [
        ...recorded.return_refund_transactions,
        ...recorded.return_refund_transactions,
      ],
    },
  ]) {
    await bills.updateOne(key, { $set: patch });
    const changed = await bills.findOne(key);
    assert.equal((await status()).returnJournal, undefined);
    assert.equal((await confirm()).status, 409);
    assert.equal((await check()).status, 409);
    assert.deepEqual(await bills.findOne(key), changed);
    assert.equal((await reviews.findOne({ _id: claim._id })).state, 'processing');
    await bills.replaceOne(key, recorded);
  }
  for (const mismatch of [
    { 'payload.items_return': [] },
    { 'payload.items_return.0.item_quantity': 2 },
    { 'payload.items_return.0.refund_condition': 'damaged' },
    { 'payload.items_return.0.item_id': new ObjectId() },
  ]) {
    await reviews.updateOne({ _id: claim._id }, { $set: mismatch });
    const pending = await status();
    assert.equal(pending.pendingRefund.review, review);
    assert.equal(pending.cashStatus, undefined);
    assert.equal(pending.cashSelection, undefined);
    assert.equal((await check()).status, 409);
    assert.equal((await confirm()).status, 409);
    assert.equal((await reviews.findOne({ _id: claim._id })).state, 'processing');
    assert.deepEqual(await bills.findOne(key), recorded);
    await reviews.replaceOne({ _id: claim._id }, claim);
  }
  // Recreate a historical handset posting. Recovery must only observe the
  // existing ledger. These fixtures do not submit another return.
  const plan = { review, amount: 1050, digital: 0, cash: 1050 };
  const claimKey = { _id: claim._id };
  // A status read must not replace an existing result, even on a processing row.
  const posted = { review, amount: 1050, returnId: reference };
  // Current handset claims include the saved allocation and can also be
  // confirmed through the general return handler.
  await reviews.updateOne(claimKey, { $set: { recovery: plan, transfer: null } });
  await verifyPaymentConflicts();
  await reviews.updateOne(claimKey, {
    $set: { state: 'complete', outcome: posted },
    $unset: { payload: 1, recovery: 1 },
  });
  await verifyPaymentConflicts();
  await reviews.replaceOne(claimKey, claim);
  for (const outcome of [
    { ...posted, amount: 1049 },
    { ...posted, returnId: 'RFS' + String(new ObjectId()) },
    { ...posted, review: String(new ObjectId()) },
    { ...posted, digital: 1050 },
    null,
  ]) {
    await reviews.updateOne(claimKey, { $set: { outcome } });
    const preserved = await reviews.findOne(claimKey);
    const conflict = await status();
    assert.equal((await check()).status, 409);
    assert.equal((await confirm()).status, 409);
    assert.deepEqual(await reviews.findOne(claimKey), preserved);
    assert.equal(conflict.cashStatus, undefined);
    assert.equal(conflict.pendingRefund, undefined);
    assert.equal(conflict.returnJournal, undefined);
    assert.equal(conflict.refundReviewRequired, true);
    assert.deepEqual(await bills.findOne(key), recorded);
  }
  // A different result can arrive after the API reads the review but before
  // MongoDB applies the completion. Exercise the real conditional update.
  const collection = Object.getPrototypeOf(reviews);
  const update = collection.updateOne;
  for (const initial of [claim, { ...claim, outcome: posted }]) {
    await reviews.replaceOne(claimKey, initial);
    const other = { ...posted, amount: 1049 };
    let injected = false;
    const race = t.mock.method(collection, 'updateOne', async function (filter, change, ...args) {
      if (
        !injected &&
        this.collectionName === reviews.collectionName &&
        String(filter._id) === review &&
        change.$set?.state === 'complete'
      ) {
        injected = true;
        await update.call(reviews, claimKey, { $set: { outcome: other } });
      }
      return update.call(this, filter, change, ...args);
    });
    try {
      assert.equal((await check()).status, 409);
    } finally {
      race.mock.restore();
    }
    assert.equal(injected, true);
    assert.deepEqual(await reviews.findOne(claimKey), { ...claim, outcome: other });
    assert.deepEqual(await bills.findOne(key), recorded);
  }
  // Exercise the newer confirmation path with a retained cash plan as well.
  const inconsistent = { ...claim, recovery: plan, outcome: { ...posted, amount: 1049 } };
  await reviews.replaceOne(claimKey, inconsistent);
  assert.equal((await confirm()).status, 409);
  assert.deepEqual(await reviews.findOne(claimKey), inconsistent);
  const oldClient = (await call('/mobile/v1/receipts?q=QA-RETURN-052&digital=1')).data.receipts[0];
  assert.equal(oldClient.returnJournal, undefined);
  assert.equal(oldClient.pendingRefund, undefined);
  const heldResult = await status();
  assert.equal(heldResult.refundReviewRequired, true);
  assert.equal(heldResult.pendingRefund, undefined);
  assert.equal(heldResult.returnJournal, undefined);
  await reviews.replaceOne(claimKey, { ...claim, outcome: posted });
  assert.deepEqual((await status()).cashStatus, recoverable.cashStatus);
  assert.equal((await check()).status, 200);
  assert.deepEqual((await reviews.findOne(claimKey)).outcome, posted);
  await reviews.replaceOne(claimKey, claim);
  for (const recovery of [
    null,
    { ...plan, digital: 1, cash: 1049 },
    { ...plan, replacement: { receipt: 'EX-other' } },
    { ...plan, cash: 1049 },
    { ...plan, amount: 1051 },
    { ...plan, review: String(new ObjectId()) },
  ]) {
    await reviews.updateOne(claimKey, { $set: { recovery } });
    const conflict = await status();
    assert.equal(conflict.refundReviewRequired, true);
    assert.equal(conflict.cashStatus, undefined);
    assert.equal(conflict.pendingRefund, undefined);
    assert.equal(conflict.returnJournal, undefined);
    assert.equal(conflict.returnIds, undefined);
    assert.equal((await check()).status, 409);
    assert.equal((await confirm()).status, 409);
    assert.equal((await reviews.findOne(claimKey)).state, 'processing');
  }
  await reviews.updateOne(claimKey, {
    $set: { recovery: plan, 'payload.items_return.0.refund_condition': 'damaged' },
  });
  const condition = 'items_return.0.returnArray.returnValue.0.refund_condition';
  const units = 'items_return.0.returnArray.returnValue.0.restocked_quantity';
  for (const restocked of [1, null, '0', -1]) {
    await bills.updateOne(key, { $set: { [condition]: 'damaged', [units]: restocked } });
    assert.equal((await status()).cashStatus, undefined);
    assert.equal((await check()).status, 409);
    assert.equal((await reviews.findOne(claimKey)).state, 'processing');
  }
  await bills.updateOne(key, { $set: { [units]: 0 } });
  const damagedBill = await bills.findOne(key);
  assert.deepEqual((await status()).cashStatus, recoverable.cashStatus);
  const replies = await Promise.all([check(), check()]);
  assert.equal(replies[0].status, 200);
  assert.deepEqual(replies[0], replies[1]);
  assert.deepEqual((await status()).recordedCash, [recoverable.cashStatus]);
  await reviews.updateOne(claimKey, { $unset: { payload: 1, recovery: 1 } });
  assert.deepEqual(await check(), replies[0]);
  assert.deepEqual((await status()).recordedCash, [recoverable.cashStatus]);
  assert.deepEqual(await bills.findOne(key), damagedBill);
  assert.equal(await stock(), opening);
  assert.equal(await db.collection('stocklogs').countDocuments(), logs);
  assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
  await bills.replaceOne(key, recorded);
  await reviews.replaceOne(claimKey, claim);
  const [verified, again] = await Promise.all([check(), check()]);
  assert.equal(verified.status, 200);
  assert.deepEqual(verified, again);
  assert.deepEqual(verified.data, { journal: journal._id, returnId: reference, amount: 1050 });
  assert.equal((await reviews.findOne({ _id: claim._id })).state,'complete');
  assert.deepEqual(await check(),verified);
  const [first, retry] = await Promise.all([confirm(), confirm()]);
  assert.deepEqual(first, retry);
  assert.deepEqual(await bills.findOne(key), recorded);
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.amount, 1050);
  assert.equal(await stock(), opening);
  const resolved = await status();
  assert.equal(resolved.pendingRefund, undefined);
  assert.equal(resolved.returnJournal, journal._id);
  assert.deepEqual(resolved.returnIds, [first.data.returnId]);
  assert.equal(resolved.lines[0].returnableQuantity, 1);
  assert.deepEqual((await findBill())[0].returnIds, resolved.returnIds);
  assert.deepEqual(resolved.recordedCash, [recoverable.cashStatus]);
  assert.equal(resolved.cashStatus, undefined);
  assert.equal(resolved.refundReviewRequired, undefined);
  const replacement = await replacementPhone(actor);
  assert.deepEqual(replacement.recordedCash, resolved.recordedCash);
  assert.deepEqual(replacement.returnIds, resolved.returnIds);
  assert.equal(replacement.refundReviewRequired, true);
  for (const field of ['returnJournal', 'pendingRefund', 'cashStatus'])
    assert.equal(replacement[field], undefined);
  assert.equal(replacement.lines[0].returnKey, undefined);
  assert.equal((await replacementPhone(restricted)).recordedCash, undefined);
  assert.equal((await replacementPhone(actor, '0')).recordedCash, undefined);
  assert.deepEqual(await bills.findOne(key), recorded);
  // A paid journal may survive while the bill is being reconciled.
  // Neither device can verify a payout against an unfinished bill.
  const completedClaim = await reviews.findOne({ _id: claim._id });
  await bills.updateOne(key, {
    $unset: { currencyCode: '', currencyDigits: '', cash_received: '', change_due: '' },
  });
  assert.deepEqual(await status(), resolved);
  await bills.replaceOne(key, recorded);
  for (const change of [
    { return_refund_lock: { started_at: new Date() } },
    { refund_reconciliation_pending: { return_id: reference, started_at: new Date() } },
    { payment_correction_pending: { started_at: new Date() } },
    { payment_mode: 'Card' },
    { payment_status: 'Unpaid' },
    { cashregister_id: 'different-session' },
    { currencyCode: 'USD' },
    { currencyDigits: 3 },
    { cash_received: 30, change_due: 9 },
    { change_due: 0 },
  ]) {
    await bills.updateOne(key, { $set: change });
    const heldBill = await bills.findOne(key);
    for (const receipt of [await status(), await replacementPhone(actor)]) {
      assert.equal(receipt.refundReviewRequired, true, JSON.stringify(change));
      for (const field of ['returnJournal', 'pendingRefund', 'cashStatus', 'recordedCash', 'returnIds'])
        assert.equal(receipt[field], undefined);
    }
    assert.equal((await confirm()).status, 409);
    assert.equal((await check()).status, 409);
    assert.deepEqual(await bills.findOne(key), heldBill);
    assert.deepEqual(await reviews.findOne({ _id: claim._id }), completedClaim);
    assert.equal(await db.collection('stocklogs').countDocuments(), logs);
    assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
    assert.equal(await stock(), opening);
    await bills.replaceOne(key, recorded);
    assert.deepEqual(await status(), resolved);
  }
  for (const drawer of [null, false, { sessionId: 'unverified' }]) {
    await db.collection('mobile_sales').updateOne({ _id: journal._id }, { $set: { drawer } });
    assert.equal((await status()).returnIds, undefined);
    assert.equal((await confirm()).status, 409);
  }
  await db.collection('mobile_sales').updateOne({ _id: journal._id }, { $unset: { drawer: 1 } });
  assert.deepEqual((await status()).returnIds, resolved.returnIds);
  const complete = await reviews.findOne({ _id: claim._id });
  // A restored bill may lack a refund that the handset has already finalized.
  // Warn on both phones without offering another payout.
  await bills.updateOne(key, { $unset: { return_refund_transactions: 1, items_return: 1 } });
  const restored = await bills.findOne(key);
  const withoutDraft = { ...complete };
  delete withoutDraft.payload;
  for (const reviewCopy of [complete, withoutDraft]) {
    await reviews.replaceOne(claimKey, reviewCopy);
    for (const receipt of [await status(), await replacementPhone(actor)]) {
      assert.equal(receipt.refundReviewRequired, true);
      for (const field of ['returnJournal', 'pendingRefund', 'cashStatus', 'recordedCash', 'returnIds'])
        assert.equal(receipt[field], undefined);
    }
    assert.deepEqual(await replacementPhone(restricted), originalReceipt);
    assert.deepEqual(await replacementPhone(actor, '0'), originalReceipt);
    assert.equal((await confirm()).status, 409);
    assert.deepEqual(await reviews.findOne(claimKey), reviewCopy);
    assert.deepEqual(await bills.findOne(key), restored);
    assert.equal(await stock(), opening);
    assert.equal(await db.collection('stocklogs').countDocuments(), logs);
    assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
  }
  await bills.replaceOne(key, recorded);
  await reviews.replaceOne(claimKey, complete);
  for (const patch of [
    { device: 'unrelated-device' },
    { branchId: new ObjectId() },
    { userId: new ObjectId() },
    { license: new ObjectId() },
    { transfer: { mode: 'digital' } },
    { replacement: { receipt: 'EX-test' } },
  ]) {
    await reviews.updateOne(claimKey, { $set: patch });
    assert.deepEqual(await replacementPhone(actor), {
      ...originalReceipt,
      refundReviewRequired: true,
    });
    await reviews.replaceOne(claimKey, complete);
  }
  await verifyQuantityConflicts();
  // Earlier servers finalized cash refunds by retiring the draft selection.
  // Only the exact saved outcome and matching journal/ledger may prove a replay.
  await reviews.updateOne({ _id: claim._id }, { $unset: { payload: 1 } });
  const archived = await reviews.findOne({ _id: claim._id });
  assert.deepEqual((await status()).returnIds, resolved.returnIds);
  assert.deepEqual((await confirm()).data, first.data);
  assert.deepEqual(await reviews.findOne({ _id: claim._id }), archived);
  await verifyPaymentConflicts();
  await bills.updateOne(key, { $set: secondReturn(10.5) });
  assert.equal((await check()).status, 200);
  assert.deepEqual((await confirm()).data, first.data);
  assert.deepEqual((await status()).returnIds, resolved.returnIds);
  await bills.replaceOne(key, recorded);
  // A completed review with a conflicting posting must not disappear silently.
  for (const patch of [
    { 'outcome.amount': 1049 },
    { 'outcome.returnId': 'wrong' },
    { 'outcome.review': String(new ObjectId()) },
    { amount: 'unknown' },
    { recovery: { review: String(claim._id), amount: 1050, digital: 1, cash: 1049 } },
  ]) {
    await reviews.updateOne(claimKey, { $set: patch });
    const disputed = await reviews.findOne(claimKey);
    const flagged = await status();
    assert.deepEqual(await replacementPhone(actor), {
      ...originalReceipt,
      refundReviewRequired: true,
    });
    assert.equal(flagged.refundReviewRequired, true);
    for (const field of ['recordedCash', 'returnIds', 'returnJournal', 'cashStatus', 'pendingRefund'])
      assert.equal(flagged[field], undefined);
    assert.equal(flagged.lines[0].returnKey, undefined);
    assert.equal((await check()).status, 409);
    assert.equal((await confirm()).status, 409);
    assert.deepEqual(await reviews.findOne(claimKey), disputed);
    assert.deepEqual(await bills.findOne(key), recorded);
    await reviews.replaceOne(claimKey, archived);
  }
  assert.deepEqual(await status(), resolved);
  // A partial restore can retain the first posting but drop a later one.
  const lostId = new ObjectId();
  const lost = {
    ...complete,
    _id: lostId,
    outcome: { review: String(lostId), amount: 1050, returnId: 'RFS' + new ObjectId() },
  };
  await reviews.insertOne(lost);
  const partial = await status();
  assert.equal(partial.refundReviewRequired, true);
  assert.deepEqual(partial.recordedCash, resolved.recordedCash);
  assert.deepEqual(partial.returnIds, resolved.returnIds);
  assert.equal(partial.returnJournal, undefined);
  assert.equal(partial.lines[0].returnKey, undefined);
  assert.deepEqual(await replacementPhone(actor), replacement);
  assert.deepEqual(await bills.findOne(key), recorded);
  await reviews.deleteOne({ _id: lostId });
  // A second, disputed posting must not hide the verified first one.
  const disputed = { ...complete, _id: new ObjectId(), amount: 10.49 };
  const disputedKey = { _id: disputed._id };
  await reviews.insertOne(disputed);
  assert.deepEqual(await status(), resolved); // No ledger link, no warning.
  await bills.updateOne(key, {
    $push: { return_refund_transactions: { mobile_review_id: String(disputed._id) } },
  });
  const mixed = await status();
  assert.equal(mixed.refundReviewRequired, true);
  assert.deepEqual(mixed.recordedCash, resolved.recordedCash);
  assert.deepEqual(mixed.returnIds, resolved.returnIds);
  assert.equal(mixed.returnJournal, undefined);
  await reviews.replaceOne(claimKey, claim);
  const held = await status();
  assert.equal(held.refundReviewRequired, true);
  assert.equal(held.pendingRefund, undefined);
  assert.equal(held.cashStatus, undefined);
  assert.equal(held.returnJournal, undefined);
  assert.deepEqual(await reviews.findOne(claimKey), claim);
  assert.deepEqual(await reviews.findOne(disputedKey), disputed);
  await reviews.deleteOne(disputedKey);
  await reviews.replaceOne(claimKey, archived);
  await bills.replaceOne(key, recorded);
  // Without a draft, a matching transaction amount alone is insufficient.
  for (const patch of [
    { 'items_return.0.returnArray.returnValue.0.return_id': 'RFS' + new ObjectId() },
    { 'items_return.0.returnArray.returnValue.0.line_id': 'other-preparation' },
    { 'items_return.0.returnArray.returnValue.0.refund_condition': 'damaged' },
    { 'items_return.0.returnArray.returnValue.0.item_id': new ObjectId() },
    { 'items_return.0.returnArray.returnValue.0.item_quantity': 0 },
    { 'items_return.0.returnArray.returnValue.0.item_quantity': 2 },
    { 'items_return.0.returnArray.returnValue.0.item_quantity': 3 },
    { 'items_return.0.returnArray.returnValue.0.line_id': 'invalid key' },
  ]) {
    await bills.updateOne(key, { $set: patch });
    const mismatch = await status();
    assert.equal(mismatch.returnIds, undefined);
    assert.equal(mismatch.refundReviewRequired, true);
    assert.equal((await check()).status, 409);
    assert.equal((await confirm()).status, 409);
    assert.deepEqual(await reviews.findOne({ _id: claim._id }), archived);
    await bills.replaceOne(key, recorded);
  }
  for (const fields of [
    { state: 'processing' },
    { payload: null },
    { payload: {} },
    { payload: { sales_id: String(new ObjectId()) } },
    { 'outcome.review': String(new ObjectId()) },
    { 'outcome.amount': 1049 },
    { 'outcome.returnId': 'wrong' },
    { 'outcome.digital': 1050 },
    { 'outcome.status': 'pending' },
    { journal: '0'.repeat(64) },
  ]) {
    await reviews.updateOne({ _id: claim._id }, { $set: fields });
    assert.equal((await status()).returnIds, undefined);
    assert.equal((await confirm()).status, 409);
    await reviews.replaceOne({ _id: claim._id }, archived);
  }
  await reviews.replaceOne({ _id: claim._id }, complete);
  for (const patch of [
    { 'payload.items_return.0.item_quantity': 2 },
    { 'payload.items_return.0.line_id': 'other-preparation' },
    { device: 'another-phone' },
    { branchId: new ObjectId() },
    { userId: new ObjectId() },
    { 'outcome.returnId': 'wrong' },
    { 'outcome.amount': 1049 },
  ]) {
    await reviews.updateOne({ _id: claim._id }, { $set: patch });
    assert.equal((await status()).returnIds, undefined);
    await reviews.replaceOne({ _id: claim._id }, complete);
  }
  await bills.updateOne(key, { $set: { 'return_refund_transactions.0.amount': 10.501 } });
  assert.equal((await status()).returnIds, undefined);
  await bills.replaceOne(key, recorded);
  assert.deepEqual((await confirm()).data, first.data);
  assert.equal((await reviews.findOne({ _id: claim._id })).state, 'complete');
  assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
  assert.equal(await db.collection('stocklogs').countDocuments(), logs);
  assert.equal(await stock(), opening);
  assert.deepEqual(await bills.findOne(key), recorded);
});
test('held mobile payments stay unresolved across replay and settings recovery', async () => {
  const journal = db.collection('mobile_sales');
  const paid = sale({ receipt: 'HELD-JOURNAL' });
  const body = { idempotencyKey: paid.id, sale: paid };
  const id = mobile.hash([branch.license, branch._id, device.device_id, paid.id].join(':'));
  const hold = async () => {
    assert.equal(
      (await journal.updateOne({ _id: id }, { $set: { policyReview: true } })).matchedCount,
      1
    );
  };
  await assert.rejects(
    mobile.ingest({ ...req, body }, { afterEffects: hold }),
    (error) => error.status === 409
  );
  const pending = await journal.findOne({ _id: id });
  assert.equal(pending.state, 'pending');
  const quantity = async () =>
    (await db.collection('items').findOne({ _id: item._id })).available_quantity;
  const before = await quantity();
  const invoices = await db.collection('sales').countDocuments();
  assert.equal((await call('/mobile/v1/sales', body)).status, 409);
  const stale = { ...pending };
  delete stale.policyReview;
  await assert.rejects(
    mobile.finish(db, stale, await mobile.context(req)),
    (error) => error.status === 409
  );
  // Rows on hold must not consume the entire recovery page.
  const held = Array.from({ length: 50 }, () => ({
    _id: crypto.randomUUID(),
    license: branch.license,
    branchId: branch._id,
    userId: user._id,
    state: 'pending',
    policyReview: true,
    sale: { receipt: 'Awaiting reconciliation' },
  }));
  await journal.insertMany(held);
  const another = sale({ receipt: 'ELIGIBLE-RETRY' });
  await assert.rejects(
    mobile.ingest(
      { ...req, body: { idempotencyKey: another.id, sale: another } },
      {
        afterEffects: () => {
          throw Error('stop before completion');
        },
      }
    ),
    /stop before completion/
  );
  const branches = db.collection('branches');
  const saved = await branches.findOne({ _id: branch._id });
  await branches.updateOne({ _id: branch._id }, { $set: { module_mobile_pos_enable: false } });
  try {
    assert.equal((await call('/mobile/v1/recover', {})).status, 403);
    assert.equal((await journal.findOne({ 'sale.id': another.id })).state, 'pending');
  } finally {
    await branches.replaceOne({ _id: branch._id }, saved);
  }
  const recovery = await call('/mobile/v1/recover', {});
  assert.equal(recovery.status, 200);
  assert.equal(recovery.data.recovered, 1);
  assert.deepEqual(await journal.findOne({ _id: id }), pending);
  assert.equal((await journal.findOne({ 'sale.id': another.id })).state, 'complete');
  await journal.updateOne({ _id: id }, { $set: { state: 'complete' } });
  const stored = await journal.findOne({ _id: id });
  assert.equal((await call('/mobile/v1/sales', body)).status, 409);
  const settings = await call('/mobile/v1/settings');
  assert.ok(settings.data.attention.some((row) => row._id === id && row.policyReview === true));
  const jobs = await db.collection('printjobs').countDocuments();
  const print = await call('/mobile/v1/print-jobs', {
    id: 'receipt:' + paid.id,
    saleId: paid.id,
    document: 'receipt',
  });
  assert.equal(print.status, 409);
  assert.equal(await db.collection('printjobs').countDocuments(), jobs);
  const receipts = await call('/mobile/v1/receipts?q=HELD-JOURNAL');
  assert.equal(receipts.status, 200);
  assert.equal(
    receipts.data.receipts.some((row) => row.receipt === paid.receipt),
    false
  );
  if (process.env.MOBILE_PLAYWRIGHT_PATH) {
    const { chromium } = require(process.env.MOBILE_PLAYWRIGHT_PATH);
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext();
      await context.addCookies([
        { name: 'jwt', value: token, url: base, httpOnly: true, sameSite: 'Lax' },
      ]);
      const page = await context.newPage();
      await page.goto(base + '/mobile-pos-setup');
      const warning = page.locator('#attention p').filter({ hasText: paid.receipt });
      await warning.waitFor({ state: 'visible', timeout: 8000 });
      assert.match(await warning.innerText(), /pending.*original till/);
      await warning.screenshot({ path: path.join(output, 'held-payment.png') });
    } finally {
      await browser.close();
    }
  }
  assert.deepEqual(await journal.findOne({ _id: id }), stored);
  assert.equal(await quantity(), before - 2);
  assert.equal(await db.collection('sales').countDocuments(), invoices + 1);
});

test(
  'settings distinguishes held receipts from visible interrupted sales without clearing unsaved settings',
  { skip: !process.env.MOBILE_PLAYWRIGHT_PATH },
  async (t) => {
    const journal = db.collection('mobile_sales');
    const held = Array.from({ length: 105 }, (_, i) => ({
      _id: '00000000' + String(i).padStart(56, '0'),
      license: branch.license,
      branchId: branch._id,
      userId: user._id,
      state: 'pending',
      policyReview: true,
      sale: { receipt: 'HOLD-' + i },
    }));
    const foreign = {
      ...held[0],
      _id: '0'.repeat(63) + 'a',
      branchId: new ObjectId(),
      sale: { receipt: 'FOREIGN' },
    };
    await journal.insertMany([...held, foreign]);
    const interrupted = async (name) => {
      const paid = sale({ receipt: name });
      await assert.rejects(
        mobile.ingest(
          { ...req, body: { idempotencyKey: paid.id, sale: paid } },
          {
            afterEffects: () => {
              throw Error('stop before completion');
            },
          }
        ),
        /stop before completion/
      );
      return journal.findOne({ 'sale.id': paid.id });
    };
    const eligible = await interrupted('RESUME-VISIBLE');
    const { chromium, expect } = require(
      process.env.MOBILE_PLAYWRIGHT_PATH.replace(/playwright$/, '@playwright/test')
    );
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 1024, height: 760 } });
    await context.addCookies([
      { name: 'jwt', value: token, url: base, httpOnly: true, sameSite: 'Lax' },
    ]);
    const page = await context.newPage();
    await page.goto(base + '/mobile-pos-setup');
    const recover = page.locator('#recover'),
      list = page.locator('#attention');
    await expect(list.locator('p')).toHaveCount(100);
    await page.locator('#till').fill('QA unsaved');
    const section = page.locator('#attention-section');
    await section.screenshot({ path: path.join(output, 'held-only.png') });
    await expect(recover).toBeHidden();
    const more = page.locator('#attention-more');
    await expect(more).toBeVisible();
    await more.click();
    await expect(list).toContainText('RESUME-VISIBLE');
    await expect(list).not.toContainText('FOREIGN');
    await expect(list.locator('p').filter({ hasText: 'HOLD-' })).toHaveCount(105);
    await expect(recover).toBeEnabled();
    await expect(list.locator('p').filter({ hasText: 'RESUME-VISIBLE' })).toBeInViewport();
    await section.screenshot({ path: path.join(output, 'mixed.png') });
    for (const journals of [null, [], [eligible._id, eligible._id], ['$bad'], [{}]])
      assert.equal((await call('/mobile/v1/recover', { journals })).status, 400);
    const hidden = await interrupted('NOT-IN-VIEW');
    const facts = () =>
      Promise.all(
        ['sales', 'stocklogs', 'items', 'cashregister'].map((n) =>
          db.collection(n).find().sort({ _id: 1 }).toArray()
        )
      );
    const before = await facts();
    const resumed = page.waitForResponse((r) => r.url().endsWith('/mobile/v1/recover'));
    await recover.click();
    const response = await resumed;
    assert.equal(response.status(), 200);
    assert.equal((await response.json()).recovered, 1);
    await expect(page.locator('#till')).toHaveValue('QA unsaved');
    assert.equal((await journal.findOne({ _id: eligible._id })).state, 'complete');
    assert.deepEqual(await journal.findOne({ _id: hidden._id }), hidden);
    assert.deepEqual(await facts(), before);
    assert.equal(
      await journal.countDocuments({
        _id: { $in: held.map((r) => r._id) },
        state: 'pending',
        policyReview: true,
      }),
      held.length
    );
  }
);

for (const field of ['drawer', 'cashDecision']) {
  test('handset retry preserves a pending payment bound to ' + field, async () => {
    const journal = db.collection('mobile_sales');
    const paid = sale({ receipt: 'BOUND-' + field });
    const body = { idempotencyKey: paid.id, sale: paid };
    const counts = async () => ({
      invoices: await db.collection('sales').countDocuments(),
      stock: (await db.collection('items').findOne({ _id: item._id })).available_quantity,
      movements: await db.collection('stocklogs').countDocuments(),
      customers: await db.collection('customers').countDocuments(),
    });
    const before = await counts();
    await assert.rejects(
      mobile.ingest({ ...req, body }, {
        Sale: {
          findById() {
            throw Error('interrupted before invoice');
          },
        },
      }),
      /interrupted before invoice/
    );
    const stale = await journal.findOne({ 'sale.id': paid.id });
    const filter = { _id: stale._id };
    const binding = field === 'drawer'
      ? { sessionId: String(new ObjectId()) }
      : { _id: crypto.randomUUID() };
    await journal.updateOne(filter, { $set: { [field]: binding } });
    const pending = await journal.findOne(filter);
    const recovery = await call('/mobile/v1/recover', { journals: [stale._id] });
    assert.equal(recovery.data.recovered, 0);
    const retry = await call('/mobile/v1/sales', body);
    const after = await counts();
    assert.deepEqual({ status: retry.status, ...after }, { status: 409, ...before });
    await assert.rejects(
      mobile.finish(db, stale, await mobile.context(req)),
      (error) => error.status === 409
    );
    assert.deepEqual(await journal.findOne(filter), pending);
    assert.deepEqual(await counts(), before);
  });
}

test('cash approval from another server version cannot be silently discarded', async () => {
  const paid = sale({ receipt: 'APPROVED-OFFLINE' });
  const body = { idempotencyKey: paid.id, sale: paid, cashDecision: crypto.randomUUID() };
  assert.equal((await call('/mobile/v1/sales', body)).status, 409);
  assert.equal(await db.collection('mobile_sales').findOne({ 'sale.id': paid.id }), null);
});

test('a cash approval added during completion keeps the original effects pending', async () => {
  const journal = db.collection('mobile_sales');
  const paid = sale({ receipt: 'LATE-BINDING' });
  const body = { idempotencyKey: paid.id, sale: paid };
  const filter = { 'sale.id': paid.id };
  const decision = crypto.randomUUID();
  const quantity = async () =>
    (await db.collection('items').findOne({ _id: item._id })).available_quantity;
  const before = await quantity();
  const logs = await db.collection('stocklogs').countDocuments();
  await assert.rejects(
    mobile.ingest({ ...req, body }, {
      afterEffects: async () => {
        const result = await journal.updateOne(filter, { $set: { cashDecision: { _id: decision } } });
        assert.equal(result.matchedCount, 1);
      },
    }),
    (error) => error.status === 409
  );
  const pending = await journal.findOne(filter);
  assert.equal(pending.state, 'pending');
  const approved = { ...body, cashDecision: decision };
  assert.equal((await call('/mobile/v1/sales', approved)).status, 409);
  assert.equal((await call('/mobile/v1/sales', body)).status, 409);
  assert.deepEqual(await journal.findOne(filter), pending);
  // Model the original server completing its own decision before a lost-reply replay.
  await journal.updateOne(filter, { $set: { state: 'complete' } });
  const again = await call('/mobile/v1/sales', approved);
  assert.equal(again.status, 200);
  assert.deepEqual(again.data, pending.ack);
  const changed = { ...body, cashDecision: crypto.randomUUID() };
  assert.equal((await call('/mobile/v1/sales', changed)).status, 409);
  assert.equal(await quantity(), before - 2);
  assert.equal(await db.collection('stocklogs').countDocuments(), logs + 1);
  assert.equal(
    await db.collection('sales').countDocuments({ billing_transaction_id: 'mobile:' + pending._id }),
    1
  );
});

test('a cash approval requirement on the catalogue survives a server rollback', async () => {
  const grants = db.collection('mobile_grants');
  const paid = sale({ receipt: 'BOUND-GRANT' });
  const filter = { _id: paid.snapshotVersion };
  const original = await grants.findOne(filter);
  try {
    for (const mode of ['online', 'till']) {
      await grants.updateOne(filter, { $set: { 'shop.capabilities.cashAuthorization': mode } });
      const reply = await call('/mobile/v1/sales', { idempotencyKey: paid.id, sale: paid });
      assert.equal(reply.status, 409);
      assert.equal(await db.collection('mobile_sales').findOne({ 'sale.id': paid.id }), null);
    }
  } finally {
    await grants.replaceOne(filter, original);
  }
});
