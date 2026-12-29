/* Separate restaurant workspace. All writes use the existing scoped order services. */
(function () {
    'use strict';
    const P = PosnicPro,
        esc = (v) => P.escapeHtml(String(v ?? ''));
    const branch = () => P.local.get('branch_id_set');
    const enabled = () =>
        ['enable', 'true', '1', 'enabled'].includes(String(P.local.get('table_options')).toLowerCase());
    let activeScope = '';
    let historyReturn = null;
    const canReadHistory = () => enabled() && P.userACL?.sales?.read === true;
    const historyButton = () => canReadHistory()
        ? button(P.i18n.t('lang_table_kot_activity', 'Table / KOT activity'), 'ticketHistory')
        : '';
    let waitingForSettings = null;
    let settingsScope = '';

    function currentEntry(pending) {
        return pending.scope === scopeKey() && pending.hash === location.hash &&
            root()?.style.display === 'block';
    }

    function showSettingsStatus(message, retry = false, actionName = 'retrySettings') {
        const back = fromTableFinder() ? button(P.i18n.t('lang_back', 'Back'), 'finderBack', 'aria-keyshortcuts="Escape"') : '';
        const action = retry ? button(P.i18n.t('lang_retry', 'Retry'), actionName) : '';
        root().innerHTML = `<div class="kv2-heading">${back}<h1>${esc(P.i18n.t('lang_table_orders', 'Table orders'))}</h1></div>
            <p role="status">${esc(message)}</p>${action}`;
    }

    function awaitSettings(pending) {
        if (settingsScope === pending.scope) {
            showSettingsStatus(P.i18n.t('lang_enable_restaurant_to_use_table_orders', 'Enable Restaurant to use table orders.'));
            return;
        }
        waitingForSettings = pending;
        showSettingsStatus(P.i18n.t('lang_loading_3', 'Loading…'));
        pending.timer = setTimeout(() => {
            if (pending === waitingForSettings && currentEntry(pending)) {
                showSettingsStatus(P.i18n.t('lang_refresh_failed_try_again', 'Refresh failed. Try again.'), true);
            }
        }, 15000);
    }
    const state = {
        floor: [],
        sales: [],
        selected: null,
        sale: null,
        paymentMessage: '',
        paymentMethod: '',
        filter: 'active',
        tab: 'order',
        pending: false,
        draft: null,
        search: [],
        catalogue: [],
        categories: [],
        category: "",
        catalogueLoaded: false,
        busy: false,
        generation: 0,
    };
    const money = (value, ticket = state.sale) => P.kot.tableFormat(ticket || {}).money(value || 0);
    function tableAmounts(sales) {
        // Shared tables can include tickets opened under different currency policies.
        const groups = new Map();
        for (const ticket of sales) {
            const format = P.kot.tableFormat(ticket);
            const group = groups.get(format.key) || {format,total:0};
            group.total += Number(ticket.sales_total || 0);
            groups.set(format.key,group);
        }
        return [...groups.values()].map(({format,total}) =>
            '<bdi>' + esc(format.money(total)) + '</bdi>').join(' · ');
    }
    const ticketKey = sale => '\u001fticket:' + sale._id;
    const matchesPayment = (sale, key) => String(paymentTable(sale)) === key || ticketKey(sale) === key;
    const paymentTable = (s) =>
        /^take[\s_-]*away$/i.test(s.dine_type) ? 'takeaway:' + s._id : s.table_number;
    const time = (value, timeZone) => {
        if (!value) return '';
        const P = PosnicPro;
        const format = floorLocale();
        if (P.kothistory?.ticketDate)
            return P.kothistory.ticketDate(value, format.clocks, {timeOnly:true, timeZone});
        // Standalone floor without History can safely render zoned instants only.
        if (!/T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return '';
        try {
            return new Intl.DateTimeFormat(format.numbers.resolvedOptions().locale, {
                hour:'2-digit', minute:'2-digit', timeZone:timeZone || P.timeZone?.()
            }).format(new Date(value));
        } catch { return ''; }
    };
    const id = () => crypto.randomUUID();
    const root = () => document.getElementById('kot_v2');
    function requestError(response) {
        const error = new Error(response?.message || response?.error?.message || 'Connection failed. Your draft is retained.');
        error.details = response?.data || response?.error?.details || {};
        return error;
    }
    function api(method, url, data, timeout = 0) {
        if (activeScope && activeScope !== scopeKey())
            return Promise.reject(
                new Error('Branch or user changed. Reopen Table orders before continuing.'),
            );
        return new Promise((resolve, reject) =>
            P[method](
                {
                    url, timeout, data: method === 'get' ? data : JSON.stringify(data), processData: method === 'get',
                    // submitRound renders the capacity notice. Other refusals
                    // bubble to run(), which shows the actionable error once.
                    ...(url === 'sales/qrOrder' ? { quietStatuses: [422] } : {}),
                },
                (r) => {
                    if (activeScope && activeScope !== scopeKey()) {
                        reject(new Error('Branch or user changed. Reopen Table orders before continuing.'));
                        return;
                    }
                    if (r?.type === 'error' || r?.error || r?.status === false)
                        reject(requestError(r));
                    else resolve(r?.type === 'success' ? r.data : r);
                },
                (e) =>
                    reject(
                        requestError(e?.responseJSON),
                    ),
            ),
        );
    }
    function notify(message) {
        P.alert('info', message);
    }
    const cancellationReasons = () => [
        P.i18n.t('lang_kot_reason_customer_request','Customer requested'),
        P.i18n.t('lang_kot_reason_entry_error','Entered by mistake'),
        P.i18n.t('lang_kot_reason_duplicate_order','Duplicate order'),
        P.i18n.t('lang_item_unavailable','Item unavailable'),
        P.i18n.t('lang_kot_reason_customer_left','Customer left'),
    ];
    // Preserve the operator's own words. Repeating a shortcut never repeats a line.
    function appendTemplate(field, value) {
        const text = field.value.trim() ? field.value : '';
        if (text.split('\n').some(line => line.trim() === value)) return '';
        const next = text + (text && !text.endsWith('\n') ? '\n' : '') + value;
        if (next.length > field.maxLength) {
            const label = field.name === 'reason' ? P.i18n.t('lang_note_reason','Note / reason') :
                P.i18n.t('lang_kot_workspace_note','Kitchen note');
            return label + ' · ' + next.length + '/' + field.maxLength;
        }
        field.value = next;
        field.dispatchEvent(new Event('input', {bubbles:true}));
        return '';
    }
    const templates = (values, name) =>
        '<div class="kv2-templates">' +
        values
            .map(
                (v) =>
                    '<button type="button" data-template="' +
                    esc(v) +
                    '" data-field="' +
                    name +
                    '">' +
                    esc(v) +
                    '</button>',
            )
            .join('') +
        '</div>';
    const noteTemplates = values =>
        '<details class="kv2-note-templates"><summary>' + esc(P.i18n.t('lang_template','Template')) +
        '</summary>' + templates(values,'note') + '</details>';
    const button = (label, action, extra = '') =>
        `<button type="button" data-action="${action}" ${["editLine", "cancelLine"].includes(action) ? `title="${esc(label)}" aria-label="${esc(label)}"` : ""} ${extra}>${actionIcons[action] ? icon(actionIcons[action]) : ""}<span>${esc(label)}</span>${action === "actions" ? icon("chevron") : ""}</button>`;
    function scopeKey() {
        return 'posnic.kot-v2.draft:' + location.origin + ':' + branch() + ':' + P.local.get('username');
    }
    function persist() {
        if (state.draft) localStorage.setItem(scopeKey(), JSON.stringify(state.draft));
        else localStorage.removeItem(scopeKey());
    }
    function fromTableFinder() {
        if (state.draft || activeScope !== scopeKey()) return false;
        // Only traverse the immediately preceding same-origin entry. A referrer can be stale.
        const nav = window.navigation;
        const index = nav?.currentEntry?.index;
        if (!(index > 0)) return false;
        const previous = nav.entries()[index - 1]?.url;
        return previous === new URL('keyboard-sale.html', location.href).href;
    }
    async function run(fn) {
        if (state.busy) return;
        state.busy = true;
        try {
            await fn();
        } catch (e) {
            P.alert('error', e.message);
        } finally {
            state.busy = false;
        }
    }
    let refreshFeedback = '', refreshFeedbackTimer;
    // Keep only the button summary between redraws. Activation rechecks storage.
    let recoverySummary;
    function paintRecovery(refresh = true) {
        if (refresh) recoverySummary = undefined;
        const bar = root()?.querySelector('.kv2-heading');
        if (!bar || activeScope !== scopeKey()) return;
        const previous = bar.querySelector('[data-action="resumePayment"]');
        if (!state.draft && recoverySummary === undefined)
            recoverySummary = window.CaptainPayments?.recovery?.();
        const item = state.draft ? null : recoverySummary;
        if (previous && item && previous.dataset.attempt === item.id && previous.dataset.count === String(item.count)) return;
        previous?.remove();
        if (!item) return;
        const action = document.createElement('button');
        action.type = 'button';
        action.dataset.action = 'resumePayment';
        action.dataset.attempt = item.id;
        action.dataset.count = String(item.count);
        const label = P.i18n.t('lang_captain_payment_details','Payment details');
        action.textContent = '⚠ ' + label + ' · ';
        const detail = document.createElement('bdi');
        detail.translate = false;
        detail.textContent = item.count > 1 ? '(' + item.count + ')' : item.label;
        action.append(detail);
        action.title = P.i18n.t('lang_captain_payment_uncertain',
            'Payment status is not confirmed. Retry this request; do not collect the money again.');
        action.setAttribute('aria-label', action.textContent + '. ' + action.title);
        bar.querySelector('[data-action="refresh"]')?.before(action);
    }
    function paintRefreshFeedback() {
        const control = root()?.querySelector('[data-action="refresh"]');
        if (!control) return;
        const loading = refreshFeedback === 'loading';
        const label = loading ? PosnicPro.i18n.t('lang_refreshing', 'Refreshing…') : refreshFeedback === 'success' ? PosnicPro.i18n.t('lang_orders_updated', 'Orders updated') : refreshFeedback === 'error' ? PosnicPro.i18n.t('lang_refresh_failed_try_again', 'Refresh failed. Try again.') : PosnicPro.i18n.t('lang_refresh_orders', 'Refresh orders');
        control.dataset.feedback = refreshFeedback;
        control.disabled = loading;
        control.setAttribute('aria-busy', String(loading));
        control.setAttribute('aria-label', label);
        control.title = label;
        control.innerHTML = refreshFeedback === 'success' ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>' : icon('refresh');
        let status = root().querySelector('.kv2-refresh-status');
        if (!status) {
            status = document.createElement('span');
            status.className = 'kv2-refresh-status';
            status.setAttribute('role', 'status');
            root().querySelector('.kv2-heading').append(status);
        }
        status.textContent = refreshFeedback ? label : '';
    }
    async function refreshFromButton() {
        clearTimeout(refreshFeedbackTimer);
        refreshFeedback = 'loading';
        paintRefreshFeedback();
        try {
            await refresh();
            refreshFeedback = 'success';
        } catch (error) {
            refreshFeedback = 'error';
            throw error;
        } finally {
            paintRefreshFeedback();
            refreshFeedbackTimer = setTimeout(() => {
                refreshFeedback = '';
                paintRefreshFeedback();
            }, 2000);
        }
    }
    let dialogSequence = 0;
    function dialog(title, body, save, label = 'Save', context = state.draft || state.sale) {
        const d = document.createElement('dialog');
        d.className = 'kv2-dialog';
        d.innerHTML = `<form><header><h3>${esc(title)}</h3><button type="button" data-close aria-label="Close" data-t-aria-label="lang_close_title">×</button></header><section>${body}</section><p role="alert"></p><footer><button type="button" data-close><lang class="lang_cancel_title">Cancel</lang></button><button class="primary" type="submit">${esc(label)}</button></footer></form>`;
        const heading = d.querySelector('header h3');
        heading.id = 'kv2-dialog-title-' + ++dialogSequence;
        d.setAttribute('aria-labelledby',heading.id);
        if (context) {
            const caption = document.createElement('small'); caption.className = 'kv2-action-context';
            caption.textContent = /^take[\s_-]*away$/i.test(context.dineType || context.dine_type || '') ? P.i18n.t('lang_takeaway', 'Takeaway') + ' ' + (context.takeaway_number || context.token_id || '') : P.i18n.t('lang_table', 'Table') + ' ' + (context.table || context.table_number || '—');
            d.querySelector('header h3').append(caption);
        }
        document.body.append(d);
        let saving = false;
        d.addEventListener('click', (e) => {
            const b = e.target.closest('[data-template]');
            if (b) {
                const field = d.querySelector('[name=' + b.dataset.field + ']');
                const choices = b.closest('.kv2-note-templates');
                if (choices || field.name === 'reason' || field.name === 'note') {
                    const error = appendTemplate(field,b.dataset.template);
                    d.querySelector('[role=alert]').textContent = error;
                    if (!error && choices) choices.open = false;
                } else field.value = b.dataset.template;
                field.focus();
            }
        });
        d.querySelectorAll('[data-close]').forEach(
            (b) =>
                (b.onclick = () => {
                    if (!saving) d.close();
                }),
        );
        d.addEventListener('cancel', (e) => {
            if (saving) e.preventDefault();
        });
        d.addEventListener('close', () => {
            if (!d.open && !d.hasAttribute('data-awaiting-manager')) d.remove();
        });
        d.querySelector('form').onsubmit = async (e) => {
            e.preventDefault();
            if (saving || !d.querySelector('form').reportValidity()) return;
            saving = true;
            const actions = d.querySelectorAll('footer [type=submit]:enabled');
            actions.forEach(button => { button.disabled = true; });
            try {
                await save(new FormData(d.querySelector('form')), d, e.submitter);
                d.close();
            } catch (error) {
                d.querySelector('[role=alert]').textContent = error.message;
            } finally {
                saving = false;
                actions.forEach(button => { button.disabled = false; });
            }
        };
        d.showModal();
        // Start entry in the form, not on the header's close button.
        const entry = d.querySelector('section input:not([type=hidden]):not([type=radio]):not([type=checkbox]):not([type=button]):not([type=submit]):not(:disabled):not([readonly]), section textarea:not(:disabled):not([readonly])') || d.querySelector('section select:not(:disabled)');
        if (entry) {
            entry.focus();
            if (entry.type === 'number' || entry.matches('[inputmode=numeric], [inputmode=decimal]')) entry.select();
        }
        return d;
    }
    // A Modern seating choice can open the existing confirmation once.
    // Never assign a table to a saved draft or replay the choice on reload.
    function takeSeatChoice() {
        try {
            const key = 'posnic.seat-choice.v1';
            const raw = sessionStorage.getItem(key);
            if (!raw) return;
            sessionStorage.removeItem(key);
            const choice = JSON.parse(raw);
            if (!fromTableFinder() || !choice || !Number.isSafeInteger(choice.at) ||
                choice.at > Date.now() || Date.now() - choice.at > 60000 ||
                choice.user !== P.local.get('userid') || !choice.user ||
                choice.branch !== P.local.get('branch_id_set') || !choice.branch ||
                !/^[a-f0-9]{24}$/.test(choice.table)) return;
            if (choice.guests !== undefined && (!Number.isInteger(choice.guests) ||
                choice.guests < 0 || choice.guests > 1000)) return;
            return choice;
        } catch (_) { /* Storage unavailable. The regular floor still works. */ }
    }
    function open(saleId = null) {
        const previous = historyReturn;
        historyReturn = null;
        recoverySummary = undefined;
        emptyRound = null;
        if (activeScope !== scopeKey()) {
            activeScope = scopeKey();
            state.draft = null;
            state.sale = null;
            state.selected = null;
            state.paymentMessage = '';
            state.sales = [];
            state.floor = [];
            state.catalogue = [];
            state.categories = [];
            state.category = "";
            state.catalogueLoaded = false;
        }
        P.HideSideBarModal();
        $('.page_loader,#osk-container,#closeSaleButton,#closeEditButton').hide();
        $('#v-pills-dashboard').addClass('show active');
        if (!root()) {
            const el = document.createElement('div');
            el.id = 'kot_v2';
            el.className = 'page_loader';
            document.querySelector('#kot').after(el);
            el.addEventListener('click', onClick);
            el.addEventListener('focusin', revealTicketControl);
            el.addEventListener('toggle', alignOpenBill, true);
        }
        root().style.display = 'block';
        P.kotPrint?.restore?.();
        clearTimeout(waitingForSettings?.timer);
        waitingForSettings = null;
        if (!enabled()) {
            // A cached off value is inconclusive until this branch has replied.
            state.generation++;
            awaitSettings({ scope: activeScope, saleId, hash: location.hash });
            return;
        }
        if (!state.draft) {
            try {
                state.draft = JSON.parse(localStorage.getItem(scopeKey()) || 'null');
            } catch (_) {
                P.alert('error', 'The saved draft could not be read.');
            }
        }
        // Add items opens an empty editor on an already saved bill. An explicit link
        // to a different bill takes precedence over that shell. Customer changes for
        // saved bills are already posted by orderCustomer. Protect new seating,
        // unsent dishes, pending sends, plugin fields and changes from another tab.
        const draft = state.draft;
        if (/^[a-f0-9]{24}$/i.test(saleId) && draft?.saleId && String(draft.saleId) !== saleId &&
            Array.isArray(draft.items) && draft.items.length === 0 &&
            Object.keys(draft).every(key => ['key','saleId','table','customer','items'].includes(key)) &&
            localStorage.getItem(activeScope) === JSON.stringify(draft)) {
            state.draft = null;
            emptyRound = null;
            persist();
        }
        // A page visit must not reuse the last table from this module's lifetime.
        // Explicit order links and durable drafts retain their own recovery context.
        state.sale = null;
        state.selected = state.draft ? state.draft.saleId || null : saleId;
        state.paymentMessage = '';
        state.expanded = false;
        state.filter = !saleId && fromTableFinder() ? 'all' : 'active';
        if (previous?.ticketId && previous.ticketId === saleId && previous.scope === activeScope &&
            previous.user === P.local.get('userid') && canReadHistory() && P.userACL.sales.write === true) {
            state.tab = 'order';
            const route = location.hash;
            render();
            return void run(async () => {
                await refresh(null, saleId);
                if (route !== location.hash || activeScope !== scopeKey() || document.activeElement !== document.body) return;
                const target = root()?.querySelector('.kv2-order h2');
                if (previous.action === 'pay' && String(state.sale?._id) === saleId && !state.draft &&
                    state.sale.payment_status === 'Unpaid' && state.sale.sale_process === 'KOT' &&
                    canReadHistory() && previous.user === P.local.get('userid') && P.userACL.sales.write === true) {
                    if (localStorage.getItem(activeScope) !== null || !window.CaptainPayments?.open)
                        throw new Error(P.i18n.t('lang_unavailable','Unavailable'));
                    // A ticket action must never widen to all bills sharing a table.
                    await window.CaptainPayments.open(ticketKey(state.sale),branch());
                    return;
                }
                if (['add','discount','cancel'].includes(previous.action)) {
                    const sale = state.sale;
                    if (String(sale?._id) !== saleId || String(state.selected) !== saleId ||
                        !acceptsRound(sale) || recordedShare(sale) || state.draft ||
                        previous.user !== P.local.get('userid') || !canReadHistory() ||
                        P.userACL.sales.write !== true || localStorage.getItem(activeScope) !== null)
                        throw new Error(P.i18n.t('lang_unavailable','Unavailable'));
                    if (previous.action === 'add') beginAdditionalRound();
                    else if (previous.action === 'discount') discount();
                    else {
                        const trigger = root()?.querySelector('.kv2-order [data-action="actions"]:not(:disabled)');
                        if (!trigger) throw new Error(P.i18n.t('lang_unavailable','Unavailable'));
                        reviewFloorCancellation(sale, trigger, floorReviewContext(sale,trigger));
                    }
                    return;
                }
                const edit = previous.action === 'edit' && root()?.querySelector('.kv2-order [data-action="editLine"]:not(:disabled)');
                if (edit && String(state.sale?._id) === saleId) edit.focus();
                else if (target) {
                    target.tabIndex = -1;
                    target.focus();
                }
            });
        }
        // Restore only this operator's immediate visit. Never retain a ticket snapshot.
        if (previous && previous.scope === activeScope && previous.user === P.local.get('userid') &&
            previous.hash === location.hash && canReadHistory()) {
            if (!state.draft) state.selected = previous.id;
            state.filter = previous.filter;
            state.expanded = previous.expanded;
            render();
            return void run(async () => {
                await refresh();
                if (activeScope !== scopeKey() || location.hash !== previous.hash) return;
                const grid = root()?.querySelector('.kv2-grid');
                if (grid) grid.scrollTop = previous.scroll;
                if (document.activeElement === document.body)
                    ((!state.expanded && state.draft && root()?.querySelector('#kv2-search')) ||
                        grid?.querySelector('.kv2-table.selected') ||
                        root()?.querySelector('[data-action="ticketHistory"]'))?.focus({ preventScroll: true });
            });
        }
        const choice = takeSeatChoice();
        if (!saleId || !fromTableFinder()) {
            render();
            if (!choice || saleId) return void run(refresh);
            const scope = scopeKey(), hash = location.hash;
            return void run(async () => {
                const floor = await refresh();
                if (!floor || scope !== scopeKey() || hash !== location.hash || !fromTableFinder() ||
                    state.selected || state.sale || !root()?.offsetParent || document.querySelector('dialog[open]')) return;
                // A saved draft, including unreadable data or a write in another tab, always wins.
                if (localStorage.getItem(scope) !== null) return;
                await newOrder(false, choice.table, null, floor, choice.guests);
            });
        }
        run(()=>loadFinderTicket(saleId));
    }
    async function loadFinderTicket(saleId) {
        const hash = location.hash;
        const scope = scopeKey();
        showSettingsStatus(P.i18n.t('lang_loading_3', 'Loading…'));
        const loading = root().querySelector('[role=status]');
        loading.dataset.ticketStatus = 'loading';
        const initial = document.activeElement;
        try {
            await refresh(saleId);
        } catch (error) {
            if (!loading.isConnected || loading.dataset.ticketStatus !== 'loading' ||
                location.hash !== hash || scope !== scopeKey() || !fromTableFinder() ||
                state.selected !== saleId || root()?.style.display !== 'block') return;
            showSettingsStatus(P.i18n.t('lang_refresh_failed_try_again', 'Refresh failed. Try again.'), true, 'retryTicket');
            root().querySelector('[role=status]').dataset.ticketStatus = 'failed';
            return;
        }
        // An extra scanner Enter must not invoke a ticket action. Give the
        // verified title focus once, unless staff already moved elsewhere.
        if (location.hash !== hash || !root()?.offsetParent || !fromTableFinder() ||
            (String(state.sale?._id) !== String(saleId) && !root().querySelector('.kv2-unavailable')) ||
            (document.activeElement !== document.body && document.activeElement !== initial) ||
            document.querySelector('dialog[open],.modal.show,#posnic-lock.is-open')) return;
        focusFinderTicket();
    }
    function focusFinderTicket() {
        const title = root().querySelector('.kv2-order header h2');
        const back = root().querySelector('[data-action="finderBack"]');
        if (!title || !back) return;
        // Keep the matching table visible without moving the whole workspace
        // or putting scanner focus on a button.
        const card = root().querySelector('.kv2-grid .kv2-table.selected');
        if (card) {
            const grid = card.parentElement;
            const area = grid.getBoundingClientRect();
            const rect = card.getBoundingClientRect();
            if (rect.top < area.top) grid.scrollTop += rect.top - area.top;
            else if (rect.bottom > area.bottom) grid.scrollTop += rect.bottom - area.bottom;
        }
        title.tabIndex = 0;
        const hint = document.createElement('bdi');
        hint.dir = 'ltr';
        hint.textContent = 'Esc';
        // Keep the target stable from pointer down through click.
        for (const control of [title, back]) {
            control.addEventListener('focus', () => {
                back.setAttribute('aria-keyshortcuts', 'Escape');
                back.append(hint);
            });
            control.addEventListener('blur', event => {
                if (event.relatedTarget === title || event.relatedTarget === back) return;
                hint.remove();
                back.removeAttribute('aria-keyshortcuts');
            });
        }
        title.focus({preventScroll:true});
        title.scrollIntoView?.({block:'nearest',inline:'nearest'});
    }
    function activeOrderFilter() {
        return {
            floor_closed_at: { $exists: false },
            order_state: { $nin: ['rejected', 'cancelled'] },
            $or: [
                { sale_process: 'KOT', payment_status: { $nin: ['Paid', 'Cancelled'] } },
                { floor_lifecycle: true, sale_process: { $in: ['KOT', 'Add', 'Edit'] },
                  payment_status: { $ne: 'Cancelled' },
                  $or: [{ dine_type: { $regex: '^take[\\s_-]*away$', $options: 'i' } },
                        { fulfilment: { $regex: '^take[\\s_-]*away$', $options: 'i' } }] },
            ],
        };
    }
    const isTakeaway = sale => /^take[\s_-]*away$/i.test(sale?.fulfilment || sale?.dine_type || '');
    const activeTakeaway = sale => isTakeaway(sale) && sale.floor_lifecycle === true && !sale.floor_closed_at && !['Cancelled'].includes(sale.payment_status) && ['KOT', 'Add', 'Edit'].includes(sale.sale_process);
    async function refresh(finderId = null, historyId = null) {
        const generation = ++state.generation;
        // Only an explicit finder link may overlap these three scoped reads.
        // A saved draft and the normal floor still follow their own selection.
        const direct = finderId && finderId === state.selected && fromTableFinder() &&
            /^[a-f0-9]{24}$/i.test(finderId);
        const timeout = direct ? 10000 : 0;
        const [floor, list, detail] = await Promise.all([
            api('get', 'captain/v1/tables', { branchId: branch() }, timeout),
            api('get', 'sales', {
                page: 1,
                limit: 1000,
                filters: JSON.stringify(activeOrderFilter()),
            }, timeout),
            direct ? api('get', 'sales/' + finderId, undefined, timeout)
                .then(sale => ({sale}), error => ({error})) : null,
        ]);
        if (generation !== state.generation) return;
        P.restaurantFeedback?.apply(floor.orderFeedback, branch());
        state.roomVenues = floor.roomVenues || [];
        state.floor = floor.tables || [];
        state.sales = list.list || [];
        let page = 1;
        while (state.sales.length < Number(list.total || 0)) {
            const more = await api('get', 'sales', {
                page: ++page,
                limit: 1000,
                filters: JSON.stringify(activeOrderFilter()),
            }, timeout);
            if (generation !== state.generation) return;
            if (!more.list?.length) break;
            state.sales.push(...more.list);
        }
        const requested = state.selected;
        const finder = finderId && requested === finderId && fromTableFinder();
        const listed = state.sales.find(sale => String(sale._id) === String(requested));
        if (!state.draft && !listed) {
            state.selected = null;
            state.sale = null;
        }
        if (state.selected) {
            if (finder && detail?.error) throw detail.error;
            let sale = finder ? detail?.sale : null;
            // Concurrent reads may describe different moments. Only reuse a
            // detail that agrees with the active list on a known revision.
            const revision = order => order?.order_revision || order?.updated_date;
            if (!sale || !revision(listed) || revision(listed) !== revision(sale)) {
                sale = await api('get', 'sales/' + encodeURIComponent(state.selected), undefined, timeout);
            }
            if (generation !== state.generation) return;
            // The floor list and detail can straddle a settlement on another till.
            // Do not expose actions for a closed ticket or a different record.
            if ((finder || (historyId && !state.draft)) && (!sale || String(sale._id) !== String(requested) ||
                Object.hasOwn(sale, 'floor_closed_at') || ['rejected', 'cancelled'].includes(sale.order_state) ||
                (finder && isTakeaway(sale)))) {
                state.sale = null;
                state.selected = null;
            } else state.sale = sale;
        }
        if (
            state.sale &&
            !activeTakeaway(state.sale) &&
            (['Paid', 'Cancelled'].includes(state.sale.payment_status) || state.sale.sale_process !== 'KOT')
        ) {
            state.sale = null;
            state.selected = null;
        }
        const unavailable = !!(finder || historyId) && !state.sale && !state.draft;
        if (unavailable) state.sales = state.sales.filter(sale => String(sale._id) !== String(requested));
        state.refreshed = new Date().toISOString();
        render(unavailable);
        return floor;
    }
    function draftConflictMessage() {
        return P.i18n.t('lang_held_order_changed','This sale has changed') + ' · ' +
            P.i18n.t('lang_refresh','Refresh');
    }
    function resolveDraftBeforeSwitch(next, saleId, reviewingDiscard = false) {
        const draft = state.draft;
        if (!draft) return false;
        if (saleId && String(draft.saleId) === String(saleId)) {
            state.expanded = false;
            render();
            return true;
        }
        // The review belongs to one snapshot. Discarding an empty round also
        // removes a stored draft, which another tab may have replaced meanwhile.
        const scope = scopeKey(), user = P.local.get('userid'), route = location.hash;
        const reviewed = JSON.stringify(draft);
        function discardReviewed(reviewDialog) {
            if (activeScope !== scope || scopeKey() !== scope || user !== P.local.get('userid') ||
                route !== location.hash || state.draft !== draft || draft.intent ||
                JSON.stringify(draft) !== reviewed || localStorage.getItem(scope) !== reviewed) {
                if (reviewDialog) reviewDialog.querySelector('[role=alert]').textContent = draftConflictMessage();
                else P.alert('error', draftConflictMessage());
                return false;
            }
            localStorage.removeItem(scope);
            state.draft = null;
            return true;
        }
        if (!draft.items.length && !draft.intent) return !discardReviewed();
        const review = P.i18n.t('lang_review_this_round', 'Review this round');
        const modal = dialog(review,
            '<strong>' + esc(draft.table || 'Takeaway') + '</strong><ul>' +
            draft.items.map((line) => '<li>' + esc(P.kot.tableFormat().quantity(line.quantity)) + ' × ' + esc(line.name) + '</li>').join('') + '</ul>',
            () => { state.expanded = false; render(); }, review);
        // An uncertain send must be reconciled before its durable request can be discarded.
        if (!draft.intent) {
            const discard = document.createElement('button');
            discard.type = 'button';
            discard.textContent = P.i18n.t('lang_iv2_discard', 'Discard draft');
            discard.onclick = () => run(async () => {
                if (!discardReviewed(modal)) return;
                modal.close();
                await next();
            });
            modal.querySelector('footer').prepend(discard);
            if (reviewingDiscard) {
                modal.querySelector('footer [data-close]').remove();
                modal.querySelector('[type=submit]').focus();
            }
        }
        return true;
    }
    async function select(saleId) {
        if (resolveDraftBeforeSwitch(() => select(saleId), saleId)) return;
        state.paymentMessage = '';
        state.expanded = false;
        state.selected = saleId;
        state.sale = await api('get', 'sales/' + encodeURIComponent(saleId));
        state.tab = 'order';
        render();
    }
    const actionIcons = {editLine:'edit',cancelLine:'cancel',discount:'discount',printBill:'print',printKOT:'print',pay:'pay',serveAll:'check',serve:'check',customer:'guests',details:'details',notes:'details',guests:'guests',handover:'handover',transfer:'transfer',split:'split',cancel:'cancel',discard:'cancel',draftNote:'details',removeDraft:'cancel'};
    const paths = {
        edit: 'M4 16l12-12 4 4-12 12H4z M14 6l4 4',
        chevron: 'm8 10 4 4 4-4',
        discount: 'm5 19 14-14M7 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6M17 14a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
        print: 'M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6zM17 11h1',
        pay: 'M3 5h18v14H3zM3 10h18M6 15h4',
        check: 'm4 12 5 5L20 6',
        details: 'M5 3h14v18H5zM8 7h8M8 11h8M8 15h5',
        cancel: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20M8 8l8 8m0-8-8 8',
        room: 'M3 20V10h18v10M3 17h18M5 10V5h14v5M12 5v5',
        table: 'M4 8h16v9H4z M6 17v4m12-4v4M8 4h8',
        guests: 'M8 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6m-5 8v-2a5 5 0 0 1 10 0v2m3-14a3 3 0 0 1 0 6m1 3a4 4 0 0 1 4 4',
        search: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14m5 12 6 6',
        move: 'M3 6h7v7H3z M5 13v4m3-4v4m6-8h7m-3-3 3 3-3 3',
        merge: 'M3 4h6v6H3z M15 4h6v6h-6z M6 10v4l6 6 6-6v-4m-9 7 3 3 3-3',
        transfer: 'M3 15a7 7 0 0 1 14 0M2 18h15M10 6V4m7 4h5m-3-3 3 3-3 3',
        handover: 'M10 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0M2 20v-3a5 5 0 0 1 10 0v3m2-9h8m-4-4 4 4-4 4',
        split: 'M5 3h14v7M5 10V3m3 3h8M12 10v5m0 0-6 6m6-6 6 6M3 17v4h4m10 0h4v-4',
        refresh: 'M20 10a8 8 0 0 0-14-5L3 8m0-5v5h5m-4 6a8 8 0 0 0 14 5l3-3m0 5v-5h-5',
        takeaway: 'M5 7h14l1 14H4L5 7zm4 2V5a3 3 0 0 1 6 0v4',
    };
    function icon(name) {
        return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + paths[name] + '"/></svg>';
    }
    function iconButton(name, label) {
        return (
            '<button type="button" class="kv2-icon" data-action="' +
            name +
            '" title="' +
            esc(label) +
            '" aria-label="' +
            esc(label) +
            '">' +
            icon(name) +
            '</button>'
        );
    }
    let floorFormat;
    function floorLocale() {
        const lang = document.documentElement.lang || 'en';
        if (floorFormat?.lang !== lang) {
            let locale;
            try { [locale] = Intl.getCanonicalLocales(lang.replace(/_/g, '-')); }
            catch { locale = 'en'; }
            floorFormat = {
                lang, clocks:new Map(),
                numbers: new Intl.NumberFormat(locale, {maximumFractionDigits:6}),
                elapsed: new Intl.RelativeTimeFormat(locale, {style:'short'})
            };
        }
        return floorFormat;
    }
    function elapsedLabel(minutes) {
        return minutes ? floorLocale().elapsed.format(-minutes, 'minute') : P.i18n.t('lang_just_now', 'just now');
    }
    function floorCount(quantity, guest = false) {
        const {lang, numbers} = floorLocale();
        const value = '<bdi>' + esc(numbers.format(quantity)) + '</bdi>';
        const plural = guest ? P.i18n.t('lang_kot_workspace_guests', 'Guests') : P.i18n.t('lang_items', 'Items');
        // Catalogs supply labels, not full plural forms. Use a labeled value
        // where placing an English-style noun after a number could mislead.
        if (!/^en([-_]|$)/i.test(lang)) return esc(plural) + ' ' + value;
        const singular = guest ? P.i18n.t('lang_guest', 'Guest') : P.i18n.t('lang_item', 'Item');
        return value + ' ' + esc((quantity === 1 ? singular : plural).toLowerCase());
    }
    function floorCounts(sales) {
        const count = sales.reduce((total, sale) => {
            // Older servers only return the individual lines.
            if (Number.isFinite(sale.table_quantity)) return total + sale.table_quantity;
            return total + (sale.items || []).reduce((n, line) => n + Number(line.item_quantity || 0), 0);
        }, 0);
        const guests = sales.reduce((sum, sale) => sum + Number(sale.person_count || 0), 0);
        return floorCount(count) + (guests > 0 ? ' · ' + floorCount(guests, true) : '');
    }
    function orderReference(sale) {
        const code = sale?.sales_id;
        if (!['string', 'number'].includes(typeof code) || !String(code).trim()) return '';
        return `<span class="kv2-reference">${esc(P.i18n.t('lang_order', 'Order'))} <bdi>${esc(code)}</bdi></span>`;
    }
    function floorHTML(only) {
        const labelsByFilter = {
            active: P.i18n.t('lang_active','Active'),
            available: P.i18n.t('lang_available','Available'),
            all: P.i18n.t('lang_report_all','All'),
        };
        const rows = state.floor.map((t) => ({
            ...t,
            sales: state.sales.filter((s) => (t.orders || []).some((o) => o.id === String(s._id))),
        }));
        for (const sale of state.sales.filter(
            (s) =>
                !/^take[\s_-]*away$/i.test(s.dine_type) &&
                !rows.some((t) => t.sales.some((v) => String(v._id) === String(s._id))),
        ))
            rows.push({
                id: 'custom-' + sale._id,
                tableorder_value: sale.table_number,
                status: 'occupied',
                sales: [sale],
            });
        for (const sale of state.sales.filter((s) => /^take[\s_-]*away$/i.test(s.dine_type)))
            rows.push({
                id: 'takeaway-' + sale._id,
                tableorder_value: 'Takeaway ' + (sale.takeaway_number || sale.token_id || ''),
                status: 'occupied',
                sales: [sale],
            });
        if (only && !rows.length) {
            return `<aside class="kv2-floor"><div class="kv2-floor-empty">${icon('table')}<p role="status">${esc(P.i18n.t('lang_no_active_orders_2','No active orders'))}</p>${historyButton()}</div></aside>`;
        }
        // Unassigned table labels can occur on multiple separate bills.
        const labels = new Map();
        for (const row of rows) {
            if (!row.sales.length) continue;
            const label = String(row.tableorder_value);
            labels.set(label, (labels.get(label) || 0) + 1);
        }
        return `<aside class="kv2-floor"><header><strong><lang class="lang_orders_tables">Orders & tables</lang></strong><small>${esc(P.i18n.t('lang_active','Active'))} · ${state.sales.length}</small>${only ? '' : button(state.expanded ? PosnicPro.i18n.t('lang_po_receive_back', 'Back to order') : PosnicPro.i18n.t('lang_expand_tables', 'Expand tables'), 'expand')}</header><nav>${['active', 'available', 'all'].map((f) => button(labelsByFilter[f], 'filter', `aria-pressed="${state.filter === f}" data-value="${f}" class="${state.filter === f ? 'selected' : ''}"`)).join('')}${historyButton()}</nav><div class="kv2-grid">${
            rows
                .filter(
                    (t) =>
                        state.filter === 'all' ||
                        (state.filter === 'active' ? t.sales.length : t.status === 'available'),
                )
                .map((t) => {
                    const minutes = t.sales.length
                        ? Math.max(
                              0,
                              Math.floor(
                                  (Date.now() -
                                      Math.min(
                                          ...t.sales.map((s) => Date.parse(s.created_date) || Date.now()),
                                      )) /
                                      60000,
                              ),
                          )
                        : 0;
                    const reference = t.sales.length === 1 && labels.get(String(t.tableorder_value)) > 1
                        ? orderReference(t.sales[0]) : '';
                    const room = t.sales.length && t.sales.every(s => s.dine_type === 'Room') ? t.sales[0] : null;
                    return `<button class="kv2-table ${room ? 'kv2-room' : ''} ${t.sales.some((s) => String(s._id) === state.selected) ? 'selected' : ''}" data-action="table" data-table="${esc(t.id)}" data-sale="${esc(t.sales[0]?._id || '')}" data-opened="${t.sales.length ? Math.min(...t.sales.map((s) => Date.parse(s.created_date) || Date.now())) : ''}" data-age="${!t.sales.length ? '' : minutes >= 30 ? 'late' : minutes >= 15 ? 'waiting' : 'fresh'}"><strong>${room ? `${icon('room')} <span>${esc(P.i18n.t('lang_room', 'Room'))} ${esc(room.venue?.unit || room.table_number)}${room.venue?.venue_name ? `<small>${esc(room.venue.venue_name)}</small>` : ''}</span>` : `${icon(t.id.startsWith('takeaway-') ? 'takeaway' : 'table')} ${esc(t.tableorder_value)}`}</strong>${reference}<small>${t.sales.length ? floorCounts(t.sales) : esc(t.status)}</small>${t.sales.length ? `<b>${tableAmounts(t.sales)}</b><small data-elapsed>${esc(elapsedLabel(minutes))}</small>` : ''}</button>`;
                })
                .join('') || `<div class="kv2-floor-empty">${icon('table')}<p><lang class="lang_no_orders_here">No orders here.</lang></p>${state.filter === 'active' ? button(PosnicPro.i18n.t('lang_choose_a_table', 'Choose a table'), 'filter', 'data-value="available"') : ''}</div>`
        }</div></aside>`;
    }
    function updateElapsed() {
        if (!root()?.offsetParent || document.hidden) return;
        root().querySelectorAll('.kv2-table[data-opened]').forEach((card) => {
            if (!card.dataset.opened) return;
            const minutes = Math.max(0, Math.floor((Date.now() - Number(card.dataset.opened)) / 60000));
            const label = card.querySelector('[data-elapsed]');
            if (label) label.textContent = elapsedLabel(minutes);
            card.dataset.age = minutes >= 30 ? 'late' : minutes >= 15 ? 'waiting' : 'fresh';
        });
    }
    setInterval(updateElapsed, 15000);
    document.addEventListener('visibilitychange', updateElapsed);
    // A held line with an uncertain reply may only refresh its ticket. A
    // newly read ticket owns fresh line objects and restores normal actions.
    const checkRelease = new WeakSet();
    // Existing restaurant payments reserve the bill until all guests settle.
    // An ordinary partial credit sale does not imply a reserved restaurant bill.
    const printActions = () => button(P.i18n.t('lang_print_bill','Print bill'),'printBill') +
        button(P.i18n.t('lang_kot_print_button','Print KOT'),'printKOT');
    const recordedShare = sale => Boolean(sale?.captain_payment_plan && hasBalance(sale));
    function serveButton(line, fixed = false) {
        const t = (key,fallback)=>P.i18n.t(key,fallback);
        const numbers = floorLocale().numbers;
        const done = line.remaining <= 0;
        const progress = '\u2066' + numbers.format(line.served) + '/' + numbers.format(line.quantity) + '\u2069';
        const label = done ? '✓ ' + t('lang_kot_workspace_served','Served') :
            checkRelease.has(line) ? t('lang_refresh_orders','Refresh orders') :
            line.held ? t('lang_send_now','Send now') :
            line.quantity === 1 ? t('lang_kot_workspace_serve','Mark served') :
            t('lang_kot_serve_portion','Serve') + ' ' + numbers.format(Math.min(1,line.remaining)) + ' · ' + progress;
        if (fixed && line.held) return '<span>' + esc(t('lang_kot_workspace_hold','Hold for later')) + '</span>';
        return button(label,'serve','data-line="' + esc(line.id) + '" aria-label="' +
            esc(label + ' · ' + line.name) + '"' + (done?' disabled':'') + (line.held?' data-held':''));
    }
    function serviceControls(sale) {
        const lines = (sale.restaurant_details?.rounds || []).flatMap(round=>round.items);
        const pending = lines.reduce((sum,line)=>sum + Math.max(0,Number(line.remaining)||0),0);
        const ready = lines.some(line=>!line.held && line.remaining>0);
        const label = P.i18n.t('lang_kot_portions_pending','Pending') + ' · ' + floorLocale().numbers.format(pending);
        const all = isTakeaway(sale) ? P.i18n.t('lang_takeaway_given','Given to customer') :
            P.i18n.t('lang_serve_all','Serve all');
        return button(label + (state.pending?' ✓':''),'pending','aria-pressed="' + state.pending + '"') +
            button(all,'serveAll',ready?'':'disabled hidden');
    }
    function savedSpice(line, original) {
        // Historical changes may lack the field. Only inherit from the exact
        // bill line. A product ID alone can describe differently prepared dishes.
        const stored = original?.line_id && String(original.line_id) === line.line_key ?
            original.spice_level : undefined;
        return P.kot.spiceLevel(line.spice_level ?? stored);
    }
    function spiceSummary(line, original) {
        const text = P.kot.spiceLabel(savedSpice(line,original));
        return text ? '<div data-spice dir="auto">' + esc(text) + '</div>' : '';
    }
    function repeatedDish(original, line, quantity) {
        const copy = {...P.kot.editLine(original,quantity),name:line.name};
        const level = savedSpice(line,original);
        if (level) copy.spice_level = level;
        return copy;
    }
    function dishInstructions(line, original) {
        const prep = [line.note,line.course].filter(Boolean);
        const allergies = [...(Array.isArray(line.allergies) ? line.allergies : []),line.allergy_note].filter(Boolean);
        const list = values => values.map(value=>'<bdi>' + esc(value) + '</bdi>').join(' · ');
        return spiceSummary(line,original) + (prep.length ? '<small>' + list(prep) + '</small>' : '') +
            (allergies.length ? '<div class="kv2-allergy"><strong>' +
                esc(P.i18n.t('lang_kot_workspace_allergy','Allergy note')) + '</strong> · ' + list(allergies) + '</div>' : '');
    }
    // Older tickets aggregate several kitchen additions on one bill line.
    // kitchen-rounds deducts newest first, including when Pending hides a served row.
    function latestAdditions(rounds) {
        const latest = new Map();
        rounds.forEach((round,index) => {
            for (const line of round.items)
                if (line.quantity > 0 && line.line_key)
                    latest.set(line.line_key,{line,number:index+1});
        });
        return latest;
    }
    function reductionAction(line, latest) {
        if (!(line.remaining > 0)) return '';
        const target = latest.get(line.line_key);
        if (!target || target.line === line)
            return button(PosnicPro.i18n.t('lang_cancel_item_action','Cancel item'), 'cancelLine', `data-line="${esc(line.id)}"`);
        const label = 'KOT ' + target.number;
        const review = (target.line.remaining > 0 ? PosnicPro.i18n.t('lang_review_this_round','Review this round') :
            PosnicPro.i18n.t('lang_kot_workspace_served','Served')) + ' · ' + label;
        return button(label,'reviewRound',`data-line="${esc(target.line.id)}" title="${esc(review)}" aria-label="${esc(review)}" ${target.line.remaining > 0 ? '' : 'disabled'}`);
    }
    function roundHTML(sale) {
        const fixed = sale.payment_status === 'Paid' || recordedShare(sale);
        const rounds = sale.restaurant_details?.rounds || [];
        const latest = latestAdditions(rounds);
        // Preserve the first matching price on legacy tickets without line IDs.
        const originals = new Map();
        for (const item of sale.items || []) {
            const key = billLineKey(item);
            if (!originals.has(key)) originals.set(key,item);
        }
        return (
            rounds
                .map((r, i) => {
                    const lines = r.items.filter((l) => !state.pending || l.remaining > 0);
                    if (!lines.length) return '';
                    return `<div class="kv2-round"><strong>${i ? PosnicPro.i18n.t('lang_additional_order', 'Additional order') : PosnicPro.i18n.t('lang_first_order', 'First order')} · KOT ${i + 1}</strong><small>${esc(time(r.ordered_at || r.fired_at, sale.restaurant_details?.time_zone))}</small></div>${lines.map((l) => `<div class="kv2-line${fixed ? ' kv2-service-line' : ''}" data-round-key="${esc(l.line_key)}"><b>${esc(floorLocale().numbers.format(l.quantity))}</b><div><strong>${esc(l.name)}</strong>${dishInstructions(l,originals.get(l.line_key))}</div>${fixed ? '' : button(PosnicPro.i18n.t('lang_increase_quantity', 'Increase quantity'), 'again', `data-line="${esc(l.id)}"`)}<span>${esc(lineAmount(sale,l,originals.get(l.line_key)))}</span>${serveButton(l, recordedShare(sale))}${fixed ? '' : button(PosnicPro.i18n.t('lang_edit_dish', 'Edit dish'), 'editLine', `data-line="${esc(l.id)}"`) + reductionAction(l,latest)}</div>`).join('')}`;
                })
                .join('') ||
            '<p class="kv2-empty"><lang class="lang_no_pending_portions">No pending portions.</lang></p>'
        );
    }
    function emptyOrderHTML() {
        const idle = !state.sales.length;
        const method = state.paymentMethod;
        const paymentArt = method === 'Card' ? '<rect x="62" y="48" width="116" height="78" rx="12" fill="#fff"/><path d="M62 70h116M79 101h24m10 0h14"/>' : method === 'Cash' ? '<rect x="58" y="56" width="124" height="70" rx="10" fill="#fff"/><circle cx="120" cy="91" r="19"/><path d="M73 78v26m94-26v26"/>' : method === 'Upi' ? '<rect x="88" y="29" width="64" height="113" rx="12" fill="#fff"/><path d="M109 40h22m-18 89h14M101 62h12v12h-12zm25 0h12v12h-12zm-25 25h12v12h-12zm26 0h11v12h-11z"/>' : '<path d="M82 35h76v110l-10-7-10 7-10-7-10 7-10-7-10 7-16-9Z" fill="#fff"/><path d="M98 60h43m-43 17h43m-43 17h25"/>';
        const paymentImage = '<svg data-payment-art="' + esc(method || 'receipt') + '" viewBox="0 0 240 180"><ellipse cx="120" cy="155" rx="76" ry="10" fill="#edf3fa" stroke="none"/><circle cx="120" cy="85" r="66" fill="#f0f6ff" stroke="none"/>' + paymentArt + '<circle cx="175" cy="119" r="21" fill="#f5fbff"/><path d="m165 119 7 7 13-15"/></svg>';
        const methodLabel = {Cash: P.i18n.t('lang_cash', 'Cash'), Card: P.i18n.t('lang_card', 'Card'), Upi: 'UPI'}[method];
        const summary = state.paymentMessage && state.paymentSummary;
        if (summary) {
            const recorded = P.i18n.t('lang_captain_payment_recorded', 'Payment recorded');
            const change = P.i18n.t('lang_captain_change_to_return', 'Change to return');
            return `<section class="kv2-order kv2-welcome kv2-paid">
                <div class="kv2-illustration" aria-hidden="true">${paymentImage}</div>
                <h2 tabindex="-1" aria-describedby="kv2-receipt"><bdi>${esc(summary.place)}</bdi>${summary.place ? ' · ' : ''}${esc(recorded)}</h2>
                <div id="kv2-receipt">
                    ${summary.bill && summary.prior ? `<div class="kv2-settled">
                        <div>${esc(P.i18n.t('lang_total_title', 'Total'))} <bdi translate="no">${esc(summary.bill)}</bdi></div>
                        <div>${esc(P.i18n.t('lang_paid', 'Paid'))} <bdi translate="no">${esc(summary.prior)}</bdi> + ${methodLabel ? esc(methodLabel) + ' ' : ''}<bdi translate="no">${esc(summary.amount)}</bdi></div>
                    </div>` : `<div>${methodLabel ? esc(methodLabel) + ' · ' : ''}<bdi translate="no">${esc(summary.amount)}</bdi></div>`}
                    ${summary.change ? `<div class="kv2-change">${esc(change)}<strong><bdi translate="no">${esc(summary.change)}</bdi></strong></div>` : ''}
                </div>
                <div class="kv2-welcome-actions">${button(P.i18n.t('lang_new_order', 'New order'), 'new', 'class="primary"')}${button(P.i18n.t('lang_takeaway', 'Takeaway'), 'takeaway')}</div>
            </section>`;
        }
        return `<section class="kv2-order kv2-welcome"><div class="kv2-illustration" aria-hidden="true">${state.paymentMessage ? paymentImage : !idle ? `<svg viewBox="0 0 240 180"><circle cx="120" cy="85" r="66" fill="#f0f6ff" stroke="none"/><ellipse cx="120" cy="155" rx="76" ry="10" fill="#edf3fa" stroke="none"/><rect x="67" y="66" width="106" height="50" rx="10" fill="#fff"/><path d="M79 116v25m82-25v25M94 52v-9h52v9M47 78v39h9m137-39v39h-9"/><circle cx="120" cy="91" r="12"/></svg>` : `<svg viewBox="0 0 240 180"><ellipse cx="120" cy="155" rx="83" ry="12" fill="#edf3fa" stroke="none"/><circle cx="120" cy="79" r="66" fill="#f0f6ff" stroke="none"/><g class="kv2-cloche"><path d="M66 103h108M75 99a45 45 0 0 1 90 0M113 49h14M120 49v6"/><path d="M63 112h114l-9 10H72Z" fill="#e1edff"/></g><path d="M76 132h88M87 132v20m66-20v20"/><g class="kv2-steam"><path d="M104 32q-6-7 0-14m16 12q-6-7 0-14m16 16q-6-7 0-14"/></g><circle cx="182" cy="54" r="17" fill="#e5f5ef" stroke="none"/><path d="m175 54 5 5 9-11" stroke="#4d9b80"/></svg>`}</div><h2>${esc(state.paymentMessage ? (methodLabel ? methodLabel + ' · ' : '') + P.i18n.t('lang_captain_payment_recorded', 'Payment recorded') : idle ? P.i18n.t('lang_no_active_orders_2', 'No active orders') : P.i18n.t('lang_choose_a_table', 'Choose a table'))}</h2>${state.paymentMessage ? '<p role="status">' + esc(state.paymentMessage) + '</p>' : ''}<p>${esc(idle ? P.i18n.t('lang_start_a_table_order', 'Start a table order') : P.i18n.t('lang_choose_an_active_table_or_start_a_new_orde', 'Choose an active table, or start a new order.'))}</p><div class="kv2-welcome-actions">${button(PosnicPro.i18n.t('lang_new_order', 'New order'), 'new', 'class="primary"')}${button(PosnicPro.i18n.t('lang_takeaway', 'Takeaway'), 'takeaway')}</div></section>`;
    }
    function takeawayStatus(sale) {
        if (!isTakeaway(sale)) return '';
        const rounds = sale.restaurant_details?.rounds || [];
        const ready = rounds.length && rounds.every(round => round.items.every(line => {
            if (line.remaining <= 0) return true;
            const work = sale.kitchen_work?.[round.id] || {};
            return !line.held && Number(work.lines?.[line.id]?.ready ?? (work.state === 'ready' ? line.quantity : 0)) >= line.quantity;
        }));
        return '<p class="kv2-takeaway-status" role="status">' + esc(ready ? P.i18n.t('lang_takeaway_ready_pickup', 'Ready for pickup') : P.i18n.t('lang_preparing', 'Preparing...')) + ' · ' + esc(sale.payment_status === 'Paid' ? P.i18n.t('lang_paid', 'Paid') : P.i18n.t('lang_unpaid', 'Unpaid')) + '</p>';
    }
    function activityHTML(details) {
        const label = (key, fallback) => esc(P.i18n.t(key,fallback));
        const isolate = value => '<bdi>' + esc(value) + '</bdi>';
        const events = Array.isArray(details.events) ? details.events : [];
        if (!events.length) return '<p class="kv2-empty">' + label('lang_no_activity_yet','No activity yet.') + '</p>';
        const {numbers} = floorLocale();
        const labels = new Map([
            ['kot',label('lang_kotdetails_title','KOT details')],
            ['served',label('lang_kot_workspace_served','Served')],
            ['handover',label('lang_restaurant_handover','Staff handover')],
            ['bill_requested',label('lang_restaurant_bill_requested','Bill requested')],
            ['bill_printed',label('lang_restaurant_bill_printed','Bill printed')]
        ]);
        const actions = new Map([
            ['add',label('lang_added','Added')],
            ['cancel',label('lang_cancelled','Cancelled')],
            ['amend',label('lang_changes','Changes')]
        ]);
        let clock;
        try {
            if (details.time_zone) clock = new Intl.DateTimeFormat(numbers.resolvedOptions().locale, {
                timeZone:details.time_zone, dateStyle:'medium', timeStyle:'short'
            });
        } catch { /* Use an explicit UTC timestamp for unknown legacy zones. */ }
        const when = value => {
            if (!value || !Number.isFinite(Date.parse(value))) return label('lang_restaurant_not_recorded','Not recorded');
            const date = new Date(value);
            return isolate(clock ? clock.format(date) : date.toISOString());
        };
        const note = (title, value) => value ? '<p><strong>' + title + '</strong> · ' + isolate(value) + '</p>' : '';
        const instruction = label('lang_item_note','Item note');
        const kitchen = label('lang_kot_workspace_note','Kitchen note');
        const reason = label('lang_stock_adjust_reason','Reason');
        const line = item => {
            const change = actions.get(item.action);
            // An instruction amendment never represents another portion to prepare.
            const quantity = item.action !== 'amend' && item.quantity > 0 ? isolate(numbers.format(item.quantity)) + ' × ' : '';
            return '<li>' + (change ? '<strong>' + change + '</strong> · ' : '') +
                quantity + isolate(item.name) + note(instruction,item.note) + '</li>';
        };
        const eventHTML = event => {
            const title = labels.get(event.kind) || label('lang_activity','Activity');
            const sequence = event.kind === 'kot' && event.sequence > 0 ? ' ' + isolate('#' + numbers.format(event.sequence)) : '';
            const staff = [event.actor,event.to].filter(Boolean).map(isolate).join(' → ');
            const rows = (event.items || []).map(line).join('');
            return '<article><div class="kv2-event-heading"><strong>' + title + sequence + '</strong><time>' +
                when(event.at) + '</time></div>' + (staff ? '<p>' + staff + '</p>' : '') +
                (rows ? '<ul>' + rows + '</ul>' : '') + note(kitchen,event.note) + note(reason,event.reason) + '</article>';
        };
        // The receipt projection orders undated records last. Keep those gaps last here too.
        return events.filter(e => e.at).reverse().concat(events.filter(e => !e.at)).map(eventHTML).join('');
    }
    function orderHTML(unavailable) {
        if (unavailable === true && !state.sale) {
            const label = P.i18n.t('lang_order', 'Order') + ' · ' + P.i18n.t('lang_unavailable', 'Unavailable');
            return `<section class="kv2-order kv2-unavailable"><header><div><h2>${esc(label)}</h2><small>${esc(P.i18n.t('lang_select_a_table', 'Select a table.'))}</small></div></header></section>`;
        }
        const s = state.sale;
        if (!s) return emptyOrderHTML();
        const details = s.restaurant_details || {};
        const t = (key, fallback) => P.i18n.t(key, fallback);
        const kitchenNote = s.preparation_note ?? details.preparation_note;
        const note = t('lang_kot_workspace_note','Kitchen note');
        const breakdown = t('lang_summary','Bill breakdown') + ' · ' + note;
        const locked = recordedShare(s);
        return `<section class="kv2-order${locked ? ' kv2-collecting' : ''}"><header><div><h2>${esc(s.dine_type === 'Take away' ? t('lang_takeaway','Takeaway') + ' ' + (s.takeaway_number || s.token_id || '') : s.dine_type === 'Room' ? s.venue?.label || s.table_number : P.i18n.t('lang_table', 'Table') + ' ' + s.table_number)}${orderReference(s)}</h2>${takeawayStatus(s)}<small>${[Number(s.person_count) > 0 ? floorCount(Number(s.person_count), true) : '', esc(details.taken_by), esc(time(s.created_date, details.time_zone))].filter(Boolean).join(' · ')}</small></div><div>${locked ? '' : iconButton('move',t('lang_kot_workspace_move','Move table')) + iconButton('merge',t('lang_kot_workspace_merge','Merge tables')) + (s.payment_status === 'Paid' ? '' : iconButton('split',t('lang_split_payment','Split payment')))}${button(t('lang_action_title','Actions'), 'actions', 'aria-haspopup="true" aria-expanded="false" aria-controls="kv2-actions-menu"')}</div></header><div class="kv2-customer"><lang class="lang_customer">Customer</lang> <strong><bdi>${esc(s.customer_name || P.i18n.t('lang_walk_in_customer','Walk-in customer'))}</bdi></strong> <bdi dir="ltr">${esc(s.customer_phone || '')}</bdi>${locked ? '' : button(P.i18n.t('lang_choose_customer_2','Choose customer'), 'customer')}</div><nav>${button(t('lang_items_title','Order'), 'tab', `data-value="order" aria-pressed="${state.tab === 'order'}" class="kv2-tab ${state.tab === 'order' ? 'active' : ''}"`)}${button(t('lang_activity','Activity'), 'tab', `data-value="activity" aria-pressed="${state.tab === 'activity'}" class="kv2-tab ${state.tab === 'activity' ? 'active' : ''}"`)}${serviceControls(s)}${locked || s.payment_status === 'Paid' ? '' : button('＋ ' + t('lang_add_items','Add items'), 'add', 'class="primary" aria-keyshortcuts="F2" title="F2"')}</nav><div class="kv2-lines"${state.tab === 'activity' ? ' role="region" tabindex="0" aria-label="' + esc(t('lang_activity','Activity')) + '" data-activity' : ''}>${state.tab === 'activity' ? activityHTML(details) : roundHTML(s)}</div><details class="kv2-breakdown"><summary>${esc(breakdown)}</summary><div class="kv2-bill-content"><div class="kv2-bill-summary">${billSummary(s)}</div><div class="kv2-bill-notes"><p${kitchenNote ? '' : ' class="kv2-empty-note"'}>${esc(note)}<bdi>${esc(kitchenNote || t('lang_none','None'))}</bdi></p><div class="kv2-bill-actions">${locked || s.payment_status === 'Paid' ? '' : (canEditCharges(s) ? button(t('lang_additional_charges','Additional charges'), 'charges') : '') + button(t('lang_edit_title','Edit details'), 'notes')}</div></div></div></details><footer><div>${orderTotal(s)}</div>${locked || s.payment_status === 'Paid' ? '' : button(t('lang_discount_title','Discount'), 'discount')}${locked ? '' : printActions()}${s.payment_status === 'Paid' ? '<strong>' + esc(P.i18n.t('lang_paid', 'Paid')) + '</strong>' : button(t('lang_captain_collect_payment','Take payment'), 'pay', 'class="primary"')}</footer></section>`;
    }
    function catalogueHTML() {
        return state.catalogue.map((item, i) => {
            const name = P.itemName ? P.itemName(item) : item.item_name || item.name || '';
            const photo = typeof item.image === 'string' && item.image !== 'item.svg' && !/default\/item\.svg/.test(item.image) && /^(https?:|\/|static\/)/i.test(item.image) ? item.image : '';
            const art = photo ? `<img src="${esc(photo)}" alt="" loading="lazy">` : item.icon ? esc(item.icon) : '';
            return `<button type="button" data-action="pick" data-index="${i}" class="kv2-product" tabindex="${i ? -1 : 0}">${art ? `<span class="kv2-product-art" aria-hidden="true">${art}</span>` : ''}<span class="kv2-product-text"><strong>${esc(name)}</strong><span class="kv2-product-meta"><small>${[item.plu_code || item.short_code, item.itemid || item.item_code, item.category_name].filter(Boolean).map(value => `<bdi>${esc(value)}</bdi>`).join(' · ')}</small><b>${esc(money(item.items_selling_price ?? item.selling_price ?? item.item_price ?? item.price ?? 0))}</b></span></span></button>`;
        }).join('');
    }
    function categoriesHTML() {
        if (!state.category && !state.categories.length) return '';
        return button(PosnicPro.i18n.t('lang_all_items', 'All items'), 'category', 'data-category="" class="' + (!state.category ? 'selected' : '') + '"') + state.categories.map(c => button(c.name, 'category', 'data-category="' + esc(c.id) + '" class="' + (state.category === String(c.id) ? 'selected' : '') + '"')).join('');
    }
    function refreshOpenMenu() {
        if (document.hidden || !state.draft || !root()?.offsetParent || !root().querySelector('.kv2-menu')) return;
        loadCatalogue(true);
    }
    setInterval(refreshOpenMenu, 15000);
    window.addEventListener('online', refreshOpenMenu);
    document.addEventListener('visibilitychange', refreshOpenMenu);
    async function loadCatalogue(background = false) {
        if (state.loadingMenu) return;
        state.loadingMenu = true;
        const scope = scopeKey(), category = state.category;
        try {
            const r = await api('get', 'items/getOnlineItemsAjaxList', {query: '', limit: 50, ...(category ? {categoryId: category} : {})}, 12000);
            if (scope !== scopeKey() || category !== state.category) return;
            if (!Array.isArray(r.suggestions)) return;
            const catalogue = r.suggestions.map(v => v.data || v).filter(v => !window.PosnicBillingSearch?.expired(v.items_expiry_date));
            const changed = JSON.stringify(catalogue) !== JSON.stringify(state.catalogue);
            const menu = root()?.querySelector('.kv2-menu');
            const focused = menu?.querySelector('.kv2-product:focus');
            const identity = item => item?.item_id || item?.id || item?._id?.$oid || item?._id;
            const previous = focused && identity(state.catalogue[Number(focused.dataset.index)]);
            state.catalogue = catalogue;
            state.catalogueLoaded = true;
            if (menu && (!background || changed)) {
                menu.innerHTML = catalogueHTML();
                if (focused) {
                    const index = previous ? catalogue.findIndex(item => identity(item) === previous) : -1;
                    (menu.children[index] || root().querySelector('#kv2-search'))?.focus();
                }
            }
            if (!state.categories.length || background) {
                const cats = await api('get', 'categories/getCategoryAjaxList', {query: ''}, 12000);
                if (scope !== scopeKey()) return;
                if (!Array.isArray(cats.suggestions) || JSON.stringify(state.categories) === JSON.stringify(cats.suggestions)) return;
                state.categories = cats.suggestions;
                const chips = root()?.querySelector('.kv2-category-chips');
                if (chips) chips.innerHTML = categoriesHTML();
            }
        } catch (e) { if (!background) P.alert('error', e.message); }
        finally { state.loadingMenu = false; if (scope === scopeKey() && category !== state.category) loadCatalogue(); }
    }
    function roundQuantityInput(format, value) {
        return '<label>' + esc(P.i18n.t('lang_quantity','Quantity')) +
            '<input name="qty" type="text" inputmode="decimal" dir="ltr" required value="' +
            esc(format.quantity(value)) + '"></label>';
    }
    function readRoundQuantity(format, form) {
        const qty = format.read(form.get('qty'));
        if (!Number.isFinite(qty) || qty < 0.001)
            throw new Error(P.i18n.t('lang_enter_a_valid_quantity','Enter a valid quantity.'));
        return qty;
    }
    function chooseProduct(data, quantity = 1) {
        if (pendingSendReview()) return;
        const price = Number(data.items_selling_price ?? data.selling_price ?? data.item_price ?? data.price ?? 0);
        const openPrice = !price || data.open_price === true;
        const format = P.kot.tableFormat();
        const modal = dialog(data.item_name || data.name || data.items_name || '',
            `${openPrice ? '<label>Price<input name="price" type="number" min="0.01" step="0.01" required></label>' : '<p>' + esc(money(price)) + '</p>'}${roundQuantityInput(format,quantity)}<label><lang class="lang_kot_workspace_note">Kitchen note</lang><textarea name="note" maxlength="500"></textarea></label>` + noteTemplates(['No onion', 'Less spicy', 'Less ice']),
            form => { addLine({product_id:data.item_id || data.id || data._id?.$oid || data._id,name:data.item_name || data.name || data.items_name,price:openPrice ? Number(form.get('price')) : price,quantity:readRoundQuantity(format,form),item_description:String(form.get('note') || '')}); }, 'Add to round');
        modal.classList.add('kv2-product-dialog');
        const first = modal.querySelector(openPrice ? '[name=price]' : '[name=qty]');
        first.focus();
        first.select();
        modal.addEventListener('close', () => root()?.querySelector('#kv2-search')?.focus());
    }
    function draftLineHTML(l, i) {
        const qty = P.i18n.t('lang_quantity', 'Quantity');
        const label = text => `data-index="${i}" aria-label="${esc(text)} · ${esc(l.name)}"`;
        const amount = P.kot.tableFormat().quantity(l.quantity);
        const minus = Number(l.quantity) <= 1;
        const plus = Number(l.quantity) + 1 > 100000;
        return `<div class="kv2-draft-line">
            <div class="kv2-draft-name"><strong><bdi>${esc(l.name)}</bdi></strong><span>${esc(money(l.price * l.quantity))}</span></div>
            ${spiceSummary(l)}${l.item_description ? `<small dir="auto">${esc(l.item_description)}</small>` : ''}
            <div class="kv2-stepper">
                ${button('−','qty',label(qty+' −')+` data-delta="-1" aria-disabled="${minus}"`)}
                ${button(amount,'draftQuantity',label(qty+' '+amount)+' aria-haspopup="dialog"')}
                ${button('+','qty',label(qty+' +')+` data-delta="1" aria-disabled="${plus}"`)}
                ${button(P.i18n.t('lang_note','Note'),'draftNote',label(P.i18n.t('lang_kot_workspace_note','Kitchen note'))+' aria-haspopup="dialog"')}
                ${button(P.i18n.t('lang_remove','Remove'),'removeDraft',label(P.i18n.t('lang_remove','Remove'))+' class="kv2-remove"')}
            </div></div>`;
    }
    function draftAmount(d) {
        return money(d.items.reduce((sum,l) => sum + Number(l.price) * Number(l.quantity), 0));
    }
    function draftCount(d) {
        return P.kot.tableFormat().quantity(d.items.reduce((n,l) => n + Number(l.quantity), 0));
    }
    function draftControl(index, action='draftQuantity', delta='') {
        const sign = delta ? `[data-delta="${delta}"]` : '';
        return root()?.querySelector(`.kv2-stepper [data-action="${action}"][data-index="${index}"]${sign}`);
    }
    function draftChanged() {
        return P.i18n.t('lang_review_this_round', 'Review this round') + ' · ' + P.i18n.t('lang_reload', 'Reload');
    }
    // Recheck the exact round at every asynchronous handoff. A restored intent
    // can be retried only while it is still the saved request for this outlet.
    function ownsRound(draft) {
        return state.draft === draft && activeScope === scopeKey() &&
            localStorage.getItem(activeScope) === (draft ? JSON.stringify(draft) : null);
    }
    const conflictedRounds = new WeakSet();
    function paintRoundConflict() {
        const editor = root()?.querySelector('.kv2-editor');
        if (!editor || !state.draft || activeScope !== scopeKey()) return;
        const notice = editor.querySelector('.kv2-round-conflict');
        const sendButton = editor.querySelector('[data-action=send]');
        if (ownsRound(state.draft)) {
            conflictedRounds.delete(state.draft);
            if (notice) {
                notice.remove();
                if (sendButton) sendButton.disabled = sendingRound || !state.draft.items.length;
            }
            return;
        }
        conflictedRounds.add(state.draft);
        if (sendButton) sendButton.disabled = true;
        if (notice) return;
        const warning = document.createElement('div');
        warning.className = 'kv2-round-conflict';
        const message = document.createElement('strong');
        message.setAttribute('role','alert');
        const reload = document.createElement('button');
        reload.type = 'button';
        reload.textContent = P.i18n.t('lang_reload','Reload');
        reload.onclick = () => {
            if (!state.busy && !sendingRound && editor.isConnected && activeScope === scopeKey() &&
                !document.querySelector('dialog[open]')) location.reload();
        };
        warning.append(message,reload);
        editor.prepend(warning);
        message.textContent = P.i18n.t('lang_held_order_changed','This sale has changed');
    }
    function requireRound(draft) {
        if (!ownsRound(draft)) {
            paintRoundConflict();
            throw new Error(draftChanged());
        }
    }
    function saveDraftItems(origin, items) {
        const draft = state.draft;
        if (!draft || draft.intent || !origin.isConnected || !ownsRound(draft))
            throw new Error(draftChanged());
        localStorage.setItem(scopeKey(), JSON.stringify({ ...draft, items }));
        draft.items = items;
    }
    // Replace only the edited line. Keep the search, menu position and other draft controls intact.
    function updateDraftLine(index, change, origin) {
        const draft = state.draft, line = draft?.items[index];
        if (!line) throw new Error(draftChanged());
        const updated = { ...line, ...change };
        const items = draft.items.slice();
        items[index] = updated;
        saveDraftItems(origin,items);
        origin.closest('.kv2-draft-line').outerHTML = draftLineHTML(updated,index);
        root().querySelector('.kv2-round-total strong').textContent = draftAmount(draft);
        root().querySelector('.kv2-draft-count').textContent = draftCount(draft);
    }
    function editDraftLine(origin, digit) {
        const index = Number(origin.dataset.index);
        const draft = state.draft, line = draft.items[index], route = location.hash;
        if (!line || draft.intent || !origin.isConnected) return;
        const format = P.kot.tableFormat();
        const modal = dialog(line.name,
            `${roundQuantityInput(format,line.quantity)}${spiceSummary(line)}
            <label>${esc(P.i18n.t('lang_kot_workspace_note','Kitchen note'))}<textarea name="note" dir="auto" maxlength="500"></textarea></label>` +
            noteTemplates(P.kot.spiceLevel(line.spice_level) ? ['No onion','Less oil','No ice'] : ['No onion','Less spicy','Less oil','No ice']),
            form => {
                if (draft !== state.draft || draft.items[index] !== line || route !== location.hash)
                    throw new Error(draftChanged());
                updateDraftLine(index, {quantity:readRoundQuantity(format,form), item_description:form.get('note')}, origin);
            }, P.i18n.t('lang_save_changes','Save changes'));
        modal.classList.add('kv2-line-editor');
        modal.querySelector('[name=note]').value = line.item_description || '';
        if (digit !== undefined) modal.querySelector('[name=qty]').value = digit;
        if (origin.dataset.action === 'draftNote') modal.querySelector('[name=note]').focus();
        modal.addEventListener('close', () => {
            if (draft === state.draft && route === location.hash && activeScope === scopeKey())
                draftControl(index,origin.dataset.action)?.focus();
        }, {once:true});
    }
    // On a small till the menu and draft share space. Only change visibility,
    // so navigating between them keeps the query, scroll position and draft.
    function draftPanels() {
        return '<div class="kv2-pane-switch">' +
            '<button type="button" aria-controls="kv2-catalogue" aria-pressed="true">' +
            esc(P.i18n.t('lang_menu','Menu')) + '</button>' +
            '<button type="button" aria-controls="kv2-round" aria-pressed="false">' +
            esc(P.i18n.t('lang_review_this_round','Review this round')) + '</button></div>';
    }
    function showDraftPanel(review) {
        const body = root()?.querySelector('.kv2-draft-body');
        if (!body) return;
        if (body.classList.contains('kv2-reviewing') === review) return;
        body.classList.toggle('kv2-reviewing',review);
        scheduleFit();
        for (const control of body.querySelectorAll('.kv2-pane-switch button'))
            control.setAttribute('aria-pressed',String((control.getAttribute('aria-controls') === 'kv2-round') === review));
    }
    function roomChargeSummary(d) {
        return `${d.roomChargeAccepted && d.roomCharge?.enabled ? `<p>${esc(roomText("{0}: {1}% of food after discounts, before tax.").replace("{0}",d.roomCharge.name).replace("{1}",Number(d.roomCharge.percent)))} ${esc(roomText("Included on the final bill."))}</p>` : ""}`;
    }
    function pendingRoundHTML(d, reference) {
        const rows = d.items.map(line => `<li>
            <bdi>${esc(P.kot.tableFormat().quantity(line.quantity))} ×</bdi>
            <div><strong><bdi>${esc(line.name)}</bdi></strong>
                ${spiceSummary(line)}${line.item_description ? `<small dir="auto">${esc(line.item_description)}</small>` : ''}
            </div>
            <bdi>${esc(money(line.price * line.quantity))}</bdi>
        </li>`).join('');
        return `<section class="kv2-order kv2-editor kv2-pending-round" aria-labelledby="kv2-recovery">
            <div class="kv2-saved-round" tabindex="0">
                <h2 id="kv2-recovery" tabindex="-1" aria-describedby="kv2-pending-status"><lang class="lang_review_this_round">Review this round</lang> / <bdi>${esc(d.table || P.i18n.t('lang_takeaway', 'Takeaway'))}</bdi>${reference}</h2>
                <div><bdi>${esc(d.customer?.name || P.i18n.t('lang_walk_in_customer', 'Walk-in customer'))}</bdi> · ${draftCount(d)} <lang class="lang_items">Items</lang></div>
                <p id="kv2-pending-status" role="status">${esc(d.saleId
                    ? P.i18n.t('lang_could_not_confirm', 'Could not confirm those dishes')
                    : P.i18n.t('lang_not_confirmed_retry_the_same_request', 'Not confirmed. Retry the same request.'))}</p>
                <ul>${rows}</ul>
                ${roomChargeSummary(d)}
                <div class="kv2-saved-total"><lang class="lang_subtotal">Subtotal</lang><strong><bdi>${esc(draftAmount(d))}</bdi></strong></div>
            </div>
            <footer>
                ${d.saleId ? button('Review latest order', 'rebase', 'class="primary"') : ''}
                ${button(P.i18n.t('lang_retry_saved_send', 'Retry saved send'), 'send', `${d.saleId ? '' : 'class="primary"'} aria-keyshortcuts="Control+Enter" ${d.items.length ? '' : 'disabled'}`)}
            </footer></section>`;
    }
    function draftHTML() {
        const d = state.draft;
        const reference = d.saleId && String(d.saleId) === String(state.sale?._id) ? orderReference(state.sale) : '';
        if (d.intent) return pendingRoundHTML(d, reference);
        return `<section class="kv2-order kv2-editor"><div class="kv2-customer"><strong><bdi>${esc(d.customer?.name || P.i18n.t('lang_walk_in_customer','Walk-in customer'))}</bdi></strong>${button(P.i18n.t('lang_choose_customer_2','Choose customer'), 'customer')}</div><header><div><h2>${PosnicPro.i18n.t('lang_add_items', 'Add items')} <span class="kv2-editor-table">/ <bdi>${esc(d.table || P.i18n.t('lang_takeaway','Takeaway'))}</bdi></span>${reference}</h2><small><lang class="lang_search_all_dishes_by_name_barcode_or_quick">Search all dishes by name, barcode or quick code. F2 to focus.</lang></small></div></header>${d.tableConflict ? `<div class="kv2-table-conflict" role="status"><span>${esc(d.tableConflict)} Your items are kept.</span>${button('Change table', 'changeDraftTable')}</div>` : ''}<div class="kv2-draft-body">${draftPanels()}<section id="kv2-catalogue" class="kv2-catalogue"><div class="kv2-search-row"><div class="kv2-searchbar"><input id="kv2-search" type="search" autocomplete="off" aria-keyshortcuts="F2" aria-label="${esc(P.i18n.t('lang_search_name_sku_barcode_or_quick_code','Search name, SKU, barcode or quick code'))}" placeholder="Search name, SKU, barcode or quick code" data-t-placeholder="lang_search_name_sku_barcode_or_quick_code"><div id="kv2-results"></div></div>${button(P.i18n.t('lang_new_item','New item'), 'offmenu')}</div><div class="kv2-category-chips">${categoriesHTML()}</div><div class="kv2-menu">${catalogueHTML()}</div></section><aside id="kv2-round" class="kv2-review"><div class="kv2-review-heading"><h3><lang class="lang_review_this_round">Review this round</lang></h3></div><p class="kv2-review-hint" role="status"><lang class="lang_nothing_is_sent_until_you_choose_send_to_k">Nothing is sent until you choose Send to kitchen.</lang></p><div class="kv2-basket">${d.items.length ? d.items.map(draftLineHTML).join('') : `<div class="kv2-basket-empty">${icon('takeaway')}<p><lang class="lang_add_item">Add item</lang></p></div>`}</div><div class="kv2-round-total">${roomChargeSummary(d)}<span><lang class="lang_subtotal">Subtotal</lang></span><strong>${esc(draftAmount(d))}</strong></div></aside></div><footer>${button(d.items.length ? P.i18n.t('lang_iv2_discard', 'Discard draft') : P.i18n.t('lang_cancel', 'Cancel'), 'discard')}<small><span class="kv2-draft-count">${draftCount(d)}</span> <lang class="lang_items">Items</lang></small>${button(PosnicPro.i18n.t('lang_kot_workspace_send', 'Send to kitchen'), 'send', `class="primary" aria-keyshortcuts="Control+Enter" ${d.items.length ? '' : 'disabled'}`)}</footer></section>`;
    }
    function render(unavailable = false) {
        const printFocus = root()?.querySelector('#kot-floor-print-feedback button:focus');
        const desktopTools = document.getElementById('posnic-desktop-fab');
        if (desktopTools) document.body.append(desktopTools);
        if (!root()) return;
        root().classList.toggle('kv2-composing', !!state.draft);
        root().classList.toggle('kv2-playful', !!P.restaurantFeedback?.allowed?.());
        const only = !state.sale && !state.draft && !state.paymentMessage && !unavailable && fromTableFinder();
        root().innerHTML = `<div class="kv2-heading">${fromTableFinder() ? button(P.i18n.t('lang_back', 'Back'), 'finderBack') : ''}<h1><lang class="lang_table_orders">Table orders</lang></h1><small>${state.refreshed ? esc(P.i18n.t('lang_last_updated','Last updated')) + ' <bdi>' + esc(time(state.refreshed)) + '</bdi>' : ''}</small><div>${state.draft ? button(state.expanded ? PosnicPro.i18n.t('lang_review_this_round','Review this round') : PosnicPro.i18n.t('lang_tables','Tables'), 'expand') : ''}${iconButton('refresh', P.i18n.t('lang_refresh_orders','Refresh orders'))}${state.draft ? '' : (state.roomVenues?.length ? button(roomText('Rooms'), 'rooms') : '') + button(P.i18n.t('lang_takeaway','Takeaway'), 'takeaway') + button(P.i18n.t('lang_new_order','New order'), 'new', only ? 'class="primary" aria-keyshortcuts="F2"' : 'class="primary"')}</div></div><div class="kv2-workspace ${only ? 'kv2-floor-view' : state.expanded ? 'kv2-expanded' : ''}">${floorHTML(only)}${only ? '' : state.draft ? draftHTML() : orderHTML(unavailable)}</div>`;
        if (state.draft && !state.draft.intent) {
            bindSearch();
            if (!state.catalogueLoaded) loadCatalogue();
        }
        P.kotPrint?.mountFloor?.(root());
        if (printFocus?.isConnected && document.activeElement === document.body) printFocus.focus({preventScroll:true});
        paintRefreshFeedback();
        paintRecovery(false);
        if (state.draft && conflictedRounds.has(state.draft)) paintRoundConflict();
        if (desktopTools) {
            root()?.querySelector('.kv2-heading')?.append(desktopTools);
        }
        fitEditor();
        if (chromeSize) {
            chromeSize.disconnect();
            for (const element of [root().querySelector('.kv2-heading'),document.getElementById('posnic_demo_bar'),
                ...root().querySelectorAll('.kv2-order:not(.kv2-editor) > :is(header,nav,footer,.kv2-customer)')])
                if (element) chromeSize.observe(element);
        }
    }
    function alignOpenBill(event) {
        const panel = event.target;
        if (!panel.matches('.kv2-stack-bill .kv2-compact-bill > .kv2-breakdown[open]')) return;
        const ticket = panel.parentElement;
        if (!window.scrollY) return;
        const bar = Math.max(0, ...Array.from(document.querySelectorAll('.topbar-mobile,.topbar'),
            el => el.getBoundingClientRect().bottom));
        if (!bar) return;
        // Opening a bill changes its height. Keep a partially obscured table
        // or customer row clear of the dashboard bar when the summary fits.
        const edge = bar + 5;
        const top = Array.from(ticket.querySelectorAll(':scope > header, :scope > .kv2-customer, :scope > nav'))
            .map(row => row.getBoundingClientRect()).find(row => row.top < edge && row.bottom > edge);
        if (!top) return;
        const shift = Math.ceil(edge - top.top);
        const visibleBottom = window.innerHeight -
            (parseFloat(ticket.style.getPropertyValue('--kv2-bottom-inset')) || 0);
        const footer = ticket.querySelector(':scope > footer').getBoundingClientRect();
        if (panel.getBoundingClientRect().bottom + footer.height + shift <= visibleBottom)
            window.scrollBy({top:-shift,behavior:'instant'});
    }
    function revealTicketControl(event) {
        const control = event.target.closest('.kv2-stack-bill :is(button,summary)');
        if (!control || control.closest('footer') || !control.matches(':focus-visible')) return;
        const footer = control.closest('.kv2-order')?.querySelector(':scope > footer');
        if (!footer) return;
        // Keep the round label with its first dish when both fit. Centering the
        // button alone can scroll the label out of the nested ticket list.
        const round = control.closest('.kv2-line')?.previousElementSibling;
        if (round?.matches('.kv2-round')) {
            const list = round.parentElement;
            const top = round.getBoundingClientRect().top;
            const end = control.getBoundingClientRect().bottom + 6;
            if (end - top <= list.clientHeight) {
                const dish = round.nextElementSibling;
                if (dish.getBoundingClientRect().bottom + 6 > footer.getBoundingClientRect().top || top < 90)
                    dish.scrollIntoView({block:'center',inline:'nearest'});
                const offset = round.getBoundingClientRect().top - list.getBoundingClientRect().top;
                if (offset < 0 || offset + end - top > list.clientHeight) list.scrollTop += offset;
            }
        }
        // Tab can reach a dish that the browser considers visible underneath
        // the pinned payment row. Scroll only when its focus ring is covered.
        const bottom = footer.getBoundingClientRect().top;
        const bounds = control.getBoundingClientRect();
        if (bounds.bottom + 5 > bottom || bounds.top < 90)
            control.scrollIntoView?.({block:'center', inline:'nearest'});
    }
    function fitEditor() {
        const editor = root()?.querySelector('.kv2-order');
        if (!editor || !editor.getClientRects().length) return;
        // Keep the active bill first in both reading and tab order when the floor stacks.
        const floor = editor.parentElement.querySelector('.kv2-floor');
        const stackBill = window.innerWidth <= 850 || (state.sale && !state.draft && root().clientWidth <= 850);
        editor.parentElement.classList.toggle('kv2-stack-bill', !!stackBill && !!state.sale && !state.draft);
        if (floor && !state.draft && !state.expanded) {
            const billFirst = stackBill && (state.sale || state.paymentMessage);
            if (billFirst && floor.nextElementSibling === editor) editor.after(floor);
            else if (!billFirst && editor.nextElementSibling === floor) editor.before(floor);
        }
        // Keep the last action above fixed controls, including wrapped demo copy.
        const bounds = editor.getBoundingClientRect();
        let bottom = window.innerHeight;
        for (const id of ['posnic_demo_bar', 'ai-assist-launch', 'posnic-desktop-fab']) {
            const obstacle = document.getElementById(id)?.getBoundingClientRect();
            if (obstacle?.height && obstacle.left < bounds.right && obstacle.right > bounds.left &&
                obstacle.top > bounds.top) bottom = Math.min(bottom, obstacle.top);
        }
        // The page may already be scrolled to a focused action during a resize.
        // Measure the ticket from its document position, independent of scroll.
        const available = bottom - bounds.top - (state.sale && !state.draft ? window.scrollY || 0 : 0) - 12;
        editor.style.setProperty('--kv2-bottom-inset', Math.max(0, window.innerHeight - bottom) + 'px');
        editor.style.setProperty('--kv2-editor-height', Math.max(300, available) + 'px');
        const ticket = state.sale && !state.draft;
        editor.classList.toggle('kv2-compact-bill', !!ticket && bounds.width < 620);
        if (ticket && bounds.width >= 620) {
            // A wider amount or translation can still push payment to a second
            // row. Only move printing into Actions when it would actually wrap.
            const footer = editor.querySelector(':scope > footer');
            const pay = footer?.querySelector('[data-action=pay]');
            if (pay && footer.querySelector('[data-action=printBill]') &&
                pay.getBoundingClientRect().top >= footer.firstElementChild.getBoundingClientRect().bottom)
                editor.classList.add('kv2-compact-bill');
        }
        // Reflowing labels can consume the entire list. Allow page scrolling
        // only once the ticket can no longer fit one complete dish.
        const fixed = !state.sale || state.draft ? 0 : [...editor.querySelectorAll(':scope > header,:scope > nav,:scope > .kv2-customer,:scope > footer,:scope > .kv2-breakdown > summary')]
            .reduce((height, part) => height + part.getBoundingClientRect().height, 0);
        const firstDish = ticket && stackBill && editor.querySelector(':scope > .kv2-lines > .kv2-round + .kv2-line');
        const dishHeight = firstDish ? firstDish.getBoundingClientRect().bottom -
            firstDish.previousElementSibling.getBoundingClientRect().top : 0;
        const listHeight = Math.max(168, Math.min(300, Math.ceil(dishHeight) + 12));
        editor.style.setProperty('--kv2-order-height', Math.max(300, available, Math.ceil(fixed) + listHeight) + 'px');
        // A fixed viewport estimate misses banners and wrapped navigation.
        // Keep the side-by-side floor inside the same usable area as the bill.
        const grid = root().querySelector('.kv2-grid');
        if (grid && !stackBill && !state.expanded) {
            const top = grid.getBoundingClientRect().top;
            grid.style.maxHeight = Math.max(165, bottom - top - 27) + 'px';
        } else if (grid) grid.style.removeProperty('max-height');
    }
    // The dashboard can wrap banners and relocate tools after the window
    // resize handler. Measure again after layout, using the active editor.
    let fitFrame;
    function scheduleFit() {
        if (fitFrame || !root()?.offsetParent || !window.requestAnimationFrame) return;
        fitFrame = window.requestAnimationFrame(() => {
            fitFrame = null;
            fitEditor();
        });
    }
    window.addEventListener('resize', scheduleFit);
    const chromeSize = window.ResizeObserver && new window.ResizeObserver(scheduleFit);
    window.addEventListener('hashchange', () => {
        const tools = document.getElementById('posnic-desktop-fab');
        if (tools && !/^#\/kot(?:_v2)?(?:\/|$)/.test(location.hash)) document.body.append(tools);
    });
    // Escape can back out of a newly opened, untouched round. Restored drafts
    // and customer edits always need the existing explicit discard action.
    let emptyRound;
    function beginAdditionalRound() {
        startDraft();
        emptyRound = JSON.stringify(state.draft);
        root()?.querySelector('#kv2-search')?.focus();
    }
    function startDraft(meta, firstLine) {
        requireRound(state.draft);
        state.paymentMessage = '';
        state.expanded = false;
        if (!state.draft)
            state.draft = {
                key: id(),
                saleId: state.sale?._id || null,
                table: state.sale?.table_number || '',
                customer: state.sale ? { id: state.sale.customer_id, name: state.sale.customer_name, phone: state.sale.customer_phone } : null,
                items: [],
                ...meta,
            };
        if (firstLine) {
            emptyRound = null;
            state.draft.items.push({ ...firstLine, line_id: id() });
        }
        persist();
        render();
    }
    function addLine(line) {
        if (state.draft?.intent) throw new Error('Retry the saved send before changing this draft.');
        if (!line.product_id) throw new Error('Item is unavailable. Search again.');
        startDraft(null, line);
        P.restaurantFeedback?.play(state.draft.items.length === 1 ? 'first' : 'add');
    }
    function browseDishes(e) {
        if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey ||
            activeScope !== scopeKey() || !state.draft || state.draft.intent ||
            !['ArrowDown','ArrowUp','ArrowLeft','ArrowRight','Escape','Home','End'].includes(e.key)) return;
        const search = root().querySelector('#kv2-search');
        const menu = root().querySelector('.kv2-menu');
        if (!menu || !search || (e.target === search && search.value)) return;
        if (e.target === search && e.key === 'ArrowUp' && state.draft.items.length) {
            e.preventDefault();
            e.stopImmediatePropagation();
            showDraftPanel(true);
            draftControl(state.draft.items.length - 1)?.focus();
            return;
        }
        const tiles = menu.children;
        if (!tiles.length) return;
        let target;
        if (e.target === search) {
            if (e.key !== 'ArrowDown') return;
            target = tiles[0];
        } else {
            const index = Array.prototype.indexOf.call(tiles, e.target);
            if (index < 0) return;
            const style = window.getComputedStyle(menu);
            const columns = Math.max(1, style.gridTemplateColumns.split(' ').length);
            const last = tiles.length - 1;
            if (e.key === 'Escape') target = search;
            else if (e.key === 'Home') target = tiles[0];
            else if (e.key === 'End') target = tiles[last];
            else if (e.key === 'ArrowUp') target = tiles[index - columns] || search;
            else if (e.key === 'ArrowDown') {
                if (Math.floor(index / columns) < Math.floor(last / columns))
                    target = tiles[Math.min(last, index + columns)];
            } else {
                const forward = e.key === (style.direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight');
                target = tiles[index + (forward ? 1 : -1)];
            }
        }
        e.preventDefault();
        e.stopImmediatePropagation();
        target?.focus();
    }
    function bindSearch() {
        const input = $('#kv2-search');
        const draft = state.draft;
        const current = () => input[0]?.isConnected && state.draft === draft && activeScope === scopeKey();
        const menu = root()?.querySelector('.kv2-menu');
        const body = root().querySelector('.kv2-draft-body');
        body.querySelector('.kv2-pane-switch').addEventListener('click', event => {
            const button = event.target.closest('button');
            if (!current() || !button) return;
            const review = button.getAttribute('aria-controls') === 'kv2-round';
            showDraftPanel(review);
            if (!review) input[0].focus();
        });
        body.addEventListener('focusin', event => {
            if (event.target.closest('.kv2-review')) showDraftPanel(true);
            else if (event.target.closest('.kv2-catalogue')) showDraftPanel(false);
        });
        root()?.querySelector('.kv2-basket')?.addEventListener('keydown', e => {
            const control = e.target.closest('.kv2-stepper button');
            if (!control || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey ||
                (e.shiftKey && e.key !== '+') || e.isComposing || !current() || draft.intent || state.busy) return;
            const index = Number(control.dataset.index);
            if (e.key === 'Escape') {
                showDraftPanel(false);
                input[0].focus();
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                const next = draftControl(index + (e.key === 'ArrowUp' ? -1 : 1));
                if (!next) showDraftPanel(false);
                (next || input[0]).focus();
            } else if (control.dataset.action !== 'draftQuantity') return;
            else if (['+','-','ArrowLeft','ArrowRight'].includes(e.key)) {
                const rtl = window.getComputedStyle(control).direction === 'rtl';
                const more = e.key === '+' || e.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
                if (!e.repeat) {
                    draftControl(index,'qty',more ? '1' : '-1')?.click();
                    draftControl(index)?.focus();
                }
            } else if (/^[0-9]$/.test(e.key)) {
                if (!e.repeat) editDraftLine(control,e.key);
            } else return;
            e.preventDefault();
            e.stopPropagation();
        });
        if (menu) {
            menu.addEventListener('focusin', e => {
                const tile = e.target.closest('.kv2-product');
                if (!tile) return;
                const prior = menu.querySelector('[tabindex="0"]');
                if (prior) prior.tabIndex = -1;
                tile.tabIndex = 0;
            });
            menu.addEventListener('keydown', browseDishes);
            // Run before autocomplete only when the search is empty.
            input[0]?.addEventListener('keydown', browseDishes, true);
        }
        P.kot.bindProductSearch(input, (data, quantity, done) => {
            if (!current() || state.busy) return done(false);
            try {
                const price = Number(
                    data.items_selling_price ?? data.selling_price ?? data.item_price ?? data.price ?? 0,
                );
                if (!price || data.open_price === true) {
                    quantityDialog(data, quantity);
                    done(true);
                    return;
                }
                addLine({
                    product_id: data.item_id || data.id || data._id?.$oid || data._id,
                    name: data.item_name || data.name || data.items_name,
                    price,
                    quantity,
                });
                done(true);
                root()?.querySelector('#kv2-search')?.focus();
            } catch (e) {
                P.alert('error', e.message);
                done(false);
            }
        });
        if ($.fn.autocomplete) input.autocomplete('setOptions', {onSelect: suggestion => {
            if (current() && !state.busy) chooseProduct(suggestion.data);
        }});
    }
    function quantityDialog(data, quantity) {
        dialog(
            'Price for this order',
            '<label>Price<input name="price" type="number" min="0.01" step="0.01" required></label>',
            (form) =>
                addLine({
                    product_id: data.item_id || data.id || data._id?.$oid || data._id,
                    name: data.item_name || data.name || data.items_name,
                    price: Number(form.get('price')),
                    quantity,
                }),
            'Add to round',
        );
    }
    function billLineKey(item) {
        return String(item.line_id || item.item_id || item.product_id);
    }
    function originalLine(sale, line) {
        return (sale.items || []).find(item => billLineKey(item) === line.line_key);
    }
    function lineAmount(sale, line, saved) {
        if (!saved) return '';
        return money(
            Number(saved.unit_price ?? saved.item_base_price ?? saved.item_price ?? 0) * line.quantity, sale,
        );
    }
    function acceptsRound(sale) {
        return sale.payment_status === 'Unpaid' && sale.sale_process === 'KOT' &&
            !Object.hasOwn(sale, 'floor_closed_at') &&
            !['pending', 'rejected', 'cancelled'].includes(sale.order_state);
    }
    async function reviewLatestOrder() {
        const d = state.draft;
        if (!d.saleId) { pendingSendReview(); return; }
        const latest = await api('get', 'sales/' + d.saleId);
        requireRound(d);
        if (String(latest?._id) !== String(d.saleId) || !Array.isArray(latest.items)) {
            throw new Error(P.i18n.t('lang_order', 'Order') + ' · ' + P.i18n.t('lang_unavailable', 'Unavailable'));
        }
        // Never resurrect an accepted line even if another till has since edited its quantity.
        const accepted = new Set(latest.items.map(line => line.line_id).filter(Boolean));
        const remaining = d.items.filter(line => !accepted.has(line.line_id));
        const open = acceptsRound(latest);
        state.sale = open ? latest : null;
        state.selected = open ? d.saleId : null;
        if (!open) state.sales = state.sales.filter(sale => String(sale._id) !== String(d.saleId));
        if (remaining.length) {
            d.items = remaining;
            delete d.intent;
            d.key = id();
        } else {
            state.draft = null;
            emptyRound = null;
        }
        persist();
        render(!open);
        if (remaining.length) {
            root()?.querySelector('#kv2-search')?.focus();
            notify('Latest order loaded. Review the remaining dishes before sending.');
        } else {
            // Reviewing an already recorded round must never submit or print it again.
            if (fromTableFinder()) focusFinderTicket();
            else root()?.querySelector('[data-action="add"]')?.focus();
            notify(P.i18n.t('lang_order', 'Order') + ' · ' + P.i18n.t('lang_saved', 'Saved.'));
        }
    }
    function pendingSendReview(afterRecovery) {
        if (!state.draft?.intent) return false;
        const modal = dialog(P.i18n.t('lang_review_this_round', 'Review this round'),
            '<p>' + esc(P.i18n.t('lang_submission_resolve_first', 'Resolve the previous submission before sending changes.')) + '</p>' +
                (state.draft.saleId ? button('Review latest order', 'reviewPendingOrder') : ''),
            async (_, modal) => {
                await send();
                if (state.draft?.intent) return;
                modal.close();
                if (afterRecovery) afterRecovery();
            }, P.i18n.t('lang_retry_saved_send', 'Retry saved send'));
        const review = modal.querySelector('[data-action=reviewPendingOrder]');
        if (review) review.onclick = () => {
            if (modal.querySelector('[type=submit]').disabled) return;
            modal.close();
            run(reviewLatestOrder);
        };
        return true;
    }
    function customer() {
        if (pendingSendReview(customer)) return;
        const d = state.draft,
            s = state.sale,
            c = d?.customer || { id: s?.customer_id, name: s?.customer_name || '', phone: s?.customer_phone || '' };
        const canBrowse = P.userACL?.customer?.read !== false && P.userACL?.customers?.read !== false;
        let selected = canBrowse && c.id ? { ...c } : null;
        const walkIn = !c.id && (!c.name || /^walk[ -]in customer$/i.test(c.name));
        let mode = !canBrowse || (!c.id && !walkIn) ? 'new' : 'find';
        const details = !c.id && !walkIn ? c : {};
        const label = (key, fallback) => esc(P.i18n.t(key, fallback));
        const outlet = branch();
        const pages = `<div class="kv2-customer-pages" data-customer-pages hidden>
            <button type="button" data-page="-1" aria-keyshortcuts="PageUp">${label('lang_previous_page','Previous page')}</button>
            <span aria-live="polite"></span>
            <button type="button" data-page="1" aria-keyshortcuts="PageDown">${label('lang_next_page','Next page')}</button>
        </div>`;
        const modal = dialog(
            P.i18n.t('lang_choose_customer_2','Choose customer'),
            `<div class="kv2-customer-modes" role="group" aria-label="Customer options" data-t-aria-label="lang_customer_options"><button type="button" data-customer-mode="find">${icon('search')}${label('lang_search', 'Search')}</button><button type="button" data-customer-mode="new">${icon('guests')}${label('lang_new_customer', 'New customer')}</button><button type="button" data-customer-mode="walkin"><lang class="lang_walk_in_customer">Walk-in customer</lang></button></div><div data-customer-panel="find"><label for="kv2-customer-search"><lang class="lang_find_an_existing_customer">Find an existing customer</lang></label><div class="kv2-customer-search">${icon('search')}<input type="search" id="kv2-customer-search" placeholder="Name or mobile number" data-t-placeholder="lang_name_or_mobile_number" autocomplete="off"></div><p class="kv2-customer-help" data-search-status role="status"><lang class="lang_search_by_name_or_mobile_then_select_a_res">Search by name or mobile, then select a result.</lang></p>${pages}<div class="kv2-customer-results" data-customer-results></div><div class="kv2-customer-selected" data-selected-customer></div></div><div data-customer-panel="new"><h4><lang class="lang_new_customer_details">New customer details</lang></h4><p class="kv2-customer-help"><lang class="lang_add_customer_details_for_this_order">Add customer details for this order.</lang></p><label>${label('lang_name_title', 'Name')}<input name="name" dir="auto" maxlength="80" value="${esc(details.name || '')}" autocomplete="name"></label><label>${label('lang_mobile', 'Mobile number')} <small>${label('lang_optional', '(optional)')}</small><input name="phone" type="tel" dir="ltr" maxlength="40" value="${esc(details.phone || '')}" autocomplete="tel"></label></div><div data-customer-panel="walkin"><h4><lang class="lang_walk_in_customer">Walk-in customer</lang></h4><p><lang class="lang_no_customer_details_needed_for_this_order">No customer details needed for this order.</lang></p></div>`,
            async (f) => {
                if (branch() !== outlet) throw new Error(P.i18n.t('lang_branch_changed','Branch changed'));
                if (mode === 'find' && !selected?.id) throw new Error(P.i18n.t('lang_select_a_customer_below','Select a customer below.'));
                const customerId = mode === 'find' ? selected.id : undefined;
                const value = mode === 'walkin' ? { name: '', phone: '' } : mode === 'find'
                    ? { name: selected.name || '', phone: selected.phone || '' }
                    : { name: String(f.get('name') || '').trim(), phone: String(f.get('phone') || '').trim() };
                if (mode === 'new' && !value.name) throw new Error(P.i18n.t('lang_enter_a_customer_name','Enter a customer name.'));
                if (d) requireRound(d);
                if (d && !d.saleId) {
                    if (d.intent) throw new Error('Confirm the saved send first.');
                    d.customer = { ...value, id: customerId };
                    persist();
                    render();
                } else {
                    if (d?.intent) throw new Error('Confirm the saved send first.');
                    await api('post', 'sales/orderCustomer', {
                        saleId: s._id,
                        branchId: branch(),
                        seenAt: s.order_revision || s.updated_date || s.created_date,
                        customerId,
                        ...value,
                    });
                    if (d) {
                        requireRound(d);
                        d.customer = { ...value, id: customerId };
                        persist();
                    }
                    await refresh();
                }
            },
        );
        modal.classList.add('kv2-customer-dialog');
        modal.querySelector('footer [data-close]').textContent = P.i18n.t('lang_close','Close');
        const search = modal.querySelector('#kv2-customer-search');
        const submit = modal.querySelector('[type=submit]');
        const summary = modal.querySelector('[data-selected-customer]');
        const pager = modal.querySelector('[data-customer-pages]');
        modal.querySelector('[data-customer-mode=find]').hidden = !canBrowse;
        let customerQuery = 0, page = 1, term = '', more = false;
        function resetPages() {
            page = 1;
            more = false;
            pager.hidden = true;
        }
        function changePage(delta) {
            if (pager.hidden || (delta > 0 ? !more : page === 1)) return;
            customerQuery++;
            page += delta;
            pager.hidden = true;
            $(search).autocomplete('hide');
            search.value = term;
            search.focus();
            $(search).autocomplete('onValueChange');
        }
        pager.querySelectorAll('button').forEach(button => {
            button.onclick = () => changePage(Number(button.dataset.page));
        });
        search.addEventListener('keydown', event => {
            if (event.isComposing || pager.hidden || !['PageDown','PageUp'].includes(event.key)) return;
            event.preventDefault();
            event.stopImmediatePropagation();
            changePage(event.key === 'PageDown' ? 1 : -1);
        });
        const paintMode = () => {
            modal.querySelectorAll('[data-customer-panel]').forEach(panel => { panel.hidden = panel.dataset.customerPanel !== mode; });
            modal.querySelectorAll('[data-customer-mode]').forEach(control => control.setAttribute('aria-pressed', String(control.dataset.customerMode === mode)));
            submit.textContent = mode === 'walkin' ? P.i18n.t('lang_use_walk_in_customer','Use walk-in customer') : mode === 'new' ? PosnicPro.i18n.t('lang_add_to_order', 'Add to order') : PosnicPro.i18n.t('lang_use_this_customer', 'Use this customer');
            submit.disabled = mode === 'find' && !selected;
            summary.hidden = !selected;
            summary.replaceChildren();
            if (selected) {
                const name = document.createElement('bdi');
                name.textContent = selected.name;
                summary.append(name);
                if (selected.phone) {
                    const phone = document.createElement('bdi');
                    phone.dir = 'ltr';
                    phone.textContent = selected.phone;
                    summary.append(' · ', phone);
                }
            }
        };
        const focusMode = () => (mode === 'find' ? search : mode === 'new' ? modal.querySelector('[name=name]') : submit).focus();
        modal.querySelectorAll('[data-customer-mode]').forEach(control => control.onclick = () => {
            if (!canBrowse && control.dataset.customerMode === 'find') return;
            if (mode === control.dataset.customerMode) return focusMode();
            customerQuery++;
            resetPages();
            mode = control.dataset.customerMode;
            selected = null;
            $(search).autocomplete('clear');
            search.value = '';
            modal.querySelector('[role=alert]').textContent = '';
            paintMode();
            focusMode();
            if (mode === 'find') $(search).autocomplete('onValueChange');
        });
        paintMode();
        focusMode();
        $(search)
            .autocomplete({
                appendTo: modal.querySelector('[data-customer-results]'),
                minChars: 0,
                maxHeight: 260,
                formatResult: ({data}) => `<bdi>${esc(data.name)}</bdi>` +
                    (data.phone ? ` · <bdi dir="ltr">${esc(data.phone)}</bdi>` : ''),
                deferRequestBy: 180,
                lookup: (query, done) => {
                    if (!canBrowse || !modal.open || mode !== 'find') return;
                    term = query;
                    modal.querySelector('[data-search-status]').textContent = P.i18n.t('lang_loading_customers','Loading customers ...');
                    const version = ++customerQuery;
                    const current = () => modal.open && mode === 'find' && version === customerQuery && branch() === outlet;
                    api('get', 'customers/getCustomersAjaxList', { query: query.trim(), page, picker: '1', expectedBranch: outlet, limit: 12 })
                        .then((r) => {
                            if (!current()) return;
                            const suggestions = (r.suggestions || []).slice(0, 12);
                            more = r.more === true;
                            pager.hidden = !more && page === 1;
                            pager.querySelector('[data-page="-1"]').disabled = page === 1;
                            pager.querySelector('[data-page="1"]').disabled = !more;
                            pager.querySelector('span').textContent = P.i18n.t('lang_page','Page') + ' ' + page;
                            modal.querySelector('[data-search-status]').textContent = suggestions.length ? PosnicPro.i18n.t('lang_select_a_customer_below', 'Select a customer below.') : PosnicPro.i18n.t('lang_no_customers_found_choose_add_new_customer', 'No customers found. Choose Add new customer.');
                            done({
                                suggestions: suggestions.map((c) => ({
                                    value: c.name + ' · ' + (c.phone || ''),
                                    data: c, version,
                                })),
                            });
                        })
                        .catch(() => {
                            if (!current()) return;
                            modal.querySelector('[data-search-status]').textContent = PosnicPro.i18n.t('lang_could_not_load_customers_try_again', 'Could not load customers - try again.');
                            done({ suggestions: [] });
                        });
                },
                onSelect: (choice) => {
                    if (!modal.open || mode !== 'find' || !choice.data?.id || choice.version !== customerQuery) return;
                    customerQuery++;
                    resetPages();
                    selected = choice.data;
                    paintMode();
                    submit.focus();
                },
                autoSelectFirst: false,
                triggerSelectOnValidInput: false,
            });
        search.addEventListener('input', () => {
            customerQuery++;
            resetPages();
            $(search).autocomplete('hide');
            selected = null;
            paintMode();
        });
        modal.addEventListener('close', () => {
            customerQuery++;
            $(search).autocomplete('dispose');
            if (document.activeElement === document.body) document.querySelector('#kot_v2 [data-action=customer]')?.focus();
        });
        if (mode === 'find') $(modal).find('#kv2-customer-search').autocomplete('onValueChange');
    }
    let sendingRound = false;
    async function send() {
        const d = state.draft;
        if (sendingRound || !d?.items.length || activeScope !== scopeKey()) return;
        const search = root()?.querySelector('#kv2-search');
        if (!d.intent && search?.value.trim()) {
            showDraftPanel(false);
            search.focus();
            search.select();
            notify(P.i18n.t('lang_review_before_sending', 'Review before sending') + ' · ' +
                P.i18n.t('lang_assist_clear_search', 'Clear search'));
            return;
        }
        const control = root()?.querySelector('[data-action="send"]');
        const caption = control?.querySelector('span');
        const original = caption?.textContent;
        sendingRound = true;
        if (control) {
            control.disabled = true;
            control.setAttribute('aria-busy', 'true');
            if (caption) caption.textContent = P.i18n.t('lang_feedback_sending', 'Sending...');
        }
        try {
            await submitRound(d);
        } catch (error) {
            // Show a saved request with an uncertain outcome as a retry immediately.
            if (state.draft === d && d.intent && activeScope === scopeKey()) {
                render();
                root()?.querySelector('#kv2-recovery')?.focus();
            }
            throw error;
        } finally {
            sendingRound = false;
            if (control?.isConnected) {
                control.disabled = !d.items.length || !ownsRound(d);
                control.removeAttribute('aria-busy');
                if (caption) caption.textContent = original;
            }
        }
    }
    async function submitRound(d) {
        requireRound(d);
        const firstSubmission = !d.intent;
        if (!d.intent) {
            if (d.saleId) {
                const sale = await api('get', 'sales/' + d.saleId);
                requireRound(d);
                // A current revision must still be the bill and destination the operator reviewed.
                if (state.draft !== d || String(sale?._id) !== String(d.saleId) ||
                    String(sale.table_number || '') !== String(d.table || '') ||
                    !acceptsRound(sale)) {
                    throw new Error(P.i18n.t('lang_order', 'Order') + ' · ' +
                        P.i18n.t('lang_unavailable', 'Unavailable') + ' · ' +
                        P.i18n.t('lang_refresh_orders', 'Refresh orders'));
                }
                d.intent = {
                    url: 'sales/updateOrder',
                    body: {
                        ...P.kotWorkspace.editPayload(sale, [
                            ...sale.items.map((l) => P.kot.editLine(l)),
                            ...d.items.map(({ name, ...l }) => l),
                        ]),
                        request_id: d.key,
                    },
                };
            } else
                d.intent = {
                    url: 'sales/qrOrder',
                    body: {
                        idempotencyKey: d.key,
                        branch: branch(),
                        sale_method: 'Table-Order',
                        order: d.dineType,
                        dine_type: d.dineType,
                        kiosk_table_no: d.table,
                        kiosk_table_id: d.tableId || '',
                        person_count: d.guests,
                        ...(d.venue ? { venue: d.venue, unit: d.unit, destination: { unit: d.unit }, room_charge_accepted: d.roomChargeAccepted, room_charge_quote: {percent:d.roomCharge?.percent, taxed:d.roomCharge?.taxed === true, tax_rate:d.roomCharge?.tax_rate || 0} } : {}),
                        customer_id: d.customer?.id || '',
                        customer_name: d.customer?.name || '',
                        customerMobile: d.customer?.phone || '',
                        payment_status: 'cash',
                        client: { app: 'desktop-kot-v2' },
                        items: d.items.map((l) => ({
                            item_id: l.product_id,
                            line_id: l.line_id,
                            item_name: l.name,
                            item_quantity: l.quantity,
                            item_price: l.price,
                            item_description: l.item_description || '',
                        })),
                    },
                };
            persist();
        }
        let result;
        try {
            result = await api('post', d.intent.url, d.intent.body);
        } catch (error) {
            requireRound(d);
            // Occupancy is rejected before any write. Do not lock a refused new order
            // as an uncertain send, including drafts restored from older clients.
            const occupiedTable = !d.saleId && (
                (String(error.details?.table_number) === String(d.table) && Number(error.details?.open_orders) > 0) ||
                error.message === `Table ${d.table} already has an open order. Add to it, or settle it first.` ||
                new RegExp('^Table ' + String(d.table).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' already has [0-9]+ open orders, which is the most this shop allows\\.$').test(error.message)
            );
            // A later attempt cannot rule out a lost response to an earlier send.
            // Only a fresh, explicitly refused create can release its key here.
            const limit = error.details?.capacity;
            const tooMany = firstSubmission && !d.saleId && d.intent.url === 'sales/qrOrder' &&
                error.details?.state === 'table_capacity_exceeded' &&
                Number.isSafeInteger(limit) && limit > 0 && Number(d.intent.body.person_count) > limit;
            if (occupiedTable || tooMany) {
                delete d.intent;
                d.key = id();
                d.tableConflict = tooMany
                    ? P.i18n.t('lang_kot_workspace_covers','Number of guests') + ' · ' +
                        floorLocale().numbers.format(d.guests) + ' / ' +
                        P.i18n.t('lang_table_max_capacity','Maximum seats') + ' · ' +
                        floorLocale().numbers.format(limit) + '.'
                    : error.message;
                persist();
                render();
                root()?.querySelector('[data-action=changeDraftTable]')?.focus();
                return;
            }
            if (d.saleId && ['order_changed', 'The seating group changed. Refresh this order.'].includes(error.message)) {
                // This is an explicit refusal, not an unknown network outcome.
                // Reconcile accepted line IDs before unlocking the remaining draft.
                if (state.draft === d) await reviewLatestOrder();
                return;
            }
            // Pricing validation happens before any order write. Unlike a lost response,
            // this is a confirmed refusal: retain the dishes, but allow corrections.
            if (['item_price_mismatch', 'invalid_price', 'item_needs_price', 'item_price_too_high', 'invalid_tax_configuration', 'price_context_mismatch', 'item_modifiers_changed'].includes(error.details?.state)) {
                delete d.intent;
                d.key = id();
                persist();
                render();
                throw error;
            }
            if (!d.saleId) throw error;
            // Stable line IDs prove the saved addition on a lost response; never send it twice.
            const latest = await api('get', 'sales/' + d.saleId);
            if (
                String(latest?._id) !== String(d.saleId) ||
                !d.items.every((line) =>
                    (latest.items || []).some(
                        (saved) =>
                            saved.line_id === line.line_id && Number(saved.item_quantity) === line.quantity,
                    ),
                )
            )
                throw error;
        }
        // A successful send is final. Never offer it again, and never delete
        // a different round another tab saved while the request was in flight.
        if (state.draft !== d || activeScope !== scopeKey()) return;
        const replaced = !ownsRound(d);
        if (!replaced) localStorage.removeItem(activeScope);
        state.draft = null;
        if (replaced) notify(P.i18n.t('lang_sent_2','Sent') + ' · ' + draftChanged());
        state.selected = d.saleId || result?.sale_id || result?.order_id || result?.id || null;
        render();
        const sentId = state.selected, scope = scopeKey(), route = location.hash;
        await refresh();
        if (d.saleId && P.kotPrint) P.kotPrint.afterSave(d.saleId);
        if (scope === scopeKey() && route === location.hash && !state.draft && sentId &&
            String(state.sale?._id) === String(sentId)) revealSentRound(d);
    }
    function roundHeader(row) {
        let header = row?.previousElementSibling;
        while (header && !header.classList.contains('kv2-round')) header = header.previousElementSibling;
        return header;
    }
    function revealSentRound(draft) {
        const pane = root()?.querySelector('.kv2-lines');
        const keys = new Set(draft.items.map(item => item.line_id).filter(Boolean).map(String));
        // The floor can change on another till between send and refresh. Only
        // identify our own round by saved line IDs, never by its list position.
        const row = pane && [...pane.querySelectorAll('[data-round-key]')].reverse()
            .find(item => keys.has(item.dataset.roundKey));
        const header = roundHeader(row);
        if (header) {
            const slot = document.createElement('span');
            slot.className = 'kv2-round-feedback';
            header.querySelector('strong').after(slot);
            header.tabIndex = -1;
            pane.scrollTop += header.getBoundingClientRect().top - pane.getBoundingClientRect().top;
            if (document.activeElement === document.body && !document.querySelector('dialog[open]'))
                header.focus({preventScroll:true});
            P.restaurantFeedback?.play('sent',slot);
        } else P.restaurantFeedback?.play('sent',null);
    }
    const roomText = text => { switch (text) {
case "Rooms": return P.i18n.t("lang_rooms", "Rooms");
case "Venue": return P.i18n.t("lang_room_venue", "Venue");
case "Room number": return P.i18n.t("lang_room_number", "Room number");
case "Room order": return P.i18n.t("lang_room_order", "Room order");
case "Room service charge": return P.i18n.t("lang_room_service_charge", "Room service charge");
case "Guest agreed to this additional charge": return P.i18n.t("lang_room_charge_agreement", "Guest agreed to this additional charge");
case "Choose a venue and enter the room number.": return P.i18n.t("lang_room_destination_required", "Choose a venue and enter the room number.");
case "The room charge tax is unavailable. Review the tax settings.": return P.i18n.t("lang_room_charge_tax_unavailable", "The room charge tax is unavailable. Review the tax settings.");
case "Allow staff room orders": return P.i18n.t("lang_staff_room_orders", "Allow staff room orders");
case "Staff room orders use normal menu prices. Web menu markup and venue commission are separate.": return P.i18n.t("lang_staff_room_prices", "Staff room orders use normal menu prices. Web menu markup and venue commission are separate.");
case "Offer an additional room charge": return P.i18n.t("lang_room_charge_offer", "Offer an additional room charge");
case "Charge name": return P.i18n.t("lang_charge_name", "Charge name");
case "Apply default tax": return P.i18n.t("lang_apply_default_tax", "Apply default tax");
case "Percentage of food after discounts, before tax. Apply only with guest agreement; staff can remove it from the bill.": return P.i18n.t("lang_room_charge_basis", "Percentage of food after discounts, before tax. Apply only with guest agreement; staff can remove it from the bill.");
case "{0}: {1}% of food after discounts, before tax.": return P.i18n.t("lang_room_charge_rate", "{0}: {1}% of food after discounts, before tax.");
case "Included on the final bill.": return P.i18n.t("lang_room_charge_final", "Included on the final bill.");
case "Enable staff room orders in Settings \u2192 Restaurant \u2192 Hotels and other venues.": return P.i18n.t("lang_room_orders_enable_help", "Enable staff room orders in Settings → Restaurant → Hotels and other venues.");
default: return text; } };
    function roomVenuePicker(venues) {
        const displayName = v => esc(v.name && v.name.toLowerCase() === v.code.toLowerCase() ? v.name.toUpperCase() : v.name);
        if (venues.length === 1) return `<p class="kv2-room-venue" translate="no">${displayName(venues[0])}</p><input type="hidden" name="venue" value="${esc(venues[0].code)}">`;
        if (venues.length > 4) return `<label>${esc(roomText('Venue'))}<select name="venue">${venues.map(v => `<option value="${esc(v.code)}">${displayName(v)}</option>`).join('')}</select></label>`;
        return `<fieldset class="kv2-venues"><legend>${esc(roomText('Venue'))}</legend>
            <div>${venues.map((v, index) => `<label>
                <input type="radio" name="venue" value="${esc(v.code)}" ${index === 0 ? 'checked' : ''}>
                ${icon('room')}<strong translate="no">${displayName(v)}</strong>
            </label>`).join('')}</div></fieldset>`;
    }

    async function newRoomOrder() {
        if (resolveDraftBeforeSwitch(() => newRoomOrder())) return;
        const floor = await api('get', 'captain/v1/tables', { branchId: branch() });
        const venues = floor.roomVenues || [];
        if (!venues.length) throw new Error(roomText('Enable staff room orders in Settings → Restaurant → Hotels and other venues.'));
        const modal = dialog(roomText('Room order'), `${roomVenuePicker(venues)}<label>${esc(roomText("Room number"))}<input name="unit" maxlength="40" required autocomplete="off"></label><p data-room-rate></p><label data-room-agreement><input name="acceptCharge" type="checkbox"> ${esc(roomText("Guest agreed to this additional charge"))}</label><div class="kv2-guest-section"><div class="kv2-choices kv2-guest-grid">${[1,2,3,4,5,6,8,10].map(n => `<button type="button" data-guests="${n}" aria-pressed="false">${icon("guests")}<strong>${n}</strong></button>`).join("")}</div><label>${esc(P.i18n.t("lang_guests_optional", "Guests (optional)"))}<input name="guests" inputmode="numeric" type="number" min="0" max="1000" step="1" value=""></label></div>`, async form => {
            const venue = venues.find(v => v.code === form.get('venue'));
            const unit = String(form.get('unit') || '').trim();
            if (!venue || !unit) throw new Error(roomText('Choose a venue and enter the room number.'));
            if (form.get('acceptCharge') === 'on' && venue.room_charge?.taxed && !venue.room_charge.tax_available) throw new Error(roomText('The room charge tax is unavailable. Review the tax settings.'));
            state.sale = null; state.selected = null;
            startDraft({ saleId: null, dineType: 'Room', table: `${venue.name} - ${unit}`, tableId: '', guests: Number(form.get('guests')) || 0,
                venue: venue.code, unit, roomChargeAccepted: form.get('acceptCharge') === 'on', roomCharge: venue.room_charge });
        }, P.i18n.t('lang_next', 'Next'));
        const showRate = () => {
            const code = modal.querySelector('form').elements.namedItem('venue').value;
            const v = venues.find(v => v.code === code);
            const rule = v?.room_charge;
            modal.querySelector('[data-room-rate]').textContent = rule?.enabled && rule.percent > 0
                ? (roomText('{0}: {1}% of food after discounts, before tax.').replace('{0}', rule.name).replace('{1}', rule.percent) + (rule.taxed ? ' + ' + P.i18n.t('lang_tax', 'Tax:') + ' ' + (rule.tax_rate ?? '') + '%' : '')) : '';
            modal.querySelector('[data-room-agreement]').hidden = !(rule?.enabled && rule.percent > 0);
            modal.querySelector('[name=acceptCharge]').checked = !!(rule?.enabled && rule.percent > 0);
        };
        modal.classList.add('kv2-room-dialog');
        modal.addEventListener('change', e => {
            if (e.target.name !== 'venue') return;
            showRate();
            if (e.target.tagName === 'SELECT') modal.querySelector('[name=unit]').focus();
        });
        showRate();
        modal.addEventListener('click', e => {
            const b = e.target.closest('[data-guests]');
            if (!b) return;
            modal.querySelector('[name=guests]').value = b.dataset.guests;
            modal.querySelectorAll('[data-guests]').forEach(v => { v.classList.toggle('primary', v === b); v.setAttribute('aria-pressed', String(v === b)); });
        });
        modal.querySelector('[name=guests]').addEventListener('input', e => modal.querySelectorAll('[data-guests]').forEach(v => { const on = e.target.value !== '' && Number(v.dataset.guests) === Number(e.target.value); v.classList.toggle('primary', on); v.setAttribute('aria-pressed', String(on)); }));
        modal.querySelector('[name=unit]').focus();
    }
    async function newOrder(takeaway = false, tableId = '', movingDraft = null, verifiedFloor = null, confirmedGuests) {
        if (movingDraft && (state.draft !== movingDraft || movingDraft.intent || movingDraft.saleId)) return;
        if (!movingDraft && resolveDraftBeforeSwitch(() => newOrder(takeaway, tableId))) return;
        const active = scopeKey(), route = location.hash, user = P.local.get('userid');
        const expectedDraft = movingDraft ? JSON.stringify(movingDraft) : null;
        const sameContext = () => active === scopeKey() && activeScope === active &&
            route === location.hash && user === P.local.get('userid');
        const sameDraft = () => state.draft === movingDraft && !movingDraft?.intent &&
            (!movingDraft || JSON.stringify(movingDraft) === expectedDraft) &&
            localStorage.getItem(active) === expectedDraft;
        let tableRequired = true, guestsRequired = false;
        if (!takeaway) {
            const floor = verifiedFloor || await api('get', 'captain/v1/tables', { branchId: branch() });
            if (!sameContext()) return;
            if (!sameDraft()) throw new Error(draftConflictMessage());
            state.floor = floor.tables || [];
            tableRequired = floor.tableRequired !== false;
            guestsRequired = floor.guestsRequired === true;
        }
        const available = t => t.status === 'available' && !t.closing;
        const free = state.floor.filter(available);
        const selected = free.find(t => t.id === tableId);
        if (verifiedFloor && selected && String(selected.tableorder_value ?? '').trim() &&
            confirmedGuests !== undefined && (!guestsRequired || confirmedGuests > 0) &&
            (!selected.max_capacity || confirmedGuests <= selected.max_capacity)) {
            startDraft({ saleId: null, table: selected.tableorder_value, tableId,
                guests: confirmedGuests, dineType: 'Dine-in' });
            root()?.querySelector('#kv2-search')?.focus();
            return;
        }
        // An explicit selection must not silently become an unassigned order.
        let lostSelection = !!tableId && !selected;
        const seatLabel = table => {
            if (!available(table)) return table.closing ? P.i18n.t('lang_closing_2','Closing') : table.status;
            if (!table.max_capacity) return P.i18n.t('lang_available','Available');
            return P.i18n.t('lang_table_max_capacity','Maximum seats') + ' · ' +
                floorLocale().numbers.format(table.max_capacity);
        };
        const modal = dialog(
            takeaway ? PosnicPro.i18n.t('lang_new_takeaway', 'New takeaway') : PosnicPro.i18n.t('lang_start_a_table_order', 'Start a table order'),
            `<div class="kv2-seating-layout">${takeaway ? '' : `<div class="kv2-table-section"><h4>${icon('table')} <lang class="lang_choose_a_table">Choose a table</lang></h4><div class="kv2-choices kv2-seat-grid">${[...state.floor].sort((a, b) => Number(available(b)) - Number(available(a))).map((t) => `<label class="kv2-seat ${!available(t) ? 'occupied' : ''}"><input type="radio" name="table" value="${esc(t.id)}" ${tableId === t.id && available(t) ? 'checked' : ''} ${!available(t) ? 'disabled' : ''}>${icon('table')}<strong>${esc(t.tableorder_value)}</strong><small>${esc(seatLabel(t))}</small></label>`).join('')}</div><label>Other table number<input name="custom" maxlength="30" placeholder="For example, Garden 2" data-t-placeholder="lang_for_example_garden_2"></label></div>`}<div class="kv2-guest-section"><h4>${icon('guests')} <lang class="lang_kot_workspace_covers">Number of guests</lang></h4>${takeaway ? '' : `<div class="kv2-choices kv2-guest-grid">${[1, 2, 3, 4, 5, 6, 8, 10].map((n) => `<button type="button" data-guests="${n}" aria-pressed="false">${icon('guests')}<strong>${n}</strong></button>`).join('')}</div>`}<label>${guestsRequired ? PosnicPro.i18n.t('lang_kot_workspace_covers', 'Number of guests') : PosnicPro.i18n.t('lang_guests_optional', 'Guests (optional)')}<input name="guests" inputmode="numeric" type="number" value="" min="${guestsRequired ? 1 : 0}" max="1000" ${guestsRequired ? 'required' : ''}></label></div></div>`,

            async (form) => {
                // A second tab can save a draft while the table or custom order is being checked.
                // Never apply a delayed reply to a different operator, route or seating choice.
                function checkSelection() {
                    if (!sameContext() || !modal.open || !modal.isConnected)
                        throw new Error('Branch or user changed. Reopen Table orders before continuing.');
                    if (!sameDraft()) throw new Error(draftConflictMessage());
                    const current = new FormData(modal.querySelector('form'));
                    if (['table', 'custom', 'guests'].some(key => current.get(key) !== form.get(key)))
                        throw new Error(P.i18n.t('lang_review_changes','Review changes') + ' · ' +
                            P.i18n.t('lang_desktop_retry','Try again'));
                }
                checkSelection();
                let t = free.find((t) => t.id === form.get('table'));
                const
                    custom = String(form.get('custom') || '').trim();
                if (!takeaway && (tableRequired || lostSelection) && !t && !custom) throw new Error('Choose a table or enter its number.');
                if (guestsRequired && (!Number.isInteger(Number(form.get('guests'))) || Number(form.get('guests')) < 1)) throw new Error('Enter the number of guests.');
                if (custom.toUpperCase() === 'TA') throw new Error('Use Takeaway for an order to go.');
                if (!takeaway && (t || custom)) {
                    const floor = await api('get', 'captain/v1/tables', { branchId: branch() });
                    checkSelection();
                    state.floor = floor.tables || [];
                    const name = custom || t?.tableorder_value;
                    const current = state.floor.find(row => custom
                        ? String(row.tableorder_value).trim().toLowerCase() === custom.toLowerCase()
                        : String(row.id) === String(t?.id));
                    if ((current && (current.status !== 'available' || current.closing)) || (!custom && !current)) {
                        lostSelection = true;
                        const lost = [...modal.querySelectorAll('[name=table]')].find(input => input.value === String(current?.id || t?.id));
                        if (lost) {
                            lost.checked = false;
                            lost.disabled = true;
                            showParty();
                            lost.closest('label').classList.add('occupied');
                            lost.closest('label').querySelector('small').textContent = P.i18n.t('lang_unavailable','Unavailable');
                        }
                        const other = modal.querySelector('[name=custom]');
                        if (!custom) other.value = '';
                        other.focus();
                        other.select();
                        throw new Error(`Table ${name} is no longer available. Choose another table.`);
                    }
                    if (current?.max_capacity && Number(form.get('guests')) > current.max_capacity)
                        throw new Error(P.i18n.t('lang_table_capacity','Seat capacity') + ' · ' + current.max_capacity);
                    if (floor.guestsRequired && !(Number(form.get('guests')) > 0))
                        throw new Error('Enter the number of guests.');
                    if (custom && !current) {
                        const orders = await api('get', 'sales', { page: 1, limit: 1, filters: JSON.stringify({
                            table_number: custom, sale_process: 'KOT',
                            payment_status: { $nin: ['Paid', 'Cancelled'] },
                            order_state: { $nin: ['rejected', 'cancelled'] },
                        }) });
                        checkSelection();
                        if (orders.list?.some(order => String(order.table_number).trim().toLowerCase() === custom.toLowerCase()))
                            throw new Error(`Table ${name} already has an open order. Choose another table.`);
                    }
                    t = current || (custom ? null : t);
                }
                state.sale = null;
                state.selected = null;
                const seating = {
                    saleId: null,
                    table: custom || t?.tableorder_value || '',
                    tableId: t?.id || '',
                    guests: Number(form.get('guests')),
                    dineType: takeaway ? 'Take away' : 'Dine-in',
                };
                if (movingDraft) {
                    Object.assign(movingDraft, seating, { key: id() });
                    delete movingDraft.tableConflict;
                    persist();
                    render();
                } else {
                    startDraft(seating);
                    const search = root()?.querySelector('#kv2-search');
                    modal.addEventListener('close', () => {
                        if (search?.isConnected && active === scopeKey() && route === location.hash) search.focus();
                    }, { once: true });
                }
            },
            PosnicPro.i18n.t('lang_next', 'Next'),
            movingDraft || null,
        );
        modal.classList.add('kv2-seating-dialog');
        if (confirmedGuests) modal.querySelector('[name=guests]').value = confirmedGuests;
        if (selected?.max_capacity && confirmedGuests > selected.max_capacity)
            modal.querySelector('[role=alert]').textContent = P.i18n.t('lang_table_capacity','Seat capacity') + ' · ' + selected.max_capacity;
        if (tableId) {
            if (modal.querySelector('[name=table]:checked')) modal.querySelector('[name=guests]').focus();
            else modal.querySelector('[role=alert]').textContent = P.i18n.t('lang_unavailable','Unavailable') +
                ' · ' + P.i18n.t('lang_choose_a_table','Choose a table');
        }
        if (movingDraft) {
            modal.querySelector('h3').textContent = 'Change table';
            modal.querySelector('[name=guests]').value = movingDraft.guests || 0;
        }
        const guests = modal.querySelector('[name=guests]');
        const capacities = new Map(free.filter(table => table.max_capacity).map(table => [String(table.id),table.max_capacity]));
        const seats = [...modal.querySelectorAll('[name=table]')].filter(field => capacities.has(field.value));
        function showParty() {
            const count = guests.valueAsNumber;
            modal.querySelectorAll('[data-guests]').forEach(button => {
                const pressed = Number(button.dataset.guests) === count;
                button.classList.toggle('primary', pressed);
                button.setAttribute('aria-pressed', String(pressed));
            });
            let warning = '';
            for (const field of seats) {
                const over = !field.disabled && count > capacities.get(field.value);
                field.closest('label').classList.toggle('kv2-over-capacity', over);
                if (over && field.checked)
                    warning = P.i18n.t('lang_table_max_capacity','Maximum seats') + ' · ' +
                        floorLocale().numbers.format(capacities.get(field.value));
            }
            guests.setCustomValidity(warning);
            if (warning) guests.setAttribute('aria-invalid','true');
            else guests.removeAttribute('aria-invalid');
        }
        modal.addEventListener('click', event => {
            const button = event.target.closest('[data-guests]');
            if (!button) return;
            guests.value = button.dataset.guests;
            showParty();
        });
        guests.addEventListener('input', showParty);
        showParty();
        if (movingDraft) {
            // Focus a known fit without selecting or submitting it. Do not leave
            // the operator in the free-text override with the headings scrolled away.
            const fit = seats.find(field => !field.disabled && field.value !== String(movingDraft.tableId) &&
                capacities.get(field.value) >= guests.valueAsNumber);
            if (fit) {
                fit.focus({preventScroll:true});
                const grid = fit.closest('.kv2-seat-grid');
                if (grid) grid.scrollTop = Math.max(0,fit.closest('label').getBoundingClientRect().top -
                    grid.getBoundingClientRect().top + grid.scrollTop - 4);
                modal.querySelector('section').scrollTop = 0;
            }
        }
        modal
            .querySelector('[name=custom]')
            ?.addEventListener('input', () => {
                modal.querySelectorAll('[name=table]').forEach((v) => (v.checked = false));
                showParty();
            });
        modal
            .querySelectorAll('[name=table]')
            .forEach((v) =>
                v.addEventListener('change', () => {
                    modal.querySelector('[name=custom]').value = '';
                    if (lostSelection) modal.querySelector('[role=alert]').textContent = '';
                    showParty();
                }),
            );
        return modal;
    }
    function floorReviewContext(sale, trigger) {
        const scope = scopeKey(), route = location.hash, user = P.local.get('userid');
        const valid = () => state.sale === sale && !state.draft && trigger.isConnected &&
            scopeKey() === scope && location.hash === route && P.local.get('userid') === user &&
            (!P.aclLoaded?.() || (P.checkAccess('sales','read') && P.checkAccess('sales','write')));
        const finish = success => {
            if (success) P.restaurantFeedback?.play('cancelled');
            run(async () => {
                const restore = document.activeElement === trigger;
                await refresh();
                if (!restore || location.hash !== route || scopeKey() !== scope ||
                    document.activeElement !== document.body) return;
                const retry = String(state.sale?._id) === String(sale._id) &&
                    root()?.querySelector('.kv2-order [data-action="actions"]');
                (retry || root()?.querySelector('[data-action="refresh"]'))?.focus();
            });
        };
        return {valid, finish};
    }
    function reviewFloorCancellation(sale, trigger, context, reason) {
        const {valid, finish} = context;
        const options = {reasons:cancellationReasons(), appendTemplate, requireReason:true,
            canCancel: () => {
                try { return ownsRound(null); }
                catch (_) { return false; }
            }
        };
        if (!P.kothistory?.cancel || !valid() || P.kothistory.viewLoading ||
            document.getElementById('kot-history-detail'))
            throw new Error(P.i18n.t('lang_unavailable','Unavailable'));
        if (reason === undefined) return P.kothistory.cancel(sale._id, trigger, valid, finish, options);
        // Keep the exact revision used to decide that the basket would be empty.
        // A late addition must invalidate consent, never expand its scope.
        if (!sale.order_revision || !(Date.parse(sale.order_revision)>0))
            throw new Error(P.i18n.t('lang_refresh_orders','Refresh orders'));
        P.kothistory.showHistoryTicket(sale, trigger, valid, {refresh:finish,options:{...options,reason}});
    }
    async function approveReduction(modal, sale, line, qty, valid) {
        if (P._pendingApproval || !P.requireManagerApproval)
            throw new Error(P.i18n.t('lang_needs_manager_approval','Needs manager approval'));
        // A native modal makes Bootstrap's approval prompt inert. Suspend only
        // this editor, retaining its values until approval has been decided.
        const manager = $('#manager_pin_modal');
        manager.one('shown.bs.modal.reduction',()=>manager.find('#manager_pin_input').trigger('focus'));
        modal.setAttribute('data-awaiting-manager','');
        modal.close();
        try {
            const approval = await new Promise((yes,no) => {
                const deny = () => no(new Error(P.i18n.t('lang_needs_manager_approval','Needs manager approval')));
                P.requireManagerApproval('void_sale', {
                    saleId:sale._id,
                    prompt:[P.i18n.t('lang_manager_approval','Manager approval'),sale.sales_id || sale._id,
                        line.name, line.quantity + ' → ' + qty].join(' · '),
                }, result=>result?.approval_token ? yes(result.approval_token) : deny(), deny);
            });
            return approval;
        } finally {
            manager.off('shown.bs.modal.reduction');
            // Finish the dismissal event before another native dialog can
            // receive the same Escape. Approval may precede Bootstrap hidden.
            if (manager.is(':visible')) await new Promise(done=>manager.one('hidden.bs.modal.reduction',done));
            if (manager.length) await new Promise(done=>setTimeout(done,0));
            modal.removeAttribute('data-awaiting-manager');
            if (valid()) {
                modal.showModal();
                modal.querySelector('[name=reason]').focus();
            } else modal.remove();
        }
    }
    function editLine(trigger, cancelling = false) {
        const lineId = trigger.dataset.line;
        const sale = state.sale,
            line = sale.restaurant_details.rounds.flatMap((r) => r.items).find((l) => l.id === lineId),
            original = originalLine(sale, line);
        if (!original) throw new Error('Refresh the order before editing.');
        const context = floorReviewContext(sale,trigger);
        const t = (key,fallback)=>P.i18n.t(key,fallback);
        const save = t('lang_save_changes','Save changes');
        const format = P.kot.tableFormat(sale);
        const rounds = sale.restaurant_details.rounds;
        const latest = latestAdditions(rounds).get(line.line_key);
        const earlier = latest && latest.line !== line;
        const minimum = earlier ? line.quantity : line.served;
        const validQuantity = qty => Number.isFinite(qty) && qty >= minimum && (!cancelling || qty < line.quantity);
        // Compare the editable snapshot, including browser newline normalization.
        // A reason alone is not a kitchen amendment.
        const initialNote = String(line.note ?? '').replace(/\r\n?/g,'\n');
        const unchanged = (qty,note) => !cancelling && qty === Number(line.quantity) && note === initialNote;
        const shared = rounds.flatMap((round,i) => round.items.some(item =>
            item.line_key === line.line_key && item.quantity > 0) ? ['KOT ' + (i+1)] : []);
        const invalidQuantity = t('lang_enter_a_valid_quantity','Enter a valid quantity.');
        const modal = dialog(
            (cancelling ? t('lang_cancel_item','Cancel item:') : t('lang_edit_title','Edit')) + ' ' + line.name,
            '<label>' + esc(t('lang_quantity','Quantity')) + ' · <bdi dir="ltr" data-quantity-change></bdi>' +
            '<input name="qty" type="text" inputmode="decimal" dir="ltr" required value="' +
            esc(format.quantity(cancelling ? line.served : line.quantity)) + '"></label>' +
            '<div data-dish-error aria-live="polite" hidden></div>' +
            '<strong role="status" data-last-dish hidden></strong>' + spiceSummary(line,original) +
            (cancelling ? '' : '<label>' + esc(t('lang_kot_workspace_note','Kitchen note')) +
                (shared.length>1 ? '<span data-note-scope> · <bdi>' + shared.join(' + ') + '</bdi></span>' : '') +
                '<textarea name="note" dir="auto" maxlength="500"></textarea></label>' +
                noteTemplates(savedSpice(line,original) ? ['No onion','Less oil'] : ['No onion','Less spicy','Less oil'])) +
            '<details class="kv2-note-templates" data-reason-panel><summary>' +
            esc(t('lang_reason_for_change','Reason for this change')) + '</summary>' +
            '<label><span data-reason-label></span><textarea name="reason" dir="auto" maxlength="200"></textarea></label>' +
            '<details class="kv2-note-templates"><summary>' + esc(t('lang_template','Template')) +
            '</summary>' + templates(cancellationReasons(), 'reason') + '</details></details>',
            async (f) => {
                if (!context.valid()) throw new Error(t('lang_unavailable','Unavailable'));
                const qty = format.read(f.get('qty'),true),
                    note = cancelling ? line.note : String(f.get('note'));
                if (!validQuantity(qty)) throw new Error(invalidQuantity);
                if (unchanged(qty,note)) {
                    if (String(f.get('reason')).trim())
                        throw new Error(t('lang_no_changes_to_save','No changes to save.'));
                    return;
                }
                if (qty > line.quantity) {
                    addLine({
                        ...repeatedDish(original,line,Number((qty - line.quantity).toFixed(12))),
                        item_description: note,
                    });
                    return;
                }
                if (qty < line.quantity && !String(f.get('reason')).trim())
                    throw new Error(t('lang_a_reason_is_required','A reason is required'));
                const items = sale.items
                    .map((i) => {
                        const edit = P.kot.editLine(i);
                        if (i === original) {
                            edit.quantity = Number((Number(i.item_quantity) - (line.quantity - qty)).toFixed(12));
                            edit.item_description = note;
                        }
                        return edit;
                    })
                    .filter((l) => l.quantity > 0);
                if (!items.length) {
                    reviewFloorCancellation(sale,trigger,context,String(f.get('reason')));
                    return;
                }
                const payload = {...P.kotWorkspace.editPayload(sale, items),change_reason:f.get('reason')};
                if (qty < line.quantity && !P.posCan('void_sale')) {
                    payload.approval_token = await approveReduction(modal,sale,line,qty,context.valid);
                    if (!context.valid()) return;
                }
                let saved = false;
                try {
                    await api('post', 'sales/updateOrder',payload);
                    saved = true;
                } catch (error) {
                    if (error.message !== 'order_changed') throw error;
                }
                // Once the write is accepted, neither a printer error nor a
                // failed read may offer the previous edit for submission again.
                modal.close();
                if (!context.valid()) return;
                if (saved) {
                    try { P.kotPrint?.afterSave(sale._id); }
                    catch { P.alert('error',t('lang_kot_print_failed','Could not print the KOT.')); }
                } else P.alert('error',t('lang_the_sale_changed_review_it_before_clearing','The sale changed. Review it before clearing.'));
                const restore = document.activeElement === trigger || document.activeElement === document.body;
                try {
                    await refresh();
                } catch {
                    if (context.valid()) {
                        P.alert('error',(saved ? t('lang_saved','Saved.') + ' ' : '') +
                            t('lang_refresh_failed_try_again','Refresh failed. Try again.'));
                        if (restore) root()?.querySelector('[data-action="refresh"]')?.focus();
                    }
                    return;
                }
                if (!restore || document.activeElement !== document.body || String(state.sale?._id) !== String(sale._id)) return;
                const retry = Array.from(root().querySelectorAll('.kv2-order [data-action="editLine"]'))
                    .find(button=>button.dataset.line === lineId);
                if (!retry && saved && qty === 0 && shared.length > 1) {
                    // After a full reduction the old action no longer exists. Return to
                    // the surviving round for this bill line, never another Cancel button.
                    const remaining = latestAdditions(state.sale.restaurant_details?.rounds || []).get(line.line_key);
                    const row = remaining && Array.from(root().querySelectorAll('.kv2-order [data-action=editLine]'))
                        .find(node=>node.dataset.line===remaining.line.id)?.closest('.kv2-line');
                    const header = roundHeader(row);
                    if (header) {
                        header.tabIndex = -1;
                        header.focus({preventScroll:true});
                        header.scrollIntoView?.({block:'center',inline:'nearest'});
                        return;
                    }
                }
                (retry || root().querySelector('.kv2-order [data-action="actions"]'))?.focus();
            },
            save,
        );
        if (shared.length > 1) {
            const current = document.createElement('bdi');
            current.textContent = 'KOT ' + (rounds.findIndex(round => round.items.includes(line)) + 1);
            modal.querySelector('.kv2-action-context').append(' · ',current);
        }
        const quantity = modal.querySelector('[name=qty]');
        const kitchenNote = modal.querySelector('[name=note]');
        const scopeLabel = modal.querySelector('[data-note-scope]');
        if (kitchenNote) kitchenNote.value = initialNote;
        const warning = modal.querySelector('[data-last-dish]');
        const error = modal.querySelector('[data-dish-error]');
        error.id = modal.getAttribute('aria-labelledby') + '-quantity-error';
        quantity.setAttribute('aria-describedby',error.id);
        modal.querySelector('footer [data-close]').textContent = t('lang_back','Back');
        const panel = modal.querySelector('[data-reason-panel]');
        const reason = panel.querySelector('[name=reason]');
        const updateImpact = () => {
            const next = format.read(quantity.value,true);
            const valid = validQuantity(next);
            quantity.setCustomValidity(valid ? '' : invalidQuantity);
            quantity.setAttribute('aria-invalid',String(!valid));
            error.hidden = valid;
            error.textContent = valid ? '' : invalidQuantity;
            if (!valid) {
                const range = document.createElement('bdi');
                range.dir = 'ltr';
                // Isolate each operand so RTL labels cannot reverse the inequality.
                const operand = value => {
                    const term = document.createElement('bdi');
                    term.textContent = value;
                    return term;
                };
                range.append(operand(format.quantity(minimum)), ' ≤ ', operand(t('lang_quantity','Quantity')),
                    cancelling ? ' < ' : ' ≤ ', operand(format.quantity(cancelling ? line.quantity : 100000)));
                error.append(' ',range);
                if (earlier && next < line.quantity)
                    error.append(' ',latest.line.remaining > 0 ? t('lang_cancel_item_action','Cancel item') :
                        t('lang_kot_workspace_served','Served'),' · KOT ' + latest.number);
            }
            const reducing = cancelling || (valid && next < line.quantity);
            modal.querySelector('[data-quantity-change]').textContent =
                format.quantity(line.quantity) + (valid && next !== Number(line.quantity) ? ' → ' + format.quantity(next) : '');
            if (reducing || reason.value) panel.open = true;
            else if (reason.required) panel.open = false;
            panel.querySelector('summary').hidden = reducing;
            reason.required = reducing;
            panel.querySelector('[data-reason-label]').textContent = reducing ?
                t('lang_reason_required','Reason (required)') : t('lang_note_reason','Note / reason');
            const last = next === 0 && valid && Number(original.item_quantity) === Number(line.quantity) &&
                !sale.items.some(i=>i!==original && Number(i.item_quantity)>0);
            warning.hidden = !last;
            warning.textContent = last ? t('lang_cancel_whole_order','Cancel the whole order') + ' · ' + (sale.sales_id || sale._id) : '';
            if (scopeLabel) scopeLabel.hidden = valid && next > line.quantity;
            modal.querySelector('[type=submit]').textContent = unchanged(next,kitchenNote?.value) ?
                t('lang_done','Done') : last ? t('lang_review_change','Review change') :
                !cancelling && valid && next > line.quantity ? t('lang_review_before_sending','Review before sending') : save;
        };
        quantity.addEventListener('keydown',event=>{
            if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
                !['ArrowUp','ArrowDown','+','-'].includes(event.key)) return;
            event.preventDefault();
            const next = format.read(quantity.value,true) + (event.key==='ArrowUp' || event.key==='+' ? 1 : -1);
            if (next >= line.served && next <= 100000) {
                quantity.value = format.quantity(next);
                updateImpact();
            }
        });
        quantity.addEventListener('input',updateImpact);
        kitchenNote?.addEventListener('input',updateImpact);
        updateImpact();
    }
    const hasBalance = sale => sale.partial_check === true && Number(sale.payment_pending) > 0;
    function orderTotal(sale) {
        if (!hasBalance(sale)) return '<small><lang class="lang_total_title">Total</lang></small><strong>' +
            esc(money(sale.sales_total)) + '</strong>';
        return '<small>' + esc(P.i18n.t('lang_captain_remaining_balance', 'Remaining balance')) +
            '</small><strong><bdi translate="no">' + esc(money(sale.payment_pending)) + '</bdi></strong>';
    }
    function billSummary(sale) {
        const row = (label, amount, charge = false) => (charge ? '<p data-bill-charge>' : '<p>') + '<span><bdi>' + esc(label) + '</bdi></span> <b><bdi translate="no">' +
            esc(money(amount,sale)) + '</bdi></b></p>';
        const discount = Number(sale.discount || 0) + Number(sale.sale_extra_discount || 0);
        const rounding = Number(sale.round_off ?? sale.sales_round_off ?? 0);
        return row(P.i18n.t('lang_subtotal','Subtotal'),sale.sales_sub_total ?? sale.subtotal ?? 0) +
            taxBreakdown(sale,row) +
            (sale.charges || []).map(charge => row(charge.name +
                (charge.source === 'room' && Number(charge.percent) > 0 ?
                    ' (' + P.kot.tableFormat(sale).quantity(charge.percent) + '%)' : ''),charge.amount,true)).join('') +
            (discount ? row(P.i18n.t('lang_discount_title','Discount'),discount) : '') +
            (rounding ? row(P.i18n.t('lang_rounding','Rounding'),rounding) : '') +
            (hasBalance(sale) ? row(P.i18n.t('lang_total_title','Total'),sale.sales_total) +
                row(P.i18n.t('lang_paid','Paid'),sale.paid_amount) : '');
    }
    function taxBreakdown(sale,row) {
        const groups = new Map();
        const tax = P.i18n.t('lang_module_tax','Tax');
        for (const line of sale.items || []) {
            const amount = Number(line.tax_amount ?? line.item_tax ?? 0);
            if (!Number.isFinite(amount) || !amount) continue;
            const rate = Number(line.tax_rate ?? line.tax ?? line.item_tax_rate);
            const fields = (Array.isArray(line.tax_fields) ? line.tax_fields : []).map(t => ({name:String(t.tax_name || ''),rate:Number(t.tax_value ?? t.tax)})).filter(t => t.name && Number.isFinite(t.rate) && t.rate > 0);
            const totalRate = fields.reduce((sum, t) => sum + t.rate, 0);
            if (fields.length > 1 && Number.isFinite(rate) && Math.abs(totalRate - rate) < .001) {
                let allocated = 0;
                fields.forEach((t, i) => {
                    const part = i === fields.length - 1 ? amount - allocated : Math.round(amount * t.rate / totalRate * 100) / 100;
                    allocated += part;
                    const label = t.name + ' (' + t.rate + '%)';
                    groups.set(label, (groups.get(label) || 0) + part);
                });
                continue;
            }
            const name = String(line.tax_name || tax) + (Number.isFinite(rate) && rate > 0 ? ' (' + rate + '%)' : '');
            groups.set(name, (groups.get(name) || 0) + amount);
        }
        for (const charge of sale.charges || []) {
            if (Number(charge.tax_amount) > 0) {
                const name = String(charge.tax_name || tax) + ' · ' + charge.name;
                groups.set(name, (groups.get(name) || 0) + Number(charge.tax_amount));
            }
        }
        const total = Number(sale.tax || 0);
        const parts = [...groups];
        // One rate already explains the whole tax. Avoid showing the same amount twice.
        if (parts.length === 1 && Math.abs(parts[0][1] - total) < 1e-8) {
            const [name] = parts[0];
            return row(name === tax || name.startsWith(tax + ' (') || name.startsWith(tax + ' · ') ? name : tax + ' · ' + name,total);
        }
        return row(tax,total) + parts.map(([name, amount]) =>
            `<p class="kv2-tax-detail"><span><bdi>${esc(name)}</bdi></span><b><bdi translate="no">${esc(money(amount,sale))}</bdi></b></p>`).join('');
    }
    function chargesEnabled() {
        try { return JSON.parse(P.local.get('general_settings') || '{}').custom_charges_enable === true; }
        catch (_) { return false; }
    }
    const editableCharges = sale => (sale.charges || []).filter(c => !['outlet','parcel'].includes(c.source));
    function canEditCharges(sale) {
        return !sale.captain_transfer_allocation && (chargesEnabled() || editableCharges(sale).length > 0);
    }
    async function charges() {
        const sale = state.sale, scope = scopeKey(), route = location.hash;
        const current = () => state.sale === sale && scopeKey() === scope && location.hash === route;
        if (!canEditCharges(sale)) return;
        const list = editableCharges(sale);
        const format = P.kot.tableFormat(sale);
        const t = (key, fallback) => P.i18n.t(key, fallback);
        const label = (key, fallback) => esc(t(key,fallback));
        const taxes = await api('get','setting/getTaxAjaxList',{chargeDefault:'1',expectedBranch:branch()});
        if (!current()) return;
        const tax = taxes.chargeDefault;
        const rate = Number(tax?.rate);
        const validRate = Number.isFinite(rate) && rate > 0;
        const taxLabel = validRate ? (tax.name || t('lang_module_tax','Tax')) + ' (' + format.quantity(rate) + '%)' :
            t('lang_apply_default_tax','Apply default tax');
        const row = (charge = {}, index = -1) => {
            const room = charge.source === 'room';
            return `<div class="kv2-charge-row" data-index="${index}" ${room ? 'data-room-charge' : ''}>
                <label>${label('lang_name_title','Name')}<input name="charge-name" dir="auto" maxlength="60" required value="${esc(charge.name || '')}"></label>
                <label>${label('lang_amount_title','Amount')} <bdi>${esc(format.currency)}</bdi>
                    <input name="charge-amount" type="text" dir="ltr" inputmode="decimal" required value="${charge.amount ? esc(format.quantity(charge.amount)) : ''}"></label>
                <label>${label('lang_module_tax','Tax')}<select name="charge-tax">
                    <option value="no">${label('lang_no_tax','No tax')}</option>
                    ${validRate || charge.taxed ? `<option value="yes" ${charge.taxed ? 'selected' : ''}>${esc(taxLabel)}</option>` : ''}
                </select></label>
                <button type="button" data-remove-charge>${label('lang_remove','Remove')}</button>
                <output dir="auto"></output>
            </div>`;
        };
        const read = el => {
            const original = list[Number(el.dataset.index)];
            if (el.hasAttribute('data-room-charge')) return original;
            const name = el.querySelector('[name=charge-name]').value.trim();
            const amount = format.readCharge(el.querySelector('[name=charge-amount]').value);
            const taxed = el.querySelector('[name=charge-tax]').value === 'yes';
            if (original && original.name === name && Number(original.amount) === amount &&
                !!original.taxed === taxed) return original;
            return {name,amount,taxed,tax_name:taxed ? tax?.name : '',
                tax_amount:taxed ? Math.round(amount * rate) / 100 : 0,source:'manual'};
        };
        const invalid = (el,message) => {
            el.setAttribute('aria-invalid','true');
            el.setAttribute('aria-describedby','kv2-charge-error');
            el.focus();
            el.select?.();
            throw new Error(message);
        };
        const d = dialog(t('lang_additional_charges','Additional charges'),
            `<div class="kv2-charge-list">${list.map(row).join('')}</div>
             <button type="button" data-add-charge>${label('lang_add_charge','Add charge')}</button>`,
            async (_, modal) => {
                if (!current()) throw new Error(draftChanged());
                const values = [...modal.querySelectorAll('.kv2-charge-row')].map(el => {
                    const value = read(el);
                    if (value === list[Number(el.dataset.index)]) return value;
                    if (!value.name) invalid(el.querySelector('[name=charge-name]'),t('lang_enter_name','Enter a name.'));
                    if (!Number.isFinite(value.amount))
                        invalid(el.querySelector('[name=charge-amount]'),t('lang_enter_a_valid_amount','Enter a valid amount.'));
                    if (value.taxed && !validRate)
                        invalid(el.querySelector('select'),t('lang_invoice_tax_unavailable','Saved tax unavailable. Choose a current rate.'));
                    return value;
                });
                await api('post', 'sales/updateOrder', {...P.kotWorkspace.editPayload(sale, sale.items.map(l => P.kot.editLine(l))),charges:values});
                if (!current()) return;
                await refresh();
                modal.addEventListener('close', () => {
                    if (scopeKey() !== scope || location.hash !== route || !state.sale ||
                        String(state.sale._id) !== String(sale._id) || document.querySelector('dialog[open]')) return;
                    const summary = root()?.querySelector('.kv2-order .kv2-breakdown');
                    if (!summary) return;
                    summary.open = true;
                    summary.scrollTop = 0;
                    summary.querySelector('summary').focus();
                    summary.scrollIntoView?.({block:'center',inline:'nearest'});
                    const charges = summary.querySelectorAll('[data-bill-charge]');
                    const changed = values.findLast?.(value => !list.includes(value));
                    const row = changed && [...charges].find(el => el.querySelector('span').textContent === changed.name);
                    (row || charges[charges.length - 1])?.scrollIntoView?.({block:'nearest',inline:'nearest'});
                }, {once:true});
            }, t('lang_save_title','Save'), sale);
        d.classList.add('kv2-charge-dialog');
        d.querySelector('[role=alert]').id = 'kv2-charge-error';
        d.querySelectorAll('[data-room-charge] input, [data-room-charge] select').forEach(el => el.disabled = true);
        const add = d.querySelector('[data-add-charge]');
        const update = el => {
            const value = read(el);
            const output = el.querySelector('output');
            const saved = value === list[Number(el.dataset.index)];
            const yes = el.querySelector('option[value=yes]');
            if (yes) yes.textContent = saved && value.taxed ? value.tax_name || t('lang_module_tax','Tax') : taxLabel;
            output.hidden = !value.taxed;
            output.replaceChildren();
            if (value.taxed && !saved && !validRate) {
                output.textContent = t('lang_invoice_tax_unavailable','Saved tax unavailable. Choose a current rate.');
            } else if (value.taxed && Number.isFinite(value.tax_amount)) {
                const amount = document.createElement('bdi');
                amount.dir = 'ltr';
                amount.textContent = format.money(value.tax_amount);
                output.append(t('lang_tax_amount','Tax amount') + ' · ', amount);
            }
            el.querySelector('[data-remove-charge]').setAttribute('aria-label',
                t('lang_remove','Remove') + (value.name ? ' · ' + value.name : ''));
        };
        const syncAdd = () => {
            add.hidden = !chargesEnabled();
            add.disabled = d.querySelectorAll('.kv2-charge-row:not([data-room-charge])').length >= 20;
        };
        d.querySelectorAll('.kv2-charge-row').forEach(update);
        syncAdd();
        d.querySelector('footer [data-close]').textContent = t('lang_close_title','Close');
        add.onclick = () => {
            if (add.hidden || add.disabled) return;
            d.querySelector('.kv2-charge-list').insertAdjacentHTML('beforeend',row());
            const last = d.querySelector('.kv2-charge-row:last-child');
            update(last);
            syncAdd();
            last.querySelector('input').focus();
        };
        d.addEventListener('input', e => {
            const el = e.target.closest('.kv2-charge-row');
            if (!el) return;
            el.querySelectorAll('[aria-invalid]').forEach(field => {
                field.removeAttribute('aria-invalid');
                field.removeAttribute('aria-describedby');
            });
            d.querySelector('[role=alert]').textContent = '';
            update(el);
        });
        d.addEventListener('click', e => {
            const el = e.target.closest('[data-remove-charge]')?.closest('.kv2-charge-row');
            if (!el) return;
            const neighbour = el.nextElementSibling || el.previousElementSibling;
            el.remove();
            syncAdd();
            (neighbour?.querySelector('input:not(:disabled),button') || (add.hidden ? d.querySelector('[type=submit]') : add)).focus();
        });
        if (!list.length) add.click();
        else d.querySelector('.kv2-charge-row :is(input,button):not(:disabled)')?.focus();
    }
    function editKitchenNotes(sale) {
        const scope = scopeKey(), route = location.hash;
        const current = () => scopeKey() === scope && location.hash === route &&
            state.sale?._id === sale._id && !state.draft;
        return P.kotWorkspace.notes(sale._id, {
            current,
            reload: () => refresh(),
            saved() {
                if (!current() || document.querySelector('dialog[open]')) return;
                const panel = root()?.querySelector('.kv2-breakdown');
                if (!panel) return;
                panel.open = true;
                const action = panel.querySelector('[data-action=notes]');
                action?.focus();
                if (action && action.getBoundingClientRect().bottom + panel.scrollTop + 5 <=
                    panel.getBoundingClientRect().bottom) panel.scrollTop = 0;
            }
        });
    }
    function discount() {
        const s = state.sale, scope = scopeKey(), route = location.hash;
        const format = P.kot.tableFormat(s);
        const t = (key, fallback) => P.i18n.t(key, fallback);
        const label = (key, fallback) => esc(t(key, fallback));
        const existing = Number(s.extra_discount) > 0;
        const percent = !existing || ['percent','percentage'].includes(s.extra_discount_type);
        const reasons = [t('lang_kot_manager_approved','Manager approved'),
            t('lang_kot_customer_loyalty','Customer loyalty'), t('lang_kot_service_delay','Service delay')];
        const d = dialog(
            t('lang_discount_title','Discount'),
            `<label>${label('lang_type_title','Type')}<select name="type"><option value="percent" ${percent ? 'selected' : ''}>${label('lang_percentages','Percentage')} (%)</option><option value="amount" ${percent ? '' : 'selected'}>${label('lang_amount_title','Amount')} · ${esc(format.currency)}</option></select></label>` +
            `<label>${label('lang_discount_title','Discount')} <bdi data-unit></bdi><input name="amount" inputmode="decimal" autocomplete="off" required value="${existing ? esc(format.quantity(s.extra_discount)) : ''}"></label>` +
            (existing ? `<button type="button" data-clear-discount>${label('lang_clear_discount','Clear discount')}</button>` : '') +
            `<label>${label('lang_reason_required','Reason (required)')}<textarea name="reason" dir="auto" maxlength="200" required>${esc(s.discount_description || '')}</textarea></label>` +
            `<details class="kv2-note-templates"><summary>${label('lang_template','Template')}</summary>${templates(reasons,'reason')}</details>`,
            async (f, modal, submitter) => {
                if (state.sale !== s || scopeKey() !== scope || location.hash !== route) return;
                const isPercent = f.get('type') === 'percent';
                const amount = format.readDiscount(f.get('amount'), isPercent);
                const reason = f.get('reason').trim();
                const invalid = (name, message) => {
                    const field = modal.querySelector('[name='+name+']');
                    field.setAttribute('aria-invalid','true');
                    field.setAttribute('aria-describedby','kv2-discount-error');
                    field.focus();
                    field.select();
                    throw new Error(message);
                };
                if (!Number.isFinite(amount) || (!existing && amount === 0))
                    invalid('amount', isPercent ? t('lang_sl_invalid_percent','Enter a percentage above 0 and up to 100 with at most two decimal places.') :
                        t('lang_enter_a_valid_amount','Enter a valid amount.'));
                if (!reason) invalid('reason', t('lang_a_reason_is_required','A reason is required'));
                await api('post', 'sales/updateOrder', {
                    ...P.kotWorkspace.editPayload(s, s.items.map(l => P.kot.editLine(l))),
                    extra_discount_type: f.get('type'),
                    extra_discount: amount,
                    discount_description: reason,
                });
                if (scopeKey() !== scope || location.hash !== route || state.sale !== s) return;
                // From here the write is confirmed. A read or printer failure
                // must never return the cashier to a submittable discount.
                const current = () => scopeKey() === scope && location.hash === route && state.selected === s._id;
                const savedNotice = message => notify(t('lang_saved_2','Saved') + ' · ' + message);
                modal.addEventListener('close', () => {
                    if (scopeKey() === scope && location.hash === route && state.sale?._id === s._id &&
                        !document.querySelector('dialog[open]')) root()?.querySelector('.kv2-order [data-action=discount]')?.focus();
                }, {once:true});
                try { await refresh(); }
                catch (_) {
                    if (current()) savedNotice(t('lang_refresh_failed_try_again','Refresh failed. Try again.'));
                    return;
                }
                if (!submitter?.hasAttribute('data-save-print') || !current()) return;
                const ticket = state.sale;
                const beforeDispatch = () => {
                    if (!current() || !ticket || ticket === s || ticket !== state.sale || ticket._id !== s._id ||
                        Number(ticket.extra_discount) !== amount ||
                        (amount && (['percent','percentage'].includes(ticket.extra_discount_type) !== isPercent ||
                            ticket.discount_description !== reason))) throw new Error('Ticket changed');
                };
                try {
                    beforeDispatch();
                    await P.receiptDesigner.printSale(ticket, undefined, true, {
                        preserveWorkspace:true, propagateFailure:true, beforeDispatch,
                    });
                } catch (error) {
                    if (current()) savedNotice(error.code === 'PARTIAL_RECEIPT'
                        ? t('lang_check_printers','Check printers') : t('lang_print_failed','Print failed'));
                }
            }, t('lang_save_title','Save'), s
        );
        d.classList.add('kv2-discount-dialog');
        // Keep plain Save first so Enter in the amount field never prints.
        if (typeof P.receiptDesigner?.printSale === 'function') {
            const print = document.createElement('button');
            print.type = 'submit';
            print.dataset.savePrint = '';
            print.textContent = t('lang_save_title','Save') + ' + ' + t('lang_print_bill','Print bill');
            d.querySelector('footer').append(print);
        }
        d.querySelector('[role=alert]').id = 'kv2-discount-error';
        const type = d.querySelector('[name=type]');
        const update = () => {
            d.querySelector('[data-unit]').textContent = type.value === 'percent' ? '%' : format.currency;
            d.querySelectorAll('[aria-invalid]').forEach(field => {
                field.removeAttribute('aria-invalid');
                field.removeAttribute('aria-describedby');
            });
            d.querySelector('[role=alert]').textContent = '';
        };
        update();
        d.addEventListener('input', update);
        type.addEventListener('change', update);
        d.querySelector('[data-clear-discount]')?.addEventListener('click', () => {
            const field = d.querySelector('[name=amount]');
            field.value = format.quantity(0);
            update();
            field.focus();
            field.select();
        });
    }
    async function offmenu() {
        if (pendingSendReview()) return;
        const draft = state.draft, route = location.hash, scope = scopeKey();
        const current = () => draft && state.draft === draft && !draft.intent &&
            location.hash === route && activeScope === scope && scopeKey() === scope &&
            localStorage.getItem(scope) === JSON.stringify(draft);
        if (!current()) throw new Error(draftChanged());
        const format = P.kot.tableFormat(state.sale || {});
        const t = (key, fallback) => P.i18n.t(key, fallback);
        const tax = await api('get', 'items/instantItemTax');
        if (!current()) return;
        const modal = dialog(
            t('lang_new_item','New item'),
            '<label>' + esc(t('lang_item_name','Item name')) + '<input name="name" maxlength="100" required></label>' +
            '<div class="kv2-round-values"><label>' + esc(t('lang_price_title','Price')) + ' <bdi>' + esc(format.currency) +
            '</bdi><input name="price" type="text" inputmode="decimal" dir="ltr" required></label>' +
            roundQuantityInput(format,1) + '</div><p>' +
            esc(tax?.rate ? tax.name + ' · ' + format.quantity(tax.rate) + '% · ' +
                t('lang_tax_added_to_price','Tax added to price') : t('lang_no_tax','No tax')) +
            '</p>',
            async (form, dialogNode) => {
                if (!current()) throw new Error(draftChanged());
                const name = form.get('name').trim();
                const price = format.readQuickPrice(form.get('price'));
                const qty = format.read(form.get('qty'));
                const invalid = (field, message) => {
                    const control = dialogNode.querySelector('[name=' + field + ']');
                    control.setAttribute('aria-invalid','true');
                    control.setAttribute('aria-describedby','kv2-item-error');
                    control.focus();
                    control.select();
                    throw new Error(message);
                };
                if (!name) invalid('name',t('lang_enter_item_name','Enter Item Name'));
                if (!Number.isFinite(price)) invalid('price',t('lang_enter_a_valid_amount','Enter a valid amount.'));
                if (!Number.isFinite(qty) || qty < 0.001) invalid('qty',t('lang_enter_a_valid_quantity','Enter a valid quantity.'));
                const made = await api('post', 'items/instanceItemInsert', {
                    items_name: name,
                    items_selling_price: price,
                    items_quantity: 1,
                    quick_sale_default_tax: true,
                    quick_sale_tax: tax,
                    items_unit: 'qty',
                });
                // Creation has already succeeded. Do not attach to another table or offer a second insert.
                if (!current()) {
                    dialogNode.close();
                    P.alert('error',draftChanged());
                    return;
                }
                addLine({product_id: made.id || made._id, name, price: Number(made.selling_price ?? price), quantity: qty});
            },
            t('lang_add_to_order','Add to order'),
        );
        const error = modal.querySelector('[role=alert]');
        error.id = 'kv2-item-error';
        modal.addEventListener('input', ({target}) => {
            if (target.hasAttribute('aria-invalid')) {
                target.removeAttribute('aria-invalid');
                target.removeAttribute('aria-describedby');
                error.textContent = '';
            }
        });
        modal.addEventListener('close', () => {
            if (current()) root()?.querySelector('#kv2-search')?.focus();
        });
    }
    async function serveFeedback(control, action) {
        const label = control.innerHTML;
        const held = control.hasAttribute('data-held') && state.sale.restaurant_details.rounds
            .flatMap(round=>round.items).find(line=>line.id === control.dataset.line && line.held);
        const checking = held && checkRelease.has(held);
        const keyboard = document.activeElement === control;
        const order = state.sale?._id, route = location.hash, scope = scopeKey();
        const sameOrder = () => state.sale?._id === order && location.hash === route && scopeKey() === scope;
        const restore = () => keyboard && sameOrder() && document.activeElement === document.body;
        const list = control.closest('.kv2-lines');
        const scroll = list?.scrollTop;
        control.classList.remove('kv2-serve-saved');
        control.closest('.kv2-line')?.classList.remove('kv2-served-row');
        control.disabled = true;
        control.setAttribute('aria-busy', 'true');
        control.classList.add('kv2-serving');
        control.textContent = PosnicPro.i18n.t('lang_loading_3', 'Loading…');
        try {
            let failure;
            if (!checking) {
                try { await action(); }
                catch (error) {
                    if (!held) throw error;
                    failure = error;
                }
            }
            if (!sameOrder()) return;
            try {
                await refresh();
            } catch {
                if (sameOrder()) {
                    if (held) {
                        checkRelease.add(held);
                        render();
                    }
                    const status = failure || checking ? P.i18n.t('lang_could_not_confirm','Could not confirm those dishes') :
                        P.i18n.t('lang_saved','Saved.');
                    const message = held ? status + ' · ' + P.i18n.t('lang_refresh_orders','Refresh orders') :
                        status + ' ' + P.i18n.t('lang_refresh_failed_try_again','Refresh failed. Try again.');
                    P.alert('error',message);
                    if (restore()) {
                        const row = held && Array.from(root().querySelectorAll('[data-action="serve"][data-held]'))
                            .find(button=>button.dataset.line === held.id);
                        (row || root()?.querySelector('[data-action="refresh"]'))?.focus();
                    }
                }
                return;
            }
            if (!sameOrder()) return;
            if (held) {
                const current = state.sale.restaurant_details?.rounds?.flatMap(round=>round.items)
                    .find(line=>line.id === held.id && line.line_key === held.line_key && line.product === held.product);
                if (!current || current.held || current.quantity <= 0) {
                    if (restore()) root()?.querySelector('[data-action="pending"]')?.focus();
                    throw failure || new Error(P.i18n.t('lang_could_not_confirm','Could not confirm those dishes'));
                }
                notify(P.i18n.t('lang_sent_2','Sent') + ' · ' + esc(current.name));
            }
            P.restaurantFeedback?.play(held ? 'sent' : 'served');
            const updated = Array.from(root().querySelectorAll('[data-action]')).find((el) =>
                el.dataset.action === control.dataset.action && el.dataset.line === control.dataset.line);
            const refreshed = root().querySelector('.kv2-lines');
            if (refreshed && scroll != null) refreshed.scrollTop = scroll;
            if (restore()) {
                // Never move Enter to another dish or turn Send now into Serve.
                const repeat = updated && !updated.disabled && control.dataset.action === 'serve' &&
                    !control.hasAttribute('data-held');
                const next = repeat ? updated : root().querySelector('[data-action="pending"]');
                next?.focus({preventScroll:true});
                next?.scrollIntoView?.({block:'nearest'});
            }
            if (updated) {
                updated.classList.add('kv2-serve-saved');
                updated.closest('.kv2-line')?.classList.add('kv2-served-row');
                setTimeout(() => {
                    updated.classList.remove('kv2-serve-saved');
                    updated.closest('.kv2-line')?.classList.remove('kv2-served-row');
                }, 1600);
            }
        } finally {
            if (control.isConnected) {
                control.innerHTML = label;
                control.disabled = false;
                control.removeAttribute('aria-busy');
                control.classList.remove('kv2-serving');
                if (restore()) control.focus();
            }
        }
    }
    async function serve(lineId) {
        const s = state.sale,
            l = s.restaurant_details.rounds.flatMap((r) => r.items).find((l) => l.id === lineId);
        if (!l || l.remaining <= 0) return;
        await api('post', l.held ? 'sales/fireKitchenItems' : 'sales/serveKitchenItems', {
            saleId: s._id,
            branchId: branch(),
            requestId: id(),
            items: l.held ? [l.id] : [{ id: l.id, quantity: Math.min(l.quantity, l.served + 1) }],
        });
    }
    async function onClick(e) {
        const b = e.target.closest('[data-action]');
        if (!b || b.disabled || b.getAttribute('aria-busy') === 'true') return;
        // Back remains available during this read-only wait. Never bypass
        // the busy guard for sends, payments or another operation.
        const status = root()?.querySelector('[data-ticket-status]');
        if (status && b.dataset.action === 'finderBack' && b.isConnected && fromTableFinder()) {
            if (status.dataset.ticketStatus === 'leaving') return;
            status.dataset.ticketStatus = 'leaving';
            state.generation++;
            window.history.back();
            return;
        }
        await run(async () => {
            const a = b.dataset.action,
                s = state.sale;
            if (recordedShare(s) && ['add','again','editLine','cancelLine','move','merge','customer',
                'notes','charges','discount','transfer','split'].includes(a)) return;
            if (['discard', 'qty', 'removeDraft', 'draftNote', 'draftQuantity'].includes(a) && pendingSendReview()) return;
            if (a === 'ticketHistory') {
                if (!b.isConnected || !canReadHistory() || activeScope !== scopeKey()) return;
                if (!/^#\/kot(?:_v2)?(?:\/[a-f0-9]{24})?$/i.test(location.hash)) return;
                historyReturn = { key: window.navigation?.currentEntry?.key, scope: activeScope, user: P.local.get('userid'), hash: location.hash,
                    id: state.selected, filter: state.filter, expanded: state.expanded,
                    scroll: root().querySelector('.kv2-grid')?.scrollTop || 0 };
                location.hash = '#/kothistory';
                return;
            }
            if (a === 'resumePayment') {
                if (!b.isConnected || state.draft || activeScope !== scopeKey()) return;
                if (!await window.CaptainPayments?.resume?.(b.dataset.attempt)) paintRecovery();
                return;
            }
            if (a === 'retryTicket') {
                if (b.isConnected && state.selected && fromTableFinder()) await loadFinderTicket(state.selected);
                return;
            }
            if (a === 'retrySettings') {
                const pending = waitingForSettings;
                if (!pending || !currentEntry(pending) || !b.isConnected) return;
                awaitSettings(pending);
                P.settings.viewSettings(branch());
                return;
            }
            if (a === 'finderBack') {
                if (fromTableFinder() && b.isConnected && !document.querySelector('dialog[open],.modal.show')) {
                    window.history.back();
                }
                return;
            }
            if (a === 'expand') {
                state.expanded = !state.expanded;
                render();
            } else if (a === 'filter') {
                state.filter = b.dataset.value;
                render();
                root()?.querySelector('.kv2-floor nav .selected')?.focus({preventScroll:true});
            } else if (a === 'refresh') await refreshFromButton();
            else if (a === 'table') {
                const t = state.floor.find((t) => t.id === b.dataset.table);
                const ids = t?.orders?.map((o) => String(o.id)) || [];
                if (ids.length > 1) {
                    const modal = dialog(
                        'Choose an order',
                        '<div class="kv2-choices">' +
                            state.sales
                                .filter((v) => ids.includes(String(v._id)))
                                .map((v) =>
                                    button(
                                        v.sales_id + ' · ' + money(v.sales_total,v),
                                        'selectOrder',
                                        `data-sale="${esc(v._id)}"`,
                                    ),
                                )
                                .join('') +
                            '</div>',
                        () => {},
                        'Close',
                    );
                    modal.querySelector('section').onclick = (ev) => {
                        const control = ev.target.closest('[data-sale]');
                        if (control) {
                            modal.close();
                            run(() => select(control.dataset.sale));
                        }
                    };
                } else if (b.dataset.sale) await select(b.dataset.sale);
                else await newOrder(false, b.dataset.table);
            } else if (a === 'category') {
                state.category = b.dataset.category; state.catalogue = []; state.catalogueLoaded = false; render();
            } else if (a === 'pick') {
                const item = state.catalogue[Number(b.dataset.index)];
                chooseProduct(item);
            } else if (a === 'new') await newOrder();
            else if (a === 'rooms') await newRoomOrder();
            else if (a === 'takeaway') await newOrder(true);
            else if (a === 'changeDraftTable') await newOrder(false, '', state.draft);
            else if (a === 'add') {
                if (!b.isConnected || state.draft || activeScope !== scopeKey() || !s?._id ||
                    String(state.selected) !== String(s._id) || s.payment_status === 'Paid') return;
                beginAdditionalRound();
            }
            else if (a === 'offmenu') await offmenu();
            else if (a === 'send') await send();
            else if (a === 'rebase') {
                await reviewLatestOrder();
            } else if (a === 'discard') {
                if (!state.draft || !b.isConnected) return;
                const returnToBill = () => {
                    emptyRound = null;
                    render();
                    if (fromTableFinder()) focusFinderTicket();
                    else root()?.querySelector('[data-action="add"]')?.focus();
                };
                if (!resolveDraftBeforeSwitch(returnToBill, null, true)) returnToBill();
            } else if (a === 'removeDraft') {
                const index = Number(b.dataset.index);
                const query = root().querySelector('#kv2-search').value;
                const top = root().querySelector('.kv2-menu').scrollTop;
                const items = state.draft.items.filter((_,i) => i !== index);
                saveDraftItems(b,items);
                render();
                const search = root().querySelector('#kv2-search');
                search.value = query;
                root().querySelector('.kv2-menu').scrollTop = top;
                showDraftPanel(items.length > 0);
                (draftControl(Math.min(index,items.length - 1)) || search).focus();
                P.restaurantFeedback?.play('reduce');
            } else if (a === 'qty') {
                const index = Number(b.dataset.index), delta = Number(b.dataset.delta);
                const quantity = Number((Number(state.draft.items[index].quantity) + delta).toFixed(12));
                if (quantity <= 0 || quantity > 100000) return;
                updateDraftLine(index, {quantity}, b);
                draftControl(index,'qty',b.dataset.delta)?.focus();
                P.restaurantFeedback?.play(delta > 0 ? 'add' : 'reduce');
            } else if (a === 'draftNote' || a === 'draftQuantity') {
                editDraftLine(b);
            } else if (a === 'tab') {
                const list = root().querySelector('.kv2-lines');
                const positions = state.ticketScroll?.sale === s._id ? state.ticketScroll : {sale:s._id};
                positions[state.tab] = list?.scrollTop || 0;
                state.ticketScroll = positions;
                state.tab = b.dataset.value === 'activity' ? 'activity' : 'order';
                render();
                const next = root().querySelector('.kv2-lines');
                if (next) next.scrollTop = positions[state.tab] || 0;
                root().querySelector('.kv2-tab[aria-pressed=true]')?.focus({preventScroll:true});
            } else if (a === 'pending') {
                state.pending = !state.pending;
                state.tab = 'order';
                render();
                root().querySelector('[data-action="pending"]')?.focus({preventScroll:true});
            } else if (a === 'again') {
                const l = s.restaurant_details.rounds
                        .flatMap((r) => r.items)
                        .find((l) => l.id === b.dataset.line),
                    original = originalLine(s, l);
                if (!original) throw new Error('Refresh the order before adding again.');
                const format = P.kot.tableFormat(s);
                dialog(
                    P.i18n.t('lang_additional_order','Additional order') + ' · ' + l.name,
                    roundQuantityInput(format,1) + spiceSummary(l,original),
                    (f) => addLine(repeatedDish(original,l,readRoundQuantity(format,f))),
                    P.i18n.t('lang_add_items','Add items'),
                );
            } else if (a === 'serve') await serveFeedback(b, () => serve(b.dataset.line));
            else if (a === 'serveAll') {
                const lines = s.restaurant_details.rounds
                    .flatMap((r) => r.items)
                    .filter((l) => !l.held && l.remaining > 0);
                if (lines.length) {
                    await serveFeedback(b, async () => {
                        await api('post', 'sales/serveKitchenItems', {
                            saleId: s._id,
                            branchId: branch(),
                            requestId: id(),
                            items: lines.map((l) => ({ id: l.id, quantity: l.quantity })),
                        });
                    });
                }
            } else if (a === 'reviewRound') {
                // Navigation only. A second, deliberate action opens the editor.
                const target = Array.from(root().querySelectorAll('.kv2-order [data-action=editLine]'))
                    .find(node=>node.dataset.line===b.dataset.line);
                target?.focus();
            } else if (a === 'cancelLine') editLine(b, true);
            else if (a === 'editLine') editLine(b);
            else if (a === 'customer') customer();
            else if (a === 'notes') await editKitchenNotes(s);
            else if (a === 'move' || a === 'merge') await P.kotWorkspace.move(s._id, a === 'merge');
            else if (a === 'transfer') await P.kotWorkspace.transfer(s._id);
            else if (a === 'discount') discount();
            else if (a === 'charges') await charges();
            else if (a === 'printBill') P.kot.printKOTReceipt(s._id);
            else if (a === 'printKOT') P.kot.printKOTSlip(s._id);
            else if (a === 'pay' || a === 'split') {
                if (!s || s.payment_status === 'Paid') return;
                if (!window.CaptainPayments || (a === 'split' && !P.kotWorkspace?.split))
                    throw new Error('Payment screen is unavailable. Reload the app.');
                if (a === 'split') await P.kotWorkspace.split(paymentTable(s));
                else await CaptainPayments.open(paymentTable(s), branch());
            } else if (a === 'actions') {
                const existing = document.getElementById('kv2-actions-menu');
                if (existing) { existing.close(); return; }
                const d = document.createElement('div');
                const actionScope = scopeKey(), actionRoute = location.hash;
                d.id = 'kv2-actions-menu';
                d.className = 'kv2-actions-menu';
                d.setAttribute('popover', 'auto');
                const t = (key, fallback) => P.i18n.t(key, fallback);
                const compact = b.closest('.kv2-compact-bill');
                const handover = button(t('lang_kot_workspace_handover','Hand over'), 'handover');
                d.innerHTML = '<section aria-label="' + esc(t('lang_action_title','Actions')) + '">' +
                    '<strong class="kv2-action-context">' + esc(isTakeaway(s) ? t('lang_takeaway', 'Takeaway') : t('lang_table', 'Table') + ' ' + s.table_number) + '</strong>' +
                    (recordedShare(s) || compact ? printActions() : '') +
                    (recordedShare(s) ? handover :
                        button(t('lang_kot_workspace_details','Order details'), 'details') +
                        button(t('lang_kot_workspace_guests','Guests'), 'guests') + handover +
                        button(t('lang_kot_workspace_transfer','Transfer items'), 'transfer') +
                        button(t('lang_cancel_order','Cancel order'), 'cancel', 'class="kv2-danger"')) + '</section>';
                b.setAttribute('aria-expanded', 'true');
                d.close = () => { b.setAttribute('aria-expanded', 'false'); d.remove(); };
                document.body.append(d);
                const rect = b.getBoundingClientRect();
                d.style.left = Math.max(8, Math.min(innerWidth - 248, rect.right - 240)) + 'px';
                const demo = document.getElementById('posnic_demo_bar')?.getBoundingClientRect();
                const limit = demo?.height && demo.top > 0 ? Math.min(innerHeight, demo.top) : innerHeight;
                d.style.maxHeight = Math.max(44, limit - 16) + 'px';
                if (d.showPopover) d.showPopover();
                d.style.top = Math.max(8, Math.min(limit - d.offsetHeight - 8, rect.bottom + 8)) + 'px';
                d.addEventListener('toggle', ev => { if (ev.newState === 'closed') d.close(); });
                d.addEventListener('keydown', ev => {
                    const items = Array.from(d.querySelectorAll('button'));
                    const index = items.indexOf(document.activeElement);
                    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
                        ev.preventDefault(); items[(index + (ev.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length].focus();
                    } else if (ev.key === 'Escape') { d.close(); b.focus(); }
                });
                d.querySelector('button').focus();
                d.querySelector('section').onclick = (ev) => {
                    const v = ev.target.closest('button');
                    if (!v || !d.isConnected) return;
                    d.close();
                    if (!b.isConnected || state.sale !== s || scopeKey() !== actionScope ||
                        location.hash !== actionRoute) return;
                    b.focus({preventScroll:true});
                    run(async () => {
                        if (v.dataset.action === 'printBill') P.kot.printKOTReceipt(s._id);
                        else if (v.dataset.action === 'printKOT') P.kot.printKOTSlip(s._id);
                        else if (v.dataset.action === 'details') await editKitchenNotes(s);
                        else if (v.dataset.action === 'guests') await P.kotWorkspace.covers(s._id);
                        else if (v.dataset.action === 'handover') await P.kotWorkspace.handover(s._id);
                        else if (v.dataset.action === 'transfer') await P.kotWorkspace.transfer(s._id);
                        else if (v.dataset.action === 'cancel')
                            reviewFloorCancellation(s, b, floorReviewContext(s,b));
                    });
                };
            }
        });
    }
    // Never traverse an unrelated history entry, including a replaced route.
    function canReturnToOrder() {
        const visit = historyReturn;
        if (!visit || location.hash !== '#/kothistory' || visit.scope !== scopeKey() ||
            visit.user !== P.local.get('userid') || !canReadHistory()) return false;
        if (!visit.key) return true;
        const nav = window.navigation;
        const before = nav?.entries()[nav.currentEntry.index - 1];
        return before?.key === visit.key && before.url === new URL(visit.hash, location.href).href;
    }
    P.kot_v2 = {
        canReturnToOrder,
        hasOrderVisit() {
            return !!historyReturn && location.hash === '#/kothistory';
        },
        openFromHistory(id, action = 'edit') {
            if (!canReturnToOrder() || historyReturn.leaving || P.userACL.sales.write !== true ||
                !/^[a-f0-9]{24}$/i.test(id)) return false;
            // A newer round may have been started on another tab. Never delete it
            // or enter a different bill while showing the saved editor.
            let saved;
            try { saved = localStorage.getItem(scopeKey()); }
            catch (_) { return false; }
            if (state.draft || saved !== null) {
                historyReturn.expanded = false;
                return false;
            }
            historyReturn.ticketId = id;
            historyReturn.action = action;
            if (historyReturn.hash === '#/kot_v2/' + id) this.returnToOrder();
            else {
                historyReturn.leaving = true;
                location.hash = '#/kot_v2/' + id;
            }
            return true;
        },
        returnToOrder() {
            if (!canReturnToOrder() || historyReturn.leaving) return;
            historyReturn.leaving = true;
            if (historyReturn.key) window.history.back();
            else location.replace(historyReturn.hash);
        },
        settingsLoaded() {
            settingsScope = scopeKey();
            const pending = waitingForSettings;
            if (!pending) return;
            clearTimeout(pending.timer);
            waitingForSettings = null;
            if (!currentEntry(pending)) return;
            open(pending.saleId);
        },
        // The list router supplies the module name. It is never a ticket ID.
        showDataTablePage: value => open(value === 'kot_v2' ? null : value),
        showAdd: open,
        showDetails: (saleId) => open(saleId),
        refresh,
        state,
    };
    window.addEventListener('captain:payment-unconfirmed', paintRecovery);
    window.addEventListener('storage', event => {
        if (!event.key || event.key.startsWith('posnic.payment:')) paintRecovery();
        if (!event.key || event.key === activeScope) paintRoundConflict();
    });
    function refreshPaymentTicket(event) {
        const sale = state.sale, scope = scopeKey(), route = location.hash;
        if (!sale || !root()?.offsetParent || activeScope !== scope || state.draft ||
            String(event.detail?.branchId) !== String(branch()) || !matchesPayment(sale,event.detail?.table)) return;
        run(refresh).then(() => {
            if (state.draft || !root()?.offsetParent || activeScope !== scope || scopeKey() !== scope ||
                location.hash !== route || document.querySelector('dialog[open],.modal.show') ||
                document.activeElement !== document.body) return;
            if (state.sale?._id === sale._id) root().querySelector('.kv2-order [data-action=pay]')?.focus();
            else if (!state.sale && event.type === 'captain:payment-review-changed')
                root().querySelector('[data-action=ticketHistory]')?.focus();
        });
    }
    window.addEventListener('captain:payment-paused', refreshPaymentTicket);
    window.addEventListener('captain:payment-review-changed', refreshPaymentTicket);
    function settledPlace(sale, detail) {
        // After a restart the settled order may already be off the floor.
        // The payment service supplies its display label separately from the routing key.
        if (String(detail?.table || '').startsWith('\u001fticket:'))
            return detail.displayTable || sale?.sales_id || '';
        if (sale && isTakeaway(sale)) {
            return (P.i18n.t('lang_takeaway', 'Takeaway') + ' ' + (sale.takeaway_number || sale.token_id || '')).trim();
        }
        if (!sale && String(detail?.table || '').startsWith('takeaway:')) {
            const label = String(detail.displayTable || '').trim();
            return label && !label.startsWith('takeaway:') ? label : P.i18n.t('lang_takeaway', 'Takeaway');
        }
        const number = sale?.table_number ?? detail?.displayTable ?? detail?.table;
        return number == null || number === '' ? '' : P.i18n.t('lang_table', 'Table') + ' ' + number;
    }
    window.addEventListener('captain:payment-recorded', (event) => {
        if (root()?.offsetParent) {
            paintRecovery();
            // A recovered payment can belong to a table no longer in the open list.
            if (state.draft || (state.sale && event.detail?.table &&
                !matchesPayment(state.sale,String(event.detail.table)))) return;
            // A split bill still needs the payment dialog's Continue action.
            if (event.detail?.remaining > 0) return;
            event.preventDefault();
            const paidTable = settledPlace(state.sale, event.detail);
            const summary = event.detail?.amountText ? {
                bill: event.detail.billText, prior: event.detail.priorText,
                place: paidTable, amount: event.detail.amountText, change: event.detail.changeText,
            } : null;
            state.paymentSummary = summary;
            state.paymentMethod = event.detail?.method || '';
            state.paymentMessage = (paidTable ? paidTable + ' · ' : '') + (event.detail?.message || 'Payment recorded');
            state.selected = null;
            state.sale = null;
            state.expanded = false;
            render();
            if (!summary) P.alert('success', event.detail?.message || 'Payment recorded');
            P.restaurantFeedback?.play('payment');
            run(refresh).then(() => {
                if (summary && state.paymentSummary === summary && root()?.offsetParent &&
                    activeScope === scopeKey() && document.activeElement === document.body &&
                    !document.querySelector('dialog[open],.modal.show')) {
                    root().querySelector('.kv2-paid h2')?.focus();
                }
            });
        }
    });
    window.addEventListener('hashchange', () => {
        if (historyReturn && location.hash !== '#/kothistory' && location.hash !== historyReturn.hash &&
            location.hash !== '#/kot_v2/' + historyReturn.ticketId)
            historyReturn = null;
        // The router can start this page's first refresh before the native
        // hashchange is delivered. A subsequent refresh has its own generation.
        if (!/^#\/kot(?:_v2)?(?:\/|$)/.test(location.hash)) {
            state.generation++;
            chromeSize?.disconnect();
        }
    });
    document.addEventListener('keydown', (e) => {
        if (e.repeat && (e.key === 'Enter' || e.key === ' ') &&
            e.target?.matches?.('#kot_v2 [data-action="serve"],#kot_v2 [data-action="serveAll"],#kot_v2 [data-action="pending"]')) {
            e.preventDefault();
            return;
        }
        if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.metaKey || e.shiftKey ||
            !root()?.offsetParent || document.querySelector('dialog[open],.modal.show,.sidebarview,.sidebarshow,.swal2-show,#posnic-lock.is-open,.select2-container--open')) return;
        if (activeScope !== scopeKey()) return;
        if (!e.ctrlKey && e.key === 'Escape' && root().querySelector('[data-ticket-status]') &&
            (e.target === document.body || root().contains(e.target)) && fromTableFinder()) {
            e.preventDefault();
            root().querySelector('[data-action="finderBack"]')?.click();
            return;
        }
        if (state.busy) return;
        if (!e.ctrlKey && e.key === 'Escape') {
            const breakdown = e.target.closest?.('#kot_v2 .kv2-breakdown[open]');
            if (breakdown) {
                e.preventDefault();
                breakdown.open = false;
                breakdown.scrollTop = 0;
                breakdown.querySelector('summary').focus();
                return;
            }
            if (e.target.id === 'kv2-search' && !e.target.value && emptyRound &&
                state.draft && !state.draft.items.length && JSON.stringify(state.draft) === emptyRound) {
                e.preventDefault();
                root().querySelector('[data-action="discard"]')?.click();
                return;
            }
            const back = root().querySelector('[data-action="finderBack"][aria-keyshortcuts="Escape"]');
            if (back && (e.target === back || e.target === root().querySelector('.kv2-order header h2')) &&
                !state.busy && fromTableFinder()) {
                e.preventDefault();
                back.click();
            }
            return;
        }
        if (!e.ctrlKey && e.key === 'F2') {
            e.preventDefault();
            if (state.draft) {
                if (!pendingSendReview()) {
                    showDraftPanel(false);
                    root().querySelector('#kv2-search')?.focus();
                }
            } else if (state.sale) {
                root().querySelector('[data-action="add"]')?.click();
            } else if (!state.selected && !root().querySelector('.kv2-unavailable')) {
                root().querySelector('[data-action="new"]')?.click();
            }
        }
        if (e.ctrlKey && e.key === 'Enter' && state.draft) {
            e.preventDefault();
            run(send);
        }
    });
})();
