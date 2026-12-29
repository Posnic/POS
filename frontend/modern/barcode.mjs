import { canSell } from './units.mjs';
// Submit one explicit lookup at a time. A second scan can arrive before
// the first response. Keep its code and give each shared barcode a decision.
// The badge namespace is reserved even on a till without Sales Team.
// Never send badge identifiers to product search or show them in errors.
export const isSellerBadge = value => /^PNSELL1-/i.test(value.trim());

// Search and shared labels must describe the same product. Explicit empty
// preferences are meaningful. Unconfigured unique name hits stay compact.
export function productDetails(item,t,number,duplicate=false){
    const fields=Array.isArray(item.fields)?item.fields:null;
    const parts=[];
    if((fields?fields.includes('sku'):duplicate) && item.sku)
        parts.push(t('lang_sku_title','SKU')+' '+item.sku);
    if(!fields)return parts;
    if(fields.includes('barcode') && item.barcode)parts.push(t('lang_barcode_title','Barcode')+' '+item.barcode);
    if(fields.includes('category') && item.category)parts.push(t('lang_category','Category')+' '+item.category);
    if(fields.includes('supplier') && item.supplier)parts.push(t('lang_supplier','Supplier')+' '+item.supplier);
    if(fields.includes('location') && item.locations?.length)parts.push(t('lang_stock_locations','Stock locations')+' '+item.locations.join(' · '));
    if(fields.includes('stock') && Number.isFinite(item.stockSnapshot))parts.push(t('lang_stock','Stock')+' '+number(item.stockSnapshot));
    return parts;
}

