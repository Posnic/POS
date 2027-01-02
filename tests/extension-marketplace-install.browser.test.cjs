'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  path = require('node:path'),
  fs = require('node:fs'),
  crypto = require('node:crypto');
const local = (p) => require(path.resolve(p));
test(
  'listing details verify a signed ZIP and preserve shop consent through upload, restart and recovery',
  { skip: !process.env.MONGOMS_SYSTEM_BINARY },
  async (t) => {
    const { renderer, readDownload } = require('./helpers/extension-renderer.cjs');
    const express = require('express');
    const { MongoMemoryServer } = require('mongodb-memory-server');
    const { MongoClient, ObjectId } = require('mongodb');
    const saved = process.env;
    process.env = { ...saved };
    t.after(() => {
      process.env = saved;
    });
    delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
    delete process.env.POSNIC_EXTENSIONS_GITHUB_CLIENT_ID;
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'signed-ui-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    process.env.POSNIC_EXTENSIONS_ROOT = root;
    process.env.POSNIC_EXTENSIONS_PUBLIC_KEY = publicKey.export({ format: 'pem', type: 'spki' });
    process.env.POSNIC_EXTENSION_UPDATE_FEED = 'https://example.test/catalogue';
    const { AssetUpdater } = local('src/asset-updater');
    const folder = 'examples/extensions/accounting-fixture/';
    const { id, version } = local(folder + 'extension.json');
    async function packageZip(version, variant) {
      const manifest = { kind: 'extension:' + id, version, files: [] };
      const zip = require('archiver')('zip'),
        chunks = [];
      zip.on('data', (c) => chunks.push(c));
      const done = require('node:events').once(zip, 'end');
      for (const name of [
        'extension.json',
        'state.json',
        'worker.cjs',
        'index.html',
        'review.css',
        'review.js',
      ]) {
        let bytes = fs.readFileSync(folder + name);
        if (variant && name === 'extension.json') {
          const metadata = { ...JSON.parse(bytes), version };
          if (variant === 'wrong-page') metadata.contributes = { page: 'other' };
          if (variant === 'wrong-print') metadata.contributes = { printProfiles: false };
          bytes = Buffer.from(JSON.stringify(metadata));
        }
        manifest.files.push({ path: name, sha256: AssetUpdater.hash(bytes) });
        if (variant === 'modified' && name === 'worker.cjs')
          bytes = Buffer.concat([bytes, Buffer.from('\n// changed after signing')]);
        zip.append(bytes, { name });
      }
      const key = variant === 'wrong-key' ? crypto.generateKeyPairSync('ed25519').privateKey : privateKey;
      if (variant !== 'unsigned')
        manifest.signature = crypto
          .sign(null, Buffer.from(AssetUpdater.signedPayload(manifest)), key)
          .toString('base64');
      zip.append(JSON.stringify(manifest), { name: 'manifest.json' });
      await zip.finalize();
      await done;
      return { manifest, bytes: Buffer.concat(chunks) };
    }
    const { manifest, bytes } = await packageZip(version);
    const approval = { id, version, packageDigest: AssetUpdater.hash(Buffer.from(JSON.stringify(manifest))),
      sha256: AssetUpdater.hash(bytes), execution: 'trusted-node-v1', status: 'approved' };
    let reviews = null;
    t.mock.method(local('api/src/services/extension-release-review'), 'approvals', () => reviews);
    let download = bytes;
    let payload = JSON.stringify({
      schemaVersion: 1,
      extensions: [
        {
          id,
          version,
          sha256: AssetUpdater.hash(bytes),
          displayName: 'Accounting practice',
          description: 'Synthetic sales and refunds',
          marketplace: true,
          featured: true,
          allowDownload: true,
          posnicVersions: '*',
          url: 'https://example.test/demo.zip',
        },
      ],
      appReleases: [],
      expiresAt: new Date(Date.now() + 600000),
    });
    let unavailable = false;
    let attempts = 0;
    t.mock.method(global, 'fetch', async (u) => {
      if (unavailable) {
        attempts++;
        throw Error('synthetic offline catalogue');
      }
      if (String(u) === 'https://example.test/demo.zip') return new Response(download);
      assert.equal(String(u), process.env.POSNIC_EXTENSION_UPDATE_FEED);
      return Response.json({
        payload,
        signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64'),
      });
    });
    const mongo = await MongoMemoryServer.create({
      binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
    });
    let client;
    t.after(async () => {
      await client?.close();
      await mongo.stop();
    });
    client = await MongoClient.connect(mongo.getUri());
    const db = client.db('fixture'),
      branchId = new ObjectId(),
      license = new ObjectId(),
      _id = new ObjectId();
    await db.collection('branches').insertOne({ _id: branchId, license });
    let refresh = req => req.user;
    const app = express();
    app.use(express.json());
    app.get('/', (req, res) => res.sendFile(path.resolve('frontend/modules/extensions.html')));
    app.use(
      '/api/extensions/v1',
      local('api/src/routes/extensions.routes').createRouter({
        operator: { revalidateOperator: async req => refresh(req) },
        authenticate: (req, res, next) => {
          req.db = db;
          req.tenantContext = { licenseId: license, branchId };
          req.user = { _id, usertype: 'owner' };
          next();
        },
      })
    );
    const server = app.listen(0, '127.0.0.1');
    await require('events').once(server, 'listening');
    t.after(() => server.close());
    const p = await renderer(t);
    p.setDefaultTimeout(5500);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.goto('http://127.0.0.1:' + server.address().port);
    if (process.env.POSNIC_TEST_EXTENSION_ELECTRON)
      assert.equal(await p.evaluate(() => typeof window.electronAPI?.diagnostics?.state), 'function');
    await p.addStyleTag({ path: 'frontend/static/style/css/bootstrap.min.css' });
    await p.addScriptTag({ path: 'frontend/static/script/js/jquery.min.js' });
    await p.evaluate(() => {
      window.activeBranch = 'demo';
      window.PosnicPro = {
        i18n: { t: (k, s) => s },
        HideSideBarModal() {},
        local: { get: () => window.activeBranch },
        request: async (o, yes, no) => {
          const r = await fetch('/api/' + o.url, {
            method: o.method,
            headers: { 'Content-Type': o.contentType || 'application/json' },
            body: o.data,
          });
          const data = await r.json();
          if (r.ok) yes(data);
          else no({ responseJSON: data });
        },
      };
    });
    await p.addScriptTag({ path: 'frontend/static/script/js/modules/js/extensions.js' });
    const tab = (v) => p.evaluate((value) => PosnicPro.extensions.showDataTablePage(value), v);
    const button = (name) => p.getByRole('button', { name, exact: true });
    const queue = local('api/src/services/extension-install-queue');
    const dialog = p.getByRole('dialog');
    const details = () => button('Details').click();
    await tab('marketplace');
    await p.getByText('Accounting practice', { exact: true }).first().waitFor();
    await details();
    await dialog.getByText('Posnic approval unavailable', { exact: true }).waitFor();
    await p.evaluate(() => {
      window.activeBranch = 'another';
      window.jQuery(document).trigger('posnic:branch-changed');
      window.activeBranch = 'demo';
    });
    assert.equal(await dialog.count(), 0);
    assert.equal(await p.getByText('Accounting practice', { exact: true }).count(), 0);
    assert.equal(queue.read(root), null);
    await button('Reopen Extensions').press('Enter');
    await details();
    const archive = await readDownload(p, dialog.getByRole('button', { name: 'Download ZIP' }));
    assert.deepEqual(archive, bytes);
    assert.equal(queue.read(root), null);
    assert.equal(fs.existsSync(path.join(root, id)), false);
    // A withdrawn first upload must leave no empty installation for startup.
    reviews = [{ ...approval, status: 'blocked' }];
    await button('Upload ZIP').click();
    await p.locator('#px-upload input[type=file]').setInputFiles({
      name: 'withdrawn.zip',
      mimeType: 'application/zip',
      buffer: archive,
    });
    await button('Verify package').click();
    await p.getByText(/This release was withdrawn/).waitFor();
    const loader = local('api/src/services/extension-package-loader');
    async function restartWithoutApproval() {
      // A Windows till supplies a database. A hosted runtime loads the
      // shared package root separately from its tenant databases.
      for (const database of [db, undefined]) {
        const start = await loader.initializeInstalledExtensions({ root, publicKey, db: database });
        try {
          assert.deepEqual(start.failures, []);
          assert.deepEqual(start.loaded, []);
          assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
        } finally {
          await start.release();
        }
      }
    }
    await restartWithoutApproval();
    assert.equal(fs.existsSync(path.join(root, id)), false);
    reviews = null;
    await tab('marketplace');
    await details();
    reviews = [approval];
    await button('Verify and review access').click();
    await p.getByText(/Posnic approval changed/).waitFor();
    assert.equal(fs.existsSync(path.join(root, id)), false);
    await tab('marketplace');
    await button('Install extension').click();
    await p.getByText('Approved by Posnic for this ZIP.').waitFor();
    await button('Continue access review').press('Enter');
    await p.locator('fieldset:focus').waitFor();
    await button('Apply on next restart').waitFor();
    assert.equal(queue.read(root), null);
    assert.equal(await db.collection('extension_installations').countDocuments(), 0);
    await restartWithoutApproval();
    const installations = db.collection('extension_installations');
    const sibling = await installations.insertOne({
      license,
      branch_id: new ObjectId(),
      extensionId: id,
      enabled: true,
    });
    const missing = await loader.initializeInstalledExtensions({ root, publicKey, db });
    try {
      assert.deepEqual(missing.failures, [{ id, code: 'ENOENT' }]);
      assert.deepEqual(missing.loaded, []);
    } finally {
      await missing.release();
      await installations.deleteOne({ _id: sibling.insertedId });
    }
    await details();
    await button('Return to access review').click();
    reviews = [];
    await button('Apply on next restart').click();
    await p.getByText(/Posnic approval changed/).waitFor();
    assert.equal(queue.read(root), null);
    assert.equal(await db.collection('extension_installations').countDocuments(), 0);
    reviews = [approval];
    await tab('marketplace');
    await button('Install').click();
    await button('Apply on next restart').waitFor();
    await button('Apply on next restart').click();
    await button('Cancel queued installation').waitFor();
    const digest = queue.read(root).packageDigest;
    reviews = null;
    await assert.rejects(queue.apply({ root, publicKey, db }), {
      code: 'extension_review_changed',
    });
    assert.equal(queue.read(root).packageDigest, digest);
    assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
    assert.equal(fs.existsSync(path.join(root, id, 'activation.pending.json')), false);
    await tab('installation');
    await p.getByText(/Release approval changed or could not be verified/).waitFor();
    assert.equal(await p.getByText(/is ready to install/).count(), 0);
    reviews = [];
    await button('Cancel queued installation').click();
    await p.getByText('Install from a ZIP file').waitFor();
    assert.equal(queue.read(root), null);
    await restartWithoutApproval();
    unavailable = true;
    await p.evaluate(() => {
      Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    });
    await tab('marketplace');
    await p.getByText(/You’re offline/).waitFor();
    await p.getByText(/Upload ZIP to review/).waitFor();
    if (process.env.PRINT_EVIDENCE_DIR)
      await p.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Offline-catalogue.png'),
        fullPage: true,
      });
    const failedBrowse = attempts;
    assert.ok(failedBrowse > 0);
    // The OS may report a working network while the catalogue is down.
    // Even then an explicit upload must not start an online update check.
    let updateChecks = 0;
    p.on('request', (request) => {
      if (request.url().endsWith('/installation/updates')) updateChecks++;
    });
    await p.evaluate(() => { delete navigator.onLine; });
    await button('Upload ZIP').click();
    const file = p.locator('#px-upload input[type=file]');
    await file.waitFor();
    assert.ok(await file.evaluate((node) => node === document.activeElement));
    await file.setInputFiles({ name: 'sample.zip', mimeType: 'application/zip', buffer: archive });
    reviews = [{ ...approval, status: 'blocked' }];
    await button('Verify package').click();
    await p.getByText(/This release was withdrawn/).waitFor();
    assert.ok(await file.evaluate((node) => node === document.activeElement));
    assert.equal(queue.read(root), null);
    assert.equal(await button('Apply on next restart').count(), 0);
    process.env.POSNIC_EXTENSION_REVIEWS_FILE = path.join(root, 'missing-approval.json');
    reviews = null;
    await button('Verify package').click();
    await p.getByText(/Refresh the signed approval list/).waitFor();
    assert.ok(await file.evaluate((node) => node === document.activeElement));
    assert.equal(queue.read(root), null);
    assert.equal(await button('Apply on next restart').count(), 0);
    delete process.env.POSNIC_EXTENSION_REVIEWS_FILE;
    reviews = [];
    await button('Verify package').click();
    const warning = p.getByText(/Not reviewed by Posnic. Installation requires/);
    await warning.waitFor();
    const contrast = await warning.evaluate((element) => {
      const luminance = (color) => color.match(/[0-9.]+/g).slice(0, 3).reduce((sum, value, i) => {
        const c = Number(value) / 255;
        return sum + [0.2126, 0.7152, 0.0722][i] *
          (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      }, 0);
      const style = getComputedStyle(element);
      const a = luminance(style.color), b = luminance(style.backgroundColor);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    });
    assert.ok(contrast >= 4.5, 'The unreviewed publisher warning must be legible');
    await p.getByText(/Package signature verified for/).waitFor();
    if (process.env.PRINT_EVIDENCE_DIR)
      await p.screenshot({
        path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-archive-review.png'),
        fullPage: true,
      });
    assert.equal(await button('Apply on next restart').count(), 0);
    assert.equal(queue.read(root), null);
    // A suppressed UI action must also be rejected by the authenticated API.
    const beforeRejected = await installations.find({}).toArray();
    for (const status of [undefined, 'unreviewed', 'approved']) {
      const result = await p.request.post(new URL('/api/extensions/v1/installation/activate', p.url()).href, {
        data: { id, version, archiveReview: status && { status, sha256: approval.sha256 } },
      });
      assert.equal(result.status(), 409);
      assert.match((await result.json()).error.message, /Posnic approval|verified ZIP changed/);
      assert.equal(queue.read(root), null);
      assert.deepEqual(await installations.find({}).toArray(), beforeRejected);
    }
    await button('Back to installation').click();
    reviews = [approval];
    await file.setInputFiles({ name: 'sample.zip', mimeType: 'application/zip', buffer: archive });
    await button('Verify package').click();
    // The initial request authenticated an owner. Change the live session
    // only at the last permission check, after the package was reviewed.
    const deniedLog = db.collection('audit_log');
    const denial = { event: 'access_denied', entity: 'extensions', license, branch_id: branchId, actor_user_id: _id };
    let deniedCount = await deniedLog.countDocuments(denial);
    for (refresh of [
      () => null,
      req => ({ ...req.user, usertype: 'cashier' }),
      req => ({ ...req.user, _id: new ObjectId() }),
      req => { req.tenantContext.branchId = new ObjectId(); return req.user; },
      req => { req.tenantContext.licenseId = new ObjectId(); return req.user; },
      () => { throw Error('private-session-detail'); },
    ]) {
      const pending = p.waitForResponse(r => r.url().endsWith('/installation/activate'));
      await button('Apply on next restart').click();
      const denied = await pending;
      assert.equal(denied.status(), 403);
      const message = 'Access changed. Sign in and review extension permissions again.';
      assert.equal((await denied.json()).error.message, message);
      await p.getByText(message, { exact: true }).waitFor({ timeout: 3000 });
      assert.equal(queue.read(root), null);
      assert.deepEqual(await installations.find({}).toArray(), beforeRejected);
      assert.equal(fs.existsSync(path.join(root, id, 'current')), false);
      const events = await deniedLog.find(denial).sort({ _id: -1 }).toArray();
      assert.equal(events.length, ++deniedCount);
      const { _id: eventId, at, ...fields } = events[0];
      assert.ok(eventId && at instanceof Date);
      assert.deepEqual(fields, { ...denial, details: { method: 'POST', status: 403 } });
    }
    refresh = req => req.user;
    await button('Apply on next restart').click();
    await button('Cancel queued installation').waitFor();
    assert.equal(queue.read(root).id, id);
    assert.equal(queue.read(root).packageDigest, digest);
    await queue.apply({ root, publicKey, db });
    assert.equal(attempts, failedBrowse);
    assert.equal(updateChecks, 0);
    const installed = await db.collection('extension_installations').findOne({
      extensionId: id,
      license,
      branch_id: branchId,
    });
    assert.equal(installed.enabled, true);
    assert.equal(installed.packageDigest, digest);
    assert.equal(installed.accessConsent.packageDigest, digest);
    assert.deepEqual(installed.accessConsent.archiveReview, {
      status: 'approved',
      sha256: approval.sha256,
    });
    assert.deepEqual(installed.accessConsent.permissions.slice().sort(), [
      'state.read',
      'state.write',
    ]);
    // A rejected update must explain the refusal without changing the working release.
    const beforeUpdates = await installations.find({}).toArray();
    const namespaces = db.collection('extension_namespaces');
    const beforeData = await namespaces.find({}).toArray();
    for (const [variant, code, warning] of [
      ['unsigned', 'extension_unsigned', /package is unsigned/i],
      ['wrong-key', 'extension_bad-signature', /signature is not trusted/i],
      ['modified', 'extension_hash_invalid', /package files have changed/i],
      ['wrong-page', 'extension_page_contribution_invalid', /invalid page settings/i],
      ['wrong-print', 'extension_print_profiles_invalid', /invalid print settings/i],
      ['withdrawn', 'extension_release_withdrawn', /release was withdrawn/i],
    ]) {
      const next = await packageZip('2.9.1', variant);
      reviews = [approval, {
        ...approval,
        version: next.manifest.version,
        packageDigest: AssetUpdater.hash(Buffer.from(JSON.stringify(next.manifest))),
        sha256: AssetUpdater.hash(next.bytes),
        status: 'blocked',
      }];
      await tab('marketplace');
      await button('Upload ZIP').click();
      await file.setInputFiles({
        name: variant + '.zip', mimeType: 'application/zip', buffer: next.bytes,
      });
      const response = p.waitForResponse(r => r.url().endsWith('/installation/stage'));
      await button('Verify package').click();
      const reply = await response;
      assert.equal(reply.status(), variant === 'withdrawn' ? 409 : 422);
      assert.equal((await reply.json()).error.code, code);
      await p.getByText(warning).waitFor({ timeout: 3000 });
      assert.ok(await file.evaluate(node => node === document.activeElement));
      assert.equal(await button('Apply on next restart').count(), 0);
      assert.equal(queue.read(root), null);
      const started = await loader.initializeInstalledExtensions({ root, publicKey, db });
      try {
        assert.deepEqual(started.loaded, [id]);
        assert.deepEqual(started.failures, []);
        if (variant === 'wrong-page' || variant === 'wrong-print') {
          // A signed catalogue update must explain invalid settings just like a ZIP upload.
          const feed = JSON.parse(payload);
          download = next.bytes;
          Object.assign(feed.extensions[0], {
            version: next.manifest.version,
            sha256: AssetUpdater.hash(download),
          });
          payload = JSON.stringify(feed);
          reviews[1].status = 'approved';
          unavailable = false;
          await tab('installation');
          const update = button('Update');
          const updating = p.waitForResponse(r =>
            r.url().endsWith('/installation/updates') && r.request().method() === 'POST'
          );
          await update.click();
          const rejected = await updating;
          assert.equal(rejected.status(), 422);
          assert.equal((await rejected.json()).error.code, code);
          await p.getByText(warning).waitFor({ timeout: 3000 });
          assert.ok(await update.isEnabled());
          assert.equal(queue.read(root), null);
          unavailable = true;
        }
      } finally {
        await started.release();
      }
      assert.equal(fs.readFileSync(path.join(root, id, 'current'), 'utf8').trim(), version);
      assert.deepEqual(await installations.find({}).toArray(), beforeUpdates);
      assert.deepEqual(await namespaces.find({}).toArray(), beforeData);
    }
    reviews = [approval];
    await tab('recovery');
    await button('Disable and retain data').click();
    await p.getByText('Disabled · data retained', { exact: true }).waitFor();
    const state = await db.collection('extension_namespaces').findOne({ extensionId: id });
    assert.equal(state.lifecycle.enabled, false);
    // Restaging on an existing product must not hide a damaged installation,
    // even when hosted startup has no tenant database to inspect.
    fs.unlinkSync(path.join(root, id, 'current'));
    await local('api/src/services/extension-installation').stageExtensionArchive(archive, {
      root,
      publicKey,
    });
    const hosted = await loader.initializeInstalledExtensions({ root, publicKey });
    try {
      assert.deepEqual(hosted.failures, [{ id, code: 'ENOENT' }]);
      assert.deepEqual(hosted.loaded, []);
    } finally {
      await hosted.release();
    }
    assert.deepEqual(errors, []);
  }
);
