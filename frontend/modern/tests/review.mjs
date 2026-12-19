import { mountSale } from '../new-sale.mjs';
import { layoutPreference } from '../layout.mjs';
import { checkout } from '../checkout.mjs';

const root = document.querySelector('main');
const client = window.PosnicPro;
const goClassic = () => location.replace('/public/dashboard.html#/sales/new');

async function start() {
    const session = await new Promise((resolve,reject) =>
        client.get('sales/review/context',resolve,() => reject(Error('Unable to open this register.'))));
    const choice = layoutPreference(localStorage, {
        shop:session.branch, user:session.user, device:client.requestDeviceId()
    });
    const api = checkout(client, {
        ...session, previewRoute:'sales/review/total',
        image: name => name
    });
    const preference = choice.read();
    if (!preference.offer && !preference.modern) return goClassic();
    const catalog = await api.products('');
    function open() {
        const dispose = mountSale(root, {
            ...api, shop:session.shop, locale:'en-IN', currency:session.currency, catalog, customers:[],
            shortcuts: e => ({ F2:'search', F9:'payment' })[e.key] ||
                (e.altKey && e.code === 'KeyC' ? 'customer' : null),
            classic() {
                if (choice.choose('classic', () => !root.querySelector('#classic').disabled) && dispose()) goClassic();
            }
        });
    }
    if (preference.modern) return open();
    root.className = 'modern-sale';
    root.innerHTML = `<section class="invite">
        <strong>Posnic</strong>
        <h1>New sale</h1>
        <p>Try an exact cash sale in the test bakery. Return to Classic whenever the cart is clear.</p>
        <button class="primary">Try the new look</button><button>Maybe later</button>
        <details><summary>About the design</summary>
          <h2>GPT 6.3 Astra</h2>
          <p>Our proposed design name for Posnic. Keep the next action easy to find and every amount easy to check, from the first sale of the day to the last.</p>
        </details>
    </section>`;
    const [modern, later] = root.querySelectorAll('button');
    modern.onclick = () => {
        if (choice.choose('modern', () => true)) open();
        else client.alert('error','Could not save the layout on this device.');
    };
    later.onclick = () => { choice.choose('later', () => true); goClassic(); };
}
start().catch(error => { root.textContent = error.message; });
