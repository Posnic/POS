/*
 * The connector runtime (I5, connector-runtime.js).
 *
 * Three promises under test: nothing unsigned ever runs, a genuine bundle
 * for one connector cannot be replayed as another (the name is inside the
 * signed payload via kind), and a connector that keeps dying is parked
 * without taking anything else with it. Plus the dark-ship guarantee:
 * with nothing installed and nothing configured, the supervisor is inert.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const { AssetUpdater } = require('../src/asset-updater');
const { ConnectorSupervisor, CRASH_LIMIT } = require('../src/connector-runtime');

const keys = crypto.generateKeyPairSync('ed25519');
const PUBLIC_KEY = keys.publicKey.export({ type: 'spki', format: 'pem' });

function signedManifest(name, version, files, privateKey = keys.privateKey) {
  const entries = Object.entries(files).map(([p, body]) => ({
    path: p,
    sha256: AssetUpdater.hash(Buffer.from(body, 'utf8')),
  }));
  const manifest = { version, kind: 'connector:' + name, files: entries };
  manifest.signature = crypto
    .sign(null, Buffer.from(AssetUpdater.signedPayload(manifest), 'utf8'), privateKey)
    .toString('base64');
  return manifest;
}

/* A downloaded bundle exactly as the downloader leaves it; the fake
   extractor stands in for 7za. */
function download(root, name, version, files, manifest) {
  const dir = path.join(root, 'incoming', name, version);
  fs.mkdirSync(dir, { recursive: true });
  const { zip } = require('./helpers/extension-zip.cjs');
  fs.writeFileSync(path.join(dir, 'bundle.zip'), zip(Object.entries(files).map(([name, bytes]) =>
    ({ name, body: Buffer.from(bytes) }))));
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  return async (zip, dest) => {
    for (const [p, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dest, p)), { recursive: true });
      fs.writeFileSync(path.join(dest, p), body);
    }
  };
}

function loadTree(dir, base = dir, map = new Map()) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) loadTree(full, base, map);
    else map.set(path.relative(base, full).split(path.sep).join('/'), fs.readFileSync(full));
  }
  return map;
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => child.emit('exit', 0);
  return child;
}

function setup(t, { spawnImpl, publicKey = PUBLIC_KEY, connectorPublicKey } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-rt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const spawned = [];
  const sup = new ConnectorSupervisor({
    root,
    publicKey,
    connectorPublicKey,
    apiPort: () => 5555,
    appVersion: '9.9.9',
    spawnImpl:
      spawnImpl ||
      ((cmd, args, opts) => {
        const child = fakeChild();
        spawned.push({ cmd, args, opts, child });
        return child;
      }),
  });
  return { root, sup, spawned };
}

function enable(root, name, extra = {}) {
  fs.writeFileSync(
    path.join(root, name + '.config.json'),
    JSON.stringify({ enabled: true, token: 'posnic_test_token', ...extra })
  );
}

