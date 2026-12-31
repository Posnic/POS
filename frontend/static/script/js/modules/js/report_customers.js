PosnicPro.customerreport = {
    showDataTablePage: function () {
        var loader = $(".loader-customer-report");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.dashboard.datePicker();
        PosnicPro.listFilter.reportPersonPicker('customer', function (field, select) {
            PosnicPro.listFilter.entityPicker(field, 'customers', select);
        });
        PosnicPro.customerroot.branchActions();
        PosnicPro.HideSideBarModal();
        $(".vertical-layout").removeClass("toggle-menu");
        $(".vertical-menu li a").removeClass("active");
        $('.dropdown-item,#v-pills-customer').removeClass('active');
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#customerreport_new').show();
        $('#v-pills-report-tab,#viewcustomerreport_page').addClass('active');
        $('#v-pills-report').addClass('show active');
        if ($('a#customer-tab-line').hasClass('active')) {
            PosnicPro.customerreport.customerTableTabClick();
        } else {
            PosnicPro.customeroutstandingreport.customeroutstandingTableTabClick();
        }
        if (PosnicPro.local.get('userplan') === 'free') {
            $('#customer-line, #customer-graph-line, #customer-outstanding-line').css('filter', 'blur(2px)');
            $('#customerreport_exportbtn, #customeroutstandingreport_exportbtn').attr('disabled', true).css({
                'pointer-events': 'none',
                'cursor': 'not-allowed',
                'opacity': '0.5'
            });
            $('#customer_upgrade').show();
        } else {
            $('#customer-line, #customer-graph-line, #customer-outstanding-line').css('filter', 'none');
            $('#customerreport_exportbtn, #customeroutstandingreport_exportbtn').removeAttr('disabled').css({
                'pointer-events': 'auto',
                'cursor': 'pointer',
                'opacity': '1'
            });
            $('#customer_upgrade').hide();
        }
    },
    customerreportTable: function (type) {
        $('#customerreport_daterange').removeClass('flatpickr-disabled').find('.report-period').triggerHandler('reportPeriodChanged');
        const branchId = ($('.customer_branch_value').val() || []).toString();
        const table = $('#view_customerreport');
        const read = {};
        table.data('detailsRead',read);
        const buttons = $('#customerreport_new .report-export-bar button');
        buttons.filter(':enabled').attr('data-details-wait','1').prop('disabled',true);
        table.children('tbody').empty();
        $('.reportcustomer_header,.reportcustomer_norecord,#reportcustomer_img_hide').hide();
        $('.loader-customer-report .details-spinner').remove();
        if (branchId !== '') {
            var loader = $(".loader-customer-report");
            const spinner = $("<div class='loadingSpinner details-spinner'></div>").appendTo(loader);
            function current() {
                spinner.remove();
                return table.data('detailsRead') === read && branchId === ($('.customer_branch_value').val() || []).toString();
            }
            PosnicPro.appendReportTableBody('customerreport');
            var daterange = $(".view_customer_report_daterange").val();
            var fields = daterange.split('-');


            if (type === 'customerreportexport') {
                var per_page = table.data('total');
            } else {
                var current_page = table.data('current_page');
                var per_page = parseInt($('#view_customerreport_per_page  option:selected').text());
            }

            var dataValue = {
                page: current_page,
                limit: per_page,
                starting_date: fields[0],
                ending_date: fields[1],
                outlets: branchId
            };
            let customer_id = ($(".customers_input_id").val() !== '') ? $(".customers_input_id").val() : '';
            var field_input = {
                field_input: customer_id
            };
            if ($(".customers_input_id").val() !== '') {
                dataValue = Object.assign(dataValue, field_input);
            }
            var params = {
                url: 'sales/customerSalesReportTable',
                data: dataValue
            };
            PosnicPro.get(params, function (response) {
                if (!current()) return;
                if (response.type === 'success') {
                    if (response.data.total > 0 && PosnicPro.local.get('userplan') !== 'free') {
                        buttons.filter('[data-details-wait]').removeAttr('data-details-wait').prop('disabled',false);
                    }
                    (response.data.total > 0) ? $('#customerreport_exportbtn').removeAttr('disabled') : $('#customerreport_exportbtn').attr('disabled', 'disabled');
                    if (type !== 'customerreportexport') {
                        read.query = Object.assign({},dataValue);
                        read.period = daterange;
                        read.branch = PosnicPro.local.get('branch_id_set');
                        table.data('total', response.data.total);
                        table.data('total_pages', response.data.total_pages);
                        table.data('current_page', response.data.current_page);
                        table.data('per_page', response.data.per_page);
                        PosnicPro.paging(response.data.total_pages, response.data.current_page);
                        table.children('tbody').text('');
                        $('#view_customerreport_total').text(response.data.total);
                        var rowTotal = response.data.total;
                        if (rowTotal === 0) {
                            $('.reportcustomer_header').hide();
                            let dateRange = daterange;
                PosnicPro.renderNoRecords('.reportcustomer_norecord', 'No Records on ' + dateRange);
                            $('#reportcustomer_img_hide,.reportcustomer_norecord').show();

                        } else {
                            $('.reportcustomer_norecord').empty();
                            $('#reportcustomer_img_hide,.reportcustomer_norecord').hide();
                            $('.reportcustomer_header').show();
                        }

                        var row_total = (table.data('current_page') - 1) * table.data('per_page') + 1;
                        $('#view_customerreport_page_total').text(row_total);
                        var page_totals = (table.data('current_page') - 1) * table.data('per_page');
                        $('#view_customerreport_page_perpage_total').text(page_totals + response.data.list.length);
                        const unit = response.data.unit;
                        const currency = unit ? unit.currencySymbol || unit.currencyCode : PosnicPro.local.get('currencySign');
                        for (var i = 0; i < response.data.list.length; i++) {
                            var row = response.data.list[i];
                            var row_no = (table.data('current_page') - 1) * table.data('per_page') + i + 1;

                            // Compute net average purchase using
                            // (total purchase - return amount) / no. of purchase
                            var netSalesAmount = row.sales_payment - row.refund_payment;
                            var avgPurchase = row.sales_count > 0 ? netSalesAmount / row.sales_count : 0;

                            var trow = '<tr> <td scope="row">' + row_no + '</td> <td>' + row.customer_name + '</td> <td>' + row.customer_phone + '</td> <td class="text-center">' + row.sales_count + '</td> <td class="text-right">-' + currency + '&nbsp;<span class="number">' + row.refund_payment + '</span></td> <td class="text-right">' + currency + '&nbsp;<span class="number">' + avgPurchase + '</span></td> <td class="text-right">' + currency + '&nbsp;<span class="number">' + row.sales_payment + '</span></td></tr>';

                            $('#view_customerreport').children('tbody').append(trow);
                            table.find('span.number').number(true, unit ? unit.currencyDigits : 2);
                        }
                    } else {
                        var customerreport = [];
                        data = response.data.list;
                        $(data).each(function (key, val) {
                            var name = val.customer_name;
                            var phone = val.customer_phone;
                            var totalitems = val.sales_count;
                            var total = val.sales_payment;
                            var returnAmount = val.refund_payment;

                            // Match on-screen Avg.Purchase formula:
                            // (total purchase - return) / no. of purchase
                            var netSalesAmount = total - returnAmount;
                            var averageSale = totalitems > 0 ? netSalesAmount / totalitems : 0;

                            customerreport.push({CustomerName: name, CustomerPhone: phone, NoofPurchase: totalitems, return: returnAmount, AvgPurchase: averageSale, TotalPurchase: total});
                        });
                        PosnicPro.JSONToCSVConvertor(customerreport, 'customer-reports', true);
                        PosnicPro.customerreport.customerreportTable();
                    }
                } else {
                    PosnicPro.alert(response.type, response.message);
                }
            }, function (xhr) {
                if (!current()) return;
                PosnicPro.alert('error',xhr.responseJSON?.message || PosnicPro.i18n.t('lang_error','Error'));
            });
        } else {
            $(".customer_branch_value").focus();
        }
    },
    customerReportExport: function (index) {
        var type = $(index).data('id');
        PosnicPro.customerreport.customerreportTable(type);
    },
    customerTableTabClick: function () {
        $('#view_customeroutstandingreport').removeData('outstandingRead');
        $('#customerreport_new .report-export-bar button[data-dues-wait]').prop('disabled',false).removeAttr('data-dues-wait');
        $('#change_customer_view').data('id', 'tableView');
        PosnicPro.customerreport.customerreportTable();
    },
    showDetails: function (id) {
        var loader = $(".loader-view-customer");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.showViewModal('customers');
        PosnicPro.customers.viewCustomer(id);
        $('.mobile_tooltip').tooltip('hide');
    }
};


