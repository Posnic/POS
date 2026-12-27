export function rowTarget(current,key){
    const lines=current.parentElement;
    if(key==='Home')return lines.firstElementChild;
    if(key==='End')return lines.lastElementChild;
    const up=key==='ArrowUp' || key==='PageUp';
    const sibling=up?'previousElementSibling':'nextElementSibling';
    let row=current[sibling]||current;
    if(key==='ArrowUp' || key==='ArrowDown')return row;
    // Keep one row of context. Translated names and units can make
    // neighbouring rows different heights, even in the same list.
    const origin=current.getBoundingClientRect();
    const height=lines.clientHeight;
    while(row[sibling]){
        const box=row[sibling].getBoundingClientRect();
        if((up?origin.bottom-box.top:box.bottom-origin.top)>height)break;
        row=row[sibling];
    }
    return row;
}