test('branch disable, permission revocation and removal stop only the matching real desktop worker and prevent relaunch', {
  skip: !process.env.MONGOMS_SYSTEM_BINARY,
  timeout: 30000,
}, async (t) => {
  const { once } = require('node:events');
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient, ObjectId } = require('mongodb');
  const lifecycle = require('../api/src/services/extension-namespace');
  const grants = require('../api/src/services/extension-desktop-grants');
  const { prepare } = require('../src/extension-desktop-connector');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-lifecycle-'));
  const root = path.join(profile, 'connector-runtime');
  const sup = new ConnectorSupervisor({ root, publicKey: PUBLIC_KEY, apiPort: () => 8888 });
  let client, mongo;
  t.after(async () => {
    sup.stopAll();
    await client?.close();
    await mongo?.stop();
    fs.rmSync(profile, { recursive: true, force: true });
  });
  mongo = await MongoMemoryServer.create();
  client = await MongoClient.connect(mongo.getUri());
  const db = client.db('practice');
  const name = 'shipping', version = '1.2.3', id = 'example.shipping';
  const packageDigest = 'd'.repeat(64);
  const scope = { license: new ObjectId(), branchId: new ObjectId() };
  const binding = { license: String(scope.license), branchId: String(scope.branchId), extensionId: id, packageDigest };
  const actor = { userId: new ObjectId(), permissions: ['manage'] };
  const accessPolicy = { permissions: [{ id: 'background.run', required: true }] };
  const descriptor = { id, version, packageDigest, accessPolicy, initialState: { orders: ['retained'] },
    desktopConnector: { name, version, archive: 'desktop/connector.zip', manifest: 'desktop/connector.json' } };
  await db.collection('branches').insertOne({ _id: scope.branchId, license: scope.license });
  await db.collection('extension_installations').insertOne({
    license: scope.license, branch_id: scope.branchId, extensionId: id, version, packageDigest, enabled: true,
    accessConsent: { packageDigest, permissions: ['background.run'],
      policyDigest: require('../src/extension-access-policy').digest(accessPolicy) },
  });
  const files = { 'src/index.js': "console.log('ready');setTimeout(() => process.exit(1), 15000);" };
  const manifest = signedManifest(name, version, files);
  const extract = download(root, name, version, files, manifest);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (bytes) => bytes.toString(),
  };
  const enrollment = { db, binding, storage, assertRelease() {}, async checkInstallation() {}, settings: { deviceSecret: 'a'.repeat(64) }, port: 49999 };
  const sibling = { ...binding, branchId: String(new ObjectId()) };
  const other = await grants.enroll({ ...enrollment, binding: sibling });
  t.after(() => other.revoke());
  const access = require('../api/src/services/extension-access');
  const review = { packageDigest, policyDigest: require('../src/extension-access-policy').digest(accessPolicy) };
  for (const action of ['disabled', 'revoked', 'removed']) {
    const grant = await grants.enroll(enrollment);
    sup.registerDesktop(name, { ...grant, connectorVersion: version,
      connectorDigest: AssetUpdater.hash(AssetUpdater.signedPayload(manifest)) });
    await sup.startAll({ extract, loadTree });
    const child = sup.connectors.get(name).child;
    assert.ok(child?.pid);
    const [line] = await once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) });
    assert.equal(String(line).trim(), 'ready');
    // Model a proven release across three deliberate stops. Unproven
    // releases have a separate two-attempt startup limit.
    sup._engine(name).markHealthy();
    const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) });
    if (action === 'disabled')
      await lifecycle.setEnabled(db, scope, descriptor, actor, false);
    else if (action === 'revoked')
      await access.save(db, scope, descriptor, actor, { ...review, expectedRevision: 0, revoke: true });
    else
      await lifecycle.setInstalled(db, scope, descriptor, actor, false);
    await exited;
    assert.equal(grants.active(binding), false);
    assert.equal(grants.active(sibling), true);
    assert.equal(grant.config(), null);
    assert.equal(sup.connectors.get(name).child, null);
    assert.equal(sup.restart(name), false);
    assert.deepEqual((await db.collection('extension_namespaces').findOne({ extensionId: id })).data, descriptor.initialState);
    // A restart must not even attempt a provider call for retained installations.
    let attempts = 0;
    const outcomes = await prepare({ profile, db, publicKey: PUBLIC_KEY, descriptors: [descriptor],
      register: (key, value) => sup.registerDesktop(key, value),
      fetcher: async () => { attempts++; throw Error('unexpected setup'); } });
    if (action === 'revoked') {
      assert.equal(outcomes[0].code, 'extension_access_approval_required');
      await access.save(db, scope, descriptor, actor, {
        ...review, expectedRevision: 1, permissions: ['background.run'],
      });
    } else assert.equal(outcomes[0].state, 'disabled');
    assert.equal(attempts, 0);
    assert.deepEqual(await sup.startAll(), []);
    if (action === 'disabled') {
      await lifecycle.setEnabled(db, scope, descriptor, actor, true);
      assert.equal(sup.start(name), false);
    }
  }
});

