// Adapt the authorized counter snapshot. Never infer customer details or
// recalculate prices from the current catalogue.
export function counterSheet({result:q,client,t,quotation,sheet,caption,created,deadline}){
    const opts={
        title:quotation?t('lang_quotation','Quotation'):t('lang_invoice','Invoice'),
        number:q.number,
        stamp:t('lang_preview','Preview'),
        paperSize:sheet,
        headLines:[caption,created,q.due||q.valid?
            (quotation?t('lang_valid_until','Valid until'):t('lang_due_date','Due date'))+' · '+deadline:''],
        afterTotal:[]
    };
    if(Number.isFinite(q.paid))opts.afterTotal.push({label:t('lang_paid','Paid'),value:q.paid});
    if(Number.isFinite(q.balance))opts.afterTotal.push({label:t('lang_balance_due_2','Balance due'),value:q.balance,bold:true});
    const data={
        customer_name:q.buyer||t('lang_walk_in_customer','Walk-in customer'),
        currencyCode:q.currencyCode,
        currencyDigits:q.currencyDigits,
        currencySymbol:q.currencySymbol,
        items:q.items.map((item,index)=>({
            item_id:String(index),item_name:item.name,qty:item.qty,unit_price:item.price,
            line_total:item.total,discount:{type:'amount',value:item.discount},
            description:item.tax?(item.taxType==='exclusive'?t('lang_invoice_tax_added','Tax added'):
                t('lang_invoice_tax_included','Tax included')):undefined
        })),
        counter_units:q.items.map((item,index)=>({item_id:String(index),unit:item.unit})),
        subtotal:q.subtotal,discount:{computed:q.discount},tax_total:q.tax,total:q.total,
        charges:q.charges.map(c=>({name:c.rounding?t('lang_rounding','Rounding'):c.name,
            sign:c.amount<0?-1:1,computed:Math.abs(c.amount)}))
    };
    // The counter has aggregate tax only. Use the sheet's aggregate row
    // without inventing a rate, markup, or regional tax breakdown.
    const doc=globalThis.PosnicDocumentSheet(window.jspdf.jsPDF,data,{name:client.shop},null,opts,{
        t,markupNote:()=>'',taxBreakup:()=>[],currencySign:''
    });
    return {doc,opts};
}
