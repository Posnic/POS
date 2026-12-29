// Never send a quote through the sale journal. Only opaque recovery IDs
// survive a reload. Recovery checks the original document without selling.
export function mountQuotation(root,{actions,notes,unfinishedSearch,client,invoice=false,on,t,money,locale,current,customerLabel,seller,discountReason,ready,refresh,saved,view}) {
    const button=document.createElement('button');
    const kind=invoice?'invoice':'quotation';
    button.id='save-'+kind;
    button.disabled=true;
    button.setAttribute('aria-haspopup','dialog');
    button.textContent=invoice?t('lang_save_invoice','Save invoice'):t('lang_save_quotation','Save quotation');
    const panel=document.createElement('dialog');
    panel.id='cart-'+kind;
    panel.setAttribute('aria-labelledby',kind+'-heading');
    panel.innerHTML=`<h2 id="${kind}-heading"></h2><p role="status"></p>
        <dl></dl><p role="alert"></p><footer>
        <button type="button"></button><button type="button" class="primary"></button></footer>`;
    root.append(panel);
    actions.register(button,panel);
    const title=panel.querySelector('h2'), info=panel.querySelector('[role=status]');
    const alert=panel.querySelector('[role=alert]'), list=panel.querySelector('dl');
    const [back,retry]=panel.querySelectorAll('button');
    let viewId;
    const show=document.createElement('button');
    if(view){
        show.id='view-cart-'+kind;
        show.textContent=invoice?t('lang_view_cart_invoice','View invoice'):t('lang_view_cart_quotation','View quote');
        show.hidden=true;
        retry.after(show);
        on(show,'click',()=>panel.close('view'));
    }
    const quantity=new Intl.NumberFormat(locale,{maximumFractionDigits:3});
    back.textContent=t('lang_close_title','Close');
    retry.textContent=t('lang_retry','Retry');
    const check=invoice?t('lang_invoice_draft_check','Check Invoices before creating another draft.'):
        t('lang_modern_quote_check','Check Quotes before starting another quotation.');
    let sellerCode,reason;
    function reviewedDraft(draft){
        if(!draft || (!seller && !reason && !(discountReason && draft.discount_description)))return draft;
        const copy={...draft};
        if(seller)copy.salesperson_code=sellerCode;
        if(discountReason){
            if(reason)copy.discount_description=reason;
            else delete copy.discount_description;
        }
        return copy;
    }
    let active, identity, pending=false, uncertain=false, reviewing=false;
    function clearMarker(){
        try{sessionStorage.removeItem(client.storageKey);}
        catch{ /* A confirmed save must never be repeated for a storage error. */ }
    }
    const row=(label,amount)=>{
        const left=document.createElement('dt'),right=document.createElement('dd');
        const description=document.createElement('bdi');
        description.textContent=label;
        left.append(description);
        right.dir='ltr';
        right.textContent=money(amount);
        list.append(left,right);
    };
    function open(){
        reviewing=false;
        show.hidden=true;
        viewId=undefined;
        panel.returnValue='';
        back.textContent=t('lang_close_title','Close');
        retry.textContent=t('lang_retry','Retry');
        title.textContent=button.textContent;
        alert.textContent=info.textContent='';
        retry.hidden=true;
        list.replaceChildren();
        panel.showModal();
    }
    async function submit(){
        if(pending || !identity)return;
        if(reviewing){
            if(current()!==active || (seller && seller.value()!==sellerCode) || discountReason?.()!==reason){
                retry.hidden=true;
                alert.textContent=t('lang_modern_quote_changed','Check the cart and current prices before saving again.');
                back.focus();
                return;
            }
            try{sessionStorage.setItem(client.storageKey,JSON.stringify(identity));}
            catch{
                alert.textContent=invoice?t('lang_invoice_draft_storage','Allow session storage to save an invoice safely.'):
                    t('lang_modern_quote_storage','Allow session storage to save a quotation safely.');
                return;
            }
            reviewing=false;
            back.textContent=t('lang_close_title','Close');
            retry.textContent=t('lang_retry','Retry');
        }
        pending=true;
        retry.disabled=back.disabled=true;
        alert.textContent='';
        info.textContent=t('lang_loading_3','Loading…');
        try{
            // A disconnected confirmation may already have committed. Check the
            // original reference without issuing another write.
            const result=await client.submit(identity,reviewedDraft(active?.draft),uncertain);
            if(!root.contains(panel))return;
            uncertain=false;
            clearMarker();
            if(active && current()===active)saved();
            active=null;
            title.textContent=invoice?t('lang_invoice_draft_saved','Draft invoice saved'):t('lang_modern_quote_saved','Quotation saved');
            const reference=document.createElement('bdi');
            reference.dir='ltr';
            // Earlier quotation clients return only the display number.
            // Only offer direct navigation for an authoritative document id.
            reference.textContent=typeof result==='string'?result:result.number;
            if(view && typeof result.id==='string' && result.id){
                viewId=result.id;
                show.hidden=false;
            }
            const notice=document.createElement('bdi');
            notice.textContent=t('lang_modern_quote_notice','No stock or payment recorded.');
            info.replaceChildren(reference,document.createElement('br'),notice);
            retry.hidden=true;
        }catch(error){
            info.textContent='';
            if(client.review && (error.status===410 || (error.status===404 && (uncertain || !active)))){
                uncertain=false;
                clearMarker();
                const removed=error.status===410;
                title.textContent=invoice
                    ? removed?t('lang_invoice_delete_done','Draft deleted.'):t('lang_invoice_not_found','Invoice not found')
                    : removed?t('lang_quote_delete_done','Quote deleted.'):
                    t('lang_quote_not_found','Quote not found');
                alert.textContent=removed && active
                    ? t('lang_quote_cart_kept','Your cart is unchanged. You can continue the sale.')
                    : removed?'':check;
                retry.hidden=true;
                return;
            }
            if(client.review && (error.sessionChanged ||
                ((uncertain || !active) && [401,403,409].includes(error.status)))){
                // A different session cannot verify a previous request. Keep
                // its marker for the original till and let the operator exit.
                uncertain=false;
                alert.textContent=check;
                retry.hidden=true;
                requiresReopen=button.disabled=true;
                return;
            }
            uncertain=!!error.uncertain || (uncertain && !!active) || !error.status;
            if(uncertain){
                alert.textContent=invoice?t('lang_invoice_draft_unknown','Could not confirm the invoice. Retry the same request.'):t('lang_modern_quote_unknown','Could not confirm the quotation. Retry to check the same request.');
                retry.hidden=false;
            }else{
                clearMarker();
                alert.textContent=active ? t('lang_modern_quote_changed','Check the cart and current prices before saving again.') :
                    check;
                retry.hidden=true;
                if(active)refresh();
            }
        }finally{
            pending=false;
            back.disabled=uncertain && !!active;
            retry.disabled=false;
            (retry.hidden?back:retry).focus();
        }
    }
    on(panel,'cancel',event=>{if(pending || back.disabled)event.preventDefault();});
    on(back,'click',()=>panel.close());
    on(panel,'close',()=>{
        if(viewId && panel.returnValue==='view')view(viewId);
        else if(!active)ready();
    });
    on(retry,'click',submit);
    let reviewRequest=0,requiresReopen=false;
    on(button,'click',async()=>{
        const attempt=current();
        if(!attempt || pending || panel.open || unfinishedSearch?.())return;
        if(seller && !seller.valid())return;
        sellerCode=seller?.value();
        reason=discountReason?.();
        let result=attempt.pricing[kind];
        const request=++reviewRequest;
        open();
        active=attempt;
        // A receipt-only amount has no catalogue identity for a document draft.
        const custom=attempt.draft?.items?.filter(line=>line.counter_quick);
        const conflict=custom?.length
            ? [t('lang_remove_item','Remove item'),...custom.map(line=>line.item_name)].join(' · ')
            : notes?.conflict();
        if(conflict){
            alert.textContent=conflict;
            back.focus();
            return;
        }
        if(client.review){
            info.textContent=t('lang_loading_3','Loading…');
            back.focus();
            const draft=reviewedDraft(attempt.draft);
            try{result=await client.review(draft===attempt.draft?attempt:{...attempt,draft});}
            catch(error){
                if(request!==reviewRequest || !panel.open)return;
                info.textContent='';
                alert.textContent=seller && error.response?.issue==='seller'
                    ? t('lang_seller_inactive','Previous salesperson is inactive. Choose again.')
                    : t('lang_unavailable','Unavailable');
                return;
            }
            if(request!==reviewRequest || !panel.open || !root.contains(panel))return;
            info.textContent='';
            if(current()!==attempt){
                alert.textContent=t('lang_modern_quote_changed','Check the cart and current prices before saving again.');
                return;
            }
        }
        if(!result?.revision || result.total!==attempt.total){
            const messages={
                approval:t('lang_modern_quote_approval','Reduce or remove the discount that requires approval.'),
                customer:t('lang_modern_quote_customer','Select a saved customer or walk-in before quoting.'),
                sale:t('lang_modern_quote_sale','Remove tips, points and coupons before quoting.'),
                unit:t('lang_modern_quote_unit','This selling unit cannot be preserved on a quotation.'),
                tax:t('lang_modern_quote_tax','Taxed charges cannot be preserved on a quotation.')
            };
            const invoiceMessages={
                approval:messages.approval,
                customer:t('lang_invoice_draft_customer','Select a saved customer or walk-in before saving the invoice.'),
                sale:t('lang_invoice_draft_sale','Remove tips, points and coupons before saving the invoice.'),
                unit:t('lang_invoice_draft_unit','This selling unit cannot be preserved on an invoice.'),
                tax:t('lang_invoice_draft_tax','Taxed charges cannot be preserved on an invoice.')
            };
            alert.textContent=invoice?(invoiceMessages[result?.issue] || t('lang_invoice_draft_mismatch','This invoice cannot match the cart. Your cart is unchanged.')):
                messages[result?.issue] || t('lang_modern_quote_mismatch','The quotation cannot match this cart. Your cart is unchanged.');
            if(result?.issue==='unit'){
                // Review declined before submission. Return through the ordinary
                // sale focus policy and leave no previous draft action to retry.
                active=null;
                identity=null;
                const affected=document.createElement('span');
                affected.className='document-units';
                for(const line of attempt.draft.items){
                    if(!line.item_unit)continue;
                    const entry=document.createElement('strong');
                    for(const value of [line.item_name,line.item_unit]){
                        const label=document.createElement('bdi');
                        label.textContent=value;
                        if(entry.childElementCount)entry.append(' · ');
                        entry.append(label);
                    }
                    affected.append(entry);
                }
                alert.append(affected);
                info.textContent=t('lang_quote_cart_kept','Your cart is unchanged. You can continue the sale.');
                back.textContent=t('lang_back_to_sale','Back to sale');
            }
            back.focus();
            return;
        }
        identity={key:crypto.randomUUID(),revision:result.revision};
        for(const line of attempt.pricing.items)row(quantity.format(line.quantity)+' × '+line.name,line.total);
        const {salesExtraDiscount,roundOffForDoc}=attempt.pricing.header;
        if(salesExtraDiscount)row(t('lang_discount_title','Discount'),-salesExtraDiscount);
        for(const charge of attempt.draft.charges || [])row(charge.name,charge.amount);
        if(roundOffForDoc)row(t('lang_round_off','Round Off'),roundOffForDoc);
        row(t('lang_total_title','Total')+' · '+customerLabel(),attempt.total);
        reviewing=true;
        info.textContent=invoice?t('lang_invoice_draft_notice','Saving moves these items to a draft and clears the cart. Stock and payments stay unchanged.'):
            t('lang_modern_quote_review','Saving creates a quotation and clears the cart. Stock and payments stay unchanged.');
        back.textContent=t('lang_cancel','Cancel');
        if(invoice && result.seller){
            const name=document.createElement('bdi');
            name.textContent=result.seller;
            info.append(document.createElement('br'),t('lang_salesperson','Salesperson')+' · ',name);
        }
        if(reason){
            const text=document.createElement('bdi');
            text.textContent=reason;
            info.append(document.createElement('br'),t('lang_discountnote_title','Discount note')+' · ',text);
        }
        retry.textContent=invoice?t('lang_save_draft','Save draft'):button.textContent;
        retry.hidden=false;
        back.focus();
    });
    try{
        const prior=sessionStorage.getItem(client.storageKey);
        if(prior){
            const {key,revision}=JSON.parse(prior);
            if(typeof key!=='string'||typeof revision!=='string')throw Error();
            identity={key,revision};
            open();
            submit();
        }
    }catch{
        clearMarker();
        open();
        alert.textContent=check;
    }
    return disabled=>{button.disabled=requiresReopen || disabled;};
}
