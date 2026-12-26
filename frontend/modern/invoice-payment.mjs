// Only a confirmed manual receipt changes money. Recovery sends the original ID alone.
export function offerInvoicePayment({q,detail,branchCountry,t,amount,amounts,node,record,onEdit}) {
    const methods=new Map([
        ['Cash',t('lang_cash_title','Cash')],['Bank transfer',t('lang_bank_transfer','Bank transfer')],
        ['UPI',t('lang_upi','UPI')],['Card',t('lang_card','Card')],
        ['Cheque',t('lang_cheque_title','Cheque')],['Other',t('lang_other','Other')]
    ]);
    // A pending payment must remain readable even after a change of region.
    const scale=10**(q.currencyDigits??2);
    if(q.methods){
        for(const key of methods.keys())if(!q.methods.includes(key))methods.delete(key);
    }else if(!/^(in|ind|india)$/i.test(String(branchCountry || '').trim()) && !q.check)methods.delete('UPI');
    const section=node('div','');
    section.className='invoice-payment';
    detail.append(section);
    const button=(id,label,action)=>{
        const b=node('button',label);
        b.type='button';
        b.id='invoice-'+id;
        b.onclick=action;
        return b;
    };
    const checkLabel=t('lang_check_status','Check payment status');
    const pending=t('lang_invoice_pending_payment','Payment confirmation pending. Do not collect again.');
    const received=t('lang_amount_received','Amount received');
    const due=t('lang_balance_due_2','Balance due');
    const save=t('lang_record_payment','Record payment');
    if(q.check){
        const check=button('resume',checkLabel,()=>record({request_id:q.check.request_id,checkOnly:true}));
        section.append(node('strong',pending),node('p',[methods.get(q.check.method),amount(q.check.amount)].filter(Boolean).join(' · ')),check);
        return;
    }
    const start=button('receive',save,edit);
    section.append(start);
    const fields=node('form','');
    fields.autocomplete='off';
    const input=node('input','');
    input.id='invoice-received';
    input.inputMode='decimal';
    input.dir='ltr';
    input.value=amounts.format(q.balance);
    const method=node('select','');
    method.id='invoice-method';
    for(const [value,label] of methods)method.add(new Option(label,value));
    const reference=node('input','');
    reference.id='invoice-reference';
    reference.dir='auto';
    reference.maxLength=80;
    for(const [name,control] of [[received,input],[t('lang_payment_method','Payment method'),method],
        [t('lang_reference_utr_optional','Reference / UTR (optional)'),reference]]){
        const label=node('label',name);
        label.append(control);
        fields.append(label);
    }
    const error=node('span','');
    error.id='invoice-amount-error';
    error.setAttribute('role','alert');
    input.setAttribute('aria-describedby',error.id);
    input.oninput=()=>{error.textContent='';input.removeAttribute('aria-invalid');};
    const review=node('button',t('lang_review_title','Review'));
    review.id='invoice-review';
    review.type='submit';
    review.className='primary';
    const original=Array.from(detail.childNodes);
    const cancel=button('cancel-payment',t('lang_cancel','Cancel'),()=>{
        input.value=amounts.format(q.balance);
        input.oninput();
        reference.value='';
        method.selectedIndex=0;
        section.replaceChildren(start);
        detail.replaceChildren(...original);
        start.focus();
    });
    fields.append(error,cancel,review);
    function edit(){
        onEdit?.();
        // Keep the buyer and amount in sight on a narrow till, even with
        // larger type or a validation message. The header keeps the invoice ID.
        const balance=node('dl','');
        balance.append(node('dt',due),node('dd',amount(q.balance)));
        detail.replaceChildren(detail.firstElementChild,balance,section);
        detail.scrollTop=0;
        section.replaceChildren(fields);
        input.focus();
        input.select();
        fields.scrollIntoView({block:'nearest'});
    }
    fields.onsubmit=event=>{
        event.preventDefault();
        const minor=amounts.parse(input.value);
        const balance=Math.round(q.balance*scale);
        if(!(minor>0) || minor>balance){
            error.textContent=minor>balance?due+' · '+amount(q.balance):
                t('lang_enter_a_valid_amount','Enter a valid amount.');
            input.setAttribute('aria-invalid','true');
            input.focus();
            input.select();
            fields.scrollIntoView({block:'nearest'});
            return;
        }
        const payment={amount:minor/scale,method:method.value,reference:reference.value.trim(),
            expectedBalance:q.balance,paymentReview:q.paymentReview,revision:q.revision,request_id:crypto.randomUUID()};
        const summary=node('dl','');
        for(const [name,value] of [[methods.get(payment.method),amount(payment.amount)],
            [t('lang_reference_title','Reference'),payment.reference],[t('lang_invoice_after_payment','Balance after payment'),amount((balance-minor)/scale)]]){
            if(value)summary.append(node('dt',name),node('dd',value));
        }
        const revise=button('revise',t('lang_back_to_editing','Back to editing'),edit);
        const confirm=button('confirm',save,()=>record(payment));
        confirm.className='primary';
        const note=node('p',t('lang_enter_only_the_new_payment_this_records_mo','Record only money already received. This does not charge a card or contact a bank.'));
        note.id='invoice-effect';
        confirm.setAttribute('aria-describedby',note.id);
        section.replaceChildren(summary,note,revise,confirm);
        revise.focus();
        section.scrollIntoView({block:'nearest'});
    };
}
