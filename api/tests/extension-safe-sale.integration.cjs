'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createStartupGuard } = require('../../src/extension-startup');

test('a cashier can retry an ordinary cash sale during interrupted extension recovery', async (t) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'safe-sale-'));
  const root = path.join(profile, 'extensions');
  fs.mkdirSync(root);
  const pending = path.join(root, '.activation-request.json');
  const fragment = '{"version":"1.1.0",';
  fs.writeFileSync(pending, fragment);
  const mongo = await MongoMemoryServer.create();
  let server;
  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    await mongo.stop();
    fs.rmSync(profile, { recursive: true, force: true });
  });
  const secret = crypto.randomBytes(32).toString('hex');
  Object.assign(process.env, {
    NODE_ENV: 'test',
    MONGODB_URI: mongo.getUri('safe_sale'),
    JWT_SECRET: secret,
    SESSION_SECRET: secret,
    POSNIC_EXTENSIONS_ROOT: root,
    POSNIC_EXTENSIONS_PUBLIC_KEY_FILE: path.join(profile, 'missing.pub'),
  });
  delete process.env.POSNIC_EXTENSIONS_PUBLIC_KEY;
  const localFetch = global.fetch;
  const outbound = [];
  t.mock.method(global, 'fetch', async () => {
    outbound.push('external request');
    throw Error('offline');
  });
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const Base = require('../src/models/base.model');
  Base.mongoClient = mongoose.connection.getClient();
  Base.database = db;
  const license = new ObjectId(), branch = new ObjectId(), user = new ObjectId(), item = new ObjectId();
  const scope = { license, branch_id: branch };
  await db.collection('branches').insertOne({ _id: branch, license, branch_name: 'Test', currency: 'INR' });
  await db.collection('users').insertOne({
    _id: user, license, role: 'cashier', usertype: 'cashier', username: 'cashier',
    isActive: true, status: 'active', branch_access: [{ branch_id: branch }],
    access: { sales: { read: true, write: true }, item: { read: true } },
  });
  await db.collection('items').insertOne({
    ...scope, _id: item, name: 'Marker', itemid: 'M1', selling_price: 45, mrp_price: 45,
    company_price: 25, available_quantity: 10, track_inventory: true, tax: 0, tax_type: 'inclusive',
  });

  const app = express();
  for (let i = 0; i < 2; i++) assert.equal(createStartupGuard(profile).begin(root), null);
  app.locals.extensionSafeReason = createStartupGuard(profile).begin(root);
  assert.equal(app.locals.extensionSafeReason, 'interrupted');
  app.locals.extensionSafeMode = !!app.locals.extensionSafeReason;
  const loader = require('../src/services/extension-package-loader');
  const boot = await loader.initializeInstalledExtensions({ db, safeMode: app.locals.extensionSafeMode });
  assert.equal(boot.safeMode, true);
  app.use(express.json(), require('../src/db/request-db').attachDb);
  app.use('/api/extensions/v1', require('../src/routes/extensions.routes'));
  app.use('/api/sales', require('../src/routes/sales.routes'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const headers = {
    authorization: 'Bearer ' + jwt.sign({ id: String(user) }, secret, { expiresIn: '5m' }),
    'x-branch-id': String(branch),
    'content-type': 'application/json',
  };
  const state = await localFetch(origin + '/api/extensions/v1/', { headers, redirect: 'error' });
  assert.equal(state.status, 200);
  const inventory = await state.json();
  assert.equal(inventory.safeReason, 'interrupted');
  assert.deepEqual(inventory.extensions, []);
  const body = JSON.stringify({
    billing_transaction_id: 'safe-cash-1', payment_mode: 'Cash', multi_payment: { Cash: 90 },
    sales_total: 90, items: [{ item_id: String(item), item_name: 'Marker', item_quantity: 2,
      item_price_total: 90, sale_inline_item_price: 45, tax: 0, tax_type: 'inclusive' }],
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await localFetch(origin + '/api/sales', { method: 'POST', headers, body, redirect: 'error' });
    const result = await response.json();
    assert.equal(response.status, 200, result.message);
    const bills = await db.collection('sales').find(scope).toArray();
    assert.equal(bills.length, 1);
    assert.equal(bills[0].billing_transaction_id, 'safe-cash-1');
    assert.equal(bills[0].payment_status, 'Paid');
    assert.equal(bills[0].sales_total, 90);
    assert.equal((await db.collection('items').findOne({ ...scope, _id: item })).available_quantity, 8);
    assert.equal(fs.readFileSync(pending, 'utf8'), fragment);
  }
  assert.deepEqual(outbound, []);
});
