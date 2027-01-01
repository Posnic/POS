PosnicPro.registerreport = {
    showModuleDetails: function (id) {
        $(".infobar-settings-sidebar-overlay").css({"background": "rgba(0,0,0,0.4)", "position": "fixed"});
        $("#infobar-settings-sidebar-register-details").addClass("sidebarview");
        PosnicPro.record_id = id;
        PosnicPro.registerreport.registerdetailsTable();
    },
    showDataTablePage: function () {
        // A sales selector may already be visible or still fading in when
        // history is opened. Viewing closed shifts never requires a new float.
        if (PosnicPro.sales) PosnicPro.sales.registerCheckId = (PosnicPro.sales.registerCheckId || 0) + 1;
        var selector = $('#salesRegisterModal');
        selector.off('shown.bs.modal.history').one('shown.bs.modal.history', function () {
            if (/^#\/registerreport(\/|$)/.test(window.location.hash)) selector.modal('hide');
        }).modal('hide');
        var loader = $(".loader-register-report");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.dashboard.datePicker();
        PosnicPro.HideSideBarModal();
        $(".vertical-menu li a").removeClass("active");
        $('.dropdown-item').removeClass('active');
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#registerreport_new').show();
        $('#v-pills-report-tab,#viewregisterreport_page').addClass('active');
        $('#v-pills-report').addClass('show active');
        if (PosnicPro.registerroot.loadedBranch !== PosnicPro.local.get('branch_id_set')) {
            PosnicPro.registerroot.registerLoad();
        } else if ($('a#register-tab-line').hasClass('active')) {
            PosnicPro.registerreport.registerTableTabClick();
        } else {
            PosnicPro.registerproductreport.registerProductTabClick();
        }
        if (PosnicPro.local.get('userplan') === 'free') {
            $('#register-line').css('filter', 'blur(2px)');
            $('#registerreport_exportbtn').attr('disabled', true).css({
                'pointer-events': 'none',
                'cursor': 'not-allowed',
                'opacity': '0.5'
            });
            $('#register_upgrade').show();
        } else {
            $('#register-line').css('filter', 'none');
            $('#registerreport_exportbtn').removeAttr('disabled').css({
                'pointer-events': 'auto',
                'cursor': 'pointer',
                'opacity': '1'
            });
            $('#register_upgrade').hide();
        }
    },
    historyCurrency: function (row) {
        return row.currencyCode || PosnicPro.i18n.t('lang_currency_not_recorded', 'Currency not recorded');
    },
    reportError: function (container, retry) {
        var notice = $('<div class="alert alert-danger register-report-error" role="alert"></div>');
        $('<span>').text(PosnicPro.i18n.t('lang_could_not_load_the_report', 'Could not load the report.')).appendTo(notice);
        $('<button type="button" class="btn btn-outline-danger btn-sm ml-2"></button>')
            .text(PosnicPro.i18n.t('lang_retry', 'Retry')).one('click', retry).appendTo(notice);
        notice.prependTo(container);
    },
    registerreportTable: function (type) {
        var report = PosnicPro.registerreport;
        var request = (report.listRequest || 0) + 1;
        report.listRequest = request;
        report.listReady = null;
        var branch = PosnicPro.local.get('branch_id_set');
        var loader = $('#registerreport_new .loader-register-report');
        var table = $('#view_registerreport');
        loader.find('.loadingSpinner,.register-report-error').remove();
        table.children('tbody').empty();
        $('#registerreport_new .reportregister_header,#reportregister_img_hide,#registerreport_new .reportregister_norecord').hide();
        $('#registerreport_exportbtn').prop('disabled', true);
        var registerId = $("#register_report_value").val() ? $("#register_report_value").val().toString() : '';
        if (registerId !== '') {
            var busy = $("<div class='loadingSpinner'></div>").appendTo(loader);
            PosnicPro.appendReportTableBody('registerreport');
            var daterange = $(".view_register_report_daterange").val();
            var $dateFilter = $('.view_registerreport_date_filter_value').empty();
            $('<span class="field-value-color"><lang class="lang_date_range">Date Range</lang></span>').appendTo($dateFilter);
            $dateFilter.append(document.createTextNode(' : ' + daterange)).addClass('date-filter-border').show();
            var fields = daterange.split('-');
            if (type === 'registerreportexport') {
                var per_page = table.data('total');
            } else {
                var current_page = table.data('current_page');
                var per_page = Number($('#view_registerreport_per_page').val()) || 5;
            }
            var registerDetail = $("#register_report_value").select2("data");
            var register_value = registerDetail[0].element.attributes['data-register-id'].value;
            var data = {
                page: current_page,
                limit: per_page,
                starting_date: fields[0],
                ending_date: fields[1],
                register: register_value
            };
            function current() {
                if (report.listRequest !== request) return false;
                return branch === PosnicPro.local.get('branch_id_set') &&
                    String($('#register_report_value').val() || '') === registerId &&
                    $('.view_register_report_daterange').val() === daterange;
            }
            function failed() {
                busy.remove();
                if (!current()) return;
                report.reportError(loader, function () {
                    if (current()) report.registerreportTable();
                });
            }
            var params = {
                timeout: 20000,
                url: 'registers/registerReportTable',
                data: data
            };
            PosnicPro.get(params, function (response) {
                busy.remove();
                if (!current()) return;
                if (response?.type === 'success' && Array.isArray(response.data?.list)) {
                    $('#registerreport_exportbtn').prop('disabled', !response.data.total || PosnicPro.local.get('userplan') === 'free');
                    if (type !== 'registerreportexport') {
                        table.data('total', response.data.total);
                        table.data('total_pages', response.data.total_pages);
                        table.data('current_page', response.data.current_page);
                        table.data('per_page', response.data.per_page);
                        PosnicPro.paging(response.data.total_pages, response.data.current_page);
                        table.children('tbody').text('');
                        $('#view_registerreport_total').text(response.data.total);
                        var rowTotal = response.data.total;
                        if (rowTotal === 0) {
                            $('.reportregister_header').hide();
                            $('.reportregister_norecord').empty().append('<div class="text-center text-dark"> <p><lang class="lang_no_records">No Records </lang></p></div>');
                            $('#reportregister_img_hide,.reportregister_norecord').show();
                        } else {
                            $('.reportregister_norecord').empty();
                            $('#reportregister_img_hide,.reportregister_norecord').hide();
                            $('.reportregister_header').show();
                        }
                        var row_total = response.data.list.length ? (table.data('current_page') - 1) * table.data('per_page') + 1 : 0;
                        $('#view_registerreport_page_total').text(row_total);
                        var page_totals = row_total ? row_total - 1 : 0;
                        $('#view_registerreport_page_perpage_total').text(page_totals + response.data.list.length);
                        for (var i = 0; i < response.data.list.length; i++) {
                            var row = response.data.list[i];
                            var row_no = (table.data('current_page') - 1) * table.data('per_page') + i + 1;
                            var openDate = PosnicPro.convertDate(row.open_date);
                            var closeDate = 'N/A';
                            if (row.close_date) {
                                closeDate = PosnicPro.convertDate(row.close_date);
                            }
                            // The report toolbar exports these cells. Never turn an absent count into zero.
                            var line = $('<tr>');
                            $('<td scope="row">').text(row_no).appendTo(line);
                            var details = $('<a>').attr('href', '#/registerreport/' + row.id + '/details')
                                .append($('<i class="table_model_item">').text(row.register_name));
                            var nameCell = $('<td>').append(details).appendTo(line);
                            if (!row.currencyCode) {
                                $('<small class="d-block text-muted">')
                                    .text(' (' + report.historyCurrency(row) + ')').appendTo(nameCell);
                            }
                            var prefix = row.currencyCode ? row.currencyCode + ' ' : '';
                            $('<td>').text(openDate).appendTo(line);
                            $('<td>').text(closeDate).appendTo(line);
                            var card = (row.tenders || []).find(function (item) { return item.method === 'card'; });
                            [row.opening_float, row.register_amount, row.counted_cash, row.difference, card?.expected]
                                .forEach(function (amount) {
                                    var cell = $('<td class="text-right text-nowrap">').appendTo(line);
                                    if (amount == null) cell.text('—');
                                    else cell.text(prefix + Number(amount).toFixed(row.digits ?? 2));
                                });
                            table.children('tbody').append(line);
                        }
                        report.listReady = current;
                    } else {
                        var registerreport = [];
                        data = response.data.list;
                        $(data).each(function (key, val) {
                            var name = val.register_name;
                            var openDate = PosnicPro.convertDate(val.open_date);
                            var closeDate = 'N/A';
                            if (val.close_date) {
                                closeDate = PosnicPro.convertDate(val.close_date);
                            }
                            var float = val.opening_float;
                            var amount = val.register_amount;
                            registerreport.push({RegisterName: name, OpenDate: openDate, CloseDate: closeDate, Currency: report.historyCurrency(val), FloatAmount: float, RegisterAmount: amount, CountedCash: val.counted_cash ?? '', CashDifference: val.difference ?? '', Card: (val.tenders || []).find(function (row) { return row.method === 'card'; })?.expected ?? ''});
                        });
                        PosnicPro.JSONToCSVConvertor(registerreport, 'register-reports', true);
                        PosnicPro.registerreport.registerreportTable();
                    }
                } else {
                    failed();
                }
            }, failed);
        } else {
            $("#register_report_value").focus();
        }
    },
    registerReportExport: function (index) {
        var type = $(index).data('id');
        PosnicPro.registerreport.registerreportTable(type);
    },
    registerdetailsTable: function (id) {
        var report = PosnicPro.registerreport;
        var request = (report.detailRequest || 0) + 1;
        report.detailRequest = request;
        var branch = PosnicPro.local.get('branch_id_set');
        var sidebar = $('#infobar-settings-sidebar-register-details');
        sidebar.find('.register_view_name').empty();
        var pane = sidebar.find('.loader-register');
        pane.children('.register-report-error,.loadingSpinner').remove();
        var body = pane.find('.slider-modal-body').prop('hidden', true);
        var busy = $('<div class="loadingSpinner"></div>').prependTo(pane);
        function failed() {
            busy.remove();
            if (!current()) return;
            report.reportError(pane, function () {
                if (current()) report.registerdetailsTable();
            });
        }
        var print = $('#register_summary_print').prop('hidden', true).prop('disabled', true).off('click.summary');
        function current() {
            return report.detailRequest === request && data.id === PosnicPro.record_id &&
                branch === PosnicPro.local.get('branch_id_set');
        }
        PosnicPro.appendReportTableBody('registerdetails');
        var table = $('#view_registerdetails');
        var current_page = table.data('current_page');
        var per_page = table.data('per_page');
        var data = {
            page: current_page,
            limit: per_page,
            id: PosnicPro.record_id
        };
        var params = {
            timeout: 20000,
            url: 'registers/registerSaleDetails',
            data: data
        };
        PosnicPro.get(params, function (response) {
            busy.remove();
            if (!current()) return;
            if (response?.type === 'success' && response.data?.details && Array.isArray(response.data.list)) {
                body.prop('hidden', false);
                table.data('total', response.data.total);
                table.data('total_pages', response.data.total_pages);
                table.data('current_page', response.data.current_page);
                table.data('per_page', response.data.per_page);
                PosnicPro.paging(response.data.total_pages, response.data.current_page);
                table.children('tbody').text('');
                $('#view_registerdetails_total,.register_details_noofsale').text(response.data.total);
                var count = response.data.list.length;
                var offset = count ? (response.data.current_page - 1) * response.data.per_page : 0;
                $('#view_registerdetails_page_total').text(count ? offset + 1 : 0);
                $('#view_registerdetails_page_perpage_total').text(offset + count);
                var currency = PosnicPro.registerreport.historyCurrency(response.data.details) + ' ';
                $('.register_view_user').text(response.data.details.current_user);
                $('.register_view_name').text(response.data.details.register_name);
                $('.register_view_branch').text(response.data.details.branch_name);
                $('.register_view_opening').text(response.data.details.register_opendate);
                $('.register_view_closing').text(response.data.details.register_closedate);
                $('.register_view_status').text(response.data.details.register_status);
                $('.view_register_reason').text(response.data.details.closing_reason || '—');
                $('#register_payment_mode').children('tbody').text('');

                // Build Payment Tally dynamically
                $('#view_payment_tally_tbody').empty();
                var summary = response.data.reconciliation;
                if (summary && response.data.details.register_status === 'Closed') {
                    print.prop('hidden', false).prop('disabled', false).on('click.summary', function () {
                        if (!current() || print.prop('disabled') || !$('#infobar-settings-sidebar-register-details').hasClass('sidebarview')) return;
                        print.prop('disabled', true);
                        PosnicPro.registers.printRegisterscreen(data.id, function () {
                            if (!current() || !$('#infobar-settings-sidebar-register-details').hasClass('sidebarview')) return false;
                            print.prop('disabled', false);
                            return true;
                        });
                    });
                }
                var digits = summary ? summary.digits : 2;
                if (summary) {
                    summary.rows.forEach(function (row) {
                        var tr = $('<tr>');
                        $('<td class="px-1">').text(row.method).appendTo(tr);
                        [row.expected, row.counted, row.difference].forEach(function (value) {
                            $('<td class="px-1 text-nowrap">').text(value == null ? '—' : currency + value.toFixed(digits)).appendTo(tr);
                        });
                        $('#view_payment_tally_tbody').append(tr);
                    });
                }
                $('#view_registerdetails').children('tbody').text('');
                for (var i = 0; i < response.data.list.length; i++) {
                    var row = response.data.list[i];
                    var line = $('<tr>');
                    $('<td scope="row">').text(offset + i + 1).appendTo(line);
                    $('<td class="text-break">').text(row.sale_id).appendTo(line);
                    $('<td>').text(row.date).appendTo(line);
                    $('<td>').text(row.register_paymentmode).appendTo(line);
                    $('<td class="text-right text-nowrap">').text(currency + row.register_return_total.toFixed(digits)).appendTo(line);
                    $('<td class="text-right text-nowrap">').text(currency + row.register_amount.toFixed(digits)).appendTo(line);
                    table.children('tbody').append(line);
                }
            } else {
                failed();
            }
        }, failed);
    },
    registerTableTabClick: function () {
        $('#change_register_view').data('id', 'tableView');
        PosnicPro.registerreport.registerreportTable();
    }
};

PosnicPro.registerproductreport = {
    registerproductreportTable: function (type) {
        var report = PosnicPro.registerproductreport;
        var request = {};
        report.pending = request;
        var branch = PosnicPro.local.get('branch_id_set');
        var loader = $('#registerreport_new .loader-table-register');
        loader.find('.loadingSpinner,.register-report-error').remove();
        var registerId = $("#register_report_value").val() ? $("#register_report_value").val().toString() : '';
        if (registerId !== '') {
            var daterange = $(".view_register_report_daterange").val();
            var fields = daterange.split('-');
            var registerDetail = $("#register_report_value").select2("data");
            var register_value = registerDetail[0].element.attributes['data-register-id'].value;
            var data = {
                starting_date: fields[0],
                ending_date: fields[1],
                register: register_value
            };
            var params = {
                url: 'registers/getRegisterReportDetails',
                data: data
            };
            var busy = $("<div class='loadingSpinner'></div>").appendTo(loader);
            function current() {
                return report.pending === request && PosnicPro.local.get('branch_id_set') === branch &&
                    String($('#register_report_value').val() || '') === registerId &&
                    $('.view_register_report_daterange').val() === daterange;
            }
            function failed(xhr) {
                busy.remove();
                if (!current()) return;
                loader.show().find('.clear_register_text,.clear_register_value').text('—');
                if (xhr?.responseJSON?.data?.code === 'REGISTER_CURRENCY_CONFLICT') {
                    $('#no_ecords_img').hide();
                    $('<div class="alert alert-warning register-report-error" role="alert">')
                        .text(PosnicPro.i18n.t('lang_register_currency_conflict',
                            'These shifts have different or missing currency details. View individual shifts or select a shorter date range.'))
                        .prependTo(loader);
                    return;
                }
                PosnicPro.registerreport.reportError(loader, function () {
                    if (current()) report.registerproductreportTable(type);
                });
            }
            PosnicPro.get(params, function (response) {
                busy.remove();
                if (!current()) return;
                if (response?.type === 'success' && response.data) {
                    const historyCode = PosnicPro.registerreport.historyCurrency(response.data.common_details || {});
                    const currency = $('<span>').text(historyCode).html();
                    $('.clear_register_text').html('');
                    $('.clear_register_value').html(currency + '&nbsp;<span class="number">0.00</span>');
                    const commonData = response.data.common_details;
                    if (!commonData || !Object.keys(commonData).length) {
                        $('.register_details').hide();
                        $('#no_ecords_img').show();
                        return;
                    } else {
                        $('#no_ecords_img').hide();
                        $('.register_details').show();
                    }
                    let opening = parseFloat(commonData.opening_float);
                    let branch_name = commonData.branch_name;
                    let register_name = commonData.register_name;
                    let opendate = commonData.starting_date;
                    let closedate = commonData.close_date;
                    $("#register_report_branch").html(branch_name);
                    $("#register_report_register").html(register_name);
                    $("#register_report_opendate").html(opendate ? opendate.toLocaleUpperCase() : '');
                    $("#register_report_closedate").html(closedate ? closedate.toLocaleUpperCase() : '');
                    $("#register_report_opening").html(currency + '&nbsp;<span class="number">' + opening + '</span>');
                    var cashData = response.data.cash_details;
                    var cashin = 0;
                    var cashout = 0;
                    for (var i = 0; i < cashData.length; i++) {
                        cashin += cashData[i].cashin_amount;
                        cashout += cashData[i].cashout_amount;
                        $("#register_report_cashin").html(currency + '&nbsp;<span class="number">' + cashData[i].cashin_amount + '</span>');
                        $("#register_report_cashout").html(currency + '&nbsp;<span class="number">' + cashData[i].cashout_amount + '</span>');
                    }
                    var saleData = response.data.sale_details;
                    // Keep tender arithmetic in the saved currency's minor units for both screen and CSV.
                    const scale = 10 ** (commonData.digits ?? 2);
                    const units = value => Math.round(Number(value) * scale);
                    let refundUnits = 0;
                    let count = 0;
                    let totalUnits = 0;
                    let pendingUnits = 0;
                    let cash = 0;
                    let card = 0;
                    let cheque = 0;
                    for (var j = 0; j < saleData.length; j++) {
                        refundUnits += units(saleData[j].return_total || 0);
                        count += saleData[j].count || 0;
                        totalUnits += units(saleData[j].sale_total);
                        if (saleData[j].payment_mode === 'Cash') {
                            cash = saleData[j].sale_total;
                            $("#register_report_cash").html(currency + '&nbsp;<span class="number">' + saleData[j].sale_total + '</span>');
                        } else if (saleData[j].payment_mode === 'Cheque') {
                            cheque = saleData[j].sale_total;
                            $("#register_report_cheque").html(currency + '&nbsp;<span class="number">' + saleData[j].sale_total + '</span>');
                        } else if (saleData[j].payment_mode === 'CreditCard') {
                            card = saleData[j].sale_total;
                            $("#register_report_card").html(currency + '&nbsp;<span class="number">' + saleData[j].sale_total + '</span>');
                        }
                        if (saleData[j].payment_mode === 'Pending') {
                            pendingUnits += units(saleData[j].sale_total);
                        }

                    }
                    if (commonData.refunds != null) refundUnits = units(commonData.refunds);
                    count = commonData.transactions ?? count;
                    const refund = refundUnits / scale;
                    const total = (totalUnits - units(commonData.collections || 0)) / scale;
                    const netUnits = totalUnits - pendingUnits;
                    const paymentReceived = (netUnits + refundUnits) / scale;
                    const netsale = netUnits / scale;
                    let expectedval_data = commonData.expected_cash;
                    let counted_amount = commonData.counted_amount;
                    let difference = commonData.difference;
                    $("#register_report_expected").html(currency + '&nbsp;<span class="number">' + expectedval_data + '</span>');
                    $("#register_report_actual").html(counted_amount == null ? "—" : currency + '&nbsp;<span class="number">' + counted_amount + '</span>');
                    $("#register_report_difference").text(difference == null ? "—" : historyCode + " " + difference.toFixed(commonData.digits));
                    $("#register_report_transaction").html(count);
                    $("#register_report_totalamount").html(currency + '&nbsp;<span class="number">' + total + '</span>');
                    $("#register_report_recived").html(currency + '&nbsp;<span class="number">' + paymentReceived + '</span>');
                    $("#register_report_refunds").html(currency + '&nbsp;<span class="number">' + refund + '</span>');

                    $("#register_report_netsale").html(currency + '&nbsp;<span class="number">' + netsale + '</span>');
                    $('.register_details span.number').number(true, commonData.digits ?? 2);

                    if (type === 'CSV') {
                        let csv = [];
                        csv.push({
                            "branchName": branch_name,
                            "registerName": register_name,
                            "openDate": opendate,
                            "closeDate": closedate,
                            "currency": historyCode,
                            "startingAmount": opening,
                            "cashIn": cashin,
                            "cashOut": cashout,
                            "expectedAmount": expectedval_data,
                            "actualAmount": counted_amount ?? "",
                            "difference": difference ?? "",
                            "cash": cash,
                            "cheque": cheque,
                            "card": card,
                            "no.of.transaction": count,
                            "totalSale": total,
                            "paymentReceived": paymentReceived,
                            "refund": refund,
                            "netSale": netsale
                        });
                        PosnicPro.JSONToCSVConvertor(csv, 'CSV', true);
                    }

                } else {
                    failed();
                }
            }, failed);
        }
    },
    registerProductTabClick: function () {
        $('#change_register_view').data('id', 'productView');
    },
    registerReportCsv: function () {
        PosnicPro.registerproductreport.registerproductreportTable("CSV");
    },
    registerReportPdf: function () {
        var registerId = $("#register_report_value").val() ? $("#register_report_value").val().toString() : '';
        if (registerId !== '') {
            var daterange = $(".view_register_report_daterange").val();
            var fields = daterange.split('-');
            var registerDetail = $("#register_report_value").select2("data");
            var register_value = registerDetail[0].element.attributes['data-register-id'].value;
            window.open(API_URL + 'registers/getRegisterReportPdfDetails?starting_date=' + fields[0] + '&ending_date=' + fields[1] + '&register=' + register_value, "_blank");
            hasher.setHash('registerreport');
        }
    }
};

PosnicPro.registerroot = {
    viewPage: function (index) {
        var type = $(index).data('id');
        if (type === 'tableView') {
            PosnicPro.registerreport.registerreportTable();
        } else {
            PosnicPro.registerproductreport.registerproductreportTable();
        }
    },
    registerLoad: function () {
        var root = PosnicPro.registerroot;
        var branch = PosnicPro.local.get('branch_id_set');
        var request = {};
        root.loading = request;
        var picker = $('#register_report_value');
        var label = PosnicPro.i18n.t('lang_select_register', 'Select Register');
        picker.attr('aria-label', label).attr('data-placeholder', label);
        picker.closest('.lf-report-dialog').find('label[for="register_report_value"]').text(label);
        var loader = $('#registerreport_new .loader-register-report');
        root.loadedBranch = null;
        PosnicPro.registerproductreport.pending = null;
        PosnicPro.registerreport.listReady = null;
        PosnicPro.registerreport.listRequest = (PosnicPro.registerreport.listRequest || 0) + 1;
        // Select2 remembers a prevented Escape until the next input. Start
        // each search cleanly, including paste and touch without keydown.
        picker.off('select2:closing.registerReport').on('select2:closing.registerReport', function () {
            picker.data('select2')?.selection?.$selection?.off('focus.registerReport');
        });
        picker.off('select2:open.registerReport').on('select2:open.registerReport', function () {
            var instance = picker.data('select2');
            var dropdown = instance?.dropdown;
            if (dropdown?._keyUpPrevented) dropdown._keyUpPrevented = false;
            // Select2 focuses the selection again on a timer after close.
            // Escape then Enter can reopen the search before that timer runs.
            function focusSearch() {
                if (instance?.isOpen()) dropdown?.$search?.[0]?.focus();
            }
            instance?.selection?.$selection?.off('focus.registerReport').on('focus.registerReport', focusSearch);
            focusSearch();
        });
        picker.empty().trigger('change.select2');
        loader.find('.loadingSpinner,.register-report-error').remove();
        $('#view_registerreport tbody').empty();
        $('#registerreport_new .reportregister_header,#reportregister_img_hide,#registerreport_new .reportregister_norecord,#registerreport_new .register_details').hide();
        $('#registerreport_exportbtn').prop('disabled', true);
        var busy = $("<div class='loadingSpinner'></div>").appendTo(loader);
        function current() {
            return request === root.loading && branch === PosnicPro.local.get('branch_id_set');
        }
        function failed() {
            busy.remove();
            if (!current()) return;
            PosnicPro.registerreport.reportError(loader, root.registerLoad);
        }
        if (!branch) return failed();
        PosnicPro.get({ url: 'users/getUserRegisterList', data: { branch: branch } }, function (response) {
            busy.remove();
            if (!current()) return;
            if (response?.type !== 'success' || !Array.isArray(response.data)) return failed();
            root.loadedBranch = branch;
            // Opening and resuming a shift store the physical till in register_id.
            // Only options returned for this branch may become selected.
            var preferred = PosnicPro.local.get('register_id') || PosnicPro.local.get('RegisterId');
            response.data.forEach(function (value) {
                if (!value?.register_id) return;
                var option = new Option(value.register_name, value.register_id, false, String(value.register_id) === String(preferred));
                option.dataset.registerName = value.register_name;
                option.dataset.registerId = value.register_id;
                picker.append(option);
            });
            picker.trigger('change.select2');
            if (!picker.val()) {
                $('#reportregister_img_hide').show();
                $('#registerreport_new .reportregister_norecord').text(PosnicPro.i18n.t('lang_no_records', 'No Records')).show();
                return;
            }
            PosnicPro.registerreport.registerreportTable();
            if ($('#registerreport_new .loader-table-register').length) PosnicPro.registerproductreport.registerproductreportTable();
        }, failed);
    }
};

PosnicPro.registerdetails = {
    registerdetailsTable: function () {
        PosnicPro.registerreport.registerdetailsTable();
    }
};

$(document).ready(function () {
    if (PosnicPro.local.get('branch_id_set')) PosnicPro.registerroot.registerLoad();
});
