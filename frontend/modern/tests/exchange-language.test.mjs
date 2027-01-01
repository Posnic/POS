import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { checkoutText } from '../language.mjs';

const load = createRequire(import.meta.url);
const { LANGUAGES } = load('../../gulpfile.js/config');
const english = load('../../../languages/_english.json');

test('every checkout pack distinguishes exchange receipts, actions and cash direction', async () => {
    const pairs = [
        ['receipt_original', 'receipt_replacement'],
        ['exchange_review', 'exchange_confirm', 'exchange_done'],
        ['exchange_credit', 'exchange_new'],
        ['exchange_due_from', 'exchange_due_to', 'exchange_even'],
        ['exchange_collect', 'exchange_refund']
    ];
    for (const {code} of LANGUAGES) {
        const pack = code === 'en' ? english : load('../../../languages/' + code + '.json');
        const translate = await checkoutText(code, {get: () => null}, '/', async url => ({
            ok: true,
            json: async () => url === 'languages/index.json' ? LANGUAGES :
                load('../../../' + url)
        }));
        for (const group of pairs) {
            const labels = group.map(name => {
                const key = 'lang_' + name;
                const value = pack[key];
                assert.ok(value?.trim(), code + ' ' + key);
                assert.equal(translate(key, english[key]), value, code + ' ' + key);
                return value.trim();
            });
            assert.equal(new Set(labels).size, labels.length, code + ' ' + group.join(', '));
        }
    }
});
