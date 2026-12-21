/* The editor, tender preview and printed sale share this renderer. */
(function () {
    'use strict';
    var contract = window.PosnicReceiptDesign;
    var esc = function (v) { return PosnicPro.escapeHtml(v == null ? '' : String(v)); };
    // The API may return angle brackets as entities. Recover only these
    // characters for plain labels. HTML output still goes through esc().
    function displayText(value) {
        return String(value == null ? '' : value).replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    }
    var plain = function (v) { var inert = document.implementation.createHTMLDocument(''); inert.body.innerHTML = v || ''; return inert.body.textContent; };
    var on = function (v) { return v === true || v === 'true' || v === 'enable'; };
    var copy = function (v) { return JSON.parse(JSON.stringify(v)); };
    function label(value) { return PosnicPro.receiptDesignLabel ? PosnicPro.receiptDesignLabel(value) : value; }
    function block(type, extra) { return Object.assign({ id: 'b' + Math.random().toString(36).slice(2), type: type, align: 'left' }, extra || {}); }
    // A clean starting template, separate from migrating a shop's legacy settings.
    function resetLayout(format, layout, branch) {
        var next = standardLayout(format);
        next.blocks = next.blocks.map(function (block) {
            if (!contract.required.includes(block.type)) return block;
            var original = layout.blocks.find(function (b) { return b.type === block.type; });
            if (!original) return block;
            if (block.type === 'store' && !contract.fieldAvailable('fssai', branch)) delete block.fssaiInHeader;
            return Object.assign(contract.resetBlock(original, branch), block, { id: original.id });
        });
        layout.blocks.forEach(function (block) {
            if (block.type === 'field' && !contract.fieldAvailable(block.field, branch)) next.blocks.push(block);
        });
        return next;
    }
    // Localize only when creating a new block. Existing text, including a
    // merchant's copy of a default greeting, belongs to the saved template.
    function defaultGreeting(snapshot) {
        var locale = PosnicPro.i18n.code ? PosnicPro.i18n.code() : 'en';
        if (/^en(?:-|$)/i.test(locale)) return 'Thank you! Visit again.';
        return receiptText(snapshot)('lang_rd_thank_you', 'Thank you for shopping!');
    }
    function standardLayout(format) {
        var sheet = !!contract.formats[format].height;
        var align = contract.formats[format].height ? 'left' : 'center';
        return { fontSize: contract.formats[format].font, blocks: [block('logo', { align: align }), block('store', { align: align, fssaiInHeader: !sheet }), block('transaction', sheet ? {} : { showTitle: false, fontSize: 10 })]
            .concat(['customer_name', 'customer_phone', 'customer_address', 'customer_tax_number'].map(function (field) { return block('field', { field: field }); }))
            .concat([block('items', sheet ? {} : { itemLayout: 'columns', nameMaxChars: 20, lineStyle: 'dotted', fontSize: format === '58' ? 9 : 11 })].concat(sheet ? [] : [block('field', { field: 'total_quantity' })]).concat([block('totals'), block('text', { text: defaultGreeting(), align: 'center' })])) };
    }
    // Shared by the Classic and Modern editors. Normalize transparency to
    // receipt paper and strip file metadata before storing any pixels.
    async function prepareImage(file) {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024)
            throw Error('Choose a PNG, JPEG or WebP image smaller than 5 MB.');
        var image;
        try {
            image = await createImageBitmap(file);
            var scale = Math.min(1, 768 / image.width, 768 / image.height);
            var canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(image.width * scale));
            canvas.height = Math.max(1, Math.round(image.height * scale));
            var ctx = canvas.getContext('2d');
            ctx.fillStyle = '#fff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
            var src = canvas.toDataURL('image/png');
            if (src.length > 400000) src = canvas.toDataURL('image/jpeg', 0.85);
        } catch (_) {
            throw Error('Could not read this image.');
        } finally {
            if (image) image.close();
        }
        if (!contract.image(src)) throw Error('This image is too detailed. Choose a smaller image.');
        return src;
    }
    function defaults(branch, snapshot) {
        var greeting = branch.footer_print == null ? defaultGreeting(snapshot || branch.wording_snapshot) : null;
        // Hardware Manager stores e.g. "58mm", older branches store "58" or 58.
        var roll = /^(58|80|112)(?:mm)?$/.exec(String(branch.print_width));
        var result = { version: 1, defaultFormat: branch.print_type === 'a4' ? 'a4' : roll ? roll[1] : '80', layouts: {} };
        Object.keys(contract.formats).forEach(function (format) {
            var sheet = !!contract.formats[format].height;
            var blocks = [];
            if (on(branch.print_logoimg)) blocks.push(block('logo', { align: sheet ? 'left' : 'center' }));
            if (branch.header_print && branch.header_print !== 'default') blocks.push(block('text', { text: plain(branch.header_print), align: 'center' }));
            blocks.push(block('store', { align: sheet ? 'left' : 'center', fssaiInHeader: !sheet }), block('transaction', sheet ? {} : { showTitle: false, fontSize: 10 }));
            if (branch.customer_print == null || on(branch.customer_print)) ['customer_name', 'customer_phone', 'customer_address'].forEach(function (field) { blocks.push(block('field', { field: field })); });
            Object.keys({ table: 1, order_type: 1, covers: 1, steward: 1, session: 1, fssai: 1, source: 1 }).forEach(function (field) {
                var key = { order_type: 'dine_type' }[field] || field;
                if (contract.fieldAvailable(field, branch) && on(branch['bill_print_' + key])) blocks.push(block('field', { field: field }));
            });
            blocks.push(block('items', { hsn: contract.fieldAvailable('hsn', branch) && on(branch.bill_print_hsn), itemLayout: sheet ? 'detailed' : 'columns', nameMaxChars: 20, lineStyle: 'dotted', fontSize: sheet ? undefined : format === '58' ? 9 : 11 }), block('totals'));
            if (on(branch.bill_print_total_qty) || (!sheet && branch.bill_print_total_qty == null)) blocks.push(block('field', { field: 'total_quantity' }));
            if (on(branch.print_sale_notes)) blocks.push(block('field', { field: 'sale_note' }));
            if (greeting) blocks.push(block('text', { text: greeting, align: 'center' }));
            if (branch.footer_print) blocks.push(block('text', { text: plain(branch.footer_print), align: 'center' }));
            if (branch.footer_image_caption) blocks.push(block('text', { text: branch.footer_image_caption, align: 'center' }));
            if (branch.footer_qr_url) blocks.push(block('qr', { text: branch.footer_qr_url, src: branch.footer_image || '', width: sheet ? 20 : 50, align: 'center' }));
            else if (contract.image(branch.footer_image)) blocks.push(block('image', { src: branch.footer_image, width: sheet ? 25 : 65, align: 'center' }));
            if (on(branch.receipt_barcode)) blocks.push(block('barcode', { align: 'center' }));
            if (on(branch.print_url)) blocks.push(block('field', { field: 'brand_url', align: 'center' }));
            result.layouts[format] = { fontSize: contract.formats[format].font, blocks: blocks };
        });
        return result;
    }
    function safeImage(src) {
        if (contract.image(src)) return src;
        if (!src || /[<>"'\s]/.test(src)) return '';
        try {
            var url = new URL(src, document.baseURI);
            return url.protocol === 'https:' || (url.protocol === 'http:' && url.origin === new URL(document.baseURI).origin) ? url.href : '';
        } catch (_) { return ''; }
    }
    function barcode(text) {
        if (!text || !$.fn.barcode) return '';
        var canvas = $('<canvas>');
        canvas.barcode(String(text), 'code128', { output: 'canvas', barWidth: 2, barHeight: 42, showHRI: true });
        return canvas[0].toDataURL('image/png');
    }
    function formatFor(data, requested) {
        if (!data.receipt_designs) return requested;
        if (requested === 'a4' || requested === 'a5' || requested === 'letter') return requested;
        if (['58', '80', '112'].indexOf(requested) !== -1) return requested;
        if (requested === 'standard') return PosnicPro.local.get('print_width') ? PosnicPro.resolvePaperWidth() : data.receipt_designs.defaultFormat;
        if (PosnicPro.printSettings) {
            var paper = PosnicPro.printSettings.saleFormat();
            if (contract.formats[paper]) return paper;
        }
        return data.receipt_designs.defaultFormat;
    }
    function headerValue(value) {
        return '<span class="rd-header-value">' + esc(value) + '</span>';
    }
    function sampleTaxEnabled(branch) { return ![false, 'false', 'disable'].includes(branch.module_tax_enable); }
    function sampleIndianGst(branch) {
        var country = String(branch.branch_country || branch.country || branch.sortname || PosnicPro.local.get('country_setting') || '').trim().toLowerCase();
        return country ? ['india', 'in', 'ind'].includes(country) : ['gst_on', 'enable', true, 'true'].includes(branch.indian_gst) || ['enable', true, 'true'].includes(branch.gst);
    }
    function sampleReceipt(branch, design, format, sampleInterstate, sampleQuoteQr) {
        var t = label, schema = contract;
        var item = function (name, price, qty) { return { item_name: name, item_price: price, item_quantity: qty, item_unit: 'ea', total_amount: price * qty, hsn_code: '1234' }; };
        var tax = sampleTaxEnabled(branch) ? 2.25 : 0;
        var taxRows = !tax ? [] : sampleIndianGst(branch) ? (sampleInterstate ? [{ label: t('IGST') + ' 5%', amount: tax }] : [{ label: t('CGST') + ' 2.5%', amount: 1.13 }, { label: t('SGST') + ' 2.5%', amount: 1.12 }]) : [{ label: t(schema.taxLabel(branch, PosnicPro.local.get('country_setting'))) + ' 5%', amount: tax }];
        var sampleQuote = design.quoteFooter && design.quoteFooter.source === 'thirukkural'
            ? { source: 'thirukkural', number: 1, text: 'அகர முதல எழுத்தெல்லாம் ஆதி\nபகவன் முதற்றே உலகு.', qr: design.quoteFooter.showQr ? sampleQuoteQr : undefined }
            : design.quoteFooter && design.quoteFooter.source === 'custom'
                ? { source: 'custom', text: (design.quoteFooter.quotes || [])[0] || '' } : null;
        return Object.assign({}, branch, { receipt_designs: design, receipt_quote: sampleQuote, sales_id: 'S-000128', created_date: new Date().toLocaleString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }),
            customer_name: 'Alex Morgan', customer_phone: '+1 202 555 0148', customer_email: 'alex@example.com', customer_address: '24 Market Street',
            customer_gstin: '', customer_tax_number: contract.layoutFor(design, format).blocks.some(function (b) { return b.field === 'customer_tax_number'; }) ? 'TAX-123456' : '',
            items: [item('Everyday notebook', 12, 2), item('Reusable travel cup', 18, 1), item('Gift wrap', 3, 1)],
            items_subtotal: 45, items_total: 45 + tax, tax: tax, receipt_tax_rows: taxRows, discount: 0, sale_extra_discount: 0, round_off: 0, charges: [],
            sales_description: t('Please keep this receipt for your records.'), payment_mode: 'Card', partial_check: 'false',
            table_number: '12', dine_type: 'Dine in', covers: 2, steward_name: 'Sam', serving_session: 'Lunch', order_source: 'Counter' });
    }
    function transactionDate(value, block, dateOrder) {
        var text = String(value || '');
        if ((!block.dateFormat || block.dateFormat === 'auto') && (!block.timeFormat || block.timeFormat === 'auto')) return text;
        // Receipt payloads use DD/MM/YYYY; do not let Date.parse reinterpret
        // an ambiguous shop-local date or change its timezone.
        var m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?)?$/i);
        var iso = !m && text.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?)?$/);
        if (iso) m = [iso[0], iso[3], iso[2], iso[1], iso[4], iso[5]];
        if (!m) return text;
        if (!iso && dateOrder === 'mdy') { var swap = m[1]; m[1] = m[2]; m[2] = swap; }
        var day = m[1].padStart(2, '0'), month = m[2].padStart(2, '0'), year = m[3];
        var originalDate = text.split(/[T ,]/)[0];
        var date = { dmy: day + '/' + month + '/' + year, 'dmy-short': day + '/' + month + '/' + year.slice(-2), mdy: month + '/' + day + '/' + year, ymd: year + '-' + month + '-' + day }[block.dateFormat] || originalDate;
        if (!m[4] || block.timeFormat === 'none') return date;
        var hour = Number(m[4]);
        if (m[6]) hour = hour % 12 + (m[6].toLowerCase() === 'pm' ? 12 : 0);
        var time = block.timeFormat === '12h' ? String(hour % 12 || 12).padStart(2, '0') + ':' + m[5] + (hour >= 12 ? ' PM' : ' AM')
            : block.timeFormat === '24h' ? String(hour).padStart(2, '0') + ':' + m[5]
            : m[4] + ':' + m[5] + (m[6] ? ' ' + m[6] : '');
        return date + ' ' + time;
    }
    function thermalDate(value) {
        // Keep the supplied locale and date order. A clock and its day period
        // travel together; narrow paper can wrap between the date and time.
        var parts = String(value || '').match(/^(.*?[\s,])(\p{Nd}{1,2}:\p{Nd}{2}.*)$/u);
        return parts ? headerValue(parts[1].trim()) + ' ' + headerValue(parts[2]) : headerValue(value);
    }
    // Group adjacent invoice blocks without changing the shop's block order.
    // A moved text/image/divider remains exactly where the designer placed it.
    function pairFields(blocks) {
        var result = [];
        for (var i = 0; i < blocks.length; i++) {
            var first = blocks[i], next = blocks[i + 1];
            if (first.half && next && next.half) {
                result.push({ type: 'fieldrow', customer: first.customer && next.customer, supporting: true,
                    html: '<div class="rd-field-row">' + first.html + next.html + '</div>' });
                i++;
            } else result.push(first);
        }
        return result;
    }
    function composeSheet(blocks) {
        var html = '', at = 0;
        while (at < blocks.length) {
            var group = [];
            var header = ['logo', 'store', 'transaction'];
            if (header.indexOf(blocks[at].type) !== -1) {
                while (at < blocks.length && header.indexOf(blocks[at].type) !== -1 && !group.some(function (b) { return b.type === blocks[at].type; })) group.push(blocks[at++]);
                var groupHtml = group.map(function (b) { return b.html; }).join('');
                html += group.some(function (b) { return b.type !== 'logo'; }) ? '<div class="rd-invoice-header' + (group.some(function (b) { return b.type === 'logo'; }) ? ' has-logo' : '') + '">' + groupHtml + '</div>' : groupHtml;
            } else if (blocks[at].customer) {
                while (at < blocks.length && blocks[at].customer) group.push(blocks[at++]);
                html += '<div class="rd-invoice-customer"><div class="rd-invoice-label">' + esc(label('Customer')) + '</div><div class="rd-invoice-customer-fields">' + group.map(function (b) { return b.html; }).join('') + '</div></div>';
            } else if (blocks[at].type === 'totals') {
                var totals = blocks[at++].html;
                while (at < blocks.length && blocks[at].supporting) group.push(blocks[at++]);
                html += '<div class="rd-invoice-summary">' + totals + (group.length ? '<div class="rd-invoice-supporting">' + group.map(function (b) { return b.html; }).join('') + '</div>' : '') + '</div>';
            } else html += blocks[at++].html;
        }
        return html;
    }
    function sheetCss(format) {
        var compact = format === 'a5';
        return '.rd-sheet{--rd-invoice-gap:' + (compact ? '5mm' : '8mm') + ';--rd-row-pad:' + (compact ? '2mm' : '3.5mm') + ';}' +
            '.rd-invoice-header{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);gap:3mm var(--rd-invoice-gap);align-items:start;border-bottom:2px solid #202936;padding:0 0 ' + (compact ? '4mm' : '7mm') + ';margin-bottom:' + (compact ? '4mm' : '7mm') + ';break-inside:avoid;}' +
            '.rd-invoice-header>.rd-block{margin:0;min-width:0;grid-row:1;}.rd-invoice-header>.rd-block-store{grid-column:1;}.rd-invoice-header>.rd-block-transaction{grid-column:2;text-align:right!important;}' +
            '.rd-invoice-header.has-logo{grid-template-columns:' + (compact ? '12mm' : '18mm') + ' minmax(0,1.6fr) minmax(0,1fr);}' +
            '.rd-invoice-header.has-logo>.rd-block-logo{grid-column:1;}.rd-invoice-header.has-logo>.rd-block-store{grid-column:2;}.rd-invoice-header.has-logo>.rd-block-transaction{grid-column:3;}' +
            '.rd-invoice-header .rd-block-logo img{width:auto!important;max-width:100%;max-height:' + (compact ? '12mm' : '18mm') + '!important;}' +
            '.rd-sheet .rd-store{border:0;padding:0;}.rd-sheet .rd-store h1{font-size:' + (compact ? '1.8em' : '2.2em') + ';line-height:1.15;margin-bottom:3mm;letter-spacing:-.025em;}' +
            '.rd-sheet .rd-store-contact,.rd-sheet .rd-store p{color:#46505d;line-height:' + (compact ? '1.45' : '1.6') + ';}' +
            '.rd-invoice-title{font-size:' + (compact ? '1.7em' : '2.1em') + ';font-weight:700;letter-spacing:.08em;margin-bottom:3mm;line-height:1.2;}' +
            '.rd-invoice-meta{text-align:right;}.rd-invoice-meta dl{margin:0;}.rd-invoice-meta dt{font-size:.85em;color:#596371;margin-top:2mm;}.rd-invoice-meta dd{margin:0;font-weight:600;}' +
            '.rd-invoice-label{text-transform:uppercase;letter-spacing:.1em;font-size:.8em;font-weight:700;color:#596371;margin-bottom:2mm;}' +
            '.rd-invoice-customer{border-bottom:1px solid #ccd2d9;padding-bottom:' + (compact ? '3mm' : '4mm') + ';margin-bottom:' + (compact ? '4mm' : '5mm') + ';break-inside:avoid;}' +
            '.rd-invoice-customer-fields{display:grid;grid-template-columns:1fr 1fr;gap:1.5mm var(--rd-invoice-gap);}.rd-invoice-customer-fields .rd-block{margin:0;min-width:0;}' +
            '.rd-invoice-customer-fields .rd-field-customer_name,.rd-invoice-customer-fields .rd-field-customer_address{grid-column:1/-1;}' +
            '.rd-field-customer_name .rd-text{font-size:1.15em;font-weight:600;}.rd-invoice-customer-fields .rd-field-customer_name .rd-field-label{display:none;}' +
            '.rd-sheet .rd-block-items{margin-bottom:5mm;}' +
            '.rd-sheet th{background:#edf0f4;border-top:1px solid #202936;border-bottom:1px solid #202936;font-size:.85em;text-transform:uppercase;letter-spacing:.03em;padding:3mm 2mm;}' +
            '.rd-sheet td{padding:var(--rd-row-pad) 2mm;border-bottom:1px solid #dce0e5;}.rd-sheet .rd-number{font-variant-numeric:tabular-nums;}' +
            '.rd-invoice-summary{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:var(--rd-invoice-gap);margin-bottom:5mm;break-inside:avoid;}.rd-invoice-summary>.rd-block-totals{grid-column:2;grid-row:1;margin:0;min-width:0;}.rd-invoice-supporting{grid-column:1;grid-row:1;min-width:0;}' +
            '.rd-sheet .rd-totals{width:100%;border-top:1px solid #ccd2d9;padding-top:2mm;}.rd-sheet .rd-total-row{padding:1mm 2mm;margin:0;}' +
            '.rd-sheet .rd-grand-total{border-top:2px solid #202936;border-bottom:2px solid #202936;background:#edf0f4;padding:3mm 2mm;margin:2mm 0;font-size:1.3em;}' +
            '.rd-sheet .rd-block-totals{margin-bottom:' + (compact ? '4mm' : '8mm') + ';}.rd-invoice-end{display:flex;align-items:flex-end;gap:var(--rd-invoice-gap);border-top:1px solid #ccd2d9;margin-top:' + (compact ? '4mm' : '8mm') + ';padding-top:3mm;break-inside:avoid;}' +
            '.rd-invoice-end-notes{flex:1;min-width:0;}.rd-invoice-end .rd-terms{margin:0 0 3mm;}';
    }
    function css(format, font) {
        var f = contract.formats[format];
        var sheet = !!f.height;
        return '@page{size:' + (sheet ? f.width + 'mm ' + f.height + 'mm' : 'auto') + ';margin:' + (sheet ? '12mm' : '0') + ';}' +
            'html,body{margin:0!important;padding:0!important;background:#fff!important;color:#161b25!important;}' +
            '.rd-document,.rd-document *{box-sizing:border-box;}' +
            '.rd-signature{display:inline-block;text-align:center;vertical-align:top;}.rd-signature img{display:block;margin:0 auto;max-height:18mm;max-width:100%;}.rd-signature-blank{height:12mm;}.rd-signature-line{border-top:1px solid #777;padding-top:1mm;margin-top:1mm;font-size:.85em;}' +
            '.rd-document{width:' + f.content + 'mm;max-width:100%;margin:0 auto;font:' + font + 'px/' + (sheet ? '1.5 Arial,sans-serif' : '1.25 monospace') + ';color:#111;overflow-wrap:anywhere;}' +
            '.rd-block{margin:0 0 ' + (sheet ? '14px' : '4px') + ';break-inside:avoid;}' +
            '.rd-field-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);column-gap:3mm;break-inside:avoid;}.rd-field-row>.rd-block{min-width:0;}.rd-invoice-customer-fields>.rd-field-row{grid-column:1/-1;}' +
            '.rd-block-items{break-inside:auto;}.rd-document h1{font-size:1.7em;line-height:1.2;margin:0 0 5px;color:#111;}' +
            '.rd-store-contact{white-space:pre-line;}.rd-document p{margin:2px 0;}.rd-document img{height:auto;max-width:100%;object-fit:contain;}' +
            '.rd-document table{width:100%;border-collapse:collapse;table-layout:fixed;font:inherit;color:inherit;}' +
            '.rd-document th{font-weight:bold;border-top:1px solid #333;border-bottom:1px solid #333;text-align:left;padding:7px 3px;}' +
            '.rd-document td{padding:6px 3px;vertical-align:top;border-bottom:1px solid #ddd;}.rd-document tr{break-inside:avoid;}.rd-document thead{display:table-header-group;}' +
            '.rd-item-unit{display:block;white-space:normal;overflow-wrap:anywhere;font-size:.94em;}.rd-unit-sums{white-space:normal;overflow-wrap:anywhere;}.rd-unit-sums bdi{display:inline-block;max-width:100%;}' +
            '.rd-row-number{white-space:nowrap;vertical-align:top;text-align:left;}.rd-item-fixed{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}.rd-total-quantity{font-weight:bold;}' +
            '.rd-document:not(.rd-sheet) .rd-amount{padding-right:0;}.rd-unit{padding-left:6px!important;}' +
            '.rd-number{text-align:right!important;white-space:normal;}.rd-line-detail{font-size:.88em;color:#444;}' +
            '.rd-returns .rd-total-row{flex-wrap:wrap;gap:1px 6px;}.rd-returns .rd-total-row>span:last-child{margin-inline-start:auto;max-width:100%;text-align:end;}' +
            '.rd-total-row{display:flex;justify-content:space-between;gap:12px;margin:3px 0;}.rd-grand-total{font-size:1.3em;font-weight:bold;border-top:2px solid #111;padding-top:7px;margin-top:8px;}' +
            '.rd-totals{width:' + (sheet ? '48%' : '100%') + ';margin-left:auto;}.rd-transaction{display:flex;flex-wrap:wrap;justify-content:space-between;gap:2px 12px;border-bottom:1px solid #bbb;padding-bottom:8px;}' +
            '.rd-transaction>strong,.rd-transaction-date{flex:0 0 auto;min-width:0;max-width:100%;}.rd-transaction-date{margin-left:auto;text-align:right;}' +
            '.rd-header-value{display:inline-block;max-width:100%;vertical-align:top;overflow-wrap:anywhere;}' +
            '.rd-muted{color:#555;font-size:.9em;}.rd-text{white-space:pre-wrap;}.rd-divider{border:0;border-top:1px dashed #777;margin:10px 0;}' +
            '.rd-sheet .rd-store{padding-bottom:12px;border-bottom:2px solid #222;}.rd-terms{margin-top:20px;font-size:.9em;white-space:pre-line;}' +
            (sheet ? sheetCss(format) :
                '.rd-document{display:flow-root;padding:1mm 0;}.rd-block:last-child{margin-bottom:0;}' +
                '.rd-document th{padding:3px 2px;}.rd-document td{padding:3px 2px;}' +
                '.rd-document h1{margin-bottom:3px;}.rd-document p{margin:0;}' +
                '.rd-total-row{margin:1px 0;flex-wrap:wrap;gap:0 6px;}.rd-total-row>span:last-child{margin-left:auto;text-align:right;font-variant-numeric:tabular-nums;}' +
                '.rd-grand-total{font-size:1em;padding-top:4px;margin-top:4px;}' +
                '.rd-document .rd-fixed-columns th.rd-number{white-space:normal;font-size:.92em;}' +
                '.rd-transaction{padding-bottom:4px;}.rd-divider{margin:4px 0;}' +
                '.rd-block-logo,.rd-block-image,.rd-block-qr,.rd-block-barcode{line-height:0;}.rd-document img{vertical-align:top;}') +
            '@media print{.rd-document{max-width:none!important;}body{width:auto!important;min-width:0!important;}}';
    }
    function layoutCss(format, font, fixedItems) {
        var line = fixedItems && ['solid', 'dashed', 'dotted'].includes(fixedItems.lineStyle) ? fixedItems.lineStyle : 'dotted';
        return css(format, Number(font)) + (fixedItems ? '.rd-fixed-columns .rd-number{white-space:nowrap;}.rd-fixed-columns td{border-bottom:0;padding-top:2px;padding-bottom:2px;}.rd-fixed-columns th,.rd-total-quantity td,.rd-grand-total{border-color:#333;border-top-style:' + line + ';border-bottom-style:' + line + ';}.rd-transaction{border-bottom-style:' + line + ';}.rd-total-quantity td{border-top:1px ' + line + ' #333;padding-top:6px;}.rd-grand-total{border-top-width:1px;border-bottom:1px ' + line + ' #333;padding-bottom:6px;}' : '');
    }
    function receiptText(snapshot) {
        var locale = PosnicPro.i18n.code ? PosnicPro.i18n.code() : 'en';
        var saved = snapshot && snapshot.schemaVersion === 1 && snapshot.locales && snapshot.locales[locale];
        return function (key, fallback) {
            return saved && saved.values && typeof saved.values[key] === 'string'
                ? saved.values[key] : snapshot
                    ? ((PosnicPro.i18n._dict || {})[key] || fallback)
                    : PosnicPro.i18n.t(key, fallback);
        };
    }
    function render(data, format, preview) {
        var text = receiptText(!preview && data.wording_snapshot);
        var label = function (value) {
            return PosnicPro.receiptDesignLabel ? PosnicPro.receiptDesignLabel(value, text) : value;
        };
        if (data.tip_in_total) data = Object.assign({}, data, PosnicSalePayments.receiptAmounts(data, text('lang_tip_title', 'Tip')));
        var designs = data.receipt_designs;
        format = formatFor(data, format);
        var layout = contract.layoutFor(designs, format);
        var sheet = !!contract.formats[format].height;
        var currency = (typeof data.currency_type === 'string' ? data.currency_type : '') || PosnicPro.local.get('currencySign') || '';
        var numberLocale = contract.numberLocale(data, PosnicPro.local.get('country_setting'));
        var digits = data.receipt_returns ? data.receipt_returns.digits : 2;
        var columnAmount = function (v) {
            return numberLocale ? Number(v || 0).toLocaleString(numberLocale, { minimumFractionDigits: digits, maximumFractionDigits: digits }) : Number(v || 0).toFixed(digits);
        };
        var tightDollar = !sheet && currency.trim().endsWith('$');
        var money = function (v) { return (tightDollar ? esc(currency.trim()) : esc(currency) + ' ') + esc(Number(v || 0).toLocaleString(numberLocale, { minimumFractionDigits: digits, maximumFractionDigits: digits })); };
        // Only exact built-in tenders are labels. Keep merchant-defined
        // names and rows containing a printed reference intact.
        var tenderLabel = function (method) {
            if (method === 'Cash') return text('lang_cash', 'Cash');
            if (method === 'Card') return text('lang_card', 'Card');
            if (method === 'Wallet') return text('lang_wallet', 'Wallet :').replace(/\s*[:：]\s*$/, '');
            return method;
        };
        var pair = function (name, value, total) { return '<div class="rd-total-row' + (total ? ' rd-grand-total' : '') + '"><span>' + esc(label(name)) + '</span><span>' + value + '</span></div>'; };
        var items = data.items || [];
        // Saved/reprinted receipts can supply canonical lines without legacy items.
        // Totals and the visible rows must use the same source.
        var receiptItems = Array.isArray(data.receipt_line_rows) ? data.receipt_line_rows.map(function (line) {
            return Object.assign({}, line, { item_name: line.name, item_quantity: Number(line.qty), item_price: Number(line.rate), total_amount: line.amount, hsncode: line.hsn, item_unit: line.unit || line.item_unit || '' });
        }) : items;
        // Sum the exact selling quantities shown on the receipt, never base
        // stock conversions or a count that mixes pieces and measurements.
        var unitOf = function (item) { return String(item.item_unit || '').trim(); };
        var quantities = new Map();
        receiptItems.forEach(function (item) {
            var unit = unitOf(item);
            quantities.set(unit, (quantities.get(unit) || 0) + Number(item.item_quantity || 0));
        });
        var mixed = quantities.size > 1;
        var grouped = Array.from(quantities, function (entry) {
            var quantity = Number(entry[1].toFixed(6));
            return mixed ? quantity + ' ' + (entry[0] || label('Qty')) : String(quantity);
        });
        var unitTotals = function () {
            return '<span class="rd-unit-sums">' + grouped.map(function (value) {
                return '<bdi>' + esc(value) + '</bdi>';
            }).join(' · ') + '</span>';
        };
        var present = function (v) { return v !== undefined && v !== null && v !== false && String(v).trim() !== ''; };
        var gstNumber = [data.customer_gstin, data.customer_gstin_number, data.customer_gst_number].find(present);
        var taxNumber = present(gstNumber) ? gstNumber : data.customer_tax_number;
        var registrationLabel = contract.taxRegistrationLabel(data, PosnicPro.local.get('country_setting'));
        var fieldLabel = function (field) { return label({ customer_name: 'Name', customer_phone: 'Phone', customer_email: 'Email', customer_address: 'Address', customer_tax_number: present(gstNumber) ? registrationLabel : text('lang_tax_id', 'Tax ID'), fssai: 'FSSAI' }[field] || contract.fields[field]); };
        var pendingGoods = data.pending_goods_receipt === true;
        var beforePayment = pendingGoods || preview || !data.sales_id;
        var documentTitle = pendingGoods ? label('Bill') : beforePayment ? (present(data.branch_gstin_number) || on(data.gst) ? label('Tax invoice') : label('Bill')) : label('Receipt');
        var hasField = function (field) { return layout.blocks.some(function (b) { return b.type === 'field' && b.field === field; }); };
        var values = {
            customer_name: data.customer_name, customer_phone: data.customer_phone, customer_email: data.customer_email,
            customer_tax_number: taxNumber,
            customer_address: data.customer_address, sale_note: data.sales_description, brand_url: data.website || PosnicPro.BRAND_URL,
            total_quantity: grouped.join(' · ') || '0',
            table: data.table_number, order_type: PosnicPro.wording ? PosnicPro.wording.orderType(data.dine_type) : data.dine_type, covers: data.covers || data.person_count,
            steward: data.steward_name || data.steward || data.created_by || data.user_name, session: data.serving_session || data.session_name,
            fssai: (layout.blocks.find(function (block) { return block.type === 'store'; }) || {}).fssaiText || data.branch_fssai_number, source: data.order_source || data.source,
        };
        var fixedItems = !sheet && layout.blocks.find(function (b) { return b.type === 'items' && b.itemLayout === 'columns'; });
        var quantityInTable = fixedItems || (sheet && layout.blocks.some(function (b) { return b.type === 'items'; }));
        var headerFssai = layout.blocks.some(function (b) { return b.type === 'store' && b.fssaiInHeader; });
        var rendered = layout.blocks.map(function (b) {
            var content = '';
            if (b.type === 'field' && ((b.field === 'fssai' && headerFssai) || (b.field === 'total_quantity' && quantityInTable))) return '';
            if (b.type === 'field' && !contract.fieldAvailable(b.field, data)) return '';
            if (b.type === 'store') {
                function storeText(key, fallback) { return displayText(b[key]).trim() || fallback || ''; }
                var storeName = storeText('nameText', data.branch_name || data.store_name || PosnicPro.local.get('branchname'));
                function addressText(value) {
                    var text = plain(value || '').trim();
                    return /^(not provided|not available|not set|n\/a|null|undefined)$/i.test(text) ? '' : text;
                }
                var storeAddress = addressText(b.addressText) || addressText(data.printing_address) || addressText(data.store_address);
                var storePhone = storeText('phoneText', data.store_telephone);
                var storeEmail = storeText('emailText', data.store_email);
                var storeRegistration = storeText('registrationText', data.branch_gstin_number);
                var storeFssai = storeText('fssaiText', data.branch_fssai_number);
                content = '<div class="rd-store">';
                if (b.showName !== false && storeName) content += '<h1>' + esc(storeName) + '</h1>';
                if (b.showAddress !== false && storeAddress) content += '<div class="rd-store-contact" style="white-space:pre-line">' + esc(storeAddress) + '</div>';
                if (b.showPhone !== false && storePhone) content += '<p>' + esc(storePhone) + '</p>';
                if (b.showEmail !== false && storeEmail) content += '<p>' + esc(storeEmail) + '</p>';
                if (b.showRegistration !== false && storeRegistration) content += '<p>' + esc(registrationLabel) + ': ' + esc(storeRegistration) + '</p>';
                if (contract.fieldAvailable('fssai', data) && present(storeFssai) && (headerFssai || !hasField('fssai'))) content += '<p>' + esc(fieldLabel('fssai')) + ': ' + esc(String(storeFssai).trim()) + '</p>';
                content += '</div>';
            } else if (b.type === 'transaction') {
                var receiptDate = data.receipt_date || data.created_date || data.date || '';
                var formattedDate = transactionDate(receiptDate, b, data.receipt_date_order);
                var customLabel = displayText(b.labelText).trim();
                if (sheet) {
                    content = '<div class="rd-invoice-meta"><div class="rd-invoice-title">' + esc(documentTitle) + '</div><dl>';
                    if (data.sales_id) content += '<dt>' + esc(customLabel || (beforePayment ? text('lang_bill_no', 'Bill no') : text('lang_rd_receipt_number', 'Receipt number'))) + '</dt><dd>' + esc(data.sales_id) + '</dd>';
                    content += '<dt>' + esc(text('lang_date_title', 'Date')) + '</dt><dd>' + esc(formattedDate) + '</dd></dl></div>';
                } else {
                    var billPrefix = '';
                    if (b.showTitle === false && data.sales_id) {
                        var prefix = text('lang_bill_no', 'Bill no') + ': ';
                        var headerText = prefix + data.sales_id + formattedDate;
                        // Thermal headers use monospace. Reserve a small gap and allow
                        // for bold glyphs; omit only the label when the row is too wide.
                        var headerSize = Number(b.fontSize) || layout.fontSize;
                        if (Array.from(headerText).length * headerSize * 0.605 + 4 <= contract.formats[format].content * 96 / 25.4) billPrefix = prefix;
                    }
                    content = '<div class="rd-transaction"' + (b.showTitle === false ? ' style="column-gap:4px"' : '') + '><strong>' + (customLabel ? esc(customLabel) + ' ' : b.showTitle === false ? esc(billPrefix) : esc(documentTitle)) + (data.sales_id ? (customLabel || b.showTitle === false ? '' : ' ') + headerValue(data.sales_id) : '') + '</strong><span class="rd-transaction-date">' + thermalDate(formattedDate) + '</span></div>';
                }
                if (!data.sales_id && !pendingGoods) content += '<p class="rd-pending-number">' + esc(text('lang_receipt_number_after_save', 'Receipt number is assigned after saving the sale.')) + '</p>';
                if (present(taxNumber) && !hasField('customer_tax_number')) content += '<p class="rd-customer-tax">' + esc(fieldLabel('customer_tax_number')) + ': ' + esc(String(taxNumber).trim()) + '</p>';
            } else if (b.type === 'items') {
                var compact = !sheet && b.itemLayout === 'compact';
                var columns = !sheet && b.itemLayout === 'columns';
                var showHsn = b.hsn && contract.fieldAvailable('hsn', data);
                var hsnColumn = columns && format === '112' && showHsn;
                var serialWidth = b.showRowNumbers ? (sheet ? 6 : format === '58' ? 15 : format === '80' ? 12 : 9) : 0;
                var unitWidth = b.showUnit ? 10 : 0;
                var itemWidth = (hsnColumn ? 36 : sheet ? 46 : columns ? (format === '58' ? 40 : 46) : compact ? 68 : 60) - serialWidth - unitWidth;
                var widths = sheet ? [12, 20, 22] : columns ? (hsnColumn ? [16, 18, 8, 22] : format === '58' ? [23, 12, 25] : [20, 10, 24]) : [compact ? 32 : 40];
                // Reserve a full character gap between rate and quantity on larger roll type.
                if (columns && format === '80' && (b.fontSize || layout.fontSize) >= 12) {
                    itemWidth -= 4;
                    widths[1] += 4;
                }
                // A short translated word can still span several wide glyphs.
                // Preserve both price columns and wrap the item at the existing
                // character limit instead of clipping it to the narrower cell.
                var extraQuantity = 0;
                if (columns && (format === '58' || format === '80')) {
                    var heading = label('Qty');
                    if (Array.from(heading).length > 3 || /[\u0900-\u0dff\u2e80-\u9fff]/.test(heading)) {
                        extraQuantity = Math.max(0, Math.min(itemWidth - 24, (format === '58' ? 20 : 17) - widths[1]));
                        widths[1] += extraQuantity;
                        itemWidth -= extraQuantity;
                    }
                }
                if (b.showUnit) widths.splice(sheet ? 1 : widths.length - 1, 0, unitWidth);
                var unitHeading = b.showUnit ? '<th class="rd-unit">' + esc(label('Unit')) + '</th>' : '';
                content = '<table' + (columns ? ' class="rd-fixed-columns"' : '') + '><colgroup>' + (b.showRowNumbers ? '<col style="width:' + serialWidth + '%">' : '') + '<col style="width:' + itemWidth + '%">' + widths.map(function (width) { return '<col style="width:' + width + '%">'; }).join('') + '</colgroup><thead><tr>' + (b.showRowNumbers ? '<th class="rd-row-number">' + esc(b.rowNumberLabel == null ? label('S.No') : displayText(b.rowNumberLabel)) + '</th>' : '') + (extraQuantity ? '<th style="font-size:.92em;padding-inline:1px">' : '<th>') + esc((displayText(b.heading) || (columns ? label('Item name') : label('Item'))) + (compact ? ' × ' + label('Qty') : '')) + '</th>' + (hsnColumn ? '<th class="rd-number">' + esc(text('lang_hsn_2', 'HSN')) + '</th>' : '') + (sheet ? '<th class="rd-number rd-quantity">' + esc(label('Qty')) + '</th>' + unitHeading + '<th class="rd-number">' + esc(label('Unit price')) + '</th>' : (columns ? '<th class="rd-number">' + esc(label('Rate')) + '</th><th class="rd-number rd-quantity">' + esc(label('Qty')) + '</th>' : '') + unitHeading) + '<th class="rd-number rd-amount">' + esc(label('Amount')) + '</th></tr></thead><tbody>';
                receiptItems.forEach(function (item, index) {
                    var qty = Number(item.item_quantity || 0);
                    var hsn = item.hsncode || item.hsn_code || item.hsn || (/^\d{4,8}$/.test(item.tax_name || '') ? item.tax_name : '');
                    var name = PosnicPro.printItemName ? PosnicPro.printItemName(item, 'receipt') : item.item_name;
                    // Older sale snapshots can contain encoded angle brackets.
                    // Restore one layer as text before measuring, then escape at output.
                    name = String(name || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
                    if (columns) {
                        var chars = Array.from(String(name || ''));
                        var limit = b.nameMaxChars || 24;
                        name = chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : chars.join('');
                    }
                    var unit = unitOf(item);
                    var inlineUnit = !b.showUnit && unit && (mixed || !Number.isInteger(qty) || !/^(qty|ea|pc)$/i.test(unit));
                    content += '<tr>' + (b.showRowNumbers ? '<td class="rd-row-number">' + (index + 1) + '</td>' : '') + '<td' + (columns && !extraQuantity ? ' class="rd-item-fixed"' : '') + '>' + esc(name) + (compact ? ' × ' + esc(qty) : '') +
                        (inlineUnit && (columns || compact) ? (compact ? ' <bdi>' : '<bdi class="rd-item-unit">') + esc(unit) + '</bdi>' : '') + (showHsn && !hsnColumn && hsn ? '<div class="rd-line-detail">HSN/SAC: ' + esc(hsn) + '</div>' : '');
                    if (!sheet && !compact && !columns) content += '<div class="rd-line-detail">' + esc(qty + (b.showUnit ? '' : ' ' + unit) + ' × ') + money(item.item_price) + '</div>';
                    if (Number(item.item_discount) || Number(item.item_discount_percentage)) content += '<div class="rd-line-detail">' + esc(label('Discount')) + ': ' + (Number(item.item_discount_percentage) ? esc(item.item_discount_percentage) + '%' : money(item.item_discount)) + '</div>';
                    var unitCell = b.showUnit ? '<td class="rd-unit">' + esc(item.item_unit || '') + '</td>' : '';
                    content += '</td>' + (hsnColumn ? '<td class="rd-number rd-hsn">' + esc(hsn) + '</td>' : '') + (sheet ? '<td class="rd-number rd-quantity">' + esc(qty + (b.showUnit ? '' : ' ' + (item.item_unit || ''))) + '</td>' + unitCell + '<td class="rd-number">' + money(item.item_price) + '</td>' : (columns ? '<td class="rd-number">' + columnAmount(item.item_price) + '</td><td class="rd-number rd-quantity">' + esc(qty) + '</td>' : '') + unitCell) + '<td class="rd-number rd-amount">' + (columns ? columnAmount(item.total_amount) : money(item.total_amount)) + '</td></tr>';
                });
                if ((columns || sheet) && hasField('total_quantity') && mixed) {
                    var span = widths.length + 1 + (b.showRowNumbers ? 1 : 0);
                    content += '<tr class="rd-total-quantity"><td colspan="' + span + '">' +
                        esc(label('Total Items')) + ': ' + receiptItems.length + '<br>' + unitTotals() + '</td></tr>';
                } else if ((columns || sheet) && hasField('total_quantity')) content += '<tr class="rd-total-quantity"><td colspan="' + ((sheet ? 1 : hsnColumn ? 3 : 2) + (b.showRowNumbers ? 1 : 0)) + '">' + esc(label('Total Items')) + ': ' + receiptItems.length + '</td><td class="rd-number rd-quantity">' + esc(values.total_quantity) + '</td>' + (b.showUnit ? '<td></td>' : '') + (sheet ? '<td></td>' : '') + '<td></td></tr>';
                content += '</tbody></table>';
            } else if (b.type === 'totals') {
                content = '<div class="rd-totals">' + (b.taxDisplay === 'hidden' ? '' : pair('Subtotal', money(data.items_subtotal)));
                var discount = data.receipt_discount == null ? (Number(data.discount) || 0) + (Number(data.sale_extra_discount) || 0) : Number(data.receipt_discount);
                if (discount) content += pair('Discount', money(-discount));
                var igst = items.reduce(function (n, i) { return n + Number(i.igst_tax || 0); }, 0);
                var cgst = items.reduce(function (n, i) { return n + Number(i.cgst_tax || 0); }, 0);
                var sgst = items.reduce(function (n, i) { return n + Number(i.sgst_tax == null ? i.cgst_tax || 0 : i.sgst_tax); }, 0);
                var hasTaxAmount = function (amount) { return Number.isFinite(Number(amount)) && Number(Number(amount).toFixed(2)) !== 0; };
                if (b.taxDisplay === 'hidden') { /* The saved tax remains in the payable total. */ }
                else if (b.taxDisplay === 'total') {
                    if (hasTaxAmount(data.tax)) content += pair(contract.taxLabel(data, PosnicPro.local.get('country_setting')), money(data.tax));
                }
                else if (Array.isArray(data.receipt_tax_rows) && data.receipt_tax_rows.length) data.receipt_tax_rows.forEach(function (row) { if (hasTaxAmount(row.amount)) content += pair(row.label, money(row.amount)); });
                else if ((!contract.countryCode(data, PosnicPro.local.get('country_setting')) || contract.countryCode(data, PosnicPro.local.get('country_setting')) === 'IN') && (igst || cgst || sgst)) {
                    if (hasTaxAmount(igst)) content += pair('IGST', money(igst));
                    if (hasTaxAmount(cgst)) content += pair('CGST', money(cgst));
                    if (hasTaxAmount(sgst)) content += pair('SGST', money(sgst));
                }
                else if (hasTaxAmount(data.tax)) content += pair(contract.taxLabel(data, PosnicPro.local.get('country_setting')), money(data.tax));
                (data.charges || []).forEach(function (c) { content += pair((c.name || 'Charge') + (c.source === 'room' && Number(c.percent) > 0 ? ' (' + Number(c.percent) + '%)' : ''), money(Number(c.amount || 0))); });
                if (Number(data.round_off)) content += pair('Round Off', money(data.round_off));
                content += pair('Total', money(data.items_total), true);
                if (!beforePayment && data.sales_id) {
                    var paymentRows = PosnicSalePayments.receiptRows(data);
                    if (b.showPaymentMethod !== false && paymentRows.length) paymentRows.forEach(function (row) { content += pair(tenderLabel(row.method), money(row.amount)); });
                    else if (b.showPaymentMethod !== false && data.payment_mode) content += pair('Payment', esc(tenderLabel(data.payment_mode)));
                    // Issuing an invoice sets partial_check to false even while money is owed.
                    var invoiceDue = (data.invoice_sale === true || data.source_invoice_id) &&
                        /^(unpaid|partial(?:l?y)? paid)$/i.test(data.payment_status) &&
                        Number.isFinite(data.payment_pending) && data.payment_pending > 0 &&
                        Number.isFinite(data.partial_balance) && data.partial_balance >= 0;
                    if (invoiceDue || data.partial_check === true || data.partial_check === 'true') content += pair('Payments / credits', money(data.partial_balance)) + pair('Balance due', money(data.payment_pending));
                }
                if (!beforePayment && data.receipt_returns) {
                    var returns = data.receipt_returns;
                    content += '<div class="rd-returns" style="border-top:1px dashed currentColor;margin-top:6px;padding-top:4px;overflow-wrap:anywhere">';
                    content += '<strong>' + esc(text('lang_refund', 'Refunds')) + '</strong>';
                    returns.refunds.forEach(function (entry) {
                        content += pair(entry.reference, money(entry.amount));
                        entry.lines.forEach(function (line) {
                            content += '<div>' + esc(line.quantity + (line.unit ? ' ' + line.unit : '') + ' × ' + line.name) + '</div>';
                        });
                        if (b.showPaymentMethod !== false) entry.methods.forEach(function (row) {
                            content += pair(tenderLabel(row.method), money(row.amount));
                        });
                        if (entry.review) content += '<strong>' + esc(text('lang_return_pending_review', 'Check refund status')) + '</strong>';
                    });
                    content += pair(text('lang_modern_total_refunded', 'Total refunded'), money(returns.refunded));
                    content += pair(text('lang_after_returns', 'Total after returns'), money(returns.net), true) + '</div>';
                }
                content += '</div>';
            } else if (b.type === 'field') {
                var value = values[b.field];
                if (!present(value)) return '';
                content = '<div class="rd-text">' + (b.field === 'brand_url' ? '' : '<strong class="rd-field-label">' + esc(fieldLabel(b.field)) + ':</strong> ') + (mixed && b.field === 'total_quantity' ? unitTotals() : esc(String(value).trim())) + '</div>';
            } else if (b.type === 'text') {
                if (!String(b.text || '').trim()) return '';
                content = '<div class="rd-text">' + esc(displayText(b.text)) + '</div>';
            }
            else if (b.type === 'signature') {
                var signature = contract.image(data.quote_default_signature) ? data.quote_default_signature : '';
                var signatureLabel = text('lang_authorised_signatory', 'Authorised signatory');
                content = '<div class="rd-signature" style="width:' + (b.width || 60) + '%">' +
                    (signature ? '<img src="' + esc(signature) + '" alt="' + esc(signatureLabel) + '">' : '<div class="rd-signature-blank"></div>') +
                    '<div class="rd-signature-line">' + esc(signatureLabel) + '</div></div>';
            }
            else if (b.type === 'divider') {
                var lineStyle = ['solid', 'dashed', 'dotted'].indexOf(b.lineStyle) !== -1 ? b.lineStyle : 'dashed';
                var width = Math.max(15, Math.min(100, Number(b.width) || 100));
                var thickness = Math.max(1, Math.min(4, Number(b.thickness) || 1));
                content = '<hr class="rd-divider" style="border-top-style:' + lineStyle + ';border-top-width:' + thickness + 'px;width:' + width + '%;margin-left:' + (b.align === 'center' || b.align === 'right' ? 'auto' : '0') + ';margin-right:' + (b.align === 'center' ? 'auto' : '0') + '">';
            }
            else {
                var logo = data.logo || data.branch_image;
                var src = b.type === 'logo' ? safeImage(!logo || logo === 'store.png' ? 'static/images/default/store.png' : logo) : b.type === 'barcode' ? barcode(data.sales_id) : safeImage(b.src);
                if (!src) return '';
                var imageWidth = b.type === 'logo' ? (sheet ? 22 : 45) : b.type === 'barcode' ? 90 : b.width;
                content = '<img src="' + esc(src) + '" alt="' + esc(label(b.type === 'qr' ? 'QR code' : b.type === 'logo' ? 'Store logo' : b.type === 'barcode' ? text('lang_rd_receipt_barcode', 'Receipt barcode') : text('lang_image', 'Image'))) + '" style="width:' + (sheet ? contract.formats[format].content * imageWidth / 100 + 'mm' : imageWidth + '%') + ';max-height:' + (b.type === 'logo' ? '100px' : 'none') + ';">';
            }
            var style = 'text-align:' + b.align;
            if (contract.textTypes.indexOf(b.type) !== -1) {
                if (Number.isFinite(Number(b.fontSize)) && Number(b.fontSize) >= 8 && Number(b.fontSize) <= 32) style += ';font-size:' + Number(b.fontSize) + 'px';
                if (b.bold === true) style += ';font-weight:bold';
            }
            return { type: b.type, half: b.type === 'field' && b.width === 50, customer: b.type === 'field' && /^customer_/.test(b.field), supporting: b.type === 'text' || b.type === 'field' || ((b.type === 'qr' || b.type === 'image') && b.width <= 40), html: '<section class="rd-block rd-block-' + b.type + (b.type === 'field' ? ' rd-field-' + b.field : '') + '" data-block-id="' + esc(b.id) + '" style="' + style + '">' + content + '</section>' };
        }).filter(Boolean);
        rendered = pairFields(rendered);
        var html = sheet ? composeSheet(rendered) : rendered.map(function (b) { return b.html; }).join('');
        if (data.receipt_quote && data.receipt_quote.text) {
            var quoteQr = data.receipt_quote.source === 'thirukkural' && Number.isInteger(data.receipt_quote.number) && data.receipt_quote.number >= 1 && data.receipt_quote.number <= 1330 && /^data:image\/png;base64,/.test(data.receipt_quote.qr || '') && contract.image(data.receipt_quote.qr);
            var qrSize = designs && designs.quoteFooter && designs.quoteFooter.qrSizeMm;
            qrSize = [18, 22, 26].indexOf(qrSize) !== -1 ? qrSize : 22;
            var quoteFont = format === '80' && quoteQr ? (qrSize === 26 ? 9 : 10) : 12;
            html += '<section class="rd-block rd-quote" style="display:flex;align-items:center;justify-content:center;gap:2mm;max-width:110mm;margin:2mm auto;' + (format === '58' ? 'flex-direction:column;' : '') + 'text-align:center;font-size:' + quoteFont + 'px;font-family:Nirmala UI,Noto Sans Tamil,sans-serif"><div style="min-width:0;white-space:pre-line;overflow-wrap:anywhere;line-height:1.45">' + esc(displayText(data.receipt_quote.text)) + '</div>' + (quoteQr ? '<img class="rd-quote-qr" src="' + esc(data.receipt_quote.qr) + '" alt="Scan for Tamil and English meaning" style="display:block;flex-shrink:0;width:' + qrSize + 'mm;height:' + qrSize + 'mm;image-rendering:pixelated">' : '') + '</section>';
        }
        if (designs.customHeading) html = '<div class="rd-custom-heading" style="text-align:center;font-weight:bold;overflow-wrap:anywhere">' + esc(displayText(designs.customHeading)) + '</div>' + html;
        if (designs.showBranding !== false) html += '<section class="rd-block rd-branding" style="text-align:center;font-size:10px;white-space:pre-line">' + esc(displayText(designs.brandingText).trim() || 'Made with Posnic · posnic.com') + '</section>';
        if (pendingGoods) html += '<section class="rd-block rd-payment-status">' + esc(label('Payment pending')) + '</section>';
        if (sheet) {
            var notes = '';
            if ((data.branch_gstin_number || on(data.gst)) && PosnicPro.sales && PosnicPro.sales.view && PosnicPro.sales.view._amountInWords) {
                notes += '<div class="rd-terms"><strong>' + esc(text('lang_amount_in_words', 'Amount in words:')) + '</strong> ' + esc(PosnicPro.sales.view._amountInWords(data.items_total)) + '</div>';
            }
            if (data.invoice_terms) notes += '<div class="rd-terms"><strong>' + esc(text('lang_terms_conditions', 'Terms & conditions')) + '</strong><br>' + esc(data.invoice_terms) + '</div>';
            if (notes) html += '<div class="rd-invoice-end"><div class="rd-invoice-end-notes">' + notes + '</div></div>';
        }
        return '<style>' + layoutCss(format, layout.fontSize, fixedItems) + '</style><article class="rd-document' + (sheet ? ' rd-sheet' : '') + '" data-receipt-design="' + format + '">' + html + '</article>';
    }
    // Serialize receipt batches, but suppress double clicks only for the same ticket.
    const pendingReceipts = new Set();
    let receiptTail = Promise.resolve();
    var printCount = 0;
    function printProgress() {
        printCount++;
        if (!document.getElementById('receipt-print-progress')) {
            var status = $('<div id="receipt-print-progress" role="status" aria-live="polite" aria-busy="true">').css({
                position: 'fixed', bottom: '24px', left: '50%', transform: 'translateX(-50%)',
                zIndex: 11000, padding: '16px 24px', borderRadius: '10px', background: '#fff',
                color: '#172b4d', boxShadow: '0 4px 24px #0003', border: '1px solid #d9e2ef',
                display: 'flex', alignItems: 'center', gap: '12px', maxWidth: '90vw'
            });
            $('<span class="spinner-border spinner-border-sm" aria-hidden="true">').appendTo(status);
            var text = $('<div>').appendTo(status);
            $('<strong>').text(PosnicPro.i18n.t('lang_printing', 'Printing')).appendTo(text);
            $('<div>').text(PosnicPro.i18n.t('lang_preparing', 'Preparing...')).appendTo(text);
            status.appendTo('body');
        }
        return function () {
            printCount--;
            if (!printCount) $('#receipt-print-progress').remove();
        };
    }
    function renderSample(data, format) {
        var html = render(Object.assign({}, data, { sales_id: 'SAMPLE-001' }), format, false);
        // Keep the marker inside the article so thermal fitting includes it.
        var marker = PosnicPro.i18n.t('lang_rd_sample_not_sale', 'SAMPLE - Not a sale');
        return html.replace(/(<article[^>]*>)/, function (article) {
            return article + '<div style="text-align:center;font-size:10px;font-weight:bold;margin-bottom:3px">' + esc(marker) + '</div>';
        });
    }
    function print(html, format, options) {
        var finish = options && options.inlineProgress ? function () {} : printProgress();
        try { return Promise.resolve(printDocument(html, format, options)).finally(finish); }
        catch (error) { finish(); throw error; }
    }
    // Compile only the already-rendered visible content: hidden fields stay hidden.
    // Unsupported graphics/text are handled by Exact design before submission.
    function fastLines(html, boldRows = []) {
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var receipt = doc.querySelector('.rd-document');
        if (!receipt || receipt.querySelector('img,svg,canvas')) return null;
        receipt.querySelectorAll('style,script,[hidden]').forEach(function (el) { el.remove(); });
        receipt.querySelectorAll('*').forEach(function (el) {
            if (el.style.display === 'none') el.remove();
        });
        // Font A columns. Keep the same safe 80 mm limit as renderFastReceipt.
        const width = ({58:32, 80:45, 112:69})[receipt.dataset.receiptDesign] || 45;
        const lines = [];
        const clean = s => s.replace(/\u00a3/g, 'GBP ').replace(/\u20ac/g, 'EUR ').replace(/₹/g, 'Rs. ').replace(/×/g, 'x').replace(/−/g, '-').replace(/…/g, '...').replace(/[\u00a0\t ]+/g, ' ').replace(/\u00b7/g, '-').replace(/\$ +(?=\d)/g, '$').trim();
        receipt.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
        const value = el => clean(el.textContent).replace(/\s+/g, ' ');
        function emit(text, align) {
            for (let part of clean(text).split(/\r?\n/)) {
                part = part.trim();
                while (part) {
                    const cut = part.length <= width ? part.length : part.lastIndexOf(' ', width);
                    const line = part.slice(0, cut > 0 ? cut : width).trim();
                    const pad = width - line.length;
                    lines.push(' '.repeat(align === 'right' ? pad : align === 'center' ? Math.floor(pad / 2) : 0) + line);
                    part = part.slice(line.length).trimStart();
                }
            }
        }
        function pair(left, right) {
            if (left.length + right.length < width) lines.push(left + right.padStart(width - left.length));
            else { emit(left, 'left'); emit(right, 'right'); }
        }
        function table(el) {
            const rows = Array.from(el.rows);
            const head = rows[0];
            if (!head || !head.cells.length) return true;
            const item = head.cells[0].classList.contains('rd-row-number') ? 1 : 0;
            const widths = Array(head.cells.length).fill(0);
            const body = rows.filter(r => !r.classList.contains('rd-total-quantity'));
            for (const row of body) {
                if (row.cells.length !== widths.length) return false;
                Array.from(row.cells).forEach((cell, i) => {
                    if (i !== item) widths[i] = Math.max(widths[i], value(cell).length);
                });
            }
            widths[item] = width - widths.length + 1 - widths.reduce((n, w) => n + w, 0);
            if (widths[item] < 6) return false;
            for (const row of rows) {
                if (row.classList.contains('rd-total-quantity')) {
                    // Mixed units use a full-width cell with separate item count
                    // and unit totals. Preserve its line break on narrow rolls.
                    if (row.cells.length === 1 && row.cells[0].colSpan === widths.length &&
                        row.querySelector('.rd-unit-sums')) {
                        emit(row.cells[0].textContent, 'left');
                        continue;
                    }
                    const values = Array.from(row.cells, value).filter(Boolean);
                    const qty = row.querySelector('.rd-quantity');
                    const index = qty ? row.cells[0].colSpan : -1;
                    if (index < 1 || index >= widths.length || values.length !== 2) return false;
                    const end = widths.slice(0, index + 1).reduce((n, w) => n + w, index);
                    if (values[0].length + values[1].length >= end) return false;
                    lines.push(values[0] + values[1].padStart(end - values[0].length));
                    continue;
                }
                const name = row.cells[item];
                const details = Array.from(name.querySelectorAll('.rd-line-detail'));
                details.forEach(d => d.remove());
                // The designed receipt uses CSS spacing before the inline unit.
                name.querySelectorAll('.rd-item-unit').forEach(unit => unit.before(' '));
                const title = value(name);
                // Never split an amount, truncate a product, or push a price onto another paper line.
                if (title.length > widths[item]) emit(title, 'left');
                if (row.parentElement.tagName === 'THEAD') boldRows.push(lines.length);
                lines.push(Array.from(row.cells, (cell, i) => i === item
                    ? (title.length > widths[i] ? '' : title).padEnd(widths[i])
                    : value(cell).padStart(widths[i])).join(' ').trimEnd());
                if (row.parentElement.tagName === 'THEAD') lines.push('-'.repeat(width));
                details.forEach(d => emit(value(d), 'left'));
            }
            return true;
        }
        function walk(el, align) {
            const first = lines.length;
            function emphasize() {
                for (let i = first; i < lines.length; i++) boldRows.push(i);
            }
            align = el.style.textAlign || align;
            if (el.tagName === 'TABLE') return table(el);
            if (el.tagName === 'HR') { lines.push('-'.repeat(width)); return true; }
            if (el.matches('.rd-total-row,.rd-transaction') && el.children.length === 2) {
                pair(value(el.children[0]), value(el.children[1]));
                if (el.classList.contains('rd-grand-total')) emphasize();
                return true;
            }
            let text = '';
            for (const child of el.childNodes) {
                if (child.nodeType === 3) text += child.textContent;
                else if (child.nodeType === 1) {
                    if (child.matches('div,p,h1,h2,h3,h4,h5,h6,section,table,hr,dl,dt,dd')) {
                        emit(text, align);
                        text = '';
                        if (!walk(child, align)) return false;
                    } else text += child.textContent;
                }
            }
            emit(text, align);
            if (el.tagName === 'H1') emphasize();
            return true;
        }
        if (!walk(receipt, 'left') || lines.some(line => /[^\x20-\x7e]/.test(line))) return null;
        return lines.length ? lines : null;
    }
    // Paint short, self-contained slips in the existing renderer. Native
    // printer fonts have only integer magnifications, losing block sizes.
    // Keep the detached document out of the till DOM and the printer queue.
    async function fastDesign(html, format) {
        const width = {58:384,80:576,112:832}[format];
        if (!width || html.length > 150000 || !window.Image) return null;
        const page = new DOMParser().parseFromString(html, 'text/html');
        const receipt = page.querySelector('article.rd-document');
        const style = page.querySelector('style');
        if (!receipt || receipt.dataset.receiptDesign !== String(format) || !style ||
            page.querySelector('img,svg,canvas,script,iframe,object,link,video,embed') ||
            /url\s*\(|@import|@font-face/i.test(html)) return null;
        const height = 4096;
        receipt.style.width = width / 8 + 'mm';
        receipt.style.maxWidth = 'none';
        receipt.style.margin = '0';
        receipt.style.zoom = String(25.4 * 8 / 96);
        if (width === 576) {
            receipt.style.paddingLeft = '1mm';
            receipt.style.paddingRight = '3mm';
            receipt.style.paddingBottom = '6mm';
        }
        const xml = new XMLSerializer();
        // The end marker must be present before submitting any bytes. Long
        // bills or incomplete paints fall back to Exact design, once.
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' +
            '<foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml">' +
            xml.serializeToString(style) + xml.serializeToString(receipt) +
            '<div style="height:4px;background:#ff00ff"></div></div></foreignObject></svg>';
        const image = new Image();
        image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', {willReadFrequently:true});
        ctx.fillStyle = '#fff';
        ctx.fillRect(0,0,width,height);
        ctx.drawImage(image,0,0);
        const pixels = ctx.getImageData(0,0,width,height).data;
        canvas.width = 0;
        const data = new Uint8Array(width * height / 8);
        let ink = false;
        for (let y = 0; y < height; y++) {
            const marker = x => {
                const i = (y * width + x) * 4;
                return pixels[i] === 255 && pixels[i+1] === 0 && pixels[i+2] === 255;
            };
            if (marker(0) && marker(width - 1) && marker(width / 2)) {
                if (!ink) return null;
                let bytes = '';
                const end = y * width / 8;
                for (let i = 0; i < end; i += 8192) bytes += String.fromCharCode(...data.subarray(i, Math.min(i + 8192, end)));
                return { width, height:y, data:btoa(bytes) };
            }
            for (let dot = y * width; dot < (y + 1) * width; dot++) {
                if (pixels[dot * 4 + 1] < 128) {
                    ink = true;
                    data[dot >> 3] |= 128 >> (dot & 7);
                }
            }
        }
        return null;
    }
    function printDocument(html, format, options) {
        options = options || {};
        var doc = '<!doctype html><html><head><meta charset="utf-8"><title>' + esc(label('Receipt')) + '</title></head><body>' + html + '</body></html>';
        var printer = window.electronAPI && window.electronAPI.printer;
        var failure = function (error) {
            if (options.sample) throw error;
            PosnicPro.alert('error', error.message || label('Print failed'));
        };
        if (printer && printer.print) {
            var target = options.target;
            return Promise.resolve(PosnicPro.syncPrinterPreferences ? PosnicPro.syncPrinterPreferences() : null)
                .catch(function () {})
                .then(function () {
                    if (!target && PosnicPro.printSettings && PosnicPro.printSettings.ready) {
                        return PosnicPro.printSettings.ready().then(function (settings) { target = settings.sales[0]; });
                    }
                }).then(function () {
                    if (target && target.printMode === 'save-pdf') return '';
                    var chosen = target ? target.name : PosnicPro.resolveReceiptPrinter();
                    if (chosen === 'default') chosen = '';
                    if (chosen) return chosen;
                    return Promise.resolve(printer.getDefault()).then(function (fallback) {
                        var name = fallback && typeof fallback === 'object' ? fallback.name : fallback;
                        if (!name || (PosnicPro._kitchenPrinters || []).indexOf(String(name).trim().toLowerCase()) !== -1) {
                            throw new Error('Choose a receipt printer in Hardware Manager.');
                        }
                        return name;
                    });
                }).then(function (name) {
                    var mode = target && target.printMode;
                    if (!mode && PosnicPro.printSettings && PosnicPro.printSettings.receiptMode) {
                        mode = PosnicPro.printSettings.receiptMode(name);
                    }
                    var roll = ['58', '80', '112'].indexOf(format) !== -1;
                    const boldRows = [];
                    const lines = mode === 'fast' ? fastLines(html, boldRows) : null;
                    const design = lines && roll ? fastDesign(html, format).catch(() => null) : null;
                    return Promise.resolve(design).then(bitmap => printer.print(doc, {
                        printerName: name, pageSize: roll ? format + 'mm' : format,
                        copies: options.target ? options.target.copies : 1,
                        receiptLog: options.receiptLog || null, fitReceipt: roll,
                        thermalRaster: roll && ['exact','fast'].indexOf(mode || 'exact') !== -1,
                        outputMethod: mode, salesReceipt: true,
                        receiptLayout: target && target.receiptLayout,
                        receiptOutput: target && target.receiptOutput,
                        fastReceiptLines: lines,
                        fastReceiptDesign: bitmap,
                        fastReceiptBoldRows: boldRows,
                        silent: true, strictPrinter: true, forceHtml: true, printBackground: true, margins: { marginType: 'none' }
                    }));
                })
                .then(function (result) {
                    if (result && result.cancelled) return result;
                    if (!result || !result.success) throw new Error(result && result.error || label('Print failed'));
                    if (!options.sample && !options.batch) PosnicPro.afterPrint();
                    return result;
                }).catch(failure);
        }
        var webTarget = options.target || PosnicPro.printSettings?.get?.('sales')?.[0];
        if (PosnicPro.printSettings?.browserLayout && (webTarget?.receiptLayout || webTarget?.receiptOutput)) {
            doc = PosnicPro.printSettings.browserLayout(doc, webTarget);
        }
        var frame = $('<iframe title="Receipt print" data-t-title="lang_receipt_print" sandbox="allow-same-origin allow-modals">').css({ position: 'fixed', left: '-10000px', top: 0, width: contract.formats[format].width + 'mm', height: '1000px', border: 0 });
        return new Promise(function (resolve, reject) {
            var loadTimeout = setTimeout(function () { frame.remove(); reject(new Error(label('Print failed'))); }, 15000);
            frame.on('load', function () {
                clearTimeout(loadTimeout);
                var win = frame[0].contentWindow;
                Promise.resolve().then(function () { return PosnicPro.waitForPrintAssets(win.document); }).then(function () {
                    if (!webTarget?.receiptLayout) window.PosnicReceiptPage.fitDocument(win.document, { usePrinterPaper: true });
                    win.onafterprint = function () { frame.remove(); resolve({ success: true, dialog: true }); };
                    win.focus(); win.print();
                    if (!options.sample) PosnicPro.afterPrint();
                }).catch(function (error) { frame.remove(); reject(error); });
            });
            frame.attr('srcdoc', doc).appendTo('body');
        }).catch(failure);
    }
    async function printSale(data, requested, kitchenBill, options) {
        const key = data.sales_id ? JSON.stringify([data.sales_id, !!kitchenBill]) : data;
        if (pendingReceipts.has(key)) return;
        pendingReceipts.add(key);
        const job = receiptTail.then(() => printSaleBatch(data, requested, kitchenBill, options));
        // Preserve the original rejection for its caller without stalling later sales.
        receiptTail = job.catch(() => {});
        try { return await job; }
        finally { pendingReceipts.delete(key); }
    }
    async function printSaleBatch(data, requested, kitchenBill, options) {
        options = options || {};
        var diagnostic = function (fields) { window.electronAPI?.diagnostics?.event('renderer', fields).catch(function () {}); };
        var finish = options.inlineProgress ? function () {} : printProgress();
        diagnostic({ stage: 'sale-print-start', format: requested || 'configured' });
        try {
            if (!options.salesTargets && PosnicPro.printSettings) await PosnicPro.printSettings.ready();
            if (!data.receipt_designs) data = Object.assign({}, data, { receipt_designs: defaults(data) });
            var targets = options.salesTargets || (window.electronAPI && PosnicPro.printSettings ? PosnicPro.printSettings.get('sales') : [null]);
            if (window.electronAPI && PosnicPro.printSettings && ['a4', 'a5', 'letter'].indexOf(requested) !== -1) {
                // An A4 override must not silently send a sheet to the counter roll.
                targets = targets.filter(function (target) { return ['a4', 'a5', 'letter'].indexOf(target.pageSize) !== -1; });
                if (!targets.length) {
                    var invoice = PosnicPro.printSettings.get('invoice');
                    if (invoice && invoice.printerName && invoice.printerName !== 'default') {
                        targets = [{ name: invoice.printerName, pageSize: requested, copies: invoice.copies }];
                    } else throw new Error('Choose a sheet printer in Printers & paper for A4 printing. Use Thermal for the receipt printer.');
                }
            }
            // Resolve a dynamic destination once before the first copy. A changed
            // OS default must not produce a duplicate on a named queue.
            if (targets.length > 1 && targets.some(function (t) { return t.name === 'default' && t.printMode !== 'save-pdf'; })) {
                var current = await window.electronAPI.printer.getDefault();
                var destination = String(current && current.name || current || '').trim();
                if (!destination || (PosnicPro._kitchenPrinters || []).includes(destination.toLowerCase())) {
                    throw Error('Choose a receipt printer in Hardware Manager.');
                }
                if (targets.some(function (t) { return t.name !== 'default' && t.printMode !== 'save-pdf' && t.name.trim().toLowerCase() === destination.toLowerCase(); })) {
                    throw Error('System default and a named printer point to the same queue. Choose each sales printer once.');
                }
                targets = targets.map(function (t) { return t.name === 'default' ? Object.assign({},t,{name:destination}) : t; });
            }
            for (var target of targets) {
                var paper = target ? target.pageSize.replace('mm', '') : null;
                var chosen = formatFor(data, requested === 'standard' && paper ? paper : requested || paper);
                diagnostic({ stage: 'sale-document-render', format: chosen });
                // A format explicitly selected for this print takes precedence.
                var result = await print(render(data, chosen, kitchenBill), chosen, { target: target, inlineProgress: options.inlineProgress, batch: true, sample: true, receiptLog: { saleId: data.sales_id, total: data.tip_in_total ? PosnicSalePayments.receiptAmounts(data).items_total : data.items_total, title: kitchenBill ? label('Bill') : label('Receipt'), source: 'Till' } });
                if (result && result.cancelled) return result;
            }
            if (!options.preserveWorkspace) PosnicPro.afterPrint();
            return { success: true };
        } catch (error) { diagnostic({ stage: 'sale-print-failed', success: false, message: error.message }); if (options.propagateFailure) throw error; PosnicPro.alert('error', error.message || label('Print failed')); }
        finally { finish(); }
    }
    PosnicPro.receiptDesigner = { contract: contract, sampleReceipt: sampleReceipt, sampleTaxEnabled: sampleTaxEnabled, sampleIndianGst: sampleIndianGst, prepareImage: prepareImage, displayText: displayText, defaults: defaults, standardLayout: standardLayout, resetLayout: resetLayout, renderSample: renderSample, render: render, css: css, layoutCss: layoutCss, print: print, printSale: printSale, block: block, fastLines: fastLines, label: label, copy: copy, formatFor: formatFor };
}());
