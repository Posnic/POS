import { readQuantity } from './quantity.mjs';

export function mountCorrection(root,receipt,{on,t,locale,money,correctBill,requestApproval,changed,onBusy}){
    const trigger=document.createElement('button');
    trigger.type='button';
    trigger.id='correct-bill';
    trigger.hidden=true;
    trigger.setAttribute('aria-haspopup','dialog');
    trigger.textContent=t('lang_retail_correct','Correct quantities');
    receipt.querySelector('section').before(trigger);
    const dialog=document.createElement('dialog');
    dialog.id='bill-correction';
    dialog.setAttribute('aria-labelledby','correction-heading');
    dialog.innerHTML=`<form>
        <h2 id="correction-heading"></h2><bdi dir="ltr"></bdi>
        <div class="correction-lines"></div>
        <div class="correction-discounts" dir="auto" hidden></div>
        <dl><dt></dt><dd></dd><dt></dt><dd></dd><dt></dt><dd></dd></dl>
        <p dir="auto"></p><div role="alert" dir="auto"></div>
        <footer><button type="button"></button><button type="submit" class="primary"></button>
        <button type="button" class="primary" hidden></button></footer></form>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const form=get('form'),lines=get('.correction-lines'),error=get('[role=alert]');
    const [cancel,review,confirm]=form.querySelectorAll('button');
    const [original,revised,difference]=form.querySelectorAll('dd');
    const [was,now,action]=form.querySelectorAll('dt');
    const discounts=get('.correction-discounts');
    const percent=new Intl.NumberFormat(locale,{style:'percent',maximumFractionDigits:3});
    const confirmText=t('lang_retail_confirm','Confirm correction');
    const qty=new Intl.NumberFormat(locale,{useGrouping:false,maximumFractionDigits:3});
    get('h2').textContent=trigger.textContent;
    was.textContent=t('lang_retail_was','Originally paid');
    now.textContent=t('lang_retail_now','Revised total');
    const back=t('lang_cancel','Cancel'),check=t('lang_retail_review','Review change');
    const reopen=t('lang_retail_reopen','Reopen the receipt and check the bill and cash before trying again.');
    const wait=t('lang_loading_3','Loading…');
    let sale,info,quote,busy=false,refresh=false;
    function reset(){
        quote=null;
        discounts.textContent='';
        discounts.hidden=true;
        error.textContent='';
        review.hidden=false;
        review.textContent=check;
        confirm.hidden=true;
        action.textContent=difference.textContent='';
        revised.textContent='—';
        get('p').textContent=t('lang_retail_preview','Review the new total before exchanging cash.');
        for(const item of lines.querySelectorAll('small'))item.textContent='';
    }
    on(trigger,'click',()=>{
        if(!info || busy)return;
        refresh=false;
        cancel.textContent=back;
        get('bdi').textContent='#'+sale.sale_number;
        original.textContent=money(info.total);
        lines.replaceChildren();
        for(const line of info.lines){
            const label=document.createElement('label');
            label.innerHTML='<span><bdi dir="auto"></bdi><br><bdi></bdi></span><input autocomplete="off"><small></small>';
            const input=label.querySelector('input');
            input.setAttribute('aria-label',line.name+' · '+t('lang_retail_new_qty','New quantity')+' '+(line.unit||''));
            input.inputMode=line.whole?'numeric':'decimal';
            input.value=qty.format(line.quantity);
            label.querySelector('bdi').textContent=line.name;
            label.querySelector('bdi:last-child').textContent=t('lang_retail_before','Before')+' · '+qty.format(line.quantity)+' '+(line.unit||'');
            if(line.fixed || line.percent){
                const note=document.createElement('bdi');
                note.textContent=t('lang_line_discount','Line discount')+' · '+(line.fixed?
                    money(line.fixed)+' / '+(line.unit||t('lang_retail_unit','unit')):percent.format(line.percent/100));
                label.querySelector('span').append(document.createElement('br'),note);
            }
            lines.append(label);
        }
        reset();
        dialog.showModal();
        get('input').focus();
        get('input').select();
    });
    on(form,'input',event=>{
        event.target.removeAttribute('aria-invalid');
        reset();
    });
    on(dialog,'cancel',event=>{if(busy)event.preventDefault();});
    on(cancel,'click',()=>dialog.close());
    on(dialog,'close',()=>{
        lines.replaceChildren();
        quote=null;
        if(refresh)changed(sale,refresh);
    });
    function showDecision(){
        const pending=quote.discountPolicy?.needsApproval && !quote.approval;
        const delta=quote.total-info.total;
        action.textContent=pending?t('lang_retail_difference','Cash difference reviewed'):
            delta>0?t('lang_retail_take','Collect cash'):delta<0?t('lang_retail_return','Give back cash'):
                t('lang_retail_equal','No cash change');
        difference.textContent=money(Math.abs(delta));
        get('p').textContent=pending?t('lang_retail_permission','Get manager approval before exchanging cash.'):
            t('lang_retail_confirm_hint','Update the original bill and drawer only after checking the cash. No refund is sent automatically.');
        confirm.textContent=pending?t('lang_retail_request','Request manager approval'):confirmText;
    }
    async function submit(save){
        if(busy || refresh || save!==!!quote)return;
        const fields=[...lines.querySelectorAll('input')],quantities=[];
        for(const [i,field] of fields.entries()){
            try{quantities.push(readQuantity(field.value,locale,info.lines[i],Infinity));}
            catch{
                error.textContent=info.lines[i].whole?t('lang_retail_whole','Enter a positive whole quantity up to 100,000.'):
                    t('lang_retail_quantity','Enter a positive quantity up to 100,000 with at most three decimal places.');
                field.setAttribute('aria-invalid','true');
                field.focus();
                return;
            }
        }
        if(quantities.every((q,i)=>q===info.lines[i].quantity)){
            error.textContent=t('lang_retail_unchanged','Change a quantity first.');
            fields[0].focus();
            return;
        }
        if(save && quote.discountPolicy?.needsApproval && !quote.approval){
            const current=quote;
            // Keep the prefix and Latin bill number together in RTL summaries.
            const summary=['\u2066#'+sale.sale_number+'\u2069',discounts.textContent,was.textContent+' '+original.textContent,
                now.textContent+' '+revised.textContent].join(' · ');
            requestApproval(summary,token=>{
                if(!dialog.open || current!==quote || !token)return;
                quote.approval=token;
                showDecision();
                confirm.focus();
            });
            return;
        }
        busy=true;
        onBusy();
        error.textContent='';
        for(const el of fields)el.readOnly=true;
        review.disabled=confirm.disabled=cancel.disabled=true;
        (save?confirm:review).textContent=wait;
        try{
            const result=await correctBill(save,{id:sale._id,revision:info.revision,quantities,
                ...(save?{pricing:quote.pricing,total:quote.total,approval_token:quote.approval}:{})});
            if(save){
                if(!result?.saved)throw Error();
                refresh=result;
                dialog.close();
                return;
            }
            if(!result?.pricing || !(result.total>0) || result.amounts?.length!==fields.length)throw Error();
            quote=result;
            revised.textContent=money(result.total);
            if(result.discounts){
                const parts=[];
                if(result.discounts.lines)parts.push(t('lang_line_discount','Line discount')+' · '+money(result.discounts.lines));
                if(info.order)parts.push(t('lang_retail_order','Order discount')+
                    (info.order.type==='percent'?' '+percent.format(info.order.value/100):'')+' · '+money(result.discounts.order));
                const policy=result.discountPolicy;
                if(policy?.needsApproval && policy.cap){
                    parts.push(t('lang_retail_effective','Discount for approval')+' '+percent.format(policy.percent/100));
                    parts.push(t('lang_retail_cap','Your limit')+' '+percent.format(policy.cap/100));
                }
                discounts.textContent=parts.join('  /  ');
                discounts.hidden=false;
            }
            fields.forEach((field,i)=>{field.nextElementSibling.textContent=money(result.amounts[i]);});
            showDecision();
            review.hidden=true;
            confirm.hidden=false;
        }catch(err){
            const code=err.response?.code;
            const unknown=save && (!err.status || err.status>=500);
            if(unknown){
                // Keep the proposed amount visible without instructing another cash exchange.
                action.textContent=t('lang_retail_difference','Cash difference reviewed');
                confirm.hidden=true;
            }else reset();
            if(code==='retail_discount_approval')error.textContent=t('lang_retail_reapprove','Approval required. Review the correction and request approval again.');
            else if(code==='retail_stock_shortage')error.textContent=t('lang_retail_short','Not enough stock. Reduce the quantity and check any cash received.');
            else if(!save && !err.status)error.textContent=t('lang_retail_retry','Unable to review. Check your connection and try again.');
            else{
                refresh={};
                review.hidden=true;
                cancel.textContent=t('lang_close','Close');
                get('p').textContent='';
                error.textContent=unknown?
                    t('lang_retail_unknown','Save unconfirmed. Check the receipt and drawer before exchanging any more cash.'):reopen;
            }
        }finally{
            busy=false;
            onBusy();
            for(const el of fields)el.readOnly=!!refresh;
            review.disabled=confirm.disabled=cancel.disabled=false;
            if(dialog.open)(refresh?cancel:quote?confirm:fields[0]).focus();
        }
    }
    on(form,'submit',event=>{event.preventDefault();submit(false);});
    on(confirm,'keydown',event=>{
        if(event.repeat && (event.key==='Enter'||event.key===' '))event.preventDefault();
    });
    on(confirm,'click',()=>submit(true));
    return {get pending(){return busy;},offer(selected,details){
        sale=selected;
        info=details;
        trigger.hidden=!info;
    }};
}
