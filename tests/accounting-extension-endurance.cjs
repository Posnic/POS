'use strict';
// Separate from the fast regression suite. Uses an isolated database, loopback
// cash checkout route and the signed local accounting simulator, never a provider.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { AssetUpdater } = require('../src/asset-updater');
const { stageExtensionArchive } = require('../api/src/services/extension-installation');
const { initializeInstalledExtensions } = require('../api/src/services/extension-package-loader');
const registry = require('../api/src/services/extension-runtime');
const review = require('../api/src/services/extension-release-review');

const full = process.env.POSNIC_SOAK_MODE === 'eight-hours';
const cycles = full ? 480 : 6;
const minute = 60000;
const limits = {
  maxGapMs: 2 * minute, p95Ms: 2000, maxMs: 10000, allowedOverheadMs: 500,
  rssGrowth: 192 * 1024 ** 2, heapGrowth: 96 * 1024 ** 2, maxHandlesGrowth: 32,
  diskReserve: 8 * 1024 ** 3, maxDbStorage: 512 * 1024 ** 2, maxAverageCores: 0.5,
};
function storageCheck() {
  const disk = fs.statfsSync(os.tmpdir());
  assert.ok(disk.bavail * disk.bsize > limits.diskReserve, 'low test volume space');
}
async function fixture(root, t) {
  const folder = path.join(__dirname, '../examples/extensions/accounting-fixture');
  const { id, version } = require(path.join(folder, 'extension.json'));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const manifest = { kind: 'extension:' + id, version, files: [] };
  const zip = require('archiver')('zip');
  const chunks = [];
  zip.on('data', chunk => chunks.push(chunk));
  const done = once(zip, 'end');
  for (const name of ['extension.json','state.json','worker.cjs','index.html','review.js','review.css']) {
    const bytes = fs.readFileSync(path.join(folder, name));
    manifest.files.push({ path: name, sha256: AssetUpdater.hash(bytes) });
    zip.append(bytes, { name });
  }
  manifest.signature = crypto.sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), privateKey)
    .toString('base64');
  zip.append(JSON.stringify(manifest), { name: 'manifest.json' });
  await zip.finalize();
  await done;
  const bytes = Buffer.concat(chunks);
  const sha256 = AssetUpdater.hash(bytes);
  const signed = await require('../scripts/sign-extension-reviews.cjs').signReviews({
    document: {
      kind: 'posnic-extension-reviews-v2', expiresAt: new Date(Date.now() + 9 * 3600000).toISOString(),
      releases: [{ id, version, source: 'archive', execution: 'trusted-node-v1', status: 'approved', sha256 }],
    },
    privateKey, publicKey, loadArchive: () => bytes,
  });
  t.mock.method(review, 'approvals', () => review.verifyReview(signed, publicKey, Date.now()));
  await stageExtensionArchive(bytes, { root, publicKey });
  fs.writeFileSync(path.join(root, id, 'current'), version);
  return { id, publicKey };
}
test('cash checkout and signed accounting under intermittent outages', {
  timeout: (full ? 490 : 3) * minute,
}, async t => {
  assert.ok(fs.statSync(process.env.MONGOMS_SYSTEM_BINARY).isFile());
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  storageCheck();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'checkout-endurance-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { id, publicKey } = await fixture(root, t);
  const mongo = await MongoMemoryServer.create();
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => {
      server.close(resolve);
      server.closeAllConnections();
    });
    await mongoose.disconnect();
    await mongo.stop();
  });
  const secret = crypto.randomBytes(32).toString('hex');
  Object.assign(process.env, {
    NODE_ENV: 'test', DEMO_MODE: 'false', MONGODB_URI: mongo.getUri('endurance'),
    JWT_SECRET: secret, SESSION_SECRET: secret, POSNIC_EXTENSIONS_ROOT: root,
  });
  const localFetch = global.fetch;
  let outbound = 0;
  t.mock.method(global, 'fetch', async () => { outbound++; throw Error('offline'); });
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  const Base = require('../api/src/models/base.model');
  Base.mongoClient = mongoose.connection.getClient();
  Base.database = db;
  const license = new ObjectId(), branch = new ObjectId(), user = new ObjectId(), item = new ObjectId();
  const scope = { license, branch_id: branch };
  await db.collection('branches').insertOne({ _id: branch, license, branch_name: 'Test', currency: 'USD' });
  await db.collection('users').insertOne({
    _id: user, license, role: 'cashier', usertype: 'cashier', username: 'cashier',
    isActive: true, status: 'active', branch_access: [{ branch_id: branch }],
    access: { sales: { read: true, write: true }, item: { read: true } },
  });
  const initial = 4 * cycles + 10;
  await db.collection('items').insertOne({
    ...scope, _id: item, name: 'Marker', itemid: 'M1', selling_price: 45, mrp_price: 45,
    company_price: 25, available_quantity: initial, track_inventory: true, tax: 0, tax_type: 'inclusive',
  });
  const app = express();
  app.use(express.json(), require('../api/src/db/request-db').attachDb);
  app.use('/api/sales', require('../api/src/routes/sales.routes'));
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const timings = [[], []];
  let state, worker, sent = 0;
  async function command(type, eventId, extra) {
    const plan = await worker.plan({
      state, command: { type, company: 'demo-soak', eventId, ...extra },
    });
    assert.deepEqual(plan.effects, []);
    state = await worker.finalize(plan.state, []);
    return plan.result;
  }
  async function checkout(enabled, i) {
    const transaction = 'demo-' + (enabled ? 'active-' : 'base-') + i;
    const headers = {
      authorization: 'Bearer ' + jwt.sign({ id: String(user) }, secret, { expiresIn: '5m' }),
      'x-branch-id': String(branch), 'content-type': 'application/json',
    };
    const body = JSON.stringify({
      billing_transaction_id: transaction, payment_mode: 'Cash', multi_payment: { Cash: 90 },
      sales_total: 90, items: [{ item_id: String(item), item_name: 'Marker', item_quantity: 2,
        item_price_total: 90, sale_inline_item_price: 45, tax: 0, tax_type: 'inclusive' }],
    });
    const start = performance.now();
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await localFetch(origin + '/api/sales', {
        method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(limits.maxMs),
      });
      await response.arrayBuffer();
      assert.equal(response.status, 200);
      if (!attempt) timings[Number(enabled)].push(performance.now() - start);
    }
    const sales = await db.collection('sales').find({ ...scope, billing_transaction_id: transaction }).toArray();
    assert.equal(sales.length, 1);
    assert.equal(sales[0].payment_status, 'Paid');
    assert.equal(sales[0].sales_total, 90);
    sent++;
    assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity, initial - sent * 2);
    if (!enabled) return;
    await command('preview', transaction, { settled: true, currency: 'USD', cents: 9000, kind: 'sale' });
    await command('approve', transaction, { confirmed: true });
    if (i % 3 === 0) assert.equal((await command('flush', transaction, { online: false })).offline, true);
    if (i % 5 === 0) assert.equal((await command('flush', transaction,
      { online: true, simulateLostReply: true })).uncertain, true);
    assert.equal((await command('flush', transaction, { online: true })).posted, true);
    assert.equal(state.receipts.length, i + 1);
    assert.ok(state.jobs.every(job => job.status === 'posted'));
  }
  const start = performance.now(), cpu = process.cpuUsage();
  let previous = start, baseline;
  const p95 = values => Math.round(values.slice().sort((a,b) => a-b)[Math.ceil(values.length * 0.95) - 1]);
  function log(row) {
    process.stdout.write('SOAK ' + JSON.stringify({ utc: new Date().toISOString(), ...row }) + '\n');
  }
  log({ full, cycles, limits });
  for (let i = 0; i < cycles; i++) {
    if (full) await sleep(Math.max(0, start + i * minute - performance.now()));
    const now = performance.now();
    assert.ok(now - previous < limits.maxGapMs, 'interrupted clock');
    previous = now;
    storageCheck();
    for (const enabled of (i % 2 ? [true, false] : [false, true])) {
      const boot = await initializeInstalledExtensions({ root, publicKey, safeMode: !enabled });
      try {
        assert.deepEqual(boot.failures, []);
        assert.deepEqual(boot.loaded, enabled ? [id] : []);
        worker = registry.get(id);
        if (enabled && !state) {
          state = worker.initialState;
          await command('connect', 'demo-first', { consent: true, item: 'demo-item', account: 'demo-account' });
        }
        await checkout(enabled, i);
      } finally {
        await boot.release?.();
        registry.clear();
      }
    }
    assert.equal(outbound, 0);
    const { heapUsed, rss } = process.memoryUsage();
    const handles = process.getActiveResourcesInfo().length;
    const dbStats = await db.stats();
    const storage = dbStats.storageSize + dbStats.indexSize;
    const used = process.cpuUsage(cpu);
    const elapsed = performance.now() - start;
    const cores = (used.user + used.system) / (elapsed * 1000);
    if (i === Math.min(4, cycles - 1)) baseline = { heapUsed, rss, handles };
    if (baseline) {
      assert.ok(heapUsed - baseline.heapUsed < limits.heapGrowth, 'heap growth');
      assert.ok(rss - baseline.rss < limits.rssGrowth, 'resident memory growth');
      assert.ok(handles - baseline.handles < limits.maxHandlesGrowth, 'handle growth');
    }
    assert.ok(storage < limits.maxDbStorage, 'database size');
    if (full && i >= 5) assert.ok(cores < limits.maxAverageCores, 'host CPU usage');
    log({ cycle: i + 1, sent, receipts: state.receipts.length, elapsed, heapUsed, rss, handles,
      storage, cores, baseP95: p95(timings[0]), activeP95: p95(timings[1]) });
  }
  if (full) await sleep(Math.max(0, start + cycles * minute - performance.now()));
  assert.ok(performance.now() - previous < limits.maxGapMs);
  if (full) assert.ok(performance.now() - start >= cycles * minute - 2);
  assert.equal(await db.collection('sales').countDocuments(scope), cycles * 2);
  assert.equal(await db.collection('stocklogs').countDocuments(), cycles * 2);
  assert.equal(new Set(state.receipts.map(row => row.jobId)).size, cycles);
  assert.equal(state.receipts.reduce((n, row) => n + row.document.amountMinor, 0), cycles * 9000);
  for (const times of timings) {
    assert.ok(Math.max(...times) < limits.maxMs, 'checkout exceeded hard limit');
    if (full) assert.ok(p95(times) < limits.p95Ms, 'checkout p95');
  }
  if (full) assert.ok(p95(timings[1]) <= p95(timings[0]) + limits.allowedOverheadMs, 'checkout overhead');
  log({ complete: true, full, sent, baseP95: p95(timings[0]), activeP95: p95(timings[1]) });
});
