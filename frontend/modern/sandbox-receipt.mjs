import { tenderLabel } from './tender.mjs';
// Keep previews ephemeral. Printing never resubmits an order or opens a drawer.
export function savedPreview({root,search,saved,priced,status,mobileStatus,total,allocation,change,customer,open,t,money}){
    function show(){
        if(!root.isConnected || root.querySelector('dialog[open]'))return;
        const dialog=document.createElement('dialog');
        dialog.className='sandbox-receipt';
        dialog.setAttribute('aria-labelledby','sandbox-slip');
        const append=(parent,tag,text)=>{
            const node=document.createElement(tag);
            node.textContent=text;
            parent.append(node);
            return node;
        };
        append(dialog,'h2','Posnic · '+t('lang_preview','Preview')).id='sandbox-slip';
        append(dialog,'p','Sandbox · '+t('lang_sale_saved','Sale saved')+' · #'+saved.sale_number);
        if(customer)append(dialog,'bdi',customer);
        const list=append(dialog,'dl','');
        for(const item of priced.items){
            append(list,'dt',item.quantity+' × '+item.name);
            append(list,'dd',money(item.total));
        }
        const details=append(dialog,'dl','');
        function row(label,value){
            append(details,'dt',label);
            append(details,'dd',money(value));
        }
        if(priced.header.salesExtraDiscount)row(t('lang_modern_order_discount','Order discount'),-priced.header.salesExtraDiscount);
        row(t('lang_tax','Tax'),priced.tax);
        row(t('lang_sale_total','Sale total'),total);
        const paid=append(dialog,'dl','');
        const payments=allocation||{Cash:total};
        for(const [name,value] of Object.entries(payments)){
            append(paid,'dt',tenderLabel(t,name));
            append(paid,'dd',money(value));
        }
        if(change>0 && payments.Cash>0){
            append(paid,'dt',t('lang_modern_cash_received','Cash received'));
            append(paid,'dd',money(payments.Cash+change));
            append(paid,'dt',t('lang_captain_change_to_return','Change to return'));
            append(paid,'dd',money(change));
        }
        const footer=append(dialog,'footer','');
        const close=append(footer,'button',t('lang_close','Close'));
        const print=append(footer,'button',t('lang_print','Print'));
        print.className='primary';
        close.onclick=()=>dialog.close();
        print.onclick=()=>{
            print.disabled=true;
            try{window.print();}finally{print.disabled=false;}
        };
        dialog.onclose=()=>{dialog.remove();search.focus();};
        root.append(dialog);
        dialog.showModal();
        print.focus();
    }
    for(const target of [status,mobileStatus]){
        const button=document.createElement('button');
        button.type='button';
        button.className='sandbox-preview';
        button.textContent=t('lang_preview','Preview');
        button.onclick=show;
        target.append(button);
    }
    if(open)show();
}
