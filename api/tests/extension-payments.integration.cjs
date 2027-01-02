'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const {
  preparePayment,
  confirmCash,
  confirmSplit,
  confirmExternalCard,
  cancelPayment,
  processDojoPayment,
} = require('../src/services/extension-payments');
const { runStockBatch } = require('../src/services/extension-stock-journal');
let mongo, client, db, BaseModel, mongoose;
before(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  await connectTill();
});
async function connectTill(observe) {
  process.env.MONGODB_URI = mongo.getUri('extension_payments');
  const options = { monitorCommands: Boolean(observe) };
  client = await MongoClient.connect(process.env.MONGODB_URI, options);
  db = client.db('extension_payments');
  BaseModel = require('../src/models/base.model');
  BaseModel.database = db;
  BaseModel.mongoClient = client;
  BaseModel._connectedUri = process.env.MONGODB_URI;
  mongoose = require('mongoose');
  await mongoose.connect(process.env.MONGODB_URI, options);
  if (observe) {
    client.on('commandStarted', observe);
    mongoose.connection.getClient().on('commandStarted', observe);
  }
}
after(async () => {
  await mongoose?.disconnect();
  await client?.close();
  await mongo?.stop();
});
test('Quick Sale alone accepts a scoped one-off price and leaves quantity intact', async () => {
  const f = await fixture();
  const { scope } = f.context;
  const id = String(f.item._id);
  await db
    .collection('items')
    .updateOne(
      { _id: f.item._id },
      {
        $set: {
          item_status: 'instant',
          track_inventory: false,
          negative_stock: true,
          available_quantity: 1,
        },
      }
    );
  const load = () =>
    require('../src/services/extension-catalog').prepareContext({
      db,
      scope,
      state: {},
      command: { type: 'basket.create', lines: [{ productId: id, sellingPrice: 100 }] },
      resources: ['catalog.products'],
    });
  assert.equal((await load()).products[0].priceMinor, 10000);
  const payment = await preparePayment(f.context, {
    method: 'cash',
    lines: [{ itemId: id, quantityMilli: 1000, sellingPrice: 100 }],
  });
  assert.equal(payment.valueMinor, 10000);
  assert.equal(
    (await confirmCash(f.context, { paymentId: payment.paymentId, tenderMinor: 10000 })).status,
    'paid'
  );
  assert.equal(await f.stock(), 1);
  await db
    .collection('items')
    .updateOne({ _id: f.item._id }, { $set: { branch_id: new ObjectId() } });
  await assert.rejects(load(), /invalid_stock_scope/);
});
for (const adjusted of [false, true])
  test(
    'Quick Sale in a mixed basket preserves inventory and payment replay, adjusted=' + adjusted,
    async () => {
      const f = await fixture();
      const { scope, actorId, extensionId } = f.context;
      const quick = {
        ...f.item,
        _id: new ObjectId(),
        branch_access: [{ branch_id: scope.branchId }],
        item_status: 'instant',
        name: 'Quick sale',
        track_inventory: false,
        negative_stock: true,
        available_quantity: 1,
        selling_price: 100,
      };
      delete quick.branch_id;
      await db.collection('items').insertOne(quick);
      const { prepareContext, searchProducts } = require('../src/services/extension-catalog');
      const line = { productId: String(quick._id), sellingPrice: 100 };
      const load = () =>
        prepareContext({
          db,
          scope,
          state: {},
          command: { type: 'basket.create', lines: [line] },
          resources: ['catalog.products'],
        });
      const snap = await load();
      assert.equal(snap.products[0].priceMinor, 10000);
      assert.equal((await searchProducts({ db, scope, query: 'Quick sale' })).products.length, 0);
      f.input.lines.push({ itemId: line.productId, quantityMilli: 1000, sellingPrice: 100 });
      if (adjusted)
        f.input.stockOperationId = (
          await runStockBatch(
            db,
            { ...scope, actorId },
            {
              extensionId,
              operationId: 'quick-adjust-operation-001',
              lines: f.input.lines,
              stream: { id: extensionId, sequence: 1 },
            }
          )
        ).operationId;
      const prepared = await preparePayment(f.context, f.input);
      assert.equal(prepared.valueMinor, 10100);
      for (let i = 0; i < 2; i++)
        assert.equal(
          (await confirmCash(f.context, { paymentId: prepared.paymentId, tenderMinor: 10100 }))
            .status,
          'paid'
        );
      assert.equal(await f.stock(), 2);
      assert.equal(
        (await db.collection('items').findOne({ _id: quick._id })).available_quantity,
        1
      );
      assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 1);
      await db.collection('items').updateOne({ _id: quick._id }, { $set: { del_status: 1 } });
      await assert.rejects(load(), /unavailable/);
    }
  );
async function fixture(adjusted = false, extensionId = 'posnic.example') {
  const scope = { license: new ObjectId(), branchId: new ObjectId() },
    actorId = new ObjectId();
  BaseModel.license = scope.license;
  BaseModel.currentBranch = scope.branchId;
  BaseModel.loggedUser = actorId;
  await db.collection('branches').insertOne({
    _id: scope.branchId,
    license: scope.license,
    branch_name: 'Sample shop',
    currency: 'GBP',
    time_zone: 'Europe/London',
    roundOff: false,
  });
  await db
    .collection('users')
    .insertOne({ _id: actorId, license: scope.license, username: 'Manager' });
  const item = {
    _id: new ObjectId(),
    license: scope.license,
    branch_id: scope.branchId,
    track_inventory: true,
    item_status: 'regular',
    name: 'Candle',
    item_name: 'Candle',
    available_quantity: 3,
    selling_price: 1,
    company_price: 0.5,
    tax: 0,
    unit: 'each',
  };
  await db.collection('items').insertOne(item);
  const context = {
    db,
    scope,
    actorId: String(actorId),
    extensionId,
    operationId: 'payment-prepare-operation-001',
    sequence: 2,
  };
  const input = { method: 'cash', lines: [{ itemId: String(item._id), quantityMilli: 1000 }] };
  if (adjusted)
    input.stockOperationId = (
      await runStockBatch(
        db,
        { ...scope, actorId },
        {
          extensionId: context.extensionId,
          operationId: 'stock-adjust-operation-001',
          lines: [{ itemId: String(item._id), quantityMilli: 3000 }],
          stream: { id: context.extensionId, sequence: 1 },
        }
      )
    ).operationId;
  return {
    context,
    input,
    item,
    stock: async () => (await db.collection('items').findOne({ _id: item._id })).available_quantity,
  };
}
async function checkoutPackages(t, id = 'example.inventory') {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'extension-checkout-'));
  const { signed, publicKey } = require('../../tests/helpers/signed-inventory.cjs');
  const queue = require('../src/services/extension-install-queue');
  const runtime = require('../src/services/extension-runtime');
  const loader = require('../src/services/extension-package-loader');
  const access = require('../src/services/extension-access');
  const policy = require('../../src/extension-access-policy');
  const f = await fixture(false, id);
  const { scope, actorId } = f.context;
  const options = { root, db, publicKey };
  const releases = ['1.0.0', '1.1.0'].map(version => ({
    id, version, packageDigest: signed(root, version, true, { version: 1 }, id),
    status: 'approved', execution: 'trusted-node-v1',
  }));
  t.mock.method(require('../src/services/extension-release-review'), 'approvals', () => releases);
  t.mock.method(queue, 'configuration', () => options);
  let revision = 0;
  let boot;
  t.after(async () => {
    await boot?.release();
    fs.rmSync(root, { recursive: true, force: true });
  });
  async function stage(index, rollbackFrom) {
    await queue.queue({ ...options, scope, id, version: releases[index].version,
      async beforeQueue(descriptor) {
        await access.save(db, scope, descriptor, { userId: actorId, permissions: ['manage'] }, {
          packageDigest: descriptor.packageDigest, policyDigest: policy.digest(descriptor.accessPolicy),
          expectedRevision: revision++, permissions: ['orders.read'],
        }, { pending: true });
        return { rollbackFrom };
      },
    });
  }
  async function restart(expected = [id]) {
    await boot?.release();
    boot = await loader.initializeInstalledExtensions(options);
    assert.deepEqual(boot.loaded, expected, JSON.stringify(boot.failures));
    return boot;
  }
  return { f, id, stage, restart, root, queue, runtime, releases, scope, actorId };
}

async function paymentRecoveryClient(t, scope, endpoint = 'cash-recovery', shop = db, connection) {
  const express = require('express');
  const app = express();
  const manager = new ObjectId();
  const second = new ObjectId();
  if (connection) app.use((req, res, next) =>
    require('../src/db/tenant-context').runWithTenant({ db: shop, connection }, next));
  app.use(express.json());
  app.use(require('../src/routes/extensions.routes').createRouter({
    authenticate(req, res, next) {
      const role = req.get('Authorization');
      req.isApiKey = role === 'key';
      req.db = shop;
      req.tenantContext = { licenseId: scope.license, branchId: scope.branchId };
      req.user = {
        _id: role === 'other' ? second : manager,
        usertype: 'cashier',
        access: { extensions: { manage: role !== 'staff' }, items: { read: role !== 'no-items', write: !['no-items', 'readonly'].includes(role) }, sales: { write: role !== 'no-sales' } },
      };
      next();
    },
    operator: { async revalidateOperator(req) {
      if (req.get('Authorization') === 'revoked' && req.checked)
        return { ...req.user, access: { extensions: { manage: true } } };
      req.checked = true;
      return req.user;
    } },
  }));
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/installation/' + endpoint;
  async function request(input, role = 'manager', status = 200) {
    const get = typeof input === 'string';
    const res = await fetch(url + (get ? '?id=' + encodeURIComponent(input) : ''), {
      method: get ? 'GET' : 'POST',
      headers: { Authorization: role, 'Content-Type': 'application/json' },
      body: get ? undefined : JSON.stringify(input),
    });
    const body = await res.json();
    assert.equal(res.status, status, JSON.stringify(body));
    if (status === 200) assert.equal(res.headers.get('cache-control'), 'no-store');
    return body;
  }
  return { manager, request, url };
}

async function openRecovery(t, url, width) {
  const { renderer } = require('../../tests/helpers/extension-renderer.cjs');
  const page = await renderer(t, { width, height: 840 });
  page.setDefaultTimeout(5000);
  await page.goto(new URL('/installation/recovery', url).href);
  const root = require('node:path').resolve(__dirname, '../../frontend');
  await page.setContent(require('node:fs').readFileSync(root + '/modules/extensions.html', 'utf8'));
  await page.addStyleTag({ path: root + '/static/style/css/bootstrap.min.css' });
  await page.addScriptTag({ path: root + '/static/script/js/jquery.min.js' });
  await page.evaluate(() => {
    const { window, document } = globalThis;
    document.documentElement.lang = 'de-DE';
    window.PosnicPro = {
      HideSideBarModal() {}, local: { get: () => 'practice' }, i18n: { t: (key, fallback) => fallback },
      async request(params, done, fail) {
        if (params.url === 'extensions/v1') return done({ canManage: true, extensions: [] });
        if (params.url.endsWith('/installation/status')) return done({ available: false });
        const response = await fetch(params.url.slice('extensions/v1'.length), {
          method: params.method, headers: { 'Content-Type': 'application/json', Authorization: 'manager' },
          body: params.data,
        });
        const body = await response.json();
        if (response.ok) done(body);
        else fail({ responseJSON: body });
      },
    };
  });
  await page.addScriptTag({ path: root + '/static/script/js/modules/js/extensions.js' });
  await page.evaluate(() => globalThis.PosnicPro.extensions.showDataTablePage('recovery'));
  return page;
}

