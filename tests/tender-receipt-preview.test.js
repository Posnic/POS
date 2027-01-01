'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const core = read('frontend/static/script/js/core/PosnicPro.js');
const thermal = read('api/src/json/print_standard_html.txt');
const a4 = read('api/src/json/print_a4html.txt');
const logo = 'data:image/png;base64,logo';
const qr = 'data:image/png;base64,qr';

test('retail previews ignore the hidden dining default while restaurant orders retain their service type', () => {
    const { dom, win, branch, preview } = till();
    const sale = win.PosnicPro.sales;
    try {
        sale.dineType = 'Dine-in';
        win.PosnicPro.kotorder = { kotOrderType: 'Take away', kotTableNumber: 'T4' };
        for (const process of ['add', 'edit']) {
            sale.saleProcess = process;
            const retail = preview.cartData(branch);
            assert.equal(retail.dine_type, '');
            assert.equal(retail.table_number, '');
        }
        sale.saleProcess = 'KOT';
        assert.equal(preview.cartData(branch).dine_type, 'Take away');
        win.PosnicPro.kotorder.kotOrderType = 'Dine-in';
        assert.equal(preview.cartData(branch).dine_type, 'Dine-in');
        assert.equal(preview.cartData(branch).table_number, 'T4');
        sale.paymentOnlyMode = true;
        sale.EditRecentSaleParams = { dine_type: 'Take away' };
        assert.equal(preview.cartData(branch).dine_type, 'Take away');
        sale.EditRecentSaleParams = { dine_type: '' };
        assert.equal(preview.cartData(branch).dine_type, '');
    } finally {
        dom.window.close();
    }
});

test('branch selection reaches printed totals and raw thermal reprints', () => {
    const { dom, $, branch, data, preview } = till();
    data.items_total = 1234567.89;
    data.country = 'Kenya';
    for (const [format, expected] of [['auto', '1,234,567.89'], ['indian', '12,34,567.89']]) {
        data.number_format = format;
        const html = preview.documentFor(branch, data, '80');
        assert.ok($('<div>').html(html).find('.print-total').text().includes(expected));
        assert.equal(preview.rawData(html).total, 1234567.89);
        assert.equal(preview.rawData(html).numberLocale, format === 'indian' ? 'en-IN' : 'en-KE');
    }
    dom.window.close();
});

function till() {
    const dom = new JSDOM('<!doctype html><div id="tender_receipt_preview"></div><ul id="tender_amount_list"></ul>' +
        '<div class="print-modal-body"><span class="print-title">Existing receipt</span></div>' +
        '<div id="tax">30.00</div><span class="tendered_total">1,240.00</span>',
    { url: 'http://localhost/', runScripts: 'outside-only' });
    const win = dom.window;
    const $ = require('jquery')(win);
    win.$ = win.jQuery = $;
    win.eval(read('frontend/static/script/js/jquery.number.min.js'));
    const settings = { currencySign: 'Rs.', printing_size: 'receipt_medium', printing_max_char: '40',
        gst_action: 'disable', print_width: '80', print_type: 'standard' };
    win.PosnicPro = {
        sales: { SaleAction: 'add', charges: [] }, measuredUnits: ['kg', 'g'], baseUrl: 'http://localhost/',
        BRAND_URL: 'https://www.posnic.com',
        local: { get: (key) => settings[key] || '' }, i18n: { t: (_key, fallback) => fallback },
        escapeHtml: (value) => $('<i>').text(value).html(),
        printBarcode: () => assert.fail('Preview generated a sale barcode'),
        printView: () => assert.fail('Preview sent a print job')
    };
    for (const key of ['isMeasuredUnit', 'formatQuantity', 'removeDuplicates', 'textOverflowPrintEllipsis', 'nestedTaxCalculation', 'toggleVisibility']) {
        const start = core.indexOf('    ' + key + ': function');
        const end = core.indexOf('\n    },', start);
        win.eval('PosnicPro.' + key + ' = ' + core.slice(core.indexOf('function', start), end + 6) + ';');
    }
    const view = read('frontend/static/script/js/modules/js/sales_view.js');
    win.eval(view.slice(0, view.indexOf('\n};') + 3));
    win.eval(read('api/src/helpers/sale-payment-summary.js'));
    win.eval(read('api/src/helpers/receipt-design.js'));
    win.eval(read('frontend/static/script/js/core/tender-receipt.js'));
    win.eval(read('frontend/static/script/js/core/receipt-data.js'));
    win.eval(read('frontend/static/script/js/moment.js'));
    const branch = {
        thermal_body_print: thermal, regular_body_print: a4, branch_name: 'My Shop',
        printing_address: 'High Street', branch_gstin_number: '', print_logoimg: true, logo,
        customer_print: true, print_sale_notes: true, header_print: 'Welcome to our shop',
        footer_print: 'Exchanges within seven days.\nBring your bill.', footer_image: qr,
        footer_image_caption: 'Scan to visit our store', print_url: true,
        invoice_terms: 'Payment due today', quote_default_signature: logo,
        print_controls: { a4: { lineitem_qty: 'on', lineitem_total: 'on', lineitem_price: 'off' } }
    };
    const data = { ...branch, sales_id: '', created_date: '19/09/2026 12:30 AM',
        customer_name: 'Walk-in Customer', sales_description: 'Handle with care',
        items: [{ item_name: 'Gift Wrap Roll', item_price: 1000, item_quantity: 1.5,
            item_unit: 'kg', item_discount: 0, item_discount_percentage: 0,
            total_amount: 1530, tax: 2, tax_type: 'exclusive', tax_fields: [], igst_tax: 0, cgst_tax: 15 }],
        items_return: [], items_subtotal: 1500, items_total: 1520, discount: 0,
        tax: 30, sale_extra_discount: 20, round_off: 0,
        charges: [{ name: 'Delivery', amount: 10, tax_amount: 0 }]
    };
    return { dom, win, $, branch, data, preview: win.PosnicPro.tenderReceipt, settings };
}