test('desktop restarts preserve failed attempts, isolate the failed build and accept a correction', async t => {
  const {root} = setup(t);
  const name = 'shipping';
  const version = '1.2.3';
  const launches = [];
  const files = { 'src/index.js': 'first release' };
  async function boot(contents, allowExtract) {
    const sup = new ConnectorSupervisor({
      root, publicKey: PUBLIC_KEY, apiPort: () => 8080,
      spawnImpl: () => { launches.push(version); return fakeChild(); },
    });
    t.after(() => sup.stopAll());
    const manifest = signedManifest(name, version, contents);
    download(root, name, version, contents, manifest);
    let extractions = 0;
    sup.registerDesktop(name, {
      connectorVersion: version,
      connectorDigest: AssetUpdater.hash(AssetUpdater.signedPayload(manifest)),
      revoke() {},
      config: () => ({enabled: true, token: 'synthetic'}),
    });
    const read = sup._readDesktopBundle.bind(sup);
    sup._readDesktopBundle = (...args) => { extractions++; return read(...args); };
    await sup.startAll({extract: () => assert.fail('external extraction'), loadTree});
    assert.equal(extractions, allowExtract ? 1 : 0);
    return sup;
  }
  for (const first of [true, false]) {
    const sup = await boot(files, first);
    assert.equal(sup.desktopState(name, version), 'running');
    sup.connectors.get(name).child.emit('exit', 1);
    sup.stopAll();
  }
  // A pending ZIP from an interrupted setup can still be on disk when the
  // next launch cannot renew the desktop grant. Preserve both attempts.
  const offline = new ConnectorSupervisor({root, publicKey: PUBLIC_KEY, apiPort: () => 8080});
  t.after(() => offline.stopAll());
  offline.registerDesktop(name, null);
  const pending = download(root, name, version, files, signedManifest(name, version, files));
  const previous = offline._engine(name)._readBootState();
  assert.equal(previous.attempts, 2);
  assert.deepEqual(await offline.applyIncoming({extract: pending, loadTree}), {applied: []});
  assert.deepEqual(offline._engine(name)._readBootState(), previous);
  assert.equal(offline.start(name), false);
  offline.stopAll();
  const failed = await boot(files, false);
  assert.equal(failed._engine(name).activeVersion(), null);
  assert.equal(failed.desktopState(name, version), 'failed');
  failed.stopAll();
  const replay = await boot(files, false);
  assert.equal(replay.desktopState(name, version), 'failed');
  assert.equal(replay.restart(name), false);
  assert.equal(launches.length, 2);
  replay.stopAll();
  const repaired = await boot({'src/index.js': 'corrected release'}, true);
  assert.equal(repaired.desktopState(name, version), 'running');
  assert.equal(launches.length, 3);
  repaired.stopAll();
  // A delayed delivery of the old signed build must not replace the correction.
  const delayed = await boot(files, false);
  assert.equal(delayed.desktopState(name, version), 'failed');
  assert.equal(fs.readFileSync(path.join(delayed._engine(name).activeDir(), 'src/index.js'), 'utf8'), 'corrected release');
  assert.equal(launches.length, 3);
});

test('disabling a desktop connector during extraction leaves the current release intact', async t => {
  const {root, sup, spawned} = setup(t);
  t.after(() => sup.stopAll());
  const name = 'shipping';
  const files = {'src/index.js': 'good'};
  const initial = download(root, name, '1.0.0', files, signedManifest(name, '1.0.0', files));
  await sup.applyIncoming({extract: initial, loadTree});
  const next = signedManifest(name, '2.0.0', files);
  const extract = download(root, name, '2.0.0', files, next);
  let revoked = false;
  sup.registerDesktop(name, {
    connectorVersion: next.version,
    connectorDigest: AssetUpdater.hash(AssetUpdater.signedPayload(next)),
    revoke() { revoked = true; },
    config: () => ({enabled: true, token: 'synthetic'}),
  });
  const read = sup._readDesktopBundle.bind(sup);
  sup._readDesktopBundle = async (...args) => {
    const result = await read(...args);
    sup.registerDesktop(name, null);
    sup.stop(name);
    return result;
  };
  await sup.startAll({extract, loadTree});
  assert.equal(revoked, true);
  assert.equal(sup._engine(name).activeVersion(), '1.0.0');
  assert.equal(fs.existsSync(path.join(sup._engine(name).versionsDir, next.version)), false);
  assert.equal(spawned.length, 0);
});

