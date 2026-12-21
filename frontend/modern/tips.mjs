import { chargeAmount } from './charges.mjs';

// Never infer collection from a nonzero tip or fall back to the merchandise
// amount if an older server does not understand the requested tip.
const english=(_,fallback)=>fallback;

// Both service fields use two decimals. Verify the response in cents without
// changing the quoted amount or calculating any tax, discount or tender here.
function cents(value) {
    const scaled=Math.round(value*100);
    return Number.isSafeInteger(scaled) && scaled/100===value ? scaled : NaN;
}

export function quotedDue(pricing,draft,t=english) {
    const base=pricing.header.salesTotalForDoc;
    if (draft.tip_amount===undefined && !pricing.tip) return base;
    const tip=pricing.tip;
    if (!tip || tip.amount!==draft.tip_amount || tip.collect!==draft.tip_in_total ||
        typeof tip.collect!=='boolean' || !(tip.amount>0) || !Number.isSafeInteger(cents(tip.amount)) ||
        base<0 || cents(tip.due)!==cents(base)+(tip.collect?cents(tip.amount):0)) {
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
    return t('lang_tip_title','Staff tip')+' · '+(collect?t('lang_cash_still_to_collect','Collect with bill'):t('lang_already_paid','Already paid'));
}

export function mountTip(root,{on,t=english,money,currency,digits,locale,apply}) {
    const launch=document.createElement('button');
    launch.id='staff-tip';
    launch.setAttribute('aria-haspopup','dialog');
    let actions=root.querySelector('.bill-actions');
    if (!actions) {
        actions=document.createElement('div');
        actions.className='bill-actions';
        root.querySelector('.total').before(actions);
        const charges=root.querySelector('#charges');
        if (charges) actions.append(charges);
    }
    actions.append(launch);
    const dialog=document.createElement('dialog');
    dialog.id='sale-tip';
    dialog.setAttribute('aria-labelledby','tip-title');
    dialog.innerHTML=`
        <form novalidate>
          <h2 id="tip-title"></h2>
          <label><span id="tip-currency"></span><input id="tip-amount" required inputmode="decimal"
            autocomplete="off" maxlength="20" autofocus aria-describedby="tip-error"></label>
          <div id="tip-error" dir="auto" aria-live="polite"></div>
          <div class="tip-picks" role="group" aria-labelledby="tip-currency"></div>
          <div class="tip-method">
            <label><input type="checkbox" id="tip-collect" aria-describedby="tip-hint"><span></span></label>
            <div id="tip-hint" dir="auto" aria-live="polite"></div>
          </div>
          <footer><button type="button" id="cancel-tip"></button>
            <button type="submit" class="primary"></button></footer>
          <button type="button" id="remove-tip"></button>
        </form>`;
    root.append(dialog);
    const get=selector=>dialog.querySelector(selector);
    const input=get('#tip-amount'), collect=get('#tip-collect'), remove=get('#remove-tip');
    const {parse,display:editable}=tipInput(locale,digits);
    const title=t('lang_tip_title','Staff tip');
    get('#tip-title').textContent=title;
    get('#tip-currency').textContent=t('lang_amount','Tip amount')+' ('+currency+')';
    get('.tip-method span').textContent=t('lang_tip_in_bill','Add to bill');
    get('#cancel-tip').textContent=t('lang_cancel','Cancel');
    get('.primary').textContent=t('lang_save_changes','Apply tip');
    remove.textContent=t('lang_remove','Remove tip');
    let current;
    function resetError() {
        input.removeAttribute('aria-invalid');
        get('#tip-error').textContent='';
    }
    function explain() {
        get('#tip-hint').textContent=collect.checked?
            t('lang_tip_for_staff_tick_add_to_bill_to_collect','Collect this tip with the cash payment.'):
            t('lang_unticked_the_tip_is_recorded_for_staff_but','Record a tip given directly to staff. Cash due stays the same.');
    }
    for (const amount of [10,20,50,100]) {
        const button=document.createElement('button');
        button.type='button';
        button.textContent=editable(amount);
        on(button,'click',()=>{
            input.value=editable(amount);
            resetError();
        });
        get('.tip-picks').append(button);
    }
    on(launch,'click',()=>{
        input.value=current?editable(current.amount):'';
        collect.checked=current?.collect===true;
        remove.hidden=!current;
        resetError();
        explain();
        dialog.showModal();
        input.select();
    });
    on(input,'input',resetError);
    on(collect,'change',explain);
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
        launch.hidden=empty;
        launch.textContent=value?tipLabel(t,value.collect)+' '+money(value.amount):t('lang_tip_title','Add tip');
    };
}
