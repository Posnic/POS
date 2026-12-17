/* Printer destinations belong to this computer. Document layouts belong to
   the shop. Keep the existing receipt preferences shared with Hardware Manager. */
(function () {
    'use strict';
    var state, featureState = {}, queues = [], loading, extensionProfiles = [], activeProfile = 'sales';
    var documentPapers = { a4: 'A4', a5: 'A5', letter: 'US Letter', '100x150': '100 × 150 mm', '102x152': '102 × 152 mm (4 × 6 in)', '80mm': '80 mm roll', '80mm-512': '80 mm roll · narrow print (512 dots)', '58mm': '58 mm roll', custom: 'Custom size' };
    var methods = { html: 'HTML · printer driver', pdf: 'PDF · printer driver', 'save-pdf': 'PDF · save to file', exact: 'Exact layout · thermal image (ESC/POS)' };
    function definitions() { return [{ id: 'report', label: PosnicPro.i18n.t('lang_report_title', 'Reports'), paperSize: 'a4', methods: ['pdf','save-pdf'] }, {id:'product-label',label:PosnicPro.i18n.t('lang_product_labels', 'Product labels'),paperSize:'custom',methods:['html','pdf','save-pdf']}].concat(extensionProfiles); }
    function documentValue(id) {
        var def = definitions().find(function (v) { return v.id === id; });
        var legacy = {};
        if (/:shipping-label$/.test(id)) {
            try { var savedLabel = JSON.parse(window.localStorage.getItem('posnic.shipping-label-print') || '{}');
                var labelPaper = savedLabel.paper === 'A5' ? 'a5' : savedLabel.paper;
                if (savedLabel.printer && documentPapers[labelPaper]) legacy = {printerName:savedLabel.printer,paperSize:labelPaper,method:'html'};
            } catch (_) {}
        }
        if (id === 'product-label') {
            try { var layout = JSON.parse(window.localStorage.getItem('posnic.shelf-label-layout') || '{}');
                legacy = {paperSize:layout.paper === 'a4' ? 'a4' : 'custom',widthMm:layout.width || 50,heightMm:layout.height || 30,printerName:window.localStorage.getItem('posnic.shelf-label-printer.' + (layout.paper || 'roll')) || ''};
            } catch (_) {}
        }
        return Object.assign({ printerName: '', paperSize: def ? def.paperSize : 'a4', method: def ? def.methods[0] : 'html', copies: 1, landscape: false, scaling: 'shrink', ...(id === 'product-label' ? {widthMm:50,heightMm:30} : {}) }, legacy, (state || fromLocal()).documents && (state || fromLocal()).documents[id]);
    }
    var sheets = { a4: 'A4', a5: 'A5', letter: 'US Letter' };
    var papers = Object.assign({ '58mm': '58 mm thermal', '80mm': '80 mm thermal', '112mm': '112 mm thermal' }, sheets);

    var esc = function (value) { return PosnicPro.escapeHtml(String(value == null ? '' : value)); };
    var desktop = function () { return !!(window.electronAPI && window.electronAPI.preferences); };
    function parse(value, fallback) { try { return (typeof value === 'string' ? JSON.parse(value) : value) || fallback; } catch (_) { return fallback; } }
    function sheet(value) {
        value = value || {};
        return { printerName: String(value.printerName || ''), paperSize: sheets[value.paperSize] ? value.paperSize : 'a4', copies: Math.min(20, Math.max(1, parseInt(value.copies, 10) || 1)), ...(value.method === 'save-pdf' ? {method:'save-pdf'} : {}) };
    }
    function fromLocal() {
        var documents = parse(PosnicPro.local.get('document_print_profiles'), {});
        var sales = parse(PosnicPro.local.get('receipt_printers'), []);
        if (!Array.isArray(sales) || !sales.length) sales = [{ name: PosnicPro.local.get('receipt_printer') || 'default', pageSize: PosnicPro.local.get('print_width') || '80mm', copies: 1 }];
        sales = sales.map(function (v) { return { name: String(v.name || 'default'), pageSize: String(v.pageSize || '80mm'), printMode: v.printMode || 'exact', copies: Math.min(20, Math.max(1, parseInt(v.copies, 10) || 1)) }; });
        return { sales: sales, invoice: sheet(documents.invoice), quotation: sheet(documents.quotation), documents: documents.documents || {}, itemLanguages: parse(PosnicPro.local.get('item_print_languages'), {}) };
    }
    function mirror(value) {
        state = value;
        PosnicPro.local.set('item_print_languages', JSON.stringify(state.itemLanguages || {}));
        PosnicPro.local.set('document_print_profiles', JSON.stringify({ invoice: state.invoice, quotation: state.quotation, documents: state.documents || {} }));
        PosnicPro.local.set('receipt_printers', JSON.stringify(state.sales));
        PosnicPro.local.set('receipt_printer', state.sales[0].name || 'default');
        PosnicPro.local.set('print_width', state.sales[0].pageSize);
    }
    function ready() {
        if (loading) return loading;
        var api = window.electronAPI && window.electronAPI.printer;
        if (!api || !api.getDocumentSettings) { state = fromLocal(); return Promise.resolve(state); }
        loading = api.getDocumentSettings().then(function (value) { mirror(value); return state; }).finally(function () { loading = null; });
        return loading;
    }
    function get(kind) { return (state || fromLocal())[kind] || sheet(); }
    function enabled(value) { return value === true || value === 'true' || value === 'enable'; }
    function features(data) {
        featureState = data || featureState;
        $('#document-print-settings [data-profile="invoice"]').prop('hidden', !enabled(featureState.invoices_enable));
        $('#document-print-settings [data-profile="quotation"]').prop('hidden', !enabled(featureState.quotes_enable));
        $('#document-print-settings [data-print-tab="invoice"]').prop('hidden', !enabled(featureState.invoices_enable));
        $('#document-print-settings [data-print-tab="quotation"]').prop('hidden', !enabled(featureState.quotes_enable));
    }
    function select(options, selected, attr) {
        return '<select class="form-control form-control-sm" ' + attr + '>' + Object.keys(options).map(function (key) {
            return '<option value="' + esc(key) + '"' + (key === selected ? ' selected' : '') + '>' + esc(options[key]) + '</option>';
        }).join('') + '</select>';
    }
    function row(kind, value, index) {
        var sale = kind === 'sales', name = sale ? value.name : value.printerName;
        var choices = sale ? {} : { '': PosnicPro.i18n.t('lang_print_ask_each_time', 'Ask each time') };
        choices.default = PosnicPro.i18n.t('lang_system_default', 'System Default');
        queues.forEach(function (q) { choices[q.name] = q.displayName || q.name; });
        if (name && !choices[name]) choices[name] = name + ' (' + PosnicPro.i18n.t('lang_about_unavailable', 'Unavailable') + ')';
        var title = sale ? PosnicPro.i18n.t('lang_print_sales_receipts', 'Sales receipts') : kind === 'invoice' ? PosnicPro.i18n.t('lang_invoices_enable', 'Invoices') : PosnicPro.i18n.t('lang_print_quotations', 'Quotations');
        var format = String(value.pageSize || value.paperSize || '80mm').toLowerCase();
        if (['58', '80', '112'].indexOf(format) !== -1) format += 'mm';
        var sizes = Object.assign({}, sale ? papers : sheets);
        if (sale && !sizes[format]) sizes[format] = format;
        var output = !desktop() ? 'Browser print dialog' : sale ? select({exact:'Exact layout · thermal image (ESC/POS)',fast:'ESC/POS · fast text',driver:'HTML · printer driver',pdf:'PDF · printer driver','save-pdf':'PDF · save to file'},value.printMode || 'exact','data-setting="mode" aria-label="Print method" data-t-aria-label="lang_print_method"') : select({pdf:'PDF · printer driver','save-pdf':'PDF · save to file'}, value.method || 'pdf','data-setting="output" aria-label="Print method" data-t-aria-label="lang_print_method"');
        return '<tr data-profile="' + kind + '"><th scope="row">' + esc(title) + (sale && index ? ' ' + (index + 1) : '') + '</th><td>' +
            (desktop() ? select(choices, name, 'data-setting="printer" aria-label="' + esc(title + ' - ' + PosnicPro.i18n.t('lang_printer', 'Printer')) + '"') : '<span>' + esc(PosnicPro.i18n.t('lang_print_browser_dialog', 'Browser print dialog')) + '</span>') +
            '</td><td>' + select(sizes, format, 'data-setting="paper" aria-label="' + esc(title + ' - ' + PosnicPro.i18n.t('lang_print_paper_size', 'Paper size')) + '"') +
            '</td><td>' + output + '</td><td><input class="form-control form-control-sm" type="number" min="1" max="20" data-setting="copies" value="' + value.copies + '" aria-label="' + esc(title + ' - ' + PosnicPro.i18n.t('lang_print_copies', 'Copies')) + '"' + (desktop() ? '' : ' disabled') + '></td><td>' +
            (desktop() ? '<button type="button" class="btn btn-outline-primary" data-print-test>' + esc(PosnicPro.i18n.t('lang_print_preview_test', 'Preview & test')) + '</button>' : '') + (sale && index ? '<button type="button" class="btn btn-light btn-sm" data-print-remove aria-label="' + esc(PosnicPro.i18n.t('lang_print_remove_printer', 'Remove printer')) + '">×</button>' : '') + '</td></tr>';
    }
    function modeDetails() {
        if (!desktop()) return '';
        return '<div class="small border rounded p-3 mb-3" data-print-mode-details>' +
            '<p><strong>' + esc(PosnicPro.i18n.t('lang_print_mode_exact', 'Exact design')) + '</strong> - ' + esc(PosnicPro.i18n.t('lang_print_exact_route', 'Thermal paper: HTML layout rendered as an image, sent directly using ESC/POS. Preserves logos, QR codes, barcodes and alignment. No PDF conversion.')) + '</p>' +
            '<p><strong>' + esc(PosnicPro.i18n.t('lang_print_mode_fast', 'Fast receipt')) + '</strong> - ' + esc(PosnicPro.i18n.t('lang_print_fast_route', 'Thermal paper: standard text sent directly using ESC/POS, without image or PDF rendering. Graphics or unsupported characters automatically use Exact design instead.')) + '</p>' +
            '<p><strong>' + esc(PosnicPro.i18n.t('lang_print_mode_driver', 'Windows driver (advanced)')) + '</strong> - ' + esc(PosnicPro.i18n.t('lang_print_driver_route', 'HTML layout printed through the installed Windows printer driver. Preserves graphics; size and speed depend on the driver. PDF is a fallback only after a retry-safe failure.')) + '</p>' +
            '<p class="mb-0 text-muted">' + esc(PosnicPro.i18n.t('lang_print_modes_scope', 'These modes apply to sales receipts. Sheet-size receipts use the driver path. Invoices and quotations print as PDF; shelf labels have their own printer settings. Compare sample prints on your printer before saving a mode.')) + '</p></div>';
    }
    function languageSettings() {
        var words = { '': PosnicPro.i18n.t('lang_item_original_language_print', 'Original item name') };
        (window.PosnicItemText ? window.PosnicItemText.languages : []).forEach(function (code) {
            try { words[code] = new Intl.DisplayNames([code], { type: 'language' }).of(code); } catch (_) { words[code] = code; }
        });
        var policy = state.itemLanguages || {};
        return '<div class="form-row mb-2"><div class="col-sm-6"><label for="print-item-receipt">' + esc(PosnicPro.i18n.t('lang_item_receipt_language', 'Receipt item language')) + '</label>' + select(words, policy.receipt || '', 'id="print-item-receipt"') + '</div><div class="col-sm-6"><label for="print-item-kot">' + esc(PosnicPro.i18n.t('lang_item_kitchen_language', 'Kitchen item language')) + '</label>' + select(words, policy.kot || '', 'id="print-item-kot"') + '</div></div><label class="small"><input type="checkbox" id="print-item-bilingual"' + (policy.bilingual ? ' checked' : '') + '> ' + esc(PosnicPro.i18n.t('lang_item_bilingual_receipt', 'Also show original item names on receipts')) + '</label><p class="small text-muted">' + esc(PosnicPro.i18n.t('lang_item_print_language_help', 'Missing translations use the original name. Customer menu descriptions are never printed.')) + '</p>';
    }
    function documentForm(def) {
        var v = documentValue(def.id), choices = { '': 'Choose a printer' }, choicesMethods = {};
        queues.forEach(function (p) { choices[p.name] = p.displayName || p.name; });
        if (v.printerName && !choices[v.printerName]) choices[v.printerName] = v.printerName + ' (Unavailable)';
        def.methods.forEach(function (m) { choicesMethods[m] = methods[m]; });
        var id = 'print-document-' + def.id.replace(/[^a-z0-9-]/g, '-');
        function field(label, html, key) { return '<div><label for="' + id + '-' + key + '">' + esc(label) + '</label>' + html + '</div>'; }
        function attrs(key) { return 'id="' + id + '-' + key + '" data-doc-setting="' + key + '" data-search-aliases="' + esc(def.label + '|' + methods[v.method] + '|printer|paper|printing') + '"'; }
        return '<section class="print-document-card" data-print-panel="' + esc(def.id) + '" data-doc-profile="' + esc(def.id) + '"><h5>' + esc(def.label) + '</h5><p class="text-muted small">' + esc(def.extensionName || 'POSNIC') + '</p><div class="print-fields">' +
            field('Print method', select(choicesMethods, v.method, attrs('method')), 'method') +
            field('Printer', select(choices, v.printerName, attrs('printerName')), 'printerName') +
            field('Paper size', select(def.id === 'report' ? sheets : def.id === 'product-label' ? {custom:'Custom label size',a4:'A4 label sheet'} : documentPapers, v.paperSize, attrs('paperSize')), 'paperSize') +
            field('Copies', '<input class="form-control" type="number" min="1" max="20" value="' + v.copies + '" ' + attrs('copies') + '>', 'copies') + '</div>' +
            '<div class="print-fields mt-3" data-custom-paper' + (v.paperSize === 'custom' ? '' : ' hidden') + '>' + field('Width · mm','<input class="form-control" type="number" min="15" max="300" step="0.1" value="' + Number(v.widthMm || 100) + '" ' + attrs('widthMm') + '>','widthMm') + field('Height · mm','<input class="form-control" type="number" min="15" max="1000" step="0.1" value="' + Number(v.heightMm || 150) + '" ' + attrs('heightMm') + '>','heightMm') + '</div>' +
            '<details class="mt-3"><summary>Advanced settings</summary><div class="print-fields mt-3">' +
            field('Orientation', select({ portrait: 'Portrait', landscape: 'Landscape' }, v.landscape ? 'landscape' : 'portrait', attrs('orientation')), 'orientation') +
            field('Scaling', select({ shrink: 'Shrink to fit · never enlarge', actual: 'Actual size (100%)' }, v.scaling, attrs('scaling')), 'scaling') +
            '</div><p class="small text-muted mt-3">An unavailable printer stops the job. It will never switch to another printer automatically. PDF output keeps the document layout.</p></details>' +
            '<button type="button" class="btn btn-outline-primary mt-3" data-document-test="' + esc(def.id) + '">Preview & test</button></section>';
    }
    function selectPanel(id) {
        activeProfile = id;
        var host = $('#document-print-settings');
        host.find('[data-print-panel]').each(function () { $(this).toggleClass('print-panel-inactive', $(this).attr('data-print-panel') !== id); });
        host.find('[data-print-tab]').each(function () { var yes = $(this).attr('data-print-tab') === id; $(this).attr('aria-pressed', String(yes)).toggleClass('active', yes); });
    }
    function render() {
        var host = $('#document-print-settings');
        // Keep existing receipt and invoice contracts; organize their controls by document.
        var rows = $('<tbody>').html(state.sales.map(function (v, i) { return row('sales',v,i); }).join('') + row('invoice',state.invoice) + row('quotation',state.quotation)).children();
        var groups = ['sales','invoice','quotation'], labels = { sales: 'Sales receipts', invoice: 'Invoices', quotation: 'Quotations' };
        var pages = groups.map(function (kind) {
            var content = $('<tbody>').append(rows.filter('[data-profile="' + kind + '"]')).html();
            return '<section class="print-document-card" data-print-panel="' + kind + '"><h5>' + labels[kind] + '</h5><div class="table-responsive"><table class="table"><thead><tr><th><lang class="lang_document">Document</lang></th><th><lang class="lang_printer">Printer</lang></th><th><lang class="lang_desktop_paper">Paper</lang></th><th><lang class="lang_method_title">Method</lang></th><th><lang class="lang_print_copies">Copies</lang></th><th></th></tr></thead><tbody>' + content + '</tbody></table></div>' +
                (kind === 'sales' ? '<button type="button" class="btn btn-outline-primary mb-3" data-print-add><lang class="lang_add_sales_printer">Add sales printer</lang></button><details><summary>Print methods & item languages</summary>' + modeDetails() + languageSettings() + '</details>' : '<p class="small text-muted">Uses the document’s PDF layout. The printer and paper are independent of sales receipts.</p>') + '</section>';
        }).join('');
        var docs = desktop() ? definitions() : [];
        host.html('<style>#document-print-settings .print-settings-layout{display:grid;grid-template-columns:190px minmax(0,1fr);gap:20px}#document-print-settings .print-settings-nav{display:flex;flex-direction:column;gap:6px}#document-print-settings .print-settings-nav button{text-align:left}#document-print-settings .print-settings-nav button.active{background:#e8f1ff;color:#075cbb;border-color:#c4d9f7}#document-print-settings .print-document-card{padding:20px;border:1px solid #dce3ed;border-radius:8px}#document-print-settings .print-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}#document-print-settings .print-panel-inactive{display:none}#document-print-settings .print-document-card table,#document-print-settings .print-document-card tbody{display:block;width:100%}#document-print-settings .print-document-card thead{display:none}#document-print-settings .print-document-card tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-bottom:18px}#document-print-settings .print-document-card th{display:none}#document-print-settings .print-document-card td{display:block;border:0;padding:0;min-width:0}#document-print-settings .print-document-card td::before{display:block;margin-bottom:7px}#document-print-settings td:nth-child(2)::before{content:"Printer"}#document-print-settings td:nth-child(3)::before{content:"Paper size"}#document-print-settings td:nth-child(4)::before{content:"Print method"}#document-print-settings td:nth-child(5)::before{content:"Copies"}#document-print-settings .print-settings-footer{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-top:20px}@media(max-width:700px){#document-print-settings .print-settings-layout{grid-template-columns:1fr}#document-print-settings .print-settings-nav{flex-direction:row;flex-wrap:wrap}#document-print-settings .print-fields,#document-print-settings .print-document-card tr{grid-template-columns:1fr}}</style>' +
            '<h4><lang class="lang_printing">Printing</lang></h4><p class="text-muted">' + (desktop() ? PosnicPro.i18n.t('lang_printer_and_paper_choices_are_saved_for_th', 'Printer and paper choices are saved for this shop on this computer.') : PosnicPro.i18n.t('lang_choose_printers_in_your_browser_print_dial', 'Choose printers in your browser print dialog.')) + '</p><div class="print-settings-layout"><nav class="print-settings-nav" aria-label="Document print settings" data-t-aria-label="lang_document_print_settings">' +
            groups.map(function (id) { return '<button class="btn btn-light" type="button" id="print-tab-' + id + '" data-print-tab="' + id + '">' + labels[id] + '</button>'; }).join('') +
            docs.map(function (d) { return '<button class="btn btn-light" type="button" id="print-tab-' + esc(d.id.replace(/[^a-z0-9-]/g, '-')) + '" data-print-tab="' + esc(d.id) + '">' + esc(d.label) + '</button>'; }).join('') +
            '</nav><div>' + pages + docs.map(documentForm).join('') + '<div class="print-settings-footer"><button type="button" class="btn btn-primary" data-print-save><lang class="lang_save_print_settings">Save print settings</lang></button><button type="button" class="btn btn-outline-primary" data-print-refresh><lang class="lang_print_refresh_printers">Refresh printers</lang></button><span role="status" data-print-status></span></div></div></div>');
        features(featureState);
        if (!host.find('[data-print-tab]').filter(function () { return $(this).attr('data-print-tab') === activeProfile && !$(this).prop('hidden'); }).length) activeProfile = 'sales';
        selectPanel(activeProfile);
    }
    function collect() {
        var next = { sales: [], invoice: state.invoice, quotation: state.quotation, documents: Object.assign({}, state.documents || {}), itemLanguages: { receipt: $('#print-item-receipt').val() || '', kot: $('#print-item-kot').val() || '', bilingual: $('#print-item-bilingual').prop('checked') === true } };
        $('#document-print-settings [data-profile]').each(function () {
            var el = $(this), kind = el.attr('data-profile');
            if (el.prop('hidden')) return;
            var copies = Number(el.find('[data-setting="copies"]').val());
            if (!Number.isInteger(copies) || copies < 1 || copies > 20) throw new Error(PosnicPro.i18n.t('lang_print_valid_copies', 'Choose between 1 and 20 copies.'));
            var name = el.find('[data-setting="printer"]').val() || (kind === 'sales' ? 'default' : '');
            var paper = el.find('[data-setting="paper"]').val();
            if (kind === 'sales') next.sales.push({ name: name, pageSize: paper, copies: copies, ...(el.find('[data-setting="mode"]').val() && el.find('[data-setting="mode"]').val() !== 'exact' ? { printMode: el.find('[data-setting="mode"]').val() } : {}) });
            else next[kind] = { printerName: name, paperSize: paper, copies: copies, ...(el.find('[data-setting="output"]').val() === 'save-pdf' ? {method:'save-pdf'} : {}) };
        });
        $('#document-print-settings [data-doc-profile]').each(function () {
            var el = $(this); if (!(state.documents && state.documents[el.attr('data-doc-profile')]) && el.attr('data-doc-profile') !== activeProfile && !el.data('edited')) return; var val = function (key) { return el.find('[data-doc-setting="' + key + '"]').val(); };
            next.documents[el.attr('data-doc-profile')] = { printerName: val('printerName') || '', paperSize: val('paperSize'), method: val('method'), copies: Number(val('copies')), landscape: val('orientation') === 'landscape', scaling: val('scaling') };
            if (val('paperSize') === 'custom') Object.assign(next.documents[el.attr('data-doc-profile')], {widthMm:Number(val('widthMm')),heightMm:Number(val('heightMm'))});
        });
        return next;
    }
    async function save() {
        var host = $('#document-print-settings'), button = host.find('[data-print-save]');
        button.prop('disabled', true);
        try {
            var next = collect(), api = window.electronAPI && window.electronAPI.printer;
            if (desktop()) {
                if (!api || !api.saveDocumentSettings) throw new Error(PosnicPro.i18n.t('lang_print_update_desktop', 'Update the desktop app to save these printer settings.'));
                var result = await api.saveDocumentSettings(next);
                if (!result || !result.success) throw new Error(result && result.error || PosnicPro.i18n.t('lang_print_save_failed', 'Could not save print settings.'));
                next = result.settings;
            }
            mirror(next);
            host.find('[data-print-status]').text(PosnicPro.i18n.t('lang_print_settings_saved', 'Print settings saved.'));
            return true;
        } catch (error) { host.find('[data-print-status]').text(error.message); return false; }
        finally { button.prop('disabled', false); }
    }
    async function mount(data) {
        features(data);
        var host = $('#document-print-settings');
        if (!host.length) return;
        try {
            await ready();
            var api = window.electronAPI && window.electronAPI.printer;
            queues = api && api.list ? await api.list() : [];
            queues = Array.isArray(queues) ? queues : [];
            render();
        } catch (_) { state = fromLocal(); queues = []; render(); host.find('[data-print-status]').text(PosnicPro.i18n.t('lang_print_load_failed', 'Could not read printers. Refresh to try again.')); }
        host.off('.documentPrint').on('click.documentPrint', '[data-print-save]', save)
            .on('click.documentPrint', '[data-print-tab]', function () { selectPanel($(this).attr('data-print-tab')); })
            .on('click.documentPrint', '[data-document-test]', async function () {
                var id = $(this).attr('data-document-test');
                try {
                    if (!window.PosnicDocumentPreview) throw Error('Document preview is unavailable.');
                    var draft = collect().documents[id];
                    function word(key, fallback) { return esc(PosnicPro.i18n.t(key, fallback)); }
                    var sample = /:order-invoice$/.test(id) ?
                        '<article class="invoice" style="width:72mm;margin:0 auto;font:16px Arial"><h2>' + word('lang_invoice_print_test', 'Invoice print test') + '</h2>' +
                        '<div class="match"><b>' + word('lang_order', 'Order') + ' #0123456789</b><br><b class="waybill">' + word('lang_reference_title', 'Reference') + ' #0123456789</b></div><hr>' +
                        '<div class="invoice-line"><strong>' + word('lang_product_name_2', 'Product name') + ' · 100 g · ' + word('lang_variant', 'Variant') + ' 0123456789</strong></div>' +
                        '<p>' + word('lang_qty_title', 'Qty') + ' 1</p><div class="invoice-total" style="text-align:right">' + word('lang_total_title', 'Total') + ' 123.45</div><hr>' +
                        '<div style="display:flex;justify-content:space-between"><b>' + word('lang_left', 'Left') + '</b><b>' + word('lang_right', 'Right') + '</b></div></article>' :
                        '<h2><lang class="lang_posnic_print_test">POSNIC PRINT TEST</lang></h2><p><lang class="lang_sample_document_not_a_sale">Sample document - not a sale.</lang></p><p>Full product name · Quantity 1</p><p>Reference ending <b>7890</b></p>';
                    // Test one copy using the form values without changing live print routing.
                    var target = Object.assign({}, draft, { copies: 1 });
                    window.PosnicDocumentPreview.show({ title: 'Print test · ' + id,
                        html: sample + orderSlipStyle(id, target.paperSize),
                        onPrint: function (savePdf) { return printDocument(id, sample, savePdf, target); } });
                } catch (error) { host.find('[data-print-status]').text(error.message); }
            })
            .on('click.documentPrint', '[data-print-test]', async function () {
                var button = $(this), row = button.closest('[data-profile]');
                button.prop('disabled', true);
                try {
                    if (row.attr('data-profile') !== 'sales') {
                        var kind = row.attr('data-profile'), profile = { printerName: row.find('[data-setting="printer"]').val() || '', paperSize: row.find('[data-setting="paper"]').val(), copies: Number(row.find('[data-setting="copies"]').val()), method: row.find('[data-setting="output"]').val() || 'pdf' };
                        if (!Number.isInteger(profile.copies) || profile.copies < 1 || profile.copies > 20) throw Error('Choose between 1 and 20 copies.');
                        var sheetHtml = '<h2>POSNIC · ' + esc(kind === 'invoice' ? PosnicPro.i18n.t('lang_invoice_3', 'Invoice') : PosnicPro.i18n.t('lang_quotation_2', 'Quotation')) + ' print test</h2><p><lang class="lang_sample_document_not_a_sale">Sample document - not a sale.</lang></p><table style="width:100%;border-collapse:collapse"><tr><th><lang class="lang_product">Product</lang></th><th><lang class="lang_qty_title">Qty</lang></th><th><lang class="lang_amount_title">Amount</lang></th></tr><tr><td>Sample product · full variant name</td><td>1</td><td>100.00</td></tr></table><hr><p><lang class="lang_total_100_00">Total: 100.00</lang></p><p><lang class="lang_reference_ending_7890">Reference ending 7890</lang></p>';
                        window.PosnicDocumentPreview.show({title:kind === 'invoice' ? PosnicPro.i18n.t('lang_invoice_print_test', 'Invoice print test') : PosnicPro.i18n.t('lang_quotation_print_test', 'Quotation print test'),html:sheetHtml,onPrint:function(savePdf){
                            return window.electronAPI.printer.print(sheetHtml,{printerName:profile.printerName,pageSize:profile.paperSize,copies:profile.copies,outputMethod:savePdf?'save-pdf':profile.method,strictPrinter:true,printBackground:true});
                        }});
                        return;
                    }
                    var target = { name: row.find('[data-setting="printer"]').val(), pageSize: row.find('[data-setting="paper"]').val(), copies: 1, printMode: row.find('[data-setting="mode"]').val() };
                    var format = target.pageSize.replace('mm', '');
                    var sample = Object.assign({}, featureState, { sales_id: 'PRINT-TEST', branch_name: 'Print test', items: [{ item_name: 'Sample item', item_quantity: 2, item_price: 249.75, total_amount: 499.5 }], items_subtotal: 499.5, items_total: 500, round_off: 0.5, payment_mode: 'Cash' });
                    if (!sample.receipt_designs) sample.receipt_designs = PosnicPro.receiptDesigner.defaults(featureState);
                    var sampleHtml = PosnicPro.receiptDesigner.render(sample, format, false);
                    if (!window.PosnicDocumentPreview) throw Error('Document preview is unavailable.');
                    window.PosnicDocumentPreview.show({title:PosnicPro.i18n.t('lang_receipt_print_test', 'Receipt print test'),html:sampleHtml,onPrint:function(savePdf){
                        return PosnicPro.receiptDesigner.print(sampleHtml,format,{target:Object.assign({},target,savePdf?{printMode:'save-pdf'}:{}),sample:true});
                    }});
                } catch (error) { host.find('[data-print-status]').text(error.message); }
                finally { button.prop('disabled', false); }
            })
            .on('change.documentPrint', 'select,input', function () { $(this).closest('[data-doc-profile]').data('edited',true); host.find('[data-print-status]').text(PosnicPro.i18n.t('lang_rd_unsaved_changes', 'Unsaved changes')); })
            .on('change.documentPrint', '[data-doc-setting="paperSize"]', function () { $(this).closest('[data-doc-profile]').find('[data-custom-paper]').prop('hidden',this.value !== 'custom'); })
            .on('click.documentPrint', '[data-print-refresh]', async function () {
                try { state = collect(); var api = window.electronAPI && window.electronAPI.printer; queues = api && api.list ? await api.list() : []; render(); }
                catch (error) { host.find('[data-print-status]').text(error.message); }
            })
            .on('click.documentPrint', '[data-print-add]', function () {
                try { state = collect(); if (state.sales.length >= 10) return; state.sales.push({ name: 'default', pageSize: '80mm', copies: 1 }); render(); }
                catch (error) { host.find('[data-print-status]').text(error.message); }
            })
            .on('click.documentPrint', '[data-print-remove]', function () { $(this).closest('tr').remove(); });
    }
    function configureExtensions(list) {
        extensionProfiles = [];
        (list || []).filter(function (v) { return v.enabled !== false && v.installed !== false; }).forEach(function (extension) {
            (extension.printProfiles || []).forEach(function (p) { extensionProfiles.push(Object.assign({}, p, { id: extension.id + ':' + p.id, extensionName: extension.displayName })); });
        });
        if (state && $('#document-print-settings [data-profile]').length) { state = collect(); render(); }
    }
    function resolveDocument(value) {
        var id = value.printProfileId || (value.printExtensionId && value.printPurpose ? value.printExtensionId + ':' + value.printPurpose : '');
        return desktop() && definitions().some(function (d) { return d.id === id; }) ? id : null;
    }
    // Reflow the provider's fixed 72 mm order slip before either the driver
    // or the thermal rasterizer measures it. Keep a millimetre of clear
    // space on each side of the head, including right-aligned amounts.
    function orderSlipStyle(id, paper) {
        if (!/:order-invoice$/.test(id)) return '';
        var width = paper === '58mm' ? 48 : paper === '80mm' ? 72 : paper === '80mm-512' ? 64 : 0;
        if (!width) return '';
        return '<style>.invoice{width:' + width + 'mm!important;max-width:100%!important;' +
            'box-sizing:border-box!important;padding-inline:1mm!important;overflow-wrap:anywhere!important}' +
            '.invoice .amount,.invoice .invoice-total{font-variant-numeric:tabular-nums;word-break:normal}' +
            (width <= 64 ? '.invoice{font-size:14px}.invoice h1,.invoice h2,.invoice .match,.invoice .waybill,' +
                '.invoice .invoice-line strong,.invoice .invoice-total{font-size:16px}.invoice .invoice-quantity{font-size:20px}' : '') +
            '</style>';
    }
    function documentPreview(id, html) {
        return html + orderSlipStyle(id, documentValue(id).paperSize);
    }
    async function printDocument(id, html, savePdf, testTarget) {
        var def = definitions().find(function (d) { return d.id === id; });
        if (!def) throw Error('This document is no longer available. Reopen Print settings.');
        var value = testTarget || documentValue(id), api = window.electronAPI && window.electronAPI.printer;
        var method = savePdf ? 'save-pdf' : value.method;
        if (!def.methods.includes(method)) throw Error('This print method is not supported for this document.');
        if (!Number.isInteger(value.copies) || value.copies < 1 || value.copies > 20) throw Error('Choose between 1 and 20 copies.');
        if (method !== 'save-pdf') {
            var printers = await api.list();
            if (!value.printerName || !printers.some(function (p) { return p.name === value.printerName; })) throw Error('Choose an available printer in Settings → Print. No job was sent.');
        }
        var sizes = { a4:[210000,297000],a5:[148000,210000],letter:[215900,279400],'100x150':[100000,150000],'102x152':[102000,152000],'80mm-512':[64000,1000000],'80mm':[80000,1000000],'58mm':[58000,1000000] }, size = sizes[value.paperSize];
        if (value.paperSize === 'custom' && Number.isFinite(value.widthMm) && value.widthMm >= 15 && value.widthMm <= 300 && Number.isFinite(value.heightMm) && value.heightMm >= 15 && value.heightMm <= 1000) size = [Math.round(value.widthMm*1000),Math.round(value.heightMm*1000)];
        if (!size) throw Error('Choose a paper size in Print settings.');
        var narrow = value.paperSize === '80mm-512', paper = narrow ? '80mm' : value.paperSize;
        if (method === 'exact' && !['58mm','80mm'].includes(paper)) throw Error('Thermal image printing requires receipt roll paper.');
        var policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'";
        var document = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + policy + '"></head><body>' + html + orderSlipStyle(id, value.paperSize) + '<style>@page{size:' + size[0]/1000 + 'mm ' + size[1]/1000 + 'mm;margin:0}html,body{margin:0;padding:0}</style></body></html>';
        return api.print(document, { printerName: value.printerName, copies: value.copies, ...(narrow ? {rollDots:512} : {}), pageSize: /mm$/.test(paper) ? paper : {width:size[0],height:size[1]}, outputMethod:method, thermalRaster:method==='exact', fitReceipt:/mm$/.test(paper), fitLabelWidth:value.scaling==='shrink', landscape:value.landscape, strictPrinter:true, exactPageSize:true, silent:true, printBackground:true });
    }
    PosnicPro.printSettings = { ready: ready, get: get, mount: mount, features: features, save: save,
        configureExtensions: configureExtensions, resolveDocument: resolveDocument, documentPreview: documentPreview, printDocument: printDocument,
        documentProfile: function (id) { var data = state || fromLocal(); return data.documents && data.documents[id] ? documentValue(id) : null; },
        saleFormat: function () { var value = get('sales')[0].pageSize; return ['58mm', '80mm', '112mm'].indexOf(value) !== -1 ? value.replace('mm', '') : value; } };
}());
