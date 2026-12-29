'use strict';
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const repo = require('../../../src/repositories/sale.repository');
const BaseModel = require('../../../src/models/base.model');
let mem, db;
const branch = new mongoose.Types.ObjectId();
const license = new mongoose.Types.ObjectId();
let product, order;
beforeAll(async () => {
  mem = await MongoMemoryServer.create();
  await mongoose.connect(mem.getUri());
  db = mongoose.connection.db;
}, 60000);
afterAll(async () => {
  await mongoose.disconnect();
  await mem.stop();
});
beforeEach(async () => {
  jest.spyOn(BaseModel, 'getDb').mockResolvedValue(db);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  for (const collection of ['branches', 'items', 'sales'])
    await db.collection(collection).deleteMany({});
  await db.collection('branches').insertOne({ _id: branch, license });
  product = {
    _id: new mongoose.Types.ObjectId(),
    branch_id: branch,
    license,
    name: 'Paratha',
    selling_price: 45,
    tax: 5,
    tax_type: 'exclusive',
  };
  await db.collection('items').insertOne(product);
  order = {
    _id: new mongoose.Types.ObjectId(),
    branch_id: branch,
    license,
    sale_process: 'KOT',
    payment_status: 'Unpaid',
    items: [],
    changes: [],
    updated_date: new Date(),
  };
  await db.collection('sales').insertOne(order);
});
afterEach(() => jest.restoreAllMocks());
const save = (items, type = null, discount = null) =>
  repo.updateOrderModel(
    String(order._id),
    items,
    99999,
    'modified',
    type,
    discount,
    null,
    undefined,
    undefined,
    undefined
  );
const line = (price, qty = 2) => ({ product_id: String(product._id), price, quantity: qty });
const stored = () => db.collection('sales').findOne({ _id: order._id });

test.each([
  ['price', 10],
  ['fixed', 10],
  ['amount', 10],
  ['percent', 9],
  ['percentage', 9],
])(
  'an order edit applies the saved %s discount to the authoritative subtotal',
  async (type, amount) => {
    expect(await save([line(45)], type, 10)).toMatchObject({ status: true });
    expect(await stored()).toMatchObject({
      extra_discount_type: type,
      extra_discount: 10,
      sale_extra_discount: amount,
      tax: 4.5,
      sales_total: 94.5 - amount,
    });
  }
);

test('the production double-tax submission is rejected without changing the order', async () => {
  expect(await save([line(47.25)])).toMatchObject({
    status: false,
    data: { state: 'item_price_mismatch' },
  });
  expect(await stored()).toEqual(order);
});
test('request-owned variable flags and pricing snapshots cannot authorize an override', async () => {
  expect(
    (await save([{ ...line(100), open_price: true, pricing: { version: 1, selling_price: 100 } }]))
      .status
  ).toBe(false);
  expect(await stored()).toEqual(order);
});
test('new fixed items get one tax calculation and authoritative totals', async () => {
  expect(await save([line(45)])).toMatchObject({ status: true });
  expect(await stored()).toMatchObject({
    sales_sub_total: 90,
    tax: 4.5,
    sales_total: 94.5,
    items: [
      expect.objectContaining({
        unit_price: 45,
        total: 94.5,
        pricing: expect.objectContaining({ source: 'catalogue' }),
      }),
    ],
  });
});
test('a bad second line cannot partially add the first', async () => {
  expect(
    (
      await save([
        { ...line(45), line_id: 'first' },
        { ...line(47.25), line_id: 'second' },
      ])
    ).status
  ).toBe(false);
  expect(await stored()).toEqual(order);
});
test('existing snapshots preserve agreed tax and price but reject a submitted override', async () => {
  expect((await save([line(45)])).status).toBe(true);
  await db
    .collection('items')
    .updateOne({ _id: product._id }, { $set: { selling_price: 60, tax: 18 } });
  expect((await save([line(45, 3)])).status).toBe(true);
  expect(await stored()).toMatchObject({
    sales_sub_total: 135,
    subtotal: 135,
    items_subtotal: 135,
    tax: 6.75,
    sales_total: 141.75,
    total: 141.75,
    items_total: 141.75,
  });
  const before = await stored();
  expect((await save([line(60, 3)])).status).toBe(false);
  expect(await stored()).toEqual(before);
});
test('inclusive new and existing lines never accumulate tax', async () => {
  await db
    .collection('items')
    .updateOne({ _id: product._id }, { $set: { selling_price: 30, tax_type: 'inclusive' } });
  expect((await save([line(30)])).status).toBe(true);
  expect(await stored()).toMatchObject({ sales_total: 60, tax: 2.86 });
  const current = (await stored()).items[0];
  expect((await save([{ ...current, price: current.unit_price, quantity: 3 }])).status).toBe(true);
  expect(await stored()).toMatchObject({ sales_total: 90, total: 90, items_total: 90, tax: 4.29 });
});
test('a legacy inflated line cannot silently acquire a validated snapshot', async () => {
  await db.collection('sales').updateOne(
    { _id: order._id },
    {
      $set: {
        items: [{ item_id: product._id, item_quantity: 2, item_price: 47.25, unit_price: 47.25 }],
      },
    }
  );
  expect((await save([line(47.25)])).status).toBe(false);
  expect((await stored()).items[0].pricing).toBeUndefined();
});
test('variable and quick-item prices are accepted only from catalogue-marked products', async () => {
  for (const mode of [{ open_price: true }, { item_status: 'instant' }]) {
    await db.collection('items').updateOne({ _id: product._id }, { $set: mode });
    await db
      .collection('sales')
      .updateOne({ _id: order._id }, { $set: { items: [], changes: [] } });
    expect((await save([line(100, 1)])).status).toBe(true);
    expect(await stored()).toMatchObject({ sales_total: 105 });
  }
});

