/* Printer destinations belong to this computer. Document layouts belong to
   the shop. Keep the existing receipt preferences shared with Hardware Manager. */
(function () {
    'use strict';
    var state, featureState = {}, queues = [], loading, extensionProfiles = [], activeProfile = 'sales';
    var documentPapers = { a4: 'A4', a5: 'A5', letter: 'US Letter', '100x150': '100 × 150 mm', '102x152': '102 × 152 mm (4 × 6 in)', '80mm': '80 mm roll', '80mm-512': '80 mm roll · narrow print (512 dots)', '58mm': '58 mm roll', custom: 'Custom size' };
    function definitions() { return [{ id: 'report', label: PosnicPro.i18n.t('lang_report_title', 'Reports'), paperSize: 'a4', methods: ['pdf','save-pdf'] }, {id:'product-label',label:PosnicPro.i18n.t('lang_product_labels', 'Product labels'),paperSize:'custom',methods:['html','pdf','save-pdf']}].concat(extensionProfiles); }
    // Only persisted destinations may be used by live receipts and documents.
    // Rebuilding the form must not publish a draft to get() or printDocument().
    var formState, edited = false, revision = 0, discovery = 0;
    function markEdited() {
        edited = true;
        revision++;
        $('#document-print-settings [data-print-status]').text(PosnicPro.i18n.t('lang_rd_unsaved_changes', 'Unsaved changes'));
    }
    function documentValue(id, model = state || fromLocal()) {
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
        return Object.assign({ printerName: '', paperSize: def ? def.paperSize : 'a4', method: def ? def.methods[0] : 'html', copies: 1, landscape: false, scaling: 'shrink', ...(id === 'product-label' ? {widthMm:50,heightMm:30} : {}) }, legacy, model.documents?.[id]);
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
    // TSP100 queues can interpret ESC/POS raster bytes as ordinary text.
    // Leave the method unset until the actual system default is resolved.
    function receiptMode(name, explicit) {
        if (explicit) return explicit;
        var queue = queues.find(function (q) { return name === 'default' ? q.isDefault : q.name === name; });
        var model = [name, queue && queue.displayName, queue && queue.description, queue && queue.driver].join(' ');
        return /\bTSP[ -]?(100|143)(?!\d)/i.test(model) ? 'driver' : 'exact';
    }
    function fromLocal() {
        var documents = parse(PosnicPro.local.get('document_print_profiles'), {});
        var sales = parse(PosnicPro.local.get('receipt_printers'), []);
        if (!Array.isArray(sales) || !sales.length) sales = [{ name: PosnicPro.local.get('receipt_printer') || 'default', printMode: PosnicPro.local.get('receipt_printer') ? undefined : 'driver', pageSize: PosnicPro.local.get('print_width') || '80mm', copies: 1 }];
        sales = sales.map(function (v) { return { name: String(v.name || 'default'), pageSize: String(v.pageSize || '80mm'), printMode: v.printMode, receiptLayout: v.receiptLayout, receiptOutput:v.receiptOutput, copies: Math.min(20, Math.max(1, parseInt(v.copies, 10) || 1)) }; });
        if (!desktop()) sales = [Object.assign({},sales[0],{name:'default',copies:1,printMode:'driver'})];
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
        if ((activeProfile==='invoice' && !enabled(featureState.invoices_enable)) ||
            (activeProfile==='quotation' && !enabled(featureState.quotes_enable))) selectPanel('sales');
        $('#document-print-settings [data-print-tab="invoice"]').prop('hidden', !enabled(featureState.invoices_enable));
        $('#document-print-settings [data-print-tab="quotation"]').prop('hidden', !enabled(featureState.quotes_enable));
        var picker=$('#document-print-settings [data-document-picker]').empty();
        $('#document-print-settings [data-print-tab]:not([hidden])').each(function(){
            picker.append($('<option>').val(this.dataset.printTab).text($(this).text()));
        });
        picker.val(activeProfile).trigger('change.select2');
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
        queues.forEach(function (q) { choices[q.name] = q.displayName && q.displayName !== q.name ? q.displayName + ' (' + q.name + ')' : q.name; });
        if (name && !choices[name]) choices[name] = name + ' (' + PosnicPro.i18n.t('lang_about_unavailable', 'Unavailable') + ')';
        var title = sale ? PosnicPro.i18n.t('lang_print_sales_receipts', 'Sales receipts') : kind === 'invoice' ? PosnicPro.i18n.t('lang_invoices_enable', 'Invoices') : PosnicPro.i18n.t('lang_print_quotations', 'Quotations');
        var format = String(value.pageSize || value.paperSize || '80mm').toLowerCase();
        if (['58', '80', '112'].indexOf(format) !== -1) format += 'mm';
        var sizes = Object.assign({}, sale ? papers : sheets);
        if (sale && !sizes[format]) sizes[format] = format;
        if (sale) {
            sizes = Object.assign({
                '44/44':'44 mm roll','50/50':'50 mm roll','57/57':'57 mm roll','58mm':papers['58mm'],
                '76/76':'76 mm roll','80mm':papers['80mm'],'80/80':'80 mm roll · full width',
                '100/100':'100 mm roll','112mm':papers['112mm'],'112/112':'112 mm roll · full width',
                '105/105/148':'A6',a5:'A5',a4:'A4',letter:'US Letter','215.9/215.9/355.6':'US Legal'
            },sizes,{custom:'Custom size'});
        }
        var output = !desktop() ? (sale ? '<select data-setting="mode" aria-label="Print method" data-t-aria-label="lang_print_method" class="form-control"><option value="driver">Browser print dialogue · PDF or printer</option></select>' : 'Browser print dialogue') : sale ? select({exact:PosnicPro.i18n.t('lang_print_route_thermal_image', 'Exact layout · thermal image (ESC/POS)'),fast:PosnicPro.i18n.t('lang_print_route_thermal_text', 'ESC/POS · fast text'),driver:PosnicPro.i18n.t('lang_print_route_system_html', 'System printer driver · HTML'),pdf:PosnicPro.i18n.t('lang_print_route_pdf_driver', 'PDF · printer driver'),'save-pdf':PosnicPro.i18n.t('lang_print_route_pdf_file', 'PDF · save to file')},receiptMode(name, value.printMode),'data-setting="mode" data-explicit="' + !!value.printMode + '" aria-label="Print method" data-t-aria-label="lang_print_method"') : select({pdf:PosnicPro.i18n.t('lang_print_route_pdf_driver', 'PDF · printer driver'),'save-pdf':PosnicPro.i18n.t('lang_print_route_pdf_file', 'PDF · save to file')}, value.method || 'pdf','data-setting="output" aria-label="Print method" data-t-aria-label="lang_print_method"');
        return '<tr data-profile="' + kind + '"><th scope="row">' + esc(title) + (sale && index ? ' ' + (index + 1) : '') + '</th><td>' +
            (desktop() ? select(choices, name, 'data-setting="printer" aria-label="' + esc(title + ' - ' + PosnicPro.i18n.t('lang_printer', 'Printer')) + '"') : '<div class="form-control" style="height:auto"><lang class="lang_choose_in_browser_print_dialogue">Choose in browser print dialogue</lang></div>') +
            '</td><td>' + select(sizes, sale && value.receiptLayout ? 'custom' : format, 'data-setting="paper" aria-label="' + esc(title + ' - ' + PosnicPro.i18n.t('lang_print_paper_size', 'Paper size')) + '"') +
            '</td><td>' + output + '</td><td><input class="form-control form-control-sm" type="number" min="1" max="20" data-setting="copies" value="' + value.copies + '" aria-label="' + esc(title + ' - ' + PosnicPro.i18n.t('lang_print_copies', 'Copies')) + '"' + (desktop() ? '' : ' disabled') + '></td><td>' +
            (desktop() || sale ? '<button type="button" class="btn btn-outline-primary" data-print-test>' + esc(PosnicPro.i18n.t('lang_print_preview_test', 'Preview & test')) + '</button>' : '') + (sale && index ? '<button type="button" class="btn btn-light btn-sm" data-print-remove aria-label="' + esc(PosnicPro.i18n.t('lang_print_remove_printer', 'Remove printer')) + '">×</button>' : '') + '</td>' + (sale ? layoutFields(value) : '') + '</tr>';
    }
    // Keep the saved design key independent of the physical page.
    function layoutFields(v) {
        var m = v.receiptLayout || {}, prefs = v.receiptOutput || {}, template = v.pageSize || '80mm';
        var dims = { '58mm':[58,48], '80mm':[80,72], '112mm':[112,104], a4:[210,210,297], a5:[148,148,210], letter:[215.9,215.9,279.4] }[template] || [80,72];
        function field(title, key, fallback, min, max) {
            var n = Number.isFinite(m[key]) && m[key] >= min ? m[key] : fallback;
            return '<label>' + title + '<input class="form-control" type="number" step="0.1" min="' + min + '" max="' + max + '" data-media="' + key + '" value="' + n + '"></label>';
        }
        return '<td style="grid-column:1/-1"><div class="small mb-2" data-receipt-info role="status"></div>' +
            '<div class="print-fields mb-2"><label>Colour mode' + select({default:'Printer default',mono:'Black & white',colour:'Colour'},prefs.colour || 'default','data-output="colour"') + '</label>' +
            '<label>Orientation' + select({ portrait:'Portrait',landscape:'Landscape'},m.landscape?'landscape':'portrait','data-media="orientation"') + '</label></div>' +
            '<div class="d-flex align-items-center flex-wrap mb-2" style="gap:8px"><small data-driver-summary></small>' +
            '<button type="button" class="btn btn-sm btn-outline-primary" data-read-queue><lang class="lang_driver_details">Driver details</lang></button></div>' +
            '<div role="status" style="overflow-wrap:anywhere" class="small my-2" data-driver-info></div>' +
            '<details data-receipt-advanced ' + (m.source?'open ':'') + 'data-search-aliases="orientation|margins|paper size|calibration|printer driver|custom roll">' +
            '<summary class="text-primary">Paper dimensions &amp; margins</summary>' +
            '<p class="small mt-2"><lang class="lang_measurements_are_in_mm_the_design_controls">Measurements are in mm. The design controls the receipt content.</lang></p>' +
            '<label class="w-100">Receipt design' + select(papers,template,'data-receipt-template') + '</label>' +
            '<div class="print-fields"><label>Output paper' + select({ design:'Match design',system:'System driver form',roll:'Custom roll · automatic length',sheet:'Fixed sheet or panel'},m.source || 'design','data-media="source"') + '</label>' +
            field('Paper width','width',dims[0],15,300) + field('Printable width','printable',dims[1],15,300) +
            field('Fixed height','height',dims[2] || 150,15,1000) +
            ['left','right','top','bottom'].map(function (k) {return field(k[0].toUpperCase()+k.slice(1)+' margin',k,0,0,250);}).join('') +
            '</div><small>For landscape choose a fixed sheet. System form uses the installed driver’s page size. Match its printable width manually.</small></details>' +
            '<details class="mt-2" data-output-panel><summary>More print settings</summary><div class="print-fields mt-2">' +
            '<label>Scale (%)<input class="form-control" data-output="scale" type="number" min="50" max="100" step="1" value="' + (Number.isInteger(prefs.scale)?prefs.scale:100) + '"></label>' +
            '<label>Print dialogue' + select({silent:'Print silently',ask:'Ask each time'},prefs.ask?'ask':'silent','data-output="dialog"') + '</label></div>' +
            '<label class="mt-2"><input type="checkbox" data-output="background" ' + (prefs.background===false?'':'checked') + '> Print background colours and images</label>' +
            '<small class="d-block">Ask each time opens the system dialogue for operator printing. Queued bills need silent printing. Check barcodes when shrinking or removing backgrounds.</small></details>' +
            '<button type="button" class="btn btn-sm btn-outline-primary mt-2" data-pin-queue><lang class="lang_use_this_printer_even_if_the_system_defaul">Use this printer even if the system default changes</lang></button><details class="mt-2"><summary>Printer diagnostics</summary><div class="small my-2" data-receipt-diagnostic></div>' +
            '<p class="small">Symbols or extra slips? Stop testing and check older jobs on both queues. Confirm the working driver and port. For blank output check paper, cover and preview. For slow output compare time to first mark and cut.</p></details></td>' +
            '<td class="receipt-live"><div><strong><lang class="lang_receipt_preview">Receipt preview</lang></strong><div class="receipt-stage"><small data-width-guide></small>' +
            '<div data-paper-sample><div data-sample-body><b data-sample-shop></b><br>Sample receipt<hr><div class="receipt-header"><span>1 × Brush</span><span>3.50</span></div><div class="receipt-header"><span>2 × Tape</span><span>4.00</span></div><div class="receipt-header"><span>1 × Gloves</span><span>5.00</span></div><hr><b class="receipt-header"><span><lang class="lang_total_title">Total</lang></span><span>12.50</span></b><div class="receipt-bars"></div>Thank you for shopping!</div></div>' +
            '<small data-cut-guide></small></div><small data-geometry></small><p class="small mt-2"><lang class="lang_use_preview_test_to_see_your_saved_design">Use Preview &amp; test to see your saved design.</lang></p></div></td>';
    }
    function designKey(row) {
        var paper = row.find('[data-setting="paper"]').val();
        return paper === 'custom' ? row.find('[data-receipt-template]').val() : paper;
    }
    function readOutput(row) {
        var mode = row.find('[data-setting="mode"]').val();
        if (!['driver','pdf','save-pdf'].includes(mode)) return {};
        var scale = Number(row.find('[data-output="scale"]').val());
        if (!Number.isInteger(scale) || scale < 50 || scale > 100) throw Error('Scale must be a whole number from 50 to 100%.');
        var colour = row.find('[data-output="colour"]').val() || 'default';
        var background = row.find('[data-output="background"]').prop('checked');
        var ask = desktop() && mode === 'driver' && row.find('[data-output="dialog"]').val() === 'ask';
        if (scale === 100 && colour === 'default' && background && !ask) return {};
        return {receiptOutput:{scale:scale,colour:colour,background:background,ask:ask}};
    }
    function readLayout(row) {
        function get(key) { return row.find('[data-media="' + key + '"]').val(); }
        var source = get('source'), mode = row.find('[data-setting="mode"]').val();
        if (!source || source === 'design') return {};
        if (mode === 'fast' || mode === 'exact') throw Error('Select a driver or PDF for custom paper.');
        if (source === 'system' && mode !== 'driver') throw Error('System paper requires the system printer driver.');
        var m = { source:source, landscape: source === 'sheet' && get('orientation') === 'landscape' };
        ['width','printable','height','left','right','top','bottom'].forEach(function (k) {
            var input = row.find('[data-media="' + k + '"]')[0];
            if (k === 'height' && source !== 'sheet') { m[k] = 0; return; }
            if (!input.value || !input.validity.valid) throw Error('Check the ' + k + ' measurement.');
            m[k] = Number(input.value);
        });
        if (m.printable > m.width || contentWidthMm(m) < 15 ||
            (source === 'sheet' && (m.landscape ? m.printable : m.height) - m.top - m.bottom < 15) || m.top + m.bottom > 250)
            throw Error('Check printable width and margins. Leave at least 15 mm of content.');
        return { receiptLayout:m };
    }
    // Match fitReceiptMedia: zoom changes the contents inside the document.
    // The available width is fixed by orientation, printable area and margins.
    function contentWidthMm(media) {
        return (media.landscape ? media.height : media.printable) - media.left - media.right;
    }
    function previewMedia(row, layout, output) {
        var dims = {'58mm':[58,48],'80mm':[80,72],'112mm':[112,104],a4:[210,210,297],a5:[148,148,210],letter:[215.9,215.9,279.4]}[designKey(row)] || [80,72];
        var m = layout || {width:dims[0],printable:dims[1],height:dims[2]||0,left:0,right:0,top:0,bottom:0};
        var w=m.landscape?m.height:m.width, h=m.landscape?m.width:m.height;
        var edge=(m.width-m.printable)/2, x=m.landscape?0:edge, y=m.landscape?edge:0;
        var factor=Math.min(3.65,294/w,h?340/h:4), scale=(output?.scale || 100)/100;
        var preview=row.find('.receipt-live').prop('hidden',false);
        preview.find('[data-width-guide]').text(w+' mm');
        // These are CSS dimensions, not measured content sizes. jQuery's width
        // and height hooks force layout even while printer settings are hidden.
        preview.find('[data-paper-sample]').each(function () {
            this.style.width = w * factor + 'px';
            this.style.height = h ? h * factor + 'px' : 'auto';
            this.style.padding = [m.top+y,m.right+x,m.bottom+y,m.left+x].map(function(n){return n*factor+'px';}).join(' ');
            this.style.fontSize = Math.max(5,3.5*factor*scale) + 'px';
        });
        var content=preview.find('[data-sample-body]').css({color:output?.colour==='colour'?'#0563ba':'#1d2834',
            background:output?.colour==='colour'&&output.background?'#eff7ff':'white'});
        preview.find('[data-cut-guide]').text(h ? (content[0].offsetHeight > (h-m.top-m.bottom-y*2)*factor ? 'Sample exceeds one page' : h+' mm · Page edge') :
            m.source==='system'?'Length set by driver':'Automatic length');
        preview.find('[data-sample-shop]').text(featureState.branch_name || 'POSNIC');
        var info=preview.find('[data-geometry]').empty();
        [['Paper size',w+' × '+(h || 'Auto')],['Content width',+contentWidthMm(m).toFixed(1)+' mm'],['Orientation',m.landscape?'Landscape':'Portrait'],['Copies per sale',row.find('[data-setting="copies"]').val()]].forEach(function(pair){
            info.append($('<div>').append($('<small>').text(pair[0]),$('<b>').text(pair[1])));
        });
    }
    function updateLayout(row) {
        var src = row.find('[data-media="source"]').val();
        if (!src) return;
        row.find('[data-media]').not('[data-media="source"]').prop('disabled',src === 'design');
        const paperField = row.find('[data-setting="paper"]');
        if (paperField.data('select2')) paperField.trigger('change.select2');
        var paper = paperField.val();
        var sheet = src === 'sheet' || (src === 'design' && !!sheets[paper]);
        row.find('[data-media="height"]').prop('disabled',src !== 'sheet').closest('label').prop('hidden',src !== 'sheet');
        row.find('[data-media="orientation"]').prop('disabled',!sheet);
        if (!sheet) row.find('[data-media="orientation"]').val('portrait');
        row.find('[data-receipt-template]').prop('disabled',src === 'design');
        var name = row.find('[data-setting="printer"]').val();
        var q = queues.find(function (v) { return name === 'default' ? v.isDefault : name === v.name; });
        row.find('[data-pin-queue]').prop('hidden',name !== 'default' || !q);
        var summary = row.find('[data-receipt-info]'), mode = row.find('[data-setting="mode"]').val();
        var queue = !desktop() ? 'Browser print dialogue' : q ? q.name : name === 'default' ? 'System default (resolve at print time)' : name;
        var raw = mode === 'fast' || mode === 'exact';
        var star = receiptMode(queue) === 'driver';
        row.find('[data-read-queue]').prop('hidden',mode==='save-pdf' || !q || !window.electronAPI?.printer?.describeQueue);
        row.find('[data-driver-info]').prop('hidden',mode==='save-pdf');
        var mono = mode !== 'save-pdf' && (star || q?.supportsColour === false);
        var colour = row.find('[data-output="colour"]');
        if (mono && colour.val() === 'colour') colour.val('default');
        colour.find('option[value="colour"]').prop('disabled',mono);
        row.find('[data-output]').prop('disabled',raw);
        row.find('[data-output="dialog"]').prop('disabled',mode !== 'driver');
        row.find('[data-output-panel]').prop('hidden',raw);
        row.find('[data-driver-summary]').text(!desktop() ? 'Choose the printer, driver, colour and copies in the browser print dialogue. Match the paper size there.' : raw ? 'Direct ESC/POS · monochrome. Select a driver for custom paper.' :
          (mode === 'save-pdf' ? 'File output' : (q?.driver || 'Uses the driver assigned to this printer')) +
          (mono ? ' · monochrome' : '') + (!sheet ? ' · Choose fixed size for landscape.' : ''));
        row.find('[data-receipt-diagnostic]').text([queue,q && q.description,q && q.driver,q && q.port,q && q.status ? 'OS status ' + q.status : 'Confirm queue status in the operating system'].filter(Boolean).join(' · '));
        try {
            var output = readOutput(row).receiptOutput;
            if (raw && !['58mm','80mm','112mm'].includes(paper)) throw Error('Direct printing requires 58, 80 or 112 mm thermal paper.');
            var m = readLayout(row).receiptLayout;
            var detail = m ? +contentWidthMm(m).toFixed(1) + ' mm content · ' +
              (src === 'roll' ? 'automatic length' : src === 'system' ? 'driver form' : m.landscape?'landscape':'portrait') : 'Design size';
            if (receiptMode(queue) === 'driver' && ['exact','fast'].includes(mode)) detail += ' · Check that the printer supports direct ESC/POS printing.';
            if (output) detail += ' · ' + output.scale + '%';
            if (output?.ask) detail += ' · Manual dialogue. Queued bills require silent printing.';
            if (star && m && (m.landscape ? m.height : m.printable)>72 && mode !== 'save-pdf') detail += ' · Check the printable width in the printer driver.';
            previewMedia(row,m,output);
            row.find('[data-roll-choice]').each(function(){ $(this).attr('aria-pressed',String(this.dataset.rollChoice===src)); });
            row.find('[data-custom-card]').prop('hidden',src==='design');
            var orientation=row.find('[data-media="orientation"]').closest('label');
            if (sheet && src==='design') row.find('[data-custom-card]').after(orientation);
            else if (row.find('[data-custom-card]').length) row.find('[data-custom-card] .print-fields').append(orientation);
            orientation.prop('hidden',!sheet);
            summary.removeClass('text-danger').text(queue + ' · ' + detail);
            var more=row.find('.advanced-body');
            if (more.length) more.append(summary);
            row.find('[data-receipt-advanced]').prop('hidden',src==='design');
            row.find('[data-custom-tip]').prop('hidden',src!=='design');
            row.find('[data-media="left"]').closest('details').prop('hidden',src==='design');
        } catch (e) { row.find('.receipt-setup').prepend(summary); row.find('.receipt-live').prop('hidden',true); summary.addClass('text-danger').text(e.message); }
    }
    function modeDetails() {
        if (!desktop()) return '';
        return '<div class="small border rounded p-3 mb-3" data-print-mode-details>' +
            '<p><strong>' + esc(PosnicPro.i18n.t('lang_print_mode_exact', 'Exact design')) + '</strong> - ' + esc(PosnicPro.i18n.t('lang_print_exact_route', 'Thermal paper: HTML layout rendered as an image, sent directly using ESC/POS. Preserves logos, QR codes, barcodes and alignment. No PDF conversion.')) + '</p>' +
            '<p><strong>' + esc(PosnicPro.i18n.t('lang_print_mode_fast', 'Fast receipt')) + '</strong> - ' + esc(PosnicPro.i18n.t('lang_print_fast_design_route', 'Thermal paper: uses receipt design font sizes and spacing. Short text receipts print directly from the till. Longer or complex receipts use Exact design automatically.')) + '</p>' +
            '<p><strong>' + esc(PosnicPro.i18n.t('lang_print_mode_driver', 'Windows driver (advanced)')) + '</strong> - ' + esc(PosnicPro.i18n.t('lang_print_system_driver_route', 'The installed printer driver prints the HTML layout with graphics. Size and speed depend on the driver. Check the queue before submitting another copy.')) + '</p>' +
            '<p class="mb-0 text-muted">' + esc(PosnicPro.i18n.t('lang_print_modes_scope', 'These modes apply to sales receipts. Sheet-size receipts use the driver path. Invoices and quotations print as PDF; shelf labels have their own printer settings. Compare sample prints on your printer before saving a mode.')) + '</p></div>';
    }
    function languageSettings() {
        var words = { '': PosnicPro.i18n.t('lang_item_original_language_print', 'Original item name') };
        (window.PosnicItemText ? window.PosnicItemText.languages : []).forEach(function (code) {
            try { words[code] = new Intl.DisplayNames([code], { type: 'language' }).of(code); } catch (_) { words[code] = code; }
        });
        var policy = formState.itemLanguages || {};
        return '<div class="form-row mb-2"><div class="col-sm-6"><label for="print-item-receipt">' + esc(PosnicPro.i18n.t('lang_item_receipt_language', 'Receipt item language')) + '</label>' + select(words, policy.receipt || '', 'id="print-item-receipt"') + '</div><div class="col-sm-6"><label for="print-item-kot">' + esc(PosnicPro.i18n.t('lang_item_kitchen_language', 'Kitchen item language')) + '</label>' + select(words, policy.kot || '', 'id="print-item-kot"') + '</div></div><label class="small"><input type="checkbox" id="print-item-bilingual"' + (policy.bilingual ? ' checked' : '') + '> ' + esc(PosnicPro.i18n.t('lang_item_bilingual_receipt', 'Also show original item names on receipts')) + '</label><p class="small text-muted">' + esc(PosnicPro.i18n.t('lang_item_print_language_help', 'Missing translations use the original name. Customer menu descriptions are never printed.')) + '</p>';
    }
    function cancelDetection(row) {
        row.removeData('lookup');
        row.find('[data-detection]').empty();
    }
    function applyMedia(row, result) {
        var paper=row.find('[data-setting="paper"],[data-purchase="paperSize"],[data-doc-profile="report"] [data-doc-setting="paperSize"]');
        if (!result.key || !paper.find('option').toArray().some(function(o){return o.value===result.key;})) return false;
        var sale=row.is('[data-profile="sales"]');
        var mode=row.find('[data-setting="mode"]');
        if (sale && mode.attr('data-explicit') !== 'true' && !['pdf','save-pdf'].includes(mode.val())) mode.val('driver').attr('data-explicit','true');
        var edited=row.data('paperEdited');
        paper.val(result.key).trigger('change');
        if(sale && result.width && Number(row.find('[data-media="printable"]').val())!==result.printable) {
            paper.val('custom').trigger('change');
            row.find('[data-media="printable"]').val(result.printable).trigger('change');
        }
        row.data('paperEdited',!!edited).data('autoCustom',paper.val()==='custom');
        var label=sale ? result.label : paper.find(':selected').text();
        row.find('[data-detection]').text(label+' selected. Check the preview before saving.');
        return true;
    }
    function suggestMedia(row, info, manual) {
        var catalog=window.PosnicPrinterCatalog;
        if (!catalog) return;
        var result=catalog.detect(info), note=row.find('[data-detection]').empty();
        var paper=row.find('[data-setting="paper"],[data-purchase="paperSize"],[data-doc-profile="report"] [data-doc-setting="paperSize"]');
        var rolls=row.is('[data-profile="sales"],[data-print-panel="purchase"]');
        var protect=(paper.val()==='custom' && !row.data('autoCustom')) || row.data('paperEdited');
        var method=row.find('[data-setting="mode"]');
        if (method.attr('data-explicit')==='true' && ['fast','exact'].includes(method.val())) protect=true;
        if (result.key && !protect && applyMedia(row,result)) return;
        var detail='';
        if (!result.key && Number(info.paperWidthMm)>0 && Number(info.paperHeightMm)>0)
            detail=(info.driver || info.name || '')+' · '+Number(info.paperWidthMm)+' × '+Number(info.paperHeightMm)+' mm. ';
        if (/error|offline|unavailable/i.test(info.status || '')) detail=info.status+' · '+detail;
        if ((!rolls && !result.key) || (result.key && !paper.find('option').toArray().some(function(o){return o.value===result.key;}))) {
            note.text(detail+PosnicPro.i18n.t('lang_check_the_paper_size_for_this_document', 'Check the paper size for this document.')); return;
        }
        note.text(detail+(result.key ? 'Keep your paper settings or use ' :
            manual && !result.known ? PosnicPro.i18n.t('lang_print_route_unknown_roll', 'Model not listed. Choose a standard roll or enter a custom size.') :
            PosnicPro.i18n.t('lang_print_route_loaded_roll', 'Which roll is loaded? You can also choose a sheet under Paper size.')));
        (result.key?[result]:result.choices.map(function(w){return catalog.detect(info,w);})).forEach(function(option){
            $('<button type="button" class="btn btn-sm btn-outline-primary"></button>').text(result.key?option.label:option.width+' mm')
                .on('click',function(){applyMedia(row,option);}).appendTo(note);
        });
    }
    async function detectPrinter(row) {
        cancelDetection(row);
        var api=window.electronAPI?.printer, select=row.find('[data-setting="printer"],[data-purchase="printerName"],[data-doc-profile="report"] [data-doc-setting="printerName"]');
        var selected=select.val(), note=row.find('[data-detection]');
        if(!selected || !api || !window.PosnicPrinterCatalog) return;
        var token={pending:true};
        row.data('lookup',token);
        note.text(PosnicPro.i18n.t('lang_print_route_reading_queue', 'Reading printer settings…'));
        function current(){return row[0].isConnected && row.data('lookup')===token && select.val()===selected;}
        var device=queues.find(function(q){return selected==='default'?q.isDefault:q.name===selected;});
        var details;
        try {
            if(selected==='default' && api.getDefault){
                var resolved=await api.getDefault();
                device=queues.find(function(q){return q.name===(resolved?.name || resolved);});
            }
            if(!current()) return;
            if(!device){token.pending=false;note.text(PosnicPro.i18n.t('lang_refresh_printers_or_choose_a_paper_size', 'Refresh printers or choose a paper size.'));return;}
            if(api.describeQueue) details=await api.describeQueue(device.name);
        } catch (_) { /* Local queue metadata is still useful on other platforms. */ }
        if(!current()) return;
        token.pending=false;
        if(!device){note.text(PosnicPro.i18n.t('lang_choose_a_paper_size_manually', 'Choose a paper size manually.'));return;}
        if(details) Object.assign(device,{driver:details.driver, supportsColour:details.supportsColour});
        if(row.is('[data-profile="sales"]')) updateLayout(row);
        suggestMedia(row,Object.assign({},device,details));
    }
    function purchaseForm() {
        var v=formState.documents?.purchase || {}, printers={default:'System default'};
        queues.forEach(function(q){printers[q.name]=q.name;});
        if(v.printerName && !printers[v.printerName]) printers[v.printerName]=v.printerName+' (Unavailable)';
        var sizes={'':'Use current shop settings','58mm':'58 mm thermal','80mm':'80 mm thermal','112mm':'112 mm thermal',a4:'A4 sheet'};
        return `<section data-print-panel="purchase" class="purchase-grid">
            <div class="receipt-setup"><h5><lang class="lang_purchases_and_returns">Purchases and returns</lang></h5>
            <label>Paper size${select(sizes,v.paperSize || '','data-purchase="paperSize"')}</label>
            <p data-purchase-inherit>Select a paper size to set up purchases separately. Until then, your current print settings apply.</p>
            <div data-purchase-options>
            ${desktop()?`<div class="print-fields"><label>Printer${select(printers,v.printerName || 'default','data-purchase="printerName"')}</label>
            <label>Copies<input type="number" class="form-control" min="1" max="20" data-purchase="copies" value="${esc(v.copies || 1)}"></label></div>`:''}
            <h6><lang class="lang_what_to_print">What to print</lang></h6><p class="text-muted"><lang class="lang_items_quantities_and_totals_are_always_inc">Items, quantities and totals are always included.</lang></p>
            <label><input type="checkbox" data-purchase="supplierReference" ${v.supplierReference===false?'':'checked'}> Supplier invoice number when provided</label>
            <label><input type="checkbox" data-purchase="barcode" ${v.barcode===false?'':'checked'}> Barcode when enabled for the shop</label></div>
            <small><lang class="lang_applies_to_printed_purchases_and_purchase">Applies to printed purchases and purchase returns. Downloaded PDFs keep their own layout.</lang></small><div class="purchase-actions"></div></div>
            <div class="receipt-live"><div><strong><lang class="lang_purchase_preview">Purchase preview</lang></strong><div class="receipt-stage"><small data-purchase-guide></small>
            <div class="purchase-sample"><b><lang class="lang_sample_purchase">Sample purchase</lang></b><br>PO-0123<div data-supplier-example><lang class="lang_supplier_invoice_inv_42">Supplier invoice INV-42</lang></div><hr>
            <div class="receipt-header"><span>2 × Notebook</span><span>6.00</span></div><div class="receipt-header"><span>1 × Pen</span><span>1.00</span></div>
            <hr><b class="receipt-header"><span><lang class="lang_total_title">Total</lang></span><span>7.00</span></b><div data-barcode-example class="receipt-bars"></div></div></div>
            <p><lang class="lang_illustration_only_your_shop_template_deter">Illustration only. Your shop template determines the printed layout.</lang></p></div></div></section>`;
    }
    function purchaseDraft(host) {
        function control(k){return host.find('[data-purchase="'+k+'"]');}
        var size=control('paperSize').val();
        if(!size) return null;
        var copies=desktop()?Number(control('copies').val()):1;
        if(!Number.isInteger(copies)||copies<1||copies>20) throw Error('Purchases require 1 to 20 copies.');
        return {paperSize:size,printerName:control('printerName').val() || 'default',copies:copies,method:'html',
            supplierReference:control('supplierReference').prop('checked'),barcode:control('barcode').prop('checked')};
    }
    function sheetPreview(fields) {
        var size=fields.find('[data-setting="paper"]').val();
        var dimensions={a4:[210,297],a5:[148,210],letter:[215.9,279.4]}[size];
        if(!dimensions) return;
        var panel=fields.closest('[data-print-panel]');
        panel.find('[data-sheet-dimensions]').text(sheets[size]+' · '+dimensions.join(' × ')+' mm');
        panel.find('.sheet-sample').each(function () {
            this.style.width = dimensions[0] * 0.82 + 'px';
            this.style.aspectRatio = dimensions.join(' / ');
        });
    }
    function purchasePreview(host) {
        var size=host.find('[data-purchase="paperSize"]').val();
        host.find('[data-purchase-inherit]').prop('hidden',!!size);
        host.find('[data-purchase-options]').prop('hidden',!size);
        host.find('[data-purchase="copies"]').prop('disabled',!size);
        host.find('[data-purchase-guide]').text(size ? (size==='a4'?'A4 sheet':parseInt(size,10)+' mm roll'):'Shop settings');
        host.find('.purchase-sample').css('width',({'58mm':198,'80mm':268,'112mm':342,a4:360})[size] || 268);
        host.find('[data-supplier-example]').prop('hidden',!!size&&!host.find('[data-purchase="supplierReference"]').prop('checked'));
        host.find('[data-barcode-example]').prop('hidden',!!size&&!host.find('[data-purchase="barcode"]').prop('checked'));
    }
    function documentForm(def) {
        var methods = { html: 'HTML · printer driver', pdf: PosnicPro.i18n.t('lang_print_route_pdf_driver', 'PDF · printer driver'), 'save-pdf': PosnicPro.i18n.t('lang_print_route_pdf_file', 'PDF · save to file'), exact: PosnicPro.i18n.t('lang_print_route_thermal_image', 'Exact layout · thermal image (ESC/POS)') };
        var v = documentValue(def.id, formState), choices = { '': 'Choose a printer' }, choicesMethods = {};
        queues.forEach(function (p) { choices[p.name] = p.displayName || p.name; });
        if (v.printerName && !choices[v.printerName]) choices[v.printerName] = v.printerName + ' (Unavailable)';
        def.methods.forEach(function (m) { choicesMethods[m] = methods[m]; });
        var id = 'print-document-' + def.id.replace(/[^a-z0-9-]/g, '-');
        var roll = def.id === 'product-label' && desktop() && window.PosnicShelfLabels;
        function field(label, html, key) { return '<div><label for="' + id + '-' + key + '">' + esc(label) + '</label>' + html + '</div>'; }
        function attrs(key) { return 'id="' + id + '-' + key + '" data-doc-setting="' + key + '" data-search-aliases="' + esc(def.label + '|' + methods[v.method] + '|printer|paper|printing') + '"'; }
        return '<section class="print-document-card" data-print-panel="' + esc(def.id) + '" data-doc-profile="' + esc(def.id) + '"><h5>' + esc(def.label) + '</h5><p class="text-muted small">' + esc(def.extensionName || 'POSNIC') + '</p><div class="print-fields">' +
            field('Print method', select(choicesMethods, v.method, attrs('method')), 'method') +
            field('Printer', select(choices, v.printerName, attrs('printerName')), 'printerName') +
            field('Paper size', select(def.id === 'report' ? sheets : def.id === 'product-label' ? {custom:'Custom label size',a4:'A4 label sheet'} : documentPapers, v.paperSize, attrs('paperSize')), 'paperSize') +
            field('Copies', '<input class="form-control" type="number" min="1" max="20" value="' + v.copies + '" ' + attrs('copies') + '>', 'copies') + '</div>' +
            '<div class="print-fields mt-3" data-custom-paper' + (v.paperSize === 'custom' ? '' : ' hidden') + '>' + field('Width · mm','<input class="form-control" type="number" min="15" max="300" step="0.1" value="' + Number(v.widthMm || 100) + '" ' + attrs('widthMm') + '>','widthMm') + field('Height · mm','<input class="form-control" type="number" min="15" max="1000" step="0.1" value="' + Number(v.heightMm || 150) + '" ' + attrs('heightMm') + '>','heightMm') + '</div>' +
            (roll ? '<div class="print-fields mt-3" data-custom-paper' + (v.paperSize === 'custom' ? '' : ' hidden') + '>' + roll.placementFields('doc-roll-',false) + '</div>' : '') +
            '<details class="mt-3"><summary>Advanced settings</summary>' +
            (roll ? '<div data-custom-paper' + (v.paperSize === 'custom' ? '' : ' hidden') + '><div class="print-fields mt-3">' +
                roll.placementFields('doc-roll-',true) + '</div><small>Use the printable width, excluding the roll edges. Extra space increases the length of each label. For pre-cut rolls, calibrate the printer first.</small></div>' : '') +
            '<div class="print-fields mt-3">' +
            field('Orientation', select({ portrait: 'Portrait', landscape: 'Landscape' }, v.landscape ? 'landscape' : 'portrait', attrs('orientation')), 'orientation') +
            field('Scaling', select({ shrink: 'Shrink to fit · never enlarge', actual: 'Actual size (100%)' }, v.scaling, attrs('scaling')), 'scaling') +
            '</div><p class="small text-muted mt-3">An unavailable printer stops the job. It will never switch to another printer automatically. PDF output keeps the document layout.</p></details>' +
            '<button type="button" class="btn btn-outline-primary mt-3" data-document-test="' + esc(def.id) + '">Preview & test</button></section>';
    }
    // Defer widget setup until a field is shown. The dashboard also mounts
    // printer settings when the cashier is working on another page.
    var printChoices;
    function releaseChoices(scope) {
        scope.find('select[data-print-search]').each(function () {
            printChoices?.unobserve(this);
            const field = $(this).off('.printSearch');
            if (field.data('select2')) field.select2('destroy');
        });
    }
    function watchChoices(host) {
        if (!$.fn.select2) return;
        function attach(field) {
            if (!field.isConnected || $(field).data('select2')) return;
            const focused = document.activeElement === field;
            const input = $(field);
            const label = field.getAttribute('aria-label') || field.labels?.[0]?.firstChild?.textContent.trim() || '';
            input.select2({ width: '100%', minimumResultsForSearch: 0, dir: getComputedStyle(field).direction });
            const widget = input.data('select2');
            widget.$dropdown.addClass('print-choice-popup');
            const combo = widget.$container.find('[role="combobox"]');
            if (label) {
                combo.removeAttr('aria-labelledby').attr('aria-label', label);
                widget.$dropdown.find('input').attr('aria-label', label).attr('placeholder', PosnicPro.i18n.t('lang_search', 'Search'));
            }
            input.on('select2:open.printSearch', function () {
                widget.$dropdown.find('.select2-search__field').trigger('focus');
            });
            if (focused) combo.trigger('focus');
        }
        if (window.IntersectionObserver) {
            printChoices = new IntersectionObserver(function (entries, observer) {
                for (const entry of entries) {
                    if (!entry.isIntersecting || observer !== printChoices) continue;
                    observer.unobserve(entry.target);
                    attach(entry.target);
                }
            });
        }
        host.find('select').each(function () {
            if (this.multiple || this.hidden || $(this).data('select2')) return;
            if (this.options.length <= 10 && !this.matches('[data-setting="printer"],[data-purchase="printerName"],[data-doc-setting="printerName"],[data-document-picker]')) return;
            this.setAttribute('data-print-search', '');
            if (printChoices) printChoices.observe(this);
            else attach(this);
        });
    }
    function selectPanel(id) {
        activeProfile = id;
        $('#document-print-settings [data-document-picker]').val(id).trigger('change.select2');
        var host = $('#document-print-settings');
        var actions=host.find('.receipt-actions');
        var destination=['purchase','invoice','quotation'].includes(id) ? host.find('[data-print-panel="'+id+'"] .purchase-actions') :
            id==='sales' && actions.length===1 ? actions : host.find('.print-settings-footer');
        destination.prepend(host.find('[data-reset-print]'));
        destination.append(host.find('[data-print-save]'),host.find('[data-print-status]'));
        host.find('[data-print-panel]').each(function () { $(this).toggleClass('print-panel-inactive', $(this).attr('data-print-panel') !== id); });
        host.find('[data-print-tab]').each(function () { var yes = $(this).attr('data-print-tab') === id; $(this).attr('aria-pressed', String(yes)).toggleClass('active', yes); });
    }
    function render(model = state) {
        formState = model;
        discovery++;
        var host = $('#document-print-settings');
        printChoices?.disconnect();
        releaseChoices(host);
        // Keep existing receipt and invoice contracts; organize their controls by document.
        var rows = $('<tbody>').html(formState.sales.map(function (v, i) { return row('sales',v,i); }).join('') + row('invoice',formState.invoice) + row('quotation',formState.quotation)).children();
        var groups = ['sales','invoice','quotation'], labels = { sales: 'Sales receipts', purchase:'Purchases', invoice: 'Invoices', quotation: 'Quotations' };
        var pages = groups.map(function (kind) {
            var content = $('<tbody>').append(rows.filter('[data-profile="' + kind + '"]')).html();
            return '<section class="print-document-card" data-print-panel="' + kind + '"><h5>' + labels[kind] + '</h5><div class="table-responsive"><table class="table"><thead><tr><th><lang class="lang_document">Document</lang></th><th><lang class="lang_printer">Printer</lang></th><th><lang class="lang_desktop_paper">Paper</lang></th><th><lang class="lang_method_title">Method</lang></th><th><lang class="lang_print_copies">Copies</lang></th><th></th></tr></thead><tbody>' + content + '</tbody></table></div>' +
                (kind === 'sales' ? '<button type="button" class="btn btn-outline-primary mb-3" data-print-add><lang class="lang_add_sales_printer">Add sales printer</lang></button><details><summary>Print methods & item languages</summary>' + modeDetails() + languageSettings() + '</details>' : '<p class="small text-muted">Uses the document’s PDF layout. The printer and paper are independent of sales receipts.</p>') + '</section>';
        }).join('');
        var docs = desktop() ? definitions() : [];
        var mediaStyles = '<style>' +
            '#document-print-settings [data-print-panel="sales"]{container-type:inline-size}' +
            '#document-print-settings .receipt-live{grid-column:1/-1;align-self:start;min-width:0;overflow-wrap:anywhere}' +
            '#document-print-settings .receipt-live>div{padding:14px;border:1px solid #dbe4f0;background:#fff;border-radius:10px}' +
            '#document-print-settings .receipt-stage{display:grid;justify-items:center;gap:9px;padding:15px 8px;margin:12px 0;background:radial-gradient(#cfdded 1px,transparent 1px) 0 0/14px 14px,#f0f5fc;color:#175db7;border-radius:8px}' +
            '#document-print-settings [data-paper-sample]{box-sizing:border-box;max-width:100%;background:white;overflow:hidden;box-shadow:0 4px 12px #173f7920;font:12px/1.5 monospace;text-align:center}' +
            '#document-print-settings [data-sample-body]{border-inline:1px dashed #9dbde3;padding:10px 3px;overflow-wrap:anywhere}' +
            '#document-print-settings [data-sample-body] hr{margin:7px 0;border:0;border-top:1px dashed currentColor}' +
            '#document-print-settings [data-receipt-advanced][open]{padding:14px;border:1px solid #bdd8f9;border-radius:9px;background:#f5f9ff}' +
            '#document-print-settings summary{cursor:pointer;font-weight:500;padding:5px 0}' +
            '#document-print-settings .print-fields label{min-width:0}' +
            '@container (min-width:760px){#document-print-settings .print-document-card tr[data-profile="sales"]{grid-template-columns:minmax(0,1.5fr) minmax(0,1fr) 280px}' +
            '#document-print-settings tr[data-profile="sales"] td:nth-child(7){grid-column:1/3!important}' +
            '#document-print-settings tr[data-profile="sales"] .receipt-live{grid-column:3;grid-row:1/5}}' +
            '</style>';
        var behaviour = $('#receipt-print-behaviour').detach();
        host.html(mediaStyles+'<style>#document-print-settings .print-settings-layout{display:grid;grid-template-columns:190px minmax(0,1fr);gap:20px}#document-print-settings .print-settings-nav{display:flex;flex-direction:column;gap:6px}#document-print-settings .print-settings-nav button{text-align:left}#document-print-settings .print-settings-nav button.active{background:#e8f1ff;color:#075cbb;border-color:#c4d9f7}#document-print-settings .print-document-card{padding:20px;border:1px solid #dce3ed;border-radius:8px}#document-print-settings .print-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}#document-print-settings .print-panel-inactive{display:none}#document-print-settings .print-document-card table,#document-print-settings .print-document-card tbody{display:block;width:100%}#document-print-settings .print-document-card thead{display:none}#document-print-settings .print-document-card tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-bottom:18px}#document-print-settings .print-document-card th{display:none}#document-print-settings .print-document-card td{display:block;border:0;padding:0;min-width:0}#document-print-settings .print-document-card td::before{display:block;margin-bottom:7px}#document-print-settings td:nth-child(2)::before{content:"Printer"}#document-print-settings td:nth-child(3)::before{content:"Paper size"}#document-print-settings td:nth-child(4)::before{content:"Print method"}#document-print-settings td:nth-child(5)::before{content:"Copies"}#document-print-settings .print-settings-footer{display:flex;flex-wrap:wrap;gap:12px;align-items:center;margin-top:20px}@media(max-width:700px){#document-print-settings .print-settings-layout{grid-template-columns:1fr}#document-print-settings .print-settings-nav{flex-direction:row;flex-wrap:wrap}#document-print-settings .print-fields,#document-print-settings .print-document-card tr{grid-template-columns:1fr}}</style>' +
            '<h4><lang class="lang_printing">Printing</lang></h4><p class="text-muted">' + (desktop() ? PosnicPro.i18n.t('lang_printer_and_paper_choices_are_saved_for_th', 'Printer and paper choices are saved for this shop on this computer.') : PosnicPro.i18n.t('lang_choose_printers_in_your_browser_print_dial', 'Choose printers in your browser print dialog.')) + '</p><div class="print-settings-layout"><nav class="print-settings-nav" aria-label="Document print settings" data-t-aria-label="lang_document_print_settings">' +
            ['sales','purchase','invoice','quotation'].map(function (id) { return '<button class="btn btn-light" type="button" id="print-tab-' + id + '" data-print-tab="' + id + '">' + labels[id] + '</button>'; }).join('') +
            docs.map(function (d) { return '<button class="btn btn-light" type="button" id="print-tab-' + esc(d.id.replace(/[^a-z0-9-]/g, '-')) + '" data-print-tab="' + esc(d.id) + '">' + esc(d.label) + '</button>'; }).join('') +
            '</nav><div>' + pages + purchaseForm() + docs.map(documentForm).join('') + '<div class="print-settings-footer"><button type="button" class="btn btn-primary" data-print-save><lang class="lang_save_title">Save</lang></button><button type="button" class="btn btn-outline-primary" data-print-refresh><lang class="lang_print_refresh_printers">Refresh printers</lang></button><button type="button" class="btn btn-link" data-reset-print><lang class="lang_discard_edits">Discard edits</lang></button><span role="status" data-print-status></span></div></div></div>');
        if(desktop()){
            restoreRoll();
            host.find('[data-profile="invoice"],[data-profile="quotation"]').each(function(){
                $(this).find('[data-setting="paper"]').after('<small data-detection role="status"></small>');
            });
            host.find('[data-doc-profile="report"] [data-doc-setting="paperSize"]').after('<small data-detection role="status"></small>');
            var purchasePaper=host.find('[data-purchase="paperSize"]').closest('label');
            purchasePaper.before(host.find('[data-purchase="printerName"]').closest('label'));
            purchasePaper.after('<small data-detection role="status"></small>');
        }
        host.find('.print-settings-nav').prepend('<select data-document-picker class="form-control" aria-label="Document type" data-t-aria-label="lang_document_type"></select>');
        purchasePreview(host);
        ['invoice','quotation'].forEach(function(kind){
            var panel=host.find('[data-print-panel="'+kind+'"]');
            var original=panel.find('[data-profile]');
            var fields=$('<div class="receipt-setup"></div>').attr('data-profile',kind);
            fields.append($('<h5></h5>').text(labels[kind]));
            function move(key,title){
                var input=original.find('[data-setting="'+key+'"]').detach();
                fields.append($('<label></label>').text(title).append(input));
            }
            if(desktop()) move('printer','Printer');
            move('paper','Paper size');
            fields.append(original.find('[data-detection]'));
            if(desktop()){
                move('output','Print method');
                move('copies','Copies');
            }
            fields.append($('<small></small>').text(desktop()?'This PDF uses its own printer and paper settings.':'Choose the printer and copies in the browser print dialogue.'));
            fields.append($('<div class="purchase-actions"></div>').append(original.find('[data-print-test]')));
            var preview=$('<div class="receipt-live"><div><strong><lang class="lang_paper_preview">Paper preview</lang></strong><div class="receipt-stage"><small data-sheet-dimensions></small><div class="sheet-sample"><b></b><hr><span></span><span></span><span></span><hr><div><lang class="lang_total_title">Total</lang></div></div></div><p class="small"><lang class="lang_sample_page_proportions_for_the_selected_p">Sample page proportions for the selected PDF size.</lang></p></div></div>');
            preview.find('.sheet-sample b').text(kind==='invoice'?'Invoice':'Quotation');
            panel.removeClass('print-document-card').addClass('purchase-grid').empty().append(fields,preview);
            sheetPreview(fields);
        });
        features(featureState);
        if (!host.find('[data-print-tab]').filter(function () { return $(this).attr('data-print-tab') === activeProfile && !$(this).prop('hidden'); }).length) activeProfile = 'sales';
        host.find('[data-profile="sales"]').each(function (index) {
            var row=$(this);
            if (!index) {
                ['colour','scale','dialog','background'].forEach(function (key) {row.find('[data-output="'+key+'"]').attr('id','receipt-output-'+key);});
                row.find('[data-setting="paper"]').attr('id','receipt-paper');
                row.find('[data-media="orientation"]').attr('id','receipt-orientation');
                row.find('[data-read-queue]').attr('id','receipt-driver');
            }
            updateLayout(row);
        });
        host.find('[data-profile="sales"]').each(function () {
            var row=$(this), cell=row.find('[data-receipt-advanced]').parent();
            var setup=$('<div class="receipt-setup"></div>').appendTo(row);
            var controls=row.children('td').slice(0,5);
            var fields=$('<div class="receipt-main"></div>').appendTo(setup);
            $('<h5><lang class="lang_print_sales_receipts">Sales receipts</lang></h5>').prependTo(setup);
            ['Printer','Paper size','Print method','Copies'].forEach(function(title,i){
                var label=$('<label></label>').text(title).attr('data-receipt-field',i).appendTo(fields);
                label.append(controls.eq(i).contents());
            });
            if(desktop()){
                fields.after('<small data-detection role="status"></small>');
                var detect=$('<button type="button" class="btn btn-link btn-sm p-0" data-detect><lang class="lang_detect_paper">Detect paper</lang></button>');
                fields.find('[data-receipt-field="0"]').before(detect);
                if(!host.find('#receipt-detect').length) detect.attr('id','receipt-detect');
            }
            var tools=controls.eq(4).contents().detach();
            controls.remove();
            var details=cell.find('[data-receipt-advanced]');
            var custom=$('<section data-custom-card><div class="receipt-header"><b><lang class="lang_custom_size">Custom size</lang></b><small><lang class="lang_millimetres">Millimetres</lang></small></div><div class="receipt-switch"><button type="button" data-roll-choice="roll">Roll · Auto length</button><button type="button" data-roll-choice="sheet"><lang class="lang_fixed_size">Fixed size</lang></button></div><div class="print-fields"></div></section>').appendTo(setup);
            ['width','printable','height'].forEach(function(k){custom.find('.print-fields').append(row.find('[data-media="'+k+'"]').closest('label'));});
            custom.append(row.find('[data-media="orientation"]').closest('label'));
            custom.append('<small><lang class="lang_use_the_printable_width_shown_by_your_prin">Use the printable width shown by your printer driver.</lang></small>');
            var more=$('<details data-advanced><summary>Advanced settings</summary><div class="advanced-body"></div></details>').appendTo(setup).find('.advanced-body');
            more.append('<small data-custom-tip><lang class="lang_choose_custom_size_to_adjust_the_printable">Choose Custom size to adjust the printable area and margins.</lang></small>');
            var lookup=$('<details><summary>Find paper by printer model</summary><label>Printer model<input class="form-control" maxlength="100" data-model placeholder="Enter the model number" data-t-placeholder="lang_enter_the_model_number"></label><button class="btn btn-outline-primary btn-sm mt-2" type="button" data-find-model><lang class="lang_find_roll_sizes">Find roll sizes</lang></button><small class="d-block mt-2"><lang class="lang_local_lookup_only_check_the_roll_fitted_to">Local lookup only. Check the roll fitted to your printer.</lang></small><a href="https://github.com/Posnic/POS/issues/new?template=hardware_test.yml" target="_blank" rel="noopener noreferrer"><lang class="lang_suggest_a_printer_on_github">Suggest a printer on GitHub</lang></a><small class="d-block"><lang class="lang_public_form_leave_out_shop_customer_and_ne">Public form. Leave out shop, customer and network details.</lang></small></details>').appendTo(more);
            if(!host.find('#receipt-model').length) lookup.find('input').attr('id','receipt-model');
            if(!desktop()) lookup.find('button').after('<div data-detection role="status"></div>');
            var margins=$('<details><summary>Margins</summary><div class="print-fields"></div></details>').appendTo(more);
            ['left','right','top','bottom'].forEach(function(k){margins.find('.print-fields').append(row.find('[data-media="'+k+'"]').closest('label'));});
            details.children('summary').text(PosnicPro.i18n.t('lang_receipt_design_and_paper_source', 'Receipt design and paper source'));
            details.prop('open',false);
            var advanced=cell.find('[data-output-panel]');
            advanced.find('.print-fields').prepend(cell.find('[data-output="colour"]').closest('label'));
            if(!desktop()){
                row.find('[data-output="dialog"]').closest('label').remove();
                row.find('[data-media="source"] option[value="system"]').remove();
                cell.find('[data-receipt-diagnostic]').closest('details').remove();
                advanced.find('small').text(PosnicPro.i18n.t('lang_browser_and_printer_preferences_can_overri', 'Browser and printer preferences can override page settings.'));
                row.find('[data-setting="copies"]').attr('title', PosnicPro.i18n.t('lang_choose_copies_in_the_print_dialogue', 'Choose copies in the print dialogue'));
            }
            if (!desktop()) {
                fields.find('[data-receipt-field]').not('[data-receipt-field="1"]').prop('hidden',true);
                fields.addClass('browser-only');
            }
            if (row.is(host.find('[data-profile="sales"]').first())) {
                fields.after(behaviour);
                more.append(host.find('[data-print-panel="sales"] > details'));
                if (desktop()) more.append(host.find('[data-print-add]'),host.find('[data-print-refresh]'));
            }
            setup.append(cell.find('[data-receipt-info]'));
            more.prepend(cell.contents());
            more.find('[data-output-panel]>summary').text(PosnicPro.i18n.t('lang_colour_scale_and_output', 'Colour, scale and output'));
            var diagnostics=more.find('[data-receipt-diagnostic]').closest('details');
            if (diagnostics.length) {
                diagnostics.append(more.find('[data-read-queue]').parent(),more.find('[data-driver-info]'),more.find('[data-pin-queue]'));
                diagnostics.append(more.find('[data-print-refresh]'));
                more.append(diagnostics);
            }
            cell.remove();
            if (!desktop()) more.find('[data-driver-summary]').parent().remove();
            if ($('#print-design-tab').length && row.is(host.find('[data-profile="sales"]').first())) {
                var design=$('<button type="button" class="btn" data-edit-receipt><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M13 5H4v15h15v-9M10 14l1-4 8-8 3 3-8 8z"/></svg> <span></span></button>');
                design.find('span').text($('#print-design-tab').text().trim() || 'Receipt design');
                host.find('.print-settings-nav').append(design);
            }
            setup.append($('<div class="receipt-actions"></div>').append(tools));
            updateLayout(row);
        });
        if (host.closest('#core-tab-print').length) {
            host.children('h4').remove();
            host.children('p.text-muted').addClass('paper-location').appendTo(host.find('.receipt-main').first());
        }
        host.find('[data-print-add]').prop('hidden',!desktop());
        if (!desktop()) host.find('[data-print-refresh]').prop('hidden',true);
        host.append($('<style>').text(`#document-print-settings{container-type:inline-size;--ink:#162b47;--edge:#dbe3ef;color:var(--ink);font:15px/1.45 "Segoe UI",Arial,sans-serif;max-width:1200px;margin:auto}
#document-print-settings .print-settings-layout{display:block}
#core-tab-print:has(#print-printers.active [data-edit-receipt])>.print-settings-tabs{display:none}
#document-print-settings .print-settings-nav{flex-direction:row;align-items:center;gap:4px;white-space:nowrap;flex-wrap:wrap;margin-bottom:16px}
#document-print-settings .paper-location{grid-column:1/-1;grid-row:4;margin:-6px 0 0;font-size:13px;line-height:1.45;color:#506580!important}
#document-print-settings .receipt-main.browser-only .paper-location{grid-row:auto}
#document-print-settings .receipt-main.browser-only [data-receipt-field="1"]{grid-row:1}
#document-print-settings .form-control:not(:disabled){color:#162b47;background-color:white;border-color:#bdcce0}
#document-print-settings .form-control:focus{border-color:#136dea;box-shadow:0 0 0 3px #136dea21}
#document-print-settings .receipt-setup h5,#document-print-settings .print-document-card h5{margin:0;font-weight:650;font-size:19px;line-height:1.35;color:var(--ink)}
#document-print-settings .btn{line-height:1.45;font-size:14px;font-weight:600;border-radius:7px;letter-spacing:normal}
#document-print-settings .btn-primary{background:#0865d6;border-color:#0865d6;color:white}
#document-print-settings .btn-primary:hover{background:#004faa}
#document-print-settings .btn-outline-primary,#document-print-settings .btn-link{color:#095dc2}
#document-print-settings .btn-outline-primary{border-color:#a6c4eb;background:white}
#document-print-settings .btn-outline-primary:hover{background:#f0f6ff}
#document-print-settings .receipt-actions .btn,#document-print-settings .purchase-actions .btn{min-height:39px}
#document-print-settings .receipt-setup .wallet-box small{color:#506580!important;font-size:13px!important}
#document-print-settings .receipt-setup .wallet-box span{font-size:14px!important}
#document-print-settings .receipt-setup .wallet-box{display:flex;align-items:flex-start;gap:8px}
#document-print-settings .receipt-setup #printall{margin-top:3px}
#document-print-settings .receipt-setup .wallet-box label{margin:0}
#document-print-settings .receipt-setup [data-advanced]>summary{display:flex;align-items:center;justify-content:space-between;list-style:none;color:#145da9}
#document-print-settings [data-advanced]>summary::after{content:"";width:8px;height:8px;border-right:2px solid;border-bottom:2px solid;transform:rotate(45deg);margin-right:5px}
#document-print-settings [data-advanced][open]>summary::after{transform:rotate(225deg)}
#document-print-settings [data-advanced]>summary::-webkit-details-marker{display:none}
#document-print-settings .print-settings-nav button{border:1px solid transparent;background:transparent;color:#425a77;padding:8px 13px;font-size:14px}
#document-print-settings .print-settings-nav button.active{color:#0759b9;background:#eaf3ff;border-color:#cde1fc;font-weight:650}
#document-print-settings [data-print-panel="sales"]{border:0;padding:0}
#document-print-settings [data-print-panel="sales"]>h5{display:none}
#document-print-settings .print-document-card tr[data-profile="sales"]{display:grid;grid-template-columns:minmax(0,1.27fr) minmax(0,1fr);gap:22px;align-items:start}
#document-print-settings .print-document-card tr[data-profile="sales"]>th{display:none}
#document-print-settings .receipt-setup,#document-print-settings .receipt-live>div{display:grid;gap:14px;border:1px solid var(--edge);border-radius:13px;padding:22px;background:#fff;box-shadow:0 3px 8px #1d407006;min-width:0}
#document-print-settings .receipt-setup label{display:block;font-size:14px;font-weight:600;margin:0;min-width:0}
#document-print-settings .receipt-setup .form-control{width:100%;height:42px;font-size:15px;line-height:1.35;padding:9px 11px;border-radius:7px;margin-top:6px;border:1px solid #bfcee1;font-weight:400}
#document-print-settings .receipt-setup [hidden]{display:none!important}
#tax_discount_add:has(#core-tab-print.active) .card-footer:has(#settings_edit_reset){display:none}
#document-print-settings .print-document-card td:has(label [data-setting="paper"])::before{display:none}
#document-print-settings .print-document-card td label:has([data-setting="paper"]){width:100%}
#document-print-settings .purchase-grid:not(.print-panel-inactive){display:grid;grid-template-columns:minmax(0,1.27fr) minmax(0,1fr);gap:22px;align-items:start;margin-bottom:16px}
#document-print-settings .purchase-grid .receipt-live{grid-column:auto}
#document-print-settings .sheet-sample{background:white;padding:18px 14px;box-shadow:0 3px 12px #1d40701c;border-top:4px solid #2169ca;color:#203957;font-size:12px;max-width:100%}
#document-print-settings .sheet-sample div{text-align:right;font-weight:600}
#document-print-settings .sheet-sample span{display:block;height:5px;background:linear-gradient(to right,#c5d6e9 60%,transparent 60% 78%,#b9cde4 78%);margin:13px 0}
#document-print-settings .purchase-grid .text-muted{color:#506580!important}
#document-print-settings .receipt-setup [data-print-save]{min-width:78px}
#document-print-settings .receipt-setup .btn{font-size:14px!important}
#document-print-settings .receipt-setup .purchase-actions{gap:8px}
#document-print-settings [data-print-save]{order:1}
#document-print-settings [data-profile="invoice"] .purchase-actions,#document-print-settings [data-profile="quotation"] .purchase-actions{justify-content:flex-end}
#document-print-settings .purchase-actions [data-reset-print]{margin-right:auto;padding-left:0}
#document-print-settings .purchase-sample{font:13px/1.6 monospace;background:white;max-width:100%;margin:12px auto;padding:20px;text-align:center;box-shadow:0 3px 12px #1231}
#document-print-settings [data-purchase-options] h6{margin:18px 0 6px}
#document-print-settings [data-purchase-options] label{margin-bottom:12px}
#document-print-settings .receipt-live>div{gap:12px}
#document-print-settings .receipt-live .receipt-stage{color:#335785}
#document-print-settings .receipt-live .receipt-stage small{font-size:12px}
#document-print-settings .receipt-live .receipt-stage [data-paper-sample]{color:#162b47}
#document-print-settings .receipt-live>div>p.small{margin-top:0!important;font-size:13px}
#document-print-settings .print-document-card .table-responsive{overflow:visible}
#document-print-settings .print-document-card .table{margin:0}
#document-print-settings .print-document-card .table tr[data-profile="sales"]{gap:18px}
#document-print-settings .receipt-setup,#document-print-settings .receipt-live{min-width:0}
@container(max-width:695px){#document-print-settings .purchase-grid:not(.print-panel-inactive){grid-template-columns:minmax(0,1fr)}}
#document-print-settings .receipt-main.browser-only{grid-template-columns:1fr}
#document-print-settings .browser-only [data-receipt-field="1"]{grid-row:auto}
#document-print-settings .advanced-body{display:grid;gap:14px;margin-top:14px;min-width:0}
#document-print-settings .advanced-body details{padding:10px 0}
#document-print-settings [data-advanced]>summary{color:#075cbb;padding:8px 0}
#document-print-settings #receipt-print-behaviour .wallet-box{padding:0;border:none;background:transparent!important}
#document-print-settings #receipt-print-behaviour label{display:inline-block}
#document-print-settings #receipt-print-behaviour:empty{display:none}
#document-print-settings #receipt-print-behaviour .form-group{margin-bottom:0}
#document-print-settings .print-settings-footer{justify-content:flex-end;border-top:1px solid var(--edge);padding:16px 0;margin:0}
#document-print-settings .print-settings-footer:not(:has([data-print-save])){display:none}
#document-print-settings [data-print-status]{order:-2;margin-right:auto}
#document-print-settings .receipt-actions [data-print-status]{order:2;flex-basis:100%;font-size:14px}
#document-print-settings [data-print-status]:empty{display:none}
#document-print-settings .receipt-actions{justify-content:flex-end}
#document-print-settings .purchase-actions{display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;border-top:1px solid var(--edge);padding-top:14px}
#document-print-settings .purchase-actions [data-print-status]{order:2;flex-basis:100%;font-size:14px}
#document-print-settings .receipt-actions [data-reset-print]{margin-right:auto;padding-left:0}
#document-print-settings [data-reset-print]{order:-1}
#document-print-settings .receipt-main{position:relative}
#document-print-settings [data-detect]{position:absolute;right:0;top:-4px;font-size:13px}
#document-print-settings [data-detection]:empty{display:none}
#document-print-settings [data-detection]:not(:empty){display:flex;flex-wrap:wrap;align-items:center;gap:8px;color:#365273;font-size:14px;margin:6px 0}
#document-print-settings .receipt-main{display:grid;grid-template-columns:minmax(0,1fr) 100px;gap:16px}
#document-print-settings [data-receipt-field="0"]{grid-column:1/-1}
#document-print-settings [data-receipt-field="1"]{grid-column:1/-1;grid-row:3}
#document-print-settings .receipt-setup details{border-top:1px solid var(--edge);padding-top:8px}
#document-print-settings .receipt-setup summary{font-weight:600}
#document-print-settings [data-custom-card]{border:1px solid #b7d7ff;background:#f5f9ff;border-radius:10px;padding:16px}
#document-print-settings [data-custom-card]:not([hidden]){display:grid;gap:14px}
#document-print-settings .receipt-switch{display:flex;gap:4px;border-radius:8px;background:#e4edfa;padding:4px}
#document-print-settings .receipt-switch button{border:0;background:transparent;flex:1;padding:8px;color:#455d79;font-size:14px;font-weight:600;border-radius:7px}
#document-print-settings .receipt-switch button[aria-pressed="true"]{background:white;color:#0667d8;box-shadow:0 1px 4px #193e7326}
#document-print-settings .print-document-card tr .receipt-live{grid-column:2;grid-row:1;position:sticky;top:12px}
#document-print-settings .receipt-live>div{padding:0;overflow:hidden}
#document-print-settings .print-document-card td.receipt-live::before{display:none;content:none}
#document-print-settings [data-document-picker]{display:none}
#document-print-settings .print-settings-nav button:hover{background:#f0f6ff;color:#074f9e}
#document-print-settings .print-settings-nav [data-edit-receipt]{margin-left:auto;color:#0759b9;border-color:var(--edge);display:inline-flex;align-items:center;gap:7px}
#document-print-settings .print-settings-nav button[hidden]{display:none!important}
#document-print-settings .receipt-setup .receipt-actions{border-top:1px solid #dbe3ef;padding-top:14px}
#document-print-settings .receipt-live>div>strong{font-size:19px;padding:18px 20px 0}
#document-print-settings .receipt-live>div>strong:after{content:"●  Live preview";color:#06755c;float:right;font-size:13px;line-height:27px}
#document-print-settings .receipt-stage{border-radius:0;margin:0;padding:12px;min-height:280px;grid-template-columns:minmax(0,1fr);align-content:center}
#document-print-settings .receipt-header,#document-print-settings .receipt-actions{display:flex;justify-content:space-between;gap:12px;align-items:center;flex-wrap:wrap}
#document-print-settings [data-print-search]+.select2-container{min-width:0;max-width:100%;display:block}
#document-print-settings [data-print-search]+.select2-container .select2-selection--single{height:42px;display:flex;align-items:center;border-radius:7px;border-color:var(--theme-border-color,currentColor)}
#document-print-settings [data-print-search]+.select2-container .select2-selection__arrow{display:none}
#document-print-settings [data-print-search]+.select2-container .select2-selection__rendered{min-width:0;flex:1}
#document-print-settings [data-print-search]+.select2-container .select2-selection--single::after{content:"";flex:none;width:8px;height:8px;border:solid currentColor;border-width:0 2px 2px 0;transform:rotate(45deg);margin-block-end:4px;margin-inline-end:15px}
#document-print-settings [data-print-search]+.select2-container--open .select2-selection--single::after{transform:rotate(225deg);margin-block:4px 0}
.print-choice-popup .select2-results__option--highlighted{box-shadow:inset 4px 0 currentColor;font-weight:600}
.print-choice-popup[dir=rtl] .select2-results__option--highlighted,[dir=rtl] .print-choice-popup .select2-results__option--highlighted{box-shadow:inset -4px 0 currentColor}
@media(pointer:coarse){.print-choice-popup .select2-results__option{min-height:44px}}
#document-print-settings [data-print-search]+.select2-container .select2-selection--single:focus-visible{outline:2px solid var(--theme-primary-color,currentColor);outline-offset:2px}
#document-print-settings .print-settings-nav [data-document-picker]+.select2-container{display:none}
#document-print-settings .receipt-live [data-geometry]{display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;padding:0 19px;font-size:15px}
#document-print-settings .receipt-live [data-geometry] small{display:block;color:#536985;font-size:13px}
#document-print-settings .receipt-live p{padding:0 19px 16px;margin:0;color:#536985}
#document-print-settings [data-sample-body]{padding:14px 6px}
#document-print-settings [data-sample-body] .receipt-header{flex-wrap:nowrap;text-align:left}
#document-print-settings .receipt-bars{width:72%;margin:12px auto 5px;height:25px;background:repeating-linear-gradient(90deg,#172331 0 2px,transparent 2px 4px,#172331 4px 5px,transparent 5px 7px,#172331 7px 11px,transparent 11px 13px)}
#document-print-settings .receipt-setup .mb-2:empty,#document-print-settings [data-driver-info]:empty,#document-print-settings .receipt-setup .print-fields:empty{display:none}
@container(max-width:695px){
#document-print-settings .print-settings-nav [data-print-tab]{display:none}
#document-print-settings .print-settings-nav [data-document-picker]+.select2-container{display:block;flex:1}
#document-print-settings .print-settings-nav [data-document-picker]{display:block;flex:1;min-width:0;width:100%;height:40px;border-radius:7px;font-weight:600;font-size:14px}
#document-print-settings .print-settings-nav [data-edit-receipt]{padding:7px;font-size:13px!important}
#document-print-settings .print-document-card tr[data-profile="sales"]>.receipt-setup{grid-row:1}
#document-print-settings .print-document-card tr[data-profile="sales"]{grid-template-columns:minmax(0,1fr)}#document-print-settings .print-document-card tr .receipt-live{grid-row:auto;grid-column:1;position:static}}
@container(max-width:880px){
#document-print-settings .receipt-setup{gap:12px;padding:16px}
#document-print-settings .print-settings-nav button{padding:7px 9px}
#document-print-settings .receipt-actions{gap:6px}
#document-print-settings .receipt-actions .btn,#document-print-settings .purchase-actions .btn{font-size:13px!important;padding:7px 9px}
#document-print-settings .receipt-actions [data-reset-print]{padding-left:0}
#document-print-settings .receipt-live>div>strong{font-size:16px;padding:14px 14px 0}
#document-print-settings .receipt-live>div>strong:after{font-size:12px}
#document-print-settings .receipt-setup .form-control{font-size:14px}
}
@container(max-width:540px){#document-print-settings .receipt-setup{padding:12px}#document-print-settings .receipt-main{grid-template-columns:minmax(0,1fr)}#document-print-settings [data-receipt-field="1"],#document-print-settings .paper-location{grid-row:auto}
#document-print-settings .receipt-setup .print-fields{grid-template-columns:1fr}
#document-print-settings .print-settings-nav [data-edit-receipt]{margin-left:0}
#document-print-settings .receipt-actions [data-reset-print]{margin-right:0}
#document-print-settings .receipt-actions{justify-content:space-between}}
@container(max-width:360px){
#document-print-settings .print-settings-nav [data-edit-receipt] svg{display:none}
#document-print-settings .receipt-actions,#document-print-settings .receipt-setup .purchase-actions{display:grid;grid-template-columns:minmax(0,1fr) auto}
#document-print-settings .receipt-setup [data-reset-print]{grid-column:1/-1;justify-self:start;padding:0;min-height:26px}
#document-print-settings [data-print-status]{grid-column:1/-1}
#document-print-settings .receipt-setup [data-print-save]{min-width:66px}
}`));
        watchChoices(host);
        selectPanel(host.find('[data-print-tab]').filter(function(){return this.dataset.printTab===activeProfile && !this.hidden;}).length ? activeProfile : 'sales');
    }
    function collect() {
        var next = { sales: [], invoice: formState.invoice, quotation: formState.quotation, documents: Object.assign({}, formState.documents || {}), itemLanguages: { receipt: $('#print-item-receipt').val() || '', kot: $('#print-item-kot').val() || '', bilingual: $('#print-item-bilingual').prop('checked') === true } };
        var purchase=purchaseDraft($('#document-print-settings'));
        if(purchase) next.documents.purchase=purchase;
        else delete next.documents.purchase;
        $('#document-print-settings [data-profile]').each(function () {
            var el = $(this), kind = el.attr('data-profile');
            if (el.prop('hidden')) return;
            if(!desktop() && kind!=='sales'){
                next[kind]=Object.assign({},formState[kind],{paperSize:el.find('[data-setting="paper"]').val()});
                return;
            }
            var copies = Number(el.find('[data-setting="copies"]').val());
            if (!Number.isInteger(copies) || copies < 1 || copies > 20) throw new Error(PosnicPro.i18n.t('lang_print_valid_copies', 'Choose between 1 and 20 copies.'));
            var name = el.find('[data-setting="printer"]').val() || (kind === 'sales' ? 'default' : '');
            var paper = el.find('[data-setting="paper"]').val();
            if (kind === 'sales') {
                var mode = el.find('[data-setting="mode"]');
                var explicit = mode.attr('data-explicit') === 'true' || (mode.val() && mode.val() !== receiptMode(name));
                next.sales.push({ name: name, pageSize: designKey(el), copies: copies, ...readLayout(el), ...readOutput(el), ...(explicit || mode.val() === 'driver' ? { printMode: mode.val() } : {}) });
            }
            else next[kind] = { printerName: name, paperSize: paper, copies: copies, ...(el.find('[data-setting="output"]').val() === 'save-pdf' ? {method:'save-pdf'} : {}) };
        });
        $('#document-print-settings [data-doc-profile]').each(function () {
            var el = $(this); if (!formState.documents?.[el.attr('data-doc-profile')] && el.attr('data-doc-profile') !== activeProfile && !el.data('edited')) return; var val = function (key) { return el.find('[data-doc-setting="' + key + '"]').val(); };
            next.documents[el.attr('data-doc-profile')] = { printerName: val('printerName') || '', paperSize: val('paperSize'), method: val('method'), copies: Number(val('copies')), landscape: val('orientation') === 'landscape', scaling: val('scaling') };
            if (val('paperSize') === 'custom') Object.assign(next.documents[el.attr('data-doc-profile')], {widthMm:Number(val('widthMm')),heightMm:Number(val('heightMm'))});
        });
        return next;
    }
    function restoreRoll() {
        if ($('#doc-roll-rotation').length) window.PosnicShelfLabels.restorePlacement('doc-roll-', $('#print-document-product-label-printerName').val());
    }
    function rollDraft(profile) {
        if (!profile || profile.paperSize !== 'custom' || !$('#doc-roll-rotation').length) return;
        var labels = window.PosnicShelfLabels, prefs = labels.readPlacement('doc-roll-');
        return {prefs:prefs, layout:labels.rollPlacement(profile.widthMm, profile.heightMm, profile.printerName, false, prefs)};
    }
    let saving = false;
    async function save() {
        if (saving) return false;
        var host = $('#document-print-settings'), button = host.find('[data-print-save]');
        if (host.find('[data-profile],[data-print-panel="purchase"],[data-doc-profile="report"]').toArray().some(el=>$(el).data('lookup')?.pending)) {
            host.find('[data-print-status]').text(PosnicPro.i18n.t('lang_reading_the_printer_wait_for_the_size_or_c', 'Reading the printer. Wait for the size or choose it manually before saving.'));
            return false;
        }
        // The shared Auto Print flow may already own the disabled save button.
        const submitted = revision, wasDisabled = button.prop('disabled');
        const discard = host.find('[data-reset-print]');
        saving = true;
        discard.prop('disabled', true);
        button.prop('disabled', true);
        try {
            var next = collect(), api = window.electronAPI && window.electronAPI.printer;
            var label = next.documents['product-label'], placement = rollDraft(label);
            if (desktop()) {
                if (!api || !api.saveDocumentSettings) throw new Error(PosnicPro.i18n.t('lang_print_update_desktop', 'Update the desktop app to save these printer settings.'));
                var result = await api.saveDocumentSettings(next);
                if (!result || !result.success) throw new Error(result && result.error || PosnicPro.i18n.t('lang_print_save_failed', 'Could not save print settings.'));
                next = result.settings;
            }
            mirror(next);
            if (placement) window.PosnicShelfLabels.savePlacement(label.printerName, placement.prefs);
            formState = next;
            if (submitted !== revision) return true;
            edited = false;
            host.find('[data-profile],[data-print-panel="purchase"],[data-doc-profile="report"]').each(function(){
                $(this).removeData('autoCustom').removeData('paperEdited');
                cancelDetection($(this));
            });
            host.find('[data-print-status]').text(PosnicPro.i18n.t('lang_print_settings_saved', 'Print settings saved.'));
            return true;
        } catch (error) { host.find('[data-print-status]').text(error.message); return false; }
        finally {
            saving = false;
            discard.prop('disabled', false);
            button.prop('disabled', wasDisabled);
        }
    }
    let mountId = 0, formScope;
    function printerScope() {
        return JSON.stringify(['username', 'branch_id_set'].map(key => PosnicPro.local.get(key)));
    }
    async function mount(data, {preserveDraft = false} = {}) {
        features(data);
        var host = $('#document-print-settings');
        if (!host.length) return;
        const scope = printerScope(), request = ++mountId;
        if (formScope !== undefined && formScope !== scope) {
            printChoices?.disconnect();
            releaseChoices(host);
            host.empty();
            edited = false;
            revision++;
        }
        const stale = () => request !== mountId || scope !== printerScope() ||
            (preserveDraft && edited && formScope === scope && host.find('[data-profile]').length);
        if (stale()) return;
        discovery++;
        try {
            await ready();
            if (stale()) return;
            var api = window.electronAPI && window.electronAPI.printer;
            const found = api && api.list ? await api.list() : [];
            const devices = Array.isArray(found) ? found : [];
            if (api && api.getDefault && !devices.some(function (q) { return q.isDefault; })) {
                try {
                    var chosen = await api.getDefault();
                    devices.forEach(function (q) { q.isDefault = q.name === (chosen && chosen.name || chosen); });
                } catch (_) { /* Resolve again at dispatch. */ }
            }
            if (stale()) return;
            queues = devices;
            formScope = scope;
            edited = false;
            render();
        } catch (_) { if (stale()) return; formScope = scope; edited = false; state = fromLocal(); queues = []; render(); host.find('[data-print-status]').text(PosnicPro.i18n.t('lang_print_load_failed', 'Could not read printers. Refresh to try again.')); }
        host.off('.documentPrint').on('click.documentPrint', '[data-print-save]', function () {
            var editor=PosnicPro.receiptDesignerEditor;
            return editor?.behaviourChanged?.() ? editor.saveBehaviour() : save();
        })
            .on('change.documentPrint', '[data-profile="sales"] [data-setting="printer"]', function () {
                $(this).closest('[data-profile]').find('[data-driver-info]').empty();
                var mode = $(this).closest('[data-profile]').find('[data-setting="mode"]');
                if (mode.val() === 'exact' || mode.val() === 'fast' || mode.attr('data-explicit') !== 'true') {
                    mode.val('driver').attr('data-explicit', 'true');
                }
            })
            .on('change.documentPrint','[data-setting="printer"],[data-purchase="printerName"],[data-doc-profile="report"] [data-doc-setting="printerName"]',function(){
                var row=$(this).closest('[data-profile],[data-print-panel="purchase"],[data-doc-profile="report"]');
                if(row.is('[data-print-panel="purchase"]') && !row.find('[data-purchase="paperSize"]').val()) row.removeData('paperEdited');
                detectPrinter(row);
            })
            .on('click.documentPrint','[data-detect]',function(){detectPrinter($(this).closest('[data-profile]'));})
            .on('click.documentPrint','[data-find-model]',function(){
                var row=$(this).closest('[data-profile]'), name=row.find('[data-model]').val().trim();
                cancelDetection(row);
                if(!name){row.find('[data-detection]').text(PosnicPro.i18n.t('lang_enter_the_printer_model_first', 'Enter the printer model first.'));return;}
                suggestMedia(row,{name:name},true);
            })
            .on('input.documentPrint change.documentPrint','[data-setting="paper"],[data-purchase="paperSize"],[data-doc-profile="report"] [data-doc-setting="paperSize"],[data-media],[data-setting="mode"],[data-model],[data-output]',function(){
                var row=$(this).closest('[data-profile],[data-print-panel="purchase"],[data-doc-profile="report"]');
                cancelDetection(row);
                if($(this).is('[data-setting="paper"],[data-purchase="paperSize"],[data-doc-profile="report"] [data-doc-setting="paperSize"],[data-media]')) row.data('paperEdited',true);
            })
            .on('click.documentPrint','[data-read-queue]',async function () {
                var row = $(this).closest('[data-profile]'), panel = row.find('[data-driver-info]');
                var select = row.find('[data-setting="printer"]'), chosen = select.val();
                this.disabled = true;
                panel.text('Reading printer details…');
                try {
                    var fallback = chosen === 'default' ? await window.electronAPI.printer.getDefault() : null;
                    var name = chosen === 'default' ? fallback && (fallback.name || fallback) : chosen;
                    var info = await window.electronAPI.printer.describeQueue(name);
                    if (select.val() !== chosen) return;
                    var device = queues.find(function (item) { return item.name === name; });
                    if (device) {
                        Object.assign(device,{driver:info.driver,port:info.port,supportsColour:info.supportsColour});
                        updateLayout(row);
                    }
                    panel.text([info.jobs>0?'Review pending jobs before printing another copy.':'',name,info.driver,info.port,info.status,Number.isInteger(info.jobs) ? info.jobs + ' queued' : '',
                        info.form,info.orientation,info.printableMm ? info.printableMm + ' mm printable' : '',
                        info.forms?.length ? 'Available forms · ' + info.forms.join(', ') : 'Forms unavailable'].filter(Boolean).join(' · '));
                } catch (error) { if (select.val() === chosen) panel.text(error.message); }
                finally { this.disabled = false; }
            })
            .on('click.documentPrint','[data-pin-queue]',function () {
                var current = queues.find(function (q) { return q.isDefault; });
                if (current) $(this).closest('[data-profile]').find('[data-setting="printer"]').val(current.name).trigger('change');
            })
            .on('click.documentPrint','[data-reset-print]',function () { PosnicPro.receiptDesignerEditor?.resetBehaviour?.(); mount(featureState); })
            .on('change.documentPrint','[data-profile="sales"] [data-setting="paper"],[data-media="orientation"],[data-media="source"]',function () {
                var row = $(this).closest('[data-profile]'), paper = row.find('[data-setting="paper"]');
                var template = row.find('[data-receipt-template]'), source = row.find('[data-media="source"]');
                if (!source.length) return;
                var mode = row.find('[data-setting="mode"]');
                if (this === paper[0] && paper.val() !== 'custom') {
                    var key = paper.val();
                    if (key.includes('/')) {
                        var values=key.split('/');
                        template.val(values[2] ? 'a5' : Number(values[0])<=58 ? '58mm' : Number(values[0])<=80 ? '80mm' : '112mm');
                        paper.val('custom');
                        source.val(values[2] ? 'sheet' : 'roll');
                        ['width','printable','height','orientation'].forEach(function(k,i){
                            row.find('[data-media="'+k+'"]').val([values[0],values[1],values[2] || 150,'portrait'][i]);
                        });
                        if (['fast','exact'].includes(mode.val())) mode.val('driver').attr('data-explicit','true');
                        updateLayout(row);
                        return;
                    }
                    var dims = {'58mm':[58,48],'80mm':[80,72],'112mm':[112,104],a4:[210,210,297],a5:[148,148,210],letter:[215.9,215.9,279.4]}[key];
                    template.val(key);
                    source.val('design');
                    row.find('[data-media="orientation"]').val('portrait');
                    if (dims) {
                        row.find('[data-media="width"]').val(dims[0]);
                        row.find('[data-media="printable"]').val(dims[1]);
                        row.find('[data-media="height"]').val(dims[2] || 150);
                    }
                    if (sheets[key] && ['fast','exact'].includes(mode.val())) mode.val('driver').attr('data-explicit','true');
                } else if (this === source[0] && source.val()==='design') {
                    paper.val(template.val());
                } else {
                    if (source.val()==='design') source.val(sheets[template.val()]?'sheet':'roll');
                    paper.val('custom');
                    if (['fast','exact'].includes(mode.val()) || source.val()==='system') mode.val('driver').attr('data-explicit','true');
                    if (this === paper[0]) row.find('[data-receipt-advanced]').prop('open',false);
                }
                updateLayout(row);
            })
            .on('click.documentPrint','[data-roll-choice]',function(){
                var row=$(this).closest('[data-profile]');
                row.find('[data-media="source"]').val(this.dataset.rollChoice).trigger('change');
            })
            .on('change.documentPrint', '[data-setting="mode"]', function () {
                $(this).attr('data-explicit', 'true');
                var row=$(this).closest('[data-profile]'), paper=row.find('[data-setting="paper"]');
                if (['fast','exact'].includes(this.value) && !['58mm','80mm','112mm'].includes(paper.val())) {
                    var template=designKey(row);
                    paper.val(['58mm','80mm','112mm'].includes(template)?template:'80mm').trigger('change');
                }
                updateLayout(row);
            })
            .on('input.documentPrint change.documentPrint', '[data-profile="sales"] select,[data-profile="sales"] input', function () {
                updateLayout($(this).closest('[data-profile]'));
            })
            .on('change.documentPrint','[data-profile="invoice"] [data-setting="paper"],[data-profile="quotation"] [data-setting="paper"]',function(){
                sheetPreview($(this).closest('[data-profile]'));
            })
            .on('click.documentPrint','[data-edit-receipt]',function(){$('#print-design-tab').tab('show');})
            .on('change.documentPrint', '[data-purchase]',function(){purchasePreview(host);})
            .on('change.documentPrint','[data-document-picker]',function(){selectPanel(this.value);})
            .on('click.documentPrint', '[data-print-tab]', function () { selectPanel($(this).attr('data-print-tab')); })
            .on('change.documentPrint', '#print-document-product-label-printerName', restoreRoll)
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
                    if (id === 'product-label' && draft.paperSize === 'custom') {
                        sample = labelTestSample(draft.widthMm, draft.heightMm);
                    }
                    // Test one copy using the form values without changing live print routing.
                    var target = Object.assign({}, draft, { copies: 1 });
                    var placement = id === 'product-label' && rollDraft(draft);
                    if (placement) {
                        var roll = placement.layout;
                        sample = roll.wrap(sample);
                        target.widthMm = roll.width;
                        target.heightMm = roll.height;
                        if (roll.angle) target.landscape = false;
                    }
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
                    var target = { ...readLayout(row), ...readOutput(row), name: row.find('[data-setting="printer"]').val(), pageSize: designKey(row), copies: 1, printMode: row.find('[data-setting="mode"]').val() };
                    var format = target.pageSize.replace('mm', '');
                    var sample = Object.assign({}, featureState, { sales_id: 'PRINT-TEST', branch_name: 'Print test', items: [{ item_name: 'Sample item', item_quantity: 2, item_price: 249.75, total_amount: 499.5 }], items_subtotal: 499.5, items_total: 500, round_off: 0.5, payment_mode: 'Cash' });
                    if (!sample.receipt_designs) sample.receipt_designs = PosnicPro.receiptDesigner.defaults(featureState);
                    var sampleHtml = PosnicPro.receiptDesigner.render(sample, format, false);
                    if (!window.PosnicDocumentPreview) throw Error('Document preview is unavailable.');
                    var preview = sampleHtml, m = target.receiptLayout;
                    if (m) {
                        var w = m.landscape ? m.height : m.printable;
                        var h = m.landscape ? m.printable : m.height;
                        preview = '<p>One test copy · ' + w + ' mm × ' + (h ? h + ' mm' : m.source === 'system' ? 'driver form' : 'auto') +
                            ' · ' + (m.landscape ? 'landscape' : 'portrait') + '</p><div style="box-sizing:border-box;border:1px dashed #72849a;width:' +
                            w + 'mm;min-height:' + h + 'mm;padding:' + [m.top,m.right,m.bottom,m.left].join('mm ') + 'mm">' +
                            sampleHtml + '<style>.rd-document{width:100%!important;max-width:100%!important;box-sizing:border-box!important;margin:0!important}</style></div>';
                    }
                    if (target.receiptOutput) {
                        var out = target.receiptOutput;
                        preview += '<style>.rd-document{zoom:' + out.scale/100 + ';' + (out.colour==='mono'?'filter:grayscale(1);':'') + '}' +
                            (out.background?'':'.rd-document,.rd-document *{background:transparent!important;color:black!important}') + '</style>';
                    }
                    if (!desktop()) preview=browserLayout(sampleHtml,target);
                    window.PosnicDocumentPreview.show({title:PosnicPro.i18n.t('lang_receipt_print_test', 'Receipt print test'),html:preview,onPrint:function(savePdf){
                        var proof = Object.assign({},target,savePdf?{printMode:'save-pdf'}:{});
                        if (savePdf && proof.receiptOutput) proof.receiptOutput = Object.assign({},proof.receiptOutput,{ask:false});
                        if (savePdf && proof.receiptLayout && proof.receiptLayout.source === 'system') {
                            proof.receiptLayout = Object.assign({},proof.receiptLayout,{source:'roll'});
                        }
                        return PosnicPro.receiptDesigner.print(sampleHtml,format,{target:proof,sample:true});
                    }});
                } catch (error) { host.find('[data-print-status]').text(error.message); }
                finally { button.prop('disabled', false); }
            })
            .on('input.documentPrint change.documentPrint', 'select,input', function () { if($(this).is('[data-model],[data-document-picker]')) return; $(this).closest('[data-doc-profile]').data('edited',true); markEdited(); })
            .on('change.documentPrint', '[data-doc-setting="paperSize"]', function () { $(this).closest('[data-doc-profile]').find('[data-custom-paper]').prop('hidden',this.value !== 'custom'); })
            .on('click.documentPrint', '[data-print-refresh]', async function () {
                const request = ++discovery;
                try {
                    const api = window.electronAPI?.printer;
                    const devices = api?.list ? await api.list() : [];
                    if (request !== discovery || !this.isConnected) return;
                    const draft = collect();
                    queues = devices;
                    render(draft);
                    if (edited) markEdited();
                } catch (error) {
                    if (request === discovery) host.find('[data-print-status]').text(error.message);
                }
            })
            .on('click.documentPrint', '[data-print-add]', function () {
                try {
                    const draft = collect();
                    if (draft.sales.length >= 10) return;
                    draft.sales.push({ name: 'default', pageSize: '80mm', copies: 1, printMode:'driver' });
                    render(draft);
                    markEdited();
                }
                catch (error) { host.find('[data-print-status]').text(error.message); }
            })
            .on('click.documentPrint', '[data-print-remove]', function () { const row = $(this).closest('tr'); releaseChoices(row); row.remove(); selectPanel(activeProfile); markEdited(); });
    }
    function printSample(target) {
        var format = target.pageSize.replace('mm', '');
        var sample = Object.assign({}, featureState, { sales_id: 'PRINT-TEST', branch_name: 'Print test', items: [{ item_name: 'Sample item', item_quantity: 2, item_price: 249.75, total_amount: 499.5 }], items_subtotal: 499.5, items_total: 500, round_off: 0.5, payment_mode: 'Cash' });
        return PosnicPro.receiptDesigner.print(PosnicPro.receiptDesigner.render(sample, format, false), format, { target: target, sample: true });
    }
    function configureExtensions(list) {
        extensionProfiles = [];
        (list || []).filter(function (v) { return v.enabled !== false && v.installed !== false; }).forEach(function (extension) {
            (extension.printProfiles || []).forEach(function (p) { extensionProfiles.push(Object.assign({}, p, { id: extension.id + ':' + p.id, extensionName: extension.displayName })); });
        });
        if (state && $('#document-print-settings [data-profile]').length) { render(collect()); if (edited) markEdited(); }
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
    // The generic document test has headings and paragraphs that paginate on
    // small rolls. Leave a millimetre for Chromium's page rounding at each edge.
    function labelTestSample(width, height) {
        var w = Number(width), h = Number(height);
        if (!Number.isFinite(w) || !Number.isFinite(h) || w < 15 || h < 15 || w > 300 || h > 1000) {
            throw Error('Choose a paper size in Print settings.');
        }
        var font = Math.min(4, (w - 4) / 10, (h - 4) / 4);
        return '<div style="box-sizing:border-box;padding:1mm;width:' + w + 'mm;height:' + (h - 0.5) + 'mm">' +
            '<div style="height:100%;box-sizing:border-box;border:0.25mm solid;display:flex;flex-direction:column;' +
            'align-items:center;justify-content:center;font:' + font + 'mm/1.25 Arial,sans-serif;white-space:nowrap">' +
            '<b><lang class="lang_posnic_2">POSNIC</lang></b><span>' + w + ' × ' + h + ' mm</span><span>0123456789</span></div></div>';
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
        return api.print(document, { printerName: value.printerName, copies: value.copies, ...(narrow ? {rollDots:512} : {}), pageSize: /mm$/.test(paper) ? paper : {width:size[0],height:size[1]}, outputMethod:method, thermalRaster:method==='exact', fitReceipt:/mm$/.test(paper), productLabel:id==='product-label', fitLabelWidth:value.scaling==='shrink', landscape:value.landscape, strictPrinter:true, exactPageSize:true, silent:true, printBackground:true });
    }
    function browserLayout(html,target) {
        var m=target?.receiptLayout, out=target?.receiptOutput || {};
        var scale=Number.isInteger(out.scale)&&out.scale>=50&&out.scale<=100?out.scale:100;
        var css='.rd-document{zoom:'+scale/100+'!important;}';
        if(out.colour==='mono') css+='.rd-document,.rd-document *{color:black!important;border-color:black!important}.rd-document img{filter:grayscale(1)}';
        if(out.background===false) css+='.rd-document,.rd-document *{background:transparent!important}';
        if(m && ['roll','sheet'].includes(m.source) && [m.width,m.height,m.printable,m.left,m.top,m.right,m.bottom].every(function(n){return Number.isFinite(n)&&n>=0&&n<=1000;})){
            var w=m.landscape?m.height:m.width,h=m.landscape?m.width:m.height;
            var edge=(m.width-m.printable)/2, x=m.landscape?0:edge,y=m.landscape?edge:0;
            var inside=w-2*x-m.left-m.right;
            if(inside<15 || edge<0) throw Error('Invalid receipt size.');
            css+='@page{size:'+(h?w+'mm '+h+'mm':'auto')+';margin:'+ [m.top+y,m.right+x,m.bottom+y,m.left+x].join('mm ')+'mm;}'+
              'html,body{padding:0!important;margin:0!important;width:'+inside+'mm!important;min-height:0!important}.rd-document{width:'+inside+'mm!important;max-width:100%!important;box-sizing:border-box!important;margin:0!important}';
        }
        return html+'<style>'+css+'</style>';
    }
    PosnicPro.printSettings = { printSample: printSample, purchase:function(){return (state || fromLocal()).documents?.purchase || null;}, browserLayout:browserLayout, receiptMode: receiptMode, ready: ready, get: get, mount: mount, features: features, save: save,
        configureExtensions: configureExtensions, resolveDocument: resolveDocument, documentPreview: documentPreview, printDocument: printDocument,
        documentProfile: function (id) { var data = state || fromLocal(); return data.documents && data.documents[id] ? documentValue(id) : null; },
        saleFormat: function () { var value = get('sales')[0].pageSize; return ['58mm', '80mm', '112mm'].indexOf(value) !== -1 ? value.replace('mm', '') : value; } };
}());
