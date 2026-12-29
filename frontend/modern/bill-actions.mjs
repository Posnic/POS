// Use rendered positions so wrapping, hidden actions and RTL need no column map.
function adjacentAction(items,current,key) {
    const horizontal=key==='ArrowLeft' || key==='ArrowRight';
    const forward=key==='ArrowRight' || key==='ArrowDown';
    if(!current)return forward?items[0]:items.at(-1);
    const origin=current.getBoundingClientRect();
    let next, distance=Infinity, offset=Infinity;
    for(const item of items){
        if(item===current)continue;
        const box=item.getBoundingClientRect();
        const dx=box.left-origin.left, dy=box.top-origin.top;
        if(horizontal && Math.abs(dy)>1)continue;
        const step=(horizontal?dx:dy)*(forward?1:-1);
        if(step<=1)continue;
        // A partial final row can lack the current column.
        if(step<distance || (step===distance && Math.abs(dx)<offset)){
            next=item;
            distance=step;
            offset=Math.abs(dx);
        }
    }
    if(next || horizontal)return next;
    return forward?items[0]:items.at(-1);
}

// A till can alternate between a scanner, touch and physical keys mid-sale.
export function navigateMore(event,more,menu,claimsKey,fitMenu) {
    if(event.isComposing || event.defaultPrevented || event.altKey || event.ctrlKey ||
        event.metaKey || event.shiftKey)return;
    const key=event.key;
    const horizontal=key==='ArrowLeft' || key==='ArrowRight';
    if(!horizontal && !['ArrowUp','ArrowDown','Home','End'].includes(key))return;
    if(claimsKey?.(event))return;
    if(horizontal && (!more.open || !menu.contains(event.target)))return;
    if(!more.open && (key==='Home' || key==='End'))return;
    event.preventDefault();
    more.open=true;
    fitMenu?.();
    const items=[...menu.querySelectorAll('button:enabled')].filter(b=>b.getClientRects().length);
    if(!items.length)return;
    const current=event.target.closest('button');
    const next=key==='Home'?items[0]:key==='End'?items.at(-1):adjacentAction(items,current,key);
    next?.focus();
}

// Optional commands live in More until they affect this sale.
export function mountBillActions(root,{on,signal,t,claimsKey,groupDisplay=true}) {
    const actions=document.createElement('div');
    actions.className='bill-actions';
    root.querySelector('.total').before(actions);
    const touchMore=document.createElement('details');
    touchMore.className='coupon-more';
    const summary=document.createElement('summary');
    summary.textContent=t('lang_tab_more','More');
    const touchMenu=document.createElement('div');
    if(groupDisplay)touchMenu.append(root.querySelector('#open-customer-display'));
    touchMore.append(summary,touchMenu);
    root.querySelector('#sale-note').before(touchMore);
    on(root,'focusin',event=>{
        if(touchMore.open && !touchMore.contains(event.target))touchMore.open=false;
    });
    on(root,'pointerdown',event=>{
        if(touchMore.open && !touchMore.contains(event.target))touchMore.open=false;
    });
    on(touchMore,'keydown',event=>{
        if(event.key==='Escape' && touchMore.open){
            event.preventDefault();
            touchMore.open=false;
            summary.focus();
            return;
        }
        navigateMore(event,touchMore,touchMenu,claimsKey);
    });
    let workspace;
    const entries=[];
    function place(next){
        workspace=next;
        touchMore.hidden=!!workspace;
        if(workspace)touchMore.open=false;
        actions.hidden=!!workspace || !entries.some(entry=>entry.applied);
        let previous;
        for(const {launch,applied} of entries){
            const target=applied ? workspace?.tools || actions : workspace?.menu || touchMenu;
            if(!applied){
                // The display command can still be in transit between layouts.
                // Keep the same Tab order even while its placeholder is here.
                const before=previous?previous.nextSibling:target.firstChild;
                if(before!==launch)target.insertBefore(launch,before);
                previous=launch;
            }else if(launch.parentElement!==target){
                if(workspace)target.insertBefore(launch,workspace.more);
                else target.append(launch);
            }
        }
    }
    // Checking a price can move focus to Apply before the operator releases
    // Enter. Keep native form activation for the next distinct press only.
    function preventRepeat(event){
        if(event.key==='Enter' && event.repeat && !event.isComposing &&
            event.target.matches('input,button'))event.preventDefault();
    }
    function register(launch,dialog){
        if(dialog)on(dialog,'keydown',preventRepeat);
        const entry={launch,applied:false};
        entries.push(entry);
        on(launch,'click',()=>{
            touchMore.open=false;
            if(workspace)workspace.more.open=false;
        });
        if(dialog)on(dialog,'close',()=>{
            if(signal.aborted || root.querySelector('dialog[open]'))return;
            if(document.activeElement===document.body || document.activeElement===launch || dialog.contains(document.activeElement)){
                const target=entry.applied?launch:workspace?.more.querySelector('summary') || summary;
                target.focus({preventScroll:true});
            }
        });
        place(workspace);
        return applied=>{
            entry.applied=!!applied;
            place(workspace);
        };
    }
    return {place,register};
}