test('desktop additional rounds retain inclusive selling prices without repricing existing dishes', async () => {
  await db
    .collection('items')
    .updateOne(
      { _id: product._id },
      { $set: { selling_price: 399, tax: 0.25, tax_type: 'inclusive' } }
    );
  expect((await save([{ ...line(399, 1), line_id: 'first' }])).status).toBe(true);
  const current = (await stored()).items[0];
  expect(current.unit_price).toBe(398);
  expect(
    (
      await save([
        { ...current, price: 399, quantity: 1 },
        { ...line(399, 1), line_id: 'additional' },
      ])
    ).status
  ).toBe(true);
  expect((await stored()).sales_total).toBe(798);
  const before = await stored();
  expect((await save(before.items.map((i) => ({ ...i, price: 397, quantity: 1 })))).status).toBe(
    false
  );
  expect(await stored()).toEqual(before);
});

const saveCharges = (charges) =>
  repo.updateOrderModel(
    String(order._id),
    [line(45)],
    0,
    'modified',
    null,
    null,
    null,
    undefined,
    undefined,
    undefined,
    { charges }
  );
test('named charges are saved, included in totals and retained by later item edits', async () => {
  expect((await saveCharges([{ name: 'Parcel', amount: 10, taxed: false }])).status).toBe(true);
  expect(await stored()).toMatchObject({
    sales_total: 104.5,
    tax: 4.5,
    charges: [{ name: 'Parcel', amount: 10 }],
  });
  expect((await save([line(45, 3)])).status).toBe(true);
  expect(await stored()).toMatchObject({
    sales_total: 151.75,
    tax: 6.75,
    charges: [{ name: 'Parcel', amount: 10 }],
  });
  expect((await saveCharges([])).status).toBe(true);
  expect(await stored()).toMatchObject({ sales_total: 94.5, charges: [] });
});
test('charge tax uses the configured default and rejects forged tax without saving', async () => {
  const tax = new mongoose.Types.ObjectId();
  await db.collection('branches').updateOne({ _id: branch }, { $set: { default_tax: tax } });
  await db
    .collection('grouptax')
    .insertOne({ _id: tax, branch_id: branch, license, name: 'GST', rate: 5 });
  expect(
    (await saveCharges([{ name: 'Service', amount: 10, taxed: true, tax_amount: 0 }])).status
  ).toBe(false);
  expect(await stored()).toEqual(order);
  expect(
    (await saveCharges([{ name: 'Service', amount: 10, taxed: true, tax_amount: 0.5 }])).status
  ).toBe(true);
  expect(await stored()).toMatchObject({
    sales_total: 105,
    tax: 5,
    charges: [{ tax_name: 'GST', tax_amount: 0.5 }],
  });
});
test('invalid charges do not mutate an order and outlet charges cannot be removed', async () => {
  expect((await saveCharges([{ name: 'Parcel', amount: -10 }])).status).toBe(false);
  expect(await stored()).toEqual(order);
  await db
    .collection('sales')
    .updateOne(
      { _id: order._id },
      { $set: { charges: [{ name: 'Outlet', amount: 5, tax_amount: 0, source: 'outlet' }] } }
    );
  expect((await saveCharges([])).status).toBe(true);
  expect(await stored()).toMatchObject({
    sales_total: 99.5,
    charges: [{ name: 'Outlet', amount: 5, source: 'outlet' }],
  });
});

