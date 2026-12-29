PosnicPro.registers = {
    addLineTable: [],
    // Cash Register lives under Config > Modules now (user call): the old
    // #/registers route lands on Config with the Cash Register pane active.
    canShowPane: function () {
        // Closing an existing shift must remain possible after switching off.
        return PosnicPro.shiftWidget._setting('cash_register_enable', true) ||
            PosnicPro.local.get('userRegisterStatus') === 'Open';
    },
    showDataTablePage: function () {
        // Use the same gate and single tab initializer as the Settings link.
        PosnicPro.settings.openSection('cashregister');
    },
    paneInit: function () {
        if (PosnicPro.sales) PosnicPro.sales.registerCheckId = (PosnicPro.sales.registerCheckId || 0) + 1;
        $('#salesRegisterModal').modal('hide');
        $('#hide_show_cashbutton').hide();
        $('#cash_button_amount').hide();
        PosnicPro.users.registerMenuDetails();
        $('#user_name').html(PosnicPro.local.get('username'));
        $('#cash_outbutton_amount').hide();
    },
    /*
     * The branch's registers and who holds each, at a glance - the page used
     * to show NOTHING unless you were mid-open or mid-close. Reuses the
     * annotated register list; pass data when a caller already fetched it.
     */
    renderOverview: function (data, missingLocalSession) {
        var register = PosnicPro.registers;
        var branch = PosnicPro.local.get('branch_id_set');
        var request = register._overviewRequest = (register._overviewRequest || 0) + 1;
        if (register._overviewBranch !== branch) {
            register._overviewRows = [];
            $('#register_overview_body').html('');
            $('#register_overview_branch').text('');
        }
        var paint = function (d) {
            if (register._overviewRequest !== request || branch !== PosnicPro.local.get('branch_id_set')) return;
            register._overviewBranch = branch;
            var rows = (d && d.register_data) || [];
            PosnicPro.registers._overviewRows = rows;
            $('#register_overview_branch').text(
                PosnicPro.local.get('branchname') ? ' — ' + PosnicPro.local.get('branchname') : '');
            var session = PosnicPro.local.get('cash_register_id');
            var activeRow = !missingLocalSession && session && PosnicPro.local.get('userRegisterStatus') === 'Open' &&
                rows.find(function (row) {
                    return row.in_use && row.in_use_by_me && !row.read_only && row.resume_required === false &&
                        row.resume_session_id === session && String(row.register_id) === String(PosnicPro.local.get('register_id'));
                });
            var html = '';
            for (var i = 0; i < rows.length; i++) {
                var r = rows[i];
                var status, action = '';
                if (r.read_only) {
                    status = '<span class="register-replica"><i class="feather icon-lock" aria-hidden="true"></i>' +
                        $('<span>').text(PosnicPro.i18n.t('lang_read_only', 'Read only')).html() + '</span> ' +
                        $('<bdi>').text(r.in_use_by || '').prop('outerHTML');
                } else if (r.in_use && r.in_use_by_me) {
                    status = '<span class="badge badge-success"><lang class="lang_open_your_session">Open, your session</lang></span>';
                    // Two drawers can belong to this operator. Only the exact
                    // local session receives the next sale. Resume goes through
                    // the same server ownership and session checks as login.
                    if (r === activeRow) {
                        status = '<span class="badge badge-success"><lang class="lang_current">Current</lang></span>';
                    } else if ((activeRow && r.resume_session_id) || r.resume_required !== false ||
                            PosnicPro.local.get('userRegisterStatus') !== 'Open' ||
                            (missingLocalSession && r.resume_session_id)) {
                        action = '<lang class="lang_resume">Resume</lang>';
                    }
                } else if (r.in_use) {
                    status = '<span class="badge badge-warning"><lang class="lang_open">Open</lang> · <bdi>' +
                        $('<span>').text(r.in_use_by || '—').html() + '</bdi></span>';
                } else {
                    status = '<span class="badge badge-light"><lang class="lang_closed">Closed</lang></span>';
                    action = '<lang class="lang_open">Open</lang>';
                }
                var nameId = 'register-overview-name-' + i;
                var actionId = 'register-overview-action-' + i;
                if (action) {
                    action = '<button type="button" class="btn btn-sm register-open-btn" data-idx="' + i +
                        '" id="' + actionId + '" aria-labelledby="' + actionId + ' ' + nameId + '">' +
                        action + '</button>';
                }
                html += (r === activeRow ? '<tr aria-current="true">' : '<tr>') +
                    '<td>' + (i + 1) + '</td><th scope="row" id="' + nameId + '"><bdi>' +
                    $('<span>').text(r.register_name).html() + '</bdi></th><td>' + status +
                    '</td><td class="text-right">' + action + '</td></tr>';
            }
            if (!html) {
                html = '<tr><td colspan="4" class="text-muted"><lang class="lang_no_registers_configured_for_this_branch_ad">No registers configured for this branch - add them in Settings &gt; Branch.</lang></td></tr>';
            }
            $('#register_overview_body').html(html);
        };
        if (data && data.register_data) { paint(data); return; }
        PosnicPro.get({
            url: 'branches/userRegisterBranchSelect',
            data: { id: PosnicPro.local.get('branch_id_set') }
        }, function (response) {
            if (response.type === 'success') paint(response.data);
        }, function () { /* the page's other cards still render */ });
    },

    /* Row's Open/Resume button -> ask for the float -> open. */
    promptOpen: function (idx) {
        if (PosnicPro.registers.openPending) return;
        if (PosnicPro.registers._overviewBranch !== undefined &&
            PosnicPro.registers._overviewBranch !== PosnicPro.local.get('branch_id_set')) {
            PosnicPro.registers.renderOverview();
            return;
        }
        var r = (PosnicPro.registers._overviewRows || [])[idx];
        if (!r) return;
        if (r.read_only || (r.in_use && (!r.in_use_by_me || !r.resume_session_id))) {
            PosnicPro.registers.renderOverview();
            return;
        }
        PosnicPro.registers._openTarget = r;
        PosnicPro.registers._openBranch = PosnicPro.local.get('branch_id_set');
        $('#register_open_float').closest('.form-group').toggle(!r.in_use);
        $('#register_open_modal .lang_registeredopen').toggle(!r.in_use);
        $('#register_open_modal .register-resume').toggle(!!r.in_use);
        $('#register_open_name').attr('dir', 'auto').text(r.register_name);
        $('#register_open_float').val('0.00').triggerHandler('input.openingFloat');
        var dialog = $('#register_open_modal');
        var opener = document.activeElement;
        var confirm = dialog.find('.modal-footer .btn-primary');
        dialog.attr('aria-labelledby', 'register-open-heading')
            .off('.registerOpening')
            .on('keydown.registerOpening', function (event) {
                if (event.key !== 'Enter' || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
                    event.isComposing || (event.originalEvent && event.originalEvent.isComposing)) return;
                if (event.repeat || (event.originalEvent && event.originalEvent.repeat) || PosnicPro.registers.openPending) {
                    event.preventDefault();
                    event.stopPropagation();
                    return;
                }
                if (event.target.id !== 'register_open_float') return;
                event.preventDefault();
                event.stopPropagation();
                if (PosnicPro.users.readOpeningFloat($(event.target)) !== null) confirm.trigger('focus');
            })
            .on('hide.bs.modal.registerOpening', function (event) {
                if (PosnicPro.registers.openPending) event.preventDefault();
            })
            .one('shown.bs.modal', function () {
                if (r.in_use) dialog.find('.modal-footer .btn-primary').trigger('focus');
                else $('#register_open_float').trigger('focus').trigger('select');
            })
            .one('hidden.bs.modal', function () {
                dialog.off('.registerOpening');
                if (PosnicPro.registers._openTarget === r) PosnicPro.registers._openTarget = null;
                if (opener && opener.isConnected && opener.classList.contains('register-open-btn')) opener.focus();
            });
        dialog.find('.modal-title').attr('id', 'register-open-heading');
        dialog.modal('show');
    },
    confirmOpen: function () {
        var r = PosnicPro.registers._openTarget;
        var branch = PosnicPro.registers._openBranch;
        if (!r || branch !== PosnicPro.local.get('branch_id_set') || PosnicPro.registers.openPending) return false;
        var opening = r.in_use ? 0 : PosnicPro.users.readOpeningFloat($('#register_open_float'));
        if (opening === null) return false;
        var dialog = $('#register_open_modal');
        function setPending(pending) {
            PosnicPro.registers.openPending = pending;
            dialog.attr('aria-busy', String(pending)).find('button, #register_open_float').prop('disabled', pending);
        }
        setPending(true);
        var params = {
            method: 'POST',
            url: 'registers/registerAdd',
            timeout: 20000,
            quietStatuses: [400, 403, 409],
            data: JSON.stringify({
                register_name: r.register_name,
                register_Id: r.register_id,
                resume_session_id: r.in_use ? r.resume_session_id : undefined,
                opening_float: opening
            })
        };
        PosnicPro.request(params, function (response) {
            setPending(false);
            if (branch !== PosnicPro.local.get('branch_id_set')) return dialog.modal('hide');
            if (response.type === 'success') {
                $('#register_open_modal').modal('hide');
                db.currentregister.put({id: '1', register_id: r.register_id,
                    register_name: r.register_name, register_status: 'open'});
                // Session locking: the server only accepts sales from the
                // session THIS open created - set every local the sale
                // payload reads, exactly like the login-path open does.
                PosnicPro.local.set('cash_register_id', response.data);
                PosnicPro.local.set('register_id', r.register_id);
                PosnicPro.local.set('register_name', r.register_name);
                PosnicPro.local.set('userRegisterStatus', 'Open');
                PosnicPro.local.set('hourAlertregister', 'false');
                PosnicPro.users.registerMenuDetails();
                PosnicPro.alert(response.type, response.message);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            setPending(false);
            if (branch !== PosnicPro.local.get('branch_id_set')) return dialog.modal('hide');
            var detail = xhr.responseJSON && xhr.responseJSON.data;
            if (!r.in_use && xhr.status === 400 && detail && detail.field === 'opening_float') {
                PosnicPro.users.openingFloatError($('#register_open_float'), detail.digits);
                return;
            }
            $('#register_open_modal').modal('hide');
            PosnicPro.registers.renderOverview();
            PosnicPro.alert('error', PosnicPro.users.registerOpenFailure(xhr));
        });
        return false;
    },

    showDelete: function (id) {
        PosnicPro.deleteTableRowData(id, 'registers');
    },
    showDetails: function (id) {
        var loader = $(".loader-view-register");
        loader.find(".loadingSpinner:first").remove();
        PosnicPro.showViewModal('registers');
        PosnicPro.registers.viewRegister(id);
    },
    /*To display the registers details form*/
    viewRegister: function (id) {
        var loader = $(".loader-view-register");
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        $('#registers_view').modal('show');
        PosnicPro.get('registers/' + id, function (response) {
            if (response.type === 'success') {
                var data = response.data;
                PosnicPro.record_id = id;
                $('#register_view_name').text(data.register_name);
                $('#register_view_amount').text(data.register_amount.toFixed(2));
                $('#register_view_branch_name').text(data.branch_name);
                $('#register_view_sale_id').text(data.sales_id);
                var updateDate = PosnicPro.convertDate(data.date);
                $('#register_view_date').text(updateDate);
                $('#register_view_created_by').text(data.created_by);
                loader.find(".loadingSpinner:first").remove();
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        });

    },
    deleteSelectedRegisters: function () {
        PosnicPro.deleteTableData(PosnicPro.registers_checkbox, 'registers');
    },

    // The service enforces this permission for both entries and reversals.
    canMoveCash: function () {
        return typeof PosnicPro.posCan === 'function' && PosnicPro.posCan('cash_in_out');
    },
    // Only a rejected close supplies a previous review. Keep it out of storage
    // and compare only within the same operator, shift and currency.
    showTallyChanges: function (previous, current, focus) {
        $('.register-tally-changes').remove();
        if (!previous || previous.scope !== current.scope) return;
        var panel = $('<div class="register-tally-changes" tabindex="-1" role="group"></div>');
        var amount = function (value) {
            return value == null ? '—' : value.toFixed(current.digits);
        };
        var fields = {
            expected: PosnicPro.i18n.t('lang_expected', 'Expected'),
            counted: PosnicPro.i18n.t('lang_counted', 'Counted')
        };
        new Set([...current.rows.keys(), ...previous.rows.keys()]).forEach(function (method) {
            var before = previous.rows.get(method);
            var after = current.rows.get(method);
            Object.keys(fields).forEach(function (field) {
                var oldValue = before ? before[field] : null;
                var newValue = after ? after[field] : null;
                if (oldValue === newValue) return;
                var line = $('<div>').appendTo(panel);
                $('<bdi>').text((after || before).name).appendTo(line);
                $('<span>').text(fields[field]).appendTo(line);
                var change = $('<bdi dir="ltr">').appendTo(line);
                $('<del>').text(amount(oldValue)).appendTo(change);
                change.append(' → ');
                $('<strong>').text(amount(newValue)).appendTo(change);
            });
        });
        if (!panel.children().length) return;
        panel.attr('aria-label', PosnicPro.i18n.t('lang_payment_tally', 'Payment Tally'));
        panel.insertBefore($('#payment_tally_tbody').closest('.table-responsive'));
        if (focus && panel[0].isConnected && !document.querySelector('.modal.show')) {
            panel[0].focus({ preventScroll: true });
            if (panel[0].scrollIntoView) panel[0].scrollIntoView({ block: 'center' });
        }
    },

    cashReportRegister: function (id, movement, previousReview) {
        $('.register-tally-changes').remove();
        var branch = PosnicPro.local.get('branch_id_set');
        var requestId = (PosnicPro.registers.reportRequestId || 0) + 1;
        PosnicPro.registers.reportRequestId = requestId;
        PosnicPro.registers.notePending = false;
        var editor = document.getElementById('register-note-dialog');
        if (editor && editor.open) editor.close();
        function clearReview() {
            $('#close_cash_edit,#apply_register_count').off('.closeCash');
            $('#close_reason_required').prop('hidden', true);
            $('#register_close_reason').removeAttr('aria-required aria-invalid').off('.closeCash');
            $('#close_cash_review').prop('hidden', true).find('bdi').text('—');
        }
        clearReview();
        PosnicPro.registers.reportReady = false;
        $('.register_details_data,.register_details_visibledata').hide();
        $('#register_cloeButton').prop('disabled', true);
        let loader = $(".loader-table-cashRegister");
        loader.find('.loadingSpinner,.register-load-error').remove();
        function failLoad(detail, uncertainCount, changedReview) {
            clearReview();
            $('.register_details_data,.register_details_visibledata').hide();
            PosnicPro.registers.reportReady = false;
            $('#register_cloeButton').prop('disabled', true);
            var notice = $('<div class="alert alert-danger register-load-error" role="alert"></div>');
            notice.append($('<span>').text(changedReview
                ? PosnicPro.i18n.t('lang_payment_tally', 'Payment Tally')
                : movement
                ? PosnicPro.i18n.t('lang_verify_cash_entry', 'Check cash movements before trying again.')
                : uncertainCount
                ? PosnicPro.i18n.t('lang_counted', 'Counted') + ' — ' + PosnicPro.i18n.t('lang_register_open_unknown', 'Check the register status before trying again.')
                : PosnicPro.i18n.t('lang_register_load_failed',
                'Unable to load this register. No changes were made. Retry, or select an open register from the list. ')));
            if (detail) notice.append($('<span class="d-block register-load-detail"></span>').text(detail));
            notice.append($('<button type="button" class="btn btn-outline-danger btn-sm"></button>')
                .text(PosnicPro.i18n.t('lang_retry', 'Retry')).on('click', function () {
                    if (requestId !== PosnicPro.registers.reportRequestId ||
                        branch !== PosnicPro.local.get('branch_id_set')) return;
                    PosnicPro.registers.cashReportRegister(id, changedReview ? null : movement,
                        changedReview || previousReview);
                }));
            notice.prependTo(loader);
            // Hiding the tally can leave Retry underneath the fixed header.
            // Keep the alert and its action together for pointer and keyboard users.
            var retry = notice.find('button')[0];
            if (retry && !document.querySelector('.modal.show')) {
                retry.focus({preventScroll: true});
                if (notice[0].scrollIntoView) notice[0].scrollIntoView({block: 'center'});
            }
        }
        // Accept legacy numeric strings, but never show invalid money as zero.
        function money(value) {
            if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) {
                throw new Error('Invalid register amount');
            }
            var amount = Number(value);
            if (!Number.isFinite(amount)) throw new Error('Invalid register amount');
            return amount;
        }
        $("<div class='loadingSpinner'></div>").appendTo(loader);
        let params = {
            url: 'registers/cashRegisterOpenManual',
            timeout: 20000,
            data: {
                id: id
            }
        };
        PosnicPro.get(params, function (response) {
            if (requestId !== PosnicPro.registers.reportRequestId || branch !== PosnicPro.local.get('branch_id_set')) return;
            try {
                if (!response || response.type !== 'success' || !response.data) {
                    failLoad(response && typeof response.message === 'string' ? response.message : PosnicPro.i18n.t('lang_the_register_response_was_incomplete', 'The register response was incomplete.'));
                    return;
                }
                // Normalize a copy before rendering any editable financial details.
                var data = JSON.parse(JSON.stringify(response.data));
                if (!data._id || !data.paymentTally || typeof data.paymentTally !== 'object' ||
                    Array.isArray(data.paymentTally) || data.paymentTally.Cash == null) throw new Error('Incomplete register report');
                data.opening_float = money(data.opening_float);
                (data.cashInOutDetail || []).forEach(function (entry) {
                    if (entry.cashin_amount == null && entry.cashout_amount == null) throw new Error('Invalid cash movement');
                    entry.cashin_amount = money(entry.cashin_amount == null ? 0 : entry.cashin_amount);
                    entry.cashout_amount = money(entry.cashout_amount == null ? 0 : entry.cashout_amount);
                });
                (data.countedAmount || []).forEach(function (entry) { entry.value = money(entry.value); });
                (data.register_sales || []).forEach(function (entry) {
                    entry.registerItems_return_total = money(entry.registerItems_return_total == null ? 0 : entry.registerItems_return_total);
                    // Paid totals come from paymentTally. Legacy multi-payment
                    // rows need not contain the unused single-payment amount.
                    if (entry.register_paymentmode === 'Pending') {
                        entry.register_amount = money(entry.register_amount);
                    }
                });
                Object.keys(data.paymentTally || {}).forEach(function (method) {
                    data.paymentTally[method] = money(data.paymentTally[method]);
                });
                var digits = Number.isInteger(data.currencyDigits) && data.currencyDigits >= 0 &&
                    data.currencyDigits <= 4 ? data.currencyDigits : 2;
                PosnicPro.record_id = data._id;
                var savedSheet = Array.isArray(data.cashDenomDetail) && data.cashDenomDetail[0];
                var registerState = PosnicPro.registers;
                registerState.hasDenominationData = !!savedSheet;
                registerState.initRegisterDenominationButtons(digits, data.currencyCode || PosnicPro.local.get('currencySign'), savedSheet);
                $('#updateDenominationBtn').toggle(!!savedSheet);
                $('#saveDenominationBtn').toggle(!savedSheet);
                $('#editCashcalculation').hide();
                PosnicPro.local.set('openDate', data.register_opendate);
                $('#reg_upd_id').val(data._id);
                PosnicPro.local.set('cash_register_id', data._id);

                // Get register_id - handle both ObjectId format and string
                console.log('Raw data.register_id:', data.register_id, 'Type:', typeof data.register_id);

                var registerId = data.register_id;
                if (registerId && typeof registerId === 'object' && registerId.$oid) {
                    registerId = registerId.$oid;
                    console.log('Extracted registerId from $oid:', registerId);
                } else if (registerId && typeof registerId === 'string') {
                    console.log('registerId is already a string:', registerId);
                } else {
                    console.log('registerId is undefined or invalid, using data._id as fallback');
                }

                PosnicPro.local.set('register_id', registerId || data._id);
                PosnicPro.local.set('register_name', data.register_name);

                // Store register_id in hidden field for reliable access
                $('#register_id_hidden').val(registerId || data._id);

                // Debug logging
                console.log('Final values - cash_register_id:', data._id, 'register_id:', registerId || data._id, 'hidden field:', $('#register_id_hidden').val());
                $('#expected_card_amount,#expected_cheque_amount,#expected_cash_amount').html((0).toFixed(digits));
                let cashGetAmount = data.countedAmount && data.countedAmount['0'] && data.countedAmount['0'].paymenttype == 'cash' ? data.countedAmount['0'].value : 0
                var diffrent_cash = parseFloat(cashGetAmount) - parseFloat($('#expected_cash_amount').html());
                $('#diffrent_cash_amount').html(diffrent_cash.toFixed(digits));
                $('#counted_cash_amount').editable('setValue', cashGetAmount);
                let cardGetAmount = data.countedAmount && data.countedAmount['1'] && data.countedAmount['1'].paymenttype == 'card' ? data.countedAmount['1'].value : 0
                var diffrent_card = parseFloat(cardGetAmount) - parseFloat($('#expected_card_amount').html());
                $('#diffrent_card_amount').html(diffrent_card.toFixed(digits));
                $('#counted_card_amount').editable('setValue', cardGetAmount);
                let chequeGetAmount = data.countedAmount && data.countedAmount['2'] && data.countedAmount['2'].paymenttype == 'cheque' ? data.countedAmount['2'].value : 0
                $('#counted_cheque_amount').editable('setValue', chequeGetAmount);
                var diffrent_cheque = parseFloat(chequeGetAmount) - parseFloat($('#expected_cheque_amount').html());
                $('#diffrent_cheque_amount').html(diffrent_cheque.toFixed(digits));
                const allowMovement = PosnicPro.registers.canMoveCash();
                const triggers = $('#cash_button_in,#cash_button_out').prop('disabled', !allowMovement);
                triggers.closest('.buttoncashed').prop('hidden', !allowMovement);
                $('.cash_Intable').empty();
                $('.cash_Outtable').empty();
                $('#register_name').attr('dir', 'auto').text(data.register_name || '—');
                $('#register_opening_amount').number(data.opening_float, digits);
                // Isolate the formatted timestamp so an RTL page preserves the
                // order of a numeric date followed by the time and AM/PM.
                $('#open_date').attr('dir', 'auto').text(data.register_opendate || $('#registeropen_date').text() || '—');
                $('#register_user,.register_user_fields,.currentUser').text(data.current_user);
                if ($('#register_close_reason').attr('data-session') !== String(data._id)) {
                    $('#register_close_reason').attr('data-session', data._id).val('');
                }
                var currency = data.currencyCode || PosnicPro.local.get('currencySign');
                var total_sum = 0;
                var return_sum = 0;
                var total_cash_sum = 0;
                var total_cheque_sum = 0;
                var total_card_sum = 0;
                var total_pending_sum = 0;
                var open_amountAdd = 0;
                var tota_cashAmountFinal = 0;
                var cash_Amount = 0;
                var cash_inData = 0;
                var cash_outData = 0;
                const entries = data.cashInOutDetail || [];
                const reversals = new Map();
                entries.forEach((entry, index) => {
                    if (entry.reversal_of == null) return;
                    reversals.set(entry.reversal_of, entry);
                    reversals.set(index, entry);
                });
                function appendMovement(entry, index, incoming) {
                    const amount = incoming ? entry.cashin_amount : entry.cashout_amount;
                    if (amount <= 0) return;
                    const t = PosnicPro.i18n.t.bind(PosnicPro.i18n);
                    const direction = incoming ? t('lang_cash_in_title','Cash In') : t('lang_cash_out_title','Cash Out');
                    const table = $(incoming ? '.cash_Intable' : '.cash_Outtable');
                    const row = $('<tr class="cashinout-row">').attr({
                        'data-type':incoming ? 'in' : 'out', 'data-index':index, 'data-amount':amount.toFixed(digits)
                    }).data('movementId',entry.movement_id || '').appendTo(table);
                    const ref = entry.legacy_summary ? '' : '#' + (index + 1);
                    const actor = entry.legacy_summary ? t('lang_total','Total') : data.current_user;
                    const note = incoming ? entry.cashin_description : entry.cashout_description;
                    const value = currency + ' ' + amount.toFixed(digits);
                    const who = $('<td>').appendTo(row);
                    if (ref) $('<bdi dir="ltr" class="movement-ref">').text(ref).appendTo(who);
                    $('<bdi class="register_user_fields">').text(actor).appendTo(who);
                    if (note) $('<bdi class="movement-note">').text(note).appendTo(who);
                    $('<bdi class="movement-value">').text(value).appendTo($('<td>').appendTo(row));
                    const action = $('<td>').appendTo(row);
                    const reversal = reversals.get(index);
                    if (reversal) {
                        const reversed = t('lang_entry_reversed','Reversed');
                        action.addClass('register-reversed').text(reversed).attr('title',reversal.reason || '');
                        if (entry.reversal_of != null) {
                            $('<bdi dir="ltr">').text(' #' + (entry.reversal_of + 1)).appendTo(action);
                            if (entry.reason) $('<bdi class="movement-note">').text(entry.reason).appendTo(action);
                        }
                    } else if (allowMovement && !entry.legacy_summary) {
                        const label = t('lang_reverse_movement','Reverse cash entry');
                        const description = [direction,ref,value,actor,note].filter(Boolean).join(' · ');
                        $('<button type="button" class="btn btn-outline-danger btn-sm delete-cashinout-btn">')
                            .attr({'aria-label':label+' · '+description,title:label,'aria-haspopup':'dialog'})
                            .append('<i class="feather icon-rotate-ccw" aria-hidden="true"></i>').appendTo(action);
                    }
                }
                entries.forEach((entry,index) => {
                    cash_inData += entry.cashin_amount;
                    cash_outData += entry.cashout_amount;
                    appendMovement(entry,index,true);
                    appendMovement(entry,index,false);
                });
                $('.cash_Intable,.cash_Outtable').each(function () {
                    const table = $(this).closest('table').addClass('register-movements');
                    table.parent().addClass('movement-history');
                    const showAction = $(this).find('.delete-cashinout-btn,.register-reversed').length > 0;
                    table.find('th:last-child,td:last-child').toggle(showAction);
                });
                // Build Payment Tally dynamically from API data
                if (data.paymentTally) {
                    $('#payment_tally_tbody').empty();

                    // Store counted amounts from database
                    var countedAmounts = Object.create(null);
                    if (data.countedAmount && Array.isArray(data.countedAmount)) {
                        data.countedAmount.forEach(function(item) {
                            if (item.paymenttype) {
                                var key = item.tenderKey || item.paymenttype.trim().toLowerCase();
                                countedAmounts[key] = item.value || 0;
                            }
                        });
                    }

                    var register = PosnicPro.registers;
                    var reviewed = {
                        expected: data.paymentTally.Cash,
                        counted: Object.prototype.hasOwnProperty.call(countedAmounts, 'cash') ? countedAmounts.cash : null
                    };
                    register.reviewedCash = reviewed;
                    var currentReview = {
                        scope: JSON.stringify([branch, data._id, PosnicPro.local.get('userid'), currency, digits]),
                        digits: digits,
                        rows: new Map()
                    };
                    register.reviewChanged = function (detail) { failLoad(detail, false, currentReview); };
                    var reviewedTenders = [];
                    register.reviewedTenders = reviewedTenders;
                    // The denomination worksheet is independent of the confirmed drawer count.
                    function showReviewedCash() {
                        var available = Number.isFinite(reviewed.expected);
                        var counted = Number.isFinite(reviewed.counted);
                        var prefix = currency ? currency + ' ' : '';
                        function amount(value) {
                            return Number.isFinite(value) ? prefix + value.toFixed(digits) : '—';
                        }
                        var needsReason = available && counted && reviewed.expected !== reviewed.counted;
                        $('#close_reason_required').prop('hidden', !needsReason);
                        $('#register_close_reason').attr('aria-required', String(needsReason))
                            .removeAttr('aria-invalid').off('.closeCash').on('input.closeCash', function () {
                                if (this.value.trim()) $(this).removeAttr('aria-invalid');
                            });
                        $('#close_cash_review').prop('hidden', !available);
                        $('#close_cash_expected').text(amount(reviewed.expected));
                        $('#close_cash_counted').text(amount(reviewed.counted));
                        $('#close_cash_difference').text(available && counted ? amount(reviewed.counted - reviewed.expected) : '—');
                    }
                    showReviewedCash();
                    register.countPending = false;
                    function currentReport() {
                        return register.reportReady && register.reportRequestId === requestId &&
                            branch === PosnicPro.local.get('branch_id_set') &&
                            data._id === PosnicPro.local.get('cash_register_id');
                    }

                    // Keep the built-in IDs used by close review. Custom names can
                    // contain punctuation, or differ only by a space vs underscore.
                    var nextTender = 0;
                    $.each(data.paymentTally, function(method, expectedAmount) {
                        var methodLower = method.trim().toLowerCase();
                        var methodId = /^[a-z][a-z0-9]*$/.test(methodLower) ? methodLower : 'tender_' + nextTender++;
                        var hasCount = Object.prototype.hasOwnProperty.call(countedAmounts, methodLower);
                        var countedAmount = countedAmounts[methodLower] || 0;
                        var difference = countedAmount - expectedAmount;
                        var tenderReview = {
                            method: methodLower,
                            expected: expectedAmount,
                            counted: hasCount ? countedAmount : null
                        };
                        if (methodLower !== 'cash') reviewedTenders.push(tenderReview);

                        var displayName = method;
                        if (methodLower === 'cash') {
                            displayName = PosnicPro.i18n.t('lang_cash', 'Cash');
                        }

                        currentReview.rows.set(methodLower, {
                            name: displayName, expected: expectedAmount, counted: tenderReview.counted
                        });
                        var trow = '<tr>' +
                            '<th scope="row"><bdi></bdi></th>' +
                            '<td><span class="sign display-currency"></span>&nbsp;<span class="expected_' + methodId + ' register_price_fields" id="expected_' + methodId + '_amount">' + expectedAmount.toFixed(digits) + '</span></td>' +
                            '<td><div class="form-group mb-0">' +
                            '<a href="#" id="counted_' + methodId + '_amount" data-type="text" data-pk="1" class="editable editable-click profile_username">' + (hasCount ? countedAmount.toFixed(digits) : '—') + '</a>' +
                            '<input type="hidden" class="form-control cart-qty" name="return_' + methodId + '_amount" id="return_' + methodId + '_amount">' +
                            '</div></td>' +
                            '<td><span class="sign display-currency"></span>&nbsp;<span class="diffrence_' + methodId + ' register_price_fields" id="diffrent_' + methodId + '_amount">' + (hasCount ? difference.toFixed(digits) : '—') + '</span></td>' +
                            '</tr>';
                        
                        var tally = $('#payment_tally_tbody');
                        var header = tally.siblings('thead').children('tr').addClass('d-none d-md-table-row');
                        var row = $(trow).addClass('d-block d-md-table-row').appendTo(tally);
                        row.find('th bdi').text(displayName);
                        row.find('.display-currency').text(currency);
                        var countLink = row.find('a.editable');
                        var differenceCell = row.find('#diffrent_' + methodId + '_amount');
                        countLink.attr('aria-label', PosnicPro.i18n.t('lang_counted', 'Counted') + ' · ' + displayName);
                        row.children('th,td').addClass('d-block d-md-table-cell text-wrap').each(function (index) {
                            if (!index) return;
                            // Reuse the translated column names when the row stacks on small screens.
                            header.find('th').eq(index).children('lang').clone()
                                .addClass('d-block d-md-none small font-weight-bold mb-1')
                                .prependTo(this);
                        });
                        
                        // Initialize editable for counted amount with backend save
                        countLink.editable({
                            type: 'text',
                            pk: 1,
                            mode: 'inline',
                            showbuttons: 'bottom',
                            emptytext: '—',
                            title: PosnicPro.i18n.t('lang_enter', 'Enter ') + method + ' Amount',
                            inputclass: 'form-control form-control-sm',
                            validate: function (value) {
                                if ($.trim(value) == '') {
                                    return PosnicPro.i18n.t('lang_enter_a_valid_amount', 'Enter a valid amount.');
                                }
                                var text = PosnicPro.users.registerAmountText(value);
                                if (text === null) return PosnicPro.i18n.t('lang_enter_a_valid_amount', 'Enter a valid amount.');
                                var parts = text.split('.');
                                var fraction = parts[1] || '';
                                if (fraction.length > digits) {
                                    return PosnicPro.i18n.t('lang_assist_tender_precision',
                                        'Enter an amount with up to {digits} decimal places.').replace('{digits}', digits);
                                }
                                // Refuse a number if conversion would silently change a minor unit.
                                var minor = Number(parts[0] + fraction.padEnd(digits, '0'));
                                if (!Number.isSafeInteger(minor) || Math.round(Number(text) * 10 ** digits) !== minor)
                                    return PosnicPro.i18n.t('lang_enter_a_valid_amount', 'Enter a valid amount.');
                                // x-editable uses newValue for the request and the confirmed tally.
                                return { newValue: text };
                            },
                            url: function (params) {
                                // An unconfirmed save requires a fresh report before closing.
                                var saved = $.Deferred();
                                if (!currentReport() || register.countPending || register.movementPending || register.denomPending)
                                    return saved.reject({status:409}).promise();
                                register.countPending = true;
                                $('#register_cloeButton').prop('disabled', true);
                                function finishCount(response, xhr) {
                                    if (!currentReport()) return saved.reject({status:409});
                                    register.countPending = false;
                                    if (!response || response.type !== 'success') {
                                        failLoad(null, true);
                                        return saved.reject(xhr);
                                    }
                                    tenderReview.counted = Number(params.value);
                                    currentReview.rows.get(methodLower).counted = tenderReview.counted;
                                    register.showTallyChanges(previousReview, currentReview, false);
                                    if (methodLower === 'cash') {
                                        reviewed.counted = Number(params.value);
                                        showReviewedCash();
                                    }
                                    saved.resolve(response);
                                    if (currentReport() && !register.movementPending && !register.countPending && !register.denomPending)
                                        $('#register_cloeButton').prop('disabled', false);
                                }
                                PosnicPro.request({
                                    method: 'POST',
                                    timeout: 20000,
                                    url: 'registers/registerCountedAmount',
                                    data: JSON.stringify({
                                        register_row_Id: data._id,
                                        countedAmount: Number(params.value),
                                        payment_Type: methodLower
                                    })
                                }, function (response) {
                                    finishCount(response);
                                }, function (xhr) {
                                    finishCount(null, xhr);
                                });
                                return saved.promise();
                            },
                            error: function (xhr) {
                                return xhr && xhr.status === 409
                                    ? 'Register changed. Refresh before counting again.'
                                    : 'Could not confirm the count. Check the register and retry.';
                            },
                            success: function (_, val) {
                                var counted = Number(val);
                                if (currentReport() && $('#reg_upd_id').val() === data._id) {
                                    differenceCell.text((counted - expectedAmount).toFixed(digits));
                                }
                                return { newValue: counted.toFixed(digits) };
                            }
                        }).on('shown', function () {
                            var editor = $(this).parent().find('.editableform');
                            editor.find('input').attr({
                                'aria-label': PosnicPro.i18n.t('lang_counted', 'Counted') + ' ' + method,
                                inputmode: digits ? 'decimal' : 'numeric'
                            }).css('width', '10em');
                            editor.find('.editable-submit').text(PosnicPro.i18n.t('lang_save_title', 'Save'));
                            editor.find('.editable-cancel').text(PosnicPro.i18n.t('lang_cancel_title', 'Cancel'));
                            var errorId = this.id + '_error';
                            editor.find('.editable-error-block').attr({role: 'alert', id: errorId});
                            editor.find('input').attr('aria-describedby', errorId).on('input.registerCount', function () {
                                editor.find('.editable-error-block').empty().hide();
                            });
                        });

                        countLink.editable('setValue', hasCount ? countedAmount.toFixed(digits) : null);
                        
                        if (methodLower === 'cash') {
                            var cashLink = $('#counted_cash_amount');
                            var editCount = $('#close_cash_edit');
                            editCount.add('#apply_register_count').off('.closeCash').on('click.closeCash', function (event) {
                                event.stopPropagation();
                                if (!currentReport() || register.countPending || register.movementPending || register.denomPending) return;
                                var apply = this.id === 'apply_register_count';
                                if (apply && (!register.denomAllowed || register.denomPending || !register.denomRows.length)) return;
                                cashLink.off('hidden.closeCash').one('hidden.closeCash', function (_, reason) {
                                    // Even a zero-duration jQuery hide can outlive the hidden event.
                                    // Complete only this editor's teardown before Enter can reopen it.
                                    cashLink.siblings('.editable-container.editable-inline').finish();
                                    if (currentReport() && (reason === 'save' || reason === 'cancel' || reason === 'nochange')) {
                                        editCount.trigger('focus');
                                    }
                                });
                                cashLink.off('shown.applyCount');
                                if (apply) {
                                    var proposed = register.denomAmount;
                                    cashLink.one('shown.applyCount', function () {
                                        if (!currentReport()) return;
                                        cashLink.parent().find('.editable-input input').val(proposed)
                                            .trigger('input').trigger('focus').trigger('select');
                                    });
                                }
                                cashLink.trigger('focus').editable('show');
                            });
                        }

                        // Store totals for sales summary calculation
                        if (methodLower === 'cash') {
                            total_cash_sum = expectedAmount - parseFloat(data.opening_float) - cash_inData + cash_outData;
                        } else if (methodLower === 'card') {
                            total_card_sum = expectedAmount;
                        } else if (methodLower === 'cheque') {
                            total_cheque_sum = expectedAmount;
                        }
                    });
                }

                $.each(data.register_sales, function (index, val) {
                    total_sum = data.register_sales.length;
                    return_sum += Number(val.registerItems_return_total || 0);
                    if (val.register_paymentmode === 'Pending') {
                        total_pending_sum += val.register_amount;
                    }
                });
                $('#register_refund').html(return_sum.toFixed(digits));
                $('#register_transaction').html(total_sum);

                // Calculate total from all payment methods in paymentTally
                var total_amount = 0;
                if (data.paymentTally) {
                    $.each(data.paymentTally, function(method, amount) {
                        var methodLower = method.toLowerCase();
                        if (methodLower === 'pending') return;
                        if (methodLower === 'cash') {
                            // For cash, subtract opening float and cash in/out to get actual sales
                            total_amount += amount - parseFloat(data.opening_float) - cash_inData + cash_outData;
                        } else {
                            // For other payment methods, add the full amount
                            total_amount += amount;
                        }
                    });
                }

                // A collection pays down an existing invoice. It is a receipt, not a new sale.
                var collections = (data.invoice_collections || []).reduce(function (sum, row) {
                    return sum + money(row.amount);
                }, 0);
                var total_saleAmount = data.billedTotal ?? (total_amount + total_pending_sum - collections);
                $('#register_total_sales').html(total_saleAmount.toFixed(digits));
                var payment_receive_sum = parseFloat(total_amount + return_sum);
                $('#payment_receive').text(payment_receive_sum.toFixed(digits));
                PosnicPro.registers.showInvoiceShare($('#payment_receive'), collections, digits);
                var net_amount = payment_receive_sum - return_sum;
                $('#net_receipt').html(net_amount.toFixed(digits));
                
                // An invoice receipt, opening float or cash movement can leave
                // cash to count on a shift with no new sales.
                PosnicPro.registers.checkDenominationAccess(total_saleAmount, data.paymentTally.Cash);
                // Reuse the translated movement names even before the first entry.
                $('#cash_button_in').text(PosnicPro.i18n.t('lang_cash_in_title','Cash In'));
                $('#cash_button_out').text(PosnicPro.i18n.t('lang_cash_out_title','Cash Out'));
                PosnicPro.registers.bindPaymentNote(data, id, requestId, branch);
                PosnicPro.registers.reportSession = data._id;
                PosnicPro.registers.reportBranch = branch;
                PosnicPro.registers.reportReady = true;
                $('.register_details_data,.register_details_visibledata').show();
                $('#register_cloeButton').prop('disabled', false);
                PosnicPro.registers.showSaleReturn(data._id, branch);
                PosnicPro.registers.reviewCashMovement(data, branch, movement);
                PosnicPro.registers.showTallyChanges(previousReview, currentReview, true);
            } catch (error) {
                console.error('Cash Register report rendering failed:', error);
                failLoad('The register data could not be displayed. Please share this error with support: ' + error.message);
            } finally {
                loader.find('.loadingSpinner').remove();
            }
        }, function (xhr) {
            if (requestId !== PosnicPro.registers.reportRequestId || branch !== PosnicPro.local.get('branch_id_set')) return;
            loader.find('.loadingSpinner').remove();
            var detail = xhr && xhr.responseJSON && xhr.responseJSON.message;
            if (typeof detail !== 'string') {
                detail = xhr && xhr.statusText === 'timeout' ? 'The register request timed out.' :
                    'The register request failed' + (xhr && xhr.status ? ' (HTTP ' + xhr.status + ').' : '. Check the connection and retry.');
            }
            failLoad(detail);
        });

        var register_Name = PosnicPro.local.get('RegisterName');
        var register_Id = PosnicPro.local.get('RegisterId');
        var payment_description = $("#register_add_payment_description").val();
        let counted_cash_amount = $('#counted_cash_amount').text();
        let counted_card_amount = $('#counted_card_amount').text();
        let counted_cheque_amount = $('#counted_cheque_amount').text();
        let counted_amount = parseFloat(counted_cash_amount) + parseFloat(counted_card_amount) + parseFloat(counted_cheque_amount);
        var registerNameClose = {
            register_name: register_Name,
            register_Id: register_Id,
            payment_note: payment_description,
            counted_amount: counted_amount
        };
        PosnicPro.registers.addLineTable = registerNameClose
    },
    // Reconcile uncertain saves using the same read that updates the tally.
    // A matching amount alone could be an earlier cash movement.
    reviewCashMovement: function (data, branch, movement) {
        const form = $('#hide_show_cashbutton');
        const triggers = $('#cash_button_in,#cash_button_out');
        const owner = JSON.stringify([branch, data._id, PosnicPro.local.get('userid')]);
        $('#cash-movement-status').remove();
        const changed = form.data('movementOwner') !== owner;
        form.data('movementOwner',owner);
        if (changed || !this.canMoveCash()) {
            form.hide().find('input,textarea').val('');
            triggers.attr('aria-expanded','false');
            this.movementSignature = null;
        }
        if (!movement || changed || movement.owner !== owner || !this.canMoveCash() ||
            data._id !== PosnicPro.local.get('cash_register_id')) return;
        if (movement.reversal != null) {
            const row = $('.cashinout-row').filter(function () {
                return $(this).data('index') === movement.reversal && $(this).data('type') === movement.type;
            });
            const result = row.children('.register-reversed');
            const same = movement.id && movement.id === row.data('movementId');
            const retry = row.find('.delete-cashinout-btn');
            let target;
            if (result.length && (!movement.id || same)) {
                target = result.attr({tabindex:-1,role:'status'});
            } else {
                const alert = $('<div id="cash-movement-status" role="alert" tabindex="-1">')
                    .text(movement.refusal || PosnicPro.i18n.t('lang_verify_cash_entry','Check cash movements before trying again.'));
                if (same && retry.length) {
                    // The draft lives only on this refreshed entry. Never resubmit automatically.
                    alert.appendTo(row.children().first());
                    target = retry.data('reasonDraft',movement.reason).attr('aria-describedby','cash-movement-status');
                } else {
                    target = alert.insertBefore(form);
                }
            }
            const restore = () => {
                if (!target[0].isConnected || !this.reportReady || !this.canMoveCash()) return;
                target.trigger('focus');
                target[0].scrollIntoView?.({block:'center',inline:'nearest'});
            };
            const modal = $('#delete_cashinout_modal');
            if (modal.is(':visible')) modal.one('hidden.bs.modal.cashReview',restore);
            else restore();
            return;
        }
        const button = $(movement.incoming ? '#cash_button_in' : '#cash_button_out');
        const confirmed = (data.cashInOutDetail || []).some(entry =>
            entry.movement_id === movement.id && entry.cashin_amount === movement.inAmount &&
            entry.cashout_amount === movement.outAmount);
        const t = PosnicPro.i18n.t.bind(PosnicPro.i18n);
        const status = $('<span id="cash-movement-status">');
        if (confirmed || movement.accepted) {
            this.movementSignature = null;
            form.hide().find('input,textarea').val('');
            triggers.attr('aria-expanded','false');
            button.trigger('focus');
        }
        if (confirmed) {
            button.prepend($('<span class="movement-check" aria-hidden="true">').text('✓ '));
            status.attr('role','status').addClass('sr-only').insertAfter(form)
                .text(button.text()+' · '+t('lang_saved','Saved.'));
        } else {
            status.attr('role','alert').addClass('d-block my-2').insertBefore(form)
                .text(movement.refusal || t('lang_verify_cash_entry','Check cash movements before trying again.'));
            if (!movement.accepted) $(movement.incoming ? '#cash_button_amount' : '#cash_outbutton_amount').trigger('focus');
        }
    },

    // A note belongs to a shift, not to whichever till is current when
    // the request completes. Only show the text after confirmation.
    bindPaymentNote: function (data, physical, requestId, branch) {
        var reg = this, t = PosnicPro.i18n.t.bind(PosnicPro.i18n);
        var field = $('#register_add_payment_description');
        var host = field.closest('.form-group');
        if (!host.length) return;
        if (field.data('editable')) field.editable('destroy');
        field.detach();
        host.empty().addClass('register-payment-note');
        $('<link rel="stylesheet" href="script/modern/register-review.css">').appendTo(host);
        var title = t('lang_paymentnote_title','Payment Note');
        var launch = $('<button type="button" id="register-note-open" class="btn btn-outline-primary" aria-haspopup="dialog">').appendTo(host);
        var preview = $('<bdi>').appendTo(launch);
        var message = $('<span role="status" class="sr-only">').appendTo(host);
        var panel = $('<dialog id="register-note-dialog" aria-labelledby="register-note-title">').appendTo(host);
        $('<label id="register-note-title" for="register_add_payment_description">').text(title).appendTo(panel);
        field.prop('readOnly',false).attr({dir:'auto',placeholder:t('lang_enter_payment_note','Enter payment note')}).appendTo(panel);
        var notice = $('<div role="alert">').appendTo(panel);
        var footer = $('<footer>').appendTo(panel);
        var cancel = $('<button type="button" class="btn btn-outline-primary">').text(t('lang_cancel','Cancel')).appendTo(footer);
        var save = $('<button type="button" class="btn btn-primary">').appendTo(footer);
        var saved = String(data.payment_note || '');
        var user = PosnicPro.local.get('userid');
        function current() {
            if (reg.reportRequestId !== requestId || !panel[0].isConnected) return false;
            if (reg.reportReady && branch === PosnicPro.local.get('branch_id_set') &&
                user === PosnicPro.local.get('userid') && data._id === PosnicPro.local.get('cash_register_id')) return true;
            // A different branch can become active before a reply arrives.
            // Release the old modal without applying its result to another shift.
            reg.notePending = false;
            if (panel[0].open) panel[0].close();
            field.val('');
            launch.prop('disabled',true);
            preview.text(title+' · '+t('lang_unavailable','Unavailable'));
            return false;
        }
        function display() {
            launch.attr('aria-label',title+(saved?' · '+saved:''));
            preview.text(saved ? title+' · '+saved : '+ '+title);
            field.val(saved);
            save.text(t('lang_save_note','Save note')).prop('disabled',true);
            notice.text('');
        }
        function lock(value) {
            reg.notePending = value;
            field.prop('readOnly',value);
            cancel.add(save).add($('#register_cloeButton,#register-back-sale')).prop('disabled',value);
            panel.attr('aria-busy',String(value));
        }
        function submit() {
            if (!current() || !panel[0].open || reg.notePending || save.prop('disabled')) return;
            var draft = field.val();
            lock(true);
            notice.text(t('lang_saving','Saving ...'));
            function finish(ok) {
                if (!current() || !reg.notePending) return;
                lock(false);
                if (!ok) {
                    notice.text(ok === null ? t('lang_register_open_unknown','Check the register status before trying again.') :
                        t('lang_desktop_save_failed','Could not save. Please try again.'));
                    save.text(t('lang_retry','Retry'));
                    field.trigger('focus');
                    return;
                }
                saved = draft;
                display();
                panel[0].close();
                if (saved) preview.prepend($('<span aria-hidden="true">').text('✓ '));
                message.text(t('lang_saved','Saved.'));
                launch.trigger('focus');
            }
            PosnicPro.request({
                method:'POST', url:'registers/registerPaymentNote', timeout:20000,
                data:JSON.stringify({id:data._id,note:draft})
            },function (result) { finish(result && result.type === 'success'); },function (xhr) {
                if (!current()) return;
                if (xhr && xhr.status >= 400 && xhr.status < 500 && xhr.status !== 408) return finish(false);
                // Lost acknowledgement. Read back the same active shift once,
                // never automatically replay the write.
                PosnicPro.get({url:'registers/cashRegisterOpenManual',data:{id:physical},timeout:15000},
                    function (result) {
                        var fresh = result && result.type === 'success' && result.data;
                        finish(fresh && fresh._id === data._id ? fresh.payment_note === draft : null);
                    },function () { finish(null); });
            });
        }
        launch.on('click',function () {
            if (!current() || reg.notePending || reg.countPending || reg.movementPending || reg.denomPending) return;
            display();
            message.text('');
            panel[0].showModal();
            field.trigger('focus');
        });
        panel.on('cancel',function (event) {
            if (reg.notePending) event.preventDefault();
            else field.val(saved);
        });
        cancel.on('click',function () {
            field.val(saved);
            panel[0].close();
        });
        save.on('click',submit);
        field.off('.registerNote').on('input.registerNote',function () {
            save.prop('disabled',reg.notePending || field.val() === saved);
        }).on('keydown.registerNote',function (event) {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
                event.preventDefault();
                if (!event.repeat) submit();
            }
        });
        display();
    },

    // The general Settings route still starts with the branch overview.
    // A cashier arriving from Sales needs the active count first.
    showSaleReturn: function (session, branch) {
        var reg = this, key = 'posnic.register.fromSale.v1';
        var overview = document.getElementById('register_overview_row');
        var pane = overview && overview.parentElement;
        if (!pane) return;
        var heading = pane.querySelector('.register_details_visibledata');
        var report = pane.querySelector('.register_details_data');
        if (!heading || !report || report.parentElement !== pane) return;
        var entry = $(pane).data('saleReturn');
        var source = entry && entry.source;
        if (!source) {
            try {
                var raw = sessionStorage.getItem(key);
                if (!raw) return;
                sessionStorage.removeItem(key);
                source = JSON.parse(raw);
                var age = Date.now() - source.at;
                if (!(age >= 0 && age < 120000)) return;
            } catch (_) { return; }
        }
        function sameShift() {
            return source.shift === session && source.branch === branch &&
                PosnicPro.local.get('branch_id_set') === branch &&
                PosnicPro.local.get('userid') === source.user &&
                PosnicPro.local.get('cash_register_id') === session;
        }
        $(heading).find('.register-sale-actions').remove();
        if (!sameShift()) {
            if (entry && entry.anchor.parentNode === pane) entry.anchor.replaceWith(report);
            if (entry && entry.notesAnchor && entry.notesAnchor.parentNode) entry.notesAnchor.replaceWith(entry.notes);
            $(pane).removeData('saleReturn');
            return;
        }
        if (!entry) {
            var anchor = document.createComment('register details');
            pane.insertBefore(anchor, report);
            entry = {source:source,anchor:anchor};
            var notes = report.querySelector('#register_render_amount');
            var tally = report.querySelector('#counted_cash_amount');
            entry.notes = notes && notes.closest('.card');
            var firstCard = tally && tally.closest('.card');
            if (firstCard && entry.notes && firstCard.parentNode === entry.notes.parentNode) {
                entry.notesAnchor = document.createComment('register worksheet');
                entry.notes.before(entry.notesAnchor);
                firstCard.after(entry.notes);
            }
            $(pane).data('saleReturn',entry);
        }
        pane.insertBefore(report, overview);
        var actions = $('<div class="register-sale-actions col-lg-6 d-flex flex-wrap justify-content-lg-end">')
            .appendTo(heading);
        var t = PosnicPro.i18n.t.bind(PosnicPro.i18n);
        function button(id, label, handler) {
            return $('<button type="button" class="btn btn-outline-primary">').attr('id',id)
                .text(label).on('click',handler).appendTo(actions);
        }
        function ready() {
            return sameShift() && reg.reportReady && !reg.notePending && !reg.countPending && !reg.denomPending && !reg.movementPending;
        }
        var back = button('register-back-sale',t('lang_back_to_sale','Back to sale'),function () {
            if (!ready()) return;
            var notesChanged = (reg.denomInputs || []).some(function (row) {
                return row.input.val() !== row.savedValue;
            });
            if (notesChanged || String($('#register_close_reason').val() || '').trim() ||
                $(report).find('.editable-input:visible,#hide_show_cashbutton:visible').length) {
                if (!window.confirm(t('lang_discard_unsaved_changes','Discard unsaved changes?'))) return;
            }
            if (ready()) window.location.replace('keyboard-sale.html');
        });
        if (reg.denomAllowed && reg.denomInputs && reg.denomInputs.length) {
            button('register-count-notes',t('lang_denominations','Count denominations'),function () {
                var first = report.querySelector('#register_render_amount input:enabled');
                if (!ready() || !first) return;
                first.scrollIntoView({block:'center'});
                first.focus({preventScroll:true});
            });
        }
        if (document.activeElement === document.body) back.trigger('focus');
    },

    viewDenomination: function (data) {
        this.hasDenominationData = !!data;
        this.initRegisterDenominationButtons(this.denomDigits, this.denomCurrency, data);
        $('#updateDenominationBtn').toggle(!!data);
        $('#saveDenominationBtn').toggle(!data);
    },

    deleteCashcalculation: function () {
        var reg = this, modal = $('#delete_denomination_modal');
        if (!reg.hasDenominationData || !reg.denomAllowed || reg.denomPending || !reg.reportReady) return false;
        var requestId = reg.reportRequestId;
        $('#register_delete_amount').text([reg.denomCurrency, reg.savedDenomAmount].filter(Boolean).join(' '));
        modal.appendTo(document.body).data('sheetRequest', requestId)
            .one('shown.bs.modal', function () { $('#register_delete_cancel').trigger('focus'); })
            .one('hidden.bs.modal', function () {
                modal.removeData('sheetRequest');
                if (!reg.reportReady || reg.reportRequestId !== requestId) return;
                $(reg.hasDenominationData ? '#register_delete_sheet' : '#register_render_amount input:first').trigger('focus');
            }).modal('show');
        return false;
    },
    deleteDenominationConfirmed: function () {
        var modal = $('#delete_denomination_modal');
        if (modal.data('sheetRequest') !== this.reportRequestId || !this.hasDenominationData) return false;
        return this.writeRegisterWorksheet(true);
    },
    //register closing form when click close button on cash register
    registercloseFormSubmit: function (approvalToken) {
        if (PosnicPro.registers.reportReady !== true || PosnicPro.registers.reportBranch !== PosnicPro.local.get('branch_id_set')) return false;
        if (PosnicPro.registers.notePending || PosnicPro.registers.denomPending || PosnicPro.registers.countPending || PosnicPro.registers.movementPending) return false;
        var session = PosnicPro.registers.reportSession;
        var requestId = PosnicPro.registers.reportRequestId;
        function current() {
            return requestId === PosnicPro.registers.reportRequestId &&
                PosnicPro.registers.reportBranch === PosnicPro.local.get('branch_id_set') &&
                session === PosnicPro.local.get('cash_register_id');
        }
        if (!session || !current()) return false;
        var reason = String($('#register_close_reason').val() || '').trim();
        var cash = PosnicPro.registers.reviewedCash;
        if (cash && Number.isFinite(cash.counted) && cash.counted !== cash.expected && !reason) {
            $('#register_close_reason').attr('aria-invalid', 'true').trigger('focus');
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_register_close_reason', 'Reason for cash difference'));
            return false;
        }
        if (!approvalToken && PosnicPro.posCan && !PosnicPro.posCan('register_close')) {
            PosnicPro.requireManagerApproval('register_close', {}, function (approval) {
                if (current() && approval && approval.approval_token) PosnicPro.registers.registercloseFormSubmit(approval.approval_token);
            });
            return false;
        }
        PosnicPro.registers.reportReady = false;
        $('#register_cloeButton').prop('disabled', true);
        let registerCloseData = { cash_register_id: session, reviewed_cash: PosnicPro.registers.reviewedCash,
            reviewed_tenders: PosnicPro.registers.reviewedTenders, closing_reason: reason, approval_token: approvalToken };
        let params = {
            method: 'POST',
            url: 'registers/registerClose',
            quietStatuses: [409], // The close failure callback owns the alert and focused Retry.
            data: JSON.stringify(Object.assign(registerCloseData))
        };
        PosnicPro.request(params, function (response) {
            if (!current()) return;
            if (response.type === 'success') {
                db.currentregister.put({id: '1', register_id: PosnicPro.local.get('register_id'),
                    register_name: PosnicPro.local.get('register_name'), register_status: 'close'});
                $(".cash_Intable").empty('');
                $(".cash_Outtable").empty('');
                $("#register_open_float").val('0.00');
                $("#register_add_payment_description").val('');
                $("#denomTotal").html('');
                // $('#addCashcalculation').show(); // Hidden by user request
                $('#editCashcalculation').hide();
                PosnicPro.local.set('Registerstatus', 'Closed');
                PosnicPro.local.set('userRegisterStatus', 'Closed');
                PosnicPro.local.set('cash_register_id', '');
                PosnicPro.registers.printRegisterscreen(session);
                $('.register_details_data').hide();
                PosnicPro.registers.renderOverview();
                $(".register_details_visibledata").hide();
                PosnicPro.commonDate();
                PosnicPro.alert(response.type, response.message);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            if (!current()) return;
            // A known conflict kept the shift open. Retry reloads its tally only.
            var body = xhr && xhr.responseJSON;
            if (body && xhr.status === 409 && body.data && body.data.code === 'REGISTER_REVIEW_CHANGED') {
                PosnicPro.registers.reviewChanged(body.message);
                return;
            }
            $('.register_details_data,.register_details_visibledata').hide();
            PosnicPro.registers.renderOverview();
            PosnicPro.alert('error', (xhr.responseJSON && xhr.responseJSON.message) ||
                PosnicPro.i18n.t('lang_register_close_unknown', 'Close not confirmed. Check the register status and history before continuing.'));
        });
        return false;
    },

    // Close and history both fetch the saved session before printing.
    printRegisterscreen: function (id, finish) {
        var branch = PosnicPro.local.get('branch_id_set');
        function current() {
            return branch === PosnicPro.local.get('branch_id_set') && (!finish || finish());
        }
        function unavailable() {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_register_print_unknown', 'Check the saved register report before printing.'));
        }
        let params = {
            url: 'registers/getCashRegister',
            data: {
                id: id
            }
        };
        PosnicPro.get(params, function (response) {
            if (!current()) return;
            var data = response.data;
            var summary = data && data.reconciliation;
            if (!summary || !Array.isArray(summary.rows) || !summary.rows.length || data.register_status !== 'Closed' || String(data._id) !== String(id)) {
                unavailable();
                return;
            }
            // A historical print must not rewrite the current operator or till.
            var sheet = $('#printRegister_a4_form').clone();
            if (!sheet.length) { unavailable(); return; }
            sheet.find('.print_store_name').text(data.branch_name || '—');
            sheet.find('.print_register_name').text(data.register_name);
            sheet.find('.print_registeropendate').text(data.register_opendate);
            sheet.find('.print_registerclosedate').text(data.register_closedate);
            sheet.find('.print_register_session').text(data._id);
            sheet.find('.print_register_currency').text(data.currencyCode || '');
            sheet.find('.print_register_actor').text(data.register_closed_by || '—');
            sheet.find('.print_register_note').text(data.payment_note || '—');
            sheet.find('.print_register_reason').text(data.closing_reason || '—');
            var body = sheet.find('#payment_types_print_tbody').empty();
            summary.rows.forEach(function (row) {
                var tr = $('<tr>');
                $('<td>').text(row.method).appendTo(tr);
                [row.expected, row.counted, row.difference].forEach(function (value) {
                    $('<td>').attr('align', 'right').text(value == null ? '—' : value.toFixed(summary.digits)).appendTo(tr);
                });
                body.append(tr);
            });
            sheet.find('.currentUser').text(data.current_user);
            sheet.find('#opening_Amount').text(data.opening_float == null ? '—' : Number(data.opening_float).toFixed(summary.digits));
            sheet.find('#in_Amount').text(summary.cashIn.toFixed(summary.digits));
            sheet.find('#out_Amount').text(summary.cashOut.toFixed(summary.digits));
            sheet.find('#received_Amount').text(summary.received.toFixed(summary.digits));
            PosnicPro.registers.showInvoiceShare(sheet.find('#received_Amount'), summary.collections, summary.digits);
            sheet.find('#refund_Amount').text(summary.refunds.toFixed(summary.digits));
            sheet.find('#net_Amount').text(summary.net.toFixed(summary.digits));
            sheet.find('#total_sale').text(summary.total.toFixed(summary.digits));
            sheet.find('#total_transaction').text(summary.transactions);

            try {
                PosnicPro.registers.printSummaryFrame(sheet.html());
            } catch (_) {
                unavailable();
            }
        }, function () {
            if (current()) unavailable();
        });
        return false;
    },
    // Keep this inside the receipt cell so it cannot be mistaken for
    // another tender or added to the total when reading a printed report.
    showInvoiceShare: function (received, collections, digits) {
        var cell = received.parent();
        cell.children('.register-invoice-share').remove();
        if (!(collections > 0)) return;
        var detail = $('<div class="register-invoice-share">').css({
            fontSize: '0.92em', fontWeight: 'normal', marginBlockStart: '0.25em'
        });
        detail.append($('<span>').text(PosnicPro.i18n.t('lang_invoices_title', 'Invoices')), ' · ',
            $('<bdi dir="ltr">').text(collections.toFixed(digits)));
        cell.append(detail);
    },
    printSummaryFrame: function (contents) {
        var frame = $('<iframe aria-hidden="true">')
            .css({ position: 'absolute', top: '-1000000px' }).appendTo('body');
        var view = frame[0].contentWindow;
        var doc = view.document;
        doc.documentElement.dir = document.documentElement.dir;
        doc.head.innerHTML = '<style>@page{size:auto;margin:0}body{margin:15px;overflow-wrap:anywhere}</style>';
        doc.body.innerHTML = contents;
        if (PosnicPro.local.get('print_url') === 'true') {
            $('<div>').css('text-align', 'center').text(PosnicPro.BRAND_URL).appendTo(doc.body);
        }
        view.onafterprint = function () { frame.remove(); };
        try {
            view.print();
        } catch (error) {
            frame.remove();
            throw error;
        }
    },
    // register in /out detail saved cash register collection
    registerInOutSubmit: function () {
        const register = PosnicPro.registers;
        const session = register.reportSession;
        const branch = register.reportBranch;
        const requestId = register.reportRequestId;
        if (!register.reportReady || register.movementPending || register.countPending || register.denomPending || !session ||
            branch !== PosnicPro.local.get('branch_id_set') || session !== PosnicPro.local.get('cash_register_id')) return false;
        if (!register.canMoveCash() || register.notePending || !$('#hide_show_cashbutton').is(':visible')) return false;
        const incoming = $('#cash_button_Incheck').is(':visible');
        const amount = Number($(incoming ? '#cash_button_amount' : '#cash_outbutton_amount').val());
        if (!Number.isFinite(amount) || amount <= 0) {
            PosnicPro.alert('error', PosnicPro.i18n.t('lang_positive_cash_amount', 'Enter an amount greater than zero.'));
            return false;
        }
        const input = {
            cash_register_id: session,
            in_amount: incoming ? amount : 0, out_amount: incoming ? 0 : amount,
            in_description: incoming ? $('#cash_button_note').val() : '',
            out_description: incoming ? '' : $('#cash_outbutton_note').val()
        };
        const signature = JSON.stringify(input);
        if (register.movementSignature !== signature) {
            register.movementKey = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
            register.movementSignature = signature;
        }
        input.movement_id = register.movementKey;
        const form = $('#hide_show_cashbutton');
        const owner = form.data('movementOwner');
        if (owner !== JSON.stringify([branch, session, PosnicPro.local.get('userid')])) return false;
        register.movementPending = true;
        $('#cash-movement-status').remove();
        form.attr('aria-busy','true').find('input,textarea').prop('readOnly',true);
        form.find('button').add('#register_cloeButton').prop('disabled', true);
        function finish(response, status) {
            register.movementPending = false;
            form.removeAttr('aria-busy').find('input,textarea').prop('readOnly',false);
            form.find('button').prop('disabled', false);
            if (requestId !== register.reportRequestId || branch !== PosnicPro.local.get('branch_id_set')) return;
            register.cashReportRegister($('#register_id_hidden').val(), {
                owner, incoming, id:input.movement_id, inAmount:input.in_amount, outAmount:input.out_amount,
                accepted:response?.type === 'success',
                refusal:status >= 400 && status < 500 && typeof response?.message === 'string' ? response.message : ''
            });
        }
        PosnicPro.request({method:'POST', url:'registers/registerInDetail', timeout:20000, data:JSON.stringify(input)},
            response => finish(response), xhr => finish(xhr?.responseJSON, xhr?.status));
        return false;
    },
    //different cash,card calculation
    cashOnRegisterValueCheck: function (val) {
        if ($('#counted_cash_amount').text() !== '') {
            let cash_Amount = isNaN(val) ? 0 : val
            var diffrent_cash = parseFloat(cash_Amount) - parseFloat($('#expected_cash_amount').html());
            $('#diffrent_cash_amount').html(diffrent_cash.toFixed(2));
        } else if (($('#counted_cash_amount').text() == '') && $('#expected_cash_amount').html() !== '') {
            var diffrent_cash = -$('#expected_cash_amount').html();
            $('#diffrent_cash_amount').html(diffrent_cash.toFixed(2));
        } else {
            $('#diffrent_cash_amount').html('0.00');
        }
    },
    creditOnRegisterValueCheck: function (val) {
        if ($('#counted_card_amount').text() !== '') {
            let card_Amount = isNaN(val) ? 0 : val
            var diffrent_card = parseFloat(card_Amount) - parseFloat($('#expected_card_amount').html());
            $('#diffrent_card_amount').html(diffrent_card.toFixed(2));
        } else if (($('#counted_card_amount').text() == '') && $('#expected_card_amount').html() !== '') {
            var diffrent_card = -$('#expected_card_amount').html();
            $('#diffrent_card_amount').html(diffrent_card.toFixed(2));
        } else {
            $('#diffrent_card_amount').html('0.00');
        }
    },
    chequeOnRegisterValueCheck: function (chequevalue) {
        if ($('#counted_cheque_amount').text() !== '') {
            let cheque_Amount = isNaN(chequevalue) ? 0 : chequevalue
            var diffrent_cheque = parseFloat(cheque_Amount) - parseFloat($('#expected_cheque_amount').html());
            $('#diffrent_cheque_amount').html(diffrent_cheque.toFixed(2));
        } else if (($('#counted_cheque_amount').text() == '') && $('#expected_cheque_amount').html() !== '') {
            var diffrent_cheque = -$('#expected_cheque_amount').html();
            $('#diffrent_cheque_amount').html(diffrent_cheque.toFixed(2));
        } else {
            $('#diffrent_cheque_amount').html('0.00');
        }
    },

    registerCheckTime: function () {
        if (PosnicPro.local.get('Registerstatus') !== 'Closed' && PosnicPro.local.get('RegisterId') !== null) {
            var register_Name = PosnicPro.local.get('RegisterName');
            var register_Id = PosnicPro.local.get('RegisterId');
            var url = 'registers/registeropendateFilter';
            var params = {
                url: url,
                data: {
                    register_name: register_Name,
                    register_Id: register_Id
                }
            };
            PosnicPro.get(params, function (response) {
                if (response.type === 'success') {
                    var data = response.data;
                    var register_opendate = data.register_opendate;
                    var currentDate = moment(new Date(), "MM/DD/YYYY HH:mm:ss a");
                    var registerDate = moment(register_opendate, "MM/DD/YYYY HH:mm:ss a");
                    var hoursDiff = moment(currentDate).diff(moment(registerDate), 'hours');
                    var dayDiff = currentDate.diff(registerDate, 'day');

                    if (hoursDiff > '24') {
                        $('#register_time_track').modal('show');
                        var regsiterName = data.register_name;
                        $('.cash_register_name').html(regsiterName);
                        $('.register_day_differ').html(dayDiff);
                        $('.cash_register_date').html(PosnicPro.local.get('openDate'));
                    } else {
                        $('#register_time_track').modal('hide');
                    }
                }
            }, function (xhr) {
                var response = jQuery.parseJSON(xhr.responseText);
                PosnicPro.alert(response.type, response.message);
            });
        }
    },
    // register cash denomination 
    cashdenomValueCheck: function (value, field, id) {
        $("#total_" + id).text('');
        var line_total = (value * field);
        $("#total_" + id).text(line_total, 2);
        var granadTotal = 0;
        $('.totaldenom_value').each(function () {
            granadTotal += parseFloat(this.innerHTML);
        });
        $('#TotalCashValue').number(granadTotal, 2);
    },
    addCashcalculation: function () {
        $(".infobar-settings-sidebar-overlay").css({"background": "rgba(0,0,0,0.4)", "position": "fixed"});
        $("#infobar-settings-sidebar-denom").addClass("sidebarshow");
        $(".denomination_title_name").html(PosnicPro.i18n.t('lang_nav_add', 'Add'));
        $('.denomination_submit_button').html(PosnicPro.i18n.t('lang_save_title', 'Save'));
        var params = {
            url: 'registers/getcashField'
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                var data = response.data;
                if (data !== null) {
                    $('.hide_null_denomination').show();
                    $('.total_pading,#denom_datastore').css("visibility", "visible");
                    $('#denom_addnewfield').css("visibility", "hidden");
                    $('#denom_append tbody').children("tr").remove();
                    $("#TotalCashValue").html('0');
                    var currency = PosnicPro.local.get('currencySign');
                    for (var i = 0; i < data.length; i++) {
                        var row = data[i];
                        var data_item = row.cashfield;
                        var id = row.cashfiled_id.$oid;
                        var trow = '<tr id="denom_' + (i + 1) + '" >' +
                                '<td id="denomLineId_' + id + '" style="display:none;">' + id + '</td>' +
                                '<td id="denomLineItemId_' + (i + 1) + '" style="display:none;">' + (row.cashfiled_id.$oid) + '</td>' +
                                '<td id="denom_cash_' + row.cashfiled_id.$oid + '" class="col-sm-2">' + row.cashfield + '</td>' +
                                '<td class="col-sm-1"><span>x</span></td>' +
                                '<td id="denom_value_' + row.cashfiled_id.$oid + '" class="col-sm-4"><input class="form-control border-control" id="inputdenom_value_' + row.cashfiled_id.$oid + '" type="number" name="countcash_value[]" value="" onkeypress="return PosnicPro.isNumber(event)" onchange="PosnicPro.registers.cashdenomValueCheck(this.value,' + data_item + ',\'' + id + '\');"  min="0" step="1" minlength="1" maxlength="20" placeholder="0" style=" width: 70px; height: 40px;"></td>' +
                                '<td class="col-sm-1"><span>=</span></td>' +
                                '<td class="text-right">' + currency + '</td><td id="denom_amount_' + row.cashfiled_id.$oid + '" class="col-sm-3"><div class="totaldenom_value" name="totalDenomAmonut[]" id="total_' + row.cashfiled_id.$oid + '">0</td></tr>';
                        $('#denom_append tbody').append(trow);
                    }
                } else {
                    $('.total_pading,#denom_datastore').css("visibility", "hidden");
                    $('#denom_addnewfield').css("visibility", "visible");
                    $('.hide_null_denomination').hide();
                }
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    editCashcalculation: function () {
        $(".infobar-settings-sidebar-overlay").css({"background": "rgba(0,0,0,0.4)", "position": "fixed"});
        $("#infobar-settings-sidebar-denom").addClass("sidebarshow");
        $(".denomination_title_name").html(PosnicPro.i18n.t('lang_edit_title', 'Edit'));
        $('.denomination_submit_button').show().html(PosnicPro.i18n.t('lang_refresh_title', 'Update'));
        $('#denom_datastore').css("visibility", "visible");
        var url = 'registers/editCashDenomination';
        var params = {
            url: url,
            data: {
                id: PosnicPro.record_id
            }
        };
        PosnicPro.get(params, function (response) {
            if (response.type === 'success') {
                var data = response.data.cashfield['0'];
                $('#denom_append tbody').children("tr").remove();
                var total = 0;
                var currency = PosnicPro.local.get('currencySign');
                for (var i = 0; i < data.length; i++) {
                    var row = data[i];
                    var data_item = parseFloat(row.cash);
                    total += parseFloat(row.amount);
                    var id = row.id;
                    var value = parseFloat(row.value);
                    var trow = '<tr id="denom_' + (i + 1) + '" >' +
                            '<td id="denomLineId_' + id + '" style="display:none;">' + id + '</td>' +
                            '<td id="denomLineItemId_' + (i + 1) + '" style="display:none;">' + id + '</td>' +
                            '<td id="denom_cash_' + id + '" class="col-sm-2">' + data_item + '</td>' +
                            '<td class="col-sm-1"><span>x</span></td>' +
                            '<td id="denom_value_' + id + '" class="col-sm-4"><input class="form-control border-control" id="inputdenom_value_' + id + '" type="number" name="countcash_value[]" value=' + value + ' onkeypress="return PosnicPro.isNumber(event)" onchange="PosnicPro.registers.cashdenomValueCheck(this.value,' + data_item + ',\'' + id + '\');"  min="0" step="1" minlength="1" maxlength="20" placeholder="0"></td>' +
                            '<td class="col-sm-1"><span>=</span></td>' +
                            '<td class="text-right">' + currency + '</td><td id="denom_amount_' + id + '" class="col-sm-3"><div class="totaldenom_value" name="totalDenomAmonut[]" id="total_' + id + '">' + parseFloat(row.amount).toFixed(2) + '</td></tr>';
                    $('#denom_append tbody').append(trow);

                }
                $('#TotalCashValue').number(total, 2);
                $('span.number').number(true, 2);
            } else {
                PosnicPro.alert(response.type, response.message);
            }
        }, function (xhr) {
            var response = jQuery.parseJSON(xhr.responseText);
            PosnicPro.alert(response.type, response.message);
        });
    },
    //cash denom value saved collection
    registerDenomSubmit: function () {
        var denom_detail = $('#denom_append tbody tr').map(function () {
            var itemid = $(this).find('td:first-child').text();
            return {
                id: $('#denomLineId_' + itemid).text(),
                cash: $('#denom_cash_' + itemid).text(),
                value: $('#inputdenom_value_' + itemid).val(),
                amount: $('#denom_amount_' + itemid).text()
            };
        }).get(denom_detail);
        var register_data = {
            register_id: PosnicPro.record_id
        };
        var denom_data = {
            denomination_values: denom_detail
        };
        var method = 'POST';
        var url = 'registers/registerDenomsubmit';
        var params = {
            method: method,
            url: url,
            data: JSON.stringify(Object.assign(denom_data, register_data))
        };
        PosnicPro.request(params, function (response) {
            if (response.type === 'success') {
                PosnicPro.registers.viewDenomination(response.data.cashfield);
                $(".infobar-settings-sidebar-overlay").css({"background": "transparent", "position": "initial"});
                $("#infobar-settings-sidebar-denom").removeClass("sidebarshow");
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
};

$('#cash_button_in,#cash_button_out').on('click',function () {
    const reg = PosnicPro.registers;
    if (!reg.canMoveCash() || !reg.reportReady || reg.movementPending || reg.notePending) return;
    $('#cash-movement-status,.buttoncashed .movement-check').remove();
    const incoming = this.id === 'cash_button_in';
    $('#hide_show_cashbutton').show();
    $('.cash_outbutton,.cash_button_Outcheck').toggle(!incoming);
    $('.cash_inbutton,.cash_button_Incheck').toggle(incoming);
    $('#cash_button_in,#cash_button_out').attr('aria-controls','hide_show_cashbutton').attr('aria-expanded','false');
    $(this).attr('aria-expanded','true');
    const title = $(this).text();
    $(incoming ? '#cash_button_note' : '#cash_outbutton_note')
        .attr('aria-label',title+' · '+PosnicPro.i18n.t('lang_note','Note'));
    $(incoming ? '#cash_button_amount' : '#cash_outbutton_amount')
        .attr({'aria-label':title+' · '+PosnicPro.i18n.t('lang_amount_title','Amount'),inputmode:'decimal'}).trigger('focus');
});

$('#hide_show_cashbutton').on('keydown',function (event) {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    $(this).find('.close_cashinOutbutton').trigger('click');
});

jQuery('#open_register_log').click(function () {
    $(this).data('clicked', true);
    $("#register_status").val("Opened");
});
jQuery('#register_cloeButton').click(function () {
    $(this).data('clicked', true);
    $("#register_status").val("Closed");
});

jQuery('.close_cashinOutbutton').click(function () {
    if (PosnicPro.registers.movementPending) return;
    $('#cash-movement-status').remove();
    const opener = $('#cash_button_Incheck').is(':visible') ? '#cash_button_in' : '#cash_button_out';
    $('#cash_button_amount,#cash_outbutton_amount,#cash_button_note,#cash_outbutton_note').val('');
    $('#hide_show_cashbutton').hide();
    $('#cash_button_in,#cash_button_out').attr('aria-expanded','false');
    $(opener).trigger('focus');

});

// The worksheet is independent of the confirmed cash tally. All amounts are
// accumulated in the register's minor units, including fractional coins.
PosnicPro.registers.checkDenominationAccess = function (totalSales, expectedCash) {
    this.denomAllowed = totalSales > 0 || expectedCash > 0 || !!this.hasDenominationData;
    this.updateRegisterDenomTotal();
};

PosnicPro.registers.initRegisterDenominationButtons = function (digits, currency, saved) {
    var reg = this, scale = Math.pow(10, digits);
    var rows = new Map();
    var grid = $('#register_render_amount').empty();
    $('#register-sheet-status').remove();
    $('<span id="register-sheet-status" role="status" class="d-block"></span>')
        .insertAfter($('#denomTotal').parent());
    var configured = PosnicPro.sales.SaleDenomination;
    var values = configured && configured.length ? configured.map(function (item) { return item.amount; }) :
        PosnicPro.sales.defaultDenominations();
    function add(face, count) {
        var value = Number(face), units = Math.round(value * scale);
        if (!Number.isSafeInteger(units) || units <= 0 || units / scale !== value ||
            !Number.isSafeInteger(count) || count < 0) return false;
        rows.set(units, (rows.get(units) || 0) + count);
        return true;
    }
    values.forEach(function (face) { add(face, 0); });
    reg.denomInvalid = false;
    // A saved session can include a coin no longer in the branch defaults.
    Object.keys(saved || {}).forEach(function (key) {
        if (key === 'remove_id') return;
        if (!Array.isArray(saved[key])) { reg.denomInvalid = true; return; }
        saved[key].forEach(function (item) {
            if (!item || !add(item.cash, Number(item.value))) reg.denomInvalid = true;
        });
    });
    reg.denomDigits = digits;
    reg.denomCurrency = currency;
    $('#register_note_currency').text(currency || '');
    reg.denomInputs = [];
    reg.denomPending = false;
    var t = PosnicPro.i18n.t.bind(PosnicPro.i18n);
    var format;
    var options = {useGrouping: false, maximumFractionDigits: digits};
    try {
        format = new Intl.NumberFormat(document.documentElement.lang || undefined, options);
    } catch (_) {
        format = new Intl.NumberFormat(undefined, options);
    }
    Array.from(rows.keys()).sort(function (a, b) { return a - b; }).forEach(function (units) {
        var face = units / scale;
        var amount = format.format(face);
        var name = (currency ? currency + ' ' : '') + amount;
        var group = $('<div class="register-note" role="group">').attr('aria-label', name).appendTo(grid);
        var plus = $('<button type="button">').attr('aria-label', t('lang_increase','Increase') + ' ' + name)
            .append($('<bdi dir="ltr">').text(amount + ' +')).appendTo(group);
        var input = $('<input type="text" inputmode="numeric" autocomplete="off" dir="ltr" placeholder="0">')
            .attr('data-face', String(face)).attr('aria-label', t('lang_quantity','Quantity') + ' ' + name).val(rows.get(units) || '').appendTo(group);
        var minus = $('<button type="button">').text('−')
            .attr('aria-label', t('lang_decrease','Decrease') + ' ' + name).appendTo(group);
        reg.denomInputs.push({ units: units, input: input, minus: minus, savedValue: input.val() });
        function step(delta) {
            var number = Number(input.val());
            if (!Number.isSafeInteger(number) || number < 0 || !reg.denomAllowed || reg.denomPending) return;
            input.val(Math.max(0, number + delta) || '').trigger('input');
        }
        plus.on('click', function () { step(1); });
        minus.on('click', function () { step(-1); });
        input.on('focus', function () { this.select(); })
            .on('input', function () {
                $('#register-sheet-status').empty();
                reg.updateRegisterDenomTotal();
            })
            .on('keydown', function (event) {
                if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
                if (['+', '-', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
                    event.preventDefault();
                    step(event.key === '+' || event.key === 'ArrowUp' ? 1 : -1);
                } else if (event.key === 'Enter') {
                    event.preventDefault();
                    var inputs = grid.find('input');
                    var next = inputs.eq(inputs.index(this) + 1);
                    (next.length ? next : $('#apply_register_count')).trigger('focus');
                }
            });
    });
    reg.updateRegisterDenomTotal();
    reg.savedDenomAmount = saved ? reg.denomAmount : '';
};

PosnicPro.registers.updateRegisterDenomTotal = function () {
    var reg = this, total = 0, valid = !reg.denomInvalid, data = [];
    var scale = Math.pow(10, reg.denomDigits);
    var disabled = !reg.denomAllowed || reg.denomPending;
    $('#register_render_amount').find('button,input').prop('disabled', disabled);
    (reg.denomInputs || []).forEach(function (row) {
        var text = row.input.val(), count = Number(text), amount = count * row.units;
        var ok = /^\d*$/.test(text) && Number.isSafeInteger(amount) && Number.isSafeInteger(total + amount);
        row.input.attr('aria-invalid', String(!ok));
        row.minus.prop('disabled', disabled || !ok || !count);
        if (!ok) { valid = false; return; }
        if (count) {
            total += amount;
            data.push({cash: String(row.units / scale), value: String(count), amount: (amount / scale).toFixed(reg.denomDigits)});
        }
    });
    reg.denomRows = valid ? data : [];
    reg.denomAmount = valid ? (total / scale).toFixed(reg.denomDigits) : '';
    $('#denomTotal').text(reg.denomAmount || '—');
    $('#apply_count_value').text(valid && total ? reg.denomAmount : '');
    $('#apply_register_count,#saveDenominationBtn,#updateDenominationBtn')
        .prop('disabled', disabled || !valid || !total);
    $('#register_delete_sheet').prop('disabled', !reg.hasDenominationData || disabled).toggle(!!reg.hasDenominationData);
    $('#register_delete_confirm').prop('disabled', !reg.hasDenominationData || disabled);
};

PosnicPro.registers.saveDenominationData = function () {
    return this.writeRegisterWorksheet(false);
};
PosnicPro.registers.writeRegisterWorksheet = function (remove) {
    var reg = this, id = reg.reportSession, requestId = reg.reportRequestId;
    function current() {
        return reg.reportReady && reg.reportRequestId === requestId && id && id === reg.reportSession &&
            id === PosnicPro.local.get('cash_register_id') && reg.reportBranch === PosnicPro.local.get('branch_id_set');
    }
    if (!current() || !reg.denomAllowed || reg.denomPending || reg.countPending || reg.movementPending) return;
    reg.updateRegisterDenomTotal();
    if (!remove && !reg.denomRows.length) return;
    reg.denomPending = true;
    $('#register-sheet-status').empty();
    $('#register_cloeButton').prop('disabled', true);
    reg.updateRegisterDenomTotal();
    function finish(response) {
        if (!current()) return;
        reg.denomPending = false;
        if (!reg.countPending && !reg.movementPending) $('#register_cloeButton').prop('disabled', false);
        if (response && response.type === 'success') {
            if (remove) {
                reg.viewDenomination(null);
                $('#delete_denomination_modal').modal('hide');
            } else {
                reg.denomInputs.forEach(function (row) { row.savedValue = row.input.val(); });
                reg.savedDenomAmount = reg.denomAmount;
                reg.hasDenominationData = true;
                $('#saveDenominationBtn').hide();
                $('#updateDenominationBtn').show().css({opacity: '', cursor: ''});
            }
        }
        reg.updateRegisterDenomTotal();
        // Keep worksheet confirmation next to the amount it describes. A
        // generic success toast can outlive the request and cover a close conflict.
        if (response && response.type === 'success') {
            $('#register-sheet-status').text(remove && response.message ? response.message
                : PosnicPro.i18n.t('lang_saved', 'Saved.'));
        } else if (response && response.type) PosnicPro.alert(response.type, response.message);
        else PosnicPro.alert('error', PosnicPro.i18n.t('lang_register_open_unknown','Check the register status before trying again.'));
    }
    var request = remove ? {
        method: 'DELETE', url: 'registers/deleteCashDenomination',
        data: JSON.stringify({id: id})
    } : {
        method: 'POST', url: 'registers/registerDenomsubmit',
        data: JSON.stringify({register_id: id, denomination_values: reg.denomRows})
    };
    request.timeout = 20000;
    PosnicPro.request(request, finish, function () { finish(null); });
};
PosnicPro.registers.updateDenominationData = PosnicPro.registers.saveDenominationData;

$(document).on('click', '.register-open-btn', function () {
    PosnicPro.registers.promptOpen(parseInt($(this).data('idx'), 10));
});

// A reversal needs the same permission as the original cash movement.
$(document).on('click', '.delete-cashinout-btn', function() {
    if (!PosnicPro.registers.canMoveCash()) return;
    var $row = $(this).closest('tr');
    var type = $row.data('type');
    var index = $row.data('index');
    
    // Set the type text in modal
    $('#cashinout_type_text').text(type === 'in' ? PosnicPro.i18n.t('lang_cash_in_title', 'Cash In') : PosnicPro.i18n.t('lang_cash_out_title', 'Cash Out'));
    
    const opener = this;
    const modal = $('#delete_cashinout_modal');
    const confirm = $('#confirm_delete_cashinout');
    const reg = PosnicPro.registers;
    if (!reg.reportReady || reg.movementPending || reg.notePending || reg.denomPending || reg.countPending) return;
    const field = $('#cash_reversal_reason').val($(opener).data('reasonDraft') || '').removeAttr('aria-invalid');
    $(opener).removeData('reasonDraft').removeAttr('aria-describedby');
    $row.find('#cash-movement-status').remove();
    const summary = $('#cashinout_type_text');
    summary.append(document.createTextNode(' · '), $row.find('.movement-ref').clone(),
        document.createTextNode(' · '), $row.find('.movement-value').clone(),
        document.createTextNode(' · '), $row.find('.register_user_fields').clone(),
        $row.find('.movement-note').clone());
    modal.find('.modal-title').attr('id','cash-reversal-title');
    confirm.data({session:reg.reportSession, index, type, movementId:$row.data('movementId'), requestId:reg.reportRequestId})
        .text(PosnicPro.i18n.t('lang_reverse_movement','Reverse cash entry'));
    modal.attr({'aria-labelledby':'cash-reversal-title','aria-describedby':'cashinout_type_text'})
        .appendTo(document.body).off('.cashReview')
        .on('hide.bs.modal.cashReview',function(event) {
            if (reg.movementPending) event.preventDefault();
        }).one('shown.bs.modal.cashReview',function () {
            field.trigger('focus');
        }).one('hidden.bs.modal.cashReview',function () {
            if (opener.isConnected && reg.reportReady) opener.focus();
        }).modal('show');
});

$('#confirm_delete_cashinout').off('click').on('click', function() {
    const reg = PosnicPro.registers;
    if (reg.movementPending) return;
    if (!reg.canMoveCash() || $(this).data('requestId') !== reg.reportRequestId) {
        $('#delete_cashinout_modal').modal('hide');
        return;
    }
    const index = $(this).data('index');
    const type = $(this).data('type');
    const register_id = $(this).data('session');
    const field = $('#cash_reversal_reason');
    const reason = String(field.val() || '').trim();
    if (!reason) {
        field.attr('aria-invalid','true').one('input',function () { field.removeAttr('aria-invalid'); });
        field.trigger('focus');
        return;
    }
    if (!register_id || !PosnicPro.registers.reportReady || register_id !== PosnicPro.registers.reportSession ||
        register_id !== PosnicPro.local.get('cash_register_id') || PosnicPro.registers.reportBranch !== PosnicPro.local.get('branch_id_set')) {
        PosnicPro.alert('error', PosnicPro.i18n.t('lang_register_not_found_please_reload_the_page', 'Register not found. Please reload the page.'));
        $('#delete_cashinout_modal').modal('hide');
        return;
    }
    
    var params = {
        method: 'POST',
        url: 'registers/deleteCashInOut',
        quietStatuses: [409], // Explain the refusal beside the refreshed entry once.
        data: JSON.stringify({
            register_id: register_id,
            index: index,
            reason: reason,
            type: type
        })
    };
    
    const modal = $('#delete_cashinout_modal');
    const owner = $('#hide_show_cashbutton').data('movementOwner');
    const requestId = reg.reportRequestId;
    reg.movementPending = true;
    modal.find('button').prop('disabled',true);
    field.prop('readOnly',true);
    const id = $(this).data('movementId');
    function finish(xhr) {
        reg.movementPending = false;
        modal.find('button').prop('disabled',false);
        field.prop('readOnly',false);
        modal.modal('hide');
        if (requestId !== reg.reportRequestId || register_id !== PosnicPro.local.get('cash_register_id') ||
            reg.reportBranch !== PosnicPro.local.get('branch_id_set')) return;
        // The append-only journal is authoritative even if the reply was lost.
        const message = xhr?.responseJSON?.message;
        const refusal = xhr?.status === 409 && typeof message === 'string' ? message : '';
        reg.cashReportRegister($('#register_id_hidden').val(),{owner,reversal:index,type,id,reason,refusal});
    }
    params.timeout = 20000;
    PosnicPro.request(params,finish,finish);
});
