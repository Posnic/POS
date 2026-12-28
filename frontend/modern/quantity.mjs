import { wholeUnitMessage } from './quantity.labels.mjs';
import { fitsStock } from './units.mjs';
import { decimalValue } from './weight.mjs';

const invalidQuantity = 'Enter a positive quantity with up to three decimal places. The line limit is 100,000.';

// Match keyboard.mjs even when the keyboard's digits differ from the
// outlet's default numbering system. Unicode decimal sets run from 0 to 9
// in order, with some sets adjacent. Leave barcode and money input alone.
const decimalDigit = /\p{Nd}/u;
function quantityValue(text, locale) {
    const normalized = text.replace(/\p{Nd}/gu, digit => {
        if (digit <= '9') return digit;
        const point = digit.codePointAt(0);
        let start = point;
        while (decimalDigit.test(String.fromCodePoint(start - 1))) start--;
        return String((point - start) % 10);
    });
    return decimalValue(normalized.replace('٫', '.'), locale, 3);
}

function wholeError(t, locale) {
    if (!t) return 'This unit needs a whole number.';
    const number = new Intl.NumberFormat(locale).format;
    return wholeUnitMessage(t)+' '+number(1)+' / '+number(2)+' / …';
}

export function readQuantity(text, locale, item, balance, current = 0, t) {
    const value = quantityValue(text, locale);
    if (!(value > 0) || value > 100000 || value + current > 100000)
        throw Error(t?.('lang_restock_quantity_invalid',invalidQuantity) ?? invalidQuantity);
    if (item.whole && !Number.isInteger(value)) throw Error(wholeError(t,locale));
    if (!fitsStock(value,item.factor??1,balance))
        throw Error(t ? t('lang_stock','Stock')+' · '+t('lang_insufficient','Insufficient') : 'Not enough stock. Enter a smaller quantity.');
    return value;
}

export function mountQuantity(root, {on, signal, locale, money, remaining, t = (_, fallback) => fallback}) {
    const dialog = document.createElement('dialog');
    dialog.id = 'ask-quantity';
    dialog.setAttribute('aria-labelledby','quantity-title quantity-name');
    dialog.innerHTML = `<form>
        <h2 id="quantity-title">Add quantity</h2>
        <strong><bdi id="quantity-name"></bdi></strong>
        <p id="quantity-price"></p>
        <label for="quantity-value"></label>
        <div class="quantity-step">
            <button type="button" id="quantity-less">−</button>
            <input dir="ltr" id="quantity-value" inputmode="decimal" autocomplete="off"
            aria-describedby="quantity-hint quantity-keys quantity-error">
            <button type="button" id="quantity-more">+</button>
        </div>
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
    get('#cancel-quantity').textContent = t('lang_cancel','Cancel');
    get('#quantity-less').setAttribute('aria-label',t('lang_decrease_quantity','Decrease quantity'));
    get('#quantity-more').setAttribute('aria-label',t('lang_increase_quantity','Increase quantity'));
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
    function resetError() {
        input.removeAttribute('aria-invalid');
        error.textContent = '';
    }
    function showError(message) {
        error.textContent = message;
        input.setAttribute('aria-invalid','true');
        input.focus();
        input.select();
    }
    function validate(text) {
        const {item,current,edit} = active;
        const credit = edit ? current * (item.factor ?? 1) : 0;
        return readQuantity(text,locale,item,remaining(item)+credit,edit ? 0 : current,t);
    }
    function step(delta) {
        if (!active || !dialog.open) return;
        const value = quantityValue(input.value,locale);
        if (!(value > 0) || value > 100000) {
            showError(t('lang_enter_a_valid_quantity','Enter a valid quantity.'));
            return;
        }
        if (active.item.whole && !Number.isInteger(value)) {
            showError(wholeError(t,locale));
            return;
        }
        const next = number(value + delta);
        if (value + delta <= 0) {
            input.focus();
            input.select();
            return;
        }
        try {
            validate(next);
            input.value = next;
            resetError();
            input.focus();
            input.select();
        } catch (e) {
            showError(e.message);
        }
    }
    on(input,'input',resetError);
    on(get('#quantity-less'),'click',()=>step(-1));
    on(get('#quantity-more'),'click',()=>step(1));
    on(input,'keydown',event=>{
        if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
        if (event.key==='+' || event.key==='-') {
            event.preventDefault();
            if (!event.repeat) step(event.key==='+' ? 1 : -1);
        }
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
        try {
            const value = validate(input.value);
            dialog.close();
            // Apply the edit before the next keyboard event can use the old
            // quote. Native close events may arrive after a payment shortcut.
            finish(value);
        } catch (e) {
            showError(e.message);
        }
    });
    return (item,current = 0,edit = false,initial) => new Promise(resolve=>{
        if (active || signal.aborted) return resolve();
        active = {item,current,edit,resolve};
        const unit = item.selectedUnit || item.baseUnit || '';
        const balance = remaining(item);
        const hint = get('#quantity-hint');
        hint.replaceChildren();
        function detail(label,value,measure) {
            const part = document.createElement('span');
            const count = document.createElement('bdi');
            count.textContent = [number(value),measure].filter(Boolean).join(' ');
            part.append(label+' ',count);
            hint.append(part);
        }
        if (current) detail(t('lang_modern_cart','In cart'),current,unit);
        if (Number.isFinite(balance) && (!item.fields || item.fields.includes('stock')))
            detail(t('lang_available','Available'),Math.max(0,balance),item.baseUnit || unit);
        get('#quantity-title').textContent = edit ? t('lang_action_edit','Edit quantity') : t('lang_add_title','Add quantity');
        get('#quantity-name').textContent = item.name;
        get('#quantity-price').textContent = money(item.price)+(unit ? ' / '+unit : ' '+t('lang_each','each'));
        get('label').textContent = (edit ? t('lang_quantity','Quantity') : t('lang_quantity_to_add','Quantity to add'))+(unit ? ' ('+unit+')' : '');
        get('#quantity-keys').textContent = edit ? '' : 'Enter / Tab · '+t('lang_add_to_sale','Add to sale')+'   ·   Esc · '+t('lang_cancel','Cancel');
        get('#quantity-keys').hidden = edit;
        get('#add-quantity').textContent = edit ? t('lang_updatebtn_title','Update quantity') : t('lang_add_to_sale','Add to sale');
        resetError();
        input.inputMode = item.whole ? 'numeric' : 'decimal';
        input.value = initial ?? number(edit ? current : 1);
        dialog.showModal();
        input.focus();
        if(initial===undefined)input.select();
        else input.setSelectionRange(input.value.length,input.value.length);
    });
}
