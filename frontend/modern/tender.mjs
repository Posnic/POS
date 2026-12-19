// Cash handed over is temporary. Only the authoritative amount due goes to checkout.
export function tenderAmounts(locale, precision) {
    const format = new Intl.NumberFormat(locale, {useGrouping:false,
        minimumFractionDigits:precision, maximumFractionDigits:precision}).format;
    const digits = new Intl.NumberFormat(locale);
    const numerals = Array.from({length:10}, (_,i)=>digits.format(i));
    const decimal = digits.formatToParts(1.1).find(part=>part.type==='decimal').value;
    const scale = 10**precision;
    function parse(value) {
        const raw = Array.from(value.trim(), c=>numerals.includes(c)?String(numerals.indexOf(c)):c)
            .join('').replace(decimal,'.');
        if (!/^[0-9]+(?:[.][0-9]+)?$/.test(raw)) return null;
        const [whole,fraction=''] = raw.split('.');
        if (fraction.length>precision) return null;
        const minor = Number(whole+fraction.padEnd(precision,'0'));
        return Number.isSafeInteger(minor) && Math.round(minor/scale*scale)===minor ? minor : null;
    }
    function change(value,due) {
        const minor = parse(value);
        const required = Math.round(due*scale);
        return minor===null || !Number.isSafeInteger(required) ? null : (minor-required)/scale;
    }
    return {format,parse,change};
}
