import { chargeAmount } from './charges.mjs';

// Never infer collection from a nonzero tip or fall back to the merchandise
// amount if an older server does not understand the requested tip.
const english=(_,fallback)=>fallback;

// The tip has at most two decimals. A three-decimal merchandise total
// still needs all its precision when comparing the service quote.
function units(value,scale=1000) {
    const scaled=Math.round(value*scale);
    return Number.isSafeInteger(scaled) && scaled/scale===value ? scaled : NaN;
}

export function quotedDue(pricing,draft,t=english) {
    const base=pricing.header.salesTotalForDoc;
    if (draft.tip_amount===undefined && !pricing.tip) return base;
    const tip=pricing.tip;
    if (!tip || tip.amount!==draft.tip_amount || tip.collect!==draft.tip_in_total ||
        typeof tip.collect!=='boolean' || !(tip.amount>0) || !Number.isSafeInteger(units(tip.amount,100)) ||
        base<0 || units(tip.due)!==units(base)+(tip.collect?units(tip.amount):0)) {
        throw Error(t('lang_tip_title','Tip')+' · '+t('lang_modern_quote_changed','Check the staff tip or remove it to continue.'));
    }
    return tip.due;
}

// Use the same local digits and precision as additional charges.
export function tipInput(locale,digits=2) {
    const format=new Intl.NumberFormat(locale,{useGrouping:false});
    return {
        parse(value) { return chargeAmount(value,locale,digits); },
        display(value) { return format.format(value); }
    };
}

export function tipLabel(t,collect) {
    return t('lang_tip_title','Staff tip')+' · '+(collect?t('lang_tip_in_bill','Add to bill'):t('lang_paid','Paid'));
}

export function mountTip(root,{actions,on,t=english,money,currency,digits,locale,apply}) {
    const launch=document.createElement('button');
    launch.id='staff-tip';
    launch.setAttribute('aria-haspopup','dialog');
    const dialog=document.createElement('dialog');
    dialog.id='sale-tip';
    dialog.setAttribute('aria-labelledby','tip-title');
    dialog.innerHTML=`
        <form novalidate>
          <h2 id="tip-title"></h2>
          <label><span id="tip-currency"></span><input id="tip-amount" required inputmode="decimal"
            autocomplete="off" maxlength="20" autofocus aria-describedby="tip-error"></label>
          <div id="tip-error" dir="auto" aria-live="polite"></div>
          <div class="tip-method" role="radiogroup" aria-labelledby="tip-title">
            <label><input type="radio" name="tip-method" id="tip-paid" checked><span></span></label>
            <label><input type="radio" name="tip-method" id="tip-collect"><span></span></label>
          </div>
          <div id="tip-effect" aria-live="polite" hidden><span></span><bdi dir="auto"></bdi></div>
          <footer><button type="button" id="cancel-tip"></button>
            <button type="submit" class="primary"></button></footer>
          <button type="button" id="remove-tip"></button>
        </form>`;
    root.append(dialog);
    const place=actions.register(launch,dialog);
    const get=selector=>dialog.querySelector(selector);
    const input=get('#tip-amount'), collect=get('#tip-collect'), remove=get('#remove-tip');
    const {parse,display:editable}=tipInput(locale,digits);
    const title=t('lang_tip_title','Staff tip');
    get('#tip-title').textContent=title;
    get('#tip-currency').textContent=t('lang_amount','Tip amount')+' ('+currency+')';
    get('#tip-paid + span').textContent=t('lang_paid','Paid');
    get('#tip-collect + span').textContent=t('lang_tip_in_bill','Add to bill');
    get('#cancel-tip').textContent=t('lang_cancel','Cancel');
    get('.primary').textContent=t('lang_apply','Apply');
    remove.textContent=t('lang_remove','Remove tip');
    let current;
    const effect=get('#tip-effect');
    effect.firstChild.textContent=t('lang_modern_cash_due','Cash due');
    function updateEffect(){
        const amount=parse(input.value);
        effect.hidden=amount===null;
        effect.lastChild.textContent=amount===null?'':'+ '+money(collect.checked?amount:0);
    }
    on(get('.tip-method'),'change',updateEffect);
    function resetError() {
        updateEffect();
        input.removeAttribute('aria-invalid');
        get('#tip-error').textContent='';
    }
    on(launch,'click',()=>{
        input.value=current?editable(current.amount):'';
        collect.checked=current?.collect===true;
        remove.hidden=!current;
        get('#tip-paid').checked=!collect.checked;
        resetError();
        dialog.showModal();
        input.select();
    });
    on(input,'input',resetError);
    on(get('#cancel-tip'),'click',()=>dialog.close());
    on(remove,'click',()=>{ dialog.close(); apply(undefined); });
    on(get('form'),'submit',event=>{
        event.preventDefault();
        const amount=parse(input.value);
        if (amount===null || !Number.isSafeInteger(Math.round(amount*100))) {
            input.setAttribute('aria-invalid','true');
            get('#tip-error').textContent=t('lang_enter_a_valid_amount','Enter a positive amount, for example '+editable((digits??2)>=2?5.25:5)+'.');
            input.focus();
            return;
        }
        dialog.close();
        apply({amount,collect:collect.checked});
    });
    return (value,empty)=>{
        current=value;
        place(value);
        launch.disabled=empty;
        launch.textContent=value?tipLabel(t,value.collect)+' '+money(value.amount):t('lang_tip_title','Add tip');
    };
}
