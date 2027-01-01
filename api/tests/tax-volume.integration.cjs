'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const { prepare } = require('../src/services/tax-reporting/records');
const { workbook } = require('../src/services/tax-reporting/pack');
const { SOURCES } = require('../src/services/tax-reporting/ledger');

test('100,000 exact line amounts survive aggregation, part boundaries and streaming', async () => {
  const entries = Array.from({ length: 100 }, (_, i) => ({
    name: '=example',
    quantity: '0.001',
    hsncode: '100630',
    item_unit: 'KGS',
    total_amount: '1.18',
    tax_amount: '0.18',
    tax_rate: '18',
    cgst_tax: '0.09',
    sgst_tax: '0.09',
    igst_tax: '0',
    cess_tax: '0',
    discount: 0,
    _id: String(i + 1),
  }));
  const sales = Array.from({ length: 1000 }, (_, i) => ({
    _id: 'invoice-' + i,
    date: new Date('2026-06-04T12:00Z'),
    currencyCode: 'INR',
    registrationId: 'r',
    license: 't',
    branch_id: 'b',
    sale_process: 'Add',
    sales_total: '118',
    items: entries,
  }));
  const result = prepare({
    records: { sales, purchases: [], expenses: [] },
    period: { from: '2026-06-01', through: '2026-06-30', timezone: 'Asia/Kolkata' },
    scope: { tenantId: 't', registrationId: 'r', branchIds: ['b'], currency: 'INR' },
    sources: Object.fromEntries(
      SOURCES.map((k) => [k, { status: 'complete', watermark: 'fixture' }])
    ),
  });
  assert.equal(result.totals.sales.gross, '118000');
  assert.equal(result.hsn[0].quantity, '100');
  assert.equal(result.breakdown[0].cgst, '9000');
  assert.equal(result.reconciliation.filter((v) => v.difference !== '0').length, 0);
  let size = 0;
  const stream = new Writable({
    write(chunk, enc, done) {
      size += chunk.length;
      done();
    },
  });
  await workbook(result, stream, 50001);
  assert.ok(size > 100000);
});
