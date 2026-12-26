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
        ...(i < 2
          ? { currencyDigits: null, currency_digits: row.currencyDigits }
          : { currency_digits: 4 }),
        sales_total: row.items_total,
        branch_id: i === 3 ? new ObjectId() : branch,
        date: new Date(2026, 0, i + 1),
        updated_date: new Date(2026, 0, i + 1),
        items: [{ item_status: 'instant', total_amount: row.items_total, item_quantity: 1 }],
      }))
    );
    const models = { SaleModel: { aggregate: (stages) => sales.aggregate(stages).toArray() } };
    const summarize = (filter = {}) =>
      service.getSalesSummaryReportsData({ match: { branch_id: branch, ...filter } }, models);
    const mixed = await summarize();
    assert.equal(mixed.sales_include_tax, undefined);
    assert.deepEqual(
      mixed.currencyGroups.map((g) => [
        g.currencyCode,
        g.currencyDigits,
        g.sales_include_tax,
        g.order_type_summary[0].total_sales,
      ]),
      [
        ['EUR', 2, 21, 21],
        ['JPY', 0, 500, 500],
        ['KWD', 3, 2.125, 2.125],
      ]
    );
    assert.equal((await summarize({ currencyCode: 'KWD' })).net_sales, 2.125);
    assert.equal((await summarize({ currencyCode: 'USD' })).sales_include_tax, 0);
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
    await sales.insertMany([
      { branch_id: branch, sales_total: 9 },
      {
        branch_id: branch,
        currencyCode: 'KWD',
        currencyDigits: 3,
        dine_type: 'Take away',
        sales_total: 1.234,
        tax: 0.111,
        items_return_total: 0.003,
        total_companyprice: 0.005,
      },
    ]);
    const groups = (await summarize()).currencyGroups;
    assert.equal(groups.length, 4);
    assert.equal(groups.find((g) => !g.currencyCode).sales_include_tax, 9);
    const kwd = groups.find((g) => g.currencyCode === 'KWD');
    assert.equal(kwd.gross_profit, 3.24);
    assert.equal(kwd.order_type_summary.length, 2);
    assert.equal(kwd.order_type_summary[1].total_sales, 1.234);
  } finally {
    if (previousUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = previousUri;
    if (BaseModel.mongoClient && BaseModel.mongoClient !== client)
      await BaseModel.mongoClient.close();
    await client.close();
    await server.stop();
  }
});
