import { tenderAmounts } from './tender.mjs';

export function offerInvoiceDetails(options){
    const {q,t,node,detail}=options;
    for(const [label,key] of [[t('lang_reference_title','Reference'),'reference'],
        [t('lang_terms','Terms'),'terms'],[t('lang_notes_title','Notes'),'notes']]){
        if(q.details[key]){
            const text=node('p',q.details[key]);
            text.dir='auto';
            detail.append(node('strong',label),text);
        }
    }
    offerEditor(options,false);
    offerEditor(options,true);
}

function offerEditor({q,t,node,detail,save,refresh,signal,amount,locale},items){
    const trigger=node('button',items?t('lang_invoice_edit_items','Edit invoice items'):
        t('lang_invoice_edit_details','Edit invoice details'));
    trigger.id=items?'edit-invoice-items':'edit-invoice-details';
    trigger.setAttribute('aria-haspopup','dialog');
    detail.append(trigger);
    trigger.onclick=()=>{
        const dialog=node('dialog','');
        dialog.id='invoice-details';
        dialog.setAttribute('aria-labelledby','invoice-details-title');
        const title=node('h2',trigger.textContent+' · '+q.number);
        title.id='invoice-details-title';
        const form=node('form','');
        const original=items?{}:{...q.details,due_date:q.due?.slice(0,10) || ''};
        const quantities=tenderAmounts(locale,3);
        const format=new Intl.NumberFormat(locale,{useGrouping:false,maximumFractionDigits:20}).format;
        const preview=node('section','');
        preview.id='invoice-line-review';
        preview.hidden=true;
        let revision=null;
        const controls={};
        if(items)q.items.forEach((line,i)=>{
            const group=node('fieldset','');
            group.append(node('legend',line.name+' · '+amount(line.price)));
            for(const field of ['qty','description']){
                const qty=field==='qty';
                const key=field+i;
                const label=node('label',qty?t('lang_quantity_title','Qty'):t('lang_description_title','Description'));
                const input=node('input','');
                input.name=key;
                input.dir='auto';
                input.maxLength=qty?20:500;
                if(qty){input.inputMode='decimal';input.required=true;}
                original[key]=qty?format(line.qty):line.description||'';
                input.value=original[key];
                controls[key]=input;
                label.append(input);
                group.append(label);
            }
            form.append(group);
        });
        else for(const [key,label,limit] of [['due_date',t('lang_due_date','Due date')],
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
        form.append(preview,error,actions);
        const first=controls.qty0||controls.due_date;
        const review=t('lang_review_changes','Review changes');
        function showReview(result,lines){
            revision=result.revision;
            preview.replaceChildren(node('strong',review));
            const discount=t('lang_discount_title','Discount');
            lines.forEach((line,i)=>{
                const item=result.lines[i];
                preview.append(node('p',q.items[i].name+' · '+format(line.qty)+' × '+amount(q.items[i].price)+
                    (item.discount?' · '+discount+' '+amount(item.discount):'')+' · '+amount(item.total)));
            });
            if(result.discount)preview.append(node('p',discount+' '+amount(result.discount)));
            for(const c of result.charges)preview.append(node('p',c.name+' · '+amount(c.amount)));
            if(result.tax)preview.append(node('p',t('lang_tax_amount','Tax Amount')+' · '+amount(result.tax)));
            preview.append(node('p',t('lang_invoice_previous_total','Previous total')+' · '+amount(q.total)),
                node('strong',t('lang_total_title','Total')+' · '+amount(result.total)));
            preview.hidden=false;
            preview.tabIndex=-1;
            preview.focus();
        }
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
            first.focus();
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
        discard.onclick=()=>{done();refresh(false,items);};
        cancel.onclick=leave;
        dialog.oncancel=event=>{event.preventDefault();leave();};
        dialog.onkeydown=event=>{
            if(event.key==='Escape'){
                event.preventDefault();
                event.stopPropagation();
                if(!event.repeat)leave();
            }
        };
        const update=()=>{
            submit.disabled=busy || !changed();
            if(items)submit.textContent=revision?t('lang_save_changes','Save changes'):review;
        };
        form.oninput=event=>{
            event.target.setCustomValidity('');
            error.textContent='';
            revision=null;
            preview.hidden=true;
            update();
        };
        form.onsubmit=async event=>{
            event.preventDefault();
            if(busy || !changed() || !form.reportValidity())return;
            const values=Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,v.value]));
            if(items){
                values.lines=[];
                for(let i=0;i<q.items.length;i++){
                    const input=controls['qty'+i];
                    const qty=quantities.parse(input.value);
                    if(!qty){
                        input.setCustomValidity(t('lang_invoice_qty_invalid','Enter a positive quantity with up to 3 decimal places.'));
                        input.reportValidity();
                        return;
                    }
                    values.lines.push({qty:qty/1000,description:controls['description'+i].value});
                }
            }
            busy=true;
            for(const input of form.elements)input.disabled=true;
            error.textContent=t('lang_loading_3','Loading…');
            try{
                const result=await save(q.id,q.reviewedAt,items?{lines:values.lines,confirm:revision}:values);
                if(!dialog.isConnected)return;
                if(items && !revision){
                    busy=false;
                    for(const input of form.elements)input.disabled=false;
                    error.textContent='';
                    showReview(result,values.lines);
                    update();
                    return;
                }
                done();
                refresh(true,items);
            }catch(e){
                if(!dialog.isConnected)return;
                busy=false;
                for(const input of form.elements)input.disabled=false;
                error.textContent=e.status===409?t('lang_invoice_edit_conflict','This draft changed. Copy any edits you need, then discard changes to reload.'):
                    items && e.status===412?t('lang_invoice_legacy_total','The saved total or tax differs from the item breakdown. Review this invoice in Classic.'):
                    items && e.status===403?t('lang_invoice_edit_denied','Check your access and discount limit before changing these items.'):
                    items && e.status===422?t('lang_invoice_check_lines','Check the quantities and make sure the invoice total is positive.'):
                    e.status===422?t('lang_invoice_bad_date','Enter a valid due date.'):
                    t('lang_invoice_edit_retry','Save not confirmed. Check your connection and access, then try again.');
                submit.focus();
            }
        };
        update();
        dialog.showModal();
        first.focus();
        window.addEventListener('beforeunload',protect,{signal});
    };
}
