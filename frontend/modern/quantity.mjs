import { fitsStock } from './units.mjs';
import { decimalValue } from './weight.mjs';

export function readQuantity(text, locale, item, balance, current = 0) {
    const value = decimalValue(text, locale, 3);
    if (!(value > 0) || value > 100000 || value + current > 100000)
        throw Error('Enter a positive quantity with up to three decimal places. The line limit is 100,000.');
    if (item.whole && !Number.isInteger(value)) throw Error('This unit needs a whole number.');
    if (!fitsStock(value,item.factor??1,balance))
        throw Error('Not enough stock. Enter a smaller quantity.');
    return value;
}

export function mountQuantity(root, {on, signal, locale, money, remaining}) {
    const dialog = document.createElement('dialog');
    dialog.id = 'ask-quantity';
    dialog.setAttribute('aria-labelledby','quantity-title quantity-name');
    dialog.innerHTML = `<form>
        <h2 id="quantity-title">Add quantity</h2>
        <strong id="quantity-name"></strong>
        <p id="quantity-price"></p>
        <label><span></span><input id="quantity-value" inputmode="decimal" autocomplete="off"
            aria-describedby="quantity-hint quantity-keys quantity-error"></label>
        <p id="quantity-hint"></p>
        <p id="quantity-keys">Enter or Tab adds · Esc cancels</p>
        <p role="alert" id="quantity-error"></p>
        <footer><button type="button" id="cancel-quantity">Cancel</button>
        <button class="primary" id="add-quantity">Add to sale</button></footer>
    </form>`;
    root.append(dialog);
    const get = selector => dialog.querySelector(selector);
    const input = get('input'), error = get('#quantity-error');
    const number = new Intl.NumberFormat(locale,{maximumFractionDigits:3,useGrouping:false}).format;
    let active;
    function finish(value) {
        const prompt = active;
        active = null;
        prompt?.resolve(value);
    }
    // Escape or an external close cancels. A queued close from a previous
    // submission must not cancel a new prompt opened by the next scan.
    on(dialog,'close',()=>{ if (!dialog.open) finish(); });
    on(get('#cancel-quantity'),'click',()=>dialog.close());
    on(input,'input',()=>{
        input.removeAttribute('aria-invalid');
        error.textContent = '';
    });
    // The Classic manual add prompt accepts plain Tab. Keep modified Tab
    // for focus travel and ordinary Tab order when editing a cart line.
    on(input,'keydown',event=>{
        if (event.isComposing || event.key!=='Tab' || event.shiftKey || event.ctrlKey ||
            event.altKey || event.metaKey || !active || active.edit) return;
        event.preventDefault();
        if (!event.repeat) get('form').requestSubmit();
    });
    on(get('form'),'submit',event=>{
        event.preventDefault();
        if (!dialog.open || !active) return;
        const {item,current,edit} = active;
        try {
            const credit = edit ? current * (item.factor ?? 1) : 0;
            const value = readQuantity(input.value,locale,item,remaining(item)+credit,edit ? 0 : current);
            dialog.close();
            // Apply the edit before the next keyboard event can use the old
            // quote. Native close events may arrive after a payment shortcut.
            finish(value);
        } catch (e) {
            error.textContent = e.message;
            input.setAttribute('aria-invalid','true');
            input.focus();
            input.select();
        }
    });
    return (item,current = 0,edit = false,initial) => new Promise(resolve=>{
        if (active || signal.aborted) return resolve();
        active = {item,current,edit,resolve};
        const unit = item.selectedUnit || item.baseUnit || '';
        const balance = remaining(item);
        const details = [];
        if (current) details.push(number(current)+' '+unit+' in cart');
        if (Number.isFinite(balance) && (!item.fields || item.fields.includes('stock')))
            details.push(number(Math.max(0,balance))+' '+(item.baseUnit || unit)+' left');
        get('#quantity-title').textContent = edit ? 'Edit quantity' : 'Add quantity';
        get('#quantity-name').textContent = item.name;
        get('#quantity-price').textContent = money(item.price)+(unit ? ' / '+unit : ' each');
        get('label span').textContent = (edit ? 'New quantity' : 'Quantity to add')+(unit ? ' ('+unit+')' : '');
        get('#quantity-keys').hidden = edit;
        get('#quantity-hint').textContent = details.join(' · ');
        get('#add-quantity').textContent = edit ? 'Update quantity' : 'Add to sale';
        error.textContent = '';
        input.removeAttribute('aria-invalid');
        input.inputMode = item.whole ? 'numeric' : 'decimal';
        input.value = initial ?? number(edit ? current : 1);
        dialog.showModal();
        input.focus();
        if(initial===undefined)input.select();
        else input.setSelectionRange(input.value.length,input.value.length);
    });
}
