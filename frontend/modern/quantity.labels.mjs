export function wholeUnitMessage(t) {
    return t('lang_quantity_whole_unit', 'This unit needs a whole number.');
}

// Keep the number and unit together in a mixed-direction receipt or refund.
export function appendQuantity(parent,line,format) {
    if(line.quantity==null)return;
    const label=document.createElement('bdi');
    label.dir='ltr';
    label.textContent=format(line.quantity);
    if(line.unit){
        const unit=document.createElement('bdi');
        unit.textContent=line.unit;
        label.append(' ',unit);
    }
    parent.append(label);
}
