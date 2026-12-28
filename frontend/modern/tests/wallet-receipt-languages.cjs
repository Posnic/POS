// Local synthetic refund reviews. No server, account or printer required.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const run = require('./language-page.cjs');

const messages = ['mismatch', 'return_pending', 'return_read_only', 'return_unavailable', 'currency_hold', 'check_again'];
const blocked = { bg: /не е възможно/, bn: /যাচ্ছে না/, ga: /Ní féidir/ };

run(async (page,packs,errors) => {
    await page.setViewport({ width: 320, height: 568 });
    for (const lang of packs) {
      const file = lang + '.json';
      const words = JSON.parse(fs.readFileSync(path.join('languages', file), 'utf8'));
      const labels = messages.map(key => words['lang_wallet_' + key]);
      assert.ok(labels.every(x => x?.trim()), lang);
      assert.equal(new Set(labels).size, messages.length, lang);
      if (blocked[lang]) assert.match(words.lang_wallet_return_unavailable, blocked[lang]);
      await page.evaluate(async lang => {
        const { checkoutText, direction } = await import('./language.mjs');
        const t = await checkoutText(lang, { get: () => null }, '');
        const { mountRefund } = await import('./refund.mjs');
        document.documentElement.lang = lang;
        document.documentElement.dir = direction(lang);
        const root = document.querySelector('main');
        window.listeners?.abort();
        window.listeners = new AbortController();
        root.replaceChildren();
        let step = 0;
        const { open, dialog } = mountRefund(root, {
          on: (target, event, fn) => target.addEventListener(event, fn, { signal: listeners.signal }),
          t, locale: lang, refresh() {},
          money: new Intl.NumberFormat(lang, { style: 'currency', currency: 'INR' }).format,
          client: { cashOnly: true, review: async () => ({
            unavailable: true, history: [], walletRestricted: true,
            ...[{ walletCheck: 'missing' }, { walletCheck: 'pending' },
              { walletReadOnly: true, payment: { total: 40, due: 0, methods: [{ method: 'Wallet', amount: 25 }, { method: 'Cash', amount: 15 }] } }, {}][step++],
          }) },
        });
        window.startReview = () => open({ _id: 'test', sale_number: 'T-025-000001' });
        window.reviewDialog = dialog;
        startReview();
      }, lang);
      for (let step = 0; step < 4; step++) {
        if (step === 3) await page.evaluate(() => { reviewDialog.close(); startReview(); });
        const status = await page.evaluate(() => {
          const active = document.activeElement;
          const r = active.getBoundingClientRect();
          const visible = active.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
          const fits = [reviewDialog, ...reviewDialog.querySelectorAll('section,footer,p,button,h2')].every(el => el.scrollWidth <= el.clientWidth + 1);
          return { text: reviewDialog.querySelector('p').textContent, action: active.textContent,
            visible, fits, retry: !reviewDialog.querySelector('.primary').hidden };
        });
        assert.equal(status.text, labels[step], lang);
        assert.equal(status.retry, step < 2, lang);
        assert.equal(status.action, step < 2 ? labels[5] : words.lang_close, lang);
        if (process.env.BOARD && (['bg','bn','ga','ar','ta','zh-CN'].includes(lang) || !status.fits || !status.visible))
          await page.screenshot({ path: path.join(process.env.BOARD, lang + '-' + step + '.png') });
        if (!status.visible || !status.fits) errors.push({ lang, step, status });
        if (step < 2) await page.keyboard.press('Enter');
      }
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => reviewDialog.open), false, lang);
    }
    assert.deepEqual(errors, []);
    console.log('PASS', packs.length, 'packs, 4 wallet receipt states, 320x568, focus, fit and keyboard');
}).catch(error => { console.error(error); process.exitCode = 1; });
