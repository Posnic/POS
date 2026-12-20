import { mountClearParked } from './clear-parked.mjs';
import { readQuantity } from './quantity.mjs';

// Park through the normal sale service. A hold owns its own retry identity.
export function mountHolds(root,{t=(_,fallback)=>fallback,seller,sellerLabel,on,recoverShift,hold,parked,reviewClear,clearParked,reviewHold,cancelHold,settleHold,money,locale,customerLabel,refreshPrices,current,busy,refresh,saved}){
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
    for(const modal of [panel,list])modal.querySelectorAll('p,h2').forEach(node=>node.dir='auto');
    root.append(panel,list);
    const park=get('#hold-sale'), open=get('#parked'), back=get('#stay'), confirm=get('#park-confirm');
    const error=panel.querySelector('[role=alert]'), help=get('#hold-help');
    const holdLabel=t('lang_hold_sale','Hold sale');
    back.textContent=t('lang_back','Back');
    get('#park-title').textContent=holdLabel;
    panel.querySelector('dt').textContent=t('lang_total','Total');
    let attempt, saving=false, unknown=false;
    on(park,'click',()=>{
        const quote=current();
        if(!quote || saving || unknown || (seller && !seller.valid())) return;
        const {draft,total,pricing}=quote;
        const issue=draft.create_customer_on_save?'Save the customer separately before holding this cart.':
            draft.coupon_code || draft.redeem_points?'Remove coupons and points before holding. Apply them at payment.':
            draft.tip_amount?'Remove the staff tip before holding. Add it at payment.':
            pricing.discountPolicy?.needsApproval?'Remove the discount requiring approval before holding.':
            total===0?'Review this zero-total sale before completing it.':'';
        get('#hold-buyer').textContent=[customerLabel(),sellerLabel?.(seller?.label())].filter(Boolean).join(' · ');
        panel.querySelector('dd').textContent=money(total);
        help.hidden=false;
        help.textContent=issue || t('lang_hold_reserve','Reserve stock now. No payment will be taken. Resume from Parked.');
        confirm.hidden=!!issue;
        confirm.textContent=holdLabel;
        error.textContent='';
        const note=get('#discount-note').value.trim();
        attempt={quote,key:crypto.randomUUID(),draft:{...draft,...(seller?{salesperson_code:seller.value()}:{}),...(note?{discount_description:note}:{})}};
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
            const result=await hold(draft,quote.total,key,quote.pricing.items);
            unknown=false;
            attempt=null;
            panel.close();
            saved([t('lang_hold_saved','Sale held'),money(quote.total),t('lang_hold_unpaid','No payment taken'),
                result?.register_review_required?t('lang_hold_register_check','Check the register entry.'):''].filter(Boolean).join(' · '));
        }catch(cause){
            unknown=!!cause.uncertain || (unknown && cause.response?.data?.submission_outcome!=='not_saved');
            if(unknown){
                help.hidden=true;
                confirm.textContent=t('lang_hold_retry','Retry same hold');
                error.textContent=t('lang_hold_unknown','Hold status unknown. Retry this hold before starting another sale.');
            }else{
                error.textContent=cause.message;
                if(cause.response?.data?.submission_outcome==='not_saved'){
                    help.hidden=confirm.hidden=true;
                    if(cause.response.data.code==='hold_stock_short')
                        error.textContent=t('lang_hold_stock_short','Stock changed. Go back and check the quantities. No sale was held.');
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
        <ul></ul><button id="adjust-held">Change quantities</button>
        <form id="held-quantities" hidden><div></div>
        <footer><button type="button" id="cancel-held-edit">Cancel</button>
        <button type="submit" class="primary">Review changes</button></footer></form>
        <dl><dt>Cash due</dt><dd></dd></dl>
        <p id="resume-help"></p><p id="held-alert" role="alert"></p>
        <footer><button id="leave-hold">Back</button><button id="edit-held">Edit in Classic</button>
        <button id="collect-held" class="primary">Confirm cash</button></footer>
        <button id="cancel-parked" hidden></button>
        <footer id="cancel-parked-actions" hidden><button id="keep-parked-sale"></button>
        <button id="release-parked" class="primary"></button></footer>`;
    detail.querySelectorAll('p,h2').forEach(node=>node.dir='auto');
    root.append(detail);
    if(reviewHold)list.querySelector('p').textContent='Choose a sale to review its items and amount due.';
    const leave=get('#leave-hold'), edit=get('#edit-held'), collect=get('#collect-held');
    const adjust=get('#adjust-held'), form=get('#held-quantities'), alert=detail.querySelector('[role=alert]');
    const quantityText=new Intl.NumberFormat(locale,{maximumFractionDigits:3,useGrouping:false});
    const cancel=get('#cancel-parked'), cancelActions=get('#cancel-parked-actions');
    const keep=get('#keep-parked-sale'), release=get('#release-parked');
    const checkLabel=t('lang_hold_release_check','Check cancellation');
    const pendingLabel=t('lang_hold_release_pending','Cancellation is pending. Do not take payment. Check with the till that parked this sale.');
    cancel.textContent=t('lang_hold_cancel_action','Cancel hold');
    let chosen,original;
    function present(info){
        if(!info.pricing)original=info;
        release.hidden=false;
        form.hidden=cancelActions.hidden=true;
        cancel.hidden=!info.canCancel || !cancelHold || !!info.pricing;
        form.querySelector('[type=submit]').disabled=false;
        adjust.hidden=!info.eligible;
        detail.querySelector('ul').hidden=detail.querySelector('dl').hidden=collect.parentElement.hidden=false;
        get('#resume-title').textContent=info.pricing?'Review changes':'Resume sale';
        chosen={info,key:crypto.randomUUID()};
        get('#held-customer').textContent=[info.number,info.customer,sellerLabel?.(info.salesperson)].filter(Boolean).join(' · ');
        detail.querySelector('ul').replaceChildren(...info.items.map(line=>{
            const row=document.createElement('li');
            row.textContent=[new Intl.NumberFormat(locale,{maximumFractionDigits:3}).format(line.item_quantity),
                line.item_unit,'×',line.item_name].filter(Boolean).join(' ');
            if(Number.isFinite(line.total_amount))row.append(' · '+money(line.total_amount));
            return row;
        }));
        detail.querySelector('dt').textContent=info.trackingChanged?
            t('lang_hold_parked_total','Parked total'):t('lang_hold_cash_due','Cash due');
        detail.querySelector('dd').textContent=money(info.total);
        leave.textContent=info.pricing?'Discard changes':'Back';
        edit.hidden=!!info.pricing || !!info.trackingChanged;
        collect.hidden=!info.eligible;
        get('#resume-help').textContent=info.trackingChanged?
            t('lang_hold_tracking_review','Check item availability and inventory tracking with a manager before taking payment.'):
            info.eligible?'Stock is reserved. Confirm only after receiving cash.':
            'Open this sale in Classic to check the payment details.';
        collect.textContent='Confirm cash';
        detail.querySelector('[role=alert]').textContent='';
        if(info.cancelling){
            edit.hidden=collect.hidden=cancel.hidden=adjust.hidden=true;
            get('#resume-help').textContent=pendingLabel;
            if(info.canCancel && cancelHold)showCancellation(true);
        }
        if(info.pricing)get('#resume-help').textContent='Original total '+money(original.total)+'. Confirm only after receiving cash.';
    }
    function showCancellation(pending){
        cancel.hidden=adjust.hidden=collect.parentElement.hidden=true;
        cancelActions.hidden=false;
        get('#resume-title').textContent=pending?checkLabel:t('lang_hold_release_title','Cancel this hold?');
        detail.querySelector('dt').textContent=t('lang_hold_parked_total','Parked total');
        get('#resume-help').textContent=pending?pendingLabel:t('lang_hold_release_help',
            'Return the listed items to stock and remove this sale from Parked. No payment or refund will be recorded.');
        keep.textContent=pending?t('lang_back','Back'):t('lang_hold_keep','Keep hold');
        release.textContent=pending?checkLabel:t('lang_hold_release_confirm','Cancel hold and return stock');
        if(detail.open)keep.focus();
    }
    on(cancel,'click',()=>{
        if(!saving && !unknown && chosen?.info.canCancel && !cancel.hidden)showCancellation(false);
    });
    on(keep,'click',()=>{
        if(saving)return;
        if(chosen.info.cancelling){detail.close();open.focus();return;}
        present(original);
        cancel.focus();
    });
    on(release,'click',async()=>{
        if(saving || cancelActions.hidden || !chosen?.info.canCancel)return;
        const {info}=chosen;
        saving=keep.disabled=release.disabled=true;
        busy(true,false);
        try{
            await cancelHold(info);
            chosen=null;
            detail.close();
            saved(t('lang_hold_cancelled','Hold cancelled · Stock returned')+' · '+info.number,true);
        }catch(cause){
            chosen.info={...info,cancelling:true};
            showCancellation(true);
            if(cause.status===409 || cause.status===403){
                release.hidden=true;
                get('#resume-help').textContent=t('lang_hold_release_changed','Check Parked and the payment status before trying again.');
            }
        }finally{
            saving=keep.disabled=release.disabled=false;
            busy(false,false);
            if(detail.open)keep.focus();
        }
    });
    function changeQuantities(){
        cancel.hidden=true;
        if(saving || unknown || !chosen)return;
        const {info}=chosen;
        adjust.hidden=detail.querySelector('ul').hidden=detail.querySelector('dl').hidden=collect.parentElement.hidden=true;
        get('#resume-title').textContent='Change quantities';
        get('#resume-help').textContent='Review the new total before payment. Your saved hold stays unchanged until you confirm cash.';
        alert.textContent='';
        form.querySelector('div').replaceChildren(...info.items.map(line=>{
            const label=document.createElement('label');
            const input=document.createElement('input');
            input.inputMode=line.whole?'numeric':'decimal';
            input.autocomplete='off';
            input.setAttribute('aria-describedby','held-alert');
            input.value=quantityText.format(line.item_quantity);
            label.append([line.item_name,line.item_unit].filter(Boolean).join(' · '),input);
            return label;
        }));
        form.hidden=false;
        const field=form.querySelector('input');
        field.focus();
        field.select();
    }
    function cancelEdit(){
        ++sequence;
        present(chosen.info);
        adjust.focus();
    }
    on(adjust,'click',changeQuantities);
    on(get('#cancel-held-edit'),'click',cancelEdit);
    on(form,'submit',async e=>{
        e.preventDefault();
        const submit=form.querySelector('[type=submit]');
        if(submit.disabled || form.hidden)return;
        const {info}=chosen;
        const quantities=[];
        alert.textContent='';
        for(const field of form.querySelectorAll('input')){
            field.removeAttribute('aria-invalid');
            try{quantities.push(readQuantity(field.value,locale,info.items[quantities.length],Infinity));}
            catch(error){
                alert.textContent=error.message;
                field.setAttribute('aria-invalid','true');
                field.focus();
                return;
            }
        }
        const request=++sequence;
        submit.disabled=true;
        form.querySelectorAll('input').forEach(field=>field.readOnly=true);
        try{
            const updated=await reviewHold(info.id,info.revision,quantities);
            if(request!==sequence || !detail.open)return;
            if(updated.id!==info.id || !updated.pricing || updated.revision!==info.revision)
                throw Error('Reopen the parked sale and check its details.');
            present(updated);
            leave.focus();
        }catch(error){
            if(request===sequence){
                alert.textContent=error.message;
                form.querySelector('input').focus();
                form.querySelector('input').select();
            }
        }finally{
            if(request===sequence){
                submit.disabled=false;
                form.querySelectorAll('input').forEach(field=>field.readOnly=false);
            }
        }
    });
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
            present(info);
            list.close();
            detail.showModal();
            (cancelActions.hidden?leave:keep).focus();
        }catch{
            if(request===sequence)message.textContent='Hold unavailable. Refresh Parked and try again.';
        }
    }
    // Native dialog cancellation may become non-cancelable on repeated Escape.
    // Keep keyboard navigation within the editor until its own Back action.
    on(detail,'keydown',e=>{
        if(e.key!=='Escape' || e.isComposing || detail.querySelector('.sale-keytip'))return;
        if(!saving && !cancelActions.hidden){
            e.preventDefault();
            if(!e.repeat)keep.click();
            return;
        }
        if(saving || unknown || !form.hidden){
            e.preventDefault();
            if(!saving && !unknown && !e.repeat)cancelEdit();
        }
    });
    on(detail,'cancel',e=>{
        if(saving || unknown)e.preventDefault();
        else if(!form.hidden){e.preventDefault();cancelEdit();}
    });
    on(leave,'click',()=>{
        if(chosen.info.pricing && !collect.hidden){
            present(original);
            adjust.focus();
        }else{detail.close();open.focus();}
    });
    on(edit,'click',()=>classic(chosen.info.id));
    on(collect,'click',async()=>{
        if(!chosen || saving || collect.hidden || !detail.open)return;
        const {info,key}=chosen;
        cancel.hidden=true;
        saving=leave.disabled=edit.disabled=adjust.disabled=collect.disabled=true;
        busy(true,unknown);
        try{
            const result=await settleHold(info,key);
            unknown=false;
            chosen=null;
            detail.close();
            saved('Sale paid · '+info.number+' · '+money(info.total)+(result?.register_review_required?' · Check the register entry. Do not charge again.':''),!!info.pricing,result);
        }catch(cause){
            unknown=!!cause.uncertain || (unknown && cause.response?.data?.submission_outcome!=='not_saved');
            detail.querySelector('[role=alert]').textContent=unknown?
                'Payment status unknown. Retry without taking cash again.':cause.message;
            if(unknown)collect.textContent='Retry same payment';
            else if(cause.response?.data?.code==='held_tracking_changed'){
                present({...original,eligible:false,trackingChanged:true});
                alert.textContent=t('lang_hold_tracking_cash','Inventory tracking changed. Payment was not saved. Check any cash received.');
            }else if(cause.response?.data?.code==='held_stock_shortage'){
                saving=false;
                changeQuantities();
                // Cancel must return to the original hold, not an invalid quote.
                chosen={info:original,key:crypto.randomUUID()};
                get('#resume-help').textContent='Original total '+money(original.total)+'. Review the corrected quantity.';
                alert.textContent=cause.message+' Check any cash already received.';
                refreshPrices?.();
            }else{
                adjust.hidden=edit.hidden=collect.hidden=true;
                recoverShift?.(cause,alert,()=>{
                    present(info);
                    alert.textContent='Shift resumed. Check the cash received before confirming.';
                    collect.focus();
                });
            }
        }finally{
            saving=collect.disabled=false;
            leave.disabled=edit.disabled=adjust.disabled=unknown;
            busy(false,unknown);
            if(detail.open && form.hidden)(alert.querySelector('button') || (collect.hidden?leave:collect)).focus();
        }
    });
    const reload=get('#reload-parked'), rows=list.querySelector('div'), message=list.querySelector('[aria-live]');
    const date=new Intl.DateTimeFormat(locale,{dateStyle:'short',timeStyle:'short'});
    let sequence=0;
    const clearing=reviewClear && clearParked && mountClearParked(root,list,{
        on,reviewClear,clearParked,busy,locale,
        invalidate:()=>++sequence,
        refresh:async notice=>{
            await load();
            if(list.open)message.textContent=notice+' '+message.textContent;
        },
    });
    async function load(){
        const version=++sequence;
        clearing?.(false);
        reload.disabled=true;
        rows.replaceChildren();
        message.textContent='Loading parked sales…';
        try{
            const entries=await parked();
            if(sequence!==version || !list.open)return;
            list.querySelector('p').hidden=!entries.length;
            message.textContent=entries.length?'Most recent holds · '+entries.length:'No parked sales.';
            clearing?.(entries.length>0);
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
            if(sequence===version){
                list.querySelector('p').hidden=true;
                message.textContent='Unable to load parked sales. Try Refresh.';
            }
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
