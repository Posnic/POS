// A local choice never invokes the underlying action. Only Enter or a
// pointer selection commits, so Escape can always preserve the old value.
export function searchableChoice(host,{id,on,t,label,changed}) {
    const get=selector=>host.querySelector(selector);
    const trigger=get('button'), input=get('input'), panel=get('section');
    const list=get('[role=listbox]'), empty=get('[role=status]');
    const caption=get('label');
    caption.textContent=label;
    caption.htmlFor=trigger.id=id;
    caption.id=id+'-label';
    trigger.setAttribute('aria-labelledby',caption.id+' '+id);
    input.placeholder=t('lang_search','Search');
    input.setAttribute('aria-label',input.placeholder+' · '+label);
    list.id=id+'-options';
    list.setAttribute('aria-label',label);
    for(const node of [trigger,input])node.setAttribute('aria-controls',list.id);
    let entries=[],shown=[],selected,index;
    function close(focus=false){
        panel.hidden=true;
        trigger.setAttribute('aria-expanded','false');
        input.setAttribute('aria-expanded','false');
        input.removeAttribute('aria-activedescendant');
        if(focus)trigger.focus();
    }
    function highlight(next){
        const option=list.children[next];
        if(!option)return;
        list.children[index]?.removeAttribute('data-highlight');
        index=next;
        option.dataset.highlight='';
        input.setAttribute('aria-activedescendant',option.id);
        option.scrollIntoView({block:'nearest'});
    }
    function filter(){
        const query=input.value.trim().toLowerCase();
        shown=entries.filter(([,text])=>text.toLowerCase().includes(query));
        list.replaceChildren(...shown.map(([value,text],i)=>{
            const option=document.createElement('div');
            option.id=list.id+'-'+i;
            option.setAttribute('role','option');
            option.setAttribute('aria-selected',value===selected);
            option.textContent=text;
            return option;
        }));
        empty.textContent=shown.length?'':t('lang_no_results','No results');
        input.removeAttribute('aria-activedescendant');
        index=-1;
        if(shown.length)highlight(query?0:Math.max(0,shown.findIndex(([value])=>value===selected)));
    }
    function open(){
        input.value='';
        panel.hidden=false;
        trigger.setAttribute('aria-expanded','true');
        input.setAttribute('aria-expanded','true');
        input.focus();
        filter();
    }
    function choose(i){
        if(!shown[i])return;
        const [value,text]=shown[i];
        close(true);
        if(selected===value)return;
        selected=value;
        trigger.textContent=text;
        changed();
    }
    on(trigger,'click',()=>panel.hidden?open():close(true));
    on(trigger,'keydown',event=>{
        if(['ArrowDown','ArrowUp'].includes(event.key)){
            event.preventDefault();
            open();
        }
    });
    on(input,'input',filter);
    on(input,'keydown',e=>{if(e.key==='Tab')close(true);});
    on(input,'keydown',event=>{
        if(event.isComposing || !['ArrowDown','ArrowUp','Enter','Escape'].includes(event.key))return;
        event.preventDefault();
        event.stopPropagation();
        if(event.key==='Escape')close(true);
        else if(event.key==='Enter')choose(index);
        else highlight(index+(event.key==='ArrowDown'?1:-1));
    });
    on(list,'mousedown',event=>event.preventDefault());
    on(list,'click',event=>choose([...list.children].indexOf(event.target)));
    on(host,'focusout',event=>{if(event.relatedTarget && !host.contains(event.relatedTarget))close();});
    on(host.closest('dialog'),'click',event=>{if(!host.contains(event.target))close();});
    on(host.closest('dialog'),'close',()=>close());
    return {
        get value(){return selected;},
        focus:()=>trigger.focus(),
        set(items){
            close();
            entries=items;
            selected=items[0]?.[0];
            trigger.textContent=items[0]?.[1] || '';
            trigger.disabled=!entries.length;
        }
    };
}
