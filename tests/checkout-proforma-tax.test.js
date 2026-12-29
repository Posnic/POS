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
      w.PosnicPro.local = { get: () => '' };
      const sales = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
      w.eval(sales.slice(sales.indexOf('PosnicPro.saleDocument = {'), sales.indexOf('PosnicPro.quotes = {')));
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

test('Invoice retries keep a single key until explicit restart and never clear a later basket', () => {
  const dom = new JSDOM('<div id="sale-header-actions"></div><table id="sales_new_items_table"><tbody><tr>' +
    '<td name="addSalesLineItemId" data-product-id="644000000000000000000001">x</td>' +
    '<td id="addSalesLineItemName_x">Tea</td><td id="addSalesLineItemPrice_x">25</td>' +
    '<td><input id="touchsale_item_qtyx" value="1"></td></tr></tbody></table>',
    { runScripts: 'outside-only', url: 'https://example.invalid/#sales' });
  try {
    const w = dom.window, calls = [], effects = [];
    w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
    w.hasher = { setHash: route => effects.push(route) };
    w.PosnicPro = {
      sales: { SaleTableLineItems: {}, _quoteBasketGeneration: 1,
        clear: { cartItems: () => effects.push('clear') } },
      i18n: { t: (_, fallback) => fallback }, local: { get: key => key },
      alert() {}, post: (req, ok, fail) => calls.push({ key: JSON.parse(req.data).idempotencyKey, ok, fail })
    };
    const sales = fs.readFileSync('frontend/static/script/js/modules/js/sales.js', 'utf8');
    w.eval(sales.slice(sales.indexOf('PosnicPro.saleDocument = {'), sales.indexOf('PosnicPro.quotes = {')));
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/invoices.js', 'utf8'));
    const save = w.PosnicPro.invoices.saveFromSale;
    const success = { type: 'success', data: { id: '123', invoice_id: 'INV-123' } };
    save();
    save();
    assert.equal(calls.length, 1);
    calls[0].fail({ status: 0 });
    save();
    assert.equal(calls[1].key, calls[0].key);
    calls[0].ok(success);
    calls[1].fail({ responseJSON: { code: 'INVOICE_REQUEST_CONFLICT' } });
    save();
    assert.equal(calls[2].key, calls[0].key);
    calls[2].fail({ responseJSON: { code: 'INVOICE_REQUEST_CONFLICT' } });
    w.document.querySelector('#basket-invoice-issue button').click();
    assert.notEqual(calls[3].key, calls[0].key);
    w.document.querySelector('#touchsale_item_qtyx').value = '2';
    calls[3].ok(success);
    save();
    w.PosnicPro.sales._quoteBasketGeneration++;
    calls[4].ok(success);
    assert.deepEqual(effects, []);
    save();
    calls[5].ok(success);
    assert.deepEqual(effects, ['clear', 'invoices/123/edit']);
  } finally { dom.window.close(); }
});

test('Classic issue prevents repeated confirmation and keeps errors on the originating invoice', () => {
  const dom = new JSDOM('<div id="invoices_view_head"></div>',
    { runScripts: 'outside-only', url: 'https://example.invalid/#invoices/1' });
  try {
    const w = dom.window, calls = [], effects = [];
    w.eval(fs.readFileSync('frontend/static/script/js/jquery.min.js', 'utf8'));
    w.confirm = () => true;
    w.PosnicPro = { i18n: { t: (_, fallback) => fallback }, alert() {},
      post: (r, ok, fail) => calls.push({ ok, fail }) };
    w.eval(fs.readFileSync('frontend/static/script/js/modules/js/invoices.js', 'utf8'));
    const invoices = w.PosnicPro.invoices;
    invoices.showDetails = id => effects.push(id);
    invoices.load = invoices.loadSummary = () => {};
    invoices._current = { _id: '1', invoice_id: 'A' };
    invoices.issue();
    invoices.issue();
    assert.equal(calls.length, 1);
    calls[0].fail({ status: 0 });
    const error = () => w.document.querySelector('#invoice-issue-error');
    assert.match(error().textContent, /Do not create a second sale/);
    invoices.issue();
    assert.equal(error(), null);
    invoices._current = { _id: '2', invoice_id: 'B' };
    w.location.hash = 'invoices/2';
    calls[1].ok({ type: 'success' });
    assert.deepEqual(effects, []);
    invoices.issue();
    calls[2].fail({ responseJSON: { message: '<b>Changed</b>' } });
    assert.equal(error().textContent, '<b>Changed</b>');
    assert.equal(error().childElementCount, 0);
    invoices.issue();
    calls[3].ok({ type: 'success' });
    assert.equal(error(), null);
    assert.deepEqual(effects, ['2']);
  } finally { dom.window.close(); }
});
