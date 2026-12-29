// Offer the existing shift only after a definite refusal. Resuming never
// submits a sale, changes the opening float or retries a payment.
export function registerRecovery(root,{on,resumeRegister,registerName,signal}){
    if(!resumeRegister)return ()=>false;
    const panel=document.createElement('dialog');
    panel.id='resume-register';
    panel.setAttribute('aria-labelledby','shift-title');
    panel.setAttribute('aria-describedby','shift-effect');
    panel.innerHTML=`
        <h2 id="shift-title" dir="auto">Resume this shift here?</h2>
        <p><bdi></bdi></p>
        <p id="shift-effect" dir="auto">This till will take over the shift. Stop using the other device first. Opening cash stays the same. No payment will be taken.</p>
        <p role="alert" dir="auto"></p>
        <footer><button type="button" autofocus>Back</button>
        <button type="button" class="primary">Resume here</button></footer>`;
    panel.querySelector('bdi').textContent=registerName;
    root.append(panel);
    const [back,move]=panel.querySelectorAll('button');
    const error=panel.querySelector('[role=alert]');
    let done;
    on(panel,'cancel',event=>{if(move.disabled)event.preventDefault();});
    on(panel,'close',()=>{done=undefined;});
    on(back,'click',()=>panel.close());
    on(move,'click',async()=>{
        if(!done || move.disabled)return;
        move.disabled=back.disabled=true;
        error.textContent='';
        try{
            await resumeRegister();
            if(signal.aborted)return;
            const finish=done;
            panel.close();
            finish();
        }catch(cause){
            error.textContent=cause.message || 'Check the shift before continuing.';
        }finally{
            move.disabled=back.disabled=false;
            if(panel.open)back.focus();
        }
    });
    return (cause,notice,finish)=>{
        if(cause.uncertain || cause.response?.data?.code!=='register_unavailable')return false;
        const button=document.createElement('button');
        button.type='button';
        button.textContent='Resume shift';
        button.setAttribute('aria-haspopup','dialog');
        button.onclick=()=>{
            if(panel.open)return;
            done=finish;
            error.textContent='';
            panel.showModal();
            back.focus();
        };
        notice.replaceChildren('Register changed. Check any cash already received. ',button);
        return true;
    };
}

