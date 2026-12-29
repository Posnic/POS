import { searchableChoice } from './searchable-choice.mjs';

// Only expose actions implemented by this register. The shared profile also
// checks conflicts with other pages without disclosing their labels.
const standardActions = [
    ['F2', 'Search products', '.search input'],
    ['Alt+C', 'Find customer', '#choose-customer, #sale-cart select:not([hidden])'],
    ['Alt+Y', 'Edit quantity', '.lines :is([role=spinbutton],.edit-weight,.edit-quantity)'],
    ['Alt+5', 'Order discount', '.discount input'],
    ['F9', 'Review sale', '#review']
];

export function mountShortcuts(root, bindings, on, showCart, compact, t = (_,fallback)=>fallback,keyboard) {
    const get = selector => root.querySelector(selector);
    const actions = standardActions.slice();
    const parkedId='page:keyboard-sale.parked';
    const parked=get('#parked');
    const optionalDefaults=new Map();
    const cashId='page:keyboard-sale.cash-received';
    const counters='fieldset[data-cash-target]';
    if(get(counters)){
        actions.push([cashId,t('lang_cash_received','Cash received')+' · '+t('lang_denominations','Count denominations'),counters]);
        optionalDefaults.set(cashId,'Ctrl+ArrowUp');
    }
    const basketId='page:keyboard-sale.find-basket-line';
    const basket=get('#find-basket-line');
    if(basket){
        actions.push([basketId,basket.title,'#find-basket-line']);
        optionalDefaults.set(basketId,'Alt+J');
    }
    const shiftId='page:keyboard-sale.shift';
    if(get('#review-shift')){
        actions.push([shiftId,t('lang_register_summary','Register Summary'),'#review-shift']);
        optionalDefaults.set(shiftId,'Alt+G');
    }
    const moreId='page:keyboard-sale.more';
    // Touch can share a physical keyboard, even when the product grid is open.
    const moreSelector='.keyboard-sale .kb-extra > summary, .coupon-more:not([hidden]):has(button:not([hidden])) > summary';
    if(keyboard){
        actions.push([moreId,t('lang_more_actions',t('lang_tab_more','More actions')),moreSelector]);
        optionalDefaults.set(moreId,'Alt+A');
    }
    if(parked){
        actions.push([parkedId,parked.textContent,'#parked']);
        optionalDefaults.set(parkedId,'Alt+P');
    }
    if(keyboard)actions.push(...keyboard.actions,['Alt+8',t('lang_saledescription_title','Sale note'),'#sale-note']);
    if (!get('#scan-camera').hidden) actions.splice(1,0,['Alt+B','Scan with camera','#scan-camera']);
    if (get('#new-customer')) actions.splice(2,0,['F3','Add customer to current sale','#new-customer']);
    const stockItemId='page:keyboard-sale.add-product';
    if(get('#stock-entry-launch')){
        optionalDefaults.set(stockItemId,'Shift+F2');
        actions.splice(-1,0,[stockItemId,get('#stock-entry-launch').textContent,'#stock-entry-launch']);
    }
    const quickItemId='page:keyboard-sale.quick-item';
    if(get('#quick-item-launch')){
        optionalDefaults.set(quickItemId,'Shift+F3');
        actions.splice(-1,0,[quickItemId,get('#quick-item-launch').textContent,'#quick-item-launch']);
    }
    if (get('#quick-sale-launch')) actions.splice(-1,0,['Alt+Q',t('lang_quick_sale','Quick sale'),'#quick-sale-launch']);
    if (get('#coupon')) actions.splice(-1,0,['Alt+7','Coupon code','#coupon']);
    if (get('#hold-sale')) actions.splice(-1,0,['F4','Hold sale','#hold-sale']);
    for(const [key,selector] of [['Alt+S','#save-quotation'],['Alt+I','#save-invoice']]){
        const button=get(selector);
        if(!button)continue;
        // Preserve installations that already registered these keys. New
        // assignments use the same scoped page storage as parked sales.
        const id=bindings.mapping().has(key)?key:'page:keyboard-sale.'+button.id;
        optionalDefaults.set(id,key);
        actions.splice(-1,0,[id,button.textContent,selector]);
    }
    const labels={
        F2:'lang_search_products', 'Alt+C':'lang_choose_customer_2',
        'Alt+5':'lang_modern_order_discount', F9:'lang_ask_review_sale', 'Alt+B':'lang_scan_with_the_camera',
        'Alt+7':'lang_coupon_code', F4:'lang_hold_sale'
    };
    // Each mounted checkout owns its locale. Do not mutate the shared action list.
    for (const [index,[id,label,selector]] of actions.entries()) {
        if (id==='Alt+Y') actions[index]=[id,t('lang_modern_keys_quantity','Edit quantity'),selector];
        else if (id==='F3') actions[index]=[id,t('lang_modern_keys_add','Add customer to current sale'),selector];
        else if (labels[id]) actions[index]=[id,t(labels[id],id==='Alt+5'?t('lang_discount_title',label):label),selector];
    }
    const scope = bindings.profile();
    const guide = document.createElement('dialog');
    guide.id = 'sale-guide';
    guide.setAttribute('aria-labelledby', 'guide-title');
    guide.innerHTML = `
        <div class="guide-heading"><h2 id="guide-title">Shortcuts</h2><button id="close-guide">Close</button></div>
        <div id="key-list">
          <p><bdi></bdi> · <kbd dir="ltr">Alt+/</kbd></p>
          <div class="guide-list"></div>
          <p id="quantity-help"></p>
          <footer><button id="show-tips">Show KeyTips</button><button id="edit-keys">Edit shortcuts</button></footer>
        </div>
        <div id="key-editor" hidden>
          <p></p>
          <div class="sale-choice">
            <label></label>
            <button type="button" aria-haspopup="listbox" aria-expanded="false"></button>
            <section hidden>
              <input type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" autocomplete="off">
              <div role="listbox"></div>
              <div role="status"></div>
            </section>
          </div>
          <label>New shortcut<input id="key-choice" readonly placeholder="Press keys" aria-describedby="key-message"></label>
          <p id="key-message" role="status"></p>
          <footer><button id="key-save" class="primary">Save</button><button id="key-reset">Restore default</button></footer>
          <button id="key-back">Back to shortcuts</button>
        </div>`;
    root.append(guide);
    const editor = get('#key-editor'), choice = get('#key-choice');
    const save = get('#key-save'), reset = get('#key-reset'), message = get('#key-message');
    const trigger = get('#open-guide');
    const title=t('lang_shortcut_title','Shortcuts');
    const editTitle=t('lang_modern_keys_edit','Edit shortcuts');
    const tipsTitle=t('lang_show_keytips','Show KeyTips');
    get('#guide-title').textContent=title;
    get('#close-guide').textContent=t('lang_close','Close');
    get('#key-list p bdi').textContent=t('lang_new_sale','New sale');
    get('#quantity-help').textContent=get('#ask-quantity')
        ? t('lang_modern_keys_enter','Edit quantity opens the current amount. Enter saves it.')
        : t('lang_modern_keys_adjust','For quantity, use ↑ or ↓, then Enter to return to search.');
    get('#edit-keys').textContent=editTitle;
    get('#key-editor p').textContent=t('lang_modern_keys_scope','Changes apply to your profile at this branch on this device.');
    const select=searchableChoice(editor.querySelector('.sale-choice'),{
        id:'key-action',on,t,label:t('lang_action','Action'),changed:prepare
    });
    choice.parentNode.firstChild.nodeValue=t('lang_modern_keys_new','New shortcut');
    choice.placeholder=t('lang_modern_keys_press','Press keys');
    choice.dir='ltr';
    save.textContent=t('lang_save_title','Save');
    reset.textContent=t('lang_wording_restore_default','Restore default');
    get('#key-back').textContent=t('lang_modern_keys_back','Back to shortcuts');
    const tips = [];
    const clear = () => tips.splice(0).forEach(t => t.remove());
    function keys() {
        if(bindings.profile()!==scope)return new Map();
        const map=new Map(bindings.mapping());
        if(keyboard?.active())for(const [id,key] of keyboard.defaults){
            if(key && !map.has(id) && ![...map.values()].includes(key))map.set(id,key);
        }
        else if(keyboard)for(const id of keyboard.defaults.keys()){
            if(!keyboard.sharedActions?.has(id))map.delete(id);
        }
        for(const [id,button] of keyboard?.sharedActions || [])if(button.hidden)map.delete(id);
        for(const [id,key] of optionalDefaults){
            if(id===moreId && !keyboard.active() && !get(moreSelector)){
                map.delete(id);
                continue;
            }
            if(!map.has(id) && ![...map.values()].includes(key))map.set(id,key);
        }
        return map;
    }
    // Count rows load on demand in checkout, held sales and balance collection.
    function cashHints(map){
        const key=map.get(cashId)?.replace('Ctrl+','Control+');
        for(const input of root.querySelectorAll(counters+' input')){
            if(input.getAttribute('aria-keyshortcuts')===(key || null))continue;
            if(key)input.setAttribute('aria-keyshortcuts',key);
            else input.removeAttribute('aria-keyshortcuts');
        }
    }
    if(get(counters))on(root,'focusin',event=>{
        if(event.target.matches(counters+' input') && !event.target.closest(counters).contains(event.relatedTarget))cashHints(keys());
    });
    function refresh() {
        const map = keys();
        keyboard?.hints(map);
        cashHints(map);
        // A layout switch changes which summary owns the assignment.
        for(const summary of root.querySelectorAll('.kb-extra > summary, .coupon-more > summary')){
            summary.removeAttribute('aria-keyshortcuts');
        }
        for(const [button,id] of [[parked,parkedId],[get('#hold-sale'),'F4']]){
            if(!button)continue;
            button.querySelector('kbd')?.remove();
            const chord=map.get(id);
            if(chord){
                const hint=document.createElement('kbd');
                hint.dir='ltr';
                hint.textContent=chord;
                button.append(hint);
            }else button.removeAttribute('aria-keyshortcuts');
        }
        const list = get('.guide-list');
        list.replaceChildren();
        for (const [id, label, selector] of actions) {
            const target = id===cashId ? null : get(selector);
            if (!map.has(id)) {
                target?.removeAttribute('aria-keyshortcuts');
                continue;
            }
            const row = document.createElement('div');
            const key = document.createElement('kbd');
            key.dir = 'ltr';
            key.textContent = map.get(id);
            row.append(label, key);
            list.append(row);
            target?.setAttribute('aria-keyshortcuts', map.get(id).replace('Ctrl+', 'Control+'));
        }
        keyboard?.syncPreview?.();
        get('#show-tips').textContent = [...map.values()].includes('F1') ? tipsTitle : tipsTitle+' · F1';
    }
    function cashTarget(input){
        const id=input.closest(counters).dataset.cashTarget;
        return input.closest('dialog[open]')?.querySelector('#'+CSS.escape(id));
    }
    // Prefer the destination label. On a scrolled till keep the active
    // denomination and its input together, clear of the hint.
    function countTip(input,tip,clip){
        const cash=cashTarget(input);
        const text=cash?.labels[0]?.firstChild;
        const width=tip.offsetWidth,height=tip.offsetHeight;
        if(text?.nodeType===Node.TEXT_NODE){
            const range=document.createRange();
            range.selectNodeContents(text);
            const label=range.getBoundingClientRect();
            const field=cash.getBoundingClientRect();
            const left=document.dir==='rtl'?label.left-width-8:label.right+8;
            const top=label.top+(label.height-height)/2;
            if(left>=clip.left+4 && left+width<=clip.right-4 && top>=clip.top+4 &&
               top+height<=clip.bottom-4 && (top+height<=field.top-2 ||
               left+width<=field.left-4 || left>=field.right+4))return {left,top};
        }
        const row=input.closest('label').getBoundingClientRect();
        const box=input.getBoundingClientRect();
        return {
            left:document.dir==='rtl'?box.left:box.right-width,
            top:row.top-height-5>=clip.top?row.top-height-5:row.bottom+5
        };
    }
    function showTips() {
        clear();
        // Several dialogs can stay open to preserve the picker and receipt.
        // The focused dialog owns Escape, regardless of DOM insertion order.
        const modal = get('dialog[open]:focus-within') ||
            get('#resume-register[open]') || get('#clear-parked-confirm[open]') || get('#customer-entry[open]') || get('dialog[open]');
        const map = keys();
        const targets = modal ? [['Esc',modal.querySelector('#held-quantities:not([hidden]) #cancel-held-edit, #leave-hold') || modal.querySelector('#cancel-tip, #cancel-coupon, #cancel-charges, #cancel-line, #cancel-scan, #cancel-unit, #cancel-weight, #cancel-quantity, #cancel-customer') || modal.querySelector('#cancel, #cancel-find, #cancel-balance') || modal.querySelector('button:not([hidden])')]] :
            actions.map(([id,,selector]) => [map.get(id), keyboard?.previewTarget?.(id) || get(selector)]);
        if(modal && document.activeElement?.matches(counters+' input'))
            targets.push([map.get(cashId),document.activeElement]);
        if (modal?.id==='customer-picker' && get('#new-customer'))
            targets.push([map.get('F3'),get('#new-customer')]);
        for (const [key, target] of targets) {
            if (!key || !target || target.disabled || !target.offsetWidth) continue;
            const box = target.getBoundingClientRect();
            const clip = (modal || target.closest('.lines, aside, section'))?.getBoundingClientRect();
            if (clip && (box.top < clip.top || box.bottom > clip.bottom)) continue;
            const tip = document.createElement('kbd');
            tip.className = 'sale-keytip';
            tip.dir = 'ltr';
            const counting=modal && target.matches(counters+' input');
            tip.textContent = counting ? key.replace(/ArrowUp$/,'↑') : key;
            tip.setAttribute('aria-hidden','true');
            (modal || root).append(tip);
            const quantity = target.matches('[role=spinbutton]');
            const count=counting && countTip(target,tip,clip);
            const x = count ? count.left : quantity ? box.left+(box.width-tip.offsetWidth)/2 :
                document.dir === 'rtl' ? box.left : box.right - tip.offsetWidth;
            const y = count ? count.top : box.top-tip.offsetHeight*(quantity ? 1 : 0.5);
            tip.style.left = Math.max(4, Math.min(x, innerWidth-tip.offsetWidth-4)) + 'px';
            tip.style.top = Math.max(4, Math.min(y,innerHeight-tip.offsetHeight-4)) + 'px';
            tips.push(tip);
        }
    }
    function edit(active) {
        editor.hidden = !active;
        get('#key-list').hidden = active;
        get('#guide-title').textContent = active ? editTitle : title;
        guide.scrollTop = 0;
    }
    const normalHelp=get('#quantity-help').textContent;
    function open() {
        get('#quantity-help').textContent=keyboard?.active()
            ? t('lang_keyboard_line_guide','Use ↑ ↓ for results or basket lines. Use + − or ← → to adjust. Type a quantity on a selected line and press Enter. Esc cancels.')
            : normalHelp;
        refresh();
        edit(false);
        const map=keys();
        select.set(actions.filter(([id])=>{
            if(id===moreId && !get(moreSelector))return false;
            if(keyboard?.sharedActions?.get(id)?.hidden)return false;
            return map.has(id) || optionalDefaults.has(id) || keyboard?.sharedActions?.has(id) || (keyboard?.active() && keyboard.defaults.has(id));
        }));
        guide.showModal();
    }
    function describe(label) {
        const chord=document.createElement('bdi');
        chord.dir='ltr';
        chord.textContent=keys().get(select.value)||'—';
        message.replaceChildren(label+' · ',chord);
    }
    function prepare() {
        choice.value = '';
        describe(t('lang_modern_keys_current','Current shortcut'));
        save.disabled = true;
        reset.disabled = select.value.startsWith('page:') ? !bindings.mapping().has(select.value) :
            keys().get(select.value) === select.value;
    }
    function store(value) {
        if ((value && [...keys()].some(([id,key])=>id!==select.value && key===value)) ||
            !bindings.save(scope, select.value, value)) {
            message.textContent = t('lang_modern_keys_failed','Unable to save. Check the shortcut and try again.');
            return;
        }
        refresh();
        prepare();
        describe(value ? t('lang_modern_keys_saved','Shortcut saved') : t('lang_modern_keys_restored','Default restored'));
        choice.focus();
    }
    on(trigger,'click',open);
    on(get('#close-guide'),'click',() => guide.close());
    on(get('#show-tips'),'click',() => { guide.close(); showTips(); });
    on(get('#edit-keys'),'click',() => {
        edit(true);
        prepare();
        select.focus();
    });
    on(get('#key-back'),'click',() => { edit(false); get('#edit-keys').focus(); });
    on(save,'click',() => store(choice.value));
    on(reset,'click',() => store(null));
    on(choice,'keydown',e => {
        if (['Tab','Escape'].includes(e.key)) return;
        e.preventDefault();
        const key = bindings.chord(e);
        if (!key || e.repeat) return;
        choice.value = key;
        const check=bindings.check(select.value,key);
        const existing=check.owner;
        const reserved=check.reserved || (select.value===cashId && editingText(e,key));
        const owner=existing || [...keys()].some(([id,value])=>value===key && id!==select.value);
        save.disabled = !!owner || reserved;
        message.textContent = reserved ? t('lang_modern_keys_reserved','Reserved shortcut. Try another combination.') :
            owner ? t('lang_modern_keys_used','Already assigned. Try another combination.') : t('lang_modern_keys_available','Available for this action.');
    });
    function editingText(e,key) {
        return !e.ctrlKey && !e.altKey && !e.metaKey && !/^(?:Shift\+)?F\d+$/.test(key) &&
            (e.target.isContentEditable || e.target.matches('input,textarea,select'));
    }
    function assigned(key) {
        const map=keys();
        return actions.find(([id])=>id!==cashId && map.get(id)===key);
    }
    // Only yield basket and menu navigation to a shortcut this till can run.
    // A Classic page, an unavailable extension or an editor must not eat arrows.
    function claimsKey(event) {
        const key=bindings.chord(event);
        if(!key || editingText(event,key))return false;
        const action=assigned(key);
        if(!action)return false;
        const [id,,selector]=action;
        const target=keyboard?.previewTarget?.(id) || get(selector);
        return !!target && !target.hidden && !target.disabled;
    }
    on(window,'resize',clear);
    on(window,'pointerdown',clear);
    on(window,'storage',() => { clear(); refresh(); });
    for (const panel of root.querySelectorAll('aside,section,.lines,dialog')) on(panel,'scroll',clear);
    on(root,'keydown',e => {
        if (e.defaultPrevented || e.isComposing || e.getModifierState?.('AltGraph')) return;
        const key = bindings.chord(e);
        if (tips.length && key) {
            clear();
            if (key === 'Escape') { e.preventDefault(); return; }
        }
        if (!key || e.repeat) return;
        // Plain text in an editor cannot trigger a shortcut. Check it
        // before querying open dialogs on every scanner keystroke.
        if (editingText(e,key)) return;
        if (key === 'F1' && ![...keys().values()].includes(key)) {
            e.preventDefault();
            if (guide.open) guide.close();
            showTips();
            return;
        }
        if(e.target.matches(counters+' input') && keys().get(cashId)===key){
            const target=cashTarget(e.target);
            if(target && !target.disabled && target.offsetWidth){
                e.preventDefault();
                target.focus();
            }
            return;
        }
        const picking = get('#customer-picker[open]') && !get('#customer-entry[open]');
        if (get('dialog[open]') && !(picking && get('#new-customer') && keys().get('F3')===key)) return;
        if (root.hasAttribute('data-scanning')) return;
        if (key === 'Alt+/' || (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'Slash')) {
            e.preventDefault();
            open();
            return;
        }
        // Keyboard and Modern already handled ordinary basket navigation.
        // If they yielded to a custom action, do not also change the quantity.
        if (!keyboard?.active() && e.target.matches('.lines [role=spinbutton]') && ['ArrowUp','ArrowDown','Enter'].includes(key)) {
            e.preventDefault();
            if (key === 'Enter') {
                showCart(false);
                get('.search input').focus();
                return;
            }
            const row = e.target.parentElement;
            row.querySelector(key === 'ArrowUp' ? ':scope > button:last-child' : ':scope > button:first-of-type').click();
            if (root.contains(document.activeElement)) {
                document.activeElement.closest('.lines > div')?.querySelector('[role=spinbutton]').focus();
            }
            return;
        }
        const action = assigned(key);
        if (!action) return;
        const [id,,selector] = action;
        e.preventDefault();
        if (keyboard?.paymentKey?.(id,key)) return;
        const target = keyboard?.previewTarget?.(id) || get(selector);
        if (!target || target.disabled) return;
        if(id===basketId || id===stockItemId || id===quickItemId || id==='Alt+Q'){target.click();return;}
        if(id===moreId){
            if(compact.matches)showCart(true);
            keyboard.openMore(target);
            return;
        }
        if(keyboard?.active() && id==='Alt+Y'){ keyboard.quantity(); return; }
        if(id===shiftId || id===parkedId || id==='Alt+8' || keyboard?.defaults.has(id)){ if(!target.hidden)target.click(); return; }
        if (compact.matches) {
            showCart(id !== 'F2' && id !== 'Alt+B');
            if (id === 'F4' || id === 'F9' || id === 'Alt+C' || id === 'F3' || id === 'Alt+7') get('#back-products').focus();
        }
        if (id === 'F4' || id === 'F9' || id === 'F3' || id === 'Alt+7' || id === 'Alt+B' || target.matches('.edit-weight,.edit-quantity,#save-invoice,#save-quotation') || target.id === 'choose-customer') target.click();
        else {
            target.focus();
            if(id==='Alt+5' && target.getAttribute('aria-invalid')==='true')target.select();
        }
    });
    if(keyboard){
        on(root,'sale-actions-changed',refresh);
        on(get('.layout-choice'),'change',refresh);
        on(window.matchMedia('(min-width:960px)'),'change',refresh);
    }
    refresh();
    // The cart replaces quantity controls after each edit. Keep the binding
    // on the first line without rebuilding the entire guide on every scan.
    function refreshQuantityKey() {
        const key = keys().get('Alt+Y');
        if (key) get('.lines :is([role=spinbutton],.edit-weight,.edit-quantity)')?.setAttribute('aria-keyshortcuts', key.replace('Ctrl+', 'Control+'));
    }
    return {refreshQuantityKey,claimsKey};
}