test('a failed adoption cannot give an old connector the new desktop grant or stop other tools', async t => {
  const {root, sup, spawned} = setup(t);
  t.after(() => sup.stopAll());
  const files = {'src/index.js': 'demo'};
  for (const name of ['example', 'other']) {
    const extract = download(root, name, '1.0.0', files, signedManifest(name, '1.0.0', files));
    await sup.applyIncoming({extract, loadTree});
  }
  enable(root, 'other');
  let reads = 0;
  sup.registerDesktop('example', {
    connectorVersion: '2.0.0',
    connectorDigest: AssetUpdater.hash(AssetUpdater.signedPayload(signedManifest('example', '2.0.0', files))),
    revoke() {},
    config() { reads++; return {enabled: true, token: 'synthetic'}; },
  });
  download(root, 'example', '2.0.0', files, signedManifest('example', '2.0.0', files));
  fs.writeFileSync(path.join(root, 'incoming', 'example', '2.0.0', 'bundle.zip'), 'interrupted');
  await sup.startAll({extract: () => assert.fail('external extraction'), loadTree});
  assert.equal(reads, 0);
  assert.equal(spawned.length, 1);
  assert.equal(sup.desktopState('example', '2.0.0'), 'version-mismatch');
  const extract = download(root, 'example', '2.0.0', files, signedManifest('example', '2.0.0', files));
  await sup.startAll({extract, loadTree});
  assert.equal(spawned.length, 2);
  assert.equal(sup.desktopState('example', '2.0.0'), 'running');
  // Two failed starts cause the next attempt to restore the earlier version.
  for (let i = 0; i < 2; i++) {
    spawned.at(-1).child.emit('exit', 1);
    clearTimeout(sup.connectors.get('example').restartTimer);
    assert.equal(sup.start('example'), i === 0);
  }
  assert.equal(spawned.length, 3);
  assert.equal(sup._engine('example').activeVersion(), '1.0.0');
  assert.equal(sup.desktopState('example', '2.0.0'), 'failed');
  assert.equal(sup.restart('example'), false);
  assert.equal(spawned.length, 3);
});

test('desktop process report follows the launched version, grant and restart state', async t => {
  const {root,sup,spawned}=setup(t);
  t.after(()=>sup.stopAll());
  const name='example', version='1.0.0';
  const files={'src/index.js':'demo'};
  const extract=download(root,name,version,files,signedManifest(name,version,files));
  let reads=0;
  const grant=()=>({revoke(){},config(){reads++;return {enabled:true,token:'posnic_demo',settings:{}};}});
  assert.equal(sup.desktopState(name,version),'setup-required');
  sup.registerDesktop(name,grant());
  await sup.startAll({extract,loadTree});
  const before=reads;
  assert.equal(sup.desktopState(name,version),'running');
  assert.equal(sup.desktopState(name,'2.0.0'),'version-mismatch');
  assert.equal(reads,before);
  spawned[0].child.emit('exit',1);
  assert.equal(sup.desktopState(name,version),'restarting');
  sup.restart(name);
  assert.equal(sup.desktopState(name,version),'running');
  sup.registerDesktop(name,grant());
  assert.equal(sup.desktopState(name,version),'setup-required');
  sup.stop(name);
  assert.equal(sup.desktopState(name,version),'stopped');
});

