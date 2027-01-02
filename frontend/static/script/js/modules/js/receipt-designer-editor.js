(function () {
    'use strict';
    var engine, schema, branch, design, saved, format, selected, box, observer;
    var undo = [], qrTimer, previewTimer, frameRevision = 0, saving = false, drag = null;
    var workspaceDialog, restoreWorkspace, printing = false, previewFit = 'page', editorRevision = 0, savedOptions;
    var esc = function (value) { return PosnicPro.escapeHtml(String(value == null ? '' : value)); };
    var t = function (value) { return engine.label(value); };
    var names = { store: 'Store details', transaction: 'Receipt details', items: 'Items', totals: 'Totals', logo: 'Store logo', text: 'Text', field: 'Dynamic field', qr: 'QR code', image: 'Image', barcode: 'Receipt barcode', divider: 'Divider', signature: 'Authorised signatory' };
    function restaurant() { return branch.table_options === true || branch.table_options === 'true' || branch.table_options === 'enable'; }
    function layout() { return design.layouts[format]; }
    function visible(b) { return b.type !== 'field' || schema.fieldAvailable(b.field, branch); }
    function title(b) { return t(b.type === 'field' ? schema.fields[b.field] : names[b.type]); }
    function editableState(value) {
        var state = engine.copy(value);
        Object.keys(state.layouts).forEach(function (f) {
            state.layouts[f].blocks.forEach(function (b) { if (b.type === 'qr') delete b.src; });
        });
        return JSON.stringify(state);
    }
    function printOptions() {
        return { printall: $('#printall').is(':checked') ? 'true' : 'false', bill_print_copies: $('#bill_print_copies').val(), branch_fssai_number: String($('#branch_fssai_number').val() || '').trim() };
    }
    function dirty() { return editableState(design) !== saved || JSON.stringify(printOptions()) !== savedOptions; }
    function status(text, error) { box.find('.rd-status').text(text).toggleClass('rd-error', !!error); }
    function checkpoint() { undo.push(engine.copy(design)); if (undo.length > 30) undo.shift(); }
    function changed() { status(t('Unsaved changes')); box.find('[data-action="undo"]').prop('disabled', !undo.length); schedulePreview(); }
    var sampleInterstate = false;
    function sampleTaxEnabled() { return ![false, 'false', 'disable'].includes(branch.module_tax_enable); }
    function sampleIndianGst() {
        var country = String(branch.branch_country || branch.country || branch.sortname || PosnicPro.local.get('country_setting') || '').trim().toLowerCase();
        return country ? ['india', 'in', 'ind'].includes(country) : ['gst_on', 'enable', true, 'true'].includes(branch.indian_gst) || ['enable', true, 'true'].includes(branch.gst);
    }
    var sampleQuoteQr, selectedKural, selectedKuralRequest;
    function loadQuoteQr() {
        var policy = design.quoteFooter;
        if (policy && policy.source === 'thirukkural' && policy.order === 'fixed') {
            var number = policy.selectedNumber;
            if (!Number.isInteger(number) || number < 1 || number > 1330 || !PosnicPro.post) return;
            if (selectedKural && selectedKural.number === number || selectedKuralRequest === number) return;
            var requestRevision = editorRevision;
            selectedKuralRequest = number;
            PosnicPro.post({ url: 'setting/receiptQuotePreview', data: JSON.stringify({ number: number }) }, function (res) {
                if (requestRevision !== editorRevision || selectedKuralRequest !== number) return;
                selectedKuralRequest = null;
                if (res.type === 'success' && res.data && res.data.number === number) { selectedKural = res.data; schedulePreview(); }
            });
            return;
        }
        if (sampleQuoteQr || !design.quoteFooter || !design.quoteFooter.showQr) return;
        PosnicPro.post({ url: 'setting/receiptDesignQr', data: JSON.stringify({ text: 'https://www.posnic.com/tools/thirukural/1' }) }, function (res) {
            if (res.type === 'success' && res.data && schema.image(res.data.src)) { sampleQuoteQr = res.data.src; schedulePreview(); }
        });
    }
    function sample() {
        var item = function (name, price, qty) { return { item_name: name, item_price: price, item_quantity: qty, item_unit: 'ea', total_amount: price * qty, hsn_code: '1234' }; };
        var tax = sampleTaxEnabled() ? 2.25 : 0;
        var taxRows = !tax ? [] : sampleIndianGst() ? (sampleInterstate ? [{ label: t('IGST') + ' 5%', amount: tax }] : [{ label: t('CGST') + ' 2.5%', amount: 1.13 }, { label: t('SGST') + ' 2.5%', amount: 1.12 }]) : [{ label: t(schema.taxLabel(branch, PosnicPro.local.get('country_setting'))) + ' 5%', amount: tax }];
        var sampleQuote = design.quoteFooter && design.quoteFooter.source === 'thirukkural'
            ? { source: 'thirukkural', number: 1, text: 'அகர முதல எழுத்தெல்லாம் ஆதி\nபகவன் முதற்றே உலகு.', qr: design.quoteFooter.showQr ? sampleQuoteQr : undefined }
            : design.quoteFooter && design.quoteFooter.source === 'custom'
                ? { source: 'custom', text: (design.quoteFooter.quotes || [])[design.quoteFooter.order === 'fixed' ? design.quoteFooter.selectedNumber - 1 : 0] || '' } : null;
        if (design.quoteFooter && design.quoteFooter.source === 'thirukkural' && design.quoteFooter.order === 'fixed') {
            sampleQuote = selectedKural && selectedKural.number === design.quoteFooter.selectedNumber ? Object.assign({}, selectedKural, { qr: design.quoteFooter.showQr ? selectedKural.qr : undefined }) : null;
        }
        return Object.assign({}, branch, printOptions(), { receipt_designs: design, receipt_quote: sampleQuote, sales_id: 'S-000128', created_date: new Date().toLocaleString('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }),
            customer_name: 'Alex Morgan', customer_phone: '+1 202 555 0148', customer_email: 'alex@example.com', customer_address: '24 Market Street',
            customer_gstin: '', customer_tax_number: layout().blocks.some(function (b) { return b.field === 'customer_tax_number'; }) ? 'TAX-123456' : '',
            items: [item('Everyday notebook', 12, 2), item('Reusable travel cup', 18, 1), item('Gift wrap', 3, 1)],
            items_subtotal: 45, items_total: 45 + tax, tax: tax, receipt_tax_rows: taxRows, discount: 0, sale_extra_discount: 0, round_off: 0, charges: [],
            sales_description: t('Please keep this receipt for your records.'), payment_mode: 'Card', partial_check: 'false',
            table_number: '12', dine_type: 'Dine in', covers: 2, steward_name: 'Sam', serving_session: 'Lunch', order_source: 'Counter' });
    }
    function closeWorkspace() {
        if (restoreWorkspace) restoreWorkspace();
    }
    function expandWorkspace() {
        if (workspaceDialog) { closeWorkspace(); return; }
        var dialog = document.createElement('dialog');
        dialog.className = 'rd-workspace-dialog';
        dialog.setAttribute('aria-labelledby', 'rd-title');
        box.before(dialog); dialog.appendChild(box[0]);
        workspaceDialog = dialog;
        var toggle = box.find('[data-action="expand"]');
        function label(expanded) {
            toggle.attr('aria-expanded', String(expanded)).find('span').text(t(expanded ? PosnicPro.i18n.t('lang_rd_exit_full_screen', 'Exit full screen') : PosnicPro.i18n.t('lang_rd_full_screen', 'Full screen')));
            toggle.find('i').attr('class', 'feather icon-' + (expanded ? 'minimize' : 'maximize'));
        }
        restoreWorkspace = function () {
            if (workspaceDialog !== dialog) return;
            dialog.close();
            $(dialog).before(box); dialog.remove(); workspaceDialog = null;
            restoreWorkspace = null;
            document.body.classList.remove('rd-workspace-open');
            label(false); toggle[0].focus({ preventScroll: true });
        };
        dialog.addEventListener('close', restoreWorkspace, { once: true });
        document.body.classList.add('rd-workspace-open');
        label(true); dialog.showModal(); toggle[0].focus({ preventScroll: true });
        dialog.scrollTop = 0;
    }
    function printSample() {
        if (printing) return;
        var data = sample(), atFormat = format, revision = editorRevision;
        // Validate the selected draft only; unfinished blocks in another format
        // must not stop a shopkeeper testing this one. Never save a sample sale.
        try {
            var draft = engine.copy(design);
            Object.keys(draft.layouts).forEach(function (f) { draft.layouts[f] = draft.layouts[atFormat]; });
            var checked = schema.normalize(draft).layouts[atFormat];
            data.receipt_designs = engine.copy(design);
            data.receipt_designs.layouts[atFormat] = checked;
        } catch (error) { box.find('.rd-print-status').text(error.message); return; }
        data.sales_id = 'SAMPLE-001';
        printing = true;
        box.find('[data-action="print-sample"]').prop('disabled', true);
        box.find('.rd-print-status').text(t('Preparing sample…'));
        return Promise.all(checked.blocks.filter(function (b) { return b.type === 'qr' && !b.src; }).map(function (b) {
            return new Promise(function (resolve, reject) {
                PosnicPro.post({ url: 'setting/receiptDesignQr', data: JSON.stringify({ text: b.text }) }, function (res) {
                    if (res.type !== 'success' || !res.data || !schema.image(res.data.src)) { reject(new Error(res.message || t('Could not generate QR code.'))); return; }
                    b.src = res.data.src; resolve();
                }, function () { reject(new Error(t('Could not generate QR code. Check your connection and try again.'))); });
            });
        })).then(function () {
            if (revision !== editorRevision) return;
            var html = engine.render(data, atFormat, false);
            // The marker is inside the document so thermal page fitting includes it.
            html = html.replace(/(<article[^>]*>)/, '$1<div style="text-align:center;font-size:10px;font-weight:bold;margin-bottom:3px">' + esc(t('SAMPLE - Not a sale')) + '</div>');
            return engine.print(html, atFormat, { sample: true });
        }).then(function (result) {
            if (revision !== editorRevision) return;
            box.find('.rd-print-status').text(result && result.success ? t(result.dialog ? PosnicPro.i18n.t('lang_rd_print_dialog_closed', 'Print dialog closed') : PosnicPro.i18n.t('lang_rd_sample_sent', 'Sample sent to printer')) : '');
        }).catch(function (error) {
            if (revision === editorRevision) box.find('.rd-print-status').text(error.message || t('Print failed'));
        }).finally(function () {
            if (revision !== editorRevision) return;
            printing = false; box.find('[data-action="print-sample"]').prop('disabled', false);
        });
    }
    function preview() {
        if (!box || !box.length || !design) return;
        var totals = layout().blocks.find(function (block) { return block.type === 'totals'; });
        box.find('#rd-tax-display').val(totals && totals.taxDisplay || 'breakdown');
        box.find('#rd-sample-tax').toggle(!totals || !totals.taxDisplay || totals.taxDisplay === 'breakdown');
        var host = box.find('.rd-preview-page');
        var f = schema.formats[format];
        var width = f.width * 96 / 25.4;
        var innerWidth = (f.height ? f.width : f.content) * 96 / 25.4;
        var html = engine.render(sample(), format, false);
        var rev = ++frameRevision;
        var frame = $('<iframe title="Receipt design preview" data-t-title="lang_receipt_design_preview" sandbox="allow-same-origin" scrolling="no">');
        frame.on('load', function () {
            if (rev !== frameRevision) return;
            var doc = frame[0].contentDocument;
            var fit = function () {
                if (rev !== frameRevision || !doc || !doc.body) return;
                var scale = Math.min(1, Math.max(150, host.parent().width() - 40) / width);
                var height = Math.max(doc.body.scrollHeight, f.height ? f.height * 96 / 25.4 : 0);
                if (previewFit === 'page') scale = Math.min(scale, Math.max(120, host.parent().height() - 32) / height);
                frame.css({ width: width, height: height, transform: 'scale(' + scale + ')' });
                host.css({ width: width * scale, height: height * scale });
            };
            fit(); $(doc).find('img').on('load error', fit);
            $(doc).find('[data-block-id]').on('click', function () { selected = this.getAttribute('data-block-id'); renderList(); });
            if (observer) observer.disconnect();
            if (window.ResizeObserver) { observer = new ResizeObserver(fit); observer.observe(box.find('.rd-preview-stage')[0]); }
        });
        var padding = f.height ? '12mm' : '0 ' + ((f.width - f.content) / 2) + 'mm';
        frame.attr('srcdoc', '<!doctype html><html><head><meta charset="utf-8"></head><body>' + html +
            '<style>html{width:' + width + 'px;}body{box-sizing:border-box;width:' + width + 'px;padding:' + padding + '!important;display:flow-root;}' +
            '.rd-document{width:' + innerWidth + 'px;max-width:100%;}.rd-block{cursor:pointer;}.rd-block:hover{outline:1px dashed #3878d8;outline-offset:3px;}</style></body></html>');
        host.empty().append(frame);
        box.find('.rd-preview-name').text(t(f.name));
        box.find('.rd-dimensions').text(f.height ? f.width + ' × ' + f.height + ' mm' : f.width + ' mm · ' + f.content + ' mm ' + t('printable width'));
    }
    function schedulePreview() { clearTimeout(previewTimer); previewTimer = setTimeout(preview, 180); }
    function button(action, name, icon, extra) {
        return '<button type="button" class="rd-icon-button" data-action="' + action + '" aria-label="' + esc(t(name)) + '" title="' + esc(t(name)) + '" ' + (extra || '') + '><i class="feather icon-' + icon + '" aria-hidden="true"></i></button>';
    }
    function inspector(b) {
        var html = '<div class="rd-inspector">';
        if (b.type === 'text' || b.type === 'qr') {
            html += '<label for="rd-block-text">' + esc(t(b.type === 'qr' ? PosnicPro.i18n.t('lang_rd_qr_content', 'QR content') : PosnicPro.i18n.t('lang_rd_text_to_print', 'Text to print'))) + '</label><textarea id="rd-block-text" data-prop="text" rows="3" maxlength="1000" placeholder="' + esc(t(b.type === 'qr' ? PosnicPro.i18n.t('lang_rd_website_payment_link_or_other_text', 'Website, payment link or other text') : PosnicPro.i18n.t('lang_rd_enter_your_message', 'Enter your message'))) + '">' + esc(b.text) + '</textarea>';
            if (b.type === 'qr') html += '<small>' + esc(t('The exact content above is encoded in the QR code.')) + '</small><span class="rd-qr-status" role="status"></span>';
        }
        if (b.type === 'image') html += '<label for="rd-image-file">' + esc(t('Upload image')) + '</label><input id="rd-image-file" type="file" accept="image/png,image/jpeg,image/webp"><small>' + esc(t('PNG, JPEG or WebP. Up to 5 MB.')) + '</small>' + (b.src ? '<img class="rd-image-thumb" src="' + esc(b.src) + '" alt="' + esc(t('Uploaded image')) + '">' : '');
        if (b.type === 'logo') html += '<p class="rd-help">' + esc(t('Uses the logo saved in Branches / Outlet.')) + '</p>';
        if (b.type === 'signature') html += '<div class="rd-signature-settings"></div>';
        if (b.type === 'field') html += '<p class="rd-help">' + esc(t('Filled from each sale. Omitted when no value is available.')) + '</p>' +
            '<label for="rd-field-width">' + esc(t('Field width')) + '</label><select id="rd-field-width" data-prop="width"><option value="100"' + (b.width !== 50 ? ' selected' : '') + '>' + esc(t('Full width')) + '</option><option value="50"' + (b.width === 50 ? ' selected' : '') + '>' + esc(t('Half width')) + '</option></select><small>' + esc(t('Place two half-width fields next to each other to share a row.')) + '</small>';
        if (b.type === 'barcode') html += '<p class="rd-help">' + esc(t('Code 128 barcode of the saved receipt number. Appears after the sale is saved.')) + '</p>';
        if (b.type === 'items') html += '<label class="rd-inline"><input type="checkbox" data-prop="showRowNumbers" ' + (b.showRowNumbers ? 'checked' : '') + '> ' + esc(t('Show item row numbers')) + '</label>';
        if (b.type === 'items') html += '<label>' + esc(t('Row number label')) + '<input type="text" maxlength="12" data-prop="rowNumberLabel" value="' + esc(b.rowNumberLabel == null ? 'S.No' : b.rowNumberLabel) + '"></label><label class="rd-inline"><input type="checkbox" data-prop="showUnit" ' + (b.showUnit ? 'checked' : '') + '> ' + esc(t('Show separate Unit column')) + '</label>';
        if (b.type === 'items' && schema.fieldAvailable('hsn', branch)) html += '<label class="rd-inline"><input type="checkbox" data-prop="hsn" ' + (b.hsn ? 'checked' : '') + '> ' + esc(t('Show HSN / SAC codes')) + '</label><p class="rd-help">' + esc(t(b.itemLayout === 'columns' ? PosnicPro.i18n.t('lang_long_names_are_shortened_to_keep_quantity', 'Long names are shortened to keep quantity in its own column.') : PosnicPro.i18n.t('lang_rd_item_names_wrap_onto_the_next_line_prices_and_quantities_stay_readable_', 'Item names wrap onto the next line. Prices and quantities stay readable.'))) + '</p>';
        if (b.type === 'items' && !schema.formats[format].height) html += '<label for="rd-item-layout">' + esc(t('Item layout')) + '</label><select id="rd-item-layout" data-prop="itemLayout"><option value="detailed"' + (!b.itemLayout || b.itemLayout === 'detailed' ? ' selected' : '') + '>' + esc(t('Detailed - quantity and unit price below')) + '</option><option value="compact"' + (b.itemLayout === 'compact' ? ' selected' : '') + '>' + esc(t('Compact - item × quantity and amount')) + '</option><option value="columns"' + (b.itemLayout === 'columns' ? ' selected' : '') + '>' + esc(t('Fixed columns - item, rate, quantity, amount')) + '</option></select>';
        if (b.type === 'items') html += '<label>' + esc(t('Item column heading')) + '<input class="form-control" type="text" maxlength="40" data-prop="heading" placeholder="' + esc(t('Item')) + '" value="' + esc(b.heading || '') + '"></label>';
        if (b.type === 'items' && b.itemLayout === 'columns') html += '<label>' + esc(t('Maximum item name characters')) + '<input type="number" min="8" max="80" data-prop="nameMaxChars" value="' + (b.nameMaxChars || 24) + '"></label>';
        if (b.type === 'transaction' && !schema.formats[format].height) html += '<label><input type="checkbox" data-prop="showTitle" ' + (b.showTitle !== false ? 'checked' : '') + '> ' + esc(t('Show invoice / receipt title')) + '</label>';
        if (b.type === 'transaction') {
            html += '<label>' + esc(t('Custom left label')) + '<input class="form-control" type="text" maxlength="40" data-prop="labelText" placeholder="' + esc(PosnicPro.i18n.t('lang_bill_no', 'Bill no')) + '" value="' + esc(b.labelText || '') + '"></label><small>' + esc(t('Custom text replaces the receipt title. Clear to use the default.')) + '</small>';
            [['dateFormat', 'Date format', [['auto', t('Use default')], ['dmy', 'DD/MM/YYYY'], ['dmy-short', 'DD/MM/YY'], ['mdy', 'MM/DD/YYYY'], ['ymd', 'YYYY-MM-DD']]],
             ['timeFormat', 'Time format', [['auto', t('Use default')], ['12h', '07:05 PM'], ['24h', '19:05'], ['none', t('None')]]]].forEach(function (setting) {
                html += '<label>' + esc(t(setting[1])) + '<select data-prop="' + setting[0] + '">' + setting[2].map(function (option) {
                    return '<option value="' + option[0] + '"' + ((b[setting[0]] || 'auto') === option[0] ? ' selected' : '') + '>' + esc(option[1]) + '</option>';
                }).join('') + '</select></label>';
            });
        }
        if (b.type === 'store') {
            html += '<p class="rd-help">' + esc(PosnicPro.i18n.t('lang_rd_store_override_help', 'Receipt only. Leave custom text blank to use branch details. Untick a line to hide it.')) + '</p>';
            var storeFields = [
                ['nameText', 'showName', t('Store name'), branch.branch_name || branch.store_name || '', 200],
                ['addressText', 'showAddress', t('Address'), branch.printing_address || branch.store_address || '', 1000],
                ['phoneText', 'showPhone', t('Phone'), branch.store_telephone || '', 100],
                ['emailText', 'showEmail', t('Email'), branch.store_email || '', 200],
                ['registrationText', 'showRegistration', schema.taxRegistrationLabel(branch), branch.branch_gstin_number || '', 100]
            ];
            if (schema.fieldAvailable('fssai', branch)) storeFields.push(['fssaiText', null, 'FSSAI', branch.branch_fssai_number || '', 100]);
            storeFields.forEach(function (field) {
                html += '<label>' + (field[1] ? '<input type="checkbox" data-prop="' + field[1] + '" ' + (b[field[1]] !== false ? 'checked' : '') + '> ' : '') + esc(field[2]) + '</label>';
                html += '<textarea class="form-control" rows="' + (field[0] === 'addressText' ? 3 : 1) + '" aria-label="' + esc(field[2]) + '" data-prop="' + field[0] + '" maxlength="' + field[4] + '" placeholder="' + esc(field[3]) + '">' + esc(b[field[0]] || '') + '</textarea>';
            });
        }
        if (b.type === 'store' && schema.fieldAvailable('fssai', branch)) html += '<label><input type="checkbox" data-prop="fssaiInHeader" ' + (b.fssaiInHeader ? 'checked' : '') + '> ' + esc(t('Show FSSAI below GSTIN')) + '</label>';
        if (b.type === 'items' && b.itemLayout === 'columns') html += '<label>' + esc(t('Line style')) + '<select data-prop="lineStyle">' + ['dotted', 'dashed', 'solid'].map(function (v) { return '<option value="' + v + '"' + ((b.lineStyle || 'dotted') === v ? ' selected' : '') + '>' + esc(t(v.charAt(0).toUpperCase() + v.slice(1))) + '</option>'; }).join('') + '</select></label>';
        if (b.type === 'totals') html += '<label class="rd-inline"><input type="checkbox" data-prop="showPaymentMethod" ' + (b.showPaymentMethod !== false ? 'checked' : '') + '> ' + esc(t('Show payment method')) + '</label>';
        if (b.type === 'totals') html += '<label>' + esc(t('Tax on printed receipt')) + '<select data-prop="taxDisplay"><option value="breakdown"' + (!b.taxDisplay || b.taxDisplay === 'breakdown' ? ' selected' : '') + '>' + esc(t('Show tax breakdown')) + '</option><option value="total"' + (b.taxDisplay === 'total' ? ' selected' : '') + '>' + esc(t('Show one tax total')) + '</option><option value="hidden"' + (b.taxDisplay === 'hidden' ? ' selected' : '') + '>' + esc(t('Hide tax lines')) + '</option></select></label>';
        if (b.type === 'totals') html += '<p class="rd-help">' + esc(t('Changes the printed layout only. Recorded tax and the payable total stay unchanged.')) + '</p>';
        if (schema.textTypes.indexOf(b.type) !== -1) {
            html += '<label for="rd-block-size">' + esc(t('Block text size')) + '</label><select id="rd-block-size" data-prop="fontSize"><option value="">' + esc(t('Use default')) + '</option>' + [8,9,10,11,12,13,14,16,18,20,24,28,32].map(function (n) { return '<option value="' + n + '"' + (b.fontSize === n ? ' selected' : '') + '>' + n + ' px</option>'; }).join('') + '</select><label class="rd-inline"><input type="checkbox" data-prop="bold" ' + (b.bold ? 'checked' : '') + '> ' + esc(t('Bold text')) + '</label>';
        }
        if (b.type === 'totals') {
            [['subtotal', t('Subtotal')], ['grandTotal', t('Grand total')]].forEach(function (row) {
                var key = row[0], size = b[key + 'Size'], weight = b[key + 'Weight'];
                html += '<fieldset style="margin:10px 0;padding:8px"><legend>' + esc(row[1]) + '</legend>' +
                    '<label>' + esc(t('Text weight')) + '<select data-prop="' + key + 'Weight">' +
                    [['',t('Use block setting')],['normal',t('Normal')],['medium',t('Medium')],['bold',t('Bold')],['black',t('Black (extra bold)')]].map(function (opt) {
                        return '<option value="' + opt[0] + '"' + (weight === opt[0] ? ' selected' : '') + '>' + esc(opt[1]) + '</option>';
                    }).join('') + '</select></label><label>' + esc(t('Text size (px)')) +
                    '<input class="form-control" type="number" min="8" max="32" step="1" data-prop="' + key + 'Size" placeholder="' + esc(t('Use block setting')) + '" value="' + esc(String(size || '')) + '"></label></fieldset>';
            });
            html += '<p class="rd-help">' + esc(t('Black is the heaviest text. Native text printers use normal or bold at the printer’s standard size. Print a sample before billing.')) + '</p>';
        }
        if (b.type === 'divider') {
            html += '<label for="rd-line-style">' + esc(t('Line style')) + '</label><select id="rd-line-style" data-prop="lineStyle">' + ['solid', 'dashed', 'dotted'].map(function (s) { return '<option value="' + s + '"' + ((b.lineStyle || 'dashed') === s ? ' selected' : '') + '>' + esc(t(s.charAt(0).toUpperCase() + s.slice(1))) + '</option>'; }).join('') + '</select>';
            html += '<label for="rd-line-thickness">' + esc(t('Line thickness')) + '</label><select id="rd-line-thickness" data-prop="thickness">' + [1,2,3,4].map(function (n) { return '<option value="' + n + '"' + ((b.thickness || 1) === n ? ' selected' : '') + '>' + n + ' px</option>'; }).join('') + '</select>';
            html += '<label for="rd-line-width">' + esc(t('Width (% of printable area)')) + '</label><input id="rd-line-width" type="range" min="15" max="100" step="5" data-prop="width" value="' + (b.width || 100) + '"><output class="rd-width-value" for="rd-line-width">' + (b.width || 100) + '%</output>';
        }
        if (['items', 'totals', 'transaction'].indexOf(b.type) === -1) html += '<label for="rd-align">' + esc(t('Alignment')) + '</label><select id="rd-align" data-prop="align">' + ['left', 'center', 'right'].map(function (a) { return '<option value="' + a + '"' + (b.align === a ? ' selected' : '') + '>' + esc(t(a.charAt(0).toUpperCase() + a.slice(1))) + '</option>'; }).join('') + '</select>';
        if (b.type === 'image' || b.type === 'qr' || b.type === 'signature') html += '<label for="rd-image-width">' + esc(t('Width (% of printable area)')) + '</label><input id="rd-image-width" type="range" min="15" max="100" step="5" data-prop="width" value="' + (b.width || 45) + '"><output class="rd-width-value">' + (b.width || 45) + '%</output>';
        return html + '</div>';
    }
    function renderList() {
        box.find('.rd-block-list').html(layout().blocks.filter(visible).map(function (b) {
            var mandatory = schema.required.indexOf(b.type) !== -1;
            return '<li class="rd-block-card' + (selected === b.id ? ' is-selected' : '') + '" data-id="' + esc(b.id) + '"><div class="rd-block-heading">' +
                '<span class="rd-drag" data-drag="' + esc(b.id) + '" aria-hidden="true">⠿</span><button type="button" class="rd-select" data-action="select">' + esc(title(b)) + (mandatory ? '<span class="rd-required">' + esc(t('Required')) + '</span>' : b.type === 'field' && b.width === 50 ? '<span class="rd-required">' + esc(t('Half width')) + '</span>' : '') + '</button>' +
                button('up', 'Move up', 'chevron-up') + button('down', 'Move down', 'chevron-down') + (mandatory ? '' : button('remove', 'Remove block', 'x')) + '</div>' + (selected === b.id ? inspector(b) : '') + '</li>';
        }).join(''));
        box.find('.rd-block-count').text(layout().blocks.filter(visible).length + ' / 40');
        box.find('[data-action="undo"]').prop('disabled', !undo.length);
        if (PosnicPro.branchSignature && box.find('.rd-signature-settings').length) {
            PosnicPro.branchSignature.mount(box.find('.rd-signature-settings'), { branchId: branch._id || branch.id || PosnicPro.local.get('branch_id_set'), source: branch.quote_default_signature });
        }
    }
    function renderFormats() {
        box.find('[data-format]').each(function () {
            var f = this.getAttribute('data-format');
            $(this).attr('aria-pressed', String(f === format)).closest('.rd-format-card').toggleClass('is-active', f === format).toggleClass('is-default', f === design.defaultFormat);
        });
        box.find('[data-default-format]').each(function () {
            var f = this.getAttribute('data-default-format');
            var isDefault = f === design.defaultFormat;
            var name = (isDefault ? t('Default receipt format') : t('Set as default')) + ': ' + t(schema.formats[f].name);
            $(this).attr('aria-disabled', String(isDefault)).attr('aria-label', name).attr('title', name)
                .html('<i class="feather icon-' + (isDefault ? 'check-circle' : 'star') + '" aria-hidden="true"></i><span class="' + (isDefault ? 'rd-default-text' : 'sr-only') + '">' + esc(isDefault ? t('Default') : t('Set as default')) + '</span>');
        });
    }
    function renderEditor() {
        box.find('.rd-reset-confirm').prop('hidden', true);
        renderFormats();
        box.find('#rd-text-size').val(layout().fontSize);
        box.find('#rd-branding').prop('checked', design.showBranding !== false);
        box.find('#rd-branding-text').val(design.brandingText || '');
        renderList(); preview();
    }
    function move(id, at) {
        var blocks = layout().blocks;
        var from = blocks.findIndex(function (b) { return b.id === id; });
        if (from < 0 || at < 0 || at >= blocks.length || at === from) return;
        var next = blocks.slice(); var item = next.splice(from, 1)[0]; next.splice(at, 0, item);
        if (next.findIndex(function (b) { return b.type === 'totals'; }) < next.findIndex(function (b) { return b.type === 'items'; })) {
            status(t('Keep totals below the items.'), true); return;
        }
        checkpoint(); layout().blocks = next; renderList(); changed();
    }
    function updateQr(b) {
        clearTimeout(qrTimer); var text = b.text; var id = b.id; var atFormat = format;
        b.src = '';
        if (!text.trim()) { box.find('.rd-qr-status').text(t('Enter content to generate a QR code.')); return; }
        box.find('.rd-qr-status').text(t('Generating QR code…'));
        qrTimer = setTimeout(function () {
            PosnicPro.post({ url: 'setting/receiptDesignQr', data: JSON.stringify({ text: text }) }, function (res) {
                var current = design.layouts[atFormat].blocks.find(function (v) { return v.id === id; });
                if (!current || current.text !== text) return;
                if (res.type === 'success') { current.src = res.data.src; box.find('.rd-qr-status').text(t('QR code ready')); schedulePreview(); }
                else box.find('.rd-qr-status').text(res.message || t('Could not generate QR code.'));
            }, function () { box.find('.rd-qr-status').text(t('Could not generate QR code. Check your connection and edit the content to retry.')); });
        }, 350);
    }
    function upload(file, b) {
        if (!file) return;
        if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 5 * 1024 * 1024) { status(t('Choose a PNG, JPEG or WebP image smaller than 5 MB.'), true); return; }
        var reader = new FileReader();
        reader.onerror = function () { status(t('Could not read this image.'), true); };
        reader.onload = function () {
            var image = new Image(); image.onerror = function () { status(t('Could not read this image.'), true); };
            image.onload = function () {
                var canvas = document.createElement('canvas'); var scale = Math.min(1, 768 / image.width, 768 / image.height);
                canvas.width = Math.max(1, Math.round(image.width * scale)); canvas.height = Math.max(1, Math.round(image.height * scale));
                var ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
                var src = canvas.toDataURL('image/png');
                if (src.length > 400000) src = canvas.toDataURL('image/jpeg', 0.85);
                if (!schema.image(src)) { status(t('This image is too detailed. Choose a smaller image.'), true); return; }
                checkpoint(); b.src = src; renderList(); changed();
            }; image.src = reader.result;
        }; reader.readAsDataURL(file);
    }
    function save() {
        if (saving) return;
        var payload;
        try { payload = schema.normalize(design); } catch (error) { status(error.message, true); return; }
        saving = true; box.find('[data-action="save"]').prop('disabled', true); status(t('Saving designs…'));
        var sent = editableState(design), sentOptions = printOptions();
        PosnicPro.put({ url: 'setting/updateCommonSettings', data: JSON.stringify(Object.assign({ receipt_designs: payload,
            print_type: schema.formats[payload.defaultFormat].height ? 'a4' : 'standard' }, sentOptions)) }, function (res) {
            saving = false; box.find('[data-action="save"]').prop('disabled', false);
            if (res.type !== 'success' || !res.data.receipt_designs) { status(res.message || t('Could not save designs.'), true); return; }
            savedOptions = JSON.stringify(sentOptions);
            Object.assign(branch, sentOptions);
            if (editableState(design) === sent && JSON.stringify(printOptions()) === savedOptions) {
                design = engine.copy(res.data.receipt_designs); saved = editableState(design); undo = []; renderEditor(); status(t('All designs saved'));
            } else { saved = sent; status(t('Saved. You have newer unsaved changes.')); }
            branch.receipt_designs = res.data.receipt_designs;
            var type = schema.formats[res.data.receipt_designs.defaultFormat].height ? 'a4' : 'standard';
            $('#print_type').val(type); PosnicPro.local.set('print_type', type);
        }, function (xhr) {
            saving = false; box.find('[data-action="save"]').prop('disabled', false);
            status(xhr && xhr.responseJSON && xhr.responseJSON.message || t('Could not save designs. Your changes are still here.'), true);
        });
    }
    function behaviourChanged() {
        if (!savedOptions || !$('#receipt-print-behaviour #printall').length) return false;
        var original=JSON.parse(savedOptions), current=printOptions();
        return original.printall!==current.printall || original.bill_print_copies!==current.bill_print_copies;
    }
    function resetBehaviour() {
        if (!savedOptions) return;
        var original=JSON.parse(savedOptions);
        $('#printall').prop('checked',original.printall==='true');
        $('#bill_print_copies').val(original.bill_print_copies);
    }
    async function saveBehaviour() {
        var button = $('#save-print-behaviour, [data-print-save]'), note = $('#print-behaviour-status, [data-print-status]');
        if (button.prop('disabled')) return;
        var values = printOptions(), payload = { printall: values.printall, bill_print_copies: values.bill_print_copies };
        button.prop('disabled', true);
        if (PosnicPro.printSettings && await PosnicPro.printSettings.save() === false) {
            button.prop('disabled', false);
            return;
        }
        button.prop('disabled', true);
        note.text(t('Saving…'));
        PosnicPro.put({ url: 'setting/updateCommonSettings', data: JSON.stringify(payload) }, function (res) {
            button.prop('disabled', false);
            if (res.type !== 'success') { note.text(res.message || PosnicPro.i18n.t('lang_print_save_failed', 'Could not save print settings.')); return; }
            Object.assign(branch, payload);
            savedOptions = JSON.stringify(Object.assign(JSON.parse(savedOptions), payload));
            PosnicPro.local.set('printall', payload.printall);
            note.text(PosnicPro.i18n.t('lang_print_settings_saved', 'Print settings saved.'));
        }, function (xhr) {
            button.prop('disabled', false);
            note.text(xhr && xhr.responseJSON && xhr.responseJSON.message || PosnicPro.i18n.t('lang_print_save_failed', 'Could not save print settings.'));
        });
    }
    function openQuoteManager() {
        var draft = (design.quoteFooter && design.quoteFooter.quotes || []).slice();
        if (!draft.length) draft.push('');
        var trigger = box.find('#rd-manage-quotes')[0];
        var dialog = document.createElement('dialog');
        dialog.className = 'rd-quotes-dialog';
        dialog.setAttribute('aria-labelledby', 'rd-quotes-title');
        dialog.innerHTML = '<header><div><h3 id="rd-quotes-title">' + esc(t('My receipt quotes')) + '</h3><p>' + esc(t('Add one quote per row. Line breaks stay inside that quote.')) + '</p></div><button type="button" data-q="cancel" aria-label="' + esc(t('Close quote manager')) + '">×</button></header><div class="rd-quote-rows"></div><p class="rd-quotes-error" role="alert"></p><footer><button type="button" data-q="add">' + esc(t('+ Add quote')) + '</button><span class="rd-quotes-count"></span><button type="button" data-q="cancel">' + esc(t('Cancel')) + '</button><button type="button" data-q="apply" class="btn btn-primary">' + esc(t('Apply quotes')) + '</button></footer><small>' + esc(t('Apply updates your draft. Save designs to store changes for this branch.')) + '</small>';
        (box.closest('dialog')[0] || document.body).appendChild(dialog);
        function close() { if (dialog.open && dialog.close) dialog.close(); dialog.remove(); if (trigger && trigger.isConnected) trigger.focus(); }
        function render(focusIndex) {
            $(dialog).find('.rd-quotes-error').empty();
            $(dialog).find('.rd-quote-rows').html(draft.map(function (text, i) {
                return '<div class="rd-quote-row" data-index="' + i + '"><label for="rd-quote-entry-' + i + '">' + esc(t('Quote {number}').replace('{number}', i + 1)) + '</label><textarea id="rd-quote-entry-' + i + '" dir="auto" rows="3" maxlength="600" placeholder="' + esc(t('Enter your quote')) + '">' + esc(text) + '</textarea><div class="rd-quote-row-actions"><button type="button" data-q="up" aria-label="' + esc(t('Move quote {number} up').replace('{number}', i + 1)) + '" ' + (!i ? 'disabled' : '') + '>↑</button><button type="button" data-q="down" aria-label="' + esc(t('Move quote {number} down').replace('{number}', i + 1)) + '" ' + (i === draft.length - 1 ? 'disabled' : '') + '>↓</button><button type="button" data-q="remove">' + esc(t('Remove')) + '</button></div></div>';
            }).join(''));
            $(dialog).find('.rd-quotes-count').text(draft.length + ' / 200');
            $(dialog).find('[data-q="add"]').prop('disabled', draft.length >= 200);
            if (focusIndex != null) $(dialog).find('textarea').eq(focusIndex).trigger('focus');
        }
        $(dialog).on('input', 'textarea', function () { $(this).removeAttr('aria-invalid'); $(dialog).find('.rd-quotes-error').empty(); draft[Number($(this).closest('[data-index]').attr('data-index'))] = this.value; });
        $(dialog).on('click', '[data-q]', function () {
            var action = this.getAttribute('data-q');
            var index = Number($(this).closest('[data-index]').attr('data-index'));
            if (action === 'cancel') return close();
            if (action === 'add' && draft.length < 200) { draft.push(''); return render(draft.length - 1); }
            if (action === 'remove') { draft.splice(index, 1); if (!draft.length) draft.push(''); return render(Math.max(0, index - 1)); }
            if (action === 'up' || action === 'down') {
                var next = index + (action === 'up' ? -1 : 1);
                if (next < 0 || next >= draft.length) return;
                var value = draft[index]; draft[index] = draft[next]; draft[next] = value;
                return render(next);
            }
            if (action === 'apply') {
                var quotes = draft.map(function (text) { return text.trim(); });
                if (!quotes.length || quotes.some(function (text) { return !text || text.length > 600; })) {
                    var invalid = quotes.findIndex(function (text) { return !text || text.length > 600; });
                    $(dialog).find('.rd-quotes-error').text(t('Enter a quote in each row, or remove empty rows. Each quote can have up to 600 characters.'));
                    $(dialog).find('textarea').eq(Math.max(0, invalid)).attr('aria-invalid', 'true').trigger('focus');
                    return;
                }
                checkpoint();
                design.quoteFooter = Object.assign({}, design.quoteFooter, { quotes: quotes });
                if (design.quoteFooter.order === 'fixed') {
                    design.quoteFooter.selectedNumber = Math.min(design.quoteFooter.selectedNumber || 1, quotes.length);
                    box.find('#rd-quote-number').val(design.quoteFooter.selectedNumber);
                }
                updateQuoteControls(); changed(); close();
            }
        });
        dialog.addEventListener('cancel', function (event) { event.preventDefault(); close(); });
        render();
        if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open', '');
        $(dialog).find('textarea').first().trigger('focus');
    }
    function updateQuoteControls() {
        var source = box.find('#rd-quote-source').val();
        box.find('.rd-quote-qr-options').prop('hidden', source !== 'thirukkural');
        box.find('#rd-quote-qr-size').prop('disabled', !box.find('#rd-quote-qr').prop('checked'));
        box.find('.rd-custom-quotes').prop('hidden', source !== 'custom');
        var quotes = design.quoteFooter && design.quoteFooter.quotes || [];
        box.find('#rd-quote-count').text(t('{count} / 200 quotes').replace('{count}', quotes.length));
        box.find('.rd-fixed-quote').prop('hidden', source === 'none' || box.find('#rd-quote-order').val() !== 'fixed');
        box.find('#rd-quote-number').attr('max', source === 'thirukkural' ? 1330 : Math.max(1, quotes.length));
        box.find('#rd-quote-order, label[for="rd-quote-order"], .rd-quote-settings > small').prop('hidden', source === 'none');
    }
    function load(data) {
        $('.rd-quotes-dialog').remove(); closeWorkspace(); editorRevision++; printing = false; selectedKuralRequest = null;
        clearTimeout(qrTimer); clearTimeout(previewTimer);
        engine = PosnicPro.receiptDesigner; schema = engine.contract; branch = data;
        box = $('#receipt-designer'); if (!box.length) return;
        var controls = {};
        ['printall', 'bill_print_copies', 'branch_fssai_number'].forEach(function (id) { controls[id] = $('#' + id).closest('.form-group').detach(); });
        controls.branch_fssai_number.find('input').val(data.branch_fssai_number || '');
        if (observer) observer.disconnect();
        design = data.receipt_designs ? schema.normalize(data.receipt_designs) : engine.defaults(data);
        saved = editableState(design); format = design.defaultFormat; selected = null; undo = [];
        box.html('<div class="rd-topbar"><h3 id="rd-title">' + esc(t('Receipt designer')) + '</h3><div class="rd-save-area"><span class="rd-status" role="status">' + esc(t(data.receipt_designs ? PosnicPro.i18n.t('lang_rd_all_designs_saved', 'All designs saved') : PosnicPro.i18n.t('lang_rd_starting_from_your_current_receipt_settings', 'Starting from your current receipt settings'))) + '</span><button type="button" class="btn btn-outline-primary btn-sm" data-action="print-sample" title="' + esc(t('Print this format with sample data and your unsaved changes.')) + '"><i class="feather icon-printer" aria-hidden="true"></i> ' + esc(t('Print sample')) + '</button><button type="button" class="btn btn-outline-primary btn-sm" data-action="expand" aria-expanded="false"><i class="feather icon-maximize" aria-hidden="true"></i> <span>' + esc(t('Full screen')) + '</span></button><button type="button" class="btn btn-primary btn-sm" data-action="save">' + esc(t('Save designs')) + '</button></div></div>' +
            '<div class="rd-formats" role="group" aria-label="' + esc(t('Edit paper format')) + '" aria-describedby="rd-formats-help">' + Object.keys(schema.formats).map(function (f) { return '<div class="rd-format-card"><button type="button" class="rd-format-edit" data-format="' + f + '" title="' + esc(schema.formats[f].height ? schema.formats[f].width + ' × ' + schema.formats[f].height + ' mm' : t('Receipt roll')) + '"><i class="feather icon-' + (schema.formats[f].height ? 'file-text' : 'printer') + '" aria-hidden="true"></i>' + esc(t(schema.formats[f].name)) + '</button><button type="button" class="rd-format-default" data-default-format="' + f + '"></button></div>'; }).join('') + '</div><p id="rd-formats-help" class="sr-only">' + esc(t('Editing a design does not change the default.')) + ' ' + esc(t('Save designs to apply your changes.')) + '</p><p class="rd-print-status" role="status"></p>' +
            '<div class="rd-workspace"><aside class="rd-library"><h4>' + esc(t('Add a block')) + '</h4><p>' + esc(t('Click to add. Drag blocks to reorder.')) + '</p><div class="rd-library-buttons">' + ['text', 'qr', 'image', 'logo', 'barcode', 'divider', 'signature'].map(function (type) { return '<button type="button" data-add="' + type + '"><span>+</span>' + esc(t(names[type])) + '</button>'; }).join('') + '</div><h4>' + esc(t('Sale fields')) + '</h4><div class="rd-library-buttons">' + Object.keys(schema.fields).filter(function (f) { return schema.fieldAvailable(f, branch); }).map(function (field) { return '<button type="button" data-add="field" data-field="' + field + '"><span>+</span>' + esc(t(schema.fields[field])) + '</button>'; }).join('') + '</div></aside>' +
            '<section class="rd-layout"><div class="rd-section-heading"><h4>' + esc(t('Your layout')) + ' <small class="rd-block-count"></small></h4><div>' + button('reset-template', 'Reset template', 'refresh-cw') + button('undo', 'Undo', 'rotate-ccw', 'disabled') + '</div></div><div class="rd-reset-confirm" hidden><p>' + esc(t('Reset this format to the standard template? Other formats and branch details are kept. Save designs to apply.')) + '</p><button type="button" class="btn btn-outline-primary btn-sm" data-action="confirm-reset">' + esc(t('Reset template')) + '</button> <button type="button" class="btn btn-light btn-sm" data-action="cancel-reset">' + esc(t('Cancel')) + '</button></div><div class="rd-font-control"><label for="rd-text-size">' + esc(t('Default text size')) + '</label><select id="rd-text-size" aria-describedby="rd-font-scope">' + [8,9,10,11,12,13,14,16,18].map(function (n) { return '<option value="' + n + '">' + n + ' px</option>'; }).join('') + '</select><small id="rd-font-scope">' + esc(t('Applies to this paper format. Select a block to override its text size or make it bold.')) + '</small></div><ol class="rd-block-list"></ol><p class="rd-help">' + esc(t('Store details, receipt details, items and totals are always included.')) + '</p></section>' +
            '<aside class="rd-preview"><div class="rd-section-heading"><h4>' + esc(t('Live preview')) + '</h4><select class="rd-preview-fit" aria-label="' + esc(t('Preview zoom')) + '"><option value="page">' + esc(t('Fit whole receipt')) + '</option><option value="width">' + esc(t('Fit width')) + '</option></select></div><div class="rd-preview-stage"><div class="rd-preview-page"></div></div><div class="rd-preview-footer"><strong class="rd-preview-name"></strong><span class="rd-dimensions"></span><span class="rd-sample-label">' + esc(t('Sample sale')) + '</span></div></aside></div>' +
            '<section class="rd-print-options"><div class="rd-document-settings"><label for="rd-custom-heading">' + esc(t('Optional document heading')) + '</label><input id="rd-custom-heading" class="form-control" maxlength="60" value="' + esc(design.customHeading || '') + '"><small>' + esc(t('Blank adds no heading. Display text does not change the document type.')) + '</small><label><input type="checkbox" id="rd-branding" ' + (design.showBranding !== false ? 'checked' : '') + '> ' + esc(t('Show footer text')) + '</label><label for="rd-branding-text">' + esc(t('Footer text')) + '</label><textarea id="rd-branding-text" class="form-control" rows="2" maxlength="200" placeholder="Made with Posnic &middot; posnic.com" data-t-placeholder="lang_made_with_posnic_posnic_com">' + esc(design.brandingText || '') + '</textarea><small>' + esc(t('Leave blank to use the default. Applies to all paper sizes.')) + '</small></div><div class="rd-existing-options"></div></section>');
        var quotePolicy = design.quoteFooter || { source: 'none', order: 'sequential', quotes: [] };
        box.find('.rd-print-options').prepend('<fieldset class="rd-quote-settings"><legend><lang class="lang_receipt_quotes">Receipt quotes</lang></legend><label for="rd-quote-source"><lang class="lang_library">Library</lang></label><select id="rd-quote-source" class="form-control"><option value="none" data-t="lang_off">Off</option><option value="thirukkural" data-t="lang_thirukkural_1_330_tamil_couplets">Thirukkural - 1,330 Tamil couplets</option><option value="custom" data-t="lang_my_quotes">My quotes</option></select><label for="rd-quote-order"><lang class="lang_order">Order</lang></label><select id="rd-quote-order" class="form-control"><option value="sequential" data-t="lang_in_bill_number_order">In bill-number order</option><option value="random" data-t="lang_random">Random</option><option value="fixed">' + esc(t('Use a specific number')) + '</option></select><div class="rd-fixed-quote"><label for="rd-quote-number">' + esc(t('Quote / Kural number')) + '</label><input id="rd-quote-number" class="form-control" type="number" min="1" step="1" value="1"><small>' + esc(t('Use this quote on every new bill until you change it.')) + '</small></div><div class="rd-quote-qr-options"><label class="rd-checkbox"><input type="checkbox" id="rd-quote-qr"> <lang class="lang_quote_qr_meaning">QR for Tamil and English meaning</lang></label><label for="rd-quote-qr-size"><lang class="lang_quote_qr_size">QR size</lang></label><select id="rd-quote-qr-size" class="form-control"><option value="18">18 mm</option><option value="22">22 mm</option><option value="26">26 mm</option></select></div><small>' + esc(t('Saved with each new sale. Reprints keep the same quote. Random may repeat a quote. Bill-number order can skip numbers and runs separately on offline tills. Remove your greeting text block if you want only a quote.')) + '</small><div class="rd-custom-quotes"><button type="button" class="btn btn-outline-primary" id="rd-manage-quotes">' + esc(t('Manage my quotes')) + '</button> <span id="rd-quote-count"></span><small>' + esc(t('One numbered entry per quote. Saved with this branch’s receipt settings.')) + '</small></div></fieldset>');
        box.find('#rd-quote-source').val(quotePolicy.source);
        box.find('#rd-quote-order').val(quotePolicy.order);
        box.find('#rd-quote-qr').prop('checked', quotePolicy.showQr === true);
        box.find('#rd-quote-qr-size').val(String(quotePolicy.qrSizeMm || 22));
        updateQuoteControls();
        loadQuoteQr();
        box.find('#rd-quote-number').val(quotePolicy.selectedNumber || 1);
        box.find('.rd-preview-footer').append('<label>' + esc(t('Tax on printed receipt')) + '<select id="rd-tax-display"><option value="breakdown">' + esc(t('Show tax breakdown')) + '</option><option value="total">' + esc(t('Show one tax total')) + '</option><option value="hidden">' + esc(t('Hide tax lines')) + '</option></select></label>');
        box.find('#rd-tax-display').on('change', function () {
            var totals = layout().blocks.find(function (block) { return block.type === 'totals'; });
            if (!totals || totals.taxDisplay === this.value) return;
            checkpoint(); totals.taxDisplay = this.value; renderList(); changed();
        });
        if (sampleTaxEnabled()) {
            box.find('.rd-preview-footer').append('<label>' + esc(PosnicPro.i18n.t('lang_rd_sample_tax_help', 'Example tax: 5%. Actual receipts use saved sale taxes.')) + (sampleIndianGst() ? '<select id="rd-sample-tax"><option value="intra">CGST + SGST</option><option value="inter" data-t="lang_igst_tax_receiving">IGST</option></select>' : '') + '</label>');
            box.find('#rd-sample-tax').val(sampleInterstate ? 'inter' : 'intra').on('change', function () { sampleInterstate = this.value === 'inter'; schedulePreview(); });
        }
        // Keep the existing settings controls and values; only their presentation changes.
        ['printall', 'bill_print_copies', 'branch_fssai_number'].forEach(function (id) {
            var group = controls[id];
            if (group.length) {
                var destination = id !== 'branch_fssai_number' && $('#receipt-print-behaviour').length ? $('#receipt-print-behaviour') : box.find('.rd-existing-options');
                group.removeClass('col-md-6 col-md-12').appendTo(destination);
                if (id === 'branch_fssai_number') group.removeClass('restaurant-only').toggle(schema.fieldAvailable('fssai', branch));
                else if (id !== 'printall') group.addClass('restaurant-only').toggle(restaurant());
                else group.find('small').text(t('Print a receipt automatically after payment.'));
                if (id === 'branch_fssai_number') group.find('small').text(t('Printed with store details when set. Add an FSSAI block to choose its position.'));
            }
        });
        savedOptions = JSON.stringify(printOptions());
        $('#save-print-behaviour').off('.receiptBehaviour').on('click.receiptBehaviour', saveBehaviour);
        $('#receipt-print-behaviour').off('.receiptBehaviour').on('change.receiptBehaviour', 'input,select', function () {
            $('#print-behaviour-status').text(t('Unsaved changes'));
        });
        box.off('.receiptDesigner').on('click.receiptDesigner', '[data-format]', function () {
            format = this.getAttribute('data-format'); selected = null; box.find('.rd-preview-stage').scrollTop(0); renderEditor();
        }).on('change.receiptDesigner', '#rd-branding', function () {
            checkpoint(); design.showBranding = this.checked; changed();
        }).on('input.receiptDesigner', '#rd-branding-text', function () {
            checkpoint(); design.brandingText = this.value; changed();
        }).on('change.receiptDesigner', '#rd-quote-source,#rd-quote-order,#rd-quote-number,#rd-quote-qr,#rd-quote-qr-size', function () {
            checkpoint();
            design.quoteFooter = { qrSizeMm: Number(box.find('#rd-quote-qr-size').val()) || 22, showQr: box.find('#rd-quote-qr').prop('checked'), source: box.find('#rd-quote-source').val(), order: box.find('#rd-quote-order').val(), selectedNumber: Number(box.find('#rd-quote-number').val()), quotes: design.quoteFooter && design.quoteFooter.quotes || [] };
            updateQuoteControls();
            loadQuoteQr();
            changed();
        }).on('click.receiptDesigner', '#rd-manage-quotes', openQuoteManager).on('input.receiptDesigner', '#rd-custom-heading', function () {
            checkpoint(); design.customHeading = this.value; changed();
        }).on('click.receiptDesigner', '[data-default-format]', function () {
            var next = this.getAttribute('data-default-format');
            if (next === design.defaultFormat) return;
            checkpoint(); design.defaultFormat = next; renderFormats(); changed();
        }).on('click.receiptDesigner', '[data-add]', function () {
            if (layout().blocks.length >= 40) { status(t('Each design can contain up to 40 blocks.'), true); return; }
            checkpoint(); var type = this.getAttribute('data-add');
            var b = engine.block(type, { align: type === 'signature' ? 'right' : ['qr','image','logo','barcode'].indexOf(type) !== -1 ? 'center' : 'left' });
            if (type === 'field') b.field = this.getAttribute('data-field');
            if (type === 'text' || type === 'qr') b.text = '';
            if (type === 'qr' || type === 'image' || type === 'signature') b.width = schema.formats[format].height ? (type === 'signature' ? 30 : 25) : 60;
            layout().blocks.push(b); selected = b.id; renderList(); changed();
            var card = box.find('.rd-block-card.is-selected')[0];
            if (card && card.scrollIntoView) { card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); box.find('.rd-block-card.is-selected textarea').trigger('focus'); }
        }).on('click.receiptDesigner', '[data-action]', function () {
            var action = this.getAttribute('data-action'); var id = $(this).closest('[data-id]').attr('data-id');
            var at = layout().blocks.findIndex(function (b) { return b.id === id; });
            if (action === 'save') save();
            else if (action === 'expand') expandWorkspace();
            else if (action === 'print-sample') printSample();
            else if (action === 'reset-template') { box.find('.rd-reset-confirm').prop('hidden', false); box.find('[data-action="confirm-reset"]').trigger('focus'); }
            else if (action === 'cancel-reset') { box.find('.rd-reset-confirm').prop('hidden', true); box.find('[data-action="reset-template"]').trigger('focus'); }
            else if (action === 'confirm-reset') { checkpoint(); design.layouts[format] = engine.standardLayout(format); selected = null; renderEditor(); changed(); box.find('[data-action="reset-template"]').trigger('focus'); }
            else if (action === 'hardware') $('#open_hardware_manager').trigger('click');
            else if (action === 'undo' && undo.length) { design = undo.pop(); var q = design.quoteFooter || { source: 'none', order: 'sequential' }; box.find('#rd-quote-source').val(q.source); box.find('#rd-quote-order').val(q.order); box.find('#rd-quote-number').val(q.selectedNumber || 1); box.find('#rd-quote-qr').prop('checked', q.showQr === true); box.find('#rd-quote-qr-size').val(String(q.qrSizeMm || 22)); updateQuoteControls(); loadQuoteQr(); renderEditor(); status(t(dirty() ? PosnicPro.i18n.t('lang_rd_unsaved_changes', 'Unsaved changes') : PosnicPro.i18n.t('lang_rd_all_designs_saved', 'All designs saved'))); }
            else if (action === 'select') { selected = selected === id ? null : id; renderList(); }
            else if (action === 'remove' && at >= 0 && schema.required.indexOf(layout().blocks[at].type) === -1) { checkpoint(); layout().blocks.splice(at, 1); renderList(); changed(); }
            else if (action === 'up' || action === 'down') move(id, at + (action === 'up' ? -1 : 1));
        }).on('change.receiptDesigner', '.rd-preview-fit', function () {
            previewFit = this.value; preview();
        }).on('change.receiptDesigner', '#rd-text-size', function () {
            checkpoint(); layout().fontSize = Number(this.value); changed();
        }).on('input.receiptDesigner change.receiptDesigner', '#branch_fssai_number, #printall, #bill_print_copies', function () {
            status(t(dirty() ? PosnicPro.i18n.t('lang_rd_unsaved_changes', 'Unsaved changes') : PosnicPro.i18n.t('lang_rd_all_designs_saved', 'All designs saved'))); schedulePreview();
        }).on('input.receiptDesigner change.receiptDesigner', '[data-prop]', function (event) {
            if (event.type === 'change' && this.tagName === 'TEXTAREA') return;
            var b = layout().blocks.find(function (v) { return v.id === selected; }); if (!b) return;
            var key = this.getAttribute('data-prop'); var value = this.type === 'checkbox' ? this.checked : ['width', 'thickness', 'fontSize', 'subtotalSize', 'grandTotalSize', 'nameMaxChars'].indexOf(key) !== -1 ? (this.value === '' ? undefined : Number(this.value)) : this.value;
            if (b[key] === value) return;
            checkpoint(); b[key] = value;
            if (key === 'labelText' && !value.trim()) delete b.labelText;
            if (key === 'width') {
                box.find('.rd-width-value').text(value + '%');
                if (b.type === 'field') {
                    var heading = box.find('.rd-block-card.is-selected .rd-select');
                    heading.find('.rd-required').remove();
                    if (value === 50) heading.append('<span class="rd-required">' + esc(t('Half width')) + '</span>');
                }
            }
            if (key === 'itemLayout') renderEditor();
            if (b.type === 'qr' && key === 'text') updateQr(b); changed();
        }).on('change.receiptDesigner', '#rd-image-file', function () {
            var b = layout().blocks.find(function (v) { return v.id === selected; }); if (b) upload(this.files[0], b);
        }).on('pointerdown.receiptDesigner', '[data-drag]', function (event) {
            var e = event.originalEvent; if (e.button !== 0) return;
            event.preventDefault(); drag = { id: this.getAttribute('data-drag'), target: null };
            this.setPointerCapture(e.pointerId); $(this).closest('.rd-block-card').addClass('is-dragging');
        }).on('pointermove.receiptDesigner', '[data-drag]', function (event) {
            if (!drag) return;
            var e = event.originalEvent; var target = $(document.elementFromPoint(e.clientX, e.clientY)).closest('.rd-block-card');
            box.find('.rd-drop-target').removeClass('rd-drop-target');
            drag.target = target.attr('data-id');
            if (drag.target && drag.target !== drag.id) target.addClass('rd-drop-target');
        }).on('pointerup.receiptDesigner pointercancel.receiptDesigner', '[data-drag]', function (event) {
            if (!drag) return;
            var ended = drag; drag = null; box.find('.is-dragging,.rd-drop-target').removeClass('is-dragging rd-drop-target');
            if (event.type === 'pointerup' && ended.target) move(ended.id, layout().blocks.findIndex(function (b) { return b.id === ended.target; }));
        });
        box.find('.rd-preview-fit').val(previewFit);
        $(window).off('hashchange.receiptDesignerWorkspace').on('hashchange.receiptDesignerWorkspace', closeWorkspace);
        $(window).off('posnic:signature-saved.receiptDesigner').on('posnic:signature-saved.receiptDesigner', function (_event, data) {
            if (data.branchId !== String(branch._id || branch.id || PosnicPro.local.get('branch_id_set'))) return;
            branch.quote_default_signature = data.signature;
            schedulePreview();
        });
        renderEditor();
    }
    PosnicPro.receiptDesignerEditor = { behaviourChanged, resetBehaviour, saveBehaviour, load: load, save: save, printSample: printSample };
}());