test('stock review keeps branch edits local and only requests a retry of existing stock', {
  skip: !process.env.PLAYWRIGHT_MODULE,
}, async t => {
  const saved = { POSNIC_EXTENSION_STOCK_V1: process.env.POSNIC_EXTENSION_STOCK_V1,
    SYNC_OUTBOX_ENABLED: process.env.SYNC_OUTBOX_ENABLED };
  t.after(() => {
    for (const key of ['POSNIC_EXTENSION_STOCK_V1', 'SYNC_OUTBOX_ENABLED']) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });
  process.env.POSNIC_EXTENSION_STOCK_V1 = '1';
  process.env.SYNC_OUTBOX_ENABLED = 'true';
  const { context: { scope }, item } = await fixture();
  const items = db.collection('items');
  const stock = { pending: true, sequence: 2, acknowledged: 1, total: -1000, base: 4000,
    key: 'a'.repeat(64), profile: 'b'.repeat(64), trail: [require('node:crypto').randomUUID()] };
  await items.updateOne({ _id: item._id }, { $set: { '_syncMeta.stock': stock, updated_date: new Date() } });
  const row = await items.findOne({ _id: item._id });
  await items.insertMany([
    { ...row, _id: new ObjectId(), name: 'Private branch', branch_id: new ObjectId() },
    { ...row, _id: new ObjectId(), name: 'Other shop', license: new ObjectId() },
  ]);
  const { request, url } = await paymentRecoveryClient(t, scope, 'stock-recovery');
  const page = await openRecovery(t, url, 890);
  const capture = async name => {
    if (process.env.PRINT_EVIDENCE_DIR) await page.screenshot({
      path: require('node:path').join(process.env.PRINT_EVIDENCE_DIR, name + '.png'), fullPage: true,
    });
  };
  await page.getByText('Stock changes are waiting for confirmation.').waitFor();
  await capture('stock-entry');
  await page.getByRole('button', { name: 'Review stock sync' }).click();
  await page.getByText('Candle', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => globalThis.document.activeElement.textContent), 'Stock sync');
  await capture('stock-review');
  const data = await request('');
  assert.equal(data.items.length, 1);
  assert.doesNotMatch(JSON.stringify(data), /Other shop|Private branch|trail|profile|aaaaaaaa|_syncMeta/);
  const retry = { id: data.items[0].id, revision: data.items[0].revision };
  for (const role of ['staff', 'key', 'no-items', 'revoked']) {
    await request('', role, 403);
    await request(retry, role, 403);
  }
  assert.equal((await request('', 'readonly')).canRetry, false);
  await request(retry, 'readonly', 403);
  await request({ ...retry, available_quantity: 99 }, 'manager', 422);
  await request({ ...retry, revision: '0'.repeat(64) }, 'manager', 409);
  const markers = db.collection('sync_outbox');
  const key = { documentId: item._id, collection: 'items' };
  assert.equal(await markers.countDocuments(key), 0);
  const recovery = require('../src/services/extension-stock-recovery');
  // A second manager started from the same empty queue. The browser wins.
  await assert.rejects(recovery.retry(db, scope, retry, async () => {
    await page.getByRole('button', { name: 'Request sync' }).focus();
    await page.keyboard.press('Enter');
    await page.getByText(/Sync requested/).waitFor();
  }), { status: 409 });
  assert.equal(await markers.countDocuments(key), 1);
  await request(retry, 'manager', 409);
  assert.equal((await markers.findOne(key)).revision, 1);
  assert.deepEqual(await items.findOne({ _id: item._id }), row);
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 0);
  await markers.updateOne(key, { $set: { attempts: 3, lastError: 'private fixture error' } });
  // The item did not change, but the empty queue seen by this operator did.
  const failed = await markers.findOne(key);
  await request(retry, 'manager', 409);
  assert.deepEqual(await markers.findOne(key), failed);
  const failedReview = (await request('')).items[0];
  const failedRetry = { id: failedReview.id, revision: failedReview.revision };
  assert.notEqual(failedRetry.revision, retry.revision);
  await markers.updateOne(key, { $inc: { attempts: 1 } });
  await request(failedRetry, 'manager', 409);
  assert.equal((await markers.findOne(key)).attempts, 4);
  await page.setViewportSize({ width: 320, height: 800 });
  await page.evaluate(() => { globalThis.document.documentElement.dir = 'rtl'; });
  await page.getByRole('button', { name: 'Refresh stock' }).click();
  await page.getByText(/Check the original/).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(), /private fixture error/);
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
  await capture('stock-narrow');
  // A second sync failure while the manager is looking at this page requires refresh.
  await markers.updateOne(key, { $set: { lastError: 'different private fixture error' } });
  const previousMarker = await markers.findOne(key);
  await page.getByRole('button', { name: 'Request sync' }).click();
  await page.getByText(/Sync request unconfirmed/).waitFor();
  assert.deepEqual(await markers.findOne(key), previousMarker);
  assert.doesNotMatch(await page.locator('body').innerText(), /private fixture error/);
  await page.getByRole('button', { name: 'Refresh stock' }).click();
  await page.getByText('Candle', { exact: true }).waitFor();
  assert.equal((await request('')).items[0].state, 'retry');
  await page.getByRole('button', { name: 'Request sync' }).click();
  await page.getByText(/Sync requested/).waitFor();
  assert.equal((await request('')).items[0].state, 'queued');
  await request(retry, 'manager', 409);
  const queued = await markers.findOne(key);
  assert.equal(queued.revision, 2);
  assert.deepEqual(queued.createdAt, previousMarker.createdAt);
  assert.equal(queued.lastError, undefined);
  assert.deepEqual(await items.findOne({ _id: item._id }), row);
  // A review hold can arrive while the manager's permission is rechecked.
  await markers.updateOne(key, { $set: { attempts: 1, lastError: 'offline' } });
  const latest = (await request('')).items[0];
  const latestRetry = { id: latest.id, revision: latest.revision };
  await assert.rejects(recovery.retry(db, scope, latestRetry, async () => {
    await items.updateOne({ _id: item._id }, { $unset: { '_syncMeta.stock.pending': '' } });
  }), { status: 409 });
  assert.equal((await markers.findOne(key)).lastError, 'offline');
  await items.updateOne({ _id: item._id }, { $set: { '_syncMeta.stock': stock } });
  await assert.rejects(recovery.retry(db, scope, latestRetry, async () => {
    await markers.updateOne(key, { $set: { lastError: 'gateway /v1/sync/push -> 409' } });
  }), { status: 409 });
  assert.equal((await markers.findOne(key)).lastError, 'gateway /v1/sync/push -> 409');
  await request(retry, 'manager', 409);
  await page.getByRole('button', { name: 'Refresh stock' }).click();
  await page.getByText(/Stock needs review/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Request sync' }).count(), 0);
  assert.equal((await markers.findOne(key)).revision, 2);
  await items.updateOne({ _id: item._id }, { $unset: { '_syncMeta.stock.pending': '' } });
  await request(retry, 'manager', 409);
  await page.getByRole('button', { name: 'Refresh stock' }).click();
  await page.getByText(/No pending extension stock/).waitFor();
  await page.getByRole('button', { name: 'Back to Recovery' }).click();
  await page.getByRole('button', { name: 'Review stock sync' }).waitFor();
  await page.getByText('No pending extension stock changes on this till.').waitFor();
  const names = db.collection('extension_stock_name_reviews');
  const local = { ...row, _id: new ObjectId(), name: 'Local <em>label</em>', available_quantity: 3,
    _syncMeta: { stock: { ...stock, pending: false, acknowledged: 2 } } };
  await items.insertOne(local);
  const review = { _id: local._id, license: local.license, branch_id: local.branch_id, field: 'name',
    localName: local.name, localQuantity: 3, localAt: local.updated_date, cloudName: 'Shop candle',
    cloudQuantity: 2, revision: 'f'.repeat(64), status: 'waiting' };
  await names.insertOne(review);
  const approval = { action: 'use_cloud_name', id: String(local._id), revision: review.revision };
  assert.equal((await request('', 'readonly')).canReview, false);
  for (const role of ['staff', 'key', 'no-items', 'revoked', 'readonly']) await request(approval, role, 403);
  await request({ ...approval, quantity: 5 }, 'manager', 422);
  await request({ ...approval, revision: 'e'.repeat(64) }, 'manager', 409);
  await items.updateOne({ _id: local._id }, { $inc: { available_quantity: 1 } });
  await request(approval, 'manager', 409);
  assert.equal((await request('')).names, undefined);
  await items.updateOne({ _id: local._id }, { $inc: { available_quantity: -1 } });
  await page.getByRole('button', { name: 'Review stock sync' }).click();
  await page.getByText(local.name, { exact: true }).waitFor();
  const choose = page.getByRole('button', { name: 'Use cloud name' });
  await choose.click();
  await page.keyboard.press('Enter');
  assert.equal((await names.findOne({ _id: local._id })).status, 'waiting');
  // A concurrent update invalidates the displayed revision. Distinguish this
  // from a failure to load the overall stock summary.
  await names.updateOne({ _id: local._id }, { $set: { revision: 'e'.repeat(64) } });
  await page.evaluate(labels => {
    globalThis.PosnicPro.i18n.t = (key, fallback) => labels[key] || fallback;
  }, { lang_extension_stock_unknown: 'Summary unavailable', lang_extension_stock_approval_unknown: 'Approval unconfirmed' });
  await choose.click();
  await page.getByRole('button', { name: 'Discard local name' }).press('Enter');
  await page.getByText('Approval unconfirmed', { exact: true }).waitFor();
  assert.equal((await names.findOne({ _id: local._id })).status, 'waiting');
  assert.deepEqual(await items.findOne({ _id: local._id }), local);
  await names.updateOne({ _id: local._id }, { $set: { revision: review.revision } });
  await page.getByRole('button', { name: 'Refresh stock' }).press('Enter');
  await choose.click();
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
  await capture('name-review');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page.getByText(/Waiting for a matching sync/).waitFor();
  await request(approval, 'manager', 409);
  assert.deepEqual(await items.findOne({ _id: local._id }), local);
  await names.updateOne({ _id: local._id }, { $set: { status: 'resolved' } });
  await page.getByRole('button', { name: 'Back to Recovery' }).click();
  await page.getByText('No pending extension stock changes on this till.').waitFor();
  const batch = Array.from({length: 26}, (_, index) => ({ ...row, _id: new ObjectId(),
    name: 'Inventory ' + index + ' رصيد ' + 'test'.repeat(18) }));
  await items.insertMany(batch);
  await page.getByRole('button', { name: 'Review stock sync' }).click();
  await page.getByRole('button', { name: 'Next items' }).waitFor();
  assert.equal(await page.locator('.px-stock-row').count(), 25);
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
  await page.getByRole('button', { name: 'Next items' }).click();
  await page.getByText(batch[25].name).waitFor();
  assert.equal(await page.locator('.px-stock-row').count(), 1);
  const beforeCount = await markers.countDocuments();
  await page.evaluate(() => { globalThis.PosnicPro.local.get = () => 'different-shop'; });
  await page.getByRole('button', { name: /Request sync/ }).click();
  const changed = page.getByText('The branch changed. Reopen stock review for the current branch.');
  await changed.waitFor({ timeout: 1500 });
  assert.equal(await page.locator('.px-stock-row').count(), 0);
  assert.equal(await markers.countDocuments(), beforeCount);

  await page.getByRole('button', { name: 'Back to Recovery' }).press('Enter');
  await page.getByRole('button', { name: 'Review stock sync' }).press('Enter');
  await page.getByText(batch[0].name).waitFor();
  await page.evaluate(() => globalThis.dispatchEvent(new Event('focus')));
  assert.equal(await page.locator('.px-stock-row').count(), 25);
  await page.evaluate(() => {
    globalThis.PosnicPro.local.get = () => 'practice';
    globalThis.jQuery(document).trigger('posnic:branch-changed');
  });
  await changed.waitFor({ timeout: 1500 });
  assert.equal(await changed.evaluate(element => element === document.activeElement), true);
  assert.equal(await page.locator('.px-stock-row').count(), 0);
  assert.equal(await page.getByRole('button', { name: /Request sync/ }).count(), 0);
  assert.equal(await markers.countDocuments(), beforeCount);

  // Hold the response until a branch switch and return to the original branch.
  await page.getByRole('button', { name: 'Back to Recovery' }).press('Enter');
  await page.getByText('Stock changes are waiting for confirmation.').waitFor();
  await page.evaluate(() => {
    const api = globalThis.PosnicPro;
    const request = api.request.bind(api);
    api.request = (params, done, fail) => request(params, result => {
      globalThis.finishStock = () => done(result);
    }, fail);
  });
  await page.getByRole('button', { name: 'Review stock sync' }).press('Enter');
  await page.waitForFunction(() => typeof globalThis.finishStock === 'function');
  await page.evaluate(() => {
    const api = globalThis.PosnicPro;
    api.local.get = () => 'different-shop';
    globalThis.dispatchEvent(new Event('pageshow'));
    api.local.get = () => 'practice';
    globalThis.finishStock();
  });
  await changed.waitFor({ timeout: 1500 });
  assert.equal(await page.locator('.px-stock-row').count(), 0);
  assert.equal(await markers.countDocuments(), beforeCount);
  await capture('stock-branch-changed');
});

async function interruptedCapture(capture = true, keyed = false) {
  const f = await fixture(false, 'example.provider');
  const { paymentId } = await preparePayment(f.context, {
    ...f.input, method: 'card',
    ...(keyed && { checkoutKey: await checkoutKey(f.context, 'open-restored-capture') }),
  });
  const input = { paymentId };
  const calls = { intents: 0, sessions: 0, reads: 0 };
  let intent, captured = false;
  const session = () => ({
    id: 'ts_recovery', terminalId: 'tm_recovery', status: captured ? 'Captured' : 'Initiated',
    details: { sessionType: 'Sale', sale: { paymentIntentId: 'pi_recovery' } },
  });
  const provider = {
    environment: 'sandbox',
    async createIntent(quote) {
      calls.intents++;
      const amount = { value: quote.valueMinor, currencyCode: 'GBP' };
      intent = { id: 'pi_recovery', reference: quote.reference, captureMode: 'Auto', amount, totalAmount: amount };
      return intent;
    },
    async createSession() { calls.sessions++; return session(); },
    async getSession() { calls.reads++; return session(); },
    async getIntent() { calls.reads++; return { ...intent, status: captured ? 'Captured' : 'Created' }; },
  };
  const options = { provider, configurationId: 'synthetic-merchant', terminalId: 'tm_recovery' };
  assert.equal((await processDojoPayment(f.context, input, options)).status, 'pending');
  if (capture) {
    // Stop at the durable capture boundary, before the host writes the sale.
    captured = true;
    const result = await require('../src/services/dojo-payment-journal')
      .pollPayment(db, f.context.scope, paymentId, options.configurationId, provider);
    assert.equal(result.status, 'captured');
  }
  return { f, input, calls, options };
}

for (const afterInsert of [false, true]) {
  test('provider recovery after interrupted local write ' + (afterInsert ? 'after' : 'before') + ' insert', async t => {
    const { f, input, calls, options } = await interruptedCapture();
    const { scope, extensionId: id } = f.context;
    const filter = { license: scope.license, branch_id: scope.branchId, extensionId: id };
    const repository = require('../src/repositories/sale.repository');
    const save = repository.createSaleUnique;
    const interrupted = t.mock.method(repository, 'createSaleUnique', async (...args) => {
      if (afterInsert) await save.apply(repository, args);
      throw Error('Synthetic local interruption');
    });
    await assert.rejects(processDojoPayment(f.context, input, options), /Synthetic local interruption/);
    interrupted.mock.restore();
    const sales = db.collection('sales');
    assert.equal(await sales.countDocuments({ license: scope.license }), Number(afterInsert));
    await db.collection('extension_installations').insertOne({
      ...filter, enabled: true, version: '1.1.0', packageDigest: 'e'.repeat(64),
    });
    await db.collection('extension_namespaces').insertOne({
      ...filter, lifecycle: { enabled: false, generation: 1 },
    });
    const { request } = await paymentRecoveryClient(t, scope, 'terminal-recovery');
    const [entry] = (await request(id)).items;
    assert.equal(entry?.paymentId, input.paymentId);
    const action = { id, paymentId: entry.paymentId, receiptVerified: true, confirmation: entry.confirmation };
    const result = await request(action);
    assert.equal(result.status, 'paid');
    assert.equal(result.saleId, entry.saleId);
    await request(action, 'manager', 409);
    const [sale] = await sales.find({ license: scope.license }).toArray();
    assert.equal(String(sale._id), entry.saleId);
    assert.deepEqual(sale.multi_payment, { Card: 1 });
    assert.equal(await sales.countDocuments({ license: scope.license }), 1);
    assert.equal(await f.stock(), 2);
    assert.deepEqual(calls, { intents: 1, sessions: 1, reads: 4 });
  });
}

test('restored uncertain terminal sale is read-only for the authorized branch manager', {
  skip: !process.env.PLAYWRIGHT_MODULE,
}, async t => {
  const { f, input, calls } = await interruptedCapture();
  const originalCalls = { ...calls };
  const { scope, extensionId: id } = f.context;
  const key = { license: scope.license, branch_id: scope.branchId, extensionId: id };
  const source = client.db('recovery_source_' + new ObjectId());
  const target = client.db('recovery_target_' + new ObjectId());
  const payment = await db.collection('extension_payments').findOne({ _id: input.paymentId });
  await source.collection('branches').insertOne(await db.collection('branches').findOne({ _id: scope.branchId }));
  await source.collection('items').insertOne(await db.collection('items').findOne({ _id: f.item._id }));
  await source.collection('users').insertOne(await db.collection('users').findOne({ license: scope.license }));
  await source.collection('extension_installations').insertOne({
    ...key, enabled: true, version: '1.1.0', packageDigest: 'e'.repeat(64),
  });
  await source.collection('extension_installations').insertOne({
    ...key, extensionId: 'example.idle', enabled: true, version: '1.1.0',
  });
  await source.collection('extension_payments').insertMany([
    payment,
    { ...payment, _id: 'other-branch', branch_id: new ObjectId(), saleId: new ObjectId() },
    { ...payment, _id: 'other-shop', license: new ObjectId(), saleId: new ObjectId() },
    { ...payment, _id: 'final-sale', status: 'paid', saleId: new ObjectId() },
  ]);
  const fs = require('node:fs');
  const root = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'hold-review-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const manager = database => {
    const Backup = require('../../src/backup-manager');
    const backup = new Backup({ userDataPath: root, dbName: database.databaseName, getMongoUri: () => mongo.getUri() });
    backup.grantBackupPath(root);
    backup.saveConfig({ path: root });
    return backup;
  };
  const copy = await manager(source).runBackup();
  assert.equal(copy.success, true, copy.error);
  const restore = await manager(target).restoreBackup(copy.path);
  assert.equal(restore.success, true, restore.error);
  const { request, url } = await paymentRecoveryClient(t, scope, 'recovery', target);
  assert.deepEqual((await request(id, 'no-sales')).items, []);
  await request(id, 'staff', 403);
  const result = await request(id);
  assert.deepEqual(result.items, [{
    id, version: '1.1.0', enabled: false, busy: true,
    paymentReview: { items: [{
      saleId: String(payment.saleId), valueMinor: payment.valueMinor, cash: false,
      currencyCode: payment.currency.currencyCode, currencyDigits: payment.currency.currencyDigits,
    }], more: false },
  }]);
  await request(id, 'revoked', 403);
  const terminal = await paymentRecoveryClient(t, scope, 'terminal-recovery', target);
  await terminal.request(id, 'manager', 409);
  const page = await openRecovery(t, url, 320);
  const panel = page.getByRole('group', { name: 'Recovery for ' + id });
  await panel.getByText(/Do not take another payment/).waitFor();
  assert.ok((await panel.innerText()).includes(String(payment.saleId)));
  assert.match(await panel.innerText(), /GBP/);
  assert.deepEqual(await panel.getByRole('button').allTextContents(), ['Refresh']);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await panel.getByRole('button').press('Enter');
  await panel.getByText(/Do not take another payment/).waitFor();
  assert.equal(await panel.evaluate(node => node === document.activeElement), true);
  for (const lang of ['de', 'nl', 'ar', 'zh-TW']) {
    const strings = JSON.parse(fs.readFileSync(require('node:path').resolve(__dirname, '../../languages', lang + '.json')));
    const labels = Object.fromEntries(Object.entries(strings).filter(([name]) =>
      name.startsWith('lang_extension') || name === 'lang_refresh'));
    await page.evaluate(async ({ lang, labels }) => {
      document.documentElement.lang = lang;
      document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
      globalThis.PosnicPro.i18n.t = (key, fallback) => labels[key] || fallback;
      await globalThis.PosnicPro.extensions.showDataTablePage('recovery');
    }, { lang, labels });
    const localized = page.getByRole('group', { name: labels.lang_extension_recovery_for.replace('{id}', id) });
    assert.equal(await page.locator('#extensions_title').innerText(), labels.lang_extensions);
    assert.equal(await page.locator('#extensions_status').innerText(), labels.lang_extension_recovery_intro);
    assert.equal(await page.locator('#extensions_content .nav-tabs .active').textContent(), labels.lang_extension_recovery);
    await page.getByText(labels.lang_extension_stock_empty, { exact: true }).waitFor({ timeout: 3000 });
    await page.getByText(labels.lang_extension_recovery_unavailable, { exact: true }).waitFor({ timeout: 3000 });
    for (const name of [labels.lang_extension_install, labels.lang_extension_market, labels.lang_extension_stock_open])
      assert.ok(await page.getByRole('button', { name, exact: true }).isVisible(), name);
    assert.ok((await localized.innerText()).includes(labels.lang_extension_recovery_disabled));
    assert.ok((await localized.innerText()).includes(labels.lang_extension_cash_terminal_unknown));
    assert.equal(await localized.locator('bdi').first().getAttribute('dir'), 'ltr');
    assert.equal(await localized.getByRole('button').innerText(), labels.lang_refresh);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({ fullPage: true, path: require('node:path').join(process.env.PRINT_EVIDENCE_DIR,
        'restored-hold-' + lang + '.png') });
  }
  // The restored sale belongs to the allocation coordinator. Ordinary checkout
  // can sell remaining inventory but must never consume its request identity.
  const { runWithTenant, enableMultiTenant, isMultiTenant } = require('../src/db/tenant-context');
  const connection = mongoose.connection.useDb(target.databaseName);
  const checkout = async idempotencyKey => {
    const previousMode = isMultiTenant();
    enableMultiTenant(true);
    try {
      return await runWithTenant({ db: target, connection }, () =>
        require('../src/services/sale.service').processSale({
          idempotencyKey, payment_mode: 'Cash', multi_payment: { Cash: 1 }, sales_total: 1,
          items: [{ item_id: String(f.item._id), item_name: 'Candle', item_quantity: 1,
            item_price_total: 1, sale_inline_item_price: 1, tax: 0 }],
        }, '', 'Add', { branchId: scope.branchId, licenseId: scope.license, userId: f.context.actorId,
          userName: 'Manager', branchSettings: { currency: 'GBP' } }));
    } finally {
      enableMultiTenant(previousMode);
    }
  };
  const remaining = async () => (await target.collection('items').findOne({ _id: f.item._id })).available_quantity;
  assert.equal(await remaining(), 2);
  const held = await checkout('extension-sale:' + payment.saleId);
  assert.equal(held.status, false, held.message);
  assert.match(held.message, /Do not collect payment again/);
  assert.equal(await target.collection('sales').countDocuments(), 0);
  assert.equal(await remaining(), 2);
  const ordinary = await checkout('ordinary-after-restore');
  assert.equal(ordinary.status, true, ordinary.message);
  assert.equal(await target.collection('sales').countDocuments(), 1);
  const retry = await checkout('ordinary-after-restore');
  assert.equal(retry.data.duplicate, true);
  assert.equal(String(retry.data._id), String(ordinary.data._id));
  assert.notEqual(String(ordinary.data._id), String(payment.saleId));
  assert.equal(await remaining(), 1);
  assert.equal(await f.stock(), 2);
  assert.equal(await target.collection('sales').countDocuments({ payment_status: 'Paid', sales_total: 1 }), 1);
  const payments = target.collection('extension_payments');
  assert.deepEqual(await payments.findOne({ _id: input.paymentId }), payment);
  await payments.insertOne({ ...key, saleId: { toHexString: 'invalid' }, status: 'pending' });
  const malformed = (await request(id)).items[0].paymentReview;
  assert.equal(malformed.more, true);
  assert.deepEqual(malformed.items, result.items[0].paymentReview.items);
  await payments.insertMany(Array.from({ length: 12 }, (_, index) => ({
    ...key, status: 'pending', method: 'cash', saleId: new ObjectId(), valueMinor: 1000 + index,
    currency: { currencyCode: 'KWD', currencyDigits: 3 }, createdAt: new Date(),
  })));
  const bounded = (await request(id)).items[0].paymentReview;
  assert.ok(bounded.items.length <= 10 && bounded.items.some(row => row.cash));
  assert.equal(bounded.more, true);
  assert.match(bounded.next, /^10[.][a-f0-9]{64}$/);
  const nextPage = async (role, expected) => {
    const res = await fetch(url + '?review=' + id + '&after=' + bounded.next, { headers: { Authorization: role } });
    assert.equal(res.status, expected);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    return res.json();
  };
  const last = (await nextPage('manager', 200)).items[0].paymentReview;
  assert.equal(last.next, undefined);
  assert.equal(last.more, false);
  assert.equal(new Set([...bounded.items, ...last.items].map(row => row.saleId)).size, 13);
  await nextPage('no-sales', 403);
  await nextPage('revoked', 403);
  const ar = JSON.parse(fs.readFileSync(require('node:path').resolve(__dirname, '../../languages/ar.json')));
  await page.evaluate(async labels => {
    document.documentElement.lang = 'ar';
    document.documentElement.dir = 'rtl';
    globalThis.PosnicPro.i18n.t = (key, fallback) => labels[key] || fallback;
    await globalThis.PosnicPro.extensions.showDataTablePage('recovery');
  }, ar);
  const arabicPanel = page.getByRole('group', { name: ar.lang_extension_recovery_for.replace('{id}', id) });
  const refs = arabicPanel.locator('[role=alert] bdi[dir=ltr]');
  const next = arabicPanel.getByRole('button', { name: ar.lang_next_page });
  const previous = arabicPanel.getByRole('button', { name: ar.lang_previous_page });
  await next.press('Enter');
  await previous.waitFor();
  assert.deepEqual(await refs.allTextContents(), last.items.map(row => row.saleId));
  assert.equal(await arabicPanel.evaluate(node => node === document.activeElement), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({ fullPage: true, path: require('node:path').join(process.env.PRINT_EVIDENCE_DIR, 'pages-ar.png') });
  await previous.press('Enter');
  await next.waitFor();
  assert.deepEqual(await refs.allTextContents(), bounded.items.map(row => row.saleId));
  await page.evaluate(() => {
    const original = globalThis.fetch;
    globalThis.fetch = (path, options) => {
      if (path.includes('?review=')) options.headers.Authorization = 'revoked';
      return original(path, options);
    };
  });
  await next.press('Enter');
  await arabicPanel.waitFor({ state: 'detached' });
  assert.equal(await page.locator('bdi').count(), 0);
  await page.getByRole('button', { name: ar.lang_refresh, exact: true }).press('Enter');
  await next.waitFor();
  await page.evaluate(() => {
    globalThis.PosnicPro.local.get = () => 'other';
    globalThis.dispatchEvent(new Event('storage'));
  });
  await arabicPanel.waitFor({ state: 'detached' });
  assert.equal(await page.locator('bdi').count(), 0);
  await payments.updateOne({ _id: payment._id }, { $set: { status: 'cancelled' } });
  await nextPage('manager', 409);
  await payments.updateMany(key, { $set: { status: 'cancelled' } });
  assert.deepEqual((await request(id)).items, []);
  assert.equal(await target.collection('sales').countDocuments(), 1);
  assert.deepEqual(calls, originalCalls);
});