test('dedicated connector trust accepts its signer without changing asset trust', async (t) => {
  const dedicated = crypto.generateKeyPairSync('ed25519');
  const connectorPublicKey = dedicated.publicKey.export({ type: 'spki', format: 'pem' });
  const { root, sup } = setup(t, { connectorPublicKey });
  const files = { 'src/index.js': 'connector code' };
  const manifest = signedManifest('example', '1.0.0', files, dedicated.privateKey);
  const extract = download(root, 'example', '1.0.0', files, manifest);
  const result = await sup.applyIncoming({ extract, loadTree });
  assert.equal(result.applied.length, 1);
  const assets = new AssetUpdater({ root: path.join(root, 'assets'), publicKey: PUBLIC_KEY });
  assert.equal(assets.verifyManifest(manifest).ok, false);
  assert.equal(AssetUpdater.prototype.verifyManifest.call({ publicKey: connectorPublicKey }, manifest).ok, true);
  assert.equal(AssetUpdater.prototype.verifyManifest.call({ publicKey: PUBLIC_KEY }, manifest).ok, false);
  assert.equal(sup._engine('example').verifyManifest(signedManifest('example', '2.0.0', files)).ok, true);
  const unknown = crypto.generateKeyPairSync('ed25519');
  assert.equal(sup._engine('example').verifyManifest(signedManifest('example', '3.0.0', files, unknown.privateKey)).ok, false);
});

test('dedicated connector key works without a legacy asset key and still checks identity', async (t) => {
  const { root, sup } = setup(t, { publicKey: null, connectorPublicKey: PUBLIC_KEY });
  const files = { 'src/index.js': 'connector code' };
  const extract = download(root, 'example', '1.0.0', files, signedManifest('another', '1.0.0', files));
  const result = await sup.applyIncoming({ extract, loadTree });
  assert.equal(result.applied.length, 0);
  assert.equal(sup._engine('example').verifyManifest(signedManifest('example', '1.0.0', files)).ok, true);
});

test('an extension cannot reserve an independent connector or replace its signed build', async t => {
  const { prepare } = require('../src/extension-desktop-connector');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-independent-'));
  t.after(() => fs.rmSync(profile, {recursive: true, force: true}));
  const root = path.join(profile, 'connector-runtime');
  fs.mkdirSync(root);
  const name = 'shipping', version = '1.0.0';
  const sup = new ConnectorSupervisor({ root, publicKey: PUBLIC_KEY, apiPort: () => 8888, spawnImpl: fakeChild });
  t.after(() => sup.stopAll());
  enable(root, name, { settings: { session: 'existing' } });
  const config = path.join(root, name + '.config.json');
  const original = fs.readFileSync(config);
  const descriptor = { id: 'example.shipping', desktopConnector: { name, version: '2.0.0' } };
  const files = { 'src/index.js': 'original connector' };
  const extract = download(root, name, version, files, signedManifest(name, version, files));
  let installed = false, calls = 0;
  const options = {
    profile, descriptors: [descriptor],
    db: {collection: () => ({find: () => ({toArray: async () => installed ? [{}] : []})})},
    register: (key, grant) => sup.registerDesktop(key, grant),
    fetcher: async () => { calls++; throw Error('unexpected setup'); },
  };
  assert.deepEqual(await prepare(options), []);
  assert.deepEqual(await sup.startAll({extract, loadTree}), [name]);
  const child = sup.connectors.get(name).child;
  installed = true;
  assert.deepEqual(await prepare(options), [{
    id: descriptor.id, state: 'setup-required', code: 'extension_desktop_name_conflict',
  }]);
  assert.equal(calls, 0);
  assert.equal(sup.connectors.get(name).child, child);
  assert.deepEqual(fs.readFileSync(config), original);
  assert.equal(sup.restart(name), true);
  assert.equal(sup._engine(name).activeVersion(), version);
  sup.stop(name);
  enable(root, name, { managedBy: 'extension' });
  assert.equal(sup.start(name), false);
});

