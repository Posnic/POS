'use strict';

const { WordingProfiles, resolveBundle } = require('../../../src/services/wording-profiles');
const { tradeWording } = require('../../../src/services/trade-wording');
const { samplePrices } = require('../../../src/services/trade-prices');
const { buildPeople, buildPurchases, buildQuotes } = require('../../../src/services/demo-seed');
const { datasetKeyFor } = require('../../../src/services/demo-dataset');
const { getDemoDataByType, listDemoPacks } = require('../../../utils/demoData');

const branch = {
  branch_id: '123456789012345678901234',
  branch_name: 'Test',
  license: 'abcdef123456abcdef123456',
};
const now = new Date('2026-01-15T12:00Z');
const signup =
  'auto_parts bakery bar_pub cafe clinic_medical construction_materials convenience_store cosmetics_store electronics fashion_boutique florist food_truck footwear_store furniture_store gift_shop hardware home_goods_store jewelry_store mobile_phone_shop optical_store pet_store pharmacy restaurant retail salon_spa service_repair sports_store stationery_bookshop supermarket textile toy_store steel_manufacturing agriculture_store other'.split(
    ' '
  );

test.each(signup)('%s has an installable catalogue and valid starter keys', async (trade) => {
  const pack = getDemoDataByType(trade);
  if (!['retail', 'supermarket', 'convenience_store', 'other'].includes(trade))
    expect(pack).not.toBe(getDemoDataByType('supermarket'));
  expect(listDemoPacks().some((p) => getDemoDataByType(p.key) === pack)).toBe(true);
  const draft = tradeWording(trade);
  if (trade === 'other') {
    expect(draft).toBeNull();
    return;
  }
  const collection = { findOne: async () => null, insertOne: jest.fn() };
  const service = new WordingProfiles(collection, branch.license);
  const state = await service.seedInitial(draft, branch.branch_id, 'owner');
  const bundle = resolveBundle(state, branch.branch_id, 'en', service.labels);
  for (const [id, text] of Object.entries(draft.overrides))
    expect(bundle.values[id.slice(7)]).toBe(text);
  expect(resolveBundle(state, branch.branch_id, 'fr', service.labels).profileId).toBeNull();
  expect(resolveBundle(state, 'another', 'en', service.labels).profileId).toBeNull();
  collection.findOne = async () => state;
  await expect(service.seedInitial(draft, branch.branch_id, 'owner')).rejects.toThrow(/changed/);
  expect(collection.insertOne).toHaveBeenCalledTimes(1);
});
test('cafe menu and local prices stay distinct from restaurant and other currencies', () => {
  expect(datasetKeyFor('cafe')).toBeNull();
  expect(tradeWording('cafe').overrides['posnic.lang_new_sale']).toBe('New order');
  expect(tradeWording('cafe').overrides['posnic.lang_itemcut_title']).toBe('Menu');
  const pack = getDemoDataByType('cafe');
  expect(samplePrices(pack, 'cafe', 'JPY').products[0].price).toBe(350);
  expect(samplePrices(pack, 'cafe', 'INR').products[0].price).toBe(90);
  expect(pack.products[0].price).toBe(2.5);
});
test('country and branch city take priority over a shared currency, quotes use the same people', () => {
  const people = { currency: 'EUR', customers: [{ name: 'Demo DE', city: 'Berlin' }] };
  const args = { branch, now, pack: 'cafe', people, base: { country: 'France', city: 'Nice' } };
  const { customers } = buildPeople(args);
  expect(customers[0]).toMatchObject({ name: 'Louise (sample)', city: 'Nice', sortname: 'FR' });
  const items = [{ _id: 1, name: 'Cake', selling_price: 5 }];
  const quotes = buildQuotes({ ...args, customers: [{ ...customers[0], _id: 2 }], items });
  expect(quotes[0]).toMatchObject({ customer_name: customers[0].name, customer_id: 2 });
  expect(
    buildPeople({ ...args, base: { sortname: 'DE' }, people: { ...people, countryCode: 'DE' } })
      .customers[0].name
  ).toBe('Demo DE');
});
test('salon purchases never restock a haircut', () => {
  const items = getDemoDataByType('salon_spa').products.map((p, i) => ({
    ...p,
    _id: i + 1,
    selling_price: p.price,
  }));
  const purchases = buildPurchases({
    branch,
    now,
    pack: 'salon_spa',
    items,
    suppliers: [{ name: 'Test' }],
  });
  expect(purchases.length).toBeGreaterThan(0);
  expect(JSON.stringify(purchases)).not.toMatch(/Haircut|Manicure|Blow dry/);
});

test('desktop quick setup offers every signup trade independently of samples', () => {
  const wizard = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '../../../../src/install-wizard.html'),
    'utf8'
  );
  const select = wizard.split('id="qBusinessType">')[1].split('</select>')[0];
  const options = Array.from(select.matchAll(/value="([^"]+)"/g), (match) => match[1]);
  expect(options).toEqual(expect.arrayContaining(signup));
  expect(new Set(options).size).toBe(options.length);
});

test.each([
  ['cafe', 'Menu items', 'Your order is empty', 'Search menu & supplies'],
  [
    'salon_spa',
    'Product / service',
    'Add a product or service to start',
    'Search products & services',
  ],
  [
    'clinic_medical',
    'Product / service',
    'Add a product or service to start',
    'Search products & services',
  ],
  ['auto_parts', 'Parts', 'Add a part to start', 'Search parts'],
  ['retail', 'Products', 'Add a product to start', 'Search products'],
])(
  'upgrades only unchanged original %s starters without rewriting history',
  async (trade, header, empty, search) => {
    const service = new WordingProfiles(
      { findOne: async () => null, insertOne: jest.fn() },
      branch.license
    );
    const old = tradeWording(trade, true);
    const state = await service.seedInitial(old, branch.branch_id, 'owner');
    const before = JSON.stringify(state);
    const read = () => resolveBundle(state, branch.branch_id, 'en', service.labels).values;
    expect(read()).toMatchObject({
      lang_sold_items: header,
      lang_sale_empty: empty,
      lang_inline_search_items: search,
    });
    expect(JSON.stringify(state)).toBe(before);
    const revision = state.profiles[0].revisions[0];
    revision.overrides['posnic.lang_sale_empty'] = 'My basket';
    expect(read().lang_sale_empty).toBe('My basket');
    expect(read().lang_sold_items).toBeUndefined();
  }
);
test('all empty cart render paths use the same translated wording', () => {
  const fs = require('node:fs'),
    path = require('node:path');
  for (const file of [
    'modules/sales_write.html',
    'static/script/js/modules/js/sales.js',
    'static/script/js/modules/js/customer_view.js',
  ]) {
    const source = fs.readFileSync(path.resolve(__dirname, '../../../../frontend', file), 'utf8');
    expect(source).toContain('class="lang_sale_empty">Your cart is empty</lang>');
    expect(source).not.toContain('>Sale Order Empty<');
  }
});
