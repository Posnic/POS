'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');

test('search respects the selected shop, branch, feature and staff permissions', async (t) => {
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  t.after(async () => {
    await client.close();
    await mongo.stop();
  });
  const BaseModel = require('../src/models/base.model');
  const tenant = require('../src/db/tenant-context');
  const { createRouter } = require('../src/routes/search.routes');
  const migrate = require('../src/db/migrations/universal-search');
  const shop = client.db('first');
  const other = client.db('second');
  BaseModel.database = shop;
  const branchId = new ObjectId(),
    licenseId = new ObjectId(),
    staff = new ObjectId();
  const base = { branch_id: branchId, license: licenseId };
  for (const db of [shop, other]) {
    await db
      .collection('branches')
      .insertOne({ _id: branchId, license: licenseId, country: 'India', invoices_enable: false });
    await db.collection('customers').insertMany([
      { ...base, name: db.databaseName + ' Customer', phone: '(98765) 00142' },
      { ...base, name: 'Elsewhere', branch_id: new ObjectId(), phone: '9876500142' },
      { ...base, name: 'Deleted', is_deleted: true, phone: '9876500142' },
    ]);
    await db.collection('sales').insertOne({ ...base, sales_id: 'S-0042' });
    await db.collection('invoices').insertOne({ ...base, invoice_id: 'S-0042' });
    await migrate(db);
    await migrate(db);
  }
  const app = express();
  app.use(express.json());
  app.use(
    '/search',
    createRouter((req, res, next) => {
      req.db = req.get('shop') === 'second' ? other : shop;
      req.user = {
        _id: staff,
        access: {
          extensions: { read: req.get('workspace') === 'yes' },
          customer: { read: true },
          sales: { read: req.get('sales') === 'yes' },
        },
      };
      req.tenantContext = { branchId, licenseId, validated: true };
      tenant.runWithTenant({ db: req.db }, next);
    })
  );
  const runtime = require('../src/services/extension-runtime');
  const { contribution } = require('../src/services/extension-search');
  const id = 'posnic.service',
    digest = 'a'.repeat(64);
  runtime.registerVerified(
    {
      id,
      plan: () => {},
      view: {},
      permissionModule: 'customer',
      initialState: { tickets: [{ ref: 'SR-12', summary: 'Repair ticket' }] },
      search: contribution([
        { target: 'ticket', label: 'Ticket', records: 'tickets', id: 'ref', title: 'summary' },
      ]),
    },
    digest
  );
  t.after(() => runtime.clear());
  await shop
    .collection('extension_installations')
    .insertOne({ ...base, extensionId: id, packageDigest: digest, enabled: true });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  async function call(path, method, body, headers = {}) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/search' + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return (await response.json()).data;
  }
  assert.equal(
    (await call('', 'POST', { q: 'SR-12', group: 'Extensions' })).results[0].hash,
    'extensions/posnic.service/find/ticket/SR-12'
  );
  const installs = shop.collection('extension_installations');
  const key = { ...base, extensionId: id };
  const hits = async (headers = {}) =>
    (await call('', 'POST', { q: 'SR-12', group: 'Extensions' }, headers)).results;
  await installs.updateOne(key, { $set: { quarantinedDigests: [digest] } });
  assert.deepEqual(await hits(), [], 'quarantined legacy package');
  await installs.updateOne(key, { $set: { quarantinedDigests: ['b'.repeat(64)] } });
  assert.equal((await hits()).length, 1, 'unrelated quarantine');
  const legacy = runtime.get(id);
  const policy = require('../../src/extension-access-policy');
  const accessPolicy = policy.normalize(
    {
      version: 1,
      permissions: [{ id: 'state.read', required: false, purpose: 'Find tickets' }],
      commands: {},
      connectorOperations: {},
      destinations: [],
    },
    { commands: {}, connectorOperations: {} }
  );
  const grant = {
    packageDigest: digest,
    policyDigest: policy.digest(accessPolicy),
    permissions: ['state.read'],
  };
  const reader = { workspace: 'yes' };
  runtime.registerVerified(
    {
      ...legacy,
      accessPolicy,
      search: [...legacy.search, ...contribution([{ target: 'home', label: 'Service home' }])],
    },
    digest
  );
  const namespaces = shop.collection('extension_namespaces');
  const data = { tickets: [{ ref: 'SR-12', summary: 'Saved repair ticket' }] };
  await namespaces.insertMany([
    {
      ...key,
      branch_id: new ObjectId(),
      data: { tickets: [{ ref: 'SR-12', summary: 'Other branch' }] },
    },
    { ...key, data },
  ]);
  assert.deepEqual(await hits(reader), [], 'no consent');
  await installs.updateOne(key, { $set: { accessConsent: grant } });
  assert.deepEqual(
    (await hits(reader)).map((r) => r.name),
    ['Saved repair ticket']
  );
  assert.deepEqual(await hits(), [], 'staff lacks workspace access');
  assert.deepEqual(await hits({ ...reader, shop: 'second' }), []);
  await installs.updateOne(key, { $set: { 'accessConsent.permissions': [] } });
  assert.deepEqual(await hits(reader), [], 'optional permission denied');
  const pages = async () =>
    (await call('', 'POST', { q: 'Service home', group: 'Extensions' })).results;
  assert.equal((await pages()).length, 1, 'page does not require workspace access');
  await installs.updateOne(key, { $set: { accessConsent: { ...grant, revoked: true } } });
  assert.deepEqual(await pages(), []);
  assert.deepEqual(await hits(reader), []);
  await installs.updateOne(key, { $set: { accessConsent: grant } });
  const review = t.mock.method(
    require('../src/services/extension-release-review'),
    'approvals',
    () => [{ packageDigest: digest, status: 'blocked' }]
  );
  assert.deepEqual(await pages(), []);
  assert.deepEqual(await hits(reader), []);
  review.mock.restore();
  assert.equal((await hits(reader)).length, 1);
  const directory = require('../src/services/extension-directory');
  const list = async (manage = false) =>
    (
      await directory.visibleExtensions({
        db: shop,
        tenantContext: { branchId, licenseId },
        user: { _id: staff, access: { customer: { read: true }, extensions: { manage } } },
      })
    ).extensions;
  assert.equal((await list())[0].searchPages[0].target, 'home');
  const prototype = Object.getPrototypeOf(namespaces);
  const original = prototype.findOne;
  async function duringLookup(change) {
    const hook = t.mock.method(prototype, 'findOne', async function (...args) {
      const result = await original.apply(this, args);
      if (this.collectionName === 'extension_namespaces') await change();
      return result;
    });
    try {
      assert.deepEqual(await hits(reader), []);
    } finally {
      hook.mock.restore();
    }
  }
  await duringLookup(() => installs.updateOne(key, { $set: { 'accessConsent.revoked': true } }));
  assert.deepEqual(await list(), [], 'no cached page contribution after revocation');
  const recovery = await list(true);
  assert.equal(recovery[0].enabled, false);
  assert.equal(recovery[0].searchPages, undefined);
  await installs.updateOne(key, { $set: { accessConsent: grant } });
  await duringLookup(() => namespaces.updateOne(key, { $set: { 'lifecycle.installed': false } }));
  assert.deepEqual(await list(), []);
  assert.equal((await list(true))[0].installed, false);
  await namespaces.deleteOne(key);
  assert.equal((await hits(reader)).length, 1);
  await duringLookup(() => runtime.clear());
  await installs.updateOne(key, { $unset: { accessConsent: '' } });
  runtime.registerVerified(legacy, digest);
  await shop
    .collection('extension_namespaces')
    .insertOne({ ...base, extensionId: id, lifecycle: { enabled: false } });
  assert.equal((await call('', 'POST', { q: 'SR-12', group: 'Extensions' })).results.length, 0);
  for (const name of ['first', 'second']) {
    const data = await call('', 'POST', { q: '+91 98765 00142' }, { shop: name });
    assert.equal(data.partial, false);
    assert.deepEqual(
      data.results.map((r) => r.name),
      [name + ' Customer · •••• 0142']
    );
  }
  await shop
    .collection('customers')
    .insertMany(
      Array.from({ length: 9 }, (_, i) => ({ ...base, name: 'Other ' + i, phone: '9990001111' }))
    );
  assert.match(
    (await call('', 'POST', { q: 'Customer', group: 'Customers' })).results[0].name,
    /^first Customer/
  );
  const first = await call('', 'POST', { q: '9990001111' });
  const next = await call('', 'POST', { q: '9990001111', page: first.more[0] });
  assert.equal(new Set([...first.results, ...next.results].map((r) => r.hash)).size, 9);
  assert.equal((await call('', 'POST', { q: 'S-0042' })).results.length, 0);
  const result = await call('', 'POST', { q: 's-0042' }, { sales: 'yes' });
  assert.deepEqual(
    result.results.map((r) => r.kind),
    ['sales']
  );
  assert.equal(
    (await call('/resolve', 'POST', { ref: result.results[0].hash }, { sales: 'yes' })).hash,
    result.results[0].hash
  );
  const event = { hash: result.results[0].hash, eventId: '00000000-0000-4000-8000-000000000042' };
  await Promise.all([
    call('/history', 'POST', event, { sales: 'yes' }),
    call('/history', 'POST', event, { sales: 'yes' }),
  ]);
  assert.equal((await call('/history', 'GET', undefined, { sales: 'yes' })).events.length, 1);
  assert.equal((await call('/history', 'GET', undefined, { sales: 'yes' })).records.length, 1);
  assert.equal((await call('/history', 'GET')).events.length, 0);
  const privateRoute = 'extensions/posnic.service/find/ticket/SR-12';
  await call('/history', 'POST', { hash: privateRoute });
  const history = shop.collection('pos_search_history');
  assert.equal(await history.countDocuments({ 'events.hash': privateRoute }), 0);
  // Older clients already wrote these routes. Never return them to the next session.
  await history.updateOne({}, { $push: { events: { hash: privateRoute, at: Date.now() } } });
  assert.equal((await call('/history', 'GET')).events.length, 0);
  await call('/history', 'DELETE');
  await call('/history', 'POST', event, { sales: 'yes' });
  assert.equal((await call('/history', 'GET', undefined, { sales: 'yes' })).events.length, 0);
});
