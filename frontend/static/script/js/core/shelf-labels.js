/* One label renderer for single-item, bulk, roll and A4 printing. */
(function (root, factory) {
    'use strict';
    var api = factory(root);
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.PosnicShelfLabels = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
    'use strict';
    function geometry(s) {
        ['width', 'height', 'margin', 'gap'].forEach(function (key) {
            if (!Number.isFinite(s[key]) || s[key] < 0) throw Error('Enter valid label dimensions.');
        });
        if (s.width < 15 || s.height < 15) throw Error('Labels must be at least 15 mm wide and high.');
        if (s.paper === 'roll') return { columns: 1, rows: 1, capacity: 1, start: 1, width: s.width, height: s.height };
        var columns = Math.floor((210 - 2 * s.margin + s.gap) / (s.width + s.gap));
        var rows = Math.floor((297 - 2 * s.margin + s.gap) / (s.height + s.gap));
        if (columns < 1 || rows < 1) throw Error('Labels do not fit on A4. Reduce size, margins or gaps.');
        var capacity = columns * rows;
        if (!Number.isInteger(s.start) || s.start < 1 || s.start > capacity) throw Error('Starting position must be between 1 and ' + capacity + '.');
        return { columns: columns, rows: rows, capacity: capacity, start: s.start, width: 210, height: 297 };
    }
    function count(entries) {
        return entries.reduce(function (n, entry) {
            if (!Number.isInteger(entry.copies) || entry.copies < 1 || entry.copies > 999) throw Error('Copies must be between 1 and 999.');
            return n + entry.copies;
        }, 0);
    }
    function slots(entries, layout, page, from, amount) {
        var total = count(entries), first = from == null ? 1 : from, limit = amount == null ? total : amount;
        if (!Number.isInteger(first) || first < 1 || first > total) throw Error('Choose a valid first label.');
        if (!Number.isInteger(limit) || limit < 1 || limit > 2000) throw Error('Print up to 2,000 labels per batch.');
        limit = Math.min(limit, total - first + 1);
        var pages = Math.ceil((layout.start - 1 + limit) / layout.capacity);
        if (!Number.isInteger(page) || page < 0 || page >= pages) throw Error('Choose a valid page.');
        var offsets = [], running = 0;
        entries.forEach(function (entry) { offsets.push(running); running += entry.copies; });
        var cells = [];
        for (var i = 0; i < layout.capacity; i++) {
            var position = page * layout.capacity + i - layout.start + 1;
            if (position < 0 || position >= limit) { cells.push(null); continue; }
            var index = first - 1 + position, owner = 0;
            while (owner + 1 < offsets.length && offsets[owner + 1] <= index) owner++;
            cells.push(entries[owner].item);
        }
        return { cells: cells, pages: pages, amount: limit, total: total };
    }
    function css(s, g, browserPrint) {
        // Keep the browser's selected media orientation. A forced portrait page swaps
        // wide stock dimensions and crops the right side of the barcode.
        return '@page{size:' + (s.paper === 'a4' ? 'A4' : browserPrint ? 'auto' : s.width + 'mm ' + s.height + 'mm') + ';margin:0}' +
            'html,body{margin:0;padding:0}*{box-sizing:border-box}.sl-sheet{width:' + g.width + 'mm;height:' + g.height + 'mm;' +
            'padding:' + (s.paper === 'a4' ? s.margin : 0) + 'mm;display:grid;grid-template-columns:repeat(' + g.columns + ',' + s.width + 'mm);' +
            'grid-template-rows:repeat(' + g.rows + ',' + s.height + 'mm);gap:' + (s.paper === 'a4' ? s.gap : 0) + 'mm;break-after:page;overflow:hidden}' +
            '.sl-sheet:last-child{break-after:auto}.sl-label{width:' + s.width + 'mm;height:' + s.height + 'mm;padding:1mm;overflow:hidden;' +
            'display:flex;flex-direction:column;justify-content:' + ((s.previewPaper || s.paper) === 'roll' ? 'flex-start' : 'center') + ';gap:1px;border:' + (s.guides ? '.15mm dashed #aaa' : 'none') + ';font-family:' + s.font + ';font-size:' + s.fontSize + 'px;text-align:' + s.align +
            ';font-weight:' + (s.fontOptions?.includes('bold') ? '700' : '400') + ';font-style:normal' +
            ';color:' + s.ink + ';background:' + s.background + ';print-color-adjust:exact;-webkit-print-color-adjust:exact}' +
            '.sl-label.sl-with-image{flex-direction:row;align-items:center;gap:2mm}.sl-label-content{display:flex;flex-direction:column;min-width:0;flex:1;max-height:100%;gap:1px}.sl-product-image{object-fit:contain;max-height:100%;flex-shrink:0}.sl-label p{margin:0;line-height:1.15;overflow-wrap:anywhere}.sl-name{font-weight:' + (s.nameBold === false ? 400 : 700) + ';font-size:' + (s.nameSize ?? s.fontSize * 1.35) + 'px}.sl-price{font-weight:' + (s.priceBold === false ? 400 : 700) + ';font-size:' + (s.priceSize ?? s.fontSize * 2.6) + 'px}.sl-barcode{display:block;flex-shrink:1;min-height:0;max-width:100%;max-height:45%;' +
            'margin-left:' + (s.align === 'left' ? '0' : 'auto') + ';margin-right:' + (s.align === 'right' ? '0' : 'auto') + '}.sl-foot{font-size:' + (s.footSize ?? s.fontSize * .75) + 'px;font-weight:' + (s.footBold ? 700 : 400) + ';font-style:normal}.sl-shop{font-size:' + (s.shopSize ?? s.fontSize * .75) + 'px;font-weight:' + (s.shopBold ? 700 : 400) + ';font-style:normal}';
    }
    function validateDesign(s) {
        if (!/^[a-zA-Z ,\-]+$/.test(s.font) || !['left', 'center', 'right'].includes(s.align) || !/^#[a-f\d]{6}$/i.test(s.background) || !/^#[a-f\d]{6}$/i.test(s.ink)) throw Error('Invalid label design.');
        ['name', 'price', 'shop', 'foot'].forEach(function (key) { if (s[key + 'Size'] !== undefined && (!Number.isFinite(s[key + 'Size']) || s[key + 'Size'] < 3 || s[key + 'Size'] > 96)) throw Error('Text sizes must be between 3 and 96 pixels.'); });
        if (!Number.isFinite(s.fontSize) || s.fontSize < 3 || s.fontSize > 36) throw Error('Choose a font size between 3 and 36.');
    }
    var defaultOrder = ['name', 'code', 'price', 'details', 'shop'];
    function labelOrder(value) {
        var order = Array.isArray(value) ? value.filter(function (key, index) { return defaultOrder.includes(key) && value.indexOf(key) === index; }) : [];
        return order.concat(defaultOrder.filter(function (key) { return !order.includes(key); }));
    }
    function setOrder(value) {
        labelOrder(value).forEach(function (key) { $('#sl-content-order').append($('#sl-content-order [data-label-part="' + key + '"]')); });
        $('#sl-content-order [data-move]').prop('disabled', false);
        $('#sl-content-order > :first-child [data-move="-1"],#sl-content-order > :last-child [data-move="1"]').prop('disabled', true);
    }
    function offerPrice(item, percent) {
        var digits = item.label_currency_digits ?? 2;
        var units = Number(item.label_price.toFixed(digits).replace('.', ''));
        if (!Number.isSafeInteger(units) || units <= 0) throw Error(item.name + ': ' + t('lang_sl_no_saving', 'Choose a larger discount or remove this item. The offer does not reduce its price.'));
        // Round the final price once, half up, in the item's smallest currency unit.
        var remaining = 10000 - Math.round(percent * 100);
        var now = Number((BigInt(units) * BigInt(remaining) + 5000n) / 10000n);
        if (now === units) throw Error(item.name + ': ' + t('lang_sl_no_saving', 'Choose a larger discount or remove this item. The offer does not reduce its price.'));
        function format(value) {
            var str = String(value).padStart(digits + 1, '0');
            return digits ? str.slice(0, -digits) + '.' + str.slice(-digits) : str;
        }
        return { price: format(now), saving: format(units - now) };
    }
    // Text can share a line. Machine-readable symbols always get a separate row.
    function fieldNames() {
        return {
            shop: t('lang_shop_name', 'Shop name'), name: t('lang_product_name_2', 'Product name'),
            price: t('lang_price_title', 'Price'), mrp: t('lang_mrp', 'MRP'),
            saving: t('lang_sl_save', 'Save'), code: t('lang_barcode_title', 'Barcode') + ' / QR',
            details: t('lang_sl_type_foot', 'Additional details')
        };
    }
    function priceStyle(value) {
        value = value || {};
        return {
            strike: ['none', 'slash', 'cross', 'words'].includes(value.strike) ? value.strike : 'line',
            weight: [0.2, 0.4].includes(value.weight) ? value.weight : 0.3,
            showSaving: value.showSaving !== false, box: value.box === true
        };
    }
    function readPriceStyle() {
        return priceStyle({ strike: $('#sl-strike').val(), weight: Number($('#sl-mark-weight').val()),
            showSaving: $('#sl-show-saving').is(':checked'), box: $('#sl-price-box').is(':checked') });
    }
    function setPriceStyle(value) {
        var style = priceStyle(value);
        $('#sl-strike').val(style.strike);
        $('#sl-mark-weight').val(String(style.weight));
        $('#sl-show-saving').prop('checked', style.showSaving);
        $('#sl-price-box').prop('checked', style.box);
    }
    function retailPreset(key) {
        return ['modern','framed','compact'].includes(key) ? key : '';
    }
    function normalizeRows(value) {
        var keys = Object.keys(fieldNames()), fields = [];
        if (!value || !Array.isArray(value.fields)) return null;
        value.fields.forEach(function (field) {
            if (!field || !keys.includes(field.key) || fields.some(function (f) { return f.key === field.key; })) return;
            fields.push({
                key: field.key, columns: ['code', 'details'].includes(field.key) ? 1 : [2, 3].includes(field.columns) ? field.columns : 1,
                align: ['left', 'center', 'right'].includes(field.align) ? field.align : 'center',
                size: Number.isFinite(field.size) && field.size >= 5 && field.size <= 72 ? field.size : 0,
                bold: field.bold === true, box: field.box === true, autoSize: field.autoSize === true
            });
        });
        if (fields.length !== keys.length) return null;
        return Object.assign(priceStyle(value), { retail: retailPreset(value.retail), fields: fields, box: fields.find(function (f) { return f.key === 'price'; }).box });
    }
    function rowPreset(count) {
        var order = count === 3 ? ['shop','name','mrp','price','saving','code','details'] : Object.keys(fieldNames());
        var style = readPriceStyle();
        return Object.assign(style, { fields: order.map(function (key) {
            var price = key === 'price', pair = key === 'mrp' || key === 'saving';
            return { key: key, columns: pair || (price && count === 3) ? count : 1,
                size: price ? (count === 3 ? 14 : 21) : key === 'shop' ? 14 : key === 'name' ? 12 : 10,
                align: 'center', bold: key !== 'details' && key !== 'mrp', box: price && style.box };
        }) });
    }
    function smallStock(width, height, layout) {
        // Three equal columns leave only 14.7 mm for the price on a 48 mm label.
        return width <= 42 || height <= 30 || (layout === 'compact' && width <= 50);
    }
    function presetSizes(key, small) {
        if (small) return { shop:10, name:9, price:key === 'compact' ? 11 : 16, mrp:9, saving:9 };
        return { shop:12, name:11, price:key === 'compact' ? 16 : key === 'framed' ? 20 : 22, mrp:10, saving:11 };
    }
    function fitPresetSizes() {
        var key = retailPreset($('#sl-row-fields').attr('data-retail'));
        if (!key || !$('#sl-rows-enabled').is(':checked')) return;
        var sizes = presetSizes(key, smallStock(Number($('#sl-width').val()), Number($('#sl-height').val()), key));
        $('#sl-row-fields [data-auto-size="true"]').each(function () {
            var size = sizes[this.closest('[data-field]').dataset.field];
            if (size && Number(this.value) !== size) this.value = size;
        });
    }
    function retailRows(key) {
        var compact = key === 'compact', layout = rowPreset(compact ? 3 : 2);
        layout.retail = key;
        layout.strike = 'line';
        layout.weight = 0.2;
        layout.showSaving = true;
        layout.fields.forEach(function (field) {
            field.box = field.key === 'price' && key === 'framed';
            field.bold = ['shop','price','saving'].includes(field.key);
            field.autoSize = true;
            field.size = presetSizes(key, false)[field.key] || field.size;
        });
        return layout;
    }
    // The border hugs the price, independent of the column or stock width.
    function framePrice(node, align) {
        node.style.border = '0.3mm solid currentColor';
        node.style.width = 'fit-content';
        node.style.maxWidth = '100%';
        node.style.boxSizing = 'border-box';
        node.style.padding = '0.35mm 2mm';
        node.style.marginInline = align === 'left' ? '0 auto' : align === 'right' ? 'auto 0' : 'auto';
        node.style.marginBottom = '1.2mm';
    }
    function markOriginal(doc, div, layout) {
        if (layout.strike === 'words') div.querySelector('.sl-price').prepend(t('lang_now', 'Now') + ' ');
        var node = div.querySelector('.sl-mrp,.sl-original');
        if (!node) return;
        node.style.textDecoration = 'none';
        if (layout.strike === 'words') { node.textContent = t('lang_sl_was', 'Was') + ' ' + node.textContent.replace(/^MRP /, ''); return; }
        if (layout.strike === 'none') return;
        var span = doc.createElement('span');
        span.style.cssText = 'display:inline-block;position:relative;max-width:100%';
        var prefix = node.matches('.sl-mrp') ? 'MRP ' : '';
        span.textContent = node.textContent.slice(prefix.length); node.replaceChildren(prefix, span);
        // Keep the mark in the rendered image, independent of printer text commands.
        if (layout.strike === 'line') {
            span.style.textDecoration = 'line-through';
            span.style.textDecorationThickness = layout.weight + 'mm';
            return;
        }
        var ns = 'http://www.w3.org/2000/svg', mark = doc.createElementNS(ns, 'svg');
        mark.setAttribute('aria-hidden', 'true');
        mark.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
        function stroke(y1, y2) {
            var line = doc.createElementNS(ns, 'line');
            line.setAttribute('x1','0%'); line.setAttribute('x2','100%');
            line.setAttribute('y1',y1); line.setAttribute('y2',y2);
            line.setAttribute('stroke','currentColor'); line.setAttribute('stroke-width',layout.weight + 'mm');
            mark.appendChild(line);
        }
        stroke('88%','12%');
        if (layout.strike === 'cross') stroke('12%','88%');
        span.appendChild(mark);
    }
    function arrangeRows(doc, div, layout, small) {
        var parts = Array.from(div.children), row, count;
        function keyFor(node) {
            if (node.matches('svg')) return 'code';
            if (node.matches('.sl-original,.sl-mrp')) return 'mrp';
            if (node.matches('.sl-saving')) return 'saving';
            if (node.matches('.sl-name')) return 'name';
            if (node.matches('.sl-shop')) return 'shop';
            if (node.matches('.sl-price,.sl-offer')) return 'price';
            return 'details';
        }
        layout.fields.forEach(function (field) {
            var nodes = parts.filter(function (node) { return keyFor(node) === field.key; });
            if (!nodes.length) return;
            if (field.key === 'code') {
                // Preserve module widths when space above the barcode reduces its height.
                // Scaling both axes can round adjacent narrow bars into a single dot.
                if (layout.retail && nodes[0].matches('.sl-barcode')) nodes[0].setAttribute('preserveAspectRatio', 'none');
                if (layout.retail && row) nodes[0].style.marginTop = small ? '0.4mm' : '0.85mm';
                row = null; div.appendChild(nodes[0]); return;
            }
            if (!row || count !== field.columns || row.children.length === count) {
                row = doc.createElement('div'); row.className = 'sl-print-row';
                count = field.columns;
                row.style.cssText = 'display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);align-items:center;gap:1mm;flex:none;width:100%';
                div.appendChild(row);
            }
            var cell = doc.createElement('div');
            cell.dataset.slCell = field.key;
            cell.style.cssText = 'min-width:0;text-align:' + field.align;
            if (layout.retail) {
                cell.style.fontFamily = 'Arial, sans-serif';
                if (field.key === 'shop') cell.style.letterSpacing = small ? 'normal' : '0.08em';
                if (field.key === 'name') row.style.marginBottom = small ? '0.25mm' : '0.55mm';
                if (field.columns === 2 && ['mrp','saving'].includes(field.key)) {
                    row.style.width = small ? '100%' : '88%';
                    row.style.alignSelf = 'center';
                }
            }
            if (field.box && field.key === 'price' && nodes.length === 1) {
                framePrice(cell, field.align);
                if (small) {
                    cell.style.marginBottom = '0.75mm';
                    cell.style.padding = '0.2mm 1mm';
                }
                cell.style.justifySelf = field.align === 'left' ? 'start' : field.align === 'right' ? 'end' : 'center';
                cell.style.alignSelf = 'start';
            } else if (field.box && field.key !== 'price') cell.style.border = '0.3mm solid currentColor';
            row.appendChild(cell);
            nodes.forEach(function (node) {
                cell.appendChild(node);
                if (small) node.style.lineHeight = '1.05';
                if (field.size) node.style.fontSize = field.size + 'px';
                node.style.fontWeight = field.bold ? '700' : '400';
                node.style.textAlign = field.align;
                if (node.matches('.sl-price')) {
                    node.style.border = 'none';
                    if (field.box && nodes.length > 1) framePrice(node, field.align);
                }

            });
        });
    }
    function slotKey() {
        return 'posnic.shelf-label-rows.' + $('#sl-row-slot').val();
    }
    function rowSlot() {
        var layout;
        try { layout = normalizeRows(JSON.parse(root.localStorage.getItem(slotKey()))); } catch (_) { /* Empty or unavailable. */ }
        $('#sl-slot-status').empty();
        $('#sl-save-row').text(layout ? t('lang_replace','Replace') : t('lang_save_title','Save'));
        $('#sl-apply-row').prop('disabled', !layout);
        return layout;
    }
    function showRows(value) {
        rowSlot();
        var layout = normalizeRows(value), host = $('#sl-row-fields').empty();
        host.attr('data-retail', layout ? layout.retail : '');
        $('#sl-name-size').closest('fieldset').prop('hidden', !!layout);
        $('#sl-row-editor').prop('hidden', !layout);
        $('#sl-content-order').prop('hidden', !!layout);
        $('#sl-rows-enabled').prop('checked', !!layout);
        ['line','slash','cross','none'].forEach(function (key, i) {
            $('#sl-strike option[value=' + key + ']').text(t('lang_mrp','MRP') + [' ━',' ╱',' ✕',''][i]);
        });
        $('#sl-strike option[value=words]').text(t('lang_sl_was','Was') + ' / ' + t('lang_now','Now'));
        if (!layout) return;
        setPriceStyle(layout);
        var names = fieldNames();
        layout.fields.forEach(function (field) {
            var key = field.key, title = names[key];
            var line = $('<div class="sl-row-field">').attr('data-field', key).appendTo(host);
            var head = $('<div class="sl-row-head">').appendTo(line);
            $('<strong>').text(title).appendTo(head);
            [-1,1].forEach(function (dir) {
                var action = dir < 0 ? t('lang_rd_move_up','Move up') : t('lang_rd_move_down','Move down');
                $('<button type="button" class="sl-button">').attr({'data-shift':dir,'aria-label':title+' · '+action,title:action}).text(dir < 0 ? '↑' : '↓').appendTo(head);
            });
            if (key === 'code') return;
            var controls = $('<div class="sl-row-options">').appendTo(line);
            function input(markup, name, label) {
                return $(markup).attr({'data-style':name,'aria-label':title+' · '+label,title:label}).appendTo(controls);
            }
            function select(name, label, choices) {
                var picker = input('<select class="sl-input">',name,label);
                choices.forEach(function (choice) { $('<option>').val(choice[0]).text(choice[1]).appendTo(picker); });
                picker.val(field[name]);
            }
            if (key !== 'details') select('columns',t('lang_rd_field_width','Field width'),[[1,'100%'],[2,'50%'],[3,'33⅓%']]);
            select('align',t('lang_rd_alignment','Alignment'),[['left',t('lang_left','Left')],['center',t('lang_center','Center')],['right',t('lang_right','Right')]]);
            input('<input class="sl-input" type="number" min="5" max="72" placeholder="px">','size',t('lang_font_size_px','Font Size (px)')).attr('data-auto-size', String(field.autoSize)).val(field.size || '');
            [['bold','B',t('lang_bold','Bold')],['box','▣',t('lang_sl_box','Border')]].forEach(function (option) {
                if (key === 'price' && option[0] === 'box') return;
                var button = input('<button type="button" class="sl-button">',option[0],option[2]);
                button.text(option[1]).attr('aria-pressed',String(field[option[0]]));
            });
        });
        moveLimits();
    }
    function moveLimits() {
        $('#sl-row-fields [data-shift]').prop('disabled',false);
        $('#sl-row-fields > :first-child [data-shift="-1"],#sl-row-fields > :last-child [data-shift="1"]').prop('disabled',true);
    }
    function readRows() {
        if (!$('#sl-rows-enabled').is(':checked')) return null;
        var fields = $('#sl-row-fields > [data-field]').map(function () {
            var field = { key: this.dataset.field };
            $(this).find('[data-style]').each(function () {
                var key = this.dataset.style;
                field[key] = this.tagName === 'BUTTON' ? this.getAttribute('aria-pressed') === 'true' :
                    key === 'align' ? this.value : Number(this.value);
            });
            field.autoSize = $(this).find('[data-auto-size=true]').length > 0;
            if (field.key === 'price') field.box = $('#sl-price-box').is(':checked');
            return field;
        }).get();
        return normalizeRows(Object.assign(readPriceStyle(), { fields: fields, retail: $('#sl-row-fields').attr('data-retail') }));
    }
    function checkFit(page) {
        var labels = page.querySelectorAll('.sl-label');
        for (var i = 0; i < labels.length; i++) {
            var label = labels[i];
            if (!label.clientHeight) continue;
            var code = label.querySelector('.sl-barcode');
            if (label.scrollHeight > label.clientHeight + 1 || label.scrollWidth > label.clientWidth + 1 ||
                (code && code.clientHeight < 12)) {
                throw Error(label.querySelector('.sl-name').textContent + ' · ' + t('lang_sl_fit_rows','Reduce the text size or use a larger label.'));
            }
        }
    }
    function checkBatch(page, s, g) {
        if (!s.rows) return;
        var scope = root.document.createElement('div'), style = root.document.createElement('style');
        scope.id = 'sl-measure'; scope.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden';
        var rules = css(s,g);
        style.textContent = rules.slice(rules.indexOf('.sl-sheet')).replace(/(^|})(\.sl-[^{]+)/g, '$1#sl-measure $2');
        scope.append(style,page); root.document.body.appendChild(scope);
        try { checkFit(page); } finally { scope.remove(); }
    }
    function label(doc, item, s, barcode) {
        if (!Number.isFinite(item.label_price)) throw Error(item.name + ': ' + (item.label_price_error || 'A fixed price is required.'));
        var div = doc.createElement('div'); div.className = 'sl-label';
        function text(value, cls) { var p = doc.createElement('p'); p.className = cls || ''; p.textContent = value; div.appendChild(p); }
        text(item.name, 'sl-name');
        if ((s.codeKind || (s.barcode === false ? 'none' : 'barcode')) === 'barcode' && item.barcode_id) {
            var svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.classList.add('sl-barcode'); div.appendChild(svg);
            barcode(svg, String(item.barcode_id), { format: s.format, width: s.barWidth, height: s.barHeight, margin: s.barMargin,
            marginTop: s.top, marginBottom: s.bottom, marginLeft: s.left, marginRight: s.right,
            displayValue: s.barText, textMargin: s.textMargin, font: s.font, fontSize: s.fontSize,
            textAlign: s.align, fontOptions: s.fontOptions || '', lineColor: s.ink, background: s.background });
        }
        if (s.codeKind === 'qr') {
            var payload = s.qrSource === 'custom' ? s.qrCustom : String(item.barcode_id || item.sku || item.item_code || '').trim();
            if (payload) {
                var matrix = root.PosnicLabelQR.create(payload, { errorCorrectionLevel: 'M' }).modules;
                var qr = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
                qr.setAttribute('viewBox', '0 0 ' + (matrix.size + 8) + ' ' + (matrix.size + 8));
                qr.setAttribute('class', 'sl-qr'); qr.setAttribute('role', 'img'); qr.setAttribute('aria-label', 'QR code');
                qr.style.cssText = 'width:' + (s.qrSize || 12) + 'mm;height:' + (s.qrSize || 12) + 'mm;max-width:100%;flex-shrink:0;align-self:center;background:white';
                var path = doc.createElementNS('http://www.w3.org/2000/svg', 'path'), pixels = '';
                for (var y = 0; y < matrix.size; y++) for (var x = 0; x < matrix.size; x++) if (matrix.get(y, x)) pixels += 'M' + (x + 4) + ' ' + (y + 4) + 'h1v1h-1z';
                path.setAttribute('d', pixels); path.setAttribute('fill', '#000'); qr.appendChild(path); div.appendChild(qr);
            }
        }
        // Symbols stay attached to the amount. Keep text codes such as USD readable.
        var currency = String(s.currency || '').trim();
        var prefix = currency && !/\p{Sc}$/u.test(currency) ? currency + ' ' : currency;
        var offer = s.percent ? offerPrice(item, s.percent) : null;
        if (offer) {
            text(s.percent + '% ' + t('lang_sl_off', 'OFF'), 'sl-offer');
            div.lastElementChild.style.cssText = 'font-weight:700;border:1px solid currentColor;align-self:center;padding:0 5px';
            if (s.offerStyle === 'compare') {
                text(prefix + item.label_price.toFixed(item.label_currency_digits ?? 2), 'sl-original sl-foot');
                div.lastElementChild.style.textDecoration = 'line-through';
            }
        }
        text(prefix + (offer ? offer.price : item.label_price.toFixed(item.label_currency_digits ?? 2)), 'sl-price');
        if (offer && s.offerStyle === 'saving') text(t('lang_sl_save', 'Save') + ' ' + prefix + offer.saving, 'sl-foot sl-saving');
        var mrp = Number(item.mrp_price);
        if (!offer && s.mrp && Number.isFinite(mrp) && mrp > 0) text('MRP ' + prefix + mrp.toFixed(item.label_currency_digits ?? 2), 'sl-foot sl-mrp');
        if (s.mfg && item.items_mfg_date) text('MFG ' + String(item.items_mfg_date).split(' ')[0], 'sl-foot');
        if (s.exp && item.items_expiry_date) text('EXP ' + String(item.items_expiry_date).split(' ')[0], 'sl-foot');
        if (s.shop) text(s.shop, 'sl-shop');
        if (s.address) text(s.address, 'sl-foot sl-shop-detail');
        if (s.date) text(s.printedDate, 'sl-foot sl-shop-detail');
        var discounted = !offer && s.discount && s.mrp && Number.isFinite(mrp) && mrp > item.label_price && item.label_price >= 0;
        if (discounted) {
            div.querySelector('.sl-mrp').style.textDecoration = 'line-through';
            var price = div.querySelector('.sl-price');
            price.style.fontWeight = '700'; price.style.border = '1px solid currentColor';
            text(t('lang_sl_save', 'Save') + ' ' + prefix + (mrp - item.label_price).toFixed(item.label_currency_digits ?? 2), 'sl-foot sl-saving');
        }
        var custom = normalizeRows(s.rows);
        var style = custom || (s.priceStyle && priceStyle(s.priceStyle));
        if (style) {
            if (discounted && !style.showSaving) div.querySelector('.sl-saving').remove();
            if (discounted || (offer && s.offerStyle === 'compare')) markOriginal(doc, div, style);
            if (!custom) {
                if (style.box) framePrice(div.querySelector('.sl-price'), s.align);
                else div.querySelector('.sl-price').style.border = 'none';
            }
        }
        if (custom) arrangeRows(doc, div, custom, !!custom.retail && smallStock(s.width, s.height, custom.retail));
        var parts = custom ? [] : Array.from(div.children);
        labelOrder(s.contentOrder).forEach(function (key) {
            parts.filter(function (node) {
                if (key === 'name') return node.classList.contains('sl-name');
                if (key === 'code') return node.classList.contains('sl-barcode') || node.classList.contains('sl-qr');
                if (key === 'price') return node.classList.contains('sl-offer') || node.classList.contains('sl-original') || node.classList.contains('sl-price') || node.classList.contains('sl-mrp') || node.classList.contains('sl-saving');
                if (key === 'shop') return node.classList.contains('sl-shop') || node.classList.contains('sl-shop-detail');
                return node.classList.contains('sl-foot') && !node.classList.contains('sl-original') && !node.classList.contains('sl-mrp') && !node.classList.contains('sl-saving') && !node.classList.contains('sl-shop-detail');
            }).forEach(function (node) { div.appendChild(node); });
        });
        if (s.message) {
            text(s.message, 'sl-foot sl-message');
            var message = div.lastElementChild;
            message.style.fontWeight = '700';
            if (!s.messageBelow) div.prepend(message);
        }
        if (s.photo && item.image) {
            try {
                var url = new URL(item.image, doc.baseURI);
                if (!['http:', 'https:'].includes(url.protocol) && !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(url.href)) return div;
                var content = doc.createElement('div'); content.className = 'sl-label-content';
                while (div.firstChild) content.appendChild(div.firstChild);
                var img = doc.createElement('img'); img.className = 'sl-product-image'; img.alt = '';
                img.style.width = (s.photoWidth || 30) + '%'; img.src = url.href;
                div.classList.add('sl-with-image');
                img.onerror = function () { img.remove(); div.classList.remove('sl-with-image'); };
                if (s.photoSide === 'right') { div.appendChild(content); div.appendChild(img); }
                else { div.appendChild(img); div.appendChild(content); }
            } catch (_) { /* Invalid image URLs leave the product text visible. */ }
        }
        return div;
    }
    function sheet(doc, cells, s, barcode) {
        var page = doc.createElement('div'); page.className = 'sl-sheet';
        cells.forEach(function (item) { page.appendChild(item ? label(doc, item, s, barcode) : doc.createElement('div')); });
        return page;
    }
    var state = { entries: [], byId: new Map(), viewIds: [], filters: {}, step: 0, furthestStep: 0, page: 0, productPage: 1, totalPages: 1, total: 0, loading: false, printing: false, bulkLoading: false, token: 0, loadError: null, completeKey: null };
    var searchTimer;
    function $() { return root.jQuery.apply(null, arguments); }
    function t(key, fallback) { return root.PosnicPro?.i18n?.t(key, fallback) || fallback; }
    function filters() {
        var result = Object.assign({}, state.filters), search = String($('#sl-search').val() || '').trim();
        if ($('#sl-category').val()) result.category_id = $('#sl-category').val();
        if (search) {
            var escaped = search.split('').map(function (c) { return ['.', '*', '+', '?', '^', '$', '{', '}', '(', ')', '|', '[', ']', String.fromCharCode(92)].includes(c) ? String.fromCharCode(92) + c : c; }).join('');
            var terms = { $or: [{ name: { $regex: escaped, $options: 'i' } }, { barcode_id: { $regex: escaped, $options: 'i' } }] };
            if (result.$or) { result.$and = (result.$and || []).concat([{ $or: result.$or }, terms]); delete result.$or; }
            else result.$or = terms.$or;
        }
        return result;
    }
    function settings() {
        var s = {
            paper: $('#sl-paper').val(), width: Number($('#sl-width').val()), height: Number($('#sl-height').val()),
            margin: Number($('#sl-margin').val()), gap: Number($('#sl-gap').val()), start: Number($('#sl-start').val()), guides: $('#sl-guides').is(':checked'),
            font: $('#font').val(), fontSize: Number($('#bar-fontSize').val()), align: $('#view_print_lable .text-align.btn-primary').val() || 'center',
            fontOptions: $('#view_print_lable .font-option.btn-primary').map(function () { return this.value; }).get().join(' '),
            background: $('#background-color').val(), ink: $('#line-color').val(), format: $('#barcodeLabelType').val(),
            barWidth: Number($('#bar-width').val()), barHeight: Number($('#bar-height').val()), barMargin: Number($('#bar-margin').val()), textMargin: Number($('#bar-text-margin').val()),
            top: Number($('#margin_top').val()), bottom: Number($('#margin_bottom').val()), left: Number($('#margin_left').val()), right: Number($('#margin_right').val()),
            codeKind: $('#sl-code-kind').val(), qrSource: $('#sl-qr-source').val(), qrCustom: String($('#sl-qr-custom').val() || '').trim(), qrSize: Number($('#sl-qr-size').val()),
            priceStyle: readPriceStyle(), rows: readRows(), contentOrder: $('#sl-content-order > [data-label-part]').map(function () { return this.dataset.labelPart; }).get(), discount: $('#sl-discount').is(':checked'),
            photo: $('#sl-photo').is(':checked'), photoSide: $('#sl-photo-side').val(), photoWidth: Number($('#sl-photo-width').val()),
            barcode: $('#sl-show-barcode').is(':checked'), barText: $('#sl-bar-text').is(':checked'), mrp: $('#sl-mrp').is(':checked'), mfg: $('#mfg_checkbox').is(':checked'), exp: $('#exp_checkbox').is(':checked'),
            message: String($('#sl-message').val() || '').trim(), messageBelow: $('#sl-message-below').is(':checked'),
            shop: $('#sl-shop').is(':checked') ? root.PosnicPro.local.get('branchname') || '' : '', address: $('#address-value').val(),
            date: $('#sl-date').is(':checked'), printedDate: new Date().toLocaleDateString(), currency: root.PosnicPro.local.get('currencySign') || ''
        };
        ['name', 'price', 'shop', 'foot'].forEach(function (key) { s[key + 'Size'] = Number($('#sl-' + key + '-size').val()); s[key + 'Bold'] = $('#sl-' + key + '-bold').is(':checked'); });
        if ($('#sl-promo').is(':checked')) {
            var input = $('#sl-percent')[0];
            if (!input.checkValidity() || !input.valueAsNumber) throw Error(t('lang_sl_invalid_percent', 'Enter a discount above 0% and up to 100% with at most two decimal places.'));
            s.percent = input.valueAsNumber;
            s.offerStyle = $('#sl-offer-style').val();
        }
        if (s.codeKind === 'qr' && (!Number.isFinite(s.qrSize) || s.qrSize < 10 || s.qrSize > 60)) throw Error('QR size must be between 10 and 60 mm.');
        if (s.photo && (!Number.isFinite(s.photoWidth) || s.photoWidth < 15 || s.photoWidth > 50)) throw Error('Image width must be between 15% and 50%.');
        validateDesign(s); geometry(s); return s;
    }
    function chosen() { return state.entries.filter(function (e) { return e.selected; }); }
    function error(e) { $('#sl-status').text(e.message || String(e)); $('#sl-print,#sl-test').prop('disabled', true); }
    function selectedCount() {
        var entries = chosen(), copies;
        try { copies = count(entries); } catch (_) { copies = '—'; }
        $('#sl-selection-count').text(entries.length + ' ' + t('lang_sl_products_count', 'products') + ' · ' + copies + ' ' + t('lang_sl_labels_count', 'labels'));
        $('#sl-clear').prop('disabled', !entries.length && !state.bulkLoading);
        $('#sl-apply-copies').prop('disabled', !entries.length);
        $('#sl-next-step').prop('disabled', !entries.length || state.loading || !!state.loadError);
        $('[data-sl-step]').each(function () { var step = Number(this.getAttribute('data-sl-step')); this.disabled = step > 0 && (!entries.length || step > state.furthestStep + 1 || state.loading || !!state.loadError); });
        var current = state.entries.filter(function (e) { return state.viewIds.includes(String(e.item._id)); });
        var selected = current.filter(function (e) { return e.selected; }).length;
        $('#sl-page-all').prop('checked', current.length > 0 && selected === current.length).prop('indeterminate', selected > 0 && selected < current.length).prop('disabled', !current.length);
        var complete = state.completeKey === JSON.stringify(filters());
        $('#sl-all').prop('checked', state.bulkLoading || (complete && state.total > 0 && current.length > 0 && selected === current.length && matchingEntries().every(function (e) { return e.selected; })))
            .prop('indeterminate', !state.bulkLoading && selected > 0 && !(complete && matchingEntries().every(function (e) { return e.selected; }))).prop('disabled', state.loading && !state.bulkLoading);
    }
    function matchingEntries() {
        var search = String($('#sl-search').val() || '').trim().toLowerCase(), category = $('#sl-category').val();
        return state.entries.filter(function (e) { return (!category || String(e.item.category_id) === category) && (!search || (e.item.name + ' ' + (e.item.barcode_id || '')).toLowerCase().includes(search)); });
    }
    // Local to this till and printer. Never sync hardware offsets with another shop.
    function rollSettings(name) {
        var saved = {};
        try { saved = JSON.parse(root.localStorage.getItem('posnic.label-placement.' + name)) || {}; } catch (_) {}
        if (!saved || typeof saved !== 'object') saved = {};
        return {
            offset: Number.isFinite(saved.offset) ? saved.offset : 0,
            before: Number.isFinite(saved.before) ? saved.before : 0,
            after: Number.isFinite(saved.after) ? saved.after : 0,
            rotation: [0,90,180,270].includes(saved.rotation) ? saved.rotation : 0,
            align: ['left','center','right'].includes(saved.align) ? saved.align : 'center',
            width: ['auto','label','48','72'].includes(saved.width) ? saved.width : 'auto'
        };
    }
    function placementFields(prefix, advanced) {
        var main = prefix === 'doc-roll-', cls = main ? 'form-select' : 'sl-input';
        function select(id, title, options) {
            return '<label class="sl-field">' + title + '<select class="' + cls + '" id="' + prefix + id + '">' +
                options.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join('') + '</select></label>';
        }
        function mm(key, title, min) {
            return '<label class="sl-field">' + title + ' (mm)<input type="number" step="0.1" min="' + min + '" max="100" value="0" class="' +
                (main ? 'form-control' : 'sl-input') + '" id="' + prefix + key + '"></label>';
        }
        if (!advanced) return select('position','Position on roll',[['center','Centre'],['left','Left'],['right','Right']]) +
            select('rotation','Rotation',[[0,'0°'],[90,'90° clockwise'],[180,'180°'],[270,'90° counterclockwise']]);
        return select('head-width','Printable width',[['auto','Automatic'],['label','Label width'],['48','48 mm'],['72','72 mm']]) +
            mm('offset','Shift left (−) or right (+)',-100) + mm('before','Space before',0) + mm('after','Space after',0);
    }
    function restorePlacement(prefix, name) {
        var prefs = rollSettings(name);
        ['rotation','before','after','offset'].forEach(function(k) { $('#' + prefix + k).val(prefs[k]); });
        $('#' + prefix + 'position').val(prefs.align);
        $('#' + prefix + 'head-width').val(prefs.width);
    }
    function readPlacement(prefix) {
        function number(key) {
            var input = $('#' + prefix + key)[0];
            return input && input.validity.valid && input.value !== '' ? Number(input.value) : NaN;
        }
        return { rotation:Number($('#' + prefix + 'rotation').val()), align:$('#' + prefix + 'position').val(),
            width:$('#' + prefix + 'head-width').val(), offset:number('offset'), before:number('before'), after:number('after') };
    }
    function savePlacement(name, prefs) {
        if (name) root.localStorage.setItem('posnic.label-placement.' + name, JSON.stringify(prefs));
    }
    function rollPlacement(w, h, name, thermal, prefs) {
        var settings = prefs || rollSettings(name);
        if (![w,h].every(v => Number.isFinite(v) && v > 0)) throw Error('Enter valid label dimensions.');
        var before = settings.before ?? 0, after = settings.after ?? 0, shift = settings.offset ?? 0;
        if (![before,after,shift].every(Number.isFinite) || before < 0 || after < 0 || before > 100 || after > 100 || Math.abs(shift) > 100)
            throw Error('Use millimetres up to 100 with at most one decimal place. Only horizontal shift can be negative.');
        var angle = settings.rotation, sideways = angle === 90 || angle === 270;
        var across = sideways ? h : w, length = sideways ? w : h;
        // Do not guess the stock width for arbitrary label printers.
        var auto = /^POS-80C(?:$|\s)/i.test(name) && across <= 72 ? 72 : across;
        var width = thermal ? 72 : settings.width === 'auto' ? auto :
            settings.width === 'label' ? across : Number(settings.width);
        if (across > width) throw Error(t('lang_sl_too_wide', 'Label exceeds the printable width. Change the label size or rotation.'));
        var offset = (width - across) * (settings.align === 'right' ? 1 : settings.align === 'center' ? 0.5 : 0);
        offset += shift;
        if (offset < -0.0001 || offset + across > width + 0.0001) throw Error('Horizontal shift would clip the label. Reduce the shift or increase printable width.');
        var height = Math.round((before + length + after) * 1000) / 1000;
        if (height > 1000) throw Error('Reduce the label height or spacing to fit 1000 mm.');
        var outer = 'position:relative;overflow:hidden;width:' + width + 'mm;height:' + height + 'mm;';
        var inner = 'position:absolute;width:' + w + 'mm;height:' + h + 'mm;left:' + (offset + (across-w)/2) +
            'mm;top:' + (before + (length-h)/2) + 'mm;transform-origin:center;transform:rotate(' + angle + 'deg)';
        return { width:width, height:height, angle:angle, outer:outer, inner:inner,
            wrap:function (html) {
                return '<div class="sl-roll-page" style="' + outer + '"><div style="' + inner + '">' + html + '</div></div>';
            } };
    }
    function currentPlacement(s) {
        if (s.paper !== 'roll' || s.previewPaper === 'a4' || !root.electronAPI?.printer?.print) return null;
        return rollPlacement(s.width, s.height, $('#sl-printer').val(), $('#sl-print-method').val() === 'thermal', readPlacement('sl-'));
    }
    function mountPreview(host, cells, s, g) {
        var doc = root.document, page = sheet(doc, cells, s, root.JsBarcode), style = doc.createElement('style'), allCss = css(s, g);
        // Scope preview rules: printing's html/body and @page rules never affect the application.
        style.textContent = allCss.slice(allCss.indexOf('.sl-sheet')).replace(/(^|})(\.sl-[^{]+)/g, '$1' + host + ' $2');
        $(host).empty();
        var placement = currentPlacement(s);
        if (placement) {
            var box = doc.createElement('div'), content = doc.createElement('div');
            box.style.cssText = placement.outer;
            content.style.cssText = placement.inner;
            content.appendChild(page); box.appendChild(content); page = box;
        }
        var $host = $(host).append(style, page);
        if (s.rows) {
            try { checkFit(page); } catch (e) {
                if (host !== '#sl-sample') throw e;
                $host.prepend($('<p role="alert">').text(e.message));
            }
        }
        var thermal = s.paper === 'roll' && $('#sl-print-method').val() === 'thermal';
        var previewWidth = thermal ? 80 : placement ? placement.width : g.width;
        var available = $host.parent().width() || 400;
        var scale = Math.min(1.4, available / (previewWidth * 96 / 25.4));
        if (s.paper === 'a4' && host !== '#sl-sample') {
            if (host === '#sl-preview' && $('#sl-preview-zoom').val() === 'actual') scale = 1;
            else {
                var availableHeight = Math.min(720, (root.innerHeight || 900) - 280);
                if (host === '#sl-preview') {
                    var body = $('#view_print_lable .sl-body')[0], area = $host.parent()[0];
                    var bodyTop = body.getBoundingClientRect().top, areaTop = area.getBoundingClientRect().top;
                    var bodyLimit = parseFloat($(body).css('max-height')) || (root.innerHeight || 900) - 255;
                    availableHeight = Math.max(160, Math.min(bodyTop + bodyLimit, (root.innerHeight || 900) - 100) - areaTop - 44);
                }
                scale = Math.min(scale, availableHeight / (g.height * 96 / 25.4));
            }
        }
        $(page).css({ transform: 'scale(' + scale + ')', transformOrigin: 'top left', marginLeft: thermal ? 4 * 96 / 25.4 * scale + 'px' : 0 });
        $host.css({ width: previewWidth * 96 / 25.4 * scale + 'px', height: (placement ? placement.height : g.height) * 96 / 25.4 * scale + 'px', background: '#fff' });
        $host.attr('aria-label', thermal ? '80 mm roll, 72 mm printable width. Printer feed and cutter margins vary.' : 'Label print preview');
        return page;
    }
    var presets = {
        a4: { paper: 'a4', width: 63, height: 33, margin: 5, gap: 2 },
        a4small: { paper: 'a4', width: 48, height: 25, margin: 5, gap: 2 },
        a4large: { paper: 'a4', width: 99, height: 38, margin: 5, gap: 2 },
        thermal80: { paper: 'roll', width: 72, height: 33 },
        thermal58: { paper: 'roll', width: 48, height: 33 },
        label40: { paper: 'roll', width: 40, height: 30 },
        label50: { paper: 'roll', width: 50, height: 30 },
        label60: { paper: 'roll', width: 60, height: 40 }
    };
    function capacityText(g) {
        return g.columns + ' ' + t('lang_sl_columns', 'columns') + ' × ' + g.rows + ' ' + t('lang_sl_rows', 'rows') + ' · ' + g.capacity + ' ' + t('lang_sl_per_sheet', 'labels per A4 sheet');
    }
    function choiceCards() {
        [['sl-paper', 'sl-paper-cards'], ['sl-preset', 'sl-size-cards']].forEach(function (pair) {
            var host = $('#' + pair[1]);
            if (!host.children().length) $('#' + pair[0] + ' option').each(function () {
                var value = this.value, card = $('<button type="button" class="sl-choice">').attr('data-value', value);
                if (pair[0] === 'sl-paper') card.append($('<i aria-hidden="true" class="feather">').addClass(value === 'roll' ? 'icon-printer' : 'icon-file-text'), ' ');
                card.append($('<span>').html($(this).html()));
                if (pair[0] === 'sl-preset' && presets[value]?.paper === 'a4') card.append($('<small>').text(capacityText(geometry(Object.assign({ start: 1 }, presets[value])))));
                card.on('click', function () { $('#' + pair[0]).val(value).trigger('change'); });
                host.append(card);
            });
            host.children().each(function () {
                var value = $(this).attr('data-value');
                $(this).attr('aria-pressed', String($('#' + pair[0]).val() === value));
                if (pair[0] === 'sl-preset') $(this).prop('hidden', value !== 'custom' && presets[value]?.paper !== $('#sl-paper').val());
            });
        });
    }
    function renderPlanProducts(entries) {
        var host = $('#sl-plan-products').empty();
        entries.forEach(function (e) {
            var input = $('<input type="number" class="sl-input" min="1" max="999">').val(e.copies).attr('aria-label', t('lang_print_copies', 'Copies') + ' ' + e.item.name);
            input.on('input change', function () {
                e.copies = Number(this.value);
                $('#sl-from').val(1);
                state.page = 0;
                refresh(true);
            });
            host.append($('<label class="sl-plan-row">').append($('<span>').text(e.item.name), input));
        });
    }
    function printPlan(entries, result, from, s, g, editingCopies) {
        var repeated = entries.some(function (e) { return e.copies > 1; });
        $('#sl-plan-mode').text(entries.length + ' ' + t('lang_sl_products_count', 'products') + ' · ' + (repeated ? t('lang_sl_repeated', 'Repeated labels') : t('lang_sl_one_each', 'One label per selected product')));
        // Replacing the active number input drops focus before the next digit.
        if (!editingCopies) renderPlanProducts(entries);
        $('#sl-plan-batch').text(t('lang_sl_this_batch', 'This print batch') + ': ' + result.amount + ' / ' + result.total + ' ' + t('lang_sl_labels_count', 'labels') + ' · ' + from + '–' + (from + result.amount - 1) + ' · ' + result.pages + ' ' + (s.paper === 'a4' ? t('lang_sl_sheets', 'A4 sheets') : t('lang_sl_roll_labels', 'individual roll labels')));
        if (s.paper === 'a4') $('#sl-plan-batch').append($('<small style="display:block">').text(capacityText(g)));
    }
    function refresh(editingCopies) {
        fitPresetSizes();
        var rawRoll = $('#sl-paper').val() === 'roll' && $('#sl-print-method').val() === 'thermal';
        $('#sl-placement').prop('hidden', $('#sl-paper').val() !== 'roll');
        $('#sl-head-width').closest('label').prop('hidden', rawRoll);
        $('#sl-cut-field').prop('hidden', !rawRoll);
        $('#sl-driver-cut-help').prop('hidden', rawRoll || $('#sl-paper').val() !== 'roll');
        var matched = Object.keys(presets).find(function (key) {
            return ['paper', 'width', 'height', 'margin', 'gap'].every(function (field) {
                return presets[key][field] === undefined || String(presets[key][field]) === String($('#sl-' + field).val());
            });
        });
        $('#sl-preset').val(matched || 'custom');
        choiceCards();
        selectedCount();
        if (!$('#view_print_lable').hasClass('show')) return;
        $('#sl-a4-settings').prop('hidden', $('#sl-paper').val() !== 'a4');
        var activeLook = $('#sl-rows-enabled').is(':checked') && $('#sl-row-fields').attr('data-retail');
        $('[data-sl-retail]').each(function () {
            this.setAttribute('aria-pressed', String(this.dataset.slRetail === activeLook &&
                (activeLook === 'framed') === $('#sl-price-box').is(':checked')));
        });
        var promo = $('#sl-promo').is(':checked');
        $('#sl-promo-options').prop('hidden', !promo);
        $('#sl-mrp,#sl-discount').prop('disabled', promo);
        var compare = promo ? $('#sl-offer-style').val() === 'compare' : $('#sl-discount').is(':checked') && $('#sl-mrp').is(':checked');
        $('#sl-show-saving').prop('disabled', promo || !compare);
        $('#sl-strike').prop('disabled', !compare);
        $('#sl-mark-weight').prop('disabled', !compare || ['none','words'].includes($('#sl-strike').val()));
        if (state.step === 1) $('#sl-sample').empty();
        $('#sl-qr-options').prop('hidden', $('#sl-code-kind').val() !== 'qr');
        $('#sl-qr-custom-field').prop('hidden', $('#sl-qr-source').val() !== 'custom');
        $('#sl-photo-options').prop('hidden', !$('#sl-photo').is(':checked'));
        $('#sl-bar-text,#barcodeLabelType').prop('disabled', !$('#sl-show-barcode').is(':checked'));
        $('#sl-status').removeAttr('data-print-state').empty();
        if (state.loadError) return error(state.loadError);
        var entries = chosen();
        var selectionKey = JSON.stringify(entries.map(function (e) { return [String(e.item._id), e.copies]; }));
        if (state.batchSelection !== selectionKey) {
            state.batchSelection = selectionKey; state.manualBatch = false;
            $('#sl-from').val(1);
        }
        if (!state.manualBatch) {
            try { $('#sl-batch').val(Math.min(2000, Math.max(1, count(entries) - Number($('#sl-from').val()) + 1))); } catch (_) { /* Validation below reports invalid copies. */ }
        }
        if (!entries.length) {
            $('#sl-sample,#sl-preview,#sl-print-sample').empty();
            $('#sl-summary').text(t('lang_select_products_to_print', 'Select products to print.'));
            error(Error(t('lang_select_products_to_print', 'Select products to print.'))); return;
        }
        try {
            var s = settings(), g = geometry(s), amount = Number($('#sl-batch').val()), from = Number($('#sl-from').val());
            $('#sl-capacity').text(s.paper === 'a4' ? capacityText(g) : t('lang_label_roll_one_label_per_page', 'Label roll · one label per page'));
            $('#sl-start').attr('max', g.capacity); $('#sl-dimensions').text(s.width + ' × ' + s.height + ' mm');
            try { root.localStorage.setItem('posnic.shelf-label-layout', JSON.stringify({ paper: s.paper, width: s.width, height: s.height, margin: s.margin, gap: s.gap, start: s.start, guides: s.guides, codeKind: s.codeKind, qrSource: s.qrSource, qrCustom: s.qrCustom, qrSize: s.qrSize, photo: s.photo, photoSide: s.photoSide, photoWidth: s.photoWidth, barcode: s.barcode, barText: s.barText, shop: !!s.shop, date: s.date, mrp: s.mrp, discount: s.discount, priceStyle: s.priceStyle, rows: s.rows, contentOrder: s.contentOrder, mfg: s.mfg, exp: s.exp,
                design: { nameSize: s.nameSize, priceSize: s.priceSize, shopSize: s.shopSize, footSize: s.footSize, nameBold: s.nameBold, priceBold: s.priceBold, shopBold: s.shopBold, footBold: s.footBold, font: s.font, fontSize: s.fontSize, align: s.align, ink: s.ink, background: s.background, format: s.format, barWidth: s.barWidth, barHeight: s.barHeight, barMargin: s.barMargin, textMargin: s.textMargin, top: s.top, bottom: s.bottom, left: s.left, right: s.right, fontOptions: s.fontOptions } })); } catch (_) { /* Optional storage. */ }
            if (state.step === 1) {
                var sampleGeometry = geometry(Object.assign({}, s, { paper: 'roll' }));
                try { mountPreview('#sl-sample', [entries[0].item], Object.assign({}, s, { paper: 'roll', previewPaper: s.paper }), sampleGeometry); }
                catch (e) { $('#sl-sample').empty().append($('<p class="sl-muted">').text(e.message || String(e))); }
            }
            if (state.step < 2) return;
            var batchError = null;
            try { slots(entries, g, 0, from, amount); } catch (e) { batchError = e; }
            // A test label remains available while the batch quantity is being edited.
            if (batchError) { slots(entries, g, 0, from, 1); amount = 1; }
            var pages = Math.ceil((g.start - 1 + Math.min(amount, count(entries) - from + 1)) / g.capacity);
            state.page = Math.max(0, Math.min(state.page, pages - 1));
            var result = slots(entries, g, state.page, from, amount);
            if (state.step === 2) mountPreview('#sl-preview', result.cells, s, g);
            if (state.step === 3) mountPreview('#sl-print-sample', result.cells, s, g);
            $('#sl-summary').text(entries.length + ' ' + t('lang_sl_products_count', 'products') + ' · ' + result.amount + ' / ' + result.total + ' ' + t('lang_sl_labels_count', 'labels') + ' · ' + result.pages + ' ' + t('lang_sl_pages_count', 'pages'));
            $('#sl-layout-summary').text(s.paper === 'a4' ? g.columns + ' × ' + g.rows + ' · A4' : s.width + ' × ' + s.height + ' mm');
            $('#sl-page').text((state.page + 1) + ' / ' + result.pages);
            $('#sl-prev').prop('disabled', state.page === 0); $('#sl-next').prop('disabled', state.page === result.pages - 1);
            var output = currentPlacement(s) || g;
            $('#sl-job-paper').text(s.paper === 'a4' ? 'A4 · 210 × 297 mm' : output.width + ' × ' + output.height + ' mm');
            $('#sl-job-total').text(result.amount); $('#sl-job-pages').text(result.pages);
            printPlan(entries, result, from, s, g, editingCopies === true);
            var busy = !!(state.loading || state.printing);
            $('#sl-test').prop('disabled', busy);
            $('#sl-print').prop('disabled', busy || !!batchError);
            if (state.loading) $('#sl-status').text(t('lang_sl_wait_loading', 'Wait for products to finish loading.'));
            else if (state.printing) $('#sl-status').text(t('lang_sl_sending', 'Sending labels to the printer. Please wait.'));
            else if (batchError) $('#sl-status').text(batchError.message);
        } catch (e) { error(e); }
    }
    function setStep(step) {
        if (step < 0 || step > 3 || step > state.furthestStep + 1) return;
        if (step > 0 && (!chosen().length || state.loading || state.loadError)) return;
        if (step >= 2) {
            try {
                var s = settings(), g = geometry(s), entries = chosen();
                // Validate every selected item, including later pages; never hide a print failure behind a good first sheet.
                entries.forEach(function (e) {
                    if (!Number.isFinite(e.item.label_price)) throw Error(e.item.name + ': ' + (e.item.label_price_error || t('lang_sl_fixed_price', 'A fixed price is required.')));
                    if (s.percent) offerPrice(e.item, s.percent);
                    if (s.codeKind === 'qr') label(root.document, e.item, s, root.JsBarcode);
                    if (s.codeKind === 'barcode' && e.item.barcode_id) {
                        try { root.JsBarcode({}, String(e.item.barcode_id), { format: s.format }); }
                        catch (_) { throw Error(e.item.name + ': ' + t('lang_sl_barcode_format', 'The barcode does not match this format. Choose another format or switch off Show barcode.')); }
                    }
                });
                slots(entries, g, 0, Number($('#sl-from').val()), Number($('#sl-batch').val()));
            } catch (e) { error(e); return; }
        }
        state.step = step;
        state.furthestStep = Math.max(state.furthestStep, step);
        $('[data-sl-panel]').each(function () { this.hidden = Number(this.getAttribute('data-sl-panel')) !== step; });
        $('[data-sl-step]').removeAttr('aria-current').filter('[data-sl-step="' + step + '"]').attr('aria-current', 'step');
        $('#sl-back').prop('hidden', step === 0); $('#sl-print').prop('hidden', step !== 3); $('#sl-next-step').prop('hidden', step === 3)
            .text([t('lang_sl_choose_layout', 'Choose layout →'), t('lang_sl_preview_labels', 'Preview labels →'), t('lang_sl_print_settings', 'Print settings →')][step] || '');
        $('#view_print_lable .sl-body').scrollTop(0); refresh();
    }
    function renderRows() {
        var body = $('#sl-products').empty(), current = state.entries.filter(function (e) { return state.viewIds.includes(String(e.item._id)); });
        current.forEach(function (e, index) {
            var row = $('<div class="sl-product-row">'), checked = $('<input type="checkbox">').prop('checked', e.selected).attr('aria-label', t('lang_select', 'Select') + ' ' + e.item.name);
            checked.attr('id', 'sl-product-select-' + index);
            checked.on('change', function () { cancelBulk(); e.selected = this.checked; state.page = 0; state.furthestStep = 0; refresh(); });
            var name = $('<label>').attr('for', checked.attr('id')).css({ margin: 0, cursor: 'pointer' }).text(e.item.name).append($('<small>').text(e.item.barcode_id || t('lang_sl_no_barcode', 'No barcode')));
            row.css('cursor', 'pointer').on('click', function (event) {
                if ($(event.target).closest('input,label,button,a,select,textarea').length) return;
                checked.prop('checked', !checked.prop('checked')).trigger('change');
            });
            var money = Number.isFinite(e.item.label_price) ? (root.PosnicPro.local.get('currencySign') || '') + ' ' + e.item.label_price.toFixed(e.item.label_currency_digits ?? 2) : '—';
            var copies = $('<input type="number" min="1" max="999" class="sl-input">').val(e.copies).attr('aria-label', t('lang_print_copies', 'Copies') + ' ' + e.item.name);
            copies.on('change', function () { e.copies = Number(this.value); state.page = 0; state.furthestStep = 0; refresh(); });
            row.append(checked, name, $('<div class="sl-product-price">').text(money), copies); body.append(row);
        });
        if (!current.length) body.append($('<div class="sl-empty">').text(state.loading ? t('lang_sl_loading_products', 'Loading products…') : t('lang_sl_no_matches', 'No matching products.')));
        $('#sl-listed').text(state.productPage + ' / ' + state.totalPages + ' · ' + state.total + ' ' + t('lang_sl_products_count', 'products'));
        $('#sl-product-prev').prop('disabled', state.loading || state.productPage <= 1); $('#sl-product-next').prop('disabled', state.loading || state.productPage >= state.totalPages);
        $('#sl-product-note').text(t('lang_sl_none_automatic', 'Click a product row or checkbox to select or deselect it.'));
        refresh();
    }
    function request(params) {
        return new Promise(function (resolve, reject) {
            root.PosnicPro.get(params, function (r) { if (r && r.type === 'success') resolve(r.data); else reject(Error(r?.message || t('lang_sl_load_failed', 'Could not load product prices.'))); }, function () { reject(Error(t('lang_sl_load_failed', 'Could not load product prices.'))); });
        });
    }
    function remember(items, selected) {
        return items.map(function (item) {
            var existing = state.byId.get(String(item._id));
            if (existing) { existing.item = item; if (selected !== undefined) existing.selected = selected; return existing; }
            var entry = { item: item, selected: selected === true, copies: 1 }; state.entries.push(entry); state.byId.set(String(item._id), entry); return entry;
        });
    }
    function cancelBulk() {
        if (!state.bulkLoading) return;
        state.token++; state.bulkLoading = false; state.loading = false; state.completeKey = null;
        $('#sl-all').prop('disabled', false);
    }
    async function loadPage(page) {
        var token = ++state.token; state.loading = true; state.bulkLoading = false; state.loadError = null;
        state.productPage = page; renderRows();
        try {
            var data = await request({ url: 'items', data: { page: page, limit: 30, filters: JSON.stringify(filters()), label_pricing: 'true' } });
            if (state.token !== token) return;
            var current = remember(data.list || []);
            state.viewIds = current.map(function (e) { return String(e.item._id); });
            state.total = Number(data.total) || 0; state.totalPages = Math.max(1, Number(data.total_pages) || 1);
        } catch (e) { if (state.token === token) state.loadError = e; }
        finally { if (state.token === token) { state.loading = false; renderRows(); } }
    }
    async function loadAll() {
        if (state.loading) return;
        var token = ++state.token, query = filters(), key = JSON.stringify(query), loaded = [], expectedTotal;
        state.loading = true; state.bulkLoading = true; state.loadError = null; selectedCount();
        $('#sl-clear').prop('disabled', false);
        try {
            for (var page = 1, last = 1; page <= last; page++) {
                var data = await request({ url: 'items', data: { page: page, limit: 100, filters: key, label_pricing: 'true' } });
                if (state.token !== token) return;
                if (expectedTotal === undefined) expectedTotal = Number(data.total);
                if (Number(data.total) !== expectedTotal) throw Error(t('lang_sl_catalogue_changed', 'The catalogue changed while loading. Reload before printing.'));
                last = Number(data.total_pages) || 1; loaded = loaded.concat(data.list || []);
                $('#sl-product-note').text(t('lang_sl_loading_products', 'Loading products…') + ' ' + loaded.length + ' / ' + expectedTotal);
                if (loaded.length > 100000) throw Error(t('lang_sl_narrow_filter', 'Too many products. Narrow the Items filter before printing.'));
            }
            if (loaded.length !== expectedTotal || new Set(loaded.map(function (item) { return String(item._id); })).size !== loaded.length) throw Error(t('lang_sl_catalogue_changed', 'The catalogue changed while loading. Reload before printing.'));
            remember(loaded, true); state.completeKey = key; state.total = expectedTotal; state.furthestStep = 0;
        } catch (e) { if (state.token === token) state.loadError = e; }
        finally { if (state.token === token) { state.loading = false; state.bulkLoading = false; renderRows(); } }
    }
    function clear() {
        cancelBulk(); state.entries.forEach(function (e) { e.selected = false; }); state.page = 0; state.furthestStep = 0; state.loadError = null;
        setStep(0); renderRows();
    }
    function syncPreset(input) {
        var preset = $('.sl-text-preset[data-size="' + input.id + '"]');
        preset.val(Array.from(preset[0]?.options || []).some(o => o.value === input.value) ? input.value : '');
    }
    async function open(id) {
        // Promotional text belongs to this batch only.
        $('#sl-promo').prop('checked', false);
        $('#sl-percent').val('');
        $('#sl-offer-style').val('compare');
        $('#sl-message').val('');
        $('#sl-message-below').prop('checked', false);
        if (root.PosnicPro.printSettings) {
            try { await root.PosnicPro.printSettings.ready(); } catch (_) { /* Keep the existing local label choices offline. */ }
        }
        state.token++; state.entries = []; state.byId = new Map(); state.viewIds = []; state.step = 0; state.furthestStep = 0; state.page = 0; state.loading = false; state.bulkLoading = false; state.loadError = null; state.completeKey = null;
        state.total = 0; state.totalPages = 1; state.productPage = 1;
        // The wizard owns its visible search/category filters. Tenant scope remains enforced by the Items API.
        state.filters = {};
        $('#sl-search').val(''); $('#sl-category').val(''); $('#sl-from').val(1); $('#sl-batch').val(1); state.manualBatch = false; state.batchSelection = null; $('#sl-copies').val(1);
        $('#sl-paper').val('roll'); $('#sl-width').val(72); $('#sl-height').val(33); $('#sl-start').val(1);
        showRows(null); setPriceStyle(); setOrder(defaultOrder); $('#sl-discount').prop('checked', false);
        try {
            var saved = JSON.parse(root.localStorage.getItem('posnic.shelf-label-layout') || 'null');
            if (saved) {
                setPriceStyle(saved.priceStyle || {box: saved.discount === true && saved.mrp === true});
                showRows(saved.rows); setOrder(saved.contentOrder); $('#sl-discount').prop('checked', saved.discount === true);
                if (['a4', 'roll'].includes(saved.paper)) $('#sl-paper').val(saved.paper);
                ['width', 'height', 'margin', 'gap', 'start'].forEach(function (key) { if (Number.isFinite(saved[key])) $('#sl-' + key).val(saved[key]); });
                ['guides', 'date', 'mrp', 'shop'].forEach(function (key) { if (typeof saved[key] === 'boolean') $('#sl-' + key).prop('checked', saved[key]); });
                ['mfg', 'exp'].forEach(function (key) { if (typeof saved[key] === 'boolean') $('#' + key + '_checkbox').prop('checked', saved[key]); });
                $('#sl-code-kind').val(saved.codeKind || (saved.barcode === false ? 'none' : 'barcode'));
                $('#sl-photo').prop('checked', !!saved.photo);
                Object.entries({qrSource:'sl-qr-source',qrCustom:'sl-qr-custom',qrSize:'sl-qr-size',photoSide:'sl-photo-side',photoWidth:'sl-photo-width'}).forEach(function (pair) { if (saved[pair[0]] !== undefined) $('#' + pair[1]).val(saved[pair[0]]); });
                if (typeof saved.barcode === 'boolean') $('#sl-show-barcode').prop('checked', saved.barcode);
                if (typeof saved.barText === 'boolean') $('#sl-bar-text').prop('checked', saved.barText);
                if (saved.design) {
                    var d = saved.design;
                    ['name', 'price', 'shop', 'foot'].forEach(function (key) {
                        var scale = {name: 1.35, price: 2.6, shop: .75, foot: .75}[key];
                        $('#sl-' + key + '-size').val(d[key + 'Size'] ?? Math.round((d.fontSize || 12) * scale * 10) / 10);
                        $('#sl-' + key + '-bold').prop('checked', d[key + 'Bold'] ?? (key === 'name' || key === 'price' || (d.fontOptions || '').includes('bold')));
                    });
                    Object.entries({ font: 'font', fontSize: 'bar-fontSize', ink: 'line-color', background: 'background-color', format: 'barcodeLabelType', barWidth: 'bar-width', barHeight: 'bar-height', barMargin: 'bar-margin', textMargin: 'bar-text-margin', top: 'margin_top', bottom: 'margin_bottom', left: 'margin_left', right: 'margin_right' }).forEach(function (pair) { if (d[pair[0]] !== undefined) $('#' + pair[1]).val(d[pair[0]]); });
                    if (['left', 'center', 'right'].includes(d.align)) $('.text-align').removeClass('btn-primary').filter('[value="' + d.align + '"]').addClass('btn-primary');
                    $('.font-option').each(function () { $(this).toggleClass('btn-primary', typeof d.fontOptions === 'string' && d.fontOptions.split(' ').includes(this.value)); });
                }
            }
        } catch (_) { /* Use current controls if storage is unavailable. */ }
        var configured = root.PosnicPro.printSettings && root.PosnicPro.printSettings.documentProfile('product-label');
        if (configured) {
            $('#sl-paper').val(configured.paperSize === 'a4' ? 'a4' : 'roll');
            if (configured.paperSize === 'custom') { $('#sl-width').val(configured.widthMm); $('#sl-height').val(configured.heightMm); }
        }
        $('#document_width').val(Number($('#sl-width').val()) / 25.4); $('#document_height').val(Number($('#sl-height').val()) / 25.4);
        $('.sl-text-preset').each(function () { syncPreset($('#' + this.dataset.size)[0]); });
        $('#view_print_lable').modal('show'); setStep(0); renderRows(); loadPrinters();
        var scopeToken = state.token;
        root.PosnicPro.get({ url: 'categories/getCategoryAjaxList', data: 'query=' }, function (response) {
            if (!$('#view_print_lable').hasClass('show') || !response) return;
            var category = $('#sl-category').val(); $('#sl-category option:not(:first)').remove();
            (response.suggestions || []).forEach(function (item) { $('#sl-category').append($('<option>').val(item.id).text(item.name || item.value)); });
            $('#sl-category').val(category || '');
        });
        if (!id) { loadPage(1); return; }
        state.loading = true; renderRows();
        request({ url: 'items/' + id, data: { label_pricing: 'true' } }).then(function (item) {
            if (state.token !== scopeToken) return;
            remember([item], true); state.viewIds = [String(item._id)]; state.total = 1; state.loading = false; renderRows();
        }).catch(function (e) { if (state.token === scopeToken) { state.loading = false; state.loadError = e; refresh(); } });
    }
    async function print(test) {
        var printState = null;
        if (state.printing) return false;
        try {
            if (state.step !== 3) throw Error(t('lang_sl_review_first', 'Review the labels before printing.'));
            if (state.loading) throw Error(t('lang_sl_wait_loading', 'Wait for products to finish loading.'));
            if (state.loadError) throw state.loadError;
            var s = settings(), g = geometry(s), entries = chosen(), from = Number($('#sl-from').val()), amount = test ? 1 : Number($('#sl-batch').val());
            if (s.photo) {
                state.printing = true; $('#sl-print,#sl-test').prop('disabled', true);
                var photos = new Map();
                entries = await Promise.all(entries.map(async function (entry) {
                    var item = Object.assign({}, entry.item);
                    if (item.image) {
                        if (!photos.has(item.image)) photos.set(item.image, (async function (source) {
                            try {
                                var url = new URL(source, root.document.baseURI);
                                if (/^data:image\/(png|jpeg|webp|gif);base64,/i.test(url.href)) return url.href;
                                if (!['http:', 'https:'].includes(url.protocol)) return '';
                                var response = await root.fetch(url.href, { signal: AbortSignal.timeout(10000) });
                                if (!response.ok) return '';
                                var blob = await response.blob();
                                if (!/^image\/(png|jpeg|webp|gif)$/.test(blob.type) || blob.size > 10000000) return '';
                                return await new Promise(function (resolve) { var reader = new root.FileReader(); reader.onload = function () { resolve(reader.result); }; reader.onerror = function () { resolve(''); }; reader.readAsDataURL(blob); });
                            } catch (_) { return ''; }
                        })(item.image));
                        item.image = await photos.get(item.image);
                    }
                    return Object.assign({}, entry, {item:item});
                }));
            }
            var first = slots(entries, g, 0, from, amount), html = '';
            var placement = currentPlacement(s), paper = placement || g;
            for (var i = 0; i < first.pages; i++) {
                var page = sheet(root.document, slots(entries, g, i, from, amount).cells, s, root.JsBarcode);
                checkBatch(page, s, g);
                var pageHtml = page.outerHTML;
                html += placement ? placement.wrap(pageHtml) : pageHtml;
            }
            var printer = root.electronAPI && root.electronAPI.printer;
            if (printer && printer.print) {
                var name = $('#sl-printer').val();
                var outputMethod = $('#sl-print-method').val();
                var configured = root.PosnicPro.printSettings && root.PosnicPro.printSettings.documentProfile('product-label');
                if (!name && outputMethod !== 'save-pdf') throw Error('Choose a shelf-label printer.');
                var thermal = $('#sl-print-method').val() === 'thermal';
                var cutMode = $('#sl-cut-mode').val() || 'each';
                if (thermal && (s.paper !== 'roll' || paper.width > 72)) throw Error('For the 80 mm receipt printer, choose Label roll and a label width of 72 mm or less.');
                state.printing = true;
                $('#sl-print,#sl-test').prop('disabled', true);
                $('#sl-status').text('Sending labels to printer…');
                var documents = thermal ? Array.from({ length: first.pages }, function (_, page) {
                    var labelHtml = sheet(root.document, slots(entries, g, page, from, amount).cells, s, root.JsBarcode).outerHTML;
                    // Receipt insets shift a fixed 72 mm sheet and clip the last price on a 64 mm head.
                    // Keep the feed length while scaling the full design uniformly on that head.
                    return '<div class="rd-document" data-receipt-design="80" style="width:72mm;margin:0;container-type:inline-size;padding-inline:0!important">' +
                        '<div class="sl-roll-stock" style="display:grid;align-items:center;height:' + placement.height + 'mm">' +
                        placement.wrap(labelHtml) + '</div></div>';
                }) : [html];
                var printCss = css(s, g);
                if (thermal) printCss += '@container (max-width:65mm){.sl-roll-stock .sl-roll-page{transform-origin:left center;transform:scale(0.88888889)}}';
                if (placement) printCss += '@page{size:' + paper.width + 'mm ' + paper.height + 'mm;margin:0}' +
                    '.sl-roll-page:not(:last-child){break-after:page}.sl-roll-page .sl-sheet{break-after:auto}';
                for (var job = 0; job < documents.length; job++) {
                    var result = await printer.print('<!doctype html><html><head><meta charset="utf-8"><style>' + printCss + '</style></head><body>' + documents[job] + '</body></html>', {
                        printerName: name, pageSize: thermal ? '80mm' : { width: Math.round(paper.width * 1000), height: Math.round(paper.height * 1000) },
                        outputMethod: outputMethod === 'driver' ? 'html' : outputMethod,
                        thermalRaster: thermal, cut: cutMode === 'each' || (cutMode === 'batch' && job === documents.length - 1), exactPageSize: true, silent: true, copies: !test && configured ? configured.copies : 1, landscape: placement?.angle ? false : configured ? configured.landscape : false,
                        productLabel: true, fitLabelWidth: !!configured && configured.scaling === 'shrink',
                        printBackground: true, margins: { marginType: 'none' }
                    });
                    if (result && result.cancelled) { $('#sl-status').text(PosnicPro.i18n.t('lang_cancelled_nothing_was_submitted', 'Cancelled. Nothing was submitted.')); return false; }
                    if (result && result.pending) {
                        // Windows may finish later. Stop the batch without claiming delivery.
                        var progress = thermal && documents.length > 1
                            ? t('lang_sl_label_position', 'Label {current} of {total}').replace('{current}', job + 1).replace('{total}', documents.length) + ' — '
                            : '';
                        var reason = result.error && result.error !== result.status ? result.error + '. ' : '';
                        printState = 'pending';
                        $('#sl-status').text(progress + reason +
                            t('lang_sl_pending', 'Print job pending. Check the printer and queue before printing again.'));
                        return false;
                    }
                    if (!result || !result.success) throw Error((result && result.error || 'Labels could not be sent to the printer.') +
                        (thermal ? ' ' + job + ' earlier label(s) were sent; check the printer before retrying.' : ''));
                }
                try { root.localStorage.setItem('posnic.shelf-label-printer.' + s.paper, name); root.localStorage.setItem('posnic.shelf-label-method.' + s.paper, outputMethod); } catch (_) {}
                printState = 'sent';
                $('#sl-status').text(outputMethod === 'save-pdf' ? PosnicPro.i18n.t('lang_pdf_saved', 'PDF saved.') : PosnicPro.i18n.t('lang_sent_2', 'Sent ') + first.amount + ' label(s) to ' + name + '. Check the printed output.');
            } else {
                if (typeof root.printJS !== 'function') throw Error(t('lang_sl_browser_unavailable', 'The browser print component is unavailable. Reload this page and try again.'));
                root.printJS({ printable: html, type: 'raw-html', style: css(s, g, true), scanStyles: false, documentTitle: t('lang_shelf_label_products', 'Shelf / product labels') });
            }
        } catch (e) { error(e); }
        finally {
            state.printing = false;
            var message = $('#sl-status').text();
            refresh();
            if (message) $('#sl-status').attr('data-print-state', printState).text(message);
        }
        return false;
    }
    async function loadPrinters(requestedMethod) {
        var printer = root.electronAPI && root.electronAPI.printer;
        var desktop = !!(printer && printer.print && printer.list);
        $('#sl-desktop-printer').prop('hidden', !desktop);
        if (desktop && !$('#sl-rotation').length) {
            $('#sl-placement-basic').html(placementFields('sl-', false));
            $('#sl-placement-extra').html(placementFields('sl-', true));
        }
        $('#sl-browser-print-help').prop('hidden', desktop);
        var explicitMethod = ['thermal', 'driver'].includes(requestedMethod);
        if (!$('#sl-print-method option[value="pdf"]').length) $('#sl-print-method').append($('<option>').val('pdf').text('PDF · printer driver'), $('<option>').val('save-pdf').text('PDF · save to file'));
        $('#sl-print-method').val(explicitMethod ? requestedMethod : 'driver'); $('#sl-thermal-help').prop('hidden', requestedMethod !== 'thermal');
        if (!desktop) return;
        var paper = $('#sl-paper').val(), saved = '';
        try { saved = root.localStorage.getItem('posnic.shelf-label-printer.' + paper) || ''; } catch (_) {}
        $('#sl-printer').empty().append($('<option>').val('').text(PosnicPro.i18n.t('lang_choose_a_printer', 'Choose a printer')));
        try {
            var printers = await printer.list();
            if ($('#sl-paper').val() !== paper) return;
            printers.forEach(function (p) { $('#sl-printer').append($('<option>').val(p.name).text(p.displayName || p.name)); });
            if (printers.some(function (p) { return p.name === saved; })) $('#sl-printer').val(saved);
            try { if (!explicitMethod && paper === 'roll' && root.localStorage.getItem('posnic.shelf-label-method.' + paper) === 'thermal') { $('#sl-print-method').val('thermal'); $('#sl-thermal-help').prop('hidden', false); } } catch (_) {}
            var configured = root.PosnicPro.printSettings && root.PosnicPro.printSettings.documentProfile('product-label');
            if (configured && !explicitMethod) {
                $('#sl-printer').val(printers.some(function (p) { return p.name === configured.printerName; }) ? configured.printerName : '');
                $('#sl-print-method').val(configured.method === 'html' ? 'driver' : configured.method);
                $('#sl-thermal-help').prop('hidden',true);
            }
            restorePlacement('sl-', $('#sl-printer').val());
            refresh();
        } catch (_) { $('#sl-status').text(PosnicPro.i18n.t('lang_could_not_load_printers_check_the_connecti', 'Could not load printers. Check the connection and refresh printers.')); }
    }
    function init() {
        if (!root.jQuery || !root.document) return;
        $(root.document).on('click', '[data-sl-step]', function () { setStep(Number(this.getAttribute('data-sl-step'))); });
        $(root.document).on('click', '#sl-next-step', function () { setStep(state.step + 1); });
        $(root.document).on('click', '#sl-back', function () { setStep(state.step - 1); });
        $(root.document).on('change', '#sl-printer', function () { restorePlacement('sl-', this.value); refresh(); });
        $(root.document).on('change', '#sl-placement select,#sl-placement input', function () {
            var name = $('#sl-printer').val();
            if (!name || $('#sl-paper').val() !== 'roll') return;
            try {
                currentPlacement(settings());
                savePlacement(name, readPlacement('sl-'));
            } catch (e) { error(e); }
        });
        $(root.document).on('input change', '#view_print_lable input:not(#sl-search):not(#sl-all):not(#sl-page-all):not(#sl-category),#view_print_lable select:not(#sl-category):not(#sl-preset),#view_print_lable textarea', function () {
            if (this.closest('#sl-plan-products')) return;
            if (this.dataset.style === 'size') this.dataset.autoSize = 'false';
            if (this.id === 'sl-batch') state.manualBatch = true;
            if (this.id === 'sl-width' || this.id === 'sl-height') { $('#document_width').val(Number($('#sl-width').val()) / 25.4); $('#document_height').val(Number($('#sl-height').val()) / 25.4); }
            if (state.step === 1) state.furthestStep = 1;
            state.page = 0; refresh();
            if (state.step === 1 && typeof root.newBarcode === 'function') root.newBarcode();
        });
        $(root.document).on('click', '#view_print_lable .text-align,#view_print_lable .font-option', function () {
            if ($(this).hasClass('text-align')) $('#view_print_lable .text-align').removeClass('btn-primary').filter(this).addClass('btn-primary');
            else $(this).toggleClass('btn-primary');
            state.furthestStep = 1;
            if (typeof root.newBarcode === 'function') root.newBarcode();
            refresh();
        });
        $(root.document).on('shown.bs.modal', '#view_print_lable', refresh);
        $(root.document).on('hidden.bs.modal', '#view_print_lable', function () { state.token++; state.loading = false; state.bulkLoading = false; clearTimeout(searchTimer); });
        $(root.document).on('change', '#sl-all', function () { if (this.checked) loadAll(); else clear(); });
        $(root.document).on('change', '#sl-page-all', function () { cancelBulk(); var selected = this.checked; state.entries.forEach(function (e) { if (state.viewIds.includes(String(e.item._id))) e.selected = selected; }); state.furthestStep = 0; renderRows(); });
        $(root.document).on('click', '#sl-clear', clear);
        $(root.document).on('click', '#sl-apply-copies', function () { var n = Number($('#sl-copies').val()); if (!Number.isInteger(n) || n < 1 || n > 999) return error(Error(t('lang_sl_valid_copies', 'Copies must be between 1 and 999.'))); chosen().forEach(function (e) { e.copies = n; }); state.furthestStep = 0; renderRows(); });
        $(root.document).on('input', '#sl-search', function () { cancelBulk(); clearTimeout(searchTimer); searchTimer = setTimeout(function () { state.completeKey = null; loadPage(1); }, 250); });
        $(root.document).on('keydown', '#sl-search', function (e) { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchTimer); loadPage(1); } });
        $(root.document).on('change', '.sl-text-preset', function () {
            var field = $('#' + this.dataset.size);
            if (this.value) field.val(this.value).trigger('input');
            else field.trigger('focus').trigger('select');
        });
        $(root.document).on('input', '#sl-name-size,#sl-price-size,#bar-fontSize', function () { syncPreset(this); });
        $(root.document).on('change', '#sl-category', function () { cancelBulk(); state.completeKey = null; loadPage(1); });
        $(root.document).on('click', '#sl-product-prev,#sl-product-next', function () { loadPage(state.productPage + (this.id === 'sl-product-next' ? 1 : -1)); });
        $(root.document).on('click', '#sl-prev,#sl-next', function () { state.page += this.id === 'sl-next' ? 1 : -1; refresh(); });
        $(root.document).on('click', '#sl-test', function () { print(true); });
        $(root.document).on('click', '#sl-print', function () { print(false); });
        $(root.document).on('change', '#sl-paper', function () { $('#sl-preset').val(this.value === 'a4' ? 'a4' : 'thermal80').trigger('change'); loadPrinters(); });
        $(root.document).on('click', '#sl-one-each', function () { chosen().forEach(function (e) { e.copies = 1; }); $('#sl-from').val(1); state.page = 0; renderRows(); });
        $(root.document).on('click', '#sl-edit-products', function () { setStep(0); renderRows(); });
        $(root.document).on('change', '#sl-preset', function () {
            var preset = presets[this.value];
            if (!preset) { choiceCards(); $('#sl-width').trigger('focus'); return; }
            ['paper', 'width', 'height', 'margin', 'gap'].forEach(function (field) { if (preset[field] !== undefined) $('#sl-' + field).val(preset[field]); });
            $('#sl-start').val(1);
            $('#document_width').val(preset.width / 25.4); $('#document_height').val(preset.height / 25.4);
            state.page = 0; state.furthestStep = 1;
            refresh();
        });
        $(root.document).on('click', '#sl-refresh-printers', loadPrinters);
        $(root.document).on('click', '#sl-content-order [data-move]', function () {
            var row = $(this).closest('[data-label-part]'), direction = Number(this.dataset.move);
            if (direction < 0) row.prev().before(row); else row.next().after(row);
            setOrder($('#sl-content-order > [data-label-part]').map(function () { return this.dataset.labelPart; }).get()); refresh();
        });
        $(root.document).on('change', '#sl-discount', function () {
            if (this.checked) $('#sl-mrp').prop('checked', true);
            refresh();
        });
        $(root.document).on('change', '#sl-rows-enabled', function () {
            if (this.checked && !$('#sl-row-fields').children().length) showRows(rowPreset(1));
            $('#sl-name-size').closest('fieldset').prop('hidden', this.checked);
            $('#sl-row-editor').prop('hidden', !this.checked);
            $('#sl-content-order').prop('hidden', this.checked);
            refresh();
        });
        $(root.document).on('change', '#sl-row-slot', rowSlot);
        $(root.document).on('click', '#sl-save-row', function () {
            try {
                root.localStorage.setItem(slotKey(), JSON.stringify(readRows()));
                rowSlot();
                $('#sl-slot-status').text(t('lang_saved','Saved.'));
            } catch (_) { $('#sl-slot-status').text(t('lang_changes_not_saved','Changes were not saved.')); }
        });
        $(root.document).on('click', '#sl-apply-row', function () {
            var layout = rowSlot();
            if (!layout) return;
            showRows(layout);
            if (layout.retail) $('#sl-shop,#sl-mrp,#sl-discount').prop('checked', true);
            state.furthestStep = 1; refresh();
        });
        $(root.document).on('click', '[data-sl-retail]', function () {
            showRows(retailRows(this.dataset.slRetail));
            $('#sl-shop,#sl-mrp,#sl-discount').prop('checked', true);
            state.furthestStep = 1;
            refresh();
        });
        $(root.document).on('click', '[data-sl-columns]', function () {
            showRows(rowPreset(Number(this.dataset.slColumns)));
            $('#sl-shop,#sl-mrp,#sl-discount').prop('checked', true);
            state.furthestStep = 1; refresh();
        });
        $(root.document).on('click', '#sl-row-fields button', function () {
            var button = $(this), line = button.closest('[data-field]');
            if (this.dataset.shift) {
                if (this.dataset.shift === '-1') line.prev().before(line);
                else line.next().after(line);
                moveLimits();
                (this.disabled ? line.find('button:enabled').first() : button).trigger('focus');
            } else button.attr('aria-pressed', String(button.attr('aria-pressed') !== 'true'));
            state.furthestStep = 1; refresh();
        });
        $(root.document).on('click', '[data-label-template]', function () {
            showRows(null);
            var kind = this.dataset.labelTemplate;
            $('#sl-promo').prop('checked', false);
            setOrder(kind === 'standard' ? defaultOrder : ['shop', 'name', 'price', 'code', 'details']);
            $('#sl-shop').prop('checked', kind !== 'standard');
            $('#sl-mrp,#sl-discount').prop('checked', kind === 'offer');
            $('#sl-code-kind').val(kind === 'qr' ? 'qr' : 'barcode').trigger('change');
        });
        $(root.document).on('change', '#sl-code-kind', function () { $('#sl-show-barcode').prop('checked', this.value === 'barcode'); refresh(); });
        $(root.document).on('change', '#sl-show-barcode', function () { $('#sl-code-kind').val(this.checked ? 'barcode' : 'none'); refresh(); });
        $(root.document).on('change', '#sl-print-method', function () { $('#sl-thermal-help').prop('hidden', this.value !== 'thermal'); try { root.localStorage.setItem('posnic.shelf-label-method.' + $('#sl-paper').val(), this.value); } catch (_) {} refresh(); });
        $(root).on('resize', function () { if (state.step > 0) refresh(); });
    }
    init();
    return { placementFields, restorePlacement, readPlacement, savePlacement, rollPlacement, geometry: geometry, count: count, slots: slots, css: css, label: label, sheet: sheet, open: open, print: print, refresh: refresh };
});
