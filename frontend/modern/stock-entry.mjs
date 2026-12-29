import { isSellerBadge } from './barcode.mjs';
import { searchableChoice } from './searchable-choice.mjs';

const choice=`<label></label>
    <button type="button" aria-haspopup="listbox" aria-expanded="false"></button>
    <section hidden><input type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off">
    <div role="listbox"></div><div role="status"></div></section>`;

// A Quick Stock command creates the product. A separate scoped read adds one unit.
// An interrupted read can never post another stock command with a fresh ID.
export function mountStockEntry(root,{client,actions,on,t,amounts,currency,search,productFeedback,available,add}){
    const launch=document.createElement('button');
    launch.type='button';
    launch.id='stock-entry-launch';
    launch.textContent=t('lang_add_product','Add product');
    launch.setAttribute('aria-haspopup','dialog');
    const offer=launch.cloneNode(true);
    offer.id='stock-entry-offer';
    productFeedback.append(offer);
    const scanOffer=launch.cloneNode(true);
    scanOffer.id='stock-scan-offer';
    scanOffer.hidden=true;
    let unknown='';
    function missing(value){
        unknown=value;
        scanOffer.hidden=!unknown;
    }
    const dialog=document.createElement('dialog');
    dialog.id='stock-entry';
    dialog.setAttribute('aria-labelledby','stock-heading');
    dialog.innerHTML=`<div class="stock-scroll"><h2 id="stock-heading"></h2>
      <p id="stock-branch"></p>
      <fieldset hidden>
        <label><span></span><input id="stock-name" dir="auto" maxlength="160" autocomplete="off"></label>
        <label><span></span><input id="stock-code" dir="ltr" maxlength="80" autocomplete="off"></label>
        <div class="stock-amounts">
          <label><span></span><input id="stock-price" inputmode="decimal" autocomplete="off"></label>
          <label><span></span><input id="stock-opening" inputmode="numeric" autocomplete="off"></label>
          <label><span></span><input id="stock-cost" inputmode="decimal" autocomplete="off"></label>
        </div>
        <div class="sale-choice stock-category">${choice}</div>
        <div class="sale-choice stock-tax">${choice}</div>
        <label id="stock-inclusive" hidden><input type="checkbox"><span></span></label>
      </fieldset></div>
      <p id="stock-entry-alert" role="alert"></p>
      <footer><button type="button"></button><button type="button" class="primary" hidden></button></footer>`;
    root.append(dialog);
    actions.register(launch,dialog);
    const get=s=>dialog.querySelector(s);
    const fields=get('fieldset'),issue=get('[role=alert]'),branch=get('#stock-branch');
    const close=get('footer button'),save=get('.primary');
    const name=get('#stock-name'),code=get('#stock-code'),price=get('#stock-price'),opening=get('#stock-opening');
    const inclusive=get('#stock-inclusive input'),cost=get('#stock-cost');
    // Quick Stock accepts at most 999999999 thousandths. This form sells whole units.
    const maxOpening=999999;
    const label=t('lang_save_title','Save')+' · '+t('lang_add_to_sale','Add to sale');
    const unavailable=t('lang_unavailable','Unavailable');
    const retry=t('lang_retry','Retry');
    const pending=t('lang_not_confirmed_retry_the_same_request','Not confirmed. Retry the same request.');
    get('h2').textContent=launch.textContent;
    close.textContent=t('lang_close','Close');
    name.previousElementSibling.textContent=t('lang_product_name','Product name');
    code.previousElementSibling.textContent=t('lang_barcode_title','Barcode')+' '+t('lang_optional','(optional)');
    price.previousElementSibling.textContent=t('lang_selling_price_2','Selling price')+' · '+currency;
    cost.previousElementSibling.textContent=t('lang_unit_cost','Unit cost')+' '+t('lang_optional','(optional)');
    opening.previousElementSibling.textContent=t('lang_opening_stock','Opening stock');
    inclusive.nextElementSibling.textContent=t('lang_inclusive_title','Included in the price (inclusive)');
    const category=searchableChoice(get('.stock-category'),{id:'stock-category-choice',on,t,
        label:t('lang_category','Category'),changed:()=>{}});
    const tax=searchableChoice(get('.stock-tax'),{id:'stock-tax-choice',on,t,
        label:t('lang_module_tax','Tax'),changed:()=>{get('#stock-inclusive').hidden=!tax.value;}});
    let info,key,command,savedId,busy=false,generation=0;
    const sync=()=>{launch.disabled=offer.disabled=scanOffer.disabled=!available();};
    function clearIssue(){
        issue.textContent='';
        for(const field of fields.querySelectorAll('[aria-invalid]')){
            field.removeAttribute('aria-invalid');
            field.removeAttribute('aria-describedby');
        }
    }
    on(fields,'input',clearIssue);
    function message(text,target){
        clearIssue();
        issue.textContent=text;
        if(target){
            target.setAttribute('aria-invalid','true');
            target.setAttribute('aria-describedby',issue.id);
            target.focus();
        }
    }
    function resume(){
        fields.hidden=true;
        branch.textContent=info.branch+' · '+command.product.name;
        message(savedId?t('lang_saved_to_your_items_add_details_anytime_fr',
            'Saved to your items - add details anytime from the Items page.'):pending);
        save.textContent=savedId?t('lang_add_to_sale','Add to sale'):retry;
        save.focus();
    }
    let correctionId;
    async function open(event,correction){
        if(!available() || root.querySelector('dialog[open]'))return;
        const current=++generation;
        info=command=savedId=correctionId=undefined;
        fields.hidden=save.hidden=true;
        clearIssue();
        branch.textContent=t('lang_loading_3','Loading…');
        const scanned=unknown;
        const input=search.value.trim();
        const query=event?.currentTarget===scanOffer || !input?scanned:['empty','suggested'].includes(productFeedback.dataset.state)?input:'';
        dialog.showModal();
        get('.stock-scroll').scrollTop=0;
        try{
            const settings=await client.options();
            if(!dialog.open || generation!==current)return;
            const {scope,options}=settings;
            key=['posnic.sale-product.v1',scope.shopId,scope.branchId,scope.staffId].join('.');
            const previous=JSON.parse(localStorage.getItem(key)||'null');
            if(previous){
                if(!previous.command?.product?.name || previous.command.fromSale!==true ||
                    previous.command.scope?.branchId!==scope.branchId || previous.command.scope.staffId!==scope.staffId ||
                    previous.command.scope.shopId!==scope.shopId || !previous.command.id)throw Error();
                info=settings;
                ({command,savedId}=previous);
                save.hidden=false;
                resume();
                return;
            }
            // Fetch additional pages only on a large branch and only inside Add product.
            // A stopped or changed page must never expose a partial list for saving.
            let categoryAfter='', taxAfter='';
            while(options.truncated){
                const advances=(prev,next)=>next==='end' ||
                    (prev!=='end' && /^[0-9a-f]{24}$/.test(next) && next>prev);
                if(!advances(categoryAfter,options.categoryAfter) || !advances(taxAfter,options.taxAfter) ||
                    (options.categoryAfter==='end' && options.taxAfter==='end'))throw Error();
                ({categoryAfter,taxAfter}=options);
                const page=await client.options({categoryAfter,taxAfter});
                if(!dialog.open || generation!==current)return;
                if(['shopId','branchId','staffId'].some(field=>page.scope[field]!==scope[field]) ||
                    ['defaultTax','taxEnabled','taxInclusive'].some(field=>page[field]!==settings[field]))throw Error();
                options.categories.push(...page.options.categories);
                options.taxes.push(...page.options.taxes);
                Object.assign(options,{categoryAfter:page.options.categoryAfter,taxAfter:page.options.taxAfter,
                    truncated:page.options.truncated});
            }
            info=settings;
            branch.textContent=info.branch+' · '+t('lang_inventory_title','Inventory');
            const barcode=query===scanned || /^[0-9]+$/u.test(query);
            name.value=barcode?'':query;
            code.value=barcode?query:'';
            opening.value=price.value=cost.value='';
            const categories=[['',t('lang_none','None')],...options.categories.map(x=>[x.id,x.name])];
            const prior=correction?.command;
            const draft=prior?.product;
            if(prior){
                if(prior.currency!==currency || prior.digits!==info.digits ||
                    ['staffId','branchId','shopId'].some(k=>prior.scope[k]!==scope[k]))throw Error();
                const position=categories.findIndex(([id])=>id===draft.categoryId);
                if(position<0 || (draft.taxId && (!info.taxEnabled ||
                    options.taxes.find(tax=>tax.id===draft.taxId)?.rate!==prior.taxRate)))throw Error();
                categories.unshift(categories.splice(position,1)[0]);
                name.value=draft.name;
                code.value=draft.barcode;
                price.value=amounts.format(draft.price/(10**info.digits));
                opening.value=String(draft.opening/1000);
                cost.value=draft.cost?amounts.format(draft.cost/(10**info.digits)):'';
                correctionId=prior.id;
            }
            category.set(categories);
            const taxes=[['',t('lang_no_tax','No tax')],...options.taxes.map(x=>[x.id,x.name+' · '+x.rate+'%'])];
            const index=taxes.findIndex(([id])=>id===(draft?.taxId??info.defaultTax));
            if(index<0 || options.truncated)throw Error();
            taxes.unshift(taxes.splice(index,1)[0]);
            tax.set(taxes);
            get('.stock-tax').hidden=!info.taxEnabled;
            inclusive.checked=draft?.taxInclusive??info.taxInclusive;
            get('#stock-inclusive').hidden=!tax.value;
            save.textContent=label;
            save.hidden=fields.hidden=fields.disabled=false;
            if(draft)message(correction.message,code);
            else (name.value?price:name).focus();
        }catch{
            if(generation===current){
                info=undefined;
                branch.textContent=unavailable;
                save.hidden=false;
                save.textContent=retry;
            }
        }
    }
    on(launch,'click',open);
    on(offer,'click',open);
    on(scanOffer,'click',open);
    on(dialog,'cancel',event=>{if(busy)event.preventDefault();});
    on(close,'click',()=>{
        if(busy)return;
        // A saved item stays in inventory even if it is no longer eligible for this basket.
        if(savedId && command){
            try{
                const current=JSON.parse(localStorage.getItem(key)||'null');
                if(current?.command?.id===command.id && current.savedId===savedId)localStorage.removeItem(key);
            }catch{return message(unavailable);}
        }
        dialog.close();
    });
    on(dialog,'keydown',event=>{
        if(event.key!=='Enter' || event.isComposing)return;
        if(event.repeat){event.preventDefault();return;}
        const index=[name,code,price,opening,cost].indexOf(event.target);
        if(index<0)return;
        event.preventDefault();
        [code,price,opening,save,save][index].focus();
    });
    on(save,'click',async()=>{
        if(busy || !available())return;
        if(!info){dialog.close();return open();}
        const fresh=!command;
        if(fresh){
            const minor=amounts.parse(price.value);
            const unitCost=cost.value.trim()?amounts.parse(cost.value):0;
            const quantity=amounts.parse(opening.value);
            const units=quantity/(10**info.digits);
            if(isSellerBadge(code.value))return message(t('lang_salesperson','Salesperson')+' · '+t('lang_barcode_title','Barcode'),code);
            if(!name.value.trim())return message(t('lang_an_item_needs_a_name','An item needs a name.'),name);
            if(!minor || minor>99999999999)return message(t('lang_enter_a_valid_amount','Enter a valid amount.'),price);
            if(!Number.isSafeInteger(units) || units<1 || units>maxOpening)
                return message(t('lang_enter_opening_stock','Enter opening stock')+' (1–'+maxOpening+')',opening);
            if(unitCost===null || unitCost>99999999999)
                return message(t('lang_enter_a_valid_amount','Enter a valid amount.'),cost);
            const taxRate=info.options.taxes.find(x=>x.id===tax.value)?.rate??0;
            command={scope:info.scope,fromSale:true,id:correctionId??crypto.randomUUID(),digits:info.digits,currency,taxRate,
                product:{name:name.value.trim(),barcode:code.value.trim(),price:minor,cost:unitCost,opening:units*1000,
                    categoryId:category.value,taxId:tax.value,taxInclusive:inclusive.checked,
                    tracked:true,weighed:false,available:true}};
        }
        busy=save.disabled=close.disabled=fields.disabled=true;
        clearIssue();
        let sent=false,product;
        try{
            const prior=JSON.parse(localStorage.getItem(key)||'null');
            if((fresh && prior) || (!fresh && prior?.command?.id!==command.id))throw Error();
            localStorage.setItem(key,JSON.stringify({command,savedId}));
            if(!savedId){
                sent=true;
                savedId=await client.create(command);
                localStorage.setItem(key,JSON.stringify({command,savedId}));
            }
            product=await client.read(savedId);
            if(!available() || product.name!==command.product.name ||
                product.price!==command.product.price/(10**command.digits) ||
                (command.product.barcode && !product.barcodes?.includes(command.product.barcode)))throw Error();
            if(JSON.parse(localStorage.getItem(key)||'null')?.command?.id!==command.id)throw Error();
            localStorage.removeItem(key);
        }catch(error){
            busy=save.disabled=close.disabled=false;
            const rejected=sent && !savedId && error.response?.type==='error' &&
                [400,403,409,422].includes(error.status);
            const duplicate=rejected && error.status===409 && error.response.rejectedBarcodeRequest===command.id;
            if(rejected && (fresh || duplicate)){
                // Do not discard another tab's save or an acknowledged item.
                try{
                    const marker=JSON.parse(localStorage.getItem(key)||'null');
                    if(marker?.command?.id!==command.id || marker.savedId)return message(unavailable);
                    localStorage.removeItem(key);
                }catch{return message(unavailable);}
            }
            if(!fresh && duplicate){
                const correction={command,message:error.message};
                dialog.close();
                return open(null,correction);
            }
            if(fresh && (!sent || rejected)){
                command=undefined;
                fields.disabled=false;
                message(sent?error.message:unavailable,code.value?code:name);
            }else resume();
            return;
        }
        busy=save.disabled=close.disabled=false;
        dialog.close();
        const resolved=command.product.barcode;
        command=savedId=undefined;
        add(product,resolved);
    });
    sync();
    return {dialog,sync,scanOffer,missing};
}
