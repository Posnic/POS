import { tenderLabel } from './tender.mjs';
// Keep previews ephemeral. Printing never resubmits an order or opens a drawer.
export function savedPreview({root,search,saved,basket,tax,chargeTax=0,shop,status,mobileStatus,total,allocation,change,customer,open,t,money}){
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
        const title=append(dialog,'h2','');
        title.id='sandbox-slip';
        append(title,'bdi',shop||'Posnic');
        title.append(' · '+t('lang_preview','Preview'));
        const bill=append(dialog,'p',t('lang_sale_saved','Sale saved')+' · ');
        append(bill,'bdi','#'+saved.sale_number).dir='ltr';
        const body=append(dialog,'section','');
        body.tabIndex=0;
        body.setAttribute('aria-labelledby','sandbox-slip');
        if(customer)append(body,'bdi',customer);
        function row(group,label,value,highlight=false){
            const pair=append(group,'div','');
            if(highlight)pair.className='receipt-total';
            const term=append(pair,'dt','');
            append(term,'bdi',label);
            append(append(pair,'dd',''),'bdi',typeof value==='string'?value:money(value));
            return term;
        }
        const list=append(body,'dl','');
        for(const item of basket.lines){
            const term=row(list,item.name,item.amount);
            const count=append(term,'bdi',item.qty+' × ');
            term.prepend(count);
            if(item.details)append(term,'small',item.details).dir='auto';
        }
        const details=append(body,'dl','');
        for(const [label,value] of basket.facts)row(details,label,value);
        // The basket already lists the tax on each charge by name.
        const taxLabel=t('lang_tax','Tax');
        if(!chargeTax)row(details,taxLabel,money(tax));
        else if(tax>chargeTax && money(tax-chargeTax)!==money(0))
            row(details,t('lang_items','Items')+' · '+taxLabel,money(tax-chargeTax));
        row(details,t('lang_sale_total','Sale total'),basket.total,true);
        const paid=append(body,'dl','');
        const payments=allocation||{Cash:total};
        for(const [name,value] of Object.entries(payments))row(paid,tenderLabel(t,name),value);
        if(change>0 && payments.Cash>0){
            row(paid,t('lang_cash_received','Cash received'),payments.Cash+change);
            row(paid,t('lang_captain_change_to_return','Change to return'),change,true);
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
        button.setAttribute('aria-haspopup','dialog');
        button.textContent=t('lang_preview','Preview');
        button.onclick=show;
        target.append(button);
    }
    if(open)show();
}
