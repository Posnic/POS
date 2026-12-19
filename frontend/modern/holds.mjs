// Park through the normal sale service. A hold owns its own retry identity.
export function mountHolds(root,{on,hold,parked,reviewHold,settleHold,money,locale,customerLabel,current,busy,refresh,saved}){
    const get=selector=>root.querySelector(selector);
    get('.cart-heading h1').insertAdjacentHTML('afterend',
        '<button id="parked" aria-haspopup="dialog">Parked</button>');
    const review=get('#review');
    const actions=document.createElement('div');
    actions.className='checkout-actions';
    review.before(actions);
    actions.innerHTML='<button id="hold-sale" aria-haspopup="dialog" disabled>Hold</button>';
    actions.append(review);
    const panel=document.createElement('dialog');
    panel.id='park-cart';
    panel.setAttribute('aria-labelledby','park-title');
    panel.innerHTML=`
        <h2 id="park-title">Hold sale</h2>
        <p id="hold-buyer"></p><dl><dt>Total</dt><dd></dd></dl>
        <p id="hold-help"></p><p role="alert"></p>
        <footer><button id="stay">Back</button><button class="primary" id="park-confirm">Hold sale</button></footer>`;
    const list=document.createElement('dialog');
    list.id='parked-list';
    list.setAttribute('aria-labelledby','parked-title');
    list.innerHTML=`
        <h2 id="parked-title">Parked sales</h2>
        <p>Resume in Classic to edit or take payment.</p>
        <p aria-live="polite"></p><div></div>
        <footer><button id="close-parked">Back</button><button id="reload-parked">Refresh</button></footer>`;
    root.append(panel,list);
    const park=get('#hold-sale'), open=get('#parked'), back=get('#stay'), confirm=get('#park-confirm');
    const error=panel.querySelector('[role=alert]');
    let attempt, saving=false, unknown=false;
    on(park,'click',()=>{
        const quote=current();
        if(!quote || saving || unknown) return;
        const {draft,total,pricing}=quote;
        const issue=draft.create_customer_on_save?'Save the customer separately before holding this cart.':
            draft.coupon_code || draft.redeem_points?'Remove coupons and points before holding. Apply them at payment.':
            draft.tip_amount?'Remove the staff tip before holding. Add it at payment.':
            pricing.discountPolicy?.needsApproval?'Remove the discount requiring approval before holding.':
            total===0?'Review this zero-total sale before completing it.':'';
        get('#hold-buyer').textContent=customerLabel();
        panel.querySelector('dd').textContent=money(total);
        get('#hold-help').textContent=issue || 'Reserve stock now. No payment will be taken. Resume from Parked.';
        confirm.hidden=!!issue;
        confirm.textContent='Hold sale';
        error.textContent='';
        const note=get('#discount-note').value.trim();
        attempt={quote,key:crypto.randomUUID(),draft:{...draft,...(note?{discount_description:note}:{})}};
        panel.showModal();
        if(!issue)confirm.focus();
    });
    on(back,'click',()=>panel.close());
    on(panel,'cancel',e=>{if(saving || unknown)e.preventDefault();});
    on(confirm,'click',async()=>{
        if(saving || confirm.hidden || !attempt) return;
        const {quote,draft,key}=attempt;
        if(!unknown && current()!==quote){
            error.textContent='Cart changed. Go back and review it.';
            return;
        }
        saving=confirm.disabled=back.disabled=true;
        busy(true,unknown);
        try{
            await hold(draft,quote.total,key,quote.pricing.items);
            unknown=false;
            attempt=null;
            panel.close();
            saved('Sale held · '+money(quote.total)+' · No payment taken');
        }catch(cause){
            unknown=!!cause.uncertain || (unknown && cause.response?.data?.submission_outcome!=='not_saved');
            if(unknown){
                confirm.textContent='Retry same hold';
                error.textContent='Hold status unknown. Retry this hold before starting another sale.';
            }else{
                error.textContent=cause.message;
                if(cause.response?.data?.submission_outcome==='not_saved'){
                    confirm.hidden=true;
                    await refresh();
                }
            }
        }finally{
            saving=confirm.disabled=false;
            back.disabled=unknown;
            busy(false,unknown);
            if(panel.open)(confirm.hidden?back:confirm).focus();
        }
    });
    const detail=document.createElement('dialog');
    detail.id='resume-hold';
    detail.setAttribute('aria-labelledby','resume-title');
    detail.innerHTML=`
        <h2 id="resume-title">Resume sale</h2><p id="held-customer"></p>
        <ul></ul><dl><dt>Cash due</dt><dd></dd></dl>
        <p id="resume-help"></p><p role="alert"></p>
        <footer><button id="leave-hold">Back</button><button id="edit-held">Edit in Classic</button>
        <button id="collect-held" class="primary">Confirm cash</button></footer>`;
    root.append(detail);
    if(reviewHold)list.querySelector('p').textContent='Choose a sale to review its items and amount due.';
    const leave=get('#leave-hold'), edit=get('#edit-held'), collect=get('#collect-held');
    let chosen;
    function classic(id){location.assign('dashboard.html#/sales/'+id+'/hold');}
    async function resume(id){
        if(open.disabled || !list.open)return;
        if(!reviewHold)return classic(id);
        const request=++sequence;
        message.textContent='Opening held sale…';
        try{
            const info=await reviewHold(id);
            if(request!==sequence || !list.open || open.disabled)return;
            if(info.id!==id || !Array.isArray(info.items))throw Error('Invalid hold');
            chosen={info,key:crypto.randomUUID()};
            get('#held-customer').textContent=[info.number,info.customer].filter(Boolean).join(' · ');
            detail.querySelector('ul').replaceChildren(...info.items.map(line=>{
                const row=document.createElement('li');
                row.textContent=[new Intl.NumberFormat(locale,{maximumFractionDigits:3}).format(line.item_quantity),
                    line.item_unit,'×',line.item_name].filter(Boolean).join(' ');
                if(Number.isFinite(line.total_amount))row.append(' · '+money(line.total_amount));
                return row;
            }));
            detail.querySelector('dd').textContent=money(info.total);
            edit.hidden=false;
            collect.hidden=!info.eligible;
            get('#resume-help').textContent=info.eligible?'Stock is reserved. Confirm only after receiving cash.':
                'Open this sale in Classic to check the payment details.';
            collect.textContent='Confirm cash';
            detail.querySelector('[role=alert]').textContent='';
            list.close();
            detail.showModal();
            leave.focus();
        }catch{
            if(request===sequence)message.textContent='Hold unavailable. Refresh Parked and try again.';
        }
    }
    on(detail,'cancel',e=>{if(saving || unknown)e.preventDefault();});
    on(leave,'click',()=>{detail.close();open.focus();});
    on(edit,'click',()=>classic(chosen.info.id));
    on(collect,'click',async()=>{
        if(!chosen || saving || collect.hidden || !detail.open)return;
        const {info,key}=chosen;
        saving=leave.disabled=edit.disabled=collect.disabled=true;
        busy(true,unknown);
        try{
            await settleHold(info,key);
            unknown=false;
            chosen=null;
            detail.close();
            saved('Sale paid · '+info.number+' · '+money(info.total));
        }catch(cause){
            unknown=!!cause.uncertain || (unknown && cause.response?.data?.submission_outcome!=='not_saved');
            detail.querySelector('[role=alert]').textContent=unknown?
                'Payment status unknown. Retry without taking cash again.':cause.message;
            if(unknown)collect.textContent='Retry same payment';
            else edit.hidden=collect.hidden=true;
        }finally{
            saving=collect.disabled=false;
            leave.disabled=edit.disabled=unknown;
            busy(false,unknown);
            if(detail.open)(collect.hidden?leave:collect).focus();
        }
    });
    const reload=get('#reload-parked'), rows=list.querySelector('div'), message=list.querySelector('[aria-live]');
    const date=new Intl.DateTimeFormat(locale,{dateStyle:'short',timeStyle:'short'});
    let sequence=0;
    async function load(){
        const version=++sequence;
        reload.disabled=true;
        rows.replaceChildren();
        message.textContent='Loading parked sales…';
        try{
            const entries=await parked();
            if(sequence!==version || !list.open)return;
            message.textContent=entries.length?'Most recent holds · '+entries.length:'No parked sales.';
            for(const entry of entries){
                const button=document.createElement('button');
                button.type='button';
                const time=new Date(entry.parked_at);
                const detail=document.createElement('small');
                detail.textContent=[entry.sales_id,entry.parked_at && Number.isFinite(+time)?date.format(time):''].filter(Boolean).join(' · ');
                button.append(entry.customer_name+' · '+money(entry.total_amount),detail);
                button.onclick=()=>resume(entry.sales_document_id);
                rows.append(button);
            }
        }catch{
            if(sequence===version)message.textContent='Unable to load parked sales. Try Refresh.';
        }finally{
            if(sequence===version)reload.disabled=false;
        }
    }
    on(open,'click',()=>{list.showModal();load();});
    on(get('#close-parked'),'click',()=>list.close());
    on(reload,'click',load);
    return (disabled,dirty)=>{
        park.disabled=disabled;
        open.disabled=dirty;
    };
}
