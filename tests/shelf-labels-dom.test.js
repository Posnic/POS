const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const root = path.resolve(__dirname, '..');
const script = name => fs.readFileSync(path.join(root, 'frontend/static/script/js', name), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(failBulk = false, noBarcode = false, delayedBulk = false, pages = false) {
    const dom = new JSDOM(fs.readFileSync(path.join(root, 'frontend/modules/items.html'), 'utf8'), { runScripts: 'outside-only', url: 'https://labels.example/' });
    const w = dom.window;
    // jsdom lacks canvas text measurement; barcode encoding and SVG rendering remain real.
    w.HTMLCanvasElement.prototype.getContext = () => ({ measureText: text => ({ width: String(text).length * 6 }) });
    w.eval(script('jquery.min.js'));
    w.TextEncoder = require('node:util').TextEncoder;
    w.eval(script('JsBarcode.all.min.js'));
    w.eval(script('vendor/label-qr.js'));
    const $ = w.jQuery;
    $.fn.modal = function () { this.addClass('show'); return this; };
    const items = Array.from({ length: pages ? 60 : 30 }, (_, i) => ({ _id: String(i), name: 'Product ' + i, barcode_id: noBarcode ? '' : '7622202828256', label_price: 1.75, mrp_price: '2.50', label_currency_digits: 2 }));
    let releaseBulk;
    const requests = [];
    w.PosnicPro = {
        i18n: { t: (_key, fallback) => fallback },
        local: { get: key => ({ branchname: 'Test Shop', currencySign: '£' })[key] },
        listFilter: { legacyFilters: () => ({ category: 'test' }) }, items: {},
        get: (params, ok, fail) => {
            requests.push(params);
            const answer = () => {
                if (params.url.startsWith('categories')) return ok({ suggestions: [] });
                if (params.url === 'items/0') return ok({ type: 'success', data: items[0] });
                if (failBulk && params.data.limit === 100) return fail();
                const start = (params.data.page - 1) * params.data.limit;
                ok({ type: 'success', data: { list: items.slice(start, start + params.data.limit), total: items.length, total_pages: Math.ceil(items.length / params.data.limit) } });
            };
            if (delayedBulk && params.data.limit === 100) releaseBulk = answer;
            else queueMicrotask(answer);
        }
    };
    let printed;
    w.printJS = options => { printed = options; };
    w.eval(script('core/shelf-labels.js'));
    $('#sl-width').val(63); $('#sl-height').val(33);
    $('#bar-fontSize').val(10); $('#barcodeLabelType').val('EAN13');
    $('#bar-height').val(30); $('#bar-width').val(1);
    return { dom, w, $, requests, release: () => releaseBulk(), next: () => $('#sl-next-step').trigger('click'), selectAll: async () => { $('#sl-all').prop('checked', true).trigger('change'); await tick(); }, getPrint: () => printed };
}

test('currency symbols stay with all label prices while text codes retain a separator', () => {
    const { dom, w } = setup();
    try {
        const item = { name: 'Hat', label_price: 40, mrp_price: 50, label_currency_digits: 2 };
        for (const [currency, prefix] of [[' $ ', '$'], ['US$', 'US$'], ['₹', '₹'], ['USD', 'USD '], ['', '']]) {
            const render = extra => w.PosnicShelfLabels.label(w.document, item, { currency, ...extra });
            const regular = render({ mrp: true, discount: true });
            assert.equal(regular.querySelector('.sl-price').textContent, prefix + '40.00');
            assert.equal(regular.querySelector('.sl-mrp').textContent, 'MRP ' + prefix + '50.00');
            assert.equal(regular.querySelector('.sl-saving').textContent, 'Save ' + prefix + '10.00');
            const offer = render({ percent: 10, offerStyle: 'compare' });
            assert.equal(offer.querySelector('.sl-original').textContent, prefix + '40.00');
            assert.equal(offer.querySelector('.sl-price').textContent, prefix + '36.00');
        }
    } finally { dom.window.close(); }
});

test('no-MRP percentage styles handle currency precision and reject ineffective offers', () => {
    const { dom, w } = setup();
    try {
        function render(price, digits, percent, offerStyle) {
            return w.PosnicShelfLabels.label(w.document, { name:'Hat', label_price:price, label_currency_digits:digits },
                { currency:'$', percent, offerStyle });
        }
        const compact = render(100, 0, 12.5, 'compact');
        assert.equal(compact.querySelector('.sl-price').textContent, '$88');
        assert.equal(compact.querySelector('.sl-mrp'), null);
        const saving = render(4.125, 3, 10, 'saving');
        assert.equal(saving.querySelector('.sl-saving').textContent, 'Save $0.412');
        assert.equal(saving.querySelector('.sl-price').textContent, '$3.713');
        assert.equal(render(10, 2, 100, 'compact').querySelector('.sl-price').textContent, '$0.00');
        assert.throws(() => render(0.01, 2, 10, 'compare'), /does not reduce/);
    } finally { dom.window.close(); }
});

for (const paper of ['a4', 'roll']) {
    test('percentage offer uses selling price once and never carries over on ' + paper, async () => {
        const { dom, w, $, next, getPrint } = setup(false, true);
        try {
            await w.PosnicShelfLabels.open('0'); await tick(); next();
            $('#sl-paper').val(paper).trigger('change');
            $('#sl-mrp,#sl-discount,#sl-promo').prop('checked', true).trigger('change');
            for (const value of ['', '-1', '0', '5.123', '101']) {
                $('#sl-percent').val(value).trigger('input');
                assert.match($('#sl-status').text(), /discount/);
            }
            $('#sl-message').val('Christmas offer').trigger('input');
            $('#sl-percent').val('10').trigger('input');
            assert.equal($('#sl-sample .sl-price').first().text(), '£1.58');
            assert.equal($('#sl-sample .sl-original').first().text(), '£1.75');
            assert.doesNotMatch($('#sl-sample').text(), /MRP/);
            next(); next(); await w.PosnicShelfLabels.print(false);
            const html = getPrint().printable;
            assert.match(html, /10% OFF/);
            assert.match(html, /Christmas offer/);
            assert.match(html, /£1.58/);
            assert.doesNotMatch(html, /MRP|<svg/);
            await w.PosnicShelfLabels.open('0'); await tick(); next();
            assert.equal($('#sl-promo').prop('checked'), false);
            assert.equal($('#sl-sample .sl-price').first().text(), '£1.75');
        } finally { dom.window.close(); }
    });

    test('batch messages are plain text, movable and cleared on reopen on ' + paper, async () => {
        const { dom, w, $, next, getPrint } = setup(false, true);
        try {
            await w.PosnicShelfLabels.open('0'); await tick(); next();
            $('#sl-paper').val(paper).trigger('change');
            $('#sl-message').val('   ').trigger('input');
            assert.equal($('#sl-sample .sl-message').length, 0);
            const note = 'Christmas offer <b> & more';
            $('#sl-message').val(note).trigger('input');
            assert.equal($('#sl-sample .sl-label').first().children().first().text(), note);
            $('#sl-message-below').prop('checked', true).trigger('change');
            next();
            assert.equal($('#sl-preview .sl-label').first().children().last().text(), note);
            next(); await w.PosnicShelfLabels.print(false);
            const output = new JSDOM(getPrint().printable);
            const message = output.window.document.querySelector('.sl-label .sl-message:last-child');
            assert.equal(message.textContent, note);
            assert.equal(message.children.length, 0);
            output.window.close();
            await w.PosnicShelfLabels.open('0'); await tick(); next();
            assert.equal($('#sl-message').val(), '');
            assert.equal($('#sl-sample .sl-message').length, 0);
        } finally { dom.window.close(); }
    });

    test('MRP is opt-in and survives preview, print and reopening on ' + paper, async () => {
        const { dom, w, $, next, getPrint } = setup();
        try {
            await w.PosnicShelfLabels.open('0'); await tick(); next();
            $('#sl-paper').val(paper).trigger('change');
            assert.equal($('#sl-mrp').is(':checked'), false);
            assert.doesNotMatch($('#sl-sample').text(), /MRP/);
            $('#sl-mrp').prop('checked', true).trigger('change');
            assert.match($('#sl-sample').text(), /MRP £2.50/);
            next();
            assert.match($('#sl-preview').text(), /MRP £2.50/);
            next(); await w.PosnicShelfLabels.print(false);
            const output = new JSDOM(getPrint().printable);
            assert.match(output.window.document.querySelector('.sl-label').textContent, /MRP £2.50/);
            assert.equal(output.window.document.querySelector('.sl-price').textContent, '£1.75');
            output.window.close();
            await w.PosnicShelfLabels.open('0'); await tick(); next();
            assert.equal($('#sl-mrp').is(':checked'), true);
            assert.match($('#sl-sample').text(), /MRP £2.50/);
            $('#sl-mrp').prop('checked', false).trigger('change');
            assert.doesNotMatch($('#sl-sample').text(), /MRP/);
        } finally { dom.window.close(); }
    });
}

test('MRP omits absent or invalid values and uses the item currency precision', () => {
    const { dom, w } = setup();
    try {
        const s = { barcode: false, mrp: true, currency: '¥' };
        const item = { name: 'Item', label_price: 100, label_currency_digits: 0 };
        for (const mrp_price of [undefined, null, '', 'bad', 0, -1, Infinity, 'Infinity']) {
            const node = w.PosnicShelfLabels.label(w.document, { ...item, mrp_price }, s, () => {});
            assert.doesNotMatch(node.textContent, /MRP|Infinity|NaN/);
        }
        const node = w.PosnicShelfLabels.label(w.document, { ...item, mrp_price: '150' }, s, () => {});
        assert.match(node.textContent, /MRP ¥150$/);
    } finally { dom.window.close(); }
});

test('product row and name toggle selection once without interfering with copies', async () => {
    const { dom, w, $ } = setup();
    w.PosnicShelfLabels.open(); await tick();
    const row = $('#sl-products .sl-product-row').first();
    const checkbox = row.find('input[type=checkbox]')[0];
    row[0].click(); assert.equal(checkbox.checked, true);
    row.find('label')[0].click(); assert.equal(checkbox.checked, false);
    row.find('label small')[0].click(); assert.equal(checkbox.checked, true);
    checkbox.click(); assert.equal(checkbox.checked, false);
    row.find('input[type=number]')[0].click();
    row.find('input[type=number]').val(4).trigger('change');
    assert.equal(checkbox.checked, false);
    row.find('.sl-product-price')[0].click(); assert.equal(checkbox.checked, true);
    assert.equal(row.find('input[type=number]').val(), '4');
    dom.window.close();
});

test('the real designer previews A4, prints the same sheets and restores its layout', async () => {
    const { dom, w, $, getPrint, next, selectAll } = setup();
    w.PosnicShelfLabels.open(); await tick();
    assert.equal($('#sl-products input[type=checkbox]:checked').length, 0);
    await selectAll(); $('#sl-batch').val(30); next();
    $('#sl-paper').val('a4').trigger('change');
    assert.equal($('#sl-sample .sl-label').length, 1);
    next();
    assert.equal($('#sl-preview .sl-label').length, 24, $('#sl-status').text());
    assert.match($('#sl-preview').text(), /£1.75/);
    assert.match($('#sl-preview').text(), /Test Shop/);
    assert.equal($('#sl-preview svg').length, 24);
    assert.ok(!$('#sl-preview style').text().includes('@page'));
    next(); w.PosnicShelfLabels.print(false);
    const output = new JSDOM(getPrint().printable);
    assert.equal(output.window.document.querySelectorAll('.sl-sheet').length, 2);
    assert.equal(output.window.document.querySelectorAll('.sl-label').length, 30);
    assert.match(getPrint().style, /size:A4/);
    $('#sl-paper').val('roll');
    w.PosnicShelfLabels.open(); await tick();
    assert.equal($('#sl-paper').val(), 'a4');
    assert.equal($('#sl-products input[type=checkbox]:checked').length, 0);
    $('#sl-clear').trigger('click');
    assert.equal($('#sl-summary').text(), 'Select products to print.');
    assert.equal($('#sl-print').prop('disabled'), true);
    output.window.close(); dom.window.close();
});

test('a failed select-all request cannot print the previously loaded subset', async () => {
    const { dom, w, $, getPrint, selectAll } = setup(true);
    w.PosnicShelfLabels.open(); await tick();
    $('#sl-products input[type=checkbox]').first().prop('checked', true).trigger('change'); await selectAll();
    assert.match($('#sl-status').text(), /Could not load/);
    assert.equal($('#sl-print').prop('disabled'), true);
    w.PosnicShelfLabels.print(false);
    assert.equal(getPrint(), undefined);
    dom.window.close();
});

test('opening shows only Products, selects nothing and cannot jump straight to Print', async () => {
    const { dom, w, $, getPrint } = setup();
    w.PosnicShelfLabels.open(); await tick();
    assert.match($('#sl-selection-count').text(), /^0 products · 0 labels$/);
    assert.equal($('#sl-next-step').prop('disabled'), true);
    assert.equal($('[data-sl-panel="0"]').prop('hidden'), false);
    assert.equal($('[data-sl-panel="1"]').prop('hidden'), true);
    assert.equal($('#labelBarcode,#print-preview,#label-print-button').length, 0);
    w.PosnicShelfLabels.print(false); assert.equal(getPrint(), undefined);
    dom.window.close();
});

test('individual deselection, page selection, select-all checkbox and Clear selection work', async () => {
    const { dom, w, $, selectAll } = setup();
    w.PosnicShelfLabels.open(); await tick();
    const first = $('#sl-products input[type=checkbox]').first();
    first.prop('checked', true).trigger('change'); assert.match($('#sl-selection-count').text(), /^1 products/);
    first.prop('checked', false).trigger('change'); assert.match($('#sl-selection-count').text(), /^0 products/);
    $('#sl-page-all').prop('checked', true).trigger('change');
    assert.equal($('#sl-products input[type=checkbox]:checked').length, 30);
    $('#sl-clear').trigger('click'); assert.equal($('#sl-products input[type=checkbox]:checked').length, 0);
    await selectAll();
    $('#sl-products input[type=checkbox]').first().prop('checked', false).trigger('change');
    assert.equal($('#sl-all').prop('indeterminate'), true); assert.equal($('#sl-clear').prop('disabled'), false);
    $('#sl-all').prop('checked', false).trigger('change'); assert.equal($('#sl-products input[type=checkbox]:checked').length, 0);
    dom.window.close();
});

test('price-only labels work for products without barcodes, without blocking selection controls', async () => {
    const { dom, w, $, next, getPrint } = setup(false, true);
    w.PosnicShelfLabels.open(); await tick();
    $('#sl-products input[type=checkbox]').first().prop('checked', true).trigger('change');
    assert.equal($('#sl-clear').prop('disabled'), false);
    next(); next(); next();
    assert.equal($('#sl-status').text(), '');
    w.PosnicShelfLabels.print(false); assert.ok(getPrint());
    assert.ok(!getPrint().printable.includes('<svg')); assert.match(getPrint().printable, /Product 0/);
    dom.window.close();
});

test('Clear cancels select-all in flight so its late response cannot reselect products', async () => {
    const { dom, w, $, release } = setup(false, false, true);
    w.PosnicShelfLabels.open(); await tick(); $('#sl-all').prop('checked', true).trigger('change');
    assert.equal($('#sl-clear').prop('disabled'), false);
    $('#sl-clear').trigger('click'); release(); await tick();
    assert.equal($('#sl-products input[type=checkbox]:checked').length, 0);
    assert.match($('#sl-selection-count').text(), /^0 products/);
    dom.window.close();
});

test('selection and copies survive paging; an explicit single-item action selects only that item', async () => {
    const { dom, w, $ } = setup(false, false, false, true);
    w.PosnicShelfLabels.open(); await tick();
    $('#sl-products input[type=checkbox]').first().prop('checked', true).trigger('change');
    $('#sl-products input[type=number]').first().val(3).trigger('change');
    $('#sl-product-next').trigger('click'); await tick();
    assert.equal($('#sl-products input[type=checkbox]:checked').length, 0);
    assert.match($('#sl-selection-count').text(), /^1 products · 3 labels$/);
    $('#sl-product-prev').trigger('click'); await tick();
    assert.equal($('#sl-products input[type=checkbox]').first().prop('checked'), true);
    assert.equal($('#sl-products input[type=number]').first().val(), '3');
    w.PosnicShelfLabels.open('0'); await tick();
    assert.equal($('#sl-products input[type=checkbox]:checked').length, 1);
    assert.match($('#sl-selection-count').text(), /^1 products · 1 labels$/);
    dom.window.close();
});

test('search sends a literal scoped filter and does not inherit hidden Items filters', async () => {
    const { dom, w, $, requests } = setup();
    w.PosnicPro.listFilter.legacyFilters = () => ({ name: 'unrelated hidden filter' });
    w.PosnicShelfLabels.open(); await tick();
    assert.deepEqual(JSON.parse(requests.find(r => r.url === 'items').data.filters), {});
    $('#sl-search').val('Product+(0)').trigger($.Event('keydown', { key: 'Enter' })); await tick();
    const filter = JSON.parse(requests.filter(r => r.url === 'items').at(-1).data.filters);
    assert.equal(filter.$or[0].name.$regex, 'Product\\+\\(0\\)');
    assert.equal(filter.$or[1].barcode_id.$regex, 'Product\\+\\(0\\)');
    dom.window.close();
});

test('design controls work without legacy direct event bindings and restore the chosen style', async () => {
    const { dom, w, $, next } = setup();
    w.PosnicShelfLabels.open(); await tick();
    $('#sl-products input[type=checkbox]').first().prop('checked', true).trigger('change'); next();
    $('#font').val('Arial').trigger('change'); $('#line-color').val('#123456').trigger('change');
    $('#view_print_lable .text-align[value=right]').trigger('click'); $('#view_print_lable .font-option[value=bold]').trigger('click');
    assert.match($('#sl-sample style').text(), /text-align:right/); assert.match($('#sl-sample style').text(), /font-weight:700/);
    assert.match($('#sl-sample style').text(), /color:#123456/);
    w.PosnicShelfLabels.open(); await tick();
    assert.equal($('#font').val(), 'Arial'); assert.equal($('#line-color').val(), '#123456');
    assert.equal($('#view_print_lable .text-align[value=right]').hasClass('btn-primary'), true);
    assert.equal($('#view_print_lable .font-option[value=bold]').hasClass('btn-primary'), true);
    assert.equal($('#sl-products input[type=checkbox]:checked').length, 0);
    dom.window.close();
});


test('desktop labels use a chosen printer and exact roll dimensions without a browser dialog', async () => {
    const { dom, w, $, next, getPrint } = setup();
    const sent = [];
    w.electronAPI = { printer: {
        list: async () => [{ name: 'POS-80C' }, { name: 'Brother A4' }],
        print: async (html, options) => { sent.push({ html, options }); return { success: true }; }
    } };
    w.PosnicShelfLabels.open('0'); await tick();
    assert.equal($('#sl-batch').val(), '1');
    assert.equal($('#sl-desktop-printer').prop('hidden'), false);
    next(); $('#sl-paper').val('roll').trigger('change'); await tick();
    $('#sl-width').val(63).trigger('change'); $('#sl-print-method').val('driver').trigger('change'); next(); next();
    await w.PosnicShelfLabels.print(true);
    assert.equal(sent.length, 0, 'must not borrow the receipt/default printer');
    $('#sl-printer').val('POS-80C').trigger('change');
    $('#sl-head-width').val('label').trigger('change');
    await w.PosnicShelfLabels.print(true);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].options.printerName, 'POS-80C');
    assert.deepEqual(JSON.parse(JSON.stringify(sent[0].options.pageSize)), { width: 63000, height: 33000 });
    assert.equal(sent[0].options.exactPageSize, true);
    assert.equal(sent[0].options.silent, true);
    assert.equal(sent[0].options.landscape, false);
    assert.equal(getPrint(), undefined);
    assert.equal(new JSDOM(sent[0].html).window.document.querySelectorAll('.sl-label').length, 1);
    assert.match($('#sl-status').text(), /Sent 1 label/);
    assert.equal($('#sl-status').attr('data-print-state'), 'sent');
    assert.equal(w.localStorage.getItem('posnic.shelf-label-printer.roll'), 'POS-80C');
    dom.window.close();
});

