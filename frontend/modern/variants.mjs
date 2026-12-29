import {canSell,showStock} from './units.mjs';

// The shelf endpoint pages by family. Search and barcode matches remain
// individual products so a specific SKU never asks for a second selection.
export function families(items) {
    const groups = new Map();
    for (const item of items) {
        const key = item.family ? 'family:'+item.family : 'item:'+item.id;
        if (!groups.has(key)) groups.set(key,[]);
        groups.get(key).push(item);
    }
    return [...groups.values()];
}
export function matrix(items) {
    const axis = items[0]?.axis || '';
    const axes = axis.split(' / ').map(s=>s.trim());
    if (axes.length!==2 || !axes.every(Boolean)) return null;
    const groups=new Map(), seen=new Set();
    for (const item of items) {
        const pair=(item.variant || '').split(' / ').map(s=>s.trim());
        if (item.axis!==axis || pair.length!==2 || !pair.every(Boolean)) return null;
        if (!groups.has(pair[0])) groups.set(pair[0],[]);
        const rows=groups.get(pair[0]);
        const key=JSON.stringify(pair);
        if (seen.has(key)) return null;
        seen.add(key);
        rows.push({label:pair[1],item});
    }
    return groups.size>1 ? {axes,groups} : null;
}

export function mountVariants(root,{askQuantity,t,number,money,remaining,countFor,on,signal,choose}) {
    const panel=document.createElement('dialog');
    panel.id='variants';
    panel.setAttribute('aria-labelledby','family-name');
    panel.innerHTML=`<div class="family-head"><h2 id="family-name"></h2><button id="close-family"></button></div>
        <div class="variant-axis" role="group" aria-labelledby="axis-title"></div>
        <div class="variant-choices" role="group" aria-labelledby="option-title"></div>`;
    panel.querySelector('#close-family').textContent=t('lang_close','Close');
    root.append(panel);
    const title=panel.querySelector('h2'), axes=panel.querySelector('.variant-axis');
    const choices=panel.querySelector('.variant-choices'), grid=root.querySelector('.shelf');
    let owner,opening,closing,pinned=false;
    function clear() {clearTimeout(opening);clearTimeout(closing);}
    function close(restore=false) {
        clear();
        const tile=owner;
        owner=null;
        pinned=false;
        if (tile) tile.setAttribute('aria-expanded','false');
        if (panel.open) panel.close();
        if (restore && tile?.isConnected) tile.focus({preventScroll:true});
    }
    function leave() {
        clear();
        if (!pinned) closing=setTimeout(()=>close(),220);
    }
    function place() {
        if (!owner) return;
        const r=owner.getBoundingClientRect();
        const w=panel.offsetWidth,h=panel.offsetHeight;
        const right=innerWidth-r.right, left=r.left;
        const after=right>=w+16 || left<w+16;
        const x=after ? r.right+8 : left-w-8;
        const y=right<w+16 && left<w+16 && innerHeight-r.bottom>=h+16 ? r.bottom+8 : r.top;
        panel.style.left=Math.max(8,Math.min(x,innerWidth-w-8))+'px';
        panel.style.top=Math.max(8,Math.min(y,innerHeight-h-8))+'px';
    }
    function heading(id,label) {
        const h=document.createElement('h3');
        h.id=id;
        h.textContent=label;
        return h;
    }
    function open(tile,items,name,explicit) {
        clear();
        if (!tile.isConnected || root.querySelector('dialog[open]:not(#variants)') ||
            root.hasAttribute('data-scanning') || !tile.offsetWidth) return;
        if (owner===tile && (!explicit || pinned)) return;
        close();
        owner=tile;
        pinned=explicit;
        tile.setAttribute('aria-expanded','true');
        title.textContent=name;
        const shape=matrix(items);
        axes.replaceChildren();
        axes.hidden=!shape;
        function show(rows,group) {
            choices.replaceChildren(heading('option-title',shape ? shape.axes[1]+' · '+group : t('lang_choose_a_variant','Choose a Variant')));
            for (const {item,label} of rows) {
                const b=document.createElement('button');
                const value=document.createElement('b'),price=document.createElement('span'),detail=document.createElement('span');
                value.dir='auto';
                value.textContent=label;
                const base=item.pickPack && item.units?.length && item.baseUnit;
                price.textContent=money(item.price);
                if (base) {
                    price.dir='ltr';
                    const unit=document.createElement('bdi');
                    unit.textContent=base;
                    price.append(' / ',unit);
                }
                const stock=remaining(item);
                b.disabled=!canSell(item,stock,askQuantity,countFor);
                if (item.sku) {
                    const code=document.createElement('bdi');
                    code.textContent=item.sku;
                    detail.append(t('lang_sku','SKU')+' ',code);
                }
                const availability=b.disabled ? t('lang_about_unavailable','Unavailable') :
                    Number.isFinite(stock) && showStock(item)
                        ? t('lang_available','Available')+' '+number(stock)+(base?' '+base:'') : '';
                if (availability) detail.append((item.sku?' · ':'')+availability);
                b.append(value,price);
                if (detail.textContent) b.append(detail);
                b.onclick=event=>{
                    if (owner!==tile || b.disabled || !panel.open || !b.isConnected) return;
                    // Ignore any synthetic click from the tap that opened the panel.
                    if (event.detail && event.sourceCapabilities?.firesTouchEvents && !b.dataset.pressed) return;
                    close(true);
                    choose(item);
                };
                b.onpointerdown=()=>{b.dataset.pressed='true';};
                choices.append(b);
            }
            choices.scrollTop=0;
            if (panel.open) place();
        }
        if (shape) {
            axes.append(heading('axis-title',shape.axes[0]));
            for (const [group,rows] of shape.groups) {
                const b=document.createElement('button');
                b.dir='auto';
                b.textContent=group;
                const select=()=>{
                    for (const option of axes.querySelectorAll('button'))
                        option.setAttribute('aria-pressed',String(option===b));
                    show(rows,group);
                };
                b.onclick=event=>{
                    select();
                    // Keyboard activation skips the remaining colours, even in large families.
                    if (!event.detail) choices.querySelector('button:enabled')?.focus();
                };
                b.onpointerenter=e=>{ if (!pinned && e.pointerType==='mouse') select(); };
                axes.append(b);
                if (axes.childElementCount===2) select();
                else b.setAttribute('aria-pressed','false');
            }
        } else show(items.map(item=>({item,label:item.variant || item.name})));
        axes.scrollTop=0;
        panel.scrollTop=0;
        if (explicit) {
            panel.showModal();
            (axes.querySelector('button') || choices.querySelector('button:enabled') || panel.querySelector('button')).focus();
        } else {
            // A non-modal hover must leave the cashier's search caret untouched.
            panel.setAttribute('open','');
        }
        place();
    }
    on(panel.querySelector('#close-family'),'click',()=>close(true));
    on(panel,'cancel',event=>{event.preventDefault();close(true);});
    on(panel,'pointerenter',clear);
    on(panel,'pointerleave',leave);
    on(panel,'focusin',()=>{pinned=true;clear();});
    on(panel,'focusout',e=>{if (owner && !panel.matches(':modal') && !panel.contains(e.relatedTarget)) close();});
    on(document,'pointerdown',e=>{
        if (owner && !panel.contains(e.target) && !owner.contains(e.target)) close();
    });
    on(root,'keydown',e=>{
        if (!owner || panel.matches(':modal') || e.key==='F1') return;
        if (e.key==='Escape') { e.preventDefault(); close(panel.contains(e.target)); }
        else if (!panel.contains(e.target)) close();
    });
    on(grid,'scroll',()=>{if (!pinned) close();});
    on(window,'resize',place);
    signal.addEventListener('abort',()=>close(),{once:true});
    return {close,bind(tile,items,name) {
        tile.dataset.family=items[0].family;
        tile.setAttribute('aria-haspopup','dialog');
        tile.setAttribute('aria-expanded','false');
        tile.setAttribute('aria-controls',panel.id);
        tile.onpointerenter=event=>{
            if (event.pointerType!=='mouse' || pinned && owner) return;
            clear();
            opening=setTimeout(()=>open(tile,items,name,false),110);
        };
        tile.onpointerleave=leave;
        tile.onclick=()=>open(tile,items,name,true);
    }};
}
