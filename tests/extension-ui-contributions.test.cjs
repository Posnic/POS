'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { uiContributions } = require('../api/src/services/extension-ui-contributions');

test('contributions preserve old sales menus and require a signed view for navigation', () => {
  assert.deepEqual(uiContributions({ menu: 'sales' }, true), { menu: 'sales', page: { header: 'host' } });
  assert.equal(uiContributions({ menu: 'inventory' }, true).menu, 'inventory');
  assert.equal(uiContributions({ menu: 'manage' }, true).menu, 'manage');
  assert.equal(uiContributions({ menu: 'sales' }, false).menu, null);
  assert.equal(uiContributions({ menu: '#/sales/new' }, true).menu, null);
});

test('page contributions cannot inject routes, selectors or external URLs', () => {
  for (const page of [null, [], 'full', {}, { header: 'bad' }, { header: 'host', route: '/sales' }, { header: 'extension', url: 'https://example.com' }]) {
    assert.throws(() => uiContributions({ page }, true), /extension_page_contribution_invalid/);
  }
  assert.throws(() => uiContributions({ page: { header: 'extension' } }, false), /invalid/);
});

function harness() {
  const dom = new JSDOM('<ul><li><a id="view_sales_page"></a></li></ul><ul><li><a id="view_items_page"></a></li></ul><ul><li><a id="view_extensions_page"></a></li></ul>' + fs.readFileSync(path.resolve(__dirname, '../frontend/modules/extensions.html'), 'utf8'), { runScripts: 'outside-only', url: 'https://example.test/' });
  const w = dom.window;
  w.$ = () => ({ hide() {}, show() {} });
  let branch = 'one';
  w.PosnicPro = { HideSideBarModal() {}, local: { get: () => branch } };
  w.PosnicExtensionFrame = { mount: () => ({ destroy() {} }) };
  w.eval(fs.readFileSync(path.resolve(__dirname, '../frontend/static/script/js/modules/js/extensions.js'), 'utf8'));
  return { dom, w, changeBranch: () => { branch = 'two'; } };
}

test('menus stay in declared host locations, escape labels and disappear on revoked access', async () => {
  const { dom, w } = harness();
  try {
    const entries = ['sales', 'inventory', 'manage'].map(menu => ({ id: 'example.' + menu, menu, displayName: '<img onerror=alert(1)>' }));
    w.PosnicPro.request = (_, done) => done({ extensions: [...entries, { id: 'example.disabled', menu: 'sales', enabled: false }, { id: 'example.unknown', menu: '__proto__' }] });
    await w.PosnicPro.extensions.refreshMenu();
    assert.equal(w.document.querySelectorAll('[data-extension-menu]').length, 3);
    for (const [menu, anchor] of [['sales', 'view_sales_page'], ['inventory', 'view_items_page'], ['manage', 'view_extensions_page']]) {
      const row = w.document.getElementById(anchor).parentElement.nextElementSibling;
      assert.equal(row.dataset.extensionMenu, 'example.' + menu);
      assert.equal(row.querySelector('a').getAttribute('href'), '#/extensions/example.' + menu);
      assert.equal(row.querySelectorAll('[onerror]').length, 0);
    }
    w.PosnicPro.request = (_, done) => done({ extensions: [] });
    await w.PosnicPro.extensions.refreshMenu();
    assert.equal(w.document.querySelectorAll('[data-extension-menu]').length, 0);
  } finally { dom.window.close(); }
});

test('late menu response cannot cross a branch change', async () => {
  const { dom, w, changeBranch } = harness();
  try {
    let respond;
    w.PosnicPro.request = (_, done) => { respond = done; };
    const pending = w.PosnicPro.extensions.refreshMenu();
    changeBranch();
    respond({ extensions: [{ id: 'example.sales', menu: 'sales', displayName: 'Private' }] });
    await pending;
    assert.equal(w.document.querySelectorAll('[data-extension-menu]').length, 0);
  } finally { dom.window.close(); }
});

test('any authorized extension can own its header and the next page resets it', async () => {
  const { dom, w } = harness();
  try {
    let page = { header: 'extension' };
    w.PosnicPro.request = (_, done) => done({ displayName: 'Example', page, view: {} });
    await w.PosnicPro.extensions.showDetails('example.independent');
    assert.equal(w.document.querySelector('#extensions .crumbbar_padding').style.display, 'none');
    page = { header: 'host' };
    await w.PosnicPro.extensions.showDetails('example.other');
    assert.equal(w.document.querySelector('#extensions .crumbbar_padding').style.display, '');
  } finally { dom.window.close(); }
});

