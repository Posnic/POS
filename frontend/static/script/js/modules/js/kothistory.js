PosnicPro.kothistory = {
    refreshVisible: function () {
        const bar = $('#kothistory_table_filter_buttons');
        if (!bar.length || document.querySelector('#kot-ticket-actions[open], #kot-history-detail[open], #kot_view_modal.show') ||
            this.viewLoading || $('#view_kothistory tbody').has(document.activeElement).length) return;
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
        this.kothistoryTable(bar.data('page'), true);
    },
    kothistoryTable: function (requestedPage, background = false) {
        const history = PosnicPro.kothistory;
        const scope = () => JSON.stringify([PosnicPro.local.get('userid'), PosnicPro.local.get('branch_id_set')]);
        const owner = scope();
        const storageKey = 'kothistory_table_filter:' + owner;
        const legacy = localStorage.getItem('kothistory_table_filter');
        const saved = localStorage.getItem(storageKey);
        const tables = PosnicPro.local.get('table_options') === 'enable';
        const selected = tables && saved || '';
        // Do not invalidate the visible rows or flash a loading placeholder
        // while polling the same operator, table and page.
        const bar = $('#kothistory_table_filter_buttons');
        background = background && bar.data('owner') === owner &&
            bar.find('select').val() === selected && bar.data('page') === requestedPage;
        if (background && history.pollVersion === history.requestVersion) return;
        if (!background) history.requestVersion = (history.requestVersion || 0) + 1;
        const version = history.requestVersion;
        if (background) history.pollVersion = version;
        const current = () => history.requestVersion === version && owner === scope();
        const loader = $('.loader-table-kothistory');
        if (!background) {
            loader.find('.loadingSpinner').remove();
            $('<div class="loadingSpinner"></div>').appendTo(loader);
            PosnicPro.appendViewDataTableBody('kothistory');
        }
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
        if (!background) {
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
        }
        function canApply() {
            if (!background) return current();
            if (history.pollVersion === version) delete history.pollVersion;
            return current() && !history.viewLoading && !picker.data('select2')?.isOpen() &&
                !document.querySelector('#kot-ticket-actions[open], #kot-history-detail[open], #kot_view_modal.show') &&
                !table.children('tbody').has(document.activeElement).length;
        }
        function failed() {
            if (!canApply()) return;
            loader.find('.loadingSpinner').remove();
            status.text(PosnicPro.i18n.t('lang_refresh_failed_try_again', 'Refresh failed. Try again.'));
            retry.prop({hidden:false,disabled:false}).off('click').on('click', () => history.kothistoryTable(page));
        }
        PosnicPro.get({url:'sales', timeout:15000, data:{
            page, limit, filters:kotFilters, branch:PosnicPro.local.get('branch_id_set'),
            ...(tables ? {kot_tables:'true'} : {}), ...(selected ? {table_number:selected} : {})
        }}, function (response) {
            if (response.type !== 'success' || !Array.isArray(response.data?.list) || (tables && !Array.isArray(response.data.kitchenTables))) return failed();
            if (!canApply()) return;
            retry.prop('hidden',true);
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

                var updateDate = PosnicPro.convertDate(row.string_date);

                $('#date_view').html(updateDate);
                var trow = '<tr>' +
                    '<td scope="row" data-label="#">' + row_no + '</td>' +
                    '<td class="sale_id" data-label="Sale"></td>' +
                    '<td class="sale_id" data-label="Date">' + updateDate + '</td>' +
                    '<td class="text-center table-number-hide" data-label="Table"><span></span></td>' +
                    '<td class="text-center" data-label="Guests"><span>' + person_count + '</span></td>' +
                    '<td class="text-center order-type-column" data-label="Order type"><span>' + dine_type + '</span></td>' +
                    '<td class="text-center" data-ticket-tools></td>' +
                    '</tr>';
                const line = $(trow).attr('data-table-number',table_number);
                line.find('.table-number-hide span').text(table_number);
                history.attachTicketActions(line,row,current);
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

            loader.find('.loadingSpinner').remove();
        }, failed);
    },
    attachTicketActions: function (line, row, current) {
        const history = this;
        const number = String(row.sales_id || row._id);
        const actions = PosnicPro.i18n.t('lang_action_title','Actions');
        const view = PosnicPro.i18n.t('lang_view','View');
        const allowed = access => !PosnicPro.aclLoaded?.() || PosnicPro.checkAccess('sales',access);
        const id = row._id;
        const cell = line.find('.sale_id').first();
        if (!allowed('read')) {
            cell.text(number);
            return;
        }
        const route = location.hash;
        const valid = () => line[0].isConnected && location.hash === route && current() && allowed('read');
        const show = origin => {
            if (valid() && !history.viewLoading) history.view(id,origin,valid);
        };
        $('<button type="button" data-ticket-view>')
            .css({minHeight:'44px',whiteSpace:'normal',overflowWrap:'anywhere',textAlign:'start',paddingInline:0})
            .attr('aria-label',view+' · '+number).text(number)
            .on('click',function(){ show(this); }).appendTo(cell);
        const trigger = $('<button type="button" class="btn btn-outline-primary" aria-haspopup="dialog">')
            .css({minHeight:'44px',whiteSpace:'normal'}).attr('aria-label',actions+' · '+number)
            .text(actions).appendTo(line.find('[data-ticket-tools]'));
        trigger.on('click',function(){
            if (!valid() || history.viewLoading || document.getElementById('kot-ticket-actions')) return;
            const dialog = $('<dialog id="kot-ticket-actions" aria-labelledby="kot-ticket-title">')
                .appendTo(document.body);
            const header = $('<div>').css({display:'flex',alignItems:'center',gap:12,marginBottom:12}).appendTo(dialog);
            const title = $('<div id="kot-ticket-title">').css({flex:1,overflowWrap:'anywhere'}).appendTo(header);
            $('<strong>').css('display','block').text(number).appendTo(title);
            $('<bdi>').text(row.table_number || row.dine_type || '').appendTo(title);
            const dismiss = () => {
                window.removeEventListener('hashchange',dismiss);
                if (dialog[0].open) dialog[0].close();
                dialog.remove();
                if (valid()) trigger.trigger('focus');
            };
            $('<button type="button">')
                .text(PosnicPro.i18n.t('lang_close_title','Close')).on('click',dismiss).appendTo(header);
            dialog.on('cancel',event=>{event.preventDefault();dismiss();});
            const choice = (key,label,access,invoke) => {
                if (!allowed(access)) return;
                $('<button type="button">')
                    .attr('data-ticket-action',key).text(PosnicPro.i18n.t(key,label))
                    .on('click',()=>{
                        if (!dialog[0].open) return;
                        dismiss();
                        if (valid() && allowed(access)) invoke();
                    }).appendTo(dialog);
            };
            choice('lang_view','View','read',()=>show(trigger[0]));
            choice('lang_edit_kot','Edit KOT','write',()=>history.edit(id));
            if (PosnicPro.kot?.showAddItemFromPanel)
                choice('lang_add_item','Add item','write',()=>PosnicPro.kot.showAddItemFromPanel(id));
            if (PosnicPro.kot?.showDiscount)
                choice('lang_add_discount','Add discount','write',()=>PosnicPro.kot.showDiscount(id));
            choice('lang_settlement','Take Payment','write',()=>PosnicPro.kothistory.proceed(id));
            choice('lang_print_bill','Print Bill','read',()=>PosnicPro.kothistory.print(id));
            if (PosnicPro.kotPrint?.print)
                choice('lang_kot_print_button','Print KOT','read',()=>PosnicPro.kotPrint.print(id));
            choice('lang_cancel_order','Cancel order','write',()=>history.cancel(id,trigger[0],()=>valid() && allowed('write')));
            window.addEventListener('hashchange',dismiss);
            dialog[0].showModal();
            dialog.find('[data-ticket-action=lang_view]').trigger('focus');
        });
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

    cancel: function (id, origin, valid) {
        if (origin) return this.view(id,origin,valid,true);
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

    // History is a read-only ticket. The live floor has a separate editor.
    showHistoryTicket: function (data, origin, valid, cancelling = false) {
        const t = (key,fallback) => PosnicPro.i18n.t(key,fallback);
        const ticket = $('<dialog id="kot-history-detail" aria-labelledby="kot-history-title">');
        const header = $('<header>').appendTo(ticket);
        const title = $('<div>').appendTo(header);
        $('<small>').text(cancelling ? t('lang_cancel_whole_order','Cancel the whole order') :
            t('lang_kotview_title','KOT Details')).appendTo(title);
        $('<h2 id="kot-history-title" dir="auto">').text(data.sales_id || data._id).appendTo(title);
        const close = () => {
            window.removeEventListener('hashchange',close);
            if (ticket[0].open) ticket[0].close();
            ticket.remove();
            if (valid()) origin.focus();
        };
        $('<button type="button" autofocus>').text(cancelling ? t('lang_keep_the_order','Keep the order') :
            t('lang_close_title','Close')).on('click',close).appendTo(header);
        const body = $('<section tabindex="0">').attr('aria-label',t('lang_items','Items')).appendTo(ticket);
        const info = $('<dl>').appendTo(body);
        const fact = (label,value) => {
            if (value == null || value === '') return;
            const group = $('<div>').appendTo(info);
            $('<dt>').text(label).appendTo(group);
            $('<dd dir="auto">').text(value).appendTo(group);
        };
        fact(t('lang_table_title','Table'),data.table_number);
        fact(t('lang_kot_workspace_covers','Number of guests'),data.person_count);
        fact(t('lang_ordertype_title','Order Type'),data.dine_type);
        if (data.date) fact(t('lang_date_title','Date'),PosnicPro.convertDate(data.date));
        const cancelled = line => line.cancelled || ['cancelled','canceled'].includes(String(line.status || '').toLowerCase());
        const removed = t('lang_cancelled','Cancelled');
        const state = data.order_state === 'rejected' ? t('lang_declined','Declined') :
            data.order_state === 'cancelled' || cancelled(data) ? removed : '';
        if (state) $('<strong class="kot-history-state">').text(state).appendTo(body);
        const list = $('<ul>').appendTo(body);
        for (const item of Array.isArray(data.items) ? data.items : []) {
            if (!item) continue;
            const status = item.return ? t('lang_already_returned','Already Returned') :
                cancelled(item) ? removed : state;
            const row = $('<li>').appendTo(list);
            const dish = $('<div>').appendTo(row);
            $('<strong dir="auto">').text(item.item_name || item.name || '').appendTo(dish);
            if (status) {
                row.attr('data-inactive','true');
                $('<span class="kot-history-state">').text(status).appendTo(dish);
            }
            const note = item.item_note || (item.line_id && item.item_description);
            if (note) $('<div dir="auto">').text(note).appendTo(dish);
            if (item.allergy_note) {
                const alert = $('<div class="kot-history-allergy">').appendTo(dish);
                $('<strong>').text(t('lang_kot_workspace_allergy','Allergy note')+' · ').appendTo(alert);
                $('<bdi>').text(item.allergy_note).appendTo(alert);
            }
            $('<bdi>').text('× '+(item.item_quantity ?? item.quantity ?? item.sale_inline_item_qty ?? 0)).appendTo(row);
        }
        if (!list.children().length) list.replaceWith($('<p>').text(t('lang_no_items','No items')));
        const actions = $(origin).closest('tr').find('[data-ticket-tools] button');
        if (cancelling) {
            this.cancellationControls(ticket,data,valid,close);
        } else if (actions.length) {
            const footer = $('<footer>').appendTo(ticket);
            $('<button type="button">').text(t('lang_action_title','Actions')).on('click',()=>{
                close();
                if (valid()) actions.trigger('click');
            }).appendTo(footer);
        }
        ticket.on('cancel',event=>{event.preventDefault();close();});
        window.addEventListener('hashchange',close);
        ticket.appendTo(document.body)[0].showModal();
    },

    cancellationControls: function (ticket, sale, valid, close) {
        const P = PosnicPro;
        const t = (key,fallback)=>P.i18n.t(key,fallback);
        const footer = $('<footer data-cancel-ticket>').appendTo(ticket);
        const revision = sale.order_revision;
        const unavailable = () => {
            footer.empty();
            $('<strong role="alert">').text(t('lang_unavailable','Unavailable')).appendTo(footer);
        };
        // Never substitute a display date or fetch a new revision after consent.
        if (!revision || !(Date.parse(revision)>0) || sale.sale_process !== 'KOT' ||
            sale.payment_status !== 'Unpaid' || sale.floor_closed_at || sale.captain_payment_plan ||
            ['pending','cancelled','rejected'].includes(sale.order_state) ||
            !Array.isArray(sale.items) || !sale.items.length) return unavailable();

        const label = $('<label>').text(t('lang_note_reason','Note / reason')).appendTo(footer);
        const reason = $('<textarea maxlength="200" rows="1" dir="auto">').appendTo(label);
        const confirm = $('<button type="button" data-confirm-cancel>')
            .text(t('lang_cancel_order','Cancel order')).appendTo(footer);
        confirm.on('click',()=>{
            if (!ticket[0].open || this.viewLoading || confirm.prop('disabled')) return;
            if (!valid()) return unavailable();
            const payload = {
                ...P.kotWorkspace.editPayload(sale,sale.items.map(item=>P.kot.editLine(item))),
                status:'cancelled', change_reason:reason.val().trim()
            };
            confirm.prop('disabled',true);
            this.viewLoading = true;
            close();
            let submitted = false;
            let settled = false;
            const release = () => {
                if (settled) return;
                settled = true;
                this.viewLoading = false;
            };
            const finish = (response,success) => {
                if (settled) return;
                release();
                if (!valid()) return;
                if (success) {
                    P.alert('success',t('lang_cancelled','Cancelled'));
                    P.kotPrint?.afterSave(payload.order_id);
                } else {
                    const message = response?.message;
                    P.alert('error',message === 'order_changed' ?
                        t('lang_business_bill_changed','The bill has changed. Cancel this request and review the updated bill before asking again.') :
                        message || t('lang_lv_could_not_confirm_the_result_preview_again','Could not confirm the result. Preview again.'));
                }
                const page = $('#kothistory_table_filter_buttons').data('page');
                this.kothistoryTable(page);
            };
            const send = approval => {
                if (submitted || settled) return;
                if (!this.viewLoading || !valid()) return release();
                submitted = true;
                if (approval?.approval_token) payload.approval_token = approval.approval_token;
                P.put({url:'sales/updateOrder',data:JSON.stringify(payload)},
                    result=>finish(result,result?.type==='success'), xhr=>finish(xhr?.responseJSON,false));
            };
            if (P.posCan('void_sale')) send();
            else P.requireManagerApproval('void_sale',{saleId:payload.order_id,
                prompt:t('lang_cancel_whole_order','Cancel the whole order')+' · '+sale.sales_id},send,release);
        });
    },

    view: function (id, origin, valid, cancelling = false) {
        if (this.viewLoading) return;
        const history = this;
        history.viewLoading = true;
        var loader = $(".loader-view-kot");
        $("<div class='loadingSpinner'></div>").appendTo(loader);

        PosnicPro.get('sales/' + id, function (response) {
            history.viewLoading = false;
            if (valid && !valid()) {
                loader.find('.loadingSpinner').remove();
                return;
            }
            if (response.type === 'success') {
                var data = response.data;

                if (origin) {
                    loader.find('.loadingSpinner').remove();
                    if (String(data?._id || data?.id) !== String(id)) {
                        return PosnicPro.alert('error',PosnicPro.i18n.t('lang_unavailable','Unavailable'));
                    }
                    return history.showHistoryTicket(data,origin,valid,cancelling);
                }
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
                            '<td>' + $('<span>').text(itemName).html() + '</td>' +
                            '<td class="text-center">' + $('<span>').text(itemQty).html() + '</td>' +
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
            history.viewLoading = false;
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
