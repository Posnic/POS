'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');
const { runStockBatch } = require('../src/services/extension-stock-journal');
const { allocateForSale } = require('../src/services/extension-stock-allocations');
let mongo, client, db, BaseModel, mongoose, service;
before(async () => {
  mongo = await MongoMemoryServer.create({
    binary: { systemBinary: process.env.MONGOMS_SYSTEM_BINARY },
  });
  process.env.MONGODB_URI = mongo.getUri('extension_sale');
  client = await MongoClient.connect(process.env.MONGODB_URI);
  db = client.db('extension_sale');
  BaseModel = require('../src/models/base.model');
  BaseModel.database = db;
  BaseModel.mongoClient = client;
  BaseModel._connectedUri = process.env.MONGODB_URI;
  mongoose = require('mongoose');
  await mongoose.connect(process.env.MONGODB_URI);
  service = require('../src/services/sale.service');
});
after(async () => {
  await mongoose?.disconnect();
  if (BaseModel?.mongoClient && BaseModel.mongoClient !== client)
    await BaseModel.mongoClient.close();
  await client?.close();
  await mongo?.stop();
});
test('real core sale records payment and retains movement without deducting adjusted stock again', async () => {
  const scope = { license: new ObjectId(), branchId: new ObjectId(), actorId: new ObjectId() };
  BaseModel.license = scope.license;
  BaseModel.currentBranch = scope.branchId;
  BaseModel.loggedUser = scope.actorId;
  const branch = {
    _id: scope.branchId,
    license: scope.license,
    branch_name: 'Test shop',
    currency: 'GBP',
    currency_text: 'GBP',
    time_zone: 'Europe/London',
    roundOff: false,
    stock_management: true,
  };
  await db.collection('branches').insertOne(branch);
  const item = {
    _id: new ObjectId(),
    license: scope.license,
    branch_id: scope.branchId,
    branch_access: [{ branch_id: scope.branchId }],
    name: 'Candle',
    item_name: 'Candle',
    itemid: 'CANDLE',
    selling_price: 1,
    company_price: 0.5,
    tax: 0,
    available_quantity: 3,
    track_inventory: true,
    item_status: 'regular',
    negative_stock: false,
  };
  await db.collection('items').insertOne(item);
  const result = await runStockBatch(db, scope, {
    extensionId: 'posnic.example',
    operationId: 'sale-stock-operation-001',
    lines: [{ itemId: String(item._id), quantityMilli: 3000 }],
  });
  const stockGrant = await allocateForSale(db, scope, {
    extensionId: 'posnic.example',
    stockOperationId: result.operationId,
    saleId: new ObjectId(),
    lines: [{ itemId: String(item._id), quantityMilli: 1000 }],
  });
  const context = {
    licenseId: String(scope.license),
    branchId: String(scope.branchId),
    userId: String(scope.actorId),
    userName: 'Manager',
    branchName: 'Test shop',
    salesPrefix: 'INV',
    stockManagement: true,
    roundOff: false,
    branchSettings: branch,
  };
  const payload = {
    sales_total: 1,
    payment_mode: 'Cash',
    sale_process: 'add',
    items: [{ item_id: String(item._id), item_quantity: 1 }],
  };
  const saved = await service.processSale(structuredClone(payload), '', 'Add', context, {
    stockGrant,
  });
  assert.equal(saved.status, true, JSON.stringify(saved));
  const sale = await db.collection('sales').findOne({ _id: new ObjectId(String(saved.data._id)) });
  assert.equal(sale.extension_stock_operation, result.operationId);
  assert.equal(Number(sale.sales_total), 1);
  assert.equal(sale.payment_mode, 'Cash');
  assert.equal(sale.tax_currency, 'GBP');
  assert.equal(sale.tax_timezone, branch.time_zone);
  assert.equal((await db.collection('items').findOne({ _id: item._id })).available_quantity, 0);
  const duplicate = await service.processSale(structuredClone(payload), '', 'Add', context, {
    stockGrant,
  });
  assert.equal(duplicate.status, true, JSON.stringify(duplicate));
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 1);
  const edited = await require('../src/utils/request-context').runWithRequestContext(
    { license: scope.license, currentBranch: scope.branchId, loggedUser: scope.actorId },
    () => service.processSale(structuredClone(payload), String(sale._id), 'Edit', context)
  );
  assert.equal(edited.status, false);
  assert.match(edited.message, /normal return process for an allocated sale/);
  assert.equal((await db.collection('items').findOne({ _id: item._id })).available_quantity, 0);
  const forged = await service.processSale(structuredClone(payload), '', 'Add', context, {
    stockGrant: {},
  });
  assert.equal(forged.status, false);
  const normal = await service.processSale(
    { ...structuredClone(payload), skipStock: true, extension_stock_operation: result.operationId },
    '',
    'Add',
    context
  );
  assert.equal(normal.status, false);
  assert.equal(await db.collection('sales').countDocuments({ license: scope.license }), 1);
  // A paid allocated sale uses the ordinary return screen. Returning it must
  // restore only its sold quantity; the remaining adjustment is independent.
  const repository = require('../src/repositories/sale.repository');
  const refundPayload = {
    sales_id: String(sale._id),
    items: [],
    items_return: sale.items,
    extra_discount: 0,
    extra_discount_type: 'percent',
    round_off_check: false,
    print: false,
  };
  const refunded = await repository.returnSalesOrder(structuredClone(refundPayload));
  assert.equal(refunded.status, true, JSON.stringify(refunded));
  assert.equal((await db.collection('items').findOne({ _id: item._id })).available_quantity, 1);
  const again = await repository.returnSalesOrder(structuredClone(refundPayload));
  assert.equal(again.status, false, JSON.stringify(again));
  assert.equal((await db.collection('items').findOne({ _id: item._id })).available_quantity, 1);
  const { returnStock, clearStockBasket } = require('../src/services/extension-stock-lifecycle');
  const remainingReturn = {
    extensionId: 'posnic.example', stockOperationId: result.operationId,
    operationId: 'return-unsold-after-refund-001',
    lines: [{ itemId: String(item._id), quantityMilli: 2000 }],
  };
  await returnStock(db, scope, remainingReturn);
  await returnStock(db, scope, remainingReturn);
  assert.equal((await db.collection('items').findOne({ _id: item._id })).available_quantity, 3);
  await assert.rejects(returnStock(db, scope, {
    ...remainingReturn, operationId: 'return-sold-again-after-refund-001',
    lines: [{ itemId: String(item._id), quantityMilli: 1000 }],
  }), { code: 'stock_return_exhausted' });
  await clearStockBasket(db, scope, {
    extensionId: 'posnic.example', stockOperationId: result.operationId,
    operationId: 'clear-refunded-basket-operation-001',
  });
  const afterRefund = await db.collection('sales').findOne({ _id: sale._id });
  assert.equal(afterRefund.sale_process, 'FullReturn');
  // Allocated sales follow the same reporting rules as ordinary invoices.
  // Neither a repeated refund nor returning unsold units can rewrite the basis.
  const original = afterRefund.original_tax_snapshot;
  assert.equal(String(original._id), String(sale._id));
  assert.equal(Number(original.sales_total), 1);
  assert.equal(original.items.length, 1);
  assert.equal(String(original.items[0].item_id), String(item._id));
  assert.equal(Number(original.items[0].item_quantity), 1);
  assert.equal(afterRefund.tax_currency, sale.tax_currency);
  assert.equal(afterRefund.tax_timezone, sale.tax_timezone);
  assert.equal(Number(afterRefund.items_return_total), 1);
  assert.equal(afterRefund.extension_stock_operation, result.operationId);
  assert.equal((await db.collection('items').findOne({ _id: item._id })).available_quantity, 3);
});
