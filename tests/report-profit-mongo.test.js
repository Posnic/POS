const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { MongoClient } = require('../api/node_modules/mongodb');
const {
  saleFinancialStages,
  lineFinancialExpressions,
} = require('../api/src/helpers/report-profit');
const { reportableSales } = require('../api/src/helpers/reportable-sales');
test(
  'dashboard and item profit reconcile in a disposable MongoDB',
  { skip: !process.env.POSNIC_TEST_MONGOD, timeout: 60000 },
  async (t) => {
    const holder = net.createServer();
    holder.listen(0, '127.0.0.1');
    await once(holder, 'listening');
    const port = holder.address().port;
    await new Promise((r) => holder.close(r));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'posnic-profit-mongo-'));
    const proc = spawn(
      process.env.POSNIC_TEST_MONGOD,
      [
        '--dbpath',
        dir,
        '--port',
        String(port),
        '--bind_ip',
        '127.0.0.1',
        '--logpath',
        path.join(dir, 'mongo.log'),
      ],
      { windowsHide: true, stdio: 'ignore' },
    );
    const client = new MongoClient('mongodb://127.0.0.1:' + port, {
      serverSelectionTimeoutMS: 500,
    });
    t.after(async () => {
      await client.close();
      proc.kill();
    });
    for (let i = 0; i < 40; i++) {
      try {
        await client.connect();
        break;
      } catch (e) {
        if (i === 39) throw e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    const col = client.db('diagnostic_only').collection('sales');
    const line = (gross, cost, qty = 1, tax = 0) => ({
      total: gross,
      company_price_total: cost,
      quantity: qty,
      tax_amount: tax,
    });
    const cases = [
      ['tax', 118, 60, [line(118, 60, 1, 18)], 40],
      ['no-tax', 100, 60, [line(100, 60)], 40],
      ['quantity', 200, 120, [line(200, 120, 2)], 80],
      ['old-unit-cost', 200, 120, [line(200, 60, 2)], 80],
      ['discount', 90, 60, [line(100, 60)], 30],
      ['mixed-tax', 218, 120, [line(118, 60, 1, 18), line(100, 60)], 80],
      ['zero-cost', 100, 0, [line(100, 0)], 100],
      ['return', 100, 60, [line(100, 60)], 40],
      ['zero-revenue', 0, 20, [line(0, 20)], -20],
      ['rounding', 99, 60, [line(99.2, 60)], 39],
      ['charge-on-free-line', 10, 0, [line(0, 0)], 10],
    ];
    // Execute the real service/model methods against this isolated collection,
    // not only their shared financial expressions.
    const vm = require('node:vm');
    const service = fs.readFileSync(
      path.join(__dirname, '../api/src/services/sale.service.js'),
      'utf8',
    );
    const model = fs.readFileSync(
      path.join(__dirname, '../api/src/models/dashboard.model.js'),
      'utf8',
    );
    const context = {
      console,
      saleFinancialStages,
      lineFinancialExpressions,
      reportableSales,
      getModel: () => ({}),
      toNumberExpression: (input, fallback = 0) => ({
        $convert: { input, to: 'double', onError: fallback, onNull: fallback },
      }),
      salesRepository: {
        aggregate: (pipeline) => col.aggregate(pipeline).toArray(),
      },
      BaseModel: {
        startingDate: () => new Date('2026-12-07'),
        endingDate: () => new Date('2026-12-08'),
      },
    };
    vm.createContext(context);
    const start = service.indexOf('  getItemSalesReportTableData: async (');
    vm.runInContext(
      'this.inventory = ({' +
        service.slice(
          start,
          service.indexOf('  getCategorySalesReportTableData:', start),
        ) +
        '}).getItemSalesReportTableData;',
      context,
    );
    const modelStart = model.indexOf('  async getProfitSummaryModel(data)');
    vm.runInContext(
      'this.dashboard = ({' +
        model.slice(modelStart, model.indexOf('\n  /*', modelStart)) +
        '}).getProfitSummaryModel;',
      context,
    );
    const expressions = lineFinancialExpressions();
    for (const [id, total, cost, items, expected] of cases) {
      const doc = {
        _id: id,
        branch_id: 'test',
        sale_process: id === 'return' ? 'PartialReturn' : 'Add',
        sales_total: id === 'return' ? 200 : total,
        items_total: total,
        total_companyprice: cost,
        items,
        date: new Date('2026-12-07T00:00:00Z'),
        updated_date: new Date('2026-12-08T00:00:00Z'),
      };
      await col.insertOne(doc);
      const prefix = [
        { $match: { _id: id, ...reportableSales() } },
        ...saleFinancialStages(),
      ];
      const [dashboard] = await col
        .aggregate([
          ...prefix,
          {
            $project: {
              profit: { $subtract: ['$_profitNet', '$_profitCost'] },
            },
          },
        ])
        .toArray();
      const rows = await col
        .aggregate([
          ...prefix,
          { $unwind: '$items' },
          {
            $project: {
              gross: expressions.gross,
              tax: expressions.tax,
              cost: expressions.cost,
            },
          },
          {
            $set: {
              profit: {
                $subtract: [{ $subtract: ['$gross', '$tax'] }, '$cost'],
              },
            },
          },
        ])
        .toArray();
      const actualInventory = await context.inventory({
        match: { _id: id, ...reportableSales() },
        skip: 0,
        limit: 100,
      });
      assert(
        Math.abs(
          actualInventory.list.reduce((sum, row) => sum + row.sales_profit, 0) -
            expected,
        ) < 1e-8,
        id + ' real inventory method',
      );
      const actualDashboard = await context.dashboard.call(
        {
          getContextMatch: (match) => ({
            ...match,
            _id: id,
            branch_id: 'test',
          }),
          getCollection: async () => col,
          sumCollectionField: async () => 0,
        },
        {},
      );
      assert.equal(actualDashboard.status, true, actualDashboard.message);
      assert.equal(
        actualDashboard.data.gross_profit,
        expected,
        id + ' real dashboard method',
      );
      assert.equal(dashboard.profit, expected, id);
      assert(
        Math.abs(rows.reduce((sum, r) => sum + r.profit, 0) - expected) < 1e-8,
        id + ' item reconciliation',
      );
      if (id === 'mixed-tax')
        assert.equal(rows[1].tax, 0, 'untaxed item must stay untaxed');
    }
    // A new receipt can arrive after the business day closed. Exercise the
    // actual user graph, including a second branch and a pre-date legacy row.
    const repository = fs.readFileSync(path.join(__dirname, '../api/src/repositories/sale.repository.js'), 'utf8');
    const graph = repository.indexOf('  async getUserGraphicalReports(');
    const mongoose = require('../api/node_modules/mongoose');
    const branch = new mongoose.Types.ObjectId();
    const reports = client.db('report_days');
    const written = new Date('2026-12-10T12:00:00Z');
    const original = new Date('2026-12-07T12:00:00Z');
    const posted = {branch_id: branch, sale_process:'Add', date:original, updated_date:written, sales_total:74};
    await reports.collection('sales').insertMany([
      {...posted}, {...posted,branch_id:new mongoose.Types.ObjectId()},
      {...posted,date:null,updated_date:original,sales_total:6},
      {...posted,sale_process:'Hold'},
    ]);
    const ctx = {
      mongoose, console,
      ...require('../api/src/helpers/reportable-sales'),
      round: n => Math.round(n * 100) / 100,
      BaseModel: {getDb: async()=>reports, currentTimeZone:'UTC', startingDate:v=>v, endingDate:v=>v},
    };
    vm.runInNewContext('this.graph = ({' + repository.slice(graph,repository.indexOf('\n  }',graph)+4) +
      '}).getUserGraphicalReports;',ctx);
    const byDay = day => ctx.graph({branchid:String(branch),starting_date:day+'T00:00:00Z',ending_date:day+'T23:59:59Z'});
    const booked = await byDay('2026-12-07');
    assert.equal(booked.status,true);
    assert.equal(booked.data.find(row=>row.week==='Mon')?.sales,80);
    const uploaded = await byDay('2026-12-10');
    assert.equal(uploaded.status,true);
    assert.equal(uploaded.data.length,0);
    assert.equal(await col.countDocuments({ branch_id: 'another' }), 0);
    assert.equal(
      await col.countDocuments({ date: { $gte: new Date('2026-12-08') } }),
      0,
      'editing must not move the business date',
    );
  },
);
