import { decimalValue } from './weight.mjs';

// Accept pasted percentages, including the trailing Arabic letter mark
// produced by Intl. A suffix is distinct from an explicit mode selection.
const suffix=/[%٪％]\u061c?$/u;
export function hasPercent(text) {
    return suffix.test(text.trim());
}
export function withoutPercent(text) {
    return text.trim().replace(suffix,'').trim();
}
export function discountAmount(text,locale,digits,percentage) {
    if (!percentage && hasPercent(text)) return null;
    const amount=decimalValue(withoutPercent(text),locale,percentage?2:digits);
    return Number.isFinite(amount) && (!percentage || amount<=100) ? amount : null;
}

// An omitted pair restores the catalog. Explicit zero removes the discount for this sale.
export function lineFields(value) {
    return value ? {
        sale_inline_discount_value:value.percent ? 0 : value.amount,
        sale_inline_discount_pervalue:value.percent ? value.amount : 0
    } : {};
}

export function mountLineDiscount(root,{on,money,currency,locale,digits,signal}) {
    const dialog=document.createElement('dialog');
    dialog.id='line-discount';
    dialog.setAttribute('aria-labelledby','line-discount-title');
    dialog.innerHTML=`
        <form>
          <h2 id="line-discount-title">Item discount</h2>
          <p></p>
          <div class="line-mode">
            <label>Discount per unit<input autocomplete="off" inputmode="decimal" autofocus
                aria-describedby="line-result"></label>
            <button type="button" aria-label="Amount per unit"></button>
            <button type="button" aria-label="Percentage per unit">%</button>
          </div>
          <div id="line-result" aria-live="polite"></div>
          <button type="button" id="restore-line">Use catalog pricing</button>
          <footer><button type="button" id="cancel-line">Cancel</button>
          <button class="primary" type="submit">Apply to sale</button></footer>
        </form>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const [fixed,percent,restore,cancel,save]=dialog.querySelectorAll('button');
    fixed.textContent=currency;
    const input=get('input'), result=get('#line-result');
    const decimal=new Intl.NumberFormat(locale).formatToParts(1.1).find(p=>p.type==='decimal').value;
    let version=0, timer, current, selectedPercent, candidate;
    function refresh(mode, catalog=false) {
        const id=++version;
        clearTimeout(timer);
        fixed.setAttribute('aria-pressed',!mode);
        percent.setAttribute('aria-pressed',mode);
        save.disabled=true;
        input.removeAttribute('aria-invalid');
        const amount=discountAmount(input.value,locale,digits??2,mode);
        if (!catalog && amount===null) {
            result.textContent=mode?'Enter a percentage from 0 to 100.':'Enter an amount per unit.';
            input.setAttribute('aria-invalid','true');
            return;
        }
        candidate=catalog?undefined:{amount,percent:mode};
        result.textContent='Checking total…';
        timer=setTimeout(async()=>{
            try {
                const pricing=await current.price(candidate);
                if (id!==version) return;
                const due=pricing.tip?.due ?? pricing.header.salesTotalForDoc;
                if (!Number.isFinite(due) || due<0) throw Error('Check the discount and amount due.');
                result.textContent=(catalog?'Catalog pricing · ':'')+'Order total '+money(due)+
                    (pricing.discountPolicy?.needsApproval?' · Manager approval required':'');
                save.disabled=false;
            } catch (error) {
                if (id===version) result.textContent=error.message;
            }
        },120);
    }
    function close() {
        version++;
        clearTimeout(timer);
        current=undefined;
        dialog.close();
    }
    signal.addEventListener('abort',close,{once:true});
    on(dialog,'cancel',close);
    on(cancel,'click',close);
    on(fixed,'click',()=>{ selectedPercent=false; input.value=withoutPercent(input.value); refresh(false); });
    on(percent,'click',()=>{ selectedPercent=true; refresh(true); });
    on(input,'input',()=>{
        if (!input.value) selectedPercent=false;
        refresh(selectedPercent || hasPercent(input.value));
    });
    on(restore,'click',()=>{ selectedPercent=false; input.value=''; refresh(false,true); });
    on(get('form'),'submit',e=>{
        e.preventDefault();
        if (save.disabled || !current) return;
        const {apply}=current;
        close();
        apply(candidate);
    });
    return options=>{
        current=options;
        get('p').textContent=options.summary;
        input.value=options.value ? String(options.value.amount).replace('.',decimal) : '';
        dialog.showModal();
        input.select();
        selectedPercent=!!options.value?.percent;
        refresh(selectedPercent,!options.value);
    };
}
