'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const setup = require('./helpers/extension-setup-delivery.cjs');

test('Windows wizard sends the login transition only after recovery confirmation', {
  skip: !process.env.POSNIC_TEST_EXTENSION_ELECTRON,
}, async (t) => {
  const { renderer } = require('./helpers/extension-renderer.cjs');
  let desktop;
  const page = await renderer(t, { width: 1024, height: 780 }, async (app) => {
    desktop = app;
    await app.evaluate(({ app, ipcMain }) => {
      app.setupEvents = [];
      ipcMain.handle('install:state', () => ({ existing: false, connected: false }));
      ipcMain.handle('get-api-port', () => 5555);
      ipcMain.handle('backup:get-default-path', () => '');
      ipcMain.handle('cloud:cancel-authorization', () => true);
      ipcMain.on('load-page', (event, page) => {
        app.setupEvents.push({ page, main: event.senderFrame === event.sender.mainFrame });
      });
    });
  });
  page.setDefaultTimeout(6000);
  await page.route(/^https?:/, (route) => route.abort());
  const wizard = require('node:url').pathToFileURL(path.resolve(__dirname, '../src/install-wizard.html'));
  await page.goto(wizard.href);
  await page.locator('#chooseLocalBtn').click();
  await page.locator('#stepQuick').waitFor();
  // Substitute only the completed installation reply. No database credentials,
  // external setup service or real recovery codes enter the page.
  await page.evaluate(() => window.finishInstallation({
    recoveryAccount: 'Example owner', recoveryCodes: ['SYNTHETIC-ONLY'],
  }));
  const next = page.locator('#recoveryContinue');
  assert.ok(await next.isDisabled());
  const events = () => desktop.evaluate(({ app }) => app.setupEvents);
  assert.deepEqual(await events(), []);
  await page.locator('#recoverySaved').check();
  await next.press('Enter');
  await page.waitForFunction(() => document.getElementById('recoveryCodes').textContent === '');
  assert.deepEqual(await events(), [{ page: 'login', main: true }]);
});
test('Windows pairing starts assignment delivery after the downloaded shop is verified', {
  skip: !process.env.POSNIC_TEST_EXTENSION_ELECTRON,
}, async (t) => {
  const { renderer } = require('./helpers/extension-renderer.cjs');
  let desktop;
  const page = await renderer(t, { width: 1024, height: 780 }, async (app) => {
    desktop = app;
    await app.evaluate(({ app, ipcMain }) => {
      app.delivery = [];
      const host = app.setupDelivery({
        db: { collection: (name) => ({ countDocuments: async () => {
          app.delivery.push(name);
          return 1;
        } }) },
        env: { POSNIC_EXTENSION_POLICY_SYNC: '1', POSNIC_EXTENSION_CLOUD_CONFIG: 'fixture' },
        watch: () => { app.delivery.push('watch'); return { stop() {} }; },
      });
      ipcMain.handle('cloud:check-data', host.events.get('cloud:check-data'));
      ipcMain.handle('cloud:pair', () => { app.delivery.push('pair'); return { ok: true }; });
      ipcMain.handle('cloud:status', () => ({ sync: { initialSyncComplete: true } }));
      ipcMain.handle('install:state', () => ({ existing: false, connected: false }));
      ipcMain.handle('get-api-port', () => 5555);
      ipcMain.handle('backup:get-default-path', () => '');
      ipcMain.handle('cloud:cancel-authorization', () => true);
    });
  });
  page.setDefaultTimeout(9000);
  await page.route(/^https?:/, (route) => route.abort());
  await page.goto(require('node:url').pathToFileURL(path.resolve(__dirname, '../src/install-wizard.html')).href);
  await page.locator('#chooseCloudBtn').click();
  await page.locator('#pairDetails summary').click();
  await page.locator('#pairCode').fill('SYNTHETIC');
  await page.locator('#pairBtn').press('Enter');
  await page.getByText(/All data downloaded/).waitFor();
  assert.deepEqual(await desktop.evaluate(({ app }) => app.delivery), ['pair', 'users', 'branches', 'watch']);
});

