// Browse the current sale only. A match moves focus, never adds an item.
export function mountBasketFinder(root,{on,t,locale,number,cart,showCart,compact,revealLine}){
    const trigger=root.querySelector('#find-basket-line');
    const title=t('lang_search_items','Search items')+' · '+root.querySelector('#sale-cart').getAttribute('aria-label');
    trigger.title=title;
    const dialog=document.createElement('dialog');
    dialog.id='basket-finder';
    dialog.setAttribute('aria-labelledby','basket-finder-title');
    dialog.innerHTML=`
        <div class="basket-title"><h2 id="basket-finder-title"></h2><button type="button"></button></div>
        <input type="search" autocomplete="off" dir="auto" autofocus role="combobox"
            aria-expanded="true" aria-autocomplete="list" aria-controls="basket-matches">
        <div id="basket-matches" role="listbox"></div>
        <div role="status"></div>`;
    root.append(dialog);
    const field=dialog.querySelector('input'),close=dialog.querySelector('button');
    const results=dialog.querySelector('[role=listbox]'),status=dialog.querySelector('[role=status]');
    dialog.querySelector('h2').textContent=title;
    field.placeholder=t('lang_search_items_by_name_or_code','Search by name or code');
    field.setAttribute('aria-label',field.placeholder);
    results.setAttribute('aria-label',title);
    close.textContent=t('lang_close','Close');
    const fold=s=>s.normalize().toLocaleLowerCase(locale);
    let entries=[],matches=[],index=-1;
    function select(i){
        const option=results.children[i];
        if(!option)return;
        results.children[index]?.setAttribute('aria-selected','false');
        index=i;
        option.setAttribute('aria-selected','true');
        field.setAttribute('aria-activedescendant',option.id);
        option.scrollIntoView({block:'nearest'});
    }
    function draw(){
        const term=fold(field.value.trim());
        matches=entries.filter(entry=>entry.text.includes(term));
        const fragment=document.createDocumentFragment();
        for(const [i,entry] of matches.entries()){
            const option=document.createElement('div');
            option.id='basket-match-'+entry.position;
            option.setAttribute('role','option');
            option.setAttribute('aria-selected','false');
            option.dataset.index=i;
            const part=(tag,value)=>{
                const node=document.createElement(tag);
                node.dir='auto';
                node.textContent=value;
                option.append(node);
            };
            part('bdi',number(entry.position));
            part('strong',entry.label);
            part('bdi','× '+number(entry.line.count));
            if(entry.detail)part('small',entry.detail);
            fragment.append(option);
        }
        results.replaceChildren(fragment);
        field.removeAttribute('aria-activedescendant');
        index=-1;
        status.textContent=matches.length?t('lang_lines','Lines')+' · '+number(matches.length):
            t('lang_no_matches_found','No results');
        if(matches.length)select(term?0:Math.max(0,matches.findIndex(entry=>entry.line.row.hasAttribute('data-current'))));
    }
    function choose(i){
        const entry=matches[i];
        if(!entry || trigger.disabled)return;
        const {key,line}=entry;
        if(cart.get(key)!==line || !line.row.isConnected)return;
        dialog.close();
        if(compact.matches)showCart(true);
        const target=line.row.querySelector('[role=spinbutton],.edit-weight,.edit-quantity');
        target?.focus({preventScroll:true});
        revealLine(line.row);
    }
    on(trigger,'click',()=>{
        if(trigger.disabled || root.querySelector('dialog[open]'))return;
        entries=Array.from(cart,([key,line],i)=>{
            const label=line.row.querySelector('.line-heading b').textContent;
            const sku=line.item.sku||'';
            const discount=line.action?.hasAttribute('data-applied')?line.action.textContent:'';
            const detail=[sku,discount].filter(Boolean).join(' · ');
            return {key,line,label,detail,position:i+1,text:fold(label+' '+sku)};
        });
        field.value='';
        dialog.showModal();
        draw();
        field.focus();
    });
    on(field,'input',draw);
    on(field,'keydown',event=>{
        if(event.isComposing || event.altKey || event.ctrlKey || event.metaKey)return;
        if(event.key==='Escape'){
            event.preventDefault();
            dialog.close();
        }else if(event.key==='Enter'){
            event.preventDefault();
            if(!event.repeat)choose(index);
        }else if(event.key==='ArrowUp' || event.key==='ArrowDown'){
            event.preventDefault();
            select(index+(event.key==='ArrowUp'?-1:1));
        }
    });
    on(results,'click',event=>{
        const option=event.target.closest('[role=option]');
        if(option)choose(Number(option.dataset.index));
    });
    on(close,'click',()=>dialog.close());
    on(dialog,'close',()=>{
        if(dialog.open)return;
        entries=[];
        matches=[];
        results.replaceChildren();
        field.value='';
    });
}
