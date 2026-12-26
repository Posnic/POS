const test = require('node:test');
const assert = require('node:assert/strict');
const { plan, exportRow } = require('../api/src/utils/linked-variants');
const make = (sku, color = '青', size = 'XL') => ({
  action: 'create',
  group_sku: '0001',
  product: 'Café, 茶',
  sku,
  barcode: '00' + sku,
  selling_price: '12.50',
  stock: '4',
  attributes: [
    { axis: '色', value: color },
    { axis: 'Taille', value: size },
    { axis: 'نسيج', value: 'قطن' },
  ],
});
const rows = [make('0001'), make('0002', 'Rouge', 'M')];
const run = (input, db = []) => plan(input, db, 'branch1');
const db = run(rows).operations.map(({ patch }, i) => ({
  ...patch,
  _id: String(i + 1),
  itemid: patch.sku_id,
  track_inventory: true,
  variant_group_id: 'a',
}));
function valid(input, items) {
  const result = run(input, items);
  assert.deepEqual(result.errors, []);
  assert.ok(result.token);
  return result.operations;
}
function invalid(input, items, pattern) {
  const result = run(input, items);
  assert.equal(result.token, null);
  assert.match(result.errors.map((e) => e.message).join(' '), pattern);
}

test('sparse Unicode combinations preserve string identifiers and axis order', () => {
  const ops = valid([rows[0], { ...rows[1], attributes: [...rows[1].attributes].reverse() }]);
  assert.equal(ops.length, 2);
  assert.equal(ops[1].patch.variant_value, 'Rouge / M / قطن');
  assert.equal(ops[0].patch.barcode_id, '000001');
  assert.equal(ops[0].patch.sku_id, '0001');
  assert.equal(ops[1].patch.variant_attributes.length, 3);
});
test('create retries skip existing members even after intervening sales', () => {
  const sold = { ...db[0], available_quantity: 1, selling_price: 7 };
  assert.deepEqual(
    valid(rows, [sold]).map((o) => o.kind),
    ['skip', 'insert'],
  );
  assert.deepEqual(
    valid(rows, [sold, db[1]]).map((o) => o.patch),
    [{}, {}],
  );
  assert.equal(valid([{ ...make('3', 'Black'), action: 'append' }], db)[0].kind, 'insert');
});
test('blank is unchanged, zero explicit, no sibling write, stale quantities blocked', () => {
  const changed = { ...exportRow(db[1], db[0]), stock: '0', selling_price: '0', company_price: '' };
  assert.deepEqual(valid([changed], db)[0].patch, { selling_price: 0, available_quantity: 0 });
  invalid([{ ...changed, current_stock: '' }], db, /current stock/);
  invalid([changed], [db[0], { ...db[1], available_quantity: 3 }], /Stock changed/);
  invalid([changed], [db[0], { ...db[1], selling_price: 13 }], /changed since export/);
  assert.equal(
    valid([changed], [db[0], { ...db[1], selling_price: 0, available_quantity: 0 }])[0].kind,
    'skip',
  );
});
test('preview includes branch, members and input', () => {
  const t = run(rows, db).token;
  assert.notEqual(t, plan(rows, db, 'branch2').token);
  assert.notEqual(t, run(rows, [db[0], { ...db[1], available_quantity: 2 }]).token);
  assert.notEqual(t, run([...rows].reverse(), db).token);
  assert.equal(t, run(rows, [...db].reverse()).token);
});
test('legacy family can append and roundtrip', () => {
  const old = db.map((item) => ({ ...item, variant_attributes: undefined }));
  assert.deepEqual(
    valid(
      old.map((i) => exportRow(i, old[0])),
      old,
    ).map((o) => o.kind),
    ['skip', 'skip'],
  );
  assert.equal(valid([{ ...make('3', 'Black'), action: 'append' }], old)[0].kind, 'insert');
});
test('standalone conversion preserves original and requires explicit identity', () => {
  const original = { _id: '5', itemid: '0001', name: 'Café, 茶' };
  const link = {
    ...rows[0],
    action: 'link',
    item_id: '5',
    barcode: '',
    selling_price: '',
    stock: '',
  };
  assert.deepEqual(
    valid([rows[1], link], [original]).map((o) => o.kind),
    ['insert', 'link'],
  );
  invalid(rows, [original], /standalone/);
  invalid([{ ...link, item_id: '9' }, rows[1]], [original], /disagree/);
});
test('reject duplicate identities, aliases, shared records, malformed numbers and bad groups', () => {
  invalid([rows[0], make('3')], [], /Combination/);
  invalid([rows[0], rows[0]], [], /repeats row 2/);
  invalid([{ ...rows[0], selling_price: '1e9' }, rows[1]], [], /decimal/);
  invalid(rows, [{ itemid: 'z', barcodes: ['000001'] }], /Barcode/);
  invalid(rows, [db[0], db[0]], /Ambiguous/);
  invalid(rows, [{ ...db[0], branch_access: [{}, {}] }], /Shared/);
  invalid([rows[0]], [], /at least two/);
  invalid([{ ...rows[0], action: 'update' }], [], /not found/);
  invalid([{ ...rows[0], action: 'append' }], [], /not found/);
  invalid([rows[0], { ...rows[1], attributes: rows[1].attributes.slice(1) }], [], /attributes/);
});
test('5000 sparse combinations and bounded requests', () => {
  const many = Array.from({ length: 5000 }, (_, i) =>
    make(String(i + 1).padStart(4, '0'), String(i)),
  );
  assert.equal(valid(many).length, 5000);
  assert.throws(() => run([...many, rows[0]]), /5000/);
});
test('protected prices stay unchanged while other fields can change', () => {
  const held = { ...db[0], selling_price_hold_until: new Date(Date.now() + 60000) };
  const row = exportRow(held, held);
  invalid([{ ...row, selling_price: '70' }], [held], /kept for a set period/);
  assert.deepEqual(valid([{ ...row, mrp_price: '80' }], [held])[0].patch, { mrp_price: 80 });
});