test('basket field requests require a signed view and only accept named host values', () => {
  const valid = { version: 1, fields: ['line-total', 'barcode'] };
  const read = (basketDetails, view = true) => uiContributions({ basketDetails }, view).basketDetails;
  assert.deepEqual(read(valid), ['barcode', 'line-total']);
  assert.ok(Object.isFrozen(read(valid)));
  assert.throws(() => read(valid, false), /extension_basket_details_invalid/);
  for (const invalid of [null, {}, { ...valid, version: 2 }, { ...valid, script: 'x' },
    ...[[], ['item.cost'], ['barcode', 'barcode'], 'barcode'].map(fields => ({ ...valid, fields }))]) {
    assert.throws(() => read(invalid), /extension_basket_details_invalid/);
  }
});

test('basket contributions require current staff permission and matching branch package', async () => {
  const { saleGuidesFor, supportsSaleGuides, basketFieldsFor, supportsBasketDetails } = require('../api/src/services/extension-directory');
  const licenseId = 'ab'.repeat(12), branchId = 'cd'.repeat(12);
  const registry = { list: () => [{ id: 'example.pick', view: {}, packageDigest: 'a', basketDetails: ['barcode'],
    saleGuide: { en: { title: 'Pack' }, ta: { title: 'Tamil' } } }] };
  const req = { tenantContext: { licenseId, branchId }, user: { usertype: 'cashier' },
    db: { collection: name => ({
      findOne: async q => String(q._id) === branchId && String(q.license) === licenseId ? {} : null,
      find(q) {
        assert.equal(String(q.license), licenseId);
        assert.equal(String(q.branch_id), branchId);
        return { toArray: async () => name === 'extension_installations'
          ? [{ extensionId: 'example.pick', packageDigest: 'a' }] : [] };
      }
    }) } };
  assert.equal(supportsSaleGuides(req, registry), false);
  assert.deepEqual(await saleGuidesFor(req, registry), []);
  assert.equal(supportsBasketDetails(req, registry), false);
  assert.deepEqual(await basketFieldsFor(req, registry), []);
  req.user.access = { extensions: { read: true } };
  assert.equal(supportsSaleGuides(req, registry), true);
  assert.equal(supportsSaleGuides({ ...req, isApiKey: true }, registry), false);
  for (const [locale, language] of [['ta-IN', 'ta'], ['ta', 'ta'], ['de', 'en'], ['constructor', 'en']]) {
    const guides = await saleGuidesFor({ ...req, query: { locale } }, registry);
    assert.equal(guides[0].language, language);
  }
  const regional = await saleGuidesFor({ ...req, query: { locale: 'zh-Hant-HK', fallback: 'zh-TW' } },
    { list: () => [{ ...registry.list()[0], saleGuide: { en: {}, 'zh-TW': { title: 'Traditional' } } }] });
  assert.equal(regional[0].language, 'zh-TW');
  assert.deepEqual(await saleGuidesFor(req, { list: () => [{ ...registry.list()[0], packageDigest: 'b' }] }), []);
  assert.equal(supportsBasketDetails(req, registry), true);
  assert.equal(supportsBasketDetails({ ...req, isApiKey: true }, registry), false);
  assert.equal(supportsBasketDetails(req, { list: () => [{ ...registry.list()[0], view: null }] }), false);
  assert.deepEqual(await basketFieldsFor(req, registry), ['barcode']);
  assert.deepEqual(await basketFieldsFor(req, { list: () => [{ ...registry.list()[0], packageDigest: 'b' }] }), []);
  await assert.rejects(basketFieldsFor({ ...req, isApiKey: true }, registry), { status: 403 });
});

test('signed guides accept bounded text and no additional behavior', () => {
  const en = { title: 'Packing', steps: ['Count the items'] };
  const guide = { version: 1, translations: { en } };
  const read = (saleGuide, view = true) => uiContributions({ saleGuide }, view).saleGuide;
  assert.ok(Object.isFrozen(read(guide).en.steps));
  assert.throws(() => read(guide, false), /extension_sale_guide_invalid/);
  for (const invalid of [null, { ...guide, version: 2 }, { ...guide, action: 'finish' },
    { version: 1, translations: { fr: en } }, { version: 1, translations: { en, invalid: en } },
    ...[{ steps: [] }, { steps: [' '] }, { title: 'a'.repeat(81) }, { url: 'remote' },
      { steps: ['a'.repeat(241)] }, { steps: Array(13).fill('step') }].map(change =>
      ({ version: 1, translations: { en: { ...en, ...change } } }))]) {
    assert.throws(() => read(invalid), /extension_sale_guide_invalid/);
  }
});

test('sale guide labels reject embedded C0, delete and bidi controls while preserving translated text', () => {
  const guide = title => uiContributions({
    saleGuide: { version: 1, translations: { en: { title, steps: ['Review'] } } },
  }, true);
  for (const code of [...Array(32).keys(), 127, 0x202a, 0x202e, 0x2066, 0x2069]) {
    assert.throws(() => guide('a' + String.fromCharCode(code) + 'b'), /extension_sale_guide_invalid/);
  }
  assert.equal(guide('Café 茶').saleGuide.en.title, 'Café 茶');
});
