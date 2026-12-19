import { mountSale } from './new-sale.mjs';
import { layoutPreference } from './layout.mjs';
import { checkout } from './checkout.mjs';
import { mountDesktop } from './desktop.mjs';

const root = document.querySelector('main');
const releaseDesktop = mountDesktop(root);
window.addEventListener('pagehide', event => {
    if (!event.persisted) releaseDesktop();
});
const client = window.PosnicPro;
const goClassic = () => location.replace('dashboard.html#/sales/new');

async function start() {
    const session = await new Promise((resolve,reject) =>
        client.get('sales/modern/context',resolve,() => reject(Error('Unable to open this register.'))));
    const choice = layoutPreference(localStorage, {
        shop:session.branch, user:session.user, device:client.requestDeviceId()
    });
    const scope = JSON.stringify([session.user, session.branch]);
    const keys = JSON.parse(sessionStorage.getItem('posnic.modern.keys.' + scope) || '{}');
    const language = new URL(location.href).searchParams.get('lang');
    if (language && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(language)) {
        document.documentElement.lang = language;
        document.documentElement.dir = /^(ar|he|fa|ur)\b/i.test(language) ? 'rtl' : 'ltr';
    }
    const journal = window.PosnicOrderJournal.create(localStorage, () => ({
        server:location.origin + '/', branch:client.local.get('branch_id_set'), user:client.local.get('userid')
    }));
    if (journal.pending().length) return goClassic();
    const api = checkout(client, {
        journal,
        ...session, previewRoute:'sales/modern/total',
        image: name => {
            const url = new URL(name, location.href);
            return url.origin === location.origin ? url.href : '';
        }
    });
    if (!choice.read().modern) return goClassic();
    const catalog = await api.products('');
    function open() {
        const dispose = mountSale(root, {
            ...api, shop:session.shop, locale:document.documentElement.lang, currency:session.currency, digits:session.digits, catalog, customers:[],
            shortcuts(e) {
                if (e.getModifierState('AltGraph') || e.defaultPrevented ||
                    (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)) return;
                const key = e.key.length === 1 ? e.key.toUpperCase() : e.key;
                const chord = (e.ctrlKey ? 'Ctrl+' : '') + (e.metaKey ? 'Meta+' : '') +
                    (e.altKey ? 'Alt+' : '') + (e.shiftKey ? 'Shift+' : '') + key;
                return Object.keys(keys).find(action => keys[action] === chord);
            },
            classic() {
                if (choice.choose('classic', () => !root.querySelector('#classic').disabled) && dispose()) goClassic();
            }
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
