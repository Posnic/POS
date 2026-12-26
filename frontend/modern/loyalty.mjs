export function pointInput(locale) {
    const format=new Intl.NumberFormat(locale,{useGrouping:false}).format;
    const digits=new Map(Array.from({length:10},(_,i)=>[format(i),String(i)]));
    return value=>{
        const raw=Array.from(value.trim(),digit=>digits.get(digit) ?? digit).join('');
        const points=Number(raw);
        return /^[0-9]+$/.test(raw) && Number.isSafeInteger(points) && points>0 ? points : null;
    };
}

// Only the customer's selected points travel with the draft. The server quotes their value.
export function mountLoyalty(root,{actions,t,on,signal,money,locale,price,apply,customerName}) {
    const count=new Intl.NumberFormat(locale).format;
    const parse=pointInput(locale);
    const launch=document.createElement('button');
    launch.id='points';
    launch.hidden=true;
    launch.setAttribute('aria-haspopup','dialog');
    const dialog=document.createElement('dialog');
    dialog.id='sale-points';
    dialog.setAttribute('aria-labelledby','points-title');
    dialog.innerHTML=`<form novalidate>
        <h2 id="points-title">Use points</h2>
        <bdi></bdi><div id="available" dir="auto"></div>
        <label>Points to use<input dir="ltr" inputmode="numeric" autofocus autocomplete="off" aria-describedby="available points-result"></label>
        <div id="points-result" dir="auto" aria-live="polite"></div>
        <button class="primary" type="submit">Check discount</button>
        <button type="button" id="clear-points">Remove points</button>
        <button type="button" id="cancel-points">Cancel</button>
    </form>`;
    root.append(dialog);
    const place=actions.register(launch,dialog);
    const get=s=>dialog.querySelector(s);
    const input=get('input'), submit=get('button'), remove=get('#clear-points'), result=get('#points-result');
    const pointsLabel=t('lang_points','Points');
    const check=t('lang_check','Check');
    const availableText=value=>t('lang_available','Available')+' · '+count(value);
    const describeBalance=value=>{
        get('#available').textContent=value===undefined?'':availableText(value);
    };
    get('h2').textContent=t('lang_redeem_points','Redeem points');
    get('label').firstChild.textContent=pointsLabel;
    remove.textContent=t('lang_remove','Remove');
    get('#cancel-points').textContent=t('lang_cancel','Cancel');
    let used, balance, checked, generation=0;
    function reset(){
        generation++;
        checked=undefined;
        result.textContent='';
        input.removeAttribute('aria-invalid');
        submit.disabled=false;
        submit.textContent=check;
    }
    on(launch,'click',()=>{
        reset();
        get('bdi').textContent=customerName();
        describeBalance(balance);
        if(used!==undefined && balance!==undefined && used>balance){
            input.setAttribute('aria-invalid','true');
            result.textContent=t('lang_hold_unpaid','No payment taken');
        }
        remove.hidden=!used;
        input.value=used || '';
        dialog.showModal();
        input.select();
    });
    on(input,'input',reset);
    on(get('#cancel-points'),'click',()=>dialog.close());
    on(remove,'click',()=>{dialog.close();apply();});
    on(get('form'),'submit',async event=>{
        event.preventDefault();
        if (submit.disabled) return;
        const points=parse(input.value);
        if (checked && checked.used===points) {
            dialog.close();
            apply(checked);
            return;
        }
        const version=++generation;
        submit.disabled=true;
        result.textContent=t('lang_loading_2','Loading...');
        try {
            if (!points)
                throw Error('Enter a whole number of points above zero.');
            const {loyalty,due}=await price(points);
            if (!dialog.open || version!==generation || signal.aborted) return;
            if (loyalty?.used!==points || !(loyalty.discount>0) || !Number.isFinite(due) || due<0)
                throw Error('Check the points and amount due.');
            checked=loyalty;
            describeBalance(loyalty.balance);
            result.textContent=t('lang_discount_title','Discount')+' '+money(loyalty.discount)+' · '+
                t('lang_total_title','Total')+' '+money(due);
            submit.disabled=false;
            submit.textContent=t('lang_apply','Apply');
            submit.focus();
        } catch (error) {
            if (!dialog.open || version!==generation || signal.aborted) return;
            submit.disabled=false;
            const available=error.response?.pointsAvailable;
            if(error.response?.unavailableAdjustment==='points' && Number.isSafeInteger(available) && available>=0){
                balance=available;
                describeBalance(balance);
            }
            result.textContent=error.message;
            input.setAttribute('aria-invalid','true');
            input.focus();
            input.select();
        }
    });
    return (selected,offer)=>{
        used=selected?.used;
        balance=offer?.balance;
        launch.hidden=!used && !balance;
        place(!!used);
        launch.disabled=!used && !balance;
        launch.textContent=used ? (offer?.discount===selected.discount
            ? pointsLabel+' '+count(used)+' · '+money(-selected.discount) : check+' · '+pointsLabel+' '+count(used)) :
            pointsLabel+' · '+count(balance ?? 0);
    };
}

// Keep this action with its receipt. A late result must never overwrite a
// new basket, take focus from the scanner or submit a second payment.
export function offerPointsRecovery(targets,{retry,search,t,signal}) {
    let busy=false;
    const points=t('lang_points','Points');
    const actions=targets.map(target=>{
        const button=document.createElement('button');
        button.type='button';
        button.className='points-recovery';
        button.textContent=points+' · '+t('lang_retry','Retry');
        button.onclick=async()=>{
            if(busy || signal.aborted || !button.isConnected)return;
            busy=true;
            for(const action of actions){
                action.setAttribute('aria-disabled','true');
                action.textContent=points+' · '+t('lang_loading_2','Loading...');
            }
            let done=false;
            try{done=await retry();}catch{/* Keep the original receipt available. */}
            if(signal.aborted)return;
            const focused=document.activeElement===button && button.isConnected;
            for(const action of actions){
                if(!action.isConnected)continue;
                if(done){
                    const note=document.createElement('strong');
                    note.className='points-recovery';
                    note.textContent=points+' · '+t('lang_completed','Completed');
                    action.replaceWith(note);
                }else{
                    action.removeAttribute('aria-disabled');
                    action.textContent=points+' · '+t('lang_desktop_retry','Try again');
                }
            }
            busy=false;
            if(done && focused)search.focus();
        };
        target.append(button);
        return button;
    });
}

export function outcome(data,locale) {
    if (data?.loyalty_pending) return ' · Check pending points before redeeming again';
    const posted=data?.loyalty_result, earned=data?.loyalty_earned;
    if (!posted && !earned) return '';
    const n=new Intl.NumberFormat(locale).format;
    return (posted?' · '+n(posted.redeemed)+' points used':'')+
        ' · '+n(posted?posted.earned:earned.points)+' earned · '+n((posted||earned).balance)+' points left';
}
