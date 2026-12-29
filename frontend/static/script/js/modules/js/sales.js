PosnicPro.sales = {
    // Read the active outlet each time so switching branches cannot carry a previous scale.
    get currencyDigits() {
        var stored = PosnicPro.local.get('checkout_digits_' + PosnicPro.local.get('branch_id_set'));
        return /^[0-4]$/.test(String(stored)) ? Number(stored) : 2;
    },
    manualDrawerReady: false,
    drawerRequest: 0,
    refreshDrawer: async function () {
        const sales = PosnicPro.sales;
        const request = ++sales.drawerRequest;
        const drawer = window.electronAPI && window.electronAPI.cashDrawer;
        sales.manualDrawerReady = false;
        $('#sale_open_drawer').prop('hidden', true);
        if (!drawer || !drawer.loadConfig) return;
        try {
            const config = await drawer.loadConfig();
            if (request !== sales.drawerRequest || !config) return;
            const target = config.method === 'serial' ? config.port : config.printerName;
            sales.manualDrawerReady = config.manualOpen !== false && !!String(target || '').trim();
            $('#sale_open_drawer').prop('hidden', !sales.canOpenDrawer());
        } catch (_) { /* Keep the control hidden until settings can be loaded. */ }
    },
    canOpenDrawer: function () {
        return !!(PosnicPro.sales.manualDrawerReady && window.electronAPI && window.electronAPI.cashDrawer && window.electronAPI.cashDrawer.manual && PosnicPro.userACL && PosnicPro.userACL.sales && PosnicPro.userACL.sales.write === true &&
            PosnicPro.posCan('no_sale_open_drawer'));
    },
    openDrawer: function (saleId) {
        var drawer = window.electronAPI && window.electronAPI.cashDrawer;
        if (!drawer || (!saleId && !PosnicPro.sales.canOpenDrawer())) return Promise.resolve();
        var action = saleId ? drawer.afterSale : drawer.manual;
        if (!action) return Promise.resolve();
        return Promise.resolve().then(function () { return action(saleId); }).then(function (result) {
            if (result && !result.success) throw new Error(result.error || 'Drawer command failed.');
        }).catch(function (error) {
            PosnicPro.alert('warning', (saleId ? 'Sale saved. ' : '') + 'Check the cash drawer. ' + error.message);
        });
    },
    /* Array Declaration */
    extraDiscount: [],
    addLineTable: [],
    addSalesLineTable: [],
    returnSalesLineTable: [],
    SaleTableLineItems: [],
    addSalesItemChars: [],
    EditRecentSaleParams: [],
    submissionInProgress: false,
    _orderRequestId: null,
    newOrderRequestId: function () {
        if (typeof window.crypto.randomUUID === 'function') return window.crypto.randomUUID();
        const bytes = window.crypto.getRandomValues(new Uint8Array(16));
        return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
    },
    orderRequestId: function () {
        if (!PosnicPro.sales._orderRequestId) PosnicPro.sales._orderRequestId = PosnicPro.sales.newOrderRequestId();
        return PosnicPro.sales._orderRequestId;
    },
    resetOrderRequest: function () {
        PosnicPro.sales._orderRequestId = null;
        if (PosnicPro.sales._paymentWarning) {
            PosnicPro.sales._paymentWarning.remove();
            PosnicPro.sales._paymentWarning = null;
        }
        if (PosnicPro.sales.lineEdit) PosnicPro.sales.lineEdit._priceApprovalToken = null;
    },
    submissionJournal: function () {
        return window.PosnicOrderJournal.create(window.localStorage, function () {
            return {
                server: API_URL,
                branch: PosnicPro.local.get('branch_id_set'),
                user: PosnicPro.local.get('userid')
            };
        }, function (key, fallback) { return PosnicPro.i18n.t(key, fallback); });
    },
    SaleDenomination: [],
    tablesList: [],
    selectedTable: null,
    selectedPerson: null,
    currentItemNoteId: null,
    dineType: 'Dine-in',
    recentSaleAction: false,
    recentSaleId: '',
    editSaleAction: false,
    editSaleId: '',
    salesId: '',
    refundSaleAction: false,
    refundSaleId: '',
    SaleAction: 'add',
    salesExchange: false,
    return_remove: null,
    deleteConfirmation: false,
    paymentOnlyMode: false,
    kotPaymentMode: false,
    originalSaleData: null,
    defaultCustomer: true,
    saleProcess: null,
    callbackRegistry: {
        name: '',
        arguments: ''
    },
    sub: function (value1, value2) {
        var sub = value1 - value2;
        return sub;
    },
    showAdd: function () {
        PosnicPro.sales._quoteBasketGeneration = (PosnicPro.sales._quoteBasketGeneration || 0) + 1;
        PosnicPro.sales.resetOrderRequest();
        PosnicPro.sales.refreshDrawer();
        if (PosnicPro.askposnic) PosnicPro.askposnic.checkout = null;
        $('#ask_checkout_payment').remove();
        // ✅ Reset submission flag when opening new sale
        PosnicPro.sales.submissionInProgress = false;
        $("#save_btn").prop('disabled', false);
        $("#save_submit").removeClass('disabled');
        
        if (PosnicPro.local.get('table_options') === 'enable') {
            PosnicPro.sales.clear.cartItems(false);
        }
        PosnicPro.kotorder.kotHideShow();
        $('.addDisc-hide-show').hide();
        if (PosnicPro.sales.syncNotesCellSpan) { PosnicPro.sales.syncNotesCellSpan(); }
        $('#extraDisc').prop('disabled', false);
        $('#extraDisc').removeClass('extraDisc');
        $('#percentIcon, #rupeeIcon').css('pointer-events', 'auto').css('opacity', '1');
        PosnicPro.sales.defaultCustomer = true;
        PosnicPro.sales.dineType = 'Dine-in';
        $('#sale_dine_type').val('Dine-in');
        $('#dine_type_dinein').prop('checked', true);
        $('#dine_type_takeaway').prop('checked', false);
        $('#dinein_label').addClass('active');
        $('#takeaway_label').removeClass('active');
        PosnicPro.HideSideBarModal();
        $('.return_sale_only_show').hide();
        $('.RoundOff-hide-show').hide();
        $("#viewtest,#payment_id").show();
        $('#customer_current_balance').val();
        $('#Partial_amount').val();
        $('#table_return_page,#table_sale_page').find('table').removeAttr('id');
        PosnicPro.sales.clearChangedHold();
        PosnicPro.sales.EditRecentSaleParams = [];
        var myobj = document.getElementById("table_return_page");
        myobj.remove();
        var newDiv = document.createElement("div");
        newDiv.id = "table_return_page";
        var element = document.getElementById("table_return_page_parent");
        element.appendChild(newDiv);
        $('#sales_table').find('table').attr('id', 'sales_new_items_table');
        $('#basket-quote-issue, #basket-invoice-issue').remove();
        PosnicPro.quotes._checkPreviousCreate(true);
        $('#sale_return_view_list').remove();
        if (PosnicPro.sales.SaleAction === 'return' || PosnicPro.sales.SaleAction === 'edit') {
            PosnicPro.sales.setDefaults();
        }
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-menu li a").removeClass("active");
        (PosnicPro.local.get('gst_action') === 'enable') ? $('.indian-gstr').show() : $('.indian-gstr').hide();
        PosnicPro.collapseMenuForWorkspace();
        $("#sales_new_item_name").css("display", "block");
        $('#image_sidebar_dashboard,#image_sidebar_salehistry').hide();
        $('.dashboard_img_menu').hide();
        $('#image_sidebar_newsale').show();
        /* The words are the same call either way; only the type sizes below
           still depend on the language. */
        $("#sales-text-change").html('<lang class="lang_new_sale">New sale</lang>');
        $('.changeSalesBtnText').html('<lang class="lang_save_title">Save</lang>');
        if (PosnicPro.i18n.is('ta')) {
            $('.payment_detail').addClass('tm_payment');
            $('.sales_new_class th').addClass('tm_fontsize');
            $('.items_head').addClass('tm_font12');
            $('.pay_amount_total').addClass('tm_font13');
        } else {
            $('.btn-payment-mode').removeClass('tm_payment');
            $('.sales_new_class th').removeClass('tm_fontsize');
            $('.items_head').removeClass('tm_font12');
            $('.pay_amount_total').removeClass('tm_font13');
        }
        $(".sale_table_head_hide").text('');
        $(".sale_table_head_text").text(PosnicPro.i18n.t('lang_action', 'Action'));
        $("#refund_pay_total,#refund_sub_total,#refund_pay_hide,#refund_sub_hide").hide();
        $("#sales_new_items_table,#paymentdisplay,#return_tax,#return_disc,#return_discount").removeClass("customer-display-hide");
        /***Clear addlineitem table**/
        $(".save_return_submit,#sub_hide,#sub_total_hide,#pay_hide,#pay_total_hide,#items_view_hide,#payment_note").show();
        $(".payment_note").addClass("customer-display-hide");
        $("#return_view_hide,#button_return,#check_button,#return_button").css("display", "none");
        PosnicPro.sales.setSaleDefaults();
        $('.page_loader,#osk-container,#closeSaleButton,#closeEditButton,.return_discount_show').hide();
        $('.page-title-box,#holdSaleButton,#clearSaleButton,.return_discount_hide').show();
                        if (PosnicPro.sales && PosnicPro.sales.syncActionTooltips) { PosnicPro.sales.syncActionTooltips(); }
        PosnicPro.sales.mountSalesperson();
        /*New Sales*/
        var displayPage = 'sales';
        $('#' + displayPage + '_new').show();
        db.saleAutoFocus.get('1').then(function (data) {
                if ($('#infobar-settings-sidebar-tender-details').hasClass('sidebarview')) return;
            if (PosnicPro.sales._focusAfterCompletedSale || (data && data.addSale === true)) {
                PosnicPro.sales._focusAfterCompletedSale = false;
                $('#sales_new_item_name').focus();
            } else {
                $('#sales_new_item_name').blur();
            }
        });
        $('#time-format').addClass('commonDate');
        $('#time-format').removeClass('commonEditDate');
        PosnicPro.commonDate();
        if (PosnicPro.sales.applySaleDateLock) { PosnicPro.sales.applySaleDateLock(); }
        $('#v-pills-dashboard-tab,.sales_new_shortcut').addClass('active');
        $('#v-pills-dashboard').addClass('show active');
        $('.vertical-menu li a#view_touchsales_page').addClass('active');
        $("#time-format").attr('readOnly', 'true');
        $("#time-format").prop('disabled', false);
        $('.payment_detail').removeClass('active')
        $('.payment_mode').removeClass('active');
        // Fresh sessions have no cached preference yet. Follow the branch default
        // so the cashier can enter payment before a partial amount is validated.
        if (PosnicPro.local.get('balance_view') !== 'false') {
            $(".infobar-settings-sidebar-overlay").css({ "background": "transparent", "position": "initial" });
            $("#infobar-settings-sidebar-tender-details").removeClass("sidebarview");
            $('.salesBalanceAmount').show();
            $('#sales_save_button').hide();
        } else {
            $('.salesBalanceAmount').hide();
            $('#sales_save_button').show();
        }

        // Bind dine type toggle handler (Dine-in / Take away)
        $(document).off('change.dineType', 'input[name="dine_type"]').on('change.dineType', 'input[name="dine_type"]', function () {
            var value = $(this).val() || 'Dine-in';
            PosnicPro.sales.dineType = value;
            $('#sale_dine_type').val(value);
            PosnicPro.sales.calculation.extraDiscoundCalculation();
        });

        PosnicPro.sales.recentMenu.recentSalesTabDetails();
        const pickedItem = PosnicPro.palette?.takeItem('sales/new');
        if (pickedItem) PosnicPro.sales.itemsMenu.addToLineItemsList(pickedItem.id);
        $("#paymentreturnhistory").hide();
        var loader = $(".loader-sales-balance");
        loader.find(".loadingSpinner:first").remove(); 
    },
    showEdit: function (id) {
        // ✅ Reset submission flag when opening edit sale
        PosnicPro.sales.submissionInProgress = false;
        $("#save_btn").prop('disabled', false);
        $("#save_submit").removeClass('disabled');
        
        if (PosnicPro.sales.saleProcess !== 'KOT') {
            PosnicPro.sales.saleProcess = 'edit';
        }
        PosnicPro.kotorder.kotHideShow();

        $('#percentIcon, #rupeeIcon').css('pointer-events', 'auto').css('opacity', '1');
        PosnicPro.sales.defaultCustomer = false;
        $('[data-toggle="tooltip"]').tooltip("hide");
        $('#sales_new_items_table tbody').html('');

        $('#time-format').removeClass('commonDate');
        $('#time-format').addClass('commonEditDate');
        $("#sales-text-change").html('<lang class="lang_edit_sale">Edit Sale</lang>');
        $(".sale_table_head_hide").text('');
        $(".sale_table_head_text").text(PosnicPro.i18n.t('lang_action', 'Action'));
        $('.return_sale_only_show').hide();
        $("#viewtest,#payment_id").show();
        $('#table_return_page,#table_sale_page').find('table').removeAttr('id');
        $('#sales_table').find('table').attr('id', 'sales_new_items_table');
        (PosnicPro.local.get('gst_action') === 'enable') ? $('.indian-gstr').show() : $('.indian-gstr').hide();
        // For KOT History payment-only flow, do not collapse/expand the main
        // layout sidebar. This keeps the current page (KOT History) visible
        // behind the tender popup and avoids a sidebar flicker.
        if (!(PosnicPro.sales.kotPaymentMode === true && PosnicPro.sales.paymentOnlyMode === true)) {
            PosnicPro.collapseMenuForWorkspace();
        }
        $('#sale_return_view_list').remove();
        $('#v-pills-dashboard-tab').addClass('active');
        $('#v-pills-dashboard').addClass('show active');

        $("#refund_pay_total,#refund_sub_total,#refund_pay_hide,#refund_sub_hide").hide();
        $(".save_return_submit,#sub_hide,#sub_total_hide,#pay_hide,#pay_total_hide").show();
        $("#payment_note").show();
        $("#items_view_hide").css("display", "block");
        $("#return_view_hide,#check_button,#return_button,#button_return").css("display", "none");
        PosnicPro.sales.recentMenu.recentSalesTabDetails();
        if (PosnicPro.sales.saleProcess === 'KOT') {
            $('.salesBalanceAmount').hide();
            $('#sales_save_button').show();
        }
        PosnicPro.sales.view.showSalesEditPage(id);

        $("#time-format").attr('readOnly', 'true');
        $("#time-format").prop('disabled', true);
        $("#paymentreturnhistory").hide();
        var loader = $(".loader-sales-balance");
        loader.find(".loadingSpinner:first").remove();
    },
    showDelete: function (id) {
        if (!PosnicPro.authority.installationOwner(PosnicPro.local.get('usertype')) || PosnicPro.local.get('allow_sale_hard_delete') !== 'true') {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_sale_hard_delete_disabled', 'Hard delete of sales is disabled in Sales settings'));
            return;
        }
        const dialog = $('#delete_modal');
        if (dialog.is(':visible')) return;
        const bill = PosnicPro.sales._removalBill;
        if (dialog.length && bill && bill.id === String(id) && bill.branch === PosnicPro.local.get('branch_id_set')) {
            PosnicPro.sales.reviewRemoval(dialog, bill);
        }
        PosnicPro.deleteTableRowData(id, 'sales');
        $('.removeText').text(PosnicPro.i18n.t('lang_sale_hard_delete_confirm', 'Hard delete removes this sale from Sales History and moves its data to Recycle Bin.') + ' ' + PosnicPro.i18n.t('lang_sale_delete_stock_warning', 'Stock will be added back for inventory-tracked items. Untracked items are not changed.'));
    },
    reviewRemoval: function (dialog, bill) {
        const t = (key, fallback) => PosnicPro.i18n.t(key, fallback);
        const title = dialog.find('.modal-title');
        const body = dialog.find('.modal-body');
        const cancel = dialog.find('.modal-footer [data-dismiss]');
        const remove = dialog.find('.modal-footer [onclick]');
        const original = [title, body, cancel, remove].map(el => el.contents().detach());
        const label = t('lang_delete_sale', 'Delete sale');
        title.text(label);
        dialog.attr({'aria-label': label, 'aria-describedby': 'sale-removal-summary'});
        const summary = $('<div id="sale-removal-summary">').appendTo(body);
        const heading = $('<h5>').appendTo(summary);
        $('<bdi>').text(bill.number || bill.id).appendTo(heading);
        if (bill.customer) $('<bdi>').text(bill.customer).prepend(' · ').appendTo(heading);
        if (Number.isFinite(bill.credit) && bill.credit > 0) {
            const digits = Number.isInteger(bill.digits) && bill.digits >= 0 && bill.digits <= 6
                ? bill.digits : PosnicPro.sales.currencyDigits;
            const amount = bill.credit.toLocaleString(document.documentElement.lang || undefined,
                {minimumFractionDigits: digits, maximumFractionDigits: digits});
            const row = $('<p class="border rounded p-2">').text(t('lang_wallet_balance_3', 'Wallet balance') + ' ').appendTo(summary);
            $('<bdi dir="ltr" class="font-weight-bold">').text('+ ' + [bill.currency, amount].filter(Boolean).join(' ')).appendTo(row);
        }
        $('<p class="removeText">').appendTo(summary);
        $('<div>').text(t('lang_related_transactions_will_also_be_deleted', 'Related transactions will also be deleted.')).appendTo(summary);
        cancel.removeClass('btn-outline-danger').addClass('btn-outline-dark').text(t('lang_cancel', 'Cancel'));
        remove.removeClass('btn-outline-primary').addClass('btn-danger').text(label);
        dialog.one('shown.bs.modal', () => cancel.trigger('focus'));
        dialog.one('hidden.bs.modal', () => {
            dialog.removeAttr('aria-label aria-describedby');
            [title, body, cancel, remove].forEach((el, i) => el.empty().append(original[i]));
            cancel.removeClass('btn-outline-dark').addClass('btn-outline-danger');
            remove.removeClass('btn-danger').addClass('btn-outline-primary');
            if (!PosnicPro.callbackRegistry?.confirmed && PosnicPro.sales._openDocId === bill.id) {
                $('#sales_doc .btn-group:has([data-access="delete"]) > .dropdown-toggle').trigger('focus');
            }
        });
    },
    showPdf: function (id) {
        PosnicPro.sales.view.salesPdf(id);
    },
    showPrint: function (id) {
        PosnicPro.sales.view.printSale(id, 'sale');
    },
    showPayment: function (id) {
        // Payment-only flow from Sales history (â‚¹ / dollar icon)
        // Mark we are in payment-only mode and reuse the normal Edit flow to load
        // the sale page and items. Once the edit data is ready, we will open the
        // tender screen from recentMenu.editItems.
        PosnicPro.sales.paymentOnlyMode = true;
        PosnicPro.sales.originalSaleData = null;
        PosnicPro.sales.defaultCustomer = false;
        PosnicPro.sales.refundSaleAction = false;
        PosnicPro.sales.recentSaleAction = false;

        // Update URL to mimic viewing this sale (#/sales/{id}) without
        // triggering Crossroads routes.
        if (typeof hasher !== 'undefined') {
            try {
                hasher.changed.active = false;
                hasher.replaceHash('sales/' + id);
                hasher.changed.active = true;
            } catch (e) {
                // ignore hash errors, continue payment flow
            }
        }

        // Delegate to existing edit logic so UI, totals and line items are all
        // initialized consistently.
        PosnicPro.sales.showEdit(id);
    },
    openReceiptChannel: function (button) {
        const group = $(button).closest('.sale-done-actions');
        const print = group.find('.printSalesReceipt');
        const id = print.data('sale-id');
        const channel = button.dataset.receiptChannel;
        if (!id || group.data('loadingReceipt') || PosnicPro.sales.receiptSending) return;
        PosnicPro.sales.saleDoneTimer.hold();
        const url = 'messaging/receipts/' + encodeURIComponent(id) + '/' + channel;
        const controls = group.find('[data-receipt-channel]');
        group.data('loadingReceipt', true);
        controls.prop('disabled', true);
        function ready() {
            group.removeData('loadingReceipt');
            controls.prop('disabled', false);
            return button.isConnected && print.data('sale-id') === id && group.is(':visible');
        }
        function failed(xhr) {
            PosnicPro.alert('error', xhr?.responseJSON?.message || xhr?.message ||
                PosnicPro.i18n.t('lang_could_not_load_this_receipt_no_message_was', 'Could not load this receipt. No message was sent.'));
        }
        PosnicPro.get({ url: url }, function (response) {
            if (!ready()) return;
            if (response.type !== 'success' || !response.data) return failed(response);
            const { to, number, country, preview } = response.data;
            const demoText = PosnicPro.i18n.t('lang_demo_receipt_preview', 'Demo preview. Sending is disabled.');
            if (channel === 'email') {
                swal({
                    title: PosnicPro.i18n.t('lang_email_this_bill', 'Email this bill'),
                    text: preview ? number + ' · ' + demoText : number, showConfirmButton: !preview, input: 'email', inputValue: to || '', inputPlaceholder: 'customer@example.com',
                    showCancelButton: true, confirmButtonText: PosnicPro.i18n.t('lang_send', 'Send')
                }).then(function (result) {
                    if (preview || !result || result.dismiss || print.data('sale-id') !== id) return;
                    const email = String(typeof result === 'string' ? result : result.value || '').trim();
                    if (!email) return PosnicPro.alert('warning', PosnicPro.i18n.t('lang_no_email_address_to_send_to', 'No email address to send to.'));
                    PosnicPro.sales.receiptSending = true;
                    function done() { PosnicPro.sales.receiptSending = false; }
                    PosnicPro.post({ url: url, data: JSON.stringify({ email: email }) }, function (r) {
                        done();
                        PosnicPro.alert(r.type, r.message);
                    }, function (xhr) {
                        done();
                        PosnicPro.alert('error', xhr.responseJSON?.message || 'Could not confirm email submission. Check before retrying.');
                    });
                }).catch(function () { /* cancelled */ });
                return;
            }
            if (channel === 'whatsapp') {
                PosnicPro.sales.showWhatsAppReceipt(id, to, '', number);
            } else {
                PosnicPro.sales.showSMS(id, to, '');
            }
            $('#sms_form').data('receipt-url', url);
            if (preview) {
                $('#sms_form :submit').prop('disabled', true);
                $('<p class="receipt-preview-note text-muted mx-3"></p>').text(demoText).prependTo('#sms_form');
            }
            const phone = sendSms.cust_phone;
            if (phone) {
                phone.setNumber('');
                if (window.intlTelInputGlobals?.getCountryData().some(row => row.iso2 === country.toLowerCase())) phone.setCountry(country.toLowerCase());
                phone.setNumber(to || '');
            }
        }, function (xhr) { if (ready()) failed(xhr); });
    },
    // Direct Save skips the tender card. Use the empty cart row so starting
    // another bill removes the old actions and invalidates late previews.
    showSavedReceipt: function (sale) {
        if (!sale.sales_id || PosnicPro.local.get('balance_view') !== 'false') return;
        const cell = $('#sales_new_items_tbody .sales_new_tablerow_content_area td').first();
        const source = $('#newsalespage .sale-done-actions');
        const channels = source.find('.sale-done-send');
        if (!cell.length || !channels.length || channels.prop('hidden')) return;
        const title = PosnicPro.i18n.t('lang_receipt_title', 'Receipt') + ' ' + (sale.sale_number || '');
        const print = source.find('.printSalesReceipt').clone().data('sale-id', sale.sales_id);
        const controls = $('<div class="sale-done-actions p-3 text-center"></div>');
        controls.append($('<strong></strong>').text(title), print, channels.clone().find('button').prop('disabled', false).end());
        cell.empty().append(controls);
    },
    showWhatsapp: function (id) {
        PosnicPro.get('sales/' + id, function (response) {
            if (!response || response.type !== 'success' || !response.data) {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_load_this_receipt_no_message_was', 'Could not load this receipt. No message was sent.'));
                return;
            }
            var sale = response.data;
            PosnicPro.sales.showWhatsAppReceipt(id, sale.customer_phone || '', sale.customer_name || '', sale.sales_id);
        });
    },
    /*
     * Permanent invoice link (built like quotes): the server renders the
     * PDF once, parks it under an unguessable S3 key, and the same URL
     * answers forever. With a callback, hands the URL over (or null);
     * without one, copies it to the clipboard.
     */
    invoiceLink: function (id, then) {
        PosnicPro.post({ url: 'sales/' + id + '/invoiceLink', data: JSON.stringify({}) }, function (r) {
            var url = r && r.data && r.data.url;
            if (r.type !== 'success' || !url) {
                PosnicPro.alert(r.type === 'success' ? 'error' : r.type, r.message || 'Could not create the link');
                if (then) { then(null); }
                return;
            }
            if (then) { then(url); return; }
            var copied = function () { PosnicPro.alert('success', 'Invoice link copied - it works forever. ' + url); };
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(url).then(copied, function () { window.prompt('Copy the invoice link:', url); });
            } else {
                window.prompt('Copy the invoice link:', url);
            }
        }, function (xhr) {
            var resp = {}; try { resp = JSON.parse(xhr.responseText); } catch (e) { /* plain */ }
            PosnicPro.alert('warning', resp.message || 'Could not create the link');
            if (then) { then(null); }
        });
    },
    /* Link-first WhatsApp, like quotes: the message carries the invoice
       URL; servers without S3 fall back to the classic text summary. */
    whatsappSaleLink: function (id, billNo, total) {
        var shop = PosnicPro.local.get('branchname') || 'Our shop';
        PosnicPro.sales.invoiceLink(id, function (url) {
            if (!url) { PosnicPro.sales.showWhatsapp(id); return; }
            var msg = 'Invoice ' + (billNo || '') + ' from ' + shop
                + (total ? '\nTotal: ' + total : '')
                + '\n\nView or download your invoice:\n' + url;
            window.open('https://wa.me/?text=' + encodeURIComponent(msg), '_blank');
        });
    },
    showSMS: function (id, phone, name) {
        $('#sms_form').removeData('receipt-url');
        $('#sms_form .receipt-preview-note').remove();
        $('#sms_form :submit').prop('disabled', !!PosnicPro.sales.receiptSending);
        $('#smsModal .modal-dialog').addClass('modal-sm');
        $('#sms_form').data('message-channel', 'sms');
        $('#whatsapp_template_group').remove();
        $('#whatsapp_receipt_message_group').remove();
        $('#smsModal .modal-title .lang_autosmsaftersales_title').text(PosnicPro.i18n.t('lang_autosmsaftersales_title', 'SMS Receipt'));
        $('#customer_sms_message').val('');
        $('#smsModal').modal('show');
        $('#customer_sms_id').val(id);
        $('#customer_sms_phone').val(phone);
        $('#customer_sms_name').val(name);
        $('#customer_sms_fullphone').val(phone);
    },
    
    showWhatsAppReceipt: function (id, phone, name, number) {
        $('#sms_form').removeData('receipt-url');
        $('#sms_form .receipt-preview-note').remove();
        $('#sms_form :submit').prop('disabled', !!PosnicPro.sales.receiptSending);
        $('#smsModal .modal-dialog').removeClass('modal-sm');
        
        // Store sale ID for template variable replacement
        PosnicPro.sales.currentSaleId = id;
        $('#whatsapp_receipt_message_group, #whatsapp_template_group').remove();
        const t = (key, fallback) => PosnicPro.i18n.t(key, fallback);
        const group = $('<div id="whatsapp_receipt_message_group" class="px-3 pb-3"></div>');
        const file = $('<div class="d-flex align-items-center border rounded p-3 mb-3"></div>');
        const title = $('<strong class="d-block" style="overflow-wrap:anywhere"></strong>')
            .text(t('lang_invoice','Invoice') + (number ? ' #' + number : '') + ' · PDF');
        const method = $('<small class="text-muted d-block" role="status"></small>')
            .text(t('lang_invoice_attachment','PDF attachment') + ' / ' + t('lang_invoice_pdf_link','PDF download link'));
        file.append($('<i class="fa fa-file-pdf-o fa-2x text-danger mr-3" aria-hidden="true"></i>'),
            $('<div style="min-width:0"></div>').append(title, method));
        const caption = $('<textarea id="customer_sms_message" class="form-control" rows="2" maxlength="1024" dir="auto"></textarea>')
            .val(t('lang_invoice_caption','Thank you for your purchase! Here is your invoice.'));
        group.append(file, $('<label for="customer_sms_message"></label>').text(t('lang_receipt_message','Receipt message')), caption);
        $('#sms_form .modal-footer').before(group);
        $('#smsModal').modal('show');
        $('#smsModal .modal-title .lang_autosmsaftersales_title').text(PosnicPro.i18n.t('lang_autowhatsappaftersales_title', 'WhatsApp Receipt'));
        $('#customer_sms_id').val(id);
        $('#customer_sms_phone').val(phone);
        $('#customer_sms_name').val(name);
        $('#customer_sms_fullphone').val(phone);
        
        $('#sms_form').data('message-channel', 'whatsapp');
        // Add template selection to WhatsApp receipt modal
        this.addTemplateSelectionToModal(id);
        $('#customer_sms_phone').val(phone);
        $('#customer_sms_name').val(name);
        $('#customer_sms_fullphone').val(phone);
        
        // Keep one form and one submit handler when switching delivery channels.
        $('#sms_form').data('message-channel', 'whatsapp');
    },

    /**
     * Add template selection to WhatsApp receipt modal
     */
    addTemplateSelectionToModal: function(saleId) {
        const group = $('#whatsapp_receipt_message_group');
        const caption = $('#customer_sms_message');
        const t = (key, fallback) => PosnicPro.i18n.t(key, fallback);
        let version = 0;
        const pending = busy => group.attr('aria-busy', String(busy));
        pending(true);
        caption.on('input', () => {
            version++;
            pending(false);
            group.find('summary').text(t('lang_use_template_optional','Use Template (Optional)'));
            $('#whatsapp_receipt_template').val('');
        });
        PosnicPro.get({ url: 'whatsapp/getTemplates?receipt=1' }, (response) => {
            pending(false);
            if (!group[0]?.isConnected || $('#sms_form').data('message-channel') !== 'whatsapp' ||
                PosnicPro.sales.currentSaleId !== saleId || response?.type !== 'success') return;
            if (response.receiptDelivery) group.find('[role=status]').text(response.receiptDelivery === 'link'
                ? t('lang_invoice_pdf_link','PDF download link')
                : t('lang_invoice_attachment','PDF attachment'));
            const options = (response.data || []).filter(row => row.is_active !== false &&
                ['sales_receipt', 'general'].includes(row.template_type) && row.message?.trim() &&
                !row.message.includes('{items_list}'));
            if (!options.length) return;

            // Keep the invoice separate. Templates supply just the accompanying caption.
            const panel = $('<details id="whatsapp_template_group" class="mt-2"></details>');
            const toggle = $('<summary class="text-primary" style="cursor:pointer"></summary>')
                .text(t('lang_use_template_optional','Use Template (Optional)'));
            const search = $('<input type="search" class="form-control my-2" autocomplete="off">')
                .attr({'aria-label': t('lang_search','Search'), placeholder: t('lang_search','Search')});
            const list = $('<div class="list-group" style="max-height:9rem;overflow:auto"></div>');
            const selected = $('<input type="hidden" id="whatsapp_receipt_template">');
            const draft = t('lang_invoice_caption','Thank you for your purchase! Here is your invoice.');
            const preferred = options.find(row => row._id === response.receiptDefault);
            const choose = row => {
                const token = ++version;
                const current = () => group[0]?.isConnected && token === version && PosnicPro.sales.currentSaleId === saleId;
                const apply = text => {
                    if (!current()) return;
                    pending(false);
                    selected.val(row?._id || '');
                    caption.val(text);
                    toggle.text(row ? row.name : t('lang_use_template_optional','Use Template (Optional)'));
                };
                const failed = () => {
                    if (!current()) return;
                    pending(false);
                    PosnicPro.alert('warning', t('lang_could_not_load_this_receipt_no_message_was','Could not load this receipt. No message was sent.'));
                };
                if (!row || !/[{}]/.test(row.message)) return apply(row?.message || draft);
                pending(true);
                PosnicPro.post({url:'whatsapp/getSalesReceiptTemplate', data:JSON.stringify({
                    invoice_caption:true, sale_id:saleId, template_id:row._id
                })}, result => result?.type === 'success' && result.data?.message ? apply(result.data.message) : failed(), failed);
            };
            const close = () => { panel.prop('open', false); toggle.trigger('focus'); };
            const render = () => {
                list.empty();
                const query = search.val().trim().toLocaleLowerCase();
                const label = t('lang_default','Default') + (preferred ? ' · ' + preferred.name : '');
                for (const row of [{name:label}, ...options.filter(option => option !== preferred)]) {
                    if (!row.name.toLocaleLowerCase().includes(query)) continue;
                    $('<button type="button" class="list-group-item list-group-item-action py-2"></button>')
                        .text(row.name).on('click', () => {
                            choose(row._id ? row : preferred);
                            close();
                        }).appendTo(list);
                }
                if (!list.children().length) list.append($('<small role="status"></small>').text(t('lang_no_records','No Records')));
            };
            search.on('input', render);
            panel.append(toggle, search, list, selected).on('toggle', () => {
                if (panel.prop('open')) { search.val(''); render(); search.trigger('focus'); }
            }).on('keydown', event => {
                if (!panel.prop('open')) return;
                const buttons = list.find('button');
                const index = buttons.index(event.target);
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
                if (event.key === 'Enter' && event.target === search[0]) { event.preventDefault(); buttons.first().trigger('click'); }
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    event.preventDefault();
                    const next = index + (event.key === 'ArrowDown' ? 1 : -1);
                    (next < 0 ? search : buttons.eq(Math.min(next, buttons.length - 1))).trigger('focus');
                }
            });
            group.append(panel);
            if (!version && preferred) choose(preferred);
        }, () => pending(false));
    },
    showReturnPrint: function (id) {
        PosnicPro.kotorder.kotHideShow();
        PosnicPro.sales.view.returnPrintSales(id);
    },
    showHold: function (id) {
        PosnicPro.kotorder.kotHideShow();
        // Payment state is set after the saved sale loads, not on a timer.
        PosnicPro.sales.defaultCustomer = false;
        $('[data-toggle="tooltip"]').tooltip("hide");
        $('#time-format').removeClass('commonDate');
        $('#time-format').addClass('commonEditDate');
        $(".sale_table_head_hide").text('');
        $(".sale_table_head_text").text(PosnicPro.i18n.t('lang_action', 'Action'));
        $('.return_sale_only_show').hide();
        $("#viewtest,#payment_id").show();
        $('#table_return_page,#table_sale_page').find('table').removeAttr('id');
        $('#sales_table').find('table').attr('id', 'sales_new_items_table');
        (PosnicPro.local.get('gst_action') === 'enable') ? $('.indian-gstr').show() : $('.indian-gstr').hide();
        PosnicPro.collapseMenuForWorkspace();
        $('#sale_return_view_list').remove();
        $('#v-pills-dashboard-tab').addClass('active');
        $('#v-pills-dashboard').addClass('show active');
        $("#refund_pay_total,#refund_sub_total,#refund_pay_hide,#refund_sub_hide").hide();
        $(".save_return_submit,#sub_hide,#sub_total_hide,#pay_hide,#pay_total_hide").show();
        $("#payment_note").show();
        $("#items_view_hide").css("display", "block");
        $("#return_view_hide,#check_button,#return_button,#button_return").css("display", "none");
        PosnicPro.sales.recentMenu.recentSalesTabDetails();
        PosnicPro.sales.showSalesHoldPage(id);
        // After retrieving a parked sale, jump to the Items tab - the cashier's
        // next step is almost always to add more items, not stay on Recent Sales.
        $('#home-tab-justified').trigger('click');
        $("#time-format").attr('readOnly', 'true');
        $("#paymentreturnhistory").hide();
        var loader = $(".loader-sales-balance");
        loader.find(".loadingSpinner:first").remove();
    },
    showSalesHoldPage: function (id) {
        PosnicPro.sales.view.showSalesEditPage(id, { parkedOnly: true });
    },
    /* #/sales/<id>: the invoice opens in the right pane - never a popup. */
    showDetails: function (id) {
        var self = PosnicPro.sales;
        if (self._openDocId === String(id) && $('#sales_detail_card').is(':visible')) { return; }
        PosnicPro.sales.showDataTablePage._chromeOnly = true;
        try { PosnicPro.sales._historyChrome(); } finally { PosnicPro.sales.showDataTablePage._chromeOnly = false; }
        self.loadHistory(1);
        self.openDoc(id);
    },
    viewSaleDetails: function (id) {
        PosnicPro.sales.showDetails(id);
    },
    _historyChrome: function () {
        PosnicPro.HideSideBarModal();
        $('.page_loader,#osk-container').hide();
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $('.vertical-menu li a').removeClass('active');
        $('#v-pills-dashboard-tab,#view_sales_page').addClass('active');
        $('#v-pills-dashboard').addClass('show active');
        $('.page-title-box,#sales,#view_sales_table,#showsalesbody').show();
    },
    showDataTablePage: function () {
        PosnicPro.sales.recentSaleAction = false;
        var loader = $(".loader-table-sale");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.dashboard.datePicker();
        PosnicPro.HideSideBarModal();
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $(".vertical-layout").removeClass("toggle-menu");
        $(".vertical-menu li a").removeClass("active");
        $('#v-pills-dashboard-tab,#view_sales_page').addClass('active');
        $('#v-pills-dashboard').addClass('show active');
        $('.page_loader,#osk-container,#closeSaleButton,#closeEditButton').hide();
        $('.page-title-box,#sales,#view_sales_table,#showsalesbody').show();
        $('#view_sales_per_page').closest('.form-group').show();
        $('.card.m-b-30.sales_header .ecommerce-pagination').closest('.card.m-b-30').show();
        PosnicPro.sales.mountHistoryFilters();
        PosnicPro.sales.mountRestaurantHistory();
        var scope = PosnicPro.sales.assistHistoryScope;
        delete PosnicPro.sales.assistHistoryScope;
        if (scope && scope.branch_id === String(PosnicPro.local.get('branch_id_set'))) {
            var mounted = PosnicPro.listFilter._mounted.sales;
            PosnicPro.sales._saleFacets = {};
            $('#sales_history_staff, #sales_history_device, #sales_history_source, #sales_history_source_search, #sales_history_table, #sales_history_period').val('').removeData('filterValue');
            $('#sales_history_table, #sales_history_period').trigger('change.select2');
            mounted.state = { search:'', field:'all', exact:false, preset:scope.from?'custom':'all', from:scope.from?new Date(scope.from):null, to:new Date(scope.to), extra:{} };
            PosnicPro.listFilter.render('sales');
        }
        var resume = PosnicPro.sales._returnToBill;
        delete PosnicPro.sales._returnToBill;
        if (scope || (resume && resume.outlet !== PosnicPro.local.get('branch_id_set'))) resume = null;
        PosnicPro.sales.closeDoc();
        PosnicPro.sales.loadHistory(resume ? resume.page : 1, resume);
        $('#image_sidebar_dashboard,#image_sidebar_newsale').hide();
        $('.dashboard_img_menu').hide();
        $('#image_sidebar_salehistry').show();
        var loader = $(".loader-sales-balance");
        loader.find(".loadingSpinner:first").remove();
    },
    /*
     * The shared filter bar on Sales History - the same one the item list and
     * quotes use.
     *
     * It writes into data('filters') and calls the same salesTable, so the
     * endpoint keeps taking the blob it always took. salesTable then re-applies
     * its own sale_process $ne rule on top, which is why this must NOT set that
     * key: the KOT exclusion belongs to the list, not to what anybody filtered,
     * and a bar that wrote it would have the two arguing over one field.
     *
     * Named mountHistoryFilters rather than mountFilters because
     * PosnicPro.sales also owns the quote list, which mounts its own bar under
     * a different key - two things called mountFilters on one namespace is a
     * coin toss for whoever reads it next.
     */
    mountHistoryFilters: function () {
        if (!$('#sales_filter_panel').length) { return; }
        PosnicPro.listFilter.mount({
            onRefresh: function () { return PosnicPro.sales.loadHistory(); },
            key: 'sales',
            onClear: function () { PosnicPro.sales._saleFacets = {}; },
            primaryControls: function (row, state, filterButton) {
                var self = PosnicPro.sales;
                self._saleFacets = self._saleFacets || {};
                var scope = [PosnicPro.local.get('branch_id_set'),PosnicPro.local.get('userid')].join('/');
                if (self._facetScope !== scope) self._saleFacets = {};
                self._facetScope = scope;
                var facets = self._saleFacets;
                function group(key, label, control) {
                    var box = $('<div class="sales-filter-field">').insertBefore(control);
                    var id = 'sales_filter_' + key;
                    var field = control.is('select,input') ? control : control.find('select,input').first();
                    field.attr('id', id);
                    $('<label>').attr('for', id).text(label).appendTo(box);
                    return box.append(control);
                }
                var query = group('query', 'Search sales', row.find('.lf-search')).addClass('sales-query-group');
                query.find('input').attr('type','search');
                group('field', 'Search in', row.find('.lf-field'));
                var date = group('date', 'Sale date', row.find('.lf-preset-wrap')).addClass('sales-date-group');
                var quick = $('#sales_quick_controls').empty();
                var dialog = document.getElementById('sales_filter_dialog');
                var slot = PosnicPro.listFilter.searchBar(quick, filterButton, PosnicPro.i18n.t('lang_filter_sales','Filter sales'));
                var exact = row.find('.lf-exact');
                function placeControls() {
                    PosnicPro.listFilter.queryHint(query.find('.lf-q'), 'sales', !dialog.open);
                    if (dialog.open) { row.prepend(query, date); query.append(exact); }
                    else { row.append(exact); quick.prepend(date); slot.append(query); }
                }
                $(dialog).off('.salesControls').on('salesOpen.salesControls close.salesControls', placeControls);
                placeControls();
                ['seller', 'customer'].forEach(function (key) {
                    var label = key === 'seller' ? PosnicPro.i18n.t('lang_sold_by', 'Sold by') : PosnicPro.i18n.t('lang_newcustomer_title', 'Customer');
                    var input = $('<input type="text" autocomplete="off" class="form-control form-control-sm">')
                        .attr('placeholder', key === 'seller' ? PosnicPro.i18n.t('lang_all_sellers', 'All sellers') : PosnicPro.i18n.t('lang_all_customers', 'All customers'))
                        .val(facets[key]?.label || '').appendTo(row);
                    var box = group(key, label, input);
                    var clear = $('<button type="button" class="sales-facet-clear">&times;</button>')
                        .attr('aria-label', 'Clear ' + label).appendTo(box).toggle(!!facets[key])
                        .on('click', function () { input.val('').trigger('input').trigger('focus'); });
                    if (key === 'seller') {
                        $('<button type="button" class="sales-mine"><lang class="lang_my_sales">My sales</lang></button>').prependTo(box)
                            .toggle(facets.seller?.id !== 'me').on('click', function () {
                                facets.seller = {id:'me',label:PosnicPro.i18n.t('lang_my_sales', 'My sales')};
                                input.val('My sales'); clear.show(); $(this).hide(); self.loadHistory(1);
                            });
                    }
                    if (typeof input.autocomplete !== 'function') { input.prop('disabled', true); return; }
                    input.autocomplete({
                        appendTo:box, minChars:0, deferRequestBy:200, triggerSelectOnValidInput:false,
                        lookup: function (query, done) {
                            PosnicPro.get({url:'sales/historyFilterOptions', data:{field:key, query:query}}, function(r) {
                                done({suggestions:(r.data || []).map(function(o){return {value:o.label,data:o.value};})});
                            }, function(){done({suggestions:[]});});
                        },
                        onSelect: function(choice){
                            facets[key] = {id:choice.data,label:choice.value}; clear.show(); box.find('.sales-mine').show();
                            self.loadHistory(1);
                        }
                    });
                    input.on('focus',function(){input.autocomplete('getSuggestions',this.value);})
                        .on('input',function(){if(!this.value && facets[key]) {delete facets[key];clear.hide();box.find('.sales-mine').show();self.loadHistory(1);}});
                });
                var tender = $('<select aria-label="Payment method" data-t-aria-label="lang_payment_method" class="form-control form-control-sm lf-primary">').appendTo(row);
                [['', 'lang_payment_method', 'Payment method'], ['Cash', 'lang_cash_title', 'Cash'],
                    ['Card', 'lang_card', 'Card'], ['UPI', 'lang_upi', 'UPI']].forEach(function (option) {
                    var item = $('<option>').val(option[0]).text(PosnicPro.i18n.t(option[1], option[2]));
                    if (option[0] === 'UPI') item.addClass('branch-upi');
                    tender.append(item);
                });
                if (PosnicPro.settings && PosnicPro.settings.refreshRegionalPayments) {
                    PosnicPro.settings.refreshRegionalPayments(tender);
                } else {
                    tender.find('.branch-upi').prop('hidden', true).prop('disabled', true);
                }
                if (tender.find('.branch-upi').prop('disabled') && facets.tender === 'UPI') delete facets.tender;
                tender.val(facets.tender || '').on('change',function(){facets.tender=this.value;self.loadHistory(1);});
                group('tender', 'Payment method', tender);
            },
            defaultPreset: 'today',
            rows: '#sales_list_rows',
            container: '#sales_filter_search',
            suggestionContainer: '#sales_filter_scope',
            button: '#sales_filter_btn',
            searchPlaceholder: PosnicPro.i18n.t('lang_search_sale_records', 'Search sales by bill number, customer or phone'),
            dateField: PosnicPro.i18n.t('lang_date_title', 'Date'),
            searchFields: [
                { value: 'all', label: PosnicPro.i18n.t('lang_all_fields', 'All fields') },
                { value: 'sales_id', label: PosnicPro.i18n.t('lang_bill_no', 'Bill no') },
                { value: 'customer_name', label: PosnicPro.i18n.t('lang_newcustomer_title', 'Customer') },
                { value: 'customer_phone', label: PosnicPro.i18n.t('lang_phone_title', 'Phone') }
            ],
            /* Suggestions come from the customers this till already uses. */
            typeahead: 'customer',
            typeaheadField: 'customer_name',
            onChange: function () { PosnicPro.sales.loadHistory(1); }
        });
        PosnicPro.listSort.mount('sales', {
            options: [
                { v: 'date_desc', l: PosnicPro.i18n.t('lang_sale_time_newest', 'Sale date & time: newest first'), i: 'clock' },
                { v: 'date_asc', l: PosnicPro.i18n.t('lang_sale_time_oldest', 'Sale date & time: oldest first'), i: 'rotate-ccw' },
                { v: 'recent', l: PosnicPro.i18n.t('lang_order_created_newest', 'Order created: newest first'), i: 'clock' },
                { v: 'updated_desc', l: PosnicPro.i18n.t('lang_updated_newest', 'Last updated: newest first'), i: 'clock' },
                { v: 'total_desc', l: PosnicPro.i18n.t('lang_highest_bill_first', 'Highest bill first'), i: 'arrow-down' },
                { v: 'total_asc', l: PosnicPro.i18n.t('lang_lowest_bill_first', 'Lowest bill first'), i: 'arrow-up' },
                { v: 'items_desc', l: PosnicPro.i18n.t('lang_most_items_first', 'Most items first'), i: 'layers' }
            ],
            onChange: function () { PosnicPro.sales.loadHistory(1); }
        });
    },

    mountRestaurantHistory: function () {
        var enabled = PosnicPro.local.get('table_options') === 'enable';
        $('#sales_restaurant_filters').css('display', enabled ? 'flex' : 'none');
        if (!enabled) { $('#sales_history_table, #sales_history_period').val('').trigger('change.select2'); return; }
        var table = $('#sales_history_table'), period = $('#sales_history_period');
        var panel = $('#sales_restaurant_filters');
        var dialog = $('#sales_filter_dialog');
        if ($.fn.select2 && dialog.length) {
            // Keep the search inside the modal and let its results use both columns.
            var results = panel.children('.history-restaurant-results');
            if (!results.length) results = $('<div class="history-restaurant-results">').appendTo(panel);
            table.add(period).each(function () {
                var field = $(this);
                if (field.data('select2')) return;
                var label = field.prev('label').attr('id', this.id + '_label');
                field.select2({
                    width: '100%', dropdownParent: results, minimumResultsForSearch: 0,
                    dir: getComputedStyle(this).direction,
                    language: { noResults: function () { return PosnicPro.i18n.t('lang_no_records', 'No Records'); } }
                });
                var control = field.next('.select2').find('.select2-selection');
                control.attr('aria-labelledby', label.attr('id') + ' ' + control.attr('aria-labelledby'));
                // Select2 pins scrollable ancestors on open. Make space before it does.
                field.on('select2:opening.restaurantPicker', function () {
                    var box = dialog[0].getBoundingClientRect();
                    var controls = panel[0].getBoundingClientRect();
                    var room = Math.min(180, window.innerHeight * 0.24) + 80;
                    var shift = Math.min(controls.top - box.top - 8, controls.bottom + room - box.bottom);
                    if (shift > 0) dialog[0].scrollTop += Math.ceil(shift);
                    // Reserve room for the search input, gap and border inside a short dialog.
                    var available = box.bottom - panel[0].getBoundingClientRect().bottom - 76;
                    var rows = Math.max(2, Math.min(4, Math.floor(available / 44)));
                    results[0].style.setProperty('--history-results-height', (rows * 44) + 'px');
                });
                field.on('select2:open.restaurantPicker', function () {
                    results.find('.select2-search__field').attr({
                        'aria-labelledby': label.attr('id'),
                        placeholder: PosnicPro.i18n.t('lang_search', 'Search')
                    });
                });
            });
            dialog.off('close.restaurantPicker').on('close.restaurantPicker', function () {
                table.add(period).select2('close');
            });
        }
        PosnicPro.get({ url: 'setting/getTableOrderAll' }, function (r) {
            if (r.type !== 'success') return;
            var prior = table.val() || '';
            table.empty().append($('<option>').val('').text(PosnicPro.i18n.t('lang_all_sales', 'All sales')))
                .append($('<option>').val('__tables').text(PosnicPro.i18n.t('lang_tables_only', 'Tables only')));
            (r.data || []).forEach(function (t) { table.append($('<option>').val(t.tableorder_value).text(PosnicPro.i18n.t('lang_table', 'Table') + ' ' + t.tableorder_value)); });
            if (prior && !table.find('option').toArray().some(function (o) { return o.value === prior; })) table.append($('<option>').val(prior).text(prior));
            table.val(prior).trigger('change.select2');
        });
        var failed = function () { $('#sales_history_period_hint').text(PosnicPro.i18n.t('lang_period_load_failed', 'Could not load serving periods. Reopen this page to retry.')); };
        PosnicPro.get({ url: 'sales/servingPeriods', data: { branch: PosnicPro.local.get('branch_id_set') } }, function (r) {
            if (!r || r.type !== 'success') { failed(); return; }
            var parts = r.data.serving_periods || [], prior = period.val() || '';
            period.empty().append($('<option>').val('').text(PosnicPro.i18n.t('lang_all_day', 'All day')));
            parts.forEach(function (p) { period.append($('<option>').val(p.id).text(p.name)); });
            period.val(parts.some(function (p) { return p.id === prior; }) ? prior : '').trigger('change.select2');
            $('#sales_history_period_hint').text(parts.length ? '' : PosnicPro.i18n.t('lang_set_serving_periods', 'Set breakfast, lunch and dinner in Restaurant > Menu.'));
            if (prior && !period.val()) PosnicPro.sales.loadHistory(1);
        }, failed);
        $('#sales_history_table, #sales_history_period').off('change.restaurantHistory').on('change.restaurantHistory', function () { PosnicPro.sales.loadHistory(1); });
        $('#sales_restaurant_reset').off('click.restaurantHistory').on('click.restaurantHistory', function () { $('#sales_history_table, #sales_history_period').val('').trigger('change.select2'); PosnicPro.sales.loadHistory(1); });
    },

    mountProvenanceHistory: function () {
        var settings = {};
        try { settings = JSON.parse(PosnicPro.local.get('general_settings') || '{}') || {}; } catch (_) { }
        var restaurant = PosnicPro.local.get('table_options') === 'enable';
        $('#sales_history_staff_label').text(restaurant ? PosnicPro.i18n.t('lang_restaurant_taken_by', 'Order taken by') : PosnicPro.i18n.t('lang_staff', 'Staff'));
        var sources = [['pos', PosnicPro.i18n.t('lang_pos_counter', 'POS / Counter')]];
        [['module_captain_enable','tableside',PosnicPro.i18n.t('lang_captain_tableside', 'Captain / Tableside')],['module_kiosk_enable','kiosk',PosnicPro.i18n.t('lang_kiosk', 'Kiosk')],['module_online_ordering_enable','online',PosnicPro.i18n.t('lang_online_ordering', 'Online ordering')],['module_messaging_enable','whatsapp',PosnicPro.i18n.t('lang_whatsapp', 'WhatsApp')],['module_delivery_partners_enable','marketplace',PosnicPro.i18n.t('lang_delivery_partners', 'Delivery partners')],['module_webshop_enable','ecommerce',PosnicPro.i18n.t('lang_webshop', 'Webshop')]].forEach(function (entry) {
            if (settings[entry[0]] === true) sources.push([entry[1],entry[2]]);
        });
        var select = $('#sales_history_source'), prior = select.val() || '';
        select.empty().append($('<option>').val('').text(PosnicPro.i18n.t('lang_all_sources', 'All sources')));
        sources.forEach(function (s) { select.append($('<option>').val(s[0]).text(s[1])); });
        select.val(sources.some(function (s) { return s[0] === prior; }) ? prior : '');
        $('#sales_history_source_wrap').toggle(sources.length > 1);
        if (sources.length === 1) select.val('');
        if ($.fn.autocomplete) {
            var sourceSearch = $('#sales_history_source_search');
            if (!sourceSearch.length) {
                sourceSearch = $('<input type="search" id="sales_history_source_search" class="form-control" autocomplete="off" role="combobox" aria-autocomplete="list">').attr('aria-label', PosnicPro.i18n.t('lang_rd_order_source', 'Order source')).insertAfter(select);
                select.hide();
                $('#sales_history_source_wrap').addClass('sales-history-picker');
            }
            sourceSearch.attr('placeholder', PosnicPro.i18n.t('lang_all_sources', 'All sources'));
            if (!sourceSearch.is(':focus') || select.val()) sourceSearch.val(select.val() ? select.find('option:selected').text() : '');
            ['staff', 'device', 'source_search'].forEach(function (field) {
                var input = $('#sales_history_' + field), branch = PosnicPro.local.get('branch_id_set') || '';
                if (input.data('historyBranch') === branch) return;
                if (input.data('historyBranch') !== undefined) { input.autocomplete('dispose'); input.val('').removeData('filterValue'); }
                input.data('historyBranch', branch);
                var request = 0;
                input.autocomplete({
                    appendTo: input.parent(), minChars: 0, deferRequestBy: 180, maxHeight: 264, triggerSelectOnValidInput: false,
                    showNoSuggestionNotice: true, noSuggestionNotice: PosnicPro.i18n.t('lang_no_records', 'No Records'),
                    lookup: function (query, done) {
                        var version = ++request;
                        input.autocomplete('setOptions', { noSuggestionNotice: PosnicPro.i18n.t('lang_no_records', 'No Records') });
                        if (field === 'source_search') {
                            var options = select.find('option').toArray().map(function (o) { return { value:o.value, label:o.text }; });
                            done({ suggestions: options.filter(function (o) { return o.label.toLowerCase().indexOf(query.toLowerCase()) !== -1; }).map(function (o) { return { value:o.label, data:o.value }; }) }); return;
                        }
                        PosnicPro.get({ url: 'sales/historyFilterOptions', data: { branch: branch, field: field, query: query } }, function (r) {
                            if (version !== request || input.data('historyBranch') !== branch) return;
                            if (!r || r.type !== 'success') input.autocomplete('setOptions', { noSuggestionNotice: PosnicPro.i18n.t('lang_desktop_retry', 'Try again') });
                            var options = r && r.type === 'success' && Array.isArray(r.data) ? r.data : [];
                            done({ suggestions: options.map(function (o) { return { value: o.label + (field === 'device' && o.value !== o.label ? ' · ' + o.value : ''), data: o.value }; }) });
                        }, function () { if (version === request && input.data('historyBranch') === branch) { input.autocomplete('setOptions', { noSuggestionNotice: PosnicPro.i18n.t('lang_desktop_retry', 'Try again') }); done({ suggestions: [] }); } });
                    },
                    beforeRender: function (container) {
                        var id = input.attr('id') + '-choices';
                        $(container).addClass('sales-history-options').attr({ id: id, role: 'listbox' }).find('.autocomplete-suggestion').attr('role', 'option');
                        input.attr({ 'aria-controls': id, 'aria-expanded': 'true' });
                    },
                    onHide: function () { input.attr('aria-expanded', 'false'); },
                    onSelect: function (choice) {
                        if (field === 'source_search') select.val(choice.data);
                        else input.data('filterValue', choice.data);
                        PosnicPro.sales.loadHistory(1);
                    }
                });
                input.off('.historyPicker').on('focus.historyPicker click.historyPicker', function () {
                    if (!input.autocomplete().visible) input.autocomplete('getSuggestions', this.value);
                }).on('blur.historyPicker',function () { request++; });
            });

        }
        select.off('change.history').on('change.history', function () { PosnicPro.sales.loadHistory(1); });
        $('#sales_history_source_search').off('input.history').on('input.history', function () {
            if (select.val()) select.val('').trigger('change');
        });
        $('#sales_history_staff, #sales_history_device').off('input.history').on('input.history', function () {
            $(this).removeData('filterValue');
            clearTimeout(PosnicPro.sales._orderFilterTimer);
            if (!this.value) PosnicPro.sales.loadHistory(1);
            else PosnicPro.sales._orderFilterTimer = setTimeout(function () {
                PosnicPro.sales.loadHistory(1);
            }, 350);
        });
        $('#sales_provenance_reset').off('click.history').on('click.history', function () {
            $('#sales_history_staff, #sales_history_device, #sales_history_source, #sales_history_source_search, #sales_history_table, #sales_history_period').val('').removeData('filterValue');
            $('#sales_history_table, #sales_history_period').trigger('change.select2');
            var mounted = PosnicPro.listFilter._mounted && PosnicPro.listFilter._mounted.sales;
            if (mounted) {
                PosnicPro.sales._saleFacets = {};
                mounted.state = { search: '', field: 'all', exact: false, preset: 'all', from: null, to: null, extra: {} };
                PosnicPro.listFilter.render('sales');
            }
            PosnicPro.sales.loadHistory(1);
        });
    },

    paintHistoryFilters: function () {
        var host = $('#sales_active_filters').empty(), count = 0;
        var add = function (label, remove) {
            count += 1;
            $('<button type="button" class="btn btn-sm btn-light border">').text(label).append('<span class="lf-chip-remove" aria-hidden="true">×</span>').attr('aria-label', 'Remove ' + label).on('click', function () { remove(); PosnicPro.sales.loadHistory(1); }).appendTo(host);
        };
        var mounted = PosnicPro.listFilter._mounted && PosnicPro.listFilter._mounted.sales;
        if (mounted) {
            if (mounted.state.preset !== 'all') {
                add(PosnicPro.listFilter.dateLabel(mounted.state), function () {
                    Object.assign(mounted.state, {preset:'all', from:null, to:null});
                    PosnicPro.listFilter.render('sales');
                });
            }
            if (mounted.state.search) {
                var terms = [mounted.state.search];
                var field = (mounted.cfg.searchFields || []).find(function (entry) { return entry.value === mounted.state.field; });
                if (mounted.state.field !== 'all' && field) terms.unshift(field.label);
                if (mounted.state.exact) terms.push('Exact');
                add(terms.join(' · '), function () { mounted.state.search = ''; mounted.state.field = 'all'; mounted.state.exact = false; PosnicPro.listFilter.render('sales'); });
            }

        }
        var facets = PosnicPro.sales._saleFacets || {};
        Object.keys(facets).forEach(function(key) {
            if(facets[key]) add(facets[key].label || facets[key],function(){delete facets[key];PosnicPro.listFilter.render('sales');});
        });
        ['staff', 'device', 'source', 'table', 'period'].forEach(function (field) {
            var input = $('#sales_history_' + field);
            if (!input.val()) return;
            var label = input.is('select') ? input.find('option:selected').text() : input.val();
            add(label, function () { input.val('').removeData('filterValue'); if (field === 'table' || field === 'period') input.trigger('change.select2'); if (field === 'source') $('#sales_history_source_search').val(''); });
        });
        $('#sales_filter_btn .lf-count').remove();
        $('#sales_filter_btn').toggleClass('lf-btn-active', count > 0);
        if (count) $('<span class="lf-count">').text(count).appendTo('#sales_filter_btn');
    },

    _histPage: 1,
    HIST_PAGE_SIZE: 25,
    _histRows: [],
    _openDocId: null,
    paintHistorySummary: function (summary) {
        var host = $('#sales_history_summary').empty();
        var t = PosnicPro.i18n.t;
        if (!summary) { host.text(t('lang_refresh_failed', 'Refresh failed')); return; }
        var chip = function (label, value) {
            $('<span class="sales-history-stat">').append($('<span>').text(label), $('<strong>').text(value)).appendTo(host);
        };
        chip(t('lang_salecut_title', 'Sales'), summary.count);
        (summary.currencies || []).forEach(function (group) {
            var money = function (amount) { return (group.currencyCode || group.currencySymbol || PosnicPro.local.get('currencySign') || '') + ' ' + Number(amount).toLocaleString(undefined, { minimumFractionDigits: group.currencyDigits, maximumFractionDigits: group.currencyDigits }); };
            chip(t('lang_total', 'Total'), money(group.total));
            (group.payments || []).forEach(function (payment) { chip(payment.method, money(payment.amount)); });
        });
        if (!summary.currencies.length) chip(t('lang_total', 'Total'), (PosnicPro.local.get('currencySign') || '') + ' 0.00');
        if (summary.cancelled) chip(t('lang_cancelled', 'Cancelled'), summary.cancelled);
    },
    loadHistory: function (page, resume, background) {
        const outlet = PosnicPro.local.get('branch_id_set');
        var self = PosnicPro.sales;
        if (!background) {
            clearTimeout(self._orderFilterTimer);
            self.mountHistoryFilters();
            self.mountProvenanceHistory();
            self.paintHistoryFilters();
            self._lastHistoryQuery = null;
            $('#sales_export_filtered').prop('disabled', true);
            $('#sales_history_summary').text(PosnicPro.i18n.t('lang_loading_2', 'Loading...'));
        }
        var requestId = self._historyRequestId = (self._historyRequestId || 0) + 1;
        const current = () => requestId === self._historyRequestId &&
            outlet === PosnicPro.local.get('branch_id_set') &&
            (!background || (window.location.hash === '#/sales' && !self._openDocId &&
                PosnicPro.userACL?.sales?.read === true));
        var requested;
        if (page) { self._histPage = page; }
        var filters = PosnicPro.listFilter.legacyFilters('sales', { dateKey: 'date' });
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        PosnicPro.listFilter.request('sales', {
            url: 'sales',
            data: (function () {
                var d = { page: self._histPage, limit: self.HIST_PAGE_SIZE, filters: JSON.stringify(filters), include_summary: 'true' };
                var facets = self._saleFacets || {};
                if(facets.seller) d.seller = facets.seller.id;
                if(facets.customer) d.customerLookup = facets.customer.id;
                if(facets.tender) d.tender = facets.tender;
                var sv = PosnicPro.listSort.value('sales');
                if (sv) { d.sort = sv; }
                [['ordered_by','#sales_history_staff'],['order_device','#sales_history_device'],['order_source','#sales_history_source']].forEach(function (field) {
                    var value = String($(field[1]).data('filterValue') || $(field[1]).val() || '').trim();
                    if (value) d[field[0]] = value;
                });
                if (PosnicPro.local.get('table_options') === 'enable') {
                    var table = $('#sales_history_table').val();
                    if (table === '__tables') d.tables_only = 'true';
                    else if (table) d.table_number = table;
                    if ($('#sales_history_period').val()) d.serving_period = $('#sales_history_period').val();
                }
                requested = Object.assign({}, d);
                return d;
            }())
        }, function (response) {
            var data = (response && response.data) || {};
            var list = data.list || [];
            if (!current()) return;
            self._lastHistoryQuery = null;
            $('#sales_export_filtered').prop('disabled', true);
            // The cashier can move focus while the response is in flight.
            const focused = background && document.activeElement?.closest('#sales_list_rows tr.sales-row');
            if (focused) resume = {outlet, id: focused.dataset.id};
            if (list.length && (!response.type || response.type === 'success')) {
                self._lastHistoryQuery = requested;
                $('#sales_export_filtered').prop('disabled', false);
            }
            self._histRows = list;
            self.paintHistorySummary(data.summary);
            if (!list.length) {
                var filtered = Object.values(self._saleFacets || {}).some(Boolean) || PosnicPro.listFilter.activeCount('sales') > 0 || $('#sales_history_table').val() || $('#sales_history_period').val() || $('#sales_history_staff').val() || $('#sales_history_device').val() || $('#sales_history_source').val();
                $('#sales_list_rows').html('<div class="text-center text-muted p-t-20 p-b-20">'
                    + (filtered ? PosnicPro.i18n.t('lang_no_sales_match_this_filter', 'No sales match this filter.') : PosnicPro.i18n.t('lang_no_sales_yet_the_first_bill_will_appear_he', 'No sales yet - the first bill will appear here.')) + '</div>');
                $('#sales_list_paging').html('');
                if (focused) {
                    // Losing the final row can leave the title under the fixed app bar.
                    // Follow the keyboard only when it was on the row that disappeared.
                    const filter = document.getElementById('sales_filter_btn');
                    filter?.focus({preventScroll:true});
                    window.scrollTo({top:0, behavior:'instant'});
                    filter?.scrollIntoView({block:'nearest'});
                }
                return;
            }
            var restaurant = PosnicPro.local.get('table_options') === 'enable';
            var cur = PosnicPro.local.get('currencySign');
            var historySort = PosnicPro.listSort.value('sales');
            var timeLabel = historySort === 'recent' ? PosnicPro.i18n.t('lang_order_created', 'Order created') : historySort === 'updated_desc' ? PosnicPro.i18n.t('lang_last_updated', 'Last updated') : PosnicPro.i18n.t('lang_sale_date_time', 'Sale date & time');
            var html = '<div class="table-responsive"><table class="table table-borderless">'
                + '<thead><tr><th><lang class="lang_bill">Bill #</lang></th><th><lang class="lang_newcustomer_title">Customer</lang></th><th><lang class="lang_sold_by">Sold by</lang></th><th class="sl-col-date">' + esc(timeLabel) + '</th>'
                + (restaurant ? '<th><lang class="lang_table">Table</lang></th>' : '')
                + '<th class="text-right sl-col-items"><lang class="lang_itemdetail_title">Items</lang></th><th class="text-right"><lang class="lang_total_title">Total</lang></th>'
                + '<th class="text-center"><lang class="lang_userstatus">Status</lang></th></tr></thead><tbody>';
            list.forEach(function (r) {
                var historyTime = historySort === 'recent' ? r.created_date : historySort === 'updated_desc' ? r.updated_date : r.string_date || r.date;
                var money = window.PosnicReceiptDesign.receiptMoney(r, cur);
                var partial = /partial/i.test(String(r.payment_status || ''));
                var unpaid = partial || String(r.payment_status || '').toLowerCase() === 'unpaid';
                var proc = String(r.sale_process || '');
                var cancelled = /^(cancel|cancelled|canceled)$/i.test(proc.trim()) || /^(cancel|cancelled|canceled)$/i.test(String(r.payment_status || '').trim());
                var pill = cancelled
                    ? '<span class="rs-pill cancelled"><lang class="lang_cancelled">Cancelled</lang></span>'
                    : /return/i.test(proc)
                    ? '<span class="rs-pill hold">' + esc(proc) + '</span>'
                    : partial
                        ? '<span class="rs-pill unpaid"><lang class="lang_partial">Partial</lang></span>'
                    : unpaid
                        ? '<span class="rs-pill unpaid"><lang class="lang_unpaid">Unpaid</lang></span>'
                        : '<span class="rs-pill paid"><lang class="lang_paid">Paid</lang></span>';
                html += '<tr class="md-row sales-row highlight-select' + (self._openDocId === String(r._id) ? ' is-active' : '') + '"'
                    + ' data-id="' + esc(r._id) + '" style="cursor:pointer;">'
                    + '<td class="sl-bill"><button type="button" aria-controls="sales_doc"><bdi>' + esc(r.sales_id || r._id) + '</bdi></button></td>'
                    + '<td class="sl-customer">' + esc(r.customer_name || 'Walk-in') + '</td>'
                    + '<td class="sl-seller"><span class="sl-caption">' + esc(PosnicPro.i18n.t('lang_sold_by','Sold by')) + ' </span>' + esc(r.sold_by || '—') + '</td>'
                    + '<td class="sl-col-date">' + esc(historyTime ? PosnicPro.convertDate(historyTime) : '-') + '</td>'
                    + (restaurant ? '<td class="sl-table"><span class="sl-caption">' + esc(PosnicPro.i18n.t('lang_table','Table')) + ' </span>' + esc(r.table_number || '-') + '</td>' : '')
                    + '<td class="text-right sl-col-items">' + esc(r.number_of_items != null ? r.number_of_items : (r.items || []).length) + '</td>'
                    + '<td class="text-right sl-amount"><bdi dir="ltr">' + esc(money.label) + '&nbsp;' + (Number(r.sales_total) || 0).toFixed(money.digits) + '</bdi></td>'
                    + '<td class="text-center sl-status">' + pill + '</td>'
                    + '</tr>';
            });
            html += '</tbody></table></div>';
            $('#sales_list_rows').html(html);
            self.renderHistoryPager(Number(data.total) || list.length);
            // The route refresh replaces every row. Never steal focus from a
            // newer search, a reopened receipt or a different outlet.
            if (resume && resume.outlet === PosnicPro.local.get('branch_id_set') &&
                window.location.hash === '#/sales' && !self._openDocId &&
                document.activeElement === document.body) {
                var row = $('#sales_list_rows tr.sales-row').filter(function () {
                    return this.dataset.id === resume.id;
                });
                var target = row.find('.sl-bill button')[0] || document.getElementById('sales_filter_btn');
                if (target) {
                    target.focus({preventScroll:true});
                    target.scrollIntoView({block:'nearest',inline:'nearest'});
                }
            }
        }, function () {
            if (!current()) return;
            self._lastHistoryQuery = null;
            $('#sales_export_filtered').prop('disabled', true);
            $('#sales_list_paging').empty();
            self._histRows = [];
            self.paintHistorySummary(null);
            $('#sales_list_rows').html('<div class="text-center text-muted p-t-20 p-b-20"><lang class="lang_could_not_load_sales_try_again">Could not load sales - try again.</lang></div>');
        });
    },
    renderHistoryPager: function (total) {
        var self = PosnicPro.sales;
        var p = self._histPage, size = self.HIST_PAGE_SIZE;
        var pages = Math.ceil(total / size) || 1;
        var label = total + ' ' + (total === 1 ? PosnicPro.i18n.t('lang_sale_2', 'sale') : PosnicPro.i18n.t('lang_sales', 'sales'));
        if (pages > 1) { label = 'Page ' + p + ' of ' + pages + ' \u00b7 ' + label; }
        var btn = function (to, text, off, cls) {
            return '<button type="button" class="btn btn-sm ' + (cls || 'btn-secondary-rgba') + ' q-pg-btn"' + (off ? ' disabled' : '')
                + ' onclick="PosnicPro.sales.goHistoryPage(' + to + ');">' + text + '</button>';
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
        html += '<span class="q-pg-count">' + label + '</span>';
        if (pages > 1) { html += btn(p + 1, '&raquo;', p >= pages); }
        $('#sales_list_paging').html(html);
    },
    goHistoryPage: function (n) {
        if (!n || n < 1) { return; }
        PosnicPro.sales._histPage = n;
        PosnicPro.sales.loadHistory();
    },
    /* ---- the invoice pane ---- */
    /* A quick look at a bill WITHOUT leaving the page you are on. The
       recent-sales rail lives on the NEW SALE screen - its View eye used
       to navigate into the sales-history split, dumping the cashier off
       the till mid-shift (owner: "keep the user in same page itself").
       The same invoice sheet now opens in a modal; the history page stays
       one deliberate click away, never an accident. */
    peekSale: function (id) {
        if (!$('#sale_peek_modal').length) {
            $('body').append(
                '<div class="modal fade close_on_esc" id="sale_peek_modal" tabindex="-1" role="dialog" aria-hidden="true">'
                + '<div class="modal-dialog modal-lg" role="document"><div class="modal-content">'
                + '<div class="modal-header" style="align-items:center;">'
                + '<h5 class="modal-title" id="sale_peek_title"><lang class="lang_bill_2">Bill</lang></h5>'
                + '<button type="button" class="close" data-dismiss="modal" aria-label="Close" data-t-aria-label="lang_close_title"><span aria-hidden="true">&times;</span></button>'
                + '</div>'
                + '<div class="modal-body" id="sale_peek_body" style="max-height:70vh; overflow-y:auto;"></div>'
                + '<div class="modal-footer" id="sale_peek_footer" style="justify-content:space-between;"></div>'
                + '</div></div></div>');
        }
        $('#sale_peek_title').text(PosnicPro.i18n.t('lang_bill_2', 'Bill'));
        $('#sale_peek_footer').html('');
        $('#sale_peek_body').html('<div class="text-center text-muted" style="padding:40px;"><lang class="lang_loading_4">Loading ...</lang></div>');
        $('#sale_peek_modal').modal('show');
        PosnicPro.get('sales/' + id, function (response) {
            if (response.type !== 'success' || !response.data) {
                $('#sale_peek_body').html('<div class="text-danger p-4"><lang class="lang_could_not_open_this_bill">Could not open this bill.</lang></div>');
                return;
            }
            var d = response.data;
            var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
            $('#sale_peek_title').text(d.sales_id || 'Bill');
            $('#sale_peek_body').html(PosnicPro.restaurantSaleDetails.render(d) + PosnicPro.sales.buildSaleSheet(d));
            $('#sale_peek_footer').html(
                '<a href="javascript:void(0)" class="q-muted" style="font-size:13px;"'
                + ' onclick="$(\'#sale_peek_modal\').modal(\'hide\'); hasher.setHash(\'sales/' + esc(d._id || id) + '\');">'
                + 'Open in Sales history &rarr;</a>'
                + '<button type="button" class="btn btn-sm btn-light" onclick="PosnicPro.sales.showPrint(\'' + esc(d._id || id) + '\'); return false;">'
                + '<i class="feather icon-printer mr-1"></i>Print</button>');
        }, function () {
            $('#sale_peek_body').html('<div class="text-danger p-4"><lang class="lang_could_not_open_this_bill">Could not open this bill.</lang></div>');
        });
    },
    openDoc: function (id, keyboardOrigin) {
        var self = PosnicPro.sales;
        if (!PosnicPro.masterDetail.inSplit('#sales_split', 'saleshist-split')) {
            PosnicPro.masterDetail.enter('#sales_split', 'saleshist-split');
            $('#sales_detail_card').show();
        }
        self._openDocId = String(id);
        // A late answer must not overwrite a newer receipt or a closed pane,
        // even when the operator has reopened the same sale in another outlet.
        var requestKey = self._receiptRequest = {};
        var outlet = PosnicPro.local.get('branch_id_set');
        var isCurrent = function () {
            return self._receiptRequest === requestKey && self._openDocId === String(id) &&
                outlet === PosnicPro.local.get('branch_id_set');
        };
        $('#sales_list_rows tr.sales-row').removeClass('is-active');
        $('#sales_list_rows tr.sales-row[data-id="' + id + '"]').addClass('is-active');
        if (window.location.hash.slice(2) !== 'sales/' + id) {
            hasher.setHash('sales/' + id);
        }
        // Keep a way back even when the receipt service is slow or offline.
        var pane = $('#sales_doc');
        var moveFocus = keyboardOrigin && document.activeElement === keyboardOrigin;
        var state = $('<div class="sale-read-state p-4">');
        var message = $('<p role="status">').text(PosnicPro.i18n.t('lang_loading_4', 'Loading ...')).appendTo(state);
        var actions = $('<div class="d-flex flex-wrap">').appendTo(state);
        var close = $('<button type="button" class="btn btn-light" data-receipt-close>')
            .text(PosnicPro.i18n.t('lang_close_title', 'Close')).on('click', function () {
                if (self._receiptRequest === requestKey) self.closeDoc(true);
            }).appendTo(actions);
        pane.empty().append(state);
        if (moveFocus) close.trigger('focus');
        function unavailable(retryable) {
            if (!isCurrent()) return;
            message.addClass('sale-read-error').text(PosnicPro.i18n.t('lang_could_not_open_this_sale', 'Could not open this sale.'));
            if (!retryable) return;
            var retry = $('<button type="button" class="btn btn-primary" data-receipt-retry>')
                .text(PosnicPro.i18n.t('lang_retry', 'Retry')).one('click', function () {
                    // Repeat only the original read, never a print or payment.
                    if (isCurrent()) self.openDoc(id, this);
                }).prependTo(actions);
            if (document.activeElement === close[0]) retry.trigger('focus');
        }
        PosnicPro.get('sales/' + id, function (response) {
            if (!isCurrent()) { return; }
            if (!response || response.type !== 'success' || !response.data ||
                String(response.data._id) !== String(id) ||
                (response.data.branch_id && outlet && String(response.data.branch_id) !== String(outlet))) {
                unavailable(false);
                return;
            }
            var focusToolbar = document.activeElement === close[0];
            PosnicPro.sales.renderSaleDoc(response.data);
            PosnicPro.ACLForModule('sales');
            if (focusToolbar) {
                $('#sales_doc [data-t-title="lang_show_or_hide_the_list"]').trigger('focus');
            }
            // In the stacked layout the list precedes the receipt. Bring the
            // selected document into view without scrolling a newer selection.
            if (window.matchMedia && window.matchMedia('(max-width: 1100px)').matches) {
                window.requestAnimationFrame(function () {
                    if (!isCurrent()) { return; }
                    var panel = document.getElementById('sales_detail_card');
                    if (panel && panel.scrollIntoView && panel.getBoundingClientRect().bottom > window.innerHeight - 72) {
                        panel.scrollIntoView({block:'start',behavior:'instant'});
                    }
                });
            }
        }, function (xhr) {
            var status = xhr && xhr.status;
            unavailable(!status || status === 408 || status === 429 || status >= 500);
        });
    },
    closeDoc: function (restore) {
        var sales = PosnicPro.sales;
        if (restore && sales._openDocId && window.location.hash === '#/sales/' + sales._openDocId) {
            sales._returnToBill = {id:sales._openDocId, page:sales._histPage || 1,
                outlet:PosnicPro.local.get('branch_id_set')};
        }
        sales._openDocId = null;
        $('#sales_detail_card').hide();
        $('#sales_list_rows tr.sales-row').removeClass('is-active');
        PosnicPro.masterDetail.leave('#sales_split', 'saleshist-split');
        if (/^sales\/[0-9a-f]{24}$/i.test(window.location.hash.slice(2))) {
            hasher.setHash('sales');
        }
    },
    /* The sale as its own INVOICE sheet - the same q-sheet language every
       document in the product wears. */
    buildSaleSheet: function (d) {
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        var policy = window.PosnicReceiptDesign.receiptMoney(d, PosnicPro.local.get('currencySign'));
        var money = function (v) { return esc(policy.label) + '&nbsp;' + (Number(v) || 0).toFixed(policy.digits); };
        var real = function (v) { return v && v !== 'null' && v !== 'undefined' ? v : ''; };
        var unpaid = /partial|^unpaid$/i.test(String(d.payment_status || ''));
        var proc = String(d.sale_process || '');
        var cancelled = /^(cancel|cancelled|canceled)$/i.test(proc.trim()) || /^(cancel|cancelled|canceled)$/i.test(String(d.payment_status || '').trim());
        var stamp = cancelled ? PosnicPro.i18n.t('lang_cancelled', 'Cancelled').toUpperCase()
            : /return/i.test(proc) ? proc.toUpperCase()
            : /partial/i.test(String(d.payment_status || '')) ? PosnicPro.i18n.t('lang_partially_paid_3', 'PARTIALLY PAID')
            : unpaid ? PosnicPro.i18n.t('lang_unpaid_2', 'UNPAID') : PosnicPro.i18n.t('lang_paid_2', 'PAID');
        var logo = PosnicPro.local.get('branchimage');
        var taxLabel = window.PosnicReceiptDesign?.countryCode?.({}, PosnicPro.local.get('country_setting')) === 'KE' ? 'KRA PIN' : (PosnicPro.local.get('gst_action') === 'enable' ? PosnicPro.i18n.t('lang_gstin', 'GSTIN') : PosnicPro.i18n.t('lang_tax_id', 'Tax ID'));
        var seller = '<div class="q-seller">'
            + (logo && logo !== 'store.png' ? '<img loading="lazy" decoding="async" class="q-logo" src="' + esc(logo) + '" alt="">' : '')
            + '<div class="q-shop">' + esc(PosnicPro.local.get('branchname') || '') + '</div>';
        var addr = real(PosnicPro.local.get('branchaddress'));
        var ph = real(PosnicPro.local.get('branchphone'));
        var em = real(PosnicPro.local.get('branchemail'));
        var gst = real(PosnicPro.local.get('branchgstin'));
        if (addr) { seller += '<div class="q-muted">' + esc(addr) + '</div>'; }
        if (ph || em) { seller += '<div class="q-muted">' + esc(ph) + (ph && em ? ' &middot; ' : '') + esc(em) + '</div>'; }
        if (gst) { seller += '<div class="q-muted">' + taxLabel + ': ' + esc(gst) + '</div>'; }
        seller += '</div>';
        // Match the list's branch clock, including instants on a different UTC day.
        var saleDate = d.date || d.string_date;
        var title = '<div class="q-title-block">'
            + '<div class="q-doc-title">' + (PosnicPro.local.get('gst_action') === 'enable' ? PosnicPro.i18n.t('lang_tax_invoice', 'TAX INVOICE') : PosnicPro.i18n.t('lang_sales_receipt', 'SALES RECEIPT')) + '</div>'
            + '<div class="q-num">' + esc(d.sales_id) + '</div>'
            + '<div class="q-muted">' + esc(PosnicPro.i18n.t('lang_date_title', 'Date')) + ': ' + esc(saleDate ? PosnicPro.convertDate(saleDate) : '-') + '</div>'
            + '<div class="q-status" data-status="' + (cancelled ? 'cancelled' : /return/i.test(proc) ? 'returned' : unpaid ? 'unpaid' : 'paid') + '">' + esc(stamp) + '</div>'
            + '</div>';
        var billto = '<div class="q-billto"><div class="q-label"><lang class="lang_bill_to_2">Bill To</lang></div>'
            + '<div class="q-cust">' + esc(d.customer_name || 'Walk-in customer') + '</div>'
            + (real(d.customer_phone) ? '<div class="q-muted">Phone: ' + esc(d.customer_phone) + '</div>' : '')
            + (real(d.customer_email) ? '<div class="q-muted">' + esc(d.customer_email) + '</div>' : '')
            + '</div>';
        var items = '<div class="table-responsive"><table class="q-items"><thead><tr>'
            + '<th>#</th><th><lang class="lang_newitem_title">Item</lang></th><th class="text-right"><lang class="lang_qty_title">Qty</lang></th>'
            + '<th class="text-right"><lang class="lang_price_title">Price</lang></th><th class="text-right"><lang class="lang_amount_title">Amount</lang></th>'
            + '</tr></thead><tbody>';
        var displayLines = Array.isArray(d.receipt_line_rows) ? d.receipt_line_rows.map(function (line) {
            return { item_name: line.name, item_quantity: line.qty, item_unit: line.unit, item_base_price: line.rate, display_amount: line.amount };
        }) : (d.items || []);
        displayLines.forEach(function (l, i) {
            var unit = Number(l.item_base_price);
            if (!Number.isFinite(unit)) {
                unit = Number(l.item_price) || 0;
                if (l.tax_type === 'inclusive' && Number(l.tax) > 0) unit /= 1 + Number(l.tax) / 100;
            }

            items += '<tr><td>' + (i + 1) + '</td><td>' + esc(l.item_name) + '</td>'
                + '<td class="text-right">' + esc(l.item_quantity) + ' ' + esc(l.item_unit || '') + '</td>'
                + '<td class="text-right">' + money(unit) + '</td>'
                + '<td class="text-right">' + money(l.display_amount != null ? l.display_amount : unit * (Number(l.item_quantity) || 0)) + '</td></tr>';
        });
        items += '</tbody><tfoot>'
            + '<tr class="q-sub"><td colspan="4" class="text-right"><lang class="lang_subtotal">Subtotal</lang></td>'
            + '<td class="text-right">' + money(d.sales_sub_total ?? d.items_subtotal ?? d.subtotal) + '</td></tr>'
            + (Number(d.discount) > 0
                ? '<tr class="q-sub"><td colspan="4" class="text-right"><lang class="lang_discount_title">Discount</lang></td><td class="text-right">-' + money(d.discount) + '</td></tr>'
                : '')
            + (Number(d.tax) > 0
                ? '<tr class="q-sub"><td colspan="4" class="text-right"><lang class="lang_module_tax">Tax</lang></td><td class="text-right">' + money(d.tax) + '</td></tr>'
                : '')
            + [
                ['Additional discount', -(Number(d.sale_extra_discount) || 0)],
                ['Coupon discount', -(Number(d.coupon_discount_value) || 0)],
                ['Loyalty discount', -(Number(d.loyalty_redeem_value) || 0)],
                ['Round off', Number(d.sales_round_off) || 0]
            ].concat((d.charges || []).map(function (c) { return [c.name, Number(c.amount) || 0]; }))
                .filter(function (row) { return row[1] !== 0; })
                .map(function (row) { return '<tr class="q-sub"><td colspan="4" class="text-right">' + esc(row[0])
                    + '</td><td class="text-right">' + money(row[1]) + '</td></tr>'; }).join('')
            + '<tr class="q-grand"><th colspan="4" class="text-right"><lang class="lang_total">TOTAL</lang></th>'
            + '<th class="text-right">' + money(d.sales_total) + '</th></tr>'
            + '</tfoot></table></div>';
        var footer = '<div class="q-footer">';
        footer += '<div class="q-block"><div class="q-label"><lang class="lang_payment_2">Payment</lang></div>'
            + (PosnicSalePayments.rows(d).length
                ? '<table class="sale-payment-breakdown" style="width:auto;font-size:14px"><tbody>' + PosnicSalePayments.rows(d).map(function (row) {
                    return '<tr><td style="padding:4px 20px 4px 0">' + esc(row.method) + '</td><td style="text-align:right;white-space:nowrap;font-weight:600">' + money(row.amount) + '</td></tr>';
                }).join('') + '</tbody></table>'
                : '<div>' + esc(d.payment_mode || '-') + '</div>')
            + (unpaid && Number(d.payment_pending) > 0
                ? '<div class="q-muted" style="color: var(--theme-danger-color, #c0392b);">Pending: ' + money(d.payment_pending) + '</div>'
                : '')
            + (real(d.payment_description) ? '<div class="q-muted">' + esc(d.payment_description) + '</div>' : '')
            + '</div>';
        if (real(d.sales_description)) {
            footer += '<div class="q-block"><div class="q-label"><lang class="lang_notes_title">Notes</lang></div><div class="q-muted">' + esc(d.sales_description) + '</div></div>';
        }
        footer += '</div>';
        return '<div class="q-sheet">'
            + '<div class="q-head">' + seller + title + '</div>'
            + billto + items + footer
            + '</div>';
    },
    /* Email the bill's PDF - the address defaults to the customer's own. */
    emailSale: function (id, defaultEmail) {
        swal({
            title: PosnicPro.i18n.t('lang_email_this_bill', 'Email this bill'),
            text: defaultEmail ? 'Leave empty to send to ' + defaultEmail : 'Where should the PDF go?',
            input: 'text',
            inputPlaceholder: defaultEmail || 'customer@example.com',
            showCancelButton: true,
            confirmButtonText: 'Send'
        }).then(function (result) {
            if (result && result.dismiss) { return; }
            var typed = typeof result === 'string' ? result : (result && result.value) || '';
            var to = $.trim(typed) || defaultEmail;
            if (!to) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_no_email_address_to_send_to', 'No email address to send to.')); return; }
            PosnicPro.get({ url: 'sales/salesMailPdf', data: { id: id, email: to } }, function (r) {
                PosnicPro.alert(r.type || 'success', r.message || 'Sent');
            }, function (xhr) {
                var resp = {}; try { resp = jQuery.parseJSON(xhr.responseText) || {}; } catch (e) { }
                PosnicPro.alert('error', resp.message || 'Could not send the email');
            });
        }).catch(function () { /* dismissed */ });
    },
    renderSaleDoc: function (d) {
        var esc = function (t) { return $('<span>').text(t == null ? '' : t).html(); };
        var id = String(d._id || d.id || PosnicPro.sales._openDocId);
        var partial = /partial/i.test(String(d.payment_status || ''));
        var unpaid = partial || String(d.payment_status || '').toLowerCase() === 'unpaid';
        var proc = String(d.sale_process || '');
        var cancelled = /^(cancel|cancelled|canceled)$/i.test(proc.trim()) || /^(cancel|cancelled|canceled)$/i.test(String(d.payment_status || '').trim());
        var pill = cancelled
            ? '<span class="rs-pill cancelled"><lang class="lang_cancelled">Cancelled</lang></span>'
            : /return/i.test(proc)
            ? '<span class="rs-pill hold">' + esc(proc) + '</span>'
            : partial ? '<span class="rs-pill unpaid"><lang class="lang_partial">Partial</lang></span>'
            : unpaid ? '<span class="rs-pill unpaid"><lang class="lang_unpaid">Unpaid</lang></span>' : '<span class="rs-pill paid"><lang class="lang_paid">Paid</lang></span>';
        var toolbar = '<div class="p-doc-toolbar">'
            + '<button type="button" class="btn btn-sm btn-light" title="Show or hide the list" data-t-title="lang_show_or_hide_the_list" aria-label="Show or hide the list" data-t-aria-label="lang_show_or_hide_the_list" onclick="PosnicPro.masterDetail.toggleRail(\'#sales_split\');"><i class="feather icon-sidebar"></i></button>'
            + '<span class="p-doc-title">' + esc(d.sales_id) + '</span>' + pill
            + '<span class="ml-auto"></span>'
            + (unpaid && !cancelled
                ? '<button type="button" class="btn btn-sm btn-primary" data-module="sales" data-access="write" onclick="PosnicPro.sales.showPayment(\'' + esc(id) + '\');"><i class="feather icon-credit-card mr-1"></i><lang class="lang_settlement">Take Payment</lang></button>'
                : '')
            + '<div class="btn-group" data-sale-edit-menu data-module="sales" data-access="write">'
            + '<button type="button" class="btn btn-sm btn-light dropdown-toggle" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false" aria-label="Edit" data-t-aria-label="lang_edit_title"><i class="feather icon-edit-2 mr-1"></i><lang class="lang_edit_title">Edit</lang></button>'
            + '<div class="dropdown-menu dropdown-menu-right" data-sale-edit-actions>'
            + '<button type="button" class="dropdown-item" onclick="hasher.setHash(\'sales/' + esc(id) + '/edit\');"><i class="feather icon-edit-2 mr-2"></i><lang class="lang_edit_this_bill">Edit this bill</lang></button>'
            + '</div></div>'
            + '<div class="btn-group">'
            + '<button type="button" class="btn btn-sm btn-light dropdown-toggle" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false"><lang class="lang_share">Share</lang></button>'
            + '<div class="dropdown-menu dropdown-menu-right">'
            + '<a class="dropdown-item" href="javascript:void(0)" onclick="PosnicPro.sales.showPrint(\'' + esc(id) + '\'); return false;"><i class="feather icon-printer mr-2"></i>Print</a>'
            + '<a class="dropdown-item" href="javascript:void(0)" onclick="PosnicPro.sales.showPdf(\'' + esc(id) + '\'); return false;"><i class="feather icon-file mr-2"></i>Download PDF</a>'
            + '<a class="dropdown-item" href="javascript:void(0)" onclick="PosnicPro.sales.emailSale(\'' + esc(id) + '\', \'' + esc(d.customer_email || '') + '\');"><i class="feather icon-mail mr-2"></i>Email</a>'
            + '<a class="dropdown-item" href="javascript:void(0)" onclick="PosnicPro.sales.showWhatsapp(\'' + esc(id) + '\');"><i class="feather icon-message-circle mr-2"></i>WhatsApp</a>'
            + '<a class="dropdown-item" href="javascript:void(0)" onclick="PosnicPro.sales.showSMS(\'' + esc(id) + '\', \'' + esc(d.customer_phone || '') + '\', \'' + esc(d.customer_name || '') + '\');"><i class="feather icon-smartphone mr-2"></i>SMS</a>'
            + '<div class="dropdown-divider"></div>'
            + '<a class="dropdown-item sale-invoice-link" href="javascript:void(0)" data-sale-id="' + esc(id) + '"><i class="feather icon-link mr-2"></i>Copy invoice link</a>'
            + '</div></div>'
            + (!/return/i.test(proc)
                ? '<div class="btn-group">'
                    + '<button type="button" class="btn btn-sm btn-light dropdown-toggle" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false"><lang class="lang_tab_more">More</lang></button>'
                    + '<div class="dropdown-menu dropdown-menu-right">'
                    + '<a class="dropdown-item" data-module="sales" data-access="write" href="javascript:void(0)" onclick="hasher.setHash(\'sales/' + esc(id) + '/return\');"><i class="feather icon-corner-up-left mr-2"></i>Return items</a>'
                    + (PosnicPro.authority.installationOwner(PosnicPro.local.get('usertype')) && PosnicPro.local.get('allow_sale_hard_delete') === 'true' ? '<a class="dropdown-item text-danger" data-module="sales" data-access="delete" href="javascript:void(0)" onclick="PosnicPro.sales.showDelete(\'' + esc(id) + '\');"><i class="feather icon-trash-2 mr-2"></i><lang class="lang_delete_sale">Delete sale</lang></a>' : '')
                    + '</div></div>'
                : '')
            + '<button type="button" class="btn btn-sm btn-light" title="Close and show the full list" data-t-title="lang_close_and_show_the_full_list" aria-label="Close" data-t-aria-label="lang_close_title" onclick="PosnicPro.sales.closeDoc(true);"><i class="feather icon-x"></i></button>'
            + '</div>';
        PosnicPro.sales._removalBill = {
            id, branch: PosnicPro.local.get('branch_id_set'), number: d.sales_id,
            customer: d.customer_name, credit: d.wallet_settlement?.amount,
            currency: d.currencyCode, digits: d.currencyDigits
        };
        PosnicPro.sales._correctionSaleId = id;
        $('#sales_doc').html(toolbar + '<div class="doc-scroll">' + PosnicPro.restaurantSaleDetails.render(d) + PosnicPro.sales.buildSaleSheet(d) + '</div>');
        if (window.PosnicPaymentCorrection) PosnicPaymentCorrection.attach(id, d);
    },
    searchItem: function (id) {
        var matched = false;
        for (var key in PosnicPro.sales.SaleTableLineItems) {
            if (PosnicPro.sales.SaleTableLineItems.hasOwnProperty(key)) {
                if (PosnicPro.sales.SaleTableLineItems[key].item_id === id) {
                    matched = PosnicPro.sales.SaleTableLineItems[key];
                }
            }
        }
        return matched;
    },
    /*ADD SALES LINE ITEMS ADD IN ADD SALE PRODUCT TABLE*/
    /*
     * Modifiers at sale time (V2): an item with option sets opens the
     * picker before it lands on the sale. Deltas ride the UNIT price (so
     * discounts and tax flow exactly as for any price - modifiers are
     * taxed with their item, the industry norm), the picked names autofill
     * the line note (which already flows to item_description and the KOT),
     * and the structured list rides the sale payload. One line per item:
     * re-adding the same item increments quantity with the same modifiers.
     */
    _lineModifiers: {},
    _modifierDefs: null,
    _modifierDefsAt: 0,
    /*
     * Price lists (V4): the selected customer's category prices newly
     * added lines - a per-item override wins, else the percentage rule,
     * else the normal selling price. Applied ONCE per line at add time,
     * before the modifier picker so deltas ride the list price. Changing
     * the customer mid-sale does not reprice lines already on the sale
     * (documented default - re-add the line to reprice it).
     */
    _customerCategoryId: '',
    _priceLists: null,
    _priceListsAt: 0,
    _loadPriceLists: function () {
        if (PosnicPro.sales._priceLists && (Date.now() - PosnicPro.sales._priceListsAt) < 60000) { return; }
        PosnicPro.get({ url: 'setting/priceLists', data: {} }, function (r) {
            PosnicPro.sales._priceLists = (r && r.data) || [];
            PosnicPro.sales._priceListsAt = Date.now();
        }, function () { PosnicPro.sales._priceLists = []; });
    },
    _applyPriceList: function (params) {
        if (params._priceListApplied) { return params; }
        params._priceListApplied = true;
        if (PosnicPro.billingoutlets && (PosnicPro.billingoutlets.current || (PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.outlet_snapshot))) return PosnicPro.billingoutlets.price(params);
        var catId = PosnicPro.sales._customerCategoryId;
        var lists = PosnicPro.sales._priceLists;
        if (!catId || !lists || !lists.length) { return params; }
        var list = null;
        for (var i = 0; i < lists.length; i++) {
            if (String(lists[i].customer_category_id) === String(catId)) { list = lists[i]; break; }
        }
        if (!list) { return params; }
        var itemId = String(params.product_id || params.id || params.item_id);
        var override = null;
        (list.item_overrides || []).forEach(function (o) {
            if (String(o.item_id) === itemId) { override = o; }
        });
        var oldPrice = Number(params.selling_price) || 0;
        var newPrice = oldPrice;
        if (override) {
            newPrice = Number(override.price);
        } else if (list.percent_off) {
            newPrice = oldPrice * (1 - Number(list.percent_off) / 100);
            newPrice = Math.round(newPrice * 100) / 100;
        }
        if (Number.isFinite(newPrice) && newPrice >= 0 && newPrice !== oldPrice) {
            // Both fields move together, same rule as modifiers: inclusive
            // de-grossing and discount math downstream read either.
            params.selling_price = newPrice;
            params.mrp_price = newPrice;
        }
        return params;
    },
    _loadModifierDefs: function (cb) {
        if (PosnicPro.sales._modifierDefs && (Date.now() - PosnicPro.sales._modifierDefsAt) < 60000) {
            cb(PosnicPro.sales._modifierDefs);
            return;
        }
        PosnicPro.get({ url: 'setting/modifierGroups', data: {} }, function (r) {
            PosnicPro.sales._modifierDefs = (r && r.data) || [];
            PosnicPro.sales._modifierDefsAt = Date.now();
            cb(PosnicPro.sales._modifierDefs);
        }, function () { cb([]); });
    },
    openModifierPicker: function (params, stillCurrent) {
        var esc = function (s) {
            return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
            });
        };
        var wanted = (params.modifier_group_ids || []).map(String);
        PosnicPro.sales._loadModifierDefs(function (defs) {
            if (stillCurrent && !stillCurrent()) return;
            var groups = defs.filter(function (g) { return wanted.indexOf(String(g.id)) >= 0; });
            if (!groups.length) {
                params._modifiersResolved = true;
                PosnicPro.sales.addSalesLineItems(params, stillCurrent);
                return;
            }
            var currency = PosnicPro.local.get('currencySign');
            var body = '';
            groups.forEach(function (g, gi) {
                var rules = (g.min > 0 ? 'pick at least ' + g.min : 'optional')
                    + (g.max > 0 ? ', at most ' + g.max : '');
                body += '<div class="mod-pick-group mb-2" data-gi="' + gi + '" data-min="' + (g.min || 0) + '" data-max="' + (g.max || 0) + '" data-gname="' + esc(g.name) + '">'
                    + '<h6 class="mb-1">' + esc(g.name) + ' <small class="text-muted">(' + esc(rules) + ')</small></h6>';
                g.options.forEach(function (o, oi) {
                    var d = Number(o.price_delta) || 0;
                    var dLabel = d ? ' <small class="text-muted">(' + (d > 0 ? '+' : '−') + currency + Math.abs(d).toFixed(2) + ')</small>' : '';
                    body += '<div class="custom-control custom-checkbox">'
                        + '<input type="checkbox" class="custom-control-input mod-pick" id="modpick_' + gi + '_' + oi + '" data-name="' + esc(o.name) + '" data-delta="' + d + '">'
                        + '<label class="custom-control-label" for="modpick_' + gi + '_' + oi + '">' + esc(o.name) + dLabel + '</label>'
                        + '</div>';
                });
                body += '</div>';
            });
            $('#sale_modifier_modal').remove();
            $('body').append(
                '<div class="modal fade close_on_esc" id="sale_modifier_modal" tabindex="-1" role="dialog" aria-hidden="true">'
                + '<div class="modal-dialog modal-sm" role="document"><div class="modal-content">'
                + '<div class="modal-header"><h5 class="modal-title">' + esc(params.item_name || params.name || '') + '</h5>'
                + '<button type="button" class="close" data-dismiss="modal" aria-label="Close" data-t-aria-label="lang_close_title"><span aria-hidden="true">&times;</span></button></div>'
                + '<div class="modal-body">' + body + '</div>'
                + '<div class="modal-footer">'
                + '<button type="button" class="btn btn-outline-secondary" data-dismiss="modal"><lang class="lang_skip">Skip</lang></button>'
                + '<button type="button" class="btn btn-outline-primary" id="mod_pick_confirm"><lang class="lang_add_to_sale">Add to sale</lang></button>'
                + '</div></div></div></div>'
            );
            $('#sale_modifier_modal').modal('show');
            var proceed = function (picked) {
                $('#sale_modifier_modal').modal('hide');
                if (stillCurrent && !stillCurrent()) return;
                var sum = picked.reduce(function (a, m) { return a + (Number(m.price_delta) || 0); }, 0);
                var p2 = JSON.parse(JSON.stringify(params));
                p2._modifiersResolved = true;
                if (sum) {
                    p2.selling_price = (Number(p2.selling_price) || 0) + sum;
                    p2.mrp_price = (Number(p2.mrp_price) || 0) + sum;
                }
                var lineId = p2.id ? p2.id : p2.item_id;
                if (picked.length) { PosnicPro.sales._lineModifiers[lineId] = picked; }
                PosnicPro.sales.addSalesLineItems(p2, stillCurrent);
                if (picked.length) {
                    // The note cell already flows to item_description and the
                    // KOT - the picked names ride that existing path.
                    var applyNote = function () { $('#addSalesLineItemNote_' + lineId).text(picked.map(function (m) { return m.name; }).join(', ')); };
                    if (stillCurrent) applyNote(); else setTimeout(applyNote, 150);
                }
            };
            $('#mod_pick_confirm').on('click', function () {
                var picked = [];
                var problem = null;
                $('.mod-pick-group').each(function () {
                    var min = parseInt($(this).data('min'), 10) || 0;
                    var max = parseInt($(this).data('max'), 10) || 0;
                    var gname = $(this).data('gname');
                    var chosen = $(this).find('.mod-pick:checked');
                    if (chosen.length < min) { problem = gname + ': pick at least ' + min + '.'; return false; }
                    if (max > 0 && chosen.length > max) { problem = gname + ': at most ' + max + '.'; return false; }
                    chosen.each(function () {
                        picked.push({ group: gname, name: $(this).data('name'), price_delta: Number($(this).data('delta')) || 0 });
                    });
                });
                if (problem) { PosnicPro.alert('warning', problem); return; }
                proceed(picked);
            });
        });
    },
    /*
     * A DISH PRICED ON THE DAY IS NOT A DISH PRICED AT NOTHING.
     *
     * Owner: "we will not bill with 0 for sure. we need to add with amount
     * only. its daily price or market price item. needs to be handled
     * properly."
     *
     * The handset already refused one - _priceOnlineLine answers
     * item_needs_price and will not let an unpriced line through. The TILL had
     * no such gate. Its sale screen reads the catalogue price into the line,
     * and a market-price fish has no catalogue price, so it went onto the bill
     * at zero and nothing said a word.
     *
     * ASKED WHEN THE LINE IS ADDED, not refused when the bill is paid. The
     * waiter is standing at this screen now; the guest is waiting at the till
     * later. Refusing at payment time would be correct and useless.
     *
     * The same rule the server uses, so the two doors agree: the shop marked
     * it open_price, or it simply has no price. A RETURN is left alone - that
     * is repricing something already sold, and today's rate is the wrong
     * question for it.
     */
    _needsTodaysPrice: function (params) {
        if (!params) { return false; }
        if (params._priceAsked) { return false; }
        if (PosnicPro.sales.SaleAction === 'return') { return false; }
        if (params.open_price === true || params.open_price === 'true') { return !(PosnicPro.saleExtensions && PosnicPro.saleExtensions.policy('useDefaultOpenPrice') && Number(params.selling_price) > 0); }
        return !(Number(params.selling_price) > 0);
    },
    askTodaysPrice: function (params, stillCurrent) {
        var name = params.item_name || params.name || 'This dish';
        swal({
            title: PosnicPro.i18n.t('lang_price_today', 'Price today'),
            text: name + ' is priced on the day. What is it today?',
            input: 'text',
            inputPlaceholder: '0.00',
            showCancelButton: true,
            confirmButtonText: PosnicPro.i18n.t('lang_add_to_sale', 'Add to sale')
        }).then(function (result) {
            if (result && result.dismiss) { return; }
            var typed = typeof result === 'string' ? result : (result && result.value) || '';
            var price = Number($.trim(typed));
            /* Nothing is not an answer. The line is dropped rather than added
               at zero, which is the whole point of the gate. */
            if (!(price > 0)) {
                PosnicPro.alert('warning', name + ' was not added, because it needs today\'s price.');
                return;
            }
            /* The same ceiling the server applies: a fat finger is the likeliest
               way a wrong number arrives, and ten lakh for a fish should not be
               accepted quietly. */
            if (price > 1000000) {
                PosnicPro.alert('warning', typed + ' looks wrong for ' + name + '. Check the price.');
                return;
            }
            /* Both fields move together, the same rule the price list and the
               modifiers follow - inclusive de-grossing and the discount maths
               downstream read either one. */
            params._priceAsked = true;
            params.selling_price = price;
            params.mrp_price = price;
            PosnicPro.sales.addSalesLineItems(params, stillCurrent);
        }).catch(function () { /* dismissed */ });
    },
    addSalesLineItems: function (params, stillCurrent, returnDigits) {
        const digits = Number.isInteger(returnDigits) && returnDigits >= 0 && returnDigits <= 4 ? returnDigits : (PosnicPro.sales.currencyDigits ?? 2);
        if (stillCurrent && !stillCurrent()) return;
        if (!params._quantityConfirmed && PosnicPro.sales.isWeighedItem && PosnicPro.sales.isWeighedItem(params) && PosnicPro.sales.SaleAction !== 'return') {
            PosnicPro.sales.askSearchQuantity(Object.assign({}, params, { _searchDetailsLoaded: true }), params.id || params.item_id, stillCurrent);
            return;
        }
        // Recency (owner feedback): every added item feeds the recent list -
        // written here so search, scan, camera, tiles and recents all count.
        if (PosnicPro.sales._recentPush && params.sales_type !== 'instant') {
            PosnicPro.sales._recentPush('recent_items', {
                id: params.product_id || params.id || params.item_id,
                name: params.item_name || params.name,
                price: params.selling_price,
                image: params.image || 'item.svg'
            }, 'id');
        }
        if (billingWindowId && (!PosnicPro.billingoutlets || !PosnicPro.billingoutlets.current)) {
            window.alert('Outlet settings are not ready. Open Billing outlets and retry.'); return;
        }
        if (params.selling_units && params.selling_units.length && !params._sellingUnitChosen) {
            PosnicPro.sales.chooseSellingUnit(params, function (chosen) { PosnicPro.sales.addSalesLineItems(chosen, stillCurrent); });
            return;
        }
        // Price list first, so modifier deltas ride the customer's price.
        if (PosnicPro.sales.SaleAction !== 'return'
            && PosnicPro.sales.searchItem(params.id ? params.id : params.item_id) === false) {
            params = PosnicPro.sales._applyPriceList(params);
        }
        // A dish priced on the day is asked for before it can reach the bill.
        if (PosnicPro.sales._needsTodaysPrice(params)) {
            PosnicPro.sales.askTodaysPrice(params, stillCurrent);
            return;
        }
        if (!params._modifiersResolved
            && PosnicPro.local.get('table_options') === 'enable'
            && Array.isArray(params.modifier_group_ids) && params.modifier_group_ids.length
            && PosnicPro.sales.SaleAction !== 'return'
            && PosnicPro.sales.searchItem(params.id ? params.id : params.item_id) === false) {
            PosnicPro.sales.openModifierPicker(params, stillCurrent);
            return;
        }
        var item = PosnicPro.sales.searchItem(params.id);
        // if (item !== false) {
        //     // existing item, do not add
        //     return;
        // }
        $('table#sales_new_items_table tr#sales_new_tablerow_content_area').remove();
        var item_quantity = (typeof (params.item_quantity) != "undefined" && params.item_quantity !== null) ? params.item_quantity : 1;
        if (PosnicPro.sales.editSaleAction === true) {
            PosnicPro.sales.recentMenu.setEditSalesDetails();
        }
        // Imported/catalogue products may omit discount fields entirely.
        params.discount_amount = Number(params.discount_amount) || 0;
        params.discount_percentage = Number(params.discount_percentage) || 0;
        var addSalesLineDiscount = (params.discount_amount > 0) ? params.discount_amount : params.discount_percentage;
        var Discount = (params.discount_amount > 0) ? params.discount_amount : params.selling_price * (params.discount_percentage / 100);
        var currencySign = PosnicPro.local.get('currencySign');
        var discountSign = (params.discount_amount > 0) ? currencySign : '%';
        if ((params.discount_amount > 0)) {
            var discount_percentages = '' + discountSign + '' + addSalesLineDiscount + '';
        } else {
            var discount_percentages = '' + addSalesLineDiscount + '' + discountSign + '';

        }
        var isDiscountAmount = params.discount_amount > 0;
        var discountDisplay = isDiscountAmount ? currencySign + addSalesLineDiscount : addSalesLineDiscount + discountSign;
        /*
         * Tax module OFF means STOP COLLECTING, not just hide the config
         * (common standard - recorded sales keep their stored tax; new
         * sales apply none). One gate at the single entry every line-item
         * calculation flows through: exclusive, inclusive, discounts, GST
         * fields and return lines all read lineItemTax from here.
         */
        var taxModuleOn = true;
        try {
            var gs = JSON.parse(PosnicPro.local.get('general_settings') || '{}');
            taxModuleOn = gs.module_tax_enable !== false;
        } catch (e) { /* default on */ }
        if (!taxModuleOn) {
            // Normalise the param itself: several branches below read
            // params.tax directly, not the local copy.
            params.tax = 0;
        }
        var lineItemTax = params.tax;
        var lineItemTaxType = params.tax_type;
        var id = params.id ? params.id : params.item_id;
        var item_name = PosnicPro.itemName ? PosnicPro.itemName(params) : (params.item_name || params.name);
        /*
         * A LINE WITH NO NOTE HAS NO NOTE.
         *
         * This fell back to the dish's catalogue description, so every item
         * added without a note carried the menu's own words in the note field.
         * They then showed in the KOT cart in italics and printed on the
         * kitchen ticket, including on a cancellation, as though a customer
         * had asked for them:
         *
         *   CHICKEN BIRYANI 1 HANDI  x1
         *   ** Chicken Biryani sold as 1 handi, configured for a INR
         *      Restaurant Demo Dataset POS demo. **
         *
         * Owner, twice: "it supposed print only note right? that too in cancel
         * shit?" and "who asked to add this line item info in the desktop
         * cart? why?" Nobody did - it has been here since the first import.
         *
         * A note on a ticket is an instruction, and a cook assumes somebody
         * asked for it. The server was taught this on 2026-09-15 ("The kitchen
         * reads less spicy"); the till kept writing the blurb in, which is why
         * it came straight back on paper.
         */
        var item_description = '';
        if (typeof (params.item_description) !== "undefined" && params.item_description !== null) {
            item_description = params.item_description;
        }
        // Normalize any HTML description into plain text so it looks clean in the textarea
        if (item_description && typeof item_description === 'string') {
            item_description = $('<div>').html(item_description).text();
        }
        var item = PosnicPro.sales.searchItem(id);

        if (item !== false) {
            if (PosnicPro.sales.SaleAction === 'return') {
                return false;
            } else {
                var lineqty = params.available_quantity - placedQty;
                /*
                 * parseFloat, not parseInt.
                 *
                 * Adding the same item twice adds the two quantities. With
                 * parseInt, 0.300kg of onions already in the cart read as 0,
                 * so scanning them again replaced the weight with a whole
                 * number - the customer was billed 1kg for 600g.
                 */
                item_quantity = (lineqty === 0) ? item_quantity
                    : parseFloat(item_quantity) + parseFloat($('#touchsale_item_qty' + id).val());
            }
        }
        if (params.track_inventory === true && params.negative_stock === false) {
            var placedQty = $('#touchsale_item_qty' + id).val();
            if (params.available_quantity <= placedQty) {
                $('#touchsale_item_qty' + id).val(params.available_quantity);
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_some_items_are_out_of_stock', 'Some items are out of stock.'));
                return false;
            }
        }

        /*While Refund Sale If Add New Item SalesExchange Should be True - Ordertype Set Into Exchange*/
        var ordertype = (PosnicPro.sales.salesExchange === true) ? 'exchange' : PosnicPro.sales.SaleAction;
        if ((PosnicPro.sales.SaleAction === 'return')) {
            $('#payment_description').editable('setValue', PosnicPro.sales.EditRecentSaleParams.payment_description);
            $('#sales_description').editable('setValue', PosnicPro.sales.EditRecentSaleParams.sales_description);

            if (PosnicPro.sales.EditRecentSaleParams && typeof PosnicPro.sales.EditRecentSaleParams.discount_description !== 'undefined') {
                var discountNote = PosnicPro.sales.EditRecentSaleParams.discount_description || '';
                if (discountNote === '') {
                    $('#discount_description').text('').val('').hide();
                    $('#click_discount_description').css({ color: '#506fe4' });
                } else {
                    $('#discount_description').val(discountNote).hide();
                    $('#discount_description').editable('setValue', discountNote);
                    $('#click_discount_description').css({ color: '#5fd799' });
                }
            }
            var updateReturnPrice = params.selling_price * 1;
            var PriceReturnDiscount = Discount * 1;
            var updateReturnLineTotal = updateReturnPrice - PriceReturnDiscount;
            var salesReturnLineTotal = Number(updateReturnLineTotal).toFixed(digits);
            var addSalesReturnTaxValue = (lineItemTax > 0) ? (salesReturnLineTotal / 100) * parseFloat(lineItemTax) : '';
            var return_line_total = updateReturnLineTotal + addSalesReturnTaxValue;
            //            $('.changeSalesBtnText').text(PosnicPro.i18n.t('lang_return_title', 'Return'));
            $('.salesBalanceAmount').hide();
            $('.changeSalesBtnText').html('<lang class="lang_action_return_sale_btn">Return</lang>');
            $('#closeSaleButton').show();
            $("#return_disc").css("display", "none");
            $('#sales_new_customer_name').val(PosnicPro.sales.EditRecentSaleParams.customer_name);
            $(".vertical-layout").removeClass("toggle-menu");
            $('#v-pills-dashboard-tab').addClass('active');
            $('#v-pills-dashboard').addClass('show active');
            var addLineItemQty = PosnicPro.sales.quantity.returnStepper(id, item_quantity);
            var removeLineItem = '<button type="button" class="btn-danger-rgba mb-1" onclick="PosnicPro.sales.quantity.removeReturnsalesLineRowItems(\'' + id + '\');" aria-label="Move to returns" data-t-aria-label="lang_move_to_returns"><i class="feather icon-arrow-right-circle"></i></button>';
        } else {
            var addLineItemQty = '<div class="input-group">' +
                '<div class="input-group-prepend">' +
                '<span class="btn btn-secondary-rgba button_qty_check" id = ' + id + '  onclick="PosnicPro.sales.quantity.qtyIncreaseDecrease(this.id,0,\'' + params.track_inventory + '\',\'' + params.negative_stock + '\');" style="width:45px;"><i class="feather icon-minus custom_minus" style="margin-left:-7px;"></i></span>' +
                '</div>' +
                '<input type="text" class="form-control cart-qty font_size14 rec_sale_inp_val" minlength="1" maxlength="7" size="4" min="0" max="100000" inputmode="decimal" name="addSalesLineItemQty" id="touchsale_item_qty' + id + '" value=' + item_quantity + ' oninput="this.value = PosnicPro.minmax(this.value, 0, 100000); PosnicPro.sales.quantity.textOnChange(\'' + id + '\',\'' + params.track_inventory + '\',\'' + params.negative_stock + '\');" onfocusout="PosnicPro.sales.quantity.normalizeInput(\'' + id + '\');" onkeypress="PosnicPro.validate(event)" style="text-align:center;background-color:#fff;width:140px;text-align: center; max-width:120px !important;">' +
                '<div class="input-group-append">' +
                '<span class="btn btn-success-rgba button_qty_check" id = ' + id + '  onclick="PosnicPro.sales.quantity.qtyIncreaseDecrease(this.id,1,\'' + params.track_inventory + '\',\'' + params.negative_stock + '\');" style="width:45px;"><i class="feather icon-plus custom_plus" style="margin-left:-7px;"></i></span>' +
                '</div>' +
                '</div>';
            // matches the edit pencil beside it: same size, same hover plate
            var removeLineItem = '<a href="javascript:void(0)" class="sale-line-act sale-line-del custom_remove" title="Remove this line" data-t-title="lang_remove_this_line" onclick="PosnicPro.sales.removeAddsalesLineRowItems(\'' + id + '\');"><i class="feather icon-trash-2"></i></a>';
        }
        var returnqty = 0;
        var updatePrice = params.selling_price * item_quantity;
        var taxTypeText;

        if (lineItemTaxType === "exclusive") {
            taxTypeText = "Exc";
            var mrpPricew = params.selling_price;
            var mrpPrice = mrpPricew;
        } else {
            taxTypeText = "Inc";
            var mrpPricew = params.selling_price;
            var updateLinePrice = mrpPricew / ((lineItemTax / 100) + 1);
            var mrpPrice = updateLinePrice;
        }

        var PriceDiscount = Discount * item_quantity;
        var updateSalesLineTotal = updatePrice - PriceDiscount;

        //discount calculation
        var discount = 0;
        var returndiscount = 0;
        if (addSalesLineDiscount > 0) {
            if (params.discount_amount > 0 && params.tax > 0) {
                discount = params.discount_amount * item_quantity;
                returndiscount = params.discount_amount * 1;
            } else if (params.discount_percentage > 0 && params.tax > 0) {
                var discountCalculation = (mrpPrice * (addSalesLineDiscount / 100));
                discount = discountCalculation * item_quantity;
                returndiscount = discountCalculation * 1;
            } else {
                var discountCalculation = mrpPrice * item_quantity;
                discount = updateSalesLineTotal - discountCalculation;
                var returndiscountCalculation = mrpPrice * 1;
                returndiscount = updateSalesLineTotal - returndiscountCalculation;
            }
        }


        //tax calculation
        var line_total = 0;
        var taxGst = 0;
        var subTaxGst = 0;
        if (params.discount_amount > 0 && params.tax > 0) {
            var salesLineTotal = Number(updatePrice).toFixed(digits);
            var multipleDiscount = params.discount_amount * item_quantity;
            var addSalesTaxValue = salesLineTotal - multipleDiscount;
            if (lineItemTaxType === "exclusive") {
                var tax_value = (addSalesTaxValue / 100) * parseFloat(lineItemTax);
                line_total = addSalesTaxValue + tax_value;
                taxGst = tax_value;
            } else {
                var inclusive_tax = mrpPrice - params.discount_amount;
                var inclusive_tax_value = inclusive_tax * item_quantity;
                var inclusive_tax_total = (inclusive_tax_value / 100) * parseFloat(lineItemTax);
                line_total = inclusive_tax_value + inclusive_tax_total;
                subTaxGst = (inclusive_tax / 100) * parseFloat(params.tax);
                taxGst = subTaxGst * item_quantity;

            }
        } else {
            var salesLineTotal = Number(updateSalesLineTotal).toFixed(digits);
            if (lineItemTaxType === "exclusive") {
                var addSalesTaxValue = (lineItemTax > 0) ? (salesLineTotal / 100) * parseFloat(lineItemTax) : '0';
                line_total = (parseFloat(updateSalesLineTotal) + parseFloat(addSalesTaxValue));
                taxGst = addSalesTaxValue;
            } else {
                line_total = parseFloat(salesLineTotal);
                var inclusive_tax_total = (mrpPrice - mrpPrice * (addSalesLineDiscount / 100));
                subTaxGst = (inclusive_tax_total / 100) * parseFloat(params.tax);
                taxGst = (subTaxGst * item_quantity);
            }
        }

        var inlinePrice = '';
        var inlineDiscount = '';
        //var inlineTax = '';
        /* pencils removed - double-click quick edit replaced them */

        // KOT setting
        var kotEnabled = (PosnicPro.local.get('table_options') === 'enable');

        var inlineNote = '';
        if (kotEnabled) {
            inlineNote =
                '<span class="sales-inline-hide p-1">' +
                '<i class="feather icon-edit-1 text-primary item-note-icon" ' +
                'onclick="return PosnicPro.sales.openItemNoteModal(this);" ' +
                'data-id="' + id + '" data-toggle="tooltip" title="Item note" data-t-title="lang_item_note" ' +
                'style="cursor:pointer;"></i>' +
                '<a href="#" id="item_note_' + id + '" class="item-note-editable" style="display:none;"></a>' +
                '</span>';
        }

        let item_unit = (typeof (params.unit) != "undefined" && params.unit !== null) ? params.unit : "qty";
        var kotHideStyle = (PosnicPro.sales.saleProcess === 'KOT') ? ' style="display:none;" ' : '';
        var colWidth = (PosnicPro.sales.saleProcess === 'KOT') ? 'width="60%"' : 'width="30%"';
        // whole-line editor door (owner ask): one pencil, every field
        var saleEditIcon = (PosnicPro.local.get('sale_quick_edit') === 'disable') ? '' :
            '<a href="javascript:void(0)" class="sale-line-act sale-line-edit" data-id="' + id + '" title="Edit price, qty, discount, tax" data-t-title="lang_edit_price_qty_discount_tax"><i class="feather icon-edit-2"></i></a>';
        var amountWeightButton = PosnicPro.sales.isWeighedItem(params) ? '<button type="button" class="btn btn-sm btn-outline-primary sale-weight-amount" data-id="' + id + '" title="Weigh for a requested amount" data-t-title="lang_weigh_for_a_requested_amount"><i class="feather icon-target" aria-hidden="true"></i> By amount</button>' : '';
        // Keep labels out of the cell text used by totals and receipts.
        var compactLabel = function (key, fallback) {
            return ' data-cart-label="' + PosnicPro.escapeHtml(PosnicPro.i18n?.t?.(key, fallback) || fallback) + '"';
        };
        var rowHTMLLine = '<tr id="touch_row_' + id + '" class="touch-sales-hover-effect border-top pt-3"' + (saleEditIcon ? ' data-sale-edit="' + id + '" tabindex="0"' : '') + '> ' +
            '    <td id="addSalesLineItemName_' + id + '" class="font_size14" data-id="' + PosnicPro.escapeHtml(item_name) + '" ' + colWidth + '>' + PosnicPro.escapeHtml(item_name) + inlineNote + '</td>' +
            '    <td id="addSalesLineItemQty_' + id + '" class="text-center add_circle font_size14">' + addLineItemQty + amountWeightButton + '</td>' +
            '    <td name ="addSalesLineItemUnit" id="addSalesLineItemUnit_' + id + '" ' + compactLabel('lang_unit_title', 'Unit') + ' class="text-center">' + item_unit + '</td>' +
            '    <td name ="addSalesLineItemPrice" id="addSalesLineItemPrice_' + id + '" ' + compactLabel('lang_price_title', 'Price') + ' class="font_size14" ' + kotHideStyle + '>' + mrpPrice.toFixed(digits) + inlinePrice + '</td>' +
            '    <td name ="addSalesLineItemDiscount" id="addSalesLineItemDiscountprint_' + id + '" ' + compactLabel('lang_disc_2', 'Disc') + ' class="text-center font_size14" ' + kotHideStyle + '>' + discount_percentages + inlineDiscount + '</td>' +
            '    <td name="addSalesLineItemTax" id="addSalesLineItemTax_' + id + '" ' + compactLabel('lang_module_tax', 'Tax') + ' class="text-center font_size14" ' + kotHideStyle + '>' + lineItemTax + '<span>%</span></td>' +
            '    <td name ="addSalesLineTotal" id="addSalesLineTotal_' + id + '" class="font_size14" ' + kotHideStyle + '>' + line_total.toFixed(digits) + '</td>' +
            '    <td id="addSalesRemoveLineItem_' + id + '" class="text-center font_size14">' + saleEditIcon + removeLineItem +
            '    </td>' +
            '    <td name="addSalesLineItemId" id="addSalesLineItemId_' + id + '" data-product-id="' + PosnicPro.escapeHtml(params.product_id || params.item_id || id) + '" data-line-id="' + PosnicPro.escapeHtml(params.line_id || '') + '" style="display:none;">' + id + '</td>' +
            '    <td id="addSalesLineItemTaxType_' + id + '" style="display:none;"><span class="badge badge-info-inverse">' + taxTypeText + '</span></td>' +
            '    <td id="addSalesLineItemSellingPrice_' + id + '" style="display:none;">' + params.selling_price + '</td>' +
            '    <td  name ="addSalesLineItemCompanyPrice"  id="addSalesLineItemCompanyPrice_' + id + '" style="display:none;">' + params.company_price + '</td>' +
            '    <td name ="addSalesLineItemBarcodeId" id="addSalesLineItemBarcodeId_' + id + '" style="display:none;">' + params.itemid + '</td>' +
            '    <td name ="addSalesLineItemSupplier" id="addSalesLineItemSupplier_' + id + '" style="display:none;">' + params.supplier + '</td>' +
            '    <td name ="addSalesLineDiscountAmount" id="addSalesLineDiscountAmount_' + id + '" style="display:none;">' + params.discount_amount + '</td>' +
            '    <td name ="addSalesLineDiscountPercentage" id="addSalesLineDiscountPercentage_' + id + '" style="display:none;">' + params.discount_percentage + '</td>' +
            '    <td id="addSalesLineavailableQty_' + id + '" style="display:none;">' + params.available_quantity + '</td>' +
            '    <td id="salesOrderType_' + id + '" style="display:none;">' + ordertype + '</td>' +
            '    <td id="salesType_' + id + '" style="display:none;">' + params.sales_type + '</td>' +
            '    <td id="instantStatus_' + id + '" style="display:none;">' + params.instant_status + '</td>' +
            '    <td id="returndecreSales_' + id + '" style="display:none;">' + returnqty + '</td>' +
            '    <td id="returnSalesIncreaseDecrease_' + id + '" style="display:none;">' + returnqty + '</td>' +
            '    <td id="returnavailable_' + id + '" style="display:none;">' + params.item_available_quantity + '</td>' +
            '    <td id="returnTotal_' + id + '" style="display:none;">0</td>' +
            '    <td id="returnLineTotal_' + id + '" style="display:none;">' + line_total + '</td>' +
            '    <td id="returnTaxLineTotal_' + id + '" style="display:none;">' + return_line_total + '</td>' +
            '    <td name="addSalesLinediscountval" id="addSalesLinediscountval_' + id + '" style="display:none;">' + addSalesLineDiscount + '</td>' +
            '    <td id="returnitemQuantity_' + id + '" style="display:none;">' + item_quantity + '</td>' +
            '    <td id="saleCategoryId_' + id + '" style="display:none;">' + params.category_id + '</td>' +
            '    <td id="saleCategoryName_' + id + '" style="display:none;">' + params.category_name + '</td>' +
            '    <td id="saleSupplierId_' + id + '" style="display:none;">' + params.supplier_id + '</td>' +
            '    <td id="saleSupplierName_' + id + '" style="display:none;">' + params.supplier_name + '</td>' +
            '    <td id="addSalesGstTax_' + id + '" style="display:none;">' + taxGst + '</td>' +
            '    <td id="returnSalesGstTax_' + id + '" style="display:none;">0.00</td>' +
            '    <td name ="addSalesLineItemDiscount" id="addSalesLineItemDiscount_' + id + '" style="display:none;">' + addSalesLineDiscount + '<span id="discountSign' + id + '">' + discountSign + '</span></td>' +
            '    <td id="returnItemChangeQuantityValue_' + id + '" style="display:none;">' + PosnicPro.sales.quantity.formatQty(item_quantity) + '</td>' +
            '    <td id="addSalesLineItemSubTotal_' + id + '" style="display:none;">' + mrpPrice + '</td>' +
            '    <td id="addSalesDiscount_' + id + '" style="display:none;">' + Math.abs(discount) + '</td>' +
            '    <td id="returnSalesDiscount_' + id + '" style="display:none;">' + Math.abs(returndiscount) + '</td>' +
            '    <td id="trackInventory_' + id + '" style="display:none;">' + params.track_inventory + '</td>' +
            '    <td id="negativeStock_' + id + '" style="display:none;">' + params.negative_stock + '</td>' +
            '    <td id="saleInlineItemPrice_' + id + '" style="display:none;">' + (params.sale_inline_item_price == null ? params.selling_price : params.sale_inline_item_price) + '</td>' +
            '    <td id="saleInlineDiscount_' + id + '" style="display:none;">' + params.sale_inline_discount_value + '</td>' +
            '    <td id="saleInlineDiscountPer_' + id + '" style="display:none;">' + params.sale_inline_discount_pervalue + '</td>' +
            '    <td id="addSalesLineItemNote_' + id + '" style="display:none;"></td>' +
            '</tr>';
        PosnicPro.sales.SaleTableLineItems[id] = {
            item_id: id,
            receipt_mrp: Number(params.receipt_mrp || Number(params.mrp_price) * Number(params.unit_conversion?.factor || 1)) || 0,
            product_id: params.product_id || params.item_id || id,
            parcel_charge: Number(params.parcel_charge) || 0,
            item_quantity: item_quantity,
            unit_conversion: params.unit_conversion,
            addSalesLineDiscount: addSalesLineDiscount,
            addSalesLineItemCompanyPrice_: params.company_price,
            addSalesLineItemPrice: params.selling_price,
            addSalesLineItemUnit: params.unit,
            Discount: Discount,
            available_quantity: params.available_quantity,
            tax: lineItemTax,
            tax_name: params.tax_name || '',
            tax_fields: params.tax_fields || [],
            addSalesLineItemDiscountAmount: params.discount_amount,
            addSalesLineItemDiscountPercentage: params.discount_percentage,
            addSalesLineItemAmount: mrpPrice,
            item_description: item_description,
            // Carried so the quantity buttons know this line is a weight
            // rather than a count. Without it they step by one, which for
            // something priced by the kilo is a whole kilo per press.
            item_weight_machine_based: params.item_weight_machine_based
        };

        /*Prepend & Replace With Table Row */
        /*If same product id add In To table replace With Matched Table Row*/
        var itemRecord = [];
        if ($('table#sales_new_items_table').find('#touch_row_' + id).length > 0) {
            $('#touch_row_' + id).replaceWith(rowHTMLLine);
            $('#touch_row_' + id).remove();
            // The API totals saved lines in their stored order. Reversing them
            // during payment reload changes half-paisa floating-point rounding
            // (Azure Table 6: 5667.37 becomes 5667.38).
            if (PosnicPro.sales.paymentOnlyMode === true) {
                $('#sales_new_items_table tbody').append(rowHTMLLine);
            } else {
                $('#sales_new_items_table tbody').prepend(rowHTMLLine);
            }
            itemRecord.push({ name: item_name, qty: item_quantity, price: mrpPrice, discount: $('#addSalesLineItemDiscountprint_' + id).text(), tax: $('#addSalesLineItemTax_' + id).text(), total: line_total.toFixed(digits) });
            db.customerDisplay.put({ id: id, 'clear': 'yes', 'get': 'yes', items: itemRecord });
        } else {
            // The API totals saved lines in their stored order. Reversing them
            // during payment reload changes half-paisa floating-point rounding
            // (Azure Table 6: 5667.37 becomes 5667.38).
            if (PosnicPro.sales.paymentOnlyMode === true) {
                $('#sales_new_items_table tbody').append(rowHTMLLine);
            } else {
                $('#sales_new_items_table tbody').prepend(rowHTMLLine);
            }
            itemRecord.push({ name: item_name, qty: item_quantity, price: mrpPrice, discount: $('#addSalesLineItemDiscountprint_' + id).text(), tax: $('#addSalesLineItemTax_' + id).text(), total: line_total.toFixed(digits) });
            db.customerDisplay.add({ id: id, 'clear': 'yes', 'get': 'yes', items: itemRecord });
        }
        var row = "touch_row_" + id;
        $("#" + row + '').addClass('table-highlight-row');
        setTimeout(function () {
            $("#" + row + '').removeClass('table-highlight-row');
        }, 500);

        $('#addSalesLineItemName_' + id).data('itemText', params).data('originalName', params.item_name || params.name || '');
        $('#sales_new_item_name').val('');
        /*Line Total Calculation using Below Function Call*/
        if (PosnicPro.sales.SaleAction !== 'return') {
            PosnicPro.sales.calculation.salesTableRowCart();
        }
        if (PosnicPro.sales.SaleAction === 'add') {
            PosnicPro.sales.customerViewDisplay();
        }

        // Auto-trigger weight reading for weight-based items
        if (!params._quantityConfirmed) PosnicPro.sales.checkAutoWeightTrigger(params);
    },
    customerViewDisplay: function () {
        //PosnicPro.customerview.customer_display_update();
    },
    openItemNoteModal: function (index) {
        var id = $(index).data('id');
        var $nameCell = $('#addSalesLineItemName_' + id);
        if ($nameCell.length === 0) {
            return;
        }

        var $noteCell = $('#addSalesLineItemNote_' + id);
        var existingNote = $noteCell.length ? $noteCell.text() : '';
        var defaultDescription = '';
        var itemData = PosnicPro.sales.SaleTableLineItems[id];
        if (itemData && typeof (itemData.item_description) !== 'undefined' && itemData.item_description !== null) {
            defaultDescription = itemData.item_description;
        }

        var textValue = existingNote !== '' ? existingNote : defaultDescription;
        var $editable = $('#item_note_' + id);
        if ($editable.length === 0) {
            return;
        }

        PosnicPro.sales.currentItemNoteId = id;

        // Initialise X-editable textarea once per row
        if (!$editable.data('item-note-editable')) {
            $editable.editable({
                type: 'textarea',
                tpl: '<textarea maxlength="500"></textarea>',
                pk: 1,
                placement: 'left',
                placeholder: PosnicPro.i18n.t('lang_item_description_here', 'Item description here...'),
                title: PosnicPro.i18n.t('lang_enter_comments', 'Enter comments'),
                inputclass: 'form-control form-control-sm textarea-height',
                emptytext: '',
                onblur: 'ignore',
                validate: function (value) {
                    if (value.length > 500) {
                        return 'Allowed 500 characters only';
                    }
                },
                success: function (k, val) {
                    var noteText = val || '';

                    // Persist note text into hidden cell and cache object
                    $('#addSalesLineItemNote_' + id).text(noteText);
                    if (PosnicPro.sales.SaleTableLineItems[id]) {
                        PosnicPro.sales.SaleTableLineItems[id].item_description = noteText;
                    }

                    // Hide the inline editable anchor and clear its visible text,
                    // so description does NOT show next to the item name
                    $('#item_note_' + id).text('').hide();

                    // Change the pencil icon color similar to payment note behavior
                    var $icon = $('#addSalesLineItemName_' + id + ' .item-note-icon');
                    if (noteText.length > 0) {
                        $icon.css({ color: '#5fd799' });
                    } else {
                        $icon.css({ color: '#506fe4' });
                    }

                    if (PosnicPro.sales.currentItemNoteId === id) {
                        PosnicPro.sales.currentItemNoteId = null;
                    }
                }
            });
            $editable.data('item-note-editable', true);
        }

        // Set the current value for this open and toggle the popup
        $editable.editable('setValue', textValue, true);
        $editable.text('');
        $editable.show();
        $editable.editable('toggle');

        // Opening a note editor must never fetch catalogue copy or mutate the
        // order. Only the explicit save callback above writes an instruction.

    },

    /*add new trash remove if unwanted addline items in touch sale order*/
    removeAddsalesLineRowItems: function (id) {
        /*
         * No confirmation (owner: "its not destructive. he can add back").
         * Taking a line off an unsaved cart is undone by scanning the item
         * again, and a modal between the cashier and that is pure friction
         * at the counter. Voiding a SAVED sale is the destructive one, and
         * that keeps its manager gate.
         */
        PosnicPro.sales.deleteConfirmation = true;
        if (PosnicPro.sales.deleteConfirmation) {
            if ($('#instantStatus_' + id).text() === 'ok') {
                var params = {
                    url: 'items/deleteInstant',
                    data: JSON.stringify({
                        id: id
                    })
                };
                PosnicPro.delete(params, function () {

                });
            }
            $('#touch_row_' + id).remove();
            db.customerDisplay.where('id').equals(id).delete();
            delete PosnicPro.sales.SaleTableLineItems[id];
            PosnicPro.sales.calculation.salesTableRowCart();
            PosnicPro.sales.customerViewDisplay();
            var lineItemLength = PosnicPro.sales.addLineTable.length;
            if (lineItemLength === 0) {
                $("#save_submit,#check_button").attr("disabled", true);
                PosnicPro.sales.setDefaults();
            }
            PosnicPro.sales.deleteConfirmation = false;
        } else {
            PosnicPro.sales.callbackRegistry = {
                name: 'removeAddsalesLineRowItems',
                arguments: id
            };
            $('#delete_lineitem_modal').modal('show');
            $('#sale_line_item_remove').show();
            $('#receiving_line_item_remove').hide();
        }
    },
    /*delete confirmation*/
    deleteConfirmed: function () {
        $('#delete_lineitem_modal').modal('hide');
        $('#sale_line_item_remove').hide();
        PosnicPro.sales.deleteConfirmation = true;
        window['PosnicPro']['sales']['' + PosnicPro.sales.callbackRegistry.name](PosnicPro.sales.callbackRegistry.arguments);
    },
    customerBalanceCheck: function () {
        if (PosnicPro.sales.addLineTable.length > 0) {
            var total = '';
            if (PosnicPro.sales.SaleAction === 'return') {
                total = $('#refund_grand_total').text().replace(/,/g, '');

            } else {
                total = $('#sales_new_grand_total').text().replace(/,/g, '');
            }
            var amount = $('#sales_new_given_amount').val();
            var balance = PosnicPro.sales.sub(amount, total);
            balance = (balance).toFixed(PosnicPro.sales.currencyDigits ?? 2);
            $('#sales_new_balance_amount').html(balance);
        } else {
            $('#sales_new_given_amount').val('0.00');
            $('#refund_grand_total,#sales_new_grand_total').text('0.00');
            return false;
        }
        PosnicPro.sales.customerViewDisplay();
    },
    clearChangedHold: function () {
        const review = document.getElementById('changed-hold-review');
        if (review) {
            review.previousElementSibling?.classList.remove('d-none');
            review.remove();
        }
        document.getElementById('changed-hold')?.close();
    },
    // A 409 belongs to this particular open order. Keep the edits available
    // for comparison and prevent every Pay shortcut from retrying the old version.
    reviewChangedHold: function () {
        const sales = PosnicPro.sales;
        const bill = sales.EditRecentSaleParams;
        if (!bill?.changedHold || bill.changedHold.id !== sales.editSaleId) return false;
        const root = document.getElementById('sales_new');
        if (!root || root.querySelector('#changed-hold[open]')) return true;
        root.querySelector('#changed-hold')?.remove();
        const text = (key, fallback) => PosnicPro.i18n.t(key, fallback);
        let review = root.querySelector('#changed-hold-review');
        const pay = root.querySelector('.salesBalanceAmount .custom_balance');
        if (!bill.changedHold.beforeEdit && !review && pay) {
            review = document.createElement('button');
            review.type = 'button';
            review.id = 'changed-hold-review';
            review.className = 'btn btn-primary';
            review.style.cssText = 'min-height:44px;white-space:normal;max-width:100%';
            review.textContent = text('lang_review_changes','Review changes');
            review.onclick = () => sales.reviewChangedHold();
            pay.classList.add('d-none');
            pay.after(review);
        }
        const dialog = document.createElement('dialog');
        dialog.id = 'changed-hold';
        if (bill.changedHold.beforeEdit) dialog.dataset.beforeEdit = '';
        dialog.setAttribute('aria-labelledby', 'changed-hold-title');
        dialog.setAttribute('aria-describedby', 'changed-hold-status changed-hold-question');
        dialog.style.cssText = 'width:min(440px,calc(100% - 24px));max-height:92dvh;overflow:auto;overflow-wrap:anywhere;padding:clamp(16px,3vw,26px);border:1px solid var(--theme-border-color);border-radius:12px;color:var(--theme-text-primary);background:var(--theme-card-bg)';
        dialog.innerHTML = '<strong id="changed-hold-title" style="display:block;font-size:1.3em"></strong>' +
            '<p id="changed-hold-status" class="my-3"></p><p id="changed-hold-question"></p>' +
            '<footer style="display:flex;gap:12px;flex-wrap:wrap"><button type="button" class="btn btn-outline-primary" autofocus></button>' +
            '<button type="button" class="btn btn-primary"></button></footer>';
        const [back, refresh] = dialog.querySelectorAll('button');
        const route = location.hash;
        const {currencyChanged, parkedCurrency, parkedDigits, outletCurrency, outletDigits, beforeEdit} = bill.changedHold;
        const canReload = !currencyChanged && bill.changedHold.stillParked && route === '#/sales/' + sales.editSaleId + '/hold';
        const loadIssue = bill.changedHold.loadIssue;
        const retry = loadIssue === 'retry';
        dialog.querySelector('strong').textContent = loadIssue
            ? text('lang_parked_title','Parked')
            : currencyChanged
            ? text('lang_currency','Currency') + ' · ' +
                (parkedCurrency === outletCurrency ? text('lang_format','Format') : text('lang_read_only','Read only'))
            : bill.changedHold.amountChanged
            ? text('lang_total_pending_review','Total pending review')
            : text('lang_held_order_changed','This sale has changed');
        const unavailable = beforeEdit && !bill.changedHold.stillParked;
        dialog.querySelector('#changed-hold-status').textContent = retry
            ? text('lang_could_not_load_sales_try_again','Could not load sales. Try again.')
            : loadIssue ? text('lang_unavailable','Unavailable')
            : unavailable
            ? text('lang_check_payment_status','Check payment status')
            : (beforeEdit ? text('lang_parked_title','Parked') : text('lang_not_saved','Not saved')) +
            ' · ' + (currencyChanged ? text('lang_unpaid','Unpaid') : text('lang_check_payment_status','Check payment status'));
        if (currencyChanged) {
            const comparison = document.createElement('dl');
            comparison.id = 'changed-hold-currency';
            comparison.style.cssText = 'display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 12px';
            for (const [label, code, places] of [
                [text('lang_parked_title','Parked'), parkedCurrency, parkedDigits],
                [text('lang_branch_title','Branch'), outletCurrency, outletDigits]
            ]) {
                const term = document.createElement('dt'), value = document.createElement('dd');
                term.textContent = label;
                value.style.cssText = 'text-align:end;margin:0;font-weight:600';
                const unit = document.createElement('bdi');
                unit.textContent = /^[A-Z]{3}$/.test(code || '') ? code : '—';
                if (parkedCurrency === outletCurrency && Number.isInteger(places) && places >= 0 && places <= 4) {
                    const options = {minimumFractionDigits: places, maximumFractionDigits: places};
                    let format;
                    try { format = new Intl.NumberFormat(document.documentElement.lang || undefined, options); }
                    catch { format = new Intl.NumberFormat(undefined, options); }
                    unit.textContent += ' · ' + format.format(0);
                }
                value.append(unit);
                comparison.append(term, value);
            }
            dialog.querySelector('#changed-hold-status').after(comparison);
            dialog.setAttribute('aria-describedby','changed-hold-status changed-hold-currency changed-hold-question');
        }
        const {amountChanged, previousMinor, currentMinor, digits} = bill.changedHold;
        if (amountChanged && Number.isSafeInteger(currentMinor) && Number.isInteger(digits) && digits >= 0 && digits <= 4) {
            const options = {minimumFractionDigits: digits, maximumFractionDigits: digits};
            let format;
            try { format = new Intl.NumberFormat(document.documentElement.lang || undefined, options); }
            catch { format = new Intl.NumberFormat(undefined, options); }
            const totals = document.createElement('dl');
            totals.id = 'changed-hold-totals';
            totals.style.cssText = 'display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px 12px;font-variant-numeric:tabular-nums';
            for (const [label, amount] of [[text('lang_previous','Previous'), previousMinor], [text('lang_current','Current'), currentMinor]]) {
                if (!Number.isSafeInteger(amount)) continue;
                const term = document.createElement('dt'), value = document.createElement('dd');
                term.textContent = label;
                value.style.cssText = 'text-align:end;margin:0;font-weight:600';
                value.textContent = format.format(amount / 10 ** digits);
                totals.append(term, value);
            }
            dialog.querySelector('#changed-hold-question').before(totals);
            dialog.setAttribute('aria-describedby','changed-hold-status changed-hold-totals changed-hold-question');
        }
        dialog.querySelector('#changed-hold-question').hidden = unavailable;
        dialog.querySelector('#changed-hold-question').textContent = unavailable ? '' : beforeEdit
            ? text('lang_refund_currency_check','Check the receipt currency and decimal places in Sales history.')
            : text('lang_discard_unsaved_changes','Discard unsaved changes?');
        // Direct links have no unsaved edits and no usable cart behind the dialog.
        back.hidden = !!beforeEdit && !retry;
        back.textContent = retry ? text('lang_sales_history','Sales history') : text('lang_back_title','Back');
        refresh.textContent = retry ? text('lang_retry','Retry') : canReload ? text('lang_reload','Reload') : text('lang_sales_history','Sales history');
        for (const button of [back, refresh]) {
            button.style.cssText = 'min-height:44px;flex:1 1 auto;white-space:normal;outline-offset:3px';
            button.onfocus = () => { button.style.outline = '3px solid var(--theme-text-primary)'; };
            button.onblur = () => { button.style.outline = ''; };
        }
        dialog.onkeydown = event => {
            event.stopPropagation();
            if (event.repeat && ['Enter',' '].includes(event.key)) event.preventDefault();
        };
        back.onclick = () => dialog.close();
        refresh.onclick = () => {
            if (bill !== sales.EditRecentSaleParams || location.hash !== route) return dialog.close();
            if (retry) {
                if (refresh.hasAttribute('aria-busy')) return;
                refresh.setAttribute('aria-busy', 'true');
                refresh.setAttribute('aria-disabled', 'true');
                const status = dialog.querySelector('#changed-hold-status');
                status.setAttribute('role', 'status');
                status.textContent = text('lang_loading_3','Loading…');
                sales.view.showSalesEditPage(sales.editSaleId, { parkedOnly: true, retryDialog: dialog });
                return;
            }
            if (canReload) location.reload();
            else { dialog.close(); location.hash = '#/sales'; }
        };
        dialog.onclose = () => {
            if (!dialog.isConnected) return;
            dialog.remove();
            if (bill === sales.EditRecentSaleParams && location.hash === route) {
                if (beforeEdit) location.hash = '#/sales';
                else (review || root.querySelector('#sales_new_item_name'))?.focus();
            }
        };
        root.append(dialog);
        dialog.showModal();
        (beforeEdit ? refresh : back).focus();
        return true;
    },
    openTenderModel: function (methodsReady, focusTender) {
        if (PosnicPro.sales.reviewChangedHold()) return false;
        const digits = PosnicPro.sales.currencyDigits ?? 2;
        if (window.location.hash === '#/sales/new' && !$('#sales_new_customer_id').val() &&
            String($('#sales_new_customer_name').val() || '').trim() &&
            PosnicPro.checkoutCustomerFields?.()?.some(field => field.endsWith(':required'))) {
            if (PosnicPro.userACL?.customer?.write) hasher.setHash('sales/customers/new');
            else PosnicPro.alert('warning', PosnicPro.i18n.t('lang_select_a_saved_customer_or_use_walk_in', 'Select a saved customer or use Walk-in.'));
            return;
        }
        if (!PosnicPro.sales.paymentOnlyMode && PosnicPro.sales.saleProcess !== 'KOT' && PosnicPro.saleExtensions?.dispatch('checkout')) return;

        // Load methods from this till's API each time. Startup may still be
        // loading, or settings/sync may have changed since the screen opened.
        if (methodsReady !== true && typeof PosnicPro.get === 'function') {
            if (PosnicPro.sales._loadingPaymentMethods) return;
            PosnicPro.sales._loadingPaymentMethods = true;
            var paymentRoute = window.location.hash, paymentSale = PosnicPro.sales.editSaleId;
            var failMethods = function () {
                PosnicPro.sales._loadingPaymentMethods = false;
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_captain_payment_settings_failed', 'Could not load payment settings. Please retry.'));
            };
            PosnicPro.get('setting/getPaymentAll', function (response) {
                PosnicPro.sales._loadingPaymentMethods = false;
                if (!response || response.type !== 'success' || !Array.isArray(response.data)) { failMethods(); return; }
                PosnicPro.configPaymentType = response.data.map(function (row) { return { payment_value: row.payment_value, enabled: row.enabled !== false }; });
                if (window.location.hash !== paymentRoute || PosnicPro.sales.editSaleId !== paymentSale) return;
                PosnicPro.sales.openTenderModel(true, focusTender);
            }, failMethods);
            return;
        }
        // ✅ Reset submission flag when opening tender modal
        PosnicPro.sales.submissionInProgress = false;
        $("#save_btn").prop('disabled', false);
        $("#save_submit").removeClass('disabled');
        
        // Taking payment must not silently reprice a bill already issued.
        const recorded = PosnicPro.sales.EditRecentSaleParams.recorded_bill;
        const savedPayable = recorded && recorded.collectedTip
            ? Number(recorded.sales_total) + recorded.collectedTip
            : Number(PosnicPro.sales.EditRecentSaleParams.sales_total);
        const currentPayable = Number(PosnicPro.sales.extraDiscount.sale_new_tot);
        if (PosnicPro.sales.paymentOnlyMode === true &&
            (!Number.isFinite(savedPayable) || !Number.isFinite(currentPayable) ||
             savedPayable.toFixed(digits) !== currentPayable.toFixed(digits))) {
            $('#save_btn').prop('disabled', true);
            PosnicPro.alert('error', 'The payment total differs from the saved bill. Reload the bill and review its tax, discounts and charges before taking payment.');
            return;
        }
        const saleNewTot = PosnicPro.sales.extraDiscount.sale_new_tot;
        var current_balance = $('#customer_current_balance').val();
        $('.walletbalance').number(current_balance);
        let checked = $("#sales_new_customer_partial_balance").val();
        // walk-in sales must not be refused: fill from the cached default
        // customer when nothing was chosen (see ensureCustomer)
        if (PosnicPro.sales.ensureCustomer) { PosnicPro.sales.ensureCustomer(); }
        PosnicPro.sales.refreshCustomerAccount();
        var customer_name = $("#sales_new_customer_name").val();
        // In payment-only tender (opened from Add Payment icon), align Unpaid toggle with
        // the existing sale payment_status so that Paid/Unpaid from history is reflected.
        if (PosnicPro.sales.paymentOnlyMode === true) {
            var status = (PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.payment_status) || 'Paid';
            var saleProcess = (PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.sale_process) || '';
            var normalizedStatus = String(status).toLowerCase();
            // Treat anything that is NOT clearly unpaid/cancelled as Paid
            var isUnpaidLike = (normalizedStatus.indexOf('unpaid') !== -1 || normalizedStatus.indexOf('cancel') !== -1);
            var isPaid = !isUnpaidLike;

            // Requirement 1: For Add-process rows with Unpaid status, when opening
            // Add Payment the payment toggle should default to Paid (ON).
            if (saleProcess === 'Add' && isUnpaidLike) {
                isPaid = true;
            }

            // KOT History settlement still always opens as Paid regardless of
            // previous payment_status.
            if (PosnicPro.kotorder && PosnicPro.kotorder.Settlement === true) {
                isPaid = true;
            }

            $('#unpaid_payment_toggle')
                .prop('disabled', false)
                .prop('checked', isPaid)
                .trigger('change');
        }

        // In payment-only mode from Unpaid list, skip normal validations
        if (!PosnicPro.sales.paymentOnlyMode && ($('#sales_new_items_table tbody tr').find(':nth-child(8)').text() === '' || customer_name === '')) {
            if (customer_name === '') {
                $('.toggle-customer-user').css({ display: 'block' });
                PosnicPro.sales.setCustomerPopup(true);
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_customer_name', 'Enter a customer name.'));
                return false;
            }
            $('#collapseOne').removeClass("show");
            $('#collapseTwo').addClass("show");
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_add_at_least_one_item', 'Add at least one item.'));
            $('#sales_new_item_name').focus();
            return false;
        }

        if (!PosnicPro.sales.paymentOnlyMode && saleNewTot < 0) {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_payment_amount_greater_than_zero', 'Enter a payment amount greater than zero.'));
            return false;
        }

        // When table order is enabled and NOT in return/payment-only flow,
        // require Discount Note on PAY only if there is any discount
        if (!PosnicPro.sales.paymentOnlyMode &&
            PosnicPro.local.get('table_options') === 'enable' &&
            PosnicPro.sales.SaleAction !== 'return') {

            var totalDiscountTender = parseFloat($('#discount_sale_amount').text().replace(/,/g, ''));
            totalDiscountTender = isNaN(totalDiscountTender) ? 0 : totalDiscountTender;

            var extraDiscountTender = parseFloat($('#extraDisc').text());
            extraDiscountTender = isNaN(extraDiscountTender) ? 0 : extraDiscountTender;

            var hasAnyDiscountTender = (Math.abs(totalDiscountTender) > 0 || Math.abs(extraDiscountTender) > 0);

            // if (hasAnyDiscountTender) {
            //     var discountNoteTender = $.trim($('#discount_description').val() || '');
            //     if (discountNoteTender === '') {
            //         PosnicPro.alert('error', PosnicPro.i18n.t('lang_please_enter_discount_note_before_proceedi', 'Please enter Discount Note before proceeding to payment.'));
            //         // Open the Discount Note popup and focus the editor, same as in cartOrderSubmit
            //         $('#discount_description').text('');
            //         $('#discount_description').show().editable('show');
            //         setTimeout(function () {
            //             $('.editable-container:last textarea, .editable-container:last input').focus();
            //         }, 10);
            //         return false;
            //     } 
            // }
        }

        // In payment-only flow (from unpaid payment toggle), label the main action as 'Pay'
        if (PosnicPro.sales.paymentOnlyMode === true) {
            $('.changeSalesBtnText').html('<lang class="lang_pay_2">Pay</lang>');
        }

        var isKotPaymentOnlyFlow = (PosnicPro.sales.kotPaymentMode === true &&
            PosnicPro.sales.paymentOnlyMode === true);

        if (isKotPaymentOnlyFlow && PosnicPro.sales.EditRecentSaleParams) {
            var tableNo = (PosnicPro.sales.EditRecentSaleParams.table_number || '').toString();
            var pax = PosnicPro.sales.EditRecentSaleParams.person_count;
            var orderType = PosnicPro.sales.EditRecentSaleParams.dine_type || PosnicPro.sales.dineType || '';

            $('#kot_payment_table_no').text(tableNo !== '' ? tableNo : '-');
            $('#kot_payment_pax').text((pax !== undefined && pax !== null && pax !== '') ? pax : '-');
            $('#kot_payment_order_type').text(orderType !== '' ? orderType : '-');
            $('.kot-payment-info').show();

            // In KOT History settlement payment-only flow, hide the editable
            // tender Tables/PAX selector card inside the tender sidebar so
            // the user only sees the read-only KOT Details above.
            $('#infobar-settings-sidebar-tender-details .tender-tables-card').closest('.email-leftbar').hide();
        } else {
            $('.kot-payment-info').hide();
            // For all other payment flows, ensure the tender Tables/PAX card
            // in the tender sidebar is visible as usual.
            $('#infobar-settings-sidebar-tender-details .tender-tables-card').closest('.email-leftbar').hide();
        }

        if (PosnicPro.sales.SaleAction === 'add') {
            $('.payment_mode').val('Cash');
            $('.payment_mode').attr('checked', false);
            $('#tendered_payment_method').text(PosnicPro.i18n.t('lang_cash_title', 'Cash'));
        }
        $(".infobar-settings-sidebar-overlay").css({ "background": "rgba(0,0,0,0.4)", "position": "fixed" });
        $("#infobar-settings-sidebar-tender-details").addClass("sidebarview");
        $('#tenderpage').show();
        if (PosnicPro.sales.SaleAction === 'return') {
            $('.cancel-save-hide-show').hide();
        } else {
            $('.cancel-save-hide-show').show();
        }
        $('#newsalespage').hide();
        PosnicPro.sales.saleDoneTimer.stop();
        $('#tendered_subtotal').text($('#sales_new_subtotal').text());
        $('#tendered_discount').text($('#discount_sale_amount').text());
        $('#tendered_tax').text($('#tax').text());
        $('.tendered_total,#tendered_payment').text(saleNewTot.toFixed(digits));
        $('#tendered_amount').val(saleNewTot.toFixed(digits));
        $('#tendered_balance').text('0.00');
        $('#render_amount').html('');
        PosnicPro.sales.renderTenderReceiptPreview();
        var currency = PosnicPro.local.get('currencySign');
        
        // Reset denomination counts
        PosnicPro.sales.denominationCounts = {};
        
        // Get denominations from database or generate universal default
        let denominations = [];
        if (PosnicPro.sales.SaleDenomination && PosnicPro.sales.SaleDenomination.length > 0) {
            // Use denominations from database (preferred method)
            denominations = PosnicPro.sales.SaleDenomination.map(d => parseFloat(d.amount)).sort((a, b) => a - b);
        } else {
            denominations = PosnicPro.sales.defaultDenominations();
        }
        
        // Build denomination HTML
        let renderAmount = '';
        denominations.forEach((denom) => {
            PosnicPro.sales.denominationCounts[denom] = 0;
            
            renderAmount += 
                '<div class="col-6 col-lg-3 mb-2" style="padding: 3px;">' +
                    '<div class="denom-card-' + denom + '" style="border: 1px solid #ddd; border-radius: 6px; padding: 6px; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.06);">' +
                        '<div id="controls-' + denom + '" style="display: none; align-items: center; gap: 4px; margin-bottom: 4px;">' +
                            '<button onclick="PosnicPro.sales.decreaseDenom(' + denom + '); return false;" style="flex: 1; height: 28px; padding: 0; font-size: 20px; line-height: 28px; font-weight: 600; border-radius: 4px; background: #f8b4b4; color: #fff; border: none; cursor: pointer;">−</button>' +
                            '<button onclick="PosnicPro.sales.increaseDenom(' + denom + '); return false;" style="flex: 1; height: 28px; padding: 0; font-size: 20px; line-height: 28px; font-weight: 600; border-radius: 4px; background: #90ee90; color: #fff; border: none; cursor: pointer;">+</button>' +
                        '</div>' +
                        '<div style="position: relative;">' +
                            '<span id="count-' + denom + '" style="position: absolute; top: -4px; left: -4px; display: none; font-size: 11px; min-width: 20px; padding: 2px 5px; background: #34495e; color: #fff; border-radius: 10px; font-weight: 700; text-align: center; z-index: 10; box-shadow: 0 1px 3px rgba(0,0,0,0.3);">0</span>' +
                            '<button id="denom-btn-' + denom + '" onclick="PosnicPro.sales.increaseDenom(' + denom + '); return false;" style="width: 100%; font-weight: 600; font-size: 13px; padding: 6px 4px; background: #fff; color: #3498db; border: 1.5px solid #3498db; border-radius: 4px; cursor: pointer; transition: all 0.2s;">' + 
                                currency + ' <span style="white-space:nowrap">' + denom.toFixed(digits) + '</span>' +
                            '</button>' +
                        '</div>' +
                    '</div>' +
                '</div>';
        });
        
        $('#render_amount').append(renderAmount);
        
        // Load saved denomination data if editing a sale
        PosnicPro.sales.renderCharges();
        if (PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.denomination_values) {
            let savedDenominations = PosnicPro.sales.EditRecentSaleParams.denomination_values;
            if (Array.isArray(savedDenominations) && savedDenominations.length > 0) {
                savedDenominations.forEach(function(denomData) {
                    let denom = parseFloat(denomData.cash);
                    let count = parseInt(denomData.value);
                    
                    if (PosnicPro.sales.denominationCounts.hasOwnProperty(denom)) {
                        PosnicPro.sales.denominationCounts[denom] = count;
                        
                        // Update UI
                        let $countBadge = $('#count-' + denom);
                        let $denomBtn = $('#denom-btn-' + denom);
                        let $controls = $('#controls-' + denom);
                        
                        $countBadge.text(count);
                        if (count > 0) {
                            $countBadge.css('display', 'inline-block');
                            $controls.css('display', 'flex');
                            $denomBtn.css({
                                'background': '#3498db',
                                'color': '#fff',
                                'border-color': '#3498db'
                            });
                        }
                    }
                });
                
                // Update tender amount from loaded denominations
                PosnicPro.sales.updateTenderFromDenominations();
                
                // Immediately disable unused denominations in edit mode
                PosnicPro.sales.checkDenominationDisableLogic();
            }
        }

        // if (PosnicPro.sales.tablesList.length > 0) {
        //     // Only control the Tables/PAX card inside the tender sidebar.
        //     // Do not touch the KOT table-selection sidebar, which reuses the
        //     // same .tables-list-hide class.
        //     $('#infobar-settings-sidebar-tender-details .tables-list-hide').show();
        //     $('#tables_list').empty();

        //     let tableHtml = '';
        //     let isTableFound = false;
        //     $.each(PosnicPro.sales.tablesList, function (key, val) {
        //         let btnClass = (PosnicPro.sales.selectedTable && PosnicPro.sales.selectedTable.tableNumber === val.tableNumber) ? 'active btn-primary' : 'btn-outline-secondary';
        //         if (PosnicPro.sales.selectedTable && PosnicPro.sales.selectedTable.tableNumber === val.tableNumber) {
        //             isTableFound = true;
        //         }
        //         tableHtml += '<div class="col-12 col-lg-4 mb-2">' +
        //             '<span>' +
        //             '<button type="button" class="btn btn-block ' + btnClass + ' table_select" data-id="' + val.id + '">' + val.tableNumber +
        //             '</button></span>' +
        //             '</div>';
        //     });

        //     // Add Custom Table Input Field
        //     let customTableValue = (!isTableFound && PosnicPro.sales.selectedTable && PosnicPro.sales.selectedTable.tableNumber) ? PosnicPro.sales.selectedTable.tableNumber : '';
        //     tableHtml += '<div class="col-12 col-lg-4 mb-2">' +
        //         '<span>' +
        //         '<input type="text" class="form-control" id="custom_table_input" placeholder="Enter Table Number" data-t-placeholder="lang_enter_table_number" autocomplete="off" value="' + customTableValue + '">' +
        //         '</span>' +
        //         '</div>';

        //     $('#tables_list').html(tableHtml);

        //     $(document).off('click', '.table_select').on('click', '.table_select', function () {
        //         $('.table_select').removeClass('active btn-primary').addClass('btn-outline-secondary');
        //         $(this).removeClass('btn-outline-secondary').addClass('active btn-primary');
        //         $('#custom_table_input').val('');
        //         PosnicPro.sales.selectedTable = {
        //             id: $(this).data('id'),
        //             tableNumber: $(this).text().replace('Table ', '').trim()
        //         };
        //     });

        //     $(document).off('input', '#custom_table_input').on('input', '#custom_table_input', function () {
        //         $('.table_select').removeClass('active btn-primary').addClass('btn-outline-secondary');
        //         PosnicPro.sales.selectedTable = {
        //             id: null,
        //             tableNumber: $(this).val()
        //         };
        //     });

        // } else {
        //     // When there are no configured tables, hide the tender's
        //     // Tables/PAX card but leave the KOT sidebar untouched.
        //     $('#infobar-settings-sidebar-tender-details .tables-list-hide').hide();
        // }

        let personsList = [1, 2, 3, 4, 5];
        let personsHtml = '';
        let isPersonFound = false;
        $.each(personsList, function (key, val) {
            let btnClass = (PosnicPro.sales.selectedPerson == val)
                ? 'active btn-primary'
                : 'btn-outline-secondary';
            if (PosnicPro.sales.selectedPerson == val) {
                isPersonFound = true;
            }

            let iconsHtml = '';
            for (let i = 0; i < val; i++) {
                iconsHtml += '<i class="feather icon-user mr-1"></i>';
            }

            personsHtml += '<div class="col-12 col-lg-4 mb-2">' +
                '<span>' +
                '<button type="button" class="btn btn-block ' + btnClass + ' person_select" data-id="' + val + '">' +
                iconsHtml +
                '</button></span>' +
                '</div>';
        });

        // Add Custom Input Field
        let customPersonValue = (!isPersonFound && PosnicPro.sales.selectedPerson) ? PosnicPro.sales.selectedPerson : '';
        personsHtml += '<div class="col-12 col-lg-4 mb-2">' +
            '<span>' +
            '<input type="number" class="form-control" id="custom_person_input" placeholder="Enter Person Count" data-t-placeholder="lang_enter_person_count" autocomplete="off" min="1" value="' + customPersonValue + '">' +
            '</span>' +
            '</div>';

        $('#persons_list').html(personsHtml);
        $(document).off('click', '.person_select').on('click', '.person_select', function () {
            $('.person_select').removeClass('active btn-primary').addClass('btn-outline-secondary');
            $(this).removeClass('btn-outline-secondary').addClass('active btn-primary');
            $('#custom_person_input').val('');
            PosnicPro.sales.selectedPerson = $(this).data('id');
        });

        $(document).off('input', '#custom_person_input').on('input', '#custom_person_input', function () {
            $('.person_select').removeClass('active btn-primary').addClass('btn-outline-secondary');
            PosnicPro.sales.selectedPerson = $(this).val();
        });

        // For all tender flows (Add / Edit / payment-only, including KOT
        // payment), keep the tender's Tables/PAX card hidden, without
        // changing visibility of the KOT order sidebar.
        $('#infobar-settings-sidebar-tender-details .tables-list-hide').hide();

        $('.showhidewalletamount,.showhidDue').hide();
        if (checked === 'true') {
            let wallet_balance = parseFloat($('#customer_current_balance').val());
            $('.showhidewallet,.showhidDue').show();
            $('.partial_amount').removeAttr('disabled');
            if (PosnicPro.sales.SaleAction === 'add' || PosnicPro.sales.EditRecentSaleParams.sale_process === 'Hold') {
                $('#Partial_amount').val(saleNewTot.toFixed(digits));
                if (wallet_balance > 0) {
                    $('#wallet_balance').attr('disabled', false);
                } else {
                    $('#wallet_balance').attr('disabled', 'disabled');
                }
            } else {
                /*
                 * partial_amounts is the money ALREADY taken on this sale. On a
                 * settlement nothing has been taken yet, so this opened the Pay
                 * amount box on 0.00 and the customer's whole table then read as
                 * an overpayment. Where something HAS been paid the box still
                 * opens on it, which is what a partial top-up wants.
                 *
                 * parseFloat also keeps a stored string from throwing on
                 * toFixed, which used to abort the whole tender silently.
                 */
                var alreadyPaid = parseFloat(PosnicPro.sales.EditRecentSaleParams.partial_amounts) || 0;
                $('#Partial_amount').val((alreadyPaid > 0 ? alreadyPaid : saleNewTot).toFixed(digits));
                if (PosnicPro.sales.EditRecentSaleParams.wallet_amount > 0) {
                    $('#wallet_balance').prop('checked', false);
                    $('.showhidewallet').hide();
                    $('.showhidewalletamount').show();
                    $('.walleteditamount').html(PosnicPro.sales.EditRecentSaleParams.wallet_amount.toFixed(digits));
                    let amount = PosnicPro.sales.EditRecentSaleParams.wallet_amount - PosnicPro.sales.EditRecentSaleParams.partial_amounts;
                    let strAmount = amount.toString();
                    let amounts = strAmount.replace(/([-])+/g, '');
                    $('.payeditamount').number(amounts, digits);
                    $('.payedittext').html(PosnicPro.sales.EditRecentSaleParams.payment_mode);
                } else {
                    $('.showhidewalletamount').hide();
                }
                if (wallet_balance > 0) {
                    $('#wallet_balance').attr('disabled', false);
                } else {
                    $('#wallet_balance').attr('disabled', 'disabled');
                }
            }
        } else {
            $('.showhidewallet').hide();
            $('.partial_amount').attr('disabled', 'disabled');
            $('.partial_amount').val(saleNewTot.toFixed(digits));
        }

        // In payment-only flow (Add Payment from Sales History), allow
        // editing Pay amount only when this sale is actually a partial
        // flow (partial customer / partial sale) *and* the status is
        // Unpaid / Partial. For normal customers and fully paid sales,
        // keep Pay amount locked (disabled).
        if (PosnicPro.sales.paymentOnlyMode === true) {
            var partialFlag = (PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.partial_check);
            var domPartialFlag = $('#sales_new_customer_partial_balance').val();
            var customerPartialFlag = (PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.customer_partial);

            var partialFlagStr = (partialFlag !== undefined && partialFlag !== null)
                ? String(partialFlag).toLowerCase()
                : '';
            var domPartialStr = (domPartialFlag !== undefined && domPartialFlag !== null)
                ? String(domPartialFlag).toLowerCase()
                : '';
            var customerPartialStr = (customerPartialFlag !== undefined && customerPartialFlag !== null)
                ? String(customerPartialFlag).toLowerCase()
                : '';

            // Treat any explicit "true"/"partial" indicator as a
            // partial-payment capable flow (either sale-level or
            // customer-level).
            var hasPartialCapability = (
                partialFlagStr === 'true' ||
                domPartialStr === 'true' ||
                domPartialStr === 'partial' ||
                customerPartialStr === 'true'
            );

            // Only allow editing when the existing sale status is either
            // Unpaid or Partial (e.g. "Partialy Paid"). Fully paid sales
            // should not reopen an editable Pay amount field.
            var statusForPartial = (PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.payment_status) || '';
            var normalizedStatusForPartial = String(statusForPartial).toLowerCase();
            var isUnpaidOrPartialStatus = (
                normalizedStatusForPartial.indexOf('unpaid') !== -1 ||
                normalizedStatusForPartial.indexOf('partial') !== -1
            );

            var isPartialFlow = hasPartialCapability && isUnpaidOrPartialStatus;

            if (isPartialFlow) {
                $('.partial_amount').removeAttr('disabled');
                $('.showhidDue').show();
            } else {
                // For normal customers (no partial flag) or fully paid
                // sales, ensure the field stays locked so user cannot
                // type Pay amount.
                $('.partial_amount').attr('disabled', 'disabled');
            }
        }
        let Partial_amount = parseFloat($('#Partial_amount').val());
        Partial_amount = isNaN(Partial_amount) ? 0 : Partial_amount;
        let balanceDue = PosnicPro.sales.sub(saleNewTot, Partial_amount).toFixed(digits);
        $('.balanceDue').text(balanceDue);
        const multi_payment = PosnicPro.sales.EditRecentSaleParams.multi_payment || {};
        // For payment-only flow from Unpaid list, keep simple single-payment UI
        // if ((PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.sale_process === 'KOT') ||
        var isKotPaymentOnlyFlow = (PosnicPro.sales.kotPaymentMode === true && PosnicPro.sales.paymentOnlyMode === true);
        var enableMulti = (PosnicPro.local.get('enable_multi_payment') === 'enable' || Object.keys(multi_payment).length !== 0);

        if (enableMulti) {
            PosnicPro.sales.showMultiPaymentMode();
            $('#save_btn').prop('disabled', true);
        } else {
            PosnicPro.sales.showPaymentMode();
            $('#save_btn').prop('disabled', false);
        }
        if (PosnicPro.sales.saleProcess === 'KOT') {
            $('.tables-list-hide-show').hide();
            $('#infobar-settings-sidebar-tender-details').hide();
            $('#unpaid_payment_toggle').prop('checked', false);
            PosnicPro.sales.addSale.cartOrderSubmit(data);
        } else {
            $('.tables-list-hide-show').show();
            $('#infobar-settings-sidebar-tender-details').show();
            if (PosnicPro.askposnic) PosnicPro.askposnic.checkoutPaymentReady();
            if (focusTender || $('#payment_id .payment_mode:checked').length) {
                $('#tendered_amount:visible:enabled').trigger('focus').trigger('select');
            }
        }
    },
    paymentMethodEnabled: function (name) {
        const key = String(name || '').trim().toLowerCase();
        const rows = (PosnicPro.configPaymentType || []).filter(row => String(row.payment_value || '').trim().toLowerCase() === key);
        return rows.length ? rows.some(row => row.enabled !== false) : key === 'cash';
    },
    showTenderName: function (choice) {
        const label = choice.find('lang').first();
        const key = label.attr('class');
        const name = key ? PosnicPro.i18n?.t(key, label.text()) || label.text() : choice.text().trim();
        $('#tendered_payment_method').text(name);
    },
    showPaymentMode: function () {
        $("#payment_id").html("");
        var sales_payment_mode = PosnicPro.sales.EditRecentSaleParams.payment_mode;
        var active_cash_mode = '';
        var active_qrpay_mode = '';
        if (sales_payment_mode === 'Cash' || sales_payment_mode === undefined) {
            active_cash_mode = 'active';
            $('#Cash').val('Cash');
        } else if (sales_payment_mode === 'Qrpay') {
            active_qrpay_mode = 'active';
        }
        let paymentMethod = '<div class="col-lg-4 col-md-2 col-xs-12">' +
            '<label class="btn btn-block btn-payment-mode Cash_active payment_detail save_enable ' + active_cash_mode + ' ">' +
            '<input type="radio" class="payment_mode" name="payment_mode" id="Cash" value="Cash" checked="checked" style="display: none;"> <lang class="lang_cash_title">Cash</lang>' +
            '</label>' +
            '</div>';
        if (PosnicPro.sales.paymentMethodEnabled('Cash')) $('#payment_id').append(paymentMethod);
        if (localStorage.getItem("payment_gateway") === 'true') {
            let paymentMethod = '<div class="col-lg-4 col-md-2 col-xs-12">' +
                '<label class="btn btn-block btn-payment-mode Qrpay_active payment_detail change_active save_enable qr_active qr_btn ' + active_qrpay_mode + ' ">' +
                '<input type="radio" class="payment_mode" name="payment_mode" id="Qrpay" value="Qrpay" style="display: none;"/><lang class="lang_razorpay"> Razorpay </lang>' +
                '</label>' +
                '</div>';
            $('#payment_id').append(paymentMethod);
        }
        /*
         * The same rule as the split-tender screen above: Cash is built in, so
         * a shop that also listed it in Settings must not get a second button
         * with the same id. `leght` was a typo for `length`, which made the
         * guard around this loop always true; $.each handles an empty list, so
         * the guard is simply gone.
         */
        let SalePaymentType = PosnicPro.configPaymentType || [];
        var renderedModes = { cash: true };
        if (localStorage.getItem("payment_gateway") === 'true') {
            renderedModes.qrpay = true;
            renderedModes.razorpay = true;
        }
        var modeKey = function (value) {
            return String(value || '').replace(/\s+/g, '').toLowerCase();
        };
        {
            $.each(SalePaymentType, function (key, val) {
                var payment_mode_active = val.payment_value + '_active';
                if (val.enabled === false) { return; }
                if (renderedModes[modeKey(val.payment_value)]) { return; }
                renderedModes[modeKey(val.payment_value)] = true;
                if (sales_payment_mode !== val.payment_value) {
                    $('.payment_mode').val(sales_payment_mode);
                    let paymentMethod = '<div class="col-lg-4 col-md-2 col-xs-12">' +
                        '<label class="btn btn-block btn-payment-mode payment_detail change_active save_enable ' + payment_mode_active + ' ">' +
                        '<input type="radio" class="payment_mode" name="payment_mode" id="' + val.payment_value + '" value="' + val.payment_value + '" style="display: none;"/>' + val.payment_value + '' +
                        '</label>' +
                        '</div>';
                    $('#payment_id').append(paymentMethod);
                }
            });
        }
        if (sales_payment_mode !== '' && sales_payment_mode !== null && sales_payment_mode !== undefined && sales_payment_mode !== 'Cash' && PosnicPro.sales.paymentMethodEnabled(sales_payment_mode)) {
            var edit_payment_mode_active = sales_payment_mode + '_active';
            let paymentMethod = '<div class="col-lg-4 col-md-2 col-xs-12">' +
                '<label class="btn btn-block btn-payment-mode payment_detail change_active save_enable active ' + edit_payment_mode_active + ' ">' +
                '<input type="radio" class="payment_mode" name="payment_mode" id="' + sales_payment_mode + '" value="' + sales_payment_mode + '" style="display: none;"/>' + sales_payment_mode + '' +
                '</label>' +
                '</div>';
            $('#payment_id').append(paymentMethod);
        }

        PosnicPro.sales.splitHelp();
        if (!$('#payment_id .payment_mode:checked').length) {
            $('#payment_id .payment_mode').first().prop('checked', true).closest('label').addClass('active');
        }

        // Bootstrap hides the radios. Keep one Tab stop and let cashiers browse
        // past the nine Alt shortcuts without changing the tender on focus.
        const choices = $('#payment_id label.btn-payment-mode');
        // Keep the actual selection beside the amount when browsing scrolls
        // its tile out of view. Focus alone must never change this summary.
        PosnicPro.sales.showTenderName(choices.has('input:checked').first());
        choices.attr('role', 'button').each(function () {
            const selected = $(this).find('input:checked').length > 0;
            this.tabIndex = selected ? 0 : -1;
            this.setAttribute('aria-pressed', String(selected));
        }).on('focus', function () {
            choices.attr('tabindex', -1);
            this.tabIndex = 0;
        }).on('keydown', function (event) {
            if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
                event.originalEvent?.isComposing || event.isDefaultPrevented()) return;
            const key = event.key;
            if (key === 'Enter') {
                // Activate the focused method only. Confirming the amount needs
                // a separate press after focus has returned to the input.
                event.preventDefault();
                event.stopPropagation();
                if (!event.originalEvent?.repeat && !$(this).find('input:disabled').length) this.click();
                return;
            }
            if (!['Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return;
            const available = choices.filter(':visible').has('input:enabled');
            const current = available.index(this);
            if (current < 0) return;
            event.preventDefault();
            const forward = getComputedStyle(this).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
            if (key === 'ArrowUp' || key === 'ArrowDown') {
                // Use rendered rows so wrapping, disabled controls and RTL all
                // follow the visible grid, including its incomplete final row.
                const origin = this.getBoundingClientRect();
                const direction = key === 'ArrowDown' ? 1 : -1;
                const rows = available.get().map(button => {
                    const box = button.getBoundingClientRect();
                    return { button, distance: direction * (box.top - origin.top),
                        offset: Math.abs(box.left - origin.left) };
                }).filter(item => item.distance > 1);
                rows.sort((a, b) => a.distance - b.distance || a.offset - b.offset);
                if (rows.length) rows[0].button.focus();
                return;
            }
            const step = key === forward ? 1 : -1;
            const next = key === 'Home' ? 0 : key === 'End' ? available.length - 1 : current + step;
            available.get(Math.min(available.length - 1, Math.max(0, next))).focus();
        });
    },

    splitHelp: function () {
        var group = $('#payment_id');
        group.find('.split-help').remove();
        if (!PosnicPro.sales.paymentMethodEnabled('Cash') || !PosnicPro.sales.paymentMethodEnabled('UPI')) return;
        var cash = group.find('#cash_input');
        var help = $('<div class="col-12 split-help text-center mb-2"></div>').prependTo(group);
        if (!cash.length) {
            $('<small class="text-muted"></small>').text(PosnicPro.i18n.t('lang_split_setup', 'Cash + UPI requires Accept Split Payments in Core Settings → Payments.')).appendTo(help);
            return;
        }
        $('<button type="button" class="btn btn-outline-primary btn-sm"></button>').text(PosnicPro.i18n.t('lang_split_cash_upi', 'Split Cash + UPI')).on('click', function () {
            if (cash.prop('disabled')) cash.closest('.payment-method-card').find('.btn-payment-method').trigger('click');
            cash.trigger('focus').trigger('select');
            help.find('small').show();
        }).appendTo(help);
        $('<small class="mt-1"></small>').css('display', 'block').text(PosnicPro.i18n.t('lang_split_cash_upi_help', 'Enter the cash amount, then select UPI for the balance.')).hide().appendTo(help);
    },

    increaseDenom: function (denom) {
        if (!PosnicPro.sales.denominationCounts[denom]) {
            PosnicPro.sales.denominationCounts[denom] = 0;
        }
        PosnicPro.sales.denominationCounts[denom]++;
        
        let $countBadge = $('#count-' + denom);
        let $denomBtn = $('#denom-btn-' + denom);
        let $controls = $('#controls-' + denom);
        
        // Update count text
        $countBadge.text(PosnicPro.sales.denominationCounts[denom]);
        
        // Show badge, controls, and activate button when count > 0
        if (PosnicPro.sales.denominationCounts[denom] > 0) {
            $countBadge.css('display', 'inline-block');
            $controls.css('display', 'flex');
            $denomBtn.css({
                'background': '#3498db',
                'color': '#fff',
                'border-color': '#3498db'
            });
        }
        
        PosnicPro.sales.updateTenderFromDenominations();
        
        // Check disable logic after updating tender amount
        PosnicPro.sales.checkDenominationDisableLogic();
    },

    decreaseDenom: function (denom) {
        if (!PosnicPro.sales.denominationCounts[denom]) {
            PosnicPro.sales.denominationCounts[denom] = 0;
        }
        if (PosnicPro.sales.denominationCounts[denom] > 0) {
            PosnicPro.sales.denominationCounts[denom]--;
            
            let $countBadge = $('#count-' + denom);
            let $denomBtn = $('#denom-btn-' + denom);
            let $controls = $('#controls-' + denom);
            
            // Update count text
            $countBadge.text(PosnicPro.sales.denominationCounts[denom]);
            
            // Hide badge, controls, and deactivate button when count = 0
            if (PosnicPro.sales.denominationCounts[denom] === 0) {
                $countBadge.css('display', 'none');
                $controls.css('display', 'none');
                $denomBtn.css({
                    'background': '#fff',
                    'color': '#3498db',
                    'border-color': '#3498db'
                });
            }
            
            PosnicPro.sales.updateTenderFromDenominations();
            
            // Check disable logic after updating tender amount
            PosnicPro.sales.checkDenominationDisableLogic();
        }
    },

    checkDenominationDisableLogic: function () {
        let billAmount = parseFloat($('#tendered_payment').text().replace(/,/g, '')) || 0;
        let tenderAmount = parseFloat($('#tendered_amount').val()) || 0;
        
        // Find which denomination(s) are active
        let activeDenoms = [];
        for (let denom in PosnicPro.sales.denominationCounts) {
            if (PosnicPro.sales.denominationCounts[denom] > 0) {
                activeDenoms.push(parseFloat(denom));
            }
        }
        
        // Check if we're in edit mode
        let isEditMode = PosnicPro.sales.EditRecentSaleParams && Object.keys(PosnicPro.sales.EditRecentSaleParams).length > 0;
        
        // If tender amount reaches or exceeds bill amount
        if (tenderAmount >= billAmount) {
            // Disable ALL increment (+) buttons, but keep - buttons enabled
            $('[id^="controls-"]').each(function() {
                // Disable + button (index 1)
                $(this).find('button').eq(1).prop('disabled', true).css({
                    'opacity': '0.5',
                    'cursor': 'not-allowed',
                    'pointer-events': 'none'
                });
                // Keep - button (index 0) enabled
                $(this).find('button').eq(0).prop('disabled', false).css({
                    'opacity': '1',
                    'cursor': 'pointer',
                    'pointer-events': 'auto'
                });
            });
            
            // Disable all unused denomination cards
            $('[class^="denom-card-"]').each(function() {
                let className = $(this).attr('class');
                let match = className.match(/denom-card-(\d+\.?\d*)/);
                if (match) {
                    let denom = parseFloat(match[1]);
                    if (activeDenoms.indexOf(denom) === -1) {
                        $(this).css({
                            'opacity': '0.4',
                            'pointer-events': 'none'
                        });
                        // Also disable the main denomination button
                        $('#denom-btn-' + denom).prop('disabled', true).css({
                            'opacity': '0.4',
                            'cursor': 'not-allowed'
                        });
                    }
                }
            });
        } else {
            // If tender < bill, enable all denominations (both new and edit mode)
            PosnicPro.sales.enableAllDenominations();
        }
    },

    disableOtherDenominations: function (activeDenom) {
        // Disable all denomination cards except the active one
        $('[class^="denom-card-"]').each(function() {
            let className = $(this).attr('class');
            let match = className.match(/denom-card-(\d+\.?\d*)/);
            if (match) {
                let denom = parseFloat(match[1]);
                if (denom !== activeDenom) {
                    $(this).css({
                        'opacity': '0.4',
                        'pointer-events': 'none'
                    });
                    // Also disable the increment button
                    $('#controls-' + denom).find('button').eq(1).prop('disabled', true).css({
                        'opacity': '0.4',
                        'cursor': 'not-allowed'
                    });
                }
            }
        });
    },

    enableAllDenominations: function () {
        // Enable all denomination cards
        $('[class^="denom-card-"]').css({
            'opacity': '1',
            'pointer-events': 'auto'
        });
        // Re-enable all main denomination buttons
        $('[id^="denom-btn-"]').prop('disabled', false).css({
            'opacity': '1',
            'cursor': 'pointer'
        });
        // Re-enable all increment buttons
        $('[id^="controls-"]').each(function() {
            $(this).find('button').eq(1).prop('disabled', false).css({
                'opacity': '1',
                'cursor': 'pointer',
                'pointer-events': 'auto'
            });
        });
    },

    updateTenderFromDenominations: function () {
        const digits = PosnicPro.sales.currencyDigits ?? 2;
        let total = 0;
        
        // Calculate total from all denominations
        for (let denom in PosnicPro.sales.denominationCounts) {
            let count = PosnicPro.sales.denominationCounts[denom] || 0;
            total += (parseFloat(denom) * count);
        }
        
        // Update tender amount
        $('#tendered_amount').val(total.toFixed(digits));
        
        // Calculate return balance
        let billAmount = parseFloat($('#tendered_payment').text().replace(/,/g, '')) || 0;
        let balance = total - billAmount;

        if (total < billAmount) {
            $('#tendered_balance').text((0).toFixed(digits));
        } else {
            $('#tendered_balance').text(balance.toFixed(digits));
        }
        PosnicPro.sales.showTenderStatus(total, billAmount);
    },

    /*
     * Say whether the cash on the counter is short, exact, or more than the bill.
     *
     * "Return balance 0.00" was shown for TWO different situations: the
     * customer has paid to the penny, and the customer is still 762 rupees
     * short. Those must never look alike at a counter, because the second one
     * ends with the shop out of pocket and nobody knowing when it happened.
     *
     * Words and a colour, not just a number. A cashier is looking at this for
     * about a second while talking to somebody, and "still to pay" reads in
     * that second where a figure in a row labelled "return balance" does not.
     *
     * Nothing is blocked here. Taking part payment is a real thing a shop
     * does, and the existing save rules already decide what is allowed - this
     * only makes sure nobody does it by accident.
     */
    showTenderStatus: function (tendered, billAmount) {
        var digits = PosnicPro.sales.currencyDigits ?? 2;
        var $el = $('#tender_status');
        if (!$el.length) { return; }

        var currency = (PosnicPro.local.get('currencySign') || '').trim();
        var money = function (n) {
            var v = Math.abs(n).toFixed(digits);
            return currency ? currency + ' ' + v : v;
        };

        /* Nothing counted yet is not a state worth commenting on - the row
           would sit there saying "short" before anybody has touched a note. */
        if (!tendered) {
            $el.text('').removeClass('is-short is-exact is-over').hide();
            return;
        }

        // Subtract in minor units. Floating point subtraction can hide a one-fils shortfall.
        var scale = 10 ** digits;
        var diff = (Math.round(tendered * scale) - Math.round(billAmount * scale)) / scale;
        if (diff === 0) {
            $el.text(PosnicPro.i18n.t('lang_exact_amount', 'Exact amount')).removeClass('is-short is-over').addClass('is-exact').show();
        } else if (diff < 0) {
            $el.text(money(diff) + ' still to pay')
                .removeClass('is-exact is-over').addClass('is-short').show();
        } else {
            $el.text(money(diff) + ' change to give back')
                .removeClass('is-exact is-short').addClass('is-over').show();
        }
    },

    calculateDenominations: function (amount) {
        if (!amount || amount <= 0 || isNaN(amount)) {
            return;
        }
        
        // Get available denominations (same logic as in openTenderModel)
        let denominations = [];
        if (PosnicPro.sales.SaleDenomination && PosnicPro.sales.SaleDenomination.length > 0) {
            denominations = PosnicPro.sales.SaleDenomination.map(d => parseFloat(d.amount)).sort((a, b) => b - a);
        } else {
            denominations = PosnicPro.sales.defaultDenominations().sort(function (a, b) { return b - a; });
        }
        
        // Reset all denomination counts
        PosnicPro.sales.denominationCounts = {};
        
        let remaining = Math.floor(amount);
        
        // Calculate optimal denomination breakdown (greedy algorithm - largest first)
        denominations.forEach(function(denom) {
            if (remaining >= denom) {
                let count = Math.floor(remaining / denom);
                PosnicPro.sales.denominationCounts[denom] = count;
                remaining = remaining % denom;
            } else {
                PosnicPro.sales.denominationCounts[denom] = 0;
            }
        });
        
        // Update UI for all denominations
        denominations.forEach(function(denom) {
            let count = PosnicPro.sales.denominationCounts[denom] || 0;
            let $countBadge = $('#count-' + denom);
            let $denomBtn = $('#denom-btn-' + denom);
            let $controls = $('#controls-' + denom);
            
            if (count > 0) {
                // Show and update
                $countBadge.text(count).css('display', 'inline-block');
                $controls.css('display', 'flex');
                $denomBtn.css({
                    'background': '#3498db',
                    'color': '#fff',
                    'border-color': '#3498db'
                });
            } else {
                // Hide
                $countBadge.css('display', 'none');
                $controls.css('display', 'none');
                $denomBtn.css({
                    'background': '#fff',
                    'color': '#3498db',
                    'border-color': '#3498db'
                });
            }
        });
    },

    showMultiPaymentMode: function () {
        // The denomination panel compares tender with the entire bill.
        $('#tendered_payment_method').text(PosnicPro.i18n?.t('lang_total', 'Total') || 'Total');
        $("#payment_id").empty();
        let sales_payment_mode = PosnicPro.sales.EditRecentSaleParams.payment_mode;
        /*
         * WHAT THE BILL SAYS IS WHAT THERE IS TO PAY.
         *
         * Owner: "take payment cand cash new payment metho sometime it shows
         * only total without tax. needs to be fixed." Sometimes, not always,
         * which is the shape of a race rather than of arithmetic.
         *
         * Two figures are in play. `sale_new_tot` is the grand total this
         * screen has just worked out - items, discount, tax, round-off, the
         * number printed on the bill. `EditRecentSaleParams.sales_total` is
         * whatever was stored on the sale when it was last written, which for
         * an order taken on a handset or a QR page was computed elsewhere and
         * may predate a tax change or an edit.
         *
         * The stored one was preferred, and the correction below only fired
         * when the computed total was ABOVE ZERO. So when the tender opened
         * before this screen had finished adding up - the order is fetched,
         * the rows are drawn, the totals follow - the computed total was 0,
         * the correction was skipped, and the stale stored figure stood. A
         * customer was shown a total with no tax in it.
         *
         * So the computed total wins whenever there is one, and the stored
         * figure is the fallback for the moment before this screen has run,
         * rather than the other way round. The reconciliation stays for the
         * case it was written for: items edited after the amounts were last
         * saved, where the payment map has to be rebuilt to match.
         */
        const currentTotal = parseFloat(PosnicPro.sales.extraDiscount.sale_new_tot) || 0;
        const storedTotal = parseFloat(PosnicPro.sales.EditRecentSaleParams.sales_total || 0) || 0;
        let sales_total = currentTotal || storedTotal || 0;
        let multi_payment = PosnicPro.sales.EditRecentSaleParams.multi_payment || {};

        // If the current calculated total differs from the stored sales_total
        // (e.g. user edited products before opening payment), reset the
        // multipayment map so it matches the new total and avoids stale
        // values from the previous amount.
        const digits = PosnicPro.sales.currencyDigits ?? 2;
        const totalsDiffer = currentTotal > 0 && currentTotal.toFixed(digits) !== storedTotal.toFixed(digits);

        // Unpaid orders can retain a provisional method amount from before tax
        // or later items were added. It is not money collected. Start this first
        // payment at the complete payable; preserve paid/partial payment records.
        const firstPayment = String(PosnicPro.sales.EditRecentSaleParams.payment_status).toLowerCase() === 'unpaid'
            && !(Number(PosnicPro.sales.EditRecentSaleParams.partial_amounts) > 0)
            && !(Number(PosnicPro.sales.EditRecentSaleParams.wallet_amount) > 0);
        if (firstPayment) {
            const preferredMethod = Object.keys(multi_payment).find(function (key) { return Number(multi_payment[key]) > 0; }) || 'Cash';
            multi_payment = { [preferredMethod]: sales_total };
        }

        if (totalsDiffer) {
            sales_total = currentTotal;
            multi_payment = { 'Cash': sales_total };
            PosnicPro.sales.EditRecentSaleParams.multi_payment = multi_payment;
            PosnicPro.sales.EditRecentSaleParams.sales_total = sales_total;
        }

        // ✅ Default: Auto-fill Cash with full amount if no multi_payment exists
        if (Object.keys(multi_payment).length === 0) {
            multi_payment = { 'Cash': sales_total };
        }

        // ✅ Determine which payment method should be active
        // For edit: activate the first payment method that has a value
        // For new: always activate Cash
        let activePaymentMethod = PosnicPro.sales.paymentMethodEnabled('Cash') ? 'Cash' : (PosnicPro.configPaymentType || []).find(row => row.enabled !== false)?.payment_value || ''; // First enabled method
        if (Object.keys(multi_payment).length > 0) {
            // Find first payment method with a value > 0
            for (let key in multi_payment) {
                if (parseFloat(multi_payment[key]) > 0) {
                    activePaymentMethod = key;
                    break;
                }
            }
        }

        let active_cash_mode = '';
        let active_qrpay_mode = '';

        // Normalize helper: remove spaces & lowercase
        function normalizeKey(str) {
            return str.replace(/\s+/g, '').toLowerCase();
        }

        // --- Helper function to create each payment block ---
        function createPaymentBlock(id, title, isActive) {
            let disabledAttr = isActive ? '' : 'disabled';
            let activeClass = isActive ? 'active' : '';
            let inputId = id.toLowerCase().replace(/\s+/g, '') + '_input';

            // ðŸ” Match value by normalized key (handles "Google pay", "googlepay", etc.)
            let storedValue = '';
            for (let key in multi_payment) {
                if (normalizeKey(key) === normalizeKey(title) || normalizeKey(key) === normalizeKey(id)) {
                    storedValue = multi_payment[key];
                    break;
                }
            }

            // Payment method icons
            let icon = '';
            let currencySymbol = PosnicPro.local.get('currencySign') || '₹';
            if (title === 'Cash') icon = currencySymbol.length > 1 ? '' : '<span class="mr-2" style="font-weight: bold;">' + currencySymbol + '</span>';
            else if (title === 'Card') icon = '<i class="feather icon-credit-card mr-2"></i>';
            else if (title === 'Razorpay' || title === 'Qrpay') icon = '<i class="feather icon-smartphone mr-2"></i>';
            else if (title.toLowerCase().includes('upi') || title.toLowerCase().includes('google')) icon = '<i class="feather icon-smartphone mr-2"></i>';
            else icon = '<span class="mr-2" style="font-weight: bold;">' + currencySymbol + '</span>';

            return (
                '<div class="col-lg-6 col-md-6 col-sm-12 mb-3">' +
                '<div class="payment-method-card ' + (isActive ? 'payment-active' : '') + '" style="border: 2px solid ' + (isActive ? '#5f63f2' : '#e9ecef') + '; border-radius: 8px; padding: 12px; transition: all 0.3s ease;">' +
                '<button type="button" class="btn btn-payment-method ' + activeClass + '" style="width:100%; min-width:0; white-space:normal; overflow-wrap:anywhere; font-weight: 600; border-radius: 6px; padding: 10px 4px; background: ' + (isActive ? '#5f63f2' : 'transparent') + '; color: ' + (isActive ? '#fff' : '#495057') + '; border: 2px solid ' + (isActive ? '#5f63f2' : '#dee2e6') + ';">' +
                '<input type="radio" class="payment_mode d-none" name="payment_mode" id="' + id + '" value="' + id + '">' +
                icon + title +
                '</button>' +
                '<input type="number" class="form-control payment-amount-input mt-2" id="' + inputId + '" step="any" placeholder="' + (0).toFixed(digits) + '" value="' + (storedValue || '') + '" ' + disabledAttr + ' style="font-size: 18px; font-weight: 600; text-align: right; border: 1px solid #dee2e6; border-radius: 6px; padding: 12px;">' +
                '</div>' +
                '</div>'
            );
        }

        /*
         * A TILE PER METHOD, AND NEVER THE SAME METHOD TWICE.
         *
         * Cash is built in here, and a shop that had also added "Cash" to its
         * own payment list got two Cash tiles. They were not cosmetic
         * duplicates: both carried the same element ids and both read the same
         * stored amount, so a 690 rupee bill showed 690 in each and typing in
         * one never reached the other.
         *
         * The shop's list is typed by hand, so the match is deliberately loose
         * - "Cash", "cash" and "CASH " are one tile. A built-in's id AND its
         * title both count, so a shop that typed "Razorpay" does not get a
         * second tile beside the Qrpay one that already says Razorpay.
         */
        var renderedMethods = {};
        function addPaymentBlock(id, title, isActive) {
            var key = normalizeKey(String(id || ''));
            if (!key || renderedMethods[key]) { return; }
            renderedMethods[key] = true;
            renderedMethods[normalizeKey(String(title || ''))] = true;
            $('#payment_id').append(createPaymentBlock(id, title, isActive));
        }

        // --- Cash ---
        if (PosnicPro.sales.paymentMethodEnabled('Cash')) addPaymentBlock('Cash', 'Cash', normalizeKey(activePaymentMethod) === normalizeKey('Cash'));
        // --- QR / Razorpay ---
        if (localStorage.getItem("payment_gateway") === 'true') {
            addPaymentBlock('Qrpay', 'Razorpay', normalizeKey(activePaymentMethod) === normalizeKey('Qrpay') || normalizeKey(activePaymentMethod) === normalizeKey('Razorpay'));
        }

        // --- Other Configured Payment Modes ---
        let SalePaymentType = PosnicPro.configPaymentType;
        if (SalePaymentType && SalePaymentType.length !== 0) {
            $.each(SalePaymentType, function (key, val) {
                if (val.enabled !== false) addPaymentBlock(val.payment_value, val.payment_value, normalizeKey(activePaymentMethod) === normalizeKey(val.payment_value));
            });
        }

        // --- Click handler with complete multi-payment logic ---
        $(document).off('click', '.btn-payment-method').on('click', '.btn-payment-method', function () {
            // ✅ Don't process if already active (prevents clearing on initial click)
            if ($(this).hasClass('active')) {
                return;
            }
            
            // Use Pay amount field as the target amount for multipayment
            const payAmount = parseFloat($('#Partial_amount').val()) || 0;
            
            // Calculate total from ALL inputs BEFORE switching
            let allPaymentsTotal = 0;
            let nonZeroPaymentCount = 0;
            $('.payment-amount-input').each(function () {
                let val = parseFloat($(this).val()) || 0;
                if (val > 0) {
                    nonZeroPaymentCount++;
                }
                allPaymentsTotal += val;
            });
            
            // Check if current total equals pay amount AND only one payment has value (full amount scenario)
            let isFullAmountScenario = (allPaymentsTotal.toFixed(digits) === payAmount.toFixed(digits)) && (nonZeroPaymentCount === 1);
            
            // Deactivate all buttons and cards
            $('.btn-payment-method').removeClass('active').css({
                'background': 'transparent',
                'color': '#495057',
                'border': '2px solid #dee2e6'
            });
            $('.payment-method-card').removeClass('payment-active').css('border', '2px solid #e9ecef');
            $('.payment-amount-input').prop('disabled', true);
            
            // Only clear all inputs if it's a full amount scenario (switching from one full payment to another)
            if (isFullAmountScenario) {
                $('.payment-amount-input').each(function() {
                    $(this).data('programmatic-change', true);
                    $(this).val('0.00');
                });
            }
            
            // Activate clicked button and its card
            $(this).addClass('active').css({
                'background': '#5f63f2',
                'color': '#fff',
                'border': '2px solid #5f63f2'
            });
            $(this).closest('.payment-method-card').addClass('payment-active').css('border', '2px solid #5f63f2');
            
            let $input = $(this).closest('.payment-method-card').find('.payment-amount-input');
            $input.prop('disabled', false);
            
            // Calculate remaining balance based on Pay amount
            let currentTotal = 0;
            $('.payment-amount-input').each(function () {
                currentTotal += parseFloat($(this).val()) || 0;
            });
            let remainingBalance = payAmount - currentTotal;
            
            // Fill clicked input based on scenario
            if (isFullAmountScenario) {
                // Full amount scenario: Fill with pay amount
                $input.data('programmatic-change', true);
                $input.val(payAmount.toFixed(digits));
            } else {
                // Partial payment scenario: Fill with remaining balance from pay amount
                if (remainingBalance > 0) {
                    $input.data('programmatic-change', true);
                    $input.val(remainingBalance.toFixed(digits));
                }
                // If no remaining balance, keep current value (don't change)
            }
            
            $input.focus();
            
            // ✅ Trigger validation
            PosnicPro.sales.initPaymentValidation();
        });

        PosnicPro.sales.splitHelp();
        // --- Input change handler: Trigger validation when multipayment input changes ---
        $(document).off('input', '.payment-amount-input').on('input', '.payment-amount-input', function () {
            // Skip if this is a programmatic change (from clicking payment button)
            if ($(this).data('programmatic-change')) {
                $(this).removeData('programmatic-change');
                return;
            }
            
            // Trigger validation to check if multipayment total matches Pay amount
            PosnicPro.sales.initPaymentValidation();
        });

        // ✅ Trigger initial validation after Cash is auto-filled
        setTimeout(function() {
            PosnicPro.sales.initPaymentValidation();
        }, 100);
    },

    editItemPricingSale: function (index) {
        /*
         * On-demand price power (owner ask - fish priced daily): editing a
         * cart price is the price_override permission. A cashier without it
         * gets the manager PIN prompt, same rail as refunds.
         */
        if (PosnicPro.posCan && !PosnicPro.posCan('price_override')) {
            PosnicPro.requireManagerApproval('price_override',
                { prompt: "Changing a price needs a manager's approval." },
                function () { PosnicPro.sales._editItemPricingSaleNow(index); });
            return;
        }
        PosnicPro.sales._editItemPricingSaleNow(index);
    },
    _editItemPricingSaleNow: function (index) {
        var id = $(index).data('id');
        let priceText = $('#addSalesLineItemPrice_' + id).text().trim();

        // Clean only front zeros (0005.5 -> 5.5)
        let priceValue = priceText.replace(/^0+(?=\d)/, '');
        if (priceValue === '0' || priceValue === '0.00') priceValue = '';

        $('#addSalesLineItemPrice_' + id).editable({
            type: 'text',
            pk: 1,
            title: PosnicPro.i18n.t('lang_edit_price_value', 'Edit price value'),
            inputclass: 'form-control form-control-sm',
            tpl:
                '<input size="4" min="0" max="100000" ' +
                'oninput="this.value=this.value.replace(/^0+(?=\\d)/, \'\')" ' + // âœ… allow removing front 0 manually
                'onkeypress="return PosnicPro.validate(event)">',
            value: priceValue,
            validate: function (value) {
                value = $.trim(value);
                if (value === '') {
                    return 'Enter a valid amount!';
                }
                let regex = /^\d+(\.\d+)?$/;
                if (!regex.test(value)) {
                    return 'Enter a valid amount!';
                }
            },
            success: function (k, val) {
                let newValue = parseFloat(val) || 0;

                // Update all related price fields
                $('#saleInlineItemPrice_' + id).text(newValue.toFixed(PosnicPro.sales.currencyDigits ?? 2));
                $('#addSalesLineItemPrice_' + id).text(newValue.toFixed(PosnicPro.sales.currencyDigits ?? 2));
                $('#addSalesLineItemSellingPrice_' + id).text(newValue.toFixed(PosnicPro.sales.currencyDigits ?? 2));

                let taxType = $('#addSalesLineItemTaxType_' + id).text();
                let TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text()) || 0;
                let mrpPrice;

                if (taxType === "Exc") {
                    mrpPrice = newValue; // Exclusive tax
                } else {
                    let basePrice = newValue / (1 + TaxValue / 100);
                    mrpPrice = basePrice;
                }

                $('#addSalesLineItemSubTotal_' + id).text(mrpPrice.toFixed(PosnicPro.sales.currencyDigits ?? 2));

                if (PosnicPro.local.get('inline_sale') === 'enable') {
                    $('#addSalesLineItemPrice_' + id).replaceWith(
                        '<td name="addSalesLineItemPrice" id="addSalesLineItemPrice_' + id + '" class="font_size14">' +
                        mrpPrice.toFixed(PosnicPro.sales.currencyDigits ?? 2) +
                        '&nbsp;&nbsp;<span class="sales-inline-hide">' +
                        '<i class="feather icon-edit-1 text-primary" ' +
                        'onclick="return PosnicPro.sales.editItemPricingSale(this);" ' +
                        'data-id="' + id + '" data-toggle="tooltip" title="Price change" data-t-title="lang_price_change" style="cursor:pointer;"></i>' +
                        '</span></td>'
                    );
                }

                PosnicPro.sales.commonInlineCalculation(id, taxType, TaxValue);
            }
        });
    },
    editItemDiscountSale: function (index, discountValue, discountType) {
        var id = $(index).data('id');
        let oldDiscountValue = discountValue || parseFloat(
            $('#addSalesLineItemDiscountprint_' + id)
                .text()
                .replaceAll('%', '')
                .replace(PosnicPro.local.get('currencySign'), '')
                .trim()
        ) || 0;

        let isPercentage = discountType === 'percentage';
        let taxType = $('#addSalesLineItemTaxType_' + id).text();
        let TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text()) || 0;

        // âœ… Clean only front zeros (e.g., 0005 â†’ 5)
        let cleanDiscountValue = String(oldDiscountValue).replace(/^0+(?=\d)/, '');
        if (cleanDiscountValue === '0' || cleanDiscountValue === '0.00') cleanDiscountValue = '';

        $('#addSalesLineItemDiscountprint_' + id).editable({
            type: 'text',
            pk: 1,
            title: PosnicPro.i18n.t('lang_edit_discount_value', 'Edit discount value'),
            inputclass: 'form-control form-control-sm',
            tpl:
                '<input size="4" min="0" max="100000" ' +
                // âœ… allow manual removal of front 0
                'oninput="this.value=this.value.replace(/^0+(?=\\d)/, \'\')" ' +
                'onkeypress="return PosnicPro.validate(event)">',
            value: cleanDiscountValue,
            validate: function (value) {
                value = $.trim(value);
                if (value === '') {
                    return 'Enter a valid discount value!';
                }

                if (isPercentage) {
                    let regex = /^\d+$/; // whole numbers only
                    if (!regex.test(value)) {
                        return 'Enter a valid whole number!';
                    }
                    let intValue = parseInt(value, 10);
                    if (intValue < 1 || intValue > 100) {
                        return 'Percentage must be between 1 and 100!';
                    }
                } else {
                    let regex = /^\s*?((\d+(\.\d+)?)|(\.\d+))\s*$/;
                    if (!regex.test(value)) {
                        return 'Enter a valid discount amount!';
                    }
                }
            },
            success: function (key, val) {
                let newDiscountValue = parseFloat(val) || 0;
                let currencySign = PosnicPro.local.get('currencySign');
                let newEditDiscountValue = (isPercentage
                    ? newDiscountValue + '%'
                    : currencySign + newDiscountValue.toFixed(PosnicPro.sales.currencyDigits ?? 2));

                // Inline edit enabled
                if (PosnicPro.local.get('inline_sale') === 'enable') {
                    $('#addSalesLineItemDiscountprint_' + id).replaceWith(
                        '<td name="addSalesLineItemDiscountprint" id="addSalesLineItemDiscountprint_' + id + '" class="font_size14">' +
                        newEditDiscountValue +
                        '&nbsp;&nbsp;<span class="sales-inline-hide">' +
                        '<i class="feather icon-edit-1 text-primary" ' +
                        'onclick="return PosnicPro.sales.editItemDiscountSale(this, ' + newDiscountValue + ', \'' + (isPercentage ? 'percentage' : 'amount') + '\');" ' +
                        'data-id="' + id + '" data-toggle="tooltip" title="Discount change" data-t-title="lang_discount_change" style="cursor:pointer;"></i>' +
                        '</span></td>'
                    );

                    $('#addSalesLineItemDiscount_' + id).replaceWith(
                        '<td name="addSalesLineItemDiscount" id="addSalesLineItemDiscount_' + id + '" style="display:none;">' +
                        (isPercentage ? newDiscountValue : newDiscountValue.toFixed(PosnicPro.sales.currencyDigits ?? 2)) +
                        '<span id="discountSign' + id + '">' +
                        (isPercentage ? '%' : currencySign) +
                        '</span></td>'
                    );

                    // Update inline display
                    if (isPercentage) {
                        $('#saleInlineDiscountPer_' + id).text(newDiscountValue.toFixed(2));
                    } else {
                        $('#saleInlineDiscount_' + id).text(newDiscountValue);
                    }
                }

                // Recalculate totals
                PosnicPro.sales.commonInlineCalculation(id, taxType, TaxValue);
            }
        });
    },
    commonInlineCalculation: function (id, taxType, TaxValue) {
        var ItemQty = $('#touchsale_item_qty' + id).val();
        var updatePrice = parseFloat($('#addSalesLineItemSellingPrice_' + id).text()) * ItemQty;
        var PriceDiscount = parseFloat($('#addSalesLineItemDiscount_' + id).text()) * ItemQty;
        var tax = parseFloat($('#addSalesLineItemTax_' + id).text()) * ItemQty;
        var updateSalesLineTotal;
        var taxGst;
        if (PriceDiscount > 0 && tax > 0 && $('#discountSign' + id).text() !== '%') {
            var addSalesTaxValue = updatePrice - PriceDiscount;
            if (taxType === 'Exc') {
                var tax_value = (addSalesTaxValue / 100) * parseFloat(TaxValue);
                updateSalesLineTotal = addSalesTaxValue + tax_value;
                taxGst = tax_value;
            } else {
                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text());
                var inclusive_tax_calculate = inclusive_price * ItemQty;
                var inclusive_tax_value = inclusive_tax_calculate - PriceDiscount;
                var inclusive_tax_total = (inclusive_tax_value / 100) * parseFloat(TaxValue);
                updateSalesLineTotal = inclusive_tax_value + inclusive_tax_total;
                taxGst = inclusive_tax_total;

            }

        } else if (PriceDiscount > 0 && tax > 0 || PriceDiscount > 0 && tax === 0 && $('#discountSign' + id).text() === '%') {
            if (taxType === 'Exc') {
                var discountValue = parseFloat($('#addSalesLineItemDiscount_' + id).text());
                var discountPercentageCalculation = updatePrice - (updatePrice * (discountValue / 100));
                updateSalesLineTotal = discountPercentageCalculation + (discountPercentageCalculation / 100) * TaxValue;
                taxGst = (discountPercentageCalculation / 100) * TaxValue;
                PriceDiscount = updatePrice * (discountValue / 100);
            } else {
                var discountValue = parseFloat($('#addSalesLineItemDiscount_' + id).text());
                updateSalesLineTotal = updatePrice - (updatePrice * (discountValue / 100));

                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * ItemQty;
                var itemDiscountPercentageCalculation = inclusive_price - (inclusive_price * (discountValue / 100));
                taxGst = (itemDiscountPercentageCalculation / 100) * TaxValue;
                PriceDiscount = inclusive_price * (discountValue / 100);

            }
        } else {
            if (taxType === 'Exc') {
                var tax_value = (TaxValue / 100) * parseFloat(updatePrice);
                updateSalesLineTotal = updatePrice - PriceDiscount + tax_value;
                taxGst = tax_value;
            } else {
                updateSalesLineTotal = updatePrice - PriceDiscount;
                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * ItemQty;
                taxGst = (inclusive_price / 100) * TaxValue;
            }

        }
        updateSalesLineTotal = Number(updateSalesLineTotal).toFixed(PosnicPro.sales.currencyDigits ?? 2);
        $('#addSalesLineTotal_' + id).text(updateSalesLineTotal);
        $('#addSalesGstTax_' + id).text(taxGst.toFixed(PosnicPro.sales.currencyDigits ?? 2));
        $('#addSalesDiscount_' + id).text(PriceDiscount.toFixed(PosnicPro.sales.currencyDigits ?? 2));
        var itemRecord = [];
        itemRecord.push({ name: $('#addSalesLineItemName_' + id).text(), qty: ItemQty, price: $('#addSalesLineItemPrice_' + id).text(), discount: $('#addSalesLineItemDiscount_' + id).text(), tax: $('#addSalesLineItemTax_' + id).text(), total: updateSalesLineTotal });
        db.customerDisplay.put({ id: id, clear: 'yes', get: 'yes', items: itemRecord });
        PosnicPro.sales.calculation.salesTableRowCart();
        PosnicPro.sales.customerBalanceCheck();
        PosnicPro.sales.customerViewDisplay();
    },

    savedSellingPrice: function (line) {
        // App orders store item_price as net; the saved pricing snapshot keeps
        // the selling basis that the cart's tax calculator expects.
        if (line.pricing && line.pricing.version === 1) return line.pricing.selling_price;
        if (line.sale_inline_item_price != null && Number.isFinite(Number(line.sale_inline_item_price)) && String(line.sale_inline_item_price).trim() !== '') return Number(line.sale_inline_item_price);
        return line.selling_price != null ? line.selling_price : line.item_price;
    },
    getPaymentObject: function () {
        let paymentObj = {};

        // Check for multi-payment UI (.payment-amount-input) or single-payment UI (.payment_input)
        let $paymentInputs = $('.payment-amount-input').length > 0 ? $('.payment-amount-input') : $('.payment_input');
        
        $paymentInputs.each(function () {
            let amount = $(this).val().trim();
            if (amount !== '' && !isNaN(amount) && parseFloat(amount) > 0) {
                // Element ids remove spaces and case; they are not tender names.
                // The legacy selection handler overwrites every radio's value.
                // Its id retains the exact configured name, including spaces/case.
                let mode = $(this).closest('.payment-method-card').find('.payment_mode').attr('id');
                if (!mode) {
                    mode = $(this).attr('id').replace('_input', '');
                    mode = mode.charAt(0).toUpperCase() + mode.slice(1);
                }
                paymentObj[mode] = parseFloat(amount);
            }
        });

        return paymentObj;
    },

    /*
     * THE ONE NUMBER A PAYMENT IS MEASURED AGAINST.
     *
     * Two places cap the payment tiles, and they disagreed. The tender screen
     * read Pay amount and, when that came out empty or zero, fell back to the
     * cart total - so a 420 rupee table looked fine and Save stayed lit. The
     * final check inside cartOrderSubmit read Pay amount with a bare `|| 0` and
     * no fallback, so the same settlement was refused the instant the owner
     * pressed Pay:
     *
     *   "Total payment (420.00) cannot exceed Pay amount (0.00)"
     *
     * Pay amount is zero on a settlement whenever the sale is flagged partial,
     * because the box is then filled from the sale's partial_balance - the
     * money ALREADY taken, which on an unpaid table is nothing at all. Nothing
     * here requires a new payment. Compare amounts at the outlet precision.
     *
     * So the cap is worked out once, here, and both places ask for it. The
     * stored sales_total is the last fallback on purpose: it is the very number
     * showMultiPaymentMode fills the Cash tile from, so the two sides cannot
     * contradict each other again.
     */
    payableCap: function () {
        const digits = PosnicPro.sales.currencyDigits ?? 2;
        var typed = parseFloat($('#Partial_amount').val());
        if (!isNaN(typed) && typed > 0) { return parseFloat(typed.toFixed(digits)); }
        var cart = parseFloat(PosnicPro.sales.extraDiscount && PosnicPro.sales.extraDiscount.sale_new_tot);
        if (!isNaN(cart) && cart > 0) { return parseFloat(cart.toFixed(digits)); }
        var stored = parseFloat(PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.sales_total);
        if (!isNaN(stored) && stored > 0) { return parseFloat(stored.toFixed(digits)); }
        return 0;
    },

    initPaymentValidation: function () {
        const digits = PosnicPro.sales.currencyDigits ?? 2;
        const totalAmount = parseFloat(PosnicPro.sales.extraDiscount.sale_new_tot) || 0;
        const payAmount = PosnicPro.sales.payableCap();
        const isPaid = $('#unpaid_payment_toggle').is(':checked');
        var sum = 0;

        // Calculate sum from multipayment inputs
        $('.payment-amount-input').each(function () {
            let val = parseFloat($(this).val()) || 0;
            sum += val;
        });

        // Compare the allocation and the cap at the same outlet precision.
        sum = parseFloat(sum.toFixed(digits));
        const payAmountRounded = parseFloat(payAmount.toFixed(digits));

        /*
         * No bill to measure against. Either the tender is not open or the cart
         * has been cleared, and the tiles are still carrying the figures of the
         * sale just settled. Refusing here is how a finished table threw an
         * overpayment toast across the KOT screen.
         */
        if (payAmountRounded <= 0) {
            return;
        }

        if (sum > payAmountRounded) {
            const symbol = PosnicPro.local.get('currencySign') || '';
            PosnicPro.alert('error', 'Total payment (' + symbol + sum.toFixed(digits) + ') cannot exceed Pay amount (' + symbol + payAmountRounded.toFixed(digits) + ')');
            $('#save_btn').prop('disabled', true);
            return;
        }

        if (isPaid && sum < payAmountRounded) {
            let remaining = (payAmountRounded - sum).toFixed(digits);
            $('#return_balance_amount').text(remaining);
            $('#save_btn').prop('disabled', true);
            return;
        }

        if (sum === payAmountRounded) {
            $('#return_balance_amount').text((0).toFixed(digits));
            
            // If Pay amount < Total, auto-set customer to Partial
            if (payAmountRounded < Number(totalAmount.toFixed(digits))) {
                $('#sales_new_customer_partial_balance').val('true');
            } else {
                // Full payment, set to Paid
                $('#sales_new_customer_partial_balance').val('false');
            }
            
            // Update payment status label
            if (typeof updatePaymentStatusLabel === 'function') {
                updatePaymentStatusLabel();
            }
            
            $('#save_btn').prop('disabled', false);
        } else if (!isPaid) {
            // Unpaid mode - enable save even if amounts don't match
            $('#save_btn').prop('disabled', false);
        }
    },


};

PosnicPro.kotorder = {
    personsList: [],
    selectedPerson: null,
    kotPersonCount: null,
    kotTableNumber: null,
    kotOrderType: null,
    Settlement: null,
    occupiedTables: [],

    cancelKotSales: function () {
        window.history.back();
    },

    showAdd: function () {
        $("#infobar-settings-sidebar-table-selection").addClass("sidebarview");
        $(".infobar-settings-sidebar-overlay").css({ "background": "rgba(0,0,0,.6)", "position": "fixed" });

        // Preserve selectedTable if already set from KOT page
        var preservedTable = PosnicPro.sales.selectedTable;

        // Reset KOT-specific state so a new order never reuses previous
        // table / pax selections.
        PosnicPro.kotorder.selectedPerson = null;
        PosnicPro.kotorder.kotPersonCount = null;
        PosnicPro.kotorder.kotTableNumber = null;
        PosnicPro.kotorder.kotOrderType = null;
        PosnicPro.kotorder.editSaleId = null;

        // Check if table was pre-selected from KOT page
        if (PosnicPro.kotorder.preSelectedTable) {
            PosnicPro.kotorder.kotTableNumber = PosnicPro.kotorder.preSelectedTable;

            // Also set selectedTable from preSelected values
            if (PosnicPro.kotorder.preSelectedTableId) {
                PosnicPro.sales.selectedTable = {
                    id: PosnicPro.kotorder.preSelectedTableId,
                    tableNumber: PosnicPro.kotorder.preSelectedTable
                };
            }

            PosnicPro.kotorder.preSelectedTable = null;
            PosnicPro.kotorder.preSelectedTableId = null;
        }

        // Restore preserved table or use kotTableNumber
        if (!PosnicPro.sales.selectedTable && preservedTable) {
            PosnicPro.sales.selectedTable = preservedTable;
            if (!PosnicPro.kotorder.kotTableNumber) {
                PosnicPro.kotorder.kotTableNumber = preservedTable.tableNumber;
            }
        }

        // Check if dine type was pre-selected (for takeaway)
        if (PosnicPro.kotorder.preSelectedDineType) {
            PosnicPro.kotorder.kotOrderType = PosnicPro.kotorder.preSelectedDineType;
            PosnicPro.kotorder.preSelectedDineType = null;
        }

        // Check if PAX was pre-selected (for takeaway)
        if (PosnicPro.kotorder.preSelectedPax) {
            PosnicPro.kotorder.kotPersonCount = PosnicPro.kotorder.preSelectedPax;
            PosnicPro.kotorder.selectedPerson = PosnicPro.kotorder.preSelectedPax;
            PosnicPro.kotorder.preSelectedPax = null;
        }

        // Ensure we always have a default order type for a NEW KOT selection.
        // If nothing was pre-selected, default to "Dine-in".
        if (!PosnicPro.kotorder.kotOrderType) {
            PosnicPro.kotorder.kotOrderType = 'Dine-in';
        }

        // Sync the UI toggle with the current kotOrderType value so that the
        // correct button appears active when the sidebar opens. Use a filled
        // btn-info style for the active option and outline style for inactive
        // so the selection is visually clear.
        if (PosnicPro.kotorder.kotOrderType === 'Take away') {
            $('#kot_dine_type_takeaway').prop('checked', true);
            $('#kot_takeaway_label')
                .addClass('active btn-info')
                .removeClass('btn-outline-info');
            $('#kot_dinein_label')
                .removeClass('active btn-info')
                .addClass('btn-outline-info');
        } else {
            $('#kot_dine_type_dinein').prop('checked', true);
            $('#kot_dinein_label')
                .addClass('active btn-info')
                .removeClass('btn-outline-info');
            $('#kot_takeaway_label')
                .removeClass('active btn-info')
                .addClass('btn-outline-info');
        }

        PosnicPro.kotorder.personsList = [1, 2, 3, 4, 5, 6, 8, 10];
        PosnicPro.kotorder.loadTablesList();
        PosnicPro.kotorder.renderPersons();
        PosnicPro.kotorder.initEvents();
    },

    showEdit: function (id) {
        $("#infobar-settings-sidebar-table-selection").addClass("sidebarview");
        $(".infobar-settings-sidebar-overlay").css({ "background": "rgba(0,0,0,.6)", "position": "fixed" });

        // Clear any previous KOT state so we start from a clean selection.
        PosnicPro.kotorder.selectedPerson = null;
        PosnicPro.kotorder.kotPersonCount = null;
        PosnicPro.kotorder.kotTableNumber = null;
        PosnicPro.kotorder.kotOrderType = null;
        PosnicPro.sales.selectedTable = null;

        PosnicPro.kotorder.personsList = [1, 2, 3, 4, 5];
        PosnicPro.kotorder.editSaleId = id;

        // Load existing KOT sale details so we can pre-fill table, pax and
        // order type on the KOT selection screen.
        PosnicPro.get('sales/' + id, function (response) {
            if (response.type === 'success') {
                var data = response.data || {};

                var tableNumber = (typeof data.table_number !== 'undefined' && data.table_number !== null)
                    ? String(data.table_number)
                    : '';
                var personCount = (typeof data.person_count !== 'undefined' && data.person_count !== null)
                    ? parseInt(data.person_count, 10)
                    : null;
                var dineType = data.dine_type || 'Dine-in';

                if (dineType) {
                    dineType = String(dineType).trim();
                    if (/^dine[\s-]?in$/i.test(dineType)) {
                        dineType = 'Dine-in';
                    } else if (/^take[\s-]?away$/i.test(dineType)) {
                        dineType = 'Take away';
                    }
                } else {
                    dineType = 'Dine-in';
                }

                PosnicPro.kotorder.kotTableNumber = tableNumber;
                PosnicPro.kotorder.kotPersonCount = personCount;
                PosnicPro.kotorder.kotOrderType = dineType;

                // Preselect dine type toggle in KOT sidebar and make the
                // active option visually prominent using btn-info.
                if (dineType === 'Take away') {
                    $('#kot_dine_type_takeaway').prop('checked', true);
                    $('#kot_takeaway_label')
                        .addClass('active btn-info')
                        .removeClass('btn-outline-info');
                    $('#kot_dinein_label')
                        .removeClass('active btn-info')
                        .addClass('btn-outline-info');
                } else {
                    $('#kot_dine_type_dinein').prop('checked', true);
                    $('#kot_dinein_label')
                        .addClass('active btn-info')
                        .removeClass('btn-outline-info');
                    $('#kot_takeaway_label')
                        .removeClass('active btn-info')
                        .addClass('btn-outline-info');
                }

                // For small person counts, prefer button selection; larger
                // values will be shown via the custom input field.
                PosnicPro.kotorder.selectedPerson = null;
                if (personCount && PosnicPro.kotorder.personsList.indexOf(personCount) !== -1) {
                    PosnicPro.kotorder.selectedPerson = personCount;
                }

                // Once header values are ready, load tables & persons so that
                // renderTables / renderPersons can highlight the correct
                // choices.
                PosnicPro.kotorder.loadTablesList();
                PosnicPro.kotorder.renderPersons();
            } else {
                PosnicPro.alert(response.type, response.message);
                // Fallback to plain new KOT selection when details cannot be
                // loaded.
                PosnicPro.kotorder.loadTablesList();
                PosnicPro.kotorder.renderPersons();
            }
        });

        // Ensure KOT edit screens reuse the same table / pax interaction
        // handlers as the new KOT flow so that selecting values updates the
        // shared KOT state and the Next button validation behaves
        // consistently.
        if (typeof PosnicPro.kotorder.initEvents === 'function') {
            PosnicPro.kotorder.initEvents();
        }
    },

    loadTablesList: function () {

        var loader = $(".loader-kot-order-tables-list");
        $("<div class='loadingSpinner'></div>").appendTo(loader);

        var params = {
            url: 'setting/getTableOrderAll'
        };

        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                var data = response.data || [];
                PosnicPro.sales.tablesList = [];
                $.each(data, function (key, val) {
                    PosnicPro.sales.tablesList.push({
                        id: val.tableorder_id,
                        tableNumber: val.tableorder_value
                    });
                });
                
                // ✅ NEW: Fetch active orders to disable occupied tables
                PosnicPro.kotorder.fetchActiveOrdersAndRender(loader);
            }
        });
    },

    fetchActiveOrdersAndRender: function(loader) {
        var params = {
            url: 'sales/getTablesWithActiveOrders',
            data: {
                branch_id: localStorage.getItem('branch_id') || null
            }
        };

        PosnicPro.post(params, function (response) {
            var occupiedTables = [];
            if (response.type === 'success' && response.data && response.data.tables) {
                occupiedTables = response.data.tables;
            }
            
            // Store occupied tables for use in renderTables
            PosnicPro.kotorder.occupiedTables = occupiedTables;
            PosnicPro.kotorder.renderTables();
            loader.find(".loadingSpinner:first").remove();
        }, function(error) {
            // On error, render tables without disable logic
            console.error('Failed to fetch active orders:', error);
            PosnicPro.kotorder.occupiedTables = [];
            PosnicPro.kotorder.renderTables();
            loader.find(".loadingSpinner:first").remove();
        });
    },

    renderTables: function () {
        // Build HTML with table-like design
        var tablesHtml = '';

        var targetTableNumber = (PosnicPro.kotorder && PosnicPro.kotorder.kotTableNumber)
            ? $.trim(String(PosnicPro.kotorder.kotTableNumber))
            : '';
        var activeTableId = (PosnicPro.sales.selectedTable && PosnicPro.sales.selectedTable.id)
            ? PosnicPro.sales.selectedTable.id
            : null;
        var matchedByTableNumber = false;
        
        // ✅ NEW: Get occupied tables list
        var occupiedTables = PosnicPro.kotorder.occupiedTables || [];

        $.each(PosnicPro.sales.tablesList, function (key, val) {
            var isActive = false;

            if (activeTableId && val.id == activeTableId) {
                isActive = true;
            } else if (!activeTableId && targetTableNumber &&
                $.trim(String(val.tableNumber)) === targetTableNumber) {
                isActive = true;
                matchedByTableNumber = true;
                activeTableId = val.id;
            }

            // ✅ NEW: Check if table is occupied
            var isOccupied = occupiedTables.indexOf(String(val.tableNumber)) !== -1;
            
            var btnClass = isActive ? 'active' : '';
            if (isOccupied) {
                btnClass += ' table-occupied';
            }
            
            var borderColor = isOccupied ? '#d0d0d0' : (isActive ? '#5969ff' : '#dee2e6');
            var bgColor = isOccupied ? '#e5e5e5' : (isActive ? '#f0f2ff' : '#ffffff');
            var textColor = isOccupied ? '#999' : (isActive ? '#5969ff' : '#495057');
            var cursor = isOccupied ? 'not-allowed' : 'pointer';
            var opacity = isOccupied ? '0.6' : '1';
            var disabledAttr = isOccupied ? 'disabled' : '';

            tablesHtml +=
                '<div class="col-6 col-lg-4 mb-3">' +
                '<button type="button" class="table_select ' + btnClass + '" data-id="' + val.id + '" ' +
                disabledAttr + ' ' +
                'style="width: 100%; height: 80px; border: 3px solid ' + borderColor + '; border-radius: 12px; ' +
                'background: ' + bgColor + '; position: relative; cursor: ' + cursor + '; transition: all 0.3s; opacity: ' + opacity + ';">' +
                '<div class="table-inner" style="position: absolute; top: 8px; left: 12px; right: 12px; bottom: 8px; ' +
                'border: 2px dashed ' + borderColor + '; border-radius: 8px; display: flex; align-items: center; justify-content: center;">' +
                '<strong style="font-size: 24px; color: ' + textColor + '; font-weight: 700;">' + val.tableNumber + '</strong>' +
                '</div>' +
                '</button>' +
                '</div>';
        });

        if (matchedByTableNumber && activeTableId) {
            PosnicPro.sales.selectedTable = {
                id: activeTableId,
                tableNumber: targetTableNumber
            };
        }

        // Custom Input Field with icon
        tablesHtml +=
            '<div class="col-6 col-lg-4 mb-3">' +
            '<div style="position: relative;">' +
            '<i class="feather icon-edit-2" style="position: absolute; left: 12px; top: 50%; transform: translateY(-50%); color: #6c757d; z-index: 1;"></i>' +
            '<input type="text" class="form-control" id="custom_table_input" placeholder="Custom Table" data-t-placeholder="lang_custom_table" autocomplete="off" ' +
            'style="height: 80px; padding-left: 40px; border: 2px dashed #dee2e6; border-radius: 12px; font-size: 14px;">' +
            '</div>' +
            '</div>';

        $('#kot_order_tables_list').html(tablesHtml);

        // When editing an existing KOT and the table number does not correspond
        // to any configured table, show it as a custom value.
        if (targetTableNumber) {
            var hasMatchingButton = false;
            $('#kot_order_tables_list .table_select').each(function () {
                var tableText = $(this).find('strong').text().trim();
                if (tableText === targetTableNumber) {
                    hasMatchingButton = true;
                    return false;
                }
            });

            if (!hasMatchingButton) {
                $('#custom_table_input').val(targetTableNumber);
            }
        }
    },

    renderPersons: function () {
        PosnicPro.kotorder.tableRequired = true;
        PosnicPro.get({url:'captain/v1/table-settings'}, function(data) {
            PosnicPro.kotorder.tableRequired = data.tableRequired !== false;
        });
        let personsHtml = '';
        let targetPersonCount = (typeof PosnicPro.kotorder.kotPersonCount === 'number' && PosnicPro.kotorder.kotPersonCount > 0)
            ? PosnicPro.kotorder.kotPersonCount
            : null;

        // If no explicit selectedPerson but we have a KOT person count within
        // the predefined list, use it as the selected button.
        if (!PosnicPro.kotorder.selectedPerson &&
            targetPersonCount &&
            PosnicPro.kotorder.personsList.indexOf(targetPersonCount) !== -1) {
            PosnicPro.kotorder.selectedPerson = targetPersonCount;
        }

        $.each(PosnicPro.kotorder.personsList, function (key, val) {
            let isActive = (PosnicPro.kotorder.selectedPerson == val);
            let borderColor = isActive ? '#28a745' : '#dee2e6';
            let bgColor = isActive ? '#f0fff4' : '#ffffff';
            let textColor = isActive ? '#28a745' : '#6c757d';

            let iconsHtml = '';
            let displayCount = Math.min(val, 6);
            for (let i = 0; i < displayCount; i++) {
                iconsHtml += '<i class="feather icon-user" style="font-size: 18px; margin: 2px;"></i>';
            }
            if (val > 6) {
                iconsHtml += '<span style="font-size: 14px; margin-left: 4px;">+' + (val - 6) + '</span>';
            }

            personsHtml += '<div class="col-6 col-lg-4 mb-3">' +
                '<button type="button" class="person_select" data-id="' + val + '" ' +
                'style="width: 100%; height: 70px; border: 2px solid ' + borderColor + '; border-radius: 10px; ' +
                'background: ' + bgColor + '; cursor: pointer; transition: all 0.3s; display: flex; flex-direction: column; ' +
                'align-items: center; justify-content: center; padding: 8px;">' +
                '<div style="color: ' + textColor + ';">' + iconsHtml + '</div>' +
                '<strong style="font-size: 16px; color: ' + textColor + '; margin-top: 4px;">' + val + ' PAX</strong>' +
                '</button>' +
                '</div>';
        });

        personsHtml += '<div class="col-6 col-lg-4 mb-3">' +
            '<div style="position: relative;">' +
            '<i class="feather icon-users" style="position: absolute; left: 12px; top: 50%; transform: translateY(-50%); color: #6c757d; z-index: 1; font-size: 20px;"></i>' +
            '<input type="number" class="form-control" id="kot_custom_person_input" placeholder="Custom" data-t-placeholder="lang_custom_2" autocomplete="off" min="1" max="100" ' +
            'value="' + (PosnicPro.kotorder.selectedPerson || '') + '" ' +
            'style="height: 70px; padding-left: 45px; border: 2px dashed #dee2e6; border-radius: 10px; font-size: 16px; font-weight: 600; text-align: center;">' +
            '</div>' +
            '</div>';

        $('#kot_order_persons_list').html(personsHtml);

        // If the stored KOT person count is not in the predefined list, show
        // it as a custom value instead of a selected button.
        if (targetPersonCount &&
            PosnicPro.kotorder.personsList.indexOf(targetPersonCount) === -1) {
            $('#kot_custom_person_input').val(targetPersonCount);
        }
    },

    initEvents: function () {
        // Table Select
        $(document).off('click', '#kot_order_tables_list .table_select').on('click', '#kot_order_tables_list .table_select', function () {
            // ✅ NEW: Prevent clicking on disabled/occupied tables
            if ($(this).hasClass('table-occupied') || $(this).prop('disabled')) {
                return false;
            }
            
            var id = $(this).data('id');
            var val = $(this).find('strong').text().trim();

            PosnicPro.sales.selectedTable = { id: id, tableNumber: val };
            PosnicPro.kotorder.kotTableNumber = val;

            // UI Update - update styles for all tables (except occupied ones)
            $('#kot_order_tables_list .table_select').each(function () {
                if (!$(this).hasClass('table-occupied')) {
                    $(this).css({
                        'border-color': '#dee2e6',
                        'background': '#ffffff'
                    });
                    $(this).find('strong').css('color', '#495057');
                    $(this).find('.table-inner').css('border-color', '#dee2e6');
                }
            });

            // Highlight selected table
            $(this).css({
                'border-color': '#5969ff',
                'background': '#f0f2ff'
            });
            $(this).find('strong').css('color', '#5969ff');
            $(this).find('.table-inner').css('border-color', '#5969ff');

            $('#custom_table_input').val('');
        });

        // Custom Table Input
        $(document).off('keyup input', '#custom_table_input').on('keyup input', '#custom_table_input', function () {
            var val = $(this).val();
            PosnicPro.sales.selectedTable = null;
            PosnicPro.kotorder.kotTableNumber = val;
            $('#kot_order_tables_list .table_select').each(function () {
                $(this).css({
                    'border-color': '#dee2e6',
                    'background': '#ffffff'
                });
                $(this).find('strong').css('color', '#495057');
                $(this).find('.table-inner').css('border-color', '#dee2e6');
            });

            $('#kot_order_tables_list .table_select')
                .removeClass('active btn-primary')
                .addClass('btn-outline-secondary');
        });

        // Person Select
        $(document).off('click', '#kot_order_persons_list .person_select').on('click', '#kot_order_persons_list .person_select', function () {
            var count = $(this).data('id');

            PosnicPro.kotorder.selectedPerson = count;
            PosnicPro.kotorder.kotPersonCount = count;

            // Reset all PAX buttons to default state
            $('#kot_order_persons_list .person_select').each(function () {
                $(this).css({
                    'border-color': '#dee2e6',
                    'background': '#ffffff'
                });
                $(this).find('div').first().css('color', '#6c757d');
                $(this).find('strong').css('color', '#6c757d');
            });

            // Highlight current selection in green (same as initial render)
            $(this).css({
                'border-color': '#28a745',
                'background': '#f0fff4'
            });
            $(this).find('div').first().css('color', '#28a745');
            $(this).find('strong').css('color', '#28a745');

            $('#kot_custom_person_input').val(count);
        });

        // Custom Person Input
        $(document).off('input', '#kot_custom_person_input').on('input', '#kot_custom_person_input', function () {
            var val = parseInt($(this).val(), 10);

            if (isNaN(val) || val <= 0) {
                PosnicPro.kotorder.kotPersonCount = null;
                PosnicPro.kotorder.selectedPerson = null;
            } else {
                PosnicPro.kotorder.kotPersonCount = val;
                // When using the custom input we treat the value as an
                // adâ€'hoc count rather than a predefined button.
                PosnicPro.kotorder.selectedPerson = null;
            }

            // Clear highlight from all predefined PAX buttons when using custom input
            $('#kot_order_persons_list .person_select').each(function () {
                $(this).css({
                    'border-color': '#dee2e6',
                    'background': '#ffffff'
                });
                $(this).find('div').first().css('color', '#6c757d');
                $(this).find('strong').css('color', '#6c757d');
            });
        });

        // Dine Type Radio Buttons
        $(document).off('change', 'input[name="kot_dine_type"]').on('change', 'input[name="kot_dine_type"]', function () {
            var previousType = PosnicPro.kotorder.kotOrderType || null;
            var dineType = $(this).val();
            PosnicPro.kotorder.kotOrderType = dineType;

            PosnicPro.sales.calculation.extraDiscoundCalculation();
            // Update label styles: active option gets solid btn-info, inactive
            // stays as btn-outline-info so the selection is clearly visible.
            if (dineType === 'Take away') {
                $('#kot_takeaway_label')
                    .addClass('active btn-info')
                    .removeClass('btn-outline-info');
                $('#kot_dinein_label')
                    .removeClass('active btn-info')
                    .addClass('btn-outline-info');

                PosnicPro.kotorder.kotPersonCount = 0;
                PosnicPro.kotorder.selectedPerson = null;
                $('#kot_custom_person_input').val('');
                $('#kot_order_persons_list .person_select').each(function () {
                    $(this).css({
                        'border-color': '#dee2e6',
                        'background': '#ffffff'
                    });
                    $(this).find('div').first().css('color', '#6c757d');
                    $(this).find('strong').css('color', '#6c757d');
                });

                // Keep selections on this screen until the explicit Next click.
                PosnicPro.kotorder.kotOrderType = dineType;
            } else {
                $('#kot_dinein_label')
                    .addClass('active btn-info')
                    .removeClass('btn-outline-info');
                $('#kot_takeaway_label')
                    .removeClass('active btn-info')
                    .addClass('btn-outline-info');

                if (previousType === 'Take away' || PosnicPro.kotorder.kotTableNumber === 'TA') {
                    PosnicPro.sales.selectedTable = null;
                    PosnicPro.kotorder.kotTableNumber = '';
                    $('#custom_table_input').val('');

                    $('#kot_order_tables_list .table_select').each(function () {
                        $(this).css({
                            'border-color': '#dee2e6',
                            'background': '#ffffff'
                        });
                        $(this).find('strong').css('color', '#495057');
                        $(this).find('.table-inner').css('border-color', '#dee2e6');
                    });

                    $('#kot_order_tables_list .table_select')
                        .removeClass('active btn-primary')
                        .addClass('btn-outline-secondary');
                }
            }

        });
    }, 

    addPerson: function () {
        let list = PosnicPro.kotorder.personsList;
        let last = list.length > 0 ? list[list.length - 1] : 0;
        list.push(last + 1);
        PosnicPro.kotorder.renderPersons();
    },

    kotHideShow: function () {
        if (PosnicPro.sales.saleProcess === 'KOT') {
            $('.kot-hide').hide();
            $('.kot-save-hide').show();
            $('.kot_sales_btn').show();
        } else {
            $('.kot-hide').show();
            $('.kot-save-hide').hide();
            $('.kot_sales_btn').hide();
        }
    },
    
    kotOrderNext: function () {
        // ✅ Reset submission flag before proceeding to sales
        PosnicPro.sales.submissionInProgress = false;
        $("#save_btn").prop('disabled', false);
        $("#save_submit").removeClass('disabled');
        
        PosnicPro.sales.saleProcess = 'KOT';
        var dineType = $('#kot_dine_type_toggle input[name="kot_dine_type"]:checked').val();

        PosnicPro.kotorder.kotOrderType = dineType;

        // Update label styles
        if (dineType === 'Take away') {
            $('#kot_takeaway_label').addClass('active');
            $('#kot_dinein_label').removeClass('active');

            // Auto-proceed for Take Away
            PosnicPro.sales.saleProcess = 'KOT';
            PosnicPro.kotorder.kotTableNumber = 'TA';
            PosnicPro.kotorder.kotPersonCount = 0;
            PosnicPro.kotorder.kotOrderType = 'Take away';
            PosnicPro.sales.selectedTable = { id: 'TA', tableNumber: 'TA' };

            // Navigate to sales/new only for new KOT flows (no editSaleId)
            if (!PosnicPro.kotorder || !PosnicPro.kotorder.editSaleId) {
                if (typeof hasher !== 'undefined') {
                    hasher.setHash('sales/new');
                } else {
                    window.location.hash = '#/sales/new';
                }
            }
        } else {
            $('#kot_dinein_label').addClass('active');
            $('#kot_takeaway_label').removeClass('active');
        }

        // Use stored values first, fallback to DOM 
        var tableNumber = PosnicPro.kotorder.kotTableNumber || '';

        // If no stored value, check DOM
        if (!tableNumber) {
            const customInput = $('#custom_table_input').val();
            const activeSelection = $('#kot_order_tables_list .table_select.active').text();
            tableNumber = (customInput && customInput.trim()) ? customInput.trim() : activeSelection.trim();
        }

        let totalSelected = 0;

        if (dineType === 'Take away') {
            totalSelected = 0;
        } else {
            // Custom input has highest priority when it contains a positive number
            var customPersonRaw = $('#kot_custom_person_input').val();
            var customPersonVal = parseInt(customPersonRaw, 10);

            if (!isNaN(customPersonVal) && customPersonVal > 0) {
                totalSelected = customPersonVal;
            } else {
                // Otherwise, rely only on the visibly active person button
                const $activePerson = $('#kot_order_persons_list .person_select.active');
                if ($activePerson.length) {
                    totalSelected = parseInt($activePerson.data('id'), 10) || 0;
                } else {
                    totalSelected = Number(PosnicPro.kotorder.kotPersonCount) ||
                        Number(PosnicPro.kotorder.selectedPerson) || 0;
                }
            }
        }

        if (dineType === 'Dine-in' && PosnicPro.kotorder.tableRequired !== false && (!tableNumber || tableNumber === '')) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_select_a_table', 'Select a table.'));
            return;
        }

        PosnicPro.kotorder.kotTableNumber = tableNumber;
        PosnicPro.kotorder.kotPersonCount = totalSelected;
        PosnicPro.kotorder.kotOrderType = dineType;

        if (PosnicPro.kotorder && PosnicPro.kotorder.editSaleId) {
            var editId = PosnicPro.kotorder.editSaleId;

            if (PosnicPro.kotsales && typeof PosnicPro.kotsales.showEdit === 'function') {
                PosnicPro.kotsales.showEdit(editId);
            }
        } else {
            // Normal KOT -> New Sale flow
            if (typeof hasher !== 'undefined') {
                hasher.setHash('sales/new');
            } else {
                window.location.hash = '#/sales/new';
            }
        }
    }
};

// Manual-discount approval gate (Phase 2). Line discounts and the extra
// discount are restricted till actions; coupon / loyalty discounts are
// validated server-side by their own rules and never counted here. The
// detection mirrors the server's collectSaleAuditChanges, which backs this
// gate with a 403 unless a manager-approval token rides on the payload.
//
// On PosnicPro.sales itself, NOT inside addSale: cartOrderSubmit and every
// helper call resolve these as PosnicPro.sales.* - defined anywhere else,
// the Tender button dies with "guardDiscountApproval is not a function".
// Only the first successful payment response carries this marker. The server
// omits it on replay. Claim locally before IPC, including when the printer fails.
PosnicPro.sales.openPaidDrawer = async function (data) {
    var drawer = window.electronAPI && window.electronAPI.cashDrawer;
    if (!drawer || !data || data.duplicate || !data.drawerSale ||
        data.drawerSale !== String(data.sales_id) || !/^[a-f0-9]{24}$/i.test(data.drawerSale)) return;
    var seen = PosnicPro.sales.drawerRequests || (PosnicPro.sales.drawerRequests = new Set());
    if (seen.has(data.drawerSale)) return;
    seen.add(data.drawerSale);
    try {
        var result;
        if (drawer.afterSale) {
            // The desktop claims this ID on disk before dispatch, even across restarts.
            result = await drawer.afterSale(data.drawerSale);
        } else {
            var config = await drawer.loadConfig();
            if (!config || config.autoOpenOnSale !== true) return;
            if (config.method === 'serial' || !config.printerName) throw new Error('Missing drawer printer');
            result = await drawer.openViaPrinter(config.printerName, Number(config.pin) === 1 ? 1 : 0);
        }
        if (!result || !result.success) throw new Error('Drawer command failed');
    } catch (error) {
        PosnicPro.alert('warning', PosnicPro.i18n.t('lang_drawer_sale_unconfirmed',
            'Sale saved. Check the cash drawer and printer. Do not take payment again.'));
    }
};

PosnicPro.sales._num = function (v) { var n = parseFloat(v); return isFinite(n) ? n : 0; };
// UI hint only. The API runs both prices through the tax engine using the
// scoped product after resolving customer, unit and outlet prices.
PosnicPro.sales._discountReview = function (data) {
    var num = PosnicPro.sales._num;
    var extra = num(data.extra_discount), manual = extra > 0, peak = 0, basis = 0, after = 0;
    var cache = PosnicPro.sales.SaleTableLineItems || {};
    (data.items || []).forEach(function (it) {
        var row = cache[it.line_id || it.item_id] || {};
        var amount = num(it.sale_inline_discount_value) || num(it.item_discount) || num(it.discount_amount);
        var pct = num(it.sale_inline_discount_pervalue) || num(it.item_discount_percentage) || num(it.discount_percentage);
        var expected = it.expected_catalogue_discount;
        var fixed = num(expected ? expected.amount : row.addSalesLineItemDiscountAmount);
        var rate = num(expected ? expected.percentage : row.addSalesLineItemDiscountPercentage);
        var price = num(it.item_price_total) || num(row.addSalesLineItemPrice);
        var qty = num(it.item_quantity) || 1;
        var net = price - (fixed || price * rate / 100);
        var charged = price - (amount || price * pct / 100);
        basis += net * qty;
        after += charged * qty;
        if (amount ? amount === fixed : !pct || (!fixed && pct === rate)) return;
        manual = true;
        peak = Math.max(peak, net > 0 ? (net - charged) * 100 / net : pct || 100);
    });
    var cart = data.extra_discount_type === 'percent' ? extra : extra * 100 / (after || num(data.sales_sub_total) || 1);
    return { manual: manual, percent: Math.max(peak, cart, basis > 0 ? (basis - after * (1 - cart / 100)) * 100 / basis : 0) };
};
PosnicPro.sales._manualDiscountOn = function (data) { return PosnicPro.sales._discountReview(data).manual; };
PosnicPro.sales._manualDiscountPct = function (data) { return PosnicPro.sales._discountReview(data).percent; };
// Wraps a sale submit. proceed() runs immediately when there is no manual
// discount, or this user may apply it within their cap; otherwise the
// manager PIN/card modal runs first and the token is attached to the
// payload for the server-side check.
PosnicPro.sales.guardDiscountApproval = function (params, proceed, checkedPending) {
    var scope = function () {
        return JSON.stringify([PosnicPro.local && PosnicPro.local.get('userid'),
            PosnicPro.local && PosnicPro.local.get('branch_id_set'), PosnicPro.sales._orderRequestId,
            PosnicPro.sales.addSalesLineTable]);
    };
    var initial = scope();
    var release = function () {
        PosnicPro.sales.submissionInProgress = false;
        $('#save_btn').prop('disabled', false).trigger('focus');
        $('#save_submit').removeClass('disabled');
    };
    var submit = proceed;
    proceed = function () {
        if (initial !== scope()) {
            release();
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_business_bill_changed', 'The bill has changed. Cancel this request and review the updated bill before asking again.'));
            return;
        }
        submit();
    };
    if (!checkedPending && PosnicPro.businessApproval && PosnicPro.businessApproval.hasPending()) {
        PosnicPro.businessApproval.offer(params, proceed, function () {
            PosnicPro.sales.guardDiscountApproval(params, proceed, true);
        }, true);
        return;
    }
    var data;
    try { data = JSON.parse(params.data); } catch (e) { proceed(); return; }
    if (data && PosnicPro.sales.lineEdit._priceApprovalToken &&
        (!PosnicPro.sales.lineEdit._priceScope || PosnicPro.sales.lineEdit._priceScope ===
            JSON.stringify([PosnicPro.local.get('userid'), PosnicPro.local.get('branch_id_set'), data.idempotencyKey]))) {
        data.price_override_approval_token = PosnicPro.sales.lineEdit._priceApprovalToken;
        params.data = JSON.stringify(data);
    }
    if (!data || !PosnicPro.sales._manualDiscountOn(data)) { proceed(); return; }
    if (PosnicPro.posCan('discount_apply')) {
        var pos = PosnicPro.userACL && PosnicPro.userACL.pos;
        var cap = pos ? PosnicPro.sales._num(pos.discount_max_percent) : 0;
        if (cap <= 0 || PosnicPro.sales._manualDiscountPct(data) <= cap + 1e-9) {
            proceed();
            return;
        }
    }
    var localApproval = function () { PosnicPro.requireManagerApproval('discount_apply',
        { checkout: data, prompt: PosnicPro.i18n.t('lang_apply_discount', 'Apply discount') + ' · ' +
            PosnicPro.i18n.t('lang_needs_manager_approval', 'Needs manager approval') +
            (cap > 0 ? ' · ' + PosnicPro.i18n.t('lang_max_discount', 'Max discount %') + ' ' + cap : ''), force: true },
        function (approval) {
            if (approval && approval.approval_token) {
                data.approval_token = approval.approval_token;
                params.data = JSON.stringify(data);
            }
            proceed();
        }, release); };
    if (PosnicPro.businessApproval) PosnicPro.businessApproval.offer(params, proceed, localApproval);
    else localApproval();
};

/*********** START - ADD NEW SALES ***********/
/***********  THIS FUNCTION HANDLE THE ADD NEW SALES ORDER ***********/
PosnicPro.sales.addSale = {
    /*Save Sales Order*/
    cartOrderSubmit: function (payment) {
        if (!PosnicPro.sales.paymentOnlyMode && PosnicPro.sales.saleProcess !== 'KOT' && PosnicPro.saleExtensions?.dispatch('submit')) return false;
        if (PosnicPro.sales.submissionInProgress && PosnicPro.sales.SaleAction === 'add' && !PosnicPro.sales.paymentOnlyMode) return false;
        if (!PosnicPro.sales.paymentOnlyMode && PosnicPro.sales.SaleAction !== 'return' &&
            PosnicPro.sales.saleProcess !== 'KOT' && PosnicPro.sales.seller && !PosnicPro.sales.seller.valid()) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_choose_a_valid_salesperson_before_payment', 'Choose a valid salesperson before payment.'));
            return false;
        }
        if (PosnicPro.sales.saleProcess === 'KOT') {
            $('#infobar-settings-sidebar-tender-details').hide();
        } else {
            $('#infobar-settings-sidebar-tender-details').show();
        }

        // Skip partial-amount validation entirely in payment-only mode
        if (!PosnicPro.sales.paymentOnlyMode && PosnicPro.sales.SaleAction !== 'return' && $('#Partial_amount').val() === '') {
            if ($('#Partial_amount').val() === '') {
                $("#Partial_amount").focus();
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_partial_amount', 'Enter a partial amount.'));
                return false;
            }
        }
        var partial_check_value = $("#sales_new_customer_partial_balance").val();
        var partial_check = (partial_check_value === 'true' || partial_check_value === 'Partial') ? 'true' : 'false';
        var partial = $('#Partial_amount').val();
        let payments = PosnicPro.sales.getPaymentObject();
        
        // Final validation: Check if multipayment total exceeds Pay amount
        if (PosnicPro.local.get('enable_multi_payment') === 'enable') {
            const digits = PosnicPro.sales.currencyDigits ?? 2;
            var multipaymentTotal = 0;
            for (var mode in payments) {
                multipaymentTotal += parseFloat(payments[mode]) || 0;
            }
            multipaymentTotal = parseFloat(multipaymentTotal.toFixed(digits));
            var payAmount = PosnicPro.sales.payableCap();

            if (payAmount > 0 && multipaymentTotal > payAmount) {
                PosnicPro.sales.submissionInProgress = false;
                $("#save_btn").prop('disabled', false);
                $("#save_submit").removeClass('disabled');
                const symbol = PosnicPro.local.get('currencySign') || '';
                PosnicPro.alert('error', 'Total payment (' + symbol + multipaymentTotal.toFixed(digits) + ') cannot exceed Pay amount (' + symbol + payAmount.toFixed(digits) + ')');
                return false;
            }
        }
        
        // In payment-only mode or non-add flows, always delegate to editSale
        if (PosnicPro.sales.paymentOnlyMode || PosnicPro.sales.SaleAction !== 'add') {
            PosnicPro.sales.submissionInProgress = true;
            $("#save_btn").prop('disabled', true);
            $("#save_submit").addClass('disabled');
            /*This Function Call For Edit and Return ,Exchange sales Action*/
            PosnicPro.sales.editSale.cartOrderSubmit(payment);
            return false;
        }

        // 🔒 Table mandatory when table options enabled (new sale)
        var dineType = $('#sale_dine_type').val() || 'Dine-in';
        PosnicPro.sales.dineType = dineType;

        if (PosnicPro.local.get('table_options') === 'enable' && dineType === 'Dine-in' && PosnicPro.sales.saleProcess === 'KOT') {
            var hasTable = (PosnicPro.sales.selectedTable && (PosnicPro.sales.selectedTable.id || PosnicPro.sales.selectedTable.tableNumber)) ||
                (PosnicPro.kotorder && PosnicPro.kotorder.kotTableNumber && PosnicPro.kotorder.kotTableNumber.toString().trim() !== '');

            if (!hasTable) {
                PosnicPro.alert('warning', PosnicPro.i18n.t('lang_select_a_table', 'Select a table.'));
                return false;
            }

            // 📝 Discount Note mandatory ONLY when there is any discount on new sale
            var totalDiscountAdd = parseFloat($('#discount_sale_amount').text().replace(/,/g, ''));
            totalDiscountAdd = isNaN(totalDiscountAdd) ? 0 : totalDiscountAdd;

            var extraDiscountAdd = parseFloat($('#extraDisc').text());
            extraDiscountAdd = isNaN(extraDiscountAdd) ? 0 : extraDiscountAdd;

            var hasAnyDiscountAdd = (Math.abs(totalDiscountAdd) > 0 || Math.abs(extraDiscountAdd) > 0);

            // if (hasAnyDiscountAdd) {
            //     var discountNoteAdd = $.trim($('#discount_description').val() || '');
            //     if (discountNoteAdd === '') {
            //         PosnicPro.alert('error', PosnicPro.i18n.t('lang_please_enter_discount_note_before_saving_t', 'Please enter Discount Note before saving the sale.'));
            //         $('#discount_description').show().editable('show');
            //         setTimeout(function () {
            //             $('.editable-container:last textarea, .editable-container:last input').focus();
            //         }, 10);
            //         return false;
            //     }
            // }
        }

        // walk-in sales must not be refused: fill from the cached default
        // customer when nothing was chosen (see ensureCustomer)
        if (PosnicPro.sales.ensureCustomer) { PosnicPro.sales.ensureCustomer(); }
        var customer_name = $("#sales_new_customer_name").val();
        // Skip customer / item validation in payment-only mode (items already from DB)
        if (!PosnicPro.sales.paymentOnlyMode && ($('#sales_new_items_table tbody tr').find(':nth-child(8)').text() === '' || customer_name === '')) {

            if (customer_name === '') {
                $('.toggle-customer-user').css({ display: 'block' });
                PosnicPro.sales.setCustomerPopup(true);
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_customer_name', 'Enter a customer name.'));
                return false;
            }
            $('#collapseOne').removeClass("show");
            $('#collapseTwo').addClass("show");
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_add_at_least_one_item', 'Add at least one item.'));
            $('#sales_new_item_name').focus();
            return false;
        } else {
            PosnicPro.sales.submissionInProgress = true;
            $("#save_btn").prop('disabled', true);
            $("#save_submit").addClass('disabled');
            PosnicPro.sales.addSalesLineTable = $('#sales_new_items_table tbody tr').map(function () {
                let itemid = $(this).find(':nth-child(9)').text();
                var status = ($('#salesType_' + itemid).text() === 'instant') ? 'instant' : 'Add';

                // Use the saved order note; never borrow catalogue copy.
                var noteText = $('#addSalesLineItemNote_' + itemid).text() || '';
                var descriptionFromCache = '';
                var cachedItem = PosnicPro.sales.SaleTableLineItems[itemid];
                if (cachedItem && typeof (cachedItem.item_description) !== 'undefined' && cachedItem.item_description !== null) {
                    descriptionFromCache = cachedItem.item_description;
                }
                var finalItemDescription = $.trim(noteText) !== '' ? noteText : descriptionFromCache;

                return {
                    item_status: status,
                    // An optimistic check only. The API independently prices and authorizes the line.
                    expected_catalogue_discount: cachedItem && !cachedItem.unit_conversion && !PosnicPro.sales.recentSaleAction ? {
                        amount: PosnicPro.sales._num(cachedItem.addSalesLineItemDiscountAmount),
                        percentage: PosnicPro.sales._num(cachedItem.addSalesLineItemDiscountPercentage)
                    } : undefined,
                    sale_inline_item_price: $('#saleInlineItemPrice_' + itemid).text(),
                    sale_inline_discount_value: $('#saleInlineDiscount_' + itemid).text(),
                    sale_inline_discount_pervalue: $('#saleInlineDiscountPer_' + itemid).text(),
                    item_name: $('#addSalesLineItemName_' + itemid).data('originalName') || $('#addSalesLineItemName_' + itemid).text(),
                    ...(window.PosnicItemText ? window.PosnicItemText.snapshot($('#addSalesLineItemName_' + itemid).data('itemText')) : {}),
                    item_price: $('#addSalesLineItemPrice_' + itemid).text(),
                    item_unit: $('#addSalesLineItemUnit_' + itemid).text(),
                    item_discount: $('#addSalesLineDiscountAmount_' + itemid).text(),
                    item_discount_percentage: $('#addSalesLineDiscountPercentage_' + itemid).text(),
                    item_quantity: $('#touchsale_item_qty' + itemid).val(),
                    item_available_quantity: $('#addSalesLineavailableQty_' + itemid).text(),
                    item_id: $('#addSalesLineItemId_' + itemid).attr('data-product-id') || $('#addSalesLineItemId_' + itemid).text(),
                    line_id: $('#addSalesLineItemId_' + itemid).attr('data-line-id') || undefined,
                    total_amount: $('#addSalesLineTotal_' + itemid).text(),
                    barcode_id: $('#addSalesLineItemBarcodeId_' + itemid).text(),
                    company_price_total: $('#addSalesLineItemCompanyPrice_' + itemid).text(),
                    category_id: $('#saleCategoryId_' + itemid).text(),
                    category_name: $('#saleCategoryName_' + itemid).text(),
                    supplier_id: $('#saleSupplierId_' + itemid).text(),
                    supplier_name: $('#saleSupplierName_' + itemid).text(),
                    gst: $('#addSalesGstTax_' + itemid).text(),
                    track_inventory: $('#trackInventory_' + itemid).text(),
                    negative_stock: $('#negativeStock_' + itemid).text(),
                    item_price_total: $('#addSalesLineItemSellingPrice_' + itemid).text(),
                    item_description: finalItemDescription,
                    modifiers: PosnicPro.sales._lineModifiers[itemid] || undefined
                };
            }).get();

            var TotalCompanyPrice = 0;
            for (var i = 0; i < PosnicPro.sales.addSalesLineTable.length; i++) {
                TotalCompanyPrice += parseInt(PosnicPro.sales.addSalesLineTable[i].company_price_total);
            }
            let payment_mode_val;
            // payments already defined earlier for debug logging
            let modes = Object.keys(payments).join(', ');
            if (PosnicPro.local.get('enable_multi_payment') === 'enable') {
                payment_mode_val = modes;
            } else if ($('.payment_mode').val() === '' && PosnicPro.local.get('table_options') === 'enable') {
                // Rendering additional methods can clear the radio values on a new bill.
                // A paid counter order still has a selected tender. Keep kitchen tickets
                // and explicitly unpaid orders pending until their actual settlement.
                payment_mode_val = PosnicPro.sales.saleProcess !== 'KOT' && $('#unpaid_payment_toggle').is(':checked')
                    ? ($('#payment_id .payment_mode:checked').attr('id') || '')
                    : '';
            } else if ($('.payment_mode').val() === '') {
                payment_mode_val = 'Cash';
            } else {
                payment_mode_val = $('.payment_mode').val();
            }
            let register_id = PosnicPro.sales.saleRegisterId();
            var isKotNewSale = (PosnicPro.sales.saleProcess === 'KOT');
            var newSaleTableNumber = '';
            var newSalePersonCount = '';
            var newSaleDineType = '';

            if (isKotNewSale) {
                newSaleTableNumber = PosnicPro.kotorder.kotTableNumber || '';
                newSalePersonCount = PosnicPro.kotorder.kotPersonCount || '';
                newSaleDineType = PosnicPro.kotorder.kotOrderType || '';
            }
             
            // Prepare denomination data
            let denominationData = [];
            if (PosnicPro.sales.denominationCounts) {
                for (let denom in PosnicPro.sales.denominationCounts) {
                    let count = PosnicPro.sales.denominationCounts[denom] || 0;
                    if (count > 0) {
                        denominationData.push({
                            cash: denom.toString(),
                            value: count.toString(),
                            amount: (parseFloat(denom) * count).toString()
                        });
                    }
                }
            }
            
            var params = {
                url: 'sales',
                data: JSON.stringify({
                    salesperson_code: PosnicPro.sales.seller?.value(),
                    idempotencyKey: PosnicPro.sales.orderRequestId(),
                    items: PosnicPro.sales.addSalesLineTable,
                    sales_total: $("#grand_total").val(),
                    sales_sub_total: String($('#sales_new_subtotal').text() || '').replace(/,/g, ''),
                    customer_id: $('#sales_new_customer_id').val(),
                    redeem_points: (PosnicPro.loyalty ? PosnicPro.loyalty.redeemPointsForPayload() : 0),
                    coupon_code: (PosnicPro.coupons ? PosnicPro.coupons.codeForPayload() : ''),
                    customer_name: $('#sales_new_customer_name').val(),
                    create_customer_on_save: !$('#sales_new_customer_id').val() && !!$.trim($('#sales_new_customer_name').val()),
                    customer_address: $('#sales_new_customer_address').val(),
                    customer_phone: $('#sales_new_customer_phone').val(),
                    customer_email: $('#sales_new_customer_email').val(),
                    customer_state: $('#sales_new_customer_state').val(),
                    place_of_supply: $('#sales_place_of_supply').val(),
                    customer_country: $('#sales_new_customer_country').val(),
                    customer_gst_type: $('#sales_new_customer_gst_type').val(),
                    customer_gst_number: $('#sales_new_customer_gst_number').val(),
                    sales_total_company_price: TotalCompanyPrice,
                    date: PosnicPro.sales.checkoutDate(),
                    tax: parseFloat(String($("#tax").text() || '').replace(/,/g, '')),
                    payment_descriptiondiscount: String($("#discount_sale_amount").text() || '').replace(/,/g, ''),
                    payment_mode: payment_mode_val,
                    // The tender field includes change. Payment tiles and the register keep the net amount.
                    cash_received: String(payment_mode_val).toLowerCase() === 'cash' &&
                        partial_check === 'false' && $('#unpaid_payment_toggle').is(':checked') &&
                        !$('#wallet_balance').is(':checked') && $('#tendered_amount').is(':visible')
                        ? String($('#tendered_amount').val() || '').trim() || undefined : undefined,
                    payment_description: $('#payment_description').val(),
                    sales_description: $('#sales_description').val(),
                    discount_description: $('#discount_description').val(),
                    unpaid: $('#unpaid_payment_toggle').is(':checked') ? 'false' : 'true',
                    sales_id: '',
                    register_id: register_id,
                    partial_balance: partial,
                    customer_current_balance: ($('#customer_current_balance').val() > 0) ? $('#customer_current_balance').val() : 0,
                    partial_check: partial_check,
                    wallet_check: ($('#wallet_balance').is(":checked")) ? 'true' : 'false',
                    extra_discount: parseFloat($('#extraDisc').text()),
                    extra_discount_type: !$('#percentIcon').hasClass('d-none') ? "percent" : "price",
                    tip_amount: parseFloat($('#sale_tip_input').val()) || 0,
                    // India default: a tip is for staff, not the bill. The
                    // per-sale opt-in makes the server grow the due by it.
                    tip_in_total: ($('#sale_tip_in_total').is(':checked')
                        && (parseFloat($('#sale_tip_input').val()) || 0) > 0) ? 'true' : 'false',
                    charges: PosnicPro.sales.charges || [],
                    // quote lineage rides only on a conversion (both cleared after save)
                    source_quote_id: PosnicPro.sales._sourceQuoteId || '',
                    quote_price_honoured: PosnicPro.sales._sourceQuoteId
                        ? (PosnicPro.sales._quoteHonoured ? 'true' : 'false') : undefined,
                    multi_payment: payments,
                    enable_multi_payment: PosnicPro.local.get('enable_multi_payment'),
                    table_number: newSaleTableNumber,
                    person_count: newSalePersonCount,
                    sale_process: PosnicPro.sales.saleProcess,
                    dine_type: newSaleDineType,
                    denomination_values: denominationData
                })
            };
            PosnicPro.sales.guardDiscountApproval(params, function () {
            var savedSubmission;
            try {
                savedSubmission = PosnicPro.sales.submissionJournal().save(JSON.parse(params.data));
                if (PosnicPro.orderRecovery) PosnicPro.orderRecovery.refresh();
                if (savedSubmission.state === 'confirmed') {
                    throw new Error(PosnicPro.i18n.t('lang_submission_already_saved', 'This order was already saved. Refresh the sales list.'));
                }
            } catch (error) {
                PosnicPro.sales.submissionInProgress = false;
                $("#save_btn").prop('disabled', false);
                $("#save_submit").removeClass('disabled');
                PosnicPro.alert('error', error.message);
                return;
            }
            // Approval is interactive. Show progress only once the journal accepts the sale.
            var savingButton = $('#save_btn').attr('aria-busy', 'true');
            PosnicPro.post(params, function (response) {
                savingButton.removeAttr('aria-busy');
                PosnicPro.sales.submissionInProgress = false;
                if (response.type === 'success') {
                    try {
                        PosnicPro.sales.submissionJournal().confirm(savedSubmission, response);
                        if (PosnicPro.orderRecovery) PosnicPro.orderRecovery.refresh();
                    } catch (error) {
                        // The sale succeeded. Keep the original journal entry for
                        // reconciliation if storage or the signed-in account changed.
                        console.warn('Order journal confirmation remains pending:', error.message);
                    }
                    // Classic leaves saleProcess unset on a normal counter sale. As on the server,
                    // default to Add. openPaidDrawer still requires the fresh response marker.
                    if (String(PosnicPro.sales.saleProcess || 'Add').toLowerCase() === 'add' && response.data.sales_id) PosnicPro.sales.openPaidDrawer(response.data);
                    PosnicPro.sales.resetOrderRequest();
                    if (PosnicPro.businessApproval) PosnicPro.businessApproval.saved();
                    // Stock just changed on the server; cached items are stale.
                    PosnicPro.sales.itemCache.clear();
                    (sendSms.cust_phone || { setCountry: function () {} }).setCountry(response.data.country_sort);
                    $('#extraDisc').text(0);
                    $('#extraDisc').editable('setValue', 0);
                    // A sale born from a quote stamps it converted (fire-safe).
                    if (PosnicPro.sales._sourceQuoteId) {
                        var qid = PosnicPro.sales._sourceQuoteId;
                        PosnicPro.sales._sourceQuoteId = null;
                        PosnicPro.sales._quoteHonoured = null;
                        var sid = (response && response.data && (response.data.id || response.data._id)) || null;
                        PosnicPro.post({ url: 'quotes/' + qid + '/transition', data: JSON.stringify({ action: 'convert', sale_id: sid }) },
                            function () { /* stamped */ }, function () { /* quote stays open - visible on the Quotes page */ });
                    }
                    $('#sale_tip_input').val('');
                    $('#sale_tip_in_total').prop('checked', false);
                    $("#save_submit").addClass("disabled");
                    if ($('.payment_mode').val() === 'Qrpay') {
                        var params = {
                            url: 'sales/qrSalePayementUpdate',
                            data: {
                                paymentid: payment.id,
                                salesid: response.data.sales_id
                            }
                        };
                        PosnicPro.get(params, function (response) {
                            if (response.type === 'error') {
                                PosnicPro.alert(response.data, response.message);
                            }
                        }, function (xhr) {
                            var response = jQuery.parseJSON(xhr.responseText);
                            PosnicPro.alert(response.type, response.message);
                        });
                    }
                    if (response.data.waring === 'warning') {
                        swal({
                            title: "Low Stock!",
                            text: "Your sales count for this month is very low!",
                            icon: "warning",
                            button: "Ok",
                        });
                    }
                    var askPrint = PosnicPro.askposnic && PosnicPro.askposnic.checkout && PosnicPro.askposnic.checkout.print === true;
                    if (PosnicPro.askposnic) PosnicPro.askposnic.checkout = null;
                    $('#ask_checkout_payment').remove();
                    if (PosnicPro.sales.saleProcess !== 'KOT' && (PosnicPro.sales.parkedMenu.printEnabled(response.data.print) || askPrint)) {
                        PosnicPro.sales.view.printSale(response.data.sales_id, 'sale');
                    }
                    if (isKotNewSale && PosnicPro.kotPrint) PosnicPro.kotPrint.afterSave(response.data.sales_id);
                    if (response.data.mail === true && $('#sales_new_customer_email').val() !== "") {
                        PosnicPro.sales.addSale.sendSalesReceipt(response.data.sales_id);
                    }
                    var path = '#/sales/' + response.data.sales_id;
                    $('.printSalesReceipt')
                        .attr('href', path + '/print')
                        .data('sale-id', response.data.sales_id);
                    $('#qr_view').modal('hide');
                    $('#Partial_amount').val('');

                    PosnicPro.sales.setDefaults();
                    if (!isKotNewSale) PosnicPro.sales.showSavedReceipt(response.data);
                    PosnicPro.sales.customerViewDisplay();
                    PosnicPro.stocklogs.viewLowStockDashboard();
                    PosnicPro.sales.recentMenu.recentSalesTabDetails();
                    $('#customer_current_balance').val(response.data.customer_balance);
                    PosnicPro.alert(response.type, response.message);
                    if (PosnicPro.sales.saleProcess === 'KOT' &&
                        !(PosnicPro.kotorder && PosnicPro.kotorder.editSaleId)) {
                        // Refresh KOT data to show updated table list
                        if (PosnicPro.kot && typeof PosnicPro.kot.refreshKOTData === 'function') {
                            PosnicPro.kot.refreshKOTData();
                        } else {
                            hasher.setHash('kot');
                        }
                    }
                } else {
                    if (PosnicPro.businessApproval && PosnicPro.businessApproval.failed({ responseJSON: response })) return;
                    // ✅ Re-enable on error response
                    $("#save_btn").prop('disabled', false);
                    $("#save_submit").removeClass('disabled');
                    PosnicPro.alert(response.type, response.message);
                }
            }, function (xhr) {
                savingButton.removeAttr('aria-busy');
                if (PosnicPro.businessApproval && PosnicPro.businessApproval.failed(xhr)) return;
                // ✅ Clear submission flag and re-enable button on error
                PosnicPro.sales.submissionInProgress = false;
                $("#save_btn").prop('disabled', false);
                $("#save_submit").removeClass('disabled');
                var response = xhr && xhr.responseJSON;
                if (!response && xhr && xhr.responseText) {
                    try { response = JSON.parse(xhr.responseText); } catch (error) { response = null; }
                }
                try {
                    if (PosnicPro.sales.submissionJournal().reject(savedSubmission, response)) {
                        PosnicPro.sales.resetOrderRequest();
                        if (PosnicPro.orderRecovery) PosnicPro.orderRecovery.refresh();
                    }
                } catch (error) { console.warn('Order rejection remains pending:', error.message); }
                // An interrupted posting can already have a saved bill. Keep the
                // server advice in the payment panel after the toast expires.
                if (xhr && xhr.status === 503 && response && typeof response.message === 'string' &&
                    response.message.trim() && savedSubmission && savedSubmission.id === PosnicPro.sales._orderRequestId) {
                    var actions = savingButton[0] && savingButton[0].closest('.cancel-save-hide-show');
                    if (actions && actions.isConnected) {
                        var warning = PosnicPro.sales._paymentWarning || document.createElement('div');
                        warning.className = 'sale-payment-warning';
                        warning.setAttribute('role', 'alert');
                        actions.before(warning);
                        warning.textContent = PosnicPro.i18n.say(response.message);
                        PosnicPro.sales._paymentWarning = warning;
                    }
                }
                // A dropped connection has no stock correction payload. Keep
                // the cart and retry identity intact instead of throwing here.
                if (response && response.data && response.data.state === 'catalogue_discount_changed') {
                    PosnicPro.sales.itemCache.clear();
                    PosnicPro.alert('warning', response.message || PosnicPro.i18n.t('lang_item_price_unavailable', 'Price preview unavailable. Check the price and tax before saving.'));
                    return;
                }
                var corrections = response && Array.isArray(response.data) ? response.data : [];
                $.each(corrections, function (key, val) {
                    if (!val || !val.item_id || val.item_quantity == null ||
                        !Number.isFinite(Number(val.item_quantity)) || Number(val.item_quantity) < 0) return;
                    let row = "touch_row_" + val.item_id;
                    $("#" + row + '').removeAttr("style");
                    $("#" + row + '').addClass('table-highlight-row');
                    let rowInput = "touchsale_item_qty" + val.item_id;
                    $("#" + rowInput + '').val(val.item_quantity);
                    setTimeout(function () {
                        $("#" + row + '').removeClass('table-highlight-row');
                    }, 500);
                });
            });
            });
        }
    },
    sendSms: function () {
        if (PosnicPro.sales.receiptSending) return;
        const form = $('#sms_form');
        const url = form.data('receipt-url');
        PosnicPro.sales.receiptSending = true;
        form.find(':submit').prop('disabled', true);
        function done() {
            PosnicPro.sales.receiptSending = false;
            form.find(':submit').prop('disabled', false);
        }
        PosnicPro.post({
            url: url || 'setting/salesSmsReceipt',
            data: JSON.stringify(PosnicPro.getFormData(form))
        }, function (response) {
            done();
            if (response.type === 'success') {
                $('#smsModal').modal('hide');
                if (!url) {
                    hasher.changed.active = false;
                    hasher.replaceHash('sales/new');
                    hasher.changed.active = true;
                }
            }
            PosnicPro.alert(response.type, response.message);
        }, function (xhr) {
            done();
            PosnicPro.alert('error', xhr.responseJSON?.message || 'Could not confirm SMS submission. Check before retrying.');
        });
    },
    sendWhatsAppReceipt: function () {
        if (PosnicPro.sales.receiptSending) return;
        
        // Get form data using jQuery val() directly
        const phoneNumber = $('#customer_sms_fullphone').val();
        if ($('#whatsapp_receipt_message_group').attr('aria-busy') === 'true') return PosnicPro.alert('warning', PosnicPro.i18n.t('lang_loading_3','Loading…'));
        const message = $('#customer_sms_message').val();
        
                
        // Validate phone number
        if (!phoneNumber) {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_valid_phone_number', 'Enter a valid phone number'));
            return;
        }
        
        if (!PosnicPro.sales.currentSaleId) {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_load_this_receipt_no_message_was', 'Could not load this receipt. No message was sent.'));
            return;
        }
        // Send WhatsApp message using WhatsApp service
        const params = {
            url: $('#sms_form').data('receipt-url') || 'whatsapp/sendMessage',
            data: {
                sale_id: PosnicPro.sales.currentSaleId || '',
                phone_number: phoneNumber.replace(/\D/g, '') // Remove non-digits
            }
        };
        
        // Send exactly the reviewed caption, even if the template changed in Settings.
        if (message && message.trim() !== '') {
            params.data.message = message;
        } else {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_please_select_a_template_or_enter_a_messag', 'Please select a template or enter a message'));
            return;
        }
        
        PosnicPro.sales.receiptSending = true;
        $('#sms_form :submit').prop('disabled', true);
        function finished() {
            PosnicPro.sales.receiptSending = false;
            $('#sms_form :submit').prop('disabled', false);
        }
        params.data = JSON.stringify(params.data);
        PosnicPro.post(params, function (response) {
            finished();
            if (response.type === 'success') {
                $('#smsModal').modal('hide');
                PosnicPro.alert(response.type, response.message);
                $('#sms_form').removeData('message-channel');
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            finished();
            var errorMessage = 'Could not confirm sending. Check message history before trying again.';
            var response = {};
            try { response = JSON.parse(xhr.responseText); } catch (e) { /* non-JSON network error */ }
            if (response.message) {
                errorMessage = response.message;
            }
            PosnicPro.alert('Error', errorMessage);
        });
    },
    sendSalesReceipt: function (sales_id) {

        var params = {
            url: 'sales/salesReceipt',
            data: JSON.stringify({
                email: $("#sales_new_customer_email").val(),
                name: $("#sales_new_customer_name").val(),
                id: sales_id
            })
        };
        PosnicPro.post(params, function (response) {
            if (response.type === 'error') {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    }
};
/*********** END - ADD NEW SALES ***********/
/*********** START - EDIT ,RETURN AND EXCHANGE ***********/
/*********** THIS FUNCTION HANDLE THE EDIT ,RETURN AND EXCHANGE SALES ORDER ***********/
PosnicPro.sales.editSale = {
    cartOrderSubmit: function (payment) {
        if (PosnicPro.sales.reviewChangedHold()) return false;
        var salesAction = (PosnicPro.sales.refundSaleAction === true) ? 'return' : 'edit';

        // Table mandatory when table options enabled (edit / exchange)
        var dineType = $('#sale_dine_type').val() || 'Dine-in';
        PosnicPro.sales.dineType = dineType;
        if (PosnicPro.local.get('table_options') === 'enable' &&
            salesAction !== 'return' &&
            dineType === 'Dine-in' &&
            // Do not enforce table selection when paying from KOT History
            !(PosnicPro.sales.kotPaymentMode === true && PosnicPro.sales.paymentOnlyMode === true)) {

            // if (!PosnicPro.sales.selectedTable || !PosnicPro.sales.selectedTable.id) {
            //     PosnicPro.alert('warning', PosnicPro.i18n.t('lang_please_select_a_table_before_saving_the_sa', 'Please select a table before saving the sale.'));
            //     return false;
            // }

            // Discount Note mandatory ONLY when there is any discount on edit sale
            var totalDiscountEdit = parseFloat($('#discount_sale_amount').text().replace(/,/g, ''));
            totalDiscountEdit = isNaN(totalDiscountEdit) ? 0 : totalDiscountEdit;

            var extraDiscountEdit = parseFloat($('#extraDisc').text());
            extraDiscountEdit = isNaN(extraDiscountEdit) ? 0 : extraDiscountEdit;

            var hasAnyDiscountEdit = (Math.abs(totalDiscountEdit) > 0 || Math.abs(extraDiscountEdit) > 0);

            // if (hasAnyDiscountEdit) {
            //     var discountNoteEdit = $.trim($('#discount_description').val() || '');
            //     if (discountNoteEdit === '') {
            //         PosnicPro.alert('error', PosnicPro.i18n.t('lang_please_enter_discount_note_before_saving_t', 'Please enter Discount Note before saving the sale.'));
            //         $('#discount_description').show().editable('show');
            //         setTimeout(function () {
            //             $('.editable-container:last textarea, .editable-container:last input').focus();
            //         }, 10);
            //         return false;
            //     } 
            // }
        }

        //salesAction = (PosnicPro.sales.salesExchange === true) ? 'exchange' : salesAction;
        // walk-in sales must not be refused: fill from the cached default
        // customer when nothing was chosen (see ensureCustomer)
        if (PosnicPro.sales.ensureCustomer) { PosnicPro.sales.ensureCustomer(); }
        var customer_name = $("#sales_new_customer_name").val();
        // Skip customer/item validation entirely in payment-only mode (items already loaded from DB)
        if (!PosnicPro.sales.paymentOnlyMode && ($('#sales_new_items_table tbody tr').find(':nth-child(8)').text() === '' || customer_name === '')) {
            if (customer_name === '') {
                PosnicPro.sales.setCustomerPopup(true);
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_customer_name', 'Enter a customer name.'));
                return false;
            }
        }

        if (salesAction === 'return') {
            PosnicPro.sales.returnSalesLineTable = $('#sales_new_items_table tbody tr:not(.sales_new_tablerow_content_area)').map(function () {
                let itemid = $(this).find(':nth-child(9)').text();
                var available_qty = parseInt($('#returndecreSales_' + itemid).text()) + parseInt($('#returnavailable_' + itemid).text());
                var total_item_quantity = $('#touchsale_item_return_qty' + itemid).val();

                var gst_tax_value = $('#addSalesGstTax_' + itemid).text();
                var branch_state = $("#setting_state").val();
                var supplier_state = $("#sales_new_customer_state").val();
                if (branch_state === supplier_state) {
                    var csgst_value = ((gst_tax_value / 2));
                } else {
                    var igst_value = (gst_tax_value);
                }


                return {
                    item_status: $('#salesOrderType_' + itemid).text(),
                    item_name: $('#addSalesLineItemName_' + itemid).data('originalName') || $('#addSalesLineItemName_' + itemid).text(),
                    ...(window.PosnicItemText ? window.PosnicItemText.snapshot($('#addSalesLineItemName_' + itemid).data('itemText')) : {}),
                    item_unit: $('#addSalesLineItemUnit_' + itemid).text(),
                    item_price: $('#addSalesLineItemSellingPrice_' + itemid).text(),
                    item_discount: $('#addSalesLineDiscountAmount_' + itemid).text(),
                    item_discount_percentage: $('#addSalesLineDiscountPercentage_' + itemid).text(),
                    item_quantity: total_item_quantity,
                    item_available_quantity: available_qty,
                    payment_mode: $('.payment_mode').val(),
                    item_id: $('#addSalesLineItemId_' + itemid).attr('data-product-id') || $('#addSalesLineItemId_' + itemid).text(),
                    line_id: $('#addSalesLineItemId_' + itemid).attr('data-line-id') || undefined,
                    total_amount: $('#addSalesLineTotal_' + itemid).text(),
                    barcode_id: $('#addSalesLineItemBarcodeId_' + itemid).text(),
                    company_price_total: $('#addSalesLineItemCompanyPrice_' + itemid).text(),
                    category_id: $('#saleCategoryId_' + itemid).text(),
                    category_name: $('#saleCategoryName_' + itemid).text(),
                    supplier_id: $('#saleSupplierId_' + itemid).text(),
                    supplier_name: $('#saleSupplierName_' + itemid).text(),
                    item_value: $('#touchsale_item_return_qty' + itemid).val(),
                    tax: $('#addSalesLineItemTax_' + itemid).text(),
                    tax_type: $('#addSalesLineItemTaxType_' + itemid).text(),
                    igst_tax: igst_value,
                    cgst_tax: csgst_value,
                    sgst_tax: csgst_value,
                    payment_description: $('#payment_description').val(),
                    sales_description: $('#sales_description').val(),
                    discount_description: $('#discount_description').val()
                };
            }).get();
            PosnicPro.sales.returnitemSalesLineTable = $('#sales_return_items_table tbody tr:not(.sales_new_tablerow_content_area)').map(function () {
                let itemid = $(this).find(':nth-child(11)').text();
                var gst_tax_value = $('#returnSalesGstTax_' + itemid).text();
                var branch_state = $("#setting_state").val();
                var supplier_state = $("#sales_new_customer_state").val();
                if (branch_state === supplier_state) {
                    var csgst_value = ((gst_tax_value / 2));
                } else {
                    var igst_value = (gst_tax_value);
                }
                return {
                    item_status: $('#returnsalesOrderType_' + itemid).text(),
                    item_name: $('#returnSalesLineItemName_' + itemid).text(),
                    item_unit: $('#returnSalesLineItemUnit_' + itemid).text(),
                    item_price: $('#addSalesLineItemSellingPrice_' + itemid).text(),
                    item_discount: $('#returnSalesLineDiscountAmount_' + itemid).text(),
                    item_discount_percentage: $('#returnSalesLineItemDiscount_' + itemid).text(),
                    item_quantity: $('#returnSalesLineItemQty_' + itemid).text(),
                    item_id: $('#returnSalesLineItemId_' + itemid).attr('data-product-id') || $('#returnSalesLineItemId_' + itemid).text(),
                    line_id: $('#returnSalesLineItemId_' + itemid).attr('data-line-id') || undefined,
                    total_amount: $('#returnSalesLineTotal_' + itemid).text(),
                    barcode_id: $('#returnSalesLineItemBarcodeId_' + itemid).text(),
                    company_price_total: $('#returnSalesLineItemCompanyPrice_' + itemid).text(),
                    payment_mode: $('.payment_mode').val(),
                    category_id: $('#saleCategoryId_' + itemid).text(),
                    category_name: $('#saleCategoryName_' + itemid).text(),
                    supplier_id: $('#saleSupplierId_' + itemid).text(),
                    supplier_name: $('#saleSupplierName_' + itemid).text(),
                    tax: $('#returnSalesLineItemTax_' + itemid).text(),
                    tax_type: $('#returnSalesLineItemTaxType_' + itemid).text(),
                    igst_tax: igst_value,
                    cgst_tax: csgst_value,
                    sgst_tax: csgst_value,
                    payment_description: $('#payment_description').val(),
                    sales_description: $('#sales_description').val()
                };
            }).get();
            var process_status = PosnicPro.sales.returnSalesLineTable.length ? 'PartialReturn' : 'FullReturn';
            var SalesDocumentId = 0;
            SalesDocumentId = PosnicPro.sales.editSaleId;
            SalesDocumentId = (salesAction === 'return') ? PosnicPro.sales.refundSaleId : SalesDocumentId;
            SalesDocumentId = (PosnicPro.sales.salesExchange === true) ? PosnicPro.sales.refundSaleId : SalesDocumentId;
            var data = {
                expected_return_count: PosnicPro.sales.EditRecentSaleParams.expected_return_count,
                sale_process: process_status,
                return_register_id: PosnicPro.sales.saleRegisterId(),
                date: PosnicPro.sales.checkoutDate(),
                sales_id: SalesDocumentId,
                alternative_id: PosnicPro.sales.salesId,
                addInventory: false,
                items: PosnicPro.sales.returnSalesLineTable,
                items_return: PosnicPro.sales.returnitemSalesLineTable,
                tax: String($("#tax").text() || '').replace(/,/g, ''),
                discount: String($("#discount_sale_amount").text() || '').replace(/,/g, ''),
                payment_pending: PosnicPro.sales.EditRecentSaleParams.payment_pending,
                partial_check: PosnicPro.sales.EditRecentSaleParams.partial_check,
                extra_discount: parseFloat($('#extraDisc').text()),
                extra_discount_type: !$('#percentIcon').hasClass('d-none') ? "percent" : "price",
                round_off_check: PosnicPro.sales.extraDiscount.sales_round_off !== 0 ? true : false,
                dine_type: dineType
            };
            $('#return_amount_check').modal('hide');
            // Carry the manager-approval token (if a refund needed one) so the
            // server can verify it. Single-use: cleared once sent.
            data.approval_token = PosnicPro._refundApprovalToken || undefined;
            PosnicPro._refundApprovalToken = null;
            var paramsReturn = {
                method: 'POST',
                url: 'sales/returnSales',
                data: JSON.stringify(data)
            };
            PosnicPro.request(paramsReturn, function (response) {
                if (response.type === 'success') {
                    // A return puts stock back; cached items are stale.
                    PosnicPro.sales.itemCache.clear();
                    PosnicPro.alert(response.type, response.message);
                    history.back();
                } else {
                    PosnicPro.alert(response.type, response.message);
                }
            }, function (xhr) {
                var response = jQuery.parseJSON(xhr.responseText);
                PosnicPro.alert(response.type, response.message);
            });
        } else {
            var loader = $(".loader-sales-balance");
            $("<div class='loadingSpinner'></div>").appendTo(loader);

            PosnicPro.sales.addSalesLineTable = $('#sales_new_items_table tbody tr').map(function () {
                let itemid = $(this).find(':nth-child(9)').text();

                // Use the saved order note; never borrow catalogue copy.
                var noteText = $('#addSalesLineItemNote_' + itemid).text() || '';
                var descriptionFromCache = '';
                var cachedItem = PosnicPro.sales.SaleTableLineItems[itemid];
                if (cachedItem && typeof (cachedItem.item_description) !== 'undefined' && cachedItem.item_description !== null) {
                    descriptionFromCache = cachedItem.item_description;
                }
                var finalItemDescription = $.trim(noteText) !== '' ? noteText : descriptionFromCache;

                return {
                    sale_inline_item_price: $('#saleInlineItemPrice_' + itemid).text(),
                    sale_inline_discount_pervalue: $("#saleInlineDiscountPer_" + itemid).text(),
                    sale_inline_discount_value: $("#saleInlineDiscount_" + itemid).text(),
                    item_status: $('#salesOrderType_' + itemid).text(),
                    item_name: $('#addSalesLineItemName_' + itemid).data('originalName') || $('#addSalesLineItemName_' + itemid).text(),
                    ...(window.PosnicItemText ? window.PosnicItemText.snapshot($('#addSalesLineItemName_' + itemid).data('itemText')) : {}),
                    item_unit: $('#addSalesLineItemUnit_' + itemid).text(),
                    item_price: $('#addSalesLineItemPrice_' + itemid).text(),
                    item_discount: $('#addSalesLineDiscountAmount_' + itemid).text(),
                    item_discount_percentage: $('#addSalesLineDiscountPercentage_' + itemid).text(),
                    item_quantity: $('#touchsale_item_qty' + itemid).val(),
                    item_id: $('#addSalesLineItemId_' + itemid).attr('data-product-id') || $('#addSalesLineItemId_' + itemid).text(),
                    line_id: $('#addSalesLineItemId_' + itemid).attr('data-line-id') || undefined,
                    total_amount: $('#addSalesLineTotal_' + itemid).text(),
                    barcode_id: $('#addSalesLineItemBarcodeId_' + itemid).text(),
                    company_price_total: $('#addSalesLineItemCompanyPrice_' + itemid).text(),
                    category_id: $('#saleCategoryId_' + itemid).text(),
                    category_name: $('#saleCategoryName_' + itemid).text(),
                    supplier_id: $('#saleSupplierId_' + itemid).text(),
                    supplier_name: $('#saleSupplierName_' + itemid).text(),
                    gst: $('#addSalesGstTax_' + itemid).text(),
                    old_item_quantity: parseFloat($('#returnItemChangeQuantityValue_' + itemid).text()) || 0,
                    track_inventory: $('#trackInventory_' + itemid).text(),
                    negative_stock: $('#negativeStock_' + itemid).text(),
                    item_price_total: $('#addSalesLineItemSellingPrice_' + itemid).text(),
                    item_description: finalItemDescription,
                    modifiers: PosnicPro.sales._lineModifiers[itemid] || undefined
                };
            }).get();

            var editSalesCompanyPrice = 0;
            var editSalesSubTotal = 0;
            for (var i = 0; i < PosnicPro.sales.addSalesLineTable.length; i++) {
                editSalesCompanyPrice += parseInt(PosnicPro.sales.addSalesLineTable[i].company_price_total);
                editSalesSubTotal += parseInt(PosnicPro.sales.addSalesLineTable[i].total_amount);
            }

            var SalesDocumentId = 0;
            SalesDocumentId = PosnicPro.sales.editSaleId;
            SalesDocumentId = (salesAction === 'return') ? PosnicPro.sales.refundSaleId : SalesDocumentId;
            SalesDocumentId = (PosnicPro.sales.salesExchange === true) ? PosnicPro.sales.refundSaleId : SalesDocumentId;

            // Default behaviour: convert Hold -> Add, otherwise keep as Edit
            // Protocol values must not depend on the cashier's display language.
            var sale_process = (PosnicPro.sales.EditRecentSaleParams.sale_process === 'Hold') ? 'Add' : 'Edit';

            // KOT History payment-only flow: when paying a KOT order from KOT History,
            // promote it to a normal completed sale by setting sale_process to 'Add'.
            // This ensures the backend updates payment_status (Paid / Unpaid) based
            // on the unpaid flag, without impacting other payment flows.
            if (PosnicPro.sales.kotPaymentMode === true &&
                PosnicPro.sales.paymentOnlyMode === true &&
                PosnicPro.sales.EditRecentSaleParams.sale_process === 'KOT') {
                sale_process = 'Add';
            }

            var register_id = PosnicPro.sales.saleRegisterId();

            let payment_mode_val;
            let payments = PosnicPro.sales.getPaymentObject();
            const multi_payment = PosnicPro.sales.EditRecentSaleParams.multi_payment || {};
            let modes = Object.keys(payments).join(', ');
            if (PosnicPro.local.get('enable_multi_payment') === 'enable' || Object.keys(multi_payment).length !== 0) {
                payment_mode_val = modes;
            } else if ($('.payment_mode').val() === '') {
                payment_mode_val = 'Cash';
            } else {
                payment_mode_val = $('.payment_mode').val();
            }

            // A single-method tender has radios but no split amount inputs.
            // Persist the actual payment, since merchandise excludes the saved tip.
            if (PosnicPro.sales.EditRecentSaleParams.recorded_bill?.collectedTip &&
                !Object.keys(payments).length && $('#unpaid_payment_toggle').is(':checked') &&
                !$('#wallet_balance').is(':checked') && !$('.payment-amount-input').length) {
                const method = $('#payment_id .payment_mode:checked').attr('id');
                const amount = PosnicPro.sales.payableCap();
                if (method && amount > 0) {
                    payment_mode_val = method;
                    payments = { [method]: amount };
                }
            }

            var isKotPaymentOnlyFlow = (PosnicPro.sales.kotPaymentMode === true &&
                PosnicPro.sales.paymentOnlyMode === true &&
                PosnicPro.sales.EditRecentSaleParams &&
                PosnicPro.sales.EditRecentSaleParams.sale_process === 'KOT');

            var isKotOrderEditFlow = (PosnicPro.sales.saleProcess === 'KOT' &&
                PosnicPro.kotorder && PosnicPro.kotorder.editSaleId);

            // In the dedicated KOT order edit flow (kotsales/{id}/edit), keep the
            // sale_process as "KOT" so that updates continue to appear only in
            // KOT History. The payment-only Proceed flow (from KOT History) is
            // still responsible for promoting the order to a normal sale by
            // setting sale_process to "Add" above.
            if (isKotOrderEditFlow) {
                sale_process = 'KOT';
            }

            var isKotEditFlow = (isKotPaymentOnlyFlow || isKotOrderEditFlow);

            // Flag to track KOT sales that have been proceeded to sales history
            // This will be used to hide edit actions for these sales
            var wasKotProceeded = false;
            if (isKotPaymentOnlyFlow) {
                wasKotProceeded = true;
            }

            var editTableNumber = '';
            var editPersonCount = '';
            var editDineType = '';
            if (isKotEditFlow) {
                if (isKotOrderEditFlow) {
                    editTableNumber = PosnicPro.kotorder.kotTableNumber || '';
                    editPersonCount = PosnicPro.kotorder.kotPersonCount || '';
                    editDineType = (PosnicPro.kotorder && PosnicPro.kotorder.kotOrderType)
                        ? PosnicPro.kotorder.kotOrderType
                        : dineType;
                } else if (isKotPaymentOnlyFlow) {
                    if (PosnicPro.sales.selectedTable && PosnicPro.sales.selectedTable.tableNumber) {
                        editTableNumber = PosnicPro.sales.selectedTable.tableNumber;
                    } else if (PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.table_number != null) {
                        editTableNumber = PosnicPro.sales.EditRecentSaleParams.table_number;
                    }
                    if (PosnicPro.sales.selectedPerson) {
                        editPersonCount = PosnicPro.sales.selectedPerson;
                    } else if (PosnicPro.sales.EditRecentSaleParams && PosnicPro.sales.EditRecentSaleParams.person_count != null) {
                        editPersonCount = PosnicPro.sales.EditRecentSaleParams.person_count;
                    } else if (PosnicPro.kotorder && PosnicPro.kotorder.kotPersonCount) {
                        editPersonCount = PosnicPro.kotorder.kotPersonCount;
                    }
                    editDineType = dineType;
                }
            }

            // Prepare denomination data for edit
            let denominationDataEdit = [];
            if (PosnicPro.sales.denominationCounts) {
                for (let denom in PosnicPro.sales.denominationCounts) {
                    let count = PosnicPro.sales.denominationCounts[denom] || 0;
                    if (count > 0) {
                        denominationDataEdit.push({
                            cash: denom.toString(),
                            value: count.toString(),
                            amount: (parseFloat(denom) * count).toString()
                        });
                    }
                }
            }
            
            var dataEdit = {
                // The revision belongs to the order opened by this cashier, never a
                // value refreshed by the payment dialog or an approval retry.
                expected_hold_revision: PosnicPro.sales.EditRecentSaleParams.sale_process === 'Hold'
                    ? PosnicPro.sales.EditRecentSaleParams.recorded_bill?.updated_date : undefined,
                salesperson_code: PosnicPro.sales.seller?.value(),
                sale_process: sale_process,
                date: PosnicPro.sales.checkoutDate(),
                sales_sub_total: editSalesSubTotal,
                sales_total: $("#grand_total").val(),
                customer_id: $('#sales_new_customer_id').val(),
                customer_name: ($('#sales_new_customer_name').val() === '') ? 'Anonymous' : $('#sales_new_customer_name').val(),
                create_customer_on_save: !$('#sales_new_customer_id').val() && !!$.trim($('#sales_new_customer_name').val()),
                customer_address: $('#sales_new_customer_address').val(),
                sales_id: SalesDocumentId,
                customer_phone: $('#sales_new_customer_phone').val(),
                customer_email: $('#sales_new_customer_email').val(),
                customer_state: $('#sales_new_customer_state').val(),
                    place_of_supply: $('#sales_place_of_supply').val(),
                customer_country: $('#sales_new_customer_country').val(),
                customer_gst_type: $('#sales_new_customer_gst_type').val(),
                customer_gst_number: $('#sales_new_customer_gst_number').val(),
                payment_mode: payment_mode_val,
                payment_description: $('#payment_description').val(),
                tax: parseFloat(String($("#tax").text() || '').replace(/,/g, '')),
                discount: String($("#discount_sale_amount").text() || '').replace(/,/g, ''),
                addInventory: false,
                items: PosnicPro.sales.addSalesLineTable,
                sales_total_company_price: editSalesCompanyPrice,
                sales_description: $('#sales_description').val(),
                discount_description: $('#discount_description').val(),
                unpaid: $('#unpaid_payment_toggle').is(':checked') ? 'false' : 'true',
                alternative_id: PosnicPro.sales.salesId,
                register_id: register_id,
                partial_balance: $('#Partial_amount').val(),
                customer_current_balance: $('#customer_current_balance').val(),
                partial_check: $("#sales_new_customer_partial_balance").val(),
                wallet_check: ($('#wallet_balance').is(":checked")) ? 'true' : 'false',
                extra_discount: parseFloat($('#extraDisc').text()),
                extra_discount_type: !$('#percentIcon').hasClass('d-none') ? "percent" : "price",
                charges: PosnicPro.sales.charges || [],
                multi_payment: payments,
                enable_multi_payment: PosnicPro.local.get('enable_multi_payment'),
                table_number: editTableNumber,
                person_count: editPersonCount,
                dine_type: editDineType,
                was_kot_proceeded: wasKotProceeded,
                denomination_values: denominationDataEdit
            };

            var paramsEdit = {
                method: 'PUT',
                url: 'sales/' + SalesDocumentId,
                data: JSON.stringify(dataEdit)
            };

            PosnicPro.sales._editDiscountRetried = false;
            var completingParkedSale = PosnicPro.sales.EditRecentSaleParams.sale_process === 'Hold' && !isKotEditFlow;
            if (completingParkedSale) paramsEdit.quietStatuses = [409];
            var submitEditSale = function () {
            PosnicPro.request(paramsEdit, function (response) {
                if (response.type === 'success') {
                    if (isKotPaymentOnlyFlow || completingParkedSale) PosnicPro.sales.openPaidDrawer(response.data);
                    // An edit moves stock; cached items are stale.
                    PosnicPro.sales.itemCache.clear();
                    // Normalise sale id for both legacy (string) and new (object) responses
                    var saleId = null;
                    if (response && typeof response.data !== 'undefined' && response.data !== null) {
                        if (typeof response.data === 'object') {
                            saleId = response.data.sales_id || response.data.sale_id || response.data.id || null;
                        } else {
                            saleId = String(response.data);
                        }
                    }
                    if (!saleId) {
                        saleId = String(SalesDocumentId || '');
                    }

                    $('#extraDisc').text(0);
                    $('#extraDisc').editable('setValue', 0);
                    /*
                     * ONE announcement per sale. The done card is the
                     * confirmation when it shows; a toast on top of it said
                     * the same thing twice and, on a phone, sat exactly over
                     * the card's close button (owner: "sometime it might
                     * block some action like close from mobile"). Errors
                     * still toast - the card never shows for those.
                     */
                    if (!(response.type === 'success' && PosnicPro.local.get('balance_view') !== 'false')) {
                        PosnicPro.alert(response.type, response.message);
                    }
                    PosnicPro.sales.recentMenu.recentSalesTabDetails();
                    PosnicPro.sales.salesId = '';
                    $('.changeSalesBtnText').html('<lang class="lang_updatebtn_title">Update</lang>');

    
                    // Cache proceeded KOT sale ids locally so Sales History can
                    // always hide Edit for those finalized KOT orders, even if
                    // the backend does not yet return was_kot_proceeded.
                    if (wasKotProceeded === true) {
                        try {
                            var existingKotIds = [];
                            var storedKotIds = PosnicPro.local.get('kot_proceeded_ids');
                            if (storedKotIds) {
                                existingKotIds = JSON.parse(storedKotIds);
                            }

                            // Prefer the id returned from backend; fall back to
                            // SalesDocumentId if needed.
                            var finalKotId = saleId;
                            if (existingKotIds.indexOf(finalKotId) === -1) {
                                existingKotIds.push(finalKotId);
                                PosnicPro.local.set('kot_proceeded_ids', JSON.stringify(existingKotIds));
                            }
                        } catch (e) {
                            // ignore cache errors; never block payment flow
                        }
                    }

                    if ($('.payment_mode').val() === 'Qrpay') {
                        var paramsQr = {
                            url: 'sales/qrSalePayementUpdate',
                            data: {
                                paymentid: payment.id,
                                salesid: saleId
                            }
                        };

                        PosnicPro.get(paramsQr, function (response) {
                            if (response.type === 'error') {
                                PosnicPro.alert(response.data, response.message);
                            }
                        }, function (xhr) {
                            var response = jQuery.parseJSON(xhr.responseText);
                            PosnicPro.alert(response.type, response.message);
                        });
                    }

                    /* For updating dashboard Today sales report details*/
                    if (salesAction !== 'edit') {
                    }

                    //                if (PosnicPro.local.get('balance_view') !== 'false') {
                    //                    $('.salesBalanceAmount,#newsalespage').show();
                    //                    $('#sales_save_button,#tenderpage').hide();
                    //                } else {
                    //                    hasher.setHash('sales');
                    //                    $('.salesBalanceAmount').hide();
                    //                    $('#sales_save_button').show();
                    //                }
                    $('.printSalesReceipt')
                        .attr('href', saleId + '/print')
                        .data('sale-id', saleId);
                    // Auto-print on KOT settlement when printall setting is enabled
                    if (isKotOrderEditFlow && PosnicPro.kotPrint) PosnicPro.kotPrint.afterSave(saleId);
                    if ((isKotPaymentOnlyFlow || completingParkedSale) &&
                        response &&
                        typeof response.data === 'object' &&
                        PosnicPro.sales.parkedMenu.printEnabled(response.data.print) &&
                        saleId) {
                        PosnicPro.sales.view.printSale(saleId, 'sale');
                    }
                    if (PosnicPro.sales.recentSaleAction === true) {
                        hasher.setHash('sales/new');
                    }

                    // KOT payment-only flow: after a successful Update from the
                    // tender screen, reuse the existing tender-close handler so that
                    // control returns to KOT page instead of staying on the /sales
                    // route. Other payment screens remain unchanged.
                    if (PosnicPro.sales.kotPaymentMode === true &&
                        PosnicPro.sales.paymentOnlyMode === true) {
                        if (typeof hasher !== 'undefined') {
                            hasher.setHash('kot');
                        } else {
                            window.location.hash = '#/kot';
                        }
                        // Refresh both left and right panels after redirect
                        setTimeout(function () {
                            if (PosnicPro.kot && typeof PosnicPro.kot.refreshKOTData === 'function') {
                                PosnicPro.kot.refreshKOTData();
                            }
                        }, 500);
                    } else {
                        // Dedicated KOT order edit flow (kotsales/{id}/edit): once the
                        // order is updated successfully, navigate back to the KOT
                        // History list instead of leaving the user on the KOT edit
                        // screen.
                        var returnToKot = (PosnicPro.sales &&
                            PosnicPro.sales.saleProcess === 'KOT' &&
                            PosnicPro.kotorder && PosnicPro.kotorder.editSaleId &&
                            PosnicPro.sales.paymentOnlyMode !== true);

                        if (returnToKot) {
                            // Refresh KOT data to show updated table list and details
                            if (PosnicPro.kot && typeof PosnicPro.kot.refreshKOTData === 'function') {
                                PosnicPro.kot.refreshKOTData();
                            } else {
                                if (typeof hasher !== 'undefined') {
                                    hasher.setHash('kot');
                                } else {
                                    window.location.hash = '#/kot';
                                }
                            }
                        } else if (!PosnicPro.sales.paymentOnlyMode && salesAction === 'edit') {
                            // Normal Edit Sale (opened from Sales History): once payment is
                            // updated successfully, return the user to the Sales History
                            // list instead of leaving them on the tender screen.
                            if (typeof hasher !== 'undefined') {
                                hasher.setHash('sales');
                            } else {
                                window.location.hash = '#/sales';
                            }
                        }
                    }

                    $('#qr_view').modal('hide');
                    db.customerDisplay.where('clear').equals('yes').delete();
                    loader.find(".loadingSpinner:first").remove();
                } else {
                    PosnicPro.alert(response.type, response.message);
                    loader.find(".loadingSpinner:first").remove();
                }
            }, function (xhr) {
                var response = jQuery.parseJSON(xhr.responseText);

                // A discount added while editing needs a manager: prompt for the
                // PIN/card, attach the token, and resubmit once.
                if (xhr.status === 403 && response
                        && /discount needs manager approval/i.test(response.message || '')
                        && !PosnicPro.sales._editDiscountRetried) {
                    PosnicPro.sales._editDiscountRetried = true;
                    loader.find(".loadingSpinner:first").remove();
                    PosnicPro.requireManagerApproval('discount_apply',
                        { checkout: JSON.parse(paramsEdit.data), force: true,
                          prompt: PosnicPro.i18n.t('lang_apply_discount', 'Apply discount') + ' · ' +
                              PosnicPro.i18n.t('lang_needs_manager_approval', 'Needs manager approval') },
                        function (approval) {
                            try {
                                var d = JSON.parse(paramsEdit.data);
                                d.approval_token = approval && approval.approval_token;
                                paramsEdit.data = JSON.stringify(d);
                            } catch (e) { /* resubmit unchanged; server decides */ }
                            submitEditSale();
                        }, function () {
                            PosnicPro.sales._editDiscountRetried = false;
                            PosnicPro.sales.submissionInProgress = false;
                            $('#save_btn').prop('disabled', false).trigger('focus');
                            $('#save_submit').removeClass('disabled');
                        });
                    return;
                }
                const changed = xhr.status === 409 && response.data?.code === 'hold_changed' &&
                    savedBill === PosnicPro.sales.EditRecentSaleParams && savedBill.sale_process === 'Hold';
                if (!changed) PosnicPro.alert(response.type, response.message);

                // Reset payment-only flags and close tender appropriately on error
                if (PosnicPro.sales.paymentOnlyMode === true) {
                    $('.infobar-settings-sidebar-overlay').css({ 'background': 'transparent', 'position': 'initial' });
                    $('#infobar-settings-sidebar-tender-details').removeClass('sidebarview');
                    PosnicPro.sales.paymentOnlyMode = false;
                    PosnicPro.sales.originalSaleData = null;
                } else {
                    $(".infobar-settings-sidebar-overlay").css({ "background": "rgba(0,0,0,0.4)", "position": "fixed" });
                    $("#infobar-settings-sidebar-tender-details").removeClass("sidebarview");
                }
                loader.find(".loadingSpinner:first").remove();
                if (changed) {
                    savedBill.changedHold = {
                        id: SalesDocumentId,
                        stillParked: response.data.stillParked === true,
                        currencyChanged: response.data.currencyChanged === true,
                        parkedCurrency: response.data.parkedCurrency,
                        parkedDigits: response.data.parkedDigits,
                        outletCurrency: response.data.outletCurrency,
                        outletDigits: response.data.outletDigits,
                        amountChanged: response.data.amountChanged === true,
                        previousMinor: response.data.previousMinor,
                        currentMinor: response.data.currentMinor,
                        digits: response.data.digits
                    };
                    PosnicPro.sales.reviewChangedHold();
                }
            });
            };
            var savedBill = PosnicPro.sales.EditRecentSaleParams;
            if ((savedBill.captain_payment_plan || savedBill.paid_bill_corrected) && savedBill.payment_status === 'Paid') {
                if (!window.PosnicPaymentCorrection) {
                    PosnicPro.alert('error', PosnicPro.i18n.t('lang_reload_this_page_to_review_the_paid_bill_c', 'Reload this page to review the paid bill correction.'));
                    return false;
                }
                loader.find(".loadingSpinner:first").remove();
                PosnicPaymentCorrection.reviewBillEdit(savedBill, dataEdit, function (correction) {
                    var signature = JSON.stringify(dataEdit);
                    var previous = PosnicPro.sales._paidBillEditRetry;
                    if (previous && previous.sale === SalesDocumentId && previous.signature === signature) correction = previous.correction;
                    else PosnicPro.sales._paidBillEditRetry = {sale:SalesDocumentId,signature:signature,correction:correction};
                    dataEdit.paid_bill_correction = correction;
                    paramsEdit.data = JSON.stringify(dataEdit);
                    submitEditSale();
                });
            } else submitEditSale();
            return false;
        }
    }
};
/*********** END - EDIT ,RETURN AND EXCHANGE ***********/


PosnicPro.sales.holdSale = {
    /*Hold Sales Order*/

    holdOrderSubmit: function () {
        // walk-in sales must not be refused: fill from the cached default
        // customer when nothing was chosen (see ensureCustomer)
        if (PosnicPro.sales.ensureCustomer) { PosnicPro.sales.ensureCustomer(); }
        var customer_name = $("#sales_new_customer_name").val();
        if ($('#sales_new_items_table tbody tr').find(':nth-child(8)').text() === '' || customer_name === '') {

            if (customer_name === '') {
                $('.toggle-customer-user').css({ display: 'block' });
                PosnicPro.sales.setCustomerPopup(true);
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_enter_a_customer_name', 'Enter a customer name.'));
                return false;
            }
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_add_at_least_one_item', 'Add at least one item.'));
            $('#sales_new_item_name').focus();
            return false;
        } else {
            PosnicPro.sales.addSalesLineTable = $('#sales_new_items_table tbody tr').map(function () {
                let itemid = $(this).find(':nth-child(9)').text();
                return {
                    return: false,
                    item_status: 'Hold',
                    item_name: $('#addSalesLineItemName_' + itemid).data('originalName') || $('#addSalesLineItemName_' + itemid).text(),
                    ...(window.PosnicItemText ? window.PosnicItemText.snapshot($('#addSalesLineItemName_' + itemid).data('itemText')) : {}),
                    item_price: $('#addSalesLineItemPrice_' + itemid).text(),
                    item_discount: $('#addSalesLineDiscountAmount_' + itemid).text(),
                    item_discount_percentage: $('#addSalesLineDiscountPercentage_' + itemid).text(),
                    item_quantity: $('#touchsale_item_qty' + itemid).val(),
                    item_available_quantity: $('#addSalesLineavailableQty_' + itemid).text(),
                    item_id: $('#addSalesLineItemId_' + itemid).attr('data-product-id') || $('#addSalesLineItemId_' + itemid).text(),
                    line_id: $('#addSalesLineItemId_' + itemid).attr('data-line-id') || undefined,
                    total_amount: $('#addSalesLineTotal_' + itemid).text(),
                    barcode_id: $('#addSalesLineItemBarcodeId_' + itemid).text(),
                    company_price_total: $('#addSalesLineItemCompanyPrice_' + itemid).text(),
                    category_id: $('#saleCategoryId_' + itemid).text(),
                    category_name: $('#saleCategoryName_' + itemid).text(),
                    supplier_id: $('#saleSupplierId_' + itemid).text(),
                    supplier_name: $('#saleSupplierName_' + itemid).text(),
                    gst: $('#addSalesGstTax_' + itemid).text(),
                    track_inventory: $('#trackInventory_' + itemid).text(),
                    negative_stock: $('#negativeStock_' + itemid).text(),
                    item_price_total: $('#addSalesLineItemSellingPrice_' + itemid).text()
                };
            }).get();
            var TotalCompanyPrice = 0;
            for (var i = 0; i < PosnicPro.sales.addSalesLineTable.length; i++) {
                TotalCompanyPrice += parseInt(PosnicPro.sales.addSalesLineTable[i].company_price_total);
            }
            var partial_check_value = $("#sales_new_customer_partial_balance").val();
            var partial_check = (partial_check_value === 'Partial') ? 'true' : 'false';
            let payments = PosnicPro.sales.getPaymentObject();
            
            // Debug logging for partial payment (EDIT)
            console.log('=== FRONTEND EDIT PARTIAL PAYMENT DEBUG ===');
            console.log('partial_check_value:', partial_check_value);
            console.log('partial_check:', partial_check);
            console.log('partial_balance:', $('#Partial_amount').val());
            console.log('sales_total:', $("#grand_total").val());
            console.log('multi_payment:', payments);
            
            var SalesDocumentId = PosnicPro.sales.editSaleId;
            let register_id = PosnicPro.sales.saleRegisterId();
            var data = {
                salesperson_code: PosnicPro.sales.seller?.value(),
                items: PosnicPro.sales.addSalesLineTable,
                sales_total: $("#grand_total").val(),
                sales_sub_total: String($('#sales_new_subtotal').text() || '').replace(/,/g, ''),
                customer_id: $('#sales_new_customer_id').val(),
                customer_name: $('#sales_new_customer_name').val(),
                    create_customer_on_save: !$('#sales_new_customer_id').val() && !!$.trim($('#sales_new_customer_name').val()),
                customer_address: $('#sales_new_customer_address').val(),
                customer_phone: $('#sales_new_customer_phone').val(),
                customer_email: $('#sales_new_customer_email').val(),
                customer_state: $('#sales_new_customer_state').val(),
                    place_of_supply: $('#sales_place_of_supply').val(),
                customer_country: $('#sales_new_customer_country').val(),
                customer_gst_type: $('#sales_new_customer_gst_type').val(),
                customer_gst_number: $('#sales_new_customer_gst_number').val(),
                sales_total_company_price: TotalCompanyPrice,
                date: PosnicPro.sales.checkoutDate(),
                tax: parseFloat(String($("#tax").text() || '').replace(/,/g, '')),
                discount: String($("#discount_sale_amount").text() || '').replace(/,/g, ''),
                payment_mode: '',
                payment_description: $('#payment_description').val(),
                partial_check: partial_check,
                partial_balance: $('#Partial_amount').val(),
                customer_current_balance: $('#customer_current_balance').val(),
                wallet_check: ($('#wallet_balance').is(":checked")) ? 'true' : 'false',
                sales_description: $('#sales_description').val(),
                discount_description: $('#discount_description').val(),
                sales_id: SalesDocumentId,
                alternative_id: PosnicPro.sales.salesId,
                register_id: register_id,
                extra_discount_type: !$('#percentIcon').hasClass('d-none') ? "percent" : "price",
                charges: PosnicPro.sales.charges || [],
                // table_id: (PosnicPro.sales.selectedTable) ? PosnicPro.sales.selectedTable.id : '',
                // table_number: (PosnicPro.sales.selectedTable) ? PosnicPro.sales.selectedTable.tableNumber : ''
            };
            var method = "POST";
            if (SalesDocumentId !== '') {
                method = 'PUT';
            }
            var params = {
                method: method,
                url: 'sales/hold',
                data: JSON.stringify(data)
            };
            PosnicPro.request(params, function (response) {
                if (response.type === 'success') {
                    PosnicPro.sales.setDefaults();
                    // The visible tab reflects the park IMMEDIATELY (owner ask) -
                    // the dispatcher refreshes whichever pane is showing.
                    PosnicPro.sales.recentMenu.recentSalesTabDetails();
                }
                PosnicPro.alert(response.type, response.message);
            }, function (xhr) {
                var response = jQuery.parseJSON(xhr.responseText);
                PosnicPro.alert(response.type, response.message);
            });
            return false;
        }
    }
};
/*********** START ADD SALES LINE ITEMS QUANTITY INCREASE & QUANTITY FUNCTION ***********/
PosnicPro.sales.quantity = {
    returnStepper: function (id, quantity) {
        return '<div class="input-group">' +
            '<button type="button" class="input-group-prepend btn btn-secondary-rgba button_qty_check" ' +
            'aria-label="Decrease quantity" data-t-aria-label="lang_decrease_quantity" aria-describedby="addSalesLineItemName_' + id + '" ' +
            'data-line="' + id + '" onclick="PosnicPro.sales.quantity.qtyreturnDecrease(this.dataset.line,0);">' +
            '<i aria-hidden="true" class="feather icon-minus"></i></button>' +
            '<input type="text" class="form-control cart-qty font_size14" style="text-align:center;background-color:#fff;" minlength="1" maxlength="7" size="3" min="0" max="10000" inputmode="decimal" name="addSalesLineItemQty" id="touchsale_item_return_qty' + id + '" value=' + quantity + ' onfocusout="PosnicPro.sales.quantity.returntextOnChange(\'' + id + '\');"  oninput="this.value = PosnicPro.minmax(this.value, 0, 100000)" onkeypress="PosnicPro.validate(event)" autocomplete="off">' +
            '<button type="button" class="input-group-append btn btn-success-rgba button_qty_check" ' +
            'aria-label="Increase quantity" data-t-aria-label="lang_increase_quantity" aria-describedby="addSalesLineItemName_' + id + '" ' +
            'data-line="' + id + '" onclick="PosnicPro.sales.quantity.qtyreturnDecrease(this.dataset.line,1);">' +
            '<i aria-hidden="true" class="feather icon-plus"></i></button>' +
            '</div>';
    },
    /*
     * How much one press of + or - is worth, and how finely to keep it.
     *
     * A counted item steps by one, which is what a button beside a quantity
     * means. An item sold by weight steps by 100g and keeps three decimals,
     * because the scale reports grams and rounding to two would lose them: a
     * reading of 0.305kg became 0.31 and the shop gave away 5g every press.
     */
    /*
     * How many decimals a quantity keeps.
     *
     * A scale reports grams, so a weight needs three: 0.375kg is 375g, and at
     * two decimals it becomes 0.38 - ten grams the shop gives away on a sale
     * and ten it never gets back on a return. Counted goods keep two, which is
     * what every other total on the receipt uses.
     *
     * A weight keeps all three even when they are zeros. Dropping them left the
     * quantity column ragged - 0.25 beside 0.1 beside 1 - because each row was
     * a different width, and a column of weights that does not line up is one
     * nobody can total by eye. 0.250, 0.100 and 1.000 all occupy the same
     * space, and the trailing zeros say "this was weighed" rather than looking
     * like a number somebody rounded.
     *
     * Counted goods still drop them, so a plain 2 does not read as 2.00 beside
     * a genuine weight.
     */
    formatQty: function (value, weighed) {
      var n = parseFloat(value);
      if (isNaN(n)) return '0';
      if (weighed === undefined || weighed) return n.toFixed(3);

      var text = n.toFixed(2);
      return text.indexOf('.') === -1 ? text : text.replace(/\.?0+$/, '');
    },

    /*
     * Put a quantity back in the box the way the column expects to see it.
     *
     * Used everywhere a value is written to a quantity input, so a weight
     * arrives at three decimals whether it came from the scale, the plus and
     * minus buttons, or somebody typing.
     */
    /*
     * Square up the quantity box for a weighed line.
     *
     * Deliberately not wired to keyup or blur. textOnChange rebuilds this input
     * on every keystroke, so a reformat triggered by typing would land in the
     * middle of the number somebody is still entering - "0.25" becomes "0.250"
     * and the next digit makes it 0.2505. Half-typed text is refused here too,
     * so ".", "0." and "" survive long enough to become a number.
     *
     * Called from the paths that set a quantity outright.
     */
    normalizeInput: function (id) {
        var box = $('#touchsale_item_qty' + id);
        if (!box.length) return;

        var raw = String(box.val());
        if (raw === '' || /\.$/.test(raw) || isNaN(parseFloat(raw))) return;

        var unit = PosnicPro.sales.quantity.stepFor(id, raw);
        if (!unit.pad) return;   // counted goods are left exactly as entered

        box.val(PosnicPro.sales.quantity.applyPrecision(raw, unit));
    },

    applyPrecision: function (value, unit) {
        if (!unit || !unit.pad) {
            return (Number.isInteger(parseFloat(value)))
                ? value
                : parseFloat(value).toFixed(unit ? unit.decimals : 2);
        }
        return PosnicPro.sales.quantity.formatQty(value, true);
    },

    stepFor: function (id, currentValue) {
        var line = PosnicPro.sales.SaleTableLineItems[id];
        if (PosnicPro.sales.isWeighedItem(line)) {
            return { step: 0.1, decimals: 3, floor: 0.001, pad: true };
        }
        // Unchanged for counted items: a whole number steps by one, and a
        // quantity someone has typed a fraction into steps finely so the
        // button does not throw the fraction away.
        var fractional = Number.isInteger(parseFloat(currentValue)) === false;
        return { step: fractional ? 0.01 : 1, decimals: 2, floor: 1 };
    },

    qtyIncreaseDecrease: function (id, action, track_inventory, negative_stock) {
        $("#save_submit").removeClass("disabled");
        var oldValue = $('#touchsale_item_qty' + id).val();
        var unit = PosnicPro.sales.quantity.stepFor(id, oldValue);
        let value;
        if (action === 1) {
            value = parseFloat(oldValue) + unit.step;
            value = PosnicPro.sales.quantity.applyPrecision(value, unit);
            var available_quantity = PosnicPro.sales.SaleTableLineItems[id].available_quantity;
            if (track_inventory === 'true' && negative_stock === 'false' && $('#instantStatus_' + id).text() !== 'ok') {
                if (PosnicPro.sales.SaleAction === 'edit') {
                    PosnicPro.get('items/' + id, function (response) {
                        if (response.type === 'success') {
                            let available = response.data.available_quantity;
                            let change = parseInt($('#returnItemChangeQuantityValue_' + id).text());
                            if ((available + change) < value) {
                                PosnicPro.alert('error', PosnicPro.i18n.t('lang_items_not_available_in_the_stock', 'Items Not Available In The Stock!.'));
                                $('#touchsale_item_qty' + id).val(change);
                                return false;
                            }
                        } else {
                            PosnicPro.alert(response.type, response.message);
                        }
                    }, function (xhr) {
                        let change = parseInt($('#returnItemChangeQuantityValue_' + id).text());
                        PosnicPro.alert('error', PosnicPro.i18n.t('lang_items_not_available_in_the_stock', 'Items Not Available In The Stock!.'));
                        $('#touchsale_item_qty' + id).val(change);
                        return false;
                    });
                } else {
                    if (available_quantity < value) {
                        PosnicPro.alert('error', PosnicPro.i18n.t('lang_some_items_are_out_of_stock', 'Some items are out of stock.'));
                        $('#touchsale_item_qty' + id).val(PosnicPro.sales.SaleTableLineItems[id].available_quantity);
                        return false;
                    }
                }
            }
        } else {
            $("#save_submit").removeClass("disabled");
            /*
             * Down to the floor, and no further - but the floor is not always
             * one.
             *
             * This read "if (oldValue > 1) ... else value = 1", so pressing
             * minus on a line of 0.300kg did not decline to go lower: it set
             * the quantity to 1. Three hundred grams became a kilo, and the
             * customer was charged for it. For anything sold by weight the
             * floor has to be a gram, not a kilo.
             */
            var current = parseFloat(oldValue);
            if (isNaN(current)) current = unit.floor;

            if (current - unit.step >= unit.floor) {
                value = current - unit.step;
                value = PosnicPro.sales.quantity.applyPrecision(value, unit);
            } else if (current > unit.floor) {
                // Closer to the floor than a whole step: land on it exactly
                // rather than refusing to move.
                value = PosnicPro.sales.quantity.applyPrecision(unit.floor, unit);
            } else {
                value = PosnicPro.sales.quantity.applyPrecision(current, unit);
            }
        }
        $('#touchsale_item_qty' + id).val(value);
        var ItemQty = $('#touchsale_item_qty' + id).val();
        var updatePrice = parseFloat($('#addSalesLineItemSellingPrice_' + id).text()) * ItemQty;
        var PriceDiscount = parseFloat($('#addSalesLineItemDiscount_' + id).text()) * ItemQty;
        var tax = parseFloat($('#addSalesLineItemTax_' + id).text()) * ItemQty;
        var taxType = $('#addSalesLineItemTaxType_' + id).text();
        var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
        var updateSalesLineTotal;
        var taxGst;
        if (PriceDiscount > 0 && tax > 0 && $('#discountSign' + id).text() !== '%') {
            var addSalesTaxValue = updatePrice - PriceDiscount;
            if (taxType === 'Exc') {
                var tax_value = (addSalesTaxValue / 100) * parseFloat(TaxValue);
                updateSalesLineTotal = addSalesTaxValue + tax_value;
                taxGst = tax_value;
            } else {
                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text());
                var inclusive_tax_calculate = inclusive_price * ItemQty;
                var inclusive_tax_value = inclusive_tax_calculate - PriceDiscount;
                var inclusive_tax_total = (inclusive_tax_value / 100) * parseFloat(TaxValue);
                updateSalesLineTotal = inclusive_tax_value + inclusive_tax_total;
                taxGst = inclusive_tax_total;

            }

        } else if (PriceDiscount > 0 && tax > 0 || PriceDiscount > 0 && tax === 0 && $('#discountSign' + id).text() === '%') {

            if (taxType === 'Exc') {
                var discountValue = parseFloat($('#addSalesLineItemDiscount_' + id).text());
                var discountPercentageCalculation = updatePrice - (updatePrice * (discountValue / 100));
                updateSalesLineTotal = discountPercentageCalculation + (discountPercentageCalculation / 100) * TaxValue;
                taxGst = (discountPercentageCalculation / 100) * TaxValue;
                PriceDiscount = updatePrice * (discountValue / 100);
            } else {
                var discountValue = parseFloat($('#addSalesLineItemDiscount_' + id).text());
                updateSalesLineTotal = updatePrice - (updatePrice * (discountValue / 100));

                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * ItemQty;
                var itemDiscountPercentageCalculation = inclusive_price - (inclusive_price * (discountValue / 100));
                taxGst = (itemDiscountPercentageCalculation / 100) * TaxValue;
                PriceDiscount = inclusive_price * (discountValue / 100);

            }
        } else {
            if (taxType === 'Exc') {
                var tax_value = (TaxValue / 100) * parseFloat(updatePrice);
                updateSalesLineTotal = updatePrice - PriceDiscount + tax_value;
                taxGst = tax_value;
            } else {
                updateSalesLineTotal = updatePrice - PriceDiscount;
                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * ItemQty;
                taxGst = (inclusive_price / 100) * TaxValue;
            }

        }
        updateSalesLineTotal = Number(updateSalesLineTotal).toFixed(2);
        $('#addSalesLineTotal_' + id).text(updateSalesLineTotal);
        $('#addSalesGstTax_' + id).text(taxGst.toFixed(2));
        $('#addSalesDiscount_' + id).text(PriceDiscount.toFixed(2));
        var addLineItemQty = '<input type="text" minlength="1" maxlength="7" size="4" min="0" max="10000" class="form-control cart-qty font_size14" inputmode="decimal" name="addSalesLineItemQty" id="touchsale_item_qty' + id + '" value=' + ItemQty + ' oninput="this.value = PosnicPro.minmax(this.value, 0, 100000); PosnicPro.sales.quantity.textOnChange(\'' + id + '\',\'' + track_inventory + '\',\'' + negative_stock + '\');" onfocusout="PosnicPro.sales.quantity.normalizeInput(\'' + id + '\');" onkeypress="PosnicPro.validate(event)" style="width: 140px;text-align: center; max-width:120px !important;">';
        $('#touchsale_item_qty' + id).replaceWith(addLineItemQty);
        var itemRecord = [];
        itemRecord.push({ name: $('#addSalesLineItemName_' + id).text(), qty: ItemQty, price: $('#addSalesLineItemPrice_' + id).text(), discount: $('#addSalesLineItemDiscount_' + id).text(), tax: $('#addSalesLineItemTax_' + id).text(), total: updateSalesLineTotal });
        db.customerDisplay.put({ id: id, 'clear': 'yes', 'get': 'yes', items: itemRecord });
        PosnicPro.sales.calculation.salesTableRowCart();
        PosnicPro.sales.customerBalanceCheck();
        PosnicPro.sales.customerViewDisplay();
    },
    /*
     * SALES LINE ITEMS QUANTITY INCREASE & QUANTITY BASED ON KEYDOWN OF THE TEXTBOX VALUE
     */
    textOnChange: function (id, track_inventory, negative_stock) {
        var ItemQty = $('#touchsale_item_qty' + id).val();
        var available_quantity = PosnicPro.sales.SaleTableLineItems[id].available_quantity;
        if (track_inventory === 'true' && negative_stock === 'false') {

            if (PosnicPro.sales.SaleAction === 'edit') {
                PosnicPro.get('items/' + id, function (response) {
                    if (response.type === 'success') {
                        let available = response.data.available_quantity;
                        let change = parseInt($('#returnItemChangeQuantityValue_' + id).text());
                        if ((available + change) < ItemQty) {
                            PosnicPro.alert('error', PosnicPro.i18n.t('lang_items_not_available_in_the_stock', 'Items Not Available In The Stock!.'));
                            $('#touchsale_item_qty' + id).val(change);
                            let lineAmount = PosnicPro.sales.SaleTableLineItems[id].addSalesLineItemAmount * change;
                            let discountAmount = PosnicPro.sales.SaleTableLineItems[id].addSalesLineItemDiscountAmount;
                            let discountPercentage = PosnicPro.sales.SaleTableLineItems[id].addSalesLineItemDiscountPercentage;
                            let discountValue = (discountAmount > 0) ? (parseFloat(lineAmount) - parseFloat(discountAmount)) * change : parseFloat(lineAmount) - (parseFloat(lineAmount) * (parseFloat(discountPercentage) / 100));
                            let tax = PosnicPro.sales.SaleTableLineItems[id].tax;
                            let tax_value = (tax / 100) * parseFloat(discountValue);
                            let salesLineTotal = discountValue + tax_value;
                            $('#addSalesLineTotal_' + id).text(salesLineTotal.toFixed(2));
                            let discountCalculation = (lineAmount * (discountPercentage / 100));
                            $('#addSalesDiscount_' + id).text(discountCalculation);
                            $('#addSalesGstTax_' + id).text(tax_value);
                            var itemRecord = [];
                            itemRecord.push({ name: $('#addSalesLineItemName_' + id).text(), qty: available_quantity, price: $('#addSalesLineItemPrice_' + id).text(), discount: $('#addSalesLineItemDiscount_' + id).text(), tax: $('#addSalesLineItemTax_' + id).text(), total: salesLineTotal });
                            db.customerDisplay.put({ id: id, 'clear': 'yes', 'get': 'yes', items: itemRecord });
                            PosnicPro.sales.calculation.salesTableRowCart();
                            return false;
                        }
                    } else {
                        PosnicPro.alert(response.type, response.message);
                    }
                }, function (xhr) {
                    let change = parseInt($('#returnItemChangeQuantityValue_' + id).text());
                    PosnicPro.alert('error', PosnicPro.i18n.t('lang_items_not_available_in_the_stock', 'Items Not Available In The Stock!.'));
                    $('#touchsale_item_qty' + id).val(change);
                    return false;
                });
            } else {
                if (available_quantity < ItemQty) {
                    $('#touchsale_item_qty' + id).val(available_quantity);
                    let lineAmount = PosnicPro.sales.SaleTableLineItems[id].addSalesLineItemAmount * available_quantity;
                    let discountAmount = PosnicPro.sales.SaleTableLineItems[id].addSalesLineItemDiscountAmount;
                    let discountPercentage = PosnicPro.sales.SaleTableLineItems[id].addSalesLineItemDiscountPercentage;
                    let discountValue = (discountAmount > 0) ? (parseFloat(lineAmount) - parseFloat(discountAmount)) * available_quantity : parseFloat(lineAmount) - (parseFloat(lineAmount) * (parseFloat(discountPercentage) / 100));
                    let tax = PosnicPro.sales.SaleTableLineItems[id].tax;
                    let tax_value = (tax / 100) * parseFloat(discountValue);
                    let salesLineTotal = discountValue + tax_value;
                    $('#addSalesLineTotal_' + id).text(salesLineTotal.toFixed(2));
                    let discountCalculation = (lineAmount * (discountPercentage / 100));
                    $('#addSalesDiscount_' + id).text(discountCalculation);
                    $('#addSalesGstTax_' + id).text(tax_value);
                    var itemRecord = [];
                    itemRecord.push({ name: $('#addSalesLineItemName_' + id).text(), qty: available_quantity, price: $('#addSalesLineItemPrice_' + id).text(), discount: $('#addSalesLineItemDiscount_' + id).text(), tax: $('#addSalesLineItemTax_' + id).text(), total: salesLineTotal });
                    db.customerDisplay.put({ id: id, 'clear': 'yes', 'get': 'yes', items: itemRecord });
                    PosnicPro.sales.calculation.salesTableRowCart();
                    PosnicPro.alert('error', PosnicPro.i18n.t('lang_some_items_are_out_of_stock', 'Some items are out of stock.'));
                    return false;
                }
            }


        }

        $('#touchsale_item_qty' + id).val(ItemQty);
        var updatePrice = parseFloat($('#addSalesLineItemSellingPrice_' + id).text()) * ItemQty;
        var PriceDiscount = parseFloat($('#addSalesLineItemDiscount_' + id).text()) * ItemQty;
        var tax = parseFloat($('#addSalesLineItemTax_' + id).text()) * ItemQty;
        var taxType = $('#addSalesLineItemTaxType_' + id).text();
        var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
        var updateSalesLineTotal;
        var taxGst;
        if (PriceDiscount > 0 && tax > 0 && $('#discountSign' + id).text() !== '%') {
            var addSalesTaxValue = updatePrice - PriceDiscount;
            if (taxType === 'Exc') {
                var tax_value = (addSalesTaxValue / 100) * parseFloat(TaxValue);
                updateSalesLineTotal = addSalesTaxValue + tax_value;
                taxGst = tax_value;
            } else {
                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text());
                var inclusive_tax_calculate = inclusive_price * ItemQty;
                var inclusive_tax_value = inclusive_tax_calculate - PriceDiscount;
                var inclusive_tax_total = (inclusive_tax_value / 100) * parseFloat(TaxValue);
                updateSalesLineTotal = inclusive_tax_value + inclusive_tax_total;
                taxGst = inclusive_tax_total;

            }

        } else if (PriceDiscount > 0 && tax > 0 || PriceDiscount > 0 && tax === 0 && $('#discountSign' + id).text() === '%') {

            if (taxType === 'Exc') {
                var discountValue = parseFloat($('#addSalesLineItemDiscount_' + id).text());
                var discountPercentageCalculation = updatePrice - (updatePrice * (discountValue / 100));
                updateSalesLineTotal = discountPercentageCalculation + (discountPercentageCalculation / 100) * TaxValue;
                taxGst = (discountPercentageCalculation / 100) * TaxValue;
                PriceDiscount = updatePrice * (discountValue / 100);
            } else {
                var discountValue = parseFloat($('#addSalesLineItemDiscount_' + id).text());
                updateSalesLineTotal = updatePrice - (updatePrice * (discountValue / 100));

                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * ItemQty;
                var itemDiscountPercentageCalculation = inclusive_price - (inclusive_price * (discountValue / 100));
                taxGst = (itemDiscountPercentageCalculation / 100) * TaxValue;
                PriceDiscount = inclusive_price * (discountValue / 100);
            }
        } else {
            if (taxType === 'Exc') {
                var tax_value = (TaxValue / 100) * parseFloat(updatePrice);
                updateSalesLineTotal = updatePrice - PriceDiscount + tax_value;
                taxGst = tax_value;
            } else {
                updateSalesLineTotal = updatePrice - PriceDiscount;
                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * ItemQty;
                taxGst = (inclusive_price / 100) * TaxValue;
            }

        }
        updateSalesLineTotal = Number(updateSalesLineTotal).toFixed(2);
        $('#addSalesLineTotal_' + id).text(updateSalesLineTotal);
        $('#addSalesGstTax_' + id).text(taxGst.toFixed(2));
        $('#addSalesDiscount_' + id).text(PriceDiscount.toFixed(2));
        var itemRecord = [];
        itemRecord.push({ name: $('#addSalesLineItemName_' + id).text(), qty: ItemQty, price: $('#addSalesLineItemPrice_' + id).text(), discount: $('#addSalesLineItemDiscount_' + id).text(), tax: $('#addSalesLineItemTax_' + id).text(), total: updateSalesLineTotal });
        db.customerDisplay.put({ id: id, 'clear': 'yes', 'get': 'yes', items: itemRecord });
        PosnicPro.sales.calculation.salesTableRowCart();
        PosnicPro.sales.customerBalanceCheck();
        PosnicPro.sales.customerViewDisplay();
    },

    //Sales return - quantity button wise return
    removeReturnRowLineItems: function (id) {
        const digits = PosnicPro.sales.extraDiscount?.returnMoney?.digits ?? 2;
        $('#RoundOff').html('');
        if (PosnicPro.sales.return_remove === 'increment') {
            var quantityValue = $('#touchsale_item_return_qty' + id).val();
            var item_quantity = (parseFloat($('#returnSalesLineItemQty_' + id).text()) || 0) + (parseFloat(quantityValue) || 0);
        } else {
            var item_quantity = $('#touchsale_item_return_qty' + id).val();
        }
        var item_name = $('#addSalesLineItemName_' + id).text();
        var item_Unit = $('#addSalesLineItemUnit_' + id).text();
        var item_price = $('#addSalesLineItemSellingPrice_' + id).text();
        var returnCalculation = item_quantity * item_price;
        var discountCalculation = parseInt($('#addSalesLineItemDiscount_' + id).text()) * item_quantity;
        var discount = $('#addSalesLinediscountval_' + id).text();
        var discount_percentage = $('#addSalesLineDiscountPercentage_' + id).text();
        var tax = $('#addSalesLineItemTax_' + id).text();
        var ordertype = $('#salesOrderType_' + id).text();
        var discount_amount = $('#addSalesLineDiscountAmount_' + id).text();
        var item_id = $('#addSalesLineItemId_' + id).text();
        var barcode_id = $('#addSalesLineItemBarcodeId_' + id).text();
        var company_price = $('#addSalesLineItemCompanyPrice_' + id).text();
        var supplier = $('#addSalesLineItemSupplier_' + id).text();
        var category_id = $('#saleCategoryId_' + id).text();
        var category_name = $('#saleCategoryName_' + id).text();
        var supplier_id = $('#saleSupplierId_' + id).text();
        var supplier_name = $('#saleSupplierName_' + id).text();
        var removeTotal = $('#returnLineTotal_' + id).text();
        var discount_sign = $('#discountSign' + id).text();
        var tax_type = $('#addSalesLineItemTaxType_' + id).text();

        if ((discount_amount > 0)) {
            var discount_returnpercentages = '' + discount_sign + '' + discount + '';
        } else {
            var discount_returnpercentages = '' + discount + '' + discount_sign + '';

        }

        var returnSalesDiscount = (discount_amount > 0) ? discount_amount : ((parseFloat($('#addSalesLineItemPrice_' + id).text())) * (discount_percentage / 100));
        if (discount > "0" && tax > "0" && $('#discountSign' + id).text() !== '%') {
            var addSalesTaxValue = returnCalculation - discountCalculation;
            if (tax_type === "Exc") {
                var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                var tax_value = (addSalesTaxValue / 100) * parseFloat(TaxValue);
                var updateSalesLineTotal = parseFloat(addSalesTaxValue) + parseFloat(tax_value);
                var taxGst = tax_value;
            } else {

                updateSalesLineTotal = addSalesTaxValue;
                var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * item_quantity;
                var inclusive_discount = parseFloat($('#addSalesLineItemDiscount_' + id).text()) * item_quantity;
                var calculate_inclucive_price = inclusive_price - inclusive_discount;
                var taxGst = (calculate_inclucive_price / 100) * TaxValue;
                updateSalesLineTotal = calculate_inclucive_price + taxGst;
            }
        } else if (discount > "0" && tax > "0" && $('#discountSign' + id).text() === '%') {
            var discountValue = parseFloat($('#addSalesLineItemDiscount_' + id).text());
            var discountPercentageCalculation = returnCalculation - (returnCalculation * (discountValue / 100));
            if (tax_type === "Exc") {
                var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                var updateSalesLineTotal = discountPercentageCalculation + (discountPercentageCalculation / 100) * TaxValue;
                var taxGst = (discountPercentageCalculation / 100) * TaxValue;
            } else {
                updateSalesLineTotal = discountPercentageCalculation;
                var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * item_quantity;
                var inclusive_price_cal = (inclusive_price - (inclusive_price * (discountValue / 100)));
                var taxGst = (inclusive_price_cal / 100) * TaxValue;
            }

        } else {

            if (tax_type === "Exc") {
                var Tax = parseFloat($('#addSalesLineItemTax_' + id).text());
                var Tax_value = (Tax / 100) * parseFloat(returnCalculation);
                updateSalesLineTotal = parseFloat(returnCalculation) - parseFloat(discountCalculation) + parseFloat(Tax_value);
                var taxGst = parseFloat(Tax_value);
            } else {
                updateSalesLineTotal = returnCalculation;
                var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * item_quantity;
                var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                var taxGst = (inclusive_price / 100) * TaxValue;
            }

        }
        updateSalesLineTotal = Number(updateSalesLineTotal).toFixed(digits);
        $('#addSalesLineTotal_' + id).text(updateSalesLineTotal);
        var items_total = $('#addSalesLineTotal_' + id).text();
        var currentLineItemTotal = $('#returnSalesIncreaseDecrease_' + id).text();
        var discountAmount = $('#addSalesLineDiscountAmount_' + id).text();
        var item_discountPercentage = $('#addSalesLineDiscountPercentage_' + id).text();
        var Discount = (discountAmount > 0) ? discountAmount : item_price * (item_discountPercentage / 100);
        var PriceDiscount = Discount * currentLineItemTotal;
        var updatePrice = item_price * currentLineItemTotal;
        var updateTotal = updatePrice - PriceDiscount;
        if (discountAmount > 0 && parseFloat(tax) > 0) {
            var salesLineTotal = Number(updatePrice).toFixed(digits);
            var addSalesTaxValue = (parseFloat(tax) > 0) ? (salesLineTotal / 100) * parseFloat(tax) - PriceDiscount : '';
            var itemLineTotal = updatePrice + addSalesTaxValue;
        } else {
            var salesLineTotal = Number(updateTotal).toFixed(digits);
            var addSalesTaxValue = (parseFloat(tax) > 0) ? (salesLineTotal / 100) * parseFloat(tax) : '';
            itemLineTotal = updateTotal + addSalesTaxValue;
        }
        if (tax_type === "Exc") {
            var price = parseFloat(item_price);
        } else {
            var price = item_price / ((parseFloat(tax) / 100) + 1);
        }
        item_Unit = (typeof (item_Unit) != "undefined" && item_Unit !== null) ? item_Unit : "qty";
        var rowHTMLLine = '<tr id="touch_row_return_' + id + '" class="touch-sales-hover-effect border-top pt-3"> ' +
            '    <td id="returnSalesLineItemName_' + id + '" data-id="' + PosnicPro.escapeHtml(item_name) + '" class="font_size14" width="30%">' + PosnicPro.escapeHtml(item_name) + '</td>' +
            '    <td id="returnSalesLineItemQty_' + id + '" class="text-center font_size14">' + item_quantity + '</td>' +
            '    <td name ="returnSalesLineItemUnit" id="returnSalesLineItemUnit_' + id + '">' + item_Unit + '</td>' +
            '    <td id="returnSalesLineItemPrice_' + id + '" class="text-center font_size14">' + price.toFixed(digits) + '</td>' +
            '    <td id="returnLineItemDiscount_' + id + '" class="text-center font_size14">' + discount_returnpercentages + '</td>' +
            '    <td id="returnSalesLineItemTax_' + id + '" class="text-center font_size14">' + tax + '</td>' +
            '    <td id="returnSalesLineTotal_' + id + '" class="text-center font_size14">' + items_total + '</td>' +
            '    <td class="text-center"></td>' +
            '    <td id="returnsalesOrderType_' + id + '" style="display:none;">' + ordertype + '</td>' +
            '    <td id="returnSalesLineDiscountAmount_' + id + '" style="display:none;">' + discount_amount + '</td>' +
            '    <td id="returnSalesLineItemId_' + id + '" data-product-id="' + PosnicPro.escapeHtml($('#addSalesLineItemId_' + id).attr('data-product-id') || item_id) + '" data-line-id="' + PosnicPro.escapeHtml($('#addSalesLineItemId_' + id).attr('data-line-id') || '') + '" style="display:none;">' + item_id + '</td>' +
            '    <td id="returnSalesLineItemBarcodeId_' + id + '" style="display:none;">' + barcode_id + '</td>' +
            '    <td id="returnSalesLineItemCompanyPrice_' + id + '" style="display:none;">' + company_price + '</td>' +
            '    <td id="addSalesLineItemSupplier_' + id + '" style="display:none;">' + supplier + '</td>' +
            '    <td id="returnRemoveInLineTotal_' + id + '" style="display:none;">' + removeTotal + '</td>' +
            '    <td id="currentLineItemTotal_' + id + '" style="display:none;">' + itemLineTotal + '</td>' +
            '    <td class="text-center"><button type="button" class="btn-success-rgba mb-1" onclick="PosnicPro.sales.quantity.removeReturnLineRowItems(\'' + id + '\');" aria-label="Move back to sale" data-t-aria-label="lang_move_back_to_sale"><i class="feather icon-arrow-left-circle"></i></button></td>' +
            '    <td id="discountSign' + id + '" style="display:none;">' + discount_sign + '</td>' +
            '    <td name="reSalesLinediscountval" id="reSalesLinediscountval' + id + '" style="display:none;">' + discount + '</td>' +
            '    <td id="rediscountSign' + id + '" style="display:none;">' + discount_sign + '</td>' +
            '    <td name ="reSalesLineDiscountPercentage" id="reSalesLineDiscountPercentage_' + id + '" style="display:none;">' + discount_percentage + '</td>' +
            '    <td id="value_item' + id + '" style="display:none;">' + item_quantity + '</td>' +
            '    <td id="returnSalesLineItemTaxType_' + id + '" style="display:none;"><span class="badge badge-info-inverse">' + tax_type + '</span></td>' +
            '    <td id="addSalesLineItemSellingPrice_' + id + '" style="display:none;">' + item_price + '</td>' +
            '    <td id="returnSalesLineItemDiscount_' + id + '" style="display:none;">' + discount + '<span id="discountSign' + id + '">' + discount_sign + '</td>' +
            '    <td id="saleCategoryId_' + id + '" style="display:none;">' + category_id + '</td>' +
            '    <td id="saleCategoryName_' + id + '" style="display:none;">' + category_name + '</td>' +
            '    <td id="saleSupplierId_' + id + '" style="display:none;">' + supplier_id + '</td>' +
            '    <td id="saleSupplierName_' + id + '" style="display:none;">' + supplier_name + '</td>' +
            '    <td id="returnSalesGstTax_' + id + '" style="display:none;">' + taxGst.toFixed(digits) + '</td>' +
            '    <td id="returnSalesGstTax' + id + '" style="display:none;">' + taxGst.toFixed(digits) + '</td>' +
            '    <td id="returnSalesDiscount_' + id + '" style="display:none;">' + Math.abs(returnSalesDiscount) + '</td>' +
            '    <td id="returnSalesDiscount' + id + '" style="display:none;">' + Math.abs(returnSalesDiscount) + '</td>' +
            '</tr>';
        if ($('table#sales_return_items_table').find('#touch_row_return_' + id).length > 0) {
            $('#touch_row_return_' + id).replaceWith(rowHTMLLine);
            $('#touch_row_return_' + id).remove();
            $('#sales_return_items_table tbody').prepend(rowHTMLLine);
        } else {
            $('#sales_return_items_table tbody').prepend(rowHTMLLine);
        }
        PosnicPro.sales.addLineTable = $('#sales_return_items_table tbody tr').map(function () {
            let itemid = $(this).find(':nth-child(11)').text();
            return {
                return_total: $('#returnSalesLineTotal_' + itemid).text(),
                return_gst_tax_total: $('#returnSalesGstTax' + itemid).text(),
                subtotalamount: $('#returnSalesLineItemPrice_' + itemid).text() * $('#returnSalesLineItemQty_' + itemid).text(),
                discountamount: $('#returnSalesDiscount' + itemid).text() * $('#returnSalesLineItemQty_' + itemid).text(),
                id: itemid
            };
        }).get();
        var addSalesSubTotal = 0;
        var addSalesGrandTotal = 0;
        var returnSalesGstTax = 0;
        var addSaleLineDiscountTotal = 0;
        for (var i = 0; i < PosnicPro.sales.addLineTable.length; i++) {
            addSalesSubTotal += parseFloat(PosnicPro.sales.addLineTable[i].subtotalamount);
            addSalesGrandTotal += parseFloat(PosnicPro.sales.addLineTable[i].return_total);
            returnSalesGstTax += parseFloat(PosnicPro.sales.addLineTable[i].return_gst_tax_total);
            addSaleLineDiscountTotal += parseFloat(PosnicPro.sales.addLineTable[i].discountamount);
        }
        $('#refund_subtotal').number(addSalesSubTotal, digits);
        PosnicPro.sales.calculation.returnDiscoundCalculation(addSalesGrandTotal);
        $('#sales_tax_return_value').number(returnSalesGstTax, digits);
        $('.sales_discount_return_value').number(addSaleLineDiscountTotal, digits);

        $('.tax-sales-line-total').number((addSalesGrandTotal - returnSalesGstTax), digits);

        $('#touch_row_' + id).remove();
        $('table#sales_return_items_table tr#sales_new_tablerow_content_area').remove();
        var removeCount = PosnicPro.sales.addLineTable = $('#sales_new_items_table tbody tr').map(function () {
            var itemid = $(this).find(':nth-child(8)').text();
            return itemid;
        }).length;
        if (removeCount === 0) {
            $('#sales_new_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="8"><div class="text-center text-dark"> <p class="table_cart_content"><lang class="lang_sale_empty">Sale Order Empty</lang> </p></div><img loading="lazy" decoding="async" src="static/images/general/wallet.svg" class="img-fluid sales-cart-image" style="opacity: 0.4;width: 100%;" alt="wallet"></td></tr>');
            var imgHeight = $(window).height() - 500;
            $('.sales-cart-image').height(imgHeight);
            $("#save_submit").removeClass("disabled");
            $("#return_button").attr("disabled", true);
            $('#check_button').removeAttr("disabled");
        }
    },

    removeReturnsalesLineRowItems: function (id) {
        ($('#returnSalesLineItemQty_' + id).text() !== '') ? PosnicPro.sales.return_remove = 'increment' : PosnicPro.sales.return_remove = 'remove';
        $("#save_submit,#check_button,#return_button").removeAttr("disabled");
        $('table#sales_return_items_table tr#sales_new_tablerow_content_area').remove();
        PosnicPro.sales.quantity.removeReturnRowLineItems(id);
        if (PosnicPro.sales.EditRecentSaleParams.payment_pending > 0) {
            $('#check_button').attr('disabled', true);
        } else {
            $('#check_button').attr('disabled', false);
        }
    },

    removeReturnLineRowItems: function (id) {
        const digits = PosnicPro.sales.extraDiscount?.returnMoney?.digits ?? 2;
        $('#RoundOff').html('');
        $('table#sales_new_items_table tbody tr#sales_new_tablerow_content_area').remove();
        var item_name = $('#returnSalesLineItemName_' + id).text();
        var item_Unit = $('#returnSalesLineItemUnit_' + id).text();
        var return_table = $('#value_item' + id).text();
        var quan = ($('#returndecreSales_' + id).text() > 0) ? $('#returndecreSales_' + id).text() : 0;
        var total_quant = parseFloat(return_table) + parseFloat(quan);
        var itemLineprice = $('#returnSalesLineItemPrice_' + id).text();
        var item_price = $('#addSalesLineItemSellingPrice_' + id).text();
        var discountCalculation = parseFloat($('#returnSalesLineItemDiscount_' + id).text()) * total_quant;
        var discount = $('#reSalesLinediscountval' + id).text();
        var tax = $('#returnSalesLineItemTax_' + id).text();
        var discount_amount = $('#returnSalesLineDiscountAmount_' + id).text();
        var discount_percentage = $('#reSalesLineDiscountPercentage_' + id).text();
        var company_price = $('#returnSalesLineItemCompanyPrice_' + id).text();
        var barcode_id = $('#returnSalesLineItemBarcodeId_' + id).text();
        var supplier = $('#addSalesLineItemSupplier_' + id).text();
        var category_id = $('#saleCategoryId_' + id).text();
        var category_name = $('#saleCategoryName_' + id).text();
        var supplier_id = $('#saleSupplierId_' + id).text();
        var supplier_name = $('#saleSupplierName_' + id).text();
        var returnqty = 0;
        var returnCalculation = total_quant * item_price;
        var addiscount_sign = $('#rediscountSign' + id).text();
        var tax_type = $('#returnSalesLineItemTaxType_' + id).text();
        var updateSalesLineTotal;

        if ((discount_amount > 0)) {
            var discount_returnpercentages = '' + addiscount_sign + '' + discount + '';
        } else {
            var discount_returnpercentages = '' + discount + '' + addiscount_sign + '';

        }

        var returnSalesDiscount = (discount_amount > 0) ? discount_amount : ((parseFloat($('#returnSalesLineItemPrice_' + id).text())) * (discount_percentage / 100));
        if (discount > "0" && tax > "0" && $('#rediscountSign' + id).text() !== '%') {
            var addSalesTaxValue = returnCalculation - discountCalculation;
            if (tax_type === "Exc") {
                var TaxValue = parseFloat($('#returnSalesLineItemTax_' + id).text());
                var tax_value = (addSalesTaxValue / 100) * parseFloat(TaxValue);
                updateSalesLineTotal = parseFloat(addSalesTaxValue) + parseFloat(tax_value);
                var taxGst = tax_value;
            } else {
                var TaxValue = parseFloat($('#returnSalesLineItemTax_' + id).text());
                var inclusive_price = parseFloat($('#returnSalesLineItemPrice_' + id).text()) * total_quant;
                var inclusive_discount = parseFloat($('#returnSalesLineDiscountAmount_' + id).text()) * total_quant;
                var calculate_inclucive_price = inclusive_price - inclusive_discount;
                var taxGst = (calculate_inclucive_price / 100) * TaxValue;
                updateSalesLineTotal = calculate_inclucive_price + taxGst;
            }
        } else if (discount > "0" && tax > "0" && $('#discountSign' + id).text() === '%') {
            var discountValue = parseFloat($('#reSalesLinediscountval' + id).text());
            var discountPercentageCalculation = returnCalculation - (returnCalculation * (discountValue / 100));
            if (tax_type === "Exc") {
                var TaxValue = parseFloat($('#returnSalesLineItemTax_' + id).text());
                updateSalesLineTotal = discountPercentageCalculation + (discountPercentageCalculation / 100) * TaxValue;
                var taxGst = (discountPercentageCalculation / 100) * TaxValue;
            } else {
                updateSalesLineTotal = discountPercentageCalculation;
                var TaxValue = parseFloat($('#returnSalesLineItemTax_' + id).text());
                var inclusive_price = parseFloat($('#returnSalesLineItemPrice_' + id).text()) * total_quant;
                var inclusive_price_cal = (inclusive_price - (inclusive_price * (discountValue / 100)));
                var taxGst = (inclusive_price_cal / 100) * TaxValue;
            }

        } else {

            if (tax_type === "Exc") {
                var Tax = parseFloat($('#returnSalesLineItemTax_' + id).text());
                var Tax_value = (Tax / 100) * parseFloat(returnCalculation);
                updateSalesLineTotal = parseFloat(returnCalculation) - parseFloat(discountCalculation) + parseFloat(Tax_value);
                var taxGst = parseFloat(Tax_value);
            } else {
                updateSalesLineTotal = returnCalculation;
                var inclusive_price = parseFloat($('#returnSalesLineItemPrice_' + id).text()) * total_quant;
                var TaxValue = parseFloat($('#returnSalesLineItemTax_' + id).text());
                var taxGst = (inclusive_price / 100) * TaxValue;
            }

        }
        item_Unit = (typeof (item_Unit) != "undefined" && item_Unit !== null) ? item_Unit : "qty";
        updateSalesLineTotal = Number(updateSalesLineTotal).toFixed(digits);
        var addLineItemQty = PosnicPro.sales.quantity.returnStepper(id, total_quant);
        var removeLineItem = '<button type="button" class="btn-danger-rgba mb-1" onclick="PosnicPro.sales.quantity.removeReturnsalesLineRowItems(\'' + id + '\');" aria-label="Move to returns" data-t-aria-label="lang_move_to_returns"><i class="feather icon-arrow-right-circle"></i></button>';
        var rowHTMLLine = '<tr id="touch_row_' + id + '" class="touch-sales-hover-effect border-top pt-3"> ' +
            '    <td id="addSalesLineItemName_' + id + '" class="font_size14" data-id="' + PosnicPro.escapeHtml(item_name) + '" width="30%">' + PosnicPro.escapeHtml(item_name) + '</td>' +
            '    <td id="addSalesLineItemQty_' + id + '" class="text-center add_circle font_size14">' + addLineItemQty + '</td>' +
            '    <td name ="addSalesLineItemUnit" id="addSalesLineItemUnit_' + id + '">' + item_Unit + '</td>' +
            '    <td name ="addSalesLineItemPrice" id="addSalesLineItemPrice_' + id + '" class="text-center font_size14">' + itemLineprice + '</td>' +
            '    <td name ="addSalesLineItemDiscount" id="addreturnLineItemDiscount_' + id + '" class="text-center font_size14">' + discount_returnpercentages + '</td>' +
            '    <td name="addSalesLineItemTax" id="addSalesLineItemTax_' + id + '" class="text-center font_size14">' + tax + '</td>' +
            '    <td name ="addSalesLineTotal" id="addSalesLineTotal_' + id + '" class="text-center font_size14">' + updateSalesLineTotal + '</td>' +
            '    <td id="addSalesRemoveLineItem_' + id + '" class="text-center font_size14">' + removeLineItem +
            '    </td>' +
            '    <td name="addSalesLineItemId" id="addSalesLineItemId_' + id + '" data-product-id="' + PosnicPro.escapeHtml($('#returnSalesLineItemId_' + id).attr('data-product-id') || id) + '" data-line-id="' + PosnicPro.escapeHtml($('#returnSalesLineItemId_' + id).attr('data-line-id') || '') + '" style="display:none;">' + id + '</td>' +
            '    <td name="addSalesLineItemCompanyPrice"  id="addSalesLineItemCompanyPrice_' + id + '" style="display:none;">' + company_price + '</td>' +
            '    <td name="addSalesLineItemBarcodeId" id="addSalesLineItemBarcodeId_' + id + '" style="display:none;">' + barcode_id + '</td>' +
            '    <td name="addSalesLineItemSupplier" id="addSalesLineItemSupplier_' + id + '" style="display:none;">' + supplier + '</td>' +
            '    <td name="addSalesLineDiscountPercentage" id="addSalesLineDiscountPercentage_' + id + '" style="display:none;">' + discount_percentage + '</td>' +
            '    <td name="addSalesLineDiscountAmount" id="addSalesLineDiscountAmount_' + id + '" style="display:none;">' + discount_amount + '</td>' +
            '    <td id="returndecreSales_' + id + '" style="display:none;">' + returnqty + '</td>' +
            '    <td id="returnSalesIncreaseDecrease_' + id + '" style="display:none;">' + returnqty + '</td>' +
            '    <td id="adddiscountSign' + id + '" style="display:none;">' + addiscount_sign + '</td>' +
            '    <td name="addSalesLinediscountval" id="addSalesLinediscountval_' + id + '" style="display:none;">' + discount + '</td>' +
            '    <td id="returnitemQuantity_' + id + '" style="display:none;">' + total_quant + '</td>' +
            '    <td id="returnTotal_' + id + '" style="display:none;">0</td>' +
            '    <td name ="addSalesLineItemDiscount" id="addSalesLineItemDiscount_' + id + '" style="display:none;">' + discount + '<span id="discountSign' + id + '">' + addiscount_sign + '</span></td>' +
            '    <td id="addSalesLineItemTaxType_' + id + '" style="display:none;"><span class="badge badge-info-inverse">' + tax_type + '</span></td>' +
            '    <td id="addSalesLineItemSellingPrice_' + id + '" style="display:none;">' + $('#addSalesLineItemSellingPrice_' + id).text() + '</td>' +
            '    <td id="saleCategoryId_' + id + '" style="display:none;">' + category_id + '</td>' +
            '    <td id="saleCategoryName_' + id + '" style="display:none;">' + category_name + '</td>' +
            '    <td id="saleSupplierId_' + id + '" style="display:none;">' + supplier_id + '</td>' +
            '    <td id="saleSupplierName_' + id + '" style="display:none;">' + supplier_name + '</td>' +
            '    <td id="addSalesGstTax_' + id + '" style="display:none;">' + taxGst.toFixed(digits) + '</td>' +
            '    <td id="returnSalesGstTax_' + id + '" style="display:none;">0.00</td>' +
            '    <td id="returnItemChangeQuantityValue_' + id + '" style="display:none;">' + total_quant.toFixed(2) + '</td>' +
            '    <td id="returnSalesDiscount_' + id + '" style="display:none;">' + Math.abs(returnSalesDiscount) + '</td>' +
            '    <td id="returnSalesDiscount' + id + '" style="display:none;">' + Math.abs(returnSalesDiscount) + '</td>' +
            '</tr>';
        if ($('table#sales_new_items_table').find('#touch_row_' + id).length > 0) {
            $('#touch_row_' + id).replaceWith(rowHTMLLine);
            $('#touch_row_' + id).remove();
            $('#sales_new_items_table tbody').prepend(rowHTMLLine);
        } else {
            $('#sales_new_items_table tbody').prepend(rowHTMLLine);
        }
        var $removedRow = $('#touch_row_return_' + id);
        var undoSelector = 'button[data-t-aria-label="lang_move_back_to_sale"]:visible';
        var nextUndo = $removedRow.nextAll('tr:visible').first().find(undoSelector).get(0) ||
            $removedRow.prevAll('tr:visible').first().find(undoSelector).get(0);
        $('#touch_row_return_' + id).remove();
        PosnicPro.sales.addLineTable = $('#sales_return_items_table tbody tr').map(function () {
            var itemid = $(this).find(':nth-child(11)').text();
            return {
                return_total: $('#returnSalesLineTotal_' + itemid).text(),
                return_gst_tax_total: $('#returnSalesGstTax_' + itemid).text(),
                subtotalamount: $('#returnSalesLineItemPrice_' + itemid).text() * $('#returnSalesLineItemQty_' + itemid).text(),
                discountamount: $('#returnSalesDiscount_' + itemid).text() * $('#returnSalesLineItemQty_' + itemid).text()
            };
        }).get();
        var addSalesSubTotal = 0;
        var addSalesGrandTotal = 0;
        var returnSalesGstTax = 0;
        var addSaleLineDiscountTotal = 0;
        for (var i = 0; i < PosnicPro.sales.addLineTable.length; i++) {
            addSalesSubTotal += parseFloat(PosnicPro.sales.addLineTable[i].subtotalamount);
            returnSalesGstTax += parseFloat(PosnicPro.sales.addLineTable[i].return_gst_tax_total);
            addSalesGrandTotal += parseFloat(PosnicPro.sales.addLineTable[i].return_total);
            addSaleLineDiscountTotal += parseFloat(PosnicPro.sales.addLineTable[i].discountamount);
        }
        $('#return_button').removeAttr("disabled");


        addSalesSubTotal = Number(addSalesSubTotal).toFixed(digits);
        $('#refund_subtotal').number(addSalesSubTotal, digits);
        $('#sales_tax_return_value').number(returnSalesGstTax, digits);
        $('.sales_discount_return_value').number(addSaleLineDiscountTotal, digits);
        $('.tax-sales-line-total').number((addSalesSubTotal - returnSalesGstTax), digits);
        PosnicPro.sales.calculation.returnDiscoundCalculation(addSalesGrandTotal);
        var removeCount = PosnicPro.sales.addLineReturnTable = $('#sales_return_items_table tbody tr').map(function () {
            var itemid = $(this).find(':nth-child(11)').text();
            return itemid;
        }).length;
        if (removeCount === 0) {
            $('#extraDisc').text(0);
            $('#extraDisc').editable('setValue', 0);
            $("#save_submit,#check_button").attr("disabled", true);
            $('#sales_return_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="9"><div class="text-center text-dark"> <p class="table_cart_content"><lang class="lang_empty_return">Return Items Order Empty</lang></p></div><img loading="lazy" decoding="async" src="static/images/general/wallet.svg" class="img-fluid sales-cart-image" style="opacity: 0.4;width: 100%;" alt="wallet"></td></tr>');
            var imgHeight = $(window).height() - 500;
            $('.sales-cart-image').height(imgHeight);
        }
        // Removing the focused row can put its neighbour behind the fixed
        // desktop title bar or mobile header. Keep the next undo reachable.
        if (nextUndo && nextUndo.isConnected) {
            nextUndo.focus({ preventScroll: true });
            var bounds = nextUndo.getBoundingClientRect();
            var x = bounds.left + bounds.width / 2;
            if (![bounds.top + 1, bounds.bottom - 1].every(function (y) {
                return nextUndo.contains(document.elementFromPoint(x, y));
            })) {
                nextUndo.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
            }
        }
    },
    removeReturnAllLineRowItems: function () {
        const digits = PosnicPro.sales.extraDiscount?.returnMoney?.digits ?? 2;
        $('#RoundOff').html('');
        $("#save_submit").removeClass("disabled");
        $("#return_button").attr("disabled", true);
        $('#check_button').removeAttr("disabled");
        PosnicPro.sales.addLineTable = $('#sales_new_items_table tbody tr:not(.sales_new_tablerow_content_area)').map(function () {
            var id = $(this).find(':nth-child(9)').text();
            var value_product = $('#returnItemChangeQuantityValue_' + id).text();
            var item_name = $('#addSalesLineItemName_' + id).text();
            var item_Unit = $('#addSalesLineItemUnit_' + id).text();
            var item_quantity = $('#touchsale_item_return_qty' + id).val();
            var item_return_quantity = ($('#returnSalesLineItemQty_' + id).text() !== '') ? $('#returnSalesLineItemQty_' + id).text() : $('#returndecreSales_' + id).text();
            var item_return_all_quantity = parseFloat(item_quantity) + parseFloat(item_return_quantity);
            var itemLineprice = $('#addSalesLineItemPrice_' + id).text();
            var item_price = $('#addSalesLineItemSellingPrice_' + id).text();
            var returnCalculation = item_return_all_quantity * item_price;
            var discountCalculation = parseInt($('#addSalesLineItemDiscount_' + id).text()) * item_return_all_quantity;
            var discount = $('#addSalesLinediscountval_' + id).text();
            var discount_sign = $('#discountSign' + id).text();
            var discount_percentage = $('#addSalesLineDiscountPercentage_' + id).text();
            var tax = $('#addSalesLineItemTax_' + id).text();
            var ordertype = $('#salesOrderType_' + id).text();
            var discount_amount = $('#addSalesLineDiscountAmount_' + id).text();
            var item_id = $('#addSalesLineItemId_' + id).text();
            var barcode_id = $('#addSalesLineItemBarcodeId_' + id).text();
            var company_price = $('#addSalesLineItemCompanyPrice_' + id).text();
            var supplier = $('#addSalesLineItemSupplier_' + id).text();
            var category_id = $('#saleCategoryId_' + id).text();
            var category_name = $('#saleCategoryName_' + id).text();
            var supplier_id = $('#saleSupplierId_' + id).text();
            var supplier_name = $('#saleSupplierName_' + id).text();
            var removeTotal = $('#returnLineTotal_' + id).text();
            var tax_type = $('#addSalesLineItemTaxType_' + id).text();
            if ((discount_amount > 0)) {
                var discount_returnpercentages = '' + discount_sign + '' + discount + '';
            } else {
                var discount_returnpercentages = '' + discount + '' + discount_sign + '';

            }

            var returnSalesDiscount = (discount_amount > 0) ? discount_amount : itemLineprice * (discount_percentage / 100);
            if (discount > "0" && tax > "0" && $('#discountSign' + id).text() !== '%') {
                var addSalesTaxValue = returnCalculation - discountCalculation;
                if (tax_type === "Exc") {
                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var tax_value = (addSalesTaxValue / 100) * parseFloat(TaxValue);
                    var updateSalesLineTotal = parseFloat(addSalesTaxValue) + parseFloat(tax_value);
                    var taxGst = tax_value;
                } else {

                    updateSalesLineTotal = addSalesTaxValue;
                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * item_quantity;
                    var inclusive_discount = parseFloat($('#addSalesLineItemDiscount_' + id).text()) * item_quantity;
                    var calculate_inclucive_price = inclusive_price - inclusive_discount;
                    var taxGst = (calculate_inclucive_price / 100) * TaxValue;
                    updateSalesLineTotal = calculate_inclucive_price + taxGst;
                }
            } else if (discount > "0" && tax > "0" && $('#discountSign' + id).text() === '%') {
                var discountValue = parseFloat($('#addSalesLineItemDiscount_' + id).text());
                var discountPercentageCalculation = returnCalculation - (returnCalculation * (discountValue / 100));
                if (tax_type === "Exc") {
                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var updateSalesLineTotal = discountPercentageCalculation + (discountPercentageCalculation / 100) * TaxValue;
                    var taxGst = (discountPercentageCalculation / 100) * TaxValue;
                } else {
                    updateSalesLineTotal = discountPercentageCalculation;
                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * item_quantity;
                    var inclusive_price_cal = (inclusive_price - (inclusive_price * (discountValue / 100)));
                    var taxGst = (inclusive_price_cal / 100) * TaxValue;
                }

            } else {

                if (tax_type === "Exc") {
                    var Tax = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var Tax_value = (Tax / 100) * parseFloat(returnCalculation);
                    updateSalesLineTotal = parseFloat(returnCalculation) - parseFloat(discountCalculation) + parseFloat(Tax_value);
                    var taxGst = parseFloat(Tax_value);
                } else {
                    updateSalesLineTotal = returnCalculation;
                    var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * item_quantity;
                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var taxGst = (inclusive_price / 100) * TaxValue;
                }

            }

            updateSalesLineTotal = Number(updateSalesLineTotal).toFixed(digits);
            item_Unit = (typeof (item_Unit) != "undefined" && item_Unit !== null) ? item_Unit : "qty";
            $('#addSalesLineTotal_' + id).text(updateSalesLineTotal);
            var rowHTMLLine = '<tr id="touch_row_return_' + id + '" class="touch-sales-hover-effect border-top pt-3"> ' +
                '    <td id="returnSalesLineItemName_' + id + '" class="font_size14" width="30%">' + PosnicPro.escapeHtml(item_name) + '</td>' +
                '    <td id="returnSalesLineItemQty_' + id + '" class="text-center font_size14">' + item_return_all_quantity + '</td>' +
                '    <td name ="returnSalesLineItemUnit" id="returnSalesLineItemUnit_' + id + '">' + item_Unit + '</td>' +
                '    <td id="returnSalesLineItemPrice_' + id + '" class="text-center font_size14">' + itemLineprice + '</td>' +
                '    <td id="returnLineItemDiscount_' + id + '" class="text-center font_size14">' + discount_returnpercentages + '</td>' +
                '    <td id="returnSalesLineItemTax_' + id + '" class="text-center font_size14">' + tax + '</td>' +
                '    <td id="returnSalesLineTotal_' + id + '" class="text-center font_size14">' + updateSalesLineTotal + '</td>' +
                '    <td class="text-center"></td>' +
                '    <td id="returnsalesOrderType_' + id + '" style="display:none;">' + ordertype + '</td>' +
                '    <td id="returnSalesLineDiscountAmount_' + id + '" style="display:none;">' + discount_amount + '</td>' +
                '    <td id="returnSalesLineItemId_' + id + '" data-product-id="' + PosnicPro.escapeHtml($('#addSalesLineItemId_' + id).attr('data-product-id') || item_id) + '" data-line-id="' + PosnicPro.escapeHtml($('#addSalesLineItemId_' + id).attr('data-line-id') || '') + '" style="display:none;">' + item_id + '</td>' +
                '    <td id="returnSalesLineItemBarcodeId_' + id + '" style="display:none;">' + barcode_id + '</td>' +
                '    <td id="returnSalesLineItemCompanyPrice_' + id + '" style="display:none;">' + company_price + '</td>' +
                '    <td id="addSalesLineItemSupplier_' + id + '" style="display:none;">' + supplier + '</td>' +
                '    <td id="returnRemoveInLineTotal_' + id + '" style="display:none;">' + removeTotal + '</td>' +
                '    <td id="rediscountSign' + id + '" style="display:none;">' + discount_sign + '</td>' +
                '    <td name="reSalesLinediscountval" id="reSalesLinediscountval' + id + '" style="display:none;">' + discount + '</td>' +
                '    <td name="reSalesLineDiscountPercentage" id="reSalesLineDiscountPercentage_' + id + '" style="display:none;">' + discount_percentage + '</td>' +
                '    <td class="text-center"><button type="button" class="btn-success-rgba mb-1" onclick="PosnicPro.sales.quantity.removeReturnLineRowItems(\'' + id + '\');" aria-label="Move back to sale" data-t-aria-label="lang_move_back_to_sale"><i class="feather icon-arrow-left-circle"></i></button></td>' +
                '    <td id="value_item' + id + '" style="display:none;">' + value_product + '</td>' +
                '    <td id="returnSalesLineItemTaxType_' + id + '" style="display:none;"><span class="badge badge-info-inverse">' + tax_type + '</span></td>' +
                '    <td id="addSalesLineItemSellingPrice_' + id + '" style="display:none;">' + item_price + '</td>' +
                '    <td id="saleCategoryId_' + id + '" style="display:none;">' + category_id + '</td>' +
                '    <td id="saleCategoryName_' + id + '" style="display:none;">' + category_name + '</td>' +
                '    <td id="saleSupplierId_' + id + '" style="display:none;">' + supplier_id + '</td>' +
                '    <td id="saleSupplierName_' + id + '" style="display:none;">' + supplier_name + '</td>' +
                '    <td id="returnSalesLineItemDiscount_' + id + '" style="display:none;">' + discount + '<span id="discountSign' + id + '">' + discount_sign + '</td>' +
                '    <td id="returnSalesGstTax_' + id + '" style="display:none;">' + taxGst.toFixed(digits) + '</td>' +
                '    <td id="returnSalesDiscount_' + id + '" style="display:none;">' + Math.abs(returnSalesDiscount) + '</td>' +
                '</tr>';
            if ($('table#sales_return_items_table').find('#touch_row_return_' + id).length > 0) {
                $('#touch_row_return_' + id).replaceWith(rowHTMLLine);
                $('#touch_row_return_' + id).remove();
                $('#sales_return_items_table tbody').prepend(rowHTMLLine);
            } else {
                $('#sales_return_items_table tbody').prepend(rowHTMLLine);
            }
        }).get();
        PosnicPro.sales.addLineTable = $('#sales_new_items_table tbody tr:not(.sales_new_tablerow_content_area)').map(function () {
            var itemid = $(this).find(':nth-child(9)').text();
            return {
                return_total: $('#returnSalesLineTotal_' + itemid).text(),
                id: itemid
            };
        }).get();
        for (var i = 0; i < PosnicPro.sales.addLineTable.length; i++) {
            $('#touch_row_' + PosnicPro.sales.addLineTable[i].id).remove();
            $('table#sales_return_items_table tr#sales_new_tablerow_content_area').remove();
            $("#sales_new_items_table tbody tr").remove();
            $('#sales_new_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="8"><div class="text-center text-dark"> <p class="table_cart_content"><lang class="lang_sale_empty">Sale Order Empty</lang></p></div><img loading="lazy" decoding="async" src="static/images/general/wallet.svg" class="img-fluid sales-cart-image" style="opacity: 0.4;width: 100%;" alt="wallet"></td></tr>');
            var imgHeight = $(window).height() - 500;
            $('.sales-cart-image').height(imgHeight);
        }

        PosnicPro.sales.addLineReturnTable = $('#sales_return_items_table tbody tr').map(function () {
            var itemid = $(this).find(':nth-child(11)').text();
            return {
                return_total: $('#returnSalesLineTotal_' + itemid).text(),
                return_gst_tax_total: $('#returnSalesGstTax_' + itemid).text(),
                subtotalamount: $('#returnSalesLineItemPrice_' + itemid).text() * $('#returnSalesLineItemQty_' + itemid).text(),
                discountamount: $('#returnSalesDiscount_' + itemid).text() * $('#returnSalesLineItemQty_' + itemid).text()
            };
        }).get();
        var addSalesSubTotal = 0;
        var addSalesGrandTotal = 0;
        var addSaleLineDiscountTotal = 0;
        var returnSalesGstTax = 0;
        for (var i = 0; i < PosnicPro.sales.addLineReturnTable.length; i++) {
            addSalesSubTotal += parseFloat(PosnicPro.sales.addLineReturnTable[i].subtotalamount);
            returnSalesGstTax += parseFloat(PosnicPro.sales.addLineReturnTable[i].return_gst_tax_total);
            addSalesGrandTotal += parseFloat(PosnicPro.sales.addLineReturnTable[i].return_total);
            addSaleLineDiscountTotal += parseFloat(PosnicPro.sales.addLineReturnTable[i].discountamount);
        }

        addSalesSubTotal = Number(addSalesSubTotal).toFixed(digits);
        $('#refund_subtotal').number(addSalesSubTotal, digits);
        $('#sales_tax_return_value').number(returnSalesGstTax, digits);
        $('.sales_discount_return_value').number(addSaleLineDiscountTotal, digits);
        $('.tax-sales-line-total').number((addSalesSubTotal - returnSalesGstTax), digits);
        PosnicPro.sales.calculation.returnDiscoundCalculation(addSalesGrandTotal);
        if (PosnicPro.sales.EditRecentSaleParams.payment_pending > 0) {
            $('#check_button').attr('disabled', true);
        } else {
            $('#check_button').attr('disabled', false);
        }
    },
    //    return sale add new line of return table    
    returnSaleLineItem: function (id) {
        var item_name = $('#addSalesLineItemName_' + id).text();
        var item_quantity = $('#returndecreSales_' + id).text();
        var item_price = $('#addSalesLineItemPrice_' + id).text();
        var item_unit = $('#addSalesLineItemUnit_' + id).text();
        var itemLineprice = $('#addSalesLineItemSellingPrice_' + id).text();
        var discount = $('#addSalesLinediscountval_' + id).text();
        var discount_sign = $('#discountSign' + id).text();

        var tax = $('#addSalesLineItemTax_' + id).text();
        var tax_type = $('#addSalesLineItemTaxType_' + id).text();
        var ordertype = $('#salesOrderType_' + id).text();
        var discount_amount = $('#addSalesLineDiscountAmount_' + id).text();
        var item_id = $('#addSalesLineItemId_' + id).text();
        var barcode_id = $('#addSalesLineItemBarcodeId_' + id).text();
        var company_price = $('#addSalesLineItemCompanyPrice_' + id).text();
        var supplier = $('#addSalesLineItemSupplier_' + id).text();
        var category_id = $('#saleCategoryId_' + id).text();
        var category_name = $('#saleCategoryName_' + id).text();
        var supplier_id = $('#saleSupplierId_' + id).text();
        var supplier_name = $('#saleSupplierName_' + id).text();
        var removeTotal = $('#returnLineTotal_' + id).text();
        var lineTotal = $('#returnTotal_' + id).text();
        var return_sales_gst_tax = $('#returnSalesGstTax_' + id).text();
        var returnSalesDiscount = parseFloat($('#returnSalesDiscount_' + id).text());
        var value_product = $('#touchsale_item_return_qty' + id).val();
        if ((discount_amount > 0)) {
            var discount_percentages = '' + discount_sign + '' + discount + '';
        } else {
            var discount_percentages = '' + discount + '' + discount_sign + '';

        }
        item_unit = (typeof (item_unit) != "undefined" && item_unit !== null) ? item_unit : "qty";
        var rowHTMLLine = '<tr id="touch_row_return_' + id + '" class="touch-sales-hover-effect border-top pt-3"> ' +
            '    <td id="returnSalesLineItemName_' + id + '" class="font_size14" width="30%">' + PosnicPro.escapeHtml(item_name) + '</td>' +
            '    <td id="returnSalesLineItemQty_' + id + '" class="text-center font_size14">' + item_quantity + '</td>' +
            '    <td id="returnSalesLineItemUnit_' + id + '" class="text-center font_size14">' + item_unit + '</td>' +
            '    <td id="returnSalesLineItemPrice_' + id + '" class="text-center font_size14">' + item_price + '</td>' +
            '    <td id="returnLineItemDiscount_' + id + '" class="text-center font_size14">' + discount_percentages + '</td>' +
            '    <td id="returnSalesLineItemTax_' + id + '" class="text-center font_size14">' + tax + '</td>' +
            '    <td id="returnSalesLineTotal_' + id + '" class="text-center font_size14">' + lineTotal + '</td>' +
            '    <td class="text-center"></td>' +
            '    <td id="returnsalesOrderType_' + id + '" style="display:none;">' + ordertype + '</td>' +
            '    <td id="returnSalesLineDiscountAmount_' + id + '" style="display:none;">' + discount_amount + '</td>' +
            '    <td id="returnSalesLineItemId_' + id + '" data-product-id="' + PosnicPro.escapeHtml($('#addSalesLineItemId_' + id).attr('data-product-id') || item_id) + '" data-line-id="' + PosnicPro.escapeHtml($('#addSalesLineItemId_' + id).attr('data-line-id') || '') + '" style="display:none;">' + item_id + '</td>' +
            '    <td id="returnSalesLineItemBarcodeId_' + id + '" style="display:none;">' + barcode_id + '</td>' +
            '    <td id="returnSalesLineItemCompanyPrice_' + id + '" style="display:none;">' + company_price + '</td>' +
            '    <td id="addSalesLineItemSupplier_' + id + '" style="display:none;">' + supplier + '</td>' +
            '    <td id="returnRemoveInLineTotal_' + id + '" style="display:none;">' + removeTotal + '</td>' +
            '    <td id="currentLineItemTotal_' + id + '" style="display:none;">' + lineTotal + '</td>' +
            '    <td id="rediscountSign' + id + '" style="display:none;">' + discount_sign + '</td>' +
            '    <td name="reSalesLinediscountval" id="reSalesLinediscountval' + id + '" style="display:none;">' + discount + '</td>' +
            '    <td class="text-center"><button type="button" class="btn-success-rgba mb-1" onclick="PosnicPro.sales.quantity.removeReturnLineRowItems(\'' + id + '\');" aria-label="Move back to sale" data-t-aria-label="lang_move_back_to_sale"><i class="feather icon-arrow-left-circle"></i></button></td>' +
            '    <td id="value_item' + id + '" style="display:none;">' + value_product + '</td>' +
            '    <td id="returnSalesLineItemTaxType_' + id + '" style="display:none;"><span class="badge badge-info-inverse">' + tax_type + '</span></td>' +
            '    <td id="addSalesLineItemSellingPrice_' + id + '" style="display:none;">' + itemLineprice + '</td>' +
            '    <td id="saleCategoryId_' + id + '" style="display:none;">' + category_id + '</td>' +
            '    <td id="saleCategoryName_' + id + '" style="display:none;">' + category_name + '</td>' +
            '    <td id="saleSupplierId_' + id + '" style="display:none;">' + supplier_id + '</td>' +
            '    <td id="returnSalesLineItemDiscount_' + id + '" style="display:none;">' + discount + '<span id="discountSign' + id + '">' + discount_sign + '</td>' +
            '    <td id="saleSupplierName_' + id + '" style="display:none;">' + supplier_name + '</td>' +
            '    <td id="returnSalesGstTax_' + id + '" style="display:none;">' + return_sales_gst_tax + '</td>' +
            '    <td id="returnSalesDiscount_' + id + '" style="display:none;">' + Math.abs(returnSalesDiscount) + '</td>' +
            '    <td id="returnSalesDiscount' + id + '" style="display:none;">' + Math.abs(returnSalesDiscount) + '</td>' +
            '    <td id="reSalesLineDiscountPercentage_' + id + '" name="reSalesLineDiscountPercentage" style="display:none;">' + discount + '</td>' +
            '</tr>';
        if ($('table#sales_return_items_table').find('#touch_row_return_' + id).length > 0) {
            $('#touch_row_return_' + id).replaceWith(rowHTMLLine);
            $('#touch_row_return_' + id).remove();
            $('#sales_return_items_table tbody').prepend(rowHTMLLine);
        } else {
            $('#sales_return_items_table tbody').prepend(rowHTMLLine);
        }
    },
    returntextOnChange: function (id) {
        var available_quantity = $('#returnItemChangeQuantityValue_' + id).text();
        var ItemQty = $('#touchsale_item_return_qty' + id).val();

        if (PosnicPro.sales.SaleAction === 'return') {
            if (parseFloat(available_quantity) < parseFloat(ItemQty)) {
                var qtyupdate = $('#returnItemChangeQuantityValue_' + id).text();
                $('#touchsale_item_return_qty' + id).val(qtyupdate);
                PosnicPro.sales.quantity.retrunlineItemCalculation(id, qtyupdate);
                $('#touch_row_return_' + id).remove();
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_some_items_are_out_of_stock', 'Some items are out of stock.'));
                return false;
            } else {
                var total_qty = available_quantity - ItemQty;
                $('#touchsale_item_return_qty' + id).val(total_qty);
                $('#returndecreSales_' + id).text(ItemQty);

            }
            PosnicPro.sales.returnitemSalesLineTable = $('#sales_return_items_table tbody tr').map(function () {
                var itemid = $(this).find(':nth-child(11)').text();
                return {
                    totalPrice: $('#returnSalesLineTotal_' + itemid).text()
                };
            }).get();
            var returnSalesGstTax = 0;
            for (var i = 0; i < PosnicPro.sales.returnitemSalesLineTable.length; i++) {
                returnSalesGstTax += parseFloat(PosnicPro.sales.returnitemSalesLineTable[i].totalPrice);
            }

            if (returnSalesGstTax === 0) {
                $("#save_submit,#check_button").attr("disabled", true);
                $('#sales_return_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="9"><div class="text-center text-dark"> <p class="table_cart_content"><lang class="lang_empty_return">Return Items Order Empty</lang></p></div></td></tr>');
            } else {
                $('table#sales_return_items_table tr#sales_new_tablerow_content_area').remove();
                $("#save_submit,#check_button").removeAttr("disabled");
            }

            PosnicPro.sales.quantity.retrunlineItemCalculation(id, ItemQty);

        }
    },
    retrunlineItemCalculation: function (id, total_qty) {
        const digits = PosnicPro.sales.extraDiscount?.returnMoney?.digits ?? 2;
        $('#RoundOff').html('');
        var item_quantity = $('#touchsale_item_return_qty' + id).val();
        var updatePrice = parseFloat($('#addSalesLineItemSellingPrice_' + id).text()) * item_quantity;
        var PriceDiscount = parseFloat($('#addSalesLineItemDiscount_' + id).text()) * item_quantity;
        var tax = parseFloat($('#addSalesLineItemTax_' + id).text()) * item_quantity;
        var updateReturnPrice = parseFloat($('#addSalesLineItemSellingPrice_' + id).text()) * total_qty;
        var PriceReturnDiscount = parseFloat($('#addSalesLineItemDiscount_' + id).text()) * total_qty;
        var taxReturn = parseFloat($('#addSalesLineItemTax_' + id).text()) * total_qty;
        var discount = $('#addSalesLinediscountval_' + id).text();
        var tax_type = $('#addSalesLineItemTaxType_' + id).text();
        var updateSalesLineTotal;
        var updateReturnSalesLineTotal;
        var taxGst = 0;
        var taxReturnGst = 0;
        if (item_quantity > 0) {
            if (PriceDiscount > 0 && tax > 0 && $('#discountSign' + id).text() !== '%') {
                var addSalesTaxValue = updatePrice - PriceDiscount;
                var returnSalesTaxValue = updateReturnPrice - PriceReturnDiscount;
                if (tax_type === 'Exc') {
                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var tax_value = (addSalesTaxValue / 100) * parseFloat(TaxValue);
                    updateSalesLineTotal = addSalesTaxValue + tax_value;
                    var return_tax_value = (returnSalesTaxValue / 100) * parseFloat(TaxValue);
                    updateReturnSalesLineTotal = returnSalesTaxValue + return_tax_value;
                    taxGst = tax_value;
                    taxReturnGst = return_tax_value;
                } else {
                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var inclusive_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * item_quantity;
                    var inclusive_price_value = inclusive_price - PriceDiscount;
                    updateSalesLineTotal = inclusive_price_value + (inclusive_price_value / 100) * TaxValue;
                    var inclusive_return_price = parseFloat($('#addSalesLineItemPrice_' + id).text()) * total_qty;
                    var inclusive_return_price_value = inclusive_return_price - PriceReturnDiscount;
                    updateReturnSalesLineTotal = inclusive_return_price_value + (inclusive_return_price_value / 100) * TaxValue;
                    taxGst = (inclusive_price_value / 100) * TaxValue;
                    taxReturnGst = (inclusive_return_price_value / 100) * TaxValue;
                }
            } else if (PriceDiscount > 0 && tax > 0 || PriceDiscount > 0 && tax === 0 && $('#discountSign' + id).text() === '%') {
                var Discount_amount_value = (discount / 100) * parseFloat(updatePrice);
                var Bal_discounamt = updatePrice - Discount_amount_value;
                var Discount_value = (discount / 100) * parseFloat(updateReturnPrice);
                var returnSalesTaxValue = updateReturnPrice - Discount_value;
                if (tax_type === 'Exc') {
                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var tax_value = (TaxValue / 100) * parseFloat(Bal_discounamt);
                    updateSalesLineTotal = Bal_discounamt + tax_value;
                    var return_tax_value = (TaxValue / 100) * parseFloat(returnSalesTaxValue);
                    updateReturnSalesLineTotal = returnSalesTaxValue + return_tax_value;
                    taxGst = tax_value;
                    taxReturnGst = return_tax_value;
                } else {
                    updateSalesLineTotal = Bal_discounamt;
                    updateReturnSalesLineTotal = returnSalesTaxValue;

                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var taxSalesPrice = parseFloat($('#addSalesLineItemPrice_' + id).text()) * item_quantity;
                    var taxReturnPrice = parseFloat($('#addSalesLineItemPrice_' + id).text()) * total_qty;
                    var taxSalesGst = taxSalesPrice - (taxSalesPrice * (discount / 100));
                    taxGst = (taxSalesGst / 100) * TaxValue;
                    var taxReturnGst = taxReturnPrice - (taxReturnPrice * (discount / 100));
                    taxReturnGst = (taxReturnGst / 100) * TaxValue;
                }
            } else {

                if (tax_type === 'Exc') {
                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var tax_value = (TaxValue / 100) * parseFloat(updatePrice);
                    updateSalesLineTotal = updatePrice - PriceDiscount + tax_value;
                    var tax_value = (TaxValue / 100) * parseFloat(updateReturnPrice);
                    updateReturnSalesLineTotal = updateReturnPrice - PriceReturnDiscount + tax_value;

                    taxGst = (updatePrice / 100) * TaxValue;
                    taxReturnGst = (updateReturnPrice / 100) * TaxValue;
                } else {

                    var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                    var taxSalesPrice = parseFloat($('#addSalesLineItemPrice_' + id).text()) * item_quantity;
                    var taxReturnPrice = parseFloat($('#addSalesLineItemPrice_' + id).text()) * total_qty;
                    taxGst = (taxSalesPrice / 100) * TaxValue;
                    taxReturnGst = (taxReturnPrice / 100) * TaxValue;

                    if (PriceDiscount > 0) {
                        updateSalesLineTotal = updatePrice - PriceDiscount;
                        updateReturnSalesLineTotal = updateReturnPrice - PriceReturnDiscount;
                    } else {
                        updateSalesLineTotal = updatePrice;
                        updateReturnSalesLineTotal = updateReturnPrice;
                    }
                }
            }
        } else {
            var salesQuantityValue = $('#returnItemChangeQuantityValue_' + id).text();
            if (parseFloat(salesQuantityValue) === parseFloat(total_qty)) {
                $('#touch_row_' + id).hide();
                var ReturnPriceValue = parseFloat($('#addSalesLineItemPrice_' + id).text());
                var ReturnDiscountValue = parseFloat($('#addSalesLineItemDiscount_' + id).text());
                var ReturnSignValue = $('#discountSign' + id).text();
                var ReturnTaxValue = parseFloat($('#addSalesLineItemTax_' + id).text());
                var returnPrice = ReturnPriceValue * total_qty;
                if (ReturnSignValue === '%') {
                    var returnAmount = returnPrice - (returnPrice * (ReturnDiscountValue / 100));
                } else {
                    var returnAmount = returnPrice - (ReturnDiscountValue * total_qty);
                }
                updateReturnSalesLineTotal = returnAmount + (returnAmount / 100) * ReturnTaxValue;
                taxReturnGst = ((returnAmount / 100) * ReturnTaxValue);
            } else {
                var ReturnPriceValue = parseFloat($('#returnSalesLineItemPrice_' + id).text());
                var ReturnDiscountValue = parseFloat($('#returnSalesLineItemDiscount_' + id).text());
                var ReturnSignValue = $('#discountSign' + id).text();
                var ReturnTaxValue = parseFloat($('#returnSalesLineItemTax_' + id).text());
                var returnPrice = ReturnPriceValue * total_qty;
                if (ReturnSignValue === '%') {
                    var returnAmount = returnPrice - (returnPrice * (ReturnDiscountValue / 100));
                } else {
                    var returnAmount = returnPrice - (ReturnDiscountValue * total_qty);
                }
                updateReturnSalesLineTotal = returnAmount + (returnAmount / 100) * ReturnTaxValue;
                taxReturnGst = ((returnAmount / 100) * ReturnTaxValue);
            }
        }

        $('#addSalesGstTax_' + id).text(taxGst.toFixed(digits));
        $('#returnSalesGstTax_' + id).text(taxReturnGst.toFixed(digits));
        updateSalesLineTotal = Number(updateSalesLineTotal).toFixed(digits);
        $('#addSalesLineTotal_' + id).text(updateSalesLineTotal);
        updateReturnSalesLineTotal = Number(updateReturnSalesLineTotal).toFixed(digits);
        $('#returnTotal_' + id).text(updateReturnSalesLineTotal);
        PosnicPro.sales.quantity.returnSaleLineItem(id);
        PosnicPro.sales.addLineTable = $('#sales_return_items_table tbody tr').map(function () {
            var itemid = $(this).find(':nth-child(11)').text();
            return {
                return_total: $('#returnSalesLineTotal_' + itemid).text(),
                return_gst_tax_total: $('#returnSalesGstTax_' + itemid).text(),
                subtotalamount: $('#returnSalesLineItemPrice_' + itemid).text() * $('#returnSalesLineItemQty_' + itemid).text(),
                discountamount: $('#returnSalesDiscount_' + itemid).text() * $('#returnSalesLineItemQty_' + itemid).text()
            };
        }).get();
        var addSalesSubTotal = 0;
        var addSalesGrandTotal = 0;
        var addSaleLineDiscountTotal = 0;
        var returnSalesGstTax = 0;
        for (var i = 0; i < PosnicPro.sales.addLineTable.length; i++) {
            addSalesSubTotal += parseFloat(PosnicPro.sales.addLineTable[i].subtotalamount);
            returnSalesGstTax += parseFloat(PosnicPro.sales.addLineTable[i].return_gst_tax_total);
            addSalesGrandTotal += parseFloat(PosnicPro.sales.addLineTable[i].return_total);
            addSaleLineDiscountTotal += parseFloat(PosnicPro.sales.addLineTable[i].discountamount);
        }
        addSalesSubTotal = Number(addSalesSubTotal).toFixed(digits);
        $('#refund_subtotal').number(addSalesSubTotal, digits);
        PosnicPro.sales.calculation.returnDiscoundCalculation(addSalesGrandTotal);
        $('#sales_tax_return_value').number(returnSalesGstTax, digits);
        $('.sales_discount_return_value').number(addSaleLineDiscountTotal, digits);

        PosnicPro.sales.return_remove = 'increment';
        $('.tax-sales-line-total').number((addSalesSubTotal - returnSalesGstTax), digits);

        if (total_qty === 0) {
            $('#touch_row_return_' + id).hide();
        }

        var rightTableCount = PosnicPro.sales.addLineTable = $('#sales_return_items_table tbody tr').map(function () {
            var itemid = $(this).find(':nth-child(11)').text();
            return {
                count: $('#returnSalesLineItemQty_' + itemid).text()
            };
        }).get();
        var removeRightcount = 0;
        for (var i = 0; i < rightTableCount.length; i++) {
            removeRightcount += parseFloat(rightTableCount[i].count);
        }
        if (removeRightcount === 0) {
            $('#sales_return_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="9"><div class="text-center text-dark"> <p class="table_cart_content"><lang class="lang_empty_return">Return Items Order Empty</lang></p></div><img loading="lazy" decoding="async" src="static/images/general/wallet.svg" class="img-fluid sales-cart-image" style="opacity: 0.4;width: 100%;" alt="wallet"></td></tr>');
            var imgHeight = $(window).height() - 500;
            $('.sales-cart-image').height(imgHeight);
        }

        var leftTableCount = PosnicPro.sales.addLineTable = $('#sales_new_items_table tbody tr').map(function () {
            var itemid = $(this).find(':nth-child(8)').text();
            return {
                count: $('#touchsale_item_return_qty' + itemid).val()
            };
        }).get();
        var removecount = 0;
        for (var i = 0; i < leftTableCount.length; i++) {
            removecount += parseFloat(leftTableCount[i].count);
        }
        if (removecount === 0) {
            $('#sales_new_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="8"><div class="text-center text-dark"> <p class="table_cart_content"><lang class="lang_sale_empty">Sale Order Empty</lang> </p></div><img loading="lazy" decoding="async" src="static/images/general/wallet.svg" class="img-fluid sales-cart-image" style="opacity: 0.4;width: 100%;" alt="wallet"></td></tr>');
            var imgHeight = $(window).height() - 500;
            $('.sales-cart-image').height(imgHeight);
            $("#save_submit").removeClass("disabled");
            $("#return_button").attr("disabled", true);
            $('#check_button').removeAttr("disabled");
        }

    },

    // return +/- quantity calculations
    qtyreturnDecrease: function (id, action) {
        var oldValue = $('#touchsale_item_return_qty' + id).val();
        var addSalesLineItemUnit = $('#addSalesLineItemUnit_' + id).text();
        $('#returnSalesLineItemUnit_' + id).text(addSalesLineItemUnit);
        var value;
        var sale_qty;
        if (action === 0) {
            PosnicPro.sales.return_remove = 'increment';
            $('table#sales_return_items_table tr#sales_new_tablerow_content_area').remove();
            $("#save_submit,#check_button").removeAttr("disabled");

            var checkValue = (parseFloat(oldValue));
            sale_qty = (Number.isInteger(checkValue) === false) ? parseFloat(oldValue) - 0.01 : parseFloat(oldValue) - 1;
            sale_qty = (Number.isInteger(value) === false) ? sale_qty.toFixed(2) : sale_qty;

            var return_mode = ($('#returnItemChangeQuantityValue_' + id).text() !== '') ? $('#returnItemChangeQuantityValue_' + id).text() : 0;
            var total_qty = return_mode - sale_qty;
            total_qty = (Number.isInteger(total_qty) === false) ? total_qty.toFixed(2) : total_qty.toFixed(2);
            $('#returndecreSales_' + id).text(total_qty);

            $('#touchsale_item_return_qty' + id).val(sale_qty);
            $('#returnitemQuantity_' + id).text(sale_qty);
            var decrementValue = $('#returnSalesIncreaseDecrease_' + id).text();
            var totalDecrementQuantity = parseFloat(decrementValue) + parseFloat(sale_qty);
            $('#returnSalesIncreaseDecrease_' + id).text(totalDecrementQuantity);
        } else {
            $("#save_submit,#check_button").removeAttr("disabled");
            var checkValue = (parseFloat(oldValue));
            value = (Number.isInteger(checkValue) === false) ? parseFloat(oldValue) + 0.01 : parseFloat(oldValue) + 1;
            value = (Number.isInteger(value) === false) ? value.toFixed(2) : value.toFixed(2);
            var return_mode = ($('#returnItemChangeQuantityValue_' + id).text() !== '') ? $('#returnItemChangeQuantityValue_' + id).text() : 0;
            var total_qty = return_mode - value;
            total_qty = (Number.isInteger(total_qty) === false) ? total_qty.toFixed(2) : total_qty;
            if (parseFloat(return_mode) < parseFloat(value)) {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_no_items_are_in_stock', 'No items are in stock.'));
                $('#touchsale_item_qty' + id).val(return_mode);
                return false;
            }
            $('#returndecreSales_' + id).text(total_qty);
            var incrementValue = $('#returnSalesIncreaseDecrease_' + id).text();
            var sale_plus_qty = 1;
            var totalIncrementQuantity = parseInt(incrementValue) - parseInt(sale_plus_qty);
            $('#returnSalesIncreaseDecrease_' + id).text(totalIncrementQuantity);
            $('#touchsale_item_return_qty' + id).val(value);
            $('table#sales_return_items_table tr#sales_new_tablerow_content_area').remove();
            if ($('#returnSalesLineItemQty_' + id).text() === "1") {
                $('#returnTotal_' + id).text('0');
            }
        }
        PosnicPro.sales.quantity.retrunlineItemCalculation(id, total_qty);
        if (PosnicPro.sales.EditRecentSaleParams.payment_pending > 0) {
            $('#check_button').attr('disabled', true);
        } else {
            $('#check_button').attr('disabled', false);
        }
    }
};
/**********  END SALES QUANTITY FUNCTION *********/

/**********  START - SALES CALCULATION FUNCTION *********/

/*
 * Document-level charges on a sale (owner spec): parcel / service /
 * delivery fees, named, after the item math. Toggle-gated for NEW sales;
 * a sale that already carries charges (or one born from a quote) is
 * always manageable - features never lock existing data.
 */
/*
 * Inline cell editing on the cart (owner spec): double-click Price, Disc
 * or Tax; Enter or focus-out asks ONE clear question - only this sale, or
 * update the item record too. Price and tax ride the price_override rail,
 * discounts ride discount_apply, and "update item" needs item write on
 * the server as well.
 */
/*
 * Whole-line editor (owner ask): the pencil on each cart row opens ONE
 * popup with price, qty, discount and tax together - one approval, one
 * save, instead of three double-click edits when a queue is waiting.
 * Same rails the per-cell editor used: the sale_quick_edit toggle, the ACL perms with
 * a manager-PIN fallback, and items/quickPatch when the item record
 * should learn the change. JS-built and body-appended, the only modal
 * pattern that has never broken here.
 */
PosnicPro.sales.lineEdit = {
    _id: null,
    open: function (itemId) {
        if (PosnicPro.local.get('sale_quick_edit') === 'disable') { return; }
        var go = function (approval) {
            PosnicPro.sales.lineEdit._priceApprovalToken = approval && approval.approval_token;
            PosnicPro.sales.lineEdit._priceScope = approval && JSON.stringify([
                PosnicPro.local.get('userid'), PosnicPro.local.get('branch_id_set'), PosnicPro.sales.orderRequestId()
            ]);
            PosnicPro.sales.lineEdit._show(itemId);
        };
        if (PosnicPro.posCan && !(PosnicPro.posCan('price_override') && PosnicPro.posCan('discount_apply'))) {
            PosnicPro.requireManagerApproval('price_override',
                { prompt: 'Editing a line needs a manager\'s approval.' }, go);
            return;
        }
        go();
    },
    _show: function (id) {
        PosnicPro.sales.lineEdit._id = id;
        if (!$('#sale_line_edit').length) {
            $('body').append(
                '<div class="modal fade" id="sale_line_edit" tabindex="-1" role="dialog" aria-hidden="true">'
                + '<div class="modal-dialog modal-dialog-centered" role="document"><div class="modal-content">'
                /*
                 * No inline colours here. The theme paints .modal-header with
                 * the primary colour and sets a CONTRASTING title and close to
                 * match - but an inline style carrying !important beats even
                 * that, which is exactly how this dialog ended up with black
                 * text on a blue bar. Let the theme do its job.
                 */
                + '<div class="modal-header"><h5 class="modal-title" id="sale_line_edit_name"><lang class="lang_edit_line">Edit line</lang></h5>'
                + '<button type="button" class="close" data-dismiss="modal" aria-label="Close" data-t-aria-label="lang_close_title"><span aria-hidden="true">&times;</span></button></div>'
                + '<div class="modal-body pb-2">'
                + '<div class="form-row">'
                + '<div class="form-group col-6"><label class="le-label" id="le_price_label"><lang class="lang_price_title">Price</lang></label><input type="number" min="0" step="any" class="form-control text-right" id="le_price"></div>'
                + '<div class="form-group col-6"><label class="le-label"><lang class="lang_quantity">Quantity</lang></label><input type="number" min="0" step="any" class="form-control text-right" id="le_qty"></div>'
                + '<div class="form-group col-6"><label class="le-label"><lang class="lang_discount_title">Discount</lang></label>'
                + '<div class="input-group"><div class="input-group-prepend"><button type="button" class="btn btn-outline-secondary" id="le_disc_mode" title="Tap to switch amount / percent" data-t-title="lang_tap_to_switch_amount_percent">%</button></div>'
                + '<input type="number" min="0" step="any" class="form-control text-right" id="le_disc"></div></div>'
                + '<div class="form-group col-6" id="le_tax_group"><label class="le-label"><lang class="lang_tax_2">Tax %</lang></label><input type="number" min="0" max="100" step="any" class="form-control text-right" id="le_tax"></div>'
                + '</div>'
                + '<small class="text-muted">"Sale + update item" also writes the change back to the item record for every future sale.</small>'
                + '</div>'
                + '<div class="modal-footer py-2 d-flex" style="gap:6px;">'
                + '<button type="button" class="btn btn-primary flex-fill" id="le_save_sale"><lang class="lang_only_this_sale">Only this sale</lang></button>'
                + '<button type="button" class="btn btn-outline-primary flex-fill" id="le_save_both">Sale + update item</button>'
                + '</div></div></div></div>');
            $(document).on('click', '#le_disc_mode', function () {
                var pct = $(this).data('pct') !== true;
                $(this).data('pct', pct).text(pct ? '%' : (PosnicPro.local.get('currencySign') || '₹'));
            });
            $(document).on('click', '#le_save_sale', function () { PosnicPro.sales.lineEdit._save(false); });
            $(document).on('click', '#le_save_both', function () { PosnicPro.sales.lineEdit._save(true); });
            $(document).on('keydown', '#sale_line_edit input', function (e) {
                if (e.key === 'Enter') { e.preventDefault(); PosnicPro.sales.lineEdit._save(false); }
            });
        }
        $('#le_save_both').toggle(PosnicPro.sales.lineEdit.canUpdateItem(id));
        $('#sale_line_edit_name').text($('#addSalesLineItemName_' + id).data('id') || 'Edit line');
        var inclusive = $('#addSalesLineItemTaxType_' + id).text() !== 'Exc';
        var grossEntry = inclusive || !!(PosnicPro.saleExtensions && PosnicPro.saleExtensions.policy('inclusivePriceEntry'));
        PosnicPro.sales.lineEdit._grossEntry = grossEntry;
        $('#le_price_label').text(grossEntry ? PosnicPro.i18n.t('lang_price_including_tax', 'Price including tax') : PosnicPro.i18n.t('lang_price_excluding_tax', 'Price excluding tax'));
        var entryPrice = parseFloat($('#addSalesLineItemSellingPrice_' + id).text()) || 0;
        if (grossEntry && !inclusive) entryPrice *= 1 + (parseFloat($('#addSalesLineItemTax_' + id).text()) || 0) / 100;
        $('#le_price').val(Number(entryPrice.toFixed(2)));
        $('#le_qty').val(parseFloat($('#touchsale_item_qty' + id).val()) || 1);
        var isPct = $('#discountSign' + id).text() === '%';
        $('#le_disc').val(parseFloat($('#addSalesLineItemDiscount_' + id).text()) || 0);
        $('#le_disc_mode').data('pct', isPct).text(isPct ? '%' : (PosnicPro.local.get('currencySign') || '₹'));
        var curTax = parseFloat($('#addSalesLineItemTax_' + id).text()) || 0;
        $('#le_tax').val(curTax);
        // owner rule: the tax field lives under the tax toggle - hidden when
        // the feature is off, unless this line already carries recorded tax
        var taxOff = !PosnicPro.sales.taxFeatureOn();
        $('#le_tax_group').toggle(!taxOff || curTax > 0);
        $('#sale_line_edit').modal('show');
        setTimeout(function () { $('#le_price').focus().select(); }, 350);
    },
    canUpdateItem: function (id) {
        var line = PosnicPro.sales.SaleTableLineItems[id];
        var conversion = line && line.unit_conversion;
        return !conversion || conversion.unit === conversion.base_unit;
    },
    _save: function (updateItem) {
        var id = PosnicPro.sales.lineEdit._id;
        if (!id || !$('#touch_row_' + id).length) { $('#sale_line_edit').modal('hide'); return; }
        updateItem = updateItem && PosnicPro.sales.lineEdit.canUpdateItem(id);
        $('#sale_line_edit').modal('hide');
        var taxType = $('#addSalesLineItemTaxType_' + id).text();
        var patch = { id: $('#addSalesLineItemId_' + id).attr('data-product-id') || $('#addSalesLineItemId_' + id).text() || id };
        var np = parseFloat($('#le_price').val());
        var nq = parseFloat($('#le_qty').val());
        var nd = parseFloat($('#le_disc').val());
        var ntx = parseFloat($('#le_tax').val());
        var pct = $('#le_disc_mode').data('pct') === true;
        var curPrice = parseFloat($('#addSalesLineItemSellingPrice_' + id).text()) || 0;
        var curTax = parseFloat($('#addSalesLineItemTax_' + id).text()) || 0;
        var curDisc = parseFloat($('#addSalesLineItemDiscount_' + id).text()) || 0;
        var curPct = $('#discountSign' + id).text() === '%';
        var TaxValue = curTax;
        if (PosnicPro.sales.lineEdit._grossEntry && taxType === 'Exc' && isFinite(np)) {
            var entryTax = $('#le_tax_group').is(':visible') && isFinite(ntx) && ntx >= 0 && ntx <= 100 ? ntx : curTax;
            np = Number((np / (1 + entryTax / 100)).toFixed(8));
        }
        if (isFinite(np) && np >= 0 && np !== curPrice) {
            $('#saleInlineItemPrice_' + id).text(String(np));
            $('#addSalesLineItemPrice_' + id).text(String(np));
            $('#addSalesLineItemSellingPrice_' + id).text(String(np));
            patch.selling_price = np;
        }
        if ($('#le_tax_group').is(':visible') && isFinite(ntx) && ntx >= 0 && ntx <= 100 && ntx !== curTax) {
            $('#addSalesLineItemTax_' + id).html(ntx + '<span>%</span>');
            TaxValue = ntx;
            patch.tax = ntx;
        }
        var priceNow = parseFloat($('#addSalesLineItemSellingPrice_' + id).text()) || 0;
        var mrp = taxType === 'Exc' ? priceNow : priceNow / (1 + TaxValue / 100);
        $('#addSalesLineItemPrice_' + id).text(mrp.toFixed(2));
        $('#addSalesLineItemSubTotal_' + id).text(mrp.toFixed(2));
        if (isFinite(nd) && nd >= 0 && (nd !== curDisc || pct !== curPct)) {
            if (pct) {
                $('#addSalesLineItemDiscount_' + id).html(nd + '<span id="discountSign' + id + '">%</span>');
                $('#addSalesLineDiscountPercentage_' + id).text(nd);
                $('#addSalesLineDiscountAmount_' + id).text(0);
                $('#addSalesLineItemDiscountprint_' + id).text(nd + '%');
                patch.discount_percentage = nd;
            } else {
                $('#addSalesLineItemDiscount_' + id).html(nd.toFixed(2) + '<span id="discountSign' + id + '">' + (PosnicPro.local.get('currencySign') || '') + '</span>');
                $('#addSalesLineDiscountAmount_' + id).text(nd.toFixed(2));
                $('#addSalesLineDiscountPercentage_' + id).text(0);
                $('#addSalesLineItemDiscountprint_' + id).text(nd.toFixed(2));
                patch.discount_amount = nd;
            }
        }
        // quantity flows through its own input so every listener runs
        if (isFinite(nq) && nq > 0 && nq !== (parseFloat($('#touchsale_item_qty' + id).val()) || 0)) {
            $('#touchsale_item_qty' + id).val(nq).trigger('change');
        }
        PosnicPro.sales.commonInlineCalculation(id, taxType, TaxValue);
        if (updateItem && Object.keys(patch).length > 1) {
            PosnicPro.post({ url: 'items/quickPatch', data: JSON.stringify(patch) }, function (r) {
                PosnicPro.alert(r.type, r.type === 'success' ? 'Item record updated too' : r.message);
                if (PosnicPro.sales.itemCache) { PosnicPro.sales.itemCache.clear(); }
            }, function () { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_sale_updated_the_item_record_could_not_be', 'Sale updated; the item record could not be')); });
        }
    }
};
$(document).on('click', '.sale-line-edit', function () {
    PosnicPro.sales.lineEdit.open(String($(this).data('id')));
});
// The row opens the same editor as the pencil; embedded controls keep their own action.
$(document).on('click keydown', 'tr[data-sale-edit]', function (event) {
    if ($(event.target).closest('a,button,input,select,textarea,label,[onclick],[contenteditable="true"],[role="button"]').length) return;
    if (event.type === 'keydown' && (event.target !== this || (event.key !== 'Enter' && event.key !== ' '))) return;
    if (PosnicPro.local.get('sale_quick_edit') === 'disable') return;
    event.preventDefault();
    PosnicPro.sales.lineEdit.open(String($(this).attr('data-sale-edit')));
});
/*
 * Is the tax feature actually on for this shop?
 *
 * The old answer read `default_tax_enable_disable`, which settings.js only
 * writes when someone OPENS the Settings page. On a till that went straight
 * to the sale screen the key is absent, `=== 'false'` is false, and the Tax
 * column showed a row of 0% on a shop with tax switched off - which is why
 * this kept coming back. The cached general_settings blob carries
 * module_tax_enable, so ask that first; absent everywhere now means OFF.
 */
/*
 * How long a sale has been parked, in the words a cashier would use.
 *
 * A bill held two minutes ago is a customer still at the counter; one held
 * yesterday is probably abandoned and worth clearing. Marking anything over
 * a day stale is what turns this column from a timestamp into a prompt.
 */
PosnicPro.sales.parkedAgo = function (value) {
    if (!value) { return { text: '-', exact: '', stale: false }; }
    var then = new Date(value);
    if (isNaN(then.getTime())) { return { text: '-', exact: '', stale: false }; }
    var mins = Math.floor((Date.now() - then.getTime()) / 60000);
    if (mins < 0) { mins = 0; }
    var text;
    if (mins < 1) { text = 'just now'; }
    else if (mins < 60) { text = mins + ' min ago'; }
    else if (mins < 60 * 24) {
        var hrs = Math.floor(mins / 60);
        text = hrs + ' ' + (hrs === 1 ? PosnicPro.i18n.t('lang_hour_ago', 'hour ago') : PosnicPro.i18n.t('lang_hours_ago', 'hours ago'));
    } else {
        var days = Math.floor(mins / (60 * 24));
        text = days + ' ' + (days === 1 ? PosnicPro.i18n.t('lang_day_ago', 'day ago') : PosnicPro.i18n.t('lang_days_ago', 'days ago'));
    }
    return { text: text, exact: then.toLocaleString(), stale: mins >= 60 * 24 };
};
PosnicPro.sales.taxFeatureOn = function () {
    if (PosnicPro.local.get('gst_action') === 'enable') { return true; }
    try {
        var gs = JSON.parse(PosnicPro.local.get('general_settings') || '{}');
        if (typeof gs.module_tax_enable === 'boolean') { return gs.module_tax_enable; }
        if (typeof gs.tax_checkbox === 'boolean') { return gs.tax_checkbox; }
    } catch (e) { /* fall through to the legacy flag */ }
    return PosnicPro.local.get('default_tax_enable_disable') === 'true';
};
PosnicPro.sales.charges = [];
PosnicPro.sales.updateParcelCharge = function () {
    var sale = PosnicPro.sales;
    if (sale.paymentOnlyMode) return;
    var type = sale.saleProcess === 'KOT' && PosnicPro.kotorder ? PosnicPro.kotorder.kotOrderType : sale.dineType;
    var minor = 0;
    if (/^(take[ _-]?away|parcel|pick[ _-]?up)$/i.test(type || '')) {
        $('#sales_new_items_table tbody tr').each(function () {
            var id = $(this).find('[name="addSalesLineItemId"]').text();
            var line = (sale.SaleTableLineItems || {})[id];
            if (line) minor += Math.round((line.parcel_charge || 0) * (Number($('#touchsale_item_qty' + id).val()) || 0) * 100);
        });
    }
    sale.charges = (sale.charges || []).filter(function (charge) { return charge.source !== 'parcel'; });
    if (minor > 0) sale.charges.push({name: 'Parcel Charge', source: 'parcel', amount: minor / 100, taxed: false, tax_amount: 0});
    $('#sale_parcel_charge').toggle(minor > 0).find('b').text((minor / 100).toFixed(2));
};
PosnicPro.sales.chargesTotal = function () {
    var t = 0;
    (PosnicPro.sales.charges || []).forEach(function (c) { t += Number(c.amount) || 0; });
    return Math.round(t * 100) / 100;
};
PosnicPro.sales.chargesEnabled = function () {
    try {
        var gs = JSON.parse(PosnicPro.local.get('general_settings') || '{}');
        return gs.custom_charges_enable === true;
    } catch (e) { return false; }
};
/*
 * Tax on a charge (queue #5): a charge marked taxed carries the shop's
 * DEFAULT tax on top of its amount - parcel/service charges are quoted
 * net and tax rides on top, the industry norm. The rate resolves once
 * from the same list the quick sale uses; rate 0 (tax feature off, or
 * no default tax) hides the affordance entirely.
 */
PosnicPro.sales.chargeTax = {
    _tax: null,
    ensure: function () {
        if (PosnicPro.sales.chargeTax._tax !== null) { return; }
        PosnicPro.sales.chargeTax._tax = { name: '', value: 0 };
        if (!PosnicPro.sales.taxFeatureOn()) { return; }
        PosnicPro.get({ url: 'setting/getTaxAjaxList', data: 'query=' }, function (response) {
            var wanted = PosnicPro.local.get('default_tax_id');
            var found = null;
            (response.suggestions || []).forEach(function (t) {
                if (String(t.tax_id) === String(wanted)) { found = t; }
            });
            if (found && (Number(found.tax_value) || 0) > 0) {
                PosnicPro.sales.chargeTax._tax = { name: found.tax_name, value: Number(found.tax_value) };
                PosnicPro.sales.renderCharges();
            }
        }, function () { /* stays 0; charges simply offer no tax */ });
    },
    rate: function () {
        return (PosnicPro.sales.chargeTax._tax && PosnicPro.sales.chargeTax._tax.value) || 0;
    },
    taxName: function () {
        return (PosnicPro.sales.chargeTax._tax && PosnicPro.sales.chargeTax._tax.name) || '';
    },
    amountFor: function (c) {
        if (!c || c.taxed !== true) { return 0; }
        if (c.source === 'outlet' || PosnicPro.sales.paymentOnlyMode === true) return Number(c.tax_amount) || 0;
        return Math.round((Number(c.amount) || 0) * PosnicPro.sales.chargeTax.rate()) / 100;
    }
};
PosnicPro.sales.chargesTax = function () {
    var t = 0;
    (PosnicPro.sales.charges || []).forEach(function (c) { t += PosnicPro.sales.chargeTax.amountFor(c); });
    return Math.round(t * 100) / 100;
};
PosnicPro.sales.renderCharges = function () {
    /*
     * NOTHING in here may throw. This runs at the top of clear.cartItems,
     * before setDefaults - and an exception here aborts that chain, so the
     * walk-in customer is never filled and the sale dies on "Enter a
     * customer name". That regression has now happened twice (the tax-rate
     * lookup below was the second cause: it touches PosnicPro.local and
     * PosnicPro.get, neither of which is guaranteed on first paint).
     */
    try {
        PosnicPro.sales.chargeTax.ensure();
    } catch (e) { /* no rate yet: charges simply render without the tax chip */ }
    var list = PosnicPro.sales.charges || [];
    var rate = 0;
    try { rate = PosnicPro.sales.chargeTax.rate(); } catch (e) { rate = 0; }
    var html = '';
    list.forEach(function (c, i) {
        if (c.source === 'parcel') { $('#sale_parcel_charge').show().find('b').text(Number(c.amount).toFixed(2)); return; }
        // keep the payload fields current: the sale save sends these objects as-is
        c.tax_amount = PosnicPro.sales.chargeTax.amountFor(c);
        if (c.source !== 'outlet' && PosnicPro.sales.paymentOnlyMode !== true) c.tax_name = c.taxed === true ? PosnicPro.sales.chargeTax.taxName() : '';
        html += '<div class="sale-charge-row"><span>' + $('<i>').text(c.name).html() + '</span>'
            + (rate > 0 && c.source !== 'outlet'
                ? '<a href="javascript:void(0)" class="sale-charge-tax badge ' + (c.taxed === true ? 'badge-primary' : 'badge-light') + '" data-i="' + i
                    + '" title="Tax on this charge (' + rate + '%)">'
                    + (c.taxed === true ? '+tax ' + c.tax_amount.toFixed(2) : '+tax') + '</a>'
                : '')
            + '<b>' + Number(c.amount).toFixed(2) + '</b>'
            + (c.source === 'outlet' ? '<span class="text-muted"><lang class="lang_outlet_rule">Outlet rule</lang></span>' : '<a href="javascript:void(0)" class="sale-charge-del text-danger" data-i="' + i + '">&times;</a>') + '</div>';
    });
    $('#sale_charges_list').html(html);
    $('#sale_add_charge').toggle(PosnicPro.sales.chargesEnabled() || list.length > 0);
    try {
        PosnicPro.sales.calculation.extraDiscoundCalculation();
    } catch (e) {
        /* first page load: totals state not built yet - the regular flow
           recalculates right after; breaking the clear chain here is what
           cost the walk-in default */
    }
};
$(document).on('click', '#sale_add_discount', function () {
    // one action: the user already said "add discount" - the editor opens
    // with the cursor in it. editable('show') skips the click gate, so the
    // same discount_apply rail runs here explicitly.
    var open = function () {
        $('.addDisc-hide-show').show();
        setTimeout(function () {
            try { $('#extraDisc').editable('show'); } catch (e) { $('#extraDisc').trigger('click'); }
            setTimeout(function () { $('.editable-input input').focus().select(); }, 120);
        }, 60);
    };
    // New sales request approval once the manager can see the actual amount.
    if (PosnicPro.sales.SaleAction === 'add' && PosnicPro.sales.saleProcess !== 'KOT') { open(); return; }
    if (PosnicPro.posCan && !PosnicPro.posCan('discount_apply')) {
        var local = function () { PosnicPro.requireManagerApproval('discount_apply',
            { prompt: "Applying a discount needs a manager's approval." }, open); };
        if (PosnicPro.businessApproval) PosnicPro.businessApproval.editOrLocal(open, local);
        else local();
        return;
    }
    open();
});
/*
 * Inline add-charge row (queue #7): the prompt() pair is gone. The entry
 * row is a SIBLING of the list - renderCharges rewrites the list's html
 * and must never eat a half-typed entry. One line, till-readable sizes.
 */
$(document).on('click', '#sale_add_charge', function () {
    var $entry = $('#sale_charge_entry');
    if (!$entry.length) {
        $entry = $(
            '<div id="sale_charge_entry" class="customer-display-hide">' +
            '<input type="text" class="form-control form-control-sm sc-name" maxlength="60" placeholder="Charge name (e.g. Parcel)" data-t-placeholder="lang_charge_name_e_g_parcel">' +
            '<input type="number" class="form-control form-control-sm sc-amt" min="0" step="any" placeholder="0.00">' +
            '<a href="javascript:void(0)" class="sc-ok text-success" title="Add" data-t-title="lang_nav_add"><i class="feather icon-check"></i></a>' +
            '<a href="javascript:void(0)" class="sc-cancel text-danger" title="Cancel" data-t-title="lang_cancel_title">&times;</a>' +
            '</div>');
        $('#sale_charges_list').before($entry);
    }
    $entry.show().find('.sc-name').focus();
});
PosnicPro.sales.commitChargeEntry = function () {
    var name = $.trim($('#sale_charge_entry .sc-name').val() || '');
    var amt = parseFloat($('#sale_charge_entry .sc-amt').val());
    if (!name) { $('#sale_charge_entry .sc-name').focus(); return; }
    if (!isFinite(amt) || amt <= 0) { $('#sale_charge_entry .sc-amt').focus(); return; }
    PosnicPro.sales.charges.push({ name: name.slice(0, 60), amount: Math.round(amt * 100) / 100, taxed: false, source: 'manual' });
    $('#sale_charge_entry').hide().find('input').val('');
    PosnicPro.sales.renderCharges();
};
$(document).on('click', '#sale_charge_entry .sc-ok', function () {
    PosnicPro.sales.commitChargeEntry();
});
$(document).on('click', '#sale_charge_entry .sc-cancel', function () {
    $('#sale_charge_entry').hide().find('input').val('');
});
$(document).on('keydown', '#sale_charge_entry input', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); PosnicPro.sales.commitChargeEntry(); }
    if (e.key === 'Escape') { $('#sale_charge_entry').hide().find('input').val(''); }
});
$(document).on('click', '.sale-charge-del', function () {
    PosnicPro.sales.charges.splice($(this).data('i'), 1);
    PosnicPro.sales.renderCharges();
});
$(document).on('click', '.sale-charge-tax', function () {
    var c = (PosnicPro.sales.charges || [])[$(this).data('i')];
    if (!c) { return; }
    c.taxed = c.taxed !== true;
    PosnicPro.sales.renderCharges();
});

PosnicPro.sales.calculation = {
    /*
     * ADD SALES LINE ITEMS TABLE ROW CALCULATION
     */
    /*
     * Bill-level discounts the cashier applied at the till - a coupon and/or
     * loyalty points spent. They come straight off the payable total, exactly
     * as the server subtracts them at save, so the Pay Total the shop shows is
     * the one the customer pays and the Discount line reflects them live.
     */
    billLevelDiscount: function () {
        var couponDisc =
            (window.PosnicPro && PosnicPro.coupons && PosnicPro.coupons.tillState &&
                Number(PosnicPro.coupons.tillState.discount)) || 0;
        var redeem =
            window.PosnicPro && PosnicPro.loyalty && PosnicPro.loyalty.tillState &&
            PosnicPro.loyalty.tillState.redeem;
        var loyaltyDisc = (redeem && Number(redeem.value)) || 0;
        var d = (couponDisc > 0 ? couponDisc : 0) + (loyaltyDisc > 0 ? loyaltyDisc : 0);
        return isFinite(d) ? d : 0;
    },
    salesTableRowCart: function () {
        const digits = PosnicPro.sales.currencyDigits ?? 2;
        $('#RoundOff').html('');
        PosnicPro.sales.addLineTable = $('#sales_new_items_table tbody tr').map(function () {
            let itemid = $(this).find(':nth-child(9)').text();
            $('#sales_new_total_amount').val($('#addSalesLineTotal_' + itemid).text());
            $("#sales_total_company_price").val($('#addSalesLineItemCompanyPrice_' + itemid).text());
            var canonicalLine = null;
            if (PosnicPro.sales.paymentOnlyMode !== true) {
                var selling = Number($('#addSalesLineItemSellingPrice_' + itemid).text());
                var quantity = Number($('#touchsale_item_qty' + itemid).val());
                canonicalLine = PosnicTaxEngine.computeLineTax({
                    roundGrossUnit: !!(PosnicPro.saleExtensions && PosnicPro.saleExtensions.policy('inclusivePriceEntry')),
                    itemAmount: selling * quantity, sellingPrice: selling, itemQuantity: quantity,
                    itemTax: parseFloat($('#addSalesLineItemTax_' + itemid).text()),
                    taxType: $('#addSalesLineItemTaxType_' + itemid).text() === 'Exc' ? 'exclusive' : 'inclusive',
                    discountAmount: Number($('#addSalesLineDiscountAmount_' + itemid).text()),
                    discountPercentage: Number($('#addSalesLineDiscountPercentage_' + itemid).text())
                });
                $('#addSalesLineTotal_' + itemid).text(canonicalLine.total.toFixed(digits));
                $('#addSalesGstTax_' + itemid).text(canonicalLine.tax);
                $('#addSalesDiscount_' + itemid).text(canonicalLine.discount);
            }
            return {
                item_id: $('#addSalesLineItemId_' + itemid).attr('data-product-id') || $('#addSalesLineItemId_' + itemid).text(),
                    line_id: $('#addSalesLineItemId_' + itemid).attr('data-line-id') || undefined,
                item_price: $('#addSalesLineItemPrice_' + itemid).text(),
                item_unit: $('#addSalesLineItemUnit_' + itemid).text(),
                item_quantity: $('#touchsale_item_qty' + itemid).val(),
                CompanyPrice: $('#addSalesLineItemCompanyPrice_' + itemid).text(),
                Discount: $('#addSalesLineItemDiscount_' + itemid).text(),
                // Payment reloads must sum full-precision line values, as the API does.
                // Visible cells are rounded for display and can lose a paisa per line.
                Totalamount: PosnicPro.sales.paymentOnlyMode === true
                    ? $('#returnLineTotal_' + itemid).text()
                    : canonicalLine.total,
                gsttaxamount: canonicalLine ? canonicalLine.tax : $('#addSalesGstTax_' + itemid).text(),
                subtotalamount: canonicalLine ? canonicalLine.subtotal : $('#addSalesLineItemSubTotal_' + itemid).text() * $('#touchsale_item_qty' + itemid).val(),
                discountamount: canonicalLine ? canonicalLine.discount : $('#addSalesDiscount_' + itemid).text()
            };
        }).get();
        var addSalesCompanyPrice = 0;
        var cartQuantity = PosnicPro.sales.addLineTable.reduce(function (sum, row) {
            var quantity = Number(row.item_quantity);
            return sum + (Number.isFinite(quantity) ? quantity : 0);
        }, 0);
        $('.sale-cart-quantity').text(Number(cartQuantity.toFixed(6)).toLocaleString(undefined, { maximumFractionDigits: 6 }));
        $('.sale-cart-lines').text(PosnicPro.sales.addLineTable.filter(function (row) { return !!row.item_id; }).length);
        var addSalesSubTotal = 0;
        var addSalesLineGstTaxTotal = 0;
        var addSalesLineSubTotal = 0;
        var addReceivingLineDiscountTotal = 0;
        for (var i = 0; i < PosnicPro.sales.addLineTable.length; i++) {
            addSalesCompanyPrice += parseFloat(PosnicPro.sales.addLineTable[i].CompanyPrice);
            addSalesSubTotal += parseFloat(PosnicPro.sales.addLineTable[i].Totalamount);
            addSalesLineGstTaxTotal += parseFloat(PosnicPro.sales.addLineTable[i].gsttaxamount);
            addSalesLineSubTotal += parseFloat(PosnicPro.sales.addLineTable[i].subtotalamount);
            addReceivingLineDiscountTotal += parseFloat(PosnicPro.sales.addLineTable[i].discountamount);
        }
        //addSalesSubTotal = Number(addSalesSubTotal).toFixed(2);
        $('#sales_new_subtotal').number(addSalesLineSubTotal, digits);
        $("#sales_total_company_price").val(addSalesLineSubTotal);
        $("#tax").number(addSalesLineGstTaxTotal, digits);
        if (PosnicPro.sales.updateCustomerGst) PosnicPro.sales.updateCustomerGst(addSalesLineGstTaxTotal);
        // Show line-item discounts plus any coupon/loyalty applied to the bill.
        var billDiscForShow = PosnicPro.sales.calculation.billLevelDiscount();
        $("#discount_sale_amount").number(addReceivingLineDiscountTotal + billDiscForShow, digits);
        $('#sales_new_total_amount').val(addSalesSubTotal);
        $('#grand_total').val(addSalesSubTotal);
        var extraDiscInput = parseFloat($('#extraDisc').text()) || 0;
        var isPercent = !$('#percentIcon').hasClass('d-none');
        var extraDiscAmount = (extraDiscInput > 0) ? (isPercent ? addSalesSubTotal * (extraDiscInput / 100) : extraDiscInput) : 0;
        var grandTotal = addSalesSubTotal - extraDiscAmount;
        if (PosnicPro.roundoff === true && extraDiscAmount > 0) { grandTotal = Math.round(grandTotal); }
        var tenderRecord = [];
        var tenderData = { subtotal: addSalesLineSubTotal.toFixed(digits), discount: addReceivingLineDiscountTotal.toFixed(digits), tax: addSalesLineGstTaxTotal.toFixed(digits), total: addSalesSubTotal.toFixed(digits) };
        if (extraDiscAmount > 0) {
            tenderData.extra_discount = extraDiscAmount.toFixed(digits);
            tenderData.grand_total = grandTotal.toFixed(digits);
        }
        tenderRecord.push(tenderData);
        db.customerDisplay.put({ id: '3', 'clear': 'yes', 'get': 'no', tender: tenderRecord });
        /*indian gst calculation */
        var lineSubTotal = (addSalesSubTotal - addSalesLineGstTaxTotal);
        $('.tax-sales-line-total').number(lineSubTotal, digits);
        PosnicPro.sales.customerBalanceCheck();
        PosnicPro.sales.calculation.extraDiscoundCalculation();
    },
    extraDiscoundCalculation: function () {
        const digits = PosnicPro.sales.currencyDigits ?? 2;
        // Settings may arrive after the first cart render. Refresh the charge
        // action during recalculation instead of requiring a payment-panel visit.
        if (typeof PosnicPro.sales.chargesEnabled === 'function') {
            $('#sale_add_charge').toggle(PosnicPro.sales.chargesEnabled() || (PosnicPro.sales.charges || []).length > 0);
        }
        if ($('#sales_new_items_table tbody tr').find(':nth-child(10)').text() === '') {
            $('#grand_total').val('0');
        }
        let inputValue = parseFloat($('#extraDisc').text());
        inputValue = !isNaN(inputValue) ? parseFloat($('#extraDisc').text()) : 0;
        let grand_total = parseFloat($('#grand_total').val());
        let outputVal = grand_total - inputValue;
        if (!$('#percentIcon').hasClass('d-none')) {
            let discAmt = grand_total * (inputValue / 100);
            outputVal = grand_total - discAmt;
        }
        // A coupon and/or redeemed loyalty points come off the payable total too
        // (after the extra discount, before round-off) - the same order the server
        // uses at save, so what the customer sees is what they pay.
        var billDisc = PosnicPro.sales.calculation.billLevelDiscount();
        if (billDisc > 0) {
            outputVal = outputVal - billDisc;
            if (outputVal < 0) outputVal = 0;
        }
        // Tax visibility (owner rule): the module toggle gates NEW tax,
        // recorded tax always shows. Column and totals row hide only when
        // the feature is off AND no line on this sale carries any tax.
        var anyLineTax = false;
        $('[id^="addSalesLineItemTax_"]').each(function () {
            if ((parseFloat($(this).text()) || 0) > 0) { anyLineTax = true; }
        });
        // the column follows the DATA first: a Tax column of nothing but 0%
        // is noise, and it reappears the moment a taxed line lands
        var showTaxCol = anyLineTax || PosnicPro.sales.taxFeatureOn();
        // header AND cells as ONE unit - via ONE class on the table with
        // !important CSS. The old per-element toggling kept desyncing:
        // any other flow calling .show() on the kot-hide headers restored
        // the Tax th with inline style while the cells stayed hidden, and
        // the whole body shifted a column. A class cannot half-apply.
        var $cart = $('#sales_new #return_table');
        $cart.toggleClass('tax-col-off', !showTaxCol);
        if (showTaxCol && PosnicPro.sales.saleProcess !== 'KOT') {
            // sweep stale inline display the old path left behind
            $cart.find('thead th.th-tax-col').css('display', '');
            $('[id^="addSalesLineItemTax_"]').css('display', '');
        }
        // totals row: with no Tax cell the Discount slides into its place
        // on the right; when tax returns, Discount goes back left
        $('#return_discount').toggleClass('disc-solo', !showTaxCol);
        // named charges join the payable after discounts, before round-off;
        // a taxed charge brings its tax with it
        if (PosnicPro.billingoutlets) PosnicPro.billingoutlets.charge(outputVal);
        PosnicPro.sales.updateParcelCharge();
        var chargesSum = PosnicPro.sales.chargesTotal();
        var chargesTax = PosnicPro.sales.chargesTax();
        if (chargesSum > 0) { outputVal = outputVal + chargesSum + chargesTax; }
        // the bill's Tax figure = line taxes + charge taxes. Line taxes are
        // re-read from their cells (never from #tax itself) so this stays
        // idempotent however many times the recalc runs.
        if (chargesTax > 0 || PosnicPro.sales._chargeTaxShown) {
            var lineTaxSum = 0;
            $('[id^="addSalesGstTax_"]').each(function () { lineTaxSum += parseFloat($(this).text()) || 0; });
            $('#tax').number(lineTaxSum + chargesTax, digits);
            PosnicPro.sales._chargeTaxShown = chargesTax > 0;
        }
        // tax feature off AND nothing taxed on this sale: no Tax row at all
        /* #tax is written with .number(), which adds thousand separators, so
           parseFloat('1,234.56') would be 1. This particular use only asks
           "is it zero", which truncation can never get wrong - but the rule is
           uniform on purpose: every read of a formatted display strips the
           separators, so nobody has to work out whether this one is the safe
           exception. Reading display text as a number without stripping is
           what made a Rs34 discount measure 3400% (c57e23a). */
        var taxShown = parseFloat(String($('#tax').text() || '').replace(/,/g, '')) || 0;
        var taxOff = !PosnicPro.sales.taxFeatureOn();
        $('#return_tax').toggle(!(taxOff && taxShown === 0));
        let roundOffValue = (PosnicPro.roundoff === true) ? Math.round(outputVal) - outputVal : 0.00;
        let sign = roundOffValue >= 0 ? '+' : '-';
        let roundOff = '';
        if (roundOffValue !== 0 && !isNaN(roundOffValue)) {
            $('.RoundOff-hide-show').show();
            roundOff = '<span>' + sign + '</span>' +
                '<span class="number">' + Math.abs(roundOffValue).toFixed(digits) + '</span>';
        } else {
            $('.RoundOff-hide-show').hide();
        }
        $('#RoundOff').html(roundOff);
        outputVal = (PosnicPro.roundoff === true) ? Math.round(outputVal) : parseFloat(outputVal);
        var scale = 10 ** digits;
        outputVal = Math.round(outputVal * scale) / scale;
        // Restore only an existing collection. It is outside merchandise,
        // tax, discounts and branch rounding. Never add it to a return.
        const recorded = PosnicPro.sales.EditRecentSaleParams?.recorded_bill;
        const tip = recorded?.collectedTip || 0;
        if (tip) { outputVal = Math.round((outputVal + tip) * scale) / scale; }
        if (tip || PosnicPro.sales._recordedTipShown) {
            PosnicPro.sales.showRecordedTip(tip, digits);
            PosnicPro.sales._recordedTipShown = !!tip;
        }
        $('#sales_new_grand_total').number(outputVal, digits);
        PosnicPro.sales.extraDiscount.sale_new_tot = outputVal;
        // Update customer display with extra discount
        var isPercent = !$('#percentIcon').hasClass('d-none');
        var extraDiscAmount = (inputValue > 0) ? (isPercent ? grand_total * (inputValue / 100) : inputValue) : 0;
        db.customerDisplay.get('3').then(function (data) {
            if (data && data.tender && data.tender.length > 0) {
                var tender = data.tender[0];
                if (extraDiscAmount > 0 || tip) {
                    if (extraDiscAmount > 0) { tender.extra_discount = extraDiscAmount.toFixed(digits); }
                    else { delete tender.extra_discount; }
                    tender.grand_total = outputVal.toFixed(digits);
                } else {
                    delete tender.extra_discount;
                    delete tender.grand_total;
                }
                db.customerDisplay.put({ id: '3', 'clear': 'yes', 'get': 'no', tender: [tender] });
            }
        }).catch(function () {});
    },
    // The refund table owns the selected quantities. The sale cart contains
    // the remaining items and can be empty for a full return.
    updateReturnCounts: function () {
        var units = 0;
        var lines = 0;
        $('#sales_return_items_table tbody td[id^="returnSalesLineItemQty_"]').each(function () {
            var quantity = Number(this.textContent);
            if (!Number.isFinite(quantity) || quantity <= 0) return;
            units += quantity;
            lines++;
        });
        $('.sale-cart-quantity').text(Number(units.toFixed(6)).toLocaleString(undefined, { maximumFractionDigits: 6 }));
        $('.sale-cart-lines').text(lines);
    },
    returnDiscoundCalculation: function (addSalesGrandTotal) {
        const digits = PosnicPro.sales.extraDiscount?.returnMoney?.digits ?? 2;
        PosnicPro.sales.calculation.updateReturnCounts();
        let sales_total = PosnicPro.sales.extraDiscount.sales_total;
        let sales_round_off = PosnicPro.sales.extraDiscount.sales_round_off;
        let sale_extra_discount = PosnicPro.sales.extraDiscount.sale_extra_discount;
        let extra_discount_type = PosnicPro.sales.extraDiscount.extra_discount_type;
        let extraDiscount = sales_total > 0 ? addSalesGrandTotal / sales_total * sale_extra_discount : 0;
        let returnsalesgrandTotal = addSalesGrandTotal - extraDiscount;
        if (extra_discount_type === 'percent') {
            let discAmt = addSalesGrandTotal * (sale_extra_discount / 100);
            returnsalesgrandTotal = addSalesGrandTotal - discAmt;
            extraDiscount = sale_extra_discount;
        }
        extraDiscount = Number(extraDiscount).toFixed(extra_discount_type === 'percent' ? 2 : digits);
        let roundOffValue = (sales_round_off !== 0) ? Math.round(returnsalesgrandTotal) - returnsalesgrandTotal : 0.00;
        returnsalesgrandTotal = (sales_round_off !== 0) ? Math.round(returnsalesgrandTotal).toFixed(digits) : Number(returnsalesgrandTotal).toFixed(digits);
        $('#extraDisc').text(extraDiscount);
        $('#extraDisc').editable('setValue', extraDiscount);
        let sign = roundOffValue >= 0 ? '+' : '-';
        let roundOff = '';
        if (roundOffValue !== 0) {
            $('.RoundOff-hide-show').show();
            roundOff = '<span>' + sign + '</span>' +
                '<span class="number">' + Math.abs(roundOffValue).toFixed(digits) + '</span>';
            $('#RoundOff').html(roundOff);
        } else {
            $('.RoundOff-hide-show').hide();
        }
        // Scope the original bill's sign to this return, leaving new-sale preferences intact.
        const money = PosnicPro.sales.extraDiscount.returnMoney;
        if (money?.label) {
            $('#refund_subtotal,#refund_grand_total').siblings('.display-currency').text(money.label);
            $('#rupeeIcon .display-currency').text(money.label);
        }
        $('#refund_grand_total').number(returnsalesgrandTotal, digits);
    }
};

// Initialize fields for a brand new sale (/sales/new)
PosnicPro.sales.setSaleDefaults = function () {
    $('#billing_room_reference').val('');

    // A fresh sale carries no picked modifiers and no customer pricing.
    PosnicPro.sales._lineModifiers = {};
    PosnicPro.sales._customerCategoryId = '';
    PosnicPro.sales._loadPriceLists();

    // Tip at tender (owner feedback: SAME line as the discount - the sale
    // page must never scroll). When the discount row itself is hidden
    // Tip sits beside the coupon now; the Workforce switch is the only gate.
    // Tip sits beside the coupon now; the Workforce tips switch is the
    // only gate.
    // Tips are a CHILD of Workforce: parent off means tips off, whatever
    // the sub-switch remembers (owner report - tip showed with Workforce off).
    var _tipsOn = !!(PosnicPro.shiftWidget
        && PosnicPro.shiftWidget._setting('staff_shifts_enable', true)
        && PosnicPro.shiftWidget._setting('staff_tips_enable', false));
    $('.sale-tip-wrap').toggle(_tipsOn);
    // Coupons belong to Marketing - feature off, box gone (owner report).
    var _marketingOn = !!(PosnicPro.shiftWidget
        && PosnicPro.shiftWidget._setting('module_marketing_enable', true));
    $('#sales_coupon_panel, #sales_coupon_more').toggle(_marketingOn);
    $('#sales_coupon_more').attr('aria-expanded', 'false');


    // Check if register is required and open before allowing sales.
    // ONLY when the module is on: a shop that disabled cash registers in
    // Settings > Modules sells the plain way, and nothing here may block it.
    var registerModuleOn = !!(PosnicPro.shiftWidget
        && PosnicPro.shiftWidget._setting('cash_register_enable', true));
    // Local 'Open' state can outlive a restart or a resume on another till.
    // Verify ownership before checkout; never silently take over a device lock.
    // The sales form is also initialized in the background on the settings page.
    // Its blocking selector must never cover another module or replace a later open.
    var checkId = (PosnicPro.sales.registerCheckId || 0) + 1;
    PosnicPro.sales.registerCheckId = checkId;
    var onRegisterPage = function () { return /^#\/(settings|registers|registerreport)(\/|$)/.test(window.location.hash || ''); };
    // A branch can enable registers after sign-in. Ask the service again on
    // explicit recovery even if this browser still has the old module flag.
    var recheckRegister = window.location.hash === '#/sales/new' && window.location.search === '?checkRegister=1';
    if ((registerModuleOn || recheckRegister) && !onRegisterPage()) {
        var branchId = PosnicPro.local.get('branch_id_set');
        var params = {
            url: 'branches/userRegisterBranchSelect',
            data: {id: branchId}
        };
        
        PosnicPro.get(params, function (response) {
            if (PosnicPro.local.get('branch_id_set') !== branchId || checkId !== PosnicPro.sales.registerCheckId || onRegisterPage()) return;
            if (response.type === 'success') {
                if (PosnicPro.users.restoreRegisterSession(response.data) || response.data.cash_register_enable === false) {
                    // Already verified, or this outlet does not use registers.
                } else if (response.data.register_data && response.data.register_data.length > 0) {
                    PosnicPro.users.fillRegisterSelect($('.choose_register_model'), response.data.register_data);
                    $('#salesRegisterModal').modal('show');
                } else {
                    // No registers for this branch
                    PosnicPro.local.set('branch_has_no_registers', 'true');
                }
            }
        });
    }

    // For normal new sales and new KOT orders, the primary action is
    // "Save". For KOT edit flow coming from KOT History
    // (kotsales/{id}/edit), keep the UI consistent with other edit
    // screens by showing "Update" instead.
    var isKotEditFlow = (PosnicPro.sales && PosnicPro.sales.saleProcess === 'KOT' &&
        PosnicPro.kotorder && PosnicPro.kotorder.editSaleId);

    // Also treat the KOT Order edit hash (#/kotorder/{id}/edit) as a KOT
    // edit context so that flows starting from KOT History â†’ KOT table+pax
    // â†’ Next still receive the "Update" label.
    if (!isKotEditFlow && typeof window !== 'undefined' && window.location && window.location.hash) {
        var kotHash = window.location.hash;
        if (kotHash.indexOf('kotorder/') !== -1 && kotHash.indexOf('/edit') !== -1) {
            isKotEditFlow = true;
        }
    }

    if (isKotEditFlow) {
        $('.changeSalesBtnText').html('<lang class="lang_updatebtn_title">Update</lang>');
    } else {
        $('.changeSalesBtnText').html('<lang class="lang_save_title">Save</lang>');
    }

    $('#sales_new_item_name').focus();
    /*
     * A sale is always billed to SOMEONE. With the default-customer setting
     * off this used to blank every field and stop there - so the chip said
     * "Walk-in" while no customer existed at all, and Pay answered "Enter a
     * customer name" on a shop that had chosen not to prefill one. The
     * fields are still cleared of the previous customer, but the branch's
     * own Walk-in is then resolved (the server finds or creates it), which
     * is exactly what the chip has been claiming all along.
     */
    PosnicPro.sales.seller?.reset();
    $('#sales_place_of_supply,#sales_new_customer_id,#sales_new_customer_name,#sales_new_customer_address,#sales_new_customer_phone,#sales_new_customer_email,#sales_new_customer_state,#sales_new_customer_gst_type,#sales_new_customer_gst_number,#sales_new_customer_partial_balance').val('');
    PosnicPro.defaultcustomerSet();
    if (PosnicPro.loyalty) PosnicPro.loyalty.tillClear();
    if (PosnicPro.coupons) PosnicPro.coupons.tillClear();
    if (PosnicPro.sales.updateCustomerChip) PosnicPro.sales.updateCustomerChip();

    PosnicPro.sales.sale_offlineadditems = [];
    PosnicPro.sales.editSaleAction = false;
    PosnicPro.sales.editSaleId = '';
    PosnicPro.sales.salesId = '';
    PosnicPro.sales.refundSaleAction = false;
    PosnicPro.sales.refundSaleId = '';
    PosnicPro.sales.clearChangedHold();
    PosnicPro.sales.EditRecentSaleParams = [];
    PosnicPro.sales.SaleAction = 'add';
    PosnicPro.sales.salesExchange = false;

    // Brand new sale: unpaid toggle must start ON and payment details visible
    PosnicPro.sales.paymentOnlyMode = false;
    $('#unpaid_payment_toggle')
        .prop('disabled', false)
        .prop('checked', true)
        .trigger('change');

    if ($('#sales_new_items_table tbody tr').find(':nth-child(10)').text() === '') {
        $('#sales_new_items_table tbody tr').remove();
        $('#sales_new_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="8"><div class="text-center text-dark"> <p class="table_cart_content"> <lang class="lang_sale_empty">Sale Order Empty</lang></p></div><img loading="lazy" decoding="async" src="static/images/general/wallet.svg" class="img-fluid sales-cart-image" style="opacity: 0.4;width: 100%;" alt="wallet"></td></tr>');
        var imgHeight = $(window).height() - 500;
        $('.sales-cart-image').height(imgHeight);
    }
};

PosnicPro.sales.setDefaults = function () {

    // Successful checkout calls this directly, without clear.cartItems.
    // A new customer's bill must not inherit the previous sale's charges.
    PosnicPro.sales.seller?.reset();
    PosnicPro.sales.charges = [];
    PosnicPro.sales._chargeTaxShown = false;
    $('#sale_parcel_charge').hide();
    $('#sale_charges_list').empty();
    $('#sale_charge_entry').remove();

    // For KOT edit opened via KOT History, prefer "Update" label; for
    // all other contexts (new sale, new KOT, returns, etc.) keep
    // "Save" as the primary action text.
    var isKotEditFlow = (PosnicPro.sales && PosnicPro.sales.saleProcess === 'KOT' &&
        PosnicPro.kotorder && PosnicPro.kotorder.editSaleId);

    // Recognize the kotorder/{id}/edit hash as part of the same
    // dedicated KOT edit flow so that the label remains "Update" even
    // when the user reached the edit screen via KOT table+pax.
    if (!isKotEditFlow && typeof window !== 'undefined' && window.location && window.location.hash) {
        var kotOrderHash = window.location.hash;
        if (kotOrderHash.indexOf('kotorder/') !== -1 && kotOrderHash.indexOf('/edit') !== -1) {
            isKotEditFlow = true;
        }
    }

    if (isKotEditFlow) {
        $('.changeSalesBtnText').html('<lang class="lang_updatebtn_title">Update</lang>');
    } else {
        $('.changeSalesBtnText').html('<lang class="lang_save_title">Save</lang>');
    }

    $('#discount_sale_amount,#tax').text('0.00');
    $('.sale-cart-quantity,.sale-cart-lines').text('0');
    $('.sale-customer-account').empty().hide();
    PosnicPro.sales._accountRequest = (PosnicPro.sales._accountRequest || 0) + 1;
    $('.sales_price_fields').text('0.00').val('0.00');

    // Reset extra discount value and icon state when starting from a clean
    // sale so that "Clear Sale" behaves like a brand new sale screen.
    $('#extraDisc').text(0);
    $('#extraDisc').editable('setValue', 0);
    $('#percentIcon').addClass('d-none');
    $('#rupeeIcon').removeClass('d-none');
    if (PosnicPro.sales && PosnicPro.sales.extraDiscount) {
        PosnicPro.sales.extraDiscount.sale_new_tot = 0;
    }
    $("#sales_return_items_table tbody tr").remove();
    $('#sales_return_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="9"><div class="text-center text-dark"> <p class="table_cart_content"><lang class="lang_empty_return">Return Items Order Empty</lang></p></div></td></tr>');
    $('#sales_description,#payment_description,#discount_description').text('').val('').hide();
    $('#sales_description,#payment_description,#discount_description').editable('setValue', null);
    $('#sales_new_radio_discountamount,#sales_new_radio_discountpercent').text('').val('');
    $('#sales_new_radio_discountamount').editable('setValue', '0');
    $('#sales_new_radio_discountpercent').editable('setValue', '0');
    if (PosnicPro.updateSaleNoteFlag) {
        PosnicPro.updateSaleNoteFlag('click_payment_description', 'feather icon-edit-1', '');
        PosnicPro.updateSaleNoteFlag('click_sales_description', 'feather icon-edit-1', '');
        // the discount note carries the same flag now, so it resets the same
        // way - a tint alone left last sale's note text sitting on screen
        PosnicPro.updateSaleNoteFlag('click_discount_description', 'feather icon-edit-1', '');
    }
    // the chips are rebuilt above, so the lock badges go back on after them
    if (PosnicPro.sales.markLockedActions) { PosnicPro.sales.markLockedActions(); }
    if (PosnicPro.sales.syncActionTooltips) { PosnicPro.sales.syncActionTooltips(); }
    if (PosnicPro.sales.defaultCustomer === true) {
        // second copy of the reset above - same rule: clear the previous
        // customer, then resolve the branch Walk-in so the sale is billable
        $('#sales_place_of_supply,#sales_new_customer_id,#sales_new_customer_name,#sales_new_customer_address,#sales_new_customer_phone,#sales_new_customer_email,#sales_new_customer_state,#sales_new_customer_gst_type,#sales_new_customer_gst_number').val('');
        PosnicPro.defaultcustomerSet();
    }
    PosnicPro.sales.SaleTableLineItems = [];
    PosnicPro.sales.sale_offlineadditems = [];
    PosnicPro.sales.selectedTable = null;
    PosnicPro.sales.editSaleAction = false;
    PosnicPro.sales.editSaleId = '';
    PosnicPro.sales.salesId = '';
    PosnicPro.sales.refundSaleAction = false;
    PosnicPro.sales.refundSaleId = '';
    PosnicPro.sales.clearChangedHold();
    PosnicPro.sales.EditRecentSaleParams = [];
    PosnicPro.sales.SaleAction = 'add';
    PosnicPro.sales.salesExchange = false;
    $('table#sales_return_items_table tr#sales_new_tablerow_content_area').remove();
    $("#sales_new_items_table tbody tr").remove();
    $('#sales_new_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="8"><div class="text-center text-dark"> <p class="table_cart_content"><lang class="lang_sale_empty">Sale Order Empty</lang></p></div><img loading="lazy" decoding="async" src="static/images/general/wallet.svg" class="img-fluid sales-cart-image" style="opacity: 0.4;width: 100%;" alt="wallet"></td></tr>');
    var imgHeight = $(window).height() - 500;
    $('.sales-cart-image').height(imgHeight);
    db.customerDisplay.where("clear").equals("yes").delete();
    if (PosnicPro.local.get('balance_view') !== 'false') {
        $('.salesBalanceAmount,#newsalespage').show();
        $('#sales_save_button,#tenderpage,.cancel-save-hide-show').hide();
        PosnicPro.sales.saleDoneTimer.start();
    } else {
        $('.salesBalanceAmount').hide();
        $('#sales_save_button').show();
    }
};

// Wrapper used by routes/settings to fully clear the current sale,
// reusing the shared setDefaults logic and optionally showing the
// "Sales cancelled" notification when isFalse is not explicitly false.
PosnicPro.sales.clear = PosnicPro.sales.clear || {};
PosnicPro.sales.clear.cartItems = function (isFalse) {
    $('#basket-quote-issue, #basket-invoice-issue').remove();
    PosnicPro.sales._quoteBasketGeneration = (PosnicPro.sales._quoteBasketGeneration || 0) + 1;
    PosnicPro.sales.resetOrderRequest();
    /*
     * setDefaults fills the walk-in customer, so NOTHING before it may
     * abort this function - a throw up here is exactly how the sale page
     * ended up demanding a customer name with walk-in already chosen.
     * The cosmetic resets are best-effort; the default is not.
     */
    try {
        PosnicPro.sales.charges = [];
        PosnicPro.sales.renderCharges();
        $('#sales_new_item_name').val('');
        $('.tax-sales-line-total').html('0.00');
        $("#tax").val('').trigger('change');
    } catch (e) {
        if (window.console) { console.error('[sale] cart reset partially failed:', e); }
    }
    PosnicPro.sales.setDefaults();
    PosnicPro.sales.SaleTableLineItems = [];
    PosnicPro.sales.customerViewDisplay();
    $('#sales_new_item_name').focus();
    $('#reset_modal').modal('hide');
    if (isFalse !== false) {
        PosnicPro.alert('success', PosnicPro.i18n.t('lang_sale_cancelled', 'Sale cancelled.'));
    }
};
/**** END CLEAR SALES FUNCTION ****/

/******** START ~ ADD SALES PAGE MENU ********/
/**** START SALES PRODUCT MENU *****/

/*
 * Item cache for the billing hot path (S1 feel-fast).
 *
 * Every tap on a product tile did a full GET items/:id before the line
 * appeared in the cart - the slowest moment of the fastest-repeated action
 * in the product. A rush hour is the same few items tapped over and over,
 * so a short cache turns everything after the first tap instant.
 *
 * Reuse rapid taps only until the next shelf refresh window. A refreshed
 * shelf invalidates old detail prices without modifying existing lines.
 *
 * Serves a deep copy - addSalesLineItems and friends mutate what they are
 * given, and a second tap must not inherit the first tap's mutations.
 * Edit-mode stock checks deliberately bypass this and stay live.
 */
PosnicPro.sales.itemCache = {
    TTL_MS: 15000,
    _map: {},
    get: function (id, onData) {
        var cache = PosnicPro.sales.itemCache._map;
        var hit = PosnicPro.sales.itemCache._map[id];
        if (hit && (Date.now() - hit.at) < PosnicPro.sales.itemCache.TTL_MS) {
            onData(JSON.parse(hit.json));
            return;
        }
        PosnicPro.get('items/' + id, function (response) {
            if (response.type === 'success') {
                if (response.data.available_for_sale === false) { PosnicPro.alert('error', PosnicPro.i18n.t('lang_this_product_is_hidden_from_sales_your_bas', 'This product is hidden from sales. Your basket has not been changed.')); return; }
                cache[id] = { at: Date.now(), json: JSON.stringify(response.data) };
                onData(JSON.parse(JSON.stringify(response.data)));
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    clear: function () {
        PosnicPro.sales.itemCache._map = {};
        PosnicPro.sales._billingCatalogue = null;
        PosnicPro.sales._catalogueRefreshing = false;
        if (PosnicPro.sales._visibleShelf) PosnicPro.sales._visibleShelf.pending = false;
        PosnicPro.sales._catalogueGeneration = (PosnicPro.sales._catalogueGeneration || 0) + 1;
    },
};

// Fetch only the requested shelf page. Search uses its own full-catalogue API.
PosnicPro.sales.loadSalesTilePage = function (offset, categoryId, done, background) {
    var generation = (PosnicPro.sales._catalogueGeneration || 0) + 1;
    PosnicPro.sales._catalogueGeneration = generation;
    PosnicPro.get({ url: 'items/onlineSalesItemsAjaxLists', timeout: background ? 12000 : 0, data: {
        paginate: 'true', tile_page: 'true', limit: 48, offset: offset, category_id: categoryId || ''
    } }, function (response) {
        if (generation !== PosnicPro.sales._catalogueGeneration) return;
        if (!response || response.type !== 'success') { done(response || { type: 'error' }); return; }
        var data = response.data || {};
        done({ type: 'success', data: Array.isArray(data) ? data : data.items || [],
            nextOffset: Number.isInteger(data.next_offset) && data.next_offset > offset ? data.next_offset : null });
    }, function () {
        if (generation === PosnicPro.sales._catalogueGeneration) done({ type: 'error' });
    });
};

// Bound the live grid while retaining the complete catalogue for barcode/name search.
PosnicPro.sales.renderTilePages = function (container, tiles, remote) {
    var page = 0, size = 48;
    var grid = $('<div class="row sale-tile-grid"></div>').appendTo(container);
    var pager = $('<nav class="sale-tile-pages d-flex align-items-center justify-content-between py-3" aria-label="Product pages" data-t-aria-label="lang_product_pages"></nav>').appendTo(container);
    var previous = $('<button type="button" class="btn btn-outline-primary" style="min-height:48px"><lang class="lang_previous">Previous</lang></button>').appendTo(pager);
    var status = $('<span role="status" class="px-2 text-center"></span>').appendTo(pager);
    var next = $('<button type="button" class="btn btn-outline-primary" style="min-height:48px"><lang class="lang_next">Next</lang></button>').appendTo(pager);
    function draw() {
        PosnicPro.sales.itemsMenu.variantPop.close();
        grid.html(tiles.slice(page * size, (page + 1) * size).join(''));
        var hasPrevious = remote ? remote.offset > 0 : page > 0;
        var hasNext = remote ? remote.nextOffset !== null : (page + 1) * size < tiles.length;
        previous.prop('disabled', !hasPrevious).prop('hidden', !hasPrevious);
        next.prop('disabled', !hasNext).prop('hidden', !hasNext);
        status.text(remote ? (tiles.length ? (remote.offset + 1) + '–' + (remote.offset + tiles.length) : '0') : tiles.length ? (page * size + 1) + '–' + Math.min((page + 1) * size, tiles.length) + ' / ' + tiles.length : 'No items');
        pager.toggleClass('d-none', remote ? remote.offset === 0 && remote.nextOffset === null : tiles.length <= size);
        container.closest('#sales_new_productList,#sales_new_categoryList').scrollTop(0);
        PosnicPro.sales.itemsMenu.clickEffect();
    }
    previous.on('click', function () { if (remote) { previous.add(next).each(function () { $(this).data('was-disabled', this.disabled).prop('disabled', true); }); remote.load(Math.max(0, remote.offset - size)); return; } if (page > 0) { page--; draw(); } });
    next.on('click', function () { if (remote) { previous.add(next).each(function () { $(this).data('was-disabled', this.disabled).prop('disabled', true); }); remote.load(remote.nextOffset); return; } if ((page + 1) * size < tiles.length) { page++; draw(); } });
    draw();
};

PosnicPro.sales.categoryPicture = function (name, image) {
    if (image && !/(^|\/)category\.svg(?:[?#]|$)/i.test(image)) return image;
    var categoryIcons = {
        "a: miscellaneous": "shop",
        "a: pennies products": "coins",
        "a: £1 plus": "pound",
        "baby": "baby",
        "barbecue": "barbecue",
        "battery": "battery",
        "bedding": "bed",
        "bicycle": "bicycle",
        "birthday & party": "balloons",
        "body care": "care",
        "body lotion": "lotion",
        "body wear": "clothing",
        "candles": "candle",
        "car accessories": "car",
        "car stuff": "steering",
        "cigarettes": "cigarette",
        "confectionary": "sweet",
        "cosmetic": "cosmetics",
        "calor gas": "gas",
        "decoration": "decoration",
        "disposable cigarettes": "vape",
        "diy": "tools",
        "dog food": "dogfood",
        "door and furniture": "door",
        "drinks": "drink",
        "dylon": "dye",
        "e-liquid": "eliquid",
        "electricals": "plug",
        "facial wipes": "wipes",
        "first aid": "firstaid",
        "food": "groceries",
        "gardening": "garden",
        "glassware": "glass",
        "groceries": "food",
        "halloween": "halloween",
        "home fragrance": "fragrance",
        "household": "household",
        "insect killer": "insect",
        "kitchen accessories": "kitchen",
        "medicine": "medicine",
        "pad locks": "padlock",
        "paint": "paint",
        "party": "party",
        "pest control": "pest",
        "pet food": "petfood",
        "pets": "paw",
        "phone accessories": "phone",
        "plastic boxes": "boxes",
        "plastic products": "plastic",
        "plumbing": "pipe",
        "rat & mouse killer": "mouse",
        "rizla": "papers",
        "rustins": "varnish",
        "smoking": "smoking",
        "stationery": "stationery",
        "sweets": "sweets",
        "taps": "tap",
        "tissue paper": "tissue",
        "toilet accessories": "toilet",
        "toiletries": "toiletries",
        "tooth brushes": "toothbrush",
        "toys": "toys",
        "travel supplies": "travel",
        "valuepack": "valuepack",
        "winter supplies": "winter",
        "xmas": "xmas"
};
    var categoryName = (name || "").trim().toLowerCase().replace(/\s+/g, " ");
    if (categoryIcons[categoryName]) return "static/images/categories/" + categoryIcons[categoryName] + ".svg";
    var groups = [
        [/baby/i, 'baby'], [/barbecue|kitchen|cook|disposable(?! cigarette)|household/i, 'kitchen'],
        [/batter|electri|bulb/i, 'battery'], [/bed|linen/i, 'bed'], [/bicycle|bike/i, 'bicycle'],
        [/birthday|party|decora|christmas/i, 'party'], [/body(?! wear)|cosmetic|beauty|hair|lotion|toiletr/i, 'care'],
        [/wear|cloth|dylon|shoe/i, 'clothing'], [/candle/i, 'candle'], [/car|motor|auto/i, 'car'],
        [/cigarette|e-liquid|vape|tobacco/i, 'shop'], [/food|pet|dog|cat/i, 'food'],
        [/confection|sweet|chocol/i, 'sweet'], [/gas/i, 'gas'], [/diy|tool|door|furniture|hardware/i, 'tools'],
        [/drink|beverage/i, 'drink'], [/garden/i, 'garden'], [/clean|laundry/i, 'cleaning'],
        [/station|paper|office/i, 'stationery'], [/pennies|pound|£|products/i, 'tag']
    ];
    for (var i = 0; i < groups.length; i++) if (groups[i][0].test(name || '')) return 'static/images/categories/' + groups[i][1] + '.svg';
    return 'static/images/categories/shop.svg';
};

PosnicPro.sales.itemsMenu = {
    /*sales Product Display*/
    onlineProductList: function (categoryId, offset, background) {
        categoryId = typeof categoryId === "string" ? categoryId : "";
        offset = offset || 0;
        /* crash-hunt probe gate: skippable render */
        if (window.__posnicSkip === 'menu' || window.__posnicSkip === 'all') { return; }
        var spinner;
        var sales = PosnicPro.sales;
        var branch = PosnicPro.local.get('branch_id_set');
        var shelf = sales._visibleShelf;
        if (!background) {
            sales._visibleShelf = null;
            // Superseded tile responses are intentionally ignored. Retire their
            // spinner now, before the next request takes ownership of the shelf.
            var loader = $(".loader-product");
            loader.children(".sale-tile-loading").remove();
            spinner = $("<div class='loadingSpinner sale-tile-loading'></div>").appendTo(loader);
            $('#sales_new_productList').show();
            $('#sales_new_categoryList').hide();
        }
        sales.loadSalesTilePage(offset, categoryId, function (response) {
            if (spinner) spinner.remove();
            if (branch !== PosnicPro.local.get('branch_id_set')) return;
            if (background) {
                shelf.pending = false;
                if (response.type !== 'success' || !sales.shelfVisible(shelf)) return;
                if (!response.data.length && offset) {
                    sales.itemsMenu.onlineProductList(categoryId, 0);
                    return;
                }
            }
            if (response.type === 'success') {
                var snapshot = JSON.stringify([response.data, response.nextOffset]);
                if (background && snapshot === shelf.snapshot) return;
                var scroll = background ? $('#sales_new_productList').scrollTop() : 0;
                sales.itemCache._map = {};
                sales._visibleShelf = { branch: branch, category: categoryId, offset: offset, snapshot: snapshot };
                var getItemdata = response.data;
                /* The panel lives on <body>, so removing the grid does not take
                   it with it - a category change would otherwise leave a list
                   of sizes floating over a shelf that no longer contains them. */
                PosnicPro.sales.itemsMenu.variantPop.close();
                $('#item-lists').remove();
                $('#sales_new_productList').append(' <div class="col-md-12" id="item-lists">');
                if (categoryId) $('<button type="button" class="btn btn-outline-primary mb-3"><lang class="lang_categories">Categories</lang></button>').appendTo('#item-lists').on('click', PosnicPro.sales.categoryMenu.listCategories);
                var currency = PosnicPro.local.get('currencySign');
                /*
                 * Variant families (V1): members of a family collapse into
                 * ONE tile - "Shirt", not five unrelated "Shirt / ..."
                 * tiles - and the tile opens a picker. Only groups with 2+
                 * members present collapse; a lone member stands alone.
                 */
                var families = {};
                (getItemdata || []).forEach(function (it) {
                    var gid = it.variant_group_id;
                    if (gid) { (families[gid] = families[gid] || []).push(it); }
                });
                PosnicPro.sales.itemsMenu._families = families;
                var renderedGroups = {};
                if (getItemdata && getItemdata.length > 0) {
                    /*
                     * One wrapper, carrying the grid class. It used to open a div
                     * and then - on the first pass, the only time i % length is 0 -
                     * close it again and open a plain .row, leaving an EMPTY div
                     * behind and putting every tile in a container the grid rules
                     * did not match. That is why the tiles kept their old layout
                     * however often the CSS was corrected.
                     *
                     * The class must be here: Parked and Recent Sales render into
                     * #item-lists too, so the grid must not claim every child.
                     */
                    var tiles = [], app;
                    for (var i = 0; i < getItemdata.length; i++) {
                        var familyGid = getItemdata[i]['variant_group_id'];
                        var familyRows = familyGid && families[familyGid];
                        if (familyRows && familyRows.length > 1) {
                            if (renderedGroups[familyGid]) { continue; }
                            renderedGroups[familyGid] = true;
                            tiles.push(PosnicPro.sales.itemsMenu._familyTile(familyRows, currency));
                            continue;
                        }
                        var list_item_name = PosnicPro.itemName ? PosnicPro.itemName(getItemdata[i]) : (getItemdata[i].item_name || getItemdata[i].name);
                        // the name reaches two attributes and a text node; escape
                        // once. It used to be truncated at 30 chars in JS, which is
                        // why the two-line CSS clamp had nothing to wrap.
                        var _escName = $('<i>').text(list_item_name == null ? '' : list_item_name).html();
                        var taxEnabled = true;
                        try { taxEnabled = JSON.parse(PosnicPro.local.get('general_settings') || '{}').module_tax_enable !== false; } catch (e) {}
                        var pricing = PosnicBillingSearch.price(getItemdata[i], taxEnabled, PosnicPro.sales.currencyDigits);
                        var price = pricing.price;
                        var image_path = (getItemdata[i]['image'] && getItemdata[i]['image'] !== "item.svg") ? getItemdata[i]['image'] : 'static/images/default/item.svg';
                        let items_expiry_date = getItemdata[i]['items_expiry_date'];
                        if (!PosnicBillingSearch.expired(items_expiry_date)) {
                            // Subtle, light-grey stock count on the card - only when the item
                            // tracks inventory. Fails safe (shows nothing) if the field is absent.
                            var _trackInv = getItemdata[i]['track_inventory'];
                            var _stockHtml = '';
                            if (_trackInv === true || _trackInv === 'true') {
                                var _aq = getItemdata[i]['available_quantity'];
                                _aq = (_aq === undefined || _aq === null || _aq === '') ? 0 : _aq;
                                _stockHtml = '<div class="text-center wsk-cp-stock">' + (Number(_aq) <= 0
                                    ? '<lang class="lang_out_of_stock_2">Out of stock</lang>'
                                    : Number(_aq) + ' <lang class="lang_in_stock">in stock</lang>') + '</div>';
                            }
                            /* Tile colour (Loyverse study L2): an item without a real
                               image but with a chosen colour renders a coloured tile
                               with its initial - an image always wins. */
                            /*
                             * The shipped placeholder is marked as one.
                             *
                             * It is a drawing of a gift box on transparency, not a
                             * photograph, and the photo plate exists to stop a
                             * white product shot glaring against a dark card. Framing
                             * the placeholder puts a big pale panel on a tile that has
                             * nothing to show - which is exactly the "background looks
                             * light or gray" report, four times over on one screen.
                             */
                            var _isPlaceholder = getItemdata[i]['image'] === 'item.svg';
                            var _tileHtml = '<div class="wsk-cp-img' + (_isPlaceholder ? ' wsk-cp-img-placeholder' : '') + '">'
                                + '<img loading="lazy" decoding="async" src="' + image_path + '" alt="Product" class="img-responsive" /></div>';
                            var _rt = PosnicPro.resolveTile(getItemdata[i]);
                            var _tileColor = _rt.color;
                            if (getItemdata[i]['image'] === 'item.svg' && _tileColor) {
                                var _initial = getItemdata[i]['plu_code']
                                    ? String(getItemdata[i]['plu_code'])
                                    : String(list_item_name || '?').trim().charAt(0).toUpperCase();
                                var _shapeCss = PosnicPro.tileShapeCss(_rt.shape || '', '8px');
                                // Same square slot the product image fills, but the shape
                                // sits centered at ~62% with breathing room - the default
                                // illustration has built-in whitespace, and the tile should
                                // read the same visual size (owner report).
                                _tileHtml = '<div class="wsk-cp-img"><div style="width:100%;aspect-ratio:1/1;display:flex;align-items:center;justify-content:center;">' +
                                    '<div style="width:62%;aspect-ratio:1/1;' + _shapeCss + 'background:' + _tileColor + ';display:flex;align-items:center;justify-content:center;color:#fff;font-size:34px;font-weight:700;">' + _initial + '</div>' +
                                    '</div></div>';
                            }
                            var product = '<div class="wsk-cp cbutton--effect-novak" id="' + getItemdata[i]['id'] + '" onclick="PosnicPro.sales.itemsMenu.addToLineItemsList(this.id, true)">' +
                                '<div class="wsk-cp-product">' +
                                '<div class="description-prod">' +
                                '<p data-searchval="' + _escName + '" data-toggle="tooltip" title="' + _escName + '">' + _escName + '</p>' +
                                '</div>' +
                                _tileHtml +
                                '<div class="wsk-cp-text mt-3">' +
                                '<div class="price-text-color">' +
                                '<div class="text-center"><span class="price">' + currency + '&nbsp;' + price.toFixed(PosnicPro.sales.currencyDigits ?? 2) + '</span></div>' +
                                '</div>' + _stockHtml +
                                '</div>' +
                                '</div>' +
                                '</div>';
                            tiles.push(product);
                            //app = app + '<a style="padding-right:5px;" href="javascript:void(0)" data-searchval="' + list_item_name + '" class="search-product" data-toggle="tooltip" title="' + list_item_name + " ( Available Stock : " + item_stock + ' )" id="' + getItemdata[i]['id'] + '" onclick="PosnicPro.sales.itemsMenu.addToLineItemsList(this.id)"><div class="product color01 flat-box waves-effect waves-block"><h3 id="proname">' + list_item_name.slice(0, 6) + '</h3><img loading="lazy" decoding="async" src=' + image_path + ' alt="no image found"><div class="product_two"><div class="mask"><p> </p><h4>' + currency + '<span class="number">' + getItemdata[i]['selling_price'] + ' </span></h4></div></div></div></a>&nbsp;';
                        }
                    }
                    PosnicPro.sales.renderTilePages($('#item-lists'), tiles, { offset: offset, nextOffset: response.nextOffset,
                        load: function (next) { PosnicPro.sales.itemsMenu.onlineProductList(categoryId, next); } });
                } else {
                    app = "<div class='row'></div><div class='row'></div><div class='text-center text-dark'><p><lang class='lang_there_are_no_items_available'>There are no items available ...!!!</lang></p><a href='#/items/new'>Add New Item</a></div>";
                    $('#item-lists').append(app);
                }
                sales._visibleShelf.node = $('#item-lists')[0];
                if (background) $('#sales_new_productList').scrollTop(scroll);
                $('span.number').number(true, 2);
                PosnicPro.sales.itemsMenu.clickEffect();
            } else {
                $('#item-lists .sale-tile-pages button').each(function () {
                    $(this).prop('disabled', $(this).data('was-disabled') === true);
                });
                PosnicPro.alert(response.type, response.message || PosnicPro.i18n.t('lang_could_not_load_items_try_again', 'Could not load items - try again.'));
            }
        }, background);
    },
    /* One tile for the whole family: parent name, "from" price when the
       members differ, combined stock, a variant-count badge. */
    _familyTile: function (rows, currency) {
        var esc = function (s) {
            return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
            });
        };
        var parent = rows[0]['variant_parent_name']
            || String(rows[0]['name'] || '').split(' / ')[0];
        var prices = rows.map(function (r) { return Number(r.selling_price) || 0; });
        var minPrice = Math.min.apply(null, prices);
        var differ = Math.max.apply(null, prices) !== minPrice;
        var stock = 0;
        var tracked = false;
        rows.forEach(function (r) {
            if (r.track_inventory === true || r.track_inventory === 'true') {
                tracked = true;
                stock += Number(r.available_quantity) || 0;
            }
        });
        var image = (rows[0]['image'] !== 'item.svg')
            ? rows[0]['image'] : 'static/images/default/' + rows[0]['image'];
        /* Same as a single item: the shipped placeholder is a drawing, not a
           product shot, and it must not be framed like one. */
        var placeholderClass = rows[0]['image'] === 'item.svg' ? ' wsk-cp-img-placeholder' : '';
        var stockHtml = tracked
            ? '<div class="text-center wsk-cp-stock">' + stock + ' <lang class="lang_in_stock">in stock</lang></div>' : '';
        /*
         * The group id is on the tile as DATA, not only inside the onclick.
         * The hover path finds the tile first and has to ask it what family it
         * is - reading that back out of an onclick string would work until the
         * first name with an apostrophe in it.
         */
        return '<div class="wsk-cp wsk-variant cbutton--effect-novak" tabindex="0" ' +
            'data-variant-group="' + esc(rows[0]['variant_group_id']) + '" ' +
            'onclick="PosnicPro.sales.itemsMenu.openVariantPicker(\'' + esc(rows[0]['variant_group_id']) + '\', this)">' +
            '<div class="wsk-cp-product">' +
            '<div class="description-prod">' +
            '<p data-searchval="' + esc(parent) + '" data-toggle="tooltip" title="' + esc(parent) + '">' +
            esc(parent) +
            ' <span class="badge badge-light">' + rows.length + '</span></p>' +
            '</div>' +
            '<div class="wsk-cp-img' + placeholderClass + '"><img loading="lazy" decoding="async" src="' + esc(image) + '" alt="Product" class="img-responsive" /></div>' +
            '<div class="wsk-cp-text mt-3">' +
            '<div class="price-text-color">' +
            '<div class="text-center"><span class="price">' + (differ ? 'from ' : '') +
            currency + '&nbsp;' + minPrice.toFixed(PosnicPro.sales.currencyDigits ?? 2) + '</span></div>' +
            '</div>' + stockHtml +
            '</div>' +
            '</div>' +
            '</div>';
    },
    /*
     * ============================================================
     * THE VARIANT CHOOSER
     *
     * Owner: "when sales item choose variant choose it opens in center of the
     * page, move movement is bit taking time, better show near to item or
     * attached to item on hover might better. we can reduce the click. make
     * sure we handled for touch screen users too."
     *
     * It was a Bootstrap modal: a backdrop, a fade, and a panel in the middle
     * of the screen. Three costs, and the third is the one that matters.
     *
     *   - The eye loses the tile. You tap "Shirt" in the top-left corner and
     *     the answer appears 400px away, with no line back to what you tapped.
     *   - The hand travels there and back for every single sale. Over a day at
     *     a counter that is the difference people describe as "slow".
     *   - It costs TWO actions where one would do: open, then choose. A mouse
     *     is already over the tile - it has said which family it wants just by
     *     being there.
     *
     * So the list now opens against the tile, and for a mouse it opens on
     * hover, which makes the whole interaction a single click on the size you
     * want. Nothing is added by hovering; hover only ever SHOWS.
     *
     * TOUCH IS NOT A MOUSE WITH A SLOW CURSOR
     *
     * A touch screen has no hover to read intent from, and browsers fake one:
     * a tap emits pointerover, mouseover and click at the same spot. Bound
     * naively, a till with a touch screen would open the list under the
     * finger and let the follow-up click land on whatever row happened to be
     * there - adding a random size to the sale. That is a bug a cashier can
     * only find at the counter, in front of a customer.
     *
     * Hence: hover opens ONLY for pointerType 'mouse'; touch opens on tap and
     * ignores row taps for a moment afterwards, so a synthesised click cannot
     * choose for somebody. Rows are 44px, which is a thumb, not a cursor.
     * ============================================================
     */
    variantPop: {
        /* Long enough that sweeping the mouse across a shelf of tiles does not
           strobe panels open; short enough that stopping on one feels instant. */
        OPEN_DELAY: 110,
        /* The grace to cross the gap from tile to panel. Without it the panel
           closes in the space between them and the list can never be reached. */
        CLOSE_DELAY: 220,
        /* A tap synthesises a click ~0-300ms later at the same coordinates.
           Rows refuse it for this long so the panel cannot choose for anybody. */
        TOUCH_GUARD: 350,

        _gid: null,
        _tile: null,
        _openTimer: null,
        _closeTimer: null,
        _openedAt: 0,
        _byTouch: false,
        _bound: false,

        isOpen: function () { return !!document.getElementById('variant_pop'); },

        /*
         * Is this family a MATRIX, and if so, what are its two axes?
         *
         * Owner: "hope you take care of if product had matrix variant. so we
         * might think like sub menu."
         *
         * A one-axis family is six sizes. A two-axis family is six sizes TIMES
         * five colours, and a flat list of thirty rows in a panel is not a
         * chooser - it is a wall. Worse, it is sorted by a compound string, so
         * "Red / L" sits between "Red / M" and "Red / S" and the sizes of one
         * colour are not even together.
         *
         * HOW A MATRIX IS RECOGNISED. The item form writes both axes into one
         * string - variant_axis is "Colour / Size" and variant_value is
         * "Red / L" - because the server treats variant_value as an opaque
         * unique key and a compound value needed nothing added to the model.
         * So the axes are recovered by splitting on the same separator.
         *
         * AND THE SEPARATOR IS LEGAL INSIDE A VALUE. A colour genuinely called
         * "Black / White" splits into three parts and the whole reading is
         * wrong - a shop would see sizes filed under colours that do not exist.
         * So this refuses unless EVERY value splits into exactly as many parts
         * as there are axes. When it refuses, the flat list is used, which is
         * what shipped before and is never wrong, only long. Degrading to
         * "correct but less clever" is the only safe direction here.
         */
        analyse: function (rows) {
            var flat = { matrix: false };
            if (!rows || rows.length < 2) { return flat; }

            var axisLabel = String(rows[0].variant_axis || '');
            var axes = axisLabel.split(' / ').map(function (a) { return a.trim(); });
            /* Two, exactly. One axis is already a plain list, and the form
               cannot produce three - so a three-part label is a value that ate
               its separator, not a third axis. */
            if (axes.length !== 2 || !axes[0] || !axes[1]) { return flat; }

            var groups = [];
            var index = {};
            for (var i = 0; i < rows.length; i++) {
                var value = String(rows[i].variant_value || '');
                var parts = value.split(' / ');
                if (parts.length !== 2) { return flat; }
                var first = parts[0].trim();
                var second = parts[1].trim();
                if (!first || !second) { return flat; }
                if (!index[first]) {
                    index[first] = { value: first, members: [] };
                    groups.push(index[first]);
                }
                index[first].members.push({ label: second, row: rows[i] });
            }
            /* A "matrix" with one column is a one-axis family that happens to
               carry a two-part label. Two columns of one thing each is more
               clicks than the flat list, not fewer. */
            if (groups.length < 2) { return flat; }
            return { matrix: true, axes: axes, groups: groups };
        },


        esc: function (s) {
            return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
            });
        },

        cancelTimers: function () {
            clearTimeout(PosnicPro.sales.itemsMenu.variantPop._openTimer);
            clearTimeout(PosnicPro.sales.itemsMenu.variantPop._closeTimer);
        },

        close: function () {
            var self = PosnicPro.sales.itemsMenu.variantPop;
            self.cancelTimers();
            var el = document.getElementById('variant_pop');
            if (el && el.parentNode) { el.parentNode.removeChild(el); }
            if (self._tile) { self._tile.classList.remove('wsk-variant-open'); }
            self._gid = null;
            self._tile = null;
            self._byTouch = false;
        },

        /*
         * Positioned against the tile in VIEWPORT coordinates, so it is immune
         * to whatever the grid's own scrolling and overflow rules are doing.
         * An absolutely-positioned panel inside the grid would be clipped by
         * the same overflow that makes the grid scroll.
         */
        place: function () {
            var self = PosnicPro.sales.itemsMenu.variantPop;
            var pop = document.getElementById('variant_pop');
            var tile = self._tile;
            if (!pop || !tile) { return; }

            var r = tile.getBoundingClientRect();
            var vw = window.innerWidth;
            var vh = window.innerHeight;
            var gap = 4;
            var edge = 8;

            /* Measured with no cap first: the cap depends on which side it
               ends up on, and that depends on how tall it wants to be. */
            pop.style.maxHeight = 'none';
            pop.style.minWidth = Math.max(190, Math.round(r.width)) + 'px';
            var want = pop.offsetHeight;

            var below = vh - r.bottom - gap - edge;
            var above = r.top - gap - edge;
            var useBelow = want <= below || below >= above;
            var room = Math.max(140, useBelow ? below : above);
            pop.style.maxHeight = room + 'px';

            var h = Math.min(want, room);
            pop.style.top = Math.round(useBelow ? r.bottom + gap : r.top - gap - h) + 'px';

            /* Left-aligned to the tile so the panel reads as belonging to it,
               then pulled back inside the window - a tile in the last column
               would otherwise hang the list off the right-hand edge. */
            var w = pop.offsetWidth;
            var left = r.left;
            if (left + w > vw - edge) { left = vw - edge - w; }
            if (left < edge) { left = edge; }
            pop.style.left = Math.round(left) + 'px';
        },

        /*
         * The leaf rows: the things that actually go on the sale.
         *
         * One axis or two, the bottom of the tree is always a real item with a
         * price, a stock figure and an id - so it is rendered in one place and
         * both paths use it. Two renderers would drift, and the way they would
         * drift is that one of them stops showing stock.
         */
        leafRows: function (leaves, currency) {
            var esc = PosnicPro.sales.itemsMenu.variantPop.esc;
            return leaves.map(function (leaf) {
                var r = leaf.row;
                var tracked = r.track_inventory === true || r.track_inventory === 'true';
                var qty = Number(r.available_quantity) || 0;
                /* Out of stock is shown, not hidden: a shop that sells the last
                   one still wants the row there, and a missing row reads as a
                   product that was never set up. */
                var stock = tracked
                    ? '<span class="vp-stock' + (qty <= 0 ? ' vp-stock-out' : '') + '">'
                      + (qty <= 0 ? 'none left' : qty + ' left') + '</span>'
                    : '';
                return '<button type="button" class="vp-row" data-item-id="' + esc(r.id) + '">'
                    + '<span class="vp-label">' + esc(leaf.label) + stock + '</span>'
                    + '<span class="vp-price">' + esc(currency) + '&nbsp;'
                    + (Number(r.selling_price) || 0).toFixed(PosnicPro.sales.currencyDigits ?? 2) + '</span>'
                    + '</button>';
            }).join('');
        },

        /*
         * The two-level chooser, DOCKED rather than flown out.
         *
         * The ask was for a sub-menu, and this is one - it is just attached to
         * its parent instead of hovering beside it, for three reasons that all
         * bite at a counter.
         *
         *   A flown-out submenu has to be positioned, flipped at the screen
         *   edge, and kept open while the pointer crosses the gap to it. That
         *   is the diagonal-travel problem every desktop menu has, and it is
         *   worse here because the panel is already anchored to a tile that may
         *   itself be in the last column.
         *
         *   On a touch screen there is no hover to fly out ON, so the whole
         *   mechanism would need a second, different interaction anyway - and
         *   this till is sold for touch screens.
         *
         *   Docked, both levels are visible at once. A mouse can go straight to
         *   the size it wants in one movement, because the sizes are already on
         *   screen; nothing has to be summoned first.
         *
         * The columns are DERIVED FROM THE ROWS, so a sparse matrix is handled
         * without knowing it is sparse: if Red was only ever stocked in S and M,
         * Red shows S and M. Listing every theoretical combination would offer
         * sizes that do not exist as items, and choosing one could only fail.
         */
        matrixHtml: function (shape, currency) {
            var self = PosnicPro.sales.itemsMenu.variantPop;
            var esc = self.esc;
            var first = shape.groups.map(function (g, i) {
                return '<button type="button" class="vp-axis' + (i === 0 ? ' is-active' : '') + '"'
                    + ' data-axis-value="' + esc(g.value) + '">'
                    + '<span>' + esc(g.value) + '</span>'
                    + '<span class="vp-axis-count">' + g.members.length + '</span>'
                    + '</button>';
            }).join('');

            return '<div class="vp-matrix">'
                + '<div class="vp-col vp-col-axis">'
                + '<div class="vp-col-head">' + esc(shape.axes[0]) + '</div>'
                + '<div class="vp-col-body">' + first + '</div>'
                + '</div>'
                + '<div class="vp-col vp-col-leaf">'
                + '<div class="vp-col-head">' + esc(shape.axes[1]) + '</div>'
                + '<div class="vp-col-body vp-list" id="vp_leaves">'
                + self.leafRows(shape.groups[0].members, currency)
                + '</div>'
                + '</div>'
                + '</div>';
        },

        /*
         * Move to another first-axis value.
         *
         * Deliberately NOT behind the touch guard that protects the leaf rows.
         * That guard exists because a tap on the tile synthesises a click a
         * moment later, and honouring it on a LEAF would add a random size to a
         * real sale. Choosing a colour adds nothing and can be undone by
         * choosing another, so guarding it would only mean the first tap after
         * opening does nothing - which reads as a dead panel.
         */
        selectAxis: function (value) {
            var self = PosnicPro.sales.itemsMenu.variantPop;
            var shape = self._shape;
            if (!shape || !shape.matrix) { return; }
            var group = null;
            shape.groups.forEach(function (g) { if (g.value === value) { group = g; } });
            if (!group) { return; }

            var body = document.getElementById('vp_leaves');
            if (body) {
                body.innerHTML = self.leafRows(group.members, PosnicPro.local.get('currencySign'));
            }
            var buttons = document.querySelectorAll('#variant_pop .vp-axis');
            for (var i = 0; i < buttons.length; i++) {
                buttons[i].classList.toggle('is-active',
                    buttons[i].getAttribute('data-axis-value') === value);
            }
            /* The panel changes height when one colour has more sizes than
               another, and it is positioned against a tile it must stay
               attached to. */
            self.place();
        },

        open: function (groupId, tile, byTouch) {
            var self = PosnicPro.sales.itemsMenu.variantPop;
            var rows = (PosnicPro.sales.itemsMenu._families || {})[groupId] || [];
            if (!rows.length || !tile) { return; }

            self.cancelTimers();
            if (self._gid === groupId && self.isOpen()) {
                /* Already showing this family. Re-tapping the tile must not
                   toggle it shut - somebody reaching for a size and clipping
                   the tile on the way would lose the list they were aiming at. */
                self.place();
                return;
            }
            self.close();
            self.bind();

            var esc = self.esc;
            var currency = PosnicPro.local.get('currencySign');
            var parent = rows[0]['variant_parent_name']
                || String(rows[0]['name'] || '').split(' / ')[0];

            var shape = PosnicPro.sales.itemsMenu.variantPop.analyse(rows);
            self._shape = shape;

            var el = document.createElement('div');
            el.id = 'variant_pop';
            el.className = 'variant-pop' + (shape.matrix ? ' variant-pop-matrix' : '');
            el.setAttribute('role', 'menu');
            el.setAttribute('aria-label', parent);
            el.innerHTML =
                '<div class="vp-head">' + esc(parent) +
                '<button type="button" class="vp-close" aria-label="Close" data-t-aria-label="lang_close_title">&times;</button></div>' +
                (shape.matrix
                    ? PosnicPro.sales.itemsMenu.variantPop.matrixHtml(shape, currency)
                    : '<div class="vp-list">'
                        + PosnicPro.sales.itemsMenu.variantPop.leafRows(
                            rows.map(function (r) {
                                return {
                                    label: r.variant_value
                                        || String(r.name || '').split(' / ').slice(1).join(' / ')
                                        || r.name,
                                    row: r
                                };
                            }), currency)
                        + '</div>');
            document.body.appendChild(el);

            self._gid = groupId;
            self._tile = tile;
            self._byTouch = byTouch === true;
            self._openedAt = Date.now();
            tile.classList.add('wsk-variant-open');
            self.place();
        },

        /*
         * One set of listeners for the life of the page, on document.
         *
         * Delegated rather than bound per tile because the grid is rebuilt
         * wholesale on every category change and search keystroke - per-tile
         * handlers would be re-attached hundreds of times a shift, and the old
         * tiles they were attached to are already gone.
         */
        bind: function () {
            var self = PosnicPro.sales.itemsMenu.variantPop;
            if (self._bound) { return; }
            self._bound = true;

            var tileOf = function (t) {
                return t && t.closest ? t.closest('.wsk-variant') : null;
            };
            var inPop = function (t) {
                return !!(t && t.closest && t.closest('#variant_pop'));
            };

            /*
             * pointerover, not mouseenter: mouseenter carries no pointerType,
             * and pointerType is the whole difference between a mouse saying
             * "show me this" and a touch screen faking one.
             */
            document.addEventListener('pointerover', function (e) {
                if (e.pointerType !== 'mouse') { return; }
                if (inPop(e.target)) {
                    self.cancelTimers();
                    /* Pointing at a colour shows its sizes, the way a menu
                       works - no click needed to look. Nothing is added by
                       pointing, here or anywhere else in this panel. */
                    var axis = e.target.closest ? e.target.closest('#variant_pop .vp-axis') : null;
                    if (axis) { self.selectAxis(axis.getAttribute('data-axis-value')); }
                    return;
                }

                var tile = tileOf(e.target);
                if (tile) {
                    var gid = tile.getAttribute('data-variant-group');
                    self.cancelTimers();
                    if (gid && gid === self._gid && self.isOpen()) { return; }
                    self._openTimer = setTimeout(function () {
                        self.open(gid, tile, false);
                    }, self.OPEN_DELAY);
                    return;
                }

                /* Off both. Scheduled rather than immediate, so the pointer can
                   cross the few pixels between tile and panel. */
                if (self.isOpen() || self._openTimer) {
                    clearTimeout(self._openTimer);
                    clearTimeout(self._closeTimer);
                    self._closeTimer = setTimeout(function () { self.close(); }, self.CLOSE_DELAY);
                }
            });

            document.addEventListener('click', function (e) {
                if (inPop(e.target)) { return; }
                if (tileOf(e.target)) { return; }   // the tile's own onclick opens it
                self.close();
            });

            /* The panel is placed in viewport coordinates, so anything that
               moves the tile relative to the viewport has to move it too.
               Capture, because scroll does not bubble. */
            var replace = function () { if (self.isOpen()) { self.place(); } };
            document.addEventListener('scroll', replace, true);
            window.addEventListener('resize', replace);

            document.addEventListener('keydown', function (e) {
                /* A focused tile is a div, and a div does not turn Enter into
                   a click the way a button does - without this the tiles are
                   reachable by Tab and do nothing when you get there. */
                if (e.key === 'Enter' || e.keyCode === 13) {
                    var tile = tileOf(e.target);
                    if (tile) {
                        e.preventDefault();
                        self.open(tile.getAttribute('data-variant-group'), tile, false);
                        var first = document.querySelector('#variant_pop .vp-row');
                        if (first) { first.focus(); }
                        return;
                    }
                }
                if (!self.isOpen()) { return; }
                if (e.key === 'Escape' || e.keyCode === 27) {
                    /* Held BEFORE closing: close() clears _tile, and reading it
                       afterwards focuses nothing at all. */
                    var from = self._tile;
                    self.close();
                    /* Focus goes back where it came from, or it lands on body
                       and the next Tab restarts from the top of the page. */
                    if (from && from.focus) { from.focus(); }
                }
            });

            /* Row selection, delegated for the same reason as the rest. */
            document.addEventListener('click', function (e) {
                var axis = e.target && e.target.closest
                    ? e.target.closest('#variant_pop .vp-axis') : null;
                if (axis) {
                    /* The only route on a touch screen, which has no hover to
                       read intent from. */
                    self.selectAxis(axis.getAttribute('data-axis-value'));
                    return;
                }
                var row = e.target && e.target.closest ? e.target.closest('#variant_pop .vp-row') : null;
                if (row) {
                    /* A tap on the tile synthesises a click here a moment
                       later. Honouring it would add whichever size the panel
                       happened to open under the finger. */
                    if (self._byTouch && Date.now() - self._openedAt < self.TOUCH_GUARD) { return; }
                    PosnicPro.sales.itemsMenu.pickVariant(row.getAttribute('data-item-id'));
                    return;
                }
                if (e.target && e.target.closest && e.target.closest('#variant_pop .vp-close')) {
                    self.close();
                }
            });
        }
    },

    /*
     * The tile's own handler. Reached by a tap, by a click, and by Enter on a
     * focused tile - every route that is not hover.
     */
    openVariantPicker: function (groupId, tile) {
        var self = PosnicPro.sales.itemsMenu.variantPop;
        self.bind();
        /* Only a real pointer event tells us which kind it was; window.event
           is gone by the time a keyboard Enter arrives, and treating that as
           touch would only make the guard slightly more cautious. */
        var ev = window.event;
        var byTouch = !!(ev && ev.pointerType && ev.pointerType !== 'mouse');
        if (!tile && ev && ev.target && ev.target.closest) {
            tile = ev.target.closest('.wsk-variant');
        }
        self.open(groupId, tile, byTouch);
    },

    pickVariant: function (item_id) {
        PosnicPro.sales.itemsMenu.variantPop.close();
        PosnicPro.sales.itemsMenu.addToLineItemsList(item_id, true);
    },
    addToLineItemsList: function (item_id, manualPick) {
        PosnicPro.sales.itemCache.get(item_id, function (item) {
            // Browsing includes sold-out products; it must not authorize a sale.
            var tracked = item.track_inventory === true || item.track_inventory === 'true';
            var negative = item.negative_stock === true || item.negative_stock === 'true';
            if (PosnicPro.sales.SaleAction !== 'return' && item.item_kind !== 'service'
                && tracked && !negative && Number(item.available_quantity || 0) <= 0) {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_some_items_are_out_of_stock', 'Some items are out of stock.'));
                return;
            }
            $("#save_submit").removeClass("disabled");
            let hash = window.location.hash.slice(1);
            if (hash === '/sales/new') {
                db.saleAutoFocus.get('1').then(function (data) {
                if ($('#infobar-settings-sidebar-tender-details').hasClass('sidebarview')) return;
                    if (data && data.addSale === true) {
                        $('#sales_new_item_name').focus();
                    } else {
                        $('#sales_new_item_name').blur();
                    }
                });
            }
            PosnicPro.sales.itemsMenu.clickEffect();
            if (manualPick && PosnicPro.sales.SaleAction !== 'return' && PosnicPro.sales.shouldAskQuantity()) {
                PosnicPro.sales.askSearchQuantity(Object.assign({}, item, { _searchDetailsLoaded: true }), item_id);
                return;
            }
            PosnicPro.sales.addSalesLineItems(item);
        });
    },
    clickEffect: function () {

        var support = { animations: Modernizr.cssanimations },
            animEndEventNames = { 'WebkitAnimation': 'webkitAnimationEnd', 'OAnimation': 'oAnimationEnd', 'msAnimation': 'MSAnimationEnd', 'animation': 'animationend' },
            animEndEventName = animEndEventNames[Modernizr.prefixed('animation')],
            onEndAnimation = function (el, callback) {
                var onEndCallbackFn = function (ev) {
                    if (support.animations) {
                        if (ev.target != this)
                            return;
                        this.removeEventListener(animEndEventName, onEndCallbackFn);
                    }
                    if (callback && typeof callback === 'function') {
                        callback.call();
                    }
                };
                if (support.animations) {
                    el.addEventListener(animEndEventName, onEndCallbackFn);
                } else {
                    onEndCallbackFn();
                }
            },
            eventtype = PosnicPro.sales.itemsMenu.mobilecheck() ? 'touchstart' : 'click';

        [].slice.call(document.querySelectorAll('.wsk-cp')).forEach(function (el) {
            el.addEventListener(eventtype, function (ev) {
                classie.add(el, 'cbutton--click');
                onEndAnimation(classie.has(el, 'cbutton--complex') ? el.querySelector('.cbutton__helper') : el, function () {
                    classie.remove(el, 'cbutton--click');
                });
            });
        });
    },
    mobilecheck: function () {
        var check = false;
        (function (a) {
            if (/(android|ipad|playbook|silk|bb\d+|meego).+mobile|avantgo|bada\/|blackberry|blazer|compal|elaine|fennec|hiptop|iemobile|ip(hone|od)|iris|kindle|lge |maemo|midp|mmp|netfront|opera m(ob|in)i|palm( os)?|phone|p(ixi|re)\/|plucker|pocket|psp|series(4|6)0|symbian|treo|up\.(browser|link)|vodafone|wap|windows (ce|phone)|xda|xiino/i.test(a) || /1207|6310|6590|3gso|4thp|50[1-6]i|770s|802s|a wa|abac|ac(er|oo|s\-)|ai(ko|rn)|al(av|ca|co)|amoi|an(ex|ny|yw)|aptu|ar(ch|go)|as(te|us)|attw|au(di|\-m|r |s )|avan|be(ck|ll|nq)|bi(lb|rd)|bl(ac|az)|br(e|v)w|bumb|bw\-(n|u)|c55\/|capi|ccwa|cdm\-|cell|chtm|cldc|cmd\-|co(mp|nd)|craw|da(it|ll|ng)|dbte|dc\-s|devi|dica|dmob|do(c|p)o|ds(12|\-d)|el(49|ai)|em(l2|ul)|er(ic|k0)|esl8|ez([4-7]0|os|wa|ze)|fetc|fly(\-|_)|g1 u|g560|gene|gf\-5|g\-mo|go(\.w|od)|gr(ad|un)|haie|hcit|hd\-(m|p|t)|hei\-|hi(pt|ta)|hp( i|ip)|hs\-c|ht(c(\-| |_|a|g|p|s|t)|tp)|hu(aw|tc)|i\-(20|go|ma)|i230|iac( |\-|\/)|ibro|idea|ig01|ikom|im1k|inno|ipaq|iris|ja(t|v)a|jbro|jemu|jigs|kddi|keji|kgt( |\/)|klon|kpt |kwc\-|kyo(c|k)|le(no|xi)|lg( g|\/(k|l|u)|50|54|\-[a-w])|libw|lynx|m1\-w|m3ga|m50\/|ma(te|ui|xo)|mc(01|21|ca)|m\-cr|me(rc|ri)|mi(o8|oa|ts)|mmef|mo(01|02|bi|de|do|t(\-| |o|v)|zz)|mt(50|p1|v )|mwbp|mywa|n10[0-2]|n20[2-3]|n30(0|2)|n50(0|2|5)|n7(0(0|1)|10)|ne((c|m)\-|on|tf|wf|wg|wt)|nok(6|i)|nzph|o2im|op(ti|wv)|oran|owg1|p800|pan(a|d|t)|pdxg|pg(13|\-([1-8]|c))|phil|pire|pl(ay|uc)|pn\-2|po(ck|rt|se)|prox|psio|pt\-g|qa\-a|qc(07|12|21|32|60|\-[2-7]|i\-)|qtek|r380|r600|raks|rim9|ro(ve|zo)|s55\/|sa(ge|ma|mm|ms|ny|va)|sc(01|h\-|oo|p\-)|sdk\/|se(c(\-|0|1)|47|mc|nd|ri)|sgh\-|shar|sie(\-|m)|sk\-0|sl(45|id)|sm(al|ar|b3|it|t5)|so(ft|ny)|sp(01|h\-|v\-|v )|sy(01|mb)|t2(18|50)|t6(00|10|18)|ta(gt|lk)|tcl\-|tdg\-|tel(i|m)|tim\-|t\-mo|to(pl|sh)|ts(70|m\-|m3|m5)|tx\-9|up(\.b|g1|si)|utst|v400|v750|veri|vi(rg|te)|vk(40|5[0-3]|\-v)|vm40|voda|vulc|vx(52|53|60|61|70|80|81|83|85|98)|w3c(\-| )|webc|whit|wi(g |nc|nw)|wmlb|wonu|x700|yas\-|your|zeto|zte\-/i.test(a.substr(0, 4)))
                check = true
        })(navigator.userAgent || navigator.vendor || window.opera);
        return check;
    }
};
/******** END SALES PRODUCT MENU ********/

/******** START SALES CATEGORY MENU vs CATEGORY'S ITEMS SUB MENU ********/
PosnicPro.sales.categoryMenu = {
    /* --------------------------
     * GET SALES CATEGORY TAGS (OLD FORMAT)
     * -------------------------- */
    listCategories: function () {
        PosnicPro.sales._visibleShelf = null;
        PosnicPro.sales._catalogueGeneration = (PosnicPro.sales._catalogueGeneration || 0) + 1;
        $(".loader-product").children(".sale-tile-loading").remove();
        var loader = $(".loader-category");
        $("<div class='loadingSpinner'></div>").appendTo(loader);

        $('#sales_new_productList').hide();
        $('#sales_new_categoryList').show();

        PosnicPro.get('categories/getCategoriesWithValidItems', function (response) {
            if (response.type === 'success') {
                loader.find(".loadingSpinner:first").remove();
                var categorydata = response.data;

                $('#item-lists').remove();
                $('#category-lists').remove();
                $('#sales_new_categoryList').append('<div class="col col-xs-12" id="category-lists">');

                if (categorydata.length > 0) {
                    /*
                     * ONE grid, no manual row breaks. sale-tile-grid is a CSS
                     * grid that wraps by itself; the old every-fourth-tile
                     * "</div><div class='row'>" split was a Bootstrap relic
                     * that dropped every tile after the fourth OUT of the
                     * grid into plain full-size columns - the owner's "why is
                     * the first row a different size" screenshot, exactly.
                     * The Items tab render above is the pattern.
                     */
                    var app = "<div class='row sale-tile-grid'>";
                    for (var i = 0; i < categorydata.length; i++) {

                        var list_category_name = categorydata[i]['category_name'];
                        var image_path = PosnicPro.sales.categoryPicture(list_category_name, categorydata[i]['category_img']);
                        list_category_name = $('<i>').text(list_category_name || '').html();
                        var _cat = PosnicPro.sales._catTiles[String(categorydata[i]['id'] || '')];

                        app += '<div class="wsk-cp cbutton--effect-novak col-lg-3 col-md-4 col-sm-6 col-12 mb-3" ' +
                            'id="' + categorydata[i]['id'] + '" ' +
                            'onclick="PosnicPro.sales.categoryMenu.listItems(this.id)">' +
                            '<div class="wsk-cp-product">' +
                            '<div class="description-prod">' +
                            '<p data-searchval="' + list_category_name + '">' + list_category_name + '</p>' +
                            '</div>' +
                            '<div class="wsk-cp-img">' +
                            '<img loading="lazy" decoding="async" src="' + image_path + '" alt="Category" class="img-responsive" />' +
                            '</div></div></div>';
                    }
                    app += "</div>";
                    $('#category-lists').append(app);
                } else {
                    $('#category-lists').append("<div class='text-center text-dark'><p><lang class='lang_no_categories_found_with_available_or_nega'>No categories found with available or negative-stock items.</lang></p></div>");
                }

                PosnicPro.sales.itemsMenu.clickEffect();

            } else {
                PosnicPro.alert(response.type, response.message);
            }

        }, 'json');
    },

    /* --------------------------
     * GET SALES CATEGORY PRODUCTS (OLD FORMAT)
     * -------------------------- */
    listItems: function (categoryId) {
        PosnicPro.sales.itemsMenu.onlineProductList(categoryId, 0);
    }
};
PosnicPro.sales.recentMenu = {
    /*Touchsale recent Sales details*/
    salesList: function () {
        PosnicPro.sales._visibleShelf = null;
        PosnicPro.sales._catalogueGeneration = (PosnicPro.sales._catalogueGeneration || 0) + 1;
        $(".loader-product").children(".sale-tile-loading").remove();
        var loader = $(".loader-product");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        $('#sales_new_productList').show();
        $('#sales_new_categoryList').hide();
        $('#item-lists').remove();
        $('#sales_new_productList').append(' <div id="item-lists" style="margin-left: 7px;"/>');
        $('#item-lists').append("<div id='recent_sales_list' class='m-b-30'></div>");
        PosnicPro.get('sales/getLatestSales', function (response) {
            if (response.type === 'success') {
                PosnicPro.sales.recentSaleAction = true;
                loader.find(".loadingSpinner:first").remove();
                var item_data = jQuery.parseJSON(response.data);
                var currency = PosnicPro.local.get('currencySign');
                var esc = function (v) { return $('<i>').text(v == null ? '' : v).html(); };
                var ago = function (d) {
                    if (!d) { return ''; }
                    var mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
                    if (mins < 1) { return 'just now'; }
                    if (mins < 60) { return mins + 'm ago'; }
                    if (mins < 1440) { return Math.round(mins / 60) + 'h ago'; }
                    return Math.round(mins / 1440) + 'd ago';
                };
                $('#recent_sales_list').html('');
                if (item_data.length > 0) {
                    var listHtml = '';
                    $(item_data).each(function (index, params) {
                        var id = params.sales_document_id;
                        var paymentStatus = params.payment_status || '';
                        var isPaid = (String(paymentStatus).toLowerCase() === 'paid');
                        var kotEnabled = (PosnicPro.local.get('table_options') === 'enable');
                        var editIcon = (isPaid || kotEnabled)
                            ? ''
                            : '<a data-module="sales" data-access="write" href="#/sales/' + id + '/edit" class="rs-act btn-success-rgba" data-toggle="tooltip" title="Edit" data-t-title="lang_edit_title"><i class="feather icon-edit-2"></i></a>';
                        var returnIcon = kotEnabled
                            ? ''
                            : '<a data-module="sales" data-access="write" href="#/sales/' + id + '/return" class="rs-act btn-secondary-rgba" data-toggle="tooltip" title="Return" data-t-title="lang_return_title"><i class="feather icon-corner-up-left"></i></a>';
                        var deleteIcon = kotEnabled || !PosnicPro.authority.installationOwner(PosnicPro.local.get('usertype')) || PosnicPro.local.get('allow_sale_hard_delete') !== 'true'
                            ? ''
                            : '<a data-module="sales" data-access="delete" href="#/sales/' + id + '/delete" class="rs-act btn-danger-rgba" data-toggle="tooltip" title="Delete" data-t-title="lang_delete"><i class="feather icon-trash"></i></a>';
                        var isParked = (String(params.sale_process) === 'Hold');
                        var retrieveIcon = isParked
                            ? '<a data-module="sales" data-access="write" href="#/sales/' + id + '/hold" class="rs-act btn-success-rgba" data-toggle="tooltip" title="Retrieve parked sale" data-t-title="lang_retrieve_parked_sale"><i class="feather icon-play-circle"></i></a>'
                            : '';
                        if (isParked) { editIcon = ''; returnIcon = ''; }
                        var pill = isParked
                            ? '<span class="rs-pill hold"><lang class="lang_parked_title">Parked</lang></span>'
                            : isPaid
                                ? '<span class="rs-pill paid"><lang class="lang_paid">Paid</lang></span>'
                                : '<span class="rs-pill unpaid">' + esc(paymentStatus || 'Unpaid') + '</span>';
                        var when = '';
                        try { when = ago(PosnicPro.mongoIdToDate(id)); } catch (e) { /* no time, no label */ }
                        var meta = [esc(params.sales_id), params.number_of_items + ' item' + (params.number_of_items === 1 ? '' : 's')];
                        if (when) { meta.push(when); }
                        listHtml += '<div class="rs-row highlight-select" id="recent_sales_table_row_' + id + '">' +
                            '<div class="rs-main">' +
                            '<div class="rs-cust">' + esc(params.customer_name || 'Walk-in') + '</div>' +
                            '<div class="rs-meta">' + meta.join(' &middot; ') + '</div>' +
                            '</div>' +
                            '<div class="rs-side">' +
                            '<div class="rs-amt">' + currency + '&nbsp;' + Number(params.total_amount || 0).toFixed(2) + '</div>' + pill +
                            '</div>' +
                            '<div class="rs-actions">' +
                            '<a data-module="sales" data-access="read" href="javascript:void(0)" onclick="PosnicPro.sales.peekSale(\'' + id + '\'); return false;" class="rs-act btn-primary-rgba" data-toggle="tooltip" title="View" data-t-title="lang_view"><i class="feather icon-eye"></i></a>' +
                            retrieveIcon + editIcon + returnIcon + deleteIcon +
                            '</div></div>';
                    });
                    $('#recent_sales_list').html(listHtml);
                    PosnicPro.ACLForModule('sales');
                } else {
                    $('#recent_sales_list').html('<div class="text-center text-muted p-t-30 p-b-30"><lang class="lang_no_sales_yet_today_they_will_appear_here_a">No sales yet today - they will appear here as you bill.</lang></div>');
                }
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    editItems: function (id, data, sale) {
        PosnicPro.sales.defaultCustomer = false;
        PosnicPro.sales.setDefaults();

        // When opening a Sales Return from history (sale === 'return'),
        // always show the return item selection screen first and NEVER
        // reuse any previous payment-only tender mode. This prevents
        // flows like KOT payment-only from causing the first Return
        // click in Sales History to jump directly to the tender page.
        if (sale === 'return') {
            PosnicPro.sales.paymentOnlyMode = false;
            PosnicPro.sales.originalSaleData = null;
        }

        var result = data;
        if (sale === 'edit' && result.sale_process === 'Hold' && result.parked_currency_conflict?.currencyChanged) {
            // Avoid rendering historical lines as current outlet prices, even
            // briefly, and never open a tender preview for this direct link.
            PosnicPro.sales.clearChangedHold();
            PosnicPro.sales.editSaleId = id;
            PosnicPro.sales.EditRecentSaleParams = {
                sale_process: 'Hold',
                changedHold: { ...result.parked_currency_conflict, id, beforeEdit: true, stillParked: true }
            };
            PosnicPro.sales.reviewChangedHold();
            return;
        }
        if (sale === 'edit') {
            var extra_discount = (typeof result.extra_discount !== 'undefined' && result.extra_discount !== null) ? result.extra_discount : 0;
            var extra_discount_type = result.extra_discount_type || 'price';
            $('#extraDisc').text(extra_discount);
            $('#extraDisc').editable('setValue', extra_discount);
            PosnicPro.sales.view.changeExtraDiscType(extra_discount_type);
            if (extra_discount !== 0) {
                $('.addDisc-hide-show').show();
                if (PosnicPro.sales.syncNotesCellSpan) { PosnicPro.sales.syncNotesCellSpan(); }
            } else {
                $('.addDisc-hide-show').hide();
                if (PosnicPro.sales.syncNotesCellSpan) { PosnicPro.sales.syncNotesCellSpan(); }
        if (PosnicPro.sales.syncNotesCellSpan) { PosnicPro.sales.syncNotesCellSpan(); }
            }
            $('#extraDisc').prop('disabled', false);
            $('#extraDisc').removeClass('extraDisc');
        }
        $("#sales_new_customer_state").val(result.customer_state);
        $("#sales_new_customer_country").val(result.customer_country);
        $('#billing_room_reference').val(result.room_reference || '');
        if (result.outlet_snapshot) { $('#billing_outlet_label').text(result.outlet_snapshot.name); $('#billing_room_wrap').show(); }
        // Load once with the order, never when opening/reopening payment.
        PosnicPro.sales.charges = (result.charges || []).map(function (charge) {
            return Object.assign({}, charge);
        });
        if (PosnicPro.sales.renderCharges) PosnicPro.sales.renderCharges();
        PosnicPro.sales.clearChangedHold();
        PosnicPro.sales.EditRecentSaleParams = {
            recorded_bill: Object.freeze({
                sales_total: result.sales_total,
                updated_date: result.order_revision,
                collectedTip: sale === 'edit' && String(result.tip_in_total) === 'true'
                    && Number.isFinite(Number(result.tip_amount)) && Number(result.tip_amount) > 0
                    ? Number(result.tip_amount) : 0
            }),
            // Bind a return to the history the operator actually reviewed. Never
            // advance this snapshot on retry. Older responses keep legacy checks.
            expected_return_count: sale === 'return' && Array.isArray(result.items_return)
                ? result.items_return.length : undefined,
            salesperson_credit: result.salesperson_credit,
            captain_payment_plan: result.captain_payment_plan,
            paid_bill_corrected: !!(result.paid_bill_corrections && result.paid_bill_corrections.length),
            updated_date: result.updated_date,
            outlet_id: result.outlet_id,
            outlet_snapshot: result.outlet_snapshot,

            "sale_inline_item_price": result.item_price,
            "sale_inline_discount_value": result.sale_inline_discount_value,
            "sale_inline_discount_pervalue": result.sale_inline_discount_pervalue,
            "sale_process": result.sale_process,
            "customer_id": result.customer_id,
            "customer_name": result.customer_name,
            "customer_address": result.customer_address,
            "customer_phone": result.customer_phone,
            "customer_email": result.customer_email,
            "customer_state": result.customer_state,
            "customer_country": result.customer_country,
            "customer_gst_type": result.customer_gst_type,
            "customer_gst_number": result.customer_gst_number,
            "customer_partial": (typeof result.customer_partial !== 'undefined' && result.customer_partial !== null)
                ? (result.customer_partial === true || String(result.customer_partial).toLowerCase() === 'true')
                : false,
            "sales_new_customer_partial_balance": result.partial_check,
            "customer_balance": result.customer_balance,
            "partial_amounts": result.partial_balance,
            "wallet_amount": result.wallet_amount,
            "payment_mode": (!!(result.payment_mode)) ? result.payment_mode : 'Cash',
            "payment_description": result.payment_description,
            "sales_description": result.sales_description,
            "discount_description": result.discount_description,
            "tax": result.tax,
            "discount": result.discount,
            "user_id": result.user_id,
            "user_name": result.user_name,
            "payment_pending": result.payment_pending,
            "payment_status": result.payment_status,
            "partial_check": result.partial_check,
            "multi_payment": result.multi_payment,
            "sales_total": result.sales_total,
            // "table_id": result.table_id,
            "table_number": result.table_number,
            "person_count": result.person_count,
            "dine_type": result.dine_type || '',
            // Preserve person count (pax) for KOT / dine-in flows
            "person_count": (typeof result.person_count !== 'undefined' && result.person_count !== null)
                ? result.person_count
                : null,
            "denomination_values": result.denomination_values || []
        };

        // Ensure edit/payment flows (including KOT History) have customer fields
        // populated in the DOM so customer_id is never empty in requests.
        $('#sales_new_customer_id').val(result.customer_id || '');
        $('#sales_new_customer_name').val(result.customer_name || '');
        $('#sales_new_customer_address').val(result.customer_address || '');
        $('#sales_new_customer_phone').val(result.customer_phone || '');
        $('#sales_new_customer_email').val(result.customer_email || '');
        $('#sales_new_customer_state').val(result.customer_state || '');
        $('#sales_place_of_supply').val(result.place_of_supply || '');
        if (PosnicPro.sales.updateCustomerChip) PosnicPro.sales.updateCustomerChip();
        $('#sales_new_customer_country').val(result.customer_country || '');
        $('#sales_new_customer_gst_type').val(result.customer_gst_type || '');
        $('#sales_new_customer_gst_number').val(result.customer_gst_number || '');
        // Set customer partial_balance field for payment modal to show wallet/due sections
        // Payment modal checks for 'true' string at line 1422, so set 'true' if partial customer
        var rawCustomerPartial;
        if (PosnicPro.sales.paymentOnlyMode === true &&
            (result.customer_partial === true || String(result.customer_partial).toLowerCase() === 'true')) {
            rawCustomerPartial = true;
        } else {
            rawCustomerPartial = result.partial_check;
        }
        var customerPartialStatus = (rawCustomerPartial === true || String(rawCustomerPartial).toLowerCase() === 'true') ? 'true' : 'false';
        $('#sales_new_customer_partial_balance').val(customerPartialStatus);
        $('#customer_current_balance').val(result.customer_balance || 0);

        var status = PosnicPro.sales.EditRecentSaleParams.payment_status || 'Paid';
        var normalizedStatus = String(status).toLowerCase();
        // Treat anything that is NOT clearly unpaid/cancelled as Paid (includes Partially Paid)
        var isUnpaidLike = (normalizedStatus.indexOf('unpaid') !== -1 || normalizedStatus.indexOf('cancel') !== -1);
        var isPaidForToggle = PosnicPro.sales.parkedMenu.paidOnResume(result, !isUnpaidLike);
        $('#unpaid_payment_toggle')
            .prop('disabled', false)
            .prop('checked', isPaidForToggle)
            .trigger('change');

        PosnicPro.sales.dineType = PosnicPro.sales.EditRecentSaleParams.dine_type || 'Dine-in';
        $('#sale_dine_type').val(PosnicPro.sales.dineType);
        if (PosnicPro.sales.dineType === 'Dine-in') {
            $('#dinein_label').addClass('active');
            $('#takeaway_label').removeClass('active');
            $('#dine_type_dinein').prop('checked', true);
            $('#dine_type_takeaway').prop('checked', false);
        } else {
            $('#dinein_label').removeClass('active');
            $('#takeaway_label').addClass('active');
            $('#dine_type_dinein').prop('checked', false);
            $('#dine_type_takeaway').prop('checked', true);
        }
        if (result.table_number) {
            PosnicPro.sales.selectedTable = {
                // id: result.table_id,
                tableNumber: result.table_number
            };
        } else {
            PosnicPro.sales.selectedTable = null;
        }
        PosnicPro.sales.selectedPerson = result.person_count;
        if (result.person_count) {
            PosnicPro.sales.EditRecentSaleParams.person_count = result.person_count;
        }
        var EditRecentSaleItems = result.items;
        var lineItem = [];
        PosnicPro.sales.SaleAction = sale;
        if (sale === 'return') {
            PosnicPro.commonDate();
            /*For checking Recent Sale action in addline items*/
            PosnicPro.sales.refundSaleAction = true;
            /* recent Sale Document Id store in array recentSaleId*/
            PosnicPro.sales.refundSaleId = id;
            PosnicPro.sales.salesId = result.sales_id;
            // A return can refer to a sale from before the outlet currency changed.
            const returnDigits = window.PosnicReceiptDesign.receiptMoney(result).digits;
            $.each(EditRecentSaleItems, function (key, val) {
                lineItem = {
                    "sale_inline_item_price": PosnicPro.sales.savedSellingPrice(val),
                    "return": val.return,
                    "item_id": val.item_id,
                "id": val.line_id || val.item_id,
                "product_id": val.item_id,
                "line_id": val.line_id,
                "unit_conversion": val.unit_conversion,
                    "item_name": val.item_name,
                    "selling_price": PosnicPro.sales.savedSellingPrice(val),
                    "itemid": val.barcode_id,
                    "item_quantity": val.item_quantity,
                    "item_available_quantity": val.item_available_quantity,
                    "company_price": val.company_price_total,
                    "sale_inline_discount_value": val.sale_inline_discount_value,
                    "sale_inline_discount_pervalue": val.sale_inline_discount_pervalue,
                    "discount_amount": val.item_discount,
                    "discount_percentage": val.item_discount_percentage,
                    "tax": val.tax,
                    "tax_type": val.tax_type,
                    "category_id": val.category_id,
                    "category_name": val.category_name,
                    "supplier_id": val.supplier_id,
                    "supplier_name": val.supplier_name,
                    "sales_type": val.item_status,
                    "unit": val.item_unit
                };
                PosnicPro.sales.addSalesLineItems(lineItem, undefined, returnDigits);
            });
        } else {
            PosnicPro.commonEditDate(result.date);
            /*For checking Edit Sale action in addline items*/
            PosnicPro.sales.editSaleAction = true;
            /* Edit Sale Document Id store in array editSaleId*/
            PosnicPro.sales.editSaleId = id;
            // Restore the seller once per document, before rendering its lines.
            PosnicPro.sales.mountSalesperson(PosnicPro.sales.EditRecentSaleParams);
            $('.highlight-select').removeClass('table-highlight-row');
            /*Table Blinking*/
            var row = "recent_sales_table_row_" + id;
            $("#" + row + '').addClass('table-highlight-row');
        }
        PosnicPro.sales.salesId = result.sales_id;
        $.each(EditRecentSaleItems, function (key, val) {
            lineItem = {
                "sale_inline_item_price": PosnicPro.sales.savedSellingPrice(val),
                "item_id": val.item_id,
                "id": val.line_id || val.item_id,
                "product_id": val.item_id,
                "line_id": val.line_id,
                "unit_conversion": val.unit_conversion,
                "item_name": val.item_name,
                "selling_price": PosnicPro.sales.savedSellingPrice(val),
                "itemid": val.barcode_id,
                "item_quantity": val.item_quantity,
                "available_quantity": Number(val.item_available_quantity) / Number(val.unit_conversion && val.unit_conversion.factor || 1),
                "company_price": val.company_price_total,
                "sale_inline_discount_value": val.sale_inline_discount_value,
                "sale_inline_discount_pervalue": val.sale_inline_discount_pervalue,
                "discount_amount": val.item_discount,
                "discount_percentage": val.item_discount_percentage,
                "tax": val.tax,
                "tax_type": val.tax_type,
                "category_id": val.category_id,
                "category_name": val.category_name,
                "supplier_id": val.supplier_id,
                "supplier_name": val.supplier_name,
                "sales_type": val.item_status,
                "track_inventory": val.track_inventory,
                "negative_stock": (typeof (val.negative_stock) === "undefined" || val.negative_stock === null) ? false : val.negative_stock,
                "unit": val.item_unit,
                "item_description": (typeof (val.item_description) !== "undefined" && val.item_description !== null) ? val.item_description : ''
            };
            PosnicPro.sales.addSalesLineItems(lineItem);
        });
        $('#sales_description').val(PosnicPro.sales.EditRecentSaleParams.sales_description).hide();

        // If we arrived here via payment-only mode (Unpaid payment icon), directly
        // open the tender/payment popup once the edit view has been fully
        // initialized. This reuses the standard openTenderModel flow.
        if (PosnicPro.sales.paymentOnlyMode === true) {
            PosnicPro.sales.openTenderModel();
        }
    },
    setEditSalesDetails: function () {
        if (PosnicPro.sales.EditRecentSaleParams.payment_description === '') {
            $('#payment_description').text('').val('').hide();
            PosnicPro.updateSaleNoteFlag('click_payment_description', 'feather icon-edit-1', '');
        } else {
            $('#payment_description').val(PosnicPro.sales.EditRecentSaleParams.payment_description).hide();
            $('#payment_description').editable('setValue', PosnicPro.sales.EditRecentSaleParams.payment_description);
            PosnicPro.updateSaleNoteFlag('click_payment_description', 'feather icon-edit-1', PosnicPro.sales.EditRecentSaleParams.payment_description);
        }

        if (PosnicPro.sales.EditRecentSaleParams.sales_description === '') {
            $('#sales_description').text('').val('').hide();
            PosnicPro.updateSaleNoteFlag('click_sales_description', 'feather icon-edit-1', '');
        } else {
            $('#sales_description').val(PosnicPro.sales.EditRecentSaleParams.sales_description).hide();
            $('#sales_description').editable('setValue', PosnicPro.sales.EditRecentSaleParams.sales_description);
            PosnicPro.updateSaleNoteFlag('click_sales_description', 'feather icon-edit-1', PosnicPro.sales.EditRecentSaleParams.sales_description);
        }

        if (PosnicPro.sales.EditRecentSaleParams.discount_description === '') {
            $('#discount_description').text('').val('').hide();
            $('#click_discount_description').css({ color: '#506fe4' });
        } else {
            $('#discount_description').val(PosnicPro.sales.EditRecentSaleParams.discount_description).hide();
            $('#discount_description').editable('setValue', PosnicPro.sales.EditRecentSaleParams.discount_description);
            $('#click_discount_description').css({ color: '#5fd799' });
        }

        // For KOT edit screens opened from KOT History (kotsales/{id}/edit),
        // always show "Update" as the primary action, even if the original
        // sale_process was "Hold". Other edit flows keep the existing
        // behaviour of using "Save" for Hold sales.
        var isKotEditFlow = (PosnicPro.sales && PosnicPro.sales.saleProcess === 'KOT' &&
            PosnicPro.kotorder && PosnicPro.kotorder.editSaleId);
        if (!isKotEditFlow && typeof window !== 'undefined' && window.location && window.location.hash) {
            var kotHash = window.location.hash;
            if ((kotHash.indexOf('kotorder/') !== -1 || kotHash.indexOf('kotsales/') !== -1) &&
                kotHash.indexOf('/edit') !== -1) {
                isKotEditFlow = true;
            }
        }

        // Treat KOT History payment-only settlement as a KOT edit context so that
        // we refresh the sale date/time to the current time before saving.
        if (!isKotEditFlow && PosnicPro.sales && PosnicPro.sales.kotPaymentMode === true &&
            PosnicPro.sales.paymentOnlyMode === true &&
            PosnicPro.sales.EditRecentSaleParams &&
            PosnicPro.sales.EditRecentSaleParams.sale_process === 'KOT') {
            isKotEditFlow = true;
        }

        if (isKotEditFlow || PosnicPro.sales.EditRecentSaleParams.sale_process !== 'Hold') {
            db.saleAutoFocus.get('1').then(function (data) {
                if ($('#infobar-settings-sidebar-tender-details').hasClass('sidebarview')) return;
                if (data && data.editSale === true) {
                    $('#sales_new_item_name').focus();
                } else {
                    $('#sales_new_item_name').blur();
                }
            });

            // For all KOT edit screens (including kotorder/{id}/edit and
            // kotsales/{id}/edit), always show "Update" as the primary
            // action label.
                $(".changeSalesBtnText").html('<lang class="lang_updatebtn_title">Update</lang>');

            // And use the *current* date/time as the updated date instead of
            // the original sale date when we are in a KOT edit flow.
            if (isKotEditFlow) {
                $('#time-format').addClass('commonDate');
                $('#time-format').removeClass('commonEditDate');
                if (typeof PosnicPro.commonDate === 'function') {
                    PosnicPro.commonDate();
                }
            } else if (!PosnicPro.sales.paymentOnlyMode &&
                PosnicPro.sales.EditRecentSaleParams &&
                (PosnicPro.sales.EditRecentSaleParams.sale_process === 'Add' ||
                    PosnicPro.sales.EditRecentSaleParams.sale_process === 'Edit')) {

                // Normal Edit Sale (non-KOT, non-Hold, non payment-only): align
                // the sale date/time with the current date/time, similar to the
                // Add New Sale page.
                // $('#time-format').addClass('commonDate');
                // $('#time-format').removeClass('commonEditDate');
                // if (typeof PosnicPro.commonDate === 'function') {
                //     PosnicPro.commonDate();
                // }
            }
        } else {
            db.saleAutoFocus.get('1').then(function (data) {
                if ($('#infobar-settings-sidebar-tender-details').hasClass('sidebarview')) return;
                if (data && data.holdSale === true) {
                    $('#sales_new_item_name').focus();
                } else {
                    $('#sales_new_item_name').blur();
                }
            });

                $(".changeSalesBtnText").html('<lang class="lang_save_title">Save</lang>');

            $('#closeSaleButton').hide();
            PosnicPro.collapseMenuForWorkspace();
            $('#time-format').addClass('commonDate');
            $('#time-format').removeClass('commonEditDate');
            PosnicPro.commonDate();
        }

        if (PosnicPro.sales && typeof PosnicPro.sales.ensureKotEditButtonLabel === 'function') {
            PosnicPro.sales.ensureKotEditButtonLabel();
        }
    },
    recentSalesTabDetails: function () {
        if ($('a#parked-tab-justified').hasClass('active')) {
            PosnicPro.sales.parkedMenu.list();
        } else if ($('a#contact-tab-justified').hasClass('active')) {
            PosnicPro.sales.recentSaleAction = true;
            PosnicPro.sales.recentMenu.salesList();
        } else if ($('a#profile-tab-justified').hasClass('active')) {
            PosnicPro.sales.recentSaleAction = false;
            PosnicPro.sales.categoryMenu.listCategories();
        } else {
            PosnicPro.sales.recentSaleAction = false;
            PosnicPro.sales.itemsMenu.onlineProductList();
        }
    }

};
/*
 * Parked sales (owner ask): held sales live one tab away from the items,
 * so a busy till parks and resumes without leaving the billing screen.
 * List = the recent-sales endpoint with type=hold (holds only, up to 20);
 * resume = the existing hold route.
 */
PosnicPro.sales.parkedMenu = {
    printEnabled: function (value) { return value === true || value === 'true'; },
    clearing: false,
    clearAll: function () {
        var menu = PosnicPro.sales.parkedMenu;
        if (menu.clearing || !window.confirm('Clear all parked sales in this branch? This includes parked sales beyond the rows shown. They will be removed from the parked and recent lists. Sale records, payments and stock will not be deleted.')) return;
        menu.clearing = true;
        $('#clear_all_parked_sales').prop('disabled', true);
        var failed = function (message) {
            menu.clearing = false;
            $('#clear_all_parked_sales').prop('disabled', false);
            PosnicPro.alert('error', message || 'Could not clear parked sales. Please try again.');
        };
        PosnicPro.post({ url: 'sales/parked/clear', data: JSON.stringify({ confirmed: true }) }, function (response) {
            if (response.type !== 'success') { failed(response.message); return; }
            menu.clearing = false;
            PosnicPro.alert('success', Number(response.data && response.data.cleared || 0) + ' parked sales cleared.');
            menu.list();
        }, function () { failed(); });
    },
    paidOnResume: function (sale, previousToggle) {
        // Ordinary drafts resume ready to collect. KOT and completed bills
        // retain their existing payment state.
        return sale.sale_process === 'Hold' && !sale.captain_payment_plan
            ? true : previousToggle;
    },
    list: function () {
        PosnicPro.sales._visibleShelf = null;
        PosnicPro.sales._catalogueGeneration = (PosnicPro.sales._catalogueGeneration || 0) + 1;
        $(".loader-product").children(".sale-tile-loading").remove();
        var loader = $(".loader-product");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        $('#sales_new_productList').show();
        $('#sales_new_categoryList').hide();
        $('#item-lists').remove();
        $('#sales_new_productList').append(' <div id="item-lists" style="margin-left: 7px;"/>');
        $('#item-lists').append(
            "<div class='m-b-30'><div class='d-flex justify-content-end mb-2'><button type='button' id='clear_all_parked_sales' class='btn btn-outline-danger btn-sm' data-module='sales' data-access='write' disabled>Clear all parked sales</button></div><div class='wishlist-box'><div class='table-responsive'><table id='parked_sales_table' class='table table-borderless' cellpadding='1'>" +
            "<thead><tr><th scope='col'>Customer</th><th scope='col' class='text-center'>Items</th><th scope='col' class='text-center'>Total</th><th scope='col' class='text-center'>Parked</th><th scope='col' class='text-center'>Resume</th></tr></thead>" +
            "<tbody></tbody></table></div></div></div>");
        $('#clear_all_parked_sales').on('click', PosnicPro.sales.parkedMenu.clearAll);
        PosnicPro.get('sales/getLatestSales?type=hold', function (response) {
            loader.find(".loadingSpinner:first").remove();
            var rows = [];
            try { rows = jQuery.parseJSON(response.data) || []; } catch (e) { rows = []; }
            var currency = PosnicPro.local.get('currencySign');
            var esc = function (v) { return $('<i>').text(v == null ? '' : v).html(); };
            if (!rows.length) {
                $('#parked_sales_table tbody').html(
                    "<tr><td colspan='5' class='text-center text-muted p-t-20'>Nothing parked - press Hold on a sale and it waits here.</td></tr>");
                return;
            }
            $('#clear_all_parked_sales').prop('disabled', PosnicPro.sales.parkedMenu.clearing);
            /* Newest first. The server already sorts that way, but a parked
               sale that has been waiting since yesterday matters more than
               where it happens to sit in a list, so the order is made
               explicit rather than inherited. */
            rows.sort(function (a, b) {
                return new Date(b.parked_at || 0) - new Date(a.parked_at || 0);
            });
            var html = '';
            $(rows).each(function (i, r) {
                var waited = PosnicPro.sales.parkedAgo(r.parked_at);
                html += '<tr>' +
                    '<td>' + esc(r.customer_name || 'Walk-in') + '<br><small class="text-muted">' + esc(r.sales_id || '') + '</small></td>' +
                    '<td class="text-center">' + esc(r.number_of_items) + '</td>' +
                    '<td class="text-center">' + currency + '&nbsp;' + Number(r.total_amount || 0).toFixed(2) + '</td>' +
                    '<td class="text-center"><span class="parked-ago' + (waited.stale ? ' stale' : '') + '" title="' + esc(waited.exact) + '">' + esc(waited.text) + '</span></td>' +
                    '<td class="text-center"><div class="d-inline-flex align-items-center" style="gap:6px"><a href="#/sales/' + esc(r.sales_document_id) + '/hold" class="btn btn-success-rgba btn-sm" title="Resume this sale" data-t-title="lang_resume_this_sale"><i class="feather icon-play"></i> Resume</a>' +
                    '</div></td>' +
                    '</tr>';
            });
            $('#parked_sales_table tbody').html(html);
        }, function () {
            loader.find(".loadingSpinner:first").remove();
            $('#parked_sales_table tbody').html(
                "<tr><td colspan='5' class='text-center text-muted p-t-20'>Could not load parked sales - try again.</td></tr>");
        });
    }
};
/*
 * Quotes (LS2): list and view here; a quote is BORN on the sale screen
 * (Save as quote) and DIES into a sale (Convert). v1 converts at the
 * items' CURRENT prices - honest to today's pricing; quoted-price
 * override is a noted follow-up. Feature-gated by quotes_enable.
 */
/*
 * Load a priced document - a quote or an invoice - onto the sale screen.
 *
 * Extracted from quotes.convert when invoices arrived. Both documents make
 * the same promise ("these items at these prices") and both are honoured the
 * same way: each line lands in the cart, its quantity follows, line discounts
 * become the SALE's line discounts, the unit price goes through the same
 * path the manual price edit uses (so tax and totals recompute in the one
 * engine), a document discount and named deductions become the sale's extra
 * discount, and positive named charges become their own charge rows.
 *
 * spec:
 *   lines      [{ item_id, qty, unit_price, dtype, dval }]
 *   honour     true = document prices and discounts; false = today's prices
 *   discount   the document-level discount, computed
 *   charges    [{ name, computed, sign }]
 *   onSkipped  (count) - some lines no longer sell; nothing else is applied
 *   onLoaded   ({ chargeCount, extra }) - everything landed
 */
PosnicPro.sales.loadDocumentIntoCart = function (spec) {
    var lines = spec.lines || [];
    var honour = spec.honour !== false;
    hasher.setHash('sales/new');
    var tries = 0;
    var t = setInterval(function () {
        tries += 1;
        if (spec.isCurrent && !spec.isCurrent()) { clearInterval(t); return; }
        if (spec.isCurrent && tries > 20 && !$('#sales_new_item_name').is(':visible')) { clearInterval(t); if (spec.onSkipped) spec.onSkipped(lines.length); return; }
        if ($('#sales_new_item_name').is(':visible') || tries > 20) {
            clearInterval(t);
            lines.forEach(function (l) {
                PosnicPro.sales.itemsMenu.addToLineItemsList(l.item_id);
            });
            var pending = lines.slice();
            var waited = 0;
            var t2 = setInterval(function () {
                waited += 300;
                if (spec.isCurrent && !spec.isCurrent()) { clearInterval(t2); return; }
                pending = pending.filter(function (l) {
                    var $qty = $('#touchsale_item_qty' + l.item_id);
                    if (!$qty.length) { return true; }
                    if (l.qty > 0 && parseFloat($qty.val()) !== l.qty) {
                        $qty.val(l.qty).trigger('keyup');
                    }
                    if (honour && l.dtype && l.dval > 0) {
                        // the document's line discount lands as the SALE's
                        // line discount - visible in the Disc column
                        var id2 = l.item_id;
                        if (l.dtype === 'percent') {
                            $('#addSalesLineItemDiscount_' + id2).text(l.dval);
                            $('#discountSign' + id2).text('%');
                        } else {
                            var perUnit = Math.round((l.dval / l.qty) * 100) / 100;
                            $('#addSalesLineItemDiscount_' + id2).text(perUnit.toFixed(2));
                            $('#discountSign' + id2).text(PosnicPro.local.get('currencySign') || '');
                        }
                    }
                    if (honour && l.unit_price > 0) {
                        PosnicPro.quotes._applyQuotedPrice(l.item_id, l.unit_price);
                    }
                    return false;
                });
                if (!pending.length || waited > 9000) {
                    clearInterval(t2);
                    if (pending.length) {
                        if (spec.onSkipped) { spec.onSkipped(pending.length); }
                        return;
                    }
                    // document discount + named deductions -> the sale's
                    // extra discount, as a flat amount
                    var extra = honour ? (Number(spec.discount) || 0) : 0;
                    if (honour) {
                        (spec.charges || []).forEach(function (c) {
                            if (c.sign === -1) { extra += Number(c.computed) || 0; }
                        });
                    }
                    if (extra > 0) {
                        $('#percentIcon').addClass('d-none');
                        $('#rupeeIcon').removeClass('d-none');
                        $('#extraDisc').text(extra.toFixed(2));
                        try { PosnicPro.sales.calculation.extraDiscoundCalculation(); } catch (e) { /* next edit refreshes */ }
                    }
                    // positive charges become their own named lines
                    var posCharges = honour ? (spec.charges || []).filter(function (c) {
                        return c.sign !== -1 && Number(c.computed) > 0;
                    }) : [];
                    posCharges.forEach(function (c) {
                        PosnicPro.sales.charges.push({
                            name: c.name,
                            amount: Number(c.computed) || 0,
                            taxed: false,
                            // 'quote' is the server's word for document-borne
                            // (sale.service maps anything else to 'manual')
                            source: 'quote'
                        });
                    });
                    if (posCharges.length) { PosnicPro.sales.renderCharges(); }
                    if (spec.onLoaded) { spec.onLoaded({ chargeCount: posCharges.length, extra: extra }); }
                }
            }, 300);
        }
    }, 300);
};

// Shared Classic cart snapshot for editable documents. The issuing ledger
// checks line amounts, tax and payable before assigning a document number.
PosnicPro.saleDocument = {
    // Only a random receipt reference survives reload in this tab. Never
    // persist fields, customer data or a payload that can be auto-submitted.
    receipt: function (editor, invoice) {
        var branch = PosnicPro.local.get('branch_id_set'), user = PosnicPro.local.get('userid');
        var slot = (invoice ? 'posnic.invoice.pending.' : 'posnic.quote.pending.') + (editor ? 'editor.' : 'basket.') + JSON.stringify([branch, user]);
        function read() {
            try {
                var key = branch && user && window.sessionStorage.getItem(slot);
                return /^[a-f0-9]{32}$/.test(key) ? key : null;
            } catch (_) { return null; }
        }
        return {
            slot: slot, read: read,
            remember: function (key) {
                try { if (branch && user) window.sessionStorage.setItem(slot, key); } catch (_) { /* memory only */ }
            },
            forget: function (key) {
                try { if (read() === key) window.sessionStorage.removeItem(slot); } catch (_) { /* storage unavailable */ }
            }
        };
    },
    snapshot: function (invoice) {
        var sales = PosnicPro.sales;
        var totals = [];
        function amount(value) {
            return parseFloat(String(value || '').replace(/,/g, '')) || 0;
        }
        var lines = $('#sales_new_items_table tbody tr').map(function () {
            var identity = $(this).find('[name="addSalesLineItemId"], [id^="addSalesLineItemId_"]').first();
            var itemid = (identity.attr('id') || '').replace(/^addSalesLineItemId_/, '') || identity.text();
            if (!itemid) return null;
            var line = sales.SaleTableLineItems?.[itemid] || {};
            var quantity = $('#touchsale_item_qty' + itemid);
            var qty = quantity.length ? amount(quantity.val()) : 1;
            var price = amount($('#addSalesLineItemSellingPrice_' + itemid).text() ||
                $('#addSalesLineItemPrice_' + itemid).text());
            var tax = amount($('#addSalesLineItemTax_' + itemid).text());
            var exclusive = /^ex/i.test($('#addSalesLineItemTaxType_' + itemid).text().trim());
            var value = amount($('#addSalesLineItemDiscount_' + itemid).text());
            var percent = $('#discountSign' + itemid).text() === '%';
            var shown = amount($('#addSalesLineTotal_' + itemid).text());
            totals.push(shown);
            // Classic fixed discounts apply per unit before tax. An inclusive
            // document needs the full reduction including the tax difference.
            var fixed = tax && !exclusive ? price * qty - shown : value * qty;
            return {
                item_id: identity.attr('data-product-id') || identity.text(),
                line_id: identity.attr('data-line-id') || undefined,
                item_name: $('#addSalesLineItemName_' + itemid).data('originalName') || $('#addSalesLineItemName_' + itemid).text(),
                ...(window.PosnicItemText ? window.PosnicItemText.snapshot($('#addSalesLineItemName_' + itemid).data('itemText')) : {}),
                barcode_id: $('#addSalesLineItemBarcodeId_' + itemid).text(),
                qty: qty, unit_price: price, tax_name: line.tax_name || '', tax_value: tax,
                tax_type: exclusive ? 'exclusive' : 'inclusive',
                discount: value > 0 ? { type: percent ? 'percent' : 'amount',
                    value: percent ? value : Math.round(fixed * 100) / 100 } : undefined
            };
        }).get().filter(Boolean);
        var charges = (sales.charges || []).map(function (charge) {
            return { name: charge.name, type: 'amount', sign: charge.amount < 0 ? -1 : 1,
                value: Math.abs(charge.amount) };
        });
        var rounding = amount($('#RoundOff').text());
        if (rounding) charges.push({ name: 'Rounding', type: 'amount',
            sign: Math.sign(rounding), value: Math.abs(rounding) });
        var discount = amount($('#extraDisc').text());
        return {
            items: lines, charges: charges, basket_line_totals: totals,
            ...(invoice && rounding ? { basket_rounding: rounding } : {}),
            tax_total: amount($('#tax').text()),
            discount: discount > 0 ? { type: $('#percentIcon').hasClass('d-none') ? 'amount' : 'percent',
                value: discount } : undefined,
            customer_id: $('#sales_new_customer_id').val() || '',
            customer_name: $('#sales_new_customer_name').val() || '',
            customer_phone: $('#sales_new_customer_phone').val() || '',
            customer_address: $('#sales_new_customer_address').val() || '',
            customer_gstin: $('#sales_new_customer_gst_number').val() || '',
            total: amount($('#sales_new_grand_total').text())
        };
    },
    supportsBasket: function (invoice) {
        if (PosnicPro.coupons?.codeForPayload?.() || Number(PosnicPro.loyalty?.redeemPointsForPayload?.()) > 0 ||
            Number($('#sale_tip_input').val()) > 0 || PosnicPro.sales.EditRecentSaleParams?.recorded_bill?.collectedTip) {
            PosnicPro.alert('warning', invoice
                ? PosnicPro.i18n.t('lang_invoice_draft_sale', 'Remove tips, points and coupons before saving the invoice.')
                : PosnicPro.i18n.t('lang_modern_quote_sale', 'Remove tips, points and coupons before quoting.'));
            return false;
        }
        if (PosnicPro.sales.charges?.some(function (charge) { return charge.taxed; })) {
            PosnicPro.alert('warning', invoice
                ? PosnicPro.i18n.t('lang_invoice_draft_tax', 'Taxed charges cannot be preserved on an invoice.')
                : PosnicPro.i18n.t('lang_modern_quote_tax', 'Taxed charges cannot be preserved on a quotation.'));
            return false;
        }
        return true;
    }
};

PosnicPro.quotes = {
    _rows: [],
    _status: '',
    _esc: function (v) { return $('<i>').text(v == null ? '' : v).html(); },
    _currencyReview: function (quote) {
        return quote.currencyReview === true || !/^[A-Z]{3}$/.test(quote.currencyCode || '') ||
            !Number.isInteger(quote.currencyDigits) || quote.currencyDigits < 0 || quote.currencyDigits > 4;
    },
    _currencyNotice: function () {
        return PosnicPro.i18n.t('lang_quote_currency_review', 'The quote currency cannot be verified for this outlet. Create a new quotation at current prices.');
    },
    _money: function (n, quote) {
        if (!quote) return (PosnicPro.local.get('currencySign') || '') + '&nbsp;' + Number(n || 0).toFixed(2);
        var code = /^[A-Z]{3}$/.test(quote.currencyCode || '') ? quote.currencyCode : '';
        var digits = quote.currencyDigits;
        var amount = Number(n || 0).toFixed(Number.isInteger(digits) && digits >= 0 && digits <= 4 ? digits : 2);
        return code ? code + '&nbsp;' + amount : '<span title="' +
            PosnicPro.quotes._esc(PosnicPro.i18n.t('lang_receipt_unspecified_currency', '* No currency was recorded for this amount.')) +
            '">' + amount + '*</span>';
    },
    showDataTablePage: function () {
        PosnicPro.HideSideBarModal();
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $('.vertical-menu li a').removeClass('active');
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#quotes_new').show();
        PosnicPro.quotes.mountFilters();
        $('#quotes_view_card,#quotes_edit_card').hide();
        $('#quotes_list_card').show();
        // back to the plain full-width list
        $('#quotes_new .contentbar').removeClass('master-detail quotes-split rail-collapsed');
        $('#quotes_list_rows tr.quotes-row').removeClass('is-active');
        $('.vertical-layout').removeClass('toggle-menu');
        $('#v-pills-dashboard-tab,#view_quotes_page').addClass('active');
        $('#v-pills-dashboard').addClass('show active');
        PosnicPro.quotes.load();
    },
    /* ---- Quotation editor (QUOTATION_MODULE_DESIGN Q2) ---- */
    _ed: null,
    _edBlank: function () {
        var week = new Date(Date.now() + 7 * 86400000);
        return { pricing_mode: 'discount', show_markup: false, id: '', quote_id: '', customer_id: '', lines: [], charges: [], valid_until: week.toISOString().slice(0, 10) };
    },
    _edShell: function () {
        $('#qe_save_issue').remove();
        PosnicPro.HideSideBarModal();
        $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
        $('.vertical-menu li a').removeClass('active');
        $('.page_loader,#osk-container').hide();
        $('.page-title-box,#quotes_new').show();
        $('#v-pills-dashboard-tab,#view_quotes_page').addClass('active');
        $('#v-pills-dashboard').addClass('show active');
        $('#quotes_list_card,#quotes_view_card').hide();
        /* The editor is a third child of this contentbar. Leaving the split on
           would lay it out as a flex item inside the joined surface and hand
           it the rail's border, so the authoring page takes the width back. */
        $('#quotes_new .contentbar').removeClass('master-detail quotes-split rail-collapsed');
        $('#quotes_edit_card').show();
        PosnicPro.collapseMenuForWorkspace();
        PosnicPro.quotes._edInitSort();
    },
    /* Row drag (Q5): SortableJS rides the lazy rail; a failed load only
       costs the drag - typing still works. */
    _edSortable: null,
    _edInitSort: function () {
        PosnicPro.lazy.load('sortable').then(function () {
            if (PosnicPro.quotes._edSortable || !window.Sortable) { return; }
            var el = document.getElementById('qe_lines');
            if (!el) { return; }
            PosnicPro.quotes._edSortable = window.Sortable.create(el, {
                handle: '.qe-l-grip',
                animation: 120,
                onEnd: function (evt) {
                    var ed = PosnicPro.quotes._ed;
                    if (!ed || evt.oldIndex === evt.newIndex) { return; }
                    var moved = ed.lines.splice(evt.oldIndex, 1)[0];
                    if (moved) { ed.lines.splice(evt.newIndex, 0, moved); }
                    PosnicPro.quotes.edRender();
                }
            });
        }).catch(function () { /* drag is a nicety */ });
    },
    showAdd: function () {
        // Fetch for every new quote: another till may have changed the branch default.
        PosnicPro.get({ url: 'quotes/defaults', data: {} }, function (r) {
            if (r && r.type === 'success') { PosnicPro.quotes._showAdd(r.data); }
            else { PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_load_quotation_pricing_settings', 'Could not load quotation pricing settings. Please try again.')); }
        }, function () { PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_load_quotation_pricing_settings', 'Could not load quotation pricing settings. Please try again.')); });
    },
    _showAdd: function (defaults) {
        PosnicPro.quotes._ed = PosnicPro.quotes._edBlank();
        PosnicPro.quotes._ed.pricing_mode = defaults.pricing_mode === 'markup' ? 'markup' : 'discount';
        PosnicPro.quotes._ed.show_markup = defaults.show_markup === true;
        PosnicPro.quotes._edShell();
        PosnicPro.quotes._loadTaxList(function () { PosnicPro.quotes.edRender(); });
        PosnicPro.quotes._edSigSync();
        $('#qe_title').text(PosnicPro.i18n.t('lang_new_quotation', 'New quotation'));
        $('#qe_cust_search,#qe_cust_name,#qe_cust_phone,#qe_cust_email,#qe_cust_gstin,#qe_cust_address').val('');
        $('#qe_item_search,#qe_payment,#qe_bank,#qe_terms,#qe_notes,#qe_disc_value').val('');
        $('#qe_disc_type').val('');
        $('#qe_valid_until').val(PosnicPro.quotes._ed.valid_until);
        $('.qe-valid-chip').removeClass('btn-primary').addClass('btn-secondary-rgba');
        $('.qe-valid-chip[data-days="7"]').removeClass('btn-secondary-rgba').addClass('btn-primary');
        PosnicPro.quotes.edRender();
        PosnicPro.quotes._checkPreviousCreate();
    },
    showEdit: function (id) {
        PosnicPro.get({ url: 'quotes/' + id, data: {} }, function (r) {
            var q = r && r.data;
            if (!q) { PosnicPro.alert('error', PosnicPro.i18n.t('lang_quote_not_found', 'Quote not found')); return; }
            if (['open', 'draft', 'sent'].indexOf(q.status) === -1) {
                PosnicPro.alert('warning', 'This quote is ' + q.status + ' - it can no longer be edited.');
                hasher.setHash('quotes/' + id);
                return;
            }
            var ed = PosnicPro.quotes._edBlank();
            ed.pricing_mode = q.pricing_mode === 'markup' ? 'markup' : 'discount';
            ed.show_markup = q.show_markup === true;
            ed.id = String(q._id);
            ed.quote_id = q.quote_id || '';
            ed.currencyCode = q.currencyCode;
            ed.currencyDigits = q.currencyDigits;
            ed.customer_id = q.customer_id ? String(q.customer_id) : '';
            ed.lines = (q.items || []).map(function (l) {
                return {
                    kind: l.kind === 'custom' || !l.item_id ? 'custom' : 'item',
                    item_id: l.item_id ? String(l.item_id) : '',
                    item_name: l.item_name || '',
                    description: l.description || '',
                    barcode_id: l.barcode_id || '',
                    qty: Number(l.qty) || 1,
                    unit_price: Number(ed.pricing_mode === 'markup' ? l.base_unit_price : l.unit_price) || 0,
                    markup_percent: l.markup ? l.markup.value : 0,
                    pricing_mode: ed.pricing_mode,
                    dtype: l.discount ? l.discount.type : '',
                    dval: l.discount ? l.discount.value : '',
                    tax_name: l.tax_name || '',
                    tax_value: Number(l.tax_value) || 0,
                    tax_type: l.tax_type || ''
                };
            });
            ed.charges = (q.charges || []).map(function (c) {
                return { name: c.name || '', type: c.type === 'amount' ? 'amount' : 'percent', value: Number(c.value) || 0, sign: Number(c.sign) === -1 ? -1 : 1 };
            });
            PosnicPro.quotes._ed = ed;
            PosnicPro.quotes._edShell();
            PosnicPro.quotes._loadTaxList(function () { PosnicPro.quotes.edRender(); });
            PosnicPro.quotes._edSigSync();
            $('#qe_title').text('Edit ' + (q.quote_id || 'quotation'));
            $('#qe_cust_search,#qe_item_search').val('');
            $('#qe_cust_name').val(q.customer_name || '');
            $('#qe_cust_phone').val(q.customer_phone || '');
            $('#qe_cust_email').val(q.customer_email || '');
            $('#qe_cust_gstin').val(q.customer_gstin || '');
            $('#qe_cust_address').val(q.customer_address || '');
            $('#qe_payment').val(q.payment_method || '');
            $('#qe_bank').val(q.bank_details || '');
            $('#qe_terms').val(q.terms || q.note || '');
            $('#qe_notes').val(q.notes || '');
            $('#qe_disc_type').val(q.discount ? q.discount.type : '');
            $('#qe_disc_value').val(q.discount ? q.discount.value : '');
            $('#qe_valid_until').val(q.valid_until ? new Date(q.valid_until).toISOString().slice(0, 10) : '');
            PosnicPro.quotes.edRender();
        }, function () { PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_load_the_quote', 'Could not load the quote')); });
    },
    _edR2: function (n) { return Math.round(n * 100) / 100; },
    /* Shop taxes for the custom-line picker - catalog items bring their
       own; a custom line picks from what the shop configured. */
    _taxList: null,
    _loadTaxList: function (done) {
        if (PosnicPro.quotes._taxList) { done(PosnicPro.quotes._taxList); return; }
        PosnicPro.get({ url: 'setting/getTaxAjaxList', data: 'query=' }, function (response) {
            PosnicPro.quotes._taxList = (response && response.suggestions) || [];
            done(PosnicPro.quotes._taxList);
        }, function () { PosnicPro.quotes._taxList = []; done([]); });
    },
    /* "GST 18%" already names its rate - never print it twice */
    _taxNote: function (l) {
        var esc = PosnicPro.quotes._esc;
        var name = String(l.tax_name || 'Tax');
        if (name.indexOf(l.tax_value + '%') === -1) { name += ' ' + l.tax_value + '%'; }
        return esc(name);
    },
    /*
     * Queue #8: group line taxes for the totals block so CGST and SGST
     * get their own rows. Groups by tax label; with Indian GST on, a
     * combined 'GST n%' group splits into equal CGST/SGST halves
     * (second half takes the rounding remainder so the sum is exact).
     * Labels already split (CGST/SGST/IGST) pass through untouched.
     */
    _taxBreakup: function (lines, amountOf) {
        var groups = {}, order = [];
        (lines || []).forEach(function (l) {
            var amt = amountOf(l);
            if (!(amt > 0)) { return; }
            var name = $.trim(String(l.tax_name || ''));
            var rate = Number(l.tax_value) || 0;
            var label = name || 'Tax';
            if (!/\d/.test(label) && rate > 0) { label += ' ' + rate + '%'; }
            if (!groups[label]) { groups[label] = 0; order.push(label); }
            groups[label] += amt;
        });
        var r2 = function (n) { return Math.round(n * 100) / 100; };
        var gstOn = PosnicPro.local.get('gst_action') === 'enable';
        var rows = [];
        order.forEach(function (label) {
            var amt = r2(groups[label]);
            var m = gstOn && /^\s*gst\b/i.test(label) && !/[cs]gst|igst/i.test(label)
                ? label.match(/([\d.]+)\s*%/) : null;
            if (m) {
                var half = r2(amt / 2);
                var halfRate = Number(m[1]) / 2;
                rows.push({ label: PosnicPro.i18n.t('lang_cgst_tax_receiving', 'CGST ') + halfRate + '%', amount: half });
                rows.push({ label: PosnicPro.i18n.t('lang_sgst_tax_receiving', 'SGST ') + halfRate + '%', amount: r2(amt - half) });
            } else {
                rows.push({ label: label, amount: amt });
            }
        });
        return rows;
    },
    // Editor prices are bases; stored document prices are already final.
    _edUnitPrice: function (l) {
        var base = Number(l.unit_price) || 0;
        return l.pricing_mode === 'markup'
            ? PosnicPro.quotes._edR2(base * (1 + (Number(l.markup_percent) || 0) / 100)) : base;
    },
    _markupNote: function (l, show, money) {
        if (!show || !l.markup) { return ''; }
        return PosnicPro.i18n.t('lang_quote_markup_breakdown', 'Base {base} + {percent}% markup (+{amount} on this line)')
            .replace('{base}', money(l.base_unit_price)).replace('{percent}', Number(l.markup.value))
            .replace('{amount}', money(l.markup.computed));
    },
    /* One line's total, the same arithmetic the server stores. */
    _edLineTotal: function (l) {
        var r2 = PosnicPro.quotes._edR2;
        var gross = r2((Number(l.qty) || 0) * PosnicPro.quotes._edUnitPrice(l));
        var v = l.pricing_mode === 'markup' ? 0 : Number(l.dval);
        var taxable = gross;
        if (l.dtype === 'percent' && v > 0) { taxable = r2(gross - r2((gross * Math.min(v, 100)) / 100)); }
        else if (l.dtype === 'amount' && v > 0) { taxable = r2(gross - Math.min(v, gross)); }
        var rate = Number(l.tax_value) || 0;
        if (rate > 0 && l.tax_type === 'exclusive') { return r2(taxable + r2((taxable * rate) / 100)); }
        return taxable;
    },
    /* the tax inside (inclusive) or on top of (exclusive) one line */
    _edLineTax: function (l) {
        var r2 = PosnicPro.quotes._edR2;
        var rate = Number(l.tax_value) || 0;
        if (!(rate > 0)) { return 0; }
        var gross = r2((Number(l.qty) || 0) * PosnicPro.quotes._edUnitPrice(l));
        var v = l.pricing_mode === 'markup' ? 0 : Number(l.dval);
        var taxable = gross;
        if (l.dtype === 'percent' && v > 0) { taxable = r2(gross - r2((gross * Math.min(v, 100)) / 100)); }
        else if (l.dtype === 'amount' && v > 0) { taxable = r2(gross - Math.min(v, gross)); }
        return l.tax_type === 'exclusive'
            ? r2((taxable * rate) / 100)
            : r2(taxable - taxable / (1 + rate / 100));
    },
    edRender: function () {
        var ed = PosnicPro.quotes._ed;
        if (!ed) { return; }
        var esc = PosnicPro.quotes._esc;
        var markup = ed.pricing_mode === 'markup';
        $('#qe_pricing_mode').val(ed.pricing_mode);
        $('#qe_show_markup').prop('checked', ed.show_markup);
        $('#qe_markup_display').toggle(markup);
        $('#qe_discount_fields').toggle(!markup);
        $('#qe_price_heading').text(markup ? PosnicPro.i18n.t('lang_quote_base_unit_price', 'Base unit price') : PosnicPro.i18n.t('lang_unit_price', 'Unit price'));
        $('#qe_adjustment_heading').text(markup ? PosnicPro.i18n.t('lang_item_markup', 'Item markup (%)') : PosnicPro.i18n.t('lang_line_discount', 'Line discount'));
        var html = '';
        ed.lines.forEach(function (l, i) {
            l.pricing_mode = ed.pricing_mode;
            html += '<tr data-i="' + i + '">'
                + '<td><span class="qe-l-grip" title="Drag to reorder" data-t-title="lang_drag_to_reorder">&#x2630;</span>'
                + '<input type="text" class="qe-l-name form-control form-control-sm" maxlength="200" placeholder="' + (l.kind === 'custom' ? PosnicPro.i18n.t('lang_custom_line_name', 'Custom line name') : PosnicPro.i18n.t('lang_newitem_title', 'Item')) + '" value="' + esc(l.item_name) + '">'
                + '<input type="text" class="qe-l-desc form-control form-control-sm mt-1" maxlength="500" placeholder="Description (optional)" data-t-placeholder="lang_description_optional" value="' + esc(l.description) + '">'
                + (l.kind === 'custom'
                    ? '<select class="qe-l-taxsel form-control form-control-sm mt-1" style="max-width:170px;">'
                        + '<option value="" data-t="lang_no_tax">No tax</option>'
                        + ((PosnicPro.quotes._taxList || []).map(function (t) {
                            var sel = Number(l.tax_value) > 0 && String(l.tax_name) === String(t.tax_name) ? ' selected' : '';
                            return '<option value="' + esc(t.tax_value) + '" data-name="' + esc(t.tax_name) + '"' + sel + '>'
                                + esc(t.tax_name) + ' (' + esc(t.tax_value) + '%)</option>';
                        }).join(''))
                        + '</select>'
                    : '')
                + (Number(l.tax_value) > 0
                    ? '<div class="qe-l-tax">' + PosnicPro.quotes._taxNote(l) + ' '
                        + (l.kind === 'custom'
                            ? '<a href="javascript:void(0)" class="qe-l-taxflip">' + (l.tax_type === 'exclusive' ? 'added on top' : 'included') + '</a>'
                            : (l.tax_type === 'exclusive' ? 'added on top' : 'included'))
                        + '</div>'
                    : '')
                + '</td>'
                + '<td><input type="number" class="qe-l-qty form-control form-control-sm" min="0" step="any" value="' + esc(l.qty) + '"></td>'
                + '<td><input type="number" class="qe-l-price form-control form-control-sm" min="0" step="0.01" value="' + esc(l.unit_price) + '"></td>'
                + (markup ? '<td><input aria-label="Item markup (%)" data-t-aria-label="lang_item_markup" type="number" class="qe-l-markup form-control form-control-sm" min="0" max="100000" step="any" value="' + esc(l.markup_percent || 0) + '"></td>' : '<td><div class="input-group input-group-sm" style="min-width:150px;">'
                + '<select class="qe-l-dtype form-control" style="max-width:64px;"><option value=""' + (!l.dtype ? ' selected' : '') + '>-</option>'
                + '<option value="percent"' + (l.dtype === 'percent' ? ' selected' : '') + '>%</option>'
                + '<option value="amount"' + (l.dtype === 'amount' ? ' selected' : '') + '>amt</option></select>'
                + '<input type="number" class="qe-l-dval form-control" min="0" step="0.01" value="' + esc(l.dval) + '"></div></td>')
                + '<td class="text-right qe-l-total" style="white-space:nowrap; padding-top:12px;">' + PosnicPro.quotes._edLineTotal(l).toFixed(2) + '</td>'
                + '<td><button type="button" class="btn qe-l-del" title="Remove line" data-t-title="lang_remove_line">&times;</button></td>'
                + '</tr>';
        });
        $('#qe_lines').html(html || '<tr><td colspan="6" class="text-center text-muted"><lang class="lang_search_an_item_above_or_add_a_custom_line">Search an item above, or add a custom line.</lang></td></tr>');
        var chtml = '';
        ed.charges.forEach(function (c, i) {
            chtml += '<div class="input-group input-group-sm mb-1 qe-charge" data-i="' + i + '">'
                + '<input type="text" class="qe-c-name form-control" maxlength="60" placeholder="e.g. CGST 9% / Freight / Installation" value="' + esc(c.name) + '">'
                + '<select class="qe-c-type form-control" style="max-width:80px;"><option value="percent"' + (c.type === 'percent' ? ' selected' : '') + '>%</option>'
                + '<option value="amount"' + (c.type === 'amount' ? ' selected' : '') + '>amt</option></select>'
                + '<input type="number" class="qe-c-val form-control" style="max-width:100px;" min="0" step="0.01" value="' + esc(c.value) + '">'
                + '<select class="qe-c-sign form-control" style="max-width:80px;"><option value="1"' + (c.sign !== -1 ? ' selected' : '') + '>add</option>'
                + '<option value="-1"' + (c.sign === -1 ? ' selected' : '') + '>less</option></select>'
                + '<span class="input-group-text qe-c-out">0.00</span>'
                + '<div class="input-group-append"><button type="button" class="btn btn-outline-danger qe-c-del">&times;</button></div>'
                + '</div>';
        });
        $('#qe_charges').html(chtml || '<div class="text-muted small mb-1"><lang class="lang_no_charges_yet_add_gst_freight_installatio">No charges yet - add GST, freight, installation, anything, under its own name.</lang></div>');
        PosnicPro.quotes.edRecalc();
    },
    edRecalc: function () {
        var ed = PosnicPro.quotes._ed;
        if (!ed) { return 0; }
        var r2 = PosnicPro.quotes._edR2;
        var subtotal = 0;
        var taxSum = 0;
        ed.lines.forEach(function (l, i) {
            var t = PosnicPro.quotes._edLineTotal(l);
            subtotal += t;
            taxSum += PosnicPro.quotes._edLineTax(l);
            $('#qe_lines tr[data-i="' + i + '"] .qe-l-total').text(t.toFixed(2));
        });
        subtotal = r2(subtotal);
        taxSum = r2(taxSum);
        var dtype = ed.pricing_mode === 'markup' ? '' : $('#qe_disc_type').val();
        var dval = Number($('#qe_disc_value').val());
        var qdisc = 0;
        if (dtype === 'percent' && dval > 0) { qdisc = r2((subtotal * Math.min(dval, 100)) / 100); }
        if (dtype === 'amount' && dval > 0) { qdisc = r2(Math.min(dval, subtotal)); }
        var base = r2(subtotal - qdisc);
        var chargesSum = 0;
        var chargeRows = [];
        ed.charges.forEach(function (c, i) {
            var computed = c.type === 'percent' ? r2((base * (Number(c.value) || 0)) / 100) : r2(Number(c.value) || 0);
            chargesSum += (c.sign === -1 ? -1 : 1) * computed;
            $('#qe_charges .qe-charge[data-i="' + i + '"] .qe-c-out').text((c.sign === -1 ? '-' : '') + computed.toFixed(2));
            if (c.name) { chargeRows.push({ name: c.name, sign: c.sign, computed: computed }); }
        });
        chargesSum = r2(chargesSum);
        var total = Math.max(0, r2(base + chargesSum));
        PosnicPro.quotes._edPreviewRender({
            subtotal: subtotal, taxSum: taxSum, qdisc: qdisc, dtype: dtype, dval: dval,
            taxRows: PosnicPro.quotes._taxBreakup(ed.lines, PosnicPro.quotes._edLineTax),
            chargeRows: chargeRows, total: total
        });
        return total;
    },
    /* The right-hand paper: the SAME sheet the customer gets, live. */
    _edPreviewRender: function (m) {
        var ed = PosnicPro.quotes._ed;
        if (!ed) { return; }
        var esc = PosnicPro.quotes._esc;
        var money = function (n) { return PosnicPro.quotes._money(n, ed.id ? ed : null); };
        var taxLabel = window.PosnicReceiptDesign?.countryCode?.({}, PosnicPro.local.get('country_setting')) === 'KE' ? 'KRA PIN' : (PosnicPro.local.get('gst_action') === 'enable' ? PosnicPro.i18n.t('lang_gstin', 'GSTIN') : PosnicPro.i18n.t('lang_tax_id', 'Tax ID'));
        var logo = PosnicPro.local.get('branchimage');
        var custName = $.trim($('#qe_cust_name').val());
        var vu = $('#qe_valid_until').val();
        var h = '<div class="q-head">'
            + '<div class="q-seller">'
            + (logo && logo !== 'store.png' ? '<img loading="lazy" decoding="async" class="q-logo" src="' + esc(logo) + '" alt="">' : '')
            + '<div class="q-shop">' + esc(PosnicPro.local.get('branchname') || '') + '</div>'
            /* Same _real filter as the finished document: this preview is a
               promise about what the customer will get, so it must not show a
               placeholder the printed quote would drop. */
            + (function () {
                var real = PosnicPro.quotes._real;
                var addr = real(PosnicPro.local.get('branchaddress'));
                var ph = real(PosnicPro.local.get('branchphone'));
                var gst = real(PosnicPro.local.get('branchgstin'));
                return (addr ? '<div class="q-muted">' + esc(addr) + '</div>' : '')
                    + (ph ? '<div class="q-muted">' + esc(ph) + '</div>' : '')
                    + (gst ? '<div class="q-muted">' + taxLabel + ': ' + esc(gst) + '</div>' : '');
            })()
            + '</div>'
            + '<div class="q-title-block"><div class="q-doc-title"><lang class="lang_quotation">QUOTATION</lang></div>'
            + '<div class="q-num">' + esc(ed.quote_id || 'New') + '</div>'
            + (vu ? '<div class="q-muted">Valid till: ' + esc(vu.split('-').reverse().join('/')) + '</div>' : '')
            + '</div></div>'
            + '<div class="q-billto"><div class="q-label"><lang class="lang_bill_to_2">Bill To</lang></div>'
            + '<div class="q-cust">' + (esc(custName) || 'Walk-in customer') + '</div>'
            + '<div class="q-muted">' + esc($.trim($('#qe_cust_address').val())) + '</div>'
            + '<div class="q-muted">' + esc($.trim($('#qe_cust_phone').val()))
            + ($.trim($('#qe_cust_gstin').val()) ? ' &middot; ' + taxLabel + ': ' + esc($.trim($('#qe_cust_gstin').val())) : '') + '</div>'
            + '</div>'
            + '<table class="q-items"><thead><tr><th>#</th><th><lang class="lang_newitem_title">Item</lang></th><th class="text-right"><lang class="lang_qty_title">Qty</lang></th>'
            + '<th class="text-right"><lang class="lang_price_title">Price</lang></th><th class="text-right"><lang class="lang_amount_title">Amount</lang></th></tr></thead><tbody>';
        ed.lines.forEach(function (l, i) {
            var note = esc(l.description || '');
            var markupNote = PosnicPro.quotes._markupNote({
                base_unit_price: l.unit_price,
                markup: l.pricing_mode === 'markup' ? { value: l.markup_percent || 0,
                    computed: PosnicPro.quotes._edR2(Number(l.qty) * (PosnicPro.quotes._edUnitPrice(l) - Number(l.unit_price))) } : null
            }, ed.show_markup, money);
            if (markupNote) { note += (note ? ' &middot; ' : '') + markupNote; }
            if (l.pricing_mode !== 'markup' && l.dtype && Number(l.dval) > 0) {
                note += (note ? ' &middot; ' : '') + (l.dtype === 'percent' ? l.dval + '% off' : money(l.dval) + ' off');
            }
            if (Number(l.tax_value) > 0) {
                note += (note ? ' &middot; ' : '') + PosnicPro.quotes._taxNote(l)
                    + (l.tax_type === 'exclusive' ? ' added' : ' incl.');
            }
            h += '<tr><td>' + (i + 1) + '</td><td>' + (esc(l.item_name) || '<span class="text-muted">(unnamed)</span>')
                + (note ? '<div class="q-muted" style="font-size:11px;">' + note + '</div>' : '') + '</td>'
                + '<td class="text-right">' + esc(l.qty) + '</td>'
                + '<td class="text-right">' + money(PosnicPro.quotes._edUnitPrice(l)) + '</td>'
                + '<td class="text-right">' + money(PosnicPro.quotes._edLineTotal(l)) + '</td></tr>';
        });
        h += '</tbody><tfoot>'
            + '<tr class="q-sub"><td colspan="4" class="text-right"><lang class="lang_subtotal">Subtotal</lang></td><td class="text-right">' + money(m.subtotal) + '</td></tr>'
            + (m.taxRows && m.taxRows.length
                ? m.taxRows.map(function (t) {
                    return '<tr class="q-sub"><td colspan="4" class="text-right">' + esc(t.label) + '</td><td class="text-right">' + money(t.amount) + '</td></tr>';
                }).join('')
                : (m.taxSum > 0 ? '<tr class="q-sub"><td colspan="4" class="text-right"><lang class="lang_module_tax">Tax</lang></td><td class="text-right">' + money(m.taxSum) + '</td></tr>' : ''))
            + (m.qdisc > 0 ? '<tr class="q-sub"><td colspan="4" class="text-right">Discount' + (m.dtype === 'percent' ? ' (' + m.dval + '%)' : '') + '</td><td class="text-right">-' + money(m.qdisc) + '</td></tr>' : '');
        m.chargeRows.forEach(function (c) {
            h += '<tr class="q-sub"><td colspan="4" class="text-right">' + esc(c.name) + '</td><td class="text-right">' + (c.sign === -1 ? '-' : '') + money(c.computed) + '</td></tr>';
        });
        h += '<tr class="q-grand"><th colspan="4" class="text-right"><lang class="lang_total">TOTAL</lang></th><th class="text-right">' + money(m.total) + '</th></tr>'
            + '</tfoot></table>';
        var pay = $.trim($('#qe_payment').val());
        var bank = $.trim($('#qe_bank').val());
        var terms = $.trim($('#qe_terms').val());
        var notes = $.trim($('#qe_notes').val());
        if (pay || bank) {
            h += '<div class="q-block m-t-10"><div class="q-label"><lang class="lang_payment_details_2">Payment details</lang></div>'
                + (pay ? '<div>' + esc(pay) + '</div>' : '')
                + (bank ? '<div class="q-muted">' + esc(bank) + '</div>' : '') + '</div>';
        }
        if (terms) { h += '<div class="q-block m-t-10"><div class="q-label"><lang class="lang_terms_conditions">Terms &amp; conditions</lang></div>' + esc(terms) + '</div>'; }
        if (notes) { h += '<div class="q-block m-t-10"><div class="q-label"><lang class="lang_notes_title">Notes</lang></div>' + esc(notes) + '</div>'; }
        var sig = PosnicPro.local.get('quotesignature');
        if (sig) {
            // the image sits ABOVE the rule - the line is what one signs on,
            // and the uploaded signature stands in for that stroke
            h += '<div class="q-sign-img"><img loading="lazy" decoding="async" src="' + sig + '" alt="" style="max-height:40px; max-width:160px; display:block; margin:0 auto;"></div>'
                + '<div class="q-sign"><lang class="lang_authorised_signatory">Authorised signatory</lang></div>';
        }
        $('#qe_preview').html(h);
    },
    edAddCustom: function () {
        if (!PosnicPro.quotes._ed) { return; }
        PosnicPro.quotes._ed.lines.push({ kind: 'custom', item_id: '', item_name: '', description: '', barcode_id: '', qty: 1, unit_price: 0, dtype: '', dval: '', tax_name: '', tax_value: 0, tax_type: '' });
        PosnicPro.quotes.edRender();
        $('#qe_lines tr:last .qe-l-name').focus();
    },
    edAddItem: function (itemId, seedName) {
        PosnicPro.get('items/' + itemId, function (r) {
            var d = (r && r.data) || {};
            if (!PosnicPro.quotes._ed) { return; }
            PosnicPro.quotes._ed.lines.push({
                kind: 'item', item_id: String(itemId),
                // the item doc's field is `name`; item_name appears on some
                // rows only - and the tapped suggestion always knows it
                item_name: d.item_name || d.name || seedName || '',
                description: '',
                barcode_id: d.barcode_id || '',
                qty: 1, unit_price: Number(d.selling_price) || 0, dtype: '', dval: '',
                // the item's own configured tax rides the line (GST style)
                tax_name: d.tax_name || '',
                tax_value: Number(d.tax !== undefined && d.tax !== null && d.tax !== '' ? d.tax : d.tax_value) || 0,
                tax_type: String(d.tax_type || '').toLowerCase().indexOf('ex') === 0 ? 'exclusive' : 'inclusive'
            });
            PosnicPro.quotes.edRender();
        }, function () { PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_load_that_item', 'Could not load that item')); });
    },
    edAddCharge: function () {
        if (!PosnicPro.quotes._ed) { return; }
        PosnicPro.quotes._ed.charges.push({ name: '', type: 'percent', value: 0, sign: 1 });
        PosnicPro.quotes.edRender();
        $('#qe_charges .qe-charge:last .qe-c-name').focus();
    },
    /* The signature block mirrors the shop config: prefilled when set,
       and a replacement here updates the config for every future quote
       (owner's prefill model) - loudly, because it is an authority mark. */
    _edSigSync: function () {
        var sig = PosnicPro.local.get('quotesignature');
        $('#qe_sig_thumb').attr('src', sig || '').toggle(!!sig);
        $('#qe_sig_action').text(sig ? PosnicPro.i18n.t('lang_replace', 'Replace') : PosnicPro.i18n.t('lang_upload', 'Upload'));
    },
    edCancel: function () {
        var ed = PosnicPro.quotes._ed || {};
        hasher.setHash(ed.id ? 'quotes/' + ed.id : 'quotes');
    },
    _quoteReceipt: function (editor) {
        return PosnicPro.saleDocument.receipt(editor, false);
    },
    _basketQuotesEnabled: function () {
        try { return JSON.parse(PosnicPro.local.get('general_settings') || '{}').quotes_enable !== false; }
        catch (_) { return true; }
    },
    _checkPreviousCreate: function (basket) {
        var quotes = PosnicPro.quotes, editor = quotes._ed, receipt = quotes._quoteReceipt(!basket);
        var key = receipt.read(), route = window.location.hash;
        if (basket) $('#basket-quote-recovery').remove();
        if (!key || (basket && !quotes._basketQuotesEnabled())) return;
        function current() {
            return window.location.hash === route && (basket || editor === quotes._ed) &&
                quotes._quoteReceipt(!basket).slot === receipt.slot && receipt.read() === key;
        }
        function draftState() {
            if (basket) return JSON.stringify(quotes._basketQuote());
            return JSON.stringify([editor, $('#quotes_edit_card :input').map(function () {
                return this.type === 'checkbox' || this.type === 'radio' ? this.checked : this.value;
            }).get()]);
        }
        var initial = draftState();
        var notice = $('<div role="status"></div>')
            .text(PosnicPro.i18n.t('lang_modern_quote_check', 'Check Quotes before starting another quotation.'));
        if (basket) notice.attr('id', 'basket-quote-recovery').appendTo('#sale-header-actions');
        else notice.attr('id', 'qe_save_issue').insertAfter('#qe_title');
        PosnicPro.get({ url: 'quotes/creation-status', data: {}, idempotencyKey: key,
            quietStatuses: [403, 503] }, function (response) {
            var saved = response && response.data;
            if (!saved || !/^[a-f0-9]{24}$/.test(saved.id) || !notice[0]?.isConnected || !current()) return;
            notice.text(PosnicPro.i18n.t('lang_modern_quote_saved', 'Quotation saved') + ' · ');
            $('<a></a>').attr('href', '#/quotes/' + saved.id)
                .text(PosnicPro.i18n.t('lang_open', 'Open') + ' ' + saved.quote_id)
                .on('click', function (event) {
                    if (!current()) return event.preventDefault();
                    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                    if (basket && (quotes._basketQuote().items.length || initial !== draftState())) {
                        event.preventDefault();
                        PosnicPro.alert('warning', PosnicPro.i18n.t('lang_quote_cart_kept',
                            'Your cart is unchanged. You can continue the sale.'));
                        return;
                    }
                    if (initial !== draftState() && !window.confirm(PosnicPro.i18n.t(
                        'lang_discard_unsaved_changes', 'Discard unsaved changes?'))) return event.preventDefault();
                    quotes._openingReceipt = { id: saved.id, receipt: receipt, key: key, basket: basket };
                }).appendTo(notice);
            if (basket) {
                $('<button type="button" class="btn btn-sm pos-compact-action"></button>')
                    .text(PosnicPro.i18n.t('lang_keep_sale', 'Keep sale'))
                    .on('click', function () {
                        if (!current() || quotes._creating) return;
                        receipt.forget(key);
                        var body = document.querySelector('#sales_new_items_table tbody');
                        if (quotes._quoteRequests?.get(body)?.key === key) quotes._quoteRequests.delete(body);
                        notice.remove();
                        $('#sales_new_item_name').focus();
                    }).appendTo(notice);
            }
        }, function () { /* Keep the warning and the same retry key. */ });
    },
    // A scan or repeated shortcut must not submit a second creation while
    // the first is awaiting confirmation. Never automatically retry a POST.
    _createQuote: function (payload, done, fail, editor) {
        var quotes = PosnicPro.quotes;
        if (quotes._creating || (!editor && PosnicPro.invoices?._basketFlight)) return;
        if (document.getElementById('quote-retry-choice')) return;
        var draft = editor || document.querySelector('#sales_new_items_table tbody');
        if (!draft) return;
        function scope() {
            return JSON.stringify([PosnicPro.local.get('branch_id_set'), PosnicPro.local.get('userid')]);
        }
        var requests = quotes._quoteRequests || (quotes._quoteRequests = new WeakMap());
        var receipt = quotes._quoteReceipt(editor);
        var attempt = requests.get(draft);
        if (attempt && attempt.scope !== scope()) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_assist_reconnect',
                'The shop, outlet or employee changed. Reconnect and check pending transactions before retrying.'));
            return;
        }
        if (!attempt) {
            var previous = receipt.read();
            var bytes = window.crypto.getRandomValues(new Uint8Array(16));
            attempt = {
                restored: !!previous,
                generation: editor ? null : PosnicPro.sales._quoteBasketGeneration,
                key: previous || Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0'); }).join(''),
                scope: scope(), until: payload.valid_until
            };
            requests.set(draft, attempt);
        }
        // The basket computes a default expiry. Retrying across midnight must
        // send the original date. An editor's explicitly entered date stays editable.
        if (!editor) payload.valid_until = attempt.until;
        var snapshot = JSON.stringify(payload);
        receipt.remember(attempt.key);
        var flight = { route: window.location.hash };
        quotes._creating = flight;
        if (editor) $('#qe_save_issue').remove();
        else $('#basket-quote-issue').remove();
        function warn(message) {
            if (editor && quotes._ed === editor && $('#quotes_edit_card').is(':visible')) {
                $('<div id="qe_save_issue" role="alert"></div>').text(message).insertAfter('#qe_title');
            } else PosnicPro.alert('warning', message);
        }
        function finish(callback, result) {
            if (quotes._creating !== flight) return;
            quotes._creating = null;
            if (flight.route !== window.location.hash || attempt.scope !== scope() || draft !== (editor ? quotes._ed : document.querySelector('#sales_new_items_table tbody'))) return;
            if (result && result.type === 'success') {
                // Even a byte-identical basket may belong to the next customer.
                if (!editor && (attempt.restored || attempt.generation !== PosnicPro.sales._quoteBasketGeneration)) {
                    quotes._checkPreviousCreate(true);
                    PosnicPro.alert('success', result.message);
                    return;
                }
                if (!editor) $('#basket-quote-recovery').remove();
                receipt.forget(attempt.key);
                requests.delete(draft);
                if (editor && JSON.stringify(quotes._editorQuote(editor)) !== snapshot) {
                    editor.id = result.data.id;
                    warn(result.data.quote_id + ' · ' + PosnicPro.i18n.t('lang_changes_not_saved', 'Changes were not saved.'));
                    return;
                }
                if (!editor && JSON.stringify(quotes._basketQuote(attempt.until)) !== snapshot) {
                    PosnicPro.alert('success', result.message);
                    return;
                }
            }
            callback(result);
        }
        try {
            PosnicPro.post({ url: 'quotes', data: JSON.stringify({ ...payload, idempotencyKey: attempt.key }), quietStatuses: [409] },
                function (response) { finish(done, response); },
                function (xhr) {
                    if (xhr && xhr.status === 409 && xhr.responseJSON?.code === 'QUOTE_CURRENCY_UNAVAILABLE') {
                        finish(function () {
                            receipt.forget(attempt.key);
                            var message = PosnicPro.i18n.t('lang_changes_not_saved', 'Changes were not saved.') +
                                ' ' + PosnicPro.i18n.t('lang_recheck_currency', 'Recheck currency');
                            warn(message);
                        });
                    } else if (xhr?.responseJSON?.code === 'QUOTE_BASKET_MISMATCH') {
                        finish(function () {
                            receipt.forget(attempt.key);
                            requests.delete(draft);
                            $('#basket-quote-recovery').remove();
                            if (attempt.generation !== PosnicPro.sales._quoteBasketGeneration) return;
                            var message = PosnicPro.i18n.t('lang_modern_quote_mismatch',
                                'The quotation cannot match this cart. Your cart is unchanged.');
                            if ($('#sale-header-actions').length) {
                                $('<div id="basket-quote-issue" role="alert"></div>')
                                    .text(message).appendTo('#sale-header-actions');
                            } else warn(message);
                        });
                    } else if (xhr?.responseJSON?.code === 'QUOTE_REQUEST_REMOVED') {
                        finish(function () {
                            receipt.forget(attempt.key);
                            requests.delete(draft);
                            warn(PosnicPro.i18n.t('lang_quote_delete_done', 'Quote deleted.'));
                        });
                    } else if (xhr?.responseJSON?.code === 'QUOTE_REQUEST_CONFLICT') {
                        finish(function () {
                            // The earlier request succeeded. Keep this changed draft
                            // separate unless the cashier explicitly creates another.
                            var dialog = document.createElement('dialog');
                            dialog.id = 'quote-retry-choice';
                            dialog.setAttribute('aria-labelledby', 'quote-retry-title');
                            dialog.setAttribute('aria-describedby', 'quote-retry-info');
                            dialog.innerHTML = '<strong id="quote-retry-title"></strong><p id="quote-retry-info"></p>' +
                                '<footer><button type="button" class="btn btn-default" autofocus></button>' +
                                '<button type="button" class="btn btn-primary"></button></footer>';
                            var number = xhr.responseJSON.number;
                            var title = dialog.querySelector('strong');
                            title.textContent = PosnicPro.i18n.t('lang_quotation_2', 'Quotation');
                            if (number) {
                                var identifier = document.createElement('bdi');
                                identifier.textContent = number;
                                title.append(' · ', identifier);
                            }
                            dialog.querySelector('p').textContent = PosnicPro.i18n.t(
                                'lang_rd_saved_you_have_newer_unsaved_changes_', 'Saved. You have newer unsaved changes.');
                            var buttons = dialog.querySelectorAll('button');
                            buttons[0].textContent = PosnicPro.i18n.t('lang_cancel', 'Cancel');
                            buttons[1].textContent = PosnicPro.i18n.t('lang_save_title', 'Save') + ' · ' +
                                PosnicPro.i18n.t('lang_new_quotation', 'New quotation');
                            buttons[0].onclick = function () { dialog.close(); };
                            buttons[1].onclick = function () { dialog.close('new'); };
                            dialog.onkeydown = function (event) {
                                event.stopPropagation();
                                if (event.repeat && ['Enter', ' '].includes(event.key)) event.preventDefault();
                            };
                            dialog.onclose = function () {
                                dialog.remove();
                                if (dialog.returnValue !== 'new' || requests.get(draft) !== attempt ||
                                    flight.route !== window.location.hash || attempt.scope !== scope() || quotes._creating ||
                                    draft !== (editor ? quotes._ed : document.querySelector('#sales_new_items_table tbody'))) return;
                                var current = editor ? quotes._editorQuote(editor) : quotes._basketQuote(attempt.until);
                                if (JSON.stringify(current) !== snapshot) return;
                                if (!editor && attempt.generation !== PosnicPro.sales._quoteBasketGeneration) return;
                                receipt.forget(attempt.key);
                                requests.delete(draft);
                                quotes._createQuote(current, done, fail, editor);
                            };
                            document.body.append(dialog);
                            dialog.showModal();
                        });
                    } else if (!xhr || !xhr.status || xhr.status >= 500) {
                        finish(function () {
                            warn(PosnicPro.i18n.t('lang_not_confirmed_retry_the_same_request',
                                'Not confirmed. Retry the same request.'));
                        });
                    } else finish(fail, xhr);
                });
        } catch (error) {
            if (quotes._creating === flight) quotes._creating = null;
            throw error;
        }
    },
    _editorQuote: function (ed) {
        var lines = ed.lines.filter(function (l) {
            return (String(l.item_name).trim() || l.item_id) && Number(l.qty) > 0;
        });
        if (!lines.length) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_add_at_least_one_line_with_a_name_and_quan', 'Add at least one line with a name and quantity.')); return; }
        if (ed.pricing_mode === 'markup' && lines.some(function (l) {
            var pct = Number(l.markup_percent || 0), base = Number(l.unit_price);
            return !Number.isFinite(pct) || pct < 0 || pct > 100000 || !Number.isFinite(base) || base < 0;
        })) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_enter_a_non_negative_base_price_and_an_ite', 'Enter a non-negative base price and an item markup from 0 to 100000%.')); return; }
        var payload = {
            pricing_mode: ed.pricing_mode,
            show_markup: ed.show_markup,
            lines: lines.map(function (l) {
                var out = {
                    kind: l.kind, item_id: l.item_id || '', item_name: l.item_name,
                    description: l.description, barcode_id: l.barcode_id,
                    qty: Number(l.qty), unit_price: Number(l.unit_price) || 0,
                    tax_name: l.tax_name || '', tax_value: Number(l.tax_value) || 0,
                    tax_type: l.tax_type || ''
                };
                if (ed.pricing_mode === 'markup') {
                    out.base_unit_price = Number(l.unit_price);
                    out.markup = { type: 'percent', value: Number(l.markup_percent || 0) };
                }
                if (ed.pricing_mode !== 'markup' && l.dtype && Number(l.dval) > 0) { out.discount = { type: l.dtype, value: Number(l.dval) }; }
                return out;
            }),
            charges: ed.charges.filter(function (c) { return String(c.name).trim() && Number(c.value) > 0; }),
            customer_id: ed.customer_id || '',
            customer_name: $.trim($('#qe_cust_name').val()),
            customer_phone: $.trim($('#qe_cust_phone').val()),
            customer_email: $.trim($('#qe_cust_email').val()),
            customer_gstin: $.trim($('#qe_cust_gstin').val()),
            customer_address: $.trim($('#qe_cust_address').val()),
            payment_method: $.trim($('#qe_payment').val()),
            bank_details: $.trim($('#qe_bank').val()),
            terms: $.trim($('#qe_terms').val()),
            notes: $.trim($('#qe_notes').val()),
            valid_until: $('#qe_valid_until').val() || '',
            total: PosnicPro.quotes.edRecalc()
        };
        var dtype = ed.pricing_mode === 'markup' ? '' : $('#qe_disc_type').val();
        if (dtype && Number($('#qe_disc_value').val()) > 0) {
            payload.discount = { type: dtype, value: Number($('#qe_disc_value').val()) };
        }
        return payload;
    },
    edSave: function () {
        var ed = PosnicPro.quotes._ed;
        if (!ed) return;
        var payload = PosnicPro.quotes._editorQuote(ed);
        if (!payload) return;
        $('#qe_save_issue').remove();
        var done = function (r) {
            PosnicPro.alert(r.type, r.message);
            if (r.type === 'success') {
                var id = ed.id || (r.data && r.data.id);
                hasher.setHash(id ? 'quotes/' + id : 'quotes');
            }
        };
        var fail = function (xhr) {
            var resp = {}; try { resp = JSON.parse(xhr.responseText); } catch (e) { /* plain */ }
            PosnicPro.alert('error', resp.message || 'Could not save the quotation');
        };
        if (ed.id) {
            PosnicPro.request({ method: 'PUT', url: 'quotes/' + ed.id, data: JSON.stringify(payload) }, done, fail);
        } else {
            PosnicPro.quotes._createQuote(payload, done, fail, ed);
        }
    },
    /* accept / decline from the preview (server enforces the from-states) */
    setStatus: function (action) {
        var q = PosnicPro.quotes._current;
        if (!q) { return; }
        PosnicPro.post({ url: 'quotes/' + q._id + '/transition', data: JSON.stringify({ action: action }) }, function (r) {
            PosnicPro.alert(r.type, r.message);
            if (r.type === 'success') { PosnicPro.quotes.showDetails(String(q._id)); }
        });
    },
    _page: 1,
    PAGE_SIZE: 20,
    /*
     * The server decides status, search and paging now. It used to hand
     * over its first 100 quotes and the browser filtered those - so past
     * 100 quotes, searching for an older one found nothing and the pager
     * never reached the rest. _seq drops a slow response that lands after
     * a newer one (type fast enough and the old answer used to win).
     */
    _seq: 0,
    load: function (keepPage) {
        if (!keepPage) { PosnicPro.quotes._page = 1; }
        var mine = ++PosnicPro.quotes._seq;
        var params = {
            page: PosnicPro.quotes._page,
            limit: PosnicPro.quotes.PAGE_SIZE
        };
        /* Search, field, exact, the date window AND the status chips all come
           from the shared filter bar - quotes owns none of that any more, which
           is what lets items and sales get the same bar without a second copy.
           Status rides as an extra so the Filter button counts it and Clear
           clears it; a chip filtering under a button reading "0" is exactly the
           forgotten filter the count exists to catch. */
        $.extend(params, PosnicPro.listFilter.params('quotes'));
        var qsort = PosnicPro.listSort.value('quotes');
        if (qsort) { params.sort = qsort; }
        PosnicPro.listFilter.request('quotes', { url: 'quotes', data: params }, function (r) {
            if (mine !== PosnicPro.quotes._seq) { return; }
            PosnicPro.quotes._rows = (r && r.data) || [];
            PosnicPro.quotes._meta = (r && r.meta) || null;
            PosnicPro.quotes.renderList();
        }, function () {
            if (mine !== PosnicPro.quotes._seq) { return; }
            $('#quotes_list_rows').text(PosnicPro.i18n.t('lang_could_not_load_quotes_try_again', 'Could not load quotes - try again.'));
        });
    },
    renderList: function () {
        var esc = PosnicPro.quotes._esc;
        var rows = PosnicPro.quotes._rows || [];
        var meta = PosnicPro.quotes._meta;
        if (!rows.length) {
            /* #quotes_search stopped existing when the shared bar took over -
               this read `''` from nothing and told anyone whose search found
               nothing that they had never written a quote. */
            var searching = PosnicPro.listFilter.activeCount('quotes') > 0;
            $('#quotes_list_rows').html('<div class="text-center text-muted p-t-20 p-b-20">'
                + (searching
                    ? 'No quotes match this search.'
                    : 'No quotes here yet - press Save as quote on a sale and it lands in this list.')
                + '</div>');
            return;
        }
        var shown = rows;
        var d = function (v) { return v ? new Date(v).toLocaleDateString('en-IN') : '-'; };
        var html = '<div class="table-responsive"><table class="table table-borderless">'
            + '<thead><tr>'
            + '<th><lang class="lang_quote">Quote #</lang></th><th><lang class="lang_newcustomer_title">Customer</lang></th><th class="q-col-date"><lang class="lang_date_title">Date</lang></th><th class="q-col-valid"><lang class="lang_valid_till">Valid till</lang></th>'
            + '<th class="text-right q-col-qty"><lang class="lang_qty_title">Qty</lang></th><th class="text-right"><lang class="lang_total_title">Total</lang></th><th class="text-center"><lang class="lang_userstatus">Status</lang></th>'
            + '</tr></thead><tbody>';
        shown.forEach(function (q) {
            var qty = (q.items || []).reduce(function (a, l) { return a + (Number(l.qty) || 0); }, 0);
            var label = String(q.status || 'open');
            label = label.charAt(0).toUpperCase() + label.slice(1);
            var pill = q.status === 'converted' || q.status === 'accepted' || q.status === 'invoiced'
                ? '<span class="rs-pill paid">' + label + '</span>'
                : q.status === 'cancelled' || q.status === 'declined'
                    ? '<span class="rs-pill unpaid">' + label + '</span>'
                    : '<span class="rs-pill hold">' + label + '</span>';
            var expired = q.status === 'open' && q.valid_until && new Date(q.valid_until) < new Date();
            html += '<tr class="md-row quotes-row highlight-select" data-id="' + esc(q._id) + '" style="cursor:pointer;">'
                + '<td>' + esc(q.quote_id) + '</td>'
                + '<td>' + esc(q.customer_name || 'Walk-in') + '</td>'
                + '<td class="q-col-date">' + d(q.created_date) + '</td>'
                + '<td class="q-col-valid">' + (expired ? '<span class="text-danger">' + d(q.valid_until) + '</span>' : d(q.valid_until)) + '</td>'
                + '<td class="text-right q-col-qty">' + qty + '</td>'
                + '<td class="text-right">' + PosnicPro.quotes._money(q.total, q) + '</td>'
                + '<td class="text-center">' + pill + '</td>'
                + '</tr>';
        });
        html += '</tbody></table></div>';
        /* The pager is real, but it used to render only past page one - so on
           a shop with eight quotes it looked like paging had never been built.
           The count always shows; the arrows appear when there is somewhere
           to go. Sitting in the rail's footer it also says which slice of the
           list you are looking at. */
        /* The pager says only what was actually measured.
           A text search skips the count on purpose - running an unanchored
           regex across every row twice per keystroke is the thing that makes a
           list feel slow - so on that path there is no total and no page
           count, and inventing one would be a pager that lies. What it shows
           instead is the range on screen and a Next that works, because
           "is there more" is the only question a total was answering. */
        var cur = (meta && meta.page) || 1;
        var lim = (meta && meta.limit) || rows.length || 1;
        var total = meta && typeof meta.total === 'number' ? meta.total : null;
        var pages = meta && meta.pages ? meta.pages : null;
        var hasMore = meta ? !!meta.hasMore : false;

        var arrow = function (to, label, off) {
            return '<button type="button" class="btn btn-sm btn-secondary-rgba q-pg-btn"' + (off ? ' disabled' : '')
                + ' onclick="PosnicPro.quotes._page = ' + to + '; PosnicPro.quotes.load(true);">' + label + '</button>';
        };

        var label;
        if (total !== null) {
            label = total + ' ' + (total === 1 ? PosnicPro.i18n.t('lang_quote_2', 'quote') : PosnicPro.i18n.t('lang_quotes', 'quotes'));
            if (pages > 1) { label = 'Page ' + cur + ' of ' + pages + ' · ' + label; }
        } else {
            var first = (cur - 1) * lim + 1;
            var last = (cur - 1) * lim + rows.length;
            label = rows.length ? 'Showing ' + first + '–' + last : 'No matches';
        }

        var showArrows = (pages && pages > 1) || cur > 1 || hasMore;
        html += '<div class="q-pager">'
            + (showArrows ? arrow(cur - 1, '&laquo;', cur <= 1) : '')
            + '<span class="q-pg-count">' + label + '</span>'
            + (showArrows ? arrow(cur + 1, '&raquo;', !hasMore) : '')
            + '</div>';
        $('#quotes_list_rows').html(html);
        // a re-render (search, filter, page) must not lose which quote is open
        if (PosnicPro.quotes._current && PosnicPro.quotes._current._id) {
            $('#quotes_list_rows tr.quotes-row[data-id="' + PosnicPro.quotes._current._id + '"]')
                .addClass('is-active');
        }
    },
    /* Are we already sitting in master-detail with a document open? Arriving
       at the page and moving between quotes are two different things, and
       only the first one may touch the page chrome. All four conditions
       matter: the editor also lives in this contentbar, so "split is on" by
       itself would let a click leave the editor showing. */
    _inSplit: function () {
        return $('#quotes_new').is(':visible')
            && $('#quotes_view_card').is(':visible')
            && !$('#quotes_edit_card').is(':visible')
            && $('#quotes_new .contentbar').hasClass('quotes-split');
    },
    showDetails: function (id) {
        /* The flicker: this used to run the page-entry ritual on EVERY row
           click, and #quotes_new itself carries .page_loader - so
           $('.page_loader').hide() tore down the very list being clicked in
           and the next line built it back. Re-entering a page you are already
           on also resets the rail's scroll position, restarts its transitions
           and forces a full relayout. Moving between quotes must change the
           document and nothing else. */
        if (!PosnicPro.quotes._inSplit()) {
            PosnicPro.HideSideBarModal();
            $('.nav-link-active,.tab-pane-active,.dropdown-item').removeClass('active');
            $('.vertical-menu li a').removeClass('active');
            $('.page_loader,#osk-container').hide();
            $('.page-title-box,#quotes_new').show();
            $('#v-pills-dashboard-tab,#view_quotes_page').addClass('active');
            $('#v-pills-dashboard').addClass('show active');
            /* Master-detail: the list stays, the quote opens beside it. Reading
               a second quote is then one click rather than back-then-forward. */
            $('#quotes_edit_card').hide();
            $('#quotes_list_card').show();
            $('#quotes_new .contentbar').addClass('master-detail quotes-split');
            $('.vertical-layout').removeClass('toggle-menu');
            /* Arriving straight at a quote - a refresh, a bookmark, a shared
               link - means the rail has never been filled. Only
               showDataTablePage used to load it, so the document appeared
               beside an empty list that said "Loading quotes ..." forever.
               Moving BETWEEN quotes must not reload it (that is the flicker
               this guard exists to prevent), so it belongs here, inside the
               page-entry branch. */
            PosnicPro.quotes.load();
        }
        $('#quotes_list_rows tr.quotes-row').removeClass('is-active')
            .filter('[data-id="' + id + '"]').addClass('is-active');
        PosnicPro.get({ url: 'quotes/' + id, data: {} }, function (r) {
            var q = r && r.data;
            if (!q) { PosnicPro.alert('error', PosnicPro.i18n.t('lang_quote_not_found', 'Quote not found')); return; }
            var opened = PosnicPro.quotes._openingReceipt;
            if (opened && opened.id === String(q._id) &&
                opened.receipt.slot === PosnicPro.quotes._quoteReceipt(!opened.basket).slot) {
                opened.receipt.forget(opened.key);
                PosnicPro.quotes._openingReceipt = null;
            }
            PosnicPro.quotes._current = q;
            /* The rail and the document load in parallel on a fresh arrival,
               so whichever lands second has to place the highlight - renderList
               does it when the list wins, this does it when the quote wins. */
            $('#quotes_list_rows tr.quotes-row').removeClass('is-active')
                .filter('[data-id="' + String(q._id) + '"]').addClass('is-active');
            var esc = PosnicPro.quotes._esc;
            var money = function (n) { return PosnicPro.quotes._money(n, q); };
            var open = ['open', 'draft', 'sent'].indexOf(q.status) !== -1;
            var taxLabel = window.PosnicReceiptDesign?.countryCode?.({}, PosnicPro.local.get('country_setting')) === 'KE' ? 'KRA PIN' : (PosnicPro.local.get('gst_action') === 'enable' ? PosnicPro.i18n.t('lang_gstin', 'GSTIN') : PosnicPro.i18n.t('lang_tax_id', 'Tax ID'));
            var d = function (v) { return v ? new Date(v).toLocaleDateString('en-IN') : ''; };
            /* Inline-editable field: contenteditable on an open quote,
               plain text once converted or cancelled. */
            var ed = function (f, val, ph) {
                if (!open) { return esc(val) || '<span class="text-muted">-</span>'; }
                return '<span class="q-edit" contenteditable="true" data-f="' + f + '" data-ph="' + ph + '">' + (esc(val) || '') + '</span>';
            };
            /*
             * International quotation layout: seller identity + logo left,
             * QUOTATION / number / dates right; Bill To; items; totals;
             * payment, bank and terms footer; signature. Everything
             * owner-editable in place while the quote is open.
             */
            var logo = PosnicPro.local.get('branchimage');
            var currencyReview = (open || q.status === 'accepted') && PosnicPro.quotes._currencyReview(q);
            var body = '<div class="q-sheet">'
                + (currencyReview ? '<p role="status" data-module="sales" data-access="write">'
                    + esc(PosnicPro.quotes._currencyNotice()) + '</p>' : '')
                + (!q.currencyCode ? '<p>' + esc(PosnicPro.i18n.t('lang_receipt_unspecified_currency',
                    '* No currency was recorded for this amount.')) + '</p>' : '')
                + '<div class="q-head">'
                + '<div class="q-seller">'
                + (logo && logo !== 'store.png' ? '<img loading="lazy" decoding="async" class="q-logo" src="' + esc(logo) + '" alt="">' : '')
                + '<div class="q-shop">' + esc(PosnicPro.local.get('branchname') || '') + '</div>'
                + (function () {
                    /* Each line appears only if it has something real to say. */
                    var real = PosnicPro.quotes._real;
                    var addr = real(PosnicPro.local.get('branchaddress'));
                    var ph = real(PosnicPro.local.get('branchphone'));
                    var em = real(PosnicPro.local.get('branchemail'));
                    var gst = real(PosnicPro.local.get('branchgstin'));
                    var out = '';
                    if (addr) { out += '<div class="q-muted">' + esc(addr) + '</div>'; }
                    if (ph || em) {
                        out += '<div class="q-muted">' + esc(ph)
                            + (ph && em ? ' &middot; ' : '') + (em ? esc(em) : '') + '</div>';
                    }
                    if (gst) { out += '<div class="q-muted">' + taxLabel + ': ' + esc(gst) + '</div>'; }
                    return out;
                })()
                + '</div>'
                + '<div class="q-title-block">'
                + '<div class="q-doc-title"><lang class="lang_quotation">QUOTATION</lang></div>'
                + '<div class="q-num">' + esc(q.quote_id) + '</div>'
                + '<div class="q-muted">Date: ' + d(q.created_date) + '</div>'
                + '<div class="q-muted">Valid till: ' + ed('valid_until', d(q.valid_until), 'dd/mm/yyyy') + '</div>'
                + (!open ? '<div class="q-status" data-status="' + esc(String(q.status).toLowerCase()) + '">' + esc(String(q.status).toUpperCase()) + '</div>' : '')
                + '</div>'
                + '</div>'
                + '<div class="q-billto"><div class="q-label"><lang class="lang_bill_to_2">Bill To</lang></div>'
                + '<div class="q-cust">' + ed('customer_name', q.customer_name || 'Walk-in customer', 'Customer name') + '</div>'
                + '<div class="q-muted">' + ed('customer_address', q.customer_address, 'Address') + '</div>'
                + '<div class="q-muted">Phone: ' + ed('customer_phone', q.customer_phone, 'phone')
                + ' &middot; ' + taxLabel + ': ' + ed('customer_gstin', q.customer_gstin, taxLabel) + '</div>'
                + '<div class="q-muted">Email: ' + ed('customer_email', q.customer_email, 'email') + '</div>'
                + '</div>'
                + '<div class="table-responsive"><table class="q-items"><thead><tr>'
                + '<th>#</th><th><lang class="lang_newitem_title">Item</lang></th><th class="text-right"><lang class="lang_qty_title">Qty</lang></th>'
                + '<th class="text-right"><lang class="lang_unit_price">Unit price</lang></th><th class="text-right"><lang class="lang_amount_title">Amount</lang></th>'
                + '</tr></thead><tbody>';
            (q.items || []).forEach(function (l, i) {
                var note = esc(l.description || '');
                var markupNote = PosnicPro.quotes._markupNote(l, q.show_markup, money);
                if (markupNote) { note += (note ? ' &middot; ' : '') + markupNote; }
                if (l.discount && l.discount.value > 0) {
                    var dTxt = l.discount.type === 'percent'
                        ? l.discount.value + '% off'
                        : money(l.discount.value) + ' off';
                    note += (note ? ' &middot; ' : '') + dTxt;
                }
                if (Number(l.tax_value) > 0) {
                    note += (note ? ' &middot; ' : '') + PosnicPro.quotes._taxNote(l)
                        + (l.tax_type === 'exclusive' ? ' added' : ' incl.');
                }
                body += '<tr><td>' + (i + 1) + '</td><td>' + esc(l.item_name)
                    + (note ? '<div class="q-muted" style="font-size:11.5px;">' + note + '</div>' : '')
                    + '</td>'
                    + '<td class="text-right">' + esc(l.qty) + '</td>'
                    + '<td class="text-right">' + money(l.unit_price) + '</td>'
                    + '<td class="text-right">' + money(l.line_total) + '</td></tr>';
            });
            body += '</tbody><tfoot>'
                + '<tr class="q-sub"><td colspan="4" class="text-right"><lang class="lang_subtotal">Subtotal</lang></td>'
                + '<td class="text-right">' + money(q.subtotal) + '</td></tr>'
                + (q.discount && q.discount.computed > 0
                    ? '<tr class="q-sub"><td colspan="4" class="text-right">Discount'
                        + (q.discount.type === 'percent' ? ' (' + q.discount.value + '%)' : '')
                        + '</td><td class="text-right">-' + money(q.discount.computed) + '</td></tr>'
                    : '')
                + (q.charges || []).map(function (c) {
                    return '<tr class="q-sub"><td colspan="4" class="text-right">' + esc(c.name)
                        + '</td><td class="text-right">' + (c.sign === -1 ? '-' : '') + money(c.computed) + '</td></tr>';
                }).join('')
                + (function () {
                    if (!(Number(q.tax_total) > 0)) { return ''; }
                    var rows = PosnicPro.quotes._taxBreakup(q.items, function (l) { return Number(l.tax_amount) || 0; });
                    if (!rows.length) {
                        // older quotes without per-line tax figures keep one row
                        rows = [{ label: PosnicPro.i18n.t('lang_module_tax', 'Tax'), amount: Number(q.tax_total) }];
                    }
                    return rows.map(function (t) {
                        return '<tr class="q-sub"><td colspan="4" class="text-right">' + esc(t.label) + '</td><td class="text-right">' + money(t.amount) + '</td></tr>';
                    }).join('');
                })()
                + '<tr class="q-grand"><th colspan="4" class="text-right"><lang class="lang_total">TOTAL</lang></th>'
                + '<th class="text-right">' + money(q.total) + '</th></tr>'
                + '</tfoot></table></div>'
                + (function () {
                    /* Footer sections follow q.layout (drag a section label
                       to reorder on an open quote); unlisted tokens keep the
                       default order. Same rule the PDF builder runs. */
                    var sections = {
                        payment: '<div class="q-label"><lang class="lang_payment_details_2">Payment details</lang></div>'
                            + '<div>' + ed('payment_method', q.payment_method, PosnicPro.i18n.t('lang_payment_method', 'Payment method')) + '</div>'
                            + '<div class="q-muted">' + ed('bank_details', q.bank_details, PosnicPro.i18n.t('lang_bank_account_routing_details', 'Bank account and routing details')) + '</div>',
                        terms: '<div class="q-label"><lang class="lang_terms_conditions">Terms &amp; conditions</lang></div>' + ed('terms', q.terms || q.note, 'e.g. 50% advance confirms the order. Prices valid till the date above.'),
                        custom: (q.custom_blocks || []).map(function (b) {
                            return '<div class="q-label">' + esc(b.title || '') + '</div><div class="mb-2">' + esc(b.text || '') + '</div>';
                        }).join(''),
                        notes: q.notes ? '<div class="q-label"><lang class="lang_notes_title">Notes</lang></div>' + esc(q.notes) : ''
                    };
                    var tokens = ['payment', 'terms', 'custom', 'notes'];
                    var order = [];
                    (q.layout || []).forEach(function (t) {
                        if (tokens.indexOf(t) !== -1 && order.indexOf(t) === -1) { order.push(t); }
                    });
                    tokens.forEach(function (t) { if (order.indexOf(t) === -1) { order.push(t); } });
                    var out = '<div class="q-footer' + (open ? ' q-sortable' : '') + '" id="q_footer_sort">';
                    order.forEach(function (t) {
                        if (!sections[t]) { return; }
                        out += '<div class="q-block" data-tok="' + t + '">' + sections[t] + '</div>';
                    });
                    return out + '</div>';
                })()
                + (PosnicPro.local.get('quotesignature')
                    ? '<div class="q-sign-img"><img loading="lazy" decoding="async" src="' + esc(PosnicPro.local.get('quotesignature')) + '" alt="" style="max-height:40px; max-width:160px; display:block; margin:0 auto;"></div>'
                        + '<div class="q-sign"><lang class="lang_authorised_signatory">Authorised signatory</lang></div>'
                    : '')
                + '</div>';
            $('#quotes_view_body').html(body);
            /* Eleven buttons across two rows was the whole toolbar shouting at
               once (owner: "too many buttons... move under actions / share").
               What stays visible is what a quote is FOR - convert it, or open
               it to edit. Everything that only sends a copy somewhere lives
               under Share; everything that changes its state or destroys it
               lives under More, where a mis-click is far less likely.
               ONE primary, and danger only where it destroys. */
            var mi = function (call, label, cls, acc) {
                return '<a class="dropdown-item' + (cls ? ' ' + cls : '')
                    + (acc ? '" data-module="sales" data-access="' + acc : '')
                    + '" href="javascript:void(0)" onclick="' + call + '">' + label + '</a>';
            };
            var menu = function (label, items, acc) {
                return '<div class="btn-group"' + (acc ? ' data-module="sales" data-access="' + acc + '"' : '') + '>'
                    + '<button type="button" class="btn btn-sm btn-light border dropdown-toggle"'
                    + ' data-toggle="dropdown" aria-haspopup="true" aria-expanded="false">' + label + '</button>'
                    + '<div class="dropdown-menu dropdown-menu-right">' + items + '</div>'
                    + '</div>';
            };

            var share = menu('Share', ''
                + mi('PosnicPro.quotes.printNow();', 'Print')
                + mi('PosnicPro.quotes.print();', 'Download PDF')
                + mi('PosnicPro.quotes.emailQuote();', 'Email')
                + mi('PosnicPro.quotes.whatsappQuote();', 'WhatsApp')
                + mi('PosnicPro.quotes.shareLink();', 'Copy link'));

            var moreItems = '';
            /* Quote -> invoice (INVOICING_MODULE_DESIGN): while the quote is
               open or accepted and the Invoices feature is on, the numbers
               can become a bill. Once it has one, the quote points at it. */
            var canInvoice = !currencyReview && (open || q.status === 'accepted')
                && PosnicPro.invoices && PosnicPro.invoices._on();
            if (canInvoice) {
                moreItems += mi('PosnicPro.invoices.fromQuote(\'' + String(q._id) + '\');', 'Create invoice', '', 'write')
                    + '<div class="dropdown-divider"></div>';
            }
            if (q.status === 'invoiced' && q.invoice_id) {
                moreItems += mi('hasher.setHash(\'invoices/' + String(q.invoice_id) + '\');',
                    'Open invoice ' + esc(q.invoice_number || ''));
            }
            if (open) {
                moreItems += mi('PosnicPro.quotes.setStatus(\'accept\');', 'Mark accepted', '', 'write')
                    + mi('PosnicPro.quotes.setStatus(\'decline\');', 'Mark declined', '', 'write')
                    + '<div class="dropdown-divider"></div>'
                    + mi('PosnicPro.quotes.cancel();', 'Cancel quote', 'text-danger', 'write')
                    + mi('PosnicPro.quotes.remove();', 'Delete quote', 'text-danger', 'delete');
            }

            var visible = '';
            if (open) {
                visible += '<button type="button" class="btn btn-sm btn-light border" data-module="sales" data-access="write" onclick="hasher.setHash(\'quotes/'
                    + String(q._id) + '/edit\');">Edit</button>'
                    /* Save appears only once an inline field has actually been
                       touched - otherwise it sits there all day inviting a
                       click that would do nothing. */
                    + '<button type="button" class="btn btn-sm btn-primary" id="q_save_edits" data-module="sales" data-access="write"'
                    + ' style="display:none;" onclick="PosnicPro.quotes.saveEdits();">Save changes</button>';
            }
            visible += share;
            if (moreItems) { visible += menu('More', moreItems, 'write||delete'); }
            if (currencyReview) {
                visible += '<a class="btn btn-sm btn-primary" data-module="sales" data-access="write" href="#/quotes/new">'
                    + esc(PosnicPro.i18n.t('lang_new_quotation', 'New quotation')) + '</a>';
            } else if (open || q.status === 'accepted') {
                /* The accent, not green: green now means "succeeded", and
                   converting a quote is an action, not an outcome. */
                visible += '<button type="button" class="btn btn-sm btn-primary" data-module="sales" data-access="write" onclick="PosnicPro.quotes.convert();"><lang class="lang_convert_to_sale">Convert to sale</lang></button>';
            }
            $('#quotes_view_actions').html('<div class="q-actions">' + visible + '</div>');
            PosnicPro.ACLForModule('sales');
            $('#quotes_view_card').show();
            if (open) { PosnicPro.quotes._pvInitSort(); }
        }, function () { PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_load_the_quote', 'Could not load the quote')); });
    },
    /* Drag a footer section by its label to reorder the printed document;
       the order saves onto the quote and the PDF obeys it. */
    _pvSortable: null,
    _pvInitSort: function () {
        PosnicPro.lazy.load('sortable').then(function () {
            if (!window.Sortable) { return; }
            var el = document.getElementById('q_footer_sort');
            if (!el) { return; }
            if (PosnicPro.quotes._pvSortable) {
                try { PosnicPro.quotes._pvSortable.destroy(); } catch (e) { /* stale */ }
                PosnicPro.quotes._pvSortable = null;
            }
            PosnicPro.quotes._pvSortable = window.Sortable.create(el, {
                handle: '.q-label',
                animation: 120,
                onEnd: function () {
                    var q = PosnicPro.quotes._current;
                    if (!q) { return; }
                    var order = [];
                    $('#q_footer_sort .q-block').each(function () {
                        order.push($(this).data('tok'));
                    });
                    q.layout = ['billto', 'items', 'charges'].concat(order);
                    PosnicPro.quotes.saveEdits();
                }
            });
        }).catch(function () { /* drag is a nicety */ });
    },
    /* Persist the preview's inline edits - open quotes only, the server
       enforces the same rule. */
    saveEdits: function () {
        var q = PosnicPro.quotes._current;
        if (!q || ['open', 'draft', 'sent'].indexOf(q.status) === -1) { return; }
        var read = function (f) { return $.trim($('.q-edit[data-f="' + f + '"]').text() || ''); };
        var vu = read('valid_until');
        var m = vu.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
        var vuIso = m ? (m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2)) : '';
        // the preview edits only the header/footer text - lines, charges,
        // discounts and blocks pass through UNCHANGED so an inline save can
        // never strip what the editor authored
        var payload = {
            pricing_mode: q.pricing_mode || 'discount',
            show_markup: q.show_markup === true,
            items: (q.items || []).map(function (l) {
                return {
                    kind: l.kind, item_id: l.item_id ? String(l.item_id) : '',
                    item_name: l.item_name, description: l.description || '',
                    barcode_id: l.barcode_id, qty: l.qty, unit_price: l.unit_price,
                    base_unit_price: l.base_unit_price, markup: l.markup,
                    tax_name: l.tax_name, tax_value: l.tax_value, tax_type: l.tax_type,
                    discount: l.discount ? { type: l.discount.type, value: l.discount.value } : undefined
                };
            }),
            charges: (q.charges || []).map(function (c) {
                return { name: c.name, type: c.type, value: c.value, sign: c.sign };
            }),
            discount: q.discount ? { type: q.discount.type, value: q.discount.value } : undefined,
            custom_blocks: q.custom_blocks || [],
            layout: q.layout || undefined,
            notes: q.notes || '',
            customer_id: q.customer_id ? String(q.customer_id) : '',
            customer_name: read('customer_name'),
            customer_address: read('customer_address'),
            customer_phone: read('customer_phone'),
            customer_gstin: read('customer_gstin'),
            customer_email: read('customer_email'),
            payment_method: read('payment_method'),
            bank_details: read('bank_details'),
            terms: read('terms'),
            valid_until: vuIso,
            tax_total: q.tax_total,
            total: q.total
        };
        PosnicPro.request({ method: 'PUT', url: 'quotes/' + q._id, data: JSON.stringify(payload) }, function (r) {
            PosnicPro.alert(r.type, r.message);
            if (r.type === 'success') { PosnicPro.quotes.showDetails(String(q._id)); }
        }, function (xhr) {
            var resp = {}; try { resp = JSON.parse(xhr.responseText); } catch (e) { /* plain */ }
            PosnicPro.alert('error', resp.message || 'Could not save the quote');
        });
    },
    /*
     * A value fit to print, or nothing.
     *
     * A shop record can carry a placeholder where a real value should be -
     * "Not provided" arrived as a branch address and went straight onto a
     * customer-facing quotation. Blank is always better than a placeholder on
     * a document: an empty line reads as "not applicable", while "Not
     * provided" reads as "we did not finish filling this in".
     *
     * This only guards the DOCUMENT. The settings screen still shows the real
     * stored value, because hiding it there would stop anyone fixing it.
     */
    _real: function (v) {
        var t = String(v == null ? '' : v).trim();
        if (!t) { return ''; }
        var placeholder = [
            'not provided', 'not available', 'not set', 'n/a', 'na', 'nil',
            'none', 'null', 'undefined', '-', '--', '.', 'xxx', 'test'
        ];
        return placeholder.indexOf(t.toLowerCase()) === -1 ? t : '';
    },

    _seller: function () {
        /* _real, not `|| ''`: this feeds the PDF, and a placeholder printed on
           a customer-facing document is worse than a blank line. */
        var real = PosnicPro.quotes._real;
        return {
            name: PosnicPro.local.get('branchname') || '',
            address: real(PosnicPro.local.get('branchaddress')),
            phone: real(PosnicPro.local.get('branchphone')),
            email: real(PosnicPro.local.get('branchemail')),
            gstin: real(PosnicPro.local.get('branchgstin')),
            taxLabel: window.PosnicReceiptDesign?.countryCode?.({}, PosnicPro.local.get('country_setting')) === 'KE' ? 'KRA PIN' : (PosnicPro.local.get('gst_action') === 'enable' ? PosnicPro.i18n.t('lang_gstin', 'GSTIN') : PosnicPro.i18n.t('lang_tax_id', 'Tax ID')),
            signature: PosnicPro.local.get('quotesignature') || ''
        };
    },
    /* jsPDF + the shop logo (as a canvas data URL) resolved async, then
       the builder runs. A logo that will not load never blocks the doc. */
    _withQuoteDoc: function (use) {
        var q = PosnicPro.quotes._current;
        if (!q) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_open_a_quote_first', 'Open a quote first.')); return; }
        Promise.all([PosnicPro.lazy.load('jspdf'), PosnicPro.printSettings ? PosnicPro.printSettings.ready() : null]).then(function () {
            var C = (window.jspdf && typeof window.jspdf.jsPDF === 'function') ? window.jspdf.jsPDF
                : (typeof window.jsPDF === 'function') ? window.jsPDF
                : (typeof window.jspdf === 'function') ? window.jspdf : null;
            if (!C) { PosnicPro.alert('error', PosnicPro.i18n.t('lang_pdf_tools_not_loaded_refresh_and_retry', 'PDF tools not loaded - refresh and retry.')); return; }
            var src = PosnicPro.local.get('branchimage');
            var done = false;
            var go = function (logo) {
                if (done) { return; }
                done = true;
                use(PosnicPro.quotes._buildPdf(C, q, PosnicPro.quotes._seller(), logo, {
                    paperSize: PosnicPro.printSettings ? PosnicPro.printSettings.get('quotation').paperSize : 'a4'
                }));
            };
            if (!src || src === 'store.png') { go(null); return; }
            var img = new Image();
            img.onload = function () {
                try {
                    var cv = document.createElement('canvas');
                    cv.width = img.naturalWidth; cv.height = img.naturalHeight;
                    cv.getContext('2d').drawImage(img, 0, 0);
                    go({ data: cv.toDataURL('image/png'), w: img.naturalWidth, h: img.naturalHeight });
                } catch (e) { go(null); }
            };
            img.onerror = function () { go(null); };
            setTimeout(function () { go(null); }, 1500);
            img.src = src;
        }).catch(function () {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_document_prepare_failed', 'Could not prepare the document. Check print settings and try again.'));
        });
    },
    /* The professional quotation document. Layout verified numerically
       (margins, column edges, leading, pagination) before shipping. */
    /*
     * opts (INVOICING_MODULE_DESIGN): the same sheet serves an invoice.
     *   title      - 'INVOICE' in place of 'QUOTATION'
     *   number     - the document number (q.quote_id otherwise)
     *   headLines  - the small lines under the number ('Date: ..', 'Due: ..')
     *   stamp      - the status word, or '' for none
     *   afterTotal - rows under TOTAL: [{ label, value, bold }]
     * Without opts the quotation layout is byte-for-byte what was verified.
     */
    _buildPdf: function (C, q, seller, logo, opts) {
        return globalThis.PosnicDocumentSheet(C, q, seller, logo, opts, {
            markupNote: PosnicPro.quotes._markupNote,
            taxBreakup: PosnicPro.quotes._taxBreakup,
            currencySign: q.quote_id ? '' : PosnicPro.local.get('currencySign'),
            t: function (key, fallback) { return PosnicPro.i18n.t(key, fallback); }
        });
    },
    printNow: function () {
        PosnicPro.quotes._withQuoteDoc(function (doc) {
            PosnicPro.printPdfDocument(doc, (PosnicPro.quotes._current || {}).quote_id || 'quote',
                PosnicPro.i18n.t('lang_allow_pop_ups_so_the_quote_can_print', 'Allow pop-ups so the quote can print.'), 'quotation');
        });
    },
    print: function () {
        var q = PosnicPro.quotes._current || {};
        PosnicPro.quotes._withQuoteDoc(function (doc) {
            doc.save((q.quote_id || 'quote').toLowerCase() + '.pdf');
        });
    },
    /* Apply a quoted unit price to a landed cart row - the SAME math the
       manual price edit runs, so tax (inclusive and exclusive) and totals
       recompute through the one engine. */
    _applyQuotedPrice: function (id, newValue) {
        $('#saleInlineItemPrice_' + id).text(newValue.toFixed(2));
        $('#addSalesLineItemPrice_' + id).text(newValue.toFixed(2));
        $('#addSalesLineItemSellingPrice_' + id).text(newValue.toFixed(2));
        var taxType = $('#addSalesLineItemTaxType_' + id).text();
        var TaxValue = parseFloat($('#addSalesLineItemTax_' + id).text()) || 0;
        var mrpPrice = taxType === 'Exc' ? newValue : newValue / (1 + TaxValue / 100);
        $('#addSalesLineItemSubTotal_' + id).text(mrpPrice.toFixed(2));
        PosnicPro.sales.commonInlineCalculation(id, taxType, TaxValue);
    },
    /*
     * Convert (QUOTED_PRICE_ON_CONVERT_DESIGN): inside validity the sale
     * honours the QUOTED unit prices - a quotation is a price promise.
     * Lapsed quotes convert at today's prices with an explicit notice (the
     * cashier can still override per line through the price_override rail).
     * If any line no longer lands, the quote STAYS open - _sourceQuoteId is
     * cleared so saving the partial sale cannot stamp it converted.
     */
    /*
     * Convert v2 (owner: "all we can match and proceed to receipt"): the
     * sale must equal the quote. Line discounts fold into the NET taxable
     * unit price (the sale re-applies the item's own tax, so tax matches by
     * construction); the quote discount and any named deductions become the
     * sale's extra discount; positive charges land as their own named
     * instant lines. A lapsed quote still loads at today's prices.
     */
    convert: function () {
        var q = PosnicPro.quotes._current;
        if (!q) { return; }
        if (PosnicPro.quotes._currencyReview(q)) {
            PosnicPro.alert('warning', PosnicPro.quotes._currencyNotice());
            return;
        }
        var lapsed = !!(q.valid_until && new Date(q.valid_until) < new Date());
        PosnicPro.sales._sourceQuoteId = String(q._id);
        PosnicPro.sales._quoteHonoured = !lapsed;
        var customCount = 0;
        var lines = [];
        (q.items || []).forEach(function (l) {
            if (l.kind === 'custom' || !l.item_id) { customCount += 1; return; }
            var qty = Number(l.qty) || 1;
            lines.push({
                item_id: String(l.item_id),
                qty: qty,
                unit_price: Number(l.unit_price) || 0,
                dtype: l.discount ? l.discount.type : '',
                dval: l.discount ? Number(l.discount.value) || 0 : 0
            });
        });
        if (!lines.length) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_this_quote_has_only_custom_lines_there_is', 'This quote has only custom lines - there is no catalog item to load on a sale.'));
            PosnicPro.sales._sourceQuoteId = null;
            return;
        }
        /* The cart loader is shared with invoices (INVOICING_MODULE_DESIGN):
           one set of timings, one price-override path, one charge rail. */
        PosnicPro.sales.loadDocumentIntoCart({
            lines: lines,
            honour: !lapsed,
            discount: (q.discount && q.discount.computed > 0) ? q.discount.computed : 0,
            charges: q.charges || [],
            onSkipped: function (skipped) {
                PosnicPro.sales._sourceQuoteId = null;
                PosnicPro.sales._quoteHonoured = null;
                PosnicPro.alert('warning', skipped + ' of ' + lines.length
                    + ' quoted items are no longer sellable and were skipped - quote '
                    + (q.quote_id || '') + ' stays open.');
            },
            onLoaded: function (info) {
                var extras = [];
                if (info.chargeCount) { extras.push(info.chargeCount + ' charge(s) on the bill'); }
                if (info.extra > 0) { extras.push('quote discount applied'); }
                if (customCount) { extras.push(customCount + ' custom line(s) stay on the quote'); }
                var tail = extras.length ? ' ' + extras.join('; ') + '.' : '';
                if (lapsed) {
                    PosnicPro.alert('warning', 'Quote ' + (q.quote_id || '') + ' lapsed on '
                        + new Date(q.valid_until).toLocaleDateString('en-IN')
                        + ' - items loaded at today\'s prices. Quoted total was '
                        + Number(q.total || 0).toFixed(2) + '.'
                        + (customCount ? ' ' + customCount + ' custom line(s) stay on the quote.' : ''));
                } else {
                    PosnicPro.alert('success', 'Quote ' + (q.quote_id || '')
                        + ' loaded at its quoted prices.' + tail);
                }
            }
        });
    },
    cancel: function () {
        var q = PosnicPro.quotes._current;
        if (!q) { return; }
        if (!window.confirm('Cancel quote ' + (q.quote_id || '') + '? The customer can no longer accept it.')) { return; }
        PosnicPro.post({ url: 'quotes/' + q._id + '/transition', data: JSON.stringify({ action: 'cancel' }) }, function (r) {
            PosnicPro.alert(r.type, r.message);
            if (r.type === 'success') { hasher.setHash('quotes'); PosnicPro.quotes.showDataTablePage(); }
        });
    },
    remove: function () {
        var q = PosnicPro.quotes._current;
        if (!q) { return; }
        if (!window.confirm('Delete quote ' + (q.quote_id || '') + ' permanently? This cannot be undone.')) { return; }
        PosnicPro.request({ method: 'DELETE', url: 'quotes/' + q._id, data: '{}' }, function (r) {
            PosnicPro.alert(r.type, r.message);
            if (r.type === 'success') { hasher.setHash('quotes'); PosnicPro.quotes.showDataTablePage(); }
        }, function () { PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_delete_the_quote', 'Could not delete the quote')); });
    },
    /* Save the CART as a quote - born on the sale screen. */
    _basketQuote: function (until) {
        var payload = PosnicPro.saleDocument.snapshot();
        payload.valid_until = until || new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
        return payload;
    },
    saveFromSale: function () {
        try {
        if (!PosnicPro.saleDocument.supportsBasket(false)) return false;
        var payload = PosnicPro.quotes._basketQuote();
        if (!payload.items.length) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_add_at_least_one_item_then_save_the_quote', 'Add at least one item, then save the quote.')); return false; }
        PosnicPro.quotes._createQuote(payload, function (r) {
            if (r.type !== 'success') { PosnicPro.alert(r.type, r.message); return; }
            PosnicPro.alert('success', 'Quote ' + ((r.data && r.data.quote_id) || '') + ' saved');
            // Owner rule: no questions after a quote save - the cart clears
            // silently (the quote holds the lines now), no Reset Form modal.
            PosnicPro.sales.clear.cartItems(false);
            // Land on the quote itself - print, email or WhatsApp it right there.
            // straight into the editor - polish and share from there
            if (r.data && r.data.id) { hasher.setHash('quotes/' + r.data.id + '/edit'); }
        }, function (xhr) {
            var resp = {}; try { resp = JSON.parse(xhr.responseText); } catch (e) { /* plain */ }
            PosnicPro.alert('error', resp.message || 'Could not save the quote');
        });
        } catch (e) {
            PosnicPro.alert('error', 'Quote could not be built: ' + e.message);
        }
        return false;
    },
    emailQuote: function () {
        var q = PosnicPro.quotes._current || {};
        PosnicPro.reportExport.email('quotes_view_body', {
            title: PosnicPro.i18n.t('lang_quotation_2', 'Quotation ') + (q.quote_id || ''),
            filename: (q.quote_id || 'quote').toLowerCase(),
            to: q.customer_email || '',
            // a delivered email means the quote went out - open/draft
            // become 'sent' (server no-ops anything else)
            onSent: function () {
                if (!q._id) { return; }
                PosnicPro.post({
                    url: 'quotes/' + q._id + '/transition',
                    data: JSON.stringify({ action: 'send' })
                }, function () {
                    if (q.status === 'open' || q.status === 'draft') { q.status = 'sent'; }
                }, function () { /* the email still went - status is cosmetic */ });
            }
        }, PosnicPro.quotes._withQuoteDoc);
    },
    /*
     * Share link (Q3): the professional PDF the user sees, uploaded to S3
     * under an unguessable key; the newest revision rides the quote. With a
     * callback, hands the URL over (or null); without one, copies it.
     */
    shareLink: function (then) {
        var q = PosnicPro.quotes._current;
        if (!q) { if (then) { then(null); } return; }
        PosnicPro.quotes._withQuoteDoc(function (doc) {
            var b64 = String(doc.output('datauristring')).split(',')[1] || '';
            PosnicPro.post({
                url: 'quotes/' + q._id + '/share',
                data: JSON.stringify({ pdf_base64: b64 })
            }, function (r) {
                if (r.type !== 'success' || !r.data || !r.data.url) {
                    PosnicPro.alert(r.type === 'success' ? 'error' : r.type, r.message || 'Could not create the link');
                    if (then) { then(null); }
                    return;
                }
                q.share = { url: r.data.url, rev: r.data.rev };
                if (then) { then(r.data.url); return; }
                var url = r.data.url;
                var copied = function () { PosnicPro.alert('success', 'Link copied - paste it anywhere. ' + url); };
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(url).then(copied, function () { window.prompt('Copy the quote link:', url); });
                } else {
                    window.prompt('Copy the quote link:', url);
                }
            }, function (xhr) {
                var resp = {}; try { resp = JSON.parse(xhr.responseText); } catch (e) { /* plain */ }
                PosnicPro.alert('warning', resp.message || 'Could not create the link');
                if (then) { then(null); }
            });
        });
    },
    whatsappQuote: function () {
        var q = PosnicPro.quotes._current || {};
        var shop = PosnicPro.local.get('branchname') || 'Our shop';
        var openWa = function (msg) { window.open('https://wa.me/?text=' + encodeURIComponent(msg), '_blank'); };
        var head = 'Quotation ' + (q.quote_id || '') + ' from ' + shop
            + '\nTotal: ' + Number(q.total || 0).toFixed(2)
            + (q.valid_until ? '\nValid till ' + new Date(q.valid_until).toLocaleDateString('en-IN') : '');
        // link-first: the message carries the PDF's URL; servers without S3
        // fall back to the text summary, same as before
        PosnicPro.quotes.shareLink(function (url) {
            if (url) {
                openWa(head + '\n\nView or download the quotation:\n' + url);
                return;
            }
            openWa(head + '\n\nItems:\n' + (q.items || []).map(function (l) {
                return '- ' + l.item_name + ' x' + l.qty + ' = ' + Number(l.line_total || 0).toFixed(2);
            }).join('\n'));
        });
    }
};
$(function () {
    // The quote button follows its feature switch, live like quick sale.
    var applyQuotesGate = function () {
        var on = PosnicPro.quotes._basketQuotesEnabled();
        if (!on || window.location.hash !== '#/sales/new') $('#basket-quote-recovery, #basket-quote-issue').remove();
        // Toggle the tooltip WRAPPER too - hiding only the button left an
        // orphaned hoverable tooltip and an empty flex slot (owner report).
        var $wrap = $('#saveQuoteButton').closest('span[data-toggle="tooltip"]');
        try { $wrap.tooltip('hide'); } catch (e) { /* tooltip not initialised */ }
        ($wrap.length ? $wrap : $('#saveQuoteButton')).toggle(on);
        $('#saveQuoteButton').toggle(on);
    };
    applyQuotesGate();
    $(window).on('hashchange storage', applyQuotesGate);
});
/******** END SALES RECENT ADD EDIT SALES MENU & RECENT ADDED ITEMS MENU ********/

/******** START SALES RECENT ADD EDIT SALES MENU & RECENT ADDED ITEMS MENU ********/
PosnicPro.sales.qr = {
    "intervalId": null,
    /*Touchsale recent Sales details*/
    generate: function () {
        $('#save_btn').attr("disabled", true).css({ cursor: 'not-allowed', color: '#d8d3d3' });
        $('.payment_detail').removeClass('active');
        let amounts = $('#Partial_amount').val().trim() === '' ? $('#grand_total').val() : $('#Partial_amount').val();
        var amount = amounts.replaceAll(',', '');
        var params = {
            url: 'sales/generateQrCode',
            data: { amount: amount }
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                setTimeout(function () {
                    loader.find(".loadingSpinner:first").remove();
                }, 6000);
                var loader = $(".loader-qrimg");
                $("<div class='loadingSpinner'></div>").appendTo(loader);
                var data = response.data;
                $('#qr_view').modal('show');
                $('#qrcode_id').val(data.id);

                var qrContainer = document.querySelector('#qr_view .modal-body') || document.getElementById("qr_view");
                qrContainer.innerHTML = '<div style="width:100%;height:100%;background:#f0f0f0;border-radius:20px;display:flex;align-items:center;justify-content:center;font-weight:bold;font-size:24px;"><lang class="lang_loading_qr">Loading QR...</lang></div>';

                // Method 2: Try without CORS (CSS cropping)
                function tryMethod2() {
                    var img2 = new Image();

                    img2.onload = function () {
                        console.log('Using CSS cropping method');
                        // Use CSS to crop and display the image
                        qrContainer.innerHTML = '<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:#fff;border-radius:15px;box-shadow:0 8px 32px rgba(0,0,0,0.1);"><div style="width:400px;height:400px;overflow:hidden;display:flex;align-items:center;justify-content:center;border-radius:10px;position:relative;"><img loading="lazy" decoding="async" src="' + img2.src + '" alt="QR Code" style="width:100%;height:auto;object-fit:contain;clip-path:inset(25% 15% 15% 15%);" /></div></div>';

                        var qrRecord = [];
                        qrRecord.push({ amount: amount, image_url: data.image_url, status: 'yes' });
                        db.customerDisplay.put({ id: '4', 'clear': 'yes', 'get': 'no', qrdata: qrRecord });
                    };

                    img2.onerror = function () {
                        console.log('Direct image load failed, trying proxy method');
                        //tryMethod3();
                    };

                    img2.src = data.image_url;
                }

                // Start with Method 1
                tryMethod2();

                PosnicPro.sales.qr.intervalId = setInterval(function () {
                    PosnicPro.sales.qr.qrStatusUpdate(data);
                }, 10 * 1000);
                setTimeout(function () {
                    loader.find(".loadingSpinner:first").remove();
                }, 5000);
            } else {
                PosnicPro.alert(response.data, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    qrStatusUpdate: function (data) {
        var params = {
            url: 'sales/getQrStatus',
            data: { id: data.id }
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                var data = response.data;
                if (data.payment === 'captured' && data.qr_code === 'closed') {
                    $('#qr_view .modal-body img').attr('src', 'static/images/success-check.png');
                    $('#qr_done').hide();
                    $('.payment_mode').val('Qrpay');
                    $('.payment_mode').attr('checked', false);
                    $('.Qrpay_active').addClass('active');
                    $('#tendered_payment_method').text(PosnicPro.i18n.t('lang_qrpay', 'Qrpay'));
                    var hash = window.location.hash.slice(1);
                    if (hash === '/sales/new') {
                        PosnicPro.sales.addSale.cartOrderSubmit(data);
                    } else {
                        PosnicPro.sales.editSale.cartOrderSubmit(data);
                    }

                    clearInterval(PosnicPro.sales.qr.intervalId);
                    return false;
                } else if (data.qr_code === 'closed') {
                    $('.qr_active').removeClass('active');
                    $('.payment_mode').val('Cash');
                    $('.payment_mode').attr('checked', false);
                    $('.Cash_active').addClass('active');
                    $('#tendered_payment_method').text(PosnicPro.i18n.t('lang_cash_title', 'Cash'));
                    $('#qr_view').modal('hide');
                    clearInterval(PosnicPro.sales.qr.intervalId);
                }
            } else {
                PosnicPro.alert(response.data, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    qrClose: function () {
        $('#save_btn').attr("disabled", false).css({ cursor: 'pointer', color: '#43d187' });
        var id = $('#qrcode_id').val();
        var params = {
            url: 'sales/qrCodeClose',
            data: { id: id }
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                $('.qr_active').removeClass('active');
                $('.payment_mode').val('Cash');
                $('.payment_mode').attr('checked', false);
                $('.Cash_active').addClass('active');
                $('#tendered_payment_method').text(PosnicPro.i18n.t('lang_cash_title', 'Cash'));
                db.customerDisplay.where('id').equals('4').delete();
                PosnicPro.alert('error', response.message);
            } else {
                PosnicPro.alert(response.data, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    }
};
/******** END ~ ADD SALES PAGE MENU ********/

// A typed name is a sale snapshot, never a rename of the linked customer.
$('#sales_new_customer_name').on('input', function () {
    if ($('#sales_new_customer_id').val()) {
        $('#sales_place_of_supply,#sales_new_customer_id,#sales_new_customer_phone,#sales_new_customer_email,#sales_new_customer_address,#sales_new_customer_state,#sales_new_customer_country,#sales_new_customer_gst_type,#sales_new_customer_gst_number,#sales_new_customer_partial_balance,#customer_current_balance').val('');
        PosnicPro.sales._customerCategoryId = '';
        if (PosnicPro.loyalty && PosnicPro.loyalty.tillClear) PosnicPro.loyalty.tillClear();
        if (PosnicPro.sales.refreshCustomerAccount) PosnicPro.sales.refreshCustomerAccount();
        if (PosnicPro.sales.calculation && PosnicPro.sales.calculation.salesTableRowCart) PosnicPro.sales.calculation.salesTableRowCart();
    }
    PosnicPro.local.set('customerName', this.value);
    PosnicPro.local.set('customerPhone', $('#sales_new_customer_phone').val() || '');
    PosnicPro.local.set('customerEmail', $('#sales_new_customer_email').val() || '');
    PosnicPro.local.set('customerAddress', $('#sales_new_customer_address').val() || '');
    if (PosnicPro.sales.updateCustomerChip) PosnicPro.sales.updateCustomerChip();
});
$('#sales_new_customer_name').click(function () {
    PosnicPro.selectAllText(jQuery(this));
});
var $table = $('table.scroll'),
    $bodyCells = $table.find('tbody tr:first').children(),
    colWidth;
$(window).resize(function () {
    colWidth = $bodyCells.map(function () {
        return $(this).width();
    }).get();
    $table.find('thead tr').children().each(function (i, v) {
        $(v).width(colWidth[i]);
    });
}).resize();
/* ONE resolution path for every way a barcode arrives - hardware scanner
   wedge or the camera (L3). Looks the code up, stock-checks, adds the line. */
PosnicPro.sales.addScannedItem = function (itemData) {
    // Barcode results are live. Do not replace the selected record's price
    // with an older detail-cache entry when adding it to the basket.
    var selectedId = itemData.item_id || itemData.id || (itemData._id && itemData._id.$oid);
    if (selectedId && PosnicPro.sales.itemCache) {
        delete PosnicPro.sales.itemCache._map[selectedId];
    }
    var mustCheckStock =
        (itemData.track_inventory === true || itemData.track_inventory === 'true' || itemData.track_inventory === 1 || itemData.track_inventory === '1');

    var isNegativeStock =
        (itemData.negative_stock === true || itemData.negative_stock === 'true' || itemData.negative_stock === 1 || itemData.negative_stock === '1');

    if (mustCheckStock && !isNegativeStock) {
        var availableQty = parseFloat(itemData.available_quantity) || 0;
        if (availableQty <= 0) {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_check_the_product_quantity', 'Check the product quantity.'));
            return;
        }
    }

    (PosnicPro.sales.SaleAction === 'return') ? PosnicPro.sales.salesExchange = true : PosnicPro.sales.salesExchange = false;
    $('#sales_new_item_name').focus();

    if (itemData.item_id) {
        PosnicPro.sales.itemsMenu.addToLineItemsList(itemData.item_id);
    } else if (itemData.id) {
        PosnicPro.sales.itemsMenu.addToLineItemsList(itemData.id);
    } else if (itemData._id && itemData._id.$oid) {
        PosnicPro.sales.itemsMenu.addToLineItemsList(itemData._id.$oid);
    } else {
        PosnicPro.sales.addSalesLineItems(itemData);
    }
};
PosnicPro.sales.chooseBarcodeItem = function (items) {
    if ($('#sharedBarcodePicker').length) { return; }
    var autocomplete = $('#sales_new_item_name').data('autocomplete');
    if (autocomplete && typeof autocomplete.disable === 'function') { autocomplete.disable(); }
    if (autocomplete && typeof autocomplete.hide === 'function') { autocomplete.hide(); }
    if (!$('#sharedBarcodeStyle').length) {
        $('<style id="sharedBarcodeStyle">body.shared-barcode-open .autocomplete-suggestions{display:none!important}</style>').appendTo(document.head);
    }
    $(document.body).addClass('shared-barcode-open');
    var modal = $('<div class="modal fade" id="sharedBarcodePicker" tabindex="-1" role="dialog" aria-labelledby="sharedBarcodeTitle"></div>');
    var content = $('<div class="modal-dialog modal-lg modal-dialog-scrollable"><div class="modal-content"></div></div>').appendTo(modal).find('.modal-content');
    var header = $('<div class="modal-header"></div>').appendTo(content);
    $('<h5 class="modal-title" id="sharedBarcodeTitle"></h5>').text(PosnicPro.i18n.t('lang_choose_product_for_this_barcode', 'Choose product for this barcode')).appendTo(header);
    $('<button type="button" class="close" data-dismiss="modal" aria-label="Close" data-t-aria-label="lang_close_title"><span aria-hidden="true">&times;</span></button>').appendTo(header);
    var body = $('<div class="modal-body"></div>').appendTo(content);
    $('<p></p>').text(PosnicPro.i18n.t('lang_several_products_share_this_barcode_select', 'Several products share this barcode. Select the product you are selling.')).appendTo(body);
    var list = $('<div class="list-group"></div>').appendTo(body);
    items.forEach(function (item) {
        var button = $('<button type="button" class="list-group-item list-group-item-action text-left py-3"></button>');
        $('<strong class="d-block"></strong>').text(item.item_name || 'Unnamed item').appendTo(button);
        var price = Number(item.selling_price) || 0;
        if (item.tax_type === 'exclusive') { price *= 1 + (Number(item.tax) || 0) / 100; }
        if (Array.isArray(item.sales_search_display_fields)) {
            button.empty().append(PosnicPro.sugRow(item,
                $('<i>').text(item.item_name || 'Unnamed item').html(), {
                    sales: true, price: price, currency: PosnicPro.local.get('currencySign') || ''
                }));
        } else {
        $('<span class="d-block text-muted"></span>').text('Barcode: ' + (item.barcode_id || 'Not set') + ' | SKU: ' + (item.itemid || item.item_id) + ' | ' +
            (item.supplier_name || '') + ' | ' + (PosnicPro.local.get('currencySign') || '') + price.toFixed(2) +
            ' | Stock: ' + (Number(item.available_quantity) || 0)).appendTo(button);
        }
        button.on('click', function () { modal.modal('hide'); PosnicPro.sales.addScannedItem(item); });
        list.append(button);
    });
    var footer = $('<div class="modal-footer"></div>').appendTo(content);
    $('<button type="button" class="btn btn-outline-primary" data-dismiss="modal"><lang class="lang_cancel_title">Cancel</lang></button>').appendTo(footer);
    modal.on('hidden.bs.modal', function () {
        modal.remove();
        $(document.body).removeClass('shared-barcode-open');
        if (autocomplete && typeof autocomplete.enable === 'function') { autocomplete.enable(); }
        $('#sales_new_item_name').val('').focus();
    });
    modal.appendTo(document.body).modal('show');
};
PosnicPro.sales.mountSalesperson = function(sale) {
    var mount = document.getElementById('classic-salesperson');
    PosnicPro.sales.seller = null;
    PosnicPro.sales.syncSalesperson = null;
    if (!mount) return;
    mount.hidden = true;
    mount.replaceChildren();
    if ((sale && sale.sale_process !== 'Hold') || PosnicPro.sales.saleProcess === 'KOT') return;
    // New Sale can render before the first branch settings response. A
    // later refresh must not replace an existing selection or its lookup.
    const branch = PosnicPro.local.get('branch_id_set');
    const heldId = sale && PosnicPro.sales.editSaleId;
    PosnicPro.sales.syncSalesperson = function () {
        if (!mount.isConnected || branch !== PosnicPro.local.get('branch_id_set')) return;
        if (!PosnicPro.shiftWidget._setting('sales_team_enable', false)) {
            mount.hidden = true;
            mount.replaceChildren();
            PosnicPro.sales.seller = null;
            return;
        }
        if (PosnicPro.sales.seller || PosnicPro.sales.saleProcess === 'KOT') return;
        const previous = heldId && heldId === PosnicPro.sales.editSaleId
            ? PosnicPro.sales.EditRecentSaleParams?.salesperson_credit : undefined;
        PosnicPro.sales.seller = window.salespersonPicker(mount,PosnicPro,previous,
            function(){ $('#sales_new_item_name').focus(); });
    };
    PosnicPro.sales.syncSalesperson();
};
PosnicPro.sales.addByBarcode = function (barcode, onTextMiss) {
    var lookup = {};
    PosnicPro.sales._lastBarcodeLookup = lookup;
    if (PosnicPro.sales.seller && /^PNSELL1-/i.test(String(barcode).trim())) {
        $('#sales_new_item_name').val('');
        PosnicPro.sales.seller.scan(String(barcode).trim());
        return;
    }
    var code = String(barcode || '').trim();
    if (!code) { return; }
    PosnicPro.get({ url: 'items/getOnlineItemsAjaxList', data: 'query=' + encodeURIComponent(code) + '&type=barcode' }, function (response) {
        var items = response && response.suggestions || [];
        if (items.length > 1) { PosnicPro.sales.chooseBarcodeItem(items); }
        else if (items.length === 1) { PosnicPro.sales.addScannedItem(items[0]); }
        else {
            // A very fast word may look like a scanner with no Enter suffix.
            // Only an explicit empty result may return it to autocomplete.
            if (typeof onTextMiss === 'function' && response && Array.isArray(response.suggestions)) {
                if (lookup === PosnicPro.sales._lastBarcodeLookup) onTextMiss();
                return;
            }
            $('#sales_new_item_name').focus();
            swal({ title: PosnicPro.i18n.t('lang_not_found', 'Not found!'), text: 'Barcode item not found. Please check item page.', icon: 'warning', button: 'Ok' });
        }
    }, function () { PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_look_up_the_barcode_please_try_a', 'Could not look up the barcode. Please try again.')); });
};
// Filter visibility only after native selection. A comma selector containing
// :visible makes jQuery inspect layout across the entire dashboard on each Enter.
// Enter on a typed/pasted retail barcode uses the same explicit resolution path.
// Capture before autocomplete can select its first matching suggestion.
if (!PosnicPro.sales._sharedBarcodeEnterBound) {
    PosnicPro.sales._sharedBarcodeEnterBound = true;
    document.addEventListener('keydown', function (event) {
        var input = event.target;
        if (event.repeat && event.key === 'Enter' && $(input).is('#newsalespage .sale-done-primary')) {
            event.preventDefault();
            return;
        }
        // A separate Enter in Tender confirms the displayed payment through the
        // same Save button (and validation) as a mouse click. Held keys cannot save.
        if (input && event.key === 'Enter' && (input.id === 'tendered_amount' ||
            $(input).is('#payment_id .payment-amount-input:enabled, #payment_id .btn-payment-method.active, #payment_id .payment_mode:checked'))) {
            if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) { return; }
            event.preventDefault();
            event.stopImmediatePropagation();
            var save = document.getElementById('save_btn');
            if (event.repeat || PosnicPro.sales._loadingPaymentMethods ||
                PosnicPro.sales.submissionInProgress || !save || save.disabled ||
                !$('#infobar-settings-sidebar-tender-details').hasClass('sidebarview') ||
                !$('#tendered_amount').is(':visible') || !$(save).is(':visible') ||
                $('.modal.show, .swal2-modal').filter(':visible').length) { return; }
            save.click();
            return;
        }
        if (!input || input.id !== 'sales_new_item_name') { return; }
        // Scanner detection buffers characters before putting them in the input.
        // Its terminating Enter must never open payment for an apparently empty box.
        if (event.key && event.key.length === 1 && !event.ctrlKey && !event.metaKey) {
            PosnicPro.sales._searchScanPending = true;
        }
        if (event.key !== 'Enter' || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) { return; }
        var code = String(input.value || '').trim();
        if (!code && !PosnicPro.sales._searchScanPending) {
            event.preventDefault();
            event.stopImmediatePropagation();
            if (event.repeat || PosnicPro.sales._loadingPaymentMethods ||
                PosnicPro.sales.submissionInProgress || PosnicPro.sales.saleProcess === 'KOT' ||
                !$('#sales_new_item_name').is(':visible') ||
                $('#infobar-settings-sidebar-tender-details').hasClass('sidebarview') ||
                !$('.salesBalanceAmount .custom_balance').is(':visible') ||
                !$('#sales_new_items_tbody tr[id^="touch_row_"]').length ||
                $('.modal.show, .swal2-modal').filter(':visible').length) { return; }
            PosnicPro.sales.openTenderModel(false, true);
            return;
        }
        // The detector still owns the trailing characters after a mid-scan pause.
        if (PosnicPro.sales._searchScanPending && PosnicPro.sales.seller &&
            /^PNSELL1-/i.test(code)) return;
        if (!/^\d{7,}$/.test(code) && !(PosnicPro.sales.seller && /^PNSELL1-/i.test(code))) { return; }
        event.preventDefault();
        event.stopImmediatePropagation();
        input.value = '';
        PosnicPro.sales.addByBarcode(code);
    }, true);
}
$('#sales_new_item_name').scannerDetection({
    timeBeforeScanTest: 200, // wait for the next character for upto 200ms
    avgTimeByChar: 40, // it's not a barcode if a character takes longer than 100ms
    preventDefault: true,
    endChar: [13],
    onComplete: function (barcode, qty, terminated) {
        PosnicPro.sales._searchScanPending = false;
        if (PosnicPro.sales.seller) {
            var search = $('#sales_new_item_name');
            var combined = String(search.val() || '') + barcode;
            // A busy till can split the prefix or UUID across detection windows.
            // Only a complete generated badge can resolve without an Enter suffix.
            if (/^PNSELL1-/i.test(combined) || 'PNSELL1-'.indexOf(combined.toUpperCase()) === 0) {
                if (!terminated && combined.length < 44) {
                    search.val(combined);
                    return;
                }
                barcode = combined;
                search.val('');
            }
        }
        validScan = true;
        var field = $('#sales_new_item_name');
        var prefix = field.val();
        var word = !terminated && /^[\p{L}\p{M} ]+$/u.test(barcode);
        PosnicPro.sales.addByBarcode(barcode, word ? function () {
            if (!field.is(':focus') || field.val() !== prefix || PosnicPro.sales._searchScanPending) return;
            field.val(prefix + barcode).trigger('input');
        } : undefined);
    },
    onError: function (string, terminated) {
        PosnicPro.sales._searchScanPending = false;
        // Slow keystrokes can miss the scanner timing threshold even on explicit Enter.
        var search = $('#sales_new_item_name');
        var value = search.val() + string;
        if (terminated && (/^\d{7,}$/.test(value) || (PosnicPro.sales.seller && /^PNSELL1-/i.test(value)))) {
            search.val('');
            PosnicPro.sales.addByBarcode(value);
            return;
        }
        search.val(value).trigger('input');
    }
});

/*
 * Camera scan (Loyverse study L3): the browser's BarcodeDetector where it
 * exists (Chromium on Android/desktop - exactly the cheap devices busy
 * shops carry). The button only shows when the capability is real; codes
 * land in the SAME addByBarcode path as the hardware wedge.
 */
PosnicPro.sales.cameraScan = {
    _stream: null,
    _timer: null,
    open: function () {
        if (!('BarcodeDetector' in window)) {
            PosnicPro.alert('warning', PosnicPro.i18n.t('lang_camera_scanning_needs_chrome_or_edge_on_th', 'Camera scanning needs Chrome or Edge on this device'));
            return;
        }
        if (!$('#camera_scan_modal').length) {
            $('body').append(
                '<div class="modal fade" id="camera_scan_modal" tabindex="-1" role="dialog" aria-hidden="true">' +
                '<div class="modal-dialog modal-dialog-centered" role="document"><div class="modal-content">' +
                '<div class="modal-header"><h5 class="modal-title"><i class="feather icon-camera mr-2"></i>Scan an item</h5>' +
                '<button type="button" class="close" data-dismiss="modal" aria-label="Close" data-t-aria-label="lang_close_title"><span aria-hidden="true">&times;</span></button></div>' +
                '<div class="modal-body p-2 text-center">' +
                '<video id="camera_scan_video" autoplay playsinline muted style="width:100%;border-radius:6px;background:#000;min-height:240px;"></video>' +
                '<small class="text-muted d-block mt-1"><lang class="lang_point_the_camera_at_a_barcode">Point the camera at a barcode</lang></small>' +
                '</div></div></div></div>');
            $('#camera_scan_modal').on('hidden.bs.modal', PosnicPro.sales.cameraScan.stop);
        }
        var self = PosnicPro.sales.cameraScan;
        navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function (stream) {
            self._stream = stream;
            var video = document.getElementById('camera_scan_video');
            $('#camera_scan_modal').modal('show');
            video.srcObject = stream;
            var detector = new window.BarcodeDetector();
            self._timer = setInterval(function () {
                if (!video.videoWidth) { return; }
                detector.detect(video).then(function (codes) {
                    if (codes && codes.length && codes[0].rawValue) {
                        var code = codes[0].rawValue;
                        $('#camera_scan_modal').modal('hide');
                        PosnicPro.sales.addByBarcode(code);
                    }
                }).catch(function () { /* keep looking */ });
            }, 350);
        }).catch(function () {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_could_not_open_the_camera_check_permission', 'Could not open the camera - check permission'));
        });
    },
    stop: function () {
        var self = PosnicPro.sales.cameraScan;
        if (self._timer) { clearInterval(self._timer); self._timer = null; }
        if (self._stream) {
            self._stream.getTracks().forEach(function (t) { t.stop(); });
            self._stream = null;
        }
    }
};
$(document).ready(function () {
    if ('BarcodeDetector' in window && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        $('#camera_scan_btn').show();
    }
    // Quick Sale is a feature, default ON - the pad follows the switch
    // live: re-checked on every navigation (the settings save rewrites the
    // local blob) and on cross-tab storage writes, so no refresh needed.
    PosnicPro.sales.applyQuickSaleGate();
    $(window).on('hashchange storage', PosnicPro.sales.applyQuickSaleGate);
});
PosnicPro.sales.defaultDenominations = function () {
    return PosnicPro.currencyDenominations(PosnicPro.local.get('currencySign'));
};
/* A sale carries a register session only while the Cash Register feature
   is ON - with it off, a register id left in localStorage from before the
   switch must not lock anyone out of tendering. */
PosnicPro.sales.saleRegisterId = function () {
    try {
        var gs = JSON.parse(PosnicPro.local.get('general_settings') || '{}');
        if (gs.cash_register_enable === false) { return ''; }
    } catch (e) { /* feature defaults on */ }
    return PosnicPro.local.get('cash_register_id') || '';
};
PosnicPro.sales.applyQuickSaleGate = function () {
    var on = true;
    try {
        var gs = JSON.parse(PosnicPro.local.get('general_settings') || '{}');
        on = gs.quick_sale_enable !== false;
    } catch (e) { /* default on */ }
    // Per-user grant (owner ask): deny only when the checkbox was
    // explicitly unticked - old permission sets lack the key entirely.
    var pos = PosnicPro.userACL && PosnicPro.userACL.pos;
    if (pos && typeof pos === 'object' && pos.quick_sale === false) { on = false; }
    $('#quick_sale_btn').toggle(on);
};

/* Q2: mint (or fetch) the sale's permanent invoice link and copy it. */
$(document).on('click', '.sale-invoice-link', function () {
    PosnicPro.sales.invoiceLink($(this).data('sale-id'));
});

/* Tip quick-picks (owner feedback): focus the tip box, tap an amount. */
$(document).on('focus', '#sale_tip_input', function () {
    var $chips = $('.tip-chips');
    if (!$chips.children().length) {
        $chips.html([10, 20, 50, 100].map(function (v) {
            return '<button type="button" class="btn btn-sm btn-outline-secondary tip-chip" data-v="' + v + '" style="padding:0 8px; margin-right:3px;">' + v + '</button>';
        }).join(''));
    }
    $chips.show();
});
$(document).on('blur', '#sale_tip_input', function () {
    setTimeout(function () { $('.tip-chips').hide(); }, 250);
});
$(document).on('mousedown', '.tip-chip', function (e) {
    e.preventDefault();
    $('#sale_tip_input').val($(this).data('v'));
});

/* Recent items under the sale search: rendered from the same LRU, picked
   straight into the cart. */
PosnicPro.sales.renderRecentItems = function () {
    var list = PosnicPro.sales._recentGet('recent_items');
    if (!list.length && PosnicPro.sales._itemSeed) { list = PosnicPro.sales._itemSeed; }
    if (!list.length) {
        PosnicPro.sales.seedRecentItems(function (seed) {
            if (seed.length) { PosnicPro.sales.renderRecentItems(); }
        });
    }
    var box = $('#sales_recent_items');
    if (!list.length) { box.hide(); return; }
    if (!box.length) {
        box = $('<div id="sales_recent_items" class="autocomplete-suggestions" style="position:absolute; z-index:1050; display:none; max-height:280px; overflow-y:auto;"></div>').appendTo('body');
        $(document).on('mousedown', '.recent-item-row', function (e) {
            e.preventDefault();
            var l = PosnicPro.sales._recentGet('recent_items');
            var it = l[$(this).data('i')];
            $('#sales_recent_items').hide();
            if (it) { PosnicPro.sales.itemsMenu.addToLineItemsList(it.id, true); }
        });
    }
    var input = $('#sales_new_item_name');
    var off = input.offset();
    var currency = PosnicPro.local.get('currencySign');
    box.html(list.map(function (it, i) {
        var img = (it.image && it.image !== 'item.svg') ? it.image : 'static/images/default/item.svg';
        return '<div class="autocomplete-suggestion recent-item-row" data-i="' + i + '" style="cursor:pointer;">' +
            '<img loading="lazy" decoding="async" src="' + img + '" height="40" width="40" style="border-radius: 25%;" /> ' +
            '<div class="suggestion-name">' + $('<span>').text(it.name).html() + '</div>' +
            '<span><span class="suggestion-price pull-right">' + currency + '&nbsp;' + (Number(it.price) || 0).toFixed(2) + '</span></span></div>';
    }).join(''))
        .css({ top: off.top + input.outerHeight(), left: off.left, width: input.outerWidth() })
        .show();
};
$(document).on('click', '#sales_new_item_name', function () {
    if (($(this).val() || '').trim() === '') { PosnicPro.sales.renderRecentItems(); }
});
/* A fresh till has no pick history - seed the recents once from the
   ordinary item list (one small indexed fetch, cached for the session). */
PosnicPro.sales._itemSeed = null;
PosnicPro.sales.seedRecentItems = function (done) {
    if (PosnicPro.sales._itemSeed) { done(PosnicPro.sales._itemSeed); return; }
    PosnicPro.get({ url: 'items/getOnlineItemsAjaxList', data: 'query=&type=normal' }, function (r) {
        var rows = (r && r.suggestions) || [];
        PosnicPro.sales._itemSeed = rows.map(function (d) {
            return { id: d.item_id, name: d.item_name, price: d.selling_price, image: d.image };
        }).filter(function (x) { return x.id && x.name; });
        done(PosnicPro.sales._itemSeed);
    }, function () { done([]); });
};
$(document).on('input blur', '#sales_new_item_name', function () {
    var self = this;
    setTimeout(function () {
        if (($(self).val() || '').trim() !== '' || !$(self).is(':focus')) { $('#sales_recent_items').hide(); }
    }, 200);
});

// Quick sale has its own draft, never the active basket's DOM, approvals or request ID.
PosnicPro.sales.quickSale = (function () {
    const sales = PosnicPro.sales;
    const t = (key, fallback) => PosnicPro.i18n.t(key, fallback);
    const scope = () => JSON.stringify([API_URL, PosnicPro.local.get('userid'), PosnicPro.local.get('branch_id_set')]);
    function occupied() {
        return window.location.hash !== '#/sales/new' || sales.SaleAction !== 'add' ||
            sales.paymentOnlyMode || sales.saleProcess === 'KOT' || sales._sourceQuoteId ||
            (typeof billingWindowId !== 'undefined' && billingWindowId) || sales.EditRecentSaleParams?.outlet_id ||
            sales.addSalesLineTable.length || $('#sales_new_items_tbody tr:not(.sales_new_tablerow_content_area)').length ||
            $('#infobar-settings-sidebar-tender-details').hasClass('sidebarview') ||
            PosnicPro.businessApproval?.hasPending() || PosnicPro.askposnic?.checkout;
    }
    function parseAmount(raw, digits) {
        const text = raw.trim().replace(',', '.');
        if (!/^(?:\d+\.?\d*|\.\d+)$/.test(text) || (text.split('.')[1] || '').length > digits) return null;
        const value = Number(text);
        return value > 0 && value <= 1000000 ? value : null;
    }
    // A failed print can only repeat the receipt lookup, never the payment.
    function receipt(sale, payload) {
        const modal = $('#quick_sale_modal');
        const id = sale.sales_id;
        const owner = scope();
        const payment = payload.payment_mode;
        const money = { currencyCode: payload.quick_sale.currency, currencyDigits: payload.quick_sale.digits };
        const total = window.CaptainMoney?.format(payload.sales_total, money) || payload.sales_total.toFixed(money.currencyDigits);
        const label = [sale.sale_number || id, total, payment].join(' · ');
        const status = modal.find('#quick_sale_added').empty();
        const button = $('<button type="button" class="btn btn-link btn-sm">').text(t('lang_reprint_receipt', 'Reprint receipt'));
        status.append($('<strong>').text(label), button);
        async function print() {
            if (scope() !== owner || button.prop('disabled')) return;
            button.prop('disabled', true);
            try {
                await sales.view.printSale(id, 'sale', false, null, {
                    preserveWorkspace: true, propagateFailure: true,
                    beforeDispatch: function () { if (scope() !== owner) throw new Error(); }
                });
            } catch (_) {
                if (scope() !== owner) return;
                const message = t('lang_print_failed', 'Print failed') + ' · ' + label;
                if (button[0].isConnected) status.find('strong').text(message);
                else PosnicPro.alert('warning', message);
            } finally { button.prop('disabled', false); }
        }
        button.on('click', print);
        if (!sale.duplicate && sales.parkedMenu.printEnabled(sale.print)) print();
    }
    function open() {
        if ($('#quick_sale_modal').length || sales.submissionInProgress ||
            PosnicPro.userACL?.sales?.write === false || PosnicPro.userACL?.pos?.quick_sale === false) return;
        const owner = scope();
        const modal = $(
            '<div class="modal" id="quick_sale_modal" tabindex="-1" role="dialog" aria-labelledby="quick_sale_title">' +
            '<div class="modal-dialog modal-dialog-centered"><div class="modal-content">' +
            '<div class="modal-header align-items-center"><div><h5 id="quick_sale_title" class="modal-title"></h5>' +
            '<small id="quick_sale_branch" class="text-white"></small></div>' +
            '<button type="button" class="close" data-dismiss="modal"><span aria-hidden="true">&times;</span></button></div>' +
            '<div class="modal-body"><label for="quick_sale_amount"></label>' +
            '<div class="input-group mb-3"><div class="input-group-prepend"><span class="input-group-text" id="quick_sale_currency"></span></div>' +
            '<input type="text" inputmode="decimal" dir="ltr" class="form-control font-weight-bold" id="quick_sale_amount" autocomplete="off" style="font-size:2.5rem;height:4.5rem"></div>' +
            '<label for="quick_sale_note"></label><input type="text" class="form-control form-control-lg mb-3" id="quick_sale_note" maxlength="100" autocomplete="off">' +
            '<div id="quick_sale_tender"><label for="quick_sale_method_choice"></label><select class="form-control" id="quick_sale_method_choice"></select>' +
            '<small id="quick_sale_hint" class="d-block text-muted mt-2"></small></div>' +
            '<div role="alert" class="text-danger mt-2" id="quick_sale_error"></div>' +
            '<button type="button" class="btn btn-primary btn-lg btn-block mt-3" id="quick_sale_record"></button>' +
            '<button type="button" class="btn btn-link btn-block" id="quick_sale_add"></button>' +
            '<div id="quick_sale_added" role="status" class="text-center"></div></div></div></div></div>'
        ).appendTo('body');
        const amount = modal.find('#quick_sale_amount');
        const note = modal.find('#quick_sale_note');
        const method = modal.find('#quick_sale_method_choice');
        const record = modal.find('#quick_sale_record');
        const add = modal.find('#quick_sale_add');
        const error = modal.find('#quick_sale_error');
        const tender = modal.find('#quick_sale_tender');
        let config, busy = false, waiting = false, unresolved = false, mixed = occupied();
        const current = () => owner === scope() && modal[0].isConnected;
        const focus = () => { if (current() && modal.is(':visible') && !otherDialog()) amount.trigger('focus'); };
        const otherDialog = () => $('.modal.show:visible,dialog[open],#posnic-lock.is-open,.swal-overlay--show-modal').not(modal).length > 0;
        const prompt = t('lang_review_pending_submissions', 'These orders may already be saved. Retry checks the original request without creating another order.');
        const failed = t('lang_captain_payment_settings_failed', 'Could not load payment settings. Please retry.');
        modal.find('#quick_sale_title').text(t('lang_quick_sale', 'Quick sale'));
        modal.find('.close').attr('aria-label', t('lang_close', 'Close'));
        modal.find('[for=quick_sale_amount]').text(t('lang_amount', 'Amount'));
        modal.find('[for=quick_sale_note]').text(t('lang_item_details', 'Item details') + ' ' + t('lang_optional', '(optional)'));
        modal.find('[for=quick_sale_method_choice]').text(t('lang_payment_method', 'Payment method'));
        modal.find('#quick_sale_hint').text(t('lang_captain_confirm_received', 'Confirm only after receiving the money. This does not charge a card or bank account.'));
        record.text(t('lang_record_sale', 'Record sale')).toggle(!mixed);
        tender.toggle(!mixed);
        add.text(t('lang_add_to_sale', 'Add to sale')).toggleClass('btn-primary btn-lg', !!mixed).toggleClass('btn-link', !mixed);
        function lock(value) {
            busy = value;
            record.add(add).prop('disabled', value);
            amount.add(note).prop('readonly', value);
            method.prop('disabled', value || !config?.methods.length);
            modal.attr('aria-busy', String(value));
        }
        function reset() {
            lock(false);
            error.empty();
            amount.add(note).val('');
            method.val(config.methods.includes(config.method) ? config.method : '').trigger('change.select2');
            focus();
        }
        function pending() {
            return sales.submissionJournal().pending(true).find(entry => entry.payload.quick_sale);
        }
        function uncertain() {
            unresolved = true;
            lock(false);
            error.text(prompt);
            record.add(add).prop('disabled', true);
            $('<button type="button" class="btn btn-link">').text(t('lang_pending_submissions', 'Pending submissions'))
                .on('click', function () { modal.modal('hide'); PosnicPro.orderRecovery.show(); }).appendTo(error);
        }
        function submit(toCart) {
            if (!current() || busy || unresolved || sales.submissionInProgress || otherDialog()) return;
            if (!config) { waiting = toCart ? 'add' : 'pay'; return; }
            if (!config.enabled || String(PosnicPro.local.get('branch_id_set')) !== config.branch) return error.text(failed);
            const total = parseAmount(amount.val(), config.money.currencyDigits);
            if (!total) { error.text(t('lang_enter_a_valid_amount', 'Enter a valid amount.')); focus(); return; }
            const name = note.val().trim() || config.name || t('lang_custom_amount', 'Custom amount');
            const payment = method.val();
            error.empty();
            if (toCart) {
                lock(true);
                addLine(total, name, config.tax, function (message) {
                    if (!current()) return;
                    lock(false);
                    if (message) { error.text(message); focus(); return; }
                    mixed = true;
                    record.add(tender).hide();
                    add.removeClass('btn-link').addClass('btn-primary btn-lg');
                    modal.find('#quick_sale_added').text(name + ' · ' + total.toFixed(config.money.currencyDigits));
                    reset();
                }, current);
                return;
            }
            if (mixed || occupied()) return error.text(t('lang_ask_finish_cart', 'Finish or hold the current sale before starting this basket.'));
            if (!config.methods.includes(payment)) return error.text(t('lang_select_payment_methods', 'Select payment methods'));
            if (sales.seller && !sales.seller.valid()) return error.text(t('lang_choose_a_valid_salesperson_before_payment', 'Choose a valid salesperson before payment.'));
            let journal, entry;
            try {
                if (pending()) return uncertain();
                journal = sales.submissionJournal();
                const payload = {
                    idempotencyKey: sales.newOrderRequestId(),
                    quick_sale: { branch: config.branch, currency: config.money.currencyCode, digits: config.money.currencyDigits,
                        tax: config.tax.id, name: config.name, method: config.method },
                    items: [{ item_id: config.id, item_status: 'instant', item_name: name, item_unit: 'qty', item_quantity: 1,
                        item_price_total: total, sale_inline_item_price: total, tax: config.tax.value, tax_type: 'inclusive' }],
                    sale_process: 'Add', date: new Date().toISOString(),
                    salesperson_code: sales.seller?.value(), register_id: sales.saleRegisterId(),
                    customer_name: t('lang_walk_in_customer', 'Walk-in customer'),
                    sales_total: total, payment_mode: payment, multi_payment: { [payment]: total },
                    cash_received: payment === 'Cash' ? total : undefined
                };
                entry = journal.save(payload, { currency: config.money.currencyCode, digits: config.money.currencyDigits });
                if (entry.state !== 'pending') return uncertain();
            } catch (failure) { error.text(failure.message); return; }
            lock(true);
            sales.submissionInProgress = true;
            PosnicPro.orderRecovery?.refresh();
            let settled = false;
            function finish(response) {
                if (settled) return;
                settled = true;
                sales.submissionInProgress = false;
                const saved = response?.type === 'success' && response.data?.sales_id;
                let rejected = false;
                try {
                    if (saved) journal.confirm(entry, response);
                    else rejected = journal.reject(entry, response);
                } catch (_) { /* The journal retains the original request for review. */ }
                PosnicPro.orderRecovery?.refresh();
                if (!current()) return;
                if (saved) {
                    reset();
                    sales.openPaidDrawer(response.data);
                    receipt(response.data, entry.payload);
                } else if (rejected) {
                    lock(false);
                    error.text(PosnicPro.i18n.say(response.message));
                    focus();
                } else uncertain();
            }
            try {
                PosnicPro.post({ url: 'sales', data: JSON.stringify(entry.payload), timeout: 30000 },
                    finish, xhr => finish(xhr?.responseJSON));
            } catch (_) { finish(); }
        }
        amount.add(note).on('input', function () { waiting = false; });
        record.on('click', () => submit(false));
        add.on('click', () => submit(true));
        modal[0].addEventListener('keydown', function (event) {
            const key = event.key;
            const target = event.target;
            if (modal.find('.select2-container--open').length || otherDialog()) return;
            // Some keyboards report navigation keys for the keypad when Num Lock is off.
            // Leave native text entry (including locale decimal separators) alone.
            if (target === amount[0] && !busy && !event.isComposing && !event.altKey && !event.ctrlKey &&
                !event.metaKey && !event.shiftKey && /^Numpad(?:[0-9]|Decimal)$/.test(event.code) &&
                !/^[0-9.,]$/.test(key)) {
                event.preventDefault();
                event.stopImmediatePropagation();
                target.setRangeText(event.code === 'NumpadDecimal' ? '.' : event.code.slice(-1),
                    target.selectionStart, target.selectionEnd, 'end');
                amount.trigger('input');
                return;
            }
            const choice = target.closest('.select2-selection') || target === method[0];
            if (choice && config && ['ArrowDown', 'ArrowUp'].includes(key) && !event.altKey) {
                event.preventDefault();
                event.stopImmediatePropagation();
                if (!busy && config.methods.length) {
                    const next = config.methods.indexOf(method.val()) + (key === 'ArrowDown' ? 1 : -1);
                    method.val(config.methods[Math.max(0, Math.min(config.methods.length - 1, next))]).trigger('change');
                }
            }
            if (key !== 'Enter') return;
            const field = choice || target === amount[0] || target === note[0];
            const ignore = event.isComposing || event.keyCode === 229 || event.repeat || event.altKey ||
                event.ctrlKey || event.shiftKey || event.metaKey;
            if (field || ignore) {
                event.preventDefault();
                event.stopImmediatePropagation();
                if (!ignore) submit(!!mixed);
            }
        }, true);
        modal.on('keydown keypress keyup', function (e) { e.stopPropagation(); })
            .on('hide.bs.modal', function (e) { if (busy) e.preventDefault(); })
            .on('hidden.bs.modal', function () {
                if (method.data('select2')) method.select2('destroy');
                modal.remove();
                if (scope() === owner) $('#quick_sale_btn:visible').trigger('focus');
            }).on('shown.bs.modal', focus).modal('show');
        PosnicPro.get('setting/getPaymentAll?quick_sale=1', function (response) {
            if (!current()) return;
            if (response.type !== 'success' || !response.data?.enabled) { error.text(failed); return; }
            config = response.data;
            modal.find('#quick_sale_branch').text(config.branchName);
            modal.find('#quick_sale_currency').text(config.money.currencyCode || config.money.currencySymbol);
            amount.attr('placeholder', (0).toFixed(config.money.currencyDigits));
            note.attr('placeholder', config.name || t('lang_custom_amount', 'Custom amount'));
            PosnicPro.quickSaleMethods(method, config, tender);
            try { if (pending()) return uncertain(); } catch (failure) { error.text(failure.message); return; }
            if (waiting) submit(waiting === 'add');
        }, function () { if (current()) error.text(failed); });
    }
    function addLine(amount, note, tax, done, current) {
        PosnicPro.post({
            url: 'items/instanceItemInsert',
            data: JSON.stringify({
                items_name: note,
                items_quantity: 1,
                items_mrp_price: amount,
                items_selling_price: amount,
                items_company_price: 0,
                items_discount_amount: 0,
                items_discount_percentage: 0,
                items_tax_id: tax.id,
                items_tax_name: tax.name,
                items_tax: tax.value,
                items_tax_type: 'inclusive',
                items_sku: '',
                items_category_id: '',
                items_category_name: '',
                items_unit: 'qty'
            })
        }, function (response) {
            if (!current()) return;
            if (response.type !== 'success') {
                done(response.message);
                return;
            }
            var data = response.data;
            PosnicPro.sales.addSalesLineItems({
                item_id: data.id,
                item_name: data.name,
                selling_price: data.selling_price,
                barcode_id: data.barcode_id,
                item_quantity: data.available_quantity,
                discount_amount: data.discount_amount,
                discount_percentage: data.discount_percentage,
                tax: data.tax,
                company_price: data.company_price,
                category_id: data.category_id,
                category_name: data.category_name,
                tax_type: data.tax_type,
                sales_type: 'instant',
                instant_status: 'ok',
                unit: data.unit
            });
            done();
        }, function (xhr) {
            done(xhr?.responseJSON?.message || t('lang_submission_save_failed', 'Could not save the order.'));
        });
    }
    return { open, parseAmount, receipt };
})();
/*
 * Discounts are a POS power (owner ask): the discount_apply permission
 * gates the sale-screen discount editor; a cashier without it gets the
 * manager PIN prompt, the same rail as price edits and refunds. The
 * capture-phase listener beats the x-editable's own direct binding.
 */
document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('#extraDisc, #percentIcon, #rupeeIcon, #click_discount_description');
    if (!t) { return; }
    if (PosnicPro.sales.SaleAction === 'add' && PosnicPro.sales.saleProcess !== 'KOT') return;
    if (PosnicPro._discountApproved) { PosnicPro._discountApproved = false; return; }
    if (PosnicPro.posCan && !PosnicPro.posCan('discount_apply')) {
        e.preventDefault();
        e.stopPropagation();
        var open = function () { PosnicPro._discountApproved = true; t.click(); };
        var local = function () { PosnicPro.requireManagerApproval('discount_apply',
            { prompt: "Applying a discount needs a manager's approval." }, open); };
        if (PosnicPro.businessApproval) PosnicPro.businessApproval.editOrLocal(open, local);
        else local();
    }
}, true);

/* One shape vocabulary for every tile renderer. */
PosnicPro.tileShapeCss = function (shape, baseRadius) {
    var CLIPS = {
        triangle: 'polygon(50% 0,100% 100%,0 100%)',
        pentagon: 'polygon(50% 0,100% 38%,82% 100%,18% 100%,0 38%)',
        hexagon: 'polygon(25% 0,75% 0,100% 50%,75% 100%,25% 100%,0 50%)',
        star: 'polygon(50% 0%,61% 35%,98% 35%,68% 57%,79% 91%,50% 70%,21% 91%,32% 57%,2% 35%,39% 35%)',
        octagon: 'polygon(30% 0,70% 0,100% 30%,100% 70%,70% 100%,30% 100%,0 70%,0 30%)',
        diamond: 'polygon(50% 0,100% 50%,50% 100%,0 50%)'
    };
    if (shape === 'circle') { return 'border-radius:50%;'; }
    if (shape === 'rounded') { return 'border-radius:22%;'; }
    if (CLIPS[shape]) { return 'clip-path:' + CLIPS[shape] + ';'; }
    return 'border-radius:' + (baseRadius || '6px') + ';';
};
/* New imageless items dress themselves: a stable colour and shape from
   the name, changeable any time (owner ask - never a bare placeholder). */
PosnicPro.autoTile = function (name) {
    var h = 0;
    var str = String(name || '');
    for (var i = 0; i < str.length; i++) { h = (h * 31 + str.charCodeAt(i)) >>> 0; }
    var COLORS = ['#e74c3c', '#e91e63', '#f39c12', '#a4c400', '#27ae60', '#2d9cdb', '#8e44ad', '#16a085', '#d35400'];
    // Auto-dress keeps to the calm four; the renderers still draw
    // every shape ever saved.
    var SHAPES = ['square', 'rounded', 'circle', 'diamond'];
    return { color: COLORS[h % COLORS.length], shape: SHAPES[(h >> 4) % SHAPES.length] };
};
/* Category tile inheritance (CATEGORY_TILE_INHERITANCE_DESIGN.md):
   one render-time rule everywhere - photo beats the item's own tile,
   which beats the category's, which beats the name-hash dressing. */
PosnicPro.sales._catTiles = {};
PosnicPro.sales.loadCatTiles = function () {
    // Decorative category metadata requires category read access. Wait for
    // the dashboard permissions response, and discard stale branch results.
    var cache = PosnicPro.sales._catTiles = {};
    var branch = PosnicPro.local.get('branch_id_set');
    if (!branch || (!PosnicPro.authority.moduleAdmin(PosnicPro.local.get('usertype')) &&
        !PosnicPro.checkAccess('category', 'read'))) return;
    PosnicPro.get({
        url: 'categories',
        data: { page: 1, limit: 200, branch_id: branch }
    }, function (r) {
        if (cache !== PosnicPro.sales._catTiles || branch !== PosnicPro.local.get('branch_id_set')) return;
        var rows = (r && r.data && (r.data.list || r.data)) || [];
        if (!rows.forEach) { rows = []; }
        var map = {};
        rows.forEach(function (c) {
            var id = String(c._id || c.id || '');
            if (id && (c.tile_color || c.tile_shape)) {
                map[id] = { color: c.tile_color || '', shape: c.tile_shape || '' };
            }
        });
        PosnicPro.sales._catTiles = map;
    }, function () { /* no map, no inheritance - never an error */ });
};
PosnicPro.resolveTile = function (d) {
    var color = d.tile_color || '';
    var shape = d.tile_shape || '';
    if (!color) {
        var cat = PosnicPro.sales._catTiles[String(d.category_id || '')];
        if (cat) { color = cat.color || ''; shape = shape || cat.shape || ''; }
    }
    if (!color && PosnicPro.autoTile) {
        var auto = PosnicPro.autoTile(d.item_name || d.name || '');
        color = auto.color; shape = shape || auto.shape;
    }
    return { color: color, shape: shape };
};
/* One suggestion row for every item typeahead (sale + purchase): thumb,
   name + meta (SKU / category), price + live stock badge. */
PosnicPro.sugRow = function (d, nameHtml, o) {
    o = o || {};
    var esc = function (v) { return $('<i>').text(v == null ? '' : v).html(); };
    var thumb;
    if (d.image && d.image !== 'item.svg') {
        thumb = '<img class="sug-thumb" src="' + esc(d.image) + '" loading="lazy" alt="">';
    } else {
        var rt = PosnicPro.resolveTile(d);
        var shapeCss = rt.shape ? PosnicPro.tileShapeCss(rt.shape, '10px') : '';
        thumb = '<span class="sug-tile" style="' + shapeCss + 'background:' + esc(rt.color || '#8a94a6') + '">'
            + esc(d.plu_code || (d.item_name || '?').charAt(0).toUpperCase()) + '</span>';
    }
    var fields = o.sales && Array.isArray(d.sales_search_display_fields) ? d.sales_search_display_fields : null;
    var show = function (field) { return !fields || fields.indexOf(field) >= 0; };
    var meta = [];
    if (fields) {
        [['sku', 'SKU', d.itemid || d.item_code], ['barcode', 'Barcode', d.barcode_id],
         ['supplier', 'Supplier', d.supplier_name], ['category', 'Category', d.category_name]].forEach(function (entry) {
            if (show(entry[0]) && entry[2]) meta.push(esc(entry[1] + ': ' + entry[2]));
        });
    }
    if (!fields && (d.itemid || d.item_code)) { meta.push(esc(d.itemid || d.item_code)); }
    if (!fields && d.plu_code) { meta.push('#' + esc(d.plu_code)); }
    if (!fields && d.short_code) { meta.push(esc(d.short_code)); }
    if (!fields && d.barcode_id && d.barcode_id !== d.itemid) { meta.push(esc(d.barcode_id)); }
    if (!fields && d.unit) { meta.push(esc(d.unit)); }
    if (!fields && d.category_name) { meta.push(esc(d.category_name)); }
    var locationHtml = '';
    if (o.sales && fields && show('location') && Array.isArray(d.stock_locations) && d.stock_locations.length) {
        locationHtml = '<div class="sug-meta sug-location" style="white-space:normal;overflow-wrap:anywhere">'
            + '<lang class="lang_stock_locations">Stock locations</lang>: '
            + esc(d.stock_locations.join(' · ')) + '</div>';
    }
    var stock;
    if (d.item_kind === 'service') {
        stock = '<span class="sug-stock na"><lang class="lang_service">Service</lang></span>';
    } else if (d.track_inventory === false) {
        stock = '<span class="sug-stock na"><lang class="lang_not_tracked">Not tracked</lang></span>';
    } else {
        var q = Number(d.available_quantity) || 0;
        var low = parseFloat(PosnicPro.local.get('notificationrange'));
        if (!isFinite(low) || low <= 0) { low = 5; }
        if (q <= 0) { stock = '<span class="sug-stock out"><lang class="lang_out_of_stock_2">Out of stock</lang></span>'; }
        else if (q <= low) { stock = '<span class="sug-stock low">' + q + ' left</span>'; }
        else { stock = '<span class="sug-stock in">In stock ' + q + '</span>'; }
    }
    var priceHtml = o.price != null
        ? '<div class="sug-price">' + o.currency + '&nbsp;' + Number(o.price).toFixed(o.digits ?? 2)
            + (o.was != null ? '<del>' + o.currency + '&nbsp;' + Number(o.was).toFixed(o.digits ?? 2) + '</del>' : '')
            + '</div>'
        : '';
    if (!show('image')) thumb = '';
    if (!show('price')) priceHtml = '';
    if (!show('stock')) stock = '';
    return '<div class="sug-row">' + thumb
        + '<div class="sug-main"><div class="sug-name">' + nameHtml + '</div>'
        + (meta.length ? '<div class="sug-meta">' + meta.join(' &middot; ') + '</div>' : '')
        + locationHtml + '</div><div class="sug-side">' + priceHtml + stock + '</div></div>';
};
PosnicPro.sugActionRow = function (icon, cls, title, meta) {
    return '<div class="sug-row sug-action ' + cls + '">'
        + '<span class="sug-tile"><i class="feather ' + icon + '"></i></span>'
        + '<div class="sug-main"><div class="sug-name">' + title + '</div>'
        + '<div class="sug-meta">' + meta + '</div></div></div>';
};
PosnicPro.sales.chooseSellingUnit = function (item, done) {
    var id = item.id || item.item_id;
    var rows = [{ unit: item.unit || 'qty', factor: 1, price: Number(item.selling_price) }].concat(item.selling_units || []);
    var selectedUnit = null;
    var escapeUnit = function (value) { return String(value).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    var buttons = [];
    rows.forEach(function (row, index) {
        var price = row.price == null ? Number(item.selling_price) * Number(row.factor) : Number(row.price);
        buttons.push('<button type="button" class="btn btn-outline-primary" data-selling-unit="' + index + '" style="min-height:64px;min-width:110px;flex:1 1 110px;white-space:normal"><strong>' + escapeUnit(row.unit) + '</strong><br><span>' + price.toFixed(2) + '</span></button>');
    });
    swal({ title: PosnicPro.i18n.t('lang_sell_by_which_unit', 'Sell by which unit?'),
        html: '<p>' + escapeUnit(item.item_name || item.name || '') + '</p><div id="selling-unit-buttons" style="display:flex;gap:12px;flex-wrap:wrap">' + buttons.join('') + '</div>',
        showCancelButton: true, showConfirmButton: false,
        onOpen: function () {
            var group = document.getElementById('selling-unit-buttons');
            if (!group) return;
            group.querySelectorAll('[data-selling-unit]').forEach(function (button) {
                button.addEventListener('click', function () {
                    if (selectedUnit !== null) return;
                    selectedUnit = button.getAttribute('data-selling-unit');
                    swal.clickConfirm();
                });
            });
            var first = group.querySelector('button');
            if (first) first.focus();
        },
        preConfirm: function () { return Promise.resolve(selectedUnit === null ? false : selectedUnit); }
    }).then(function (result) {
        if (!result || result.dismiss) return;
        var choice = rows[Number(typeof result === 'string' ? result : result.value)];
        if (!choice) return;
        var productId = item.product_id || item.item_id || item.id;
        var cart = PosnicPro.sales.SaleTableLineItems || {};
        var rowId = Object.keys(cart).find(function (key) {
            var row = cart[key];
            return String(row.product_id || row.item_id) === String(productId) && row.addSalesLineItemUnit === choice.unit;
        });
        if (!rowId) rowId = 'unit_' + crypto.randomUUID().replace(/-/g, '');
        var price = choice.price == null ? Number(item.selling_price) * Number(choice.factor) : Number(choice.price);
        done(Object.assign({}, item, { id: rowId, product_id: productId, line_id: rowId, unit: choice.unit, selling_price: Number(price.toFixed(2)), sale_inline_item_price: Number(price.toFixed(2)), discount_amount: Number((Number(item.discount_amount || 0) * Number(choice.factor)).toFixed(2)), available_quantity: Number(item.available_quantity || 0) / Number(choice.factor), unit_conversion: { unit: choice.unit, base_unit: item.unit || 'qty', factor: Number(choice.factor), whole_units: choice.whole_units === true }, _sellingUnitChosen: true, _wholeUnits: choice.whole_units === true }));
    });
};
// The same compact quantity popup serves tile and search selection.
PosnicPro.sales.weighEntry = async function (item, options) {
    options = options || {};
    var unit = String(item.unit || 'kg').trim().toLowerCase();
    var factor = ({ kg:1, kgs:1, kilogram:1, kilograms:1, g:1000, gm:1000, gram:1000, grams:1000, tonne:.001, tonnes:.001 })[unit];
    if (!factor) { PosnicPro.alert('warning', PosnicPro.i18n.t('lang_set_a_weight_unit_kg_g_or_tonnes_for_this', 'Set a weight unit (kg, g or tonnes) for this product.')); return null; }
    var settings = {}; try { settings = JSON.parse(PosnicPro.local.get('general_settings') || '{}'); } catch (_) {}
    var price = Number(item.selling_price) || 0, tax = settings.module_tax_enable === false ? 0 : Math.max(0, Number(item.tax) || 0);
    var base = item.tax_type === 'inclusive' && tax ? price / (1 + tax / 100) : price;
    var discount = Number(item.discount_amount) > 0 ? Number(item.discount_amount) : base * Math.max(0, Number(item.discount_percentage) || 0) / 100;
    var rate = Math.max(0, base - discount) * (1 + tax / 100);
    if (Number.isFinite(options.lineRate)) rate = options.lineRate;
    var currency = PosnicPro.local.get('currencySign') || '';
    var mode = options.mode === 'amount' ? 'amount' : 'weight', source = 'scale', active = true, busy = false, timer, reading = null, stamp = 0;
    var branch = PosnicPro.local.get('branch_id_set'), epoch = 0;
    var esc = function (v) { return $('<span>').text(v).html(); };
    function update() {
        $('#weigh_amount_wrap').prop('hidden', mode !== 'amount');
        $('[data-weigh-mode]').each(function () { $(this).toggleClass('btn-primary', this.dataset.weighMode === mode).toggleClass('btn-outline-primary', this.dataset.weighMode !== mode); });
        $('[data-weigh-source]').each(function () { $(this).toggleClass('btn-primary', this.dataset.weighSource === source).toggleClass('btn-outline-primary', this.dataset.weighSource !== source); });
        $('#weigh_quantity').prop('readOnly', source === 'scale');
        var amount = Number($('#weigh_amount').val()), weight = Number($('#weigh_quantity').val());
        $('#weigh_target').text(amount > 0 && rate > 0 ? 'Target ' + (amount / (rate * factor)).toFixed(3) + ' kg · ' + Math.round(amount / (rate * factor) * 1000) + ' g' : 'Enter a positive amount.');
        $('#weigh_total').text(weight > 0 && Number.isFinite(weight) ? currency + (weight * factor * rate).toFixed(2) : '—');
    }
    async function read() {
        if (!active || source !== 'scale' || busy) return;
        var token = epoch; busy = true;
        try {
            if (!window.WeightBridge || !window.WeightBridge.isAvailable()) throw new Error('Scale unavailable. Connect a scale or select Manual.');
            var value = await window.WeightBridge.getCurrentWeight({ stableOnly: true });
            if (!active || source !== 'scale' || token !== epoch) return;
            if (!Number.isFinite(value) || value <= 0 || value > 100000) throw new Error('Waiting for a stable positive weight.');
            reading = Number(value.toFixed(3)); stamp = Date.now();
            $('#weigh_quantity').val(reading.toFixed(3)); $('#weigh_status').text(PosnicPro.i18n.t('lang_stable_scale_weight', 'Stable scale weight')); update();
        } catch (e) {
            if (active && token === epoch && source === 'scale') { reading = null; stamp = 0; $('#weigh_quantity').val(''); $('#weigh_status').text(e.message || 'Waiting for scale. Select Manual to enter weight.'); update(); }
        } finally { busy = false; }
    }
    try {
        var result = await swal({ title: PosnicPro.i18n.t('lang_quantity', 'Quantity'), width: 480,
            html: '<div style="text-align:left"><div class="d-flex justify-content-between mb-3"><strong>' + esc(item.item_name || item.name || '') + '</strong><span>' + esc(currency) + rate.toFixed(2) + ' / ' + esc(unit) + '</span></div>' +
            '<div class="d-flex justify-content-between flex-wrap mb-3" style="gap:8px"><div><button type="button" class="btn btn-sm btn-primary" data-weigh-mode="weight"><lang class="lang_weight">Weight</lang></button> <button type="button" class="btn btn-sm btn-outline-primary" data-weigh-mode="amount"><lang class="lang_amount_title">Amount</lang></button></div><div><button type="button" class="btn btn-sm btn-primary" data-weigh-source="scale"><i class="feather icon-anchor"></i> Scale</button> <button type="button" class="btn btn-sm btn-outline-primary" data-weigh-source="manual"><lang class="lang_manual">Manual</lang></button></div></div>' +
            '<div id="weigh_amount_wrap" hidden><label for="weigh_amount">Requested amount (' + esc(currency) + ')</label><input class="form-control" id="weigh_amount" type="number" min="0.01" step="0.01"><p id="weigh_target" class="my-2"></p></div>' +
            '<label for="weigh_quantity"><lang class="lang_measured_weight_kg">Measured weight (kg)</lang></label><input class="form-control" style="font-size:24px" id="weigh_quantity" type="number" step="0.001" min="0.001" readonly><small id="weigh_status" role="status">Waiting for scale…</small>' +
            '<div class="d-flex justify-content-between mt-3"><span><lang class="lang_line_total">Line total</lang></span><strong id="weigh_total" style="font-size:22px">—</strong></div></div>',
            showCancelButton: true, confirmButtonText: options.confirmButtonText || 'Add to sale',
            onOpen: function () {
                $('[data-weigh-mode]').on('click', function () { mode = this.dataset.weighMode; update(); if (mode === 'amount') $('#weigh_amount').focus(); });
                $('[data-weigh-source]').on('click', function () { source = this.dataset.weighSource; epoch++; reading = null; stamp = 0; $('#weigh_quantity').val(''); $('#weigh_status').text(source === 'manual' ? 'Manually entered weight' : 'Waiting for scale…'); update(); if (source === 'manual') $('#weigh_quantity').focus(); else read(); });
                $('#weigh_quantity,#weigh_amount').on('input', update).on('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (!e.originalEvent || !e.originalEvent.repeat) swal.clickConfirm(); } });
                update(); read(); timer = setInterval(read, 800);
            },
            preConfirm: function () {
                var text = String($('#weigh_quantity').val()), weight = Number(text), amountText = String($('#weigh_amount').val()), amount = Number(amountText);
                if (!/^\d+(\.\d{1,3})?$/.test(text) || !Number.isFinite(weight) || weight <= 0 || weight > 100000) return Promise.reject('Enter a positive weight with up to three decimal places.');
                if (source === 'scale' && (!reading || Date.now() - stamp > 2500)) return Promise.reject('Wait for a fresh stable scale reading.');
                if (mode === 'amount' && (!/^\d+(\.\d{1,2})?$/.test(amountText) || amount <= 0 || amount > 1000000000 || !Number.isFinite(rate) || rate <= 0)) return Promise.reject('Enter a valid amount and use a product with a positive selling price.');
                var quantity = Number((weight * factor).toFixed(3));
                if (quantity <= 0 || quantity > 100000 || Math.abs(quantity - weight * factor) > 1e-7) return Promise.reject('Use kg or g so this weight can be billed accurately to three decimals.');
                return Promise.resolve({ quantity: quantity, total: Number((quantity * rate).toFixed(2)), amount: amount, mode: mode, weight: weight });
            },
            onClose: function () { active = false; clearInterval(timer); }
        });
        active = false; clearInterval(timer);
        if (!result || result.dismiss || branch !== PosnicPro.local.get('branch_id_set')) return null;
        result = result.value || result;
        if (result.mode === 'amount' && Math.round(result.total * 100) !== Math.round(result.amount * 100)) {
            var accepted = await swal({ title: PosnicPro.i18n.t('lang_confirm_actual_amount', 'Confirm actual amount'), text: result.weight.toFixed(3) + ' kg costs ' + currency + result.total.toFixed(2) + '. Requested ' + currency + result.amount.toFixed(2) + '.', showCancelButton: true, confirmButtonText: 'Add at ' + currency + result.total.toFixed(2) });
            if (!accepted || accepted.dismiss) return null;
        }
        return branch === PosnicPro.local.get('branch_id_set') ? result.quantity : null;
    } catch (_) { return null; }
    finally { active = false; clearInterval(timer); }
};

PosnicPro.sales.shouldAskQuantity = function () {
    try { return JSON.parse(PosnicPro.local.get('general_settings') || '{}').sales_ask_quantity === true; }
    catch (_) { return false; }
};

PosnicPro.sales.askSearchQuantity = function (item, id, stillCurrent) {
    if (stillCurrent && !stillCurrent()) return;
    if (id && !item._searchDetailsLoaded) {
        PosnicPro.sales.itemCache.get(id, function (details) {
            PosnicPro.sales.askSearchQuantity(Object.assign({}, details, { _searchDetailsLoaded: true }), id, stillCurrent);
        });
        return;
    }
    if (item.selling_units && item.selling_units.length && !item._sellingUnitChosen) {
        PosnicPro.sales.chooseSellingUnit(item, function (chosen) { PosnicPro.sales.askSearchQuantity(chosen, id, stillCurrent); }); return;
    }
    var weighed = PosnicPro.sales.isWeighedItem && PosnicPro.sales.isWeighedItem(item);
    if (weighed && PosnicPro.sales.SaleAction !== 'return') {
        item = PosnicPro.sales._applyPriceList(item);
        PosnicPro.sales.weighEntry(item).then(function (qty) {
            if (qty == null) return;
            var current = Number($('#touchsale_item_qty' + id).val()) || 0;
            if ([true, 'true'].includes(item.track_inventory) && ![true, 'true'].includes(item.negative_stock) && qty + current > Number(item.available_quantity || 0)) {
                PosnicPro.alert('error', PosnicPro.i18n.t('lang_measured_weight_exceeds_available_stock', 'Measured weight exceeds available stock.')); return;
            }
            PosnicPro.sales.addSalesLineItems(Object.assign({}, item, { item_quantity: qty, _quantityConfirmed: true }), stillCurrent);
            $('#sales_new_item_name').focus();
        });
        return;
    }

    var settings = {};
    try { settings = JSON.parse(PosnicPro.local.get('general_settings') || '{}'); } catch (_) { /* manual entry */ }
    var scaleOn = settings.hardware_weight_machine_enable === true || settings.hardware_weight_machine_enable === 'true';
    var readScale = weighed && scaleOn && window.WeightBridge && window.WeightBridge.isAvailable();
    var request = PosnicPro.sales._searchQuantityRequest = (PosnicPro.sales._searchQuantityRequest || 0) + 1;
    if (item._sellingUnitChosen) id = item.id;
    function add(details, qty) {
        var current = Number($('#touchsale_item_qty' + id).val()) || 0;
        if (PosnicPro.sales.SaleAction !== 'return' && (details.track_inventory === true || details.track_inventory === 'true') && details.negative_stock !== true && details.negative_stock !== 'true' && qty + current > Number(details.available_quantity || 0)) {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_some_items_are_out_of_stock', 'Some items are out of stock.'));
            $('#sales_new_item_name').focus(); return;
        }
        PosnicPro.sales.addSalesLineItems(Object.assign({}, details, { item_quantity: qty, _quantityConfirmed: true }));
        if (!$('.modal.show, .swal2-modal').filter(':visible').length) $('#sales_new_item_name').focus();
    }
    if (!weighed && PosnicPro.sales.SaleAction !== 'return' && settings.sales_ask_quantity !== true) {
        add(item, 1);
        return;
    }
    swal({
        title: PosnicPro.i18n.t('lang_quantity', 'Quantity'),
        text: item.item_name || item.name || '', input: 'text', inputValue: readScale ? '' : '1', animation: false,
        inputAttributes: { min: '0.001', max: '100000', step: 'any', inputmode: 'decimal' },
        showCancelButton: true,
        onOpen: function () {
            var input = document.querySelector('.swal2-input');
            if (!input) return;
            var edited = false;
            input.addEventListener('input', function () { edited = true; });
            $(input).off('keydown.salesQuantity').on('keydown.salesQuantity', function (event) {
                if (event.key !== 'Tab' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                if (!event.originalEvent || !event.originalEvent.repeat) swal.clickConfirm();
            });
            setTimeout(function () { if (input.isConnected) { input.focus(); input.select(); } }, 0);
            if (readScale) {
                window.WeightBridge.getCurrentWeight({ stableOnly: true }).then(function (weight) {
                    // A cancelled/replaced dialog or a manual edit owns its quantity.
                    if (request !== PosnicPro.sales._searchQuantityRequest || edited || !input.isConnected || document.querySelector('.swal2-input') !== input) return;
                    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight <= 0 || weight > 100000) return;
                    input.value = weight.toFixed(3);
                    swal.clickConfirm();
                }).catch(function () { /* Leave manual quantity entry available. */ });
            }
        },
        confirmButtonText: PosnicPro.i18n.t('lang_add_to_sale', 'Add to sale'),
        inputValidator: function (value) {
            return new Promise(function (resolve, reject) {
                if (Number.isFinite(Number(value)) && Number(value) > 0 && Number(value) <= 100000 && (!item._wholeUnits || Number.isInteger(Number(value)))) resolve();
                else reject(PosnicPro.i18n.t('lang_enter_a_valid_quantity', 'Enter a valid quantity.'));
            });
        }
    }).then(function (result) {
        if (request !== PosnicPro.sales._searchQuantityRequest) return;
        PosnicPro.sales._searchQuantityRequest++;
        if (!result || result.dismiss) { $('#sales_new_item_name').focus(); return; }
        var qty = Number(typeof result === 'string' || typeof result === 'number' ? result : result.value);
        if (!Number.isFinite(qty) || qty <= 0 || qty > 100000) return;
        if (item._sellingUnitChosen) id = item.id;
        add(item, qty);
    }).catch(function () { $('#sales_new_item_name').focus(); });
};

/* Owner: typing here must NEVER wait. One-time widget init (the old code
   re-created the whole autocomplete on every keydown AND keyup), requests
   use the loaded catalogue immediately, and late responses for stale queries are
   dropped. The lookup itself is async - the input never blocks on it. */
$(function () {
    var itemLookupSeq = 0;
    $('#sales_new_item_name').autocomplete({
        deferRequestBy: 0,
        lookup: function (query, done) {
            var seq = ++itemLookupSeq;
            // A scanner pause can expose a badge to autocomplete before Enter.
            // Invalidate old results, but never send seller codes to item search.
            if (PosnicPro.sales.seller && /^PNSELL1-/i.test(query.trim())) {
                done({ suggestions: [] });
                return;
            }
            var result = {};
            var suggestions = [];
            var params = {
                url: 'items/getOnlineItemsAjaxList',
                data: { query: query, type: 'normal', limit: 20 }
            };
            function receive(response) {
                response = response || { suggestions: [] };
                response.suggestions = response.suggestions || [];
                if (seq !== itemLookupSeq) { return; }
                if (response.suggestions.length > 0) {
                    $.map(response.suggestions, function (dataItem) {
                        let items_expiry_date = dataItem.items_expiry_date;
                        if (!PosnicBillingSearch.expired(items_expiry_date)) {
                            suggestions.push({ "value": PosnicPro.itemName ? PosnicPro.itemName(dataItem) : dataItem.item_name, "data": dataItem });
                        }
                    });
                } else {
                    var quickOn = true;
                    try {
                        var gsq = JSON.parse(PosnicPro.local.get('general_settings') || '{}');
                        quickOn = gsq.quick_sale_enable !== false;
                    } catch (e) { /* default on */ }
                    if (quickOn) { suggestions.push({ value: query + ' ', data: { __action: 'quick' } }); }
                    suggestions.push({ value: query + '  ', data: { __action: 'create' } });
                }
                // A repeated code needs an explicit choice, never a silent first-item match.
                $('#sales_new_item_name').autocomplete('setOptions', { autoSelectFirst: suggestions.length === 1 && !suggestions[0].data.__action });
                result["suggestions"] = suggestions;
                done(result);
            }
            PosnicPro.get(params, receive, function () {
                if (seq === itemLookupSeq) done({ suggestions: [] });
            });
        },
        onSelect: function (suggestion) {
            var act = suggestion.data && suggestion.data.__action;
            if (act) {
                var typed = (suggestion.value || '').trim();
                $('#sales_new_item_name').val('');
                if (act === 'quick') {
                    PosnicPro.sales.quickSale.open();
                    $('#quick_sale_note').val(typed);
                } else {
                    PosnicPro.quickitems.popup(typed, function (newId) {
                        if (newId) { PosnicPro.sales.itemsMenu.addToLineItemsList(newId); }
                    });
                }
                return;
            }
            if (suggestion.data !== -1) {
                $('#sales_new_item_name').val('');
                $('#sales_new_item_name').focus();
                (PosnicPro.sales.SaleAction === 'return') ? PosnicPro.sales.salesExchange = true : PosnicPro.sales.salesExchange = false;

                var itemData = suggestion.data || {};

                var selectedId = itemData.item_id || itemData.id || (itemData._id && itemData._id.$oid);
                PosnicPro.sales.askSearchQuantity(itemData, selectedId);

            }
        },
        autoSelectFirst: false,
        // Devbridge still selects on Tab. Suppress native focus traversal after a pick.
        tabDisabled: true,
        triggerSelectOnValidInput: false,
        formatResult: function (suggestion, currentValue) {
            var act = suggestion.data && suggestion.data.__action;
            if (act) {
                var typedName = $('<i>').text((suggestion.value || '').trim()).html();
                return act === 'quick'
                    ? PosnicPro.sugActionRow('icon-zap', 'quick',
                        'Sell &quot;' + typedName + '&quot; as a quick sale',
                        'Nothing saved - just enter the amount')
                    : PosnicPro.sugActionRow('icon-plus-circle', 'create',
                        'Create item &quot;' + typedName + '&quot;',
                        'Name and price now - details anytime later');
            }
            {
                var currency = PosnicPro.local.get('currencySign');
                var taxEnabled = true;
                try { taxEnabled = JSON.parse(PosnicPro.local.get('general_settings') || '{}').module_tax_enable !== false; } catch (e) {}
                var pricing = PosnicBillingSearch.price(suggestion.data, taxEnabled, PosnicPro.sales.currencyDigits);
                return PosnicPro.sugRow(suggestion.data,
                    $.Autocomplete.formatResult(suggestion, currentValue), {
                        sales: true, digits: PosnicPro.sales.currencyDigits, currency: currency, price: pricing.price, was: pricing.was
                    });
            }
        }
    });
});

$(document).ready(function () {
    $('#sales_new_item_name').focus();
    $('#sales_new_balance_amount').addClass('bg-white');
    PosnicPro.commonDate();
    // Add active class to the current button (highlight it)
    $('.button-list-categories').click(function () {
        $('.button-list-categories').removeClass('selectedTab');
        $(this).addClass('selectedTab');
    });
});

var substringMatcher = function (strs) {
    return function findMatches(q, cb) {
        var matches = [];
        
        // Escape special characters for regex
        var escapeRegex = function(string) {
            return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        };

        // Split query into words and filter out empty strings
        var tokens = q.trim().split(/\s+/).filter(function(token) {
            return token.length > 0;
        });

        if (tokens.length === 0) {
            cb([]);
            return;
        }

        // Create regex for each token
        var tokenRegexes = tokens.map(function(token) {
            return new RegExp(escapeRegex(token), 'i');
        });

        // Iterate through the pool of strings
        $.each(strs, function (i, str) {
            // Check if ALL tokens match the string
            var allMatch = tokenRegexes.every(function(regex) {
                return regex.test(str);
            });

            if (allMatch) {
                matches.push(str);
            }
        });

        cb(matches);
    };
};
/*
 * Recency lists (owner feedback): the pickers open with the last 10 picks
 * of THIS till, kept as a tiny localStorage LRU written at pick time - the
 * international "recents" pattern, zero server queries, zero aggregation.
 */
PosnicPro.sales._recentGet = function (key) {
    try { return JSON.parse(PosnicPro.local.get(key) || '[]'); } catch (e) { return []; }
};
PosnicPro.sales._recentPush = function (key, entry, idField) {
    if (!entry || !entry[idField]) { return; }
    var list = PosnicPro.sales._recentGet(key).filter(function (r) {
        return String(r[idField]) !== String(entry[idField]);
    });
    list.unshift(entry);
    PosnicPro.local.set(key, JSON.stringify(list.slice(0, 10)));
};
/* ONE customer-pick path: search results and recent rows both land here. */
// Read the same ledger totals used by Customer Details. Preserve their sign;
// never add this account balance to the current invoice or tender amount.
PosnicPro.sales.refreshCustomerAccount = function () {
    var id = String($('#sales_new_customer_id').val() || '');
    var request = PosnicPro.sales._accountRequest = (PosnicPro.sales._accountRequest || 0) + 1;
    var target = $('.sale-customer-account').empty().hide();
    var creditEnabled = function () {
        try { return JSON.parse(PosnicPro.local.get('general_settings') || '{}').module_credit_enable === true; }
        catch (e) { return false; }
    };
    if (!creditEnabled()) return;
    // The cached customer balance cannot authorize a new payment.
    var useWallet = $('#wallet_balance').prop({ checked: false, disabled: true });
    var field = $('#customer_current_balance').val(0);
    var value = $('.walletbalance').text('—');
    var branch = PosnicPro.local.get('branch_id_set');
    if (!/^[a-f0-9]{24}$/i.test(id)) return;
    var t = function (key, fallback) { return PosnicPro.i18n.t(key, fallback); };
    target.text(t('lang_loading', 'Loading…')).show();
    var current = function () { return creditEnabled() && branch === PosnicPro.local.get('branch_id_set') && request === PosnicPro.sales._accountRequest && String($('#sales_new_customer_id').val()) === id; };
    var failed = function (xhr) {
        if (!current()) return;
        var message = xhr?.responseJSON?.code === 'WALLET_HISTORY_MISMATCH'
            ? t('lang_wallet_mismatch', 'Wallet history differs between tills. Check the original till before trying again.')
            : t('lang_account_balance_unavailable', 'Previous account balance unavailable. Check customer details.');
        if (xhr?.responseJSON?.code === 'WALLET_UNIT_CONFLICT') {
            message = t('lang_currency_title', 'Currency') + ' · ' + t('lang_needs_review', 'Needs review') + '. ' + message;
        }
        target.text(message).show();
        if (xhr?.status === 403) return;
        target.append($('<button type="button" class="btn btn-sm btn-outline-primary mx-1">')
            .text(t('lang_retry', 'Retry')).on('click', function () {
                if (!current()) return;
                // Return focus before the temporary button disappears. A slow
                // response must not pull focus away from the next scan.
                var cash = $('#Partial_amount:visible:enabled');
                (cash.length ? cash : $('#sales_new_customer_name:visible:enabled')).trigger('focus');
                PosnicPro.sales.refreshCustomerAccount();
            }));
    };
    PosnicPro.get({ url: 'customers/transactionDetails', quietStatuses: [403, 409], data: {
        history: 'checkout', customer_id: id, branch: [branch]
    } }, function (response) {
        if (!current()) return;
        if (!response || response.type !== 'success' || !response.data) { failed(); return; }
        var pending = response.data.pending, wallet = response.data.wallet;
        var digits = PosnicPro.sales.currencyDigits ?? 2;
        var sign = PosnicPro.local.get('currencySign') || '';
        if (!Number.isFinite(pending) || !Number.isFinite(wallet) ||
            (response.data.currencyDigits != null && response.data.currencyDigits !== digits) ||
            (sign && response.data.currencySymbol && sign !== response.data.currencySymbol && sign !== response.data.currencyCode)) {
            failed();
            return;
        }
        if (wallet > 0) {
            // Older servers return a cached balance without the verified outlet scale.
            if (response.data.currencyDigits !== digits) { failed(); return; }
            field.val(wallet);
            value.text(wallet.toFixed(digits));
            if (!(PosnicPro.sales.EditRecentSaleParams?.wallet_amount > 0)) useWallet.prop('disabled', false);
        } else value.text((0).toFixed(digits));
        var balance = wallet < 0 && pending >= 0 ? pending + Math.abs(wallet) : pending;
        if (Number(balance.toFixed(digits)) === 0) { target.empty().hide(); return; }
        target.empty().show().append($('<span>').text(
            t('lang_previous_account_balance', 'Previous account balance') + ': ' +
            sign + ' ' + balance.toFixed(digits) + ' '
        ));
        target.append($('<a>').attr('href', '#/customers/' + id).text(t('lang_view_details', 'View details')));
    }, failed);
};
PosnicPro.sales.applyCustomerPick = function (data) {
    var customerRecord = [];
    PosnicPro.local.set('customerName', data.name);
    PosnicPro.local.set('customerPhone', data.phone);
    PosnicPro.local.set('customerEmail', data.email);
    PosnicPro.local.set('customerAddress', data.address);
    $('#sales_new_customer_id').val(data.id);
    $('#sales_new_customer_name').val(data.name);
    $('#sales_new_customer_address').val(data.address);
    $('#sales_new_customer_phone').val(data.phone);
    $('#sales_new_customer_email').val(data.email);
    $('#sales_new_customer_state').val(data.state);
    $('#sales_place_of_supply').val('');
    $('#sales_new_customer_country').val(data.country);
    $('#sales_new_customer_gst_type').val(data.gst_type);
    $('#sales_new_customer_gst_number').val(data.gst_number);
    $('#sales_new_customer_partial_balance').val(data.partial_balance);
    $('#customer_current_balance').val(data.balance);
    PosnicPro.sales.refreshCustomerAccount();
    // Price lists (V4): remember this customer's category so newly added
    // lines price from their list; fetch when the payload lacks it.
    PosnicPro.sales._customerCategoryId = String(data.category_id || '');
    if (!PosnicPro.sales._customerCategoryId && data.id) {
        PosnicPro.get('customers/' + data.id, function (r) {
            if (r && r.data && String($('#sales_new_customer_id').val()) === String(data.id)) {
                PosnicPro.sales._customerCategoryId = String(r.data.category_id || '');
            }
        }, function () { /* no category, no list */ });
    }
    customerRecord.push({ name: data.name, phone: data.phone, email: data.email, address: data.address });
    db.customerDisplay.put({ id: '1', clear: 'no', 'get': 'no', customer: customerRecord });
    PosnicPro.sales.calculation.salesTableRowCart();
    if (PosnicPro.loyalty) PosnicPro.loyalty.tillShow(data.id);
    if (PosnicPro.sales.updateCustomerChip) PosnicPro.sales.updateCustomerChip();
    PosnicPro.sales.setCustomerPopup(false);
    $('#sales_customer_search').prop('hidden', true);
    if (PosnicPro.sales.updateCustomerGst) PosnicPro.sales.updateCustomerGst();
    PosnicPro.sales._recentPush('recent_customers', {
        id: data.id, name: data.name, phone: data.phone, email: data.email,
        address: data.address, state: data.state, country: data.country,
        gst_type: data.gst_type, gst_number: data.gst_number,
        partial_balance: data.partial_balance, balance: data.balance,
        category_id: data.category_id
    }, 'id');
};
PosnicPro.sales._customerSeed = null;
PosnicPro.sales.renderRecentCustomers = function () {
    var recents = PosnicPro.sales._recentGet('recent_customers');
    var wrap = $('#sales_recent_customers');
    var paint = function (rows) {
        if (!rows.length) { wrap.html('').hide(); return; }
        PosnicPro.sales._recentRendered = rows;
        wrap.html(rows.map(function (c, i) {
            var icon = c._seed ? 'icon-user' : 'icon-clock';
            return '<a href="javascript:void(0)" class="sales-customer-pop-action recent-customer-row" data-i="' + i + '">' +
                '<i class="feather ' + icon + ' mr-2"></i>' + $('<span>').text(c.name).html() +
                (c.phone ? ' <small class="text-muted">' + $('<span>').text(c.phone).html() + '</small>' : '') +
                '</a>';
        }).join('')).show();
    };
    /* Recents lead; the plain paged customer list (an indexed find, no
       aggregation) fills the card to 10 so it is never empty on a fresh
       till - the seed is cached per session. */
    var fill = function (seed) {
        var have = {};
        recents.forEach(function (c) { have[String(c.id)] = 1; });
        var rows = recents.slice();
        (seed || []).forEach(function (c) {
            if (rows.length >= 10 || have[String(c.id)]) { return; }
            rows.push(c);
        });
        paint(rows);
    };
    if (recents.length >= 10) { paint(recents); return; }
    if (PosnicPro.sales._customerSeed) { fill(PosnicPro.sales._customerSeed); return; }
    fill([]); // paint what we have instantly; the seed follows
    PosnicPro.get({ url: 'customers', data: { page: 1, limit: 10 } }, function (response) {
        var list = (response && response.data && response.data.list) || [];
        PosnicPro.sales._customerSeed = list.map(function (c) {
            return {
                id: c._id || c.id, name: c.name, phone: c.phone, email: c.email,
                address: c.address, state: c.state, country: c.country,
                gst_type: c.gst_type, gst_number: c.gst_number,
                partial_balance: c.partial_balance, balance: c.balance,
                category_id: c.category_id, _seed: true
            };
        }).filter(function (c) { return c.id && c.name && c.name !== 'Walk-In-Customer'; });
        fill(PosnicPro.sales._customerSeed);
    }, function () { /* recents alone, or empty - never an error popup */ });
};
/* One mount, once. The bar reports a change; quotes just reloads. */
PosnicPro.quotes._filterMounted = false;
PosnicPro.quotes.mountFilters = function () {
    if (PosnicPro.quotes._filterMounted) { return; }
    if (!$('#quotes_filter_panel').length) { return; }
    PosnicPro.listFilter.mount({
            onRefresh: function () { return PosnicPro.quotes.load(true); },
        key: 'quotes',
        inlineSearchHint: 'Search quotes',
        showStatusChip: true,
            partyFilter: 'customers',
            rows: '#quotes_list_rows',
        container: '#quotes_filter_panel',
        button: '#quotes_filter_btn',
        searchPlaceholder: PosnicPro.i18n.t('lang_search_customer_or_quote', 'Search customer or quote #'),
        defaultPreset: 'today',
        dateField: PosnicPro.i18n.t('lang_created', 'Created'),
        searchFields: [
            { value: 'all', label: PosnicPro.i18n.t('lang_all_fields', 'All fields') },
            { value: 'quote_id', label: PosnicPro.i18n.t('lang_quote', 'Quote #') },
            { value: 'customer_name', label: PosnicPro.i18n.t('lang_newcustomer_title', 'Customer') }
        ],
        /* Suggestions come from the customers this till already uses, whatever
           field is selected - picking one narrows the field for you. */
        typeahead: 'customer',
        typeaheadField: 'customer_name',
        onChange: function (params, state) {
            PosnicPro.quotes._paintChips((state.extra && state.extra.status) || '');
            PosnicPro.quotes.load();
        }
    });
    PosnicPro.listSort.mount('quotes', {
        options: [
            { v: 'total_desc', l: PosnicPro.i18n.t('lang_highest_amount_first', 'Highest amount first'), i: 'arrow-down' },
            { v: 'total_asc', l: PosnicPro.i18n.t('lang_lowest_amount_first', 'Lowest amount first'), i: 'arrow-up' },
            { v: 'valid_asc', l: PosnicPro.i18n.t('lang_valid_till_soonest', 'Valid till: soonest'), i: 'clock' },
            { v: 'valid_desc', l: PosnicPro.i18n.t('lang_valid_till_latest', 'Valid till: latest'), i: 'calendar' }
        ],
        onChange: function () { PosnicPro.quotes.loadList(); }
    });
    PosnicPro.quotes._filterMounted = true;
};
$(document).on('click', '#sales_export_filtered', function () {
    if (this.disabled || !PosnicPro.sales._lastHistoryQuery) return;
    var selection = Object.assign({}, PosnicPro.sales._lastHistoryQuery);
    delete selection.include_summary;
    PosnicPro.listExport.all({
        url:'sales', filename:'sales-history.csv',
        params:function (page,limit) { return Object.assign({},selection,{page:page,limit:limit}); },
        head:['Sale ID','Customer','Sold by','Sale date','Items','Total','Payment status','Currency'],
        map:function (sale) {
            // An old sale without recorded currency cannot be labelled from today's settings.
            var money = window.PosnicReceiptDesign.receiptMoney(sale, '');
            return [sale.sales_id,sale.customer_name,sale.sold_by || '',sale.date,
                sale.number_of_items,Number(sale.sales_total).toFixed(money.digits),sale.payment_status,money.label];
        }
    });
});
$(document).on('click', '#sales_filter_btn', function () {
    PosnicPro.sales.mountHistoryFilters();
    PosnicPro.listFilter.openOptions(document.getElementById('sales_filter_dialog'), $(this));
    $('#sales_filter_dialog').triggerHandler('salesOpen');
    $('#sales_filter_dialog').off('close.suggestions').on('close.suggestions',function(){
        $(this).find('input').each(function(){ var ac=$(this).data('autocomplete'); if(ac) ac.hide(); });
    });
    $('#sales_filter_search .lf-q').trigger('focus');
});
$(document).on('click', '[data-close-sales-filter]', function () {
    this.closest('dialog').close();
});

$(document).on('click', '#quotes_filter_btn', function () {
    PosnicPro.quotes.mountFilters();
    PosnicPro.listFilter.toggle('quotes');
});

$(document).on('click', '.quotes-row', function () {
    hasher.setHash('quotes/' + $(this).data('id'));
});
/* Close, not Back: the list never went anywhere, so there is nothing behind
   this to return to - closing simply hands the list the full width again. */
$(document).on('click', '#quotes_view_close', function () {
    hasher.setHash('quotes');
    PosnicPro.quotes.showDataTablePage();
});
/* Save changes stays hidden until an inline field is actually edited. A save
   button that is always lit teaches people to ignore it. */
$(document).on('input', '#quotes_view_body .q-edit', function () {
    $('#q_save_edits').show();
});
/* Jira-style: give the document the whole width when the list is in the way,
   and bring it back with the same button. */
$(document).on('click', '#quotes_rail_toggle', function () {
    $('#quotes_new .contentbar').toggleClass('rail-collapsed');
});
$(document).on('click', '.quotes-chip', function () {
    /* The bar may not be built yet - it mounts lazily - and a status set
       outside it would be invisible to the count and to Clear. */
    PosnicPro.quotes.mountFilters();
    PosnicPro.listFilter.setExtra('quotes', 'status', $(this).data('status') || '');
});
/* The chips paint from the bar's state, never from the click, so Clear moves
   them back to All instead of leaving a lit chip over an unfiltered list. */
PosnicPro.quotes._paintChips = function (status) {
    PosnicPro.quotes._status = status || '';
    /* The chips became a labelled dropdown - painting now means putting the
       active choice on the button, still from the bar's state. */
    var lit = $('.quotes-chip').filter(function () {
        return String($(this).data('status') || '') === String(status || '');
    }).first();
    $('#quotes_status_dd').text(lit.length ? $.trim(lit.text()) : 'All');
};
$(document).on('click', '.recent-customer-row', function () {
    var list = PosnicPro.sales._recentRendered || [];
    var c = list[$(this).data('i')];
    if (c) { PosnicPro.sales.applyCustomerPick(c); }
});

/******** START SALES SEARCH CUSTOMER FUNCTION ONLINE ********/
/* Same never-block treatment as the item box: init once, debounce,
   drop stale responses. */
$(function () {
    var customerLookupSeq = 0;
    var field = $('#sales_new_customer_name');
    // Devbridge keeps the previous query until its debounce expires. Retire
    // those choices before its input handler so Escape cannot restore an
    // older name and Enter cannot select a customer from a different query.
    field.on('input', function () {
        customerLookupSeq++;
        var picker = field.autocomplete();
        if (!picker) return;
        if (picker.visible) picker.hide();
        picker.suggestions = [];
        picker.currentValue = '';
    });
    field.on('keydown', function (event) {
        var menu = $('#sales_customer_search');
        if (event.key === 'Escape') {
            customerLookupSeq++;
        } else if (event.key === 'ArrowDown' && menu.prop('hidden')) {
            event.preventDefault();
            menu.prop('hidden', false);
            // Reopen from the current draft, including a cancelled lookup.
            if (this.value.trim()) field.autocomplete('onValueChange');
        }
    });
    field.autocomplete({
        appendTo: '#sales_customer_results',
        deferRequestBy: 120,
        lookup: function (query, done) {
            if ($('#sales_customer_search').prop('hidden')) return;
            var seq = ++customerLookupSeq;
            var result = {};
            var suggestions = [];
            var params = {
                url: 'customers/getCustomersAjaxList',
                data: 'query=' + encodeURIComponent(query)
            };
            PosnicPro.get(params, function (response) {
                if (seq !== customerLookupSeq || field.val() !== query ||
                    $('#sales_customer_search').prop('hidden')) return;
                if (response.suggestions.length > 0) {
                    $.map(response.suggestions, function (dataItem) {
                        suggestions.push({ "value": dataItem.name, "data": dataItem });
                    });
                } else {
                    suggestions.push({ value: query + ' ', data: -1 });
                }
                result["suggestions"] = suggestions;
                done(result);
            });
        },
        onSelect: function (suggestion) {
            if (suggestion.data !== -1) {
                PosnicPro.sales.applyCustomerPick(suggestion.data);
            } else {
                $('#sales_new_customer_name').val(suggestion.value.trim()).trigger('input');
                PosnicPro.sales.setCustomerPopup(true);
            }
        },
        autoSelectFirst: false,
        triggerSelectOnValidInput: false,
        formatResult: function (suggestion) {
            let phone = suggestion.data.phone;
            if (suggestion.data === -1 || typeof suggestion.phone === undefined) {
                phone = 'New customer · saved with sale';
            }
            let partial_balance_span = "";
            if (suggestion.data.partial_balance === true) {
                let currency = PosnicPro.local.get('currencySign');
                let balance = suggestion.data.balance;
                partial_balance_span = '<span class="pull-left font-weight-bold">' + currency + '&nbsp;' + balance.toFixed(2) + '</span>';
            }
            return '<div>' +
                $.Autocomplete.formatResult(suggestion) +
                '</div>' + partial_balance_span + '<span class="pull-right">' + phone + '</span>';
        }
    });
});
/******** END SALES SEARCH CUSTOMER FUNCTION ONLINE ********/

$("#sales_new").click(function (e) {
    if ($(e.target).hasClass('osk-trigger')) {
        return false;
    }
    $('#osk-container').hide();
});
$(document).on('change', '.payment_mode', function () {
    var value = this.id;
    const choice = $(this).closest('#payment_id label.btn-payment-mode');
    if (choice.length && this.checked) {
        $('#payment_id label.btn-payment-mode').attr({'aria-pressed': 'false', tabindex: -1});
        choice.attr({'aria-pressed': 'true', tabindex: 0});
        PosnicPro.sales.showTenderName(choice);
    }
    $('.payment_mode').val(value);
    if (!choice.length && !$(this).closest('.payment-method-card').length) {
        $('#tendered_payment_method').text(value);
    }
    // Touching a label with a hidden radio leaves focus on the document.
    if (value !== 'Qrpay' && $(this).closest('#payment_id .payment_detail').length &&
        $('#infobar-settings-sidebar-tender-details').hasClass('sidebarview')) {
        $('#tendered_amount').trigger('focus');
    }
    if (value === 'Qrpay') {
        PosnicPro.sales.qr.generate();
    }
});
$(document).ready(function () {
    $("#sales_new_items_table tbody tr").remove();
    $('#sales_new_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="8"><div class="text-center text-dark"> <p class="table_cart_content"> <lang class="lang_sale_empty">Sale Order Empty</lang></p></div><img loading="lazy" decoding="async" src="static/images/general/wallet.svg" class="img-fluid sales-cart-image" style="opacity: 0.4;width: 100%;" alt="wallet"></td></tr>');
    $("#sales_return_items_table tbody tr").remove();
    $('#sales_return_items_table tbody').append('<tr class="sales_new_tablerow_content_area" id="sales_new_tablerow_content_area"><td colspan="9"><div class="text-center text-dark"> <p class="table_cart_content"><lang class="lang_empty_return">Return Items Order Empty</lang></p></div></td></tr>');
    var imgHeight = $(window).height() - 500;
    $('.sales-cart-image').height(imgHeight);
    $(".changeSales").click(function () {
        $('#tender_amount').val(-Math.abs($('#refund_grand_total').html().replace(/,/g, '')));
    });
    $('.discount_amount_display').hide();
    $('.discount_percentage_display').show();
    db.customerDisplay.where("clear").equals("yes").delete();
});
var $table = $('.tableFixHead').find('thead th')
$('.tableFixHead').on('scroll', function () {
    $table.css('transform', 'translateY(' + this.scrollTop + 'px)');
});
// Customer chip on the sales screen: reflect who the sale is for. "Walk-in"
// (muted user icon) when no customer is set; the customer's name (accent,
// checked icon, name + phone on hover) once one is chosen. Kept in sync from
// the autocomplete select, the new-sale reset and the edit-sale load.
/*
 * Notes edit in place (owner: the popup "can be better. UX Feel").
 * Clicking the pencil opens an input right where the note lives, with the
 * cursor already in it - Enter saves, Escape cancels, clicking away saves.
 * The popup it replaces was a dialog for one short line of text, and it
 * needed a polling loop just to land focus inside its own textarea.
 *
 * The hidden <a> keeps being the value carrier, so every save payload
 * still reads $('#payment_description').val() exactly as it did before.
 */
/*
 * Actions that a manager PIN can unlock wear a small lock (owner ask): a
 * cashier who cannot discount on their own should SEE that the button still
 * works and why it will ask for a PIN, rather than pressing it and being
 * surprised. Hovering says so in words. Actions the user can simply perform
 * carry no lock, so the badge means exactly one thing.
 */
/*
 * The notes cell spans the Sub Total / Discount / Additional Discount rows so
 * the chips can use that whole block. The Additional Discount row is shown and
 * hidden on demand, though, and a cell spanning a row that is not there makes
 * the table render short - so the span follows the row.
 */
PosnicPro.sales.syncNotesCellSpan = function () {
    var $cell = $('#payment_note');
    if (!$cell.length) { return; }
    var extraVisible = $('.add-disc-row').is(':visible');
    $cell.attr('rowspan', extraVisible ? 3 : 2);
    PosnicPro.sales.syncDiscountNoteChip(extraVisible);
};

/*
 * "Discount note" only exists once there is a discount to explain.
 *
 * The chip sat beside Payment note and Sale note from the moment the screen
 * loaded, so a cashier could write a note about a discount nobody had given.
 * The note then described nothing, and on a busy counter an action that does
 * not apply yet is read as one that is broken.
 *
 * It follows the discount row, which is the same signal the rowspan above
 * already uses - so the chip appears the instant a discount is added and goes
 * again if it is removed. The wording changes with the note itself: a blank
 * one invites a note, an existing one offers to change it, which is the
 * difference between "what happens if I press this" and knowing.
 *
 * Hidden by inline display rather than a class, because syncActionTooltips
 * below reads btn.style.display to decide whether the tooltip wrapper should
 * follow - a class would leave a tooltip floating over nothing.
 */
PosnicPro.sales.syncDiscountNoteChip = function (hasDiscount) {
    var $chip = $('#click_discount_description');
    if (!$chip.length) { return; }

    if (hasDiscount === undefined) {
        hasDiscount = $('.add-disc-row').is(':visible');
    }

    $chip.get(0).style.display = hasDiscount ? '' : 'none';

    if (hasDiscount) {
        var note = $.trim($('#discount_description').val() || $('#discount_description').text() || '');
        var $label = $chip.find('lang');
        var text = note ? PosnicPro.i18n.t('lang_edit_note', 'Edit note') : PosnicPro.i18n.t('lang_add_note', 'Add note');
        /* The translated span is left in place and only its text replaced, so
           the language layer still finds the element it expects. */
        if ($label.length) { $label.text(text); } else { $chip.text(text); }
        $chip.attr('data-label', note ? PosnicPro.i18n.t('lang_edit_discount_note', 'Edit discount note') : PosnicPro.i18n.t('lang_add_discount_note', 'Add discount note'));
    }

    if (PosnicPro.sales.syncActionTooltips) { PosnicPro.sales.syncActionTooltips(); }
};
$(document).on('click', '#sale_add_discount', function () {
    setTimeout(function () { PosnicPro.sales.syncNotesCellSpan(); }, 80);
});
/* Removing a discount hides the row again, and typing a note changes the
   chip from "Add" to "Edit", so both are followed rather than only the add. */
$(document).on('click', '.add-disc-row .remove-discount, #sale_remove_discount', function () {
    setTimeout(function () { PosnicPro.sales.syncNotesCellSpan(); }, 80);
});
$(document).on('change blur', '#discount_description', function () {
    PosnicPro.sales.syncDiscountNoteChip();
});
/*
 * Keep each action's tooltip wrapper in step with its button.
 *
 * Every button in the sale action row sits inside a
 * <span data-toggle="tooltip">, and the code hides the BUTTON. The span
 * keeps its width and its tooltip, so resuming a parked sale left an
 * invisible Clear Sale that still said "Clear Sale" on hover - a tooltip
 * for a control that is not there.
 *
 * The button's inline display is the thing to read, not :visible: once the
 * wrapper is hidden every child reports invisible, and the button could
 * never be shown again.
 */
PosnicPro.sales.syncActionTooltips = function () {
    $('#edit_style_button > span[data-toggle="tooltip"]').each(function () {
        var btn = $(this).children('button, a').get(0);
        if (!btn) { return; }
        var hidden = btn.style.display === 'none';
        $(this).css('display', hidden ? 'none' : '');
        if (hidden) {
            // a tooltip already on screen when its button goes must go too
            try { $(this).tooltip('hide'); } catch (e) { /* not initialised yet */ }
        }
    });
};
PosnicPro.sales.markLockedActions = function () {
    var mark = function (sel, perm, what) {
        var $el = $(sel);
        if (!$el.length) { return; }
        var locked = PosnicPro.posCan && !PosnicPro.posCan(perm);
        $el.toggleClass('needs-approval', !!locked);
        if (locked) {
            $el.attr('title', what + ' needs a manager\'s approval - you can still do it, a manager just enters their PIN.');
        } else if (($el.attr('title') || '').indexOf('manager') !== -1) {
            $el.removeAttr('title');
        }
    };
    mark('#sale_add_discount', 'discount_apply', 'Applying a discount');
    mark('#sale_add_charge', 'discount_apply', 'Adding a charge');
};
PosnicPro.sales.noteEdit = {
    open: function (linkId, fieldId, placeholder, maxLen) {
        var $link = $('#' + linkId);
        var $field = $('#' + fieldId);
        if (!$link.length || !$field.length) { return; }
        var $open = $link.next('.note-inline');
        if ($open.length) { $open.find('input').focus(); return; }

        var labelKey = $link.children('lang').attr('class');
        var label = $link.children('lang').text().trim() || placeholder;
        var saveLabel = PosnicPro.i18n.t('lang_save_note', 'Save note');
        var before = String($field.val() || '');
        var $wrap = $('<span class="note-inline"></span>');
        var $in = $('<input type="text" class="form-control form-control-sm note-inline-input">')
            .attr({ maxlength: maxLen || 500, placeholder: label, 'aria-label': label, dir: 'auto',
                'data-t-placeholder': labelKey, 'data-t-aria-label': labelKey,
                'data-en-placeholder': placeholder, 'data-en-aria-label': placeholder })
            .val(before);
        var $ok = $('<button type="button" class="note-inline-ok border-0 bg-transparent"><i class="feather icon-check"></i></button>')
            .attr({ title: saveLabel, 'aria-label': saveLabel, 'data-t-title': 'lang_save_note', 'data-t-aria-label': 'lang_save_note',
                'data-en-title': 'Save note', 'data-en-aria-label': 'Save note' });
        $wrap.append($in).append($ok);
        $link.hide().after($wrap);

        var done = false;
        var close = function (save) {
            if (done) { return; }
            done = true;
            var text = save ? $.trim($in.val()) : before;
            $field.val(text);
            $wrap.remove();
            $link.show();
            if (PosnicPro.updateSaleNoteFlag) {
                PosnicPro.updateSaleNoteFlag(linkId, 'feather icon-edit-1', text);
            }
        };
        $ok.on('click', function () { close(true); $link.focus(); });
        $wrap.on('keydown', function (e) {
            if (e.isComposing || (e.originalEvent && e.originalEvent.isComposing) || e.which === 229) { return; }
            if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                close(e.key === 'Enter');
                $link.focus();
            }
        });
        $wrap.on('focusout', function (e) {
            if (!this.contains(e.relatedTarget)) { close(true); }
        });
        setTimeout(function () {
            $in.focus();
            var el = $in.get(0);
            if (el && el.setSelectionRange) { el.setSelectionRange(el.value.length, el.value.length); }
        }, 0);
    }
};
$(document).on('click', '#click_payment_description', function (e) {
    e.preventDefault(); e.stopPropagation();
    PosnicPro.sales.noteEdit.open('click_payment_description', 'payment_description', 'Payment note', 500);
});
$(document).on('click', '#click_sales_description', function (e) {
    e.preventDefault(); e.stopPropagation();
    PosnicPro.sales.noteEdit.open('click_sales_description', 'sales_description', 'Sale note', 500);
});
$(document).on('click', '#click_discount_description', function (e) {
    e.preventDefault(); e.stopPropagation();
    PosnicPro.sales.noteEdit.open('click_discount_description', 'discount_description', 'Discount note', 2500);
});
/*
 * Last line of defence before a save: a sale is always billed to someone,
 * so if no customer is set, fall back to the branch's cached Walk-in.
 * defaultcustomerSet() fills the fields from the server and caches the
 * record, but it is ASYNC - a cashier who scans and hits Pay immediately
 * can beat it. This is the synchronous half, reading that cache, so the
 * save path never has to refuse a walk-in sale.
 */
PosnicPro.sales.ensureCustomer = function () {
    if ($.trim($('#sales_new_customer_name').val() || '') !== '') { return; }
    var def = null;
    try { def = JSON.parse(PosnicPro.local.get('defaultcustomer') || 'null'); } catch (e) { return; }
    if (!def || !def.customer_name) { return; }
    $('#sales_new_customer_id').val(def.customer_id || '');
    $('#sales_new_customer_name').val(def.customer_name);
    $('#sales_new_customer_address').val(def.customer_address || '');
    $('#sales_new_customer_phone').val(def.customer_phone || '');
    $('#sales_new_customer_email').val(def.customer_email || '');
    $('#sales_new_customer_state').val(def.customer_state || '');
    $('#sales_new_customer_gst_type').val(def.customer_gst_type || '');
    $('#sales_new_customer_gst_number').val(def.customer_gst_number || '');
    if (PosnicPro.sales.updateCustomerChip) { PosnicPro.sales.updateCustomerChip(); }
};
PosnicPro.sales.updateCustomerChip = function () {
    $('#sale_new_customer').prop('hidden', !(PosnicPro.userACL?.customer?.write && PosnicPro.userACL?.sales?.write && window.location.hash === '#/sales/new'));
    var $btn = $('#sales_customer_btn');
    if (!$btn.length) { return; }
    var id = ($('#sales_new_customer_id').val() || '').trim();
    var name = ($('#sales_new_customer_name').val() || '').trim();
    var phone = ($('#sales_new_customer_phone').val() || '').trim();
    var $icon = $btn.children('i.feather');
    // The branch's own Walk-in record is a real customer with a real id, so
    // reading the chip off the id alone showed its record name where the
    // cashier expects "Walk-in". Treat "customer is the default" as walk-in.
    var isDefaultCustomer = false;
    if (id) {
        try {
            var def = JSON.parse(PosnicPro.local.get('defaultcustomer') || '{}');
            isDefaultCustomer = !!(def && def.customer_id && String(def.customer_id) === String(id));
        } catch (e) { isDefaultCustomer = false; }
    }
    if (id && !isDefaultCustomer) {

        $btn.addClass('has-customer');
        $icon.removeClass('icon-user icon-user-check').addClass('icon-sliders');
        var tip = (name || 'Customer') + (phone ? ' · ' + phone : '');
        $btn.attr('data-original-title', tip).attr('title', tip).attr('aria-label', 'Customer: ' + tip);
    } else {

        $btn.removeClass('has-customer');
        $icon.removeClass('icon-user icon-user-check').addClass('icon-sliders');
        var t = name || PosnicPro.i18n.t('lang_customer_details', 'Customer details');
        $btn.attr('data-original-title', t).attr('title', t).attr('aria-label', 'Customer: ' + t);
    }
};
// The Classic picker shows outlet wall time. Send the corresponding instant
// so a server or desktop in another zone cannot move a sale outside its shift.
PosnicPro.sales.checkoutDate = function () {
    var field = $('#time-format');
    var value = field.val();
    // commonEditDate displays the original document in terminal time.
    if (!value || field.hasClass('commonEditDate')) return value;
    var zone = PosnicPro.timeZone();
    if (!moment.tz.zone(zone)) return value;
    var selected = moment.tz(value, ['YYYY/MM/DD hh:mm A', 'YYYY/MM/DD h:mm A'], 'en', true, zone);
    if (!selected.isValid()) return value;
    // The picker has no offset. During the repeated hour, prefer the current
    // occurrence for a live checkout instead of always choosing the first.
    var current = moment().tz(zone);
    var minute = 'YYYY-MM-DD HH:mm';
    // A locked field is frozen at cart creation. Keep live seconds so the
    // first payment of a shift cannot round back before its opening.
    if (PosnicPro.local.get('allow_sale_date_edit') === 'false' ||
        selected.format(minute) === current.format(minute)) return current.toISOString();
    return selected.toISOString();
};
// Super-admin "lock sale date": when the setting is off, the New Sale date is
// pinned to the current date/time and the picker is disabled, so cashiers can't
// backdate a sale. The value is set explicitly so it is never blank on submit;
// this fails open (stays editable) on any error or if the setting is unset.
PosnicPro.sales.applySaleDateLock = function () {
    if (PosnicPro.local.get('allow_sale_date_edit') !== 'false') { return; }
    try {
        var tz = PosnicPro.timeZone();
        var now = moment(new Date()).tz(tz).format('YYYY/MM/DD hh:mm A');
        var $d = $('#time-format');
        if ($d.data('datepicker') && typeof $d.data('datepicker').destroy === 'function') {
            $d.data('datepicker').destroy();
        }
        $d.removeClass('commonDate').off('click').val(now)
            .attr('readonly', true).css({ 'pointer-events': 'none' });
    } catch (e) { /* fail open: leave the date editable */ }
};
PosnicPro.sales.customerGstStates = [];
PosnicPro.sales.updateCustomerGst = function (tax) {
    var enabled = PosnicPro.local.get('gst_action') === 'enable';
    $('.sales-customer-gst').prop('hidden', !enabled);
    if (!enabled) { $('#sales_gst_breakdown').text(''); return; }
    var states = PosnicPro.sales.customerGstStates;
    $('#sales_customer_state_select').val($('#sales_new_customer_state').val() || '');
    $('#sales_place_of_supply_select').val($('#sales_place_of_supply').val() || '');
    function key(value) {
        value = String(value || '').trim().toLowerCase();
        var state = states.find(function (s) { return s.value.toLowerCase() === value || s.id === value.padStart(2, '0'); });
        return state ? state.id : value;
    }
    var branch = PosnicPro.local.get('state_setting') || PosnicPro.local.get('statename') || '';
    var state = $('#sales_place_of_supply').val() || $('#sales_new_customer_state').val() || branch;
    var interstate = !!(key(branch) && key(state) && key(branch) !== key(state));
    var amount = typeof tax === 'number' ? tax : Number($('#tax').text().replace(/,/g, '')) || 0;
    var currency = PosnicPro.local.get('currencySign') || '';
    var gstin = ($('#sales_new_customer_gst_number').val() || '').trim().toUpperCase();
    var input = document.getElementById('sales_new_customer_gst_number');
    var error = gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin) ? 'Enter a valid 15-character GSTIN.' : '';
    if (gstin.length === 15 && $('#sales_new_customer_state').val() && key($('#sales_new_customer_state').val()) !== gstin.slice(0, 2)) error = 'GSTIN and customer state do not match.';
    if (input) input.setCustomValidity(error);
    $('#sales_customer_gst_hint').text(error || ('Place of supply: ' + (state || 'Select state') + ' · ' + (interstate ? 'IGST' : 'CGST + SGST')));
    $('#sales_gst_breakdown').text(amount > 0 ? (interstate ? 'IGST ' + currency + amount.toFixed(2) : 'CGST ' + currency + (amount / 2).toFixed(2) + ' + SGST ' + currency + (amount - Math.round(amount * 50) / 100).toFixed(2)) : '');
};
$('#sales_customer_state_select, #sales_place_of_supply_select, #sales_new_customer_gst_number').on('input change', function () {
    if (this.id === 'sales_customer_state_select') $('#sales_new_customer_state').val(this.value);
    if (this.id === 'sales_place_of_supply_select') $('#sales_place_of_supply').val(this.value);
    $('#sales_new_customer_country').val('India');
    var gstin = ($('#sales_new_customer_gst_number').val() || '').trim().toUpperCase();
    $('#sales_new_customer_gst_type').val(gstin ? 'regular' : 'consumer');
    if (this.id === 'sales_new_customer_gst_number' && !$('#sales_new_customer_state').val()) {
        var match = PosnicPro.sales.customerGstStates.find(function (state) { return state.id === gstin.slice(0, 2); });
        if (match) $('#sales_new_customer_state').val(match.value);
    }
    PosnicPro.sales.updateCustomerGst();
});
$(function () {
    PosnicPro.sales.updateCustomerGst();
    if (PosnicPro.local.get('gst_action') !== 'enable') return;
    PosnicPro.get({url:'setting/getJSONGstState'}, function (response) {
        PosnicPro.sales.customerGstStates = response.data.gststate || [];
        $('#sales_customer_state_select, #sales_place_of_supply_select').each(function () {
            var current = this.value;
            PosnicPro.sales.customerGstStates.forEach(function (state) { this.add(new Option(state.value + ' (' + state.id + ')', state.value)); }, this);
            this.value = current;
        });
        PosnicPro.sales.updateCustomerGst();
    });
});
PosnicPro.sales.setCustomerPopup = function (open, returnFocus) {
    $('.toggle-customer-user').toggle(open);
    $('#sales_customer_btn').attr('aria-expanded', String(open));
    if (open) {
        $('#sales_customer_search').prop('hidden', true);
        $('#sales_customer_detail_name').text($('#sales_new_customer_name').val() || 'Walk-in customer');
        $('#sales_customer_status').text($('#sales_new_customer_id').val() ? '' : 'New customer will be saved with the sale.');
        PosnicPro.sales.updateCustomerGst();
        const fresh = !$('#sales_new_customer_id').val();
        const fields = fresh ? PosnicPro.checkoutCustomerFields?.() : null;
        ['phone', 'email', 'address'].forEach(function (field) {
            const input = $('#sales_new_customer_' + field);
            const hidden = !!fields && !fields.includes(field) && !fields.includes(field + ':required');
            if (field === 'address') input.prop('hidden', hidden);
            else input.closest('label').prop('hidden', hidden);
        });
        $('#sale_full_customer').prop('hidden', !fresh || !PosnicPro.userACL?.customer?.write);
        $('#sales_customer_popup input:not([type=hidden]),#sales_customer_popup button').filter(function () {
            return !this.closest('[hidden]');
        }).first().trigger('focus');
    } else {
        $('#sales_customer_results .autocomplete-suggestions').hide();
        if (returnFocus) $('#sales_customer_btn').trigger('focus');
    }
};
$('.toggle-user-input').click(function () {
    PosnicPro.sales.setCustomerPopup($('#sales_customer_btn').attr('aria-expanded') !== 'true');
});
$(document).on('click', '#sales_customer_done', function () {
    PosnicPro.sales.updateCustomerChip();
    PosnicPro.sales.setCustomerPopup(false, true);
});
$(document).on('keydown', '#sales_customer_popup', function (e) {
    if (e.key === 'Escape') {
        e.preventDefault();
        PosnicPro.sales.setCustomerPopup(false, true);
    }
});
$(document).on('click', '#sales_customer_add_new,#sale_full_customer,#sale_new_customer', function () {
    if (PosnicPro.userACL?.customer?.write && PosnicPro.userACL?.sales?.write && window.location.hash === '#/sales/new') {
        $('#sales_customer_search').prop('hidden', true);
        PosnicPro.sales.setCustomerPopup(false);
        hasher.setHash('sales/customers/new');
    } else {
        PosnicPro.sales.setCustomerPopup(true);
    }
});
$('#sales_new_customer_name').on('focus input', function () {
    $('.toggle-customer-user').hide();
    $('#sales_customer_btn').attr('aria-expanded', 'false');
    $('#sales_customer_search').prop('hidden', false);
    PosnicPro.sales.renderRecentCustomers();
    $('#sales_recent_customers').toggle(!this.value.trim());
    $('#sales_customer_add_new').text(this.value.trim() ? 'Create ' + this.value.trim() + ' · add details' : 'Add customer details');
});
$('#sales_new_customer_name').on('keydown', function (e) {
    if (e.key === 'Escape') $('#sales_customer_search').prop('hidden', true);
});
$(document).on('mousedown', function (e) {
    if (!$(e.target).closest('.sales-customer-entry, .autocomplete-suggestions').length)
        $('#sales_customer_search').prop('hidden', true);
});
// Customer popover: close on the × or an outside click; "Walk-in" clears the
// customer back to none. Selecting a search result (autocomplete onSelect) also
// closes it. The popover reuses #sales_new_customer_name so search/submit are
// unchanged - only the presentation moved into a floating card.
$(document).on('click', '#sales_customer_pop_close', function () {
    PosnicPro.sales.setCustomerPopup(false);
});
$(document).on('click', '#sales_customer_walkin', function (e) {
    e.preventDefault();
    $('#sales_place_of_supply,#sales_new_customer_id,#sales_new_customer_name,#sales_new_customer_address,#sales_new_customer_phone,#sales_new_customer_email,#sales_new_customer_state,#sales_new_customer_gst_type,#sales_new_customer_gst_number,#sales_new_customer_partial_balance').val('');
    /*
     * Walk-in means the branch's OWN Walk-in customer record - the same one
     * a fresh sale starts with - not "no customer at all". Blanking every
     * field left the sale unsaveable: the picker offered Walk-in and then
     * Save answered "Enter a customer name". Shops that deliberately run
     * without a default customer keep the blank fields.
     */
    try { PosnicPro.defaultcustomerSet(); } catch (err) { /* chip still updates below */ }
    if (PosnicPro.sales.updateCustomerChip) { PosnicPro.sales.updateCustomerChip(); }
    if (PosnicPro.loyalty && PosnicPro.loyalty.tillClear) { PosnicPro.loyalty.tillClear(); }
    if (PosnicPro.sales.calculation && PosnicPro.sales.calculation.salesTableRowCart) {
        PosnicPro.sales.calculation.salesTableRowCart();
    }
    PosnicPro.sales.setCustomerPopup(false);
});
$(document).on('mousedown', function (e) {
    var $pop = $('.toggle-customer-user');
    if (!$pop.length || !$pop.is(':visible')) { return; }
    if ($(e.target).closest('.toggle-customer-user, .sales-customer-entry, #sales_customer_btn, .autocomplete-suggestions').length === 0) {
        PosnicPro.sales.setCustomerPopup(false);
    }
});
$(document).ready(function () {
    if (PosnicPro.sales.updateCustomerChip) { PosnicPro.sales.updateCustomerChip(); }
});
$(document).ready(function () {
    $(document).click(function (e) {
        var container = $(".autocomplete-suggestions");
        if (!container.is(e.target) && container.has(e.target).length === 0) {
            container.hide();
        }
    });
});

$("#payment_description").hover(function () {
    $(this).css('cursor', 'pointer').attr('data-toggle', 'tooltip');
    $(this).css('cursor', 'pointer').attr('title', PosnicPro.i18n.t('lang_paymentdescription_title', 'Payment Note'));
}, function () {
    $(this).css('cursor', 'auto');
});

$("#sales_description").hover(function () {
    $(this).css('cursor', 'pointer').attr('data-toggle', 'tooltip');
    $(this).css('cursor', 'pointer').attr('title', PosnicPro.i18n.t('lang_sale_description', 'Sale Description'));
}, function () {
    $(this).css('cursor', 'auto');
});

$("#discount_description").hover(function () {
    $(this).css('cursor', 'pointer').attr('data-toggle', 'tooltip');
    $(this).css('cursor', 'pointer').attr('title', PosnicPro.i18n.t('lang_discount_note', 'Discount Note'));
}, function () {
    $(this).css('cursor', 'auto');
});

$(document).ready(function () {
    $('.qr_btn').click(function () {
        $('#save_btn').attr("disabled", true).css({ cursor: 'not-allowed', color: '#999' });
    });
    $('.save_enable').click(function () {
        $('#save_btn').attr("disabled", false).css({ cursor: 'pointer', color: '#43d187' });
    });
    $('#save_btn').mouseenter(function () {
        $(this).css('color', '#fff');
    });
    $('#save_btn').mouseleave(function () {
        $(this).css('color', '#43d187');
    });
});

$('#Partial_amount').keyup(
    PosnicPro.delayKeyUp(function () {
        const saleNewTot = PosnicPro.sales.extraDiscount.sale_new_tot;
        // Parse input values
        let Partial_amount = parseFloat($('#Partial_amount').val());
        // Check if rounding is enabled, and round or parse the grand total
        let wallet_balance = parseFloat($('#customer_current_balance').val());
        let wallet_amount = parseFloat(PosnicPro.sales.EditRecentSaleParams.wallet_amount);
        let default_partial_amount = parseFloat(PosnicPro.sales.EditRecentSaleParams.partial_amounts);
        // Function to update the balance due
        function updateBalanceDue(amount) {
            var balanceDue = PosnicPro.sales.sub(saleNewTot, amount).toFixed(PosnicPro.sales.currencyDigits ?? 2);
            $('.balanceDue').text(balanceDue);
        }
        if (Partial_amount > saleNewTot) {
            $('#Partial_amount').val(saleNewTot);
            updateBalanceDue(saleNewTot);
            $('#tendered_balance').text('0');
            return;
        }
        if ($('#wallet_balance').is(":checked")) {
            let adjustedAmount = Math.min(saleNewTot, wallet_balance);
            if (Partial_amount < wallet_balance) {
                $('#Partial_amount').val(adjustedAmount);
                Partial_amount = adjustedAmount;
            }
        }
        if (PosnicPro.sales.SaleAction === 'edit') {
            if (Partial_amount < wallet_amount || Partial_amount > saleNewTot) {
                $('#Partial_amount').val(default_partial_amount);
                Partial_amount = default_partial_amount;
            }
        }
        updateBalanceDue(Partial_amount);
        
        // Update customer partial balance and payment status label based on Pay amount
        const isPaid = $('#unpaid_payment_toggle').is(':checked');
        if (isPaid && !isNaN(Partial_amount)) {
            if (Partial_amount < saleNewTot) {
                $('#sales_new_customer_partial_balance').val('true');
            } else {
                $('#sales_new_customer_partial_balance').val('false');
            }
            // Update payment status label
            if (typeof updatePaymentStatusLabel === 'function') {
                updatePaymentStatusLabel();
            }
        }

        let $multiInputs = $('.payment-amount-input');
        if ($multiInputs.length > 0) {
            let nonZeroCount = 0;
            let $lastNonZero = null;
            $multiInputs.each(function () {
                let v = parseFloat($(this).val()) || 0;
                if (v > 0) {
                    nonZeroCount++;
                    $lastNonZero = $(this);
                }
            });

            const payAmount = isNaN(Partial_amount) ? 0 : Partial_amount;

            if (!isNaN(payAmount)) {
                if (nonZeroCount === 1 && $lastNonZero) {
                    $lastNonZero.data('programmatic-change', true);
                    $lastNonZero.val(payAmount.toFixed(PosnicPro.sales.currencyDigits ?? 2));
                } else if (nonZeroCount === 0) {
                    let $activeInput = $('.payment-method-card.payment-active').find('.payment-amount-input');
                    if ($activeInput.length) {
                        $activeInput.data('programmatic-change', true);
                        $activeInput.val(payAmount.toFixed(PosnicPro.sales.currencyDigits ?? 2));
                    }
                }
            }

            PosnicPro.sales.initPaymentValidation();
        }
    }, 300)
);

$(document).on('click', '.sale-done-send [data-receipt-channel]', function () {
    PosnicPro.sales.openReceiptChannel(this);
});

$(".sms-modal-close").click(function () {
    if ($('#sms_form').data('receipt-url')) return;
    hasher.changed.active = false;
    hasher.replaceHash('sales/new');
    hasher.changed.active = true;
});
let sendSms = {
    cust_phone: null
};
$("#sms_form").validate({
    rules: {
        customer_sms_phone: {
            minlength: 3,
            maxlength: 20,
            international_phone_number: true
        }
    },
    messages: {
        customer_sms_phone: "Enter a valid mobile number"
    }
});
jQuery.validator.addMethod("international_phone_number", function (phone_number, element) {
    if (!sendSms.cust_phone) return false;
    let valid = sendSms.cust_phone.isValidNumber();
    let num = sendSms.cust_phone.getNumber();
    if (valid === true) {
        $('#customer_sms_fullphone').val(num);
        return true;
    } else {
        $('#customer_sms_fullphone').val('');
        return false;
    }

}, "Enter a valid mobile number");

$(document).ready(function () {

    $(window).resize(function () {
        var height = $(window).height() - 270;
        $('#sales_new_productList,#sales_new_categoryList').height(height);
        $('#sales_new_productList,#sales_new_categoryList').css({ 'max-height': height, overflow: 'auto' });
        var imgHeight = $(window).height() - 500;
        $('.sales-cart-image').height(imgHeight);
    });
    $(window).trigger('resize');

    PosnicPro.lazyPhoneInput('#customer_sms_phone', sendSms, 'cust_phone', {
        separateDialCode: true,
        preferredCountries: ['in'],
        hiddenInput: "full",
        utilsScript: "../static/script/js/utils.js"
    });


    let $inputs = $(".def-txt-input");
    let intRegex = /^\d+$/;

    // Prevents user from manually entering non-digits.
    $inputs.on("input.fromManual", function () {
        if (!intRegex.test($(this).val())) {
            $(this).val("");
        }
    });
});

$("#sms_form").submit(function (event) {
    event.preventDefault();
    if ($('#sms_form .receipt-preview-note').length) return;
    // Always re-read the visible number. Never reuse a hidden previous recipient.
    $('#customer_sms_fullphone').val('');
    if (!$('#sms_form').valid() || !$('#customer_sms_fullphone').val()) return;
    if ($('#sms_form').data('message-channel') === 'whatsapp') {
        PosnicPro.sales.addSale.sendWhatsAppReceipt();
    } else {
        PosnicPro.sales.addSale.sendSms();
    }
});
$('#wallet_balance').click(function () {
    const saleNewTot = PosnicPro.sales.extraDiscount.sale_new_tot;
    let Partial_amount = !isNaN(parseFloat($('#Partial_amount').val())) ? parseFloat($('#Partial_amount').val()) : 0;
    let wallet_balance = parseFloat($('#customer_current_balance').val());
    if ($(this).is(':checked') && Partial_amount < wallet_balance) {
        (wallet_balance > saleNewTot)
            ? $('#Partial_amount').val(saleNewTot) : $('#Partial_amount').val(wallet_balance);
    }
    Partial_amount = parseFloat($('#Partial_amount').val());
    Partial_amount = isNaN(Partial_amount) ? 0 : Partial_amount;
    
    // Check if wallet is used and total payment equals total amount
    let totalPayment = Partial_amount;
    if ($(this).is(':checked')) {
        totalPayment = Partial_amount + wallet_balance;
    }
    
    // If total payment >= total amount, set to full payment (Paid)
    if (totalPayment >= saleNewTot) {
        $('#sales_new_customer_partial_balance').val('false');
    } else {
        $('#sales_new_customer_partial_balance').val('true');
    }
    
    let balanceDue = PosnicPro.sales.sub(saleNewTot, Partial_amount).toFixed(PosnicPro.sales.currencyDigits ?? 2);
    $('.balanceDue').text(balanceDue);
});

$('#tendered_amount').on('keyup keydown', function () {
    const digits = PosnicPro.sales.currencyDigits ?? 2;
    let tenderedAmountInput = $('#tendered_amount').val();
    let tenderedAmount = Number(tenderedAmountInput);
    let tenderTotalText = $('#tendered_payment').text().replace(/,/g, '');
    let tenderTotal = Number(tenderTotalText);

    tenderedAmount = tenderedAmount.toFixed(digits);
    tenderTotal = tenderTotal.toFixed(digits);
    let balance = PosnicPro.sales.sub(Number(tenderedAmount), Number(tenderTotal));
    let showBalance = isNaN(balance) ? 0.00 : Number(balance).toFixed(digits);
    if (Number(tenderedAmount) < Number(tenderTotal)) {
        $('#tendered_balance').text((0).toFixed(digits));
    } else {
        $('#tendered_balance').text(showBalance);
    }
    
    // Auto-calculate denominations when user types amount
    PosnicPro.sales.calculateDenominations(Number(tenderedAmountInput));
});
// Denomination render_mode click handler moved to initDenominationCounter function
$('#extraDisc').on('change', function () {
    PosnicPro.sales.calculation.extraDiscoundCalculation();
});
$('#percentIcon').on('click', function () {
    $('#percentIcon').addClass('d-none');
    $('#rupeeIcon').removeClass('d-none');
    PosnicPro.sales.calculation.extraDiscoundCalculation();
});
$('#rupeeIcon').on('click', function () {
    $('#rupeeIcon').addClass('d-none');
    $('#percentIcon').removeClass('d-none');
    PosnicPro.sales.calculation.extraDiscoundCalculation();
});
// Toggle unpaid mode â€“ lock/unlock payment controls
$(document).on('change', '#unpaid_payment_toggle', function () {
    const isPaid = this.checked;
    const lock = !isPaid;

    // Update payment status label based on customer partial balance setting
    updatePaymentStatusLabel();

    $('.payment-lockable')
        .find('button, a, select, textarea')
        .not('#unpaid_payment_toggle')
        .prop('disabled', lock)
        .toggleClass('disabled', lock);

    // Paid (toggle ON) â†’ show payment block
    // Unpaid (toggle OFF) â†’ hide payment block
    if (lock) {
        $('.payment-lockable')
            .addClass('payment-locked')
            .hide();
    } else {
        $('.payment-lockable')
            .removeClass('payment-locked')
            .show();
    }
});

// Helper function to update payment status label
function updatePaymentStatusLabel() {
    const isPaid = $('#unpaid_payment_toggle').is(':checked');
    const customerPartialBalance = $('#sales_new_customer_partial_balance').val();
    
    // Static English markup lets the language observer restore the current
    // state on a live switch. Never insert translated text as HTML.
    let statusLabel = '<lang class="lang_unpaid">Unpaid</lang>';
    let statusClass = 'text-warning';
    
    if (isPaid) {
        if (customerPartialBalance === 'Partial') {
            statusLabel = '<lang class="lang_partially_paid_2">Partially paid</lang>';
            statusClass = 'text-info';
        } else {
            statusLabel = '<lang class="lang_paid">Paid</lang>';
            statusClass = 'text-success';
        }
    }
    
    $('#payment_status_label')
        .html(statusLabel)
        .removeClass('text-success text-warning text-info')
        .addClass(statusClass);
}

$(".table-selection-close").on("click", function (e) {
    e.preventDefault();
    $("#infobar-settings-sidebar-table-selection").removeClass("sidebarview");
    $(".infobar-settings-sidebar-overlay").css({ "background": "none", "position": "relative" });

    // Navigate back to KOT page
    if (typeof hasher !== 'undefined') {
        hasher.setHash('kot');
    } else {
        window.location.hash = '#/kot';
    }
});

$('#view_touchsales_page').on('click', function (e) {
    PosnicPro.sales.saleProcess = 'add';
});

$('#kot_order_next_btn').on('click', function (e) {
    PosnicPro.kotorder.kotOrderNext();
});

PosnicPro.kotsales = PosnicPro.kotsales || {};
PosnicPro.kotsales.showEdit = function (id) {

    // First prepare the layout for the Sales edit screen by hiding all
    // existing page containers so we don't briefly show other modules
    // (Customers, Reports, etc.) between the KOT "Next" action and the
    // final edit UI.
    if (typeof $ !== 'undefined') {
        $('.page_loader').not('#sales_new').hide();
        $('.page-title-box,#sales_new').show();
    }

    // Then load the Sales edit page in the main content area so that when
    // we close the KOT sidebar the user lands directly on the edit screen
    // instead of briefly seeing the underlying KOT History page.

    // Ensure this is not treated as a payment-only flow; we are doing a
    // full KOT edit, so disable any payment-only flags that would
    // otherwise send the user back to KOT History when closing tender.
    if (PosnicPro && PosnicPro.sales) {
        PosnicPro.sales.paymentOnlyMode = false;
        PosnicPro.sales.kotPaymentMode = false;
    }

    // Hide the KOT History container so that, once the KOT table selection
    // sidebar is closed, the user does not briefly see the KOT History list
    // before the Sales edit UI is fully rendered.
    if (typeof $ !== 'undefined' && $('#kothistory').length) {
        $('#kothistory').hide();
    }

    if (PosnicPro && PosnicPro.sales && typeof PosnicPro.sales.showEdit === 'function') {
        PosnicPro.sales.showEdit(id);
    }

    // For all KOT sales edit screens (kotsales/{id}/edit), ensure the
    // primary action button label is shown as "Update" instead of "Save".
    // This keeps the UI consistent with other edit flows.
    if (typeof $ !== 'undefined') {
            $('.changeSalesBtnText').html('<lang class="lang_updatebtn_title">Update</lang>');
    }

    // Now close any open sidebars/overlays (such as the KOT table
    // selection) so that the Sales edit UI is revealed.
    if (PosnicPro && typeof PosnicPro.HideSideBarModal === 'function') {
        PosnicPro.HideSideBarModal();
    }
};

// Ensure that when we are on a dedicated KOT edit route
// (either kotsales/{id}/edit or kotorder/{id}/edit), the
// primary sales button label shows "Update" instead of
// the default "Save".
PosnicPro.sales.ensureKotEditButtonLabel = function () {
    if (typeof window === 'undefined' || typeof $ === 'undefined') {
        return;
    }

    var kotHash = (window.location && window.location.hash) ? window.location.hash : '';
    var isKotEditHash = ((kotHash.indexOf('kotorder/') !== -1 || kotHash.indexOf('kotsales/') !== -1) &&
        kotHash.indexOf('/edit') !== -1);

    if (!isKotEditHash) {
        return;
    }

    /* No branch: t() already answers "Update" in English, so asking the
       language first only gave two ways to say the same thing. */
    $('.changeSalesBtnText').html('<lang class="lang_updatebtn_title">Update</lang>');
};

// Run the KOT edit label helper on page load and whenever
// the hash changes so that direct navigation, back/forward
// and KOT History â†’ KOT Order flows all receive the
// correct "Update" label on the primary button.
if (typeof $ !== 'undefined') {
    $(function () {
        if (PosnicPro.sales && typeof PosnicPro.sales.ensureKotEditButtonLabel === 'function') {
            PosnicPro.sales.ensureKotEditButtonLabel();
        }
    });

    $(window).on('hashchange', function () {
        if (PosnicPro.sales && typeof PosnicPro.sales.ensureKotEditButtonLabel === 'function') {
            PosnicPro.sales.ensureKotEditButtonLabel();
        }
    });
}

/**
 * Weight Machine Integration
 * Handles manual and automatic weight reading from Electron hardware
 */
PosnicPro.sales.readWeightFromMachine = async function () {
    // Check if weight machine is enabled in settings
    const settingsStr = PosnicPro.local.get('general_settings');
    const settings = settingsStr ? JSON.parse(settingsStr) : null;

    if (!settings || !settings.hardware_weight_machine_enable) {
        PosnicPro.alert('warning', PosnicPro.i18n.t('lang_weight_machine_is_not_enabled_in_settings', 'Weight machine is not enabled in settings.'));
        return;
    }

    // Check if WeightBridge is available
    if (!window.WeightBridge || !window.WeightBridge.isAvailable()) {
        PosnicPro.alert('warning', PosnicPro.i18n.t('lang_weight_machine_not_available_please_use_th', 'Weight machine not available. Please use the desktop app.'));
        window.WeightBridge && window.WeightBridge.showBrowserWarning();
        return;
    }

    const activeElement = document.activeElement;
    const targetInput = $(activeElement).is('#sales_new_items_tbody input[name="addSalesLineItemQty"]')
        ? activeElement
        : $('#sales_new_items_tbody tr[id^="touch_row_"]').first().find('input[name="addSalesLineItemQty"]')[0];
    if (!targetInput) {
        PosnicPro.alert('warning', PosnicPro.i18n.t('lang_no_items_in_cart_please_add_an_item_first', 'No items in cart. Please add an item first.'));
        return;
    }
    try {
        // Prefer a settled reading from the scale. The live display shows every
        // frame including mid-swing values, so reading it directly can bill the
        // customer for a weight the load never actually rested at.
        let weight = null;
        try {
            weight = await window.WeightBridge.getCurrentWeight({ stableOnly: true });
        } catch (e) {
            console.warn('[weight] live read failed:', e);
        }

        if (!weight || weight <= 0 || isNaN(weight)) {
            // Amber rather than red, and it says what the till did. The scale
            // being empty is the ordinary case of the customer not having put
            // the bag down yet, not a failure - and the sale is not blocked.
            PosnicPro.alert('warning',
                'No weight reading yet. Put the item on the platter and press the weight button, ' +
                'or type the quantity in. Nothing is blocked.');
            return;
        }

        // A reading belongs to the row selected when the request started.
        // Never apply a delayed reading to a replacement row or a new sale.
        if (!targetInput.isConnected || !$(targetInput).closest('#sales_new_items_tbody').length) return;
        const itemId = $(targetInput).closest('tr[id^="touch_row_"]').attr('id').replace('touch_row_', '');
        $(targetInput).val(weight.toFixed(3));
        PosnicPro.sales.quantity.textOnChange(itemId, $('#trackInventory_' + itemId).text(), $('#negativeStock_' + itemId).text());
        PosnicPro.alert('success', 'Weight ' + weight.toFixed(3) + ' kg filled');

    } catch (error) {
        console.error('Weight reading error:', error);
        PosnicPro.alert('error', 'Error reading weight: ' + error.message);
    }
};

/*
 * Whether this item is sold by weight.
 *
 * The flag arrives as a string from one path and a boolean from another, so
 * every caller has to accept both rather than pick one and be wrong half the
 * time.
 */
PosnicPro.sales.isWeighedItem = function (itemData) {
    if (!itemData) return false;
    var v = itemData.item_weight_machine_based;
    return v === '1' || v === 1 || v === true || v === 'true';
};

$(document).on('click', '.sale-weight-amount', async function (event) {
    event.preventDefault(); event.stopImmediatePropagation();
    var id = $(this).attr('data-id'), row = document.getElementById('touch_row_' + id);
    var input = document.getElementById('touchsale_item_qty' + id);
    if (!row || !input || PosnicPro.sales.SaleAction !== 'add') return;
    var price = Number($('#addSalesLineItemSellingPrice_' + id).text());
    var tax = parseFloat($('#addSalesLineItemTax_' + id).text()) || 0;
    var exclusive = $('#addSalesLineItemTaxType_' + id).text() === 'Exc';
    var discount = parseFloat($('#addSalesLineItemDiscount_' + id).text()) || 0;
    var unit = $('#addSalesLineItemUnit_' + id).text().trim().toLowerCase() || 'kg';
    var factor = ({ kg: 1, kgs: 1, kilogram: 1, kilograms: 1, g: 1000, gm: 1000, grams: 1000, gram: 1000, tonne: 0.001, tonnes: 0.001 })[unit];
    if (!factor) return PosnicPro.alert('warning', 'Set this product’s weight unit to kg, g or tonnes before using By amount.');
    // Use the actual line rate, including line tax/discount. Bill-level
    // discounts and rounding are still calculated by the checkout engine.
    var rate = (price - ($('#discountSign' + id).text() === '%' ? price * discount / 100 : discount)) * (exclusive ? 1 + tax / 100 : 1);
    if (!exclusive && tax > 0 && discount > 0 && $('#discountSign' + id).text() !== '%') {
        rate = (parseFloat($('#addSalesLineItemPrice_' + id).text()) - discount) * (1 + tax / 100);
    }
    if (!Number.isFinite(rate) || rate <= 0) return PosnicPro.alert('warning', PosnicPro.i18n.t('lang_set_a_positive_selling_price_before_weighi', 'Set a positive selling price before weighing by amount.'));
    function alive() { return row.isConnected && input.isConnected && document.getElementById('touch_row_' + id) === row; }
    try {
        var quantity = await PosnicPro.sales.weighEntry({ item_name: $('#addSalesLineItemName_' + id).text(), unit: unit, selling_price: price }, { mode: 'amount', lineRate: rate, confirmButtonText: 'Update weight' });
        if (quantity == null || !alive()) return;
        if (Number($('#addSalesLineItemSellingPrice_' + id).text()) !== price) return PosnicPro.alert('warning', PosnicPro.i18n.t('lang_price_changed_weigh_by_amount_again', 'Price changed. Weigh by amount again.'));
        if ($('#trackInventory_' + id).text() === 'true' && $('#negativeStock_' + id).text() === 'false' && quantity > Number(PosnicPro.sales.SaleTableLineItems[id].available_quantity)) return PosnicPro.alert('warning', PosnicPro.i18n.t('lang_measured_weight_exceeds_available_stock_th', 'Measured weight exceeds available stock. The quantity has not been changed.'));
        $(input).val(quantity.toFixed(3));
        PosnicPro.sales.quantity.textOnChange(id, $('#trackInventory_' + id).text(), $('#negativeStock_' + id).text());
    } catch (error) {
        if (error instanceof Error) PosnicPro.alert('error', error.message);
    }
});

/*
 * Say the scale could not be read, and carry on.
 *
 * The item is already in the cart at quantity one by the time this runs. That
 * is the right thing to keep: a queue does not stop because a cable is loose,
 * and a cashier can type the weight in. What was missing is being told - the
 * failure only ever reached the console, so the till silently billed 1kg of
 * something priced by the kilo and nobody noticed until the count was short.
 */
PosnicPro.sales.warnWeighedItemFallback = function (itemData, reason) {
    var name = (itemData && itemData.item_name) ? itemData.item_name : 'This item';
    console.warn('[weight] ' + reason + ' - ' + name + ' left at quantity 1');
    if (PosnicPro.alert) {
        PosnicPro.alert('warning',
            name + ' is sold by weight. ' + reason +
            ' Quantity is set to 1. Type the weight in, or press the weight button once the scale is ready.');
    }
};

PosnicPro.sales.checkAutoWeightTrigger = function (itemData) {
    if (!PosnicPro.sales.isWeighedItem(itemData)) return;

    var settingsStr = PosnicPro.local.get('general_settings');
    var settings = settingsStr ? JSON.parse(settingsStr) : null;

    // Weighed item, but the shop has the scale turned off. Worth saying once,
    // because it is almost always someone who has just plugged one in and not
    // enabled it yet.
    if (!settings || !settings.hardware_weight_machine_enable) {
        PosnicPro.sales.warnWeighedItemFallback(itemData, 'The weight machine is switched off in Settings.');
        return;
    }

    if (!window.WeightBridge || !window.WeightBridge.isAvailable()) {
        PosnicPro.sales.warnWeighedItemFallback(itemData, 'The weight machine is not connected.');
        return;
    }

    // Short delay only so the cart row exists in the DOM; the weight read
    // itself then waits for the scale to settle rather than grabbing whatever
    // number happens to be showing.
    setTimeout(function () {
        try {
            var result = PosnicPro.sales.readWeightFromMachine();
            // It is async, so a rejection has to be caught here or it becomes
            // an unhandled rejection and the cashier still sees nothing.
            if (result && typeof result.catch === 'function') {
                result.catch(function (e) {
                    PosnicPro.sales.warnWeighedItemFallback(itemData,
                        'The scale did not respond' + (e && e.message ? ' (' + e.message + ').' : '.'));
                });
            }
        } catch (e) {
            PosnicPro.sales.warnWeighedItemFallback(itemData,
                'The scale could not be read' + (e && e.message ? ' (' + e.message + ').' : '.'));
        }
    }, 250);
};

PosnicPro.sales.initWeightMachine = function () {
    // Check if weight machine is enabled in settings
    const settingsStr = PosnicPro.local.get('general_settings');
    const settings = settingsStr ? JSON.parse(settingsStr) : null;

    console.log('=== Weight Machine Initialization Debug ===');
    console.log('1. Settings from localStorage:');
    console.log('   - settingsStr:', settingsStr);
    console.log('   - parsed settings:', settings);
    console.log('   - hardware_weight_machine_enable:', settings ? settings.hardware_weight_machine_enable : 'N/A');

    console.log('2. WeightBridge availability:');
    console.log('   - window.WeightBridge exists:', !!window.WeightBridge);
    console.log('   - window.electronAPI exists:', !!window.electronAPI);
    if (window.WeightBridge) {
        console.log('   - WeightBridge.isAvailable():', window.WeightBridge.isAvailable());
    }
    console.log('===========================================');

    if (settings && settings.hardware_weight_machine_enable) {
        // Show weight button in search area
        $('#sales_read_weight_btn').show();

        // Check if running in Electron
        if (window.WeightBridge && window.WeightBridge.isAvailable()) {
            console.log('Weight machine integration active (Electron)');

            // Show weight machine container with live display
            $('#weight_machine_container').show();

            // Start live weight monitoring
            if (window.WeightBridge.startMonitoring) {
                window.WeightBridge.startMonitoring(function (weight) {
                    if (weight === null || weight === undefined || !Number.isFinite(weight)) {
                        $('#live_weight_value').text('---');
                        $('#live_weight_display').css({ background: '#f0f0f0', color: '#333' });
                        return;
                    }
                    if (weight !== null && weight !== undefined && !isNaN(weight)) {
                        $('#live_weight_value').text(weight.toFixed(3));
                        // Change color based on weight
                        if (weight > 0) {
                            $('#live_weight_display').css('background', '#d4edda');
                            $('#live_weight_display').css('color', '#155724');
                        } else {
                            $('#live_weight_display').css('background', '#f0f0f0');
                            $('#live_weight_display').css('color', '#333');
                        }
                    }
                });
                console.log('Live weight monitoring started');
            }
        } else {
            console.log('Weight machine enabled but WeightBridge not available');
            console.log('window.WeightBridge:', window.WeightBridge);
            console.log('window.electronAPI:', window.electronAPI);
        }
    } else {
        // Hide the weight buttons and container
        $('#sales_read_weight_btn').hide();
        $('#weight_machine_container').hide();
    }
};

// Initialize on page load
$(document).ready(function () {
    if ($('#sales_new').length) {
        PosnicPro.sales.initWeightMachine();
    }

    // Intercept Print Receipt clicks on the new sale success panel so that
    // we invoke the existing print logic directly instead of navigating to
    // the #/sales/{id}/print route (which would otherwise send the user to
    // the Sales History page after printing).
    $(document).on('click', '.printSalesReceipt', function (e) {
        var $btn = $(this);
        var saleId = $btn.data('sale-id');

        // If we have a valid sale id and the view.printSale function is
        // available, handle printing in-place and prevent hash navigation.
        if (saleId &&
            window.PosnicPro &&
            PosnicPro.sales &&
            PosnicPro.sales.view &&
            typeof PosnicPro.sales.view.printSale === 'function') {
            e.preventDefault();
            PosnicPro.sales.view.printSale(saleId, 'sale');
        }
        // If anything above is missing, we intentionally fall through and
        // let the browser follow the href (#/sales/{id}/print) so that
        // existing deep links and non-JS environments still behave.
    });
});

console.log('Weight machine integration loaded in sales.js');

// Function to open register from sales page modal
PosnicPro.sales.openRegisterFromSales = function () {
    return PosnicPro.users.submitSelectedRegister($('#sales_choose_register_model'), function (response) {
        PosnicPro.sales.registerCheckId = (PosnicPro.sales.registerCheckId || 0) + 1;
        $('#salesRegisterModal').modal('hide');
        if (response.message) PosnicPro.alert('success', response.message);
    });
};

/* ---- Quotation editor wiring (Q2): state follows every keystroke ---- */
$(document).on('change', '#qe_pricing_mode', function () {
    var ed = PosnicPro.quotes._ed;
    if (!ed) { return; }
    var mode = $(this).val();
    var adjusted = ed.lines.some(function (l) { return Number(l.dval) > 0 || Number(l.markup_percent) > 0; }) || Number($('#qe_disc_value').val()) > 0;
    if (adjusted && !window.confirm(PosnicPro.i18n.t('lang_quote_change_pricing_confirm', 'Changing pricing mode clears the current discounts and markups. Base prices stay unchanged. Continue?'))) {
        $(this).val(ed.pricing_mode); return;
    }
    ed.pricing_mode = mode;
    ed.lines.forEach(function (l) { l.dtype = ''; l.dval = ''; l.markup_percent = 0; });
    $('#qe_disc_type,#qe_disc_value').val('');
    PosnicPro.quotes.edRender();
});
$(document).on('change', '#qe_show_markup', function () {
    if (PosnicPro.quotes._ed) {
        PosnicPro.quotes._ed.show_markup = $(this).prop('checked');
        PosnicPro.quotes.edRecalc();
    }
});
$(document).on('input change', '#qe_lines input, #qe_lines select', function () {
    var i = $(this).closest('tr').data('i');
    var ed = PosnicPro.quotes._ed;
    if (!ed || !ed.lines[i]) { return; }
    var l = ed.lines[i];
    var $t = $(this);
    if ($t.hasClass('qe-l-name')) { l.item_name = $t.val(); }
    else if ($t.hasClass('qe-l-desc')) { l.description = $t.val(); }
    else if ($t.hasClass('qe-l-qty')) { l.qty = $t.val(); }
    else if ($t.hasClass('qe-l-price')) { l.unit_price = $t.val(); }
    else if ($t.hasClass('qe-l-dtype')) { l.dtype = $t.val(); }
    else if ($t.hasClass('qe-l-dval')) { l.dval = $t.val(); }
    else if ($t.hasClass('qe-l-markup')) { l.markup_percent = $t.val(); }
    PosnicPro.quotes.edRecalc();
});
$(document).on('change', '#qe_lines .qe-l-taxsel', function () {
    var i = $(this).closest('tr').data('i');
    var ed = PosnicPro.quotes._ed;
    if (!ed || !ed.lines[i]) { return; }
    var $opt = $(this).find('option:selected');
    ed.lines[i].tax_value = Number($opt.val()) || 0;
    ed.lines[i].tax_name = $opt.data('name') || '';
    if (!ed.lines[i].tax_type) { ed.lines[i].tax_type = 'inclusive'; }
    if (!(Number($opt.val()) > 0)) { ed.lines[i].tax_type = ''; }
    PosnicPro.quotes.edRender();
});
$(document).on('click', '#qe_lines .qe-l-taxflip', function () {
    var i = $(this).closest('tr').data('i');
    var ed = PosnicPro.quotes._ed;
    if (!ed || !ed.lines[i]) { return; }
    ed.lines[i].tax_type = ed.lines[i].tax_type === 'exclusive' ? 'inclusive' : 'exclusive';
    PosnicPro.quotes.edRender();
});
$(document).on('click', '#qe_lines .qe-l-del', function () {
    var i = $(this).closest('tr').data('i');
    if (PosnicPro.quotes._ed) { PosnicPro.quotes._ed.lines.splice(i, 1); PosnicPro.quotes.edRender(); }
});
$(document).on('input change', '#qe_charges input, #qe_charges select', function () {
    var i = $(this).closest('.qe-charge').data('i');
    var ed = PosnicPro.quotes._ed;
    if (!ed || !ed.charges[i]) { return; }
    var c = ed.charges[i];
    var $t = $(this);
    if ($t.hasClass('qe-c-name')) { c.name = $t.val(); }
    else if ($t.hasClass('qe-c-type')) { c.type = $t.val(); }
    else if ($t.hasClass('qe-c-val')) { c.value = $t.val(); }
    else if ($t.hasClass('qe-c-sign')) { c.sign = Number($t.val()); }
    PosnicPro.quotes.edRecalc();
});
$(document).on('click', '#qe_charges .qe-c-del', function () {
    var i = $(this).closest('.qe-charge').data('i');
    if (PosnicPro.quotes._ed) { PosnicPro.quotes._ed.charges.splice(i, 1); PosnicPro.quotes.edRender(); }
});

$(document).on('click', '.qe-valid-chip', function () {
    var days = Number($(this).data('days')) || 7;
    var d = new Date(Date.now() + days * 86400000);
    $('#qe_valid_until').val(d.toISOString().slice(0, 10));
    $('.qe-valid-chip').removeClass('btn-primary').addClass('btn-secondary-rgba');
    $(this).removeClass('btn-secondary-rgba').addClass('btn-primary');
    PosnicPro.quotes.edRecalc();
});
$(document).on('input', '#qe_valid_until', function () {
    $('.qe-valid-chip').removeClass('btn-primary').addClass('btn-secondary-rgba');
});
$(document).on('input change', '#qe_disc_type, #qe_disc_value, #qe_cust_name, #qe_cust_phone, #qe_cust_email, #qe_cust_gstin, #qe_cust_address, #qe_payment, #qe_bank, #qe_terms, #qe_notes, #qe_valid_until', function () {
    PosnicPro.quotes.edRecalc();
});
$(function () {
    if (!$.fn.autocomplete) { return; }
    $('#qe_item_search').autocomplete({
        deferRequestBy: 120,
        lookup: function (query, done) {
            PosnicPro.get({ url: 'items/getOnlineItemsAjaxList', data: 'query=' + encodeURIComponent(query) + '&type=normal' }, function (response) {
                var suggestions = [];
                ((response && response.suggestions) || []).forEach(function (d) {
                    suggestions.push({ value: d.item_name || d.value || '', data: d });
                });
                done({ suggestions: suggestions });
            });
        },
        onSelect: function (s2) {
            $('#qe_item_search').val('');
            var d = s2.data || {};
            var id = d.item_id || d.id;
            if (id) { PosnicPro.quotes.edAddItem(String(id), d.item_name || d.name || s2.value || ''); }
        },
        autoSelectFirst: true,
        triggerSelectOnValidInput: false
    });
    $('#qe_cust_search').autocomplete({
        deferRequestBy: 120,
        lookup: function (query, done) {
            PosnicPro.get({ url: 'customers/getCustomersAjaxList', data: 'query=' + encodeURIComponent(query) }, function (response) {
                var suggestions = [];
                ((response && response.suggestions) || []).forEach(function (d) {
                    suggestions.push({ value: d.name || '', data: d });
                });
                done({ suggestions: suggestions });
            });
        },
        onSelect: function (s2) {
            var d = s2.data || {};
            $('#qe_cust_search').val('');
            if (PosnicPro.quotes._ed) { PosnicPro.quotes._ed.customer_id = String(d.id || ''); }
            $('#qe_cust_name').val(d.name || '');
            $('#qe_cust_phone').val(d.phone || '');
            $('#qe_cust_email').val(d.email || '');
            $('#qe_cust_gstin').val(d.gst_number || '');
            $('#qe_cust_address').val(d.address || '');
            PosnicPro.quotes.edRecalc();
        },
        autoSelectFirst: true,
        triggerSelectOnValidInput: false
    });
});

/* The quotation editor uploads the same branch signature as the designer. */
$(document).on('change', '#qe_sig_file', function () {
    var file = this.files && this.files[0], input = this, branchId = PosnicPro.branchSignature.activeBranch();
    if (!file) return;
    $(input).prop('disabled', true);
    PosnicPro.branchSignature.readFile(file).then(function (value) {
        return PosnicPro.branchSignature.save(branchId, value);
    }).then(function () {
        PosnicPro.alert('success', PosnicPro.i18n.t('lang_signature_saved_shared', 'Signature saved for this branch.'));
    }).catch(function (error) {
        PosnicPro.alert('error', error.message);
    }).finally(function () { $(input).val('').prop('disabled', false); });
});

/*
 * Paper choice at print time (owner: "Print recept i would like to have
 * thermal as well a4 option based user preference"). The main button follows
 * the shop's Print Type setting; these two override it for one print without
 * changing the setting, because the choice is usually per customer - a walk-in
 * wants the roll, a business customer wants the A4 invoice for their books.
 */
$(document).on('click', '#print_receipt_a4, #print_receipt_thermal', function () {
    var id = $('.printSalesReceipt').data('sale-id');
    if (!id) { return; }
    var layout = (this.id === 'print_receipt_a4') ? 'a4' : 'standard';
    var view = PosnicPro.sales.view;
    if (!view || !view.printSale) { return; }
    // the chosen paper decides which template must be present, so set it
    // before asking for the templates, then print once they are there
    view._layoutOverride = layout;
    view._ensurePrintTemplates(function () {
        view.printSale(id, 'sale', false, layout);
    });
});

/* The completed sale returns after the configured delay. Interaction pauses
 * a countdown; successful printing starts it again. Zero returns immediately. */
/* Preview the configured print document with the current cart. */
PosnicPro.sales.showRecordedTip = function (amount, digits) {
    const note = $('.recorded-sale-tip');
    if (!amount) { note.remove(); return; }
    if (!note.length) {
        $('<small class="recorded-sale-tip d-block"></small>').appendTo('#pay_hide');
        $('<div class="recorded-sale-tip text-center"></div>').insertBefore('#tender_receipt_preview');
    }
    const label = $('.sale-tip-wrap .lang_tip_title').first().text().trim() || 'Tip';
    $('.recorded-sale-tip').text(label + ' +' + amount.toFixed(digits));
};

PosnicPro.sales.renderTenderReceiptPreview = function () {
    PosnicPro.tenderReceipt.show();
};

PosnicPro.sales.saleDoneTimer = {
    _timer: null,
    _card: function () { return $('#newsalespage .sale-done-card'); },

    start: function () {
        var self = PosnicPro.sales.saleDoneTimer;
        self.stop();

        var $card = self._card();
        var $drawer = $card.closest('#infobar-settings-sidebar-tender-details');
        var route = window.location.hash;
        if (!$card.length || ($drawer.length && !$drawer.hasClass('sidebarview'))) { return; }
        // The tender input is now hidden. A fresh Enter can start the next sale.
        var nextSale = $('#newsalespage .sale-done-primary:visible').get(0);
        if (nextSale && $('#infobar-settings-sidebar-tender-details').hasClass('sidebarview') &&
            !$('.modal.show, .swal2-modal').filter(':visible').length &&
            (document.activeElement === document.body || document.activeElement.id === 'tendered_amount' ||
                $(document.activeElement).closest('#tenderpage').length)) {
            nextSale.focus({ preventScroll: true });
        }
        var seconds = PosnicPro.saleRedirectSeconds();

        /*
         * Somebody who asked for reduced motion gets no ring, and the ring is
         * the only warning this card gives. Closing anyway would make it
         * vanish with no notice at all - the exact surprise the ring exists to
         * prevent - so for them the card simply waits to be dismissed.
         */
        if (seconds > 0 && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            return;
        }

        /* One sale, one countdown. Without this a second sale completing
           while the first card was open would leave two timers running and
           the card would close early, which looks exactly like a bug. */
        /*
         * The countdown is ONE line along the top now. The old version ran a
         * ring around the whole card - "whole box animation going. instead
         * top side itself enough" - and it is right: four animated edges
         * read as the card doing something, one shrinking line reads as
         * time. Pure CSS (the is-closing class starts the keyframe, the
         * variable sets its pace), so removing the class is the whole stop.
         */
        $card.get(0).style.setProperty('--sale-done-secs', seconds + 's');
        $card.removeClass('is-held is-closing');
        /* next frame, so a back-to-back sale restarts the animation */
        void $card.get(0).offsetWidth;
        $card.addClass('is-closing');

        var timer = self._timer = window.setTimeout(function () {
            if (timer !== self._timer) return;
            self._timer = null;
            /* Only if the card is still the thing on screen. Navigating away
               during the countdown must not drag the shop back here. */
            $card.removeClass('is-closing');
            // A closed drawer can still have dimensions. Never dispatch a click
            // into the next visit to the same route or another transaction.
            if (window.location.hash !== route || self._card().get(0) !== $card.get(0) ||
                ($drawer.length && !$drawer.hasClass('sidebarview')) ||
                !$('#newsalespage').is(':visible') || !nextSale || !nextSale.isConnected) return;
            /* The same path the button takes, rather than a second way to
               start a sale that could drift away from the first. */
            nextSale.click();
        }, seconds * 1000);
    },

    /* Called by every interaction. Idempotent on purpose - mouseenter and
       focusin both fire for a keyboard user reaching the same button. */
    hold: function () {
        var self = PosnicPro.sales.saleDoneTimer;
        if (!self._timer) { return; }
        self.stop();
        self._card().addClass('is-held');
    },

    stop: function () {
        var self = PosnicPro.sales.saleDoneTimer;
        if (self._timer) { window.clearTimeout(self._timer); self._timer = null; }
        self._card().removeClass('is-closing');
    }
};

/*
 * What counts as the cashier using this card: A CLICK, and nothing less.
 *
 * This is the third definition, and each predecessor died the same death.
 * Hover-anywhere cancelled on the frame the panel appeared (it opens under
 * the cursor that just pressed Complete). Movement-over-12px then failed on
 * EVERY SALE AFTER THE FIRST - the owner: "sales auto close stuff also only
 * first time only" - because on the first sale the hand is still, watching,
 * and on the next it is already travelling back from the button; the first
 * post-open twitch crossed the threshold and silently held the card forever.
 *
 * Presence is not intent. Movement is not intent either. A CLICK is - the
 * owner's own rule: "if click anywhere then cancel that close otherwise just
 * close it." Typing and tabbing keep counting too (a keyboard user's click).
 * The two buttons that ARE actions stay out of it: the primary starts the
 * new sale itself, and the close X must CLOSE, never hold - see below.
 *
 * Delegated, because the sale page rebuilds this markup.
 */
$(document).on('mousedown touchstart', '#newsalespage', function (e) {
    if ($(e.target).closest('.sale-done-primary, .infobar-tender-close').length) { return; }
    PosnicPro.sales.saleDoneTimer.hold();
});
$(document).on('focusin keydown', '#newsalespage', function (e) {
    if ($(e.target).closest('.sale-done-primary, .infobar-tender-close').length) { return; }
    PosnicPro.sales.saleDoneTimer.hold();
});
/*
 * The close X is a DECISION, not a pause. Owner: "dont ignore close button
 * close. if user click close button then it needs to close and new sale."
 * The X lives in the sidebar head above the card; its own handler only slid
 * the sidebar away, leaving the finished sale's state behind it. When the
 * done card is what the X is closing, closing means the same thing the
 * countdown means: this sale is over, bring the next one. The primary's own
 * click is left alone - it IS that path.
 */
$(document).on('click', '.infobar-tender-close', function () {
    if (!$('#newsalespage').is(':visible')) { return; }
    if ($(this).hasClass('sale-done-primary')) { return; }
    PosnicPro.sales.saleDoneTimer.stop();
    var primary = $('#newsalespage .sale-done-primary').get(0);
    if (primary) { primary.click(); }
});

// The next transaction starts at product search, including when the route
// is already /sales/new and the router therefore does not run again.
$(document).on('click', '#newsalespage .sale-done-primary', function () {
    PosnicPro.sales.saleDoneTimer.stop();
    PosnicPro.sales._focusAfterCompletedSale = true;
    window.setTimeout(function () {
        var input = document.getElementById('sales_new_item_name');
        if (!input || !$(input).is(':visible') || input.disabled ||
            $('.modal.show, .swal2-modal').filter(':visible').length ||
            $('#infobar-settings-sidebar-tender-details').hasClass('sidebarview')) return;
        if (document.activeElement && document.activeElement !== document.body &&
            /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) &&
            document.activeElement !== input && document.activeElement.id !== 'tendered_amount' &&
            !document.activeElement.closest('#infobar-settings-sidebar-tender-details')) return;
        input.focus({ preventScroll: true });
    }, 0);
});

$(document).on('click', '#sales_list_rows tr.sales-row', function (event) {
    var origin = event.originalEvent?.detail === 0 && this.contains(document.activeElement) ? document.activeElement : null;
    PosnicPro.sales.openDoc($(this).data('id'), origin);
});
$(document).on('keydown', '#sales_split', function (event) {
    if (event.key !== 'Escape' || event.isDefaultPrevented() || event.originalEvent?.isComposing ||
        !PosnicPro.sales._openDocId || !$(this).hasClass('saleshist-split') ||
        $(event.target).closest('input,textarea,select,[contenteditable],.dropdown-menu,dialog,.modal').length ||
        $(this).find('.dropdown-menu.show').length) return;
    event.preventDefault();
    event.stopPropagation();
    PosnicPro.sales.closeDoc(true);
});

// Select checkout numbers for immediate replacement by touch or keyboard.
$(document).on('focusin click', '#sales_new input[name="addSalesLineItemQty"], #sale_line_edit input[type="number"]', function () {
    var input = this;
    setTimeout(function () {
        if (document.activeElement === input && !input.disabled && !input.readOnly) input.select();
    }, 0);
});


// Poll only the displayed page, including an empty catalogue. Category,
// parked and recent views share the container but replace the shelf node.
PosnicPro.sales.shelfVisible = function (shelf) {
    return shelf && shelf === PosnicPro.sales._visibleShelf && !document.hidden &&
        shelf.branch === PosnicPro.local.get('branch_id_set') &&
        shelf.node && shelf.node === $('#sales_new:visible #sales_new_productList:visible #item-lists')[0] &&
        !PosnicPro.sales.itemsMenu.variantPop._gid;
};

(function () {
    function refreshShelf() {
        var sales = PosnicPro.sales;
        var shelf = sales._visibleShelf;
        if (!sales.shelfVisible(shelf) || shelf.pending) return;
        sales.itemCache._map = {};
        shelf.pending = true;
        sales.itemsMenu.onlineProductList(shelf.category, shelf.offset, true);
    }
    setInterval(refreshShelf, 15000);
    window.addEventListener('focus', refreshShelf);
    window.addEventListener('online', refreshShelf);
    document.addEventListener('visibilitychange', refreshShelf);
})();

$(window).on('focus.saleDrawer', function () {
    if (window.location.hash === '#/sales/new') PosnicPro.sales.refreshDrawer();
});
$(document).on('click', '#sale_open_drawer', function () { PosnicPro.sales.openDrawer(); });

// The bottom corner belongs to the amount due on both sale and return.
// Move the actual controls so the shell keeps its permissions, events and menus.
$(function () {
    const sale = document.getElementById('sales_new');
    const header = sale?.querySelector('.sale-header-time');
    if (!header || header.dataset.toolsReady || !window.MutationObserver) return;
    header.dataset.toolsReady = 'true';
    // The phone shell clears toggle-menu because it means an open drawer there.
    // Restore the sale rail only on re-entry, leaving manual desktop toggles alone.
    const rail = document.querySelector('.leftbar');
    const tender = document.getElementById('infobar-settings-sidebar-tender-details');
    window.matchMedia?.('(min-width: 768px)')?.addEventListener?.('change', event => {
        if (!event.matches || !sale.getClientRects().length) return;
        // The drawer can pass beneath a stationary pointer while shrinking.
        // Reuse the payment guard until the operator interacts with the rail.
        if (rail && tender && !rail.contains(document.activeElement)) rail.classList.add('sale-rail-resting');
        PosnicPro.collapseMenuForWorkspace();
    });
    if (rail && tender) {
        // Closing payment by keyboard should not expand the rail under an idle mouse.
        const resumeRail = () => rail.classList.remove('sale-rail-resting');
        new window.MutationObserver(() => {
            if (!tender.classList.contains('sidebarview')) return;
            rail.classList.add('sale-rail-resting');
            // Bootstrap appends open hints to body, outside the hidden rail.
            if ($.fn.tooltip) $(rail).find('[data-toggle="tooltip"][aria-describedby]').tooltip('hide');
        }).observe(tender, {attributes:true, attributeFilter:['class']});
        for (const event of ['pointermove', 'pointerdown', 'focusin']) rail.addEventListener(event, resumeRail);
    }
    const ids = ['ai-assist-launch', 'posnic-desktop-fab'];
    const historyPage = document.getElementById('sales');
    const historyTools = historyPage?.querySelector('.sales-history-tools');
    const settingsPage = document.getElementById('settings');
    // Both pages use the Settings heading. Keep the bottom of the cash
    // history clear for amounts and reversal controls.
    const dockedPanes = Array.from(settingsPage?.querySelectorAll('#v-pills-general, #v-pills-cashregister') || []);
    const heading = settingsPage?.querySelector('.settings-page-heading');
    const settingsTools = heading && document.createElement('div');
    if (settingsTools) {
        settingsTools.className = 'settings-heading-tools';
        heading.append(settingsTools);
    }
    function alignTools() {
        const visible = !sale.hidden && sale.style.display !== 'none';
        if (!visible) rail?.classList.remove('sale-rail-resting');
        const target = visible ? header :
            historyTools && !historyPage.hidden && historyPage.style.display !== 'none' ? historyTools :
            settingsTools && !settingsPage.hidden && settingsPage.style.display !== 'none' &&
                dockedPanes.some(pane => pane.classList.contains('active')) ? settingsTools : document.body;
        for (const id of ids) {
            const control = document.getElementById(id);
            if (!control || control.parentNode === target) continue;
            // Leave controls owned by other modules alone.
            if (![document.body, header, historyTools, settingsTools].includes(control.parentNode)) continue;
            if (target === document.body) target.append(control);
            else target.insertBefore(control, target.querySelector('#posnic-desktop-fab'));
        }
    }
    const observer = new window.MutationObserver(records => {
        if (records.some(record => record.target === sale || record.target === historyPage ||
            record.target === settingsPage || dockedPanes.includes(record.target) ||
            Array.from(record.addedNodes).some(node => ids.includes(node.id)))) alignTools();
    });
    for (const pane of dockedPanes) observer.observe(pane, {attributes:true, attributeFilter:['class']});
    for (const view of [sale, historyPage, settingsPage]) {
        if (view) observer.observe(view, {attributes:true, attributeFilter:['style','hidden']});
    }
    observer.observe(document.body, {childList:true});
    alignTools();
});