for (const interrupted of [false, true])
test('restored keyed capture requires fresh installation approval and a verified manager receipt, interrupted=' +
  interrupted, async t => {
  const { f, input, calls, options } = await interruptedCapture(true, true);
  const before = { ...calls };
  const { scope, extensionId: id } = f.context;
  const key = { license: scope.license, branch_id: scope.branchId, extensionId: id };
  const source = client.db('capture_source_' + new ObjectId());
  const target = client.db('capture_target_' + new ObjectId());
  const payment = await db.collection('extension_payments').findOne({ _id: input.paymentId });
  for (const [name, filter] of [
    ['branches', { _id: scope.branchId }], ['users', { license: scope.license }],
    ['items', { _id: f.item._id }], ['extension_stock_commands', { _id: payment.stockOperationId }],
    ['extension_checkout_origins', { origin: payment.checkoutOrigin }],
    ['extension_payments', { _id: input.paymentId }], ['dojo_payment_operations', { license: scope.license }],
  ]) {
    const record = await db.collection(name).findOne(filter);
    assert.ok(record, name);
    await source.collection(name).insertOne(record);
  }
  const fs = require('node:fs');
  const root = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'capture-restore-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const path = require('node:path');
  const { publicKey, zip } = require('../../tests/helpers/extension-github-fixture.cjs');
  const queue = require('../src/services/extension-install-queue');
  const access = require('../src/services/extension-access');
  const review = require('../src/services/extension-release-review');
  const policy = require('../../src/extension-access-policy');
  const { stageExtensionArchive } = require('../src/services/extension-installation');
  const packages = { root: path.join(root, 'packages'), db: target, publicKey };
  const releases = [];
  t.mock.method(review, 'approvals', () => releases);
  for (const version of ['1.1.0', '1.2.0']) {
    const blob = await zip(version, false, false, id);
    const { sha256, packageDigest } = await stageExtensionArchive(blob, packages);
    releases.push({ id, version, sha256, packageDigest, status: 'approved', execution: 'trusted-node-v1' });
  }
  const originalRelease = releases[0];
  if (interrupted) {
    // The command committed its result, but its receipt index was never
    // written. A separate terminal capture is waiting for the same branch.
    const { executeNamespace } = require('../src/services/extension-namespace');
    const descriptor = { ...originalRelease, initialState: {}, commands: { read: ['read'] },
      plan: async () => ({ state: { saved: true }, result: { recorded: true }, effects: [] }) };
    const interruptedDb = { collection(name, opts) {
      const col = source.collection(name, opts);
      if (name === 'extension_command_receipts')
        col.updateOne = async () => { throw Error('receipt index interrupted'); };
      return col;
    } };
    await assert.rejects(executeNamespace(interruptedDb, scope, descriptor,
      { userId: f.context.actorId, permissions: ['read'] },
      { command: { type: 'read' }, requestKey: 'capture-restore-command', expectedRevision: 0 }, {}),
    /receipt index interrupted/);
  } else {
    await source.collection('extension_namespaces').insertOne({
      ...key, lifecycle: { enabled: false, generation: 1 },
    });
  }
  await source.collection('extension_installations').insertOne({
    ...key, enabled: true, version: originalRelease.version, packageDigest: originalRelease.packageDigest,
  });
  const manager = database => {
    const Backup = require('../../src/backup-manager');
    const backup = new Backup({ userDataPath: root, dbName: database.databaseName, getMongoUri: () => mongo.getUri() });
    backup.grantBackupPath(root);
    backup.saveConfig({ path: root });
    return backup;
  };
  const copy = await manager(source).runBackup();
  assert.equal(copy.success, true, copy.error);
  const restore = await manager(target).restoreBackup(copy.path);
  assert.equal(restore.success, true, restore.error);
  assert.equal(await target.collection('extension_checkout_origins').countDocuments(), 0);
  const wrong = await paymentRecoveryClient(t, scope, 'terminal-recovery', target);
  const { request, manager: reviewer } = await paymentRecoveryClient(t, scope, 'terminal-recovery',
    target, mongoose.connection.useDb(target.databaseName));
  await request(id, 'manager', 409);
  const installations = target.collection('extension_installations');
  const activate = () => queue.apply(packages);
  const approve = async (release, expectedRevision) => {
    await queue.queue({ ...packages, scope, id, version: release.version,
      async beforeQueue(descriptor) {
        await access.save(target, scope, descriptor,
          { userId: String(reviewer), permissions: ['manage'] }, {
            packageDigest: release.packageDigest, expectedRevision, permissions: ['orders.read'],
            policyDigest: policy.digest(descriptor.accessPolicy),
          }, { pending: true, archiveReview: { sha256: release.sha256, status: 'approved' } });
      },
    });
  };
  queue.queue({ ...packages, scope, id, version: originalRelease.version });
  await assert.rejects(activate(), { code: 'extension_access_approval_required' });
  queue.cancel({ root: packages.root, scope });
  await approve(releases[1], 0);
  await assert.rejects(activate(), { code: interrupted
    ? 'extension_activation_operation_pending' : 'extension_activation_checkout_pending' });
  assert.equal((await installations.findOne(key)).enabled, false);
  assert.equal(fs.existsSync(path.join(packages.root, id, 'current')), false);
  queue.cancel({ root: packages.root, scope });
  await approve(originalRelease, 1);
  originalRelease.status = 'blocked';
  await assert.rejects(activate(), { code: 'extension_release_withdrawn' });
  originalRelease.status = 'approved';
  // Version labels alone are insufficient. A backup with a different
  // installed digest cannot authorize this checkout under new code.
  await installations.updateOne(key, { $set: { packageDigest: 'f'.repeat(64) } });
  await assert.rejects(activate(), { code: interrupted
    ? 'extension_activation_operation_pending' : 'extension_activation_checkout_pending' });
  await installations.updateOne(key, { $set: { packageDigest: originalRelease.packageDigest } });
  const elsewhere = { ...key, _id: 'unmatched-payment', branch_id: new ObjectId(), status: 'pending' };
  await target.collection('extension_payments').insertOne(elsewhere);
  await assert.rejects(activate(), { code: interrupted
    ? 'extension_activation_operation_pending' : 'extension_activation_checkout_pending' });
  await target.collection('extension_payments').updateOne({ _id: elsewhere._id }, { $set: { status: 'cancelled' } });
  const states = target.collection('extension_namespaces');
  const receipts = target.collection('extension_command_receipts');
  const savedState = await states.findOne(key);
  if (interrupted) {
    assert.equal(savedState.pending.phase, 'applied');
    const held = { code: 'extension_activation_operation_pending' };
    for (const patch of [
      { 'pending.phase': 'planned' }, { 'data.saved': false }, { 'pending.receipt.result.recorded': false },
    ]) {
      await states.updateOne(key, { $set: patch });
      await assert.rejects(activate(), held);
      await states.replaceOne(key, savedState);
    }
    const operations = target.collection('dojo_payment_operations');
    await operations.updateOne({ license: scope.license }, { $set: { status: 'pending' } });
    await assert.rejects(activate(), held);
    await operations.updateOne({ license: scope.license }, { $set: { status: 'captured' } });
    assert.deepEqual(await states.findOne(key), savedState);
    assert.equal(await receipts.countDocuments(), 0);
    // Change the outcome after the receipt is indexed but before the
    // pending command is released. Recovery must retain both journals.
    const collection = target.collection.bind(target);
    const hook = t.mock.method(target, 'collection', (name, opts) => {
      const col = collection(name, opts);
      if (name === 'extension_command_receipts') {
        const write = col.updateOne.bind(col);
        col.updateOne = async (...args) => {
          const result = await write(...args);
          await operations.updateOne({ license: scope.license }, { $set: { status: 'pending' } });
          return result;
        };
      }
      return col;
    });
    try {
      await assert.rejects(activate(), held);
    } finally {
      hook.mock.restore();
    }
    assert.equal(await receipts.countDocuments(), 1);
    assert.deepEqual(await states.findOne(key), savedState);
    assert.equal((await installations.findOne(key)).enabled, false);
    assert.equal(await target.collection('sales').countDocuments(), 0);
    assert.deepEqual(calls, before);
    await operations.updateOne({ license: scope.license }, { $set: { status: 'captured' } });
  }
  assert.equal((await activate()).packageDigest, originalRelease.packageDigest);
  if (interrupted) {
    const settled = await states.findOne(key);
    assert.deepEqual(settled.data, savedState.data);
    assert.equal(settled.pending, undefined);
    assert.equal(settled.revision, savedState.revision);
    assert.deepEqual(await receipts.find().toArray(),
      [{ _id: savedState.pending.operationId, ...savedState.pending.receipt }]);
    const event = await target.collection('extension_lifecycle_events').findOne(key);
    assert.equal(event.action, 'disabled');
    assert.equal(event.actorId, String(reviewer));
  }
  assert.equal(queue.read(packages.root), null);
  const approved = await installations.findOne(key);
  assert.equal(approved.enabled, true);
  assert.equal(approved.accessConsent.approvedBy, String(reviewer));
  assert.equal(approved.accessConsent.packageDigest, originalRelease.packageDigest);
  assert.equal((await target.collection('extension_namespaces').findOne(key)).lifecycle.enabled, false);
  assert.deepEqual(await target.collection('extension_payments').findOne({ _id: input.paymentId }), payment);
  const restored = { ...f.context, db: target };
  await assert.rejects(processDojoPayment(restored, input, options), { code: 'extension_payment_origin_required' });
  const [item] = (await request(id)).items;
  assert.equal(item.paymentId, input.paymentId);
  const action = { id, paymentId: item.paymentId, confirmation: item.confirmation, receiptVerified: true };
  await request(action, 'revoked', 403);
  await request({ ...action, receiptVerified: false }, 'manager', 409);
  const operations = target.collection('dojo_payment_operations');
  const original = await operations.findOne({ license: scope.license });
  await operations.updateOne({ _id: original._id }, { $set: { status: 'pending' } });
  await request(action, 'manager', 409);
  assert.equal(await target.collection('sales').countDocuments(), 0);
  await operations.replaceOne({ _id: original._id }, original);
  const [misrouted] = (await wrong.request(id)).items;
  await wrong.request({ ...action, confirmation: misrouted.confirmation }, 'manager', 409);
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 0);
  assert.equal(await target.collection('sales').countDocuments(), 0);
  assert.equal((await target.collection('extension_payments').findOne({ _id: input.paymentId })).status, 'pending');
  const { enableMultiTenant, isMultiTenant } = require('../src/db/tenant-context');
  // A second server can have the same database name and an old copy
  // of the payment. It cannot see the new manager claim on the target.
  const other = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  let stale;
  t.after(async () => {
    await stale?.close();
    await other.stop();
  });
  stale = await mongoose.createConnection(other.getUri(target.databaseName)).asPromise();
  assert.equal(stale.name, target.databaseName);
  await stale.db.collection('extension_payments').insertOne(payment);
  const staleClient = await paymentRecoveryClient(t, scope, 'terminal-recovery', target, stale);
  const previousMode = isMultiTenant();
  enableMultiTenant(true);
  try {
    const [staleItem] = (await staleClient.request(id)).items;
    await staleClient.request({ ...action, confirmation: staleItem.confirmation }, 'manager', 409);
    assert.equal(await stale.db.collection('sales').countDocuments(), 0);
    assert.equal(await target.collection('sales').countDocuments(), 0);
    const held = await target.collection('extension_payments').findOne({ _id: input.paymentId });
    assert.equal(held.status, 'pending');
    assert.equal(held.terminalRecoveryResumes.length, 1);
    assert.deepEqual(await request(action), { status: 'paid', saleId: item.saleId });
    await request(action, 'manager', 409);
  } finally {
    enableMultiTenant(previousMode);
  }
  const row = await target.collection('extension_payments').findOne({ _id: input.paymentId });
  assert.equal(row.terminalRecoveryResumes.at(-1).manager, String(reviewer));
  assert.equal(row.status, 'paid');
  assert.equal(await target.collection('sales').countDocuments(), 1);
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 0);
  assert.equal((await target.collection('items').findOne({ _id: f.item._id })).available_quantity, 2);
  assert.equal(await target.collection('extension_checkout_origins').countDocuments(), 0);
  await approve(releases[1], 2);
  assert.equal((await activate()).packageDigest, releases[1].packageDigest);
  assert.equal((await installations.findOne(key)).version, releases[1].version);
  assert.equal((await target.collection('extension_namespaces').findOne(key)).lifecycle.enabled, false);
  assert.equal(await target.collection('sales').countDocuments(), 1);
  assert.deepEqual(calls, before);
});

