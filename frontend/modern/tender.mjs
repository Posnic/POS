import { splitLabels } from './layout.labels.mjs';

export function receiptAmount(locale,policy,value,digits=2){
    const places=policy.currencyDigits??digits;
    if(!policy.currencyCode)return (policy.currencySymbol?policy.currencySymbol+' ':'')+
        new Intl.NumberFormat(locale,{minimumFractionDigits:places,maximumFractionDigits:places}).format(value)+
        (policy.currencySymbol?'':'*');
    return new Intl.NumberFormat(locale,{style:'currency',currency:policy.currencyCode,currencyDisplay:'code',
        minimumFractionDigits:places,maximumFractionDigits:places}).format(value);
}

// Cash handed over is separate from the net tender. The service verifies change.
export function tenderAmounts(locale, precision) {
    const format = new Intl.NumberFormat(locale, {useGrouping:false,
        minimumFractionDigits:precision, maximumFractionDigits:precision}).format;
    const digits = new Intl.NumberFormat(locale);
    // A till keyboard can use Arabic or Persian digits even when the browser
    // formats this locale with Latin digits. Never strip grouping separators.
    const numerals = new Map();
    for(let i=0;i<10;i++){
        numerals.set(digits.format(i),String(i));
        numerals.set(String.fromCharCode(0x660+i),String(i));
        numerals.set(String.fromCharCode(0x6f0+i),String(i));
    }
    const decimal = digits.formatToParts(1.1).find(part=>part.type==='decimal').value;
    const scale = 10**precision;
    function parse(value) {
        const raw = Array.from(value.trim(), c=>numerals.get(c) ?? c)
            .join('').replace(decimal,'.').replace('٫','.');
        if (!/^[0-9]+(?:[.][0-9]+)?$/.test(raw)) return null;
        const [whole,fraction=''] = raw.split('.');
        if (fraction.length>precision) return null;
        const minor = Number(whole+fraction.padEnd(precision,'0'));
        return Number.isSafeInteger(minor) && Math.round(minor/scale*scale)===minor ? minor : null;
    }
    function change(value,due) {
        const minor = parse(value);
        const required = Math.round(due*scale);
        return minor===null || !Number.isSafeInteger(required) ? null : (minor-required)/scale;
    }
    return {format,parse,change};
}

export function allocateTender(rows, due, amounts, scale) {
    const entries=[];
    let remaining=Math.round(due*scale);
    for(const [method,value] of rows) {
        if(!value.trim()) continue;
        const minor=amounts.parse(value);
        if(minor===null) return {invalid:method};
        if(!minor) continue;
        remaining-=minor;
        entries.push([method,minor/scale]);
    }
    if(remaining<0) return {excess:-remaining/scale};
    if(!entries.length) return {empty:true};
    const cash=remaining/scale;
    if(cash) entries.unshift(['Cash',cash]);
    return {cash,allocation:Object.fromEntries(entries)};
}

export function tenderLabel(t,value) {
    const methods={
        Cash:t('lang_cash','Cash'),
        Card:t('lang_card','Card'),
        UPI:t('lang_upi','UPI'),
        Wallet:t('lang_wallet','Wallet :').replace(/\s*[:：]\s*$/u,'')
    };
    if(value==='Upi')return methods.UPI;
    return Object.hasOwn(methods,value)?methods[value]:value;
}

// Carry the reviewed split through the same durable journal as cash.
// The server independently verifies the balance, currency and allocation.
export function walletPayment(draft,total,wallet,currency,digits) {
    const scale=10**digits;
    const units=n=>Math.round(n*scale);
    if(!draft.customer_id || !wallet || !/^[A-Z]{3}$/.test(currency) || !Number.isInteger(digits) ||
        digits<0 || digits>4 || wallet.currency!==currency || wallet.digits!==digits ||
        ![total,wallet.amount,wallet.remaining,wallet.available].every(n=>
            Number.isFinite(n) && Number.isSafeInteger(units(n)) && units(n)/scale===n) ||
        wallet.amount<=0 || wallet.amount!==Math.min(total,wallet.available) ||
        units(wallet.amount)+units(wallet.remaining)!==units(total)) return null;
    return {
        draft:{...draft,counter_wallet:{available:wallet.available,amount:wallet.amount,
            remaining:wallet.remaining,currency,digits},wallet_check:true,customer_current_balance:wallet.available,
            partial_check:true,partial_balance:total,unpaid:false},
        payments:{Wallet:wallet.amount,...(wallet.remaining?{Cash:wallet.remaining}:{})}
    };
}

