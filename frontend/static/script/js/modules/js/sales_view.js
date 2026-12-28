PosnicPro.sales.view = {
    renderOrderEvidence: function (data) {
        $('#sale-origin-details').remove();
        var origin = data.origin || data.client;
        var photos = [data.paper_order].concat(Array.isArray(data.order_photos) ? data.order_photos : []).filter(function(photo){return photo && /^[a-f0-9-]{36}$/i.test(photo.id || '');});
        photos = photos.filter(function(photo,index){return photos.findIndex(function(other){return other.id===photo.id;})===index;});
        if (origin || photos.length) {
            var evidence = $('<section id="sale-origin-details" class="border rounded p-3 my-3 d-print-none"></section>');
            evidence.append($('<h6></h6>').text(PosnicPro.i18n.t('lang_order_reference', 'Order reference')));
            if (origin) {
                [['Ordered by',origin.actor_name || origin.staff_name || data.created_by],['Source',origin.source || origin.app],['Time',origin.at],['IP address',origin.ip],['Device',origin.device_model || origin.device_id],['Browser / app',origin.user_agent]].forEach(function(pair){
                    if(pair[1]) evidence.append($('<p class="mb-1"></p>').text(pair[0]+': '+pair[1]));
                });
            }
            photos.forEach(function(reference,index){
                var photoArea=$('<div class="sale-photo-reference"></div>');
                var photoButton=$('<button type="button" class="btn btn-outline-primary mt-2"><lang class="lang_view_original_order_photo">View original order photo</lang></button>');
                if(photos.length > 1) photoButton.append(document.createTextNode(' '+(index+1)));
                photoButton.on('click',function(){
                    photoButton.prop('disabled',true);
                    PosnicPro.get({url:'captain/v1/paper-orders/photos/'+encodeURIComponent(reference.id)},function(photo){
                        photoButton.prop('disabled',false);
                        if(photo && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/]+=*$/.test(photo.data) && photo.data.length <= 7100000) {
                            photoArea.find('img').remove();
                            photoArea.append($('<img alt="Original handwritten order" class="d-block mt-2">').attr('src',photo.data).css({maxWidth:'100%',maxHeight:'700px',objectFit:'contain'}));
                        } else photoButton.text(PosnicPro.i18n.t('lang_photo_unavailable_retry', 'Photo unavailable. Retry'));
                    },function(){photoButton.prop('disabled',false).text(PosnicPro.i18n.t('lang_photo_unavailable_retry', 'Photo unavailable. Retry'));});
                });
                photoArea.append(photoButton);evidence.append(photoArea);
            });
            $('#sales_view .modal-body').first().prepend(evidence);
        }
    },
    viewSale: function (id) {
        var loader = $(".loader-view-sale");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        PosnicPro.get('sales/' + id, function (response) {
            if (response.type === 'success') {
                PosnicPro.record_id = id;
                $('#sales-total-hide,#viewsale_edit_print_view,#salesitemtitleText,#sale_print_view,#return_print_view').show();
                $('#hide_sales_print,#hide_return_print').show();
                var data = response.data;
                if (data.payment_description === '') {
                    $('.paynote_hide').hide();
                } else {
                    $('.paynote_hide').show();
                }
                if (data.sales_description === '') {
                    $('.salenote_hide').hide();
                } else {
                    $('.salenote_hide').show();
                }
                if (data.sale_process === 'Add' || data.sale_process === 'Edit' || data.sale_process === 'Hold') {
                    $('.sale-view-heading').html(PosnicPro.i18n.t('lang_newsale_title', 'Sale'));
                    $('.hide-sale-return,#salesreturntitleText,#return_print_view,#hide_return_print,#show_sales_print').hide();
                } else if (data.sale_process === 'FullReturn') {
                    $('.sale-view-heading').html(PosnicPro.i18n.t('lang_return_title', 'Return'));
                    $('.hide-sale-return,#salesreturntitleText,#return_print_view,#hide_return_print').show();
                    $('#viewsale_edit_print_view,#salesitemtitleText,#sales-total-hide,#sale_print_view,#hide_sales_print,#show_sales_print').hide();
                } else if (data.sale_process === 'cancelled' || data.sale_process === 'Cancelled') {
                    // Cancelled: act like Sale but hide Return Line Item card
                    $('.sale-view-heading').html(PosnicPro.i18n.t('lang_newsale_title', 'Sale'));
                    $('.hide-sale-return,#salesreturntitleText,#return_print_view,#hide_return_print').hide();
                    // keep normal sale totals visible
                    $('#sales-total-hide,#show_sales_print').show();
                    $('#hide_sales_print,#hide_return_print').hide();
                } else {
                    $('.sale-view-heading').html(PosnicPro.i18n.t('lang_newsale_title', 'Sale'));
                    $('#sales-total-hide,.hide-sale-return,#salesreturntitleText,#return_print_view,#hide_return_print,#show_sales_print').show();
                    $('#hide_sales_print,#hide_return_print').hide();
                }

                PosnicPro.sales.view.viewSaleData(response, id);
                loader.find(".loadingSpinner:first").remove();
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        });
    },
    viewSaleData: function (response, id) {
        $('#viewsale_edit_print_view tbody,#detailed_sale_item_tax,#detailed_sale_itemreturn_tax,#viewsale_return_print_view tbody').children("tr").remove();
        $('#viewsale_edit_print_view,#detailed_sale_item_tax,#detailed_sale_itemreturn_tax,#viewsale_return_print_view tbody').find("tr:not(:first)").remove();
        $('#viewsale_return_print_view, #round_off_view, #return_round_off_view, #extra_discount_view, #return_extra_discount_view').html('');
        $('#sale_view_payment_status').removeClass('badge badge-success-inverse badge badge-warning-inverse');
        $('#payment_status').removeClass('badge badge-success-inverse badge badge-warning-inverse');
        // The report route opens this dialog without Bootstrap's trigger element.
        // Restore the same receipt, even when the report replaced its row.
        var reportLink = window.location.hash;
        var dialog = $('#sales_view').off('hidden.bs.modal.saleReportFocus');
        if (reportLink === '#/salereport/' + id) {
            dialog.one('hidden.bs.modal.saleReportFocus', function () {
                requestAnimationFrame(function () {
                    if (window.location.hash !== '#/salereport' && window.location.hash !== reportLink) return;
                    if (document.activeElement !== document.body && !dialog[0].contains(document.activeElement)) return;
                    $('#view_salereport a:visible').filter(function () {
                        return this.getAttribute('href') === reportLink;
                    }).first().trigger('focus');
                });
            });
        }
        dialog.modal('show');
        $('.sale_view_hide').hide();
        var data = response.data;
        PosnicPro.sales.view.renderOrderEvidence(data);
        (data.partial_check === 'true' && data.sale_process !== 'PartialReturn' && data.sale_process !== 'FullReturn') ? $('#sale_view_Transaction_show').show() : $('#sale_view_Transaction_show').hide();
        $.each(data, function (key, val) {
            if (val === '' || val === null) {
                $('#sale_view_' + key).text('');
                $('.sale_view_' + key).hide();
            } else {
                $('#sale_view_' + key).text(val);
                $('.sale_view_' + key).show();
            }
        });

        // Show recorded allocations, including legacy JSON and Captain tenders.
        var paymentRows = PosnicSalePayments.rows(data);
        var policy = window.PosnicReceiptDesign.receiptMoney(data, PosnicPro.local.get('currencySign'));
        var paymentCurrency = policy.label;
        var digits = policy.digits;
        $('#sales_view .display-currency').text(paymentCurrency);
        var escapePayment = function (value) { return $('<span>').text(value).html(); };
        $('#sale_view_payment_mode').html(paymentRows.length
            ? '<table class="table table-borderless table-sm mb-0" style="width:auto"><tbody>' + paymentRows.map(function (row) {
                return '<tr><td>' + escapePayment(row.method) + '</td><td class="text-right" style="white-space:nowrap">' + escapePayment(paymentCurrency) + ' ' + row.amount.toFixed(digits) + '</td></tr>';
            }).join('') + '</tbody></table>' : escapePayment(data.payment_mode || ''));

        // When table order is disabled, hide table/order-type details in the view modal
        var tableOptionsEnabled = (PosnicPro.local.get('table_options') === 'enable');
        if (!tableOptionsEnabled) {
            $('.sale_view_table_number, .sale_view_dine_type').hide();
        }
        (typeof (data.payment_status) === "undefined" || data.payment_status === null || data.payment_status === 'Paid') ? $('#sale_view_payment_status').addClass('badge badge-success-inverse') : $('#sale_view_payment_status').addClass('badge badge-warning-inverse');
        $('#payment_status').text(data.payment_status);
        (typeof (data.payment_status) === "undefined" || data.payment_status === null || data.payment_status === 'Paid') ? $('#payment_status').addClass('badge badge-success-inverse') : $('#payment_status').addClass('badge badge-warning-inverse');

        $('#salestitleText').html(data.sale_process + ' Details');
        $('.sales_id_print').val(id);

        var updateDate = PosnicPro.convertDate(data.date);
        $('#date_view').html(updateDate);
        var length = data.items.length;
        $('.sales-total-count').html(length);
        $('#sales_view').show();
        var currency = escapePayment(paymentCurrency);

        //item line calculation
        var itemTaxDetails = [];
        var igst = 0;
        var cgst = 0;
        for (var i = 0; i < length; i++) {
            var tax = data.items[i].tax;
            var tax_type = data.items[i].tax_type;
            if (tax_type === 'exclusive') {
                var price = data.items[i].item_price;
            } else {
                var price = data.items[i].item_price / ((tax / 100) + 1);
            }
            var discount = (data.items[i].item_discount > 0) ? data.items[i].item_discount : data.items[i].item_discount_percentage;
            discount = Number(discount) || 0;
            var discountSign = (data.items[i].item_discount > 0) ? currency : '%';

            igst += data.items[i].igst_tax;
            cgst += data.items[i].cgst_tax;

            if (discountSign === '%') {
                var priceAmount = (((price.toFixed(digits)) * data.items[i].item_quantity) - (((price.toFixed(digits)) * data.items[i].item_quantity) * (discount / 100)));
            } else {
                var priceAmount = (((price.toFixed(digits)) * data.items[i].item_quantity) - (discount * data.items[i].item_quantity));
            }

            var discount_percentage = '--';
            if (discount !== 0) {
                if (discountSign === '%') {
                    discount_percentage = '' + discount + ' ' + discountSign + '';
                } else {
                    discount_percentage = '' + discountSign + ' ' + Number(discount).toFixed(digits) + '';
                }
            }
            var tax_percentage = '--';
            if (tax !== 0) {
                tax_percentage = '' + tax + '%';
            }
            let item_unit = (typeof (data.items[i].item_unit) !== "undefined" && data.items[i].item_unit !== null) ? data.items[i].item_unit : 'qty';
            var rowHTMLLine = ' <tr> ' +
                '<td>' + (i + 1) + '</td>' +
                '<td width="30%">' + escapePayment(data.items[i].item_name) + '</td>' +
                '<td>' + currency + '&nbsp;<span class="number">' + price + '</span> </td>' +
                '<td>' + PosnicPro.formatQuantity(data.items[i].item_quantity, item_unit) + ' ' + item_unit + '</td>' +
                '<td>' + discount_percentage + '</td>' +
                '<td>' + tax_percentage + '</td>' +
                '<td class="text-right">' + currency + '&nbsp;<span class="number">' + data.items[i].total_amount + '</span> </td>' +
                '</tr>';

            $('#viewsale_edit_print_view tbody').append(rowHTMLLine);

            var gstAction = PosnicPro.local.get('gst_action');
            var gstEnabled = (gstAction === 'enable' && data.gst === 'enable');

            // Normalise tax_fields into an array for consistent handling
            var taxFieldsArr = Array.isArray(data.items[i].tax_fields)
                ? data.items[i].tax_fields
                : (data.items[i].tax_fields ? [data.items[i].tax_fields] : []);
            var hasTaxFields = taxFieldsArr.length > 0;

            // HSN code configured on the item (if any)
            var hsnCodeForItem = (data.items[i].hsncode || data.items[i].hsn_code || '').toString().trim();
            var hasHsnCode = hsnCodeForItem !== '';

            // In the Node backend, many HSN-based items propagate the HSN
            // into tax_name on the sale line instead of a separate hsncode
            // field. When gst is disabled, we still want those items to be
            // treated as HSN-tax items. If we don't have an explicit
            // hsncode/hsn_code but tax_name looks like a numeric HSN code
            // (>= 4 digits), treat that as the HSN code.
            if (!hasHsnCode) {
                var saleTaxName = (data.items[i].tax_name || '').toString().trim();
                if (/^[0-9]{4,}$/.test(saleTaxName)) {
                    hsnCodeForItem = saleTaxName;
                    hasHsnCode = true;
                }
            }

            if (gstEnabled && hasTaxFields) {
                // Indian GST enabled: preserve detailed component list so GST
                // summary works, but prefer HSN as label when available
                for (var z = 0; z < taxFieldsArr.length; z++) {
                    var taxItem = taxFieldsArr[z];
                    var taxAmount = (priceAmount / 100) * taxItem.tax_value;
                    var taxName = hasHsnCode ? hsnCodeForItem : (taxItem.tax_name || '');
                    var rawTaxId = taxItem.tax_id || '';
                    var taxId = hasHsnCode
                        ? hsnCodeForItem
                        : (rawTaxId && (rawTaxId.$oid || rawTaxId)) || '';
                    itemTaxDetails.push({
                        "tax_id": taxId,
                        "tax_name": taxName,
                        "tax_value": taxAmount
                    });
                }
            } else if (!gstEnabled) {
                // Indian GST disabled (PHP-style rules):
                //  1) HSN tax item       => show single HSN row
                //  2) Group tax item     => show group components
                //  3) Simple item tax    => NO Tax Details rows

                // Case 1: HSN-based item tax (with or without tax_fields)
                if (hasHsnCode && data.items[i].tax > 0) {
                    var taxAmountHsn = (priceAmount / 100) * data.items[i].tax;
                    itemTaxDetails.push({
                        "tax_id": hsnCodeForItem,
                        "tax_name": hsnCodeForItem,
                        "tax_value": taxAmountHsn
                    });
                }
                // Case 2: Group tax (multi-component tax_fields, no HSN)
                else if (!hasHsnCode && taxFieldsArr.length > 1) {
                    for (var g = 0; g < taxFieldsArr.length; g++) {
                        var groupField = taxFieldsArr[g];
                        var groupAmount = (priceAmount / 100) * groupField.tax_value;
                        var groupRawId = groupField.tax_id || '';
                        var groupId = (groupRawId && (groupRawId.$oid || groupRawId)) || '';
                        itemTaxDetails.push({
                            "tax_id": groupId,
                            "tax_name": groupField.tax_name || '',
                            "tax_value": groupAmount
                        });
                    }
                }
                // Else: simple percentage-only tax (no HSN, no group)
                // => do not push anything so Tax Details stays hidden.
            }

        }
        var taxItemData = PosnicPro.nestedTaxCalculation(itemTaxDetails);
        $(taxItemData).each(function (key, val) {
            if ((val.amount).toFixed(digits) > 0.00) {
                var rowHTMLTaxLine = ' <tr> ' +
                    '    <td style="display:none;">' + val.tax_id + '</td>' +
                    '    <td>' + val.tax_name + '</td>' +
                    '    <td>' + currency + '&nbsp;<span class="number">' + val.amount + '</span> </td>' +
                    '</tr>';
            }
            $('#detailed_sale_item_tax tbody').append(rowHTMLTaxLine);
        });

        $('.tax-print-hideshow,.percentage-print-hideshow,.hide-sales-tax,#detailed_sale_item_tax,#detailed_sale_item_gsttax').hide();
        if (data.discount > 0) {
            $('.percentage-print-hideshow').show();
            $('.sales-discount-text').number(data.discount, digits);
        }

        if (data.tax > 0) {
            $('.hide-sales-tax').show();
            $('#sale_view_tax').number(data.tax, digits);
        }

        let roundOffValue = Number(data.round_off) || 0;
        let sign = roundOffValue >= 0 ? '+' : '-';
        if (roundOffValue !== 0) {
            let roundOff = '<td><lang class="lang_round_off_2">Round Off :</lang></td>' +
                '<td class="pull-right">' + currency + '&nbsp;(' + sign + ')<span class="number">' + Math.abs(roundOffValue).toFixed(digits) + '</span></td>';
            $('#round_off_view').append(roundOff);
        }
        let extraDiscount = '';
        if (Number(data.sale_extra_discount) > 0) {
            extraDiscount = '<td><lang class="lang_discount_title">Discount</lang></td>' +
                '<td class="pull-right">' + currency + "&nbsp;" + '-' + '<span class="number">' + data.sale_extra_discount + '</span></td>';
        }
        $('#extra_discount_view').html(extraDiscount);
        // Charges itemized on the view page too, mirroring the receipt rows
        $('.charge-view-row').remove();
        if (Array.isArray(data.charges) && data.charges.length) {
            var chargeViewRows = '';
            data.charges.forEach(function (c) {
                var cTax = Number(c.tax_amount) || 0;
                chargeViewRows += '<tr class="charge-view-row"><td>' + $('<i>').text((c.name || 'Charge') + (c.source === 'room' && Number(c.percent) > 0 ? ' (' + Number(c.percent) + '%)' : '')).html()
                    + (cTax > 0 ? ' <small>(+' + (c.tax_name ? $('<i>').text(c.tax_name).html() : 'tax') + ' ' + cTax.toFixed(digits) + ')</small>' : '')
                    + ' :</td>'
                    + '<td class="pull-right">' + currency + '&nbsp;<span class="number">' + (Number(c.amount) || 0).toFixed(digits) + '</span></td></tr>';
            });
            $('#extra_discount_view').after(chargeViewRows);
        }
        $('#total_amount_view').number(data.items_total, digits);
        $('#subtotal_amount_view').number(data.items_subtotal, digits);

        /* Indian gst calculation */
        if (data.sale_process === 'Add' || data.sale_process === 'Edit' || data.sale_process === 'Hold' || data.sale_process === 'PartialReturn') {
            if (PosnicPro.local.get('gst_action') === 'enable' && data.gst === 'enable') {
                $('.indian-gstr').show();
                if (igst > 0) {
                    $('.hide-show-igst').show();
                    $('.hide-show-scgst').hide();
                    $('.sale_igst_tax_view').number(igst, digits);
                    $('#detailed_sale_item_gsttax').show();
                } else if (cgst > 0) {
                    $('.hide-show-scgst').show();
                    $('.hide-show-igst').hide();
                    $('.sale_csgst_tax_view').number(cgst, digits);
                    $('#detailed_sale_item_gsttax').show();
                } else {
                    $('.indian-gstr').hide();
                    $('#detailed_sale_item_gsttax').hide();
                }
            } else {
                $('.indian-gstr').hide();
                if ($('#detailed_sale_item_tax tbody tr').length > 0) {
                    $('#detailed_sale_item_tax').show();
                }
            }
        }

        //return item line calculation
        var length_return = data.items_return.length;
        $('.sales-return-total-count').html(length_return);
        var returnTaxDetails = [];
        var returnigst = 0;
        var returncgst = 0;
        $('#viewsale_return_print_list').remove();
        $('#viewsale_return_print_view').append('<div id="viewsale_return_print_list">');
        var app = "<div><div class='table-responsive'><table class='table table-borderless'>";
        for (var j = 0; j < length_return; j++) {
            var date = data.items_return[j].returnArray['returnDate'];
            var timeStamp_value = parseInt(date.$date.$numberLong);
            var timeZone = PosnicPro.timeZone();
            var DateFormat = moment(timeStamp_value).tz(timeZone).format('YYYY/MM/DD LT');
            var updateDate = PosnicPro.convertDate(DateFormat);

            var head = '<thead><tr><td>' + (j + 1) + '</td><td><span class="text-danger">' + data.items_return[j].returnArray['returnId'] + '</span></td><td colspan="4"><span class="text-danger">' + updateDate + '</span></td><td colspan="3">' +
                '<a href="#/sales/' + data.items_return[j].returnArray['returnObjId'].$oid + '/returnprint" data-module="sales" data-access = "read" data-id="sales/' + data.items_return[j].returnArray['returnObjId'].$oid + '/returnprint" data-toggle="tooltip" title="print" class="point-cursor btn btn-success-rgba"><i class="feather icon-printer"></i></a></td></tr><tr class="row100 head">' +
                '<th></th>' +
                '<th><lang class="lang_name_title">Name </lang></th>' +
                '<th><lang class="lang_price_title">Price </lang></th>' +
                '<th><lang class="lang_qty_title">Qty </lang></th>' +
                '<th> <lang class="lang_discount_title">Discount </lang></th>' +
                '<th><lang class="lang_module_tax">Tax </lang></th>' +
                '<th class="text-right"><lang class="lang_total_title">Total </lang></th>' +
                '</tr></thead>';
            app = app + '' + head + '';


            $.each(data.items_return[j].returnArray['returnValue'], function (key, val) {
                var tax = val.tax;
                var tax_type = val.tax_type;
                if (tax_type === 'exclusive') {
                    var price = val.item_price;
                } else {
                    var price = val.item_price / ((tax / 100) + 1);
                }
                var discount = Number(val.item_discount > 0 ? val.item_discount : val.item_discount_percentage) || 0;
                var discountSign = (val.item_discount > 0) ? currency : '%';

                returnigst += val.igst_tax;
                returncgst += val.cgst_tax;

                if (discountSign === '%') {
                    var priceAmount = (((price.toFixed(digits)) * val.item_quantity) - (((price.toFixed(digits)) * val.item_quantity) * (discount / 100)));
                } else {
                    var priceAmount = (((price.toFixed(digits)) * val.item_quantity) - (discount * val.item_quantity));
                }
                var returndiscount_percentage = '--';
                if (discount !== 0) {
                    if (discountSign === '%') {
                        returndiscount_percentage = '' + discount + ' ' + discountSign + '';
                    } else {
                        returndiscount_percentage = '' + discountSign + ' ' + Number(discount).toFixed(digits) + '';
                    }
                }
                var tax_percentage = '--';
                if (tax !== 0) {
                    tax_percentage = '' + tax + '%';
                }
                let item_unit = (typeof (val.item_unit) != "undefined" && val.item_unit !== null) ? val.item_unit : 'qty';
                var body = '<tbody><tr id="return_col"> ' +
                    '<td></td>' +
                    '<td width="30%">' + escapePayment(val.item_name) + '</td>' +
                    '<td>' + currency + '&nbsp;<span class="number">' + price + '</span> </td>' +
                    '<td>' + PosnicPro.formatQuantity(val.item_quantity, item_unit) + ' ' + item_unit + '</td>' +
                    '<td>' + returndiscount_percentage + '</td>' +
                    '<td>' + tax_percentage + '</td>' +
                    '<td class="text-right">' + currency + '&nbsp;<span class="number">' + val.total_amount + '</span> </td>' +
                    '</tr></tbody>';

                app = app + '' + body + '';

                // Return item tax calculation mirrors the main item rules
                var gstActionReturn = PosnicPro.local.get('gst_action');
                var gstEnabledReturn = (gstActionReturn === 'enable' && data.gst === 'enable');

                var returnTaxFieldsArr = Array.isArray(val.tax_fields)
                    ? val.tax_fields
                    : (val.tax_fields ? [val.tax_fields] : []);
                var hasReturnTaxFields = returnTaxFieldsArr.length > 0;

                var returnHsnCode = (val.hsncode || val.hsn_code || '').toString().trim();
                var hasReturnHsn = returnHsnCode !== '';

                // Same HSN detection for return lines: if no explicit
                // hsncode/hsn_code but tax_name looks like an HSN code
                // (numeric, >= 4 digits), use that as the HSN code so Tax
                // Details can show a single HSN row when GST is disabled.
                if (!hasReturnHsn) {
                    var returnTaxName = (val.tax_name || '').toString().trim();
                    if (/^[0-9]{4,}$/.test(returnTaxName)) {
                        returnHsnCode = returnTaxName;
                        hasReturnHsn = true;
                    }
                }

                if (gstEnabledReturn && hasReturnTaxFields) {
                    var taxItemLength = returnTaxFieldsArr.length;
                    for (var y = 0; y < taxItemLength; y++) {
                        var taxItem = returnTaxFieldsArr[y];
                        var taxAmount = (priceAmount / 100) * taxItem.tax_value;
                        var rawId = taxItem.tax_id || '';
                        var taxId = (rawId && (rawId.$oid || rawId)) || '';
                        returnTaxDetails.push({
                            "tax_id": taxId,
                            "tax_name": taxItem.tax_name,
                            "tax_value": taxAmount
                        });
                    }
                } else if (!gstEnabledReturn) {
                    // GST disabled: same three-way split as main items
                    if (hasReturnHsn && val.tax > 0) {
                        var taxAmountHsnReturn = (priceAmount / 100) * val.tax;
                        returnTaxDetails.push({
                            "tax_id": returnHsnCode,
                            "tax_name": returnHsnCode,
                            "tax_value": taxAmountHsnReturn
                        });
                    } else if (!hasReturnHsn && returnTaxFieldsArr.length > 1) {
                        for (var y2 = 0; y2 < returnTaxFieldsArr.length; y2++) {
                            var rField = returnTaxFieldsArr[y2];
                            var rAmount = (priceAmount / 100) * rField.tax_value;
                            var rRawId = rField.tax_id || '';
                            var rId = (rRawId && (rRawId.$oid || rRawId)) || '';
                            returnTaxDetails.push({
                                "tax_id": rId,
                                "tax_name": rField.tax_name || '',
                                "tax_value": rAmount
                            });
                        }
                    }
                    // Else: simple return tax (no HSN, no group) => no rows
                }

            });

        }
        app = app + '</table></div></div>';
        $('#viewsale_return_print_view').append(app);

        var returnItemData = PosnicPro.nestedTaxCalculation(returnTaxDetails);
        $(returnItemData).each(function (key, val) {
            if ((val.amount).toFixed(digits) > 0.00) {
                var rowHTMLTaxLine = ' <tr> ' +
                    '    <td style="display:none;">' + val.tax_id + '</td>' +
                    '    <td>' + val.tax_name + '</td>' +
                    '    <td>' + currency + '&nbsp;<span class="number">' + val.amount + '</span> </td>' +
                    '</tr>';
            }
            $('#detailed_sale_itemreturn_tax tbody').append(rowHTMLTaxLine);
        });

        $('.return-percentage-print-hideshow,.hide-sale-return-tax,#detailed_sale_itemreturn_tax,#detailed_sale_itemreturn_gsttax').hide();
        if (data.return_discount > 0) {
            $('.return-percentage-print-hideshow').show();
            $('.sales-return-discount-value').number(data.return_discount, digits);
        }
        if (data.return_tax > 0) {
            $('.hide-sale-return-tax').show();
            $('#return_tax_view').number(data.return_tax, digits);
        }

        roundOffValue = Number(data.return_round_off) || 0;
        sign = roundOffValue >= 0 ? '+' : '-';
        let roundOff = '';
        if (roundOffValue !== 0) {
            roundOff = '<td><lang class="lang_round_off_2">Round Off :</lang></td>' +
                '<td class="pull-right">' + currency + '&nbsp;(' + sign + ')<span class="number">' + Math.abs(roundOffValue).toFixed(digits) + '</span></td>';
        }
        let returnExtraDiscount = '';
        if (Number(data.return_extra_discount) > 0) {
            returnExtraDiscount = '<td><lang class="lang_discount_title">Discount</lang></td>' +
                '<td class="pull-right">' + currency + '&nbsp;-<span class="number">' + data.return_extra_discount + '</span></td>';
        }
        $('#return_extra_discount_view').append(returnExtraDiscount);
        $('#return_round_off_view').append(roundOff);
        $('#return_total_amount_view').number(data.items_return_total, digits);
        $('#return_subtotal_amount_view').number(data.items_return_subtotal, digits);

        if (data.sale_process === 'FullReturn' || data.sale_process === 'PartialReturn') {
            /* Indian gst calculation */
            if (PosnicPro.local.get('gst_action') === 'enable' && data.gst === 'enable') {
                $('.return-indian-gstr').show();
                if (returnigst > 0) {
                    $('.hide-show-igst').show();
                    $('.hide-show-scgst').hide();
                    $('.return_igst_tax_view').number(returnigst, digits);
                    $('#detailed_sale_itemreturn_gsttax').show();
                } else if (returncgst > 0) {
                    $('.hide-show-scgst').show();
                    $('.hide-show-igst').hide();
                    $('.return_csgst_tax_view').number(returncgst, digits);
                    $('#detailed_sale_itemreturn_gsttax').show();
                } else {
                    $('.return-indian-gstr').hide();
                    $('#detailed_sale_itemreturn_gsttax').hide();
                }

            } else {
                $('.return-indian-gstr').hide();
                if ($('#detailed_sale_itemreturn_tax tbody tr').length > 0) {
                    $('#detailed_sale_itemreturn_tax').show();
                }
            }
        }

        // Limit number formatting to this receipt. The report behind it may mix currencies.
        $('#sales_view span.number').number(true, digits);
        var headers = $('#viewsale_edit_print_view thead th');
        $('#viewsale_edit_print_view tbody tr, #viewsale_return_print_view tbody tr').each(function () {
            $(this).children('td').each(function (index) {
                $(this).attr('data-sale-label', headers.eq(index).text().trim());
            });
        });
    },
    showSalesEditPage: function (id, { parkedOnly = false, retryDialog } = {}) {
        var loader = $(".loader-edit-sale");
        const spinner = $("<div class='loadingSpinner'></div>").appendTo(loader);
        const route = location.hash;
        const request = parkedOnly
            ? { url: 'sales/' + id, timeout: 15000, quietStatuses: [0, 404, 408, 410, 500, 502, 503, 504] }
            : 'sales/' + id;
        const current = () => {
            spinner.remove();
            if (parkedOnly && location.hash !== route) return false;
            if (retryDialog) {
                if (!retryDialog.open) return false;
                // A manual retry replaces this warning without taking the
                // cashier back to history via its normal close handler.
                retryDialog.onclose = null;
                retryDialog.close();
                retryDialog.remove();
            }
            return true;
        };
        const stop = loadIssue => {
            $('.page_loader').hide();
            $('#sales_new').show();
            PosnicPro.sales.clearChangedHold();
            PosnicPro.sales.editSaleId = id;
            PosnicPro.sales.EditRecentSaleParams = {
                sale_process: 'Hold',
                changedHold: { id, beforeEdit: true, stillParked: false, loadIssue }
            };
            PosnicPro.sales.reviewChangedHold();
        };
        PosnicPro.get(request, function (response) {
            if (!current()) return;
            if (parkedOnly && (response?.type !== 'success' || !response.data)) return stop('unavailable');
            if (response.type === 'success') {
                // A resume link must never silently become a regular edit.
                if (parkedOnly && (response.data.sale_process !== 'Hold' ||
                    response.data.payment_status !== 'Unpaid')) return stop();
                data = response.data;
                PosnicPro.sales.editSaleId = data._id || data.id || data.sales_document_id || id;

                // Detect dedicated KOT edit sales route (#/kotsales/{id}/edit) even
                // when the page is opened directly or via reload, and ensure the
                // internal flags reflect that we are in the KOT edit flow.
                var currentHash = (typeof window !== 'undefined' && window.location && window.location.hash)
                    ? window.location.hash
                    : '';
                var isKotEditRoute = (currentHash.indexOf('kotsales/') !== -1 && currentHash.indexOf('/edit') !== -1);

                if (isKotEditRoute) {
                    PosnicPro.sales.saleProcess = 'KOT';
                    PosnicPro.kotorder = PosnicPro.kotorder || {};
                    PosnicPro.kotorder.editSaleId = PosnicPro.sales.editSaleId;
                }
                let extra_discount_type = data.extra_discount_type;
                let extra_discount = data.extra_discount;
                $('#extraDisc').text(extra_discount);
                $('#extraDisc').editable('setValue', extra_discount);
                PosnicPro.sales.view.changeExtraDiscType(extra_discount_type);
                if (PosnicPro.local.get('inline_sale') === 'enable' || extra_discount !== 0) {
                    $('.addDisc-hide-show').show();
                } else {
                    $('.addDisc-hide-show').hide();
                    $('#extraDisc').text(0);
                    $('#extraDisc').editable('setValue', 0);
                }
                $('#extraDisc').prop('disabled', false);
                $('#extraDisc').removeClass('extraDisc');
                if (data.sale_process === 'Add' || data.sale_process === 'Edit' || data.sale_process === 'Hold' || data.sale_process === 'PartialReturn' || data.sale_process === 'KOT') {
                    $('#receiving_add_item_name,#sales_new_item_name').val('');
                    if (!(PosnicPro.sales.kotPaymentMode === true && PosnicPro.sales.paymentOnlyMode === true)) {
                        $('.page_loader,#osk-container,#clearSaleButton,.return_discount_show').hide();
                        if (PosnicPro.sales && PosnicPro.sales.syncActionTooltips) { PosnicPro.sales.syncActionTooltips(); }
                        $('.page-title-box,#sales_new_item_name,#sales_new,#closeSaleButton,.return_discount_hide').show();
                        $('.changeSalesBtnText').html('<lang class="lang_updatebtn_title">Update</lang>');
                    }
                    // As an additional safeguard, if this edit page was reached via
                    // the dedicated KOT route (#/kotsales/{id}/edit), always show
                    // "Update" on the primary button so it never falls back to "Save".
                    if (typeof isKotEditRoute !== 'undefined' && isKotEditRoute) {
                            $('.changeSalesBtnText').html('<lang class="lang_updatebtn_title">Update</lang>');
                    }
                    $("#tax").prop('disabled', false);
                    //                    $(".changeSalesBtnText").text(PosnicPro.i18n.t('lang_refresh_title', 'Update'));
                    $('#holdSaleButton').hide();

                    /*New Sales*/
                    PosnicPro.sales.recentMenu.editItems(id, response.data, 'edit');
                } else {
                    $('#edit_sales_' + id).css('pointer-events', 'none');
                    $('#edit_icon_' + id).addClass('sales_icons');
                    hasher.setHash('sales');
                }
            }
        }, parkedOnly ? xhr => {
            if (xhr.status === 401 || !current()) return;
            const retryable = xhr.status === 0 || xhr.status === 408 || xhr.status >= 500;
            stop(retryable ? 'retry' : 'unavailable');
        } : null);
    },
    /*For Sales Return action*/
    returnPage: function (page, id) {
        PosnicPro.sales.defaultCustomer = false;
        $('#extraDisc').text(0);
        $('#extraDisc').editable('setValue', 0);
        $('#extraDisc').prop('disabled', true);
        $('#extraDisc').addClass('extraDisc');
        $('#percentIcon, #rupeeIcon').css('pointer-events', 'none').css('opacity', '0.8');
        $("#paymentreturnhistory").hide();
        $("#sales_new_items_table tbody tr").remove();
        $('.salesBalanceAmount,#payment_id').show();
        $("#save_submit,#check_button").attr("disabled", true);
        $("#sales_new_items_table,#paymentdisplay,#return_tax,#return_disc,#return_discount").addClass("customer-display-hide");
        $("#sales_new_items_table,#paymentdisplay,#return_tax").removeClass("display-block");
        $("#refund_pay_hide,#refund_pay_total,#refund_sub_hide,#refund_sub_total").show();
        $(".save_return_submit,#sub_hide,#sub_total_hide,#pay_hide,#pay_total_hide,#show_last_created_sale").hide();
        $("#check_button,#return_button,.return_discount_show").show();
        $("#return_button").removeAttr("disabled");
        $("#items_view_hide,#holdSaleButton,.return_discount_hide").css("display", "none");
        $("#return_view_hide,#button_return").css("display", "block");
        (PosnicPro.local.get('gst_action') === 'enable') ? $('.indian-gstr').show() : $('.indian-gstr').hide();
        $('#sales_tax_return_value,.sales_discount_return_value').text("0.00");

        $('.return_sale_only_show').show();
        $("#sales-text-change").html('<lang class="lang_return_sale">Return Sale</lang>');
        $(".return_table_head_hide").text(PosnicPro.i18n.t('lang_returning', 'Returning'));
        $(".sale_table_head_hide").text(PosnicPro.i18n.t('lang_sold', 'Sold'));
        $('.kot-save-hide').hide();
        //sold item table
        var myobj = document.getElementById("table_return_page");
        myobj.remove();
        var newDiv = document.createElement("div");
        newDiv.id = "table_return_page";
        var element = document.getElementById("table_return_page_parent");
        element.appendChild(newDiv);
        $('#sales_table').find('table').attr('id', 'sales_new_items_table');
        var sales_table = $("#sales_table").html();
        $("#table_return_page").html(sales_table);
        $('#table_return_page thead th:last-child').html('<lang class="lang_move_to_return">Move to Return</lang>');
        $("#viewtest").hide();

        //return item table
        var myobj = document.getElementById("table_sale_page");
        myobj.remove();
        var newDiv = document.createElement("div");
        newDiv.id = "table_sale_page";
        var element = document.getElementById("table_sale_page_parent");
        element.appendChild(newDiv);
        $('#return_table').find('table').attr('id', 'sales_return_items_table');
        var return_table = $("#return_table").html();
        $("#table_sale_page").html(return_table);
        $('#table_sale_page thead th:last-child').html('<lang class="lang_cancel_return">Cancel Return</lang>');
        // Mirror the translated headings on compact rows without inserting text
        // into price cells that the return calculation reads. Both the observer
        // and its target belong to this table and disappear when it is replaced.
        document.querySelectorAll('#table_return_page thead, #table_sale_page thead').forEach(function (head) {
            const table = head.closest('table');
            const refreshLabels = function () {
                head.querySelectorAll('th').forEach(function (cell, index) {
                    const label = cell.textContent.trim().replace(/\s+/g, ' ');
                    table.style.setProperty('--return-label-' + (index + 1), JSON.stringify(label));
                    if (!cell.nextElementSibling) table.style.setProperty('--return-action', JSON.stringify(label));
                });
            };
            refreshLabels();
            new MutationObserver(refreshLabels).observe(head, { childList: true, subtree: true, characterData: true });
        });
        $("#return_view_hide").hide();
        //call edit value load function
        PosnicPro.sales.view.showReturnSalesProcess(id);
        //remove table id
        $('#sales_table').find('table').removeAttr('id');
        $('#return_table').find('table').removeAttr('id');
        $('#time-format').addClass('commonDate');
        $('#time-format').removeClass('commonEditDate');
    },
    showReturnSalesProcess: function (id) {
        var loader = $(".loader-return-sale");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        PosnicPro.get('sales/' + id, function (response) {
            if (response.type === 'success') {
                data = response.data;

                // For returns we always work with the resolved currency
                // extra discount amount stored in sale_extra_discount.
                // This is already the final rupee value regardless of
                // whether the original discount was a percentage or a
                // fixed amount.
                var rawSalesTotal = (parseFloat(data.sales_total || 0) || 0);
                var rawRoundOff = (parseFloat(data.sales_round_off || 0) || 0);
                var extraDiscountType = (data.extra_discount_type || '').toString().toLowerCase();
                var extraDiscountInput = (data.extra_discount !== null && data.extra_discount !== undefined)
                    ? parseFloat(data.extra_discount)
                    : 0;
                var saleExtraDiscountAmount = (data.sale_extra_discount !== null && data.sale_extra_discount !== undefined)
                    ? parseFloat(data.sale_extra_discount)
                    : 0;

                var absoluteSaleExtraDiscount = !isNaN(saleExtraDiscountAmount) ? saleExtraDiscountAmount : 0;
                if (absoluteSaleExtraDiscount === 0 && !isNaN(extraDiscountInput) && extraDiscountInput !== 0) {
                    if (extraDiscountType === 'percent') {
                        var itemsAfterExtra = rawSalesTotal - rawRoundOff;
                        if (itemsAfterExtra > 0) {
                            var rate = extraDiscountInput / 100;
                            var baseBeforeExtra = itemsAfterExtra / (1 - rate);
                            absoluteSaleExtraDiscount = baseBeforeExtra - itemsAfterExtra;
                        }
                    } else {
                        absoluteSaleExtraDiscount = extraDiscountInput;
                    }
                }
                if (isNaN(absoluteSaleExtraDiscount)) {
                    absoluteSaleExtraDiscount = 0;
                }

                var baseSalesTotal = rawSalesTotal + absoluteSaleExtraDiscount - rawRoundOff;

                var saleExtraValueForReturn;
                if (extraDiscountType === 'percent') {
                    if (!isNaN(extraDiscountInput) && extraDiscountInput !== 0) {
                        saleExtraValueForReturn = extraDiscountInput;
                    } else if (baseSalesTotal > 0 && absoluteSaleExtraDiscount > 0) {
                        saleExtraValueForReturn = (absoluteSaleExtraDiscount / baseSalesTotal) * 100;
                    } else {
                        saleExtraValueForReturn = 0;
                    }
                } else {
                    saleExtraValueForReturn = absoluteSaleExtraDiscount;
                }

                var returnMoney = window.PosnicReceiptDesign.receiptMoney(response.data, PosnicPro.local.get('currencySign'));
                PosnicPro.sales.extraDiscount = {
                    returnMoney: returnMoney,
                    sales_total: baseSalesTotal,
                    sale_extra_discount: saleExtraValueForReturn,
                    extra_discount_type: extraDiscountType,
                    sales_round_off: rawRoundOff
                };

                // Populate the (read-only) Extra Discount field on the
                // return summary with the original sale's extra discount
                // value so that users immediately see it when opening the
                // Return screen. For amount-based discounts we display the
                // resolved rupee amount; for percentage discounts we show
                // the percentage.
                var uiExtraDiscount;
                if (extraDiscountType === 'percent') {
                    uiExtraDiscount = saleExtraValueForReturn;
                } else {
                    uiExtraDiscount = absoluteSaleExtraDiscount;
                }
                if (!isNaN(uiExtraDiscount) && uiExtraDiscount !== 0) {
                    var uiExtraFormatted = Number(uiExtraDiscount).toFixed(extraDiscountType === 'percent' ? 2 : returnMoney.digits);
                    $('#extraDisc').text(uiExtraFormatted);
                    $('#extraDisc').editable('setValue', uiExtraFormatted);
                }

                if (absoluteSaleExtraDiscount !== 0) {
                    $('.addDisc-hide-show').show();
                } else {
                    $('.addDisc-hide-show').hide();
                    $('#extraDisc').text(0);
                    $('#extraDisc').editable('setValue', 0);
                }
                if (data.discount_amount > 0) {
                    $('#salesReturnSign').html('$');
                    $("#sales_return_discountpercent").html(data.discount_amount);
                } else {
                    $('#salesReturnSign').html('%');
                    $("#sales_return_discountpercent").html(data.discount);
                }

                if (data.partial_check === 'true') {
                    $("#paymentreturnhistory").show();
                    $('.payreturntext').html(data.payment_mode);
                    $('.duebalance').number(data.payment_pending, 2);
                    let amount = data.wallet_amount - data.partial_balance;
                    let strAmount = amount.toString();
                    let amounts = strAmount.replace(/([-])+/g, '');
                    $('.payreturnamount').number(amounts, 2);
                    $('.walletreturnamount').number(data.wallet_amount, 2);
                }

                if (data.sale_process === 'Add' || data.sale_process === 'PartialReturn' || data.sale_process === 'FullReturn' || data.sale_process === 'Edit') {
                    $('#receiving_add_item_name,#sales_new_item_name').val('');
                    $('.page_loader,#osk-container,#clearSaleButton').hide();
                        if (PosnicPro.sales && PosnicPro.sales.syncActionTooltips) { PosnicPro.sales.syncActionTooltips(); }
                    $('.page-title-box,#sales_new,#closeSaleButton').show();
                    /*New Sales*/
                    $('.payment_mode').val(data.payment_mode);
                    $('.payment_mode').attr('checked', false);
                    $('.payment_detail').removeClass('active');
                    if (data.payment_mode && data.payment_mode.trim() !== '') {
                        var selectorId = '#' + data.payment_mode.trim();
                        $(selectorId).val(data.payment_mode).attr('checked', 'checked');
                        $('.' + data.payment_mode.trim() + '_active').addClass('active');
                    }
                    $('#sales_new_item_name').focus();
                    PosnicPro.sales.recentMenu.editItems(id, response.data, 'return');
                    $('#sales_returned_table tbody').html('');
                    $('#sale_return_view_table').html('');
                    $('#sale_return_view_list').remove();
                    $('#sale_return_view_table').append('<div id="sale_return_view_list">');
                    var currency = $('<span>').text(returnMoney.label).html();
                    var returnDigits = returnMoney.digits;
                    var app = '';
                    var historyText = function (value) { return PosnicPro.escapeHtml(String(value ?? '')); };
                    let returnTotal = 0.00;
                    let returnRoundOff = 0.00;
                    let returnExtraDiscount = 0.00;
                    for (var i = 0; i < response.data.items_return.length; i++) {
                        var date = response.data.items_return[i].returnArray['returnDate'];
                        var timeStamp_value = parseInt(date.$date.$numberLong);
                        var timeZone = PosnicPro.timeZone();
                        var DateFormat = moment(timeStamp_value).tz(timeZone).format('YYYY/MM/DD LT');
                        var updateDate = PosnicPro.convertDate(DateFormat);
                        var event = response.data.items_return[i].returnArray;
                        var lines = event.returnValue || [];
                        var receiptId = historyText(event.returnId);
                        var head = '<div class="table-responsive" tabindex="0" role="region" aria-label="' + receiptId + '">' +
                            '<table class="table" id="table_return_item_length' + (i ? '-' + i : '') + '">' +
                            '<thead>' +
                            '<tr><th class="text-left"><lang class="lang_name_title">Name </lang></th>' +
                            '<th class="text-right"><lang class="lang_price_title">Price </lang></th>' +
                            '<th class="text-center"><lang class="lang_qty_title">Qty </lang></th>' +
                            '<th class="text-center"> <lang class="lang_discount_title">Discount </lang></th>' +
                            '<th class="text-center"><lang class="lang_module_tax">Tax </lang></th>' +
                            '<th class="text-right"><lang class="lang_total_title">Total </lang></th>' +
                            '</tr></thead>';
                        var breakdown = head;
                        var total = 0, priceValue = 0, discountTotal = 0;
                        returnRoundOff = response.data.items_return[i].returnArray.roundOff;
                        returnExtraDiscount = response.data.items_return[i].returnArray.extraDiscount;
                        returnTotal = response.data.items_return[i].returnArray.itemsTotalAmount;
                        $.each(response.data.items_return[i].returnArray['returnValue'], function (key, val) {
                            total += val.total_amount;

                            var addSalesLineDiscount = (val.item_discount > 0) ? val.item_discount : val.item_discount_percentage;
                            var fixedDiscount = val.item_discount > 0;
                            var tax_type = val.tax_type;
                            var taxTypeText;
                            if (tax_type === 'exclusive') {
                                taxTypeText = "Exc";
                                var price = val.item_price;
                            } else {
                                taxTypeText = "Inc";
                                var price = val.item_price / ((val.tax / 100) + 1);
                            }
                            priceValue += (price * val.item_quantity);

                            var discount_percentage = '--';
                            if (addSalesLineDiscount !== 0) {
                                if (!fixedDiscount) {
                                    discount_percentage = Number(addSalesLineDiscount) + ' %';
                                    discountTotal += (((price.toFixed(returnDigits)) * val.item_quantity) * (addSalesLineDiscount / 100));
                                } else {
                                    discount_percentage = currency + ' ' + Number(addSalesLineDiscount).toFixed(returnDigits);
                                    discountTotal += (addSalesLineDiscount * val.item_quantity);
                                }
                            }
                            var tax = '--';
                            if (val.tax !== 0) {
                                tax = '' + val.tax + '%';
                            }
                            var body = '<tbody><tr>' +
                                '    <td  class="text-left" width="30%">' + $('<span>').text(val.item_name || '').html() + '</td>' +
                                '    <td class="text-right">' + currency + '&nbsp;<span class="return-history-amount">' + price.toFixed(returnDigits) + '</span></td>' +
                                '    <td class="text-center">' + val.item_quantity + '</td>' +
                                '    <td class="text-center">' + discount_percentage + '</td>' +
                                '    <td class="text-center">' + tax + '</td>' +
                                '    <td class="text-right">' + currency + '&nbsp;<span class="return-history-amount">' + val.total_amount.toFixed(returnDigits) + '</span></td>' +
                                '</tr></tbody>';

                            breakdown += body;
                            $('table#sales_return_items_table tr#sales_new_tablerow_content_area').remove();
                        });
                        let returnViewRoundOff = (returnRoundOff !== 0) ? returnRoundOff : 0.00;
                        let returnViewExtraDiscount = (returnExtraDiscount !== 0) ? returnExtraDiscount : 0.00;
                        let sign = returnViewRoundOff >= 0 ? '(+)' : '(-)';
                        let returnViewTotal = (returnTotal !== 0) ? returnTotal : total;
                        var foot = '<tbody><tr>' +
                            '<td colspan="4"><span class="pull-right"><b><lang class="lang_sub_total">Sub Total</lang></b></span></td><td colspan="2"><span class="pull-right"><b>' + currency + '&nbsp;' + priceValue.toFixed(returnDigits) + '</b></span></td></tr>' +
                            '<tr><td colspan="4"><span class="pull-right"><b><lang class="lang_discount_amount_2">Discount Amount</lang></b></span></td><td colspan="2"><span class="pull-right">-<b>' + currency + '&nbsp;' + discountTotal.toFixed(returnDigits) + '</b></span></td>' +
                            '<tr><td colspan="4"><span class="pull-right"><b><lang class="lang_tax_amount">Tax Amount</lang></b></span></td><td colspan="2"><span class="pull-right"><b>' + currency + '&nbsp;' + (total - (priceValue - discountTotal)).toFixed(returnDigits) + '</b></span></td>' +
                            '<tr><td colspan="4"><span class="pull-right"><b><lang class="lang_round_off">Round Off</lang></b></span></td><td colspan="2"><span class="pull-right"><b>' + currency + '&nbsp;' + sign + '&nbsp;' + Math.abs(returnViewRoundOff).toFixed(returnDigits) + '</b></span></td>' +
                            '<tr><td colspan="4"><span class="pull-right"><b><lang class="lang_extra_discount">Extra Discount</lang></b></span></td><td colspan="2"><span class="pull-right"><b>' + currency + '&nbsp;' + Math.abs(returnViewExtraDiscount).toFixed(returnDigits) + '</b></span></td>' +
                            '<tr><td colspan="4"><span class="pull-right"><b><lang class="lang_grand_total">Grand Total</lang></b></span></td><td colspan="2"><span class="pull-right"><b>' + currency + '&nbsp;' + returnViewTotal.toFixed(returnDigits) + '</b></span></td>' +
                            '</tr><tr><td colspan="6"></td></tr></tbody>';
                        var description = lines.map(function (line) {
                            return '<bdi>' + historyText(line.item_name) + ' × ' + historyText(line.item_quantity) + '</bdi>';
                        }).join(', ');
                        app += '<details class="prior-refund"><summary><span class="refund-facts">' +
                            '<b><lang class="lang_already_returned">Already Returned</lang></b>' +
                            '<bdi class="refund-id">' + receiptId + '</bdi><bdi>' + historyText(updateDate) + '</bdi>' +
                            '<span>' + description + '</span><strong><bdi>' + currency + '&nbsp;' + returnViewTotal.toFixed(returnDigits) + '</bdi></strong>' +
                            '</span></summary>' + breakdown + foot + '</table></div></details>';
                    }
                    $('#sale_return_view_list').html(app).insertAfter('#table_return_page');
                    PosnicPro.i18n.apply(document.getElementById('sale_return_view_list'));
                    $('#sale_return_view_list .return-history-amount').number(true, returnDigits);

                    $('.sales-inline-hide').hide();
                } else {
                    $('#return_sales_' + id).css('pointer-events', 'none');
                    $('#return_icon_' + id).addClass('sales_icons');
                    hasher.setHash('sales');
                }
                $('span.number').number(true, 2);
                $("#sales_return_items_table tbody tr").remove();
                PosnicPro.sales.calculation.updateReturnCounts();
                $('#sales_return_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="9"><div class="text-center text-dark"> <p class="table_cart_content"><lang class="lang_empty_return">Return Items Order Empty</lang></p></div><img loading="lazy" decoding="async" src="static/images/general/wallet.svg" class="img-fluid sales-cart-image" style="opacity: 0.4;width: 100%;" alt="wallet"></td></tr>');
                var imgHeight = $(window).height() - 500;
                $('.sales-cart-image').height(imgHeight);
                let extra_discount_type = data.extra_discount_type;
                PosnicPro.sales.view.changeExtraDiscType(extra_discount_type);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
            loader.find(".loadingSpinner:first").remove();
        });
    },
    /*sold order printing process held by this function for normal sale order*/
    /*
     * Which paper this print uses. Normally the shop's Print Type setting
     * decides, but the post-sale panel can ask for one explicitly (owner:
     * "Print recept i would like to have thermal as well a4 option"), so an
     * override wins for the duration of that one print and is cleared after.
     */
    _layoutOverride: null,
    /*
     * Amount in words - a required line on an Indian tax invoice and the
     * usual defence against a hand-altered figure. Indian grouping
     * (crore / lakh / thousand), not the Western short scale, because that
     * is what the document is read against here.
     */
    _amountInWords: function (amount) {
        var n = Math.abs(Number(amount) || 0);
        var minor = Math.round(n * 100);
        var whole = Math.floor(minor / 100);
        var frac = minor % 100;
        var ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
            'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
            'Seventeen', 'Eighteen', 'Nineteen'];
        var tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
        function two(x) {
            if (x < 20) { return ones[x]; }
            return tens[Math.floor(x / 10)] + (x % 10 ? ' ' + ones[x % 10] : '');
        }
        function three(x) {
            var h = Math.floor(x / 100), r = x % 100;
            return (h ? ones[h] + ' Hundred' + (r ? ' and ' : '') : '') + (r ? two(r) : '');
        }
        function indian(x) {
            if (x === 0) { return 'Zero'; }
            var parts = [];
            var crore = Math.floor(x / 10000000); x %= 10000000;
            var lakh = Math.floor(x / 100000); x %= 100000;
            var thousand = Math.floor(x / 1000); x %= 1000;
            if (crore) { parts.push(indian(crore) + ' Crore'); }
            if (lakh) { parts.push(two(lakh) + ' Lakh'); }
            if (thousand) { parts.push(two(thousand) + ' Thousand'); }
            if (x) { parts.push(three(x)); }
            return parts.join(' ');
        }
        var out = indian(whole) + (whole === 1 ? ' Rupee' : ' Rupees');
        if (frac > 0) { out += ' and ' + two(frac) + (frac === 1 ? ' Paisa' : ' Paise'); }
        return out + ' Only';
    },
    _isA4: function () {
        if (PosnicPro.sales.view._layoutOverride) {
            return PosnicPro.sales.view._layoutOverride === 'a4';
        }
        // read the setting directly here - this IS the base case
        return typeof print_type !== 'undefined' && print_type && String(print_type.value) === 'a4';
    },
    /*
     * The receipt templates (thermal and A4) are injected into their modal
     * bodies by the Settings page. A till that never opened Settings has an
     * EMPTY A4 body, so asking for an A4 invoice printed a blank sheet -
     * the same shape of bug as the tax flag: a feature depending on a page
     * the user had no reason to visit. Fetch them on demand instead, once.
     */
    _ensurePrintTemplates: function (done) {
        var wantA4 = PosnicPro.sales.view._isA4();
        var $body = wantA4 ? $('.print-modal-a4-body') : $('.print-modal-body');
        if ($.trim($body.html() || '').length > 0) { done(); return; }
        var branchId = PosnicPro.local.get('branch_id_set');
        PosnicPro.get({ url: 'branches/getOneStore', data: 'id=' + branchId }, function (r) {
            var d = (r && r.data) || {};
            if (wantA4) {
                $('.import-print').html(d.regular_body_print || d.print_a4html || '');
            } else {
                $('.import-standard-print').html(d.thermal_body_print || d.print_standard_html || '');
            }
            done();
        }, function () { done(); /* print what we have rather than nothing */ });
    },
    printSale: function (id, name, isKotHistoryPrint, layoutOverride, options) {
        // Assist reprints must leave the active checkout and its paper choice untouched.
        if (options?.propagateFailure && options.preserveWorkspace && name === 'sale') {
            return new Promise(function (resolve, reject) {
                PosnicPro.get('sales/' + id, function (response) {
                    try {
                        const sale = response?.data;
                        if (response?.type !== 'success' || !sale || String(sale._id) !== String(id))
                            throw new Error('Could not verify this receipt. Reopen the sale before printing.');
                        if (!PosnicPro.receiptDesigner?.printSale || /Return/.test(sale.sale_process || ''))
                            throw new Error('Open the sale to print this document.');
                        options.beforeDispatch?.();
                        resolve(PosnicPro.receiptDesigner.printSale(sale, layoutOverride, !!isKotHistoryPrint, options));
                    } catch (error) { reject(error); }
                }, function () { reject(new Error('Could not load this receipt. Check your connection.')); });
            });
        }
        PosnicPro.sales.view._layoutOverride =
            (layoutOverride === 'a4' || layoutOverride === 'standard') ? layoutOverride : null;
        /* The PAPER has to follow the same choice. printView resolves the page
           size and stylesheet from the shop setting, so picking A4 content
           without this printed the invoice onto an 80mm thermal page. */
        PosnicPro._printTypeOverride = PosnicPro.sales.view._layoutOverride;

        $('.Hide-Disc').show();
        $('.gst-text-value,.print_igst_tax_view,.cgst-text-value,.print_csgst_tax_view').html('');

        PosnicPro.get('sales/' + id, function (response) {
            // A failed lookup used to end here in silence, so pressing Print
            // Receipt appeared to do nothing at all. Say what went wrong.
            if (!response || response.type !== 'success') {
                var reason = (response && response.message)
                    ? response.message
                    : PosnicPro.i18n.t('lang_could_not_load_this_sale_to_print_check_th', 'Could not load this sale to print. Check that you are still signed in, then try again.');
                if (PosnicPro.alert) PosnicPro.alert('error', reason);
                console.error('[print] sales/' + id + ' failed:', response);
                // a print that never happened must not leave its paper choice
                // behind - otherwise every later receipt inherits it
                PosnicPro._printTypeOverride = null;
                PosnicPro.sales.view._layoutOverride = null;
                return;
            }
            if (response.type === 'success') {
                var data = response.data;
                PosnicPro.record_id = id;
                // The designer renders directly from sale data. Legacy templates
                // and their barcode canvas may not exist on a fresh offline till.
                if (name === 'sale' && PosnicPro.receiptDesigner && !/Return/.test(data.sale_process || '')) {
                    PosnicPro.receiptDesigner.printSale(data, PosnicPro.sales.view._layoutOverride, !!isKotHistoryPrint);
                    PosnicPro._printTypeOverride = null;
                    PosnicPro.sales.view._layoutOverride = null;
                    return;
                }
                PosnicPro.sales.view.renderSaleDocument(data, name, isKotHistoryPrint);

                var contents = $(".print-modal-body").html();
                var contentone = $(".print-modal-a4-body").html();
                var img = data.receipt_barcode === true ? PosnicPro.printBarcode(data.sales_id) : '';

                PosnicPro.printView(PosnicPro.sales.view._isA4() ? contentone : contents, img);
                // one print only - the next follows the shop setting again
                PosnicPro._printTypeOverride = null;
                PosnicPro.sales.view._layoutOverride = null;

                $('.invoice-table-content div').empty();
            } else {
                PosnicPro.alert(response.type, response.message);
                PosnicPro._printTypeOverride = null;
                PosnicPro.sales.view._layoutOverride = null;
            }
        }, function (xhr) {
            /* There was no error handler here at all, so a dropped request
               left the paper choice set and the NEXT receipt printed on the
               wrong stock with nothing to explain it. */
            PosnicPro._printTypeOverride = null;
            PosnicPro.sales.view._layoutOverride = null;
            if (PosnicPro.alert) {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_reach_the_server_to_print_this_r', 'Could not reach the server to print this receipt - try again.'));
            }
            console.error('[print] sales/' + id + ' request failed:', xhr && xhr.status);
        });
    },
    /* Shared by printing and the unsaved sale preview. A detached root keeps
     * preview rendering away from the cart, print modals and payment state. */
    inlineReceiptSavings: function (root, data, sheet, layout, locale) {
        var design = window.PosnicReceiptDesign;
        var summary = design.savings(data);
        if (!summary) return;
        var digits = Number.isInteger(data.currencyDigits) && data.currencyDigits >= 0 && data.currencyDigits <= 4 ? data.currencyDigits : 2;
        var format = new Intl.NumberFormat(locale || undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits });
        var currency = design.receiptMoney(data, PosnicPro.local.get('currencySign')).label;
        var money = function (n) { return PosnicPro.escapeHtml((currency + ' ' + format.format(n)).trim()); };
        var translate = function (key, fallback) {
            if (key === 'lang_receipt_you_saved') return PosnicPro.i18n.t('lang_receipt_you_saved', 'You saved');
            return PosnicPro.i18n.t(key, fallback);
        };
        var mrp = translate('lang_mrp', 'MRP');
        var rows = root.find(sheet ? 'td.lineitem_qty' : '.receipt-row-item-holder');
        if (rows.length !== summary.rows.length) return;
        if (sheet) {
            // Keep the existing tax, discount, unit and line-total cells.
            root.find('th.lineitem_qty, td.lineitem_qty').each(function (index) {
                var qty = jQuery(this);
                var price = qty.siblings('.lineitem_price');
                var head = this.tagName === 'TH';
                var line = summary.rows[index - 1];
                var cell = qty.clone().removeClass('lineitem_qty').addClass('receipt-mrp');
                cell.text(head ? mrp : format.format(line.mrp)).insertAfter(qty);
                price.insertAfter(cell);
                if (head) price.data('moved-for-mrp', true);
                else price.text(format.format(line.price));
            });
            rows.closest('table').find('td[colspan="7"]').attr('colspan', 8);
        } else {
            var heading = root.find('.invoice-table .item-qty').closest('.row');
            if (!heading.length) return;
            var multiple = data.items.some(function (item) { return Number(item.item_quantity) !== 1; });
            var narrow = String(layout || data.print_width || PosnicPro.local.get('print_width')).includes('58');
            var compact = narrow && multiple;
            var stack = narrow || (multiple && String(layout) !== '112');
            var grid = compact ? '0.52fr 1fr 1fr 1fr' : (stack ? '' : 'minmax(0,1.82fr) ') + 'minmax(0,0.52fr) repeat(' + (multiple ? 3 : 2) + ',minmax(0,1fr))';
            // Fit the same columns on every line. A narrow roll gives the name its own line.
            var style = '.receipt-prices{display:grid!important;grid-template-columns:' + grid + ';column-gap:4px;align-items:baseline;break-inside:avoid}' +
                '.receipt-prices:before,.receipt-prices:after{display:none!important}' +
                '.receipt-prices>div{float:none!important;width:auto!important;min-width:0;padding:0!important;max-width:none!important}' +
                '.receipt-prices>div:not(:first-child),.receipt-prices .item-qty{text-align:right!important;font-variant-numeric:tabular-nums}' +
                '.receipt-prices .item-total{float:none!important;white-space:normal!important}' +
                '.receipt-prices div{overflow-wrap:anywhere;white-space:normal}' +
                (compact ? '.receipt-prices{column-gap:2px}.receipt-prices>div:not(:first-child),.receipt-prices>div:not(:first-child) *{font-size:10px!important}' : '') +
                (stack ? '.receipt-prices>div:first-child{grid-column:1/-1}' : '');
            root.prepend(jQuery('<style class="receipt-mrp-style">').text(style));
            var cellAmount = function (n) { return compact ? Number(n).toFixed(digits) : format.format(n); };
            heading.add(rows).each(function (index) {
                var row = jQuery(this).addClass('receipt-prices');
                var line = summary.rows[index - 1];
                var qty = row.find('.item-qty');
                var end = row.find('.item-total');
                var comparison = jQuery('<div class="receipt-mrp gift_receipt_element">').insertAfter(qty.parent());
                if (!index) {
                    comparison.append(jQuery('<strong>').text(mrp));
                    if (multiple) comparison.clone().removeClass('receipt-mrp').addClass('receipt-unit-price').find('strong').text(translate('lang_price_title', 'Price')).end().insertAfter(comparison);
                    if (multiple) {
                        var original = end.contents().detach();
                        end.data('price-label', original).append(jQuery('<strong>').text(translate('lang_amount', 'Amount')));
                    }
                    return;
                }
                qty.text(qty.text().replace(/\s+qty$/i, ''));
                comparison.text(cellAmount(line.mrp));
                row.attr('data-mrp', line.mrp).attr('data-selling-price', line.price).attr('data-line-total', data.items[index - 1].total_amount);
                if (multiple) comparison.clone().removeClass('receipt-mrp').addClass('receipt-unit-price').text(cellAmount(line.price)).insertAfter(comparison);
                end.text(cellAmount(data.items[index - 1].total_amount));
            });
        }
        root.find('.footer-content').first().before(design.savingsHtml(data, translate, money, PosnicPro.escapeHtml));
    },
    renderSaleDocument: function (data, name, isKotHistoryPrint, root, layout) {
        var $ = jQuery;
        if (root) {
            $ = function (selector) {
                return typeof selector === 'string' && selector.charAt(0) !== '<'
                    ? root.find(selector) : jQuery(selector);
            };
            jQuery.extend($, jQuery);
        }
        var transferredBill = name === 'sale' ? data.transferred_bill : null;
        // Saved receipts retain the bill's precision even after the operator changes outlets.
        var policy = window.PosnicReceiptDesign.receiptMoney(transferredBill || data, PosnicPro.local.get('currencySign'));
        var moneyDigits = policy.digits;
        if (transferredBill) {
            // Keep the input immutable: the editor and subsequent reprints share it.
            data = jQuery.extend({}, data, {
                items_total: transferredBill.total,
                items_subtotal: transferredBill.subTotal,
                discount: transferredBill.discount,
                tax: transferredBill.taxes.reduce(function (sum, row) { return sum + Number(row.amount || 0); }, 0),
                round_off: transferredBill.roundOff
            });
        }
        var isA4Layout = layout ? layout === 'a4' : PosnicPro.sales.view._isA4();
        var $printContainer = isA4Layout ? $('.print-modal-a4-body') : $('.print-modal-body');
        $('.header-content, .footer-content').css('white-space', 'pre-line');
        $('.Hide-Disc').show();
        $('.gst-text-value,.print_igst_tax_view,.cgst-text-value,.print_csgst_tax_view').empty();
                var isKotPrint = !!isKotHistoryPrint;
                $('#receipt_wrapper').removeClass('receipt_small receipt_medium receipt_large receipt_extra_large');
                let print_size = data.printing_size || PosnicPro.local.get('printing_size');
                $('#receipt_wrapper').addClass(print_size);
                // The same print modal can show a discounted bill, then a regular one.
                $printContainer.find('.receipt-savings, .receipt-mrp, .receipt-unit-price, .receipt-mrp-style').remove();
                $printContainer.find('.receipt-prices').removeClass('receipt-prices');
                $printContainer.find('.invoice-table .item-total').each(function () {
                    var label = jQuery(this).data('price-label');
                    if (label) jQuery(this).empty().append(label).removeData('price-label');
                });
                $printContainer.find('th.lineitem_qty').each(function () {
                    var price = jQuery(this).siblings('th.lineitem_price');
                    if (price.data('moved-for-mrp')) price.insertBefore(this).removeData('moved-for-mrp');
                });
                var receiptFields = window.PosnicReceiptDesign;
                var address = receiptFields ? receiptFields.storeAddress(data) : data.printing_address;
                $('.print_store_address').text(address || '').each(function () {
                    var field = jQuery(this);
                    field.next('br').toggle(!!address);
                    if (field.parent().is('li') && field.siblings().length === 0) field.parent().toggle(!!address);
                });
                // Only collapse the dedicated contact rows in the stock thermal and A4 layouts.
                $('.print_store_telephone, .print_store_email').each(function () {
                    var field = jQuery(this);
                    var row = field.parent('li, span');
                    if (!row.length || row.children().not('.print_store_telephone, .print_store_alternativephone, .print_store_email').length) return;
                    var label = row.clone().children().remove().end().text().trim();
                    if (!/^(Tel:|CELL NO:|EMAIL:)?$/i.test(label)) return;
                    var email = field.hasClass('print_store_email');
                    var clean = receiptFields ? receiptFields.optionalStoreText : jQuery.trim;
                    var value = clean(email ? data.store_email : data.store_telephone);
                    var alternate = email ? '' : clean(data.store_alternativephone);
                    var second = row.find('.print_store_alternativephone');
                    field.text(value || (second.length ? '' : alternate));
                    second.text(alternate);
                    row.toggle(!!(value || alternate));
                    if (row.is('span')) row.next('br').toggle(!!(value || alternate));
                });
                $('.header-content').each(function () {
                    var field = jQuery(this);
                    var header = receiptFields ? receiptFields.optionalStoreText(field.text()) : field.text();
                    if (!header) field.empty();
                    if (field.parent().is('li') && field.siblings().length === 0) field.parent().toggle(!!header);
                });
                var branchGstin = (data.branch_gstin_number || '').toString().trim();
                var registrationLabel = window.PosnicReceiptDesign ? window.PosnicReceiptDesign.taxRegistrationLabel(data, PosnicPro.local.get('country_setting')) : 'Tax ID';
                $('.print_store_gst').text(branchGstin).attr('data-tax-label', registrationLabel);
                if (branchGstin) {
                    $('.gst_hide_show').show();
                } else {
                    $('.gst_hide_show').hide();
                }

                var $a4Body = $('.print-modal-a4-body');
                if ($a4Body.length) {
                    var $a4GstSpan = $a4Body.find('.print_store_gst');
                    if (!$a4GstSpan.length && branchGstin) {
                        var $addrCell = $a4Body.find('.print_store_address').closest('td');
                        if ($addrCell.length) {
                            $addrCell.append('<br><span class="gst_hide_show">GSTIN: <span class="print_store_gst"></span></span>');
                            $a4GstSpan = $a4Body.find('.print_store_gst');
                        }
                    }
                    if ($a4GstSpan.length) {
                        $a4GstSpan.text(branchGstin);
                        var $a4GstContainer = $a4Body.find('.gst_hide_show');
                        if (branchGstin) {
                            $a4GstContainer.show();
                        } else {
                            $a4GstContainer.hide();
                        }
                    }
                }
                var currency = PosnicPro.escapeHtml(policy.label);
                // Update the label in saved templates as well as the current default.
                $('.gst_hide_show').each(function () {
                    var container = this;
                    $(container).contents().filter(function () { return this.nodeType === 3 && /(?:GSTIN|VAT No\.|Tax ID)\s*:/i.test(this.nodeValue); }).each(function () {
                        this.nodeValue = this.nodeValue.replace(/(?:GSTIN|VAT No\.|Tax ID)\s*:/ig, registrationLabel + ':');
                    });
                    $(container).find('.print_store_gst').attr('data-tax-label', registrationLabel);
                });
                $('.tax-print-hideshow,.amount-print-hideshow,.print-payment-status-hide').hide();

                // Determine whether current print is A4 or thermal (standard) layout

                // Reset thermal-only partial payment rows on every print
                $('.thermal-partial-row').hide();

                // For normal (non-KOT History) prints, keep original partial-payment handling.
                // KOT History prints skip this so payment details stay hidden.
                if (!isKotPrint && data.partial_check === 'true' && data.sale_process !== 'PartialReturn' && data.sale_process !== 'FullReturn') {
                    // NOTE: This block matches the original behavior for this section.
                    $('.print-payment-status-hide').hide();
                    $('.print-payment-balance').html(currency + '&nbsp;' + data.partial_balance.toFixed(moneyDigits));
                    $('.print-payment-pending').html(currency + '&nbsp;' + data.payment_pending.toFixed(moneyDigits));
                    $('.print-payment-status').html(data.payment_status);

                    // Thermal (non-A4) receipts: show compact Payments/Credits and Balance Due
                    // rows in the footer, mirroring the A4 invoice behaviour.
                    if (!isA4Layout) {
                        $('.thermal-partial-row').show();
                    }
                }
                let extraDisValue = data.sale_extra_discount !== null ? data.sale_extra_discount : 0;
                let extraDiscPrintView = '';
                let extraDiscStandardPrint = '';
                if (extraDisValue !== 0) {
                    extraDiscPrintView =
                        '<td class="print-deatils-size-family print-footer-align"> Discount:  &nbsp; &nbsp; </td>' +
                        '<td class="print-deatils-size-family print-footer-align">' +
                        currency + '&nbsp; - <span class="number">' + extraDisValue + '</span></td>';
                    extraDiscStandardPrint =
                        '<div class="col-md-8 col-sm-8 col-xs-6">' +
                        '<div class="invoice-footer-value"><lang class="lang_discount_title">Discount</lang></div>' +
                        '</div>' +
                        '<div class="col-md-4 col-sm-4 col-xs-6">' +
                        '<div class="invoice-footer-value invoice-payment text-dark">' + currency + " &nbsp;" + '-' + extraDisValue + '</div>' +
                        '</div>';
                }
                $('#extra_disc_print_view').html(extraDiscPrintView);
                $('#extra_disc_standard_print').html(extraDiscStandardPrint);
                // Charge rows on the receipt (queue #6): every named charge
                // prints as its own footer row, after the discount row and
                // before Round-Off - with its tax when it carries one.
                // Inserted as SIBLINGS (the containers are single rows) and
                // swept first so a reprint can never stack duplicates.
                $('.charge-print-row, .charge-print-row-std').remove();
                if (name === 'sale' && Array.isArray(data.charges) && data.charges.length) {
                    var chargesA4 = '';
                    var chargesStd = '';
                    data.charges.forEach(function (c) {
                        var cName = $('<i>').text((c.name || 'Charge') + (c.source === 'room' && Number(c.percent) > 0 ? ' (' + Number(c.percent) + '%)' : '')).html();
                        var cAmt = (Number(c.amount) || 0).toFixed(moneyDigits);
                        var cTax = Number(c.tax_amount) || 0;
                        var taxNote = cTax > 0
                            ? ' <small>(+' + (c.tax_name ? $('<i>').text(c.tax_name).html() : 'tax') + ' ' + cTax.toFixed(moneyDigits) + ')</small>'
                            : '';
                        chargesA4 += '<tr class="charge-print-row">' +
                            '<td class="print-deatils-size-family print-footer-align">' + cName + ':' + taxNote + ' &nbsp; &nbsp; </td>' +
                            '<td class="print-deatils-size-family print-footer-align">' + currency + '&nbsp;<span class="number">' + cAmt + '</span></td></tr>';
                        chargesStd += '<div class="row charge-print-row-std">' +
                            '<div class="col-md-8 col-sm-8 col-xs-6"><div class="invoice-footer-value">' + cName + taxNote + '</div></div>' +
                            '<div class="col-md-4 col-sm-4 col-xs-6"><div class="invoice-footer-value invoice-payment text-dark">' + currency + '&nbsp;' + cAmt + '</div></div></div>';
                    });
                    $('#extra_disc_print_view').after(chargesA4);
                    $('#extra_disc_standard_print').after(chargesStd);
                }
                if (name === 'sale') {
                    var subtotal = data.items_subtotal;
                    var salesLineTotal = Number(data.items_total).toFixed(moneyDigits);
                    $('.round-off-hideshow').hide();
                    let roundOffValue = data.round_off;
                    let sign = roundOffValue >= 0 ? '+' : '-';
                    let roundOff = '';
                    let roundOffStandardPrint = '';
                    if (roundOffValue !== 0) {
                        $('.round-off-hideshow').show();
                        roundOff =
                            '<td class="print-deatils-size-family print-footer-align"> Round-Off: &nbsp; &nbsp; </td>' +
                            '<td class="print-deatils-size-family print-footer-align">' +
                            currency + '&nbsp;(' + sign + ')&nbsp;<span class="number">' + Math.abs(roundOffValue).toFixed(moneyDigits) + '</span></td>';
                        roundOffStandardPrint =
                            '<div class="col-md-8 col-sm-8 col-xs-6">' +
                            '<div class="invoice-footer-value"><lang class="lang_round_off_3">Round-Off</lang></div>' +
                            '</div>' +
                            '<div class="col-md-4 col-sm-4 col-xs-6">' +
                            '<div class="invoice-footer-value invoice-payment text-dark">' + currency + sign + Math.abs(roundOffValue).toFixed(moneyDigits) +
                            '</div>' +
                            '</div>';
                    }
                    $('#roundoff-value').html(roundOff);
                    $('#roundoff_standard_print').html(roundOffStandardPrint);
                    $('.print-total').html('<strong>' + currency + '&nbsp;<span class="number">' + salesLineTotal + '</span></strong>');

                    if (parseFloat(data.discount) > 0) {
                        $('.amount-print-hideshow').show();
                        var discountValue = (name === 'sale') ? data.discount : data.return_discount;
                        $('.view_sales_discount').html(currency + '&nbsp;<span class="number">' + discountValue.toFixed(moneyDigits) + '</span>');
                    }
                    if (parseFloat(data.tax) > 0) {
                        $('.tax-print-hideshow').show();
                        var taxValue = (name === 'sale') ? data.tax : data.return_tax;
                        $('.view_sales_tax').html(currency + ' &nbsp;<span class="number">' + taxValue.toFixed(moneyDigits) + '</span>');
                    }
                } else {
                    var subtotal = data.items_return_subtotal;
                    var items_return_length = data.items_return.length;
                    let extraDisValue = 0;
                    let roundOffValue = 0;
                    let salesReturnLineTotal = 0;
                    for (var k = 0; k < items_return_length; k++) {
                        roundOffValue += data.items_return[k].returnArray.roundOff;
                        extraDisValue += data.items_return[k].returnArray.extraDiscount;
                        salesReturnLineTotal += data.items_return[k].returnArray.itemsTotalAmount;
                    }
                    let extraDiscPrintView = '';
                    let extraDiscStandardPrint = '';
                    if (extraDisValue !== 0) {
                        extraDiscPrintView =
                            '<td class="print-deatils-size-family print-footer-align"> Discount:     </td>' +
                            '<td class="print-deatils-size-family print-footer-align">' +
                            currency + '&nbsp; - <span class="number">' + extraDisValue + '</span></td>';
                        extraDiscStandardPrint =
                            '<div class="col-md-8 col-sm-8 col-xs-6">' +
                            '<div class="invoice-footer-value"><lang class="lang_discount_title">Discount</lang></div>' +
                            '</div>' +
                            '<div class="col-md-4 col-sm-4 col-xs-6">' +
                            '<div class="invoice-footer-value invoice-payment text-dark">' + currency + " &nbsp;" + '-' + extraDisValue + '</div>' +
                            '</div>';
                    }
                    $('#extra_disc_print_view').html(extraDiscPrintView);
                    $('#extra_disc_standard_print').html(extraDiscStandardPrint);
                    let sign = roundOffValue >= 0 ? '+' : '-';
                    let roundOff = '';
                    let roundOffStandardPrint = '';
                    if (roundOffValue !== 0) {
                        $('.round-off-hideshow').show();
                        roundOff =
                            '<td class="print-deatils-size-family print-footer-align"> Round-Off: &nbsp; &nbsp; </td>' +
                            '<td class="print-deatils-size-family print-footer-align">' +
                            currency + '&nbsp;(' + sign + ')&nbsp;<span class="number">' + Math.abs(roundOffValue).toFixed(moneyDigits) + '</span></td>';
                        roundOffStandardPrint =
                            '<div class="col-md-8 col-sm-8 col-xs-6">' +
                            '<div class="invoice-footer-value"><lang class="lang_round_off_3">Round-Off</lang></div>' +
                            '</div>' +
                            '<div class="col-md-4 col-sm-4 col-xs-6">' +
                            '<div class="invoice-footer-value invoice-payment text-dark">' + currency + sign + Math.abs(roundOffValue).toFixed(moneyDigits) + '</div>' +
                            '</div>';
                    }
                    $('#roundoff-value').html(roundOff);
                    $('#roundoff_standard_print').html(roundOffStandardPrint);
                    $('.print-total').html('<strong>' + currency + '&nbsp;<span class="number">' + salesReturnLineTotal + '</span></strong>');

                    if (parseFloat(data.return_discount) > 0) {
                        $('.amount-print-hideshow').show();
                        var discountValue = (name === 'sale') ? data.discount : data.return_discount;
                        $('.view_sales_discount').html(currency + '&nbsp;<span class="number">' + discountValue.toFixed(moneyDigits) + '</span>');
                    }

                    if (parseFloat(data.return_tax) > 0) {
                        $('.tax-print-hideshow').show();
                        var taxValue = (name === 'sale') ? data.tax : data.return_tax;
                        $('.view_sales_tax').html(currency + ' &nbsp;<span class="number">' + taxValue.toFixed(moneyDigits) + '</span>');
                    }
                }
                $('.print-subtotal').html(currency + '&nbsp;<span class="number">' + subtotal.toFixed(moneyDigits) + '</span>');


                $('.print_view_id').html('#' + data.sales_id);
                $('.barcodeValue').val(data.sales_id);

                // === Payment Method for printed receipt (with multi-payment support) ===
                var paymentModeDisplay = (data.payment_mode || '').toString().trim() || 'N/A';
                if (isKotPrint) {
                    // Hide payment mode line for KOT prints
                    $('.print-invoice-payment-mode').text('');
                } else {
                    var paymentHtml = PosnicSalePayments.rows(data).map(function (row) {
                        var method = $('<span>').text(row.method).html();
                        return '<div class="payment-line" style="display:flex;justify-content:space-between;gap:12px">' +
                            '<span class="payment-method">' + method + '</span>' +
                            '<span class="payment-amount">' + currency + ' ' + row.amount.toFixed(moneyDigits) + '</span></div>';
                    }).join('');

                    if (paymentHtml) {
                        // Use HTML so we can align method and amount like the receipt sample
                        $('.print-invoice-payment-mode').html(paymentHtml);
                    } else {
                        // Fallback: names only if we still could not resolve an amount
                        $('.print-invoice-payment-mode').text(paymentModeDisplay);
                    }

                    // Mark the payment block row so it can be styled (centered with lines)
                    var $printContainer = isA4Layout
                        ? $(".print-modal-a4-body")
                        : $(".print-modal-body");
                    var $paymentRow = $printContainer.find('.print-invoice-payment-mode').closest('.row');
                    if (!$paymentRow.length) {
                        $paymentRow = $printContainer.find('.print-invoice-payment-mode').closest('tr');
                    }
                    $paymentRow.addClass('print-payment-block-wrapper');

                    // For thermal (non-A4) receipts: replace any existing label with a single centred "Payment" heading
                    var isA4Layout = $printContainer.hasClass('print-modal-a4-body');
                    if (!isA4Layout && $paymentRow.length) {
                        // Remove any element in this row whose visible text resolves to just "Payment"
                        // (case-insensitive), allowing for trailing punctuation like ':' or '-' so that
                        // variants such as "Payment:", "Payment -" etc. are also caught. Do not touch
                        // our new heading or the container that holds the payment lines.
                        var $oldPaymentLabels = $paymentRow.find('*').filter(function () {
                            var $el = $(this);
                            if ($el.is('.print-payment-heading') || $el.find('.print-invoice-payment-mode').length) {
                                return false;
                            }
                            var text = $.trim($el.text()).toLowerCase();
                            // Strip common trailing punctuation (colon, hyphen) and whitespace
                            text = text.replace(/[:\-]+$/, '').trim();
                            return text === 'payment';
                        });
                        $oldPaymentLabels.remove();

                        // Insert our own centred heading just above the payment lines (only once)
                        var $paymentContainer = $paymentRow.find('.print-invoice-payment-mode').first();
                        if ($paymentContainer.length && !$paymentContainer.prev('.print-payment-heading').length) {
                            $('<div class="print-payment-heading"><lang class="lang_payment_2">Payment</lang></div>').insertBefore($paymentContainer);
                        }
                    }
                }
                /*
                 * A4 is an INVOICE, not a till slip, and the two have different
                 * rules. "Print customer details" is a sensible thing to switch
                 * off for a thermal roll handed to a walk-in - but an invoice
                 * without a buyer on it is not an invoice, so A4 always carries
                 * the customer when the sale has one. Under Indian GST it is
                 * also headed TAX INVOICE rather than Sales Receipt, which is
                 * the wording the law expects.
                 */
                var _isInvoice = isA4Layout;
                var _hasCustomer = $.trim(data.customer_name || '') !== '';
                $('.hide_customer_details').hide();
                if (data.customer_print === true || (_isInvoice && _hasCustomer)) {
                    $('.hide_customer_details').show();
                    $('.print-custom-title').html(_isInvoice ? PosnicPro.i18n.t('lang_bill_to_2', 'Bill To') : PosnicPro.i18n.t('lang_pending_customer_detail', 'Customer Details'));
                    $('.print-name').text(data.customer_name || '');
                    $('.print-phone').text(data.customer_phone || '');
                    $('.print-email').text(data.customer_email || '');
                    $('.print-address').text(data.customer_address || '');
                }


                // Thermal & A4 print: show table number, order type and payment status with conditional hide
                var isA4Print = isA4Layout;
                var tableNumber = (data.table_number || '').toString().trim();
                var orderType = (data.dine_type || '').toString().trim();
                var paymentStatus = (typeof (data.payment_status) === 'undefined' || data.payment_status === null)
                    ? 'Paid'
                    : data.payment_status.toString().trim();
                var paymentMode = (data.payment_mode || '').toString().trim();

                if (!orderType && tableNumber) {
                    orderType = 'Dine-in';
                }

                // Remove any previously injected rows before adding new ones (A4-specific helpers)
                $('.print-table-number-row').remove();
                $('.print-order-type-row').remove();
                $('.print-payment-status-inline').remove();
                $('.thermal-payment-type-row').remove();
                $('.thermal-payment-status-row').remove();

                // Resolve status text once and keep underlying span updated for all layouts
                var statusText = paymentStatus || 'Paid';
                if (isKotPrint) {
                    // Do not show inline payment status for KOT prints
                    $('.print-payment-status').html('');
                } else {
                    $('.print-payment-status').html(statusText);
                }
                if (!isA4Print) {
                    // ===== THERMAL / STANDARD LAYOUT =====
                    // Place Table and Order Type just under #SID in the header, centered.
                    var $printId = $('.print_view_id');
                    if ($printId.length) {
                        if (tableNumber) {
                            $printId.after('<div class="print-table-number-row" style="text-align:center;"><strong>Table - <span class="print-table-number">' + tableNumber + '</span></strong></div>');
                        }

                        if (orderType) {
                            var $insertAfter = tableNumber ? $('.print-table-number-row') : $printId;
                            $insertAfter.after('<div class="print-order-type-row" style="text-align:center;"><span class="print-order-type">' + orderType + '</span></div>');
                        }
                    }
                } else {
                    // ===== A4 (REGULAR) LAYOUT =====
                    // 1) Header: place Table and Order Type just under #SID in the header, right aligned.
                    var $a4PrintId = $('.print_view_id');
                    if ($a4PrintId.length) {
                        if (tableNumber) {
                            $a4PrintId.after('<span class="print-table-number-row" style="font-weight:bold; font-size:12px; display:block; text-align:right;">Table - <span class="print-table-number">' + tableNumber + '</span></span>');
                        }
                        if (orderType) {
                            var orderHtml = '<span class="print-order-type-row" style="font-size:12px; display:block; text-align:right;">' + orderType + '</span>';
                            var $insertAfterA4 = tableNumber ? $('.print-table-number-row') : $a4PrintId;
                            $insertAfterA4.after(orderHtml);
                        }
                    }
                }

                let sales_description = data.sales_description;
                if (data.print_sale_notes === true && $.trim(sales_description).length !== 0) {
                    $('.print-sale-notes-hide').show();
                    $('.print-sale-notes').text(sales_description).css('white-space', 'pre-line');
                } else {
                    $('.print-sale-notes-hide').hide();
                }

                // Resolve store logo for the receipt in a CSP-friendly way.
                if (data.print_logoimg === true) {
                    var logoPath = '';

                    // 1) Prefer logo coming from backend sale/branch data
                    if (data.logo && $.trim(data.logo) !== '' && data.logo !== 'store.png') {
                        logoPath = data.logo;
                    } else {
                        // 2) Fallback to logo stored in localStorage
                        var storedLogo = PosnicPro.local.get('branchimage');
                        if (storedLogo && $.trim(storedLogo) !== '' && storedLogo !== 'store.png') {
                            logoPath = storedLogo;
                        }
                    }

                    // 3) If the logo path points to a local API host such as
                    // http://localhost:5000 (which is often blocked by the
                    // dashboard's Content Security Policy when the frontend is
                    // hosted elsewhere), treat it as unsafe for printing and
                    // fall back to the bundled default image instead.
                    if (logoPath && logoPath.indexOf('http://localhost:5000/') === 0) {
                        logoPath = '';
                    }

                    // 4) Final fallback to bundled default image if no valid logo
                    // path is available from backend or local storage.
                    if (!logoPath || logoPath === 'store.png') {
                        logoPath = 'static/images/default/store.png';
                    }

                    $(".branch_image").css("display", "block");
                    $('.printlogoimage img, #printlogoimage img').attr('src', logoPath);
                } else {
                    $(".branch_image").css("display", "none");
                }
                if (data.tax > 0) {
                    $('.heading-tax-name').show();
                    $('.tax_print_hide').show();
                } else {
                    $('.heading-tax-name').hide();
                    $('.tax_print_hide').hide();
                }
                var length = data.items.length;
                var length_return = data.items_return.length;
                var itemTotalQty = 0;
                var itemTotalTax = 0;
                $('.print-invoice-a4-table-content tbody').children("tr").remove();
                $('#tax_print_hide tbody').children("tr").remove();
                $('.print-invoice-table-content').html('');
                $('.hide-receiving-print').show();

                /*
                 * THE PICTURE UNDER THE TOTAL, ADDED HERE.
                 *
                 * Not in the stored templates, for the same reason as the
                 * A4 invoice extras below: every shop already holds its own
                 * copy of that template, so editing the seed file would
                 * reach new shops only and this is for the ones that exist.
                 *
                 * Swept first so a reprint cannot stack two of them.
                 */
                $('.receipt-footer-image').remove();
                var _fimg = data.footer_image !== undefined ? data.footer_image : (PosnicPro.local.get('footer_image') || '');
                var _fcap = data.footer_image_caption !== undefined ? data.footer_image_caption : (PosnicPro.local.get('footer_image_caption') || '');
                if (_fimg && name === 'sale') {
                    var _capHtml = _fcap
                        ? '<div class="footer-image-caption">'
                            + $('<i>').text(_fcap).html() + '</div>'
                        : '';
                    $printContainer.append(
                        '<div class="receipt-footer-image" style="text-align:center; margin-top:10px;">'
                        + _capHtml
                        + '<div class="footer-image"><img alt="" '
                        + 'style="max-width:60%; display:inline-block;" src="'
                        + $('<i>').text(_fimg).html() + '">'
                        + '</div></div>'
                    );
                }
                var itemPrintTaxDetails = [];
                if (name === 'sale') {
                    /*
                     * WHAT THE PAPER CALLS ITSELF, BEFORE AND AFTER PAYING.
                     *
                     * Owner: "before pay customer that print out called what?
                     * ... second after customer pay we give receipt what to
                     * call?" and then "i am okay with within india Bill. up to
                     * you and standards."
                     *
                     * The standard, not a preference. A receipt is proof that
                     * money changed hands, so nothing handed over BEFORE
                     * payment may be called one - that was the real problem,
                     * because both prints came out headed SALES RECEIPT.
                     *
                     * Before paying: a GST-registered shop must issue a TAX
                     * INVOICE for the supply, and in a restaurant that is the
                     * document the waiter presents. A shop with no GST issues
                     * a BILL.
                     *
                     * It does NOT say UNPAID. It did, and the owner read one:
                     * "No need to print 'Unpaid' near Tax Invoice." He is
                     * right - a bill presented at a table is a demand for
                     * payment by definition, so stamping it says nothing the
                     * document does not already say, and stamping a customer's
                     * copy with a word that looks like an accusation is a poor
                     * way to ask for money. The heading alone carries it: a
                     * TAX INVOICE is presented, a RECEIPT follows payment.
                     *
                     * After paying: RECEIPT, carrying the SAME invoice number.
                     * One sale, one number - two differently numbered documents
                     * for one meal is what creates audit problems.
                     */
                    var gstShop = !!branchGstin || PosnicPro.local.get('gst_action') === 'enable';
                    var beforePaying = !!isKotPrint;
                    var docTitle = beforePaying
                        ? (gstShop
                            ? PosnicPro.i18n.t('lang_tax_invoice', 'TAX INVOICE')
                            : PosnicPro.i18n.t('lang_bill_title', 'BILL'))
                        : PosnicPro.i18n.t('lang_receipt_title', 'RECEIPT');
                    $('.print-title').html(
                        '<span style="font-weight:900; letter-spacing:1px;">'
                        + PosnicPro.escapeHtml(docTitle) + '</span>'
                    );
                    $('.print_date').text(data.receipt_date || data.created_date || data.date);
                    if (isA4Layout) {
                        var rowHTMLTaxLine = '';
                        var igst = 0;
                        var cgst = 0;
                        var taxText = [];
                        var taxCgstText = [];
                        for (var i = 0; i < length; i++) {
                            var tax = data.items[i].tax;
                            var tax_type = data.items[i].tax_type;
                            if (tax_type === 'exclusive') {
                                var price = data.items[i].item_price;
                            } else {
                                var price = data.items[i].item_price / ((tax / 100) + 1);
                            }
                            var discount = (data.items[i].item_discount > 0) ? data.items[i].item_discount : data.items[i].item_discount_percentage;
                            var discountSign = (data.items[i].item_discount > 0) ? currency : '%';

                            igst += data.items[i].igst_tax;
                            cgst += data.items[i].cgst_tax;

                            if (discountSign === '%') {
                                var priceAmount = (((price.toFixed(moneyDigits)) * data.items[i].item_quantity) - (((price.toFixed(moneyDigits)) * data.items[i].item_quantity) * (discount / 100)));
                            } else {
                                var priceAmount = (((price.toFixed(moneyDigits)) * data.items[i].item_quantity) - (discount * data.items[i].item_quantity));
                            }

                            var discount_percentage = '--';
                            if (discount !== 0) {
                                if (discountSign === '%') {
                                    discount_percentage = '' + discount + ' ' + discountSign + '';
                                } else {
                                    discount_percentage = '' + discountSign + ' ' + discount + '';
                                }
                            }
                            var tax = '-';
                            var taxSigns = '-';
                            if (data.items[i].tax !== 0) {
                                tax = data.items[i].tax;
                                taxSigns = '%';
                                taxText.push(tax + '% &nbsp;');
                                taxCgstText.push(tax / 2 + '% &nbsp;');
                            }

                            let item_unit = (typeof (data.items[i].item_unit) !== "undefined" && data.items[i].item_unit !== null) ? data.items[i].item_unit : 'qty';
                            itemTotalQty += data.items[i].item_quantity;
                            let hsn = (data.items[i].tax_fields.length === 0 && data.items[i].tax > 0) ? data.items[i].tax_name : '--';
                            let rowHTMLLine = '<tr><td height="1" colspan="7" style="border:1px solid #e4e4e4"></td></tr><tr><td style="color: #506fe4;" class="article print-deatils-size-family print-details-align">' + PosnicPro.escapeHtml(PosnicPro.textOverflowPrintEllipsis(PosnicPro.printItemName ? PosnicPro.printItemName(data.items[i], 'receipt') : data.items[i].item_name, PosnicPro.local.get('printing_max_char'), true)) + '</td>' +
                                '<td class="print-deatils-size-family print-details-align lineitem_hsn" style="color: #646a6e;">' + hsn + '</td>' +
                                '<td class="print-deatils-size-family print-details-align lineitem_price" style="color: #646a6e;" align="center">' + price.toFixed(moneyDigits) + '</td>' +
                                '<td class="print-deatils-size-family print-details-align lineitem_qty" style="color: #646a6e;" align="center">' + PosnicPro.formatQuantity(data.items[i].item_quantity, item_unit) + ' ' + item_unit + ' </td>' +
                                '<td class="print-deatils-size-family print-details-align lineitem_disc" style="color: #646a6e;" align="center">' + discount_percentage + '</td>' +
                                '<td class="print-deatils-size-family print-details-align lineitem_tax" style="color: #646a6e;" align="center">' + tax + ' ' + taxSigns + '</td>' +
                                '<td class="print-deatils-size-family print-details-align lineitem_total" style="color: #1e2b33;" align="right">' + currency + '&nbsp;<span class="number">' + (transferredBill ? transferredBill.items[i].amount : data.items[i].total_amount) + '</span></td>' +
                                '</tr><tr><td height="1" colspan="7" style="border:1px solid #e4e4e4"></td></tr>';

                            $('table.print-invoice-a4-table-content tbody').append(rowHTMLLine);
                            if (data.items[i].tax_fields.length > 0) {
                                var taxItemLength = data.items[i].tax_fields.length;
                                for (var z = 0; z < taxItemLength; z++) {
                                    var taxItem = data.items[i].tax_fields[z];
                                    var taxAmount = (priceAmount / 100) * taxItem.tax_value;
                                    itemTotalTax += taxAmount;
                                    itemPrintTaxDetails.push({
                                        "tax_id": taxItem.tax_id.$oid,
                                        "tax_name": taxItem.tax_name,
                                        "tax_value": taxAmount
                                    });
                                }
                            } else if (data.items[i].tax_fields.length === 0 && data.items[i].tax > 0) {
                                var taxAmount = (priceAmount / 100) * data.items[i].tax;
                                itemTotalTax += taxAmount;
                                itemPrintTaxDetails.push({
                                    "tax_id": data.items[i].tax,
                                    "tax_name": data.items[i].tax,
                                    "tax_value": taxAmount
                                });
                            }

                        }
                        var taxPrintItemData = (transferredBill ? transferredBill.taxes.map(function (row) { return { tax_name: row.label || row.name || 'Tax', amount: row.amount }; }) : PosnicPro.nestedTaxCalculation(itemPrintTaxDetails));
                        $(taxPrintItemData).each(function (key, val) {
                            if ((val.amount).toFixed(moneyDigits) > 0.00) {
                                rowHTMLTaxLine += ' <tr> ' +
                                    '    <td style="display:none;">' + val.tax_id + '</td>' +
                                    '    <td class="print-deatils-size-family" style="color: #5b5b5b; line-height: 20px; vertical-align: top;">' + PosnicPro.escapeHtml(val.tax_name) + (transferredBill ? '' : '%') + '</td>' +
                                    '    <td class="print-deatils-size-family print-footer-align" style="white-space:nowrap;" width="80">' + currency + '&nbsp;<span class="number">' + val.amount + '</span> </td>' +
                                    '</tr>';
                            }
                        });
                        let extraDisValue = data.sale_extra_discount !== null ? data.sale_extra_discount : 0;
                        let extraDiscPrintView = '';
                        if (extraDisValue !== 0) {
                            extraDiscPrintView = '<td class="print-deatils-size-family print-footer-align"> Discount:     </td>' +
                                '<td class="print-deatils-size-family print-footer-align">' +
                                currency + '&nbsp; - <span class="number">' + extraDisValue + '</span></td>';
                        }
                        $('#extra_disc_print_view').html(extraDiscPrintView);
                        let roundOffValue = data.round_off;
                        let sign = roundOffValue >= 0 ? '+' : '-';
                        let roundOff = '';
                        if (roundOffValue !== 0) {
                            roundOff = '<td class="print-deatils-size-family print-footer-align"> Round-Off: &nbsp; &nbsp; </td>' +
                                '<td class="print-deatils-size-family print-footer-align">' +
                                currency + '&nbsp;(' + sign + ')&nbsp;<span class="number">' + Math.abs(roundOffValue).toFixed(moneyDigits) + '</span></td>';
                        }
                        $('#roundoff-value').html(roundOff);
                        $('table#tax_print_hide tbody').append(rowHTMLTaxLine);

                        // For KOT prints (payment-before print), do not show the
                        // payment summary / status block at all.
                        if (!isKotPrint && data.partial_check === 'true' && data.sale_process !== 'PartialReturn' && data.sale_process !== 'FullReturn') {
                            $('.print-payment-status-hide').show();
                            $('.print-payment-balance').html(currency + '&nbsp;' + data.partial_balance.toFixed(moneyDigits));
                            $('.print-payment-pending').html(currency + '&nbsp;' + data.payment_pending.toFixed(moneyDigits));
                            $('.print-payment-status').html(data.payment_status);
                        }
                    } else {
                        $('.tax_print_hide').html('');
                        $('.tax_detail_print_hideShow').hide();
                        var igst = 0;
                        var cgst = 0;
                        var taxText = [];
                        var taxCgstText = [];
                        for (var i = 0; i < length; i++) {
                            igst += data.items[i].igst_tax;
                            cgst += data.items[i].cgst_tax;
                            var discount = (data.items[i].item_discount > 0) ? data.items[i].item_discount : data.items[i].item_discount_percentage;
                            var discountSign = (data.items[i].item_discount > 0) ? currency : '%';
                            var tax = data.items[i].tax;
                            var tax_type = data.items[i].tax_type;
                            if (tax_type === 'exclusive') {
                                var price = data.items[i].item_price;
                            } else {
                                var price = data.items[i].item_price / ((tax / 100) + 1);
                            }
                            if (discountSign === '%') {
                                var priceAmount = (((price.toFixed(moneyDigits)) * data.items[i].item_quantity) - (((price.toFixed(moneyDigits)) * data.items[i].item_quantity) * (discount / 100)));
                            } else {
                                var priceAmount = (((price.toFixed(moneyDigits)) * data.items[i].item_quantity) - (discount * data.items[i].item_quantity));
                            }
                            taxText.push(tax + '% &nbsp;');
                            taxCgstText.push(tax / 2 + '% &nbsp;');
                            let item_unit = (typeof (data.items[i].item_unit) !== "undefined" && data.items[i].item_unit !== null) ? data.items[i].item_unit : 'qty';
                            itemTotalQty += data.items[i].item_quantity;
                            let rowHTMLLine = '<div class="row receipt-row-item-holder" style="margin-top:8px;"><div class="col-md-5 col-sm-5 col-xs-5"><div class="invoice-content invoice-con"><div class="invoice-content-heading">' + PosnicPro.escapeHtml(PosnicPro.textOverflowPrintEllipsis(PosnicPro.printItemName ? PosnicPro.printItemName(data.items[i], 'receipt') : data.items[i].item_name, PosnicPro.local.get('printing_max_char'), true)) + '</div></div></div>' +
                                '<div class="col-md-3 col-sm-3 col-xs-3 gift_receipt_element"><div class="invoice-content item-qty text-left">' + PosnicPro.formatQuantity(data.items[i].item_quantity, item_unit) + ' ' + item_unit + '</div></div>' +
                                '<div class="col-md-4 col-sm-4 col-xs-4 gift_receipt_element"><div class="invoice-content item-total pull-right ">' + currency + '&nbsp;<span class="number">' + (transferredBill ? transferredBill.items[i].amount : price * data.items[i].item_quantity) + '</span></div></div></div>';

                            $('.print-invoice-table-content').append(rowHTMLLine);

                            if (data.items[i].tax_fields.length > 0) {
                                var taxItemLength = data.items[i].tax_fields.length;
                                for (var z = 0; z < taxItemLength; z++) {
                                    var taxItem = data.items[i].tax_fields[z];
                                    var taxAmount = (priceAmount / 100) * taxItem.tax_value;
                                    itemTotalTax += taxAmount;
                                    itemPrintTaxDetails.push({
                                        "tax_id": taxItem.tax_id.$oid,
                                        "tax_name": taxItem.tax_name,
                                        "tax_value": taxAmount
                                    });
                                }
                            } else if (data.items[i].tax_fields.length === 0 && data.items[i].tax > 0) {
                                var taxAmount = (priceAmount / 100) * data.items[i].tax;
                                itemTotalTax += taxAmount;
                                itemPrintTaxDetails.push({
                                    "tax_id": data.items[i].tax,
                                    "tax_name": data.items[i].tax,
                                    "tax_value": taxAmount
                                });
                            }
                        }
                        var taxPrintItemData = (transferredBill ? transferredBill.taxes.map(function (row) { return { tax_name: row.label || row.name || 'Tax', amount: row.amount }; }) : PosnicPro.nestedTaxCalculation(itemPrintTaxDetails));
                        $(taxPrintItemData).each(function (key, val) {
                            if ((val.amount).toFixed(moneyDigits) > 0.00) {
                                var rowHTMLTaxLine = '<div class="row">' +
                                    '<div class="col-md-offset-2 col-sm-offset-2 col-xs-offset-2 col-md-8 col-sm-8 col-xs-8"><div class="invoice-footer-heading"></div></div>' +
                                    '<div class="col-md-8 col-sm-8 col-xs-6"><div class="invoice-footer-value">' + PosnicPro.escapeHtml(val.tax_name) + (transferredBill ? '' : '%') + '</div></div>' +
                                    '<div class="col-md-4 col-sm-4 col-xs-6"><div class="invoice-footer-valuew invoice-payment text-right">' + currency + '&nbsp;<span class="number">' + val.amount + '</div></div>' +
                                    '</div>';
                            }
                            $('.tax_print_hide').append(rowHTMLTaxLine);
                            $('.tax_detail_print_hideShow').show();
                        });

                        let extraDisValue = data.sale_extra_discount !== null ? data.sale_extra_discount : 0;
                        let extraDiscStandardPrint = '';
                        if (extraDisValue !== 0) {
                            extraDiscStandardPrint =
                                '<div class="col-md-8 col-sm-8 col-xs-6">' +
                                '<div class="invoice-footer-value"><lang class="lang_discount_title">Discount</lang></div>' +
                                '</div>' +
                                '<div class="col-md-4 col-sm-4 col-xs-6">' +
                                '<div class="invoice-footer-value invoice-payment text-dark">' + currency + " &nbsp;" + '-' + extraDisValue + '</div>' +
                                '</div>';
                        }
                        $('#extra_disc_standard_print').html(extraDiscStandardPrint);
                        let roundOffValue = data.round_off;
                        let sign = roundOffValue >= 0 ? '+' : '-';
                        let roundOffHTML = '';
                        if (roundOffValue !== 0) {
                            roundOffHTML =
                                '<div class="col-md-8 col-sm-8 col-xs-6">' +
                                '<div class="invoice-footer-value"><lang class="lang_round_off_3">Round-Off</lang></div>' +
                                '</div>' +
                                '<div class="col-md-4 col-sm-4 col-xs-6">' +
                                '<div class="invoice-footer-value invoice-payment text-dark">' + currency + sign + Math.abs(roundOffValue).toFixed(moneyDigits) +
                                '</div>' +
                                '</div>';
                        }
                        $('#roundoff_standard_print').html(roundOffHTML);
                    }

                } else {
                    $('.print-payment-status-hide').hide();
                    $('.print-title').html(PosnicPro.local.get('sale_return_title'));
                    $('.print_date').text(data.updated_date);
                    if (isA4Layout) {
                        var rowHTMLTaxLine = '';
                        var igst = 0;
                        var cgst = 0;
                        var taxText = [];
                        var taxCgstText = [];
                        for (var i = 0; i < length_return; i++) {
                            $.each(data.items_return[i].returnArray['returnValue'], function (key, val) {
                                var tax = val.tax;
                                var tax_type = val.tax_type;
                                if (tax_type === 'exclusive') {
                                    var price = val.item_price;
                                } else {
                                    var price = val.item_price / ((tax / 100) + 1);
                                }
                                var discount = Number(val.item_discount > 0 ? val.item_discount : val.item_discount_percentage) || 0;
                                var discountSign = (val.item_discount > 0) ? currency : '%';

                                igst += val.igst_tax;
                                cgst += val.cgst_tax;

                                if (discountSign === '%') {
                                    var priceAmount = (((price.toFixed(moneyDigits)) * val.item_quantity) - (((price.toFixed(moneyDigits)) * val.item_quantity) * (discount / 100)));
                                } else {
                                    var priceAmount = (((price.toFixed(moneyDigits)) * val.item_quantity) - (discount * val.item_quantity));
                                }

                                var discount_percentage = '--';
                                if (discount !== 0) {
                                    if (discountSign === '%') {
                                        discount_percentage = '' + discount + ' ' + discountSign + '';
                                    } else {
                                        discount_percentage = '' + discountSign + ' ' + discount + '';
                                    }
                                }
                                var tax = '-';
                                var taxSigns = '-';
                                if (val.tax !== 0) {
                                    tax = val.tax;
                                    taxSigns = '%';
                                    taxText.push(tax + '% &nbsp;');
                                    taxCgstText.push(tax / 2 + '% &nbsp;');
                                }

                                let item_unit = (typeof (val.item_unit) != "undefined" && val.item_unit !== null) ? val.item_unit : 'qty';
                                itemTotalQty += val.item_quantity;
                                let hsn = (val.tax_fields.length === 0 && val.tax > 0) ? val.tax_name : '--';
                                let rowHTMLLine = '<tr><td height="1" colspan="7" style="border-top:1px solid #e4e4e4"></td></tr><tr><td style="color: #506fe4;" class="article print-deatils-size-family print-details-align">' + PosnicPro.textOverflowPrintEllipsis(PosnicPro.printItemName ? PosnicPro.printItemName(val, 'receipt') : val.item_name, PosnicPro.local.get('printing_max_char'), true) + '</td>' +
                                    '<td class="print-deatils-size-family print-details-align lineitem_hsn" style="color: #646a6e;">' + hsn + '</td>' +
                                    '<td class="print-deatils-size-family print-details-align lineitem_price" style="color: #646a6e;" align="center">' + price.toFixed(moneyDigits) + '</td>' +
                                    '<td class="print-deatils-size-family print-details-align lineitem_qty" style="color: #646a6e;" align="center">' + PosnicPro.formatQuantity(val.item_quantity, item_unit) + ' ' + item_unit + ' </td>' +
                                    '<td class="print-deatils-size-family print-details-align lineitem_disc" style="color: #646a6e;" align="center">' + discount_percentage + '</td>' +
                                    '<td class="print-deatils-size-family print-details-align lineitem_tax" style="color: #646a6e;" align="center">' + tax + ' ' + taxSigns + '</td>' +
                                    '<td class="print-deatils-size-family print-details-align lineitem_total" style="color: #1e2b33;" align="right">' + currency + '&nbsp;<span class="number">' + val.total_amount + '</span></td>' +
                                    '</tr><tr><td height="1" colspan="7" style="border-bottom:1px solid #e4e4e4"></td></tr>';

                                $('table.print-invoice-a4-table-content tbody').append(rowHTMLLine);
                                if (val.tax_fields.length > 0) {
                                    var taxItemLength = val.tax_fields.length;
                                    for (var z = 0; z < taxItemLength; z++) {
                                        var taxItem = val.tax_fields[z];
                                        var taxAmount = (priceAmount / 100) * taxItem.tax_value;
                                        itemTotalTax += taxAmount;
                                        itemPrintTaxDetails.push({
                                            "tax_id": taxItem.tax_id.$oid,
                                            "tax_name": taxItem.tax_name,
                                            "tax_value": taxAmount
                                        });
                                    }
                                } else if (val.tax_fields.length === 0 && val.tax > 0) {
                                    var taxAmount = (priceAmount / 100) * val.tax;
                                    itemTotalTax += taxAmount;
                                    itemPrintTaxDetails.push({
                                        "tax_id": val.tax,
                                        "tax_name": val.tax,
                                        "tax_value": taxAmount
                                    });
                                }
                            });
                        }
                        var taxPrintItemData = (transferredBill ? transferredBill.taxes.map(function (row) { return { tax_name: row.label || row.name || 'Tax', amount: row.amount }; }) : PosnicPro.nestedTaxCalculation(itemPrintTaxDetails));
                        $(taxPrintItemData).each(function (key, val) {
                            if ((val.amount).toFixed(moneyDigits) > 0.00) {
                                rowHTMLTaxLine += ' <tr> ' +
                                    '    <td style="display:none;">' + val.tax_id + '</td>' +
                                    '    <td class="print-deatils-size-family" style="color: #5b5b5b; line-height: 20px; vertical-align: top;">' + PosnicPro.escapeHtml(val.tax_name) + (transferredBill ? '' : '%') + '</td>' +
                                    '    <td class="print-deatils-size-family print-footer-align" style="white-space:nowrap;" width="80">' + currency + '&nbsp;<span class="number">' + val.amount + '</span> </td>' +
                                    '</tr>';
                            }

                        });
                        $('table#tax_print_hide tbody').append(rowHTMLTaxLine);
                    } else {
                        //$('.tax-print-hideshow').hide();
                        $('.tax_print_hide').html('');
                        $('.tax_detail_print_hideShow').hide();

                        var igst = 0;
                        var cgst = 0;
                        var priceReturnAmount = 0;
                        var taxText = [];
                        var taxCgstText = [];
                        for (var i = 0; i < length_return; i++) {
                            $.each(data.items_return[i].returnArray['returnValue'], function (key, val) {
                                igst += val.igst_tax;
                                cgst += val.cgst_tax;
                                var discount = Number(val.item_discount > 0 ? val.item_discount : val.item_discount_percentage) || 0;
                                var discountSign = (val.item_discount > 0) ? currency : '%';
                                var tax = val.tax;
                                var tax_type = val.tax_type;
                                if (tax_type === 'exclusive') {
                                    var price = val.item_price;
                                } else {
                                    var price = val.item_price / ((tax / 100) + 1);
                                }

                                if (discountSign === '%') {
                                    priceReturnAmount = (((price.toFixed(moneyDigits)) * val.item_quantity) - (((price.toFixed(moneyDigits)) * val.item_quantity) * (discount / 100)));
                                } else {
                                    priceReturnAmount = (((price.toFixed(moneyDigits)) * val.item_quantity) - (discount * val.item_quantity));
                                }
                                taxText.push(tax + '% &nbsp;');
                                taxCgstText.push(tax / 2 + '% &nbsp;');
                                let item_unit = (typeof (val.item_unit) !== "undefined" && val.item_unit !== null) ? val.item_unit : 'qty';
                                itemTotalQty += val.item_quantity;
                                let rowHTMLLine = '<div class="row receipt-row-item-holder" style="margin-top:8px;"><div class="col-md-5 col-sm-5 col-xs-5"><div class="invoice-content invoice-con"><div class="invoice-content-heading">' + PosnicPro.textOverflowPrintEllipsis(PosnicPro.printItemName ? PosnicPro.printItemName(val, 'receipt') : val.item_name, PosnicPro.local.get('printing_max_char'), true) + '</div></div></div>' +
                                    '<div class="col-md-3 col-sm-3 col-xs-3 gift_receipt_element"><div class="invoice-content item-qty text-left">' + PosnicPro.formatQuantity(val.item_quantity, item_unit) + ' ' + item_unit + '</div></div>' +
                                    '<div class="col-md-4 col-sm-4 col-xs-4 gift_receipt_element"><div class="invoice-content item-total pull-right ">' + currency + '&nbsp;<span class="number">' + price * val.item_quantity + '</span></div></div></div>';

                                $('.print-invoice-table-content').append(rowHTMLLine);

                                if (val.tax_fields.length > 0) {
                                    var taxItemLength = val.tax_fields.length;
                                    for (var z = 0; z < taxItemLength; z++) {
                                        var taxItem = val.tax_fields[z];
                                        var taxAmount = (priceReturnAmount / 100) * taxItem.tax_value;
                                        itemTotalTax += taxAmount;
                                        itemPrintTaxDetails.push({
                                            "tax_id": taxItem.tax_id.$oid,
                                            "tax_name": taxItem.tax_name,
                                            "tax_value": taxAmount
                                        });
                                    }
                                } else if (val.tax_fields.length === 0 && val.tax > 0) {
                                    var taxAmount = (priceReturnAmount / 100) * val.tax;
                                    itemTotalTax += taxAmount;
                                    itemPrintTaxDetails.push({
                                        "tax_id": val.tax,
                                        "tax_name": val.tax,
                                        "tax_value": taxAmount
                                    });
                                }
                            });
                        }
                        var taxPrintItemData = (transferredBill ? transferredBill.taxes.map(function (row) { return { tax_name: row.label || row.name || 'Tax', amount: row.amount }; }) : PosnicPro.nestedTaxCalculation(itemPrintTaxDetails));
                        $(taxPrintItemData).each(function (key, val) {
                            if ((val.amount).toFixed(moneyDigits) > 0.00) {
                                var rowHTMLTaxLine = '<div class="row">' +
                                    '<div class="col-md-offset-2 col-sm-offset-2 col-xs-offset-2 col-md-8 col-sm-8 col-xs-8"><div class="invoice-footer-heading"></div></div>' +
                                    '<div class="col-md-8 col-sm-8 col-xs-6"><div class="invoice-footer-value">' + PosnicPro.escapeHtml(val.tax_name) + (transferredBill ? '' : '%') + '</div></div>' +
                                    '<div class="col-md-4 col-sm-4 col-xs-6"><div class="invoice-footer-valuew invoice-payment text-right">' + currency + '&nbsp;<span class="number">' + val.amount + '</div></div>' +
                                    '</div>';
                            }
                            $('.tax_print_hide').append(rowHTMLTaxLine);
                            $('.tax_detail_print_hideShow').show();
                            $('.heading-tax-name').show();
                        });

                    }
                }

                if (transferredBill) itemTotalTax = data.tax;

                PosnicPro.toggleVisibility('lineitem_hsn', '.lineitem_hsn', root);
                PosnicPro.toggleVisibility('lineitem_price', '.lineitem_price', root);
                PosnicPro.toggleVisibility('lineitem_qty', '.lineitem_qty', root);
                PosnicPro.toggleVisibility('lineitem_disc', '.lineitem_disc', root);
                PosnicPro.toggleVisibility('lineitem_tax', '.lineitem_tax', root);
                PosnicPro.toggleVisibility('lineitem_total', '.lineitem_total', root);
                PosnicPro.toggleVisibility('print_qty', '.print_qty', root);
                PosnicPro.toggleVisibility('print_roundoff', '.print_roundoff', root);

                $('.taxgst_print_hide,.tax_print_hide').hide();
                $('#tax_print_hide').hide();

                /* Indian gst calculation */
                if (!transferredBill && PosnicPro.local.get('gst_action') === 'enable' && data.gst === 'enable') {
                    $('.heading-tax-name').hide();
                    $('.indian-gstr').show();
                    $('.taxgst_print_hide').show();
                    if (parseFloat(igst) > 0) {
                        $('.hide-show-igst').show();
                        $('.hide-show-scgst').hide();
                        $('.gst-text-value').html(PosnicPro.removeDuplicates(taxText));
                        $('.print_igst_tax_view').html(currency + '&nbsp;<span class="number">' + igst.toFixed(moneyDigits) + '</span>');
                    } else if (parseFloat(cgst) > 0) {
                        $('.hide-show-scgst').show();
                        $('.hide-show-igst').hide();
                        $('.cgst-text-value').html(PosnicPro.removeDuplicates(taxCgstText));
                        $('.print_csgst_tax_view').html(currency + '&nbsp;<span class="number">' + cgst.toFixed(moneyDigits) + '</span>');
                    } else {
                        $('.indian-gstr').hide();
                    }
                } else {
                    $('.indian-gstr').hide();
                    if (isA4Layout) {
                        if (parseFloat(itemTotalTax) > 0) {
                            $('.tax_print_hide').show();
                            $('#tax_print_hide').show();
                            $('.tax-print-hideshow').show();
                        }
                    } else {
                        $('#tax_print_hide').show();
                        $('.tax_print_hide').show();
                    }
                }

                // Exact tax rows (or GST split rows) already state the tax once.
                if (transferredBill) {
                    var hasTaxRows = isA4Layout ? $('#tax_print_hide tbody tr').length > 0 : $('.tax_print_hide .row').length > 0;
                    $('.tax-print-hideshow').toggle(!hasTaxRows && data.tax > 0);
                }

                $('.total-noof-item').html(String(Number(itemTotalQty.toFixed(3))));
                $('.print-total').attr('data-currency-digits', moneyDigits);
                $('span.number').number(true, moneyDigits);
                var numberLocale = window.PosnicReceiptDesign.numberLocale(data, PosnicPro.local.get('country_setting'));
                $('.print-total').attr('data-number-locale', numberLocale || '');
                if (numberLocale) {
                    var formatter = new Intl.NumberFormat(numberLocale, { minimumFractionDigits: moneyDigits, maximumFractionDigits: moneyDigits });
                    $printContainer.find('span.number, .lineitem_price, .lineitem_amount, .print-total, .print-payment-balance, .print-payment-pending, .payment-amount').each(function () {
                        if (this.children.length) return;
                        this.textContent = this.textContent.replace(/-?\d[\d,]*(?:\.\d+)?/g, function (value) {
                            return formatter.format(Number(value.replace(/,/g, '')));
                        });
                    });
                }

                if (name === 'sale' && data.print_savings === true) {
                    PosnicPro.sales.view.inlineReceiptSavings($printContainer, data, isA4Layout, layout, numberLocale);
                }

                // KOT History prints: temporarily hide plain 'Payment' / 'Payment Status' labels.
                // Non-KOT prints: always restore these labels so Sales/Settlement prints are unaffected.
                var $printContainer = isA4Layout
                    ? $(".print-modal-a4-body")
                    : $(".print-modal-body");

                var $paymentLabels = $printContainer.find('*').filter(function () {
                    var $el = $(this);
                    if ($el.children().length) {
                        return false;
                    }
                    var text = $.trim($el.text());
                    return text === 'Payment' || text === 'Payment Status';
                });

                if (isKotPrint) {
                    $paymentLabels.hide();
                } else {
                    $paymentLabels.show();
                }

                /*
                 * The pieces that make an A4 read as an invoice rather than a
                 * long receipt: the total written out, the shop's terms, and
                 * somewhere to sign. Added here rather than in the stored
                 * template because every shop already holds its own copy of
                 * that template - editing the file would reach new shops only.
                 * Swept first so a reprint cannot stack them.
                 */
                $('.a4-invoice-extras').remove();
                if (isA4Layout && name === 'sale') {
                    var _escX = function (v) { return $('<i>').text(v == null ? '' : v).html(); };
                    var _gstShop = !!branchGstin || PosnicPro.local.get('gst_action') === 'enable';
                    var _terms = $.trim(data.invoice_terms !== undefined ? data.invoice_terms : (PosnicPro.local.get('invoice_terms') || ''));
                    var _sig = $.trim(data.quote_default_signature !== undefined ? data.quote_default_signature : (PosnicPro.local.get('quotesignature') || ''));
                    var _x = '<div class="a4-invoice-extras" style="margin-top:18px; font-size:12px; color:#5b5b5b;">';
                    if (_gstShop && (!transferredBill || (transferredBill.currencyCode === 'INR' && moneyDigits === 2))) {
                        _x += '<div style="padding:6px 0; border-top:1px solid #d8d8d8;"><b><lang class="lang_amount_in_words">Amount in words:</lang></b> '
                            + _escX(PosnicPro.sales.view._amountInWords(data.items_total)) + '</div>';
                    }
                    if (_terms) {
                        _x += '<div style="padding:6px 0;"><b><lang class="lang_terms_conditions">Terms &amp; conditions</lang></b><br>'
                            + _escX(_terms).split(String.fromCharCode(10)).join('<br>') + '</div>';
                    }
                    _x += '<div style="margin-top:26px; width:220px; margin-left:auto; text-align:center;">'
                        + (_sig ? '<img loading="lazy" decoding="async" src="' + _escX(_sig) + '" alt="" style="max-height:38px; max-width:170px; display:block; margin:0 auto;">' : '')
                        + '<div style="border-top:1px solid #8a94a6; padding-top:5px;"><lang class="lang_authorised_signatory">Authorised signatory</lang></div>'
                        + '</div></div>';
                    $('.print-modal-a4-body').append(_x);
                }

    },
    /*Perticular Returned printing the sales data held by this function*/
    returnPrintSales: function (id) {
        var data = {
            id: id
        };
        var params = {
            url: 'sales/returnPrintDetails',
            data: data
        };
        PosnicPro.get(params, function (response) {
            $('.gst-text-value,.print_igst_tax_view,.cgst-text-value,.print_csgst_tax_view').html('');
            if (response.type === 'success') {
                var data = response.data.custom_data;
                $('#receipt_wrapper').removeClass('receipt_small receipt_medium receipt_large receipt_extra_large');
                let print_size = PosnicPro.local.get('printing_size');
                $('#receipt_wrapper').addClass(print_size);
                PosnicPro.record_id = id;
                var currency = PosnicPro.local.get('currencySign');
                $('.tax-print-hideshow,.percentage-print-hideshow,.amount-print-hideshow').hide();
                $('.print_date').text(data.date);
                const digits = Number.isInteger(data.currencyDigits) && data.currencyDigits >= 0 && data.currencyDigits <= 4
                    ? data.currencyDigits : 2;
                // Multiple partial returns share one invoice and have distinct receipt numbers.
                $('.print_view_id').empty().append($('<span>').css('overflow-wrap','anywhere').text('#' + (data.return_id || data.sales_id)));
                if (data.return_id && data.sales_id && data.return_id !== data.sales_id) {
                    $('<small>').css({display:'block', overflowWrap:'anywhere'}).text('#' + data.sales_id).appendTo('.print_view_id');
                }
                $('.print-title').html(PosnicPro.local.get('sale_return_title'));
                $('.print_date').text(data.date);
                $('.print-invoice-payment-mode').html(data.payment_mode);
                $('.barcodeValue').val(data.sales_id);
                $('.hide_customer_details,.print-payment-status-hide').hide();
                if (data.customer_print === true) {
                    $('.hide_customer_details').show();
                    $('.print-custom-title').html(PosnicPro.i18n.t('lang_pending_customer_detail', 'Customer Details'));
                    $('.print-name').html(data.customer_name);
                    $('.print-phone').html(data.customer_phone);
                    $('.print-email').html(data.customer_email);
                    $('.print-address').html(data.customer_address);
                }
                $('.print-invoice-a4-table-content tbody').children("tr").remove();
                $('#tax_print_hide tbody').children("tr").remove();
                $('.print-invoice-table-content').html('');
                $('.hide-receiving-print').hide();
                var itemTotalQty = 0;
                var itemPrintTaxDetails = [];
                var itemTotalTax = 0;
                var subTotal = 0;
                var grandTotal = 0;
                var length = response.data.return_data.length;
                if (PosnicPro.sales.view._isA4()) {
                    var rowHTMLTaxLine;
                    var igst = 0;
                    var cgst = 0;
                    var taxText = [];
                    var taxCgstText = [];
                    var lineItemDiscount = 0;
                    for (var i = 0; i < length; i++) {
                        var tax = response.data.return_data[i].item_tax;
                        var tax_type = response.data.return_data[i].item_tax_type;
                        if (tax_type === 'exclusive') {
                            var price = response.data.return_data[i].item_price;
                        } else {
                            var price = response.data.return_data[i].item_price / ((tax / 100) + 1);
                        }
                        var discount = (response.data.return_data[i].item_discount > 0) ? response.data.return_data[i].item_discount : response.data.return_data[i].item_discount_percentage;
                        var discountSign = (response.data.return_data[i].item_discount > 0) ? currency : '%';
                        lineItemDiscount += response.data.return_data[i].item_return_discount;
                        igst += response.data.return_data[i].item_igst_tax;
                        cgst += response.data.return_data[i].item_cgst_tax;

                        subTotal += (price * response.data.return_data[i].item_quantity);
                        grandTotal += response.data.return_data[i].item_total_amount;
                        if (discountSign === '%') {
                            var priceAmount = (((price.toFixed(digits)) * response.data.return_data[i].item_quantity) - (((price.toFixed(digits)) * response.data.return_data[i].item_quantity) * (discount / 100)));
                        } else {
                            var priceAmount = (((price.toFixed(digits)) * response.data.return_data[i].item_quantity) - (discount * response.data.return_data[i].item_quantity));
                        }
                        var discount_percentage = '--';
                        if (discount !== 0) {
                            if (discountSign === '%') {
                                discount_percentage = '' + discount + ' ' + discountSign + '';
                            } else {
                                discount_percentage = '' + discountSign + ' ' + discount + '';
                            }
                        }
                        var tax = '-';
                        var taxSigns = '-';
                        if (response.data.return_data[i].item_tax !== 0) {
                            tax = response.data.return_data[i].item_tax;
                            taxSigns = '%';
                            taxText.push(tax + '% &nbsp;');
                            taxCgstText.push(tax / 2 + '% &nbsp;');
                        }

                        let item_unit = (typeof (response.data.return_data[i].item_unit) !== "undefined" && response.data.return_data[i].item_unit !== null) ? response.data.return_data[i].item_unit : 'qty';
                        itemTotalQty += response.data.return_data[i].item_quantity;
                        let hsn = (response.data.return_data[i].item_tax_fields.length === 0 && response.data.return_data[i].item_tax > 0) ? response.data.return_data[i].item_tax_name : '--';
                        let rowHTMLLine = '<tr><td height="1" colspan="7" style="border-top:1px solid #e4e4e4"></td></tr><tr>\n\
                                <td style="color: #506fe4;" class="article print-deatils-size-family print-details-align">' + PosnicPro.textOverflowPrintEllipsis(PosnicPro.printItemName ? PosnicPro.printItemName(response.data.return_data[i], 'receipt') : response.data.return_data[i].item_name, PosnicPro.local.get('printing_max_char'), true) + '</td>' +
                            '<td class="print-deatils-size-family print-details-align lineitem_hsn" style="color: #646a6e;">' + hsn + '</td>' +
                            '<td class="print-deatils-size-family print-details-align lineitem_price" style="color: #646a6e;" align="center">' + price.toFixed(digits) + '</td>' +
                            '<td class="print-deatils-size-family print-details-align lineitem_qty" style="color: #646a6e;" align="center">' + PosnicPro.formatQuantity(response.data.return_data[i].item_quantity, item_unit) + ' ' + item_unit + '</td>' +
                            '<td class="print-deatils-size-family print-details-align lineitem_disc" style="color: #646a6e;" align="center">' + discount_percentage + '</td>' +
                            '<td class="print-deatils-size-family print-details-align lineitem_tax" style="color: #646a6e;" align="center">' + tax + ' ' + taxSigns + '</td>' +
                            '<td class="print-deatils-size-family print-details-align lineitem_total" style="color: #1e2b33;" align="right">' + currency + '&nbsp;<span class="number">' + response.data.return_data[i].item_total_amount + '</span></td>' +
                            '</tr><tr><td height="1" colspan="7" style="border-bottom:1px solid #e4e4e4"></td></tr>';

                        $('table.print-invoice-a4-table-content tbody').append(rowHTMLLine);

                        if (response.data.return_data[i].item_tax_fields.length > 0) {
                            var taxItemLength = response.data.return_data[i].item_tax_fields.length;
                            for (var z = 0; z < taxItemLength; z++) {
                                var taxItem = response.data.return_data[i].item_tax_fields[z];
                                var taxAmount = (priceAmount / 100) * taxItem.tax_value;
                                itemTotalTax += taxAmount;
                                itemPrintTaxDetails.push({
                                    "tax_id": taxItem.tax_id.$oid,
                                    "tax_name": taxItem.tax_name,
                                    "tax_value": taxAmount
                                });
                            }
                        } else if (response.data.return_data[i].item_tax_fields.length === 0 && response.data.return_data[i].item_tax > 0) {
                            var taxAmount = (priceAmount / 100) * response.data.return_data[i].item_tax;
                            itemTotalTax += taxAmount;
                            itemPrintTaxDetails.push({
                                "tax_id": response.data.return_data[i].item_tax,
                                "tax_name": response.data.return_data[i].item_tax,
                                "tax_value": taxAmount
                            });
                        }
                        var roundOffValue = response.data.return_data[i].roundOff;
                        var extraDisValue = response.data.return_data[i].extraDiscount;
                        grandTotal = response.data.return_data[i].itemsTotalAmount;
                    }
                    var taxPrintItemData = PosnicPro.nestedTaxCalculation(itemPrintTaxDetails);
                    $(taxPrintItemData).each(function (key, val) {
                        if ((val.amount).toFixed(digits) > 0.00) {
                            rowHTMLTaxLine += ' <tr> ' +
                                '    <td style="display:none;">' + val.tax_id + '</td>' +
                                '    <td class="print-deatils-size-family" style="color: #5b5b5b; line-height: 20px; vertical-align: top;">' + val.tax_name + '%</td>' +
                                '    <td class="print-deatils-size-family print-footer-align" style="white-space:nowrap;" width="80">' + currency + '&nbsp;<span class="number">' + val.amount + '</span> </td>' +
                                '</tr>';
                        }

                    });
                    $('table#tax_print_hide tbody').append(rowHTMLTaxLine);
                    let sales_description = data.sales_description;
                    if (data.print_sale_notes === true && $.trim(sales_description).length !== 0) {
                        $('.print-sale-notes-hide').show();
                        $('.print-sale-notes').html(sales_description);
                    } else {
                        $('.print-sale-notes-hide').hide();
                    }
                } else {
                    $('.tax_detail_print_hideShow').hide();
                    $('.tax_print_hide').html('');
                    var igst = 0;
                    var cgst = 0;
                    var taxText = [];
                    var taxCgstText = [];
                    var lineItemDiscount = 0;
                    for (var i = 0; i < length; i++) {
                        igst += response.data.return_data[i].item_igst_tax;
                        cgst += response.data.return_data[i].item_cgst_tax;
                        var discount = (response.data.return_data[i].item_discount > 0) ? response.data.return_data[i].item_discount : response.data.return_data[i].item_discount_percentage;
                        var discountSign = (response.data.return_data[i].item_discount > 0) ? currency : '%';
                        lineItemDiscount += response.data.return_data[i].item_return_discount;
                        var tax = response.data.return_data[i].item_tax;
                        var tax_type = response.data.return_data[i].item_tax_type;
                        if (tax_type === 'exclusive') {
                            var price = response.data.return_data[i].item_price;
                        } else {
                            var price = response.data.return_data[i].item_price / ((tax / 100) + 1);
                        }
                        if (discountSign === '%') {
                            var priceAmount = (((price.toFixed(digits)) * response.data.return_data[i].item_quantity) - (((price.toFixed(digits)) * response.data.return_data[i].item_quantity) * (discount / 100)));
                        } else {
                            var priceAmount = (((price.toFixed(digits)) * response.data.return_data[i].item_quantity) - (discount * response.data.return_data[i].item_quantity));
                        }


                        subTotal += (price * response.data.return_data[i].item_quantity);
                        grandTotal += response.data.return_data[i].item_total_amount;
                        taxText.push(tax + '% &nbsp;');
                        taxCgstText.push(tax / 2 + '% &nbsp;');
                        let item_unit = (typeof (response.data.return_data[i].item_unit) != "undefined" && response.data.return_data[i].item_unit !== null) ? response.data.return_data[i].item_unit : 'qty';
                        itemTotalQty += response.data.return_data[i].item_quantity;
                        let rowHTMLLine = '<div class="row receipt-row-item-holder" style="margin-top:8px;"><div class="col-md-5 col-sm-5 col-xs-5"><div class="invoice-content invoice-con"><div class="invoice-content-heading">' + PosnicPro.textOverflowPrintEllipsis(PosnicPro.printItemName ? PosnicPro.printItemName(response.data.return_data[i], 'receipt') : response.data.return_data[i].item_name, PosnicPro.local.get('printing_max_char'), true) + '</div></div></div>' +
                            '<div class="col-md-3 col-sm-3 col-xs-3 gift_receipt_element"><div class="invoice-content item-qty text-left">' + PosnicPro.formatQuantity(response.data.return_data[i].item_quantity, item_unit) + ' ' + item_unit + '</div></div>' +
                            '<div class="col-md-4 col-sm-4 col-xs-4 gift_receipt_element"><div class="invoice-content item-total pull-right ">' + currency + '&nbsp;<span class="number">' + response.data.return_data[i].item_total_amount + '</span></div></div></div>';

                        $('.print-invoice-table-content').append(rowHTMLLine);

                        if (response.data.return_data[i].item_tax_fields.length > 0) {
                            var taxItemLength = response.data.return_data[i].item_tax_fields.length;
                            for (var z = 0; z < taxItemLength; z++) {
                                var taxItem = response.data.return_data[i].item_tax_fields[z];
                                var taxAmount = (priceAmount / 100) * taxItem.tax_value;
                                itemTotalTax += taxAmount;
                                itemPrintTaxDetails.push({
                                    "tax_id": taxItem.tax_id.$oid,
                                    "tax_name": taxItem.tax_name,
                                    "tax_value": taxAmount
                                });
                            }
                        } else if (response.data.return_data[i].item_tax_fields.length === 0 && response.data.return_data[i].item_tax > 0) {
                            var taxAmount = (priceAmount / 100) * response.data.return_data[i].item_tax;
                            itemTotalTax += taxAmount;
                            itemPrintTaxDetails.push({
                                "tax_id": response.data.return_data[i].item_tax,
                                "tax_name": response.data.return_data[i].item_tax,
                                "tax_value": taxAmount
                            });
                        }
                        var roundOffValue = response.data.return_data[i].roundOff;
                        var extraDisValue = response.data.return_data[i].extraDiscount;
                        grandTotal = response.data.return_data[i].itemsTotalAmount;
                    }
                    var taxPrintItemData = PosnicPro.nestedTaxCalculation(itemPrintTaxDetails);
                    $(taxPrintItemData).each(function (key, val) {
                        if ((val.amount).toFixed(digits) > 0.00) {
                            var rowHTMLTaxLine = '<div class="row">' +
                                '<div class="col-md-offset-2 col-sm-offset-2 col-xs-offset-2 col-md-8 col-sm-8 col-xs-8"><div class="invoice-footer-heading"></div></div>' +
                                '<div class="col-md-8 col-sm-8 col-xs-6"><div class="invoice-footer-value">' + val.tax_name + '%</div></div>' +
                                '<div class="col-md-4 col-sm-4 col-xs-6"><div class="invoice-footer-valuew invoice-payment text-right">' + currency + '&nbsp;<span class="number">' + val.amount + '</div></div>' +
                                '</div>';
                        }
                        $('.tax_print_hide').append(rowHTMLTaxLine);
                        $('.tax_detail_print_hideShow').show();
                        $('.heading-tax-name').show();
                    });
                }
                PosnicPro.toggleVisibility('lineitem_hsn', '.lineitem_hsn');
                PosnicPro.toggleVisibility('lineitem_price', '.lineitem_price');
                PosnicPro.toggleVisibility('lineitem_qty', '.lineitem_qty');
                PosnicPro.toggleVisibility('lineitem_disc', '.lineitem_disc');
                PosnicPro.toggleVisibility('lineitem_tax', '.lineitem_tax');
                PosnicPro.toggleVisibility('lineitem_total', '.lineitem_total');
                PosnicPro.toggleVisibility('print_qty', '.print_qty');
                PosnicPro.toggleVisibility('print_roundoff', '.print_roundoff');

                if (parseFloat(lineItemDiscount) > 0) {
                    $('.amount-print-hideshow').show();
                    $('.view_sales_discount').html(currency + '&nbsp;<span class="number">' + lineItemDiscount + '</span>');
                }
                if (parseFloat(itemTotalTax) > 0) {
                    $('.tax-print-hideshow').show();
                    $('.view_sales_tax').html(currency + ' &nbsp;<span class="number">' + itemTotalTax.toFixed(digits) + '</span>');
                }

                /* Indian gst calculation */
                $('.taxgst_print_hide,.tax_print_hide').hide();
                $('#tax_print_hide').hide();
                if (PosnicPro.local.get('gst_action') === 'enable' && data.gst === 'enable') {
                    $('.heading-tax-name').hide();
                    $('.indian-gstr').show();
                    $('.taxgst_print_hide').show();
                    if (parseFloat(igst) > 0) {
                        $('.hide-show-igst').show();
                        $('.hide-show-scgst').hide();
                        $('.gst-text-value').html(PosnicPro.removeDuplicates(taxText));
                        $('.print_igst_tax_view').html(currency + '<span class="number">' + igst.toFixed(digits) + '</span>');
                    } else if (parseFloat(cgst) > 0) {
                        $('.hide-show-scgst').show();
                        $('.hide-show-igst').hide();
                        $('.cgst-text-value').html(PosnicPro.removeDuplicates(taxCgstText));
                        $('.print_csgst_tax_view').html(currency + '<span class="number">' + cgst.toFixed(digits) + '</span>');
                    } else {
                        $('.indian-gstr').hide();
                    }
                } else {
                    $('.indian-gstr').hide();
                    if (PosnicPro.sales.view._isA4()) {
                        if (data.partial_check === 'true' && data.sale_process !== 'PartialReturn' && data.sale_process !== 'FullReturn') {
                            $('.print-payment-status-hide').hide();
                            $('.print-payment-balance').html(currency + '&nbsp;' + data.partial_balance.toFixed(digits));
                            $('.print-payment-pending').html(currency + '&nbsp;' + data.payment_pending.toFixed(digits));
                            $('.print-payment-status').html(data.payment_status);
                        }
                        if (parseFloat(itemTotalTax) > 0) {
                            $('.tax_print_hide').show();
                            $('#tax_print_hide').show();
                            $('.tax-print-hideshow').show();
                        }
                    } else {
                        $('.tax_print_hide').show();
                        $('#tax_print_hide').show();
                    }
                }
                // Coupon and loyalty shares are included in the saved payment,
                // even when the original flat invoice discount is zero.
                const gross = response.data.return_data.reduce((sum, line) => sum + line.item_total_amount, 0);
                const allocated = Number((gross + roundOffValue - grandTotal).toFixed(digits));
                extraDisValue = Number(extraDisValue ?? 0);
                if (allocated > extraDisValue) extraDisValue = allocated;
                let extraDiscPrintView = '';
                let extraDiscStandardPrint = '';
                if (extraDisValue !== 0) {
                    extraDiscPrintView =
                        '<td class="print-deatils-size-family print-footer-align"> Discount:     </td>' +
                        '<td class="print-deatils-size-family print-footer-align">' +
                        currency + '&nbsp; - <span class="number">' + extraDisValue + '</span></td>';
                    extraDiscStandardPrint =
                        '<div class="col-md-8 col-sm-8 col-xs-6">' +
                        '<div class="invoice-footer-value"><lang class="lang_discount_title">Discount</lang></div>' +
                        '</div>' +
                        '<div class="col-md-4 col-sm-4 col-xs-6">' +
                        '<div class="invoice-footer-value invoice-payment text-dark">' + currency + "&nbsp;" + '-' + extraDisValue.toFixed(digits) + '</div>' +
                        '</div>';
                }
                $('#extra_disc_print_view').html(extraDiscPrintView);
                $('#extra_disc_standard_print').html(extraDiscStandardPrint);
                var sign = roundOffValue >= 0 ? '+' : '-';
                let roundOff = '';
                let roundOffStandardPrint = '';
                if (roundOffValue !== 0) {
                    roundOff =
                        '<td class="print-deatils-size-family print-footer-align"> Round-Off: &nbsp; &nbsp; </td>' +
                        '<td class="print-deatils-size-family print-footer-align">' +
                        currency + '&nbsp;(' + sign + ')&nbsp;<span class="number">' + Math.abs(roundOffValue).toFixed(digits) + '</span></td>';
                    roundOffStandardPrint =
                        '<div class="col-md-8 col-sm-8 col-xs-6">' +
                        '<div class="invoice-footer-value"><lang class="lang_round_off_3">Round-Off</lang></div>' +
                        '</div>' +
                        '<div class="col-md-4 col-sm-4 col-xs-6">' +
                        '<div class="invoice-footer-value invoice-payment text-dark">' + currency + sign + Math.abs(roundOffValue).toFixed(digits) + '</div>' +
                        '</div>';
                }
                $('#roundoff-value').html(roundOff);
                $('#roundoff_standard_print').html(roundOffStandardPrint);
                $('.total-noof-item').html(String(Number(itemTotalQty.toFixed(3))));
                $('.print-subtotal').html(currency + '&nbsp;<span class="number">' + subTotal + '</span>');
                $('.print-total').html('<strong>' + currency + '&nbsp;<span class="number">' + grandTotal + '</span></strong>');

                $('.print-modal-body, .print-modal-a4-body').find('span.number').number(true, digits);
                var contents = $(".print-modal-body").html();
                var contentone = $(".print-modal-a4-body").html();
                var img = data.receipt_barcode === true ? PosnicPro.printBarcode(data.sales_id) : '';
                PosnicPro.printView(PosnicPro.sales.view._isA4() ? contentone : contents, img);
                $('.invoice-table-content div').empty();

            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    whatsappSale: function (id, name) {
        PosnicPro.get('sales/' + id, function (response) {

        });
    },
    salesPdf: function (id) {
        window.open(API_URL + 'sales/salesPdf?id=' + id, "_blank");
        hasher.setHash('sales');
    },
    exportSales: function () {
        PosnicPro.exportTableData(PosnicPro.sales_checkbox, 'sales');
    },
    deleteSelectedSales: function () {
        PosnicPro.deleteTableData(PosnicPro.sales_checkbox, 'sales');
    },
    changeExtraDiscType: function (extra_discount_type) {
        if (extra_discount_type === 'percent') {
            $('#rupeeIcon').addClass('d-none');
            $('#percentIcon').removeClass('d-none');
        } else {
            $('#percentIcon').addClass('d-none');
            $('#rupeeIcon').removeClass('d-none');
        }
    }
};
$('.sales_id_print').click(function () {
    let name = $(this).data('id');
    PosnicPro.sales.view.printSale(this.value, name);
    hasher.setHash('#' + currentHash);
});

// An empty branch has a real latest ID of null. Only undefined means no baseline yet.
let lastSalesId;
let lastSalesBranch;
let saleCheckSequence = 0;
function checkNewSaleAndRefresh(event) {
    const branch = PosnicPro.local.get('branch_id_set');
    const check = ++saleCheckSequence;
    // A debounced change can be an edit, refund or removal of an older bill.
    // The newest ID alone cannot tell whether the visible rows or totals changed.
    if (event?.type === 'change' && event.entity === 'sales') {
        PosnicPro.sales.loadHistory(undefined, undefined, true);
        return;
    }
    PosnicPro.get('sales/getNewSale', function (response) {
        if (check !== saleCheckSequence || branch !== PosnicPro.local.get('branch_id_set') ||
            document.hidden || window.location.hash !== '#/sales' || !PosnicPro.userACL?.sales?.write ||
            response.type !== 'success' || !response.data) return;
        const currentId = response.data.sales_document_id;
        if (currentId === undefined) return;
        const changed = branch !== lastSalesBranch || currentId !== lastSalesId;
        lastSalesBranch = branch;
        lastSalesId = currentId;
        // Sales History owns the list and its filters. The old DataTable no longer exists.
        if (changed) PosnicPro.sales.loadHistory(undefined, undefined, true);
    });
}

// Auto-refresh for KOT History. Poll is the FALLBACK: when the realtime
// stream is up, pushes drive the refresh and this interval stands down.
setInterval(function () {
    if (PosnicPro.realtime && PosnicPro.realtime.connected) return;
    let hash = window.location.hash.slice(1);
    let tableOpt = PosnicPro.local.get('table_options') === 'enable';
    let autoRefresh = localStorage.getItem('kot_auto_refresh') === 'enable';

    if (hash === '/kothistory' && tableOpt && autoRefresh) {
        PosnicPro.kothistory.refreshVisible();
    }
}, 30000); // 30 seconds

/*
 * Multi-till: a sale completed on another till appears on this one's sales
 * list without anyone pressing refresh. checkNewSaleAndRefresh() above was
 * written for exactly this and then never called from anywhere - the sales
 * page just showed yesterday until someone navigated away and back.
 *
 * Only while the sales list is actually on screen in a visible tab, and only
 * for users who can pass getNewSale's sales.write gate - anyone else would
 * collect an Unauthorized toast every interval.
 */
function refreshSalesScreensIfWatching(event) {
    if (document.hidden) return;
    var hash = window.location.hash.slice(1);
    if (hash === '/sales') {
        var acl = PosnicPro.userACL;
        if (!acl || !acl.sales || acl.sales.write !== true) return;
        checkNewSaleAndRefresh(event);
    } else if (hash === '/kothistory'
        && PosnicPro.local.get('table_options') === 'enable'
        && localStorage.getItem('kot_auto_refresh') === 'enable') {
        PosnicPro.kothistory.refreshVisible();
    }
}

// Push-driven (S2): another till wrote a sale - refresh within seconds.
if (PosnicPro.realtime) {
    PosnicPro.realtime.on('sales', refreshSalesScreensIfWatching);
}

// Poll fallback for when the stream is down.
setInterval(function () {
    if (PosnicPro.realtime && PosnicPro.realtime.connected) return;
    if (window.location.hash.slice(1) !== '/sales') return;
    refreshSalesScreensIfWatching();
}, 30000);

// Auto-refresh toggle init (KOT History)
$(document).on('change', '#kot_auto_refresh_toggle', function () {
    const enabled = this.checked ? 'enable' : 'disable';
    localStorage.setItem('kot_auto_refresh', enabled);
});

// When page loads, set KOT toggle from stored value
$(function () {
    const stored = localStorage.getItem('kot_auto_refresh');
    const enabled = (stored === null) ? 'enable' : stored;   // default: ON
    localStorage.setItem('kot_auto_refresh', enabled);
    const $toggle = $('#kot_auto_refresh_toggle');
    if ($toggle.length) {
        $toggle.prop('checked', enabled === 'enable');
    }
});
/*END*/
