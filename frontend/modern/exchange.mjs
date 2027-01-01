import {canSell,fitsStock,lineKey,remainingBase} from './units.mjs';
import {decimalValue} from './weight.mjs';
import {mountApproval} from './approval.mjs';

// The exchange has its own basket. Neither closing this dialog nor repricing
// it can change the sale being edited behind the original receipt.
export function mountExchange(root,{on,t,money,locale,digits,client,approve,finished,pickUnit,measure}){
    const dialog=document.createElement('dialog');
    dialog.id='exchange';
    dialog.setAttribute('aria-labelledby','exchange-heading');
    dialog.innerHTML=`<div class="exchange-scroll"><h2 id="exchange-heading" tabindex="-1"></h2><p class="origin"></p>
        <div class="basket">
          <label><span></span><input type="search" autocomplete="off" dir="auto"></label>
          <div role="status"></div><div class="matches"></div>
          <h3></h3><div class="replacements"></div>
          <label class="reduction"><span></span><input inputmode="decimal" placeholder="0"></label>
          <label class="exchange-wallet" hidden><input type="checkbox" id="exchange-use-wallet"><span dir="auto"></span></label>
        </div>
        <div class="summary"></div><p role="alert" dir="auto"></p></div>
        <footer><button type="button"></button><button type="button" class="primary"></button></footer>`;
    root.append(dialog);
    const get=s=>dialog.querySelector(s);
    const heading=get('h2'),basket=get('.basket'),search=get('input'),discount=get('.reduction input');
    const list=get('.matches'),chosen=get('.replacements'),summary=get('.summary');
    const status=get('[role=status]'),alert=get('[role=alert]'),back=get('footer button'),next=get('.primary');
    const title=t('lang_exchange_items','Exchange items'),close=t('lang_close','Close');
    const credit=t('lang_exchange_credit','Return credit'),replacement=t('lang_exchange_new','Replacement items');
    const amountLabel={collect:t('lang_exchange_collect','Collect cash'),refund:t('lang_exchange_refund','Give cash back'),
        even:t('lang_exchange_even','Even exchange')};
    const recordedLabel={collect:t('lang_exchange_due_from','Net cash in'),
        refund:t('lang_exchange_due_to','Net cash out'),even:amountLabel.even};
    const cardLabel={collect:t('lang_exchange_card_more','Net card increase'),
        refund:t('lang_exchange_card_less','Net card decrease'),even:t('lang_exchange_card_even','No net card change')};
    const terminalWarning=t('lang_exchange_terminal_check','Check both terminal records. Do not repeat the refund or payment.');
    const terminalRecord=t('lang_exchange_terminal_record','Record only a completed card refund and a separate completed payment. Posnic does not move money.');
    const cardPayment=t('lang_exchange_payment_verified','I verified the new card payment of {amount}.');
    const cardRefund=t('lang_modern_terminal_verified','I verified the card refund of {amount}.');
    const splitWarning=t('lang_exchange_split_check','Check cash and terminal records. Do not repeat any payment or refund.');
    const cashName=t('lang_cash','Cash'),cardName=t('lang_card','Card');
    const walletName=t('lang_wallet','Wallet :').replace(/\s*[:：]\s*$/u,'');
    const walletCheck=t('lang_exchange_wallet_check','Check cash and the original wallet. Do not repeat the exchange.');
    const walletLabel={collect:t('lang_exchange_wallet_less','Wallet balance decreases'),
        refund:t('lang_exchange_wallet_more','Wallet balance increases'),even:t('lang_exchange_wallet_even','No wallet balance change')};
    let returnReview;
    const useWallet=get('#exchange-use-wallet');
    const walletPrompt=t('lang_exchange_wallet_use','Use up to {amount} from the original wallet after the refund. Pay any remainder in cash.');
    const split=()=>command?.exchangeSplit;
    const card=()=>split()?split().payment.Card>0||split().refund.Card>0:original?.manualCard===true;
    const caution=()=>split()?.wallet?walletCheck:split()?splitWarning:card()?terminalWarning:warning;
    const reference=value=>'\u2066#'+value+'\u2069';
    const confirm=t('lang_exchange_confirm','Confirm exchange');
    const retry=t('lang_exchange_check','Check exchange');
    const warning=t('lang_exchange_unknown','Exchange unconfirmed. Do not move cash or repeat the exchange. Check the same request.');
    const approveDiscount=mountApproval(root,on,client.approveDiscount,'exchange-discount',
        t('lang_modern_approve_discount','Approve discount'),t);
    get('label span').textContent=t('lang_exchange_search','Find a replacement by name or code');
    get('h3').textContent=replacement;
    get('.reduction span').textContent=t('lang_exchange_discount','Replacement discount (amount)');
    let original,selection,state,price,command,result,busy=false,sequence=0,timer;
    const lines=new Map();
    function add(parent,tag,label){
        const node=document.createElement(tag);
        node.textContent=label;
        parent.append(node);
        return node;
    }
    function row(parent,label,value){
        const line=add(parent,'div','');
        add(line,'bdi',label);
        add(line,'bdi',value);
        return line;
    }
    function proposed(value){
        const prior=get('.exchange-proposed');
        if(!value)prior?.remove();
        else if(!prior){
            const label=document.createElement('strong');
            label.className='exchange-proposed';
            label.textContent=t('lang_exchange_proposed','Proposed amounts only');
            summary.prepend(label);
        }
    }
    function retained(detail){
        summary.replaceChildren();
        const cash=detail.terminal?.refundCash??detail.allocation?.Cash??detail.credit;
        if(cash)row(summary,t('lang_exchange_recorded_cash','Cash refund recorded'),money(cash)).className='difference recorded-refund';
        if(detail.allocation?.Wallet)row(summary,t('lang_exchange_wallet_credit','Wallet credit recorded'),money(detail.allocation.Wallet)).className='difference recorded-refund';
        if(detail.terminal?.refundCard)row(summary,t('lang_exchange_recorded_card','Card refund recorded'),money(detail.terminal.refundCard)).className='difference recorded-refund';
        rewards(detail);
    }
    function rewards(info){
        if(!info?.points || get('.exchange-points'))return;
        const {restored,removed,earned}=info.points;
        const format=new Intl.NumberFormat(locale,{signDisplay:'exceptZero'});
        if(restored)row(summary,t('lang_exchange_points_restore','Redeemed points returned'),format.format(restored)).className='exchange-points';
        if(removed)row(summary,t('lang_exchange_points_remove','Points from returned items'),format.format(-removed)).className='exchange-points';
        if(earned!==undefined)row(summary,t('lang_exchange_points_earn','Replacement points'),format.format(earned)).className='exchange-points';
        const total=get('.difference');
        if(total)total.before(...summary.querySelectorAll('.exchange-points'));
    }
    function verified(){
        return (!split()||split().refund.Card>0?get('#exchange-card-refund')?.checked:true) &&
            (!split()||split().payment.Card>0?get('#exchange-card-payment')?.checked:true);
    }
    function terminalReview(verifiedAmounts){
        const group=add(summary,'fieldset','');
        group.className='exchange-terminal return-checks';
        add(group,'legend',t('lang_exchange_reconcile','Check the failed replacement'));
        for(const [id,text] of [['refundCash',t('lang_exchange_check_refunded_cash','I verified the customer received {amount} in cash.')],
            ['refundCard',t('lang_exchange_check_refund','I verified the original {amount} refund on the terminal.')],
            ['paymentCard',t('lang_exchange_check_void','I verified the {amount} replacement payment was voided or reversed.')],
            ['paymentCash',t('lang_exchange_check_cash','I verified no cash was kept from the {amount} replacement payment.')]]){
            if(!verifiedAmounts[id])continue;
            const label=add(group,'label','');
            const check=add(label,'input','');
            check.type='checkbox';
            check.required=true;
            check.id='retain-'+id;
            check.onchange=()=>lock(busy);
            add(label,'span',text.replace('{amount}',money(verifiedAmounts[id]))).dir='auto';
        }
    }
    function terminalChecks(info){
        const group=add(summary,'fieldset','');
        group.className='exchange-terminal';
        add(group,'legend',t('lang_card','Card'));
        add(group,'p',info.split?t('lang_exchange_manual_only','Verify completed card transactions on the terminal. Posnic only records them.'):terminalRecord).dir='auto';
        for(const [id,text,value] of [['refund',cardRefund,info.split?.refund.Card??info.credit],
            ['payment',cardPayment,info.split?.payment.Card??info.price]]){
            if(!value)continue;
            const label=add(group,'label','');
            const check=add(label,'input','');
            check.id='exchange-card-'+id;
            check.type='checkbox';
            check.required=true;
            check.onchange=()=>lock(busy);
            add(label,'span',text.replace('{amount}',money(value))).dir='auto';
        }
    }
    function lock(value){
        busy=value;
        dialog.setAttribute('aria-busy',String(value));
        basket.inert=value;
        if(get('#exchange-cash'))get('#exchange-cash').disabled=value;
        back.disabled=value || (state==='unknown'&&!client.readPendingExchange);
        const checks=get('.exchange-terminal');
        if(checks)checks.disabled=value||(state!=='review'&&!checks.classList.contains('return-checks'));
        next.disabled=value || !!get('.return-checks input:not(:checked)') || (state==='edit'&&!lines.size) || (state==='review'&&card()&&!verified());
    }
    const stock=item=>remainingBase(item,lines);
    const countFor=(item,unit)=>lines.get(lineKey({id:item.id,selectedUnit:unit}))?.count??0;
    const label=item=>item.name+(item.selectedUnit?' · '+item.selectedUnit:'');
    function entry({item,count,lineId}){
        return {item_id:item.id,item_name:item.name,item_quantity:count,
            ...(item.pickPack?{counter_pack:{base:item.baseUnit,factor:item.factor}}:{}),
            ...(lineId?{item_unit:item.selectedUnit,line_id:lineId}:{})};
    }
    async function weigh(item,before=0){
        const value=await measure(item,before,{
            stock,addLabel:t('lang_exchange_add_weight','Add to exchange'),
            async quote(product,count){
                const quote=await client.previewExchange(original.wallet?{...selection,useWallet:false}:selection,{customer_id:original.exchangeBuyer?.id||'',extra_discount:0,
                    extra_discount_type:'price',items:[entry({item:product,count,lineId:'weight_preview'})]});
                return quote.items[0].total;
            }
        });
        if(value)change(item,value-before);
    }
    async function select(product){
        const item=product.units?.length?await pickUnit(product,stock,countFor):product;
        if(!item||!dialog.open||state!=='edit')return;
        if(item.weighed){
            const choice=item.selectedUnit?item:{...item,selectedUnit:item.baseUnit,get available(){return product.available;}};
            return weigh(choice,lines.get(lineKey(choice))?.count);
        }
        change(item,1);
    }
    function draw(){
        chosen.replaceChildren();
        for(const {item,count} of lines.values()){
            const line=add(chosen,'div','');
            add(line,'bdi',label(item));
            const controls=add(line,'span','');
            if(item.weighed){
                controls.className='measured';
                const edit=add(controls,'button',count.toLocaleString(locale)+' '+item.selectedUnit);
                const remove=add(controls,'button',t('lang_remove','Remove'));
                edit.type=remove.type='button';
                edit.setAttribute('aria-label',t('lang_exchange_weight','Edit weight')+' · '+label(item)+' · '+edit.textContent);
                remove.setAttribute('aria-label',remove.textContent+' · '+label(item));
                edit.onclick=()=>weigh(item,count);
                remove.onclick=()=>change(item,-count);
                continue;
            }
            for(const delta of [-1,1]){
                if(delta===1)add(controls,'bdi',count.toLocaleString(locale));
                const button=add(controls,'button',delta===1?'+':'−');
                button.type='button';
                button.setAttribute('aria-label',(delta===1?t('lang_exchange_add','Add one'):t('lang_exchange_remove','Remove one'))+' · '+label(item));
                button.disabled=delta===1 && !fitsStock(1,item.factor??1,stock(item),count);
                button.onclick=()=>change(item,delta);
            }
        }
        if(!lines.size)add(chosen,'small',t('lang_exchange_empty','Search above to add an item.'));
        lock(false);
    }
    function change(item,step){
        if(busy||state!=='edit')return;
        const key=lineKey(item),previous=lines.get(key);
        const count=Number(((previous?.count||0)+step).toFixed(3));
        if(step>0 && !fitsStock(step,item.factor??1,stock(item),previous?.count)){
            alert.textContent=t('lang_exchange_stock','No more available');
            return;
        }
        if(count>0)lines.set(key,{item,count,lineId:previous?.lineId??(item.selectedUnit?(item.pickPack?'pack_':'unit_')+crypto.randomUUID():undefined)});
        else lines.delete(key);
        sequence++;
        search.value=status.textContent=alert.textContent='';
        list.replaceChildren();
        draw();
        search.focus();
    }
    async function matches(version,query){
        try{
            const products=await client.replacements(query);
            if(sequence!==version||!dialog.open||state!=='edit')return;
            status.textContent=products.length?'':t('lang_exchange_none','No matches. Try another name or code.');
            for(const item of products){
                const button=add(list,'button','');
                button.type='button';
                add(button,'bdi',item.name+(item.sku?' · '+item.sku:''));
                button.disabled=!canSell(item,stock(item),false,countFor);
                add(button,'bdi',button.disabled?t('lang_exchange_stock','No more available'):
                    money(item.price)+(item.weighed||item.units?.length?' / '+item.baseUnit:''));
                button.onclick=()=>select(item);
            }
        }catch{
            if(version===sequence)status.textContent=t('lang_exchange_search_failed','Search failed. Press Enter to try again.');
        }
    }
    function find(delay){
        clearTimeout(timer);
        const version=++sequence,query=search.value.trim();
        list.replaceChildren();
        status.textContent=query?t('lang_loading_3','Loading…'):'';
        if(query)timer=setTimeout(()=>matches(version,query),delay);
    }
    on(search,'input',()=>find(160));
    on(search,'keydown',event=>{
        if(event.key==='Enter'){
            event.preventDefault();
            const first=list.querySelector('button:enabled');
            if(first)first.focus();
            else find(0);
        }
    });
    function showBuyer(info){
        if(info.exchangeBuyer){
            const who=add(get('.origin'),'bdi',info.exchangeBuyer.name);
            who.className='exchange-buyer';
        }
    }
    function reveal(){
        get('.exchange-scroll').scrollTop=0;
    }
    function walletOffer(info){
        get('.exchange-wallet').hidden=!info.wallet||!(info.walletAvailable>0);
        get('.exchange-wallet span').textContent=info.wallet?walletPrompt.replace('{amount}',money(info.walletAvailable)):'';
        useWallet.checked=false;
    }
    function changedBalance(available){
        if(!Number.isFinite(available)||available<0||available===original.walletAvailable)return false;
        original={...original,walletAvailable:available};
        walletOffer(original);
        alert.textContent=t('lang_exchange_wallet_changed','Wallet balance changed. Review the new amount and choose how to pay again.');
        lock(false);
        (available>0?useWallet:next).focus();
        return true;
    }
    async function refreshWallet(){
        lock(true);
        useWallet.checked=false;
        try{
            const fresh=await client.review(selection);
            if(fresh.canExchange&&fresh.wallet&&fresh.id===selection.id&&fresh.amount===original.amount&&
                fresh.walletBuyer===original.walletBuyer&&fresh.exchangeBuyer?.id===original.exchangeBuyer?.id&&
                fresh.exchangeBuyer?.name===original.exchangeBuyer?.name&&
                fresh.allocation?.Wallet===original.allocation.Wallet&&fresh.allocation.Cash===original.allocation.Cash)
                return changedBalance(fresh.walletAvailable);
        }catch{
            // A fresh preview still validates the receipt before another confirmation.
        }
        return false;
    }
    function edit(){
        reveal();
        state='edit';
        heading.textContent=title;
        basket.hidden=false;
        summary.replaceChildren();
        back.textContent=t('lang_cancel','Cancel');
        next.textContent=t('lang_exchange_review','Review exchange');
        next.hidden=false;
        alert.textContent='';
        draw();
        search.focus();
    }
    function breakdown(pair){
        row(summary,cashName,money(pair.Cash));
        row(summary,pair.Wallet!==undefined?walletName:cardName,money(pair.Wallet??pair.Card));
    }
    function differences(recorded=false){
        const {cash,wallet}=split();
        const change=wallet||split().card;
        const label=cash.direction==='even'?t('lang_exchange_cash_even','No cash change'):
            (recorded?recordedLabel:amountLabel)[cash.direction];
        row(summary,label,money(cash.difference)).className='difference cash-change';
        row(summary,(wallet?walletLabel:cardLabel)[change.direction],money(change.difference)).className='difference';
    }
    function allocate(info){
        reveal();
        state='allocate';
        next.disabled=false;
        basket.hidden=true;
        heading.textContent=t('lang_exchange_payment','Replacement payment');
        summary.replaceChildren();
        row(summary,credit,money(info.credit)).className='subtotal';
        breakdown(original.allocation);
        row(summary,replacement,money(info.price)).className='subtotal';
        const label=add(summary,'label','');
        add(label,'span',t('lang_exchange_cash_input','Cash toward replacement (0 to {max})').replace('{max}',money(info.price)));
        const input=add(label,'input','');
        input.id='exchange-cash';
        input.inputMode='decimal';
        input.required=true;
        input.autocomplete='off';
        input.setAttribute('aria-describedby','exchange-error');
        alert.id='exchange-error';
        const rest=row(summary,cardName,'—').lastChild;
        rest.setAttribute('aria-live','polite');
        input.oninput=()=>{
            const cash=decimalValue(input.value,locale,digits);
            rest.textContent=cash>=0&&cash<=info.price?money(info.price-cash):'—';
            input.removeAttribute('aria-invalid');
            alert.textContent='';
        };
        back.textContent=t('lang_back','Back');
    }
    async function review(replacementCash){
        const amount=discount.value.trim()?decimalValue(discount.value,locale,digits):0;
        if(!Number.isFinite(amount)||amount<0){
            alert.textContent=t('lang_enter_a_valid_amount','Enter a valid amount.');
            discount.focus();
            return;
        }
        const draft={customer_id:original.exchangeBuyer?.id||'',extra_discount:amount,extra_discount_type:'price',
            items:[...lines.values()].map(entry)};
        lock(true);
        alert.textContent='';
        try{
            const request={...selection,replacementCash,...(original.wallet?{useWallet:useWallet.checked}:{})};
            const priced=await client.previewExchange(request,draft);
            const info=priced.exchangeReview;
            if(!info.needsPayment&&(info.exchangeBuyer?.id!==original.exchangeBuyer?.id||
                info.exchangeBuyer?.name!==original.exchangeBuyer?.name))throw Error();
            if(info.credit!==original.amount||!(info.price>0))throw Error();
            if(info.needsPayment&&original.allocation){
                price=priced;
                return allocate(info);
            }
            if(!amountLabel[info.direction]||!!info.split!==!!original.allocation)throw Error();
            if(original.wallet){
                if(!info.split?.wallet||info.split.refund.Wallet!==original.allocation.Wallet||
                    info.split.refund.Cash!==original.allocation.Cash)throw Error();
                if(changedBalance(info.walletAvailable))return;
                if(info.walletAvailable!==original.walletAvailable||useWallet.checked!==(info.split.payment.Wallet>0))throw Error();
            }else if(info.split){
                if(info.price!==price.exchangeReview.price||info.split.refund.Cash!==original.allocation.Cash||
                    info.split.refund.Card!==original.allocation.Card||info.split.payment.Cash!==replacementCash)throw Error();
            }else if((info.manualCard===true)!==(original.manualCard===true))throw Error();
            command={...draft,exchangeReturn:request,exchangeRevision:info.revision,originalNumber:original.number,
                ...(info.split?{exchangeSplit:info.split}:{}),
                ...(info.reference?{exchangeReference:info.reference}:{}),
                exchangeCredit:info.credit,
                direction:info.direction,difference:info.difference,sales_total:info.price,idempotencyKey:crypto.randomUUID()};
            price=priced;
            state='review';
            basket.hidden=true;
            heading.textContent=t('lang_exchange_review','Review exchange');
            summary.replaceChildren();
            add(summary,'h3',t('lang_modern_return_items','Return items'));
            const readOnly=info.reviewOnly===true||typeof client.exchange!=='function';
            for(const item of info.selected){
                const quantity=item.quantity.toLocaleString(locale)+(item.unit?' '+item.unit:'');
                row(summary,quantity+' × '+item.name,Number.isFinite(item.amount)?money(item.amount):'');
            }
            if(original.discount)row(summary,t('lang_discount_title','Discount'),money(-original.discount));
            if(original.roundOff)row(summary,t('lang_round_off','Round off'),money(original.roundOff));
            row(summary,credit,money(info.credit)).className='subtotal';
            if(info.split)breakdown(info.split.refund);
            add(summary,'h3',replacement);
            for(const [index,item] of priced.items.entries()){
                const unit=draft.items[index].item_unit;
                row(summary,item.quantity.toLocaleString(locale)+(unit?' '+unit:'')+' × '+item.name,money(item.total));
            }
            if(amount)row(summary,t('lang_discount_title','Discount'),money(-amount));
            if(priced.header.roundOffForDoc)row(summary,t('lang_round_off','Round off'),money(priced.header.roundOffForDoc));
            row(summary,t('lang_total','Total'),money(info.price)).className='subtotal';
            rewards(info);
            if(info.split){
                breakdown(info.split.payment);
                differences();
            }else row(summary,(card()?cardLabel:readOnly?recordedLabel:amountLabel)[info.direction],money(info.difference)).className='difference';
            next.hidden=readOnly;
            proposed(readOnly);
            if(card()&&!readOnly)terminalChecks(info);
            back.textContent=t('lang_back','Back');
            next.textContent=card()?t('lang_exchange_card_record','Record card exchange'):confirm;
            reveal();
            heading.focus();
        }catch{
            alert.textContent=t('lang_exchange_recheck','Check stock, discount and the original receipt before continuing.');
        }finally{
            lock(false);
            if(state==='allocate')get('#exchange-cash').focus();
        }
    }
    async function settle(credentials,check=false){
        if(price?.exchangeReview?.reviewOnly===true||typeof client.exchange!=='function')return;
        if(busy||state!==(check?'unknown':'review')||(!check&&card()&&!verified()))return;
        lock(true);
        alert.textContent='';
        try{
            if(card()&&!check){
                command={...command,
                    ...(get('#exchange-card-refund')?{cardRefundConfirmed:true}:{}),
                    ...(get('#exchange-card-payment')?{cardPaymentConfirmed:true}:{})};
            }
            result=await client.exchange(command,credentials,check);
            state='done';
            proposed(false);
            if(result.return_only){
                heading.textContent=t('lang_exchange_kept','Return kept. No replacement sale.');
                retained(result);
                get('.origin').textContent=reference(result.sale_number)+' · '+result.return_id;
                alert.textContent=result.terminal?t('lang_exchange_manual_done','Return kept. Do not repeat the refund or payment.'):result.allocation||result.points?t('lang_exchange_account_done','Refund and account updated. Do not pay again.'):t('lang_exchange_cash_done','Cash refund recorded. Do not pay again.');
                next.hidden=true;
                back.textContent=close;
                lock(false);
                back.focus();
                return;
            }
            rewards(result);
            heading.textContent=t('lang_exchange_done','Exchange recorded');
            const origin=get('.origin');
            origin.replaceChildren();
            for(const [label,number] of [
                [t('lang_receipt_original','Original receipt'),original.number],
                [t('lang_receipt_replacement','Replacement receipt'),result.sale_number]
            ]){
                const pair=add(origin,'span','');
                pair.className='exchange-receipt';
                add(pair,'span',label);
                add(pair,'bdi',reference(number)).className='bill-number';
            }
            showBuyer(original);
            if(split()){
                get('.exchange-terminal')?.remove();
                if(check)alert.textContent=caution();
            }else if(card()){
                get('.exchange-terminal')?.remove();
                alert.textContent=terminalWarning;
            }else if(check||client.readPendingExchange){
                get('.difference bdi').textContent=recordedLabel[result.direction];
                if(check)alert.textContent=result.direction==='even'&&command.difference===0?
                    t('lang_exchange_cash_even','No cash change'):
                    t('lang_exchange_verify_cash','Already recorded. Check cash handed over before moving any money.');
            }
            next.hidden=true;
            back.textContent=close;
            lock(false);
            get('.difference')?.scrollIntoView({block:'nearest'});
            back.focus();
        }catch(error){
            if(check && [401,403].includes(error.status))client.onAccessDenied?.();
            if(error.uncertain || (check && error.uncertain!==false)){
                state='unknown';
                if(client.readPendingExchange)back.textContent=close;
                if(card())get('.exchange-terminal')?.remove();
                if(split()&&split().cash.direction!=='even'&&get('.cash-change bdi'))
                    get('.cash-change bdi').textContent=recordedLabel[split().cash.direction];
                const detail=error.response?.data;
                const pending=detail?.submission_outcome==='points_pending';
                const links=detail?.submission_outcome==='links_pending';
                if(!split()&&!card()&&!get('.recorded-refund'))get('.difference bdi').textContent=recordedLabel[command.direction];
                proposed(!pending&&!links&&!get('.recorded-refund'));
                if(pending)rewards(error.response.data);
                if(pending)heading.textContent=t('lang_exchange_points_heading','Points update pending');
                alert.textContent=pending?t('lang_exchange_points_pending','Both receipts saved. Finish the points update only. Do not repeat either payment.'):caution();
                next.textContent=pending?t('lang_points_finish','Finish points update'):retry;
                if(links||detail?.return_id){
                    heading.textContent=t('lang_exchange_incomplete','Exchange needs review');
                    alert.textContent=(links?t('lang_exchange_link_note','Return {number} and replacement {bill} are saved. Finish linking the receipts. Do not repeat either payment.'):t('lang_exchange_return_only','Return {number} is recorded. The exchange is unconfirmed. Ask a manager to check both receipts, stock and the drawer before moving money. Do not repeat the exchange.'))
                        .replace('{number}',()=>detail.return_id).replace('{bill}',()=>detail.sale_number);
                    if(links)next.textContent=t('lang_exchange_finish_links','Finish linking receipts');
                }
                const finishing=detail?.submission_outcome==='return_pending';
                returnReview=(finishing||['cash_review','account_review','terminal_review'].includes(detail?.submission_outcome))&&
                    detail.credit===command.exchangeCredit&&
                    detail.return_object_id&&detail.return_id?detail:null;
                if(returnReview){
                    retained(detail);
                    alert.textContent=finishing?t('lang_exchange_account_pending','Refund recorded and approved. Finish the account update. Do not pay again.'):(detail.allocation||detail.points?
                        t('lang_exchange_account_check','Return {number} is recorded. Check the refund and stock with a manager. No replacement was sold.'):
                        t('lang_exchange_cash_check','Return {number} is recorded for {amount}. No replacement was sold. Check the cash handed over and the returned stock with a manager.'))
                        .replace('{number}',()=>detail.return_id).replace('{amount}',money(detail.credit));
                    if(detail.terminal&&!finishing){
                        terminalReview(detail.terminal);
                        alert.textContent=t('lang_exchange_manual_review','Return {number} is recorded. Posnic cannot reverse a terminal payment. Stop if any amount is uncertain.').replace('{number}',()=>detail.return_id);
                    }
                    if(check==='return-only'&&!finishing)alert.textContent=t('lang_modern_approval_declined','Approval declined. Check the manager and try again.')+' '+alert.textContent;
                    next.textContent=finishing?t('lang_exchange_account_finish','Finish account update'):t('lang_exchange_keep','Keep return only');
                }
                next.dataset.recovery=pending?'points':links?'links':'';
            }else{
                if(selection){
                    edit();
                    if(original.wallet&&await refreshWallet())return;
                }
                else{
                    state='refused';
                    next.hidden=true;
                    back.textContent=close;
                }
                alert.textContent=(card()?caution()+' ':'')+t('lang_exchange_recheck','Check stock, discount and the original receipt before continuing.');
            }
            lock(false);
            const first=get('.return-checks input');
            if(first){
                reveal();
                first.focus({preventScroll:true});
                first.scrollIntoView({block:'nearest'});
            }else{
                alert.scrollIntoView({block:'nearest'});
                (next.hidden?back:next).focus();
            }
        }
    }
    on(dialog,'keydown',event=>{
        if(event.repeat && (event.key==='Enter'||event.key===' '))event.preventDefault();
    });
    on(next,'click',()=>{
        if(busy)return;
        if(state==='edit')return review();
        if(state==='allocate'){
            const input=get('#exchange-cash');
            const cash=decimalValue(input.value,locale,digits);
            if(!(cash>=0&&cash<=price.exchangeReview.price)){
                input.setAttribute('aria-invalid','true');
                alert.textContent=t('lang_enter_a_valid_amount','Enter a valid amount.');
                input.focus();
                return;
            }
            return review(cash);
        }
        if(state==='unknown'&&returnReview){
            const detail=returnReview;
            if(detail.submission_outcome==='return_pending')return settle({},'return-only');
            if(detail.terminal&&(!get('.return-checks input')||get('.return-checks input:not(:checked)')))return;
            const amounts=[...summary.querySelectorAll(':scope > div')].map(line=>[...line.children].map(cell=>'\u2068'+cell.textContent+'\u2069').join('  '));
            const label=reference(command.originalNumber)+' · '+detail.return_id+'\n'+
                (detail.terminal?[...Array.from(summary.querySelectorAll('.return-checks span'),el=>el.textContent),
                    t('lang_exchange_manual_approve','Verify the refund, stock and cancelled replacement. No new payment or refund will be sent.')].join('\n'):detail.allocation||detail.points?amounts.join('\n')+'\n'+t('lang_exchange_account_approve','Verify the recorded refund and that no replacement was supplied. Finish the account update without paying again.'):
                t('lang_exchange_cash_approve','Confirm the customer received {amount} in cash and no replacement. Keep this return and close the exchange. This does not pay cash again.').replace('{amount}',money(detail.credit)));
            return approve(label,refundApproval=>settle({refundApproval,...(detail.terminal?{terminalReview:detail.terminal}:{})},'return-only'),detail.return_object_id,t('lang_exchange_keep','Keep return only'));
        }
        if(state==='unknown')return settle({},next.dataset.recovery||true);
        if(state!=='review'||next.hidden)return;
        if(card()&&!verified())return;
        const description=reference(original.number)+' · '+(split()?
            [cashName+' '+money(split().refund.Cash)+' → '+money(split().payment.Cash),
                split().wallet?walletName+' '+money(split().refund.Wallet)+' → '+money(split().payment.Wallet):
                    cardName+' '+money(split().refund.Card)+' → '+money(split().payment.Card)].join(' · '):card()?
            t('lang_card','Card')+' · '+money(original.amount)+' → '+money(command.sales_total):
            amountLabel[command.direction]+' '+money(command.difference));
        const authorize=discountApproval=>{
            if(price.exchangeReview.approval)approve(description,refundApproval=>settle({discountApproval,refundApproval}));
            else settle({discountApproval});
        };
        if(price.discountPolicy?.needsApproval)approveDiscount(description+' · '+money(command.extra_discount),authorize);
        else authorize();
    });
    on(back,'click',()=>{if(state==='review'&&split()&&!split().wallet){allocate(price.exchangeReview);get('#exchange-cash').focus();}
        else if(state==='allocate'||state==='review')edit();else if(!busy&&(state!=='unknown'||client.readPendingExchange))dialog.close();});
    on(dialog,'cancel',event=>{if(busy||(state==='unknown'&&!client.readPendingExchange))event.preventDefault();});
    on(dialog,'close',()=>{
        if(dialog.open)return;
        clearTimeout(timer);
        sequence++;
        if(result)finished(result);
        else if(state==='unknown'&&client.readPendingExchange)client.onUnresolved?.();
    });
    return {dialog,get pending(){return busy;},recover(payload){
        state='unknown';
        returnReview=null;
        command=payload;
        result=price=selection=null;
        summary.replaceChildren();
        next.hidden=false;
        delete next.dataset.recovery;
        original={number:payload.originalNumber,manualCard:payload.exchangeReturn.method==='Card'};
        heading.textContent=title;
        get('.origin').textContent=reference(original.number);
        basket.hidden=true;
        for(const item of payload.items)row(summary,item.item_name,Number(item.item_quantity).toLocaleString(locale)+(item.item_unit?" "+item.item_unit:""));
        if(Number.isFinite(payload.exchangeCredit))row(summary,credit,money(payload.exchangeCredit));
        row(summary,replacement,money(payload.sales_total));
        if(split())differences(true);
        else row(summary,(card()?cardLabel:recordedLabel)[payload.direction],money(payload.difference)).className='difference';
        proposed(true);
        alert.textContent=caution();
        next.textContent=retry;
        back.textContent=close;
        lock(false);
        dialog.showModal();
        next.focus();
    },open(value,info){
        if(dialog.open||busy)return;
        returnReview=null;
        selection=value;
        original=info;
        walletOffer(info);
        result=command=price=null;
        lines.clear();
        search.value=discount.value=status.textContent='';
        list.replaceChildren();
        get('.origin').textContent=reference(info.number)+' · '+(info.allocation?'':card()?t('lang_card','Card')+' · ':'')+credit+' '+money(info.amount);
        showBuyer(info);
        dialog.showModal();
        edit();
    }};
}
