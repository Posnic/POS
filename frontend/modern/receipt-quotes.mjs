// Keep raw draft whitespace for typing, selection and undo. Only the parsed
// library is sent to the branch. Quote assignment belongs to checkout.
export function quoteDraft(policy,displayText){
    return {
        source:policy?.source??'none',order:policy?.order??'sequential',
        showQr:policy?.showQr===true,qrSizeMm:policy?.qrSizeMm??22,
        text:(policy?.quotes||[]).map(displayText).join('\n\n')
    };
}

export function quotePolicy({text,...settings}){
    const quotes=text.split(/\n\s*\n/).map(q=>q.trim()).filter(Boolean);
    return {...settings,quotes};
}

export function mountQuotes(host,{on,t,update}){
    host.innerHTML='<summary></summary><fieldset>'+
        '<label><span></span><select id="rq-source"></select></label>'+
        '<label><span></span><select id="rq-order"></select></label>'+
        '<label><span></span><input id="rq-qr" type="checkbox"></label>'+
        '<label><span></span><select id="rq-size"></select></label>'+
        '<label><span></span><textarea id="rq-list" dir="auto" rows="5" aria-describedby="rq-count rq-error"></textarea></label>'+
        '<small id="rq-count"></small><small id="rq-error" role="alert"></small></fieldset>';
    const get=s=>host.querySelector(s);
    const source=get('#rq-source'),order=get('#rq-order'),qr=get('#rq-qr'),size=get('#rq-size'),list=get('#rq-list');
    const title=t('lang_receipt_quotes','Receipt quotes');
    get('summary').textContent=title;
    source.previousElementSibling.textContent=t('lang_library','Library');
    order.previousElementSibling.textContent=t('lang_order','Order');
    qr.previousElementSibling.textContent=t('lang_quote_qr_meaning','QR for Tamil and English meaning');
    size.previousElementSibling.textContent=t('lang_quote_qr_size','QR size');
    list.previousElementSibling.textContent=t('lang_my_quotes_separate_entries_with_a_blank_li','My quotes - separate entries with a blank line');
    source.add(new Option(t('lang_off','Off'),'none'));
    source.add(new Option(t('lang_thirukkural_1_330_tamil_couplets','Thirukkural - 1,330 Tamil couplets'),'thirukkural'));
    source.add(new Option(t('lang_my_quotes','My quotes'),'custom'));
    order.add(new Option(t('lang_in_bill_number_order','In bill-number order'),'sequential'));
    order.add(new Option(t('lang_random','Random'),'random'));
    for(const n of [18,22,26])size.add(new Option(n+' mm',String(n)));
    const error=get('#rq-error'),count=get('#rq-count');
    on(host,'input',()=>update({source:source.value,order:order.value,showQr:qr.checked,qrSizeMm:Number(size.value),text:list.value}));
    on(host,'toggle',()=>{if(host.open)get('summary').scrollIntoView({block:'start'});});
    function render(draft,policy){
        source.value=draft.source;
        order.value=draft.order;
        qr.checked=draft.showQr;
        size.value=String(draft.qrSizeMm);
        if(list.value!==draft.text)list.value=draft.text;
        const custom=draft.source==='custom';
        const tamil=draft.source==='thirukkural';
        order.parentElement.hidden=draft.source==='none';
        qr.parentElement.hidden=!tamil;
        size.parentElement.hidden=!tamil || !draft.showQr;
        const {quotes}=policy;
        // Match the API's stored text limit, including its escaped delimiters.
        const lengths=quotes.map(q=>q.replace(/[<>]/g,'&lt;').length);
        const long=lengths.findIndex(n=>n>600);
        const overflow=long>=0 || quotes.length>200;
        list.parentElement.hidden=count.hidden=!custom && !overflow;
        count.textContent=t('lang_count','Count')+' · '+quotes.length+' / 200';
        const message=long>=0?title+' #'+(long+1)+' · '+lengths[long]+' / 600':
            quotes.length>200?title+' · '+quotes.length+' / 200':
            custom && !quotes.length?t('lang_rd_required','Required'):'';
        list.setAttribute('aria-invalid',String(!!message));
        if(error.textContent!==message)error.textContent=message;
    }
    return {render,get invalid(){return !!error.textContent;},
        lock(value){get('fieldset').disabled=value;},
        clear(){host.open=false;list.value=error.textContent=count.textContent='';}};
}
