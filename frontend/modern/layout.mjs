// Storage is local to the browser profile. Include device for shared profiles.
export function layoutPreference(storage, { shop, user, device }) {
    const scope = [shop, user, device];
    if (!scope.every(id => typeof id === 'string' && id.trim())) throw Error('Missing layout scope');
    const key = 'posnic.layout.v1.' + JSON.stringify(scope);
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
