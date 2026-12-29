'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');
const { zip } = require('./helpers/extension-zip.cjs');

const issuer = crypto.generateKeyPairSync('ed25519');
for (const cause of ['signed withdrawal', 'local permission loss', 'branch removal', 'package replacement',
  'database outage', 'database grant restore']) {
test(cause + ' stops a running connector without a foreground command', async t => {
  const realDatabase = cause.startsWith('database');
  if (!realDatabase) t.mock.timers.enable({ apis: ['setInterval'] });
  let branchExists = true, installedDigest;
  const profile = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'connector-block-'));
  const root = path.join(profile, 'extensions');
  const env = process.env;
  process.env = { ...env, POSNIC_EXTENSIONS_ROOT: root, POSNIC_EXTENSION_POLICY_SYNC: '1' };
  delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
  const native = crypto.generateKeyPairSync('ed25519');
  const files = require('../src/extension-file');
  const read = files.readExtensionFile;
  const pinned = path.resolve(__dirname, '../src/extension-signing-key.pub');
  t.mock.method(files, 'readExtensionFile', (file, limit) =>
    file === pinned ? issuer.publicKey.export({ type: 'spki', format: 'pem' }) : read(file, limit));
  const review = require('../api/src/services/extension-release-review');
  const grants = require('../api/src/services/extension-desktop-grants');
  const { acceptPaired } = require('../api/src/services/extension-kit-review');
  const { ConnectorSupervisor } = require('../src/connector-runtime');
  const { AssetUpdater } = require('../src/asset-updater');
  const { prepare } = require('../src/extension-desktop-connector');
  const supervisor = new ConnectorSupervisor({ root: path.join(profile, 'connector-runtime'),
    publicKey: native.publicKey, apiPort: () => 5555 });
  let grant;
  t.after(async () => {
    grant?.revoke();
    await supervisor.stopAll();
    process.env = env;
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const id = 'example.shipping', version = '1.2.3', name = 'shipping';
  const branchId = 'b'.repeat(24), license = 'c'.repeat(24);
  const packageDigest = 'd'.repeat(64), sha256 = 'e'.repeat(64);
  installedDigest = packageDigest;
  const now = Date.now();
  function decision(status, offset) {
    const payload = JSON.stringify({ kind: 'posnic-extension-reviews-v2',
      issuedAt: new Date(now + offset).toISOString(), expiresAt: new Date(now + 60000).toISOString(),
      releases: [{ id, version, sha256, packageDigest, source: 'archive', status,
        ...(status === 'approved' && { execution: 'trusted-node-v1' }) }] });
    return { payload, signature: crypto.sign(null, Buffer.from(payload), issuer.privateKey).toString('base64') };
  }
  const deliver = envelope => acceptPaired({ root, envelope, pairing: 'a'.repeat(64),
    inventory: new Map([[sha256, { id, version }]]) });
  const approved = decision('approved', -2);
  deliver(approved);
  const dependency = { name, version, archive: 'desktop/connector.zip', manifest: 'desktop/connector.json' };
  const body = Buffer.from("console.log('ready');setTimeout(() => process.exit(1), 45000);");
  const manifest = { version, kind: 'connector:' + name,
    files: [{ path: 'src/index.js', sha256: AssetUpdater.hash(body) }] };
  manifest.signature = crypto.sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), native.privateKey).toString('base64');
  fs.mkdirSync(path.join(profile, 'desktop'));
  fs.writeFileSync(path.join(profile, dependency.manifest), JSON.stringify(manifest));
  fs.writeFileSync(path.join(profile, dependency.archive), zip([{ name: 'src/index.js', body }]));
  fs.writeFileSync(path.join(profile, 'posnic-cloud.json'), JSON.stringify({
    deviceId: 'test', deviceToken: 'fixture', gatewayUrl: 'https://gateway.test' }));
  fs.writeFileSync(path.join(profile, 'cloud-shop-identity.json'), JSON.stringify({ tenantDb: 'example' }));
  const accessPolicy = { permissions: [{ id: 'background.run', required: true }] };
  const binding = { extensionId: id, packageDigest, branchId, license };
  const installation = { license, branch_id: branchId, enabled: true, accessConsent: {
    packageDigest, permissions: ['background.run'], policyDigest: require('../src/extension-access-policy').digest(accessPolicy),
  } };
  let record;
  let db = { collection: table => ({
    find: () => ({ toArray: async () => [installation] }),
    replaceOne: async (_, value) => { record = value; },
    findOne: async query => table === 'extension_installations' ?
      (query.packageDigest === installedDigest ? installation : null) : table === 'branches' ? (branchExists ? {} : null) :
      table === 'extension_namespaces' ? null : record,
  }) };
  let mongo, client;
  if (realDatabase) {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    const { MongoClient, ObjectId } = require('mongodb');
    mongo = await MongoMemoryServer.create({ instance: { storageEngine: 'wiredTiger' } });
    t.after(async () => { await client?.close(); await mongo.stop(); });
    client = await MongoClient.connect(mongo.getUri(), { serverSelectionTimeoutMS: 8000 });
    db = client.db('local_connector');
    const key = { license: new ObjectId(license), branch_id: new ObjectId(branchId), extensionId: id };
    await db.collection('branches').insertOne({ _id: key.branch_id, license: key.license });
    await db.collection('extension_installations').insertOne({ ...installation, ...key, packageDigest, version });
    await db.collection('extension_namespaces').insertOne({ ...key, data: { pending: ['demo-order'] } });
  }
  const outcomes = await prepare({
    profile, db, publicKey: native.publicKey,
    descriptors: [{ id, version, packageDigest, accessPolicy, desktopConnector: dependency, packageDirectory: profile,
      assertRelease: () => review.assertApprovedPackage(root, { id, version, packageDigest }) }],
    storage: { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value),
      decryptString: bytes => bytes.toString() },
    fetcher: async () => Response.json({ tenantDb: 'example', cloudDeviceId: 'test', extensionId: id,
      packageDigest, branchId, connector: name, settings: { deviceId: crypto.randomUUID(),
        deviceSecret: '1'.repeat(64), storeCode: 'demo', relayEndpoint: 'https://gateway.test/v1/desktop-provider',
        requestEndpoint: 'https://gateway.test/v1/desktop-requests' } }),
    register(key, value) { grant = value; supervisor.registerDesktop(key, value); },
  });
  assert.deepEqual(outcomes, [{ id, state: 'ready' }]);
  assert.deepEqual(await supervisor.startAll(), [name]);
  const child = supervisor.connectors.get(name).child;
  const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
  assert.equal(String(line).trim(), 'ready');
  const retained = path.join(profile, 'connector-runtime', 'data', name, 'pending.json');
  fs.writeFileSync(retained, '["demo-order"]');
  const blocked = decision('blocked', -1);
  assert.throws(() => deliver({ ...blocked, signature: 'invalid' }), /signature invalid/);
  assert.equal(supervisor.desktopState(name, version), 'running');
  const stopped = once(child, 'exit', { signal: AbortSignal.timeout(realDatabase ? 26000 : 5000) });
  if (cause === 'signed withdrawal') {
    deliver(blocked);
    assert.equal(child.killed, true);
  } else if (cause === 'database outage') {
    await mongo.stop({ doCleanup: false });
  } else if (cause === 'database grant restore') {
    const result = await db.collection('extension_desktop_grants').updateOne({}, {
      $set: { revision: crypto.randomUUID() },
    });
    assert.equal(result.modifiedCount, 1);
  } else {
    if (cause === 'local permission loss') installation.accessConsent.permissions = [];
    else if (cause === 'package replacement') installedDigest = 'f'.repeat(64);
    else branchExists = false;
    t.mock.timers.tick(15000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(child.killed, true);
  }
  await stopped;
  assert.equal(child.killed, true);
  if (cause === 'database outage') {
    await client.close();
    await mongo.start();
    const { MongoClient } = require('mongodb');
    client = await MongoClient.connect(mongo.getUri());
    db = client.db('local_connector');
  }
  if (realDatabase) {
    const saved = await db.collection('extension_namespaces').findOne({ extensionId: id });
    assert.deepEqual(saved.data.pending, ['demo-order']);
  }
  assert.equal(grant.config(), null);
  assert.equal(grants.active(binding), false);
  await assert.rejects(grants.resolve(db, binding), /Desktop setup required/);
  if (cause === 'signed withdrawal') assert.throws(() => deliver(approved), /history unavailable/);
  assert.equal(supervisor.restart(name), false);
  assert.equal(fs.readFileSync(retained, 'utf8'), '["demo-order"]');
});
}