test('CSV roundtrip keeps custom axes, literal identifiers and unrelated families separate', () => {
  const fs = require('node:fs');
  const source = fs.readFileSync(
    require.resolve('../frontend/static/script/js/modules/js/linked-variants.js'),
    'utf8',
  );
  const codec = Function(
    'window',
    source.replace('P.linkedVariants = { open };', 'P.linkedVariants = { matrix, csv, mapped };') +
      ';return window.PosnicPro.linkedVariants;',
  )({ PosnicPro: {} });
  const core = fs.readFileSync(
    require.resolve('../frontend/static/script/js/core/PosnicPro.js'),
    'utf8',
  );
  const start = core.indexOf('parseImportCsv: function (input)');
  const parse = Function(
    'return ({' +
      core.slice(start, core.indexOf('    importTableFile:', start)) +
      '}).parseImportCsv',
  )();
  const items = [
    ...db,
    {
      ...db[0],
      _id: '3',
      itemid: '+00034',
      barcode_id: '@012',
      variant_axis: 'TAILLE / Material',
      variant_value: 'Fine / Satin',
      variant_group_id: 'b',
      variant_attributes: undefined,
    },
  ];
  const table = codec.matrix(
    items.map((item) => exportRow(item, item === items[2] ? item : items[0])),
  );
  const doc = codec.csv(table);
  assert.ok(!doc.includes('"+00034"'));
  const [header, ...records] = parse(doc);
  const separated = parse('sku,name\n,\n1,"two\nlines"\n\n2,three');
  assert.deepEqual(
    separated.map((r) => r.sourceRecord),
    [1, 3, 5],
  );
  assert.equal(JSON.stringify(separated[2]), '["2","three"]');
  const mapping = header.map((h) =>
    h.startsWith('attr:') ? { field: 'attribute', axis: h.slice(5) } : { field: h },
  );
  assert.deepEqual(
    valid(codec.mapped(records, mapping), items).map((o) => o.kind),
    ['skip', 'skip', 'skip'],
  );
});

test('subitems require confirmed child identities, active categories, weight units and costs', () => {
  const cats = new Map([['tea', { name: 'Tea', _id: 'c1' }]]);
  const batch = rows.map((r) => ({
    ...r,
    subitems: true,
    category: ' tea ',
    sale_mode: 'Fraction',
    unit: 'KG',
    company_price: '0',
  }));
  const check = (change, pattern) => {
    const result = plan([{ ...batch[0], ...change }, batch[1]], [], 'shop', cats);
    assert.equal(result.token, null);
    assert.match(result.errors[0].message, pattern);
    assert.equal(result.errors[0].row, 2);
    if (change.group_sku !== '') assert.equal(result.errors.length, 1);
  };
  check({ sku: '' }, /SubItem_SKU/);
  check({ group_sku: '' }, /group_sku/);
  check({ category: 'Other' }, /unique active/);
  check({ unit: '' }, /weight unit/);
  check({ company_price: ' ' }, /confirmed cost/);
  check({ sale_mode: 'Unit' }, /qty/);
  check({ action: 'update' }, /export/);
  const result = plan(batch, [], 'shop', cats);
  assert.ok(result.token);
  assert.notEqual(
    result.token,
    plan(batch, [], 'shop', new Map([['tea', { name: 'Tea', _id: 'c2' }]])).token,
  );
  for (const { patch } of result.operations) {
    assert.equal(patch.category_id, 'c1');
    assert.equal(patch.category_name, 'Tea');
    assert.equal(patch.unit, 'kg');
    assert.equal(patch.item_weight_machine_based, true);
    assert.equal(patch.company_price, 0);
  }
  const counted = batch.map((r) => ({ ...r, sale_mode: 'Unit', unit: '' }));
  assert.equal(plan(counted, [], 'shop', cats).operations[0].patch.unit, 'qty');
  assert.equal(plan([batch[0], counted[1]], [], 'shop', cats).token, null);
  invalid([{ ...rows[0], cost_column: true, company_price: '' }, rows[1]], [], /confirmed cost/);
});
