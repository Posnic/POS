// Real keyboard checkout with simulated price and wallet responses only.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const run = require('./language-page.cjs');

run(async (page, packs, errors) => {
  const count = process.argv.includes('--count');
  await page.setViewport(count ? { width: 390, height: 740 } : { width: 320, height: 568 });
  const keys = fs.readFileSync('frontend/modern/till-keys.js', 'utf8');
  await page.evaluate(() => { location.hash = 'layout=keyboard'; });
  await page.addScriptTag({ content: keys });
  for (const lang of packs) {
    await page.evaluate(async (locale, count) => {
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
        loadDenominations: count ? async () => [500,200,100,50,20,10,5,2,1,.5,.25,.1] : undefined,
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
    }, lang, count);
    await page.waitForSelector('#review:enabled', { timeout: 5000 });
    await page.keyboard.press('F9');
    await page.waitForSelector('#wallet-hold', { visible: true, timeout: 5000 });
    if (count) {
      await page.keyboard.press('ArrowDown');
      await page.waitForSelector('#cash-count input:focus', { timeout: 4000 });
      await page.keyboard.press('Enter');
      assert.ok(await page.$('#confirm:disabled'), 'empty count '+lang);
      assert.ok(await page.$('#cash-count input:focus'), lang);
      await page.keyboard.press('1');
      for (let i = 1; i < 12; i++) await page.keyboard.press('Tab');
      assert.equal(await page.$$eval('#cash-count input', fields => fields.length), 12);
    }
    const observed = await page.evaluate(async count => {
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
      const last = dialog.querySelector('#cash-count label:last-of-type input');
      if (count) controls.push(last);
      const amountsVisible = !count || [dialog.querySelector('#change-result'),
        dialog.querySelector('dl dd:last-of-type'), last.closest('label')].every(visible);
      return {
        overflow: dialog.scrollHeight - dialog.clientHeight,
        offset: dialog.scrollTop,
        header: [title, context].every(el => el.getBoundingClientRect().top >= edge.top && visible(el)),
        actions: amountsVisible && controls.every(el => visible(el) && el.getBoundingClientRect().height >= 44),
        label: warning.textContent, focus: (count ? last : cash) === document.activeElement,
        blocked: document.querySelector('#use-wallet').hidden,
        fits: dialog.scrollWidth <= dialog.clientWidth + 1 && warning.scrollWidth <= warning.clientWidth + 1 &&
          box.top >= 0 && box.bottom <= innerHeight && visible(warning) && visible(cash),
      };
    }, count);
    if (process.env.BOARD && (['ar','ta','bn','ga','de','zh-CN','pt','ml','da'].includes(lang) || !observed.fits || !observed.header || !observed.actions))
      await page.screenshot({path: path.join(process.env.BOARD, lang + '-payment.png')});
    const words = require('../../../languages/' + lang + '.json');
    assert.equal(observed.label, words.lang_wallet_currency_hold, lang);
    if (!observed.focus || !observed.blocked || !observed.fits || !observed.header || !observed.actions) errors.push({lang, observed});
    if (!observed.header || !observed.actions)
      console.log('clipped', lang, observed.overflow, observed.offset, observed.header, observed.actions);
    if (count) {
      await page.keyboard.down('Shift');
      for (let i = 1; i < 12; i++) await page.keyboard.press('Tab');
      await page.keyboard.up('Shift');
      assert.ok(await page.$eval('#cash-count input', input => {
        const label = input.parentElement.getBoundingClientRect();
        const edge = document.querySelector('#cash-count summary').getBoundingClientRect().bottom;
        return document.activeElement === input && input.value === '1' && label.top >= edge - 1;
      }), lang);
      // Two errors at opposite ends of a scrolling list. No partial count can pay.
      await page.keyboard.press('x');
      for (let i = 1; i < 12; i++) await page.keyboard.press('Tab');
      await page.keyboard.press('x');
      for (const index of [0, 11]) {
        await page.keyboard.press('Enter');
        const recovery = await page.evaluate(async index => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const input = document.querySelectorAll('#cash-count input')[index];
          const label = input.parentElement.getBoundingClientRect();
          const feedback = document.querySelector('#change-result');
          const limits = feedback.textContent.match(/0–\u2060?99999/);
          const start = limits?.index ?? -1;
          const digit = offset => {
            const range = document.createRange();
            range.setStart(feedback.firstChild, start + offset);
            range.setEnd(feedback.firstChild, start + offset + 1);
            return range.getBoundingClientRect();
          };
          const shown = el => {
            const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.left + r.width/2, r.top + r.height/2));
          };
          return {
            selected: input === document.activeElement && input.selectionStart === 0 &&
              input.selectionEnd === input.value.length && input.getAttribute('aria-describedby') === feedback.id,
            blocked: document.querySelector('#confirm').disabled && !window.posts.length,
            ascending: start >= 0 && digit(0).left < digit(limits[0].length - 1).left &&
              digit(0).top === digit(limits[0].length - 1).top,
            visible: shown(input) && shown(feedback) && shown(document.querySelector('#confirm')) &&
              label.top >= document.querySelector('#cash-count summary').getBoundingClientRect().bottom - 1 &&
              label.bottom <= document.querySelector('#cash footer').getBoundingClientRect().top + 1,
          };
        }, index);
        if (!recovery.ascending) {
          console.log('range',lang,index);
          errors.push({lang,index,recovery});
        }
        assert.ok(recovery.selected && recovery.blocked, lang);
        if (!recovery.visible) {
          errors.push({lang,index,recovery});
          console.log('recovery',lang,index);
        }
        if (process.env.BOARD && (!recovery.visible || !recovery.ascending || ['ar','ta','en'].includes(lang)))
          await page.screenshot({path: path.join(process.env.BOARD, lang + '-error-' + index + '.png')});
        await page.keyboard.press(index ? '0' : '1');
      }
    }
    await page.keyboard.press('Enter');
    await page.waitForSelector('#confirm:focus', { timeout: 4000 });
    await page.keyboard.press('Enter');
    await page.waitForSelector('#product-query:focus', { timeout: 4000 });
    assert.deepEqual(await page.evaluate(() => window.posts), [{ total: 200, wallet: false }], lang);
    assert.ok(await page.evaluate(() => window.unmountSale()), lang);
  }
  assert.deepEqual(errors, []);
  console.log('PASS', packs.length, count ? 'counted wallet warnings at 390x740' : 'wallet currency warnings at 320x568 with cash entry focused');
}).catch(error => { console.error(error); process.exitCode = 1; });