test('branch rounding is applied once after restaurant tax and recalculated after edits', async () => {
  await db.collection('branches').updateOne({ _id: branch }, { $set: { roundOff: true } });
  expect((await save([line(45)])).status).toBe(true);
  let sale = await stored();
  expect(sale.sales_total).toBe(95);
  expect(sale.round_off).toBe(0.5);
  expect(sale.sales_round_off).toBe(0.5);
  expect((await save([line(45, 1)])).status).toBe(true);
  sale = await stored();
  expect(sale.sales_total).toBe(47);
  expect(sale.round_off).toBe(-0.25);
  await db.collection('branches').updateOne({ _id: branch }, { $set: { roundOff: false } });
  expect((await save([line(45, 1)])).status).toBe(true);
  sale = await stored();
  expect(sale.sales_total).toBe(47.25);
  expect(sale.round_off).toBe(0);
});

test('staff additions accept stale menu quotes and keep server totals authoritative', async () => {
  await db.collection('sales').updateOne({ _id: order._id }, { $set: { channel: 'tableside' } });
  expect(await save([line(47.25)])).toMatchObject({ status: true });
  expect(await stored()).toMatchObject({ sales_sub_total: 90, tax: 4.5, sales_total: 94.5 });
});

test('staff amendments retain the agreed stored price despite a stale incoming quote', async () => {
  await db.collection('sales').updateOne({ _id: order._id }, { $set: { channel: 'tableside' } });
  expect((await save([line(45)])).status).toBe(true);
  await db.collection('items').updateOne({ _id: product._id }, { $set: { selling_price: 80 } });
  const current = (await stored()).items[0];
  expect(await save([{ ...current, price: 999, quantity: 3 }])).toMatchObject({ status: true });
  expect(await stored()).toMatchObject({
    sales_total: 141.75,
    items: [expect.objectContaining({ pricing: expect.objectContaining({ selling_price: 45 }) })],
  });
});

test('an omitted discount follows quantity edits and a charge-only save until explicitly cleared', async () => {
  expect((await save([line(45)], 'percent', 10)).status).toBe(true);
  await db
    .collection('sales')
    .updateOne({ _id: order._id }, { $set: { discount_description: 'delay' } });
  expect(
    (await repo.updateOrderModel(String(order._id), [line(45, 3)], 0, 'modified')).status
  ).toBe(true);
  expect(await stored()).toMatchObject({
    extra_discount: 10,
    extra_discount_type: 'percent',
    discount_description: 'delay',
    sale_extra_discount: 13.5,
    sales_total: 128.25,
  });
  expect((await saveCharges([{ name: 'Delivery', amount: 10, taxed: false }])).status).toBe(true);
  expect(await stored()).toMatchObject({ sale_extra_discount: 9, sales_total: 95.5 });
  expect((await save([line(45)], 'amount', 0)).status).toBe(true);
  expect(await stored()).toMatchObject({
    extra_discount: 0,
    sale_extra_discount: 0,
    sales_total: 104.5,
  });
});

test('a fixed discount cannot consume the delivery charge when the order shrinks', async () => {
  expect((await save([line(45)], 'price', 50)).status).toBe(true);
  expect((await saveCharges([{ name: 'Delivery', amount: 10, taxed: false }])).status).toBe(true);
  expect((await save([line(45, 1)])).status).toBe(true);
  expect(await stored()).toMatchObject({
    extra_discount: 50,
    sale_extra_discount: 47.25,
    sales_total: 10,
  });
});

test('legacy fixed savings with only a saved applied amount survive a partial edit', async () => {
  await db.collection('sales').updateOne({ _id: order._id }, { $set: { sale_extra_discount: 5 } });
  expect((await save([line(45)])).status).toBe(true);
  expect(await stored()).toMatchObject({ sale_extra_discount: 5, sales_total: 89.5 });
});

test('a second discount edit after authorization cannot be overwritten by an older item save', async () => {
  const policy = {
    branchId: branch,
    license,
    expectedItems: order.items,
    expectedChanges: [],
    expectedDiscount: require('../../../src/services/order-discount').snapshot(order),
  };
  await db.collection('sales').updateOne(
    { _id: order._id },
    {
      $set: {
        extra_discount_type: 'percent',
        extra_discount: 12,
        discount_description: 'loyalty',
      },
    }
  );
  const newer = await stored();
  const result = await repo.updateOrderModel(
    String(order._id),
    [line(45)],
    0,
    'modified',
    'amount',
    0,
    '',
    null,
    null,
    null,
    { editPolicy: policy }
  );
  expect(result).toMatchObject({ status: false, message: 'order_changed' });
  expect(await stored()).toEqual(newer);
});
