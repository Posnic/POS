'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { AssetUpdater } = require('../src/asset-updater');
const { stageExtensionArchive } = require('../api/src/services/extension-installation');
const { loadVerifiedDirectory } = require('../api/src/services/extension-package-loader');
test('build, verify and run the accounting sample without external access', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'accounting-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(__dirname, '../examples/extensions/accounting-fixture');
  const { id, version } = require(path.join(folder, 'extension.json'));
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const manifest = { kind: 'extension:' + id, version, files: [] };
  const zip = require('archiver')('zip'),
    chunks = [];
  zip.on('data', (chunk) => chunks.push(chunk));
  const done = require('node:events').once(zip, 'end');
  for (const name of ['extension.json', 'state.json', 'worker.cjs']) {
    const bytes = fs.readFileSync(path.join(folder, name));
    manifest.files.push({ path: name, sha256: AssetUpdater.hash(bytes) });
    zip.append(bytes, { name });
  }
  manifest.signature = crypto
    .sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), privateKey)
    .toString('base64');
  zip.append(JSON.stringify(manifest), { name: 'manifest.json' });
  await zip.finalize();
  await done;
  const staged = await stageExtensionArchive(Buffer.concat(chunks), { root, publicKey });
  const { descriptor } = loadVerifiedDirectory(staged.directory, publicKey);
  let state = descriptor.initialState;
  const company = 'demo-company',
    eventId = 'demo-sale';
  async function run(type, options = {}) {
    const plan = await descriptor.plan({ state, command: { type, company, eventId, ...options } });
    assert.deepEqual(plan.effects, []);
    state = await descriptor.finalize(plan.state, []);
    return plan.result;
  }
  const sale = { settled: true, kind: 'sale', currency: 'USD', cents: 500 };
  const connection = { consent: true, item: 'demo-item', account: 'demo-account' };
  await assert.rejects(run('connect', { ...connection, consent: false }), /demo company/);
  await run('connect', connection);
  await assert.rejects(run('preview', { ...sale, settled: false }), /demo company/);
  await run('preview', sale);
  assert.equal((await run('preview', { ...sale, till: 'second' })).duplicate, true);
  await assert.rejects(run('preview', { ...sale, cents: 399 }), /demo company/);
  await assert.rejects(run('flush', { online: true }), /demo company/);
  await run('approve', { confirmed: true });
  assert.equal((await run('flush')).offline, true);
  assert.equal(state.receipts.length, 0);
  assert.equal((await run('flush', { online: true, simulateLostReply: true })).uncertain, true);
  await run('disconnect');
  await assert.rejects(run('flush', { online: true }), /demo company/);
  await run('connect', { ...connection, company: 'demo-other' });
  await assert.rejects(run('flush', { online: true }), /demo company/);
  await run('connect', connection);
  assert.equal((await run('flush', { online: true })).reconciled, true);
  const refund = { ...sale, kind: 'refund', saleId: eventId, eventId: 'demo-refund', cents: 300 };
  await run('preview', refund);
  await assert.rejects(run('preview', { ...refund, eventId: 'demo-more' }), /demo company/);
  await run('approve', { eventId: refund.eventId, confirmed: true });
  for (let i = 0; i < 2; i++) await run('flush', { eventId: refund.eventId, online: true });
  assert.deepEqual(
    state.receipts.map((r) => r.document.kind),
    ['SalesReceipt', 'RefundReceipt']
  );
});
