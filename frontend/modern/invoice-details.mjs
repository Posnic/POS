import { quoteLayout } from './quote-layout.mjs';
import { quotePricing } from './quote-pricing.mjs';
import { customLine } from './invoice-custom.mjs';
import { invoiceMoney } from './invoice-money.mjs';
import { invoiceProducts } from './invoice-products.mjs';
import { tenderAmounts } from './tender.mjs';

function contactFields(t){
    return [['customer_phone',t('lang_phone_title','Phone'),60],
        ['customer_email',t('lang_email_title','Email'),120],
        ['customer_address',t('lang_address_title','Address'),300]];
}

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
    for(const [key,label] of contactFields(t)){
        if(!q.details[key])continue;
        const text=node('p',q.details[key]);
        text.dir='auto';
        detail.append(node('strong',label),text);
    }
    offerEditor(options,false);
    offerEditor(options,true);
    if(options.customerMatches)offerEditor(options,false,true);
}

export function offerQuoteDetails(options){
    const {q,t,node,detail}=options;
    for(const [key,label] of [['terms',t('lang_terms','Terms')],['notes',t('lang_notes_title','Notes')]]){
        if(!q.quoteDetails[key])continue;
        const text=node('p',q.quoteDetails[key]);
        text.dir='auto';
        detail.append(node('strong',label),text);
    }
    const actions=node('div','');
    actions.className='quote-edit-actions';
    detail.append(actions);
    offerEditor({...options,actions,quotation:true},false);
    offerEditor({...options,actions,quotation:true,section:'lines',label:t('lang_quote_edit_items','Edit quote items'),
        save:(id,stamp,values)=>options.save(id,stamp,values,'lines'),
        refresh:saved=>options.refresh(saved,'lines')},true);
    if(q.canPrice)offerEditor({...options,actions,quotation:true,section:'pricing',label:t('lang_quote_pricing_current','Pricing for this quote'),
        save:(id,stamp,values)=>options.save(id,stamp,values,'pricing'),
        refresh:saved=>options.refresh(saved,'pricing')},false);
    offerEditor({...options,actions,quotation:true,section:'layout',label:t('lang_quote_layout','Quotation layout'),
        save:(id,stamp,values)=>options.save(id,stamp,values,'layout'),
        refresh:saved=>options.refresh(saved,'layout')},false);
    for(const [section,label,fields,hint] of [
        ['contact',t('lang_quote_contact','Quote contact'),[
            ['customer_name',t('lang_quote_bill_name','Name on quote'),300],
            ...contactFields(t),['customer_gstin',t('lang_tax_id','Tax ID'),20]
        ],t('lang_quote_contact_hint','These details print on this quote and carry over to a new invoice. The customer account stays unchanged.')],
        ['instructions',t('lang_quote_instructions','Payment instructions'),[
            ['payment_method',t('lang_payment_method','Payment method'),60],
            ['bank_details',t('lang_bank_account_routing_details','Bank account and routing details'),500]
        ],t('lang_quote_instructions_hint','These instructions appear on the quote and a new invoice. Clearing a field leaves it blank on both. No payment is taken.')]
    ]){
        offerEditor({...options,actions,quotation:true,section,label,fields,hint,
            save:(id,stamp,values)=>options.save(id,stamp,values,section),
            refresh:saved=>options.refresh(saved,section)},false);
    }
}

