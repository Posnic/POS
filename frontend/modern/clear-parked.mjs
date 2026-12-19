// Branch-wide list visibility only. Never replay the action on a lost response.
export function mountClearParked(root,list,{on,reviewClear,clearParked,busy,locale,invalidate,refresh}){
    const trigger=document.createElement('button');
    trigger.type='button';
    trigger.id='clear-parked';
    trigger.hidden=true;
    trigger.textContent='Clear list…';
    trigger.setAttribute('aria-haspopup','dialog');
    list.querySelector('footer').append(trigger);
    const panel=document.createElement('dialog');
    panel.id='clear-parked-confirm';
    panel.setAttribute('aria-labelledby','clear-title');
    panel.setAttribute('aria-describedby','clear-scope clear-effect');
    panel.innerHTML=`
        <h2 id="clear-title">Clear parked list?</h2>
        <p id="clear-scope" role="status"></p>
        <p id="clear-effect">This hides all holds in this branch from Parked and Recent sales, including those beyond the visible list. Stock stays reserved. Sale records and payments stay unchanged.</p>
        <p role="alert"></p>
        <footer><button id="keep-parked" autofocus>Keep list</button>
        <button id="hide-parked" disabled>Clear list</button></footer>`;
    // Keep translated sentences and mixed-script branch names readable
    // without changing the parent dialog's button order.
    panel.querySelectorAll('h2,p').forEach(node=>node.dir='auto');
    root.append(panel);
    const scope=panel.querySelector('#clear-scope'), alert=panel.querySelector('[role=alert]');
    const back=panel.querySelector('#keep-parked'), confirm=panel.querySelector('#hide-parked');
    const format=new Intl.NumberFormat(locale);
    let request=0,review,saving=false;
    function close(){
        ++request;
        panel.close();
        trigger.focus();
    }
    on(panel,'cancel',event=>{
        event.preventDefault();
        if(!saving)close();
    });
    on(panel,'keydown',event=>{
        if(saving && event.key==='Escape')event.preventDefault();
    });
    on(back,'click',()=>{if(!saving)close();});
    on(trigger,'click',async()=>{
        if(saving || panel.open || !list.open || trigger.hidden)return;
        invalidate();
        const version=++request;
        review=null;
        confirm.disabled=true;
        alert.textContent='';
        scope.textContent='Checking the full branch list…';
        panel.showModal();
        back.focus();
        try{
            const current=await reviewClear();
            if(version!==request || !panel.open)return;
            if(!current.count){
                close();
                await refresh('The list changed.');
                return;
            }
            scope.replaceChildren();
            if(current.shop){
                const branch=document.createElement('bdi');
                branch.textContent=current.shop;
                scope.append(branch,' · ');
            }
            scope.append(format.format(current.count)+(current.count===1?' parked sale':' parked sales'));
            review=current;
            confirm.disabled=false;
        }catch(error){
            if(version!==request)return;
            scope.textContent='';
            alert.textContent=error.message;
        }
    });
    on(confirm,'click',async()=>{
        if(!review || saving || !panel.open)return;
        saving=back.disabled=confirm.disabled=true;
        busy(true,false);
        scope.textContent='Clearing the parked list…';
        let notice;
        try{
            const count=await clearParked(review.revision);
            notice=format.format(count)+(count===1?' parked sale hidden.':' parked sales hidden.');
        }catch(error){
            notice=error.status===409?'The list changed. Review it again.':
                'Could not confirm the change. Check the refreshed list before trying again.';
        }finally{
            review=null;
            saving=back.disabled=false;
            busy(false,false);
        }
        close();
        list.querySelector('#close-parked').focus();
        await refresh(notice);
    });
    return available=>{trigger.hidden=!available;};
}
