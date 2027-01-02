'use strict';
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const { ObjectId } = require('mongodb');
const Base = require('../../../src/models/base.model');
let service;
const { runWithRequestContext } = require('../../../src/utils/request-context');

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
test.each(['invoice', 'stock', 'history', 'both lines'])(
  'recover a recorded refund after interruption at %s',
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

    expect((await submit()).status).toBe(true);
    const saved = await sales.findOne({ license, branch_id: branch });
    const both = cut === 'both lines';
    const data = {
      sales_id: String(saved._id),
      items: both ? [] : [saved.items[0], { ...saved.items[1], item_quantity: 1 }],
      items_return: both ? saved.items : [{ ...saved.items[1], item_quantity: 1 }],
      expected_return_count: 0,
      print: false,
    };
    const send = (body = data, who = user, preview = false) =>
      runWithRequestContext({ loggedUser: String(who), currentBranch: branch, license }, () =>
        service.returnSalesOrder(JSON.parse(JSON.stringify(body)), { preview })
      );
    const read = () => sales.findOne({ _id: saved._id });
    const quantity = async () => (await products.findOne({ _id: item })).available_quantity;
    const proto = Object.getPrototypeOf(products);
    const update = proto.updateOne;
    const fault = jest.spyOn(proto, 'updateOne').mockImplementation(async function (...args) {
      if (this.collectionName === 'items' && args[1].$set?.last_return_stock_id) {
        if (cut === 'invoice' || (both && args[1].$set.available_quantity === 3))
          throw Error('stock interrupted');
        if (cut === 'stock') {
          await update.apply(this, args);
          throw Error('lost inventory acknowledgement');
        }
      }
      if (cut === 'history' && args[1].$unset?.refund_reconciliation_pending)
        throw Error('settlement interrupted');
      return update.apply(this, args);
    });
    try {
      expect((await send()).statusCode).toBe(409);
    } finally {
      fault.mockRestore();
    }
    const pending = await read();
    expect(pending.return_refund_transactions.map((t) => t.amount)).toEqual([both ? 210 : 60]);
    expect(pending.refund_reconciliation_pending).toBeTruthy();
    const before = await quantity();
    expect(before).toBe(cut === 'invoice' ? 0 : 1);
    await send({ ...data, reason: 'different request' });
    await send(data, new ObjectId());
    await send(data, user, true);
    expect(await quantity()).toBe(before);
    expect(await read()).toEqual(pending);
    await Promise.all([send(), send()]);
    const done = await read();
    expect(done.refund_reconciliation_pending).toBeUndefined();
    expect(done.return_refund_transactions).toEqual(pending.return_refund_transactions);
    expect(done.items_total).toBe(both ? 0 : 150);
    expect(await quantity()).toBe(both ? 3 : 1);
    expect((await send()).statusCode).toBe(409);
    expect(await read()).toEqual(done);
    expect(await quantity()).toBe(both ? 3 : 1);
    expect(await history.countDocuments({ license, process: 'Return Sale' })).toBe(both ? 2 : 1);
    expect(await db.collection('_local_return_stock').countDocuments({ license })).toBe(0);
  }
);
