'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

test('startup fallback works without API and the manager sees why the till paused extensions', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 800, height: 540 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.addInitScript(() => {
    window.restartCount = 0;
    window.electronAPI = {
      startup: {
        withoutExtensions: async () => {
          window.restartCount++;
          return true;
        },
      },
    };
  });
  const url = pathToFileURL(path.resolve('src/loading.html'));
  url.searchParams.set('startupError', 'Posnic could not start');
  url.searchParams.set('details', 'Review installed extensions or open the log for details.');
  await page.goto(url.href);
  const restart = page.getByRole('button', { name: 'Restart without extensions' });
  await restart.focus();
  await page.keyboard.press('Enter');
  await page.getByText('Restart requested.', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.restartCount), 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'extension-startup-recovery.png'),
      animations: 'disabled',
      fullPage: true,
    });
  await page.goto('about:blank');
  await page.setContent(fs.readFileSync('frontend/modules/extensions.html', 'utf8'));
  await page.addStyleTag({ path: 'frontend/static/style/css/bootstrap.min.css' });
  await page.evaluate(() => {
    window.$ = (selector) => ({
      hide() {
        document.querySelectorAll(selector).forEach((n) => (n.style.display = 'none'));
      },
      show() {
        document.querySelectorAll(selector).forEach((n) => (n.style.display = 'block'));
      },
    });
    window.owner = true;
    window.PosnicPro = {
      i18n: { t: (_, fallback) => fallback },
      HideSideBarModal() {},
      local: { get: () => 'demo' },
      request(options, done) {
        if (options.url.endsWith('/installation/status'))
          return done({ available: !window.broken, safeMode: true, unavailableReason: window.broken });
        if (options.url.endsWith('/installation/recovery'))
          return done({ items: [{ id: 'example.orders', version: '1.2.0', enabled: true }] });
        done({ extensions: [], canManage: window.owner, safeReason: 'interrupted' });
      },
    };
  });
  await page.addScriptTag({ path: 'frontend/static/script/js/modules/js/extensions.js' });
  await page.evaluate(() => PosnicPro.extensions.showDataTablePage());
  await page.getByText(/Two starts did not finish/).waitFor();
  await page.getByRole('button', { name: 'Recovery', exact: true }).click();
  await page.getByRole('button', { name: 'Disable and retain data' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Check for repair' }).count(), 0);
  await page.getByText('Paused · enabled on normal startup',{exact:true}).waitFor();
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'extension-auto-paused.png'),
      animations: 'disabled',
      fullPage: true,
    });
  await page.evaluate(() => { window.broken = 'queue'; });
  await page.getByRole('button', { name: 'Install or update', exact: true }).click();
  await page.getByText(/cannot read the installation queue/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Cancel queued installation' }).count(), 0);
  assert.equal(await page.locator('input[type=file]').count(), 0);
  await page.getByRole('button', { name: 'Recovery', exact: true }).click();
  await page.getByText(/cannot read the installation queue.*retain its data/).waitFor();
  await page.getByRole('button', { name: 'Disable and retain data' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Review previous version' }).count(), 0);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({
      path: path.join(process.env.PRINT_EVIDENCE_DIR, 'extension-queue-recovery.png'),
      animations: 'disabled',
      fullPage: true,
    });
  await page.evaluate(() => {
    window.owner = false;
    return PosnicPro.extensions.showDataTablePage();
  });
  await page.getByText(/Contact your shop manager/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Recovery', exact: true }).count(), 0);
  assert.deepEqual(errors, []);
});
