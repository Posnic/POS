'use strict';
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
const Base = require('../../../src/models/base.model');
let service;
const logs = require('../../../src/repositories/stock-log.repository');
const { runWithRequestContext } = require('../../../src/utils/request-context');
const submission = require('../../../src/services/desktop-submission');
const { buildBillPayload } = require('../../../src/helpers/bill-payload');
jest.mock('../../../src/sync/outbox', () => ({ enqueue: jest.fn(), enqueueInventory: jest.fn() }));
jest.mock('../../../src/sync/nudge', () => ({ nudgeSyncAgent: jest.fn() }));
let server, db;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('checkout-stock'));
  db = mongoose.connection.db;
  Base.database = db;
  Base.mongoClient = mongoose.connection.getClient();
  Base._connectedUri = null;
  service = require('../../../src/services/sale.service');
  jest.spyOn(Base, 'getDb').mockResolvedValue(db);
}, 60000);
afterAll(async () => {
  jest.restoreAllMocks();
  await mongoose.disconnect();
  await server?.stop();
});
test.each([0, 1, 2])(
  'a repeated SKU checkout survives retry after %i audit rows',
  async (cut) => {
    const branch = new ObjectId(),
      license = new ObjectId(),
      user = new ObjectId(),
      item = new ObjectId();
    Base.currentBranch = branch;
    Base.license = license;
    Base.loggedUser = user;
    const shop = {
      _id: branch,
      license,
      name: 'Training',
      currencyCode: 'INR',
      sales_prefix: 'S',
      stock_management: true,
    };
    await db.collection('branches').insertOne(shop);
    const products = db.collection('items'),
      sales = db.collection('sales'),
      history = db.collection('stocklogs');
    await products.insertOne({
      _id: item,
      license,
      branch_id: branch,
      name: 'Training',
      itemid: 'SAME',
      selling_price: 100,
      track_inventory: true,
      negative_stock: false,
      available_quantity: 3,
      tax: 0,
    });
    const line = (qty, price, amount, percent) => ({
      item_id: String(item),
      item_quantity: String(qty),
      item_price_total: String(price),
      sale_inline_item_price: String(price),
      sale_inline_discount_value: String(amount),
      sale_inline_discount_pervalue: String(percent),
    });
    const payload = {
      sales_total: '210',
      payment_mode: 'Cash',
      multi_payment: { Cash: 210 },
      idempotencyKey: 'repeat-product-request',
      items: [line(1, 100, 10, 0), line(2, 80, 0, 25)],
    };
    const context = {
      branchId: String(branch),
      licenseId: String(license),
      userId: String(user),
      userName: 'Tester',
      salesPrefix: 'S',
      stockManagement: true,
      branchSettings: shop,
      allowCounterPriceOverride: true,
      counterCheckout: true,
    };
    const submit = () =>
      runWithRequestContext({ loggedUser: String(user), currentBranch: branch, license }, () =>
        service.processSale(structuredClone(payload), '', 'Add', context)
      );
    const original = logs.prototype.createStockLog;
    let calls = 0;
    const writer = jest.spyOn(logs.prototype, 'createStockLog').mockImplementation(function (
      ...args
    ) {
      if (calls++ >= cut) return Promise.resolve({ status: false, message: 'interrupted' });
      return original.apply(this, args);
    });
    let first;
    try {
      first = await submit();
    } finally {
      writer.mockRestore();
    }
    if (!first.status) throw Error(first.message);
    const filter = { license, branch_id: branch };
    const saved = await sales.findOne(filter);
    expect(saved).toMatchObject({
      sales_sub_total: 260,
      discount: 50,
      sales_total: 210,
      payment_status: 'Paid',
    });
    expect(
      saved.items.map((i) => [
        i.item_price,
        i.item_quantity,
        i.item_discount,
        i.item_discount_percentage,
        i.total_amount,
      ])
    ).toEqual([
      [100, 1, 10, 0, 90],
      [80, 2, 0, 25, 120],
    ]);
    expect(buildBillPayload(saved, shop)).toMatchObject({ total: 210, discount: 50 });
    expect((await products.findOne({ _id: item })).available_quantity).toBe(0);
    const read = () => history.find(filter).sort({ _id: 1 }).toArray();
    const journal = db.collection('_local_checkout_stock_audit');
    expect(await journal.countDocuments(filter)).toBe(cut === 2 ? 0 : 1);
    expect(saved).not.toHaveProperty('checkout_stock_audit');
    const before = await read();
    expect(before).toHaveLength(cut);
    const different = { ...payload, items: [payload.items[0], line(2, 76, 0, 25)] };
    await expect(
      submission.lookup(db, { branchId: branch, license }, String(user), different)
    ).rejects.toMatchObject({ status: 409 });
    expect(
      await submission.lookup(db, { branchId: branch, license }, String(new ObjectId()), payload)
    ).toBeNull();
    expect(
      await submission.lookup(db, { branchId: new ObjectId(), license }, String(user), payload)
    ).toBeNull();
    expect(
      await submission.lookup(
        db,
        { branchId: branch, license: new ObjectId() },
        String(user),
        payload
      )
    ).toBeNull();
    expect(await read()).toEqual(before);
    // A later restock must not replace the original opening balance.
    await products.updateOne(
      { _id: item },
      { $set: { available_quantity: 11, selling_price: 121 } }
    );
    const results = await Promise.all([submit(), submit()]);
    for (const answer of results) {
      expect(answer.data.duplicate).toBe(true);
      expect(String(answer.data._id)).toBe(String(saved._id));
    }
    const after = await read();
    expect(
      after.map((row) => [
        row.item_quantity,
        row.opening_balance,
        row.closing_balance,
        row.reference,
      ])
    ).toEqual([
      [1, 3, 2, saved.sales_id],
      [2, 2, 0, saved.sales_id],
    ]);
    expect(after.slice(0, cut)).toEqual(before);
    expect((await products.findOne({ _id: item })).available_quantity).toBe(11);
    expect(await sales.countDocuments(filter)).toBe(1);
    expect(await journal.countDocuments(filter)).toBe(0);
    expect(await sales.findOne(filter)).toEqual(saved);
    await submit();
    expect(await read()).toEqual(after);
  },
  30000
);

test('an occupied audit ID leaves the original entry intact and the journal pending', async () => {
  const audit = require('../../../src/services/checkout-stock-audit');
  const sale = {
    _id: new ObjectId(),
    branch_id: new ObjectId(),
    license: new ObjectId(),
    created_by_id: new ObjectId(),
    sales_id: 'S-23',
    date: new Date(),
    idempotency_key: 'receipt',
    submission_payload_hash: 'original',
  };
  const row = { _id: new ObjectId(), product: new ObjectId(), quantity: 1, opening: 4, closing: 3 };
  const occupied = { _id: row._id, license: new ObjectId(), reference: 'another receipt' };
  const history = db.collection('stocklogs');
  const journal = db.collection('_local_checkout_stock_audit');
  await history.insertOne({ ...occupied });
  await audit.stage(db, sale, [row]);
  await audit.publish(db, sale);
  expect(await history.findOne({ _id: row._id })).toEqual(occupied);
  expect(await journal.findOne({ _id: sale._id })).toBeTruthy();
  await audit.discard(db, sale);
  expect(await journal.findOne({ _id: sale._id })).toBeNull();
});
