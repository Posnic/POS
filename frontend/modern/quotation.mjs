// Never send a quote through the sale journal. Only opaque recovery IDs
// survive a reload. Recovery checks the original document without selling.
export function mountQuotation(root,{client,on,t,money,locale,current,customerLabel,ready,refresh,saved}) {
    const button=document.createElement('button');
    button.id='save-quotation';
    button.disabled=true;
    button.setAttribute('aria-haspopup','dialog');
    button.textContent=t('lang_save_quotation','Save quotation');
    root.querySelector('#review').before(button);
    const panel=document.createElement('dialog');
    panel.id='cart-quotation';
    panel.setAttribute('aria-labelledby','quotation-heading');
    panel.innerHTML=`<h2 id="quotation-heading"></h2><p role="status"></p>
        <dl></dl><p role="alert"></p><footer>
        <button type="button"></button><button type="button" class="primary"></button></footer>`;
    root.append(panel);
    const title=panel.querySelector('h2'), info=panel.querySelector('[role=status]');
    const alert=panel.querySelector('[role=alert]'), list=panel.querySelector('dl');
    const [back,retry]=panel.querySelectorAll('button');
    const quantity=new Intl.NumberFormat(locale,{maximumFractionDigits:3});
    back.textContent=t('lang_close_title','Close');
    retry.textContent=t('lang_retry','Retry');
    let active, identity, pending=false, uncertain=false;
    function clearMarker(){
        try{sessionStorage.removeItem(client.storageKey);}
        catch{ /* A confirmed save must never be repeated for a storage error. */ }
    }
    const row=(label,amount)=>{
        const left=document.createElement('dt'),right=document.createElement('dd');
        left.textContent=label;
        right.textContent=money(amount);
        list.append(left,right);
    };
    function open(){
        title.textContent=button.textContent;
        alert.textContent=info.textContent='';
        retry.hidden=true;
        list.replaceChildren();
        panel.showModal();
    }
    async function submit(){
        if(pending)return;
        pending=true;
        retry.disabled=back.disabled=true;
        alert.textContent='';
        info.textContent=t('lang_loading_3','Loading…');
        try{
            const number=await client.submit(identity,active?.draft);
            if(!root.contains(panel))return;
            uncertain=false;
            clearMarker();
            if(active)saved();
            active=null;
            title.textContent=t('lang_modern_quote_saved','Quotation saved');
            const reference=document.createElement('bdi');
            reference.dir='ltr';
            reference.textContent=number;
            info.replaceChildren(reference,' · ',t('lang_modern_quote_notice','No stock or payment recorded.'));
            retry.hidden=true;
        }catch(error){
            info.textContent='';
            uncertain=!!error.uncertain || (uncertain && !!active) || !error.status;
            if(uncertain){
                alert.textContent=t('lang_modern_quote_unknown','Could not confirm the quotation. Retry to check the same request.');
                retry.hidden=false;
            }else{
                clearMarker();
                alert.textContent=active ? t('lang_modern_quote_changed','Check the cart and current prices before saving again.') :
                    t('lang_modern_quote_check','Check Quotes before starting another quotation.');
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
    on(panel,'close',()=>{if(active)button.focus();else ready();});
    on(retry,'click',submit);
    on(button,'click',()=>{
        const attempt=current();
        if(!attempt || pending || panel.open)return;
        const result=attempt.pricing.quotation;
        open();
        active=attempt;
        if(!result?.revision || result.total!==attempt.total){
            const messages={
                approval:t('lang_modern_quote_approval','Reduce or remove the discount that requires approval.'),
                customer:t('lang_modern_quote_customer','Select a saved customer or walk-in before quoting.'),
                sale:t('lang_modern_quote_sale','Remove tips, points and coupons before quoting.'),
                unit:t('lang_modern_quote_unit','This selling unit cannot be preserved on a quotation.'),
                tax:t('lang_modern_quote_tax','Taxed charges cannot be preserved on a quotation.')
            };
            alert.textContent=messages[result?.issue] || t('lang_modern_quote_mismatch','The quotation cannot match this cart. Your cart is unchanged.');
            back.focus();
            return;
        }
        identity={key:crypto.randomUUID(),revision:result.revision};
        try{sessionStorage.setItem(client.storageKey,JSON.stringify(identity));}
        catch{
            alert.textContent=t('lang_modern_quote_storage','Allow session storage to save a quotation safely.');
            return;
        }
        for(const line of attempt.pricing.items)row(quantity.format(line.quantity)+' × '+line.name,line.total);
        const {salesExtraDiscount,roundOffForDoc}=attempt.pricing.header;
        if(salesExtraDiscount)row(t('lang_discount_title','Discount'),-salesExtraDiscount);
        for(const charge of attempt.draft.charges || [])row(charge.name,charge.amount);
        if(roundOffForDoc)row(t('lang_round_off','Round Off'),roundOffForDoc);
        row(t('lang_total_title','Total')+' · '+customerLabel(),attempt.total);
        submit();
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
        alert.textContent=t('lang_modern_quote_check','Check Quotes before starting another quotation.');
    }
    return disabled=>{button.disabled=disabled;};
}
