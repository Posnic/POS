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
const {
  privateKey,
  publicKey,
  id,
  version,
  repository,
  clientId,
  zip,
} = require('./helpers/extension-github-fixture.cjs');
test('GitHub browser installation, restart, withdrawal and approved retry use the same branch pin', (t) =>
  runJourney(t));
test('GitHub clears a consumed code even when the first release lookup must wait', (t) =>
  runJourney(t, 'release-delay'));
for (const mode of ['required', 'optional', 'mixed'])
  test('a paired manager retries offline startup without repeated downloads · ' + mode, (t) =>
    runJourney(t, mode)
  );
test('partial delivery reports the missing required package and retries only its download', (t) =>
  runJourney(t, 'partial'));
test('a paired Windows till waits for the local replica before its one automatic check', (t) =>
  runJourney(t, 'replica'));
test('paired review waits for its full branch inventory before provisioning both outlets', (t) =>
  runJourney(t, 'paired-inventory'));
test('one-time provisioning serves each assigned branch as its local record arrives', (t) =>
  runJourney(t, 'staggered'));
test('a late outlet retries only the interrupted required delivery at the first outlet', (t) =>
  runJourney(t, 'staggered-retry'));
test('scheduled reconnect waits for branch readiness and reports both installed packages once online', (t) =>
  runJourney(t, 'scheduled'));
test('mixed offline kit installs two assignments separately without network access', (t) =>
  runJourney(t, 'kit'));
test('offline recovery keeps a damaged required extension stopped after two interrupted launches', (t) =>
  runJourney(t, 'kit-recovery'));
test('a fresh offline till honors a saved lock through separate approvals and restarts', (t) =>
  runJourney(t, 'kit-lock'));
test('a withdrawn replacement leaves both installed versions running', (t) =>
  runJourney(t, 'repository-upgrade'));
test('repository lock contains all verified packages and replays without a range lookup', (t) =>
  runJourney(t, 'repository-lock'));
test('private pilot locks survive restart, withdrawal, upgrade and installed replay', (t) =>
  runJourney(t, 'private-pilot'));