test('desktop A4 keeps sheet dimensions and does not retry a failed submission through browser printing', async () => {
    const { dom, w, $, next, selectAll, getPrint } = setup();
    const sent = [];
    w.electronAPI = { printer: { list: async () => [{ name: 'Brother A4' }], print: async (html, options) => {
        sent.push({html, options}); return { success: false, error: 'Printer offline' };
    } } };
    w.PosnicShelfLabels.open(); await tick(); await selectAll(); next();
    $('#sl-paper').val('a4').trigger('change'); await tick(); next(); next();
    $('#sl-printer').val('Brother A4');
    await w.PosnicShelfLabels.print(false);
    assert.equal(sent.length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(sent[0].options.pageSize)), { width: 210000, height: 297000 });
    assert.equal(new JSDOM(sent[0].html).window.document.querySelectorAll('.sl-label').length, 30);
    assert.match($('#sl-status').text(), /Printer offline/);
    assert.equal(getPrint(), undefined);
    dom.window.close();
});


test('queued thermal jobs stop the batch without reporting failure or resubmitting', async () => {
    const { dom, w, $, next } = setup(); const sent = [];
    w.electronAPI = { printer: { list: async () => [{ name: 'POS-80C' }], print: async (html, options) => {
        sent.push({html,options}); return {success:false, pending:true, status:'Queued', error:'Queued'};
    } } };
    w.PosnicShelfLabels.open('0'); await tick(); next();
    $('#sl-paper').val('roll').trigger('change'); await tick();
    $('#sl-products input[type=number]').first().val(3).trigger('change');
    next(); next(); $('#sl-printer').val('POS-80C'); $('#sl-print-method').val('thermal');
    await w.PosnicShelfLabels.print(false);
    assert.equal(sent.length, 1);
    assert.match($('#sl-status').text(), /Label 1 of 3.*pending.*queue/);
    assert.doesNotMatch($('#sl-status').text(), /earlier|sent|failed/i);
    assert.equal($('#sl-status').attr('data-print-state'), 'pending');
    dom.window.close();
});

