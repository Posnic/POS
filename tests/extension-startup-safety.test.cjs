'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { AssetUpdater } = require('../src/asset-updater');
const queue = require('../api/src/services/extension-install-queue');
const loader = require('../api/src/services/extension-package-loader');
const runtime = require('../api/src/services/extension-runtime');
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
const id = 'example.inventory';
const scope = { license: '1'.repeat(24), branchId: '2'.repeat(24) };
function signed(root, version, withAccess = false) {
  const folder = path.join(root, id, 'versions', version);
  fs.mkdirSync(folder, { recursive: true });
  const metadata = {
    id,
    version,
    manifestVersion: 1,
    apiVersion: 1,
    entrypoint: 'worker.js',
    initialState: 'state.json',
    commands: { read: ['read'] },
    requiredCapabilities: withAccess ? ['access.consent.v1'] : [],
    ...(withAccess
      ? {
          accessPolicy: {
            version: 1,
            permissions: [{ id: 'orders.read', required: true, purpose: 'Review orders' }],
            commands: { read: ['orders.read'] },
            connectorOperations: {},
            destinations: [],
          },
        }
      : {}),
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
  for (const [name, v] of Object.entries({ ...files, 'manifest.json': JSON.stringify(manifest) }))
    fs.writeFileSync(path.join(folder, name), v);
  return loader.loadVerifiedDirectory(folder, publicKey).packageDigest;
}
test('safe launch skips the queue and shared activation cannot switch a second branch', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-branches-'));
  t.after(() => {
    runtime.clear();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const current = path.join(root, id, 'current');
  const old = signed(root, '1.0.0');
  signed(root, '1.1.0');
  fs.writeFileSync(current, '1.0.0');
  const other = {
    extensionId: id,
    license: scope.license,
    branch_id: '3'.repeat(24),
    packageDigest: old,
    enabled: true,
  };
  const branches = [other];
  let writes = 0;
  const db = {
    collection(name) {
      return {
        findOne: async () =>
          ['extension_device_assignments', 'extension_release_pins'].includes(name) ? null : {},
        find: () => ({ toArray: async () => (name === 'extension_installations' ? branches : []) }),
        updateMany: async () => writes++,
        updateOne: async () => writes++,
      };
    },
  };
  const options = { root, db, publicKey };
  queue.queue({ ...options, id, version: '1.1.0', scope });
  const safe = await loader.initializeInstalledExtensions({ ...options, safeMode: true });
  assert.equal(safe.safeMode, true);
  assert.deepEqual(runtime.list(), []);
  assert.equal(queue.read(root).version, '1.1.0');
  for (const enabled of [true, false]) {
    other.enabled = enabled;
    await assert.rejects(queue.apply(options), /multi_branch_upgrade_required/);
    assert.equal(writes, 0);
    assert.equal(fs.readFileSync(current, 'utf8'), '1.0.0');
    assert.equal(fs.existsSync(path.join(root, id, 'activation.pending.json')), false);
  }
  const startup = await loader.initializeInstalledExtensions(options);
  try {
    assert.equal(runtime.get(id).version, '1.0.0');
  } finally {
    await startup.release();
  }
  branches.length = 0;
  await queue.apply(options);
  assert.equal(queue.read(root), null);
  assert.equal(fs.readFileSync(current, 'utf8').trim(), '1.1.0');
  assert.equal(fs.readFileSync(path.join(root, id, 'previous'), 'utf8').trim(), '1.0.0');
});

test(
  'restoring a previous signed version keeps the branch disabled and blocks the replaced digest',
  { skip: !process.env.MONGOMS_SYSTEM_BINARY },
  async (t) => {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    const { MongoClient, ObjectId } = require('mongodb');
    const recovery = require('../api/src/services/extension-recovery');
    const access = require('../api/src/services/extension-access');
    const policy = require('../src/extension-access-policy');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extension-recovery-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const mongo = await MongoMemoryServer.create({
      binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
    });
    const client = new MongoClient(mongo.getUri());
    t.after(async () => {
      await client.close();
      await mongo.stop();
    });
    const db = client.db('synthetic');
    const config = { db, root, publicKey };
    t.mock.method(queue, 'configuration', () => config);
    const shop = { license: new ObjectId(scope.license), branchId: new ObjectId(scope.branchId) };
    const actor = { userId: '3'.repeat(24), permissions: ['manage'] };
    await db.collection('branches').insertOne({ _id: shop.branchId, license: shop.license });
    const original = signed(root, '1.0.0', true),
      bad = signed(root, '1.1.0', true);
    let revision = 0;
    async function apply(version, rollbackFrom) {
      await queue.queue({
        ...config,
        id,
        version,
        scope: shop,
        beforeQueue: async (descriptor) => {
          await access.save(
            db,
            shop,
            descriptor,
            actor,
            {
              packageDigest: descriptor.packageDigest,
              policyDigest: policy.digest(descriptor.accessPolicy),
              expectedRevision: revision++,
              permissions: ['orders.read'],
            },
            { pending: true }
          );
          return { rollbackFrom };
        },
      });
      return queue.apply(config);
    }
    await apply('1.0.0');
    await apply('1.1.0');
    await recovery.recover(db, shop, actor.userId, { id, action: 'disable' });
    const before = await db.collection('extension_namespaces').findOne({ extensionId: id });
    const prior = await recovery.recover(db, shop, actor.userId, { id, action: 'previous' });
    assert.equal(prior.packageDigest, original);
    assert.equal(prior.currentDigest, bad);
    await apply(prior.version, prior.currentDigest);
    assert.equal((await recovery.list(db, shop))[0].enabled, false);
    assert.deepEqual(
      (await db.collection('extension_namespaces').findOne({ extensionId: id })).data,
      before.data
    );
    await assert.rejects(apply('1.1.0'), /extension_version_quarantined/);
    assert.equal(fs.readFileSync(path.join(root, id, 'current'), 'utf8').trim(), '1.0.0');
  }
);