test('a genuine signed bundle is adopted and runs with the local API as its whole world', async (t) => {
  const { root, sup, spawned } = setup(t);
  const files = { 'src/index.js': 'connector code' };
  const extract = download(root, 'whatsapp', '1.0.0', files, signedManifest('whatsapp', '1.0.0', files));
  enable(root, 'whatsapp', { settings: { session: 'shop' } });

  const started = await sup.startAll({ extract, loadTree });
  assert.deepStrictEqual(started, ['whatsapp']);
  assert.strictEqual(spawned.length, 1);
  const env = spawned[0].opts.env;
  assert.strictEqual(env.LOCAL_API_URL, 'http://127.0.0.1:5555');
  assert.strictEqual(env.CONNECTOR_TOKEN, 'posnic_test_token');
  assert.strictEqual(env.CONNECTOR_NAME, 'whatsapp');
  assert.strictEqual(env.POSNIC_CONNECTOR_VERSION, '1.0.0');
  assert.strictEqual(env.MONGO_URI, undefined, 'no database access');
  assert.strictEqual(env.LOCAL_URI, undefined, 'no database access');
  sup.stopAll();
});

test('a bundle signed by the wrong key never becomes runnable', async (t) => {
  const { root, sup, spawned } = setup(t);
  const wrong = crypto.generateKeyPairSync('ed25519');
  const files = { 'src/index.js': 'evil' };
  const extract = download(
    root, 'whatsapp', '1.0.1', files,
    signedManifest('whatsapp', '1.0.1', files, wrong.privateKey)
  );
  enable(root, 'whatsapp');

  const started = await sup.startAll({ extract, loadTree });
  assert.deepStrictEqual(started, []);
  assert.strictEqual(spawned.length, 0);
  assert.strictEqual(fs.existsSync(path.join(root, 'incoming', 'whatsapp', '1.0.1')), false,
    'refused download consumed, not retried forever');
});

test('a genuine bundle for one connector cannot install as another (kind binds the name)', async (t) => {
  const { root, sup, spawned } = setup(t);
  const files = { 'src/index.js': 'whatsapp code' };
  // Signed - genuinely - as whatsapp, but planted under shopify.
  const extract = download(root, 'shopify', '1.0.0', files, signedManifest('whatsapp', '1.0.0', files));
  enable(root, 'shopify');

  const started = await sup.startAll({ extract, loadTree });
  assert.deepStrictEqual(started, []);
  assert.strictEqual(spawned.length, 0);
});

test('without a public key the runtime refuses everything', async (t) => {
  const { root, sup } = setup(t, { publicKey: null });
  const files = { 'src/index.js': 'x' };
  const extract = download(root, 'whatsapp', '1.0.0', files, signedManifest('whatsapp', '1.0.0', files));
  enable(root, 'whatsapp');
  const r = await sup.applyIncoming({ extract, loadTree });
  assert.strictEqual(r.reason, 'no-key');
  assert.deepStrictEqual(r.applied, []);
});

test('installed but not enabled does not run - no config, no start', async (t) => {
  const { root, sup, spawned } = setup(t);
  const files = { 'src/index.js': 'x' };
  const extract = download(root, 'whatsapp', '1.0.0', files, signedManifest('whatsapp', '1.0.0', files));

  const started = await sup.startAll({ extract, loadTree });
  assert.deepStrictEqual(started, []);
  assert.strictEqual(spawned.length, 0);
  const st = sup.status().find((s) => s.name === 'whatsapp');
  assert.strictEqual(st.installed, true);
  assert.strictEqual(st.enabled, false);
});

test('a PROVEN connector that keeps dying is parked as crashloop, never uninstalled', async (t) => {
  const { root, sup, spawned } = setup(t);
  const files = { 'src/index.js': 'dies at once' };
  const extract = download(root, 'whatsapp', '1.0.0', files, signedManifest('whatsapp', '1.0.0', files));
  enable(root, 'whatsapp');
  await sup.applyIncoming({ extract, loadTree });
  // This version has run healthy before - its crashes are operational, so
  // the boot gate stays out of it and containment is the breaker's job.
  sup._engine('whatsapp').markHealthy();

  // Each start succeeds, then the child dies; the supervisor schedules a
  // retry we simulate by calling start again after pushing the exit.
  for (let i = 0; i < CRASH_LIMIT; i++) {
    assert.strictEqual(sup.start('whatsapp'), true, 'attempt ' + i + ' spawns');
    const { child } = spawned[spawned.length - 1];
    child.emit('exit', 1);
    // cancel the pending scheduled restart; the loop drives retries itself
    sup.connectors.get('whatsapp').state = 'restarting';
    clearTimeout(sup.connectors.get('whatsapp').restartTimer);
  }
  assert.strictEqual(sup.start('whatsapp'), false, 'parked after the limit');
  const st = sup.status().find((s) => s.name === 'whatsapp');
  assert.strictEqual(st.state, 'crashloop');
  assert.strictEqual(st.installed, true, 'parked, not uninstalled');

  // A deliberate restart clears the history and tries again.
  assert.strictEqual(sup.restart('whatsapp'), true);
  sup.stopAll();
});

