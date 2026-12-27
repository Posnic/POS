PosnicPro.kothistory = {
    refreshVisible: function () {
        const bar = $('#kothistory_table_filter_buttons');
        if (!bar.length) return;
        const picker = bar.find('select');
        if (picker.data('select2')?.isOpen()) {
            // Give Enter or Escape priority over a background sales update.
            const version = this.requestVersion;
            picker.off('select2:close.history').one('select2:close.history', () => {
                setTimeout(() => {
                    if (this.requestVersion === version && location.hash === '#/kothistory') this.refreshVisible();
                },0);
            });
            return;
        }
        if (picker.prop('disabled')) return;
        this.kothistoryTable(bar.data('page'));
    },
    kothistoryTable: function (requestedPage) {
        const history = PosnicPro.kothistory;
        const scope = () => JSON.stringify([PosnicPro.local.get('userid'), PosnicPro.local.get('branch_id_set')]);
        const owner = scope();
        const storageKey = 'kothistory_table_filter:' + owner;
        const legacy = localStorage.getItem('kothistory_table_filter');
        const saved = localStorage.getItem(storageKey);
        const tables = PosnicPro.local.get('table_options') === 'enable';
        const selected = tables && saved || '';
        const version = history.requestVersion = (history.requestVersion || 0) + 1;
        const current = () => history.requestVersion === version && owner === scope();
        const loader = $('.loader-table-kothistory');
        loader.find('.loadingSpinner').remove();
        $('<div class="loadingSpinner"></div>').appendTo(loader);
        PosnicPro.appendViewDataTableBody('kothistory');
        var table = $('#view_kothistory');
        var existingFilters = table.data('filters');
        var filterObj = {};
        if (existingFilters) {
            try {
                filterObj = (typeof existingFilters === 'string') ? JSON.parse(existingFilters) : existingFilters;
            } catch (e) {
                filterObj = {};
            }
        }
        filterObj.sale_process = 'KOT';
        var kotFilters = JSON.stringify(filterObj);

        const limit = 50;
        const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
        const controls = history.controls(owner).data('page',page);
        controls.find('[data-table-choice]').toggle(tables);
        const status = controls.find('[role=status]');
        const picker = controls.find('select');
        const prev = controls.find('[data-page=previous]');
        const next = controls.find('[data-page=next]');
        const retry = controls.find('[data-page=retry]');
        // A saved table may have no remaining tickets. Keep a way back to
        // all tables even during refresh or if loading that table fails.
        const clear = controls.find('[data-clear-table]');
        controls.find('[data-page],select').prop('disabled', true);
        clear.prop('hidden', !selected).off('click.kot').on('click.kot', () => {
            if (!selected || !current() || localStorage.getItem(storageKey) !== selected) return;
            localStorage.setItem(storageKey, '');
            controls.attr('tabindex','-1').trigger('focus');
            history.kothistoryTable(1);
        });
        if (picker.val() !== selected) {
            const caption = selected || PosnicPro.i18n.t('lang_report_all','All');
            picker.empty().append(new Option(caption,selected,true,true)).trigger('change.select2');
        }
        retry.prop('hidden', true);
        status.text(PosnicPro.i18n.t('lang_loading_3', 'Loading…'));
        table.children('tbody').empty();
        $('.kothistory_norecord,#kothistory_img_hide').hide();
        function failed() {
            if (!current()) return;
            loader.find('.loadingSpinner').remove();
            status.text(PosnicPro.i18n.t('lang_refresh_failed_try_again', 'Refresh failed. Try again.'));
            retry.prop({hidden:false,disabled:false}).off('click').on('click', () => history.kothistoryTable(page));
        }
        PosnicPro.get({url:'sales', timeout:15000, data:{
            page, limit, filters:kotFilters, branch:PosnicPro.local.get('branch_id_set'),
            ...(tables ? {kot_tables:'true'} : {}), ...(selected ? {table_number:selected} : {})
        }}, function (response) {
            if (!current()) return;
            if (response.type !== 'success' || !Array.isArray(response.data?.list) || (tables && !Array.isArray(response.data.kitchenTables))) return failed();
            const { kitchenTables = [], total } = response.data;
            if (tables && saved === null) {
                // Migrate only a table visible to this operator in this outlet.
                const allowed = legacy && legacy !== 'all' && kitchenTables.includes(legacy);
                localStorage.setItem(storageKey,allowed ? legacy : '');
                if (allowed) return history.kothistoryTable(1);
            }
            if (page > 1 && !response.data.list.length) {
                return history.kothistoryTable(Math.max(1,Math.min(page-1,Math.ceil(total/limit))));
            }
            picker.empty().append(new Option(PosnicPro.i18n.t('lang_report_all','All'),''));
            if (selected && !kitchenTables.includes(selected)) kitchenTables.push(selected);
            const collator = new Intl.Collator(document.documentElement.lang || undefined,{numeric:true});
            for (const name of kitchenTables.sort(collator.compare)) picker.append(new Option(name,name));
            picker.val(selected).prop('disabled',false).trigger('change.select2');
            if (document.activeElement === controls[0]) {
                controls.find('.select2-selection').trigger('focus');
            }
            picker.off('change.kot').on('change.kot',function(){
                if (!current()) return;
                localStorage.setItem(storageKey,this.value);
                history.kothistoryTable(1);
            });
            const number = new Intl.NumberFormat(document.documentElement.lang || undefined);
            const start = (page-1)*limit;
            const paged = total > limit;
            prev.add(next).prop('hidden',!paged);
            status.text(paged ? number.format(start+1)+'–'+number.format(start+response.data.list.length)+' / '+number.format(total) : '');
            prev.prop('disabled',page===1).off('click').on('click',()=>history.kothistoryTable(page-1));
            next.prop('disabled',start+response.data.list.length>=total).off('click').on('click',()=>history.kothistoryTable(page+1));
            table.data('total', response.data.total);
            table.children('tbody').text('');
            $('#view_kothistory_total').text(response.data.total);
            var rowTotal = response.data.total;
            if (rowTotal === 0) {
                let dateRange = $('#view_kothistory_daterange span span[data-toggle="tooltip"]').attr('data-original-title');
                PosnicPro.renderNoRecords('.kothistory_norecord', PosnicPro.i18n.t('lang_no_records','No Records') + (dateRange ? ' · ' + dateRange : ''));
                $('#kothistory_img_hide,.kothistory_norecord').show();
                $('.kothistory_header').hide();
            } else {
                $('.kothistory_norecord').empty();
                $('#kothistory_img_hide,.kothistory_norecord').hide();
                $('.kothistory_header').show();
            }

            for (var i = 0; i < response.data.list.length; i++) {
                var row = response.data.list[i];
                let table_number = row.table_number ?? '';
                let dine_type = row.dine_type || '';
                let person_count = (typeof row.person_count !== 'undefined' && row.person_count !== null) ? row.person_count : '';
                var row_no = start + i + 1;

                var toolbarOptionsId = 'kothistory-onclick-toolbar-options_' + i;
                var toolbarButtonId = 'kothistory-onclick-toolbar_' + i;

                var action =
                    '<div id="' + toolbarOptionsId + '" class="hidden">' +
                    '  <a href="javascript:void(0);" class="point-cursor mobile_tooltip" data-toggle="tooltip" title="View" data-t-title="lang_view" onclick="PosnicPro.kothistory.view(\'' + row._id + '\')"><i class="feather icon-eye"></i></a>' +
                    '  <a href="javascript:void(0);" class="point-cursor mobile_tooltip" data-toggle="tooltip" title="Edit KOT" data-t-title="lang_edit_kot" onclick="PosnicPro.kothistory.edit(\'' + row._id + '\')"><i class="feather icon-edit-1"></i></a>' +
                    '  <a href="javascript:void(0);" class="point-cursor mobile_tooltip" data-toggle="tooltip" title="Take Payment" data-t-title="lang_settlement" onclick="PosnicPro.kothistory.proceed(\'' + row._id + '\')"><i class="feather icon-arrow-right-circle"></i></a>' +
                    '  <a href="javascript:void(0);" class="point-cursor mobile_tooltip" data-toggle="tooltip" title="Print Bill" data-t-title="lang_print_bill" onclick="PosnicPro.kothistory.print(\'' + row._id + '\')"><i class="feather icon-printer"></i></a>' +
                    '  <a href="javascript:void(0);" class="point-cursor mobile_tooltip text-danger" data-toggle="tooltip" title="Cancel" data-t-title="lang_cancel_title" onclick="PosnicPro.kothistory.cancel(\'' + row._id + '\')"><i class="feather icon-x-circle"></i></a>' +
                    '</div>' +
                    '<div data-toolbar="user-options" class="btn btn-round btn-primary-rgba round-pad" id="' + toolbarButtonId + '"><i class="feather icon-more-vertical-"></i></div>';

                var updateDate = PosnicPro.convertDate(row.string_date);

                $('#date_view').html(updateDate);
                var trow = '<tr>' +
                    '<td scope="row" data-label="#">' + row_no + '</td>' +
                    '<td class="sale_id" data-label="Sale">' + row.sales_id + '</td>' +
                    '<td class="sale_id" data-label="Date">' + updateDate + '</td>' +
                    '<td class="text-center table-number-hide" data-label="Table"><span></span></td>' +
                    '<td class="text-center" data-label="Guests"><span>' + person_count + '</span></td>' +
                    '<td class="text-center order-type-column" data-label="Order type"><span>' + dine_type + '</span></td>' +
                    '<td class="text-center"><span>' + action + ' </span></td>' +
                    '</tr>';
                const line = $(trow).attr('data-table-number',table_number);
                line.find('.table-number-hide span').text(table_number);
                table.children('tbody').append(line);
            }
            if (PosnicPro.local.get('table_options') === 'enable') {
                $('.table-number-hide').show();
                $('.table-phone-hide').hide();
                $('.order-type-column').show();
            } else {
                $('.table-number-hide').hide();
                $('.table-phone-hide').show();
                $('.order-type-column').hide();
            }
            PosnicPro.setSelectedCheckbox(PosnicPro["kothistory_checkbox"], 'kothistory');
            PosnicPro.ACLForModule('kothistory');

            // Initialize onclick toolbar for KOT History actions similar to Sales History
            $(document).ready(function () {
                if (!current()) return;
                for (var k = 0; k < response.data.list.length; k++) {
                    $('#kothistory-onclick-toolbar_' + k).toolbar({
                        content: '#kothistory-onclick-toolbar-options_' + k,
                        event: 'click',
                        style: 'primary',
                        hideOnClick: true
                    });

                    $('#kothistory-onclick-toolbar_' + k).on('toolbarItemClick', function () {
                        $(this).trigger('click');
                        $('.mobile_tooltip').tooltip('hide');
                    });
                }
            });

            loader.find('.loadingSpinner').remove();
        }, failed);
    },
    showDataTablePage: function () {
        PosnicPro.sales.recentSaleAction = false;
        var loader = $(".loader-table-kothistory");
        loader.find(".loadingSpinner:first").remove();
        if (PosnicPro.dashboard && typeof PosnicPro.dashboard.datePicker === 'function') {
            PosnicPro.dashboard.datePicker();
        }
        PosnicPro.HideSideBarModal();
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-layout").removeClass("toggle-menu");
        $(".vertical-menu li a").removeClass("active");
        $('#v-pills-dashboard-tab,#view_kothistory_page').addClass('active');
        $('#v-pills-dashboard').addClass('show active');
        $('.page_loader,#osk-container,#closeSaleButton,#closeEditButton').hide();
        $('.page-title-box,#kothistory').show();
        PosnicPro.kothistory.kothistoryTable('kothistory');
        $('#image_sidebar_dashboard,#image_sidebar_newsale').hide();
        $('.dashboard_img_menu').hide();
        $('#image_sidebar_salehistry').show();
        var balanceLoader = $(".loader-sales-balance");
        balanceLoader.find(".loadingSpinner:first").remove();
    },

    edit: function (id) {
        PosnicPro.kotorder = PosnicPro.kotorder || {};
        PosnicPro.kotorder.editSaleId = id;

        if (typeof hasher !== 'undefined') {
            hasher.setHash('kotorder/' + id + '/edit');
        } else {
            window.location.hash = '#/kotorder/' + id + '/edit';
        }
    },

    proceed: function (id) {
        // From KOT History, open payment (tender) directly in payment-only mode
        if (PosnicPro && PosnicPro.sales && typeof PosnicPro.sales.showPayment === 'function') {
            PosnicPro.sales.saleProcess = 'edit';
            PosnicPro.kotorder = PosnicPro.kotorder || {};
            PosnicPro.kotorder.editSaleId = null;
            PosnicPro.kotorder.Settlement = true;
            PosnicPro.sales.kotPaymentMode = true;
            
            // Check if we're on KOT page (not KOT history page)
            var currentHash = window.location.hash;
            if (currentHash === '#/kot' || currentHash === '#kot') {
                PosnicPro.kotorder.returnToKOT = true;
            }
            
            PosnicPro.sales.showPayment(id);
        }
    },

    print: function (id) {
        if (PosnicPro && PosnicPro.sales && PosnicPro.sales.view && typeof PosnicPro.sales.view.printSale === 'function') {
            // KOT History specific print: hide payment/payment status on the receipt
            PosnicPro.sales.view.printSale(id, 'sale', true);
        }
    },

    // Print for the currently opened KOT Details view modal. This simply
    // reuses the existing KOT History print behaviour so both icons work
    // identically.
    printCurrent: function () {
        var currentId = $('#kot_view_modal').data('sale-id');
        if (currentId) {
            PosnicPro.kothistory.print(currentId);
        }
    },

    cancel: function (id) {
        PosnicPro.deleteConfirmation = false;
        PosnicPro.record_url = 'sales';
        $('.deleteCountValue').html('1');

        // When the delete modal is shown from KOT History, override its
        // contents to use cancel wording, then restore on close.
        $('#delete_modal').one('shown.bs.modal', function () {
            var $modal = $(this);
            $modal.data('kot-history-cancel', true);

            var $title = $modal.find('.modal-title').first();
            if (!$title.data('original-html')) {
                $title.data('original-html', $title.html());
            }

            var $row = $modal.find('.modal-body .row.justify-content-center').first();
            var $countLine = $row.find('h6').eq(0);
            var $questionLine = $row.find('h6').eq(1);

            if ($questionLine.length && !$questionLine.data('original-html')) {
                $questionLine.data('original-html', $questionLine.html());
            }

            var $removeText = $row.find('.removeText');
            if ($removeText.length && !$removeText.data('original-remove')) {
                $removeText.data('original-remove', $removeText.text());
            }

            // Apply overrides after other handlers (like i18n) have run. We
            // use .html() so the inner <lang> tags are replaced, preventing
            // the language layer from resetting the text back to "Delete".
            setTimeout(function () {
                $title.html(PosnicPro.i18n.t('lang_cancel_record', 'Cancel Record '));
                if ($removeText.length) {
                    $removeText.text(PosnicPro.i18n.t('lang_selected_details_will_be_canceled', 'Selected details will be canceled'));
                }
                if ($questionLine.length) {
                    $questionLine.html(PosnicPro.i18n.t('lang_are_you_sure_want_to_cancel_this_record', 'Are you sure want to cancel this record ?'));
                }
                $modal.find('.removetransactiontext').hide();
            }, 0);
        });

        $('#delete_modal').one('hidden.bs.modal', function () {
            var $modal = $(this);
            if (!$modal.data('kot-history-cancel')) {
                return;
            }
            $modal.removeData('kot-history-cancel');

            var $title = $modal.find('.modal-title').first();
            var originalTitleHtml = $title.data('original-html');
            if (originalTitleHtml) {
                $title.html(originalTitleHtml);
            }

            var $row = $modal.find('.modal-body .row.justify-content-center').first();
            var $questionLine = $row.find('h6').eq(1);
            var originalQuestionHtml = $questionLine.data('original-html');
            if (originalQuestionHtml) {
                $questionLine.html(originalQuestionHtml);
            }

            var $removeText = $row.find('.removeText');
            var originalRemove = $removeText.data('original-remove');
            $removeText.text(originalRemove || 'Selected details will be deleted');

            $modal.find('.removetransactiontext').show();
        });

        PosnicPro.callbackRegistry = {
            name: 'kothistoryCancelConfirmed',
            arguments: id
        };
        $('#delete_modal').modal('show');
    },

    view: function (id) {
        var loader = $(".loader-view-kot");
        $("<div class='loadingSpinner'></div>").appendTo(loader);

        PosnicPro.get('sales/' + id, function (response) {
            if (response.type === 'success') {
                var data = response.data;

                // Remember which KOT sale is currently being viewed so that
                // the modal-level Print button can reuse the same logic as
                // the list toolbar Print icon.
                $('#kot_view_modal').data('sale-id', id);

                // Populate the modal fields
                $('#kot_view_sales_id').text(data.sales_id || '');

                var updateDate = PosnicPro.convertDate(data.date);
                $('#kot_view_date').text(updateDate || '');

                var dineType = data.dine_type || '';
                $('#kot_view_dine_type').text(dineType);

                var tableNumber = data.table_number || '-';
                $('#kot_view_table_number').text(tableNumber);

                var personCount = (typeof data.person_count !== 'undefined' && data.person_count !== null) ? data.person_count : '-';
                $('#kot_view_pax').text(personCount);

                // Build items table
                var itemsHtml = '';
                if (data.items && data.items.length > 0) {
                    for (var i = 0; i < data.items.length; i++) {
                        var item = data.items[i];
                        var itemName = item.item_name || '';
                        var itemQty = item.item_quantity || 0;

                        itemsHtml += '<tr>' +
                            '<td>' + (i + 1) + '</td>' +
                            '<td>' + itemName + '</td>' +
                            '<td class="text-center">' + itemQty + '</td>' +
                            '</tr>';
                    }
                } else {
                    itemsHtml = '<tr><td colspan="3" class="text-center text-muted"><lang class="lang_no_items">No items</lang></td></tr>';
                }
                $('#kot_view_items_tbody').html(itemsHtml);

                loader.find(".loadingSpinner:first").remove();
                $('#kot_view_modal').modal('show');
            } else {
                loader.find(".loadingSpinner:first").remove();
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            loader.find(".loadingSpinner:first").remove();
            var err = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(err.type, err.message);
        });
    },
    
    controls: function (owner) {
        const bar = $('#kothistory_table_filter_buttons');
        if (bar.data('owner') === owner) return bar;
        const old = bar.find('select');
        if (old.data('select2')) old.select2('destroy');
        bar.empty().data('owner',owner).attr('class','d-flex flex-wrap align-items-center').removeAttr('style').css('gap','.6rem');
        const label = PosnicPro.i18n.t('lang_table','Table');
        const choice = $('<div data-table-choice>').css({display:'flex',alignItems:'center',gap:'.6rem',width:'20rem',maxWidth:'100%'}).appendTo(bar);
        $('<label for="kot-history-table" class="mb-0">').text(label).appendTo(choice);
        const slot = $('<div>').css({flex:1,minWidth:0}).appendTo(choice);
        const field = $('<select id="kot-history-table">').appendTo(slot);
        field.select2({width:'100%',minimumResultsForSearch:0});
        slot.find('.select2-selection').css({minHeight:'44px',height:'auto',display:'flex',alignItems:'center'});
        // Similar table names often differ only at the end.
        slot.find('.select2-selection__rendered').css({
            minWidth:0,whiteSpace:'normal',overflowWrap:'anywhere',lineHeight:'1.25',paddingBlock:'3px'
        }).attr('dir','auto');
        slot.find('.select2-selection__arrow').css('height','100%');
        field.on('select2:open',()=>$('.select2-container--open .select2-search__field').attr('aria-label',label));
        function button(action,text) {
            return $('<button type="button" class="btn btn-outline-primary">').attr('data-page',action)
                .css('min-height','44px').text(text).appendTo(bar);
        }
        const clearLabel = PosnicPro.i18n.t('lang_clear_title','Clear');
        $('<button type="button" class="btn btn-outline-primary" data-clear-table hidden>')
            .attr('aria-label',clearLabel+' · '+label).text(clearLabel)
            .css({minHeight:'44px',maxWidth:'45%',whiteSpace:'normal',overflowWrap:'anywhere'}).appendTo(choice);
        button('previous',PosnicPro.i18n.t('lang_previous','Previous'));
        $('<bdi role="status" dir="ltr">').appendTo(bar);
        button('next',PosnicPro.i18n.t('lang_next','Next'));
        button('retry',PosnicPro.i18n.t('lang_retry','Retry')).prop('hidden',true);
        return bar;
    }
};

PosnicPro.kothistoryCancelConfirmed = function (id) {
    var loader = $(".loader-table-kothistory");
    $("<div class='loadingSpinner'></div>").appendTo(loader);

    PosnicPro.deleteConfirmation = false;

    PosnicPro.get('sales/' + id, function (response) {
        if (response.type === 'success') {
            var data = response.data || {};
            var items = [];

            if (data.items && data.items.length) {
                for (var i = 0; i < data.items.length; i++) {
                    var item = data.items[i];
                    items.push({
                        product_id: item.item_id || '',
                        quantity: item.item_quantity || 0,
                        price: item.item_price || 0
                    });
                }
            } else {
                items.push({ product_id: '', quantity: 0, price: 0 });
            }

            var params = {
                url: 'sales/updateOrder',
                data: JSON.stringify({
                    order_id: data._id || data.id || id,
                    items: items,
                    total_amount: data.sales_total || 0,
                    status: 'cancelled',
                    extra_discount_type: data.extra_discount_type || null,
                    extra_discount: data.extra_discount || 0,
                    discount_description: data.discount_description || '',
                    table_number: data.table_number || '',
                    dine_type: data.dine_type || ''
                })
            };

            PosnicPro.put(params, function (res) {
                loader.find(".loadingSpinner:first").remove();
                PosnicPro.alert(res.type, res.message);
                if (res.type === 'success') {
                    // Check if we're on KOT page (not KOT history page)
                    if (PosnicPro.kotPrint) PosnicPro.kotPrint.afterSave(id);
                    var currentHash = window.location.hash;
                    if (currentHash.indexOf('#/kot') === 0 || currentHash.indexOf('#kot') === 0) {
                        // On KOT page, refresh data
                        if (PosnicPro.kot && typeof PosnicPro.kot.refreshKOTData === 'function') {
                            PosnicPro.kot.refreshKOTData();
                        }
                    } else {
                        // On KOT history page, reload table
                        PosnicPro.kothistory.kothistoryTable('kothistory');
                    }
                }
            }, function (xhr) {
                loader.find(".loadingSpinner:first").remove();
                var err = jQuery.parseJSON(xhr.responseText);
                PosnicPro.alert(err.type, err.message);
            });
        } else {
            loader.find(".loadingSpinner:first").remove();
            PosnicPro.alert(response.type, response.message);
        }
    }, function (xhr) {
        loader.find(".loadingSpinner:first").remove();
        var err = jQuery.parseJSON(xhr.responseText);
        PosnicPro.alert(err.type, err.message);
    });
};
