PosnicPro.kothistory = {
    orderTypeLabel: function (value) {
        if (/^dine[ _-]?in$/i.test(value)) return PosnicPro.i18n.t('lang_dine_in','Dine-in');
        if (/^take[ _-]?away$/i.test(value)) return PosnicPro.i18n.t('lang_takeaway','Takeaway');
        return value || '';
    },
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

            const clocks = new Map();
            const summaryLabel = PosnicPro.i18n.t('lang_qty_title','Qty')+' · '+PosnicPro.i18n.t('lang_total_title','Total');
            const labels = ['#', PosnicPro.i18n.t('lang_id_title','Id'),
                PosnicPro.i18n.t('lang_date_title','Date'), PosnicPro.i18n.t('lang_table','Table'),
                PosnicPro.i18n.t('lang_kot_workspace_guests','Guests'), PosnicPro.i18n.t('lang_ordertype_title','Order type')];
            const classes = ['', 'sale_id', 'sale_id', 'text-center table-number-hide',
                'text-center', 'text-center order-type-column'];
            for (var i = 0; i < response.data.list.length; i++) {
                var row = response.data.list[i];
                let table_number = row.table_number ?? '';
                let dine_type = row.dine_type || '';
                let person_count = (typeof row.person_count !== 'undefined' && row.person_count !== null) ? row.person_count : '';
                var row_no = start + i + 1;

                var updateDate = history.ticketDate(row.string_date,clocks);

                const line = $('<tr>').attr('data-table-number',table_number);
                const values = [row_no, '', updateDate, table_number, person_count, history.orderTypeLabel(dine_type)];
                labels.forEach((label,index)=>{
                    const cell = $('<td>').addClass(classes[index]).attr('data-label',label).appendTo(line);
                    if (index === 0) cell.attr('scope','row');
                    if (index !== 1) $('<span dir="auto">').text(values[index]).appendTo(cell);
                });
                const summary = $('<td class="text-center" data-ticket-summary>').attr('data-label',summaryLabel).appendTo(line);
                if (!PosnicPro.aclLoaded?.() || PosnicPro.checkAccess('sales','read')) {
                    const format = PosnicPro.kot?.tableFormat?.(row);
                    const qty = Number.isFinite(row.table_quantity) && format ? format.quantity(row.table_quantity) : '—';
                    const total = history.ticketTotal(row,format);
                    const figures = $('<span>').appendTo(summary);
                    $('<bdi>').text(qty).appendTo(figures);
                    figures.append(' · ');
                    $('<bdi translate="no">').text(total || '—').appendTo(figures);
                }
                $('<td class="text-center" data-ticket-tools>').appendTo(line);
                history.attachTicketActions(line,row,current);
                table.children('tbody').append(line);
            }
            table.find('.table-number-hide,.order-type-column').toggle(tables);
            table.find('.table-phone-hide').toggle(!tables);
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
            const t = (key,fallback)=>PosnicPro.i18n.t(key,fallback);
            const identity = $('<strong>').appendTo(title);
            $('<bdi>').text(number).appendTo(identity);
            if (row.table_number != null && String(row.table_number).trim()) {
                identity.append(' · ',document.createTextNode(t('lang_table_title','Table')+' '));
                $('<bdi>').text(row.table_number).appendTo(identity);
            } else if (row.dine_type) {
                identity.append(' · ');
                $('<bdi>').text(history.orderTypeLabel(row.dine_type)).appendTo(identity);
            }
            const figures = line.find('[data-ticket-summary] bdi');
            if (figures.length===2) {
                const caption = $('<div>').text(t('lang_qty_title','Qty')+' ').appendTo(title);
                caption.append(figures.eq(0).clone(),' · ',document.createTextNode(t('lang_total_title','Total')+' '),
                    figures.eq(1).clone());
            }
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
            const fromOrder = PosnicPro.kot_v2?.canReturnToOrder?.();
            if (fromOrder || PosnicPro.kot?.showAddItemFromPanel)
                choice('lang_add_item','Add item','write',()=>{
                    if (!history.routeTableAction(id,'add')) PosnicPro.kot?.showAddItemFromPanel?.(id);
                });
            if (fromOrder || PosnicPro.kot?.showDiscount)
                choice('lang_add_discount','Add discount','write',()=>{
                    if (!history.routeTableAction(id,'discount')) PosnicPro.kot?.showDiscount?.(id);
                });
            choice('lang_settlement','Take Payment','write',()=>PosnicPro.kothistory.proceed(id));
            choice('lang_print_bill','Print Bill','read',()=>history.print(id,{row,valid,origin:trigger[0]}));
            if (PosnicPro.kotPrint?.print)
                choice('lang_kot_print_button','Print KOT','read',()=>PosnicPro.kotPrint.print(id));
            choice('lang_cancel_order','Cancel order','write',()=>{
                if (!history.routeTableAction(id,'cancel'))
                    history.cancel(id,trigger[0],()=>valid() && allowed('write'));
            });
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
        PosnicPro.kotPrint?.restore?.();
        const bar = $('#kothistory_table_filter_buttons');
        bar.find('[data-return-order],[data-round-review]').remove();
        if (PosnicPro.kot_v2?.canReturnToOrder?.()) {
            const back = $('<button type="button" class="btn btn-outline-primary" data-return-order>')
                .css({minHeight:'44px',maxWidth:'100%',whiteSpace:'normal',overflowWrap:'anywhere'})
                .text(PosnicPro.i18n.t('lang_po_receive_back','Back to order'))
                .on('click',()=>PosnicPro.kot_v2.returnToOrder()).prependTo(bar);
            back.trigger('focus');
        }
        $('#image_sidebar_dashboard,#image_sidebar_newsale').hide();
        $('.dashboard_img_menu').hide();
        $('#image_sidebar_salehistry').show();
        var balanceLoader = $(".loader-sales-balance");
        balanceLoader.find(".loadingSpinner:first").remove();
    },

    routeTableAction: function (id, action) {
        const back = document.querySelector('#kothistory [data-return-order]');
        if (back || PosnicPro.kot_v2?.hasOrderVisit?.()) {
            if (!back || !PosnicPro.kot_v2?.canReturnToOrder?.()) {
                PosnicPro.alert('error',PosnicPro.i18n.t('lang_unavailable','Unavailable'));
                return true;
            }
            if (!PosnicPro.kot_v2.openFromHistory(id, action)) {
                const message = PosnicPro.i18n.t('lang_review_this_round','Review this round');
                const parent = $(back).parent();
                parent.find('[data-round-review]').remove();
                $('<span role="alert" data-round-review>').text(message).insertAfter(back);
                back.focus();
            }
            return true;
        }
        return false;
    },

    edit: function (id) {
        if (this.routeTableAction(id,'edit')) return;
        PosnicPro.kotorder = PosnicPro.kotorder || {};
        PosnicPro.kotorder.editSaleId = id;

        if (typeof hasher !== 'undefined') {
            hasher.setHash('kotorder/' + id + '/edit');
        } else {
            window.location.hash = '#/kotorder/' + id + '/edit';
        }
    },

    proceed: function (id) {
        if (this.routeTableAction(id,'pay')) return;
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

    print: function (id, review) {
        if (review) return this.printReviewedBill(id,review);
        if (PosnicPro && PosnicPro.sales && PosnicPro.sales.view && typeof PosnicPro.sales.view.printSale === 'function') {
            // KOT History specific print: hide payment/payment status on the receipt
            PosnicPro.sales.view.printSale(id, 'sale', true);
        }
    },

    async printReviewedBill(id,{row,valid,origin}) {
        const P = PosnicPro;
        if (!valid() || this.viewLoading) return;
        const t = (key,fallback)=>P.i18n.t(key,fallback);
        const changed = t('lang_held_order_changed','This sale has changed');
        const beforeDispatch = () => {
            if (!valid()) throw new Error(changed);
        };
        const verifySale = sale => {
            if (sale.sale_process !== 'KOT' || sale.floor_closed_at ||
                ['cancelled','rejected'].includes(sale.order_state) ||
                String(sale.sales_id || id) !== String(row.sales_id || id) ||
                String(sale.table_number ?? '') !== String(row.table_number ?? '') ||
                Number(sale.sales_total) !== Number(row.sales_total) ||
                (row.currencyCode && row.currencyCode !== (sale.currencyCode || sale.currency_code)))
                throw new Error(changed);
        };
        this.viewLoading = true;
        origin.setAttribute('aria-busy','true');
        try {
            await P.sales.view.printSale(id,'sale',true,undefined,{
                preserveWorkspace:true,propagateFailure:true,verifySale,beforeDispatch
            });
        } catch (error) {
            if (valid()) P.alert('error',error.code === 'PARTIAL_RECEIPT' ?
                t('lang_check_printers','Check printers') :
                error.message === changed ? changed : t('lang_print_failed','Print failed'));
        } finally {
            this.viewLoading = false;
            origin.removeAttribute('aria-busy');
            if (valid() && document.activeElement === document.body) origin.focus();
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

    cancel: function (id, origin, valid, refresh, options) {
        if (!origin || !valid?.() || document.getElementById('kot-history-detail')) return;
        return this.view(id, origin, valid, {refresh, options});
    },

    ticketTotal: function (data,format) {
        const amount = data.sales_total;
        if (!format || amount == null || !String(amount).trim() || !Number.isFinite(Number(amount))) return '';
        return format.money(amount);
    },

    ticketDate: function (date, clocks = new Map(), {timeOnly = false, timeZone} = {}) {
        const P = PosnicPro;
        const fallback = () => timeOnly ? '' : P.convertDate(date);
        if (typeof date !== 'string') return fallback();
        // sale.repository sends MM/DD/YYYY hh:mm am/pm already in outlet time.
        // Keep that wall clock fixed, even when the till is in another zone.
        const wall = date.match(/^(\d{2})\/(\d{2})\/(\d{4}) (0[1-9]|1[012]):([0-5]\d) (am|pm)$/i);
        if (!wall && !/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(date)) return fallback();
        try {
            const locale = (P.i18n.code?.() || document.documentElement.lang || 'en').replace(/_/g,'-');
            const instant = wall ? new Date(Date.UTC(+wall[3],+wall[1]-1,+wall[2],
                +wall[4]%12 + (wall[6].toLowerCase()==='pm' ? 12 : 0),+wall[5])) : new Date(date);
            if (wall && (instant.getUTCDate()!==+wall[2] || instant.getUTCMonth()+1!==+wall[1]))
                return fallback();
            const base = {timeZone:wall?'UTC':timeZone || P.timeZone(),calendar:'gregory'};
            const clock = (key,options) => {
                key = locale+'|'+base.timeZone+'|'+key;
                if (!clocks.has(key)) clocks.set(key,new Intl.DateTimeFormat(locale,{...base,...options}));
                return clocks.get(key);
            };
            if (timeOnly) return clock('floor',{hour:'2-digit',minute:'2-digit'}).format(instant);
            const pattern = P.local.get('dateformatset');
            const named = ['MM dd yyyy','d MM yy'].includes(pattern);
            const parts = clock('fields',{weekday:'short',
                day:'2-digit',month:named ? 'long' : '2-digit',year:pattern==='d MM yy'?'2-digit':'numeric'})
                .formatToParts(instant);
            const {day,month,year,weekday} = Object.fromEntries(parts.map(p=>[p.type,p.value]));
            const formats = {
                'yyyy/mm/dd':[year,month,day].join('/'),
                'mm/dd/yyyy':[month,day,year].join('/'),
                'dd/mm/yyyy':[day,month,year].join('/'),
                'D mm/dd':weekday+' '+month+'/'+day,
                'MM dd yyyy':[month,day,year].join(' '),
                'd MM yy':[day,month,year].join(' ')
            };
            const stamp = Object.hasOwn(formats,pattern) ? formats[pattern] :
                clock('date',{dateStyle:'medium'}).format(instant);
            return P.local.get('timeformat')==='enable' ?
                stamp+' '+clock('time',{timeStyle:'short'}).format(instant) : stamp;
        } catch (_) { return fallback(); }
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
        const format = PosnicPro.kot?.tableFormat?.(data);
        const savedTotal = this.ticketTotal(data,format);
        if (savedTotal) {
            const total = $('<div data-ticket-total>').text(t('lang_total_title','Total')+' ').appendTo(title);
            $('<bdi translate="no">').text(savedTotal).appendTo(total);
        }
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
        fact(t('lang_ordertype_title','Order Type'),PosnicPro.kothistory.orderTypeLabel(data.dine_type));
        if (data.date) fact(t('lang_date_title','Date'),this.ticketDate(data.date));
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
            const spice = PosnicPro.kot?.spiceLabel?.(item.spice_level);
            if (spice) $('<div dir="auto" data-spice>').text(spice).appendTo(dish);
            const note = item.item_note || (item.line_id && item.item_description);
            if (note) $('<div dir="auto">').text(note).appendTo(dish);
            const warnings = [...(Array.isArray(item.allergies) ? item.allergies : []), item.allergy_note].filter(Boolean);
            if (warnings.length) {
                const alert = $('<div class="kot-history-allergy">').appendTo(dish);
                $('<strong>').text(t('lang_kot_workspace_allergy','Allergy note')+' · ').appendTo(alert);
                warnings.forEach((value,index) => {
                    if (index) alert.append(' · ');
                    $('<bdi>').text(value).appendTo(alert);
                });
            }
            const qty = item.item_quantity ?? item.quantity ?? item.sale_inline_item_qty ?? 0;
            $('<bdi>').text('× '+(format && Number.isFinite(Number(qty)) ? format.quantity(qty) : qty)).appendTo(row);
        }
        if (!list.children().length) list.replaceWith($('<p>').text(t('lang_no_items','No items')));
        const actions = $(origin).closest('tr').find('[data-ticket-tools] button');
        if (cancelling) {
            this.cancellationControls(ticket,data,valid,close,cancelling.refresh,cancelling.options);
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

    cancellationControls: function (ticket, sale, valid, close, refresh, options = {}) {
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

        const label = $('<label>').text(options.requireReason ? t('lang_reason_required','Reason (required)') :
            t('lang_note_reason','Note / reason')).appendTo(footer);
        const reason = $('<textarea maxlength="200" rows="1" dir="auto">').appendTo(label);
        const warning = $('<span id="kot-cancel-feedback" role="alert">').insertAfter(reason);
        reason.attr('aria-describedby',warning.attr('id')).on('input',()=>{
            if (reason.attr('aria-invalid') && !reason.val().trim()) return;
            reason.removeAttr('aria-invalid');
            warning.empty();
        });
        if (options.requireReason)
            reason.val(options.reason || '').attr('name','reason').prop('required',true);
        if (options.reasons?.length) {
            const templates = $('<details>').appendTo(footer);
            $('<summary>').text(t('lang_template','Template')).appendTo(templates);
            for (const value of options.reasons) {
                $('<button type="button">').text(value).on('click',()=>{
                    const error = options.appendTemplate(reason[0],value);
                    templates.prop('open',false);
                    reason.trigger('focus');
                    warning.text(error);
                }).appendTo(templates);
            }
        }
        const confirm = $('<button type="button" data-confirm-cancel>')
            .text(t('lang_cancel_order','Cancel order')).appendTo(footer);
        // Check again after approval, but never suppress a completed handoff
        // just because another window started a round while the PUT was in flight.
        const draftConflict = () => options.canCancel && !options.canCancel();
        confirm.on('click',()=>{
            if (!ticket[0].open || this.viewLoading || confirm.prop('disabled')) return;
            if (!valid() || draftConflict()) return unavailable();
            if (options.requireReason && !reason.val().trim()) {
                warning.text(t('lang_a_reason_is_required','A reason is required'));
                reason.attr('aria-invalid','true').trigger('focus');
                return;
            }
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
                        t('lang_the_sale_changed_review_it_before_clearing','The sale changed. Review it before clearing.') :
                        message || t('lang_lv_could_not_confirm_the_result_preview_again','Could not confirm the result. Preview again.'));
                }
                if (refresh) return refresh(success);
                const page = $('#kothistory_table_filter_buttons').data('page');
                this.kothistoryTable(page);
            };
            const send = approval => {
                if (submitted || settled) return;
                if (!this.viewLoading || !valid()) return release();
                if (draftConflict()) {
                    release();
                    return P.alert('error',t('lang_review_this_round','Review this round'));
                }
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

                var dineType = PosnicPro.kothistory.orderTypeLabel(data.dine_type);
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
