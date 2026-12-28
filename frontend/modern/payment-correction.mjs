import { correctionLabels } from './receipt-audit.mjs';
import { tenderAmounts } from './tender.mjs';
import { receiptAmount } from './receipt-picker.mjs';

export function mountPaymentCorrection(root,receipt,{on,t,locale,save,onBusy,changed,prepare,launcher}){
    const trigger=launcher || document.createElement('button');
    if(!launcher)trigger.id='correct-payment';
    trigger.type='button';
    trigger.hidden=true;
    trigger.setAttribute('aria-haspopup','dialog');
    const title=t('lang_pc_correct_payment_method','Correct payment method');
    trigger.textContent=title;
    if(!launcher)receipt.querySelector('section').before(trigger);
    const dialog=document.createElement('dialog');
    dialog.id='payment-review';
    dialog.setAttribute('aria-labelledby','payment-review-heading');
    dialog.innerHTML=`<form>
        <h2 id="payment-review-heading"></h2><bdi dir="ltr"></bdi>
        <p dir="auto"></p>
        <div class="pc-original"></div>
        <div class="pc-edit">
            <div class="pc-rows"></div><div role="status"></div>
            <label><span></span><select></select></label>
            <label hidden><span></span><input maxlength="300" autocomplete="off"></label>
        </div>
        <div class="pc-decision" hidden></div>
        <div role="alert" dir="auto"></div>
        <footer><button type="button"></button><button type="submit" class="primary"></button>
            <button type="button" class="primary" hidden></button></footer>
    </form>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const [back,review,confirm]=dialog.querySelectorAll('footer button');
    const rows=get('.pc-rows'),edit=get('.pc-edit'),decision=get('.pc-decision');
    const reason=get('select'),other=get('label input'),error=get('[role=alert]');
    const labels=correctionLabels(t);
    const choose=t('lang_pc_reason_for_correction','Reason for correction');
    const cancel=t('lang_pc_cancel','Cancel'),apply=t('lang_pc_save_correction','Save correction');
    const check=t('lang_retail_reopen','Reopen the receipt and check the bill and cash before trying again.');
    get('h2').textContent=trigger.textContent;
    get('p').textContent=t('lang_pc_correct_the_record_only_no_money_is_collected_or_refunded_',
        'Correct the record only. No money is collected or refunded.');
    get('label span').textContent=choose;
    get('label[hidden] span').textContent=t('lang_pc_other_reason','Other reason');
    review.textContent=t('lang_pc_review_correction','Review correction');
    let sale,info,amounts,scale,busy=false,request,outcome;
    const money=value=>receiptAmount(locale,info.money,value);
    const minor=value=>Math.round(value*scale);
    function breakdown(box,title,payments){
        const heading=document.createElement('strong');
        heading.textContent=title;
        box.replaceChildren(heading);
        for(const row of payments){
            const line=document.createElement('div');
            for(const value of [labels.method(row.method),money(row.amount)]){
                const field=document.createElement('bdi');
                field.textContent=value;
                line.append(field);
            }
            box.append(line);
        }
    }
    function values(){
        let remaining=minor(info.total);
        const payments=[];
        for(const input of rows.querySelectorAll('input')){
            const value=input.value.trim()?amounts.parse(input.value):0;
            if(value===null)return {invalid:input};
            if(value)payments.push({method:input.name,amount:value/scale});
            remaining-=value;
        }
        return {remaining,payments};
    }
    function update(){
        const {remaining,invalid}=values();
        get('[role=status]').textContent=invalid?t('lang_pc_enter_valid_payment_amounts_','Enter valid payment amounts.'):
            t('lang_pc_left_to_allocate','Left to allocate')+' · '+money(remaining/scale);
    }
    function clearErrors(){
        for(const field of edit.querySelectorAll('[aria-invalid]'))field.removeAttribute('aria-invalid');
        error.textContent='';
    }
    function editing(){
        request=outcome=null;
        clearErrors();
        confirm.hidden=decision.hidden=true;
        review.hidden=edit.hidden=false;
        back.textContent=cancel;
        confirm.textContent=apply;
        update();
    }
    async function start(){
        if(!info||busy||dialog.open)return;
        if(prepare){
            busy=true;
            onBusy();
            try{
                const review=await prepare(sale._id);
                if(!receipt.open || !review)return;
                info=review;
            }finally{
                busy=false;
                onBusy();
            }
        }
        scale=10**info.money.currencyDigits;
        amounts=tenderAmounts(locale,info.money.currencyDigits);
        get('form>bdi').textContent='#'+sale.sale_number;
        breakdown(get('.pc-original'),t('lang_pc_already_collected','Already collected')+' · '+money(info.total),info.payments);
        rows.replaceChildren();
        if(info.resume){
            editing();
            request={resume:info.resume};
            dialog.showModal();
            decisionView(info.after,info.reason);
            return;
        }
        for(const method of info.methods){
            const line=document.createElement('label'),name=document.createElement('bdi');
            const input=document.createElement('input');
            input.name=method;
            name.textContent=labels.method(method);
            input.inputMode=scale===1?'numeric':'decimal';
            input.autocomplete='off';
            const saved=info.payments.find(row=>row.method.toLowerCase()===method.toLowerCase());
            input.value=saved?amounts.format(saved.amount):'';
            input.placeholder=amounts.format(0);
            line.append(name,input);
            const group=document.createElement('div');
            group.append(line);
            if(info.methods.length>1){
                const full=document.createElement('button');
                full.type='button';
                full.textContent=new Intl.NumberFormat(locale,{style:'percent'}).format(1);
                full.setAttribute('aria-label',name.textContent+' · '+full.textContent+' · '+money(info.total));
                full.onclick=()=>{
                    for(const field of rows.querySelectorAll('input'))field.value=field===input?amounts.format(info.total):'';
                    clearErrors();
                    update();
                    reason.focus();
                };
                group.append(full);
            }
            rows.append(group);
        }
        reason.replaceChildren(new Option('—',''));
        for(const value of info.reasons)reason.add(new Option(labels.reason(value),value));
        reason.add(new Option(t('lang_pc_other_reason','Other reason'),'other'));
        other.value='';
        other.parentElement.hidden=true;
        editing();
        dialog.showModal();
        const first=rows.querySelector('input');
        first.focus();
        first.select();
    }
    if(!launcher)on(trigger,'click',start);
    on(reason,'change',()=>{other.parentElement.hidden=reason.value!=='other';});
    on(edit,'input',()=>{
        clearErrors();
        update();
    });
    function reject(field,message){
        error.textContent=message;
        field.setAttribute('aria-invalid','true');
        field.focus();
    }
    on(get('form'),'submit',event=>{
        event.preventDefault();
        if(busy||request||!info)return;
        const {invalid,payments,remaining}=values();
        if(invalid)return reject(invalid,t('lang_pc_enter_valid_payment_amounts_','Enter valid payment amounts.'));
        const first=rows.querySelector('input');
        if(remaining)return reject(first,t('lang_pc_amounts_must_equal_the_payment_already_collected_',
            'Amounts must equal the payment already collected.'));
        if(payments.length===info.payments.length && payments.every(row=>info.payments.some(original=>
            row.method.toLowerCase()===original.method.toLowerCase() && minor(row.amount)===minor(original.amount))))
            return reject(first,t('lang_pc_choose_a_different_payment_method_or_split_','Choose a different payment method or split.'));
        const note=reason.value==='other'?other.value.trim():reason.value;
        if(note.length<3)return reject(reason.value==='other'?other:reason,
            t('lang_pc_choose_a_reason_for_the_correction_','Choose a reason for the correction.'));
        error.textContent='';
        request={requestId:crypto.randomUUID(),revision:info.revision,payments,reason:note};
        decisionView(payments,note);
    });
    function decisionView(payments,note){
        breakdown(decision,t('lang_pc_corrected_payment','Corrected payment'),payments);
        const why=document.createElement('bdi');
        why.textContent=choose+' · '+labels.reason(note);
        decision.append(why);
        review.hidden=edit.hidden=true;
        decision.hidden=confirm.hidden=false;
        back.textContent=info.resume?cancel:t('lang_pc_back','Back');
        if(info.resume)confirm.textContent=t('lang_finish','Finish');
        confirm.focus();
    }
    on(back,'click',()=>{
        if(busy)return;
        if(!request||outcome||info.resume)return dialog.close();
        editing();
        review.focus();
    });
    on(confirm,'keydown',event=>{
        if(event.repeat && (event.key==='Enter'||event.key===' '))event.preventDefault();
    });
    on(confirm,'click',async()=>{
        if(!request||busy||confirm.hidden)return;
        busy=true;
        onBusy();
        confirm.disabled=back.disabled=true;
        confirm.textContent=t('lang_loading_3','Loading…');
        error.textContent='';
        try{
            const result=await save(sale._id,request);
            if(!result?.saved)throw Error();
            outcome=result;
            dialog.close();
        }catch(err){
            outcome={};
            back.textContent=t('lang_pc_close','Close');
            if(err.uncertain){
                error.textContent=t('lang_pc_connection_lost_retry_the_same_correction_','Connection lost. Retry the same correction.');
                confirm.textContent=t('lang_retry','Retry');
            }else{
                confirm.hidden=true;
                error.textContent=check;
            }
        }finally{
            busy=false;
            onBusy();
            confirm.disabled=back.disabled=false;
            if(dialog.open)(confirm.hidden?back:confirm).focus();
        }
    });
    on(dialog,'cancel',event=>{if(busy)event.preventDefault();});
    on(dialog,'close',()=>{
        rows.replaceChildren();
        decision.replaceChildren();
        get('.pc-original').replaceChildren();
        other.value='';
        request=null;
        if(launcher)dialog.remove();
        if(outcome)changed(sale,outcome);
        else if(receipt.open)trigger.focus();
    });
    return {trigger,start,dispose(){dialog.remove();},get pending(){return busy;},offer(selected,details){
        sale=selected;
        info=details;
        get('h2').textContent=trigger.textContent=info?.resume?review.textContent:title;
        trigger.hidden=!info;
    }};
}