test('thermal labels explicitly opt into raw raster printing and stop at the first failed label', async () => {
    const { dom, w, $, next } = setup(); const sent = [];
    w.electronAPI = { printer: { list: async () => [{ name: 'POS-80C' }], print: async (html, options) => {
        sent.push({html,options}); return sent.length === 1 ? {success:true} : {success:false,error:'Disconnected'};
    } } };
    w.PosnicShelfLabels.open('0'); await tick(); next();
    $('#sl-paper').val('roll').trigger('change'); await tick();
    $('#sl-products input[type=number]').first().val(3).trigger('change');
    next(); next(); $('#sl-printer').val('POS-80C'); $('#sl-print-method').val('thermal');
    await w.PosnicShelfLabels.print(false);
    assert.equal(sent.length,2);
    assert.equal(sent[0].options.thermalRaster,true);
    assert.equal(sent[0].options.pageSize,'80mm');
    assert.match(sent[0].html,/data-receipt-design="80"/);
    assert.equal(new JSDOM(sent[0].html).window.document.querySelectorAll('.sl-label').length,1);
    assert.match($('#sl-status').text(),/1 earlier label/);
    dom.window.close();
});

test('size presets only set dimensions, preserve printer method and copies, and restore after reopening', async () => {
    const { dom, w, $, next } = setup();
    w.electronAPI = { printer: { list: async () => [{ name: 'POS-80C' }], print: async () => ({success:true}) } };
    w.PosnicShelfLabels.open('0'); await tick(); next();
    $('#sl-products input[type=number]').first().val(3).trigger('change');
    $('#sl-preset').val('thermal80').trigger('change'); await tick();
    assert.equal($('#sl-paper').val(), 'roll'); assert.equal($('#sl-width').val(), '72');
    assert.equal($('#sl-print-method').val(), 'driver');
    $('#sl-print-method').val('thermal').trigger('change');
    $('#sl-printer').val('POS-80C');
    assert.equal($('#sl-products input[type=number]').first().val(), '3');
    $('#sl-preset').val('thermal58').trigger('change'); await tick();
    assert.equal($('#sl-width').val(), '48'); assert.equal($('#sl-print-method').val(), 'thermal');
    assert.equal($('#sl-printer').val(), 'POS-80C');
    w.PosnicShelfLabels.open('0'); await tick();
    assert.equal($('#sl-preset').val(), 'thermal58'); assert.equal($('#sl-print-method').val(), 'thermal');
    $('#sl-width').val(47).trigger('change'); assert.equal($('#sl-preset').val(), 'custom');
    $('#sl-paper').val('a4').trigger('change'); await tick();
    assert.equal($('#sl-paper').val(), 'a4'); assert.equal($('#sl-width').val(), '63');
    assert.equal($('#sl-margin').val(), '5'); assert.equal($('#sl-gap').val(), '2');
    assert.equal($('#sl-print-method').val(), 'driver');
    dom.window.close();
});