for (const layout of ['80', '58', 'a4']) {
    test(layout + ': legacy receipt retains every recorded tender', () => {
        const { dom, win, $, data } = till();
        const root = $('<div>').html('<div class="print-modal-body print-modal-a4-body">' + (layout === 'a4' ? a4 : thermal) + '</div>');
        win.PosnicPro.sales.view.renderSaleDocument({ ...data, sales_id: 'S-1', payment_status: 'Paid', multi_payment: '[{"method":"Upi","amount":300},{"method":"Cash","amount":1220}]' }, 'sale', false, root, layout);
        const payment = root.find('.print-invoice-payment-mode').text();
        assert.match(payment, /UPI.*300\.00/);
        assert.match(payment, /Cash.*1,?220\.00/);
        dom.window.close();
    });
    test(layout + ': saved branding, QR, content and live totals use the print template', () => {
        const { dom, $, branch, data, preview } = till();
        const before = $('.print-modal-body').html();
        const result = $('<div>').html(preview.documentFor(branch, data, layout));
        assert.equal(result.find('.print_store_name').text(), 'My Shop');
        assert.equal(result.find('.printlogoimage img, #printlogoimage img').attr('src'), logo);
        assert.equal(result.find('.receipt-footer-image img').attr('src'), qr);
        assert.equal(result.find('.receipt-footer-image').length, 1);
        assert.equal(result.find('.footer-image-caption').text(), branch.footer_image_caption);
        assert.equal(result.find('.footer-content').text(), branch.footer_print);
        assert.match(result.text(), /Gift Wrap Roll/);
        assert.match(result.find('.print-total').text(), /1,520\.00/);
        assert.match(result.text(), /Delivery/);
        assert.match(result.text(), /Handle with care/);
        assert.equal(result.find('.receipt-brand-url').text(), 'https://www.posnic.com');
        assert.equal(result.find('.print-title').text(), 'BILL');
        assert.equal(result.find('.print_view_id')[0].style.display, 'none');
        assert.equal($('.print-modal-body').html(), before, 'Print modal was mutated');
        assert.equal($('#tax').text(), '30.00', 'Cart was mutated');
        if (layout === 'a4') {
            assert.match(result.text(), /Payment due today/);
            assert.equal(result.find('.a4-invoice-extras img').attr('src'), logo);
            assert.equal(result.find('.lineitem_price')[0].style.display, 'none');
        }
        dom.window.close();
    });
}

test('custom template order and styles survive; disabled logo and customer stay hidden', () => {
    const { dom, $, branch, data, preview } = till();
    branch.thermal_body_print = '<div class="custom" style="border:2px solid blue">Shop design</div>' + thermal;
    data.print_logoimg = false;
    data.customer_print = false;
    const result = $('<div>').html(preview.documentFor(branch, data, '80'));
    assert.equal(result.find('#receipt_wrapper').children().first().attr('class'), 'custom');
    assert.equal(result.find('.custom').attr('style'), 'border:2px solid blue');
    assert.equal(result.find('.branch_image')[0].style.display, 'none');
    assert.equal(result.find('.hide_customer_details')[0].style.display, 'none');
    dom.window.close();
});

test('a saved QR removal wins over the image still held in the browser cache', () => {
    const { dom, win, $, branch, data, preview } = till();
    const get = win.PosnicPro.local.get;
    win.PosnicPro.local.get = (key) => key === 'footer_image' ? qr : get(key);
    data.footer_image = '';
    const result = $('<div>').html(preview.documentFor(branch, data, '80'));
    assert.equal(result.find('.receipt-footer-image').length, 0);
    assert.equal(preview.rawData(result.html()).footerImage, undefined);
    dom.window.close();
});

