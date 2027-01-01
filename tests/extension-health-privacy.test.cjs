'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const choices = require('../api/src/services/extension-till-choices');
const policy = require('../api/src/services/extension-device-policy');

const scope = { license: 'a'.repeat(24), branchId: 'b'.repeat(24) };
const extensionId = 'example.orders';
const till = 'c'.repeat(64);
const marker = 'synthetic-private-marker';

test('health reports disclose only current scoped delivery data and recognized status codes', async t => {
  const env = { ...process.env, POSNIC_EXTENSION_ASSIGN_TILLS: '1' };
  delete env.POSNIC_EXTENSION_POLICY_SYNC;
  delete env.POSNIC_EXTENSION_KIT_DIR;
  const previous = process.env;
  process.env = env;
  t.after(() => { process.env = previous; });
  const reportedAt = new Date(Date.now() - 2 * 86400000);
  const good = {
    ...scope, extensionId, ownerRevision: 4, till, reportedAt, state: 'installed',
    connector: 'running', providerError: marker, sales: [{ customer: marker }],
  };
  const bad = [
    { license: [scope.license, marker] }, { branchId: [scope.branchId, marker] },
    { license: 'e'.repeat(24) }, { branchId: 'f'.repeat(24) }, { ownerRevision: 3 },
    { till: [till, marker] }, { till: 'd'.repeat(64) }, { state: marker },
    { state: { text: marker } }, { connector: marker }, { connector: ['running', marker] },
    { state: 'disabled' }, { reportedAt: new Date(0) },
    { reportedAt: new Date(Date.now() + 86400000) }, { reportedAt: [reportedAt, marker] },
  ];
  const choice = { extensionId, assigned: true, revision: 4 };
  const rows = {
    extension_till_choices: [choice],
    extension_till_inventory: [{ _id: till, name: 'Counter A', seenAt: new Date() }],
    extension_till_status: [...bad.map(patch => ({ ...good, ...patch })), good],
  };
  // Return unfiltered records to exercise the response boundary independently.
  const db = { collection: name => ({
    find(filter, options) {
      if (name === 'extension_till_choices') {
        assert.equal(options.projection.extensionId, 1);
        assert.equal(options.projection.history, undefined);
        assert.equal(options.projection.actor, undefined);
      }
      if (name === 'extension_till_status') {
        assert.equal(filter.license, scope.license);
        assert.equal(filter.branchId, scope.branchId);
        assert.equal(filter.reportedAt.$lte - filter.reportedAt.$gt, 30 * 86400000);
        assert.deepEqual(options.projection, {
          _id: 0, license: 1, branchId: 1, till: 1, extensionId: 1,
          ownerRevision: 1, state: 1, connector: 1, reportedAt: 1,
        });
      }
      return this;
    },
    sort() { return this; },
    limit() { return this; },
    async toArray() { return rows[name]; },
  }) };
  const list = () => choices.list(db, { ...scope, branch: { branch_name: 'West' } });
  const response = await list();
  assert.deepEqual(response.items[0].reports, [
    { till, reportedAt, state: 'installed', connector: 'running' },
  ]);
  assert.ok(!JSON.stringify(response).includes(marker));
  choice.assigned = false;
  assert.deepEqual((await list()).items[0].reports, []);
  choice.assigned = true;
  choice.targets = ['e'.repeat(64)];
  assert.deepEqual((await list()).items[0].reports, []);
});

test('paired reporting excludes private assignment fields and suppresses provider errors', async t => {
  const previous = process.env;
  process.env = { ...previous };
  delete process.env.POSNIC_MANAGED_PROFILE;
  t.after(() => { process.env = previous; });
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  const assignment = {
    ...scope, extensionId, revision: 5, mode: 'optional',
    customer: marker, inventory: marker, provider: { token: marker }, accounting: marker,
  };
  const db = { collection: name => ({
    findOne: async () => name === 'branches' ? {} : null,
    replaceOne: async () => ({ upsertedCount: 1 }),
  }) };
  const source = { authorization: {
    url: 'https://example.invalid/v1/extension-releases/catalogue', token: marker,
  } };
  const reports = [];
  const fetcher = async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url.pathname.endsWith('/assignments')) return Response.json({ assignments: [assignment] });
    assert.equal(url.pathname, '/v1/extension-releases/reports');
    assert.equal(options.method, 'POST');
    reports.push(JSON.parse(options.body));
    throw Error(marker);
  };
  const result = await policy.syncAssignments(db, source, {}, fetcher);
  assert.deepEqual(result, { checked: 1, failed: 1 });
  assert.deepEqual(reports, [{ ...scope, extensionId, revision: 5, state: 'optional' }]);
  assert.equal(warnings.length, 1);
  assert.ok(!JSON.stringify({ warnings, reports, result }).includes(marker));
});

test('a replacement pairing cannot inherit an inventory response or report its predecessor’s delivery', {
  skip: process.platform !== 'win32',
}, async t => {
  const previous = process.env;
  process.env = { ...previous, POSNIC_EXTENSION_POLICY_SYNC: '1', POSNIC_EXTENSION_CLOUD_CONFIG: 'fixture' };
  delete process.env.POSNIC_MANAGED_PROFILE;
  t.after(() => { process.env = previous; });
  t.mock.method(console, 'warn', () => {});
  const feed = require('../src/extension-update-feed');
  const queue = require('../api/src/services/extension-install-queue');
  let token;
  t.mock.method(feed, 'configuration', () => ({
    publicKey: 'fixture', authorization: { url: 'https://example.invalid/v1/extension-releases/catalogue', token },
  }));
  t.mock.method(queue, 'configuration', () => ({}));
  const assignment = { ...scope, extensionId, revision: 5, mode: 'optional' };
  for (const change of ['inventory', 'report', 'stable']) {
    token = 'initial';
    let saved = 0, reports = 0;
    const db = { collection: name => ({
      findOne: async () => name === 'branches' ? {} : null,
      replaceOne: async () => {
        saved++;
        if (change === 'report') token = 'replacement';
        return { upsertedCount: 1 };
      },
    }) };
    const result = await policy.sync(db, async url => {
      if (url.pathname.endsWith('/assignments')) {
        if (change === 'inventory') token = 'replacement';
        return Response.json({ assignments: [assignment] });
      }
      reports++;
      return Response.json({});
    });
    assert.equal(saved, change === 'inventory' ? 0 : 1, change);
    assert.equal(reports, change === 'stable' ? 1 : 0, change);
    assert.deepEqual(result, { checked: 1, failed: change === 'stable' ? 0 : 1 });
  }
});