test('thermal preview shows roll edges and keeps print content within the print head', async () => {
    const { dom, w, $, next } = setup(); const sent=[];
    w.electronAPI={printer:{list:async()=>[{name:'POS-80C'}],print:async(html,options)=>{sent.push({html,options});return {success:true};}}};
    w.PosnicShelfLabels.open('0'); await tick(); next();
    $('#sl-paper').val('roll').trigger('change'); await tick(); $('#sl-width').val(72);
    next(); next(); $('#sl-printer').val('POS-80C'); $('#sl-print-method').val('thermal').trigger('change');
    assert.match($('#sl-print-sample').attr('aria-label'),/80 mm roll, 72 mm printable/);
    assert.match($('#sl-print-sample style').text(),/justify-content:flex-start/);
    await w.PosnicShelfLabels.print(true);
    assert.match(sent[0].html,/justify-content:flex-start/);
    assert.match(sent[0].html,/width:72mm/);
    dom.window.close();
});

test('paper cards default to roll, filter sizes, and retain saved A4 layouts', async () => {
 const {dom,w,$,next}=setup();
 w.PosnicShelfLabels.open('0');await tick();next();
 assert.equal($('#sl-paper').val(),'roll');assert.equal($('#sl-width').val(),'72');
 assert.equal($('#sl-paper').prop('hidden'),true);
 assert.equal($('#sl-size-cards [data-value=a4]').prop('hidden'),true);
 $('#sl-paper-cards [data-value=a4]')[0].click();await tick();
 assert.equal($('#sl-size-cards [data-value=thermal80]').prop('hidden'),true);
 assert.match($('#sl-capacity').text(),/3 columns × 8 rows · 24/);
 $('#sl-size-cards [data-value=a4small]')[0].click();await tick();
 assert.match($('#sl-capacity').text(),/4 columns × 10 rows · 40/);
 $('#sl-size-cards [data-value=custom]')[0].click();$('#sl-width').val(55).trigger('change');
 assert.equal($('#sl-preset').val(),'custom');
 w.PosnicShelfLabels.open('0');await tick();assert.equal($('#sl-paper').val(),'a4');assert.equal($('#sl-width').val(),'55');
 dom.window.close();
});