for (const layout of ['80', 'a4']) {
    test(layout + ' receipt treats customer details, item names and notes as literal text', () => {
        const { dom, $, branch, data, preview } = till();
        const text = '<b>Customer & shop</b>';
        Object.assign(data, { customer_name: text, customer_phone: text, customer_email: text,
            customer_address: text, sales_description: text + '\nSecond line' });
        data.items[0].item_name = '<b>Gift & Wrap</b>';
        const result = $('<div>').html(preview.documentFor(branch, data, layout));
        for (const field of ['name', 'phone', 'email', 'address']) {
            assert.equal(result.find('.print-' + field).text(), text);
            assert.equal(result.find('.print-' + field + ' b').length, 0);
        }
        assert.equal(result.find('.print-sale-notes').text(), text + '\nSecond line');
        assert.equal(result.find('.print-sale-notes b').length, 0);
        const item = result.find(layout === 'a4' ? '.article' : '.invoice-content-heading').first();
        assert.equal(item.text(), '<b>Gift & Wrap</b>');
        assert.equal(item.find('b').length, 0);
        dom.window.close();
    });
}

test('cart reads numeric amounts, fractional quantities and product names without edit controls', () => {
    const { dom, win, $, branch, preview } = till();
    win.PosnicPro.sales.SaleTableLineItems = { A: { tax: 2, tax_name: '4811', hsn_code: '1234' } };
    $('body').append('<input id="sales_new_customer_name" value="Sam"><input id="sales_new_customer_gst_number" value="GST123"><input id="grand_total" value="1500">' +
        '<span id="sales_new_subtotal">1,500.00</span><span id="extraDisc">10</span><span id="percentIcon"></span>' +
        '<span id="RoundOff">-0.45</span><span id="discount_sale_amount">20.00</span>' +
        '<table id="sales_new_items_table"><tbody><tr><td id="addSalesLineItemName_A" data-id="Gift &amp; Wrap">Gift &amp; Wrap<button>Edit</button></td>' +
        '<td><input id="touchsale_item_qtyA" value="1.5"></td><td id="addSalesLineItemUnit_A">kg</td>' +
        '<td id="addSalesLineItemPrice_A">1,000.00</td><td></td><td id="addSalesLineItemTax_A">2%</td>' +
        '<td id="addSalesLineTotal_A">1,530.00</td><td></td><td>A</td>' +
        '<td id="addSalesLineItemSellingPrice_A">1020</td><td id="addSalesLineItemTaxType_A">Inc</td></tr></tbody></table>');
    const result = preview.cartData(branch);
    assert.equal(result.items_total, 1240);
    assert.equal(result.items_subtotal, 1500);
    assert.equal(result.sale_extra_discount, 150);
    assert.equal(result.round_off, -0.45);
    assert.equal(result.items[0].item_name, 'Gift & Wrap');
    assert.equal(result.items[0].item_price, 1020, 'Inclusive price was stripped of tax twice');
    assert.equal(result.items[0].tax_name, '4811');
    assert.equal(result.items[0].hsn_code, '1234');
    assert.equal(result.items[0].item_quantity, 1.5);
    assert.equal(result.items[0].total_amount, 1530);
    assert.equal(result.sales_id, '');
    assert.equal(result.customer_gst_number, 'GST123');
    dom.window.close();
});

test('late loads cannot replace a return summary and a failed load keeps totals available', () => {
    const { dom, win, $, preview } = till();
    let success;
    win.PosnicPro.get = (_request, done) => { success = done; };
    preview.show();
    win.PosnicPro.sales.SaleAction = 'return';
    preview.show();
    success({ type: 'error' });
    assert.equal($('#tender_receipt_preview').text(), '');
    assert.notEqual($('#tender_amount_list')[0].style.display, 'none');
    win.PosnicPro.sales.SaleAction = 'add';
    preview.show();
    success({ type: 'error' });
    assert.match($('#tender_receipt_preview').text(), /Retry/);
    assert.notEqual($('#tender_amount_list')[0].style.display, 'none');
    dom.window.close();
});

