import { fitsStock } from './units.mjs';
// Measurements arrive in kg. Bill in the catalog unit without rounding away stock.
const factors = new Map([
    ['kg',1],['kgs',1],['kilogram',1],['kilograms',1],
    ['g',1000],['gm',1000],['gram',1000],['grams',1000],
    ['tonne',.001],['tonnes',.001]
]);
export function decimalValue(text, locale, digits) {
    const format = new Intl.NumberFormat(locale,{useGrouping:false});
    const separator = format.formatToParts(1.1).find(part=>part.type==='decimal').value;
    let raw = text.trim().replace(separator,'.');
    // Some runtimes choose Latin digits for generic Arabic even when the
    // operator's keyboard produces Arabic-Indic or Persian digits.
    if (/^(ar|fa|ur)(-|$)/i.test(format.resolvedOptions().locale)) {
        raw=raw.replace('٫','.').replace(/[٠-٩۰-۹]/g,digit=>String(digit.charCodeAt(0)&15));
    }
    for (let n=0;n<=9;n++) raw = raw.replaceAll(format.format(n),String(n));
    if (!/^\d+(?:\.\d+)?$/.test(raw) || (raw.split('.')[1]?.length || 0)>digits) return NaN;
    return Number(raw);
}
export function toQuantity(kg, unit, whole) {
    const factor = factors.get(unit.trim().toLowerCase());
    if (!factor) throw Error('Check the product unit. Use kg, grams or tonnes.');
    if (!(kg>0 && kg<=100000) || kg!==Number(kg.toFixed(3)))
        throw Error('Enter a positive weight in kg with up to three decimal places.');
    const value = kg * factor;
    const qty = Number(value.toFixed(3));
    if (qty<=0 || qty>100000 || Math.abs(qty-value)>1e-7)
        throw Error('This weight cannot be billed accurately in the selected unit.');
    if (whole && !Number.isInteger(qty)) throw Error('This unit requires a whole quantity.');
    return qty;
}

