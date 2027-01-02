/*
 * Tooltips are a hover concept, and a phone has no hover.
 *
 * What they delivered on touch devices instead: Bootstrap's sanitizer runs
 * the template through DOMParser once per CONSTRUCTION - a full throwaway
 * HTML document each time - and the modules re-initialise their tooltips on
 * every render. Measured on the owner's crash hunt: 240 documents
 * manufactured at boot, +160 per navigation cycle, on a tab iOS was already
 * killing for memory. Plus the classic stuck-tooltip-after-tap jank.
 *
 * One door: on a coarse-pointer device the whole plugin becomes a chainable
 * no-op, so every existing call site stays byte-identical and costs nothing.
 * Desktop keeps real tooltips. Popover is NOT gated - it can be legitimate
 * tap-driven UI (summernote's toolbars use it).
 */
(function () {
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches
        && window.jQuery && jQuery.fn.tooltip) {
        var real = jQuery.fn.tooltip;
        var noop = function () { return this; };
        noop.Constructor = real.Constructor;
        noop.noConflict = function () { jQuery.fn.tooltip = real; return noop; };
        jQuery.fn.tooltip = noop;
    }
})();

/*
 * The deferred panes (PAGE_SPLIT_ANALYSIS Option A, first slice).
 *
 * The build wraps every report pane in <template class="pane-defer"> -
 * parsed, never rendered, no standing DOM. Inflating replaces the template
 * with its own content, markup byte-identical to the old page, so every
 * selector and test downstream behaves as before.
 *
 * Desktop inflates everything right here, at core load - before any other
 * bundle file runs, which keeps desktop behaviour indistinguishable from
 * the pre-template page. A phone keeps the panes furled and inflates them
 * at ONE choke point: the first PosnicPro.lazy.load('reports') call - the
 * moment a report route is actually entered - which also runs before the
 * chunk's own top-level code can look for its markup.
 */
var __panesInflatedLate = false;
function __posnicInflatePanes() {
    document.querySelectorAll('template.pane-defer').forEach(function (tpl) {
        if (tpl.content && tpl.content.firstChild) {
            tpl.replaceWith(tpl.content);
        } else if (tpl.__paneHtml) {
            /* phone path: the pane lives as a STRING - parse it back into
               exactly the spot the template holds */
            tpl.insertAdjacentHTML('beforebegin', tpl.__paneHtml);
            tpl.__paneHtml = null;
            tpl.remove();
            __panesInflatedLate = true;
        } else {
            tpl.remove();
        }
    });
}

/*
 * A pane inflated after boot missed every boot-time BROADCAST: the branch
 * fill (setBranchDropdownOption writes every .load-select-branch select on
 * the page - the Day-End report's own filter among them), the tax fill,
 * the currency signs, the date pickers. The owner's first phone report
 * after the furl: "i dont see any details inside" - the report's guard
 * read its empty branch select and silently returned.
 *
 * So inflation owes a repair, and the branch fill must COMPLETE before a
 * report can run its guard - it is awaited inside the reports chunk's
 * load promise; the rest may land eventually.
 */
function __posnicRepairInflatedPanes() {
    if (!__panesInflatedLate) { return Promise.resolve(); }
    __panesInflatedLate = false;
    try { $('.display-currency').html(PosnicPro.local.get('currencySign') || ''); } catch (e) { }
    /* selects born after boot never met select2 - the branch setter calls
       .select2('val', ...) and select2 throws at uninitialised elements */
    try {
        $('select.select2').each(function () {
            if (!$(this).data('select2')) { $(this).select2(); }
        });
    } catch (e) { }
    try { PosnicPro.dashboard.datePicker(); } catch (e) { }
    try { PosnicPro.getBranchTaxList(); } catch (e) { }
    return new Promise(function (resolve) {
        var done = function () { resolve(); };
        try {
            PosnicPro.get('branches/getBranchList', function (response) {
                try {
                    if (response.type === 'success') {
                        PosnicPro.setBranchDropdownOption(response.data);
                    }
                } catch (e) { }
                done();
            }, done);
        } catch (e) { done(); }
    });
}
window.__posnicInflatePanes = __posnicInflatePanes;
if (!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches)) {
    __posnicInflatePanes();
} else {
    /*
     * The honest phone win is NODE MEMORY, and a template's content is
     * still 6,442 parsed nodes - display:none panes never had render
     * boxes to save. So on a phone the furled panes are demoted further:
     * each template keeps its pane as one STRING (bytes, roughly a tenth
     * of the same markup as live nodes) and the parsed fragment is
     * dropped for the collector. The empty template element stays as the
     * position marker; inflation parses the string back into place.
     */
    document.querySelectorAll('template.pane-defer').forEach(function (tpl) {
        tpl.__paneHtml = tpl.innerHTML;
        tpl.innerHTML = '';
    });
}

PosnicPro = {
    // Visibility only. The server checks permissions and branch scope on every operation.
    authority: Object.freeze({
        installationOwner: function (type) { return type === 'super_admin'; },
        admin: function (type) { return this.installationOwner(type) || type === 'admin'; },
        moduleAdmin: function (type) { return this.admin(type) || type === 'owner'; },
        manager: function (type) { return this.admin(type) || type === 'manager'; },
        storeManager: function (type) { return this.manager(type) || type === 'owner' || type === 'store_manager'; }
    }),
    /*
     * The address printed when a shop turns "Print URL" on.
     *
     * One spelling, because there are four print paths that can put it on
     * paper - silent A4, silent thermal, the browser's print frame, and the
     * register report - and a receipt extractor that has to decide whether to
     * add it. Four literals is four places to keep in step, and the thermal
     * path had already fallen out of step without anyone noticing.
     */
    BRAND_URL: 'https://www.posnic.com',
    config: [],
    modules: ['customers', 'suppliers', 'categories', 'items', 'users', 'branches', 'expenses', 'receivings', 'sales', 'registers'],
    record_url: null,
    record_id: null,
    action: 'add', // can be add or edit
    route_url: null,
    receiving_lineitems: [],
    install_step: [],
    rows_selected: [],
    receivings_checkbox: [],
    sales_checkbox: [],
    kothistory_checkbox: [],
    customers_checkbox: [],
    backup_rows_selected: [],
    suppliers_checkbox: [],
    categories_checkbox: [],
    customercategory_checkbox: [],
    items_checkbox: [],
    item_details_selected: [],
    users_checkbox: [],
    branches_checkbox: [],
    useBranchList: false,
    expenses_checkbox: [],
    stocklogs_checkbox: [],
    registers_checkbox: [],
    variants_checkbox: [],
    returnSalesExchange: 0,
    importAction: 0,
    countryOption: [],
    stateOption: [],
    dateOption: [],
    timezoneOption: [],
    currencyOption: [],
    customerviewdata: [],
    stateOptionId: 0,
    country: '',
    state: '',
    state_select_id: '',
    deleteConfirmation: false,
    roundoff: 0,
    routes: [],
    userACL: '',
    callbackRegistry: {
        name: '',
        arguments: ''
    },
    callbackfilter: {
        name: '',
        nameset: '',
        arguments: ''
    },
    configPaymentType: [],
    nextPage: function (index, element) {
        var module = $(index).data('id');
        var table = $('#view_' + module);
        var current_page = table.data('current_page');
        if ((current_page + 1) <= table.data('total_pages')) {
            table.data('current_page', current_page + 1);
            PosnicPro[module][module + element]('#view_' + module);
        }
    },
    previousPage: function (index, element) {
        var module = $(index).data('id');
        var table = $('#view_' + module);
        var current_page = table.data('current_page');
        if (current_page - 1 >= 1) {
            table.data('current_page', current_page - 1);
            PosnicPro[module][module + element]('#view_' + module);
        }
    },
    setPerPage: function (index, element) {
        let module = $(index).data('id');
        let table = $('#view_' + module);
        let per_page = $('#view_' + module + '_per_page').val();
        per_page = parseInt(per_page, 10) || 5;
        table.data('per_page', per_page);
        let total = table.data('total');
        let total_pages = table.data('total_pages');
        let current_page = table.data('current_page');
        if (parseInt(total) > (parseInt(per_page) * parseInt(total_pages))) {

            let count = parseInt(total) / parseInt(per_page);
            table.data('current_page', (parseInt(current_page) * 2) - 1);
        } else {
            if (parseInt(per_page) > (parseInt(total_pages) * 5)) {
                table.data('current_page', 1);
            } else if (parseInt(total_pages) === current_page) {
                let count = parseInt(total) / parseInt(per_page);
                table.data('current_page', parseInt(count) - 1);
            } else {
                let count = ((current_page * 5) / parseInt(per_page));
                table.data('current_page', Math.round(count));
            }
        }
        PosnicPro[module][module + element]('#view_' + module);
    },
    search: function (index, element) {
        var module = $(index).data('id');
        var table = $('#view_' + module);
        var field = $('#view_' + module + '_fields').val();
        var value = $('#view_' + module + '_input').val();
        var data = {};
        var daterange = $('#view_' + module + '_daterange').val();

        if (daterange !== '') {
            var fields = daterange.split('-');
            var start_date = fields[0];
            var end_date = fields[1];
            data['updated_date'] = { '$gte': start_date, '$lte': end_date };
        }
        if (value !== '') {
            var trimmedValue = value.trim();
            
            // Escape special regex characters
            var escapeRegex = function(string) {
                return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            };

            var tokens = trimmedValue.split(/\s+/).filter(function(t) { return t.length > 0; });
            
            if (tokens.length > 0) {
                // Create a regex that asserts all tokens are present
                // Pattern: (?=.*token1)(?=.*token2)
                var regexPattern = tokens.map(function(token) {
                    return '(?=.*' + escapeRegex(token) + ')';
                }).join('');
                
                data[field] = { '$regex': regexPattern, '$options': 'i' };
            }
        }

        table.data('current_page', 1);
        table.data('filters', JSON.stringify(data));
        PosnicPro[module][module + element]('#view_' + module);
        if (value === '') {
            $('.hide_value_filetr').hide();
            $('.view_' + module + '_filter_value').hide();
        }
    },

    /*
     * Is this list showing a filtered view, or all of it?
     *
     * An empty list means two completely different things and the difference
     * is invisible from the row count alone. "No items yet - add your first
     * item" told a shop with five thousand items, whose search happened to
     * match none of them, that their catalogue was empty. That is the same
     * failure quotes had: an answer that is confidently wrong is worse than no
     * answer, because it sends somebody looking for missing DATA instead of
     * fixing their SEARCH.
     *
     * search() is the one place a list's filters are set, so this reads what
     * that wrote rather than inspecting the inputs - a date range left in the
     * box but never applied is not a filter, and asking the inputs would count
     * it as one.
     */
    hasActiveFilters: function (module) {
        var raw = $('#view_' + module).data('filters');
        if (!raw) { return false; }
        if (typeof raw === 'object') { return Object.keys(raw).length > 0; }
        try {
            var parsed = JSON.parse(raw);
            return !!parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0;
        } catch (e) {
            /* Unparseable is not "filtered" - it is broken, and claiming a
               filter is active would hide every row behind a message about a
               search nobody can see or clear. */
            return false;
        }
    },

    /*
     * Put a list back to showing everything.
     *
     * dateRangefilterClear empties the INPUTS but leaves data('filters') and
     * never reloads, so on its own it makes the controls disagree with the
     * rows on screen until Apply is pressed again. An empty-state offering to
     * clear the search has to actually clear it.
     */
    clearListFilters: function (module) {
        var table = $('#view_' + module);
        $('#view_' + module + '_input').val('');
        $('.hide_value_filetr').hide();
        $('.view_' + module + '_filter_value').hide();
        table.data('filters', '');
        table.data('current_page', 1);
        var mod = PosnicPro[module];
        if (mod && typeof mod[module + 'Table'] === 'function') {
            mod[module + 'Table']('#view_' + module);
        }
    },

    filterClear: function (index) {
        var module = $(index).data('id');
        $('#view_' + module + '_input').val('');
        $('.hide_value_filetr').hide();
        $('.view_' + module + '_filter_value').hide();
    },

    filterDateClear: function (index) {
        var module = $(index).data('id');
        $('#view_' + module + '_daterange').removeClass('active-date');
        $('#view_' + module + '_daterange').val('');
        $('.hide_date_filetr').hide();
        $('.view_' + module + '_date_filter_value').hide();
        if ($('#view_' + module + '_daterange span').html() === 'All Time') {
            $('.daterange-timepicker-all:not(.report-period) span').html(PosnicPro.i18n.t('lang_all_time', 'All Time'));
            $('#view_' + module + '_daterange').val(moment().subtract(10, 'years').startOf('month').startOf('day').format('YYYY/MM/DD h:mm A') + ' - ' + moment().endOf('day').format('YYYY/MM/DD h:mm A'));
        } else {
            let startDate = $('#view_' + module + '_daterange').data('daterangepicker').startDate._d;
            let endDate = $('#view_' + module + '_daterange').data('daterangepicker').endDate._d;
            $('#view_' + module + '_daterange').val(moment(startDate).format('YYYY/MM/DD h:mm A') + ' - ' + moment(endDate).format('YYYY/MM/DD h:mm A'));
        }

    },

    filterReportClear: function (index) {
        var module = $(index).data('id');
        $('#view_' + module + '_report_input').val('');
        $('.hide_value_filetr').hide();
        $('.view_' + module + '_filter_value').hide();
    },

    filterReportDateClear: function (index) {
        var module = $(index).data('id');
        $('#view_' + module + '_report_daterange').removeClass('active-date');
        $('.hide_date_filetr').hide();
    },

    dateRangefilterClear: function (index) {
        var module = $(index).data('id');
        $('#view_' + module + '_input').val('');
        $('.hide_value_filetr').hide();
        $('.view_' + module + '_filter_value').hide();

        $('#view_' + module + '_daterange').removeClass('active-date');
        $('#view_' + module + '_daterange').val(moment().startOf('month').startOf('day').format('YYYY/MM/DD h:mm A') + ' - ' + moment().endOf('day').format('YYYY/MM/DD h:mm A'));
        $('.daterange-timepicker span').html('<span><lang class="lang_this_month">This Month</lang></span>&nbsp;&nbsp;<span  data-toggle="tooltip" data-placement="top" data-original-title="' + moment().startOf('month').startOf('day').format('YYYY/MM/DD h:mm A') + ' - ' + moment().endOf('day').format('YYYY/MM/DD h:mm A') + '"><i class="feather icon-help-circle setfeather_font"></i></span>');
        $('.daterange-timepicker').val(moment().startOf('month').startOf('day').format('YYYY/MM/DD h:mm A') + ' - ' + moment().endOf('day').format('YYYY/MM/DD h:mm A'));
        PosnicPro.dashboard.datePicker();
    },

    dateRangeAllfilterClear: function (index) {
        var module = $(index).data('id');
        $('#view_' + module + '_report_input').val('');
        $('.hide_value_filetr').hide();
        $('.view_' + module + '_filter_value').hide();

        var period = $(index).closest('.row_filter').find('.report-period');
        if (period.length) { period.triggerHandler('reportClear'); return; }
        $('#view_' + module + '_report_daterange').removeClass('active-date');
        $('#view_' + module + '_report_daterange').val(moment().startOf('month').startOf('day').format('YYYY/MM/DD h:mm A') + ' - ' + moment().endOf('day').format('YYYY/MM/DD h:mm A'));
        $('.daterange-timepicker-all:not(.report-period) span').html('<span><lang class="lang_this_month">This Month</lang></span>&nbsp;&nbsp;<span  data-toggle="tooltip" data-placement="top" data-original-title="' + moment().startOf('month').startOf('day').format('YYYY/MM/DD h:mm A') + ' - ' + moment().endOf('day').format('YYYY/MM/DD h:mm A') + '"><i class="feather icon-help-circle setfeather_font"></i></span>');
        $('.daterange-timepicker-all:not(.report-period)').val(moment().startOf('month').startOf('day').format('YYYY/MM/DD h:mm A') + ' - ' + moment().endOf('day').format('YYYY/MM/DD h:mm A'));
        PosnicPro.dashboard.datePicker();
    },

    changePlaceholder: function (index) {
        var module = $(index).data('id');
        var field_name = $('#view_' + module + '_fields :selected').text();
        if (typeof field_name === 'string') {
            field_name = field_name.replace(/\s+/g, ' ').trim();
        }
        $('#view_' + module + '_input').prop('placeholder', 'Enter ' + field_name);
    },
    /* Common request for all outgoing server calls */
    requestImage: function (method, params, data, type, callback) {
        // Keep multipart uploads on the same authentication and CSRF path as saves.
        return PosnicPro.request({
            url: params,
            method: method,
            data: data,
            processData: type,
            contentType: type
        }, callback);
    },
    setResponseData: function (fieldArray) {
        $.each(fieldArray, function (index, value) {
            $('#' + index).html(value);
        });
    },
    mongoIdToDate: function (id) {
        return new Date(parseInt(id.substring(0, 8), 16) * 1000);
    },
    isEmpty: function (str) {
        return (!str || 0 === str.length);
    },
    urlToArray: function (url) {
        var request = {};
        var pairs = url.substring(url.indexOf('?') + 1).split('&');
        for (var i = 0; i < pairs.length; i++) {
            if (!pairs[i])
                continue;
            var pair = pairs[i].split('=');
            request[decodeURIComponent(pair[0])] = decodeURIComponent(pair[1]);
        }
        return request;
    },
    alert: function (heading, text, hideAfter, position) {
        // More Toast details https://kamranahmed.info/toast#toast-head
        // 2500, down from 4500 (owner: "reduce auto close time") - a
        // confirmation is read in a glance; errors linger a little longer
        // because they carry something to act on.
        if (typeof hideAfter === 'undefined') {
            hideAfter = String(heading).toLowerCase() === 'error' ? 4000 : 2500;
        }
        position = typeof position === 'undefined' ? 'top-right' : position;
        var icon = heading === 'Information' || heading === 'Alert' ? 'info' : heading;
        icon = icon.toLowerCase();
        $('.jq-toast-wrap').removeClass("top-right bottom-right");
        /* Most of what lands here is the server's own sentence, printed as it
           arrived. say() answers it in this language when it knows it, and
           hands back the same English when it does not. */
        $.toast({
            heading: heading,
            text: PosnicPro.i18n.say(text),
            position: position,
            icon: icon,
            hideAfter: hideAfter,
            stack: 1
        });
    },
    checkoutCustomerFields: function (value) {
        const branch = PosnicPro.local.get('branch_id_set');
        if (!branch) return null;
        const key = 'checkout_customer_fields_' + branch;
        if (value !== undefined) PosnicPro.local.set(key, JSON.stringify(value));
        try {
            const saved = JSON.parse(PosnicPro.local.get(key) || 'null');
            return Array.isArray(saved) ? saved : null;
        } catch (_) { return null; }
    },
    defaultcustomerSet: function () {
        /*
         * A branch without a configured default customer sells to Walk-In -
         * fetching with an empty id is what threw "customer required" 400s
         * on every branch except the one that had a default set.
         */
        let customerDefaultData = null;
        try {
            customerDefaultData = JSON.parse(PosnicPro.local.get('defaultcustomer'));
        } catch (e) { return; }
        // Even with no stored id the server now answers: it finds or
        // creates this branch's Walk-in and heals the branch pointer.
        var requestedBranch = PosnicPro.local.get('branch_id_set');
        var defId = (customerDefaultData && customerDefaultData.customer_id) || '';
        var params = {
            url: 'setting/getDefaultCustomer',
            data: { checkout: '1', data: { customer: defId } }
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                if (requestedBranch !== PosnicPro.local.get('branch_id_set')) return;
                PosnicPro.checkoutCustomerFields?.(response.data.sales_customer_fields);
                var responseData = response.data.customer;
                PosnicPro.local.set('defaultcustomer', JSON.stringify(response.data['customer']));
                $('.default-customer-id').val(responseData['customer_id']);
                $('.default-customer-name').val(responseData['customer_name']);
                // Do not replace a customer typed or selected while this lookup was pending.
                if ($.trim($('#sales_new_customer_name').val() || '')) return;
                $('#sales_new_customer_id').val(responseData['customer_id']);
                $('#sales_new_customer_name').val(responseData['customer_name']);
                $('#sales_new_customer_address').val(responseData['customer_address']);
                $('#sales_new_customer_phone').val(responseData['customer_phone']);
                $('#sales_new_customer_email').val(responseData['customer_email']);
                $('#sales_new_customer_state').val(responseData['customer_state']);
                $('#sales_new_customer_country').val(responseData['customer_country']);
                $('#sales_new_customer_gst_type').val(responseData['customer_gst_type']);
                $('#sales_new_customer_gst_number').val(responseData['customer_gst_number']);
                $('#sales_new_customer_partial_balance').val(responseData['customer_partial']);
                $('#customer_current_balance').val(responseData['customer_balance']);
                PosnicPro.local.set('defaultcustomer_partial', responseData['customer_partial']);
                PosnicPro.local.set('customerName', responseData['customer_name']);
                PosnicPro.local.set('customerPhone', responseData['customer_phone']);
                PosnicPro.local.set('customerEmail', responseData['customer_email']);
                PosnicPro.local.set('customerAddress', responseData['customer_address']);
                var customerRecord = [];
                customerRecord.push({ name: responseData['customer_name'], phone: responseData['customer_phone'], email: responseData['customer_email'], address: responseData['customer_address'] });
                db.customerDisplay.put({ id: '1', 'clear': 'no', 'get': 'no', customer: customerRecord });
                // the fields arrive asynchronously - refresh the chip, or it
                // keeps showing whoever the previous sale was for
                if (PosnicPro.sales && PosnicPro.sales.updateCustomerChip) {
                    PosnicPro.sales.updateCustomerChip();
                }
            } else {
                // This branch simply has no default customer - Walk-In it is.
                // An error toast on every sale-page load taught nothing.
            }
        }, function () { /* same: absent default is a state, not an error */ });

        // When we are in the dedicated KOT sales edit flow (kotsales/{id}/edit
        // or kotorder/{id}/edit), keep the primary button label as "Update"
        // instead of resetting it back to "Save" so that the UI clearly
        // indicates an update action.
        var isKotEditFlow = (PosnicPro.sales && PosnicPro.sales.saleProcess === 'KOT' &&
            PosnicPro.kotorder && PosnicPro.kotorder.editSaleId);

        // Also recognize the kotorder/{id}/edit hash as part of the same KOT
        // edit flow to cover KOT History → table+pax → Next navigation.
        if (!isKotEditFlow && typeof window !== 'undefined' && window.location && window.location.hash) {
            var kotOrderHash = window.location.hash;
            if (kotOrderHash.indexOf('kotorder/') !== -1 && kotOrderHash.indexOf('/edit') !== -1) {
                isKotEditFlow = true;
            }
        }

        if (isKotEditFlow) {
            $('.changeSalesBtnText').text(PosnicPro.i18n.t('lang_updatebtn_title', 'Update'));
        } else {
            $('.changeSalesBtnText').text(PosnicPro.i18n.t('lang_save_title', 'Save'));
        }

    },
    defaultSupplierSet: function () {
        $('.changeReceivingText').text(PosnicPro.i18n.t('lang_save_title', 'Save'));
        let defaultsupplier = JSON.parse(PosnicPro.local.get('defaultsupplier'));
        if (!defaultsupplier)
            return;
        var params = {
            url: 'setting/getDefaultSupplier',
            data: { data: { supplier: defaultsupplier.supplier_id } }
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                var responseData = response.data.supplier;
                PosnicPro.local.set('defaultsupplier', JSON.stringify(response.data['supplier']));
                $('.default-supplier-id').val(responseData['supplier_id']);
                $('.default-supplier-name').val(responseData['supplier_name']);
                $('#receiving_add_supplier_id').val(responseData['supplier_id']);
                $('#receiving_add_supplier_name').val(responseData['supplier_name'])
                    .data('prefilled-default', {
                        id: responseData['supplier_id'],
                        name: responseData['supplier_name'],
                        phone: responseData['supplier_phone'] || ''
                    });
                $('#receiving_add_supplier_address').val(responseData['supplier_address']);
                $('#receiving_add_supplier_phone').val(responseData['supplier_phone']);
                $('#receiving_add_supplier_email').val(responseData['supplier_email']);
                $('#receiving_add_supplier_state').val(responseData['supplier_state']);
                $('#receiving_add_supplier_gst_type').val(responseData['supplier_gst_type']);
                $('#receiving_add_supplier_gst_number').val(responseData['supplier_gst_number']);
                $('#receiving_add_payment_mode').val('Cash');
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        });
    },
    /* Set Branches Select Dropdown wherever In branch Select*/
    getBranchDropdownOption: function () {
        PosnicPro.get('branches/getBranchList', function (response) {
            if (response.type === 'success') {
                var data = response.data;
                PosnicPro.setBranchDropdownOption(data);
                PosnicPro.offlineBranchRequest(response.offlineRequest);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        });
    },
    offlineBranchRequest: function (status) {
        var row = $('#offline_branch_request');
        row.remove();
        if (['available', 'queued', 'sent', 'declined'].indexOf(status) < 0) return;
        row = $('<li id="offline_branch_request" class="media dropdown-item">').insertBefore($('#logout').closest('li'));
        var launch = $('<button type="button" class="btn btn-link text-left">').appendTo(row);
        var cloud = document.defaultView.electronAPI && document.defaultView.electronAPI.cloud;
        var online = cloud && typeof cloud.openWebPOS === 'function';
        launch.text(online ? PosnicPro.i18n.t('lang_more_branches', 'More branches') : status === 'available' ? PosnicPro.i18n.t('lang_request_offline_branch', 'Request offline branch') : PosnicPro.i18n.t('lang_offline_branch_request', 'Offline branch request'));
        launch.on('click', function () {
            var dialog = $('<dialog aria-labelledby="offline-request-title">').appendTo(document.body);
            dialog.css({width: 'min(430px, 92vw)', padding: '24px', border: '1px solid #bad4ec', borderRadius: '12px', background: '#f6faff', color: '#153452'});
            $('<h4 id="offline-request-title">').text(online ? PosnicPro.i18n.t('lang_more_branches', 'More branches') : PosnicPro.i18n.t('lang_offline_branch_access', 'Offline branch access')).appendTo(dialog);
            if (online) {
                $('<p>').text(PosnicPro.i18n.t('lang_online_branch_help', 'Use another branch online without downloading it to this till. Check which account is signed in before choosing a branch.')).appendTo(dialog);
                var web = $('<button type="button" class="btn btn-outline-primary">').text(PosnicPro.i18n.t('lang_online_branch_launch', 'Open Web POS ↗')).appendTo(dialog);
                var message = $('<p role="status" class="mt-2">').appendTo(dialog);
                web.on('click', async function () {
                    if (web.prop('disabled')) return;
                    web.prop('disabled', true);
                    message.text(PosnicPro.i18n.t('lang_online_branch_check', 'Checking the linked shop…'));
                    var opened = false;
                    try { opened = await cloud.openWebPOS(); } catch (_) { /* Keep local billing available. */ }
                    message.text(opened ? PosnicPro.i18n.t('lang_continue_in_your_browser_sign_out_when_fin', 'Continue in your browser. Sign out when finished.') : PosnicPro.i18n.t('lang_could_not_open_web_pos_check_your_internet', 'Could not open Web POS. Check your internet connection and shop link.'));
                    web.prop('disabled', false);
                });
                $('<hr>').appendTo(dialog);
                $('<h5>').text(PosnicPro.i18n.t('lang_request_offline_access', 'Request offline access')).appendTo(dialog);
            }
            var form = $('<form>').appendTo(dialog);
            var info = $('<p role="status">').appendTo(form);
            var close = $('<button type="button" class="btn btn-light">').text(PosnicPro.i18n.t('lang_close_title', 'Close')).appendTo(form);
            close.on('click', function () { dialog[0].close(); });
            dialog.on('close', function () { dialog.remove(); });
            var refresh = $('<button type="button" class="btn btn-primary ml-2" hidden>').text(PosnicPro.i18n.t('lang_check_status', 'Check status')).appendTo(form);
            refresh.on('click', function () {
                refresh.prop('disabled', true);
                function failed() {
                    info.text(PosnicPro.i18n.t('lang_the_till_could_not_check_this_request_try', 'The till could not check this request. Try again.'));
                    refresh.prop('disabled', false);
                }
                PosnicPro.get('branches/getBranchList', function (r) {
                    refresh.prop('disabled', false);
                    if (!dialog[0].open) return;
                    if (r.offlineRequest === 'available') {
                        info.text(PosnicPro.i18n.t('lang_no_request_is_pending_reopen_this_menu_to', 'No request is pending. Reopen this menu to request another branch.'));
                        status = 'available';
                        if (!online) launch.text(PosnicPro.i18n.t('lang_request_offline_branch', 'Request offline branch'));
                        refresh.prop('hidden', true);
                        close.trigger('focus');
                    } else if (['queued', 'sent', 'declined'].indexOf(r.offlineRequest) >= 0) {
                        describe(r.offlineRequest);
                    } else failed();
                }, failed);
            });
            function describe(state) {
                refresh.prop('hidden', false);
                status = state;
                info.text(state === 'declined' ? PosnicPro.i18n.t('lang_branch_request_declined', 'The owner declined this request. Your current branches and registers are unchanged. You can request again when the 24-hour request period ends.') :
                    state === 'sent' ? PosnicPro.i18n.t('lang_branch_request_sent', 'Sent to the owner. Restart POS after approval to prepare the branch.') :
                    PosnicPro.i18n.t('lang_branch_request_queued', 'Queued on this till. It will send when sync is online.'));
                if (!online) launch.text(PosnicPro.i18n.t('lang_offline_branch_request', 'Offline branch request'));
            }
            if (status !== 'available') {
                describe(status);
            } else {
                info.text(PosnicPro.i18n.t('lang_branch_request_help', 'The owner must approve the branch and registers before any records download. Requests expire after 24 hours.'));
                var label = $('<label for="offline-request-name">').text(PosnicPro.i18n.t('lang_branch_name', 'Branch name')).insertBefore(close);
                var input = $('<input required maxlength="80" autocomplete="off" id="offline-request-name" class="form-control mb-3">').insertBefore(close);
                var submit = $('<button type="submit" class="btn btn-primary ml-2">').text(PosnicPro.i18n.t('lang_business_send_request', 'Send request')).appendTo(form);
                form.on('submit', function (event) {
                    event.preventDefault();
                    var name = input.val().trim();
                    if (!name || /[<>]/.test(name)) { info.text(PosnicPro.i18n.t('lang_enter_a_branch_name_without_angle_brackets', 'Enter a branch name without angle brackets.')); input.trigger('focus'); return; }
                    if (submit.prop('disabled')) return;
                    submit.prop('disabled', true);
                    function failed() {
                        info.text(PosnicPro.i18n.t('lang_could_not_confirm_this_request_reopen_pos', 'Could not confirm this request. Reopen POS to check for a pending request.'));
                        submit.prop('disabled', false);
                    }
                    PosnicPro.post({url:'users/offline-branch-request',data:JSON.stringify({label:name})}, function (r) {
                        if (r.type !== 'success' || !r.data) return failed();
                        label.remove(); input.remove(); submit.remove();
                        describe(r.data.status);
                        close.trigger('focus');
                    }, failed);
                });
            }
            dialog[0].showModal();
        });
    },
    // Select2 4.0.6 measures the whole dashboard twice per search box on
    // every selection update. With a selected branch it only needs an em
    // width. Keep its own sizing for placeholders and interactive search.
    prepareBranchSearch: function (select) {
        var widget = $(select).data('select2');
        var selection = widget && widget.selection;
        if (!selection || !selection.$search || !selection.resizeSearch || selection.branchSizing) return;
        var resize = selection.resizeSearch;
        selection.branchSizing = true;
        selection.resizeSearch = function () {
            var input = this.$search[0];
            if (input && input.getAttribute('placeholder') === '' && !input.value && input !== document.activeElement) {
                input.style.width = '0.75em';
                return;
            }
            return resize.apply(this, arguments);
        };
    },
    setBranchDropdownOption: function (data) {
        PosnicPro.renderBranchSwitcher(data);
        var allbranch = [];
        var branchOption = [];
        var dashboardBranchOption = [];
        var AllbranchOption = [];
        var addNewBranch = [];
        $('#change_branch_list').html('');
        $.each(data, function (index, Value) {
            allbranch.push(Value.id);
            branchOption += '<option selected="selected" value="' + Value.id + '" data-logo="' + Value.branch_image + '" >' + Value.branch_name + '</option>';
            dashboardBranchOption += '<option value="' + Value.id + '">' + Value.branch_name + '</option>';
            var branch_id = PosnicPro.local.get('branch_id_set');
            if (branch_id !== Value.id) {
                var change_branch_value = '<a href="#/branches/' + Value.id + '/change" class="dropdown-item" data-id="' + Value.id + '">' + Value.branch_name + '' +
                    '</a>';
                $('#change_branch_list').append(change_branch_value);
            }
        });
        if (allbranch.length > 1) {
            AllbranchOption += '<option name="selectall" value="' + allbranch + '">selectall</option><option name="removeall" value="' + allbranch + '">removeall</option>';
            $('.dropdown-cursor-pointer').attr("disabled", false).css({ cursor: 'pointer' });
            $('#dropdownMenuLink').addClass('dropdown-toggle');
            if (document.getElementById("dropdownMenuLink")) document.getElementById("dropdownMenuLink").disabled = false;
        } else if ($("#change_branch_list").is(":empty")) {
            $('.dropdown-cursor-pointer').attr("disabled", false).css({ cursor: 'auto' });
            $('#dropdownMenuLink').removeClass('dropdown-toggle');
            if (document.getElementById("dropdownMenuLink")) document.getElementById("dropdownMenuLink").disabled = true;
        }
        $('.row_filter .custom_search_input').each(function () {
            var input = $(this), bar = input.closest('.row_filter');
            var apply = bar.find('button[onclick*="PosnicPro.search("]').first();
            if (!apply.length || input.data('quickSearch')) return;
            var delay;
            input.data('quickSearch',true).parent().addClass('lf-legacy-primary');
            bar.find('select[id$="_fields"]').parent().addClass('lf-legacy-primary');
            function commit() {
                var module = apply.data('id');
                $('#view_' + module).data('current_page', 1);
                apply.trigger('click');
            }
            input.on('input',function () { clearTimeout(delay); delay=setTimeout(commit,250); })
                .on('keydown',function (e) { if(e.key==='Enter'){e.preventDefault();clearTimeout(delay);commit();} });
            bar.find('select[id$="_fields"]').on('change',function () { if(input.val()) commit(); });
        });
        $('.row_filter').each(function () {
            var bar = $(this), period = bar.find('.daterange-style').first();
            var apply = bar.find('button').filter(function(){return $(this).text().trim()==='Apply' || $(this).find('.lang_filter_title').length && !$(this).hasClass('click-action-button');}).last();

            if (!period.length || !apply.length || bar.data('reportChipsMounted')) return;
            if (!period.hasClass('report-period')) return;
            bar.data('reportChipsMounted',true);
            var quick = $('<div class="report-quick-days lf-applied" aria-live="polite">').insertAfter(bar);
            function paintPeriod() {
                var label = period.data('reportPeriod');
                quick.empty();
                function chip(caption, clear) {
                    $('<button type="button" class="btn btn-sm btn-light">').text(caption).append('<span class="lf-chip-remove" aria-hidden="true">×</span>')
                        .attr('aria-label','Remove '+caption).appendTo(quick).on('click',clear);
                }
                if (label && label !== 'All Time') chip(label,function(){ period.triggerHandler('reportClear'); });
                var customer = bar.find('#view_customer_report_input,#view_user_report_input,#view_supplier_report_input,#view_category_report_input');
                if (customer.length && bar.find('.customers_input_id,.users_input_id,.suppliers_input_id,.categories_input_id').val()) {
                    chip(customer.val(), function () { customer.val('').trigger('input'); });
                }
                if (bar.find('#purchase-report-search').length) {
                    var purchaseSupplier = $('#purchase-report-supplier');
                    if (purchaseSupplier.data('partyId')) chip(purchaseSupplier.data('partyLabel'), function () { purchaseSupplier.val('').trigger('input'); });
                }
                if (bar.find('#return-report-search').length) {
                    var query = $('#return-report-query'), supplier = $('#return-report-party'), sort = $('#return-report-sort');
                    function detailChip(caption, clear) {
                        chip(caption, clear);
                        quick.children().last().addClass('return-detail-chip');
                    }
                    if (query.val()) detailChip(query.val(), function () { query.val('').trigger('input'); });
                    if (supplier.data('partyId')) detailChip(supplier.val(), function () { supplier.val('').trigger('input'); });
                    if (sort.val() !== 'amount') detailChip(sort.find(':selected').text(), function () { sort.val('amount').trigger('change'); });
                }
                bar.find('.tb_filter select').each(function() {
                    var field = $(this), selected = field.find('option:selected'), options = field.find('option');
                    if (field.hasClass('load-branch')) {
                        var branches = options.filter(function(){return this.value && !this.name;});
                        if (branches.length < 2 || selected.length === branches.length || !selected.length) return;
                        chip(selected.map(function(){return this.text;}).get().join(', '),function(){
                            field.val(branches.map(function(){return this.value;}).get()).trigger('change');
                            applyChoices();
                        });
                    } else {
                        var baseline = options.filter(function(){return !this.value || this.value.toLowerCase() === 'all';}).first();
                        if (!baseline.length || !selected.length || baseline.is(':selected')) return;
                        chip(selected.text(),function(){field.val(baseline.val()).trigger('change'); applyChoices();});
                    }
                });

            }
            period.on('reportPeriodChanged',paintPeriod);
            paintPeriod();
            // Keep the active period and the report's existing selectors above the table.
            period.parent().addClass('lf-legacy-primary');
            var choices = bar.find('select').filter(function () { return $(this).closest('.tb_filter').length; });

            function applyChoices() {
                window.clearTimeout(bar.data('applyTimer'));
                bar.data('applyTimer',window.setTimeout(function () {
                    if (!bar.is(':visible')) return;
                    paintPeriod();
                    bar.closest('.page_loader').find('table').data('current_page',1);
                    apply.trigger('click');
                }, 0));
            }
            apply.on('click.reportChips', paintPeriod);
            choices.on('change.reportChips',paintPeriod);
            choices.on('select2:select.quickDays select2:unselect.quickDays', applyChoices);
            choices.filter(':not(.select2)').on('change.quickDays', applyChoices);
            period.on('apply.daterangepicker.quickDays',function(){
                paintPeriod();
                applyChoices();
            });
        });
        var listBranch = AllbranchOption.concat(branchOption);
        $('.branch-switch-control').prop('hidden', allbranch.length <= 1);
        $('.row_filter .load-branch, .row_filter .load-select-branch').closest('.tb_filter').toggleClass('single-branch-filter', allbranch.length <= 1);
        $('.row_filter:has(.report-period)').each(function () {
            var row = $(this);
            var widget = row.find('.tb_widget').first();
            if (!widget.length) return;
            var options = row.find('.tb_filter').filter(function () { return $(this).find('select').length > 0; });
            widget.prop('hidden', !options.not('.single-branch-filter').length);
            if (!options.length || widget.find('.lf-search-bar').length) return;
            var title = PosnicPro.i18n.t('lang_filter', 'Filter');
            var panel = $('<dialog class="lf-dialog lf-report-dialog">').attr('aria-label', title).appendTo(row);
            options.each(function () {
                var group = $(this), select = group.find('select').first();
                var label = select.attr('aria-label') || select.attr('data-placeholder') || title;
                group.removeClass('hide-button-action').removeAttr('style').appendTo(panel);
                var id = select.attr('id') || row.closest('.page_loader').attr('id') + '-option-' + group.index();
                select.attr('id', id);
                $('<label>').attr('for', id).text(label).prependTo(group);
            });
            var trigger = $('<button type="button">');
            widget.empty().addClass('lf-quick report-options-trigger');
            PosnicPro.listFilter.reportPopup(widget, panel, $(), trigger);
        });
        $('.load-branch[multiple], .load-select-branch[multiple]').each(function () {
            PosnicPro.prepareBranchSearch(this);
        });
        $('.load-branch').html(listBranch);
        $('.load-select-branch').html(branchOption);
        var branch_id = PosnicPro.local.get('branch_id_set');
        $('.display-current-branch').select2('val', [branch_id]);

        addNewBranch = '<option data-page="branches/new" class="page_url" value="true" data-t="lang_add_new_branch">Add New Branch</option>';
        if (PosnicPro.authority.installationOwner(PosnicPro.local.get('usertype'))) {
            var ChangeBranchOption = addNewBranch.concat(dashboardBranchOption);
        } else {
            var ChangeBranchOption = dashboardBranchOption;
        }
        $('#branch_name').html(ChangeBranchOption);
        var branch_id = PosnicPro.local.get('branch_id_set');
        $("#branch_name option[value='" + branch_id + "']").attr("selected", true);
        $(".select-current-branches").select2().val(branch_id).trigger("change");
    },
    renderBranchSwitcher: function (data) {
        var current = String(PosnicPro.local.get('branch_id_set') || '');
        var list = $('#header_branch_options').empty();
        var seen = {};
        var branches = (data || []).filter(function (branch) {
            var id = String(branch.id || '');
            if (!id || seen[id]) return false;
            seen[id] = true;
            return true;
        });
        $('#header_branch_switcher').prop('hidden', branches.length < 2 || (typeof billingWindowId !== 'undefined' && !!billingWindowId));
        $('#header_current_branch').text(PosnicPro.local.get('branchname') || 'Branch');
        branches.forEach(function (branch) {
            var active = String(branch.id) === current;
            if (active) $('#header_current_branch').text(branch.branch_name);
            var item = $('<button type="button" class="dropdown-item" style="white-space:normal"></button>')
                .text(branch.branch_name || 'Branch').prop('disabled', active).toggleClass('active', active);
            if (active) item.attr('aria-current', 'true');
            item.on('click', function () { PosnicPro.branches.showChange(String(branch.id)); });
            list.append(item);
        });
        PosnicPro.bindHeaderFilter('branch', $('#header_branch_button'), list, 'button');
    },
    bindHeaderFilter: function (name, trigger, list, selector) {
        var search = $('#header_' + name + '_search');
        var menu = $('#header_' + name + '_list');
        var empty = $('#header_' + name + '_empty');
        var actions = name === 'add';
        function available() {
            var items = list.children(selector);
            return actions ? items.filter(':visible').not('[hidden]') : items.not('[hidden]');
        }
        function filterItems() {
            var query = search.val().trim().toLowerCase();
            list.children(selector).each(function () {
                var excluded = !this.textContent.trim().toLowerCase().includes(query);
                // Only the permission and feature owners may change an action's hidden state.
                if (actions) $(this).toggleClass('add-filtered', excluded);
                else this.hidden = excluded;
            });
            empty.prop('hidden', available().length > 0);
            menu.scrollTop(0);
        }
        function resetFilter() {
            search.val('');
            filterItems();
        }
        if (search.length) {
            filterItems();
            search.off('.headerFilter').on('input.headerFilter', filterItems);
            menu.parent().off('.headerFilter')
                .on('shown.bs.dropdown.headerFilter', function () {
                    resetFilter();
                    search.trigger('focus');
                })
                .on('hidden.bs.dropdown.headerFilter', resetFilter);
            menu.off('.headerFilter').on('keydown.headerFilter', function (event) {
                if (event.originalEvent && event.originalEvent.isComposing) return;
                if (!['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(event.key)) return;
                event.preventDefault();
                event.stopPropagation();
                if (event.key === 'Escape') {
                    trigger.trigger('click').trigger('focus');
                    return;
                }
                var choices = available().not(':disabled, [aria-disabled=true], .disabled');
                var index = choices.index(event.target);
                if (event.key === 'Enter') {
                    if (!event.repeat && choices.length) choices.get(Math.max(0, index)).click();
                    return;
                }
                if (event.key === 'ArrowUp' && index === 0) search.trigger('focus');
                else choices.eq(event.key === 'ArrowUp' ? (index < 0 ? -1 : index - 1) :
                    Math.min(index + 1, choices.length - 1)).trigger('focus');
            });
        }
    },
    getBranchTaxList: function () {
        var data = {
            tax_group: 'all'
        };
        var params = {
            url: 'setting/getTaxAll',
            data: data
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                var data = response.data;
                if (data.length > 0) {
                    var taxOption = [];
                    $.each(data, function (index, value) {
                        taxOption += '<option value="' + value.tax_id + '" data-tax-id="' + value.tax_id + '" data-tax-name="' + value.tax_name + '" data-tax-value="' + value.tax_value + '">' + value.tax_name + '</option>';
                    });
                } else {
                    taxOption += '<option selected="selected" value="0" data-t="lang_no_tax">No tax</option>';
                }
                $('.items_tax').html(taxOption);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        });
    },
    //    getBranchRegisterList: function (registerData) {
    //        var branchId = $("#branchtype").val().toString();
    //        if (branchId !== '') {
    //            var value = {
    //                branch: registerData
    //            };
    //            var params = {
    //                url: 'branches/getBranchRegisterList',
    //                data: value
    //            };
    //            PosnicPro.get(params, function (response) {
    //                if (response.type === 'success') {
    //                    var data = response.data;
    //                    var registerOption = [];
    //                    $('#choose_register').empty();
    //                    $.each(data, function (index, value) {
    //                        var registerName = (value.register_name !== '') ? value.register_name : "none";
    //                        registerOption += '<option value="' + value.register_id + '" data-register-name="' + registerName + '" data-register-id="' + value.register_id + '" data-branch-name="' + value.branch_name + '" data-branch-id="' + value.branch_id + '">' + registerName + ' ( ' + value.branch_name + ' )</option>';
    //                    });
    //                    $('#choose_register').append(registerOption).trigger("change");
    //                    let registerId = PosnicPro.local.get("register_ids").split(',');
    //                    $("#choose_register").select2().val(registerId).trigger("change");
    //                } else {
    //                    PosnicPro.alert(response.type, response.message);
    //                }
    //            });
    //        }
    //    },

    /*if click textbox is there any value in textbox select all textbox value like tax ,discount and discount percentage textbox*/
    selectAllText: function (textbox) {
        textbox.focus();
        textbox.select();
    },
    getSum: function (total, num) {
        return total + num;
    },
    /** SALES FUNCTION END **/

    paging: function (total_pages, current_page) {
        if (current_page === 1 && total_pages === 1) {
            $('.previous,.next').attr("disabled", true).css({ cursor: 'not-allowed', color: '#d8d3d3' });
        } else if (current_page === 1) {
            $('.previous').attr("disabled", true).css({ cursor: 'not-allowed', color: '#d8d3d3' });
            $('.next').attr("disabled", false).css({ cursor: 'pointer', color: '#212529' });
        } else if (current_page === total_pages) {
            $('.next').attr("disabled", true).css({ cursor: 'not-allowed', color: '#d8d3d3' });
            $('.previous').attr("disabled", false).css({ cursor: 'pointer', color: '#212529' });
        } else if (current_page > total_pages) {
            $('.previous').attr("disabled", false).css({ cursor: 'pointer', color: '#212529' });
        } else {
            $('.previous,.next').attr("disabled", false).css({ cursor: 'pointer', color: '#212529' });
        }
    },
    refreshDatatable: function (module) {
        PosnicPro[module + "_checkbox"] = [];
        $('.showing-hide-show-' + module).hide();
        $('.hide_value_filetr').hide();
        $('.hide_date_filetr').hide();
        $('.view_' + module + '_filter_value').hide();
        $('#view_' + module + '_input').val('');
        //$('#view_' + module + '_daterange').val('');
        let daterange = $('.daterange-timepicker-all:not(.report-period)').val();
        var daterangeTxt = $('#view_' + module + '_daterange').text();
        var fields = daterange.split('-');
        var start_date = fields[0];
        var end_date = fields[1];

        $('#view_' + module + '_daterange').removeClass('active-date');
        $('#view_' + module + '_daterange').val(start_date + ' - ' + end_date);

        var $dateDisplay = $('.daterange-timepicker').children('span').first().empty();
        $('<span></span>').text(daterangeTxt).appendTo($dateDisplay);
        $dateDisplay.append(document.createTextNode('\u00a0\u00a0'));
        $('<span data-toggle="tooltip" data-placement="top"><i class="feather icon-help-circle setfeather_font"></i></span>')
            .attr('data-original-title', start_date + ' - ' + end_date)
            .appendTo($dateDisplay);
        $('.daterange-timepicker').val(start_date + ' - ' + end_date);
        //PosnicPro.dashboard.datePicker();
        var value = '<button class="btn btn-primary-rgba" type="button" data-id="' + module + '" onclick="PosnicPro.search(this,\"Table\")">'
        PosnicPro.search(value, 'Table');
        $('.add_new_tooltip').tooltip("hide");
    },
    refreshSettingDatatable: function () {
        var module = $('#backuptablelist').val();
        $('.showing-hide-show-' + module).hide();
        $('#view_recycle_bin_input').val('');
        PosnicPro[module + "_checkbox"] = [];
        PosnicPro.settings.settingsTable();
        $('.add_new_tooltip').tooltip("hide");
    },
    refreshReportDatatable: function (index) {
        var module = $(index).data('id');
        PosnicPro[module][module + "Table"]();
        $('.add_new_tooltip').tooltip("hide");
    },
    /*To validate the alphabetic */
    validate: function (evt) {
        $('input.rec_sale_inp_val').on('input', function () {
            this.value = this.value.replace(/[^0-9.]/g, '').replace(/(\..*?)\..*/g, '$1');
        });
        var theEvent = evt || window.event;
        var key = theEvent.keyCode || theEvent.which;
        key = String.fromCharCode(key);
        var regex = /[0-9]|\./;
        if (!regex.test(key)) {
            theEvent.returnValue = false;
            if (theEvent.preventDefault)
                theEvent.preventDefault();
        }
    },
    /*
     * Clamp a typed number, without destroying it on the way.
     *
     * Two faults, both reached from the quantity box on a sale:
     *
     * parseInt cannot see a decimal. Typing ".3" for 300 grams gave NaN, and
     * NaN was treated as below the minimum, so the field blanked to 0 as the
     * decimal point was typed - the value could never be entered at all.
     * parseFloat reads what was actually typed.
     *
     * And going over the maximum returned the literal 100, whatever the
     * maximum was. Quantity is clamped to 100000, so typing past it did not
     * cap the value, it replaced it with an unrelated number.
     *
     * A part-typed number like "0." parses to 0 and is left alone, because
     * this runs on every keystroke and must not fight the person typing.
     */
    /*
     * Units that are measured rather than counted.
     *
     * A quantity in one of these is a reading off a scale, so it is shown to
     * three decimals whatever the value is. Anything else is a count of things
     * and is shown as entered.
     */
    measuredUnits: ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms',
        'g', 'gm', 'gms', 'gram', 'grams',
        'l', 'lt', 'ltr', 'litre', 'liter', 'litres', 'liters', 'ml'],

    isMeasuredUnit: function (unit) {
        var u = String(unit === undefined || unit === null ? '' : unit)
            .trim().toLowerCase();
        return PosnicPro.measuredUnits.indexOf(u) !== -1;
    },

    /*
     * A quantity as it should appear in a Qty column.
     *
     * Weights keep all three decimals, including the zeros: 250g and 100g were
     * printing as "0.25" and "0.1", so no two rows in the column were the same
     * width and a column of weights could not be read down or totalled by eye.
     * "0.250" and "0.100" line up, and the trailing zeros read as a weighing
     * rather than as a number somebody rounded off.
     *
     * Counted goods are returned untouched, so a box of 2 does not become
     * "2.000" beside them.
     *
     * Lives here rather than in sales.js because the sale view, the receiving
     * view and the printed receipt all render this column, and only core is on
     * every page.
     */
    formatQuantity: function (value, unit) {
        var n = parseFloat(value);
        if (isNaN(n)) return value;
        return PosnicPro.isMeasuredUnit(unit) ? n.toFixed(3) : String(value);
    },

    /*
     * Lazy libraries (S1 feel-fast).
     *
     * The chart libraries (1.5MB, since removed outright), jsPDF (619KB) and html2canvas
     * (194KB) used to be parsed by every till on every boot, to draw charts
     * and exports most sessions never open. They now load on first use: the
     * build copies them to script/lazy/ under stable names, the service
     * worker caches them after the first click, and a deploy invalidates
     * that cache like any other static file.
     *
     * load() resolves after every file in the set has EXECUTED, in order -
     * amcharts' charts.js needs core.js first, so order is the contract.
     */
    lazy: {
        _sets: {
            jspdf: ['script/lazy/jspdf2.js'],
            html2canvas: ['script/lazy/html2canvas.js'],
            sortable: ['script/lazy/sortable.js'],
            summernote: ['script/lazy/summernote.js'],
            colorpicker: ['script/lazy/colorpicker.js'],
            reports: ['script/lazy/reports.js'],
        },
        _loads: {},
        _script: function (url) {
            return new Promise(function (resolve, reject) {
                var el = document.createElement('script');
                el.src = url;
                el.onload = resolve;
                el.onerror = function () { reject(new Error('failed to load ' + url)); };
                document.head.appendChild(el);
            });
        },
        load: function (name) {
            /* a phone's furled report panes must exist before the chunk's
               own code goes looking for them */
            if (name === 'reports') { __posnicInflatePanes(); }
            if (PosnicPro.lazy._loads[name]) return PosnicPro.lazy._loads[name];
            var files = PosnicPro.lazy._sets[name] || [];
            var p = files.reduce(function (prev, url) {
                return prev.then(function () { return PosnicPro.lazy._script(url); });
            }, Promise.resolve());
            if (name === 'reports') {
                /* the late panes' broadcasts (branch fill above all) must be
                   in place before the router runs a report's own code */
                p = p.then(function () { return __posnicRepairInflatedPanes(); });
            }
            p = p.catch(function (err) {
                /* A failed load must be retryable on the next click, never
                   cached as forever-broken. */
                delete PosnicPro.lazy._loads[name];
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_load_the_report_tools_check_the', 'Could not load the report tools - check the connection and try again.'));
                throw err;
            });
            p = p.then(function () {
                var init = PosnicPro.lazy._afterLoad[name];
                if (init && !init._ran) { init._ran = true; init(); }
            });
            PosnicPro.lazy._loads[name] = p;
            return p;
        },

        /*
         * One-time taming, the moment a library lands - BEFORE any page draws
         * with it, so every caller inherits the same rules.
         */
        /* One-time taming hooks, keyed by set name; ran once after a set
           loads. Empty since the chart purge - the shape stays for the next
           library that needs it. */
        _afterLoad: {},
    },

    /* Generated PDFs need a desktop print dialog, not window.open(blob:),
       which the Electron shell deliberately refuses. Keep the PDF itself so
       invoices, quotes and reports retain their pagination and typography. */
    printPdfDocument: function (doc, filename, popupMessage, kind, paperSize) {
        var printer = window.electronAPI && window.electronAPI.printer;
        var desktop = !!window.electronAPI || /Electron/i.test(navigator.userAgent);
        var failed = function (error) {
            PosnicPro.alert('error', error && error.message || PosnicPro.i18n.t('lang_pdf_print_failed', 'Could not open printing. Download the PDF and try printing it again.'));
        };
        if (desktop) {
            if (!printer || typeof printer.printPdf !== 'function') {
                // A newer web bundle can run inside an older desktop app.
                doc.save(filename + '.pdf');
                PosnicPro.alert('info', PosnicPro.i18n.t('lang_pdf_print_older_desktop', 'PDF saved. Open it to print. Update the desktop app for direct printing.'));
                return Promise.resolve();
            }
            return Promise.resolve().then(function () {
                return printer.printPdf(new Uint8Array(doc.output('arraybuffer')), kind || 'report', paperSize);
            }).then(function (result) {
                if (!result || (!result.success && !result.cancelled)) { failed(result && result.error ? new Error(result.error) : null); }
            }).catch(failed);
        }
        if (typeof doc.autoPrint === 'function') { doc.autoPrint(); }
        var url = doc.output('bloburl');
        var w = window.open(url, '_blank');
        if (!w) { PosnicPro.alert('warning', popupMessage); }
        return Promise.resolve();
    },
    /*
     * Report exports (owner ask): every report should leave the screen as a
     * professional A4 PDF, a CSV, or an Excel sheet - never a themed
     * screenshot. gather() walks the on-screen report so every export agrees
     * with the page; the PDF is drawn as real text on white with its own
     * fixed palette, independent of the app theme.
     */
    reportExport: {
        /* Currency signs jsPDF's built-in fonts cannot draw. */
        _pdfText: function (t) {
            return String(t == null ? '' : t)
                .replace(/\u20b9\s?/g, 'Rs ')
                .replace(/\u20ac\s?/g, 'EUR ')
                .replace(/\u00a3\s?/g, 'GBP ')
                .replace(/\s+/g, ' ').trim();
        },
        _isNum: function (t) {
            var c = String(t || '').replace(/[\u20b9$\u20ac\u00a3,%\s]|Rs/g, '');
            return c !== '' && /^-?[\d.,]+$/.test(c);
        },
        /* Headings and tables in DOM order; a heading names the tables after it. */
        gather: function (elId) {
            var el = document.getElementById(elId) || document.querySelector(elId);
            if (!el) { return null; }
            var out = [];
            var title = '';
            $(el).find('h1,h2,h3,h4,h5,h6,table').each(function () {
                if ($(this).closest('.tab-pane:not(.active)').length) return;
                if (this.tagName !== 'TABLE') {
                    var t = $.trim($(this).text()).replace(/\s+/g, ' ');
                    if (t) { title = t; }
                    return;
                }
                // Export-only tables ride along even though hidden on screen
                // (the day-end summary numbers live in cards, not tables).
                if (!$(this).is(':visible') && !$(this).is('[data-export-include]')) { return; }
                // Identity blocks (page titles, shop headers) opt out - the
                // PDF draws its own header band.
                if ($(this).closest('[data-export-skip]').length || $(this).is('[data-export-skip]')) { return; }
                var rows = [];
                var receiptTable = this.id === 'view_receivingreport';
                $(this).children('thead,tbody,tfoot').children('tr').not('[data-export-skip]').each(function () {
                    var cells = [];
                    $(this).children('th,td').slice(receiptTable ? 1 : 0).each(function () {
                        cells.push($.trim($(this).text()).replace(/\s+/g, ' '));
                    });
                    if (cells.join('') !== '') { rows.push({ head: $(this).children('th').length > 0, cells: cells }); }
                });
                if (rows.length) {
                    // Reports often mark their header row with styled <td>s,
                    // not <th> - treat the first of several rows as the header.
                    if (rows.length > 1) { rows[0].head = true; }
                    out.push({ title: $(this).attr('data-export-title') || title, rows: rows }); title = '';
                }
            });
            return out.length ? out : null;
        },
        _buildDoc: function (elId, meta, jsPDFCtor) {
            var ex = PosnicPro.reportExport;
            var sections = ex.gather(elId);
            if (!sections) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_run_the_report_first_then_export_it', 'Run the report first, then export it.')); return null; }
            var doc = new jsPDFCtor({ unit: 'mm', format: 'a4', orientation: 'portrait' });
            var W = 210, M = 14, bottom = 283;
            var y = M;
            var totalAlias = '{tp}';
            var footer = function () {
                doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(140, 148, 160);
                doc.text('Page ' + doc.internal.getNumberOfPages() + ' of ' + totalAlias, W - M, 292, { align: 'right' });
                doc.text(ex._pdfText(meta.shop || '') + '  -  generated ' + new Date().toLocaleString('en-IN'), M, 292);
            };
            // Header band: shop identity left, report identity right.
            doc.setTextColor(26, 32, 44);
            doc.setFont('helvetica', 'bold'); doc.setFontSize(14);
            doc.text(ex._pdfText(meta.shop || 'Report'), M, y + 2);
            doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(110, 118, 130);
            var sub = [meta.address, meta.phone].filter(Boolean).map(ex._pdfText);
            for (var i = 0; i < sub.length; i++) { doc.text(sub[i], M, y + 7 + i * 4); }
            doc.setFont('helvetica', 'bold'); doc.setFontSize(13); doc.setTextColor(26, 32, 44);
            doc.text(ex._pdfText(meta.title || 'Report'), W - M, y + 2, { align: 'right' });
            doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(110, 118, 130);
            if (meta.range) { doc.text(ex._pdfText(meta.range), W - M, y + 7, { align: 'right' }); }
            y += 7 + Math.max(sub.length, 1) * 4 + 3;
            doc.setDrawColor(45, 55, 72); doc.setLineWidth(0.5);
            doc.line(M, y, W - M, y);
            y += 6;
            // The period the reader is looking at, unmissable (owner ask).
            if (meta.range) {
                doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.setTextColor(70, 78, 92);
                doc.text('Period: ' + ex._pdfText(meta.range), M, y);
                y += 6;
            }

            /*
             * Proven table engine (verified against a rendered reproduction):
             * body-measured natural widths, headers wrap at 22mm instead of
             * forcing columns, font autoscales down (8.3 -> 6.6) until wide
             * tables fit one line per cell, long tokens soft-chunk, numeric
             * columns right-align header included. No fills - print-friendly.
             */
            var padX = 1.5, padY = 1.7;
            sections.forEach(function (sec) {
                var cols = 0;
                sec.rows.forEach(function (r) { cols = Math.max(cols, r.cells.length); });
                if (!cols) { return; }
                var tableW = W - M * 2;
                var registerHistory = elId === '#registerreport_new' || elId === 'registerreport_new';
                // The register table ends with float, expected, counted, difference and card.
                // Currency codes and unknown counts make numeric guessing unreliable.
                var registerMoney = function (c) { return registerHistory && cols === 9 && c >= 4; };

                var fs = 8.3, maxW = [], numCount = [], bodyRows = 0;
                for (var attempt = 0; attempt < 6; attempt++) {
                    doc.setFont('helvetica', 'normal'); doc.setFontSize(fs);
                    maxW = []; numCount = []; bodyRows = 0;
                    for (var c0 = 0; c0 < cols; c0++) { maxW.push(6); numCount.push(0); }
                    sec.rows.forEach(function (r, ri) {
                        if (ri > 0) { bodyRows++; }
                        r.cells.forEach(function (cell, c) {
                            var measured = doc.getTextWidth(ex._pdfText(cell)) + padX * 2 + 2;
                            var w = (ri === 0 && sec.rows.length > 1) ? Math.min(measured, 22) : Math.min(measured, 70);
                            if (registerHistory) {
                                if (ri === 0) w = Math.max(w, 12);
                                else if (registerMoney(c)) w = Math.min(w, 24);
                            }
                            if (w > maxW[c]) { maxW[c] = w; }
                            if (ri > 0 && ex._isNum(cell)) { numCount[c] += 1; }
                        });
                    });
                    var need = maxW.reduce(function (a, b) { return a + b; }, 0);
                    if (need <= tableW || fs <= 6.6) { break; }
                    fs -= 0.4;
                }
                var lineH = fs * 0.47;
                var rightCol = maxW.map(function (_, c) {
                    return registerMoney(c) || (bodyRows > 0 && numCount[c] >= bodyRows * 0.6);
                });
                var wSum = maxW.reduce(function (a, b) { return a + b; }, 0);
                var scaleW = wSum > tableW ? tableW / wSum : 1;
                var colW = maxW.map(function (w) { return w * scaleW; });
                var usedW = colW.reduce(function (a, b) { return a + b; }, 0);

                if (y + 14 > bottom) { footer(); doc.addPage(); y = M; }
                if (sec.title) {
                    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(26, 32, 44);
                    doc.text(ex._pdfText(sec.title), M, y);
                    y += 5;
                }
                var headRow = sec.rows.length > 1 ? sec.rows[0] : null;
                var chunkFit = function (txt, wAvail) {
                    var out = [], cur = '';
                    String(txt).split('').forEach(function (ch) {
                        if (cur && doc.getTextWidth(cur + ch) > wAvail) { out.push(cur); cur = ch; }
                        else { cur += ch; }
                    });
                    if (cur) { out.push(cur); }
                    return out.length ? out : [''];
                };
                var drawRow = function (r, isHead) {
                    doc.setFont('helvetica', isHead || r.head ? 'bold' : 'normal');
                    doc.setFontSize(fs);
                    var linesPer = r.cells.map(function (cell, c) {
                        var wAvail = colW[Math.min(c, colW.length - 1)] - padX * 2;
                        var lines = [];
                        doc.splitTextToSize(ex._pdfText(cell), wAvail).forEach(function (ln) {
                            if (doc.getTextWidth(ln) <= wAvail) { lines.push(ln); }
                            else { chunkFit(ln, wAvail).forEach(function (p2) { lines.push(p2); }); }
                        });
                        // A translated missing-currency label can wrap before the value.
                        return registerMoney(c) ? lines : lines.slice(0, 3);
                    });
                    var maxLines = 1;
                    linesPer.forEach(function (l) { maxLines = Math.max(maxLines, l.length); });
                    var rowH = maxLines * lineH + padY * 2;
                    if (y + rowH > bottom) {
                        footer(); doc.addPage(); y = M;
                        if (headRow && !isHead) { drawRow(headRow, true); }
                    }
                    doc.setFont('helvetica', isHead || r.head ? 'bold' : 'normal');
                    doc.setTextColor(26, 32, 44);
                    var x = M;
                    for (var c = 0; c < r.cells.length; c++) {
                        var wCol = colW[Math.min(c, colW.length - 1)];
                        var lines = linesPer[c];
                        var right = rightCol[Math.min(c, rightCol.length - 1)];
                        for (var li = 0; li < lines.length; li++) {
                            if (right) { doc.text(lines[li], x + wCol - padX, y + padY + lineH * (li + 0.78), { align: 'right' }); }
                            else { doc.text(lines[li], x + padX, y + padY + lineH * (li + 0.78)); }
                        }
                        x += wCol;
                    }
                    if (isHead) { doc.setDrawColor(45, 55, 72); doc.setLineWidth(0.4); }
                    else { doc.setDrawColor(228, 232, 238); doc.setLineWidth(0.12); }
                    doc.line(M, y + rowH, M + usedW, y + rowH);
                    y += rowH;
                };
                sec.rows.forEach(function (r, i) {
                    drawRow(r, i === 0 && sec.rows.length > 1);
                });
                y += 7;
            });
            footer();
            if (typeof doc.putTotalPages === 'function') { doc.putTotalPages(totalAlias); }
            return doc;
        },
        _withPdf: function (elId, meta, use, cancel) {
            // The picker, date or outlet can change while the PDF bundle loads.
            var register = elId === '#registerreport_new' || elId === 'registerreport_new';
            var ready = register && PosnicPro.registerreport?.listReady;
            function failed() {
                if (cancel) cancel();
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_pdf_tools_not_loaded_refresh_and_retry', 'PDF tools not loaded - refresh and retry.'));
            }
            PosnicPro.lazy.load('jspdf').then(function () {
                if (register && (!ready || ready !== PosnicPro.registerreport?.listReady || !ready())) {
                    if (cancel) cancel();
                    PosnicPro.alert('warning', PosnicPro.i18n.t('lang_run_the_report_first_then_export_it', 'Run the report first, then export it.'));
                    return;
                }
                var C = (window.jspdf && typeof window.jspdf.jsPDF === 'function') ? window.jspdf.jsPDF
                    : (typeof window.jsPDF === 'function') ? window.jsPDF
                    : (typeof window.jspdf === 'function') ? window.jspdf : null;
                if (!C) return failed();
                var doc = PosnicPro.reportExport._buildDoc(elId, meta, C);
                if (doc) use(doc);
                else if (cancel) cancel();
            }, failed);
        },
        pdf: function (elId, meta) {
            PosnicPro.reportExport._withPdf(elId, meta, function (doc) {
                doc.save((meta.filename || 'report') + '.pdf');
            });
        },
        printPdf: function (elId, meta) {
            PosnicPro.reportExport._withPdf(elId, meta, function (doc) {
                PosnicPro.printPdfDocument(doc, meta.filename || 'report',
                    PosnicPro.i18n.t('lang_allow_pop_ups_so_the_report_can_print', 'Allow pop-ups so the report can print.'));
            });
        },
        _download: function (blob, filename) {
            var a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 400);
        },
        csv: function (elId, meta) {
            var sections = PosnicPro.reportExport.gather(elId);
            if (!sections) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_run_the_report_first_then_export_it', 'Run the report first, then export it.')); return; }
            var esc = function (v) { return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
            var lines = [];
            if (meta.title) { lines.push(esc(meta.title + (meta.range ? ' (' + meta.range + ')' : ''))); lines.push(''); }
            sections.forEach(function (sec) {
                if (sec.title) { lines.push(esc(sec.title)); }
                sec.rows.forEach(function (r) { lines.push(r.cells.map(esc).join(',')); });
                lines.push('');
            });
            var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
            PosnicPro.reportExport._download(blob, (meta.filename || 'report') + '.csv');
        },
        /* Email the exact PDF the user would download - address typed in a
           small modal, the send happens server-side. */
        email: function (elId, meta, builder) {
            var ex = PosnicPro.reportExport;
            if (!$('#report_email_modal').length) {
                $('body').append(
                    '<div class="modal fade" id="report_email_modal" tabindex="-1" role="dialog" aria-hidden="true">'
                    + '<div class="modal-dialog modal-dialog-centered modal-sm" role="document"><div class="modal-content">'
                    + '<div class="modal-header py-2"><h5 class="modal-title"><lang class="lang_email_this_report">Email this report</lang></h5>'
                    + '<button type="button" class="close" data-dismiss="modal">&times;</button></div>'
                    + '<div class="modal-body">'
                    + '<label class="mb-0 small text-muted" for="report_email_to"><lang class="lang_send_to">Send to</lang></label>'
                    + '<input type="email" class="form-control" id="report_email_to" placeholder="name@example.com" autocomplete="off">'
                    + '</div>'
                    + '<div class="modal-footer py-2">'
                    + '<button type="button" class="btn btn-secondary-rgba" data-dismiss="modal"><lang class="lang_cancel_title">Cancel</lang></button>'
                    + '<button type="button" class="btn btn-primary" id="report_email_send"><lang class="lang_send">Send</lang></button>'
                    + '</div></div></div></div>');
                $(document).on('click', '#report_email_send', function () {
                    var to = $.trim($('#report_email_to').val());
                    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
                        PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_valid_email_address_2', 'Enter a valid email address'));
                        return;
                    }
                    var m = PosnicPro.reportExport._emailJob || {};
                    $('#report_email_send').prop('disabled', true);
                    var build = m.builder || function (cb) { PosnicPro.reportExport._withPdf(m.elId, m.meta, cb); };
                    build(function (doc) {
                        var b64 = String(doc.output('datauristring')).split(',')[1] || '';
                        PosnicPro.post({
                            url: 'reports/email',
                            data: JSON.stringify({ to: to, pdf_base64: b64, filename: (m.meta || {}).filename, title: (m.meta || {}).title })
                        }, function (r) {
                            $('#report_email_send').prop('disabled', false);
                            PosnicPro.alert(r.type, r.message);
                            if (r.type === 'success') {
                                $('#report_email_modal').modal('hide');
                                if (m.meta && typeof m.meta.onSent === 'function') { m.meta.onSent(); }
                            }
                        }, function (xhr) {
                            $('#report_email_send').prop('disabled', false);
                            var resp = {}; try { resp = JSON.parse(xhr.responseText); } catch (e) { /* plain */ }
                            PosnicPro.alert('error', resp.message || 'Could not email the report');
                        });
                    });
                });
            }
            PosnicPro.reportExport._emailJob = { elId: elId, meta: meta, builder: builder };
            $('#report_email_to').val((meta && meta.to) || '');
            $('#report_email_modal').modal('show');
        },
        xls: function (elId, meta) {
            var sections = PosnicPro.reportExport.gather(elId);
            if (!sections) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_run_the_report_first_then_export_it', 'Run the report first, then export it.')); return; }
            var esc = function (v) { return $('<i>').text(v).html(); };
            var html = '<html><head><meta charset="utf-8"><style>td,th{border:1px solid #ccc;padding:4px 8px;font-family:Arial;font-size:12px;}th{background:#2d3748;color:#fff;}h3{font-family:Arial;}</style></head><body>';
            if (meta.title) { html += '<h2>' + esc(meta.title) + '</h2>' + (meta.range ? '<p>' + esc(meta.range) + '</p>' : ''); }
            sections.forEach(function (sec) {
                if (sec.title) { html += '<h3>' + esc(sec.title) + '</h3>'; }
                html += '<table>';
                sec.rows.forEach(function (r) {
                    var tag = r.head ? 'th' : 'td';
                    html += '<tr>' + r.cells.map(function (c) { return '<' + tag + '>' + esc(c) + '</' + tag + '>'; }).join('') + '</tr>';
                });
                html += '</table><br>';
            });
            html += '</body></html>';
            var blob = new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
            PosnicPro.reportExport._download(blob, (meta.filename || 'report') + '.xls');
        },
    },

    /*
     * Export buttons for every report page (owner ask), injected at
     * runtime: the pages duplicate ids like defaultTabContentLine across
     * the concatenated DOM, so each page is addressed by its unique root
     * and the buttons ride its contentbar. Exports capture what the
     * screen shows - same principle as the day-end summary.
     */
    reportPages: [
        { root: '#registerreport_new', title: 'Register Report', titleKey: 'lang_register_report', range: '.view_register_report_daterange', file: 'register-report',
            full: [{ table: '#view_registerreport', per: '#view_registerreport_per_page', load: 'registerreport.registerreportTable' }] },
        { root: '#salereport_new', title: 'Sales Report', titleKey: 'lang_sales_report', range: '#view_sale_report_daterange', file: 'sales-report',
            full: [
                { when: '#sale-view-tab-line', table: '#view_salereport', per: '#view_salereport_per_page', load: 'salereport.salereportTable' },
                { when: '#instant-tab-line', table: '#view_instantreport', per: '#view_instantreport_per_page', load: 'instantreport.instantreportTable' }
            ] },
        { root: '#categoryreport_new', title: 'Category Report', titleKey: 'lang_category_report', range: '.view_category_report_daterange', file: 'category-report',
            full: [
                { when: '#category-tab-line', table: '#view_categoryreport', per: '#view_categoryreport_per_page', load: 'categoryreport.categoryreportTable' },
                { when: '#category-product-tab-line', table: '#view_categoryproductreport', per: '#view_categoryproductreport_per_page', load: 'categoryproductreport.categoryproductreportTable' }
            ] },
        { root: '#customerreport_new', title: 'Customer Report', titleKey: 'lang_customer_report', range: '#view_customer_report_daterange', file: 'customer-report',
            full: [
                { when: '#customer-tab-line', table: '#view_customerreport', per: '#view_customerreport_per_page', load: 'customerreport.customerreportTable' },
                { when: '#customer-outstanding-tab-line', table: '#view_customeroutstandingreport', per: '#view_customeroutstandingreport_per_page', load: 'customeroutstandingreport.customeroutstandingreportTable' }
            ] },
        { root: '#expensesreport_new', title: 'Expense Report', titleKey: 'lang_expense_report', range: '#view_expenses_report_daterange', file: 'expense-report',
            full: [{ table: '#view_expensesreport', per: '#view_expensesreport_per_page', load: 'expensesreport.expensesreportTable' }] },
        { root: '#itemreport_new', title: 'Item Report', titleKey: 'lang_item_report', range: '.view_item_report_daterange', file: 'item-report',
            full: [
                { when: '#item-tab-line', table: '#view_itemreport', per: '#view_itemreport_per_page', load: 'itemreport.itemreportTable' },
                { when: '#item-expiry-line', table: '#view_itemexpiry', per: '#view_itemexpiry_per_page', load: 'itemexpiry.itemexpiryTable' },
                { when: '#item-stock-line', table: '#view_itemstock', per: '#view_itemstock_per_page', load: 'itemstock.itemstockTable' }
            ] },
        { root: '#kioskreport_new', title: 'Kiosk Report', titleKey: 'lang_kiosk_report', range: '#view_kiosk_report_daterange', file: 'kiosk-report',
            full: [{ table: '#view_kioskreport', per: '#view_kioskreport_per_page', load: 'kioskreport.kioskreportTable' }] },
        // KOT is five reports behind one date range; the active tab decides
        // which table the full-range export loads.
        { root: '#kotreport_new', title: 'KOT Report', titleKey: 'lang_kot_report', range: '#view_kot_report_daterange', file: 'kot-report',
            // (sales-summary is not paginated - it has no per-page selector,
            //  so its export already carries every row)
            full: [
                { when: '#kot-itemwise-tab', table: '#view_kotitemreport', per: '#view_kotitemreport_per_page', load: 'kotitemreport.kotitemreportTable' },
                { when: '#kot-discount-tab', table: '#view_kotdiscountreport', per: '#view_kotdiscountreport_per_page', load: 'kotdiscountreport.kotdiscountreportTable' },
                { when: '#kot-cancellation-tab', table: '#view_kotcancellation', per: '#view_kotcancellation_per_page', load: 'kotcancellation.kotcancellationTable' },
                { when: '#kot-open-item-tab', table: '#view_kotopenitemreport', per: '#view_kotopenitemreport_per_page', load: 'kotopenitemreport.kotopenitemreportTable' }
            ] },
        { root: '#labourreport_new', title: 'Labour / Payout', titleKey: 'lang_labourreport_title', range: '', file: 'labour-report' },
        { root: '#paymentreport_new', title: 'Payment Report', titleKey: 'lang_payment_report', range: '#view_paymentransaction_transaction_daterange', file: 'payment-report',
            full: [
                { when: '#payment-status-tab-line', table: '#view_paymentransaction', per: '#view_paymentransaction_per_page', load: 'paymentransaction.paymentransactionTable' },
                { when: '#payment-return-tab-line', table: '#view_paymentreturntransaction', per: '#view_paymentreturntransaction_per_page', load: 'paymentreturntransaction.paymentreturntransactionTable' }
            ] },
        { root: '#pendingreport_new', title: 'Pending Payments', titleKey: 'lang_pending_report', range: '.view_pending_report_daterange', file: 'pending-payments',
            full: [
                { when: '#pending-tab-line', table: '#view_pendingreport', per: '#view_pendingreport_per_page', load: 'pendingreport.pendingreportTable' },
                { when: '#pending-receiving-tab-line', table: '#view_pendingreceivingreport', per: '#view_pendingreceivingreport_per_page', load: 'pendingreceivingreport.pendingreceivingreportTable' },
                { when: '#pending-customer-tab-line', table: '#view_pendingcustomerreport', per: '#view_pendingcustomerreport_per_page', load: 'pendingcustomerreport.pendingcustomerreportTable' },
                { when: '#pending-supplier-tab-line', table: '#view_pendingsupplierreport', per: '#view_pendingsupplierreport_per_page', load: 'pendingsupplierreport.pendingsupplierreportTable' },
                { when: '#pending-customercategory-tab-line', table: '#view_pendingcustomercategoryreport', per: '#view_pendingcustomercategoryreport_per_page', load: 'pendingcustomercategoryreport.pendingcustomercategoryreportTable' }
            ] },
        { root: '#receivingreport_new', title: 'Purchase Report', titleKey: 'lang_purchase_report', range: '#view_receiving_report_daterange', file: 'purchase-report',
            full: [{ table: '#view_receivingreport', per: '#view_receivingreport_per_page', load: 'receivingreport.receivingreportTable' }] },
        { root: '#returnreport_new', title: 'Sales Return Report', titleKey: 'lang_sales_return_report', range: '.view_return_report_daterange', file: 'sales-return-report',
            full: [
                { when: '#return-tab-line', table: '#view_returnreport', per: '#view_returnreport_per_page', load: 'returnreport.returnreportTable' },
                { when: '#return-product-tab-line', table: '#view_returnproductreport', per: '#view_returnproductreport_per_page', load: 'returnproductreport.returnproductreportTable' }
            ] },
        { root: '#returnreceivingreport_new', title: 'Purchase Return Report', titleKey: 'lang_purchase_return_report', range: '.view_return_receiving_report_daterange', file: 'purchase-return-report',
            full: [
                { when: '#return-receiving-tab-line', table: '#view_returnreceivingreport', per: '#view_returnreceivingreport_per_page', load: 'returnreceivingreport.returnreceivingreportTable' },
                { when: '#return-receiving-product-tab-line', table: '#view_returnreceivingproductreport', per: '#view_returnreceivingproductreport_per_page', load: 'returnreceivingproductreport.returnreceivingproductreportTable' }
            ] },
        { root: '#supplierreport_new', title: 'Supplier Report', titleKey: 'lang_supplier_report', range: '.view_supplier_report_daterange', file: 'supplier-report',
            full: [
                { when: '#supplier-tab-line', table: '#view_supplierreport', per: '#view_supplierreport_per_page', load: 'supplierreport.supplierreportTable' },
                { when: '#supplier-product-tab-line', table: '#view_supplierproductreport', per: '#view_supplierproductreport_per_page', load: 'supplierproductreport.supplierproductreportTable' },
                { when: '#supplier-sale-tab-line', table: '#view_suppliersalereport', per: '#view_suppliersalereport_per_page', load: 'suppliersalereport.suppliersalereportTable' }
            ] },
        { root: '#taxsummaryreport_new', title: 'Tax Summary', titleKey: 'lang_taxsummary_title', range: '', file: 'tax-summary' },
        { root: '#taxpayable_new', title: 'Tax Payable', titleKey: 'lang_taxpayable_title', range: '', file: 'tax-payable' },
        // scans the whole catalogue already - no paging to expand
        { root: '#gstreadiness_new', title: 'GST 2.0 Readiness', titleKey: 'lang_gstreadiness_title', range: '', file: 'gst-readiness' },
        { root: '#taxdiscountreport_new', title: 'Tax Report', titleKey: 'lang_tax_report', range: '.view_tax_sales_report_daterange', file: 'tax-report' },
        { root: '#userreport_new', title: 'Employee Reports', titleKey: 'lang_employee_reports', range: '.view_user_report_daterange', file: 'user-report',
            full: [
                { when: '#user-tab-line', table: '#view_userreport', per: '#view_userreport_per_page', load: 'userreport.userreportTable' },
                { when: '#user-status-tab-line', table: '#view_userstatusreport', per: '#view_userstatusreport_per_page', load: 'userstatusreport.userstatusreportTable' }
            ] },
        { root: '#gstr_one', title: 'GSTR1 Report', titleKey: 'lang_gstr1_report', range: '#gst_form_one_daterange_one', file: 'gstr1' },
        { root: '#gstr_two', title: 'Purchase register', titleKey: 'lang_purchase_register', range: '.period', file: 'purchase-register' },
        { root: '#gstr_twob', title: 'Purchase register', titleKey: 'lang_purchase_register', range: '.period', file: 'purchase-register' },
        { root: '#gstr_three', title: 'GSTR3B Report', titleKey: 'lang_gstr3b_report', range: '#gst_form_three_daterange_one', file: 'gstr3b' },
        { root: '#gstrNine', title: 'GSTR9 Report', titleKey: 'lang_gstr9_report', range: '#gst_form_nine_daterange_one', file: 'gstr9' },
    ],
    /*
     * Full-duration export (owner report: "pdf reports are taking first
     * records only"). Pages that declare `full` get their page size bumped
     * to the server's own total, their normal loader re-renders every row
     * for the selected range, the export runs, and the cashier's paged
     * view is restored. Everything else keeps exporting what the screen
     * shows. runAsync(done) MUST call done() when the export has finished
     * reading the DOM; a failsafe restores the view after 25s regardless.
     */
    _fullExportRun: function (cfg, runAsync, fallback, cancel) {
        var spec = null;
        (cfg.full || []).forEach(function (f) {
            if (!spec && (!f.when || $(f.when).hasClass('active'))) { spec = f; }
        });
        if (!spec) { fallback(); return; }
        var register = spec.table === '#view_registerreport' ? PosnicPro.registerreport : null;
        function unavailable() {
            if (cancel) cancel();
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_load_every_report_row_for_export', 'Could not load every report row for export. Please try again.'));
        }
        if (register && !register.listReady?.()) { unavailable(); return; }
        var $table = $(spec.table);
        var $per = $(spec.per);
        var total = parseInt($table.data('total'), 10) || 0;
        var rowsNow = $table.children('tbody').children('tr').not('.explode').length;
        if (!$table.length || !$per.length || !total || total <= rowsNow) { fallback(); return; }
        var path = spec.load.split('.');
        var owner = PosnicPro[path[0]];
        var loader = owner && owner[path[1]];
        if (typeof loader !== 'function') { fallback(); return; }
        var perBefore = $per.val();
        var pageBefore = $table.data('current_page') || 1;
        // the loaders read the SELECTED OPTION'S TEXT as the page size
        var $opt = $('<option selected>' + total + '</option>');
        $per.append($opt);
        $table.data('current_page', 1);
        var restored = false;
        var restore = function () {
            if (restored) { return; }
            restored = true;
            $opt.remove();
            $per.val(perBefore);
            // Do not send the previous outlet's page number to a replacement report.
            if (register && register.listRequest !== registerRequest) return;
            $table.data('current_page', pageBefore);
            loader.call(owner);
        };
        var failsafe = setTimeout(restore, 25000);
        loader.call(owner);
        // Register exports must finish against the same selection and response.
        var registerRequest = register && register.listRequest;
        var waited = 0;
        var t = setInterval(function () {
            waited += 300;
            var busy = $(cfg.root).find('.loadingSpinner').length > 0;
            var n = $table.children('tbody').children('tr').not('.explode').length;
            if (waited > 20000 || (register && (register.listRequest !== registerRequest ||
                (!busy && !register.listReady?.())))) {
                clearInterval(t);
                clearTimeout(failsafe);
                restore();
                unavailable();
                return;
            }
            if (!busy && n >= total) {
                clearInterval(t);
                runAsync(function () { clearTimeout(failsafe); restore(); });
            }
        }, 300);
    },
    pageExport: function (i, kind) {
        var cfg = PosnicPro.reportPages[i];
        if (!cfg) { return false; }
        var meta = {
            shop: PosnicPro.local.get('branchname') || '',
            address: PosnicPro.local.get('branchaddress') || '',
            phone: PosnicPro.local.get('branchphone') || '',
            /* asked for here, not where the page list is built: that list is
               constructed while this file is still loading, when neither the
               core nor any pack exists yet. */
            title: cfg.titleKey ? PosnicPro.i18n.t(cfg.titleKey, cfg.title) : cfg.title,
            range: (function () {
                if (!cfg.range) { return ''; }
                var el = $(cfg.root).find(cfg.range).first();
                var v = el.val();
                if (v) { return $.trim(String(v)); }
                // Date filters that are divs (This Month pickers) - take the
                // label text, cleaned of tooltip icon leftovers.
                return $.trim(el.text().replace(/\s+/g, ' '));
            })(),
            filename: cfg.file
        };
        var ex = PosnicPro.reportExport;
        if (kind === 'email') {
            // the email modal builds its PDF at Send-click; the full-load
            // wrap rides the builder so the send also carries every row
            var registerEmail = cfg.root === '#registerreport_new';
            var selected = registerEmail && PosnicPro.registerreport?.listReady;
            ex.email(cfg.root, meta, cfg.full ? function (cb) {
                function cancelEmail() { $('#report_email_send').prop('disabled', false); }
                if (registerEmail && (!selected || selected !== PosnicPro.registerreport?.listReady || !selected())) {
                    cancelEmail();
                    PosnicPro.alert('warning', PosnicPro.i18n.t('lang_run_the_report_first_then_export_it', 'Run the report first, then export it.'));
                    return;
                }
                PosnicPro._fullExportRun(cfg, function (done) {
                    ex._withPdf(cfg.root, meta, function (doc) { cb(doc); done(); }, function () { done(); cancelEmail(); });
                }, function () {
                    ex._withPdf(cfg.root, meta, cb, cancelEmail);
                }, cancelEmail);
            } : undefined);
            return false;
        }
        if (kind === 'pdf') {
            PosnicPro._fullExportRun(cfg, function (done) {
                ex._withPdf(cfg.root, meta, function (doc) {
                    doc.save((meta.filename || 'report') + '.pdf');
                    done();
                }, done);
            }, function () { ex.pdf(cfg.root, meta); });
            return false;
        }
        // csv / xls gather synchronously
        PosnicPro._fullExportRun(cfg, function (done) {
            ex[kind](cfg.root, meta);
            done();
        }, function () { ex[kind](cfg.root, meta); });
        return false;
    },
    injectReportExportButtons: function () {
        PosnicPro.reportPages.forEach(function (cfg, i) {
            var $root = $(cfg.root);
            if (!$root.length || $root.find('.report-export-bar').length) { return; }
            var host = $root.find('.breadcrumbbar > .row').first();
            if (!host.length) { return; }
            host.addClass('report-export-host').append(
                '<div class="report-export-bar dropdown">'
                + '<button type="button" class="btn btn-secondary-rgba btn-sm report-export-toggle dropdown-toggle" data-toggle="dropdown" data-display="static" aria-expanded="false"><i class="feather icon-download mr-1" aria-hidden="true"></i><span class="list-file-action-label" data-t="lang_export"><lang class="lang_export">Export</lang></span></button>'
                + '<div class="dropdown-menu dropdown-menu-right report-export-options">'
                + '<button type="button" class="btn btn-danger-rgba btn-sm" onclick="return PosnicPro.pageExport(' + i + ', \'pdf\');" title="Download A4 PDF" data-t-title="lang_download_a4_pdf"><i class="fa fa-file-pdf-o mr-1"></i>PDF</button> '
                + '<button type="button" class="btn btn-secondary-rgba btn-sm" onclick="return PosnicPro.pageExport(' + i + ', \'csv\');" title="Export CSV" data-t-title="lang_export_csv"><i class="fa fa-file-text-o mr-1"></i>CSV</button> '
                + '<button type="button" class="btn btn-secondary-rgba btn-sm" onclick="return PosnicPro.pageExport(' + i + ', \'xls\');" title="Export Excel" data-t-title="lang_export_excel"><i class="fa fa-file-excel-o mr-1"></i>Excel</button> '
                + '<button type="button" class="btn btn-secondary-rgba btn-sm" onclick="return PosnicPro.pageExport(' + i + ', \'email\');" title="Email this report" data-t-title="lang_email_this_report"><i class="fa fa-envelope-o mr-1"></i>Email</button>'
                + '</div></div>');
        });
    },

    /*
     * Realtime (S2): the till listens instead of asking.
     *
     * One SSE connection per till. The server publishes a coarse
     * {type:'change', entity} whenever any till in the shop writes that
     * entity; interested screens register with on(entity, fn) and refresh
     * through the endpoints they already use. Signals only, never data.
     *
     * EventSource reconnects by itself (server sets retry), so a deploy's
     * process reload costs seconds of silence, not a broken page. Handlers
     * are debounced per entity: a burst of writes becomes one refresh.
     * Everything degrades to the existing polls when the stream is down.
     */
    realtime: {
        _source: null,
        _handlers: {},   // entity -> [fn]
        _timers: {},     // entity -> debounce timer
        DEBOUNCE_MS: 1500,
        connected: false,
        start: function () {
            if (PosnicPro.realtime._source || typeof EventSource === 'undefined') return;
            try {
                var es = new EventSource(((typeof API_URL === 'string' && API_URL) || '/').replace(/\/?$/, '/') + 'events');
                PosnicPro.realtime._source = es;
                es.onopen = function () { PosnicPro.realtime.connected = true; };
                es.onerror = function () { PosnicPro.realtime.connected = false; };
                es.onmessage = function (msg) {
                    var event;
                    try { event = JSON.parse(msg.data); } catch (e) { return; }
                    if (!event || event.type !== 'change' || !event.entity) return;
                    var entity = event.entity;
                    try { PosnicPro.bellFeed.record(entity); } catch (e) { /* feed is a bonus */ }
                    clearTimeout(PosnicPro.realtime._timers[entity]);
                    PosnicPro.realtime._timers[entity] = setTimeout(function () {
                        var fns = PosnicPro.realtime._handlers[entity] || [];
                        for (var i = 0; i < fns.length; i++) {
                            try { fns[i](event); } catch (e) { /* one bad handler must not stop the rest */ }
                        }
                    }, PosnicPro.realtime.DEBOUNCE_MS);
                };
            } catch (e) { /* no stream: the polls carry on */ }
        },
        on: function (entity, fn) {
            (PosnicPro.realtime._handlers[entity] =
                PosnicPro.realtime._handlers[entity] || []).push(fn);
        },
    },

    /*
     * The bell (S2): what the shop's other tills just did, in one glance.
     *
     * Fed by the realtime change signals, which carry an entity name and
     * nothing else - so the feed is honest about what it knows: "Sales
     * activity, 2 min ago, ×3", never invented detail. Entries are gated by
     * the same ACL as the page they open, coalesced per entity within a
     * minute so a rush reads as one line, and kept in memory only - the
     * lists themselves are the record; this is just the tap on the shoulder.
     */
    bellFeed: {
        MAX: 20,
        _items: [],       // newest first: {entity, label, hash, count, at}
        _unseen: 0,
        // The feed lives INSIDE the notification bell's dropdown (one bell for
        // everything - user call, 2026-08-18); "open" is the dropdown's state.
        _open: function () {
            var m = document.querySelector('#dropdown-notification .dropdown-menu');
            return !!(m && m.classList.contains('show'));
        },
        _KINDS: {
            sales: { label: 'Sales activity', t: 'lang_sales_activity', hash: 'sales', acl: ['sales', 'read'] },
            items: { label: 'Inventory updated', t: 'lang_inventory_updated', hash: 'items', acl: ['item', 'read'] },
            receivings: { label: 'Receiving activity', t: 'lang_receiving_activity', hash: 'receivings', acl: ['receiving', 'read'] },
            customers: { label: 'Customer records changed', t: 'lang_customer_records_changed', hash: 'customers', acl: ['customer', 'read'] },
            suppliers: { label: 'Supplier records changed', t: 'lang_supplier_records_changed', hash: 'suppliers', acl: ['supplier', 'read'] },
            categories: { label: 'Categories changed', t: 'lang_categories_changed', hash: 'categories', acl: ['category', 'read'] },
            expenses: { label: 'Expense recorded', t: 'lang_expense_recorded', hash: 'expenses', acl: ['expense', 'read'] },
            registers: { label: 'Register activity', t: 'lang_register_activity', hash: 'registers', acl: ['sales', 'read'] },
            shifts: { label: 'Staff clock activity', t: 'lang_staff_clock_activity', hash: 'users', acl: ['user', 'read'] },
            easytables: { label: 'Table / KOT activity', t: 'lang_table_kot_activity', hash: 'kothistory', acl: ['sales', 'read'] },
        },
        _can: function (acl) {
            var u = PosnicPro.userACL;
            return !!(u && u[acl[0]] && u[acl[0]][acl[1]] === true);
        },
        record: function (entity) {
            var kind = PosnicPro.bellFeed._KINDS[entity];
            if (!kind || !PosnicPro.bellFeed._can(kind.acl)) return;
            var items = PosnicPro.bellFeed._items;
            var now = Date.now();
            if (items.length && items[0].entity === entity && now - items[0].at < 60000) {
                items[0].count++;
                items[0].at = now;
            } else {
                items.unshift({ entity: entity, label: kind.label, t: kind.t, hash: kind.hash, count: 1, at: now });
                if (items.length > PosnicPro.bellFeed.MAX) items.pop();
                PosnicPro.bellFeed._unseen++;
            }
            PosnicPro.bellFeed._badge();
            if (PosnicPro.bellFeed._open()) PosnicPro.bellFeed._paint();
        },
        _badge: function () {
            var el = document.getElementById('bell_feed_badge');
            if (!el) return;
            /* ONE number on the bell (owner: "notification show two number
               ... need fix") - unseen activity plus low-stock, combined.
               The split into sections happens inside the panel, not on the
               icon. */
            /* Opening the panel marks things SEEN and the number rests at
               zero (owner: "after see the notification numbers will reset
               or not?"). Activity clears outright; low stock clears down to
               a remembered water-mark, so only NEW lows re-light the badge
               - the standing list stays readable inside the panel. */
            var seen = parseInt(PosnicPro.local.get('bell_lowstock_seen'), 10) || 0;
            var low = PosnicPro.bellFeed._lowStock || 0;
            var n = PosnicPro.bellFeed._unseen + Math.max(0, low - seen) + (PosnicPro.bellFeed._expiryCount || 0) + (PosnicPro.bellFeed._counterCount || 0);
            el.style.display = n > 0 ? 'inline-block' : 'none';
            el.textContent = n > 99 ? '99+' : String(n);
        },
        setLowStock: function (count) {
            PosnicPro.bellFeed._lowStock = parseInt(count, 10) || 0;
            /* restocking below the water-mark lowers it, so the NEXT new
               low is a fresh +1 instead of being swallowed */
            var seen = parseInt(PosnicPro.local.get('bell_lowstock_seen'), 10) || 0;
            if (PosnicPro.bellFeed._lowStock < seen) {
                PosnicPro.local.set('bell_lowstock_seen', String(PosnicPro.bellFeed._lowStock));
            }
            PosnicPro.bellFeed._badge();
        },
        _ago: function (at) {
            var s = Math.max(0, Math.round((Date.now() - at) / 1000));
            if (s < 60) return 'just now';
            var m = Math.round(s / 60);
            if (m < 60) return m + ' min ago';
            return Math.round(m / 60) + ' h ago';
        },
        _paint: function () {
            var list = document.getElementById('bell_feed_list');
            if (!list) return;
            var items = PosnicPro.bellFeed._items;
            if (!items.length) {
                list.innerHTML = '<div class="bellfeed-empty"><lang class="lang_nothing_yet_activity_from_other_tills_land">Nothing yet - activity from other tills lands here.</lang></div>';
                return;
            }
            var html = '';
            for (var i = 0; i < items.length; i++) {
                var it = items[i];
                html += '<div class="bellfeed-item" data-i="' + i + '">' +
                    '<span>' + (it.t ? '<lang class="' + it.t + '">' + it.label + '</lang>' : it.label) + (it.count > 1 ? ' <span class="bellfeed-count">×' + it.count + '</span>' : '') + '</span>' +
                    '<span class="bellfeed-time">' + PosnicPro.bellFeed._ago(it.at) + '</span>' +
                    '</div>';
            }
            list.innerHTML = html;
            $(list).children('.bellfeed-item').off('click').on('click', function () {
                var it = PosnicPro.bellFeed._items[Number($(this).data('i'))];
                if (PosnicPro.bellFeed._open()) $('#notoficationlink').dropdown('toggle');
                if (it) hasher.setHash(it.hash);
            });
        },
        /*
         * Push opt-in (roadmap W4). The pipe exists server-side; this is the
         * per-device door: ask permission, subscribe with the shop's VAPID
         * key, register with the server, then offer a test send so the
         * person SEES it work. Hidden wherever push cannot work (Electron
         * never registers the worker; unsupported browsers).
         */
        _pushSetup: function () { if (PosnicPro.deviceNotifications) PosnicPro.deviceNotifications.setup(); },
        _pushClick: function () { if (PosnicPro.deviceNotifications) return PosnicPro.deviceNotifications.click(); },
        /* Wire the dropdown: opening it marks activity seen, paints the feed
           fresh, and refreshes the push button's state. */
        init: function () {
            var $dd = $('#dropdown-notification');
            if (!$dd.length) return;
            if (PosnicPro.expiryReminders) PosnicPro.expiryReminders.init();
            var counterBox = $('<section class="counter-inbox px-3 py-2" hidden></section>').insertBefore('#bell_feed_list');
            var generation = 0, currentSession, lastCheck = 0, lastRequest = 0;
            var transientStatuses = [0, 500, 502, 503, 504];
            var quiet = transientStatuses.concat([403, 404]);
            function isTemporary(xhr) {
                return xhr && transientStatuses.indexOf(xhr.status) !== -1;
            }
            function denyInbox() {
                lastRequest++;
                clearInbox();
                feed._counterCount = 0;
                feed._badge();
            }
            var feed = PosnicPro.bellFeed;
            // Share one throttle with signed-in traffic. A scanner or cashier may
            // be working locally for minutes without triggering an API request.
            // Never poll an idle till or send the key, barcode or input value.
            function checkOnInput(event) {
                if (!event.isTrusted || event.repeat || !PosnicPro.counterInboxEnabled ||
                    $dd[0].contains(event.target)) return;
                feed.checkCounters(false);
            }
            document.addEventListener('keydown', checkOnInput, true);
            document.addEventListener('click', checkOnInput, true);
            feed.checkCounters = function (reset) {
                if (reset) {
                    denyInbox();
                    lastCheck = 0;
                }
                if (!PosnicPro.counterInboxEnabled || !counterBox.length || document.hidden || Date.now()-lastCheck < 30000) return;
                lastCheck = Date.now();
                var request = ++lastRequest;
                function update(data) {
                    if (request !== lastRequest) return;
                    if (currentSession && currentSession !== data.session) clearInbox();
                    feed._counterCount = Number.isInteger(data.pending) ? data.pending : 0;
                    feed._badge();
                }
                PosnicPro.get({url:'registers/counterMessages',data:{pending:'1'},quietStatuses:quiet,timeout:5000},
                    function(reply){update(reply.data || {});}, function (xhr) {
                        if (request === lastRequest && !isTemporary(xhr)) denyInbox();
                    });
            };
            function clearInbox() {
                currentSession = null;
                generation++;
                counterBox.empty().prop('hidden', true);
            }
            function loadInbox(before, keyboardPage, unanswered, session) {
                if (!PosnicPro.counterInboxEnabled || !counterBox.length) return;
                var version = ++generation;
                function focusPage(target) {
                    // A cashier may have moved back to the scanner during the request.
                    if (keyboardPage && document.activeElement === document.body) target.trigger('focus');
                }
                function pageButton(label, cursor) {
                    var button = $('<button type="button" class="btn btn-sm btn-light">').text(label).appendTo(counterBox).one('click', function (event) {
                        event.stopPropagation();
                        $(this).remove();
                        if (version === generation) loadInbox(cursor, event.detail === 0, unanswered, session || currentSession);
                    });
                    focusPage(button);
                }
                var query = {};
                if (session) query.session = session;
                if (before) query.before = before;
                if (unanswered) query.unanswered = '1';
                PosnicPro.get({url:'registers/counterMessages', data:query, quietStatuses:quiet, timeout:15000}, function (reply) {
                    if (version !== generation) return;
                    var data = reply.data;
                    if (!data || !Array.isArray(data.messages) || (session && session !== data.session) ||
                        (unanswered && !data.canFilter)) return clearInbox();
                    currentSession = data.session;
                    var now = new Date();
                    function compactTime(value) {
                        var date = new Date(value);
                        var today = date.toDateString() === now.toDateString();
                        var format = today ? {hour:'numeric', minute:'2-digit'} : {day:'numeric', month:'short'};
                        if (date.getFullYear() !== now.getFullYear()) format.year = 'numeric';
                        return $('<time>').attr('title', date.toLocaleString()).text(date.toLocaleString(undefined, format));
                    }
                    if (!before) {
                        var heading = $('<header>').appendTo(counterBox.empty());
                        $('<strong>').text(PosnicPro.i18n.t('lang_counter_messages', 'Counter messages')).appendTo(heading);
                        if (data.asOf) {
                            var updated = PosnicPro.i18n.t('lang_last_updated', 'Last updated');
                            $('<span>').text(updated + ' ').append(compactTime(data.asOf)).appendTo(heading);
                        }
                    }
                    if (!before && data.canFilter && (unanswered || data.messages.length)) {
                        var filters = $('<div class="counter-filters" role="group">')
                            .attr('aria-label', PosnicPro.i18n.t('lang_counter_messages', 'Counter messages')).appendTo(counterBox);
                        function option(label, onlyNew) {
                            var active = onlyNew === !!unanswered;
                            var choice = $('<button type="button">').attr('aria-pressed', String(active))
                                .text(label).appendTo(filters).on('click', function (event) {
                                    event.stopPropagation();
                                    if (active || currentSession !== data.session) return;
                                    $('<small role="status">').text(PosnicPro.i18n.t('lang_loading_4', 'Loading ...'))
                                        .appendTo(counterBox.empty());
                                    loadInbox(null, event.detail === 0, onlyNew, data.session);
                                });
                            if (active) focusPage(choice);
                        }
                        option(PosnicPro.i18n.t('lang_report_all', 'All'), false);
                        option(PosnicPro.i18n.t('lang_mark_new', 'New'), true);
                        if (!data.messages.length) {
                            $('<small role="status">').text(PosnicPro.i18n.t('lang_no_records', 'No Records')).appendTo(counterBox);
                        }
                    }
                    counterBox.prop('hidden', !before && !unanswered && !data.messages.length);
                    data.messages.forEach(function (message, index) {
                        var row = $('<div class="counter-note" role="group">').appendTo(counterBox);
                        row.prop('hidden', !before && index >= 3);
                        var subject = $('<p dir="auto">').text(message.text).appendTo(row);
                        subject.attr('id', 'counter-note-' + counterBox.children('.counter-note').length);
                        row.attr('aria-labelledby', subject.attr('id'));
                        compactTime(message.createdAt).appendTo(row);
                        if (keyboardPage && index === 0) focusPage(row.attr('tabindex', '-1'));
                        var state = $('<small role="status" tabindex="-1">').appendTo(row);
                        if (message.acknowledgedAt) state.text(PosnicPro.i18n.t('lang_counter_acknowledged', 'Acknowledged'));
                        else if (message.closedAt) state.text(PosnicPro.i18n.t('lang_closed', 'Closed'));
                        else if (!message.queued) {
                            row.addClass('is-new');
                            state.addClass('sr-only').text(PosnicPro.i18n.t('lang_mark_new', 'New'));
                        }
                        function action(label, verb) {
                            $('<button type="button">').addClass('counter-' + verb).text(label).appendTo(row).on('click', function (event) {
                                event.stopPropagation();
                                var keyboard = event.detail === 0;
                                var control = this;
                                row.find('button').prop('disabled', true);
                                function failed(xhr) {
                                    if (currentSession !== data.session) return;
                                    if (xhr && !isTemporary(xhr)) return denyInbox();
                                    row.find('button').prop('disabled', false);
                                    state.removeClass('sr-only').text(PosnicPro.i18n.t('lang_desktop_retry', 'Try again'));
                                    if (keyboard && document.activeElement === document.body) control.focus();
                                }
                                PosnicPro.request({url:'registers/counterMessages',method:'POST',quietStatuses:quiet,
                                    data:JSON.stringify({id:message.id,session:data.session,action:verb})}, function (answer) {
                                    if (currentSession && currentSession !== data.session) return;
                                    if (!answer.data || (!answer.data.recorded && !answer.data.queued)) return failed();
                                    row.removeClass('is-new').find('button').remove();
                                    state.removeClass('sr-only');
                                    lastCheck = 0;
                                    feed.checkCounters(false);
                                    state.text(answer.data.queued ? PosnicPro.i18n.t('lang_branch_request_queued', 'Queued on this till. It will send when sync is online.') : verb === 'close' ? PosnicPro.i18n.t('lang_closed', 'Closed') : PosnicPro.i18n.t('lang_counter_acknowledged', 'Acknowledged'));
                                    if (keyboard && document.activeElement === document.body) state.trigger('focus');
                                },failed);
                            });
                        }
                        if (message.queued) state.text(PosnicPro.i18n.t('lang_branch_request_queued', 'Queued on this till. It will send when sync is online.'));
                        if (!message.acknowledgedAt && !message.queued) {
                            action(PosnicPro.i18n.t('lang_counter_acknowledge', 'Acknowledge'),'acknowledge');
                            if (!message.closedAt) action(PosnicPro.i18n.t('lang_close', 'Close'),'close');
                        }
                    });
                    // Only confirm rows revealed by this inbox. A failed receipt can
                    // wait for the next open without interrupting the cashier.
                    function confirmDelivery(messages) {
                        if (version !== generation || document.hidden || currentSession !== data.session) return;
                        var ids = messages.filter(function (message) {
                            return message.confirmDelivery === true;
                        }).map(function (message) { return message.id; });
                        if (!ids.length) return;
                        PosnicPro.request({url:'registers/counterMessages',method:'POST',quietStatuses:quiet,timeout:5000,
                            data:JSON.stringify({session:data.session,action:'deliver',ids:ids})}, function () {}, function (xhr) {
                            if (version === generation && xhr && !isTemporary(xhr)) denyInbox();
                        });
                    }
                    confirmDelivery(before ? data.messages : data.messages.slice(0, 3));
                    function olderPage() {
                        if (data.next) pageButton(PosnicPro.i18n.t('lang_load_more', 'Load more'), data.next);
                    }
                    if (!before && data.messages.length > 3) {
                        var more = $('<button type="button" class="counter-more">')
                            .text(PosnicPro.i18n.t('lang_load_more', 'Load more')).appendTo(counterBox);
                        more.one('click', function (event) {
                            event.stopPropagation();
                            if (version !== generation) return;
                            var hidden = counterBox.children('.counter-note[hidden]').prop('hidden', false);
                            more.remove();
                            confirmDelivery(data.messages.slice(3));
                            olderPage();
                            if (event.detail === 0) hidden.first().attr('tabindex', '-1').trigger('focus');
                        });
                    } else olderPage();
                }, function (xhr) {
                    if (version !== generation) return;
                    if (!isTemporary(xhr)) return denyInbox();
                    if (!before) {
                        currentSession = null;
                        counterBox.empty().prop('hidden', false).append($('<strong class="d-block">').text(PosnicPro.i18n.t('lang_counter_messages', 'Counter messages')));
                    }
                    pageButton(PosnicPro.i18n.t('lang_retry', 'Retry'), before);
                });
            }
            $dd.on('hidden.bs.dropdown', clearInbox).on('shown.bs.dropdown', function(){loadInbox();});
            $dd.on('shown.bs.dropdown', function () {
                PosnicPro.bellFeed._unseen = 0;
                PosnicPro.local.set('bell_lowstock_seen', String(PosnicPro.bellFeed._lowStock || 0));
                PosnicPro.bellFeed._badge();
                PosnicPro.bellFeed._paint();
                PosnicPro.bellFeed._pushSetup();
            });
            PosnicPro.bellFeed._paint();
        },
    },

    /*
     * REMOVED 2026-08-26, owner order "delete all chart related code":
     * the PosnicPro.chart namespace (create/dispose/disabledHere and the
     * touch-taming), the chart-loader stub, and the chart vendor
     * lazy chunks. The graph report sections were already deleted; the
     * dashboard's two remaining chart functions had no callers and no
     * containers. Do not reintroduce charts - and NEVER on mobile.
     */


    /*
     * Make a value safe to drop into an HTML string.
     *
     * The sale screen builds rows by concatenating HTML and handing it to
     * jQuery, and the product name goes in raw - both as text and inside a
     * data-id attribute. An item called
     *
     *     <img src=x onerror=...>
     *
     * therefore runs on the till, and an item name is not a trusted string:
     * it arrives from the item screen and from CSV import, so the person who
     * types it need not be the person standing at the counter.
     *
     * Quotes are escaped as well as angle brackets because these values land
     * in attributes too, where a bare " ends the attribute and everything
     * after it is markup.
     */
    escapeHtml: function (value) {
        if (value === null || value === undefined) return '';
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    },

    minmax: function (value, min, max) {
        var text = String(value);

        /*
         * Mid-keystroke, so there is nothing to clamp yet.
         *
         * Every caller is an oninput handler writing straight back into the
         * field, so anything returned here lands under the cursor. Someone
         * typing ".3" passes through "." on the way, and answering that with 0
         * turned the next keystroke into "03" - three kilos instead of three
         * hundred grams. An emptied box stays empty for the same reason:
         * forcing a 0 back in means deleting it again before retyping.
         */
        if (text === '' || text === '.' || /\.$/.test(text)) return value;

        var n = parseFloat(text);
        if (isNaN(n) || n < min)
            return 0;
        else if (n > max)
            return max;
        else
            return value;
    },
    /*To validate the isNumber or not*/
    isNumber: function (evt) {
        evt = (evt) ? evt : window.event;
        var charCode = (evt.which) ? evt.which : evt.keyCode;
        if (charCode > 31 && (charCode < 48 || charCode > 57)) {
            return false;
        }
        return true;
    },
    /*To validate the email or not*/
    validateEmail: function ($email) {
        if (typeof $email !== 'string' || $email.length > 254) return false;
        var parts = $email.split('@');
        if (parts.length !== 2 || !parts[0] || parts[0].length > 64) return false;
        if (/^\.|\.$|\.\./.test(parts[0])) return false;
        var emailReg = /^[^\s@,:;<>"\\()[\]]+@[^\s@.,;<>_]+(?:\.[^\s@.,;<>_]+)+$/;
        return emailReg.test($email) && parts[1].split('.').every(function (label) {
            return label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label);
        }) && !/^\d+$/.test(parts[1].split('.').pop());
    },
    /*For display item name last characters sholud be dot*/
    textOverflowEllipsis: function (text, count, insertDots) {
        return text.slice(0, count) + (((text.length > count) && insertDots) ? "..." : "");
    },
    /*For display item name last characters sholud be dot*/
    textOverflowPrintEllipsis: function (text, count, insertDots) {
        text = String(text == null ? '' : text);
        var limit = parseInt(count, 10);
        if (!limit || limit < 0 || text.length <= limit) { return text; }
        return text.slice(0, limit) + (insertDots ? '...' : '');
    },
    exportTableData: function (selectedTableRow, table) {
        // "Select all N" mode: export the whole filtered set, not the ticked
        // page. The count shown is the real total; the row ids are ignored, the
        // server re-derives the set from the same filter the list is using.
        if (PosnicPro.selectAllMatching === table) {
            var total = parseInt($('#view_' + table + '_total').text(), 10) || 0;
            $('.exportCountValue').text(total);
            $('#exportHeading').text(table);
            $('#exportHeading').css('textTransform', 'capitalize');
            $('.export_modal').modal('show');
            $('#selectrow').val('');
            $('#table_row').val(table);
            return;
        }
        if (selectedTableRow.length > 0) {
            $('.exportCountValue').text(selectedTableRow.length);
            $('#exportHeading').text(table);
            $('#exportHeading').css('textTransform', 'capitalize');
            $('.export_modal').modal('show');
            $('#selectrow').val(selectedTableRow);
            $('#table_row').val(table);
        } else {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_select_must_atleast_one_row', 'Select must atleast one row!!.'));
            return false;
        }
    },

    delayKeyUp: function (callback, ms) {
        var timer = 0;
        return function () {
            var context = this, args = arguments;
            clearTimeout(timer);
            timer = setTimeout(function () {
                callback.apply(context, args);
            }, ms || 0);
        };
    },
    /*Export modal show*/

    getExportValue: function (selectedTableRow, table) {
        var payload;
        if (PosnicPro.selectAllMatching === table) {
            // Send the same filter the list is using so the export matches what
            // the shop was looking at. data('filters') is the stringified Mongo
            // filter the list already sends to the items endpoint.
            var filters = $('#view_' + table).data('filters');
            payload = JSON.stringify({ all: true, filters: filters || {} });
        } else {
            payload = JSON.stringify(selectedTableRow);
        }
        var params = {
            url: '' + table + '/export' + table,
            data: payload
        };
        PosnicPro.post(params, function (response) {
            if (response.type === 'success') {
                $('.export_modal').modal('hide');
                PosnicPro.JSONToCSVConvertor(response.data, table, true);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        });


    },
    /* importTableHeader lives further down (beside importHeaderAlias). A
       second, older copy used to sit here - a duplicate object key, so the
       later definition silently won and edits here changed nothing. */
    JSONToCSVConvertor: function (JSONData, ReportTitle, ShowLabel) {
        var rows = typeof JSONData === 'string' ? JSON.parse(JSONData) : JSONData;
        if (!Array.isArray(rows) || !rows.length) return false;
        var fields = Object.keys(rows[0]).filter(field => field !== '_id');
        if (!fields.length) return false;
        var itemFile = ReportTitle === 'items';
        if (itemFile && fields.indexOf('stock_locations') < 0 &&
            rows.some(function (row) { return Array.isArray(row.stock_locations) && row.stock_locations.length; })) {
            fields.push('stock_locations');
        }
        function cell(value, field, escaped) {
            if (value == null) return '';
            if (typeof value === 'number' && Number.isFinite(value)) return String(value);
            var text = typeof value === 'object' ? JSON.stringify(value) : String(value);
            // Keep spreadsheet formulas inert while retaining signed numeric amounts.
            var dangerous = /^\s*[=+@-]/.test(text) && !/^[+-]\d+(\.\d+)?$/.test(text);
            if (dangerous || (itemFile && escaped && /^'+\s*[=+@-]/.test(text))) {
                if (itemFile && escaped) escaped.push(field.toLowerCase());
                text = "'" + text;
            }
            return '"' + text.replace(/"/g, '""') + '"';
        }
        var escapes = [];
        var lines = [fields.map(function (field) { return cell(field); }).join(',')];
        rows.forEach(function (row) {
            var escaped = [];
            lines.push(fields.map(function (field) {
                var value = row[field];
                if (itemFile && field === 'stock_locations' && Array.isArray(value)) value = value.join('\n');
                return cell(value, field, escaped);
            }).join(','));
            escapes.push(escaped.join('|'));
        });
        if (escapes.some(Boolean)) {
            lines[0] += ',posnic_csv_escapes';
            escapes.forEach(function (keys, i) { lines[i + 1] += ',' + (keys ? 'v1:' + keys : ''); });
        }
        var blob = new Blob(['\ufeff', lines.join('\r\n')], {type: 'text/csv;charset=utf-8;'});
        PosnicPro.reportExport._download(blob, ReportTitle.replace(/ /g, '_') + '.csv');
        return true;
    },

    /*Import files*/
    parseImportCsv: function (input) {
        var text = String(input || '').replace(/^\uFEFF/, ''), rows = [], row = [], value = '', quoted = false, closed = false;
        // Excel can include a separator directive. Otherwise detect only from
        // the header, never from decimal commas in data rows.
        var directive = /^sep=([,;\t])\r?\n/i.exec(text);
        var delimiter = directive ? directive[1] : ',';
        if (directive) text = text.slice(directive[0].length);
        else {
            var counts = { ',': 0, ';': 0, '\t': 0 }, inQuote = false;
            for (var h = 0; h < text.length; h++) {
                if (text[h] === '"') {
                    if (inQuote && text[h + 1] === '"') h++;
                    else inQuote = !inQuote;
                } else if (!inQuote) {
                    if (text[h] === '\r' || text[h] === '\n') break;
                    if (Object.prototype.hasOwnProperty.call(counts, text[h])) counts[text[h]]++;
                }
            }
            var separators = Object.keys(counts).filter(function (key) { return counts[key] > 0; });
            if (separators.length > 1) throw new Error('Ambiguous CSV separator. Use a consistent comma, semicolon or tab separator.');
            if (separators.length) delimiter = separators[0];
        }
        var cell = function () { row.push(value); value = ''; closed = false; };
        // Keep sheet record numbers across blank separators for import previews.
        // Non-enumerable so existing array consumers and JSON stay unchanged.
        var recordNumber = directive ? 2 : 1;
        var record = function () {
            cell();
            if (row.some(function (v) { return v.trim() !== ''; })) {
                Object.defineProperty(row, 'sourceRecord', { value: recordNumber });
                rows.push(row);
            }
            recordNumber++;
            row = [];
        };
        for (var i = 0; i < text.length; i++) {
            var ch = text[i];
            if (quoted) {
                if (ch === '"' && text[i + 1] === '"') { value += '"'; i++; }
                else if (ch === '"') { quoted = false; closed = true; }
                else value += ch;
            } else if (ch === delimiter) cell();
            else if (ch === '\n' || ch === '\r') { record(); if (ch === '\r' && text[i + 1] === '\n') i++; }
            else if (ch === '"' && !value.trim() && !closed) { value = ''; quoted = true; }
            else if (closed && /\s/.test(ch)) continue;
            else if (closed || ch === '"') throw new Error('Invalid CSV quoting. Check the file before importing.');
            else value += ch;
        }
        if (quoted) throw new Error('Unclosed quote in CSV. Nothing was imported.');
        if (value || row.length || closed) record();
        if (rows.length) {
            var headers = rows[0].map(function (h) { return h.trim().toLowerCase(); });
            if (headers.some(function (h) { return !h; }) || new Set(headers).size !== headers.length) throw new Error('CSV headers must be non-empty and unique.');
            rows.slice(1).forEach(function (r) {
                if (r.length !== headers.length) throw new Error('CSV record ' + r.sourceRecord + ' has a different number of columns than the header.');
            });
        }
        return rows;
    },
    importTableFile: function (importform) {
        PosnicPro.importAction = importform;
        $('#import_modal').modal('show');
        $('#errorTable').hide();
        $('#errorMessages').empty();
        $('#importHeading').html(importform);
        $('#importNumberHelp').remove();
        $('<p id="importNumberHelp" class="small text-muted">').text(
            'CSV accepts comma, semicolon or tab separators. Decimal examples: 1234.56 or 1234,56. ' +
            'Use semicolons or quote values containing commas. Ambiguous values such as 1,234 or 1.234 are rejected: ' +
            'write 1234 for a whole number, or 1,2340 / 1.2340 for a decimal.'
        ).insertBefore('#errorMessages');
        $('#importHeading').css('textTransform', 'capitalize');
        $('.hide-import-table').hide();
        $('.importFileFormat').attr('href', './static/Import_sample_files/' + importform + '.csv');
    },
    // Import failures stay visible until another file is selected.
    showItemImportErrors: function (response) {
        if (!response || !Array.isArray(response.data)) return;
        var rows = response.data.filter(function (row) { return row && row.row && row.status; });
        if (!rows.length) return;
        // The API escapes these three characters for the legacy toast. Decode
        // once, then insert as text so product names never become markup.
        var plain = function (value) {
            return String(value || '').replace(/&(amp|lt|gt);/g, function (_, entity) {
                return { amp: '&', lt: '<', gt: '>' }[entity];
            });
        };
        $('#errorMessages').text(plain(response.message));
        var body = $('#errorTable tbody').empty();
        rows.forEach(function (row) {
            var tr = $('<tr>');
            $('<td>').text(row.row).appendTo(tr);
            var detail = $('<td>').text(row.name || '');
            $('<div>').addClass('text-danger').text(plain(row.status)).appendTo(detail);
            detail.appendTo(tr);
            body.append(tr);
        });
        $('#errorTable').show();
    },
    /*Images view*/
    viewImage: function (name, path) {
        let image_path = (name !== "category.svg" && name !== "item.svg" && name !== "user.svg" && name !== "store.png") ? name : 'static/images/default/' + name;
        swal({
            imageUrl: image_path,
            imageWidth: 550,
            imageHeight: 350,
            showCloseButton: true,
            showCancelButton: false,
            showConfirmButton: false,
            closeButtonText: 'X'
        });
    },
    deleteTableRowData: function (id, url) {
        (url === 'sales') ? $('.removetransactiontext').show() : $('.removetransactiontext').hide();
        $('.removeText').text('');
        $('.deleteCountValue').text('');
        if (PosnicPro.deleteConfirmation) {
            PosnicPro.callbackRegistry = {};
            var arr = [];
            var obj = {};
            obj = id;
            arr.push(obj);
            var params = {
                url: '' + PosnicPro.record_url + '/delete',
                data: JSON.stringify({ data: arr, approval_token: PosnicPro._approvalToken || undefined })
            };
            PosnicPro._approvalToken = null; // single-use
            PosnicPro.delete(params, function (response) {
                if (response.type === 'success') {
                    let actionUrl = (PosnicPro.record_url === 'customerCategory') ? PosnicPro.record_url.toLowerCase() : PosnicPro.record_url;
                    $('.showing-hide-show-' + actionUrl).hide();
                    $("#" + actionUrl + "_deletebtn").addClass("disabled");
                    $("#" + actionUrl + "_exportbtn").addClass("disabled");
                    $("#" + actionUrl + "_accessbtn").addClass("disabled");
                    PosnicPro[actionUrl + "_checkbox"] = [];
                    if ($('a#contact-tab-justified').hasClass('active')) {
                        PosnicPro.sales.recentMenu.salesList();
                    }
                    (actionUrl === 'customercategory') ? PosnicPro.customercategory.loadSelectCustomereCategory() : '';
                    (actionUrl === 'categories') ? PosnicPro.items.loadSelectCategory() : '';
                    (actionUrl === 'variants') ? PosnicPro.items.loadSelectVariant() : '';
                    (actionUrl === 'branches') ? PosnicPro.setBranchDropdownOption(response.data) : '';
                    if (actionUrl === 'items') {
                        PosnicPro.stocklogs.viewLowStockDashboard();
                    }
                    if (actionUrl === 'sales') {
                        if (PosnicPro.sales.recentSaleAction === true) {
                            hasher.setHash('sales/new');
                        }
                    }

                    if (actionUrl === 'sales' && PosnicPro.sales._openDocId) {
                        PosnicPro.sales.closeDoc();
                        PosnicPro.sales.loadHistory();
                    } else {
                        PosnicPro[actionUrl][actionUrl + "Table"](actionUrl);
                    }
                }
                PosnicPro.alert(response.type, response.message);
                PosnicPro.deleteConfirmation = false;
            });
        } else {
            PosnicPro.record_url = url;
            PosnicPro.callbackRegistry = {
                name: 'deleteTableRowData',
                arguments: id
            };
            $('#delete_modal').modal('show');
        }
    },

    deleteTableSelectedRowData: function (e, action) {
        (PosnicPro.record_url === 'sales') ? $('.removetransactiontext').show() : $('.removetransactiontext').hide();
        $('.removeText').text('selected details will be deleted');
        if (PosnicPro.deleteConfirmation) {
            PosnicPro.callbackRegistry = {};
            var arr = [];
            var obj = {};
            Array.from(e || []).forEach(function (id) {
                obj = id;
                arr.push(obj);
            });
            var params = {
                url: '' + PosnicPro.record_url + '/delete',
                data: JSON.stringify({ data: arr, approval_token: PosnicPro._approvalToken || undefined })
            };
            PosnicPro._approvalToken = null; // single-use
            PosnicPro.delete(params, function (response) {
                if (response.type === 'success') {
                    let actionUrl = (PosnicPro.record_url === 'customerCategory') ? PosnicPro.record_url.toLowerCase() : PosnicPro.record_url;
                    $('.showing-hide-show-' + actionUrl).hide();
                    $("#" + actionUrl + "_deletebtn").addClass("disabled");
                    $("#" + actionUrl + "_exportbtn").addClass("disabled");
                    $("#" + actionUrl + "_accessbtn").addClass("disabled");
                    PosnicPro[actionUrl + "_checkbox"] = [];
                    (actionUrl === 'customercategory') ? PosnicPro.customercategory.loadSelectCustomereCategory() : '';
                    (actionUrl === 'categories') ? PosnicPro.items.loadSelectCategory() : '';
                    (actionUrl === 'variants') ? PosnicPro.items.loadSelectVariant() : '';
                    (actionUrl === 'branches') ? PosnicPro.setBranchDropdownOption(response.data) : '';
                    (actionUrl === 'items') ? PosnicPro.stocklogs.viewLowStockDashboard() : '';
                    if (actionUrl === 'sales') {
                        if (PosnicPro.sales.recentSaleAction === true) {
                            hasher.setHash('sales/new');
                        }
                    }
                    if ($('a#contact-tab-justified').hasClass('active')) {
                        PosnicPro.sales.recentMenu.salesList();
                    }
                    PosnicPro[actionUrl][actionUrl + "Table"](actionUrl);
                }
                PosnicPro.alert(response.type, response.message);
                PosnicPro.deleteConfirmation = false;
            });
        } else {
            PosnicPro.record_url = '';
            PosnicPro.record_url = action;
            PosnicPro.callbackRegistry = {
                name: 'deleteTableSelectedRowData',
                arguments: e
            };
            $('#delete_modal').modal('show');
        }
    },
    /*delete confirmation*/
    deleteConfirmed: function () {
        $('#delete_modal').modal('hide');
        // Capture the pending callback now so the async approval path below is
        // not affected by any later change to callbackRegistry.
        var cb = PosnicPro.callbackRegistry;
        var proceed = function () {
            PosnicPro.deleteConfirmation = true;
            window['PosnicPro']['' + cb.name](cb.arguments);
        };
        // Deleting a sale is a void. When this user can't void on their own a
        // manager must approve it on the spot before we proceed.
        if (PosnicPro.record_url === 'sales' && !PosnicPro.posCan('void_sale')) {
            var sid = (typeof cb.arguments === 'string') ? cb.arguments : null;
            PosnicPro.requireManagerApproval('void_sale',
                { saleId: sid, prompt: "Voiding a sale needs a manager's approval." },
                function (approval) {
                    // Stash the token so the delete request can prove the approval
                    // to the server (it is single-use: cleared once sent).
                    PosnicPro._approvalToken = approval && approval.approval_token;
                    proceed();
                });
            return;
        }
        proceed();
    },
    /*delete confirmation for delete all collection from the admin settings*/
    collectionDeleteConfirmed: function () {
        $('#delete_modal').modal('hide');
        $('#delete_collection_modal').modal('hide');
        $('.user_verify').hide();
        PosnicPro.deleteConfirmation = true;
        window['PosnicPro']['' + PosnicPro.callbackRegistry.name](PosnicPro.callbackRegistry.arguments);
    },

    /* ----- Manager-approval elevation (Phase 2) -----------------------------
     * A cashier's restricted POS action (void / refund / over-limit discount)
     * can be authorised on the spot by a manager entering their PIN. posCan()
     * answers whether the CURRENT user may do the action without a manager;
     * requireManagerApproval() runs onApproved immediately if so, otherwise
     * pops the PIN modal and only proceeds once the server approves the PIN.
     */
    _pendingApproval: null,
    posCan: function (action) {
        var usertype = PosnicPro.local.get('usertype');
        // Owner-class accounts always pass (also grandfathers pre-roles shops).
        if (PosnicPro.authority.moduleAdmin(usertype)) {
            return true;
        }
        var pos = PosnicPro.userACL && PosnicPro.userACL.pos;
        // Fail open when the POS matrix isn't present (a session from before this
        // shipped) so the till is never unexpectedly blocked.
        if (!pos || typeof pos !== 'object') return true;
        return pos[action] === true;
    },
    _approvalMode: 'pin', // 'pin' | 'card'
    requireManagerApproval: function (action, opts, onApproved, onDenied) {
        opts = opts || {};
        if (PosnicPro.posCan(action) && !opts.force) {
            if (typeof onApproved === 'function') onApproved(null);
            return;
        }
        PosnicPro._pendingApproval = {
            action: action, opts: opts, onApproved: onApproved, onDenied: onDenied,
        };
        PosnicPro._setApprovalMode('pin'); // always open on the PIN pane
        $('#manager_pin_input, #manager_card_input').val('');
        $('#manager_pin_error').addClass('d-none').text('');
        $('#manager_pin_prompt').text(opts.prompt || "This action needs a manager's approval.");
        $('#manager_pin_submit').prop('disabled', false);
        $('#manager_pin_modal').off('hidden.bs.modal.orderApproval').on('hidden.bs.modal.orderApproval', function () {
            var pending = PosnicPro._pendingApproval;
            PosnicPro._pendingApproval = null;
            $('#manager_pin_input, #manager_card_input').val('');
            if (pending && typeof pending.onDenied === 'function') pending.onDenied();
        }).modal('show');
        setTimeout(function () { $('#manager_pin_input').trigger('focus'); }, 400);
    },
    _setApprovalMode: function (mode) {
        PosnicPro._approvalMode = mode;
        if (mode === 'card') {
            $('#manager_pin_pane').addClass('d-none');
            $('#manager_card_pane').removeClass('d-none');
            $('#manager_approval_toggle').text(PosnicPro.i18n.t('lang_enter_pin_instead', 'Enter PIN instead'));
        } else {
            $('#manager_card_pane').addClass('d-none');
            $('#manager_pin_pane').removeClass('d-none');
            $('#manager_approval_toggle').text(PosnicPro.i18n.t('lang_swipe_card_instead', 'Swipe card instead'));
        }
    },
    toggleApprovalMode: function () {
        PosnicPro._setApprovalMode(PosnicPro._approvalMode === 'card' ? 'pin' : 'card');
        $('#manager_pin_error').addClass('d-none').text('');
        var sel = PosnicPro._approvalMode === 'card' ? '#manager_card_input' : '#manager_pin_input';
        $(sel).val('').trigger('focus');
    },
    submitManagerApproval: function () {
        var pending = PosnicPro._pendingApproval;
        if (!pending) { $('#manager_pin_modal').modal('hide'); return; }
        var byCard = PosnicPro._approvalMode === 'card';
        var value = byCard ? $('#manager_card_input').val() : $('#manager_pin_input').val();
        if (!value || !value.trim()) {
            $('#manager_pin_error').text(byCard ? PosnicPro.i18n.t('lang_swipe_a_card', 'Swipe a card') : PosnicPro.i18n.t('lang_enter_a_pin', 'Enter a PIN')).removeClass('d-none');
            return;
        }
        $('#manager_pin_submit').prop('disabled', true);
        var reEnable = function () {
            $('#manager_pin_submit').prop('disabled', false);
            $(byCard ? '#manager_card_input' : '#manager_pin_input').val('').trigger('focus');
        };
        var payload = byCard
            ? { card_uid: value.trim(), action: pending.action, sale_id: pending.opts.saleId || pending.opts.entityId || null }
            : { pin: value, action: pending.action, sale_id: pending.opts.saleId || pending.opts.entityId || null };
        if (pending.action === 'discount_apply' && pending.opts.checkout) {
            var bill = pending.opts.checkout;
            payload.checkout = {};
            ['idempotencyKey', 'sales_id', 'customer_id', 'register_id', 'extra_discount', 'extra_discount_type',
                'sales_total', 'coupon_code', 'redeem_points', 'items'].forEach(function (key) {
                payload.checkout[key] = bill[key];
            });
        }
        PosnicPro.post({
            url: byCard ? 'authorizations/verify-card' : 'authorizations/verify-pin',
            data: JSON.stringify(payload),
        }, function (response) {
            if (PosnicPro._pendingApproval !== pending) return;
            if (response && response.type === 'success') {
                PosnicPro._pendingApproval = null;
                $('#manager_pin_modal').modal('hide');
                if (typeof pending.onApproved === 'function') pending.onApproved(response.data);
            } else {
                reEnable();
            }
        }, function () {
            // Failure (e.g. 403 wrong PIN/card). Passing this callback also
            // prevents the global handler from redirecting to login on a 403;
            // the error toast it shows is enough. Keep the modal open to retry.
            reEnable();
        });
    },

    /* ----- Shift / attendance widget (Phase 4) ------------------------------
     * A header button opens a small modal: the logged-in user clocks themselves
     * in/out, and a shared terminal can let any staff member SWIPE their card to
     * clock in/out (POST /shifts/clock-by-card). Failure callbacks are passed so
     * a 409 (e.g. "already clocked in") never bounces the user to login.
     */
    shiftWidget: {
        // Shop-wide staff toggles from General Settings, read from the cached
        // general_settings blob. Each key falls back to its shipping default
        // when the blob (or the key) is absent: clock-in on, tips off
        // (hospitality-only), roster on.
        _setting: function (key, dflt) {
            try {
                var raw = PosnicPro.local.get('general_settings');
                if (!raw) return dflt;
                var v = JSON.parse(raw)[key];
                return typeof v === 'boolean' ? v : dflt;
            } catch (e) { return dflt; }
        },
        enabled: function () {
            return PosnicPro.shiftWidget._setting('staff_shifts_enable', true);
        },
        applyEnabled: function () {
            var on = PosnicPro.shiftWidget.enabled();
            $('#shift_clock_li').toggle(on);
            $('#labour_report_menu').toggle(on);
        },
        // Page-load sync for the header's on-shift dot (the modal's refresh
        // keeps it current afterwards). Silent: never disturbs the page.
        syncHeader: function () {
            if (!$('#shift_clock_btn').length || !PosnicPro.shiftWidget.enabled()) { return; }
            PosnicPro.get('shifts/current', function (r) {
                $('#shift_clock_btn').toggleClass('on-shift', !!(r && r.data && r.data.clock_in));
            }, function () {});
        },
        openWidget: function () {
            if (!PosnicPro.shiftWidget.enabled()) { return; }
            PosnicPro.shiftWidget.refresh();
            $('#shift_card_input').val('');
            // No report entry points here - the header clock button is for
            // clocking in and out; the report lives under Reports.
            $('#shift_tips_wrap').toggle(PosnicPro.shiftWidget._setting('staff_tips_enable', false));
            $('#roster_link_wrap').toggle(PosnicPro.shiftWidget._setting('staff_roster_enable', true));
            $('#shift_modal').modal('show');
            setTimeout(function () { $('#shift_card_input').trigger('focus'); }, 400);
        },
        refresh: function () {
            $('#shift_status').text('Loading…');
            PosnicPro.get('shifts/current', function (response) {
                var s = response && response.data;
                var onShift = !!(s && s.clock_in);
                $('#shift_clock_btn').toggleClass('on-shift', onShift);
                // ONE action at a time (user call): the state shows exactly
                // the button that makes sense. Swipe stays for everyone -
                // an RFID card decides in/out per person on the server.
                $('#shift_clock_in_btn').toggle(!onShift);
                $('#shift_clock_out_btn').toggle(onShift);
                if (onShift) {
                    var since = new Date(s.clock_in);
                    $('#shift_status').html('<span class="badge badge-success"><lang class="lang_on_shift">On shift</lang></span><br>'
                        + '<small class="text-muted">since ' + since.toLocaleString() + '</small>');
                    $('#shift_clock_out_btn').prop('disabled', false);
                } else {
                    $('#shift_status').html('<span class="badge badge-secondary"><lang class="lang_not_clocked_in">Not clocked in</lang></span>');
                    $('#shift_clock_in_btn').prop('disabled', false);
                }
            }, function () { $('#shift_status').text('—'); });
        },
        clockIn: function () {
            PosnicPro.post({ url: 'shifts/clock-in', data: JSON.stringify({}) },
                function (r) { PosnicPro.alert(r.type, r.message); PosnicPro.shiftWidget.refresh(); },
                function () { PosnicPro.shiftWidget.refresh(); });
        },
        clockOut: function () {
            var payload = {};
            var tips = $('#shift_tips_input').val();
            if (tips !== '' && !isNaN(tips) && Number(tips) >= 0) { payload.tips = Number(tips); }
            PosnicPro.post({ url: 'shifts/clock-out', data: JSON.stringify(payload) },
                function (r) {
                    PosnicPro.alert(r.type, r.message);
                    $('#shift_tips_input').val('');
                    PosnicPro.shiftWidget.refresh();
                },
                function () { PosnicPro.shiftWidget.refresh(); });
        },
        swipe: function () {
            var card = $('#shift_card_input').val();
            if (!card || !card.trim()) return;
            PosnicPro.post({
                url: 'shifts/clock-by-card',
                data: JSON.stringify({ card_uid: card.trim() }),
            }, function (r) {
                if (r && r.type === 'success') {
                    var who = (r.data && r.data.shift && r.data.shift.user_name) || 'Staff';
                    var act = (r.data && r.data.action === 'clock_out') ? 'clocked out' : 'clocked in';
                    PosnicPro.alert('success', who + ' ' + act);
                } else if (r && r.message) {
                    PosnicPro.alert(r.type || 'error', r.message);
                }
                $('#shift_card_input').val('').trigger('focus');
                PosnicPro.shiftWidget.refresh();
            }, function () {
                $('#shift_card_input').val('').trigger('focus');
            });
        },
        // Labour / payout report ------------------------------------------------
        _fmtDate: function (d) {
            var m = ('0' + (d.getMonth() + 1)).slice(-2);
            var day = ('0' + d.getDate()).slice(-2);
            return d.getFullYear() + '-' + m + '-' + day;
        },
        // The report is a page now (#/labourreport); kept as a redirect so
        // any old caller still lands somewhere sensible.
        openReport: function () {
            $('#shift_modal').modal('hide');
            hasher.setHash('labourreport');
        },
        runReport: function () {
            var from = $('#labour_report_from').val();
            var to = $('#labour_report_to').val();
            var employee = $('#labour-report-employee').val() || '';
            var ticket = PosnicPro.shiftWidget._reportSequence = (PosnicPro.shiftWidget._reportSequence || 0) + 1;
            PosnicPro.shiftWidget._lastRange = { from: from, to: to };
            PosnicPro.shiftWidget._lastReport = null;
            $('#labour_report_body').html('<tr><td colspan="7" class="text-center text-muted">Loading…</td></tr>');
            $('#labour_report_foot').html('');
            var url = 'shifts/report?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to) + '&user_id=' + encodeURIComponent(employee);
            PosnicPro.get(url, function (response) {
                if (ticket !== PosnicPro.shiftWidget._reportSequence) return;
                if (!employee) {
                    var select = $('#labour-report-employee').empty().append($('<option>').val('').text(PosnicPro.i18n.t('lang_all_employees', 'All employees')));
                    (response.data?.rows || []).forEach(function (row) {
                        if (row.user_id) select.append($('<option>').val(row.user_id).text(row.user_name || row.user_id));
                    });
                }
                PosnicPro.shiftWidget._renderReport(response && response.data);
            }, function () {
                $('#labour_report_body').html('<tr><td colspan="7" class="text-center text-danger"><lang class="lang_could_not_load_the_report">Could not load the report.</lang></td></tr>');
            });
        },
        _renderReport: function (data) {
            PosnicPro.shiftWidget._lastReport = data || null;
            var rows = (data && data.rows) || [];
            var cur = PosnicPro.local.get('currencySign') || '';
            var esc = function (s) {
                return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
                    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
                });
            };
            var num = function (n) { return (Number(n) || 0).toFixed(2); };
            if (!rows.length) {
                $('#labour_report_body').html('<tr><td colspan="7" class="text-center text-muted"><lang class="lang_no_shifts_in_this_range">No shifts in this range.</lang></td></tr>');
                $('#labour_report_foot').html('');
                return;
            }
            var html = '';
            rows.forEach(function (r) {
                html += '<tr>'
                    + '<td>' + esc(r.user_name || '—')
                    + (r.open_shifts ? ' <span class="badge badge-success">on shift</span>' : '') + '</td>'
                    + '<td class="text-right">' + (r.shifts || 0) + '</td>'
                    + '<td class="text-right">' + (r.scheduled_hours ? num(r.scheduled_hours) : '—') + '</td>'
                    + '<td class="text-right">' + num(r.worked_hours) + '</td>'
                    + '<td class="text-right">' + (r.tips_total ? cur + num(r.tips_total) : '—') + '</td>'
                    + '<td class="text-right">' + (r.hourly_rate ? cur + num(r.hourly_rate) : '—') + '</td>'
                    + '<td class="text-right">' + (r.payout ? cur + num(r.payout) : '—') + '</td>'
                    + '</tr>';
            });
            $('#labour_report_body').html(html);
            var t = (data && data.totals) || {};
            $('#labour_report_foot').html('<tr class="font-weight-bold">'
                + '<td>Total (' + (t.users || 0) + ' staff)</td>'
                + '<td class="text-right">' + (t.shifts || 0) + '</td>'
                + '<td class="text-right">' + (t.scheduled_hours ? num(t.scheduled_hours) : '—') + '</td>'
                + '<td class="text-right">' + num(t.worked_hours) + '</td>'
                + '<td class="text-right">' + (t.tips_total ? cur + num(t.tips_total) : '—') + '</td>'
                + '<td></td>'
                + '<td class="text-right">' + (t.payout ? cur + num(t.payout) : '—') + '</td>'
                + '</tr>');
        },
        // Payroll / timecard export (Phase 7) --------------------------------
        // Payroll CSV: one row per employee for the pay period (hours x wage),
        // exactly the rows the report shows. Timecards CSV: one row per shift,
        // for audit or import into an external payroll provider. Both go
        // through the existing JSONToCSVConvertor download path.
        exportPayroll: function () {
            var data = PosnicPro.shiftWidget._lastReport;
            var rows = (data && data.rows) || [];
            if (!rows.length) {
                PosnicPro.alert('warning', PosnicPro.i18n.t('lang_run_the_report_first_there_is_nothing_to_e_2', 'Run the report first. There is nothing to export.'));
                return;
            }
            var range = PosnicPro.shiftWidget._lastRange || {};
            var out = rows.map(function (r) {
                return {
                    staff: r.user_name || '',
                    shifts: r.shifts || 0,
                    scheduled_hours: Number(r.scheduled_hours) || 0,
                    hours: Number(r.worked_hours) || 0,
                    hourly_rate: Number(r.hourly_rate) || 0,
                    pay: Number(r.payout) || 0,
                    cash_tips_declared: Number(r.tips) || 0,
                    sale_tips: Number(r.sale_tips) || 0,
                    tips_total: Number(r.tips_total) || 0,
                    period_from: range.from || '',
                    period_to: range.to || '',
                };
            });
            PosnicPro.JSONToCSVConvertor(out, 'payroll_' + (range.from || 'all') + '_' + (range.to || 'all'), true);
        },
        exportTimecards: function () {
            var from = $('#labour_report_from').val();
            var to = $('#labour_report_to').val();
            var url = 'shifts/?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to) + '&limit=5000&user_id=' + encodeURIComponent($('#labour-report-employee').val() || '');
            PosnicPro.get(url, function (response) {
                var shifts = (response && response.data) || [];
                if (!shifts.length) {
                    PosnicPro.alert('warning', PosnicPro.i18n.t('lang_no_shifts_in_this_range', 'No shifts in this range.'));
                    return;
                }
                var fmt = PosnicPro.shiftWidget._fmtDateTime;
                var out = shifts.map(function (s) {
                    return {
                        staff: s.user_name || '',
                        clock_in: fmt(s.clock_in),
                        clock_out: fmt(s.clock_out),
                        break_minutes: Number(s.break_minutes) || 0,
                        hours: Math.round(((Number(s.worked_minutes) || 0) / 60) * 100) / 100,
                        tips: Number(s.tips_declared) || 0,
                        status: s.status || '',
                    };
                });
                PosnicPro.JSONToCSVConvertor(out, 'timecards_' + (from || 'all') + '_' + (to || 'all'), true);
            }, function () {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_load_shifts_for_the_export', 'Could not load shifts for the export.'));
            });
        },
        _fmtDateTime: function (v) {
            if (!v) return '';
            var d = new Date(v);
            if (isNaN(d.getTime())) return '';
            var p = function (n) { return ('0' + n).slice(-2); };
            return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
                + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
        },
        // Roster / scheduling (Phase 7) ------------------------------------
        // The clock-button link shows staff THEIR week (#/roster, read-only);
        // planning moved under Manage > Workforce with the rest of the
        // module's management.
        openRoster: function () {
            if (!PosnicPro.shiftWidget._setting('staff_roster_enable', true)) { return; }
            $('#shift_modal').modal('hide');
            hasher.setHash('roster');
        },
        _loadRosterUsers: function () {
            PosnicPro.get({ url: 'users', data: { page: 1, limit: 200, filters: '{}' } }, function (res) {
                var list = (res && res.data && (res.data.list || res.data)) || [];
                if (!Array.isArray(list)) { list = []; }
                var esc = function (s) {
                    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
                        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
                    });
                };
                var html = '<option value="">Select staff…</option>';
                list.forEach(function (u) {
                    var id = (u._id && u._id.$oid) || u._id;
                    var name = [u.firstname, u.lastname].filter(Boolean).join(' ') || u.username || u.email || '';
                    if (id && name) { html += '<option value="' + id + '">' + esc(name) + '</option>'; }
                });
                $('#roster_user').html(html);
                if (PosnicPro.shiftWidget._setting('sales_team_enable', false)) {
                    PosnicPro.get({url:'sales-team/lookup', data:{}},function(r){
                        for (const person of r.data?.people || []) {
                            if (!person.linked) $('#roster_user').append(new Option(person.name+' · '+person.code,'person:'+person.id));
                        }
                    });
                }
            }, function () { $('#roster_user').html('<option value="" data-t="lang_could_not_load_staff">Could not load staff</option>'); });
        },
        runRoster: function () {
            var from = $('#roster_from').val();
            var to = $('#roster_to').val();
            $('#roster_body').html('<tr><td colspan="6" class="text-center text-muted">Loading…</td></tr>');
            var url = 'shifts/schedule?from=' + encodeURIComponent(from) + '&to=' + encodeURIComponent(to);
            PosnicPro.get(url, function (res) {
                PosnicPro.shiftWidget._renderRoster((res && res.data) || []);
            }, function () {
                $('#roster_body').html('<tr><td colspan="6" class="text-center text-danger"><lang class="lang_could_not_load_the_roster">Could not load the roster.</lang></td></tr>');
            });
        },
        _renderRoster: function (entries) {
            var esc = function (s) {
                return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
                    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
                });
            };
            if (!entries.length) {
                $('#roster_body').html('<tr><td colspan="6" class="text-center text-muted"><lang class="lang_nothing_planned_in_this_range">Nothing planned in this range.</lang></td></tr>');
                return;
            }
            var html = '';
            entries.forEach(function (e) {
                var id = (e._id && e._id.$oid) || e._id;
                html += '<tr>'
                    + '<td>' + esc(e.user_name || '—') + '</td>'
                    + '<td>' + esc(e.date) + '</td>'
                    + '<td>' + esc(e.start) + '</td>'
                    + '<td>' + esc(e.end) + '</td>'
                    + '<td class="text-right">' + (Math.round(((Number(e.minutes) || 0) / 60) * 100) / 100).toFixed(2) + '</td>'
                    + '<td class="text-right"><a href="javascript:void(0);" class="text-danger" '
                    + 'onclick="PosnicPro.shiftWidget.deleteRosterEntry(\'' + id + '\');">'
                    + '<i class="feather icon-x"></i></a></td>'
                    + '</tr>';
            });
            $('#roster_body').html(html);
        },
        addRosterEntry: function () {
            var userId = $('#roster_user').val();
            var userName = $('#roster_user option:selected').text();
            if (!userId) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_pick_a_staff_member', 'Pick a staff member.')); return; }
            $('#roster_add_btn').prop('disabled', true);
            var done = function () { $('#roster_add_btn').prop('disabled', false); };
            PosnicPro.post({
                url: 'shifts/schedule',
                data: JSON.stringify({
                    user_id: userId.startsWith('person:') ? undefined : userId,
                    person_id: userId.startsWith('person:') ? userId.slice(7) : undefined,
                    user_name: userName,
                    date: $('#roster_date').val(),
                    start: $('#roster_start').val(),
                    end: $('#roster_end').val(),
                }),
            }, function (r) {
                done();
                PosnicPro.alert(r.type, r.message);
                if (r.type === 'success') { PosnicPro.shiftWidget.runRoster(); }
            }, function () { done(); });
        },
        deleteRosterEntry: function (id) {
            PosnicPro.delete('shifts/schedule/' + id, function (r) {
                PosnicPro.alert(r.type, r.message);
                PosnicPro.shiftWidget.runRoster();
            }, function () {});
        },
    },
    getAllSelectedCollections: function () {
        if (PosnicPro.authority.admin(PosnicPro.local.get('usertype'))) {
            if ($('#checkall').is(':checked', true) || $('.dangerzone').is(':checked', true)) {
                if ($('.dangerzone').is(':checked', true)) {
                    var checkedIds = $(".dangerzone:checked").map(function () {
                        var deleteval = this.className.replace('dangerzone ', '');
                        return deleteval;
                    }).toArray();
                    PosnicPro.deleteAllSelectedRecords(checkedIds);
                } else {
                    $('#checkall').prop('checked', false);
                    PosnicPro.alert('error', PosnicPro.i18n.t('lang_selected_row_empty', 'Selected Row Empty!!.'));
                }
            } else {
                PosnicPro.alert('warning', PosnicPro.i18n.t('lang_please_selected_atleast_one_row', 'Please selected atleast one row!!.'));
            }
        } else {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_no_accesss_to_delete_records', 'No accesss to delete Records!!.'));
        }
    },
    getSelectedDangerZoneCollection: function (param) {
        if (!$('.delete_single').is('[disabled=disabled]')) {
            if (PosnicPro.authority.installationOwner(PosnicPro.local.get('usertype'))) {
                if (PosnicPro.deleteConfirmation) {
                    PosnicPro.callbackRegistry = {};
                    PosnicPro.delete('setting/deleteCollection?collection=' + param, function (response) {
                        var data = response.data;
                        if (data.ok === 1) {
                            $("input[name='chkSelectOneRow']:checkbox").prop('checked', false);
                            $('.dangerzone').closest('tr').removeClass('dangerzoneBgColor');
                            PosnicPro.alert(response.type, response.message);
                        } else {
                            $('#danger_zone').hide();
                            $('#dangetzoneUserverify').show();
                            PosnicPro.alert(response.type, response.message);
                        }
                        PosnicPro.deleteConfirmation = false;
                    });
                } else {
                    PosnicPro.callbackRegistry = {
                        name: 'getSelectedDangerZoneCollection',
                        arguments: param
                    };
                    $('#delete_collection_modal').modal('show');
                }
            } else {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_no_accesss_to_delete_records', 'No accesss to delete Records!!.'));
            }
        }
    },
    /*------delete selected colletion------*/
    deleteAllSelectedRecords: function (id) {
        if (PosnicPro.deleteConfirmation) {
            PosnicPro.callbackRegistry = {};
            var params = {
                url: 'setting/deleteAllSelectedCollection',
                data: JSON.stringify({ data: id })
            };
            PosnicPro.post(params, function (response) {

                var data = response.data;
                if (data.ok === 1) {
                    $('.dangerzone').prop('checked', false);
                    $("#checkall").prop('checked', false);
                    $('.dangerzone').closest('tr').toggleClass('dangerzoneBgColor', $(this).is(':checked'));
                    PosnicPro.alert(response.type, response.message);
                } else {
                    PosnicPro.alert(response.type, response.message);
                }
                PosnicPro.deleteConfirmation = false;
            });
        } else {
            PosnicPro.callbackRegistry = {
                name: 'deleteAllSelectedRecords',
                arguments: id
            };
            $('#delete_collection_modal').modal('show');
        }
    },
    /*Restore BackUP data*/
   /*
    * Has the permission list actually arrived?
    *
    * userACL starts as an empty STRING and is replaced by an object when
    * users/getUserAccessDetails answers. Until then every lookup misses, so
    * checkAccess said no to everything and the page was stripped of controls
    * that the shop was perfectly entitled to.
    */
   aclLoaded: function () {
       var acl = PosnicPro.userACL;
       return !!acl && typeof acl === 'object' && Object.keys(acl).length > 0;
   },

   checkAccess: function (module, access_type) {
         if (PosnicPro.userACL[module] && PosnicPro.userACL[module][access_type]) {
            return true;
        }
     return false;
    },
    ACLForModule: function (module) {
        $('[data-module]').filter(function () {
            return $(this).data('module') === module;
        }).each(function (i, e) {
            PosnicPro.ACLApply(this);
        });
    },
    ACLApply: function (element) {
        /*
         * Unknown is not denied.
         *
         * With no permission list loaded this stripped the page bare - every
         * Add, Edit and Delete removed from the DOM, which is indistinguishable
         * from a shop whose plan does not include them. Reported as "cashbook
         * page no option to add or edit expenses": the button was not hidden by
         * a rule, it was deleted because the rules had not arrived.
         *
         * Leaving the controls alone is the safer wrong answer. The server
         * checks every one of these operations regardless, so the worst case is
         * a button that answers "unauthorised" - visible and explicable, rather
         * than a feature that appears not to exist.
         */
        if (!PosnicPro.aclLoaded()) { return; }
        var access = $(element).data('access');
        var module = $(element).data('module');
        if (!access.match(/(read|write|delete|super|financials)/)) {
            return;
        }

        // The money-health layer (profit, cost, margin, expenses, cash, dues).
        // The owner always sees it - which grandfathers shops from before the
        // flag existed; anyone else needs it granted. Mirrors the server gate.
        if (access.indexOf('financials') !== -1) {
            var usertype = PosnicPro.local.get('usertype');
            var okFin = PosnicPro.authority.admin(usertype) ||
                PosnicPro.checkAccess(module, 'financials');
            access = okFin ? access.replace('financials', 'true') : access.replace('financials', 'false');
        }

        if (access.indexOf('read') !== -1) {
            access = PosnicPro.checkAccess(module, 'read') ? access.replace("read", "true") : access.replace("read", "false");
        }

        if (access.indexOf('write') !== -1) {
            access = PosnicPro.checkAccess(module, 'write') ? access.replace("write", "true") : access.replace("write", "false");
        }

        if (access.indexOf('delete') !== -1) {
            access = PosnicPro.checkAccess(module, 'delete') ? access.replace("delete", "true") : access.replace("delete", "false");
        }

        if (access.indexOf('super') !== -1) {
            access = PosnicPro.authority.installationOwner(PosnicPro.local.get('usertype')) ? access.replace("super", "true") : access.replace("super", "false");
        }
        if (!eval(access)) {
            $(element).remove();
        }
        if (module in PosnicPro['userACL'] == true) {
            if (PosnicPro.userACL[module][$(element).data('access')] === true) {
                PosnicPro.routes[PosnicPro.routes.length] = module;

            }
        }



    },
    ACLApplyForAll: function () {
        $('[data-module]').each(function () {
            PosnicPro.ACLApply(this);
        });
    },
    redirectPage: function () {
        /* Same reason, and worse: this throws outright on an empty ACL, and
           it runs during boot - so one failed permissions call took the whole
           dashboard down rather than one button. */
        if (!PosnicPro.aclLoaded() || !PosnicPro['userACL'].dashboard) { return; }
        if (PosnicPro['userACL'].dashboard.read === false) {
            $("#v-pills-dashboard-tab").removeClass("active");
            $("#v-pills-dashboard").removeClass("show active");
            var result = [];
            $.each(PosnicPro.routes, function (i, e) {
                if ($.inArray(e, result) == -1)
                    result.push(e);
            });

            for (var i = 0; i < result.length; i++) {

                if (result[i] === 'item' || result[i] === 'supplier' || result[i] === 'customer' || result[i] === 'user' || result[i] === 'expense' || result[i] === 'receiving') {
                    hasher.setHash(result[i] + 's');
                    return false;
                } else if (result[i] === 'category') {
                    hasher.setHash('categories');
                    return false;
                } else if (result[i] === 'branch') {
                    hasher.setHash('branches');
                    return false;
                } else if (result[i] === 'report') {
                    hasher.setHash('salereport');
                    return false;
                } else {
                    hasher.setHash(result[i]);
                    return false;
                }
            }
        } else {
            let objDay = document.getElementById('btnDashboardCountDay');
            PosnicPro.dashboard.activeInActiveFilterButtons('day', objDay);
        }
    },

    showAddModal: function (page) {
        $(".infobar-settings-sidebar-overlay").css({ "background": "rgba(0,0,0,0.4)", "position": "fixed" });
        $("#infobar-settings-sidebar-" + page).addClass("sidebarshow");
    },

    showEditModal: function (page) {
        $('#osk-container').hide();
    },
    showViewModal: function (page) {
        $('#osk-container').hide();
        /*PopUpModel*/
    },
    HideSideBarModal: function () {
        $(".infobar-settings-sidebar-overlay").css({ "background": "transparent", "position": "initial" });
        $(".infobar-settings-sidebar").removeClass("sidebarshow sidebarview");
    },
    /*This function call From sales receiving page for Add new Item & customer */
    getAddNewPage: function (getId) {
        $('#' + getId).modal('show');
    },
    /*
     * Which receipt layout to print.
     *
     * Prefers the select on the settings page when it happens to be in the
     * document, then the stored preference, then a sane default. Never touches
     * the bare global, because that only exists on three pages and none of them
     * is the one people print from.
     */
    /* One print asked for a specific paper (the A4 / Thermal buttons after a
       sale). It wins over the shop setting for that print only, and the caller
       clears it afterwards. Without this the content came out A4 while the
       PAPER and stylesheet stayed thermal - an invoice squeezed into 80mm. */
    _printTypeOverride: null,
    resolvePrintType: function () {
        if (PosnicPro._printTypeOverride) {
            return PosnicPro._printTypeOverride;
        }
        if (typeof print_type !== 'undefined' && print_type && print_type.value) {
            return print_type.value;
        }
        var stored = PosnicPro.local && typeof PosnicPro.local.get === 'function'
            ? PosnicPro.local.get('print_type')
            : null;
        return stored || 'standard';
    },

    /*
     * How wide the paper actually is.
     *
     * The receipt used to be printed with `@page { size: auto }`, which hands
     * the decision to the Windows driver. A shop running a 58mm printer whose
     * driver is set to 80mm gets every line cut off on the right, and nothing
     * in the app could correct it - the only "size" setting we had changes the
     * font, not the paper.
     *
     * Thermal rolls are sold as 58mm and 80mm, so that is the vocabulary here
     * rather than small and large. Widths are the printable area, a little
     * under the roll width, because the head does not reach the edge.
     */
    /*
     * Paper, and the type size that fits on it.
     *
     * The receipt stylesheet sets body { font-size: 32px !important }. At 80mm
     * - about 287 CSS pixels - that is roughly nine characters on a line, so
     * the amount column had nowhere to go and printed off the right edge. The
     * sizes below are chosen so a line holds about 32 characters, which is what
     * a receipt needs for a name, a quantity and an amount.
     */
    /*
     * Paper, and the type size that fits on it.
     *
     * The printable width is not the roll width. A print head covers a fixed
     * number of dots and the rest of the roll is margin the printer cannot
     * reach:
     *
     *   80mm roll  576 dots at 203dpi = 72.06mm
     *   58mm roll  384 dots at 203dpi = 48.04mm
     *
     * Laying out to the roll width instead of the head width is what clipped
     * the last few characters of the amount column - the page was four
     * millimetres wider than anything could be printed on.
     */
    PAPER: {
        '58': { css: '58mm', content: '48mm', label: '58mm roll', font: 10, small: 9 },
        '80': { css: '80mm', content: '72mm', label: '80mm roll', font: 12, small: 10 },
        '112': { css: '112mm', content: '104mm', label: '112 mm thermal', font: 12, small: 10 },
        'a4': { css: 'A4', content: 'auto', label: 'A4 sheet', t: 'lang_a4_sheet', font: 13, small: 11 }
    },

    resolvePaperWidth: function () {
        var stored = PosnicPro.local && typeof PosnicPro.local.get === 'function'
            ? PosnicPro.local.get('print_width')
            : null;
        if (stored) stored = String(stored).replace(/mm$/, '');
        if (stored && PosnicPro.PAPER[stored]) return stored;

        // Nothing chosen yet: fall back to what the old two-way setting implied,
        // so an existing shop keeps printing exactly as it did today.
        return PosnicPro.resolvePrintType() === 'a4' ? 'a4' : '80';
    },

    /*
     * The printer chosen for receipts, or nothing to mean the Windows default.
     *
     * Stored locally rather than in the shop settings on purpose: two tills in
     * the same shop have different printers attached, and a setting that
     * synced would have them fighting over one name.
     */
    resolveReceiptPrinter: function () {
        var name = PosnicPro.local && typeof PosnicPro.local.get === 'function'
            ? PosnicPro.local.get('receipt_printer')
            : null;
        return name && name !== 'default' ? name : null;
    },

    /*
     * Bring the machine's printer settings into this window.
     *
     * They are set in Hardware Manager, which is a different origin and so has
     * a different localStorage. The shared copy lives in preferences, a file
     * the main process owns. It is mirrored into localStorage here because the
     * print path is synchronous and cannot await a value in the middle of
     * building a receipt.
     *
     * Called at startup and again after printing, so a change made in Hardware
     * Manager while the till is open takes effect on the next sale rather than
     * after a restart.
     */
    /*
     * Show or hide everything that only makes sense with table service.
     *
     * A grocery has no tables. Leaving "Tables List" in Config, and a KOT tab
     * in the Hardware Manager, for a shop that will never use them is a
     * setting somebody has to read, decide about and ignore - every time they
     * go looking for something else.
     *
     * Called from three places: at startup, when settings load, and the moment
     * the switch is saved, so turning KOT on does not need a restart.
     */
    /*
     * Reports are grouped like Config modules: the rail shows five groups,
     * and every report page carries this injected navigator - the group's
     * reports as tabs, current one active. One component, injected after
     * each route lands, so the sixteen report pages need no markup of
     * their own. Items follow Module On/Off like everything else.
     */
    REPORT_GROUPS: [
        { name: 'Sales', items: [
            { hash: 'quickreport', label: 'Day-End', t: 'lang_day_end', icon: 'zap' },
            { hash: 'salereport', label: 'Sales', t: 'lang_rgrp_sales', icon: 'shopping-cart' },
            { hash: 'returnreport', label: 'Return Sale', t: 'lang_return_sale', icon: 'refresh-ccw' },
            { hash: 'pendingreport', label: 'Pending Payments', t: 'lang_pending_report', icon: 'clock' },
            { hash: 'registerreport', label: 'Register', t: 'lang_records_title', icon: 'inbox', module: 'cash_register_enable' },
            { hash: 'kotreport', label: 'KOT', t: 'lang_kot_title', icon: 'grid', kot: true },
            { hash: 'kioskreport', label: 'Kiosk', t: 'lang_module_kiosk', icon: 'monitor', module: 'module_channels_enable' },
        ] },
        { name: 'Purchase', items: [
            { hash: 'receivingreport', label: 'Purchase', t: 'lang_newpurchase_title', icon: 'truck' },
            { hash: 'returnreceivingreport', label: 'Return Purchase', t: 'lang_return_purchase', icon: 'refresh-ccw' },
            { hash: 'supplierreport', label: 'Supplier', t: 'lang_newsupplier_title', icon: 'user-check' },
        ] },
        { name: 'Inventory', items: [
            { hash: 'itemreport', label: 'Item', t: 'lang_newitem_title', icon: 'package' },
            { hash: 'categoryreport', label: 'Category', t: 'lang_newcategory_title', icon: 'layers' },
        ] },
        { name: 'People', items: [
            { hash: 'customerreport', label: 'Customer', t: 'lang_newcustomer_title', icon: 'users' },
            { hash: 'userreport', label: 'Employee', t: 'lang_employee_2', icon: 'user-check' },
            { hash: 'settings/salesteamreport', label: 'Sales Team', t: 'lang_module_salesteam', icon: 'award', module: 'sales_team_enable' },
            { hash: 'labourreport', label: 'Labour / Payout', t: 'lang_labourreport_title', icon: 'clock', module: 'staff_shifts_enable' },
        ] },
        { name: 'Money', items: [
            { hash: 'paymentreport', label: 'Payment', t: 'lang_payment_2', icon: 'dollar-sign' },
            { hash: 'taxreport', label: 'Tax', t: 'lang_module_tax', icon: 'percent', module: 'module_tax_enable' },
            { hash: 'taxsummaryreport', label: 'Tax Summary', t: 'lang_taxsummary_title', icon: 'layers', module: 'module_tax_enable' },
            { hash: 'taxpayable', label: 'Tax Payable', t: 'lang_taxpayable_title', icon: 'trending-up', module: 'module_tax_enable' },
            { hash: 'gstreadiness', label: 'GST 2.0 Readiness', t: 'lang_gstreadiness_title', icon: 'check-square', module: 'module_tax_enable', country: 'IN' },
            { hash: 'expensesreport', label: 'Cash Book', t: 'lang_expense_title', icon: 'file-text', module: 'module_cashbook_enable' },
        ] },
    ],
    injectReportGroupTabs: function () {
        var hash = window.location.hash.replace(/^#\//, '').split('/')[0];
        var group = PosnicPro.reportGroupForRoute(hash);
        if (!group) { return; }
        var s = {};
        try { s = JSON.parse(PosnicPro.local.get('general_settings') || '{}'); } catch (e) { /* defaults */ }
        var pageId = ({quickreport:'dailyreport_new',taxreport:'taxdiscountreport_new'})[hash] || hash+'_new';
        var header = $('#'+pageId+' > #containerbar > .breadcrumbbar').first();
        if (!header.length) return;
        header.addClass('report-page-header');
        var html = '<nav aria-label="Reports" data-t-aria-label="lang_report_title" class="report-group-tabs"><ul class="nav nav-tabs users-roles-tabs">';
        group.items.forEach(function (i) {
            if (i.module==='sales_team_enable' && (s.sales_team_enable!==true || !$('#manage_sec_salesteam').length)) return;
            if (i.module && s[i.module] === false) { return; }
            if (i.country === 'IN' && !['india', 'in', 'ind'].includes(String(PosnicPro.local.get('country_setting') || '').trim().toLowerCase())) { return; }
            if (i.kot && PosnicPro.local.get('table_options') !== 'enable') { return; }
            html += '<li class="nav-item"><a class="nav-link' + (i.hash === hash ? ' active' : '') +
                '" href="#/' + i.hash + '">' +
                (i.icon ? '<i class="feather icon-' + i.icon + ' mr-1"></i>' : '') +
                '<lang class="' + (i.t || '') + '">' + i.label + '</lang></a></li>';
        });
        html += '</ul></nav>';
        header.children('.report-group-tabs').remove();
        header.append(html);
    },
    reportGroupForRoute: function (route) {
        return PosnicPro.REPORT_GROUPS.find(function (group) {
            return group.items.some(function (item) { return item.hash === route; });
        });
    },
    /*
     * Main-sidebar entries follow Module On/Off (the Config nav already
     * does via applyModuleNav). Runs at page load and after a modules save.
     */
    applyModuleSidebar: function () {
        if (PosnicPro.extensions && PosnicPro.extensions.refreshMenu) PosnicPro.extensions.refreshMenu();
        var s = {};
        try { s = JSON.parse(PosnicPro.local.get('general_settings') || '{}'); } catch (e) { /* defaults */ }
        var on = function (k) { return s[k] !== false; };
        /*
         * One switch, not two.
         *
         * There was a second toggle on the Features page - "Kiosk and online
         * ordering" - sitting under the Sales Channels switch and gating only
         * this one menu row. Which channels a shop actually uses is answered
         * properly on the Sales Channels page, by the checkbox list there, so
         * a second half-switch in a different screen was one more thing to get
         * out of step with it.
         */
        $('#viewkioskreport_page').closest('li').toggle(on('module_channels_enable'));
        $('#viewkotreport_page').closest('li')
            .toggle(PosnicPro.local.get('table_options') === 'enable');

        /*
         * Fields that only mean something to a restaurant: serving periods,
         * preparation time, the kitchen note. A grocer has no breakfast menu,
         * and a form full of questions that do not apply is how a shop learns
         * to skip the whole section.
         *
         * The same switch that shows the KOT report, because that is what
         * "this shop is a restaurant" already means here.
         */
        $('.restaurant-only').toggle(PosnicPro.local.get('table_options') === 'enable');

        /*
         * Themes module, applied in REAL TIME: off hides the header theme
         * button and the shop drops to the default look immediately. The
         * saved choice is never wiped (applyTheme, not applyPreset), so
         * switching back on restores it just as immediately.
         */
        /* Manage-sidebar settings entries (the Config layer collapsed into
           them) follow the same switches as the panes they open. */
        // Keep historical logs available by URL; hide stock tools when tracking is off.
        if (PosnicPro.quickstock) PosnicPro.quickstock.refresh();
        $('#stockModule, #inventoryCountsModule, #itemLowModule').toggle(on('stock_management'));
        $('#manage_li_taxmodule').toggle(on('module_tax_enable'));
        $('#manage_li_tableorder').toggle(PosnicPro.local.get('table_options') === 'enable');
        $('#manage_li_cashregister').toggle(on('cash_register_enable'));
        $('#manage_li_salesteam').toggle(s.sales_team_enable === true);
        $('#manage_li_workforce').toggle(on('staff_shifts_enable'));
        $('#manage_li_cashbook').toggle(on('module_cashbook_enable'));
        $('#li_quotes').toggle(on('quotes_enable'));
        $('#li_invoices').toggle(on('invoices_enable'));
        $('#manage_li_credit').toggle(on('module_credit_enable'));
        /*
         * Customer Dues on the dashboard follows the same switch.
         *
         * A shop that never sells on account cannot have dues, so the panel
         * could only ever say "No customer owes money right now" - which reads
         * as a feature that is broken rather than one the shop does not use.
         *
         * Best Selling takes the whole row when it goes, rather than sitting at
         * two thirds width beside a gap.
         */
        var creditOn = on('module_credit_enable');
        if (!creditOn) $('.sale-customer-account').empty().hide();
        $('#dashboard_dues_col').toggle(creditOn);
        $('#dashboard_best_col').toggleClass('col-md-8', creditOn).toggleClass('col-md-12', !creditOn);
        $('#manage_li_marketingmodule').toggle(on('module_marketing_enable'));
        $('#manage_li_messagingmodule').toggle(on('module_messaging_enable'));
        $('.sale-done-send').prop('hidden', !on('module_messaging_enable') && document.documentElement.dataset.receiptDemo !== 'true');
        /* Each channel's entry follows its own feature switch. module_channels_enable
           is the derived roof - true when any of them is on - so gating on it here
           would show all four the moment a shop enabled one. */
        $('#manage_li_onlineordering').toggle(on('module_online_ordering_enable'));
        $('#manage_li_kioskmachine').toggle(on('module_kiosk_enable'));
        $('#manage_li_captainapp').toggle(on('module_captain_enable'));
        $('#billing_outlets_open, #manage_li_billingoutlets').toggle(s.module_billing_outlets_enable === true);
        $('#manage_li_deliverypartners').toggle(on('module_delivery_partners_enable'));
        $('#manage_li_webshop').toggle(on('module_webshop_enable'));
        $('#manage_li_theme').toggle(on('module_themes_enable'));
        $('#manage_li_ai').toggle(s.ask_posnic_enabled === true);
        $('[data-ask-entry]').toggle(s.ask_posnic_enabled === true);
        if (PosnicPro.askposnic) PosnicPro.askposnic.setEnabled(![false, 'false', 0, '0'].includes(s.module_ai_assist_enable));
        $('#manage_li_recyclebin').toggle(on('module_recyclebin_enable'));
        /* One system, owner's rule: a feature's card explains it; a
           feature's CONFIGURATION lives here, in its own entry - the same
           door for every feature, however many we grow. */
        $('#manage_li_demodata').toggle(on('module_demo_data_enable'));
        /*
         * And say so on every page while it is on. Hidden for the rest of
         * the day per device once somebody has read it - the line is there to
         * be noticed once, not to be argued with every time a page loads.
         */
        var samplesOn = on('module_demo_data_enable');
        if (!samplesOn) {
            PosnicPro.demoSamples._status = { on: false, total: 0, counts: {} };
            $('#demo_data_bar,#demo_data_card').hide();
        } else {
            /* How many, before anything is said: a shop whose samples are all
               gone but whose switch is still on is told nothing. */
            // Public receipts and sign-in have no authenticated demo controls.
            if (!document.querySelector('body[data-public-receipt], #login_form')) PosnicPro.demoSamples.load();
        }
        $('#manage_li_quotes').toggle(on('quotes_enable'));
        $('#manage_li_invoices').toggle(on('invoices_enable'));
        $('#manage_li_tillpin').toggle(s.till_lock_enable === true);
        $('#manage_modules_header').toggle(
            $('[id^="manage_li_"]').filter(function () { return $(this).css('display') !== 'none'; }).length > 0
        );

        var themesOn = on('module_themes_enable');
        $('.themebar').closest('li').toggle(themesOn);
        var tm = PosnicPro.themeManager;
        if (tm && tm.applyTheme) {
            if (!themesOn && !PosnicPro._themeSuppressed) {
                PosnicPro._themeSuppressed = true;
                tm.applyTheme({ preset: 'github', overrides: {} });
            } else if (themesOn && PosnicPro._themeSuppressed) {
                PosnicPro._themeSuppressed = false;
                var saved = tm.getFromLocal && tm.getFromLocal();
                if (saved) { tm.applyTheme(saved); }
            }
        }
    },
    /*
     * The approval queue in the sidebar, only for a shop that holds orders.
     *
     * Gated on the approval MODE rather than on the restaurant switch. A shop
     * that sends orders straight to the kitchen never has anything waiting, so
     * the entry would open an empty screen for ever; a retail shop selling
     * online with approval on needs it as much as a restaurant does.
     */
    applyOrderQueueVisibility: function () {
        var holds = PosnicPro.local.get('online_order_approval') === 'manual';
        $('#online_orders_menu').toggle(holds);
    },

    applyKotVisibility: function (enabled) {
        $('#v-pills-tableorder-tab').toggle(!!enabled);
        PosnicPro.applyModuleSidebar();

        /*
         * The Hardware Manager is a separate window with its own storage, so
         * it cannot read this setting directly. Mirroring it through the
         * per-machine preferences is the route the receipt printer already
         * takes.
         */
        if (window.electronAPI && window.electronAPI.preferences) {
            window.electronAPI.preferences.set('kot.enabled', !!enabled);
        }
    },

    syncPrinterPreferences: function () {
        if (!window.electronAPI || !window.electronAPI.preferences) {
            return Promise.resolve(false);
        }
        return Promise.all([
            window.electronAPI.preferences.get('receipt_printer'),
            window.electronAPI.preferences.get('print_width'),
            /* The per-printer list: each printer with its own copies and paper.
               Kept beside the two legacy keys rather than replacing them, so a
               till that has not been reconfigured still prints exactly as it
               did, and one that has can send a counter copy and an office copy
               from the same sale. */
            window.electronAPI.preferences.get('receipt_printers'),
            /* Which printers the kitchen uses, so a receipt is never sent to
               one of them by accident. Read here with the rest because the
               print path is synchronous and cannot await in the middle of
               building a receipt. */
            (window.electronAPI.kot && window.electronAPI.kot.getConfig)
                ? window.electronAPI.kot.getConfig().catch(function () { return null; })
                : null
        ]).then(function (values) {
            if (values[0]) PosnicPro.local.set('receipt_printer', values[0]);
            if (values[1]) PosnicPro.local.set('print_width', values[1]);
            PosnicPro.local.set('receipt_printers', values[2] || '');
            /* Lower-cased once here so the print path can compare without
               doing any work: it runs while a customer is waiting. */
            var kot = values[3] || {};
            var kitchen = []
                .concat(Array.isArray(kot.printerNames) ? kot.printerNames : [])
                .concat(Array.isArray(kot.printers) ? kot.printers.map(function (t) {
                    return t && typeof t === 'object' ? t.name : t;
                }) : []);
            PosnicPro._kitchenPrinters = kitchen
                .map(function (n) { return String(n || '').trim().toLowerCase(); })
                .filter(Boolean);
            return true;
        }).catch(function (e) {
            // Printing still works off whatever was mirrored last time.
            console.warn('[print] could not read machine settings:', e);
            return false;
        });
    },

    /* The @page rule and the width the receipt body is held to. */
    paperCss: function (width) {
        var paper = PosnicPro.PAPER[width || PosnicPro.resolvePaperWidth()] || PosnicPro.PAPER['80'];

        if (paper.content === 'auto') {
            return '@page { size: ' + paper.css + '; margin: 8mm; }';
        }

        /*
         * Everything here is !important because the receipt stylesheet it has
         * to sit on top of uses !important throughout, including the 32px body
         * size that caused the overflow. Specificity alone would lose.
         *
         * Columns are given explicit widths rather than left to the browser:
         * with table-layout auto a long item name takes the space the amount
         * needs, which is the one column that must never be clipped.
         */
        return [
            '@page { size: ' + paper.css + ' auto; margin: 0; }',
            'html { font-size: ' + paper.font + 'px !important; }',
            'body {',
            '  width: ' + paper.content + ' !important;',
            '  max-width: ' + paper.content + ' !important;',
            '  margin: 0 !important; padding: 0 !important;',
            '  font-size: ' + paper.font + 'px !important;',
            '  line-height: 1.35 !important;',
            '  font-family: "Segoe UI", Arial, sans-serif !important;',
            '  color: #000 !important;',
            '}',
            '* { box-sizing: border-box !important; }',
            // Nothing may be wider than the roll, whatever it was styled as.
            'div, p, table, tr, td, th, img, h1, h2, h3, h4, h5, h6 {',
            '  max-width: ' + paper.content + ' !important;',
            '}',
            /*
             * Undo the Bootstrap grid geometry, keep its proportions.
             *
             * A receipt line is built as a grid row - name in col-xs-5, qty in
             * col-xs-3, amount in col-xs-4 - and the print stylesheet carries
             * Bootstrap's rules with it:
             *
             *   .row      margin-left/right: -15px
             *   .col-xs-* padding-left/right: 15px
             *
             * On a 76mm roll, about 287 pixels, the negative margins push 30px
             * of every row off the paper, which is where the right-hand side of
             * the amount column went. The padding then takes 30px from each of
             * three columns, leaving under 200px of the 287 for text, so lines
             * wrap and the receipt runs to several pages.
             *
             * The percentage widths and the floats are kept, because they are
             * what puts the three columns side by side. Only the spacing built
             * for a 1200px browser window is removed.
             */
            '.row { margin-left: 0 !important; margin-right: 0 !important; }',
            '[class*="col-"] { padding-left: 0 !important; padding-right: 0 !important; }',
            // Floated columns leave the row with no height of its own, so the
            // next line overlaps it.
            '.row::after { content: "" !important; display: table !important; clear: both !important; }',
            // The container itself may carry the same negative margins.
            '#receipt_wrapper, .print-modal-body, .modal-body {',
            '  margin: 0 !important; padding: 0 !important; width: 100% !important;',
            '}',
            'table { width: 100% !important; table-layout: fixed !important; border-collapse: collapse !important; }',
            'td, th {',
            '  font-size: ' + paper.font + 'px !important;',
            '  padding: 1px 0 !important;',
            '  word-wrap: break-word !important; overflow-wrap: break-word !important;',
            '}',
            // The money column: never wrapped, never clipped, always hard right.
            'td:last-child, th:last-child { text-align: right !important; white-space: nowrap !important; }',
            'td:first-child, th:first-child { text-align: left !important; }',
            '.text-center, .text-center * { text-align: center !important; }',
            'small, .small, .font_size10, .font_size11 { font-size: ' + paper.small + 'px !important; }',
            // A logo wider than the roll pushes the whole layout across.
            'img { max-width: ' + paper.content + ' !important; height: auto !important; }'
        ].join('\n');
    },

    /*
     * A sample receipt on the paper that is actually loaded.
     *
     * Choosing a width and finding out it was wrong at the till, in front of a
     * customer, is the expensive way to learn. The strip below deliberately
     * carries the widest things a real receipt contains - a long item name, an
     * amount column pushed to the right edge, and a full-width rule - because
     * those are what reveal a width that is one size out.
     */
    printTest: function () {
        var width = PosnicPro.resolvePaperWidth();
        var paper = PosnicPro.PAPER[width] || PosnicPro.PAPER['80'];
        var now = new Date();

        var rows = [
            ['Rice 5kg premium sona masoori', '1', '480.00'],
            ['Sugar 1kg', '2', '90.00'],
            ['Cooking oil 1L pouch', '1', '145.00']
        ].map(function (r) {
            return '<tr><td style="text-align:left;">' + r[0] + '</td>' +
                '<td style="text-align:center;">' + r[1] + '</td>' +
                '<td style="text-align:right;">' + r[2] + '</td></tr>';
        }).join('');

        var html =
            '<div style="text-align:center;font-weight:bold;"><lang class="lang_test_receipt">TEST RECEIPT</lang></div>' +
            '<div style="text-align:center;font-size:11px;">'
            + (paper.t ? '<lang class="' + paper.t + '">' + paper.label + '</lang>' : paper.label)
            + '</div>' +
            '<div style="text-align:center;font-size:11px;">' + now.toLocaleString() + '</div>' +
            '<div style="border-top:1px dashed #000;margin:6px 0;"></div>' +
            '<table style="width:100%;border-collapse:collapse;">' +
            '<tr><th style="text-align:left;"><lang class="lang_newitem_title">Item</lang></th><th style="text-align:center;"><lang class="lang_qty_title">Qty</lang></th>' +
            '<th style="text-align:right;"><lang class="lang_amount_title">Amount</lang></th></tr>' + rows +
            '</table>' +
            '<div style="border-top:1px dashed #000;margin:6px 0;"></div>' +
            '<table style="width:100%;"><tr><td style="text-align:left;font-weight:bold;"><lang class="lang_total">TOTAL</lang></td>' +
            '<td style="text-align:right;font-weight:bold;">805.00</td></tr></table>' +
            '<div style="border-top:1px solid #000;margin:6px 0;"></div>' +
            '<div style="font-size:10px;text-align:center;">' +
            'If any line above is cut off on the right, choose a narrower paper width.' +
            '</div>' +
            '<div style="text-align:center;font-size:11px;margin-top:6px;">' +
            '1234567890 ABCDEFGHIJKLMNOPQRSTUVWXYZ</div>';

        PosnicPro.printView(html);
    },

    /*
     * Where the app goes once a receipt has printed.
     *
     * A till that has just printed should be ready for the next sale, not
     * sitting on the one that finished. Both desktop print paths need this, so
     * it lives here rather than being written twice and drifting.
     */
    saleRedirectSeconds: function (settings) {
        if (!settings) {
            try { settings = JSON.parse(PosnicPro.local.get('general_settings') || '{}'); } catch (e) { settings = {}; }
        }
        var value = (settings || {}).sale_redirect_seconds;
        if ((typeof value === 'number' || typeof value === 'string') && String(value).trim() !== '' && Number.isInteger(Number(value)) && Number(value) >= 0 && Number(value) <= 300) return Number(value);
        return 6;
    },
    afterPrint: function () {
        // A late print callback must not close the next customer's cart.
        if (currentHash === 'sales/new') {
            if ($('#newsalespage').is(':visible') && PosnicPro.sales && PosnicPro.sales.saleDoneTimer) PosnicPro.sales.saleDoneTimer.start();
            return;
        }
        setTimeout(function () {
            var parts = currentHash.split('/');
            var page = parts[0] + '/' + parts[1];
            if (page === 'sales/new' || page === 'receivings/new') {
                hasher.setHash(page);
                $("#infobar-settings-sidebar-tender-details").removeClass("sidebarview sidebarshow");
                $(".infobar-settings-sidebar-overlay").css({ background: "transparent", position: "initial" });
                if (page === 'sales/new' && PosnicPro.sales && PosnicPro.sales.saleDoneTimer) PosnicPro.sales.saleDoneTimer.stop();
                return;
            }
            /*
             * THE FLOOR STAYS ON THE FLOOR.
             *
             * Owner: "if i click print bill then i need success message
             * bill printed and show same page".
             *
             * A table is #/kot/6, so the reset below took it to #/kot -
             * which is the same screen with nothing selected. The waiter
             * pressed Print Bill, the paper came out, and the order they
             * were looking at vanished from the right of the screen.
             * They then had to find the table again to take the money.
             *
             * Printing a bill is not the end of that table: the money
             * comes next, on the same panel. Settling is what clears it,
             * and refreshKOTData does that when it happens.
             */
            if (parts[0] === 'kot') {
                return;
            }
            /* A document address (#/purchaseorders/<id>, #/suppliers/<id>)
               is exactly where the reader wants to remain - resetting the
               hash here CLOSED the open document after every print. The
               reset was for modal-era pages whose print swallowed the
               screen; the master-detail pages keep their place. */
            if (parts.length === 2 && /^[0-9a-f]{24}$/i.test(parts[1] || '')) {
                return;
            }
            hasher.setHash(parts[0]);
        }, 800);
    },

    /*
     * Print a thermal receipt as ESC/POS.
     *
     * The sale is read back out of the receipt markup rather than passed in,
     * because all seventeen callers of printView already produce that markup
     * and it carries the shop's print settings with it - anything switched off
     * in Config was already removed before the HTML was taken. See
     * receipt-data.js.
     *
     * Returns false if it cannot handle this receipt, in which case printView
     * carries on down the HTML path. A receipt has to come out either way.
     */
    printReceiptRaw: function (contents) {
        /*
         * The two paper settings can disagree - an older shop has a print type
         * but no width, and either can be edited alone. ESC/POS is for rolls,
         * so if the width says A4 the page path handles it whatever the type
         * says.
         */
        var width = PosnicPro.resolvePaperWidth();
        if (width === 'a4') return false;

        var sale;
        try {
            sale = PosnicPro.receiptData(contents);
        } catch (e) {
            console.warn('[Print] could not read the receipt, falling back to HTML:', e.message);
            return false;
        }

        /*
         * A receipt with no items is not a receipt.
         *
         * If the shop's template is ever edited into a shape the extractor
         * does not recognise it would come back empty, and printing that would
         * waste paper and hide the fault. The HTML path still works, so a sale
         * never fails to print because of this.
         */
        if (!sale.items.length) {
            console.warn('[Print] no items found in the receipt; falling back to HTML');
            return false;
        }

        /*
         * The logo, as dots.
         *
         * Not part of receiptData because it is not read out of the HTML
         * string: an <img> in a detached div has not loaded, and drawing one
         * is a blank rectangle. receiptLogo reads the LIVE modal, where the
         * logo is on screen and decoded, and returns null for every reason a
         * logo might not be printable - the setting is off, there is no image,
         * the canvas is tainted. A receipt prints either way.
         */
        sale.logo = PosnicPro.receiptLogo ? PosnicPro.receiptLogo(width) : null;
        /* The QR, or whatever the shop put under its total. Thresholded
           rather than dithered - see receiptFooterImage. */
        sale.footerImage = PosnicPro.receiptFooterImage
            ? PosnicPro.receiptFooterImage(width)
            : null;

        /*
         * Raw printing needs a printer by name.
         *
         * The page path could pass nothing and let Windows use its default,
         * but bytes have to be addressed to a queue. Every shop running today
         * predates the Receipt Printer setting and so has not chosen one, and
         * refusing to print until they do would break their till on upgrade -
         * so ask Windows what its default is and use that, which is the
         * printer they have been printing to all along.
         */
        var usedTheDefault = false;
        /* Named in the confirmation below, which runs outside the callback that
           builds the options, so it is captured here rather than read there. */
        var printedTo = '';
        /*
         * ASK THE MACHINE WHICH PRINTER, EVERY TIME.
         *
         * The Receipt Printer setting lives in preferences, a file the main
         * process owns, because Hardware Manager is a different origin with a
         * different localStorage. syncPrinterPreferences mirrors it in - and
         * ran exactly once, at startup, while its own comment claimed it ran
         * "again after printing".
         *
         * So changing the receipt printer did nothing until the app was
         * restarted. The till went on addressing bytes to the printer it had
         * cached at boot, the receipt log recorded a SUCCESS against that old
         * queue, and the paper came out on the far side of the shop. Owner:
         * "print bill from desktop not working. thermal printer not taking
         * bills?" It was printing perfectly, to the printer he had just
         * stopped using - his log shows three bills landing on "Posnic
         * Reception" in 54 ms each while he watched the POS-80C.
         *
         * One await before the name is resolved. Everything below stays
         * synchronous, which is what that comment was protecting.
         */
        Promise.resolve(PosnicPro.syncPrinterPreferences())
        .catch(function () { return false; })
        .then(function () { return PosnicPro.resolveReceiptPrinter(); })
        .then(function (chosen) {
            if (chosen) { return chosen; }
            usedTheDefault = true;
            return window.electronAPI.printer.getDefault();
        })
        .then(function (printerName) {
            // getDefault answers with the printer object, not its name.
            if (printerName && typeof printerName === 'object') {
                printerName = printerName.name || null;
            }
            if (!printerName) {
                throw new Error('No printer found. Choose one in Hardware Manager, Receipt Printer.');
            }
            /*
             * A RECEIPT NEVER COMES OUT IN THE KITCHEN.
             *
             * Owner, on a two-printer restaurant: "receipt only send to
             * Reception right. kitchen should receive only kot print."
             *
             * A till with no receipt printer chosen falls back to whatever
             * Windows calls its default, and on a restaurant machine that is
             * very often the kitchen roll. The customer's bill then comes out
             * beside the cook with nothing on screen to explain it - which is
             * exactly what happened on the test machine, where the Windows
             * default was the kitchen printer.
             *
             * A printer this till already sends kitchen tickets to is, by
             * definition, not the counter. Only the GUESS is refused: a shop
             * that deliberately chose that printer for receipts is obeyed.
             */
            if (usedTheDefault && PosnicPro._kitchenPrinters
                && PosnicPro._kitchenPrinters.indexOf(String(printerName).trim().toLowerCase()) !== -1) {
                throw new Error('No receipt printer is set, and the Windows default is your kitchen printer. '
                    + 'Choose one in Hardware Manager, Receipt Printer.');
            }
            // Printing and reprinting never authorize a drawer pulse.
            {
                var opts = {
                    printerName: printerName,
                    paperWidth: width,
                    docName: 'Receipt ' + (sale.billNo || '')
                };

                /*
                 * When the shop has configured printers individually, send the
                 * whole list and let the main process fan it out. printerName
                 * stays populated so nothing downstream has to care which shape
                 * arrived, and a malformed value is ignored rather than
                 * allowed to stop a sale printing.
                 */
                try {
                    var saved = PosnicPro.local.get('receipt_printers');
                    if (saved) {
                        var list = JSON.parse(saved);
                        if (Array.isArray(list) && list.length) opts.printers = list;
                    } else if (!PosnicPro.local.get('receipt_printer') && !PosnicPro.local.get('print_width')) {
                        opts.printers = [{ name: printerName, pageSize: String(width).replace(/mm$/, '') + 'mm', copies: 1, printMode: 'driver' }];
                    }
                } catch (e) {
                    console.warn('[Print] ignoring unreadable printer list:', e.message);
                }
                /*
                 * WHETHER THIS PRINTER CAN BE TAUGHT A SYMBOL.
                 *
                 * A euro is not in the font and `ESC t` does nothing on the
                 * printers this runs on, so the receipt downloads the glyph
                 * with `ESC &` and prints it from a borrowed slot. That is
                 * core ESC/POS and works on the hardware it was tested on,
                 * but so did the code page, which turned out to be ignored.
                 *
                 * So it is a switch, stored per machine like the printer
                 * name is, because it describes the box on the counter
                 * rather than the shop. Off spells the currency instead,
                 * which is never wrong and never pretty.
                 *
                 * tests/tools/can-this-printer-learn-a-euro.js prints the
                 * strip that answers it for a given printer.
                 */
                opts.symbolGlyphs = PosnicPro.local.get('receipt_symbol_glyphs') !== 'false';

                printedTo = opts.printerName || '';
                return window.electronAPI.printer.printReceipt(sale, opts);
            }
        })
        .then(function (result) {
            if (result && result.success) {
                PosnicPro.afterPrint();
                /*
                 * SAY THAT IT PRINTED, AND WHERE.
                 *
                 * A failure was announced and a success said nothing, so the
                 * only way to know a bill had come out was to walk to the
                 * printer. Owner: "when sales done (auto print) or user click
                 * print sale bill (if print done show success. hardware level
                 * confirmation also good.)"
                 *
                 * This IS the hardware answer, not a hopeful one: the main
                 * process writes the bytes to each queue and reports back per
                 * printer, and `printed` counts the ones that took them. The
                 * printer is named because a till can have several, and a bill
                 * landing on the wrong one is exactly the fault that cost an
                 * evening - it looked like nothing printed at all.
                 *
                 * A partial success is a warning, not a tick: one copy out of
                 * two is not what somebody asked for, and the failures say
                 * which.
                 */
                var where = (result.failures && result.failures.length)
                    ? null
                    : printedTo;
                if (result.failures && result.failures.length) {
                    PosnicPro.alert('warning', PosnicPro.i18n.t(
                        'lang_printed_on_some_printers',
                        'Sent to ' + result.printed + ' of ' + result.attempted + ' printers. '
                        + result.failures.map(function (f) { return f.printer + ': ' + f.error; }).join('; ')
                    ));
                } else {
                    PosnicPro.alert('success', where
                        ? PosnicPro.i18n.t('lang_sent_to_printer', 'Sent to printer') + ': ' + where
                        : PosnicPro.i18n.t('lang_sent_to_printer', 'Sent to printer'));
                }
            } else {
                PosnicPro.alert(result && result.pending ? 'warning' : 'error', (result && result.error) ? result.error : 'Print failed');
            }
        })
        .catch(function (err) {
            PosnicPro.alert('error', (err && err.message) ? err.message : PosnicPro.i18n.t('lang_print_failed', 'Print failed'));
        });

        return true;
    },

    waitForPrintAssets: function (doc) {
        // Print frames live off screen. Lazy images will never enter the
        // viewport, and a fixed delay can print before a remote logo arrives.
        return new Promise(function (resolve, reject) {
            var cleanups = [];
            var timer = setTimeout(function () { finish(new Error('Print assets timed out')); }, 15000);
            var finished = false;
            function finish(error) {
                if (finished) { return; }
                finished = true;
                clearTimeout(timer);
                cleanups.forEach(function (cleanup) { cleanup(); });
                if (error) { reject(error); } else { resolve(); }
            }
            function loaded(element, ready) {
                return new Promise(function (done, fail) {
                    function onLoad() { done(); }
                    function onError() { fail(new Error('Could not load a print asset')); }
                    element.addEventListener('load', onLoad);
                    element.addEventListener('error', onError);
                    cleanups.push(function () {
                        element.removeEventListener('load', onLoad);
                        element.removeEventListener('error', onError);
                    });
                    if (ready()) { done(); }
                });
            }
            var pending = Array.from(doc.images).filter(function (img) {
                return !!img.getAttribute('src');
            }).map(function (img) {
                img.removeAttribute('loading');
                img.removeAttribute('decoding');
                img.loading = 'eager';
                if (img.complete && !img.naturalWidth) {
                    return Promise.reject(new Error('Could not load a receipt image'));
                }
                return loaded(img, function () { return img.complete && img.naturalWidth > 0; }).then(function () {
                    return img.decode ? img.decode() : undefined;
                });
            });
            Array.from(doc.querySelectorAll('link[rel="stylesheet"]')).forEach(function (link) {
                pending.push(loaded(link, function () { return !!link.sheet; }));
            });
            Promise.all(pending).then(function () {
                // A newly loaded stylesheet can introduce fonts after the old
                // fonts.ready promise has resolved. Force layout, then wait.
                doc.body.getBoundingClientRect();
                return doc.fonts ? doc.fonts.ready : undefined;
            }).then(function () { finish(); }, finish);
        });
    },
    printView: function (contents, image, layout, purchaseProfile) {
        var purchaseWidth = purchaseProfile && purchaseProfile.paperSize.replace('mm','');
        var designMatch = String(contents).match(/data-receipt-design="(58|80|112|a4|a5|letter)"/);
        if (!purchaseProfile && designMatch && PosnicPro.receiptDesigner) return PosnicPro.receiptDesigner.print(contents, designMatch[1]);
        var assetBase = new URL(PosnicPro.baseUrl || '.', document.baseURI).href;
        // Electron: silent print via ipc (window.electronAPI.printer.print)
        if (navigator.userAgent.indexOf('Electron') !== -1 && window.electronAPI && window.electronAPI.printer && window.electronAPI.printer.print) {
            // print_type is a select that only exists on the settings page, the
            // branch modal and the SSO page. Reading it bare threw a TypeError
            // the moment anyone printed from a sale, which is every till, every
            // day - and because the throw happened before the promise chain,
            // there was no catch and no message: pressing Print did nothing at
            // all. The browser path below already guarded this; the desktop
            // path, the one that actually runs on a till, did not.
            var data = layout || PosnicPro.resolvePrintType();

            /*
             * Thermal receipts go as ESC/POS; A4 still goes as a page.
             *
             * Printing HTML works in a browser because the print dialog scales
             * the page to fit the paper. A silent print has no dialog, so
             * nothing scales anything, and a receipt laid out in a 700px-wide
             * grid arrived across three pages with the right-hand column off
             * the edge - the amounts, which are the part that matters.
             *
             * ESC/POS removes the question. The paper is 48 characters wide at
             * 80mm and 32 at 58mm, a line either fits or it does not, and that
             * is decided here rather than by a driver. A4 keeps the HTML path:
             * it is a real page, the layout is a page layout, and it prints
             * correctly today.
             */
            if (!purchaseProfile && data !== 'a4' && window.electronAPI.printer.printReceipt && PosnicPro.receiptData
                && PosnicPro.printReceiptRaw(contents)) {
                return;
            }

            let printUrl = PosnicPro.local.get('print_url');
            // margin-top on the body pushes the first line down the roll and is
            // wasted paper on a receipt; the page rule below owns the margins.
            // Quirks mode adds a blank trailing sheet to short A4 purchases.
            var html = (layout === 'a4' ? '<!doctype html>' : '') + '<html><head><title>.</title><base href="' + PosnicPro.escapeHtml(assetBase) + '"></head><body>';
            if (data === 'a4') {
            html += '<link href="' + assetBase + 'static/pages/a4print.css" rel="stylesheet" type="text/css" />';
            } else {
            /*
             * print.css, the same sheet the browser has always used.
             *
             * This asked for silentprint.css, which carries the Bootstrap
             * scaffolding but almost none of the receipt design: 86 rules
             * style #receipt_wrapper in print.css and none of them are in
             * silentprint.css, along with the whole payment block. The desktop
             * app was therefore printing the receipt with its layout but
             * without its design, which is why it never resembled what the
             * browser produces.
             *
             * It is 173KB against 11KB, read from local disk. That is not a
             * cost worth a receipt that looks wrong.
             */
            html += '<link href="' + assetBase + 'static/pages/print.css" rel="stylesheet" type="text/css" />';
            }
            html += '<style type="text/css" media="print">' + PosnicPro.paperCss(layout === 'a4' ? 'a4' : purchaseWidth) + '</style>';
            html += contents;
            html += '<div class="col-md-12 col-sm-12 col-xs-12"><div class="invoice-policy" style="text-align:center;">';
            if (image) {
            html += '<img style="display:inline-block;" src="' + image + '">';
            }
            if (printUrl === 'true') {
            html += '<div style="margin-top:4px;">' + PosnicPro.BRAND_URL + '</div>';
            }
            html += '</div></div>';
            html += '</body></html>';
            
            // Wait a moment for CSS to load before printing
            setTimeout(function() {
                /*
                 * Which printer gets the receipt.
                 *
                 * This asked for `printer.getDefaultName`, which does not exist
                 * on the bridge - it is `getDefault` - and then passed the
                 * function itself rather than calling it. Both mistakes landed
                 * on the same result: printerName was never a name, so every
                 * receipt went to whatever Windows had set as default, and a
                 * shop with a thermal printer beside an A4 one had no way to
                 * say which was which.
                 */
                Promise.resolve(purchaseProfile ? (purchaseProfile.printerName === 'default' ? undefined : purchaseProfile.printerName) : PosnicPro.resolveReceiptPrinter())
                .then(function (printerName) {
                    return window.electronAPI.printer.print(html, {
                    // undefined, not null: the main process treats undefined as
                    // "use the system default", where null is a bad argument.
                    printerName: printerName || undefined,
                    // Match the HTML sheet. The desktop fallback is a metre-long roll.
                    ...(purchaseProfile ? { pageSize: purchaseProfile.paperSize, copies: purchaseProfile.copies,
                        outputMethod:'html', strictPrinter:!!printerName, fitReceipt:layout!=='a4', fitLabelWidth:layout!=='a4'
                    } : layout ? { pageSize: layout === 'a4' ? 'a4' : PosnicPro.resolvePaperWidth() + 'mm' } : {}),
                    forceHtml: true,
                    silent: true,
                    printBackground: true,
                    margins: { marginType: 'none' }
                    });
                })
                .then(function (result) {
                    if (result && result.cancelled) return;
                    if (result && result.success) {
                    PosnicPro.afterPrint();
                    } else {
                    PosnicPro.alert(result && result.pending ? 'warning' : 'error', (result && result.error) ? result.error : 'Print failed');
                    }
                })
                .catch(function (err) {
                    PosnicPro.alert('error', (err && err.message) ? err.message : PosnicPro.i18n.t('lang_print_failed', 'Print failed'));
                });
            }, 200); // Wait 200ms for CSS to load
            return;
        }
        
            // Web: existing iframe print
        var data = layout || PosnicPro.resolvePrintType();

        var frame1 = $('<iframe />');
        frame1[0].name = "frame1";
        frame1.css({
            "position": "absolute",
            "top": "-1000000px"
        });
        let printUrlConfig = PosnicPro.local.get('print_url');
        let url = ((printUrlConfig === 'true') ? '<div style="text-align:center;">' + PosnicPro.BRAND_URL + '</div>' : '');
        $("body").append(frame1);
        var frameDoc = frame1[0].contentWindow ? frame1[0].contentWindow : frame1[0].contentDocument.document ? frame1[0].contentDocument.document : frame1[0].contentDocument;
        frameDoc.document.open();
        //Create a new HTML document.
        frameDoc.document.write((layout === 'a4' ? '<!doctype html>' : '') + '<html><head><title>.</title><base href="' + PosnicPro.escapeHtml(assetBase) + '">');
        frameDoc.document.write('</head><body style="margin-top:15px;">');
        //Append the external CSS file.
        if (data === 'a4') {
            frameDoc.document.write('<link href="' + assetBase + 'static/pages/a4print.css" rel="stylesheet" type="text/css" />');
        } else {
            frameDoc.document.write('<link href="' + assetBase + 'static/pages/print.css" rel="stylesheet" type="text/css" />');
        }
        frameDoc.document.write('<style type="text/css" media="print">' + PosnicPro.paperCss(layout === 'a4' ? 'a4' : purchaseWidth) + '</style>');
        frameDoc.document.write(contents);

        // Center barcode image and, if enabled, the URL in the print footer
        frameDoc.document.write('<div class="col-md-12 col-sm-12 col-xs-12"><div class="invoice-policy" style="text-align:center;">');
        if (image) {
            frameDoc.document.write('<img style="display:inline-block;" src="' + image + '">');
        }
        if (printUrlConfig === 'true') {
            frameDoc.document.write('<div style="margin-top:4px;">' + PosnicPro.BRAND_URL + '</div>');
        }
        frameDoc.document.write('</div></div>');

        frameDoc.document.write('</body></html>');
        frameDoc.document.close();

        // Open the print dialog only once its images and styles have loaded.
        var frameWindow = frame1[0].contentWindow || (frame1[0].contentDocument && frame1[0].contentDocument.defaultView);
        if (frameWindow && typeof frameWindow.print === 'function') {
            PosnicPro.waitForPrintAssets(frameWindow.document).then(function () {
                try {
                    frameWindow.focus();
                    frameWindow.print();
                } catch (e) {
                    PosnicPro.alert('error', PosnicPro.i18n.t('lang_print_failed', 'Print failed'));
                }
            }).catch(function (error) {
                console.warn('[print]', error.message);
                $(frame1).remove();
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_print_failed', 'Print failed'));
            });

            // Best-effort cleanup after printing.
            frameWindow.onafterprint = function () {
                PosnicPro.afterPrint();
                try {
                    $(frame1).remove();
                } catch (e) {
                    // ignore cleanup errors
                }
            };
        }

    },
    printBarcode: function (value) {
        // Legacy pages still read the visible canvas. Receipt printing passes
        // the current sale ID and uses the returned image, so it also works
        // before a template (and its canvas/input) has been mounted.
        if (!arguments.length) { value = $("#barcodeValue").val(); }
        var canvas = document.getElementById('canvasTarget') || document.createElement('canvas');
        try {
            var ctx = typeof canvas.getContext === 'function' && canvas.getContext('2d');
            if (!ctx) { return ''; }
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            // This plugin supports printable ASCII (Code 128 B/C) only. It returns
            // an unchanged jQuery object for unsupported input, not an error.
            if (value == null || !/^[\x20-\x7e]+$/.test(String(value)) || typeof $.fn.barcode !== 'function') { return ''; }
            var rendered = $(canvas).show().barcode(String(value), 'code128', {
                output: 'canvas',
                barWidth: $("#barWidth").val(),
                barHeight: $("#barHeight").val()
            });
            $("#barcodeTarget").hide();
            return rendered === false ? '' : canvas.toDataURL('image/png');
        } catch (error) {
            // An optional barcode must not prevent the receipt from printing.
            // Do not reuse an image from a previous sale after a failed render.
            console.warn('[print] Could not render receipt barcode');
            return '';
        }
    },

    /*
     * The shop's timezone, never null.
     *
     * THE WHITE PAGE THIS ENDS. localStorage carries no 'timezone' until the
     * first settings read lands, and local.get returns null before that - so
     * on a FRESH BROWSER ORIGIN (every brand-new shop's first visitor, every
     * new subdomain), moment().tz(null) hits moment-timezone's GETTER form,
     * returns undefined, and the .format() that follows throws inside the
     * ready handlers that reveal the page. The whole dashboard rendered
     * white with every request returning 200 - and it never reproduced for
     * anybody whose browser had ever loaded the shop before, which is why it
     * survived until the owner opened a brand-new shop in a brand-new tab.
     *
     * The fallback is the BROWSER'S own zone: for the seconds before the
     * server answers, where the person is standing is the best truth
     * available - and strictly better than a fixed default that is wrong on
     * every till outside one country.
     */
    timeZone: function () {
        var t = PosnicPro.local.get('timezone');
        if (t && t !== 'null' && t !== 'undefined') { return t; }
        try { return moment.tz.guess(); } catch (e) { return 'Asia/Kolkata'; }
    },

    commonDate: function () {
        // The shared minute timer also runs on lightweight pages without date fields.
        if (typeof $.fn.datepicker !== 'function') return;
        let timeZone = PosnicPro.timeZone();
        let dateTime = new Date();
        let currentDateTimeCentralTimeZone = moment(dateTime).tz(timeZone).format('YYYY/MM/DD hh:mm A');
        let currentDate = new Date(currentDateTimeCentralTimeZone);
        currentDate.toLocaleString('en', { timeZone: timeZone });
        $('.commonDate').datepicker({
            language: 'en',
            dateFormat: 'yyyy/mm/dd',
            maxDate: currentDate,
            startDate: new Date(new Date().toLocaleString('en', { timeZone: timeZone })),
            timeFormat: 'h:ii AA',
            timepicker: true,
            autoClose: false,
            dateTimeSeparator: ' ',
            todayButton: new Date(new Date().toLocaleString('en', { timeZone: timeZone })),
            toggleSelected: false
        });
        // Opening the calendar must not replace the outlet date with the PC clock.
        $('.commonDate').click(function () {
            $(".datepicker").show();
        });

        $('.field:last-child').remove();
        var r = $('<input/>').attr({
            type: "button",
            class: "field",
            value: "OK",
            onclick: "PosnicPro.okButtonClickListener()"
        });
        $(".datepicker").append(r);
        $('.field').css({
            'margin-left': '210px',
            'border-radius': '4px',
            'color': '#4EB5E6',
            'display': 'inline-flex',
            'justify-content': 'center',
            'align-items': 'center',
            'height': '25px',
            'cursor': 'pointer',
            'border': 'none',
            'background-color': '#fff',
            'font-weight': '350'
        });
        $('.field').mouseenter(function () {
            $('.field').css({ 'background-color': '#E7E7E7', 'color': '#4A4A4A' });
        });
        $('.field').mouseleave(function () {
            $('.field').css({ 'background-color': '#fff', 'color': '#4EB5E6' });
        });
        $(".commonDate").val(currentDateTimeCentralTimeZone);
    },

    okButtonClickListener: function () {
        $(".datepicker").hide();
    },

    commonEditDate: function (date) {
        $('#receiving_add_date,#time-format,#expenses_date').removeClass('commonDate');
        $('#receiving_add_date,#time-format,#expenses_date').addClass('commonEditDate');
        var currentDateTimeCentralTimeZone = moment(date).format('YYYY/MM/DD hh:mm A');

        var timeZone = PosnicPro.timeZone();
        $('.commonEditDate').datepicker({
            language: 'en',
            dateFormat: 'yyyy/mm/dd',
            startDate: new Date(new Date().toLocaleString('en', { timeZone: timeZone })),
            timeFormat: 'h:ii AA',
            timepicker: true,
            dateTimeSeparator: ' ',
            autoClose: true,
            todayButton: new Date(new Date().toLocaleString('en', { timeZone: timeZone })),
            toggleSelected: false,
            onSelect: function (selectedDate, selectedtime, inst) {
                $(inst.el).trigger('change');
            }
        });

        $("#receiving_add_date,#time-format,#expenses_date").val(currentDateTimeCentralTimeZone);
    },

    convertDate: function (date) {
        
        var dateformatsets = PosnicPro.local.get("dateformatset");
        var formatData = '';
        if (dateformatsets === "yyyy/mm/dd") {
            formatData = "YYYY/MM/DD";
        } else if (dateformatsets === "mm/dd/yyyy") {
            formatData = "MM/DD/YYYY";
        } else if (dateformatsets === "D mm/dd") {
            formatData = "ddd MM/DD";
        } else if (dateformatsets === "MM dd yyyy") {
            formatData = "MMMM DD YYYY";
        } else if (dateformatsets === "d MM yy") {
            formatData = "DD MMMM YY";
        } else if (dateformatsets === "dd/mm/yyyy") {
            formatData = "DD/MM/YYYY";
        } else {
            formatData = "ddd DD MMMM YY";
        }
        /*
         * Parse with the shapes we actually receive, not moment's guesser.
         * A bare moment(string) on a non-ISO value logs the RFC2822
         * deprecation warning - once per rendered date, thousands per
         * session on the lists. Known formats first; anything else goes
         * through Date, which is exactly where moment's fallback ended up
         * anyway, minus the console noise.
         */
        /*
         * The API's own stamp, parsed exactly instead of guessed.
         *
         * Every list endpoint dates its rows through utils/helpers.formatDate,
         * which writes MM/DD/YYYY hh:mm am/pm. That shape had no entry in the
         * format list below, so non-strict moment fell through to DD/MM/YYYY
         * and chewed across the separator: "08/09/2026 09:05 am" came back as
         * 20/09/2008 - wrong day AND wrong year - and "08/28/2026 08:59 am"
         * lost its time entirely and rendered as midnight (owner, on the
         * login history: "all are 12am only?"). Every screen showing a
         * string_date was affected: sign-ins, sales history, the panes.
         *
         * Matched here explicitly, so there is no guessing left to get wrong.
         * Anything that is not this exact shape falls through untouched.
         */
        var stamp = (typeof date === 'string')
            && date.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?[\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap])\.?m\.?$/i);
        if (stamp) {
            var hh = parseInt(stamp[4], 10) % 12;
            if (/p/i.test(stamp[7])) { hh += 12; }
            var exact = new Date(
                parseInt(stamp[3], 10), parseInt(stamp[1], 10) - 1, parseInt(stamp[2], 10),
                hh, parseInt(stamp[5], 10), parseInt(stamp[6] || '0', 10));
            if (!isNaN(exact.getTime())) {
                return (PosnicPro.local.get('timeformat') === 'enable')
                    ? moment(exact).format(formatData + ' ' + 'LT')
                    : moment(exact).format(formatData);
            }
        }
        var m = (date instanceof Date || typeof date === 'number')
            ? moment(date)
            : moment(date, [
                moment.ISO_8601,
                'YYYY/MM/DD hh:mm A',
                'YYYY/MM/DD',
                'YYYY-MM-DD HH:mm:ss',
                'DD/MM/YYYY',
                'MM/DD/YYYY',
            ], false);
        if (!m.isValid()) m = moment(new Date(date));
        // Only absolute timestamps need conversion; legacy shop-local stamps
        // and date-only inputs must keep their existing wall clock and date.
        if (date instanceof Date || typeof date === 'number' ||
            (typeof date === 'string' && /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(date))) {
            m = m.tz(PosnicPro.timeZone());
        }
        return (PosnicPro.local.get('timeformat') === 'enable') ? m.format(formatData + " " + "LT") : m.format(formatData);
    },
    convertFormatDateTime: function () {
        var dateformatsets = PosnicPro.local.get("dateformatset");
        var formatData = '';
        if (dateformatsets === "yyyy/mm/dd") {
            formatData = "YYYY/MM/DD";
        } else if (dateformatsets === "mm/dd/yyyy") {
            formatData = "MM/DD/YYYY";
        } else if (dateformatsets === "D mm/dd") {
            formatData = "ddd MM/DD";
        } else if (dateformatsets === "MM dd yyyy") {
            formatData = "MMMM DD YYYY";
        } else if (dateformatsets === "d MM yy") {
            formatData = "DD MMMM YY";
        } else if (dateformatsets === "dd/mm/yyyy") {
            formatData = "DD/MM/YYYY";
        } else {
            formatData = "ddd DD MMMM YY";
        }
        return formatData;
    },

    imageReadURL: function (input, collectionName, width, height) {
        var fileSize = input.files[0].size;
        if (fileSize < 5242880) {
            var validExtensions = ['gif', 'jpg', 'png', 'jpeg', 'bmp'];
            var fileName = input.files[0].name;
            var fileNameExt = fileName.substr(fileName.lastIndexOf('.') + 1);
            if ($.inArray(fileNameExt, validExtensions) === -1) {
                input.type = '';
                input.type = 'file';
                PosnicPro.alert('error', "Only these file types are accepted : " + validExtensions.join(', '));
            } else {
                if (input.files && input.files[0]) {
                    var reader = new FileReader();
                    reader.onload = function (e) {
                        $('#' + collectionName + '_logo').val(fileName);
                        $('#' + collectionName + '_image_upload')
                            .attr('src', e.target.result)
                            .width(width)
                            .height(height);
                    };
                    reader.readAsDataURL(input.files[0]);
                }
            }
        } else {
            PosnicPro.alert('error', "size should be less than 5MB !");
        }
    },

    resetForm: function (input) {
        var id = (input === 'sale') ? $('#sales_new_items_table tbody tr').find(':nth-child(8)').text() : $('#receiving_print tbody tr').find(':nth-child(6)').text();
        if (id !== '') {
            $('#reset_modal').modal('show');
            if (input === 'sale') {
                $('#resetReceivingButton').hide();
                $('#resetSaleButton').show();
                $('#resetHeading').html(PosnicPro.i18n.t('lang_newsale_title', 'Sale'));
            } else {
                $('#resetSaleButton').hide();
                $('#resetReceivingButton').show();
                $('#resetHeading').html(PosnicPro.i18n.t('lang_receiving_title', 'Receiving'));
            }
        }
    },

    deleteTableData: function (selectedTableRow, table) {
        // Fallback for Sales History: if the internal selection array is empty,
        // recompute the selected rows directly from the DOM so delete still works.
        if ((!selectedTableRow || selectedTableRow.length === 0) && table === 'sales') {
            selectedTableRow = [];
            $('#view_sales').find('tbody .sales-row-id:checked').each(function () {
                selectedTableRow.push($(this).val());
            });

            // Keep Sales module selection state and the bottom counter in sync.
            if (selectedTableRow.length > 0) {
                PosnicPro.sales_checkbox = selectedTableRow.slice(0);
                $('.showing-hide-show-sales').show();
                $('.showing-value-sales').html(selectedTableRow.length);
            }
        }

        if (selectedTableRow && selectedTableRow.length > 0) {
            $('.deleteCountValue').html(selectedTableRow.length);
            PosnicPro.deleteTableSelectedRowData(selectedTableRow, table);
        } else {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_select_must_atleast_one_row', 'Select must atleast one row!!.'));
        }
    },

    appendReportTableBody: function (report, selector) {

        var TableBody = {
            'salesreport': '<tr><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th class="text-center"><lang class="lang_newcustomer_title">Customer</lang></th><th class="text-center"><lang class="lang_customer_phone">Customer Phone</lang></th><th class="text-center"><lang class="lang_no_of_item">No.of Item</lang></th><th class="text-right"><lang class="lang_subtotal">Subtotal</lang></th><th class="text-right"><lang class="lang_module_tax">Tax</lang></th><th class="text-right"><lang class="lang_discount_title">Discount</lang></th><th class="text-right"><lang class="lang_price_title">Price</lang></th></tr>',
            'tax': '<tr><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th class="text-right"><lang class="lang_gst">GST</lang></th><th class="text-right">Tax[%]</th><th><lang class="lang_tax_description">Tax Description</lang></th><th class="text-right"><lang class="lang_sub_total">Sub Total</lang></th><th class="text-right"><lang class="lang_price_title">Price</lang></th></tr>',
            'receivingreport': '<tr><th></th><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_newsupplier_title">Supplier</lang></th><th class="text-right"><lang class="lang_supplier_phone">Supplier Phone</lang></th><th class="text-center"><lang class="lang_total_item">Total Item</lang></th><th class="text-right"><lang class="lang_total_title">Total</lang></th></tr>',
            'salesitemreport': '<tr><th></th><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_newcustomer_title">Customer</lang></th><th class="text-center"><lang class="lang_total_item">Total Item</lang></th><th class="text-right"><lang class="lang_price_title">Price</lang></th></tr>',
            'receivingitemreport': '<tr><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_newsupplier_title">Supplier</lang></th><th class="text-center"><lang class="lang_total_item">Total Item</lang></th><th class="text-right"><lang class="lang_price_title">Price</lang></th></tr>',
            'itemreport': '<tr><th>#</th><th><lang class="lang_item_name">Item name</lang></th><th class="text-center"><lang class="lang_units_sold">Units sold</lang></th><th class="text-center"><lang class="lang_sales_count">Sales count</lang></th><th class="text-right"><lang class="lang_profit">Profit</lang></th><th class="text-right"><lang class="lang_average_sale">Average sale</lang></th><th class="text-right"><lang class="lang_total_sales">Total sales</lang></th></tr>',
            'itemexpiry': '<tr><th>#</th><th><lang class="lang_itemname_title">Item Name</lang></th><th><lang class="lang_newcategory_title">Category</lang></th><th><lang class="lang_sku_title">SKU</lang></th><th><lang class="lang_expiry_date">Expiry Date</lang></th><th class="text-right"><lang class="lang_quantity">Quantity</lang></th><th class="text-right"><lang class="lang_company_price_2">Company Price</lang></th><th class="text-right"><lang class="lang_total_amount">Total Amount</lang></th></tr>',
            'categoryreport': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th class="text-center"><lang class="lang_total_no_of_item_sold">Total no. of item sold</lang></th><th class="text-right"><lang class="lang_profit">Profit</lang></th><th class="text-right"><lang class="lang_avg_sale">Avg.sale</lang></th><th class="text-right"><lang class="lang_total_sale">Total sale</lang></th></tr>',
            'customerreport': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_phone_title">Phone</lang></th><th class="text-center"><lang class="lang_no_of_purchase">No. of purchase</lang></th><th class="text-right"><lang class="lang_return_title">Return</lang></th><th class="text-right"><lang class="lang_avg_purchase">Avg.Purchase</lang></th><th class="text-right"><lang class="lang_total_purchase_2">Total purchase</lang></th></tr>',
            'supplierreport': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_phone_title">Phone</lang></th><th class="text-center"><lang class="lang_purchases">Purchases</lang></th><th class="text-right"><lang class="lang_avg_purchase">Avg.Purchase</lang></th><th class="text-right"><lang class="lang_total_purchase">Total purchase</lang></th></tr>',
            'userreport': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th class="text-center"><lang class="lang_no_of_sale">No. of sale</lang></th><th class="text-right"><lang class="lang_return_title">Return</lang></th><th class="text-right"><lang class="lang_profit">Profit</lang></th><th class="text-right"><lang class="lang_avg_sale_2">Avg.Sale</lang></th><th class="text-right"><lang class="lang_total_sale">Total sale</lang></th></tr>',
            'paymentsalesreport': '<tr><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_newcustomer_title">Customer</lang></th><th><lang class="lang_paymentmode">Payment Mode</lang></th><th><lang class="lang_paymentdescription_title">Payment Note</lang></th><th class="text-right"><lang class="lang_price_title">Price</lang></th></tr>',
            'paymentreceivingreport': '<tr><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_newsupplier_title">Supplier</lang></th><th><lang class="lang_paymentmode">Payment Mode</lang></th><th><lang class="lang_paymentdescription_title">Payment Note</lang></th><th class="text-right"><lang class="lang_price_title">Price</lang></th></tr>',
            'taxsalesreport': '<tr><th>#</th><th><lang class="lang_tax_name">Tax Name</lang></th><th class="text-right"><lang class="lang_amount_title">Amount</lang></th></tr>',
            'registerreport': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_time_opened">Time opened</lang></th><th><lang class="lang_time_closed">Time closed</lang></th><th class="text-right"><lang class="lang_float_amount">Float Amount</lang></th><th class="text-right"><lang class="lang_registeramount_title">Register amount</lang></th><th class="text-right"><lang class="lang_counted">Counted</lang></th><th class="text-right"><lang class="lang_differ">Difference</lang></th><th class="text-right"><lang class="lang_card">Card</lang></th></tr>',
            'pendingreport': '<tr><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th class="text-center"><lang class="lang_no_of_product">No. of product</lang></th><th class="text-right"><lang class="lang_total_title">Total</lang></th><th class="text-right"><lang class="lang_partial">Partial</lang></th><th class="text-right"><lang class="lang_due">Due</lang></th></tr>',
            'returnreport': '<tr><th>#</th><th><lang class="lang_sales_id">Sales Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_customer_name">Customer name</lang></th><th><lang class="lang_paymentmethod">Payment Method</lang></th><th><lang class="lang_no_of_item_2">No. of Item </lang></th><th class="text-right"><lang class="lang_return_amount">Return Amount</lang></th></tr>',
            'returnreceivingreport': '<tr><th>#</th><th><lang class="lang_receiving_id">Receiving Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_supplier_name_2">Supplier name</lang></th><th><lang class="lang_paymentmethod">Payment Method</lang></th><th><lang class="lang_no_of_item_2">No. of Item </lang></th><th class="text-right"><lang class="lang_return_amount">Return Amount</lang></th></tr>',
            'customerdetails': '<tr><th>#</th><th> Sale </th><th><lang class="lang_date_title">Date</lang></th><th class="text-center"><lang class="lang_process_title">Process</lang></th><th class="text-center"><lang class="lang_no_of_item_return">No. of item return</lang></th><th class="text-right"><lang class="lang_return_total">Return total</lang></th><th class="text-center"><lang class="lang_no_of_item_sold">No. of item sold</lang></th><th class="text-right"><lang class="lang_sale_total">Sale total</lang></th></tr>',
            'customertransactiondetails': '<tr><th>#</th><th> Date </th><th class="text-center"> Description </th><th> Type </th><th class="text-center"> Wallet </th><th class="text-center"> Paid </th><th class="text-center"> Pending </th><th class="text-center"> Total </th><th class="text-center"> Image </th><th class="text-center"> Action </th></tr>',
            'supplierdetails': '<tr><th>#</th><th> Purchase </th><th><lang class="lang_date_title">Date</lang></th><th class="text-center"><lang class="lang_process_title">Process</lang></th><th class="text-center"><lang class="lang_no_of_item_return">No. of item return</lang></th><th class="text-right"><lang class="lang_return_total">Return total</lang></th><th class="text-center"><lang class="lang_no_of_item_sold">No. of item sold</lang></th><th class="text-right"><lang class="lang_sale_total">Sale total</lang></th></tr>',
            'usersdetails': '<tr><th>#</th><th> Sale </th><th><lang class="lang_date_title">Date</lang></th><th class="text-right"><lang class="lang_amount_title">Amount</lang></th></tr>',
            'productdetails': '<tr><th>#</th><th> Name </th><th><lang class="lang_date_title">Date</lang></th><th class="text-right"><lang class="lang_sellingamount_title">Selling Amount</lang></th></tr>',
            'returndetails': '<tr><th>#</th><th> Name </th><th><lang class="lang_qty_title">Qty</lang></th><th class="text-right"> Amount</th></tr>',
            'registerdetails': '<tr><th>#</th><th> Sale </th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_payment_2">Payment</lang></th><th class="text-right"><lang class="lang_return_title">Return</lang></th><th class="text-right"><lang class="lang_amount_title">Amount</lang></th></tr>',
            'paymenttransaction': '<tr><th>#</th><th><lang class="lang_newsale_title">Sale</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_newuser_title">User</lang></th><th><lang class="lang_method_title">Method</lang></th><th class="text-right"><lang class="lang_amount_title">Amount</lang></th></tr>',
            'staffactivity': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_login_date_time">Login Date/Time</lang></th><th><lang class="lang_outlet">Outlet</lang></th><th><lang class="lang_ip_address">IP address</lang></th><th><lang class="lang_device_type">Device type</lang></th><th><lang class="lang_os">OS</lang></th><th><lang class="lang_browser">Browser</lang></th></tr>',
            'expensesreport': '<tr><th>#</th><th><lang class="lang_amount_title">Amount</lang></th><th><lang class="lang_type_title">Type</lang></th><th> Category </th><th><lang class="lang_recipientname_title">Recipient Name</lang></th><th><lang class="lang_approvedby">Approvedby</lang></th><th><lang class="lang_description_title">Description</lang></th></tr>',
            'transactionreport': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th class="text-right"><lang class="lang_credit_title">Credit</lang></th><th class="text-right"><lang class="lang_debit_title">Debit</lang></th><th class="text-right"><lang class="lang_wallet_amount">Wallet Amount</lang></th><th class="text-right"><lang class="lang_sales_pending">Sales Pending</lang></th><th class="text-right"><lang class="lang_overall_due">Overall Due</lang></th></tr>',
            'itemstock': '<tr><th>#</th><th><lang class="lang_item_name">Item name</lang></th><th class="text-center"><lang class="lang_on_hand">On hand</lang></th><th class="text-right"><lang class="lang_unit_cost">Unit cost</lang></th><th class="text-right"><lang class="lang_stock_at_cost">Stock at cost</lang></th><th class="text-right"><lang class="lang_selling_price_2">Selling price</lang></th><th class="text-right"><lang class="lang_stock_at_selling_price">Stock at selling price</lang></th></tr>'
        };

        var table = $(selector || '#view_' + report);
        table.find('thead.report-thead-tfoot,tfoot.report-thead-tfoot').html(TableBody[report]);
    },

    appendViewDataTableBody: function (table) {
        /*
         * Sweep the row-menu popups before the list re-renders.
         *
         * jquery.toolbar appends a `.tool-container` straight to <body> for
         * EVERY row's action button and ships no destroy method, so each
         * re-render orphaned another set - measured at ~196 detached nodes
         * per navigation cycle that were never released. Worse, the plugin
         * re-binds its handlers to `$('.tool-container')` (all of them) on
         * every init, so the cost compounds with each orphan left behind.
         * Every list render passes through here, and every container is
         * rebuilt per row anyway, so clearing them here is both safe and
         * the only place that catches all 14 lists.
         */
        $('body > .tool-container').remove();
        $('#BackupReportName').html(table + ' Document').css('textTransform', 'capitalize').show();
        /* Only the pages still on the OLD DataTable machinery keep an
           entry - the standard lists render their own headers, and their
           keys came out with them (owner: clean up after the redesign). */
        var TableBody = {
            'kothistory': '<tr><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th class="text-center table-number-hide"><lang class="lang_table_title">Table</lang></th><th class="text-center"><lang class="lang_no_of_pax_2">No.of.Pax</lang></th><th class="text-center order-type-column" width="10%"><lang class="lang_ordertype_title">Order Type</lang></th><th class="text-center" width="16%"><lang class="lang_action_title">Actions</lang></th></tr>',
            'branches': '<tr><th><input name="branches-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'branches\');"></th><th>#</th><th><lang class="lang_name_title">Name</lang></th><th class="text-right"><lang class="lang_phone_title">Phone</lang></th><th><lang class="lang_email_title">Email</lang></th><th><lang class="lang_address_title">Address</lang></th><th><lang class="lang_state_title">State</lang></th><th><lang class="lang_country_title">Country</lang></th><th class="text-center"><lang class="lang_action">Action</lang></th></tr>',
            'expenses': '<tr><th><input name="expenses-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'expenses\');"></th><th>#</th><th class="text-right"><lang class="lang_amount_title">Amount</lang></th><th><lang class="lang_type_title">Type</lang></th><th><lang class="lang_newcategory_title">Category</lang></th><th><lang class="lang_approved_by">Approved By</lang></th><th><lang class="lang_description_title">Description</lang></th><th class="text-center"><lang class="lang_action">Action</lang></th></tr>',
            'registers': '<tr><th data-module="user" data-access="delete"><input name="registers-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'registers\');"></th><th>#</th><th><lang class="lang_registername_title">Register name</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_user_name">User name</lang></th><th><lang class="lang_newbranch_title">Branch</lang></th><th class="text-right"><lang class="lang_registeramount_title">Register amount</lang></th><th class="text-center"><lang class="lang_action">Action</lang></th></tr>'
        };

        $(TableBody).each(function (key, val) {
            $(".datatable-thead-tbody").empty().html(val[table]);
        });

        /*
         * Skeleton rows while the list loads (S1 feel-fast).
         *
         * Every list used to clear to a blank white table with a corner
         * spinner; the page looked broken for however long the fetch took.
         * Ghost rows shaped like the data communicate "loading" without a
         * layout jump - the fetch's success handler replaces the tbody, so
         * they can never outlive the data. Column count comes from the
         * thead markup above, so the two cannot drift.
         */
        var head = TableBody[table];
        if (head) {
            PosnicPro.skeleton.fill(table, (head.match(/<th/g) || []).length);
        }
    },

    /* Ghost rows for a table that is fetching. The shimmer runs a bounded
       number of times so a failed fetch degrades to a calm grey ghost, not
       an infinite pulse beside an error toast. */
    skeleton: {
        ROWS: 8,
        fill: function (module, columns) {
            var tbody = $('#view_' + module).children('tbody');
            if (!tbody.length || !columns) return;
            var cells = '';
            for (var c = 0; c < columns; c++) {
                cells += '<td><span class="skeleton-cell"></span></td>';
            }
            var rows = '';
            for (var r = 0; r < PosnicPro.skeleton.ROWS; r++) {
                rows += '<tr class="skeleton-row">' + cells + '</tr>';
            }
            tbody.html(rows);
        },
    },

    appendRecyclebinDataTableBody: function (table) {
        var TableBody = {
            'sales': '<tr><th><input name="sales-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'sales\');"></th><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_newcustomer_title">Customer</lang></th><th><lang class="lang_process_title">Process</lang></th><th class="text-center"><lang class="lang_price_title">Price</lang></th><th width="16%"><lang class="lang_action_title">Actions</lang></th></tr>',
            'receivings': '<tr><th><input name="receivings-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'receivings\');"></th><th>#</th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_newsupplier_title">Supplier</lang></th><th><lang class="lang_userstatus">Status</lang></th><th class="text-center"><lang class="lang_price_title">Price</lang></th><th width="16%"><lang class="lang_action">Action</lang></th></tr>',
            'customers': '<tr><th><input name="customers-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'customers\');"></th><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_phone_title">Phone</lang></th><th><lang class="lang_email_title">Email</lang></th><th><lang class="lang_address_title">Address</lang></th><th><lang class="lang_action">Action</lang></th></tr>',
            'suppliers': '<tr><th><input name="suppliers-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'suppliers\');"></th><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_phone_title">Phone</lang></th><th><lang class="lang_email_title">Email</lang></th><th><lang class="lang_address_title">Address</lang></th><th><lang class="lang_action">Action</lang></th></tr>',
            'categories': '<tr><th><input name="categories-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'categories\');"></th><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_image">Image</lang></th><th><lang class="lang_discount_title">Discount </lang></th><th><lang class="lang_description_title">Description</lang></th><th><lang class="lang_action">Action</lang></th></tr>',
            'items': '<tr><th><input name="items-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'items\');"></th><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_image">Image</lang></th><th><lang class="lang_sku_title">SKU</lang></th><th><lang class="lang_price_title">Price</lang></th><th><lang class="lang_quantity">Quantity</lang></th><th width="15%"><lang class="lang_action">Action</lang></th></tr>',
            'branches': '<tr><th><input name="branches-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'branches\');"></th><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_phone_title">Phone</lang></th><th><lang class="lang_email_title">Email</lang></th><th><lang class="lang_address_title">Address</lang></th><th><lang class="lang_country_title">Country</lang></th><th><lang class="lang_state_title">State</lang></th><th><lang class="lang_action">Action</lang></th></tr>',
            'users': '<tr><th><input name="users-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'users\');"></th><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_image">Image</lang></th><th><lang class="lang_email_id">Email Id</lang></th><th> Type</th><th width="15%"><lang class="lang_action">Action</lang></th></tr>',
            'expenses': '<tr><th><input name="expenses-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'expenses\');"></th><th>#</th><th><lang class="lang_amount_title">Amount</lang></th><th><lang class="lang_type_title">Type</lang></th><th><lang class="lang_newcategory_title">Category</lang></th><th><lang class="lang_recipient">Recipient</lang></th><th><lang class="lang_approved_by">Approved By</lang></th><th><lang class="lang_description_title">Description</lang></th><th><lang class="lang_action">Action</lang></th></tr>',
            'registers': '<tr><th><input name="registers-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'registers\');"></th><th>#</th><th><lang class="lang_registername_title">Register name</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_id_title">Id</lang></th><th><lang class="lang_user_name">User name</lang></th><th><lang class="lang_newbranch_title">Branch</lang></th><th><lang class="lang_registeramount_title">Register amount</lang></th><th><lang class="lang_action">Action</lang></th></tr>',
            'stocklogs': '<tr><th><input name="stocklogs-select-all" type="checkbox" onclick="PosnicPro.checkboxSelectAll(this,\'stocklogs\');"></th><th>#</th><th><lang class="lang_sku_title">SKU</lang></th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_process_title">Process</lang></th><th><lang class="lang_opening_balance">Opening Balance</lang></th><th><lang class="lang_closing_balance">Closing Balance</lang></th><th><lang class="lang_action">Action</lang></th></tr>'
        };
        $(TableBody).each(function (key, val) {
            $(".datatable-thead-tbody").empty().html(val[table]);
        });
    },

    appendImportDataTableBody: function (table) {
        var TableBody = {
            'customers': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_phone_title">Phone</lang></th><th><lang class="lang_email_title">Email</lang></th><th><lang class="lang_address_title">Address</lang></th><th><lang class="lang_userstatus">Status</lang></th></tr>',
            'suppliers': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_phone_title">Phone</lang></th><th><lang class="lang_email_title">Email</lang></th><th><lang class="lang_address_title">Address</lang></th><th><lang class="lang_userstatus">Status</lang></th></tr>',
            'categories': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_discount_amount_2">Discount Amount</lang></th> <th><lang class="lang_discount_percentage_2">Discount Percentage</lang></th><th><lang class="lang_userstatus">Status</lang></th></tr>',
            'customercategory': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_description_title">Description</lang></th><th><lang class="lang_userstatus">Status</lang></th></tr>',
            'items': '<tr><th>#</th><th><lang class="lang_name_title">Name</lang></th><th><lang class="lang_category_name">Category Name</lang></th><th><lang class="lang_price_title">Price</lang></th><th><lang class="lang_quantity">Quantity</lang></th><th><lang class="lang_userstatus">Status</lang></th></tr>',
            'expenses': '<tr><th>#</th><th><lang class="lang_type_title">Type</lang></th><th><lang class="lang_amount_title">Amount</lang></th><th><lang class="lang_category_name">Category Name</lang></th><th><lang class="lang_notes_title">Notes</lang></th><th><lang class="lang_userstatus">Status</lang></th></tr>'
        };
        $(TableBody).each(function (key, val) {
            $(".import-datatable-thead").empty().html(val[table]);
        });
    },

    /*
     * "Select all N", the Gmail way.
     *
     * The table only ever holds one page of rows, so ticking the header box
     * selects that page - never the thousands behind it. Export could then
     * only ever write what was on screen, and a shop with 4000 items got a
     * file of 100 with nothing to say the rest were missing.
     *
     * When the page is fully ticked and there is more behind it, we offer to
     * select the whole filtered set. Taking that offer does not try to tick
     * rows that were never loaded - it raises a flag the export reads, and the
     * server exports every item under the same filter the list is showing.
     *
     * selectAllMatching holds the module name while that flag is up, and only
     * that module. It is dropped the moment the selection stops being "all":
     * a row unticked, a search changed, a page turned.
     */
    selectAllMatching: null,

    maybeOfferSelectAll: function (module) {
        var total = parseInt($('#view_' + module + '_total').text(), 10) || 0;
        var loaded = (PosnicPro[module + '_checkbox'] || []).length;
        if (total > loaded && loaded > 0) {
            $('.select-all-loaded-' + module).text(loaded);
            $('.select-all-total-' + module).text(total);
            $('.select-all-offer-' + module).show();
            $('.select-all-active-' + module).hide();
            $('.select-all-banner-' + module).show();
        } else {
            $('.select-all-banner-' + module).hide();
        }
    },

    activateSelectAllMatching: function (module) {
        PosnicPro.selectAllMatching = module;
        var total = parseInt($('#view_' + module + '_total').text(), 10) || 0;
        $('.select-all-total-' + module).text(total);
        $('.select-all-offer-' + module).hide();
        $('.select-all-active-' + module).show();
        $('.select-all-banner-' + module).show();
    },

    clearSelectAllMatching: function (module) {
        if (PosnicPro.selectAllMatching === module) {
            PosnicPro.selectAllMatching = null;
        }
        $('.select-all-banner-' + module).hide();
    },

    checkboxSelectAll: function (element, module) {

        if (element.checked) {
            $("#" + module + "_exportbtn").removeClass("disabled");
            $("#" + module + "_deletebtn").removeClass("disabled");
            $("#" + module + "_accessbtn").removeClass("disabled");
            $('#setting_restorebtn').removeClass("disabled");
            var tableId = $(element).closest('table').attr('id');
            var getRows = $('#' + tableId).find('tbody').find('tr');

            for (var i = 0; i < getRows.length; i++) {
                var values = $(getRows[i]).find('.' + module + '-row-id:eq(0)').val();
                PosnicPro[module + "_checkbox"][PosnicPro[module + "_checkbox"].length] = values;
            }
            $('.showing-hide-show-' + module).show();
            $('.showing-value-' + module).html(PosnicPro[module + "_checkbox"].length);
            $('.' + module + '-row-id').prop("checked", true);
            $('.' + module + '-row-id').closest('tr').addClass('dangerzoneBgColor');
            $('.' + module + '-row-id').closest('.dangerzoneBgColor').css({ 'background': '#edf0fc', 'border-bottom': '1px dotted #ccc' });
            // The page is fully ticked - offer to select everything behind it.
            PosnicPro.maybeOfferSelectAll(module);
        } else {
            $('.' + module + '-row-id').closest('.dangerzoneBgColor').css({ 'background': '#fff', 'border-bottom': '1px dotted #fff' });
            $("#" + module + "_exportbtn").addClass("disabled");
            $("#" + module + "_deletebtn").addClass("disabled");
            $("#" + module + "_accessbtn").addClass("disabled");
            $('#setting_restorebtn').addClass("disabled");
            $('.' + module + '-row-id').prop("checked", false);
            $('.' + module + '-row-id').closest('tr').removeClass('dangerzoneBgColor');
            var tableId = $(element).closest('table').attr('id');
            var getRows = $('#' + tableId).find('tbody').find('tr');
            for (var j = 0; j < PosnicPro[module + "_checkbox"].length; j++) {
                for (var i = 0; i < getRows.length; i++) {
                    var values = $(getRows[i]).find('.' + module + '-row-id:eq(0)').val();
                    if (PosnicPro[module + "_checkbox"][j] === values) {
                        var index = PosnicPro[module + "_checkbox"].indexOf(values);
                        PosnicPro[module + "_checkbox"].splice(index, 1);
                    }
                }
            }
            $('.showing-value-' + module).html(PosnicPro[module + "_checkbox"].length);
            ((PosnicPro[module + "_checkbox"].length) === 0) ? $('.showing-hide-show-' + module).hide() : $('.showing-hide-show-' + module).show();
            $('.variantcheckbox').css({ 'background': '#fff', 'border-bottom': '1px dotted #fff' });
            // Header box cleared - the selection is no longer "all".
            PosnicPro.clearSelectAllMatching(module);
        }
    },
    setSelectedCheckbox: function (total, module) {
        $('input:checkbox[name="' + module + '-select-all"]').prop("checked", false);
        for (var j = 0; j < total.length; j++) {

            var getRows = $('#view_' + module).find('tbody').find('tr');
            for (var i = 0; i < getRows.length; i++) {
                var values = $(getRows[i]).find('.' + module + '-row-id:eq(0)').val();

                if (total[j] === values) {
                    $('input:checkbox[name="' + module + '-select-all"]').prop("checked", true);
                }
            }
            $('#' + total[j] + '').prop("checked", true);
            $('#' + total[j] + '').closest('tr').addClass('dangerzoneBgColor');
            $('#' + total[j] + '').closest('.dangerzoneBgColor').css({ 'background': '#edf0fc', 'border-bottom': '1px dotted #ccc' });
            $('#variantbgcolor_' + total[j] + '').css({ 'background': '#edf0fc', 'border-bottom': '1px dotted #ccc' });
            $('.variantcheck_' + total[j] + '').prop("checked", true);
        }
    },

    /**
     * Handles individual checkbox selection in data tables.
     * Called when a single row checkbox is clicked.
     * @param {HTMLElement} element - The checkbox element that was clicked
     * @param {string} module - The module name (e.g., 'sales', 'customers', 'items')
     */
    checkboxSelectOne: function (element, module) {
        var value = $(element).val();

        // Initialize the checkbox array if it doesn't exist
        if (!PosnicPro[module + "_checkbox"]) {
            PosnicPro[module + "_checkbox"] = [];
        }

        if ($(element).prop("checked") === true) {
            // Add the value to the checkbox array if it's not already there
            if (PosnicPro[module + "_checkbox"].indexOf(value) === -1) {
                PosnicPro[module + "_checkbox"].push(value);
            }

            // Enable export and delete buttons
            $("#" + module + "_exportbtn").removeClass("disabled");
            $("#" + module + "_deletebtn").removeClass("disabled");
            $("#" + module + "_accessbtn").removeClass("disabled");
            $('#setting_restorebtn').removeClass("disabled");

            // Highlight the selected row
            $(element).closest('tr').addClass('dangerzoneBgColor');
            $(element).closest('.dangerzoneBgColor').css({ 'background': '#edf0fc', 'border-bottom': '1px dotted #ccc' });
            $('#variantbgcolor_' + value).css({ 'background': '#edf0fc', 'border-bottom': '1px dotted #ccc' });
        } else {
            // Remove the value from the checkbox array
            var index = PosnicPro[module + "_checkbox"].indexOf(value);
            if (index !== -1) {
                PosnicPro[module + "_checkbox"].splice(index, 1);
            }

            // Remove row highlight
            $(element).closest('tr').removeClass('dangerzoneBgColor');
            $(element).closest('tr').css({ 'background': '#fff', 'border-bottom': '1px dotted #fff' });
            $('#variantbgcolor_' + value).css({ 'background': '#fff', 'border-bottom': '1px dotted #fff' });

            // Disable buttons if no checkboxes are selected
            if (PosnicPro[module + "_checkbox"].length === 0) {
                $("#" + module + "_exportbtn").addClass("disabled");
                $("#" + module + "_deletebtn").addClass("disabled");
                $("#" + module + "_accessbtn").addClass("disabled");
                $('#setting_restorebtn').addClass("disabled");
            }

            // Uncheck select-all checkbox when any individual checkbox is unchecked
            $('input:checkbox[name="' + module + '-select-all"]').prop("checked", false);
            // One row dropped means the selection is no longer the whole set.
            PosnicPro.clearSelectAllMatching(module);
        }

        // Update the count display
        $('.showing-value-' + module).html(PosnicPro[module + "_checkbox"].length);

        // Show/hide the selection count area
        if (PosnicPro[module + "_checkbox"].length === 0) {
            $('.showing-hide-show-' + module).hide();
        } else {
            $('.showing-hide-show-' + module).show();
        }
    },

    getFormData: function ($form) {
        var unindexed_array = $form.serializeArray();
        var indexed_array = {};

        $.map(unindexed_array, function (n, i) {
            indexed_array[n['name']] = n['value'];
        });

        return indexed_array;
    },
    gstrXls: function (element, name) {
        var id = $(element).data('id');
        $('#' + id).table2excel({
            exclude: ".noExl",
            name: name,
            filename: name + "_Report_" + new Date().toISOString().replace(/[\-\:\.]/g, "") + ".xls",
            fileext: ".xls",
            exclude_img: true,
            exclude_links: true,
            exclude_inputs: true,
            preserveColors: false

        });
    },

    daterangeSetsearchData: function () {
        var module = currentHash;
        var removeData = "report"
        var reportSet = module.replace(removeData, '');
        PosnicPro.callbackfilter = {};
        var report_module = reportSet + 'report';
        var datset_id = $('#change_' + reportSet + '_view').data('id');
        if (module === report_module) {
            var index = '<button type="button" class="btn btn-primary-rgba" data-id="' + datset_id + '" id="change_' + reportSet + '_view">';
            PosnicPro.callbackfilter = {
                name: reportSet + 'root',
                nameset: 'viewPage',
                arguments: index
            };
            window['PosnicPro']['' + PosnicPro.callbackfilter.name]['' + PosnicPro.callbackfilter.nameset]('' + PosnicPro.callbackfilter.arguments)
        } else {
            var index = '<button type="button" class="btn btn-primary-rgba" data-id="' + module + '"></button>';
            PosnicPro.search(index, "Table");
        }


    },
    convertFileToDataURLviaFileReader: function (url, callback) {
        var xhr = new XMLHttpRequest();
        xhr.onload = function () {
            var reader = new FileReader();
            reader.onloadend = function () {
                callback(reader.result);
            }
            reader.readAsDataURL(xhr.response);
        };
        xhr.open('GET', url);
        xhr.responseType = 'blob';
        xhr.send();
    },
    nestedTaxCalculation: function (params) {
        var newArray = params.reduce(function (matcharryid, matcharryvalue) {
            //finding Index in the array where the tax_id matched
            var findIfNameExist = matcharryid.findIndex(function (item) {
                return item.tax_id === matcharryvalue.tax_id;
            });
            // if in the new array no such object exist where
            // tax_id matches then create a new object
            if (findIfNameExist === -1) {
                let obj = {
                    'tax_id': matcharryvalue.tax_id,
                    'tax_name': matcharryvalue.tax_name,
                    "value": [matcharryvalue]
                };
                matcharryid.push(obj);
            } else {
                // if name tax_id matches , then push the value
                matcharryid[findIfNameExist].value.push(matcharryvalue);
            }
            return matcharryid;

        }, []);
        newArray.forEach(x => x.amount = x.value.reduce((val, cur) => val + cur.tax_value, 0));
        return newArray;
    },
    getAllUrlParams: function (url) {
        var queryString = url ? url.split('?')[1] : window.location.search.slice(1);
        var params = new Map();

        if (queryString) {
            queryString = queryString.split('#')[0];
            var arr = queryString.split('&');

            for (var i = 0; i < arr.length; i++) {
                var a = arr[i].split('=');
                var paramName = a[0];
                let arrayValue = arr[i].replace("" + paramName + "=", "");
                var paramValue = typeof (a[1]) === 'undefined' ? true : arrayValue;
                if (typeof paramValue === 'string')
                    paramValue = paramValue;

                if (paramName.match(/\[(\d+)?\]$/)) {
                    var key = paramName.replace(/\[(\d+)?\]/, '');
                    var values = params.get(key);
                    if (!Array.isArray(values))
                        values = [];

                    if (paramName.match(/\[\d+\]$/)) {
                        var index = Number(/\[(\d+)\]/.exec(paramName)[1]);
                        while (values.length < index) values.push(undefined);
                        values.splice(index, 1, paramValue);
                    } else {
                        values.push(paramValue);
                    }
                    params.set(key, values);
                } else {
                    var existing = params.get(paramName);
                    if (typeof existing === 'undefined') {
                        params.set(paramName, paramValue);
                    } else if (typeof existing === 'string') {
                        params.set(paramName, [existing, paramValue]);
                    } else {
                        existing.push(paramValue);
                    }
                }
            }
        }

        return Object.fromEntries(params);
    },
    removeDuplicates: function (arr) {
        return arr.filter((item,
            index) => arr.indexOf(item) === index);
    },
    toggleVisibility: function (key, className, root) {
        var target = root ? root.find(className) : $(className);
        (PosnicPro.local.get(key) === 'on') ? target.show() : target.hide();
    },
    importTableHeader: function (table) {
        var headersMap = {
            customers: ['name', 'phone', 'email', 'address'],
            suppliers: ['name', 'phone', 'email', 'address'],
            categories: ['name', 'discount_amount', 'discount_percentage', 'description'],
            customercategory: ['name', 'description'],
            // hsncode/hsndescription/tax_name are accepted by the server import;
            // they were missing here, which silently dropped them on re-import.
            items: ['name', 'itemid', 'barcode_id', 'supplier_name', 'category_name', 'discount_amount', 'discount_percentage', 'tax', 'tax_type', 'tax_name', 'hsncode', 'hsndescription', 'mrp_price', 'company_price', 'selling_price', 'available_quantity', 'unit', 'sort_order', 'stock_locations'],
            expenses: ['amount', 'type', 'category', 'recipientname', 'approvedby', 'description'],
            employees: ['Id', 'Name', 'Phone', 'Email', 'Address', 'Country', 'State', 'City']
        };
        return headersMap[table] || [];
    },

    /*
     * Smart column matching for imports. Shops migrate from other POS systems
     * whose headers never match ours exactly - "Product Name", "MRP", "Rate",
     * "SKU", "GST%". This maps common header names (lower-cased) to our field,
     * so those columns land correctly instead of being silently dropped.
     */
    importHeaderAlias: function (table) {
        var maps = {
            items: {
                'name': 'name', 'item name': 'name', 'product name': 'name', 'product': 'name', 'item': 'name', 'description': 'name', 'item description': 'name', 'title': 'name', 'particulars': 'name',
                'itemid': 'itemid', 'sku': 'itemid', 'item code': 'itemid', 'itemcode': 'itemid', 'code': 'itemid', 'item id': 'itemid', 'product code': 'itemid', 'article': 'itemid', 'article no': 'itemid', 'ref': 'itemid',
                'barcode_id': 'barcode_id', 'barcode': 'barcode_id', 'bar code': 'barcode_id', 'ean': 'barcode_id', 'upc': 'barcode_id',
                'category_name': 'category_name', 'category': 'category_name', 'group': 'category_name', 'department': 'category_name', 'item group': 'category_name',
                'supplier_name': 'supplier_name', 'supplier': 'supplier_name', 'vendor': 'supplier_name', 'brand': 'supplier_name', 'manufacturer': 'supplier_name',
                'mrp_price': 'mrp_price', 'mrp': 'mrp_price', 'max price': 'mrp_price', 'maximum retail price': 'mrp_price', 'list price': 'mrp_price', 'm.r.p': 'mrp_price', 'm.r.p.': 'mrp_price',
                'company_price': 'company_price', 'cost': 'company_price', 'cost price': 'company_price', 'purchase price': 'company_price', 'buy price': 'company_price', 'buying price': 'company_price', 'purchase rate': 'company_price', 'cp': 'company_price', 'landing cost': 'company_price',
                'selling_price': 'selling_price', 'selling price': 'selling_price', 'sale price': 'selling_price', 'sales price': 'selling_price', 'price': 'selling_price', 'rate': 'selling_price', 'sell price': 'selling_price', 'unit price': 'selling_price', 'sp': 'selling_price', 'retail price': 'selling_price',
                'tax': 'tax', 'gst': 'tax', 'tax %': 'tax', 'tax percent': 'tax', 'tax percentage': 'tax', 'vat': 'tax', 'gst %': 'tax', 'gst percentage': 'tax', 'tax rate': 'tax',
                'tax_type': 'tax_type', 'tax type': 'tax_type',
                'tax_name': 'tax_name', 'tax name': 'tax_name',
                'hsncode': 'hsncode', 'hsn': 'hsncode', 'hsn code': 'hsncode', 'hsn/sac': 'hsncode', 'hsn sac': 'hsncode', 'hsncode/sac': 'hsncode',
                'hsndescription': 'hsndescription', 'hsn description': 'hsndescription',
                'available_quantity': 'available_quantity', 'quantity': 'available_quantity', 'qty': 'available_quantity', 'stock': 'available_quantity', 'opening stock': 'available_quantity', 'available quantity': 'available_quantity', 'stock qty': 'available_quantity', 'in stock': 'available_quantity', 'current stock': 'available_quantity',
                'unit': 'unit', 'uom': 'unit', 'units': 'unit', 'measure': 'unit', 'unit of measure': 'unit',
                'discount_amount': 'discount_amount', 'discount amount': 'discount_amount', 'discount': 'discount_amount', 'disc': 'discount_amount', 'disc amount': 'discount_amount',
                'discount_percentage': 'discount_percentage', 'discount %': 'discount_percentage', 'discount percent': 'discount_percentage', 'discount percentage': 'discount_percentage', 'disc %': 'discount_percentage',
                'stock locations': 'stock_locations', 'stock location': 'stock_locations', 'stock_location': 'stock_locations',
                'item location': 'stock_locations', 'item_location': 'stock_locations', 'item locations': 'stock_locations', 'item_locations': 'stock_locations',
                'location': 'stock_locations', 'locations': 'stock_locations',
                'sort_order': 'sort_order', 'sort order': 'sort_order', 'sort': 'sort_order', 'order': 'sort_order'
            }
        };
        return maps[table] || {};
    }
};

/*** Common Function For LocalStorage ***/
/*
 * Phone inputs, built when they are wanted rather than at boot.
 *
 * intl-tel-input renders its whole country list into the DOM the moment it
 * initialises: ~1,222 nodes EACH. Three of them were live on the dashboard -
 * 3,666 nodes, 14% of the entire document - for dropdowns behind forms most
 * sessions never open, and all three were built inside the first second,
 * which is exactly the window where iPhones were dying (OWNER_QUEUE 193/195).
 *
 * Nothing about the call sites changes: the instance property is a getter,
 * so `PosnicPro.customers.customer_phone.isValidNumber()` still works and
 * simply builds the widget at that moment. Three triggers, whichever comes
 * first: the user focusing the field, any code touching the property, or -
 * on desktop only - an idle callback, so the flag appears without anyone
 * noticing a change. Phones skip the idle build on purpose: there the whole
 * point is that those nodes never exist unless the field is used.
 */
/*
 * "Collapse the menu so this screen gets the room" - what the sale, item
 * and receiving screens have always done on entry. The catch is that
 * 'toggle-menu' is two different states depending on the breakpoint: on
 * desktop the theme reads it as menu COLLAPSED to the icon rail, but on a
 * phone the hamburger toggles the very same class to mean menu OPEN (an
 * unwrapped `.toggle-menu .leftbar { margin-left: 0 }` in the theme wins
 * over the phone's off-canvas hide by specificity). So a screen adding it
 * unconditionally was opening the full menu OVER itself on every phone.
 * One door for the gesture, with the breakpoint check inside.
 */
PosnicPro.collapseMenuForWorkspace = function () {
    if (window.matchMedia('(min-width: 768px)').matches) {
        $('.vertical-layout').addClass('toggle-menu');
    }
};

PosnicPro.renderNoRecords = function (selector, message) {
    var wrapper = $('<div class="text-center text-dark"><p></p></div>');
    wrapper.find('p').text(message);
    $(selector).empty().append(wrapper);
};

PosnicPro.lazyPhoneInput = function (selector, target, prop, opts) {
    var made = null;
    function build() {
        if (made) { return made; }
        var el = document.querySelector(selector);
        if (!el) { return null; }
        try {
            var existing = window.intlTelInputGlobals && window.intlTelInputGlobals.getInstance(el);
            made = existing || window.intlTelInput(el, opts || {});
        } catch (e) { return null; }
        return made;
    }
    try {
        Object.defineProperty(target, prop, { configurable: true, get: build });
    } catch (e) { target[prop] = build(); }
    $(document).on('focusin', selector, build);
    if (!window.__mobileSafeMode) {
        var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 4000); };
        idle(function () { build(); });
    }
    return build;
};

// Outlet windows own their billing preferences; authentication remains shared.
var billingWindowId = new URLSearchParams(window.location.search).get('billing_window') || '';
if (!/^[a-f0-9]{24}$/.test(billingWindowId)) billingWindowId = '';
var billingWindowStore = null;
if (billingWindowId) {
    var billingStoreKey = 'posnic.outlet.window.' + billingWindowId;
    // Old builds persisted the whole window snapshot, including contact details.
    sessionStorage.removeItem(billingStoreKey);
    if (!billingWindowStore) {
        billingWindowStore = {};
        for (var storageIndex = 0; storageIndex < localStorage.length; storageIndex++) {
            var storageKey = localStorage.key(storageIndex);
            if (!/token|password|secret/i.test(storageKey)) billingWindowStore[storageKey] = localStorage.getItem(storageKey);
        }
        delete billingWindowStore.cash_register_id;
    }
    var lockedBranch = new URLSearchParams(window.location.search).get('billing_branch');
    if (/^[a-f0-9]{24}$/.test(lockedBranch || '')) billingWindowStore.branch_id_set = lockedBranch;
}
PosnicPro.local = {
    volatile: Object.create(null),
    setVolatile: function (key, value) {
        this.volatile[key] = String(value);
        if (billingWindowStore) billingWindowStore[key] = String(value);
        localStorage.removeItem(key);
    },
    set: function (key, value) {
        if (billingWindowStore) {
            if (key === 'branch_id_set' && String(value) !== billingWindowStore.branch_id_set) return;
            billingWindowStore[key] = String(value);
            // Window state stays in memory; reopening revalidates the register through the API.
        } else localStorage.setItem(key, value);
    },
    get: function (key) {
        if (Object.prototype.hasOwnProperty.call(this.volatile, key)) return this.volatile[key];
        var value = billingWindowStore ? (billingWindowStore[key] ?? null) : localStorage.getItem(key);
        if (key === 'currencySign' && (value == null || value === 'null' || value === 'undefined')) return '';
        return value;
    },
    // Needed to put a setting back to "never chosen" rather than to an empty
    // string, which is a different thing: code here falls back on absence, and
    // an empty value would defeat that.
    remove: function (key) {
        delete this.volatile[key];
        if (billingWindowStore) { delete billingWindowStore[key]; }
        else localStorage.removeItem(key);
    }
};

/*
 * Language, for text JavaScript writes after the page is built.
 *
 * The HTML is translated at build time. Anything drawn later - a button that
 * says Save until you edit something and then says Update - was not, and was
 * handled like this, in fifteen files:
 *
 *     (PosnicPro.local.get('language_herf') === 'ta_dashboard.html')
 *         ? $('#branch_title').text('...') : $('#branch_title').text(PosnicPro.i18n.t('lang_edit_title', 'Edit'));
 *
 * Three problems in one line. The language was identified by a FILENAME. It
 * was a two-way branch, so a third language did not fit without editing all
 * sixty-three of them. And the words lived in code, where no translator could
 * reach them and where nine of them in sales.js had been silently corrupted
 * into mojibake - Tamil bytes read as Latin-1 - and shipped to the sale
 * screen, the most used screen in the product.
 *
 * Now: a language CODE, one dictionary per language as data, and one function.
 *
 * The English is always passed in as the fallback. That is the whole safety
 * property - before the pack loads, if the pack 404s, if a key is missing or
 * a language is half translated, the caller still gets real English rather
 * than "undefined", which is exactly what the build already does for HTML.
 *
 * See Intranet docs/MULTI_LANGUAGE_ARCHITECTURE.md.
 */
PosnicPro.i18n = {
    _dict: null,
    _code: null,
    /* Original English nodes are kept outside the mutable DOM. */
    _english: new WeakMap(),

    /*
     * 'en' | 'ta' | ...
     *
     * Read from the legacy `language_herf`, which holds a page filename like
     * 'ta_dashboard.html'. Existing installs already have that value, so it is
     * migrated rather than reset - resetting would silently put every Tamil
     * shop back into English on upgrade.
     */
    code: function () {
        if (PosnicPro.i18n._code) return PosnicPro.i18n._code;
        var stored = PosnicPro.local.get('language_code');
        if (!stored) {
            var href = PosnicPro.local.get('language_herf') || '';
            var m = /^([a-z]{2}(?:-[A-Za-z]{2,4})?)_/.exec(href);
            if (!m) {
                /* Nothing chosen, ever. English for now, and NOT written back:
                   a stored value looks exactly like a choice, and the first-run
                   detection below only runs for a machine that never chose. */
                return 'en';
            }
            stored = m[1];
            PosnicPro.local.set('language_code', stored);
        }
        PosnicPro.i18n._code = stored;
        return stored;
    },

    /* Has anybody on this machine ever picked a language? */
    chosen: function () {
        return !!(PosnicPro.local.get('language_code') || PosnicPro.local.get('language_herf'));
    },

    is: function (code) {
        return PosnicPro.i18n.code() === code;
    },

    /*
     * The user picked a language.
     *
     * Still takes the page filename, because until the HTML stops being built
     * per language that filename is also where the browser has to go. It
     * records the CODE alongside it, and drops the cached value so the next
     * t() answers as the new language rather than the one being left.
     */
    select: function (href) {
        var m = /^([a-z]{2}(?:-[A-Za-z]{2,4})?)_/.exec(String(href || ''));
        var code = m ? m[1] : 'en';
        PosnicPro.local.set('language_herf', href);
        PosnicPro.local.set('language_code', code);
        PosnicPro.i18n._code = code;
        PosnicPro.i18n._dict = null;
        /* the server's words are per-language too, and its lookup index is
           built from them - both go, or the next toast answers in the language
           being left */
        PosnicPro.i18n._says = null;
        PosnicPro.i18n._saysIndex = null;
        return code;
    },

    /*
     * t('lang_edit', 'Edit')
     *
     * The second argument is not optional in spirit: it is the English the old
     * code carried in its else branch, and it is what ships when anything at
     * all goes wrong.
     */
    t: function (key, english) {
        var custom = PosnicPro.wording && PosnicPro.wording.values();
        if (custom && Object.prototype.hasOwnProperty.call(custom, key)) return custom[key];
        var d = PosnicPro.i18n._dict;
        if (d && Object.prototype.hasOwnProperty.call(d, key)) {
            var value = d[key];
            /* An empty entry is not a translation. Treating it as one is how a
               generated skeleton blanks a button. */
            if (typeof value === 'string' && value.trim() !== '') return value;
        }
        return english;
    },

    /*
     * Scripts written right to left, by BCP 47 primary subtag.
     *
     * The document direction follows the language, so Arabic mirrors the
     * layout without its pack having to say so - and a language this list
     * does not know is left to right, the safe default for a till.
     */
    /* Attributes people read. Marked in the markup as data-t-<attr>="key"
       by the tagger, translated here, restored by restore(). */
    _attrs: ['placeholder', 'title', 'aria-label'],

    _rtl: { ar: 1, he: 1, fa: 1, ur: 1, ps: 1, sd: 1, ug: 1, yi: 1, dv: 1, ckb: 1 },

    rtl: function (code) {
        var primary = String(code || '').toLowerCase().split('-')[0];
        return !!PosnicPro.i18n._rtl[primary];
    },

    /*
     * Tell the document which language it is in.
     *
     * <html lang> is what screen readers, spell-checkers, hyphenation and font
     * fallback read: a Tamil page marked lang="en" gets English hyphenation
     * and whichever font the browser reaches for first. dir="rtl" is the
     * whole of Arabic's text layout - the browser mirrors text, tables and
     * inline flow from that one attribute, and static/style/css/rtl.css
     * mirrors the chrome. Runs before the pack arrives, so direction never
     * waits on a fetch.
     */
    mark: function () {
        if (typeof document === 'undefined' || !document.documentElement) return;
        var code = PosnicPro.i18n.code();
        document.documentElement.setAttribute('lang', code);
        document.documentElement.setAttribute('dir', PosnicPro.i18n.rtl(code) ? 'rtl' : 'ltr');
    },

    /*
     * The language a first run should start in.
     *
     * BCP 47 lookup (RFC 4647): walk the browser's preferences in order and
     * take the first one this build ships, trying the full tag ('pt-BR') and
     * then its primary subtag ('pt'). English when nothing matches. Only ever
     * consulted for a machine where nobody has chosen - a choice, once made,
     * is never second-guessed by the operating system's locale.
     *
     * `preferred` is for tests; the browser's list is the real input.
     */
    detect: function (offered, preferred) {
        var byCode = {};
        (offered || []).forEach(function (l) {
            if (l && l.code) byCode[String(l.code).toLowerCase()] = String(l.code);
        });
        var nav = (typeof navigator !== 'undefined') ? navigator : {};
        var prefs = preferred
            || (nav.languages && nav.languages.length ? nav.languages : [nav.language || 'en']);
        for (var i = 0; i < prefs.length; i++) {
            var tag = String(prefs[i] || '').toLowerCase();
            if (!tag) continue;
            if (byCode[tag]) return byCode[tag];
            // Match script/region variants without choosing the wrong Chinese script.
            var aliases = { 'zh': 'zh-cn', 'zh-hans': 'zh-cn', 'zh-hans-cn': 'zh-cn',
                'zh-sg': 'zh-cn', 'zh-hans-sg': 'zh-cn', 'zh-hant': 'zh-tw',
                'zh-hant-tw': 'zh-tw', 'zh-hk': 'zh-tw', 'zh-mo': 'zh-tw',
                'zh-hant-hk': 'zh-tw', 'zh-hant-mo': 'zh-tw', 'no': 'nb', 'no-no': 'nb',
                'fil': 'tl', 'fil-ph': 'tl', 'iw': 'he', 'iw-il': 'he' };
            if (aliases[tag] && byCode[aliases[tag]]) return byCode[aliases[tag]];
            var primary = tag.split('-')[0];
            if (byCode[primary]) return byCode[primary];
        }
        return 'en';
    },

    /*
     * Fetch this shop's language pack, once.
     *
     * English loads nothing at all - it is in the markup and in every t()
     * call, so there is nothing to fetch and no request to fail.
     *
     * Deliberately not awaited by callers. The pack is a local file behind the
     * service worker and lands long before any button is clicked; if it were
     * ever late, t() returns English for a moment rather than blocking the
     * page on a network read.
     */
    load: function () {
        var code = PosnicPro.i18n.code();
        PosnicPro.i18n.mark();
        if (code === 'en' || PosnicPro.i18n._dict) return Promise.resolve();
        return Promise.all([
            fetch('languages/' + code + '.json')
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (json) { if (json) PosnicPro.i18n._dict = json; })
                .catch(function () { /* English is already the answer */ }),
            /*
             * The words the SERVER writes, keyed by the English itself. A
             * separate file because it is a separate source: it can be a
             * version behind the till, and a message it has never heard of
             * must still print. Its absence costs nothing - say() falls
             * through to the English it was handed.
             */
            fetch('languages/msg-' + code + '.json')
                .then(function (r) { return r.ok ? r.json() : null; })
                .then(function (json) { if (json) PosnicPro.i18n._says = json; })
                .catch(function () { /* the server's English, as today */ }),
        ]).then(function () { });
    },

    /*
     * Say what the server said, in this language.
     *
     * Every save, delete and refusal a shopkeeper sees is a toast whose words
     * came from the API - `{ type: 'success', message: 'Customer added
     * successfully' }` - printed as it arrived by five hundred call sites. No
     * <lang> tag and no key can reach it, so it was English in every language
     * on the messages a cashier reads most often.
     *
     * The API cannot carry the key itself. It ships separately, so a till on a
     * new build talking to a server one release behind would be handed a key
     * it has never seen and would print it raw. The ENGLISH is the identity
     * instead, which is what gettext has done for thirty years: an unknown
     * message, an untranslated one, or a missing file all fall through to
     * exactly the words that arrive today.
     *
     * Matching ignores case and runs of space, because a message that gained a
     * capital or lost a double space is the same sentence. Anything with a
     * value interpolated into it will not match, and should not: half of that
     * string is a number.
     */
    _says: null,
    say: function (text) {
        if (typeof text !== 'string' || !text) return text;
        var says = PosnicPro.i18n._says;
        if (!says) return text;
        var said = says[text];
        if (typeof said === 'string' && said) return said;
        var key = text.replace(/\s+/g, ' ').trim().toLowerCase();
        if (!PosnicPro.i18n._saysIndex) {
            var index = {};
            for (var english in says) {
                if (!Object.prototype.hasOwnProperty.call(says, english)) continue;
                index[english.replace(/\s+/g, ' ').trim().toLowerCase()] = says[english];
            }
            PosnicPro.i18n._saysIndex = index;
        }
        said = PosnicPro.i18n._saysIndex[key];
        return (typeof said === 'string' && said) ? said : text;
    },

    /*
     * Translate the markup in place.
     *
     * Pages are built ONCE now, in English, and carry their keys with them:
     *
     *     <lang class="lang_item_name">Item name</lang>
     *     <title data-t="lang_login_here">Login Here</title>
     *
     * The <lang> element stays where the words are ordinary content. Inside
     * <title> and <option> the parser will not build an element for it, so
     * the build hoists the key onto the parent instead - both are handled
     * here, because a caller should not have to know which is which.
     *
     * English does nothing at all: the markup is already English, so there is
     * no work, no flicker and nothing to get wrong.
     *
     * Takes a root so markup rendered later - a modal, an AJAX table - can be
     * translated the moment it exists rather than waiting for a reload.
     */
    /*
     * The few tags a translation is allowed to carry.
     *
     * Not a general HTML subset - just what the packs actually need: a feather
     * icon before "Download", and the <span> the code later rewrites with a
     * screen name. Anything else is unwrapped, keeping its text.
     */
    _allowedTags: { SPAN: 1, I: 1, B: 1, STRONG: 1, EM: 1, SMALL: 1, BR: 1, U: 1 },
    _allowedAttrs: { id: 1, class: 1 },

    /*
     * Put a translation that carries markup onto the page, safely.
     *
     * This was `el.innerHTML = value`, justified by a comment saying the packs
     * were "this repository's own files... not user input". That was true when
     * it was written and stopped being true the same week, when translations
     * were opened to outside contributors and twelve packs were seeded for
     * strangers to correct. A pack is now a pull request reviewed by somebody
     * who by definition cannot read the language: `<img src=x onerror=...>`
     * inside a Malayalam string looks exactly like Malayalam. Signing the asset
     * channel proves where a pack came from, never that it is safe to run.
     *
     * The parse happens inside a <template>, whose content is an inert
     * fragment - scripts do not run and images do not load, even for what is
     * about to be thrown away. Only then is the tree walked and anything
     * outside the allowlist removed, so what reaches the page is a small,
     * known set of tags carrying nothing but id and class.
     */
    _setMarkup: function (el, value) {
        var doc = el.ownerDocument;
        var tpl = doc.createElement('template');
        /* Inert: nothing here is rendered, fetched or executed. */
        tpl.innerHTML = value;

        var clean = function (node) {
            var child = node.firstChild;
            while (child) {
                var next = child.nextSibling;
                if (child.nodeType === 1) {
                    if (!PosnicPro.i18n._allowedTags[child.tagName]) {
                        /* Unwrap rather than delete: a translator who wrapped a
                           word in something we do not allow still wrote the
                           word, and losing it silently would be worse. */
                        clean(child);
                        while (child.firstChild) node.insertBefore(child.firstChild, child);
                        node.removeChild(child);
                    } else {
                        var attrs = child.attributes;
                        for (var a = attrs.length - 1; a >= 0; a--) {
                            if (!PosnicPro.i18n._allowedAttrs[attrs[a].name.toLowerCase()]) {
                                child.removeAttribute(attrs[a].name);
                            }
                        }
                        clean(child);
                    }
                } else if (child.nodeType !== 3) {
                    /* Comments and anything else carry no words. */
                    node.removeChild(child);
                }
                child = next;
            }
        };
        clean(tpl.content);

        while (el.firstChild) el.removeChild(el.firstChild);
        el.appendChild(tpl.content);
    },

    apply: function (root) {
        var dict = PosnicPro.i18n._dict;
        var custom = PosnicPro.wording && PosnicPro.wording.values();
        if (custom) dict = Object.assign({}, dict || {}, custom);
        if (!dict) return;
        var scope = root || document;
        var set = function (el, key) {
            if (!key) return;
            var scoped = custom && el.getAttribute('data-wording-key');
            var value = scoped && Object.prototype.hasOwnProperty.call(custom, scoped) ? custom[scoped] : dict[key];
            /* Missing or blank leaves the English that is already there. */
            if (typeof value !== 'string' || value.trim() === '') return;
            /* The English is in no pack - it is what the page shipped with.
               Keep clones outside the mutable DOM the first time it is
               overwritten, so a switch back to English is a restore rather
               than a reload. */
            if (!PosnicPro.i18n._english.has(el)) {
                var original = [];
                for (var child = el.firstChild; child; child = child.nextSibling) {
                    original.push(child.cloneNode(true));
                }
                PosnicPro.i18n._english.set(el, original);
            }
            /*
             * A handful of strings carry an &nbsp; or similar entity. Three
             * cases:
             *
             *   the page has markup, the words do not   -> keep the page's
             *                                              icon, swap the words
             *   plain text on both sides                -> the common case
             *   the translation contains a tag          -> shown as text
             *
             * A TAG IS NEVER TREATED AS MARKUP. This used to read
             * `if (/[<&]/.test(value)) el.innerHTML = value`, justified by the
             * packs being "this repository's own files... not user input".
             *
             * That stopped being true the day translations were opened to
             * outside contributors. A pack is now a pull request from a
             * stranger, reviewed by somebody who by definition cannot read the
             * language - `<img src=x onerror=...>` in a Malayalam string looks
             * exactly like Malayalam to the reviewer. Signing the asset channel
             * proves where a pack came from, not that it is safe.
             *
             * Entities are still decoded, because &nbsp; is legitimate and
             * common. A detached <textarea> parses its content as text rather
             * than markup, so nothing is ever constructed as an element - and
             * it is only reached for values with no `<` in them at all.
             */
            if (/[<&]/.test(value)) {
                PosnicPro.i18n._setMarkup(el, value);
                return;
            }
            if (el.children && el.children.length) {
                var swapped = false;
                for (var n = el.firstChild; n; n = n.nextSibling) {
                    if (n.nodeType !== 3) continue;
                    if (!swapped && n.nodeValue.trim() !== '') { n.nodeValue = value; swapped = true; }
                    else n.nodeValue = '';
                }
                if (!swapped) el.appendChild(el.ownerDocument.createTextNode(value));
                return;
            }
            el.textContent = value;
        };
        /* querySelectorAll never returns its own root; a <lang> handed in
           by the observer is the thing to translate. */
        if (root && root.nodeType === 1) {
            if (root.tagName === 'LANG') set(root, (root.getAttribute('class') || '').trim());
            else if (root.hasAttribute('data-t')) set(root, root.getAttribute('data-t'));
        }
        var tags = scope.querySelectorAll('lang[class]');
        for (var i = 0; i < tags.length; i++) {
            set(tags[i], (tags[i].getAttribute('class') || '').trim());
        }
        var marked = scope.querySelectorAll('[data-t]');
        for (var j = 0; j < marked.length; j++) {
            set(marked[j], marked[j].getAttribute('data-t'));
        }
        /* placeholder, title, aria-label: the words a person reads that are
           not text nodes. The English is kept the same way, per attribute. */
        var attrs = PosnicPro.i18n._attrs;
        for (var a = 0; a < attrs.length; a++) {
            var els = Array.prototype.slice.call(scope.querySelectorAll('[data-t-' + attrs[a] + ']'));
            if (root && root.nodeType === 1 && root.hasAttribute('data-t-' + attrs[a])) els.unshift(root);
            for (var e = 0; e < els.length; e++) {
                var value = dict[els[e].getAttribute('data-t-' + attrs[a])];
                if (typeof value !== 'string' || value.trim() === '') continue;
                if (!els[e].hasAttribute('data-en-' + attrs[a])) {
                    els[e].setAttribute('data-en-' + attrs[a], els[e].getAttribute(attrs[a]) || '');
                }
                els[e].setAttribute(attrs[a], value);
                /*
                 * A BOOTSTRAP TOOLTIP DOES NOT READ `title`.
                 *
                 * It reads `data-original-title` - it moves `title` there on
                 * init and empties the real one, and markup that sets
                 * data-original-title itself wins outright. So translating
                 * `title` on one of these changed an attribute nothing shows,
                 * and the tooltip went on saying the English in every
                 * language: rendering perfectly, which is why nobody noticed.
                 *
                 * Same lesson as the requests dock, where a local t() helper
                 * hid fourteen words from the scanner. A translation that
                 * silently does nothing looks exactly like one that works.
                 */
                if (attrs[a] === 'title' && els[e].hasAttribute('data-original-title')) {
                    if (!els[e].hasAttribute('data-en-original-title')) {
                        els[e].setAttribute('data-en-original-title', els[e].getAttribute('data-original-title') || '');
                    }
                    els[e].setAttribute('data-original-title', value);
                }
            }
        }
    },

    /*
     * Put the English back.
     *
     * apply() keeps cloned English nodes outside the DOM the first time it
     * overwrites them, so this is the whole of "switch to English": the
     * words are not fetched from anywhere, they were here all along.
     */
    restore: function (root) {
        var scope = root || document;
        var kept = scope.querySelectorAll('lang[class], [data-t]');
        for (var i = 0; i < kept.length; i++) {
            var original = PosnicPro.i18n._english.get(kept[i]);
            if (!original) continue;
            while (kept[i].firstChild) kept[i].removeChild(kept[i].firstChild);
            for (var j = 0; j < original.length; j++) {
                kept[i].appendChild(original[j].cloneNode(true));
            }
        }
        var attrs = PosnicPro.i18n._attrs;
        for (var a = 0; a < attrs.length; a++) {
            var els = scope.querySelectorAll('[data-en-' + attrs[a] + ']');
            for (var e = 0; e < els.length; e++) {
                els[e].setAttribute(attrs[a], els[e].getAttribute('data-en-' + attrs[a]));
            }
        }
        /* And the tooltips, which apply() had to change separately. */
        var tips = scope.querySelectorAll('[data-en-original-title]');
        for (var t = 0; t < tips.length; t++) {
            tips[t].setAttribute('data-original-title', tips[t].getAttribute('data-en-original-title'));
        }
    },

    /*
     * Translate markup as it lands.
     *
     * Most of the interface is drawn by JavaScript after load - list rows,
     * table headers, the receipt panel, every modal body - and none of it
     * passed through apply(). A module can write <lang class="key">English
     * </lang> into any string it renders and forget about it: each added
     * subtree is translated the moment it is in the document. Nothing at all
     * happens for a shop in English (no dictionary, no work), and apply()
     * reads keys rather than text, so it cannot translate its own output
     * twice. Text nodes are skipped: a translation that only changed words
     * must not wake the observer that made it.
     */
    watch: function (root) {
        if (typeof document === 'undefined') return null;
        /* The observer of the document being watched - a test's, or ours. */
        var doc = (root && root.ownerDocument) || document;
        var Observer = (doc.defaultView && doc.defaultView.MutationObserver)
            || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
        if (!Observer) return null;
        var observer = new Observer(function (records) {
            if (!PosnicPro.i18n._dict && !(PosnicPro.wording && PosnicPro.wording.values())) return;
            for (var r = 0; r < records.length; r++) {
                var added = records[r].addedNodes;
                for (var a = 0; a < added.length; a++) {
                    if (added[a].nodeType === 1) PosnicPro.i18n.apply(added[a]);
                }
            }
        });
        observer.observe(root || document.documentElement, { childList: true, subtree: true });
        return observer;
    },

    /*
     * Switch language without leaving the page.
     *
     * This used to navigate to ta_dashboard.html, because the language WAS the
     * filename. There is one page now, so switching is a fetch and a redraw -
     * which is also why it is instant rather than a reload. English is the one
     * language with no pack: switching to it restores what the page shipped.
     */
    change: function (code) {
        PosnicPro.i18n.select(code === 'en' ? 'dashboard.html' : code + '_dashboard.html');
        PosnicPro.i18n.mark();
        return PosnicPro.i18n.load().then(function () {
            if (PosnicPro.i18n.code() === 'en') PosnicPro.i18n.restore();
            PosnicPro.i18n.apply();
            if (PosnicPro.wording) PosnicPro.wording.refresh();
        });
    }
};
PosnicPro.i18n.load().then(function () { PosnicPro.i18n.apply(); });
/*
 * First run.
 *
 * A machine where nobody has chosen a language starts in the browser's
 * language if this build ships it, else English - decided once, here, so the
 * login page and the dashboard agree without either knowing about the other.
 * Anything that wants the settled language (the menu label, the per-language
 * type sizes) waits on `ready`, which never rejects: whatever fails along the
 * way, English is already on the screen.
 */
PosnicPro.i18n.ready = (function firstRun() {
    var settle = (PosnicPro.i18n.chosen() || typeof fetch !== 'function')
        ? Promise.resolve()
        : fetch('languages/index.json')
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (list) {
                var detected = PosnicPro.i18n.detect(list || []);
                if (detected !== 'en') return PosnicPro.i18n.change(detected);
            });
    return settle
        .then(function () { return PosnicPro.i18n.load(); })
        .then(function () { PosnicPro.i18n.apply(); })
        .catch(function () { /* English, as shipped */ });
}());
/* Markup drawn after load is translated as it lands - see i18n.watch(). */
PosnicPro.i18n.watch();
/*
 * A plain <select id="language_select"> anywhere offers the same list the
 * header menu does. The login page has one: somebody who cannot read the
 * sign-in screen should not have to sign in to change it. Filled after the
 * first run has settled, so it opens on the language actually in use.
 */
PosnicPro.i18n.ready.then(function () {
    var pick = (typeof document !== 'undefined') ? document.getElementById('language_select') : null;
    if (!pick || typeof fetch !== 'function') return;
    fetch('languages/index.json')
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (list) {
            if (!Array.isArray(list) || !list.length) return;
            var current = PosnicPro.i18n.code();
            pick.innerHTML = list.map(function (l) {
                return '<option value="' + l.code + '"' + (l.code === current ? ' selected' : '') + '>'
                    + l.name + (l.reviewed === false ? ' (beta)' : '') + '</option>';
            }).join('');
            pick.onchange = function () { PosnicPro.i18n.change(pick.value); };
            pick.style.display = '';
        })
        .catch(function () { /* the page stays as it is */ });
});
/* Markup that exists before the pack lands still gets translated: this runs
   again once the DOM is ready, and apply() is idempotent. */
if (typeof document !== 'undefined') {
    document.addEventListener('DOMContentLoaded', function () { PosnicPro.i18n.apply(); });
}
$(document).ready(function () {
    var appHeader = document.querySelector('.topbar');
    if (appHeader) {
        function updateHeaderHeight() {
            document.documentElement.style.setProperty('--posnic-header-height', appHeader.getBoundingClientRect().height + 'px');
        }
        updateHeaderHeight();
        new ResizeObserver(updateHeaderHeight).observe(appHeader);
    }

    // Printer and paper are set per machine in Hardware Manager. Pull them in
    // before the first sale so the first receipt is right, not the second.
    PosnicPro.syncPrinterPreferences();

    //    $(".changeCountry").append('<option id="Select country"  value="" data-t="lang_select_country">Select Country</option>');
    //    $(".changeState").append('<option id="Select State" value="" data-t="lang_select_state">Select State</option>');

    var kotEnabled = (PosnicPro.local.get('table_options') === 'enable');
    var $newSaleLi = $('#view_touchsales_page').closest('li');
    
    console.log('KOT Menu Debug:', {
        kotEnabled: kotEnabled,
        table_options: PosnicPro.local.get('table_options'),
        newSaleLi: $newSaleLi.length,
        kotMenu: $('#kot_menu').length
    });
    
    if (kotEnabled) {
        console.log('KOT is ENABLED - showing KOT and Item Master menus');
        $newSaleLi.hide();
        $('#image_sidebar_newsale').hide();
        $('#kot_menu').show();
    } else {
        console.log('KOT is DISABLED - showing New Sale menu');
        $newSaleLi.show();
        $('#kot_menu').hide();
    }

    PosnicPro.applyKotVisibility(kotEnabled);
    PosnicPro.applyOrderQueueVisibility();
});

/*Import Csv File Into Table By Type of Table Request*/
$(".files").on('change', function (e) {
    if (!this.files || !this.files.length) return;
    var fileSize = this.files[0].size;
    if (fileSize < '337920') {
        var validExtensions = ['csv'];
        var fileName = this.files[0].name;
        var fileNameExt = fileName.substr(fileName.lastIndexOf('.') + 1).toLowerCase();
        if ($.inArray(fileNameExt, validExtensions) === -1) {
            this.type = ''
            this.type = 'file'
            PosnicPro.alert('error', "Only these file types are accepted : " + validExtensions.join(', '));
        } else {
            var result = [];
            if (e.target.files !== undefined) {
                var reader = new FileReader();
                reader.onload = function (e) {
                    var csv = e.target.result;
                    var lines;
                    try { lines = PosnicPro.parseImportCsv(csv); }
                    catch (error) { PosnicPro.alert('error', error.message); return false; }
                    if (!lines.length) { PosnicPro.alert('error', PosnicPro.i18n.t('lang_empty_csv_file', 'Empty CSV file')); return false; }
                    var headers = lines[0];
                    var TableHead = PosnicPro.importTableHeader(PosnicPro.importAction);

                    // Normalize expected headers once (trim + lowercase) so that
                    // CSV files with minor casing / whitespace differences or BOM
                    // still match the configured template.
                    var normalizedTableHead = $.map(TableHead, function (h) {
                        return String(h).trim().toLowerCase();
                    });
                    // Smart aliases, so a migrating shop's headers ("Product Name",
                    // "MRP", "Rate", "SKU"...) land on the right field instead of
                    // being dropped.
                    var importAliasMap = PosnicPro.importHeaderAlias(PosnicPro.importAction);
                    var escapeIndex = PosnicPro.importAction === 'items'
                        ? headers.findIndex(function (h) { return String(h).trim().toLowerCase() === 'posnic_csv_escapes'; }) : -1;
                    function canonicalHeader(header) {
                        var lookup = String(header).trim().toLowerCase();
                        var index = normalizedTableHead.indexOf(lookup);
                        return index !== -1 ? TableHead[index] : (importAliasMap[lookup] || null);
                    }
                    var columnKeys = headers.map(canonicalHeader);
                    var mappedHeaders = columnKeys.filter(Boolean);
                    if (new Set(mappedHeaders).size !== mappedHeaders.length) {
                        PosnicPro.alert('error', PosnicPro.i18n.t('lang_two_csv_columns_map_to_the_same_field_keep', 'Two CSV columns map to the same field. Keep only one column for each field.'));
                        return false;
                    }

                    for (var i = 1; i < lines.length; i++) {
                        var obj = {};
                        var currentline = lines[i];
                        var marker = currentline[escapeIndex] || '';
                        var escapedFields = marker.startsWith('v1:') ? marker.slice(3).split('|').map(canonicalHeader) : [];

                        for (var j = 0; j < headers.length; j++) {
                            if (typeof (currentline[j]) !== 'undefined' && currentline[j] !== '') {
                                var keyName = columnKeys[j];
                                if (keyName) {
                                    var cellText = String(currentline[j]);
                                    // Remove only one spreadsheet escape, never a normal leading apostrophe.
                                    if (escapedFields.indexOf(keyName) !== -1 && /^'+\s*[=+@-]/.test(cellText)) {
                                        cellText = cellText.slice(1);
                                    }
                                    obj[keyName] = cellText;
                                } else {
                                    // Unknown / extra column - ignored gracefully; the server
                                    // validates required fields and reports issues row-by-row.
                                    continue;
                                }
                            }
                        }

                        result.push(obj);
                    }

                    var resultData = result.filter(function (row) {
                        return Object.keys(row).length !== 0;
                    });
                    var params = {
                        url: '' + PosnicPro.importAction + '/' + PosnicPro.importAction + 'Import',
                        data: JSON.stringify({ result: resultData })
                    };
                    $('#errorMessages').empty();
                    $('#errorTable').hide();
                    PosnicPro.post(params, function (response) {
                        var importText = function (value) {
                            return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
                                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
                            });
                        };
                        if (response.type === 'success') {
                            var responseData = response.data;
                            $('.import-table tbody').children("tr").remove();
                            $('.hide-import-table').show();
                            if (PosnicPro.importAction === 'customers') {
                                var row = response.data;
                                PosnicPro.appendImportDataTableBody('customers');
                                var message = response.message;
                                if (message === 'CSV') {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].name) + '</td> <td><a href="tel:' + importText(row[i].phone) + '">' + importText(row[i].phone) + '</a><td><a href="mailto:' + importText(row[i].email) + '">' + importText(row[i].email) + '</a></td><td>' + importText(row[i].address) + '</td><td><i class="feather icon-x-circle mr-2 text-danger"></i> CSV Field Missing ' + importText(row[i].status) + '</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                } else {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].name) + '</td> <td><a href="tel:' + importText(row[i].phone) + '">' + importText(row[i].phone) + '</a><td><a href="mailto:' + importText(row[i].email) + '">' + importText(row[i].email) + '</a></td><td>' + importText(row[i].address) + '</td><td><i class="fa fa-check text-success"></i> Import</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                }
                            } else if (PosnicPro.importAction === 'suppliers') {
                                var row = response.data;
                                PosnicPro.appendImportDataTableBody('suppliers');
                                var message = response.message;
                                if (message === 'CSV') {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].name) + '</td> <td><a href="tel:' + importText(row[i].phone) + '">' + importText(row[i].phone) + '</a><td><a href="mailto:' + importText(row[i].email) + '">' + importText(row[i].email) + '</a></td><td>' + importText(row[i].address) + '</td><td><i class="feather icon-x-circle mr-2 text-danger"></i> CSV Field Missing ' + importText(row[i].status) + '</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                } else {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].name) + '</td> <td><a href="tel:' + importText(row[i].phone) + '">' + importText(row[i].phone) + '</a><td><a href="mailto:' + importText(row[i].email) + '">' + importText(row[i].email) + '</a></td><td>' + importText(row[i].address) + '</td><td><i class="fa fa-check text-success"></i> Import</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                }
                            } else if (PosnicPro.importAction === 'categories') {
                                var row = response.data;
                                PosnicPro.appendImportDataTableBody('categories');
                                var message = response.message;
                                if (message === 'CSV') {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].name) + '</td> <td>' + importText(row[i].discount_amount) + '<td>' + importText(row[i].discount_percentage) + '</td>  <td><i class="feather icon-x-circle mr-2 text-danger"></i> CSV Field Missing ' + importText(row[i].status) + '</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                } else {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].name) + '</td> <td>' + importText(row[i].discount_amount) + '<td>' + importText(row[i].discount_percentage) + '</td> <td><i class="fa fa-check text-success"></i> Import</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                }
                            } else if (PosnicPro.importAction === 'customercategory') {
                                var row = response.data;
                                PosnicPro.appendImportDataTableBody('customercategory');
                                PosnicPro.customercategory.loadSelectCustomereCategory();
                                var message = response.message;
                                if (message === 'CSV') {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].name) + '</td><td>' + importText(row[i].description) + '</td> <td><i class="feather icon-x-circle mr-2 text-danger"></i> CSV Field Missing ' + importText(row[i].status) + '</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                } else {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].name) + '</td><td>' + importText(row[i].description) + '</td><td><i class="fa fa-check text-success"></i> Import</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                }
                            } else if (PosnicPro.importAction === 'items') {
                                var row = response.data;
                                PosnicPro.appendImportDataTableBody('items');
                                PosnicPro.items.loadSelectCategory();
                                PosnicPro.stocklogs.viewLowStockDashboard();
                                var message = response.message;
                                if (message === 'CSV') {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].name) + '</td> <td>' + importText(row[i].category_name) + '</td> <td>' + importText(row[i].selling_price) + '</td> <td>' + importText(row[i].available_quantity) + '</td> <td><i class="feather icon-x-circle mr-2 text-danger"></i> CSV Field Missing ' + importText(row[i].status) + '</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                } else {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].name) + '</td> <td>' + importText(row[i].category_name) + '</td> <td>' + importText(row[i].selling_price) + '</td> <td>' + importText(row[i].available_quantity) + '</td> <td><i class="fa fa-check text-success"></i> Import</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                }

                            } else {
                                var row = response.data;
                                PosnicPro.appendImportDataTableBody('expenses');
                                var message = response.message;
                                if (message === 'CSV') {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].type) + '</td> <td>' + importText(row[i].amount) + '</td> <td>' + importText(row[i].category) + '</td> <td>' + importText(row[i].description) + '</td>  <td><i class="feather icon-x-circle mr-2 text-danger"></i> CSV Field Missing ' + importText(row[i].status) + '</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                } else {
                                    for (var i = 0; i < row.length; i++) {
                                        var trow = '<tr> <td>' + (i + 1) + '</td> <td>' + importText(row[i].type) + '</td> <td>' + importText(row[i].amount) + '</td> <td>' + importText(row[i].category) + '</td> <td>' + importText(row[i].description) + '</td>  <td><i class="fa fa-check text-success"></i> Import</td></tr>';
                                        $('.import-table').children('tbody').append(trow);
                                    }
                                }
                            }
                            $('#progressBar').show();
                            var elem = document.getElementById("loadingBar");
                            var width = 1;
                            var id = setInterval(frame, 10);
                            function frame() {
                                if (width >= 100) {
                                    clearInterval(id);
                                    $('#progressBar').hide();
                                } else {
                                    width++;
                                    elem.style.width = width + '%';
                                }
                            }
                            let actionUrl = (PosnicPro.importAction === 'customercategory') ? PosnicPro.importAction.toLowerCase() : PosnicPro.importAction;
                            PosnicPro[actionUrl][actionUrl + "Table"](actionUrl);
                        }
                        PosnicPro.showItemImportErrors(response);
                        PosnicPro.alert(response.type, response.message);
                    }, function (xhr) {
                        var response = jQuery.parseJSON(xhr.responseText);
                        PosnicPro.showItemImportErrors(response);
                        PosnicPro.alert(response.type, response.message);
                    });
                };
                reader.readAsText(e.target.files.item(0));
            }
        }
    } else {
        PosnicPro.alert('error', "size should be less than 330kb !");
    }
});
/*GO Back History*/
$('.history-back').on("click", function () {
    history.back();
});
$(".newbranch").on('change', function () {
    if ($(this).val() === "true") {
        hasher.setHash('branches/new');
    }
});

(function ($) {
    $.fn.reverseChildren = function (childSelector) {
        this.each(function (el, index) {
            var children = $.makeArray($(childSelector, this).detach());
            children.reverse();
            $(this).append(children);
        });
        return this;
    };
    var date = new Date();

    setTimeout(function () {
        setInterval(PosnicPro.commonDate, 60000);
        PosnicPro.commonDate();
    }, (60 - date.getSeconds()) * 1000);
}(jQuery));


//https://dexie.org/
/*
 * NO DEXIE ON PHONES (owner's order mid crash-hunt: "stop dexie itself.
 * dont include in mobile and lets see."). Apple's IndexedDB backend is the
 * one boot subsystem no probe ever gated - it is shared by every iOS
 * browser, absent from desktop WebKit builds, and carries a long history
 * of WebKit process crashes. On phones the db is an inert stand-in whose
 * every read answers empty and every write vanishes: the features it
 * backs (customer display sync, focus restore, print label memory) are
 * desk-till features anyway. Desktop keeps real Dexie, unchanged.
 */
var db;
if (window.__mobileSafeMode) {
    db = (function () {
        var done = function () { return Promise.resolve(); };
        var none = function (cb) {
            /* Dexie's toArray accepts a callback - honour both styles */
            if (typeof cb === 'function') { try { cb([]); } catch (e) { } }
            return Promise.resolve([]);
        };
        var chain = { toArray: none, delete: done, first: function () { return Promise.resolve(undefined); }, modify: done, count: function () { return Promise.resolve(0); } };
        var tbl = {
            get: function () { return Promise.resolve(undefined); },
            put: done, add: done, delete: done, clear: done, update: done, bulkPut: done,
            toArray: none,
            where: function () { return { equals: function () { return chain; }, anyOf: function () { return chain; } }; }
        };
        var stub = {
            version: function () { return { stores: function () { return this; }, upgrade: function () { return this; } }; },
            open: done, close: function () { }, delete: done,
            table: function () { return tbl; },
            on: function () { }
        };
        ['customers', 'items', 'suppliers', 'categories', 'users', 'branches', 'expenses',
         'receivings', 'sales', 'offline_hash', 'queue', 'currentbranch', 'currentregister',
         'customerDisplay', 'saleAutoFocus', 'recevingAutoFocus', 'customerPlan',
         'printLableValues'].forEach(function (t) { stub[t] = tbl; });
        return stub;
    })();
} else {
    db = new Dexie(billingWindowId ? "posnicpro-outlet-" + billingWindowId : "posnicpro");
}
// Define Database Schema
db.version(1).stores({
    customers: "id, jsDate, name, branch_id",
    items: "id, jsDate, name, itemid, branch_id",
    suppliers: "id, jsDate, name, branch_id",
    categories: "id, jsDate, name, branch_id",
    users: "id, jsDate, username, branch_id",
    branches: "id, jsDate, branch_name",
    expenses: "id, jsDate, branch_id",
    receivings: "id, jsDate, receiving_id, supplier_name, supplier_phone, branch_id",
    sales: "id, jsDate, sales_id, branch_id, customer_name, customer_phone",
    offline_hash: "module",
    queue: "++id, module, method",
    currentbranch: "++id, id, branch_id, branch_name, user_id",
    currentregister: "++id, id, register_id, register_name, register_status",
    customerDisplay: "id, clear, get, customer, branch, items, tender",
    saleAutoFocus: "id, clear, get, branch_id, addSale, editSale, holdSale",
    recevingAutoFocus: "id, clear, get, branch_id, addReceiving, editReceiving",
    customerPlan: "id, read",
    printLableValues: "++id, id, printLabel"
});
/*
 * v2 deletes the abandoned offline layer's stores: the nine collection mirrors
 * (never populated - the downloader was dead code), the change-hash table, and
 * the write-only queue that silently swallowed offline sales. Version 1 above
 * must stay as-is so existing installs upgrade cleanly (Dexie needs the old
 * schema to diff against); a null store means "delete this table and its data".
 */
db.version(2).stores({
    customers: null,
    items: null,
    suppliers: null,
    categories: null,
    users: null,
    branches: null,
    expenses: null,
    receivings: null,
    sales: null,
    offline_hash: null,
    queue: null
});

/*
 * Customer display sync (S4 v2): pushed, not polled.
 *
 * The sales page talks to the customer-facing window through the
 * customerDisplay Dexie store - fifteen write sites across five files. The
 * display used to discover those writes by re-reading the store every
 * 500ms, forever. Wrapping the store's write methods once here means every
 * writer broadcasts without knowing it, and the display re-renders the
 * moment something changed instead of on a timer. BroadcastChannel reaches
 * every window of the origin - including a second Electron BrowserWindow.
 */
(function () {
    if (typeof BroadcastChannel === 'undefined' || !db.customerDisplay) return;
    var channel;
    try { channel = new BroadcastChannel('posnic-customer-display'); } catch (e) { return; }
    ['put', 'add', 'update'].forEach(function (op) {
        var original = db.customerDisplay[op].bind(db.customerDisplay);
        db.customerDisplay[op] = function () {
            var result = original.apply(null, arguments);
            if (result && result.then) {
                result.then(function () {
                    try { channel.postMessage('changed'); } catch (e) { /* display falls back to its safety poll */ }
                }).catch(function () { /* the caller owns the failure */ });
            }
            return result;
        };
    });
})();


/*
 * Realtime wiring for the generic lists (S2). The dashboard is the only
 * page with lists to keep fresh; login and friends never open the stream.
 * The sales list has a smarter handler in sales_view.js - these are the
 * screens where "someone changed it, re-ask" is the whole requirement.
 */
$(function () {
    if (!/dashboard\.html$/i.test(window.location.pathname)) return;
    PosnicPro.realtime.start();
    /* Ask the browser not to evict this origin's caches under storage
       pressure - a LAN counter that loses them re-downloads megabytes
       mid-shift. Silent grant for installed/engaged origins; a refusal
       just means today's behaviour. */
    try {
        if (navigator.storage && navigator.storage.persist) {
            navigator.storage.persist().catch(function () {});
        }
    } catch (e) { /* optional everywhere */ }
    ['items', 'customers', 'suppliers', 'receivings', 'expenses', 'categories']
        .forEach(function (entity) {
            PosnicPro.realtime.on(entity, function () {
                if (document.hidden) return;
                if (window.location.hash.slice(1) === '/' + entity) {
                    PosnicPro.refreshDatatable(entity);
                }
            });
        });
});

$('.custom_search_input').on('keypress keydown.autocomplete', function () {
    var module = $(this).data('id');
    var field_name = $('#view_' + module + '_fields :selected').val();

    var moduleMap = {
        'lowstockitems': 'items',
        'customercategory': 'customer_category'
    };

    module = moduleMap[module] || module;
    $(this).autocomplete({
        lookup: function (query, done) {
            var result = {};
            var suggestions = [];
            var params = {
                url: 'base/autoSuggestionTableField',
                data: 'query=' + query + '&field=' + field_name + '&module=' + module
            };
            PosnicPro.get(params, function (response) {
                suggestions: $.map(response.suggestions, function (dataItem) {
                    suggestions.push({ "value": dataItem, "data": dataItem });
                });
                result["suggestions"] = suggestions;
                done(result);
            });
        },
        autoSelectFirst: true
    });
});
$('.custom_report_search_input').on('keypress keydown.autocomplete', function () {
    let module = $(this).data('id');
    let field_name = $('#view_' + module + '_fields :selected').val();
    let branchField = $(this).data('field');
    let branch = $('#' + branchField + '_branch_value').val();
    $(this).autocomplete({
        lookup: function (query, done) {
            var result = {};
            var suggestions = [];
            var params = {
                url: 'base/autoSuggestionReportTableField',
                data: {query:query, field:field_name, module:module, branch:branch}
            };
            PosnicPro.get(params, function (response) {
                $('.' + module + '_input_id').val('');
                suggestions: $.map(response.suggestions, function (dataItem) {
                    suggestions.push({ "value": dataItem['name'], "data": dataItem['name'], "id": dataItem['id'] });
                });
                result["suggestions"] = suggestions;
                done(result);
            });
        },
        onSelect: function (suggestion) {
            var row = $(this.el || this).closest('.row_filter');
            if (!row.length) row = $('.row_filter:visible').first();
            row.find('.' + module + '_input_id').val(suggestion.id);
            row.find('button[onclick*="viewPage"]').first().trigger('click');
        },
        autoSelectFirst: true
    });
});
$(function () { PosnicPro.injectReportExportButtons(); });
/*
 * Where Close should go back to, when the answer is not "the list".
 *
 * "Saved an item. Open it" is a detour from a form somebody is still working
 * in. Following it and closing sent them to the item LIST, because the close
 * handler below reads the hash and #/items/<id> means "a record, so go to the
 * records" - it has no way to know you arrived from the form rather than from
 * the list (reported: "i opened it. i closed it. page went item list").
 *
 * One marker fixes it for every screen with that strip - there are ten - rather
 * than teaching the close handler about each one. It is set on the way out and
 * cleared on the way back, so it can never leak into an unrelated Close: a
 * stale marker sending someone to a form they did not come from would be worse
 * than the list.
 */
PosnicPro.returnTo = '';
/*
 * SAMPLE DATA, WHEREVER YOU ARE STANDING.
 *
 * Owner: "some customer ping ask how to remove data. so remove data one
 * dashboard or all pages might be helpful. should not annoy but it should be
 * very useful."
 *
 * A link to a settings page is the answer to "where is the button", and the
 * question underneath it is "how much of what I am looking at is not mine".
 * So this reads the count once per visit and both surfaces draw from it: the
 * dashboard card, which says what is there and removes it, and the one line
 * every other page carries. Both stop saying anything the moment the total
 * is zero, which is what keeps it from becoming noise.
 *
 * Dashboard, header and Settings share one confirmation and cleanup path.
 */
PosnicPro.demoSamples = {
    keepKey: function () {
        return 'demo_card_kept:' + PosnicPro.local.get('branch_id_set') + ':' + PosnicPro.local.get('userid');
    },

    keep: function () {
        try { PosnicPro.local.set(this.keepKey(), String(Date.now())); } catch (e) { /* storage unavailable */ }
        $('#demo_data_bar,#demo_data_card').hide();
    },

    _status: null,
    _asked: false,

    /** Shown only while there is something to say. Never throws. */
    load: function (done) {
        var self = PosnicPro.demoSamples;
        if (self._asked) { if (done) { done(self._status); } return; }
        self._asked = true;
        PosnicPro.get({ url: 'items/demo/status', data: '' }, function (response) {
            self._status = (response && response.data) || { on: false, total: 0, counts: {} };
            if (done) { done(self._status); }
            self.paint();
        }, function () {
            /* No answer means no claim: a shop is never told it has samples
               on the strength of a request that failed. */
            self._status = { on: false, total: 0, counts: {} };
            if (done) { done(self._status); }
            self.paint();
        });
    },

    /** Is there anything to say, and has it been quietened? */
    showable: function () {
        var s = PosnicPro.demoSamples._status;
        if (!s || !s.on || !(Number(s.total) > 0)) { return false; }
        try {
            var quiet = Number(PosnicPro.local.get(PosnicPro.demoSamples.keepKey()));
            if (quiet && Date.now() - quiet < 30 * 24 * 60 * 60 * 1000) { return false; }
            if (PosnicPro.local.get('demo_bar_hidden') === new Date().toDateString()) { return false; }
        } catch (e) { /* private window: say it */ }
        return true;
    },

    /*
     * One line, or the card, never both. The dashboard's card says the same
     * thing with the counts and the buttons, and a page that says it twice is
     * the kind of nagging that gets a useful thing switched off.
     */
    paint: function () {
        var show = PosnicPro.demoSamples.showable();
        // Draw the dashboard card from the same response before showing a
        // transient header bar that would displace the cashier's shortcuts.
        if (PosnicPro.dashboard && PosnicPro.dashboard.renderDemoCard && $('#dashboard').is(':visible')) {
            PosnicPro.dashboard.renderDemoCard(PosnicPro.demoSamples._status);
        }
        var onCard = show && $('#demo_data_card').is(':visible');
        $('#demo_data_bar').toggle(show && !onCard);
    },

    /*
     * Remove them, from wherever this was asked.
     *
     * The switch goes off FIRST and the removal second. A removal that fails
     * after the switch is off leaves the samples hidden, which is what was
     * asked for; a switch that fails after the removal leaves a shop looking
     * at a feature that says the samples are on and a catalogue that no
     * longer has them.
     */
    remove: function (done) {
        var warning = PosnicPro.i18n.t('lang_demo_start_fresh_warning', 'This removes sample products (even edited ones), sales, purchases, quotes, customers and suppliers.\nEvery sale with a sample product is removed, including mixed sales with your own products.\nSales containing only your own products stay.\nYou cannot undo this here.');
        swal({
            title: PosnicPro.i18n.t('lang_demo_start_fresh_q', 'Start fresh?'),
            text: warning,
            html: warning.split('\n').map(function (line) {
                return '<p>' + line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</p>';
            }).join(''),
            customClass: 'demo-start-fresh',
            showCancelButton: true,
            reverseButtons: true,
            focusCancel: true,
            buttonsStyling: false,
            confirmButtonClass: 'demo-remove',
            cancelButtonClass: 'demo-cancel',
            confirmButtonText: PosnicPro.i18n.t('lang_demoremove_button', 'Remove sample data'),
            cancelButtonText: PosnicPro.i18n.t('lang_cancel_title', 'Cancel')
            /* SweetAlert v6 REJECTS on cancel; without the second handler a
               declined question is an unhandled rejection. */
        }).then(function () {
            $('#demo_remove_all,#demo_data_bar_remove,#demo_card_remove').prop('disabled', true);
            PosnicPro.put({
                url: 'settings/group/features',
                data: JSON.stringify({ module_demo_data_enable: false })
            }, function () {
                /* The settings screen keeps its own memory of the switch, so
                   that a later save there does not ask to remove them again. */
                if (PosnicPro.settings) { PosnicPro.settings._demoWasOn = false; }
                $('#module_demo_data_enable').prop('checked', false);
                PosnicPro.delete({ url: 'items/demo', data: JSON.stringify({ clear_related_sales: true }) }, function (response) {
                    PosnicPro.demoSamples._done(response && response.message, response && response.type === 'success');
                    if (done) { done(true, response); }
                }, function (xhr) {
                    var resp = {};
                    try { resp = JSON.parse(xhr.responseText); } catch (e) { /* plain */ }
                    var msg = resp.message || '';
                    PosnicPro.demoSamples._done(msg || PosnicPro.i18n.t('lang_could_not_remove_the_sample_data', 'Could not remove the sample data'), false);
                    if (done) { done(false, resp); }
                });
            }, function () {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_switch_sample_data_off', 'Could not switch sample data off'));
                $('#demo_remove_all,#demo_data_bar_remove,#demo_card_remove').prop('disabled', false);
                if (done) { done(false, null); }
            });
        }, function () { /* kept */ });
    },

    /* Gone: nothing left to say, anywhere, and the till forgets the samples
       it had cached. */
    _done: function (message, ok) {
        if (ok) {
            PosnicPro.demoSamples._status = { on: false, total: 0, counts: {} };
            $('#demo_data_bar,#demo_data_card').hide();
        }
        $('#demo_remove_all,#demo_data_bar_remove,#demo_card_remove').prop('disabled', false);
        $('#demo_remove_status').text(message || '');
        if (PosnicPro.sales && PosnicPro.sales.itemCache) { PosnicPro.sales.itemCache.clear(); }
        if (message) { PosnicPro.alert(ok ? 'success' : 'error', message); }
    }
};

/* Read once, quiet for the rest of the day on this device. */
$(document).on('click', '#demo_data_bar_hide', function () {
    try { PosnicPro.local.set('demo_bar_hidden', new Date().toDateString()); } catch (e) { /* private window */ }
    $('#demo_data_bar').hide();
});

$(document).on('click', '#demo_bar_keep', function () {
    PosnicPro.demoSamples.keep();
});

/* The same removal, from the line every page carries. */
$(document).on('click', '#demo_data_bar_remove', function () {
    PosnicPro.demoSamples.remove();
});

$(document).on('click', '[id^="last_created_"]', function () {
    PosnicPro.returnTo = currentHash || '';
});

/*
 * The modules whose ADD form is an infobar floating over its own list -
 * the only ones whose cancelled add may close silently. A module whose
 * form is a full page (items, receivings, sales) must never join this
 * list: for those the route dispatch is what brings the list back.
 */
PosnicPro.INFOBAR_LIST_ADDS = {
    customers: 1, suppliers: 1, users: 1, expenses: 1,
    categories: 1, customercategory: 1, variants: 1
};
/*
 * ESCAPE CLOSES AN OPEN SIDE PANEL.
 *
 * These panels are not Bootstrap modals - they are their own slide-out
 * markup - so the `close_on_esc` class every real modal carries does nothing
 * for them, and the only way out was to find the small Close button. That
 * became load-bearing the moment the payment panel stopped closing itself
 * after Save. Owner: "if user wants, then he can close or press esc."
 *
 * Bound on the document rather than on a panel, because a panel is opened by
 * adding a class to markup that is always present, so there is no open event
 * to hook. It delegates to the same Close control the button uses, so
 * whatever cleanup that does keeps happening in exactly one place.
 */
$(document).on('keydown.infobarEscape', function (e) {
    if (e.key !== 'Escape' && e.keyCode !== 27) return;
    var $open = $('.infobar-settings-sidebar.sidebarshow, .infobar-settings-sidebar.sidebarview');
    if (!$open.length) return;
    $open.last().find('.infobar-settings-close').first().trigger('click');
});

$(".infobar-settings-close").on("click", function (e) {
    var category = 'sales/categories/new';
    if (currentHash === category) {
        hasher.changed.active = true;
        hasher.replaceHash('sales/new');
    }
    if (currentHash === 'sales/customers/new' && $(this).data('id') === 'customer') {
        e.preventDefault();
        hasher.replaceHash('sales/new');
        return;
    }
    /* Honoured once, then forgotten. */
    if (PosnicPro.returnTo) {
        var back = PosnicPro.returnTo;
        PosnicPro.returnTo = '';
        if (back && back !== currentHash) {
            hasher.setHash(back);
            return;
        }
    }
    /*
     * A slide-over opened OVER a mini-dossier pane (a category's sales
     * activity, an employee's full profile) is an overlay, not the owner
     * of the hash - closing it must leave the pane's document address
     * alone, or the pane snaps shut with it.
     */
    var overParts = currentHash.split('/');
    if (typeof overParts[1] !== 'undefined' && /^[a-f\d]{24}$/i.test(overParts[1])
        && typeof overParts[2] === 'undefined'
        && PosnicPro.listDoc && PosnicPro.listDoc.activeId(overParts[0]) === overParts[1]) {
        var overId = $(this).data('id');
        e.preventDefault();
        $('#infobar-settings-sidebar-' + overId).removeClass('sidebarshow');
        $('#infobar-settings-sidebar-' + overId + '-details').removeClass('sidebarview');
        $('.infobar-settings-sidebar-overlay').css({ "background": "transparent", "position": "initial" });
        return;
    }
    var patt = /^[a-f\d]{24}$/i;
    var parts = currentHash.split('/');
    if (typeof parts[1] !== 'undefined' && patt.test(parts[1])) {
        if (parts[0] === 'sales' && (parts[2] === 'hold' || parts[2] === 'edit')) {
            hasher.setHash(parts[0] + '/' + parts[1] + '/' + parts[2]);
        } else if (typeof parts[2] === 'undefined'
                && (PosnicPro.INFOBAR_LIST_ADDS[parts[0]] || parts[0] === 'items')
                && $('#view_' + parts[0]).data('total') !== undefined) {
            /*
             * Closing a DETAILS panel over its loaded list: the same silent
             * restore as a cancelled add - reading a record changes nothing,
             * so the list needs no re-fetch. Pure details only (no parts[2]):
             * an edit route may be a full page (items), where the dispatch
             * is the way back.
             */
            hasher.changed.active = false;
            hasher.setHash(parts[0]);
            hasher.changed.active = true;
            currentHash = parts[0];
        } else {
            hasher.setHash(parts[0]);
        }
    } else if (parts[0] === 'sales') {
        hasher.setHash(parts[0] + '/' + parts[1]);
    } else if (parts[0] === 'kotorder' && parts[1] === 'new') {
        hasher.setHash(parts[0] + '/' + parts[1]); // Keep kotorder/new intact
    } else if (parts[1] === 'new' && PosnicPro.INFOBAR_LIST_ADDS[parts[0]]
            && $('#view_' + parts[0]).data('total') !== undefined) {
        /*
         * Cancelling an add panel that floats OVER its list (saves patch,
         * close edition): the list beneath is already rendered and nothing
         * changed, so restore the hash WITHOUT the changed signal - which
         * is what the comment below always claimed and never did. The
         * route not firing is the point: no re-fetch, no re-render.
         * Two escapes stay on the dispatching branch: full-page forms
         * (items, receivings), for which the route IS the way back - and
         * a DEEP-LINKED add panel, where showAdd opened over a list that
         * never loaded (data('total') unset until the table's first
         * fetch), so the dispatch is what fills the empty page.
         */
        hasher.changed.active = false;
        hasher.setHash(parts[0]);
        hasher.changed.active = true;
        currentHash = parts[0];
    } else if (parts[1] === 'new' || parts[1] === 'tax' || parts[1] === 'unit' || parts[1] === 'taxgroup' || parts[1] === 'denom' || parts[1] === 'default' || parts[1] === 'payment' || parts[1] === 'tableorder') {
        hasher.setHash(parts[0]); //set hash without dispatching changed signal
    } else if (parts[2] === 'new' && parts[2] !== 'sales/categories/new') {
        hasher.setHash(parts[0] + '/' + parts[2]); //set hash without dispatching changed signal
    }

    let stringData = $(this).data("id");
    $("#infobar-settings-sidebar-category").removeClass("sidebarshow");
    e.preventDefault();
    $(".infobar-settings-sidebar-overlay").css({ "background": "transparent", "position": "initial" });
    $("#infobar-settings-sidebar-" + stringData).removeClass("sidebarshow");
    $("#infobar-settings-sidebar-" + stringData + "-details").removeClass("sidebarview");
    $('.error_' + stringData).css('display', 'none');
    $('.error').css('display', 'none');
});
$(".infobar-denom-close").on("click", function (e) {
    e.preventDefault();
    var parts = currentHash.split('/');
    if (parts[0] + '/' + parts[1] === 'registers/denom' || parts[0] + '/' + parts[2] === 'registers/cashregister') {
        hasher.setHash('registers/registers/cashregister');
    } else {
        hasher.setHash(parts[0]);
    }
    $(".infobar-settings-sidebar-overlay").css({ "background": "transparent", "position": "initial" });
    $("#infobar-settings-sidebar-denom").removeClass("sidebarshow");
    $("#infobar-settings-sidebar-denomcash").removeClass("sidebarshow");
});
$(".infobar-tender-close").on("click", function (e) {
    e.preventDefault();
    $(".infobar-settings-sidebar-overlay").css({ "background": "transparent", "position": "initial" });
    $("#infobar-settings-sidebar-tender-details").removeClass("sidebarview");
    $("#infobar-settings-sidebar-profile-details").removeClass("sidebarview");
    $('#save_btn').attr("disabled", false).css({ cursor: 'pointer', color: '#43d187' });
    $('.cash_active').addClass('active');
    $('.qr_active ').removeClass('active');
    $('.change_active').removeClass('active');
    $('#Partial_amount').val('');

    // If tender was opened from a payment-only flow, go back to the
    // appropriate history page and reset flags, without impacting
    // normal sale / edit / return flows.
    if (window.PosnicPro && PosnicPro.sales && PosnicPro.sales.paymentOnlyMode === true) {
        try {
            if (typeof hasher !== 'undefined') {
                hasher.changed.active = false;
                if (PosnicPro.sales.kotPaymentMode === true) {
                    hasher.replaceHash('kot');
                } else {
                    hasher.replaceHash('sales');
                }
                hasher.changed.active = true;
            }
        } catch (e) {
            // ignore routing errors
        }

        if (PosnicPro.sales.kotPaymentMode === true && PosnicPro.kot && typeof PosnicPro.kot.showDataTablePage === 'function') {
            PosnicPro.kot.showDataTablePage();
        } else if (typeof PosnicPro.sales.showDataTablePage === 'function') {
            PosnicPro.sales.showDataTablePage();
        }

        PosnicPro.sales.paymentOnlyMode = false;
        PosnicPro.sales.kotPaymentMode = false;
        PosnicPro.sales.originalSaleData = null;
    }
});
$(".infobar-transaction-close").on("click", function (e) {
    e.preventDefault();
    var parts = currentHash.split('/');
    hasher.setHash(parts[0] + '/' + parts[1]);
    $(".infobar-settings-sidebar-overlay").css({ "background": "transparent", "position": "initial" });
    $("#infobar-settings-sidebar-transaction").removeClass("sidebarshow");
});

$('#onclickExportButton').click(function () {
    let selectedTableRow = $('#selectrow').val().split(",");
    let table = $('#table_row').val();
    PosnicPro.getExportValue(selectedTableRow, table);
});

$('.custom_report_search_input').on('keyup', function (event) {
    if (event.keyCode == 8 || event.keyCode == 46) {
        let module = $(this).data('id');
        $('.' + module + '_input_id').val('');
    }
});
/*
 * White label. The logos are swapped by the server on the stock image paths,
 * so only the visible product name has to be handled here. Runs on every page
 * because this file is in every bundle.
 *
 * Deliberately silent on failure: an unbranded till is a cosmetic problem,
 * a till that will not load is not.
 */
(function applyBrand() {
    function paint(brand) {
        if (!brand || !brand.enabled || !brand.name) return;
        // Read by the desktop title bar, which is built before this runs on a
        // cold load and must not fall back to our name.
        window.POSNIC_BRAND_NAME = brand.name;
        $('h1.title_h2').text(brand.name);
        if (document.title) {
            document.title = document.title.replace(/PosnicPro|POSNIC|Posnic/g, brand.name);
        }
        $('img[alt="logo"], .logobar img').attr('alt', brand.name);
        // The bar may already be on screen with the old title in it.
        $('.posnic-titlebar span').text(document.title || brand.name);
    }
    try {
        var cached = window.localStorage && localStorage.getItem('posnic_brand');
        if (cached) paint(JSON.parse(cached));   // no flash of the stock name
    } catch (e) { /* private mode, or nothing cached yet */ }

    $(function () {
        $.getJSON('brand.json').done(function (brand) {
            try {
                localStorage.setItem('posnic_brand', JSON.stringify(brand));
            } catch (e) { /* storage full or blocked */ }
            paint(brand);
        });
    });
})();

/*
 * Desktop title bar.
 *
 * The window hides the one Windows draws, because its height is not ours to
 * set and it shrinks further when maximised. This puts the app's own bar in
 * that space: draggable, readable, and carrying the brand rather than "Posnic"
 * regardless of who the shop is.
 *
 * Only runs inside the desktop app. A shop opened in a browser has a real
 * title bar already and must not get a second one.
 */
(function desktopTitlebar() {
    if (navigator.userAgent.indexOf('Electron') === -1) return;
    document.documentElement.classList.add('is-electron');

    $(function () {
        if (document.querySelector('.posnic-titlebar')) return;
        var bar = document.createElement('div');
        bar.className = 'posnic-titlebar';

        /*
         * The name of the screen you are on, not the brand.
         *
         * The brand was already in three places at once: the icon on the
         * collapsed rail, the wordmark above the menu, and this bar carrying
         * both a logo and the name again. Four sightings of the same word,
         * none of them telling you anything. The one piece of information a
         * title bar can usefully hold is where you are, so put that there.
         */
        var label = document.createElement('span');
        bar.appendChild(label);
        var shopAPI = window.electronAPI && window.electronAPI.install;
        if (shopAPI && shopAPI.currentShop) {
            shopAPI.currentShop().then(function (shop) {
                if (!shop.multiple) return;
                var name = document.createElement('strong');
                name.textContent = shop.name;
                var switcher = document.createElement('button');
                switcher.type = 'button';
                switcher.textContent = 'Switch shop';
                switcher.style.webkitAppRegion = 'no-drag';
                switcher.onclick = function () { shopAPI.manageShops(); };
                label.after(name, switcher);
            }).catch(function () {});
        }

        /*
         * Our own minimise, maximise and close.
         *
         * Windows will draw these itself in an overlay, and that overlay is a
         * separate surface it paints its own way - so the strip ended up two
         * shades, one for the bar and one for the region behind the buttons,
         * and no amount of handing it the same colour made them agree. A shop
         * reported it three times.
         *
         * Drawing them here removes the overlay from the picture: one element,
         * one background, one colour, whatever the theme is. It is what VS Code
         * does on Windows and for the same reason. The cost is that these are
         * ours to get right - the hover states, the red close, and marking them
         * no-drag so they can be clicked at all on a strip that drags the
         * window.
         */
        var controls = document.createElement('div');
        controls.className = 'posnic-window-controls';

        var buttons = [
            /* fill is spelled out on every shape. An SVG shape with no fill
               defaults to black, which is how the minimise bar came out dark
               on a dark title bar while the other two - drawn with stroke -
               were correctly following the text colour. */
            { name: 'minimize', label: PosnicPro.i18n.t('lang_minimise', 'Minimise'),
              path: '<rect x="2" y="5.5" width="8" height="1" fill="currentColor" />' },
            /* Two icons, because this button means two different things. Not
               maximised it maximises, and shows one square. Maximised it
               restores, and every other application on the machine draws two
               overlapping squares for that - one square there tells the shop
               the click will do something it will not. See paintMaximise. */
            { name: 'maximize', label: PosnicPro.i18n.t('lang_maximise', 'Maximise'),
              path: '<rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" />' },
            { name: 'close', label: PosnicPro.i18n.t('lang_close_title', 'Close'),
              path: '<path d="M2.5 2.5 L9.5 9.5 M9.5 2.5 L2.5 9.5" stroke="currentColor" fill="none" />' }
        ];

        buttons.forEach(function (b) {
            var el = document.createElement('button');
            el.type = 'button';
            el.className = 'posnic-window-control is-' + b.name;
            el.setAttribute('aria-label', b.label);
            el.title = b.label;
            el.innerHTML = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">'
                + b.path + '</svg>';
            el.addEventListener('click', function () {
                try {
                    if (window.electronAPI && window.electronAPI.window) {
                        window.electronAPI.window[b.name]();
                    }
                } catch (e) { /* the window stays as it is */ }
            });
            controls.appendChild(el);
        });
        /*
         * Keep the middle button honest about what it will do.
         *
         * The back square is the window behind, the front one the restored size. Drawn
         * into the same 12x12 box as the other two, so nothing shifts when the state
         * changes.
         */
        var MAXIMISE_ICON = '<rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" />';
        var RESTORE_ICON  = '<rect x="4" y="1.5" width="6.5" height="6.5" fill="none" stroke="currentColor" />'
                          + '<rect x="1.5" y="4" width="6.5" height="6.5" fill="none" stroke="currentColor" />';

        function paintMaximise(maximised) {
            var btn = controls.querySelector('.is-maximize');
            if (!btn) return;
            var svg = btn.querySelector('svg');
            if (!svg) return;
            svg.innerHTML = maximised ? RESTORE_ICON : MAXIMISE_ICON;
            var label = maximised ? PosnicPro.i18n.t('lang_restore_down', 'Restore down') : PosnicPro.i18n.t('lang_maximise', 'Maximise');
            btn.setAttribute('aria-label', label);
            btn.title = label;
        }

        try {
            if (window.electronAPI && window.electronAPI.window) {
                /* Asked on load, because the window can already be maximised: Windows
                   remembers, so a shop that snapped it yesterday opens maximised. */
                if (window.electronAPI.window.isMaximized) {
                    window.electronAPI.window.isMaximized().then(paintMaximise).catch(function () {});
                }
                /* And on every change, since double-clicking the bar, Win+Up and the
                   Windows snap gesture all maximise without touching this button. */
                if (window.electronAPI.window.onMaximizeChange) {
                    window.electronAPI.window.onMaximizeChange(paintMaximise);
                }
            }
        } catch (e) { /* the button still works; it just will not change shape */ }

        bar.appendChild(controls);
        document.body.insertBefore(bar, document.body.firstChild);

        /*
         * The window title: "Sridhar - POS".
         *
         * Not a clock - the taskbar already has one, and a second clock two
         * inches away is noise. Not the current page either: the rail icons
         * carry the same active class as the menu items, so there is no single
         * element that honestly answers "where am I", and the first attempt at
         * it showed "Branches List" while the user was on Sales History.
         *
         * document.title is the one string that is already correct. It says
         * what the window is, applyBrand has already rebranded it, and it
         * matches what Windows shows in the taskbar and Alt-Tab - so the strip
         * agrees with the rest of the system instead of inventing its own idea.
         * Nothing to detect, nothing to keep in step.
         */
        function paintLabel() {
            label.textContent = document.title || '';
        }
        paintLabel();
        // applyBrand rewrites the title once brand.json answers, so pick that
        // up rather than showing the stock name until the next navigation.
        setTimeout(paintLabel, 1500);
    });
})();

// Shift header state at page load: show/hide the clock button and roster menu
// per the shop's settings, and light the on-shift dot if the user is clocked
// in. The shift modal keeps both in sync afterwards.
$(function () {
    if (PosnicPro.shiftWidget) {
        PosnicPro.shiftWidget.applyEnabled();
        PosnicPro.shiftWidget.syncHeader();
    }
    if (PosnicPro.bellFeed) PosnicPro.bellFeed.init();
    if (PosnicPro.applyModuleSidebar) PosnicPro.applyModuleSidebar();
});

/* Labour / payout report page (#/labourreport) - a report page like the other
 * reports, fed by the shiftWidget report/export functions it always used.
 * The route table dispatches {module} -> PosnicPro.labourreport. */
PosnicPro.labourreport = {
    showDataTablePage: function () {
        PosnicPro.HideSideBarModal();
        $(".vertical-layout").removeClass("toggle-menu");
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-menu li a").removeClass("active");
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#labourreport_new').show();
        $('#v-pills-report-tab,#viewlabourreport_page').addClass('active');
        $('#v-pills-report').addClass('show active');
        // Land with data: default to the last 30 days and run immediately.
        var to = new Date();
        var from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
        $('#labour_report_from').val(PosnicPro.shiftWidget._fmtDate(from));
        $('#labour_report_to').val(PosnicPro.shiftWidget._fmtDate(to));
        PosnicPro.shiftWidget.runReport();
    }
};

/*
 * GST 2.0 readiness (#/gstreadiness) - the migration checklist from
 * HSN_GST2_RATE_REFRESH_DESIGN increment 2. Read-only by design: it names
 * items whose rate deserves a look and links out to the item, and never
 * writes a rate itself. The server decides what qualifies; this renders it.
 */
PosnicPro.gstreadiness = {
    _last: null,
    showDataTablePage: function () {
        if (!['india', 'in', 'ind'].includes(String(PosnicPro.local.get('country_setting') || '').trim().toLowerCase())) {
            hasher.setHash('taxsummaryreport');
            return;
        }
        PosnicPro.HideSideBarModal();
        $(".vertical-layout").removeClass("toggle-menu");
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-menu li a").removeClass("active");
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#gstreadiness_new').show();
        $('#v-pills-report-tab').addClass('active');
        $('#v-pills-report').addClass('show active');
        PosnicPro.gstreadiness.offlineInvoice();
        PosnicPro.gstreadiness.run();
    },
    offlineInvoice: function () {
        var view = PosnicPro.gstreadiness, generation = view.offlineGeneration = (view.offlineGeneration || 0) + 1;
        var enabled = !!(PosnicPro.userACL?.report?.read && PosnicPro.userACL?.sales?.read);
        $('#offline-invoice').prop('hidden',!enabled);
        var number = $('#offline-invoice-no'), result = $('#offline-invoice-result');
        var fields = $('#offline-invoice-fields'), save = $('#offline-invoice-save');
        var windowBox = $('#offline-invoice-window'), revision, request = 0;
        var labels = { legal_name:'Seller legal name', store_address:'Seller address', city:'Seller city', state:'Seller state', pincode:'Seller PIN',
            customer_legal_name:'Buyer legal name', customer_address:'Buyer address', customer_city:'Buyer city', customer_state:'Buyer state', customer_pincode:'Buyer PIN' };
        function reset() {
            request++; revision = null; fields.empty(); result.empty(); save.prop('hidden',true);
        }
        function check(confirm) {
            var token = ++request, branch = PosnicPro.local.get('branch_id_set');
            var corrections = {};
            if (confirm) fields.find('input').each(function () { corrections[this.name] = this.value; });
            result.text('Checking saved invoice…');
            save.prop('hidden',true);
            PosnicPro.post({url:'sales/offlineInvoice',quietStatuses:[403,404],data:JSON.stringify({prepareOffline:true,number:number.val().trim(),confirm:confirm,
                revision:revision,corrections:corrections,windowApplies:windowBox.prop('checked')})},function (response) {
                if (generation !== view.offlineGeneration || token !== request || branch !== PosnicPro.local.get('branch_id_set')) return;
                var data = response.data;
                fields.empty(); result.empty();
                if (!data) { result.text(PosnicPro.i18n.t('lang_could_not_load_the_invoice','Could not load the invoice')); return; }
                revision = data.revision;
                (data.findings || []).forEach(function (finding) { $('<p>').text(finding.message).appendTo(result); });
                if (data.fields) {
                    Object.keys(labels).forEach(function (key) {
                        var label = $('<label class="col-md-6">').text(labels[key]).appendTo(fields);
                        $('<input class="form-control" maxlength="100">').attr('name',key).val(data.fields[key]).appendTo(label);
                    });
                    save.prop('hidden',false);
                }
                if (data.status === 'ready') result.text(PosnicPro.i18n.t('lang_ask_review_sale','Review sale') + ' · ' + data.guidance);
                if (confirm && data.status === 'ready' && data.json) {
                    var link = document.createElement('a');
                    link.href = URL.createObjectURL(new Blob([data.json],{type:'application/json'}));
                    link.download = 'invoice-' + number.val().replace(/[^a-z0-9-]/gi,'_') + '.json';
                    link.click();
                    setTimeout(function () { URL.revokeObjectURL(link.href); },60000);
                }
            },function (xhr) {
                if (generation !== view.offlineGeneration || token !== request || branch !== PosnicPro.local.get('branch_id_set')) return;
                reset();
                var t = PosnicPro.i18n.t;
                if (xhr?.status === 403 && xhr.responseJSON?.code === 'GST_OFFLINE_UNAVAILABLE') {
                    result.text(t('lang_gst_offline_b2b','Offline B2B e-invoice') + ' · ' + t('lang_about_unavailable','Unavailable') + ' · ' + t('lang_check','Check') + ' GST');
                } else if (xhr?.status === 403) {
                    result.text(t('lang_you_do_not_have_permission_for_that','You do not have permission for that.'));
                } else if (xhr?.status === 404) {
                    result.text(t('lang_invoice_not_found','Invoice not found'));
                } else {
                    result.text(t('lang_could_not_load_the_invoice','Could not load the invoice'));
                }
            });
        }
        reset(); number.val(''); windowBox.prop('checked',true);
        if (!enabled) { $('#offline-invoice-check').off('click'); save.off('click'); return; }
        number.off('input.invoice').on('input.invoice',reset);
        windowBox.off('change.invoice').on('change.invoice',reset);
        $('#offline-invoice-check').off('click').on('click',function () { reset(); check(false); });
        save.off('click').on('click',function () { check(true); });
    },
    _esc: function (s) {
        return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
        });
    },
    run: function () {
        var esc = PosnicPro.gstreadiness._esc;
        $('#gstready_retired').html('<tr><td colspan="4" class="text-center text-muted"><lang class="lang_scanning">Scanning&hellip;</lang></td></tr>');
        $('#gstready_differs').html('<tr><td colspan="5" class="text-center text-muted"><lang class="lang_scanning">Scanning&hellip;</lang></td></tr>');
        PosnicPro.get('items/gstReadiness', function (response) {
            var d = (response && response.data) || {};
            function paint() {
                var q = String($('#gst-item-query').val() || '').trim().toLowerCase();
                function matches(r) { return [r.name,r.hsncode].some(function (v) { return String(v || '').toLowerCase().includes(q); }); }
                var retired = (d.retired || []).filter(matches);
                var differs = (d.differs || []).filter(matches);
                PosnicPro.gstreadiness._last = {retired:retired,differs:differs};

                $('#gstready_counts').text(
                    (q ? (retired.length + differs.length) + ' matches · ' : '') + ((d.retired || []).length + (d.differs || []).length) + ' of ' + (d.examined || 0) + ' items need a look'
                );
                $('#gstready_notice').text(d.notice || '').toggle(!!d.notice);

                if (!retired.length) {
                    $('#gstready_retired').html('<tr><td colspan="4" class="text-center text-muted">'
                        + (q ? PosnicPro.i18n.t('lang_no_matches', 'No matches.') : PosnicPro.i18n.t('lang_nothing_on_a_withdrawn_slab_this_part_is_d', 'Nothing on a withdrawn slab - this part is done.')) + '</td></tr>');
                } else {
                    $('#gstready_retired').html(retired.map(function (r) {
                        return '<tr class="gstready-row" data-id="' + esc(r.id) + '" style="cursor:pointer;">'
                            + '<td>' + esc(r.name) + '</td>'
                            + '<td>' + (esc(r.hsncode) || '<span class="text-muted">not set</span>') + '</td>'
                            + '<td class="text-right text-danger font-weight-bold">' + r.rate + '%</td>'
                            + '<td class="text-muted">' + esc(r.reason) + '</td></tr>';
                    }).join(''));
                }

                if (!differs.length) {
                    $('#gstready_differs').html('<tr><td colspan="5" class="text-center text-muted">'
                        + (q ? PosnicPro.i18n.t('lang_no_matches', 'No matches.') : PosnicPro.i18n.t('lang_no_item_disagrees_with_a_live_reference_ra', 'No item disagrees with a live reference rate.')) + '</td></tr>');
                } else {
                    $('#gstready_differs').html(differs.map(function (r) {
                        return '<tr class="gstready-row" data-id="' + esc(r.id) + '" style="cursor:pointer;">'
                            + '<td>' + esc(r.name) + '</td>'
                            + '<td>' + esc(r.hsncode) + '</td>'
                            + '<td class="text-right">' + r.rate + '%</td>'
                            + '<td class="text-right">' + r.reference_rate + '%</td>'
                            + '<td class="text-muted">HSN ' + esc(r.matched_on) + '</td></tr>';
                    }).join(''));
                }
            }
            $('#gst-item-query').off('input.gstFilter').on('input.gstFilter',paint);
            paint();
        }, function () {
            $('#gstready_retired').html('<tr><td colspan="4" class="text-center text-muted"><lang class="lang_could_not_run_the_scan_try_again">Could not run the scan - try again.</lang></td></tr>');
            $('#gstready_differs').html('');
        });
    },
    exportCsv: function () {
        var d = PosnicPro.gstreadiness._last;
        if (!d) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_run_the_scan_first', 'Run the scan first.')); return; }
        var rows = [['Section', 'Item', 'HSN', 'Current rate', 'Reference rate', 'Note']];
        (d.retired || []).forEach(function (r) {
            rows.push(['Withdrawn slab', r.name, r.hsncode, r.rate + '%', '', r.reason]);
        });
        (d.differs || []).forEach(function (r) {
            rows.push(['Differs from reference', r.name, r.hsncode, r.rate + '%', r.reference_rate + '%', r.reason]);
        });
        var csv = rows.map(function (row) {
            return row.map(function (cell) {
                return '"' + String(cell == null ? '' : cell).replace(/"/g, '""') + '"';
            }).join(',');
        }).join('\n');
        var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        var url = URL.createObjectURL(blob);
        var link = document.createElement('a');
        link.href = url;
        link.download = 'gst-readiness.csv';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }
};
$(document).on('click', '.gstready-row', function () {
    var id = $(this).data('id');
    if (id) { hasher.setHash('items/' + id + '/edit'); }
});

/*
 * The shared master-detail pattern (owner: "these designs should be common
 * and sharable to other features"). A page starts as a plain full-width
 * list; opening a document adds the split classes so the list becomes the
 * rail and the document sits beside it. Quotes pioneered the look; every
 * adopter passes its own ids and shares the CSS.
 */
PosnicPro.masterDetail = {
    /* sel is the element that BECOMES the split surface - quotes uses its
       contentbar, purchases an inner wrapper. The splitClass is the page's
       own name for its split, so page CSS can differ without forking the
       pattern. */
    enter: function (sel, splitClass) {
        $(sel).addClass('master-detail ' + splitClass);
    },
    leave: function (sel, splitClass) {
        $(sel).removeClass('master-detail ' + splitClass + ' rail-collapsed');
    },
    inSplit: function (sel, splitClass) {
        return $(sel).hasClass(splitClass);
    },
    toggleRail: function (sel) {
        $(sel).toggleClass('rail-collapsed');
    }
};

/*
 * The peek modal (LIST_PAGE_UX_STANDARD field lesson): a widget or a list
 * row on a WORK screen shows its record IN PLACE - details first, with a
 * deliberate link out for whoever wants the full page. One shared modal so
 * five pages do not each grow their own; the hash never moves, so closing
 * it leaves the page exactly as it was.
 */
PosnicPro.peek = {
    _ensure: function () {
        if ($('#pp_peek_modal').length) { return; }
        $('body').append(
            '<div class="modal fade close_on_esc" id="pp_peek_modal" tabindex="-1" role="dialog" aria-hidden="true">'
            + '<div class="modal-dialog" role="document"><div class="modal-content">'
            + '<div class="modal-header" style="align-items:center;">'
            + '<h5 class="modal-title" id="pp_peek_title"></h5>'
            + '<button type="button" class="close" data-dismiss="modal" aria-label="Close" data-t-aria-label="lang_close_title"><span aria-hidden="true">&times;</span></button>'
            + '</div>'
            + '<div class="modal-body" id="pp_peek_body" style="max-height:70vh; overflow-y:auto;"></div>'
            + '<div class="modal-footer" id="pp_peek_footer" style="justify-content:space-between; display:none;"></div>'
            + '</div></div></div>');
    },
    open: function (o) {
        o = o || {};
        PosnicPro.peek._ensure();
        $('#pp_peek_modal .modal-dialog').toggleClass('modal-lg', !!o.large);
        $('#pp_peek_title').text(o.title || '');
        $('#pp_peek_body').html(o.body || '<div class="text-center text-muted" style="padding:40px;"><lang class="lang_loading_4">Loading ...</lang></div>');
        $('#pp_peek_footer').html(o.footer || '').toggle(!!o.footer);
        $('#pp_peek_modal').modal('show');
    },
    /* Fill in a late-arriving body/footer without reopening. */
    fill: function (o) {
        o = o || {};
        if (o.title != null) { $('#pp_peek_title').text(o.title); }
        if (o.body != null) { $('#pp_peek_body').html(o.body); }
        if (o.footer != null) { $('#pp_peek_footer').html(o.footer).toggle(!!o.footer); }
    },
    close: function () {
        $('#pp_peek_modal').modal('hide');
    },
    /* A labelled fact row - the vocabulary every peek shares. */
    row: function (label, value) {
        if (value == null || value === '') { return ''; }
        return '<tr><th style="white-space:nowrap; padding:6px 14px 6px 0; font-weight:600;">' + label + '</th>'
            + '<td style="padding:6px 0;">' + value + '</td></tr>';
    },
    table: function (rows) {
        return '<table class="table table-borderless mb-0" style="font-size:13.5px;"><tbody>' + rows + '</tbody></table>';
    }
};

/*
 * The mini-dossier pane (owner: "i didnt want pop. i want similar right
 * side open design. maintain consistency"): every list opens its record
 * in the SAME right pane the big pages use - master-detail split, URL per
 * record, pull/close toolbar, boxed sheet. One helper so eight small pages
 * do not each grow their own openDoc/closeDoc.
 */
PosnicPro.listDoc = {
    _cfg: {},
    activeId: function (key) {
        var c = PosnicPro.listDoc._cfg[key];
        return c ? c.id : null;
    },
    open: function (o) {
        var split = '#' + o.key + '_split';
        if (!PosnicPro.masterDetail.inSplit(split, o.key + '-split')) {
            PosnicPro.masterDetail.enter(split, o.key + '-split');
            $('#' + o.key + '_detail_card').show();
        }
        PosnicPro.listDoc._cfg[o.key] = { hashBase: o.hashBase || o.key, id: String(o.id) };
        $('#' + o.key + '_list_rows tr').removeClass('is-active');
        $('#' + o.key + '_list_rows tr[data-id="' + o.id + '"]').addClass('is-active');
        if (o.hash !== false) {
            var want = (o.hashBase || o.key) + '/' + o.id;
            if (window.location.hash.slice(2) !== want) { hasher.setHash(want); }
        }
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        var toolbar = '<div class="p-doc-toolbar">'
            + '<button type="button" class="btn btn-sm btn-light" title="Show or hide the list" data-t-title="lang_show_or_hide_the_list" aria-label="Show or hide the list" data-t-aria-label="lang_show_or_hide_the_list" onclick="PosnicPro.masterDetail.toggleRail(\'' + split + '\');"><i class="feather icon-sidebar"></i></button>'
            + '<span class="p-doc-title">' + esc(o.title) + '</span>' + (o.pills || '')
            + '<span class="ml-auto"></span>'
            + (o.actions || '')
            + '<button type="button" class="btn btn-sm btn-light" title="Close and show the full list" data-t-title="lang_close_and_show_the_full_list" aria-label="Close" data-t-aria-label="lang_close_title" onclick="PosnicPro.listDoc.close(\'' + o.key + '\');"><i class="feather icon-x"></i></button>'
            + '</div>';
        $('#' + o.key + '_doc').html(toolbar
            + '<div class="s-doc-body"><div class="q-sheet s-sheet">'
            + (o.body || '<div class="text-center text-muted" style="padding:40px;"><lang class="lang_loading_4">Loading ...</lang></div>')
            + '</div></div>');
    },
    /* Swap the sheet's content once a fetch lands - the pane is already
       open, the toolbar already right. */
    body: function (key, html) {
        $('#' + key + '_doc .q-sheet').html(html);
    },
    title: function (key, text) {
        $('#' + key + '_doc .p-doc-title').text(text);
    },
    close: function (key) {
        var c = PosnicPro.listDoc._cfg[key] || {};
        $('#' + key + '_detail_card').hide();
        $('#' + key + '_list_rows tr').removeClass('is-active');
        PosnicPro.masterDetail.leave('#' + key + '_split', key + '-split');
        var base = c.hashBase || key;
        if (window.location.hash.slice(2).indexOf(base + '/') === 0) {
            hasher.setHash(base);
        }
        PosnicPro.listDoc._cfg[key] = null;
    },
    /* The shared fact vocabulary the panes and the till peek both speak. */
    row: function (label, value) {
        return PosnicPro.peek.row(label, value);
    },
    table: function (rows) {
        return PosnicPro.peek.table(rows);
    },
    /* The DOSSIER vocabulary (owner: the bare fact table read as
       unfinished) - the same stats strip and labeled blocks the supplier
       and customer dossiers wear, so a small pane is a small dossier,
       never a form dump. */
    stats: function (items) {
        var cells = (items || []).filter(function (i) { return i && i.v != null && i.v !== ''; })
            .map(function (i) {
                return '<div class="s-stat"><div class="s-stat-value">' + i.v + '</div>'
                    + '<div class="s-stat-label">' + i.l + '</div></div>';
            }).join('');
        return cells ? '<div class="s-doc-stats">' + cells + '</div>' : '';
    },
    grid: function (blocks) {
        var cells = (blocks || []).map(function (b) {
            var lines = ((b && b.lines) || []).filter(Boolean);
            if (!lines.length) { return ''; }
            return '<div class="q-block"><div class="q-label">' + b.label + '</div>' + lines.join('') + '</div>';
        }).join('');
        return cells ? '<div class="s-doc-grid">' + cells + '</div>' : '';
    },
    link: function (label, onclick, attrs) {
        return '<div style="margin-top:16px; font-size:13px;">'
            + '<a href="javascript:void(0)"' + (attrs ? ' ' + attrs : '') + ' onclick="' + onclick + '">' + label + ' &rarr;</a></div>';
    }
};

/*
 * List export, scoped (owner: "export button seems export everything...
 * confirm with duration or selection... still user should have option to
 * choose all"): every export button offers THIS PAGE or EVERYTHING
 * MATCHING THE FILTER. "Everything" walks the list's own endpoint page by
 * page with the filters that are on screen, capped so one click can never
 * ask the server for an unbounded catalogue.
 */
PosnicPro.listExport = {
    CAP: 5000,
    save: function (rows, filename) {
        var escapes = [];
        var lines = rows.map(function (r, index) {
            var escaped = [];
            var line = r.map(function (c, column) {
                var text = String(c == null ? '' : c);
                if (filename === 'items.csv' && index && /^'*\s*[=+@-]/.test(text) && !/^[+-]\d+(\.\d+)?$/.test(text)) {
                    escaped.push(String(rows[0][column]).trim().toLowerCase());
                    text = "'" + text;
                }
                return '"' + text.replace(/"/g, '""') + '"';
            }).join(',');
            if (index) escapes.push(escaped.join('|'));
            return line;
        });
        if (escapes.some(Boolean)) {
            lines[0] += ',posnic_csv_escapes';
            escapes.forEach(function (keys, i) { lines[i + 1] += ',' + (keys ? 'v1:' + keys : ''); });
        }
        var csv = lines.join('\n');
        var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
        URL.revokeObjectURL(a.href);
    },
    all: function (cfg) {
        var rows = [cfg.head];
        var page = 1;
        var LIMIT = 100;
        var step = function () {
            PosnicPro.get({ url: cfg.url, data: cfg.params(page, LIMIT) }, function (r) {
                var data = (r && r.data) || {};
                var list = data.list || [];
                list.forEach(function (x) { rows.push(cfg.map(x)); });
                var total = Number(data.total) || (rows.length - 1);
                var have = rows.length - 1;
                if (list.length === LIMIT && have < Math.min(total, PosnicPro.listExport.CAP)) {
                    page += 1;
                    step();
                    return;
                }
                if (total > PosnicPro.listExport.CAP) {
                    PosnicPro.alert('warning', 'Exported the first ' + PosnicPro.listExport.CAP
                        + ' of ' + total + ' rows - narrow the filter for the rest');
                }
                PosnicPro.listExport.save(rows, cfg.filename);
            }, function () {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_export_failed_part_way_nothing_was_downloa', 'Export failed part-way - nothing was downloaded'));
            });
        };
        step();
    }
};

/*
 * The Sort control (owner: "high margin / low margin, recent, low stock,
 * cost, price... similarly high total sales... quotes"): a labelled
 * dropdown in the page header, one shared builder so every list gets the
 * same control. The chosen sort is SERVER-side - a whitelisted name, never
 * a raw field - so page 2 keeps the same order as page 1.
 */
PosnicPro.listSort = {
    _reg: {},
    mount: function (key, cfg) {
        PosnicPro.listSort._reg[key] = PosnicPro.listSort._reg[key] || { _v: '' };
        var reg = PosnicPro.listSort._reg[key];
        reg.options = cfg.options;
        reg.onChange = cfg.onChange;
        var host = $('#' + key + '_sort_host');
        if (!host.length || host.children().length) { return; }
        var items = cfg.options.map(function (o) {
            /* o.i = a feather icon name; the arrows say which END of the list
               the option puts on top (owner: "sort we can have down arrow and
               up arrow or any other icons inside options"). */
            var icon = o.i ? '<i class="feather icon-' + o.i + ' mr-2 q-muted"></i>' : '';
            return '<a class="dropdown-item ls-sort-opt" href="javascript:void(0)" data-key="' + key + '" data-sort="' + o.v + '">' + icon + o.l + '</a>';
        }).join('');
        host.html('<div class="btn-group">'
            + '<button type="button" class="btn btn-primary-rgba dropdown-toggle" data-toggle="dropdown"'
            + ' aria-haspopup="true" aria-expanded="false" id="' + key + '_sort_btn" title="Sort the list" data-t-title="lang_sort_the_list">'
            + '<i class="feather icon-bar-chart mr-2"></i><span id="' + key + '_sort_label"><lang class="lang_sort">Sort</lang></span></button>'
            + '<div class="dropdown-menu dropdown-menu-right">'
            + '<a class="dropdown-item ls-sort-opt" href="javascript:void(0)" data-key="' + key + '" data-sort=""><lang class="lang_default">Default</lang></a>'
            + items + '</div></div>');
    },
    value: function (key) {
        var reg = PosnicPro.listSort._reg[key];
        return (reg && reg._v) || '';
    }
};
$(document).on('click', '.ls-sort-opt', function () {
    var key = $(this).data('key');
    var reg = PosnicPro.listSort._reg[key];
    if (!reg) { return; }
    reg._v = String($(this).data('sort') || '');
    $('#' + key + '_sort_label').text(reg._v ? $(this).text() : PosnicPro.i18n.t('lang_sort', 'Sort'));
    if (typeof reg.onChange === 'function') { reg.onChange(reg._v); }
});

/* Tax Payable (#/taxpayable, PURCHASE_TAX_PLAN P4) - months of output vs
 * input tax and the net owed, credits in the statutory order (server math,
 * tested in tax-netting). Regime-aware: single-head shops see one column
 * set. The route table dispatches {module} -> PosnicPro.taxpayable. */
PosnicPro.taxpayable = {
    _months: null,
    _register: null,
    _threeHead: true,
    _label: 'Tax',
    showDataTablePage: function () {
        PosnicPro.HideSideBarModal();
        $(".vertical-layout").removeClass("toggle-menu");
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-menu li a").removeClass("active");
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#taxpayable_new').show();
        $('#v-pills-report-tab').addClass('active');
        $('#v-pills-report').addClass('show active');
        PosnicPro.injectReportGroupTabs();
        var to = new Date();
        var from = new Date(to.getFullYear(), to.getMonth() - 2, 1);
        var iso = function (d) { return d.toISOString().slice(0, 10); };
        if (!$('#taxpayable_from').val()) { $('#taxpayable_from').val(iso(from)); }
        if (!$('#taxpayable_to').val()) { $('#taxpayable_to').val(iso(to)); }
        PosnicPro.get({ url: 'setting/taxProfile', data: {} }, function (r) {
            var d = (r && r.data) || {};
            PosnicPro.taxpayable._threeHead = (d.components && d.components.mode === 'split_equal');
            PosnicPro.taxpayable._label = d.label || 'Tax';
            var family = d.regime === 'sales_tax' ? 'sales tax collected'
                : d.regime === 'none' ? 'no consumption tax configured'
                : 'output minus input credit';
            $('#taxpayable_regime_note').text((d.label || 'Tax') + ' \u2014 ' + family);
            PosnicPro.taxpayable.run();
        }, function () { PosnicPro.taxpayable.run(); });
    },
    run: function () {
        var q = 'starting_date=' + $('#taxpayable_from').val() + '&ending_date=' + $('#taxpayable_to').val() + ' 23:59:59';
        PosnicPro.get({ url: 'sales/taxPayable?' + q, data: {} }, function (r) {
            PosnicPro.taxpayable._months = (r.data && r.data.months) || [];
            PosnicPro.taxpayable.renderMonths();
        }, function () { $('#taxpayable_months_body').html('<tr><td class="text-danger"><lang class="lang_could_not_load_try_again">Could not load - try again.</lang></td></tr>'); });
        PosnicPro.get({ url: 'sales/taxPayableRegister?' + q, data: {} }, function (r) {
            PosnicPro.taxpayable._register = (r.data && r.data.list) || [];
            PosnicPro.taxpayable.renderRegister();
        }, function () { /* register is secondary */ });
    },
    renderMonths: function () {
        var three = PosnicPro.taxpayable._threeHead;
        var L = PosnicPro.taxpayable._label;
        var n = function (v) { return (Number(v) || 0).toFixed(2); };
        var head = three
            ? '<tr><th rowspan="2"><lang class="lang_month">Month</lang></th><th colspan="4" class="text-center">Output (' + L + ' collected)</th>'
              + '<th colspan="4" class="text-center"><lang class="lang_input_credit_purchases">Input credit (purchases)</lang></th>'
              + '<th colspan="4" class="text-center"><lang class="lang_net_payable">Net payable</lang></th><th rowspan="2" class="text-right"><lang class="lang_credit_carried">Credit carried</lang></th></tr>'
              + '<tr><th class="text-right"><lang class="lang_igst_tax_receiving">IGST</lang></th><th class="text-right"><lang class="lang_cgst_tax_receiving">CGST</lang></th><th class="text-right"><lang class="lang_sgst_tax_receiving">SGST</lang></th><th class="text-right"><lang class="lang_total_title">Total</lang></th>'
              + '<th class="text-right"><lang class="lang_igst_tax_receiving">IGST</lang></th><th class="text-right"><lang class="lang_cgst_tax_receiving">CGST</lang></th><th class="text-right"><lang class="lang_sgst_tax_receiving">SGST</lang></th><th class="text-right"><lang class="lang_total_title">Total</lang></th>'
              + '<th class="text-right"><lang class="lang_igst_tax_receiving">IGST</lang></th><th class="text-right"><lang class="lang_cgst_tax_receiving">CGST</lang></th><th class="text-right"><lang class="lang_sgst_tax_receiving">SGST</lang></th><th class="text-right"><lang class="lang_total_title">Total</lang></th></tr>'
            : '<tr><th><lang class="lang_month">Month</lang></th><th class="text-right">' + L + ' collected</th><th class="text-right"><lang class="lang_input_credit">Input credit</lang></th><th class="text-right"><lang class="lang_net_payable">Net payable</lang></th><th class="text-right"><lang class="lang_credit_carried">Credit carried</lang></th></tr>';
        $('#taxpayable_months_head').html(head);
        var rows = PosnicPro.taxpayable._months || [];
        if (!rows.length) {
            $('#taxpayable_months_body').html('<tr><td class="text-muted" colspan="14"><lang class="lang_nothing_in_this_period">Nothing in this period.</lang></td></tr>');
            return;
        }
        var html = '';
        rows.forEach(function (m) {
            html += three
                ? '<tr><td>' + m.period + '</td>'
                  + '<td class="text-right">' + n(m.output.igst) + '</td><td class="text-right">' + n(m.output.cgst) + '</td><td class="text-right">' + n(m.output.sgst) + '</td><td class="text-right"><b>' + n(m.output.total) + '</b></td>'
                  + '<td class="text-right">' + n(m.input.igst) + '</td><td class="text-right">' + n(m.input.cgst) + '</td><td class="text-right">' + n(m.input.sgst) + '</td><td class="text-right"><b>' + n(m.input.total) + '</b></td>'
                  + '<td class="text-right">' + n(m.net.igst) + '</td><td class="text-right">' + n(m.net.cgst) + '</td><td class="text-right">' + n(m.net.sgst) + '</td><td class="text-right"><b>' + n(m.net.total) + '</b></td>'
                  + '<td class="text-right">' + n(m.credit_carried) + '</td></tr>'
                : '<tr><td>' + m.period + '</td>'
                  + '<td class="text-right">' + n(m.output.total) + '</td>'
                  + '<td class="text-right">' + n(m.input.total) + '</td>'
                  + '<td class="text-right"><b>' + n(m.net.total) + '</b></td>'
                  + '<td class="text-right">' + n(m.credit_carried) + '</td></tr>';
        });
        $('#taxpayable_months_body').html(html);
    },
    renderRegister: function () {
        var three = PosnicPro.taxpayable._threeHead;
        var n = function (v) { return (Number(v) || 0).toFixed(2); };
        var esc = function (t) { return $('<i/>').text(t == null ? '' : t).html(); };
        $('#taxpayable_register_head').html('<tr><th><lang class="lang_newpurchase_title">Purchase</lang></th><th><lang class="lang_supplier_invoice_number">Supplier invoice number</lang></th><th><lang class="lang_date_title">Date</lang></th><th><lang class="lang_newsupplier_title">Supplier</lang></th><th><lang class="lang_tax_id">Tax ID</lang></th>'
            + (three ? '<th class="text-right"><lang class="lang_igst_tax_receiving">IGST</lang></th><th class="text-right"><lang class="lang_cgst_tax_receiving">CGST</lang></th><th class="text-right"><lang class="lang_sgst_tax_receiving">SGST</lang></th>' : '<th class="text-right"><lang class="lang_tax_paid">Tax paid</lang></th>')
            + '<th class="text-right"><lang class="lang_total_title">Total</lang></th><th class="text-center"><lang class="lang_credit_title">Credit</lang></th><th class="text-center"><lang class="lang_doc">Doc</lang></th></tr>');
        var rows = PosnicPro.taxpayable._register || [];
        if (!rows.length) {
            $('#taxpayable_register_body').html('<tr><td class="text-muted" colspan="10"><lang class="lang_no_purchases_in_this_period">No purchases in this period.</lang></td></tr>');
            return;
        }
        var html = '';
        rows.forEach(function (r) {
            var warn = r.invoice_total_mismatch ? ' <i class="feather icon-alert-triangle text-warning" title="Declared invoice total does not match the lines" data-t-title="lang_declared_invoice_total_does_not_match_the"></i>' : '';
            html += '<tr><td>' + esc(r.receiving_id) + warn + '</td><td>' + esc(r.supplier_invoice_number || '-') + '</td>'
                + '<td>' + (r.date ? new Date(r.date).toLocaleDateString('en-IN') : '-') + '</td>'
                + '<td>' + esc(r.supplier_name) + '</td>'
                + '<td>' + esc(r.supplier_gst_number || '-') + '</td>'
                + (three
                    ? '<td class="text-right">' + n(r.igst) + '</td><td class="text-right">' + n(r.cgst) + '</td><td class="text-right">' + n(r.sgst) + '</td>'
                    : '<td class="text-right">' + n((Number(r.igst) || 0) + (Number(r.cgst) || 0) + (Number(r.sgst) || 0)) + '</td>')
                + '<td class="text-right">' + n(r.total_amount) + '</td>'
                + '<td class="text-center">' + (r.itc_eligible === false ? '<span class="rs-pill unpaid"><lang class="lang_no">No</lang></span>' : '<span class="rs-pill paid"><lang class="lang_yes">Yes</lang></span>') + '</td>'
                + '<td class="text-center">' + (r.has_document ? '<i class="feather icon-paperclip"></i>' : '-') + '</td>'
                + '</tr>';
        });
        $('#taxpayable_register_body').html(html);
    },
    exportCsv: function () {
        var rows = [['GSTIN', PosnicPro.local.get('branchgstin') || ''], ['Branch', PosnicPro.local.get('branchname') || ''], [], ['Period', 'Output IGST', 'Output CGST', 'Output SGST', 'Output Total',
            'Input IGST', 'Input CGST', 'Input SGST', 'Input Total',
            'Net IGST', 'Net CGST', 'Net SGST', 'Net Total', 'Credit carried']];
        (PosnicPro.taxpayable._months || []).forEach(function (m) {
            rows.push([m.period, m.output.igst, m.output.cgst, m.output.sgst, m.output.total,
                m.input.igst, m.input.cgst, m.input.sgst, m.input.total,
                m.net.igst, m.net.cgst, m.net.sgst, m.net.total, m.credit_carried]);
        });
        rows.push([]);
        rows.push(['Purchase', 'Supplier invoice number', 'Date', 'Supplier', 'Tax ID', 'IGST', 'CGST', 'SGST', 'Total', 'Credit claimable', 'Mismatch', 'Document']);
        (PosnicPro.taxpayable._register || []).forEach(function (r) {
            rows.push([r.receiving_id, r.supplier_invoice_number || '', r.date ? new Date(r.date).toISOString().slice(0, 10) : '',
                r.supplier_name, r.supplier_gst_number || '', r.igst, r.cgst, r.sgst,
                r.total_amount, r.itc_eligible === false ? 'no' : 'yes',
                r.invoice_total_mismatch ? 'yes' : '', r.has_document ? 'yes' : '']);
        });
        var csv = rows.map(function (r) {
            return r.map(function (c) { return '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"'; }).join(',');
        }).join('\n');
        var blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'tax-payable.csv';
        a.click();
        URL.revokeObjectURL(a.href);
    }
};

/* Tax summary report (#/taxsummaryreport, T3) - totals per rate class over
 * a period, straight off the generic endpoint. The route table dispatches
 * {module} -> PosnicPro.taxsummaryreport. */
PosnicPro.taxsummaryreport = {
    gstPapers: function () {
        var self = this, root = $('#gst-papers'), month = $('#gst-period'), file = $('#gst-statement');
        var ready = ['india','in','ind'].includes(String(PosnicPro.local.get('country_setting') || '').trim().toLowerCase());
        root.prop('hidden', !ready);
        var output = $('#gst-tables'), message = $('#gst-messages'), save = $('#gst-download');
        var outlets = $('#gst-registration-wide');
        $('#gst-outlets').prop('hidden', !$('#header_branch_switcher').length || $('#header_branch_switcher').prop('hidden'));
        outlets.prop('checked',false);
        function clear() {
            self.gstToken = (self.gstToken || 0) + 1;
            output.empty(); message.empty(); save.prop('hidden',true).off('click.gst');
        }
        var formatMonth = new Intl.DateTimeFormat(document.documentElement.lang || undefined,{month:'short'});
        var fiscalLabel = [3,2].map(function (i) { return formatMonth.format(new Date(2026,i,1)); }).join('–');
        $('#gst-fiscal-label').text(fiscalLabel);
        file.val(''); clear();
        if (!ready) return;
        function section(name, data) {
            var block = $('<details class="border-bottom py-2">').appendTo(output);
            $('<summary>').text(name).appendTo(block);
            block.one('toggle', function () {
                $('<pre class="mt-2" style="max-height:24rem;overflow:auto">').text(JSON.stringify(data,null,2)).appendTo(block);
            });
        }
        async function load(yearly, review) {
            clear();
            var request = self.gstToken, branch = PosnicPro.local.get('branch_id_set');
            function current() {
                if (request !== self.gstToken || branch !== PosnicPro.local.get('branch_id_set')) return false;
                var report = PosnicPro.userACL?.report;
                if (report?.read && (!review || report.write)) return true;
                clear();
                file.val('');
                message.text(PosnicPro.i18n.t('lang_you_do_not_have_permission_for_that','You do not have permission for that.'));
                return false;
            }
            if (!current()) return;
            var t = PosnicPro.i18n.t;
            function failed(xhr) {
                if (!current()) return;
                var hint = t('lang_desktop_retry','Try again');
                if (xhr?.status === 403) hint = t('lang_you_do_not_have_permission_for_that','You do not have permission for that.');
                if (xhr?.status === 409) hint = t('lang_refresh','Refresh') + ' · ' + t('lang_report','Report');
                if (xhr?.status === 422) {
                    hint = t('lang_check','Check') + ' · ' + t('lang_gstin','GSTIN') + ' · INR · ' + t('lang_timezone','Timezone');
                    if (selected && !yearly) hint += ' · GSTR-2B · ' + t('lang_month','Month');
                    if (review) hint += ' · ' + t('lang_stock_adjust_reason','Reason');
                }
                message.text(hint);
            }
            var body = {month:month.val(), yearly:yearly, review:review};
            if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month) || Number(body.month.slice(0,4)) < 2017 || Number(body.month.slice(0,4)) > 9998) {
                message.text(t('lang_month','Month') + ' · ' + (body.month ? '2017-9998' : t('lang_rd_required','Required')));
                month.trigger('focus');
                return;
            }
            var selected = file[0].files[0];
            message.text(PosnicPro.i18n.t('lang_loading','Loading…'));
            if (selected && !yearly) {
                if (selected.size > 5242880) {
                    message.text('GSTR-2B · JSON ≤ 5 MB');
                    return;
                }
                try { body.statement = await selected.text(); } catch (_) {
                    if (current()) message.text(t('lang_check','Check') + ' · GSTR-2B JSON');
                    return;
                }
            }
            if (!current()) return;
            var all = outlets.prop('checked') && $('#header_branch_switcher').length && !$('#header_branch_switcher').prop('hidden');
            var endpoint = 'sales/gstPreparation' + (all ? '?outlets=registration' : '');
            PosnicPro.post({url:endpoint, quietStatuses:[403,409,422], data:JSON.stringify(body)},function (res) {
                if (!current()) return;
                var result = res.data;
                if (!result || result.filingReady !== false) return failed();
                message.text([result.scope.registrationId, result.sourceWarning, result.scopeWarning, result.disclaimer].join(' · '));
                section('GSTR-1',result.gstr1); section('GSTR-3B',result.gstr3b);
                section(PosnicPro.i18n.t('lang_review_title','Review'),{issues:result.issues,gaps:result.gaps,excluded:result.excluded});
                if (result.annual) section(fiscalLabel,result.annual);
                var rec = result.gstr2b;
                if (rec) {
                    section('GSTR-2B',rec);
                    if (PosnicPro.userACL?.report?.write && rec.rows.length) {
                        var row = $('<select class="form-control my-2">').appendTo(output);
                        rec.rows.forEach(function (entry) {
                            $('<option>').val(entry.key).text(entry.status + ' · ' + entry.key).appendTo(row);
                        });
                        var choice = $('<select class="form-control mb-2">').appendTo(output);
                        $('<option>').val('').text(PosnicPro.i18n.t('lang_select','Select')).appendTo(choice);
                        result.choices.forEach(function (key) { $('<option>').val(key).text(key).appendTo(choice); });
                        var reason = $('<input class="form-control mb-2" maxlength="500">').attr('placeholder',PosnicPro.i18n.t('lang_stock_adjust_reason','Reason')).appendTo(output);
                        row.on('change',function () { choice.val(''); reason.val(''); });
                        $('<button class="btn btn-primary" type="button">').text(PosnicPro.i18n.t('lang_save_title','Save')).appendTo(output).on('click',function () {
                            if (current() && choice.val() && reason.val().trim()) load(false,{key:row.val(),choice:choice.val(),reason:reason.val(),batch:rec.batch});
                        });
                    }
                }
                function download() {
                    var url = URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}));
                    var link = document.createElement('a');
                    link.href = url; link.download = 'GST-review-' + body.month + '.json'; link.click();
                    setTimeout(function () { URL.revokeObjectURL(url); },1000);
                }
                save.prop('hidden',false).prop('disabled',false).on('click.gst',function () {
                    if (!current() || save.prop('disabled')) return;
                    if (body.statement == null) return download();
                    // Recheck the original statement on the same outlets. Never replay a review write.
                    save.prop('disabled',true);
                    function rejectDownload(xhr) {
                        if (!current()) return;
                        failed(xhr);
                        output.empty();
                        save.prop('hidden',true).off('click.gst');
                    }
                    PosnicPro.post({
                        url:endpoint, quietStatuses:[403,409,422],
                        data:JSON.stringify({month:body.month, yearly:false, statement:body.statement})
                    },function (response) {
                        if (!current()) return;
                        var fresh = response?.data?.gstr2b;
                        if (response?.data?.filingReady !== false || !rec?.batch || fresh?.batch !== rec.batch ||
                            !Array.isArray(rec.events) ||
                            JSON.stringify(fresh.events) !== JSON.stringify(rec.events)) {
                            return rejectDownload({status:409});
                        }
                        save.prop('disabled',false);
                        download();
                    },rejectDownload);
                });
            },failed);
        }
        month.add(file).add(outlets).off('change.gst').on('change.gst',clear);
        $('#gst-prepare').off('click.gst').on('click.gst',function () { load(false); });
        $('#gst-year').off('click.gst').on('click.gst',function () { load(true); });
    },
    _last: null,
    showDataTablePage: function () {
        PosnicPro.HideSideBarModal();
        $(".vertical-layout").removeClass("toggle-menu");
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-menu li a").removeClass("active");
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#taxsummaryreport_new').show();
        PosnicPro.taxsummaryreport.gstPapers();
        $('#v-pills-report-tab').addClass('active');
        $('#v-pills-report').addClass('show active');
        var to = new Date();
        var from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
        var fmt = PosnicPro.shiftWidget._fmtDate;
        $('#taxsummary_from').val(fmt(from));
        $('#taxsummary_to').val(fmt(to));
        PosnicPro.taxsummaryreport.run();
    },
    compliance: function (from, to) {
        var self = this;
        var token = self.runToken = {};
        var panel = $('#tax-pack').prop('hidden', true);
        var status = $('#tax-pack-status').text('Reading recorded invoices and payments…');
        var progress = $('#tax-pack-progress').empty();
        var tables = $('#tax-pack-tables').empty();
        var multiple = $('#header_branch_switcher').length && !$('#header_branch_switcher').prop('hidden');
        $('#tax-pack-outlets').prop('hidden',!multiple);
        var all = multiple && $('#tax-registration-wide').prop('checked');
        var url = 'sales/taxCompliance?from=' + encodeURIComponent(from) + '&through=' + encodeURIComponent(to) + (all ? '&outlets=registration' : '');
        $('#tax-registration-wide').off('change.tax').on('change.tax',function () { self.compliance(from,to); });
        var branch = PosnicPro.local.get('branch_id_set');
        function active() {
            if (token !== self.runToken) return false;
            var sameBranch = branch === PosnicPro.local.get('branch_id_set');
            if (sameBranch && PosnicPro.userACL?.report?.read) return true;
            self.runToken = null;
            panel.prop('hidden',true);
            tables.empty();
            progress.empty();
            status.text(sameBranch
                ? PosnicPro.i18n.t('lang_you_do_not_have_permission_for_that','You do not have permission for that.')
                : PosnicPro.i18n.t('lang_desktop_retry','Try again'));
            return false;
        }
        if (!active()) return;
        function failed() { if (active()) progress.text(PosnicPro.i18n.t('lang_desktop_retry','Try again')); }
        function table(title, rows, keys) {
            var section = $('<details class="mb-2">').appendTo(tables);
            $('<summary class="py-2 font-weight-bold">').text(title + ' (' + rows.length + ')').appendTo(section);
            if (!rows.length) return;
            var offset = 0;
            var search = $('<input type="search" class="form-control mb-2">').attr({'aria-label':'Search '+title, placeholder:PosnicPro.i18n.t('lang_search', 'Search ')+title}).appendTo(section);
            var wrap = $('<div class="table-responsive">').appendTo(section);
            var grid = $('<table class="table table-sm">').appendTo(wrap);
            var head = $('<tr>').appendTo($('<thead>').appendTo(grid));
            keys.forEach(function (key) { $('<th scope="col">').text(key).appendTo(head); });
            var body = $('<tbody>').appendTo(grid);
            var more = $('<button type="button" class="btn btn-link"><lang class="lang_tab_more">More</lang></button>').appendTo(section);
            function show() {
                if (!active()) return;
                var term = search.val().trim().toLowerCase();
                var matches = term ? rows.filter(function (r) { return keys.some(function (key) { return String(r[key] ?? '').toLowerCase().includes(term); }); }) : rows;
                matches.slice(offset,offset+50).forEach(function (r) {
                    var tr = $('<tr>').appendTo(body);
                    keys.forEach(function (key) { $('<td>').text(r[key] ?? 'Not recorded').appendTo(tr); });
                });
                offset += 50;
                more.prop('hidden',offset >= matches.length);
            }
            more.on('click',show);
            search.on('input',function () { offset=0; body.empty(); show(); });
            show();
        }
        function download(id, fingerprint) {
            if (!active()) return;
            var jobUrl = 'sales/taxCompliance?job=' + encodeURIComponent(id);
            PosnicPro.get(jobUrl, function (response) {
                if (!active()) return;
                var job = response.data;
                if (!job || job.fingerprint !== fingerprint || job.state === 'failed') return failed();
                if (job.state !== 'ready') {
                    progress.text('Preparing file… ' + (job.bytes || 0) + ' bytes');
                    setTimeout(function () { download(id, fingerprint); },1500);
                    return;
                }
                var data = [];
                function part(index) {
                    if (!active()) return;
                    if (index < job.parts) {
                        PosnicPro.get(jobUrl + '&part=' + index, function (r) {
                            if (!active()) return;
                            if (!r.data || r.data.part !== index) return failed();
                            data.push(Uint8Array.from(atob(r.data.data), function (c) { return c.charCodeAt(0); }));
                            part(index+1);
                        },failed);
                        return;
                    }
                    var blob = new Blob(data,{type: job.format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
                    if (blob.size !== job.bytes) return failed();
                    blob.arrayBuffer().then(function (buffer) { return crypto.subtle.digest('SHA-256',buffer); }).then(function (digest) {
                        var actual = Array.from(new Uint8Array(digest),function (v) { return v.toString(16).padStart(2,'0'); }).join('');
                        if (!active() || actual !== job.sha256) return failed();
                        var link = document.createElement('a');
                        link.href = URL.createObjectURL(blob);
                        link.download = 'tax-' + from + '-' + to + '.' + job.format;
                        link.click();
                        setTimeout(function () { URL.revokeObjectURL(link.href); },60000);
                        progress.text('File verified. SHA-256 ' + actual);
                    }).catch(failed);
                }
                part(0);
            },failed);
        }
        PosnicPro.get(url,function (response) {
            if (!active()) return;
            var r = response.data;
            if (!r || !r.scope) { status.text(PosnicPro.i18n.t('lang_could_not_load_the_summary','Could not load the summary.')); return; }
            status.text([r.scope.registrationId,r.scope.branchIds.length+' branch(es)',r.scope.currency,r.period.timezone,from+' – '+to,r.review,
                r.exceptions.length+' exceptions','Observed amounts only. Check offline sync and missing sources. No automatic credit or filing.'].join(' · '));
            panel.prop('hidden',false);
            table('Observed amounts',Object.keys(r.observedTotals).map(function (key) {
                return Object.assign({register:key},r.observedTotals[key]);
            }),['register','documents','net','tax','gross']);
            tables.children().first().prop('open',true);
            table('Source coverage',r.coverage,['source','complete','watermark']);
            table('Exceptions',r.exceptions,['source','sourceId','lineId','code','difference']);
            Object.keys(r.registers).forEach(function (key) {
                table(key,r.registers[key],['documentDate','number','party','type','net','tax','gross','sourceId','originalSourceId']);
            });
            table('Tax heads and adjustments',r.breakdown,['register','type','documents','gross','discount','roundOff','net','tax','igst','cgst','sgst','cess']);
            table('HSN and supply classification',r.hsn,['register','classification','nature','hsn','unit','uqc','rate','quantity','net','tax']);
            table('Reconciliation',r.reconciliation,['register','sourceId','gross','explained','difference']);
            table('Cash Book movements',r.movements,['documentDate','type','category','recipient','gross','linked','sourceId']);
            table('Excluded',r.excluded,['source','sourceId','reason']);
            $('#tax-pack-review').off('click').prop('hidden',!PosnicPro.userACL?.report?.write).on('click',function () {
                if (!active()) return;
                if (!PosnicPro.userACL?.report?.write) {
                    $(this).prop('hidden',true);
                    progress.text(PosnicPro.i18n.t('lang_you_do_not_have_permission_for_that','You do not have permission for that.'));
                    return;
                }
                PosnicPro.post({url:url,data:JSON.stringify({action:'review',fingerprint:r.fingerprint})},function (res) {
                    if (active()) progress.text('Review recorded · '+res.data.review);
                },failed);
            });
            $('[data-tax-pack]').off('click').on('click',function () {
                if (!active()) return;
                var format = $(this).attr('data-tax-pack');
                progress.text('Checking source revisions…');
                PosnicPro.post({url:url,data:JSON.stringify({format:format,fingerprint:r.fingerprint})},function (res) {
                    if (!res.data?.id) return failed();
                    download(res.data.id,r.fingerprint);
                },failed);
            });
        },function () { if (active()) status.text(PosnicPro.i18n.t('lang_could_not_load_the_summary','Could not load the summary.')); });
    },
    run: function () {
        var from = $('#taxsummary_from').val();
        var to = $('#taxsummary_to').val();
        PosnicPro.taxsummaryreport.compliance(from, to);
        $('#taxsummary_body').html('<tr><td colspan="6" class="text-center text-muted"><lang class="lang_loading">Loading&hellip;</lang></td></tr>');
        $('#taxsummary_foot').html('');
        var url = 'sales/taxSummaryReportTable?starting_date=' + encodeURIComponent(from)
            + '&ending_date=' + encodeURIComponent(to);
        PosnicPro.get(url, function (response) {
            var d = response && response.data;
            PosnicPro.taxsummaryreport._last = d;
            var rows = (d && d.list) || [];
            var cur = PosnicPro.local.get('currencySign') || '';
            /* The GST position renders even for a range with no sales - a
               period of pure purchasing still builds credit. */
            // The legacy card treated all recorded purchase tax as eligible credit.
            $('#taxsummary_gst_card').hide();
            if (!rows.length) {
                $('#taxsummary_body').html('<tr><td colspan="6" class="text-center text-muted"><lang class="lang_no_sales_in_this_range">No sales in this range.</lang></td></tr>');
                return;
            }
            var esc = function (s) {
                return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
                    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
                });
            };
            var html = '';
            rows.forEach(function (r) {
                html += '<tr>'
                    + '<td>' + (r.rate ? r.rate + '%' : '<span class="text-muted">0% / untaxed</span>') + '</td>'
                    + '<td>' + (esc(r.tax_name) || '&mdash;') + '</td>'
                    + '<td class="text-right">' + cur + '&nbsp;' + r.net.toFixed(2) + '</td>'
                    + '<td class="text-right">' + cur + '&nbsp;' + r.tax.toFixed(2) + '</td>'
                    + '<td class="text-right">' + cur + '&nbsp;' + r.gross.toFixed(2) + '</td>'
                    + '<td class="text-right">' + r.lines + '</td>'
                    + '</tr>';
            });
            $('#taxsummary_body').html(html);
            var t = d.totals || {};
            $('#taxsummary_foot').html('<tr class="font-weight-bold">'
                + '<td colspan="2"><lang class="lang_total_title">Total</lang></td>'
                + '<td class="text-right">' + cur + '&nbsp;' + (t.net || 0).toFixed(2) + '</td>'
                + '<td class="text-right">' + cur + '&nbsp;' + (t.tax || 0).toFixed(2) + '</td>'
                + '<td class="text-right">' + cur + '&nbsp;' + (t.gross || 0).toFixed(2) + '</td>'
                + '<td></td></tr>');
        }, function () {
            $('#taxsummary_body').html('<tr><td colspan="6" class="text-center text-danger"><lang class="lang_could_not_load_the_summary">Could not load the summary.</lang></td></tr>');
        });
    },
    /*
     * The GST position (owner: "we need to know how we already paid tax
     * while purchase... exactly how much need to pay"). Output minus input
     * credit, the way GSTR-3B owes it; a credit surplus carries forward
     * rather than going negative.
     */
    renderGst: function (d, cur) {
        var gst = d && d.gst;
        var p = (d && d.purchases) || { list: [], totals: {} };
        if (!gst) { $('#taxsummary_gst_card').hide(); return; }
        var money = function (v) { return cur + '&nbsp;' + (Number(v) || 0).toFixed(2); };
        var cell = function (label, value, tone) {
            return '<div class="col-md-3 col-6 mb-2">'
                + '<div style="font-size:12px;color:#69758c;">' + label + '</div>'
                + '<div style="font-size:18px;font-weight:700;' + (tone ? 'color:' + tone + ';' : '') + '">' + money(value) + '</div>'
                + '</div>';
        };
        $('#taxsummary_gst').html(
            cell('Output tax (sales)', gst.output_tax)
            + cell('Input tax credit (purchases)', gst.input_tax_credit)
            + cell('Net payable', gst.net_payable, '#d33a2c')
            + (Number(gst.credit_carry_forward) > 0
                ? cell('Credit carried forward', gst.credit_carry_forward, '#1a7f37')
                : '')
        );
        var rows = p.list || [];
        if (!rows.length) {
            $('#taxsummary_purchase_body').html('<tr><td colspan="5" class="text-center text-muted"><lang class="lang_no_purchases_in_this_range">No purchases in this range.</lang></td></tr>');
            $('#taxsummary_purchase_foot').html('');
        } else {
            var html = '';
            rows.forEach(function (r) {
                html += '<tr>'
                    + '<td>' + (r.rate ? r.rate + '%' : '<span class="text-muted">0% / untaxed</span>') + '</td>'
                    + '<td class="text-right">' + money(r.net) + '</td>'
                    + '<td class="text-right">' + money(r.tax) + '</td>'
                    + '<td class="text-right">' + money(r.gross) + '</td>'
                    + '<td class="text-right">' + (r.lines || 0) + '</td>'
                    + '</tr>';
            });
            $('#taxsummary_purchase_body').html(html);
            var t = p.totals || {};
            $('#taxsummary_purchase_foot').html('<tr class="font-weight-bold">'
                + '<td><lang class="lang_total_title">Total</lang></td>'
                + '<td class="text-right">' + money(t.net) + '</td>'
                + '<td class="text-right">' + money(t.tax) + '</td>'
                + '<td class="text-right">' + money(t.gross) + '</td>'
                + '<td></td></tr>');
        }
        $('#taxsummary_gst_card').show();
    },
    exportCsv: function () {
        var d = PosnicPro.taxsummaryreport._last;
        var rows = (d && d.list) || [];
        if (!rows.length) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_run_the_report_first_there_is_nothing_to_e', 'Run the report first - there is nothing to export.'));
            return;
        }
        var out = rows.map(function (r) {
            return { rate: r.rate, tax_name: r.tax_name, net: r.net, tax: r.tax, gross: r.gross, lines: r.lines };
        });
        PosnicPro.JSONToCSVConvertor(out, 'tax-summary_' + $('#taxsummary_from').val() + '_' + $('#taxsummary_to').val(), true);
    }
};

/* Roster week view (#/roster) - the page a staff member opens from the clock
 * button to see who works when. Read-only: planning lives under
 * Manage > Workforce. The route table dispatches {module} -> PosnicPro.roster. */
PosnicPro.roster = {
    _monday: null,
    showDataTablePage: function () {
        if (!PosnicPro.shiftWidget.enabled()
            || !PosnicPro.shiftWidget._setting('staff_roster_enable', true)) {
            hasher.setHash('dashboard');
            return;
        }
        PosnicPro.HideSideBarModal();
        $(".vertical-layout").removeClass("toggle-menu");
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-menu li a").removeClass("active");
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#roster_new').show();
        PosnicPro.roster.thisWeek();
    },
    thisWeek: function () {
        var now = new Date();
        PosnicPro.roster._monday = new Date(now.getTime() - ((now.getDay() + 6) % 7) * 86400000);
        PosnicPro.roster.load();
    },
    shiftWeek: function (delta) {
        var m = PosnicPro.roster._monday || new Date();
        PosnicPro.roster._monday = new Date(m.getTime() + delta * 7 * 86400000);
        PosnicPro.roster.load();
    },
    load: function () {
        var fmt = PosnicPro.shiftWidget._fmtDate;
        var monday = PosnicPro.roster._monday;
        var sunday = new Date(monday.getTime() + 6 * 86400000);
        var label = function (d) {
            return d.getDate() + ' ' + d.toLocaleString(undefined, { month: 'short' });
        };
        $('#roster_week_label').text(label(monday) + ' – ' + label(sunday));
        $('#roster_view_body').html('<div class="text-center text-muted p-4"><lang class="lang_loading">Loading&hellip;</lang></div>');
        var url = 'shifts/schedule?from=' + encodeURIComponent(fmt(monday)) + '&to=' + encodeURIComponent(fmt(sunday));
        PosnicPro.get(url, function (res) {
            if (monday !== PosnicPro.roster._monday) return;
            var entries = (res && res.data) || [];
            function render() {
                var q = String($('#roster-staff-query').val() || '').trim().toLowerCase();
                PosnicPro.roster._render(entries.filter(function (e) {
                    return !q || [e.user_name,e.user_id].some(function (v) { return String(v || '').toLowerCase().includes(q); });
                }));
            }
            $('#roster-staff-query').off('input.staffFilter').on('input.staffFilter',render);
            render();
        }, function () {
            $('#roster_view_body').html('<div class="text-center text-danger p-4"><lang class="lang_could_not_load_the_roster">Could not load the roster.</lang></div>');
        });
    },
    _render: function (entries) {
        var esc = function (s) {
            return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
            });
        };
        var fmt = PosnicPro.shiftWidget._fmtDate;
        var monday = PosnicPro.roster._monday;
        var today = fmt(new Date());
        var byDate = {};
        entries.forEach(function (e) {
            (byDate[e.date] = byDate[e.date] || []).push(e);
        });
        var html = '';
        for (var i = 0; i < 7; i++) {
            var d = new Date(monday.getTime() + i * 86400000);
            var key = fmt(d);
            var day = byDate[key] || [];
            var isToday = key === today;
            html += '<div class="mb-3' + (isToday ? ' p-2 rounded" style="background:rgba(0,123,255,.06);' : '"') + '">'
                + '<h6 class="mb-1">' + d.toLocaleString(undefined, { weekday: 'long' })
                + ' <small class="text-muted">' + d.getDate() + ' ' + d.toLocaleString(undefined, { month: 'short' }) + '</small>'
                + (isToday ? ' <span class="badge badge-primary"><lang class="lang_this_day">Today</lang></span>' : '') + '</h6>';
            if (!day.length) {
                html += '<small class="text-muted"><lang class="lang_no_one_planned">No one planned.</lang></small>';
            } else {
                day.sort(function (a, b) { return String(a.start).localeCompare(String(b.start)); });
                day.forEach(function (e) {
                    html += '<div class="d-flex align-items-center" style="gap:8px; padding:2px 0;">'
                        + '<span style="min-width:110px;">' + esc(e.start) + ' – ' + esc(e.end) + '</span>'
                        + '<span>' + esc(e.user_name || '—') + '</span>'
                        + '</div>';
                });
            }
            html += '</div>';
        }
        $('#roster_view_body').html(html);
    }
};

/* Workforce pane under Manage (#/settings/workforce) - the module's
 * management roof: an on-shift-now board on General, roster PLANNING on
 * Roster (the old modal's markup lives in the pane now, ids unchanged, so
 * shiftWidget.runRoster/addRosterEntry/deleteRosterEntry work as before). */
PosnicPro.workforce = {
    load: function () {
        // Roster planning follows its sub-switch; the pane itself follows
        // the module (the Manage entry is gated the same way).
        $('#wf_roster_subtab').toggle(PosnicPro.shiftWidget._setting('staff_roster_enable', true));
        PosnicPro.workforce.loadOnShift();
    },
    loadOnShift: function () {
        var today = PosnicPro.shiftWidget._fmtDate(new Date());
        $('#wf_onshift_body').html('<tr><td colspan="2" class="text-center text-muted"><lang class="lang_loading">Loading&hellip;</lang></td></tr>');
        PosnicPro.get('shifts/report?from=' + today + '&to=' + today, function (response) {
            var rows = ((response && response.data && response.data.rows) || [])
                .filter(function (r) { return r.open_shifts; });
            if (!rows.length) {
                $('#wf_onshift_body').html('<tr><td colspan="2" class="text-center text-muted"><lang class="lang_no_one_is_clocked_in_right_now">No one is clocked in right now.</lang></td></tr>');
                return;
            }
            var esc = function (s) {
                return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
                    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
                });
            };
            var html = '';
            rows.forEach(function (r) {
                html += '<tr><td>' + esc(r.user_name || '—')
                    + ' <span class="badge badge-success">on shift</span></td>'
                    + '<td class="text-right">' + (Number(r.worked_hours) || 0).toFixed(2) + '</td></tr>';
            });
            $('#wf_onshift_body').html(html);
        }, function () {
            $('#wf_onshift_body').html('<tr><td colspan="2" class="text-center text-danger"><lang class="lang_could_not_load_shifts">Could not load shifts.</lang></td></tr>');
        });
    },
    openRosterTab: function () {
        var now = new Date();
        var monday = new Date(now.getTime() - ((now.getDay() + 6) % 7) * 86400000);
        var sunday = new Date(monday.getTime() + 6 * 86400000);
        $('#roster_from').val(PosnicPro.shiftWidget._fmtDate(monday));
        $('#roster_to').val(PosnicPro.shiftWidget._fmtDate(sunday));
        $('#roster_date').val(PosnicPro.shiftWidget._fmtDate(now));
        PosnicPro.shiftWidget._loadRosterUsers();
        PosnicPro.shiftWidget.runRoster();
    }
};

// Report group navigator rides every route change. Injected IMMEDIATELY
// after the route lands so the strip is part of the page's single entry
// motion - a late strip shoved the layout and read as a second splash.
// One short retry covers show functions that finish a beat later.
$(function () {
    if (window.hasher && hasher.changed) {
        var paint = function () { PosnicPro.injectReportGroupTabs(); };
        hasher.changed.add(paint);
        hasher.initialized.add(paint);
        paint();
    }
});

/* Catalogue translations are shop data, separate from application language packs. */
PosnicPro.itemName = function (item, language, bilingual) {
    return window.PosnicItemText.name(item, language === undefined ? PosnicPro.i18n.code() : language, bilingual);
};
PosnicPro.printItemName = function (item, kind) {
    var policy = PosnicPro.printSettings ? PosnicPro.printSettings.get('itemLanguages') : {};
    return PosnicPro.itemName(item, policy[kind || 'receipt'] || '', kind !== 'kot' && policy.bilingual === true);
};


// Shared compact serving-period selector. Read fresh branch settings on every page visit.
PosnicPro.mountServingPeriodFilter = function (options) {
    var host = $(options.host), select = $(options.select), hint = $(options.hint);
    var branches = Array.isArray(options.branch) ? options.branch.filter(Boolean) : String(options.branch || '').split(',').filter(Boolean);
    var request = (host.data('periodRequest') || 0) + 1;
    host.data('periodRequest', request);
    var branch = branches.length === 1 ? String(branches[0]) : '';
    var previous = host.data('periodBranch') === branch ? select.val() || '' : '';
    host.data('periodBranch', branch);
    select.empty().append($('<option>').val('').text(PosnicPro.i18n.t('lang_all_day', 'All day'))).prop('disabled', true);
    host.css('display', 'flex');
    select.off('change.servingPeriod').on('change.servingPeriod', function () { options.change(select.val() || ''); });
    if (!branch) {
        hint.text(PosnicPro.i18n.t('lang_choose_one_branch_for_period', 'Choose one branch to filter by serving period.'));
        if (options.ready) options.ready('');
        return;
    }
    hint.text(PosnicPro.i18n.t('lang_loading_serving_periods', 'Loading serving periods…'));
    var fail = function () {
        if (host.data('periodRequest') !== request) return;
        hint.text(PosnicPro.i18n.t('lang_period_load_failed', 'Could not load serving periods. Reopen this page to retry.'));
        if (options.ready) options.ready('');
    };
    PosnicPro.get({ url: 'sales/servingPeriods', data: { branch: branch } }, function (r) {
        if (host.data('periodRequest') !== request) return;
        if (!r || r.type !== 'success') { fail(); return; }
        var data = r.data || {}, periods = data.serving_periods || [];
        host.css('display', data.restaurant_enabled ? 'flex' : 'none');
        periods.forEach(function (p) { select.append($('<option>').val(p.id).text(p.name).prop('disabled', !p.hours)); });
        if (options.custom) select.append($('<option>').val('__custom').text(PosnicPro.i18n.t('lang_custom_time', 'Custom time')));
        select.val(data.restaurant_enabled && previous && (previous === '__custom' || periods.some(function (p) { return p.id === previous && p.hours; })) ? previous : '');
        select.prop('disabled', !data.restaurant_enabled);
        hint.text(periods.length ? '' : PosnicPro.i18n.t('lang_set_serving_periods', 'Set breakfast, lunch and dinner in Restaurant > Menu.'));
        if (options.ready) options.ready(select.val() || '');
    }, fail);
};

PosnicPro.itemStockPreference = {
 load: function (selector, done) {
  PosnicPro.get({url:'items/stockPreference'}, function (r) {
   if (r.type === 'success') { $(selector).val(r.data.preference || ''); if (done) done(r.data.preference); }
  });
 },
 save: function (value, done, fail) {
  PosnicPro.put({url:'items/stockPreference', data:JSON.stringify({preference:value})}, function (r) {
   if (r.type === 'success') { if (done) done(); }
   else { PosnicPro.alert('error', r.message || PosnicPro.i18n.t('lang_stock_preference_could_not_be_saved', 'Stock preference could not be saved.')); if (fail) fail(); }
  }, function () { PosnicPro.alert('error', PosnicPro.i18n.t('lang_stock_preference_could_not_be_saved', 'Stock preference could not be saved.')); if (fail) fail(); });
 }
};

// Select existing numbers once on entry, including dynamically opened dialogs.
(function installNumericFocusSelection() {
    var pointerEntry = null;
    function editableNumber(field) {
        return field && field.tagName === 'INPUT' && !field.disabled && !field.readOnly &&
            (field.type === 'number' || (field.type === 'text' &&
                field.matches('[inputmode="decimal"], [inputmode="numeric"], .allow_decimal, .allow_only_numbers')));
    }
    document.addEventListener('pointerdown', function (event) {
        var field = event.target;
        pointerEntry = event.button === 0 && editableNumber(field) && document.activeElement !== field
            ? { field: field, value: field.value } : null;
    }, true);
    document.addEventListener('focusin', function (event) {
        if (editableNumber(event.target)) event.target.select();
    });
    // The first pointer click can collapse the selection made by focusin.
    // Do not interfere with later caret clicks, typing, dragging or number spinners.
    document.addEventListener('click', function (event) {
        var entry = pointerEntry;
        pointerEntry = null;
        if (entry && event.target === entry.field && document.activeElement === entry.field &&
            editableNumber(entry.field) && entry.field.value === entry.value) entry.field.select();
    });
    ['input', 'keydown', 'pointercancel'].forEach(function (name) {
        document.addEventListener(name, function () { pointerEntry = null; }, true);
    });
    document.addEventListener('focusout', function (event) {
        if (pointerEntry && event.target === pointerEntry.field) pointerEntry = null;
    }, true);
    document.addEventListener('pointermove', function (event) {
        if (event.buttons) pointerEntry = null;
    }, true);
})();

// Immediate acknowledgement of a press, independent of later server success.
(function installPressFeedback() {
    var effects = new WeakMap();
    function show(event) {
        if (event.type === 'pointerdown' && event.button !== 0) return;
        if (event.type === 'keydown' && (event.repeat || !['Enter', ' '].includes(event.key))) return;
        var control = event.target.closest && event.target.closest('button, a[href], [role="button"], [role="menuitem"], input[type="button"], input[type="submit"]');
        if (!control || control.disabled || control.closest('[aria-disabled="true"], [inert]') ||
            event.target.closest('input:not([type="button"]):not([type="submit"]), textarea, select, [contenteditable="true"]')) return;
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !control.animate) return;
        var previous = effects.get(control);
        if (previous) previous.cancel();
        effects.set(control, control.animate([
            { boxShadow: 'inset 0 0 0 2px rgba(164,193,231,.65), 0 0 0 0 rgba(164,193,231,.3)' },
            { boxShadow: 'inset 0 0 0 1px rgba(164,193,231,.15), 0 0 0 5px rgba(164,193,231,0)' }
        ], { duration: 320, easing: 'ease-out' }));
    }
    document.addEventListener('pointerdown', show, true);
    document.addEventListener('keydown', show, true);
})();

// Filing reports show official totals even while an operator locates a detail row.
$(document).on('input', '[data-filing-find] input', function () {
    var bar = $(this).closest('[data-filing-find]'), root = bar.closest('.page_loader');
    var query = this.value.trim().toLowerCase();
    root.find('.filing-match').removeClass('filing-match');
    var rows = query ? root.find('tbody tr:visible').filter(function () {
        return this.textContent.toLowerCase().includes(query);
    }) : $();
    bar.data('matches',rows).data('position',-1);
    bar.find('[role=status]').text(query ? rows.length + ' matches in this section' : '');
    rows.addClass('filing-match');
}).on('click','[data-next-match]',function () {
    var bar = $(this).closest('[data-filing-find]'), input = bar.find('input'), previous = bar.data('position');
    input.trigger('input');
    var rows = bar.data('matches');
    if (!rows?.length) return;
    var index = ((previous ?? -1) + 1) % rows.length;
    bar.data('position',index).find('[role=status]').text((index+1) + ' of ' + rows.length);
    rows[index].scrollIntoView({block:'center'});
});

// Use the same outlet tenders and labels in Core Settings and at the till.
PosnicPro.quickSaleMethods = function (select, config, parent) {
    if (select.data('select2')) select.select2('destroy');
    const t = (key, fallback) => PosnicPro.i18n.t(key, fallback);
    const labels = { Cash: t('lang_cash_title', 'Cash'), Card: t('lang_card', 'Card'), Upi: t('lang_upi', 'UPI') };
    select.empty();
    if (!config.methods.includes(config.method)) {
        select.append(new Option(t('lang_select_payment_methods', 'Select payment methods'), ''));
    }
    config.methods.forEach(name => select.append(new Option(Object.hasOwn(labels, name) ? labels[name] : name, name)));
    select.val(config.methods.includes(config.method) ? config.method : '').prop('disabled', !config.methods.length);
    select.select2({ width: '100%', dropdownParent: parent, minimumResultsForSearch: 0 });
};
