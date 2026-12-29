'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { jsPDF } = require('../frontend/static/script/js/jspdf.umd.min.js');

const source = fs.readFileSync(
  path.join(__dirname, '../frontend/static/script/js/modules/js/sales.js'),
  'utf8'
);
const start = source.indexOf('PosnicPro.quotes = {');
const PosnicPro = { i18n: { t: (_, text) => text }, local: { get: () => 'Rs' } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../frontend/static/script/js/core/document-sheet.js'), 'utf8') + '\n' + source.slice(start, source.indexOf('\n};', start) + 3), { PosnicPro });

for (const paper of ['a5', 'a4', 'letter']) {
  for (const invoice of [false, true]) {
    const name = (invoice ? 'invoice' : 'quote') + '-' + paper;
    test(name + ' keeps saved selling units with the correct product', () => {
      const text = [],
        rules = [];
      function PDF(options) {
        const doc = new jsPDF(options);
        const rule = doc.line;
        doc.line = function (x, y, end, bottom) {
          if (bottom === y) rules.push(y);
          return rule.apply(doc, arguments);
        };
        const draw = doc.text;
        doc.text = function (value, x, y, opts) {
          for (const str of [].concat(value)) {
            const w = doc.getTextWidth(str);
            const left = opts?.align === 'right' ? x - w : x;
            text.push({ str, left, right: left + w, y, page: doc.getNumberOfPages() });
          }
          return draw.apply(doc, arguments);
        };
        return doc;
      }
      const items = [
        { item_id: 'a', item_name: 'Butter croissant', qty: 2, unit_price: 40, line_total: 80 },
        {
          item_id: 'b',
          item_name:
            'Coffee filters for commercial drip brewers, unbleached natural paper, size 04, individually sealed and packed for storage in humid environments, warehouse reference CF-004-WEST',
          qty: 18,
          unit_price: 12,
          line_total: 216,
        },
        { item_name: 'Delivery', qty: 1, unit_price: 10, line_total: 10 },
      ];
      const data = {
        quote_id: 'Q-012', currencySymbol: 'Rs',
        status: 'converted',
        valid_until: '2027-01-29',
        customer_name: 'Willow Café',
        created_date: '2026-12-29',
        items,
        total: 306,
        subtotal: 306,
        counter_units: [
          { item_id: 'b', unit: 'Carton of twelve' },
          { item_id: 'a', unit: 'Pc' },
        ],
      };
      const doc = PosnicPro.quotes._buildPdf(PDF, data, { name: 'Test Bakery' }, null, {
        paperSize: paper,
        ...(invoice
          ? {
              title: 'INVOICE',
              number: 'INV-012',
              stamp: 'unpaid',
              headLines: ['Date: 29/12/2026'],
            }
          : {}),
      });
      if (process.env.POSNIC_PDF_EVIDENCE) {
        fs.writeFileSync(
          path.join(process.env.POSNIC_PDF_EVIDENCE, name + '.pdf'),
          Buffer.from(doc.output('arraybuffer'))
        );
      }
      const stamp = text.find((row) => row.str === (invoice ? 'UNPAID' : 'CONVERTED'));
      assert.ok(stamp && rules[0] - stamp.y >= 3, 'Header divider overlaps the document status');
      const lines = text.map((row) => row.str);
      assert.equal(lines.filter((line) => line === '2 Pc').length, 1);
      assert.equal(lines.filter((line) => line.includes('Carton of twelve')).length, 1);
      assert.ok(lines.join('').includes('CF-004-WEST'));
      assert.ok(lines.includes('1'));
      const quantity = text.find((row) => row.str === '2 Pc');
      const row = text.filter((r) => r.page === quantity.page && r.y === quantity.y);
      assert.ok(row.some((r) => r.str === 'Butter croissant' && r.right < quantity.left));
      assert.ok(row.some((r) => r.str === 'Rs 40.00' && r.left > quantity.right));
      const width = doc.internal.pageSize.getWidth();
      for (const line of text)
        assert.ok(line.left >= 5 && line.right <= width - 5, JSON.stringify(line));
    });
  }
}

const invoices = fs.readFileSync(path.join(__dirname, '../frontend/static/script/js/modules/js/invoices.js'), 'utf8');
const invoiceStart = invoices.indexOf('PosnicPro.invoices = {');
vm.runInNewContext(invoices.slice(invoiceStart, invoices.indexOf('\n};', invoiceStart) + 3), { PosnicPro });

