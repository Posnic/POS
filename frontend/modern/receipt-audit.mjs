import { receiptAmount } from './receipt-picker.mjs';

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
    const methods={
        Cash:t('lang_cash','Cash'),
        Card:t('lang_card','Card'),
        UPI:t('lang_upi','UPI'),
        Wallet:t('lang_wallet','Wallet :').replace(/\s*[:：]\s*$/u,'')
    };
    return {
        method:value=>Object.hasOwn(methods,value)?methods[value]:value,
        reason:value=>Object.hasOwn(labels,value)?labels[value]:value
    };
}

// This disclosure is outside the printable frame and message payload.
export function mountReceiptAudit(preview,{locale,t}){
    const labels=correctionLabels(t);
    const panel=document.createElement('details');
    panel.id='receipt-audit';
    panel.hidden=true;
    preview.before(panel);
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
    return function render(audit){
        panel.hidden=true;
        panel.open=false;
        panel.replaceChildren();
        if(!audit?.entries?.length)return;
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
        const summary=text('summary',(audit.entries.every(entry=>entry.kind==='payment')?payment:title)+
            ' · '+count.format(audit.entries.length));
        panel.append(summary,list);
        if(!audit.currencyCode && !audit.currencySymbol)
            panel.append(text('small',t('lang_receipt_unspecified_currency','* No currency was recorded for this amount.')));
        panel.hidden=false;
    };
}