test('disabled provider recovery requires the original verified capture without contacting a terminal', async t => {
  const { f, input, calls } = await interruptedCapture();
  const { scope, extensionId: id } = f.context;
  const filter = { license: scope.license, branch_id: scope.branchId, extensionId: id };
  await db.collection('extension_installations').insertOne({
    ...filter, enabled: true, version: '1.1.0', packageDigest: 'e'.repeat(64),
  });
  await db.collection('extension_namespaces').insertOne({
    ...filter, lifecycle: { enabled: false, generation: 1 },
  });
  const { request, manager } = await paymentRecoveryClient(t, scope, 'terminal-recovery');
  const operations = db.collection('dojo_payment_operations');
  const original = await operations.findOne({ license: scope.license });
  const [item] = (await request(id)).items;
  assert.equal(item?.paymentId, input.paymentId);
  assert.equal(item.provider, 'dojo');
  assert.doesNotMatch(JSON.stringify(item), /pi_recovery|ts_recovery|tm_recovery|synthetic-merchant/);
  const action = { id, paymentId: item.paymentId, confirmation: item.confirmation, receiptVerified: true };
  await request(action, 'revoked', 403);
  await request(action, 'other', 409);
  await request({ ...action, provider: 'dojo' }, 'manager', 409);
  for (const patch of [
    { status: 'pending' }, { environment: 'production' }, { configurationId: 'wrong' },
    { valueMinor: 99 }, { currencyCode: 'EUR' }, { terminalId: 'tm_wrong' },
    { paymentIntentId: 'pi_wrong' }, { sessionId: 'ts_wrong' }, { reference: 'changed' },
    { branch_id: new ObjectId() }, { capturedAt: null }, { digest: '0'.repeat(64) },
  ]) {
    await operations.replaceOne({ _id: original._id }, { ...original, ...patch });
    const blocked = await request(id);
    assert.equal(blocked.items.length, 0);
    assert.equal(blocked.needsReview, true);
    await request(action, 'manager', 409);
  }
  await operations.replaceOne({ _id: original._id }, original);
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 0);
  assert.deepEqual(await request(action), { status: 'paid', saleId: item.saleId });
  await request(action, 'manager', 409);
  const row = await db.collection('extension_payments').findOne({ _id: input.paymentId });
  assert.equal(row.terminalRecoveryResumes[0].manager, String(manager));
  assert.equal(row.confirmation.recording, 'dojo');
  assert.equal(row.confirmation.reference, 'pi_recovery');
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 1);
  assert.equal(await f.stock(), 2);
  assert.deepEqual(calls, { intents: 1, sessions: 1, reads: 4 });
});

for (const scenario of ['cash', 'card', 'split', 'dojo', 'split during branch change']) test('manager screen settles one branch ' + scenario + ' sale through real recovery routes', {
  skip: !process.env.PLAYWRIGHT_MODULE,
}, async t => {
  const switching = scenario === 'split during branch change';
  const method = switching ? 'split' : scenario;
  const interrupted = method === 'cash' ? null : method === 'dojo' ? await interruptedCapture() :
    await interruptedTerminal(false, method);
  const f = interrupted?.f || await fixture(false, 'example.cash');
  const { scope, extensionId: id } = f.context;
  const filter = { license: scope.license, branch_id: scope.branchId, extensionId: id };
  await db.collection('extension_installations').insertOne({
    ...filter, enabled: true, version: '1.0.0', packageDigest: 'c'.repeat(64),
  });
  await db.collection('extension_namespaces').insertOne({
    ...filter, lifecycle: { enabled: false, generation: 2 },
  });
  const prepared = interrupted ? null : await preparePayment(f.context, f.input);
  const { manager, url } = await paymentRecoveryClient(t, scope);
  const page = await openRecovery(t, url, method === 'split' ? 320 : 920);
  const click = name => page.getByRole('button', { name, exact: true }).click();
  if (method !== 'cash') {
    await click('Review terminal sales');
    await click('Review terminal sale');
    await page.getByText('Sample shop', { exact: true }).waitFor();
    assert.equal(await page.getByRole('textbox').count(), 0);
    assert.ok(await page.getByRole('button', { name: 'Finish interrupted sale' }).isDisabled());
    assert.equal(await page.getByText('Cash payment').count(), method === 'split' ? 1 : 0);
    assert.equal(await page.getByText('Card payment').count(), 1);
    assert.equal(await page.getByText(/Dojo · Capture recorded locally/).count(), method === 'dojo' ? 1 : 0);
    assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), true);
    await page.getByRole('checkbox').check();
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({ path: require('node:path').join(process.env.PRINT_EVIDENCE_DIR,
        'terminal-' + method + '.png'), fullPage: true });
    if (switching) await page.evaluate(() => {
      const api = globalThis.PosnicPro;
      const send = api.request.bind(api);
      api.request = (params, done, fail) => send(params, result => {
        if (params.method === 'POST') globalThis.releaseReply = () => done(result);
        else done(result);
      }, fail);
    });
    await click('Finish interrupted sale');
    if (switching) {
      await page.waitForFunction(() => typeof globalThis.releaseReply === 'function');
      await page.evaluate(() => {
        globalThis.PosnicPro.local.get = () => 'another';
        const event = globalThis.jQuery.Event('posnic:branch-changed');
        globalThis.jQuery(document).trigger(event);
        if (event.isPropagationStopped() || event.isDefaultPrevented()) throw Error('Branch event interrupted');
      });
      const notice = page.getByRole('alert').filter({ hasText: /Do not take another payment/ });
      await notice.waitFor({ timeout: 1500 });
      assert.equal(await page.locator('.px-cash bdi, .px-cash dl, .px-cash input').count(), 0);
      assert.equal(await notice.evaluate(node => node === document.activeElement), true);
      await page.evaluate(() => {
        globalThis.PosnicPro.local.get = () => 'practice';
        globalThis.releaseReply();
      });
      assert.ok(await notice.isVisible());
      assert.equal(await page.getByText('Terminal sale recorded', { exact: true }).count(), 0);
      assert.equal(await page.getByText('Sample shop', { exact: true }).count(), 0);
      if (process.env.PRINT_EVIDENCE_DIR)
        await page.screenshot({ path: require('node:path').join(process.env.PRINT_EVIDENCE_DIR,
          'terminal-branch-change.png'), fullPage: true });
    } else await page.getByText('Terminal sale recorded', { exact: true }).waitFor();
    const row = await db.collection('extension_payments').findOne({ _id: interrupted.input.paymentId });
    assert.equal(row.status, 'paid');
    assert.equal(row.terminalRecoveryResumes[0].manager, String(manager));
    assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 1);
    assert.equal(await f.stock(), 2);
    await click('Back to Recovery');
    await click('Review terminal sales');
    await page.getByText(/No authorized terminal sales/).waitFor();
    return;
  }
  await click('Review cash sales');
  await click('Review cash sale');
  await page.getByText('Sample shop', { exact: true }).waitFor();
  const input = page.getByRole('textbox');
  await input.fill('2.00');
  await click('Review amount');
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  await input.fill('2,00');
  await click('Review amount');
  await page.getByRole('checkbox').check();
  await click('Record cash sale');
  await page.getByText('Cash sale recorded', { exact: true }).waitFor();
  const row = await db.collection('extension_payments').findOne({ _id: prepared.paymentId });
  assert.equal(row.status, 'paid');
  assert.equal(row.cashRecovery.manager, String(manager));
  assert.equal(row.cashRecovery.tenderMinor, 200);
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 1);
  assert.equal(await f.stock(), 2);
  await click('Back to Recovery');
  await click('Review cash sales');
  await page.getByText(/No eligible cash sales/).waitFor();
});

test('cash recovery requires fresh review after a branch or package change during confirmation', async t => {
  const f = await fixture();
  const { scope, extensionId: id } = f.context;
  const filter = { license: scope.license, branch_id: scope.branchId, extensionId: id };
  const installations = db.collection('extension_installations');
  const states = db.collection('extension_namespaces');
  await installations.insertOne({ ...filter, enabled: true, packageDigest: 'a'.repeat(64) });
  await states.insertOne({ ...filter, lifecycle: { enabled: false, generation: 1 } });
  const { manager, request } = await paymentRecoveryClient(t, scope);
  const recovery = require('../src/services/extension-cash-recovery');
  const { paymentId } = await preparePayment(f.context, f.input);
  const payments = db.collection('extension_payments');
  const original = await payments.findOne({ _id: paymentId });
  const sales = () => db.collection('sales').countDocuments({ license: scope.license });
  const review = async () => ({
    id, paymentId, cashReceived: true, tenderMinor: 200,
    confirmation: (await request(id)).items[0].confirmation,
  });
  for (const change of [
    () => states.updateOne(filter, { $inc: { 'lifecycle.generation': 2 } }),
    () => installations.updateOne(filter, { $set: { packageDigest: 'b'.repeat(64) } }),
    () => states.updateOne(filter, { $set: { 'lifecycle.enabled': true } }),
  ]) {
    const input = await review();
    let changed = false;
    await assert.rejects(recovery.settle(db, scope, String(manager), input, async () => {
      changed = (await change()).modifiedCount === 1;
    }), { code: 'extension_cash_recovery_unavailable', status: 409 });
    assert.equal(changed, true);
    assert.deepEqual(await payments.findOne({ _id: paymentId }), original);
    assert.equal(await sales(), 0);
    await request(input, 'manager', 409);
  }
  await states.updateOne(filter, { $set: { 'lifecycle.enabled': false }, $inc: { 'lifecycle.generation': 2 } });
  const fresh = await review();
  assert.equal((await request(fresh)).status, 'paid');
  await request(fresh, 'manager', 409);
  assert.equal(await sales(), 1);
  assert.equal(await f.stock(), 2);
});

test('cash recovery only resumes the authorized branch sale with its frozen tender', async t => {
  const f = await fixture();
  const { scope, extensionId: id } = f.context;
  const filter = { license: scope.license, branch_id: scope.branchId, extensionId: id };
  await db.collection('extension_installations').insertOne({
    ...filter, enabled: true, packageDigest: 'a'.repeat(64),
  });
  const states = db.collection('extension_namespaces');
  await states.insertOne({ ...filter, lifecycle: { enabled: true, generation: 1 } });
  const { manager, request } = await paymentRecoveryClient(t, scope);
  await request(id, 'manager', 409);
  await states.updateOne(filter, { $set: { 'lifecycle.enabled': false, pending: { phase: 'planned' } } });
  await request(id, 'manager', 409);
  await states.updateOne(filter, { $unset: { pending: '' } });
  const payments = db.collection('extension_payments');
  const prepared = await preparePayment(f.context, f.input);
  const original = await payments.findOne({ _id: prepared.paymentId });
  for (const [i, extra] of [
    { license: new ObjectId() }, { branch_id: new ObjectId() }, { method: 'card' },
    { method: 'split' }, { provider: { status: 'unknown' } }, { providerCommitDocument: {} },
  ].entries()) {
    await payments.insertOne({ ...original, ...extra, _id: String(i).repeat(64) });
  }
  const { items } = await request(id);
  assert.deepEqual(items.map(item => item.paymentId), [prepared.paymentId]);
  const input = { id, paymentId: prepared.paymentId, tenderMinor: 200, cashReceived: true,
    confirmation: items[0].confirmation };
  await states.updateOne(filter, { $inc: { 'lifecycle.generation': 1 } });
  await request(input, 'manager', 409);
  await assert.rejects(confirmCash(f.context, input, {
    saveSale: (payload, saleId, mode, ctx, options) =>
      require('../src/services/sale.service').processSale(payload, saleId, mode, ctx, {
        ...options,
        beforeStockCommit: async (...args) => {
          await options.beforeStockCommit(...args);
          throw Error('Interrupted cash sale');
        },
      }),
  }), { code: 'extension_payment_sale_unresolved' });
  const [resume] = (await request(id)).items;
  assert.equal(resume.resume, true);
  assert.equal(resume.tenderMinor, 200);
  await request(input, 'manager', 409);
  input.confirmation = resume.confirmation;
  await request({ ...input, tenderMinor: 300 }, 'manager', 409);
  assert.equal((await request(input)).status, 'paid');
  await request(input, 'manager', 409);
  const saved = await payments.findOne({ _id: prepared.paymentId });
  assert.equal(saved.cashRecoveryResumes[0].manager, String(manager));
  assert.equal(saved.attempt.id, f.context.operationId);
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 1);
  assert.equal(await f.stock(), 2);
});

test('synthetic basket survives emergency disable and signed rollback during a cash checkout', async (t) => {
  const { f, id, stage, restart, root, queue, runtime, releases, scope, actorId } =
    await checkoutPackages(t, 'example.basket');
  const namespace = require('../src/services/extension-namespace');
  const recovery = require('../src/services/extension-recovery');
  const filter = { license: scope.license, branch_id: scope.branchId, extensionId: id };
  const states = db.collection('extension_namespaces');
  const installed = () => db.collection('extension_installations').findOne(filter);
  const actor = { userId: actorId, permissions: ['manage'] };
  const basket = { version: 1, baskets: [{ id: 'held-01', lines: f.input.lines }] };
  await stage(0);
  await restart();
  const original = (await installed()).accessConsent;
  assert.deepEqual(original.permissions, ['orders.read']);
  await namespace.setEnabled(db, scope, runtime.get(id), actor, true);
  assert.equal((await states.updateOne(filter, { $set: { data: basket } })).modifiedCount, 1);
  await stage(1);
  assert.deepEqual((await restart()).failures, []);
  assert.equal(runtime.get(id).version, '1.1.0');
  assert.deepEqual((await states.findOne(filter)).data, basket);
  const payment = await preparePayment(f.context, f.input);
  assert.equal(payment.status, 'pending');
  assert.equal(await f.stock(), 2);
  // Simulate on-disk damage before accessing the host recovery route.
  require('node:fs').writeFileSync(require('node:path').join(root, id, 'versions', '1.1.0', 'worker.js'), '');
  await recovery.recover(db, scope, actorId, { id, action: 'disable' });
  assert.equal((await states.findOne(filter)).lifecycle.enabled, false);
  const prior = await recovery.recover(db, scope, actorId, { id, action: 'previous' });
  assert.equal(prior.packageDigest, original.packageDigest);
  assert.equal(prior.currentDigest, releases[1].packageDigest);
  await stage(0, prior.currentDigest);
  const held = await restart([]);
  assert.ok(held.failures.some(failure => failure.code === 'extension_activation_checkout_pending'));
  assert.equal((await states.findOne(filter)).lifecycle.enabled, false);
  assert.deepEqual((await states.findOne(filter)).data, basket);
  assert.equal(await f.stock(), 2);
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 0);
  assert.equal(await queue.reviewPending(db, root, queue.read(root)), 'waiting-checkout');
  const { manager, request } = await paymentRecoveryClient(t, scope);
  for (const role of ['key', 'staff', 'no-sales']) await request(id, role, 403);
  const { items } = await request(id);
  assert.equal(items.length, 1);
  const [entry] = items;
  assert.equal(entry.paymentId, payment.paymentId);
  assert.equal(entry.valueMinor, 100);
  assert.deepEqual(Object.keys(entry).sort(), [
    'confirmation', 'createdAt', 'currencyCode', 'currencyDigits', 'paymentId', 'resume',
    'saleId', 'valueMinor',
  ]);
  const input = { id, paymentId: entry.paymentId, confirmation: entry.confirmation,
    tenderMinor: 200, cashReceived: true };
  await request(input, 'revoked', 403);
  await request(input, 'other', 409);
  for (const patch of [{ cashReceived: false }, { tenderMinor: 99 }, { id: 'another.shop' },
    { paymentId: { $ne: null } }, { actorId }, { confirmation: 'stale' }])
    await request({ ...input, ...patch }, 'manager', 409);
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 0);
  const paid = await request(input);
  assert.deepEqual(paid, { status: 'paid', saleId: entry.saleId, changeMinor: 100 });
  assert.equal((await request(id)).items.length, 0);
  const journal = await db.collection('extension_payments').findOne({ _id: entry.paymentId });
  assert.equal(journal.cashRecovery.manager, String(manager));
  assert.equal(journal.actorId, actorId);
  assert.equal(journal.cashRecovery.tenderMinor, 200);
  const sales = () => db.collection('sales').find({ license: scope.license }).toArray();
  const before = await sales();
  assert.equal(before.length, 1);
  assert.equal(Number(before[0].sales_total), 1);
  await restart();
  assert.equal(runtime.get(id).packageDigest, original.packageDigest);
  assert.equal(queue.read(root), null);
  const restored = await installed();
  assert.deepEqual(restored.quarantinedDigests, [prior.currentDigest]);
  assert.deepEqual(restored.accessConsent.permissions, original.permissions);
  assert.equal(restored.accessConsent.packageDigest, original.packageDigest);
  const state = await states.findOne(filter);
  assert.equal(state.lifecycle.enabled, false);
  assert.deepEqual(state.data, basket);
  await request(input, 'manager', 409);
  assert.deepEqual(await sales(), before);
  assert.equal(await f.stock(), 2);
});

