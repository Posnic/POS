// The layout owns presentation only. Keep the live cart, service and payment dialog.
export function mountKeyboard(root,{on,wide,bindings,t,search,customer,money,locale,registerName,
    review,finish,canPrint,contributions=[],signal}) {
    const get = selector=>root.querySelector(selector);
    const make = (tag,cls,label='')=>{
        const node=document.createElement(tag);
        node.className=cls;
        node.textContent=label;
        return node;
    };
    const header=get('header'), cart=get('#sale-cart'), lines=get('.lines');
    const toggle=make('button','layout-choice');
    header.prepend(toggle);
    const scope=bindings.profile();
    const storage=scope && 'posnic.sale.layout.v1.'+scope;
    let selected=false;
    try { selected=!!storage && localStorage.getItem(storage)==='keyboard'; } catch {}
    const active=()=>selected && wide.matches;
    const last=make('div','kb-last');
    last.setAttribute('aria-live','polite');
    last.append(make('small','',t('lang_last_change','Last change')),make('bdi','','—'));
    get('.search').append(last);
    const columns=make('div','kb-cols');
    for (const [id,label] of [['line','Line'],['product','Product'],['code','Code'],['unit_price','Unit price'],['qty','Qty'],['amount','Amount']])
        columns.append(make('span','',t('lang_'+id,label)));
    lines.before(columns);
    const tools=make('div','kb-tools'), foot=make('div','kb-foot');
    const info=make('div','kb-info');
    const more=make('details','kb-extra');
    more.append(make('summary','',t('lang_more_actions','More actions')));
    const menu=make('div','kb-menu');
    more.append(menu);
    const notice=make('span','');
    notice.setAttribute('role','status');
    menu.append(notice);
    const hints=new Map(), actions=[];
    const scanHint=make('kbd','kb-scan-key');
    scanHint.dir='ltr';
    scanHint.setAttribute('aria-hidden','true');
    search.before(scanHint);
    hints.set('F2',scanHint);
    function action(parent,id,label,chord,handler){
        const button=make('button','kb-action',label);
        button.id='kb-'+id;
        const hint=make('kbd','');
        hint.dir='ltr';
        button.append(hint);
        hints.set(chord,hint);
        parent.append(button);
        on(button,'click',handler);
        if(chord.startsWith('page:'))actions.push([chord,label,'#'+button.id]);
        return button;
    }
    const qty=()=>get('.lines [data-current] :is([role=spinbutton],.edit-weight,.edit-quantity)');
    function quantity(){
        const target=qty();
        if(target?.matches('button'))target.click();
        else target?.focus();
    }
    action(tools,'qty',t('lang_quantity','Quantity'),'Alt+Y',quantity);
    const discount=get('.discount input');
    action(tools,'discount',t('lang_discount','Discount'),'Alt+5',()=>discount.focus());
    const payment=action(tools,'review',t('lang_payment','Payment'),'F9',()=>review.click());
    tools.append(more);
    const facts=make('div','kb-facts');
    foot.append(facts);
    const save=action(foot,'save',t('lang_save','Save')+' · '+t('lang_cash','Cash'),'page:keyboard-sale.save',()=>finish(false));
    const print=canPrint && action(foot,'print',t('lang_save_print','Save & Print'),'page:keyboard-sale.print',()=>finish(true));
    const defaults=new Map([[actions[0][0],'Shift+F9']]);
    if(print)defaults.set(actions[1][0],'F7');
    if(get('#seller-selection .seller-trigger')){
        actions.push(['page:keyboard-sale.seller',t('lang_salesperson','Salesperson'),'#seller-selection .seller-trigger']);
        defaults.set('page:keyboard-sale.seller','Alt+T');
    }
    // Only host-resolved, authorized actions. Never interpret manifest code.
    const ids=new Set();
    for(const item of contributions){
        if(item?.target!=='sale.actions.v1' || typeof item.id!=='string' || !/^[a-z][a-z0-9-]{0,48}$/.test(item.id) ||
            ids.has(item.id) || !item.label || typeof item.invoke!=='function')continue;
        ids.add(item.id);
        const id='page:keyboard-sale.ext-'+item.id;
        const button=action(menu,'ext-'+item.id,item.label,id,async()=>{
            button.disabled=true;
            notice.textContent='';
            try { await item.invoke({signal}); }
            catch { more.open=true; notice.textContent=t('lang_action_failed','Action unavailable. Try again.'); }
            finally { button.disabled=false; }
        });
        defaults.set(id,null);
    }
    cart.append(tools,foot);
    const original=new Map();
    const placeholder=search.placeholder;
    function move(node,parent,before=null){
        if(!node)return;
        const anchor=document.createComment('product layout');
        node.before(anchor);
        original.set(node,anchor);
        parent.insertBefore(node,before);
    }
    function layout(){
        toggle.hidden=!wide.matches;
        toggle.textContent=active()?t('lang_product_grid','Product grid'):t('lang_keyboard_sales','Keyboard sales');
        root.classList.toggle('keyboard-sale',active());
        search.placeholder=active()?t('lang_scan_search','Scan or type an item name'):placeholder;
        if(active() && !original.size){
            const heading=get('.cart-heading');
            move(customer.parentElement,heading);
            for(const id of ['new-customer','edit-sale-customer','seller-selection'])move(get('#'+id),heading);
            move(get('#sale-note'),tools,more);
            move(get('#hold-sale'),heading);
            move(get('.total'),foot,save);
            move(get('#about-design'),menu);
            move(get('#classic'),menu);
            move(get('#shelf-photos'),menu);
            move(get('#barcode-mode'),menu);
            move(get('#scan-camera'),menu);
            if(registerName)info.textContent=get('header span').textContent;
            header.querySelector('strong').after(info);
        }else if(!active()){
            for(const [node,anchor] of original)anchor.replaceWith(node);
            original.clear();
            info.remove();
            more.open=false;
        }
        sync();
    }
    on(toggle,'click',()=>{
        selected=!selected;
        try { if(storage)localStorage.setItem(storage,selected?'keyboard':'grid'); } catch {}
        layout();
        search.focus();
    });
    on(wide,'change',layout);
    on(root,'focusin',e=>{ if(!more.contains(e.target))more.open=false; });
    on(root,'keydown',e=>{
        if(!active() || e.isComposing || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || get('dialog[open]'))return;
        if(e.key==='Escape' && more.open){ more.open=false; more.firstChild.focus(); return; }
        if(e.target!==search || !['ArrowUp','ArrowDown'].includes(e.key))return;
        e.preventDefault();
        if(search.value){ get('.shelf button:enabled')?.focus(); return; }
        const current=get('.lines [data-current]');
        const next=e.key==='ArrowUp'?current?.previousElementSibling:current?.nextElementSibling;
        if(next){
            delete current.dataset.current;
            next.dataset.current='';
            next.scrollIntoView({block:'nearest'});
            last.lastChild.textContent=next.querySelector('b').textContent;
        }
    });
    function sync(){
        payment.disabled=review.disabled;
        save.disabled=review.disabled || !!search.value.trim();
        if(print)print.disabled=save.disabled;
        root.classList.toggle('kb-searching',!!search.value.trim());
    }
    on(search,'input',sync);
    const observer=new MutationObserver(sync);
    observer.observe(review,{attributes:true,attributeFilter:['disabled']});
    on(signal,'abort',()=>{
        observer.disconnect();
        root.classList.remove('keyboard-sale','kb-searching');
    });
    layout();
    return {
        active,actions,defaults,quantity,sync,
        hints(map){ for(const [id,el] of hints)el.textContent=map.get(id)||''; },
        render(cart,key){
            let i=0;
            for(const {row,item} of cart.values()){
                row.prepend(make('bdi','kb-line',String(++i).padStart(2,'0')),make('bdi','kb-code',item.sku||'—'),make('bdi','kb-amount','…'));
            }
            const current=cart.get(key)?.row || lines.lastElementChild;
            if(current)current.dataset.current='';
            last.lastChild.textContent=current?.querySelector('b')?.textContent || '—';
        },
        clear(){
            facts.replaceChildren();
            for(const el of lines.querySelectorAll('.kb-amount'))el.textContent='…';
            if(!lines.childElementCount)last.lastChild.textContent='—';
            sync();
        },
        price(cart,{items,header}){
            let i=0;
            for(const {row} of cart.values())row.querySelector('.kb-amount').textContent=money(items[i++].total);
            facts.replaceChildren();
            for(const [label,value] of [[t('lang_lines','Lines'),cart.size],
                [t('lang_tax','Tax'),money(items.reduce((sum,item)=>sum+(item.taxAmount||0),0))],
                [t('lang_modern_order_discount','Order discount'),header.salesExtraDiscount ? money(header.salesExtraDiscount) : null]]){
                if(value===null)continue;
                const part=make('div','');
                part.append(make('small','',label),make('bdi','',value));
                facts.append(part);
            }
        }
    };
}