export function saleConfirmation(t,money,{total,wallet,allocation,credit,change,points}) {
    const parts=[t('lang_modern_recorded','Sale recorded')];
    if (credit) {
        parts.push(t('lang_paid','Paid')+' '+money(credit.paid),t('lang_balance_due_2','Balance due')+' '+money(credit.due));
    } else if (total===0) {
        parts.push(t('lang_modern_no_payment_due','No payment due'));
    } else {
        if(wallet) parts.push(tenderLabel(t,'Wallet')+' '+money(wallet.amount));
        const payments=allocation ?? (wallet?.remaining===0 ? {} : {Cash:wallet?.remaining ?? total});
        for(const [name,amount] of Object.entries(payments)) {
            const label=tenderLabel(t,name);
            parts.push(label+' '+money(amount));
        }
    }
    if(change>0) parts.push(t('lang_captain_change_to_return','Change to return')+' '+money(change));
    return parts.join(' · ')+(points||'')+' · '+t('lang_sale_total','Sale total')+' '+money(total);
}

export function splitEditor(root,{t,on,amounts,scale,money,refresh,prefix='split'}) {
    const toggle=root.querySelector('#'+prefix+'-toggle');
    const panel=root.querySelector('#'+prefix+'-panel');
    const note=panel.querySelector('small');
    const fields=panel.querySelector('div');
    const inputs=new Map();
    const labels=splitLabels(t);
    const excluded=document.createElement('div');
    excluded.id=prefix+'-excluded';
    excluded.className='excluded-tender';
    excluded.hidden=true;
    excluded.setAttribute('role','status');
    excluded.setAttribute('aria-atomic','true');
    panel.after(excluded);
    let resume;
    function describeExcluded(){
        const parts=[];
        resume=null;
        if(panel.hidden){
            for(const [method,input] of inputs){
                const minor=amounts.parse(input.value);
                if(!(minor>0))continue;
                resume ??= input;
                parts.push('\u2068'+tenderLabel(t,method)+'\u2069 \u2068'+money(minor/scale)+'\u2069');
            }
        }
        if(parts.length)parts.push(t('lang_not_applied','Not applied'));
        const text=parts.join(' · ');
        excluded.hidden=!text;
        if(excluded.textContent!==text)excluded.textContent=text;
    }
    on(toggle,'click',()=>{
        const previous=resume;
        panel.hidden=!panel.hidden;
        toggle.setAttribute('aria-expanded',String(!panel.hidden));
        refresh();
        if(!panel.hidden){
            const target=previous || fields.querySelector('input');
            target?.focus();
            if(previous)previous.select();
        }
    });
    on(fields,'input',refresh);
    return {
        labels,
        get description(){return excluded.hidden?'':excluded.id;},
        reset(methods) {
            inputs.clear();
            describeExcluded();
            fields.replaceChildren();
            panel.hidden=true;
            toggle.setAttribute('aria-expanded','false');
            for(const method of methods || []) {
                const label=document.createElement('label');
                const input=document.createElement('input');
                input.inputMode='decimal';
                input.autocomplete='off';
                input.placeholder=amounts.format(0);
                input.setAttribute('aria-describedby',note.id);
                label.append(tenderLabel(t,method),input);
                fields.append(label);
                inputs.set(method,input);
            }
        },
        review(due,partial) {
            // A full wallet must not silently discard an entered payment.
            toggle.hidden=!inputs.size || partial || (due<=0 && panel.hidden);
            if(toggle.hidden) {
                panel.hidden=true;
                toggle.setAttribute('aria-expanded','false');
            }
            toggle.textContent=panel.hidden?labels.other:due<=0?t('lang_modern_wallet_only','Use wallet only'):labels.cash;
            describeExcluded();
            if(panel.hidden) return null;
            const rows=Array.from(inputs,([method,input])=>[method,input.value]);
            const result=allocateTender(rows,due,amounts,scale);
            for(const [method,input] of inputs)
                input.setAttribute('aria-invalid',String(method===result.invalid));
            note.textContent=result.invalid ? labels.invalid.replace('{method}',()=> '\u2068'+tenderLabel(t,result.invalid)+'\u2069') :
                result.excess ? labels.excess.replace('{amount}',()=>money(result.excess)) :
                labels.note;
            return result;
        },
        lock(value) {
            toggle.disabled=value;
            for(const input of inputs.values()) input.disabled=value;
        }
    };
}
