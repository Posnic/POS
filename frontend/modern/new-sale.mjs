// The host provides the authorized catalog page, checkout service and configured keys.
export function mountSale(root, { catalog, customers, locale, currency, shop, preview, pay, shortcuts, classic }) {
    const money = new Intl.NumberFormat(locale, { style: 'currency', currency }).format;
    const decimal = new Intl.NumberFormat(locale).formatToParts(1.1).find(p => p.type === 'decimal').value;
    const life = new AbortController();
    const on = (node, event, fn) => node.addEventListener(event, fn, { signal: life.signal });
    root.classList.add('modern-sale');
    root.innerHTML = `
      <header><strong></strong><span>New sale</span><button id="classic">Classic</button></header>
      <section aria-label="Products">
        <label class="search">Search products<input type="search" autocomplete="off" placeholder="Product name or SKU"></label>
        <div class="shelf"></div>
      </section>
      <aside aria-label="Cart">
        <h1>Cart</h1>
        <label>Customer<select><option value="">Walk-in</option></select></label>
        <div class="lines"></div>
        <div role="status"></div>
        <div class="discount"><label>Order discount<input inputmode="decimal" placeholder="0"></label>
          <button aria-label="Fixed discount" aria-pressed="true"></button>
          <button aria-label="Percentage discount" aria-pressed="false">%</button>
        </div>
        <div class="total">Total <output></output></div>
        <button class="primary" id="review" disabled>Review cash payment</button>
      </aside>
      <dialog aria-labelledby="cash-title"><h2 id="cash-title">Cash payment</h2>
        <p></p><div role="alert"></div><button id="cancel">Back</button> <button class="primary" id="confirm">Confirm cash</button>
      </dialog>`;
    const get = selector => root.querySelector(selector);
    const search = get('.search input'), customer = get('select'), discount = get('.discount input');
    const fixed = get('.discount button'), percent = get('.discount button:last-child');
    const review = get('#review'), dialog = get('dialog'), confirm = get('#confirm');
    const status = get('[role=status]'), output = get('output'), lines = get('.lines');
    const cart = new Map();
    let revision = 0, quote, pending = false, percentage = false;
    get('strong').textContent = shop;
    fixed.textContent = currency;
    for (const c of customers) customer.add(new Option(c.name, c.id));

    function button(label, text, action) {
        const b = document.createElement('button');
        b.textContent = text;
        b.setAttribute('aria-label', label);
        b.onclick = action;
        return b;
    }
    function shelf() {
        const term = search.value.trim().toLocaleLowerCase(locale);
        const matches = catalog.filter(p => [p.name, p.sku].some(s => s.toLocaleLowerCase(locale).includes(term)));
        const grid = get('.shelf');
        grid.replaceChildren();
        for (const product of matches) {
            const b = button(product.name + ' ' + money(product.price), product.name, () => {
                change(product, 1);
                search.value = '';
                shelf();
                search.focus();
            });
            const image = document.createElement('img');
            image.src = product.image;
            image.alt = '';
            const price = document.createElement('b');
            price.textContent = money(product.price);
            b.prepend(image);
            b.append(price);
            grid.append(b);
        }
        if (!matches.length) grid.textContent = 'No matching products';
    }
    function change(product, delta) {
        const qty = (cart.get(product) || 0) + delta;
        if (qty > 0) cart.set(product, qty);
        else cart.delete(product);
        lines.replaceChildren();
        for (const [item, count] of cart) {
            const row = document.createElement('div');
            const name = document.createElement('b');
            name.textContent = item.name;
            const amount = document.createElement('span');
            amount.textContent = money(item.price) + ' each';
            row.append(name, amount, button('Decrease ' + item.name, '−', () => change(item, -1)),
                String(count), button('Increase ' + item.name, '+', () => change(item, 1)));
            lines.append(row);
            if (product === item) row.querySelectorAll('button')[delta > 0 ? 1 : 0].focus();
        }
        if (!qty) search.focus();
        update();
    }
    async function update() {
        const version = ++revision;
        quote = null;
        review.disabled = true;
        get('#classic').disabled = !!(cart.size || discount.value || customer.value);
        output.textContent = cart.size ? '…' : money(0);
        status.textContent = '';
        if (!cart.size) return;
        const raw = discount.value.trim().replace(/%$/, '').replace(decimal, '.');
        if (raw && !/^\d+(?:\.\d{1,2})?$/.test(raw)) {
            status.textContent = 'Enter a valid discount';
            return;
        }
        const draft = {
            items: Array.from(cart, ([p, quantity]) => ({ item_id: p.id, item_name: p.name, item_quantity: quantity })),
            customer_id: customer.value,
            extra_discount: Number(raw),
            extra_discount_type: percentage ? 'percent' : 'amount'
        };
        try {
            const total = await preview(draft);
            if (version !== revision || life.signal.aborted) return;
            if (!Number.isFinite(total) || total <= 0) throw Error('Check the amount due');
            quote = { draft, total, key: crypto.randomUUID() };
            output.textContent = money(total);
            review.disabled = false;
        } catch (error) {
            if (version === revision) {
                status.textContent = error.message;
                output.textContent = '—';
            }
        }
    }
    function mode(value) {
        percentage = value;
        fixed.setAttribute('aria-pressed', !value);
        percent.setAttribute('aria-pressed', value);
        update();
    }
    on(fixed, 'click', () => { discount.value = discount.value.replace(/%$/, ''); mode(false); });
    on(percent, 'click', () => mode(true));
    on(discount, 'input', () => {
        if (discount.value.endsWith('%')) mode(true);
        else if (!discount.value) mode(false);
        else update();
    });
    on(customer, 'change', update);
    on(search, 'input', shelf);
    on(search, 'keydown', e => {
        if (e.key === 'Enter' && !e.repeat && !e.isComposing && get('.shelf').childElementCount === 1)
            get('.shelf button').click();
    });
    on(get('#classic'), 'click', classic);
    on(review, 'click', () => {
        if (!quote || pending) return;
        get('dialog p').textContent = customer.selectedOptions[0].text + ' · ' + money(quote.total);
        get('[role=alert]').textContent = '';
        dialog.showModal();
    });
    on(get('#cancel'), 'click', () => dialog.close());
    on(dialog, 'cancel', e => { if (pending) e.preventDefault(); });
    on(confirm, 'click', async () => {
        if (!quote || pending) return;
        pending = confirm.disabled = get('#cancel').disabled = true;
        try {
            await pay(quote.draft, quote.total, quote.key);
            dialog.close();
            cart.clear();
            lines.replaceChildren();
            customer.value = discount.value = search.value = '';
            mode(false);
            status.textContent = 'Cash sale recorded';
            shelf();
            search.focus();
        } catch (error) {
            get('[role=alert]').textContent = error.message;
        } finally {
            pending = confirm.disabled = get('#cancel').disabled = false;
        }
    });
    on(root, 'keydown', e => {
        if (dialog.open || e.repeat || e.isComposing) return;
        const action = shortcuts(e);
        if (!action) return;
        e.preventDefault();
        if (action === 'search') search.focus();
        if (action === 'customer') customer.focus();
        if (action === 'payment') review.click();
    });
    shelf();
    update();
    search.focus();
    return () => {
        if (pending || cart.size || customer.value || discount.value) return false;
        life.abort();
        root.replaceChildren();
        root.classList.remove('modern-sale');
        return true;
    };
}
