import { appendQuantity, wholeUnitMessage } from './quantity.labels.mjs';
import { mountLineFinder } from './line-finder.mjs';
import { refundLabels } from './refund.labels.mjs';
import { mountExchange } from './exchange.mjs';
import { decimalValue, quantityValue } from './weight.mjs';
import { mountApproval } from './approval.mjs';

export function mountRefund(root,{on,t,money,locale,digits=2,client,receipt,refresh,recorded,unconfirmed,resumeScan,pointsChanged,exchanged,pickUnit,measure}) {
    const words=refundLabels(t);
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
    alert.id='refund-input-error';
    const back=get('[type=button]'), submit=get('.primary');
    const close=t('lang_close','Close');
    const title=words.returnItems;
    const find=add(root.querySelector('.cart-heading')||root,'button',words.returns);
    find.id='find-return';
    find.type='button';
    find.setAttribute('aria-haspopup','dialog');
    function lookup(number=''){
        get('h2').textContent=title;
        show('lookup',words.receiptHint,
            words.findReturn);
        const label=add(area,'label',words.returnNumber);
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
    function checkPendingExchange(receiptId){
        guardReceipts();
        if(receiptBlocked()){
            if(!dialog.open){
                warningOnly=true;
                dialog.showModal();
            }
            return true;
        }
        const pending=client.readPendingExchange?.();
        if(!pending||!exchange)return false;
        // History can still open another receipt. The general launcher resumes recovery.
        if(receiptId && pending.exchangeReturn.id!==receiptId)return false;
        exchange.recover(pending);
        return true;
    }
    on(find,'click',()=>{
        if(checkPendingExchange())return;
        dialog.showModal();
        lookup();
    });
    let saved, state, review, command, splitQuote, busy=false;
    let approvalTarget;
    const approvalDialog=mountApproval(root,on,(method,value)=>client.authorize(approvalTarget,method,value),
        'refund',words.approveReturn,t);
    function approve(label,accepted,target=saved._id,heading){
        approvalTarget=target;
        approvalDialog(label,accepted,heading);
    }
    const previewOnly=!client.exchange && typeof client.previewExchange==='function';
    const exchangeClient=client.readPendingExchange ? {
        ...client,
        onAccessDenied(){denied=true;guardReceipts();},
        onUnresolved(){if(dialog.open)dialog.close();if(!receiptBlocked())resumeScan?.();}
    } : client;
    const exchange=(client.exchange||previewOnly) && mountExchange(root,{on,t,money,locale,digits,client:exchangeClient,approve,pickUnit,measure,
        finished(result){
            // A completed receipt belongs only to the till that opened it.
            if(receiptBlocked()){
                if(dialog.open)dialog.close();
                return;
            }
            attempted=true;
            refresh();
            exchanged?.(result);
            if(dialog.open)dialog.close();
            if(!root.querySelector('dialog[open]'))resumeScan?.();
        }
    });
    // A pending exchange can remain open above its original refund. Keep both
    // receipts private when another tab changes the active cashier or drawer.
    let denied=false,warningOnly=false;
    const guards=[];
    const receiptBlocked=()=>denied || !!client.checkoutMismatch?.();
    function guardReceipts(){
        const blocked=receiptBlocked();
        // A launcher opened on the wrong till has no draft to resume.
        if(!blocked && warningOnly){
            warningOnly=false;
            if(dialog.open)dialog.close();
        }
        for(const guard of guards)guard(blocked);
    }
    if(client.checkoutMismatch){
        for(const panel of [dialog,exchange?.dialog].filter(Boolean)){
            const heading=panel.getAttribute('aria-labelledby');
            const warning=add(panel,'div','');
            warning.className='receipt-context';
            warning.hidden=true;
            const reason=add(warning,'p','');
            reason.id=panel.id+'-context';
            reason.setAttribute('role','alert');
            const close=add(warning,'button',t('lang_close','Close'));
            close.type='button';
            on(close,'click',()=>{
                if(busy||exchange?.pending)return;
                if(panel!==dialog && dialog.open)dialog.close();
                panel.close();
            });
            let previous;
            guards.push(blocked=>{
                if(blocked){
                    reason.textContent=denied?t('lang_you_do_not_have_permission_for_that','You do not have permission for that.'):
                        t('lang_credit_check_original_till','Check on the original till');
                }
                if(warning.hidden===!blocked)return;
                if(blocked && panel.contains(document.activeElement))previous=document.activeElement;
                warning.hidden=!blocked;
                panel.toggleAttribute('data-context-changed',blocked);
                panel.setAttribute('aria-labelledby',blocked?reason.id:heading);
                if(!panel.open)return;
                if(blocked)close.focus();
                else if(document.activeElement===close || panel.contains(document.activeElement)){
                    if(previous?.isConnected)previous.focus();
                    else panel.focus();
                }
            });
        }
        on(window,'storage',event=>{
            if(event.key===null || ['cash_register_id','branch_id_set','userid'].includes(event.key))guardReceipts();
        });
        on(window,'focus',guardReceipts);
        on(document,'visibilitychange',guardReceipts);
        guardReceipts();
    }
    if(exchange && client.pendingExchange)queueMicrotask(()=>{
        if(dialog.isConnected&&!receiptBlocked())exchange.recover(client.pendingExchange);
    });
    const swap=exchange && add(get('footer'),'button',previewOnly?
        t('lang_exchange_review','Review exchange'):words.exchangeItems);
    if(swap){
        swap.id='start-exchange';
        swap.type='submit';
        swap.hidden=true;
        swap.setAttribute('aria-haspopup','dialog');
        // Starting the review temporarily disables this button, so native
        // dialog restoration may have no focused opener to return to.
        on(exchange.dialog,'close',()=>{
            if(dialog.open&&!exchange.dialog.open&&!busy&&!swap.hidden&&
                (document.activeElement===document.body||document.activeElement===dialog))swap.focus();
        });
    }
    function add(parent,tag,text) {
        const node=document.createElement(tag);
        node.textContent=text;
        parent.append(node);
        return node;
    }
    // Search within this receipt only. Keep selected quantities in their
    // original order and visible when the cashier looks for another item.
    let lastLine,selectionReview;
    const finder=mountLineFinder({dialog,area,on,t,locale,prefix:'refund',selector:'.refund-line',
        label:i=>lineLabel(review.lines[i]),codes:i=>review.lines[i].codes,
        enter(row){
            const input=row?.querySelector('input');
            input?.focus();
            input?.select();
        }
    });
    on(area,'focusin',event=>{
        if(event.target.matches('.refund-line input'))lastLine=event.target.closest('.refund-line').dataset.line;
    });

    function lock(value) {
        finder.lock(value);
        busy=value;
        back.disabled=value;
        if(swap)swap.disabled=value;
        submit.disabled=value || !!get('#terminal-refund:not(:checked)');
        for(const input of area.querySelectorAll('input,button')) input.disabled=value;
        dialog.setAttribute('aria-busy',String(value));
    }
    function show(step,message,action) {
        finder.hide();
        state=step;
        if(swap)swap.hidden=step!=='select'||!(previewOnly?review?.canPreviewExchange:review?.canExchange);
        area.replaceChildren();
        alert.textContent='';
        note.textContent=message;
        submit.hidden=!action;
        submit.disabled=busy;
        submit.textContent=action||'';
        back.textContent=['allocate','confirm'].includes(step)?words.back:close;
    }
    const baseNumber=new Intl.NumberFormat(locale,{maximumFractionDigits:9}).format;
    const lineLabel=line=>[line.name,line.base ? number(line.quantity)+' '+line.unit+' = '+
        baseNumber(line.base.quantity)+' '+line.base.unit : line.unit,...(line.codes||[])].filter(Boolean).join(' · ');
    function returnQuantity(parent,line){
        appendQuantity(parent,line,number);
        if(line.base){
            parent.append(' = ');
            appendQuantity(parent,line.base,baseNumber);
        }
    }
    function summary(name,amount) {
        const row=add(area,'div','');
        add(row,'span',name).dir='auto';
        if(amount!==undefined)add(row,'bdi',money(amount));
    }
    const walletLabel=t('lang_wallet','Wallet :').replace(/\s*[:：]\s*$/u,'');
    const walletReview=words.walletReturnReview;
    const pointsReview=words.returnPointsCheck;
    const checkPoints=words.pointsCheckRefund;
    const finishLabel=words.pointsFinish;
    function restored(value,preview=false){
        if(!Number.isInteger(value))return;
        const row=add(area,'div','');
        add(row,'span',preview?words.restorePointsPreview:words.restorePoints);
        add(row,'bdi',value.toLocaleString(locale));
    }
    function points(value,preview=false){
        if(!Number.isInteger(value))return;
        const row=add(area,'div','');
        add(row,'span',preview?words.returnPointsPreview:words.returnPoints);
        add(row,'bdi',value.toLocaleString(locale));
    }
    function breakdown(pair) {
        if(!pair)return;
        // The last row is emphasized. Put the amount to hand back there.
        if(pair.Wallet!==undefined){
            if(pair.Wallet)summary(walletLabel,pair.Wallet);
            if(pair.Cash)summary(t('lang_cash','Cash'),pair.Cash);
            return;
        }
        summary(t('lang_cash','Cash'),pair.Cash);
        summary(t('lang_card','Card'),pair.Card);
    }
    function history(info) {
        if (!info.history.length) return;
        if(info.canReprint&&receipt&&!receipt.dialog.open){
            const controls=add(area,'div','');
            controls.className='return-reprint';
            receipt.offer({_id:info.id,sale_number:info.number},controls);
        }
        add(area,'strong',words.priorReturns);
        for(const row of info.history) {
            summary(row.manualCard&&!row.allocation?t('lang_card','Card')+' · '+row.reference:row.reference,row.amount);
            breakdown(row.allocation);
            if(!row.pointsReview){restored(row.restored);points(row.points);}
            if(row.review) alert.textContent=row.pointsReview?pointsReview:row.walletReview?walletReview:words.refundReview;
        }
        if(info.history.length>1)summary(words.totalRefunded,
            info.history.reduce((sum,row)=>sum+Number(row.amount),0));
    }
    function select(previous=[],itemQuery='') {
        splitQuote=null;
        show('select',words.chooseReturn,
            words.reviewReturn);
        if(!client.cashOnly)history(review);
        if(review.exchangeIssue)add(area,'p',review.exchangeIssue==='rewards'?
            words.exchangeRewardsReview:
            words.exchangeAccountReview);
        for(const line of review.lines) {
            const row=add(area,'div','');
            row.className='refund-line';
            row.dataset.line=line.key;
            const item=add(row,'span',line.name);
            if(line.codes?.length){
                const codes=add(item,'small','');
                codes.className='refund-codes';
                for(const code of line.codes)add(codes,'bdi',code);
            }
            const available=add(item,'small','');
            returnQuantity(available,line);
            available.append(' · ');
            add(available,'bdi',money(line.amount));
            const controls=add(row,'span','');
            const minus=add(controls,'button','−');
            const input=add(controls,'input','');
            const plus=add(controls,'button','+');
            minus.type=plus.type='button';
            minus.setAttribute('aria-label',words.lessReturn+' · '+lineLabel(line));
            plus.setAttribute('aria-label',words.moreReturn+' · '+lineLabel(line));
            input.setAttribute('aria-label',title+' · '+lineLabel(line));
            input.max=String(line.quantity);
            input.inputMode=line.whole?'numeric':'decimal';
            input.setAttribute('aria-describedby',alert.id);
            if(review.lines.length>1)input.setAttribute('aria-keyshortcuts','Control+ArrowUp Control+ArrowDown');
            input.value=number(previous.find(entry=>entry.key===line.key)?.quantity||0);
        }
        if(!previous.length){
            // The confirmation quote may contain only selected lines.
            selectionReview=review;
            lastLine=null;
        }
        // The search is a visual hint. Only an explicit quantity edit selects a return.
        const onlyItem=review.lines.length===1 && itemQuery &&
            review.lines[0].name.normalize().toLowerCase().includes(itemQuery.normalize().toLowerCase());
        if(review.lines.length>=6 || (itemQuery && !onlyItem))finder.show(itemQuery);
        if(client.cashOnly && review.history.length){
            const details=add(area,'details','');
            const heading=add(details,'summary',words.priorReturns+' · ');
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
        const value=quantityValue(input.value,locale)||0;
        const next=input.inputMode==='numeric' && !Number.isInteger(value)?
            (delta>0?Math.ceil(value):Math.floor(value)):value+delta;
        input.value=number(Math.max(0,Math.min(Number(input.max),next)));
        input.removeAttribute('aria-invalid');
        input.focus();
        input.select();
    }
    on(area,'click',event=>{
        if(!busy && event.target.matches('.refund-line button'))
            step(event.target.parentElement.querySelector('input'),event.target.textContent==='+'?1:-1);
    });
    on(area,'input',event=>{
        if(state!=='select')return;
        event.target.removeAttribute('aria-invalid');
        alert.textContent='';
    });
    on(area,'keydown',event=>{
        if(!busy && state==='select' && !event.isComposing && event.ctrlKey && !event.altKey &&
            !event.metaKey && !event.shiftKey && event.target.matches('.refund-line input') &&
            ['ArrowUp','ArrowDown'].includes(event.key)){
            const inputs=[...area.querySelectorAll('.refund-line input:enabled')];
            const next=inputs[inputs.indexOf(event.target)+(event.key==='ArrowUp'?-1:1)];
            event.preventDefault();
            if(next){next.focus();next.select();}
            return;
        }
        if(!busy && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey &&
            event.target.matches('.refund-line input') && ['ArrowUp','ArrowDown','+','-'].includes(event.key)){
            event.preventDefault();
            step(event.target,['ArrowUp','+'].includes(event.key)?1:-1);
        }
    });
    function unknownMessage(){
        if(review?.wallet)return words.walletReturnUnknown;
        return review?.manualCard||command?.cardRefundConfirmed?words.manualCardUnknown:
            words.refundUnknown;
    }
    async function load({checkOnly=false,number,pointsOnly=false,itemQuery='',recheckingWallet=false}={}) {
        show('load',t('lang_loading_3','Loading…'));
        lock(true);
        try {
            const uncertainWallet=checkOnly&&review?.wallet;
            const checkRequest=checkOnly && client.cashOnly && command?.requestId;
            review=await client.review(number?{number}:{id:saved._id,...(checkRequest?{checkRequest,revision:command.revision,count:command.count}:{})});
            if(checkRequest && review.reviewAgain){
                show('restart',review.wallet?words.walletReturnUnknown:words.refundCheckCash,
                    words.returnItems);
                history(review);
                return;
            }
            if(checkRequest && review.recorded && review.recorded.return_amount===command.confirm){
                const result=review.recorded;
                if(result.earlierShift)return earlierDone(result.allocation.Wallet);
                show('done',words.refundRecorded);
                summary(result.return_id,result.return_amount);
                breakdown(result.allocation);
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
                    return await load({checkOnly:true});
                }
            }
            if(review.walletRecovery && client.finishWallet){
                const pending=review.walletRecovery;
                command={requestId:pending.requestId,confirm:pending.amount};
                show('walletRecovery',pending.earlierShift?words.earlierWallet:words.walletInterrupted,words.walletFinish);
                if(pending.earlierShift)summary(walletLabel,pending.walletAmount);
                else summary(pending.reference,pending.amount);
                return;
            }
            if(review.pointsRecovery && client.finishPoints){
                const pending=review.pointsRecovery;
                show('points',words.pointsPending,finishLabel);
                restored(pending.restored,true);
                points(pending.points,true);
                summary(review.history.at(-1).reference,review.history.at(-1).amount);
                if(review.otherReview)alert.textContent=words.pointsOtherReview;
                return;
            }
            if(pointsOnly){
                show('history',words.pointsHistory);
                history(review);
                return;
            }
            if(checkOnly || review.unavailable) {
                if(uncertainWallet)review.wallet=true;
                const walletCheck=!checkOnly && !review.complete &&
                    (review.walletCheck==='missing' || review.walletCheck==='pending');
                if(checkRequest){
                    show('unknown',unknownMessage(),words.checkRefund);
                    history(review);
                    return;
                }
                show(walletCheck?'checkWallet':'history',checkOnly?unknownMessage():
                    walletCheck && review.walletCheck==='missing'?t('lang_wallet_mismatch',
                        'Wallet history differs between tills. Check the original till before trying again.'):
                    walletCheck?words.walletReturnPending:
                    review.complete?t('lang_refunded','Refunded'):
                    review.loyaltyRestricted?words.returnPointsIssuer:
                    review.walletReadOnly?words.walletReadOnly:
                    review.walletRestricted?words.walletReturnUnavailable:
                    review.payment?.due?words.returnDue:
                    words.cashOnlyReturn,
                    walletCheck?words.walletCheckAgain:undefined);
                if(!checkOnly && review.payment){
                    const {total,due,methods}=review.payment;
                    const labels={Cash:t('lang_cash','Cash'),Card:t('lang_card','Card'),UPI:t('lang_upi','UPI'),
                        Wallet:t('lang_wallet','Wallet :').replace(/\s*[:：]\s*$/u,''),Other:words.otherMethods};
                    if(methods.length)add(area,'strong',t('lang_payment_details','Payment Details'));
                    if(due)summary(t('lang_sale_total','Sale total'),total);
                    if(!methods.length)summary(t('lang_paid','Paid'),0);
                    for(const {method,amount} of methods)summary(labels[method],amount);
                    if(due)summary(t('lang_balance_due_2','Balance due'),due);
                    else summary(t('lang_sale_total','Sale total'),total);
                }
                history(review);
                refresh();
            } else select([],itemQuery);
        } catch (error) {
            if(error.exchangeUnconfirmed){
                show('error',t('lang_exchange_unknown','Exchange unconfirmed. Do not move cash or repeat the exchange. Check the same request.'));
                return;
            }
            if(number){
                lookup(number);
                alert.textContent=error.status===404?words.returnMissing:
                    error.response?.code==='RECEIPT_CURRENCY_MISMATCH'?words.currencyCheck:words.returnLoad;
                return;
            }
            if(checkOnly && client.cashOnly){
                show('unknown',unknownMessage(),words.checkRefund);
                return;
            }
            if(recheckingWallet && (error.status===0 || error.status===408 || error.status>=500)){
                show('checkWallet',t('lang_pm_connection_error','Could not connect. Check your connection and try again.'),
                    words.walletCheckAgain);
                return;
            }
            show('error',words.returnLoad);
        } finally {
            lock(false);
            (get('input')||(state==='checkWallet'?submit:back)).focus();
            get('input')?.select();
        }
    }
    function allocate(result,lines,swapping=false){
        splitQuote=result;
        command={lines,swapping,limits:result.limits};
        show('allocate',result.wallet?words.walletReturnSplit:
            words.refundSplitChoose,
            swapping?words.exchangeItems:words.reviewReturn);
        summary(t('lang_refundpaytotal_title','Return Total'),result.amount);
        const label=add(area,'label','');
        const {min,max}=result.limits;
        const range=words.refundCashRange
            .replace('{min}',money(min)).replace('{max}',money(max));
        add(label,'span',range);
        const input=add(label,'input','');
        input.id='refund-cash';
        input.setAttribute('aria-describedby',alert.id);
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
                if(!(previewOnly?result.canPreviewExchange:result.canExchange)||!result.confirm) {await load();return;}
                if(result.allocation){
                    input.method=result.wallet?'Wallet':'Cash, Card';
                    input.cash=result.allocation.Cash;
                }else if(result.manualCard)input.method='Card';
                exchange.open(input,result);
                return;
            }
            if(!result.confirm) { await load(); return; }
            command={...input,confirm:result.confirm,...(client.cashOnly?{requestId:result.requestId,...(result.wallet?{allocation:result.allocation}:{})}:{})};
            show('confirm',result.allocation?.Wallet>0?
                words.walletReturnConfirm:
                result.manualCard?
                words.terminalRecord:
                words.cashReturn,
                words.recordReturn);
            const units=result.selected.some(line=>line.base);
            for(const line of result.selected){
                const row=add(area,'div','');
                const label=add(row,'span','');
                if(!units){
                    appendQuantity(label,line,number);
                    label.append(' × ');
                }
                add(label,'bdi',line.name);
                for(const code of line.codes||[]){
                    label.append(' · ');
                    add(label,'bdi',code);
                }
                if(units)returnQuantity(add(label,'small',''),line);
                if(line.amount!==undefined)add(row,'bdi',money(line.amount));
            }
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
                add(label,'span',words.terminalVerified
                    .replace('{amount}',money(result.allocation?.Card??result.amount)));
                check.onchange=()=>{submit.disabled=!check.checked;};
            }
            review=result;
        } catch(error) {
            show('error',returnMessage(error,words.staleReturn),t('lang_retry','Retry'));
        } finally { lock(false); (get('#refund-cash')||back).focus(); }
    }
    function returnMessage(error,fallback){
        return error?.response?.measurementChanged===true?
            t('lang_hold_unit_changed','Selling unit changed.')+' '+words.staleReturn:fallback;
    }
    let attempted=false;
    async function record(token) {
        if(busy || state!=='confirm')return;
        attempted=true;
        lock(true);
        try {
            const result=await client.record({...command,approval_token:token});
            show('done',words.refundRecorded);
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
                (result.review_required.length===1?words.pointsIncomplete:pointsReview):
                result.review_required.includes('wallet')?walletReview:words.refundReview;
            refresh();
        } catch(error) {
            if([403,404,409,422].includes(error.status))
                show('error',returnMessage(error,words.returnRefused),t('lang_retry','Retry'));
            else {
                show('unknown',unknownMessage(),words.checkRefund);
                unconfirmed?.(saved,words.checkRefund);
            }
        } finally { lock(false); back.focus(); }
    }
    function earlierDone(amount){
        show('done',words.earlierWalletDone);
        summary(walletLabel,amount);
        refresh();
    }
    async function finishWallet(){
        attempted=true;
        lock(true);
        try{
            const result=await client.finishWallet({
                id:saved._id,revision:review.revision,finishWallet:command.requestId,
                ...(review.walletRecovery.earlierShift && {earlierShift:true,walletAmount:review.walletRecovery.walletAmount})
            });
            if(result?.return_id!==review.walletRecovery.reference || result.return_amount!==command.confirm)
                throw Error();
            if(result.earlierShift)return earlierDone(result.refund_allocation.Wallet);
            show('done',words.refundRecorded);
            summary(result.return_id,result.return_amount);
            breakdown(result.refund_allocation);
            recorded?.(saved,result);
            refresh();
        }catch{
            show('unknown',words.walletReturnUnknown,words.checkRefund);
        }finally{lock(false);back.focus();}
    }
    async function finishPoints(token){
        if(busy || state!=='points')return;
        attempted=true;
        lock(true);
        const pending=review.pointsRecovery;
        try{
            await client.finishPoints({id:saved._id,...pending,approval_token:token});
            show('done',words.pointsFinished);
            restored(pending.restored);
            points(pending.points);
            summary(review.history.at(-1).reference,review.history.at(-1).amount);
            if(review.otherReview)alert.textContent=words.pointsOtherReview;
            pointsChanged?.(saved.sale_number);
            refresh();
        }catch{
            show('checkPoints',words.pointsUncertain,checkPoints);
        }finally{lock(false);back.focus();}
    }
    on(get('form'),'submit',event=>{
        event.preventDefault();
        if(busy||submit.hidden)return;
        if(state==='walletRecovery')return finishWallet();
        if(state==='restart'){
            try{
                client.acknowledge(saved._id,command.requestId);
                select();
                get('input')?.focus();
                get('input')?.select();
            }catch{
                show('unknown',unknownMessage(),words.checkRefund);
            }
            return;
        }
        if(state==='points'){
            if(review.approval)approve(finishLabel+' · #'+saved.sale_number,finishPoints);
            else finishPoints();
        } else if(state==='checkPoints')load({pointsOnly:true});
        else if(state==='lookup'){
            const number=get('input').value.trim().replace(/^#/,'').trim();
            if(number) load({number});
            else get('input').focus();
        } else if(state==='select'){
            const lines=[];
            for(const [i,input] of Array.from(area.querySelectorAll('input')).entries()){
                const line=review.lines[i];
                const quantity=quantityValue(input.value,locale);
                if(!Number.isFinite(quantity)||quantity>line.quantity||(line.whole&&!Number.isInteger(quantity))){
                    alert.textContent=line.whole && Number.isFinite(quantity) && !Number.isInteger(quantity)?
                        wholeUnitMessage(t):words.checkQuantity;
                    input.setAttribute('aria-invalid','true');
                    input.focus();
                    input.select();
                    return;
                }
                if(quantity>0)lines.push({key:line.key,quantity});
            }
            if(!lines.length){
                alert.textContent=words.chooseReturn;
                get('input')?.focus();
                return;
            }
            confirm(lines,undefined,!!swap && !swap.hidden && event.submitter===swap);
        } else if(state==='allocate'){
            const input=get('#refund-cash');
            const cash=decimalValue(input.value,locale,digits);
            if(!(cash>=command.limits.min&&cash<=command.limits.max)){
                input.setAttribute('aria-invalid','true');
                alert.textContent=words.refundCashInvalid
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
        } else load({checkOnly:state==='unknown',recheckingWallet:state==='checkWallet'});
    });
    // A held Enter must not trigger a second lookup or dismiss the returned split.
    on(dialog,'keydown',event=>{
        if(event.key==='Enter' && event.repeat)event.preventDefault();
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
        }else if(['confirm','allocate'].includes(state)){
            review=selectionReview;
            select(command.lines);
            const row=Array.from(area.querySelectorAll('.refund-line')).find(node=>node.dataset.line===lastLine);
            const input=row?.querySelector('input')||get('input');
            input?.focus();
            input?.select();
        }
        else dialog.close();
    });
    let refreshReceipt;
    on(dialog,'close',()=>{
        // Native close is queued. A previous cancel may arrive after reopen.
        if(dialog.open)return;
        warningOnly=false;
        const refresh=refreshReceipt;
        refreshReceipt=null;
        if(attempted&&!receiptBlocked())refresh?.();
        if(state==='done' && client.acknowledge && command?.requestId){
            try{client.acknowledge(saved._id,command.requestId);}catch{/* Keep the read-only check on the next visit. */}
        }
        if(state==='done' && !root.querySelector('dialog[open]'))resumeScan?.();
        attempted=false;
    });
    function open(sale,afterAttempt,itemQuery=''){
        if(busy || dialog.open || checkPendingExchange(sale._id))return;
        saved=sale;
        attempted=false;
        get('h2').textContent=title+' · ';
        add(get('h2'),'bdi','#'+sale.sale_number).dir='ltr';
        dialog.showModal();
        refreshReceipt=afterAttempt;
        load({itemQuery});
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
