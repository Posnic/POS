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
  const previous = process.env.POSNIC_EXTENSIONS_GITHUB_CLIENT_ID;
  process.env.POSNIC_EXTENSIONS_GITHUB_CLIENT_ID = 'Iv' + '1'.repeat(18);
  const app = express();
  app.use(express.json());
  app.use(
    '/api/extensions/v1',
    createRouter({
      operator: { revalidateOperator: async req => req.user },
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
  if (previous === undefined) delete process.env.POSNIC_EXTENSIONS_GITHUB_CLIENT_ID;
  else process.env.POSNIC_EXTENSIONS_GITHUB_CLIENT_ID = previous;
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
test('connector route warns of an uncertain delivery without returning private diagnostics', async t => {
  const service = require('../src/services/extension-connector');
  let writes = 0;
  t.mock.method(service, 'requestConnector', async () => {
    writes++;
    throw Object.assign(Error('Synthetic private connector diagnostic'), {
      code: 'extension_connector_unavailable', status: 503, outcomeUnknown: true,
    });
  });
  const result = await request('/connector', { body: { operation: 'delivery.book', payload: {} } });
  const data = await result.json();
  assert.equal(result.status, 503, JSON.stringify(data));
  assert.equal(data.error.code, 'extension_connector_unavailable');
  assert.equal(data.error.outcomeUnknown, true);
  assert.match(data.error.message, /check its status/i);
  assert.doesNotMatch(JSON.stringify(data), /private connector diagnostic/i);
  assert.equal(writes, 1);
});

test('damaged queue is distinct from missing setup and does not prevent a branch emergency stop', async (t) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'queue-recovery-'));
  const file = path.join(root, '.activation-request.json');
  const installation = url.replace('/posnic.example', '/installation');
  const headers = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
  const filter = { license, branch_id: branchId, extensionId: 'example.broken' };
  const data = { note: 'retain this branch' };
  const keys = ['POSNIC_EXTENSIONS_ROOT', 'POSNIC_EXTENSIONS_PUBLIC_KEY', 'POSNIC_EXTENSIONS_PUBLIC_KEY_FILE'];
  const previous = keys.map((key) => process.env[key]);
  t.after(async () => {
    keys.forEach((key, i) => {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    });
    fs.rmSync(root, { recursive: true, force: true });
    await db.collection('extension_installations').deleteOne(filter);
    await db.collection('extension_namespaces').deleteOne(filter);
  });
  const status = async () => (await fetch(installation + '/status', { headers })).json();
  keys.forEach((key) => delete process.env[key]);
  assert.equal((await status()).available, false);
  process.env.POSNIC_EXTENSIONS_ROOT = root;
  process.env.POSNIC_EXTENSIONS_PUBLIC_KEY_FILE = path.join(root, 'missing.pub');
  assert.equal((await status()).unavailableReason, 'configuration');
  process.env.POSNIC_EXTENSIONS_PUBLIC_KEY = require('node:crypto')
    .generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  assert.equal((await status()).available, true);
  for (const content of ['null', '{}', '{"id":"other.private",']) {
    fs.writeFileSync(file, content);
    const response = await status();
    assert.equal(response.available, false);
    assert.equal(response.unavailableReason, 'queue');
    assert.equal(response.pending, null);
    assert.doesNotMatch(JSON.stringify(response), /other.private|missing.pub|queue-recovery-/);
    assert.equal(fs.readFileSync(file, 'utf8'), content);
  }
  await db.collection('extension_installations').insertOne({
    ...filter, version: '1.0.0', packageDigest: 'd'.repeat(64), enabled: true,
  });
  const namespaceId = require('node:crypto').createHash('sha256')
    .update([license, branchId, filter.extensionId].join(':')).digest('hex');
  await db.collection('extension_namespaces').insertOne({ _id: namespaceId, ...filter, data, revision: 1 });
  const stopped = await fetch(installation + '/recovery', {
    method: 'POST', headers, body: JSON.stringify({ id: filter.extensionId, action: 'disable' }),
  });
  assert.equal(stopped.status, 200);
  const row = await db.collection('extension_namespaces').findOne(filter);
  assert.equal(row.lifecycle.enabled, false);
  assert.deepEqual(row.data, data);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"id":"other.private",');
});

