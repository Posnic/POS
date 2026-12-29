import { splitEditor } from './tender.mjs';

// A receipt lookup never submits money. Only an explicit confirmation settles the bill.
export function mountBalance(root,{on,reviewBalance,settleBalance,cashCount,loadDenominations,signal,hasDraft=()=>false,money,locale,amounts,scale,t,busy,saved}) {
    const button=document.createElement('button');
    button.id='take-payment';
    button.textContent='Take payment';
    button.setAttribute('aria-haspopup','dialog');
    root.querySelector('.cart-heading').append(button);
    const dialog=document.createElement('dialog');
    dialog.id='balance';
    dialog.setAttribute('aria-labelledby','balance-title');
    dialog.innerHTML=`
        <h2 id="balance-title">Take payment</h2>
        <small id="balance-notice" hidden></small>
        <form>
            <label for="bill-number">Receipt number</label>
            <input dir="ltr" aria-describedby="receipt-hint" id="bill-number" maxlength="128" required autocomplete="off" spellcheck="false">
            <small id="receipt-hint"></small>
        </form>
        <div hidden>
            <h3 id="balance-identity" tabindex="-1"></h3>
            <ul aria-label="Items"></ul>
            <dl><dt>Bill total</dt><dd></dd><dt>Already paid</dt><dd></dd><dt id="balance-due-label">Cash due</dt><dd id="balance-due"></dd></dl>
            <div id="balance-amount" hidden>
                <label for="balance-received"></label>
                <input id="balance-received" inputmode="decimal" autocomplete="off" aria-describedby="balance-identity balance-due-label balance-due balance-left">
                <small role="status" id="balance-left"></small>
            </div>
            <button id="balance-split-toggle" hidden aria-expanded="false" aria-controls="balance-split-panel"></button>
            <div id="balance-split-panel" hidden>
                <div></div>
                <small id="balance-split-note" role="status" dir="auto"></small>
                <strong hidden></strong>
            </div>
        </div>
        <p role="alert"></p>
        <footer>
            <button id="cancel-balance">Cancel</button>
            <button id="balance-find" hidden></button>
            <button class="primary" id="balance-action">Find receipt</button>
        </footer>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const form=get('form'),input=get('input'),summary=get('div'),title=get('h3');
    const back=get('footer button'),action=get('.primary'),error=get('[role=alert]');
    let recent='',attempt,loading=false,unknown=false;
    const split=splitEditor(dialog,{t,on,amounts,scale,money,prefix:'balance-split',refresh});
    const received=get('#balance-received'),left=get('#balance-left');
    const count=loadDenominations && cashCount?.({
        given:received,on,amounts,scaleMoney:scale,money,load:loadDenominations,t,dialog,
        host:get('#balance-amount'),id:'balance-count',confirm:'#balance-action',feedback:'balance-left'
    });
    const counter=get('#balance-count');
    if(count){
        on(signal,'abort',count.dispose);
        on(counter,'toggle',refresh);
        const reveal=event=>{
            if(event.target.tagName!=='INPUT')return;
            // On a short till, show the whole count and change together if
            // they fit. Keep individual fields reachable for larger lists.
            const fields=counter.querySelector('fieldset');
            const allFit=fields.offsetHeight+left.offsetHeight+18<=summary.clientHeight;
            (allFit?fields:event.target).scrollIntoView({block:'nearest'});
        };
        on(counter,'focusin',reveal);
        on(counter,'input',reveal);
    }
    const remaining=t('lang_captain_remaining_balance','Remaining balance');
    get('label[for="balance-received"]').textContent=t('lang_amount_received','Amount received');
    const changeLabel=t('lang_captain_change_to_return','Change to return');
    on(received,'input',refresh);
    on(received,'focus',()=>received.select());
    on(received,'keydown',event=>{
        if(event.key!=='Enter' || event.isComposing)return;
        event.preventDefault();
        if(!event.repeat && !action.disabled)action.focus();
    });
    const panel=get('#balance-split-panel');
    const remainder=panel.querySelector('strong');
    on(panel,'input',()=>{
        // Keep the focused field visible when a shop has many payment methods.
        if(panel.offsetHeight+12<=summary.clientHeight)panel.scrollIntoView({block:'nearest'});
    });
    const notice=get('#balance-notice');
    const draftNotice=t('lang_modern_finish_before_collect','Finish or hold the current sale before collecting this bill.');
    const reviewLabel=t('lang_modern_review_unpaid','Review unpaid bill');
    const collectLabel=t('lang_modern_collect_bill','Collect unpaid bill');
    let inspect=false;
    function sync(){
        const label=hasDraft()?reviewLabel:collectLabel;
        if(button.textContent!==label)button.textContent=label;
    }
    sync();
    function mode(readOnly=hasDraft()){
        // Opening a review during a sale can never turn into a cash confirmation.
        inspect=readOnly;
        get('#balance-title').textContent=inspect?reviewLabel:collectLabel;
        notice.textContent=draftNotice;
        notice.hidden=!inspect;
        get('#receipt-hint').textContent=inspect?t('lang_modern_receipt_hint','Enter the full number printed on the receipt.'):
            t('lang_modern_unpaid_only','Enter the full receipt number for an unpaid bill. Only full cash payment is available here.');
        if(inspect)dialog.setAttribute('aria-describedby',notice.id);
        else dialog.removeAttribute('aria-describedby');
    }
    get('dl dt').textContent=t('lang_modern_bill_total','Bill total');
    const find=get('#balance-find');
    find.textContent=t('lang_modern_find_receipt','Find receipt');
    const cancel=t('lang_cancel','Cancel');
    const cashDue=t('lang_modern_cash_due','Cash due');
    get('label[for="bill-number"]').textContent=t('lang_rd_receipt_number','Receipt number');
    get('ul').setAttribute('aria-label',t('lang_items','Items'));
    get('dl dt:nth-child(3)').textContent=t('lang_already_paid','Already paid');
    function refresh() {
        if(!attempt || unknown || inspect)return;
        const {info}=attempt;
        const due=Math.round(info.due*scale);
        if(info.cashTender){
            const gross=amounts.parse(received.value);
            // Opening an empty count must not confirm the prefilled exact amount.
            const counting=count?.awaitingCount();
            const valid=!counting && gross!==null && gross>=due;
            attempt.received=valid?gross/scale:undefined;
            attempt.amount=info.due;
            attempt.change=valid?(gross-due)/scale:0;
            received.setAttribute('aria-invalid',String(!valid && !counting));
            left.toggleAttribute('data-change',attempt.change>0);
            left.textContent=counting?'':gross===null?count?.error() || t('lang_enter_a_valid_amount','Enter a valid amount.'):
                !valid?t('lang_balance_due_2','Balance due')+' · '+money((due-gross)/scale):
                attempt.change?changeLabel+' · '+money(attempt.change):t('lang_exact_amount','Exact amount');
            get('dl dt:last-of-type').textContent=cashDue;
            action.disabled=loading || !valid;
            action.textContent=t('lang_modern_confirm_cash','Confirm cash')+' '+money(info.due);
            return;
        }
        left.removeAttribute('data-change');
        const minor=info.partialRevision ? amounts.parse(received.value) : due;
        const valid=minor!==null && minor>0 && minor<=due;
        attempt.amount=valid ? minor/scale : 0;
        attempt.remaining=valid ? (due-minor)/scale : null;
        received.setAttribute('aria-invalid',String(!valid));
        left.textContent=valid ? remaining+' · '+money(attempt.remaining) :
            t('lang_enter_a_valid_amount','Enter a valid amount.')+' '+money(1/scale)+' – '+money(info.due);
        const manual=split.review(valid ? attempt.amount : info.due,false);
        if(split.description)action.setAttribute('aria-describedby',split.description);
        else action.removeAttribute('aria-describedby');
        attempt.allocation=manual?.allocation;
        get('dl dt:last-of-type').textContent=info.partialRevision || manual ? t('lang_balance_due_2','Balance due') : cashDue;
        remainder.hidden=!valid || !manual?.allocation;
        remainder.textContent=manual?.allocation ? cashDue+' · '+money(manual.cash) : '';
        action.disabled=loading || !valid || !!(manual && !manual.allocation);
        action.textContent=(manual ? split.labels.confirm : t('lang_modern_confirm_cash','Confirm cash'))+(valid?' '+money(attempt.amount):'');
    }
    let source;
    function open(sale,changed){
        if(button.disabled || dialog.open || loading || unknown)return;
        mode();
        source={sale,changed};
        input.value=sale.sale_number;
        dialog.showModal();
        lookup();
        form.hidden=true;
        submit();
    }
    on(dialog,'close',()=>{
        if(dialog.open)return;
        const closed=source;
        source=null;
        action.hidden=false;
        if(closed?.refresh)closed.changed(closed.message);
    });
    function focusNumber(){
        input.focus();
        input.select();
    }
    function lookup() {
        action.removeAttribute('aria-describedby');
        split.reset([]);
        count?.reset();
        attempt=null;
        find.hidden=true;
        received.value='';
        received.removeAttribute('aria-invalid');
        left.textContent='';
        left.removeAttribute('data-change');
        title.replaceChildren();
        get('ul').replaceChildren();
        for(const cell of dialog.querySelectorAll('dd'))cell.textContent='';
        summary.scrollTop=0;
        action.disabled=loading || unknown;
        action.hidden=false;
        summary.hidden=true;
        form.hidden=false;
        back.textContent=cancel;
        action.textContent=find.textContent;
        if(!input.disabled)focusNumber();
    }
    // A read-only bill should not lock the next lookup into read-only mode.
    // A draft, however, must stay protected throughout the dialog.
    let draftReview=false;
    on(find,'click',()=>{
        if(source || loading || unknown || !inspect || !attempt)return;
        mode(draftReview || hasDraft());
        error.textContent='';
        input.value='';
        lookup();
    });
    on(button,'click',()=>{
        mode();
        draftReview=inspect;
        error.textContent='';
        input.value=recent;
        dialog.showModal();
        lookup();
    });
    on(dialog,'cancel',event=>{if(loading || unknown)event.preventDefault();});
    on(back,'click',()=>{
        error.textContent='';
        if(attempt && !source && !inspect)lookup();
        else dialog.close();
    });
    function review(info,enterCash) {
        const isolate=(value,dir='auto')=>{
            const part=document.createElement('bdi');
            part.dir=dir;
            part.textContent=value;
            return part;
        };
        title.replaceChildren(isolate(info.customer),' ',isolate('#'+info.number,'ltr'));
        get('ul').replaceChildren(...info.items.map(item=>{
            const row=document.createElement('li');
            const quantity=isolate(Number(item.quantity).toLocaleString(locale),'ltr');
            if(item.unit)quantity.append(' ',isolate(item.unit));
            row.append(quantity,' × ',isolate(item.name));
            return row;
        }));
        // A fully unpaid receipt has just one value to check.
        for(const row of dialog.querySelectorAll('dl > :nth-child(-n+4)'))row.hidden=info.paid===0;
        const totals=[info.total,info.paid,info.due];
        dialog.querySelectorAll('dd').forEach((cell,i)=>{cell.textContent=money(totals[i]);});
        action.removeAttribute('aria-describedby');
        attempt={info,key:crypto.randomUUID()};
        form.hidden=true;
        summary.hidden=false;
        if(info.readOnly){
            inspect=true;
            get('#balance-title').textContent=t('lang_partially_paid_2','Partially paid');
            notice.textContent=t('lang_read_only','Read only');
            notice.hidden=false;
            dialog.setAttribute('aria-describedby',notice.id);
        }
        if(inspect){
            get('dl dt:last-of-type').textContent=t('lang_balance_due_2','Balance due');
            get('#balance-amount').hidden=true;
            split.reset([]);
            find.hidden=!!source;
            action.hidden=true;
            back.textContent=t('lang_back_to_sale','Back to sale');
            title.focus();
            return;
        }
        back.textContent=t('lang_back_title','Back');
        if(counter)counter.hidden=!info.cashTender;
        get('#balance-amount').hidden=!info.partialRevision && !info.cashTender;
        get('label[for="balance-received"]').textContent=info.cashTender?
            t('lang_cash_received','Cash received'):t('lang_amount_received','Amount received');
        received.value=amounts.format(info.due);
        split.reset(info.manualRevision ? info.manualMethods : []);
        refresh();
        summary.scrollTop=0;
        if(!enterCash || !info.cashTender)title.focus();
    }
    async function submit(fromKeyboard=false) {
        // A lookup can prepare entry only. Receipt history, pointer and read-only
        // reviews start at the identity without opening a touch keyboard.
        const enterCash=fromKeyboard && !source && !attempt && !inspect;
        if(loading || action.disabled || (!attempt && !form.reportValidity()))return;
        received.disabled=true;
        split.lock(true);
        loading=true;
        busy(true,unknown);
        back.disabled=action.disabled=input.disabled=true;
        error.textContent='';
        try {
            if(!attempt) {
                const info=await reviewBalance(source ? source.sale.sale_number : input.value.trim().replace(/^#/,'').trim());
                if(source && (info.id!==source.sale._id || info.number!==source.sale.sale_number))
                    throw Error(t('lang_modern_return_load','Could not check this receipt. Open Sales history to review it.'));
                review(info,enterCash);
                return;
            }
            if(inspect || (!unknown && hasDraft())){
                mode(true);
                action.hidden=true;
                back.textContent=t('lang_back_to_sale','Back to sale');
                back.focus();
                return;
            }
            const {info,key,allocation,amount}=attempt;
            const result=await settleBalance(info,key,allocation,amount,attempt.received);
            recent=attempt.remaining ? info.number : '';
            unknown=false;
            dialog.close();
            const breakdown=Object.entries(allocation || {Cash:amount})
                .map(([method,amount])=>'\u2068'+(method==='Cash'?t('lang_cash','Cash'):method)+'\u2069 '+money(amount)).join(' · ');
            const status=result.balance_changed ? t('lang_modern_balance_changed','Payment already saved. Reopen the receipt to check the latest balance.') :
                attempt.remaining ? t('lang_modern_part_saved','Partial payment saved')+' · '+remaining+' '+money(attempt.remaining) : t('lang_modern_balance_paid','Balance paid');
            const message=status+' · '+breakdown+
                (attempt.change?' · '+changeLabel+' '+money(attempt.change):'')+
                (result.collection_review_required?' · '+t('lang_modern_balance_review','Check the ledger and register. Do not collect again.'):'');
            if(source)Object.assign(source,{refresh:true,message});
            saved(message,{_id:info.id,sale_number:info.number},info.total);
        } catch(err) {
            // A failed read can always be repeated or cancelled. No payment was sent.
            unknown=!!attempt && (!!err.uncertain || (unknown && err.response?.data?.submission_outcome!=='not_saved'));
            if(unknown) {
                error.textContent=t('lang_modern_balance_unknown','Payment unconfirmed. Do not take cash again. Check this payment or reopen the till.');
                action.textContent=t('lang_modern_check_payment','Check payment');
            } else {
                error.textContent=err.message;
                if(source){
                    source.refresh=true;
                    attempt=null;
                    summary.hidden=action.hidden=true;
                    back.textContent=t('lang_close','Close');
                }else lookup();
            }
        } finally {
            loading=false;
            busy(false,unknown);
            received.disabled=unknown;
            split.lock(unknown);
            back.disabled=unknown;
            input.disabled=action.disabled=false;
            if(dialog.open && attempt && !unknown){
                refresh();
                if(enterCash && !inspect && attempt.info.cashTender)received.focus();
            }
            if(dialog.open && !attempt){
                if(source)back.focus();
                else focusNumber();
            }
            if(unknown){
                action.focus();
                if(attempt.allocation)summary.scrollTop=summary.scrollHeight;
            }
        }
    }
    on(form,'submit',event=>{event.preventDefault();if(!attempt)submit(true);});
    on(dialog,'keydown',event=>{
        if(event.repeat && (event.key==='Enter' || event.key===' '))event.preventDefault();
    });
    on(action,'click',event=>submit(event.detail===0));
    return {button,dialog,open,sync,remember(number){recent=number;}};
}