test('an UNPROVEN update that cannot stay up reverts to the safe floor: not installed', async (t) => {
  const { root, sup, spawned } = setup(t);
  const files = { 'src/index.js': 'never boots' };
  const extract = download(root, 'whatsapp', '1.0.0', files, signedManifest('whatsapp', '1.0.0', files));
  enable(root, 'whatsapp');
  await sup.applyIncoming({ extract, loadTree });

  // Two spawns of a version that never reaches healthy burn its attempts...
  for (let i = 0; i < 2; i++) {
    assert.strictEqual(sup.start('whatsapp'), true, 'attempt ' + i + ' spawns');
    spawned[spawned.length - 1].child.emit('exit', 1);
    sup.connectors.get('whatsapp').state = 'restarting';
    clearTimeout(sup.connectors.get('whatsapp').restartTimer);
  }
  // ...and the third start reverts it out of existence rather than looping.
  assert.strictEqual(sup.start('whatsapp'), false);
  const st = sup.status().find((s) => s.name === 'whatsapp');
  assert.strictEqual(st.state, 'not-installed');
  assert.strictEqual(st.installed, false);
});

test('a hostile incoming name is discarded before any path is built from it', async (t) => {
  const { root, sup } = setup(t);
  fs.mkdirSync(path.join(root, 'incoming', 'UPPER..case'), { recursive: true });
  const r = await sup.applyIncoming({ extract: async () => {}, loadTree });
  assert.deepStrictEqual(r.applied, []);
  assert.strictEqual(fs.existsSync(path.join(root, 'incoming', 'UPPER..case')), false);
});

test('dark ship: empty root means inert - nothing listed, nothing started, nothing thrown', async (t) => {
  const { sup, spawned } = setup(t);
  const started = await sup.startAll({});
  assert.deepStrictEqual(started, []);
  assert.deepStrictEqual(sup.status(), []);
  assert.strictEqual(spawned.length, 0);
});

test('a spawn that throws parks the connector instead of crashing the till', async (t) => {
  const { root, sup } = setup(t, {
    spawnImpl: () => { throw new Error('EACCES'); },
  });
  const files = { 'src/index.js': 'x' };
  const extract = download(root, 'whatsapp', '1.0.0', files, signedManifest('whatsapp', '1.0.0', files));
  enable(root, 'whatsapp');
  await sup.applyIncoming({ extract, loadTree });

  assert.strictEqual(sup.start('whatsapp'), false);
  const st = sup.status().find((s) => s.name === 'whatsapp');
  assert.strictEqual(st.state, 'broken');
});