for (const paper of ['a4', 'roll']) {
    test('typing barcode copies keeps focus and prints the edited quantities on ' + paper, async () => {
        const { dom, w, $, next, getPrint } = setup();
        try {
            await w.PosnicShelfLabels.open(); await tick();
            const rows = $('#sl-products .sl-product-row');
            rows[0].click(); rows[1].click();
            rows.eq(1).find('input[type=number]').val(4).trigger('change');
            next(); $('#sl-paper').val(paper).trigger('change'); await tick(); next(); next();
            const field = $('#sl-plan-products input')[0];
            field.closest('details').open = true;
            field.focus();
            for (const value of ['', '1000', '1.5']) {
                $(field).val(value).trigger('input');
                assert.equal(w.document.activeElement, field);
                assert.equal($('#sl-print').prop('disabled'), true);
            }
            for (const value of ['2', '23']) {
                $(field).val(value).trigger('input');
                assert.equal(w.document.activeElement, field);
                assert.equal($('#sl-job-total').text(), String(Number(value) + 4));
            }
            $(field).trigger('change');
            await w.PosnicShelfLabels.print(false);
            const output = new w.DOMParser().parseFromString(getPrint().printable, 'text/html');
            const labels = Array.from(output.querySelectorAll('.sl-label'));
            assert.equal(labels.length, 27);
            assert.equal(labels.filter(l => l.textContent.includes('Product 0')).length, 23);
            assert.equal(labels.filter(l => l.textContent.includes('Product 1')).length, 4);
            assert.ok(labels.every(l => l.querySelector('svg')));
        } finally { dom.window.close(); }
    });
}

test('print plan explains mixed quantities and batch limits without multiplying sheet copies', async () => {
 const {dom,w,$,next}=setup();w.PosnicShelfLabels.open();await tick();
 const rows=$('#sl-products .sl-product-row');rows[0].click();rows[1].click();
 rows.eq(0).find('input[type=number]').val(3).trigger('change');
 rows.eq(1).find('input[type=number]').val(4).trigger('change');
 next();$('#sl-paper-cards [data-value=a4]')[0].click();await tick();next();next();
 assert.match($('#sl-plan-mode').text(),/2 products.*Repeated labels/);
 assert.equal($('#sl-plan-products input').length,2);
 assert.match($('#sl-plan-batch').text(),/7 \/ 7 labels/);
 $('#sl-plan-products input').first().val(2).trigger('change');
 assert.equal($('#sl-job-total').text(),'6');
 $('#sl-one-each')[0].click();
 assert.equal($('#sl-job-total').text(),'2');assert.match($('#sl-plan-mode').text(),/One label per selected product/);
 assert.equal($('#sl-job-pages').text(),'1');
 dom.window.close();
});


