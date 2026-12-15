'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { createRouter } = require('../src/routes/extensions.routes');
let mongo, client, db, server, url;
const license = new ObjectId(),
  branchId = new ObjectId(),
  userId = new ObjectId();
const descriptor = {
  id: 'posnic.example',
  version: '1.0.0',
  packageDigest: 'a'.repeat(64),
  displayName: 'Example extension',
  view: { html: '<main>Example</main>', css: '', script: '' },
  initialState: { records: [] },
  commands: { create: ['write'] },
  plan: async ({ actor, operationId }) => ({
    state: { actorId: actor.userId },
    effects: [],
    result: { recordId: operationId },
  }),
};
before(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  client = await MongoClient.connect(mongo.getUri());
  db = client.db('extension_routes');
  await db
    .collection('branches')
    .insertOne({ _id: branchId, license, currency: 'GBP', time_zone: 'Europe/London' });
  await db.collection('extension_installations').insertOne({
    license,
    branch_id: branchId,
    extensionId: descriptor.id,
    packageDigest: descriptor.packageDigest,
    enabled: true,
  });
  const app = express();
  app.use(express.json());
  app.use(
    '/api/extensions/v1',
    createRouter({
      registry: {
        get: (id) => (id === descriptor.id ? descriptor : null),
        list: () => [descriptor, { ...descriptor, id: 'posnic.disabled' }],
        capabilities: ['namespace.commands.v1'],
      },
      authenticate: (req, res, next) => {
        if (!['Bearer owner', 'Bearer reader', 'Bearer key'].includes(req.get('Authorization')))
          return res.sendStatus(401);
        req.db = db;
        req.tenantContext = { licenseId: license, branchId };
        req.isApiKey = req.get('Authorization') === 'Bearer key';
        req.user = {
          _id: userId,
          usertype: req.get('Authorization') === 'Bearer owner' ? 'owner' : 'cashier',
          access: { extensions: { read: true } },
        };
        next();
      },
    })
  );
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  url = `http://127.0.0.1:${server.address().port}/api/extensions/v1/posnic.example`;
});
after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  await client?.close();
  await mongo?.stop();
});
const request = (path, { token = 'owner', body, key = 'request-operation-001' } = {}) =>
  fetch(url + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
test('published update endpoints require manager sessions and the current shop installation', async () => {
  const endpoint=url.replace('/posnic.example','/installation/updates');
  const send=(token,body)=>fetch(endpoint,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  assert.equal((await send('reader')).status,403);
  assert.equal((await send('key',{id:descriptor.id})).status,403);
  assert.equal((await send('owner',{id:{$ne:null}})).status,422);
  assert.equal((await send('owner',{id:'posnic.disabled'})).status,403);
  const disabledRow = await db.collection('extension_namespaces').insertOne({license,branch_id:branchId,extensionId:descriptor.id,lifecycle:{enabled:false}});
  assert.equal((await send('owner',{id:descriptor.id})).status,409);
  await db.collection('extension_namespaces').deleteOne({_id:disabledRow.insertedId});
  const service=require('../src/services/extension-updates'),original=service.check;
  try {
    service.check=async registry=>registry.list().map(item=>({id:item.id}));
    const response=await send('owner');assert.equal(response.status,200);
    assert.deepEqual((await response.json()).updates,[{id:descriptor.id}]);
  }finally{service.check=original;}
});

test('registered package, shop enablement and staff session are all required', async () => {
  assert.equal((await request('/capabilities', { token: 'none' })).status, 401);
  assert.equal((await request('/capabilities', { token: 'key' })).status, 403);
  const capabilities = await request('/capabilities');
  assert.equal(capabilities.status, 200);
  assert.equal(capabilities.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await capabilities.json()).capabilities, ['namespace.commands.v1']);
  await db
    .collection('extension_installations')
    .updateOne({ extensionId: descriptor.id }, { $set: { enabled: false } });
  assert.equal((await request('/state')).status, 403);
  await db
    .collection('extension_installations')
    .updateOne({ extensionId: descriptor.id }, { $set: { enabled: true } });
});
test('browser cannot invent write permission, actor, company or branch', async () => {
  const installation = url.replace('/posnic.example', '/installation');
  assert.equal(
    (await fetch(installation + '/status', { headers: { Authorization: 'Bearer reader' } })).status,
    403
  );
  assert.equal(
    (
      await fetch(installation + '/stage', {
        method: 'POST',
        headers: { Authorization: 'Bearer reader', 'Content-Type': 'application/octet-stream' },
        body: 'not a package',
      })
    ).status,
    403
  );
  const body = {
    expectedRevision: 0,
    command: { type: 'create' },
    actor: { userId: String(new ObjectId()), permissions: ['write', 'manage'] },
    license: String(new ObjectId()),
    branchId: String(new ObjectId()),
  };
  assert.equal((await request('/commands', { token: 'reader', body })).status, 403);
  const response = await request('/commands', { body });
  assert.equal(response.status, 200);
  const state = await (await request('/state')).json();
  assert.equal(state.state.actorId, String(userId));
  assert.equal(state.revision, 1);
  const documents = await db.collection('extension_namespaces').find().toArray();
  assert.equal(documents.length, 1);
  assert.equal(String(documents[0].license), String(license));
  assert.equal(String(documents[0].branch_id), String(branchId));
});

test('signed view and catalogue retain staff, installation and branch boundaries', async () => {
  const list = await fetch(url.replace('/posnic.example', ''), {
    headers: { Authorization: 'Bearer reader' },
  });
  assert.deepEqual((await list.json()).extensions, [
    { id: descriptor.id, displayName: descriptor.displayName, version: descriptor.version, enabled: true, installed: true, salesWorkspace: null, printProfiles: [] },
  ]);
  assert.equal((await request('/view', { token: 'key' })).status, 403);
  const view = await (await request('/view', { token: 'reader' })).json();
  assert.deepEqual(view.view, descriptor.view);
  assert.equal(view.displayName, descriptor.displayName);
  const caps = await (await request('/capabilities', { token: 'reader' })).json();
  assert.deepEqual(caps.actor, { userId: String(userId), permissions: ['read'] });
  const item = {
    license,
    branch_id: branchId,
    name: 'Candle [small]',
    barcode_id: 'SKU-001',
    track_inventory: true,
    item_status: 'regular',
    available_quantity: 3,
    unit: 'each',
    selling_price: 1,
    tax: 0,
  };
  await db
    .collection('items')
    .insertMany([
      { ...item },
      { ...item, branch_id: new ObjectId() },
      { ...item, license: new ObjectId() },
      { ...item, name: 'Candle large' },
      { ...item, selling_price: 0 },
    ]);
  const page = await (await request('/catalogue?q=%5Bsmall%5D')).json();
  assert.equal(page.products.length, 1);
  assert.equal(page.products[0].description, 'Candle [small]');
  assert.equal(page.products[0].stockMilli, 3000);
  assert.equal(page.products[0].priceMinor, 100);
  assert.equal(page.products[0].pricing, undefined);
  assert.equal(page.unavailableCount, 1);
  assert.equal(page.next, null);
  assert.equal((await request('/catalogue?q[$ne]=x')).status, 422);
  assert.equal((await request('/catalogue?after=not-an-id')).status, 422);
  assert.equal((await request('/catalogue', { token: 'key' })).status, 403);
  await db.collection('items').insertMany(
    Array.from({ length: 55 }, (_, index) => ({
      ...item,
      name: 'Page ' + index,
    }))
  );
  const first = await (await request('/catalogue?q=Page')).json();
  const second = await (await request('/catalogue?q=Page&after=' + first.next)).json();
  assert.equal(first.products.length, 50);
  assert.equal(second.products.length, 5);
  assert.equal(second.next, null);
  assert.equal(new Set([...first.products, ...second.products].map((p) => p.id)).size, 55);
});

test('only managers change lifecycle and disabled packages are hidden from staff but retained for managers', async () => {
  assert.equal((await request('/enabled', { token: 'reader', body: { enabled: false } })).status, 403);
  assert.equal((await request('/enabled', { token: 'key', body: { enabled: false } })).status, 403);
  assert.equal((await request('/enabled', { body: { enabled: 'false' } })).status, 422);
  assert.equal((await request('/enabled', { body: { enabled: false } })).status, 200);
  assert.equal((await request('/lifecycle-history', { token: 'reader' })).status, 403);
  assert.equal((await request('/lifecycle-history', { token: 'key' })).status, 403);
  assert.equal((await request('/lifecycle-history?before=bad')).status, 422);
  const history = await request('/lifecycle-history');
  assert.equal(history.status, 200);
  assert.equal((await history.json()).events[0].action, 'disabled');
  assert.equal((await request('/state')).status, 403);
  assert.equal((await request('/commands', { body: { expectedRevision: 0, command: { type: 'create' } } })).status, 403);
  const listing = async token => (await (await fetch(url.replace('/posnic.example', ''), {
    headers: { Authorization: `Bearer ${token}` },
  })).json()).extensions;
  assert.deepEqual(await listing('reader'), []);
  assert.equal((await listing('owner'))[0].enabled, false);
  assert.equal((await request('/enabled', { body: { enabled: true } })).status, 200);
  assert.equal((await request('/state')).status, 200);
  assert.equal((await listing('reader'))[0].enabled, true);
  assert.equal((await request('/installed', { token: 'reader', body: { installed: false, retainData: true } })).status, 403);
  assert.equal((await request('/installed', { body: { installed: false } })).status, 422);
  assert.equal((await request('/installed', { body: { installed: false, retainData: true } })).status, 200);
  assert.deepEqual(await listing('reader'), []);
  assert.equal((await listing('owner'))[0].installed, false);
  assert.equal((await request('/enabled', { body: { enabled: true } })).status, 403);
  assert.equal((await request('/state')).status, 403);
  assert.equal((await request('/installed', { body: { installed: true, retainData: true } })).status, 200);
  assert.equal((await request('/state')).status, 403);
  assert.equal((await request('/enabled', { body: { enabled: true } })).status, 200);
  assert.equal((await request('/state')).status, 200);
});

test('only managers see unavailable approvals from their own shop', async () => {
  const collection = db.collection('extension_installations');
  const row = { license, branch_id: branchId, enabled: true, extensionId: 'posnic.missing',
    version: '1.0.0', packageDigest: 'b'.repeat(64) };
  const { insertedIds } = await collection.insertMany([row,
    { ...row, branch_id: new ObjectId(), extensionId: 'posnic.other' }]);
  try {
    const list = async (token) => (await fetch(url.replace('/posnic.example', ''), {
      headers: { Authorization: 'Bearer ' + token },
    })).json();
    assert.deepEqual((await list('owner')).unavailable, [{ id: row.extensionId, version: row.version }]);
    assert.equal((await list('reader')).unavailable, undefined);
  } finally {
    await collection.deleteMany({ _id: { $in: Object.values(insertedIds) } });
  }
});

test('desktop upgrade reloads the same signed extension and retains each branch state', async (t) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const { AssetUpdater } = require('../../src/asset-updater');
  const { initializeInstalledExtensions } = require('../src/services/extension-package-loader');
  const runtime = require('../src/services/extension-runtime');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'posnic-upgrade-'));
  const store = client.db('upgrade_test');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const id = 'posnic.sample', version = '1.2.3-rc.4';
  const directory = path.join(root, id);
  const target = path.join(directory, 'versions', version);
  const current = path.join(directory, 'current');
  const journal = path.join(directory, 'activation.pending.json');
  fs.mkdirSync(target, { recursive: true });
  t.after(() => {
    runtime.clear();
    assert.equal(path.dirname(root), path.resolve(require('node:os').tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const files = {
    'extension.json': JSON.stringify({ id, version, manifestVersion: 1, apiVersion: 1,
      requiredCapabilities: ['namespace.commands.v1'], entrypoint: 'worker.cjs',
      initialState: 'state.json', commands: { add: ['write'] },
      ui: { html: 'page.html', css: 'page.css', script: 'page.js' } }),
    'worker.cjs': 'module.exports = {};', 'state.json': '{}',
    'page.html': '<main>Sample</main>', 'page.css': 'main {}', 'page.js': 'void 0;',
  };
  const manifest = { kind: 'extension:' + id, version, files: [] };
  for (const [name, value] of Object.entries(files)) {
    fs.writeFileSync(path.join(target, name), value);
    manifest.files.push({ path: name, sha256: AssetUpdater.hash(Buffer.from(value)) });
  }
  manifest.signature = crypto.sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), privateKey).toString('base64');
  fs.writeFileSync(path.join(target, 'manifest.json'), JSON.stringify(manifest));
  const boot = async (expected) => {
    runtime.clear();
    const result = await initializeInstalledExtensions({ db: store, root, publicKey });
    try {
      assert.deepEqual(result.loaded, expected ? [id] : [], JSON.stringify(result.failures));
      if (expected) assert.equal(runtime.get(id).view.html, files['page.html']);
      assert.equal(fs.existsSync(current), expected);
    } finally {
      await result.release();
    }
  };
  await boot(false); // staging alone grants nothing
  const other = new ObjectId();
  await store.collection('branches').insertMany([{ _id: branchId, license }, { _id: other, license }]);
  require('../src/services/extension-install-queue').queue({
    root, publicKey, id, version, scope: { license, branchId },
  });
  const closing = await require('../src/services/extension-runtime-lock').acquireRuntimeLock(root);
  setTimeout(() => closing.release(), 60);
  await boot(true);
  const approvals = store.collection('extension_installations');
  const approval = await approvals.findOne({ extensionId: id });
  await approvals.insertOne({ ...approval, _id: 'other', branch_id: other });
  const states = store.collection('extension_namespaces');
  await states.insertMany([branchId, other].map((branch, index) => ({
    license, branch_id: branch, extensionId: id, revision: 8,
    lifecycle: { enabled: index === 0 }, data: { copies: index + 1 },
  })));
  const before = await states.find().toArray();
  const old = await require('../src/services/extension-runtime-lock').acquireRuntimeLock(root);
  setTimeout(() => old.release(), 60);
  await boot(true);
  fs.unlinkSync(current);
  await boot(true);
  assert.equal(fs.readFileSync(current, 'utf8').trim(), version);
  await boot(true);
  fs.unlinkSync(current);
  await approvals.updateOne({ _id: 'other' }, { $set: { version: '2.0.0' } });
  await boot(false);
  await approvals.updateMany({}, { $set: { version, packageDigest: '0'.repeat(64) } });
  await boot(false);
  await approvals.updateMany({}, { $set: { packageDigest: approval.packageDigest } });
  fs.writeFileSync(journal, '{}');
  await boot(false);
  fs.unlinkSync(journal);
  fs.appendFileSync(path.join(target, 'worker.cjs'), '// changed');
  await boot(false);
  assert.deepEqual(await states.find().toArray(), before);
});