async function runJourney(t, paired = false) {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient, ObjectId } = require('mongodb');
  const { renderer, readDownload } = require('./helpers/extension-renderer.cjs');
  const express = require('express');
  const { createRouter } = require('../api/src/routes/extensions.routes');
  const github = require('../api/src/services/extension-github');
  const queue = require('../api/src/services/extension-install-queue');
  const runtime = require('../api/src/services/extension-runtime');
  const loader = require('../api/src/services/extension-package-loader');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'private-journey-'));
  let mongo, client, server, started;
  t.after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await started?.release();
    runtime.clear();
    await client?.close();
    await mongo?.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  });
  mongo = await MongoMemoryServer.create();
  client = await MongoClient.connect(mongo.getUri());
  const db = client.db('github_journey');
  const license = new ObjectId(),
    branchId = new ObjectId(),
    actor = new ObjectId();
  await db.collection('branches').insertOne({ _id: branchId, license, branch_name: 'Test outlet' });
  const config = { root, publicKey };
  const verifiedDigest = async bytes =>
    (await require('../api/src/services/extension-archive')
      .readExtensionArchive(bytes, { publicKey, capabilities: runtime.capabilities })).packageDigest;
  const releases = [];
  const files = new Map();
  for (const [assetId, v] of [
    [12, paired === 'private-pilot' ? '1.0.0-rc.1' : '1.0.0'],
    [13, paired === 'private-pilot' ? '1.0.0-rc.2' : version],
  ]) {
    const bytes = await zip(v, paired !== 'private-pilot');
    files.set(assetId, bytes);
    releases.push({
      id,
      version: v,
      assetId,
      repository: 'example/orders',
      asset: 'orders.zip',
      tag: 'v' + v,
      sha256: AssetUpdater.hash(bytes), packageDigest: await verifiedDigest(bytes),
      execution: 'trusted-node-v1', status: 'approved',
    });
  }
  let records,
    clock = 0,
    downloads = 0;
  function publish(entries) {
    const payload = JSON.stringify({
      kind: 'posnic-extension-reviews-v2',
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      releases: entries,
    });
    records = {
      payload,
      signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
    };
  }
  publish([releases[0]]);
  t.mock.method(review, 'approvals', () => review.verifyReview(records, publicKey, Date.now()));
  t.mock.method(queue, 'configuration', () => config);
  const feed = require('../src/extension-update-feed');
  let published = [];
  t.mock.method(feed, 'configuration', () => ({ publicKey }));
  t.mock.method(feed, 'read', async () => ({ data: { extensions: published } }));
  t.mock.method(feed, 'cache', () => {});
  const download = t.mock.method(feed, 'download', async () => {
    throw new Error('Unexpected download');
  });
  let lockJSON;
  let tagLookups = 0;
  let recentLookups = 0;
  let denied = false;
  let tokenRequests = 0;
  let assetFailure = 0;
  let tagFailure = 0;
  let repositorySelection = 'selected';
  let selectedRepository = true;
  let contentsPermission = 'read';
  async function fetcher(url, opts) {
    if (url.endsWith('/device/code'))
      return Response.json({
        device_code: 'synthetic',
        user_code: 'DEMO-CODE',
        interval: 5,
        expires_in: 900,
      });
    if (url.endsWith('/access_token')) {
      tokenRequests++;
      if (paired === 'release-delay' && tokenRequests === 1)
        return new Response(null, { status: 429, headers: { 'retry-after': '7' } });
      return Response.json(denied ? { error: 'access_denied' } : { access_token: 'fixture-only' });
    }
    assert.equal(opts.headers.Authorization, 'Bearer fixture-only');
    const base = 'https://api.github.com/repos/example/orders/releases';
    if (url === 'https://api.github.com/repos/example/orders')
      return Response.json({ id: 11, owner: { id: 42 }, full_name: 'example/orders', private: true });
    if (url === 'https://api.github.com/user/installations/12/repositories?per_page=100&page=1')
      return Response.json({ total_count: 1, repositories: [{
        id: selectedRepository ? 11 : 15, owner: { id: 42 }, private: true,
        full_name: selectedRepository ? 'example/orders' : 'example/unrelated-private',
      }] });
    if (url === 'https://api.github.com/user/installations?per_page=100&page=1')
      return Response.json({ total_count: 1, installations: [{
        id: 12, account: { id: 42 }, app_slug: 'posnic-example', repository_selection: repositorySelection,
        suspended_at: null, permissions: { contents: contentsPermission, metadata: 'read' },
      }] });
    const release = (r) => ({
      draft: false,
      prerelease: paired === 'private-pilot',
      tag_name: r.tag,
      assets: [
        {
          name: r.asset,
          id: r.assetId,
          size: files.get(r.assetId).length,
          state: 'uploaded',
          digest: 'sha256:' + r.sha256,
        },
      ],
    });
    if (url === base + '?per_page=20') {
      recentLookups++;
      if (paired === 'release-delay' && recentLookups === 1)
        return new Response(null, { status: 429, headers: { 'retry-after': '12' } });
      if (paired === 'release-delay') {
        if (recentLookups === 3) return Response.json([]);
        const item = release(releases[0]);
        if (recentLookups === 4) return Response.json([{ ...item, draft: true }]);
        if (recentLookups === 5) return Response.json([{ ...item, prerelease: true }]);
        if (recentLookups === 6) return Response.json([{ ...item, assets: [] }]);
      }
      return Response.json(releases.map(release));
    }
    const pinned = releases.find((r) => url === base + '/tags/' + r.tag);
    if (pinned) {
      tagLookups++;
      if (tagFailure) return new Response(null, { status: tagFailure });
      return Response.json(release(pinned));
    }
    const asset = releases.find((r) => url === base + '/assets/' + r.assetId);
    assert.ok(asset);
    if (assetFailure) return new Response(null, { status: assetFailure });
    downloads++;
    return new Response(files.get(asset.assetId));
  }
  t.mock.method(github, 'createSource', () =>
    createSource({ clientId, appSlug: 'posnic-example', fetcher, now: () => clock })
  );
  const app = express();
  app.get('/', (req, res) => res.sendFile(path.resolve('frontend/modules/extensions.html')));
  app.use(
    '/extensions/v1',
    express.json(),
    createRouter({
      operator: {
        operatorLogin: () => ({ sessionID: 'synthetic-github-journey' }),
        revalidateOperator: async req => req.user,
      },
      authenticate(req, res, next) {
        req.db = db;
        req.tenantContext = { licenseId: license, branchId };
        req.user = { _id: actor, usertype: 'owner' };
        next();
      },
    })
  );
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const page = await renderer(t, { width: 1000, height: 800 });
  page.setDefaultTimeout(5000);
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(origin + '/')
      ? route.continue()
      : route.abort()
  );
  const button = (name) => page.getByRole('button', { name, exact: true });
  const open = async () => {
    await page.goto(origin);
    if (process.env.POSNIC_TEST_EXTENSION_ELECTRON)
      assert.equal(
        await page.evaluate(() => typeof window.electronAPI?.diagnostics?.state),
        'function'
      );
    await page.addStyleTag({ path: path.resolve('frontend/static/style/css/bootstrap.min.css') });
    await page.evaluate((branch) => {
      window.$ = (selector) => ({
        hide() {
          document.querySelectorAll(selector).forEach((n) => (n.style.display = 'none'));
        },
        show() {
          document.querySelectorAll(selector).forEach((n) => (n.style.display = 'block'));
        },
      });
      window.PosnicPro = {
        i18n: { t: (key, fallback) => fallback },
        HideSideBarModal() {},
        local: { get: () => branch },
        async request(p, done, fail) {
          const res = await fetch('/' + p.url, {
            method: p.method,
            headers: { 'Content-Type': 'application/json' },
            body: p.data,
          });
          const data = await res.json();
          if (res.ok) done(data);
          else fail({ responseJSON: data });
        },
      };
    }, String(branchId));
    await page.addScriptTag({
      path: path.resolve('frontend/static/script/js/modules/js/extensions.js'),
    });
    await page.evaluate(() => PosnicPro.extensions.showDataTablePage('installation'));
  };
  if (paired === 'release-delay') {
    await open();
    await page.getByText('Connect a GitHub repository').click();
    assert.equal(await page.getByRole('link', {name: 'Set up repository access on GitHub'}).getAttribute('href'),
      'https://github.com/apps/posnic-example/installations/new');
    await page.getByLabel('GitHub repository URL').fill(repository);
    await button('Connect with GitHub').click();
    const code = page.getByText(/DEMO-CODE/);
    const link = page.getByRole('link', { name: 'Open GitHub' });
    await code.waitFor();
    clock += 6000;
    await button('Check authorization').click();
    await page.getByText(/Wait 7 seconds/).waitFor();
    assert.ok(await code.isVisible());
    assert.ok(await link.isVisible());
    assert.equal(recentLookups, 0);
    clock += 7000;
    await button('Check authorization').click();
    await page.getByText(/Authorization succeeded.*Wait 12 seconds/).waitFor();
    assert.equal(await code.count(), 0);
    assert.equal(await link.count(), 0);
    assert.equal(await button('Check authorization').count(), 0);
    assert.equal(await button('Verify and review access').count(), 0);
    assert.ok(await button('Refresh releases').isEnabled());
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'GitHub-release-delay.png'),
        fullPage: true,
      });
    clock += 11000;
    await button('Refresh releases').click();
    await page.getByText(/Wait 1 second before/).waitFor();
    assert.equal(recentLookups, 1);
    clock += 1000;
    await button('Refresh releases').click();
    await button('Verify and review access').waitFor();
    assert.equal(recentLookups, 2);
    for (const expected of [
      /Connected to GitHub.*No published releases/,
      /Connected to GitHub.*No published releases/,
      /Connected to GitHub.*private pilot.*version lock/,
      /Connected to GitHub.*no eligible ZIP/i,
    ]) {
      const listed = page.waitForResponse((res) => res.url().endsWith('/github'));
      await button('Refresh releases').click();
      await listed;
      await page.getByText(expected).waitFor({ timeout: 4000 });
      assert.equal(await button('Verify and review access').count(), 0);
      assert.equal(await button('Check authorization').count(), 0);
      assert.ok(await button('Refresh releases').isEnabled());
      if (recentLookups === 4 && process.env.PRINT_EVIDENCE_DIR)
        await page.screenshot({
          path: path.join(process.env.PRINT_EVIDENCE_DIR, 'GitHub-unpublished.png'),
          fullPage: true,
        });
    }
    await button('Refresh releases').click();
    await button('Verify and review access').waitFor();
    assert.equal(recentLookups, 7);
    // GitHub access survives withdrawal, but stale approval and actions must not.
    const verify = button('Verify and review access');
    const refresh = button('Refresh releases');
    await page.getByText(/Not reviewed by Posnic/).waitFor({ timeout: 3000 });
    publish([{ ...releases[0], status: 'blocked' }]);
    await verify.press('Enter');
    await page.getByText(/Approval changed/).waitFor({ timeout: 3000 });
    assert.equal(await page.getByText(/Approved by Posnic ·/).count(), 0);
    assert.equal(await verify.count(), 0);
    assert.equal(await refresh.evaluate(el => el === document.activeElement), true);
    await refresh.press('Enter');
    await page.getByText(/Blocked · This release was withdrawn/).waitFor({ timeout: 3000 });
    assert.equal(await verify.count(), 0);
    assert.equal(await button('Save version lock').count(), 0);
    publish([releases[0]]);
    await refresh.click();
    await verify.waitFor({ timeout: 3000 });
    assert.equal(tokenRequests, 2);
    assert.equal(downloads, 0);
    assert.equal(queue.read(root), null);
    await button('Disconnect').click();
    await page.getByText(/Disconnected. Revoke/).waitFor();
    return;
  }
  if (paired === 'private-pilot') {
    const key = { license, branch_id: branchId, extensionId: id };
    const installs = db.collection('extension_installations');
    const states = db.collection('extension_namespaces');
    const locks = [];
    const { signReviews } = require('../scripts/sign-extension-reviews.cjs');
    const { pilotLock } = require('../scripts/export-extension-pilot-lock.cjs');
    const approve = async (entries) => {
      records = await signReviews({
        document: {
          kind: 'posnic-extension-reviews-v2',
          expiresAt: new Date(Date.now() + 120000).toISOString(),
          releases: entries,
        },
        loadArchive: (sha) => files.get(releases.find(r => r.sha256 === sha).assetId),
        privateKey, publicKey,
      });
    };
    await approve(releases);
    for (const r of releases) locks.push(pilotLock(records, publicKey, id, r.sha256));
    const connect = async (index, update = false, rolledBack = false) => {
      await open();
      await page.getByText('Connect a GitHub repository').click();
      if (update) {
        await button('Check updates for ' + id).click();
        await page.getByText(/paste the new version lock/).waitFor();
        assert.equal(await page.locator('textarea:focus').count(), 1);
        if (!rolledBack) await page.getByText(/No update in the catalogue/).waitFor();
      } else await page.getByLabel('GitHub repository URL').fill(repository);
      await page.getByLabel(/Optional extension manifest/).fill(JSON.stringify(locks[index]));
      await button('Connect with GitHub').click();
      await page.getByText(/DEMO-CODE/).waitFor();
      clock += 6000;
      await button('Check authorization').click();
      if (repositorySelection === 'all') return;
      if (rolledBack) await page.getByText(/Rolled back in this branch/).waitFor();
      else await page.getByText(/Private prerelease/).waitFor();
      assert.equal(recentLookups, 0);
    };
    const queuePilot = async (index) => {
      await connect(index, index > 0);
      if (index) await page.getByText(/Update from 1.0.0-rc.1/).waitFor();
      await button('Verify and review access').click();
      await button('Apply on next restart').waitFor();
      assert.equal(queue.read(root), null);
      if (index && process.env.PRINT_EVIDENCE_DIR)
        await page.screenshot({path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Pilot-access.png'), fullPage: true});
      await button('Apply on next restart').click();
      await page.getByText(/is ready to install/).waitFor();
      const pending = queue.read(root);
      assert.equal(pending.packageDigest, locks[index].extensions[id].packageDigest);
      assert.equal(pending.reviewedSource, true);
      assert.equal(pending.branchId, String(branchId));
    };
    const boot = async () => {
      await started?.release();
      started = await loader.initializeInstalledExtensions({ ...config, db });
    };
    await queuePilot(0);
    assert.equal(runtime.get(id), null);
    await boot();
    assert.deepEqual(started.failures, []);
    const first = await installs.findOne(key);
    assert.equal(first.version, releases[0].version);
    const data = { records: ['synthetic pilot order'] };
    await require('../api/src/services/extension-namespace').setEnabled(
      db,
      { license, branchId },
      runtime.get(id),
      { userId: String(actor), permissions: ['manage'] },
      true
    );
    assert.equal((await states.updateOne(key, { $set: { data } })).matchedCount, 1);
    const { visibleExtensions } = require('../api/src/services/extension-directory');
    const scope = { db, tenantContext: { licenseId: license, branchId } };
    const manager = { ...scope, user: { usertype: 'owner' } };
    const staff = { ...scope, user: { access: { extensions: { read: true } } } };
    assert.deepEqual((await visibleExtensions(manager)).extensions, []);
    assert.deepEqual((await visibleExtensions(staff, runtime, { includeBackground: true })).extensions, []);
    await page.evaluate(() => PosnicPro.extensions.showDataTablePage('installed'));
    const card = page.locator('article').filter({ hasText: first.version });
    await card.getByText('This extension runs without a separate page.').waitFor();
    assert.equal(await card.locator('a[href]').count(), 0);
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Background-manager.png'), fullPage: true });
    await card.getByText('Disable', { exact: true }).click();
    await card.getByText('Disabled', { exact: true }).waitFor();
    assert.equal((await states.findOne(key)).lifecycle.enabled, false);
    page.once('dialog', (dialog) => dialog.accept());
    await card.getByText('Remove from shop').click();
    await card.getByText('Removed · data retained').waitFor();
    assert.deepEqual((await states.findOne(key)).data, data);
    await card.getByText('Restore', { exact: true }).click();
    await card.getByText('Disabled', { exact: true }).waitFor();
    await card.getByText('Enable', { exact: true }).click();
    await card.getByText('Enabled', { exact: true }).waitFor();
    assert.equal((await states.findOne(key)).lifecycle.enabled, true);
    assert.deepEqual((await states.findOne(key)).data, data);
    // Expanding the GitHub grant must not replace an installed pilot, even
    // when the manager already saw an approved update in this session.
    const before = await installs.findOne(key);
    const workspaceBefore = await states.findOne(key);
    const downloadCount = downloads;
    async function verifyAccessHold() {
      await page.getByText(/Check the configured GitHub App/).waitFor();
      assert.equal(await button('Verify and review access').count(), 0);
      assert.equal(await page.getByText(/DEMO-CODE/).count(), 0);
      const retry = button('Connect with GitHub');
      assert.ok(await retry.isEnabled());
      assert.ok(await retry.evaluate(node => node === document.activeElement));
      assert.equal(await page.getByLabel('GitHub repository URL').inputValue(), repository);
      await page.locator('.px-lock-preview').getByText(id, { exact: true }).waitFor();
      await button('Edit JSON').press('Enter');
      const editor = page.getByLabel(/Optional extension manifest/);
      assert.ok(await editor.isEditable());
      assert.ok(await editor.evaluate(node => node === document.activeElement));
      assert.deepEqual(JSON.parse(await editor.inputValue()), locks[1]);
      assert.equal(downloads, downloadCount);
      assert.equal(queue.read(root), null);
      assert.deepEqual(await installs.findOne(key), before);
      assert.deepEqual(await states.findOne(key), workspaceBefore);
      assert.equal(runtime.get(id).packageDigest, first.packageDigest);
    }
    repositorySelection = 'all';
    await connect(1, true);
    await verifyAccessHold();
    repositorySelection = 'selected';
    await connect(1, true);
    contentsPermission = 'write';
    await button('Verify and review access').press('Enter');
    await verifyAccessHold();
    contentsPermission = 'read';
    await connect(1, true);
    selectedRepository = false;
    await button('Verify and review access').press('Enter');
    await verifyAccessHold();
    assert.equal(await page.getByText(/unrelated-private/).count(), 0);
    selectedRepository = true;
    await queuePilot(1);
    await approve([releases[0], {...releases[1], execution: undefined, status: 'blocked'}]);
    await boot();
    assert.ok(started.failures.length);
    assert.equal(runtime.get(id).packageDigest, first.packageDigest);
    await open();
    await page.getByText(/Installation paused/).waitFor();
    await button('Cancel queued installation').click();
    await page.getByText('Connect a GitHub repository').waitFor();
    assert.equal(queue.read(root), null);
    await approve(releases);
    await queuePilot(1);
    await boot();
    assert.deepEqual(started.failures, []);
    const second = await installs.findOne(key);
    assert.equal(second.previousApprovedDigest, first.packageDigest);
    assert.equal(second.packageDigest, locks[1].extensions[id].packageDigest);
    assert.deepEqual(second.accessConsent.permissions, ['orders.read']);
    assert.equal(runtime.get(id).packageDigest, second.packageDigest);
    await connect(1);
    await page.getByText(/Already installed in this branch/).waitFor();
    assert.equal(await button('Verify and review access').count(), 0);
    assert.equal(downloads, 3);
    assert.equal(queue.read(root), null);
    assert.deepEqual((await states.findOne(key)).data, data);
    assert.equal((await installs.findOne(key)).accessRevision, second.accessRevision);

    await open();
    await button('Recovery').click();
    await button('Disable and retain data').click();
    await button('Check for repair').waitFor();
    await button('Review previous version').click();
    await button('Restore on next restart').click();
    await page.getByText(/is ready to install/).waitFor();
    await boot();
    assert.deepEqual(started.failures, []);
    assert.equal(runtime.get(id).packageDigest, first.packageDigest);
    const restored = await installs.findOne(key);
    assert.equal(restored.accessConsent.packageDigest, first.packageDigest);
    assert.deepEqual(restored.accessConsent.permissions, first.accessConsent.permissions);
    assert.ok(restored.quarantinedDigests.includes(second.packageDigest));
    const workspace = await states.findOne(key);
    assert.equal(workspace.lifecycle.enabled, false);
    assert.deepEqual(workspace.data, data);
    assert.equal(await states.countDocuments(key), 1);
    for (const shortcut of [true, false]) {
      await connect(1, shortcut, true);
      assert.equal(await button('Verify and review access').count(), 0);
    }
    assert.equal(downloads, 3);
    assert.equal(queue.read(root), null);
    return;
  }
  if (paired === 'repository-lock' || paired === 'repository-upgrade') {
    const secondId = 'example.stock';
    const bytes = await zip(version, true, false, secondId);
    files.set(14, bytes);
    releases.push({
      ...releases[1], id: secondId, tag: 'stock-1', assetId: 14, asset: 'stock.zip',
      sha256: AssetUpdater.hash(bytes), packageDigest: await verifiedDigest(bytes),
    });
    publish(releases);
    const connect = async (input, matched = 0) => {
      await open();
      await page.getByText('Connect a GitHub repository').click();
      await page.getByLabel('GitHub repository URL').fill(repository);
      await page.getByLabel(/Optional extension manifest/).fill(input);
      await button('Connect with GitHub').click();
      await page.getByText(/DEMO-CODE/).waitFor();
      clock += 6000;
      await button('Check authorization').click();
      if (matched === 'mismatch') return;
      if (matched) {
        await page.getByText(/packages verified|Verify all 2 packages/).waitFor();
        assert.equal(await page.getByText(matched + ' of 2 packages verified.').count(), 1);
        assert.equal(await page.getByText(/Already installed in this branch/).count(), matched);
      } else await page.getByText(/Verify all 2 packages/).waitFor();
    };
    const ranges = JSON.stringify({
      schemaVersion: 1,
      extensions: {
        [id]: { repository, version: '^1.0.0', asset: 'orders.zip' },
        [secondId]: { repository, version: '~1.0.0', asset: 'stock.zip' },
        'example.other': { repository: repository + '-other', version, asset: 'elsewhere.zip' },
      },
    });
    const verify = button('Verify and review access');
    const save = button('Save repository lock');
    if (paired === 'repository-upgrade') {
      const installations = db.collection('extension_installations');
      const namespaces = db.collection('extension_namespaces');
      const key = { license, branch_id: branchId, extensionId: id };
      const data = { records: ['keep on failed upgrade'] };
      for (const [index, name] of [id, secondId].entries()) {
        await connect(ranges, index);
        for (let n = 0; n < 2 - index; n++) {
          await verify.first().click();
          await page.getByText((index + n + 1) + ' of 2 packages verified.').waitFor();
        }
        await button('Apply on next restart').first().click();
        await page.getByText(/is ready to install/).waitFor();
        assert.equal(queue.read(root).id, name);
        await started?.release();
        started = await loader.initializeInstalledExtensions({ ...config, db });
        assert.deepEqual(started.failures, []);
      }
      const parsed = [releases[1], releases[2]];
      await namespaces.updateOne(key, { $set: { data } }, { upsert: true });
      const originalEnv = process.env;
      process.env = { ...originalEnv, POSNIC_DESKTOP_VERSION: '1.10.0' };
      t.after(() => { process.env = originalEnv; });
      const next = await zip('1.0.2', true, false, id, '>=1.10.0');
      files.set(15, next);
      releases.push({ ...releases[1], version: '1.0.2', tag: 'v1.0.2', assetId: 15,
        sha256: AssetUpdater.hash(next), packageDigest: await verifiedDigest(next) });
      // Both packages already serve the branch. Withdrawal of the second
      // replacement must not switch the first pointer during startup.
      const stockUpgrade = await zip('1.0.2', true, false, secondId, '<1.11.0');
      files.set(16, stockUpgrade);
      releases.push({ ...releases[2], version: '1.0.2', tag: 'stock-2', assetId: 16,
        sha256: AssetUpdater.hash(stockUpgrade), packageDigest: await verifiedDigest(stockUpgrade) });
      publish(releases);
      await connect(ranges);
      await verify.first().click();
      await page.getByText('1 of 2 packages verified.').waitFor();
      await verify.last().click();
      await save.waitFor();
      await button('Apply on next restart').first().click();
      await page.getByText(/is ready to install/).waitFor();
      const upgrade = queue.read(root);
      assert.equal(upgrade.id, id);
      assert.equal(upgrade.version, '1.0.2');
      const existing = await installations.find({}).sort({ extensionId: 1 }).toArray();
      const status = async () => {
        const response = await fetch(origin + '/extensions/v1/installation/status');
        assert.equal(response.status, 200);
        const result = await response.json();
        assert.deepEqual(result.pending, { id, version: upgrade.version });
        return result.queueStatus;
      };
      assert.equal(await status(), undefined);
      // On a downgrade the queued target itself is incompatible.
      process.env.POSNIC_DESKTOP_VERSION = '1.9.0';
      assert.equal(await status(), 'review-required');
      assert.deepEqual(queue.read(root), upgrade);
      // An automatic POS upgrade between consent and restart makes only
      // the companion incompatible. Both active releases must survive.
      await started.release();
      process.env.POSNIC_DESKTOP_VERSION = '1.11.0';
      started = await loader.initializeInstalledExtensions({ ...config, db });
      assert.ok(started.failures.some(f => f.code === 'extension_github_selection_changed'));
      assert.deepEqual(started.loaded.sort(), [id, secondId].sort());
      for (const entry of parsed) {
        assert.equal(runtime.get(entry.id).packageDigest, entry.packageDigest);
        assert.equal(fs.readFileSync(path.join(root, entry.id, 'current'), 'utf8').trim(), entry.version);
      }
      assert.deepEqual(await installations.find({}).sort({ extensionId: 1 }).toArray(), existing);
      assert.deepEqual((await namespaces.findOne(key)).data, data);
      assert.deepEqual(queue.read(root), upgrade);
      assert.equal(await status(), 'review-required');
      await open();
      await page.getByText(/A selected package is incompatible with this version of Posnic/).waitFor();
      await page.getByText('Installed in this branch · 1.0.1').waitFor();
      assert.equal(await page.getByText(/is ready to install|choose Restart App/i).count(), 0);
      assert.equal(await button('Cancel queued installation').isEnabled(), true);
      process.env.POSNIC_DESKTOP_VERSION = '1.10.1';
      assert.equal(await status(), undefined);
      t.diagnostic('Host change held the incompatible companion and preserved the installed pair.');
      publish([...releases.slice(0, -1), { ...releases.at(-1), status: 'blocked' }]);
      await started.release();
      started = await loader.initializeInstalledExtensions({ ...config, db });
      assert.ok(started.failures.some(f => f.code === 'extension_github_selection_changed'));
      assert.deepEqual(started.loaded.sort(), [id, secondId].sort());
      for (const entry of parsed) {
        assert.equal(runtime.get(entry.id).packageDigest, entry.packageDigest);
        assert.equal(fs.readFileSync(path.join(root, entry.id, 'current'), 'utf8').trim(), entry.version);
      }
      assert.deepEqual(await installations.find({}).sort({ extensionId: 1 }).toArray(), existing);
      assert.deepEqual((await namespaces.findOne(key)).data, data);
      assert.deepEqual(queue.read(root), upgrade);
      // Interrupt after the pointer switch and before any consent is promoted.
      await started.release();
      started = undefined;
      publish(releases);
      const current = path.join(root, id, 'current');
      const previous = path.join(root, id, 'previous');
      const journal = path.join(root, id, 'activation.pending.json');
      assert.equal(fs.existsSync(previous), false);
      // Cancel while the locked release selection is being checked.
      const originalCheck = github.checkSelection;
      const requestFile = path.join(root, '.activation-request.json');
      const requeue = () => fs.writeFileSync(requestFile, JSON.stringify(upgrade), { flag: 'wx' });
      // A second operator cancels and requeues while the first waits for consent.
      const accessService = require('../api/src/services/extension-access');
      const cancelPending = accessService.cancelPending;
      for (const phase of ['before consent lookup', 'after consent cleanup']) {
        const concurrentCancel = t.mock.method(accessService, 'cancelPending', async (...args) => {
          queue.cancel({ root, scope: { license, branchId } });
          requeue();
          // Simulate cleanup returning after a new request has arrived.
          if (phase === 'before consent lookup') return cancelPending(...args);
        });
        try {
          const response = await fetch(origin + '/extensions/v1/installation/cancel', { method: 'POST' });
          assert.equal(concurrentCancel.mock.callCount(), 1);
          assert.equal(response.status, 409, phase);
          assert.deepEqual(queue.read(root), upgrade);
          assert.deepEqual(await installations.find({}).sort({ extensionId: 1 }).toArray(), existing);
        } finally {
          concurrentCancel.mock.restore();
        }
      }
      t.diagnostic('Stale cancellation preserved the replacement request and its pending grant.');
      for (const replace of [false, true]) {
        const cancellation = t.mock.method(github, 'checkSelection', async (...args) => {
          const checked = await originalCheck(...args);
          if (typeof checked === 'function') {
            queue.cancel({ root, scope: { license, branchId } });
            if (replace) requeue();
          }
          return checked;
        });
        try {
          await assert.rejects(queue.apply({ ...config, db }), { code: 'extension_install_queue_changed' });
        } finally {
          cancellation.mock.restore();
        }
        assert.deepEqual(queue.read(root), replace ? upgrade : null);
        assert.equal(fs.existsSync(journal), false);
        assert.equal(fs.readFileSync(current, 'utf8').trim(), parsed[0].version);
        assert.deepEqual(await installations.find({}).sort({ extensionId: 1 }).toArray(), existing);
        assert.deepEqual((await namespaces.findOne(key)).data, data);
        if (!replace) requeue();
      }
      t.diagnostic('Cancellation and identical requeue during review preserved the installed version and data.');
      const interrupt = () => assert.rejects(require('../api/src/services/extension-activation').activateStagedVersion({
        ...config, db, id, version: upgrade.version, requestedByShop: true, reviewedSource: true,
        enableScopes: [{ license: String(license), branchId: String(branchId) }],
        afterPointer() { throw Error('interrupted repository switch'); },
      }), /interrupted repository switch/);
      await interrupt();
      assert.equal(fs.readFileSync(current, 'utf8').trim(), upgrade.version);
      assert.equal(fs.existsSync(journal), true);
      const blocked = releases.map((entry, index) => index === releases.length - 1
        ? { ...entry, status: 'blocked' } : entry);
      // Loss of the old approval must never turn recovery into an implicit grant.
      publish(blocked.map(entry => entry === releases[1] ? { ...entry, status: 'blocked' } : entry));
      started = await loader.initializeInstalledExtensions({ ...config, db });
      assert.deepEqual(started.loaded, [secondId]);
      assert.equal(fs.existsSync(journal), true);
      await started.release();
      started = undefined;
      publish(blocked);
      started = await loader.initializeInstalledExtensions({ ...config, db });
      assert.ok(started.failures.some(f => f.code === 'extension_github_selection_changed'));
      assert.deepEqual(started.loaded.sort(), [id, secondId].sort());
      assert.equal(fs.readFileSync(current, 'utf8').trim(), parsed[0].version);
      assert.equal(fs.existsSync(previous), false);
      assert.equal(fs.existsSync(journal), false);
      assert.deepEqual(await installations.find({}).sort({ extensionId: 1 }).toArray(), existing);
      assert.deepEqual((await namespaces.findOne(key)).data, data);
      assert.deepEqual(queue.read(root), upgrade);
      assert.equal(await queue.reviewPending(db, root, upgrade), 'review-required');
      t.diagnostic('Interrupted switch restored only the approved previous pointer, preserving branch consent, saved data and the queued request.');
      // A target withdrawal is detected before the activation routine runs.
      await started.release();
      started = undefined;
      publish(releases);
      await interrupt();
      publish(releases.map(entry => entry === releases[3] ? { ...entry, status: 'blocked' } : entry));
      const assignments = db.collection('extension_device_assignments');
      const requireNew = { ...key, mode: 'required', packageDigest: upgrade.packageDigest };
      await assignments.insertOne(requireNew);
      const mustHold = async () => {
        started = await loader.initializeInstalledExtensions({ ...config, db });
        assert.deepEqual(started.loaded, [secondId]);
        assert.equal(fs.readFileSync(current, 'utf8').trim(), upgrade.version);
        assert.equal(fs.existsSync(journal), true);
        assert.deepEqual(queue.read(root), upgrade);
        await started.release();
        started = undefined;
      };
      await mustHold();
      await assignments.updateOne({ _id: requireNew._id }, { $set: { mode: 'optional' } });
      await installations.updateOne(key, { $set: { enabled: false } });
      await mustHold();
      await installations.updateOne(key, { $set: { enabled: true } });
      started = await loader.initializeInstalledExtensions({ ...config, db });
      assert.ok(started.failures.some(f => f.code === 'extension_release_withdrawn'));
      assert.deepEqual(started.loaded.sort(), [id, secondId].sort());
      assert.equal(fs.readFileSync(current, 'utf8').trim(), parsed[0].version);
      assert.equal(fs.existsSync(journal), false);
      assert.deepEqual(await installations.find({}).sort({ extensionId: 1 }).toArray(), existing);
      // Simulate loss of the first database acknowledgement. The consent
      // write committed, so the pre-switch snapshot is no longer authoritative.
      await started.release();
      started = undefined;
      publish(releases);
      const originalCollection = db.collection.bind(db);
      let promoted = 0;
      const failure = t.mock.method(db, 'collection', (name, ...options) => {
        const collection = originalCollection(name, ...options);
        if (name === 'extension_installations') {
          const update = collection.updateOne.bind(collection);
          collection.updateOne = async (filter, change, ...args) => {
            const result = await update(filter, change, ...args);
            if (change.$set?.accessConsent && result.matchedCount === 1) {
              promoted++;
              throw Error('lost acknowledgement');
            }
            return result;
          };
        }
        return collection;
      });
      try {
        await assert.rejects(queue.apply({ ...config, db }), /lost acknowledgement/);
      } finally { failure.mock.restore(); }
      assert.equal(promoted, 1);
      const committed = await installations.findOne(key);
      assert.equal(committed.version, upgrade.version);
      assert.equal(committed.pendingAccessConsent, undefined);
      assert.equal(committed.previousApprovedDigest, parsed[0].packageDigest);
      publish(blocked);
      started = await loader.initializeInstalledExtensions({ ...config, db });
      assert.deepEqual(started.loaded, [secondId]);
      assert.equal(fs.existsSync(journal), true);
      assert.equal(fs.readFileSync(current, 'utf8').trim(), upgrade.version);
      assert.deepEqual(await installations.findOne(key), committed);
      assert.throws(() => queue.cancel({ root, scope: { license, branchId } }), /recovery_required/);
      await started.release();
      started = undefined;
      publish(releases);
      started = await loader.initializeInstalledExtensions({ ...config, db });
      assert.deepEqual(started.failures, []);
      assert.deepEqual(started.loaded.sort(), [id, secondId].sort());
      assert.deepEqual(await installations.findOne(key), committed);
      assert.equal(fs.existsSync(journal), false);
      assert.equal(fs.readFileSync(previous, 'utf8').trim(), parsed[0].version);
      assert.equal(runtime.get(id).packageDigest, upgrade.packageDigest);
      assert.deepEqual((await namespaces.findOne(key)).data, data);
      t.diagnostic('Lost acknowledgement kept the promoted grant and journal until approval returned. Retry preserved consent history and data.');
      assert.equal(queue.read(root), null);
      t.diagnostic('Two installed versions remained loaded after withdrawal of the second replacement. No pointer or branch data changed.');
      return;
    }
    await connect(ranges);
    await verify.last().click();
    await page.getByText('1 of 2 packages verified.').waitFor();
    await button('Apply on next restart').click();
    await page.getByText(/Verify every package in this repository/).waitFor();
    assert.equal(queue.read(root), null);
    assert.equal(await db.collection('extension_installations').countDocuments(), 0);
    assert.equal(await save.count(), 0);
    await button('Refresh releases').click();
    await page.getByText(/Verify all 2 packages/).waitFor();
    await verify.first().click();
    await page.getByText('1 of 2 packages verified.').waitFor();
    assert.equal(await save.count(), 0);
    await verify.last().click();
    await save.waitFor();
    assert.equal(await button('Save version lock').count(), 2);
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Repository-lock.png'),
        fullPage: true,
      });
    const saved = (await readDownload(page, save, 'posnic-extensions.lock.json')).toString('utf8');
    const parsed = require('../api/src/services/extension-dependencies').parse(JSON.parse(saved));
    assert.deepEqual(parsed.map((p) => [p.id, p.assetId, p.sha256]), [
      [id, 13, releases[1].sha256], [secondId, 14, releases[2].sha256],
    ]);
    assert.ok(!saved.includes('fixture-only') && !saved.includes('DEMO-CODE'));
    const tagsBefore = tagLookups;
    const before = recentLookups;
    await connect(saved);
    assert.equal(tagLookups - tagsBefore, 2);
    assert.equal(recentLookups, before);
    assert.equal(await save.count(), 0);
    await verify.first().click();
    await page.getByText('1 of 2 packages verified.').waitFor();
    await verify.last().click();
    await save.waitFor();
    assert.equal(downloads, 5);
    assert.equal(queue.read(root), null);
    const installations = db.collection('extension_installations');
    assert.equal(await installations.countDocuments(), 0);
    // A ZIP receipt must not replace this branch's existing repository lock.
    const endpoint = origin + '/extensions/v1/installation/';
    const stagedZip = await fetch(endpoint + 'stage', {
      method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: files.get(13),
    });
    assert.equal(stagedZip.status, 200);
    const preview = await stagedZip.json();
    assert.match(preview.selectionDigest, /^[a-f0-9]{64}$/);
    assert.equal(preview.source, undefined);
    for (const selectionDigest of [undefined, '0'.repeat(64)]) {
      const refused = await fetch(endpoint + 'activate', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, version, archiveReview: preview.archiveReview, selectionDigest }),
      });
      assert.equal(refused.status, 409);
      assert.equal((await refused.json()).error.code, 'extension_github_selection_changed');
      assert.equal(queue.read(root), null);
      assert.equal(await installations.countDocuments(), 0);
    }
    const activate = async (expected, loaded) => {
      await button('Apply on next restart').first().click();
      await page.getByText(/is ready to install/).waitFor();
      assert.equal(queue.read(root).id, expected);
      await started?.release();
      started = undefined;
      if (expected === id) {
        const queued = queue.read(root);
        const before = await installations.find({}).toArray();
        const blocked = async () => {
          await assert.rejects(queue.apply({ ...config, db }), /selection changed/i);
          assert.deepEqual(queue.read(root), queued);
          assert.deepEqual(await installations.find({}).toArray(), before);
          for (const name of [id, secondId]) {
            assert.equal(fs.existsSync(path.join(root, name, 'current')), false);
            assert.equal(fs.existsSync(path.join(root, name, 'activation.pending.json')), false);
          }
        };
        // Exercise a pre-upgrade pin whose verified identity lives on the parent.
        const parent = { license, branch_id: branchId, extensionId: id, packageDigest: queued.packageDigest };
        const stripped = await db.collection('extension_release_pins').updateOne(parent,
          { $unset: { 'source.packageDigest': '' } });
        assert.equal(stripped.matchedCount, 1);
        assert.equal(await queue.reviewPending(db, root, queued), undefined);
        // A separately approved archive may authorize the same worker, but
        // cannot stand in for the exact GitHub source selected by this shop.
        for (const index of [1, 2]) {
          const chosen = releases[index];
          const changed = releases.map(row => row === chosen
            ? { ...row, packageDigest: 'e'.repeat(64) } : row);
          publish([...changed, {
            id: chosen.id, version: chosen.version, packageDigest: chosen.packageDigest,
            sha256: 'a'.repeat(64), source: 'archive', execution: 'trusted-node-v1', status: 'approved',
          }]);
          assert.equal(await queue.reviewPending(db, root, queued), 'review-required', chosen.id);
          if (index === 1) {
            await assert.rejects(queue.apply({ ...config, db }), /Release approval unavailable/);
            assert.deepEqual(queue.read(root), queued);
            assert.deepEqual(await installations.find({}).toArray(), before);
            assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
          } else await blocked();
        }
        publish([...releases.slice(0, 2), { ...releases[2], status: 'blocked' }]);
        assert.equal(await queue.reviewPending(db, root, queued), 'review-required');
        await blocked();
        publish(releases);
        const pins = db.collection('extension_release_pins');
        const filter = { license, branch_id: branchId, extensionId: secondId };
        const pin = await pins.findOne(filter);
        await pins.updateOne(filter, { $set: { branch_id: new ObjectId() } });
        await blocked();
        await pins.updateOne({ _id: pin._id }, { $set: { branch_id: branchId } });
        const payments = db.collection('extension_payments');
        const payment = { extensionId: secondId, status: 'captured', branch_id: new ObjectId() };
        await payments.insertOne(payment);
        assert.equal(await queue.reviewPending(db, root, queued), 'waiting-checkout');
        await assert.rejects(queue.apply({ ...config, db }), { code: 'extension_activation_checkout_pending' });
        assert.deepEqual(await payments.findOne({ _id: payment._id }), payment);
        assert.deepEqual(queue.read(root), queued);
        await payments.updateOne({ _id: payment._id }, { $set: { status: 'paid' } });
        const states = db.collection('extension_namespaces');
        const state = { extensionId: secondId, branch_id: new ObjectId(), pending: true,
          data: { records: ['retain'] } };
        await states.insertOne(state);
        await blocked();
        assert.deepEqual(await states.findOne({ _id: state._id }), state);
        await states.updateOne({ _id: state._id }, { $unset: { pending: '' }, $set: { 'data.version': 73 } });
        await blocked();
        assert.deepEqual((await states.findOne({ _id: state._id })).data, { ...state.data, version: 73 });
        await states.updateOne({ _id: state._id }, { $unset: { 'data.version': '' } });
        const file = path.join(root, secondId, 'versions', releases[2].version, 'extension.json');
        const original = fs.readFileSync(file);
        fs.appendFileSync(file, ' ');
        await blocked();
        fs.writeFileSync(file, original);
        assert.equal(await queue.reviewPending(db, root, queued), undefined);
      }
      if (expected === secondId) {
        const queued = queue.read(root);
        const held = async () => {
          assert.equal(await queue.reviewPending(db, root, queued), 'review-required');
          await assert.rejects(queue.apply({ ...config, db }), /selection changed/i);
          assert.deepEqual(queue.read(root), queued);
          assert.equal(fs.existsSync(path.join(root, secondId, 'current')), false);
          assert.equal(fs.readFileSync(path.join(root, id, 'current'), 'utf8').trim(), first.version);
          assert.deepEqual((await namespaces.findOne(key)).data, data);
        };
        await namespaces.updateOne(key, { $set: { 'lifecycle.installed': false } });
        await held();
        await namespaces.updateOne(key, { $set: { 'lifecycle.installed': true } });
        await installations.updateOne(key, { $set: { enabled: false } });
        await held();
        await installations.updateOne(key, { $set: { enabled: true, 'accessConsent.revoked': true } });
        await held();
        await installations.updateOne(key, { $set: { 'accessConsent.revoked': false } });
        const pins = db.collection('extension_release_pins');
        const filter = { ...key, extensionId: secondId, packageDigest: queued.packageDigest };
        const savedSource = (await pins.findOne(filter)).source;
        await pins.updateOne(filter, { $unset: { 'source.reused': '' } });
        await held();
        const alternate = { ...releases[2], tag: 'alternate-1.0.1', assetId: 99 };
        publish([releases[0], releases[1], alternate]);
        await pins.updateOne(filter, { $set: { source: { ...savedSource, tag: alternate.tag, assetId: alternate.assetId } } });
        await held();
        publish(releases);
        await pins.updateOne(filter, { $set: { source: savedSource } });
        const file = path.join(root, id, 'versions', first.version, 'extension.json');
        const original = fs.readFileSync(file);
        fs.appendFileSync(file, ' ');
        await assert.rejects(queue.apply({ ...config, db }), /selection changed/i);
        assert.deepEqual(queue.read(root), queued);
        assert.equal(fs.existsSync(path.join(root, secondId, 'current')), false);
        fs.writeFileSync(file, original);
        publish([releases[0], { ...releases[1], status: 'blocked' }, releases[2]]);
        await held();
        publish(releases);
        assert.equal(await queue.reviewPending(db, root, queued), undefined);
      }
      started = await loader.initializeInstalledExtensions({ ...config, db });
      assert.deepEqual(started.failures, []);
      assert.deepEqual(started.loaded.sort(), loaded.slice().sort());
      assert.equal(queue.read(root), null);
      for (const name of loaded) {
        const pin = parsed.find((entry) => entry.id === name);
        assert.equal(runtime.get(name).packageDigest, pin.packageDigest);
      }
    };
    await activate(id, [id]);
    const key = { license, branch_id: branchId, extensionId: id };
    const first = await installations.findOne(key);
    const data = { records: ['preserve-on-replay'] };
    const namespaces = db.collection('extension_namespaces');
    await namespaces.updateOne(key, { $set: { data } }, { upsert: true });
    await connect(ranges, 1);
    assert.equal(await verify.count(), 1);
    const installedPin = button('Save version lock');
    assert.equal(await installedPin.count(), 1);
    assert.deepEqual(JSON.parse((await readDownload(page, installedPin, 'posnic-extensions.lock.json')).toString('utf8')),
      { schemaVersion: 1, extensions: { [id]: JSON.parse(saved).extensions[id] } });
    assert.equal(downloads, 5);
    assert.equal(queue.read(root), null);
    await connect(saved, 1);
    assert.equal(await verify.count(), 1);
    assert.equal(downloads, 5);
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Repository-lock-resume.png'),
        fullPage: true,
      });
    // Another manager removed the installed sibling while the tab was open.
    await namespaces.updateOne(key, { $set: { 'lifecycle.installed': false } });
    await verify.click();
    await page.getByText(/An installed package or its approval changed/).waitFor();
    assert.equal(await verify.count(), 0);
    assert.equal(await installedPin.count(), 0);
    assert.equal(await save.count(), 0);
    assert.equal(downloads, 5);
    assert.equal(queue.read(root), null);
    const refresh = button('Refresh releases');
    assert.ok(await refresh.evaluate(el => el === document.activeElement));
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Repository-selection-changed.png'),
        fullPage: true,
      });
    await namespaces.updateOne(key, { $set: { 'lifecycle.installed': true } });
    await refresh.press('Enter');
    await page.getByText('1 of 2 packages verified.').waitFor();
    await verify.click();
    await save.waitFor();
    await activate(secondId, [id, secondId]);
    await connect(saved, 2);
    assert.equal(await verify.count(), 0);
    assert.equal(await button('Apply on next restart').count(), 0);
    assert.equal(downloads, 6);
    assert.equal(recentLookups, before + 1);
    await connect(ranges, 2);
    assert.equal(await verify.count(), 0);
    assert.equal(await button('Apply on next restart').count(), 0);
    assert.deepEqual(JSON.parse((await readDownload(page, save, 'posnic-extensions.lock.json')).toString('utf8')),
      JSON.parse(saved));
    assert.equal(downloads, 6);
    // Installing a compatible version must not conceal a newer approved one.
    const next = await zip('1.0.2', true);
    files.set(15, next);
    releases.push({ ...releases[1], version: '1.0.2', tag: 'v1.0.2', assetId: 15,
      sha256: AssetUpdater.hash(next), packageDigest: await verifiedDigest(next) });
    publish(releases);
    await connect(ranges, 1);
    assert.equal(await verify.count(), 1);
    assert.match(await page.locator('.px-release').filter({ has: verify }).innerText(), /1\.0\.2/);
    assert.equal(downloads, 6);
    await connect(saved, 2);
    assert.equal(await installations.countDocuments(), 2);
    assert.equal((await installations.findOne(key)).accessRevision, first.accessRevision);
    assert.deepEqual((await namespaces.findOne(key)).data, data);
    assert.equal(queue.read(root), null);
    publish([releases[0], { ...releases[1], status: 'blocked' }, releases[2]]);
    await button('Refresh releases').click();
    await page.getByText(/Posnic approval for a locked release is missing or withdrawn/).waitFor();
    assert.equal(await page.getByText(/Already installed in this branch/).count(), 0);
    assert.equal(await save.count(), 0);
    assert.equal(downloads, 6);
    assert.equal(runtime.get(id).packageDigest, first.packageDigest);
    assert.equal(runtime.get(secondId).packageDigest, parsed[1].packageDigest);
    publish(releases);
    // Same version, different pin must not be reported as installed.
    const mismatch = JSON.parse(saved);
    mismatch.extensions[id].packageDigest = 'f'.repeat(64);
    const beforeMismatch = downloads;
    await connect(JSON.stringify(mismatch), 'mismatch');
    await page.getByText(/Locked package identity changed/).waitFor({ timeout: 4000 });
    assert.equal(downloads, beforeMismatch);
    assert.equal(await verify.count(), 0);
    assert.equal(await page.getByText(/Approved by Posnic ·/).count(), 0);
    assert.equal(await button('Save repository lock').count(), 0);
    assert.equal(queue.read(root), null);
    assert.deepEqual((await namespaces.findOne(key)).data, data);
    // Repeated reviews can reach the local request ceiling. The manager
    // must see a usable error, with no pending request or repeated download.
    const priorDownloads = downloads;
    for (let i = 0; i < 5; i++) {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/installation/github')),
        refresh.click(),
      ]);
      if (response.status() === 429) {
        assert.ok(Number(response.headers()['retry-after']) > 0);
        assert.equal(response.headers()['cache-control'], 'no-store');
        break;
      }
      await page.getByText(/Locked package identity changed/).waitFor({ timeout: 4000 });
      assert.equal(await verify.count(), 0);
    }
    await page.getByText(/Too many repository requests/).waitFor({ timeout: 4000 });
    assert.equal(await refresh.isEnabled(), true);
    assert.equal(downloads, priorDownloads);
    assert.equal(queue.read(root), null);
    return;
  }
  if (paired) {
    const policy = require('../api/src/services/extension-device-policy');
    const sibling = new ObjectId();
    await db.collection('branches').insertOne({ _id: sibling, license });
    const base = 'https://example.test/v1/extension-releases/';
    const source = { publicKey, authorization: { url: base + 'catalogue', token: 'fixture' } };
    const offline = paired === 'kit' || paired === 'kit-recovery' || paired === 'kit-lock';
    const partial = paired === 'partial';
    const scheduled = paired === 'scheduled';
    const inventory = paired === 'paired-inventory';
    const retryDelivery = paired === 'staggered-retry';
    const managed = paired === 'replica' || paired === 'staggered' || retryDelivery || inventory || scheduled;
    const mixed = managed || offline || paired === 'mixed' || partial;
    const mode = mixed ? 'required' : paired;
    const otherId = 'example.deliveries';
    const otherBytes = mixed && (await zip(version, true, false, otherId));
    const otherRelease = mixed && AssetUpdater.hash(otherBytes);
    const suggestedId = 'example.reports';
    const suggestedRelease =
      mixed && AssetUpdater.hash(await zip(version, true, false, suggestedId));
    const releaseId = releases[1].sha256;
    const payload = JSON.stringify({
      schemaVersion: 1,
      extensions: [
        {
          id,
          version,
          sha256: releaseId,
          allowOfflineKit: offline,
          posnicVersions: '*',
          url: base + id + '/' + releaseId + '/bundle',
        },
        ...(mixed
          ? [
              {
                id: suggestedId,
                version,
                sha256: suggestedRelease,
                posnicVersions: '*',
                url: base + suggestedId + '/' + suggestedRelease + '/bundle',
              },
              {
                id: otherId,
                version,
                sha256: otherRelease,
                allowOfflineKit: offline,
                posnicVersions: '*',
                url: base + otherId + '/' + otherRelease + '/bundle',
              },
            ]
          : []),
      ],
      appReleases: [],
      expiresAt: new Date(Date.now() + 60000),
    });
    const assignment = {
      license: String(license),
      branchId: String(branchId),
      extensionId: id,
      mode,
      ...(mode === 'required'
        ? { revision: 1 }
        : { revision: 0, ownerRevision: 1, ownerAssigned: true }),
      releaseId,
      catalogue: {
        payload,
        signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
      },
    };
    const second = {
      ...assignment,
      extensionId: otherId,
      releaseId: otherRelease,
      mode: 'optional',
      revision: 0,
      ownerAssigned: true,
      ownerRevision: 1,
    };
    const suggested = {
      ...assignment,
      extensionId: suggestedId,
      mode: 'recommended',
      releaseId: suggestedRelease,
    };
    let connected = false;
    const reports = [];
    const extraAssignments = [];
    let gatewayCalls = 0;
    const gateway = async (url, options) => {
      gatewayCalls++;
      if (!connected) throw Error('offline');
      if (inventory && String(url) === base + 'assignments')
        return Response.json({
          assignments: [assignment, { ...assignment, branchId: String(sibling) }],
          review: records,
        });
      if (String(url) === base + 'assignments')
        return Response.json({
          assignments: [
            assignment,
            { ...assignment, branchId: String(sibling) },
            ...(mixed ? [second, suggested] : []),
            ...extraAssignments,
          ],
        });
      assert.equal(String(url), base + 'reports');
      reports.push(JSON.parse(options.body));
      return Response.json({});
    };
    const requests = [];
    download.mock.mockImplementation(async (url) => {
      const target = mixed && url.includes('/' + otherId + '/') ? otherId : id;
      requests.push(target);
      if ((partial || retryDelivery) && requests.length === 1) throw Error('interrupted transfer');
      return target === otherId ? otherBytes : files.get(13);
    });
    publish(
      mixed
        ? [
            ...releases,
            { ...releases[1], id: otherId, packageDigest: await verifiedDigest(otherBytes), sha256: otherRelease, repository: 'example/deliveries' },
          ]
        : releases
    );
    if (inventory) {
      const env = process.env;
      process.env = { ...env, POSNIC_EXTENSIONS_ROOT: root, POSNIC_EXTENSION_POLICY_SYNC: '1' };
      delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
      t.after(() => { process.env = env; });
      t.mock.method(review, 'issuerKey', () => publicKey);
      review.approvals.mock.restore();
      publish([{ id, version, sha256: releaseId, packageDigest: releases[1].packageDigest,
        source: 'archive', execution: 'trusted-node-v1', status: 'approved' }]);
    }
    let watcher, periodic, replaceKit;
    let outbound = 0;
    if (offline) {
      const kit = path.join(root, '.kit');
      fs.mkdirSync(kit);
      const policyKeys = crypto.generateKeyPairSync('ed25519');
      const keyFile = path.join(root, '.policy.pem');
      const pem = (key) => key.export({ type: 'spki', format: 'pem' });
      config.publicKey = pem(publicKey);
      fs.writeFileSync(keyFile, pem(policyKeys.publicKey));
      const issuedAt = Date.now();
      const contents = JSON.stringify({
        kind: 'posnic.extension-kit.v1',
        issuedAt,
        expiresAt: issuedAt + 60000,
        license: String(license),
        branchId: String(branchId),
        assignments: [assignment, second, suggested],
      });
      fs.writeFileSync(
        path.join(kit, 'kit.json'),
        JSON.stringify({
          payload: contents,
          signature: crypto
            .sign(null, Buffer.from(contents), policyKeys.privateKey)
            .toString('base64'),
        })
      );
      replaceKit = () => {
        const payload = JSON.stringify({ ...JSON.parse(contents),
          assignments: [assignment, { ...second, revision: second.revision + 1, mode: 'optional' }, suggested] });
        fs.writeFileSync(path.join(kit, 'kit.json'), JSON.stringify({
          payload, signature: crypto.sign(null, Buffer.from(payload), policyKeys.privateKey).toString('base64'),
        }));
      };
      fs.writeFileSync(path.join(kit, releaseId + '.zip'), files.get(13));
      fs.writeFileSync(path.join(kit, otherRelease + '.zip'), otherBytes);
      for (const [name, value] of Object.entries({
        POSNIC_EXTENSION_KIT_DIR: kit,
        POSNIC_EXTENSION_POLICY_PUBLIC_KEY_FILE: keyFile,
        POSNIC_EXTENSION_POLICY_SYNC: '0',
      })) {
        const previous = process.env[name];
        process.env[name] = value;
        t.after(() => {
          if (previous === undefined) delete process.env[name];
          else process.env[name] = previous;
        });
      }
      t.mock.method(global, 'fetch', async () => {
        outbound++;
        throw Error('offline');
      });
    } else {
      let fixture, nextCheck, nextDelay;
      if (managed) {
        fixture = require('./helpers/extension-managed-fixture.cjs')(root, db, [branchId]);
        t.after(fixture.restore);
        connected = !scheduled;
      }
      const watch = (database, options) => policy.watch(database, {
        ...options,
        ...(managed && {
          schedule(fn, delay) {
            assert.ok(!nextCheck && delay > 0 && (delay <= 60000 || (scheduled && delay === 900000)));
            nextDelay = delay;
            nextCheck = fn;
            return {};
          },
        }),
        interval: scheduled ? 15 : 0,
        warn: () => {},
        run: (database, scope) =>
          policy.syncAssignments(database, source, config, gateway, undefined, scope),
      });
      if (scheduled) {
        // A cloud setup with existing users navigates straight to login.
        // Start the real watcher through the download check, without
        // injecting the separate local shop's load-page event.
        const host = require('./helpers/extension-setup-delivery.cjs')({
          root, db,
          env: { POSNIC_EXTENSION_POLICY_SYNC: '1', POSNIC_EXTENSION_CLOUD_CONFIG: 'fixture' },
          watch(database, options) {
            assert.equal(database, db);
            assert.equal(options.manual, true);
            assert.equal(options.active(), true);
            assert.equal(watcher, undefined);
            watcher = watch(database, options);
            return watcher;
          },
        });
        assert.equal((await host.check()).users, 0);
        assert.equal(watcher, undefined);
        await db.collection('users').insertOne({ _id: actor, license });
        assert.equal((await host.check()).users, 1);
        assert.ok(watcher);
        assert.deepEqual(host.calls, ['connectors']);
        t.after(() => host.events.get('will-quit')());
      } else {
        watcher = watch(db, { manual: true });
        t.after(() => watcher.stop());
      }
      await watcher.ready;
      if (managed) {
        assert.equal(gatewayCalls, 0);
        const tick = async () => {
          const check = nextCheck;
          nextCheck = undefined;
          await check();
        };
        if (inventory) {
          await db.collection('branches').deleteOne({ _id: sibling });
          await fixture.ready([branchId, sibling]);
          await tick();
          assert.equal(gatewayCalls, 1);
          assert.deepEqual(reports, []);
          assert.deepEqual(requests, []);
          assert.equal(fs.existsSync(path.join(root, '.kit-review.json')), false);
          await tick();
          assert.equal(gatewayCalls, 1);
          await db.collection('branches').insertOne({ _id: sibling, license });
          await tick();
          assert.equal(nextCheck, undefined);
          assert.equal(fs.existsSync(path.join(root, '.kit-review.json')), true);
          assert.deepEqual(reports.map(r => r.branchId), [String(branchId), String(sibling)]);
          assert.deepEqual(reports.map(r => r.state), ['needs-approval', 'needs-approval']);
          assert.equal(await db.collection('extension_installations').countDocuments({ enabled: true }), 0);
          for (const outlet of [branchId, sibling])
            assert.equal(await policy.required(db, { license, branchId: outlet }, id), true);
          assert.equal(queue.read(root), null);
          return;
        }
        if (paired === 'staggered' || retryDelivery) {
          // Only one branch exists when the sync agent marks both ready.
          await db.collection('branches').deleteOne({ _id: sibling });
          await fixture.ready([branchId, sibling]);
          await tick();
          assert.deepEqual(requests, [id, otherId]);
          assert.deepEqual(reports.map(r => r.branchId), Array(3).fill(String(branchId)));
          if (retryDelivery) {
            assert.equal(reports[0].state, 'unavailable');
            assert.equal(await policy.required(db, { license, branchId }, id), true);
            assert.equal(queue.read(root), null);
          }
          const before = gatewayCalls;
          assert.equal(typeof nextCheck, 'function', 'the late branch still needs a startup check');
          await tick();
          assert.equal(gatewayCalls, before, 'waiting on a local branch must not poll the gateway');
          await db.collection('branches').insertOne({ _id: sibling, license });
          await tick();
          assert.equal(nextCheck, undefined);
          assert.equal(gatewayCalls, before + (retryDelivery ? 3 : 2));
          assert.deepEqual(reports.map(r => r.branchId), [
            ...Array(retryDelivery ? 4 : 3).fill(String(branchId)), String(sibling),
          ]);
          if (retryDelivery) {
            assert.equal(reports[3].extensionId, id);
            assert.equal(reports[3].state, 'needs-approval');
            assert.equal(requests.filter(name => name === otherId).length, 1);
            assert.equal(await db.collection('extension_installations').countDocuments({ enabled: true }), 0);
          }
          assert.equal(reports.at(-1).state, 'needs-approval');
          assert.equal(await policy.required(db, { license, branchId: sibling }, id), true);
          assert.equal(await policy.required(db, { license, branchId: sibling }, otherId), false);
          assert.equal(queue.read(root), null);
          return;
        }
        await fixture.ready([branchId], 2); // mismatched revision
        await tick();
        await fixture.ready([]);
        await tick();
        assert.equal(gatewayCalls, 0);
        await fixture.ready([branchId]);
        // The local branch can arrive after its assignment. An unrelated
        // branch already exists and must not consume the startup check.
        const localBranch = await db.collection('branches').findOne({ _id: branchId });
        await db.collection('branches').deleteOne({ _id: branchId });
        await tick();
        assert.equal(gatewayCalls, 0);
        await db.collection('branches').insertOne(localBranch);
        await tick();
        if (scheduled) {
          assert.equal(gatewayCalls, 1);
          assert.deepEqual(requests, []);
          assert.equal(queue.read(root), null);
          connected = true;
          periodic = async (expectedReports = 3) => {
            const before = gatewayCalls;
            assert.equal(nextDelay, 900000);
            await fixture.ready([], 2);
            await tick();
            assert.equal(gatewayCalls, before);
            assert.equal(nextDelay, 5000);
            await tick();
            assert.equal(nextDelay, 10000);
            assert.equal(gatewayCalls, before);
            await fixture.ready([branchId]);
            await tick();
            assert.equal(nextDelay, 900000);
            assert.equal(gatewayCalls, before + 1 + (connected ? expectedReports : 0));
          };
          await periodic();
        } else assert.equal(nextCheck, undefined);
        assert.deepEqual(requests, [id, otherId]);
        assert.deepEqual(reports.map((r) => r.state), ['needs-approval', 'needs-approval', 'recommended']);
        assert.ok(reports.every((r) => r.branchId === String(branchId)));
        assert.equal(queue.read(root), null);
      }
    }
    await open();
    const retry = button(offline ? 'Check offline setup kit' : 'Check branch assignments');
    const consent = button(
      mode === 'required' ? 'Review required extension' : 'Review assigned extension'
    );
    if (!offline && !managed) {
      await retry.click();
      await page.getByText(/Could not check assignments/).waitFor();
      assert.equal(download.mock.callCount(), 0);
      connected = true;
    }
    if (paired === 'required') {
      // Even identical copies cannot authorize a first download. The sibling
      // branch in the same feed must not prevent a subsequent clean retry.
      extraAssignments.push({ ...assignment });
      await retry.click();
      await page.getByText(/Some assignments need attention/).waitFor();
      assert.equal(await consent.count(), 0);
      assert.deepEqual(requests, []);
      assert.deepEqual(reports, []);
      assert.equal(await db.collection('extension_device_assignments').countDocuments(), 0);
      assert.equal(queue.read(root), null);
      extraAssignments.length = 0;
    }
    if (partial) {
      await retry.click();
      await page.getByText(/Some assignments need attention/).waitFor();
      await button('Review assigned extension').waitFor();
      assert.deepEqual(requests, [id, otherId]);
      assert.deepEqual(
        reports.map((row) => [row.extensionId, row.state]),
        [
          [id, 'unavailable'],
          [otherId, 'needs-approval'],
          [suggestedId, 'recommended'],
        ]
      );
      await page.getByText(/example.orders 1.0.1 · Required by Posnic · unavailable/).waitFor();
      assert.equal(await consent.count(), 0);
      assert.equal(queue.read(root), null);
      assert.equal(fs.existsSync(path.join(root, id)), false);
      assert.equal(await db.collection('extension_installations').countDocuments(), 0);
    }
    if (offline) {
      // A withdrawal for a different ZIP containing the same signed package
      // must stop the entire kit before the first assignment is written.
      const { readExtensionArchive } = require('../api/src/services/extension-archive');
      const repacked = await zip(version, true, true, otherId);
      const digest = async (bytes) =>
        (await readExtensionArchive(bytes, { ...config, capabilities: runtime.capabilities })).packageDigest;
      const packageDigest = await digest(repacked);
      assert.equal(packageDigest, await digest(otherBytes));
      assert.notEqual(AssetUpdater.hash(repacked), otherRelease);
      const allowed = records;
      publish([{ ...releases[1], id: otherId, repository: 'example/deliveries',
        status: 'blocked', packageDigest, sha256: AssetUpdater.hash(repacked) }]);
      const rejectKit = async (message) => {
        const response = page.waitForResponse((res) => res.url().endsWith('/installation/offline-kit'));
        await retry.click();
        assert.equal((await response).status(), 409);
        await page.getByText(message).waitFor();
        assert.equal(await db.collection('extension_device_assignments').countDocuments(), 0);
        assert.equal(fs.existsSync(path.join(root, id)), false);
        assert.equal(fs.existsSync(path.join(root, otherId)), false);
        assert.equal(queue.read(root), null);
      };
      await rejectKit(/kit contains a withdrawn release/);
      records = allowed;
      const previousFile = process.env.POSNIC_EXTENSION_REVIEWS_FILE;
      try {
        process.env.POSNIC_EXTENSION_REVIEWS_FILE = path.join(root, 'missing-approval.json');
        review.approvals.mock.mockImplementationOnce(() => null);
        await rejectKit(/Refresh the signed approval list/);
      } finally {
        if (previousFile === undefined) delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
        else process.env.POSNIC_EXTENSION_REVIEWS_FILE = previousFile;
      }
      // Disconnect the kit between two real reconciliations. Do not discard
      // the first verified result or stage the second on stale instructions.
      const kitFile = path.join(process.env.POSNIC_EXTENSION_KIT_DIR, 'kit.json');
      const originalKit = fs.readFileSync(kitFile);
      const reconcile = policy.reconcile;
      let completed = 0;
      const interrupt = t.mock.method(policy, 'reconcile', async (...args) => {
        const result = await reconcile(...args);
        if (++completed === 1) fs.writeFileSync(kitFile, 'offline');
        return result;
      });
      try {
        const response = page.waitForResponse(res => res.url().endsWith('/installation/offline-kit'));
        await retry.click();
        assert.equal((await response).status(), 409);
        await page.getByText(/Review existing assignments before retrying/).waitFor();
        assert.equal(completed, 1);
        const saved = await db.collection('extension_device_assignments').find({}).toArray();
        assert.equal(saved.length, 1);
        assert.equal(saved[0].extensionId, id);
        assert.equal(saved[0].state, 'needs-approval');
        assert.equal(fs.existsSync(path.join(root, otherId)), false);
        assert.equal(queue.read(root), null);
        assert.equal(outbound, 0);
        assert.ok(await retry.isEnabled());
        t.diagnostic('Interrupted kit retained one pending approval, staged no second package and allowed retry.');
      } finally {
        interrupt.mock.restore();
        fs.writeFileSync(kitFile, originalKit);
      }
    }
    if (!managed) await retry.click();
    await consent.waitFor();
    if (mixed) {
      const assigned = button('Review assigned extension');
      await assigned.waitFor();
      assert.deepEqual(requests, offline ? [] : partial ? [id, otherId, id] : [id, otherId]);
      feed.configuration.mock.mockImplementation(() => source);
      const boot = async (expected, hold) => {
        const queued = queue.read(root);
        await started?.release();
        const pairedFetch = offline ? null : t.mock.method(global, 'fetch', gateway);
        try {
          started = await loader.initializeInstalledExtensions({
            ...config,
            db,
            desktopPolicy: offline ? 'kit' : 'paired',
          });
        } finally {
          pairedFetch?.mock.restore();
        }
        assert.deepEqual(started.failures, hold ? [{ code: hold }] : []);
        assert.deepEqual(started.loaded.sort(), expected.slice().sort());
        assert.deepEqual(queue.read(root), hold ? queued : null);
      };
      const approve = async (buttonToUse, expected) => {
        await buttonToUse.click();
        await button('Apply on next restart').click();
        await page.getByText(/is ready to install/).waitFor();
        assert.equal(queue.read(root).id, expected);
      };
      const refresh = async () => {
        if (scheduled) {
          await periodic();
          return open();
        }
        await open();
        await retry.waitFor();
        const previous = await retry.elementHandle();
        await retry.click();
        await previous.waitForElementState('hidden');
        await retry.waitFor();
      };
      await boot([]);
      assert.equal(runtime.get(otherId), null);
      if (paired === 'kit-lock') {
        const { lock } = require('../api/src/services/extension-dependencies');
        const selected = lock(releases[1], releases[1].packageDigest);
        const companion = lock({
          ...releases[1], id: otherId, assetId: 14, asset: 'deliveries.zip', sha256: otherRelease,
        }, await verifiedDigest(otherBytes));
        Object.assign(selected.extensions, companion.extensions);
        const file = path.join(root, 'posnic-extensions.lock.json');
        const previous = process.env.POSNIC_EXTENSION_LOCK_FILE;
        t.after(() => {
          if (previous === undefined) delete process.env.POSNIC_EXTENSION_LOCK_FILE;
          else process.env.POSNIC_EXTENSION_LOCK_FILE = previous;
        });
        process.env.POSNIC_EXTENSION_LOCK_FILE = file;
        const bytes = JSON.stringify(selected);
        const installations = db.collection('extension_installations');
        const pins = db.collection('extension_release_pins');
        assert.equal(await pins.countDocuments(), 0);
        await consent.click();
        const apply = button('Apply on next restart');
        for (const patch of [
          { sha256: 'b'.repeat(64) }, { packageDigest: 'c'.repeat(64) }, { version: '^1.0.0' },
        ]) {
          const invalid = JSON.parse(bytes);
          Object.assign(invalid.extensions[otherId], patch);
          fs.writeFileSync(file, JSON.stringify(invalid));
          const response = page.waitForResponse(r => r.url().endsWith('/installation/activate'));
          await apply.click();
          assert.equal((await response).status(), 409);
          await page.getByText(/Check the till version lock/).waitFor();
          assert.equal(queue.read(root), null);
          assert.equal(await installations.countDocuments(), 0);
        }
        fs.writeFileSync(file, bytes);
        await apply.click();
        await page.getByText(/is ready to install/).waitFor();
        const pending = queue.read(root);
        assert.equal(pending.tillLockDigest, AssetUpdater.hash(Buffer.from(bytes)));
        assert.ok(!JSON.stringify(pending).includes('github.com'));
        const before = await installations.findOne();
        delete process.env.POSNIC_EXTENSION_LOCK_FILE;
        await boot([], 'extension_till_lock_changed');
        process.env.POSNIC_EXTENSION_LOCK_FILE = file;
        fs.writeFileSync(file, bytes + ' ');
        await boot([], 'extension_till_lock_changed');
        fs.writeFileSync(file, bytes);
        const worker = path.join(root, otherId, 'versions', version, 'worker.js');
        const original = fs.readFileSync(worker);
        fs.appendFileSync(worker, '// modified');
        await boot([], 'extension_till_lock_changed');
        assert.deepEqual(await installations.findOne(), before);
        assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
        fs.writeFileSync(worker, original);
        await boot([id]);
        assert.equal(await installations.countDocuments(), 1);
        await refresh();
        await approve(assigned, otherId);
        await boot([id, otherId]);
        await boot([id, otherId]);
        assert.equal(await installations.countDocuments({ enabled: true }), 2);
        assert.equal(await pins.countDocuments(), 0);
        assert.equal(outbound, 0);
        return;
      }
      await approve(consent, id);
      await boot([id]);
      assert.equal(await db.collection('extension_installations').countDocuments(), 1);
      await refresh();
      await page.getByText(/example.orders 1.0.1 · Required by Posnic · installed/).waitFor();
      if (offline) {
        const active = runtime.get(id).packageDigest;
        const assignments = db.collection('extension_device_assignments');
        await assignments.updateMany({ license, branch_id: branchId }, {
          $set: { kitExpiresAt: Date.now() - 1 },
        });
        await open();
        const expired = page.getByText(/^Offline kit expired\. Connect/);
        await expired.waitFor();
        assert.equal(await retry.isEnabled(), true);
        await page.getByText(/Assigned by shop · Kit expired/).waitFor();
        await page.getByText('Optional recommendation · Kit expired').waitFor();
        assert.equal(await assigned.count(), 0);
        assert.equal(await consent.count(), 0);
        await page.getByText(/example.orders 1.0.1 · Required by Posnic · installed/).waitFor();
        assert.equal(queue.read(root), null);
        assert.equal(runtime.get(id).packageDigest, active);
        if (process.env.PRINT_EVIDENCE_DIR)
          await page.screenshot({
            path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Expired-offline-kit.png'),
            fullPage: true,
          });
        await refresh();
        await assigned.waitFor();
        assert.equal(await expired.count(), 0);
        assert.equal(runtime.get(id).packageDigest, active);
        assert.equal(outbound, 0);
      }
      await approve(assigned, otherId);
      if (offline) {
        const manifest = path.join(process.env.POSNIC_EXTENSION_KIT_DIR, 'kit.json');
        const original = fs.readFileSync(manifest);
        const active = runtime.get(id).packageDigest;
        const installed = () => db.collection('extension_installations').find({}).sort({ _id: 1 }).toArray();
        const before = await installed();
        assert.ok(before.find(record => record.extensionId === otherId)?.pendingAccessConsent);
        const verify = policy.verifyStartup;
        const change = t.mock.method(policy, 'verifyStartup', async (...args) => {
          const result = await verify(...args);
          replaceKit();
          return result;
        });
        try {
          await boot([id], 'extension_assignment_kit_unavailable');
          assert.equal(change.mock.callCount(), 1);
          assert.equal(runtime.get(id).packageDigest, active);
          assert.equal(runtime.get(otherId), null);
          assert.deepEqual(await installed(), before);
          assert.equal(outbound, 0);
        } finally {
          change.mock.restore();
          fs.writeFileSync(manifest, original);
        }
        t.diagnostic('A different signed kit after startup verification left the queue and installed worker intact.');
      }
      if (partial) {
        // Keep the branch and package unchanged while replacing the pairing
        // after the response was checked but before the activation journal.
        const device = require('./helpers/extension-managed-fixture.cjs')(root, db, [branchId]);
        const profile = process.env.POSNIC_MANAGED_PROFILE;
        const binding = JSON.parse(fs.readFileSync(profile, 'utf8'));
        const verify = policy.verifyStartup;
        const active = runtime.get(id).packageDigest;
        const installed = () => db.collection('extension_installations').find({}).sort({ _id: 1 }).toArray();
        const before = await installed();
        try {
          for (const scenario of ['device', 'revision', 'pairing', 'gateway', 'publisher', 'disconnected']) {
            await device.ready([branchId]);
            const change = t.mock.method(policy, 'verifyStartup', async (...args) => {
              const guard = await verify(...args);
              if (scenario === 'device') {
                const deviceId = 'replacement-till';
                fs.writeFileSync(profile, JSON.stringify({ ...binding, deviceId }));
                await db.collection('_posnic_sync').updateOne({ _id: '__status' },
                  { $set: { 'replicaReady.deviceId': deviceId } });
              } else if (scenario === 'revision') {
                fs.writeFileSync(profile, JSON.stringify({
                  ...binding, devicePolicy: { ...binding.devicePolicy, revision: 2 },
                }));
                await db.collection('_posnic_sync').updateOne({ _id: '__status' },
                  { $set: { 'replicaReady.revision': 2 } });
              } else {
                const replacement = { ...source, authorization: { ...source.authorization } };
                if (scenario === 'disconnected') delete replacement.authorization;
                if (scenario === 'pairing') replacement.authorization.token = 'replacement';
                if (scenario === 'gateway') replacement.authorization.url = 'https://another.example.test/v1/extension-releases/catalogue';
                if (scenario === 'publisher') replacement.publicKey = crypto.generateKeyPairSync('ed25519').publicKey;
                feed.configuration.mock.mockImplementation(() => replacement);
              }
              return guard;
            });
            try {
              await boot([id], scenario === 'disconnected' ? 'extension_assignment_offline' : 'extension_assignment_changed');
              assert.equal(change.mock.callCount(), 1);
              assert.equal(runtime.get(id).packageDigest, active);
              assert.equal(runtime.get(otherId), null);
              assert.deepEqual(await installed(), before);
              assert.equal(fs.existsSync(path.join(root, otherId, 'activation.pending.json')), false);
            } finally {
              change.mock.restore();
              fs.writeFileSync(profile, JSON.stringify(binding));
              feed.configuration.mock.mockImplementation(() => source);
            }
          }
          t.diagnostic('Late reassignment, new pairing and disconnection left the queue and both consent records unchanged.');
        } finally {
          device.restore();
        }
      }
      // The local replica can move a branch while the till is checking the
      // signed source. The response was valid when requested, but is stale now.
      if (offline || partial) {
        const original = policy.verifyStartup;
        const branches = db.collection('branches');
        const moved = new ObjectId();
        const check = t.mock.method(policy, 'verifyStartup', async (...args) => {
          await original(...args);
          const result = await branches.updateOne({ _id: branchId, license }, { $set: { license: moved } });
          assert.equal(result.modifiedCount, 1);
        });
        try {
          await boot([id], 'extension_assignment_changed');
          assert.equal(check.mock.callCount(), 1);
          assert.equal(runtime.get(otherId), null);
          assert.equal(fs.existsSync(path.join(root, otherId, 'activation.pending.json')), false);
          assert.equal(fs.existsSync(path.join(root, otherId, 'current')), false);
          assert.equal(await queue.reviewPending(db, root, queue.read(root)), 'review-required');
        } finally {
          check.mock.restore();
          await branches.updateOne({ _id: branchId, license: moved }, { $set: { license } });
        }
      }
      if (!partial) {
        // Lose the source after approval but before the activation restart.
        const savedKit = process.env.POSNIC_EXTENSION_KIT_DIR;
        const active = runtime.get(id).packageDigest;
        const before = requests.slice();
        if (offline) process.env.POSNIC_EXTENSION_KIT_DIR = path.join(root, '.unplugged');
        else connected = false;
        try {
          await boot([id], offline ? 'extension_assignment_kit_unavailable' : 'extension_assignment_offline');
          assert.equal(runtime.get(id).packageDigest, active);
          assert.equal(runtime.get(otherId), null);
          assert.deepEqual(requests, before);
          await open();
          await page.getByText(offline ? /offline setup kit could not be verified/ : /Waiting for assignment confirmation/).waitFor();
          await page.getByText(otherId + ' ' + version + ' · Installation paused').waitFor();
          assert.equal(await page.getByText(/is ready to install/).count(), 0);
          await button('Cancel queued installation').waitFor();
          const check = button(offline ? 'Check signed kit' : 'Check connection');
          const pending = queue.read(root);
          assert.equal(
            await queue.checkPausedAssignment(db, root, { license, branchId: sibling }, pending),
            'changed'
          );
          assert.equal(
            await queue.checkPausedAssignment(db, root, { license, branchId }, { id, version }),
            'changed'
          );
          const pairedFetch = offline ? null : t.mock.method(global, 'fetch', gateway);
          try {
            await check.click();
            await page.getByText(offline ? /Kit unavailable/ : /Still offline/).waitFor();
            if (offline) process.env.POSNIC_EXTENSION_KIT_DIR = savedKit;
            else {
              connected = true;
              second.ownerRevision++;
              await check.click();
              await page.getByText(/assignment could not be confirmed/).waitFor();
              second.ownerRevision--;
            }
            await check.click();
            await page.getByText(/Assignment confirmed/).waitFor();
            assert.equal(await page.getByText(/Waiting for assignment confirmation|offline setup kit could not be verified/).count(), 0);
            assert.deepEqual(queue.read(root), pending);
            assert.equal(runtime.get(otherId), null);
            assert.deepEqual(requests, before);
          } finally {
            pairedFetch?.mock.restore();
          }
          if (process.env.PRINT_EVIDENCE_DIR)
            await page.screenshot({
              path: path.join(process.env.PRINT_EVIDENCE_DIR, offline ? 'Paused-kit.png' : 'Paused-pairing.png'),
              fullPage: true,
            });
          // A successful preview cannot authorize installation after a second outage.
          if (offline) process.env.POSNIC_EXTENSION_KIT_DIR = path.join(root, '.unplugged');
          else connected = false;
          await boot([id], offline ? 'extension_assignment_kit_unavailable' : 'extension_assignment_offline');
          assert.equal(runtime.get(id).packageDigest, active);
          assert.deepEqual(queue.read(root), pending);
        } finally {
          if (offline) process.env.POSNIC_EXTENSION_KIT_DIR = savedKit;
          else connected = true;
        }
      }
      if (partial) {
        await button('Recovery').click();
        const panel = page.getByRole('group', { name: 'Recovery for ' + id });
        await panel.getByRole('button', { name: 'Disable and retain data' }).waitFor();
        assert.equal(await panel.getByRole('button').count(), 1);
        assert.equal(queue.read(root).id, otherId);
      }
      await boot([id, otherId]);
      await refresh();
      await page.getByText(/example.deliveries 1.0.1 · Assigned by shop · installed/).waitFor();
      await page.getByText(/example.orders 1.0.1 · Required by Posnic · installed/).waitFor();
      if (process.env.PRINT_EVIDENCE_DIR)
        await page.screenshot({
          path: path.join(
            process.env.PRINT_EVIDENCE_DIR,
            offline ? 'Local-mixed-kit.png' : 'Local-mixed-assignments.png'
          ),
          fullPage: true,
        });
      await boot([id, otherId]);
      if (scheduled) {
        connected = false;
        const before = reports.length;
        await periodic();
        assert.equal(reports.length, before);
        connected = true;
        await periodic();
        // A reconnect must not turn a mandate into an optional assignment
        // when the same response contains two policies for this branch.
        assert.equal(reports.length, before + 3);
        const policies = db.collection('extension_device_assignments');
        const key = { license, branch_id: branchId, extensionId: id };
        const pinned = await policies.findOne(key);
        assert.equal(pinned.mode, 'required');
        extraAssignments.push({ ...assignment, revision: 2, mode: 'optional' });
        await periodic(2);
        assert.deepEqual(await policies.findOne(key), pinned);
        assert.deepEqual(reports.slice(before + 3).map((row) => row.extensionId), [
          otherId, suggestedId,
        ]);
        extraAssignments.length = 0;
        await periodic();
        assert.equal(reports.length, before + 8);
        assert.deepEqual(await policies.findOne(key), pinned);
        assert.equal(queue.read(root), null);
      }
      assert.deepEqual(requests, offline ? [] : partial ? [id, otherId, id] : [id, otherId]);
      assert.equal(await db.collection('extension_installations').countDocuments(), 2);
      assert.equal(outbound, 0);
      assert.equal(runtime.get(suggestedId), null);
      assert.equal(fs.existsSync(path.join(root, suggestedId)), false);
      assert.equal(
        await db
          .collection('extension_device_assignments')
          .countDocuments({ extensionId: suggestedId, state: 'recommended' }),
        1
      );
      if (paired === 'kit-recovery') {
        const { createStartupGuard } = require('../src/extension-startup');
        const key = { license, branch_id: branchId, extensionId: id };
        const namespaces = db.collection('extension_namespaces');
        const installations = db.collection('extension_installations');
        const before = await installations.findOne(key);
        assert.equal(await policy.required(db, { license, branchId }, id), true);
        await require('../api/src/services/extension-namespace').setEnabled(
          db, { license, branchId }, runtime.get(id),
          { userId: String(actor), permissions: ['manage'] }, true
        );
        const saved = await namespaces.updateOne(key, { $set: { 'data.savedOrder': 'kept' } });
        assert.equal(saved.matchedCount, 1);
        const worker = path.join(root, id, 'versions', version, 'worker.js');
        const original = fs.readFileSync(worker);
        await started.release();
        started = undefined;
        fs.appendFileSync(worker, '\n// interrupted installation');
        // Simulate two launches ending before the desktop confirms readiness.
        for (let attempt = 0; attempt < 2; attempt++) {
          assert.equal(createStartupGuard(root).begin(root), null);
          const failed = await loader.initializeInstalledExtensions({ ...config, db, desktopPolicy: 'kit' });
          try {
            assert.deepEqual(failed.loaded, [otherId]);
            assert.deepEqual(failed.failures, [{ id, code: 'extension_hash_invalid' }]);
          } finally {
            await failed.release();
          }
        }
        const guard = createStartupGuard(root);
        assert.equal(guard.begin(root), 'interrupted');
        const safe = await loader.initializeInstalledExtensions({ ...config, db, safeMode: !!guard.reason });
        assert.equal(safe.safeMode, true);
        assert.deepEqual(runtime.list(), []);
        app.locals.extensionSafeMode = guard.reason;
        await open();
        await button('Recovery').click();
        const panel = page.getByRole('group', { name: 'Recovery for ' + id });
        await panel.getByRole('button', { name: 'Disable and retain data' }).click();
        await panel.getByText('Disabled · data retained').waitFor();
        const stopped = await namespaces.findOne(key);
        assert.equal(stopped.lifecycle.enabled, false);
        assert.equal(stopped.data.savedOrder, 'kept');
        assert.equal(queue.read(root), null);
        assert.equal(createStartupGuard(root).begin(root), 'interrupted');
        assert.equal(guard.exitSafeMode(), true);
        app.locals.extensionSafeMode = false;
        fs.writeFileSync(worker, original);
        await boot([id, otherId]);
        await refresh();
        await boot([id, otherId]);
        assert.deepEqual(await namespaces.findOne(key), stopped);
        assert.deepEqual(await installations.findOne(key), before);
        assert.equal(await policy.required(db, { license, branchId }, id), true);
        const view = name => page.request.get(origin + '/extensions/v1/' + name + '/view');
        assert.equal((await view(id)).status(), 403);
        assert.equal((await view(otherId)).status(), 200);
        assert.equal(queue.read(root), null);
        assert.equal(outbound, 0);
        return;
      }
      if (offline) {
        const snapshot = async () => Promise.all(
          ['extension_device_assignments', 'extension_installations'].map((name) =>
            db.collection(name).find().sort({ _id: 1 }).toArray()
          )
        );
        const before = await snapshot();
        const active = runtime.get(otherId).packageDigest;
        // Keep the unaffected package on the signed list while withdrawing its sibling.
        publish([...releases, { ...releases[1], id: otherId, repository: 'example/deliveries',
          status: 'blocked', packageDigest: active, sha256: otherRelease }]);
        assert.throws(() => runtime.get(otherId).assertRelease(), { code: 'extension_release_withdrawn' });
        runtime.get(id).assertRelease();
        await retry.click();
        await page.getByText(/kit contains a withdrawn release/).waitFor();
        assert.deepEqual(await snapshot(), before);
        assert.equal(runtime.get(otherId).packageDigest, active);
        assert.equal(queue.read(root), null);
        assert.equal(outbound, 0);
      }
      if (!offline)
        assert.deepEqual(
          reports.slice(-3).map((x) => x.state),
          ['installed', 'installed', 'recommended']
        );
      if (partial) {
        // The transport hash matches this release, but its contents are not a signed ZIP.
        const key = { license, branch_id: branchId, extensionId: id };
        const installations = db.collection('extension_installations');
        const before = await installations.findOne(key);
        const corrupt = Buffer.from('unreadable package');
        const hash = AssetUpdater.hash(corrupt);
        const catalogue = JSON.parse(payload);
        Object.assign(catalogue.extensions[0], {
          version: '1.0.2',
          sha256: hash,
          url: base + id + '/' + hash + '/bundle',
        });
        const changed = JSON.stringify(catalogue);
        Object.assign(assignment, {
          revision: 2,
          releaseId: hash,
          catalogue: {
            payload: changed,
            signature: crypto.sign(null, Buffer.from(changed), privateKey).toString('base64'),
          },
        });
        download.mock.mockImplementation(async () => corrupt);
        await refresh();
        await page.getByText(/example.orders 1.0.2 · Required by Posnic · unavailable/).waitFor();
        assert.equal(await consent.count(), 0);
        assert.equal(reports.at(-3).state, 'unavailable');
        assert.equal(reports.at(-3).revision, 2);
        assert.equal(queue.read(root), null);
        assert.equal(fs.existsSync(path.join(root, id, 'versions', '1.0.2')), false);
        await boot([id, otherId]);
        assert.equal(runtime.get(id).version, version);
        assert.deepEqual(await installations.findOne(key), before);
        await button('Your extensions (2)').click();
        const required = page.getByRole('article').filter({ hasText: 'Required by Posnic' });
        const shop = page.getByRole('article').filter({ hasText: 'Assigned by shop' });
        await required.getByText(/Version 1.0.2 · Unavailable/).waitFor();
        await button('Review assignments').waitFor();
        assert.equal(await page.getByText('No extension updates available.').count(), 0);
        await required.getByRole('link', { name: id + ' · ' + version }).waitFor();
        assert.equal(await required.getByRole('button', { name: /Disable|Remove/ }).count(), 0);
        await shop.getByText('Assigned version installed').waitFor();
        await shop.getByRole('button', { name: 'Disable ' + otherId }).waitFor();
        if (process.env.PRINT_EVIDENCE_DIR)
          await page.screenshot({
            path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Installed-policy.png'),
          });

        await button('Review assignments').click();
        await retry.waitFor();
        await button('Your extensions (2)').click();
        const pendingState = db.collection('extension_namespaces');
        await require('../api/src/services/extension-namespace').setEnabled(
          db,
          { license, branchId },
          runtime.get(id),
          { userId: String(actor), permissions: ['manage'] },
          true
        );
        const pinnedOperation = { extensionVersion: version, packageDigest: '0173e2a4bc590d6f'.repeat(4), command: { private: 'PRIVATE_ORDER' } };
        await pendingState.updateOne(key, { $set: { pending: pinnedOperation } });
        await required.getByRole('button', { name: 'Open recovery for ' + id }).click();
        const busyPanel = page.getByRole('group', { name: 'Recovery for ' + id });
        await busyPanel.getByText(/Unfinished operation/).waitFor();
        assert.equal(await busyPanel.getByRole('button').count(), 1);
        await busyPanel.getByText(/The installed package differs/).waitFor();
        await busyPanel.getByText(pinnedOperation.packageDigest, { exact: true }).waitFor();
        assert.doesNotMatch(await busyPanel.innerText(), /PRIVATE_ORDER/);
        assert.deepEqual((await pendingState.findOne(key)).pending, pinnedOperation);
        if (process.env.PRINT_EVIDENCE_DIR) await busyPanel.screenshot({
          path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Dashboard-required-package.png'),
        });
        await page.evaluate(() => {
          document.documentElement.dir = 'rtl';
          window.PosnicPro.i18n.t = (key, fallback) => key === 'lang_extension_recovery_required_version'
            ? 'الإصدار المطلوب لاستئناف العملية المحفوظة' : fallback;
        });
        await busyPanel.getByRole('button', { name: 'Refresh status' }).press('Enter');
        await busyPanel.getByText(/الإصدار المطلوب/).waitFor();
        const digestText = busyPanel.getByText(pinnedOperation.packageDigest, { exact: true });
        assert.equal(await digestText.evaluate(node => getComputedStyle(node).direction), 'ltr');
        if (!process.env.POSNIC_TEST_EXTENSION_ELECTRON) {
          const size = page.viewportSize();
          await page.setViewportSize({ width: 320, height: 680 });
          assert.ok(await busyPanel.evaluate(node => node.scrollWidth <= node.clientWidth));
          assert.ok(await digestText.evaluate(node => node.scrollWidth <= node.clientWidth));
          await page.setViewportSize(size);
        }
        await page.evaluate(() => {
          document.documentElement.removeAttribute('dir');
          window.PosnicPro.i18n.t = (key, fallback) => fallback;
        });
        t.diagnostic('Dashboard showed the original manifest digest and withheld actions on the mismatched mandatory package.');
        await pendingState.updateOne(key, { $unset: { pending: 1 } });
        await busyPanel.getByRole('button', { name: 'Refresh status' }).click();
        await busyPanel.getByRole('button', { name: 'Disable and retain data' }).waitFor();
        await button('Your extensions (2)').click();
        const viewOf = (extension) => page.request.get(origin + '/extensions/v1/' + extension + '/view');
        assert.equal((await viewOf(id)).status(), 200);
        await pendingState.updateOne(key, { $set: { 'data.savedOrder': 'retained' } });
        // A broken signing-key path must not hide the emergency stop.
        queue.configuration.mock.mockImplementation(() => {
          throw Error('missing key');
        });
        await required.getByRole('button', { name: 'Open recovery for ' + id }).press('Enter');
        const recovery = page.getByRole('group', { name: 'Recovery for ' + id });
        await recovery.waitFor();
        assert.ok(await recovery.evaluate((node) => node === document.activeElement));
        assert.equal(await recovery.getByRole('button').count(), 1);
        await recovery.getByRole('button', { name: 'Disable and retain data' }).click();
        await recovery.getByText('Disabled · data retained').waitFor();
        assert.equal(
          (await db.collection('extension_namespaces').findOne(key)).lifecycle.enabled,
          false
        );
        assert.deepEqual(await installations.findOne(key), before);
        queue.configuration.mock.mockImplementation(() => config);
        // A required release must stay stopped even after offline restart and policy refresh.
        const stopped = await pendingState.findOne(key);
        assert.equal(stopped.data.savedOrder, 'retained');
        const transfers = download.mock.callCount();
        const checkViews = async () => {
          assert.equal((await viewOf(id)).status(), 403);
          const other = await viewOf(otherId);
          assert.equal(other.status(), 200);
          assert.equal((await other.json()).extensionId, otherId);
        };
        connected = false;
        await boot([id, otherId]);
        await checkViews();
        connected = true;
        // Reconnect through the paired watcher independently of the manual retry limit.
        const reportCount = reports.length;
        const result = await policy.refresh(db, { license, branchId });
        assert.equal(result.failed, 0);
        const latest = reports.slice(reportCount);
        assert.equal(latest.find((row) => row.extensionId === id)?.state, 'disabled');
        assert.equal(latest.find((row) => row.extensionId === otherId)?.state, 'installed');
        assert.equal(download.mock.callCount(), transfers);
        assert.equal(queue.read(root), null);
        assert.equal(await policy.required(db, { license, branchId }, id), true);
        assert.deepEqual(await pendingState.findOne(key), stopped);
        assert.deepEqual(await installations.findOne(key), before);
        await checkViews();
        await button('Your extensions (2)').click();
        await required.getByText('Assignment retained while stopped.').waitFor();
        assert.equal(await required.getByRole('link').count(), 0);
        await shop.getByRole('link', { name: otherId + ' · ' + version }).waitFor();
        if (process.env.PRINT_EVIDENCE_DIR)
          await page.screenshot({
            path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Required-stopped.png'),
            fullPage: true,
          });
      }
      // Stale pending assignment metadata cannot conceal damage to an installed copy.
      await db
        .collection('extension_device_assignments')
        .updateOne({ extensionId: otherId }, { $set: { state: 'needs-approval' } });
      await started.release();
      fs.unlinkSync(path.join(root, otherId, 'current'));
      started = await loader.initializeInstalledExtensions({
        ...config,
        db,
        desktopPolicy: 'paired',
      });
      assert.deepEqual(started.loaded, [id]);
      assert.deepEqual(started.failures, [{ id: otherId, code: 'ENOENT' }]);
      return;
    }
    assert.equal(download.mock.callCount(), 1);
    assert.equal(await policy.required(db, { license, branchId: sibling }, id), false);
    assert.equal(await policy.required(db, { license, branchId }, id), mode === 'required');
    const cached = await db.collection('extension_device_assignments').findOne({ extensionId: id });
    publish([...releases, { ...releases[1], status: 'blocked', assetId: 101,
      packageDigest: cached.packageDigest, sha256: 'a'.repeat(64) }]);
    await open();
    await page.getByText(/example.orders 1.0.1 · (Required by Posnic|Assigned by shop) · unavailable/).waitFor();
    assert.equal(await consent.count(), 0);
    await retry.click();
    await page.getByText(/Some assignments need attention/).waitFor();
    assert.equal(reports.at(-1).state, 'unavailable');
    assert.equal(queue.read(root), null);
    assert.equal(download.mock.callCount(), 1);
    publish(releases);
    const refreshed = page.waitForResponse((response) =>
      response.url().endsWith('/installation/assignments')
    );
    await retry.click();
    await refreshed;
    await consent.click();
    await button('Apply on next restart').waitFor();
    assert.deepEqual(
      reports.map((x) => [x.branchId, x.state]),
      ['needs-approval', 'unavailable', 'needs-approval'].map((state) => [String(branchId), state])
    );
    assert.equal(download.mock.callCount(), 1);
    assert.equal(queue.read(root), null);
    assert.equal(await db.collection('extension_installations').countDocuments(), 0);
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-branch-retry-' + paired + '.png'),
        fullPage: true,
      });
    await button('Apply on next restart').click();
    await page.getByText(/is ready to install/).waitFor();
    feed.configuration.mock.mockImplementation(() => source);
    const pairedFetch = t.mock.method(global, 'fetch', gateway);
    try {
      started = await loader.initializeInstalledExtensions({
        ...config,
        db,
        desktopPolicy: 'paired',
      });
    } finally {
      pairedFetch.mock.restore();
    }
    assert.deepEqual(started.failures, []);
    assert.deepEqual(started.loaded, [id]);
    assert.equal(queue.read(root), null);
    await open();
    await retry.click();
    await page.getByText(/example.orders 1.0.1 · .* · installed/).waitFor();
    assert.equal(reports.at(-1).state, 'installed');
    assert.equal(download.mock.callCount(), 1);
    assert.equal(queue.read(root), null);
    assert.equal(await db.collection('extension_installations').countDocuments(), 1);
    watcher.stop();
    await open();
    assert.equal(await retry.count(), 0);
    return;
  }
  const restart = async () => {
    await started?.release();
    started = await loader.initializeInstalledExtensions({ ...config, db });
    assert.deepEqual(started.loaded, [id], JSON.stringify(started.failures));
  };
  const install = async (first, replay = false) => {
    await open();
    await page.getByText('Connect a GitHub repository').click();
    if (first) {
      await page.getByLabel('GitHub repository URL').fill(repository);
      await page.getByLabel(/Optional extension manifest/).fill(JSON.stringify({
        schemaVersion: 1,
        extensions: { [id]: { repository, version: '^1.0.0', asset: 'orders.zip' } },
      }));
    } else await button('Check updates for ' + id).click();
    if (replay) await page.getByLabel(/Optional extension manifest/).fill(lockJSON);
    await button('Connect with GitHub').click();
    await page.getByText(/DEMO-CODE/).waitFor();
    clock += 6000;
    await button('Check authorization').click();
    await page.getByText(first ? /Not reviewed by Posnic/ : /Update from 1.0.0/).waitFor();
    if (first) {
      await page.getByText(/Other releases use the requested filename/).waitFor();
      const warning = page.getByText('v' + version + ' · orders.zip').locator('..');
      await warning.getByText(/Not reviewed by Posnic/).waitFor();
      assert.equal(await warning.getByRole('button').count(), 0);
      assert.equal(await button('Verify and review access').count(), 1);
      assert.equal(downloads, 0);
      if (process.env.PRINT_EVIDENCE_DIR)
        await page.screenshot({
          path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Manifest-release-warning.png'),
          fullPage: true,
        });
      publish([{ ...releases[0], status: 'blocked' }]);
      await button('Refresh releases').click();
      await page.getByText(/No unique approved match/).waitFor();
      await page.getByText(/Blocked · This release was withdrawn/).waitFor();
      assert.equal(await button('Verify and review access').count(), 0);
      assert.equal(downloads, 0);
      assert.equal(queue.read(root), null);
      publish([releases[0]]);
      await button('Refresh releases').click();
      await page.getByText(/Other releases use the requested filename/).waitFor();
      assert.equal(await button('Verify and review access').count(), 1);
    }
    await button('Verify and review access').click();
    await button('Apply on next restart').waitFor();
    if (!first) await page.getByText(/Compared with version 1.0.0/).waitFor();
    if (!first && !replay) {
      const bytes = await readDownload(
        page,
        button('Save version lock'),
        'posnic-extensions.lock.json'
      );
      lockJSON = bytes.toString('utf8');
      assert.equal(JSON.parse(lockJSON).extensions[id].assetId, 13);
      assert.equal(lockJSON.includes('fixture-only'), false);
    }
    assert.equal(queue.read(root), null);
    await button('Apply on next restart').click();
    await page.getByText(/is ready to install/).waitFor();
    const pending = queue.read(root);
    assert.equal(pending.reviewedSource, true);
    assert.equal(pending.version, first ? '1.0.0' : version);
    assert.equal(pending.branchId, String(branchId));
    return pending.packageDigest;
  };
  const current = await install(true);
  assert.equal(runtime.get(id), null);
  await restart();
  assert.deepEqual(started.failures, []);
  assert.equal(runtime.get(id).packageDigest, current);
  publish(releases);
  const key = { license, branch_id: branchId, extensionId: id };
  const states = db.collection('extension_namespaces');
  const data = { records: ['saved-order'] };
  await require('../api/src/services/extension-namespace').setEnabled(
    db,
    { license, branchId },
    runtime.get(id),
    { userId: String(actor), permissions: ['manage'] },
    true
  );
  await states.updateOne(key, { $set: { data } });
  // A manager can still stop a withdrawn version. An old tab cannot turn it back on.
  const toggle = (enabled) => fetch(origin + '/extensions/v1/' + id + '/enabled', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  publish([{ ...releases[0], status: 'blocked', packageDigest: current }]);
  await open();
  await button('Your extensions (1)').click();
  await page.getByText(/Posnic withdrew this version. Use Recovery/).waitFor();
  const statusFilter = page.getByRole('combobox', { name: 'Extension status' });
  await statusFilter.selectOption('disabled');
  assert.equal(await page.getByText(/Posnic withdrew this version/).count(), 0);
  await statusFilter.selectOption('blocked');
  await page.locator('article').getByText('Blocked', { exact: true }).waitFor();
  assert.equal(await button('Enable ' + id).count(), 0);
  await page.getByText(/Check the release warnings below/).waitFor();
  assert.equal(runtime.get(id).packageDigest, current);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Installed-withdrawal.png'),
      fullPage: true,
    });
  await button('Open recovery for ' + id).click();
  await button('Disable and retain data').click();
  await page.getByText(/Disabled · data retained/).waitFor();
  await button('Your extensions (1)').click();
  await page.getByText(/Install an approved replacement before enabling/).waitFor();
  assert.equal(await button('Enable ' + id).count(), 0);
  const deniedEnable = await toggle(true);
  assert.equal(deniedEnable.status, 409);
  assert.equal((await deniedEnable.json()).error.code, 'extension_release_withdrawn');
  assert.equal((await states.findOne(key)).lifecycle.enabled, false);
  assert.deepEqual((await states.findOne(key)).data, data);
  const oldFile = process.env.POSNIC_EXTENSION_REVIEWS_FILE;
  try {
    process.env.POSNIC_EXTENSION_REVIEWS_FILE = path.join(root, 'missing-reviews.json');
    review.approvals.mock.mockImplementation(() => null);
    await open();
    await button('Your extensions (1)').click();
    await page.getByText(/Release review unavailable. Refresh/).waitFor();
    assert.equal(await button('Enable ' + id).count(), 0);
    const unavailable = await toggle(true);
    assert.equal(unavailable.status, 409);
    assert.equal((await unavailable.json()).error.code, 'extension_review_unavailable');
    assert.deepEqual((await states.findOne(key)).data, data);
  } finally {
    if (oldFile === undefined) delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
    else process.env.POSNIC_EXTENSION_REVIEWS_FILE = oldFile;
    review.approvals.mock.mockImplementation(() => review.verifyReview(records, publicKey, Date.now()));
  }
  publish(releases);
  assert.equal((await toggle(true)).status, 200);
  assert.equal((await states.findOne(key)).lifecycle.enabled, true);
  // An early check retains the prompt. A denied grant or lost repository
  // access resets the form without changing this installation.
  await open();
  await page.getByText('Connect a GitHub repository').click();
  await button('Check updates for ' + id).click();
  await button('Connect with GitHub').click();
  await button('Check authorization').click();
  await page.getByText(/DEMO-CODE.*Wait 5 seconds/).waitFor();
  clock += 6000;
  denied = true;
  await button('Check authorization').click();
  await page.getByText(/authorization declined or expired/).waitFor();
  assert.equal(await page.getByText(/DEMO-CODE/).count(), 0);
  denied = false;
  await button('Connect with GitHub').click();
  await page.getByText(/DEMO-CODE/).waitFor();
  clock += 6000;
  await button('Check authorization').click();
  await page.getByText(/Update from 1.0.0/).waitFor();
  assetFailure = 429;
  await button('Verify and review access').click();
  await page.getByText(/limiting requests. Wait 60 seconds/).waitFor();
  assert.equal(queue.read(root), null);
  clock += 60000;
  assetFailure = 404;
  await button('Verify and review access').click();
  await page.getByText(/selected repository access/).waitFor();
  assert.equal(await button('Verify and review access').count(), 0);
  assert.equal(await button('Connect with GitHub').isEnabled(), true);
  assert.equal(await page.getByLabel('GitHub repository URL').isEnabled(), true);
  assert.equal(await page.getByLabel('GitHub repository URL').inputValue(), repository);
  assert.equal(queue.read(root), null);
  assert.equal(runtime.get(id).packageDigest, current);
  assert.deepEqual((await states.findOne(key)).data, data);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'GitHub-reconnect.png'),
      fullPage: true,
    });
  assetFailure = 0;
  await button('Connect with GitHub').click();
  await page.getByText(/DEMO-CODE/).waitFor();
  clock += 6000;
  await button('Check authorization').click();
  await page.getByText(/Update from 1.0.0/).waitFor();
  // The ZIP still downloads, but access is gone at the final tag check.
  tagFailure = 404;
  await button('Verify and review access').click();
  await page.getByText(/selected repository access/).waitFor();
  assert.equal(downloads, 2);
  assert.equal(await button('Verify and review access').count(), 0);
  assert.equal(await button('Connect with GitHub').isEnabled(), true);
  assert.equal(queue.read(root), null);
  assert.equal(runtime.get(id).packageDigest, current);
  assert.deepEqual((await states.findOne(key)).data, data);
  tagFailure = 0;
  const candidate = await install(false);
  assert.notEqual(current, candidate);
  publish([releases[0]]);
  await restart();
  assert.match(started.failures[0].code, /approval unavailable|review_changed/);
  assert.equal(runtime.get(id).packageDigest, current);
  await open();
  await page.getByText(/The queued version has not been applied/).waitFor();
  assert.equal(await page.getByText(/is ready to install|choose Restart App/i).count(), 0);
  await page.getByText('example.orders 1.0.1 · Installation paused').waitFor();
  await page.getByText('Installed in this branch · 1.0.0').waitFor();
  assert.deepEqual((await states.findOne(key)).data, data);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-private-withdrawal.png'),
      fullPage: true,
    });
  await button('Cancel queued installation').click();
  await page.getByText('Connect a GitHub repository').waitFor();
  assert.equal(queue.read(root), null);
  publish(releases);
  assert.equal(JSON.parse(lockJSON).extensions[id].packageDigest, candidate);
  const priorTags = tagLookups;
  assert.equal(await install(false, true), candidate);
  assert.equal(tagLookups - priorTags, 2);
  await restart();
  assert.deepEqual(started.failures, []);
  assert.equal(runtime.get(id).packageDigest, candidate);
  assert.equal(queue.read(root), null);
  const row = await db
    .collection('extension_installations')
    .findOne({ license, branch_id: branchId, extensionId: id });
  assert.equal(row.previousApprovedDigest, current);
  assert.equal(row.accessConsent.packageDigest, candidate);
  assert.deepEqual(row.accessConsent.permissions, ['orders.read']);
  assert.equal(downloads, 4);
  await open();
  await page.getByText('Connect a GitHub repository').click();
  const savedRepo = page.locator('#px-repository fieldset').filter({ hasText: 'example/orders' });
  await savedRepo.getByText(id + ' · ' + version, { exact: true }).waitFor();
  assert.deepEqual((await states.findOne(key)).data, data);
  await button('Recovery').click();
  await button('Disable and retain data').click();
  await button('Check for repair').waitFor();
  // An approved repository pin cannot override a withdrawal of the same
  // signed package carried by another archive.
  publish([...releases, { ...releases[0], status: 'blocked', packageDigest: current,
    assetId: 99, sha256: 'f'.repeat(64) }]);
  await button('Review previous version').click();
  await page.getByText(/This release was withdrawn/).waitFor();
  assert.equal(await button('Restore on next restart').count(), 0);
  assert.equal(queue.read(root), null);
  assert.equal((await states.findOne(key)).lifecycle.enabled, false);
  assert.deepEqual((await states.findOne(key)).data, data);
  publish(releases);
  await button('Review previous version').click();
  await button('Restore on next restart').click();
  await page.getByText(/is ready to install/).waitFor();
  await restart();
  assert.deepEqual(started.failures, []);
  assert.equal(runtime.get(id).packageDigest, current);
  const restored = await states.findOne(key);
  assert.equal(restored.lifecycle.enabled, false);
  assert.deepEqual(restored.data, data);
  const restoredInstall = await db.collection('extension_installations').findOne(key);
  assert.ok(restoredInstall.quarantinedDigests.includes(candidate));
  assert.equal(downloads, 4);
  await open();
  await button('Recovery').click();
  await page.getByText(/Disabled · data retained/).waitFor();
  await page.getByText('example.orders · 1.0.0').waitFor();
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-private-restored.png'),
      fullPage: true,
    });
  published = [{ ...releases[1], posnicVersions: '*' }];
  const endpoint = origin + '/extensions/v1/installation/';
  const post = (name, body) =>
    fetch(endpoint + name, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const repair = await post('updates', { id, repair: true });
  assert.equal(repair.status, 409);
  assert.match((await repair.json()).error.message, /rolled back/);
  assert.equal(download.mock.callCount(), 0);

  // Publisher approval remains separate from this branch's rollback.
  const savedTills = process.env.POSNIC_EXTENSION_ASSIGN_TILLS;
  process.env.POSNIC_EXTENSION_ASSIGN_TILLS = '1';
  try {
    const entry = {
      ...published[0],
      marketplace: true,
      featured: true,
      allowDownload: true,
      displayName: 'Orders',
      url: 'https://example.test/orders.zip',
    };
    published = [entry];
    await button('Marketplace').click();
    await page.getByText(/Version 1.0.1 was rolled back in this branch/).waitFor();
    await page.getByText(/Installed version 1.0.0/).waitFor();
    assert.equal(await button('Assign to branch tills').count(), 0);
    assert.equal(await button('View details').count(), 0);
    await button('Manage').waitFor();
    await button('Details').click();
    const details = page.getByRole('dialog');
    await details.getByText('Approved by Posnic').waitFor();
    await details.getByText(/rolled back in this branch/).waitFor();
    await details.getByRole('button', { name: 'Download ZIP' }).waitFor();
    await button('Close').click();
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Marketplace-rollback.png'),
        fullPage: true,
      });
    const choice = await post('till-choices', {
      id, branchId: String(branchId), releaseId: entry.sha256, assigned: true, revision: 0,
    });
    assert.equal(choice.status, 409);
    assert.match((await choice.json()).error.message, /rolled back/);
    assert.equal(await db.collection('extension_till_choices').countDocuments(), 0);
    const upload = await fetch(endpoint + 'stage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: files.get(13),
    });
    assert.equal(upload.status, 409);
    assert.match((await upload.json()).error.message, /rolled back/);
    assert.equal(queue.read(root), null);
    assert.deepEqual((await states.findOne(key)).data, data);
    assert.equal(download.mock.callCount(), 0);
  } finally {
    if (savedTills === undefined) delete process.env.POSNIC_EXTENSION_ASSIGN_TILLS;
    else process.env.POSNIC_EXTENSION_ASSIGN_TILLS = savedTills;
  }
  await require('../api/src/services/extension-namespace').setEnabled(
    db,
    { license, branchId },
    runtime.get(id),
    { userId: String(actor), permissions: ['manage'] },
    true
  );
  await open();
  await page.getByText(/Version 1.0.1 was rolled back/).waitFor();
  assert.equal(await button('Update').count(), 0);
  await page.getByText('Connect a GitHub repository').click();
  await button('Check updates for ' + id).click();
  await button('Connect with GitHub').click();
  await page.getByText(/DEMO-CODE/).waitFor();
  clock += 6000;
  await button('Check authorization').click();
  await page.getByText(/Rolled back in this branch · example.orders 1.0.1/).waitFor();
  assert.equal(await button('Verify and review access').count(), 0);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-rollback-block.png'),
      fullPage: true,
    });
  const fixed = await zip('1.0.2', true);
  files.set(14, fixed);
  releases.push({
    ...releases[1],
    assetId: 14,
    tag: 'v1.0.2',
    version: '1.0.2',
    sha256: AssetUpdater.hash(fixed), packageDigest: await verifiedDigest(fixed),
  });
  publish(releases);
  await button('Refresh releases').click();
  await page.getByText(/example.orders 1.0.2 · Update from/).waitFor();
  assert.equal(await button('Verify and review access').count(), 1);
  assert.equal(downloads, 4);
  // Manual repository entry must also respect the branch rollback.
  const start = await (await post('github', { action: 'start', repository })).json();
  clock += 6000;
  const ref = start.ref;
  const list = await (await post('github', { action: 'list', ref })).json();
  assert.equal(list.assets.find((a) => a.assetId === 13).status, 'quarantined');
  assert.equal(list.assets.find((a) => a.assetId === 14).status, 'approved');
  const rejected = await post('github', {
    action: 'stage',
    ref,
    assetId: 13,
    sha256: releases[1].sha256,
  });
  assert.equal(rejected.status, 409);
  assert.equal(downloads, 4);
  // A different ZIP container can hold the identical signed package.
  const repacked = await zip(version, true, true);
  const sha256 = AssetUpdater.hash(repacked);
  assert.notEqual(sha256, releases[1].sha256);
  files.set(13, repacked);
  releases[1] = { ...releases[1], sha256 };
  publish(releases);
  const known = await (await post('github', { action: 'list', ref })).json();
  assert.equal(known.assets.find((a) => a.assetId === 13).status, 'quarantined');
  assert.equal((await post('github', { action: 'stage', ref, assetId: 13, sha256 })).status, 409);
  assert.equal(downloads, 4);
  // A legacy ZIP-only approval cannot identify the contents until verification.
  publish(releases.map(row => row.assetId === 13 ? { ...row, packageDigest: undefined } : row));
  const refreshed = await (await post('github', { action: 'list', ref })).json();
  assert.equal(refreshed.assets.find((a) => a.assetId === 13).status, 'approved');
  const retryDuplicate = () => post('github', { action: 'stage', ref, assetId: 13, sha256 });
  let duplicate = await retryDuplicate();
  if (duplicate.status === 429) {
    const wait = Number(duplicate.headers.get('retry-after'));
    assert.ok(Number.isInteger(wait) && wait > 0 && wait <= 60);
    assert.equal((await duplicate.json()).error.code, 'extension_github_busy');
    assert.equal(downloads, 4);
    await new Promise(resolve => setTimeout(resolve, wait * 1000 + 100));
    // Renew only the short-lived synthetic signature over the same decisions.
    publish(JSON.parse(records.payload).releases);
    duplicate = await retryDuplicate();
  }
  assert.equal(duplicate.status, 409);
  assert.match((await duplicate.json()).error.message, /rolled back/);
  assert.equal(downloads, 5);
  published = [{ ...releases[1], posnicVersions: '*' }];
  download.mock.mockImplementation(async () => repacked);
  // A feed carrying the signed digest allows quarantine before any transfer.
  const knownDuplicate = await post('updates', { id });
  assert.equal(knownDuplicate.status, 409);
  assert.match((await knownDuplicate.json()).error.message, /rolled back/);
  assert.equal(download.mock.callCount(), 0);
  // Older feeds provide only the ZIP hash. Recheck the actual contents too.
  delete published[0].packageDigest;
  const duplicateFeed = await post('updates', { id });
  assert.equal(duplicateFeed.status, 409);
  assert.match((await duplicateFeed.json()).error.message, /rolled back/);
  assert.equal(download.mock.callCount(), 1);
  // An alternate ZIP digest must not let the same package through to tills.
  published[0].marketplace = true;
  published[0].url = 'https://example.test/repacked.zip';
  process.env.POSNIC_EXTENSION_ASSIGN_TILLS = '1';
  try {
    const choice = await post('till-choices', {
      id, branchId: String(branchId), releaseId: sha256, assigned: true, revision: 0,
    });
    assert.equal(choice.status, 409);
    assert.match((await choice.json()).error.message, /rolled back/);
    assert.equal(download.mock.callCount(), 2);
    assert.equal(await db.collection('extension_till_choices').countDocuments(), 0);
  } finally {
    if (savedTills === undefined) delete process.env.POSNIC_EXTENSION_ASSIGN_TILLS;
    else process.env.POSNIC_EXTENSION_ASSIGN_TILLS = savedTills;
  }
  assert.equal(runtime.get(id).packageDigest, current);
  assert.deepEqual((await states.findOne(key)).data, data);
  const staleChoice = await post('github', {
    action: 'stage', ref, assetId: 14, sha256: releases[2].sha256,
  });
  assert.equal(staleChoice.status, 409);
  assert.equal(downloads, 5);
  publish(releases);
  const fresh = await (await post('github', { action: 'list', ref })).json();
  assert.equal(fresh.assets.find(a => a.assetId === 14).status, 'approved');
  const replacement = await post('github', {
    action: 'stage',
    ref,
    assetId: 14,
    sha256: releases[2].sha256,
  });
  assert.equal(replacement.status, 200);
  assert.equal((await replacement.json()).version, '1.0.2');
  assert.equal(queue.read(root), null);
  assert.equal(
    JSON.stringify(await db.collection('extension_release_pins').find().toArray()).includes(
      'fixture-only'
    ),
    false
  );

  // A centrally required offline kit must respect the rollback even when
  // it supplies a new ZIP containing the same quarantined worker.
  const kit = path.join(root, '.rollback-kit');
  const signing = crypto.generateKeyPairSync('ed25519');
  const pem = key => key.export({ type: 'spki', format: 'pem' });
  const signed = (value, key) => {
    const payload = JSON.stringify(value);
    return { payload, signature: crypto.sign(null, Buffer.from(payload), key).toString('base64') };
  };
  const issuedAt = Date.now();
  const expiresAt = issuedAt + 60000;
  const target = { license: String(license), branchId: String(branchId) };
  const catalogue = signed({
    schemaVersion: 1, expiresAt: new Date(expiresAt), appReleases: [],
    extensions: [{ id, version, sha256, posnicVersions: '*', allowOfflineKit: true,
      url: 'https://example.test/' + id + '/' + sha256 + '/bundle' }],
  }, privateKey);
  const manifest = signed({
    kind: 'posnic.extension-kit.v1', issuedAt, expiresAt, ...target,
    assignments: [{ ...target, extensionId: id, mode: 'required', revision: 1,
      releaseId: sha256, catalogue }],
  }, signing.privateKey);
  fs.mkdirSync(kit);
  const policyKey = path.join(root, '.rollback-policy.pem');
  fs.writeFileSync(policyKey, pem(signing.publicKey));
  fs.writeFileSync(path.join(kit, 'kit.json'), JSON.stringify(manifest));
  fs.writeFileSync(path.join(kit, sha256 + '.zip'), repacked);
  for (const [name, value] of Object.entries({
    POSNIC_EXTENSION_KIT_DIR: kit, POSNIC_EXTENSION_POLICY_PUBLIC_KEY_FILE: policyKey,
  })) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[name];
      else process.env[name] = previous;
    });
  }
  config.publicKey = pem(publicKey);
  const { provision } = require('../api/src/services/extension-offline-kit');
  const installations = db.collection('extension_installations');
  const retained = await installations.findOne(key);
  const saved = await states.findOne(key);
  assert.ok(retained.quarantinedDigests.includes(candidate));
  assert.equal(saved.lifecycle.enabled, true);
  const transfers = download.mock.callCount();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await provision(db, target), [{ id, state: 'quarantined' }]);
    assert.equal(queue.read(root), null);
    await started.release();
    started = await loader.initializeInstalledExtensions({ ...config, db, desktopPolicy: 'kit' });
    assert.deepEqual(started.failures, []);
    assert.equal(runtime.get(id).packageDigest, current);
    assert.deepEqual(await installations.findOne(key), retained);
    assert.deepEqual(await states.findOne(key), saved);
    assert.equal(queue.read(root), null);
    assert.equal(download.mock.callCount(), transfers);
  }

}
