// Optional commands live in More until they affect this sale.
export function mountBillActions(root,{on,signal,t}) {
    const actions=document.createElement('div');
    actions.className='bill-actions';
    root.querySelector('.total').before(actions);
    const charges=root.querySelector('#charges');
    if (charges) actions.append(charges);
    const touchMore=document.createElement('details');
    touchMore.className='coupon-more';
    const summary=document.createElement('summary');
    summary.textContent=t('lang_tab_more','More');
    const touchMenu=document.createElement('div');
    touchMenu.append(root.querySelector('#open-customer-display'));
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
        }
    });
    let workspace;
    const entries=[];
    function place(next){
        workspace=next;
        touchMore.hidden=!!workspace;
        if(workspace)touchMore.open=false;
        actions.hidden=!charges && (!!workspace || !entries.some(entry=>entry.applied));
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
