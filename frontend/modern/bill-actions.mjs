// A till can alternate between a scanner, touch and physical keys mid-sale.
export function navigateMore(event,more,menu,bindings,fitMenu) {
    if(event.isComposing || event.defaultPrevented || event.altKey || event.ctrlKey ||
        event.metaKey || event.shiftKey)return;
    const key=event.key;
    if(!['ArrowUp','ArrowDown','Home','End'].includes(key) ||
        (bindings && [...bindings.mapping().values()].includes(bindings.chord(event))))return;
    if(!more.open && (key==='Home' || key==='End'))return;
    event.preventDefault();
    more.open=true;
    fitMenu?.();
    const items=[...menu.querySelectorAll('button:enabled')].filter(b=>b.getClientRects().length);
    if(!items.length)return;
    const start=items.indexOf(event.target);
    const last=items.length-1;
    const index=key==='Home'?0:key==='End'?last:key==='ArrowDown'?
        (start===last?0:start+1):(start<=0?last:start-1);
    items[index].focus();
}

// Optional commands live in More until they affect this sale.
export function mountBillActions(root,{on,signal,t,bindings,groupDisplay=true}) {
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
        navigateMore(event,touchMore,touchMenu,bindings);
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
    function register(launch,dialog){
        const entry={launch,applied:false};
        entries.push(entry);
        on(launch,'click',()=>{
            touchMore.open=false;
            if(workspace)workspace.more.open=false;
        });
        on(dialog,'close',()=>{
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
