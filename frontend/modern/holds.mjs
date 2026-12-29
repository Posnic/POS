import { lineDiscountText } from './line-discount.mjs';
import { historyCustomer } from './customer.mjs';
import { mountLineFinder } from './line-finder.mjs';
import { rowTarget } from './row-navigation.mjs';
import { chargeTotal } from './charges.mjs';
import { tipLabel } from './tips.mjs';
import { holdLabels } from './hold.labels.mjs';
import { mountClearParked } from './clear-parked.mjs';
import { readQuantity } from './quantity.mjs';

// Park through the normal sale service. A hold owns its own retry identity.
export function mountHolds(root,{notes,unfinishedSearch,showPaymentStatus,offerCollection,recoveredReceipt,cashRecovery,amounts,scaleMoney,cashCount,loadDenominations,signal,t=(_,fallback)=>fallback,seller,sellerLabel,on,recoverShift,hold,parked,previewHold,reviewCounts,resumeClassic,parkedZone,reviewClear,clearParked,reviewHold,cancelHold,settleHold,money,locale,currency,digits,customerLabel,refreshPrices,current,busy,refresh,saved,stopChangedMeasurement}){
    const words=holdLabels(t);
    const get=selector=>root.querySelector(selector);
    get('.cart-heading h1').insertAdjacentHTML('afterend',
        '<button id="parked" aria-haspopup="dialog">Parked</button>');
    const list=document.createElement('dialog');
    list.id='parked-list';
    list.setAttribute('aria-labelledby','parked-title');
    list.innerHTML=`
        <h2 id="parked-title">Parked sales</h2>
        <p></p>
        <input type="search" maxlength="120" autocomplete="off" autofocus dir="auto"><p aria-live="polite"></p><div></div>
        <footer><button id="more-parked" hidden></button><button id="close-parked">Back</button><button id="reload-parked">Refresh</button></footer>`;
    const open=get('#parked'), search=list.querySelector('input');
    // Native placeholders truncate the last search targets on small tills.
    const hint=document.createElement('span');
    hint.className='parked-search-hint';
    hint.setAttribute('aria-hidden','true');
    hint.textContent=[t('lang_customer','Customer'),t('lang_invoice','Invoice'),t('lang_item','Item'),'SKU',t('lang_barcode_title','Barcode')].join(' · ');
    search.placeholder=' ';
    search.setAttribute('aria-label',t('lang_search','Search')+' · '+hint.textContent);
    search.after(hint);
    list.querySelectorAll('p,h2').forEach(node=>node.dir='auto');
    root.append(list);
    get('#close-parked').textContent=t('lang_back_title','Back');
    let timer;
    get('#parked-title').textContent=t('lang_parked_title','Parked');
    const reload=get('#reload-parked');
    reload.title=t('lang_refresh','Refresh');
    reload.setAttribute('aria-label',reload.title);
    reload.innerHTML='<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10a8 8 0 1 0-1 7M20 4v6h-6"/></svg><span></span>';
    reload.lastElementChild.textContent=reload.title;
    if(previewHold && !reviewHold)list.querySelector('p').textContent='↑ ↓   ·   '+t('lang_enter','Enter')+'   ·   '+t('lang_ask_review_sale','Review sale');
    else if(reviewHold)list.querySelector('p').textContent=t('lang_hold_choose','Choose a sale to review its items and amount due.');
    else list.querySelector('p').textContent=t('lang_resume_this_sale','Resume this sale')+' · '+t('lang_modern_keys_classic','Classic');
    const rows=list.querySelector('div'), message=list.querySelector('[aria-live]');
    // Use the outlet clock even when the operator works from another zone.
    const format=zone=>new Intl.DateTimeFormat(locale,{timeZone:zone,year:'numeric',month:'short',
        day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
    let date;
    try{date=format(parkedZone || 'UTC');}catch{date=format('UTC');}
    function parkedTime(value){
        const time=new Date(value);
        return value && Number.isFinite(+time)?date.format(time):'';
    }
    const more=get('#more-parked');
    more.textContent=t('lang_load_more','Load more');
    const ordinaryHint=list.querySelector('p').textContent;
    const unspecified=t('lang_receipt_unspecified_currency','* No currency was recorded for this amount.');
    const formats=new Map();
    function parkedMoney({currencyCode:code,currencyDigits:places}){
        if(code===undefined || (code===currency && places===digits))return money;
        const key=code+'-'+places;
        if(!formats.has(key)){
            const format=new Intl.NumberFormat(locale,{
                ...(code?{style:'currency',currency:code,currencyDisplay:'code'}:{}),
                minimumFractionDigits:places??0,maximumFractionDigits:places??4
            });
            formats.set(key,code?format.format:value=>format.format(value)+'*');
        }
        return formats.get(key);
    }
    function showing(count){
        return t('lang_showing','Showing')+' '+counts.format(count)+
            (rows.querySelector('[data-unspecified]')?' · '+unspecified:'');
    }
    const counts=new Intl.NumberFormat(locale);
    const finish=t('lang_ask_finish_cart','Finish or hold the current sale before starting this basket.');
    let focusFirst=false,searchFailed=false;
    on(search,'blur',()=>{focusFirst=false;});
    let sequence=0,cursor,activeBasket=false,inspectOnly=false;
    const clearing=reviewClear && clearParked && mountClearParked(root,list,{
        t,on,reviewClear,clearParked,busy,locale,
        invalidate:()=>++sequence,
        refresh:async notice=>{
            await load();
            if(list.open)message.textContent=notice+' '+message.textContent;
        },
    });
    async function load(before){
        clearTimeout(timer);
        timer=undefined;
        if(!list.open || !list.isConnected)return;
        const version=++sequence;
        searchFailed=false;
        clearing?.(false);
        reload.disabled=true;
        more.setAttribute('aria-disabled','true');
        if(!before){
            cursor=undefined;
            more.hidden=true;
            rows.replaceChildren();
        }
        message.textContent=t('lang_loading_3','Loading…');
        try{
            const result=await parked(search.value.trim(),before);
            const {rows:entries,next}=Array.isArray(result)?{rows:result}:result;
            if(sequence!==version || !list.open)return;
            const start=rows.childElementCount;
            const count=start+entries.length;
            cursor=next;
            const focusNext=before && document.activeElement===more;
            more.hidden=!next;
            list.querySelector('p').hidden=!count;
            clearing?.(count>0 && !search.value.trim());
            for(const entry of entries){
                const button=document.createElement('button');
                button.type='button';
                // Keep the amount aligned with the till, even for a customer
                // whose name runs in the opposite direction to the interface.
                const buyer=document.createElement('bdi'),amount=document.createElement('bdi');
                buyer.textContent=historyCustomer(entry,t);
                amount.textContent=parkedMoney(entry)(entry.total_amount);
                if(entry.currencyCode==='')amount.dataset.unspecified='';
                amount.className='parked-amount';
                const detail=document.createElement('small');
                for(const value of [entry.sales_id,parkedTime(entry.parked_at)].filter(Boolean)){
                    const part=document.createElement('bdi');
                    part.textContent=value;
                    if(detail.childElementCount)detail.append(' · ');
                    detail.append(part);
                }
                if(Number.isSafeInteger(entry.number_of_items) && entry.number_of_items>=0){
                    const count=document.createElement('bdi');
                    count.textContent=entry.number_of_items?t('lang_items','Items')+' '+counts.format(entry.number_of_items):
                        t('lang_no_items','No items');
                    if(detail.childElementCount)detail.append(' · ');
                    detail.append(count);
                }
                if(entry.matched_item){
                    const match=document.createElement('bdi');
                    match.className='parked-match';
                    match.textContent=entry.matched_item;
                    if(entry.matched_code){
                        const code=document.createElement('bdi');
                        code.textContent=entry.matched_code;
                        match.append(' · ',code);
                    }
                    detail.append(document.createElement('br'),match);
                }
                button.append(buyer,detail,amount);
                if((previewHold && !reviewHold) || inspectOnly || pendingCash.has(entry.sales_document_id)){
                    button.setAttribute('aria-haspopup','dialog');
                    button.onclick=()=>inspectHold(entry.sales_document_id,button,entry.matched_item,entry.matched_code);
                }else button.onclick=()=>{
                    if(!button.isConnected || !rows.contains(button))return;
                    if(pendingCash.has(entry.sales_document_id))inspectHold(entry.sales_document_id,button);
                    else resume(entry.sales_document_id);
                };
                const row=document.createElement('div');
                row.className='parked-entry';
                row.append(button);
                rows.append(row);
            }
            message.textContent=count?showing(count):search.value.trim()?t('lang_no_matches','No matches.'):words.empty;
            if(focusFirst && document.activeElement===search && !before){
                rows.firstElementChild?.firstElementChild.focus();
            }else if(focusNext){
                (rows.children[start]?.firstElementChild || rows.lastElementChild?.firstElementChild || search).focus();
            }
        }catch{
            if(sequence===version && list.open){
                // A failed extra page still has its own More action.
                searchFailed=!before;
                list.querySelector('p').hidden=true;
                message.textContent=words.load_failed+(searchFailed?' · '+t('lang_enter','Enter')+' ↵':'');
            }
        }finally{
            if(sequence===version){
                focusFirst=false;
                reload.disabled=false;
                more.removeAttribute('aria-disabled');
            }
        }
    }
    on(open,'click',()=>{
        if(open.disabled || list.open)return;
        // A list opened to check another order stays read-only for its lifetime.
        inspectOnly=activeBasket;
        list.querySelector('p').textContent=inspectOnly?t('lang_read_only','Read only')+' · '+finish:ordinaryHint;
        focusFirst=false;
        search.value='';
        readPendingCash();
        list.showModal();
        search.focus();
        load();
    });
    on(list,'close',()=>{
        if(list.open)return;
        clearTimeout(timer);
        // A collapsed More menu cannot receive focus after a lookup.
        if(inspectOnly && !root.querySelector('dialog[open]') && open.closest('details:not([open])')){
            get('#product-query')?.focus({preventScroll:true});
        }
    });
    on(search,'input',()=>{
        focusFirst=false;
        searchFailed=false;
        list.querySelector('p').hidden=true;
        ++sequence;
        clearTimeout(timer);
        rows.replaceChildren();
        more.hidden=true;
        cursor=undefined;
        clearing?.(false);
        reload.disabled=true;
        message.textContent=t('lang_loading_3','Loading…');
        timer=setTimeout(load,180);
    });
    on(list,'keydown',e=>{
        if(e.isComposing || e.altKey || e.ctrlKey || e.metaKey)return;
        const row=e.target.closest('.parked-entry');
        const index=Array.prototype.indexOf.call(rows.children,row);
        if(e.key==='Enter' && e.repeat){
            e.preventDefault();
            return;
        }
        if(e.target===more && (e.key==='ArrowUp' || e.key==='PageUp')){
            e.preventDefault();
            rows.lastElementChild?.firstElementChild.focus();
            return;
        }
        if(e.target!==search && index<0)return;
        if(e.target===search){
            // Remember only the intent to focus for this query. Never open a
            // hold on a delayed response, or move focus after the user leaves.
            focusFirst=false;
            if(['Enter','ArrowDown','PageDown'].includes(e.key)){
                e.preventDefault();
                if(rows.childElementCount)rows.firstElementChild.firstElementChild.focus();
                else if(e.key==='Enter' && (timer!==undefined || searchFailed)){
                    // Flush a pending search or retry it once. A second Enter
                    // during the request must never open a result or send again.
                    focusFirst=true;
                    void load();
                }else focusFirst=reload.disabled;
            }
            return;
        }
        if(!['Home','End','PageUp','PageDown','ArrowUp','ArrowDown'].includes(e.key))return;
        e.preventDefault();
        const target=rowTarget(row,e.key);
        const upward=['PageUp','ArrowUp','Home'].includes(e.key);
        const edge=e.key==='Home' || e.key==='End';
        if(target!==row || edge)target.firstElementChild.focus();
        else if(upward)search.focus();
        else if(!more.hidden)more.focus();
    });
    on(get('#close-parked'),'click',()=>list.close());
    on(reload,'click',()=>{
        search.focus();
        load();
    });
    on(more,'click',()=>{if(cursor && !reload.disabled && !more.hidden)load(cursor);});
    if(!hold)return (_disabled,dirty)=>{open.disabled=dirty;};
    const review=get('#review');
    const actions=document.createElement('div');
    actions.className='checkout-actions';
    review.before(actions);
    actions.innerHTML='<button id="hold-sale" aria-haspopup="dialog" disabled>Hold</button>';
    actions.append(review);
    const panel=document.createElement('dialog');
    panel.id='park-cart';
    panel.setAttribute('aria-labelledby','park-title');
    panel.innerHTML=`
        <h2 id="park-title">Hold sale</h2>
        <p id="hold-buyer"></p><dl><dt>Total</dt><dd></dd></dl>
        <p id="hold-help"></p><div id="hold-adjustments"></div><p role="alert"></p>
        <footer><button id="stay">Back</button><button class="primary" id="park-confirm">Hold sale</button></footer>`;
    panel.querySelectorAll('p,h2').forEach(node=>node.dir='auto');
    root.append(panel);
    const park=get('#hold-sale'), back=get('#stay'), confirm=get('#park-confirm');
    const error=panel.querySelector('[role=alert]'), help=get('#hold-help');
    const holdLabel=t('lang_hold_sale','Hold sale');
    back.textContent=get('#close-parked').textContent;
    get('#park-title').textContent=holdLabel;
    panel.querySelector('dt').textContent=t('lang_total','Total');
    let attempt, saving=false, unknown=false;
    on(park,'click',()=>{
        const quote=current();
        if(!quote || saving || unknown || unfinishedSearch?.() || (seller && !seller.valid())) return;
        const {draft,total,pricing}=quote;
        // Show only adjustments on this draft. A review opens the existing
        // editor and never strips a discount or submits the sale.
        const adjustments=get('#hold-adjustments');
        adjustments.replaceChildren();
        const blockers=[
            [draft.coupon_code,'coupon',t('lang_coupon','Coupon'),draft.coupon_code,draft.coupon_code && money(-draft.coupon_expected_discount)],
            [draft.redeem_points,'points',t('lang_points','Points'),draft.redeem_points,draft.redeem_points && money(-draft.loyalty_expected_value)],
            [draft.charges?.length,'charges',t('lang_additional_charges','Additional charges'),draft.charges?.length && money(chargeTotal(draft.charges))],
            [draft.tip_amount,'staff-tip',tipLabel(t,draft.tip_in_total),draft.tip_amount && money(draft.tip_amount)]
        ].filter(([present])=>present);
        const reviewHelp=/^en(-|$)/i.test(locale || 'en')?'Remove these adjustments before holding the sale.':
            t('lang_remove','Remove')+' · '+t('lang_rd_required','Required');
        const prerequisite=notes?.conflict(true) || (draft.create_customer_on_save?
            t('lang_hold_save_buyer','Save the customer separately before holding this cart.'):'');
        const issue=prerequisite || (blockers.length?reviewHelp:
            pricing.discountPolicy?.needsApproval?t('lang_hold_remove_discount','Remove the discount requiring approval before holding.'):
            total===0?t('lang_hold_zero','Review this zero-total sale before completing it.'):'');
        if(blockers.length && !prerequisite){
            for(const [,id,label,...values] of blockers){
                const button=document.createElement('button');
                button.type='button';
                button.setAttribute('aria-haspopup','dialog');
                const caption=document.createElement('span');
                caption.textContent=label;
                for(const value of values.filter(Boolean)){
                    const detail=document.createElement('bdi');
                    detail.textContent=value;
                    caption.append(' · ',detail);
                }
                const edit=document.createElement('span');
                edit.textContent=t('lang_action_edit','Edit');
                button.append(caption,edit);
                button.onclick=()=>{
                    if(saving || unknown || !panel.open)return;
                    const target=get('#'+id);
                    if(current()!==quote || !target || target.disabled || target.hidden){
                        error.textContent=t('lang_hold_cart_changed','Cart changed. Go back and review it.');
                        return;
                    }
                    panel.close();
                    target.focus();
                    target.click();
                };
                adjustments.append(button);
            }
        }
        get('#hold-buyer').textContent=[customerLabel(),sellerLabel?.(seller?.label())].filter(Boolean).join(' · ');
        panel.querySelector('dd').textContent=money(total);
        help.hidden=false;
        help.textContent=issue || words.reserve;
        confirm.hidden=!!issue;
        confirm.textContent=holdLabel;
        error.textContent='';
        const note=get('#discount-note').value.trim();
        attempt=issue?undefined:{quote,key:crypto.randomUUID(),draft:{...draft,...notes?.fields(),...(seller?{salesperson_code:seller.value()}:{}),...(note?{discount_description:note}:{})}};
        panel.showModal();
        if(!issue)confirm.focus();
        else adjustments.firstElementChild?.focus();
    });
    on(back,'click',()=>panel.close());
    // Repeated Escape can produce a non-cancelable native close request.
    on(panel,'keydown',e=>{
        if(e.key==='Escape' && (saving || unknown))e.preventDefault();
    });
    on(panel,'cancel',e=>{if(saving || unknown)e.preventDefault();});
    on(confirm,'click',async()=>{
        if(saving || confirm.hidden || !attempt) return;
        const {quote,draft,key}=attempt;
        if(!unknown && current()!==quote){
            error.textContent=t('lang_hold_cart_changed','Cart changed. Go back and review it.');
            return;
        }
        panel.setAttribute('closedby','none');
        saving=confirm.disabled=back.disabled=true;
        busy(true,unknown);
        try{
            const result=await hold(draft,quote.total,key,quote.pricing.items);
            unknown=false;
            attempt=null;
            panel.close();
            saved([words.saved,money(quote.total),words.unpaid,
                result?.register_review_required?t('lang_hold_register_check','Check the register entry.'):''].filter(Boolean).join(' · '));
        }catch(cause){
            unknown=!!cause.uncertain || (unknown && cause.response?.data?.submission_outcome!=='not_saved');
            if(unknown){
                help.hidden=true;
                confirm.textContent=words.retry;
                error.textContent=words.unknown;
            }else{
                error.textContent=cause.message;
                if(cause.response?.data?.submission_outcome==='not_saved'){
                    help.hidden=confirm.hidden=true;
                    if(cause.response.data.code==='measurement_review' && stopChangedMeasurement){
                        attempt=null;
                        panel.close();
                        stopChangedMeasurement(cause.response.data);
                        return;
                    }
                    if(cause.response.data.code==='hold_stock_short')
                        error.textContent=t('lang_hold_stock_short','Stock changed. Go back and check the quantities. No sale was held.');
                    await refresh();
                }
            }
        }finally{
            saving=confirm.disabled=false;
            if(!unknown)panel.removeAttribute('closedby');
            back.disabled=unknown;
            busy(false,unknown);
            if(panel.open)(confirm.hidden?back:confirm).focus();
        }
    });
    const detail=document.createElement('dialog');
    detail.id='resume-hold';
    detail.setAttribute('aria-labelledby','resume-title');
    detail.innerHTML=`
        <div class="held-heading">
          <div><h2 id="resume-title">Resume sale</h2><p id="held-customer"></p>
          <small id="held-time" hidden></small></div>
          <button type="button" id="adjust-held">Change quantities</button>
        </div>
        <p id="held-note" hidden><strong></strong> <bdi></bdi></p>
        <button id="compare-held" type="button" aria-haspopup="dialog" hidden></button>
        <ul></ul>
        <form id="held-quantities" hidden><div></div>
        <footer><button type="button" id="cancel-held-edit">Cancel</button>
        <button type="submit" class="primary">Review changes</button></footer></form>
        <dl><dt>Cash due</dt><dd></dd></dl>
        <section id="held-tender" hidden>
            <label for="held-given"></label>
            <input id="held-given" inputmode="decimal" autocomplete="off" aria-describedby="held-change">
            <output id="held-change" for="held-given" aria-live="polite"></output>
        </section>
        <p id="resume-help"></p><p id="held-alert" role="alert"></p>
        <footer><button id="leave-hold">Back</button><button id="edit-held">Edit in Classic</button>
        <button id="collect-held" class="primary">Confirm cash</button></footer>
        <button id="cancel-parked" hidden></button>
        <footer id="cancel-parked-actions" hidden><button id="keep-parked-sale"></button>
        <button id="release-parked" class="primary"></button></footer>`;
    detail.querySelectorAll('p,h2').forEach(node=>node.dir='auto');
    root.append(detail);

    const leave=get('#leave-hold'), edit=get('#edit-held'), collect=get('#collect-held');
    const adjust=get('#adjust-held'), form=get('#held-quantities'), alert=detail.querySelector('[role=alert]');
    const reviewChanges=t('lang_review_changes','Review changes');
    const previousTotal=()=>t('lang_invoice_previous_total','Previous total')+' · '+money(original.total);
    adjust.textContent=t('lang_modern_keys_quantity','Edit quantity');
    edit.textContent=t('lang_hold_classic_edit','Edit in Classic');
    get('#cancel-held-edit').textContent=t('lang_cancel','Cancel');
    form.querySelector('[type=submit]').textContent=reviewChanges;
    const quantityText=new Intl.NumberFormat(locale,{maximumFractionDigits:3,useGrouping:false});
    const cancel=get('#cancel-parked'), cancelActions=get('#cancel-parked-actions');
    const keep=get('#keep-parked-sale'), release=get('#release-parked');
    const checkLabel=t('lang_hold_release_check','Check cancellation');
    const pendingLabel=t('lang_hold_release_pending','Cancellation unconfirmed. Do not take payment. Check with the till that parked this sale.');
    cancel.textContent=t('lang_hold_cancel_action','Cancel hold');
    let chosen,original;
    // One refused preview, in memory only for this visit to Parked. It is
    // never a payment request. Uncertain submissions use cashRecovery.
    const sellerHelp=t('lang_choose_a_valid_salesperson_before_payment','Choose a valid salesperson before payment.');
    const measurementHelp=()=>[
        t('lang_hold_unit_changed','Selling unit changed.'),
        t('lang_payment','PAYMENT')+' · '+t('lang_not_saved','Not saved'),
        t('lang_hold_verify_cash','Check any cash already received.')
    ].join(' ');
    let refused;
    on(list,'close',()=>{refused=undefined;});
    const tender=get('#held-tender'),given=get('#held-given'),feedback=get('#held-change');
    tender.querySelector('label').textContent=t('lang_cash_received','Cash received');
    const count=cashRecovery && loadDenominations && cashCount?.({
        given,on,amounts,scaleMoney,money,load:loadDenominations,t,dialog:detail,
        host:tender,id:'held-count',confirm:'#collect-held',feedback:'held-change'
    });
    if(count)on(signal,'abort',count.dispose);
    const changeLabel=t('lang_captain_change_to_return','Change to return');
    function checkTender(){
        if(tender.hidden || !chosen || saving)return false;
        const change=amounts.change(given.value,chosen.info.total);
        const counting=count?.awaitingCount();
        collect.disabled=!!counting || change===null || change<0;
        given.setAttribute('aria-invalid',String(collect.disabled && !counting));
        feedback.textContent=counting?'':change===null?count?.error() || t('lang_enter_a_valid_amount','Enter a valid amount.'):
            change<0?t('lang_balance_due_2','Balance due')+' · '+money(-change):
            change>0?changeLabel+' · '+money(change):t('lang_exact_amount','Exact amount');
        return !collect.disabled;
    }
    if(count)on(detail.querySelector('#held-count'),'toggle',checkTender);
    on(given,'input',checkTender);
    on(given,'focus',()=>given.select());
    on(given,'keydown',event=>{
        if(event.key!=='Enter' || event.isComposing || event.altKey || event.ctrlKey ||
            event.metaKey || event.shiftKey)return;
        event.preventDefault();
        if(!event.repeat && checkTender())collect.focus();
    });
    on(collect,'keydown',event=>{
        if(event.repeat && (event.key==='Enter' || event.key===' '))event.preventDefault();
    });
    const finder=mountLineFinder({dialog:detail,area:detail.querySelector('ul'),on,t,locale,
        prefix:'held',selector:'li',label:i=>chosen.info.items[i].item_name,codes:i=>chosen.info.items[i].codes});
    const quantity=new Intl.NumberFormat(locale,{maximumFractionDigits:3});
    function heldLine(line,formatAmount){
        const row=document.createElement('li');
        const product=document.createElement('span');
        const label=document.createElement('bdi');
        label.textContent=[quantity.format(line.item_quantity),line.item_unit,'×',line.item_name].filter(Boolean).join(' ');
        product.append(label);
        if(line.codes?.length){
            const codes=document.createElement('small');
            codes.className='held-codes';
            for(const value of line.codes){
                const code=document.createElement('bdi');
                code.textContent=value;
                codes.append(code);
            }
            product.append(codes);
        }
        const discount=lineDiscountText(line,formatAmount,t,locale);
        if(discount){
            const note=document.createElement('small'),value=document.createElement('bdi');
            note.className='held-discount';
            value.textContent=discount;
            note.append(t('lang_discount_title','Discount')+' · ',value);
            product.append(note);
        }
        row.append(product);
        if(Number.isFinite(line.total_amount)){
            const price=document.createElement('bdi');
            price.textContent=formatAmount(line.total_amount);
            row.append(price);
        }
        return row;
    }
    const compare=get('#compare-held');
    compare.textContent=reviewChanges;
    on(compare,'click',()=>{
        if(!detail.open || compare.hidden || saving || edit.hasAttribute('aria-busy') || !chosen.previous)return;
        const {previous,info}=chosen;
        const dialog=document.createElement('dialog');
        dialog.id='held-comparison';
        dialog.setAttribute('aria-labelledby','held-compare-title');
        dialog.innerHTML='<header><h2 id="held-compare-title"></h2><button type="button" autofocus></button></header><div tabindex="0"></div>';
        const close=dialog.querySelector('button');
        close.textContent=t('lang_close','Close');
        close.onclick=()=>dialog.close();
        const number=document.createElement('bdi');
        number.dir='ltr';
        number.textContent=info.number;
        dialog.querySelector('h2').append(reviewChanges,' ',number);
        // Compare complete snapshots as multisets. Repeated products need not
        // have unique names or codes. Never infer a replacement by position.
        function unmatched(left,right){
            if(left.currencyCode!==right.currencyCode || left.currencyDigits!==right.currencyDigits)return left.items;
            const counts=new Map();
            for(const line of right.items){
                const key=JSON.stringify(line);
                counts.set(key,(counts.get(key)||0)+1);
            }
            return left.items.filter(line=>{
                const key=JSON.stringify(line),count=counts.get(key);
                if(!count)return true;
                counts.set(key,count-1);
                return false;
            });
        }
        const before=unmatched(previous,info),after=unmatched(info,previous);
        function side(sale,title,items){
            const column=document.createElement('section'),format=parkedMoney(sale);
            const append=(tag,value)=>{
                const node=document.createElement(tag);
                node.textContent=value;
                column.append(node);
                return node;
            };
            const heading=append('h3',title);
            const amount=document.createElement('bdi');
            amount.textContent=format(sale.total);
            heading.append(amount);
            if(sale.orderDiscount>0){
                append('strong',discountLabel.textContent);
                append('bdi',format(-sale.orderDiscount));
            }
            if(previous.customer!==info.customer){
                append('strong',t('lang_customer','Customer'));
                append('bdi',sale.customer||'—');
            }
            if(previous.salesperson!==info.salesperson){
                append('strong',t('lang_salesperson','Salesperson'));
                append('bdi',sale.salesperson||'—');
            }
            if(previous.note!==info.note){
                append('strong',t('lang_saledescription_title','Sale note'));
                append('bdi',sale.note||'—');
            }
            if(before.length || after.length){
                append('strong',t('lang_items_changed','Changed items'));
                if(items.length)append('ul','').append(...items.map(line=>heldLine(line,format)));
                else append('bdi','—');
            }
            dialog.querySelector('div').append(column);
        }
        side(previous,t('lang_previous','Previous'),before);
        side(info,t('lang_current','Current'),after);
        const selected=chosen;
        dialog.onclose=()=>{
            dialog.remove();
            if(selected===chosen && chosen.recheckCash && detail.open && !tender.hidden &&
                !given.value && document.activeElement===compare)given.focus();
        };
        root.append(dialog);
        dialog.showModal();
    });
    const totalLabel=detail.querySelector('dt'), totalValue=detail.querySelector('dd');
    const discountLabel=document.createElement('dt'), discountValue=document.createElement('dd');
    discountLabel.textContent=t('lang_modern_order_discount',t('lang_discount_title','Order discount'));
    discountValue.id='held-order-discount';
    function present(info){
        compare.hidden=true;
        finder.hide();
        tender.hidden=true;
        given.disabled=collect.disabled=false;
        given.value='';
        count?.reset();
        if(!info.pricing)original=info;
        const stamp=get('#held-time'),note=get('#held-note');
        stamp.textContent=parkedTime(info.parkedAt);
        stamp.hidden=!stamp.textContent;
        note.hidden=!info.note;
        note.querySelector('strong').textContent=t('lang_saledescription_title','Sale note');
        note.querySelector('bdi').textContent=info.note || '';
        release.hidden=false;
        form.hidden=cancelActions.hidden=true;
        cancel.hidden=!info.canCancel || !cancelHold || !!info.pricing;
        form.querySelector('[type=submit]').disabled=false;
        adjust.hidden=!info.eligible;
        detail.querySelector('ul').hidden=detail.querySelector('dl').hidden=collect.parentElement.hidden=false;
        get('#resume-title').textContent=info.pricing?reviewChanges:t('lang_resume_this_sale','Resume this sale');
        // The dialog is reused. A pending read belongs only to the order
        // that started it, even when the cashier reopens the same hold.
        edit.removeAttribute('aria-busy');
        chosen={info,key:crypto.randomUUID()};
        get('#held-customer').textContent=[info.number,info.customer,sellerLabel?.(info.salesperson)].filter(Boolean).join(' · ');
        const formatAmount=parkedMoney(info);
        detail.querySelector('ul').replaceChildren(...info.items.map(line=>heldLine(line,formatAmount)));
        totalLabel.textContent=info.trackingChanged?
            t('lang_hold_parked_total','Parked total'):t('lang_hold_cash_due','Cash due');
        discountLabel.remove();
        discountValue.remove();
        if(Number.isFinite(info.orderDiscount) && info.orderDiscount>0){
            discountValue.textContent=formatAmount(-info.orderDiscount);
            totalLabel.before(discountLabel,discountValue);
        }
        totalValue.textContent=formatAmount(info.total);
        leave.hidden=false;
        leave.textContent=info.pricing?t('lang_discard_edits','Discard edits'):back.textContent;
        edit.hidden=!!info.pricing || !!info.trackingChanged;
        collect.hidden=!info.eligible;
        get('#resume-help').textContent=info.trackingChanged?
            t('lang_hold_tracking_review','Check item availability and inventory tracking with a manager before taking payment.'):
            info.eligible?t('lang_hold_cash_reserved','Stock is reserved. Confirm only after receiving cash.'):
            t('lang_resume_this_sale','Resume this sale')+' · '+t('lang_modern_keys_classic','Classic');
        collect.textContent=t('lang_modern_confirm_cash','Confirm cash');
        detail.querySelector('[role=alert]').textContent='';
        if(info.cancelling){
            edit.hidden=collect.hidden=cancel.hidden=adjust.hidden=true;
            get('#resume-title').textContent=checkLabel;
            totalLabel.textContent=t('lang_hold_parked_total','Parked total');
            get('#resume-help').textContent=pendingLabel;
            if(info.canCancel && cancelHold)showCancellation(true);
        }
        if(info.pricing)get('#resume-help').textContent=previousTotal()+' · '+t('lang_hold_after_cash','Confirm only after receiving cash.');
    }
    function showCancellation(pending){
        cancel.hidden=adjust.hidden=collect.parentElement.hidden=true;
        cancelActions.hidden=false;
        get('#resume-title').textContent=pending?checkLabel:t('lang_hold_release_title','Cancel this hold?');
        totalLabel.textContent=t('lang_hold_parked_total','Parked total');
        get('#resume-help').textContent=pending?pendingLabel:t('lang_hold_release_help',
            'Return the listed items to stock and remove this sale from Parked. No payment or refund will be recorded.');
        keep.textContent=pending?back.textContent:t('lang_hold_keep','Keep hold');
        // Recovery can start a release if the original request never arrived.
        // Keep the stock effect explicit even after a lost response.
        release.textContent=t('lang_hold_release_confirm','Cancel hold and return stock');
        if(detail.open)keep.focus();
    }
    on(cancel,'click',()=>{
        if(!saving && !unknown && chosen?.info.canCancel && !cancel.hidden)showCancellation(false);
    });
    on(keep,'click',()=>{
        if(saving)return;
        if(chosen.info.cancelling){detail.close();open.focus();return;}
        present(original);
        cancel.focus();
    });
    on(release,'click',async()=>{
        if(saving || !detail.open || release.hidden || cancelActions.hidden || !chosen?.info.canCancel)return;
        const {info}=chosen;
        saving=keep.disabled=release.disabled=true;
        busy(true,false);
        try{
            await cancelHold(info);
            chosen=null;
            detail.close();
            saved(t('lang_hold_cancelled','Hold cancelled · Stock returned')+' · '+info.number,true);
        }catch(cause){
            chosen.info={...info,cancelling:true};
            showCancellation(true);
            if(cause.status===409 || cause.status===403){
                release.hidden=true;
                get('#resume-help').textContent=t('lang_hold_release_changed','Check Parked and the payment status before trying again.');
            }
        }finally{
            saving=keep.disabled=release.disabled=false;
            busy(false,false);
            if(detail.open)keep.focus();
        }
    });
    function changeQuantities(){
        cancel.hidden=true;
        if(saving || unknown || !chosen)return;
        const {info}=chosen;
        adjust.hidden=detail.querySelector('ul').hidden=detail.querySelector('dl').hidden=collect.parentElement.hidden=true;
        get('#resume-title').textContent=adjust.textContent;
        get('#resume-help').textContent=t('lang_hold_edit_help','Review the new total before payment. Your saved hold stays unchanged until you confirm cash.');
        alert.textContent='';
        if(info.cashRevision){
            finder.hide();
            tender.hidden=compare.hidden=true;
            count?.reset();
        }
        form.querySelector('div').replaceChildren(...info.items.map((line,index)=>{
            const label=document.createElement('label');
            const input=document.createElement('input');
            input.inputMode=info.editCounts || line.whole?'numeric':'decimal';
            input.autocomplete='off';
            input.setAttribute('aria-describedby','held-alert');
            input.value=quantityText.format(line.item_quantity);
            if(info.editCounts){
                const row=document.createElement('div');
                row.className='held-count-row';
                input.id='held-qty-'+index;
                input.dir='ltr';
                label.htmlFor=input.id;
                label.textContent=[line.item_name,line.item_unit].filter(Boolean).join(' · ');
                const step=delta=>{
                    const button=document.createElement('button');
                    button.type='button';
                    button.textContent=delta<0?'−':'+';
                    button.setAttribute('aria-label',(delta<0?t('lang_decrease_quantity','Decrease quantity'):
                        t('lang_increase_quantity','Increase quantity'))+' · '+label.textContent);
                    button.onclick=()=>stepCount(input,delta);
                    return button;
                };
                row.append(label,step(-1),input,step(1));
                return row;
            }
            label.append([line.item_name,line.item_unit].filter(Boolean).join(' · '),input);
            return label;
        }));
        form.hidden=false;
        const field=form.querySelector('input');
        field.focus();
        field.select();
    }
    function stepCount(input,delta){
        if(input.readOnly)return;
        try{
            const value=readQuantity(input.value,locale,{whole:true},Infinity);
            input.value=quantityText.format(Math.max(1,Math.min(100000,value+delta)));
            input.removeAttribute('aria-invalid');
            alert.textContent='';
        }catch{
            input.setAttribute('aria-invalid','true');
            alert.textContent=t('lang_retail_whole','Enter a positive whole quantity up to 100,000.');
        }
        input.focus();
        input.select();
    }
    on(form,'keydown',event=>{
        if(!chosen?.info.editCounts || !event.target.matches('input') || event.isComposing ||
            event.altKey || event.ctrlKey || event.metaKey)return;
        if(event.key==='+' || event.key==='-'){
            event.preventDefault();
            if(!event.repeat)stepCount(event.target,event.key==='+'?1:-1);
        }else if(event.key==='ArrowUp' || event.key==='ArrowDown'){
            event.preventDefault();
            const fields=[...form.querySelectorAll('input')];
            const next=fields[fields.indexOf(event.target)+(event.key==='ArrowUp'?-1:1)];
            if(next){next.focus();next.select();}
        }else if(event.key==='Enter' && event.repeat)event.preventDefault();
    });
    function cancelEdit(){
        ++sequence;
        if(chosen.info.cashRevision)showPreview(chosen.info);
        else present(chosen.info);
        adjust.focus();
    }
    on(adjust,'click',changeQuantities);
    on(get('#cancel-held-edit'),'click',cancelEdit);
    on(form,'submit',async e=>{
        e.preventDefault();
        const submit=form.querySelector('[type=submit]');
        if(submit.disabled || form.hidden)return;
        const {info}=chosen;
        const quantities=[];
        alert.textContent='';
        for(const field of form.querySelectorAll('input')){
            field.removeAttribute('aria-invalid');
            try{quantities.push(readQuantity(field.value,locale,info.editCounts?{whole:true}:info.items[quantities.length],Infinity));}
            catch{
                alert.textContent=info.editCounts || info.items[quantities.length].whole?
                    t('lang_retail_whole','Enter a positive whole quantity up to 100,000.'):
                    t('lang_retail_quantity','Enter a positive quantity up to 100,000 with at most three decimal places.');
                field.setAttribute('aria-invalid','true');
                field.focus();
                return;
            }
        }
        const request=++sequence;
        submit.disabled=true;
        form.querySelectorAll('input').forEach(field=>field.readOnly=true);
        try{
            if(info.cashRevision){
                const preview=await reviewCounts(info,quantities);
                if(request!==sequence || !detail.open)return;
                showPreview(preview,null,'',true);
                return;
            }
            const updated=await reviewHold(info.id,info.revision,quantities);
            if(request!==sequence || !detail.open)return;
            if(updated.id!==info.id || !updated.pricing || updated.revision!==info.revision)
                throw Error(t('lang_hold_reopen','Reopen the parked sale and check its details.'));
            present(updated);
            leave.focus();
        }catch(error){
            if(request===sequence){
                const issue=error.response?.data;
                const field=info.cashRevision && error.status===409 && issue?.issue==='stock' &&
                    Number.isInteger(issue.index) && form.querySelector('#held-qty-'+issue.index);
                if(field){
                    field.setAttribute('aria-invalid','true');
                    alert.textContent=[t('lang_stock','Stock'),t('lang_insufficient','Insufficient'),
                        t('lang_decrease_quantity','Decrease quantity')].join(' · ');
                }else alert.textContent=info.cashRevision?t('lang_hold_reopen','Reopen the parked sale and check its details.'):error.message;
                const target=field || form.querySelector('input');
                target.focus();
                target.select();
            }
        }finally{
            if(request===sequence){
                submit.disabled=false;
                form.querySelectorAll('input').forEach(field=>field.readOnly=false);
            }
        }
    });
    const pendingCash=new Map();
    let recoveryUnavailable=false;
    const checkCash=document.createElement('button');
    checkCash.type='button';
    checkCash.id='check-held-cash';
    checkCash.hidden=true;
    checkCash.textContent=t('lang_check_payment_status','Check payment status');
    if(cashRecovery)search.before(checkCash);
    // An unpaid receipt is not a parked basket. Offer a direct check on
    // restart, without moving scanner focus or repeating the cash request.
    const interrupted=document.createElement('button');
    interrupted.type='button';
    interrupted.id='check-credit-cash';
    interrupted.setAttribute('aria-haspopup','dialog');
    interrupted.hidden=true;
    function readPendingCash(){
        if(!cashRecovery)return;
        try{
            const entries=cashRecovery.pending();
            pendingCash.clear();
            for(const info of entries)pendingCash.set(info.id,info);
            recoveryUnavailable=false;
        }catch{recoveryUnavailable=true;}
        checkCash.hidden=!pendingCash.size && !recoveryUnavailable;
        const receipts=[...pendingCash.values()].filter(info=>info.credit);
        const credit=receipts.length>0;
        interrupted.hidden=!credit;
        const query=get('#product-query');
        if(credit)query.setAttribute('aria-describedby',interrupted.id);
        else if(query?.getAttribute('aria-describedby')===interrupted.id)query.removeAttribute('aria-describedby');
        if(credit){
            interrupted.textContent=t('lang_payment_unknown','Payment unknown');
            // Keep a different pending bill distinct from the last paid receipt.
            if(receipts.length===1 && !recoveryUnavailable){
                const reference=document.createElement('bdi');
                reference.textContent=receipts[0].number;
                interrupted.append(' · ',reference);
            }
            interrupted.append(' · ',checkCash.textContent);
            if(!interrupted.isConnected)get('#products .search').before(interrupted);
        }
    }
    readPendingCash();
    // The initial cart render clears old statuses. Speak after that render
    // without taking focus from the scan field.
    if(!checkCash.hidden && interrupted.hidden)queueMicrotask(()=>{
        if(checkCash.isConnected && !checkCash.hidden && !activeBasket)
            showPaymentStatus?.([t('lang_parked_title','Parked'),checkCash.textContent].join(' · '));
    });
    on(checkCash,'click',()=>checkPending(false));
    on(interrupted,'click',()=>checkPending(true));
    function checkPending(direct,returnToShift){
        readPendingCash();
        const query=get('#product-query');
        if(returnToShift && checkCash.hidden){returnToShift();return;}
        if(!returnToShift && (direct?interrupted.hidden:checkCash.hidden)){
            (direct?query:search).focus();
            return;
        }
        const panel=document.createElement('dialog');
        panel.className='parked-preview cash-review';
        panel.classList.toggle('direct-review',direct);
        panel.setAttribute('aria-labelledby','cash-review-title');
        panel.innerHTML='<h2 id="cash-review-title"></h2><p role="status"></p><section></section><footer><button></button></footer>';
        panel.querySelector('h2').textContent=checkCash.textContent;
        const close=panel.querySelector('footer button'),notice=panel.querySelector('p');
        close.textContent=returnToShift?t('lang_back_title','Back'):
            direct?t('lang_back_to_sale','Back to sale'):back.textContent;
        // After a confirmed receipt, resume scanning even if a different
        // reference still needs attention. A failed check returns to Retry.
        let confirmed=false;
        close.onclick=()=>panel.close();
        panel.onclose=()=>{
            panel.remove();
            readPendingCash();
            if(returnToShift){returnToShift();return;}
            if(list.open && checkCash.hidden)search.focus();
            if(direct && !root.querySelector('dialog[open]'))
                (confirmed || interrupted.hidden?query:interrupted).focus({preventScroll:true});
        };
        const warning=direct?t('lang_modern_balance_unknown',
            'Payment unconfirmed. Do not take cash again. Check this payment or reopen the till.'):
            [t('lang_payment_unknown','Payment unknown'),t('lang_sales_history','Sales history')].join(' · ');
        if(recoveryUnavailable)notice.textContent=warning;
        const entries=[...pendingCash.values()].filter(info=>returnToShift || !direct || info.credit);
        for(const info of entries){
            const action=document.createElement('button');
            const label=[info.number,money(info.total)].join(' · ');
            const single=direct && entries.length===1 && !recoveryUnavailable;
            if(direct){
                action.textContent=t('lang_modern_check_payment','Check payment');
                if(single){
                    action.classList.add('primary');
                    notice.id='cash-review-status';
                    action.setAttribute('aria-describedby',notice.id);
                }else{
                    const reference=document.createElement('bdi');
                    reference.textContent=info.number;
                    const amount=document.createElement('bdi');
                    amount.textContent=money(info.total);
                    const check=document.createElement('span');
                    check.textContent=action.textContent;
                    action.classList.add('cash-choice');
                    action.replaceChildren(reference,check,amount);
                }
            }else action.textContent=label;
            action.onclick=async()=>{
                if(panel.getAttribute('aria-busy'))return;
                panel.setAttribute('aria-busy','true');
                confirmed=false;
                notice.textContent=t('lang_loading_3','Loading…');
                action.setAttribute('aria-disabled','true');
                try{
                    const {change,items}=await cashRecovery.verify(info);
                    if(!panel.open || !panel.isConnected)return;
                    cashRecovery.clear(info);
                    readPendingCash();
                    const paid=[t('lang_paid','Paid'),t('lang_cash_title','Cash'),
                        ...(change>0?[changeLabel,money(change)]:[])].join(' · ');
                    const result=[label,paid].join(' · ');
                    const amount=document.createElement('strong');
                    amount.textContent=money(info.total);
                    const bill=document.createElement('bdi');
                    bill.textContent=info.number;
                    notice.replaceChildren(bill,amount,paid);
                    if(!activeBasket){
                        const updateSummary=showPaymentStatus?.(result);
                        if(info.credit)offerCollection?.({_id:info.id,sale_number:info.number},info.total);
                        else if(items?.length)recoveredReceipt?.(result,updateSummary,
                            {_id:info.id,sale_number:info.number},{items,total:info.total});
                    }
                    confirmed=true;
                    action.remove();
                    close.focus();
                }catch{
                    if(!panel.open)return;
                    if(direct){
                        const reference=document.createElement('bdi');
                        reference.textContent=info.number;
                        const amount=document.createElement('strong');
                        amount.textContent=money(info.total);
                        notice.replaceChildren(reference,amount,warning);
                    }else notice.textContent=label+' · '+warning;
                }finally{
                    panel.removeAttribute('aria-busy');
                    action.removeAttribute('aria-disabled');
                }
            };
            panel.querySelector('section').append(action);
        }
        root.append(panel);
        panel.showModal();
        if(entries.length===1 && !recoveryUnavailable)panel.querySelector('section button').click();
    }

    // A lost reply can leave a paid ticket in the old list. Refresh on
    // either Back or Escape without replaying the payment or opening Classic.
    on(detail,'close',()=>{
        if(detail.open || !list.open || (!chosen?.refreshList && !pendingCash.has(chosen?.info.id)))return;
        search.focus();
        load();
    });
    function changedPreview(fresh,info){
        return fresh.orderDiscount!==info.orderDiscount || fresh.parkedAt!==info.parkedAt || fresh.total!==info.total || fresh.note!==info.note ||
            fresh.customer!==info.customer || fresh.salesperson!==info.salesperson || fresh.currencyCode!==info.currencyCode ||
            fresh.currencyDigits!==info.currencyDigits || JSON.stringify(fresh.items)!==JSON.stringify(info.items);
    }
    function showPreview(info,previous,itemQuery='',recheckCash=false){
        present({...info,eligible:false,canCancel:false});
        chosen.recheckCash=recheckCash;
        detail.classList.add('parked-preview');
        detail.querySelector('ul').scrollTop=0;
        get('#resume-title').textContent=info.items.length?t('lang_item_details','Item Details'):t('lang_no_items','No items');
        totalLabel.textContent=t('lang_total','Total');
        edit.textContent=t('lang_edit_sale','Edit sale')+' · '+t('lang_modern_keys_classic','Classic');
        const mismatch=info.currencyCode && (info.currencyCode!==currency || info.currencyDigits!==digits);
        edit.hidden=!!(inspectOnly || activeBasket || mismatch);
        const difference=mismatch?[t('lang_read_only','Read only'),t('lang_currency','Currency'),
            info.currencyCode===currency?formatAmount(1)+' ≠ '+money(1):info.currencyCode+' ≠ '+currency].join(' · '):'';
        get('#resume-help').textContent=[difference,info.currencyCode===''?unspecified:'',
            inspectOnly || activeBasket?finish:''].filter(Boolean).join(' · ');
        if(pendingCash.has(info.id)){
            edit.hidden=true;
            alert.textContent=t('lang_check_payment_status','Check payment status');
        }else if(recheckCash && refused?.measurementIssue && refused.id===info.id && refused.cashRevision===info.cashRevision){
            alert.textContent=measurementHelp();
        }else if(recheckCash && refused?.sellerIssue && refused.id===info.id && refused.cashRevision===info.cashRevision){
            alert.textContent=sellerHelp;
        }else if(info.items.length && !recoveryUnavailable && !edit.hidden && info.cashRevision && settleHold){
            adjust.hidden=!(info.editCounts && reviewCounts && amounts && cashRecovery);
            collect.hidden=false;
            collect.textContent=t('lang_cash_received','Cash received')+' · '+money(info.total);
            if(amounts && cashRecovery){
                tender.hidden=false;
                collect.textContent=t('lang_modern_confirm_cash','Confirm cash')+' · '+money(info.total);
                if(recheckCash){
                    // A changed ticket cannot establish how much cash was handed over.
                    given.value='';
                    given.removeAttribute('aria-invalid');
                    feedback.textContent='';
                    collect.disabled=true;
                }else{
                    given.value=amounts.format(info.total);
                    checkTender();
                }
            }
            get('#resume-help').textContent=t('lang_have_you_received_the_cash','Have you received the cash?');
        }
        if(info.pricing){
            edit.hidden=true;
            leave.textContent=t('lang_discard_edits','Discard edits');
            get('#resume-title').textContent=reviewChanges;
            get('#resume-help').textContent=previousTotal();
        }
        if(previous){
            chosen.refreshList=true;
            chosen.previous=previous;
            compare.hidden=false;
            get('#resume-title').textContent=t('lang_held_order_changed','This sale has changed');
            if(previous.total!==info.total && previous.currencyCode===info.currencyCode &&
                previous.currencyDigits===info.currencyDigits && !mismatch && info.currencyCode){
                const prior=document.createElement('small'), amount=document.createElement('bdi');
                amount.textContent=money(previous.total);
                prior.append(t('lang_previous','Previous')+' ',amount);
                totalLabel.replaceChildren(t('lang_current','Current'),prior);
            }
        }
        if(!detail.open)detail.showModal();
        if(info.items.length>=6 || itemQuery)finder.show(itemQuery);
        detail.scrollTop=0;
        const lines=detail.querySelector('ul');
        lines.tabIndex=lines.scrollHeight>lines.clientHeight?0:-1;
        const note=get('#held-note');
        note.scrollTop=0;
        note.tabIndex=note.scrollHeight>note.clientHeight?0:-1;
        if(recheckCash && !compare.hidden)compare.focus();
        else if(recheckCash && !tender.hidden)given.focus();
        else leave.focus({preventScroll:true});
    }
    async function inspectHold(id,trigger,matchedItem,matchedCode){
        if(!list.open || open.disabled || !rows.contains(trigger) || reload.disabled || detail.open || trigger.hasAttribute('aria-busy'))return;
        trigger.focus();
        const request=++sequence;
        trigger.setAttribute('aria-busy','true');
        message.textContent=t('lang_loading_3','Loading…');
        try{
            const info=await previewHold(id);
            if(request!==sequence || !list.open || open.disabled || !rows.contains(trigger))return;
            message.textContent=showing(rows.childElementCount);
            if(document.activeElement!==trigger)return;
            // Only carry a product search into a fresh preview of the same line.
            const sameItem=matchedItem && info.items.some(item=>item.item_name===matchedItem &&
                (!matchedCode || item.codes?.includes(matchedCode)));
            if(matchedCode && !sameItem){
                message.textContent=t('lang_held_order_changed','This sale has changed')+' · '+reload.textContent;
                reload.focus();
                return;
            }
            const prior=refused?.id===info.id && !pendingCash.has(info.id)?refused:null;
            showPreview(info,prior && changedPreview(info,prior)?prior:null,sameItem?search.value.trim():'',!!prior);
        }catch{
            if(request===sequence && list.open)message.textContent=words.load_failed;
        }finally{
            trigger.removeAttribute('aria-busy');
        }
    }
    function classic(id){location.assign('dashboard.html#/sales/'+id+'/hold');}
    async function resume(id){
        if(open.disabled || !list.open || inspectOnly || activeBasket)return;
        if(!reviewHold){
            try{return resumeClassic?resumeClassic(id):classic(id);}
            catch{message.textContent=t('lang_hold_unavailable','Hold unavailable. Refresh Parked and try again.');return;}
        }
        // Choosing an existing row supersedes an outstanding continuation.
        reload.disabled=false;
        more.removeAttribute('aria-disabled');
        const request=++sequence;
        message.textContent=t('lang_loading_3','Loading…');
        try{
            const info=await reviewHold(id);
            if(request!==sequence || !list.open || open.disabled)return;
            if(info.id!==id || !Array.isArray(info.items))throw Error('Invalid hold');
            present(info);
            list.close();
            detail.showModal();
            (cancelActions.hidden?leave:keep).focus();
        }catch{
            if(request===sequence)message.textContent=t('lang_hold_unavailable','Hold unavailable. Refresh Parked and try again.');
        }
    }
    // Native dialog cancellation may become non-cancelable on repeated Escape.
    // Keep keyboard navigation within the editor until its own Back action.
    on(detail,'keydown',e=>{
        if(e.defaultPrevented || e.key!=='Escape' || e.isComposing || detail.querySelector('.sale-keytip'))return;
        if(!saving && !cancelActions.hidden){
            e.preventDefault();
            if(!e.repeat)keep.click();
            return;
        }
        if(saving || unknown || !form.hidden){
            e.preventDefault();
            if(!saving && !unknown && !e.repeat)cancelEdit();
        }
    });
    on(detail,'cancel',e=>{
        if(saving || unknown)e.preventDefault();
        else if(!form.hidden){e.preventDefault();cancelEdit();}
    });
    on(leave,'click',()=>{
        if(chosen.info.pricing && !collect.hidden){
            if(original.cashRevision)showPreview(original);
            else present(original);
            adjust.focus();
        }else{detail.close();if(!list.open)open.focus();}
    });
    on(edit,'keydown',event=>{
        if(event.repeat && (event.key==='Enter' || event.key===' '))event.preventDefault();
    });
    on(edit,'click',async()=>{
        if(edit.hidden || !detail.open || activeBasket || inspectOnly || saving || edit.hasAttribute('aria-busy'))return;
        const selected=chosen, info=selected.info;
        const label=edit.textContent;
        edit.setAttribute('aria-busy','true');
        edit.textContent=t('lang_loading_3','Loading…');
        try{
            // Recheck only on Edit. Keep the fresh lines in the preview for
            // review, including note-only changes at the same total.
            if(previewHold && detail.classList.contains('parked-preview')){
                const fresh=await previewHold(info.id);
                if(chosen!==selected || !detail.open || activeBasket || inspectOnly || !detail.isConnected ||
                    open.disabled || pendingCash.has(info.id))return;
                const changed=changedPreview(fresh,info);
                if(changed || fresh.cashRevision!==info.cashRevision){
                    showPreview(fresh,changed?info:null,'',selected.recheckCash);
                    return;
                }
            }
            if(resumeClassic)resumeClassic(info.id);
            else classic(info.id);
        }catch{
            if(detail.open && chosen===selected){
                // A failed read invalidates the cash offer. Refresh the
                // filtered list on dismissal, including keyboard Escape.
                selected.refreshList=true;
                compare.hidden=edit.hidden=collect.hidden=tender.hidden=true;
                get('#resume-help').textContent='';
                get('#resume-title').textContent=t('lang_unavailable','Unavailable');
                alert.textContent=t('lang_check_payment_status','Check payment status');
                leave.textContent=t('lang_refresh','Refresh');
                leave.focus();
            }
        }finally{
            if(chosen===selected){
                edit.textContent=label;
                edit.removeAttribute('aria-busy');
            }
        }
    });
    on(collect,'click',async()=>{
        if(!chosen || saving || collect.hidden || !detail.open || edit.hasAttribute('aria-busy'))return;
        const {info,key}=chosen;
        if(info.cashRevision && (inspectOnly || activeBasket || pendingCash.has(info.id)))return;
        if(!tender.hidden){
            if(!checkTender())return;
            info.received=amounts.parse(given.value)/scaleMoney;
            given.disabled=true;
        }
        cancel.hidden=true;
        saving=leave.disabled=edit.disabled=adjust.disabled=collect.disabled=true;
        busy(true,unknown);
        try{
            const result=await settleHold(info,key);
            unknown=false;
            chosen=null;
            detail.close();
            if(info.cashRevision)list.close();
            const message=[t('lang_paid','Paid'),info.number,money(info.total)];
            if(result?.change_due>0)message.push(changeLabel,money(result.change_due));
            saved(message.join(' · '),!!info.pricing,result,info.cashRevision?info:null);
        }catch(cause){
            if(info.cashRevision){
                const refusal=cause.response?.data;
                const shortage=cause.status===409 && refusal?.issue==='stock' && refusal.stillParked &&
                    refusal.submission_outcome==='not_saved' && info.quantities;
                const stockHelp=t('lang_retail_short','Not enough stock. Reduce the quantity and check any cash received.');
                if(shortage && refusal.refresh===false && Number.isInteger(refusal.index) &&
                    info.quantities[refusal.index]>original.items[refusal.index]?.item_quantity){
                    saving=false;
                    changeQuantities();
                    chosen={info:original,key:crypto.randomUUID()};
                    get('#resume-help').textContent=previousTotal()+' · '+t('lang_hold_check_qty','Review the corrected quantity.');
                    alert.textContent=stockHelp;
                    const field=form.querySelector('#held-qty-'+refusal.index);
                    field.setAttribute('aria-invalid','true');
                    field.focus();
                    field.select();
                    return;
                }
                adjust.hidden=compare.hidden=tender.hidden=collect.hidden=edit.hidden=true;
                get('#resume-help').textContent='';
                if(cause.status===409 || cause.status===403){
                    const sellerIssue=cause.status===409 && cause.response?.data?.issue==='seller';
                    const measurementIssue=cause.status===409 && cause.response?.data?.measurementChanged===true;
                    refused=cause.status===409?{...info,received:undefined,sellerIssue,measurementIssue}:undefined;
                    if(sellerIssue)edit.hidden=!!(inspectOnly || activeBasket);
                    chosen.refreshList=true;
                    leave.textContent=t('lang_refresh','Refresh');
                    alert.textContent=shortage?stockHelp:measurementIssue?measurementHelp():sellerIssue?sellerHelp:cause.status===409?t('lang_product_ticket_changed','The sale or shop changed. Reopen the ticket.'):
                        t('lang_about_unavailable','Unavailable');
                }else{
                    pendingCash.set(info.id,info);
                    checkCash.hidden=false;
                    alert.textContent=t('lang_payment_unknown','Payment unknown')+' · '+t('lang_check_payment_status','Check payment status');
                    showPaymentStatus?.([info.number,money(info.total),alert.textContent].join(' · '));
                }
                return;
            }
            unknown=!!cause.uncertain || (unknown && cause.response?.data?.submission_outcome!=='not_saved');
            alert.textContent=unknown?t('lang_modern_sale_unknown','Sale status unknown. Do not collect payment again. Retry the same sale.'):cause.message;
            if(unknown){
                // Keep the original payload and key. The cashier may
                // already have collected the cash.
                get('#resume-title').textContent=t('lang_payment_unknown','Payment unknown');
                totalLabel.textContent=t('lang_sale_total','Sale total');
                get('#resume-help').textContent='';
                leave.hidden=edit.hidden=adjust.hidden=true;
                collect.textContent=t('lang_modern_retry_sale','Retry same sale');
            }else if(cause.response?.data?.code==='held_tracking_changed'){
                present({...original,eligible:false,trackingChanged:true});
                alert.textContent=t('lang_hold_tracking_cash','Inventory tracking changed. Payment was not saved. Check any cash received.');
            }else if(cause.response?.data?.code==='held_stock_shortage'){
                saving=false;
                changeQuantities();
                // Cancel must return to the original hold, not an invalid quote.
                chosen={info:original,key:crypto.randomUUID()};
                get('#resume-help').textContent=previousTotal()+' · '+t('lang_hold_check_qty','Review the corrected quantity.');
                alert.textContent=cause.message+' '+t('lang_hold_verify_cash','Check any cash already received.');
                refreshPrices?.();
            }else{
                leave.hidden=false;
                leave.textContent=back.textContent;
                adjust.hidden=edit.hidden=collect.hidden=true;
                recoverShift?.(cause,alert,()=>{
                    present(info);
                    alert.textContent=t('lang_hold_shift_resumed','Shift resumed. Check the cash received before confirming.');
                    collect.focus();
                });
            }
        }finally{
            saving=collect.disabled=false;
            leave.disabled=edit.disabled=adjust.disabled=unknown;
            busy(false,unknown);
            if(detail.open && form.hidden)(alert.querySelector('button') || (collect.hidden?leave:collect)).focus();
        }
    });
    function update(disabled,dirty,canInspect){
        park.disabled=disabled;
        activeBasket=dirty;
        open.disabled=dirty && !(canInspect && previewHold && !reviewHold && !clearing);
    }
    return {update,reviewCash:done=>checkPending(true,done)};
}
