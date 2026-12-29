'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

test('marketplace filters, review details, shortcuts and offline retry', async (t) => {
  const { renderer, readDownload } = require('./helpers/extension-renderer.cjs');
  const desktop = Boolean(process.env.POSNIC_TEST_EXTENSION_ELECTRON);
  const viewport = { width: 1150, height: 840 };
  const browser = desktop ? null : await chromium.launch({ headless: true });
  if (browser) t.after(() => browser.close());
  const page = desktop ? await renderer(t, viewport) : await browser.newPage({ viewport, hasTouch: true });
  const choose = (control) => desktop ? control.click() : control.tap();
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
        if (p.url.endsWith('/till-choices')) {
          const input = JSON.parse(p.data);
          window.assignment = input;
          return done({ ...input, selectedCount: input.targets?.length, revision: input.revision + 1 });
        }
        if (p.url.endsWith('/marketplace')) {
          if (window.failure) return fail({});
          if (p.method === 'POST') {
            const input = JSON.parse(p.data);
            window.lastRequest = input;
            if (input.action === 'download') return done({ zip: btoa('synthetic') });
            if (window.holdReviews) {
              window.holdReviews[input.id] = () => done({
                id: input.id,
                version: input.version,
                shared: { count: 2, branch: 'West Market', plan: 'shared' },
                accessReview: { permissions: [] },
              });
              return;
            }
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
            choices: window.withTills ? {
              branch: 'West Market',
              branchId: 'branch-1',
              tills: Array.from({ length: 14 }, (_, i) => ({
                id: 'till-' + (100000 + i),
                name: 'Counter ' + (i + 1),
              })),
              items: [],
            } : undefined,
            listings: names.map((displayName, i) => ({
              displayName,
              id: 'sample.' + i,
              category: categories[i],
              publisher: 'Example Studio',
              version: '1.2.0',
              featured: i === (window.featureIndex || 0),
              quarantined: window.rolledBack === i,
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
  const dailyDescription = 'Daily Ledger (sample.0), version 1.2.0. Approved by Posnic.';
  const stockDescription = 'Stock Alerts (sample.1), version 1.2.0. Not reviewed by Posnic.';
  async function descriptions(name) {
    if (desktop) return button(name).evaluateAll((buttons) => buttons.map((b) => b.getAttribute('aria-description')));
    const session = await page.context().newCDPSession(page);
    try {
      const { nodes } = await session.send('Accessibility.getFullAXTree');
      return nodes.filter((n) => n.role?.value === 'button' && n.name?.value === name)
        .map((n) => n.description?.value);
    } finally {
      await session.detach();
    }
  }
  assert.deepEqual((await descriptions('Install')).slice(0, 2), [dailyDescription, stockDescription]);
  assert.deepEqual(await descriptions('Download ZIP'), [dailyDescription]);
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
  const hint = () => search.evaluate((el) => getComputedStyle(el, '::placeholder').color);
  assert.equal(await hint(), 'rgb(83, 103, 122)');
  await page.addStyleTag({ path: 'frontend/static/style/css/theme-variables.css' });
  assert.equal(await hint(), 'rgb(58, 68, 89)');
  await page.evaluate(() => document.documentElement.dataset.theme = 'dark');
  assert.equal(await hint(), 'rgb(224, 224, 224)');
  await page.evaluate(() => delete document.documentElement.dataset.theme);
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
  await choose(picker);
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
  await choose(page.getByRole('option', { name: 'Procurement' }));
  assert.equal(await button('Install').count(), 0);
  await button('Details').click();
  assert.equal(await dialog.getByRole('button').count(), 1);
  await button('Close').click();
  await button('Clear filters').click();
  assert.equal(await page.locator('article').count(), 12);
  assert.equal(await page.evaluate(() => window.posts), 0);
  await button('View details').click();
  const bytes = await readDownload(page, button('Download ZIP').and(dialog.locator('button')), 'sample.0-1.2.0.zip');
  assert.equal(bytes.toString(), 'synthetic');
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
  await button('Continue access review').press('Enter');
  await page.locator('fieldset:focus').waitFor();
  assert.equal(await page.evaluate(() => window.posts), 2);
  await button('View details').click();
  await button('Return to access review').click();
  await page.locator('fieldset:focus').waitFor();
  assert.ok(await optional.isChecked());
  assert.equal(await page.evaluate(() => window.posts), 2);
  await search.fill('stock alerts');
  assert.equal(await optional.count(), 0);
  await search.fill('ledger');
  assert.ok(await optional.isChecked());
  await picker.click();
  await field.fill('ventory');
  await field.press('Enter');
  await page.getByText('No matching extensions.').waitFor();
  await button('Clear filters').click();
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
  await page.evaluate(() => { window.withTills = true; });
  await button('Marketplace').click();
  await picker.waitFor();
  const ledger = page.locator('article').filter({ hasText: 'Daily Ledger' });
  await choose(ledger.getByText('Choose specific tills'));
  const till = ledger.getByLabel('Find a till in West Market');
  await ledger.getByRole('checkbox').last().waitFor();
  assert.equal(await ledger.getByRole('checkbox').count(), 14);
  await till.fill('TeR 13');
  await till.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await ledger.getByText('Review selection (1)').waitFor();
  await search.fill('inventory');
  await search.fill('ledger');
  await page.getByText('1 matching extension.', { exact: true }).waitFor();
  await ledger.getByText('Review selection (1)').click();
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Marketplace-till-selection.png'), fullPage: true });
  assert.ok(await ledger.getByRole('checkbox', { name: /Counter 13/ }).isChecked());
  await button('Review selected tills').click();
  await button('Cancel').click();
  await ledger.getByText('Review selection (1)').click();
  await button('Review selected tills').click();
  assert.equal(await page.evaluate(() => window.assignment), undefined);
  assert.deepEqual(await descriptions('Confirm assignment'), [dailyDescription]);
  await button('Confirm assignment').click();
  await button('Stop future delivery').waitFor();
  assert.deepEqual(await page.evaluate(() => window.assignment.targets), ['till-100012']);
  await search.fill('');
  await search.fill('ledger');
  await button('Stop future delivery').click();
  await button('Confirm stop').click();
  await button('Assign to branch tills').waitFor();
  assert.equal(await page.evaluate(() => window.assignment.assigned), false);
  assert.equal(await page.evaluate(() => window.assignment.revision), 1);
  await button('Install').click();
  await page.locator('fieldset:focus').waitFor();
  assert.equal(await optional.isChecked(), false);
  await page.evaluate(() => { window.rolledBack = 0; });
  await button('Marketplace').click();
  await picker.waitFor();
  assert.equal(await button('Install extension').count(), 0);
  assert.equal(await button('View details').count(), 0);
  await page.evaluate(() => { window.featureIndex = 2; });
  await button('Marketplace').click();
  await button('Manage extension').click();
  assert.equal(await page.getByLabel('Search installed extensions').inputValue(), 'sample.2');
  await page.evaluate(() => { window.rolledBack = null; window.featureIndex = 0; window.withTills = false; });
  await button('Marketplace').click();
  await picker.waitFor();
  await search.fill('stock');
  await button('Clear filters').click();
  if (process.env.PRINT_EVIDENCE_DIR)
    await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, 'Marketplace-featured.png') });
  const before = await page.evaluate(() => window.posts);
  await choose(button('Install extension'));
  await page.locator('fieldset:focus').waitFor();
  assert.equal(await page.evaluate(() => window.lastRequest.action), 'stage');
  await optional.check();
  await choose(button('Continue access review'));
  await page.locator('fieldset:focus').waitFor();
  assert.equal(await page.evaluate(() => window.posts), before + 1);
  assert.ok(await optional.isChecked());
  // Delayed results must stay with their own cards through keyboard navigation
  // and filtering. Completing an earlier request must not steal the next review.
  await button('Marketplace').press('Enter');
  await picker.waitFor();
  await page.evaluate(() => { window.holdReviews = {}; });
  const stock = page.locator('article').filter({ hasText: 'Stock Alerts' });
  await ledger.getByRole('button', { name: 'Install', exact: true }).press('Enter');
  await stock.getByRole('button', { name: 'Install', exact: true }).press('Enter');
  await page.evaluate(() => window.holdReviews['sample.0']());
  await ledger.getByText(/2 branches must approve/).waitFor();
  assert.equal(await search.isDisabled(), true);
  assert.equal(await ledger.locator('fieldset:focus').count(), 0);
  await page.evaluate(() => window.holdReviews['sample.1']());
  await stock.locator('fieldset:focus').waitFor();
  const scope = ' Approving only West Market.';
  assert.equal(await stock.locator('fieldset:focus').getAttribute('aria-description'), stockDescription + scope);
  assert.deepEqual(await descriptions('Approve for this branch'), [dailyDescription + scope, stockDescription + scope]);
  assert.equal(await search.isDisabled(), false);
  await search.fill('stock alerts');
  await stock.getByText(/sample.1 .*2 branches must approve/).waitFor();
  await page.getByText('1 matching extension.', { exact: true }).waitFor();
  await search.fill('daily');
  await ledger.getByText(/sample.0 .*2 branches must approve/).waitFor();
  assert.deepEqual(await descriptions('Approve for this branch'), [dailyDescription + scope]);
  assert.equal(await page.getByRole('article', { name: 'Daily Ledger' }).count(), 1);
  await page.evaluate(() => { window.failure = true; });
  await button('Download ZIP').press('Enter');
  await ledger.locator('button:focus').waitFor();
  assert.ok(await button('Download ZIP').evaluate((node) => node === document.activeElement));
  await ledger.getByText(/sample.0 .*2 branches must approve/).waitFor();
  await page.evaluate(() => { window.failure = false; });
  await button('Clear filters').click();
  await page.getByRole('heading', { name: 'Explore extensions (12)' }).waitFor();
  await button('Marketplace').press('Enter');
  await picker.waitFor();
  assert.ok(await button('Marketplace').evaluate((node) => node === document.activeElement));
  await page.keyboard.press('Tab');
  assert.ok(await button('Your extensions (1)').evaluate((node) => node === document.activeElement));
  assert.deepEqual(errors, []);
});
