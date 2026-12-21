import { layoutPreference, resumableExchange } from './layout.mjs';

// Classic owns this boundary. Nothing from its cart or DOM is passed to Modern.
export function emptyRegister(client, doc = document, recoverySession) {
    const sale = client.sales;
    if (!sale || sale.SaleAction !== 'add' || ![null, 'add', 'Add'].includes(sale.saleProcess) ||
        sale.submissionInProgress || sale._loadingPaymentMethods || sale._searchScanPending ||
        sale.paymentOnlyMode || sale.kotPaymentMode || sale.editSaleAction || sale.refundSaleAction ||
        sale.salesExchange || sale._sourceQuoteId || sale._orderRequestId || sale.selectedTable ||
        sale.addSalesLineTable.length || sale.returnSalesLineTable.length || sale.SaleTableLineItems.length)
        return false;
    if (doc.querySelector('#sales_new_items_tbody tr[id^="touch_row_"], #sale_charges_list > *, ' +
        '#infobar-settings-sidebar-tender-details.sidebarview, .modal.show, dialog[open], ' +
        '#posnic-lock.is-open, .editable-open, .swal2-show')) return false;
    // Classic fills the branch's default customer even on an empty till.
    // Compare every editable field so an unsaved change still blocks navigation.
    let original;
    try { original = JSON.parse(client.local.get('defaultcustomer')); }
    catch { return false; }
    if (!original?.customer_id || !sale.defaultCustomer) return false;
    for (const key of ['id','name','address','phone','email','gst_number']) {
        const field = doc.getElementById('sales_new_customer_' + key);
        if (!field || field.value !== String(original['customer_' + key] ?? '')) return false;
    }
    const fields = ['sales_new_item_name','sales_coupon_code','sales_description',
        'payment_description','discount_description'];
    if (fields.some(id => {
        const field = doc.getElementById(id);
        return !field || String(field.value || '').trim();
    })) return false;
    const discount = doc.getElementById('extraDisc');
    if (!discount || Number(discount.textContent.trim()) !== 0 ||
        Number(doc.getElementById('sale_tip_input')?.value || 0) !== 0) return false;
    try {
        const pending=sale.submissionJournal().pending();
        return !pending.length || !!resumableExchange(pending,recoverySession);
    }
    catch { return false; }
}

export async function install(client) {
    if (client.modernLayout || !client.local?.get('userid')) return;
    // A native tray selection has no underlying Classic page to return to.
    const route = location.hash;
    if (location.search === '?fromModern=1' && /^#\/branches\/[a-f0-9]{24}\/change$/i.test(route)) {
        history.replaceState(history.state, '', location.pathname + route);
        const user = client.local.get('userid');
        const shop = client.local.get('branch_id_set');
        const cancel = event => {
            if (location.hash !== route || !event.target.closest('#branch_register_swipe .infobar-settings-close') ||
                user !== client.local.get('userid') || shop !== client.local.get('branch_id_set')) return;
            if (!layoutPreference(localStorage, {shop, user, device:client.requestDeviceId()}).read().modern) return;
            event.stopPropagation();
            location.replace('modern.html');
        };
        document.addEventListener('click', cancel, true);
        window.addEventListener('hashchange', () => document.removeEventListener('click', cancel, true), {once:true});
    }
    const session = await new Promise(resolve => client.get({
        url: 'sales/modern/context', data:{register_id:client.sales.saleRegisterId()}, quietStatuses: [403, 404]
    }, resolve, () => resolve(null)));
    if (!session?.branch || !session.user) return;
    const device = client.requestDeviceId();
    const preference = layoutPreference(localStorage, {shop:session.branch, user:session.user, device});
    const header = document.getElementById('sale-header-actions');
    if (!header) return;
    const t = (key, fallback) => client.i18n.t(key, fallback);
    const eligible = () => location.hash === '#/sales/new' &&
        client.userACL?.sales?.write === true && client.local.get('userid') === session.user &&
        client.local.get('branch_id_set') === session.branch && client.requestDeviceId() === device;
    const group = document.createElement('span');
    group.id = 'layout-choice';
    group.hidden = true;
    const modern = document.createElement('button'), later = document.createElement('button');
    for (const button of [modern,later]) {
        button.type = 'button';
        button.className = 'btn btn-outline-secondary btn-sm';
        group.append(button);
    }
    header.append(group);
    modern.id = 'modern-checkout';
    modern.dataset.searchAliases = 'new look|checkout layout|modern checkout';
    later.dataset.t = 'lang_layout_later';
    later.textContent = t('lang_layout_later', 'Maybe later');
    function refresh() {
        group.hidden = !eligible();
        const state = preference.read();
        const offer = state.offer && !client.workspaceLayout && !document.body.classList.contains('posnic-workspace');
        later.hidden = !offer;
        modern.dataset.t = offer ? 'lang_try_new_layout' : 'lang_modern_checkout';
        modern.textContent = offer ? t('lang_try_new_layout', 'Try the new look') :
            t('lang_modern_checkout', 'Modern checkout');
    }
    later.onclick = () => {
        preference.choose('later', eligible);
        refresh();
        modern.focus();
    };
    const ready = () => emptyRegister(client,document,preference.read().modern ? session : null);
    modern.onclick = async () => {
        if (!eligible()) return refresh();
        if (!ready()) {
            client.alert('warning', t('lang_layout_busy','Finish or clear this sale before switching layouts.'));
            return;
        }
        // Read the device's existing preference without initializing a second
        // settings store. Safe mode may have no IndexedDB record.
        let focus;
        try { focus = await window.db?.saleAutoFocus?.get('1'); }
        catch { /* Keep the existing fallback if local settings are unavailable. */ }
        if (!eligible() || !ready()) return refresh();
        const page = new URL('modern.html', location.href);
        const scope = JSON.stringify([session.user, session.branch]);
        try {
            const key = 'posnic.modern.focus.' + scope;
            if (typeof focus?.addSale === 'boolean' && (!focus.branch_id || String(focus.branch_id) === session.branch))
                sessionStorage.setItem(key, String(focus.addSale));
            else sessionStorage.removeItem(key);
            sessionStorage.setItem('posnic.modern.defaults.' + scope, JSON.stringify(client.tillDefaults()));
        } catch {
            client.alert('warning', t('lang_layout_storage', 'Unable to save the layout on this device.'));
            return;
        }
        if (!preference.choose('modern', () => eligible() && ready())) {
            client.alert('warning', t('lang_layout_storage', 'Unable to save the layout on this device.'));
            return;
        }
        page.searchParams.set('lang', document.documentElement.lang || 'en');
        location.replace(page.href);
    };
    client.modernLayout = { available:eligible, focus() { refresh(); if (eligible()) modern.focus(); } };
    window.addEventListener('posnic-workspace-ready',refresh);
    window.addEventListener('hashchange',refresh);
    const observer = new MutationObserver(refresh);
    observer.observe(document.body, {attributes:true,attributeFilter:['class']});
    observer.observe(document.getElementById('sales_new'), {attributes:true,attributeFilter:['style','class']});
    refresh();
}
