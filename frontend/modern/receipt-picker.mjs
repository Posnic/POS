import { appendQuantity } from './quantity.labels.mjs';
import { receiptPrintKey } from './receipt-output.mjs';
import { tenderLabel } from './tender.mjs';
import { lineDiscountText } from './line-discount.mjs';
import { historyCustomer } from './customer.mjs';
import { paymentHistory } from './receipt-audit.mjs';
import { receiptAmount } from './tender.mjs';
export { receiptAmount };

// A single receipt can have several identical returns. Keep each event
// together and use the shop clock, even on a till in another time zone.
function refundGroups(lines,renderLine,t,count,locale,zone,formatTotal){
    const clock=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'medium',timeZone:zone});
    const groups=document.createElement('div');
    groups.className='receipt-events';
    let group,last;
    for(const line of lines){
        if(!group || last!==line.event){
            group=document.createElement('div');
            group.className='receipt-event';
            groups.append(group);
            last=line.event;
            if(Number.isSafeInteger(last)){
                const title=document.createElement('div');
                title.className='receipt-event-label';
                const label=document.createElement('bdi');
                label.textContent=t('lang_action_return_sale','Return')+' '+count.format(last);
                title.append(label);
                if(line.returned_at && Number.isFinite(Date.parse(line.returned_at))){
                    const time=document.createElement('time');
                    time.dateTime=line.returned_at;
                    time.textContent=clock.format(new Date(line.returned_at));
                    title.append(time);
                }
                if(formatTotal && Number.isFinite(line.eventTotal)){
                    const total=document.createElement('bdi');
                    total.className='refund-event-total';
                    total.textContent=formatTotal(line.eventTotal);
                    title.append(total);
                }
                group.append(title);
            }
        }
        group.append(renderLine(line));
    }
    return groups;
}

// Recheck access and tender on each opening. Do not fetch payments for a list.
function paymentDetails(read,t,format,active,denied,legacyCopy,correct,locale){
    const panel=document.createElement('details');
    panel.className='receipt-payment';
    const label=document.createElement('summary');
    label.textContent=t('lang_payment_details_2','Payment details');
    const body=document.createElement('div');
    panel.append(label,body);
    let attempt=0;
    async function load(updated=false){
        const token=++attempt;
        const live=()=>token===attempt && panel.open && active() && panel.isConnected;
        body.replaceChildren();
        body.removeAttribute('aria-busy');
        if(!live())return;
        body.setAttribute('aria-busy','true');
        body.textContent=t('lang_loading','Loading…');
        try{
            const result=await read();
            if(!live())return;
            body.replaceChildren();
            const show=(name,value)=>{
                const row=document.createElement('div');
                row.className='receipt-line';
                const title=document.createElement('span'),price=document.createElement('bdi');
                title.textContent=name;
                price.textContent=format(value);
                row.append(title,price);
                body.append(row);
            };
            for(const payment of result.payments)show(tenderLabel(t,payment.method),payment.amount);
            if(result.change>0){
                show(t('lang_cash_received','Cash received'),result.received);
                show(t('lang_captain_change_to_return','Change to return'),result.change);
            }
            if(updated){
                const notice=document.createElement('div');
                notice.setAttribute('role','status');
                notice.textContent=t('lang_retail_updated','Bill updated');
                body.append(notice);
            }
            if(result.auditAvailable){
                body.append(paymentHistory({locale,t,live,denied,active,read,current:result.payments}));
            }
            if(correct && result.canCorrect){
                const launcher=document.createElement('button');
                launcher.type='button';
                launcher.className='history-correct';
                launcher.setAttribute('aria-haspopup','dialog');
                launcher.textContent=t('lang_pc_correct_payment_method','Correct payment method');
                const notice=document.createElement('div');
                notice.setAttribute('role','alert');
                launcher.onclick=async()=>{
                    if(!live() || launcher.hasAttribute('aria-busy'))return;
                    launcher.focus({preventScroll:true});
                    launcher.setAttribute('aria-busy','true');
                    notice.textContent='';
                    try{
                        await correct({launcher,active:live,refresh:saved=>{
                            if(!live())return;
                            label.focus({preventScroll:true});
                            return load(!!saved);
                        }});
                    }catch(error){
                        if(active() && denied(error))return;
                        if(live())notice.textContent=t('lang_retail_reopen',
                            'Reopen the receipt and check the bill and cash before trying again.');
                    }finally{launcher.removeAttribute('aria-busy');}
                };
                body.append(launcher,notice);
            }
            if(legacyCopy && result.copyAvailable)body.append(legacyCopy);
            if(document.activeElement===label)panel.scrollIntoView({block:'nearest'});
            return result;
        }catch(reason){
            // A revoked history permission invalidates the entire open list,
            // even if the cashier collapsed this payment during the request.
            if(active() && denied(reason))return;
            if(!live())return;
            body.textContent=t('lang_unavailable','Unavailable');
            // A missing or ineligible payment cannot be fixed by replaying the read.
            if(reason?.uncertain){
                const retry=document.createElement('button');
                retry.type='button';
                retry.textContent=t('lang_retry','Retry');
                retry.onclick=()=>{
                    if(!live())return;
                    label.focus({preventScroll:true});
                    load();
                };
                body.append(retry);
            }
        }finally{
            if(live())body.removeAttribute('aria-busy');
        }
        if(live() && document.activeElement===label)panel.scrollIntoView({block:'nearest'});
    }
    panel.ontoggle=()=>load();
    return panel;
}

