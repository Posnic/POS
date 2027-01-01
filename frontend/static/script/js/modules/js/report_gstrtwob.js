PosnicPro.gstrTwob = {
    showDataTablePage: function () {
        $(".vertical-layout").removeClass("toggle-menu");
        $(".vertical-menu li a").removeClass("active");
        $('.dropdown-item').removeClass('active');
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#gstr_twob').show();
        $('#v-pills-report-tab,#gstrtwob_report_page').addClass('active');
        $('#v-pills-report').addClass('show active');
        var timeZone = PosnicPro.timeZone();
        var dateTime = new Date();
        var currentDateTimeCentralTimeZone = new Date(dateTime.toLocaleString('en-US', {timeZone: timeZone}));

        $('#gstr_twob input[id^="gst_form_"]').datepicker({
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
        $("#gst_form_twob_daterange_one,#gst_form_twob_daterange_twob").val(date_string);

        //call get receiving details
        PosnicPro.gstrTwob.gsttworeportTable();

    },
    gsttworeportTable: function () {
        var gstn_number = PosnicPro.local.get('branchgstin') || '';
        $('#gstr_twob .company_gstin').text(gstn_number);
        PosnicPro.purchaseRegister('twob', 'twob', gstn_number);
    },
    gstrJson: function () {
        PosnicPro.downloadPurchaseRegister('twob');
    }
};
