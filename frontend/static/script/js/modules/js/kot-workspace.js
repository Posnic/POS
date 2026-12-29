(function () {
    'use strict';
    const P = PosnicPro;
    const esc = value => P.escapeHtml(String(value ?? ''));
    const branch = () => P.local.get('branch_id_set');
    const messages = [
        { label: 'Order details', t: 'lang_kot_workspace_details' },
        { label: 'Kitchen note', t: 'lang_kot_workspace_note' },
        { label: 'Seat', t: 'lang_kot_workspace_seat' },
        { label: 'Course', t: 'lang_kot_workspace_course' },
        { label: 'Allergy note', t: 'lang_kot_workspace_allergy' },
        { label: 'Hold for later', t: 'lang_kot_workspace_hold' },
        { label: 'Move table', t: 'lang_kot_workspace_move' },
        { label: 'Choose a destination table', t: 'lang_kot_workspace_destination' },
        { label: 'Number of guests', t: 'lang_kot_workspace_covers' },
        { label: 'Guests', t: 'lang_kot_workspace_guests' },
        { label: 'Find staff', t: 'lang_kot_find_staff' },
        { label: 'Search by name or email', t: 'lang_kot_staff_search' },
        { label: 'No matching staff. Try another search.', t: 'lang_kot_staff_no_match' },
        { label: 'No staff available for handover.', t: 'lang_kot_staff_empty' },
        { label: 'Choose who will take over this order.', t: 'lang_kot_staff_choose' },
        { label: 'Hand over order', t: 'lang_kot_workspace_handover' },
        { label: 'Split payment', t: 'lang_splitpay_title' },
        { label: 'Review payment', t: 'lang_kot_workspace_review' },
        { label: 'Split by', t: 'lang_kot_workspace_split_by' },
        { label: 'Equal shares', t: 'lang_kot_workspace_equal' },
        { label: 'Share equally', t: 'lang_kot_workspace_share' },
        { label: 'Collect payment', t: 'lang_captain_collect_payment' },
        { label: 'Kitchen progress', t: 'lang_kot_workspace_progress' },
        { label: 'Served', t: 'lang_kot_workspace_served' },
        { label: 'Send to kitchen', t: 'lang_kot_workspace_send' },
        { label: 'Mark served', t: 'lang_kot_workspace_serve' },
        { label: 'Please retry', t: 'lang_kot_workspace_retry' },
        { label: 'Merge tables', t: 'lang_kot_workspace_merge' },
        { label: 'Transfer items', t: 'lang_kot_workspace_transfer' },
        { label: 'Remaining on this order', t: 'lang_kot_workspace_remaining' },
        { label: 'Transfer total', t: 'lang_kot_workspace_transfer_total' },
        { label: 'Confirm transfer', t: 'lang_kot_workspace_transfer_confirm' },
        { label: 'Review transfer', t: 'lang_kot_workspace_transfer_review' },
        { label: 'Served quantity to transfer', t: 'lang_kot_workspace_transfer_served' },
        { label: 'Retry the saved transfer to confirm its result', t: 'lang_kot_workspace_transfer_retry' },
        { label: 'Permission is required', t: 'lang_permission_is_required' }
    ];
    const text = label => P.i18n.t(messages.find(m => m.label === label)?.t || 'lang_' + label.toLowerCase().replace(/[^a-z0-9]+/g, '_'), label);
    const requestId = () => crypto.randomUUID();
    function request(method, url, data) {
        return new Promise((resolve, reject) => P[method]({ url,
            data: method === 'get' ? data : JSON.stringify(data), processData: method === 'get'
        }, result => {
            if (result.type === 'error' || result.error) reject(new Error(result.message || result.error.message));
            else resolve(result.type === 'success' ? result.data : result);
        }, error => reject(new Error(error?.responseJSON?.error?.message || error?.responseJSON?.message || text('Please retry')))));
    }
    function refresh() {
        if (document.getElementById("kot_v2")?.offsetParent && P.kot_v2) { P.kot_v2.refresh().catch(e => P.alert("error", e.message)); return; }
        if (P.kot.currentTableNumber) P.kot.loadTableDetails(P.kot.currentTableNumber, true);
        P.kot.loadTables(null, true);
    }
    function button(label, action, className) {
        return $('<button type="button"></button>').addClass('btn btn-sm ' + (className || 'btn-outline-primary'))
            .text(text(label)).on('click', action);
    }
    async function run(control, action) {
        if (control.disabled) return;
        control.disabled = true;
        try { await action(); } catch (error) { P.alert('error', error.message); }
        finally { control.disabled = false; }
    }
    const orderLabel = sale => /^take[\s_-]*away$/i.test(sale.dine_type || '') ? text('Takeaway') + ' ' + (sale.takeaway_number || sale.token_id || '') : text('Table') + ' ' + (sale.table_number || '—');
    function dialog(title, sale) {
        const el = document.createElement('dialog');
        el.className = 'kot-workspace-dialog';
        el.innerHTML = '<form><header><h3></h3><button type="button" data-close aria-label="Close" data-t-aria-label="lang_close_title">×</button></header><section></section><p role="alert"></p><footer><button type="button" data-close></button><button type="submit" class="primary"></button></footer></form>';
        el.querySelector('h3').textContent = text(title);
        if (sale) { const context = document.createElement('small'); context.className = 'kot-action-context'; context.textContent = orderLabel(sale); el.querySelector('h3').append(context); }
        el.querySelector('footer [data-close]').textContent = text('Cancel');
        el.querySelector('[type=submit]').textContent = text('Save');
        el.querySelectorAll('[data-close]').forEach(b => b.onclick = () => el.close());
        el.addEventListener('close', () => el.remove());
        document.body.append(el);
        el.showModal();
        el.save = action => el.querySelector('form').onsubmit = async event => {
            event.preventDefault();
            if (!el.querySelector('form').reportValidity()) return;
            const submit = el.querySelector('[type=submit]');
            if (submit.disabled) return;
            submit.disabled = true;
            el.querySelector('[role=alert]').textContent = '';
            try { await action(new FormData(el.querySelector('form'))); el.close(); }
            catch (error) { el.querySelector('[role=alert]').textContent = error.message; }
            finally { submit.disabled = false; }
        };
        return el;
    }
    const field = (label, name, value, attrs = '') => '<label>' + esc(text(label)) + '<input name="' + name + '" value="' + esc(value) + '" ' + attrs + '></label>';
    const area = (label, name, value, max = 500, tags = []) => '<label>' + esc(text(label)) +
        (tags.length ? ' <span class="kot-workspace-allergy">' + allergyValues(tags) + '</span>' : '') + '<textarea name="' + name + '" maxlength="' + max + '">' + esc(value) + '</textarea></label>';
    function editPayload(sale, items) {
        return { order_id: sale._id || sale.id, items,
            seen_at: sale.order_revision || sale.updated_date || sale.created_date,
            extra_discount_type: ['price','fixed'].includes(sale.extra_discount_type) ? 'amount' :
                sale.extra_discount_type === 'percentage' ? 'percent' : sale.extra_discount_type || 'amount',
            extra_discount: sale.extra_discount || 0,
            discount_description: sale.discount_description || '' };
    }
    const allergyTags = line => Array.isArray(line.allergies) ? line.allergies.filter(Boolean) : [];
    const allergyValues = values => values.map(value => '<bdi>' + esc(value) + '</bdi>').join(' · ');
    function allergySummary(line) {
        const values = allergyTags(line);
        if (line.allergy_note) values.push(line.allergy_note);
        if (!values.length) return '';
        return '<div class="kot-workspace-allergy"><strong>' + esc(text('Allergy note')) + '</strong> · ' +
            allergyValues(values) + '</div>';
    }
    function compactNotes(d, sale) {
        d.classList.add('kot-notes-dialog');
        const tr = (key, fallback) => P.i18n.t(key, fallback);
        d.querySelector('h3').id = 'kot-notes-title';
        d.setAttribute('aria-labelledby', 'kot-notes-title');
        d.querySelector('header button').setAttribute('aria-label',tr('lang_close_title','Close'));
        d.querySelector('footer [data-close]').textContent = tr('lang_cancel_title','Cancel');
        d.querySelector('[type=submit]').textContent = tr('lang_save_title','Save');
        const section = d.querySelector('section');
        const panes = document.createElement('div');
        panes.className = 'kot-note-panes';
        const picker = document.createElement('div');
        const list = document.createElement('div');
        list.className = 'kot-note-list';
        list.setAttribute('role','group');
        list.setAttribute('aria-label',tr('lang_items_title','Items'));
        picker.append(list);
        panes.append(picker);
        section.append(panes);
        const fieldsByLine = [...section.querySelectorAll('fieldset')];
        const rows = fieldsByLine.map((fields, i) => {
            const line = sale.items[i];
            const summary = document.createElement('button');
            summary.type = 'button';
            fields.id = 'kot-note-line-' + i;
            summary.setAttribute('aria-controls',fields.id);
            const caption = document.createElement('bdi');
            const preview = document.createElement('small');
            const number = document.createElement('bdi');
            number.textContent = String(i + 1);
            caption.textContent = line.item_name;
            summary.append(number,' · ');
            summary.append(caption, preview);
            const field = name => fields.querySelector('[name=' + name + i + ']');
            const describe = () => {
                const seat = field('seat').value;
                const alert = [...allergyTags(line),field('allergy').value.trim()].filter(Boolean);
                preview.replaceChildren();
                const values = [field('held').checked && text('Hold for later'),
                    seat && seat !== '0' && text('Seat') + ' ' + seat,
                    field('course').value.trim(),field('note').value.trim()];
                if (alert.length) {
                    const warning = document.createElement('bdi');
                    warning.className = 'kot-workspace-allergy';
                    warning.textContent = text('Allergy note') + ' · ' + alert.join(', ');
                    preview.append(warning);
                }
                for (const value of values.filter(Boolean)) {
                    const item = document.createElement('bdi');
                    item.textContent = value;
                    if (preview.childElementCount) preview.append(' · ');
                    preview.append(item);
                }
            };
            describe();
            fields.addEventListener('input',describe);
            fields.querySelector('legend').textContent = (i + 1) + ' · ' + line.item_name;
            list.append(summary);
            panes.append(fields);
            summary.onclick = () => select(i,'edit');
            summary.onkeydown = e => {
                if (!['ArrowDown','ArrowUp','Home','End'].includes(e.key)) return;
                e.preventDefault();
                const visible = rows.filter(row => !row.hidden);
                const next = e.key === 'Home' ? 0 : e.key === 'End' ? visible.length - 1 :
                    visible.indexOf(summary) + (e.key === 'ArrowDown' ? 1 : -1);
                if (visible[next]) select(rows.indexOf(visible[next]),'list');
            };
            return summary;
        });
        let selected = -1;
        function select(index, focus) {
            selected = index;
            rows.forEach((row,i) => {
                row.setAttribute('aria-pressed',String(i === index));
                row.tabIndex = i === index ? 0 : -1;
                fieldsByLine[i].hidden = i !== index;
            });
            if (index < 0) return;
            if (focus === 'edit') fieldsByLine[index].querySelector('textarea').focus();
            if (focus === 'list') rows[index].focus();
        }
        select(rows.length ? 0 : -1);
        let search;
        const empty = document.createElement('p');
        if (rows.length > 4) {
            search = document.createElement('input');
            search.type = 'search';
            search.placeholder = tr('lang_search_items','Search items');
            search.dir = 'auto';
            search.setAttribute('aria-label',search.placeholder);
            empty.setAttribute('role','status');
            empty.textContent = tr('lang_no_items_found','No items found');
            empty.hidden = true;
            list.before(search,empty);
            search.oninput = () => {
                const term = search.value.trim().toLowerCase();
                rows.forEach(row => row.hidden = !row.textContent.toLowerCase().includes(term));
                const match = rows.findIndex(row => !row.hidden);
                empty.hidden = match >= 0;
                select(rows[selected] && !rows[selected].hidden ? selected : match);
                list.scrollTop = 0;
            };
            search.onkeydown = e => {
                if (e.isComposing || e.ctrlKey || !['Enter','ArrowDown','Escape'].includes(e.key)) return;
                if (e.key === 'Escape' && !search.value) return;
                e.preventDefault();
                if (e.key === 'Escape') { search.value = ''; search.oninput(); return; }
                select(selected,e.key === 'Enter' ? 'edit' : 'list');
            };
        }
        const error = d.querySelector('[role=alert]');
        error.id = 'kot-note-error';
        section.addEventListener('input', e => {
            if (!e.target.hasAttribute('aria-invalid') || !e.target.validity.valid) return;
            e.target.removeAttribute('aria-invalid');
            e.target.removeAttribute('aria-describedby');
            error.textContent = '';
        });
        // Open the first invalid line even if a filter currently excludes it.
        section.addEventListener('invalid', e => {
            const first = section.querySelector(':invalid:not(fieldset)');
            const index = fieldsByLine.indexOf(first?.closest('fieldset'));
            if (index < 0 || first !== e.target) return;
            if (search) { search.value = ''; search.oninput(); }
            first.setAttribute('aria-invalid','true');
            first.setAttribute('aria-describedby',error.id);
            if (first.name === 'seat' + index) {
                const range = document.createElement('bdi');
                range.dir = 'ltr';
                range.textContent = first.min + '–' + first.max;
                error.replaceChildren(text('Seat') + ' · ', range);
            } else error.textContent = first.validationMessage;
            select(index);
            rows[index].scrollIntoView?.({block:'nearest'});
        },true);
        section.querySelectorAll('textarea').forEach(field => field.dir = 'auto');
        d.addEventListener('keydown', e => {
            if (e.key === 'Enter' && e.ctrlKey && !e.isComposing && !e.repeat) {
                e.preventDefault();
                d.querySelector('[type=submit]').click();
            }
        });
        const save = d.querySelector('[type=submit]');
        save.setAttribute('aria-keyshortcuts','Control+Enter');
        const hint = document.createElement('bdi');
        hint.textContent = 'Ctrl + Enter';
        hint.dir = 'ltr';
        save.append(hint);
        d.querySelector('[name=note]').focus();
    }
    async function notes(saleId, options) {
        const sale = await request('get', 'sales/' + saleId);
        if (options && !options.current()) return;
        const d = dialog('Order details', sale);
        d.querySelector('section').innerHTML = area('Kitchen note', 'note', sale.preparation_note || '') +
            sale.items.map((line, i) => '<fieldset><legend>' + esc(line.item_name) + '</legend>' +
                area('Item note', 'note' + i, line.item_description || '') + '<div class="fields">' +
                field('Seat', 'seat' + i, line.seat || 0, 'type="number" min="0" max="99" step="1"') +
                field('Course', 'course' + i, line.course || '', 'maxlength="40"') + '</div>' +
                area('Allergy note', 'allergy' + i, line.allergy_note || '', 200, allergyTags(line)) +
                '<label class="check"><input type="checkbox" name="held' + i + '" ' + (line.held ? 'checked' : '') + '> ' + esc(text('Hold for later')) + '</label></fieldset>').join('');
        if (options) {
            compactNotes(d,sale);
            d.addEventListener('cancel', e => {
                if (d.querySelector('[type=submit]').disabled) e.preventDefault();
            });
            d.querySelectorAll('[data-close]').forEach(b => b.onclick = () => {
                if (!d.querySelector('[type=submit]').disabled) d.close();
            });
        }
        d.save(async form => {
            if (options && !options.current()) throw new Error(text('Please retry'));
            const items = sale.items.map((line, i) => Object.assign(P.kot.editLine(line), {
                item_description: form.get('note' + i), seat: Number(form.get('seat' + i)),
                course: form.get('course' + i), allergy_note: form.get('allergy' + i), held: form.has('held' + i)
            }));
            await request('put', 'sales/updateOrder', { ...editPayload(sale, items), preparation_note: form.get('note') });
            if (options && !options.current()) return;
            if (options) {
                // A refresh or printer failure after the write must never repeat that write.
                d.addEventListener('close', options.saved, {once:true});
                try { P.kotPrint?.afterSave(saleId); } catch (error) { P.alert('error',error.message); }
                try { await options.reload?.(); } catch (error) { P.alert('error',error.message); }
            } else {
                if (P.kotPrint) P.kotPrint.afterSave(saleId);
                refresh();
            }
        });
    }
    function destinationChoice(d, field, update) {
        if (field.disabled) return;
        if (!window.jQuery?.fn?.select2) { field.focus(); return; }
        const label = text('Choose a destination table');
        const picker = window.jQuery(field);
        picker.select2({width:'100%', minimumResultsForSearch:0,
            dropdownParent:window.jQuery(d.querySelector('.kot-destination-list') || d), dir:getComputedStyle(d).direction});
        const trigger = field.nextElementSibling.querySelector('.select2-selection');
        trigger.setAttribute('aria-label', label);
        picker.on('change.destination', update);
        picker.on('select2:open.destination', () => {
            const search = d.querySelector('.select2-search__field');
            search?.setAttribute('aria-label',label);
            search?.focus();
        });
        trigger.focus();
        return picker;
    }
    async function move(saleId, merge = false) {
        const outlet = branch(), route = location.hash;
        const active = () => branch() === outlet && location.hash === route;
        const write = (url, payload) => {
            if (!active()) throw new Error(text('Please retry'));
            return request('post',url,payload);
        };
        const [sale, floor] = await Promise.all([request('get', 'sales/' + saleId), request('get', 'captain/v1/tables', { branchId: branch() })]);
        if (!active()) return;
        if (merge && !floor.canMerge) throw new Error(text('Permission is required'));
        // Include legacy custom labels without creating floor records merely by opening the dialog.
        const candidates = floor.tables.filter(t => merge ? t.orders?.length === 1 && !t.orders[0].paid && t.orders[0].id !== saleId : t.status === 'available').map(t => ({ ...t }));
        let activeOrders = [];
        if (merge) {
            let page = 1, result;
            do {
                if (!active()) return;
                result = await request('get', 'sales', { page: page++, limit: 1000, filters: JSON.stringify({ branch_id: branch(), sale_process: 'KOT', payment_status: 'Unpaid', order_state: { $nin: ['pending', 'rejected', 'cancelled'] }, floor_closed_at: { $exists: false } }) });
                activeOrders.push(...(result.list || []));
            } while (result.list?.length && activeOrders.length < Number(result.total || 0));
            const labels = new Map();
            activeOrders.filter(o => o.dine_type !== 'Take away' && o.table_number).forEach(o => {
                const label = String(o.table_number);
                labels.set(label, [...(labels.get(label) || []), o]);
            });
            for (const [label, orders] of labels) {
                if (orders.length !== 1 || orders[0]._id === saleId || label === String(sale.table_number) || !/^[A-Z0-9]{1,6}$/.test(label) || floor.tables.some(t => String(t.tableorder_value) === label)) continue;
                candidates.push({ id: 'legacy:' + orders[0]._id, tableorder_value: label, legacy: true, orders: [{ id: orders[0]._id, guests: orders[0].person_count }] });
            }
        }
        if (!active()) return;
        const orderSummary = (order, label) => {
            const units = Array.isArray(order.items) ?
                ' · ' + esc(order.items.reduce((sum, item) => sum + (Number(item.item_quantity) || 0), 0)) + ' ' + esc(text('Items')) : '';
            const ticket = order.sales_id ? ' · <bdi>' + esc(order.sales_id) + '</bdi>' : '';
            return '<strong>' + esc(text('Table')) + ' <bdi>' + esc(label) + '</bdi></strong><small>' +
                esc(Number(order.person_count) || 0) + ' ' + esc(text('Guests')) + units + ticket + '</small>';
        };
        const d = dialog(merge ? PosnicPro.i18n.t('lang_kot_workspace_merge', 'Merge tables') : PosnicPro.i18n.t('lang_kot_workspace_move', 'Move table'), sale);
        d.classList.add('kot-move-dialog');
        if (merge) d.classList.add('kot-merge-dialog');
        const confirm = d.querySelector('[type=submit]');
        const close = P.i18n.t('lang_close_title','Close');
        d.querySelector('header button').setAttribute('aria-label',close);
        d.querySelector('footer [data-close]').textContent = P.i18n.t('lang_cancel_title','Cancel');
        d.querySelector('h3').id = 'kot-move-title';
        d.setAttribute('aria-labelledby','kot-move-title');
        d.querySelector('section').innerHTML = (merge ? '<div class="kot-merge-source"><span>' + esc(text('From')) + '</span>' + orderSummary(sale, sale.table_number) + '</div>' : '') + '<label>' + esc(text('Choose a destination table')) + '<select name="table" required><option value="">—</option>' +
            candidates.map(t => '<option value="' + esc(t.id) + '">' + esc([t.tableorder_value,t.area].filter(Boolean).join(' · ')) + '</option>').join('') + (merge ? '' : '<option value="custom">' + esc(P.i18n.t('lang_custom_2', 'Custom')) + '</option>') + '</select></label><div class="kot-destination-list"></div>' +
            (merge ? '' : '<label hidden data-custom-table>' + esc(text('Table')) + '<input name="customTable" maxlength="6" pattern="[A-Za-z0-9]{1,6}" autocomplete="off" placeholder="e.g. A12"></label>');
        let updateChoice;
        if (merge) {
            d.querySelector('section').insertAdjacentHTML('beforeend', '<div class="kot-merge-preview" role="status" hidden></div><p class="kot-merge-help">' + esc(P.i18n.t('lang_merge_tables_separate_bills', 'Both orders will be on the destination table. Bills stay separate.')) + '</p>');
            d.querySelector('footer [data-close]').textContent = close;
            const updatePreview = () => {
                const target = candidates.find(t => t.id === d.querySelector('select').value);
                const preview = d.querySelector('.kot-merge-preview');
                preview.hidden = !target;
                preview.innerHTML = target ? '<span>' + esc(text('To')) + '</span>' + orderSummary(activeOrders.find(o => o._id === target.orders[0].id) || { person_count: target.orders[0].guests }, target.tableorder_value) : '';
                d.querySelector('[type=submit]').textContent = target ? text('Merge tables') + ' · \u2068' + target.tableorder_value + '\u2069' : text('Merge tables');
                d.querySelector('[type=submit]').disabled = !target;
            };
            updateChoice = updatePreview;
            updatePreview();
            if (!candidates.length) {
                d.querySelector('select').disabled = true;
                d.querySelector('.kot-merge-help').textContent = P.i18n.t('lang_no_other_open_table_orders_to_merge', 'No other open table orders to merge.');
            }
        }
        const customInput = d.querySelector('[name=customTable]');
        const tableSelect = d.querySelector('select');
        if (customInput) {
            const updateCustom = () => {
                const custom = tableSelect.value === 'custom';
                d.querySelector('[data-custom-table]').hidden = !custom;
                d.querySelector('[data-custom-table]').style.display = custom ? '' : 'none';
                customInput.required = custom;
                const chosen = custom ? customInput.value.trim().toUpperCase() :
                    candidates.find(t => t.id === tableSelect.value)?.tableorder_value;
                confirm.textContent = text('Move table') + (chosen ? ' · ' + chosen : '');
            };
            updateChoice = updateCustom;
            customInput.addEventListener('input', updateCustom);
            if (!floor.tables.some(t => t.status === 'available')) tableSelect.value = 'custom';
            updateCustom();
        }
        // Retain the same request on a network retry; never issue a second move.
        const key = 'posnic.kot.' + (merge ? 'merge:' : 'move:') + location.origin + ':' + branch() + ':' + saleId;
        let intent;
        try { intent = JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { throw new Error(text('Please retry')); }
        const id = intent?.request_id || requestId();
        if (intent) {
            const select = d.querySelector('select');
            const restoredTarget = candidates.find(t => t.orders?.[0]?.id === intent.targetOrderId);
            if (merge && restoredTarget && restoredTarget.id !== intent.primaryId) {
                const option = [...select.options].find(o => o.value === restoredTarget.id);
                if (option) option.value = intent.primaryId;
                restoredTarget.id = intent.primaryId;
            }
            if (![...select.options].some(o => o.value === intent.primaryId)) select.add(new Option(text('Table') + ' · ' + text('Please retry'), intent.primaryId));
            select.value = intent.primaryId;
            updateChoice();
            if (merge) d.querySelector('[type=submit]').disabled = false;
            select.disabled = true;
            if (customInput) { customInput.disabled = true; d.querySelector('[data-custom-table]').hidden = true; d.querySelector('[data-custom-table]').style.display = 'none'; }
        }
        const picker = destinationChoice(d,tableSelect,updateChoice);
        if (!picker) tableSelect.addEventListener('change',updateChoice);
        if (picker) d.addEventListener('close', () => {
            if (picker.data('select2')) picker.off('.destination').select2('destroy');
        }, {once:true});
        if (intent) {
            confirm.textContent = text('Please retry');
            confirm.focus();
        } else if (customInput?.required) customInput.focus();
        let prepared = false, saving = false, cancelling = false;
        async function commit(form) {
            if (!prepared) {
                let destination = intent?.primaryId || form.get('table');
                if (!destination) throw new Error(text('Choose a destination table'));
                const selectedTarget = candidates.find(t => t.id === destination);
                if (!intent && merge) {
                    if (!selectedTarget) throw new Error(text('Choose a destination table'));
                    if (selectedTarget.legacy) {
                        const table = await write('captain/v1/tables/temporary', { branchId: branch(), tableorder_value: selectedTarget.tableorder_value });
                        if (!table.id) throw new Error(text('Please retry'));
                        destination = table.id;
                    }
                }
                if (!intent && destination === 'custom' && !merge) {
                    const label = String(form.get('customTable') || '').trim().toUpperCase();
                    if (!/^[A-Z0-9]{1,6}$/.test(label)) throw new Error('Use up to 6 letters or numbers for the table.');
                    if (label === String(sale.table_number || '').toUpperCase()) throw new Error('Choose a different table.');
                    const table = await write('captain/v1/tables/temporary', { branchId: branch(), tableorder_value: label });
                    destination = table.id;
                    if (!destination) throw new Error(text('Please retry'));
                }
                // Older desktop custom labels may have orders but no floor row.
                // Register within this branch before seating enrollment; the endpoint
                // reuses existing rows, so a retry cannot create a duplicate table.
                if (!intent && !sale.seating_request_id && !sale.table_id &&
                    /^[A-Z0-9]{1,6}$/.test(String(sale.table_number || '')) &&
                    !floor.tables.some(t => String(t.tableorder_value) === String(sale.table_number))) {
                    await write('captain/v1/tables/temporary', {
                        branchId: branch(), tableorder_value: String(sale.table_number)
                    });
                }
                if (!active()) throw new Error(text('Please retry'));
                intent = intent || { branchId: outlet, orderId: saleId,
                    request_id: id, tableIds: [destination], primaryId: destination,
                    guests: sale.person_count, dineType: sale.dine_type || 'Dine-in',
                    ...(merge ? { targetOrderId: selectedTarget?.orders[0]?.id } : {}) };
                localStorage.setItem(key, JSON.stringify(intent));
                d.querySelector('select').disabled = true;
                if (customInput) customInput.disabled = true;
                await write(merge ? 'captain/v1/tables/merge/prepare' : 'captain/v1/tables/move/prepare', intent);
                prepared = true;
            }
            await write('captain/v1/tables/move/complete', { branchId: branch(), request_id: id });
            localStorage.removeItem(key);
            if (active()) refresh();
        }
        d.save(async form => {
            if (!active() || cancelling) throw new Error(text('Please retry'));
            saving = true;
            tableSelect.disabled = true;
            if (customInput) customInput.disabled = true;
            try { await commit(form); }
            finally {
                saving = false;
                if (!intent) {
                    tableSelect.disabled = false;
                    if (customInput) customInput.disabled = false;
                }
            }
        });
        // Release a prepared reservation on explicit cancellation, using the same operation.
        d.querySelectorAll('[data-close]').forEach(b => b.onclick = async () => {
            if (saving || cancelling) return;
            try {
                if (!intent || !active()) { d.close(); return; }
                cancelling = true;
                confirm.disabled = true;
                await write('captain/v1/tables/move/cancel', { branchId: branch(), request_id: id, orderId: saleId });
                localStorage.removeItem(key);
                d.close(); if (active()) refresh();
            } catch (error) { d.querySelector('[role=alert]').textContent = error.message; }
            finally { cancelling = false; confirm.disabled = false; }
        });
        d.addEventListener('cancel', event => { event.preventDefault(); d.querySelector('[data-close]').click(); });
    }
    async function covers(saleId) {
        const outlet = branch(), actor = P.local.get('userid'), route = location.hash;
        const current = () => outlet === branch() && actor === P.local.get('userid') && route === location.hash;
        const key = ['posnic.kot.guests', location.origin, outlet, actor, saleId].join(':');
        const endpoint = 'captain/v1/tables/guests';
        const readFloor = () => request('get', 'captain/v1/tables', { branchId: outlet }).catch(() => null);
        const [sale, floor] = await Promise.all([request('get', 'sales/' + saleId), readFloor()]);
        if (!current()) return;
        if (String(sale._id) !== String(saleId)) throw new Error(text('Please retry'));
        let saved = localStorage.getItem(key);
        let pending = saved && JSON.parse(saved);
        if (saved && (pending?.orderId !== saleId || pending.branchId !== outlet || !pending.request_id ||
            !Number.isInteger(pending.guests) || pending.guests < 1 || pending.guests > 1000))
            throw new Error(text('Please retry'));
        // Only show an estimate for one unambiguous table. The service checks
        // all reservations, pending edits and combined tables when saving.
        function occupied(snapshot) {
            const matches = snapshot?.tables?.filter(t => t.orders?.some(o => o.id === saleId));
            if (matches?.length !== 1) return;
            const table = matches[0];
            if (!table.max_capacity || table.seating?.table_ids?.length > 1) return;
            return { limit: table.max_capacity, other: table.orders.reduce((n, o) => n + (o.id === saleId ? 0 : o.guests), 0) };
        }
        let seats = occupied(floor);
        const d = dialog('Number of guests', sale);
        d.classList.add('kot-guests-dialog');
        showTicket(d, sale);
        d.querySelector('h3').id = 'kot-guests-title';
        d.setAttribute('aria-labelledby','kot-guests-title');
        const submit = d.querySelector('[type=submit]'), alert = d.querySelector('[role=alert]');
        const saveLabel = P.i18n.t('lang_save_title','Save');
        d.querySelector('footer [data-close]').textContent = text('Close');
        d.querySelector('section').innerHTML = '<div class="kot-guest-presets">' +
            [1, 2, 3, 4, 5, 6, 8, 10].map(n => '<button type="button" data-guests="' + n + '" aria-pressed="false">' + n + '</button>').join('') + '</div>' +
            '<div class="kot-guest-count"><button type="button" data-guest-step="-1" aria-label="' + esc(text('Decrease quantity')) + '">−</button>' +
            field('Guests', 'guests', sale.person_count || 1, 'type="number" min="1" max="1000" required step="1" inputmode="numeric"') +
            '<button type="button" data-guest-step="1" aria-label="' + esc(text('Increase quantity')) + '">+</button></div>';
        const input = d.querySelector('[name=guests]');
        const hint = document.createElement('p');
        hint.className = 'kot-guest-summary';
        hint.setAttribute('role','status');
        d.querySelector('section').append(hint);
        if (pending) input.value = pending.guests;
        const sync = () => {
            const count = Number(input.value);
            const locked = !!pending;
            const valid = Number.isInteger(count) && count >= 1 && count <= 1000;
            hint.textContent = text('Current') + ' · ' + (sale.person_count ?? '—');
            if (seats && valid) {
                const sum = count + seats.other;
                const parts = seats.other ? count + ' + ' + seats.other + ' = ' + sum : String(sum);
                hint.textContent += '   ·   ' + P.i18n.t('lang_table_capacity','Seat capacity') + ' ';
                const numbers = document.createElement('bdi');
                numbers.dir = 'ltr';
                numbers.textContent = parts + ' / ' + seats.limit;
                hint.append(numbers);
                hint.classList.toggle('over-capacity', sum > seats.limit);
            } else hint.classList.remove('over-capacity');
            input.disabled = locked;
            submit.textContent = locked ? text('Retry') : saveLabel;
            d.querySelectorAll('[data-guests]').forEach(b => { b.disabled = locked; });
            d.querySelectorAll('[data-guests]').forEach(b => b.setAttribute('aria-pressed', String(input.value !== '' && Number(b.dataset.guests) === count)));
            d.querySelector('[data-guest-step="-1"]').disabled = locked || count <= 1;
            d.querySelector('[data-guest-step="1"]').disabled = locked || count >= 1000;
        };
        const edit = () => { alert.textContent = ''; sync(); };
        d.querySelectorAll('[data-guests]').forEach(b => b.onclick = () => { input.value = b.dataset.guests; edit(); });
        d.querySelectorAll('[data-guest-step]').forEach(b => b.onclick = () => {
            input.value = Math.min(1000, Math.max(1, Math.trunc(Number(input.value) || 0) + Number(b.dataset.guestStep)));
            edit();
        });
        input.addEventListener('input', edit);
        sync();
        if (pending) submit.focus();
        else { input.focus(); input.select(); }
        const matches = result => result?.request_id === pending.request_id &&
            result.orderId === saleId && result.guests === pending.guests;
        const status = async () => {
            if (!current()) return;
            const result = await request('post', endpoint + '/status', {
                branchId: outlet, request_id: pending.request_id
            }).catch(() => null);
            return matches(result) ? result.state : undefined;
        };
        function release() {
            if (localStorage.getItem(key) === saved) localStorage.removeItem(key);
            saved = pending = null;
        }
        d.save(async form => {
            if (!current() || localStorage.getItem(key) !== saved) throw new Error(text('Please retry'));
            if (!pending) {
                const intent = {
                    branchId: outlet, orderId: saleId, request_id: requestId(), guests: Number(form.get('guests')),
                    reviewed: { guests: Number(sale.person_count || 0), table: String(sale.table_number ?? '') }
                };
                localStorage.setItem(key, JSON.stringify(intent));
                saved = JSON.stringify(intent);
                pending = intent;
            }
            const section = d.querySelector('section');
            section.inert = true;
            try {
                let failure;
                const result = await request('post', endpoint, pending).catch(error => { failure = error; });
                const state = matches(result) && result.state === 'completed' ? 'completed' : await status();
                if (state === 'completed') {
                    release();
                    if (current()) refresh();
                    return;
                }
                if (state === 'cancelled') {
                    release();
                    if (current() && d.open) seats = occupied(await readFloor());
                }
                sync();
                if (failure?.message === 'Choose a table with enough seats.' && seats)
                    throw new Error(P.i18n.t('lang_table_max_capacity','Maximum seats') + ' · ' + seats.limit);
                throw failure || new Error(text('Please retry'));
            } finally { section.inert = false; }
        });
    }
    async function transfer(saleId) {
        const branchId = branch(), operator = P.local.get('userid'), route = location.hash;
        const current = () => branch() === branchId && P.local.get('userid') === operator && location.hash === route;
        const [sale, floor] = await Promise.all([request('get', 'sales/' + saleId), request('get', 'captain/v1/tables', { branchId: branch() })]);
        if (!current()) return;
        if (!floor.canMerge || String(sale._id) !== String(saleId)) throw new Error(text('Permission is required'));
        const lines = (sale.restaurant_details?.rounds?.flatMap(r => r.items) || []).filter(line => Number(line.quantity) > 0);
        const destinations = floor.tables.filter(t => t.status === 'available' && String(t.tableorder_value) !== String(sale.table_number));
        const key = 'posnic.kot.transfer:' + location.origin + ':' + branchId + ':' + saleId;
        const retryHint = text('Retry the saved transfer to confirm its result');
        let saved = localStorage.getItem(key);
        let intent = JSON.parse(saved || 'null'), editing = null;
        if (saved && (!intent?.requestId || intent.orderId !== saleId || intent.branchId !== branchId))
            throw new Error(text('Please retry'));
        const d = dialog('Transfer items', sale);
        d.classList.add('kot-transfer-dialog');
        showTicket(d, sale);
        let picker;
        function releasePicker() {
            if (picker?.data('select2')) picker.off('.destination').select2('destroy');
            picker = null;
        }
        d.addEventListener('close', releasePicker, {once:true});
        function destinationPicker() {
            const field = d.querySelector('select[name=table]');
            field.disabled = !destinations.length;
            picker = destinationChoice(d,field,update);
        }
        d.querySelector('footer [data-close]').textContent = text('Close');
        const section = d.querySelector('section'), submit = d.querySelector('[type=submit]');
        const back = document.createElement('button'); back.type = 'button'; back.hidden = true; back.textContent = P.i18n.t('lang_back_title', 'Back');
        submit.before(back);
        const direction = (target, guests) => '<div class="kot-transfer-direction">' +
            '<span>' + esc(text('From')) + '</span><strong><bdi>' + esc(orderLabel(sale)) + '</bdi></strong>' +
            '<span>' + esc(text('To')) + '</span><strong>' + esc(text('Table')) + ' <bdi>' + esc(target.tableorder_value) + '</bdi></strong>' +
            '<span>' + esc(text('Guests')) + '</span><strong>' + esc(guests) + '</strong></div>';
        const lineValues = () => lines.map((line, i) => ({ id: line.id, quantity: Number(d.querySelector('[name=qty' + i + ']').value), servedQuantity: Number(d.querySelector('[name=served' + i + ']')?.value || 0) })).filter(l => l.quantity > 0);
        function update() {
            lines.forEach((line, i) => {
                const qty = d.querySelector('[name=qty' + i + ']'), served = d.querySelector('[name=served' + i + ']');
                d.querySelector('[data-transfer-row="' + i + '"]').toggleAttribute('data-transferring', Number(qty.value) > 0);
                if (served) {
                    const count = Math.max(0, Math.min(Number(line.quantity), Number(qty.value) || 0));
                    served.min = Math.max(0, count - (Number(line.quantity) - Number(line.served)));
                    served.max = Math.min(count, Number(line.served));
                    served.value = Math.min(Number(served.max), Math.max(Number(served.min), Number(served.value) || 0));
                    served.disabled = !count;
                }
                d.querySelector('[data-step="' + i + ':-1"]').disabled = Number(qty.value) <= 0;
                d.querySelector('[data-step="' + i + ':1"]').disabled = Number(qty.value) >= Number(line.quantity);
            });
            const items = lineValues();
            submit.disabled = !destinations.length || !items.length || !section.querySelector('[name=table]').value;
            d.querySelector('[data-transfer-count]').textContent = text('Quantity') + ': ' + Number(items.reduce((n,l) => n + l.quantity, 0).toFixed(3));
        }
        function edit() {
            back.hidden = true; submit.textContent = text('Review transfer'); submit.disabled = !destinations.length || !lines.length;
            section.innerHTML = '<div class="kot-transfer-fields"><label>' + esc(text('Choose a destination table')) + '<select name="table" required><option value="">—</option>' + destinations.map(t => '<option value="' + esc(t.id) + '">' + esc(text('Table') + ' ' + t.tableorder_value) + '</option>').join('') + '</select></label>' + field('Guests', 'guests', 1, 'type="number" min="1" max="1000" step="1" required') + '</div><div class="kot-destination-list"></div>' +
                (!destinations.length ? '<p role="status">' + esc(P.i18n.t('lang_no_available_tables', 'No available tables.')) + '</p>' : '') +
                '<div class="kot-transfer-list">' + lines.map((line,i) => '<article data-transfer-row="' + i + '"><div class="kot-transfer-name"><strong>' + esc(line.name) + '</strong><small>' + esc(text('Quantity')) + ': ' + esc(line.quantity) + ' · ' + esc(text('Served')) + ': ' + esc(line.served || 0) + '</small></div><div class="kot-transfer-stepper"><button type="button" data-step="' + i + ':-1" aria-label="' + esc(text('Decrease quantity') + ' · ' + line.name) + '">−</button><input aria-label="' + esc(text('Quantity') + ' · ' + line.name) + '" name="qty' + i + '" type="number" min="0" max="' + esc(line.quantity) + '" step="0.001" value="0" required><button type="button" data-step="' + i + ':1" aria-label="' + esc(text('Increase quantity') + ' · ' + line.name) + '">+</button></div>' +
                (line.served ? '<label class="kot-transfer-served">' + esc(text('Served quantity to transfer')) + '<input name="served' + i + '" type="number" min="0" max="' + esc(line.served) + '" step="0.001" value="0" required></label>' : '') + '</article>').join('') + '</div><p data-transfer-count role="status"></p>';
            if (editing) for (const [name,value] of editing) { const field = d.querySelector('[name="' + name + '"]'); if (field) field.value = value; }
            destinationPicker();
            section.oninput = section.onchange = update;
            section.onclick = event => {
                const control = event.target.closest('[data-step]'); if (!control) return;
                const [index,delta] = control.dataset.step.split(':').map(Number), input = d.querySelector('[name=qty' + index + ']');
                input.value = Number(Math.max(0, Math.min(Number(input.max), (Number(input.value) || 0) + delta)).toFixed(3)); update();
            };
            update();
        }
        function review(value, candidate) {
            const target = destinations.find(t => t.id === candidate.destination.primaryId);
            const amounts = [value?.totalMinor, value?.source?.totalMinor, value?.destination?.totalMinor];
            if (!target || value?.sourceId !== String(saleId) ||
                typeof value.revision !== 'string' || !/^[a-f0-9]{64}$/.test(value.revision) ||
                !Number.isInteger(value.currencyDigits) || value.currencyDigits < 0 || value.currencyDigits > 4 ||
                typeof value.currencySymbol !== 'string' ||
                !amounts.every(n => Number.isSafeInteger(n) && n >= 0) || amounts[0] !== amounts[1] + amounts[2])
                throw new Error(text('Please retry'));

            const money = n => {
                const digits = value.currencyDigits, raw = String(n).padStart(digits + 1, '0');
                return '<bdi>' + esc(value.currencySymbol + (digits ? raw.slice(0,-digits) + '.' + raw.slice(-digits) : raw)) + '</bdi>';
            };
            const summary = direction(target, candidate.destination.guests) + '<div class="kot-transfer-review">' + candidate.items.map(item => '<p><strong>' + esc(item.quantity + ' × ' + lines.find(l => l.id === item.id)?.name) + '</strong>' + (item.servedQuantity ? '<small>' + esc(text('Served')) + ': ' + esc(item.servedQuantity) + '</small>' : '') + '</p>').join('') + '</div><div class="kot-transfer-totals"><p>' + esc(text('Remaining on this order')) + '<strong>' + money(value.source.totalMinor) + '</strong></p><p>' + esc(text('Transfer total')) + '<strong>' + money(value.destination.totalMinor) + '</strong></p></div>';
            releasePicker();
            section.oninput = section.onchange = section.onclick = null;
            section.innerHTML = summary;
            back.hidden = false; submit.textContent = text('Confirm transfer');
        }
        back.onclick = () => { if (localStorage.getItem(key)) return; intent = null; d.querySelector('[role=alert]').textContent = ''; edit(); };
        if (intent) { section.textContent = retryHint; submit.textContent = text('Retry'); } else edit();
        // Retry the identical operation. Never replace a recovery opened by another window.
        d.querySelector('form').onsubmit = async event => {
            event.preventDefault();
            if (!d.open || !current()) { d.close(); return; }
            if (localStorage.getItem(key) !== saved) {
                submit.disabled = true;
                d.querySelector('[role=alert]').textContent = P.i18n.t('lang_unavailable', 'Unavailable');
                return;
            }
            if (submit.disabled || !d.querySelector('form').reportValidity()) return;
            submit.disabled = true; back.disabled = true; section.inert = true; d.querySelector('[role=alert]').textContent = '';
            try {
                if (!intent) {
                    const form = new FormData(d.querySelector('form')), items = lineValues();
                    if (!items.length) throw new Error(P.i18n.t('lang_enter_a_quantity_for_at_least_one_line', 'Enter a quantity for at least one line.'));
                    const preview = await request('post', 'captain/v1/tables/transfer/preview', { branchId: branch(), orderId: saleId, items });
                    if (!d.open || !current()) { d.close(); return; }
                    editing = [...form.entries()];
                    const candidate = { branchId, orderId: saleId, requestId: requestId(), revision: preview?.revision, items, destination: { tableIds: [form.get('table')], primaryId: form.get('table'), guests: Number(form.get('guests')) } };
                    // A failed preview must leave the next submit in read-only review mode.
                    review(preview, candidate);
                    intent = candidate;
                    back.disabled = false;
                    back.focus();
                } else {
                    if (!saved) {
                        localStorage.setItem(key, JSON.stringify(intent));
                        saved = JSON.stringify(intent);
                    }
                    back.hidden = true;
                    const result = await request('post', 'captain/v1/tables/transfer/complete', intent);
                    if (result?.state !== 'completed' || result.requestId !== intent.requestId ||
                        result.sourceId !== intent.orderId || !result.destinationId)
                        throw new Error(retryHint);
                    if (localStorage.getItem(key) === saved) localStorage.removeItem(key);
                    d.close();
                    if (current()) refresh();
                }
            } catch (error) {
                const alert = d.querySelector('[role=alert]');
                alert.textContent = error.message;
                if (saved) {
                    submit.textContent = text('Retry');
                    if (error.message === text('Please retry')) alert.textContent = retryHint;
                    else if (error.message !== retryHint && section.textContent !== retryHint)
                        alert.append(' ', retryHint);
                }
            } finally {
                section.inert = false;
                submit.disabled = false;
                back.disabled = false;
                if (saved && d.open && current()) submit.focus();
            }
        };
    }
    function showTicket(d, sale) {
        // A table can have more than one open bill.
        if (sale.sales_id) {
            const code = document.createElement('bdi');
            code.textContent = sale.sales_id;
            d.querySelector('.kot-action-context').append(' · ', P.i18n.t('lang_order', 'Order'), ' ', code);
        }
    }
    async function handover(saleId) {
        const outlet = branch(), actor = P.local.get('userid'), route = location.hash;
        const current = () => outlet === branch() && actor === P.local.get('userid') && route === location.hash;
        const [staff, sale] = await Promise.all([request('get', 'sales/handoverStaff', { branchId: branch() }), request('get', 'sales/' + saleId)]);
        if (!current()) return;
        if (String(sale._id) !== String(saleId)) throw new Error(text('Please retry'));
        const reviewed = {
            staffId: String(sale.assigned_staff?.id || sale.client?.staff_id || ''),
            revision: new Date(sale.order_revision || 0).getTime(),
            table: String(sale.table_number ?? '')
        };
        const d = dialog('Hand over order', sale);
        showTicket(d, sale);
        d.querySelector('h3').id = 'kot-handover-title';
        d.setAttribute('aria-labelledby','kot-handover-title');
        d.classList.add('kot-handover-dialog');
        const submit = d.querySelector('[type=submit]');
        submit.textContent = text('Hand over order');
        submit.disabled = true;
        d.querySelector('footer [data-close]').textContent = text('Close');
        d.querySelector('section').innerHTML = '<label>' + esc(text('Find staff')) + '<input type="search" data-staff-search autocomplete="off" placeholder="' + esc(text('Search by name or email')) + '"></label><p class="kot-staff-help">' + esc(text('Choose who will take over this order.')) + '</p><div class="kot-staff-list" role="group" aria-label="' + esc(text('Staff')) + '"></div><p data-staff-empty role="status" hidden></p>';
        const search = d.querySelector('[data-staff-search]');
        search.dir = 'auto';
        const list = d.querySelector('.kot-staff-list');
        list.innerHTML = staff.map(s => '<label class="kot-staff-choice"><input type="radio" name="staff" required value="' + esc(s.id) + '"><span><strong>' + esc(s.name || s.username) + '</strong>' + (s.username && s.username !== s.name ? '<small>' + esc(s.username) + '</small>' : '') + '</span></label>').join('');
        const rows = [...list.children];
        const summary = document.createElement('div');
        summary.className = 'kot-handover-summary';
        summary.setAttribute('role','status');
        d.querySelector('footer').before(summary);
        const owner = sale.assigned_staff?.name || staff.find(s => s.id === reviewed.staffId)?.name;
        const showRecipient = () => {
            const selected = list.querySelector('input:checked');
            const recipient = selected && staff.find(s => String(s.id) === selected.value);
            submit.disabled = !recipient;
            summary.replaceChildren();
            for (const [label, value] of [[text('From'), owner], [text('To'), recipient?.username || recipient?.name]]) {
                if (!value) continue;
                const row = document.createElement('span'), name = document.createElement('bdi');
                name.textContent = value;
                row.append(label + ' ', name);
                summary.append(row);
            }
        };
        search.oninput = () => {
            const query = search.value.trim().toLocaleLowerCase();
            rows.forEach((row, index) => {
                row.hidden = ![staff[index].name, staff[index].username].filter(Boolean).join(' ').toLocaleLowerCase().includes(query);
                if (row.hidden) row.querySelector('input').checked = false;
            });
            showRecipient();
            list.scrollTop = 0;
            const empty = d.querySelector('[data-staff-empty]');
            empty.hidden = rows.some(row => !row.hidden);
            empty.textContent = text(staff.length ? PosnicPro.i18n.t('lang_kot_staff_no_match', 'No matching staff. Try another search.') : PosnicPro.i18n.t('lang_kot_staff_empty', 'No staff available for handover.'));
        };
        list.onchange = showRecipient;
        search.onkeydown = event => {
            if (event.isComposing || event.repeat) return;
            if (['ArrowUp','ArrowDown','Enter'].includes(event.key)) {
                event.preventDefault();
                const visible = rows.filter(row => !row.hidden);
                if (visible.length) visible[event.key === 'ArrowUp' ? visible.length - 1 : 0].querySelector('input').focus();
                if (event.key === 'Enter' && visible.length === 1) {
                    visible[0].querySelector('input').checked = true;
                    showRecipient();
                }
            }
        };
        search.oninput();
        search.focus();
        const id = requestId();
        d.save(async form => {
            if (!current()) throw new Error(text('Please retry'));
            const staffId = form.get('staff');
            const section = d.querySelector('section');
            section.inert = true;
            try {
                const result = await request('post', 'sales/handoverOrder', {
                    branchId: outlet, saleId, staffId, requestId: id, reviewed
                });
                if (result?.staff?.id !== staffId) throw new Error(text('Please retry'));
                if (current()) refresh();
            } finally { section.inert = false; }
        });
    }

    async function split(table) {
        const scope = branch(), actor = P.local.get('userid'), route = location.hash;
        const current = () => branch() === scope && P.local.get('userid') === actor && location.hash === route;
        const snapshot = await request('get', 'sales/guestBills/table', { branchId: scope, ...(table.startsWith('takeaway:') ? {saleId:table.slice(9)} : {table_number:table}) });
        if (!current()) return;
        const d = dialog('Split payment', table.startsWith('takeaway:') ? { dine_type: 'Take away' } : { table_number: table });
        d.classList.add('kot-share-dialog');
        d.querySelector('h3').id = 'kot-share-title';
        d.setAttribute('aria-labelledby','kot-share-title');
        d.querySelector('footer [data-close]').textContent = text('Close');
        d.querySelector('[type=submit]').textContent = text('Review payment');
        d.querySelector('section').innerHTML = field('Guests', 'guests', snapshot.guests, 'type="number" min="2" max="20" step="1" required') +
            '<label>' + esc(text('Split by')) + '<select name="mode"><option value="equal">' + esc(text('Equal shares')) + '</option><option value="items">' + esc(text('Items')) + '</option></select></label><div data-allocations></div>';
        const guests = d.querySelector('[name=guests]');
        const mode = d.querySelector('[name=mode]');
        const list = d.querySelector('[data-allocations]');
        const choices = new Map();
        const guestName = index => text('Guest') + ' ' + (index + 1);
        const validCount = () => guests.validity.valid && Number.isInteger(guests.valueAsNumber);
        const assigned = line => choices.get(line.id) ?? 'all';
        const missing = line => assigned(line) !== 'all' && assigned(line) >= guests.valueAsNumber;
        const selectGuest = text('Select') + ' · ' + text('Guest');
        const optionLabel = value => value === 'all' ? text('Share equally') : guestName(value);
        let locale;
        try { [locale] = Intl.getCanonicalLocales((document.documentElement.lang || navigator.language || 'en').replace(/_/g,'-')); }
        catch { locale = 'en'; }
        const qty = new Intl.NumberFormat(locale,{maximumFractionDigits:12});
        const money = amount => CaptainMoney.format(CaptainMoney.fromMinor(amount,snapshot),snapshot,locale);
        const summary = document.createElement('div');
        summary.className = 'kot-share-summary';
        summary.setAttribute('role','status');
        list.after(summary);
        if (window.CaptainMoney && Number.isSafeInteger(snapshot.totalMinor)) {
            const total = document.createElement('bdi');
            total.translate = false;
            total.textContent = money(snapshot.totalMinor);
            d.querySelector('.kot-action-context').append(' · ', P.i18n.t('lang_total_title','Total'), ' ', total);
        }
        function draft() {
            const plan = { mode: mode.value, guests: Array.from({length:guests.valueAsNumber},(_,i)=>guestName(i)), allocations:{} };
            if (plan.mode === 'items') for (const line of snapshot.lines) {
                const value = assigned(line);
                plan.allocations[line.id] = plan.guests.map((_,g)=>value === 'all' || value === g ? 1 : 0);
            }
            return plan;
        }
        function preview(plan) {
            summary.replaceChildren();
            if (!validCount()) return;
            if (plan.mode === 'items') {
                if (snapshot.lines.some(missing)) return selectGuest;
                const empty = plan.guests.filter((_,g)=>!snapshot.lines.some(line=>plan.allocations[line.id][g]));
                if (empty.length) return text('Assign') + ' · ' + text('Items') + ' · ' + empty.join(', ');
            }
            // Old cached shells can still request the authoritative payment review.
            if (!window.GuestBillMath || !window.CaptainMoney) return;
            try {
                const shares = window.GuestBillMath.split(snapshot,plan);
                summary.innerHTML = shares.map(share=>'<div><bdi>' + esc(share.name) +
                    '</bdi><strong translate="no" data-share-minor="' + esc(share.totalMinor) +
                    '"><bdi>' + esc(money(share.totalMinor)) + '</bdi></strong></div>').join('');
            } catch { return text('Please retry'); }
        }
        function updateSummary() {
            d.querySelector('[role=alert]').textContent = '';
            if (!validCount()) { summary.replaceChildren(); return; }
            const issue = preview(draft());
            if (issue) summary.textContent = issue;
        }
        const picker = document.createElement('div');
        picker.className = 'kot-share-picker';
        picker.id = 'kot-share-picker';
        picker.innerHTML = '<input type="search" autocomplete="off" aria-label="' + esc(text('Search')) +
            '" placeholder="' + esc(text('Search')) + '"><div role="group"></div><p role="status" hidden>' +
            esc(P.i18n.t('lang_no_matches','No matches.')) + '</p>';
        const search = picker.querySelector('input'), options = picker.querySelector('[role=group]');
        let trigger;
        function dismiss(restore = false) {
            if (!trigger) return;
            const button = trigger;
            trigger = null;
            button.setAttribute('aria-expanded','false');
            picker.remove();
            if (restore) button.focus();
        }
        function allocations() {
            dismiss();
            list.replaceChildren();
            updateSummary();
            if (mode.value !== 'items' || !validCount()) return;
            snapshot.lines.forEach((line,i) => {
                const row = document.createElement('div');
                row.className = 'kot-share-row';
                const label = qty.format(line.quantity) + ' × ' + line.name;
                const amount = Number.isSafeInteger(line.amountMinor) && window.CaptainMoney
                    ? CaptainMoney.format(CaptainMoney.fromMinor(line.amountMinor,snapshot),snapshot,locale) : '';
                row.innerHTML = '<div id="kot-dish-' + i + '"><bdi>' + esc(label) + '</bdi>' +
                    (amount ? '<strong translate="no"><bdi>' + esc(amount) + '</bdi></strong>' : '') + '</div>' +
                    '<button type="button" data-dish="' + i + '" id="kot-owner-' + i + '" aria-labelledby="kot-dish-' +
                    i + ' kot-owner-' + i + '" aria-expanded="false" aria-invalid="' + missing(line) + '">' +
                    esc(missing(line) ? selectGuest : optionLabel(assigned(line))) + '</button>';
                list.append(row);
            });
        }
        function browse(button) {
            if (trigger === button) return dismiss(true);
            dismiss();
            trigger = button;
            const line = snapshot.lines[Number(button.dataset.dish)];
            trigger.setAttribute('aria-expanded','true');
            options.setAttribute('aria-labelledby','kot-dish-' + button.dataset.dish);
            search.value = '';
            picker.querySelector('[role=status]').hidden = true;
            options.replaceChildren();
            for (const value of ['all', ...Array.from({length:guests.valueAsNumber},(_,i)=>i)]) {
                const choice = document.createElement('button');
                choice.type = 'button';
                choice.textContent = optionLabel(value);
                choice.setAttribute('aria-pressed',String(value === assigned(line)));
                choice.onclick = () => {
                    choices.set(line.id,value);
                    d.querySelector('[role=alert]').textContent = '';
                    button.textContent = optionLabel(value);
                    button.setAttribute('aria-invalid','false');
                    dismiss(true);
                    updateSummary();
                };
                options.append(choice);
            }
            button.after(picker);
            search.focus();
        }
        list.addEventListener('click', event => {
            const button = event.target.closest('[data-dish]');
            if (button) browse(button);
        });
        d.addEventListener('focusin', event => {
            if (trigger && event.target !== trigger && !picker.contains(event.target)) dismiss();
        });
        search.oninput = () => {
            const term = search.value.trim().toLocaleLowerCase();
            for (const option of options.children) option.hidden = !option.textContent.toLocaleLowerCase().includes(term);
            picker.querySelector('[role=status]').hidden = !!options.querySelector('button:not([hidden])');
        };
        picker.onkeydown = event => {
            if (event.isComposing) return;
            const visible = Array.from(options.querySelectorAll('button:not([hidden])'));
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                dismiss(true);
            } else if (event.key === 'Enter' && event.target === search) {
                event.preventDefault();
                if (!event.repeat) visible[0]?.click();
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const index = visible.indexOf(event.target);
                const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? visible.length - 1 : index - 1;
                visible[(next + visible.length) % visible.length]?.focus();
            }
        };
        guests.oninput = guests.onchange = mode.onchange = allocations;
        updateSummary();
        guests.focus();
        guests.select();
        d.save(async () => {
            if (!current()) throw new Error(text('Permission is required'));
            const plan = draft();
            const issue = preview(plan);
            if (issue) {
                const invalid = snapshot.lines.findIndex(missing);
                list.querySelector('[data-dish="' + Math.max(0,invalid) + '"]')?.focus();
                throw new Error(issue);
            }
            await CaptainPayments.open(table, scope, { revision: snapshot.revision, plan });
        });
    }
    function mount(sale) {
        const id = String(sale._id || sale.id);
        const anchor = $('#kot_table_details .kot-modify-btn').filter(function () { return String($(this).attr('data-sale-id')) === id; }).closest('.kot-item');
        if (!anchor.length) return;
        // The compact sales list omits allergies. Reuse this authorized full
        // ticket and match preparations by line, never by product or position.
        const lines = new Map();
        for (const item of sale.items || []) {
            if (!item?.line_id) continue;
            const key = String(item.line_id);
            lines.set(key, lines.has(key) ? null : item);
        }
        anchor.find('[data-dish-line]').each(function () {
            const cell = $(this);
            cell.children('.kot-workspace-allergy').remove();
            const item = lines.get(this.dataset.dishLine);
            if (item) cell.append(allergySummary(item));
        });
        anchor.find('.kot-workspace-tools').remove();
        const tools = $('<section class="kot-workspace-tools"></section>');
        const actions = $('<div class="kot-workspace-actions"></div>');
        const add = (label, fn) => actions.append(button(label, function () { run(this, fn); }));
        add('Order details', () => notes(id));
        if (sale.dine_type === 'Dine-in' && sale.table_number) {
            add('Move table', () => move(id));
            add('Merge tables', () => move(id, true));
            add('Transfer items', () => transfer(id));
            add('Number of guests', () => covers(id));
        }
        add('Hand over order', () => handover(id));
        if (window.CaptainPayments && sale.table_number) CaptainPayments.available().then(enabled => {
            if (enabled && tools[0].isConnected) {
                add('Split payment', () => split(sale.table_number));
                add('Collect payment', () => CaptainPayments.open(sale.table_number, branch()));
            }
        });
        tools.append(actions);
        const details = sale.restaurant_details;
        if (details?.preparation_note) tools.append($('<p class="kot-workspace-note"></p>').text(details.preparation_note));
        if (details?.rounds) {
            const kitchen = $('<details class="kot-workspace-kitchen" open></details>').append($('<summary></summary>').text(text('Kitchen progress')));
            details.rounds.forEach((round, index) => {
                const group = $('<div class="kot-workspace-round"></div>');
                const at = round.fired_at || round.ordered_at;
                group.append($('<h6></h6>').text('KOT ' + (index + 1) + (at ? ' · ' + new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '')));
                round.items.forEach(line => {
                    const row = $('<div class="kot-workspace-line"></div>');
                    const label = $('<div></div>').append($('<strong></strong>').text(line.quantity + ' × ' + line.name));
                    const prep = [line.note, line.course, line.seat ? text('Seat') + ' ' + line.seat : ''].filter(Boolean);
                    if (prep.length) label.append($('<small></small>').text(prep.join(' · ')));
                    label.append(allergySummary(line));
                    row.append(label, $('<span></span>').text(line.served + '/' + line.quantity + ' ' + text('Served')));
                    if (line.remaining > 0) row.append(button(line.held ? PosnicPro.i18n.t('lang_kot_workspace_send', 'Send to kitchen') : PosnicPro.i18n.t('lang_kot_workspace_serve', 'Mark served'), function () {
                        run(this, async () => {
                            await request('post', line.held ? 'sales/fireKitchenItems' : 'sales/serveKitchenItems', {
                                saleId: id, branchId: branch(), requestId: requestId(),
                                items: line.held ? [line.id] : [{ id: line.id, quantity: line.quantity }]
                            }); refresh();
                        });
                    }));
                    group.append(row);
                });
                kitchen.append(group);
            });
            tools.append(kitchen);
            const remaining = details.rounds.flatMap(r => r.items).filter(l => !l.held).reduce((n, l) => n + l.remaining, 0);
            anchor.find('.kot-serve-all').prop('disabled', remaining === 0);
        }
        anchor.append(tools);
    }
    const style = document.createElement('style');
    style.textContent = '.kot-workspace-tools{padding:16px;background:#f6f8fc;border:1px solid #e1e7f0;border-radius:12px;margin:12px 15px}.kot-workspace-actions{display:flex;flex-wrap:wrap;gap:8px}.kot-workspace-kitchen{margin-top:16px}.kot-workspace-kitchen summary{cursor:pointer;font-weight:600}.kot-workspace-round{padding-top:14px}.kot-workspace-line{display:flex;align-items:center;gap:16px;padding:12px 0;border-top:1px solid #e1e7f0}.kot-workspace-line>div{flex:1;min-width:0}.kot-workspace-line small{display:block;overflow-wrap:anywhere}.kot-workspace-dialog{width:min(640px,94vw);max-height:90vh;border:1px solid #dce3ed;border-radius:16px;padding:0;color:#17314f;background:#fff;box-shadow:0 24px 80px #10203c33}.kot-workspace-dialog::backdrop{background:#14243866}.kot-workspace-dialog form{display:flex;flex-direction:column;max-height:88vh}.kot-workspace-dialog header,.kot-workspace-dialog footer{display:flex;gap:12px;align-items:center;padding:18px 24px;border-bottom:1px solid #e1e7f0}.kot-workspace-dialog h3{flex:1;margin:0;font-size:20px}.kot-workspace-dialog section{padding:20px 24px;overflow:auto}.kot-workspace-dialog label{display:block;margin:0 0 16px}.kot-workspace-dialog input:not([type=checkbox]),.kot-workspace-dialog textarea,.kot-workspace-dialog select{display:block;width:100%;min-height:42px;padding:10px;border:1px solid #c7d3e3;border-radius:8px;margin-top:6px;color:inherit;background:#fff;font:inherit}.kot-workspace-dialog input:focus,.kot-workspace-dialog textarea:focus,.kot-workspace-dialog select:focus{outline:2px solid #0969da;outline-offset:2px}.kot-workspace-dialog button{min-height:40px;border:1px solid #ccd7e6;border-radius:8px;padding:8px 16px;background:#fff;color:inherit;cursor:pointer}.kot-workspace-dialog .primary{background:#0969da;color:#fff;border-color:#0969da}.kot-workspace-dialog footer{justify-content:flex-end;border-top:1px solid #e1e7f0}.kot-workspace-dialog fieldset{border:1px solid #e1e7f0;border-radius:10px;padding:16px;margin:16px 0}.kot-workspace-dialog legend{font-size:16px;width:auto;padding:0 8px}.kot-workspace-dialog .fields{display:grid;grid-template-columns:1fr 2fr;gap:16px}.kot-workspace-dialog [role=alert]{color:#b42318;margin:0;padding:0 24px}.kot-workspace-dialog .check{display:flex;gap:8px;align-items:center}#kot_details_panel{min-width:0}#kot_tables_grid>*{min-width:0}#kot_table_details .btn-group{flex-wrap:wrap}#kot_table_details .kot-item table{table-layout:auto}@media(max-width:767px){.kot-workspace-line{flex-wrap:wrap}.kot-workspace-line>div{flex-basis:100%}}';
    style.textContent += '.kot-workspace-dialog{background:var(--theme-card-bg,#fff);color:var(--theme-text-primary,#17314f);border-color:var(--theme-border-color,#dce3ed)}.kot-workspace-dialog input:not([type=checkbox]),.kot-workspace-dialog textarea,.kot-workspace-dialog select,.kot-workspace-dialog button{background:var(--theme-card-bg,#fff);border-color:var(--theme-border-color,#dce3ed)}.kot-workspace-dialog .primary{background:var(--theme-btn-primary-bg,#0969da);border-color:var(--theme-btn-primary-bg,#0969da);color:var(--theme-btn-primary-text,#fff)}.kot-workspace-dialog header,.kot-workspace-dialog footer{border-color:var(--theme-border-color,#dce3ed)}.kot-workspace-dialog button:disabled{opacity:.5;cursor:default}.kot-merge-source,.kot-merge-preview{display:flex;flex-direction:column;gap:6px;border:1px solid var(--theme-border-color,#dce3ed);border-radius:10px;padding:14px;margin-bottom:16px;background:var(--theme-table-header-bg,#f7f9fc)}.kot-merge-preview{border-color:var(--theme-primary-color,#0969da)}.kot-merge-preview[hidden]{display:none}.kot-merge-source span,.kot-merge-preview span,.kot-merge-help{font-size:13px;color:var(--theme-text-muted,#66758a)}.kot-merge-source strong,.kot-merge-preview strong{font-size:19px}.kot-merge-help{line-height:1.5;margin:10px 0 0}';
    style.textContent += '.kot-workspace-dialog,.kot-workspace-dialog *{box-sizing:border-box}.kot-action-context{display:block;font-size:13px;font-weight:500;margin-top:7px;color:var(--theme-text-muted,#66758a)}.kot-transfer-dialog{width:min(740px,94vw)}.kot-transfer-dialog [hidden]{display:none!important}.kot-transfer-fields{display:grid;grid-template-columns:minmax(0,1fr) 100px;gap:18px}.kot-transfer-list article{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px 14px;padding:13px 8px;border-bottom:1px solid var(--theme-border-color,#dce3ed);border-radius:6px}.kot-transfer-list article[data-transferring]{background:var(--theme-card-bg,#fff);color:var(--theme-text-primary,#17314f);border-inline-start:4px solid var(--theme-primary-color,#125b42);padding-inline-start:4px}.kot-transfer-name{min-width:0;overflow-wrap:anywhere}.kot-transfer-name strong{display:block;font-size:14px}.kot-transfer-name small{display:block;font-size:12px;color:var(--theme-text-muted,#66758a);margin-top:5px}.kot-transfer-stepper{display:flex;align-items:center;gap:5px}.kot-transfer-dialog .kot-transfer-stepper input{width:68px;min-height:44px;margin:0;text-align:center;padding:6px}.kot-transfer-stepper button{min-width:44px;min-height:44px;padding:5px;font-size:19px}.kot-transfer-dialog .kot-transfer-served{grid-column:1/-1;display:flex;justify-content:space-between;align-items:center;gap:12px;margin:0;font-size:12px;color:var(--theme-text-muted,#66758a)}.kot-transfer-dialog .kot-transfer-served input{width:68px;min-height:34px;padding:5px;margin:0;text-align:center}.kot-transfer-direction{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px;border:1px solid var(--theme-border-color,#dce3ed);border-radius:10px;background:var(--theme-table-header-bg,#f7f9fc);margin-bottom:12px}.kot-transfer-direction span{font-size:12px;color:var(--theme-text-muted,#66758a)}.kot-transfer-direction strong{display:block;margin-top:4px;font-size:18px;color:var(--theme-text-primary,#17314f)}.kot-transfer-review p{margin:0;padding:12px 0;border-bottom:1px solid var(--theme-border-color,#dce3ed)}.kot-transfer-review small{display:block;margin-top:5px}.kot-transfer-totals p{display:flex;justify-content:space-between;gap:10px}.kot-transfer-dialog [data-transfer-count]{font-size:13px;text-align:right;margin:14px 0 0}.kot-transfer-dialog footer{flex-shrink:0}.kot-transfer-dialog section{min-height:0}@media(max-width:480px){.kot-transfer-dialog section{padding:14px}.kot-transfer-fields{gap:10px;grid-template-columns:minmax(0,1fr) 80px}.kot-transfer-list article{grid-template-columns:1fr}.kot-transfer-stepper{justify-self:end}.kot-transfer-dialog footer{padding:12px;gap:8px}}';
    style.textContent += '.kot-workspace-dialog.kot-guests-dialog{width:min(460px,calc(100vw - 32px))}.kot-guests-dialog .kot-action-context{font-size:15px;margin-top:8px;color:var(--theme-text-primary,#183153)}.kot-guest-presets{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:22px}.kot-guest-presets button{min-height:48px;font-size:18px}.kot-guest-presets button[aria-pressed=true]{background:var(--theme-primary,#0667ed);color:#fff;border-color:var(--theme-primary,#0667ed)}.kot-guest-count{display:flex;align-items:flex-end;justify-content:center;gap:12px}.kot-guest-count label{width:110px;margin:0;text-align:center}.kot-guest-count input{text-align:center;font-size:22px;height:48px;appearance:textfield}.kot-guest-count input::-webkit-inner-spin-button{appearance:none}.kot-guest-count button{width:48px;height:48px;font-size:22px;flex:none}.kot-guests-dialog [role=alert]:empty{display:none}';
        style.textContent += '.kot-handover-dialog section{min-height:0}.kot-handover-dialog header,.kot-handover-dialog footer{flex-shrink:0}.kot-staff-help{font-size:14px;color:var(--theme-text-muted,#66758a);margin:0 0 12px}.kot-staff-list{max-height:320px;overflow:auto;display:grid;gap:8px;padding:3px}.kot-handover-dialog .kot-staff-choice{display:flex;align-items:center;gap:12px;margin:0;padding:14px;border:1px solid var(--theme-border-color,#dce3ed);border-radius:10px;cursor:pointer}.kot-staff-choice:hover,.kot-staff-choice:has(input:checked){background:var(--theme-table-row-hover,#eef5ff);border-color:#0969da}.kot-handover-dialog .kot-staff-choice input[type=radio]{width:18px;height:18px;min-height:18px;margin:0;padding:0;flex:none;accent-color:#0969da}.kot-staff-choice span{min-width:0;overflow-wrap:anywhere}.kot-staff-choice strong{font-size:16px}.kot-staff-choice small{display:block;margin-top:4px;font-size:13px;color:var(--theme-text-muted,#66758a)}.kot-handover-dialog [hidden]{display:none!important}';
    style.textContent += '.kot-transfer-dialog .kot-action-context{overflow-wrap:anywhere}.kot-transfer-fields .select2-container{margin-top:6px}.kot-transfer-dialog .select2-selection--single{display:flex;align-items:center;min-height:46px;height:auto;border-radius:8px}.kot-transfer-dialog .select2-selection--single .select2-selection__rendered{white-space:normal;overflow-wrap:anywhere}.kot-transfer-dialog .select2-selection--single .select2-selection__arrow{height:100%}.kot-transfer-dialog .select2-results__option{min-height:44px;overflow-wrap:anywhere}.kot-transfer-dialog .select2-results__options{max-height:min(180px,30vh)}';
    style.textContent += '.kot-workspace-allergy{margin-block:4px;padding-inline-start:6px;border-inline-start:3px solid var(--theme-danger-color,#f04438);overflow-wrap:anywhere}';
    style.textContent += `
        .kot-share-dialog section{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);column-gap:14px}
        .kot-share-dialog section>label{display:flex;flex-direction:column;justify-content:end;min-width:0}
        .kot-share-dialog section>label select,.kot-share-dialog section>label input{min-height:46px}
        .kot-share-dialog [data-allocations]{grid-column:1/-1}
        .kot-share-picker input::placeholder{color:inherit;opacity:.8}
        @media(max-width:420px){.kot-share-dialog section{grid-template-columns:minmax(0,1fr)}}
        .kot-workspace-dialog .kot-share-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,42%);align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--theme-border-color,#ccd7e6);overflow-wrap:anywhere}
        .kot-share-row strong{display:block;font-variant-numeric:tabular-nums;margin-top:3px}
        .kot-workspace-dialog .kot-share-row button{min-height:44px;overflow-wrap:anywhere}
        .kot-share-row [data-dish]::after{content:'▾';margin-inline-start:8px}
        .kot-share-row [aria-invalid=true]{outline:2px solid var(--theme-danger-color,currentColor)}
        .kot-share-picker{grid-column:1/-1;padding:4px}
        .kot-share-picker [role=group]{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(120px,100%),1fr));gap:6px;max-height:24vh;overflow:auto;padding:5px}
        .kot-share-picker [aria-pressed=true],.kot-share-row button:hover{box-shadow:inset 0 -3px var(--theme-primary-color,currentColor)}
        .kot-workspace-dialog .kot-share-row :focus-visible{outline:2px solid currentColor;outline-offset:2px}
        .kot-share-picker [hidden]{display:none}
    `;
    document.head.append(style);
    const layout = document.createElement('style');
    layout.textContent = '#kot_tables_grid .kot-table-box{aspect-ratio:auto!important;min-height:74px!important;margin-bottom:0!important}#kot_tables_grid .kot-table-box h2{font-size:26px!important;color:#125b42!important}#kot_table_details .kot-item>div>div:last-child{flex-wrap:wrap;gap:12px}#kot_table_details .kot-item .btn{min-height:38px}#infobar-settings-sidebar-table-selection.sidebarview,#infobar-settings-sidebar-table-selection.sidebarshow{width:min(1040px,100vw)}#infobar-settings-sidebar-table-selection .contentbar-new{padding:24px}#infobar-settings-sidebar-table-selection .card{border-radius:14px;box-shadow:none}#infobar-settings-sidebar-table-selection .card-header{background:transparent;text-align:left!important}#infobar-settings-sidebar-table-selection .table_select{height:64px!important;border-width:1px!important}#infobar-settings-sidebar-table-selection .table_select>div{border:0!important}#infobar-settings-sidebar-table-selection .person_select{height:56px!important;flex-direction:row!important;gap:8px}#infobar-settings-sidebar-table-selection .person_select>div{display:none}#infobar-settings-sidebar-table-selection #custom_table_input,#infobar-settings-sidebar-table-selection #kot_custom_person_input{height:56px!important}#infobar-settings-sidebar-table-selection #kot_order_next_btn{background:#0869da;color:#fff;border-color:#0869da;min-height:44px}@media(max-width:767px){#kot_tables_grid{grid-template-columns:repeat(4,minmax(0,1fr))!important}#infobar-settings-sidebar-table-selection .contentbar-new{padding:12px}}';
    document.head.append(layout);
    P.kotWorkspace = { mount, notes, move, covers, handover, split, transfer, editPayload };
    window.addEventListener('captain:payment-recorded', refresh);
})();
