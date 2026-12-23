/* global window, document */
'use strict';
// Run explicitly with Playwright, Chromium and mongodb-memory-server installed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const quick = require('../src/services/quick-stock');
const ui = path.resolve(__dirname, '../../frontend');
test('scan, create and continuously receive through the browser and inventory services', async (t) => {
  const server = await MongoMemoryServer.create();
  t.after(() => server.stop());
  const client = await MongoClient.connect(server.getUri());
  t.after(() => client.close());
  const db = client.db('quick_stock_qa'),
    branch = new ObjectId(),
    license = new ObjectId();
  const req = {
    db,
    user: { _id: new ObjectId(), usertype: 'owner' },
    tenantContext: { licenseId: String(license), branchId: String(branch) },
  };
  await db
    .collection('branches')
    .insertOne({ _id: branch, license, branch_name: 'North Branch', quick_stock_enable: false });
  await db.collection('suppliers').insertMany(
    ['General Supplier', 'Tamil Nadu Direct Imports', 'Regional Direct Supply'].map((name) => ({
      _id: new ObjectId(), name, license, branch_id: branch,
    }))
  );
  const categories = Array.from({ length: 15 }, (_, i) => ({
    _id: new ObjectId(), name: 'Aisle ' + i + ' pantry', license, branch_id: branch,
  }));
  await db.collection('categories').insertMany(categories);
  const browser = await require('playwright').chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const evidence = process.env.QS_EVIDENCE;
  const screenshot = async (name) => {
    if (evidence)
      await page.screenshot({ path: path.join(evidence, name + '.png'), fullPage: true });
  };
  const lookups = [];
  await page.exposeFunction('dispatch', async (options) => {
    try {
      const query = Object.fromEntries(new URL(options.url, 'http://localhost').searchParams);
      if (query.q) lookups.push(query.q);
      const data = await (options.method === 'POST'
        ? quick.save({ ...req, body: JSON.parse(options.data) })
        : quick.lookup({ ...req, query }));
      return { type: 'success', data };
    } catch (e) {
      return { type: 'error', message: e.message };
    }
  });
  // The sidebar mixes font icons and SVGs. Compare actual label positions.
  const sidebar = readFileSync(path.join(ui, 'layouts/sidebar.html'), 'utf8');
  await page.setContent(sidebar);
  await page.addStyleTag({ path: path.join(ui, 'static/style/css/bootstrap.min.css') });
  await page.addStyleTag({ path: path.join(ui, 'static/style/css/custom.css') });
  const inventory = page.locator('#v-pills-inventory');
  await inventory.evaluate((el) => {
    document.body.replaceChildren(el);
    el.className = '';
    el.style.width = '220px';
  });
  const shortcut = inventory.locator('a.qs-entry');
  assert.equal(await shortcut.isVisible(), false);
  await shortcut.evaluate((el) => (el.hidden = false));
  const offsets = await inventory.locator('.vertical-menu > li > a').evaluateAll((links) =>
    links.map((link) => {
      const label = document.createRange();
      label.selectNodeContents(link.querySelector('lang'));
      return label.getBoundingClientRect().left;
    })
  );
  assert.ok(offsets.length >= 8);
  assert.equal(new Set(offsets).size, 1);
  await page.setContent(
    readFileSync(path.join(ui, 'modules/quickstock.html'), 'utf8') +
      '<a class="qs-entry" hidden id="qs-sale" href="#">Stock</a>'
  );
  await page.addStyleTag({ path: path.join(ui, 'static/style/css/bootstrap.min.css') });
  await page.addScriptTag({ path: path.join(ui, 'static/script/js/jquery.min.js') });
  await page.addScriptTag({ path: path.join(ui, 'static/script/js/JsBarcode.all.min.js') });
  await page.evaluate(() => {
    window.PosnicPro = {
      i18n: { t: (_key, fallback) => fallback },
      checkAccess: () => true,
      local: {
        get: (key) => (key === 'general_settings' ? '{"stock_management":true}' : 'north'),
      },
      request: (opts, cb) => window.dispatch(opts).then(cb),
    };
  });
  await page.addScriptTag({ path: path.join(ui, 'static/script/js/core/quick-stock.js') });
  const entry = page.locator('#qs-sale');
  await page.evaluate(() => window.PosnicPro.quickstock.refresh());
  assert.equal(await entry.isVisible(), true);
  await page.evaluate(() => {
    window.PosnicPro.checkAccess = (_, action) => action === 'read';
    window.PosnicPro.quickstock.refresh();
  });
  assert.equal(await entry.isVisible(), false);
  await page.evaluate(() => {
    window.PosnicPro.checkAccess = () => true;
    window.PosnicPro.quickstock.refresh();
    window.PosnicPro.quickstock.showDataTablePage();
  });
  const scan = page.locator('[data-id=scan]'),
    qty = page.locator('[name=qty]');
  const enter = async (n) => {
    await qty.fill(n);
    await qty.press('Enter');
    await page.waitForSelector('[data-id=scan]:focus');
  };
  await page.waitForSelector('[data-id=scan]:focus');
  await screenshot('empty');
  await scan.fill('0001');
  await page.waitForSelector('[data-id=panel] button');
  assert.equal(await page.locator('[name=title]').count(), 0);
  await scan.press('Enter');
  await page.waitForSelector('[name=title]:focus');
  for (const [value, next] of [
    ['Bottled Water 1 L bottle', 'cost'],
    ['2', 'selling'],
    ['4', 'qty'],
  ]) {
    await page.keyboard.type(value);
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.name), next);
    if (next === 'selling') assert.equal(await page.textContent('[data-id=margin]'), '—');
  }
  assert.equal(await page.inputValue('[name=cost]'), '2');
  assert.equal(await db.collection('items').countDocuments(), 0);
  const category = page.locator('[data-id=category-search]');
  const options = page.locator('[data-id=categories] [role=option]');
  await category.click();
  assert.equal(await options.count(), 17);
  await options.nth(12).click();
  assert.equal(await category.inputValue(), categories[11].name);
  await category.fill('unmatched');
  assert.equal(await options.count(), 1);
  await category.press('Escape');
  assert.equal(await category.inputValue(), categories[11].name);
  await category.fill('AnTr 1');
  await category.press('ArrowDown');
  await category.press('ArrowDown');
  await screenshot('category');
  await category.press('Enter');
  assert.equal(await category.inputValue(), categories[10].name);
  assert.equal(await page.inputValue('[name=category]'), String(categories[10]._id));
  assert.equal(await page.inputValue('[name=title]'), 'Bottled Water 1 L bottle');
  await page.focus('[name=qty]');
  const preview = await page.locator('[data-id=preview]').boundingBox();
  assert.ok(preview.width >= 140 && preview.height >= 40);
  await screenshot('create');
  await enter('24');
  assert.equal(String((await db.collection('items').findOne({})).category_id), String(categories[10]._id));
  lookups.length = 0;
  await scan.pressSequentially('bottle');
  const match = page.getByRole('option', { name: /Bottled Water/ });
  await match.waitFor();
  assert.deepEqual(lookups, ['bottle']);
  assert.equal(await scan.evaluate((el) => el === document.activeElement), true);
  await scan.press('ArrowDown');
  assert.equal(await match.getAttribute('aria-selected'), 'true');
  await scan.press('Enter');
  assert.equal(await page.textContent('[data-id=msg]'), '');
  const supplier = page.locator('[data-id=supplier-search]');
  await qty.fill('22');
  await supplier.fill('missing supplier');
  await supplier.press('Enter');
  assert.equal(await qty.inputValue(), '22');
  await supplier.fill('dIrEcT');
  await supplier.press('ArrowDown');
  await supplier.press('ArrowDown');
  await supplier.press('ArrowUp');
  await supplier.press('Enter');
  assert.equal(await supplier.inputValue(), 'Tamil Nadu Direct Imports');
  await supplier.fill('supply');
  await supplier.press('Escape');
  assert.equal(await supplier.inputValue(), 'Tamil Nadu Direct Imports');
  await supplier.fill('imports nadu');
  await supplier.press('Enter');
  assert.equal(await supplier.inputValue(), 'Tamil Nadu Direct Imports');
  assert.equal(await qty.inputValue(), '22');
  assert.equal(await db.collection('stocklogs').countDocuments(), 1);
  assert.equal(await page.evaluate(() => document.activeElement.name), 'qty');
  page.once('dialog', (dialog) => dialog.accept());
  await page.waitForSelector('[name=qty]:focus');
  assert.equal(await page.textContent('[data-id=current]'), '24');
  await page.keyboard.press('Escape');
  await page.waitForSelector('[data-id=scan]:focus');
  await scan.fill('ottl');
  await scan.press('ArrowUp');
  await page.waitForSelector('[data-id=matches] [aria-selected=true]');
  await scan.press('Escape');
  assert.equal(await scan.inputValue(), '');
  assert.equal(await scan.getAttribute('aria-expanded'), 'false');
  await scan.fill('BOTTLE');
  await page.click('[data-id=search]');
  await match.waitFor();
  await scan.fill('0001');
  await match.waitFor();
  assert.equal(await qty.count(), 0);
  await scan.press('Enter');
  await page.waitForSelector('[name=qty]:focus');
  await page.click('[data-id=cancel]');
  assert.equal(await db.collection('stocklogs').countDocuments(), 1);
  for (let i = 0; i < 100; i++) {
    await scan.fill('0001');
    await scan.press(i % 2 ? 'Tab' : 'Enter');
    await page.waitForSelector('[name=qty]:focus');
    if (!i) {
      await qty.fill('12');
      await screenshot('receive');
      await page.setViewportSize({ width: 375, height: 812 });
      await screenshot('mobile-web');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
      await page.setViewportSize({ width: 1024, height: 768 });
    }
    if (!i) {
      await page.keyboard.type('12345678');
      await page.keyboard.press('Enter');
      assert.equal(await qty.inputValue(), '12');
      assert.equal(await db.collection('stocklogs').countDocuments(), 1);
      await qty.clear();
    }
    await page.keyboard.type('1');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-id=scan]:focus');
  }
  assert.equal((await db.collection('items').findOne({})).available_quantity, 124);
  assert.equal(await db.collection('stocklogs').countDocuments(), 101);
  await page.evaluate(() => document.getElementById('qs-sale').click());
  await page.waitForSelector('dialog [data-id=scan]:focus');
  await page.keyboard.press('Escape');
  await page.locator('#qs-dialog').waitFor({ state: 'detached' });
  await scan.fill('0001');
  await scan.press('Enter');
  await page.waitForSelector('[name=qty]:focus');
  await page.click('[data-id=reduce]');
  await page.fill('[name=reason]', 'Damaged');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.name), 'qty');
  await enter('2');
  assert.equal((await db.collection('items').findOne({})).available_quantity, 122);
  await scan.fill('0001');
  await scan.press('Enter');
  await page.fill('[name=selling]', '1');
  assert.match(await page.textContent('[data-id=margin]'), /Below cost/);
  await page.click('[data-id=priceOnly]');
  await page.waitForSelector('[data-id=scan]:focus');
  assert.equal(await db.collection('stocklogs').countDocuments(), 102);
  assert.equal(await db.collection('price_history').countDocuments(), 1);
  assert.deepEqual(errors, []);
});