test('only managers see the current branch policy and required packages retain emergency protection', async t => {
  const collection = db.collection('extension_device_assignments');
  const row = {
    license, branch_id: branchId, extensionId: descriptor.id, mode: 'required',
    version: '1.0.1', state: 'unavailable', packageDigest: 'e'.repeat(64),
    releaseId: 'f'.repeat(64), accessReview: { private: true },
  };
  const { insertedIds } = await collection.insertMany([
    row, { ...row, branch_id: new ObjectId(), mode: 'optional', ownerAssigned: true },
    { ...row, license: new ObjectId(), version: '2.0.0' },
  ]);
  t.after(() => collection.deleteMany({ _id: { $in: Object.values(insertedIds) } }));
  const list = async token => {
    const response = await fetch(url.replace('/posnic.example', ''), {
      headers: { Authorization: 'Bearer ' + token },
    });
    assert.equal(response.status, 200);
    return (await response.json()).extensions[0];
  };
  assert.equal((await list('reader')).assignment, undefined);
  const current = await list('owner');
  assert.equal(current.version, descriptor.version);
  assert.deepEqual(current.assignment, { policy: 'required', state: 'unavailable', version: '1.0.1' });
  assert.equal((await request('/enabled', {body:{enabled:false}})).status, 409);
  assert.equal((await request('/installed', {body:{installed:false,retainData:true}})).status, 409);
  const update = changes => collection.updateOne({ _id: insertedIds[0] }, { $set: changes });
  await update({ mode: 'optional', ownerAssigned: true, version: descriptor.version, state: 'installed' });
  assert.equal((await list('owner')).assignment.state, 'refresh');
  await update({ packageDigest: descriptor.packageDigest });
  assert.deepEqual((await list('owner')).assignment, {
    policy: 'assigned', state: 'current', version: descriptor.version,
  });
  const installations = db.collection('extension_installations');
  const key = { license, branch_id: branchId, extensionId: descriptor.id };
  try {
    await installations.updateOne(key, { $addToSet: { quarantinedDigests: descriptor.packageDigest } });
    const blocked = await list('owner');
    assert.equal(blocked.assignment.state, 'quarantined');
    assert.equal(blocked.enabled, false);
    assert.equal(await list('reader'), undefined);
  } finally {
    await installations.updateOne(key, { $pull: { quarantinedDigests: descriptor.packageDigest } });
  }
  await update({ ownerAssigned: false });
  assert.equal((await list('owner')).assignment, undefined);
  const original = db.collection.bind(db);
  t.mock.method(db, 'collection', (name, ...args) => {
    if (name === 'extension_device_assignments') throw Error('status temporarily unavailable');
    return original(name, ...args);
  });
  assert.deepEqual((await list('owner')).assignment, { policy: 'unknown', state: 'refresh' });
  assert.equal((await list('reader')).assignment, undefined);
});

