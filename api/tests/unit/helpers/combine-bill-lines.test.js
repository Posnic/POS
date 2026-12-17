'use strict';
const combine = require('../../../src/helpers/combine-bill-lines');
const Money = require('../../../src/utils/currency');
const { itemLines, buildBillPayload } = require('../../../src/helpers/bill-payload');
const policy = Money.policy({ currency: '₹' });
const source = (quantity) => ({
  item_id: 'phulka',
  item_name: 'Phulka',
  item_quantity: quantity,
  item_base_price: 25,
  tax_type: 'exclusive',
  tax: 5,
  item_discount: 0,
});

test('6 + 1 + 1 kitchen rounds display as eight without modifying the saved lines', () => {
  const items = [source(6), source(1), source(1)];
  items.forEach((item, index) => {
    item._id = 'line-' + index;
    item.kot_round_id = index;
    item.item_tax = item.item_quantity * 1.25;
  });
  const before = JSON.stringify(items);
  const rows = itemLines({ items }, {});
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ name: 'Phulka', qty: '8', amount: 200 });
  expect(JSON.stringify(items)).toBe(before);
});

test('a later kitchen addition combines with the original on the customer receipt', () => {
  const first = {
    ...source(1),
    item_id: 'prawn',
    item_name: 'Dynamite Prawn',
    item_base_price: 360,
  };
  const added = { ...first, line_id: 'second-round', item_status: 'Add', return: false };
  const sale = { items: [first, source(1), added] };
  const bill = buildBillPayload(sale, {});
  expect(bill.receiptDocument.receipt_line_rows).toEqual(bill.items);
  expect(bill.items).toHaveLength(2);
  expect(bill.items[0]).toMatchObject({ name: 'Dynamite Prawn', qty: '2', amount: 720 });
  expect(sale.items).toHaveLength(3);
});

test('butter milk ordered again combines despite empty metadata from different writers', () => {
  const first = {
    ...source(1),
    item_id: 'butter-milk',
    item_name: 'Butter milk',
    item_base_price: '40',
  };
  const added = {
    ...first,
    item_base_price: 40,
    item_status: 'Add',
    modifiers: [],
    note: '',
    kitchen_note: '',
    discount: 0,
    sale_inline_item_price: 0,
    sale_inline_discount_value: 0,
    sale_inline_discount_pervalue: 0,
  };
  const sale = { items: [first, added], sales_sub_total: 80, sales_total: 84, tax: 4 };
  const before = JSON.stringify(sale);
  const bill = buildBillPayload(sale, {});
  expect(bill.items).toHaveLength(1);
  expect(bill.items[0]).toMatchObject({ name: 'Butter milk', qty: '2', amount: 80 });
  expect(bill.total).toBe(84);
  expect(JSON.stringify(sale)).toBe(before);
});

test('a real modifier or preparation note still prevents combining with a plain item', () => {
  for (const extra of [
    { modifiers: [{ name: 'Extra salt', price: 5 }] },
    { kitchen_note: 'No salt' },
  ]) {
    expect(itemLines({ items: [source(1), { ...source(1), ...extra }] }, {})).toHaveLength(2);
  }
});

test.each([
  'item_id',
  'item_base_price',
  'tax',
  'tax_type',
  'item_discount',
  'variant_id',
  'modifiers',
  'kitchen_note',
  'guest_id',
  'item_unit',
])('different %s cannot combine', (field) => {
  const items = [
    source(1),
    {
      ...source(1),
      [field]:
        field === 'item_base_price' || field === 'tax' || field === 'item_discount'
          ? 10
          : 'different',
    },
  ];
  expect(itemLines({ items }, {})).toHaveLength(2);
});

test('sum the prepared amounts without recalculating quantity times rate or tax', () => {
  const rows = [
    { name: 'Phulka', qty: '1', rate: '0.33', amount: 0.33 },
    { name: 'Phulka', qty: '1', rate: '0.33', amount: 0.34 },
  ];
  expect(combine([source(1), source(1)], rows, policy)[0]).toMatchObject({
    qty: '2',
    amount: 0.67,
  });
  expect(rows[0].qty).toBe('1');
});

test('items without catalogue identity stay separate and returned rows remain excluded', () => {
  const unknown = { ...source(1), item_id: undefined };
  expect(itemLines({ items: [unknown, unknown] }, {})).toHaveLength(2);
  expect(itemLines({ items: [source(1), { ...source(1), return: true }] }, {})).toHaveLength(1);
});

test('bill totals remain supplied by the sale, not recomputed from grouping', () => {
  const bill = buildBillPayload(
    { items: [source(6), source(1), source(1)], sales_sub_total: 200, sales_total: 210, tax: 10 },
    {}
  );
  expect(bill.items).toHaveLength(1);
  expect(bill.total).toBe(210);
  expect(bill.subTotal).toBe(200);
});

test('guest allocation retains each original line even when customer bill rows combine', () => {
  const { snapshotFrom, billForGuest } = require('../../../src/services/guest-bill.service');
  const sale = {
    _id: 'sale-one',
    items: [source(6), source(1), source(1)],
    sales_sub_total: 200,
    sales_total: 200,
  };
  const snapshot = snapshotFrom([sale], {}, 'T1');
  expect(snapshot.lines).toHaveLength(3);
  expect(snapshot.lines.map((line) => line.quantity)).toEqual([6, 1, 1]);
  const guest = {
    index: 0,
    name: 'Guest',
    totalMinor: snapshot.totalMinor,
    components: { base: 20000 },
    lines: snapshot.lines.map((line) => ({
      ...line,
      weight: 1,
      weightTotal: 1,
      components: Object.fromEntries(line.components.map((part) => [part.key, part.minor])),
    })),
  };
  const bill = billForGuest(snapshot, guest, {}, sale, 'bill-one');
  expect(bill.items).toHaveLength(1);
  expect(bill.items[0]).toMatchObject({ qty: '8', amount: 200 });
  expect(snapshot.lines).toHaveLength(3);
});

test('desktop KOT first order and later qty additions share one printed row', () => {
  const first = { ...source(1), item_name: 'Buttermilk', item_id: 'milk' };
  const extra = {
    ...first,
    item_status: 'Add',
    item_unit: 'qty',
    item_description: '',
    seat: 0,
    modifiers: [],
  };
  const sale = { items: [first, extra], sales_total: 52.5 };
  const bill = buildBillPayload(sale, {});
  expect(bill.receiptDocument.receipt_line_rows).toEqual([
    expect.objectContaining({ qty: '2', amount: 50 }),
  ]);
  expect(sale.items).toHaveLength(2);
  for (const change of [
    { item_description: 'No salt' },
    { seat: 2 },
    { allergies: ['milk'] },
    { spice_level: 3 },
  ])
    expect(itemLines({ items: [extra, { ...extra, ...change }] }, {})).toHaveLength(2);
});
