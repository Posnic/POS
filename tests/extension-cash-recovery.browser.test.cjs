'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderer } = require('./helpers/extension-renderer.cjs');

test('manager reviews a disabled cash sale without repeating an uncertain submission', {
  skip: !process.env.PLAYWRIGHT_MODULE,
}, async t => {
  const page = await renderer(t, { width: 320, height: 850 });
  page.setDefaultTimeout(3500);
  await page.setContent(fs.readFileSync('frontend/modules/extensions.html', 'utf8'));
  await page.addStyleTag({ path: path.resolve('frontend/static/style/css/bootstrap.min.css') });
  await page.evaluate(() => {
    window.$ = selector => ({
      hide() { document.querySelectorAll(selector).forEach(n => { n.style.display = 'none'; }); },
      show() { document.querySelectorAll(selector).forEach(n => { n.style.display = 'block'; }); },
    });
    window.shop = 'practice';
    window.posts = [];
    window.entry = {
      paymentId: 'a'.repeat(64), confirmation: 'b'.repeat(64), saleId: '675f448dfad068253b36f306',
      createdAt: '2026-12-20T10:30:00Z', currencyDigits: 3, currencyCode: 'KWD', valueMinor: 1505,
    };
    window.PosnicPro = {
      HideSideBarModal() {}, local: { get: () => window.shop },
      i18n: { t: (key, fallback) => fallback },
      request(params, done, fail) {
        if (params.url.endsWith('/installation/status'))
          return done({ available: true, busy: true, safeMode: true });
        if (params.url.endsWith('/installation/recovery'))
          return done({ canRecoverCash: !window.restricted,
            items: [{ id: 'example.basket', enabled: false, version: '1.1.0' }] });
        if (params.url.endsWith('/installation/cash-recovery?id=example.basket'))
          return done({ items: [window.entry], branch: 'Demo Shop' });
        if (params.url.endsWith('/installation/cash-recovery') && params.method === 'POST') {
          window.posts.push(JSON.parse(params.data));
          return setTimeout(() => window.lost ? fail({}) :
            done({ status: 'paid', saleId: window.entry.saleId, changeMinor: 495 }), 60);
        }
        done({ canManage: true, extensions: [] });
      },
    };
  });
  await page.addScriptTag({ path: path.resolve('frontend/static/script/js/modules/js/extensions.js') });
  const open = () => page.evaluate(() => PosnicPro.extensions.showDataTablePage('recovery'));
  const button = name => page.getByRole('button', { name, exact: true });
  const evidence = async name => {
    if (process.env.PRINT_EVIDENCE_DIR)
      await page.screenshot({ path: path.join(process.env.PRINT_EVIDENCE_DIR, name + '.png'), fullPage: true });
  };
  await open();
  const start = async () => {
    await button('Review cash sales').click();
    await button('Review cash sale').click();
  };
  await start();
  const input = page.getByRole('textbox');
  await input.fill('1.5051');
  await button('Review amount').click();
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  await input.fill('2');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  const check = page.getByRole('checkbox');
  const save = button('Record cash sale');
  assert.ok(await save.isDisabled());
  await page.keyboard.press('Tab');
  assert.ok(await check.evaluate(n => document.activeElement === n));
  await page.keyboard.press('Space');
  assert.ok(await save.isEnabled());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await evidence('review');
  await save.evaluate(node => { node.click(); node.click(); });
  await page.getByText('Cash sale recorded', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => posts.length), 1);
  assert.equal(await page.evaluate(() => posts[0].tenderMinor), 2000);
  await button('Back to Recovery').click();
  await page.evaluate(() => { window.entry.resume = true; window.entry.tenderMinor = 2000; window.lost = true; });
  await start();
  assert.equal(await input.count(), 0);
  await check.check();
  await button('Finish interrupted sale').click();
  await page.getByText(/Payment status is uncertain/).waitFor();
  assert.equal(await button('Finish interrupted sale').count(), 0);
  assert.equal(await page.evaluate(() => posts.length), 2);
  await button('Back to Recovery').click();
  await start();
  await check.check();
  await page.evaluate(() => { window.shop = 'different'; });
  await button('Finish interrupted sale').click();
  await page.getByText(/The branch changed/).waitFor();
  assert.equal(await page.getByRole('checkbox').count(), 0);
  await button('Back to Recovery').press('Enter');
  await button('Review cash sales').waitFor();
  assert.equal(await page.evaluate(() => posts.length), 2);
  await page.evaluate(() => { window.shop = 'practice'; window.entry.resume = false; });
  await open();
  await start();
  await input.fill('2');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
  });
  assert.equal(await input.inputValue(), '2');
  await page.evaluate(() => {
    window.shop = 'different';
    window.dispatchEvent(new Event('pageshow'));
  });
  assert.equal(await input.count(), 0);
  assert.equal(await page.locator('.px-cash bdi').count(), 0);
  assert.equal(await page.getByText('Demo Shop', { exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => posts.length), 2);
  await page.evaluate(() => { window.restricted = true; });
  await open();
  assert.equal(await button('Review cash sales').count(), 0);
  for (const lang of ['de', 'zh-TW', 'ar']) {
    const strings = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync('languages/' + lang + '.json')))
      .filter(([key]) => key.startsWith('lang_extension_cash_')));
    const english = JSON.parse(fs.readFileSync('languages/_english.json'));
    assert.deepEqual(Object.keys(strings).sort(), Object.keys(english).filter(key => key.startsWith('lang_extension_cash_')).sort());
    await page.evaluate(({ lang, strings }) => {
      window.restricted = false;
      window.entry.resume = false;
      document.documentElement.lang = lang;
      document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
      PosnicPro.i18n.t = (key, fallback) => strings[key] || fallback;
    }, { lang, strings });
    await open();
    await button(strings.lang_extension_cash_open).click();
    await button(strings.lang_extension_cash_title).click();
    const formatted = new Intl.NumberFormat(lang, { useGrouping: false }).format(2.001);
    await input.fill(await page.evaluate(() => new Intl.NumberFormat(document.documentElement.lang,
      { useGrouping: false }).format(2.001)));
    await button(strings.lang_extension_cash_review).click();
    await check.check();
    assert.ok(await button(strings.lang_extension_cash_record).isEnabled(), formatted);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, lang);
    await evidence('review-' + lang);
    await button(strings.lang_extension_cash_cancel).click();
    assert.equal(await page.evaluate(() => posts.length), 2);
  }
});