PosnicPro.customeroutstandingreport = {
    showDataTablePage: function () {
        var loader = $(".loader-customer-report");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.dashboard.datePicker();
        PosnicPro.listFilter.reportPersonPicker('customer', function (field, select) {
            PosnicPro.listFilter.entityPicker(field, 'customers', select);
        });
        PosnicPro.customerroot.branchActions();
        PosnicPro.HideSideBarModal();
        $(".vertical-layout").removeClass("toggle-menu");
        $(".vertical-menu li a").removeClass("active");
        $('.dropdown-item').removeClass('active');
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#customerreport_new').show();
        $('#v-pills-report-tab,#viewcustomeroutstandingreport_page').addClass('active');
        $('#v-pills-report').addClass('show active');
        if ($('a#customer-tab-line').hasClass('active')) {
            PosnicPro.customerreport.customerTableTabClick();
        } else {
            PosnicPro.customeroutstandingreport.customeroutstandingTableTabClick();
        }
        if (PosnicPro.local.get('userplan') === 'free') {
            $('#customer-outstanding-line').css('filter', 'blur(2px)');
            $('#customeroutstandingreport_exportbtn').attr('disabled', true).css({
                'pointer-events': 'none',
                'cursor': 'not-allowed',
                'opacity': '0.5'
            });
            $('#customer_upgrade').show();
        } else {
            $('#customer-outstanding-line').css('filter', 'none');
            $('#customeroutstandingreport_exportbtn').removeAttr('disabled').css({
                'pointer-events': 'auto',
                'cursor': 'pointer',
                'opacity': '1'
            });
            $('#customer_upgrade').hide();
        }
    },
    // Only a direct round trip from this list owns the return focus.
    rememberBuyer: function (event) {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.isDefaultPrevented()) return;
        const href = this.getAttribute('href');
        const origin = hasher.getHash();
        const scope = PosnicPro.local.get('branch_id_set');
        const outlets = ($('.customer_branch_value').val() || []).toString();
        hasher.changed.addOnce(function (detail) {
            if ('#/' + detail !== href) return;
            hasher.changed.addOnce(function (target) {
                if (target === origin && scope === PosnicPro.local.get('branch_id_set')) {
                    $('#view_customeroutstandingreport').data('buyerReturn', {href, outlets, scope});
                }
            }, null, 1);
        });
    },
    customeroutstandingreportTable: function (type) {
        $('#customerreport_daterange').addClass('flatpickr-disabled').find('.report-period').triggerHandler('reportPeriodChanged');
        var branchId = ($(".customer_branch_value").val() || []).toString();
        const table = $('#view_customeroutstandingreport');
        const buyer = table.data('buyerReturn');
        table.removeData('buyerReturn');
        const read = {};
        const exporting = type === 'customeroutstandingreportexport';
        const balances = $('.customer_outstanding_salepending,.customer_outstanding_overalldue');
        table.data('outstandingRead', read);
        const buttons = $('#customerreport_new .report-export-bar button');
        buttons.filter(':enabled').attr('data-dues-wait','1').prop('disabled',true);
        $('#customeroutstandingreport_exportbtn').prop('disabled',true);
        if (!exporting) {
            balances.text('—');
            table.children('tbody').empty();
            $('.reportcustomeroutstanding_header,.reportcustomeroutstanding_norecord,#reportcustomeroutstanding_img_hide').hide();
        }
        $('.loader-customer-report .outstanding-spinner').remove();
        if (branchId !== '') {
            var loader = $(".loader-customer-report");
            const spinner = $("<div class='loadingSpinner outstanding-spinner'></div>").appendTo(loader);
            function current() {
                spinner.remove();
                return table.data('outstandingRead') === read &&
                    branchId === ($('.customer_branch_value').val() || []).toString();
            }
            PosnicPro.appendReportTableBody('transactionreport', '#view_customeroutstandingreport');
            var daterange = $(".view_customer_report_daterange").val();
            var fields = daterange.split('-');


            if (type === 'customeroutstandingreportexport') {
                var per_page = table.data('total');
            } else {
                var current_page = table.data('current_page');
                var per_page = parseInt($('#view_customeroutstandingreport_per_page  option:selected').text());
            }

            var dataValue = {
                page: current_page,
                limit: per_page,
                starting_date: fields[0],
                ending_date: fields[1],
                outlets: branchId
            };
            let customer_id = ($(".customers_input_id").val() !== '') ? $(".customers_input_id").val() : '';
            var field_input = {
                field_input: customer_id
            };
            if ($(".customers_input_id").val() !== '') {
                dataValue = Object.assign(dataValue, field_input);
            }
            var params = {
                url: 'customers/customerOutstandingReportTable',
                data: dataValue
            };
            PosnicPro.get(params, function (response) {
                if (!current()) return;
                if (response.type === 'success') {
                    if (response.data.total > 0 && PosnicPro.local.get('userplan') !== 'free') {
                        buttons.filter('[data-dues-wait]').prop('disabled',false).removeAttr('data-dues-wait');
                    }
                    (response.data.total > 0) ? $('#customeroutstandingreport_exportbtn').removeAttr('disabled') : $('#customeroutstandingreport_exportbtn').attr('disabled', 'disabled');
                    if (type !== 'customeroutstandingreportexport') {
                        read.query = Object.assign({},dataValue);
                        read.branch = PosnicPro.local.get('branch_id_set');
                        table.data('total', response.data.total);
                        table.data('total_pages', response.data.total_pages);
                        table.data('current_page', response.data.current_page);
                        table.data('per_page', response.data.per_page);
                        PosnicPro.paging(response.data.total_pages, response.data.current_page);
                        table.children('tbody').text('');
                        $('#view_customeroutstandingreport_total').text(response.data.total);
                        var rowTotal = response.data.total;
                        if (rowTotal === 0) {
                            $('.reportcustomeroutstanding_header').hide();
                            let dateRange = daterange;
                PosnicPro.renderNoRecords('.reportcustomeroutstanding_norecord', 'No Records on ' + dateRange);
                            $('#reportcustomeroutstanding_img_hide,.reportcustomeroutstanding_norecord').show();

                        } else {
                            $('.reportcustomeroutstanding_norecord').empty();
                            $('#reportcustomeroutstanding_img_hide,.reportcustomeroutstanding_norecord').hide();
                            $('.reportcustomeroutstanding_header').show();
                        }

                        var row_total = (table.data('current_page') - 1) * table.data('per_page') + 1;
                        $('#view_customeroutstandingreport_page_total').text(row_total);
                        var page_totals = (table.data('current_page') - 1) * table.data('per_page');
                        $('#view_customeroutstandingreport_page_perpage_total').text(page_totals + response.data.list.length);
                        const unit = response.data.unit;
                        const digits = unit ? unit.currencyDigits : 2;
                        const currency = unit ? unit.currencySymbol || unit.currencyCode : PosnicPro.local.get('currencySign');
                        balances.prev('.display-currency').text(currency);
                        const checkCurrency = PosnicPro.i18n.t('lang_check_debt_currency', 'Check currency');
                        const signed = value => Number.isFinite(value) ? (-value).toFixed(digits) : value === null ? checkCurrency : '—';
                        // A page subtotal is not the full balance on an older server.
                        const totals = response.data.totals || (response.data.total === response.data.list.length
                            ? response.data.list.reduce((sum, row) => ({
                                due: sum.due + row.due, pending: sum.pending + row.pending
                            }), {due: 0, pending: 0}) : {});

                        for (var i = 0; i < response.data.list.length; i++) {
                            var row = response.data.list[i];
                            var row_no = (table.data('current_page') - 1) * table.data('per_page') + i + 1;
                            
                            const tr = $('<tr>').appendTo(table.children('tbody'));
                            $('<td scope="row">').text(row_no).appendTo(tr);
                            const cell = $('<td class="outstanding-name">').appendTo(tr);
                            [row.credit,row.debit,row.wallet,row.pending,row.due].forEach((value,index)=>{
                                const field = $('<td class="text-right">').appendTo(tr);
                                if (!Number.isFinite(value)) {
                                    field.attr({title:checkCurrency, 'aria-label':checkCurrency}).text('—');
                                    return;
                                }
                                field.text(currency + '\u00a0');
                                $('<span>').text(index===0 || index===2 ? value.toFixed(digits) : signed(value)).appendTo(field);
                            });
                            if (row.is_deleted || !row.id) {
                                const deleted = PosnicPro.i18n.t('lang_customer_deleted', 'Customer Deleted');
                                $('<span class="text-muted">').attr('title', deleted).text(row.name + ' (' + deleted + ')').appendTo(cell);
                            } else {
                                const href = '#/customerreport/' + encodeURIComponent(row.id);
                                const link = $('<a>').attr('href',href).appendTo(cell);
                                $('<i class="table_model_item mobile_tooltip" data-toggle="tooltip" data-t-title="lang_view_details_2">')
                                    .attr('title',PosnicPro.i18n.t('lang_view_details_2', 'View Details')).text(row.name).appendTo(link);
                                link.on('click', PosnicPro.customeroutstandingreport.rememberBuyer);
                            }
                            if (row.due === null) {
                                $('<small class="d-block text-wrap">').text(checkCurrency).appendTo(cell);
                            }
                            table.find('span.number').number(true, digits);
                        }
                        $('.customer_outstanding_salepending').prev('.display-currency').text(Number.isFinite(totals.pending) ? currency : '');
                        $('.customer_outstanding_overalldue').prev('.display-currency').text(Number.isFinite(totals.due) ? currency : '');
                        $('.customer_outstanding_salepending').text(signed(totals.pending));
                        $('.customer_outstanding_overalldue').text(signed(totals.due));
                        if (buyer && buyer.outlets === branchId && buyer.scope === PosnicPro.local.get('branch_id_set') &&
                            hasher.getHash() === 'customerreport' && document.activeElement === document.body) {
                            table.find('tbody a:visible').filter(function () {
                                return this.getAttribute('href') === buyer.href;
                            }).first().trigger('focus');
                        }
                    } else {
                        var customeroutstandingreport = [];
                        data = response.data.list;
                        $(data).each(function (key, val) {
                            let name = val.name;
                            let credit = val.credit;
                            let debit = val.debit;
                            let wallet = val.wallet;
                            let pending = val.pending;
                            let due = val.due;
                            const checked = v => Number.isFinite(v) ? v : PosnicPro.i18n.t('lang_check_debt_currency','Check currency');
                            customeroutstandingreport.push({CustomerName: name, CustomerCredit: checked(credit), CustomerDebit: checked(debit), CustomerWallet: checked(wallet), CustomerSalesPending: checked(pending), CustomerDue: checked(due)});
                        });
                        PosnicPro.JSONToCSVConvertor(customeroutstandingreport, 'customeroutstanding-reports', true);
                        PosnicPro.customeroutstandingreport.customeroutstandingreportTable();
                    }
                } else {
                    PosnicPro.alert(response.type, response.message);
                }
            }, function (xhr) {
                if (!current()) return;
                const error = xhr.responseJSON || {};
                PosnicPro.alert('error', error.message || PosnicPro.i18n.t('lang_error','Error'));
            });
        } else {
            $(".customer_branch_value").focus();
        }
    },
    customeroutstandingReportExport: function (index) {
        var type = $(index).data('id');
        PosnicPro.customeroutstandingreport.customeroutstandingreportTable(type);
    },
    customeroutstandingTableTabClick: function () {
        $('#view_customerreport').removeData('detailsRead');
        $('#customerreport_new .report-export-bar button[data-details-wait]').removeAttr('data-details-wait').prop('disabled',false);
        $('#change_customer_view').data('id', 'tableOutstandingView');
        PosnicPro.customeroutstandingreport.customeroutstandingreportTable();
    }
};

