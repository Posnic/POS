// A bounded scrolling region above the live checkout summary. The caller
// supplies elements from the active host. This component neither reads sale
// data nor moves focus, and only scrolls its own viewport.
export function mountBasket({viewport, header, rows, summary, changes, highlighted}) {
    let frame=0, pending=null;
    const previous=viewport.scrollTop, previousX=viewport.scrollLeft;
    function measure(){
        frame=0;
        if(!viewport.clientWidth || !summary.clientHeight) return;
        const area=viewport.getBoundingClientRect();
        const footer=summary.getBoundingClientRect();
        // Subtract the document offset so scrolling cannot grow this panel.
        // Keep a usable row even if an unusually tall form needs page scroll.
        const available=Math.floor(window.innerHeight-window.scrollY-footer.bottom+area.height-10);
        viewport.style.setProperty('--ws-list-limit',Math.max(140,available)+'px');
        if(!pending || !rows.contains(pending)) return;
        const row=pending.getBoundingClientRect();
        const box=viewport.getBoundingClientRect();
        const start=box.top+header.getBoundingClientRect().height+1;
        if(row.top<start || row.height>box.bottom-start) viewport.scrollTop+=row.top-start;
        else if(row.bottom>box.bottom-1) viewport.scrollTop+=row.bottom-box.bottom+1;
        pending=null;
    }
    function request(){
        if(!frame)frame=requestAnimationFrame(measure);
    }
    function focus(event){
        const row=event.target.closest('tr');
        if(row && rows.contains(row)){pending=row;request();}
    }
    const observer=new ResizeObserver(request);
    for(const item of [summary,header,viewport,...changes]) if(item)observer.observe(item);
    const updated=new MutationObserver(records=>{
        for(const record of records){
            if(record.type==='attributes' && record.target.parentElement===rows && highlighted(record.target))
                pending=record.target;
        }
        request();
    });
    updated.observe(rows,{subtree:true,attributes:true,attributeFilter:['class'],childList:true});
    rows.addEventListener('focusin',focus);
    window.addEventListener('resize',request);
    request();
    return ()=>{
        observer.disconnect();
        updated.disconnect();
        rows.removeEventListener('focusin',focus);
        window.removeEventListener('resize',request);
        cancelAnimationFrame(frame);
        viewport.style.removeProperty('--ws-list-limit');
        viewport.scrollTop=previous;
        viewport.scrollLeft=previousX;
    };
}