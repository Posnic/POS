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
  const byBill = await mobile.receipts({ ...req, query: { q: saved.sales_id.toLowerCase() } });
  assert.equal(byBill.receipts.length, 1);
  assert.equal(byBill.receipts[0].receipt, s.receipt);
  assert.equal(byBill.receipts[0].billNumber, saved.sales_id);
  assert.equal(byBill.receipts[0].lines[0].amount, 3500);
  assert.equal(byBill.receipts[0].received, undefined);
  assert.equal(byBill.receipts[0].reference, undefined);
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
      await db.collection('items').updateOne(
        { _id: item._id },
        {
          $set: { image: '/uploads/mobile-test-image.png' },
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
      const searchCustomer = process.env.MOBILE_CUSTOMER_LOOKUP === '1';
      if (!searchCustomer) await context.setOffline(true);
      await page.getByTestId('view-cart').click();
      if (searchCustomer) {
        await db
          .collection('customers')
          .insertOne({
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
        await context.setOffline(true);
      }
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
      const saved = await db.collection('sales').findOne({ sales_total: 12.6 });
      assert.ok(saved);
      assert.equal(saved.payment_mode, 'Cash');
      if (searchCustomer) assert.equal(saved.customer_name, 'Tea shopper');
      await page.screenshot({
        path: path.join(output, 'mobile-pos-live-sale.png'),
      });
      const receiptNumber = await page.getByTestId('receipt-number').innerText();
      const cloudIntent = await db
        .collection('mobile_sales')
        .findOne({ 'sale.receipt': receiptNumber });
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
  assert.deepEqual(await onReplacement('0'), plain);
  assert.deepEqual(await onReplacement(), { ...plain, refundReviewRequired: true });
  const [first, second] = await Promise.all([read(), read()]);
  assert.deepEqual(first.pendingRefund, {
    review: String(claim._id),
    amount: 1050,
    cash: 1050,
    digital: 0,
  });
  assert.equal(first.returnJournal, undefined);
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
      mismatch.amount ? { ...plain, refundReviewRequired: true } : plain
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
    assert.equal(ambiguous.status, 409);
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
  // A restore may retain the bill's unfinished refund while losing the
  // handset review. Keep the warning without exposing a retry key or amount.
  await reviews.updateOne(closedKey, { $set: { journal: 'missing' } });
  const detached = await reviews.findOne(closedKey);
  const pendingMarker = {
    return_id: recorded.return_refund_transactions[0].return_id,
    started_at: new Date(),
  };
  for (const marker of [pendingMarker, null, false]) {
    await bills.updateOne(key, { $set: { refund_reconciliation_pending: marker } });
    const unfinished = await bills.findOne(key);
    const disputed = await status();
    assert.equal(disputed.refundReviewRequired, true, 'unfinished cash refund without a review');
    for (const field of ['returnJournal', 'pendingRefund', 'cashStatus', 'recordedCash', 'returnIds'])
      assert.equal(disputed[field], undefined);
    assert.deepEqual(await replacementPhone(restricted), originalReceipt);
    assert.equal((await confirm()).status, 409);
    assert.deepEqual(await reviews.findOne(closedKey), detached);
    assert.deepEqual(await bills.findOne(key), unfinished);
    assert.equal(await stock(), opening);
    assert.equal(await db.collection('stocklogs').countDocuments(), logs);
    assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
  }
  await reviews.replaceOne(closedKey, claim);
  await bills.updateOne(key, { $set: { refund_reconciliation_pending: pendingMarker } });
  const incomplete = await status();
  assert.equal(incomplete.refundReviewRequired, true);
  assert.equal(incomplete.pendingRefund, undefined);
  assert.equal(incomplete.cashStatus, undefined);
  assert.equal(incomplete.returnJournal, undefined);
  await bills.updateOne(key, { $set: { branch_id: new ObjectId() } });
  assert.equal((await status()).refundReviewRequired, undefined);
  await bills.replaceOne(key, recorded);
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
  // A restore can pair a valid posting with the wrong sale revision.
  const bound = { ...claim, cashReview: 1, digest: journal.digest };
  const originalJournal = await db.collection('mobile_sales').findOne({ _id: journal._id });
  for (const reviewRow of [
    { ...bound, digest: '0'.repeat(64) },
    { ...claim, cashReview: 1 },
    { ...claim, digest: journal.digest },
    { ...bound, cashReview: 0 },
  ]) {
    await reviews.replaceOne(closedKey, reviewRow);
    assert.equal((await check()).status, 409, 'stale refund review');
    assert.equal((await confirm()).status, 409);
    const disputed = await status();
    assert.equal(disputed.refundReviewRequired, true);
    for (const field of ['returnJournal', 'pendingRefund', 'cashStatus', 'recordedCash', 'returnIds'])
      assert.equal(disputed[field], undefined);
    assert.deepEqual(await reviews.findOne(closedKey), reviewRow);
    assert.deepEqual(await bills.findOne(key), recorded);
    assert.deepEqual(await db.collection('mobile_sales').findOne({ _id: journal._id }), originalJournal);
    assert.equal(await stock(), opening);
  }
  await reviews.replaceOne(closedKey, bound);
  // An incomplete restore can retain both original digest fields and alter
  // the sale itself, including its currency or staff attribution.
  const restoredSales = db.collection('mobile_sales');
  const restoredKey = { _id: journal._id };
  for (const changed of [
    { 'sale.currency': 'USD' },
    { 'sale.staffId': String(new ObjectId()) },
    { 'sale.branchId': String(new ObjectId()) },
    { 'sale.payment.received': 3000, 'sale.payment.change': 900 },
  ]) {
    await restoredSales.updateOne(restoredKey, { $set: changed });
    try {
      assert.equal((await check()).status, 409, Object.keys(changed).join());
      assert.equal((await confirm()).status, 409);
      const held = await status();
      assert.equal(held.refundReviewRequired, true);
      for (const field of ['returnJournal', 'pendingRefund', 'cashStatus', 'recordedCash', 'returnIds'])
        assert.equal(held[field], undefined);
      assert.deepEqual(await reviews.findOne(closedKey), bound);
      assert.deepEqual(await bills.findOne(key), recorded);
      assert.equal(await stock(), opening);
      assert.equal(await db.collection('stocklogs').countDocuments(), logs);
      assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
    } finally {
      await restoredSales.replaceOne(restoredKey, originalJournal);
    }
  }
  assert.deepEqual((await status()).cashStatus, recoverable.cashStatus);
  await reviews.replaceOne(closedKey, claim);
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
  const weighedSale = structuredClone(journal.sale);
  Object.assign(weighedSale.cart.lines[0], { quantityScale: 1000, quantity: 0.3 });
  await journalStore.updateOne(journalKey, { $set: {
    'lines.0.quantityScale': 1000, 'lines.0.quantity': 0.3,
    sale: weighedSale, digest: mobile.hash(mobile.canonical(weighedSale)),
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
    assert.equal((await check()).status, 409);
    assert.equal((await confirm()).status, 409);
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
  // A request can outlive access while reading the already posted refund.
  const phones = db.collection('handsets');
  const phoneKey = { device_id: device.device_id };
  const staffKey = { _id: user._id };
  const find = collection.findOne;
  for (const [store, query, change] of [
    [phones, phoneKey, { revoked: true }],
    [phones, phoneKey, { branch_id: String(new ObjectId()) }],
    [phones, phoneKey, { user_id: String(new ObjectId()) }],
    [users, staffKey, { usertype: 'custom', 'access.pos.refund': false }],
    [users, staffKey, { activate: false }],
    [users, staffKey, { branch_id: new ObjectId(), branch_access: [] }],
    [users, staffKey, { 'access.pos.refund_max_amount': 10 }],
    [branches, { _id: branch._id }, { cash_register_enable: true }],
  ]) {
    const saved = await store.findOne(query);
    await reviews.replaceOne(claimKey, bound);
    let changed = false;
    const race = t.mock.method(collection, 'findOne', async function (filter, ...args) {
      const doc = await find.call(this, filter, ...args);
      if (!changed && this.collectionName === 'sales' && doc?.return_refund_transactions &&
          filter.return_refund_lock && !args[0]?.projection) {
        changed = true;
        await store.updateOne(query, { $set: change });
      }
      return doc;
    });
    try {
      const denied = await check();
      assert.equal(changed, true);
      assert.equal(denied.status, 403, Object.keys(change).join());
      assert.deepEqual(await reviews.findOne(claimKey), bound);
      assert.deepEqual(await bills.findOne(key), recorded);
      assert.equal(await stock(), opening);
      assert.equal(await db.collection('stocklogs').countDocuments(), logs);
      assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
    } finally {
      race.mock.restore();
      await store.replaceOne(query, saved);
    }
  }
  // A completed posting survives revocation during the final database read.
  // Only a newly authorized request may obtain its handover confirmation.
  await reviews.replaceOne(claimKey, bound);
  const savedPhone = await phones.findOne(phoneKey);
  let revoked = false;
  const lastRead = t.mock.method(collection, 'findOne', async function (filter, ...args) {
    const doc = await find.call(this, filter, ...args);
    if (!revoked && this.collectionName === reviews.collectionName &&
        String(filter._id) === review && filter.state === 'complete' && doc?.outcome) {
      revoked = true;
      await phones.updateOne(phoneKey, { $set: { revoked: true } });
    }
    return doc;
  });
  try {
    const result = await confirm();
    assert.equal(revoked, true);
    assert.equal(result.status, 403);
    assert.equal(result.data.returnId, undefined);
  } finally {
    lastRead.mock.restore();
    await phones.replaceOne(phoneKey, savedPhone);
  }
  const completed = await reviews.findOne(claimKey);
  assert.equal(completed.state, 'complete');
  assert.deepEqual(completed.outcome, posted);
  assert.equal((await check()).status, 200);
  assert.deepEqual(await reviews.findOne(claimKey), completed);
  assert.deepEqual(await bills.findOne(key), recorded);
  assert.equal(await stock(), opening);
  assert.equal(await db.collection('stocklogs').countDocuments(), logs);
  assert.deepEqual(await db.collection('cashregister').find().toArray(), drawers);
  const conflictingOutcome = { outcome: { ...posted, amount: 1049 } };
  for (const [initial, conflict] of [
    [bound, { digest: '0'.repeat(64) }],
    [claim, { cashReview: 1, digest: journal.digest }],
    [claim, conflictingOutcome],
    [{ ...claim, outcome: posted }, conflictingOutcome],
  ]) {
    await reviews.replaceOne(claimKey, initial);
    let injected = false;
    const race = t.mock.method(collection, 'updateOne', async function (filter, change, ...args) {
      if (
        !injected &&
        this.collectionName === reviews.collectionName &&
        String(filter._id) === review &&
        change.$set?.state === 'complete'
      ) {
        injected = true;
        await update.call(reviews, claimKey, { $set: conflict });
      }
      return update.call(this, filter, change, ...args);
    });
    try {
      assert.equal((await check()).status, 409);
    } finally {
      race.mock.restore();
    }
    assert.equal(injected, true);
    assert.deepEqual(await reviews.findOne(claimKey), { ...initial, ...conflict });
    assert.deepEqual(await bills.findOne(key), recorded);
  }
  await reviews.updateOne(claimKey, { $set: { outcome: posted } });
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
  const reopened = await status();
  assert.equal(reopened.returnJournal, undefined);
  assert.equal(reopened.pendingRefund, undefined);
  assert.equal(reopened.refundReviewRequired, undefined);
  assert.equal(reopened.lines[0].returnKey, undefined);
  assert.deepEqual(reopened.returnIds, [first.data.returnId]);
  assert.deepEqual(reopened.recordedCash, [recoverable.cashStatus]);
  const completedReview = await reviews.findOne(claimKey);
  const wrongSale = { ...completedReview, cashReview: 1, digest: '0'.repeat(64) };
  await reviews.replaceOne(claimKey, wrongSale);
  for (const view of [await status(), await replacementPhone(actor)]) {
    assert.equal(view.refundReviewRequired, true);
    assert.equal(view.recordedCash, undefined);
    assert.equal(view.returnIds, undefined);
  }
  assert.equal((await check()).status, 409);
  assert.deepEqual(await reviews.findOne(claimKey), wrongSale);
  await reviews.replaceOne(claimKey, completedReview);
  const replacement = await replacementPhone(actor);
  assert.deepEqual(replacement.recordedCash, reopened.recordedCash);
  assert.deepEqual(replacement.returnIds, reopened.returnIds);
  assert.equal(replacement.refundReviewRequired, true);
  for (const field of ['returnJournal', 'pendingRefund', 'cashStatus'])
    assert.equal(replacement[field], undefined);
  assert.equal(replacement.lines[0].returnKey, undefined);
  assert.equal((await replacementPhone(restricted)).recordedCash, undefined);
  assert.equal((await replacementPhone(actor, '0')).recordedCash, undefined);
  assert.deepEqual(await bills.findOne(key), recorded);
  assert.equal(reopened.cashStatus, undefined);
  assert.deepEqual((await findBill())[0].returnIds, reopened.returnIds);
  // A paid journal may survive while the bill is being reconciled.
  // Neither device can verify a payout against an unfinished bill.
  const completedClaim = await reviews.findOne({ _id: claim._id });
  await bills.updateOne(key, {
    $unset: { currencyCode: '', currencyDigits: '', cash_received: '', change_due: '' },
  });
  assert.deepEqual(await status(), reopened);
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
    assert.deepEqual(await status(), reopened);
  }
  const oldClient = await call('/mobile/v1/receipts?q=QA-RETURN-052&digital=1');
  assert.equal(oldClient.data.receipts[0].returnIds, undefined);
  for (const drawer of [null, false, { sessionId: 'unverified' }]) {
    await db.collection('mobile_sales').updateOne({ _id: journal._id }, { $set: { drawer } });
    assert.equal((await status()).returnIds, undefined);
    assert.equal((await confirm()).status, 409);
  }
  await db.collection('mobile_sales').updateOne({ _id: journal._id }, { $unset: { drawer: 1 } });
  assert.deepEqual((await status()).returnIds, reopened.returnIds);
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
  assert.deepEqual((await status()).returnIds, reopened.returnIds);
  assert.deepEqual((await confirm()).data, first.data);
  assert.deepEqual(await reviews.findOne({ _id: claim._id }), archived);
  await verifyPaymentConflicts();
  await bills.updateOne(key, { $set: secondReturn(10.5) });
  assert.equal((await check()).status, 200);
  assert.deepEqual((await confirm()).data, first.data);
  assert.deepEqual((await status()).returnIds, reopened.returnIds);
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
  assert.deepEqual(await status(), reopened);
  // A partial restore can retain the first posting but drop a later one.
  const lostId = new ObjectId();
  const lost = {
    ...complete,
    _id: lostId,
    outcome: { review: String(lostId), amount: 1050, returnId: 'RFS' + new ObjectId() },
  };
  await reviews.insertOne(lost);
  assert.deepEqual(await status(), { ...reopened, refundReviewRequired: true });
  assert.deepEqual(await replacementPhone(actor), replacement);
  assert.deepEqual(await bills.findOne(key), recorded);
  await reviews.deleteOne({ _id: lostId });
  // A second, disputed posting must not hide the verified first one.
  const disputed = { ...complete, _id: new ObjectId(), amount: 10.49 };
  const disputedKey = { _id: disputed._id };
  await reviews.insertOne(disputed);
  assert.deepEqual(await status(), reopened); // No ledger link, no warning.
  await bills.updateOne(key, {
    $push: { return_refund_transactions: { mobile_review_id: String(disputed._id) } },
  });
  const mixed = await status();
  assert.equal(mixed.refundReviewRequired, true);
  assert.deepEqual(mixed.recordedCash, reopened.recordedCash);
  assert.deepEqual(mixed.returnIds, reopened.returnIds);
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
  const stored = await db.collection('mobile_sales').findOne({ serverId: saved._id });
  const review = { cashReview: 1, digest: stored.digest };
  const { cashPlanMatches } = require('../src/services/mobile-cash-recovery');
  assert.equal(stored.sale.cart.customer.name, person.name);
  assert.equal(cashPlanMatches(review, stored), true);
  const { savedCashDigest, ...unverified } = stored;
  assert.equal(typeof savedCashDigest, 'string');
  assert.equal(cashPlanMatches(review, unverified), false);
  const changed = { ...stored, digest: '1'.repeat(64) };
  assert.equal(cashPlanMatches({ ...review, digest: changed.digest }, changed), false);
  const altered = structuredClone(stored.sale);
  altered.cart.customer.id = 'branch_' + other._id;
  assert.equal(cashPlanMatches(review, { ...stored, sale: altered }), false);
  altered.cart.customer = stored.sale.cart.customer;
  altered.staffId = String(new ObjectId());
  assert.equal(cashPlanMatches(review, { ...stored, sale: altered }), false);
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
