// Receipt frames stay opaque and scriptless. For whole-page fitting, measure
// only the rendered geometry in an inert, size-contained shadow tree. Never
// mount the receipt HTML, its stylesheet or its attributes in the app.
const tags=new Set('article section div span p strong b em small h1 h2 h3 br hr dl dt dd table colgroup col thead tbody tfoot tr th td img'.split(' '));
const properties=new Set(['width','height','max-width','max-height','min-width','font-size','font-weight','font-family',
    'text-align','display','margin','margin-top','margin-bottom','margin-left','margin-right','padding-top','line-height',
    'border-top','border-top-width','border-top-style','white-space','overflow-wrap','flex-direction','flex-shrink',
    'align-items','justify-content','gap','column-gap','vertical-align']);
function geometry(node){
    if(node.nodeType===3)return document.createTextNode(node.data);
    if(!tags.has(node.localName))return null;
    const element=document.createElement(node.localName);
    element.className=node.getAttribute('class')||'';
    // Read the named shorthands: Chromium enumerates white-space as its
    // constituent properties, which would collapse multi-line footers.
    for(const name of properties){
        const value=node.style.getPropertyValue(name);
        if(value && /^[a-z0-9#.,% -]+$/i.test(value))element.style.setProperty(name,value);
    }
    if(node.localName==='img'){
        const src=node.getAttribute('src')||'';
        if(/^data:image\/(png|jpeg|webp);base64,/i.test(src))element.src=src;
        else if(src){
            try{
                const url=new URL(src,document.baseURI);
                if(url.origin===location.origin && ['http:','https:'].includes(url.protocol))element.src=url.href;
            }catch{ /* Missing image has no intrinsic size. */ }
        }
        element.alt=node.getAttribute('alt')||'';
    }
    if(node.localName==='td'||node.localName==='th')element.colSpan=node.colSpan;
    for(const child of node.childNodes){
        const part=geometry(child);
        if(part)element.append(part);
    }
    return element;
}

export function zoomOptions(select,t,whole=false){
    select.setAttribute('aria-label',t('lang_rd_preview_zoom','Preview zoom'));
    select.add(new Option(t('lang_rd_fit_width','Fit width'),'fit'));
    if(whole)select.add(new Option(t('lang_rd_fit_whole_receipt','Fit whole receipt'),'page'));
    select.add(new Option(t('lang_actual_size_100','Actual size · 100%'),'1'));
    for(const factor of [1.25,1.5,2])select.add(new Option(factor*100+'%',String(factor)));
}

export function mountView(dialog,{on,t,receiptFrame,sample}){
    const page=dialog.querySelector('.re-page'),zoom=dialog.querySelector('#re-zoom'),expand=dialog.querySelector('#re-expand');
    const host=document.createElement('div');
    host.className='re-measure';
    host.inert=true;
    host.setAttribute('aria-hidden','true');
    const shadow=host.attachShadow({mode:'closed'});
    const style=document.createElement('style'),sheet=document.createElement('div');
    sheet.dir='auto';
    shadow.append(style,sheet);
    zoomOptions(zoom,t,true);
    let current;
    function fit(){
        const frame=page.firstElementChild;
        if(!frame || !current || !page.clientWidth || !page.clientHeight)return;
        const width=Math.ceil(current.format.width*96/25.4);
        const available=Math.max(1,page.clientWidth-2);
        frame.style.width=width+'px';
        if(zoom.value==='page'){
            const height=Math.ceil(Math.max(sheet.scrollHeight,(current.format.height||0)*96/25.4))+4;
            const scale=Math.min(1,available/width,Math.max(1,page.clientHeight-2)/height);
            frame.style.zoom='1';
            frame.style.height=height+'px';
            frame.style.transform='translateX(-50%) scale('+scale+')';
        }else{
            const scale=zoom.value==='fit'?Math.min(1,available/width):Number(zoom.value);
            frame.style.transform='';
            frame.style.zoom=String(scale);
            frame.style.height=Math.max(1,Math.floor((page.clientHeight-2)/scale))+'px';
        }
    }
    const observer=new ResizeObserver(fit);
    function measure(){
        const whole=zoom.value==='page';
        page.classList.toggle('re-whole',whole);
        observer.unobserve(sheet);
        sheet.replaceChildren();
        if(!whole){host.remove();return;}
        const {html,format,css}=current;
        const template=document.createElement('template');
        template.innerHTML=html;
        const article=template.content.querySelector('article.rd-document');
        style.textContent=css();
        sheet.style.cssText='all:initial;display:flow-root;box-sizing:border-box;width:'+Math.ceil(format.width*96/25.4)+'px;padding:'+(format.height?'12mm':'0');
        sheet.append(geometry(article));
        page.parentElement.append(host);
        observer.observe(sheet);
    }
    function fullscreen(value){
        dialog.classList.toggle('re-expanded',value);
        expand.setAttribute('aria-expanded',String(value));
        expand.textContent=value?t('lang_rd_exit_full_screen','Exit full screen'):t('lang_rd_full_screen','Full screen');
    }
    fullscreen(false);
    on(expand,'click',()=>{fullscreen(!dialog.classList.contains('re-expanded'));expand.focus();});
    on(zoom,'change',()=>{
        if(!current)return;
        page.scrollLeft=page.scrollTop=0;
        measure();
        fit();
    });
    return {
        show(html,format,css){
            current={html,format,css};
            page.replaceChildren(receiptFrame(html,format,sample));
            measure();
            observer.observe(page);
            fit();
        },
        exit(){
            if(!dialog.classList.contains('re-expanded'))return false;
            fullscreen(false);
            expand.focus();
            return true;
        },
        clear(){
            observer.disconnect();
            current=null;
            zoom.value='fit';
            fullscreen(false);
            page.classList.remove('re-whole');
            page.replaceChildren();
            sheet.replaceChildren();
            host.remove();
        }
    };
}
