'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const nativeDownloads = new WeakMap();
async function renderer(t, viewport, configureDesktop) {
  const { chromium, _electron } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const executablePath = process.env.POSNIC_TEST_EXTENSION_ELECTRON;
  if (!executablePath) {
    const browser = await chromium.launch({ headless: true });
    t.after(() => browser.close());
    return browser.newPage({ viewport });
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-renderer-'));
  const env = { ...process.env, POSNIC_TEST_EXTENSION_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  t.after(async () => {
    try {
      if (app)
        assert.equal(
          await app.evaluate(() => process.exitCode || 0),
          0,
          'Renderer diagnostics reported an error'
        );
    } finally {
      await app?.close();
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
    }
  });
  app = await _electron.launch({
    executablePath,
    env,
    args: ['--user-data-dir=' + profile, path.join(__dirname, 'extension-electron-window.cjs')],
    timeout: 20000,
  });
  const page = await app.firstWindow({ timeout: 10000 });
  const state = await app.evaluate(({ BrowserWindow }) => {
    const [window] = BrowserWindow.getAllWindows();
    const prefs = window.webContents.getLastWebPreferences();
    return [
      window.isVisible(),
      window.isFocused(),
      window.webContents.isOffscreen(),
      prefs.sandbox,
      prefs.contextIsolation,
      prefs.webSecurity,
      prefs.nodeIntegration,
      process.versions.electron,
    ];
  });
  assert.deepEqual(state, [
    false,
    false,
    true,
    true,
    true,
    true,
    false,
    require('../../package-lock.json').packages['node_modules/electron'].version,
  ]);
  t.diagnostic('Offscreen Electron ' + state[7] + ' · sandboxed Posnic renderer');
  if (viewport) {
    await app.evaluate(({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height);
    }, viewport);
  }
  if (configureDesktop) await configureDesktop(app);
  nativeDownloads.set(page, { app, profile });
  return page;
}
async function readDownload(page, button, expectedName) {
  const native = nativeDownloads.get(page);
  if (native) {
    // Each click must wait for its own file, even when the filename repeats.
    await native.app.evaluate(({ app }) => app.expectDownload());
    await button.click();
    const state = await native.app.evaluate(({ app }) =>
      Promise.race([
        app.testDownload,
        new Promise((resolve) => setTimeout(() => resolve('timeout'), 8000)),
      ])
    );
    assert.equal(state.state, 'completed');
    if (expectedName) assert.equal(state.name, expectedName);
    const file =
      state.name === 'posnic-extensions.lock.json' ? 'version-lock.json' : 'verified-download.zip';
    return fs.readFileSync(path.join(native.profile, file));
  }
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  try {
    if (expectedName) assert.equal(download.suggestedFilename(), expectedName);
    return fs.readFileSync(await download.path());
  } finally {
    await download.delete();
  }
}
module.exports = { renderer, readDownload };
