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
test.each([
  [1, 0, 1],
  [0, 1, 1],
])(
  'refund a repeated SKU starting at line %i and reject a stale replay',
  async (first, second, third) => {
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

    if (first === 0)
      payload.items.forEach((line, i) => {
        line.line_id = 'tier-' + i;
      });
    // A second cashier may return a whole line before the originating
    // till retries an interrupted history write.
    const logs = require('../../../src/repositories/stock-log.repository');
    const interrupted =
      first === 0
        ? jest.spyOn(logs.prototype, 'createStockLog').mockResolvedValueOnce({ status: false })
        : null;
    let result;
    try {
      result = await submit();
    } finally {
      interrupted?.mockRestore();
    }
    expect(result.status).toBe(true);
    const filter = { license, branch_id: branch };
    const receipt = await sales.findOne(filter);
    const ids = receipt.items.map((row) => row.line_id);
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(2);
    if (first === 0) expect(ids).toEqual(['tier-0', 'tier-1']);
    if (first !== 0) expect((await submit()).data.duplicate).toBe(true);
    else expect(await history.countDocuments(filter)).toBe(0);
    const balance = async () => (await products.findOne({ _id: item })).available_quantity;
    expect(await balance()).toBe(0);
    const paid = [];
    const remaining = [1, 2];
    const post = (body, preview = false) =>
      runWithRequestContext({ loggedUser: String(user), currentBranch: branch, license }, () =>
        service.returnSalesOrder(structuredClone(body), { preview })
      );
    const lines = JSON.parse(JSON.stringify(receipt.items));
    for (const i of [first, second, third]) {
      const amount = i === 0 ? 90 : 60;
      remaining[i]--;
      const body = {
        sales_id: String(receipt._id),
        expected_return_count: paid.length,
        items_return: [{ ...lines[i], item_quantity: 1 }],
        items: lines
          .map((line, j) => ({ ...line, item_quantity: remaining[j] }))
          .filter((line) => line.item_quantity > 0),
        print: false,
        round_off_check: false,
      };
      expect((await post(body, true)).data.return_amount).toBe(amount);
      expect(await balance()).toBe(paid.length);
      expect((await post(body)).status).toBe(true);
      paid.push(amount);
      const saved = await sales.findOne(filter);
      expect(saved.return_refund_transactions.map((entry) => entry.amount)).toEqual(paid);
      expect(saved.items.map((line) => [line.line_id, line.item_quantity])).toEqual(
        body.items.map((line) => [line.line_id, line.item_quantity])
      );
      expect(await post(body)).toMatchObject({ status: false, statusCode: 409 });
      expect(await sales.findOne(filter)).toEqual(saved);
      expect(await balance()).toBe(paid.length);
      if (first === 0 && paid.length === 1) {
        expect((await submit()).data.duplicate).toBe(true);
        expect(await balance()).toBe(1);
        expect(await sales.findOne(filter)).toEqual(saved);
      }
      expect(await history.countDocuments(filter)).toBe(2 + paid.length);
    }
    expect(paid.reduce((sum, value) => sum + value, 0)).toBe(210);
    expect((await sales.findOne(filter)).sale_process).toBe('FullReturn');
  },
  30000
);
