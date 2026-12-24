// Manual sharing is a separate, explicit action on a saved bill. No retry
// after a lost response and no persistence of draft contact details.
export function mountShare(parent,{on,t,client}) {
    const trigger=document.createElement('button');
    trigger.id='share-receipt';
    trigger.hidden=true;
    trigger.setAttribute('aria-haspopup','dialog');
    trigger.textContent=t('lang_autowhatsappaftersales_title','WhatsApp Receipt');
    parent.querySelector('.receipt-output').append(trigger);
    const dialog=document.createElement('dialog');
    dialog.id='receipt-message';
    dialog.setAttribute('aria-labelledby','receipt-message-title');
    dialog.innerHTML='<h2 id="receipt-message-title"></h2><p></p>'+
        '<label><span></span><input type="tel" dir="ltr" autocomplete="off" placeholder="+44 7700 900123"></label>'+
        '<label><span></span><select></select></label><label><span></span><textarea rows="4" maxlength="1024" dir="auto"></textarea></label>'+
        '<div role="status" aria-live="polite"></div><label class="verify-phone" hidden><input type="checkbox"><span></span></label><footer><button></button><button class="primary"></button></footer>';
    parent.after(dialog);
    const get=selector=>dialog.querySelector(selector);
    const phone=get('input'),templates=get('select'),body=get('textarea'),status=get('[role=status]');
    const back=get('button'),action=get('.primary'),note=get('p');
    const labels=dialog.querySelectorAll('span');
    labels[0].textContent=t('lang_phone_number','Phone Number');
    labels[1].textContent=t('lang_use_template_optional','Use Template (Optional)');
    labels[2].textContent=t('lang_receipt_message','Receipt message');
    const close=t('lang_close','Close'),review=t('lang_review_message','Review message');
    let selected,offer,version=0,state,warning;
    const check=get('.verify-phone'),confirmed=get('[type=checkbox]');
    labels[3].textContent=t('lang_share_verify','I checked the number and message.');
    let last;
    on(confirmed,'change',()=>{action.disabled=!confirmed.checked;});
    function stage(next) {
        state=next;
        const editing=next==='edit';
        phone.readOnly=body.readOnly=!editing;
        templates.disabled=!editing;
        templates.parentElement.hidden=!editing;
        back.disabled=next==='sending';
        back.textContent=next==='review'?t('lang_action_edit','Edit'):close;
        action.hidden=next==='done';
        confirmed.checked=false;
        check.hidden=next!=='review';
        action.disabled=!editing;
        action.textContent=editing?review:next==='sending'?t('lang_feedback_sending','Sending...'):t('lang_feedback_send','Send');
    }
    function done(text){
        stage('done');
        status.textContent=text;
        back.focus();
    }
    on(trigger,'click',async()=>{
        const token=++version;
        get('h2').textContent=trigger.textContent+' #'+selected.sale_number;
        phone.value='';
        body.value=draft=t('lang_invoice_caption','Thank you for your purchase! Here is your invoice.');
        templates.replaceChildren(new Option('—',''));
        note.textContent=offer.link?t('lang_share_bill_link','Sending creates a shareable PDF link.'):
            t('lang_share_bill_pdf','The linked phone sends the invoice PDF as an attachment.');
        warning=offer.automatic?t('lang_share_automatic_warning','Automatic receipts are on. Check message history before sending another copy.'):'';
        if(last?.id===selected._id)warning=[last.text,warning].join(' ');
        status.textContent=warning;
        stage('edit');
        dialog.showModal();
        phone.focus();
        templates.disabled=true;
        try {
            const list=await client.templates();
            if(token!==version || !dialog.open)return;
            for(const item of list)templates.add(new Option(item.name,item._id));
            templates.disabled=state!=='edit';
        } catch {
            if(token===version && dialog.open && state==='edit')
                status.textContent=[warning,t('lang_share_no_templates','Templates unavailable. Enter a message.')].join(' ');
        }
    });
    let draft='';
    on(templates,'change',async()=>{
        const token=++version;
        if(!templates.value){body.value=draft;return;}
        stage('loading');
        status.textContent=t('lang_loading_3','Loading…');
        try {
            const text=await client.render(selected._id,templates.value);
            if(token!==version || !dialog.open)return;
            body.value=text;
            status.textContent=warning;
        } catch {
            if(token!==version || !dialog.open)return;
            templates.value='';
            status.textContent=t('lang_share_no_templates','Templates unavailable. Enter a message.');
        }
        stage('edit');
        body.focus();
    });
    on(body,'input',()=>{templates.value='';draft=body.value;});
    on(back,'click',()=>{
        if(state!=='review')return dialog.close();
        stage('edit');
        phone.focus();
    });
    on(dialog,'cancel',event=>{if(state==='sending')event.preventDefault();});
    on(dialog,'close',()=>{
        version++;
        draft=phone.value=body.value=status.textContent='';
        templates.replaceChildren();
        if(parent.open)trigger.focus();
    });
    on(action,'click',async()=>{
        if(state==='edit'){
            const number=phone.value.replace(/[ ()-]/g,'');
            if(!/^\+[1-9]\d{7,14}$/.test(number)){
                status.textContent=t('lang_enter_a_valid_phone_number','Enter a valid phone number')+' (+…)';
                return phone.focus();
            }
            if(!body.value.trim() || body.value.length>1024){
                status.textContent=t('lang_receipt_message','Receipt message')+' · 1–1024';
                return body.focus();
            }
            phone.value=number;
            body.value=body.value.trim();
            stage('review');
            status.textContent=warning;
            // A double click on Review must never become a Send.
            confirmed.focus();
            return;
        }
        if(state!=='review'||!confirmed.checked)return;
        const id=selected._id;
        stage('sending');
        status.textContent=action.textContent;
        let text;
        try {
            const queued=await client.send(id,{phone:phone.value,message:body.value,revision:offer.revision,link:offer.link});
            text=queued?t('lang_share_queued','Message waiting to send.'):
                t('lang_share_accepted','Message accepted by sender.');
        } catch (error) {
            text=[403,404,409].includes(error.status)
                ? t('lang_share_changed','Sharing unavailable. Reopen the receipt to check access and sale details.')
                : t('lang_share_uncertain','Sending unconfirmed. Check message history before trying again.');
        }
        last={id,text};
        if(dialog.open)done(text);
    });
    return {
        offer(sale,policy){
            selected=sale;
            offer=policy;
            trigger.hidden=false;
            if(last?.id===sale._id)trigger.title=last.text;
        },
        clear(){
            version++;
            if(dialog.open)dialog.close();
            trigger.hidden=true;
            trigger.title='';
            selected=offer=null;
        }
    };
}
