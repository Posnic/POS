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
    const header=add('header',box);
    const heading=add('label',header,t('lang_table_orders','Table orders'));
    const previewKey=()=>document.documentElement.dir==='rtl'?'ArrowLeft':'ArrowRight';
    const keys=add('kbd',heading,'/   ↑ ↓   Enter');
    keys.dir='ltr';
    heading.htmlFor='table-query';
    const toggle=add('button',header,t('lang_items','Items'));
    toggle.type='button';
    toggle.hidden=true;
    toggle.setAttribute('aria-keyshortcuts','Space');
    toggle.setAttribute('aria-controls','table-results');
    const bar=add('div',box);
    const input=add('input',bar);
    input.type='search';
    input.setAttribute('aria-keyshortcuts','/');
    input.id=heading.htmlFor;
    input.maxLength=80;
    input.autocomplete='off';
    input.placeholder=t('lang_table','Table')+' / '+t('lang_order','Order');
    const refresh=add('button',bar,t('lang_refresh','Refresh'));
    const status=add('span',box);
    status.setAttribute('role','status');
    const list=add('nav',box);
    list.id='table-results';
    list.setAttribute('aria-label',heading.textContent);
    // Keep the ordinary list compact. In item view, touch users can
    // recheck even a one-line bill without navigating to the full editor.
    const quickViews=new Map();
    function updateHint(link){
        const key=previewKey();
        link.setAttribute('aria-keyshortcuts',key);
        link.title=t('lang_all_items','All items')+' '+(key==='ArrowLeft'?'←':'→');
        if(document.activeElement===link){
            keys.dir='auto';
            keys.textContent=link.title;
        }
    }
    // Direction can change while a ticket remains focused.
    const directionChanges=new window.MutationObserver(()=>{
        if(!box.isConnected)return directionChanges.disconnect();
        for(const link of quickViews.keys())updateHint(link);
    });
    const watchDirection=()=>directionChanges.observe(document.documentElement,{attributes:true,attributeFilter:['dir']});
    watchDirection();
    window.addEventListener('pagehide',()=>directionChanges.disconnect());
    function placeReview(link,{button,more},expanded){
        if(!more && !expanded)button.remove();
        else if(!button.isConnected)link.after(button);
    }
    function expand(show){
        for(const [link,view] of quickViews)placeReview(link,view,show);
        toggle.setAttribute('aria-expanded',String(show));
        list.classList.toggle('show-dishes',show);
    }
    toggle.onclick=()=>{if(sameScope())expand(!list.classList.contains('show-dishes'));};
    const pager=add('footer',box);
    const numbers=new Intl.NumberFormat(document.documentElement.lang || undefined);
    const quantity=new Intl.NumberFormat(document.documentElement.lang || undefined,{maximumFractionDigits:20});
    const size=6;
    const prev=add('button',pager,t('lang_previous','Previous'));
    const range=add('bdi',pager);
    range.dir='ltr';
    range.setAttribute('role','status');
    const next=add('button',pager,t('lang_next','Next'));
    prev.setAttribute('aria-keyshortcuts','PageUp');
    next.setAttribute('aria-keyshortcuts','PageDown');
    main.append(box);
    let timer,serial=0,start=0,pending=false,enter=false,unique=false;
    let review;
    function showSummary(link,row,{dishes,more=false}){
        // Full review replies include every active line. Keep the finder
        // bounded to the same twelve-line preview as a fresh page.
        more=more || dishes.length>12;
        let view=quickViews.get(link);
        if(!view){
            const button=document.createElement('button');
            button.type='button';
            button.setAttribute('aria-haspopup','dialog');
            button.onclick=()=>reviewItems(row,button,link);
            view={button};
            quickViews.set(link,view);
        }
        if(view.more!==more){
            view.more=more;
            view.button.textContent=more?t('lang_all_items','All items'):t('lang_view','View');
            view.button.setAttribute('aria-label',[view.button.textContent,link.querySelector('strong').textContent,
                row.order].filter(Boolean).join(' · '));
            placeReview(link,view,list.classList.contains('show-dishes'));
        }
        const summary=link.querySelector('small') || add('small',link);
        summary.replaceChildren();
        if(more)dishes=dishes.slice(0,2);
        toggle.hidden=false;
        let group=summary;
        for(const [index,dish] of dishes.entries()){
            if(index===2){
                add('span',summary,' …').className='dish-overflow';
                group=add('span',summary);
            }
            if(index)group.append(' · ');
            const line=add('bdi',group,quantity.format(dish.quantity)+' × ');
            line.dir='ltr';
            add('bdi',line,dish.name);
        }
        if(more)group.append(' …');
    }
    function reviewItems(row,source,link){
        if(!sameScope() || review?.open || !list.contains(source) || !list.contains(link))return;
        const generation=serial;
        const dialog=review=add('dialog',box);
        dialog.className='table-dishes';
        dialog.setAttribute('aria-labelledby','dish-title');
        const header=add('header',dialog);
        const title=add('strong',header);
        title.id='dish-title';
        add('bdi',add('bdi',title,t('lang_table','Table')+' '),row.table);
        if(row.order)add('bdi',add('bdi',title,t('lang_order','Order')+' '),row.order);
        const close=add('button',header,t('lang_close','Close'));
        close.onclick=()=>dialog.close();
        const note=add('p',dialog);
        note.setAttribute('role','status');
        const lines=add('ol',dialog);
        lines.setAttribute('aria-label',t('lang_all_items','All items'));
        lines.tabIndex=0;
        const retry=add('button',dialog,t('lang_retry','Retry'));
        retry.onclick=()=>read();
        const actions=add('footer',dialog);
        const count=add('span',actions);
        const open=add('button',actions);
        add('bdi',open,t('lang_open','Open'));
        open.disabled=true;
        open.setAttribute('aria-keyshortcuts','Enter');
        add('kbd',open,'Enter').dir='ltr';
        let reviewed;
        open.onclick=()=>{
            if(!open.disabled && reviewed && current())read(true);
        };
        lines.onkeydown=event=>{
            if(event.key!=='Enter' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)return;
            event.preventDefault();
            if(!event.repeat)open.click();
        };
        dialog.addEventListener('close',()=>{
            dialog.remove();
            if(review!==dialog)return;
            review=null;
            // A shortened ticket can lose its dedicated All items button.
            if(link.isConnected && sameScope())(source.isConnected?source:link).focus({preventScroll:true});
        });
        function current(){
            return review===dialog && dialog.open && box.isConnected && sameScope() &&
                generation===serial && link.isConnected;
        }
        function failed(xhr){
            if(!current())return;
            reviewed=null;
            lines.replaceChildren();
            lines.hidden=true;
            count.textContent='';
            close.focus();
            note.textContent=t('lang_unavailable','Unavailable');
            if([403,404,409].includes(xhr?.status)){
                // The ticket may have been settled while reviewing the list.
                dialog.addEventListener('close',()=>{
                    if(serial===generation && sameScope())load(start,0,true);
                },{once:true});
            }else retry.hidden=false;
        }
        function read(opening=false){
            if(!current())return;
            if(document.activeElement===retry || document.activeElement===open)close.focus();
            open.disabled=true;
            retry.hidden=true;
            lines.hidden=!opening;
            note.textContent=t('lang_loading_3','Loading…');
            client.get({url:'sales/keyboard-preview',timeout:10000,quietStatuses:[403,404,409],
                data:{kind:'table-orders',expectedUser:session.user,expectedBranch:session.branch,ticket:row.id}},data=>{
                if(!current())return;
                if(data?.user!==session.user || data.branch!==session.branch || data.ticket!==row.id ||
                    !Array.isArray(data.dishes))return failed();
                if(data.table!==row.table || data.order!==row.order)return failed({status:409});
                if(!data.dishes.length){
                    failed({status:409});
                    note.textContent=t('lang_no_matches','No matches.');
                    return;
                }
                // Compare only what the operator saw. The destination still
                // rechecks the live bill, permissions and any existing draft.
                const snapshot=JSON.stringify(data.dishes.map(dish=>[dish.name,dish.quantity]));
                if(opening && reviewed===snapshot){
                    dialog.close();
                    link.click();
                    return;
                }
                // Keep the row under the dialog in sync without replacing
                // the link that receives focus on Escape.
                showSummary(link,row,data);
                reviewed=snapshot;
                const items=document.createDocumentFragment();
                for(const dish of data.dishes){
                    const line=add('li',items);
                    add('bdi',line,quantity.format(dish.quantity)+' ×').dir='ltr';
                    add('bdi',line,dish.name);
                }
                lines.replaceChildren(items);
                lines.hidden=false;
                count.textContent=t('lang_lines','Lines')+' · '+numbers.format(data.dishes.length);
                open.disabled=false;
                note.textContent=opening?t('lang_hold_clear_changed','The list changed. Review it again.'):'';
                lines.scrollTop=0;
                if(document.activeElement===close)lines.focus({preventScroll:true});
            },failed);
        }
        dialog.showModal();
        read();
    }
    function choose(){
        if(unique)list.firstChild?.click();
        else list.firstChild?.focus();
    }
    input.addEventListener('blur',()=>{enter=false;});
    function reset(){
        if(review?.open)review.close();
        keys.dir='ltr';
        keys.textContent='/   ↑ ↓   Enter';
        clearTimeout(timer);
        serial++;
        pending=enter=unique=false;
        expand(false);
        quickViews.clear();
        toggle.hidden=true;
        list.replaceChildren();
        pager.hidden=true;
    }
    function load(offset,delay=0,focus=false){
        // Keep a keyboard anchor while replacing the page, without stealing focus on a late reply.
        if(focus)input.focus({preventScroll:true});
        reset();
        const token=serial;
        pending=true;
        start=offset;
        status.textContent=t('lang_loading_3','Loading…');
        refresh.textContent=t('lang_refresh','Refresh');
        function failed(){
            if(token!==serial)return;
            pending=enter=false;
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
                if(offset && !data.rows.length)return load(0,0,document.activeElement===input && focus);
                pending=false;
                // Enter may arrive before the debounce or network reply. Only a
                // unique match on the first page can open without confirmation.
                unique=!offset && !!input.value.trim() && (data.rows.length===1 && !data.more ||
                    data.rows[0]?.exact===true && !data.rows[1]?.exact);
                let selected;
                for(const row of data.rows){
                    const link=add('a',list);
                    link.href='dashboard.html#/kot_v2/'+encodeURIComponent(row.id);
                    if(focus?.ticket===row.id)selected=link;
                    link.addEventListener('click',event=>{
                        if(!sameScope() || token!==serial)return event.preventDefault();
                        if(event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)return;
                        remember({user:session.user,branch:session.branch,term:input.value,start,ticket:row.id});
                    });
                    add('bdi',add('strong',link,t('lang_table','Table')+' '),row.table);
                    if(row.preview?.dishes?.length){
                        updateHint(link);
                        link.addEventListener('focus',()=>updateHint(link));
                        link.addEventListener('blur',()=>{
                            keys.dir='ltr';
                            keys.textContent='/   ↑ ↓   Enter';
                        });
                        link.addEventListener('keydown',event=>{
                            if(event.key!==previewKey() || event.isComposing || event.altKey || event.ctrlKey ||
                                event.metaKey || event.shiftKey || event.defaultPrevented)return;
                            event.preventDefault();
                            if(!event.repeat && token===serial)reviewItems(row,link,link);
                        });
                        showSummary(link,row,row.preview);
                    }
                    if(row.order)add('bdi',add('span',link,t('lang_order','Order')+' '),row.order);
                }
                status.textContent=data.rows.length?'':start || input.value.trim()?
                    t('lang_no_matches','No matches.'):t('lang_no_active_orders_2','No active orders');
                pager.hidden=!start && !data.more;
                prev.disabled=!start;
                next.disabled=!data.more;
                range.textContent=data.rows.length?numbers.format(start+1)+(data.rows.length>1?'–'+numbers.format(start+data.rows.length):''):'';
                if(enter && document.activeElement===input){
                    enter=false;
                    choose();
                }else if(focus && document.activeElement===input){
                    // A different order can occupy the same position after settlement.
                    if(focus.ticket)(selected || refresh).focus();
                    else (focus==='last'?[...list.querySelectorAll('a')].at(-1):list.firstChild)?.focus();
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
        if(review?.open)return;
        if(e.key==='/' && target!==input)input.select();
        else if(e.key==='Escape' && box.contains(target)){
            if(list.classList.contains('show-dishes')){
                if(target.matches('nav > button'))target.previousElementSibling.focus();
                expand(false);
            }
            else if(input.value){input.value='';load(0);input.focus();}
            else primary.focus();
        }else if(target===input || target.parentNode===list){
            const links=[...list.querySelectorAll('a')];
            const line=target.matches('nav > button')?target.previousElementSibling:target;
            const index=links.indexOf(line);
            if(e.key===' ' && target===line && target!==input && !toggle.hidden){
                e.preventDefault();
                if(!e.repeat)toggle.click();
                return;
            }
            if(e.key==='Enter' && e.repeat)return e.preventDefault();
            const forward=!pager.hidden && !next.disabled;
            const backward=!pager.hidden && !prev.disabled;
            if(e.key==='PageDown' && forward)next.click();
            else if(e.key==='PageUp' && backward)prev.click();
            else if(e.key==='Home' && target!==input)list.firstChild.focus();
            else if(e.key==='End' && target!==input)links.at(-1).focus();
            else if(e.key==='ArrowDown'){
                if(target===input)list.firstChild?.focus();
                else if(links[index+1])links[index+1].focus();
                else if(forward)next.click();
            }else if(e.key==='ArrowUp'){
                if(target===input)links.at(-1)?.focus();
                else if(links[index-1])links[index-1].focus();
                else if(backward)load(start-size,0,'last');
                else input.focus();
            }
            else if(e.key==='Enter' && target===input){
                if(pending)enter=true;
                else choose();
            }
            else return;
        }else return;
        e.preventDefault();
    }
    // The return point belongs to this history entry, never to a shared device preference.
    function remember(value){
        try{
            const state={...window.history.state};
            if(value)state.posnicTableReturn=value;
            else delete state.posnicTableReturn;
            window.history.replaceState(state,'');
        }catch{ /* A restricted webview can still open the ticket. */ }
    }
    function resume(){
        const saved=window.history.state?.posnicTableReturn;
        if(saved)remember(null);
        if(!saved || !sameScope() || saved.user!==session.user || saved.branch!==session.branch ||
            typeof saved.term!=='string' || saved.term.length>input.maxLength ||
            typeof saved.ticket!=='string' || !saved.ticket ||
            !Number.isInteger(saved.start) || saved.start<0 || saved.start>999999 || saved.start%size){
            input.value='';
            load(0);
            return;
        }
        input.value=saved.term;
        load(saved.start,0,{ticket:saved.ticket});
    }
    window.addEventListener('storage',()=>{
        if(sameScope())return;
        input.value='';
        remember(null);
        load(0);
    });
    window.addEventListener('pageshow',e=>{if(e.persisted){watchDirection();resume();}});
    resume();
}
