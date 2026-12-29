'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('installation shows both sources and catalogue without clipping or hidden steps', async t => {
  const playwright = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  const engine = process.env.POSNIC_TEST_LAYOUT_BROWSER || 'chromium';
  assert.ok(['chromium', 'webkit', 'firefox'].includes(engine));
  const browser = await playwright[engine].launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 880 } });
  page.setDefaultTimeout(4000);
  await page.route('**/*', route => route.abort());
  await page.setContent('<!doctype html>' + fs.readFileSync('frontend/modules/extensions.html', 'utf8'));
  for (const file of ['bootstrap.min.css', 'theme-variables.css'])
    await page.addStyleTag({ path: path.resolve('frontend/static/style/css', file) });
  await page.evaluate(() => {
    window.$ = selector => ({
      hide() { document.querySelectorAll(selector).forEach(n => n.style.display = 'none'); },
      show() { document.querySelectorAll(selector).forEach(n => n.style.display = 'block'); },
    });
    const item = { id: 'example.orders', displayName: 'Order Manager', currentVersion: '1.2.3' };
    window.PosnicPro = {
      HideSideBarModal() {}, local: { get: () => 'branch' }, i18n: { t: (key, fallback) => fallback },
      request(p, done) {
        if (p.url.endsWith('/status')) return done({ available: true, github: true, githubAppSlug: 'example-app' });
        if (p.url.endsWith('/updates')) return done({ updates: [item] });
        if (p.url.endsWith('/github-sources')) return done({ sources: [
          { ...item, version: item.currentVersion, repository: 'example/orders' },
        ] });
        return done({ canManage: true, extensions: [item] });
      },
    };
  });
  await page.addScriptTag({ path: 'frontend/static/script/js/modules/js/extensions.js' });
  await page.evaluate(() => PosnicPro.extensions.showDataTablePage('installation'));
  await page.getByText('No update in the catalogue').waitFor();
  await page.getByRole('button', { name: 'Check updates for example.orders' }).click();
  assert.equal(await page.getByLabel('GitHub repository URL').inputValue(), 'https://github.com/example/orders');
  const zip = page.getByLabel('Signed extension package');
  const connect = page.getByRole('button', { name: 'Connect with GitHub' });
  const check = page.getByRole('button', { name: 'Check for updates' });
  const evidence = process.env.PRINT_EVIDENCE_DIR;
  for (const [width, dir] of [[1100,'ltr'], [891,'ltr'], [720,'ltr'], [390,'ltr'], [320,'rtl']]) {
    await page.setViewportSize({ width, height: 880 });
    await page.evaluate(dir => { document.documentElement.dir = dir; }, dir);
    for (const control of [zip, connect, check]) assert.ok(await control.isVisible());
    assert.equal(await page.locator('.px-installer details').count(), 0);
    const area = page.locator('.px-upload-area');
    const box = await area.boundingBox();
    const hit = await zip.boundingBox();
    assert.ok(Math.abs(hit.x - box.x) < 2 && Math.abs(hit.y - box.y) < 2 &&
      Math.abs(box.width - hit.width) < 3 && Math.abs(box.height - hit.height) < 3,
      'The file input must cover the upload area at ' + width + 'px');
    const overflow = await page.evaluate(() => [...document.querySelectorAll(
      'html, #extensions, .px-source, .px-catalogue, .px-fields, .px-repo-option, .nav-tabs'
    )].filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.className || n.id || n.tagName));
    assert.deepEqual(overflow, [], width + ' ' + dir + ' overflow in ' + overflow.join(', '));
    if (dir === 'rtl') {
      // English fallback messages must keep their final period after the last letter.
      for (const selector of ['#extensions_status', '.px-trust span', '.px-zip-help']) {
        assert.ok(await page.locator(selector).evaluate(el => {
          const text = el.firstChild;
          const range = document.createRange();
          const x = i => {
            range.setStart(text, i);
            range.setEnd(text, i + 1);
            return range.getBoundingClientRect().x;
          };
          return text.data.endsWith('.') && x(text.length - 1) > x(text.length - 2);
        }), selector);
      }
      assert.equal(await page.locator('.px-repo-option>span').evaluate(el => getComputedStyle(el).direction), 'ltr');
      const trust = page.locator('.px-trust span');
      assert.ok(await trust.evaluate(el => {
        const original = el.textContent;
        try {
          el.textContent = 'للقراءة فقط.';
          const range = document.createRange();
          range.selectNodeContents(el);
          const line = range.getBoundingClientRect();
          range.setStart(el.firstChild, el.textContent.length - 1);
          return range.getBoundingClientRect().x <= line.x + 1;
        } finally {
          el.textContent = original;
        }
      }), 'Arabic punctuation stays at the left edge');

    }
    if (evidence) await page.screenshot({
      path: path.join(evidence, 'install-' + width + '.png'), fullPage: true, animations: 'disabled',
    });
  }
  const saved = page.getByRole('button', { name: 'Check updates for example.orders' });
  assert.equal(await saved.getAttribute('aria-current'), 'true');
  await page.getByLabel('GitHub repository URL').fill('https://github.com/example/other');
  assert.equal(await saved.getAttribute('aria-current'), 'false');
  const verify = page.getByRole('button', { name: 'Verify package' });
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('.px-upload-area').click({ position: { x: 12, y: 12 } }),
  ]);
  assert.equal(await picker.element().getAttribute('id'), 'extension-package-upload');
  await picker.setFiles([]);
  await zip.focus();
  assert.equal(await page.locator('.px-upload-area').evaluate(el => getComputedStyle(el).outlineStyle), 'solid');
  await zip.setInputFiles({ name: 'empty.zip', mimeType: 'application/zip', buffer: Buffer.alloc(0) });
  assert.equal(await zip.getAttribute('aria-invalid'), 'true');
  assert.ok(await verify.isDisabled());
  const name = 'extension-'.repeat(12) + '.zip';
  await zip.setInputFiles({ name, mimeType: 'application/zip', buffer: Buffer.from('fixture') });
  assert.equal(await zip.getAttribute('aria-invalid'), 'false');
  assert.ok(await verify.isEnabled());
  assert.ok(await page.getByText(name, { exact: true }).isVisible());
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await zip.setInputFiles([]);
  assert.ok(await verify.isDisabled());
  assert.ok(await page.getByText('Choose a ZIP file', { exact: true }).isVisible());
});