test('queued update during offline card capture waits for reconciliation across restart', async (t) => {
  const { f, id, stage, restart, root, queue, runtime, releases, scope } = await checkoutPackages(t);
  const fs = require('node:fs');
  const path = require('node:path');
  await stage(0);
  await restart();
  assert.equal(runtime.get(id).packageDigest, releases[0].packageDigest);
  const payment = await preparePayment(f.context, { ...f.input, method: 'card' });
  let online = true, captured = false, charges = 0, intent;
  const session = () => ({
    id: 'ts_checkout', terminalId: 'tm_checkout', status: captured ? 'Captured' : 'Initiated',
    details: { sessionType: 'Sale', sale: { paymentIntentId: 'pi_checkout' } },
  });
  const provider = {
    environment: 'sandbox',
    async createIntent(quote) {
      charges++;
      const amount = { value: quote.valueMinor, currencyCode: 'GBP' };
      intent = { id: 'pi_checkout', reference: quote.reference, captureMode: 'Auto',
        status: 'Created', amount, totalAmount: amount };
      return intent;
    },
    createSession: async () => session(),
    async getSession() {
      if (!online) throw Error('Synthetic network outage');
      return session();
    },
    async getIntent() {
      if (!online) throw Error('Synthetic network outage');
      return { ...intent, status: captured ? 'Captured' : 'Created' };
    },
  };
  const poll = () => processDojoPayment(f.context, { paymentId: payment.paymentId },
    { provider, configurationId: 'merchant-checkout', terminalId: 'tm_checkout' });
  assert.equal((await poll()).status, 'pending');
  await stage(1);
  online = false;
  captured = true;
  const boot = await restart();
  assert.equal(runtime.get(id).packageDigest, releases[0].packageDigest);
  assert.equal(queue.read(root).version, '1.1.0');
  assert.equal(boot.failures[0].code, 'extension_activation_checkout_pending');
  assert.equal(await queue.reviewPending(db, root, queue.read(root)), 'waiting-checkout');
  assert.equal(fs.existsSync(path.join(root, id, 'activation.pending.json')), false);
  await assert.rejects(poll(), /Synthetic network outage/);
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 0);
  await restart();
  assert.equal(runtime.get(id).version, '1.0.0');
  online = true;
  assert.equal((await poll()).status, 'paid');
  const payments = db.collection('extension_payments');
  const sibling = { license: new ObjectId(), branch_id: new ObjectId(), extensionId: id };
  const { insertedId } = await payments.insertOne({ ...sibling, status: 'submitting' });
  await restart();
  assert.equal(runtime.get(id).version, '1.0.0');
  assert.equal(await queue.reviewPending(db, root, queue.read(root)), 'waiting-checkout');
  await payments.updateOne({ _id: insertedId }, { $set: { status: 'rejected' } });
  await payments.insertOne({ ...sibling, extensionId: 'example.other', status: 'pending' });
  assert.equal(await queue.reviewPending(db, root, queue.read(root)), undefined);
  const finalBoot = await restart();
  assert.equal(runtime.get(id).packageDigest, releases[1].packageDigest);
  assert.deepEqual(finalBoot.failures, []);
  assert.equal(queue.read(root), null);
  assert.equal((await poll()).status, 'paid');
  assert.equal(charges, 1);
  const sales = await db.collection('sales').find({ license: scope.license }).toArray();
  assert.equal(sales.length, 1);
  assert.equal(sales[0].payment_mode, 'Card');
  assert.equal(Number(sales[0].sales_total), 1);
  assert.equal(await f.stock(), 2);
});

test('Dojo capture commits one normal Card sale and adjusted stock is never deducted again', async () => {
  const f = await fixture(true);
  const prepared = await preparePayment(f.context, { ...f.input, method: 'card' });
  let intent,
    creates = 0;
  const provider = {
    environment: 'sandbox',
    createIntent: async (quote) => {
      creates++;
      intent = {
        id: 'pi_test',
        reference: quote.reference,
        captureMode: 'Auto',
        status: 'Created',
        amount: { value: quote.valueMinor, currencyCode: 'GBP' },
        totalAmount: { value: quote.valueMinor, currencyCode: 'GBP' },
      };
      return intent;
    },
    createSession: async () => ({
      id: 'ts_test',
      terminalId: 'tm_test',
      status: 'Initiated',
      details: { sessionType: 'Sale', sale: { paymentIntentId: 'pi_test' } },
    }),
    getSession: async () => ({
      id: 'ts_test',
      terminalId: 'tm_test',
      status: intent.status === 'Captured' ? 'Captured' : 'Initiated',
      details: { sessionType: 'Sale', sale: { paymentIntentId: 'pi_test' } },
    }),
    getIntent: async () => intent,
  };
  const options = { provider, configurationId: 'merchant-one', terminalId: 'tm_test' };
  const input = { paymentId: prepared.paymentId };
  const concurrent = await Promise.allSettled(
    Array.from({ length: 8 }, () => processDojoPayment(f.context, input, options))
  );
  assert.ok(
    concurrent.some((result) => result.status === 'fulfilled' && result.value.status === 'pending')
  );
  assert.equal(creates, 1);
  await assert.rejects(
    confirmExternalCard(f.context, { ...input, terminalConfirmed: true }),
    /provider_payment_in_progress/
  );
  await assert.rejects(cancelPayment(f.context, input), /provider_payment_in_progress/);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    0
  );
  intent.status = 'Captured';
  const paid = await processDojoPayment(f.context, input, options);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.recording, 'dojo');
  assert.equal(paid.reference, 'pi_test');
  assert.equal(await f.stock(), 0);
  await processDojoPayment(f.context, input, options);
  assert.equal(creates, 1);
  assert.equal(
    await db
      .collection('sales')
      .countDocuments({ license: f.context.scope.license, payment_mode: 'Card' }),
    1
  );
  await assert.rejects(
    processDojoPayment(f.context, input, { ...options, configurationId: 'another-merchant' }),
    /provider_payment_conflict/
  );
});

test('Dojo freezes the core sale before charging and later price changes cannot invalidate capture', async () => {
  const f = await fixture();
  const prepared = await preparePayment(f.context, { ...f.input, method: 'card' });
  let intent,
    creates = 0;
  const session = {
    id: 'ts_price',
    terminalId: 'tm_test',
    status: 'Captured',
    details: { sessionType: 'Sale', sale: { paymentIntentId: 'pi_price' } },
  };
  const options = {
    configurationId: 'merchant-one',
    terminalId: 'tm_test',
    provider: {
      environment: 'sandbox',
      createIntent: async (quote) => {
        creates++;
        const frozen = await db
          .collection('extension_payments')
          .findOne({ _id: prepared.paymentId });
        assert.ok(frozen.providerCommitDocument);
        assert.equal(
          await db.collection('sales').countDocuments({ license: f.context.scope.license }),
          0
        );
        intent = {
          id: 'pi_price',
          reference: quote.reference,
          captureMode: 'Auto',
          status: 'Captured',
          amount: { value: quote.valueMinor, currencyCode: 'GBP' },
          totalAmount: { value: quote.valueMinor, currencyCode: 'GBP' },
        };
        await db.collection('items').updateOne({ _id: f.item._id }, { $set: { selling_price: 2 } });
        return intent;
      },
      createSession: async () => session,
      getSession: async () => session,
      getIntent: async () => intent,
    },
  };
  const input = { paymentId: prepared.paymentId };
  const paid = await processDojoPayment(f.context, input, options);
  assert.equal(paid.status, 'paid');
  assert.equal((await processDojoPayment(f.context, input, options)).saleId, paid.saleId);
  await assert.rejects(cancelPayment(f.context, input), /provider_payment_in_progress/);
  assert.equal(creates, 1);
  assert.equal(await f.stock(), 2);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    1
  );
  const sale = await db.collection('sales').findOne({ _id: new ObjectId(paid.saleId) });
  assert.equal(Number(sale.sales_total), 1);
});

test('price changes before Dojo freeze cause no charge and leave cancellation available', async () => {
  const f = await fixture();
  const prepared = await preparePayment(f.context, { ...f.input, method: 'card' });
  await db.collection('items').updateOne({ _id: f.item._id }, { $set: { selling_price: 2 } });
  let creates = 0;
  const options = {
    configurationId: 'merchant-one',
    terminalId: 'tm_test',
    provider: {
      environment: 'sandbox',
      createIntent: async () => {
        creates++;
        throw Error('must not charge');
      },
    },
  };
  const input = { paymentId: prepared.paymentId };
  await assert.rejects(processDojoPayment(f.context, input, options), /payment_review_required/);
  assert.equal(creates, 0);
  await cancelPayment({ ...f.context, sequence: 3, operationId: 'cancel-price-change' }, input);
  assert.equal(await f.stock(), 3);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    0
  );
});

async function checkoutKey(context, operationId) {
  const { executeEffect } = require('../src/services/extension-effects');
  const result = await executeEffect({ ...context, operationId }, { kind: 'payment.open' });
  return result.checkoutKey;
}

test('extension command saves a local checkout before payment and can retry preparation', async () => {
  const f = await fixture();
  const { executeNamespace, readNamespace } = require('../src/services/extension-namespace');
  const effects = require('../src/services/extension-effects');
  const actor = { userId: f.context.actorId, permissions: ['read', 'write'] };
  const descriptor = {
    id: f.context.extensionId, version: '1.0.0', initialState: {},
    commands: { open: ['write'], prepare: ['write'] },
    plan: async ({ state, command }) => ({
      state, result: { saved: true },
      effects: [command.type === 'open' ? { kind: 'payment.open' }
        : { kind: 'payment.prepare', ...f.input, checkoutKey: state.checkoutKey }],
    }),
    finalize: async (state, [result]) => ({ ...state, ...result }),
  };
  const submit = (type, expectedRevision) => executeNamespace(db, f.context.scope, descriptor,
    actor, { requestKey: 'checkout-command-' + expectedRevision, expectedRevision, command: { type } }, effects);
  const read = async () => (await readNamespace(db, f.context.scope, descriptor, actor)).state;
  await submit('open', 0);
  const opened = await read();
  assert.equal(typeof opened.checkoutKey, 'string');
  assert.equal(await f.stock(), 3);
  await submit('prepare', 1);
  const pending = await read();
  assert.equal(pending.status, 'pending');
  await submit('prepare', 2);
  assert.equal((await read()).paymentId, pending.paymentId);
  assert.equal(await f.stock(), 2);
  assert.equal(await db.collection('extension_payments').countDocuments({ license: f.context.scope.license }), 1);
});

test('desktop upgrade holds an unbound keyed attempt without blocking legacy unkeyed cash', async t => {
  const settled = await fixture();
  const oldKey = await checkoutKey(settled.context, 'previously-paid');
  const previousInput = { ...settled.input, checkoutKey: oldKey };
  const previousPayment = await preparePayment(settled.context, previousInput);
  await confirmCash(settled.context, { paymentId: previousPayment.paymentId, tenderMinor: 100 });
  const f = await fixture();
  const key = await checkoutKey(f.context, 'before-desktop-binding');
  const input = { ...f.input, checkoutKey: key };
  const pending = await preparePayment(f.context, input);
  assert.equal(pending.status, 'pending');
  const row = await db.collection('extension_payments').findOne({ _id: pending.paymentId });
  const hostPath = require.resolve('../src/services/extension-checkout-host');
  const previous = require.cache[hostPath];
  delete require.cache[hostPath];
  t.after(() => { require.cache[hostPath] = previous; });
  require(hostPath).configureDesktop(() => 'desktop-after-upgrade', 'original');
  const held = { code: 'extension_payment_origin_required' };
  await assert.rejects(checkoutKey(f.context, 'after-upgrade'), held);
  await assert.rejects(confirmCash(f.context, { paymentId: pending.paymentId, tenderMinor: 100 }), held);
  assert.deepEqual(await db.collection('extension_payments').findOne({ _id: pending.paymentId }), row);
  assert.equal(await f.stock(), 2);
  assert.equal(await checkoutKey(settled.context, 'previously-paid'), oldKey);
  const replay = await preparePayment(settled.context, previousInput);
  assert.equal(replay.status, 'paid');
  assert.equal(replay.saleId, previousPayment.saleId);
  const nextKey = await checkoutKey(settled.context, 'fresh-after-upgrade');
  assert.notEqual(nextKey, oldKey);
  assert.equal(await settled.stock(), 2);
  assert.equal(await db.collection('sales').countDocuments({ license: settled.context.scope.license }), 1);
  const legacy = await fixture();
  const payment = await preparePayment(legacy.context, legacy.input);
  const result = await confirmCash(legacy.context, { paymentId: payment.paymentId, tenderMinor: 100 });
  assert.equal(result.status, 'paid');
  assert.equal(await legacy.stock(), 2);
});

test('desktop database copy cannot take over an outstanding checkout on another machine or profile', async t => {
  const hostPath = require.resolve('../src/services/extension-checkout-host');
  const previous = require.cache[hostPath];
  delete require.cache[hostPath];
  t.after(() => {
    delete require.cache[hostPath];
    if (previous) require.cache[hostPath] = previous;
  });
  const host = require(hostPath);
  const f = await fixture();
  const { scope } = f.context;
  const held = { code: 'extension_payment_origin_required' };
  const open = ctx => checkoutKey(ctx, 'same-desktop-checkout');
  host.configureDesktop(() => { throw Error('unavailable'); }, 'original');
  await assert.rejects(open(f.context), held);
  const origins = 'extension_checkout_origins';
  let reads = 0;
  host.configureDesktop(() => { reads++; return 'machine-a'; }, 'original');
  const key = await open(f.context);
  const input = { ...f.input, checkoutKey: key, method: 'card' };
  const payment = await preparePayment(f.context, input);
  const record = await db.collection(origins).findOne({ origin: key.split(':')[0] });
  assert.match(record.hostBinding, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(record).includes('machine-a'), false);
  assert.equal(reads, 1);
  const copy = client.db('copied_' + scope.branchId);
  const copied = { ...f.context, db: copy };
  for (const name of ['branches', 'users', 'items', 'extension_payments', 'extension_stock_commands', origins]) {
    const documents = await db.collection(name).find(name === origins ? { _id: record._id } :
      { license: scope.license }).toArray();
    if (documents.length) await copy.collection(name).insertMany(documents);
  }
  const payments = copy.collection('extension_payments');
  const before = await payments.findOne({ _id: payment.paymentId });
  assert.equal(before.status, 'pending');
  const movement = await copy.collection('extension_stock_commands').findOne({ _id: before.stockOperationId });
  assert.equal(movement.phase, 'committed');
  let calls = 0;
  const options = { configurationId: 'merchant-one', terminalId: 'tm_test', provider: {
    environment: 'sandbox', async createIntent() { calls++; throw Error('unexpected dispatch'); },
  } };
  const { runWithTenant, enableMultiTenant, isMultiTenant } = require('../src/db/tenant-context');
  const old = isMultiTenant();
  enableMultiTenant(true);
  try {
    await runWithTenant({ db: copy, connection: mongoose.connection.useDb(copy.databaseName) }, async () => {
      for (const [machine, profile] of [['machine-b', 'original'], ['machine-a', 'profile-b'], [null, 'original']]) {
        host.configureDesktop(() => machine, profile);
        await assert.rejects(open(copied), held);
        assert.deepEqual(await preparePayment(copied, input), { rejected: true, failureCode: held.code });
        await assert.rejects(processDojoPayment(copied, payment, options), held);
        await assert.rejects(confirmExternalCard(copied, { paymentId: payment.paymentId, terminalConfirmed: true }), held);
        await assert.rejects(cancelPayment(copied, payment), held);
      }
      host.configureDesktop(() => 'machine-b', 'original');
      await payments.updateOne({ _id: payment.paymentId }, { $set: { status: 'submitting' } });
      await assert.rejects(processDojoPayment(copied, payment, options), held);
      await assert.rejects(confirmExternalCard(copied, { paymentId: payment.paymentId, terminalConfirmed: true }), held);
      await payments.updateOne({ _id: payment.paymentId }, { $set: { status: 'pending' } });
    });
  } finally { enableMultiTenant(old); }
  assert.equal(calls, 0);
  assert.deepEqual(await payments.findOne({ _id: payment.paymentId }), before);
  assert.deepEqual(await copy.collection(origins).findOne({ _id: record._id }), record);
  assert.deepEqual(await copy.collection('extension_stock_commands').findOne({ _id: movement._id }), movement);
  assert.equal(await copy.collection('sales').countDocuments(), 0);
  assert.equal(await copy.collection('dojo_payment_operations').countDocuments(), 0);
  assert.equal((await copy.collection('items').findOne({ _id: f.item._id })).available_quantity, 2);
  host.configureDesktop(() => 'machine-a', 'original');
  assert.equal(await open(f.context), key);
  const retry = await preparePayment(f.context, input);
  assert.equal(retry.paymentId, payment.paymentId);
  assert.equal((await confirmExternalCard(f.context, {
    paymentId: retry.paymentId, terminalConfirmed: true, reference: 'original-till',
  })).status, 'paid');
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 1);
  assert.equal(await f.stock(), 2);
});

