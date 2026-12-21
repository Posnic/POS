// Only reopen the existing exchange for a status check. Other pending
// submissions stay with Classic, as do exchanges from a different drawer.
export function resumableExchange(pending,session){
    const payload=pending.length===1 && pending[0]?.payload;
    return session?.canExchange && session.register?.id && payload?.exchangeReturn?.id &&
        payload.register_id===session.register.id ? payload : null;
}

// Storage is local to the browser profile. Include device for shared profiles.
export function layoutPreference(storage, scope) {
    return preference(storage, scope, 'posnic.layout.v1.');
}

// A past checkout-only trial is not opt-in to changing every page.
export function workspacePreference(storage, scope) {
    const saved = preference(storage, scope, 'posnic.workspace.v1.');
    return {
        ...saved,
        read() {
            const state = saved.read();
            if (!state.offer) return state;
            try {
                if (storage.getItem('posnic.workspace.signup.v1') === JSON.stringify([scope.user, scope.shop]))
                    return { modern:true, offer:false };
            } catch { /* No verified signup hint. */ }
            return state;
        }
    };
}

function preference(storage, { shop, user, device }, prefix) {
    const scope = [shop, user, device];
    if (!scope.every(id => typeof id === 'string' && id.trim())) throw Error('Missing layout scope');
    const key = prefix + JSON.stringify(scope);
    return {
        read() {
            try {
                const value = storage.getItem(key);
                return { modern: value === 'modern', offer: value === null };
            } catch {
                return { modern: false, offer: false };
            }
        },
        choose(value, safeToLeave) {
            if (!['classic', 'later', 'modern'].includes(value) || !safeToLeave()) return false;
            try {
                storage.setItem(key, value);
                return true;
            } catch {
                return false;
            }
        }
    };
}
