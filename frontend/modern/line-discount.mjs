import { decimalValue } from './weight.mjs';

export function lineDiscountText(priced,money,t,locale) {
    if (priced?.discountAmount) return money(priced.discountAmount)+' / '+t('lang_unit','unit');
    if (priced?.discountPercent) return new Intl.NumberFormat(locale,{style:'percent',maximumFractionDigits:2}).format(priced.discountPercent/100);
    return '';
}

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

// The service checks the highest line, order and combined discount.
// The cap is a ceiling, never a suggested replacement for this field.
export function discountGuidance(rule,locale,t){
    const parts=[];
    if(rule?.cap>0 && rule.cap<100){
        const label=t('lang_max_discount','Max discount %').replace(/(?:\([%٪％]\)|[%٪％])\s*$/u,'').trim();
        const cap=new Intl.NumberFormat(locale,{style:'percent',maximumFractionDigits:4}).format(rule.cap/100);
        parts.push(label+' \u2068'+cap+'\u2069');
    }
    if(rule?.needsApproval)parts.push(t('lang_needs_manager_approval','Needs manager approval'));
    return parts.join(' · ');
}

export function mountLineDiscount(root,{on,t,money,currency,locale,digits,signal}) {
    const dialog=document.createElement('dialog');
    dialog.id='line-discount';
    dialog.setAttribute('aria-labelledby','line-discount-title');
    dialog.innerHTML=`
        <form>
          <h2 id="line-discount-title"></h2>
          <p></p>
          <div class="line-mode">
            <label><span></span><input autocomplete="off" inputmode="decimal" autofocus
                aria-describedby="line-result"></label>
            <button type="button" data-mode="amount"></button>
            <button type="button" data-mode="percent">%</button>
          </div>
          <div id="line-result" aria-live="polite"></div>
          <button type="button" id="restore-line"></button>
          <footer><button type="button" id="cancel-line"></button>
          <button class="primary" type="submit"></button></footer>
        </form>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const [fixed,percent,restore,cancel,save]=dialog.querySelectorAll('button');
    const unit=t('lang_unit','unit');
    const catalogLabel=t('lang_default','Catalog pricing');
    const totalLabel=t('lang_total','Order total');
    get('h2').textContent=t('lang_line_discount','Item discount');
    get('label span').textContent=t('lang_discount_title','Discount')+' / '+unit;
    fixed.textContent=currency;
    fixed.setAttribute('aria-label',t('lang_discount_amount','Discount amount')+' / '+unit+' ('+currency+')');
    percent.setAttribute('aria-label',t('lang_discount_percentage','Percentage per unit')+' (%)');
    restore.textContent=t('lang_reset','Use catalog pricing');
    cancel.textContent=t('lang_cancel','Cancel');
    save.textContent=t('lang_save_changes','Apply to sale');
    const input=get('input'), result=get('#line-result');
    const number=new Intl.NumberFormat(locale,{useGrouping:false,maximumFractionDigits:Math.max(2,digits??2)});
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
            result.textContent=mode?t('lang_invoice_money_invalid','Enter a percentage from 0 to 100.'):
                t('lang_enter_a_valid_amount','Enter an amount per unit.');
            input.setAttribute('aria-invalid','true');
            return;
        }
        candidate=catalog?undefined:{amount,percent:mode};
        result.textContent=totalLabel+' …';
        timer=setTimeout(async()=>{
            try {
                const pricing=await current.price(candidate);
                if (id!==version) return;
                const {due}=pricing;
                if (!Number.isFinite(due) || due<0) throw Error(t('lang_invoice_money_invalid','Check the discount and amount due.'));
                result.textContent=(catalog?catalogLabel+' · ':'')+totalLabel+' '+money(due)+
                    (pricing.discountPolicy?.needsApproval?' · '+discountGuidance(pricing.discountPolicy,locale,t):'');
                save.disabled=!!pricing.discountPolicy?.needsApproval && !current.approvalAvailable;
                if(save.disabled && !catalog)input.setAttribute('aria-invalid','true');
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
        input.value=options.value ? number.format(options.value.amount) : '';
        dialog.showModal();
        input.select();
        selectedPercent=!!options.value?.percent;
        refresh(selectedPercent,!options.value);
    };
}
