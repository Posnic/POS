import { searchableChoice } from './searchable-choice.mjs';

// A standalone, already received payment. Never stage a synthetic catalogue item.
export function mountQuickSale(root,{client,actions,on,t,amounts,scaleMoney,money,currency,seller,available,canAdd,addLine,recorded}){
    const launch=document.createElement('button');
    launch.type='button';
    launch.id='quick-sale-launch';
    launch.setAttribute('aria-haspopup','dialog');
    launch.textContent=t('lang_quick_sale','Quick sale');
    const dialog=document.createElement('dialog');
    dialog.id='quick-sale';
    dialog.setAttribute('aria-labelledby','quick-title');
    dialog.innerHTML=`
        <h2 id="quick-title"></h2>
        <div id="quick-context"></div>
        <fieldset hidden>
          <label for="quick-amount"></label>
          <input id="quick-amount" inputmode="decimal" autocomplete="off" dir="auto">
          <label for="quick-name"></label>
          <input id="quick-name" maxlength="100" autocomplete="off" dir="auto">
          <div class="sale-choice">
            <label></label>
            <button type="button" aria-haspopup="listbox" aria-expanded="false"></button>
            <section hidden>
              <input type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off">
              <div role="listbox"></div><div role="status"></div>
            </section>
          </div>
          <div id="quick-help"></div>
        </fieldset>
        <p role="alert"></p>
        <footer><button type="button"></button><button type="button" class="primary" hidden></button></footer>`;
    root.append(dialog);
    const add=launch.cloneNode(false);
    add.id='quick-item-launch';
    const addLabel=t('lang_add_to_sale','Add to sale');
    add.textContent=addLabel+' · '+t('lang_custom_amount','Custom amount');
    actions.register(add,dialog);
    actions.register(launch,dialog);
    const get=s=>dialog.querySelector(s);
    const context=get('#quick-context'), fields=get('fieldset'), amount=get('#quick-amount'), name=get('#quick-name');
    const issue=get('[role=alert]'), close=get('footer button'), confirm=get('.primary');
    const label=t('lang_record_sale','Record sale');
    get('h2').textContent=launch.textContent;
    get('[for=quick-amount]').textContent=t('lang_amount','Amount')+' · '+currency;
    get('[for=quick-name]').textContent=t('lang_item_name','Item name')+' '+t('lang_optional','(optional)');
    const paymentHelp=t('lang_captain_confirm_received','Confirm only after receiving the money. This does not charge a card or bank account.');
    const picker=searchableChoice(get('.sale-choice'),{id:'quick-method',on,t,
        label:t('lang_payment_method','Payment method'),changed:refresh});
    let generation=0, config, saving=false, unresolved=false, adding=false;
    const eligible=()=>adding ? canAdd() : available();
    const sync=()=>{
        add.disabled=!canAdd();
        launch.disabled=!available();
        launch.title=launch.disabled?t('lang_ask_finish_cart','Finish or hold the current sale before starting this basket.'):'';
    };
    on(root.querySelector('#product-query'),'input',sync);
    on(root,'focusin',event=>{if(event.target.matches('summary'))sync();});
    on(root,'click',event=>{if(event.target.closest('summary'))sync();});
    const failure=t('lang_something_went_wrong_please_try_again','Something went wrong. Please try again.');
    function total(){
        const minor=amounts.parse(amount.value);
        return minor>0 && minor<=1000000*scaleMoney ? minor/scaleMoney : 0;
    }
    function refresh(){
        issue.textContent='';
        confirm.textContent=[adding?addLabel:label,total() && money(total())].filter(Boolean).join(' · ');
        confirm.disabled=!total() || (!adding && !picker.value);
        if(amount.value && !total())issue.textContent=t('lang_enter_a_valid_amount','Enter a valid amount.');
    }
    on(launch,'click',()=>open(false));
    on(add,'click',()=>open(true));
    async function open(line){
        if(dialog.open || root.querySelector('dialog[open]'))return;
        adding=line;
        if(!eligible() || (!adding && seller && !seller.valid()))return;
        get('h2').textContent=adding ? add.textContent : launch.textContent;
        get('.sale-choice').hidden=adding;
        const current=++generation;
        config=undefined;
        amount.value=name.value=issue.textContent='';
        fields.hidden=confirm.hidden=true;
        close.textContent=t('lang_close','Close');
        context.textContent=t('lang_loading','Loading…').replace('&hellip;','…');
        dialog.showModal();
        try{
            const data=await client.load(adding);
            if(!dialog.open || generation!==current)return;
            if(!eligible())throw Error();
            const choices=data.methods.map(method=>[method,method==='Cash'?t('lang_cash','Cash'):method]);
            const index=data.methods.indexOf(data.method);
            choices.unshift(index<0?['',t('lang_select_payment_methods','Select payment methods')]:choices.splice(index,1)[0]);
            picker.set(choices);
            name.placeholder=data.name || t('lang_custom_amount','Custom amount');
            const hint=get('#quick-help');
            hint.textContent=adding ? (data.saveNamed
                ? t('lang_sales_save_quick_items','Save named quick items to Items after payment') : '') : paymentHelp;
            hint.hidden=!hint.textContent;
            context.textContent=[data.branchName,!adding && t('lang_walk_in_customer','Walk-in customer'),
                data.tax.value && [data.tax.name,data.tax.value+'%',t('lang_inclusive','Inclusive')].join(' ')].filter(Boolean).join(' · ');
            config=data;
            fields.hidden=confirm.hidden=fields.disabled=false;
            refresh();
            amount.focus();
        }catch{
            if(generation===current)context.textContent=failure;
        }
    }
    on(amount,'input',refresh);
    on(dialog,'keydown',event=>{
        if(event.key!=='Enter' || event.isComposing)return;
        if(event.repeat){event.preventDefault();return;}
        if(event.target===amount || event.target===name){
            event.preventDefault();
            if(!total())amount.focus();
            else if(!adding && !picker.value)picker.focus();
            else confirm.focus();
        }
    });
    on(dialog,'cancel',event=>{if(saving || unresolved)event.preventDefault();});
    on(close,'click',()=>{
        if(unresolved)location.reload();
        else if(!saving)dialog.close();
    });
    on(confirm,'click',async()=>{
        if(!config || saving || unresolved || !eligible() || !total() || (!adding && !picker.value))return;
        const value=total(),method=picker.value;
        saving=fields.disabled=close.disabled=confirm.disabled=true;
        if(adding){
            let item;
            try{
                item=await client.line({config,total:value,name:name.value.trim() || name.placeholder,
                    named:!!name.value.trim()});
                if(!canAdd())throw Error();
            }catch{
                saving=fields.disabled=close.disabled=confirm.disabled=false;
                issue.textContent=failure;
                return;
            }
            saving=close.disabled=false;
            config=undefined;
            dialog.close();
            addLine(item);
            return;
        }
        let saved, refused=false;
        try{
            saved=await client.record({config,total:value,method,sellerCode:seller?.value(),
                name:name.value.trim() || name.placeholder});
        }catch(error){
            refused=!error.uncertain;
        }
        saving=close.disabled=false;
        if(!saved?.sale_number){
            unresolved=!refused;
            config=undefined;
            confirm.hidden=true;
            issue.textContent=unresolved ? t('lang_business_status_unconfirmed','Check this sale before continuing.') : t('lang_changes_not_saved','Changes were not saved.');
            if(unresolved)close.textContent=t('lang_reload','Reload');
            close.focus();
            return;
        }
        config=undefined;
        dialog.close();
        recorded(saved,value,method);
    });
    sync();
    return {dialog,sync};
}
