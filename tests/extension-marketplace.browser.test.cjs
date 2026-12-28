'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

test('marketplace filters, review details, shortcuts and offline retry', async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1150, height: 840 }, hasTouch: true });
  page.setDefaultTimeout(3500);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) =>
    route.fulfill(
      route.request().url().endsWith('/script/modern/searchable-choice.mjs')
        ? { path: 'frontend/modern/searchable-choice.mjs', contentType: 'text/javascript' }
        : { path: 'frontend/modules/extensions.html', contentType: 'text/html' }
    )
  );
  await page.goto('http://localhost/');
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
    const categories = [
      'Accounting',
      'Inventory',
      'Reporting',
      'Operations',
      'Sales',
      'Customers',
      'Marketing',
      'Logistics',
      'Loyalty',
      'Staff',
      'Payments',
      'Procurement',
    ];
    const names = [
      'Daily Ledger',
      'Stock Alerts',
      'Weekly Summary',
      'Shift Notes',
      'Order Tracker',
      'Customer History',
      'Offer Planner',
      'Dispatch Desk',
      'Rewards',
      'Time Clock',
      'Payment Summary',
      'Supplier Orders',
    ];
    window.posts = 0;
    window.PosnicPro = {
      i18n: { t: (_, fallback) => fallback },
      HideSideBarModal() {},
      local: { get: () => 'demo' },
      request(p, done, fail) {
        if (p.method === 'POST') window.posts++;
        if (p.url.endsWith('/status')) return done({ available: true, github: true });
        if (p.url.endsWith('/updates')) return done({ updates: [] });
        if (p.url.endsWith('/marketplace')) {
          if (window.failure) return fail({});
          if (p.method === 'POST') {
            const input = JSON.parse(p.data);
            window.lastRequest = input;
            if (input.action === 'download') return done({ zip: btoa('synthetic') });
            return done({
              id: input.id,
              version: input.version,
              accessReview: {
                permissions: [
                  {
                    id: 'orders.read',
                    label: 'Read sales',
                    purpose: 'Summarize sales',
                    required: true,
                  },
                  { id: 'state.write', label: 'Save settings', purpose: 'Remember a report' },
                ],
              },
            });
          }
          return done({
            listings: names.map((displayName, i) => ({
              displayName,
              id: 'sample.' + i,
              category: categories[i],
              publisher: 'Example Studio',
              version: '1.2.0',
              featured: i === 0,
              description: [
                'Prepare a daily sales summary for your accounting team.',
                'Flag products that fall below their reorder point.',
                'Compare weekly totals across your branches.',
              ][i],
              review: i === 11 ? 'blocked' : i === 1 ? 'unreviewed' : 'approved',
              blocked: i === 11,
              compatible: i !== 9,
              allowDownload: i === 0 || i === 11,
              sha256: 'a'.repeat(64),
              installed: i === 2,
              permissions: 'Read sales',
              source: 'Posnic Gateway',
              visibility: 'Private',
              support: i === 1 ? '<img src=x> Example help' : 'Example Studio Help Centre',
              requirements: 'A linked company and access to completed sales',
              offline: 'Requires an internet connection',
              posnicVersions: '>=1.0.0',
            })),
          });
        }
        done({ canManage: true, extensions: [{ id: 'sample.2', displayName: names[2] }] });
      },
    };
  });
  await page.addScriptTag({ path: 'frontend/static/script/js/modules/js/extensions.js' });
  await page.evaluate(() => PosnicPro.extensions.showDataTablePage('marketplace'));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const picker = page.locator('#px-category');
  await picker.waitFor();
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-browse.png') });
  await button('View details').click();
  const dialog = page.getByRole('dialog');
  for (const value of [
    'Read sales',
    'Private',
    'Example Studio Help Centre',
    'Approved by Posnic',
    'Requires an internet connection',
  ])
    assert.ok((await dialog.innerText()).includes(value));
  assert.equal(await dialog.locator('img').count(), 0);
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Local-details.png') });
  await page.keyboard.press('Escape');
  assert.ok(await button('View details').evaluate((node) => node === document.activeElement));
  assert.equal(await page.evaluate(() => window.posts), 0);
  const search = page.getByLabel('Search marketplace');
  await search.fill('REORDER POINT');
  assert.equal(await page.locator('article').count(), 1);
  await button('Details').click();
  await dialog.getByText('Not reviewed by Posnic').waitFor();
  await dialog.getByText('<img src=x> Example help').waitFor();
  assert.equal(await dialog.locator('img').count(), 0);
  assert.equal(await dialog.getByText('Download ZIP', { exact: true }).count(), 0);
  await button('Close').click();
  await search.fill('Time Clock');
  await button('Details').click();
  await dialog.getByText('Requires a different version of Posnic').waitFor();
  assert.equal(await dialog.getByRole('button').count(), 1);
  await button('Close').click();
  await search.fill('no entries match this');
  await page.getByText('No matching extensions.').waitFor();
  await button('Clear filters').click();
  await picker.tap();
  assert.equal(await page.getByRole('option').count(), 13);
  const field = page.getByRole('combobox');
  await field.fill('VenT');
  await field.press('Enter');
  assert.equal(await page.locator('article').count(), 1);
  await page.getByText('Not reviewed by Posnic', { exact: true }).waitFor();
  await picker.press('ArrowDown');
  await field.press('ArrowDown');
  await field.press('Escape');
  assert.equal(await picker.innerText(), 'Inventory');
  await picker.click();
  await page.getByRole('option', { name: 'Procurement' }).tap();
  assert.equal(await button('Install').count(), 0);
  await button('Details').click();
  assert.equal(await dialog.getByRole('button').count(), 1);
  await button('Close').click();
  await button('Clear filters').click();
  assert.equal(await page.locator('article').count(), 12);
  assert.equal(await page.evaluate(() => window.posts), 0);
  await button('View details').click();
  const file = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download ZIP' }).click();
  assert.equal((await file).suggestedFilename(), 'sample.0-1.2.0.zip');
  assert.equal(await page.evaluate(() => window.lastRequest.action), 'download');
  assert.equal(await page.locator('fieldset').count(), 0);
  await button('View details').click();
  await button('Verify and review access').press('Enter');
  await page.locator('fieldset:focus').waitFor();
  assert.deepEqual(await page.evaluate(() => window.lastRequest), {
    id: 'sample.0',
    version: '1.2.0',
    sha256: 'a'.repeat(64),
    review: 'approved',
    action: 'stage',
  });
  const optional = page.getByRole('checkbox', { name: /Save settings/ });
  assert.equal(await optional.isChecked(), false);
  await optional.check();
  await button('View details').click();
  await button('Return to access review').click();
  await page.locator('fieldset:focus').waitFor();
  assert.ok(await optional.isChecked());
  assert.equal(await page.evaluate(() => window.posts), 2);
  await button('Connect GitHub').click();
  await page.locator('#px-repository[open] input:focus').waitFor();
  await button('Marketplace').click();
  await button('Upload ZIP').click();
  await page.locator('#px-upload[open] input:focus').waitFor();
  await page.evaluate(() => {
    window.failure = true;
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  });
  await button('Marketplace').click();
  await page.getByText(/You’re offline/).waitFor();
  await page.evaluate(() => {
    window.failure = false;
    delete navigator.onLine;
  });
  await button('Try again').click();
  await search.fill('weekly summary');
  await button('Details').click();
  await dialog.getByRole('button', { name: 'Manage' }).click();
  assert.equal(await page.getByLabel('Search installed extensions').inputValue(), 'sample.2');
  assert.deepEqual(errors, []);
});
