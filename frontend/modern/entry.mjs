import { language, direction, checkoutText } from './language.mjs';
import { mountSale } from './new-sale.mjs';
import { layoutPreference, resumableExchange } from './layout.mjs';
import { checkout } from './checkout.mjs';
import { mountDesktop, mountBranchTray } from './desktop.mjs';

const root = document.querySelector('main');
const releaseDesktop = mountDesktop(root);
let releaseBranches;
window.addEventListener('pagehide', event => {
    if (!event.persisted) { releaseBranches?.(); releaseDesktop(); }
});
const client = window.PosnicPro;
const goClassic = () => location.replace('dashboard.html#/sales/new');

async function start() {
    const locale = language(client.local, new URL(location.href).searchParams.get('lang'));
    document.documentElement.lang = locale;
    document.documentElement.dir = direction(locale);
    const journal = window.PosnicOrderJournal.create(localStorage, () => ({
        server:location.origin + '/', branch:client.local.get('branch_id_set'), user:client.local.get('userid')
    }));
    // An existing sale may need confirmation even after the register
    // closes. Classic recovery checks the original account and request.
    // A single exchange still needs the live register capability check.
    const saved=journal.pending();
    if (saved.length && !(saved.length===1 && saved[0].payload.exchangeReturn)) return goClassic();
    const labels = checkoutText(locale, client.local, API_URL).then(t => {
        client.i18n={t,code:()=>locale,_dict:t.dictionary};
        document.title = 'Posnic · ' + t('lang_new_sale', 'New sale');
        if (root.firstElementChild) root.firstElementChild.textContent = t('lang_loading_3', 'Loading…');
        return t;
    });
    const [t, session] = await Promise.all([labels, new Promise((resolve,reject) =>
        client.get({url:'sales/modern/context',data:{register_id:client.local.get('cash_register_id') || ''}},resolve,() => reject(Error('Unable to open this register.'))))]);
    if (session.pendingHolds?.length) {
        if (session.user !== client.local.get('userid') || session.branch !== client.local.get('branch_id_set'))
            return goClassic();
        // Another tab may already have the full display snapshot. Never
        // replace its payload, submit automatically or reconstruct a cart.
        const existing = new Set(journal.pending().map(entry => entry.id));
        for (const request of session.pendingHolds) {
            if (!existing.has(request.idempotencyKey)) journal.save(request);
        }
        return goClassic();
    }
    const choice = layoutPreference(localStorage, {
        shop:session.branch, user:session.user, device:client.requestDeviceId()
    });
    const scope = JSON.stringify([session.user, session.branch]);
    const defaults = JSON.parse(sessionStorage.getItem('posnic.modern.defaults.' + scope) || 'null');
    if (!Array.isArray(defaults) || !defaults.includes('F2')) return goClassic();
    const bindings = window.createTillKeys(defaults, client.local);
    if (bindings.profile() !== 'posnic.keys.v1.' + scope) return goClassic();
    const pending=journal.pending();
    const pendingExchange=resumableExchange(pending,session);
    if (pending.length && !pendingExchange) return goClassic();
    const api = checkout(client, {
        journal,pendingExchange,
        ...session, previewRoute:'sales/modern/total',
        image: name => {
            if (!name || name === 'item.svg') return '/public/static/images/default/item.svg';
            const url = new URL(name, location.href);
            return url.origin === location.origin ? url.href : '';
        }
    });
    if (!choice.read().modern) return goClassic();
    const firstPage = await api.loadTiles(0);
    function open() {
        const dispose = mountSale(root, {
            loadDenominations:()=>new Promise((resolve,reject)=>client.get({url:'setting/getDenomAll'},
                response=>resolve((response.data||[]).map(row=>row.denom_value)),reject)),
            ...api, saleTimeZone:session.saleTimeZone, shop:session.shop, registerName:session.register?.name, locale, t, currency:session.currency, digits:session.digits, catalog:firstPage.products, firstPage, customers:[],
            bindings, sellerClient:session.salesTeamEnabled ? client : null, tipsEnabled:session.tipsEnabled === true, couponsEnabled:session.couponsEnabled === true, chargesEnabled:session.chargesEnabled === true, quickEdit:session.quickEdit === true, askQuantity:session.askQuantity === true, scale:session.scaleEnabled ? window.WeightBridge : null, autoFocus:sessionStorage.getItem('posnic.modern.focus.' + scope) !== 'false',
            classic() {
                if (choice.choose('classic', () => !root.querySelector('#classic').disabled) && dispose()) goClassic();
            }
        });
        releaseBranches = mountBranchTray(root, client, session, id => {
            if (!dispose()) return false;
            releaseBranches?.();
            location.replace('dashboard.html?fromModern=1#/branches/' + encodeURIComponent(id) + '/change');
            return true;
        });
    }
    open();
}
start().catch(error => {
    root.textContent = error.message;
    const back = document.createElement('button');
    back.textContent = 'Back to Classic';
    back.onclick = goClassic;
    root.after(back);
});
