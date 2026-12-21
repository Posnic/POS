// Only commit the staged list when the cashier accepts the service quote.
export function chargeAmount(text, decimal, digits=2) {
    const raw=text.trim().replace(decimal,'.');
    const amount=Number(raw);
    if (!/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(amount) || amount<=0 ||
        (raw.split('.')[1]?.length||0)>Math.min(2,digits)) return null;
    return amount;
}

export function mountCharges(root,{t=(_,text)=>text,on,signal,money,locale,currency,digits,price,apply}) {
    const launch=document.createElement('button');
    launch.id='charges';
    launch.setAttribute('aria-haspopup','dialog');
    root.querySelector('.total').before(launch);
    const dialog=document.createElement('dialog');
    dialog.id='sale-charges';
    dialog.setAttribute('aria-labelledby','charges-title');
    dialog.innerHTML=`
        <h2 id="charges-title">Additional charges</h2>
        <form>
          <label>Charge name<input id="charge-name" required maxlength="60" autocomplete="off" autofocus></label>
          <label><span id="charge-currency"></span><input id="charge-amount" required inputmode="decimal" autocomplete="off" aria-describedby="charge-result"></label>
          <label class="charge-tax"><input type="checkbox"><span></span></label>
          <button id="charge-add">Add charge</button>
        </form>
        <ul></ul>
        <div id="charge-result" aria-live="polite"></div>
        <button id="charge-retry" hidden>Retry</button>
        <footer><button id="cancel-charges">Cancel</button><button class="primary">Apply charges</button></footer>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const name=get('#charge-name'), amount=get('#charge-amount'), tax=get('input[type=checkbox]');
    const list=get('ul'), form=get('form'), result=get('#charge-result'), retry=get('#charge-retry');
    const save=get('.primary'), add=get('#charge-add');
    get('#charge-currency').textContent='Amount ('+currency+')';
    const decimal=new Intl.NumberFormat(locale).formatToParts(1.1).find(p=>p.type==='decimal').value;
    let canTax=false;
    function showTax(options) {
        canTax=!!options?.rate;
        tax.parentElement.hidden=!options?.rate && !tax.checked;
        if (!options?.rate) get('.charge-tax span').textContent='Tax unavailable · clear tax to continue';
        if (options?.rate) get('.charge-tax span').textContent=options.taxName+' · '+
            new Intl.NumberFormat(locale,{maximumFractionDigits:4}).format(options.rate)+'%';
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
    function render() {
        list.replaceChildren();
        entries.forEach((entry,i)=>{
            const row=document.createElement('li');
            const edit=document.createElement('button');
            edit.textContent=entry.name+' · '+money(entry.amount)+
                (entry.taxed ? entry.tax_amount===undefined?' + tax':' + '+money(entry.tax_amount)+' '+entry.tax_name : '');
            edit.setAttribute('aria-label','Edit '+edit.textContent);
            const remove=document.createElement('button');
            remove.textContent='Remove';
            remove.setAttribute('aria-label','Remove '+entry.name);
            edit.onclick=()=>{
                if (editing>=0 || name.value || amount.value || tax.checked) {
                    result.textContent='Finish the current charge first.';
                    name.focus();
                    return;
                }
                editing=i;
                name.value=entry.name;
                amount.value=String(entry.amount).replace('.',decimal);
                tax.checked=entry.taxed;
                if (entry.taxed) tax.parentElement.hidden=false;
                add.textContent='Update charge';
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
            row.append(edit,remove);
            list.append(row);
        });
    }
    async function refresh() {
        const id=++revision;
        ready=false;
        retry.hidden=true;
        controls();
        render();
        result.textContent='Checking order total…';
        try {
            const pricing=await price(entries);
            if (id!==revision) return;
            if (entries.length && pricing.charges?.length!==entries.length) throw Error('Charges unavailable.');
            showTax(pricing.chargeOptions);
            entries=pricing.charges || [];
            ready=true;
            render();
            result.textContent='Order total '+money(pricing.tip?.due ?? pricing.header.salesTotalForDoc)+
                (entries.length===20?' · Limit of 20 charges reached':'');
            controls();
        } catch(error) {
            if (id!==revision) return;
            retry.hidden=false;
            result.textContent=error.message;
        }
    }
    on(form,'input',e=>{e.target.removeAttribute('aria-invalid');controls();});
    on(form,'submit',e=>{
        e.preventDefault();
        if (add.disabled) return;
        const value=chargeAmount(amount.value,decimal,digits);
        if (!name.value.trim() || !value) {
            const field=!name.value.trim()?name:amount;
            result.textContent=field===name?'Enter a charge name.':'Enter a positive amount in the shop currency.';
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
        launch.textContent=charges.length?'Charges ('+charges.length+')':t('lang_add_charge','Add charge');
    };
}
