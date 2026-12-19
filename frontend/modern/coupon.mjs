// Offer checks are read-only. Commit only the code to the cart.
export function mountCoupon(root,{on,signal,money,price,apply,chooseCustomer,customerName}) {
    const actions=document.createElement('div');
    actions.className='bill-actions';
    actions.innerHTML='<button id="coupon" aria-haspopup="dialog">Add coupon</button>';
    root.querySelector('.total').before(actions);
    const charges=root.querySelector('#charges');
    if (charges) actions.append(charges);
    const launch=actions.firstElementChild;
    const dialog=document.createElement('dialog');
    dialog.id='sale-coupon';
    dialog.setAttribute('aria-labelledby','coupon-title');
    dialog.innerHTML=`
        <form novalidate>
          <h2 id="coupon-title">Coupon</h2>
          <div>Customer · <bdi id="coupon-name"></bdi></div>
          <label>Coupon code<input id="coupon-code" dir="auto" autocomplete="off" spellcheck="false"
            aria-describedby="coupon-result" autofocus></label>
          <div id="coupon-result" aria-live="polite"></div>
          <button type="submit" class="primary">Check code</button>
          <button type="button" class="primary" id="coupon-customer" aria-haspopup="dialog" hidden>Choose customer</button>
          <button type="button" id="remove-coupon">Remove coupon</button>
          <button type="button" id="cancel-coupon">Cancel</button>
        </form>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const input=get('input'), result=get('#coupon-result'), submit=get('button[type=submit]'), remove=get('#remove-coupon');
    const choose=get('#coupon-customer');
    if (chooseCustomer) on(choose,'click',chooseCustomer);
    let current='', checked, request=0;
    function reset() {
        request++;
        checked=undefined;
        get('#coupon-name').textContent=customerName();
        choose.hidden=true;
        submit.hidden=false;
        submit.disabled=false;
        submit.textContent='Check code';
        input.removeAttribute('aria-invalid');
        result.textContent='';
    }
    on(launch,'click',()=>{
        reset();
        input.value=current;
        remove.hidden=!current;
        dialog.showModal();
        input.select();
    });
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
        result.textContent='Checking coupon…';
        try {
            if (!code) throw Error('Enter a coupon code.');
            const {coupon,header,tip}=await price(code);
            if (signal.aborted || !dialog.open || id!==request) return;
            if (!coupon?.code || !(coupon.discount>0)) throw Error('Check the coupon and basket.');
            const due=tip?.due ?? header.salesTotalForDoc;
            if (!Number.isFinite(due) || due<0) throw Error('Check the amount due.');
            checked={input:code,code:coupon.code};
            result.textContent=money(coupon.discount)+' off · '+(due===0?'No payment due':'Cash due '+money(due));
            submit.textContent='Apply coupon';
            submit.disabled=false;
            submit.focus();
        } catch (error) {
            if (signal.aborted || !dialog.open || id!==request) return;
            submit.disabled=false;
            result.textContent=error.message;
            if (error.response?.couponIssue==='customer') {
                if (chooseCustomer) {
                    submit.hidden=true;
                    submit.disabled=true;
                    choose.hidden=false;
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
        current=code;
        launch.disabled=empty;
        launch.textContent=code ? 'Coupon '+code : 'Add coupon';
        if (offer) {
            const saving=document.createElement('bdi');
            saving.textContent=money(-offer.discount);
            launch.append(saving);
        }
    }
    function customerChanged() {
        if (!dialog.open) return;
        reset();
        input.focus();
        get('form').requestSubmit();
    }
    return {render,customerChanged};
}
