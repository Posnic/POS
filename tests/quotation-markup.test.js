const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const source = fs.readFileSync(path.join(__dirname, '../frontend/static/script/js/modules/js/sales.js'), 'utf8');
const start = source.indexOf('PosnicPro.saleDocument = {');
const quoteCode = source.slice(start, source.indexOf('\n};', source.indexOf('PosnicPro.quotes = {')) + 3);
function editor() {
    const dom = new JSDOM(fs.readFileSync(path.join(__dirname, '../frontend/modules/quotes.html'), 'utf8'));
    const $ = require('jquery')(dom.window);
    const PosnicPro = { local: { get: () => '' }, i18n: { t: (_k, fallback) => fallback }, alert: () => {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../frontend/static/script/js/core/document-sheet.js'), 'utf8') + '\n' + quoteCode, { PosnicPro, $, window: dom.window, document: dom.window.document, hasher: { setHash: () => {} } });
    const q = PosnicPro.quotes;
    q._ed = q._edBlank();
    q._ed.pricing_mode = 'markup';
    q._ed.show_markup = true;
    q._ed.lines = [{ kind: 'custom', item_name: 'Installation', qty: 2, unit_price: 100, markup_percent: 20, tax_value: 18, tax_type: 'exclusive' }];
    return { q, $, PosnicPro };
}
test('markup editor previews final price, labels the increase, and hides discount controls', () => {
    const { q, $ } = editor();
    q.edRender();
    assert.equal(q.edRecalc(), 283.2);
    assert.equal($('#qe_price_heading').text(), 'Base unit price');
    assert.equal($('#qe_adjustment_heading').text(), 'Item markup (%)');
    assert.equal($('#qe_discount_fields').css('display'), 'none');
    assert.equal($('.qe-l-dtype').length, 0);
    assert.equal($('.qe-l-markup').val(), '20');
    const preview = $('#qe_preview').text();
    assert.match(preview, /120\.00/);
    assert.match(preview, /20% markup/);
    assert.match(preview, /40\.00 on this line/);
    assert.doesNotMatch(preview, /discount|\boff\b/i);
    q._ed.show_markup = false;
    q.edRecalc();
    assert.doesNotMatch($('#qe_preview').text(), /markup|Base|100\.00/);
    assert.match($('#qe_preview').text(), /283\.20/);
});
test('saving sends base and percentage, and never sends an invisible discount', () => {
    const { q, $, PosnicPro } = editor();
    q.edRender();
    $('#qe_disc_type').val('percent'); $('#qe_disc_value').val('50');
    q._ed.lines[0].dtype = 'amount'; q._ed.lines[0].dval = 99;
    let payload;
    PosnicPro.post = (opts) => { payload = JSON.parse(opts.data); };
    q.edSave();
    assert.equal(payload.pricing_mode, 'markup');
    assert.equal(payload.lines[0].base_unit_price, 100);
    assert.equal(payload.lines[0].markup.value, 20);
    assert.equal(payload.total, 283.2);
    assert.equal(payload.discount, undefined);
    assert.equal(payload.lines[0].discount, undefined);
});
test('Classic keeps only a scoped reference across editor replacement and ignores late lookups', () => {
    const { q, $, PosnicPro } = editor();
    const values = new Map(), calls = [];
    const view = $('#qe_title')[0].ownerDocument.defaultView;
    Object.defineProperty(view, 'sessionStorage', { value: {
        getItem: key => values.get(key), setItem: (key, value) => values.set(key, value),
        removeItem: key => values.delete(key)
    } });
    PosnicPro.get = (options, done, fail) => calls.push({ options, done, fail, method: 'GET' });
    const scope = { branch_id_set: 'north', userid: 'operator' };
    PosnicPro.local.get = key => scope[key];
    PosnicPro.post = (options, done, fail) => calls.push({ options, done, fail });
    q.edRender();
    $('#qe_cust_name').val('Synthetic customer');
    q._checkPreviousCreate();
    assert.equal(calls.length, 0);
    q.edSave();
    const key = JSON.parse(calls[0].options.data).idempotencyKey;
    assert.deepEqual([...values.values()], [key]);
    assert.match(key, /^[a-f0-9]{32}$/);
    calls[0].fail({ status: 0 });
    assert.equal(q._quoteReceipt(false).read(), null);
    scope.userid = 'other';
    q._checkPreviousCreate();
    scope.userid = 'operator';
    scope.branch_id_set = 'south';
    q._checkPreviousCreate();
    assert.equal(calls.length, 1);
    scope.branch_id_set = 'north';
    q._ed = { ...q._ed };
    q._checkPreviousCreate();
    assert.equal(calls[1].method, 'GET');
    assert.equal(calls[1].options.url, 'quotes/creation-status');
    assert.equal(calls[1].options.idempotencyKey, key);
    assert.equal(Object.keys(calls[1].options.data).length, 0);
    q.edSave();
    assert.equal(JSON.parse(calls[2].options.data).idempotencyKey, key);
    calls[1].done({ data: { id: '0'.repeat(24), quote_id: 'Old' } });
    assert.equal($('#qe_save_issue a').length, 0);
    calls[2].done({ type: 'success', data: { id: 'confirmed', quote_id: 'New' } });
    assert.equal(values.size, 0);
    q.edSave();
    assert.notEqual(JSON.parse(calls[3].options.data).idempotencyKey, key);
});
test('Classic keeps changes typed during a save and updates the acknowledged quote', () => {
    const { q, $, PosnicPro } = editor();
    q.edRender();
    let complete, update;
    PosnicPro.post = (_, done) => { complete = done; };
    PosnicPro.request = opts => { update = opts; };
    q.edSave();
    $('#qe_notes').val('Keep this edit');
    complete({ type: 'success', data: { id: 'first', quote_id: 'QUO-1' } });
    q.edSave();
    assert.equal(update.method, 'PUT');
    assert.equal(update.url, 'quotes/first');
    assert.equal(JSON.parse(update.data).notes, 'Keep this edit');
});
test('invoice and old discount lines retain existing calculations', () => {
    const { q } = editor();
    const line = { qty: 2, unit_price: 100, dtype: 'percent', dval: 10, tax_value: 18, tax_type: 'exclusive' };
    assert.equal(q._edLineTotal(line), 212.4);
    assert.equal(q._edLineTax(line), 32.4);
});
test('editing a stored markup quote restores the base and does not compound the increase', () => {
    const { q, PosnicPro } = editor();
    q._edShell = () => {}; q._loadTaxList = (done) => done(); q._edSigSync = () => {};
    PosnicPro.get = (_opts, done) => done({ data: { _id: 'q1', status: 'open', pricing_mode: 'markup', show_markup: true,
        items: [{ item_name: 'Installation', qty: 2, base_unit_price: 100, unit_price: 120,
            markup: { type: 'percent', value: 20, computed: 40 } }] } });
    q.showEdit('q1');
    assert.equal(q._ed.lines[0].unit_price, 100);
    assert.equal(q.edRecalc(), 240);
    PosnicPro.get = (_opts, done) => done({ data: { _id: 'old', status: 'open', items: [{ item_name: 'Legacy', qty: 1, unit_price: 100, discount: { type: 'percent', value: 10 } }] } });
    q.showEdit('old');
    assert.equal(q._ed.pricing_mode, 'discount');
    assert.equal(q.edRecalc(), 90);
});

test('PDF renders markup with the saved currency after an outlet change, or final price only when hidden', () => {
    const { q, PosnicPro } = editor();
    PosnicPro.local.get = (key) => key === 'currencySign' ? 'EUR' : '';
    const { jsPDF } = require('../frontend/static/script/js/jspdf.umd.min.js');
    let printed;
    function Pdf(options) {
        const doc = new jsPDF(options);
        const original = doc.text.bind(doc);
        printed = [];
        doc.text = (value, ...args) => { printed.push(Array.isArray(value) ? value.join(' ') : String(value)); return original(value, ...args); };
        return doc;
    }
    const doc = { quote_id: 'QUO-001', currencySymbol: '$', pricing_mode: 'markup', show_markup: true, items: [
        { item_name: 'Installation', qty: 2, base_unit_price: 100, unit_price: 120,
          markup: { type: 'percent', value: 20, computed: 40 }, line_total: 240 }
    ], total: 240, subtotal: 240 };
    q._buildPdf(Pdf, doc, { name: 'Lira', taxLabel: 'Tax ID' }, null);
    assert.match(printed.join(' '), /Base \$ 100\.00.*20% markup.*\$ 40\.00/);
    assert.doesNotMatch(printed.join(' '), /EUR |Rs |Discount|\boff\b/);
    doc.show_markup = false;
    q._buildPdf(Pdf, doc, { name: 'Lira', taxLabel: 'Tax ID' }, null);
    assert.doesNotMatch(printed.join(' '), /markup|100\.00/);
    assert.match(printed.join(' '), /\$ 120\.00/);
});

test('Classic quotation uses selling price, tax, discounts and named charges from the basket', () => {
    const { q, $, PosnicPro } = editor();
    const math = require('../api/src/services/document-math');
    PosnicPro.sales = { SaleTableLineItems: { a: { tax_name: 'VAT' } },
        charges: [{ name: 'Packing', amount: 4.2 }] };
    $('body').append('<table id="sales_new_items_table"><tbody><tr>' +
        '<td name="addSalesLineItemId" id="addSalesLineItemId_a" data-product-id="644000000000000000000001">a</td>' +
        '<td id="addSalesLineItemName_a">Coffee</td><td id="addSalesLineItemSellingPrice_a">100</td>' +
        '<td id="addSalesLineItemPrice_a">95.24</td><td><input id="touchsale_item_qtya" value="2"></td>' +
        '<td id="addSalesLineItemDiscount_a">10<span id="discountSigna">%</span></td>' +
        '<td id="addSalesLineItemTax_a">5%</td><td id="addSalesLineItemTaxType_a">Exc</td>' +
        '<td id="addSalesLineTotal_a">189</td></tr></tbody></table>' +
        '<input id="grand_total" value="189"><span id="sales_new_grand_total">174.00</span>' +
        '<span id="extraDisc">10</span><span id="percentIcon"></span><span id="tax">9</span>' +
        '<span id="RoundOff">-0.30</span>');
    const payload = q._basketQuote();
    assert.equal(payload.total, 174);
    assert.equal(payload.items[0].item_id, '644000000000000000000001');
    assert.equal(payload.items[0].unit_price, 100);
    assert.equal(payload.items[0].tax_name, 'VAT');
    const { lines } = math.normalizeLines(payload.items);
    const money = math.computeTotals({ lines, charges: math.normalizeCharges(payload.charges), discount: payload.discount });
    assert.equal(money.tax_total, 9);
    assert.equal(money.total, 174);
    assert.equal(money.discount.computed, 18.9);
    assert.equal(money.charges_total, 3.9);
    $('#addSalesLineItemTaxType_a').text('Inc');
    $('#discountSigna').text('');
    $('#addSalesLineTotal_a').text('179');
    const inc = math.normalizeLines(q._basketQuote().items).lines[0];
    assert.equal(inc.tax_type, 'inclusive');
    assert.equal(inc.line_total, 179);
    assert.equal(inc.tax_amount, 8.52);
    PosnicPro.alert = (kind, warning) => { assert.match(warning, /Taxed charges|coupons/); };
    PosnicPro.post = () => assert.fail('cannot drop a sale-only adjustment');
    PosnicPro.sales.charges[0].taxed = true;
    q.saveFromSale();
    PosnicPro.sales.charges = [];
    PosnicPro.coupons = { codeForPayload: () => 'TEST' };
    q.saveFromSale();
});

test('Classic keeps the basket on a currency refusal and ignores duplicate saves and late callbacks', () => {
    const { q, $, PosnicPro } = editor();
    const calls = [], alerts = [];
    let clears = 0;
    PosnicPro.alert = (_, text) => alerts.push(text);
    PosnicPro.sales = { clear: { cartItems: () => { clears++; } } };
    PosnicPro.post = (params, done, fail) => calls.push({ params, done, fail });
    $('body').append('<table id="sales_new_items_table"><tbody><tr>' +
        '<td id="addSalesLineItemId_1">item</td><td id="addSalesLineItemName_1">Tea</td>' +
        '<td id="addSalesLineItemPrice_1">25</td><td><input id="touchsale_item_qty1" value="2"></td>' +
        '<td></td><td></td><td></td><td></td><td>1</td></tr></tbody></table>');
    q.saveFromSale();
    q.saveFromSale();
    assert.equal(calls.length, 1);
    calls[0].fail({ status: 409, responseJSON: { code: 'QUOTE_CURRENCY_UNAVAILABLE' } });
    assert.equal(clears, 0);
    assert.match(alerts.at(-1), /Recheck currency/);
    q.saveFromSale();
    assert.equal(calls.length, 2);
    const retry = JSON.parse(calls[1].params.data);
    assert.equal(retry.items[0].qty, 2);
    assert.equal(retry.items[0].unit_price, 25);
    const ok = { type: 'success', data: { id: 'quote', quote_id: 'Q001' } };
    calls[0].done(ok);
    assert.equal(clears, 0);
    calls[1].done(ok);
    calls[1].done(ok);
    assert.equal(clears, 1);
    q.saveFromSale();
    const fresh = JSON.parse(calls[2].params.data);
    assert.match(fresh.idempotencyKey, /^[0-9a-f]{32}$/);
    assert.notEqual(fresh.idempotencyKey, retry.idempotencyKey);
    calls[2].fail({ status: 0 });
    assert.match(alerts.at(-1), /Not confirmed/);
    q.saveFromSale();
    assert.deepEqual(JSON.parse(calls[3].params.data), fresh);
    calls[2].done(ok);
    assert.equal(clears, 1);
    $('#touchsale_item_qty1').val('3');
    calls[3].done(ok);
    assert.equal(clears, 1);
    assert.equal($('#touchsale_item_qty1').val(), '3');
    // Emulate only the native dialog lifecycle. Browser tests cover keyboard focus.
    const view = $('#sales_new_items_table')[0].ownerDocument.defaultView;
    view.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    view.HTMLDialogElement.prototype.close = function (value) {
        this.returnValue = value;
        this.onclose();
    };
    const conflict = { status: 409, responseJSON: { code: 'QUOTE_REQUEST_CONFLICT', number: 'Q001' } };
    q.saveFromSale();
    calls[4].fail({ status: 0 });
    $('#touchsale_item_qty1').val('4');
    q.saveFromSale();
    calls[5].fail(conflict);
    assert.equal($('#quote-retry-choice bdi').text(), 'Q001');
    q.saveFromSale();
    assert.equal(calls.length, 6);
    $('#touchsale_item_qty1').val('5');
    $('#quote-retry-choice button').last().trigger('click');
    assert.equal(calls.length, 6);
    q.saveFromSale();
    calls[6].fail(conflict);
    $('#quote-retry-choice button').last().trigger('click');
    assert.equal(calls.length, 8);
    const revised = JSON.parse(calls[7].params.data);
    assert.equal(revised.items[0].qty, 5);
    assert.notEqual(revised.idempotencyKey, JSON.parse(calls[4].params.data).idempotencyKey);
    assert.equal(clears, 1);
    calls[7].done(ok);
    assert.equal(clears, 2);
    q.saveFromSale();
    // A new basket can have an identical payload. A late success still belongs to the old one.
    PosnicPro.sales._quoteBasketGeneration = 1;
    calls[8].done(ok);
    assert.equal(clears, 2);
});

test('unverified quotations cannot change the current Classic basket or load old prices', () => {
    const { q, PosnicPro } = editor();
    PosnicPro.sales = { _sourceQuoteId: 'other', loadDocumentIntoCart: () => assert.fail('loaded') };
    const warnings = [];
    PosnicPro.alert = (_, message) => warnings.push(message);
    for (const fields of [{}, { currencyCode: 'USD' }, { currencyCode: 'USD', currencyDigits: 2, currencyReview: true }]) {
        q._current = { _id: 'old', ...fields, items: [{ item_id: 'a', qty: 2, unit_price: 120 }] };
        q.convert();
        assert.equal(PosnicPro.sales._sourceQuoteId, 'other');
        assert.match(warnings.pop(), /new quotation/);
    }
});

test('sale conversion uses the saved marked-up price for a valid catalogue quote', () => {
    const { q, PosnicPro } = editor();
    let cart;
    PosnicPro.sales = { loadDocumentIntoCart: (spec) => { cart = spec; } };
    q._current = { _id: 'quote', currencyCode: 'USD', currencyDigits: 2, pricing_mode: 'markup', items: [{ kind: 'item', item_id: 'item',
        qty: 2, base_unit_price: 100, unit_price: 120, markup: { type: 'percent', value: 20 } }] };
    q.convert();
    assert.equal(cart.honour, true);
    assert.equal(cart.lines[0].unit_price, 120);
    assert.equal(cart.lines[0].dval, 0);
});

test('inline header saves retain markup metadata and line tax', () => {
    const { q, PosnicPro } = editor();
    let saved;
    PosnicPro.request = (opts) => { saved = JSON.parse(opts.data); };
    q._current = { _id: 'quote', status: 'open', pricing_mode: 'markup', show_markup: true,
        items: [{ item_name: 'Service', qty: 1, base_unit_price: 100, unit_price: 120,
          markup: { type: 'percent', value: 20 }, tax_value: 18, tax_type: 'exclusive' }] };
    q.saveEdits();
    assert.equal(saved.pricing_mode, 'markup');
    assert.equal(saved.show_markup, true);
    assert.equal(saved.items[0].base_unit_price, 100);
    assert.equal(saved.items[0].markup.value, 20);
    assert.equal(saved.items[0].tax_value, 18);
    assert.equal(saved.items[0].tax_type, 'exclusive');
});
