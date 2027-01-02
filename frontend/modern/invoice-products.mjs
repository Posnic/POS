// Search is independent of the active cart. Selecting a suggestion only
// changes the draft editor. The server reprices it on review and save.
export function invoiceProducts({form,node,t,products,amount,choose,buyers=false,onSearch}){
    const label=node('label',buyers?t('lang_search_customers_by_name_or_phone','Search customers by name or phone'):t('lang_search_items','Search items'));
    const input=node('input','');
    input.type='search';
    input.autocomplete='off';
    input.id=buyers?'invoice-buyer-query':'invoice-product-query';
    input.maxLength=80;
    input.enterKeyHint='search';
    label.append(input);
    const matches=node('div','');
    matches.id='invoice-product-matches';
    const status=node('small','');
    status.setAttribute('role','status');
    form.append(label,status,matches);
    let generation=0,timer;
    function clear(){
        generation++;
        clearTimeout(timer);
        matches.replaceChildren();
        status.textContent='';
    }
    function lookup(immediate){
        clear();
        const query=input.value.trim();
        if(!query)return;
        const version=generation;
        status.textContent=t('lang_loading_3','Loading…');
        timer=setTimeout(async()=>{
            if(!form.isConnected || input.disabled)return;
            try{
                const rows=await products(query);
                if(version!==generation || !form.isConnected || input.disabled)return;
                status.textContent=rows.length?'':buyers?t('lang_no_customers_match_this_filter','No customers match this filter.'):t('lang_invoice_no_items','No matches. Try another name or code.');
                for(const product of rows){
                    const title=[product.name,product.variant,product.sku].filter(Boolean).join(' · ');
                    if(product.weighed || product.units?.length){
                        matches.append(node('small',title+' · '+t('lang_invoice_unit_required','Requires a selling unit. Use New Sale.')));
                        continue;
                    }
                    const option=node('button',buyers?[product.name,product.phone].filter(Boolean).join(' · '):title+' · '+amount(product.price));
                    option.dir='auto';
                    option.type='button';
                    option.onclick=()=>{
                        clear();
                        input.value='';
                        choose(product);
                    };
                    matches.append(option);
                }
                if(immediate)matches.querySelector('button')?.focus();
            }catch{
                if(version===generation)status.textContent=buyers?t('lang_could_not_load_customers_try_again','Could not load customers - try again.'):t('lang_could_not_load_items_try_again','Could not load items - try again.');
            }
        },immediate?0:220);
    }
    input.oninput=event=>{event.stopPropagation();onSearch?.();lookup(false);};
    input.onkeydown=event=>{
        if(event.isComposing)return;
        if(event.key==='Enter' || event.key==='ArrowDown'){
            event.preventDefault();
            event.stopPropagation();
            const first=matches.querySelector('button');
            if(first)first.focus();
            else lookup(true);
        }else if(event.key==='Escape' && input.value){
            event.preventDefault();
            event.stopPropagation();
            input.value='';
            clear();
        }
    };
    return {input,clear};
}