PosnicPro.customerroot = {
    // Never resize the cashier's table or collect a different filter's rows
    // while waiting for a complete, authorized report.
    exportSnapshot: function (kind, meta) {
        const root = '#customerreport_new';
        const details = $('#customer-tab-line').hasClass('active');
        const tab = details ? $('#customer-tab-line') : $('#customer-outstanding-tab-line');
        const table = details ? $('#view_customerreport') : $('#view_customeroutstandingreport');
        const key = details ? 'detailsRead' : 'outstandingRead';
        const lock = details ? 'data-details-wait' : 'data-dues-wait';
        const read = table.data(key);
        if (!read?.query || read.exporting || !['pdf','csv','xls','email'].includes(kind)) return;
        const current = () => table.data(key) === read &&
            $(root).is(':visible') && tab.hasClass('active') &&
            (!details || read.period === $('.view_customer_report_daterange').val()) &&
            read.query.outlets === ($('#customer_branch_value').val() || []).toString() &&
            (read.query.field_input || '') === ($('.customers_input_id').val() || '') &&
            read.branch === PosnicPro.local.get('branch_id_set');
        if (!current()) return;
        const buttons = $(root).find('.report-export-bar button:enabled');
        if (!buttons.length) return;
        read.exporting = true;
        buttons.attr(lock,'1').prop('disabled',true);
        const finish = () => {
            read.exporting = false;
            if (!current()) return false;
            buttons.filter('['+lock+']').removeAttr(lock).prop('disabled',false);
            return true;
        };
        const unavailable = () => PosnicPro.alert('error', PosnicPro.i18n.t(
            'lang_could_not_load_every_report_row_for_export','Could not load every report row for export. Please try again.'));
        const query = Object.assign({},read.query,{page:1,limit:table.data('total')});
        const outlets = $('#customer_branch_value option:selected').map(function(){ return $(this).text(); }).get().join(', ');
        const title = tab.text().trim();
        const header = table.find('thead tr').first().children().map(function(){ return $(this).text().trim(); }).get();
        PosnicPro.get({url:details ? 'sales/customerSalesReportTable' : 'customers/customerOutstandingReportTable',data:query},function(response){
            if (!finish()) return;
            const data = response.data;
            if (response.type !== 'success' || !data?.total || data.list?.length !== data.total ||
                !data.unit || (!details && !data.totals) || header.length !== 7) return unavailable();
            const currency = data.unit.currencyCode || data.unit.currencySymbol;
            const amount = (value, negative=false) => Number.isFinite(value)
                ? currency + ' ' + (negative ? -value : value).toFixed(data.unit.currencyDigits)
                : PosnicPro.i18n.t('lang_check_debt_currency','Check currency');
            const rows = [{head:true,cells:header}];
            if (details) {
                data.list.forEach((row,index)=>{
                    const net = row.sales_payment - row.refund_payment;
                    rows.push({head:false,cells:[
                        String(index+1),row.customer_name,row.customer_phone || '',String(row.sales_count),
                        amount(-row.refund_payment),amount(row.sales_count ? net/row.sales_count : 0),amount(row.sales_payment)
                    ]});
                });
            } else {
                data.list.forEach((row,index)=>rows.push({head:false,cells:[
                    String(index+1),row.name,amount(row.credit),amount(row.debit,true),amount(row.wallet),
                    amount(row.pending,true),amount(row.due,true)
                ]}));
                rows.push({head:false,cells:['',PosnicPro.i18n.t('lang_total','Total'),'','','',
                    amount(data.totals.pending,true),amount(data.totals.due,true)]});
            }
            const period = details ? read.period : '';
            const range = kind === 'pdf' || kind === 'email' ? period : [outlets,period].filter(Boolean).join(' · ');
            Object.assign(meta,{title,shop:outlets,range,address:'',phone:'',customerSections:[{title:'',rows,details}]});
            const ex=PosnicPro.reportExport;
            if (kind === 'email') {
                ex.email(root,meta,cb=>ex._withPdf(root,meta,doc=>{
                    if (current()) cb(doc);
                    else { $('#report_email_send').prop('disabled',false); unavailable(); }
                }));
            } else if (kind === 'pdf') {
                ex._withPdf(root,meta,doc=>{ if (current()) doc.save(meta.filename+'.pdf'); });
            } else ex[kind](root,meta);
        },function(){ if (finish()) unavailable(); });
    },
    // Report filters are independent of the active till and of other report forms.
    branchActions: function () {
        const field = $('#customer_branch_value');
        const panel = $('#customer-report-filters');
        const footer = panel.find('footer');
        if (!footer.length || footer.find('[data-outlets]').length) return;
        const controls = $('<div class="customer-outlet-actions">').prependTo(footer);
        const count = $('<span role="status" id="customer-outlet-count" class="customer-outlet-count">').appendTo(controls);
        function action(value, label) {
            return $('<button type="button" class="btn btn-sm btn-light">').attr('data-outlets',value)
                .text(label).appendTo(controls).on('click',function(){
                    field.select2('close');
                    field.val(value === 'all' ? field.find('option').map(function(){return this.value;}).get() : []).trigger('change');
                    $('#customerreport_new table').data('current_page',1);
                    $('#change_customer_view').trigger('click');
                    field.next('.select2').find('.select2-search__field').trigger('focus');
                });
        }
        const all = action('all',PosnicPro.i18n.t('lang_select_all','Select all'));
        const clear = action('clear',PosnicPro.i18n.t('lang_clear_all','Clear all'));
        function refresh(){
            const size = field.find('option').length;
            const selected = field.find(':selected').length;
            controls.prop('hidden',size < 2);
            const labels = field.find(':selected').map(function(){return this.text;}).get();
            const caption = selected === size ? PosnicPro.i18n.t('lang_report_all','All') :
                labels.length > 2 ? labels.slice(0,2).join(', ') + ' +' + (labels.length-2) : labels.join(', ');
            count.text((caption ? caption + ' · ' : '') + selected + ' / ' + size).attr('title',labels.join(', '));
            all.prop('disabled',selected === size);
            clear.prop('disabled',!selected);
            field.next('.select2').find('.select2-search__field').attr({
                'aria-label':panel.find('label[for="customer_branch_value"]').text().trim(),
                'aria-describedby':'customer-outlet-count'
            });
        }
        field.on('change.customerOutlets',refresh);
        refresh();
    },
    viewPage: function (index) {
        var type = $(index).data('id');
        if (type === 'tableView') {
            PosnicPro.customerreport.customerreportTable();
        } else if (type === 'tableOutstandingView') {
            PosnicPro.customeroutstandingreport.customeroutstandingreportTable();
        }
    }
};
