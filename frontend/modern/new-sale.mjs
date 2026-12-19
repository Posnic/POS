// The host provides the authorized catalog page, checkout service and configured keys.
export function mountSale(root, { catalog, products, customers, findCustomers, locale, currency, digits, shop, preview, pay, shortcuts, classic }) {
    const money = new Intl.NumberFormat(locale, { style: 'currency', currency,
        minimumFractionDigits: digits, maximumFractionDigits: digits }).format;
    const decimal = new Intl.NumberFormat(locale).formatToParts(1.1).find(p => p.type === 'decimal').value;
    const life = new AbortController();
    const on = (node, event, fn) => node.addEventListener(event, fn, { signal: life.signal });
    root.classList.add('modern-sale');
    root.innerHTML = `
      <header><strong></strong><span>New sale</span><button id="about-design" aria-haspopup="dialog">About</button><button id="classic">Classic</button></header>
      <dialog id="design-story" aria-labelledby="story-title">
        <form method="dialog">
          <h2 id="story-title">Posnic</h2>
          <h3>GPT 6.3 Astra</h3>
          <p>Our proposed design name for Posnic. Keep the next action easy to find and every amount easy to check, from the first sale of the day to the last.</p>
          <button>Close</button>
        </form>
      </dialog>
      <section id="products" aria-label="Products">
        <div id="receipt-status" aria-live="polite"></div>
        <label class="search">Search products<input type="search" autocomplete="off" placeholder="Product name or SKU"></label>
        <div class="shelf"></div>
      </section>
      <button id="open-cart" class="primary" aria-controls="sale-cart">
        <span>View cart</span><b></b>
      </button>
      <aside id="sale-cart" aria-label="Cart">
        <div class="cart-heading">
          <h1>Cart</h1>
          <button id="back-products" aria-controls="products">Back to products</button>
        </div>
        <label>Customer<select><option value="">Walk-in</option></select></label>
        <dialog id="customer-picker" aria-labelledby="find-title">
          <h2 id="find-title">Find customer</h2>
          <label>Name or phone<input type="search" autocomplete="off"></label>
          <div aria-live="polite"></div><button type="button" id="cancel-find">Cancel</button>
        </dialog>
        <div class="lines"></div>
        <div role="status"></div>
        <div class="discount"><label>Order discount<input inputmode="decimal" placeholder="0"></label>
          <button aria-label="Fixed discount" aria-pressed="true"></button>
          <button aria-label="Percentage discount" aria-pressed="false">%</button>
        </div>
        <div class="total">Total <output></output></div>
        <button class="primary" id="review" disabled>Review cash payment</button>
      </aside>
      <dialog id="cash" aria-labelledby="cash-title"><h2 id="cash-title">Cash payment</h2>
        <p></p><dl></dl><div role="alert"></div>
        <footer><button id="cancel">Back</button><button class="primary" id="confirm">Confirm cash</button></footer>
      </dialog>`;
    const get = selector => root.querySelector(selector);
    const search = get('.search input'), customer = get('select'), discount = get('.discount input');
    const fixed = get('.discount button'), percent = get('.discount button:last-child');
    const review = get('#review'), dialog = get('#cash'), confirm = get('#confirm');
    const status = get('[role=status]'), output = get('output'), lines = get('.lines');
    const cart = new Map();
    const compact = window.matchMedia('(max-width: 760px)');
    const openCart = get('#open-cart');
    const backProducts = get('#back-products');
    function showCart(active) {
        root.classList.toggle('show-cart',active);
    }
    on(openCart,'click',() => {
        showCart(true);
        backProducts.focus();
    });
    on(backProducts,'click',() => {
        showCart(false);
        search.focus();
    });
    on(compact,'change',() => {
        showCart(compact.matches && get('aside').contains(document.activeElement));
    });
    on(window,'beforeunload',event => {
        // An uncertain submission is already in the journal. Reload opens recovery.
        if (!uncertain && (pending || cart.size || customer.value || discount.value)) {
            event.preventDefault();
            event.returnValue = true;
        }
    });
    function amountDue(text) {
        output.textContent = text;
        openCart.querySelector('b').textContent = text;
    }
    let revision = 0, quote, pending = false, uncertain = false, percentage = false;
    get('strong').textContent = shop;
    fixed.textContent = currency;
    for (const c of customers) customer.add(new Option(c.name, c.id));
    const picker = get('#customer-picker');
    if (findCustomers) {
        const trigger = button('Choose customer', 'Walk-in', () => picker.showModal());
        trigger.id = 'choose-customer';
        customer.hidden = true;
        customer.after(trigger);
        const input = get('#customer-picker input'), results = get('#customer-picker div');
        let timer, generation = 0;
        function select(person) {
            customer.replaceChildren(new Option(person.name, person.id));
            trigger.textContent = person.name;
            trigger.setAttribute('aria-label', 'Choose customer, ' + person.name);
            picker.close();
            update();
        }
        function reset() {
            clearTimeout(timer);
            generation++;
            results.replaceChildren(button('Walk-in', 'Walk-in', () => select({name:'Walk-in', id:''})));
        }
        reset();
        on(get('#cancel-find'), 'click', () => picker.close());
        on(picker, 'close', () => { input.value = ''; reset(); });
        on(input, 'input', () => {
            reset();
            const token = generation, query = input.value.trim();
            if (!query) return;
            results.textContent = 'Searching…';
            timer = setTimeout(async () => {
                try {
                    const matches = await findCustomers(query);
                    if (token !== generation || life.signal.aborted) return;
                    results.replaceChildren(...matches.map(c => button(c.name, c.name, () => select(c))));
                    if (!matches.length) results.textContent = 'No matching customers';
                } catch (error) {
                    if (token === generation) results.textContent = error.message;
                }
            }, 180);
        });
    } else picker.remove();

    function button(label, text, action) {
        const b = document.createElement('button');
        b.textContent = text;
        b.setAttribute('aria-label', label);
        b.onclick = action;
        return b;
    }
    let searchVersion = 0, searchTimer, waiting = false, acceptUnique = false;
    function shelf() {
        clearTimeout(searchTimer);
        const version = ++searchVersion;
        waiting = acceptUnique = false;
        const term = search.value.trim();
        if (products && term) {
            waiting = true;
            get('.shelf').textContent = 'Searching…';
            searchTimer = setTimeout(async () => {
                try {
                    const matches = await products(term);
                    if (life.signal.aborted || version !== searchVersion) return;
                    waiting = false;
                    renderShelf(matches);
                    if (acceptUnique && document.activeElement === search && matches.length === 1)
                        get('.shelf button').click();
                } catch (error) {
                    if (version !== searchVersion || life.signal.aborted) return;
                    waiting = false;
                    get('.shelf').textContent = error.message;
                }
            }, 120);
            return;
        }
        renderShelf(catalog.filter(p => [p.name, p.sku].some(s =>
            s.toLocaleLowerCase(locale).includes(term.toLocaleLowerCase(locale)))));
    }
    function renderShelf(matches) {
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
        const qty = (cart.get(product.id)?.count || 0) + delta;
        if (qty > 0) cart.set(product.id, {item:product, count:qty});
        else cart.delete(product.id);
        lines.replaceChildren();
        for (const {item, count} of cart.values()) {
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
        if (!qty && !compact.matches) search.focus();
        else if (!qty) backProducts.focus();
        update();
    }
    async function update() {
        const version = ++revision;
        quote = null;
        review.disabled = true;
        get('#classic').disabled = !!(cart.size || discount.value || customer.value);
        const count = Array.from(cart.values()).reduce((sum,line) => sum + line.count,0);
        openCart.querySelector('span').textContent = count ? 'View cart (' + count + ')' : 'View cart';
        amountDue(cart.size ? '…' : money(0));
        get('#receipt-status').textContent = '';
        status.textContent = '';
        if (!cart.size) return;
        const raw = discount.value.trim().replace(/%$/, '').replace(decimal, '.');
        if (raw && !/^\d+(?:\.\d{1,2})?$/.test(raw)) {
            amountDue('—');
            status.textContent = 'Enter a valid discount';
            return;
        }
        const draft = {
            items: Array.from(cart.values(), ({item, count}) => ({
                item_id: item.id, item_name: item.name, item_quantity: count
            })),
            customer_id: customer.value,
            customer_name: customer.value ? customer.selectedOptions[0].text : 'Walk-In-Customer',
            extra_discount: Number(raw),
            extra_discount_type: percentage ? 'percent' : 'price'
        };
        try {
            const pricing = await preview(draft);
            if (version !== revision || life.signal.aborted) return;
            const total = pricing.header.salesTotalForDoc;
            if (!Number.isFinite(total) || total <= 0) throw Error('Check the amount due');
            quote = { draft, pricing, total, key: crypto.randomUUID() };
            amountDue(money(total));
            review.disabled = false;
        } catch (error) {
            if (version === revision) {
                status.textContent = error.message;
                amountDue('—');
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
        if (e.key !== 'Enter' || e.repeat || e.isComposing || !search.value.trim()) return;
        if (waiting) acceptUnique = true;
        else if (get('.shelf').childElementCount === 1) get('.shelf button').click();
    });
    on(get('#classic'), 'click', classic);
    on(get('#about-design'), 'click', () => get('#design-story').showModal());
    on(review, 'click', () => {
        if (!quote || pending) return;
        get('#cash p').textContent = customer.selectedOptions[0].text;
        const details = get('#cash dl');
        details.replaceChildren();
        function row(label, value) {
            const term = document.createElement('dt');
            const amount = document.createElement('dd');
            term.textContent = label;
            amount.textContent = money(value);
            details.append(term, amount);
        }
        const {items, header} = quote.pricing;
        for (const line of items) row(line.quantity + ' × ' + line.name, line.total);
        if (header.salesExtraDiscount) row('Order discount', -header.salesExtraDiscount);
        if (header.roundOffForDoc) row('Rounding', header.roundOffForDoc);
        row('Cash due', quote.total);
        get('[role=alert]').textContent = '';
        dialog.showModal();
    });
    on(get('#cancel'), 'click', () => dialog.close());
    on(dialog, 'cancel', e => { if (pending || uncertain) e.preventDefault(); });
    on(confirm, 'click', async () => {
        if (!quote || pending) return;
        pending = confirm.disabled = get('#cancel').disabled = true;
        try {
            const {draft,total,key} = quote;
            await pay(draft,total,key);
            uncertain = false;
            confirm.textContent = 'Confirm cash';
            dialog.close();
            cart.clear();
            lines.replaceChildren();
            customer.value = discount.value = search.value = '';
            if (findCustomers) {
                customer.replaceChildren(new Option('Walk-in', ''));
                get('#choose-customer').textContent = 'Walk-in';
                get('#choose-customer').setAttribute('aria-label', 'Choose customer');
            }
            mode(false);
            status.textContent = 'Cash sale recorded';
            get('#receipt-status').textContent = 'Cash sale recorded · ' + money(total);
            showCart(false);
            shelf();
            search.focus();
        } catch (error) {
            uncertain ||= !!error.uncertain;
            if (uncertain) confirm.textContent = 'Retry same sale';
            get('[role=alert]').textContent = uncertain
                ? 'Payment status unknown. Retry this sale without taking cash again.'
                : error.message;
        } finally {
            pending = confirm.disabled = false;
            get('#cancel').disabled = uncertain;
            if (dialog.open) confirm.focus();
        }
    });
    on(root, 'keydown', e => {
        if (dialog.open || picker.open || get('#design-story').open || e.repeat || e.isComposing) return;
        const action = shortcuts(e);
        if (!action) return;
        e.preventDefault();
        if (compact.matches) {
            if (action === 'payment' && review.disabled) return;
            showCart(action !== 'search');
            if (action === 'payment' || action === 'customer') backProducts.focus();
        }
        if (action === 'search') search.focus();
        if (action === 'discount') discount.focus();
        if (action === 'customer') findCustomers ? picker.showModal() : customer.focus();
        if (action === 'payment') review.click();
    });
    shelf();
    update();
    search.focus();
    return () => {
        if (pending || picker.open || cart.size || customer.value || discount.value) return false;
        life.abort();
        clearTimeout(searchTimer);
        root.replaceChildren();
        root.classList.remove('modern-sale','show-cart');
        return true;
    };
}
