// A catalog product owns stock. A product and selling unit own one cart line.
// Leave prices and conversion snapshots in the sale service on submission.
export function lineKey(item) {
    return JSON.stringify([item.id, item.selectedUnit]);
}
export function remainingBase(item, cart) {
    let stock = item.available ?? Infinity;
    for (const line of cart.values()) {
        if (line.item.id === item.id) stock -= line.count * (line.item.factor ?? 1);
    }
    return Math.round(stock * 1e9) / 1e9;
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
        factor:choice.factor, whole:choice.whole_units === true,
        price:choice.price ?? item.price * choice.factor
    }));
}

export function mountUnits(root, {money, locale, remaining, on, signal}) {
    const dialog = document.createElement('dialog');
    dialog.id = 'unit-picker';
    dialog.setAttribute('aria-labelledby','unit-title unit-product');
    dialog.innerHTML = `<h2 id="unit-title">Choose a selling unit</h2>
        <p id="unit-product"></p><div id="unit-options"></div>
        <footer><button id="cancel-unit">Cancel</button></footer>`;
    root.append(dialog);
    const list = dialog.querySelector('#unit-options');
    const cancel = dialog.querySelector('#cancel-unit');
    const number = new Intl.NumberFormat(locale,{maximumFractionDigits:9});
    on(cancel,'click',()=>dialog.close());
    return (item,prompt = false,stock = remaining) => new Promise(resolve=>{
        let selected;
        dialog.querySelector('p').textContent = item.name;
        const balance = stock(item);
        for (const choice of unitChoices(item)) {
            const button = document.createElement('button');
            const label = document.createElement('strong');
            const price = document.createElement('span');
            const detail = document.createElement('span');
            label.textContent = choice.selectedUnit;
            price.textContent = money(choice.price);
            const parts = [];
            if (choice.selectedUnit !== item.baseUnit)
                parts.push(number.format(choice.factor) + ' × ' + item.baseUnit);
            const fractional = (item.weighed || prompt) && !choice.whole;
            const minimum = fractional ? .001 : 1;
            button.disabled = !(choice.factor > 0 && (item.weighed && fractional ? balance > 0 : choice.factor * minimum <= balance + 1e-9));
            if (button.disabled) parts.push('Not enough stock');
            else if (Number.isFinite(balance) && (!item.fields || item.fields.includes('stock')))
                parts.push(number.format(fractional ? balance / choice.factor : Math.floor((balance + 1e-10) / choice.factor)) + ' available');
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
