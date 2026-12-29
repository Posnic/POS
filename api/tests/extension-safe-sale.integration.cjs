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
  const server = require('node:http').createServer();
  t.after(async () => {
    if (server.listening) await new Promise((resolve) => {
      // The offscreen renderer closes in a later hook. Its speculative HTTP
      // connection must not block shutdown of this isolated test server.
      server.close(resolve);
      server.closeAllConnections();
    });
    await mongoose.disconnect();
    await mongo.stop();
    fs.rmSync(profile, { recursive: true, force: true });
  });
  const secret = crypto.randomBytes(32).toString('hex');
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DEMO_MODE: 'false',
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
  const license = new ObjectId(),
    branch = new ObjectId(),
    user = new ObjectId(),
    item = new ObjectId();
  const scope = { license, branch_id: branch };
  await db
    .collection('branches')
    .insertOne({ _id: branch, license, branch_name: 'Test', currency: 'INR' });
  await db.collection('users').insertOne({
    _id: user,
    license,
    role: 'cashier',
    usertype: 'cashier',
    username: 'cashier',
    isActive: true,
    status: 'active',
    branch_access: [{ branch_id: branch }],
    access: { sales: { read: true, write: true }, item: { read: true } },
  });
  await db.collection('items').insertOne({
    ...scope,
    _id: item,
    name: 'Marker',
    itemid: 'M1',
    selling_price: 45,
    mrp_price: 45,
    company_price: 25,
    available_quantity: 10,
    track_inventory: true,
    tax: 0,
    tax_type: 'inclusive',
  });

  const app = express();
  for (let i = 0; i < 2; i++) assert.equal(createStartupGuard(profile).begin(root), null);
  app.locals.extensionSafeReason = createStartupGuard(profile).begin(root);
  assert.equal(app.locals.extensionSafeReason, 'interrupted');
  app.locals.extensionSafeMode = !!app.locals.extensionSafeReason;
  const loader = require('../src/services/extension-package-loader');
  const boot = await loader.initializeInstalledExtensions({
    db,
    safeMode: app.locals.extensionSafeMode,
  });
  assert.equal(boot.safeMode, true);
  app.use(express.json(), require('../src/db/request-db').attachDb);
  app.use('/api/extensions/v1', require('../src/routes/extensions.routes'));
  app.use('/api/sales', require('../src/routes/sales.routes'));
  const checkout = process.env.POSNIC_TEST_RECOVERY_CHECKOUT === '1';
  if (checkout) {
    const frontend = path.resolve(__dirname, '../../frontend');
    app.use('/sales', require('../src/routes/sales.routes'));
    app.use('/setting', require('../src/routes/settings.routes'));
    app.use('/static', express.static(path.join(frontend, 'static')));
    app.use('/public/script/static', express.static(path.join(frontend, 'static')));
    app.use('/public/script/modern', express.static(path.join(frontend, 'modern')));
    app.get('/public/keyboard-sale.html', (_, res) =>
      res.sendFile(path.join(frontend, 'modern/keyboard-sale.html')),
    );
  }
  server.on('request', app);
  server.listen(0, '127.0.0.1');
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
    billing_transaction_id: 'safe-cash-1',
    payment_mode: 'Cash',
    multi_payment: { Cash: 90 },
    sales_total: 90,
    items: [
      {
        item_id: String(item),
        item_name: 'Marker',
        item_quantity: 2,
        item_price_total: 90,
        sale_inline_item_price: 45,
        tax: 0,
        tax_type: 'inclusive',
      },
    ],
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await localFetch(origin + '/api/sales', {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
    });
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
  if (checkout) {
    // Keyboard sales are demo-only. Exercise the real page after the non-demo API check.
    process.env.DEMO_MODE = 'true';
    await db.collection('branches').updateOne(
      { _id: branch },
      {
        $set: {
          currency_code: 'INR',
          sales_prefix: 'T',
          stock_management: true,
          cash_register_enable: false,
        },
      },
    );
    await db
      .collection('users')
      .updateOne({ _id: user }, { $set: { branch_id: branch, activate: true } });
    await db.collection('items').updateOne(
      { _id: item },
      {
        $set: {
          branch_access: [{ branch_id: branch }],
          item_status: 'regular',
          status: 'active',
          item_name: 'Marker',
          unit: 'Pc',
          price: 45,
          quantity: 8,
        },
      },
    );
    await db.collection('payment_method').insertOne({ ...scope, payment_field: 'Cash', enabled: true });
    await keyboardRetry(t, { origin, headers, branch, user, db, scope, item });
    assert.equal(fs.readFileSync(pending, 'utf8'), fragment);
  }
  // Restart without safe mode on an offline host with an expired review list.
  // Keep the earlier recovery profile untouched, including its broken queue.
  const offline = path.join(profile, 'offline');
  const { id, version, publicKey, privateKey, zip } =
    require('../../tests/helpers/extension-github-fixture.cjs');
  const bytes = await zip();
  const config = { root: offline, publicKey };
  const { stageExtensionArchive } = require('../src/services/extension-installation');
  const review = require('../src/services/extension-release-review');
  delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
  process.env.POSNIC_EXTENSIONS_ROOT = offline;
  process.env.DEMO_MODE = 'false';
  const staged = await stageExtensionArchive(bytes, config);
  fs.writeFileSync(path.join(offline, id, 'current'), version);
  const signed = await require('../../scripts/sign-extension-reviews.cjs').signReviews({
    now: 500, publicKey, privateKey, loadArchive: () => bytes,
    document: { kind: 'posnic-extension-reviews-v2', expiresAt: new Date(1000).toISOString(),
      releases: [{ id, version, sha256: staged.sha256, source: 'archive', status: 'approved',
        execution: 'trusted-node-v1' }] },
  });
  process.env.POSNIC_EXTENSION_REVIEWS_FILE = path.join(offline, 'signed.json');
  fs.writeFileSync(process.env.POSNIC_EXTENSION_REVIEWS_FILE, JSON.stringify(signed));
  let now = 900;
  t.mock.method(review, 'approvals', () => {
    try {
      const file = JSON.parse(fs.readFileSync(process.env.POSNIC_EXTENSION_REVIEWS_FILE));
      return review.verifyReview(file, publicKey, now, { root: offline });
    } catch { return null; }
  });
  app.locals.extensionSafeMode = false;
  app.locals.extensionSafeReason = null;
  const healthy = await loader.initializeInstalledExtensions(config);
  try {
    assert.deepEqual(healthy.loaded, [id]);
    now = 1000;
    const cached = require('../src/services/extension-runtime').get(id);
    await assert.rejects(cached.plan({}), { code: 'extension_review_unavailable' });
  } finally {
    await healthy.release();
  }
  const before = await db.collection('items').findOne({ _id: item });
  const priorLogs = await db.collection('stocklogs').countDocuments();
  const retry = JSON.stringify({ ...JSON.parse(body), billing_transaction_id: 'expired-review-sale' });
  for (now of [1001, 950]) {
    const restarted = await loader.initializeInstalledExtensions(config);
    try {
      assert.deepEqual(restarted.loaded, []);
      assert.deepEqual(restarted.failures, [{ id, code: 'extension_review_unavailable' }]);
      const response = await localFetch(origin + '/api/sales', {
        method: 'POST', headers, body: retry, redirect: 'error',
      });
      assert.equal(response.status, 200, (await response.json()).message);
      const sales = await db.collection('sales').find({ ...scope, billing_transaction_id: 'expired-review-sale' }).toArray();
      assert.equal(sales.length, 1);
      assert.equal(sales[0].payment_status, 'Paid');
      assert.equal(sales[0].sales_total, 90);
      assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity,
        before.available_quantity - 2);
      assert.equal(await db.collection('stocklogs').countDocuments(), priorLogs + 1);
    } finally {
      await restarted.release();
    }
  }
  assert.equal(fs.readFileSync(pending, 'utf8'), fragment);
  assert.deepEqual(outbound, []);
});

