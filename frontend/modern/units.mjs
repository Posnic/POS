// A catalog product owns stock. A product and selling unit own one cart line.
// Leave prices and conversion snapshots in the sale service on submission.
export function lineKey(item) {
    return JSON.stringify([item.id, item.selectedUnit]);
}
// Compare full nine-place stock steps. A whole extra step is a shortage.
const stockSteps=value=>Math.round(value*1e9);
export function fitsStock(quantity,factor,balance) {
    const steps=stockSteps(quantity*factor);
    return steps>0 && steps<=stockSteps(balance);
}
export function remainingBase(item, cart) {
    let stock = item.available ?? Infinity;
    for (const line of cart.values()) {
        if (line.item.id === item.id) stock -= stockSteps(line.count * (line.item.factor ?? 1))/1e9;
    }
    return stockSteps(stock) / 1e9;
}
// Focus the smallest single reduction that covers the shortage. If no one
// step suffices, start with the largest step and re-evaluate after each edit.
// The cashier chooses whether to change anything.
export function stockAdjustment(cart,id,available) {
    const lines=[...cart.values()].filter(line=>line.item.id===id);
    if(!lines.length)return;
    // Use the refusal snapshot for this basket only. Do not change the catalog.
    const item=available===undefined?lines[0].item:{...lines[0].item,available};
    const missing=-remainingBase(item,cart);
    if(!(missing>0))return;
    let chosen,step;
    for(const line of lines){
        const amount=stockSteps((line.item.factor??1)*(line.item.weighed?line.count:Math.min(1,line.count)))/1e9;
        if(!chosen || (step<missing ? amount>step : amount>=missing && amount<step)){
            chosen=line;
            step=amount;
        }
    }
    return {line:chosen,required:Math.round((item.available+missing)*1e9)/1e9};
}

export function showStock(item) {
    return !item.fields || item.fields.includes('stock');
}

export function canSell(item, available, prompt = false) {
    if (item.weighed) return available > 0;
    if (prompt && available >= .001) return true;
    return available >= 1 || !!item.units?.some(unit => unit.factor > 0 && unit.factor <= available);
}
export function unitChoices(item) {
    return [{unit:item.baseUnit, factor:1, price:item.price}, ...item.units].map(choice => ({
        ...item,
        get available() { return item.available; },
        selectedUnit:choice.unit,
        factor:choice.factor, whole:item.pickPack === true || choice.whole_units === true,
        price:choice.price ?? item.price * choice.factor
    }));
}

export function mountUnits(root, {t, money, locale, remaining, on, signal}) {
    const dialog = document.createElement('dialog');
    dialog.id = 'unit-picker';
    dialog.setAttribute('aria-labelledby','unit-title unit-product');
    dialog.innerHTML = `<h2 id="unit-title"></h2>
        <p id="unit-product"></p><div id="unit-options"></div>
        <footer><button id="cancel-unit"></button></footer>`;
    root.append(dialog);
    const list = dialog.querySelector('#unit-options');
    const cancel = dialog.querySelector('#cancel-unit');
    const number = new Intl.NumberFormat(locale,{maximumFractionDigits:9});
    dialog.querySelector('h2').textContent=t('lang_unit_title','Unit');
    cancel.textContent=t('lang_cancel','Cancel');
    on(cancel,'click',()=>dialog.close());
    on(list,'keydown',event=>{
        if(event.isComposing || event.altKey || event.ctrlKey || event.metaKey)return;
        if(event.key==='Enter' && event.repeat){event.preventDefault();return;}
        if(!['ArrowUp','ArrowDown','Home','End'].includes(event.key))return;
        const choices=[...list.querySelectorAll('button:enabled')];
        const index=choices.indexOf(event.target);
        if(index<0)return;
        event.preventDefault();
        const next=event.key==='Home'?0:event.key==='End'?choices.length-1:index+(event.key==='ArrowDown'?1:-1);
        choices[next]?.focus();
    });
    return (item,prompt = false,stock = remaining) => new Promise(resolve=>{
        let selected;
        dialog.querySelector('p').textContent = item.name;
        const balance = stock(item);
        for (const choice of unitChoices(item)) {
            const button = document.createElement('button');
            const label = document.createElement('strong');
            const price = document.createElement('span');
            const detail = document.createElement('span');
            label.dir='auto';
            label.textContent = choice.selectedUnit;
            price.textContent = money(choice.price);
            const parts = [];
            if (choice.selectedUnit !== item.baseUnit)
                parts.push(number.format(choice.factor) + ' × ' + item.baseUnit);
            const fractional = (item.weighed || prompt) && !choice.whole;
            const minimum = fractional ? .001 : 1;
            const needed = item.weighed && fractional ? 1 : Math.max(1,stockSteps(choice.factor*minimum));
            button.disabled = !(choice.factor > 0 && stockSteps(balance)>=needed);
            if (button.disabled) parts.push(t('lang_about_unavailable','Unavailable'));
            else if (Number.isFinite(balance) && showStock(item))
                parts.push(t('lang_available','Available')+' '+number.format(fractional ? balance / choice.factor : Math.floor((balance + 1e-10) / choice.factor)));
            button.append(label,price);
            if (parts.length) {
                detail.textContent = parts.join(' · ');
                button.append(detail);
            }
            button.onclick = () => {
                if (!dialog.open || button.disabled) return;
                selected = choice;
                dialog.close();
            };
            list.append(button);
        }
        dialog.addEventListener('close',()=>{
            list.replaceChildren();
            resolve(selected);
        },{once:true,signal});
        dialog.showModal();
        (list.querySelector('button:enabled') || cancel).focus();
    });
}