function profile(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'setup-delivery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
test('download checks defer empty shops and refuse failed or unrelated setup frames', async (t) => {
  const root = profile(t);
  const marker = path.join(root, '.setup-review');
  fs.writeFileSync(marker, '');
  let users = 0;
  const db = { collection: (name) => ({ countDocuments: async () => {
    if (users === null) throw Error('fixture');
    return name === 'users' ? users : 1;
  } }) };
  const watch = t.mock.fn(() => ({ stop() {} }));
  const host = setup({ root, db, watch, env: { POSNIC_EXTENSION_POLICY_SYNC: '1' } });
  assert.equal((await host.check()).users, 0);
  users = null;
  assert.equal((await host.check()).ok, false);
  users = 1;
  assert.equal((await host.check({ url: 'about:blank' })).ok, false);
  assert.equal(watch.mock.callCount(), 0);
  assert.ok(fs.existsSync(marker));
  assert.equal((await host.check()).ok, true);
  assert.equal((await host.check()).ok, true);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(watch.mock.callCount(), 1);
  assert.deepEqual(host.calls, ['connectors']);
  host.finish();
  assert.equal(watch.mock.callCount(), 1);
  assert.deepEqual(host.calls, ['connectors', 'login']);
});

test('fresh paired shop starts one watcher after wizard completion without waiting for polling', (t) => {
  const root = profile(t);
  const marker = path.join(root, '.setup-review');
  fs.writeFileSync(marker, '');
  const db = {};
  const stop = t.mock.fn();
  const watch = t.mock.fn(() => ({ stop }));
  const host = setup({ root, db, watch, env: {
    POSNIC_EXTENSION_POLICY_SYNC: '1', POSNIC_EXTENSION_CLOUD_CONFIG: 'fixture',
  } });
  host.finish({ url: 'about:blank' });
  assert.equal(fs.existsSync(marker), true);
  assert.deepEqual(host.calls, []);
  assert.equal(watch.mock.callCount(), 0);
  host.finish();
  assert.equal(fs.existsSync(marker), false);
  assert.equal(watch.mock.callCount(), 1);
  const [database, options] = watch.mock.calls[0].arguments;
  assert.equal(database, db);
  assert.equal(options.manual, true);
  assert.equal(options.active(), true);
  assert.deepEqual(host.calls, ['connectors', 'login']);
  host.finish();
  assert.equal(watch.mock.callCount(), 1);
  host.state.shutdownInProgress = true;
  assert.equal(options.active(), false);
  host.events.get('will-quit')();
  assert.equal(stop.mock.callCount(), 1);
});
test('local manager sees connector health only for a currently authorized till', {
  skip: !process.env.MONGOMS_SYSTEM_BINARY,
}, async (t) => {
  const { MongoMemoryServer } = require('mongodb-memory-server');
  const { MongoClient, ObjectId } = require('mongodb');
  const registry = require('../api/src/services/extension-runtime');
  const { visibleExtensions } = require('../api/src/services/extension-directory');
  const grants = require('../api/src/services/extension-desktop-grants');
  const mongo = await MongoMemoryServer.create();
  const client = await MongoClient.connect(mongo.getUri());
  t.after(async () => {
    registry.clear();
    await client.close();
    await mongo.stop();
  });
  const db = client.db('practice');
  const license = new ObjectId(), branchId = new ObjectId();
  const id = 'example.counter', packageDigest = 'b'.repeat(64);
  const accessPolicy = { permissions: [{ id: 'background.run', required: true }] };
  const descriptor = {
    id, version: '1.0.0', accessPolicy, plan() {},
    desktopConnector: { name: 'practice', version: '1.2.3' },
  };
  registry.registerVerified(descriptor, packageDigest);
  await db.collection('branches').insertOne({ _id: branchId, license });
  const installs = db.collection('extension_installations');
  await installs.insertOne({
    license, branch_id: branchId, extensionId: id, enabled: true, packageDigest, version: descriptor.version,
    accessConsent: {
      packageDigest, permissions: ['background.run'],
      policyDigest: require('../src/extension-access-policy').digest(accessPolicy),
    },
  });
  const req = { db, tenantContext: { licenseId: license, branchId }, user: { _id: new ObjectId(), usertype: 'owner' } };
  const inventory = async () => (await visibleExtensions(req, registry, { includeBackground: true })).extensions;
  assert.equal((await inventory())[0].connectorState, undefined);
  const host = setup({ root: profile(t), db, needsWizard: false, env: {} });
  let state = 'running';
  host.state.connectorSupervisor.desktopState = (name, version) => {
    assert.equal(name, 'practice');
    assert.equal(version, '1.2.3');
    return state;
  };
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await inventory())[0].connectorState, 'setup-required');
  t.mock.method(grants, 'active', (binding) =>
    binding.packageDigest === packageDigest && binding.branchId === String(branchId) &&
    binding.license === String(license) && binding.extensionId === id
  );
  assert.equal(registry.desktopObserver(client.db('another')), undefined);
  assert.deepEqual((await visibleExtensions(req)).extensions, []);
  const staff = { ...req, user: { access: { extensions: { read: true } } } };
  assert.deepEqual((await visibleExtensions(staff, registry, { includeBackground: true })).extensions, []);
  const page = await require('./helpers/extension-renderer.cjs').renderer(t, { width: 1080, height: 720 });
  const app = require('express')();
  app.get('/', (_, res) => res.sendFile(path.resolve('frontend/modules/extensions.html')));
  app.use(require('express').json());
  let managerActive = true;
  const checks = { GET: 0, POST: 0 };
  app.use('/extensions/v1', require('../api/src/routes/extensions.routes').createRouter({
    operator: {
      async revalidateOperator(request) {
        // Reading the recovery inventory also rechecks payment visibility.
        // Keep those checks separate from the checks immediately before writes.
        checks[request.method]++;
        return managerActive ? req.user : { ...req.user, usertype: 'cashier' };
      },
    },
    authenticate(request, response, next) {
      Object.assign(request, req);
      next();
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await page.goto('http://127.0.0.1:' + server.address().port);
  await page.addStyleTag({ content: 'body { padding: 15px; }' });
  await page.addStyleTag({ path: path.resolve('frontend/static/style/css/bootstrap.min.css') });
  await page.evaluate(() => {
    window.$ = (selector) => ({
      hide() { document.querySelectorAll(selector).forEach((node) => { node.style.display = 'none'; }); },
      show() { document.querySelectorAll(selector).forEach((node) => { node.style.display = 'block'; }); },
    });
    window.PosnicPro = {
      local: { get: () => 'practice' }, HideSideBarModal() {},
      i18n: { t: (key, fallback) => fallback },
      async request(params, done, fail) {
        if (params.url.endsWith('/updates')) return done({ updates: [] });
        const response = await fetch('/' + params.url, {
          method: params.method, body: params.data, headers: { 'Content-Type': 'application/json' },
        });
        const data = await response.json();
        if (!response.ok) return fail({ responseJSON: data });
        done(data);
      },
    };
  });
  await page.addScriptTag({ path: path.resolve('frontend/static/script/js/modules/js/extensions.js') });
  for (const [value, label] of [
    ['running', 'Connector process running'],
    ['setup-required', 'Connector setup required'],
    ['version-mismatch', 'Connector version mismatch'],
    ['failed', 'Connector failed'],
  ]) {
    state = value;
    const rows = await inventory();
    assert.equal(rows[0].connectorState, value);
    assert.equal(JSON.stringify(rows).includes(packageDigest), false);
    await page.evaluate(() => PosnicPro.extensions.showDataTablePage('installed'));
    const card = page.locator('#extensions_content article');
    await card.getByText(label).waitFor({ timeout: 3000 });
    assert.equal(await card.getByRole('button', { name: 'Open recovery for ' + id, exact: true }).count(), ['failed', 'version-mismatch'].includes(value) ? 1 : 0);
  }
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Connector-health.png') });
  state = 'running';
  await installs.updateOne({ extensionId: id }, { $set: { 'accessConsent.revoked': true } });
  assert.equal((await inventory())[0].connectorState, 'unknown');
  await page.getByRole('button', { name: 'Open recovery for ' + id }).click();
  const panel = page.getByRole('group', { name: 'Recovery for ' + id });
  await panel.waitFor({ timeout: 4000 });
  assert.equal(await panel.evaluate((node) => node === document.activeElement), true);
  managerActive = false;
  const denied = await page.request.post('http://127.0.0.1:' + server.address().port +
    '/extensions/v1/installation/recovery', { data: { id, action: 'disable' } });
  assert.equal(denied.status(), 403);
  assert.ok(checks.GET > 0);
  assert.equal(checks.POST, 1);
  assert.equal((await inventory())[0].enabled, true);
  managerActive = true;
  await panel.getByRole('button', { name: 'Disable and retain data' }).click();
  await panel.getByText('Disabled · data retained').waitFor({ timeout: 4000 });
  assert.equal(checks.POST, 2);
  const [disabled] = await inventory();
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.connectorState, undefined);
});

test('existing profiles start normally and no extension configuration preserves setup behavior', (t) => {
  const root = profile(t);
  const provision = t.mock.fn(async () => []);
  const host = setup({ root, db: {}, needsWizard: false, provision, env: { POSNIC_EXTENSION_KIT_DIR: root } });
  assert.equal(provision.mock.callCount(), 1);
  assert.deepEqual(host.calls, ['connectors']);
  const plain = setup({ root, db: {}, env: {} });
  assert.deepEqual(plain.calls, ['connectors']);
});
test('safe mode, shutdown and failed kits never hold up login', async (t) => {
  const root = profile(t);
  for (const mode of ['safe', 'shutdown', 'invalid']) {
    const provision = t.mock.fn(async () => { throw Error('fixture'); });
    const host = setup({ root, db: {}, provision, env: { POSNIC_EXTENSION_KIT_DIR: root } });
    host.state.shutdownInProgress = mode === 'shutdown';
    if (mode === 'safe') host.state.extensionStartup.reason = 'manual';
    host.finish();
    assert.ok(host.calls.includes('login'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(provision.mock.callCount(), mode === 'invalid' ? 1 : 0);
    assert.equal(host.calls.includes('warning'), mode === 'invalid');
  }
});
