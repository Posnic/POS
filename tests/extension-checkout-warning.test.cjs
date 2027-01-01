'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderer } = require('./helpers/extension-renderer.cjs');

for (const key of ['lang_extension_checkout_pending', 'lang_extension_host_mismatch'])
test(key + ' fits the narrow manager view in each catalogue', {
  skip: !process.env.PLAYWRIGHT_MODULE,
}, async t => {
  const page = await renderer(t, { width: 320, height: 800 });
  await page.setContent(fs.readFileSync('frontend/modules/extensions.html', 'utf8'));
  await page.addStyleTag({ path: path.resolve('frontend/static/style/css/bootstrap.min.css') });
  await page.evaluate(() => {
    window.$ = selector => ({
      hide() { document.querySelectorAll(selector).forEach(n => { n.style.display = 'none'; }); },
      show() { document.querySelectorAll(selector).forEach(n => { n.style.display = 'block'; }); },
    });
    window.PosnicPro = {
      HideSideBarModal() {}, local: { get: () => 'practice' },
      i18n: { t: (key, fallback) => key === window.warningKey ? window.warning : fallback },
      request(params, done) {
        done(params.url.endsWith('/installation/status') ? {
          available: true, busy: true,
          ...(window.warningKey === 'lang_extension_host_mismatch'
            ? { queueStatus: 'review-required', queueReason: 'incompatible-host' }
            : { queueStatus: 'waiting-checkout' }),
          pending: { id: 'example.inventory', version: '1.1.0' },
        } : { canManage: true, extensions: [] });
      },
    };
  });
  await page.addScriptTag({ path: path.resolve('frontend/static/script/js/modules/js/extensions.js') });
  const languages = fs.readdirSync('languages').filter(file => /^(_english|[a-z]{2}(-[A-Z]{2})?)\.json$/.test(file));
  assert.ok(languages.includes('ar.json') && languages.includes('_english.json'));
  for (const file of languages) {
    const warning = JSON.parse(fs.readFileSync(path.join('languages', file)))[key];
    assert.ok(warning && warning.includes('Posnic'), file);
    await page.evaluate(async ({ file, warning, key }) => {
      window.warningKey = key;
      document.documentElement.lang = file === '_english.json' ? 'en' : file.split('.')[0];
      document.documentElement.dir = /^(ar|fa|ur|he)\./.test(file) ? 'rtl' : 'ltr';
      window.warning = warning;
      await PosnicPro.extensions.showDataTablePage('installation');
    }, { file, warning, key });
    const notice = page.getByText(warning, { exact: true });
    assert.ok(await notice.isVisible(), file);
    const rect = await notice.boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= 321, file + ' ' + JSON.stringify(rect));
    const cancel = page.getByRole('button', { name: 'Cancel queued installation' });
    assert.ok(await cancel.isEnabled(), file);
    assert.ok((await cancel.boundingBox()).y >= rect.y + rect.height - 1, file);
    if (file === 'ar.json' || file === '_english.json') {
      assert.equal(await notice.evaluate(n => getComputedStyle(n).direction), file === 'ar.json' ? 'rtl' : 'ltr');
      await cancel.focus();
      await page.keyboard.press('Shift+Tab');
      assert.equal(await cancel.evaluate(n => n === document.activeElement), false);
      await page.keyboard.press('Tab');
      assert.equal(await cancel.evaluate(n => n === document.activeElement), true);
    }
    if (file === 'ar.json' && process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, key === 'lang_extension_host_mismatch' ? 'host-ar.png' : 'checkout-ar.png'), fullPage: true });
  }
  t.diagnostic(languages.length + ' catalogues');
});
