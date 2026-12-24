import { mountExchange } from './exchange.mjs';
import { decimalValue } from './weight.mjs';
import { mountApproval } from './approval.mjs';

export function mountRefund(root,{on,t,money,locale,digits=2,client,receipt,refresh,recorded,resumeScan,pointsChanged,exchanged,pickUnit,measure}) {
    const number=new Intl.NumberFormat(locale,{useGrouping:false,maximumFractionDigits:3}).format;
    const dialog=document.createElement('dialog');
    dialog.id='refund';
    dialog.setAttribute('aria-labelledby','refund-title');
    dialog.innerHTML=`
        <form>
            <h2 id="refund-title"></h2>
            <p dir="auto"></p>
            <section></section>
            <div role="alert"></div>
            <footer><button type="button"></button><button class="primary"></button></footer>
        </form>`;
    root.append(dialog);
    const get=selector=>dialog.querySelector(selector);
    const area=get('section'), note=get('p'), alert=get('[role=alert]');
    const back=get('[type=button]'), submit=get('.primary');
    const close=t('lang_close','Close');
    const title=t('lang_modern_return_items','Return items');
    const find=add(root.querySelector('.cart-heading')||root,'button',t('lang_modern_returns','Returns'));
    find.id='find-return';
    find.type='button';
    find.setAttribute('aria-haspopup','dialog');
    function lookup(number=''){
        get('h2').textContent=title;
        show('lookup',t('lang_modern_receipt_hint','Enter the full number printed on the receipt.'),
            t('lang_modern_find_return','Find receipt'));
        const label=add(area,'label',t('lang_modern_return_number','Receipt number'));
        const input=add(label,'input','');
        input.id='refund-number';
        input.dir='ltr';
        input.autocomplete='off';
        input.maxLength=129;
        input.required=true;
        input.value=number;
        input.focus();
        input.select();
    }
    on(find,'click',()=>{
        dialog.showModal();
        lookup();
    });
    let saved, state, review, command, splitQuote, busy=false;
    let approvalTarget;
    const approvalDialog=mountApproval(root,on,(method,value)=>client.authorize(approvalTarget,method,value),
        'refund',t('lang_modern_approve_return','Approve refund'),t);
    function approve(label,accepted,target=saved._id,heading){
        approvalTarget=target;
        approvalDialog(label,accepted,heading);
    }
    const exchange=client.exchange && mountExchange(root,{on,t,money,locale,digits,client,approve,pickUnit,measure,
        finished(result){
            attempted=true;
            refresh();
            exchanged?.(result);
            if(dialog.open)dialog.close();
        }
    });
    if(exchange && client.pendingExchange)queueMicrotask(()=>{
        if(dialog.isConnected)exchange.recover(client.pendingExchange);
    });
    const swap=exchange && add(get('footer'),'button',t('lang_exchange_items','Exchange items'));
    if(swap){
        swap.id='start-exchange';
        swap.type='submit';
        swap.hidden=true;
        swap.setAttribute('aria-haspopup','dialog');
    }
    function add(parent,tag,text) {
        const node=document.createElement(tag);
        node.textContent=text;
        parent.append(node);
        return node;
    }
    function lock(value) {
        busy=value;
        back.disabled=value;
        if(swap)swap.disabled=value;
        submit.disabled=value || !!get('#terminal-refund:not(:checked)');
        for(const input of area.querySelectorAll('input,button')) input.disabled=value;
        dialog.setAttribute('aria-busy',String(value));
    }
    function show(step,message,action) {
        state=step;
        if(swap)swap.hidden=step!=='select'||!review?.canExchange;
        area.replaceChildren();
        alert.textContent='';
        note.textContent=message;
        submit.hidden=!action;
        submit.disabled=busy;
        submit.textContent=action||'';
        back.textContent=['allocate','confirm'].includes(step)?t('lang_back','Back'):close;
    }
    const lineLabel=line=>line.unit?line.name+' · '+line.unit:line.name;
    function summary(name,amount) {
        const row=add(area,'div','');
        add(row,'span',name).dir='auto';
        if(amount!==undefined)add(row,'bdi',money(amount));
    }
    const walletLabel=t('lang_wallet','Wallet :').replace(/\s*[:：]\s*$/u,'');
    const walletReview=t('lang_wallet_return_review','Return saved. Check the wallet, stock and register before taking any further action. Do not refund again.');
    const pointsReview=t('lang_return_points_check','Refund saved. Check points, wallet, stock and register before continuing. Do not refund again.');
    const checkPoints=t('lang_points_check_refund','Check points');
    const finishLabel=t('lang_points_finish','Finish points update');
    function restored(value,preview=false){
        if(!Number.isInteger(value))return;
        const row=add(area,'div','');
        add(row,'span',preview?t('lang_restore_points_preview','Points to give back'):t('lang_restore_points','Points given back'));
        add(row,'bdi',value.toLocaleString(locale));
    }
    function points(value,preview=false){
        if(!Number.isInteger(value))return;
        const row=add(area,'div','');
        add(row,'span',preview?t('lang_return_points_preview','Points to remove'):t('lang_return_points','Earned points removed'));
        add(row,'bdi',value.toLocaleString(locale));
    }
    function breakdown(pair) {
        if(!pair)return;
        if(pair.Cash || pair.Wallet===undefined)summary(t('lang_cash','Cash'),pair.Cash);
        if(pair.Wallet!==undefined)summary(walletLabel,pair.Wallet);
        else summary(t('lang_card','Card'),pair.Card);
    }
    function history(info) {
        if (!info.history.length) return;
        if(info.canReprint&&receipt&&!receipt.dialog.open){
            const controls=add(area,'div','');
            controls.className='return-reprint';
            receipt.offer({_id:info.id,sale_number:info.number},controls);
        }
        add(area,'strong',t('lang_modern_prior_returns','Previous refunds'));
        for(const row of info.history) {
            summary(row.manualCard&&!row.allocation?t('lang_card','Card')+' · '+row.reference:row.reference,row.amount);
            breakdown(row.allocation);
            if(!row.pointsReview){restored(row.restored);points(row.points);}
            if(row.review) alert.textContent=row.pointsReview?pointsReview:row.walletReview?walletReview:t('lang_refund_review',
                'Refund recorded. Check stock and the register. Do not refund again.');
        }
        if(info.history.length>1)summary(t('lang_modern_total_refunded','Total refunded'),
            info.history.reduce((sum,row)=>sum+Number(row.amount),0));
    }
    function select(previous=[]) {
        splitQuote=null;
        show('select',t('lang_modern_choose_return','Enter the quantity to return for each item.'),
            t('lang_modern_review_return','Review refund'));
        if(!client.cashOnly)history(review);
        if(review.exchangeIssue)add(area,'p',review.exchangeIssue==='rewards'?
            t('lang_exchange_rewards_review','Check rewards in Sales history before exchanging items.'):
            t('lang_exchange_account_review','Check the original customer account before exchanging items.'));
        for(const line of review.lines) {
            const row=add(area,'div','');
            row.className='refund-line';
            const item=add(row,'span',line.name);
            add(item,'small',number(line.quantity)+' '+(line.unit||'')+' · '+money(line.amount));
            const controls=add(row,'span','');
            const minus=add(controls,'button','−');
            const input=add(controls,'input','');
            const plus=add(controls,'button','+');
            minus.type=plus.type='button';
            minus.setAttribute('aria-label',t('lang_modern_less_return','Return fewer')+' · '+lineLabel(line));
            plus.setAttribute('aria-label',t('lang_modern_more_return','Return more')+' · '+lineLabel(line));
            input.setAttribute('aria-label',title+' · '+lineLabel(line));
            input.max=String(line.quantity);
            input.inputMode='decimal';
            input.value=number(previous.find(entry=>entry.key===line.key)?.quantity||0);
        }
        if(client.cashOnly && review.history.length){
            const details=add(area,'details','');
            const heading=add(details,'summary',t('lang_modern_prior_returns','Previous refunds')+' · ');
            add(heading,'bdi',money(review.history.reduce((sum,row)=>sum+Number(row.amount),0)));
            for(const row of review.history){
                const entry=add(details,'div','');
                add(entry,'span',row.reference).dir='ltr';
                add(entry,'bdi',money(row.amount));
            }
        }
    }
    function step(input,delta){
        alert.textContent='';
        const value=decimalValue(input.value,locale,3)||0;
        input.value=number(Math.max(0,Math.min(Number(input.max),value+delta)));
        input.focus();
        input.select();
    }
    on(area,'click',event=>{
        if(!busy && event.target.matches('.refund-line button'))
            step(event.target.parentElement.querySelector('input'),event.target.textContent==='+'?1:-1);
    });
    on(area,'input',()=>{if(state==='select')alert.textContent='';});
    on(area,'keydown',event=>{
        if(state==='select' && event.target.matches('input') && ['ArrowUp','ArrowDown'].includes(event.key)){
            event.preventDefault();
            step(event.target,event.key==='ArrowUp'?1:-1);
        }
    });
    function unknownMessage(){
        if(review?.wallet)return t('lang_wallet_return_unknown','Check refund history and the customer wallet before taking any further action. Do not credit twice.');
        return review?.manualCard||command?.cardRefundConfirmed?t('lang_manual_card_unknown','Record unconfirmed. Check refund history and the terminal. Do not refund the card again.'):
            t('lang_refund_unknown','Refund unconfirmed. Check the sale and register before trying again.');
    }
    async function load(checkOnly=false,number,pointsOnly=false) {
        show('load',t('lang_loading_3','Loading…'));
        lock(true);
        try {
            const uncertainWallet=checkOnly&&review?.wallet;
            const checkRequest=checkOnly && client.cashOnly && command?.requestId;
            review=await client.review(number?{number}:{id:saved._id,...(checkRequest?{checkRequest,revision:command.revision,count:command.count}:{})});
            if(checkRequest && review.reviewAgain){
                show('restart',t('lang_refund_check_cash','No matching refund found yet. Check cash and the register before reviewing the items again.'),
                    t('lang_modern_return_items','Return items'));
                history(review);
                return;
            }
            if(checkRequest && review.recorded && review.recorded.return_amount===command.confirm){
                const result=review.recorded;
                show('done',t('lang_modern_refund_recorded','Refund recorded.'));
                summary(result.return_id,result.return_amount);
                recorded?.(saved,result);
                refresh();
                return;
            }
            if(number){
                saved={_id:review.id,sale_number:review.number};
                get('h2').textContent=title+' · ';
                add(get('h2'),'bdi','#'+review.number).dir='ltr';
            }
            if(!checkOnly && client.pendingReturn){
                const pending=client.pendingReturn(saved._id);
                if(pending){
                    command=pending;
                    return await load(true);
                }
            }
            if(review.pointsRecovery && client.finishPoints){
                const pending=review.pointsRecovery;
                show('points',t('lang_points_pending','Refund saved. Finish the points update only. Do not refund again.'),finishLabel);
                restored(pending.restored,true);
                points(pending.points,true);
                summary(review.history.at(-1).reference,review.history.at(-1).amount);
                if(review.otherReview)alert.textContent=t('lang_points_other_review','Check the remaining refund warnings in history.');
                return;
            }
            if(pointsOnly){
                show('history',t('lang_points_history','Check the saved refund below. Do not refund again.'));
                history(review);
                return;
            }
            if(checkOnly || review.unavailable) {
                if(uncertainWallet)review.wallet=true;
                const pending=!checkOnly&&review.walletPending;
                if(checkRequest){
                    show('unknown',unknownMessage(),t('lang_modern_check_refund','Check refund history'));
                    history(review);
                    return;
                }
                show('history',checkOnly?unknownMessage():
                    pending?t('lang_wallet_return_pending','Another wallet transaction is pending. Check its status before continuing. Do not repeat the payment or refund.'):
                    review.complete?t('lang_refunded','Refunded'):
                    review.loyaltyRestricted?t('lang_return_points_issuer','Check the original points ledger on the issuing till before refunding.'):
                    review.walletRestricted?t('lang_wallet_return_unavailable','Wallet return unavailable. Check the original payment and wallet ledger on the issuing till.'):
                    review.payment?.due?t('lang_modern_return_due','This receipt has an unpaid balance. Check the payment in Sales history before returning items.'):
                    t('lang_modern_cash_only_return','Cash refund unavailable. Check the original payment in Sales history.'),
                    pending?t('lang_wallet_check_again','Check wallet again'):undefined);
                if(!checkOnly && review.payment){
                    const {total,due,methods}=review.payment;
                    const labels={Cash:t('lang_cash','Cash'),Card:t('lang_card','Card'),UPI:t('lang_upi','UPI'),
                        Wallet:t('lang_wallet','Wallet :').replace(/\s*[:：]\s*$/u,''),Other:t('lang_modern_other_methods','Other payment methods')};
                    if(methods.length)add(area,'strong',t('lang_payment_details','Payment Details'));
                    if(due)summary(t('lang_sale_total','Sale total'),total);
                    if(!methods.length)summary(t('lang_paid','Paid'),0);
                    for(const {method,amount} of methods)summary(labels[method],amount);
                    if(due)summary(t('lang_balance_due_2','Balance due'),due);
                    else summary(t('lang_sale_total','Sale total'),total);
                }
                history(review);
                refresh();
            } else select();
        } catch (error) {
            if(number){
                lookup(number);
                alert.textContent=error.status===404?t('lang_modern_return_missing','Check the receipt number and branch.'):
                    t('lang_modern_return_load','Could not check this receipt. Open Sales history to review it.');
                return;
            }
            if(checkOnly && client.cashOnly){
                show('unknown',unknownMessage(),t('lang_modern_check_refund','Check refund history'));
                return;
            }
            show('error',t('lang_modern_return_load','Could not check this receipt. Open Sales history to review it.'));
        } finally {
            lock(false);
            (get('input')||(review?.walletPending&&!submit.hidden?submit:back)).focus();
            get('input')?.select();
        }
    }
    function allocate(result,lines,swapping=false){
        splitQuote=result;
        command={lines,swapping,limits:result.limits};
        show('allocate',result.wallet?t('lang_wallet_return_split','Enter the cash refund to see the amount to credit to the wallet.'):
            t('lang_refund_split_choose','Enter the cash refund to see the amount for the original card.'),
            swapping?t('lang_exchange_items','Exchange items'):t('lang_modern_review_return','Review refund'));
        summary(t('lang_refundpaytotal_title','Return Total'),result.amount);
        const label=add(area,'label','');
        const {min,max}=result.limits;
        const range=t('lang_refund_cash_range','Cash refund from {min} to {max}')
            .replace('{min}',money(min)).replace('{max}',money(max));
        add(label,'span',range);
        const input=add(label,'input','');
        input.id='refund-cash';
        input.setAttribute('aria-describedby','refund-cash-alert');
        alert.id='refund-cash-alert';
        input.inputMode='decimal';
        input.required=true;
        input.autocomplete='off';
        const row=add(area,'div','');
        add(row,'span',result.wallet?walletLabel:t('lang_card','Card'));
        const rest=add(row,'bdi','—');
        rest.setAttribute('aria-live','polite');
        input.oninput=()=>{
            const amount=decimalValue(input.value,locale,digits);
            input.removeAttribute('aria-invalid');
            alert.textContent='';
            rest.textContent=amount>=min&&amount<=max?money(result.amount-amount):'—';
        };
    }
    async function confirm(lines,cash,swapping=false) {
        lock(true);
        try {
            const input={id:saved._id,revision:review.revision,lines,cash,
                ...(client.cashOnly?{count:review.history.length}:{}),...(swapping?{forExchange:true}:{})};
            const result=await client.review(input);
            if(result.limits){allocate(result,lines,swapping);return;}
            if(swapping){
                if(!result.canExchange||!result.confirm) {await load();return;}
                if(result.allocation){
                    input.method=result.wallet?'Wallet':'Cash, Card';
                    input.cash=result.allocation.Cash;
                }else if(result.manualCard)input.method='Card';
                exchange.open(input,result);
                return;
            }
            if(!result.confirm) { await load(); return; }
            command={...input,confirm:result.confirm,...(client.cashOnly?{requestId:result.requestId}:{})};
            show('confirm',result.allocation?.Wallet>0?
                t('lang_wallet_return_confirm','Recording this refund credits the original customer wallet. Check the amounts before continuing.'):
                result.manualCard?
                t('lang_modern_terminal_record','Only record a refund already completed on the card terminal. Posnic will not send money.'):
                t('lang_modern_cash_return','Check the items and cash refund before recording it.'),
                t('lang_modern_record_return','Record refund'));
            for(const line of result.selected) summary(number(line.quantity)+' × '+lineLabel(line),line.amount);
            if(result.discount)summary(t('lang_discount_title','Discount'),-result.discount);
            if(result.roundOff)summary(t('lang_round_off','Round off'),result.roundOff);
            restored(result.restored,true);
            points(result.points,true);
            summary(t('lang_refundpaytotal_title','Return Total'),result.amount);
            breakdown(result.allocation);
            if(result.manualCard){
                const label=add(area,'label','');
                label.className='card-confirmation';
                const check=add(label,'input','');
                check.id='terminal-refund';
                check.type='checkbox';
                check.required=true;
                add(label,'span',t('lang_modern_terminal_verified','I verified the card refund of {amount}.')
                    .replace('{amount}',money(result.allocation?.Card??result.amount)));
                check.onchange=()=>{submit.disabled=!check.checked;};
            }
            review=result;
        } catch {
            show('error',t('lang_modern_stale_return','Check the receipt and quantities again.'),t('lang_retry','Retry'));
        } finally { lock(false); (get('#refund-cash')||back).focus(); }
    }
    let attempted=false;
    async function record(token) {
        if(busy || state!=='confirm')return;
        attempted=true;
        lock(true);
        try {
            const result=await client.record({...command,approval_token:token});
            show('done',t('lang_modern_refund_recorded','Refund recorded.'));
            recorded?.(saved,result);
            if(Number.isInteger(result.points_reversed)){
                pointsChanged?.(saved.sale_number);
                if(!result.review_required?.includes('loyalty')){
                    restored(result.points_restored);
                    points(result.points_reversed);
                }
            }
            summary(review.manualCard&&!review.allocation?t('lang_card','Card')+' · '+result.return_id:result.return_id,result.return_amount);
            breakdown(review.allocation);
            if(result.review_required?.includes('loyalty') && client.finishPoints){
                submit.hidden=false;
                submit.textContent=checkPoints;
                state='checkPoints';
            }
            if(result.review_required?.length)alert.textContent=result.review_required.includes('loyalty')?
                (result.review_required.length===1?t('lang_points_incomplete','Points update incomplete. Check points on this till. Do not refund again.'):pointsReview):
                result.review_required.includes('wallet')?walletReview:t('lang_refund_review',
                'Refund recorded. Check stock and the register. Do not refund again.');
            refresh();
        } catch(error) {
            if([403,404,409,422].includes(error.status))
                show('error',t('lang_modern_return_refused','Refund refused. Check the bill and your permissions.'),t('lang_retry','Retry'));
            else show('unknown',unknownMessage(),
                t('lang_modern_check_refund','Check refund history'));
        } finally { lock(false); back.focus(); }
    }
    async function finishPoints(token){
        if(busy || state!=='points')return;
        attempted=true;
        lock(true);
        const pending=review.pointsRecovery;
        try{
            await client.finishPoints({id:saved._id,...pending,approval_token:token});
            show('done',t('lang_points_finished','Points updated. No second refund was issued.'));
            restored(pending.restored);
            points(pending.points);
            summary(review.history.at(-1).reference,review.history.at(-1).amount);
            if(review.otherReview)alert.textContent=t('lang_points_other_review','Check the remaining refund warnings in history.');
            pointsChanged?.(saved.sale_number);
            refresh();
        }catch{
            show('checkPoints',t('lang_points_uncertain','Points update unconfirmed. Check history on the issuing till. Do not refund again.'),checkPoints);
        }finally{lock(false);back.focus();}
    }
    on(get('form'),'submit',event=>{
        event.preventDefault();
        if(busy||submit.hidden)return;
        if(state==='restart'){
            try{
                client.acknowledge(saved._id,command.requestId);
                select();
                get('input')?.focus();
                get('input')?.select();
            }catch{
                show('unknown',unknownMessage(),t('lang_modern_check_refund','Check refund history'));
            }
            return;
        }
        if(state==='points'){
            if(review.approval)approve(finishLabel+' · #'+saved.sale_number,finishPoints);
            else finishPoints();
        } else if(state==='checkPoints')load(false,undefined,true);
        else if(state==='lookup'){
            const number=get('input').value.trim().replace(/^#/,'').trim();
            if(number) load(false,number);
            else get('input').focus();
        } else if(state==='select'){
            const lines=[];
            for(const [i,input] of Array.from(area.querySelectorAll('input')).entries()){
                const line=review.lines[i];
                const quantity=decimalValue(input.value,locale,3);
                if(!Number.isFinite(quantity)||quantity>line.quantity||(line.whole&&!Number.isInteger(quantity))){
                    alert.textContent=t('lang_modern_check_quantity','Check the return quantity for this item.');
                    input.focus();
                    input.select();
                    return;
                }
                if(quantity>0)lines.push({key:line.key,quantity});
            }
            if(!lines.length){
                alert.textContent=t('lang_modern_choose_return','Enter the quantity to return for each item.');
                get('input')?.focus();
                return;
            }
            confirm(lines,undefined,!!swap && !swap.hidden && event.submitter===swap);
        } else if(state==='allocate'){
            const input=get('#refund-cash');
            const cash=decimalValue(input.value,locale,digits);
            if(!(cash>=command.limits.min&&cash<=command.limits.max)){
                input.setAttribute('aria-invalid','true');
                alert.textContent=t('lang_refund_cash_invalid','Cash refund must be between {min} and {max}.')
                    .replace('{min}',money(command.limits.min)).replace('{max}',money(command.limits.max));
                input.focus();
                input.select();
                return;
            }
            confirm(command.lines,cash,command.swapping);
        } else if(state==='confirm'){
            if(review.manualCard){
                if(!get('#terminal-refund')?.checked)return;
                command.cardRefundConfirmed=true;
            }
            const detail=review.allocation?' · '+t('lang_cash','Cash')+' '+money(review.allocation.Cash)+
                ' · '+(review.wallet?walletLabel:t('lang_card','Card'))+' '+money(review.allocation.Wallet??review.allocation.Card):'';
            if(review.approval)approve('\u2066#'+saved.sale_number+'\u2069 · '+money(review.amount)+detail,record);
            else record();
        } else load(state==='unknown');
    });
    on(dialog,'cancel',event=>{ if(busy)event.preventDefault(); });
    on(back,'click',()=>{
        if(state==='confirm'&&splitQuote&&command.cash!==undefined){
            const {lines,cash}=command;
            allocate(splitQuote,lines);
            const input=get('#refund-cash');
            input.value=number(cash);
            input.oninput();
            input.focus();
            input.select();
        }else if(['confirm','allocate'].includes(state)){select(command.lines);get('input')?.focus();}
        else dialog.close();
    });
    let refreshReceipt;
    on(dialog,'close',()=>{
        // Native close is queued. A previous cancel may arrive after reopen.
        if(dialog.open)return;
        const refresh=refreshReceipt;
        refreshReceipt=null;
        if(attempted)refresh?.();
        if(state==='done' && client.acknowledge && command?.requestId){
            try{client.acknowledge(saved._id,command.requestId);}catch{/* Keep the read-only check on the next visit. */}
        }
        if(state==='done' && !root.querySelector('dialog[open]'))resumeScan?.();
        attempted=false;
    });
    function open(sale,afterAttempt){
        if(busy || dialog.open)return;
        saved=sale;
        attempted=false;
        get('h2').textContent=title+' · ';
        add(get('h2'),'bdi','#'+sale.sale_number).dir='ltr';
        dialog.showModal();
        refreshReceipt=afterAttempt;
        load();
    }
    return {dialog,find,open,get pending(){return busy||!!exchange?.pending;},offer(sale,...targets){
        for(const target of targets){
            const button=add(target,'button',title);
            button.type='button';
            button.className='return-items';
            button.setAttribute('aria-haspopup','dialog');
            button.onclick=()=>open(sale);
        }
    }};
}