test('web roll printing opens the browser print helper and recovers from an invalid batch', async () => {
    const { dom, w, $, next, getPrint } = setup();
    w.PosnicShelfLabels.open('0'); await tick(); next(); next(); next();
    assert.equal($('#sl-desktop-printer').prop('hidden'), true);
    assert.equal($('#sl-test').prop('disabled'), false, $('#sl-status').text() + ' STEP ' + $('[aria-current=step]').text());
    assert.equal($('#sl-print').prop('disabled'), false);
    $('#sl-batch').val('').trigger('input');
    assert.equal($('#sl-print').prop('disabled'), true);
    assert.equal($('#sl-test').prop('disabled'), false, $('#sl-status').text() + ' STEP ' + $('[aria-current=step]').text());
    assert.match($('#sl-footer').text() || $('.sl-footer #sl-status').text(), /2,000/);
    $('#sl-test')[0].click(); await tick();
    assert.equal(getPrint().type, 'raw-html');
    assert.equal((getPrint().printable.match(/class="sl-label"/g) || []).length, 1);
    assert.equal($('#sl-print').prop('disabled'), true);
    $('#sl-batch').val(1).trigger('input');
    assert.equal($('#sl-print').prop('disabled'), false);
    assert.equal($('#sl-status').text(), '');
    $('#sl-print')[0].click(); await tick();
    assert.match(getPrint().style, /@page\{size:auto;margin:0\}/);
    assert.doesNotMatch(getPrint().style, /size:(portrait|landscape)/);
    assert.match(w.PosnicShelfLabels.css({paper:'roll',width:72,height:33,align:'center'}, {width:72,height:33}), /@page\{size:72mm 33mm/);
    assert.match(getPrint().style, /width:72mm;height:33mm/);
    $('#sl-from').val(2).trigger('input');
    assert.equal($('#sl-test').prop('disabled'), true);
    assert.ok($('.sl-footer #sl-status').text());
    dom.window.close();
});

test('missing web print component explains how to recover', async () => {
    const { dom, w, $, next } = setup();
    w.PosnicShelfLabels.open('0'); await tick(); next(); next(); next();
    delete w.printJS;
    $('#sl-test')[0].click(); await tick();
    assert.match($('.sl-footer #sl-status').text(), /Reload this page/);
    dom.window.close();
});

test('24 selected products fill the same A4 sheet in preview and web printing', async () => {
 const {dom,w,$,next,getPrint}=setup();w.PosnicShelfLabels.open();await tick();
 $('#sl-products .sl-product-row').slice(0,24).each(function(){this.click();});
 assert.equal($('#sl-batch').val(),'24');
 next();
 // Select the actual supported A4 preset through its dimensions.
 $('#sl-paper').val('a4').trigger('change');$('#sl-width').val(63).trigger('change');$('#sl-height').val(33).trigger('change');
 next();assert.equal($('#sl-preview .sl-label').length,24);
 assert.match($('#sl-summary').text(),/24 \/ 24 labels/);
 $('#sl-preview-zoom').val('actual').trigger('change');
 assert.equal($('#sl-preview .sl-sheet')[0].style.transform,'scale(1)');
 next();assert.equal($('#sl-print-sample .sl-label').length,24);
 await w.PosnicShelfLabels.print(false);
 const doc=new JSDOM(getPrint().printable).window.document;
 assert.equal(doc.querySelectorAll('.sl-label').length,24);assert.equal(doc.querySelectorAll('.sl-sheet').length,1);
 $('#sl-batch').val(5).trigger('input');assert.equal($('#sl-print-sample .sl-label').length,5);assert.equal($('#sl-job-total').text(),'5');
 $('#sl-plan-products input').first().val(2).trigger('change');assert.equal($('#sl-batch').val(),'25');assert.equal($('#sl-job-pages').text(),'2');
 dom.window.close();
});

test('thermal label cutter modes preserve order and cut only at selected boundaries', async () => {
 for (const [mode, expected] of [['each',[true,true]],['batch',[false,true]],['none',[false,false]]]) {
  const {dom,w,$,next}=setup(),sent=[];
  w.electronAPI={printer:{list:async()=>[{name:'POS-80C'}],print:async(html,options)=>{sent.push(options);return {success:true};}}};
  w.PosnicShelfLabels.open('0');await tick();next();
  $('#sl-paper').val('roll').trigger('change');await tick();
  $('#sl-products input[type=number]').first().val(2).trigger('change');next();next();
  $('#sl-printer').val('POS-80C');$('#sl-print-method').val('thermal').trigger('change');$('#sl-cut-mode').val(mode);
  await w.PosnicShelfLabels.print(false);
  assert.deepEqual(sent.map(o=>o.cut),expected);
  $('#sl-print-method').val('driver').trigger('change');assert.equal($('#sl-cut-field').prop('hidden'),true);
  dom.window.close();
 }
});

test('text controls size each label element independently and persist the design', async () => {
 const {dom,w,$,next}=setup(); w.PosnicShelfLabels.open('0');await tick();next();
 $('#sl-name-size').val(20).trigger('change');$('#sl-price-size').val(38).trigger('change');$('#sl-shop-size').val(10).trigger('change');$('#bar-fontSize').val(8).trigger('change');
 const css=$('#sl-sample style').text();assert.match(css,/sl-name\{[^}]*font-size:20px/);assert.match(css,/sl-price\{[^}]*font-size:38px/);assert.match(css,/sl-shop\{[^}]*font-size:10px/);
 assert.match($('#sl-sample svg text').attr('style'), /8px/);
 const saved=JSON.parse(w.localStorage.getItem('posnic.shelf-label-layout'));assert.equal(saved.design.nameSize,20);assert.equal(saved.design.priceSize,38);
 w.PosnicShelfLabels.open('0');await tick();assert.equal($('#sl-name-size').val(),'20');assert.equal($('#sl-price-size').val(),'38');dom.window.close();
});
test('old saved font size migrates to independent sizes without losing the layout',async()=>{
 const {dom,w,$}=setup();w.localStorage.setItem('posnic.shelf-label-layout',JSON.stringify({design:{fontSize:20}}));w.PosnicShelfLabels.open('0');await tick();
 assert.equal($('#sl-name-size').val(),'27');assert.equal($('#sl-price-size').val(),'52');assert.equal($('#sl-shop-size').val(),'15');assert.equal($('#bar-fontSize').val(),'20');dom.window.close();
});


test('QR labels use custom data and omit missing product codes without blocking text', async () => {
    const {dom,w,$,next,getPrint}=setup(false,true);
    w.PosnicShelfLabels.open(); await tick();
    $('#sl-products input[type=checkbox]').first().prop('checked',true).trigger('change');
    next(); $('#sl-code-kind').val('qr').trigger('change');
    assert.equal($('#sl-sample .sl-qr').length,0);
    assert.match($('#sl-sample').text(),/Product 0/);
    $('#sl-qr-source').val('custom').trigger('change');
    $('#sl-qr-custom').val('https://posnic.io/product/123').trigger('input');
    assert.equal($('#sl-sample .sl-qr').length,1);
    const matrix=require('../api/node_modules/qrcode').create('https://posnic.io/product/123',{errorCorrectionLevel:'M'}).modules;
    assert.equal($('#sl-sample .sl-qr').attr('viewBox'),'0 0 '+(matrix.size+8)+' '+(matrix.size+8));
    next();next(); await w.PosnicShelfLabels.print(false);
    assert.match(getPrint().printable,/sl-qr/); assert.match(getPrint().printable,/Product 0/);
    $('#sl-code-kind').val('none').trigger('change'); await w.PosnicShelfLabels.print(false);
    assert.doesNotMatch(getPrint().printable,/<svg/);
    dom.window.close();
});

test('product image layout supports both sides and absent or unsafe photos retain text', () => {
    const {dom,w}=setup();
    const s={barcode:false,photo:true,photoWidth:30,currency:'$',photoSide:'left'};
    const item={name:'Photo product',label_price:4,image:'https://example.com/photo.png'};
    let label=w.PosnicShelfLabels.label(w.document,item,s,()=>{});
    assert.equal(label.firstChild.tagName,'IMG'); assert.match(label.textContent,/Photo product/);
    label=w.PosnicShelfLabels.label(w.document,item,{...s,photoSide:'right'},()=>{});
    assert.equal(label.lastChild.tagName,'IMG');
    label.querySelector('img').dispatchEvent(new w.Event('error'));
    assert.equal(label.querySelector('img'),null); assert.equal(label.classList.contains('sl-with-image'),false);
    for(const image of ['', 'javascript:alert(1)']) {
        label=w.PosnicShelfLabels.label(w.document,{...item,image},s,()=>{});
        assert.equal(label.querySelector('img'),null); assert.match(label.textContent,/Photo product/);
    }
    dom.window.close();
});

test('central product-label settings apply custom media and PDF output without requiring a printer', async () => {
    const { dom, w, $, next } = setup(); const sent = [];
    w.PosnicPro.printSettings = {ready:async()=>{},documentProfile:()=>({paperSize:'custom',widthMm:60,heightMm:40,printerName:'',method:'save-pdf',copies:2,landscape:false,scaling:'actual'})};
    w.electronAPI = {printer:{list:async()=>[],print:async(html,options)=>{sent.push({html,options});return{success:true,saved:true};}}};
    await w.PosnicShelfLabels.open('0'); await tick(); next(); next(); next();
    assert.equal($('#sl-width').val(),'60');
    assert.equal($('#sl-height').val(),'40');
    assert.equal($('#sl-print-method').val(),'save-pdf');
    await w.PosnicShelfLabels.print(false);
    assert.equal(sent.length,1);
    assert.equal(sent[0].options.outputMethod,'save-pdf');
    assert.equal(sent[0].options.pageSize.width,60000);
    assert.equal(sent[0].options.copies,2);
    assert.equal($('#sl-status').text(),'PDF saved.');
    await w.PosnicShelfLabels.print(true);
    assert.equal(sent[1].options.copies, 1);
    dom.window.close();
});

test('offer template moves company first, preserves paper, and retains order in print and reopen', async () => {
    const {dom,w,$,next,getPrint}=setup();
    await w.PosnicShelfLabels.open('0'); await tick(); next();
    $('[data-label-template="offer"]').trigger('click');
    assert.equal($('#sl-sample .sl-label > :first-child').attr('class'),'sl-shop');
    assert.equal($('#sl-width').val(),'72');
    assert.equal($('#sl-discount').is(':checked'),true);
    $('#sl-content-order [data-label-part="shop"] [data-move="1"]').trigger('click');
    const order=$('#sl-content-order > div').map(function(){return this.dataset.labelPart;}).get();
    assert.deepEqual(Array.from(order.slice(0,2)),['name','shop']);
    next();next();await w.PosnicShelfLabels.print(false);
    assert.match(getPrint().printable,/sl-shop/);
    assert.ok(getPrint().printable.indexOf('Product 0') < getPrint().printable.indexOf('Test Shop'));
    $('#view_print_lable').removeClass('show'); await w.PosnicShelfLabels.open('0');await tick();next();
    assert.equal($('#sl-discount').is(':checked'),true);
    assert.equal($('#sl-content-order > div').eq(1).attr('data-label-part'),'shop');
    $('[data-label-template="qr"]').trigger('click');
    assert.equal($('#sl-sample .sl-qr').length,1);
    assert.equal($('#sl-discount').is(':checked'),false);
    next();next();await w.PosnicShelfLabels.print(false);
    assert.match(getPrint().printable,/class="sl-qr"/);
    dom.window.close();
});

test('discount labels strike valid higher MRP only and print the precise savings',()=>{
    const {dom,w}=setup();
    const settings={barcode:false,mrp:true,discount:true,currency:'Rs',shop:'Company',contentOrder:['shop','price','name','code','details']};
    const item={name:'Shirt',label_price:250,mrp_price:300,label_currency_digits:2};
    const render=(data,options=settings)=>w.PosnicShelfLabels.label(w.document,data,options,()=>{});
    let label=render(item);
    assert.equal(label.firstChild.textContent,'Company');
    assert.equal(label.querySelector('.sl-mrp').style.textDecoration,'line-through');
    assert.equal(label.querySelector('.sl-saving').textContent,'Save Rs 50.00');
    for(const mrp_price of [250,200,0,null,Infinity,'invalid']) {
        label=render({...item,mrp_price});assert.equal(label.querySelector('.sl-saving'),null);
        assert.ok(!label.querySelector('[style*="line-through"]'));
    }
    label=render(item,{...settings,discount:false});assert.equal(label.querySelector('.sl-saving'),null);
    label=render(item,{...settings,mrp:false});assert.equal(label.querySelector('.sl-saving'),null);
    label=render({...item,label_price:250.25,mrp_price:300.5});assert.equal(label.querySelector('.sl-saving').textContent,'Save Rs 50.25');
    dom.window.close();
});

test('roll placement centres narrow labels and rotates the full design on this printer only', async () => {
    const {dom,w,$,next}=setup(), jobs=[];
    w.electronAPI={printer:{list:async()=>[{name:'POS-80C'},{name:'Other'}],print:async(html,options)=>{jobs.push({html,options});return {success:true};}}};
    w.PosnicShelfLabels.open('0'); await tick(); next();
    $('#sl-paper').val('roll').trigger('change'); await tick();
    $('#sl-width').val(50); $('#sl-height').val(30).trigger('change'); next(); next();
    $('#sl-printer').val('POS-80C').trigger('change');
    $('#sl-print-method').val('pdf').trigger('change');
    await w.PosnicShelfLabels.print(true);
    assert.equal(jobs[0].options.pageSize.width,72000);
    assert.match(jobs[0].html,/left:11mm/);
    $('#sl-rotation').val('90').trigger('change');
    assert.equal($('#sl-print-sample .sl-sheet').parent()[0].style.transform,'rotate(90deg)');
    await w.PosnicShelfLabels.print(true);
    assert.equal(jobs[1].options.pageSize.height,50000);
    assert.match(jobs[1].html,/left:11mm;top:10mm;transform-origin:center;transform:rotate\(90deg\)/);
    $('#sl-printer').val('Other').trigger('change');
    assert.equal($('#sl-rotation').val(),'0');
    $('#sl-printer').val('POS-80C').trigger('change');
    assert.equal($('#sl-rotation').val(),'90');
    $('#sl-print-method').val('thermal').trigger('change');
    $('#sl-position').val('right').trigger('change');
    $('#sl-rotation').val('270').trigger('change');
    await w.PosnicShelfLabels.print(true);
    assert.match(jobs[2].html,/left:32mm;top:10mm;transform-origin:center;transform:rotate\(270deg\)/);
    assert.equal(jobs[2].options.thermalRaster,true);
    assert.match(jobs[2].html,/container-type:inline-size/);
    assert.match(jobs[2].html,/@container .*65mm.*scale\(0.88888889\)/);
    assert.throws(()=>w.PosnicShelfLabels.rollPlacement(50,80,'POS-80C',true),/exceeds/);
    dom.window.close();
});

test('roll settings keep placement visible and group adjustments and copies behind disclosures', async () => {
    const {dom,w,$,next}=setup();
    w.electronAPI={printer:{list:async()=>[{name:'POS-80C'}],print:async()=>({success:true})}};
    w.PosnicShelfLabels.open('0'); await tick(); next(); next(); next();
    for (const id of ['printer','print-method','rotation','position','test']) {
        assert.equal($('#sl-'+id).length,1,id);
        assert.equal($('#sl-'+id).closest('details').length,0,id);
    }
    for (const id of ['offset','before','after','head-width','cut-mode','batch','from','plan-products']) {
        assert.equal($('#sl-'+id).closest('details').prop('open'),false,id);
    }
    assert.equal($('#sl-print-sample').closest('.sl-live-preview').length,1);
    dom.window.close();
});

test('independent label text presets retain custom sizing without changing bars', async () => {
    const { w, $, dom } = setup();
    w.PosnicShelfLabels.open('1');
    await tick();
    const bars = [$('#bar-width').val(), $('#bar-height').val(), $('#bar-margin').val()];
    $('.sl-text-preset[data-size="sl-price-size"]').val('42').trigger('change');
    assert.equal($('#sl-price-size').val(), '42');
    $('#sl-name-size').val(19).trigger('input');
    assert.equal($('.sl-text-preset[data-size="sl-name-size"]').val(), '');
    $('.sl-text-preset[data-size="bar-fontSize"]').val('16').trigger('change');
    assert.equal($('#bar-fontSize').val(), '16');
    assert.deepEqual([$('#bar-width').val(), $('#bar-height').val(), $('#bar-margin').val()], bars);
    dom.window.close();
});

test('custom price rows share columns, render marks in print and restore the editor', async () => {
    const {dom,w,$,next,getPrint}=setup();
    await w.PosnicShelfLabels.open('0'); await tick(); next();
    $('#sl-rows-enabled').prop('checked',true).trigger('change');
    $('[data-sl-columns="2"]').trigger('click');
    const sample = '#sl-sample ';
    assert.equal($(sample+'.sl-mrp').closest('.sl-print-row').find('.sl-saving').length,1);
    assert.equal($(sample+'.sl-price').closest('.sl-print-row').children().length,1);
    for (const [style,count] of [['none',0],['words',0],['slash',1],['line',0],['cross',2]]) {
        $('#sl-strike').val(style).trigger('change');
        assert.equal($(sample+'.sl-mrp svg line').length,count);
        if(style==='line') assert.equal($(sample+'.sl-mrp span')[0].style.textDecoration,'line-through');
        if(style==='words') assert.match($(sample+'.sl-price').text(),/^Now /);
    }
    $('[data-field="price"] [data-style="size"]').val(17).trigger('input');
    assert.equal($(sample+'.sl-price')[0].style.fontSize,'17px');
    $('[data-field="name"] [data-shift="-1"]').trigger('click');
    assert.equal($(sample+'.sl-print-row:first [data-sl-cell]').attr('data-sl-cell'),'name');
    next();next();await w.PosnicShelfLabels.print(false);
    assert.match(getPrint().printable,/stroke-width="0.3mm"/);
    $('#view_print_lable').removeClass('show'); await w.PosnicShelfLabels.open('0');await tick();next();
    assert.equal($('#sl-strike').val(),'cross');
    $('#sl-save-row').trigger('click');
    $('#sl-row-slot').val('2').trigger('change');
    assert.equal($('#sl-apply-row').prop('disabled'),true);
    $('#sl-row-slot').val('1').trigger('change');
    $('#sl-strike').val('none').trigger('change');
    $('#sl-apply-row').trigger('click');
    assert.equal($('#sl-strike').val(),'cross');
    $('[data-sl-columns="3"]').trigger('click');
    assert.equal($(sample+'.sl-price').closest('.sl-print-row').children().length,3);
    $('#sl-discount').prop('checked',false).trigger('change');
    assert.equal($(sample+'.sl-mrp svg').length,0);
    $('[data-label-template="qr"]').trigger('click');
    assert.equal($(sample+'.sl-print-row').length,0);
    assert.equal($(sample+'.sl-qr').length,1);
    dom.window.close();
});

test('price borders, strike thickness and savings are independent across presets and printing',async()=>{
    const {dom,w,$,next,getPrint}=setup();
    await w.PosnicShelfLabels.open('0');await tick();next();
    $('[data-label-template="offer"]').trigger('click');
    assert.equal($('#sl-price-box').prop('checked'),false);
    $('#sl-price-box').prop('checked',true).trigger('change');
    assert.match($('#sl-sample .sl-price')[0].style.border,/solid/);
    $('#sl-rows-enabled').prop('checked',true).trigger('change');
    $('#sl-strike').val('cross').trigger('change');
    $('#sl-mark-weight').val('0.2').trigger('change');
    $('#sl-show-saving').prop('checked',false).trigger('change');
    $('[data-sl-columns="2"]').trigger('click');
    assert.match($('#sl-sample [data-sl-cell="price"]')[0].style.border,/solid/);
    assert.equal($('#sl-sample .sl-saving').length,0);
    assert.equal($('#sl-sample .sl-mrp span').text(),'£2.50');
    $('#sl-price-box').prop('checked',false).trigger('change');
    $('#sl-save-row').trigger('click');
    $('#sl-price-box').prop('checked',true).trigger('change');
    $('#sl-apply-row').trigger('click');
    assert.equal($('#sl-price-box').prop('checked'),false);
    next();next();await w.PosnicShelfLabels.print(false);
    assert.doesNotMatch(getPrint().printable,/solid currentcolor|sl-saving/i);
    assert.match(getPrint().printable,/stroke-width="0.2mm"/);
    $('#view_print_lable').removeClass('show');await w.PosnicShelfLabels.open('0');await tick();next();
    assert.equal($('#sl-mark-weight').val(),'0.2');
    assert.equal($('#sl-price-box').prop('checked'),false);
    assert.equal($('#sl-show-saving').prop('checked'),false);
    dom.window.close();
});

test('retail cards apply from the preview, keep the stock size and frame only the amount',async()=>{
    const {dom,w,$,next,getPrint}=setup();
    await w.PosnicShelfLabels.open('0');await tick();next();
    const frame=()=>$('#sl-sample [data-sl-cell="price"]')[0];
    const choose=key=>$('[data-sl-retail="'+key+'"]').trigger('click');
    const paper=()=>[$('#sl-paper').val(),$('#sl-width').val(),$('#sl-height').val()];
    const before=paper();
    choose('compact');
    assert.equal($(frame()).siblings().length,2);
    choose('modern');
    assert.equal(frame().style.border,'');
    choose('framed');
    assert.deepEqual(paper(),before);
    assert.equal(frame().style.width,'fit-content');
    assert.equal(frame().style.marginBottom,'1.2mm');
    assert.equal($('#sl-sample .sl-barcode').length,1);
    assert.equal($('#sl-sample .sl-saving').text(),'Save £0.75');
    $('#sl-save-row').trigger('click');
    choose('modern');
    $('#sl-apply-row').trigger('click');
    assert.equal($('[data-sl-retail="framed"]').attr('aria-pressed'),'true');
    next();next();await w.PosnicShelfLabels.print(false);
    assert.match(getPrint().printable,/fit-content/);
    $('#view_print_lable').removeClass('show');await w.PosnicShelfLabels.open('0');await tick();next();
    assert.equal(frame().style.marginBottom,'1.2mm');
    assert.match(frame().style.fontFamily,/Arial/);
    dom.window.close();
});

test('retail presets adapt to small sheets and rolls without replacing manual sizes',async()=>{
    const {dom,w,$,next}=setup();
    await w.PosnicShelfLabels.open('0');await tick();next();
    const input=key=>$('#sl-row-fields [data-field="'+key+'"] [data-style="size"]');
    const stock=key=>$('#sl-preset').val(key).trigger('change');
    $('[data-sl-retail="framed"]').trigger('click');
    assert.equal(input('price').val(),'20');
    assert.equal($('#sl-sample .sl-barcode').attr('preserveAspectRatio'),'none');
    stock('label40');
    assert.equal(input('price').val(),'16');
    assert.equal($('#sl-sample .sl-price')[0].style.fontSize,'16px');
    assert.equal($('#sl-sample .sl-saving').text(),'Save £0.75');
    input('name').val(13).trigger('input');
    $('#sl-save-row').trigger('click');
    stock('thermal80');
    assert.equal(input('name').val(),'13');
    assert.equal(input('price').val(),'20');
    $('[data-sl-retail="modern"]').trigger('click');
    stock('a4small');
    $('#sl-apply-row').trigger('click');
    assert.equal(input('price').val(),'16');
    assert.equal(input('name').val(),'13');
    assert.equal($('#sl-sample [data-sl-cell="price"]')[0].style.marginBottom,'0.75mm');
    stock('a4');
    assert.equal(input('price').val(),'20');
    assert.equal(input('name').val(),'13');
    stock('thermal58');
    assert.equal(input('price').val(),'20');
    $('[data-sl-retail="compact"]').trigger('click');
    assert.equal(input('price').val(),'11');
    assert.equal($('#sl-sample .sl-price')[0].style.fontSize,'11px');
    stock('thermal80');
    assert.equal(input('price').val(),'16');
    dom.window.close();
});
