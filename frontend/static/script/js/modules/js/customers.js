PosnicPro.customers = {
    customerAction: 'add',
    showKenyanTaxNumber: function (value) {
        var isKenya = window.PosnicReceiptDesign?.countryCode?.({}, PosnicPro.local.get('country_setting')) === 'KE';
        $('#customer_kra_field').prop('hidden', !isKenya);
        $('#customer_kra_pin').val(value || '');
    },
    customer_phone: null,
    setPhone: function (number) {
        var input = PosnicPro.customers.customer_phone;
        if (input) input.setNumber(number || '');
        else $('#customer_phone').val(number || '');
    },
    showAdd: function () {
        PosnicPro.customers.loadSelectCustomerState(PosnicPro.local.get('countryid'), 'add');
        $(".infobar-settings-sidebar-overlay").css({"background": "transparent", "position": "initial"});
        $(".infobar-settings-sidebar").removeClass("sidebarshow");
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-menu li a").removeClass("active");
        $(".vertical-layout").removeClass("toggle-menu");
        $('#v-pills-customer-tab,.customer_new_shortcut').addClass('active');
        $('#v-pills-customer').addClass('show active');
        $('.vertical-menu li a#view_customers_page').addClass('active');
        PosnicPro.showAddModal('customer');
        $('#customer_reset').show();
        $('.customer_edit_reset').hide();
        $('#customer_country').val(PosnicPro.local.get("country_setting")).trigger('change.select2');
        PosnicPro.local.set('edit_customer_state', PosnicPro.local.get("state_setting"));
        $('#customer_city').val(PosnicPro.local.get("city_setting") || "");
        PosnicPro.customers.addCustomerButton();
        $('.add_new_tooltip').tooltip("hide");
        if (PosnicPro.customers.customerAction === 'edit') {
            PosnicPro.customers.customerClearForm();
        }
        PosnicPro.customers.customerAction = 'add';
    },
    showEdit: function (id) {
        var loader = $(".loader-customer");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.showEditModal('customers');
        PosnicPro.customers.editCustomer(id);
        $('#v-pills-customer').addClass('show active');
        $('#customer_reset').hide();
        $('.customer_edit_reset').show();
        $('.customer_edit_reset').attr("id", id);
        PosnicPro.customers.customerAction = 'edit';
    },
    showDelete: function (id) {
        PosnicPro.deleteTableRowData(id, 'customers');
    },
    /* #/customers/<id>: the dossier opens in the right pane - never a
       popup. (The customer REPORT page keeps its own viewCustomer sidebar;
       only this page's route changed.) */
    showDetails: function (id) {
        var self = PosnicPro.customers;
        if (self._openDocId === String(id) && $('#customers_detail_card').is(':visible')) { return; }
        self._chrome();
        self.loadList(1);
        self.openDoc(id);
    },

    _page: 1,
    PAGE_SIZE: 25,
    _lastRows: [],
    _openDocId: null,
    _chrome: function () {
        PosnicPro.HideSideBarModal();
        $('.page_loader,#osk-container').hide();
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $('.vertical-menu li a').removeClass('active');
        $('#v-pills-customer-tab').addClass('active');
        $('#v-pills-customer').addClass('show active');
        $('.vertical-menu li a#view_customers_page').addClass('active');
        $('.page-title-box,#customers').show();
        $('#customers_new,#customers_view').modal('hide');
        $('.dashboard_img_menu').hide();
        $('#image_sidebar_customsdetails').show();
    },
    showDataTablePage: function () {
        PosnicPro.customers._chrome();
        PosnicPro.customers.closeDoc();
        PosnicPro.customers.loadList(1);
    },
    mountFilters: function (force) {
        if (!$('#customers_filter_panel').length) { return; }
        if (!force && $('#customers_filter_panel').data('mounted')) { return; }
        $('#customers_filter_panel').data('mounted', true);
        PosnicPro.listFilter.mount({
            key: 'customers',
            typeahead: 'customer',
            selectionOnly: true,
            rows: '#customers_list_rows',
            onRefresh: function () { return PosnicPro.customers.loadList(); },
            container: '#customers_filter_panel',
            showTotal: true,
            button: '#customers_filter_btn',
            searchPlaceholder: PosnicPro.i18n.t('lang_choose_customer_2', 'Choose customer'),
            dateField: PosnicPro.i18n.t('lang_created_date', 'Created date'),
            onChange: function () { PosnicPro.customers.loadList(1); }
        });
    },
    /* The name the OLD table machinery answered to - the save flow still
       calls it after adding a customer, and the shared clearListFilters/
       refresh doors resolve <module>Table by convention. */
    customersTable: function () {
        PosnicPro.customers.loadList(1);
    },
    loadList: function (page) {
        PosnicPro.customers.mountFilters();
        var self = PosnicPro.customers;
        if (page) { self._page = page; }
        var filters = PosnicPro.listFilter.legacyFilters('customers', { dateKey: 'created_date' });
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        PosnicPro.listFilter.request('customers', {
            url: 'customers',
            data: { page: self._page, limit: self.PAGE_SIZE, includeDues: 1, filters: JSON.stringify(filters) }
        }, function (response) {
            var data = (response && response.data) || {};
            var list = data.list || [];
            self._lastRows = list;
            $('#customers_filter_panel .lf-result-total strong').text(Number(data.total) || list.length);
            if (!list.length) {
                var filtered = PosnicPro.listFilter.activeCount('customers') > 0;
                $('#customers_list_rows').html('<div class="text-center text-muted p-t-20 p-b-20">'
                    + (filtered ? PosnicPro.i18n.t('lang_no_customers_match_this_filter', 'No customers match this filter.') : PosnicPro.i18n.t('lang_no_customers_yet_press_new_to_add_the_firs', 'No customers yet - press New to add the first.')) + '</div>');
                $('#customers_list_paging').html('');
                return;
            }
            var showDues = list.some(function (row) { return row.credit_currency_review || row.credit_due != null; });
            var html = '<div class="table-responsive"><table class="table table-borderless">'
                + '<thead><tr><th><lang class="lang_name_title">Name</lang></th><th class="c-col-phone"><lang class="lang_phone_title">Phone</lang></th>'
                + '<th class="c-col-email"><lang class="lang_email_title">Email</lang></th><th class="c-col-address"><lang class="lang_address_title">Address</lang></th>'
                + (showDues ? '<th class="text-center"><lang class="lang_dues">Dues</lang></th>' : '')
                + '</tr></thead><tbody>';
            list.forEach(function (r) {
                var due = r.credit_currency_review ? '<lang class="lang_check_debt_currency">Check currency</lang>' : r.credit_due == null ? '<lang class="lang_unavailable">Unavailable</lang>' : Number(r.credit_due) > 0
                    ? '<span class="rs-pill unpaid"><lang class="lang_due">Due</lang></span>'
                    : '<span class="q-muted">-</span>';
                html += '<tr class="md-row customers-row highlight-select' + (self._openDocId === String(r._id) ? ' is-active' : '') + '"'
                    + ' data-id="' + esc(r._id) + '" style="cursor:pointer;">'
                    + '<td>' + esc(r.name) + '</td>'
                    + '<td class="c-col-phone">' + esc(r.phone || '-') + '</td>'
                    + '<td class="c-col-email">' + esc(r.email || '-') + '</td>'
                    + '<td class="c-col-address">' + esc(r.address || '-') + '</td>'
                    + (showDues ? '<td class="text-center">' + due + '</td>' : '')
                    + '</tr>';
            });
            html += '</tbody></table></div>';
            $('#customers_list_rows').html(html);
            self.renderPager(Number(data.total) || list.length);
        }, function () {
            $('#customers_filter_panel .lf-result-total strong').empty();
            $('#customers_list_rows').html('<div class="text-center text-muted p-t-20 p-b-20"><lang class="lang_could_not_load_customers_try_again">Could not load customers - try again.</lang></div>');
        });
    },
    renderPager: function (total) {
        var self = PosnicPro.customers;
        var p = self._page, size = self.PAGE_SIZE;
        var pages = Math.ceil(total / size) || 1;
        var btn = function (to, text, off, cls) {
            return '<button type="button" class="btn btn-sm ' + (cls || 'btn-secondary-rgba') + ' q-pg-btn"' + (off ? ' disabled' : '')
                + ' onclick="PosnicPro.customers.goPage(' + to + ');">' + text + '</button>';
        };
        var html = '';
        if (pages > 1) {
            html += btn(p - 1, '&laquo;', p <= 1);
            var end = Math.min(pages, Math.max(1, p - 2) + 4);
            var start = Math.max(1, end - 4);
            for (var n = start; n <= end; n++) {
                html += '<span class="q-pg-num">' + btn(n, n, false, n === p ? 'btn-primary-rgba' : 'btn-secondary-rgba') + '</span>';
            }
        }
        if (pages > 1) html += '<span class="q-pg-count">Page ' + p + ' of ' + pages + '</span>';
        if (pages > 1) { html += btn(p + 1, '&raquo;', p >= pages); }
        $('#customers_list_paging').html(html);
    },
    goPage: function (n) {
        if (!n || n < 1) { return; }
        PosnicPro.customers._page = n;
        PosnicPro.customers.loadList();
    },
    _csvSpec: function () {
        return {
            head: ['Name', 'Phone', 'Email', 'Address', 'Tax number'],
            map: function (r) {
                return [r.name, r.phone || '', r.email || '', r.address || '', r.gst_number || ''];
            }
        };
    },
    exportCsv: function () {
        var spec = PosnicPro.customers._csvSpec();
        PosnicPro.listExport.save(
            [spec.head].concat((PosnicPro.customers._lastRows || []).map(spec.map)), 'customers.csv');
    },
    /* Everything matching the CURRENT filter, paged through the same
       endpoint the list reads - never a shapeless full dump. */
    exportAllCsv: function () {
        var spec = PosnicPro.customers._csvSpec();
        PosnicPro.listExport.all({
            url: 'customers',
            params: function (page, limit) {
                return { page: page, limit: limit, filters: JSON.stringify(PosnicPro.listFilter.legacyFilters('customers', { dateKey: 'created_date' })) };
            },
            head: spec.head,
            map: spec.map,
            filename: 'customers.csv'
        });
    },
    /* ---- the dossier pane ---- */
    openDoc: function (id) {
        var self = PosnicPro.customers;
        if (!PosnicPro.masterDetail.inSplit('#customers_split', 'customers-split')) {
            PosnicPro.masterDetail.enter('#customers_split', 'customers-split');
            $('#customers_detail_card').show();
        }
        self._openDocId = String(id);
        $('#customers_list_rows tr.customers-row').removeClass('is-active');
        $('#customers_list_rows tr.customers-row[data-id="' + id + '"]').addClass('is-active');
        if (window.location.hash.slice(2) !== 'customers/' + id) {
            hasher.setHash('customers/' + id);
        }
        $('#customers_doc').html('<div class="text-center text-muted" style="padding:60px;"><lang class="lang_loading_4">Loading ...</lang></div>');
        PosnicPro.get('customers/' + id + '?includeDues=1', function (response) {
            if (self._openDocId !== String(id)) return;
            if (response.type !== 'success') {
                $('#customers_doc').html('<div class="text-danger p-4"><lang class="lang_could_not_open_this_customer">Could not open this customer.</lang></div>');
                return;
            }
            PosnicPro.customers.renderCustomerDoc(response.data);
            PosnicPro.ACLForModule('customer');
            $('#customers_doc .p-doc-toolbar .btn-group').each(function () {
                if (!$(this).find('.dropdown-item').length) $(this).remove();
            });
        }, function () {
            if (self._openDocId !== String(id)) return;
            $('#customers_doc').html('<div class="text-danger p-4"><lang class="lang_could_not_open_this_customer">Could not open this customer.</lang></div>');
        });
    },
    closeDoc: function () {
        PosnicPro.customers._openDocId = null;
        $('#customers_detail_card').hide();
        $('#customers_list_rows tr.customers-row').removeClass('is-active');
        PosnicPro.masterDetail.leave('#customers_split', 'customers-split');
        if (window.location.hash.slice(2).indexOf('customers/') === 0) {
            hasher.setHash('customers');
        }
    },
    reviewLimit: function (id, review) {
        if (review.customer !== String(id)) return;
        var t = PosnicPro.i18n.t.bind(PosnicPro.i18n);
        var panel = $('<details class="q-block mb-3">').insertAfter('#c_doc_stats');
        var title = $('<summary>').text(t('lang_customer_limit_title', 'Review customer credit limit')).appendTo(panel);
        var form = $('<form class="mt-2">').appendTo(panel);
        var previous = $('<p class="mb-2">').text(t('lang_previous_limit', 'Previous limit') + ' ').appendTo(form);
        $('<bdi>').text((review.previousCode || t('lang_unavailable', 'Unavailable')) + ' ' + review.previous).appendTo(previous);
        var label = $('<label class="d-block">').text(t('lang_new_limit', 'New limit') + ' · ').appendTo(form);
        $('<bdi>').text(review.branchName + ' (' + review.code + ')').appendTo(label);
        var step = Math.pow(10, -review.digits).toFixed(review.digits);
        var amount = $('<input type="number" required class="form-control mt-1" inputmode="decimal">')
            .attr({ min: step, step: step }).appendTo(label);
        var save = $('<button type="submit" class="btn btn-primary">').text(t('lang_save_limit', 'Save limit')).appendTo(form);
        var status = $('<div role="status" tabindex="-1" class="mt-2">').appendTo(panel);
        var busy = false;
        form.on('keydown', function (e) {
            if (e.key !== 'Escape' || busy) return;
            e.preventDefault();
            e.stopPropagation();
            panel.prop('open', false);
            title.trigger('focus');
        });
        form.on('submit', function (e) {
            e.preventDefault();
            if (busy || PosnicPro.customers._openDocId !== String(id) || !form[0].reportValidity()) return;
            busy = true;
            amount.add(save).prop('disabled', true);
            function finish(res) {
                if (!panel[0].isConnected || PosnicPro.customers._openDocId !== String(id)) return;
                if (res && res.type === 'success' && res.data) {
                    form.remove();
                    title.text(t('lang_limit_saved', 'Credit limit saved'));
                    status.text(res.data.currencyCode + ' ' + Number(res.data.amount).toFixed(res.data.currencyDigits));
                } else {
                    status.text(t('lang_limit_reopen', 'Reopen the customer to check the limit before trying again.'));
                }
                status.trigger('focus');
            }
            PosnicPro.put({ url: 'credit/customer-limit/' + encodeURIComponent(id),
                data: JSON.stringify({ reviewed: review, amount: amount.val() }) }, finish, function () { finish(null); });
        });
    },
    renderCustomerDoc: function (d) {
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        var real = function (v) { return v && v !== 'null' && v !== 'undefined' ? v : ''; };
        var taxLabel = PosnicPro.local.get('gst_action') === 'enable' ? PosnicPro.i18n.t('lang_gstin', 'GSTIN') : PosnicPro.i18n.t('lang_tax_id', 'Tax ID');
        var id = String(d._id || PosnicPro.customers._openDocId);
        var toolbar = '<div class="p-doc-toolbar">'
            + '<button type="button" class="btn btn-sm btn-light" title="Show or hide the list" data-t-title="lang_show_or_hide_the_list" aria-label="Show or hide the list" data-t-aria-label="lang_show_or_hide_the_list" onclick="PosnicPro.masterDetail.toggleRail(\'#customers_split\');"><i class="feather icon-sidebar"></i></button>'
            + '<span class="p-doc-title">' + esc(d.name) + '</span>'
            + '<span class="ml-auto"></span>'
            + '<button type="button" class="btn btn-sm btn-light" data-module="customer" data-access="write" onclick="hasher.setHash(\'customers/' + esc(id) + '/edit\');"><i class="feather icon-edit-2 mr-1"></i><lang class="lang_edit_title">Edit</lang></button>'
            + '<div class="btn-group">'
            + '<button type="button" class="btn btn-sm btn-light dropdown-toggle" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false"><lang class="lang_tab_more">More</lang></button>'
            + '<div class="dropdown-menu dropdown-menu-right">'
            + (Number(d.partial_balance) > 0
                ? '<button type="button" class="dropdown-item" data-module="customer" data-access="write" onclick="hasher.setHash(\'customers/' + esc(id) + '/transaction\');"><i class="feather icon-credit-card mr-2"></i><lang class="lang_wallet_entry">Wallet entry</lang></button>'
                : '')
            + '<a class="dropdown-item text-danger" data-module="customer" data-access="delete" href="javascript:void(0)" onclick="PosnicPro.customers.deleteAsk();"><i class="feather icon-trash mr-2"></i>Delete</a>'
            + '</div></div>'
            + '<button type="button" class="btn btn-sm btn-light" title="Close and show the full list" data-t-title="lang_close_and_show_the_full_list" aria-label="Close" data-t-aria-label="lang_close_title" onclick="PosnicPro.customers.closeDoc();"><i class="feather icon-x"></i></button>'
            + '</div>';
        var strip = '<div class="p-void-strip" id="c_delete_strip" style="display:none;">'
            + '<span>Delete <b>' + esc(d.name) + '</b>? Their sales stay on record; only the customer card goes.</span>'
            + '<button type="button" class="btn btn-sm btn-danger" onclick="PosnicPro.customers.deleteConfirm(\'' + esc(id) + '\');">Delete customer</button>'
            + '<button type="button" class="btn btn-sm btn-light" onclick="$(\'#c_delete_strip\').slideUp(120);">Cancel</button>'
            + '</div>';
        var contact = '<div class="q-block"><div class="q-label"><lang class="lang_contact">Contact</lang></div>'
            + (real(d.phone) ? '<div><a href="tel:' + esc(d.phone) + '">' + esc(d.phone) + '</a></div>' : '')
            + (real(d.email) ? '<div><a href="mailto:' + esc(d.email) + '">' + esc(d.email) + '</a></div>' : '')
            + (real(d.address) ? '<div class="q-muted">' + esc(d.address) + '</div>' : '')
            + (real(d.state) ? '<div class="q-muted">' + esc(d.state) + (real(d.country) ? ', ' + esc(d.country) : '') + '</div>' : '')
            + '</div>';
        var tax = (real(d.gst_type) || real(d.gst_number))
            ? '<div class="q-block"><div class="q-label"><lang class="lang_module_tax">Tax</lang></div>'
                + (real(d.gst_type) ? '<div>' + esc(d.gst_type) + '</div>' : '')
                + (real(d.gst_number) ? '<div class="q-muted">' + taxLabel + ': ' + esc(d.gst_number) + '</div>' : '')
                + '</div>'
            : '';
        var record = '<div class="q-block"><div class="q-label"><lang class="lang_on_record">On record</lang></div>'
            + (d.created_date ? '<div class="q-muted"><lang class="lang_added">Added</lang> ' + esc(PosnicPro.convertDate(d.created_date)) + '</div>' : '')
            + (d.updated_date ? '<div class="q-muted"><lang class="lang_last_updated">Last updated</lang> ' + esc(PosnicPro.convertDate(d.updated_date)) + '</div>' : '')
            + '<div class="q-muted" id="c_doc_loyalty"></div>'
            + '</div>';
        var body = '<div class="s-doc-body"><div class="q-sheet s-sheet">'
            + '<div class="s-doc-stats" id="c_doc_stats"></div>'
            + '<div class="s-doc-grid">' + contact + tax + record + '</div>'
            + (d.can_view_recent_sales === false ? '' :
                '<div class="q-label" style="margin-top:18px;"><lang class="lang_recent_sales">Recent sales</lang></div>'
                + '<div id="c_doc_sales" class="text-muted" style="font-size:13px;"><lang class="lang_loading_4">Loading ...</lang></div>')
            + '</div></div>';
        $('#customers_doc').html(toolbar + strip + body);
        if (d.limitReview) PosnicPro.customers.reviewLimit(id, d.limitReview);
        else if (d.savedLimit) {
            var limit = $('<div class="q-block mb-3">').text(PosnicPro.i18n.t('lang_limit_saved', 'Credit limit saved') + ' · ');
            $('<bdi>').text(d.savedLimit.code + ' ' + d.savedLimit.amount.toFixed(d.savedLimit.digits)).appendTo(limit);
            limit.insertAfter('#c_doc_stats');
        }
        PosnicPro.customers.loadRecentSales(id, d);
        /* loyalty points, when the branch runs the programme */
        if (PosnicPro.loyalty && PosnicPro.loyalty.summary) {
            PosnicPro.loyalty.summary(id, function (sum) {
                if (PosnicPro.customers._openDocId === id && sum && sum.enabled) {
                    $('#c_doc_loyalty').text('Loyalty: ' + (sum.points != null ? sum.points + ' points' : '')
                        + (sum.tier ? ' \u00b7 ' + sum.tier : ''));
                }
            });
        }
    },
    /*
     * Overview first: the report endpoint carries the authoritative
     * lifetime aggregates (it also powers the customer report), and the
     * sales list supplies the latest documents. Two small fetches, one
     * dossier.
     */
    loadRecentSales: function (id, d) {
        var cur = PosnicPro.local.get('currencySign');
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        var dues = Number(d.credit_due);
        var current = function () { return PosnicPro.customers._openDocId === String(id); };
        var dueStat = d.credit_currency_review
            ? '<div class="s-stat"><lang class="lang_dues">Dues</lang> · <lang class="lang_check_debt_currency">Check currency</lang></div>'
            : (dues > 0
                    ? '<div class="s-stat"><div class="s-stat-value" style="color: var(--theme-danger-color, #c0392b);">' + '<bdi>' + esc(d.credit_currency || cur) + '&nbsp;' + dues.toFixed(d.credit_digits == null ? 2 : d.credit_digits) + '</bdi>' + '</div>'
                        + '<div class="s-stat-label"><lang class="lang_dues">Dues</lang></div></div>'
                    : '');
        $('#c_doc_stats').html(dueStat);
        if (d.can_view_sales_report !== false) {
            PosnicPro.get({
                url: 'sales/customerSalesReportTable',
                data: { page: 1, limit: 1, starting_date: '', ending_date: '', branch: PosnicPro.local.get('branch_id_set'), field_input: id }
            }, function (r) {
                if (!current()) return;
                var row = ((r.data || {}).list || [])[0] || {};
                $('#c_doc_stats').html(
                    '<div class="s-stat"><div class="s-stat-value">' + cur + '&nbsp;' + (Number(row.sales_payment) || 0).toFixed(2) + '</div>'
                    + '<div class="s-stat-label"><lang class="lang_lifetime_sales">Lifetime sales</lang></div></div>'
                    + '<div class="s-stat"><div class="s-stat-value">' + (Number(row.sales_count) || 0) + '</div>'
                    + '<div class="s-stat-label">' + (Number(row.sales_count) === 1 ? PosnicPro.i18n.t('lang_newsale_title', 'Sale') : PosnicPro.i18n.t('lang_rgrp_sales', 'Sales')) + '</div></div>'
                    + '<div class="s-stat"><div class="s-stat-value">' + cur + '&nbsp;' + (Number(row.sales_avg) || 0).toFixed(2) + '</div>'
                    + '<div class="s-stat-label"><lang class="lang_average_sale">Average sale</lang></div></div>'
                    + (Number(row.refund_payment) > 0
                        ? '<div class="s-stat"><div class="s-stat-value">' + cur + '&nbsp;' + Number(row.refund_payment).toFixed(2) + '</div>'
                            + '<div class="s-stat-label"><lang class="lang_refunded">Refunded</lang></div></div>'
                        : '')
                    + dueStat
                );
            }, function () { if (current()) $('#c_doc_stats').html(dueStat); });
        }
        if (d.can_view_recent_sales === false) return;
        // Names can change or be shared by unrelated customers.
        PosnicPro.get({
            url: 'sales',
            data: { page: 1, limit: 5, customerLookup: id }
        }, function (response) {
            if (!current()) return;
            var list = ((response && response.data) || {}).list || [];
            var total = Number((response.data || {}).total) || list.length;
            if (!list.length) {
                $('#c_doc_sales').html('<div class="text-muted"><lang class="lang_no_sales_for_this_customer_yet">No sales for this customer yet.</lang></div>');
                return;
            }
            var html = '<table class="q-items s-doc-purchases-table"><thead><tr>'
                + '<th><lang class="lang_sale">Sale #</lang></th><th><lang class="lang_userstatus">Status</lang></th><th class="text-right"><lang class="lang_date_title">Date</lang></th><th class="text-right"><lang class="lang_total_title">Total</lang></th>'
                + '</tr></thead><tbody>';
            list.forEach(function (r) {
                var unpaid = Number(r.payment_pending) > 0 || /^(unpaid|pending|partial|partial[l]?y paid)$/i.test(r.payment_status);
                var partial = /^partial(l?y paid)?$/i.test(r.payment_status) && unpaid;
                var refunded = /return/i.test(String(r.sale_process || ''));
                var pill = refunded
                    ? '<span class="rs-pill hold">' + esc(r.sale_process) + '</span>'
                    : partial
                        ? '<span class="rs-pill unpaid"><lang class="lang_partially_paid_2">Partially paid</lang></span>'
                        : unpaid
                            ? '<span class="rs-pill unpaid"><lang class="lang_unpaid">Unpaid</lang></span>'
                            : '<span class="rs-pill paid"><lang class="lang_paid">Paid</lang></span>';
                html += '<tr>'
                    + '<td>' + esc(r.sales_id || '') + '</td>'
                    + '<td>' + pill + '</td>'
                    + '<td class="text-right q-muted">' + esc(r.date ? String(r.date).slice(0, 10) : '') + '</td>'
                    + '<td class="text-right">' + cur + '&nbsp;' + (Number(r.sales_total) || 0).toFixed(2) + '</td>'
                    + '</tr>';
            });
            html += '</tbody></table>';
            if (total > 5) {
                html += '<div class="q-muted" style="font-size:12.5px; padding: 8px 4px 0;">'
                    + (total - 5) + ' more in <a href="javascript:void(0)" onclick="hasher.setHash(\'sales\');">Sales History</a></div>';
            }
            $('#c_doc_sales').html(html);
        }, function () {
            if (!current()) return;
            $('#c_doc_sales').html('<div class="text-muted"><lang class="lang_sales_history_unavailable">Sales history unavailable.</lang></div>');
        });
    },
    deleteAsk: function () {
        $('#c_delete_strip').slideDown(120);
    },
    deleteConfirm: function (id) {
        PosnicPro.request({
            method: 'DELETE',
            url: 'customers',
            data: JSON.stringify({ data: [id] })
        }, function (r) {
            PosnicPro.alert(r.type || 'success', r.message || 'Customer deleted');
            PosnicPro.customers.closeDoc();
            PosnicPro.customers.loadList(1);
        }, function (xhr) {
            var resp = {}; try { resp = jQuery.parseJSON(xhr.responseText) || {}; } catch (e) { }
            PosnicPro.alert('error', resp.message || 'Could not delete this customer');
        });
    },
    saleFields: function (duringSale) {
        PosnicPro.customers.configureBirthday();
        const fields = duringSale ? PosnicPro.checkoutCustomerFields?.() : null;
        ['phone', 'email', 'date_of_birth', 'address', 'city'].forEach(function (field) {
            const input = $('#customer_' + field);
            const required = !!fields?.includes(field + ':required');
            const hidden = !!fields && !required && !fields.includes(field);
            const row = input.closest('.form-group, .form-row');
            row.prop('hidden', hidden);
            input.toggleClass('checkout-mandatory', required).prop('required', required).prop('disabled', hidden);
            if (hidden) input.val('');
            const label = row.find('label[for="customer_' + field + '"]');
            label.find('.checkout-required').remove();
            label.find('small').prop('hidden', required);
            if (required) label.append('<span class="checkout-required text-danger"> *</span>');
        });
        const form = $('#customer_add_form');
        const panel = form.closest('.record-dialog');
        if (!panel.length) return;
        panel.toggleClass('checkout-contact', !!duringSale);
        let extra = form.children('.checkout-more');
        if (!duringSale) {
            if (extra.length) extra.replaceWith(extra.children().not('summary'));
            return;
        }
        if (!extra.length) {
            extra = $('<details class="checkout-more"><summary><lang class="lang_more_details"></lang></summary></details>');
            extra.find('lang').text(PosnicPro.i18n.t('lang_more_details', 'More details'));
            const actions = form.children('.record-actions');
            const basics = form.children('.record-section').first();
            if (!actions.length || !basics.length) return;
            extra.append(basics.nextUntil(actions)).insertBefore(actions);
        }
        // Keep required and prefilled checkout fields in sight.
        extra.prop('open', !!extra.find('.checkout-mandatory').length ||
            !!$('#customer_address').val() || !!$('#customer_city').val());
    },
    configureBirthday: function () {
        const field = $('#customer_date_of_birth');
        if (!field.length) return;
        // Air Datepicker and Moment use different tokens. Birthdays always need
        // an unambiguous century, even for a short or yearless branch format.
        const formats = {
            'dd/mm/yyyy': ['dd/mm/yyyy', 'DD/MM/YYYY'],
            'mm/dd/yyyy': ['mm/dd/yyyy', 'MM/DD/YYYY'],
            'yyyy/mm/dd': ['yyyy/mm/dd', 'YYYY/MM/DD'],
            'D mm/dd': ['D mm/dd/yyyy', 'ddd MM/DD/YYYY'],
            'MM dd yyyy': ['MM dd yyyy', 'MMMM DD YYYY'],
            'd MM yy': ['d MM yyyy', 'D MMMM YYYY'],
            'D d MM yy': ['D d MM yyyy', 'ddd D MMMM YYYY']
        };
        const choice = PosnicPro.local?.get('dateformatset');
        const [calendar, format] = Object.prototype.hasOwnProperty.call(formats, choice)
            ? formats[choice] : formats['dd/mm/yyyy'];
        const input = field[0];
        input.setCustomValidity('');
        if (input.dataset.birthdayFormat === format) return;
        input.dataset.birthdayFormat = format;
        input.placeholder = format;
        field.off('input.birthday').on('input.birthday', () => input.setCustomValidity(''));
        if ($.fn.datepicker) {
            field.data('datepicker')?.destroy();
            field.datepicker({
                language: 'en', dateFormat: calendar, autoClose: true, keyboardNav: false,
                toggleSelected: false, onSelect: () => input.setCustomValidity('')
            });
        }
    },
    displayBirthday: function (iso) {
        const input = document.getElementById('customer_date_of_birth');
        if (!input) return;
        const date = iso && moment.utc(iso, 'YYYY-MM-DD', 'en', true);
        const picker = $(input).data('datepicker');
        input.setCustomValidity('');
        if (picker) {
            picker.clear();
            // The calendar consumes local dates. Preserve the day, even west of UTC.
            picker.date = new Date();
            if (date && date.isValid()) picker.selectDate(date.clone().local(true).toDate());
        }
        input.value = date && date.isValid() ? date.format(input.dataset.birthdayFormat) : (iso || '');
    },
    triggerModules: function () {
        PosnicPro.showAddModal('customer');
        PosnicPro.customers.addCustomerButton();
        const fresh = !$('#sales_new_customer_id').val() && $('#sales_new_customer_name').val() !== $('.default-customer-name').first().val();
        // Modern parks unlinked walk-ins with a fixed receipt label. Never
        // seed a new customer name with it, even before branch defaults load.
        const name = fresh ? String($('#sales_new_customer_name').val() || '').trim() : '';
        const typed = name === 'Walk-In-Customer' ? '' : name;
        const phone = /^\+?[0-9][0-9 ()-]{5,}$/.test(typed);
        $('#customer_name').val(phone ? '' : typed);
        PosnicPro.customers.setPhone(phone ? typed : fresh ? $('#sales_new_customer_phone').val() : '');
        ['email', 'address'].forEach(function (field) {
            $('#customer_' + field).val(fresh ? $('#sales_new_customer_' + field).val() : '');
        });
        $('#customer_city').val('');
        PosnicPro.customers.saleFields(true);
        $('#customer_name').trigger('focus');
        $('#customer_reset').show();
        $('.customer_edit_reset').hide();
    },
    //This Customer Function Used To Add & Edit
    customer: function () {
        const missing = $('#customer_add_form .checkout-mandatory:enabled, #customer_name').filter(function () {
            return !String($(this).val() || '').trim();
        }).first();
        if (missing.length) {
            missing.trigger('focus');
            missing[0].reportValidity();
            return false;
        }
        var birthDate = document.getElementById('customer_date_of_birth');
        let birthday = '';
        if (birthDate && !birthDate.disabled) {
            const value = birthDate.value.trim();
            const format = birthDate.dataset.birthdayFormat;
            const date = value && moment.utc(value, [format, 'YYYY-MM-DD'], 'en', true);
            const invalid = (birthDate.required && !value) || (date && (!date.isValid() || date.year() < 1));
            birthDate.setCustomValidity(invalid ? birthDate.labels[0].textContent.trim() + ' — ' + format : '');
            if (!birthDate.reportValidity()) return false;
            if (date) birthday = date.format('YYYY-MM-DD');
        }
        if ($('#customer_name').val() !== '' && (!$('#customer_email').val() || PosnicPro.validateEmail($('#customer_email').val()))) {
            var loader = $(".loader-customer");
            $("<div class='loadingSpinner'></div>").appendTo(loader);
            var method = 'POST';
            var url = 'customers';
            PosnicPro.action = 'add';
            if ($('#customer_id').val() !== '') {
                PosnicPro.action = 'edit';
                method = 'PUT';
                url += '/' + $('#customer_id').val();
            }
            var formData = PosnicPro.getFormData($('#customer_add_form'));
            if (birthDate && !birthDate.disabled) formData.date_of_birth = birthday;
            if (!$('#customer_kra_field').prop('hidden')) {
                var pin = $('#customer_kra_pin')[0];
                pin.value = pin.value.trim().toUpperCase();
                if (!pin.reportValidity()) return;
                delete formData.gstin_number;
                formData.gst_number = pin.value;
            }
            formData.allow_shared_phone = $('#customer_shared_phone').prop('checked');
            var phoneInput = PosnicPro.customers.customer_phone;
            const number = String($('#customer_phone').val() || '').trim();
            formData.phone = number && phoneInput ? phoneInput.getNumber() || number : number;
            if (window.location.hash === '#/sales/customers/new') {
                ['phone', 'email', 'date_of_birth', 'address', 'city'].forEach(function (field) {
                    if ($('#customer_' + field).prop('disabled')) delete formData[field];
                });
                if ($('#customer_phone').prop('disabled')) delete formData.allow_shared_phone;
            }
            delete formData.full;
            var categoryDetail = $("#customer_category").select2("data");
            var categoryData = {
                category_id: categoryDetail.length > 0 ? categoryDetail[0].element.attributes['data-category-id'].value : '',
                category_name: categoryDetail.length > 0 ? categoryDetail[0].element.attributes['data-category-name'].value : ''
            };
            var params = {
                method: method,
                url: url,
                data: JSON.stringify(Object.assign(formData, categoryData))
            };

            PosnicPro.request(params, function (response) {
                if (response.type === 'success') {

                    loader.find(".loadingSpinner:first").remove();
                    let data = response.data || {};

                    if (!data.customer_id) {
                        if (data.id) {
                            data.customer_id = data.id;
                        } else if (data._id) {
                            data.customer_id = (typeof data._id === 'object' && data._id.toString) ? data._id.toString() : data._id;
                        }
                    }
                    var hash = window.location.hash.slice(1);
                    if (hash === '/sales/customers/new') {
                        hasher.changed.active = false; //disable changed signal
                        hasher.replaceHash('sales/new');
                        $('#sales_new_customer_partial_balance').val(data.partial_balance);
                        $('#customer_current_balance').val('0');
                        $('#sales_new_customer_id').val(data.customer_id);
                        $('#sales_new_customer_name').val(data.name);
                        $('#sales_new_customer_address').val(data.address);
                        $('#sales_new_customer_phone').val(data.phone);
                        $('#sales_new_customer_email').val(data.email);
                        PosnicPro.sales?.updateCustomerChip?.();
                        PosnicPro.customers.saleFields(false);
                        $('#sales_new_customer_state').val(data.state);
                        $('#sales_new_customer_country').val(data.country);
                        $('#sales_new_customer_gst_type').val(data.gst_type);
                        $('#sales_new_customer_gst_number').val(data.gst_number);
                        $(".infobar-settings-sidebar-overlay").css({"background": "transparent", "position": "initial"});
                        $("#infobar-settings-sidebar-customer").removeClass("sidebarshow");
                        hasher.changed.active = true; //enable changed signal
                    }
                    if (PosnicPro.action === 'add') {
                        PosnicPro.customers.customersTable('customers');
                        $('#show_last_created_customer').show();
                        let customerId = data.customer_id || data._id || data.id;
                        let path = '#/customers/' + customerId;
                        $('#last_created_customer').attr('href', path);
                    }
                    if (PosnicPro.action === 'edit') {
                        $(".infobar-settings-sidebar-overlay").css({"background": "transparent", "position": "initial"});
                        $("#infobar-settings-sidebar-customer").removeClass("sidebarshow");
                        let customerRecord = [];
                        customerRecord.push({name: data.name, phone: data.phone, email: data.email, address: data.address});
                        db.customerDisplay.put({id: '1', 'clear': 'no', 'get': 'no', customer: customerRecord});
                        hasher.setHash('customers');
                    }
                    $('.customer-trigger').val('');
                    loader.find(".loadingSpinner:first").remove();
                    /*This function call for updating customername.json,getcustomers.json file */
                    PosnicPro.alert(response.type, response.message);
                } else {
                    PosnicPro.alert(response.type, response.message);
                }
            }, function (xhr) {
                var response = jQuery.parseJSON(xhr.responseText);
                PosnicPro.alert(response.type, response.message);
            });
            return false;
        }
    },
    /*To display the customer details form in customer view page*/
    viewCustomer: function (id) {
        const request = {};
        const route = currentHash;
        const branch = PosnicPro.local.get('branch_id_set');
        PosnicPro.customers.detailRequest = request;
        const spinner = $("<div class='loadingSpinner'></div>").appendTo($(".loader-view-customer"));
        const current = () => {
            spinner.remove();
            return request === PosnicPro.customers.detailRequest && route === currentHash &&
                branch === PosnicPro.local.get('branch_id_set');
        };
        PosnicPro.get('customers/' + id, function (response) {
            if (!current()) return;
            if (response.type === 'success') {
                PosnicPro.record_id = id;
                PosnicPro.customers.viewCustomerData(response);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            if (current()) PosnicPro.alert('error', xhr.responseJSON?.message || PosnicPro.i18n.t('lang_error', 'Error'));
        });
    },
    viewCustomerData: function (response) {
        $('#v-pills-customer').addClass('show active');
        $(".infobar-settings-sidebar-overlay").css({"background": "rgba(0,0,0,0.4)", "position": "fixed"});
        $("#infobar-settings-sidebar-customer-details").addClass("sidebarview");

        let url = currentHash.split('/');
        const report = url[0] === 'customerreport';
        const credit = response.data.partial_balance === true;
        $('#history-customer-name').text(response.data.name || '');
        $('#customer-transaction-tab').toggle(report || credit);
        $('#customer-closed-tab').toggle(credit);
        const activeTab = report ? 'customer-transaction-tab' : 'customer-detail-tab';
        $('#customer-detail-tab,#customer-sale-tab,#customer-transaction-tab,#customer-closed-tab').each(function () {
            const active = this.id === activeTab;
            $(this).toggleClass('active', active).attr('aria-selected', String(active));
            $('#' + this.getAttribute('aria-controls')).toggleClass('active show', active);
        });
        const data = response.data;
        $('#customer_view_partialBalance').text(credit ? PosnicPro.i18n.t('lang_yes', 'Yes') : PosnicPro.i18n.t('lang_no', 'No'));
        PosnicPro.customers.detailWallet(data._id || data.id, report);
        $('#view_transactiondetails').data('current_page', 1);
        if (report) PosnicPro.transactiondetails.transactiondetailsTable();
        $('#customer_view_phone_icon').attr('href', 'tel:' + data.phone);
        $('#customer_view_email_icon').attr('href', 'mailto:' + data.email);
        $.each(data, function (key, val) {
            if (val === '') {
                $('#customer_view_' + key).text('');
                $('#customer_view_' + key + '_icon').hide();
            } else {
                $('#customer_view_' + key + '_icon').show();
                $('#customer_view_' + key).text(val);
            }
        });
        const displayDate = value => value && Number.isFinite(Date.parse(value)) ? PosnicPro.convertDate(value) : '—';
        $('#customer_view_created_date').text(displayDate(data.created_date));
        $('#customer_view_updated_date').text(displayDate(data.updated_date));
        $('.indian-gstr').hide();
        if (PosnicPro.local.get('gst_action') === 'enable' && data.gst === 'enable') {
            $('.indian-gstr').show();
        }
        PosnicPro.customers.renderLoyalty(data._id || PosnicPro.record_id);
    },
    // The customer document alone cannot establish the currency of earlier
    // deposits. Reuse the authorized counter read only while Details is visible.
    detailWallet: function (id, report) {
        const field = $('#customer_viewBalance').attr('role', 'status').text('—');
        const tab = $('#customer-detail-tab').off('.walletBalance');
        const route = currentHash;
        const branch = PosnicPro.local.get('branch_id_set');
        const t = (key, fallback) => PosnicPro.i18n.t(key, fallback);
        const reset = () => field.removeData('balanceRead').text('—');
        const load = () => {
            reset();
            if (!id || !branch || currentHash !== route || PosnicPro.local.get('branch_id_set') !== branch) return;
            const needsReview = t('lang_needs_review', 'Needs review');
            if (report && !$('#history-mismatch').prop('hidden')) {
                field.text(needsReview);
                return;
            }
            const request = {};
            field.data('balanceRead', request).text(t('lang_loading_3', 'Loading…'));
            const current = () => field.data('balanceRead') === request && currentHash === route &&
                PosnicPro.local.get('branch_id_set') === branch;
            const failed = xhr => {
                if (!current()) return;
                field.text(xhr?.status === 409 ? needsReview : t('lang_about_unavailable', 'Unavailable'));
                if (xhr?.status && xhr.status < 500 && xhr.status !== 408) return;
                $('<button type="button" class="btn btn-outline-primary d-block mt-1">')
                    .text(t('lang_retry', 'Retry')).on('click', () => {
                        if (!current()) return;
                        field.attr('tabindex', '-1').trigger('focus');
                        load();
                    }).appendTo(field);
            };
            PosnicPro.get({ url: 'customers/transactionDetails', quietStatuses: [403, 409],
                data: { history: 'checkout', customer_id: id, branch: [branch] }
            }, response => {
                if (!current()) return;
                const { wallet, currencyDigits, currencyCode, currencySymbol } = response?.data || {};
                const unit = currencyCode || currencySymbol;
                if (response?.type !== 'success' || !Number.isFinite(wallet) || !Number.isInteger(currencyDigits) ||
                    currencyDigits < 0 || currencyDigits > 4 || !unit) return failed();
                let amount = wallet.toFixed(currencyDigits);
                try {
                    amount = new Intl.NumberFormat(PosnicPro.i18n.code().replace('_', '-'), {
                        minimumFractionDigits: currencyDigits, maximumFractionDigits: currencyDigits
                    }).format(wallet);
                } catch { /* Keep the outlet precision if the locale is unavailable. */ }
                field.empty().append($('<bdi dir="ltr">').text(unit + ' ' + amount));
            }, failed);
        };
        tab.on('shown.bs.tab.walletBalance', load).on('hide.bs.tab.walletBalance', reset);
        if (!report) load();
    },
    /* Show the customer's points balance and tier, if loyalty is on for the branch. */
    renderLoyalty: function (customerId) {
        var row = $('#customer_view_loyalty_row');
        row.hide();
        $('#loyalty_customer_badge').empty();
        $('#loyalty_customer_next').empty();
        if (!customerId || !PosnicPro.loyalty) return;
        PosnicPro.loyalty.summary(customerId, function (s) {
            if (!s || !s.enabled) return; // loyalty off => leave the row hidden
            $('#loyalty_customer_badge').html(PosnicPro.loyalty.badgeHtml(s));
            if (s.nextTier && s.nextTier.needs > 0) {
                $('#loyalty_customer_next').text(s.nextTier.needs + ' points to ' + s.nextTier.name);
            } else {
                $('#loyalty_customer_next').text('Lifetime points: ' + (s.lifetime || 0));
            }
            row.show();
        });
    },
    /*Edit added customer in view customer page*/
    editCustomer: function (id) {
        PosnicPro.customers.saleFields(false);
        var loader = $(".loader-customer");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
            $('#customer_title').text(PosnicPro.i18n.t('lang_action_edit', 'Edit'));
            $('#customer_button_title').text(PosnicPro.i18n.t('lang_updatebtn_title', 'Update'));
        $(".infobar-settings-sidebar-overlay").css({"background": "rgba(0,0,0,0.4)", "position": "fixed"});
        $("#infobar-settings-sidebar-customer").addClass("sidebarshow");
        var params = {
            url: 'customers/getCustomerDetails',
            data: {
                id: id
            }
        };
        PosnicPro.get(params, function (response) {

            if (response.type === 'success') {
                data = response.data;
                PosnicPro.record_id = id;
                $('#customer_id').val(PosnicPro.record_id);
                PosnicPro.customers.showKenyanTaxNumber(data.gst_number);
                $('#customer_name').val(data.name);
                PosnicPro.customers.setPhone(data.phone);
                $('#customer_email').val(data.email);
                PosnicPro.customers.displayBirthday(data.date_of_birth);
                $('#customer_address').val(data.address);
                $('#customer_city').val(data.city);
                $('#customer_shared_phone').prop('checked', data.allow_shared_phone === true);
                $('#customer_country').val(data.country).trigger('change.select2');
                $('#customer_category').val(data.category_id).trigger("change");
                $('#customer_referrer_name').val(data.referrer_name);
                $('#customer_referrer_id').val(data.referrer_id);
                $('#partial_balance').prop("checked", data.partial_balance);
                PosnicPro.local.set('edit_customer_state', data.state);
                var countryDetail = $('#customer_country').select2("data");
                PosnicPro.customers.loadSelectCustomerState(countryDetail[0].element.attributes['data-setting-id'].value, 'edit', data.phone);

                $('.indian-gstr').hide();
                if (PosnicPro.local.get('gst_action') === 'enable' && data.gst === 'enable') {
                    $('.indian-gstr').show();
                    $("#customer_gst_type option[value='" + data.gst_type + "']").prop("selected", true);
                    $('#customer_gstin_number').val(data.gst_number);
                    $('#customer_company_name').val(data.company_name || '');
                    $('.customer-gstr-number').hide();
                    if (data.gst_type !== 'consumer') {
                        $('.customer-gstr-number').show();
                    }
                }
                loader.find(".loadingSpinner:first").remove();
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    walletError: function (xhr) {
        var response = xhr.responseJSON || {};
        var message = response.code === 'WALLET_HISTORY_MISMATCH'
            ? PosnicPro.i18n.t('lang_wallet_mismatch', response.message)
            : response.message || PosnicPro.i18n.t('lang_unavailable', 'Unavailable');
        if (response.code === 'WALLET_CHANGED') message = PosnicPro.i18n.t('lang_refresh_balance', 'Refresh balance');
        if (response.code === 'WALLET_REMOVAL_FAILED') message = PosnicPro.i18n.t('lang_unavailable', 'Unavailable');
        PosnicPro.alert('error', message);
    },
    showTransaction: function (id) {
        // Never carry an amount or attachment into a different wallet.
        var customers = PosnicPro.customers;
        if ($('#customerTransaction_id').val() !== String(id) || customers._walletBranch !== PosnicPro.local?.get('branch_id_set')) {
            customers._walletBranch = PosnicPro.local?.get('branch_id_set');
            customers._walletDraft = {};
            PosnicPro.customers.transanctionClearForm();
        }
        var title = PosnicPro.customers._openDocId === String(id) ? $('#customers_doc .p-doc-title').text() : '';
        $('#transaction_title').text(title || PosnicPro.i18n.t('lang_newcustomer_title', 'Customer'));
        $("#customerTransaction_id").val(id);
        $("#infobar-settings-sidebar-transaction").addClass("sidebarshow");
        customers.walletBusy(Boolean(customers._walletPending?.has(String(id))));
    },
    walletBusy: function (busy) {
        var form = $('#transaction_add_list_form');
        form.attr('aria-busy', String(busy));
        form.find('#transactionSubmitForm, .infobar-settings-reset, #transaction_amount, #transaction_notes, #transaction_type, #transaction_date, #wallet-attach, #upload_file_transaction').prop('disabled', busy);
    },
    // The form displays the outlet clock. Never let the browser or server
    // interpret that clock in its own time zone.
    walletInstant: function (input) {
        const zone = PosnicPro.timeZone();
        if (!moment.tz.zone(zone)) return null;
        const value = input.value.trim();
        const wall = moment.utc(value, ['YYYY/MM/DD h:mm A', 'YYYY/MM/DD hh:mm A'], 'en', true);
        if (!wall.isValid()) return null;
        const clock = wall.valueOf();
        const offset = ms => moment.tz(ms, zone).utcOffset();
        // Test both sides of a transition. A clock gap has no possible
        // instant. A repeated hour needs an explicit, unambiguous choice.
        const offsets = new Set([offset(clock - 86400000), offset(clock + 86400000)]);
        const matches = Array.from(offsets, minutes => clock - minutes * 60000)
            .filter(ms => ms + offset(ms) * 60000 === clock);
        if (matches.length === 1) return new Date(matches[0]).toISOString();
        if (matches.length === 2 && value === input.dataset.outletClock) {
            const now = Date.now();
            const current = matches.find(ms => ms <= now && now < ms + 60000);
            if (current !== undefined) return new Date(current).toISOString();
        }
        return null;
    },
    walletDate: function (row, forExport = false) {
        const zone = PosnicPro.timeZone();
        const stamp = row.date || row.created_date || row.updated_date;
        if (!stamp || !moment.tz.zone(zone)) return row.string_date || '—';
        const instant = new Date(stamp);
        if (!Number.isFinite(instant.valueOf())) return '—';
        if (forExport) return moment(instant).tz(zone).locale('en').format('YYYY-MM-DD HH:mm Z');
        const locale = PosnicPro.i18n.code().replace('_', '-');
        const order = PosnicPro.local.get('dateformatset');
        const withTime = PosnicPro.local.get('timeformat') === 'enable';
        const key = JSON.stringify([locale, zone, order, withTime]);
        const customers = PosnicPro.customers;
        if (customers._walletClock?.key !== key) {
            const options = { timeZone: zone, calendar: 'gregory', day: '2-digit' };
            const numeric = ['yyyy/mm/dd', 'mm/dd/yyyy', 'dd/mm/yyyy'].includes(order);
            if (numeric) Object.assign(options, { month: '2-digit', year: 'numeric' });
            else if (order === 'D mm/dd') Object.assign(options, { weekday: 'short', month: '2-digit' });
            else {
                options.month = 'long';
                options.year = order === 'MM dd yyyy' ? 'numeric' : '2-digit';
                if (order !== 'MM dd yyyy' && order !== 'd MM yy') options.weekday = 'short';
            }
            customers._walletClock = {
                key, numeric,
                date: new Intl.DateTimeFormat(locale, options),
                time: withTime && new Intl.DateTimeFormat(locale, { timeZone: zone, hour: 'numeric', minute: '2-digit' })
            };
        }
        const clock = customers._walletClock;
        let date;
        if (clock.numeric) {
            const parts = clock.date.formatToParts(instant);
            const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
            date = order.replace(/yyyy|mm|dd/g, key => fields[{yyyy:'year', mm:'month', dd:'day'}[key]]);
        } else {
            date = clock.date.format(instant);
        }
        if (!clock.time) return date;
        return date + ' ' + clock.time.format(instant).replace(/\s/g, '\u00a0');
    },
    transaction: function (upload) {
        var customers = PosnicPro.customers;
        var form = $('#transaction_add_list_form');
        var id = $('#customerTransaction_id').val();
        var draft = customers._walletDraft;
        var branch = customers._walletBranch;
        var pending = customers._walletPending || (customers._walletPending = new Set());
        if (!id || pending.has(id) || branch !== PosnicPro.local?.get('branch_id_set')) return false;

        // Capture the validated entry before locking inputs. An upload must
        // never read a different customer's form when its reply arrives.
        var entry = PosnicPro.getFormData(form);
        const input = $('#transaction_date')[0];
        if (input.value) {
            entry.date = customers.walletInstant(input);
            if (!entry.date) {
                $('#wallet-entry-warning').prop('hidden', false).text(PosnicPro.i18n.t('lang_wallet_time_check',
                    'Check the branch date and time. Choose a time that occurs once.') + ' · ' + PosnicPro.timeZone());
                input.focus();
                return false;
            }
        }
        var image = upload === true ? new FormData(form[0]) : null;
        if (image && entry.date) image.set('date', entry.date);
        $('#wallet-entry-warning').prop('hidden', true).empty();
        pending.add(id);
        customers.walletBusy(true);

        function current() {
            return customers._walletDraft === draft && branch === PosnicPro.local?.get('branch_id_set');
        }
        function finish() {
            pending.delete(id);
            if ($('#customerTransaction_id').val() === id) customers.walletBusy(false);
            return current();
        }
        function failed(xhr) {
            if (!finish()) return;
            var response = xhr.responseJSON;
            if (response?.code === 'WALLET_HISTORY_MISMATCH' || response?.code === 'WALLET_UNIT_CONFLICT') {
                $('#wallet-entry-warning').prop('hidden', false)
                    .text(response.code === 'WALLET_UNIT_CONFLICT' ? PosnicPro.closesalesdetails.unitWarning()
                        : PosnicPro.i18n.t('lang_wallet_mismatch', response.message));
                if ($('#infobar-settings-sidebar-transaction').hasClass('sidebarshow')) $('#transaction_amount').trigger('focus');
            } else {
                customers.walletError(xhr);
            }
        }
        var params = {
            method: 'POST',
            url: 'customers/transaction',
            quietStatuses: [409],
            data: image || JSON.stringify(entry)
        };
        if (image) {
            params.processData = false;
            params.contentType = false;
        }
        PosnicPro.request(params, function (response) {
            if (!finish()) return;
            if (response.type === 'success') {
                $('#customer_current_balance').val(response.data);
                customers.transanctionClearForm();
            }
            PosnicPro.alert(response.type, response.message);
        }, failed);
        return false;
    },
    transactionImageFormSubmit: function () {
        return PosnicPro.customers.transaction(true);
    },

    transactionValidForm: function () {
        // validate signup form on keyup and submit
        $("#transaction_add_list_form").validate({
            errorClass: 'error error_transaction',
            highlight: function (element, errorClass) {
                $(element).css("border-color", "#f9616d");
            },
            unhighlight: function (element, errorClass) {
                $(element).css("border-color", "#eae8e8");
            },
            rules: {
                date: {
                    required: true,
                    transactionDate: true
                },
                amount: {
                    required: true,
                    min: 1,
                    minlength: 1,
                    maxlength: 10
                },
                type: {
                    required: true
                }
            },
            messages: {
                date: {
                    required: "Choose a date",
                    commonDate: "Enter a valid date"
                },
                amount: {
                    required: "Enter the amount",
                    minlength: "Transaction amount must be at least 1 characters",
                    maxlength: "Transaction amount should not be more than 10 characters"
                },
                type: {
                    required: "Choose transaction type"
                }
            }
        });
        jQuery.validator.addMethod("transactionDate", function (value, element) {
            return this.optional(element) || Boolean(PosnicPro.customers.walletInstant(element));
        }, () => PosnicPro.i18n.t('lang_wallet_time_check',
            'Check the branch date and time. Choose a time that occurs once.') + ' · ' + PosnicPro.timeZone());
        $("#transaction_add_list_form").submit(function (event) {
            event.preventDefault();
            if ($('#transaction_add_list_form').valid()) {            // checks form for validity
                if (this.getAttribute("aria-busy") === "true") return;
                if ($('#transaction_value_check').val() !== '') {
                    PosnicPro.customers.transactionImageFormSubmit();
                } else {
                    $('#transaction_image').val('category.svg');
                    PosnicPro.customers.transaction();
                }

            }

        });
    },
    transanctionClearForm: function () {
        $('#transaction_add_list_form')[0].reset();
        $('#wallet-entry-warning').prop('hidden', true).empty();
        $('#transaction_notes').html('');
        $('#transaction_image_upload').prop('hidden', true).removeAttr('src');
        $('#wallet-file-name').empty();
        $('#transaction_image, #transaction_value_check, #get_transaction_image_value, #upload_file_transaction').val('');
        $('.error_transaction').css('display', 'none');
        PosnicPro.commonDate();
    },
    resetEditButton: function (id) {
        PosnicPro.customers.editCustomer(id);
    },
    addCustomerButton: function () {
        PosnicPro.customers.saleFields(window.location.hash === '#/sales/customers/new');
        PosnicPro.customers.showKenyanTaxNumber('');
        var loader = $(".loader-customer");
        loader.find(".loadingSpinner:first").remove();
            $('#customer_title').text(PosnicPro.i18n.t('lang_new_title', 'Add'));
            $('#customer_button_title').text(PosnicPro.i18n.t('lang_save_title', 'Save'));
        $('#customer_id').val('');
        PosnicPro.customers.displayBirthday('');
        $('#customers_new .alert').remove();

        (PosnicPro.local.get('gst_action') === 'enable') ? $('.indian-gstr').show() : $('.indian-gstr').hide();
        $('.customer-gstr-number').hide();
        $('#show_last_created_customer').hide();
    },
    gstFields: function () {
        $('.customer-gstr-number').hide();
        if ($('#customer_gst_type').val() !== 'consumer') {
            $('.customer-gstr-number').show();
        }
    },
    customerClearForm: function () {
        PosnicPro.customers.loadSelectCustomerState(PosnicPro.local.get('countryid'), 'clear');
        $('#customer_add_form')[0].reset();
        PosnicPro.customers.displayBirthday('');
        $('#customer_country').val(PosnicPro.local.get("country_setting")).trigger('change.select2');
        PosnicPro.local.set('edit_customer_state', PosnicPro.local.get("state_setting"));
        $('#customer_city').val(PosnicPro.local.get("city_setting") || "");
        $('.error_customer').css('display', 'none')
    },
    loadSelectCustomerState: function (id, action, savedPhone) {
        var stateSelect = $('#customer_state');
        var request = (PosnicPro.customers.stateRequest || 0) + 1;
        PosnicPro.customers.stateRequest = request;
        var selectedState = action === 'edit' ? PosnicPro.local.get('edit_customer_state') :
            (action === 'add' || action === 'clear') ? PosnicPro.local.get('state_setting') : '';
        // Older tills stringify missing address fields in local storage. Do
        // not turn those placeholders into selectable or submitted regions.
        selectedState = String(selectedState ?? '').trim();
        if (selectedState === 'null' || selectedState === 'undefined') selectedState = '';
        var params = {
            url: 'setting/getJSONState',
            data: {id: id}
        };
        PosnicPro.get(params, function (response) {
            if (PosnicPro.customers.stateRequest !== request) return;
            stateSelect.empty();
            stateSelect.append(new Option('', ''));
            (response.data.stateJsonArray || []).forEach(function (state) {
                stateSelect.append(new Option(state, state));
            });
            var match = Array.from(stateSelect[0].options).find(function (option) { return option.value.trim().toLowerCase() === selectedState.toLowerCase(); });
            if (!match && selectedState) stateSelect.append(new Option(selectedState, selectedState));
            stateSelect.val(match ? match.value : selectedState).trigger('change.select2');
            (PosnicPro.customers.customer_phone || { setCountry: function () {} }).setCountry(response.data.countrySortName);
            if (action === 'edit' && savedPhone !== undefined) PosnicPro.customers.setPhone(savedPhone);
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    validForm: function () {

        $("#customer_add_form").validate({
            errorClass: 'error error_customer',
            highlight: function (element, errorClass) {
                $(element).css("border-color", "#f9616d");
            },
            unhighlight: function (element, errorClass) {
                $(element).css("border-color", "#eae8e8");
            },
            rules: {
                name: {
                    required: true,
                    minlength: 3,
                    maxlength: 250,
                    cname: true
                },
                address: {
                    minlength: 3,
                    maxlength: 500
                },
                email: {
                    email: true,
                    emailExt: true,
                    maxlength: 250
                },
                phone: {
                    minlength: 3,
                    maxlength: 20,
                    customer_phone_number: true
                },
                city: {
                    city: true,
                    maxlength: 20
                },
                gstin_number: {
                    required: true,
                    customersGst: true,
                    minlength: 15,
                    maxlength: 15
                }
            },
            messages: {
                name: {
                    required: "Enter the customer name",
                    minlength: "Customer name must be at least 3 characters",
                    maxlength: "Customer name should not be more than 250 characters"
                },
                address: {
                    minlength: "Customer address must be at least 3 characters",
                    maxlength: "Address is too Long !"
                },
                email: {
                    maxlength: "Email should not be more than 250 Characters"
                },
                phone: {
                    customer_phone_number: "Enter a valid phone number",
                    minlength: "Use at least 3 characters",
                    maxlength: "Use no more than 20 characters"
                },
                city: {
                    maxlength: "Customer city should not be more than 20 digits"
                },
                gstin_number: {
                    required: "Enter a valid GSTIN",
                    minlength: "Gstr must be Atleast 15 Characters long",
                    maxlength: "Gstr should not be more than 15 digits"
                }
            }
        });
        jQuery.validator.addMethod("customer_phone_number", function (phone_number, element) {
            // If the field is empty, allow it to be valid
            if (!phone_number) {
                return true;  // Allow blank phone number
            }
            var input = PosnicPro.customers.customer_phone;
            // Validation must not put the international prefix back into the visible field.
            return !!input && input.isValidNumber() === true;

        }, "Enter a valid phone number");
        jQuery.validator.addMethod("customersGst", function (value, element) {
            return this.optional(element) || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(value);
        }, "Enter a valid GSTIN");

        $("#customer_add_form").submit(function (event) {
            event.preventDefault();
            if ($('#customer_add_form').valid()) {            // checks form for validity
                PosnicPro.customers.customer();
            }
        });
    }
};
PosnicPro.customerdetails = {

    customerdetailsTable: function (type) {
        PosnicPro.appendReportTableBody('customerdetails');
        var loader = $(".loader-customeractivity");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        var table = $('#view_customerdetails');
        if ($('a#view_customers_page').hasClass('active')) {
            var branch = [];
            branch.push(PosnicPro.local.get("branch_id_set"));
        } else {
            var branch = $("#customer_branch_value").val()
        }
        if (type === 'customerreportexport') {
            var per_page = table.data('total');
        } else {
            var current_page = table.data('current_page');
            var per_page = $('#view_customerdetails_per_page').val();
        }
        let customer_id = currentHash.split('/');
        var data = {
            page: current_page,
            limit: per_page,
            customer_id: customer_id[1],
            branch: branch
        };
        var params = {
            url: 'sales/customerSaleDetails',
            data: data
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                if (type !== 'customerreportexport') {
                    table.data('total', response.data.table.data.total);
                    table.data('total_pages', response.data.table.data.total_pages);
                    table.data('current_page', response.data.table.data.current_page);
                    table.data('per_page', response.data.table.data.per_page);
                    PosnicPro.paging(response.data.table.data.total_pages, response.data.table.data.current_page);
                    table.children('tbody').text('');
                    $('#view_customerdetails_total,.customer_details_noofsale').text(response.data.table.data.total);
                    var row_total = (table.data('current_page') - 1) * table.data('per_page') + 1;
                    $('#view_customerdetails_page_total').text(row_total);
                    var page_totals = (table.data('current_page') - 1) * table.data('per_page');
                    $('#view_customerdetails_page_perpage_total').text(page_totals + response.data.table.data.list.length);
                    var currency = PosnicPro.local.get('currencySign');
                    var rowTotal = response.data.table.data.total;
                    if (rowTotal === 0) {
                        $('.customeractivity_content').hide();
                        $('#customeractivity_img_hide').show();

                    } else {
                        $('#customeractivity_img_hide').hide();
                        $('.customeractivity_content').show();
                    }
                    var process_class = "badge badge-success-inverse";
                    var saleTotalValue = 0;
                    var returnTotalValue = 0;
                    var salesTotalQty = 0;
                    var returnTotalQty = 0;
                    for (var i = 0; i < response.data.table.data.list.length; i++) {
                        let row = response.data.table.data.list[i];
                        saleTotalValue += Number(row.items_total) || 0;
                        returnTotalValue += Number(row.items_return_total) || 0;
                        if (!row.sale_process || row.sale_process == 'Add' || row.sale_process == 'Edit') {
                            process_class = "badge badge-success-inverse";
                        } else if (row.sale_process == 'Edit') {
                            process_class = "badge badge-primary-inverse";
                        } else if (row.sale_process == 'PartialReturn') {
                            process_class = "badge badge-secondary-inverse";
                        } else {
                            process_class = "badge badge-danger-inverse";
                        }
                        let salesQty = 0;
                        $(row.items).each(function (key, val) {
                            salesQty += val.item_quantity;
                            salesTotalQty += val.item_quantity;
                        });
                        let returnQty = 0;
                        $(row.items_return).each(function (key, val) {
                            $(val.returnArray.returnValue).each(function (key, val) {
                                returnQty += val.item_quantity;
                                returnTotalQty += val.item_quantity;
                            });
                        });
                        let row_no = (table.data('current_page') - 1) * table.data('per_page') + i + 1;
                        let updateDate = PosnicPro.convertDate(row.string_date);
                        let trow = '<tr> <td scope="row" data-label="#">' + row_no + '</td> <td data-label="Sale">' + row.sales_id + '</td> <td class="export-date" data-label="Date">' + updateDate + '</td> <td class="text-center" data-label="Process"><span class="' + process_class + '">' + (row.sale_process || 'Add') + '</span></td> <td class="text-center text-danger" data-label="Return qty">' + returnQty + '</td> <td class="text-right text-danger" data-label="Return total">' + (/^[A-Z]{3}$/.test(row.currencyCode || '') ? row.currencyCode : currency) + '&nbsp;' + (Number(row.items_return_total) || 0).toFixed(Number.isInteger(row.currencyDigits) && row.currencyDigits >= 0 && row.currencyDigits <= 4 ? row.currencyDigits : 2) + '</td><td class="text-center text-success" data-label="Qty">' + salesQty + '</td><td class="text-right text-success" data-label="Total">' + (/^[A-Z]{3}$/.test(row.currencyCode || '') ? row.currencyCode : currency) + '&nbsp;' + (Number(row.items_total) || 0).toFixed(Number.isInteger(row.currencyDigits) && row.currencyDigits >= 0 && row.currencyDigits <= 4 ? row.currencyDigits : 2) + '</td></tr>';
                        $('#view_customerdetails').children('tbody').append(trow);
                        $('span.number').number(true, 2);
                    }
                    $('.customer_details_totalsale').html(salesTotalQty);
                    $('.customer_details_totalreturn').html(returnTotalQty);
                    // Prefer the server's COMPLETE totals for this customer (over
                    // all their sales), not a sum of just the loaded page which
                    // under-counts once there is more than one page. Round to 2dp.
                    var custSaleTotal =
                        response.data.total && response.data.total.length
                            ? Number(response.data.total[0])
                            : saleTotalValue;
                    var custReturnTotal =
                        response.data.return_total && response.data.return_total.length
                            ? Number(response.data.return_total[0])
                            : returnTotalValue;
                    $('.customer_details_saletotalvalue').html(custSaleTotal.toFixed(2));
                    $('.customer_details_returntotalvalue').html(custReturnTotal.toFixed(2));
                    // Complete totals grouped by saved bill currency.
                    if (Array.isArray(response.data.currency_totals)) {
                        const formatTotals = field => response.data.currency_totals.map(group => {
                            const label = /^[A-Z]{3}$/.test(group.currencyCode || '') ? group.currencyCode : currency;
                            const digits = Number.isInteger(group.currencyDigits) && group.currencyDigits >= 0 && group.currencyDigits <= 4 ? group.currencyDigits : 2;
                            return label + ' ' + (Number(group[field]) || 0).toFixed(digits);
                        }).join(' · ') || currency + ' 0.00';
                        $('.customer_details_saletotalvalue').text(formatTotals('total'));
                        $('.customer_details_returntotalvalue').text(formatTotals('return_total'));
                    }
                    $('.customer_details_saletotalvalue, .customer_details_returntotalvalue')
                        .siblings('.display-currency').toggle(!Array.isArray(response.data.currency_totals));


                } else {
                    var customersalesreport = [];
                    data = response.data.table.data.list;
                    $(data).each(function (key, val) {
                        let salesQty = 0;
                        $(val.items).each(function (key, val) {
                            salesQty += val.item_quantity;
                        });
                        let returnQty = 0;
                        $(val.items_return).each(function (key, val) {
                            $(val.returnArray.returnValue).each(function (key, val) {
                                returnQty += val.item_quantity;
                            });
                        });
                        let date = PosnicPro.convertDate(val.string_date);
                        let process = val.sale_process || 'Add';
                        let saleId = val.sales_id;
                        let returnTotal = val.items_return_total;
                        let saleTotal = val.items_total;
                        customersalesreport.push({SalesId: saleId, Date: date, Process: process, NoOfReturn: returnQty, ReturnAmount: returnTotal, NoOfSale: salesQty, SaleAmount: saleTotal, Currency: /^[A-Z]{3}$/.test(val.currencyCode || '') ? val.currencyCode : (PosnicPro.local.get('currencySign') || '')});
                    });
                    PosnicPro.JSONToCSVConvertor(customersalesreport, 'customer-sales-reports', true);
                    PosnicPro.customerdetails.customerdetailsTable();
                }

            }
            loader.find(".loadingSpinner:first").remove();
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    customerdetailsreportexport: function (index) {
        var type = $(index).data('id');
        PosnicPro.customerdetails.customerdetailsTable(type);
    }
};

PosnicPro.transactiondetails = {
    removal: null,
    removing: false,
    entryDetails: function (row) {
        const standalone = !row.sale_id && !Number(row.pending) && !Number(row.sale_total);
        const description = row.receiptNumber
            ? [row.receiptNumber, row.description !== row.receiptNumber && row.description].filter(Boolean).join(' · ')
            : standalone && row.description === 'Add transaction'
            ? PosnicPro.i18n.t('lang_wallet_entry', 'Wallet entry') : row.description;
        const [tone, key, label] = row.receiptNumber && !row.amount ? ['primary', 'lang_sale_due', 'Sale - Due']
            : row.type === 'in' ? ['success', 'lang_credit_title', 'Credit']
            : row.type !== 'out' ? ['warning', 'lang_sale_due', 'Sale - Due']
            : row.sale_id ? ['info', 'lang_sale_debit', 'Sale - Debit']
            : ['danger', 'lang_debit_title', 'Debit'];
        return { standalone, description, tone, label: PosnicPro.i18n.t(key, label) };
    },
    previewWalletImage: function (trigger, url) {
        const restore = () => {
            if (trigger.isConnected) trigger.focus();
        };
        // SweetAlert v6 rejects its promise on Escape and on the close button.
        swal({
            imageUrl: url,
            imageAlt: PosnicPro.i18n.t('lang_image', 'Image'),
            showCloseButton: true,
            showConfirmButton: false,
            showCancelButton: false
        }).then(restore, restore);
    },
    walletImage: function (customerId, transactionId) {
        var branch = PosnicPro.local.get('branch_id_set');
        var trigger = $('<button>', { type: 'button', class: 'btn btn-link btn-sm' })
            .text(PosnicPro.i18n.t('lang_view', 'View'));
        trigger.on('click', function () {
            trigger.prop('disabled', true);
            PosnicPro.get({
                url: 'customers/transactionDetails',
                data: { customer_id: customerId, attachmentId: transactionId }
            }, function (response) {
                trigger.prop('disabled', false);
                if (!trigger[0].isConnected || branch !== PosnicPro.local.get('branch_id_set')) return;
                var image = response.data;
                if (image?.content && ['image/jpeg', 'image/png'].includes(image.type)) {
                    PosnicPro.transactiondetails.previewWalletImage(trigger[0], 'data:' + image.type + ';base64,' + image.content);
                }
            }, function () {
                trigger.prop('disabled', false);
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_unavailable', 'Unavailable'));
            });
        });
        return trigger;
    },
    firstPage: function () {
        $('#view_transactiondetails').data('current_page', 1);
        PosnicPro.transactiondetails.transactiondetailsTable();
    },
    transactiondetailsTable: function (type) {
        const exporting = type === 'transactionreportexport';
        const panel = $('#customer_transaction');
        const table = $('#view_transactiondetails');
        const route = currentHash;
        const outlet = PosnicPro.local.get('branch_id_set');
        const request = {};
        panel.data('historyRequest', request);
        panel.find('.wallet-review').remove();
        const spinner = $("<div class='loadingSpinner'></div>").appendTo(panel.find('.loader-transactionactivity'));
        const current = () => {
            spinner.remove();
            return panel.data('historyRequest') === request && currentHash === route &&
                outlet === PosnicPro.local.get('branch_id_set');
        };
        // Keep keyboard focus inside this report when Retry disappears.
        if (panel.find('#history-retry button').is(':focus')) $('#customer-transaction-tab').trigger('focus');
        panel.find('#history-retry').prop('hidden', true);
        // The server checks report read, financials, outlets and wallet consistency
        // on both requests. A missing client report flag is common for owners.
        const exportButton = panel.find('[data-id="transactionreportexport"]');
        // A partial ledger may contain plausible rows and attachments. Do not
        // offer them as the current report, even if the conflict arrived on export.
        const showConflict = (unit = false, difference) => {
            const conflict = panel.find('#history-mismatch');
            $('#customer_viewBalance').removeData('balanceRead').text(PosnicPro.i18n.t('lang_needs_review', 'Needs review'));
            conflict.find('lang').prop('hidden', unit);
            conflict.find('.wallet-unit-warning').remove();
            panel.find('dl,#history-title').toggleClass('d-none', unit);
            if (unit) {
                const warning = $('<div class="wallet-unit-warning">').appendTo(conflict);
                const t = (key, fallback) => PosnicPro.i18n.t(key, fallback);
                const entry = difference?.entry;
                const currentUnit = difference?.outlet;
                if (entry && currentUnit) {
                    $('<strong>').text(t('lang_currency_title', 'Currency') + ' · ' +
                        t('lang_needs_review', 'Needs review')).appendTo(warning);
                    const pair = $('<div class="d-flex flex-wrap">').appendTo(warning);
                    const precision = entry.code && entry.code === currentUnit.code &&
                        entry.digits !== currentUnit.digits;
                    const describe = (label, value) => {
                        const group = $('<div class="mt-2">').appendTo(pair);
                        $('<span>').text(label).appendTo(group);
                        const code = /^[A-Z]{3}$/.test(value.code) ? value.code : '';
                        const places = Number.isInteger(value.digits) && value.digits >= 0 && value.digits <= 4;
                        // Show a format mask, never an example that could be mistaken for a balance.
                        const mask = precision && places ? ' #' + (value.digits ? '.' + '0'.repeat(value.digits) : '') : '';
                        $('<bdi dir="ltr" class="mx-3 font-weight-bold">').text(
                            code && (!precision || places) ? code + mask : t('lang_about_unavailable', 'Unavailable')
                        ).appendTo(group);
                    };
                    describe(t('lang_wallet_entry', 'Wallet entry'), entry);
                    describe(t('lang_outlet', 'Outlet'), currentUnit);
                    if (difference.canReview) {
                        PosnicPro.transactiondetails.openWalletReview(panel, current, route, outlet, t);
                    } else if (difference.canCompare) {
                        PosnicPro.transactiondetails.compareWalletUnits(panel, current, route, outlet, t, entry.code, currentUnit.code);
                    }
                } else warning.text(PosnicPro.closesalesdetails.unitWarning());
            }
            const restoreFocus = exportButton.is(':focus');
            table.children('tbody').empty();
            table.data('total', 0);
            panel.find('dd bdi').text('—');
            panel.find('#transactionactivity_img_hide,.transactionactivity_content').hide();
            panel.find('#history-mismatch,#history-retry').prop('hidden', false);
            exportButton.prop('hidden', true);
            if (restoreFocus) panel.find('#history-retry button').trigger('focus');
        };
        if (!exporting) {
            exportButton.prop('hidden', true);
            panel.find('dl,#history-title').removeClass('d-none');
            panel.find('#history-mismatch').prop('hidden', true).find('.wallet-unit-warning').remove();
            PosnicPro.appendReportTableBody('customertransactiondetails', '#view_transactiondetails');
            table.children('tbody').empty();
            panel.find('dd bdi').text('—');
            panel.find('#transactionactivity_img_hide,.transactionactivity_content').hide();
        }
        const headings = [null, 'lang_date_title', 'lang_description_title', 'lang_type_title',
            'lang_wallet_amount', 'lang_paid', 'lang_balance_due_2', 'lang_total_title', 'lang_image', 'lang_action'];
        table.find('thead th').each(function (index) {
            if (headings[index]) this.textContent = PosnicPro.i18n.t(headings[index], this.textContent.trim());
        });
        if ($('a#view_customers_page').hasClass('active')) {
            var branch = [];
            branch.push(PosnicPro.local.get("branch_id_set"));
        } else {
            var branch = $("#customer_branch_value").val()
        }
        if (type === 'transactionreportexport') {
            var per_page = table.data('total');
        } else {
            var current_page = table.data('current_page');
            var per_page = $('#view_transactiondetails_per_page').val()
        }
        let customer_id = currentHash.split('/');
        var data = {
            history: exporting ? 'csv' : 'view',
            invoices: '1',
            page: current_page,
            limit: per_page,
            customer_id: customer_id[1],
            branch: branch
        };
        var params = {
            quietStatuses: [409],
            url: 'customers/transactionDetails',
            data: data
        };
        PosnicPro.get(params, function (response) {
            if (!current()) return;
            if (response.code === 'WALLET_UNIT_CONFLICT') return showConflict(true, response.data?.walletCurrencyConflict);
            if (response.data?.wallet_mismatch || response.code === 'WALLET_HISTORY_MISMATCH') return showConflict();
            if (response.type === 'success') {
                if (type !== 'transactionreportexport') {
                    table.data('total', response.data.table.data.total);
                    table.data('total_pages', response.data.table.data.total_pages);
                    table.data('current_page', response.data.table.data.current_page);
                    table.data('per_page', response.data.table.data.per_page);
                    panel.find('.previous').prop('disabled', table.data('current_page') <= 1);
                    panel.find('.next').prop('disabled', table.data('current_page') >= table.data('total_pages'));
                    table.children('tbody').text('');
                    $('#view_transactiondetails_total,.item_details_noofsale').text(response.data.table.data.total);
                    var row_total = (table.data('current_page') - 1) * table.data('per_page') + 1;
                    $('#view_transactiondetails_page_total').text(row_total);
                    var page_totals = (table.data('current_page') - 1) * table.data('per_page');
                    $('#view_transactiondetails_page_perpage_total').text(page_totals + response.data.table.data.list.length);
                    var currency = PosnicPro.local.get('currencySign');
                    var rowTotal = response.data.table.data.total;
                    if (rowTotal === 0) {
                        $('.transactionactivity_content').hide();
                        $('#transactionactivity_img_hide').show();

                    } else {
                        $('#transactionactivity_img_hide').hide();
                        $('.transactionactivity_content').show();
                    }
                    const digits = PosnicPro.sales?.currencyDigits ?? 2;
                    const amount = value => currency + ' ' + Number(value).toFixed(digits);
                    for (let i = 0; i < response.data.table.data.list.length; i++) {
                        let row = response.data.table.data.list[i];
                        let salesPending = row.pending !== undefined ? row.pending : 0.00;
                        let saleTotal = row.sale_total !== undefined ? row.sale_total : 0.00;
                        const deleteTransaction = '<button type="button" data-module="customers" data-access="delete" ' +
                            'class="btn btn-link text-danger wallet-remove p-2"><i aria-hidden="true" class="feather icon-trash"></i></button>';
                        const deleteSaleTransaction = '<span data-module="customers" data-access="delete" data-toggle="tooltip" ' +
                            'title="Connected with sale" data-t-title="lang_connected_with_sale" class="mobile_tooltip text-secondary">' +
                            '<i class="feather icon-link"></i></span>';
                        let row_no = (table.data('current_page') - 1) * table.data('per_page') + i + 1;
                        const { standalone, description, tone, label } = PosnicPro.transactiondetails.entryDetails(row);
                        const type = $('<span>').addClass('badge badge-' + tone + '-inverse').text(label)[0].outerHTML;
                        let trash = (row.sale_id !== '') ? deleteSaleTransaction : deleteTransaction;
                        let connect = (row.sale_id !== '') ? '<span class="badge badge-secondary mx-1"><lang class="lang_sale_bill">Sale Bill</lang></span>' : '';
                        const trow = '<tr><td scope="row">' + row_no + '</td><td class="entry-date">' + connect +
                            '</td><td class="entry-note text-center"></td><td class="text-left">' + type +
                            '</td><td class="entry-amount text-center"></td><td class="entry-paid text-center"></td>' +
                            '<td class="entry-pending text-center"></td><td class="entry-total text-center"></td>' +
                            '<td class="text-center wallet-image"></td><td class="text-center">' + trash + '</td></tr>';
                        $('#view_customer_transaction_details, #view_transactiondetails').children('tbody').each(function () {
                            const tr = $(trow).appendTo(this);
                            tr.find('.entry-date').prepend($('<bdi>').text(PosnicPro.customers.walletDate(row)));
                            tr.find('.entry-note').text(description || '');
                            tr.find('.entry-amount').append($('<bdi dir="ltr">').text(row.invoiceOnly || (row.receiptNumber && !row.amount) ? '—' : (row.type === 'out' ? '−' : '+') + amount(row.amount)));
                            tr.find('.entry-paid').text(standalone || row.sale_total == null ? '—' : amount(saleTotal - salesPending));
                            tr.find('.entry-pending').text(standalone ? '—' : amount(salesPending));
                            tr.find('.entry-total').text(standalone || row.sale_total == null ? '—' : amount(saleTotal));
                            const removeLabel = PosnicPro.i18n.t('lang_delete_transaction', 'Delete Transaction');
                            tr.find('.wallet-remove').attr({ title: removeLabel, 'aria-label': removeLabel + ' ' + row_no })
                                .on('click', event => PosnicPro.transactiondetails.removeTransactionDetails(row._id, event.currentTarget));
                            const cell = tr.find('.wallet-image');
                            if (row.has_wallet_image) {
                                cell.append(PosnicPro.transactiondetails.walletImage(row.customer_id, row._id));
                            } else if (row.transaction_image && row.transaction_image !== 'category.svg') {
                                const image = $('<img>', { src: row.transaction_image, width: 30, height: 20, alt: '' });
                                $('<button>', { type: 'button', class: 'btn btn-link btn-sm',
                                    'aria-label': PosnicPro.i18n.t('lang_view', 'View') })
                                    .append(image).on('click', function () {
                                        PosnicPro.transactiondetails.previewWalletImage(this, row.transaction_image);
                                    }).appendTo(cell);
                            }
                        });
                        $('span.number').number(true, 2);

                    }

                    const { pending, wallet, can_export } = response.data;
                    exportButton.prop('hidden', can_export !== true);
                    const due = wallet < 0 && pending >= 0 ? pending - wallet : pending;
                    for (const key of ['wallet', 'in', 'out', 'pending', 'due']) {
                        panel.find('.transaction_details_' + key).text(amount(key === 'due' ? due : response.data[key]));
                    }
                } else {
                    const exported = response.data.table.data;
                    if (!exported.total || exported.list.length !== exported.total) {
                        panel.find('#history-retry').prop('hidden', false);
                        return;
                    }
                    const transactioncustomerreport = exported.list.map(row => {
                        const { standalone, description, label } = PosnicPro.transactiondetails.entryDetails(row);
                        const pending = Number(row.pending || 0);
                        const total = Number(row.sale_total || 0);
                        return {
                            Date: PosnicPro.customers.walletDate(row, true),
                            Description: description,
                            Type: label,
                            wallet: row.invoiceOnly || (row.receiptNumber && !row.amount) ? null : row.type === 'out' ? -Number(row.amount || 0) : Number(row.amount || 0),
                            Paid: standalone || row.sale_total == null ? null : total - pending,
                            Pending: standalone ? null : pending,
                            Total: standalone || row.sale_total == null ? null : total
                        };
                    });
                    PosnicPro.JSONToCSVConvertor(transactioncustomerreport, 'transaction-customer-reports', true);
                }
            } else {
                panel.find('#history-retry').prop('hidden', false);
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            if (!current()) return;
            panel.find('#history-retry').prop('hidden', false);
            if (xhr.responseJSON?.code === 'WALLET_UNIT_CONFLICT') return showConflict(true, xhr.responseJSON?.data?.walletCurrencyConflict);
            if (xhr.responseJSON?.code === 'WALLET_HISTORY_MISMATCH') return showConflict();
            PosnicPro.alert('error', xhr.responseJSON?.message || PosnicPro.i18n.t('lang_about_unavailable', 'Unavailable'));
        });
    },
    compareWalletUnits: function (panel, current, route, outlet, t, from, to) {
        const retry = panel.find('#history-retry');
        const label = t('lang_ecb_reference', 'Check ECB reference rate');
        const open = $('<button type="button" class="wallet-review btn mx-1 my-1">')
            .text(label).attr({ 'aria-controls': 'wallet-review-rows', 'aria-expanded': 'false' }).prependTo(retry);
        const body = $('<div class="wallet-review my-2" id="wallet-review-rows" hidden>').insertAfter(retry);
        let sequence = 0;
        const close = () => {
            sequence++;
            body.empty().prop('hidden', true);
            open.text(label).attr('aria-expanded', 'false').trigger('focus');
        };
        open.on('click', () => {
            if (!body.prop('hidden')) return close();
            if (!current()) return;
            const token = ++sequence;
            const active = () => token === sequence && body[0].isConnected && current();
            open.text(t('lang_close', 'Close')).attr('aria-expanded', 'true');
            const status = $('<div role="status" tabindex="-1" class="p-2">')
                .text(t('lang_loading_3', 'Loading…')).appendTo(body.empty().prop('hidden', false));
            status.trigger('focus');
            const failed = () => {
                if (active()) status.text(label + ' · ' + t('lang_about_unavailable', 'Unavailable'));
            };
            PosnicPro.get({
                url: 'customers/transactionDetails', quietStatuses: [403, 409],
                data: { history: 'reference', branch: [outlet], customer_id: route.split('/')[1], from, to },
            }, response => {
                if (!active()) return;
                const ref = response.data?.reference;
                if (!ref || ref.from !== from || ref.to !== to || !Number.isFinite(ref.rate) || ref.rate <= 0 ||
                    !/^\d{4}-\d\d-\d\d$/.test(ref.date)) return failed();
                let rate = String(ref.rate);
                try {
                    rate = new Intl.NumberFormat(PosnicPro.i18n.code().replace('_', '-'),
                        { maximumSignificantDigits: 7 }).format(ref.rate);
                } catch { /* Fall back to the original decimal representation. */ }
                status.empty();
                $('<bdi class="d-block font-weight-bold" dir="ltr">').text('1 ' + from + ' ≈ ' + rate + ' ' + to).appendTo(status);
                const source = $('<bdi class="d-block" dir="auto">').text(t('lang_ecb_source', 'European Central Bank') + ' ').appendTo(status);
                $('<time class="text-nowrap" dir="ltr">').attr('datetime', ref.date).text(ref.date).appendTo(source);
                $('<span>').text(t('lang_ecb_notice', 'Calculated from free ECB rates for comparison only. No money is converted.')).appendTo(status);
            }, failed);
        });
        body.on('keydown', event => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close();
        });
    },
    openWalletReview: function (panel, current, route, outlet, t) {
        const retry = panel.find('#history-retry');
        const label = t('lang_view_details', 'View details');
        const open = $('<button type="button" class="wallet-review btn mx-1 my-1">')
            .text(label).attr({ 'aria-controls': 'wallet-review-rows', 'aria-expanded': 'false' })
            .prependTo(retry);
        const body = $('<div class="wallet-review my-2" id="wallet-review-rows" hidden>').insertAfter(retry);
        let sequence = 0;
        const close = () => {
            sequence++;
            body.empty().prop('hidden', true);
            open.text(label).attr('aria-expanded', 'false').trigger('focus');
        };
        const read = page => {
            if (!body[0].isConnected || !current()) return;
            const token = ++sequence;
            const pageLabel = t('lang_page', 'Page') + ' ' + page;
            open.text(t('lang_close', 'Close')).attr('aria-expanded', 'true');
            const status = $('<div class="p-2 font-weight-bold" role="status" tabindex="-1">')
                .text(t('lang_loading_3', 'Loading…')).appendTo(body.empty().prop('hidden', false));
            status.trigger('focus');
            const fresh = () => sequence === token && body[0].isConnected && current();
            const failed = xhr => {
                if (!fresh()) return;
                status.text(t('lang_transaction_history', 'Transaction History') + ' · ' +
                    t('lang_about_unavailable', 'Unavailable'));
                // A changed ledger or lost access requires a fresh report.
                // Only a transient read failure may repeat this exact page.
                if (xhr?.status && xhr.status < 500 && xhr.status !== 408) return;
                const again = $('<button type="button" class="btn btn-outline-primary my-2">')
                    .text(t('lang_retry', 'Retry') + ' · ' + pageLabel)
                    .on('click', () => { if (fresh()) read(page); }).appendTo(body);
                if (document.activeElement === status[0]) again.trigger('focus');
            };
            PosnicPro.get({
                url: 'customers/transactionDetails', quietStatuses: [403, 409],
                data: { history: 'review', branch: [outlet], customer_id: route.split('/')[1], page },
            }, response => {
                if (!fresh()) return;
                const rows = response.data?.entries;
                if (!Array.isArray(rows) || response.data.page !== page) return failed();
                status.text(t('lang_read_only', 'Read only') + ' · ' + t('lang_currency_title', 'Currency') +
                    ' · ' + t('lang_about_unavailable', 'Unavailable'));
                const grid = $('<table class="table table-sm mb-2">').attr('aria-label', t('lang_transaction_history', 'Transaction History'))
                    .css({ tableLayout: 'fixed', overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' })
                    .appendTo(body);
                const head = $('<tr>').appendTo($('<thead>').appendTo(grid));
                const credit = t('lang_credit_title', 'Credit');
                const debit = t('lang_debit_title', 'Debit');
                [t('lang_date_title', 'Date'), t('lang_type_title', 'Type'), t('lang_amount', 'Amount')]
                    .forEach((text, index) => $('<th scope="col">').text(text)
                        .css('text-align', index === 2 ? 'end' : 'start').appendTo(head));
                const list = $('<tbody>').appendTo(grid);
                let formatter;
                try {
                    formatter = new Intl.NumberFormat(PosnicPro.i18n.code().replace('_', '-'),
                        { maximumSignificantDigits: 21 });
                } catch { /* Preserve the raw number if the locale is unavailable. */ }
                for (const row of rows) {
                    const tr = $('<tr>').appendTo(list);
                    const cell = (value, align = 'start') => $('<td>').css('text-align', align)
                        .append($('<bdi>').text(value)).appendTo(tr);
                    cell(PosnicPro.customers.walletDate(row));
                    cell(row.type === 'in' ? credit : row.type === 'out' ? debit : '—');
                    cell(Number.isFinite(row.amount) ? formatter?.format(row.amount) ?? String(row.amount) : '—', 'end');
                }
                if (!rows.length) $('<p>').text(t('lang_no_records', 'No Records')).appendTo(body);
                if (page > 1 || response.data.more) {
                    const nav = $('<div class="d-flex flex-wrap align-items-center justify-content-center">').appendTo(body);
                    const step = (title, target, disabled) => $('<button type="button" class="btn btn-outline-primary my-1">')
                        .text(title).prop('disabled', disabled).on('click', () => read(target)).appendTo(nav);
                    step(t('lang_previous', 'Previous'), page - 1, page === 1);
                    $('<span class="mx-2">').text(pageLabel).appendTo(nav);
                    step(t('lang_next', 'Next'), page + 1, !response.data.more);
                }
            }, failed);
        };
        open.on('click', () => body.prop('hidden') ? read(1) : close());
        body.on('keydown', event => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close();
        });
    },
    transactiondetailsreportexport: function (index) {
        var type = $(index).data('id');
        PosnicPro.transactiondetails.transactiondetailsTable(type);
    },
    removeTransactionDetails: function (id, trigger) {
        const state = PosnicPro.transactiondetails;
        if (state.removal || state.removing) return;
        const route = currentHash;
        const branch = PosnicPro.local.get('branch_id_set');
        const current = () => route === currentHash && branch === PosnicPro.local.get('branch_id_set');
        const dialog = $('#delete_transaction_modal');
        const request = { id, customer_id: route.split('/')[1] };
        const cancel = dialog.find('.modal-footer [data-dismiss]');
        const proceed = dialog.find('.modal-footer button[onclick]');
        const row = $(trigger).closest('tr');
        // Both customer report templates use this confirmation. Keep the
        // signed amount isolated from translated dates and mixed-direction names.
        const t = (key, fallback) => PosnicPro.i18n.t(key, fallback);
        dialog.attr({ 'aria-labelledby': 'wallet-remove-title', 'aria-describedby': 'wallet-remove-summary' });
        dialog.find('.modal-title').attr('id', 'wallet-remove-title').text(t('lang_delete_transaction', 'Delete Transaction'));
        cancel.removeClass('btn-outline-danger').addClass('border text-body px-3').text(t('lang_cancel', 'Cancel'));
        proceed.removeClass('btn-outline-primary').addClass('btn-danger px-3').text(t('lang_delete', 'Delete'));
        const summary = $('<div id="wallet-remove-summary" class="wallet-removal-summary text-center mb-3">');
        const amount = $('<bdi dir="ltr" class="d-block h4 text-body mb-2">')
            .text(row.find('.entry-amount').text()).css('white-space', 'nowrap');
        summary.append(amount,
            $('<bdi class="d-block font-weight-bold">').text($('#history-customer-name').text()),
            $('<bdi class="d-block">').text(row.find('.entry-date').text()));
        dialog.find('.modal-body').prepend(summary);
        state.removal = { current, request, ready: false };
        proceed.prop('disabled', true);
        dialog.one('shown.bs.modal', () => {
            if (!state.removal || !current()) return dialog.modal('hide');
            state.removal.ready = true;
            proceed.prop('disabled', false);
            cancel.trigger('focus');
        }).one('hide.bs.modal', () => {
            state.removal = null;
        }).one('hidden.bs.modal', () => {
            summary.remove();
            if (!current()) return;
            if (trigger?.isConnected) trigger.focus();
            else $('#customer-transaction-tab').trigger('focus');
        }).modal('show');
    },
    deleteConfirmed: function () {
        const state = PosnicPro.transactiondetails;
        const pending = state.removal;
        if (!pending?.ready || state.removing) return;
        state.removal = null;
        $('#delete_transaction_modal').modal('hide');
        if (!pending.current()) return;
        state.removing = true;
        PosnicPro.delete({
            url: 'customers/deleteTransaction',
            data: JSON.stringify(pending.request)
        }, function (response) {
            state.removing = false;
            if (!pending.current()) return;
            if (response.type === 'success') {
                state.transactiondetailsTable();
                $('#customer-transaction-tab').trigger('focus');
            } else PosnicPro.alert(response.type, response.message);
        }, function (xhr) {
            state.removing = false;
            if (pending.current()) PosnicPro.customers.walletError(xhr);
        });
    }
};

PosnicPro.closesalesdetails = {
    partialy_checkbox: [],
    walletbalance: 0,
    fixedwalletbalance: 0,
    resetSettlement: function (mismatch) {
        const state = PosnicPro.closesalesdetails;
        clearTimeout(state.searchDelay);
        $('#wallet-find,#wallet-more').prop('hidden', true);
        $('#wallet-more').off('.wallet');
        $('#wallet-query').off('.wallet').val('').prop('disabled', false);
        $('#wallet-choices,#wallet-matches').empty();
        $('#listpayment').removeAttr('aria-busy');
        state.partialy_checkbox = [];
        state.fixedwalletbalance = state.walletbalance = 0;
        $('#walletsubmitbutton').prop('disabled', true).prop('hidden', true);
        $('#walletamount,#wallet-empty').prop('hidden', true);
        $('#wallet-selected,#listpayment').empty();
        $('.closedsale_details_wallet,#wallet-remaining').text('—');
        $('#settlement-mismatch').prop('hidden', !mismatch);
    },
    warn: function (message) {
        $('#walletamount').text(message).prop('hidden', false);
    },
    closesalesdetailsTable: function (manual = false) {
        const state = PosnicPro.closesalesdetails;
        const request = { route: currentHash, branch: PosnicPro.local.get('branch_id_set') };
        state.request = request;
        state.resetSettlement(false);
        const current = () => request === state.request && currentHash === request.route &&
            PosnicPro.local.get('branch_id_set') === request.branch;
        const list = $('#listpayment');
        const field = $('#wallet-query');
        const choices = $('#wallet-choices');
        const more = $('#wallet-more');
        const chosen = new Map();
        let rows = [];
        let revision = 0;
        let next = null;
        let browsing = false;
        let startingBalance, outlet;
        function load({ append = false, focus = false, wait = 0 } = {}) {
            if (!current() || request.saving) return;
            clearTimeout(state.searchDelay);
            const token = ++revision;
            const live = () => current() && token === revision;
            const search = field.val().trim();
            const after = append ? next : '';
            const previouslyShown = append ? rows.length : 0;
            list.attr('aria-busy', 'true');
            list.find('input').prop('disabled', true);
            $('#walletsubmitbutton,#wallet-more,#wallet-choices button').prop('disabled', true);
            const failed = () => {
                if (!live()) return;
                list.attr('aria-busy', 'false');
                state.warn(PosnicPro.i18n.t('lang_about_unavailable', 'Unavailable'));
                more.prop('disabled', !append);
            };
            const params = { url: 'customers/customerPaymentDetails', data: {
                customer_id: request.route.split('/')[1], browse: 1, search, after,
            } };
            const send = () => {
                if (!live()) return;
                PosnicPro.get(params, function (response) {
                    if (!live()) return;
                    if (response.type !== 'success') return failed();
                    const data = response.data;
                    if (data.wallet_mismatch) return state.resetSettlement(true);
                    if (data.wallet_unit_conflict) {
                        state.resetSettlement(false);
                        return state.warn(state.unitWarning());
                    }
                    if (startingBalance !== undefined && (startingBalance !== Number(data.wallet) ||
                        outlet?.currencyCode !== data.walletCurrency?.currencyCode ||
                        outlet?.currencyDigits !== data.walletCurrency?.currencyDigits ||
                        outlet?.currencySymbol !== data.walletCurrency?.currencySymbol)) {
                        state.resetSettlement(false);
                        state.warn(PosnicPro.i18n.t('lang_refresh_balance', 'Refresh balance'));
                        $('#wallet-refresh').trigger('focus');
                        return;
                    }
                    startingBalance = Number(data.wallet);
                    outlet = data.walletCurrency;
                    next = data.next;
                    rows = append ? rows.concat(data.sales) : data.sales;
                    const initial = !browsing;
                    browsing = browsing || rows.length > 10 || Boolean(next);
                    $('#wallet-find').prop('hidden', !browsing);
                    $('#walletamount').prop('hidden', true);
                    $('#wallet-matches').text(PosnicPro.i18n.t('lang_showing', 'Showing') + ' ')
                        .append($('<bdi>').text(rows.length));
                    more.prop('hidden', !next).prop('disabled', false);
                    list.attr('aria-busy', 'false').empty();
                    render(rows, initial && !manual && !browsing);
                    if ((focus || (manual && initial)) && $('#sale_closed').hasClass('active')) {
                        const input = list.find('input').slice(previouslyShown).filter(':enabled').first();
                        if (input.length) {
                            input.trigger('focus');
                            const top = input.closest('li')[0].getBoundingClientRect().top;
                            list[0].scrollTop += top - list[0].getBoundingClientRect().top;
                        } else if (browsing) field.trigger('focus');
                    } else if (!append) list.scrollTop(0);
                }, failed);
            };
            if (wait) state.searchDelay = setTimeout(send, wait);
            else send();
        }
        field.on('input.wallet', event => {
            if (!event.originalEvent?.isComposing) load({ wait: 170 });
        }).on('keydown.wallet', event => {
            if (event.originalEvent?.isComposing) return;
            if (event.key === 'Escape' && field.val()) {
                event.preventDefault();
                event.stopPropagation();
                field.val('');
                load();
            } else if (event.key === 'Enter' || event.key === 'ArrowDown') {
                event.preventDefault();
                if (list.attr('aria-busy') === 'true') load({ focus: true });
                else list.find('input:enabled').first().trigger('focus');
            }
        });
        more.off('.wallet').on('click.wallet', () => load({ append: true, focus: true }));
        load();

        function render(sales, autoSelect) {
            const wallet = startingBalance;
            const digits = outlet?.currencyDigits ?? PosnicPro.sales?.currencyDigits ?? 2;
            const factor = 10 ** digits;
            const sign = outlet?.currencySymbol ?? PosnicPro.local.get('currencySign') ?? '';
            const format = minor => (sign + ' ' + (minor / factor).toFixed(digits)).trim();
            const minor = value => Math.round(Number(value) * factor);
            const balance = minor(wallet);
            if (!Number.isSafeInteger(balance)) {
                state.resetSettlement(false);
                return state.warn(PosnicPro.i18n.t('lang_about_unavailable', 'Unavailable'));
            }
            state.fixedwalletbalance = Number(wallet);
            $('.closedsale_details_wallet').text(format(balance));
            $('#wallet-empty').prop('hidden', sales.length > 0);
            const options = [];
            let available = balance;
            function update() {
                const selected = Array.from(chosen.values());
                choices.empty();
                if (browsing) {
                    for (const item of selected) {
                        const remove = $('<button type="button" class="btn border text-body mx-1 my-1">')
                            .attr('aria-label', PosnicPro.i18n.t('lang_remove', 'Remove') + ' ' + item.name)
                            .append($('<bdi>').text(item.name), ' ×');
                        remove.on('click', () => {
                            chosen.delete(item.payment.id);
                            const visible = options.find(option => option.input.value === item.payment.id);
                            if (visible) visible.input.checked = false;
                            update();
                            field.trigger('focus');
                        });
                        choices.append(remove);
                    }
                }
                const total = selected.reduce((sum, item) => sum + item.due, 0);
                state.partialy_checkbox = selected.map(item => item.payment);
                state.walletbalance = (balance - total) / factor;
                $('#wallet-remaining').text(format(balance - total));
                $('#wallet-selected').text(total > 0 ? format(total) : '');
                $('#walletsubmitbutton').prop('hidden', !sales.length && !selected.length).prop('disabled', total <= 0 || total > balance);
            }
            for (const row of sales) {
                const due = minor(row.payment_pending);
                const eligible = !row.currencyChanged && Number.isSafeInteger(due) && due > 0;
                const item = { name: row.sales_id || row._id, due,
                    payment: { id: row._id, amount: row.payment_pending, paidamount: row.partial_balance } };
                if (chosen.has(row._id) && (!eligible || chosen.get(row._id).due !== due ||
                    chosen.get(row._id).payment.paidamount !== row.partial_balance)) {
                    chosen.delete(row._id);
                    state.warn(PosnicPro.i18n.t('lang_refresh_balance', 'Refresh balance'));
                }
                const selected = chosen.has(row._id) || (autoSelect && eligible && due <= available);
                if (selected) chosen.set(row._id, item);
                if (selected) available -= due;
                const label = $('<label class="d-flex align-items-center flex-wrap py-3 mb-0 border-bottom">');
                const input = $('<input type="checkbox" class="mx-2">').val(row._id)
                    .prop('checked', selected).prop('disabled', !eligible)[0];
                options.push({ input, due, eligible });
                const bill = $('<span class="flex-grow-1 mx-2">');
                bill.append($('<strong>').append($('<bdi>').text(row.sales_id || row._id)),
                    $('<bdi class="d-block">').text(PosnicPro.customers.walletDate({date: row.issued_at, string_date: row.date})));
                if (row.currencyChanged) {
                    bill.append($('<small class="d-block">').text(state.currencyWarning()));
                }
                label.append(input, bill);
                for (const [key, text, value] of [
                    ['lang_paid', 'Paid', row.partial_balance],
                    ['lang_balance_due_2', 'Amount due', row.payment_pending]
                ]) {
                    let amount = '—';
                    if (Number.isSafeInteger(minor(value))) {
                        amount = row.currencyChanged
                            ? ((row.currencyCode || row.currencySymbol || '') + ' ' + Number(value).toFixed(row.currencyDigits)).trim()
                            : format(minor(value));
                    }
                    label.append($('<span class="mx-3">').text(PosnicPro.i18n.t(key, text))
                        .append($('<strong class="d-block">').append($('<bdi dir="ltr">').text(amount))));
                }
                input.addEventListener('change', () => {
                    if (input.checked && due > Math.round(state.walletbalance * factor)) {
                        input.checked = false;
                        state.warn(PosnicPro.i18n.t('lang_not_enough_wallet_balance', 'Not enough wallet balance.'));
                    } else {
                        if (input.checked) chosen.set(row._id, item);
                        else chosen.delete(row._id);
                        $('#walletamount').prop('hidden', true);
                    }
                    update();
                });
                list.append($('<li>').append(label));
            }
            update();
            if (options.some(item => item.eligible) && !options.some(item => item.eligible && item.due <= balance)) {
                state.warn(PosnicPro.i18n.t('lang_not_enough_wallet_balance', 'Not enough wallet balance.'));
            }
        }
    },
    unitWarning: function () {
        return [PosnicPro.i18n.t('lang_wallet_balance_2', 'Wallet Balance'),
            PosnicPro.i18n.t('lang_currency_title', 'Currency'),
            PosnicPro.i18n.t('lang_about_unavailable', 'Unavailable')].join(' · ');
    },
    currencyWarning: function () {
        return PosnicPro.i18n.t('lang_refund_currency_check', 'Check the receipt currency and decimal places in Sales history.');
    },
    paymentClose: function () {

        const state = PosnicPro.closesalesdetails;
        const request = state.request;
        if (!request || request.route !== currentHash || request.branch !== PosnicPro.local.get('branch_id_set')) return false;
        if (state.partialy_checkbox.length === 0) {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_select_a_sale', 'Select a sale.'));
            return false;
        }
        let customer_id = currentHash.split('/');
        var params = {
            method: 'POST',
            url: 'sales/salesPaymentClose',
            quietStatuses: [409],
            data: JSON.stringify({
                "sales": PosnicPro.closesalesdetails.partialy_checkbox,
                "id": customer_id[1]
            })
        };
        if (request.saving || $('#listpayment').attr('aria-busy') === 'true') return false;
        request.saving = true;
        $('#walletsubmitbutton,#wallet-refresh,#listpayment input,#wallet-query,#wallet-more,#wallet-choices button').prop('disabled', true);
        const unlock = () => {
            request.saving = false;
            $('#wallet-refresh').prop('disabled', false);
        };
        PosnicPro.request(params, function (response) {
            unlock();
            if (request !== state.request || request.route !== currentHash ||
                request.branch !== PosnicPro.local.get('branch_id_set')) return;
            if (response.type === 'success') {
                PosnicPro.alert(response.type, response.message);
                PosnicPro.closesalesdetails.closesalesdetailsTable();
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            unlock();
            if (request !== state.request || request.route !== currentHash ||
                request.branch !== PosnicPro.local.get('branch_id_set')) return;
            if (xhr.responseJSON?.code === 'WALLET_HISTORY_MISMATCH') return state.resetSettlement(true);
            if (xhr.status === 409) {
                state.resetSettlement(false);
                const code = xhr.responseJSON?.code;
                if (code === 'WALLET_UNIT_CONFLICT') state.warn(state.unitWarning());
                else if (code === 'WALLET_CURRENCY_CHANGED') state.warn(state.currencyWarning());
                else state.warn(code === 'WALLET_FUNDS_CHANGED'
                    ? PosnicPro.i18n.t('lang_not_enough_wallet_balance', 'Not enough wallet balance.')
                    : PosnicPro.i18n.t('lang_refresh_balance', 'Refresh balance'));
                $('#wallet-refresh').trigger('focus');
                return;
            }
            if (!xhr.responseJSON?.message) {
                PosnicPro.alert('error', xhr.responseJSON?.message || PosnicPro.i18n.t('lang_about_unavailable', 'Unavailable'));
            }
        });
    }
};

$("#customers_new").on('shown.bs.modal', function () {
    $(this).find('#customer_name').focus();
});
$("#customer_gstin_number").keyup(function (event) {
    $('#customer_country').val('India');
    var stateOption = '';
    if ($(this).val().length === 2) {
        var params = {
            url: 'setting/getJSONGstState'
        };
        PosnicPro.get(params, function (response) {
            var gst = response.data['gststate'];
            $.each(gst, function (key, val) {

                if ($('#customer_gstin_number').val() === val.id) {
                    PosnicPro.customers.stateOption = val.value;
                    stateOption += '<option id="' + val.id + '" value="' + val.value + '">' + val.value + '</option>';
                    $('#customer_state').html(stateOption);
                }
            });
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    }
});
$("#customerSubmitForm").one('click', function () {
    PosnicPro.customers.validForm();
});
$('#customer_country').one('change', function () {
    var countrySelect = $('#customer_country');
    countrySelect.on('select2:select', function (e) {
        var data = e.params.data;
        PosnicPro.customers.loadSelectCustomerState(data.element.attributes['data-setting-id'].value, 'oneChange');
    });
});

$("#transactionSubmitForm").one('click', function () {
    PosnicPro.customers.transactionValidForm();
});

$('#wallet-attach').on('click', function () {
    document.getElementById('upload_file_transaction').click();
});

$('#upload_file_transaction').on('change', function () {
    var file = this.files[0];
    $('#transaction_image_upload').prop('hidden', true).removeAttr('src');
    $('#wallet-file-name').empty();
    $('#transaction_value_check').val('');
    if (!file) return;
    if (file.size >= 5242880 || !/\.(jpe?g|png)$/i.test(file.name) || !/^image\/(jpe?g|png)$/i.test(file.type)) {
        this.value = '';
        PosnicPro.alert('error', file.size >= 5242880
            ? PosnicPro.i18n.t('lang_file_size_should_be_less_than_5mb', 'File size should be less than 5 MB.')
            : 'JPG, JPEG, PNG');
        return;
    }
    $('#transaction_value_check').val(file.name);
    $('#wallet-file-name').text(file.name);
    var input = this;
    var reader = new FileReader();
    reader.onload = function () {
        if (input.files[0] === file) $('#transaction_image_upload').attr('src', reader.result).prop('hidden', false);
    };
    reader.readAsDataURL(file);
});

$(function () {
    $('#customer_referrer_name').autocomplete({
        deferRequestBy: 120,
            lookup: function (query, done) {
                var result = {};
                var suggestions = [];
                var params = {
                    url: 'customers/getCustomersAjaxList',
                    data: 'query=' + query
                };
                PosnicPro.get(params, function (response) {
                    if (response.suggestions.length > 0) {
                        suggestions: $.map(response.suggestions, function (dataItem) {
                            suggestions.push({"value": dataItem.name, "data": dataItem});
                        });
                    } else {
                        suggestions.push({value: $('#customer_referrer_name').val() + ' ', data: -1});
                    }
                    result["suggestions"] = suggestions;
                    done(result);
                }, function (xhr) {
                    var response = jQuery.parseJSON(xhr.responseText);
                    PosnicPro.alert(response.type, response.message);
                });
            },
            onSelect: function (suggestion) {
                $('#customer_referrer_id').val(suggestion.data.id);
            },
            autoSelectFirst: true,
            triggerSelectOnValidInput: false,
            formatResult: function (suggestion) {
                var phone = suggestion.data.phone;
                return '<div>' +
                        $.Autocomplete.formatResult(suggestion) +
                        '</div><span class="pull-right">' + phone + '</span>';
            }
    });

    PosnicPro.lazyPhoneInput('#customer_phone', PosnicPro.customers, 'customer_phone', {
        separateDialCode: true,
        preferredCountries: ['in'],
        utilsScript: "../static/script/js/utils.js"
    });
});

/*end*/

$(document).on('click', '#customers_list_rows tr.customers-row', function () {
    PosnicPro.customers.openDoc($(this).data('id'));
});
$(document).on('click', '#customers_filter_btn', function () {
    PosnicPro.customers.mountFilters(true);
    PosnicPro.listFilter.toggle('customers');
});
