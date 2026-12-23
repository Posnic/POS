import { cashValues, tenderAmounts } from './tender.mjs';

// Only definitions are saved. The example, its counts and its totals live in this view.
export async function mountDenominations(root,{client,t,locale,owner}) {
    const initial=owner();
    const scope=()=>initial.branch===owner().branch && initial.user===owner().user;
    const api=(method,url,body)=>new Promise((resolve,reject)=>{
        if(!scope())return reject(Error('Changed session'));
        client[method]({url:'setting/'+url,timeout:15000,...(body?{data:JSON.stringify(body)}:{})},
            data=>scope()&&data?.type==='success'?resolve(data):reject(Error('Refresh')),reject);
    });
    const load=async()=>{
        const result=await api('get','getDenomAll?editor=true');
        if(result.editor?.branch!==initial.branch || !Array.isArray(result.data))throw Error('Changed branch');
        return result;
    };
    const first=await load();
    const {name,symbol,currency,digits,canDelete}=first.editor;
    const scale=10**digits;
    const amounts=tenderAmounts(locale,digits);
    const formatter=new Intl.NumberFormat(locale,{...(currency?{style:'currency',currency}:{}),
        minimumFractionDigits:digits,maximumFractionDigits:digits});
    const money=n=>(currency?'':symbol||'')+formatter.format(n/scale);
    const shadow=root.attachShadow({mode:'open'});
    const style=document.createElement('link');
    style.rel='stylesheet';
    style.href=new URL('./denominations.css',import.meta.url);
    const loaded=new Promise((resolve,reject)=>{style.onload=resolve;style.onerror=reject;});
    shadow.append(style);
    try{await loaded;}catch(error){shadow.append(document.createElement('slot'));throw error;}
    const node=(tag,text='',cls='')=>{
        const el=document.createElement(tag);el.textContent=text;el.className=cls;return el;
    };
    const button=(label,fn,cls='')=>{
        const b=node('button',label,cls);b.type='button';b.onclick=fn;return b;
    };
    const title=t('lang_cash_denominations','Cash denominations');
    const valueLabel=t('lang_value_title','Value');
    const cancelText=t('lang_cancel','Cancel');
    const removeText=t('lang_remove','Remove');
    const header=node('header'),main=node('main'),layout=node('div','','layout');
    const list=node('section'),rows=node('div'),aside=node('aside');
    const notice=node('div');notice.id='notice';notice.setAttribute('role','status');
    const back=node('a',t('lang_settings','Settings'));back.href='dashboard.html#/settings/general';
    header.append(node('bdi',name),node('span','','spacer'),node('small',currency||symbol),back);
    document.title=title+' · '+name;
    const add=button(t('lang_denom_add','Add denomination'),()=>edit(null,false,add),'primary');
    add.id='denomination-add';
    const bar=node('div','','bar');
    const heading=node('h1',title);heading.tabIndex=-1;
    bar.append(heading,add);
    main.append(node('nav',t('lang_settings','Settings')+' › '+t('lang_payment_2','Payment')+' › '+t('lang_cash','Cash')),bar,
        node('p',t('lang_denom_branch_help','Choose the values cashiers can count at this branch.')),notice,layout);
    const toolbar=node('div','','toolbar'),size=node('small');
    toolbar.append(node('h2',name),size);list.append(toolbar,rows);
    const top=node('div','','bar');top.append(node('h2',t('lang_denom_preview','Cashier preview')),node('kbd','F9'));
    const due=140*scale;
    const sample=node('div',t('lang_modern_cash_due','Cash due'),'preview');sample.append(node('strong',money(due)));
    const details=node('details'),counts=node('div');details.open=true;counts.id='counts';
    details.append(node('summary',t('lang_denominations','Count denominations')),counts);
    const received=node('div',t('lang_cash_received','Cash received'),'preview'),amount=node('bdi');
    received.append(amount);
    const total=node('div','','preview total'),caption=node('span'),change=node('strong');
    total.setAttribute('role','status');total.append(caption,change);
    const reset=button(t('lang_denom_reset','Reset example'),()=>{quantities.clear();renderCounts();});
    aside.append(top,node('p',t('lang_denom_example','Sample sale only. No payment is taken.')),sample,details,received,total,reset);
    layout.append(list,aside);
    const dialog=node('dialog'),form=node('form'),label=node('label',valueLabel),input=node('input');
    input.inputMode='decimal';input.autocomplete='off';input.id='denomination-value';
    const prompt=node('h2'),effect=node('p'),problem=node('p'),actions=node('div','','bar');
    prompt.id='heading';problem.id='issue';effect.id='effect';
    problem.setAttribute('role','alert');input.setAttribute('aria-describedby','issue');
    dialog.setAttribute('aria-labelledby','heading');dialog.setAttribute('aria-describedby','effect');
    const cancel=button(cancelText,()=>dialog.close()),save=node('button');save.type='submit';
    label.append(input);actions.append(cancel,save);form.append(prompt,effect,label,problem,actions);dialog.append(form);
    shadow.append(header,main,dialog);
    let records=[],busy=false;
    const quantities=new Map();
    function update(){
        const sum=[...quantities].reduce((n,[minor,count])=>n+minor*count,0);
        if(!Number.isSafeInteger(sum)){
            caption.textContent=t('lang_denom_check','Check the cash count.');
            amount.textContent=change.textContent='—';
            return;
        }
        amount.textContent=money(sum);
        caption.textContent=sum<due?t('lang_still_due','Still due'):t('lang_captain_change_to_return','Change to return');
        change.textContent=money(Math.abs(sum-due));
    }
    function renderCounts(){
        counts.replaceChildren();
        const values=new Set(cashValues(records.length?records.map(r=>r.value):
            client.currencyDenominations(symbol),amounts));
        for(const minor of quantities.keys())if(!values.has(minor))quantities.delete(minor);
        for(const minor of values){
            const field=node('label',money(minor)),box=node('input');box.inputMode='numeric';box.placeholder='0';
            box.value=quantities.get(minor)||'';
            box.oninput=()=>{
                const count=tenderAmountsForCount.parse(box.value||'0');
                if(count===null||count>99999||!Number.isSafeInteger(count*minor)){
                    box.setAttribute('aria-invalid','true');
                    amount.textContent=change.textContent='—';
                    caption.textContent=t('lang_denom_bad_count','Enter a whole count from 0 to 99,999.');
                    return;
                }
                box.removeAttribute('aria-invalid');
                quantities.set(minor,count);
                if(!counts.querySelector('[aria-invalid=true]'))update();
            };
            field.append(box);counts.append(field);
        }
        update();
    }
    const tenderAmountsForCount=tenderAmounts(locale,0);
    const empty=t('lang_denom_defaults','With no custom values, the cash counter uses currency defaults.');
    function render(data){
        records=data.map(r=>({id:r.denom_id,value:r.denom_value,minor:amounts.parse(String(r.denom_value))})).sort((a,b)=>a.minor-b.minor);
        rows.replaceChildren();size.textContent=String(records.length);
        if(!records.length)rows.append(node('p',empty,'toolbar'));
        for(const record of records){
            const row=node('div','','row'),value=money(record.minor);
            row.append(node('b',value));
            for(const removing of canDelete?[false,true]:[false]){
                const action=removing?removeText:t('lang_edit_title','Edit');
                const b=button(action,()=>edit(record,removing,b),removing?'remove':'edit');
                b.setAttribute('aria-label',action+' '+value);
                row.append(b);
            }
            rows.append(row);
        }
        renderCounts();
    }
    const tryAgain=t('lang_denom_reconcile','Check the saved list before trying again.');
    function edit(record,removing,opener){
        if(busy)return;
        const value=record?money(record.minor):'';
        prompt.textContent=(removing?removeText+' '+value:record?t('lang_edit_title','Edit')+' '+value:add.textContent)+' · '+name;
        effect.textContent=removing?(records.length===1?empty:t('lang_denom_remove_effect','This value will leave the cash counter. Past sales stay unchanged.')):t('lang_denom_branch_help','Choose the values cashiers can count at this branch.');
        input.value=record?amounts.format(record.minor/scale):'';
        input.disabled=label.hidden=removing;
        problem.textContent='';
        save.textContent=removing?removeText+' '+value:t('lang_save_title','Save');
        save.className=removing?'danger':'primary';
        dialog.oncancel=e=>{if(busy)e.preventDefault();};
        dialog.onclose=()=>{if(opener.isConnected && !add.disabled && shadow.activeElement===null)opener.focus();};
        dialog.showModal();
        if(removing)cancel.focus();else input.select();
        form.onsubmit=async event=>{
            event.preventDefault();
            if(busy||!dialog.open)return;
            const minor=amounts.parse(input.value);
            if(!removing){
                if(!minor||minor/scale>=1e11||records.some(r=>r.id!==record?.id&&r.minor===minor)){
                    problem.textContent=t('lang_denom_invalid','Enter a positive value that is not already in the list.');
                    input.select();return;
                }
                if(record?.minor===minor){dialog.close();return;}
            }
            busy=save.disabled=cancel.disabled=input.disabled=true;
            const branch='?denomination_branch='+encodeURIComponent(initial.branch);
            const index=records.indexOf(record);
            let succeeded=false;
            try{
                const current=await load();
                if(record && !current.data.some(r=>r.denom_id===record.id && amounts.parse(String(r.denom_value))===record.minor))
                    throw Error('Changed value');
                if(removing)await api('delete','deleteDenom'+branch+'&id='+encodeURIComponent(record.id));
                else await api(record?'put':'post',(record?'editDenomForm':'addDenomData')+branch,
                    {denom_value:String(minor/scale),...(record?{denom_id:record.id}:{})});
                succeeded=true;
            }catch{ /* A lost response may follow a committed save. Always reload before another change. */ }
            try{
                render((await load()).data);
                const persisted=removing?!records.some(r=>r.id===record.id):
                    records.some(r=>(!record||r.id===record.id)&&r.minor===minor);
                notice.textContent=succeeded&&persisted?(removing?removeText+' · '+value:t('lang_saved','Saved')+' · '+money(minor)):tryAgain;
                const next=removing?Math.min(index,records.length-1):records.findIndex(r=>r.minor===minor);
                dialog.close();
                (rows.querySelectorAll('.edit')[next]||add).focus();
            }catch{
                rows.replaceChildren();add.disabled=true;aside.hidden=true;dialog.close();
                const retry=button(t('lang_desktop_retry','Try again'),()=>location.reload());
                notice.replaceChildren(tryAgain,' ',retry);retry.focus();
            }finally{busy=save.disabled=cancel.disabled=false;}
        };
    }
    render(first.data);
    shadow.addEventListener('keydown',event=>{
        if(event.key==='F9'&&!dialog.open&&!aside.hidden){
            event.preventDefault();details.open=true;counts.querySelector('input')?.focus();
        }
    });
    heading.focus();
}