for (const [currencyCode, currencyDigits, amount, paid, due] of [
  ['JPY', 0, '120', '100', '20'],
  ['USD', 2, '120.50', '100.00', '20.50'],
  ['KWD', 3, '120.505', '100.000', '20.505'],
]) {
  test('invoice PDF uses saved ' + currencyCode + ' for prices, paid and balance', () => {
    const inv = {
      currencyCode, currencyDigits, invoice_id: 'INV-77', status: 'partial',
      sale_id: 'sale', created_date: '2026-12-29', paid_amount: Number(paid),
      balance: Number(due), total: Number(amount), subtotal: Number(amount),
      items: [{ item_name: 'Coffee', qty: 1, unit_price: Number(amount), line_total: Number(amount) }],
    };
    const opts = PosnicPro.invoices._pdfOpts(inv);
    opts.paperSize = 'a5';
    const doc = PosnicPro.quotes._buildPdf(jsPDF, inv, { name: 'Bakery' }, null, opts);
    const bytes = Buffer.from(doc.output('arraybuffer'));
    const pdf = bytes.toString('latin1');
    if (process.env.POSNIC_PDF_EVIDENCE)
      fs.writeFileSync(path.join(process.env.POSNIC_PDF_EVIDENCE, currencyCode + '.pdf'), bytes);
    assert.ok(pdf.split('(' + currencyCode + ' ' + amount + ')').length >= 5, 'unit, line, subtotal, total');
    for (const value of [paid, due]) assert.ok(pdf.includes('(' + currencyCode + ' ' + value + ')'), value);
    assert.ok(!pdf.includes('(Rs '));
  });
}

for (const paper of ['a5', 'a4', 'letter']) {
  for (const bulk of [false, true]) test((bulk ? 'bulk' : 'large') + ' invoice keeps columns and full charge names separate on ' + paper, () => {
    const rows = new Map();
    function PDF(options) {
      const doc = new jsPDF(options);
      const draw = doc.text;
      doc.text = function (str, x, y, opts) {
        const width = doc.getTextWidth(str);
        const left = opts?.align === 'right' ? x - width : x;
        const key = doc.getNumberOfPages() + '/' + y.toFixed(2);
        if (!rows.has(key)) rows.set(key, []);
        rows.get(key).push({ str, left, right: left + width });
        return draw.apply(doc, arguments);
      };
      return doc;
    }
    const charge = 'International freight and handling charges for refrigerated goods';
    const inv = {
      currencyCode: 'KWD', currencyDigits: 3, customer_name: 'Willow Cafe',
      created_date: '2026-12-29', invoice_id: 'INV-012', sale_id: 'sale', status: 'partial',
      items: [{ item_id: 'a', item_name: 'Single origin coffee beans', qty: bulk ? 1 : 2,
        unit_price: 123456789.125, line_total: bulk ? 123456789.125 : 246913578.25 },
        ...(bulk ? [{ item_id: 'b', item_name: 'Packaging', qty: 123456789.125,
          unit_price: 1, line_total: 123456789.125 }] : [])],
      counter_units: [{ item_id: 'a', unit: 'Pallet of twelve cartons' }],
      subtotal: 246913578.25, discount: { computed: 24691357.825, type: 'percent', value: 10 },
      charges: [{ name: charge, computed: 10000000 }],
      total: 232222220.425, paid_amount: 100000000, balance: 132222220.425,
    };
    const opts = PosnicPro.invoices._pdfOpts(inv);
    opts.paperSize = paper;
    const doc = PosnicPro.quotes._buildPdf(PDF, inv, { name: 'Test Bakery' }, null, opts);
    if (process.env.POSNIC_PDF_EVIDENCE)
      fs.writeFileSync(path.join(process.env.POSNIC_PDF_EVIDENCE, (bulk ? 'bulk-' : 'large-') + paper + '.pdf'),
        Buffer.from(doc.output('arraybuffer')));
    const cells = [...rows.values()].flat();
    for (const row of rows.values()) {
      if (!row.some(cell => cell.str.includes('KWD'))) continue;
      row.sort((a, b) => a.left - b.left);
      for (const [i, cell] of row.entries()) {
        assert.ok(cell.left >= 9 && cell.right <= doc.internal.pageSize.getWidth() - 9, cell.str);
        if (i) assert.ok(cell.left - row[i - 1].right >= 1, JSON.stringify(row));
      }
    }
    if (bulk) assert.ok(cells.some(cell => cell.str === '123456789.125'));
    for (const price of ['123456789.125', '246913578.250', '232222220.425', '100000000.000', '132222220.425'])
      assert.ok(cells.some(cell => cell.str === 'KWD ' + price), price);
    const labels = cells.filter(cell => !cell.str.includes('KWD')).map(cell => cell.str).join(' ');
    assert.ok(labels.includes(charge), labels);
  });
}

test('an unlabelled saved quotation never borrows the active outlet sign', () => {
  const quote = { quote_id: 'Q-old', total: 25, subtotal: 25, items: [] };
  const doc = PosnicPro.quotes._buildPdf(jsPDF, quote, { name: 'Bakery' }, null, {});
  const pdf = Buffer.from(doc.output('arraybuffer')).toString('latin1');
  assert.ok(pdf.includes('No currency was recorded'));
  assert.ok(pdf.includes('(25.00*)'));
  assert.ok(!pdf.includes('(Rs '));
  assert.equal(PosnicPro.quotes._money(25, { currencyCode: 'KWD', currencyDigits: 3 }), 'KWD&nbsp;25.000');
});
