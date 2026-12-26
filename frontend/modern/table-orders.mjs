// The Classic workspace rechecks availability and owns any saved draft.
export function tableOrders(main,primary,client,owner,t){
    const session=owner();
    const sameScope=()=>owner().user===session.user && owner().branch===session.branch;
    const box=document.createElement('section');
    box.className='table-orders';
    const add=(tag,parent,label='')=>{
        const el=document.createElement(tag);
        el.textContent=label;
        parent.append(el);
        return el;
    };
    const heading=add('label',box,t('lang_table_orders','Table orders'));
    const keys=add('kbd',heading,'/   ↑ ↓   Enter');
    keys.dir='ltr';
    heading.htmlFor='table-query';
    const bar=add('div',box);
    const input=add('input',bar);
    input.type='search';
    input.setAttribute('aria-keyshortcuts','/');
    input.id=heading.htmlFor;
    input.maxLength=80;
    input.autocomplete='off';
    input.placeholder=t('lang_search','Search')+' · '+t('lang_table','Table')+' / '+t('lang_order','Order');
    const refresh=add('button',bar,t('lang_refresh','Refresh'));
    const status=add('span',box);
    status.setAttribute('role','status');
    const list=add('nav',box);
    list.setAttribute('aria-label',heading.textContent);
    const pager=add('footer',box);
    const numbers=new Intl.NumberFormat(document.documentElement.lang || undefined);
    const size=6;
    const prev=add('button',pager,t('lang_previous','Previous'));
    const range=add('bdi',pager);
    range.dir='ltr';
    range.setAttribute('role','status');
    const next=add('button',pager,t('lang_next','Next'));
    prev.setAttribute('aria-keyshortcuts','PageUp');
    next.setAttribute('aria-keyshortcuts','PageDown');
    main.append(box);
    let timer,serial=0,start=0;
    function reset(){
        clearTimeout(timer);
        serial++;
        list.replaceChildren();
        pager.hidden=true;
    }
    function load(offset,delay=0,focus=false){
        // Keep a keyboard anchor while replacing the page, without stealing focus on a late reply.
        if(focus)input.focus({preventScroll:true});
        reset();
        const token=serial;
        start=offset;
        status.textContent=t('lang_loading_3','Loading…');
        refresh.textContent=t('lang_refresh','Refresh');
        function failed(){
            if(token!==serial)return;
            status.textContent=t('lang_unavailable','Unavailable');
            refresh.textContent=t('lang_retry','Retry');
            if(focus && document.activeElement===input)refresh.focus();
        }
        timer=setTimeout(()=>{
            if(!sameScope())return failed();
            client.get({url:'sales/keyboard-preview',timeout:10000,quietStatuses:[403,404,409],
                data:{kind:'table-orders',expectedUser:session.user,expectedBranch:session.branch,
                    start,term:input.value.trim()}},data=>{
                if(token!==serial || !box.isConnected)return;
                if(!sameScope() || data?.user!==session.user || data.branch!==session.branch ||
                    !Array.isArray(data.rows))return failed();
                // Another till may have settled the final order while paging.
                if(offset && !data.rows.length)return load(0,0,focus && document.activeElement===input);
                for(const row of data.rows){
                    const link=add('a',list);
                    link.href='dashboard.html#/kot_v2/'+encodeURIComponent(row.id);
                    add('bdi',add('strong',link,t('lang_table','Table')+' '),row.table);
                    if(row.order)add('bdi',add('span',link,t('lang_order','Order')+' '),row.order);
                }
                status.textContent=data.rows.length?'':start || input.value.trim()?
                    t('lang_no_matches','No matches.'):t('lang_no_active_orders_2','No active orders');
                pager.hidden=!start && !data.more;
                prev.disabled=!start;
                next.disabled=!data.more;
                range.textContent=data.rows.length?numbers.format(start+1)+(data.rows.length>1?'–'+numbers.format(start+data.rows.length):''):'';
                if(focus && document.activeElement===input){
                    (focus==='last'?list.lastChild:list.firstChild)?.focus();
                }
            },failed);
        },delay);
    }
    input.oninput=e=>{
        if(e.isComposing){reset();status.textContent='';return;}
        load(0,160);
    };
    input.addEventListener('compositionend',()=>load(0,160));
    refresh.onclick=()=>load(start,0,true);
    prev.onclick=()=>load(start-size,0,true);
    next.onclick=()=>load(start+size,0,true);
    box.onclick=e=>{
        if(!sameScope()){e.preventDefault();load(0);}
    };
    box.addEventListener('keydown',navigate);
    primary.parentElement.addEventListener('keydown',navigate);
    function navigate(e){
        if(e.altKey || e.ctrlKey || e.metaKey || e.isComposing || !box.isConnected)return;
        const target=e.target;
        if(e.key==='/' && target!==input)input.select();
        else if(e.key==='Escape' && box.contains(target)){
            if(input.value){input.value='';load(0);input.focus();}
            else primary.focus();
        }else if(target===input || target.parentNode===list){
            const forward=!pager.hidden && !next.disabled;
            const backward=!pager.hidden && !prev.disabled;
            if(e.key==='PageDown' && forward)next.click();
            else if(e.key==='PageUp' && backward)prev.click();
            else if(e.key==='Home' && target!==input)list.firstChild.focus();
            else if(e.key==='End' && target!==input)list.lastChild.focus();
            else if(e.key==='ArrowDown'){
                if(target===input)list.firstChild?.focus();
                else if(target.nextSibling)target.nextSibling.focus();
                else if(forward)next.click();
            }else if(e.key==='ArrowUp'){
                if(target===input)list.lastChild?.focus();
                else if(target.previousSibling)target.previousSibling.focus();
                else if(backward)load(start-size,0,'last');
                else input.focus();
            }
            else if(e.key==='Enter' && target===input)list.firstChild?.click();
            else return;
        }else return;
        e.preventDefault();
    }
    window.addEventListener('storage',()=>{if(!sameScope())load(0);});
    window.addEventListener('pageshow',e=>{if(e.persisted)load(0);});
    load(0);
}