test('same branch and same basket opened independently on two tills with a lost terminal reply', async () => {
  const f = await fixture();
  const a = f.context;
  const shop = { license: a.scope.license };
  const other = client.db('pair_' + String(a.scope.branchId));
  const b = { ...a, db: other };
  for (const [name, _id] of [
    ['branches', a.scope.branchId],
    ['users', new ObjectId(a.actorId)],
    ['items', f.item._id],
  ]) {
    await other.collection(name).insertOne(await db.collection(name).findOne({ _id }));
  }
  const open = (ctx) => checkoutKey(ctx, 'same-local-command-101');
  const [one, two] = await Promise.all([open(a), open(b)]);
  assert.notEqual(one, two);
  const order = (key) => ({ ...f.input, checkoutKey: key, method: 'card' });
  const [x, y] = await Promise.all([preparePayment(a, order(one)), preparePayment(b, order(two))]);
  assert.equal(x.valueMinor, 100);
  assert.equal(y.valueMinor, 100);
  assert.notEqual(x.saleId, y.saleId);
  assert.notEqual(x.paymentId, y.paymentId);
  let calls = 0;
  const options = {
    configurationId: 'merchant-one',
    terminalId: 'tm_test',
    provider: {
      environment: 'sandbox',
      async createIntent() {
        calls++;
        throw Error('interrupted reply');
      },
    },
  };
  await assert.rejects(processDojoPayment(a, x, options), /interrupted reply/);
  const { runWithTenant, enableMultiTenant, isMultiTenant } = require('../src/db/tenant-context');
  const before = await other.collection('extension_payments').findOne({ _id: y.paymentId });
  const confirm = () =>
    confirmExternalCard(b, { paymentId: y.paymentId, terminalConfirmed: true, reference: 'pair-002' });
  const mismatch = { code: 'extension_sale_commit_invalid' };
  await assert.rejects(confirm(), mismatch);
  await assert.rejects(processDojoPayment(b, y, options), mismatch);
  assert.equal(calls, 1);
  assert.equal(await db.collection('sales').countDocuments(shop), 0);
  assert.equal(await other.collection('sales').countDocuments(shop), 0);
  assert.deepEqual(await other.collection('extension_payments').findOne({ _id: y.paymentId }), before);
  const old = isMultiTenant();
  let paid;
  enableMultiTenant(true);
  try {
    paid = await runWithTenant(
      { db: other, connection: mongoose.connection.useDb(other.databaseName) },
      confirm
    );
  } finally {
    enableMultiTenant(old);
  }
  assert.equal(await db.collection('sales').countDocuments(shop), 0);
  assert.equal(paid.status, 'paid');
  assert.equal(await other.collection('sales').countDocuments(shop), 1);
  const sale = await other.collection('sales').findOne({});
  assert.equal(String(sale._id), String(y.saleId));
  await db.collection('sales').insertOne(sale);
  const replay = await preparePayment(a, order(await open(a)));
  assert.equal(replay.paymentId, x.paymentId);
  await assert.rejects(processDojoPayment(a, replay, options), /reconciliation_required/);
  assert.equal(calls, 1);
  for (const [ctx, key] of [
    [a, two],
    [b, one],
  ]) {
    assert.deepEqual(await preparePayment(ctx, order(key)), {
      rejected: true,
      failureCode: 'extension_payment_origin_required',
    });
    assert.equal(
      await ctx.db.collection('extension_checkout_origins').countDocuments({ routeProbe: true }),
      0
    );
    assert.equal(await ctx.db.collection('sales').countDocuments(shop), 1);
    assert.equal(await ctx.db.collection('extension_payments').countDocuments(shop), 1);
    assert.equal((await ctx.db.collection('items').findOne({ _id: f.item._id })).available_quantity, 2);
  }
});

test('identical copied payment on another server cannot authorize terminal dispatch', async t => {
  const f = await fixture();
  const payment = await preparePayment(f.context, { ...f.input, method: 'card' });
  const other = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
    instance: { args: ['--wiredTigerCacheSizeGB', '0.25'] },
  });
  let stale;
  t.after(async () => {
    await stale?.close();
    await other.stop();
  });
  stale = await mongoose.createConnection(other.getUri(db.databaseName)).asPromise();
  const filter = { _id: payment.paymentId };
  const before = await db.collection('extension_payments').findOne(filter);
  await stale.db.collection('extension_payments').insertOne(before);
  const { runWithTenant, enableMultiTenant, isMultiTenant } = require('../src/db/tenant-context');
  const old = isMultiTenant();
  let calls = 0;
  const options = {
    configurationId: 'merchant-one',
    terminalId: 'tm_test',
    provider: {
      environment: 'sandbox',
      async createIntent() {
        calls++;
        throw Error('unexpected dispatch');
      },
    },
  };
  enableMultiTenant(true);
  try {
    await runWithTenant({ db, connection: stale }, async () => {
      await assert.rejects(processDojoPayment(f.context, payment, options), {
        code: 'extension_sale_commit_invalid',
      });
      await assert.rejects(
        confirmExternalCard(f.context, { paymentId: payment.paymentId, terminalConfirmed: true }),
        { code: 'extension_sale_commit_invalid' }
      );
    });
  } finally {
    enableMultiTenant(old);
  }
  assert.equal(calls, 0);
  for (const store of [db, stale.db]) {
    assert.equal(
      await store.collection('extension_checkout_origins').countDocuments({ routeProbe: true }),
      0
    );
    assert.deepEqual(await store.collection('extension_payments').findOne(filter), before);
    assert.equal(await store.collection('sales').countDocuments({ _id: before.saleId }), 0);
  }
});

test('lost terminal reply cannot be retried from another installation without a synced sale', async () => {
  assert.ok(require('../src/sync/collections.json').local_only.extension_checkout_origins);
  const f = await fixture();
  const other = client.db('unresolved_' + String(f.context.scope.branchId));
  const remote = { ...f.context, db: other, operationId: 'second-till-retry-001' };
  const key = await checkoutKey(f.context, 'open-shared-order-001');
  assert.equal(await checkoutKey(f.context, 'open-shared-order-001'), key);
  const input = { ...f.input, method: 'card', checkoutKey: key };
  const pending = await preparePayment(f.context, input);
  let intents = 0;
  const options = { configurationId: 'merchant-one', terminalId: 'tm_test', provider: {
    environment: 'sandbox',
    async createIntent() { intents++; throw Error('lost terminal reply'); },
  } };
  await assert.rejects(processDojoPayment(f.context, pending, options), /lost terminal reply/);
  await assert.rejects(processDojoPayment(f.context, pending, options), /reconciliation_required/);
  const refusal = { rejected: true, failureCode: 'extension_payment_origin_required' };
  assert.deepEqual(await preparePayment(remote, input), refusal);
  assert.notEqual(await checkoutKey(remote, 'open-shared-order-001'), key);
  assert.deepEqual(await preparePayment(remote, input), refusal);
  assert.equal(await other.collection('extension_payments').countDocuments(), 0);
  assert.equal(await other.collection('extension_stock_commands').countDocuments(), 0);
  // A restored business backup may contain the payment but cannot move
  // the right to start a terminal session.
  const saved = await db.collection('extension_payments').findOne({ _id: pending.paymentId });
  await other.collection('extension_payments').insertOne(saved);
  await assert.rejects(processDojoPayment(remote, pending, options), { code: refusal.failureCode });
  assert.equal(await other.collection('dojo_payment_operations').countDocuments(), 0);
  assert.equal(await other.collection('sales').countDocuments(), 0);
  assert.equal(await f.stock(), 2);
  assert.equal(intents, 1);
});

test('checkout key retains one uncertain card payment across new requests without merging distinct sales', async () => {
  const f = await fixture();
  const order = { ...f.input, method: 'card', checkoutKey: await checkoutKey(f.context, 'order-101-payment-001') };
  const next = { ...f.context, operationId: 'new-prepare-operation-002', sequence: 3 };
  let charges = 0;
  const options = {
    configurationId: 'merchant-one', terminalId: 'tm_test',
    provider: { environment: 'sandbox', createIntent: async () => {
      charges++;
      throw Error('lost intent reply');
    } },
  };
  const prepared = await preparePayment(f.context, order);
  const pay = (ctx, payment) => processDojoPayment(ctx, { paymentId: payment.paymentId }, options);
  await assert.rejects(pay(f.context, prepared), /lost intent reply/);
  const retry = await preparePayment(next, order);
  assert.equal(retry.paymentId, prepared.paymentId);
  assert.equal(retry.saleId, prepared.saleId);
  await assert.rejects(pay(next, retry), /reconciliation_required/);
  assert.equal(charges, 1);
  assert.equal(await f.stock(), 2);
  for (const [ctx, changed] of [
    [next, { ...order, method: 'cash' }],
    [next, { ...order, customer: 'Another customer' }],
    [{ ...next, actorId: String(new ObjectId()) }, order],
  ]) await assert.rejects(preparePayment(ctx, changed), { code: 'extension_payment_conflict' });
  const second = await preparePayment({ ...next, operationId: 'other-prepare-operation-003', sequence: 4 },
    { ...order, checkoutKey: await checkoutKey(f.context, 'order-102-payment-001') });
  assert.notEqual(second.paymentId, prepared.paymentId);
  assert.notEqual(second.saleId, prepared.saleId);
  assert.equal(second.valueMinor, prepared.valueMinor);
  assert.equal(await f.stock(), 1);
  assert.equal(await db.collection('extension_payments').countDocuments({ license: f.context.scope.license }), 2);
  assert.equal(await db.collection('sales').countDocuments({ license: f.context.scope.license }), 0);
});

test('checkout key survives lost stock acknowledgement, cancellation and replay', async () => {
  const f = await fixture();
  const order = { ...f.input, checkoutKey: await checkoutKey(f.context, 'order-103-payment-001') };
  const interrupted = { collection(name, options) {
    const col = db.collection(name, options);
    if (name === 'extension_payments') {
      const update = col.updateOne.bind(col);
      col.updateOne = async (filter, change, ...rest) => {
        if (change.$set?.stockOperationId) throw Error('lost reservation reply');
        return update(filter, change, ...rest);
      };
    }
    return col;
  } };
  await assert.rejects(preparePayment({ ...f.context, db: interrupted }, order), /lost reservation reply/);
  assert.equal(await f.stock(), 2);
  const next = { ...f.context, operationId: 'new-prepare-operation-002', sequence: 3 };
  const recovered = await preparePayment(next, order);
  assert.equal(recovered.status, 'pending');
  assert.equal(await f.stock(), 2);
  await cancelPayment({ ...next, operationId: 'cancel-payment-operation-003', sequence: 4 },
    { paymentId: recovered.paymentId });
  assert.equal((await preparePayment(f.context, order)).status, 'cancelled');
  assert.equal(await f.stock(), 3);
});

for (const adjusted of [false, true]) {
  test('concurrent checkout key replays one cash sale with adjusted=' + adjusted, async () => {
    const f = await fixture(adjusted);
    const input = { ...f.input, checkoutKey: await checkoutKey(f.context, 'order-105-payment-001') };
    const contexts = Array.from({ length: 6 }, (_, index) => ({
      ...f.context, sequence: index + 2, operationId: 'concurrent-prepare-' + index,
    }));
    const results = await Promise.all(contexts.map(ctx => preparePayment(ctx, input)));
    const { paymentId, saleId } = results[0];
    for (const result of results) {
      assert.equal(result.status, 'pending');
      assert.equal(result.paymentId, paymentId);
      assert.equal(result.saleId, saleId);
    }
    const original = await confirmCash(f.context, { paymentId, tenderMinor: 100 });
    assert.equal(original.status, 'paid');
    const retry = await preparePayment({ ...f.context, sequence: 9, operationId: 'later-prepare-operation' }, input);
    assert.equal(retry.status, 'paid');
    assert.equal(retry.saleId, saleId);
    const filter = { license: f.context.scope.license };
    assert.equal(await db.collection('sales').countDocuments(filter), 1);
    assert.equal(await db.collection('extension_payments').countDocuments(filter), 1);
    assert.equal(await f.stock(), adjusted ? 0 : 2);
  });
}

for (const timing of ['before preparation', 'after reservation', 'before intent', 'after intent']) {
  test('another till receives a paid checkout ' + timing + ' without another terminal sale', async t => {
    const policy = require('../src/sync/collections.json');
    assert.equal(policy.synced.sales, 'branch');
    assert.ok(policy.local_only.extension_payments && policy.local_only.dojo_payment_operations);
    const f = await fixture();
    const input = { ...f.input, checkoutKey: await checkoutKey(f.context, 'offline-order-attempt-001'), method: 'card' };
    const other = client.db('second_till_' + String(f.context.scope.branchId));
    // Stress the sale check independently by simulating a raw disk clone.
    // Normal sync and business backups never copy the origin.
    const origins = 'extension_checkout_origins';
    await other.collection(origins).insertOne(await db.collection(origins).findOne({
      origin: input.checkoutKey.split(':')[0],
    }));
    for (const [name, _id] of [
      ['branches', f.context.scope.branchId], ['users', new ObjectId(f.context.actorId)], ['items', f.item._id],
    ]) await other.collection(name).insertOne(await db.collection(name).findOne({ _id }));
    const prepared = await preparePayment(f.context, input);
    const confirmed = { paymentId: prepared.paymentId, terminalConfirmed: true, reference: 'external-0001' };
    const paid = await confirmExternalCard(f.context, confirmed);
    assert.equal(paid.status, 'paid');
    const sale = await db.collection('sales').findOne({ _id: new ObjectId(paid.saleId) });
    assert.equal(sale.payment_status, 'Paid');
    assert.equal((await preparePayment(f.context, input)).status, 'paid');
    const ctx = { ...f.context, db: other, operationId: 'second-till-checkout-001' };
    const syncSale = () => other.collection('sales').insertOne(sale);
    const hold = { code: 'extension_payment_sale_unresolved' };
    let intents = 0, sessions = 0;
    const options = {
      configurationId: 'merchant-one', terminalId: 'tm_test',
      provider: {
        environment: 'sandbox',
        async createIntent(quote) {
          intents++;
          if (timing === 'after intent') await syncSale();
          return { id: 'pi_synced', reference: quote.reference, captureMode: 'Auto',
            amount: { value: quote.valueMinor, currencyCode: quote.currencyCode } };
        },
        async createSession() { sessions++; throw Error('unexpected terminal sale'); },
      },
    };
    const { runWithTenant, enableMultiTenant, isMultiTenant } = require('../src/db/tenant-context');
    const previousMode = isMultiTenant();
    t.after(() => enableMultiTenant(previousMode));
    enableMultiTenant(true);
    const connection = mongoose.connection.useDb(other.databaseName);
    await runWithTenant({ db: other, connection }, async () => {
      if (timing === 'before preparation') {
        await syncSale();
        await assert.rejects(preparePayment(ctx, input), hold);
        assert.equal(await other.collection('extension_payments').countDocuments(), 0);
      } else {
        const pending = await preparePayment(ctx, input);
        assert.equal(pending.paymentId, prepared.paymentId);
        if (timing === 'after reservation') await syncSale();
        if (timing === 'before intent') {
          ctx.db = { databaseName: other.databaseName, collection(name, options) {
            const col = other.collection(name, options);
            if (name === 'dojo_payment_operations') {
              const update = col.updateOne.bind(col);
              col.updateOne = async (filter, change, ...rest) => {
                const result = await update(filter, change, ...rest);
                if (change.$set?.status === 'creating-intent' && result.modifiedCount) await syncSale();
                return result;
              };
            }
            return col;
          } };
        }
        await assert.rejects(processDojoPayment(ctx, pending, options), hold);
        await assert.rejects(processDojoPayment(ctx, pending, options), hold);
        await assert.rejects(confirmExternalCard(ctx, confirmed), hold);
        await assert.rejects(preparePayment(ctx, input), hold);
        assert.equal((await other.collection('extension_payments').findOne({ _id: pending.paymentId })).status, 'pending');
      }
      assert.equal(intents, timing === 'after intent' ? 1 : 0);
      assert.equal(sessions, 0);
      assert.equal(await other.collection('sales').countDocuments(), 1);
      assert.deepEqual(await other.collection('sales').findOne({ _id: sale._id }), sale);
      const item = await other.collection('items').findOne({ _id: f.item._id });
      assert.equal(item.available_quantity, timing === 'before preparation' ? 3 : 2);
    });
  });
}

test('invalid checkout keys never fall back to independent requests', async () => {
  const f = await fixture();
  for (const checkoutKey of [null, '', ' ', 'a'.repeat(161), 1, ['order-104-payment-001']]) {
    await assert.rejects(preparePayment(f.context, { ...f.input, checkoutKey }),
      { code: 'extension_payment_invalid' });
  }
  assert.equal(await f.stock(), 3);
  assert.equal(await db.collection('extension_payments').countDocuments({ license: f.context.scope.license }), 0);
});

test('Dojo lost creation response retains payment and prevents manual cancellation or repeat charge', async () => {
  const f = await fixture();
  const prepared = await preparePayment(f.context, { ...f.input, method: 'card' });
  let creates = 0;
  const options = {
    configurationId: 'merchant-one',
    terminalId: 'tm_test',
    provider: {
      environment: 'sandbox',
      createIntent: async () => {
        creates++;
        throw Error('response lost');
      },
    },
  };
  const input = { paymentId: prepared.paymentId };
  const { readReceipt } = require('../src/services/extension-receipts');
  const { stockOperationId } = await db.collection('extension_payments').findOne({ _id: prepared.paymentId });
  const packageDigest = 'd'.repeat(64);
  await db.collection('extension_installations').insertOne({
    license: f.context.scope.license, branch_id: f.context.scope.branchId,
    extensionId: f.context.extensionId, packageDigest, enabled: true,
  });
  const slip = () => readReceipt({
    db, scope: f.context.scope, actor: { permissions: ['read'] }, request: {},
    descriptor: { id: f.context.extensionId, packageDigest, initialState: {}, readReceipt: async () => ({
      kind: 'pending', stockOperationId, customer: '', reference: 'test-sale',
      createdAt: '2026-10-01T10:15:00Z', valueMinor: 100,
      lines: [{ productId: String(f.item._id), description: 'Candle', quantityMilli: 1000, priceMinor: 100 }],
    }) },
  });
  assert.equal((await slip()).kind, 'pending');
  await assert.rejects(processDojoPayment(f.context, input, options), /response lost/);
  await assert.rejects(slip(), { code: 'extension_receipt_quantity_unavailable' });
  await assert.rejects(processDojoPayment(f.context, input, options), /reconciliation_required/);
  await assert.rejects(cancelPayment(f.context, input), /provider_payment_in_progress/);
  assert.equal(creates, 1);
  assert.equal(await f.stock(), 2);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    0
  );
});

