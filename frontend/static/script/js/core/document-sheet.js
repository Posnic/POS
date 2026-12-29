// Shared quotation and invoice sheet. All application state comes from the caller.
globalThis.PosnicDocumentSheet = function (C, q, seller, logo, opts, helpers) {
      var o = opts || null;
      var paper = o && ['a4', 'a5', 'letter'].indexOf(o.paperSize) !== -1 ? o.paperSize : 'a4';
      var doc = new C({ unit: 'mm', format: paper, orientation: 'portrait' });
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
          return (label + ' ' + Number(n || 0).toFixed(digits)).trim();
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
          doc.text(doc.splitTextToSize(txt(o && o.number ? o.number : q.quote_id) + '  -  ' + txt(seller.name), R - M - 35).slice(0, 2), M, H - 8);
          doc.text('Page ' + doc.internal.getNumberOfPages() + ' of ' + totalAlias, R, H - 8, { align: 'right' });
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
        var nameLines = doc.splitTextToSize(txt(seller.name), identityWidth).slice(0, 2);
        nameLines.forEach(function (ln) { doc.text(ln, M, leftY + 4); leftY += 5.8; });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(103, 112, 127);
        /* filter(Boolean): splitTextToSize('') yields [''], and an empty line
           still costs 4.3mm of header. No address means no gap either. */
        doc.splitTextToSize(txt(seller.address), identityWidth).filter(Boolean).slice(0, 2).forEach(function (ln) {
          doc.text(ln, M, leftY + 3.5); leftY += 4.3;
        });
        var contact = [seller.phone, seller.email].filter(Boolean).map(txt).join('  -  ');
        if (contact) { doc.splitTextToSize(contact, identityWidth).forEach(function (ln) { doc.text(ln, M, leftY + 3.5); leftY += 4.3; }); }
        var taxLabel = seller.taxLabel || 'GSTIN';
        if (seller.gstin) { doc.text(taxLabel + ': ' + txt(seller.gstin), M, leftY + 3.5); leftY += 4.3; }

        var rightY = compact ? leftY + 5 : y;
        doc.setFont('helvetica', 'bold'); doc.setFontSize(17); doc.setTextColor(45, 55, 72);
        doc.text(o && o.title ? o.title : helpers.t('lang_quotation', 'QUOTATION'), R, rightY + 6, { align: 'right' });
        doc.setFontSize(10.5); doc.setTextColor(26, 32, 44);
        doc.text(txt(o && o.number ? o.number : q.quote_id), R, rightY + 12.5, { align: 'right' });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(103, 112, 127);
        if (o && o.headLines) {
          /* the generalized head: any number of small lines, then a stamp */
          var ry = rightY + 17.5;
          o.headLines.forEach(function (ln) { if (ln) { doc.splitTextToSize(txt(ln), compact ? R - M : 70).forEach(function (line) { doc.text(line, R, ry, { align: 'right' }); ry += 4; }); } });
          if (o.stamp) {
            doc.setFont('helvetica', 'bold');
            doc.text(String(o.stamp).toUpperCase(), R, ry + 0.5, { align: 'right' });
            ry += 4.5;
          }
          y = Math.max(leftY + 3, ry - 1);
        } else {
          doc.text('Date: ' + dmy(q.created_date), R, rightY + 17.5, { align: 'right' });
          var lastY = rightY + 17.5;
          if (q.valid_until) {
            lastY += 4;
            doc.text('Valid till: ' + dmy(q.valid_until), R, lastY, { align: 'right' });
          }
          if (q.status && q.status !== 'open') {
            lastY += 4.5;
            doc.setFont('helvetica', 'bold');
            doc.text(String(q.status).toUpperCase(), R, lastY, { align: 'right' });
          }
          y = Math.max(leftY + 3, lastY + 4);
        }
        doc.setDrawColor(45, 55, 72); doc.setLineWidth(0.6);
        doc.line(M, y, R, y);
        y += 7;

        /* bill to */
        doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(138, 148, 166);
        doc.text('BILL TO', M, y);
        y += 5;
        doc.setFontSize(10.5); doc.setTextColor(26, 32, 44);
        doc.splitTextToSize(txt(q.customer_name || 'Walk-in customer'), R - M).forEach(function (ln) { doc.text(ln, M, y); y += 4.6; });
        doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(103, 112, 127);
        if (q.customer_address) {
          doc.splitTextToSize(txt(q.customer_address), R - M).slice(0, 2).forEach(function (ln) {
            doc.text(ln, M, y); y += 4.3;
          });
        }
        var cLine = [q.customer_phone ? 'Phone: ' + txt(q.customer_phone) : '',
          q.customer_gstin ? taxLabel + ': ' + txt(q.customer_gstin) : ''].filter(Boolean).join('   ');
        if (cLine) { doc.splitTextToSize(cLine, R - M).forEach(function (ln) { doc.text(ln, M, y); y += 4.3; }); }
        if (q.customer_email) { doc.splitTextToSize(txt(q.customer_email), R - M).forEach(function (ln) { doc.text(ln, M, y); y += 4.3; }); }
        y += 4;

        /* items table: fixed professional columns */
        var colIdx = compact ? 7 : 9, colQty = compact ? 12 : 16, colPrice = compact ? 25 : 28, colAmt = compact ? 28 : 31;
        var tableW = R - M;
        var colItem = tableW - colIdx - colQty - colPrice - colAmt;
        var xIdx = M, xItem = M + colIdx, xQty = xItem + colItem, xPrice = xQty + colQty, xAmt = xPrice + colPrice;
        var padY = 2.1, lineH = 4.1;
        var chunkFit = function (t, wAvail) {
          var out = [], cur = '';
          String(t).split('').forEach(function (ch) {
            if (cur && doc.getTextWidth(cur + ch) > wAvail) { out.push(cur); cur = ch; }
            else { cur += ch; }
          });
          if (cur) { out.push(cur); }
          return out.length ? out : [''];
        };
        var tableHead = function () {
          doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(45, 55, 72);
          doc.text('#', xIdx, y + 4);
          doc.text('ITEM', xItem, y + 4);
          doc.text('QTY', xQty + colQty - 1, y + 4, { align: 'right' });
          doc.text('UNIT PRICE', xPrice + colPrice - 1, y + 4, { align: 'right' });
          doc.text('AMOUNT', xAmt + colAmt, y + 4, { align: 'right' });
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
          doc.splitTextToSize(txt(l.item_name), wAvail).forEach(function (ln) {
            if (doc.getTextWidth(ln) <= wAvail) { lines.push(ln); }
            else { chunkFit(ln, wAvail).forEach(function (p2) { lines.push(p2); }); }
          });
          var qtyLabel = String(l.qty);
          var unit = l.item_id && savedUnits.get(String(l.item_id));
          if (unit) {
            var combined = qtyLabel + ' ' + unit;
            if (doc.getTextWidth(combined) <= colQty - 2) {
              qtyLabel = combined;
            } else {
              // Keep a long unit legible without taking space from money columns.
              doc.splitTextToSize('Unit - ' + unit, wAvail).forEach(function (ln) {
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
            doc.splitTextToSize(subText, wAvail).forEach(function (ln) {
              if (doc.getTextWidth(ln) <= wAvail) { subLines.push(ln); }
              else { chunkFit(ln, wAvail).forEach(function (p2) { subLines.push(p2); }); }
            });
            subLines = subLines.slice(0, markupNote ? 6 : 2);
            doc.setFontSize(8.8);
          }
          var subH = subLines.length * 3.6;
          var rowH = lines.length * lineH + subH + padY * 2;
          if (y + rowH > bottom) { pageFooter(); doc.addPage(); y = M + 2; tableHead(); }
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.8); doc.setTextColor(26, 32, 44);
          var base = y + padY + lineH * 0.78;
          doc.text(String(i + 1), xIdx, base);
          lines.forEach(function (ln, li) { doc.text(ln, xItem, base + li * lineH); });
          if (subLines.length) {
            doc.setFontSize(7.6); doc.setTextColor(120, 128, 140);
            subLines.forEach(function (ln, li) {
              doc.text(ln, xItem, base + lines.length * lineH + li * 3.6);
            });
            doc.setFontSize(8.8); doc.setTextColor(26, 32, 44);
          }
          doc.text(qtyLabel, xQty + colQty - 1, base, { align: 'right' });
          doc.text(money(l.unit_price), xPrice + colPrice - 1, base, { align: 'right' });
          doc.text(money(l.line_total), xAmt + colAmt, base, { align: 'right' });
          doc.setDrawColor(228, 232, 238); doc.setLineWidth(0.12);
          doc.line(M, y + rowH, R, y + rowH);
          y += rowH;
        });

        /* totals: right-hand block */
        var totX = R - 66;
        ensure(26);
        y += 3;
        doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(70, 78, 92);
        doc.text('Subtotal', totX, y + 4);
        doc.text(money(q.subtotal), R, y + 4, { align: 'right' });
        y += 6;
        if (q.discount && Number(q.discount.computed) > 0) {
          var dLabel = 'Discount' + (q.discount.type === 'percent' ? ' (' + q.discount.value + '%)' : '');
          doc.text(dLabel, totX, y + 4);
          doc.text('-' + money(q.discount.computed), R, y + 4, { align: 'right' });
          y += 6;
        }
        (q.charges || []).forEach(function (c) {
          ensure(12);
          doc.text(txt(c.name).slice(0, 34), totX, y + 4);
          doc.text((c.sign === -1 ? '-' : '') + money(c.computed), R, y + 4, { align: 'right' });
          y += 6;
        });
        if (Number(q.tax_total) > 0) {
          var taxRows = helpers.taxBreakup(q.items, function (l) { return Number(l.tax_amount) || 0; });
          if (!taxRows.length) { taxRows = [{ label: helpers.t('lang_module_tax', 'Tax'), amount: Number(q.tax_total) }]; }
          taxRows.forEach(function (t) {
            ensure(12);
            doc.text(txt(t.label).slice(0, 34), totX, y + 4);
            doc.text(money(t.amount), R, y + 4, { align: 'right' });
            y += 6;
          });
        }
        ensure(15);
        doc.setDrawColor(45, 55, 72); doc.setLineWidth(0.4);
        doc.line(totX, y + 1.5, R, y + 1.5);
        doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(26, 32, 44);
        doc.text('TOTAL', totX, y + 8);
        doc.text(money(q.total), R, y + 8, { align: 'right' });
        y += 14;
        /* an invoice says what was paid and what is still due, under the total */
        if (o && o.afterTotal && o.afterTotal.length) {
          o.afterTotal.forEach(function (row) {
            ensure(8);
            doc.setFont('helvetica', row.bold ? 'bold' : 'normal'); doc.setFontSize(9.5); doc.setTextColor(row.bold ? 26 : 70, row.bold ? 32 : 78, row.bold ? 44 : 92);
            doc.text(txt(row.label), totX, y + 2);
            doc.text(typeof row.value === 'number' ? money(row.value) : txt(row.value), R, y + 2, { align: 'right' });
            y += 6;
          });
          y += 2;
        }

        /* payment, bank, terms - stacked, skipped when empty */
        var block = function (label, text) {
          if (!text) { return; }
          var lines = doc.splitTextToSize(txt(text), tableW);
          ensure(13);
          doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(138, 148, 166);
          doc.text(label, M, y + 4);
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(60, 68, 82);
          y += 8.5;
          lines.forEach(function (ln) { ensure(4.3); doc.text(ln, M, y); y += 4.3; });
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
                doc.splitTextToSize(para, tableW).forEach(function (ln) { payLines.push(ln); });
              });
              ensure(8 + payLines.length * 4.3);
              doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(138, 148, 166);
              doc.text('PAYMENT DETAILS', M, y + 4);
              doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(60, 68, 82);
              payLines.forEach(function (ln, i) { doc.text(ln, M, y + 8.5 + i * 4.3); });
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
          doc.text('Authorised signatory', R - 28, y + 14.5, { align: 'center' });
        }

        pageFooter();
        if (typeof doc.putTotalPages === 'function') { doc.putTotalPages(totalAlias); }
        return doc;
};
