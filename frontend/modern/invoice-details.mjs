// The editor sends only draft metadata. The server owns prices and booking.
export function offerInvoiceDetails({q,t,node,detail,save,refresh,signal}){
    const trigger=node('button',t('lang_invoice_edit_details','Edit invoice details'));
    trigger.id='edit-invoice-details';
    trigger.setAttribute('aria-haspopup','dialog');
    for(const [label,key] of [[t('lang_reference_title','Reference'),'reference'],
        [t('lang_terms','Terms'),'terms'],[t('lang_notes_title','Notes'),'notes']]){
        if(q.details[key]){
            const text=node('p',q.details[key]);
            text.dir='auto';
            detail.append(node('strong',label),text);
        }
    }
    detail.append(trigger);
    trigger.onclick=()=>{
        const dialog=node('dialog','');
        dialog.id='invoice-details';
        dialog.setAttribute('aria-labelledby','invoice-details-title');
        const title=node('h2',trigger.textContent+' · '+q.number);
        title.id='invoice-details-title';
        const form=node('form','');
        const original={...q.details,due_date:q.due?.slice(0,10) || ''};
        const controls={};
        for(const [key,label,limit] of [['due_date',t('lang_due_date','Due date')],
            ['reference',t('lang_reference_title','Reference'),60],['terms',t('lang_terms','Terms'),1500],
            ['notes',t('lang_notes_printed_on_the_invoice','Notes (printed on the invoice)'),2000]]){
            const wrap=node('label',label);
            const input=node(limit>60?'textarea':'input','');
            if(!limit)input.type='date';
            else{
                input.maxLength=limit;
                input.dir='auto';
            }
            input.name=key;
            input.value=original[key];
            controls[key]=input;
            wrap.append(input);
            form.append(wrap);
        }
        const button=(label,id)=>{
            const b=node('button',label);
            b.type='button';
            b.id=id;
            return b;
        };
        const cancel=button(t('lang_cancel','Cancel'),'invoice-edit-cancel');
        const submit=button(t('lang_save_changes','Save changes'),'invoice-edit-save');
        submit.className='primary';
        submit.type='submit';
        const error=node('p','');
        error.setAttribute('role','alert');
        const actions=node('footer','');
        actions.append(cancel,submit);
        form.append(error,actions);
        const choice=node('div','');
        const keep=button(t('lang_invoice_keep_editing','Keep editing'),'invoice-edit-keep');
        const discard=button(t('lang_invoice_discard','Discard changes'),'invoice-edit-discard');
        const options=node('footer','');
        options.append(keep,discard);
        choice.append(node('p',t('lang_invoice_unsaved','Leave without saving these changes?')),options);
        choice.hidden=true;
        dialog.append(title,form,choice);
        detail.append(dialog);
        const changed=()=>Object.entries(controls).some(([key,input])=>input.value!==original[key]);
        let busy=false;
        const protect=event=>{
            if(changed() || busy){event.preventDefault();event.returnValue='';}
        };
        const done=()=>{
            window.removeEventListener('beforeunload',protect);
            dialog.close();
            dialog.remove();
            trigger.focus();
        };
        function resume(){
            choice.hidden=true;
            form.hidden=false;
            controls.due_date.focus();
        }
        function leave(){
            if(busy)return;
            if(!choice.hidden)return resume();
            if(!changed())return done();
            form.hidden=true;
            choice.hidden=false;
            keep.focus();
        }
        keep.onclick=resume;
        discard.onclick=()=>{done();refresh();};
        cancel.onclick=leave;
        dialog.oncancel=event=>{event.preventDefault();leave();};
        dialog.onkeydown=event=>{
            if(event.key==='Escape'){
                event.preventDefault();
                event.stopPropagation();
                if(!event.repeat)leave();
            }
        };
        const update=()=>{submit.disabled=busy || !changed();};
        form.oninput=update;
        form.onsubmit=async event=>{
            event.preventDefault();
            if(busy || !changed() || !form.reportValidity())return;
            const values=Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,v.value]));
            busy=true;
            for(const input of form.elements)input.disabled=true;
            error.textContent=t('lang_loading_3','Loading…');
            try{
                await save(q.id,q.reviewedAt,values);
                if(!dialog.isConnected)return;
                done();
                refresh(true);
            }catch(e){
                if(!dialog.isConnected)return;
                busy=false;
                for(const input of form.elements)input.disabled=false;
                error.textContent=e.status===409?t('lang_invoice_edit_conflict','This draft changed. Copy any edits you need, then discard changes to reload.'):
                    e.status===422?t('lang_invoice_bad_date','Enter a valid due date.'):
                    t('lang_invoice_edit_retry','Save not confirmed. Check your connection and access, then try again.');
                submit.focus();
            }
        };
        update();
        dialog.showModal();
        controls.due_date.focus();
        window.addEventListener('beforeunload',protect,{signal});
    };
}
