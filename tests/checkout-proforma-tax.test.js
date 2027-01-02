const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');
const { normalizeLines } = require('../api/src/services/document-math');

for (const [mode, rate, visiblePrice, total, tax] of [
  ['Inc', 16, 86.21, 100, 13.79],
  ['Exc', 16, 100, 116, 16],
  ['Inc', 0, 100, 100, 0],
]) {
  test('Save as invoice preserves checkout price and tax: ' + mode + ' ' + rate, () => {
    const dom = new JSDOM('<table id="sales_new_items_table"><tbody><tr>' +
      '<td name="addSalesLineItemId" data-product-id="644000000000000000000001">row1</td>' +
      '<td id="addSalesLineItemName_row1">Hardware</td>' +
      '<td id="addSalesLineItemPrice_row1">' + visiblePrice + '</td>' +
      '<td id="addSalesLineItemSellingPrice_row1">100</td>' +
      '<td id="addSalesLineItemTax_row1">' + rate + '%</td>' +
      '<td id="addSalesLineItemTaxType_row1">' + mode + '</td></tr></tbody></table>',
      { runScripts: 'outside-only' });
    try {
      const w = dom.window;
      w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
      let request;
      w.PosnicPro = { sales: { SaleTableLineItems: { row1: { tax_name: 'VAT' } } },
        post: (r) => { request = r; } };
      w.eval(fs.readFileSync('frontend/static/script/js/modules/js/invoices.js', 'utf8'));
      w.PosnicPro.invoices.saveFromSale();
      assert.equal(request.url, 'invoices');
      const line = normalizeLines(JSON.parse(request.data).items).lines[0];
      assert.equal(line.item_id.toString(), '644000000000000000000001');
      assert.equal(line.tax_name, 'VAT');
      assert.equal(line.line_total, total);
      assert.equal(line.tax_amount, tax);
    } finally { dom.window.close(); }
  });
}
