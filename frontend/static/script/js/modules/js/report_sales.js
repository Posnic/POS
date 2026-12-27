// A report can span currency changes. Never apply today's branch symbol to an old bill.
var salesReportFormatters = [];
function salesReportMoney(row) {
    var code = row.currencyCode || row.currency_code;
    if (typeof code !== 'string' || !/^[A-Z]{3}$/.test(code)) code = '';
    var digits = row.currencyDigits;
    if (!Number.isInteger(digits) || digits < 0 || digits > 4) digits = 2;
    function format(amount) {
        if (!salesReportFormatters[digits]) {
            salesReportFormatters[digits] = new Intl.NumberFormat(undefined, {
                minimumFractionDigits: digits, maximumFractionDigits: digits
            });
        }
        return salesReportFormatters[digits].format(amount);
    }
    return {
        code: code,
        digits: digits,
        format: format,
        display: function (value) {
            var amount = Number(value);
            if (value == null || !Number.isFinite(amount)) return '—';
            return '<bdi>' + (code ? code + '&nbsp;' : '') + format(amount) + '</bdi>';
        }
    };
}

PosnicPro.salereport = {
    displaySaleDate: function (value) {
        // The sales report already uses the branch's date order and wall clock.
        // Parsing the whole stamp again can swap day/month or lose the time.
        var stamp = typeof value === 'string' && value.match(/^(\d{2}\/\d{2}\/\d{4}|\d{4}\/\d{2}\/\d{2}) ([01]\d|2[0-3]):([0-5]\d)$/);
        if (!stamp) return PosnicPro.convertDate(value);
        if (PosnicPro.local.get('timeformat') !== 'enable') return stamp[1];
        return stamp[1] + ' ' + moment.utc([2000, 0, 1, Number(stamp[2]), Number(stamp[3])]).format('LT');
    },
    loadPeriods: function () {
        PosnicPro.mountServingPeriodFilter({ host: '#sales-report-period-filter', select: '#sales-report-period', hint: '#sales-report-period-hint', branch: $('.sale_branch_value').val(),
            change: function () { PosnicPro.salereport.refreshPeriod(); },
            ready: function () { PosnicPro.salereport.refreshPeriod(); }
        });
    },
    refreshPeriod: function () {
        // A serving period response can arrive after navigation to another report.
        if (!$('#salereport_new').is(':visible')) return;
        $('#view_salereport, #view_instantreport').data('current_page', 1);
        if ($('#instant-tab-line').hasClass('active')) PosnicPro.instantreport.instantTableTabClick();
        else if ($('#sale-summary-tab-line').hasClass('active')) PosnicPro.salesummaryreport.saleSummaryTabClick();
        else PosnicPro.salereport.saleTableTabClick();
    },
    showDataTablePage: function () {
        var loader = $(".loader-sale-report");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.dashboard.datePicker();
        PosnicPro.HideSideBarModal();
        $(".vertical-layout").removeClass("toggle-menu");
        $(".vertical-menu li a").removeClass("active");
        $('.dropdown-item').removeClass('active');
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#salereport_new').show();
        $('#v-pills-report-tab,#viewsalereport_page').addClass('active');
        $('#v-pills-report').addClass('show active');
        PosnicPro.salereport.loadPeriods();
        $('.hide_date_filetr,.hide_value_filetr').hide();
        if (PosnicPro.local.get('userplan') === 'free') {
            $('#sale-view-line, #instant-line, #sale-summary-line, #sale-graph-line').css('filter', 'blur(2px)');
            $('#salereport_exportbtn, #instantreport_exportbtn').attr('disabled', true).css({
                'pointer-events': 'none',
                'cursor': 'not-allowed',
                'opacity': '0.5'
            });
            $('#sales_upgrade').show();
        } else {
            $('#sale-view-line, #instant-line, #sale-summary-line, #sale-graph-line').css('filter', 'none');
            $('#salereport_exportbtn, #instantreport_exportbtn').removeAttr('disabled').css({
                'pointer-events': 'auto',
                'cursor': 'pointer',
                'opacity': '1'
            });
            $('#sales_upgrade').hide();
        }
    },
    salereportTable: function (type) {
        // Helper functions
        function trim(s) {
            return (s || '').replace(/^\s+|\s+$/g, '');
        }

        var branchId = String($(".sale_branch_value").val() || '');
        if (!branchId) {
            $(".sale_branch_value").focus();
            return;
        }

        var loader = $(".loader-sale-report");
        $("<div class='loadingSpinner'></div>").appendTo(loader);

        var daterange = String($(".view_sale_report_daterange").val() || '');
        var fields = daterange.indexOf(' - ') > -1 
            ? daterange.split(' - ') 
            : daterange.split('-');
        var startDate = trim(fields[0]);
        var endDate = trim(fields[1]);

        if (!startDate || !endDate) {
            loader.find(".loadingSpinner:first").remove();
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_select_a_valid_date_range', 'Select a valid date range'));
            return;
        }
        var table = $('#view_salereport');
        if (type === 'salereportexport') {
            var per_page = table.data('total');
        } else {
            var current_page = table.data('current_page');
            var per_page = parseInt($('#view_salereport_per_page  option:selected').text());
        }

        var toolbar = $('#sale-report-facets'), customer = toolbar.find('input[type=search]').not('.lf-q');
        if (toolbar.length && !toolbar.data('mounted')) {
            toolbar.data('mounted',true);
                PosnicPro.listFilter.reportPopup(toolbar, toolbar.find('dialog'), toolbar.find('.lf-q'), toolbar.find('.report-popup-toggle'));
            var pending;
            function reload() {
                clearTimeout(pending);
                pending=setTimeout(function () {
                    if (!toolbar.is(':visible')) return;
                    $('#view_salereport').data('current_page',1);
                    PosnicPro.salereport.salereportTable();
                },200);
            }
            PosnicPro.listFilter.entityPicker(customer,'customers',function (id) { customer.data('party',id); reload(); });
            toolbar.find('.lf-q').on('input',reload);
            toolbar.find('select').on('change',reload);
            toolbar.find('button[aria-pressed]').on('click',function () {
                var mine=$(this).attr('aria-pressed') !== 'true';
                $(this).attr('aria-pressed',String(mine)).toggleClass('btn-primary',mine);
                reload();
            });
        }
        var data = {
            receipt:toolbar.find('.lf-q').val(),customerLookup:customer.data('party'),
            tender:toolbar.find('select').val(),seller:toolbar.find('button[aria-pressed]').attr('aria-pressed') === 'true' ? 'me' : '',
            page: current_page,
            limit: per_page,
            starting_date: startDate,
            ending_date: endDate,
            branch: branchId
        };
        var params = {
            url: 'sales/salesReports',
            data: Object.assign({}, data, { serving_period: $('#sales-report-period').val() || undefined })
        };
        var requestTag = type === 'salereportexport' ? 0 : (table.data('filterRequest') || 0) + 1;
        if (requestTag) table.data('filterRequest', requestTag);
        PosnicPro.get(params, function (response) {
            if (requestTag && table.data('filterRequest') !== requestTag) {
                loader.find('.loadingSpinner:first').remove();
                return;
            }
            loader.find(".loadingSpinner:first").remove();
            if (response.type === 'success') {
                    (response.data.total > 0) ? $('#salereport_exportbtn').removeAttr('disabled') : $('#salereport_exportbtn').attr('disabled', 'disabled');
                    if (type !== 'salereportexport') {
                        table.data('total', response.data.total);
                        table.data('total_pages', response.data.total_pages);
                        table.data('current_page', response.data.current_page);
                        table.data('per_page', response.data.per_page);
                        PosnicPro.paging(response.data.total_pages, response.data.current_page);
                        table.children('tbody').text('');
                        $('#view_salereport_total').text(response.data.total);
                        var rowTotal = response.data.total;
                        if (rowTotal === 0) {
                            $('.reportsale_header').hide();
                            let dateRange = daterange;
                PosnicPro.renderNoRecords('.reportsale_norecord', 'No Records on ' + dateRange);
                            $('#reportsale_img_hide,.reportsale_norecord').show();

                        } else {
                            $('.reportsale_norecord').empty();
                            $('#reportsale_img_hide,.reportsale_norecord').hide();
                            $('.reportsale_header').show();
                        }

                        var row_total = (table.data('current_page') - 1) * table.data('per_page') + 1;
                        $('#view_salereport_page_total').text(row_total);
                        var page_totals = (table.data('current_page') - 1) * table.data('per_page');
                        $('#view_salereport_page_perpage_total').text(page_totals + response.data.list.length);
                        for (var i = 0; i < response.data.list.length; i++) {
                            var row = response.data.list[i];
                            var money = salesReportMoney(row);
                            var row_no = (table.data('current_page') - 1) * table.data('per_page') + i + 1;
                            var updateDate = PosnicPro.salereport.displaySaleDate(row.string_date);
                            var trow = '<tr><td><i class="exploder"><span class="feather icon-plus-circle"></span></i></td> <td scope="row">' + row_no + '</td>  <td class="text-nowrap"><a href="#/salereport/' + row._id + '"><i data-toggle="tooltip" class="table_model_item mobile_tooltip" title="View Details" data-t-title="lang_view_details_2">' + row.sales_id + '</i></a></td> <td class="export-date text-nowrap">' + updateDate + '</td> <td>' + row.customer_name + '</td> <td class="text-right"><a class="sale_color" href="tel:' + row.customer_phone + '">' + row.customer_phone + '</a></td> <td class="export-total-item text-center">' + row.number_of_items + '</td> <td class="export-price text-right">' + money.display((row.extra_discount || 0)) + '</td> <td class="export-price text-right">' + money.display(row.items_total) + '</td> </tr><tr class="explode hide"><td style="background: #f9f8f8; display: none;"  colspan="12"><table class="table table-striped" cellspacing="0" width="100%" id="' + row._id + 'reportaction"><thead><tr><th><lang class="lang_item_name">Item name</lang></th><th class="text-center"><lang class="lang_sku_title">SKU</lang></th><th class="text-right"><lang class="lang_price_title">Price</lang></th><th class="text-right"><lang class="lang_qty_title">Qty</lang></th><th class="text-right"><lang class="lang_discount_title">Discount</lang></th><th class="text-right">Tax [%]</th><th class="text-right"><lang class="lang_total_title">Total</lang></th></tr></thead><tbody></tbody></table></td></tr>';
                            $('#view_salereport').children('tbody').append(trow);
                            for (var j = 0; j < row.items.length; j++) {
                                var val = row.items[j];
                                var discount = (val.item_discount > 0) ? val.item_discount : val.item_discount_percentage;
                                var fixedDiscount = val.item_discount > 0;
                                var price = val.item_price;
                                var tax_value = 0;
                                var discountValue = 0;
                                var discountDisplay = '0';

                                if (val.tax_type === 'inclusive') {
                                    price = val.item_price / ((val.tax / 100) + 1);
                                }

                                var discountValue = 0;
                                var discountDisplay = '0';
                                var updatePrice = 0;

                                if (discount > 0) {
                                    if (!fixedDiscount) {
                                        discountValue = (price * discount / 100) * val.item_quantity;
                                        discountDisplay = discount + '% (' + discountValue.toFixed(money.digits) + ')';
                                    } else {
                                        discountValue = discount * val.item_quantity;
                                        discountDisplay = (money.code ? money.code + ' ' : '') + Number(discount).toFixed(money.digits) + ' (' + discountValue.toFixed(money.digits) + ')';
                                    }
                                    updatePrice = ((price * val.item_quantity) - discountValue).toFixed(money.digits);
                                } else {
                                    updatePrice = (price * val.item_quantity).toFixed(money.digits);
                                }

                                if (val.tax > 0) {
                                    tax_value = val.tax + '% (' + (updatePrice * (val.tax / 100)).toFixed(money.digits) + ')';
                                }

                                var lineitem = '<tr><td><tbody><tr style="border: 1px solid wheat;"><td class="export-item-name">' + val.item_name + '</td><td class="export-item-barcode-id text-center">' + $('<span>').text(val.item_sku == null ? '' : val.item_sku).html() + '</td><td class="export-item-price text-right">' + money.display(price) + '</td><td class="export-item-qty text-right">' + val.item_quantity + '</td><td class="export-item-discount-amount text-right">' + discountDisplay + '</td><td class="export-item-tax text-right">' + tax_value + '</td><td class="export-item-total text-right">' + money.display(val.total_amount) + '</td></tr></tbody></td></tr>';
                                $("#" + row._id + 'reportaction').children('tbody').append(lineitem);
                            }
                        }
                    } else {
                        var salesreportexportdata = [];
                        data = response.data.list;
                        $(data).each(function (key, val) {
                            var money = salesReportMoney(val);
                            var date = val.string_date;
                            var id = val.sales_id;
                            var customer = val.customer_name;
                            var phone = val.customer_phone;
                            var totalitems = val.number_of_items;
                            var extraDiscount = parseFloat(val.extra_discount) || 0;
                            
                            $(data[key].items).each(function (key, value) {
                                var name = value.item_name;
                                var sku = value.item_sku == null ? '' : value.item_sku;
                                var quantity = value.item_quantity;
                                var discount = (value.item_discount > 0) ? value.item_discount : value.item_discount_percentage;
                                var fixedDiscount = value.item_discount > 0;
                                var tax_value = 0;
                                var discountValue = 0;
                                var discountDisplay = '0';

                                var price = parseFloat(value.item_price) || 0;
                                if (value.tax_type === 'inclusive') {
                                    price = value.item_price / ((value.tax / 100) + 1);
                                }

                                var updatePrice = 0;

                                if (discount > 0) {
                                    if (!fixedDiscount) {
                                        discountValue = (price * discount / 100) * value.item_quantity;
                                        discountDisplay = discount + '% (' + discountValue.toFixed(money.digits) + ')';
                                    } else {
                                        discountValue = discount * value.item_quantity;
                                        discountDisplay = (money.code ? money.code + ' ' : '') + Number(discount).toFixed(money.digits) + ' (' + discountValue.toFixed(money.digits) + ')';
                                    }
                                    updatePrice = ((price * value.item_quantity) - discountValue).toFixed(money.digits);
                                } else {
                                    updatePrice = (price * value.item_quantity).toFixed(money.digits);
                                }

                                if (value.tax > 0) {
                                    tax_value = value.tax + '% (' + (updatePrice * (value.tax / 100)).toFixed(money.digits) + ')';
                                }
                                var total = value.total_amount;
                                var itemsTotal = parseFloat(val.items_total) || 0;
                                salesreportexportdata.push({SalesId: id, Date: date, CustomerName: customer, CustomerPhone: phone, NoOfItems: totalitems, ItemName: name, SKU: sku, ItemPrice: price.toFixed(money.digits), ItemQty: quantity, ItemDiscount: discountDisplay, ItemTax: tax_value, ItemTotal: Number(total).toFixed(money.digits), ExtraDiscount: extraDiscount.toFixed(money.digits), Total: itemsTotal.toFixed(money.digits), Currency: money.code});
                            });

                        });
                        PosnicPro.JSONToCSVConvertor(salesreportexportdata, 'sales-reports', true);
                        PosnicPro.instantreport.instantreportTable();
                        PosnicPro.salereport.salereportTable();
                    }
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            loader.find(".loadingSpinner:first").remove();
            var response;
            try {
                response = jQuery.parseJSON(xhr.responseText || '{}');
            } catch (e) {
                response = { type: 'error', message: PosnicPro.i18n.t('lang_request_failed', 'Request failed') };
            }
            PosnicPro.alert(response.type || 'error', response.message || 'Request failed');
        });
    },
    viewReportSaleExport: function (index) {
        var type = $(index).data('id');
        PosnicPro.salereport.salereportTable(type);
    },
    saleTableTabClick: function () {
        $('#change_sale_view').data('id', 'tableView');
        $(".hide-sale-details").prop('disabled', false);
        PosnicPro.salereport.salereportTable();
    },
    showDetails: function (id) {
        PosnicPro.sales.view.viewSale(id);
        $('.mobile_tooltip').tooltip('hide');
    }
};

PosnicPro.instantreport = {
    instantreportTable: function (type) {
        var branchId = $(".sale_branch_value").val().toString();
        if (branchId !== '') {
            var loader = $(".loader-instant-report");
            $("<div class='loadingSpinner'></div>").appendTo(loader);
            var daterange = $(".view_sale_report_daterange").val();
            var fields = daterange.split('-');
            var table = $('#view_instantreport');
            if (type === 'instantreportexport') {
                var per_page = table.data('total');
            } else {
                var current_page = table.data('current_page');
                var per_page = parseInt($('#view_instantreport_per_page  option:selected').text());
            }

            var data = {
                page: current_page,
                limit: per_page,
                starting_date: fields[0],
                ending_date: fields[1],
                branch: $(".sale_branch_value").val()
            };
            var params = {
                url: 'sales/instantSalesReports',
                data: Object.assign({}, data, { serving_period: $('#sales-report-period').val() || undefined })
            };
            PosnicPro.get(params, function (response) {
                loader.find(".loadingSpinner:first").remove();
                if (response.type === 'success') {
                    (response.data.total > 0) ? $('#instantreport_exportbtn').removeAttr('disabled') : $('#instantreport_exportbtn').attr('disabled', 'disabled');
                    if (type !== 'instantreportexport') {
                        table.data('total', response.data.total);
                        table.data('total_pages', response.data.total_pages);
                        table.data('current_page', response.data.current_page);
                        table.data('per_page', response.data.per_page);
                        PosnicPro.paging(response.data.total_pages, response.data.current_page);
                        table.children('tbody').text('');
                        $('#view_instantreport_total').text(response.data.total);
                        var rowTotal = response.data.total;
                        if (rowTotal === 0) {
                            $('.reportsale_instheader').hide();
                            let dateRange = daterange;
                PosnicPro.renderNoRecords('.reportinstance_norecord', 'No Records on ' + dateRange);
                            $('#reportinstance_img_hide,.reportinstance_norecord').show();

                        } else {
                            $('.reportinstance_norecord').empty();
                            $('#reportinstance_img_hide,.reportinstance_norecord').hide();
                            $('.reportsale_instheader').show();
                        }
                        var row_total = (table.data('current_page') - 1) * table.data('per_page') + 1;
                        $('#view_instantreport_page_total').text(row_total);
                        var page_totals = (table.data('current_page') - 1) * table.data('per_page');
                        $('#view_instantreport_page_perpage_total').text(page_totals + response.data.list.length);
                        for (var i = 0; i < response.data.list.length; i++) {
                            var row = response.data.list[i];
                            var money = salesReportMoney(row);
                            var row_no = (table.data('current_page') - 1) * table.data('per_page') + i + 1;
                            var trow = '<tr> <td scope="row">' + row_no + '</td><td class="text-nowrap"><a href="#/instantreport/' + row._id + '/details"><i data-toggle="tooltip" class="table_model_item mobile_tooltip" title="View Details" data-t-title="lang_view_details_2">' + row.sales_id + '</i></a></td> <td class="text-nowrap">' + PosnicPro.salereport.displaySaleDate(row.date) + '</td> <td>' + row.customer_name + '</td> <td>' + row.user_name + '</td> <td class="text-center">' + row.total_qty + '</td> <td class="text-right">' + money.display(row.total_amount) + '</td></tr>';
                            $('#view_instantreport').children('tbody').append(trow);
                        }
                    } else {
                        var receivingreportexportdata = [];
                        data = response.data.list;
                        $(data).each(function (key, val) {
                            var money = salesReportMoney(val);
                            var id = val.sales_id;
                            var date = val.date;
                            var customer = val.customer_name;
                            var user = val.user_name;
                            var qty = val.total_qty;
                            var amount = val.total_amount;
                            receivingreportexportdata.push({SalesId: id, Date: date, CustomerName: customer, UserName: user, TotalQty: qty, TotalAmount: Number(amount).toFixed(money.digits), Currency: money.code});
                        });

                        PosnicPro.JSONToCSVConvertor(receivingreportexportdata, 'instant-reports', true);
                        PosnicPro.instantreport.instantreportTable();
                        PosnicPro.salereport.salereportTable();
                    }
                } else {
                    loader.find(".loadingSpinner:first").remove();
                    PosnicPro.alert(response.type, response.message);
                }
            }, function (xhr) {
                var response = jQuery.parseJSON(xhr.responseText);
                PosnicPro.alert(response.type, response.message);
            });
        } else {
            $(".sale_branch_value").focus();
        }
    },
    instantreportExport: function (index) {
        var type = $(index).data('id');
        PosnicPro.instantreport.instantreportTable(type);
    },
    instantTableTabClick: function () {
        $('#change_sale_view').data('id', 'instantView');
        $(".hide-sale-details").prop('disabled', true);
        PosnicPro.instantreport.instantreportTable();
    },
    showModuleDetails: function (id) {
        $(".infobar-settings-sidebar-overlay").css({"background": "rgba(0,0,0,0.4)", "position": "fixed"});
        $("#infobar-settings-sidebar-instant-details").addClass("sidebarview");
        PosnicPro.record_id = id;
        PosnicPro.instantdetails.instantdetailsTable();
        $('.mobile_tooltip').tooltip('hide');
    },
    showDataTablePage: function () {
        hasher.setHash('salereport');
    }
};

PosnicPro.instantdetails = {

    instantdetailsTable: function () {
        PosnicPro.appendReportTableBody('returndetails', '#view_instantdetails');
        var table = $('#view_instantdetails');
        var current_page = table.data('current_page');
        var per_page = table.data('per_page');

        var data = {
            page: current_page,
            limit: per_page,
            instant_id: PosnicPro.record_id,
            branch: $(".sale_branch_value").val()
        };
        var params = {
            url: 'sales/instantSaleDetails',
            data: data
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                table.data('total', response.data.total);
                table.data('total_pages', response.data.total_pages);
                table.data('current_page', response.data.current_page);
                table.data('per_page', response.data.per_page);
                PosnicPro.paging(response.data.total_pages, response.data.current_page);
                table.children('tbody').text('');
                $('#view_instantdetails_total').text(response.data.total);
                var row_total = (table.data('current_page') - 1) * table.data('per_page') + 1;
                $('#view_instantdetails_page_total').text(row_total);
                var page_totals = (table.data('current_page') - 1) * table.data('per_page');
                $('#view_instantdetails_page_perpage_total').text(page_totals + response.data.list.length);
                var money = salesReportMoney(response.data);
                var tot = 0;
                var qty = 0;
                for (var i = 0; i < response.data.list.length; i++) {
                    var row = response.data.list[i];
                    tot += row.total_amount;
                    qty += row.item_quantity;
                    var row_no = (table.data('current_page') - 1) * table.data('per_page') + i + 1;
                    var trow = '<tr> <td scope="row">' + row_no + '</td> <td>' + row.name + '</td> <td class="export-date">' + row.item_quantity + '</td> <td class="text-right">' + money.display(row.total_amount) + '</td></tr>';
                    $('#view_instantdetails').children('tbody').append(trow);
                    $('.instant_view_name').html(row.sales_id);
                }


                $('.instantcurrency_symbol').text(money.code);
                $('.instant_details_totalsale').text(money.format(response.data.totalAmount ?? tot));
                $('.instant_details_noofsale').text(response.data.totalQuantity ?? qty);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    }
};



PosnicPro.salesummaryreport = {
    summaryreportTable: function () {
        var exportTable = $('#sales-summary-export').removeAttr('data-export-include');
        var exportRows = exportTable.children('tbody').empty();
        $('#sale-summary-line .sale-currency-note').remove();
        $('#sale-summary-line [id^="sale_summary_"]').empty();
        $('#sale-summary-line .display-currency').hide();
        var request = (exportTable.data('request') || 0) + 1;
        exportTable.data('request', request);
        var BranchId = $(".sale_branch_value").val().toString();
        if (BranchId !== '') {
            var loader = $(".loader-summary-report");
            $("<div class='loadingSpinner'></div>").appendTo(loader);
            var daterange = $(".view_sale_report_daterange").val();
            var fields = daterange.split('-');
            var data = {
                starting_date: fields[0],
                ending_date: fields[1],
                branch: $(".sale_branch_value").val()
            };
            var params = {
                url: 'sales/salesSummaryReports',
                data: Object.assign({}, data, { serving_period: $('#sales-report-period').val() || undefined })
            };
            PosnicPro.get(params, function (response) {
                loader.find(".loadingSpinner:first").remove();
                if (exportTable.data('request') !== request) return;
                if (response.type === 'success') {
                    var groups = response.data.currencyGroups || [response.data];
                    var tables = PosnicPro.local.get('table_options') === 'enable';
                    var fields = {
                        incltaxval: 'sales_include_tax', excltaxval: 'sales_exclude_tax',
                        netsale: 'net_sales', netsaletax: 'net_sales_tax',
                        discounts: 'discounts', profit: 'gross_profit', refund: 'refunds', companyprice: 'cogs'
                    };
                    var missingCurrency = '';
                    if (groups.some(function (group) { return !salesReportMoney(group).code; })) {
                        missingCurrency = PosnicPro.i18n.t('lang_currency_title', 'Currency') + ' · ' +
                            PosnicPro.i18n.t('lang_restaurant_not_recorded', 'Not recorded');
                        if (groups.length === 1) {
                            $('<p class="sale-currency-note">').text(missingCurrency).insertAfter(exportTable);
                        }
                    }
                    function exportValue(label, amount) {
                        var row = $('<tr>').appendTo(exportRows);
                        $('<td>').text(label).appendTo(row);
                        $('<td>').text(amount).appendTo(row);
                    }
                    function render(id, value, count) {
                        var target = $('#sale_summary_' + id).empty();
                        var card = target.closest('.card');
                        card.find('.display-currency').hide();
                        if (count) {
                            card.toggle(tables);
                            if (!tables) return;
                        }
                        var label = card.find('.kanban-tag h5').text().trim();
                        groups.forEach(function (group, index) {
                            var money = salesReportMoney(group);
                            var amount = (money.code ? money.code + ' ' : '') + money.format(value(group));
                            if (index && !target.children().last().is('small')) target.append('<br>');
                            $('<bdi>').text(amount).appendTo(target);
                            // Keep the sign numeric. A dash before a legacy amount resembles a loss.
                            var rowLabel = label;
                            if (!money.code) {
                                if (groups.length > 1) $('<small class="d-block">').text(missingCurrency).appendTo(target);
                                rowLabel += ' (' + missingCurrency + ')';
                            }
                            exportValue(rowLabel, amount);
                        });
                        if (count) {
                            var orders = card.find('h6 span[id]');
                            var total = groups.reduce(function (sum, group) { return sum + count(group); }, 0);
                            orders.text(total);
                            exportValue(label + ' ' + card.find('h6 lang').text().trim(), total);
                        }
                    }
                    Object.keys(fields).forEach(function (id) {
                        render(id, function (group) { return group[fields[id]]; });
                    });
                    ['dinein', 'takeaway'].forEach(function (type) {
                        function sum(group, field) {
                            return (group.order_type_summary || []).reduce(function (total, row) {
                                var takeaway = (row.dine_type || '').trim() === 'Take away';
                                return total + (takeaway === (type === 'takeaway') ? Number(row[field]) || 0 : 0);
                            }, 0);
                        }
                        render(type + '_total', function (group) { return sum(group, 'total_sales'); },
                            function (group) { return sum(group, 'sale_count'); });
                    });
                    exportTable.attr('data-export-include', '');
                } else {
                    PosnicPro.alert(response.type, response.message);
                }
            }, function (xhr) {
                var response = jQuery.parseJSON(xhr.responseText);
                PosnicPro.alert(response.type, response.message);
            });
        }
    },
    saleSummaryTabClick: function () {
        $('#change_sale_view').data('id', 'summaryView');
        $(".hide-sale-details").prop('disabled', true);
        PosnicPro.salesummaryreport.summaryreportTable();
    }
};



$(document).ready(function () {
  setTimeout(function () {
    var fullHash = window.location.hash;
    var hash = fullHash.replace(/^#\/?/, "");
    if (hash === "quickreport") {
      var loader = $(".loader-dailysale-report");
      loader.find(".loadingSpinner:first").remove();
      $("#view_sale_report_daterange")
        .data("daterangepicker")
        .setStartDate(moment().startOf("day"));
      $("#view_sale_report_daterange")
        .data("daterangepicker")
        .setEndDate(moment().endOf("day"));
      $("#view_sale_report_daterange span").html(
        '<span><lang class="lang_this_day">Today</lang></span>&nbsp;&nbsp;<span data-toggle="tooltip" data-placement="bottom" data-original-title="' +
          moment().startOf("day").format("YYYY/MM/DD h:mm A") +
          " - " +
          moment().endOf("day").format("YYYY/MM/DD h:mm A") +
          '"><i class="feather icon-help-circle setfeather_font"></i></span>'
      );
      $("#view_sale_report_daterange").val(
        moment().startOf("day").format("YYYY/MM/DD h:mm A") +
          " - " +
          moment().endOf("day").format("YYYY/MM/DD h:mm A")
      );

      PosnicPro.quickreport.salereportTable();
    }
  }, 3000);
});


PosnicPro.saleroot = {
    viewPage: function (index) {
        var type = $(index).data('id');
        if (type === 'tableView') {
            PosnicPro.salereport.salereportTable();
        } else if (type === 'instantView') {
            PosnicPro.instantreport.instantreportTable();
        } else if (type === 'summaryView') {
            PosnicPro.salesummaryreport.summaryreportTable();
        }
    }
};

$(document).ready(function () {
    var hash = window.location.hash.slice(1);
    if (hash === '/salereport') {
        var loader = $(".loader-sale-report,.loader-instant-report,.loader-summary-report");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.salereport.salereportTable();
    }
});
//table collapse
$(document).on("click", "#view_salereport tbody tr td .exploder", function () {
    $('.mobile_tooltip').tooltip('hide');
    $(this).children("span").toggleClass("feather icon-plus-circle feather icon-minus-circle");
    $(this).closest("tr").next("tr").toggleClass("hide");

    if ($(this).closest("tr").next("tr").hasClass("hide")) {
        $(this).closest("tr").next("tr").children("td").slideUp(100);
    } else {
        $(this).closest("tr").next("tr").children("td").slideDown(100);
    }
});
//end

$(document).on('change.servingPeriod', '.sale_branch_value', function () {
    // All reports share the branch initializer. Only refresh the visible sales report.
    if ($('#salereport_new').is(':visible')) PosnicPro.salereport.loadPeriods();
});