test('cash preparation reserves stock, uses core quote and creates no sale before confirmation', async () => {
  const f = await fixture();
  const prepared = await preparePayment(f.context, f.input);
  assert.equal(prepared.status, 'pending');
  assert.equal(prepared.valueMinor, 100);
  assert.equal(await f.stock(), 2);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    0
  );
  const confirmed = await confirmCash(f.context, {
    paymentId: prepared.paymentId,
    tenderMinor: 200,
  });
  assert.equal(confirmed.status, 'paid');
  assert.equal(confirmed.changeMinor, 100);
  assert.equal(await f.stock(), 2);
  await confirmCash(f.context, { paymentId: prepared.paymentId, tenderMinor: 200 });
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    1
  );
});
test('competing adjusted requests settle one reservation and permanently reject the other', async () => {
  const f = await fixture(true);
  const input = { ...f.input, lines: [{ ...f.input.lines[0], quantityMilli: 3000 }] };
  const contexts = [f.context, { ...f.context, operationId: 'fresh-payment-attempt-002', sequence: 3 }];
  const results = await Promise.all(contexts.map(ctx => preparePayment(ctx, input)));
  const winner = results.findIndex(result => result.status === 'pending');
  assert.notEqual(winner, -1);
  assert.deepEqual(results[1 - winner], { rejected: true });
  const filter = { license: f.context.scope.license };
  const payments = db.collection('extension_payments');
  assert.equal(await payments.countDocuments({ ...filter, status: 'preparing' }), 0);
  assert.equal(await payments.countDocuments({ ...filter, status: 'pending' }), 1);
  await cancelPayment({ ...f.context, operationId: 'cancel-competing-attempt', sequence: 4 },
    { paymentId: results[winner].paymentId });
  assert.deepEqual(await preparePayment(contexts[1 - winner], input), { rejected: true });
  const fresh = await preparePayment({ ...f.context, operationId: 'fresh-after-cancellation', sequence: 5 }, input);
  assert.equal(fresh.status, 'pending');
  assert.equal(await f.stock(), 0);
  assert.equal(await db.collection('sales').countDocuments(filter), 0);
});

for (const clear of [false, true]) {
  test('interrupted allocation refusal survives database restart, cleared=' + clear, async () => {
    const f = await fixture(true);
    const first = await preparePayment(f.context, f.input);
    const competing = { ...f.context, operationId: 'oversubscribed-payment-002', sequence: 3 };
    const input = { ...f.input, lines: [{ ...f.input.lines[0], quantityMilli: 3000 }] };
    const interrupted = {
      collection(name, options) {
        const collection = db.collection(name, options);
        if (name === 'extension_payments') {
          const replace = collection.replaceOne.bind(collection);
          collection.replaceOne = (filter, document) => {
            if (document.status === 'rejected') throw new Error('interrupted before payment refusal');
            return replace(filter, document);
          };
        }
        return collection;
      },
    };
    await assert.rejects(preparePayment({ ...competing, db: interrupted }, input), /interrupted before payment refusal/);
    const filter = { license: f.context.scope.license };
    assert.equal(await db.collection('extension_payments').countDocuments({ ...filter, status: 'preparing' }), 1);
    await restartTill();
    f.context.db = competing.db = db;
    await cancelPayment({ ...f.context, operationId: 'cancel-first-payment-003', sequence: 4 },
      { paymentId: first.paymentId });
    if (clear) {
      const { returnStock, clearStockBasket } = require('../src/services/extension-stock-lifecycle');
      const scope = { ...f.context.scope, actorId: f.context.actorId };
      const action = { ...input, extensionId: f.context.extensionId, operationId: 'return-stock-after-cancel' };
      await returnStock(db, scope, action);
      await clearStockBasket(db, scope, action);
    }
    assert.deepEqual(await preparePayment(competing, input), { rejected: true });
    assert.deepEqual(await preparePayment(competing, input), { rejected: true });
    assert.equal(await db.collection('extension_payments').countDocuments({
      ...filter, status: { $nin: ['rejected', 'cancelled'] },
    }), 0);
    assert.equal(await db.collection('sales').countDocuments(filter), 0);
    assert.equal(await f.stock(), clear ? 3 : 0);
    if (!clear) {
      const movement = await db.collection('extension_stock_commands').findOne({ _id: input.stockOperationId });
      assert.equal(movement.remaining[String(f.item._id)], 3000);
    }
  });
}

test('adjusted quantity sells without another deduction and recovers lost acknowledgement after sale insert', async () => {
  const f = await fixture(true);
  const prepared = await preparePayment(f.context, f.input);
  assert.equal(await f.stock(), 0);
  await assert.rejects(
    confirmCash(
      f.context,
      { paymentId: prepared.paymentId, tenderMinor: 100 },
      {
        saveSale: async (...args) => {
          const saved = await require('../src/services/sale.service').processSale(...args);
          assert.equal(saved.status, true, JSON.stringify(saved));
          throw new Error('lost sale acknowledgement');
        },
      }
    ),
    /lost sale acknowledgement/
  );
  assert.equal(
    (await confirmCash(f.context, { paymentId: prepared.paymentId, tenderMinor: 100 })).status,
    'paid'
  );
  assert.equal(await f.stock(), 0);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    1
  );
});
test('changed catalogue amount cannot silently change the confirmed payment', async () => {
  const f = await fixture();
  const prepared = await preparePayment(f.context, f.input);
  await db.collection('items').updateOne({ _id: f.item._id }, { $set: { selling_price: 2 } });
  assert.deepEqual(
    await confirmCash(f.context, { paymentId: prepared.paymentId, tenderMinor: 100 }),
    { rejected: true, failureCode: 'extension_payment_review_required' }
  );
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    0
  );
  assert.equal(await f.stock(), 2);
  assert.equal(
    (await db.collection('extension_payments').findOne({ _id: prepared.paymentId })).status,
    'pending'
  );
  // The failed operation cannot be revived by a late retry. The operator can
  // cancel preparation, review the new quote and start a fresh payment.
  assert.equal(
    (await confirmCash(f.context, { paymentId: prepared.paymentId, tenderMinor: 100 })).rejected,
    true
  );
  await cancelPayment(
    { ...f.context, sequence: 3, operationId: 'cancel-repriced-payment' },
    { paymentId: prepared.paymentId }
  );
  assert.equal(await f.stock(), 3);
  const nextContext = { ...f.context, sequence: 4, operationId: 'prepare-repriced-payment' };
  const reviewed = await preparePayment(nextContext, f.input);
  assert.equal(reviewed.valueMinor, 200);
  assert.equal(
    (await confirmCash(nextContext, { paymentId: reviewed.paymentId, tenderMinor: 200 })).status,
    'paid'
  );
  assert.equal(await f.stock(), 2);
});

test('invalid quote refuses without reserving stock and remains closed on retry', async () => {
  const f = await fixture();
  await db.collection('items').updateOne({ _id: f.item._id }, { $set: { selling_price: 0 } });
  assert.equal((await preparePayment(f.context, f.input)).rejected, true);
  assert.equal(await f.stock(), 3);
  await db.collection('items').updateOne({ _id: f.item._id }, { $set: { selling_price: 1 } });
  assert.equal((await preparePayment(f.context, f.input)).rejected, true);
  assert.equal(await f.stock(), 3);
});

test('same payable with a changed tax breakdown requires review before saving', async () => {
  const f = await fixture();
  const prepared = await preparePayment(f.context, f.input);
  await db
    .collection('items')
    .updateOne({ _id: f.item._id }, { $set: { tax: 20, tax_type: 'inclusive' } });
  const result = await confirmCash(f.context, { paymentId: prepared.paymentId, tenderMinor: 100 });
  assert.equal(result.rejected, true);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    0
  );
  await cancelPayment(
    { ...f.context, sequence: 3, operationId: 'cancel-tax-change' },
    { paymentId: prepared.paymentId }
  );
  assert.equal(await f.stock(), 3);
});

test('a stale writer cannot insert after a rejected submission has been cancelled', async () => {
  const f = await fixture(),
    prepared = await preparePayment(f.context, f.input);
  let entered, proceed;
  const atSave = new Promise((resolve) => {
    entered = resolve;
  });
  const resume = new Promise((resolve) => {
    proceed = resolve;
  });
  const late = confirmCash(
    f.context,
    { paymentId: prepared.paymentId, tenderMinor: 100 },
    {
      saveSale: async (...args) => {
        entered();
        await resume;
        return require('../src/services/sale.service').processSale(...args);
      },
    }
  ).catch((error) => error);
  await atSave;
  const rejected = await confirmCash(
    f.context,
    { paymentId: prepared.paymentId, tenderMinor: 100 },
    {
      saveSale: async () => ({ status: false }),
    }
  );
  assert.equal(rejected.rejected, true);
  await cancelPayment(
    { ...f.context, sequence: 3, operationId: 'cancel-after-refusal' },
    { paymentId: prepared.paymentId }
  );
  proceed();
  await late;
  assert.equal(await f.stock(), 3);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    0
  );
});

test('an authorized interrupted write remains locked until safe replay confirms the sale', async () => {
  const f = await fixture(),
    prepared = await preparePayment(f.context, f.input);
  await assert.rejects(
    confirmCash(
      f.context,
      { paymentId: prepared.paymentId, tenderMinor: 100 },
      {
        saveSale: async (payload, id, mode, ctx, options) => {
          return require('../src/services/sale.service').processSale(payload, id, mode, ctx, {
            ...options,
            beforeStockCommit: async (...args) => {
              await options.beforeStockCommit(...args);
              throw new Error('interrupted after commit gate');
            },
          });
        },
      }
    ),
    { code: 'extension_payment_sale_unresolved' }
  );
  await assert.rejects(
    cancelPayment(
      { ...f.context, sequence: 3, operationId: 'cancel-uncertain-write' },
      { paymentId: prepared.paymentId }
    ),
    { code: 'extension_payment_cannot_cancel' }
  );
  // Authorization saved the normal core document. Catalogue removal and a
  // currency setting change must not invalidate the money already recorded.
  await db.collection('items').deleteOne({ _id: f.item._id });
  await db
    .collection('branches')
    .updateOne({ _id: f.context.scope.branchId }, { $set: { currency: 'EUR' } });
  assert.equal(
    (await confirmCash(f.context, { paymentId: prepared.paymentId, tenderMinor: 100 })).status,
    'paid'
  );
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    1
  );
  const sale = await db.collection('sales').findOne({ license: f.context.scope.license });
  assert.equal(Number(sale.sales_total), 1);
  assert.equal(sale.items[0].item_name, 'Candle');
});

test('Card requires explicit terminal confirmation and records a normal Card sale once', async () => {
  const f = await fixture(true);
  f.input.method = 'card';
  const prepared = await preparePayment(f.context, f.input);
  await assert.rejects(confirmExternalCard(f.context, { paymentId: prepared.paymentId }), {
    code: 'extension_card_confirmation_required',
  });
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    0
  );
  const input = {
    paymentId: prepared.paymentId,
    terminalConfirmed: true,
    reference: 'TEST-TERMINAL-001',
  };
  const paid = await confirmExternalCard(f.context, input);
  assert.equal(paid.status, 'paid');
  assert.equal(paid.recording, 'external-terminal');
  assert.equal(paid.reference, 'TEST-TERMINAL-001');
  assert.equal(paid.changeMinor, undefined);
  const sale = await db.collection('sales').findOne({ _id: new ObjectId(paid.saleId) });
  assert.equal(sale.payment_mode, 'Card');
  assert.deepEqual(sale.multi_payment, { Card: 1 });
  assert.equal(await f.stock(), 0);
  assert.equal((await confirmExternalCard(f.context, input)).saleId, paid.saleId);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    1
  );
  await assert.rejects(confirmExternalCard(f.context, { ...input, reference: 'OTHER' }), {
    code: 'extension_payment_confirmation_conflict',
  });
});

