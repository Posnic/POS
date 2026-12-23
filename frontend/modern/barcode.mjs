import { canSell } from './units.mjs';
// Submit one explicit lookup at a time. A second scan can arrive before
// the first response. Keep its code and give each shared barcode a decision.
export function mountBarcode(root, { seller, t = (_, english) => english, lookup, search, shelf, add, remaining, money, on, busy, signal, ready }) {
    const find = selector => root.querySelector(selector);
    const mode = find('#barcode-mode'), notice = find('#scan-notice');
    const dialog = find('#barcode-picker'), list = find('#barcode-options');
    const queue = [];
    let running = false;
    const exact = () => mode.getAttribute('aria-pressed') === 'true';
    function choose(matches, code) {
        find('#scanned-code').textContent = code;
        list.replaceChildren();
        return new Promise(resolve => {
            let selected;
            for (const item of matches) {
                const option = document.createElement('button');
                const name = document.createElement('strong');
                const detail = document.createElement('span');
                name.textContent = item.name;
                const available = remaining(item);
                const show = field => !item.fields || item.fields.includes(field);
                const parts = [];
                if (show('price')) parts.push(money(item.price));
                if (show('sku') && item.sku) parts.push('SKU ' + item.sku);
                if (show('barcode') && item.barcode) parts.push(item.barcode);
                if (show('category') && item.category) parts.push(item.category);
                if (show('supplier') && item.supplier) parts.push(item.supplier);
                if (show('location') && item.locations?.length) parts.push(item.locations.join(' · '));
                if (!canSell(item, available)) {
                    option.disabled = true;
                    parts.push('Unavailable');
                } else if (show('stock') && Number.isFinite(available)) parts.push(available + ' available');
                detail.textContent = parts.join(' · ');
                option.append(name, detail);
                option.onclick = () => {
                    if (!dialog.open || option.disabled) return;
                    selected = item;
                    dialog.close();
                };
                list.append(option);
            }
            dialog.addEventListener('close', () => {
                list.replaceChildren();
                // Re-establish a caret after the dialog restores focus. Never
                // select over a partial scan already arriving in search.
                search.focus();
                search.setSelectionRange(search.value.length, search.value.length);
                resolve(selected);
            }, {once:true, signal});
            dialog.showModal();
        });
    }
    async function drain() {
        running = true;
        busy(true);
        const failures = [];
        try {
            while (queue.length && !signal.aborted) {
                const code = queue.shift();
                notice.textContent = 'Looking up ' + code + '…';
                try {
                    if (code.length > 80) throw Error('Barcode too long. Check the code.');
                    const matches = await lookup(code);
                    if (signal.aborted) return;
                    if (!matches.length) throw Error('No matching barcode. Check the code.');
                    const item = matches.length === 1 ? matches[0] : await choose(matches, code);
                    if (!item) {
                        failures.push(code + ' · Cancelled');
                    } else if (!canSell(item, remaining(item))) {
                        failures.push(item.name + ' · Not enough stock');
                    } else {
                        if (!await add(item)) failures.push(code + ' · Cancelled');
                    }
                } catch (error) {
                    failures.push(code + ' · ' + error.message);
                }
            }
        } finally {
            running = false;
            if (!signal.aborted) {
                notice.textContent = failures.join(' / ');
                busy(false);
                ready();
            }
        }
    }
    function submit(value = search.value) {
        const code = value.trim();
        if (!code) return;
        search.value = '';
        shelf();
        if(seller && /^PNSELL1-/i.test(code)){
            seller.scan(code);
            return;
        }
        queue.push(code);
        if (!running) void drain();
    }
    on(find('#cancel-scan'),'click',()=>dialog.close());
    on(mode,'click',()=>{
        mode.setAttribute('aria-pressed', String(!exact()));
        search.placeholder = exact() ? t('lang_modern_scan', t('lang_barcode_title', 'Scan or type a barcode')) : t('lang_modern_product_hint', t('lang_search_or_scan_barcode', 'Name, SKU or barcode'));
        notice.textContent = '';
        shelf();
        search.focus();
    });
    on(find('#lookup-code'),'click',()=>submit());
    return {
        exact, submit,
        enter() {
            if (!exact() && !(seller && /^PNSELL1-/i.test(search.value.trim())) && !/^\d{7,}$/.test(search.value.trim())) return false;
            submit();
            return true;
        }
    };
}
