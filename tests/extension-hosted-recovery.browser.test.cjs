'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createRouter } = require('../api/src/routes/extensions.routes');
const csrf = require('../api/src/middleware/csrf');
const { renderer } = require('./helpers/extension-renderer.cjs');

test('dashboard-independent emergency stop checks browser, actor, branch and saved installation', async (t) => {
  const mongo = await MongoMemoryServer.create();
  t.after(() => mongo.stop());
  const client = await MongoClient.connect(mongo.getUri());
  t.after(() => client.close());
  const db = client.db('hosted_recovery');
  const license = new ObjectId(),
    first = new ObjectId(),
    second = new ObjectId(),
    actor = new ObjectId();
  let branchId = first,
    usertype = null;
  const key = { license, branch_id: first, extensionId: 'sample.stock' };
  await db.collection('branches').insertMany([
    { _id: first, license, branch_name: 'West Market' },
    { _id: second, license, branch_name: '<b>East</b>' },
  ]);
  await db.collection('extension_installations').insertMany(
    [first, second].map((branch_id) => ({
      ...key,
      branch_id,
      version: '1.2.0',
      packageDigest: 'a'.repeat(64),
      enabled: true,
    }))
  );
  const states = db.collection('extension_namespaces');
  await states.createIndex({ license: 1, branch_id: 1, extensionId: 1 }, { unique: true });
  await require('../api/src/services/extension-namespace').setEnabled(
    db,
    { license, branchId: first },
    { id: key.extensionId, version: '1.2.0', initialState: { retained: true } },
    { userId: actor, permissions: ['manage'] },
    true
  );
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.session = { userId: String(actor) };
    req.sessionID = 'fixture';
    csrf.protect(req, res, next);
  });
  app.use(
    '/api/extensions/v1',
    createRouter({
      operator: { revalidateOperator: async req => req.user },
      authenticate(req, res, next) {
        if (!usertype) return res.sendStatus(401);
        req.db = db;
        req.tenantContext = { licenseId: license, branchId };
        req.user = { _id: actor, usertype };
        next();
      },
    })
  );
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => server.close());
  const page = await renderer(t, { width: 1050, height: 650 });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/extensions/v1';
  const response = await page.goto(base + '/recovery/');
  assert.match(response.headers()['content-security-policy'], /frame-ancestors 'none'/);
  await page.getByText('Sign in to manage extensions.').waitFor();
  usertype = 'cashier';
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  await click('Refresh');
  await page.getByText(/management permission/).waitFor();
  usertype = 'owner';
  assert.equal(
    (
      await page.request.post(base + '/installation/emergency', {
        data: { action: 'disable', id: key.extensionId },
      })
    ).status(),
    403
  );
  await click('Refresh');
  await page.getByText('West Market').waitFor();
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: require('node:path').join(process.env.PRINT_EVIDENCE_DIR, 'Local-hosted-recovery.png'),
    });
  await click('Disable');
  await click('Cancel');
  await click('Disable');
  branchId = second;
  await click('Confirm disable');
  await page.getByText(/pending operations/).waitFor();
  assert.equal(await states.countDocuments({ 'lifecycle.enabled': false }), 0);
  await click('Refresh');
  await page.getByText('<b>East</b>').waitFor();
  assert.equal(await page.locator('b').count(), 0);
  branchId = first;
  await click('Refresh');
  await click('Disable');
  await states.updateOne(key, { $set: { pending: { test: true } } });
  await click('Confirm disable');
  await page.getByText(/pending operations/).waitFor();
  await click('Refresh');
  await page.getByText(/Unfinished operation/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Disable', exact: true }).count(), 0);
  const inventory = await (await page.request.get(base + '/installation/emergency')).json();
  assert.equal(inventory.items[0].busy, true);
  assert.equal('confirmation' in inventory.items[0], false);
  assert.equal('pending' in inventory.items[0], false);
  assert.deepEqual((await states.findOne(key)).pending, { test: true });
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: require('node:path').join(process.env.PRINT_EVIDENCE_DIR, 'Recovery-pending.png'),
    });
  const original = { extensionVersion: '1.2.0', packageDigest: '17ac23b4690fe8d5'.repeat(4), command: { private: 'PRIVATE_COMMAND' } };
  const inspect = async pending => {
    await states.updateOne(key, { $set: { pending } });
    const response = await page.request.get(base + '/installation/emergency');
    assert.equal(response.headers()['cache-control'], 'no-store');
    const result = await response.json();
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_COMMAND|PRIVATE_PATH|confirmation/);
    assert.equal(result.items[0].busy, true);
    return result.items[0].requiredPackage;
  };
  assert.deepEqual(await inspect(original), { version: '1.2.0', packageDigest: original.packageDigest, mismatch: true });
  await page.getByRole('button', { name: 'Refresh', exact: true }).press('Enter');
  await page.getByText(/The installed package differs/).waitFor();
  assert.equal(await page.getByText(original.packageDigest, { exact: true }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Disable', exact: true }).count(), 0);
  const capture = async name => {
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({ fullPage: true, path: require('node:path').join(process.env.PRINT_EVIDENCE_DIR, name + '.png') });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  };
  await capture('Recovery-required-package');
  if (!process.env.POSNIC_TEST_EXTENSION_ELECTRON) {
    await page.setViewportSize({ width: 320, height: 660 });
    await capture('Recovery-required-narrow');
    await page.setViewportSize({ width: 1050, height: 650 });
  }
  assert.deepEqual(await inspect({ ...original, packageDigest: 'a'.repeat(64) }),
    { version: '1.2.0', packageDigest: 'a'.repeat(64), mismatch: false });
  // Restored installations lose grants. Pending work must stay visible
  // without permitting another transaction or a change of package.
  const installations = db.collection('extension_installations');
  await installations.updateOne(key, { $set: { enabled: false } });
  await page.getByRole('button', { name: 'Refresh', exact: true }).press('Enter');
  await page.getByText('Version 1.2.0 · Disabled').waitFor({ timeout: 5000 });
  await page.getByText(/Unfinished operation/).waitFor();
  assert.equal(await page.locator('article button').count(), 0);
  assert.equal(await page.getByText('a'.repeat(64), { exact: true }).count(), 1);
  assert.doesNotMatch(await page.locator('article').innerText(), /PRIVATE_COMMAND/);
  await installations.updateOne(key, { $set: { enabled: true } });
  assert.deepEqual(await inspect({ extensionVersion: '1.1.0' }), { version: '1.1.0', mismatch: true });
  await click('Refresh');
  await page.getByText(/Only the version was saved/).waitFor();
  assert.equal(await page.getByText(original.packageDigest).count(), 0);
  for (const malformed of [{ ...original, packageDigest: null }, { ...original, packageDigest: 'PRIVATE_PATH' },
    { ...original, extensionVersion: 'PRIVATE_PATH' }]) assert.equal(await inspect(malformed), undefined);
  assert.deepEqual((await states.findOne(key)).data, { retained: true });
  t.diagnostic('Same-version mismatch, matching digest, legacy and unreadable records checked without returning command contents.');
  await states.updateOne(key, { $unset: { pending: 1 } });
  await click('Refresh');
  await click('Disable');
  // A different package at the same version invalidates an open confirmation.
  await db.collection('extension_installations').updateOne(key, {
    $set: { packageDigest: 'b'.repeat(64) },
  });
  await click('Confirm disable');
  await page.getByText(/pending operations/).waitFor();
  assert.equal(await states.countDocuments({ 'lifecycle.enabled': false }), 0);
  const config = t.mock.method(
    require('../api/src/services/extension-install-queue'),
    'configuration',
    () => { throw Error('Package volume unavailable'); }
  );
  await click('Refresh');
  await click('Disable');
  await click('Confirm disable');
  await page.getByText('sample.stock disabled.').waitFor();
  await page.reload();
  await page.getByText(/Version 1.2.0 · Disabled/).waitFor();
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: require('node:path').join(process.env.PRINT_EVIDENCE_DIR, 'Recovery-disabled.png'),
    });
  const row = await states.findOne(key);
  assert.equal(row.lifecycle.enabled, false);
  assert.deepEqual(row.data, { retained: true });
  assert.equal(await db.collection('extension_lifecycle_events').countDocuments(key), 1);
  assert.equal(await states.countDocuments({ branch_id: second }), 0);
  assert.equal(config.mock.callCount(), 0);
  // The second branch has never opened this extension. Defer its initial
  // state until a verified descriptor is available during explicit re-enable.
  branchId = second;
  const other = { ...key, branch_id: second };
  await click('Refresh');
  await click('Disable');
  await click('Confirm disable');
  await page.getByText('sample.stock disabled.').waitFor();
  const deferred = await states.findOne(other);
  assert.equal(deferred.lifecycle.enabled, false);
  assert.equal('data' in deferred, false);
  assert.equal(config.mock.callCount(), 0);
  await require('../api/src/services/extension-namespace').setEnabled(
    db,
    { license, branchId: second },
    { id: key.extensionId, version: '1.2.0', initialState: { ready: true } },
    { userId: actor, permissions: ['manage'] },
    true
  );
  assert.deepEqual((await states.findOne(other)).data, { ready: true });
  assert.deepEqual((await states.findOne(key)).data, { retained: true });
  assert.equal((await states.findOne(key)).lifecycle.enabled, false);
  assert.deepEqual(errors, []);
});
