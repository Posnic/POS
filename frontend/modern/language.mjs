// Read the same device preference and scoped wording cache as Classic.
// Language selection and profile refresh stay with their existing owners.
export function language(local, requested) {
    const legacy = /^([a-z]{2}(?:-[A-Za-z]{2,4})?)_/.exec(local.get('language_herf') || '');
    for (const candidate of [local.get('language_code'), legacy?.[1], requested]) {
        if (!candidate || !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(candidate)) continue;
        try {
            const canonical = Intl.getCanonicalLocales(candidate)[0];
            // Intl rewrites Tagalog to fil. Classic stores tl and ships tl.json.
            return /^tl$/i.test(candidate) ? 'tl' : canonical;
        } catch { /* Try next source. */ }
    }
    return 'en';
}

export function direction(locale) {
    return /^(ar|he|fa|ur|ps|sd|ug|yi|dv|ckb)\b/i.test(locale) ? 'rtl' : 'ltr';
}

export async function checkoutText(locale, local, server, request = fetch, timeout = 2500) {
    let wording, pack;
    const branch = local.get('branch_id_set'), user = local.get('username');
    if (branch && user) {
        try {
            const key = [server, branch, user, locale].join('|');
            const saved = JSON.parse(local.get('posnic.wording.v1:' + key));
            if (saved?.schemaVersion === 1 && saved.locale === locale && String(saved.branchId) === String(branch)
                && saved.values && !Array.isArray(saved.values) && typeof saved.values === 'object'
                && Object.values(saved.values).every(value => typeof value === 'string')) wording = saved.values;
        } catch { /* A stale cache must never prevent checkout. */ }
    }
    if (!/^en\b/i.test(locale)) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);
        async function read(file) {
            const response = await request('languages/' + file + '.json', { signal:controller.signal });
            return response.ok ? response.json() : null;
        }
        try {
            const choices = await read('index');
            const primary = locale.split('-')[0];
            const code = [locale, primary, primary === 'fil' ? 'tl' : null]
                .find(value => value && choices?.some(item => item.code === value));
            if (code && /^[a-z]{2,3}(-[A-Z]{2})?$/.test(code)) pack = await read(code);
        } catch { /* Offline or incomplete install. Keep the locale for numbers. */ }
        finally { clearTimeout(timer); }
    }
    // Reprints use the sale's saved wording, then the shipped language.
    // Never substitute the current cashier's profile for historical labels.
    const dictionary=Object.create(null);
    for (const [key,value] of Object.entries(pack || {})) {
        if (typeof value === 'string' && value.trim()) dictionary[key]=value;
    }
    // Document review and payment share the tax terminology shipped with the till.
    const taxLabels={
        lang_invoice_tax_added:'lang_exclusive_tax',
        lang_invoice_tax_included:'lang_tax_included_in_price',
    };
    const translate = (key, english) => {
        for (const value of [wording?.[key], dictionary[key]]) {
            if (typeof value === 'string' && value.trim()) return value;
        }
        if(Object.hasOwn(taxLabels,key))return translate(taxLabels[key],english);
        return english;
    };
    translate.dictionary=Object.freeze(dictionary);
    return translate;
}
