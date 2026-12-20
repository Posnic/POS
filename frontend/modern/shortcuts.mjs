// Only expose actions implemented by this register. The shared profile also
// checks conflicts with other pages without disclosing their labels.
const standardActions = [
    ['F2', 'Search products', '.search input'],
    ['Alt+C', 'Find customer', '#choose-customer, #sale-cart select:not([hidden])'],
    ['Alt+Y', 'Edit quantity', '.lines :is([role=spinbutton],.edit-weight,.edit-quantity)'],
    ['Alt+5', 'Order discount', '.discount input'],
    ['F9', 'Review sale', '#review']
];

export function mountShortcuts(root, bindings, on, showCart, compact) {
    const get = selector => root.querySelector(selector);
    const actions = standardActions.slice();
    if (!get('#scan-camera').hidden) actions.splice(1,0,['Alt+B','Scan with camera','#scan-camera']);
    if (get('#new-customer')) actions.splice(2,0,['F3','Add customer to current sale','#new-customer']);
    if (get('#coupon')) actions.splice(-1,0,['Alt+7','Coupon code','#coupon']);
    if (get('#hold-sale')) actions.splice(-1,0,['F4','Hold sale','#hold-sale']);
    for(const [id,selector] of [['Alt+S','#save-quotation'],['Alt+I','#save-invoice']]){
        const button=get(selector);
        if(button)actions.splice(-1,0,[id,button.textContent,selector]);
    }
    const scope = bindings.profile();
    const guide = document.createElement('dialog');
    guide.id = 'sale-guide';
    guide.setAttribute('aria-labelledby', 'guide-title');
    guide.innerHTML = `
        <div class="guide-heading"><h2 id="guide-title">Shortcuts</h2><button id="close-guide">Close</button></div>
        <div id="key-list">
          <p>New sale · Alt+/ opens this guide.</p>
          <div class="guide-list"></div>
          <p>${root.querySelector('#ask-quantity') ? 'Edit quantity opens the current amount. Enter saves it.' : 'For quantity, use ↑ or ↓, then Enter to return to search.'}</p>
          <footer><button id="show-tips">Show KeyTips</button><button id="edit-keys">Edit shortcuts</button></footer>
        </div>
        <div id="key-editor" hidden>
          <p>Changes apply to your profile at this branch on this device, in both layouts.</p>
          <label>Action<select id="key-action"></select></label>
          <label>New shortcut<input id="key-choice" readonly placeholder="Press keys" aria-describedby="key-message"></label>
          <p id="key-message" role="status"></p>
          <footer><button id="key-save" class="primary">Save</button><button id="key-reset">Restore default</button></footer>
          <button id="key-back">Back to shortcuts</button>
        </div>`;
    root.append(guide);
    const editor = get('#key-editor'), select = get('#key-action'), choice = get('#key-choice');
    const save = get('#key-save'), reset = get('#key-reset'), message = get('#key-message');
    const trigger = get('#open-guide');
    const tips = [];
    const clear = () => tips.splice(0).forEach(t => t.remove());
    const keys = () => bindings.profile() === scope ? bindings.mapping() : new Map();
    function refresh() {
        const map = keys();
        const list = get('.guide-list');
        list.replaceChildren();
        for (const [id, label, selector] of actions) {
            if (!map.has(id)) continue;
            const target = get(selector);
            const row = document.createElement('div');
            const key = document.createElement('kbd');
            key.textContent = map.get(id);
            row.append(label, key);
            list.append(row);
            target?.setAttribute('aria-keyshortcuts', map.get(id).replace('Ctrl+', 'Control+'));
        }
        get('#show-tips').textContent = [...map.values()].includes('F1') ? 'Show KeyTips' : 'Show KeyTips · F1';
    }
    function showTips() {
        clear();
        // Several dialogs can stay open to preserve the picker and receipt.
        // The focused dialog owns Escape, regardless of DOM insertion order.
        const modal = get('dialog[open]:focus-within') ||
            get('#resume-register[open]') || get('#clear-parked-confirm[open]') || get('#customer-entry[open]') || get('dialog[open]');
        const map = keys();
        const targets = modal ? [['Esc',modal.querySelector('#held-quantities:not([hidden]) #cancel-held-edit, #leave-hold') || modal.querySelector('#cancel-tip, #cancel-coupon, #cancel-charges, #cancel-line, #cancel-scan, #cancel-unit, #cancel-weight, #cancel-quantity, #cancel-customer') || modal.querySelector('#cancel, #cancel-find, #cancel-balance') || modal.querySelector('button:not([hidden])')]] :
            actions.map(([id,,selector]) => [map.get(id), get(selector)]);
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
            tip.textContent = key;
            tip.setAttribute('aria-hidden','true');
            (modal || root).append(tip);
            const quantity = target.matches('[role=spinbutton]');
            const x = quantity ? box.left+(box.width-tip.offsetWidth)/2 :
                document.dir === 'rtl' ? box.left : box.right - tip.offsetWidth;
            tip.style.left = Math.max(4, Math.min(x, innerWidth-tip.offsetWidth-4)) + 'px';
            tip.style.top = Math.max(4, box.top-tip.offsetHeight*(quantity ? 1 : 0.5)) + 'px';
            tips.push(tip);
        }
    }
    function edit(active) {
        editor.hidden = !active;
        get('#key-list').hidden = active;
        get('#guide-title').textContent = active ? 'Edit shortcuts' : 'Shortcuts';
        guide.scrollTop = 0;
    }
    function open() {
        refresh();
        edit(false);
        select.replaceChildren();
        for (const [id,label] of actions) if (keys().has(id)) select.add(new Option(label,id));
        guide.showModal();
    }
    function prepare() {
        choice.value = '';
        message.textContent = 'Current shortcut · ' + keys().get(select.value);
        save.disabled = true;
        reset.disabled = keys().get(select.value) === select.value;
    }
    function store(value) {
        if (!bindings.save(scope, select.value, value)) {
            message.textContent = 'Unable to save. Check the shortcut and try again.';
            return;
        }
        refresh();
        prepare();
        message.textContent = (value ? 'Shortcut saved · ' : 'Default restored · ') + keys().get(select.value);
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
    on(select,'change',prepare);
    on(save,'click',() => store(choice.value));
    on(reset,'click',() => store(null));
    on(choice,'keydown',e => {
        if (['Tab','Escape'].includes(e.key)) return;
        e.preventDefault();
        const key = bindings.chord(e);
        if (!key || e.repeat) return;
        choice.value = key;
        const {owner,reserved} = bindings.check(select.value,key);
        save.disabled = !!owner || reserved;
        message.textContent = reserved ? 'Reserved shortcut. Try another combination.' :
            owner ? 'Already assigned. Try another combination.' : 'Available for this action.';
    });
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
        if (key === 'F1' && ![...keys().values()].includes(key)) {
            e.preventDefault();
            if (guide.open) guide.close();
            showTips();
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
        if (e.target.matches('.lines [role=spinbutton]') && ['ArrowUp','ArrowDown','Enter'].includes(key)) {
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
        if (!e.ctrlKey && !e.altKey && !e.metaKey && !/^(?:Shift\+)?F\d+$/.test(key) &&
            (e.target.isContentEditable || e.target.matches('input,textarea,select'))) return;
        const map = keys();
        const action = actions.find(([id]) => map.get(id) === key);
        if (!action) return;
        const [id,,selector] = action;
        const target = get(selector);
        e.preventDefault();
        if (!target || target.disabled) return;
        if (compact.matches) {
            showCart(id !== 'F2' && id !== 'Alt+B');
            if (id === 'F4' || id === 'F9' || id === 'Alt+C' || id === 'F3' || id === 'Alt+7') get('#back-products').focus();
        }
        if (id === 'F4' || id === 'F9' || id === 'F3' || id === 'Alt+7' || id === 'Alt+B' || target.matches('.edit-weight,.edit-quantity,#save-invoice,#save-quotation') || target.id === 'choose-customer') target.click();
        else target.focus();
    });
    refresh();
    // The cart replaces quantity controls after each edit. Keep the binding
    // on the first line without rebuilding the entire guide on every scan.
    return () => {
        const key = keys().get('Alt+Y');
        if (key) get('.lines :is([role=spinbutton],.edit-weight,.edit-quantity)')?.setAttribute('aria-keyshortcuts', key.replace('Ctrl+', 'Control+'));
    };
}
