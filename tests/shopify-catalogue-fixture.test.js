'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./fixtures/shopify/catalogue.json');

// Offline contract exercise only. No host, merchant API or persistence.
function preview({ store, currency, products, levels, locations }, local = []) {
  const candidates = [];
  const review = [];
  const variants = products.flatMap((product) =>
    product.variants.map((variant) => ({ product, variant })),
  );
  for (const level of levels) {
    const { inventoryItemId, locationId, available } = level;
    const flag = (reason) =>
      review.push({ inventoryItemId, locationId, reason });
    const matches = locations.filter((location) => location.id === locationId);
    if (matches.length !== 1 || !matches[0].branch) {
      flag('location');
      continue;
    }
    const items = variants.filter(
      ({ variant }) => variant.inventoryItemId === inventoryItemId,
    );
    if (items.length !== 1) {
      flag('inventory-item');
      continue;
    }
    const { product, variant } = items[0];
    const sku = variant.sku?.trim();
    if (
      !sku ||
      variants.filter(
        (v) => v.variant.sku?.trim().toUpperCase() === sku.toUpperCase(),
      ).length !== 1
    ) {
      flag('sku');
      continue;
    }
    if (!Number.isSafeInteger(available) || available < 0) {
      flag('quantity');
      continue;
    }
    const row = {
      source: [store, product.id, variant.id, locationId],
      currency,
      active: product.status === 'ACTIVE',
      item: {
        name: [product.title, variant.title].filter(Boolean).join(' / '),
        sku,
        barcode_id: variant.barcode,
        selling_price: variant.price,
        branch_id: matches[0].branch,
        available_quantity: available,
      },
    };
    candidates.push({ row, flag });
  }
  const rows = [];
  for (const { row, flag } of candidates) {
    const { branch_id, barcode_id, sku } = row.item;
    const duplicate =
      barcode_id !== null &&
      candidates.some(
        ({ row: other }) =>
          other !== row &&
          other.item.branch_id === branch_id &&
          other.item.barcode_id === barcode_id,
      );
    const conflict = local.some(
      (existing) =>
        existing.branch_id === branch_id &&
        (existing.sku?.trim().toUpperCase() === sku.toUpperCase() ||
          (barcode_id !== null &&
            [existing.barcode_id, ...(existing.barcodes || [])].includes(
              barcode_id,
            ))),
    );
    if (duplicate) flag('barcode');
    else if (conflict) flag('local-item');
    else rows.push(row);
  }
  return { rows, review };
}

test('simple product preserves barcode, decimal price and branch stock, ignoring unsupported metadata', () => {
  const { rows, review } = preview(fixture);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], {
    source: ['demo-east', 'P1', 'V1', 'L1'],
    currency: 'EUR',
    active: true,
    item: {
      name: 'Notebook',
      sku: 'NB',
      barcode_id: '000123',
      selling_price: '4.50',
      branch_id: 'east-counter',
      available_quantity: 8,
    },
  });
  assert.equal(rows[1].item.branch_id, 'east-depot');
  assert.equal(rows[1].item.available_quantity, 0);
  assert.deepEqual(review, [
    { inventoryItemId: 'I1', locationId: 'L3', reason: 'location' },
  ]);
});

test('draft variants remain inactive with distinct identities, options and quantities', () => {
  const { rows } = preview(fixture);
  assert.deepEqual(
    rows
      .slice(2)
      .map(({ source, active, item }) => [
        source[2],
        active,
        item.name,
        item.sku,
        item.barcode_id,
        item.selling_price,
        item.available_quantity,
      ]),
    [
      ['V2', false, 'Pencil case / Blue', 'PC-B', '000124', '7.20', 2],
      ['V3', false, 'Pencil case / Red', 'PC-R', null, '7.75', 4],
    ],
  );
});

test('duplicate SKU sends both products to review even with distinct inventory IDs', () => {
  const input = structuredClone(fixture);
  input.products[0].variants.push(input.duplicateSku);
  input.levels.push({ inventoryItemId: 'I4', locationId: 'L1', available: 12 });
  const { rows, review } = preview(input);
  assert.deepEqual(
    rows.map((r) => r.item.sku),
    ['PC-B', 'PC-R'],
  );
  assert.deepEqual(
    review.filter((r) => r.reason === 'sku').map((r) => r.inventoryItemId),
    ['I1', 'I1', 'I4'],
  );
});

test('ambiguous locations cannot route a quantity to either branch', () => {
  const input = structuredClone(fixture);
  input.locations.push({ id: 'L1', branch: 'other-counter' });
  const { rows, review } = preview(input);
  assert.deepEqual(
    rows.map((r) => r.item.branch_id),
    ['east-depot'],
  );
  assert.equal(
    review.filter((r) => r.locationId === 'L1' && r.reason === 'location')
      .length,
    3,
  );
});

test('unknown inventory and missing stock are never interpreted as zero', () => {
  const input = structuredClone(fixture);
  input.levels[0].inventoryItemId = 'unknown';
  input.levels[1].available = null;
  const { rows, review } = preview(input);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    review.map((r) => r.reason),
    ['inventory-item', 'quantity', 'location'],
  );
});