export function mountWeight(root,{on,signal,scale,locale,digits,money,price,remaining}) {
    const dialog = document.createElement('dialog');
    dialog.id = 'weigh';
    dialog.setAttribute('aria-labelledby','weight-title weight-name');
    dialog.innerHTML = `<h2 id="weight-title">Weigh product</h2>
        <p id="weight-name"></p>
        <div class="weight-source">
          <button id="manual" aria-pressed="true">Manual</button>
          <button id="scale" aria-pressed="false">Scale</button>
        </div>
        <label for="requested">Requested amount (optional)</label>
        <input id="requested" inputmode="decimal" autocomplete="off" aria-describedby="weight-target">
        <div id="weight-target"></div>
        <label for="measured">Measured weight (kg)</label>
        <input id="measured" inputmode="decimal" autocomplete="off" aria-describedby="weight-feedback">
        <div id="weight-feedback" aria-live="polite"></div>
        <button id="retry-weight" hidden>Retry price</button>
        <div class="total">Line total <strong id="weight-total"></strong></div>
        <footer><button id="cancel-weight">Cancel</button>
        <button class="primary" id="set-weight" disabled>Add to sale</button></footer>`;
    root.append(dialog);
    const get = id=>dialog.querySelector('#'+id);
    const amount=get('requested'), input=get('measured'), apply=get('set-weight');
    const feedback=get('weight-feedback'), total=get('weight-total'), target=get('weight-target');
    const number = new Intl.NumberFormat(locale,{maximumFractionDigits:3,useGrouping:false});
    const hasScale = !!scale?.isAvailable();
    get('scale').disabled = !hasScale;
    if (!hasScale) get('scale').textContent='Scale unavailable';
    get('scale').title = hasScale ? 'Use a stable reading' : 'Requires an enabled desktop scale';
    let current;
    function stop() {
        const state = current;
        if (!state) return;
        current = null;
        clearTimeout(state.delay);
        clearTimeout(state.expire);
        state.unsubscribe?.();
        state.resolve(state.result);
    }
    function cancel() {
        if (dialog.open) dialog.close();
        stop();
    }
    function check() {
        const state=current;
        if (!state) return;
        const revision=++state.revision;
        clearTimeout(state.delay);
        apply.disabled=true;
        get('retry-weight').hidden=true;
        apply.textContent=state.edit ? 'Update weight' : state.addLabel;
        total.textContent='—';
        feedback.textContent=target.textContent='';
        const requested=amount.value.trim() ? decimalValue(amount.value,locale,digits) : null;
        if (requested!==null) {
            if (!(requested>0 && requested<=1e9)) {
                feedback.textContent='Enter a valid requested amount.';
                return;
            }
            if (!state.rateRequested && state.sample>0) {
                // One estimate only when the cashier requests an amount.
                // Always price the actual reading separately.
                state.rateRequested=true;
                state.quote(state.item,state.sample).then(value=>{
                    if (current!==state) return;
                    state.rate=value*state.factor/state.sample;
                    if (amount.value) check();
                }).catch(()=>{ if (current===state) state.rateRequested=false; });
            }
            if (state.rate>0) target.textContent='Target about '+number.format(requested/state.rate)+' kg';
        }
        if (state.auto && !state.fresh) {
            feedback.textContent='Waiting for a stable weight. You can switch to Manual.';
            return;
        }
        if (!input.value) return;
        let quantity;
        try {
            const kg=state.auto ? state.reading : decimalValue(input.value,locale,3);
            quantity=toQuantity(kg,state.item.selectedUnit,state.item.whole);
            if (quantity>state.before && !fitsStock(quantity-state.before,state.item.factor||1,state.stock(state.item)))
                throw Error('Not enough stock for this weight.');
        } catch (error) { feedback.textContent=error.message; return; }
        feedback.textContent='Checking price…';
        state.delay=setTimeout(async()=>{
            try {
                const value=await state.quote(state.item,quantity);
                if (current!==state || state.revision!==revision) return;
                if (!(value>0 && Number.isFinite(value))) throw Error('Check the selling price.');
                total.textContent=money(value);
                const mismatch=requested!==null && money(requested)!==money(value);
                feedback.textContent=mismatch ? 'Requested '+money(requested)+'. Confirm the measured price.' :
                    state.auto ? 'Stable weight' : '';
                if (mismatch) apply.textContent='Accept '+money(value);
                state.mismatch=mismatch;
                state.quantity=quantity;
                apply.disabled=false;
            } catch (error) {
                if (current!==state || state.revision!==revision) return;
                feedback.textContent=error.message;
                get('retry-weight').hidden=false;
            }
        },180);
    }
    function source(auto) {
        const state=current;
        if (!state || (auto && !hasScale) || state.auto===auto) return;
        state.auto=auto;
        const epoch=++state.epoch;
        state.unsubscribe?.();
        state.unsubscribe=null;
        clearTimeout(state.expire);
        state.fresh=false;
        input.readOnly=auto;
        input.value='';
        get('manual').setAttribute('aria-pressed',String(!auto));
        get('scale').setAttribute('aria-pressed',String(auto));
        check();
        if (!auto) { input.focus(); return; }
        state.unsubscribe=scale.startMonitoring(value=>{
            if (current!==state || state.epoch!==epoch) return;
            const same=state.fresh && state.reading===value;
            state.reading=value;
            state.fresh=Number.isFinite(value) && value>0;
            clearTimeout(state.expire);
            if (state.fresh) {
                state.until=performance.now()+2500;
                state.expire=setTimeout(()=>{
                    if (current!==state || state.epoch!==epoch) return;
                    state.fresh=false;
                    input.value='';
                    check();
                },2500);
            }
            if (same) return;
            input.value=state.fresh ? number.format(value) : '';
            check();
        },{stableOnly:true});
    }
    on(get('retry-weight'),'click',()=>{ input.focus(); check(); });
    on(get('manual'),'click',()=>source(false));
    on(get('scale'),'click',()=>source(true));
    on(input,'input',check);
    on(amount,'input',check);
    on(input,'keydown',e=>{
        if (e.key!=='Enter' || e.isComposing) return;
        e.preventDefault();
        if (e.repeat || apply.disabled) return;
        if (current.mismatch) apply.focus();
        else apply.click();
    });
    on(apply,'click',()=>{
        if (!current || apply.disabled || !dialog.open) return;
        if (current.auto && (!current.fresh || performance.now()>=current.until)) {
            current.fresh=false;
            input.value='';
            check();
            return;
        }
        current.result=current.quantity;
        cancel();
    });
    on(get('cancel-weight'),'click',cancel);
    on(dialog,'cancel',event=>{event.preventDefault();cancel();});
    on(dialog,'close',()=>{if (!dialog.open) stop();});
    on(window,'pagehide',cancel);
    on(document,'visibilitychange',()=>{if (document.hidden && current?.auto) cancel();});
    signal.addEventListener('abort',cancel,{once:true});
    return (item,before=0,{stock=remaining,quote=price,addLabel="Add to sale"}={})=>new Promise(resolve=>{
        if (current) return resolve();
        const state=current={item,before,stock,quote,addLabel,edit:before>0,resolve,revision:0,epoch:0};
        const unit=item.selectedUnit;
        get('weight-name').textContent=item.name+' · '+money(item.price)+' / '+unit;
        amount.value='';
        dialog.showModal();
        source(hasScale && !before);
        const factor=factors.get(unit.trim().toLowerCase());
        if (!factor) { feedback.textContent='Check the product unit. Use kg, grams or tonnes.'; return; }
        if (before) {
            input.value=number.format(before/factor);
            input.select();
            check();
        }
        state.factor=factor;
        const available=stock(item)/(item.factor||1)+before;
        state.sample=Math.min(1,Math.floor((available+1e-10)*1000)/1000);
    });
}
