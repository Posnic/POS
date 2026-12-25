'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { MongoClient, ObjectId } = require('mongodb');

test('detail and instant report projections retain branch-scoped receipt currencies across pages', async () => {
  const server = await MongoMemoryServer.create();
  const previousUri = process.env.MONGODB_URI;
  process.env.MONGODB_URI = server.getUri('report_currency');
  const client = new MongoClient(process.env.MONGODB_URI);
  const BaseModel = require('../src/models/base.model');
  try {
    await client.connect();
    BaseModel.database = client.db('report_currency');
    BaseModel.mongoClient = client;
    BaseModel._connectedUri = process.env.MONGODB_URI;
    const service = require('../src/services/sale.service');
    const sales = BaseModel.database.collection('sales');
    const branch = new ObjectId();
    const seed = [
      { currencyCode: 'KWD', currencyDigits: 3, items_total: 2.125 },
      { currency_code: 'JPY', currencyDigits: 0, items_total: 500 },
      { currencyCode: 'EUR', currencyDigits: 2, items_total: 21 },
      { currencyCode: 'USD', currencyDigits: 2, items_total: 19 },
    ];
    await sales.insertMany(
      seed.map((row, i) => ({
        ...row,
        branch_id: i === 3 ? new ObjectId() : branch,
        date: new Date(2026, 0, i + 1),
        updated_date: new Date(2026, 0, i + 1),
        items: [{ item_status: 'instant', total_amount: row.items_total, item_quantity: 1 }],
      }))
    );
    const models = { SaleModel: { aggregate: (stages) => sales.aggregate(stages).toArray() } };
    for (const page of [1, 2, 3]) {
      const args = { match: { branch_id: branch }, page, limit: 1 };
      const detail = await service.getSalesReportsData(args, models);
      const instant = await service.getInstantSalesReportsData(args, models);
      const expected = seed[3 - page];
      assert.ok(detail.list[0].string_date);
      assert.equal(instant.itemsList[0].string_date, detail.list[0].string_date);
      for (const result of [detail, instant]) {
        assert.equal(result.total, 3);
        const rows = result.list || result.itemsList;
        assert.equal(rows.length, 1);
        const [row] = rows;
        assert.equal(
          row.currencyCode || row.currency_code,
          expected.currencyCode || expected.currency_code
        );
        assert.equal(row.currencyDigits, expected.currencyDigits);
        assert.equal(row.items_total ?? row.total_amount, expected.items_total);
      }
    }
  } finally {
    if (previousUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = previousUri;
    if (BaseModel.mongoClient && BaseModel.mongoClient !== client) await BaseModel.mongoClient.close();
    await client.close();
    await server.stop();
  }
});
