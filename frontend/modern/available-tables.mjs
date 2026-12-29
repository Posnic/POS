// A choice lasts for this tab and one navigation. Only the seating editor
// may create a draft, after checking the current floor and any earlier draft.
export function availableTables(main,entry,primary,client,owner,t){
    const session=owner();
    const matches=()=>owner().user===session.user && owner().branch===session.branch;
    const node=(tag,parent,text='')=>{
        const element=document.createElement(tag);
        element.textContent=text;
        parent.append(element);
        return element;
    };
    const label=t('lang_choose_a_table','Choose a table');
    const trigger=node('button',entry,label);
    trigger.type='button';
    trigger.className='choose-seat';
    trigger.setAttribute('aria-keyshortcuts','F2');
    trigger.setAttribute('aria-haspopup','dialog');
    node('kbd',trigger,'F2').dir='ltr';
    const format=new Intl.NumberFormat(document.documentElement.lang || undefined);
    const fold=text=>text.trim().toLocaleLowerCase(document.documentElement.lang || undefined);
    const key='posnic.seat-choice.v1';
    let dialog;
    main.addEventListener('keydown',event=>{
        if(event.key!=='F2' || event.defaultPrevented || event.isComposing ||
           event.altKey || event.shiftKey || event.ctrlKey || event.metaKey || main.querySelector('dialog[open]'))return;
        event.preventDefault();
        if(!event.repeat)trigger.click();
    });
    trigger.onclick=()=>{
        if(dialog?.open || !matches())return;
        const origin=main.contains(document.activeElement)?document.activeElement:trigger;
        const sheet=dialog=node('dialog',main);
        sheet.className='available-floor';
        sheet.setAttribute('aria-labelledby','seat-title');
        const header=node('header',sheet);
        node('h2',header,label).id='seat-title';
        const close=node('button',header,t('lang_close','Close'));
        close.onclick=()=>sheet.close();
        const filters=node('div',sheet);
        filters.className='seat-filters';
        const input=node('input',filters);
        input.type='search';
        input.autocomplete='off';
        input.placeholder=t('lang_table','Table')+' / '+t('lang_table_area','Dining area');
        input.setAttribute('aria-label',input.placeholder+' · '+label);
        input.setAttribute('aria-controls','seat-list');
        const guests=node('label',filters,t('lang_kot_workspace_guests','Guests'));
        const size=node('input',guests);
        size.type='number';
        size.inputMode='numeric';
        size.min='1';
        size.max='1000';
        size.placeholder=t('lang_any','Any');
        size.setAttribute('aria-controls','seat-list');
        const status=node('div',sheet);
        status.setAttribute('role','status');
        const list=node('div',sheet);
        list.id='seat-list';
        const footer=node('footer',sheet);
        const refresh=node('button',footer);
        const floor=node('a',footer,primary.textContent);
        floor.href=primary.href;
        let guestsRequired=false,party=null,previousCount="",tables=[],version=0,ready=false,leaving=false;
        const current=()=>sheet.open && sheet.isConnected && matches();
        function clear(){
            ready=false;
            tables=[];
            list.replaceChildren();
        }
        function failed(){
            clear();
            status.textContent=t('lang_unavailable','Unavailable');
            refresh.textContent=t('lang_retry','Retry');
        }
        function scopeChanged(){
            if(!matches())sheet.close();
        }
        window.addEventListener('storage',scopeChanged);
        sheet.addEventListener('close',()=>{
            window.removeEventListener('storage',scopeChanged);
            clear();
            sheet.remove();
            if(dialog===sheet && origin.isConnected)origin.focus({preventScroll:true});
        },{once:true});
        function capacity(parent,row,tag){
            if(!row.maximum){
                if(size.value)node(tag,parent,t('lang_table_capacity','Seat capacity')+' · '+t('lang_not_configured','Not configured'));
                return;
            }
            const seats=row.capacity && row.capacity!==row.maximum?
                format.format(row.capacity)+'–'+format.format(row.maximum):format.format(row.maximum);
            node(tag,parent,t('lang_table_capacity','Seat capacity')+' · '+seats);
        }
        function choose(row){
            if(leaving || !current() || !ready || !tables.includes(row))return;
            if(party)return;
            const form=party=node('form',sheet);
            sheet.classList.add('confirm-seat');
            const title=header.querySelector('h2');
            title.replaceChildren();
            node('bdi',title,row.label);
            const summary=node('div',form);
            if(row.area)node('bdi',summary,row.area);
            capacity(summary,row,'span');
            const caption=node('label',form,guestsRequired?t('lang_kot_workspace_covers','Number of guests'):
                t('lang_guests_optional','Guests (optional)'));
            const count=node('input',caption);
            count.name='guests';
            count.type='number';
            count.inputMode='numeric';
            count.required=guestsRequired;
            count.min=guestsRequired?'1':'0';
            count.max=String(Math.min(row.maximum || 1000,1000));
            count.value=previousCount || size.value;
            const sizes=node('div',form);
            sizes.className='party-sizes';
            count.oninput=()=>{
                for(const button of sizes.children)
                    button.setAttribute('aria-pressed',String(Number(button.value)===count.valueAsNumber));
            };
            for(let n=1;n<=Math.min(6,Number(count.max));n++){
                const option=node('button',sizes,format.format(n));
                option.type='button';
                option.value=String(n);
                option.onclick=()=>{count.value=option.value;count.oninput();};
            }
            count.oninput();
            const actions=node('footer',form);
            const back=node('button',actions,t('lang_back','Back'));
            back.type='button';
            node('button',actions,t('lang_next','Next')).type='submit';
            back.onclick=()=>{
                previousCount=count.value;
                if(size.value && count.validity.valid){
                    size.value=count.valueAsNumber>0?count.value:'';
                    filter();
                }
                form.remove();
                party=null;
                sheet.classList.remove('confirm-seat');
                title.textContent=label;
                input.focus();
                input.select();
            };
            form.onsubmit=event=>{
                event.preventDefault();
                if(party!==form || !current() || leaving || !form.reportValidity())return;
                confirm(row,Number(count.value));
            };
            count.focus();
            count.select();
        }
        sheet.addEventListener('cancel',event=>{
            if(!party)return;
            event.preventDefault();
            party.querySelector('footer button').click();
        });
        function confirm(row,guests){
            try {
                window.sessionStorage.setItem(key,JSON.stringify({user:session.user,branch:session.branch,
                    table:row.id,guests,at:Date.now()}));
                leaving=true;
                sheet.close();
                window.location.assign(primary.href);
            }catch{
                party.querySelector("footer button").click();
                leaving=false;
                failed();
            }
        }
        function filter(){
            if(!ready || !current())return;
            const term=fold(input.value);
            const valid=size.validity.valid;
            size.setAttribute('aria-invalid',String(!valid));
            const needed=size.valueAsNumber || 0;
            const matches=tables.filter(row=>!term || fold(row.label).includes(term) || fold(row.area).includes(term));
            // Keep unconfigured tables reachable, but never present them as a confirmed fit.
            const fits=needed?matches.filter(row=>row.maximum>=needed):matches;
            const unknown=needed?matches.filter(row=>!row.maximum):[];
            const visible=valid?fits.concat(unknown):[];
            const fragment=document.createDocumentFragment();
            for(const row of visible){
                const button=node('button',fragment);
                node('bdi',button,row.label);
                if(row.area)node('bdi',button,row.area);
                capacity(button,row,'small');
                button.onclick=()=>choose(row);
            }
            list.replaceChildren(fragment);
            list.scrollTop=0;
            if(!valid)status.textContent=size.validationMessage;
            else if(!visible.length && (term || needed))status.textContent=t('lang_no_matches','No matches.');
            else {
                status.textContent=t('lang_available','Available')+' · '+format.format(fits.length);
                if(unknown.length)status.append('   /   '+t('lang_table_capacity','Seat capacity')+' · '+
                    t('lang_not_configured','Not configured')+' ('+format.format(unknown.length)+')');
            }
        }
        function read(){
            if(!current())return;
            const request=++version;
            clear();
            status.textContent=t('lang_loading_3','Loading…');
            refresh.textContent=t('lang_refresh','Refresh');
            client.get({url:'sales/keyboard-preview',quietStatuses:[403,404,409],timeout:10000,
                data:{kind:'available-tables',expectedUser:session.user,expectedBranch:session.branch}},data=>{
                if(!current() || request!==version)return;
                if(data?.user!==session.user || data.branch!==session.branch || !Array.isArray(data.tables) ||
                   !data.tables.every(row=>row && /^[a-f0-9]{24}$/.test(row.id) &&
                     typeof row.label==='string' && typeof row.area==='string'))return failed();
                const collator=new Intl.Collator(document.documentElement.lang || undefined,{numeric:true});
                tables=data.tables.slice().sort((a,b)=>collator.compare(a.area,b.area) || collator.compare(a.label,b.label));
                guestsRequired=data.guestsRequired===true;
                ready=true;
                filter();
            },()=>{if(current() && request===version)failed();});
        }
        refresh.onclick=()=>{input.focus();read();};
        input.oninput=filter;
        size.oninput=()=>{previousCount='';filter();};
        sheet.addEventListener('keydown',event=>{
            if(party){
                if(event.repeat && event.key==='Enter')event.preventDefault();
                return;
            }
            if(event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)return;
            if(event.target===size){
                if(event.key!=='Enter')return;
                event.preventDefault();
                if(!event.repeat && size.reportValidity())list.firstElementChild?.focus();
                return;
            }
            const buttons=[...list.children];
            const index=buttons.indexOf(event.target);
            if(event.target!==input && index<0)return;
            // Match the rendered grid, including a wrapped last row and RTL.
            const columns=Math.max(1,window.getComputedStyle(list).gridTemplateColumns.split(' ').length);
            if(event.key==='ArrowDown'){
                const next=index<0?0:index+columns;
                if(next<buttons.length)buttons[next].focus();
                else if(Math.floor(index/columns)<Math.floor((buttons.length-1)/columns))buttons.at(-1)?.focus();
            }else if(event.key==='ArrowUp')(index===-1?buttons.at(-1):buttons[index-columns] || input)?.focus();
            else if(index>=0 && ['ArrowLeft','ArrowRight'].includes(event.key)){
                const forward=event.key===(document.documentElement.dir==='rtl'?'ArrowLeft':'ArrowRight');
                buttons[index+(forward?1:-1)]?.focus();
            }
            else if(event.key==='Enter' && event.target===input){
                if(!event.repeat && input.value.trim() && buttons.length===1)buttons[0].click();
                else if(!event.repeat)buttons[0]?.focus();
            }else if(event.key!=='Enter' || !event.repeat)return;
            event.preventDefault();
        });
        sheet.showModal();
        input.focus();
        read();
    };
}
