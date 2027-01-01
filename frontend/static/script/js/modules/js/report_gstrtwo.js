// Both legacy routes read the local register. Only imported statements can establish GSTR-2B status.
PosnicPro.purchaseRegister = function (name, showRegistration) {
    var page = $('#gstr_' + name);
    var fields = page.find('input[id^="gst_form_"]');
    var body = page.find('tbody');
    var button = page.find('button[onclick*="gstrJson"]');
    var message = page.find('[data-register-status]');
    var token = {};
    function clear() {
        page.removeData('register').removeData('request');
        page.find('.loadingSpinner').remove();
        page.find('.period').empty();
        showRegistration('—');
        button.prop('disabled', true);
        body.empty();
        message.empty();
    }
    fields.off('.purchaseRegister').on('input.purchaseRegister change.purchaseRegister', clear);
    clear();
    var first = page.find('#gst_form_' + name + '_daterange_one').val();
    var last = page.find('#gst_form_' + name + '_daterange_' + name).val();
    var start = moment(first, 'MMMM-YYYY', 'en', true);
    var finish = moment(last, 'MMMM-YYYY', 'en', true).endOf('month');
    if (!start.isValid() || !finish.isValid() || start.isAfter(finish)) {
        message.text(PosnicPro.i18n.t('lang_select_a_valid_date_range', 'Select a valid date range'));
        return;
    }
    var range = {starting_date: start.format('MM/1/YYYY'), ending_date: finish.format('MM/DD/YYYY')};
    page.data('request', token);
    page.find('.card-body').append('<div class="loadingSpinner"></div>');
    function failed() {
        if (page.data('request') !== token) return;
        clear();
        message.text(PosnicPro.i18n.t('lang_could_not_load_the_report', 'Could not load the report.'));
    }
    PosnicPro.get({url: 'receivings/gstTwoReportTable', data: range}, function (response) {
        if (page.data('request') !== token) return;
        if (!response || response.type !== 'success' || !response.data || !Array.isArray(response.data.sales_data)) {
            failed();
            return;
        }
        page.find('.loadingSpinner').remove();
        page.find('.period').text(first + ' – ' + last);
        var gstn_number = response.data.branch_gstin_number || '';
        showRegistration(gstn_number || '—');
        var keys = ['item_receiving_id', 'supplier_invoice_number', 'item_date', 'item_supplier_gst_number',
            'supplier_gst_type', 'item_tax', 'item_subtotal', 'item_igst_tax', 'item_cgst_tax', 'item_sgst_tax', 'item_total'];
        var purchases = response.data.sales_data.map(function (row) {
            var tr = $('<tr>');
            var values = {};
            keys.forEach(function (key, i) {
                var value = row[key];
                values[key] = value == null ? null : value;
                var cell = $('<td>').appendTo(tr);
                if (i >= 5) cell.addClass('text-right');
                if (value == null || value === '') cell.text('—');
                else if (i >= 6 && isFinite(Number(value))) cell.text(Number(value).toFixed(2));
                else cell.text(String(value));
            });
            body.append(tr);
            return values;
        });
        if (!purchases.length) message.text(PosnicPro.i18n.t('lang_no_purchases_in_this_period', 'No purchases in this period.'));
        page.data('register', {source: 'POSNIC purchase register', gstin: gstn_number, period: range, purchases: purchases});
        button.prop('disabled', false);
    }, failed);
};

PosnicPro.downloadPurchaseRegister = function (name) {
    var register = $('#gstr_' + name).data('register');
    if (!register) return;
    var link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(register)], {type: 'application/json'}));
    link.download = 'purchase-register-' + register.period.ending_date.replace(/\//g, '-') + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
};

PosnicPro.gstrTwo = {
    showDataTablePage: function () {
        $(".vertical-layout").removeClass("toggle-menu");
        $(".vertical-menu li a").removeClass("active");
        $('.dropdown-item').removeClass('active');
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#gstr_two').show();
        $('#v-pills-report-tab,#gstrtwo_report_page').addClass('active');
        $('#v-pills-report').addClass('show active');
        var timeZone = PosnicPro.timeZone();
        var dateTime = new Date();
        var currentDateTimeCentralTimeZone = new Date(dateTime.toLocaleString('en-US', {timeZone: timeZone}));

        $('#gstr_two input[id^="gst_form_"]').datepicker({
            language: 'en',
            dateFormat: 'MM-yyyy',
            autoClose: true,
            minView: 'months',
            view: 'months',
            // Calendar selection sets the input value without firing a native change.
            onSelect: function (formatted, date, picker) {
                picker.$el.trigger('change.purchaseRegister');
            }
        });
        var date_string = moment(currentDateTimeCentralTimeZone).locale("en").format("MMMM-YYYY");
        $("#gst_form_two_daterange_one,#gst_form_two_daterange_two").val(date_string);

        //call get receiving details
        PosnicPro.gstrTwo.gsttworeportTable();

    },
    gsttworeportTable: function () {
        PosnicPro.purchaseRegister('two', function (gstn_number) {
            $('#gstr_two .company_gstin').text(gstn_number);
        });
    },
    gstrJson: function () {
        PosnicPro.downloadPurchaseRegister('two');
    }
};
