/* Counter KOT printing shares the kitchen queue. Browser dialog completion is
 * not proof that paper came out; only a printer result or cashier confirms it. */
(function () {
    'use strict';
    var active = null, busy = false, queued = [], leaseTimer, branchKey, branchVisit;
    var esc = function (value) { return PosnicPro.escapeHtml(String(value == null ? '' : value)); };
    function key(suffix) { return 'kot_counter_' + suffix + '_' + PosnicPro.local.get('branch_id_set'); }
    function current(visit) {
        return visit === branchVisit && branchKey === key('pending');
    }
    function automatic() { return PosnicPro.local.get(key('auto')) === 'true'; }
    function api(id, body) {
        return new Promise(function (resolve, reject) {
            PosnicPro.post({ url: 'sales/' + id + '/kotPrint', data: JSON.stringify(body) }, function (res) {
                if (res.type === 'success') resolve(res.data);
                else reject(new Error(res.message || PosnicPro.i18n.t('lang_kot_print_failed', 'Could not print the KOT.')));
            }, function (xhr) { var error = new Error(xhr.responseJSON && xhr.responseJSON.message || PosnicPro.i18n.t('lang_kot_print_failed', 'Could not print the KOT.')); error.status = xhr.status; reject(error); });
        });
    }
    function remember() {
        try {
            if (active && active.token) sessionStorage.setItem(key('pending'), JSON.stringify(active));
            else sessionStorage.removeItem(key('pending'));
        } catch (_) { /* Printing still works without session storage. */ }
    }
    // Table Orders replaces its children during refresh. Keep the live control
    // and its handler, without restarting the reservation or sending a job.
    let floorBox;
    function mountFloor(root) {
        if (!floorBox || root.style.display !== 'block' || !current(branchVisit)) return;
        const heading = root.querySelector('.kv2-heading');
        const refresh = heading?.querySelector('[data-action="refresh"]');
        if (refresh) refresh.before(floorBox[0]);
        else heading?.append(floorBox[0]);
    }
    function clearFeedback() {
        $('#kot-print-feedback,#kot-history-print-feedback').empty().prop('hidden', true);
        floorBox?.remove();
        floorBox = null;
    }
    function feedbackBox() {
        const bar = document.getElementById('kothistory_table_filter_buttons');
        if (location.hash === '#/kothistory' && bar) {
            let box = $('#kot-history-print-feedback');
            if (!box.length) box = $('<div id="kot-history-print-feedback" class="alert" hidden>').insertBefore(bar);
            return box;
        }
        const root = document.getElementById('kot_v2');
        if (root?.style.display === 'block' && /^#\/kot(?:_v2)?(?:\/|$)/.test(location.hash)) {
            if (!floorBox) floorBox = $('<div id="kot-floor-print-feedback" class="alert" hidden>');
            mountFloor(root);
            return floorBox;
        }
        return $('#kot-print-feedback');
    }
    function feedback(message, isError) {
        var box = feedbackBox().empty().prop('hidden', false)
            .toggleClass('alert-danger', !!isError).toggleClass('alert-info', !isError);
        $('<span>').attr('role', isError ? 'alert' : 'status').text(message).appendTo(box);
        // Printing belongs to the order's actions. Only an unfinished print
        // needs a page-level action so the cashier can reopen its confirmation.
        if (active) {
            const compact = box === floorBox;
            if (compact && !isError) box.find('[role=status]').addClass('sr-only');
            const control = $('<button type="button" class="btn btn-sm btn-outline-primary">')
                .text(PosnicPro.i18n.t('lang_kot_print_confirm', 'Confirm KOT printing'))
                .on('click', function () { restoreBranch(); confirmation(); });
            if (active.sale?.sales_id) $('<bdi>').text(active.sale.sales_id).appendTo(compact ? control : box);
            control.appendTo(box);
        }
    }
    function kitchenDetails(item) {
        var t = function (key, fallback) { return PosnicPro.i18n.t(key, fallback); };
        var details = [];
        if (item.seat) details.push(t('lang_kot_workspace_seat', 'Seat') + ' ' + item.seat);
        if (item.course) details.push(t('lang_kot_workspace_course', 'Course') + ' · ' + item.course);
        var warnings = (Array.isArray(item.allergies) ? item.allergies : []).concat(item.allergy_note).filter(Boolean);
        var raw = item.spice_level;
        var level = typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : 0;
        // Older counter tickets can have a word instead of a numeric choice.
        var legacy = typeof raw === 'string' && /^(mild|medium|spicy)$/i.test(raw) ? raw : '';
        var spice = [1,2,3].includes(level) ? level + '/3' : legacy;
        var note = item.item_note || item.item_description || '';
        return (details.length ? '<p dir="auto">' + esc(details.join(' · ')) + '</p>' : '') +
            (warnings.length ? '<p class="warning" dir="auto">' + esc(t('lang_kot_workspace_allergy', 'Allergy note')) +
                ' · ' + warnings.map(function (value) { return '<bdi>' + esc(value) + '</bdi>'; }).join(', ') + '</p>' : '') +
            (spice ? '<p dir="auto">' + esc(t('lang_kot_print_spice', 'Spice')) + ' · <bdi>' + esc(spice) + '</bdi></p>' : '') +
            (note ? '<p class="note" dir="auto">' + esc(note) + '</p>' :
                item.instruction_only === true ? '<p dir="auto">' + esc(t('lang_kot_workspace_note', 'Kitchen note')) + ' · —</p>' : '');
    }
    function kitchenUpdate() {
        return '<p class="warning" dir="auto">' + esc(PosnicPro.i18n.t('lang_kot_instruction_update',
            'Preparation update. Do not add another item.')) + '</p>';
    }
    function render(sale, width) {
        var titles = { new: PosnicPro.i18n.t('lang_kot_print_new', 'New Order'), modified: PosnicPro.i18n.t('lang_kot_print_additional', 'Running Order'),
            cancel: PosnicPro.i18n.t('lang_kot_print_cancelled', 'Cancelled Items'), copy: PosnicPro.i18n.t('lang_kot_print_copy', 'DUPLICATE KOT - Do not prepare again') };
        return '<!doctype html><html><head><meta charset="utf-8"><title>KOT</title><style>' +
            '@page{size:auto;margin:0}html,body{margin:0;padding:0;background:white;color:black}' +
            'body{font:12px/1.3 monospace;width:' + (width === '58' ? 48 : 72) + 'mm}' +
            'section{padding:1mm 0;break-after:page}section:last-child{break-after:auto}' +
            'h1{font-size:17px;text-align:center;margin:0 0 4px}p{margin:3px 0;overflow-wrap:anywhere}' +
            '.item{display:flex;gap:8px;border-top:1px dashed;padding:4px 0}.name{flex:1;min-width:0;overflow-wrap:anywhere}.qty{white-space:nowrap;font-weight:bold}.note{font-size:11px}.cancel .name{text-decoration:line-through}' +
            '.note{white-space:pre-wrap}.warning{font-weight:bold;border:1px solid;padding:3px}.item{break-inside:avoid}' +
            '</style></head><body>' + sale.print_jobs.map(function (job) {
                var prep = typeof job.preparation_note === 'string' ? job.preparation_note : sale.preparation_note;
                var noteOnly = job.note_only === true && job.items.length === 0;
                var heading = noteOnly && job.type === 'modified' ?
                    PosnicPro.i18n.t('lang_kot_workspace_note', 'Kitchen note') : titles[job.type] || titles.new;
                var date = job.timestamp || sale.updated_date || sale.created_date;
                var dateText = date && !isNaN(new Date(date).getTime()) ? new Date(date).toLocaleString() : date || '';
                return '<section><h1>' + esc(heading) + '</h1><p>' + esc(sale.sales_id || '') + '</p><p>' + esc(dateText) + '</p>' +
                    (sale.table_number ? '<p>' + esc(PosnicPro.i18n.t('lang_kot_print_table', 'Table')) + ': ' + esc(sale.table_number) + '</p>' : '') +
                    (sale.dine_type ? '<p>' + esc(PosnicPro.wording ? PosnicPro.wording.orderType(sale.dine_type) : sale.dine_type) + '</p>' : '') +
                    (sale.person_count ? '<p>' + esc(PosnicPro.i18n.t('lang_kot_print_covers', 'Covers')) + ': ' + esc(sale.person_count) + '</p>' : '') +
                    (noteOnly ? kitchenUpdate() : '') +
                    (prep ? '<p class="note" dir="auto">' + esc(prep) + '</p>' :
                        noteOnly ? '<p dir="auto">' + esc(PosnicPro.i18n.t('lang_kot_note_cleared', 'Kitchen note cleared')) + '</p>' : '') +
                    job.items.map(function (item) {
                        var correction = item.instruction_only === true;
                        var amount = Number(item.priced_at_table);
                        return '<div class="item ' + (job.type === 'cancel' ? 'cancel' : '') + '"><div class="name">' + (correction ? kitchenUpdate() : '') + '<strong dir="auto">' + esc(PosnicPro.printItemName ? PosnicPro.printItemName(item, 'kot') : item.item_name) + '</strong>' +
                            (Number.isFinite(amount) && amount > 0 ? '<p><strong>' + esc(PosnicPro.i18n.t('lang_amount', 'Amount')) + ': ' + esc(amount) + ' ' + esc(PosnicPro.i18n.t('lang_each', 'each')) + '</strong></p>' : '') +
                            kitchenDetails(item) + (correction ?
                            '<p dir="auto">' + esc(PosnicPro.i18n.t('lang_quantity', 'Quantity')) + ' ' + esc(item.item_quantity) + '</p></div>' :
                            '</div><div class="qty">× ' + esc(item.item_quantity) + '</div>') + '</div>';
                    }).join('') + (sale.sales_description ? '<p>' + esc(sale.sales_description) + '</p>' : '') + '</section>';
            }).join('') + '</body></html>';
    }
    function browserPrint(sale, visit) {
        return new Promise(function (resolve, reject) {
            var width = PosnicPro.local.get(key('width')) === '58' ? '58' : '80';
            var frame = $('<iframe title="KOT print" data-t-title="lang_kot_print" sandbox="allow-same-origin allow-modals">')
                .css({ position: 'fixed', left: '-10000px', top: 0, width: width + 'mm', height: '1000px', border: 0 });
            var timeout = setTimeout(function () { frame.remove(); reject(new Error(PosnicPro.i18n.t('lang_kot_print_failed', 'Could not print the KOT.'))); }, 15000);
            frame.on('load', function () {
                clearTimeout(timeout);
                try {
                    var win = frame[0].contentWindow;
                    if (window.PosnicReceiptPage) window.PosnicReceiptPage.fitDocument(win.document, { usePrinterPaper: true });
                    win.onafterprint = function () { frame.remove(); resolve({ dialog: true }); };
                    if (visit && !current(visit)) { frame.remove(); resolve({ cancelled:true }); return; }
                    win.focus(); win.print();
                } catch (error) { frame.remove(); reject(error); }
            });
            frame.attr('srcdoc', render(sale, width)).appendTo('body');
        });
    }
    function watchLease() {
        clearInterval(leaseTimer);
        if (!active || !active.token) return;
        const visit = branchVisit, job = active;
        leaseTimer = setInterval(function () {
            if (!current(visit) || job !== active) { restoreBranch(); return; }
            if (active && active.token) api(active.id, { action: 'renew', token: active.token }).catch(function (error) {
                if (current(visit) && job === active) { clearInterval(leaseTimer); feedback(error.message, true); }
            });
        }, 30000);
    }
    function closeDialog() { var dialog = document.getElementById('kot-print-confirm'); if (dialog) dialog.remove(); }
    function drain() { if (!busy && !active && queued.length) start(queued.shift(), true); }
    async function finish(action) {
        restoreBranch();
        if (!active || busy) return;
        const visit = branchVisit;
        busy = true;
        try {
            if (active.token) {
                try { await api(active.id, { action: action, token: active.token }); }
                catch (error) { if (action !== 'release' || error.status !== 409) throw error; }
            }
            if (!current(visit)) return;
            active = null; clearInterval(leaseTimer); remember(); closeDialog();
            feedback(action === 'confirm' ? PosnicPro.i18n.t('lang_sent_to_printer', 'Sent to printer') : PosnicPro.i18n.t('lang_kot_print_pending', 'KOT returned to the kitchen queue.'));
        } catch (error) { if (current(visit)) feedback(error.message, true); }
        finally { busy = false; setTimeout(drain, 0); }
    }
    function confirmation(error) {
        if (!active) return;
        const visit = branchVisit, job = active;
        const valid = () => current(visit) && job === active;
        closeDialog();
        var dialog = $('<dialog id="kot-print-confirm" aria-labelledby="kot-print-confirm-title">')
            .css({ border: '1px solid #ccd5e2', borderRadius: '10px', padding: '24px', maxWidth: '480px', width: 'calc(100% - 32px)' });
        const title = $('<h3 id="kot-print-confirm-title" tabindex="-1" autofocus>')
            .text(PosnicPro.i18n.t('lang_kot_print_question', 'Did the KOT print?')).appendTo(dialog);
        if (active.sale?.sales_id) $('<bdi>').text(active.sale.sales_id).appendTo(title);
        $('<p>').text(error || PosnicPro.i18n.t('lang_kot_print_confirm_help', 'Confirm only after the ticket comes out. Cancelling the print dialog does not mark it printed.')).appendTo(dialog);
        $('<button type="button" class="btn btn-primary mr-2">').text(PosnicPro.i18n.t('lang_kot_print_yes', 'Printed')).on('click', function () { if (valid()) finish('confirm'); }).appendTo(dialog);
        $('<button type="button" class="btn btn-outline-primary mr-2">').text(PosnicPro.i18n.t('lang_kot_print_retry', 'Print again')).on('click', function () { if (valid() && !busy) { closeDialog(); send(); } }).appendTo(dialog);
        $('<button type="button" class="btn btn-link mt-2">').text(PosnicPro.i18n.t('lang_kot_print_return', 'Return to kitchen queue')).on('click', function () { if (valid()) finish('release'); }).appendTo(dialog);
        dialog.on('cancel', function (event) {
            event.preventDefault();
            closeDialog();
            if (!valid()) return;
            feedback(PosnicPro.i18n.t('lang_kot_print_unconfirmed', 'KOT printing needs confirmation.'));
            feedbackBox().find('button').first().trigger('focus');
        });
        dialog.appendTo('body')[0].showModal();
        title.trigger('focus');
    }
    async function send() {
        restoreBranch();
        if (!active || busy) return;
        const visit = branchVisit;
        busy = true;
        try {
            // A suspended tab may have lost its reservation. Revalidate before
            // sending any bytes, including when the cashier chooses to retry.
            if (active.token) await api(active.id, { action: 'renew', token: active.token });
            if (!current(visit)) return;
            var kot = window.electronAPI && window.electronAPI.kot;
            // Keep an explicitly requested copy's identity across retries too.
            if (!active.sale._windowsPrintRequest) active.sale._windowsPrintRequest = active.token || window.crypto.randomUUID();
            var result = kot && kot.printTicket ? await kot.printTicket(active.sale) : { available: false };
            if (!current(visit)) return;
            if (result.available === false) {
                await browserPrint(active.sale, visit);
                if (current(visit)) confirmation();
                return;
            }
            if (result.pending) {
                const status = result.status && !/^queued$/i.test(result.status) ? result.status :
                    PosnicPro.i18n.t('lang_kot_print_unconfirmed','KOT printing needs confirmation.');
                feedback(result.error || status, !!result.error);
                return;
            }
            if (!result.success) throw new Error(result.error || PosnicPro.i18n.t('lang_kot_print_failed', 'Could not print the KOT.'));
            busy = false; await finish('confirm');
        } catch (error) { if (current(visit)) confirmation(error.message); }
        finally { busy = false; }
    }
    async function start(id, auto, copy) {
        restoreBranch();
        if (!id || busy) return;
        if (active) { confirmation(); return; }
        const visit = branchVisit;
        busy = true;
        feedback(PosnicPro.i18n.t('lang_kot_print_preparing', 'Preparing KOT…'));
        try {
            var result = await api(id, { action: 'prepare', copy: !!copy });
            if (!current(visit)) return;
            if (result.state === 'busy') { feedback(PosnicPro.i18n.t('lang_kot_print_elsewhere', 'The kitchen printer is already handling this KOT.')); return; }
            if (result.state === 'printed') {
                feedback(PosnicPro.i18n.t('lang_kot_print_already', 'This KOT has already been printed.'));
                if (!auto) $('<button type="button" class="btn btn-sm btn-outline-secondary ml-2">')
                    .text(PosnicPro.i18n.t('lang_kot_print_reprint', 'Reprint a copy')).on('click', function () { if (current(visit)) start(id, false, true); }).appendTo(feedbackBox());
                return;
            }
            active = { id: id, token: result.token, sale: result.sale };
            remember(); watchLease(); busy = false; await send();
        } catch (error) { if (current(visit)) feedback(error.message, true); }
        finally { busy = false; setTimeout(drain, 0); }
    }
    function loadSettings() {
        restoreBranch();
        $('#kot-counter-auto').prop('checked', automatic());
        $('#kot-counter-width').val(PosnicPro.local.get(key('width')) || '80');
    }
    function afterSave(id) {
        restoreBranch();
        if (!id) return;
        if (automatic()) { if (queued.indexOf(id) === -1) queued.push(id); drain(); }
    }
    function restoreBranch() {
        var current = key('pending');
        if (branchKey === current) return;
        branchVisit = {};
        branchKey = current; active = null; queued = []; clearInterval(leaseTimer); closeDialog();
        clearFeedback();
        if (!active) {
            try { active = JSON.parse(sessionStorage.getItem(key('pending')) || 'null'); } catch (_) { active = null; }
            if (active) watchLease();
        }
    }
    function restore() {
        restoreBranch();
        if (active) feedback(PosnicPro.i18n.t('lang_kot_print_unconfirmed', 'KOT printing needs confirmation.'));
        else clearFeedback();
        loadSettings();
    }
    $(document).on('change', '#kot-counter-auto, #kot-counter-width', function () {
        PosnicPro.local.set(key('auto'), String($('#kot-counter-auto').is(':checked')));
        PosnicPro.local.set(key('width'), $('#kot-counter-width').val() || '80');
        $('#kot-counter-saved').text(PosnicPro.i18n.t('lang_kot_print_settings_saved', 'Saved for this counter.'));
    });
    PosnicPro.kotPrint = { print: function (id) { return start(id, false); }, afterSave: afterSave,
        restore: restore, mountFloor: mountFloor, loadSettings: loadSettings, render: render, browserPrint: browserPrint };
}());
