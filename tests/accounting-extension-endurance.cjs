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
const comparison = process.env.POSNIC_SOAK_MODE === 'comparison';
const cycles = full ? 480 : comparison ? 20 : 6;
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
  return { id, publicKey, version };
}
test('cash checkout and signed accounting under intermittent outages', {
  timeout: (full ? 490 : 3) * minute,
}, async t => {
  assert.ok(fs.statSync(process.env.MONGOMS_SYSTEM_BINARY).isFile());
  process.env.MONGOMS_RUNTIME_DOWNLOAD = 'false';
  storageCheck();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'checkout-endurance-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { id, publicKey, version } = await fixture(root, t);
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
  if (comparison) {
    process.env.SYNC_OUTBOX_ENABLED = 'true';
    t.mock.method(require('../api/src/sync/nudge'), 'nudgeSyncAgent', () => {});
  }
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
  await db.collection('branches').insertOne({ _id: branch, license, branch_name: 'Test', time_zone: 'UTC', currency: 'USD' });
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
  const access = require('../api/src/services/extension-access');
  const { readNamespace, executeNamespace } = require('../api/src/services/extension-namespace');
  const branchScope = { license, branchId: branch };
  const actor = { userId: String(user), permissions: ['read', 'write', 'manage'] };
  const commands = [], retries = [];
  let state, worker, sent = 0;
  async function command(type, eventId, extra) {
    if (!commands.length) {
      await db.collection('extension_installations').insertOne({
        ...scope, extensionId: id, version, packageDigest: worker.packageDigest, enabled: true,
      });
      await access.save(db, branchScope, worker, actor, {
        packageDigest: worker.packageDigest, expectedRevision: 0,
        policyDigest: require('../src/extension-access-policy').digest(worker.accessPolicy),
        permissions: worker.accessPolicy.permissions.map(p => p.id),
      });
    }
    // Use the same persisted command and permissions as the POS host. A retry
    // after a lost response must return the original receipt without replanning.
    const guarded = access.guardedExecutor({
      executeEffect: () => assert.fail('unexpected accounting effect'),
    }, db, { scope: branchScope, descriptor: worker });
    const input = {
      requestKey: crypto.randomUUID(), expectedRevision: commands.length,
      command: { type, company: 'demo-soak', eventId, ...extra },
    };
    const submit = () => executeNamespace(db, branchScope, worker, actor, input, guarded);
    const started = performance.now();
    const result = await submit();
    const committed = performance.now();
    commands.push(committed - started);
    const retry = await submit();
    retries.push(performance.now() - committed);
    assert.deepEqual(retry, result);
    const current = await readNamespace(db, branchScope, worker, actor);
    assert.equal(current.busy, false);
    assert.equal(current.revision, commands.length);
    state = current.state;
    return result;
  }
  async function checkCommands() {
    const receipts = db.collection('extension_command_receipts');
    assert.equal(await receipts.countDocuments(), commands.length);
    assert.equal(await receipts.countDocuments({ status: 'completed' }), commands.length);
    assert.equal(await db.collection('extension_namespaces').countDocuments({ pending: { $exists: true } }), 0);
    for (const [operation, values] of Object.entries({ command: commands, retry: retries })) {
      const p95Ms = p95(values), maxMs = Math.max(...values);
      log({ mode: 'accounting', operation, count: values.length, p95Ms, maxMs });
      assert.ok(values.length > 0 && maxMs < limits.maxMs && p95Ms < limits.p95Ms);
    }
  }
  async function checkout(enabled, i, mode) {
    const transaction = 'demo-' + (mode ? mode + '-' : enabled ? 'active-' : 'base-') + i;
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
    assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity, initial - sent * 2 + (comparison ? sent - 1 : 0));
    if (comparison) return { sale: sales[0], transaction, headers };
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
  if (comparison) {
    const outbox = require('../api/src/sync/outbox');
    const { saleContribution } = require('../api/src/services/business-metrics');
    assert.equal(outbox.isEnabled(), true);
    const reader = new ObjectId();
    await db.collection('users').insertOne({
      _id: reader, license, role: 'cashier', usertype: 'cashier', username: 'reader',
      isActive: true, status: 'active', branch_access: [{ branch_id: branch }],
      access: { sales: { read: true, write: false } },
    });
    const modes = ['disabled', 'enabled', 'damaged', 'recovered'];
    const samples = Object.fromEntries(modes.map(mode =>
      [mode, { checkout: [], refund: [], report: [], queue: [] }]));
    const file = path.join(root, id, 'versions', version, 'worker.cjs');
    const original = fs.readFileSync(file);
    let pendingMarkers = [];
    for (let i = 0; i < cycles; i++) {
      storageCheck();
      // Rotate pairs while always exercising repair immediately after damage.
      const order = i % 2 ? [...modes.slice(2), ...modes.slice(0, 2)] : modes;
      for (const mode of order) {
        const active = mode === 'enabled' || mode === 'recovered';
        const times = samples[mode];
        let boot;
        try {
          if (mode === 'damaged') fs.writeFileSync(file, '');
          boot = await initializeInstalledExtensions({ root, publicKey, safeMode: mode === 'disabled' });
          assert.deepEqual(boot.failures.map(row => row.id), mode === 'damaged' ? [id] : []);
          assert.deepEqual(boot.loaded, active ? [id] : []);
          worker = registry.get(id);
          assert.equal(Boolean(worker), active);
          if (active && !state) {
            state = worker.initialState;
            await command('connect', 'demo-first', { consent: true, item: 'demo-item', account: 'demo-account' });
          }
          // Simulate acknowledgement only after a runtime restart.
          assert.equal((await outbox.pending()).count, pendingMarkers.length);
          assert.equal(await outbox.resolve(pendingMarkers), pendingMarkers.length);
          assert.equal(await outbox.resolve(pendingMarkers), 0);
          assert.equal((await outbox.pending()).count, 0);
          const { sale, transaction, headers } = await checkout(active, i, mode);
          times.checkout.push(timings[Number(active)].at(-1));
          const line = { ...sale.items[0], item_price: 45, item_quantity: 1, total_amount: 45 };
          const body = JSON.stringify({ sales_id: String(sale._id), expected_return_count: 0,
            items: [line], items_return: [line], reason: 'Synthetic partial return' });
          async function refund(auth, status) {
            const res = await localFetch(origin + '/api/sales/returnSales', {
              method: 'POST', headers: auth, body, redirect: 'error', signal: AbortSignal.timeout(limits.maxMs),
            });
            const data = await res.json();
            assert.equal(res.status, status, JSON.stringify(data));
            return data.data;
          }
          await refund({ ...headers, authorization: 'Bearer ' +
            jwt.sign({ id: String(reader) }, secret, { expiresIn: '5m' }) }, 403);
          const before = performance.now();
          const result = await refund(headers, 200);
          times.refund.push(performance.now() - before);
          assert.equal(result.return_amount, 45);
          await refund(headers, 409);
          const saved = await db.collection('sales').findOne({ ...scope, _id: sale._id });
          assert.equal(saved.items_return_total, 45);
          assert.equal(saved.items_return.length, 1);
          assert.equal(saved.return_refund_transactions.length, 1);
          assert.equal(saved.items[0].item_quantity, 1);
          assert.equal((await db.collection('items').findOne({ _id: item })).available_quantity, initial - sent);
          const logs = await db.collection('audit_log').find({ entity_id: String(sale._id) }).toArray();
          const refunds = logs.filter(row => row.details?.return_id === result.return_id);
          assert.equal(refunds.length, 1);
          assert.equal(String(refunds[0].actor_user_id), String(user));
          assert.equal(refunds[0].amount, 45);
          const refundId = String(saved.items_return[0].returnArray.returnObjId);
          assert.equal(result.sale_id, refundId);
          const print = await localFetch(origin + '/api/sales/returnPrintDetails?id=' + refundId,
            { headers, redirect: 'error', signal: AbortSignal.timeout(limits.maxMs) });
          assert.equal(print.status, 200);
          assert.equal((await print.json()).data.return_data[0].itemsTotalAmount, 45);
          const reportStart = performance.now();
          const { entries } = saleContribution(saved,
            { id: branch, license, timezone: 'UTC', currency: 'USD', currencyDigits: 2 });
          const sum = key => entries.reduce((total, entry) => total + entry[key], 0);
          assert.deepEqual(['billedSalesMinor', 'refundsMinor', 'completedSales'].map(sum), [9000, 4500, 1]);
          times.report.push(performance.now() - reportStart);
          const queueStart = performance.now();
          const markers = db.collection(outbox.COLLECTION);
          while (await markers.countDocuments({ collection: 'sales' }) < 3 &&
            performance.now() - queueStart < limits.maxMs) await sleep(10);
          const rows = await markers.find().toArray();
          assert.deepEqual(rows.filter(r => r.collection === 'sales').map(r => r.reason + ':' + r.documentId).sort(),
            ['sale_inventory:' + sale._id, 'sale_return:' + sale._id, 'sale_return:' + refundId].sort());
          assert.deepEqual(rows.filter(r => r.collection !== 'sales').map(r =>
            [r.collection, String(r.documentId)]), [['items', String(item)]]);
          pendingMarkers = rows;
          times.queue.push(performance.now() - queueStart);
          if (active) {
            for (const kind of ['sale', 'refund']) {
              const event = kind === 'sale' ? transaction : transaction + '-refund';
              await command('preview', event, { settled: true, currency: 'USD', kind,
                ...(kind === 'sale' ? { cents: 9000 } : { cents: 4500, saleId: transaction }) });
              await command('approve', event, { confirmed: true });
              if (i % 5 === 0) assert.equal((await command('flush', event,
                { online: true, simulateLostReply: true })).uncertain, true);
              assert.equal((await command('flush', event, { online: true })).posted, true);
            }
          }
          assert.equal(outbound, 0);
        } finally {
          if (mode === 'damaged') fs.writeFileSync(file, original);
          await boot?.release?.();
          registry.clear();
        }
      }
    }
    assert.equal(await outbox.resolve(pendingMarkers), pendingMarkers.length);
    assert.equal((await outbox.pending()).count, 0);
    assert.equal(await db.collection('sales').countDocuments(scope), cycles * modes.length);
    assert.equal(await db.collection('stocklogs').countDocuments(), sent * 2);
    assert.equal(state.receipts.length, cycles * 4);
    for (const [kind, amount] of [['SalesReceipt', 9000], ['RefundReceipt', 4500]]) {
      const receipts = state.receipts.filter(row => row.document.kind === kind);
      assert.equal(receipts.length, 2 * cycles);
      assert.ok(receipts.every(row => row.document.amountMinor === amount));
    }
    assert.equal(new Set(state.receipts.map(row => row.jobId)).size, cycles * 4);
    for (const [mode, times] of Object.entries(samples)) {
      for (const [operation, values] of Object.entries(times)) {
        const maxMs = Math.max(...values), p95Ms = p95(values);
        log({ mode, operation, count: values.length, p95Ms, maxMs });
        assert.ok(maxMs < limits.maxMs && p95Ms < limits.p95Ms);
        assert.ok(p95Ms <= p95(samples.disabled[operation]) + limits.allowedOverheadMs);
      }
    }
    await checkCommands();
    log({ comparison: true, complete: true, sent, receipts: state.receipts.length, outbound });
    return;
  }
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
  await checkCommands();
  log({ complete: true, full, sent, baseP95: p95(timings[0]), activeP95: p95(timings[1]) });
});