// Keep the dialog underneath the receipt so Escape restores the row and filters.
export function mountReceiptPicker(root,lookup,{on,t,locale,digits,browseReceipts,open,returnAction,paymentFor,previewCopy,correctTender}){
    const trigger=document.createElement('button');
    trigger.type='button';
    trigger.id='browse-receipts';
    trigger.textContent=t('lang_browse_receipts',t('lang_sales_history','Browse receipts'));
    trigger.setAttribute('aria-haspopup','dialog');
    lookup?.querySelector('form').after(trigger);
    const dialog=document.createElement('dialog');
    dialog.id='receipt-picker';
    dialog.setAttribute('aria-labelledby','receipt-picker-title');
    dialog.innerHTML='<div><h2 id="receipt-picker-title"></h2><button type="button"></button></div>'+
        '<form><label><span></span><input name="number" dir="ltr" maxlength="128" autocomplete="off"></label>'+
        '<label><span></span><input name="customer" dir="auto" maxlength="128" autocomplete="off"></label>'+
        '<details><summary></summary><div><label><span></span><input name="product" dir="auto" maxlength="128" autocomplete="off"></label>'+
        '<label><span></span><input name="day" type="date"></label>'+
        '<label><span></span><select name="sort"></select></label></div></details>'+
        '<button type="button"></button><button class="primary"></button></form>'+
        '<p role="status" tabindex="-1"></p><small></small><div role="alert"></div><ol></ol>'+
        '<footer><button></button><bdi></bdi><button></button></footer>';
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const form=get('form'),fields=form.elements,rows=get('ol'),status=get('[role=status]'),error=get('[role=alert]');
    const footer=get('footer'),prev=get('footer button'),next=get('footer button:last-child');
    const labels=[t('lang_rd_receipt_number','Receipt number'),t('lang_customer_name','Customer name'),
        t('lang_item','Item'),t('lang_receipt_sale_day',t('lang_date_title','Sale date')),t('lang_sort','Sort')];
    dialog.querySelectorAll('label span').forEach((node,i)=>node.textContent=labels[i]);
    fields.product.placeholder=t('lang_find_item_name_sku_or_barcode','Find by item name, SKU or barcode');
    fields.sort.add(new Option(t('lang_newest_first','Newest first'),'date_desc'));
    fields.sort.add(new Option(t('lang_oldest_first','Oldest first'),'date_asc'));
    get('h2').textContent=trigger.textContent;
    get('button').textContent=t('lang_close','Close');
    const more=get('details');
    function updateSummary(){
        const summary=get('summary');
        if(more.open){
            summary.textContent=t('lang_filter','Filter');
            return;
        }
        const item=document.createElement('bdi');
        item.textContent=fields.product.value.trim() || labels[2];
        const sort=fields.sort.selectedIndex?fields.sort.selectedOptions[0].textContent:labels[4];
        summary.replaceChildren(item,' · ',fields.day.value||labels[3],' · ',sort);
    }
    on(more,'toggle',updateSummary);
    get('form button').textContent=t('lang_clear_filters','Clear filters');
    const search=t('lang_search','Search');
    get('.primary').textContent=search;
    prev.textContent=t('lang_previous_page','Previous page');
    next.textContent=t('lang_next_page','Next page');
    const count=new Intl.NumberFormat(locale);
    const amount=(policy,value)=>receiptAmount(locale,policy,value,digits);
    for(const [button,key] of [[prev,'PageUp'],[next,'PageDown']]){
        button.setAttribute('aria-keyshortcuts',key);
        button.title=button.textContent+' · '+key;
    }
    let version=0,page=1,retryPage,requestedRow=0,searchField=fields.number;
    let searchTimer,composing=false,liveResults=false;
    const copies=new WeakMap();
    const shortcut=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘P':'Ctrl+P';
    const copyHint=t('lang_receipt_preview','Receipt preview')+' · '+shortcut;
    if(previewCopy){
        const hint=document.createElement('span');
        hint.className='receipt-preview-key';
        hint.setAttribute('aria-hidden','true');
        const key=document.createElement('kbd');
        key.dir='ltr';
        key.textContent=shortcut;
        hint.append(t('lang_receipt_preview','Receipt preview')+' ',key);
        get('h2').after(hint);
    }
    const rowAt=index=>rows.children[index]?.firstElementChild;
    const textFields=[fields.number,fields.customer,fields.product];
    for(const field of textFields){
        on(field,'focus',()=>{searchField=field;});
        on(field,'blur',()=>{requestedRow=0;});
    }
    function resetResults(){
        clearTimeout(searchTimer);
        liveResults=false;
        ++version;
        requestedRow=0;
        retryPage=null;
        rows.replaceChildren();
        footer.hidden=true;
        get('small').textContent=status.textContent=error.textContent='';
        get('.primary').textContent=search;
        rows.removeAttribute('aria-busy');
    }
    function denied(reason){
        if(reason?.status!==403 && reason?.status!==401)return false;
        resetResults();
        form.reset();
        form.hidden=true;
        error.textContent=t('lang_you_do_not_have_permission_for_that','You do not have permission for that.');
        get('button').focus();
        return true;
    }
    async function query(target,restore,position=0,live=false){
        resetResults();
        requestedRow=position;
        const current=version;
        status.textContent=t('lang_loading_3','Loading…');
        rows.setAttribute('aria-busy','true');
        try{
            const term=fields.product.value.trim();
            const result=await browseReceipts({page:target,sort:fields.sort.value,product:term,
                number:fields.number.value.trim().replace(/^#/,'').trim(),
                customer:fields.customer.value.trim(),day:fields.day.value});
            if(!dialog.open||version!==current)return;
            const date=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeStyle:'short',timeZone:result.receiptZone});
            const list=document.createDocumentFragment();
            for(const sale of result.list){
                const li=document.createElement('li'),button=document.createElement('button');
                button.type='button';
                button.innerHTML='<bdi dir="ltr"></bdi><bdi></bdi><bdi dir="auto"></bdi><time></time>';
                const [id,total,name,when]=button.children;
                id.textContent='#'+sale.sales_id;
                const full=sale.sale_process==='FullReturn';
                const returned=full || sale.sale_process==='PartialReturn';
                if(returned){
                    const state=document.createElement('span');
                    state.className='return-state';
                    state.textContent=t('lang_action_return_sale','Return')+' · '+
                        (full?t('lang_full','Full'):t('lang_partial','Partial'));
                    button.append(state);
                }
                total.textContent=amount(sale,sale.sales_total);
                name.textContent=historyCustomer(sale,t);
                when.textContent=sale.date?date.format(new Date(sale.date)):'—';
                if(restore===sale._id)button.dataset.restore='true';
                if(open)button.onclick=()=>open({_id:sale._id,sale_number:sale.sales_id},sale.order_revision);
                else{
                    // A shortcut on the focused row only opens a checked preview.
                    // Eligibility and the document itself are read on demand.
                    if(previewCopy && sale.counterCopy===true && !returned && paymentFor?.(sale)){
                        copies.set(button,sale);
                        button.setAttribute('aria-keyshortcuts','Control+p Meta+p');
                        button.title=copyHint;
                        button.setAttribute('aria-description',copyHint);
                    }
                    const detail=document.createElement('div');
                    detail.className='receipt-lines';
                    detail.hidden=true;
                    detail.setAttribute('role','status');
                    button.setAttribute('aria-expanded','false');
                    let request=0;
                    async function expand(){
                        const seq=++request;
                        detail.hidden=false;
                        button.setAttribute('aria-expanded','true');
                        detail.textContent=t('lang_loading','Loading…');
                        try{
                            const fresh=await browseReceipts({id:sale._id,product:returned?term:'',history:returned && !term});
                            if(seq!==request || version!==current || !dialog.open)return;
                            const record=fresh.list[0];
                            // A changed or withdrawn sale needs a fresh list and totals.
                            // Retrying its old revision would never succeed.
                            if(!record || ['_id','sales_id','customer_name','customer_linked','date','order_revision','sales_total',
                                'sale_process','items_return_total','currencyCode','currencyDigits','currencySymbol']
                                .some(key=>record[key]!==sale[key])){
                                const restoreFocus=document.activeElement===button;
                                if(restoreFocus)status.focus({preventScroll:true});
                                const completed=await query(page,sale._id);
                                if(completed!==undefined && version===completed && dialog.open && restoreFocus &&
                                    document.activeElement===status)(get('[data-restore]')||status).focus();
                                return;
                            }
                            if(!Array.isArray(record.lines) || (!full && !record.lines.length))throw Error();
                            const qty=new Intl.NumberFormat(locale,{maximumFractionDigits:12});
                            detail.replaceChildren();
                            if(returned){
                                const info=document.createElement('div');
                                const value=document.createElement('bdi');
                                value.textContent=amount(record,record.items_return_total);
                                info.className='receipt-refund-total';
                                info.append(t('lang_return_amount','Return amount'),value);
                                detail.append(info);
                            }
                            const needle=term.normalize().toLowerCase();
                            const exactCode=line=>needle && line.codes?.find(code=>code.normalize().toLowerCase()===needle);
                            const currentExact=record.lines.some(exactCode);
                            const returnedExact=record.returned_matches?.some(exactCode);
                            const matches=value=>!currentExact && !returnedExact &&
                                value.normalize().toLowerCase().includes(needle);
                            const renderLine=line=>{
                                const row=document.createElement('div');
                                const product=document.createElement('bdi');
                                product.textContent=line.name || '—';
                                const code=exactCode(line) || (term && line.codes?.find(matches));
                                if(term && (code || matches(product.textContent)))row.dataset.match='';
                                const label=document.createElement('span');
                                if(line.quantity!=null){
                                    appendQuantity(label,line,qty.format);
                                    label.append(' × ');
                                }
                                label.append(product);
                                if(code){
                                    const identifier=document.createElement('bdi');
                                    identifier.textContent=code;
                                    label.append(' · ',identifier);
                                }
                                const discount=lineDiscountText(line,value=>amount(record,value),t,locale);
                                if(discount){
                                    const note=document.createElement('span');
                                    note.className='receipt-line-discount';
                                    const value=document.createElement('bdi');
                                    value.textContent=discount;
                                    note.append(t('lang_discount_title','Discount')+' · ',value);
                                    label.append(note);
                                }
                                row.className='receipt-line';
                                row.append(label);
                                if(Number.isFinite(line.amount)){
                                    const total=document.createElement('bdi');
                                    total.className='receipt-line-amount';
                                    total.textContent=amount(record,line.amount);
                                    total.title=t('lang_line_total','Line total');
                                    row.append(total);
                                }
                                return row;
                            };
                            if(returned && record.returned_matches?.length){
                                const past=document.createElement('div');
                                past.className='receipt-returned';
                                const heading=document.createElement('strong');
                                heading.textContent=t('lang_refunded','Refunded');
                                past.append(heading,refundGroups(record.returned_matches,renderLine,t,count,locale,fresh.receiptZone));
                                detail.append(past);
                            }
                            if(returned && !full && record.lines.length){
                                const currentLabel=document.createElement('strong');
                                currentLabel.textContent=t('lang_current','Current');
                                detail.append(currentLabel);
                            }
                            if(!full)detail.append(...record.lines.map(renderLine));
                            let disclosure=null;
                            if(returned && !term && record.return_history?.length){
                                const history=document.createElement('details');
                                disclosure=history;
                                history.className='receipt-history';
                                const label=document.createElement('summary');
                                const events=new Set(record.return_history.map(line=>line.event));
                                label.textContent=t('lang_modern_prior_returns','Previous refunds')+' · '+count.format(events.size);
                                history.append(label);
                                history.ontoggle=()=>{
                                    if(!history.open || !history.isConnected || !dialog.open || detail.hidden)return;
                                    if(!history.querySelector('.receipt-events'))
                                        history.append(refundGroups(record.return_history,renderLine,t,count,locale,fresh.receiptZone,
                                            value=>amount(record,value)));
                                    revealHistory(history);
                                };
                                detail.append(history);
                            }
                            const read=!returned && paymentFor?.(record);
                            let actions;
                            if(read){
                                const active=()=>seq===request && version===current && dialog.open;
                                const copy=previewCopy && document.createElement('button');
                                if(copy){
                                    copy.type='button';
                                    copy.className='preview-copy';
                                    copy.setAttribute('aria-haspopup','dialog');
                                    copy.textContent=t('lang_receipt_preview','Receipt preview');
                                    copy.onclick=()=>{if(active())previewCopy(record,denied);};
                                    if(record.counterCopy===true){
                                        actions=document.createElement('div');
                                        actions.className='receipt-row-actions';
                                        actions.append(copy);
                                        detail.prepend(actions);
                                    }
                                }
                                // Older servers signal copy availability only after a tender read.
                                disclosure=paymentDetails(read,t,value=>amount(record,value),active,denied,
                                    record.counterCopy===undefined && copy,
                                    correctTender && (options=>correctTender({...options,dialog,record})),locale);
                                detail.append(disclosure);
                            }
                            const reveal=()=>{
                                // Keep the bill in sight when jumping to a match deep in a long sale.
                                if(term)li.classList.toggle('pin-bill',button.offsetHeight*4<=rows.clientHeight);
                                if(document.activeElement===button)
                                    (detail.querySelector('[data-match]') || detail.firstElementChild)?.scrollIntoView({block:'nearest'});
                            };
                            reveal();
                            if(full)return;
                            // A failed optional return check never hides a readable receipt.
                            if(returnAction){
                                // A returned scan must never point at a different remaining
                                // product just because its barcode has the same prefix.
                                const start=await returnAction(record,returnedExact && !currentExact?'':term).catch(()=>null);
                                if(!start || seq!==request || version!==current || !dialog.open)return;
                                const action=document.createElement('button');
                                action.type='button';
                                action.className='return-items';
                                action.setAttribute('aria-haspopup','dialog');
                                action.textContent=t('lang_modern_return_items','Return items');
                                action.onclick=start;
                                if(actions)actions.prepend(action);
                                else detail.insertBefore(action,disclosure);
                            }
                        }catch(reason){
                            if(!dialog.open || version!==current || denied(reason) || seq!==request)return;
                            const message=document.createElement('bdi');
                            message.textContent=t('lang_sales_history_unavailable','Sales history unavailable.');
                            const retry=document.createElement('button');
                            retry.type='button';
                            retry.textContent=t('lang_retry','Retry');
                            retry.onclick=()=>{
                                button.focus({preventScroll:true});
                                expand();
                            };
                            detail.replaceChildren(message,retry);
                            if(document.activeElement===button || document.activeElement===document.body)
                                retry.scrollIntoView({block:'nearest'});
                        }
                    }
                    button.onclick=()=>{
                        if(detail.hidden)return expand();
                        ++request;
                        detail.hidden=true;
                        detail.replaceChildren();
                        button.setAttribute('aria-expanded','false');
                    };
                    li.append(detail);
                }
                li.prepend(button);
                list.append(li);
            }
            const totals=result.summary?
                [t('lang_picker_paid_sales',t('lang_paid','Paid sales'))+' '+count.format(result.summary.count),
                    ...result.summary.currencies.map(group=>amount(group,group.total))]:
                [t('lang_picker_totals_unavailable',t('lang_totals','Totals')+' · '+t('lang_unavailable','Unavailable'))];
            if(result.total){
                // Isolate currency and time zone so the bidi algorithm cannot
                // insert a Latin zone name between a number and its ISO code.
                const summary=[t('lang_modern_receipts',t('lang_rgrp_sales','Receipts'))+' · '+count.format(result.total),
                    ...totals,result.receiptZone];
                status.replaceChildren();
                for(const text of summary){
                    const part=document.createElement('bdi');
                    part.textContent=text;
                    if(status.childNodes.length)status.append('  ·  ');
                    status.append(part);
                }
            }else status.textContent=t('lang_receipt_no_matches',
                t('lang_no_entries_match_these_filters','No matching receipts. Try fewer filters.'));
            if([...result.list,...(result.summary?.currencies||[])].some(r=>!r.currencyCode&&!r.currencySymbol))
                get('small').textContent=t('lang_receipt_unspecified_currency','* '+t('lang_currency','Currency')+' · '+t('lang_unavailable','Unavailable'));
            liveResults=live && result.list.length>0;
            rows.replaceChildren(list);
            page=target;
            footer.hidden=result.total_pages<=1;
            prev.disabled=page<=1;
            next.disabled=page>=result.total_pages;
            get('footer bdi').textContent=count.format(page)+' / '+count.format(result.total_pages);
            if(!result.list.length && page>1)return query(1,restore,requestedRow);
            if(requestedRow && document.activeElement===searchField)
                rowAt(Math.min(requestedRow,rows.children.length)-1)?.focus();
            return current;
        }catch(reason){
            if(!dialog.open||version!==current||denied(reason))return;
            retryPage=target;
            status.textContent='';
            error.textContent=t('lang_sales_history_unavailable','Sales history unavailable.');
            get('.primary').textContent=t('lang_retry','Retry');
            if(document.activeElement===status || document.activeElement===document.body)
                get('.primary').focus();
        }finally{
            if(dialog.open && version===current){
                requestedRow=0;
                rows.removeAttribute('aria-busy');
            }
        }
    }
    function revealHistory(history){
        if(!dialog.open || !history?.open || !history.isConnected ||
            document.activeElement!==history.firstElementChild)return;
        // Resizing can move expanded amounts below the fold while focus stays on the summary.
        const available=Math.min(dialog.clientHeight-get('h2').parentElement.offsetHeight-32,rows.clientHeight);
        const target=history.offsetHeight<=available?history:history.querySelector('.receipt-event');
        target?.scrollIntoView({block:'nearest'});
    }
    on(window,'resize',()=>{
        if(dialog.open && rows.contains(document.activeElement))
            revealHistory(document.activeElement.closest('.receipt-history'));
    });
    on(trigger,'click',()=>{
        form.hidden=false;
        composing=false;
        searchField=fields.number;
        form.reset();
        more.open=!!lookup && window.matchMedia('(min-width:541px)').matches;
        updateSummary();
        fields.number.value=lookup?.querySelector('input').value.trim() || '';
        dialog.showModal();
        fields.number.focus();
        query(1);
    });
    on(get('button'),'click',()=>dialog.close());
    on(dialog,'close',()=>{if(!dialog.open){form.reset();resetResults();}});
    // Keep typing and scanner bursts in the field. Only an explicit key moves
    // focus to a result. A new edit invalidates both queued and in-flight reads.
    function edit(event){
        resetResults();
        if(!more.open)updateSummary();
        if(composing || event.isComposing || !textFields.includes(event.target))return;
        searchTimer=setTimeout(()=>{
            if(dialog.open && dialog.isConnected && !form.hidden)void query(1,undefined,0,true);
        },300);
    }
    on(form,'compositionstart',()=>{composing=true;resetResults();});
    on(form,'compositionend',event=>{composing=false;edit(event);});
    on(form,'input',edit);
    on(get('form button'),'click',()=>{form.reset();updateSummary();query(1);});
    // Editing a filter clears the failed page in resetResults. Retrying
    // unchanged filters must resume the page the cashier asked for.
    function searchRows(target,position=1){
        if(searchField===fields.product && !more.open)searchField=fields.number;
        searchField.focus({preventScroll:true});
        if(rows.hasAttribute('aria-busy'))requestedRow=position;
        else void query(target,undefined,position);
    }
    on(form,'submit',event=>{
        event.preventDefault();
        if(composing || event.isComposing)return;
        if(liveResults && textFields.includes(document.activeElement)){
            rowAt(0)?.focus();
            return;
        }
        searchRows(retryPage??1);
    });
    on(fields.sort,'change',()=>query(1));
    on(prev,'click',()=>searchRows(page-1));
    on(next,'click',()=>searchRows(page+1));
    on(dialog,'keydown',event=>{
        if(previewCopy && receiptPrintKey(event)){
            // Keep the whole list out of the browser's print dialog. A held key
            // must never carry over into dispatch in the newly opened preview.
            event.preventDefault();
            const sale=copies.get(event.target);
            if(sale && !event.repeat && !form.hidden && rows.contains(event.target))previewCopy(sale,denied);
            return;
        }
        if(event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey || form.hidden)return;
        const field=textFields.includes(event.target);
        const item=event.target.closest('li > button');
        const key=event.key;
        // Leave dates, sorting and nested return or retry buttons alone.
        if(key==='PageDown' || key==='PageUp'){
            const forward=key==='PageDown';
            if(footer.hidden || (!item && !field && !footer.contains(event.target)) ||
                (forward?next:prev).disabled)return;
            event.preventDefault();
            if(!event.repeat)searchRows(page+(forward?1:-1),
                item?Array.from(rows.children).indexOf(item.parentElement)+1:1);
        }else if(key==='ArrowDown' && field){
            event.preventDefault();
            if(rows.children.length)rowAt(0).focus();
            // Paging parks focus here during the read. A held arrow must
            // not queue extra movement past the first receipt on arrival.
            else if(!event.repeat || !rows.hasAttribute('aria-busy'))searchRows(retryPage??1,requestedRow+1);
        }else if(key==='ArrowUp' && field && requestedRow){
            event.preventDefault();
            requestedRow--;
        }else if(item && (key==='Home' || key==='End')){
            event.preventDefault();
            rowAt(key==='Home'?0:rows.children.length-1)?.focus();
        }else if(item && (key==='ArrowUp' || key==='ArrowDown')){
            event.preventDefault();
            const row=item.parentElement;
            if(key==='ArrowUp')(row.previousElementSibling?.firstElementChild || (searchField===fields.product && !more.open?get('summary'):searchField)).focus();
            else if(row.nextElementSibling)row.nextElementSibling.firstElementChild.focus();
            else if(!event.repeat && !footer.hidden && !next.disabled)searchRows(page+1);
        }
    });
    return {trigger,dialog,async refresh(id){
        if(!dialog.open)return;
        const top=dialog.scrollTop,offset=rows.scrollTop;
        const completed=await query(page,id);
        // An old refresh must never move scroll or focus after a new search,
        // a close/reopen or the cashier moving into another control.
        if(!dialog.open || completed!==version ||
            (document.activeElement!==document.body && document.activeElement!==dialog &&
             document.activeElement!==status))return;
        dialog.scrollTop=top;
        rows.scrollTop=offset;
        (get('[data-restore]')||status).focus({preventScroll:true});
    }};
}