export function mountBarcode(root, { stockForm, seller, number=String, t = (_, english) => english, lookup, saving = () => false, search, shelf, add, remaining, countFor, money, on, busy, signal, ready }) {
    const find = selector => root.querySelector(selector);
    const mode = find('#barcode-mode'), notice = find('#scan-notice');
    const dialog = find('#barcode-picker'), list = find('#barcode-options');
    const queue = [];
    // Keep missed items visible when a later scan succeeds. A successful
    // retry of the same label resolves it without interrupting scanning.
    const missed=new Map();
    const missingProducts=new Set();
    const warning=document.createElement('p');
    warning.className='missed-scans';
    warning.hidden=true;
    const summary=document.createElement('span');
    summary.setAttribute('role','alert');
    const dismiss=document.createElement('button');
    dismiss.type='button';
    dismiss.textContent=t('lang_setup_dismiss','Dismiss')+' · Esc';
    warning.append(summary,dismiss);
    if(stockForm)warning.insertBefore(stockForm.scanOffer,dismiss);
    notice.after(warning);
    function showMissed(){
        warning.hidden=!missed.size;
        if(stockForm){
            const [only]=missed.keys();
            stockForm.missing(missed.size===1 && missingProducts.has(only)?only:'');
        }
        summary.replaceChildren();
        for(const [code,message] of missed){
            const label=document.createElement('bdi');
            label.textContent=code;
            if(summary.childNodes.length)summary.append(' / ');
            summary.append(label,' · ',message);
        }
    }
    function reset(){
        if(!missed.size)return;
        draining=false;
        missed.clear();
        missingProducts.clear();
        showMissed();
    }
    // A keyboard wedge can start while the cash controls are disabled and
    // finish in the next sale. Never look up the tail as a separate code.
    // Keep no input data, since this could also be a seller credential.
    let draining=false, interrupted=false;
    root.ownerDocument.addEventListener('keydown',event=>{
        if(event.ctrlKey || event.metaKey || event.altKey || event.isComposing)return;
        const printable=event.key.length===1;
        const end=event.key==='Enter' || event.key==='Tab';
        if(!draining && !(printable && saving()))return;
        if(!printable && !end)return;
        event.preventDefault();
        event.stopImmediatePropagation();
        draining=!end;
        if(printable && saving())interrupted=true;
    },{capture:true,signal});
    function paymentSettled(){
        if(!interrupted)return;
        interrupted=false;
        missed.set(t('lang_barcode_title','Barcode'),t('lang_could_not_run_the_scan_try_again','Could not run the scan - try again.'));
        showMissed();
    }
    on(dismiss,'click',()=>{reset();search.focus();});
    on(search,'keydown',event=>{
        if(event.key!=='Escape' || !missed.size || running || search.value || event.defaultPrevented ||
            event.isComposing || event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)return;
        event.preventDefault();
        reset();
    });
    let running = false;
    const exact = () => mode.getAttribute('aria-pressed') === 'true';
    // A scanner may finish a second label while the first still needs a
    // decision. Never use its terminator to activate the focused button.
    const waiting=dialog.querySelector('output');
    let incoming='';
    function showQueue(){
        waiting.hidden=!queue.length && !incoming;
        waiting.textContent=incoming?t('lang_barcode_title','Barcode')+' …':
            queue.length?t('lang_waiting','Waiting')+' · '+queue.length:'';
    }
    on(dialog,'keydown',event=>{
        if(!dialog.open || event.defaultPrevented || event.ctrlKey || event.metaKey ||
            event.altKey || event.isComposing)return;
        const key=event.key;
        if(key==='Enter' && event.repeat){
            event.preventDefault();
            return;
        }
        if(key.length===1 && (incoming || key!==' ')){
            // Show only the count. The next scan could be a seller badge.
            incoming+=key;
        }else if(incoming && (key==='Enter' || key==='Tab')){
            const value=incoming;
            incoming='';
            submit(value);
        }else if(incoming && key==='Backspace')incoming=incoming.slice(0,-1);
        else if(incoming && key==='Escape')incoming='';
        else return;
        event.preventDefault();
        event.stopPropagation();
        showQueue();
    });
    // Keep Cancel focused until the cashier explicitly chooses a match.
    on(dialog,'keydown',event=>{
        if(event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey ||
            event.shiftKey || event.isComposing || !['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
        const options=Array.from(list.querySelectorAll('button:enabled'));
        if(!options.length)return;
        event.preventDefault();
        const i=options.indexOf(event.target),last=options.length-1;
        const next=event.key==='Home'?0:event.key==='End'?last:
            event.key==='ArrowDown'?Math.min(last,i+1):i<0?last:Math.max(0,i-1);
        options[next].focus();
    });
    function choose(matches, code) {
        incoming=search.value;
        search.value='';
        showQueue();
        find('#scanned-code').textContent = code;
        list.replaceChildren();
        return new Promise(resolve => {
            let selected;
            for (const item of matches) {
                const option = document.createElement('button');
                const name = document.createElement('strong');
                const detail = document.createElement('span');
                name.dir = 'auto';
                name.textContent = item.name;
                const available = remaining(item);
                const show = field => !item.fields || item.fields.includes(field);
                const parts = [];
                if (show('price')) parts.push(money(item.price));
                parts.push(...productDetails(item,t,number,true));
                if (!canSell(item, available,false,countFor)) {
                    option.disabled = true;
                    parts.push(t('lang_unavailable','Unavailable'));
                } else if (show('stock') && !Number.isFinite(item.stockSnapshot) && Number.isFinite(available)) parts.push(available + ' ' + t('lang_available','available'));
                for(const part of parts){
                    if(detail.childNodes.length)detail.append(' · ');
                    const value=document.createElement('bdi');
                    value.textContent=part;
                    detail.append(value);
                }
                option.append(name, detail);
                option.onclick = () => {
                    if (!dialog.open || option.disabled) return;
                    selected = item;
                    closePicker();
                };
                list.append(option);
            }
            dialog.addEventListener('close', () => {
                list.replaceChildren();
                // Re-establish a caret after the dialog restores focus. Never
                // select over a partial scan already arriving in search.
                search.focus();
                search.setSelectionRange(search.value.length, search.value.length);
                resolve(selected);
            }, {once:true, signal});
            dialog.showModal();
        });
    }
    async function drain() {
        running = true;
        busy(true);
        const failures = [];
        let changed=false;
        try {
            while (queue.length && !signal.aborted) {
                const code = queue.shift();
                if(missingProducts.delete(code))changed=true;
                notice.textContent = t('lang_searching','Searching…');
                try {
                    if (code.length > 80) throw Error('Barcode too long. Check the code.');
                    const matches = await lookup(code);
                    if (signal.aborted) return;
                    if (!matches.length) {
                        // Only a completed empty lookup can offer creation. A timeout,
                        // ambiguous label, seller badge or stock issue never qualifies.
                        if(stockForm)missingProducts.add(code);
                        throw Error(t('lang_no_matching_items_try_another_name_or_code','No matching items. Try another name or code.'));
                    }
                    const item = matches.length === 1 ? matches[0] : await choose(matches, code);
                    if (!item) {
                        failures.push(code + ' · ' + t('lang_cancelled','Cancelled'));
                    } else if (!canSell(item, remaining(item),false,countFor)) {
                        changed=true;
                        missed.set(code,item.name+' · '+t('lang_out_of_stock_2','Out of stock'));
                    } else {
                        if (await add(item)) { if(missed.delete(code))changed=true; }
                        else failures.push(code + ' · ' + t('lang_cancelled','Cancelled'));
                    }
                } catch (error) {
                    changed=true;
                    missed.set(code.length>80 ? code.slice(0,80)+'…' : code,error.message);
                }
            }
        } finally {
            running = false;
            if (!signal.aborted) {
                notice.textContent = failures.join(' / ');
                if(changed)showMissed();
                busy(false);
                ready();
            }
        }
    }
    function submit(value = search.value) {
        const code = value.trim();
        if (!code) return;
        search.value = '';
        if(isSellerBadge(code)){
            // A badge does not run the product queue's busy/ready cycle.
            // Notify both the catalogue and the keyboard toolbar of the clear.
            search.dispatchEvent(new Event('input',{bubbles:true}));
            if(seller) seller.scan(code);
            else {
                missed.set(t('lang_salesperson','Salesperson'),t('lang_unavailable','Unavailable'));
                showMissed();
                search.focus();
            }
            return;
        }
        queue.push(code);
        // Start the lookup before restoring the catalogue and its images.
        if (!running) void drain();
        shelf();
    }
    function closePicker(){
        // Native close notifications are queued. Restore the prefix first
        // so a scan spanning a pointer decision resumes in the search field.
        if(incoming){
            search.value=incoming;
            incoming='';
        }
        dialog.close();
    }
    on(find('#cancel-scan'),'click',closePicker);
    on(mode,'click',()=>{
        mode.setAttribute('aria-pressed', String(!exact()));
        search.placeholder = exact() ? t('lang_modern_scan', t('lang_barcode_title', 'Scan or type a barcode')) : t('lang_modern_product_hint', t('lang_search_or_scan_barcode', 'Name, SKU or barcode'));
        notice.textContent = '';
        shelf();
        search.focus();
    });
    on(find('#lookup-code'),'click',()=>submit());
    return {
        exact, submit, reset, paymentSettled,
        resolvedProduct(code){
            if(missingProducts.delete(code) && missed.delete(code))showMissed();
        },
        unresolved:()=>missed.size>0,
        enter() {
            if (!exact() && !isSellerBadge(search.value) && !/^\d{7,}$/.test(search.value.trim())) return false;
            submit();
            return true;
        }
    };
}
