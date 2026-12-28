'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { AssetUpdater } = require('../src/asset-updater');
const { createSource } = require('../api/src/services/extension-github');
const review = require('../api/src/services/extension-release-review');
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const id = 'example.orders';
const version = '1.0.1';
const repository = 'https://github.com/example/orders';
const clientId = 'Iv' + '1'.repeat(18);
async function zip() {
  const metadata = {
    id,
    version,
    manifestVersion: 1,
    apiVersion: 1,
    entrypoint: 'worker.js',
    initialState: 'state.json',
    commands: { read: ['read'] },
    requiredCapabilities: ['access.consent.v1'],
    accessPolicy: {
      version: 1,
      permissions: [{ id: 'orders.read', required: true, purpose: 'Read saved orders' }],
      commands: { read: ['orders.read'] },
      connectorOperations: {},
      destinations: [],
    },
  };
  const files = {
    'extension.json': JSON.stringify(metadata),
    'worker.js': 'module.exports = {};',
    'state.json': '{}',
  };
  const manifest = {
    kind: 'extension:' + id,
    version,
    files: Object.entries(files).map(([path, v]) => ({
      path,
      sha256: AssetUpdater.hash(Buffer.from(v)),
    })),
  };
  manifest.signature = crypto
    .sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), privateKey)
    .toString('base64');
  const archive = require('archiver')('zip');
  const chunks = [];
  archive.on('data', (chunk) => chunks.push(chunk));
  const done = require('node:events').once(archive, 'end');
  for (const [name, content] of Object.entries({
    ...files,
    'manifest.json': JSON.stringify(manifest),
  }))
    archive.append(content, { name });
  await archive.finalize();
  await done;
  return Buffer.concat(chunks);
}
test('empty shops see only opt-in listings and a reviewed ZIP stages without automatic activation', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'marketplace-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = await zip();
  const queue = require('../api/src/services/extension-install-queue');
  const feed = require('../src/extension-update-feed');
  const market = require('../api/src/services/extension-marketplace');
  t.mock.method(queue, 'configuration', () => ({ root, publicKey }));
  t.mock.method(feed, 'configuration', () => ({
    publicKey,
    url: 'https://example.test/catalogue',
  }));
  const item = {
    id,
    version,
    sha256: AssetUpdater.hash(bytes),
    posnicVersions: '*',
    url: 'https://example.test/orders.zip',
    displayName: 'Example Orders',
  };
  t.mock.method(global, 'fetch', async (url) => {
    if (url === item.url) return new Response(bytes);
    const payload = JSON.stringify({
      schemaVersion: 1,
      extensions: [item],
      appReleases: [],
      expiresAt: new Date(Date.now() + 60000),
    });
    return Response.json({
      payload,
      signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
    });
  });
  assert.deepEqual(await market.browse(new Set()), []);
  item.marketplace = true;
  const [listing] = await market.browse(new Set());
  assert.equal(listing.installed, false);
  assert.equal(listing.url, undefined);
  await assert.rejects(market.acquire(listing, true), /distribution/);
  await assert.rejects(market.acquire({ ...listing, version: '2.0.0' }), /Listing changed/);
  item.allowDownload = true;
  assert.deepEqual(Buffer.from((await market.acquire(listing, true)).zip, 'base64'), bytes);
  assert.deepEqual(fs.readdirSync(root), []);
  const result = await market.acquire(listing);
  assert.equal(result.id, id);
  assert.equal(result.accessReview.permissions[0].id, 'orders.read');
  assert.equal(queue.read(root), null);
});
test('strict repository URL and independent signed approval expiry', () => {
  assert.equal(review.repository(repository), 'example/orders');
  for (const bad of [
    'https://key@github.com/example/orders',
    repository + '?key=abc',
    repository + '/main',
    repository + '.git',
    'https://example.com/example/orders',
  ])
    assert.throws(() => review.repository(bad));
  const payload = JSON.stringify({
    kind: 'posnic-extension-reviews-v1',
    expiresAt: new Date(10000),
    releases: [],
  });
  const envelope = {
    payload,
    signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
  };
  assert.deepEqual(review.verifyReview(envelope, publicKey, 1), []);
  assert.throws(() => review.verifyReview(envelope, publicKey, 10000));
  assert.throws(() => review.verifyReview({ ...envelope, payload: payload + ' ' }, publicKey, 1));
});
test('GitHub authorization and release approval are independent and a new digest needs review', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'github-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bytes = await zip();
  const sha256 = AssetUpdater.hash(bytes);
  const entry = {
    repository: 'example/orders',
    tag: 'v1.0.1',
    asset: 'orders.zip',
    id,
    version,
    status: 'approved',
    sha256,
  };
  let entries = null,
    clock = 0,
    downloads = 0,
    changed = false;
  const fetcher = async (url, opts) => {
    if (url.endsWith('/device/code'))
      return Response.json({
        device_code: 'synthetic',
        user_code: 'DEMO-CODE',
        interval: 5,
        expires_in: 900,
      });
    if (url.endsWith('/access_token')) return Response.json({ access_token: 'synthetic' });
    if (url.startsWith('https://release-assets.githubusercontent.com/')) {
      assert.equal(opts.headers, undefined);
      return new Response(changed ? Buffer.from('different') : bytes);
    }
    assert.equal(opts.headers.Authorization, 'Bearer synthetic');
    if (url.endsWith('/assets/12')) {
      downloads++;
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://release-assets.githubusercontent.com/test' },
      });
    }
    assert.equal(url, 'https://api.github.com/repos/example/orders/releases?per_page=20');
    const file = {
      name: 'orders.zip',
      digest: 'sha256:' + sha256,
      id: 12,
      state: 'uploaded',
      size: bytes.length,
    };
    return Response.json([
      { tag_name: entry.tag, assets: [file] },
      { draft: true, assets: [file] },
      { prerelease: true, assets: [file] },
    ]);
  };
  const source = createSource({ clientId, fetcher, now: () => clock, reviews: () => entries });
  const start = await source.run('shop', { action: 'start', repository });
  assert.equal(JSON.stringify(start).includes('synthetic'), false);
  const { ref } = start;
  const list = () => source.run('shop', { action: 'list', ref });
  const stage = () =>
    source.run('shop', { action: 'stage', ref, assetId: 12, sha256 }, { root, publicKey });
  await assert.rejects(source.run('other', { action: 'list', ref }), /Connect/);
  assert.equal((await list()).retry, 5000);
  clock = 6000;
  for (const [records, status] of [
    [null, 'unknown'],
    [[], 'unreviewed'],
    [[{ ...entry, status: 'blocked' }], 'blocked'],
    [[{ ...entry, sha256: 'f'.repeat(64) }], 'blocked'],
  ]) {
    entries = records;
    const { assets } = await list();
    assert.equal(assets.length, 1);
    assert.equal(assets[0].status, status);
    await assert.rejects(stage(), /reviewed/);
  }
  entries = [entry];
  assert.equal((await list()).assets[0].status, 'approved');
  entries = [];
  await assert.rejects(stage(), /Approval changed/);
  assert.equal(downloads, 0);
  entries = [entry];
  changed = true;
  await assert.rejects(stage(), /Release changed/);
  changed = false;
  const staged = await stage();
  assert.equal(staged.id, id);
  assert.equal(staged.accessReview.permissions[0].id, 'orders.read');
  assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
  await source.run('shop', { action: 'disconnect', ref });
  await assert.rejects(list(), /Connect/);
});
test('paired assignment pins a signed package, preserves emergency disable and never grants shop consent', async (t) => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient, ObjectId } = require('mongodb');
  const policy = require('../api/src/services/extension-device-policy');
  const queue = require('../api/src/services/extension-install-queue');
  const feed = require('../src/extension-update-feed');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'assignment-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const mongo = await MongoMemoryServer.create();
  t.after(() => mongo.stop());
  const client = await MongoClient.connect(mongo.getUri());
  t.after(() => client.close());
  const db = client.db('fixture');
  const license = new ObjectId(),
    branchId = new ObjectId(),
    scope = { license, branchId };
  await db.collection('branches').insertOne({ _id: branchId, license });
  const bytes = await zip(),
    releaseId = AssetUpdater.hash(bytes),
    origin = 'https://example.test/v1/extension-releases/';
  const source = { publicKey, authorization: { url: origin + 'catalogue', token: 'fixture' } };
  const payload = JSON.stringify({
    schemaVersion: 1,
    extensions: [
      {
        id,
        version,
        sha256: releaseId,
        posnicVersions: '*',
        url: origin + id + '/' + releaseId + '/bundle',
      },
    ],
    appReleases: [],
    expiresAt: new Date(Date.now() + 60000),
  });
  const row = {
    license: String(license),
    branchId: String(branchId),
    extensionId: id,
    revision: 2,
    mode: 'required',
    releaseId,
    catalogue: {
      payload,
      signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
    },
  };
  t.mock.method(feed, 'download', async () => bytes);
  const reconcile = (values = {}) =>
    policy.reconcile(db, { ...row, ...values }, source, { root, publicKey });
  await assert.rejects(reconcile({ branchId: String(new ObjectId()) }), /branch_not_linked/);
  assert.equal(await reconcile(), 'needs-approval');
  assert.equal(queue.read(root), null);
  assert.equal(await policy.required(db, scope, id), true);
  assert.equal(await policy.required(db, { license, branchId: new ObjectId() }, id), false);
  const review = await policy.review(db, scope, id);
  assert.equal(review.accessReview.permissions[0].id, 'orders.read');
  await assert.rejects(policy.assertPinned(db, scope, { id, packageDigest: 'x' }), /assigned/);
  await policy.assertPinned(db, scope, review);
  assert.equal(await reconcile({ revision: 1, mode: 'optional' }), 'conflict');
  const key = { license, branch_id: branchId, extensionId: id };
  const descriptor = require('../api/src/services/extension-package-loader').loadVerifiedDirectory(
    path.join(root, id, 'versions', version),
    publicKey
  ).descriptor;
  const grant = {
    permissions: ['orders.read'],
    policyDigest: require('../src/extension-access-policy').digest(descriptor.accessPolicy),
    packageDigest: review.packageDigest,
  };
  await db.collection('extension_installations').insertOne({ ...key, pendingAccessConsent: grant });
  assert.equal(await reconcile(), 'queued');
  assert.equal(queue.read(root).packageDigest, review.packageDigest);
  queue.cancel({ root, scope });
  await db
    .collection('extension_installations')
    .updateOne(key, { $set: { quarantinedDigests: [review.packageDigest] } });
  assert.equal(await reconcile(), 'quarantined');
  await db.collection('extension_namespaces').insertOne({ ...key, lifecycle: { enabled: false } });
  assert.equal(await reconcile(), 'disabled');
  assert.equal(await reconcile({ revision: 3, mode: 'optional' }), 'optional');
  assert.equal(await policy.required(db, scope, id), false);
});