test('a delayed authorized writer and recovery share one immutable sale document', async () => {
  const f = await fixture(),
    prepared = await preparePayment(f.context, f.input);
  let authorized, proceed;
  const atGate = new Promise((resolve) => {
    authorized = resolve;
  });
  const resume = new Promise((resolve) => {
    proceed = resolve;
  });
  const input = { paymentId: prepared.paymentId, tenderMinor: 100 };
  const first = confirmCash(f.context, input, {
    saveSale: async (payload, id, mode, ctx, options) =>
      require('../src/services/sale.service').processSale(payload, id, mode, ctx, {
        ...options,
        beforeStockCommit: async (...args) => {
          const document = await options.beforeStockCommit(...args);
          authorized();
          await resume;
          return document;
        },
      }),
  });
  await atGate;
  const recorded = await db.collection('extension_payments').findOne({ _id: prepared.paymentId });
  assert.ok(recorded.commitDocument.license instanceof ObjectId);
  assert.ok(recorded.commitDocument.date instanceof Date);
  await db.collection('items').updateOne({ _id: f.item._id }, { $set: { selling_price: 9 } });
  const recovered = await confirmCash(f.context, input);
  proceed();
  const original = await first;
  assert.equal(original.saleId, recovered.saleId);
  assert.equal(await f.stock(), 2);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    1
  );
  const sale = await db.collection('sales').findOne({ _id: new ObjectId(recovered.saleId) });
  assert.equal(Number(sale.sales_total), 1);
  assert.equal(sale.date.toISOString(), recorded.commitDocument.date.toISOString());
});
test('cancelling unpaid normal payment restores stock once; adjusted cancellation leaves stock reduced', async () => {
  for (const adjusted of [false, true]) {
    const f = await fixture(adjusted),
      prepared = await preparePayment(f.context, f.input);
    const cancelContext = {
      ...f.context,
      sequence: 3,
      operationId: 'payment-cancel-operation-001',
    };
    await cancelPayment(cancelContext, { paymentId: prepared.paymentId });
    await cancelPayment(cancelContext, { paymentId: prepared.paymentId });
    assert.equal(await f.stock(), adjusted ? 0 : 3);
    const closed = await db.collection('extension_payments').findOne({ _id: prepared.paymentId });
    for (const field of ['lines', 'payload', 'quote', 'valueMinor', 'saleId', 'stockOperationId'])
      assert.equal(closed[field], undefined);
    await assert.rejects(
      confirmCash(f.context, { paymentId: prepared.paymentId, tenderMinor: 100 }),
      { code: 'extension_cash_payment_unavailable' }
    );
    assert.equal(
      await db.collection('sales').countDocuments({ license: f.context.scope.license }),
      0
    );
  }
});
test('cash confirmation and cancellation racing cannot both succeed', async () => {
  const f = await fixture(),
    prepared = await preparePayment(f.context, f.input);
  const results = await Promise.allSettled([
    confirmCash(f.context, { paymentId: prepared.paymentId, tenderMinor: 100 }),
    cancelPayment(
      { ...f.context, sequence: 3, operationId: 'payment-cancel-operation-001' },
      { paymentId: prepared.paymentId }
    ),
  ]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const count = await db.collection('sales').countDocuments({ license: f.context.scope.license });
  assert.equal(await f.stock(), count ? 2 : 3);
});

test('only the owner or an authenticated manager can cancel another staff payment', async () => {
  for (const adjusted of [false, true]) {
    const f = await fixture(adjusted),
      prepared = await preparePayment(f.context, f.input);
    const other = {
      ...f.context,
      actorId: String(new ObjectId()),
      permissions: ['write'],
      sequence: 3,
      operationId: 'manager-cancel-preparation',
    };
    await assert.rejects(
      cancelPayment(other, { paymentId: prepared.paymentId, permissions: ['manage'] }),
      { code: 'extension_payment_owner_required' }
    );
    await assert.rejects(
      confirmCash(
        { ...other, permissions: ['manage'] },
        { paymentId: prepared.paymentId, tenderMinor: 100 }
      ),
      { code: 'extension_cash_payment_unavailable' }
    );
    await cancelPayment(
      { ...other, permissions: ['write', 'manage'] },
      { paymentId: prepared.paymentId }
    );
    assert.equal(await f.stock(), adjusted ? 0 : 3);
    const closed = await db.collection('extension_payments').findOne({ _id: prepared.paymentId });
    assert.equal(closed.actorId, f.context.actorId);
    assert.equal(closed.status, 'cancelled');
    assert.equal(closed.cancelOperation, undefined);
    await cancelPayment(f.context, { paymentId: prepared.paymentId });
    assert.equal(await f.stock(), adjusted ? 0 : 3);
  }
});
test('fractional quantity and exclusive tax use the same core payable for quote and saved sale', async () => {
  const f = await fixture();
  await db
    .collection('items')
    .updateOne({ _id: f.item._id }, { $set: { tax: 20, tax_type: 'exclusive' } });
  f.input.lines[0].quantityMilli = 1001;
  const prepared = await preparePayment(f.context, f.input);
  assert.equal(prepared.valueMinor, 120);
  const paid = await confirmCash(f.context, { paymentId: prepared.paymentId, tenderMinor: 120 });
  assert.equal(paid.valueMinor, 120);
  assert.equal(await f.stock(), 1.999);
  assert.equal(
    Number((await db.collection('sales').findOne({ _id: new ObjectId(paid.saleId) })).sales_total),
    1.2
  );
});

test('extension catalogue preserves exclusive VAT precision for held quantities', async () => {
  const f = await fixture();
  await db
    .collection('items')
    .updateOne(
      { _id: f.item._id },
      { $set: { selling_price: 1.08, tax: 20, tax_type: 'exclusive' } }
    );
  const { prepareContext } = require('../src/services/extension-catalog');
  const context = await prepareContext({
    db,
    scope: f.context.scope,
    state: { products: [] },
    command: {
      type: 'basket.create',
      lines: [{ productId: String(f.item._id), quantityMilli: 2000, sellingPrice: 1.08 }],
    },
    resources: ['catalog.products'],
  });
  assert.equal(context.products[0].priceMinor, 130);
  assert.equal(context.products[0].priceSubminor, 129600000);
});

for (const adjusted of [false, true])
  test(`split cash/card records one sale with one stock deduction (adjusted=${adjusted})`, async () => {
    const f = await fixture(adjusted);
    const p = await preparePayment(f.context, { ...f.input, method: 'split' });
    const stock = await f.stock();
    const input = {
      paymentId: p.paymentId,
      cashMinor: 40,
      cardMinor: 60,
      tenderMinor: 100,
      terminalConfirmed: true,
      reference: 'SPLIT-TEST',
    };
    await assert.rejects(confirmSplit(f.context, { ...input, terminalConfirmed: false }), {
      code: 'extension_split_confirmation_invalid',
    });
    await assert.rejects(confirmSplit(f.context, { ...input, cardMinor: 50 }), {
      code: 'extension_split_total_invalid',
    });
    await assert.rejects(confirmSplit(f.context, { ...input, tenderMinor: 20 }), {
      code: 'extension_split_confirmation_invalid',
    });
    const paid = await confirmSplit(f.context, input);
    assert.equal(paid.status, 'paid');
    assert.equal(paid.changeMinor, 60);
    await confirmSplit(f.context, input);
    assert.equal(await f.stock(), stock);
    const sales = await db.collection('sales').find({ license: f.context.scope.license }).toArray();
    assert.equal(sales.length, 1);
    assert.deepEqual(sales[0].multi_payment, { Cash: 0.4, Card: 0.6 });
    const { dailySales } = require('../src/services/extension-sales-history');
    const report = await dailySales({
      db,
      scope: f.context.scope,
      descriptor: { id: f.context.extensionId },
      day: new Date(paid.paidAt).toISOString().slice(0, 10),
    });
    assert.equal(report.totals[0].cashMinor, 40);
    assert.equal(report.totals[0].cardMinor, 60);
  });
test('cancelling an unpaid split preparation returns reserved stock', async () => {
  const f = await fixture();
  const p = await preparePayment(f.context, { ...f.input, method: 'split' });
  await cancelPayment(
    { ...f.context, operationId: 'split-cancel-001', sequence: 3 },
    { paymentId: p.paymentId }
  );
  assert.equal(await f.stock(), 3);
  assert.equal(
    await db.collection('sales').countDocuments({ license: f.context.scope.license }),
    0
  );
});

async function interruptedTerminal(afterInsert, method = 'split') {
  const f = await fixture(false, 'example.' + method);
  const { paymentId } = await preparePayment(f.context, { ...f.input, method });
  const input = { paymentId, cashMinor: 30, cardMinor: 70, tenderMinor: 50,
    terminalConfirmed: true, reference: 'synthetic-terminal' };
  const submit = method === 'split' ? confirmSplit : confirmExternalCard;
  await assert.rejects(submit(f.context, input, {
    saveSale: async (payload, id, mode, ctx, options) => {
      const result = await require('../src/services/sale.service').processSale(payload, id, mode, ctx, {
        ...options,
        beforeStockCommit: async (...args) => {
          const frozen = await options.beforeStockCommit(...args);
          if (!afterInsert) throw Error('Synthetic failure before sale insert');
          return frozen;
        },
      });
      if (afterInsert && result.status) throw Error('Synthetic lost acknowledgement');
      return result;
    },
  }), afterInsert ? /Synthetic lost acknowledgement/ : { code: 'extension_payment_sale_unresolved' });
  const payments = db.collection('extension_payments');
  const row = await payments.findOne({ _id: paymentId });
  assert.equal(row.attempt.authorized, true);
  const sale = { _id: row.saleId };
  return { f, input, row, payments, sale, sales: db.collection('sales') };
}

for (const method of ['card', 'split']) {
  test('disabled worker terminal recovery only replays an authorized ' + method + ' sale', async t => {
    const { f, input, row, payments, sales, sale } = await interruptedTerminal(false, method);
    const { scope, extensionId: id } = f.context;
    const filter = { license: scope.license, branch_id: scope.branchId, extensionId: id };
    await db.collection('extension_installations').insertOne({
      ...filter, enabled: true, version: '1.1.0', packageDigest: 'd'.repeat(64),
    });
    await db.collection('extension_namespaces').insertOne({
      ...filter, lifecycle: { enabled: false, generation: 3 },
    });
    const { request, manager } = await paymentRecoveryClient(t, scope, 'terminal-recovery');
    for (const role of ['key', 'staff', 'no-sales']) await request(id, role, 403);
    for (const [i, patch] of [
      { license: new ObjectId() }, { branch_id: new ObjectId() }, { status: 'pending' },
      { provider: { name: 'dojo' } }, { providerCommitDocument: {} },
      { attempt: { ...row.attempt, authorized: false } },
    ].entries()) await payments.insertOne({ ...row, ...patch, _id: new ObjectId().toHexString() + String(i).repeat(40) });
    const listing = await request(id);
    assert.deepEqual(listing.items.map(item => item.paymentId), [input.paymentId]);
    assert.ok(!JSON.stringify(listing).includes('synthetic-terminal'));
    const [item] = listing.items;
    assert.equal(item.cardMinor, method === 'split' ? 70 : 100);
    assert.equal(item.cashMinor, method === 'split' ? 30 : undefined);
    const recover = { id, paymentId: item.paymentId, confirmation: item.confirmation, receiptVerified: true };
    for (const patch of [{ receiptVerified: false }, { cashMinor: 50 }, { reference: 'new' },
      { operationId: 'another' }, { confirmation: 'stale' }])
      await request({ ...recover, ...patch }, 'manager', 409);
    await request(recover, 'other', 409);
    await request(recover, 'revoked', 403);
    await payments.updateOne({ _id: row._id }, { $set: { 'confirmation.reference': 'changed' } });
    assert.equal((await request(id)).needsReview, true);
    await request(recover, 'manager', 409);
    await payments.updateOne({ _id: row._id }, { $set: { confirmation: row.confirmation } });
    assert.equal(await sales.countDocuments(sale), 0);
    assert.deepEqual(await request(recover), { status: 'paid', saleId: item.saleId });
    await request(recover, 'manager', 409);
    const saved = await payments.findOne({ _id: row._id });
    assert.equal(saved.terminalRecoveryResumes[0].manager, String(manager));
    assert.equal(saved.attempt.id, row.attempt.id);
    assert.equal(saved.status, 'paid');
    assert.equal(await sales.countDocuments(sale), 1);
    assert.deepEqual((await sales.findOne(sale)).multi_payment,
      method === 'split' ? { Cash: 0.3, Card: 0.7 } : { Card: 1 });
    assert.equal(await f.stock(), 2);
  });
}

for (const afterInsert of [false, true]) {
  test('same total with a different split stays unresolved ' + (afterInsert ? 'after' : 'before') + ' insert', async () => {
    const { f, input, row, payments, sales, sale } = await interruptedTerminal(afterInsert);
    const target = afterInsert ? sales : payments;
    const key = afterInsert ? sale : { _id: row._id };
    const path = afterInsert ? 'multi_payment' : 'commitDocument.multi_payment';
    for (const wrong of [{ Cash: 0.4, Card: 0.6 }, { Cash: 0.3, Card: 0.7, Credit: 1 }]) {
      await target.updateOne(key, { $set: { [path]: wrong } });
      await assert.rejects(confirmSplit(f.context, input), { code: 'extension_payment_sale_mismatch' });
      assert.equal((await payments.findOne({ _id: row._id })).status, 'submitting');
      assert.equal(await sales.countDocuments(sale), Number(afterInsert));
      assert.equal(await f.stock(), 2);
    }
    await target.updateOne(key, { $set: { [path]: { Cash: 0.3, Card: 0.7 } } });
    assert.equal((await confirmSplit(f.context, input)).status, 'paid');
    assert.equal(await sales.countDocuments(sale), 1);
    assert.equal(await f.stock(), 2);
  });
}

test('an interrupted split commit replays the same cash/card ledger exactly once', async () => {
  const f = await fixture();
  const p = await preparePayment(f.context, { ...f.input, method: 'split' });
  const input = {
    paymentId: p.paymentId,
    cashMinor: 30,
    cardMinor: 70,
    tenderMinor: 50,
    terminalConfirmed: true,
  };
  await assert.rejects(
    confirmSplit(f.context, input, {
      saveSale: async (payload, id, mode, ctx, options) =>
        require('../src/services/sale.service').processSale(payload, id, mode, ctx, {
          ...options,
          beforeStockCommit: async (...args) => {
            await options.beforeStockCommit(...args);
            throw Error('interrupted');
          },
        }),
    }),
    { code: 'extension_payment_sale_unresolved' }
  );
  await assert.rejects(confirmSplit(f.context, { ...input, cashMinor: 40, cardMinor: 60 }), {
    code: 'extension_payment_confirmation_conflict',
  });
  await assert.rejects(
    cancelPayment(
      { ...f.context, operationId: 'cancel-split-uncertain', sequence: 3 },
      { paymentId: p.paymentId }
    ),
    { code: 'extension_payment_cannot_cancel' }
  );
  assert.equal((await confirmSplit(f.context, input)).status, 'paid');
  const sales = await db.collection('sales').find({ license: f.context.scope.license }).toArray();
  assert.equal(sales.length, 1);
  assert.deepEqual(sales[0].multi_payment, { Cash: 0.3, Card: 0.7 });
  assert.equal(await f.stock(), 2);
});
test('explicit host price-entry policy preserves a one-pound VAT-inclusive override through split payment', async () => {
  const f = await fixture();
  await db
    .collection('items')
    .updateOne(
      { _id: f.item._id },
      { $set: { selling_price: 1.3, tax: 20, tax_type: 'inclusive' } }
    );
  const command = {
    type: 'basket.create',
    lines: [{ productId: String(f.item._id), sellingPrice: 1 }],
  };
  const catalogue = require('../src/services/extension-catalog');
  const args = {
    db,
    scope: f.context.scope,
    state: { products: [] },
    command,
    resources: ['catalog.products'],
  };
  await assert.rejects(catalogue.prepareContext(args), { code: 'item_price_mismatch' });
  const context = await catalogue.prepareContext({ ...args, allowCounterPriceOverride: true });
  assert.equal(context.products[0].priceMinor, 100);
  const input = {
    ...f.input,
    method: 'split',
    lines: [{ itemId: String(f.item._id), quantityMilli: 1000, sellingPrice: 1 }],
  };
  const rejected = await preparePayment(f.context, input);
  assert.equal(rejected.rejected, true);
  assert.equal(await f.stock(), 3);
  const allowed = {
    ...f.context,
    allowCounterPriceOverride: true,
    operationId: 'override-allowed-001',
  };
  const p = await preparePayment(allowed, input);
  assert.equal(p.valueMinor, 100);
  const paid = await confirmSplit(allowed, {
    paymentId: p.paymentId,
    cashMinor: 40,
    cardMinor: 60,
    tenderMinor: 40,
    terminalConfirmed: true,
  });
  assert.equal(paid.status, 'paid');
  const sale = await db.collection('sales').findOne({ _id: new ObjectId(paid.saleId) });
  assert.equal(sale.sales_total, 1);
  assert.equal(Math.round(sale.tax * 100), 17);
  assert.equal(sale.items[0].pricing.source, 'counter_override');
  assert.equal(await f.stock(), 2);
});

test('gross-unit pricing keeps two one-pound exclusive items at two pounds through split settlement', async () => {
  const f = await fixture();
  await db
    .collection('items')
    .updateOne(
      { _id: f.item._id },
      { $set: { selling_price: 0.83, tax: 20, tax_type: 'exclusive' } }
    );
  const context = { ...f.context, roundGrossUnit: true, allowCounterPriceOverride: true };
  const catalogue = await require('../src/services/extension-catalog').prepareContext({
    db,
    scope: context.scope,
    state: { products: [] },
    command: {
      type: 'basket.create',
      lines: [{ productId: String(f.item._id), sellingPrice: 0.83 }],
    },
    resources: ['catalog.products'],
    roundGrossUnit: true,
    allowCounterPriceOverride: true,
  });
  assert.equal(catalogue.products[0].priceMinor, 100);
  assert.equal(catalogue.products[0].priceSubminor, 100000000);
  const p = await preparePayment(context, {
    ...f.input,
    method: 'split',
    lines: [{ itemId: String(f.item._id), quantityMilli: 2000, sellingPrice: 0.83 }],
  });
  assert.equal(p.valueMinor, 200);
  const paid = await confirmSplit(context, {
    paymentId: p.paymentId,
    cashMinor: 100,
    cardMinor: 100,
    tenderMinor: 100,
    terminalConfirmed: true,
  });
  assert.equal(paid.status, 'paid');
  const sale = await db.collection('sales').findOne({ _id: new ObjectId(paid.saleId) });
  assert.equal(sale.sales_total, 2);
  assert.deepEqual(sale.multi_payment, { Cash: 1, Card: 1 });
  assert.equal(sale.items[0].pricing.roundGrossUnit, true);
  assert.equal(await f.stock(), 1);
});

// Only the isolated mongod is restarted. The synthetic terminal retains its
// own counters, as a real provider would after losing the till connection.
async function restartTill(observe) {
  await mongoose.disconnect();
  await client.close();
  await mongo.stop({ doCleanup: false });
  await mongo.start();
  await connectTill(observe);
}

for (const lost of ['intent', 'session']) {
  test('database restart after lost terminal ' + lost + ' reply requires reconciliation', async () => {
    const f = await fixture();
    const { paymentId } = await preparePayment(f.context, { ...f.input, method: 'card' });
    const calls = { intents: 0, sessions: 0 };
    const provider = {
      environment: 'sandbox',
      async createIntent(row) {
        calls.intents++;
        if (lost === 'intent') throw Error('synthetic lost reply');
        return { id: 'pi_restart', reference: row.reference, captureMode: 'Auto',
          amount: { value: row.valueMinor, currencyCode: 'GBP' } };
      },
      async createSession() {
        calls.sessions++;
        throw Error('synthetic lost reply');
      },
    };
    const options = { provider, configurationId: 'restart-test', terminalId: 'tm_restart' };
    const retry = () => processDojoPayment({ ...f.context, db }, { paymentId }, options);
    await assert.rejects(retry(), /synthetic lost reply/);
    await restartTill();
    await assert.rejects(retry(), /dojo_reconciliation_required/);
    assert.deepEqual(calls, { intents: 1, sessions: Number(lost === 'session') });
    await assert.rejects(cancelPayment({ ...f.context, db }, { paymentId }), /provider_payment_in_progress/);
    const { license } = f.context.scope;
    assert.equal((await db.collection('dojo_payment_operations').findOne({ license })).status,
      lost === 'intent' ? 'creating-intent' : 'creating-session');
    assert.equal(await db.collection('sales').countDocuments({ license }), 0);
    assert.equal(await f.stock(), 2);
  });
}

test('database restart preserves verified capture, paid sale and stock across replay', async () => {
  const { f, input, calls, options } = await interruptedCapture();
  const { license } = f.context.scope;
  const retry = () => processDojoPayment({ ...f.context, db }, input, options);
  await restartTill();
  const operation = await db.collection('dojo_payment_operations').findOne({ license });
  assert.equal(operation?.status, 'captured');
  assert.match(operation.captureDigest, /^[a-f0-9]{64}$/);
  assert.equal(await db.collection('sales').countDocuments({ license }), 0);
  const paid = await retry();
  assert.equal(paid.status, 'paid');
  await restartTill();
  const saved = await db.collection('extension_payments').findOne({ _id: input.paymentId });
  assert.equal(saved.status, 'paid');
  assert.equal(String(saved.saleId), paid.saleId);
  assert.equal(await db.collection('sales').countDocuments({ license, payment_status: 'Paid' }), 1);
  assert.deepEqual(await retry(), paid);
  assert.deepEqual(calls, { intents: 1, sessions: 1, reads: 4 });
  assert.equal(await db.collection('sales').countDocuments({ license }), 1);
  assert.equal(await f.stock(), 2);
});

test('database restart between split sale insertion and payment acknowledgement preserves both tenders', async () => {
  const { f, input, row, sale } = await interruptedTerminal(true);
  await restartTill();
  const retained = await db.collection('sales').findOne(sale);
  assert.deepEqual(retained?.multi_payment, { Cash: 0.3, Card: 0.7 });
  const pending = await db.collection('extension_payments').findOne({ _id: input.paymentId });
  assert.equal(pending.status, 'submitting');
  assert.deepEqual(pending.commitDocument, row.commitDocument);
  const context = { ...f.context, db };
  await assert.rejects(confirmSplit(context, { ...input, cashMinor: 40, cardMinor: 60 }),
    /extension_payment_confirmation_conflict/);
  const results = await Promise.all(Array.from({ length: 4 }, () => confirmSplit(context, input)));
  assert.ok(results.every(result => result.status === 'paid' && result.saleId === String(row.saleId)));
  assert.equal(await db.collection('sales').countDocuments({ license: f.context.scope.license }), 1);
  assert.deepEqual(await db.collection('sales').findOne(sale), retained);
  assert.equal(await f.stock(), 2);
});

test('database restart protection requests journal acknowledgement on actual payment writes', async () => {
  // An unjournaled write can survive by chance. Inspect only collection names
  // and write concern flags, never the contents of a payment.
  const writes = [];
  await restartTill(({ commandName, command }) => {
    if (!['insert', 'update', 'findAndModify'].includes(commandName)) return;
    const name = command[commandName];
    if (['extension_payments', 'dojo_payment_operations', 'sales'].includes(name))
      writes.push({ name, journal: command.writeConcern?.j });
  });
  const { f, input, options } = await interruptedCapture();
  assert.equal((await processDojoPayment(f.context, input, options)).status, 'paid');
  for (const name of ['extension_payments', 'dojo_payment_operations', 'sales']) {
    const observed = writes.filter(row => row.name === name);
    assert.ok(observed.length > 0, name);
    assert.ok(observed.every(row => row.journal === true), name + ' requires journal acknowledgement');
  }
});
