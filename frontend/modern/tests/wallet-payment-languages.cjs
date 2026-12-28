// Real keyboard checkout with simulated price and wallet responses only.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const run = require('./language-page.cjs');

run(async (page, packs, errors) => {
  await page.setViewport({ width: 320, height: 568 });
  const keys = fs.readFileSync('frontend/modern/till-keys.js', 'utf8');
  await page.evaluate(() => { location.hash = 'layout=keyboard'; });
  await page.addScriptTag({ content: keys });
  for (const lang of packs) {
    await page.evaluate(async locale => {
      const { checkoutText, direction } = await import('./language.mjs');
      const { mountSale } = await import('./new-sale.mjs');
      document.documentElement.dir = direction(locale);
      document.documentElement.lang = locale;
      const product = { id: 'b'.repeat(24), sku: 'P0', price: 200, name: 'Coffee beans', stock: 100 };
      const local = { get: () => null };
      window.posts = [];
      window.unmountSale = mountSale(document.querySelector('main'), {
        t: await checkoutText(locale, local, ''), locale, currency: 'INR', digits: 2,
        shop: 'Willow Café', registerName: 'Till 01', catalog: [product],
        customers: [{ id: 'a'.repeat(24), name: 'Lea' }], classic() {},
        bindings: window.createTillKeys(['F2','F3','F4','Alt+C','Alt+Y','Alt+5','Alt+8','F6','F9'], local),
        pay: async (draft, total, key, items, approval, merchandise, wallet) => {
          window.posts.push({ total, wallet: !!wallet });
          return { _id: 'e'.repeat(24), sales_id: 'T-101' };
        },
        preview: async draft => ({
          items: [{ name: product.name, unitPrice: 200, quantity: 1, total: 200 }],
          header: { salesTotalForDoc: 200 }, walletReview: !!draft.customer_id,
          ...(draft.review_wallet ? { walletIssue: 'currency', wallet: null } : {}),
        }),
      });
      const customer = document.querySelector('main select:not(.layout-choice)');
      customer.selectedIndex = 1;
      customer.dispatchEvent(new Event('change'));
      document.querySelector('.shelf button').click();
    }, lang);
    await page.waitForSelector('#review:enabled', { timeout: 5000 });
    await page.keyboard.press('F9');
    await page.waitForSelector('#wallet-hold', { visible: true, timeout: 5000 });
    const observed = await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const warning = document.querySelector('#wallet-hold');
      const box = warning.getBoundingClientRect();
      const cash = document.querySelector('#cash-given');
      const dialog = warning.closest('dialog');
      const visible = el => {
        const r = el.getBoundingClientRect();
        const parent = dialog.getBoundingClientRect();
        return r.top >= parent.top && r.bottom <= parent.bottom && r.left >= parent.left && r.right <= parent.right &&
          el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      };
      const title = dialog.querySelector('#cash-title');
      const context = dialog.querySelector(':scope > p');
      const confirm = dialog.querySelector('#confirm');
      const back = dialog.querySelector('#cancel');
      const edge = dialog.getBoundingClientRect();
      const controls = [cash, confirm, back, dialog.querySelector('#payment-note')];
      return {
        overflow: dialog.scrollHeight - dialog.clientHeight,
        offset: dialog.scrollTop,
        header: [title, context].every(el => el.getBoundingClientRect().top >= edge.top && visible(el)),
        actions: controls.every(el => visible(el) && el.getBoundingClientRect().height >= 44),
        label: warning.textContent, focus: cash === document.activeElement,
        blocked: document.querySelector('#use-wallet').hidden,
        fits: dialog.scrollWidth <= dialog.clientWidth + 1 && warning.scrollWidth <= warning.clientWidth + 1 &&
          box.top >= 0 && box.bottom <= innerHeight && visible(warning) && visible(cash),
      };
    });
    if (process.env.BOARD && (['ar','ta','bn','ga','de','zh-CN','pt','ml','da'].includes(lang) || !observed.fits || !observed.header || !observed.actions))
      await page.screenshot({path: path.join(process.env.BOARD, lang + '-payment.png')});
    const words = require('../../../languages/' + lang + '.json');
    assert.equal(observed.label, words.lang_wallet_currency_hold, lang);
    if (!observed.focus || !observed.blocked || !observed.fits || !observed.header || !observed.actions) errors.push({lang, observed});
    if (!observed.header || !observed.actions)
      console.log('clipped', lang, observed.overflow, observed.offset, observed.header, observed.actions);
    await page.keyboard.press('Enter');
    await page.waitForSelector('#confirm:focus', { timeout: 4000 });
    await page.keyboard.press('Enter');
    await page.waitForSelector('#product-query:focus', { timeout: 4000 });
    assert.deepEqual(await page.evaluate(() => window.posts), [{ total: 200, wallet: false }], lang);
    assert.ok(await page.evaluate(() => window.unmountSale()), lang);
  }
  assert.deepEqual(errors, []);
  console.log('PASS', packs.length, 'wallet currency warnings at 320x568 with cash entry focused');
}).catch(error => { console.error(error); process.exitCode = 1; });
