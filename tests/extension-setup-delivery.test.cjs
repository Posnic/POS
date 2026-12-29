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
