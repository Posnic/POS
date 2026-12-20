import { receiptAmount } from './receipt-picker.mjs';

// This disclosure is outside the printable frame and message payload.
export function mountReceiptAudit(preview,{locale,t}){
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
                    if(tender.method)line.append(text('bdi',tender.method),' ');
                    line.append(text('bdi',receiptAmount(locale,audit,tender.amount)));
                    value.append(line);
                }
                if(!value.childElementCount)value.textContent='—';
                breakdown.append(text('dt',label),value);
            }
            row.append(header,text('bdi',entry.reason),breakdown);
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