// Read a fresh snapshot only on demand. Never reuse figures across openings.
export function shiftSummary(root,{on,readShift,t,money,shop,registerName,signal,openRegister,canLeave,reviewReturn,pendingCash,reviewCash}){
    const trigger=document.createElement('button');
    trigger.type='button';
    trigger.id='review-shift';
    trigger.setAttribute('aria-haspopup','dialog');
    trigger.innerHTML='<bdi></bdi>';
    trigger.firstChild.textContent=registerName;
    const title=t('lang_register_summary','Register Summary');
    trigger.setAttribute('aria-label',registerName+' · '+title);
    root.querySelector('header strong').replaceChildren(trigger);

    const panel=document.createElement('dialog');
    panel.id='shift-summary';
    panel.setAttribute('aria-labelledby','shift-heading');
    panel.innerHTML=`
        <h2 id="shift-heading"></h2>
        <p><bdi></bdi> · <bdi></bdi></p>
        <div id="shift-status" role="status"></div>
        <dl hidden></dl>
        <footer><button type="button"></button><button type="button" autofocus></button></footer>`;
    const [name,branch]=panel.querySelectorAll('bdi');
    name.textContent=registerName;
    branch.textContent=shop;
    panel.querySelector('h2').textContent=title;
    const status=panel.querySelector('[role=status]');
    const rows=panel.querySelector('dl');
    const [refresh,close]=panel.querySelectorAll('button');
    // The shared register page owns counting and closing. Never navigate
    // away from an unfinished sale or offer navigation on stale figures.
    const details=document.createElement('button');
    details.type='button';
    details.hidden=true;
    details.id='shift-details';
    details.textContent=t('lang_registerdetail_title','Register Details');
    close.before(details);
    // A local lost reply may outlive the server's register lock. Keep the
    // server figures intact and never infer a failed payment from a marker.
    const check=document.createElement('button');
    check.type='button';
    check.id='shift-check-cash';
    check.hidden=true;
    check.setAttribute('aria-haspopup','dialog');
    check.textContent=t('lang_check_payment_status','Check payment status');
    const warning=document.createElement('div');
    warning.id='shift-cash-warning';
    warning.hidden=true;
    warning.setAttribute('role','status');
    check.setAttribute('aria-describedby',warning.id);
    rows.before(warning,check);
    let lastCashState;
    function cashState(){
        if(!pendingCash || !reviewCash)return 'clear';
        // Storage denial cannot establish payment status or suppress the
        // authoritative register figures needed for manual reconciliation.
        try{
            // A second tab can replace one unresolved receipt with another.
            const ids=pendingCash().map(entry=>entry.id).sort();
            return ids.length?JSON.stringify(ids):'clear';
        }
        catch{return 'unavailable';}
    }
    function showPending(snapshot){
        lastCashState=snapshot;
        warning.hidden=lastCashState==='clear';
        check.hidden=warning.hidden || lastCashState==='unavailable';
        if(warning.hidden)return;
        warning.textContent=check.hidden
            ? check.textContent+' · '+t('lang_unavailable','Unavailable')
            : t('lang_modern_balance_unknown',
                'Payment unconfirmed. Do not take cash again. Check this payment or reopen the till.');
        details.setAttribute('aria-describedby',warning.id);
    }
    on(check,'click',()=>{
        if(check.hidden || !panel.open || trigger.disabled || refresh.disabled)return;
        const request=generation;
        reviewCash(async()=>{
            if(signal.aborted || !panel.open || generation!==request)return;
            await load();
            if(!signal.aborted && panel.open && generation===request+1)
                (check.hidden?close:check).focus();
        });
    });
    let unfinished;
    const review=document.createElement('button');
    review.type='button';
    review.id='shift-wallet-return';
    review.hidden=true;
    review.setAttribute('aria-haspopup','dialog');
    review.className='primary';
    panel.querySelector('footer').before(review);
    on(review,'click',()=>{
        if(review.hidden || !panel.open || trigger.disabled || !canLeave?.() || !unfinished)return;
        const sale=unfinished;
        panel.close();
        reviewReturn(sale);
    });
    on(details,'click',()=>{
        if(details.hidden || !panel.open || trigger.disabled || !canLeave?.())return;
        try{
            // A second tab may have posted or resolved cash since the snapshot.
            if(cashState()!==lastCashState){load();return;}
            openRegister();
        }
        catch{load();}
    });
    close.textContent=t('lang_back_to_sale','Back to sale');
    root.append(panel);

    let generation=0;
    function clear(){
        unfinished=undefined;
        check.hidden=warning.hidden=true;
        warning.textContent='';
        details.removeAttribute('aria-describedby');
        review.hidden=true;
        review.replaceChildren();
        details.hidden=true;
        rows.hidden=true;
        rows.replaceChildren();
    }
    function row(key,label,amount){
        if(!Number.isFinite(amount))throw Error('Invalid register amount');
        const term=document.createElement('dt');
        const value=document.createElement('dd');
        term.textContent=label;
        value.dataset.shift=key;
        const figure=document.createElement('bdi');
        figure.textContent=money(amount);
        value.append(figure);
        rows.append(term,value);
    }
    async function load(){
        if(refresh.disabled)return;
        const restore=document.activeElement===refresh || document.activeElement===details;
        const request=++generation;
        const current=()=>!signal.aborted && panel.open && request===generation;
        clear();
        refresh.disabled=true;
        refresh.textContent=t('lang_refresh','Refresh');
        status.textContent=t('lang_loading','Loading…');
        rows.setAttribute('aria-busy','true');
        try{
            // A payment may settle in another tab while the register read is
            // in flight. Repeat only the read once, never a payment command.
            const before=cashState();
            let data=await readShift();
            if(!current())return;
            const snapshot=data.walletReturn?before:cashState();
            if(before!==snapshot){
                data=await readShift();
                if(!current())return;
                if(!data.walletReturn && snapshot!==cashState())throw Error('Register changed');
            }
            if(data.walletReturn){
                status.textContent=t('lang_wallet_return_interrupted',
                    'Return saved. Finish the wallet update before handing back cash. Do not repeat the return.');
                if(reviewReturn && canLeave?.()){
                    unfinished=data.walletReturn;
                    review.textContent=t('lang_modern_review_return','Review refund')+' · ';
                    const number=document.createElement('bdi');
                    number.dir='ltr';
                    number.textContent='#'+unfinished.sale_number;
                    review.append(number);
                    review.hidden=false;
                }
                return;
            }
            row('expected',t('lang_expected_cash','Expected cash'),data.expected);
            row('opening',t('lang_opening_float','Opening Float'),data.opening);
            // A coincidental match in totals never establishes tender type.
            const invoices=data.invoiceOnly && data.collections===data.received && !data.refunds;
            const cashOnly=data.cashOnly && data.cashNet===data.received && !data.refunds;
            const cashSales=cashOnly && !data.previouslyBilled && !data.collections && data.total===data.received;
            if(!cashOnly && (data.cashNet || data.received || data.refunds))
                row('cash',t('lang_netrecpt','Net Receipts')+' · '+t('lang_cash','Cash'),data.cashNet);
            if(data.cashIn)row('in',t('lang_cash_in_title','Cash In'),data.cashIn);
            if(data.cashOut)row('out',t('lang_cash_out_title','Cash Out'),data.cashOut);
            const received=t('lang_paymentreceive','Payment Received');
            const invoiceLabel=t('lang_invoices_title','Invoices');
            if(invoices){
                const label=cashOnly?t('lang_cash_received','Cash received'):received;
                row('invoice-payments',invoiceLabel+' · '+label,data.collections);
            }else if(!cashSales){
                row('received',cashOnly?t('lang_cash_received','Cash received'):received,data.received);
                if(data.collections)row('collections',invoiceLabel,data.collections);
            }
            if(data.refunds){
                row('refunds',t('lang_refund','Refunds'),data.refunds);
                row('net',t('lang_netrecpt','Net Receipts'),data.net);
            }
            if(data.previouslyBilled>0)
                row('earlier',t('lang_register_previously_billed','Billed on an earlier shift'),data.previouslyBilled);
            if(data.outstanding>0)row('pending',t('lang_balance_due_2','Balance due'),data.outstanding);
            row('sales',cashSales?t('lang_cash_sales','Cash sales'):t('lang_total_sales','Total sales'),data.total);
            showPending(snapshot);
            rows.hidden=false;
            details.hidden=!openRegister || !canLeave?.();
            status.textContent=rows.firstChild.textContent+' '+rows.children[1].textContent;
        }catch{
            if(!current())return;
            clear();
            status.textContent=t('lang_register_load_failed','Unable to load this register.');
            refresh.textContent=t('lang_retry','Retry');
        }finally{
            if(current()){
                refresh.disabled=false;
                rows.removeAttribute('aria-busy');
                if(restore && (document.activeElement===document.body || document.activeElement===details))
                    refresh.focus();
            }
        }
    }
    on(trigger,'click',()=>{
        if(trigger.disabled || root.querySelector('dialog[open]'))return;
        refresh.disabled=false;
        panel.showModal();
        load();
    });
    on(refresh,'click',load);
    on(close,'click',()=>panel.close());
    on(panel,'close',()=>{
        if(panel.open)return;
        generation++;
        clear();
        refresh.disabled=false;
        status.textContent='';
    });
    return trigger;
}