test('an interrupted extension delivery cannot become an independent connector after restart', async t => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'connector-handoff-'));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const { stage } = require('../src/extension-desktop-connector');
  const { zip } = require('./helpers/extension-zip.cjs');
  const root = path.join(profile, 'connector-runtime');
  const name = 'shipping', version = '1.0.0';
  const dependency = { name, version, archive:'desktop/connector.zip', manifest:'desktop/connector.json' };
  const files = { 'src/index.js':'module.exports = {};' };
  const manifest = signedManifest(name, version, files);
  const archive = zip([{ name:'src/index.js', body:Buffer.from(files['src/index.js']) }]);
  const deliver = () => stage({ profile, dependency, archive, manifest, publicKey: PUBLIC_KEY });
  const sup = new ConnectorSupervisor({ root, publicKey: PUBLIC_KEY, spawnImpl: () => fakeChild() });
  t.after(() => sup.stopAll());
  let calls = 0;
  deliver();
  assert.deepEqual(await sup.applyIncoming({ extract: () => { calls++; }, loadTree }), { applied: [] });
  assert.equal(calls, 0);
  assert.equal(sup._engine(name).activeVersion(), null);
  const { digest } = deliver();
  sup.registerDesktop(name, { connectorVersion:version, connectorDigest:digest,
    config: () => ({ enabled:true, token:'synthetic' }), revoke() {} });
  assert.deepEqual(await sup.startAll(), [name]);
  assert.equal(sup._engine(name).activeVersion(), version);
  assert.equal(fs.readFileSync(path.join(sup._engine(name).activeDir(), 'src/index.js'), 'utf8'),
    files['src/index.js']);
});

test('a managed connector is held until its original child exits, even after a failed stop', async t => {
  const { root, sup, spawned } = setup(t);
  const name = 'shipping', version = '1.0.0';
  const files = { 'src/index.js': 'fixture' };
  const extract = download(root, name, version, files, signedManifest(name, version, files));
  let revoke;
  const grant = {
    config: () => ({ enabled: true, token: 'synthetic' }),
    onRevoke(stop) { revoke = stop; },
    revoke() { revoke(); },
  };
  sup.registerDesktop(name, grant);
  assert.deepEqual(await sup.startAll({ extract, loadTree }), [name]);
  const child = spawned[0].child;
  child.pid = 123;
  let attempts = 0;
  child.kill = () => { attempts++; return true; };
  grant.revoke();
  const stopping = sup.stop(name);
  assert.equal(sup.status()[0].state, 'stopping');
  assert.equal(sup.desktopState(name, version), 'unknown');
  assert.equal(sup.start(name), false);
  assert.equal(sup.restart(name), false);
  assert.equal(attempts, 1);
  child.emit('error', new Error('synthetic child error'));
  assert.equal(await stopping, false);
  assert.equal(sup.desktopState(name, version), 'failed');
  assert.equal(sup.connectors.get(name).child, child);
  child.kill = () => { throw Error('refused'); };
  assert.equal(await sup.stop(name), false);
  child.kill = () => false;
  assert.equal(await sup.stop(name), false);
  assert.equal(sup.status()[0].state, 'stop-failed');
  child.kill = () => true;
  await assert.rejects(sup.stopAll(), /shutdown unconfirmed/);
  assert.equal(sup.connectors.get(name).child, child);
  assert.equal(sup.status()[0].state, 'stop-failed');
  child.emit('exit', 0);
  assert.equal(sup.status()[0].state, 'stopped');
  assert.equal(sup.connectors.get(name).child, null);
  assert.equal(sup.connectors.get(name).restarts.length, 0);
  assert.equal(spawned.length, 1);
  await sup.stopAll();
});

test('retry stop waits for exit before a managed replacement can start', async t => {
  const { root, sup, spawned } = setup(t);
  t.after(() => sup.stopAll());
  const name = 'shipping', version = '1.0.0';
  const files = { 'src/index.js': 'fixture' };
  const extract = download(root, name, version, files, signedManifest(name, version, files));
  const grant = () => ({ config: () => ({ enabled: true, token: 'synthetic' }), revoke() {} });
  sup.registerDesktop(name, grant());
  await sup.startAll({ extract, loadTree });
  const child = spawned[0].child;
  child.kill = () => false;
  assert.equal(await sup.stop(name), false);
  sup.registerDesktop(name, grant());
  assert.equal(sup.start(name), false);
  assert.equal(spawned.length, 1);
  child.kill = () => true;
  const retry = sup.stop(name);
  assert.equal(sup.start(name), false);
  child.emit('exit', 0);
  assert.equal(await retry, true);
  assert.equal(sup.start(name), true);
  assert.equal(spawned.length, 2);
  child.emit('error', new Error('late event'));
  assert.equal(sup.desktopState(name, version), 'running');
});
