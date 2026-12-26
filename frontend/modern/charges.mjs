import {decimalValue} from './weight.mjs';

// The shop may use fewer decimal places than the two supported by the API.
export function chargeAmount(text, locale, digits=2) {
    const amount=decimalValue(text,locale,Math.min(2,digits));
    return Number.isFinite(amount) && amount>0 ? amount : null;
}

// Display the server-quoted fees, including tax, wherever the basket is reviewed.
export function chargeTotal(charges) {
    return charges.reduce((sum,fee)=>sum+fee.amount+(fee.tax_amount||0),0);
}

// Only commit the staged list when the cashier accepts the service quote.
export function mountCharges(root,{actions,t=(_,text)=>text,on,signal,money,locale,currency,digits,price,apply}) {
    const launch=document.createElement('button');
    launch.id='charges';
    launch.setAttribute('aria-haspopup','dialog');
    const dialog=document.createElement('dialog');
    dialog.id='sale-charges';
    dialog.setAttribute('aria-labelledby','charges-title');
    dialog.innerHTML=`
        <h2 id="charges-title"></h2>
        <form novalidate>
          <label><span id="charge-label"></span><input id="charge-name" dir="auto" aria-describedby="charge-result" required maxlength="60" autocomplete="off" autofocus></label>
          <label><span id="charge-currency"></span><input id="charge-amount" dir="ltr" required inputmode="decimal" autocomplete="off" aria-describedby="charge-result"></label>
          <label class="charge-tax"><input type="checkbox"><span></span></label>
          <button id="charge-add"></button>
        </form>
        <ul></ul>
        <div id="charge-result" aria-live="polite" aria-atomic="true" dir="auto"></div>
        <button id="charge-retry" hidden></button>
        <footer><button id="cancel-charges"></button><button class="primary"></button></footer>`;
    root.append(dialog);
    const place=actions.register(launch,dialog);
    const get=s=>dialog.querySelector(s);
    const name=get('#charge-name'), amount=get('#charge-amount'), tax=get('input[type=checkbox]');
    const list=get('ul'), form=get('form'), result=get('#charge-result'), retry=get('#charge-retry');
    const save=get('.primary'), add=get('#charge-add');
    const title=t('lang_additional_charges','Additional charges');
    const taxLabel=t('lang_module_tax','Tax');
    const editAmount=new Intl.NumberFormat(locale,{useGrouping:false,maximumFractionDigits:2}).format;
    const percent=new Intl.NumberFormat(locale,{style:'percent',maximumFractionDigits:4}).format;
    get('#charges-title').textContent=title;
    get('#charge-label').textContent=t('lang_charge_name_e_g_parcel','Charge name (e.g. Parcel)');
    get('#charge-currency').textContent=t('lang_amount','Amount')+' ('+currency+')';
    retry.textContent=t('lang_retry','Retry');
    get('#cancel-charges').textContent=t('lang_cancel','Cancel');
    save.textContent=t('lang_save_changes','Save changes');
    function isolated(value) {
        const part=document.createElement('bdi');
        part.textContent=value;
        return part;
    }
    let canTax=false;
    function showTax(options) {
        canTax=!!options?.rate;
        tax.parentElement.hidden=!options?.rate && !tax.checked;
        const label=get('.charge-tax span');
        if (!canTax) label.textContent=taxLabel+' · '+t('lang_about_unavailable','Unavailable');
        else label.replaceChildren(isolated(options.taxName),' · ',isolated(percent(options.rate/100)));
    }
    let entries=[], accepted=[], revision=0, editing=-1, ready=false;
    function controls() {
        add.disabled=editing<0 && entries.length>=20;
        save.disabled=!ready || editing>=0 || !!name.value || !!amount.value || tax.checked;
    }
    function clear() {
        form.reset();
        tax.parentElement.hidden=!canTax;
        editing=-1;
        add.textContent=t('lang_add_charge','Add charge');
        name.removeAttribute('aria-invalid');
        amount.removeAttribute('aria-invalid');
    }
    function render(quoteArrived=false) {
        // Keep the focused or pressed button attached while tax is calculated.
        if (!quoteArrived) list.replaceChildren();
        entries.forEach((entry,i)=>{
            const row=list.children[i] || document.createElement('li');
            const edit=row.firstElementChild || document.createElement('button');
            edit.replaceChildren();
            edit.append(isolated(entry.name),' · ',isolated(money(entry.amount)));
            if (entry.taxed) {
                edit.append(document.createElement('br'));
                if (entry.tax_amount===undefined) edit.append(taxLabel);
                else edit.append(isolated(entry.tax_name),' ',isolated(money(entry.tax_amount)));
            }
            edit.setAttribute('aria-label',t('lang_action_edit','Edit')+' '+edit.textContent);
            const remove=row.lastElementChild || document.createElement('button');
            remove.textContent=t('lang_remove','Remove');
            remove.setAttribute('aria-label',remove.textContent+' '+entry.name);
            edit.onclick=()=>{
                if (editing>=0 || name.value || amount.value || tax.checked) {
                    result.textContent=t('lang_finish','Finish')+' · '+get('#charge-label').textContent;
                    name.focus();
                    return;
                }
                editing=i;
                name.value=entry.name;
                amount.value=editAmount(entry.amount);
                tax.checked=entry.taxed;
                if (entry.taxed) tax.parentElement.hidden=false;
                add.textContent=t('lang_updatebtn_title','Update');
                controls();
                name.focus();
            };
            remove.onclick=()=>{
                if (editing===i) clear();
                else if (editing>i) editing--;
                entries.splice(i,1);
                refresh();
                name.focus();
            };
            if (!row.parentNode) {
                row.append(edit,remove);
                list.append(row);
            }
        });
    }
    async function refresh() {
        const id=++revision;
        ready=false;
        retry.hidden=true;
        controls();
        render();
        result.textContent=t('lang_loading_3','Loading…');
        try {
            const pricing=await price(entries);
            if (id!==revision) return;
            if (entries.length && pricing.charges?.length!==entries.length) throw Error(title+' · '+t('lang_about_unavailable','Unavailable'));
            showTax(pricing.chargeOptions);
            entries=pricing.charges || [];
            ready=true;
            render(true);
            result.replaceChildren(t('lang_sale_total','Sale total')+' ',isolated(money(pricing.tip?.due ?? pricing.header.salesTotalForDoc)));
            if (entries.length===20) result.append(' · '+title+' '+editAmount(20)+'/'+editAmount(20));
            controls();
        } catch(error) {
            if (id!==revision) return;
            // A disabled branch may still have a staged charge. Removing the
            // last one must restore a normal quote without requesting charge access.
            retry.hidden=false;
            result.textContent=error.status===503?t('lang_request_failed','Request failed'):error.message;
        }
    }
    on(form,'input',e=>{e.target.removeAttribute('aria-invalid');controls();});
    on(form,'submit',e=>{
        e.preventDefault();
        if (add.disabled) return;
        const value=chargeAmount(amount.value,locale,digits);
        if (!name.value.trim() || !value) {
            const field=!name.value.trim()?name:amount;
            result.textContent=field===name?get('#charge-label').textContent+' · '+t('lang_rd_required','Required')
                :t('lang_enter_a_valid_amount','Enter a valid amount.');
            field.setAttribute('aria-invalid','true');
            field.focus();
            return;
        }
        entries[editing<0?entries.length:editing]={name:name.value.trim(),amount:value,taxed:tax.checked};
        clear();
        refresh();
        name.focus();
    });
    function close() {
        revision++;
        dialog.close();
        clear();
    }
    on(launch,'click',()=>{
        clear();
        showTax(null);
        entries=accepted.slice();
        dialog.showModal();
        refresh();
    });
    on(retry,'click',refresh);
    on(dialog,'cancel',close);
    on(get('#cancel-charges'),'click',close);
    on(save,'click',()=>{
        if (save.disabled) return;
        close();
        apply(entries);
    });
    signal.addEventListener('abort',close,{once:true});
    return (charges,empty)=>{
        accepted=charges;
        launch.hidden=empty;
        place(!empty && charges.length>0);
        if(!charges.length){
            launch.textContent=t('lang_add_charge','Add charge');
            launch.removeAttribute('aria-label');
            return;
        }
        const label=charges.length===1?charges[0].name:title+' ('+editAmount(charges.length)+')';
        const formatted=money(chargeTotal(charges));
        launch.replaceChildren(isolated(label),' · ',isolated(formatted));
        launch.setAttribute('aria-label',t('lang_action_edit','Edit')+' '+title+' · '+label+' '+formatted);
    };
}
