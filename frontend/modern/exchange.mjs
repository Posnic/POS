import {decimalValue} from './weight.mjs';
import {mountApproval} from './approval.mjs';

// The exchange has its own basket. Neither closing this dialog nor repricing
// it can change the sale being edited behind the original receipt.
export function mountExchange(root,{on,t,money,locale,digits,client,approve,finished}){
    const dialog=document.createElement('dialog');
    dialog.id='exchange';
    dialog.setAttribute('aria-labelledby','exchange-heading');
    dialog.innerHTML=`<h2 id="exchange-heading" tabindex="-1"></h2><p class="origin"></p>
        <div class="basket">
          <label><span></span><input type="search" autocomplete="off" dir="auto"></label>
          <div role="status"></div><div class="matches"></div>
          <h3></h3><div class="replacements"></div>
          <label class="reduction"><span></span><input inputmode="decimal" placeholder="0"></label>
        </div>
        <div class="summary"></div><p role="alert"></p>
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
    const recordedLabel={collect:t('lang_exchange_due_from','Cash due from customer'),
        refund:t('lang_exchange_due_to','Cash due to customer'),even:amountLabel.even};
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
    function lock(value){
        busy=value;
        dialog.setAttribute('aria-busy',String(value));
        basket.inert=value;
        back.disabled=value || state==='unknown';
        next.disabled=value || (state==='edit'&&!lines.size);
    }
    function draw(){
        chosen.replaceChildren();
        for(const {item,count} of lines.values()){
            const line=add(chosen,'div','');
            add(line,'bdi',item.name);
            const controls=add(line,'span','');
            for(const delta of [-1,1]){
                if(delta===1)add(controls,'bdi',count.toLocaleString(locale));
                const button=add(controls,'button',delta===1?'+':'−');
                button.type='button';
                button.setAttribute('aria-label',(delta===1?t('lang_exchange_add','Add one'):t('lang_exchange_remove','Remove one'))+' · '+item.name);
                button.disabled=delta===1 && count>=item.available;
                button.onclick=()=>change(item,delta);
            }
        }
        if(!lines.size)add(chosen,'small',t('lang_exchange_empty','Search above to add an item.'));
        lock(false);
    }
    function change(item,step){
        if(busy||state!=='edit')return;
        const count=(lines.get(item.id)?.count||0)+step;
        if(count>item.available)return;
        if(count)lines.set(item.id,{item,count});
        else lines.delete(item.id);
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
                const unsupported=item.weighed||item.units.length>0;
                const full=item.available<=(lines.get(item.id)?.count||0);
                button.disabled=unsupported||full;
                add(button,'bdi',unsupported?t('lang_exchange_unit','Unit selection unavailable'):
                    full?t('lang_exchange_stock','No more available'):money(item.price));
                button.onclick=()=>change(item,1);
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
    function edit(){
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
    async function review(){
        const amount=discount.value.trim()?decimalValue(discount.value,locale,digits):0;
        if(!Number.isFinite(amount)||amount<0){
            alert.textContent=t('lang_enter_a_valid_amount','Enter a valid amount.');
            discount.focus();
            return;
        }
        const draft={customer_id:'',extra_discount:amount,extra_discount_type:'price',
            items:[...lines.values()].map(({item,count})=>({item_id:item.id,item_name:item.name,item_quantity:count}))};
        lock(true);
        alert.textContent='';
        try{
            const priced=await client.previewExchange(selection,draft);
            const info=priced.exchangeReview;
            if(info.credit!==original.amount||!amountLabel[info.direction]||!(info.price>0))throw Error();
            command={...draft,exchangeReturn:selection,exchangeRevision:info.revision,originalNumber:original.number,
                direction:info.direction,difference:info.difference,sales_total:info.price,idempotencyKey:crypto.randomUUID()};
            price=priced;
            state='review';
            basket.hidden=true;
            heading.textContent=t('lang_exchange_review','Review exchange');
            summary.replaceChildren();
            add(summary,'h3',t('lang_modern_return_items','Return items'));
            for(const item of info.selected)row(summary,item.quantity.toLocaleString(locale)+' × '+item.name,money(item.amount));
            if(original.discount)row(summary,t('lang_discount_title','Discount'),money(-original.discount));
            if(original.roundOff)row(summary,t('lang_round_off','Round off'),money(original.roundOff));
            row(summary,credit,money(info.credit)).className='subtotal';
            add(summary,'h3',replacement);
            for(const item of priced.items)row(summary,item.quantity.toLocaleString(locale)+' × '+item.name,money(item.total));
            if(amount)row(summary,t('lang_discount_title','Discount'),money(-amount));
            if(priced.header.roundOffForDoc)row(summary,t('lang_round_off','Round off'),money(priced.header.roundOffForDoc));
            row(summary,t('lang_total','Total'),money(info.price)).className='subtotal';
            row(summary,amountLabel[info.direction],money(info.difference)).className='difference';
            back.textContent=t('lang_back','Back');
            next.textContent=confirm;
            heading.focus();
        }catch{
            alert.textContent=t('lang_exchange_recheck','Check stock, discount and the original receipt before continuing.');
        }finally{lock(false);}
    }
    async function settle(credentials,check=false){
        if(busy||state!==(check?'unknown':'review'))return;
        lock(true);
        alert.textContent='';
        try{
            result=await client.exchange(command,credentials,check);
            state='done';
            heading.textContent=t('lang_exchange_done','Exchange recorded');
            get('.origin').textContent=reference(original.number)+' → '+reference(result.sale_number);
            if(check){
                get('.difference bdi').textContent=recordedLabel[result.direction];
                alert.textContent=t('lang_exchange_verify_cash','Already recorded. Check cash handed over before moving any money.');
            }
            next.hidden=true;
            back.textContent=close;
            lock(false);
            back.focus();
        }catch(error){
            if(error.uncertain || (check && error.uncertain!==false)){
                state='unknown';
                alert.textContent=warning;
                next.textContent=retry;
            }else{
                if(selection)edit();
                else{
                    state='refused';
                    next.hidden=true;
                    back.textContent=close;
                }
                alert.textContent=t('lang_exchange_recheck','Check stock, discount and the original receipt before continuing.');
            }
            lock(false);
            (next.hidden?back:next).focus();
        }
    }
    on(next,'click',()=>{
        if(busy)return;
        if(state==='edit')return review();
        if(state==='unknown')return settle({},true);
        if(state!=='review')return;
        const description=reference(original.number)+' · '+amountLabel[command.direction]+' '+money(command.difference);
        const authorize=discountApproval=>{
            if(price.exchangeReview.approval)approve(description,refundApproval=>settle({discountApproval,refundApproval}));
            else settle({discountApproval});
        };
        if(price.discountPolicy?.needsApproval)approveDiscount(description+' · '+money(command.extra_discount),authorize);
        else authorize();
    });
    on(back,'click',()=>{if(state==='review')edit();else if(!busy&&state!=='unknown')dialog.close();});
    on(dialog,'cancel',event=>{if(busy||state==='unknown')event.preventDefault();});
    on(dialog,'close',()=>{
        if(dialog.open)return;
        clearTimeout(timer);
        sequence++;
        if(result)finished(result);
    });
    return {dialog,get pending(){return busy;},recover(payload){
        state='unknown';
        command=payload;
        original={number:payload.originalNumber};
        heading.textContent=title;
        get('.origin').textContent=reference(original.number);
        basket.hidden=true;
        for(const item of payload.items)row(summary,item.item_name,String(item.item_quantity));
        row(summary,replacement,money(payload.sales_total));
        row(summary,amountLabel[payload.direction],money(payload.difference)).className='difference';
        alert.textContent=warning;
        next.textContent=retry;
        back.textContent=close;
        lock(false);
        dialog.showModal();
        next.focus();
    },open(value,info){
        if(dialog.open||busy)return;
        selection=value;
        original=info;
        result=command=price=null;
        lines.clear();
        search.value=discount.value=status.textContent='';
        list.replaceChildren();
        get('.origin').textContent=reference(info.number)+' · '+credit+' '+money(info.amount);
        dialog.showModal();
        edit();
    }};
}