test('browser preview loads its stylesheet and relative logo without a configured baseUrl', async () => {
    const { dom, win, $, branch, preview } = till();
    delete win.PosnicPro.baseUrl;
    branch.logo = '/uploads/shop.png';
    win.PosnicPro.paperCss = () => '';
    win.PosnicPro.get = (_request, done) => done({ type: 'success', data: branch });
    let cssUrl;
    $.ajax = (request) => {
        cssUrl = request.url;
        return $.Deferred().resolve('@media print { body { color: black; } }').promise();
    };
    preview.show();
    // Wait for the observable result: a fixed 50 ms races jQuery's deferred
    // stylesheet load when the complete desktop suite runs concurrently.
    const deadline = Date.now() + 2000;
    while (!$('#tender_receipt_preview iframe').attr('srcdoc') && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(cssUrl, 'http://localhost/static/pages/print.css');
    const html = $('#tender_receipt_preview iframe').attr('srcdoc');
    assert.ok(html, $('#tender_receipt_preview').text());
    assert.match(html, /<base href="http:\/\/localhost\/">/);
    assert.match(html, /@media all/);
    assert.equal(preview.rawData(html).logo.src, 'http://localhost/uploads/shop.png');
    assert.equal(preview.rawData(html).footerImage.src, qr);
    dom.window.close();
});

test('desktop preview decodes actual receipt bytes, including logo, QR and euro glyph', () => {
    const { renderSale } = require('../src/escpos-receipt');
    const { parse, asLines } = require('../src/escpos-preview');
    const { dom, branch, data, preview } = till();
    const raw = preview.rawData(preview.documentFor(branch, data, '80'));
    assert.equal(raw.logo.src, logo);
    assert.equal(raw.footerImage.src, qr);
    assert.equal(raw.billNo, '', 'Unsaved sale has a fake receipt number');
    assert.equal(raw.total, 1520);
    assert.equal(raw.title, 'BILL', 'Customer section replaced the document title');
    assert.equal(raw.footer.split('\n').at(-1), 'https://www.posnic.com');
    // Already-rasterised one-byte images exercise the actual byte parser.
    raw.logo = { width: 8, height: 1, data: 'gA==' };
    raw.footerImage = { width: 8, height: 1, data: '/w==' };
    raw.currency = '€';
    const doc = parse(renderSale(raw, { paperWidth: '58' }), 32);
    assert.equal(doc.columns, 32);
    assert.equal(doc.rows.filter(row => row.kind === 'raster').length, 2);
    assert.match(asLines(doc).join('\n'), /€1520\.00/);
    assert.match(asLines(doc).join('\n'), /Exchanges within seven days/);
    assert.equal(doc.rows.filter(row => row.kind === 'text' && row.text.includes('Gift')).length, 1);
    dom.window.close();
});

test('print names keep short names once and truncate long names at the configured limit', () => {
    const { dom, win } = till();
    assert.equal(win.PosnicPro.textOverflowPrintEllipsis('Gift Wrap', 40, true), 'Gift Wrap');
    assert.equal(win.PosnicPro.textOverflowPrintEllipsis('Gift Wrap', 4, true), 'Gift...');
    assert.equal(win.PosnicPro.textOverflowPrintEllipsis('Gift Wrap', 0, true), 'Gift Wrap');
    dom.window.close();
});

test('the guarded desktop preview handler never contacts hardware or opens the drawer', async () => {
    const vm = require('node:vm');
    const { createRequire } = require('node:module');
    const load = createRequire(path.join(__dirname, '..', 'src', 'hardware-ipc.js'));
    const handlers = new Map();
    const mod = { exports: {} };
    vm.runInNewContext(read('src/hardware-ipc.js'), {
        module: mod, console: { log() {}, error() {} }, global: {}, process, setTimeout() {},
        require(name) {
            if (name === 'electron') return {
                app: { getPath: () => path.join(__dirname, 'fixtures', 'no-user-data') },
                ipcMain: { handle: (key, handler) => handlers.set(key, handler) }
            };
            if (name === './essae-weight-reader') return {};
            if (name === './receipt-log') assert.fail('Preview logged a print');
            return load(name);
        }
    });
    const hardware = new Proxy({}, { get() { assert.fail('Preview touched hardware'); } });
    mod.exports.setupHardwareIPC(hardware);
    const preview = handlers.get('printer:preview-receipt');
    assert.equal(typeof preview, 'function');
    const doc = await preview({ senderFrame: { url: 'http://localhost:5555/dashboard.html' } },
        { storeName: 'Shop', total: 25, items: [] }, { paperWidth: '58', openDrawer: true });
    assert.equal(doc.columns, 32);
    assert.ok(doc.rows.some(row => row.text && row.text.includes('25.00')));
    await assert.rejects(async () => preview({ senderFrame: { url: 'https://example.com/' } }, {}, {}));
});

for (const layout of ['80', '58', 'a4']) {
    for (const digits of [0, 2, 3]) {
        test(layout + ': transferred receipt uses saved total and currency digits ' + digits, () => {
            const { dom, win, $, branch, data, preview } = till();
            const factor = 10 ** digits;
            const base = digits === 3 ? 33.334 : digits === 2 ? 33.34 : 34;
            const tax = digits === 3 ? 1.667 : digits === 2 ? 1.67 : 2;
            const round = 1 / factor;
            data.items[0].item_quantity = 1;
            data.items[0].item_price = 100 / 3;
            data.items[0].total_amount = base + tax;
            data.transferred_bill = { currencyDigits: digits, subTotal: base, total: base + tax + round,
                discount: 0, roundOff: round, taxes: [{ name: 'Tax', amount: tax }],
                items: [{ name: 'Gift Wrap Roll', qty: '1', amount: base }] };
            const before = JSON.stringify(data);
            const result = $('<div>').html(preview.documentFor(branch, data, layout));
            assert.ok(result.find('.print-total').text().includes((base + tax + round).toFixed(digits)));
            assert.ok(result.find('.print-subtotal').text().includes(base.toFixed(digits)));
            if (layout !== 'a4') {
                assert.ok(result.find('.item-total').text().includes(base.toFixed(digits)));
                const raw = win.PosnicPro.receiptData(result.html());
                assert.equal(raw.currencyDigits, digits);
                assert.equal(raw.taxes.reduce((sum, row) => sum + row.amount, 0), tax);
                assert.equal(raw.total, Number((base + tax + round).toFixed(digits)));
                raw.logo = null; raw.footerImage = null;
                const bytes = require('../src/escpos-receipt').renderSale(raw, { paperWidth: layout });
                assert.ok(Buffer.from(bytes).toString('latin1').includes(raw.total.toFixed(digits)));
            }
            assert.equal(JSON.stringify(data), before, 'Receipt changed saved input');
            dom.window.close();
        });
    }
}

for (const layout of ['80', '58', 'a4']) {
    test(layout + ': transferred GST keeps unequal split tax amounts and separate preparations', () => {
        const { dom, win, $, branch, data, preview, settings } = till();
        settings.gst_action = 'enable'; data.gst = 'enable';
        data.branch_gstin_number = '33ABCDE1234F1Z5';
        data.items = [0, 1].map(index => ({ ...data.items[0], item_name: 'Corn ' + index,
            item_quantity: 1, item_price: 100 / 3, total_amount: 35,
            tax: 5, cgst_tax: 0.84, sgst_tax: 0.83 }));
        data.transferred_bill = { currencyDigits: 2, subTotal: 66.67, total: 70,
            discount: 0, roundOff: 0, taxes: [{ name: 'CGST 2.5%', amount: 1.67 }, { name: 'SGST 2.5%', amount: 1.66 }],
            items: [{ name: 'Corn 0', qty: '1', amount: 33.34 }, { name: 'Corn 1', qty: '1', amount: 33.33 }] };
        const result = $('<div>').html(preview.documentFor(branch, data, layout));
        if (layout === 'a4') {
            const values = result.find('.lineitem_total .number').map((_i, node) => $(node).text()).get();
            assert.deepEqual(values, ['33.34', '33.33']);
            assert.ok(result.find('#tax_print_hide').text().includes('1.67'));
            assert.ok(result.find('#tax_print_hide').text().includes('1.66'));
        } else {
            const raw = win.PosnicPro.receiptData(result.html());
            assert.deepEqual(Array.from(raw.items, item => item.amount), [33.34, 33.33]);
            assert.deepEqual(Array.from(raw.taxes, row => row.amount), [1.67, 1.66]);
            assert.equal(raw.total, 70);
        }
        dom.window.close();
    });
}

test('custom transferred receipt without a tax-detail block retains tax summary', () => {
    const { dom, win, $, branch, data, preview } = till();
    const template = $('<div>').html(branch.thermal_body_print);
    template.find('.tax_detail_print_hideShow').remove();
    branch.thermal_body_print = template.html();
    data.thermal_body_print = template.html();
    data.transferred_bill = { currencyDigits: 2, subTotal: 100, total: 105, discount: 0,
        roundOff: 0, taxes: [{ name: 'Tax', amount: 5 }], items: [{ name: 'Corn', qty: '1', amount: 100 }] };
    const html = preview.documentFor(branch, data, '80');
    const raw = win.PosnicPro.receiptData(html);
    assert.deepEqual(Array.from(raw.taxes, row => row.amount), [5]);
    dom.window.close();
});

test('amount in words carries rounded paise into the next rupee', () => {
    const { dom, win } = till();
    assert.equal(win.PosnicPro.sales.view._amountInWords(1.999), 'Two Rupees Only');
    assert.equal(win.PosnicPro.sales.view._amountInWords(1.01), 'One Rupee and One Paisa Only');
    dom.window.close();
});

test('a transferred foreign-currency invoice never labels its total as rupees', () => {
    const { dom, $, branch, data, preview, settings } = till();
    settings.gst_action = 'enable';
    data.transferred_bill = { currencyCode: 'KWD', currencyDigits: 3, subTotal: 1,
        total: 1.001, discount: 0, roundOff: 0.001, taxes: [],
        items: [{ name: 'Corn', qty: '1', amount: 1 }] };
    const result = $('<div>').html(preview.documentFor(branch, data, 'a4'));
    assert.ok(!/Rupee|Paise|Paisa/.test(result.text()));
    assert.ok(result.find('.print-total').text().includes('1.001'));
    dom.window.close();
});

for (const country of ['United Kingdom', 'India']) {
    test(country + ': tax registration label follows the store country in thermal and A4 previews', () => {
        const {dom, $, branch, data, preview} = till();
        Object.assign(branch,{country,branch_gstin_number:'464448078'});
        Object.assign(data,branch);
        for(const format of ['80','58','a4']) {
            const result=$('<div>').html(preview.documentFor(branch,data,format));
            assert.match(result.text(),country==='India'?/GSTIN:/:/VAT No\.:/);
            if(country!=='India') assert.doesNotMatch(result.text(),/GSTIN/);
            assert.equal(result.find('.print_store_gst').first().attr('data-tax-label'),country==='India'?'GSTIN':'VAT No.');
        }
        dom.window.close();
    });
}

test('visible preview refreshes current customer and totals, rejecting an older response', async () => {
    const { dom, win, $, branch, preview } = till();
    $.expr.pseudos.visible = () => true;
    $('body').append('<input id="sales_new_customer_name" value="Old customer"><input id="sales_new_customer_phone" value="111">');
    branch.receipt_designs = { defaultFormat: '112' };
    const requests = [], rendered = [];
    win.PosnicPro.get = (_request, done) => requests.push(done);
    win.PosnicPro.receiptDesigner = { render(data) { rendered.push(data); return '<section data-receipt-design="112">Updated</section>'; } };
    preview.show();
    $('#sales_new_customer_name').val('Latest customer').trigger('change');
    $('#sales_new_customer_phone').val('222').trigger('input');
    $('.tendered_total').text('99.00');
    requests[0]({ type: 'success', data: branch });
    assert.equal(rendered.length, 0, 'old branch response cannot mount stale content');
    const deadline = Date.now() + 2000;
    while (requests.length < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(requests.length, 2, 'rapid changes coalesce into one refresh');
    requests[1]({ type: 'success', data: branch });
    while (!rendered.length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(rendered[0].customer_name, 'Latest customer');
    assert.equal(rendered[0].customer_phone, '222');
    assert.equal(rendered[0].items_total, 99);
    const frame = $('#tender_receipt_preview iframe'); frame.trigger('load');
    assert.equal(frame.css('width'), '393px', '112mm preview uses its own printable width');
    dom.window.close();
});

test('final printing retrieves the saved sale before rendering the receipt', () => {
    const { dom, win } = till();
    let done, request, printed;
    win.PosnicPro.get = (url, callback) => { request = url; done = callback; };
    win.PosnicPro.receiptDesigner = { printSale(data) { printed = data; } };
    win.PosnicPro.sales.view.printSale('saved-id', 'sale');
    assert.equal(request, 'sales/saved-id'); assert.equal(printed, undefined);
    const saved = { sales_id: 'INV-123', customer_name: 'Saved customer', items_total: 99, payment_mode: 'Cash' };
    done({ type: 'success', data: saved });
    assert.equal(printed, saved);
    dom.window.close();
});

for (const layout of ['80', '58', 'a4']) {
    test(layout + ': fractional receipt total retains three decimal places', () => {
        const { dom, $, branch, data, preview } = till();
        data.items[0].item_quantity = 0.605;
        const result = $('<div>').html(preview.documentFor(branch, data, layout));
        assert.equal(result.find('.total-noof-item').text().trim(), '0.605');
        dom.window.close();
    });
}

test('completed receipt keeps the billed customer and total when the next cart resets', async t => {
    const { dom, win, $, branch, preview } = till();
    t.after(() => dom.window.close());
    $.expr.pseudos.visible = el => !el.hidden;
    $('body').append('<input id="sales_new_customer_name" value="Sample"><div id="newsalespage" hidden></div>');
    branch.receipt_designs = { defaultFormat: '112' };
    const requests = [], rendered = [];
    win.PosnicPro.get = (_request, done) => requests.push(done);
    win.PosnicPro.receiptDesigner = { render(data) { rendered.push(data); return '<section data-receipt-design="112">Bill</section>'; } };
    preview.show();
    $('#newsalespage').prop('hidden', false);
    $('#sales_new_customer_name').val('Walk-in').trigger('change');
    $('.tendered_total').text('0');
    requests[0]({ type:'success', data:branch });
    await new Promise(resolve => setTimeout(resolve, 240));
    assert.equal(requests.length, 1);
    assert.equal(rendered[0].customer_name, 'Sample');
    assert.equal(rendered[0].items_total, 1240);
    $('#newsalespage').prop('hidden', true);
    preview.show();
    requests[1]({ type:'success', data:branch });
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(rendered[1].customer_name, 'Walk-in');
});

test('offscreen payment sidebar ignores pending and subsequent cart changes', async () => {
    const { dom, win, $, preview } = till();
    try {
        $.expr.pseudos.visible = () => true;
        $('body').append('<div class="sidebarview" id="infobar-settings-sidebar-tender-details"><div id="tenderpage"></div></div><input id="sales_description">');
        let reads = 0;
        win.PosnicPro.get = () => { reads++; };
        preview.show();
        $('#sales_description').trigger('input');
        $('#infobar-settings-sidebar-tender-details').removeClass('sidebarview');
        $('.tendered_total').text('42');
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.equal(reads, 1);
    } finally { dom.window.close(); }
});

test('legacy thermal receipt sends one discount and zero rounding to the printer', () => {
    const { dom, win, branch, data, preview } = till();
    const html = preview.documentFor(branch, {...data, items_subtotal:8760, items_total:7884, discount:0,
        sale_extra_discount:1314, round_off:0}, '80');
    const raw = win.PosnicPro.receiptData(html);
    assert.equal(raw.discount,1314);
    assert.equal(Number(raw.roundOff),0);
    const printed = require('../src/escpos-receipt').renderSale(raw).toString('latin1');
    assert.match(printed,/Discount[^\n]*1,?314/);
    assert.doesNotMatch(printed,/Extra discount|Round off|Adjustments/i);
    dom.window.close();
});
for (const layout of ['58', '80', 'a4']) {
    test(layout + ': legacy preview hides setup markers and keeps real shop details', () => {
        const { dom, $, branch, data, preview } = till();
        function render(header, print, location, contacts = {}) {
            const details = { ...contacts, header_print: header, printing_address: print, store_address: location };
            return $('<div>').html(preview.documentFor({ ...branch, ...details }, { ...data, ...details }, layout));
        }
        const empty = render(' default ', ' Not provided ', '');
        assert.doesNotMatch(empty.text(), /not provided|default/i);
        assert.equal(empty.find('.print_store_address').text(), '');
        const phone = empty.find('.print_store_telephone').parent();
        assert.equal(phone.css('display'), 'none');
        assert.equal(empty.find('.print_store_email').parent().css('display'), 'none');
        const populated = render('', '', '', { store_alternativephone: '5550123', store_email: 'shop@example.org' });
        const telephone = populated.find('.print_store_telephone').parent();
        assert.notEqual(telephone.css('display'), 'none');
        assert.match(telephone.text(), /5550123/);
        assert.equal(populated.find('.print_store_email').text(), 'shop@example.org');
        const fallback = render('<p>DEFAULT</p>', 'Not provided', '12 Market Road');
        assert.equal(fallback.find('.header-content').text(), '');
        assert.equal(fallback.find('.print_store_address').text(), '12 Market Road');
        const custom = render('Default Market', '8 Default Lane', 'Other');
        assert.equal(custom.find('.header-content').text(), 'Default Market');
        assert.equal(custom.find('.print_store_address').text(), '8 Default Lane');
        dom.window.close();
    });
}

for (const layout of ['58', '80', '112', 'a4']) {
    test(layout + ': branch opt-in shows MRP and real savings exactly once', () => {
        const { dom, $, branch, data, preview } = till();
        const receipt = { ...data, items_total: 1750, discount: 50, items: [
            { ...data.items[0], receipt_mrp: 1000, item_quantity: 2, total_amount: 1800 }
        ] };
        const render = changes => $('<div>').html(preview.documentFor(branch, { ...receipt, ...changes }, layout));
        assert.equal(render({}).find('.receipt-savings').length, 0);
        const shown = render({ print_savings: true });
        assert.match(shown.find('.receipt-savings').text(), /You saved.*250\.00/);
        assert.doesNotMatch(shown.find('.receipt-savings').text(), /MRP|Price|Gift Wrap/);
        assert.equal(shown.text().split('Gift Wrap Roll').length, 2);
        const header = shown.find(layout === 'a4' ? 'th.lineitem_qty' : '.invoice-table .item-qty').first();
        const qty = layout === 'a4' ? header : header.parent();
        assert.equal(qty.next().text().trim(), 'MRP');
        assert.equal(qty.next().next().text().trim(), 'Price');
        assert.match(shown.find('.receipt-mrp').last().text(), /1,?000\.00/);
        const native = preview.rawData(shown.html());
        if (layout !== 'a4') {
            assert.equal(native.items[0].mrp, 1000);
            assert.equal(native.items[0].sellingPrice, 900);
            assert.equal(native.items[0].amount, 1800);
        }
        assert.match(native.savings.highlight, /You saved.*250\.00/);
        assert.doesNotMatch(native.footer, /You saved/);
        for (const changes of [{ items_total: 2000 }, { items_return: [{}] }, { items: data.items }]) {
            assert.equal(render({ print_savings: true, ...changes }).find('.receipt-savings').length, 0);
        }
        dom.window.close();
    });
}

test('failed thermal preview keeps a labelled browser receipt and retries only on request', async () => {
    const { dom, win, $, branch, preview } = till();
    let calls = 0;
    win.PosnicPro.paperCss = () => '';
    win.PosnicPro.get = (_request, done) => done({ type: 'success', data: branch });
    $.ajax = () => $.Deferred().resolve('body{color:black}').promise();
    win.electronAPI = { printer: { previewReceipt: async () => {
        calls++;
        throw new Error('Empty paint');
    } } };
    try {
        preview.show();
        for (let i = 0; i < 2; i++) {
            const deadline = Date.now() + 2000;
            while (!$('.tender-preview-recovery').length && Date.now() < deadline)
                await new Promise(resolve => setTimeout(resolve, 10));
            assert.equal(calls, i + 1);
            assert.equal($('.tender-preview-recovery [role=status]').text(), 'Browser · Preview');
            assert.equal($('#tender_receipt_preview iframe').length, 1);
            assert.equal($('.tender-preview-recovery button').text(), 'Retry · Sale print preview');
            if (!i) $('.tender-preview-recovery button').trigger('click');
        }
    } finally { dom.window.close(); }
});
for (const layout of ['80', '58', 'a4']) {
    test(layout + ': three-decimal totals survive tender preview and reprint after a branch change', () => {
        const { dom, win, $, branch, data, preview } = till();
        try {
            win.PosnicPro.sales.currencyDigits = 3;
            const snapshot = preview.cartData(branch);
            assert.equal(snapshot.currencyDigits, 3);
            const bill = { ...data, currencyDigits: snapshot.currencyDigits, items_total: 40.125,
                items_subtotal: 40.125, tax: 0, charges: [], sale_extra_discount: 0 };
            const html = $('<div>').html(preview.documentFor(branch, bill, layout));
            assert.match(html.find('.print-total').text(), /40\.125/);
            win.PosnicPro.sales.currencyDigits = 2;
            for (const precision of [{currencyDigits: 3}, {currencyDigits: undefined, receipt_currency_digits: 3}]) {
                const root = $('<div>').html('<div class="print-modal-body print-modal-a4-body">' +
                    (layout === 'a4' ? a4 : thermal) + '</div>');
                win.PosnicPro.sales.view.renderSaleDocument({ ...bill, ...precision, sales_id: 'S-2',
                    payment_status: 'Paid', multi_payment: { Cash: 40.125 } }, 'sale', false, root, layout);
                assert.match(root.find('.print-total').text(), /40\.125/);
                assert.match(root.find('.print-invoice-payment-mode').text(), /40\.125/);
            }
        } finally { dom.window.close(); }
    });
}

test('counter receipt preview follows the checkout instant and outlet date order', () => {
    const { dom, win, $, branch, preview, settings } = till();
    try {
        win.eval(read('frontend/static/script/js/moment-timezone-with-data.min.js'));
        const sales = read('frontend/static/script/js/modules/js/sales.js');
        const start = sales.indexOf('PosnicPro.sales.checkoutDate = function');
        win.eval(sales.slice(start, sales.indexOf('\n};', start) + 3));
        win.PosnicPro.timeZone = () => 'America/New_York';
        win.moment.now = () => Date.parse('2026-12-26T02:14:38Z');
        settings.client_dateformat = 'mm/dd/yyyy';
        const picker = $('<input id="time-format">').appendTo('body');
        const stamp = () => preview.cartData(branch).created_date;
        picker.val('2026/12/25 09:14 PM');
        assert.equal(stamp(), '12/25/2026 9:14 PM');
        settings.client_dateformat = 'dd/mm/yyyy';
        picker.val('2026/07/15 12:05 AM');
        assert.equal(stamp(), '15/07/2026 12:05 AM');
        settings.allow_sale_date_edit = 'false';
        assert.equal(stamp(), '25/12/2026 9:14 PM');
        win.moment.now = () => Date.parse('2026-11-01T06:24:34Z');
        assert.equal(stamp(), '01/11/2026 1:24 AM');
        win.PosnicPro.timeZone = () => 'Asia/Kolkata';
        assert.equal(stamp(), '01/11/2026 11:54 AM');
        picker.addClass('commonEditDate').val(win.moment('2026-07-15T02:00:00Z').format('YYYY/MM/DD hh:mm A'));
        assert.equal(stamp(), '15/07/2026 7:30 AM');
        win.PosnicPro.sales.paymentOnlyMode = true;
        win.PosnicPro.sales.EditRecentSaleParams = { created_date: 'original' };
        assert.equal(stamp(), 'original');
    } finally { dom.window.close(); }
});

test('percentage bill discount prints the rate and subtracts money only once', () => {
    const { dom, win, branch, data, preview } = till();
    const bill = { ...data, items_subtotal: 1200, items_total: 1000, discount: 0, tax: 0,
        extra_discount_type: 'percent', extra_discount: 16.6666666667, sale_extra_discount: 200, round_off: 0 };
    for (const format of ['58', '80', 'a4']) {
        const html = preview.documentFor(branch, bill, format);
        assert.match(html, /16\.67%/);
        if (format === 'a4') continue;
        const raw = win.PosnicPro.receiptData(html);
        assert.equal(raw.discount, 200);
        assert.equal(raw.discountPercent, 16.67);
        assert.equal(raw.percentageAmount, 200);
        const mixed = require('../src/escpos-receipt').renderSale({ ...raw, discount: 250 }).toString('latin1');
        assert.match(mixed, /Discount[^\n]*50[\s\S]*Discount \(16\.67%\)[^\n]*200/);
        assert.match(require('../src/escpos-receipt').renderSale(raw).toString('latin1'), /Discount \(16\.67%\)[^\n]*200/);
    }
    dom.window.close();
});
