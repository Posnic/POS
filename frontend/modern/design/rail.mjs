// The host provides the existing, authorized tab controls. It owns their
// visibility and activation. A rail never clones a menu or navigates by URL.
export function mountRail(root, entries) {
    const life = new AbortController();
    const document = root.ownerDocument;
    const controls = new Map();
    for (const {control, label, key, icon} of entries) {
        if (!root.contains(control) || !control.id || controls.has(control))
            throw Error('Invalid rail control');
        controls.set(control, {
            name: control.getAttribute('aria-labelledby'),
            title: control.getAttribute('title'), label, key, icon
        });
    }
    root.classList.add('ws-rail');
    for (const [control, entry] of controls) {
        const symbol = document.createElement('span');
        symbol.className = 'workspace-symbol';
        symbol.setAttribute('aria-hidden', 'true');
        symbol.style.maskImage = 'url("' + entry.icon + '")';
        const caption = document.createElement('span');
        caption.className = 'workspace-module';
        caption.id = control.id + '-ws-label';
        caption.dataset.t = entry.key;
        control.setAttribute('aria-labelledby', caption.id);
        control.append(symbol, caption);
        entry.caption = caption;
        entry.symbol = symbol;
    }

    // Manual activation keeps the current task intact while exploring tabs.
    // Resolve visibility on every key so role or module changes take effect.
    const available = control => !control.closest('[hidden],[inert],[aria-hidden=true],[aria-disabled=true]') &&
        !control.matches(':disabled,.disabled') && control.getClientRects().length &&
        getComputedStyle(control).visibility === 'visible';
    root.addEventListener('keydown', event => {
        if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey ||
            event.metaKey || event.shiftKey || !controls.has(event.target)) return;
        const {key, target} = event;
        if (!['Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(key)) return;
        if (!available(target)) return;
        event.preventDefault();
        event.stopPropagation();
        if (key === ' ') {
            if (!event.repeat) target.click();
            return;
        }
        const tabs = [...controls.keys()].filter(available);
        const delta = key === 'ArrowUp' ? -1 : 1;
        const index = key === 'Home' ? 0 : key === 'End' ? tabs.length - 1 :
            (tabs.indexOf(target) + delta + tabs.length) % tabs.length;
        tabs[index].focus();
    }, {signal: life.signal});

    function refresh() {
        for (const [control, entry] of controls) {
            const text = entry.label();
            if (entry.caption.textContent !== text) entry.caption.textContent = text;
            control.title = text;
        }
    }
    refresh();
    return {
        refresh,
        dispose() {
            if (life.signal.aborted) return;
            life.abort();
            root.classList.remove('ws-rail');
            for (const [control, {name, title, caption, symbol}] of controls) {
                caption.remove();
                symbol.remove();
                if (name === null) control.removeAttribute('aria-labelledby');
                else control.setAttribute('aria-labelledby', name);
                if (title === null) control.removeAttribute('title');
                else control.setAttribute('title', title);
            }
            controls.clear();
        }
    };
}
