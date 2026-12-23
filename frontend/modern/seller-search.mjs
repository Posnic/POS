// Keep the input focused for both scanners and keyboards. The shared picker
// owns identity, permission checks, confirmation and barcode resolution.
let sequence=0;
export function sellerSearch({picker,input,message,clear,choose,scan,t,locale}){
    const id='seller-options-'+(++sequence);
    const node=(tag,text='',cls='')=>{
        const el=document.createElement(tag);
        el.textContent=text;
        el.className=cls;
        return el;
    };
    picker.classList.add('seller-search');
    const header=picker.querySelector('header');
    const title=t('lang_choose_seller','Choose salesperson');
    header.querySelector('strong').textContent=title;
    picker.setAttribute('aria-label',title);
    const cancel=header.querySelector('button');
    cancel.textContent=t('lang_close','Close');
    cancel.append(' ',node('kbd','Esc'));
    cancel.setAttribute('aria-label',t('lang_close_salesperson_selector','Close salesperson selector'));
    picker.querySelector('p').remove();
    const search=node('label','','seller-query');
    search.innerHTML='<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg>';
    input.placeholder=t('lang_seller_query','Name, code or badge');
    input.setAttribute('aria-label',input.placeholder);
    input.spellcheck=false;
    input.setAttribute('role','combobox');
    input.setAttribute('aria-autocomplete','list');
    input.setAttribute('aria-controls',id);
    input.setAttribute('aria-expanded','false');
    search.append(input);
    const guide=node('section','','seller-guide');
    const count=node('small');
    count.setAttribute('role','status');
    const select=t('lang_select','Select');
    guide.append(count,node('small','↑ ↓ '+t('lang_move','Move')+'　Enter '+select));
    const list=node('section','','seller-options');
    list.id=id;
    list.setAttribute('role','listbox');
    list.setAttribute('aria-label',title);
    const help=node('section','','seller-help');
    const hint=node('span');
    clear.textContent=t('lang_seller_unassign','Leave unassigned');
    help.append(hint,clear);
    picker.append(search,guide,list,message,help);
    const number=new Intl.NumberFormat(locale);
    const fold=s=>s.normalize('NFC').toLocaleLowerCase(locale);
    let people=[],matches=[],active=-1,current,locked=true;
    function move(index){
        list.children[active]?.setAttribute('aria-selected','false');
        active=matches.length?Math.max(0,Math.min(index,matches.length-1)):-1;
        const item=list.children[active];
        if(!item){input.removeAttribute('aria-activedescendant');return;}
        item.setAttribute('aria-selected','true');
        input.setAttribute('aria-activedescendant',item.id);
        item.scrollIntoView({block:'nearest'});
    }
    function draw(){
        if(!picker.open)return;
        const query=fold(input.value.trim());
        list.replaceChildren();
        matches=locked?[]:people.filter(p=>p.nameKey.includes(query)||p.codeKey.includes(query));
        count.textContent=number.format(matches.length)+' / '+number.format(people.length);
        const fragment=document.createDocumentFragment();
        for(const [index,p] of matches.entries()){
            const option=node('div');
            option.id=id+'-'+index;
            option.setAttribute('role','option');
            option.setAttribute('aria-selected','false');
            const name=node('bdi',p.name);
            const start=p.nameKey.indexOf(query);
            if(query && start>=0 && p.nameKey.length===p.name.length){
                name.replaceChildren(p.name.slice(0,start),node('mark',p.name.slice(start,start+query.length)),
                    p.name.slice(start+query.length));
            }
            if(p.self)name.append(' · '+t('lang_seller_me','Me'));
            if(p.scheduled)name.append(' · '+t('lang_seller_scheduled','Scheduled'));
            const code=node('bdi',p.code);
            code.dir='ltr';
            option.append(name,code,node('span',select+' ↵'));
            option.onclick=()=>{ if(!locked&&picker.open)choose(p.person); };
            fragment.append(option);
        }
        if(!locked&&!matches.length)fragment.append(node('p',t('lang_no_matches','No matches.')));
        list.append(fragment);
        const exact=query?matches.findIndex(p=>p.codeKey===query):matches.findIndex(p=>p.person.id===current);
        move(exact);
    }
    input.oninput=draw;
    input.onkeydown=event=>{
        if(event.isComposing||!['Enter','ArrowUp','ArrowDown'].includes(event.key))return;
        event.preventDefault();
        event.stopPropagation();
        if(locked)return;
        if(event.key!=='Enter')return move(active+(event.key==='ArrowDown'?1:-1));
        if(event.repeat)return;
        const raw=input.value.trim();
        if(/^PNSELL1-/i.test(raw))return scan(raw);
        if(matches[active])choose(matches[active].person);
    };
    return {
        load(rows,mode){
            people=rows.map(person=>({person,name:person.name,code:person.code,
                nameKey:fold(person.name),codeKey:fold(person.code),self:person.self,scheduled:person.scheduled}));
            hint.textContent=mode==='required'?t('lang_seller_required','Seller required · Cashier stays signed in.'):
                t('lang_seller_optional','Cashier stays signed in.');
        },
        set selected(person){current=person?.id;},
        set disabled(value){
            locked=value;
            input.readOnly=value;
            list.setAttribute('aria-busy',String(value));
            draw();
        },
        open(){
            input.placeholder=picker.clientWidth<360?t('lang_seller_short_query','Name, code or badge'):
                t('lang_seller_query','Name, code or badge');
            input.setAttribute('aria-expanded','true');
            draw();
        },
        close(){
            input.setAttribute('aria-expanded','false');
            input.removeAttribute('aria-activedescendant');
            matches=[];
            list.replaceChildren();
        }
    };
}
