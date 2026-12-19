/**
 * @typedef {object} Destination
 * @property {string} id
 * @property {string} route
 * @property {string} labelKey
 * @property {string} descriptionKey
 * @property {string[]} aliases
 * @property {string} group
 * @property {number} order
 * @property {string} scope
 * @property {string} icon
 * @property {string[]} requires
 * @property {(context: object) => boolean} eligible Feature, applicability and permission checks.
 * @property {() => Promise<unknown>} load Lazy owning module.
 */

// One manifest feeds menus and search. Authorization remains with the server.
export function navigation(translate, locale) {
    const entries = new Map();
    const normalize = text => text.trim().toLocaleLowerCase(locale);
    function visible(id, context) {
        const page = entries.get(id);
        return !!page && page.eligible(context) === true &&
            page.requires.every(dep => visible(dep, context));
    }
    return {
        /** @param {Destination[]} pages */
        register(pages) {
            const next = new Map(entries);
            const routes = new Set([...entries.values()].map(page => page.route));
            const added = [];
            for (const page of pages) {
                if (!page.id || next.has(page.id) || !page.route || routes.has(page.route) ||
                    !translate(page.labelKey) || !translate(page.descriptionKey) ||
                    typeof page.eligible !== 'function' || typeof page.load !== 'function')
                    throw Error('Invalid or duplicate destination');
                const entry = Object.freeze({ ...page, requires: Object.freeze([...page.requires]),
                    aliases: Object.freeze([...page.aliases]) });
                added.push(entry);
                next.set(entry.id, entry);
                routes.add(entry.route);
            }
            const checked = new Set();
            const visiting = new Set();
            function visit(id) {
                if (checked.has(id)) return;
                if (!next.has(id) || visiting.has(id)) throw Error('Missing or circular destination');
                visiting.add(id);
                next.get(id).requires.forEach(visit);
                visiting.delete(id);
                checked.add(id);
            }
            added.forEach(page => visit(page.id));
            added.forEach(page => entries.set(page.id, page));
            return () => {
                for (const page of added) if (entries.get(page.id) === page) entries.delete(page.id);
            };
        },
        search(term, context) {
            const query = normalize(term);
            return [...entries.values()].filter(page => visible(page.id, context) &&
                [translate(page.labelKey), translate(page.descriptionKey), ...page.aliases]
                    .some(text => normalize(text).includes(query)))
                .sort((a, b) => a.order - b.order);
        },
        open(id, context) {
            if (!visible(id, context)) throw Error('Destination unavailable');
            return entries.get(id).load();
        }
    };
}
