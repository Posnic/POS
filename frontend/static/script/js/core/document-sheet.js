// Shared quotation and invoice sheet. All application state comes from the caller.
globalThis.PosnicDocumentSheet = function (C, q, seller, logo, opts, helpers) {
      var o = opts || null;
      var paper = o && ['a4', 'a5', 'letter'].indexOf(o.paperSize) !== -1 ? o.paperSize : 'a4';
      var doc = new C({ unit: 'mm', format: paper, orientation: 'portrait' });
    // Helvetica only covers the standard PDF character set. Use the host's
    // font shaping for other scripts and retain the logical text per page.
    function pageWriter(doc) {
        var canvas, ctx, segmenter;
        var px = 12; // pixels per millimetre, about 305 dpi
        var special = function (value) { return typeof document !== 'undefined' && /[^\x20-\x7e\xa0-\xff]/.test(value); };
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
            ctx.textAlign = 'left';
            var direction = /^[^\p{Letter}]*[\u0590-\u08ff]/u.test(value) ? 'rtl' : 'ltr';
            ctx.direction = direction;
            var metrics = ctx.measureText(value);
            var ascent = Math.ceil(metrics.actualBoundingBoxAscent) + 3;
            var descent = Math.ceil(metrics.actualBoundingBoxDescent) + 3;
            var pad = Math.max(4, Math.ceil(metrics.actualBoundingBoxLeft || 0) + 1,
                Math.ceil((metrics.actualBoundingBoxRight || 0) - metrics.width) + 1);
            canvas.width = Math.ceil(metrics.width) + pad * 2;
            canvas.height = ascent + descent;
            font();
            ctx.fillStyle = doc.getTextColor();
            ctx.textAlign = 'left';
            ctx.direction = direction;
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
        return { getTextWidth: width, splitTextToSize: wrap, characters: characters, text: write };
    }
    var writer = pageWriter(doc);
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
        // An outlet can change currency after issue. Use one document policy
        // for every price, including amounts paid and still due.
        var code = /^[A-Z]{3}$/.test(q.currencyCode || '') ? q.currencyCode : '';
        var label = code || txt(q.currencySymbol || helpers.currencySign || '');
        var digits = q.currencyDigits;
        if (!Number.isInteger(digits) || digits < 0 || digits > 4) {
          digits = code ? new Intl.NumberFormat('en', { style: 'currency', currency: code })
            .resolvedOptions().maximumFractionDigits : 2;
        }
        var money = function (n) {
          return (label + ' ' + Number(n || 0).toFixed(digits)).trim() + (label ? '' : '*');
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
          writer.text(writer.splitTextToSize(txt(o && o.number ? o.number : q.quote_id) + '  -  ' + txt(seller.name), R - M - 35).slice(0, 2), M, H - 8);
          writer.text('Page ' + doc.internal.getNumberOfPages() + ' of ' + totalAlias, R, H - 8, { align: 'right' });
        };
        var ensure = function (h) {
          if (y + h > bottom) { pageFooter(); doc.addPage(); y = M + 2; }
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
        var nameLines = writer.splitTextToSize(txt(seller.name), identityWidth).slice(0, 2);
        nameLines.forEach(function (ln) { writer.text(ln, M, leftY + 4); leftY += 5.8; });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(103, 112, 127);
        /* filter(Boolean): splitTextToSize('') yields [''], and an empty line
           still costs 4.3mm of header. No address means no gap either. */
        writer.splitTextToSize(txt(seller.address), identityWidth).filter(Boolean).slice(0, 2).forEach(function (ln) {
          writer.text(ln, M, leftY + 3.5); leftY += 4.3;
        });
        var contact = [seller.phone, seller.email].filter(Boolean).map(txt).join('  -  ');
        if (contact) { writer.splitTextToSize(contact, identityWidth).forEach(function (ln) { writer.text(ln, M, leftY + 3.5); leftY += 4.3; }); }
        var taxLabel = seller.taxLabel || 'GSTIN';
        if (seller.gstin) { writer.text(taxLabel + ': ' + txt(seller.gstin), M, leftY + 3.5); leftY += 4.3; }

        var rightY = compact ? leftY + 5 : y;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.setTextColor(45, 55, 72);
        writer.text(o && o.title ? o.title : helpers.t('lang_quotation', 'QUOTATION'), R, rightY + 6, { align: 'right' });
        doc.setFontSize(10.5); doc.setTextColor(26, 32, 44);
        writer.text(txt(o && o.number ? o.number : q.quote_id), R, rightY + 12.5, { align: 'right' });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(103, 112, 127);
        if (o && o.headLines) {
          /* the generalized head: any number of small lines, then a stamp */
          var ry = rightY + 17.5;
          o.headLines.forEach(function (ln) { if (ln) { writer.splitTextToSize(txt(ln), compact ? R - M : 70).forEach(function (line) { writer.text(line, R, ry, { align: 'right' }); ry += 4; }); } });
          if (o.stamp) {
            doc.setFont('helvetica', 'bold');
            writer.text(String(o.stamp).toUpperCase(), R, ry + 0.5, { align: 'right' });
            ry += 4.5;
          }
          y = Math.max(leftY + 3, ry - 1);
        } else {
          writer.text('Date: ' + dmy(q.created_date), R, rightY + 17.5, { align: 'right' });
          var lastY = rightY + 17.5;
          if (q.valid_until) {
            lastY += 4;
            writer.text('Valid till: ' + dmy(q.valid_until), R, lastY, { align: 'right' });
          }
          if (q.status && q.status !== 'open') {
            lastY += 4.5;
            doc.setFont('helvetica', 'bold');
            writer.text(String(q.status).toUpperCase(), R, lastY, { align: 'right' });
          }
          y = Math.max(leftY + 3, lastY + 4);
        }
        doc.setDrawColor(45, 55, 72); doc.setLineWidth(0.6);
        doc.line(M, y, R, y);
        y += 7;

        if (!label) {
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(70, 78, 92);
          var note = helpers.t('lang_receipt_unspecified_currency', '* No currency was recorded for this amount.');
          writer.splitTextToSize(note, R - M).forEach(function (line) {
            writer.text(line, M, y); y += 4.5;
          });
          y += 2;
        }
        /* bill to */
        doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(138, 148, 166);
        writer.text('BILL TO', M, y);
        y += 5;
        doc.setFontSize(10.5); doc.setTextColor(26, 32, 44);
        writer.splitTextToSize(txt(q.customer_name || 'Walk-in customer'), R - M).forEach(function (ln) { writer.text(ln, M, y); y += 4.6; });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(103, 112, 127);
        if (q.customer_address) {
          writer.splitTextToSize(txt(q.customer_address), R - M).slice(0, 2).forEach(function (ln) {
            writer.text(ln, M, y); y += 4.3;
          });
        }
        var cLine = [q.customer_phone ? 'Phone: ' + txt(q.customer_phone) : '',
          q.customer_gstin ? taxLabel + ': ' + txt(q.customer_gstin) : ''].filter(Boolean).join('   ');
        if (cLine) { writer.splitTextToSize(cLine, R - M).forEach(function (ln) { writer.text(ln, M, y); y += 4.3; }); }
        if (q.customer_email) { writer.splitTextToSize(txt(q.customer_email), R - M).forEach(function (ln) { writer.text(ln, M, y); y += 4.3; }); }
        y += 4;

        /* Measure printed values once so all rows keep the same numeric edges. */
        var colIdx = compact ? 7 : 9, colQty = compact ? 12 : 16, colPrice = compact ? 25 : 28, colAmt = compact ? 28 : 31;
        var tableW = R - M;
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.8);
        (q.items || []).forEach(function (item) {
          colQty = Math.max(colQty, writer.getTextWidth(String(item.qty)) + 3);
          colPrice = Math.max(colPrice, writer.getTextWidth(money(item.unit_price)) + 3);
          colAmt = Math.max(colAmt, writer.getTextWidth(money(item.line_total)) + 3);
        });
        var colItem = tableW - colIdx - colQty - colPrice - colAmt;
        var stacked = colItem < 32;
        if (stacked) { colItem = tableW - colIdx; }
        var xIdx = M, xItem = M + colIdx, xQty = R - colQty - colPrice - colAmt, xPrice = xQty + colQty, xAmt = xPrice + colPrice;
        var padY = 2.1, lineH = 4.1;
        var chunkFit = function (t, wAvail) {
          var out = [], cur = '';
          writer.characters(String(t)).forEach(function (ch) {
            if (cur && writer.getTextWidth(cur + ch) > wAvail) { out.push(cur); cur = ch; }
            else { cur += ch; }
          });
          if (cur) { out.push(cur); }
          return out.length ? out : [''];
        };
        var tableHead = function () {
          doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(45, 55, 72);
          writer.text('#', xIdx, y + 4);
          writer.text('ITEM', xItem, y + 4);
          if (stacked) { y += 4; }
          writer.text('QTY', xQty + colQty - 1, y + 4, { align: 'right' });
          writer.text('UNIT PRICE', xPrice + colPrice - 1, y + 4, { align: 'right' });
          writer.text('AMOUNT', xAmt + colAmt, y + 4, { align: 'right' });
          doc.setDrawColor(45, 55, 72); doc.setLineWidth(0.4);
          doc.line(M, y + 6, R, y + 6);
          y += 6;
        };
        ensure(24);
        tableHead();
        // A counter document owns its reviewed units. The catalogue may have
        // changed since then, and older documents do not carry a snapshot.
        var savedUnits = new Map();
        if (Array.isArray(q.counter_units)) {
          q.counter_units.forEach(function (entry) {
            if (entry && entry.item_id && typeof entry.unit === 'string') {
              savedUnits.set(String(entry.item_id), txt(entry.unit));
            }
          });
        }
        (q.items || []).forEach(function (l, i) {
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.8);
          var wAvail = colItem - 4;
          var lines = [];
          writer.splitTextToSize(txt(l.item_name), wAvail).forEach(function (ln) {
            if (writer.getTextWidth(ln) <= wAvail) { lines.push(ln); }
            else { chunkFit(ln, wAvail).forEach(function (p2) { lines.push(p2); }); }
          });
          var qtyLabel = String(l.qty);
          var unit = l.item_id && savedUnits.get(String(l.item_id));
          if (unit) {
            var combined = qtyLabel + ' ' + unit;
            if (writer.getTextWidth(combined) <= colQty - 2) {
              qtyLabel = combined;
            } else {
              // Keep a long unit legible without taking space from money columns.
              writer.splitTextToSize('Unit - ' + unit, wAvail).forEach(function (ln) {
                chunkFit(ln, wAvail).forEach(function (part) { lines.push(part); });
              });
            }
          }
          /* description + a per-line discount note ride under the name, gray */
          var subText = txt(l.description || '');
          var markupNote = helpers.markupNote(l, q.show_markup, money);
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
            writer.splitTextToSize(subText, wAvail).forEach(function (ln) {
              if (writer.getTextWidth(ln) <= wAvail) { subLines.push(ln); }
              else { chunkFit(ln, wAvail).forEach(function (p2) { subLines.push(p2); }); }
            });
            subLines = subLines.slice(0, markupNote ? 6 : 2);
            doc.setFontSize(8.8);
          }
          var subH = subLines.length * 3.6;
          var rowH = lines.length * lineH + subH + padY * 2 + (stacked ? lineH : 0);
          if (y + rowH > bottom) { pageFooter(); doc.addPage(); y = M + 2; tableHead(); }
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.8); doc.setTextColor(26, 32, 44);
          var base = y + padY + lineH * 0.78;
          writer.text(String(i + 1), xIdx, base);
          lines.forEach(function (ln, li) { writer.text(ln, xItem, base + li * lineH); });
          if (subLines.length) {
            doc.setFontSize(7.6); doc.setTextColor(120, 128, 140);
            subLines.forEach(function (ln, li) {
              writer.text(ln, xItem, base + lines.length * lineH + li * 3.6);
            });
            doc.setFontSize(8.8); doc.setTextColor(26, 32, 44);
          }
          if (stacked) { base += lines.length * lineH + subH; }
          writer.text(qtyLabel, xQty + colQty - 1, base, { align: 'right' });
          writer.text(money(l.unit_price), xPrice + colPrice - 1, base, { align: 'right' });
          writer.text(money(l.line_total), xAmt + colAmt, base, { align: 'right' });
          doc.setDrawColor(228, 232, 238); doc.setLineWidth(0.12);
          doc.line(M, y + rowH, R, y + rowH);
          y += rowH;
        });

        /* totals: right-hand block */
        var totX = R - Math.max(66, colAmt + 35);
        var summaryRow = function (name, value, payment, bold) {
          var style = function () {
            doc.setFont('helvetica', bold ? 'bold' : 'normal');
            doc.setFontSize(payment ? 9.5 : 9);
            doc.setTextColor(bold ? 26 : 70, bold ? 32 : 78, bold ? 44 : 92);
          };
          style();
          var space = R - totX - writer.getTextWidth(value) - 4;
          var labels = [];
          writer.splitTextToSize(name, space).forEach(function (line) {
            chunkFit(line, space).forEach(function (piece) { labels.push(piece); });
          });
          if (!labels.length) { labels.push(''); }
          ensure(8 + (labels.length - 1) * 4.5);
          style(); // A page footer changes the active font.
          var baseline = y + (payment ? 2 : 4);
          labels.forEach(function (line, index) { writer.text(line, totX, baseline + index * 4.5); });
          writer.text(value, R, baseline, { align: 'right' });
          y += 6 + (labels.length - 1) * 4.5;
        };
        ensure(26);
        y += 3;
        summaryRow('Subtotal', money(q.subtotal));
        if (q.discount && Number(q.discount.computed) > 0) {
          var dLabel = 'Discount' + (q.discount.type === 'percent' ? ' (' + q.discount.value + '%)' : '');
          summaryRow(dLabel, '-' + money(q.discount.computed));
        }
        (q.charges || []).forEach(function (c) {
          summaryRow(txt(c.name), (c.sign === -1 ? '-' : '') + money(c.computed));
        });
        if (Number(q.tax_total) > 0) {
          var taxRows = helpers.taxBreakup(q.items, function (l) { return Number(l.tax_amount) || 0; });
          if (!taxRows.length) { taxRows = [{ label: helpers.t('lang_module_tax', 'Tax'), amount: Number(q.tax_total) }]; }
          taxRows.forEach(function (t) {
            summaryRow(txt(t.label), money(t.amount));
          });
        }
        ensure(15);
        doc.setDrawColor(45, 55, 72); doc.setLineWidth(0.4);
        doc.line(totX, y + 1.5, R, y + 1.5);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(26, 32, 44);
        writer.text('TOTAL', totX, y + 8);
        writer.text(money(q.total), R, y + 8, { align: 'right' });
        y += 14;
        /* an invoice says what was paid and what is still due, under the total */
        if (o && o.afterTotal && o.afterTotal.length) {
          o.afterTotal.forEach(function (row) {
            summaryRow(txt(row.label), typeof row.value === 'number' ? money(row.value) : txt(row.value), true, row.bold);
          });
          y += 2;
        }

        /* payment, bank, terms - stacked, skipped when empty */
        var block = function (label, text) {
          if (!text) { return; }
          var lines = writer.splitTextToSize(txt(text), tableW);
          ensure(13);
          doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(138, 148, 166);
          writer.text(label, M, y + 4);
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(60, 68, 82);
          y += 8.5;
          lines.forEach(function (ln) { ensure(4.3); writer.text(ln, M, y); y += 4.3; });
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
              var payLines = [];
              paras.forEach(function (para) {
                writer.splitTextToSize(para, tableW).forEach(function (ln) { payLines.push(ln); });
              });
              ensure(8 + payLines.length * 4.3);
              doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(138, 148, 166);
              writer.text('PAYMENT DETAILS', M, y + 4);
              doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(60, 68, 82);
              payLines.forEach(function (ln, i) { writer.text(ln, M, y + 8.5 + i * 4.3); });
              y += 8.5 + payLines.length * 4.3 + 2;
            }
          }
          else if (t === 'terms') { block('TERMS & CONDITIONS', q.terms || q.note); }
          else if (t === 'custom') {
            (q.custom_blocks || []).forEach(function (b) {
              block(String(b.title || 'NOTE').toUpperCase().slice(0, 60), b.text);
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
          writer.text('Authorised signatory', R - 28, y + 14.5, { align: 'center' });
        }

        pageFooter();
        if (typeof doc.putTotalPages === 'function') { doc.putTotalPages(totalAlias); }
        return doc;
};
