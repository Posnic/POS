// Cash handed over is temporary. Only the authoritative amount due goes to checkout.
// Share the cashier's key order with the Settings preview.
export function cashValues(values, amounts) {
    return [...new Set(values.map(value=>amounts.parse(String(value))).filter(n=>n>0))].sort((a,b)=>b-a);
}

export function tenderAmounts(locale, precision) {
    const format = new Intl.NumberFormat(locale, {useGrouping:false,
        minimumFractionDigits:precision, maximumFractionDigits:precision}).format;
    const digits = new Intl.NumberFormat(locale);
    const numerals = Array.from({length:10}, (_,i)=>digits.format(i));
    const decimal = digits.formatToParts(1.1).find(part=>part.type==='decimal').value;
    const scale = 10**precision;
    function parse(value) {
        const raw = Array.from(value.trim(), c=>numerals.includes(c)?String(numerals.indexOf(c)):c)
            .join('').replace(decimal,'.');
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

export function saleConfirmation(t,money,{total,wallet,allocation,credit,change,points}) {
    const parts=[t('lang_modern_recorded','Sale recorded')];
    if (credit) {
        parts.push(t('lang_paid','Paid')+' '+money(credit.paid),t('lang_balance_due_2','Balance due')+' '+money(credit.due));
    } else if (total===0) {
        parts.push(t('lang_modern_no_payment_due','No payment due'));
    } else {
        if(wallet) parts.push(tenderLabel(t,'Wallet')+' '+money(wallet.amount));
        const payments=allocation ?? {Cash:wallet?.remaining ?? total};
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
    on(toggle,'click',()=>{
        panel.hidden=!panel.hidden;
        toggle.setAttribute('aria-expanded',String(!panel.hidden));
        refresh();
        if(!panel.hidden) fields.querySelector('input')?.focus();
    });
    on(fields,'input',refresh);
    return {
        reset(methods) {
            inputs.clear();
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
            toggle.textContent=panel.hidden?t('lang_modern_other_methods','Other payment methods'):due<=0?t('lang_modern_wallet_only','Use wallet only'):t('lang_modern_cash_instead','Use cash instead');
            if(panel.hidden) return null;
            const rows=Array.from(inputs,([method,input])=>[method,input.value]);
            const result=allocateTender(rows,due,amounts,scale);
            for(const [method,input] of inputs)
                input.setAttribute('aria-invalid',String(method===result.invalid));
            note.textContent=result.invalid ? t('lang_modern_invalid_method','Check the amount for {method}.').replace('{method}',()=> '\u2068'+tenderLabel(t,result.invalid)+'\u2069') :
                result.excess ? t('lang_modern_reduce_payments','Reduce payments by {amount}.').replace('{amount}',()=>money(result.excess)) :
                t('lang_modern_record_only','Enter payments already taken. This screen won’t charge a card.');
            return result;
        },
        lock(value) {
            toggle.disabled=value;
            for(const input of inputs.values()) input.disabled=value;
        }
    };
}
