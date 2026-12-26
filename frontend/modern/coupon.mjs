// Offer checks are read-only. Commit only the code to the cart.
export function mountCoupon(root,{on,signal,money,price,apply,chooseCustomer,customerName,t}) {
    const actions=document.createElement('div');
    actions.className='bill-actions';
    actions.innerHTML='<button id="coupon" aria-haspopup="dialog"></button>';
    root.querySelector('.total').before(actions);
    const charges=root.querySelector('#charges');
    if (charges) actions.append(charges);
    const launch=actions.firstElementChild;
    const touchMore=document.createElement('details');
    touchMore.className='coupon-more';
    const summary=document.createElement('summary');
    summary.textContent=t('lang_tab_more','More');
    const touchMenu=document.createElement('div');
    touchMenu.append(root.querySelector('#open-customer-display'));
    touchMore.append(summary,touchMenu);
    root.querySelector('#sale-note').before(touchMore);
    const dialog=document.createElement('dialog');
    dialog.id='sale-coupon';
    dialog.setAttribute('aria-labelledby','coupon-title');
    dialog.innerHTML=`
        <form novalidate>
          <h2 id="coupon-title"></h2>
          <div><span id="coupon-customer-label"></span> · <bdi id="coupon-name"></bdi></div>
          <label><span id="coupon-code-label"></span><input id="coupon-code" dir="auto" autocomplete="off" spellcheck="false"
            aria-describedby="coupon-result" autofocus></label>
          <div id="coupon-result" dir="auto" aria-live="polite" aria-atomic="true"></div>
          <button type="submit" class="primary"></button>
          <button type="button" class="primary" id="coupon-customer" aria-haspopup="dialog" hidden></button>
          <button type="button" id="remove-coupon"></button>
          <button type="button" id="cancel-coupon"></button>
        </form>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const input=get('input'), result=get('#coupon-result'), submit=get('button[type=submit]'), remove=get('#remove-coupon');
    const choose=get('#coupon-customer');
    const title=t('lang_coupon','Coupon');
    get('#coupon-title').textContent=title;
    get('#coupon-customer-label').textContent=t('lang_customer','Customer');
    get('#coupon-code-label').textContent=t('lang_coupon_code','Coupon code');
    choose.textContent=t('lang_choose_customer_2','Choose customer');
    remove.textContent=t('lang_remove_coupon','Remove coupon');
    get('#cancel-coupon').textContent=t('lang_cancel','Cancel');
    function isolate(value) {
        const part=document.createElement('bdi');
        part.textContent=value;
        return part;
    }
    if (chooseCustomer) on(choose,'click',chooseCustomer);
    let current='', checked, request=0;
    let workspace;
    function place(next){
        workspace=next;
        touchMore.hidden=!!workspace;
        actions.hidden=!charges && (!!workspace || !current);
        if(touchMore.hidden) touchMore.open=false;
        const target=current ? workspace?.tools || actions : workspace?.menu || touchMenu;
        if(launch.parentElement!==target) {
            if(current && workspace) target.insertBefore(launch,workspace.more);
            else target.prepend(launch);
        }
    }
    on(root,'focusin',event=>{
        if(touchMore.open && !touchMore.contains(event.target))touchMore.open=false;
    });
    on(root,'pointerdown',event=>{
        if(touchMore.open && !touchMore.contains(event.target))touchMore.open=false;
    });
    on(touchMore,'keydown',event=>{
        if(event.key==='Escape' && touchMore.open){
            event.preventDefault();
            touchMore.open=false;
            summary.focus();
        }
    });
    on(dialog,'close',()=>{
        if(signal.aborted || root.querySelector('dialog[open]'))return;
        if(document.activeElement===document.body || document.activeElement===launch || dialog.contains(document.activeElement)){
            const target=current?launch:workspace?.more.querySelector('summary') || summary;
            target.focus({preventScroll:true});
        }
    });
    function reset() {
        request++;
        checked=undefined;
        get('#coupon-name').textContent=customerName();
        choose.hidden=true;
        submit.hidden=false;
        submit.disabled=false;
        submit.textContent=t('lang_check','Check');
        input.removeAttribute('aria-invalid');
        result.textContent='';
    }
    let expired=false;
    function expiryMessage(){
        return title+' · '+t('lang_expired','Expired');
    }
    function open(){
        reset();
        input.value=current;
        remove.hidden=!current;
        touchMore.open=false;
        if(expired){
            // Replacement starts with typing. Tab goes straight to removal.
            submit.hidden=submit.disabled=true;
            result.textContent=expiryMessage()+' · '+t('lang_hold_unpaid','No payment taken');
            input.setAttribute('aria-invalid','true');
        }
        dialog.showModal();
        input.select();
    }
    function recoverExpired(code){
        if(!expired || !current || code!==current || signal.aborted || root.querySelector('dialog[open]'))return false;
        launch.focus({preventScroll:true});
        open();
        return true;
    }
    on(launch,'click',open);
    on(input,'input',reset);
    on(get('#cancel-coupon'),'click',()=>dialog.close());
    on(remove,'click',()=>{ dialog.close(); apply(''); });
    on(get('form'),'submit',async event=>{
        event.preventDefault();
        if (submit.disabled) return;
        const code=input.value.trim();
        if (checked && checked.input===code) {
            dialog.close();
            apply(checked.code);
            return;
        }
        const id=++request;
        submit.disabled=true;
        result.textContent=t('lang_loading_3','Loading…');
        try {
            if (!code) throw Error(t('lang_a_coupon_code_is_required','A coupon code is required.'));
            const {coupon,header,tip}=await price(code);
            if (signal.aborted || !dialog.open || id!==request) return;
            if (!coupon?.code || !(coupon.discount>0)) throw Error(t('lang_request_failed','Request failed'));
            const due=tip?.due ?? header.salesTotalForDoc;
            if (!Number.isFinite(due) || due<0) throw Error(t('lang_enter_a_valid_amount','Enter a valid amount.'));
            checked={input:code,code:coupon.code};
            result.replaceChildren(t('lang_discount_title','Discount')+' ',isolate(money(coupon.discount)),document.createElement('br'));
            if (due===0) result.append(t('lang_modern_no_payment_due','No payment due'));
            else result.append(t('lang_modern_cash_due','Cash due')+' ',isolate(money(due)));
            submit.textContent=t('lang_apply_discount','Apply discount');
            submit.disabled=false;
            submit.focus();
        } catch (error) {
            if (signal.aborted || !dialog.open || id!==request) return;
            submit.disabled=false;
            // Older preview APIs return this refusal without a reason code.
            // Preserve specific customer, stock and pricing explanations.
            result.textContent=error.status===422 &&
                error.message==='Coupon no longer available. Remove it or apply another code and review the total.'
                ? title+' · '+t('lang_about_unavailable','Unavailable')+'. '+t('lang_desktop_retry','Try again')
                : error.message;
            if (error.response?.couponIssue==='customer') {
                if (chooseCustomer) {
                    submit.hidden=true;
                    submit.disabled=true;
                    choose.hidden=false;
                    choose.setAttribute('aria-describedby','coupon-result');
                    choose.focus();
                } else input.focus();
                return;
            }
            if (!code || error.status===422) input.setAttribute('aria-invalid','true');
            input.focus();
            input.select();
        }
    });
    function render(code,empty,offer) {
        expired=false;
        current=code;
        place(workspace);
        launch.disabled=empty;
        launch.textContent=title;
        if (code) launch.append(' ',isolate(code));
        if (offer) {
            const saving=isolate(money(-offer.discount));
            saving.className='coupon-saving';
            launch.append(' ',saving);
        }
    }
    function customerChanged() {
        if (!dialog.open) return;
        reset();
        input.focus();
        get('form').requestSubmit();
    }
    function markExpired(){
        expired=!!current;
        return expiryMessage();
    }
    return {render,customerChanged,place,markExpired,recoverExpired};
}
