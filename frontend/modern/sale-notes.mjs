// Keep sale text separate from the payment reference and discount reason.
// Drafts live only in this cart. The normal sale journal owns submitted text.
export function mountSaleNotes(root,{on,t}) {
    const get=selector=>root.querySelector(selector);
    const sale=t('lang_saledescription_title','Sale note');
    const payment=t('lang_paymentnote_title','Payment note');
    const remove=t('lang_remove','Remove');
    const panel=document.createElement('dialog');
    panel.id='note-editor';
    panel.setAttribute('aria-labelledby','note-title');
    panel.innerHTML=`<h2 id="note-title"></h2>
        <textarea aria-labelledby="note-title" dir="auto" rows="4" autofocus autocomplete="off"></textarea>
        <footer><button type="button" id="cancel-note"></button>
        <button type="button" class="primary" id="apply-note"></button></footer>
        <button type="button" id="remove-note"></button>`;
    root.append(panel);
    const field=panel.querySelector('textarea');
    const discard=get('#remove-note');
    const back=get('#cancel-note');
    back.textContent=t('lang_cancel','Cancel');
    const save=get('#apply-note');
    save.textContent=t('lang_save_changes','Save changes');
    const shortcut=document.createElement('kbd');
    shortcut.dir='ltr';
    shortcut.textContent='Ctrl+Enter';
    save.append(shortcut);
    save.setAttribute('aria-keyshortcuts','Control+Enter Meta+Enter');
    discard.textContent=remove;
    const saleAction=get('#sale-note'), paymentAction=get('#payment-note');
    const saleLabel=document.createElement('span');
    saleAction.append(saleLabel);
    const preview=get('#cash-notes');
    let saleText='', paymentText='', editing;
    function render() {
        for(const [button,title,value] of [[saleAction,sale,saleText],[paymentAction,payment,paymentText]]) {
            (button===saleAction?saleLabel:button).textContent=title+(value?' ✓':'');
            button.classList.toggle('has-note',!!value);
        }
        preview.replaceChildren();
        for(const [title,value] of [[sale,saleText],[payment,paymentText]]) {
            if(!value)continue;
            const label=document.createElement('strong'), body=document.createElement('div');
            label.textContent=title;
            body.dir='auto';
            body.textContent=value;
            preview.append(label,body);
        }
        preview.hidden=!preview.childElementCount;
    }
    for(const button of [saleAction,paymentAction])on(button,'click',()=>{
        editing=button;
        get('#note-title').textContent=button===saleAction?sale:payment;
        field.value=button===saleAction?saleText:paymentText;
        discard.hidden=!field.value;
        panel.showModal();
        field.focus();
    });
    function apply(value) {
        if(editing===saleAction)saleText=value;
        else paymentText=value;
        render();
        panel.close();
    }
    on(panel,'close',()=>{if(!panel.open)field.value='';});
    on(back,'click',()=>panel.close());
    on(discard,'click',()=>apply(''));
    on(save,'click',()=>apply(field.value.trim()));
    // Plain Enter inserts a line break. Never forward this chord to checkout.
    on(field,'keydown',event=>{
        if(event.key!=='Enter' || event.isComposing || event.altKey || event.shiftKey ||
            !(event.ctrlKey || event.metaKey))return;
        event.preventDefault();
        event.stopPropagation();
        if(!event.repeat)save.click();
    });
    render();
    return {
        cart(empty) {
            saleAction.hidden=empty;
            if(empty && (saleText || paymentText)) {
                saleText=paymentText='';
                render();
            }
        },
        review(fromQuotation) {
            paymentAction.hidden=fromQuotation;
            preview.hidden=fromQuotation || !preview.childElementCount;
        },
        lock(value) { paymentAction.disabled=value; },
        fields() {
            return {...(saleText?{sales_description:saleText}:{}),...(paymentText?{payment_description:paymentText}:{})};
        },
        // Other document types do not have an equivalent payment field.
        conflict(hold=false) {
            const affected=[!hold && saleText && sale,paymentText && payment].filter(Boolean);
            return affected.length?remove+' · '+affected.join(' · '):'';
        }
    };
}
