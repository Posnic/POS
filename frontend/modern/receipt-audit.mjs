import { tenderLabel, receiptAmount } from './tender.mjs';

// Translate only the built-in labels. Keep shop-defined names and free
// text intact, and always use the stored method for submission.
export function correctionLabels(t){
    const labels={
        'Wrong method selected':t('lang_pc_wrong_method_selected','Wrong method selected'),
        'Cash recorded as UPI':t('lang_pc_cash_recorded_as_upi','Cash recorded as UPI'),
        'UPI recorded as cash':t('lang_pc_upi_recorded_as_cash','UPI recorded as cash'),
        'Card recorded incorrectly':t('lang_pc_card_recorded_incorrectly','Card recorded incorrectly'),
        'Mixed payment missed':t('lang_pc_mixed_payment_missed','Mixed payment missed'),
        'Split amounts entered wrongly':t('lang_pc_split_amounts_entered_wrongly','Split amounts entered wrongly')
    };
    return {
        method:value=>tenderLabel(t,value),
        reason:value=>Object.hasOwn(labels,value)?labels[value]:value
    };
}

function auditContent(audit,locale,t){
    const labels=correctionLabels(t);
    const text=(tag,value)=>{
        const node=document.createElement(tag);
        node.textContent=value;
        return node;
    };
    const title=t('lang_audit_history','Audit history');
    const payment=t('lang_pc_payment_correction_history','Payment correction history');
    const before=t('lang_pc_recorded_as','Recorded as');
    const after=t('lang_pc_corrected_payment','Corrected payment');
    const was=t('lang_retail_was','Originally paid');
    const now=t('lang_retail_now','Revised total');
    const count=new Intl.NumberFormat(locale);
    const options={year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'};
    let date;
    try{date=new Intl.DateTimeFormat(locale,{...options,timeZone:audit.timeZone});}
    catch{date=new Intl.DateTimeFormat(locale,{...options,timeZone:'UTC'});}
    const list=document.createElement('ol');
    for(const entry of audit.entries){
        const row=document.createElement('li');
        const header=document.createElement('div');
        const moment=text('time',entry.at?date.format(new Date(entry.at)):'—');
        if(entry.at)moment.dateTime=entry.at;
        header.append(moment,text('bdi',entry.actor));
        const breakdown=document.createElement('dl');
        for(const [key,label] of [['before',entry.kind==='bill'?was:before],['after',entry.kind==='bill'?now:after]]){
            const value=document.createElement('dd');
            for(const tender of entry[key]||[]){
                const line=document.createElement('div');
                if(tender.method)line.append(text('bdi',labels.method(tender.method)),' ');
                line.append(text('bdi',receiptAmount(locale,audit,tender.amount)));
                value.append(line);
            }
            if(!value.childElementCount)value.textContent='—';
            breakdown.append(text('dt',label),value);
        }
        row.append(header,text('bdi',entry.kind==='payment'?labels.reason(entry.reason):entry.reason),breakdown);
        list.append(row);
    }
    const summary=(audit.entries.every(entry=>entry.kind==='payment')?payment:title)+
        ' · '+count.format(audit.entries.length);
    return {list,summary};
}

// This disclosure is outside the printable frame and message payload.
export function mountReceiptAudit(preview,{locale,t}){
    const panel=document.createElement('details');
    panel.id='receipt-audit';
    panel.hidden=true;
    preview.before(panel);
    return function render(audit){
        panel.hidden=true;
        panel.open=false;
        panel.replaceChildren();
        if(!audit?.entries?.length)return;
        const {list,summary}=auditContent(audit,locale,t);
        const title=document.createElement('summary');
        title.textContent=summary;
        panel.append(title,list);
        if(!audit.currencyCode && !audit.currencySymbol){
            const hint=document.createElement('small');
            hint.textContent=t('lang_receipt_unspecified_currency','* No currency was recorded for this amount.');
            panel.append(hint);
        }
        panel.hidden=false;
    };
}

// Read the audit separately from tender, even after a correction on this till.
// Collapsing the parent invalidates the request and drops the previous content.
export function paymentHistory({locale,t,live,denied,active,read,current}){
    const panel=document.createElement('details'),label=document.createElement('summary');
    const body=document.createElement('div');
    const title=t('lang_pc_payment_correction_history','Payment correction history');
    panel.className='payment-history';
    panel.append(label,body);
    label.textContent=title;
    let generation=0;
    panel.ontoggle=async()=>{
        const token=++generation;
        const visible=()=>token===generation && live() && panel.open && panel.isConnected;
        label.textContent=title;
        body.replaceChildren();
        if(!visible())return;
        body.textContent=t('lang_loading','Loading…');
        try{
            const {audit,payments}=await read('audit');
            if(!visible())return;
            if(!audit?.entries?.length || JSON.stringify(payments)!==JSON.stringify(current)){
                body.textContent=t('lang_retail_reopen','Reopen the receipt and check the bill and cash before trying again.');
                return;
            }
            const {list,summary}=auditContent(audit,locale,t);
            label.textContent=summary;
            body.replaceChildren(list);
        }catch(error){
            if(active() && denied(error))return;
            if(!visible())return;
            body.textContent=t('lang_unavailable','Unavailable');
            if(error?.uncertain){
                const retry=document.createElement('button');
                retry.type='button';
                retry.textContent=t('lang_retry','Retry');
                retry.onclick=()=>{if(visible()){label.focus();panel.ontoggle();}};
                body.append(retry);
            }
        }
        if(visible() && document.activeElement===label){
            const first=body.querySelector('li')||body;
            const row=panel.closest('.receipt-lines')?.parentElement;
            const list=row?.parentElement;
            // Keep the bill number visible if it fits with the first change.
            const fits=row && list.scrollHeight>list.clientHeight &&
                first.getBoundingClientRect().bottom-row.getBoundingClientRect().top<=list.clientHeight-6;
            if(fits)row.firstElementChild.scrollIntoView({block:'nearest'});
            first.scrollIntoView({block:'nearest'});
        }
    };
    return panel;
}
