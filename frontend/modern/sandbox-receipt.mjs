import { mountPaymentCorrection } from './payment-correction.mjs';
import { tenderLabel } from './tender.mjs';
// Keep previews ephemeral. Printing never resubmits an order or opens a drawer.
export function savedPreview({root,search,saved,basket,total,tax,chargeTax=0,shop,status,mobileStatus,readPayment,refreshed,customer,open,t,money,locale,reviewCorrection,saveCorrection}){
    const unavailable=t('lang_print_unavailable','Print unavailable');
    let busy=false;
    async function show(){
        if(busy || !root.isConnected || root.querySelector('dialog[open]'))return;
        busy=true;
        const query=search.value;
        const active=document.activeElement;
        let current;
        try{current=await readPayment();}catch{current=null;}
        finally{busy=false;}
        if(!root.isConnected || !status.contains(trigger) || root.querySelector('dialog[open]') ||
            search.value!==query || document.activeElement!==active)return;
        const dialog=document.createElement('dialog');
        dialog.className='sandbox-receipt';
        dialog.setAttribute('aria-labelledby','sandbox-slip');
        const append=(parent,tag,text)=>{
            const node=document.createElement(tag);
            node.textContent=text;
            parent.append(node);
            return node;
        };
        const heading=append(dialog,'div','');
        heading.className='receipt-heading';
        const title=append(heading,'h2','');
        title.id='sandbox-slip';
        append(title,'bdi',shop||'Posnic');
        append(title,'span',' · '+t('lang_preview','Preview'));
        const bill=append(heading,'p','');
        append(bill,'span',t('lang_sale_saved',t('lang_modern_recorded','Sale recorded'))+' · ');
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
            const count=append(term,'bdi',item.qty+' × '+(item.each?item.each+' · ':''));
            term.prepend(count);
            if(item.details)append(term,'small',item.details).dir='auto';
        }
        const details=append(body,'dl','');
        for(const [label,value] of basket.facts)row(details,label,value);
        row(details,t('lang_sale_total','Sale total'),basket.total,true);
        // Charge tax already has its own row. Item tax is part of the item
        // amounts, so keep it below the total as information, never a fee.
        const itemTax=tax-chargeTax;
        if(itemTax>0 && money(itemTax)!==money(0)){
            const label=t('lang_invoice_tax_included','Tax included');
            row(details,chargeTax?t('lang_items','Items')+' · '+label:label,money(itemTax));
        }
        const paid=append(body,'dl','');
        const notice=append(dialog,'p','');
        notice.setAttribute('role','status');
        let editor;
        function render(){
            paid.replaceChildren();
            body.hidden=!current;
            if(current?.corrected)refreshed(current);
            notice.hidden=!!current;
            notice.textContent=current?'':unavailable+' · '+t('lang_desktop_retry','Try again');
            if(!current)return;
            if(!current.payments.length && total===0){
                row(paid,t('lang_modern_no_payment_due','No payment due'),money(0));
            }
            for(const {method,amount} of current.payments)row(paid,tenderLabel(t,method),amount);
            if(current.balanceDue>0){
                if(!current.payments.length)row(paid,t('lang_paid','Paid'),money(0));
                row(paid,t('lang_balance_due_2','Balance due'),current.balanceDue,true);
            }
            if(current.change>0){
                row(paid,t('lang_cash_received','Cash received'),current.received);
                row(paid,t('lang_captain_change_to_return','Change to return'),current.change,true);
            }
        }
        render();
        const footer=append(dialog,'footer','');
        const close=append(footer,'button',t('lang_close','Close'));
        const print=append(footer,'button',t('lang_print','Print'));
        print.className='primary';
        close.onclick=()=>dialog.close();
        const printLabel=print.textContent;
        const retry=t('lang_desktop_retry','Try again');
        if(!current)print.textContent=retry;
        const updateEditor=()=>{
            if(!editor && current?.canCorrect){
                editor=mountPaymentCorrection(root,dialog,{
                    on:(el,event,handler)=>el.addEventListener(event,handler),t,locale,
                    save:saveCorrection,
                    onBusy(){
                        print.disabled=editor.pending;
                        editor.trigger.setAttribute('aria-busy',String(editor.pending));
                    },
                    async prepare(id){
                        try{return await reviewCorrection(id);}
                        catch{
                            notice.hidden=false;
                            notice.textContent=t('lang_retail_reopen','Reopen the receipt and check the bill and cash before trying again.');
                            return null;
                        }
                    },
                    changed:()=>refresh(false)
                });
                footer.prepend(editor.trigger);
            }
            editor?.offer(saved,current?.canCorrect?{}:null);
        };
        updateEditor();
        // Browser menu printing cannot wait for an asynchronous receipt check.
        // Only the verified command may expose the sale to print media.
        dialog.dataset.printHint=t('lang_preview','Preview')+' → '+t('lang_print_receipt','Print receipt');
        dialog.addEventListener('keydown',event=>{
            if(event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
                !(event.ctrlKey || event.metaKey) || event.key.toLowerCase()!=='p')return;
            event.preventDefault();
            if(!event.repeat)print.click();
        });
        // Confirm hands focus to Print. Require a fresh press before
        // printing so a held Enter cannot spill into the next dialog.
        print.addEventListener('keydown',event=>{
            if(event.key==='Enter' && event.repeat)event.preventDefault();
        });
        print.onclick=()=>refresh(true);
        async function refresh(printRequested){
            if(print.disabled)return;
            print.disabled=true;
            if(editor)editor.trigger.disabled=true;
            try{
                let next;
                try{next=await readPayment();}catch{next=null;}
                if(!dialog.open || !root.isConnected)return;
                if(printRequested && next && JSON.stringify(current)===JSON.stringify(next)){
                    dialog.setAttribute('data-verified-print','');
                    try{await window.print();}
                    catch{
                        notice.hidden=false;
                        notice.textContent=unavailable+' · '+retry;
                    }finally{dialog.removeAttribute('data-verified-print');}
                    return;
                }
                current=next;
                render();
                updateEditor();
                print.textContent=current?printLabel:retry;
                if(current){
                    notice.hidden=false;
                    notice.textContent=t('lang_retail_updated','Bill updated')+' · '+t('lang_retail_check','Check this bill');
                    paid.scrollIntoView({block:'nearest'});
                }
            }finally{
                print.disabled=false;
                if(editor)editor.trigger.disabled=false;
                if(dialog.open && (!printRequested || document.activeElement===document.body))print.focus();
            }
        }
        dialog.onclose=()=>{editor?.dispose();dialog.remove();search.focus();};
        root.append(dialog);
        dialog.showModal();
        print.focus();
    }
    let trigger;
    for(const target of [status,mobileStatus]){
        const button=document.createElement('button');
        button.type='button';
        button.className='sandbox-preview';
        button.setAttribute('aria-haspopup','dialog');
        button.textContent=t('lang_preview','Preview');
        if(target===status)trigger=button;
        button.onclick=show;
        target.append(button);
    }
    if(open)show();
}