test('paired assignment refresh uses the manager session and ignores requested branch overrides', async () => {
  const policy = require('../src/services/extension-device-policy');
  const endpoint = url.replace('/posnic.example','/installation/refresh-assignments');
  const send = token => fetch(endpoint, {method:'POST',headers:{Authorization:'Bearer '+token,
    'Content-Type':'application/json'}, body:JSON.stringify({branchId:String(new ObjectId())})});
  const calls = [];
  const watcher = policy.watch(db, {manual:true, interval:0, run:async (database, scope) => {
    if(scope) calls.push(scope);
    return {checked:0,failed:0};
  }});
  try {
    await watcher.ready;
    for(const role of ['reader','key']) assert.equal((await send(role)).status,403);
    assert.equal(calls.length,0);
    const response=await send('owner');
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.equal(calls.length,1);
    assert.equal(String(calls[0].branchId),String(branchId));
    assert.equal(String(calls[0].license),String(license));
  } finally { watcher.stop(); }
  assert.equal((await send('owner')).status,409);
});
test('GitHub shortcuts show only current pins for the managed branch', async () => {
  const endpoint = url.replace('/posnic.example','/installation/github-sources');
  const get = token => fetch(endpoint, { headers: { Authorization: 'Bearer ' + token } });
  for (const token of ['reader','key']) assert.equal((await get(token)).status,403);
  const scope = { license, branch_id:branchId };
  const pins = db.collection('extension_release_pins');
  const installs = db.collection('extension_installations');
  const states = db.collection('extension_namespaces');
  const row = { ...scope, extensionId:'example.source', version:'1.0.0', enabled:true, packageDigest:'c'.repeat(64) };
  const pin = { ...scope, extensionId:row.extensionId, packageDigest:row.packageDigest,
    source:{ repository:'example/orders', id:row.extensionId, version:row.version, extra:'hidden' } };
  try {
    await installs.insertOne({...row});
    await pins.insertMany([{...pin, license:new ObjectId()}, {...pin, branch_id:new ObjectId()},
      {...pin, packageDigest:'d'.repeat(64)}, {...pin, source:{...pin.source,repository:'invalid'}}]);
    assert.deepEqual(await (await get('owner')).json(),{sources:[]});
    await pins.insertOne({...pin});
    const response = await get('owner');
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.deepEqual(await response.json(),{sources:[{ id:row.extensionId, version:row.version,
      repository:'example/orders', packageDigest:row.packageDigest }]});
    await states.insertOne({...scope, extensionId:row.extensionId, lifecycle:{installed:false}});
    assert.deepEqual(await (await get('owner')).json(),{sources:[]});
  } finally {
    for (const collection of [states, installs, pins])
      await collection.deleteMany({extensionId:row.extensionId});
  }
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

test('only enabled signed profiles reach print settings', async (t) => {
  const profiles = [{ id: 'label', label: 'Label', paperSize: '100x150', methods: ['pdf'] }];
  descriptor.printProfiles = profiles;
  t.after(() => { delete descriptor.printProfiles; });
  const getList = async (token) => (await (await fetch(url.replace('/posnic.example', ''), {
    headers: { Authorization: 'Bearer ' + token },
  })).json()).extensions;
  assert.deepEqual((await getList('reader'))[0].printProfiles, profiles);
  assert.equal((await request('/enabled', { body: { enabled: false } })).status, 200);
  try {
    assert.deepEqual(await getList('reader'), []);
    assert.deepEqual((await getList('owner'))[0].printProfiles, []);
  } finally {
    assert.equal((await request('/enabled', { body: { enabled: true } })).status, 200);
  }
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

test('quarantine suppresses staff contributions and execution while retaining emergency controls', async t => {
  const filter = { license, branch_id: branchId, extensionId: descriptor.id };
  const installations = db.collection('extension_installations');
  const profiles = descriptor.printProfiles;
  descriptor.printProfiles = [{ id: 'blocked-print' }];
  t.after(async () => {
    descriptor.printProfiles = profiles;
    await installations.updateOne(filter, { $pull: { quarantinedDigests: descriptor.packageDigest } });
    await request('/enabled', { body: { enabled: true } });
  });
  const listing = async token => (await (await fetch(url.replace('/posnic.example', ''), {
    headers: { Authorization: 'Bearer ' + token },
  })).json()).extensions;
  assert.equal((await listing('reader'))[0].printProfiles.length, 1);
  await installations.updateOne(filter, { $addToSet: { quarantinedDigests: descriptor.packageDigest } });
  assert.deepEqual(await listing('reader'), []);
  const [admin] = await listing('owner');
  assert.equal(admin.enabled, false);
  assert.deepEqual(admin.printProfiles, []);
  assert.equal((await request('/view', { token: 'reader' })).status, 403);
  assert.equal((await request('/state')).status, 403);
  assert.equal((await request('/enabled', { body: { enabled: false } })).status, 200);
  assert.equal((await request('/enabled', { body: { enabled: true } })).status, 403);
  const row = await db.collection('extension_namespaces').findOne(filter);
  assert.equal(row.lifecycle.enabled, false);
  assert.deepEqual((await installations.findOne(filter)).quarantinedDigests, [descriptor.packageDigest]);
});
