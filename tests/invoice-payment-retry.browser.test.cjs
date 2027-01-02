'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
test('invoice retries keep the same payment key and cannot target another invoice', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const frontend = path.resolve(__dirname, '../frontend');
    const html = fs.readFileSync(path.join(frontend, 'modules/invoices.html'), 'utf8');
    const strip = html.slice(
      html.indexOf('<div class="ie-pay-strip'),
      html.indexOf('</div>', html.indexOf('id="ie_pay_confirm"')) + 6
    );
    await page.setContent(strip);
    await page.addScriptTag({
      path: path.join(frontend, 'static/script/js/jquery.min.js'),
    });
    await page.evaluate(() => {
      window.requests = [];
      window.PosnicPro = {
        local: { get: () => '' },
        quotes: { _money: String },
        alert: () => {},
        post: (args, ok, fail) => requests.push({ body: JSON.parse(args.data), ok, fail }),
      };
    });
    await page.addScriptTag({
      path: path.join(frontend, 'static/script/js/modules/js/invoices.js'),
    });
    await page.evaluate(() => {
      const app = PosnicPro.invoices;
      Object.assign(app, {
        _current: { _id: 'invoice-one', balance: 19, total: 19 },
        _booked: () => true,
        showDetails: () => {},
        load: () => {},
        loadSummary: () => {},
      });
      app.payOpen();
    });
    await page.fill('#ie_pay_amount', '5');
    const result = await page.evaluate(() => {
      const app = PosnicPro.invoices;
      app.payConfirm();
      app.payConfirm();
      const double = requests.length;
      requests[0].fail({ responseText: '{}' });
      app.payConfirm();
      const keys = requests.map((r) => r.body.request_id);
      requests.at(-1).ok({ type: 'success' });
      app.payOpen();
      app.payConfirm();
      const next = requests.at(-1).body.request_id;
      requests.at(-1).fail({ responseText: '{}' });
      const count = requests.length;
      app._current._id = 'invoice-two';
      app.payConfirm();
      return { double, keys, next, balance: requests[0].body.reviewed_balance, additional: requests.length - count };
    });
    assert.equal(result.double, 1);
    assert.equal(result.balance, 19);
    assert.equal(result.keys.length, 2);
    assert.match(result.keys[0], /^[A-Za-z0-9_-]{1,96}$/);
    assert.equal(result.keys[0], result.keys[1]);
    assert.notEqual(result.next, result.keys[0]);
    assert.equal(result.additional, 0);
  } finally {
    await browser.close();
  }
});