function offerEditor({q:documentData,t,node,detail,save,refresh,signal,amount,locale,products,customerMatches,quotation,section,label,fields,hint,loadSection,actions:triggers},items,buyer=false){
    const trigger=node('button',section?label:quotation?t('lang_quote_edit_details','Edit quote details'):buyer?t('lang_invoice_change_buyer','Change invoice customer'):items?t('lang_invoice_edit_items','Edit invoice items'):
        t('lang_invoice_edit_details','Edit invoice details'));
    trigger.id=section?'edit-quote-'+section:quotation?'edit-quote-details':buyer?'edit-invoice-buyer':items?'edit-invoice-items':'edit-invoice-details';
    trigger.setAttribute('aria-haspopup','dialog');
    (triggers||detail).append(trigger);
    trigger.onclick=async()=>{
        const loaded=section?await loadSection(section):null;
        if(section && (!loaded || !trigger.isConnected))return;
        const q=items && quotation?{...documentData,...loaded}:documentData;
        const dialog=node('dialog','');
        dialog.id=quotation?'quote-details':'invoice-details';
        dialog.setAttribute('aria-labelledby','invoice-details-title');
        const title=node('h2',trigger.textContent+' · '+q.number);
        if(quotation){
            const number=node('bdi',q.number);
            number.dir='ltr';
            title.replaceChildren(trigger.textContent,' ',number);
        }
        title.id='invoice-details-title';
        const form=node('form','');
        const original=items?{}:section?loaded:quotation?{...q.quoteDetails,valid_until:q.valid?.slice(0,10)||''}:{...q.details,due_date:q.due?.slice(0,10) || ''};
        const quantities=tenderAmounts(locale,3);
        const format=new Intl.NumberFormat(locale,{useGrouping:false,maximumFractionDigits:20}).format;
        const preview=node('section','');
        preview.id='invoice-line-review';
        preview.hidden=true;
        let revision=null;
        const controls={};
        const rows=[];
        const pricing=invoiceMoney({q,node,t,locale});
        let picker,header,fees;
        function addRow(line,i){
            const row={line,added:i>=q.items.length,removed:false};
            rows.push(row);
            const group=node('fieldset','');
            row.legend=node('legend',line.fresh?t('lang_invoice_custom_item','Custom line'):line.name+' · '+amount(line.price));
            row.originalLegend=row.legend.textContent;
            group.append(row.legend);
            const fields=node('div','');
            if(line.custom)row.custom=customLine({line:{...line,price:q.markups?.[i]?.base??line.price},i,fields,q,node,t,locale});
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
                fields.append(label);
            }
            row.money=pricing.line(fields,i,line);
            const toggle=node('button','');
            toggle.type='button';
            toggle.id='invoice-remove-'+i;
            const redraw=()=>{
                const action=row.removed?t('lang_invoice_restore_item','Restore item'):t('lang_remove','Remove');
                toggle.textContent=action;
                toggle.setAttribute('aria-label',action+' · '+line.name);
                if(row.removed)fields.remove();
                else group.insertBefore(fields,toggle);
            };
            row.toggle=()=>{
                row.removed=!row.removed;
                redraw();
                invalidate();
            };
            if(row.custom)row.custom.name.addEventListener('input',()=>{
                const label=row.custom.name.value.trim()||t('lang_invoice_custom_item','Custom line');
                row.legend.textContent=label;
                toggle.setAttribute('aria-label',toggle.textContent+' · '+label);
            });
            toggle.onclick=row.toggle;
            group.append(toggle);
            redraw();
            if(row.added)form.insertBefore(group,form.querySelector(':scope > details')||preview);
            else form.append(group);
        }
        let selected,mode,layout;
        if(section==='layout')layout=quoteLayout({form,node,t,original,invalidate,locale});
        else if(section==='pricing')mode=quotePricing({form,node,t,original});
        else if(buyer){
            const current=node('strong',q.buyer||t('lang_walk_in_customer','Walk-in customer'));
            current.dir='auto';
            const target=node('strong','');
            target.dir='auto';
            target.tabIndex=-1;
            form.append(current,node('p',t('lang_invoice_buyer_effect','Changing customer replaces contact and tax details and recalculates product prices and line discounts. Custom lines, invoice discounts and charges stay.')));
            picker=invoiceProducts({form,t,node,products:customerMatches,buyers:true,
                onSearch:()=>{selected=null;target.textContent='';invalidate();},
                choose:match=>{
                    selected=match.id;
                    target.textContent=[match.name,match.phone].filter(Boolean).join(' · ');
                    invalidate();
                    target.focus();
                }});
            form.append(target);
        }
        else if(items){
            picker=invoiceProducts({form,t,node,amount,products,choose:product=>{
                let i=rows.findIndex(row=>row.line.id===product.id);
                if(i<0){
                    i=rows.length;
                    addRow({...product,qty:1},i);
                }else if(rows[i].removed)rows[i].toggle();
                invalidate();
                const input=controls['qty'+i];
                input.focus();
                input.select();
            }});
            if(Array.isArray(q.customTaxes)){
                const create=node('button',t('lang_custom_line','+ Custom line'));
                create.type='button';
                create.id='invoice-add-custom';
                create.onclick=()=>{
                    addRow({fresh:true,custom:{},qty:1,name:'',price:0},rows.length);
                    invalidate();
                    rows.at(-1).custom.name.focus();
                };
                form.append(create);
            }
            q.items.forEach((line,i)=>addRow({...line,id:q.productIds?.[i],custom:q.customLines?.[i]},i));
            header=pricing.header(form);
            fees=pricing.adjustments(form,invalidate);
        }
        else for(const [key,label,limit] of fields || (quotation?[
            ['valid_until',t('lang_valid_till','Valid till')],
            ['terms',t('lang_terms','Terms'),1500],
            ['notes',t('lang_quote_print_notes','Notes (printed on the quote)'),2000]
        ]:[['due_date',t('lang_due_date','Due date')],
            ['reference',t('lang_reference_title','Reference'),60],['terms',t('lang_terms','Terms'),1500],
            ['notes',t('lang_notes_printed_on_the_invoice','Notes (printed on the invoice)'),2000],...contactFields(t)])){
            if(section && key===fields[0][0]){
                const context=node('p',hint);
                context.className='quote-field-hint';
                context.dir='auto';
                form.append(context);
            }
            if(!quotation && key==='customer_phone'){
                const buyer=node('strong',q.buyer||t('lang_walk_in_customer','Walk-in customer'));
                const note=node('p',t('lang_invoice_contact_hint','These details apply to this invoice only. Blank fields use the customer record when issuing the sale.'));
                buyer.dir=note.dir='auto';
                form.append(buyer,note);
            }
            const wrap=node('label',label);
            const input=node(limit>120 && key!=='customer_name'?'textarea':'input','');
            if(key.startsWith('customer_')){
                input.autocomplete='off';
                const hint=node('span','');
                hint.id='invoice-error-'+key;
                hint.dir='auto';
                hint.hidden=true;
                hint.setAttribute('role','alert');
                input.setAttribute('aria-describedby',hint.id);
                input.addEventListener('input',()=>{
                    input.removeAttribute('aria-invalid');
                    hint.hidden=true;
                    hint.textContent='';
                });
                wrap.append(input,hint);
            }
            if(key==='customer_phone')input.type='tel';
            if(key==='customer_email')input.inputMode='email';
            if(!limit){
                input.type='date';
                if(quotation){input.min='1000-01-01';input.max='9999-12-31';}
            }
            else{
                input.maxLength=limit;
                input.dir='auto';
            }
            if(section==='instructions')input.autocomplete='off';
            input.name=key;
            input.value=original[key];
            if(section)original[key]=input.value;
            controls[key]=input;
            if(!input.parentNode)wrap.append(input);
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
        const first=layout?layout.first:mode?mode.first:section && !items?controls[fields[0][0]]:buyer?picker.input:controls.qty0||controls.due_date||controls.valid_until;
        const review=t('lang_review_changes','Review changes');
        function showReview(result,lines){
            revision=result.revision;
            preview.replaceChildren(node('strong',review));
            const discount=t('lang_line_discount','Line discount');
            for(const row of rows)if(row.removed && !row.added)
                preview.append(node('p',row.line.name+' · '+t('lang_removed','removed')));
            if(buyer){
                const b=result.buyer;
                preview.append(node('strong',t('lang_new_customer_details','New customer details')));
                for(const value of [b.customer_name,b.customer_phone,b.customer_email,b.customer_address,
                    b.customer_gstin && t('lang_tax_id','Tax ID')+' · '+b.customer_gstin]){
                    if(!value)continue;
                    const text=node('p',value);
                    text.dir='auto';
                    preview.append(text);
                }
            }
            mode?.summary(preview);
            const active=rows.filter(row=>!row.removed);
            lines.filter(line=>!line.remove).forEach((line,i)=>{
                const item=result.lines[i];
                active[i]?.money?.sync(item.base??item.price);
                if(active[i])active[i].legend.textContent=item.name+' · '+amount(item.price);
                preview.append(node('p',item.name+' · '+format(line.qty)+' × '+amount(item.price)+
                    (item.discount?' · '+discount+' '+amount(item.discount):'')+' · '+amount(item.total)));
                if((buyer || mode) && (line.price!==item.price || (line.discount||0)!==item.discount || line.total!==item.total)){
                    preview.append(node('small',t('lang_previous','Previous')+' · '+format(line.qty)+' × '+amount(line.price)+
                        (line.discount?' · '+discount+' '+amount(line.discount):'')+' · '+amount(line.total)));
                }
                if(item.base!==undefined)preview.append(node('small',mode?mode.breakdown(item,amount,format):t('lang_quote_base_unit_price','Base unit price')+
                    ' '+amount(item.base)+' · '+t('lang_markup','Markup')+' '+format(item.percent)+'%'));
                if(item.tax)preview.append(node('small',(item.taxType==='exclusive'?
                    t('lang_invoice_tax_added','Tax added'):t('lang_invoice_tax_included','Tax included'))+' · '+amount(item.tax)));
            });
            if(result.discount)preview.append(node('p',(quotation?t('lang_quote_discount','Quote discount'):t('lang_invoice_discount','Invoice discount'))+' · −'+amount(result.discount)));
            for(const c of result.charges)preview.append(node('p',c.name+' · '+amount(c.amount)));
            if(result.tax)preview.append(node('p',t('lang_tax_amount','Tax Amount')+' · '+amount(result.tax)));
            preview.append(node('p',t('lang_invoice_previous_total','Previous total')+' · '+amount(q.total)),
                node('strong',t('lang_total_title','Total')+' · '+amount(result.total)));
            preview.hidden=false;
            preview.tabIndex=-1;
            preview.focus({preventScroll:true});
            dialog.scrollTop=Math.max(0,dialog.scrollTop+preview.getBoundingClientRect().top-
                dialog.getBoundingClientRect().top-18);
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
        const changed=()=>layout?layout.changed():mode?mode.changed():buyer?!!selected:items?fees?.changed() || header?.changed() || rows.some((row,i)=>row.removed?!row.added:
            row.added || row.custom?.changed() || row.money?.changed() || ['qty','description'].some(field=>controls[field+i].value!==original[field+i])):
            Object.entries(controls).some(([key,input])=>input.value!==original[key]);
        let busy=false;
        const protect=event=>{
            if(changed() || busy){event.preventDefault();event.returnValue='';}
        };
        const done=()=>{
            window.removeEventListener('beforeunload',protect);
            picker?.clear();
            dialog.close();
            dialog.remove();
            trigger.focus();
        };
        function resume(){
            choice.hidden=true;
            form.hidden=false;
            (first.isConnected?first:picker.input).focus();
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
        discard.onclick=()=>{done();refresh(false,items,buyer);};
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
            if(items||buyer||mode)submit.textContent=revision?t('lang_save_changes','Save changes'):review;
        };
        function invalidate(){
            error.textContent='';
            if(revision)for(const row of rows){
                row.legend.textContent=row.custom?.name.value.trim()||row.originalLegend;
            }
            revision=null;
            preview.hidden=true;
            update();
        }
        form.oninput=event=>{
            event.target.setCustomValidity('');
            invalidate();
        };
        form.onsubmit=async event=>{
            event.preventDefault();
            if(busy || !changed() || !form.reportValidity())return;
            const values=Object.fromEntries(Object.entries(controls).map(([k,v])=>[k,v.value]));
            if(quotation && !items){
                for(const key of Object.keys(values))if(values[key]===original[key])delete values[key];
            }
            if((!quotation && !items && !buyer) || section==='contact'){
                for(const [key] of contactFields(t)){
                    if(!Object.hasOwn(values,key))continue;
                    if(values[key]===original[key]){
                        delete values[key];
                        continue;
                    }
                    const value=values[key].trim();
                    if(value && ((key==='customer_email' && !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(value)) ||
                        (key==='customer_phone' && (!/\p{Nd}/u.test(value) || /[\r\n]/.test(value))))){
                        const hint=form.querySelector('#invoice-error-'+key);
                        hint.hidden=false;
                        hint.textContent=key==='customer_email'?t('lang_enter_a_valid_email_address','Enter a valid email address.'):
                            t('lang_enter_a_valid_phone_number','Enter a valid phone number');
                        controls[key].setAttribute('aria-invalid','true');
                        controls[key].focus();
                        return;
                    }
                }
            }
            if(items){
                values.lines=[];
                if(rows.every(row=>row.removed)){
                    error.textContent=quotation?t('lang_add_at_least_one_line_with_a_name_and_quan','Add at least one line with a name and quantity.'):t('lang_invoice_empty_items','Keep at least one item on this invoice.');
                    picker.input.focus();
                    return;
                }
                for(const [i,row] of rows.entries()){
                    if(row.removed){
                        if(!row.added)values.lines.push({remove:true});
                        continue;
                    }
                    const input=controls['qty'+i];
                    const qty=quantities.parse(input.value);
                    if(!qty){
                        input.setCustomValidity(t('lang_invoice_qty_invalid','Enter a positive quantity with up to 3 decimal places.'));
                        input.reportValidity();
                        return;
                    }
                    const entry={...(row.added && !row.custom?{product:row.line.id}:{}),qty:qty/1000,description:controls['description'+i].value};
                    if(row.custom && !row.custom.read(entry))return;
                    if(row.money && !row.money.read(entry))return;
                    values.lines.push(entry);
                }
                if(header && !header.read(values,'invoiceDiscount'))return;
                if(fees && !fees.read(values))return;
            }
            if(layout && !layout.read(values))return;
            picker?.clear();
            busy=true;
            for(const input of form.elements)input.disabled=true;
            error.textContent=t('lang_loading_3','Loading…');
            try{
                const result=await save(q.id,q.reviewedAt,mode?mode.payload(revision):buyer?{buyerId:selected,confirm:revision}:items?{lines:values.lines,adjustments:values.adjustments,invoiceDiscount:values.invoiceDiscount,confirm:revision}:values);
                if(!dialog.isConnected)return;
                if((items||buyer||mode) && !revision){
                    busy=false;
                    for(const input of form.elements)input.disabled=false;
                    error.textContent='';
                    showReview(result,buyer||mode?q.items:values.lines);
                    update();
                    return;
                }
                done();
                refresh(true,items,buyer);
            }catch(e){
                if(!dialog.isConnected)return;
                busy=false;
                for(const input of form.elements)input.disabled=false;
                if(buyer && [402,404,428,424,422,403].includes(e.status))invalidate();
                if(items && [424,428].includes(e.status))invalidate();
                error.textContent=quotation && (items||mode) && e.status===412?
                    t('lang_quote_legacy_total','The saved total or tax differs from the item breakdown. Review this quote in Classic.'):
                    quotation && ((!items && !mode) || ![403,406,422,424,428].includes(e.status))?(e.status===409?
                    t('lang_quote_edit_conflict','This quote changed. Copy any edits you need, then discard changes to reload.'):
                    section?t('lang_quote_section_failed','Save not confirmed. Copy your changes and reload the quote before continuing.'):
                    t('lang_quote_edit_failed','Save not confirmed. Check the date and your access, then reload the quote before continuing.')):
                    buyer && e.status===402?t('lang_invoice_buyer_credit','Credit limit exceeded. Choose another customer or check the account.'):
                    buyer && e.status===428?t('lang_invoice_buyer_changed','Customer details or prices changed. Review again.'):
                    buyer && [404,422].includes(e.status)?t('lang_invoice_other_buyer','Choose a different customer from this branch.'):
                    buyer && e.status===424?t('lang_invoice_price_refused','This price is unavailable for the customer or branch. Check the item and price rules.'):
                    items && e.status===428?t('lang_invoice_price_changed','An item changed. Review the current prices again.'):
                    items && e.status===424?t('lang_invoice_unavailable_item','An added item is unavailable. Remove it or try again.'):
                    e.status===409?t('lang_invoice_edit_conflict','This draft changed. Copy any edits you need, then discard changes to reload.'):
                    (items||mode) && e.status===406?t('lang_invoice_price_refused','This price is unavailable for the customer or branch. Check the item and price rules.'):
                    items && e.status===412?t('lang_invoice_legacy_total','The saved total or tax differs from the item breakdown. Review this invoice in Classic.'):
                    (buyer||items||mode) && e.status===403?t('lang_invoice_edit_denied','Check your access and discount limit before changing these items.'):
                    (items||mode) && e.status===422?t('lang_invoice_check_amounts','Check quantities, prices and discounts. Discounts cannot exceed their base and the total must be positive.'):
                    e.status===422?t('lang_invoice_check_details','Check the due date and contact details.'):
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
