// Shared by the Classic and Modern document actions. No page, router or editor state.
PosnicPro.documentPdf = {
    _real: function (v) {
        var t = String(v == null ? '' : v).trim();
        if (!t) { return ''; }
        var placeholder = [
            'not provided', 'not available', 'not set', 'n/a', 'na', 'nil',
            'none', 'null', 'undefined', '-', '--', '.', 'xxx', 'test'
        ];
        return placeholder.indexOf(t.toLowerCase()) === -1 ? t : '';
    },
    _seller: function () {
        /* _real, not `|| ''`: this feeds the PDF, and a placeholder printed on
           a customer-facing document is worse than a blank line. */
        var real = PosnicPro.documentPdf._real;
        return {
            name: PosnicPro.local.get('branchname') || '',
            address: real(PosnicPro.local.get('branchaddress')),
            phone: real(PosnicPro.local.get('branchphone')),
            email: real(PosnicPro.local.get('branchemail')),
            gstin: real(PosnicPro.local.get('branchgstin')),
            taxLabel: window.PosnicReceiptDesign?.countryCode?.({}, PosnicPro.local.get('country_setting')) === 'KE' ? 'KRA PIN' : (PosnicPro.local.get('gst_action') === 'enable' ? PosnicPro.i18n.t('lang_gstin', 'GSTIN') : PosnicPro.i18n.t('lang_tax_id', 'Tax ID')),
            signature: PosnicPro.local.get('quotesignature') || ''
        };
    },
    _taxBreakup: function (lines, amountOf) {
        var groups = Object.create(null), order = [];
        (lines || []).forEach(function (l) {
            var amt = amountOf(l);
            if (!(amt > 0)) { return; }
            var name = String(l.tax_name || '').trim();
            var rate = Number(l.tax_value) || 0;
            var label = name || 'Tax';
            if (!/\d/.test(label) && rate > 0) { label += ' ' + rate + '%'; }
            if (!groups[label]) { groups[label] = 0; order.push(label); }
            groups[label] += amt;
        });
        var r2 = function (n) { return Math.round(n * 100) / 100; };
        var gstOn = PosnicPro.local.get('gst_action') === 'enable';
        var rows = [];
        order.forEach(function (label) {
            var amt = r2(groups[label]);
            var m = gstOn && /^\s*gst\b/i.test(label) && !/[cs]gst|igst/i.test(label)
                ? label.match(/([\d.]+)\s*%/) : null;
            if (m) {
                var half = r2(amt / 2);
                var halfRate = Number(m[1]) / 2;
                rows.push({ label: PosnicPro.i18n.t('lang_cgst_tax_receiving', 'CGST ') + halfRate + '%', amount: half });
                rows.push({ label: PosnicPro.i18n.t('lang_sgst_tax_receiving', 'SGST ') + halfRate + '%', amount: r2(amt - half) });
            } else {
                rows.push({ label: label, amount: amt });
            }
        });
        return rows;
    },
    _markupNote: function (l, show, money) {
        if (show !== true || !l.markup) { return ''; }
        return PosnicPro.i18n.t('lang_quote_markup_breakdown', 'Base {base} + {percent}% markup (+{amount} on this line)')
            .replace('{base}', money(l.base_unit_price)).replace('{percent}', Number(l.markup.value))
            .replace('{amount}', money(l.markup.computed));
    },
    // The built-in PDF fonts only cover Western text. Use the till's
    // browser to shape other scripts at print resolution, keeping a Unicode
    // replacement string for PDF readers and the page's accessible label.
    _pageText: function (doc) {
        var canvas, ctx, segmenter;
        var px = 12; // pixels per millimetre, about 305 dpi
        var special = function (value) { return /[^\x20-\x7e\xa0-\xff]/.test(value); };
        var characters = function (text) {
            if (!special(text) || !Intl.Segmenter) return Array.from(text);
            if (!segmenter) segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
            return Array.from(segmenter.segment(text), function (part) { return part.segment; });
        };
        var font = function () {
            if (!canvas) {
                canvas = document.createElement('canvas');
                ctx = canvas.getContext('2d');
            }
            ctx.font = (doc.getFont().fontStyle === 'bold' ? 'bold ' : '') +
                (doc.getFontSize() * 25.4 / 72 * px) + 'px sans-serif';
        };
        var width = function (value) {
            if (!special(value)) return doc.getTextWidth(value);
            font();
            return ctx.measureText(value).width / px;
        };
        var wrap = function (value, limit) {
            if (!special(value)) return doc.splitTextToSize(value, limit);
            if (/[\r\n]/.test(value)) return value.split(/\r\n?|\n/).flatMap(function (part) {
                return part ? wrap(part, limit) : [''];
            });
            var lines = [], line = '';
            value.split(/\s+/).forEach(function (word) {
                var next = line ? line + ' ' + word : word;
                if (width(next) <= limit) { line = next; return; }
                if (line) lines.push(line);
                line = '';
                characters(word).forEach(function (ch) {
                    if (line && width(line + ch) > limit) { lines.push(line); line = ''; }
                    line += ch;
                });
            });
            if (line) lines.push(line);
            return lines;
        };
        var pages = [];
        doc.documentPageText = pages;
        function write(value, x, y, options) {
            if (Array.isArray(value)) {
                value.forEach(function (line, i) {
                    write(line, x, y + i * doc.getFontSize() * 25.4 / 72 * 1.15, options);
                });
                return;
            }
            var index = doc.internal.getNumberOfPages() - 1;
            if (!pages[index]) pages[index] = [];
            pages[index].push(value);
            if (!special(value)) { doc.text(value, x, y, options); return; }
            font();
            var metrics = ctx.measureText(value);
            var ascent = Math.ceil(metrics.actualBoundingBoxAscent) + 3;
            var descent = Math.ceil(metrics.actualBoundingBoxDescent) + 3;
            var pad = 4;
            canvas.width = Math.ceil(metrics.width) + pad * 2;
            canvas.height = ascent + descent;
            font();
            ctx.fillStyle = doc.getTextColor();
            ctx.textAlign = 'left';
            ctx.direction = /^[^\p{Letter}]*[\u0590-\u08ff]/u.test(value) ? 'rtl' : 'ltr';
            ctx.fillText(value, pad, ascent);
            var align = options && options.align;
            var left = x - (align === 'right' ? metrics.width : align === 'center' ? metrics.width / 2 : 0) / px;
            var utf16 = 'FEFF';
            for (var i = 0; i < value.length; i++) utf16 += value.charCodeAt(i).toString(16).padStart(4, '0');
            doc.internal.write('/Span << /ActualText <' + utf16 + '> >> BDC');
            doc.text(' ', left, y, { renderingMode: 'invisible' });
            doc.addImage(canvas, 'PNG', left - pad / px, y - ascent / px, canvas.width / px, canvas.height / px, undefined, 'FAST');
            doc.internal.write('EMC');
        }
        return { width: width, wrap: wrap, characters: characters, write: write };
    },
    _buildPdf: function (C, q, seller, logo, opts) {
      var o = opts || null;
      var paper = o && ['a4', 'a5', 'letter'].indexOf(o.paperSize) !== -1 ? o.paperSize : 'a4';
      var doc = new C({ unit: 'mm', format: paper, orientation: 'portrait' });
        var type = PosnicPro.documentPdf._pageText(doc);
        var W = paper === 'a5' ? 148 : paper === 'letter' ? 215.9 : 210;
        var H = paper === 'a5' ? 210 : paper === 'letter' ? 279.4 : 297;
        var compact = paper === 'a5', M = compact ? 10 : 16, R = W - M, bottom = H - 19;
        var identityWidth = compact ? R - M : 104;
        var y = M + 2;
        var totalAlias = typeof doc.getNumberOfPages === 'function' ? '{tp}' : '{tp}';
        var txt = function (t) {
          return String(t == null ? '' : t)
            .replace(/\u20b9\s?/g, 'Rs ').replace(/\u20ac\s?/g, 'EUR ').replace(/\u00a3\s?/g, 'GBP ')
            .replace(/\s+/g, ' ').trim();
        };
        var money = function (n) {
          return PosnicPro.documentPdf._pdfMoney(n, o && o.currency);
        };
        var dmy = function (v) {
          if (!v) { return ''; }
          var d = new Date(v);
          if (isNaN(d)) { return ''; }
          var p = function (x) { return (x < 10 ? '0' : '') + x; };
          return p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + d.getFullYear();
        };
        var pageFooter = function () {
          doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(140, 148, 160);
          type.write(type.wrap(txt(o && o.number ? o.number : q.quote_id) + '  -  ' + txt(seller.name), R - M - 35).slice(0, 2), M, H - 8);
          type.write('Page ' + doc.internal.getNumberOfPages() + ' of ' + totalAlias, R, H - 8, { align: 'right' });
        };
        var ensure = function (h) {
          if (y + h <= bottom) return;
          var style = doc.getFont().fontStyle, size = doc.getFontSize(), color = doc.getTextColor();
          pageFooter(); doc.addPage(); y = M + 2;
          doc.setFont('helvetica', style); doc.setFontSize(size); doc.setTextColor(color);
        };

        /* header band: seller identity left, document identity right */
        var leftY = y;
        if (logo && logo.data) {
          var lw = 30, lh = 12;
          if (logo.w && logo.h) {
            var r0 = Math.min(30 / logo.w, 12 / logo.h);
            lw = logo.w * r0; lh = logo.h * r0;
          }
          try { doc.addImage(logo.data, 'PNG', M, leftY, lw, lh); leftY += lh + 4; } catch (e) { /* no logo */ }
        }
        doc.setFont('helvetica', 'bold'); doc.setFontSize(12.5); doc.setTextColor(26, 32, 44);
        var nameLines = type.wrap(txt(seller.name), identityWidth).slice(0, 2);
        nameLines.forEach(function (ln) { type.write(ln, M, leftY + 4); leftY += 5.8; });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(103, 112, 127);
        /* filter(Boolean): splitTextToSize('') yields [''], and an empty line
           still costs 4.3mm of header. No address means no gap either. */
        type.wrap(txt(seller.address), identityWidth).filter(Boolean).slice(0, 2).forEach(function (ln) {
          type.write(ln, M, leftY + 3.5); leftY += 4.3;
        });
        var contact = [seller.phone, seller.email].filter(Boolean).map(txt).join('  -  ');
        if (contact) { type.wrap(contact, identityWidth).forEach(function (ln) { type.write(ln, M, leftY + 3.5); leftY += 4.3; }); }
        var taxLabel = seller.taxLabel || 'GSTIN';
        if (seller.gstin) { type.write(taxLabel + ': ' + txt(seller.gstin), M, leftY + 3.5); leftY += 4.3; }

        var rightY = compact ? leftY + 5 : y;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.setTextColor(45, 55, 72);
        type.write(o && o.title ? o.title : PosnicPro.i18n.t('lang_quotation', 'QUOTATION'), R, rightY + 6, { align: 'right' });
        doc.setFontSize(10.5); doc.setTextColor(26, 32, 44);
        type.write(txt(o && o.number ? o.number : q.quote_id), R, rightY + 12.5, { align: 'right' });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(103, 112, 127);
        if (o && o.headLines) {
          /* the generalized head: any number of small lines, then a stamp */
          var ry = rightY + 17.5;
          o.headLines.forEach(function (ln) { if (ln) { type.wrap(txt(ln), compact ? R - M : 70).forEach(function (line) { type.write(line, R, ry, { align: 'right' }); ry += 4; }); } });
          if (o.stamp) {
            doc.setFont('helvetica', 'bold');
            type.write(String(o.stamp).toUpperCase(), R, ry + 0.5, { align: 'right' });
            ry += 4.5;
          }
          y = Math.max(leftY + 3, ry - 1);
        } else {
          type.write('Date: ' + dmy(q.created_date), R, rightY + 17.5, { align: 'right' });
          if (q.valid_until && !isNaN(new Date(q.valid_until))) { type.write('Valid till: ' + new Date(q.valid_until).toISOString().slice(0, 10).split('-').reverse().join('/'), R, rightY + 21.5, { align: 'right' }); }
          if (q.status && q.status !== 'open') {
            doc.setFont('helvetica', 'bold');
            type.write(String(q.status).toUpperCase(), R, rightY + 26, { align: 'right' });
          }

          y = Math.max(leftY + 3, rightY + 25);
        }
        doc.setDrawColor(45, 55, 72); doc.setLineWidth(0.6);
        doc.line(M, y, R, y);
        y += 7;

        /* bill to */
        doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(138, 148, 166);
        type.write('BILL TO', M, y);
        y += 5;
        doc.setFontSize(10.5); doc.setTextColor(26, 32, 44);
        type.wrap(txt(q.customer_name || 'Walk-in customer'), R - M).forEach(function (ln) { type.write(ln, M, y); y += 4.6; });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(103, 112, 127);
        if (q.customer_address) {
          type.wrap(txt(q.customer_address), R - M).forEach(function (ln) {
            type.write(ln, M, y); y += 4.3;
          });
        }
        var cLine = [q.customer_phone ? 'Phone: ' + txt(q.customer_phone) : '',
          q.customer_gstin ? taxLabel + ': ' + txt(q.customer_gstin) : ''].filter(Boolean).join('   ');
        if (cLine) { type.wrap(cLine, R - M).forEach(function (ln) { type.write(ln, M, y); y += 4.3; }); }
        if (q.customer_email) { type.wrap(txt(q.customer_email), R - M).forEach(function (ln) { type.write(ln, M, y); y += 4.3; }); }
        y += 4;

        /* items table: fixed professional columns */
        var colIdx = compact ? 7 : 9, colQty = compact ? 12 : 16, colPrice = compact ? 25 : 28, colAmt = compact ? 28 : 31;
        var tableW = R - M;
        var colItem = tableW - colIdx - colQty - colPrice - colAmt;
        var xIdx = M, xItem = M + colIdx, xQty = xItem + colItem, xPrice = xQty + colQty, xAmt = xPrice + colPrice;
        var padY = 2.1, lineH = 4.1;
        var chunkFit = function (t, wAvail) {
          var out = [], cur = '';
          type.characters(t).forEach(function (ch) {
            if (cur && type.width(cur + ch) > wAvail) { out.push(cur); cur = ch; }
            else { cur += ch; }
          });
          if (cur) { out.push(cur); }
          return out.length ? out : [''];
        };
        var tableHead = function () {
          doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(45, 55, 72);
          type.write('#', xIdx, y + 4);
          type.write('ITEM', xItem, y + 4);
          type.write('QTY', xQty + colQty - 1, y + 4, { align: 'right' });
          type.write('UNIT PRICE', xPrice + colPrice - 1, y + 4, { align: 'right' });
          type.write('AMOUNT', xAmt + colAmt, y + 4, { align: 'right' });
          doc.setDrawColor(45, 55, 72); doc.setLineWidth(0.4);
          doc.line(M, y + 6, R, y + 6);
          y += 6;
        };
        ensure(24);
        tableHead();
        (q.items || []).forEach(function (l, i) {
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.8);
          var wAvail = colItem - 4;
          var lines = [];
          type.wrap(txt(l.item_name), wAvail).forEach(function (ln) {
            if (type.width(ln) <= wAvail) { lines.push(ln); }
            else { chunkFit(ln, wAvail).forEach(function (p2) { lines.push(p2); }); }
          });

          /* description + a per-line discount note ride under the name, gray */
          var subText = txt(l.description || '');
          var markupNote = PosnicPro.documentPdf._markupNote(l, q.show_markup, money);
          if (markupNote) { subText += (subText ? '  -  ' : '') + markupNote; }
          if (l.discount && l.discount.value > 0) {
            var dNote = l.discount.type === 'percent' ? l.discount.value + '% off' : money(l.discount.value) + ' off';
            subText = subText ? subText + '  -  ' + dNote : dNote;
          }
          if (Number(l.tax_value) > 0) {
            var tName = txt(l.tax_name || 'Tax');
            if (tName.indexOf(l.tax_value + '%') === -1) { tName += ' ' + l.tax_value + '%'; }
            var tNote = tName + (l.tax_type === 'exclusive' ? ' added' : ' incl.');
            subText = subText ? subText + '  -  ' + tNote : tNote;
          }
          var subLines = [];
          if (subText) {
            doc.setFontSize(7.6);
            type.wrap(subText, wAvail).forEach(function (ln) {
              if (type.width(ln) <= wAvail) { subLines.push(ln); }
              else { chunkFit(ln, wAvail).forEach(function (p2) { subLines.push(p2); }); }
            });

            doc.setFontSize(8.8);
          }
          var rowHeight = lines.length * lineH + subLines.length * 3.6 + padY * 2;
          function nextSheet() { pageFooter(); doc.addPage(); y = M + 2; tableHead(); }
          if (y + rowHeight > bottom && (rowHeight <= bottom - M - 8 || y + lineH + 2 * padY > bottom)) nextSheet();
          // Amounts occur only once, including on very long custom items.
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.8); doc.setTextColor(26, 32, 44);
          var base = y + padY + lineH * 0.78;
          type.write(String(i + 1), xIdx, base);
          type.write(String(l.qty), xQty + colQty - 1, base, { align: 'right' });
          type.write(money(l.unit_price), xPrice + colPrice - 1, base, { align: 'right' });
          type.write(money(l.line_total), xAmt + colAmt, base, { align: 'right' });
          y += padY;
          function itemText(text, height, small) {
            if (y + height + padY > bottom) { nextSheet(); y += padY; }
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(small ? 7.6 : 8.8);
            doc.setTextColor(small ? 92 : 26, small ? 101 : 32, small ? 118 : 44);
            type.write(text, xItem, y + height * 0.78);
            y += height;
          }
          lines.forEach(function (ln) { itemText(ln, lineH, false); });
          subLines.forEach(function (ln) { itemText(ln, 3.6, true); });
          y += padY;
          doc.setDrawColor(228, 232, 238); doc.setLineWidth(0.12);
          doc.line(M, y, R, y);
        });

        /* totals: right-hand block */
        var totX = R - 66;
        ensure(26);
        y += 3;
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(70, 78, 92);
        type.write('Subtotal', totX, y + 4);
        type.write(money(q.subtotal), R, y + 4, { align: 'right' });
        y += 6;
        if (q.discount && Number(q.discount.computed) > 0) {
          var dLabel = 'Discount' + (q.discount.type === 'percent' ? ' (' + q.discount.value + '%)' : '');
          type.write(dLabel, totX, y + 4);
          type.write('-' + money(q.discount.computed), R, y + 4, { align: 'right' });
          y += 6;
        }
        function adjustment(label, amount) {
          var available = R - totX - type.width(amount) - 4;
          var parts = type.wrap(txt(label), Math.max(available, 25));
          var separate = available < 25;
          ensure((parts.length + (separate ? 1 : 0)) * 4.5 + 4);
          parts.forEach(function (line) { type.write(line, totX, y + 4); y += 4.5; });
          if (separate) y += 4.5;
          type.write(amount, R, y - 0.5, { align: 'right' });
          y += 1.5;
        }
        (q.charges || []).forEach(function (c) {
          adjustment(c.name, (c.sign === -1 ? '-' : '') + money(c.computed));
        });
        if (Number(q.tax_total) > 0) {
          var taxRows = PosnicPro.documentPdf._taxBreakup(q.items, function (l) { return Number(l.tax_amount) || 0; });
          if (!taxRows.length) { taxRows = [{ label: PosnicPro.i18n.t('lang_module_tax', 'Tax'), amount: Number(q.tax_total) }]; }
          taxRows.forEach(function (t) {
            adjustment(t.label, money(t.amount));
          });
        }
        ensure(15 + (o && o.afterTotal ? o.afterTotal.length * 6 : 0));
        doc.setDrawColor(45, 55, 72); doc.setLineWidth(0.4);
        doc.line(totX, y + 1.5, R, y + 1.5);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(26, 32, 44);
        type.write('TOTAL', totX, y + 8);
        type.write(money(q.total), R, y + 8, { align: 'right' });
        y += 14;
        /* an invoice says what was paid and what is still due, under the total */
        if (o && o.afterTotal && o.afterTotal.length) {
          o.afterTotal.forEach(function (row) {
            ensure(8);
            doc.setFont('helvetica', row.bold ? 'bold' : 'normal'); doc.setFontSize(9.5); doc.setTextColor(row.bold ? 26 : 70, row.bold ? 32 : 78, row.bold ? 44 : 92);
            type.write(txt(row.label), totX, y + 2);
            type.write(txt(row.value), R, y + 2, { align: 'right' });
            y += 6;
          });
          y += 2;
        }

        /* payment, bank, terms - stacked, skipped when empty */
        function keepTogether(lines) {
          var height = 10.5 + lines.length * 4.3;
          ensure(height <= bottom - M - 2 ? height : 13);
        }
        var block = function (label, text, custom) {
          if (!text && !(custom && label)) { return; }
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
          var lines = text ? String(text).split(/\r\n?|\n/).flatMap(function (part) {
            return part.trim() ? type.wrap(txt(part), tableW) : [''];
          }) : [];
          doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
          var heading = type.wrap(txt(label || 'NOTE'), tableW);
          var height = 6.2 + (heading.length + lines.length) * 4.3;
          ensure(height <= bottom - M - 2 ? height : 8.5 + heading.length * 4.3);
          doc.setTextColor(138, 148, 166);
          heading.forEach(function (ln) { type.write(ln, M, y + 4); y += 4.3; });
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(60, 68, 82);
          y += 4.2;
          lines.forEach(function (ln) { ensure(4.3); if (ln) type.write(ln, M, y); y += 4.3; });
          y += 2;
        };
        /* Footer sections obey the quote's own layout order (dragged on the
           preview); anything unlisted follows in the default order. */
        var footerTokens = ['payment', 'terms', 'custom', 'notes'];
        var order = [];
        (q.layout || []).forEach(function (t) {
          if (footerTokens.indexOf(t) !== -1 && order.indexOf(t) === -1) { order.push(t); }
        });
        footerTokens.forEach(function (t) {
          if (order.indexOf(t) === -1) { order.push(t); }
        });
        order.forEach(function (t) {
          if (t === 'payment') {
            /* Owner ask: method and bank read as ONE "Payment details" section -
               two wrapped paragraphs under a single label. */
            var paras = [q.payment_method, q.bank_details].filter(Boolean).map(txt);
            if (paras.length) {
              doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
              var payLines = [];
              paras.forEach(function (para) {
                type.wrap(para, tableW).forEach(function (ln) { payLines.push(ln); });
              });
              keepTogether(payLines);
              doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(138, 148, 166);
              type.write('PAYMENT DETAILS', M, y + 4);
              doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(60, 68, 82);
              y += 8.5;
              payLines.forEach(function (ln) { ensure(4.3); type.write(ln, M, y); y += 4.3; });
              y += 2;
            }
          }
          else if (t === 'terms') { block('TERMS & CONDITIONS', q.terms || q.note); }
          else if (t === 'custom') {
            (q.custom_blocks || []).forEach(function (b) {
              block(String(b.title || '').toUpperCase(), b.text, true);
            });
          } else if (t === 'notes') { block('NOTES', q.notes); }
        });

        /* signature - ONLY when the shop uploaded one (owner rule: no image,
           no signatory line at all) */
        if (seller.signature) {
          ensure(40);
          y = Math.min(Math.max(y + 12, bottom - 42), bottom - 24);
          try { doc.addImage(seller.signature, 'PNG', R - 44, y - 4, 36, 12); } catch (e) { /* bad image, line still prints */ }
          doc.setDrawColor(138, 148, 166); doc.setLineWidth(0.3);
          doc.line(R - 56, y + 10, R, y + 10);
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(103, 112, 127);
          type.write('Authorised signatory', R - 28, y + 14.5, { align: 'center' });
        }

        pageFooter();
        if (typeof doc.putTotalPages === 'function') { doc.putTotalPages(totalAlias); }
        return doc;
    },
    _title: function (inv) {
        if (!inv || inv.status === 'draft') { return 'PROFORMA INVOICE'; }
        return PosnicPro.local.get('gst_action') === 'enable' ? PosnicPro.i18n.t('lang_tax_invoice', 'TAX INVOICE') : PosnicPro.i18n.t('lang_invoice', 'INVOICE');
    },
    _stamp: function (inv) {
        if (inv.status === 'draft') { return ''; }
        if (inv.status === 'paid') { return 'PAID'; }
        if (inv.status === 'cancelled') { return 'CANCELLED'; }
        if (inv.is_overdue) { return 'OVERDUE'; }
        return inv.status === 'partial' ? PosnicPro.i18n.t('lang_partially_paid_3', 'PARTIALLY PAID') : PosnicPro.i18n.t('lang_unpaid_2', 'UNPAID');
    },
    _dmy: function (v) {
        if (!v) { return ''; }
        var dt = new Date(v);
        if (isNaN(dt)) { return ''; }
        var p = function (x) { return (x < 10 ? '0' : '') + x; };
        return p(dt.getDate()) + '/' + p(dt.getMonth() + 1) + '/' + dt.getFullYear();
    },
    _pdfMoney: function (n, currency) {
        var sign = String(currency || PosnicPro.local.get('currencySign') || '').trim()
            .replace(/\u20b9/g, 'Rs').replace(/\u20ac/g, 'EUR').replace(/\u00a3/g, 'GBP');
        return (sign + ' ' + Number(n || 0).toFixed(2)).trim();
    },
    // Plain text is customer-facing. Omit contact details, bank information,
    // private notes and cancellation reasons even when present on the record.
    quotationMessage: function (q, shop, currency, link) {
        if (!q || !q.quote_id || q.sale_pending) return '';
        var t = function (key, fallback) { return PosnicPro.i18n.t(key, fallback); };
        var money = function (n) { return PosnicPro.documentPdf._pdfMoney(n, currency); };
        var lines = [shop, t('lang_quotation_2', 'Quotation') + ' ' + q.quote_id].filter(Boolean);
        var status = {
            cancelled: t('lang_cancelled', 'Cancelled'), declined: t('lang_declined', 'Declined'),
            converted: t('lang_converted', 'Converted'), invoiced: t('lang_invoiced', 'Invoiced'),
            accepted: t('lang_accepted', 'Accepted'), draft: t('lang_draft_quotation', 'Draft quotation')
        };
        if (Object.hasOwn(status, q.status)) lines.push(status[q.status]);
        if (!['cancelled', 'declined'].includes(q.status)) {
            lines.push(t('lang_total', 'Total') + ': ' + money(q.total));
            if (q.valid_until) lines.push(t('lang_valid_till', 'Valid till') + ': ' + new Date(q.valid_until).toISOString().slice(0, 10));
            if (!link) {
                lines.push('', t('lang_items', 'Items'));
                (q.items || []).forEach(function (item) {
                    lines.push('- ' + item.item_name + ' × ' + item.qty + ' = ' + money(item.line_total));
                });
                if (q.discount && q.discount.computed) lines.push(t('lang_quote_discount', 'Quote discount') + ': -' + money(q.discount.computed));
                (q.charges || []).forEach(function (c) { lines.push(c.name + ': ' + money(c.sign * c.computed)); });
            }
        }
        if (link) lines.push('', link);
        return lines.join('\n');
    },
    invoiceMessage: function (inv, shop, currency, link) {
        if (!inv || inv.payment_check || inv.pending_receipt || inv.issue_pending) return '';
        var draft = inv.status === 'draft', cancelled = inv.status === 'cancelled';
        if (!draft && !cancelled && !(inv.sale_id && ['partial', 'paid', 'unpaid'].includes(inv.status))) return '';
        var t = function (key, fallback) { return PosnicPro.i18n.t(key, fallback); };
        var money = function (n) { return PosnicPro.documentPdf._pdfMoney(n, currency); };
        var title = draft ? t('lang_proforma_invoice', 'Proforma invoice') : t('lang_invoice_3', 'Invoice');
        var lines = [shop, title.trim() + ' ' + inv.invoice_id].filter(Boolean);
        if (cancelled) {
            lines.push(t('lang_cancelled', 'Cancelled'));
        } else {
            lines.push(t('lang_total', 'Total') + ': ' + money(inv.total));
            if (!draft) {
                if (Number.isFinite(inv.sale_total) && inv.sale_total !== inv.total) {
                    lines.push(t('lang_sale_total', 'Sale total') + ': ' + money(inv.sale_total));
                }
                lines.push(t('lang_paid', 'Paid') + ': ' + money(inv.paid_amount));
                if (inv.status !== 'paid') lines.push(t('lang_balance_due_2', 'Balance due') + ': ' + money(inv.balance));
            }
            if (inv.due_date && inv.status !== 'paid') {
                lines.push(t('lang_due_date', 'Due date') + ': ' + new Date(inv.due_date).toISOString().slice(0, 10));
            }
        }
        if (link) lines.push('', link);
        else if (!cancelled) {
            lines.push('', t('lang_items', 'Items'));
            (inv.items || []).forEach(function (item) {
                lines.push('- ' + item.item_name + ' × ' + item.qty + ' = ' + money(item.line_total));
            });
        }
        return lines.join('\n');
    },
    _pdfOpts: function (inv, currency, paper) {
        var dmy = PosnicPro.documentPdf._dmy;
        var booked = !!inv.sale_id;
        return {
            title: PosnicPro.documentPdf._title(inv),
            currency: currency,
            paperSize: paper || (PosnicPro.printSettings ? PosnicPro.printSettings.get('invoice').paperSize : 'a4'),
            number: inv.invoice_id,
            headLines: [
                'Date: ' + dmy(inv.issue_date || inv.created_date),
                inv.due_date ? 'Due: ' + new Date(inv.due_date).toISOString().slice(0, 10).split('-').reverse().join('/') : '',
                inv.reference ? 'Ref: ' + inv.reference : '',
                inv.source_quote_number ? 'Quote: ' + inv.source_quote_number : '',
                booked && inv.sale_number ? 'Sale: ' + inv.sale_number : ''
            ].filter(Boolean),
            stamp: PosnicPro.documentPdf._stamp(inv),
            afterTotal: booked && !inv.payment_check ? [
                ...(Number.isFinite(inv.sale_total) && inv.sale_total !== inv.total ?
                    [{ label: PosnicPro.i18n.t('lang_sale_total', 'Sale total'), value: PosnicPro.documentPdf._pdfMoney(inv.sale_total, currency) }] : []),
                { label: PosnicPro.i18n.t('lang_paid', 'Paid'), value: PosnicPro.documentPdf._pdfMoney(inv.paid_amount, currency) },
                { label: PosnicPro.i18n.t('lang_balance_due_2', 'Balance due'), value: PosnicPro.documentPdf._pdfMoney(inv.balance, currency), bold: true }
            ] : []
        };
    },
};
