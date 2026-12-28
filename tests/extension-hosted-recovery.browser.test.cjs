'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createRouter } = require('../api/src/routes/extensions.routes');
const csrf = require('../api/src/middleware/csrf');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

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
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1050, height: 650 } });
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
  await states.updateOne(key, { $unset: { pending: 1 } });
  await click('Refresh');
  await click('Disable');
  await click('Confirm disable');
  await page.getByText('sample.stock disabled.').waitFor();
  await page.reload();
  await page.getByText(/Version 1.2.0 · Disabled/).waitFor();
  const row = await states.findOne(key);
  assert.equal(row.lifecycle.enabled, false);
  assert.deepEqual(row.data, { retained: true });
  assert.equal(await db.collection('extension_lifecycle_events').countDocuments(key), 1);
  assert.equal(await states.countDocuments({ branch_id: second }), 0);
  assert.deepEqual(errors, []);
});
