import { chargeAmount } from './charges.mjs';

// Never infer collection from a nonzero tip or fall back to the merchandise
// amount if an older server does not understand the requested tip.
export function quotedDue(pricing,draft) {
    const base=pricing.header.salesTotalForDoc;
    if (draft.tip_amount===undefined && !pricing.tip) return base;
    const tip=pricing.tip;
    if (!tip || tip.amount!==draft.tip_amount || tip.collect!==draft.tip_in_total ||
        !Number.isFinite(tip.due) || !Number.isFinite(base) || base<0 ||
        (tip.collect ? tip.due<=base : tip.due!==base)) {
        throw Error('Check the staff tip or remove it to continue.');
    }
    return tip.due;
}

// Normalize only the active numbering system. Group separators, mixed
// decimal marks, exponents and excess currency precision remain invalid.
export function tipInput(locale,digits=2) {
    const format=new Intl.NumberFormat(locale,{useGrouping:false});
    const decimal=format.formatToParts(1.1).find(p=>p.type==='decimal').value;
    const numerals=Array.from({length:10},(_,i)=>format.format(i));
    return {
        parse(value) {
            const normalized=Array.from(value,char=>{
                const n=numerals.indexOf(char);
                return n<0?char:String(n);
            }).join('');
            return chargeAmount(normalized,decimal,digits);
        },
        display(value) { return format.format(value); }
    };
}

export function mountTip(root,{on,money,currency,digits,locale,apply}) {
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
          <h2 id="tip-title">Staff tip</h2>
          <label><span id="tip-currency"></span><input id="tip-amount" required inputmode="decimal"
            autocomplete="off" maxlength="20" autofocus aria-describedby="tip-error"></label>
          <div id="tip-error" dir="auto" aria-live="polite"></div>
          <div class="tip-picks" role="group" aria-label="Tip amounts"></div>
          <div class="tip-method">
            <label><input type="checkbox" id="tip-collect" aria-describedby="tip-hint">Add to bill</label>
            <div id="tip-hint" dir="auto" aria-live="polite"></div>
          </div>
          <footer><button type="button" id="cancel-tip">Cancel</button>
            <button type="submit" class="primary">Apply tip</button></footer>
          <button type="button" id="remove-tip">Remove tip</button>
        </form>`;
    root.append(dialog);
    const get=selector=>dialog.querySelector(selector);
    const input=get('#tip-amount'), collect=get('#tip-collect'), remove=get('#remove-tip');
    const {parse,display:editable}=tipInput(locale,digits);
    get('#tip-currency').textContent='Tip amount ('+currency+')';
    let current;
    function resetError() {
        input.removeAttribute('aria-invalid');
        get('#tip-error').textContent='';
    }
    function explain() {
        get('#tip-hint').textContent=collect.checked?'Collect this tip with the cash payment.':
            'Record a tip given directly to staff. Cash due stays the same.';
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
            get('#tip-error').textContent='Enter a positive amount, for example '+editable((digits??2)>=2?5.25:5)+'.';
            input.focus();
            return;
        }
        dialog.close();
        apply({amount,collect:collect.checked});
    });
    return (value,empty)=>{
        current=value;
        launch.hidden=empty;
        launch.textContent=value?(value.collect?'Tip on bill ':'Separate tip ')+money(value.amount):'Add tip';
    };
}
