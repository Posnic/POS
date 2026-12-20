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
        if (!show || !l.markup) { return ''; }
        return PosnicPro.i18n.t('lang_quote_markup_breakdown', 'Base {base} + {percent}% markup (+{amount} on this line)')
            .replace('{base}', money(l.base_unit_price)).replace('{percent}', Number(l.markup.value))
            .replace('{amount}', money(l.markup.computed));
    },
    _buildPdf: function (C, q, seller, logo, opts) {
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
        doc.text(o && o.title ? o.title : PosnicPro.i18n.t('lang_quotation', 'QUOTATION'), R, rightY + 6, { align: 'right' });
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
          if (q.valid_until) { doc.text('Valid till: ' + dmy(q.valid_until), R, rightY + 21.5, { align: 'right' }); }
          if (q.status && q.status !== 'open') {
            doc.setFont('helvetica', 'bold');
            doc.text(String(q.status).toUpperCase(), R, rightY + 26, { align: 'right' });
          }

          y = Math.max(leftY + 3, rightY + 25);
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
          doc.splitTextToSize(txt(q.customer_address), R - M).forEach(function (ln) {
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
        (q.items || []).forEach(function (l, i) {
          doc.setFont('helvetica', 'normal'); doc.setFontSize(8.8);
          var wAvail = colItem - 4;
          var lines = [];
          doc.splitTextToSize(txt(l.item_name), wAvail).forEach(function (ln) {
            if (doc.getTextWidth(ln) <= wAvail) { lines.push(ln); }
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
            doc.splitTextToSize(subText, wAvail).forEach(function (ln) {
              if (doc.getTextWidth(ln) <= wAvail) { subLines.push(ln); }
              else { chunkFit(ln, wAvail).forEach(function (p2) { subLines.push(p2); }); }
            });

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
          doc.text(String(l.qty), xQty + colQty - 1, base, { align: 'right' });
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
          var taxRows = PosnicPro.documentPdf._taxBreakup(q.items, function (l) { return Number(l.tax_amount) || 0; });
          if (!taxRows.length) { taxRows = [{ label: PosnicPro.i18n.t('lang_module_tax', 'Tax'), amount: Number(q.tax_total) }]; }
          taxRows.forEach(function (t) {
            ensure(12);
            doc.text(txt(t.label).slice(0, 34), totX, y + 4);
            doc.text(money(t.amount), R, y + 4, { align: 'right' });
            y += 6;
          });
        }
        ensure(15 + (o && o.afterTotal ? o.afterTotal.length * 6 : 0));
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
            doc.text(txt(row.value), R, y + 2, { align: 'right' });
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
