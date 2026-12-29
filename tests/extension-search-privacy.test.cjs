'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { renderer } = require('./helpers/extension-renderer.cjs');

test('header search uses current extension access and discards old branch results', async t => {
  const page = await renderer(t, { width: 1024, height: 720 });
  await page.setContent('<button id="posnic-header-search">Search</button>' +
    '<nav class="vertical-menu"><a href="#/extensions/old">Obsolete workshop</a></nav>');
  await page.evaluate(() => {
    window.branch = 'first';
    window.userId = 'user-one';
    window.requests = [];
    window.routes = [];
    window.hasher = { setHash: hash => routes.push(hash) };
    window.PosnicPro = {
      userACL: {}, i18n: { t: (_, label) => label },
      local: { get: key => key === 'branch_id_set' ? branch : key === 'userid' ? userId : 'operator' },
      get(params, done) {
        if (params.url === 'extensions/v1') window.directory = done;
      },
      post(params, done) {
        requests.push(params.url);
        if (params.url === 'search') window.reply = done;
      },
    };
  });
  await page.addScriptTag({ path: path.resolve('frontend/static/script/js/core/command-palette.js') });
  const input = page.locator('#cmdk-input');
  const list = page.locator('#cmdk-list');
  const open = () => page.locator('#posnic-header-search').click();
  await open();
  await input.fill('Obsolete workshop');
  assert.doesNotMatch(await list.textContent(), /Obsolete workshop/);
  await page.evaluate(() => directory({ extensions: [] }));
  assert.doesNotMatch(await list.textContent(), /Obsolete workshop/);
  await input.fill('private pending query');
  await page.evaluate(() => { window.branch = 'second'; });
  await page.waitForTimeout(350);
  assert.deepEqual(await page.evaluate(() => requests), []);
  assert.equal(await input.inputValue(), '');
  assert.equal(await page.locator('#cmdk-overlay').isVisible(), false);

  await open();
  await page.evaluate(() => directory({ extensions: [{
    id: 'shop.orders', displayName: 'Orders desk',
    searchPages: [{ target: 'issue', label: 'Issue parcel', action: 'create', keywords: [] }],
  }] }));
  await input.fill('Issue parcel');
  await input.press('Enter');
  assert.deepEqual(await page.evaluate(() => routes), ['extensions/shop.orders/find/issue/page']);
  await open();
  await input.fill('SR-12');
  await page.waitForFunction(() => typeof window.reply === 'function');
  await page.evaluate(() => reply({ data: { results: [{
    name: 'Private repair title', hash: 'extensions/shop.orders/find/ticket/SR-12',
    group: 'Extensions', kind: 'Orders desk',
  }] } }));
  assert.match(await list.textContent(), /Private repair title/);
  await input.press('Enter');
  assert.equal(await page.evaluate(() => routes.at(-1)), 'extensions/shop.orders/find/ticket/SR-12');
  assert.deepEqual(await page.evaluate(() => requests), ['search']);
  assert.equal(await list.textContent(), '');
  assert.equal(await input.inputValue(), '');
  await open();
  await page.evaluate(() => {
    window.userId = 'user-two';
    directory({ extensions: [{ id: 'shop.orders', displayName: 'Previous user' }] });
  });
  assert.equal(await page.locator('#cmdk-overlay').isVisible(), false);
  assert.equal(await list.textContent(), '');
  await open();
  await page.evaluate(() => {
    window.branch = 'third';
    window.dispatchEvent(new Event('storage'));
    reply({ data: { results: [{ name: 'Late title' }] } });
  });
  assert.equal(await list.textContent(), '');
  assert.equal(await page.locator('#cmdk-overlay').isVisible(), false);
});
