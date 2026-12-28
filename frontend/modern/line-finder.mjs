// Search the rendered document locally, preserving line order, amounts and focus.
export function mountLineFinder({dialog,area,on,t,locale,prefix,selector,label,codes,enter,reveal=row=>row.scrollIntoView({block:'nearest'})}){
    const number=new Intl.NumberFormat(locale,{useGrouping:false}).format;
    function add(parent,tag,text){
        const node=document.createElement(tag);
        node.textContent=text;
        parent.append(node);
        return node;
    }
    const finder=document.createElement('div');
    finder.className=prefix+'-find line-finder';
    const search=add(finder,'input','');
    search.id=prefix+'-find';
    search.type='search';
    search.dir='auto';
    search.autocomplete='off';
    search.placeholder=codes?t('lang_find_item_name_sku_or_barcode','Find by item name, SKU or barcode'):
        t('lang_search_items','Search items');
    search.setAttribute('aria-label',search.placeholder);
    search.setAttribute('aria-keyshortcuts','Control+f Meta+f');
    const position=add(finder,'output','');
    const prev=add(finder,'button','↑'),next=add(finder,'button','↓');
    next.id=prefix+'-next';
    prev.type=next.type='button';
    prev.setAttribute('aria-label',t('lang_previous','Previous'));
    next.setAttribute('aria-label',t('lang_next','Next'));
    let matches=[],index=0;
    function highlight(delta=0){
        matches[index]?.removeAttribute('data-match');
        if(!matches.length){
            position.textContent=search.value.trim()?t('lang_no_matches_found','No matches found'):'';
            return;
        }
        index=(index+delta+matches.length)%matches.length;
        const count=document.createElement('bdi');
        count.dir='ltr';
        count.textContent=number(index+1)+' / '+number(matches.length);
        position.replaceChildren(count);
        const row=matches[index];
        row.setAttribute('data-match','');
        reveal(row);
    }
    function findLines(){
        matches[index]?.removeAttribute('data-match');
        const raw=search.value.trim().normalize();
        const term=raw.toLocaleLowerCase(locale),key=raw.toLowerCase();
        index=0;
        matches=[];
        const partial=[];
        if(term)area.querySelectorAll(selector).forEach((row,i)=>{
            // Keep exact scans ahead of partial matches without moving document lines.
            const identifiers=codes?.(i)||[];
            if(identifiers.some(code=>code.normalize().toLowerCase()===key))matches.push(row);
            else if(label(i,row).normalize().toLocaleLowerCase(locale).includes(term) ||
                identifiers.some(code=>code.normalize().toLowerCase().includes(key)))partial.push(row);
        });
        matches=matches.concat(partial);
        prev.disabled=next.disabled=matches.length<2;
        highlight();
    }
    on(window,'resize',()=>{
        if(!dialog.open || !finder.isConnected)return;
        const row=(area.contains(document.activeElement) && document.activeElement.closest(selector)) || matches[index];
        if(row)reveal(row);
    });
    on(search,'input',findLines);
    on(prev,'click',()=>highlight(-1));
    on(next,'click',()=>highlight(1));
    on(dialog,'keydown',event=>{
        if(search.disabled || !finder.isConnected || event.defaultPrevented || event.isComposing || event.altKey)return;
        if(event.ctrlKey || event.metaKey){
            if(event.key.toLowerCase()==='f' && !event.shiftKey && finder.getClientRects().length){
                event.preventDefault();
                search.focus();
                search.select();
            }
            return;
        }
        if(event.target!==search)return;
        if(event.key==='Enter'){
            event.preventDefault();
            if(enter)enter(matches[index]);
            else if(!event.repeat)highlight(event.shiftKey?-1:1);
        }else if(event.key==='ArrowDown' || event.key==='ArrowUp'){
            event.preventDefault();
            highlight(event.key==='ArrowDown'?1:-1);
        }else if(event.key==='Escape' && search.value){
            event.preventDefault();
            search.value='';
            findLines();
        }
    });
    return {
        show(initial=''){
            area.before(finder);
            search.value=initial;
            findLines();
        },
        hide(){
            finder.remove();
            matches[index]?.removeAttribute('data-match');
            matches=[];
            search.value='';
        },
        lock(value){
            search.disabled=value;
            prev.disabled=next.disabled=value || matches.length<2;
        }
    };
}
