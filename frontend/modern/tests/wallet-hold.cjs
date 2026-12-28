// Run from the repository root with the API's Puppeteer installation.
// Exercise the actual layout modules with isolated in-memory payment callbacks.
'use strict';
const fs = require('fs'),
  path = require('path'),
  assert = require('node:assert/strict'),
  chrome = require('node:module').createRequire(path.resolve('api/package.json'))('puppeteer');
(async () => {
  const browser = await chrome.launch({
    headless: true,
    args: ['--disable-background-networking', '--disable-sync', '--no-first-run'],
  });
  try {
    for (const layout of ['grid', 'keyboard', 'modern']) {
      const page = await browser.newPage(),
        errors = [];
      page.on('pageerror', (err) => {
        errors.push(err.message);
        console.log(err.message.slice(0, 180));
      });
      await page.setRequestInterception(true);
      page.on('request', (r) => {
        const url = new URL(r.url()),
          file = url.pathname.slice(1);
        if (url.hostname === 'till.invalid' && !file)
          return r.respond({
            contentType: 'text/html',
            body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="theme-variables.css"><link rel="stylesheet" href="sale.css"><main></main>',
          });
        if (file === 'theme-variables.css')
          return r.respond({
            contentType: 'text/css',
            body: fs.readFileSync('frontend/static/style/css/theme-variables.css'),
          });
        if (
          url.hostname === 'till.invalid' &&
          /^[\w.-]+\.(css|mjs)$/.test(file) &&
          fs.existsSync('frontend/modern/' + file)
        )
          return r.respond({
            contentType: file.endsWith('.css') ? 'text/css' : 'text/javascript',
            body: fs.readFileSync('frontend/modern/' + file),
          });
        return r.abort();
      });
      await page.setViewport({ width: 1366, height: 768 });
      await page.goto('https://till.invalid/#layout=grid');
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'comfort';
        document.body.dataset.theme = 'comfort';
      });
      await page.addScriptTag({ content: fs.readFileSync('frontend/modern/till-keys.js', 'utf8') });
      await page.evaluate(async () => {
        const { mountSale } = await import('./new-sale.mjs');

        window.calls = [];
        window.posts = [];
        window.issue = 'currency';
        const product = { id: 'b'.repeat(24), sku: 'P0', price: 200, name: 'Coffee beans', stock: 100 };
        mountSale(document.querySelector('main'), {
          shop: 'Willow Café',
          registerName: 'Till 01',
          locale: 'en-IN',
          currency: 'INR',
          digits: 2,
          catalog: [product],
          customers: [{ id: 'a'.repeat(24), name: 'Lea' }],
          classic: () => {},
          bindings: window.createTillKeys(
            ['F2', 'F3', 'F4', 'Alt+C', 'Alt+Y', 'Alt+5', 'Alt+8', 'F6', 'F9'],
            { get: () => null },
          ),
          preview: async (draft) => {
            calls.push(draft.review_wallet === true);
            if (draft.review_wallet && calls.filter(Boolean).length === 1) throw Error('offline');

            return {
              items: [{ name: product.name, unitPrice: 200, quantity: 1, total: 200 }],
              header: { salesTotalForDoc: 200 },
              walletReview: !!draft.customer_id,
              manualMethods: window.issue === 'currency' ? [] : ['Upi'],
              customerCredit: false,
              ...(draft.review_wallet ? { walletIssue: window.issue, wallet: null } : {}),
            };
          },
          pay: async (d, total, key, items, approval, merchandise, wallet) => {
            posts.push({ wallet: !!wallet, total });
            return { _id: 'e'.repeat(24), sales_id: 'T-101' };
          },
        });
      });
      const wait = (sel) =>
        page.waitForSelector(sel, { visible: true, timeout: 3500 }).catch(async (e) => {
          console.log(await page.evaluate(() => document.body.innerText.slice(-500)));
          throw e;
        });
      await page.evaluate(() => {
        const s = document.querySelector('main select:not(.layout-choice)');
        s.selectedIndex = 1;
        s.dispatchEvent(new Event('change'));
        document.querySelector('.shelf button').click();
      });
      await wait('#review:enabled');
      await page.select('.layout-choice', layout);
      assert.equal(await page.evaluate(() => calls.some(Boolean)), false);
      assert.equal(await page.$eval('#review', (e) => e.textContent), 'Review payment options');
      const openPayment = () => layout === 'grid' ? page.click('#review') : page.keyboard.press('F9');
      await openPayment();
      await wait('#use-wallet:enabled');
      assert.equal(await page.$eval('#use-wallet', (e) => e.textContent), 'Check wallet again');
      await page.focus('#use-wallet');
      await page.keyboard.press('Enter');
      await wait('#wallet-hold');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'cash-given');
      assert.ok(await page.$eval('#use-wallet', (e) => e.hidden));
      assert.match(await page.$eval('#wallet-hold', (e) => e.textContent), /wallet currency/);
      if (process.env.BOARD)
        await page.screenshot({ path: path.join(process.env.BOARD, layout + '.png') });
      await page.keyboard.press('Escape');
      await page.waitForFunction(() => !document.querySelector('#cash').open);
      await page.evaluate(() => {
        window.issue = 'history';
        document.querySelector('main select:not(.layout-choice)').dispatchEvent(new Event('change'));
      });
      await page.waitForSelector('#review:enabled', { timeout: 4000 });
      await openPayment();
      await wait('#wallet-hold');
      assert.match(await page.$eval('#wallet-hold', (e) => e.textContent), /history differs/);
      const retry = '#use-wallet:enabled:not([aria-busy])';
      await wait(retry);
      assert.equal(await page.$eval(retry, el => el.textContent), 'Check wallet again');
      const count = await page.evaluate(() => calls.filter(Boolean).length);
      await page.click(retry);
      await wait(retry);
      assert.equal(await page.evaluate(() => calls.filter(Boolean).length), count + 1);
      assert.match(await page.$eval('#wallet-hold', el => el.textContent), /history differs/);
      assert.equal(await page.evaluate(() => posts.length), 0);
      await page.click('#split-toggle');
      assert.ok(await page.$eval('#wallet-hold', (e) => e.hidden));
      await page.click('#split-toggle');
      await wait('#wallet-hold');
      // A delayed sync may uncover a genuinely unknown deposit currency.
      await page.evaluate(() => { window.issue = 'currency'; });
      await page.focus(retry);
      await page.keyboard.press('Enter');
      await wait('#cash-given:focus');
      assert.ok(await page.$eval('#use-wallet', el => el.hidden));
      assert.match(await page.$eval('#wallet-hold', el => el.textContent), /wallet currency/);
      await page.click('#confirm');
      await page.waitForFunction(() => posts.length === 1, { timeout: 4000 });
      assert.deepEqual(await page.evaluate(() => posts), [{ wallet: false, total: 200 }]);
      assert.deepEqual(errors, []);
      console.log('pass', layout);
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e.stack);
  process.exitCode = 1;
});