test('replaying one store leaves the same IDs in another store untouched', () => {
  const other = structuredClone(fixture);
  other.store = 'demo-west';
  other.products[0].variants[0].sku = 'WEST-NB';
  other.locations[0].branch = 'west-counter';
  other.locations[1].branch = 'west-depot';
  const index = new Map();
  for (const input of [fixture, other, fixture]) {
    for (const row of preview(input).rows)
      index.set(JSON.stringify(row.source), row.item);
  }
  assert.equal(index.size, 8);
  const west = index.get(JSON.stringify(['demo-west', 'P1', 'V1', 'L1']));
  assert.equal(west.sku, 'WEST-NB');
  assert.equal(west.branch_id, 'west-counter');
});

test('ambiguous inventory IDs and blank SKUs are held for review', () => {
  const input = structuredClone(fixture);
  const [blue, red] = input.products[1].variants;
  blue.inventoryItemId = 'I1';
  red.sku = ' ';
  const { rows, review } = preview(input);
  assert.equal(rows.length, 0);
  assert.deepEqual(
    review.map((entry) => entry.reason),
    ['inventory-item', 'inventory-item', 'location', 'inventory-item', 'sku'],
  );
});

const media = require('./fixtures/shopify/media.json');

// Keep optional product images separate from stock and item identity.
function imagePreview({ featuredMedia, media }) {
  const urls = new Map();
  for (const node of [featuredMedia, ...(media?.nodes ?? [])]) {
    const url = node?.image?.url;
    if (
      node?.mediaContentType === 'IMAGE' &&
      node.status === 'READY' &&
      node.id &&
      !urls.has(node.id) &&
      typeof url === 'string' &&
      url.trim()
    ) {
      urls.set(node.id, url);
    }
  }
  return [...urls.values()];
}

test('featured image leads once even when gallery order differs', () => {
  assert.deepEqual(imagePreview(media.P1), [
    'https://images.example.invalid/front.jpg',
    'https://images.example.invalid/back.jpg',
  ]);
});

test('unsupported featured media falls back to ready images in gallery order', () => {
  const { nodes } = media.P1.media;
  const video = nodes.find((node) => node.mediaContentType === 'VIDEO');
  assert.ok(video);
  assert.deepEqual(imagePreview({ ...media.P1, featuredMedia: video }), [
    'https://images.example.invalid/back.jpg',
    'https://images.example.invalid/front.jpg',
  ]);
  for (const node of nodes.filter((entry) => entry.status !== 'READY' ||
    entry.mediaContentType !== 'IMAGE')) {
    const candidate = { ...node, image: { url: 'https://images.example.invalid/skip.jpg' } };
    assert.deepEqual(imagePreview({ featuredMedia: candidate }), []);
  }
});

test('missing media leaves item details, branch quantities and review flags unchanged', () => {
  const input = structuredClone(fixture);
  const baseline = preview(input);
  for (const product of input.products) {
    assert.deepEqual(imagePreview(product), []);
    Object.assign(product, media[product.id]);
    assert.equal(imagePreview(product).length, product.id === 'P1' ? 2 : 0);
  }
  assert.deepEqual(preview(input), baseline);
  assert.deepEqual(imagePreview({ featuredMedia: { ...media.P1.featuredMedia, image: null } }), []);
});

test('duplicate barcode holds both sides in the affected branch regardless of order', () => {
  const input = structuredClone(fixture);
  input.products[1].variants[0].barcode = '000123';
  for (const levels of [input.levels, [...input.levels].reverse()]) {
    const { rows, review } = preview({ ...input, levels });
    assert.deepEqual(rows.map((r) => r.source.slice(2).join('/')).sort(), [
      'V1/L2',
      'V3/L1',
    ]);
    assert.deepEqual(
      review
        .filter((r) => r.reason === 'barcode')
        .map((r) => r.inventoryItemId)
        .sort(),
      ['I1', 'I2'],
    );
  }
});

test('existing branch products stay untouched even when an alternate barcode or SKU matches', () => {
  const local = [
    {
      branch_id: 'east-counter',
      sku: 'OTHER',
      barcode_id: '123',
      barcodes: ['000124'],
    },
    { branch_id: 'east-counter', sku: 'pc-r', barcode_id: null },
    { branch_id: 'east-depot', sku: 'UNRELATED', barcode_id: '000123' },
  ];
  const before = structuredClone(local);
  const { rows, review } = preview(fixture, local);
  assert.deepEqual(local, before);
  assert.deepEqual(
    rows.map((r) => r.source),
    [['demo-east', 'P1', 'V1', 'L1']],
  );
  assert.deepEqual(
    review
      .filter((r) => r.reason === 'local-item')
      .map((r) => r.inventoryItemId),
    ['I1', 'I2', 'I3'],
  );
});

test('SKU checks ignore letter case and missing barcodes do not conflict', () => {
  const input = structuredClone(fixture);
  input.products[1].variants[0].barcode = null;
  assert.equal(preview(input).rows.length, 4);
  input.products[1].variants[0].sku = 'pc-r';
  assert.equal(preview(input).rows.length, 2);
});
