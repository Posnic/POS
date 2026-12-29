// Shortcut profiles shared by the till layouts. No DOM or event listeners.
window.createTillKeys = function createTillKeys(defaults, local) {
    // Use the key the keyboard layout produced, including non-Latin letters.
    function chord(event) {
        const native = event.originalEvent || event;
        let key = event.key || native.key;
        if (!key || native.isComposing || native.getModifierState?.('AltGraph') ||
            /^(Control|Shift|Alt|Meta|AltGraph|Dead|Process|Unidentified|CapsLock|NumLock|ScrollLock)$/.test(key)) return '';
        if (key === ' ') key = 'Space';
        if (key.length === 1 && key.toUpperCase().length === 1) key = key.toUpperCase();
        return (event.ctrlKey ? 'Ctrl+' : '') + (event.metaKey ? 'Meta+' : '') +
            (event.altKey ? 'Alt+' : '') + (event.shiftKey ? 'Shift+' : '') + key;
    }
    function validKey(key) {
        return typeof key === 'string' && /^(Ctrl\+)?(Meta\+)?(Alt\+)?(Shift\+)?(\S|F(?:[1-9]|1\d|2[0-4])|Arrow(?:Left|Right|Up|Down)|Home|End|PageUp|PageDown|Insert|Delete|Backspace|Space|Enter)$/u.test(key) &&
            !/^(Space|Enter|Backspace|Delete|Alt\+\/|Alt\+M|Alt\+F4|(?:Ctrl|Meta)\+(?:Enter|K|L|W|T|N|R|C|X|V|A|Z|Y|F|P)|Ctrl\+Shift\+T)$/.test(key);
    }
    function profile() {
        try {
            const user = local.get('userid'), branch = local.get('branch_id_set');
            if (user && branch) return 'posnic.keys.v1.' + JSON.stringify([user, branch]);
        } catch (_) { /* No personal shortcuts before sign-in. */ }
        return '';
    }
    // The active bindings are only a view of the shared cashier profile.
    // Never serialize this view over assignments owned by another layout.
    function savedEntries(scope) {
        const raw = localStorage.getItem(scope);
        const saved = raw === null ? {} : JSON.parse(raw);
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw Error('Invalid shortcut profile');
        return Object.entries(saved);
    }
    function mapping() {
        const scope = profile();
        const result = new Map(defaults.map(key => [key, key]));
        if (!scope) return result;
        try {
            for (const [id, key] of savedEntries(scope)) {
                if ((!defaults.includes(id) && !id.startsWith('page:') && !/^focus:(?:[a-z_-]+:[a-z_-]+|items_v2:iv2-[a-z_-]+)$/i.test(id)) || !validKey(key) ||
                    (defaults.includes(key) && id !== key) || [...result.values()].includes(key)) continue;
                result.set(id, key);
            }
        } catch (_) { /* Storage unavailable or invalid. Keep the built-in keys. */ }
        return result;
    }
    function conflict(id, key, entries) {
        if (defaults.includes(key) && key !== id) return key;
        return entries.find(([other, value]) => other !== id && value === key)?.[0];
    }
    function reservedKey(key) {
        return !validKey(key) || key === 'F1';
    }
    function check(id, key) {
        const scope = profile();
        let entries = [];
        try { if (scope) entries = savedEntries(scope); }
        catch (_) { /* A save will report the unreadable profile. */ }
        return { owner: conflict(id, key, entries), reserved: reservedKey(key) };
    }
    function save(scope, id, key) {
        if (!scope || scope !== profile() || !id) return false;
        try {
            const entries = savedEntries(scope);
            if (key !== null && (reservedKey(key) || conflict(id, key, entries))) return false;
            const keys = new Map(entries);
            if (key === null || key === id) keys.delete(id);
            else keys.set(id, key);
            localStorage.setItem(scope, JSON.stringify(Object.fromEntries(keys)));
            return true;
        } catch (_) { return false; }
    }
    return { chord, validKey, profile, mapping, check, save };
};