async function keyboardRetry(t, { origin, headers, branch, user, db, scope, item }) {
  const { renderer } = require('../../tests/helpers/extension-renderer.cjs');
  const page = await renderer(t, { width: 1366, height: 850 }, async (app) => {
    // Offscreen test windows have no native title bar to recolour.
    await app.evaluate(({ ipcMain }) => ipcMain.handle('theme:chrome', () => true));
  });
  const errors = [],
    attempts = [],
    requests = [];
  const pendingIds = () =>
    page.evaluate(() =>
      globalThis.PosnicOrderJournal.create(localStorage, () => ({
        server: globalThis.location.origin + '/',
        branch: localStorage.getItem('branch_id_set'),
        user: localStorage.getItem('userid'),
      }))
        .pending(true)
        .map((row) => row.id),
    );
  page.setDefaultTimeout(6000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (r) => {
    if (r.status() >= 400) requests.push([new URL(r.url()).pathname, r.status()]);
  });
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url());
    if (url.origin !== origin) {
      errors.push('Non-local request');
      return route.abort();
    }
    if (!url.pathname.startsWith('/sales') && url.pathname !== '/setting/getThemeSettings')
      return route.continue();
    const localHeaders = { ...request.headers(), authorization: headers.authorization };
    if (url.pathname === '/sales' && request.method() === 'POST') {
      attempts.push(request.postDataJSON());
      if (attempts.length === 1) {
        const saved = await route.fetch({ headers: localHeaders, maxRedirects: 0 });
        requests.push(['saved', saved.status()]);
        await saved.dispose();
        return route.abort('connectionclosed');
      }
    }
    return route.continue({ headers: localHeaders });
  });
  await page.addInitScript(
    ({ branch, user }) => {
      localStorage.setItem('branch_id_set', branch);
      localStorage.setItem('userid', user);
      localStorage.setItem('language_code', 'en');
    },
    { branch: String(branch), user: String(user) },
  );
  try {
    await page.goto(origin + '/public/keyboard-sale.html');
    await page.locator('#product-query').waitFor();
    await page.keyboard.press('F2');
    await page.keyboard.type('Marker', { delay: 35 });
    await page.keyboard.press('Enter');
    await page.locator('#kb-save:enabled').waitFor();
    await page.keyboard.press('F9');
    await page.locator('#cash[open]').waitFor();
    await page.keyboard.press('Enter');
    await page.locator('#confirm:focus').waitFor();
    await page.keyboard.press('Enter');
    await page.locator('#cash[data-retrying]').waitFor();
    assert.deepEqual(await pendingIds(), [attempts[0].idempotencyKey]);
    assert.match(await page.locator('#cash').innerText(), /Do not collect payment again/);
    assert.equal(await page.getByRole('button', { name: 'Retry same sale' }).isEnabled(), true);
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Recovery-cash-retry.png'),
        animations: 'disabled',
      });
    assert.equal(await db.collection('sales').countDocuments(scope), 2);
    assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity, 7);
    assert.equal(await page.evaluate(() => globalThis.document.activeElement.id), 'confirm');
    await page.keyboard.press('Enter');
    await page.locator('#cash[open]').waitFor({ state: 'hidden' });
    assert.equal(attempts.length, 2);
    assert.ok(attempts[0].idempotencyKey);
    assert.deepEqual(attempts[1], attempts[0]);
    assert.deepEqual(requests, [['saved', 200]]);
    assert.deepEqual(errors, []);
    const bills = await db.collection('sales').find(scope).sort({ _id: 1 }).toArray();
    assert.equal(bills.length, 2);
    assert.equal(bills[1].payment_status, 'Paid');
    assert.equal(Number(bills[1].sales_total), 45);
    assert.equal(await db.collection('stocklogs').countDocuments(), 2);
    await page.reload();
    await page.locator('#product-query').waitFor();
    assert.equal(await page.locator('.sale-recovery').count(), 0);
    assert.deepEqual(await pendingIds(), []);
    assert.deepEqual(requests, [['saved', 200]]);
    assert.equal(attempts.length, 2);
    assert.deepEqual(errors, []);
    assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity, 7);
  } catch (error) {
    t.diagnostic(
      JSON.stringify({
        errors,
        requests,
        count: attempts.length,
        text: (await page.locator('body').innerText()).slice(0, 480),
      }),
    );
    throw error;
  }
}