export function cashCount({given,on,amounts,scaleMoney,money,load,t,dialog}){
    const details=document.createElement('details');
    details.id='cash-count';
    const summary=document.createElement('summary');
    summary.textContent=t('lang_denominations','Count denominations');
    const fields=document.createElement('fieldset');
    details.append(summary,fields);
    given.closest('#change-panel').append(details);
    let updating=false;
    function reset(){
        fields.replaceChildren();
        details.open=false;
    }
    on(given,'input',()=>{ if(!updating)reset(); });
    on(dialog,'close',reset);
    on(details,'toggle',async()=>{
        if(!details.open || fields.childElementCount)return;
        let list=[];
        try { list=await load(); } catch {}
        if(!dialog.open || !details.open || fields.childElementCount)return;
        const values=[...new Set(list.map(value=>amounts.parse(String(value))).filter(n=>n>0))].sort((a,b)=>b-a);
        if(!values.length){
            fields.textContent=t('lang_no_denominations','No denominations available. Enter cash received above.');
            return;
        }
        fields.textContent='';
        for(const minor of values){
            const label=document.createElement('label');
            label.textContent=money(minor/scaleMoney);
            const input=document.createElement('input');
            input.inputMode='numeric';
            input.placeholder='0';
            input.dataset.minor=minor;
            label.append(input);
            fields.append(label);
        }
    });
    on(fields,'keydown',event=>{
        if(event.key!=='Enter' || event.isComposing || event.repeat)return;
        event.preventDefault();
        dialog.querySelector('#confirm:enabled')?.focus();
    });
    on(fields,'input',()=>{
        if(given.disabled)return;
        let sum=0;
        for(const input of fields.elements){
            const count=amounts.parse(input.value.trim() || '0');
            const valid=count!==null && count%scaleMoney===0 && count/scaleMoney<=99999;
            input.setAttribute('aria-invalid',String(!valid));
            sum+=valid?count/scaleMoney*Number(input.dataset.minor):NaN;
        }
        updating=true;
        given.value=Number.isSafeInteger(sum)?amounts.format(sum/scaleMoney):'';
        given.dispatchEvent(new Event('input',{bubbles:true}));
        updating=false;
    });
    const lock=new MutationObserver(()=>{ fields.disabled=given.disabled; });
    lock.observe(given,{attributes:true,attributeFilter:['disabled']});
    return ()=>lock.disconnect();
}
