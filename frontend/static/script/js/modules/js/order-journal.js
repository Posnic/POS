/* Durable submission records. Callers must save before sending and reconcile
 * uncertain responses with the original request, never a reconstructed cart. */
(function (root) {
    'use strict';
    function create(storage, getScope, translate) {
        var t = translate || function (key, fallback) { return fallback; };
        var prefix = 'posnic.order-journal.v1:';
        function owner() {
            var scope = getScope();
            if (!scope || !scope.server || !scope.branch || !scope.user) throw new Error(t('lang_submission_sign_in', 'Sign in before saving an order.'));
            return JSON.stringify([String(scope.server), String(scope.branch), String(scope.user)]);
        }
        function key(scope, id) { return prefix + scope + ':' + encodeURIComponent(id); }
        function body(value) {
            var result = JSON.parse(JSON.stringify(value));
            // Approval credentials must be obtained again when retrying later.
            delete result.approval_token;
            delete result.approval_tokens;
            return result;
        }
        function canonical(value) {
            if (Array.isArray(value)) return value.map(canonical);
            if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(function (name) { return [name, canonical(value[name])]; }));
            return value;
        }
        function read(scope, id) {
            var raw = storage.getItem(key(scope, id));
            if (!raw) return null;
            var entry = JSON.parse(raw);
            // A legacy client must reject a held request instead of retrying it as a paid sale.
            var known = (entry.version === 1 && entry.operation === undefined) ||
                (entry.version === 2 && entry.operation === 'hold');
            if (!known || entry.owner !== scope || entry.id !== id ||
                entry.payload.idempotencyKey !== id || !['pending', 'confirmed', 'rejected'].includes(entry.state)) {
                throw new Error(t('lang_submission_unreadable', 'The saved order could not be read.'));
            }
            return entry;
        }
        function save(payload, money) { return remember(payload, money, false); }
        function saveHold(payload, money) { return remember(payload, money, true); }
        function remember(payload, money, hold) {
            var scope = owner(), id = payload && payload.idempotencyKey;
            if (typeof id !== 'string' || !id.trim()) throw new Error(t('lang_submission_id_required', 'An order request ID is required.'));
            var clean = body(payload), existing = read(scope, id);
            if (existing) {
                if ((existing.operation === 'hold') !== hold ||
                    JSON.stringify(canonical(existing.payload)) !== JSON.stringify(canonical(clean))) {
                    throw new Error(t('lang_submission_resolve_first', 'Resolve the previous submission before sending changes.'));
                }
                return existing;
            }
            var entry = { version: 1, owner: scope, id: id, state: 'pending', createdAt: Date.now(), payload: clean };
            if (hold) { entry.version = 2; entry.operation = 'hold'; }
            // Presentation only. Never include these fields in the request or change them on retry.
            if (money && typeof money.currency === 'string' && /^[A-Z]{3}$/.test(money.currency) &&
                Number.isInteger(money.digits) && money.digits >= 0 && money.digits <= 6) {
                entry.money = { currency: money.currency, digits: money.digits };
            }
            storage.setItem(key(scope, id), JSON.stringify(entry));
            return entry;
        }
        function pending(includeHidden) {
            var scope = owner(), starts = prefix + scope + ':', entries = [];
            for (var index = 0; index < storage.length; index++) {
                var name = storage.key(index);
                if (!name || !name.startsWith(starts)) continue;
                var entry = read(scope, decodeURIComponent(name.slice(starts.length)));
                if (entry && entry.state === 'pending' && (includeHidden || !entry.hidden)) entries.push(entry);
            }
            return entries.sort(function (a, b) { return a.createdAt - b.createdAt; });
        }
        // A local review preference only. Never settle a request or modify its payload.
        function setHidden(entry, hidden) {
            var scope = owner();
            if (entry.owner !== scope) throw new Error(t('lang_submission_original_account', 'Sign in to the original account and branch to retry this order.'));
            var saved = read(scope, entry.id);
            if (!saved || saved.state !== 'pending' || saved.operation !== entry.operation ||
                saved.createdAt !== entry.createdAt || !!saved.hidden !== !!entry.hidden) return;
            if (hidden) saved.hidden = true;
            else delete saved.hidden;
            storage.setItem(key(scope, entry.id), JSON.stringify(saved));
        }
        function confirm(entry, response) {
            var scope = owner();
            if (scope !== entry.owner) throw new Error(t('lang_submission_sign_in', 'Sign in before saving an order.'));
            var saved = read(scope, entry.id);
            var saleId = response && response.data && (response.data._id || response.data.sales_id);
            if (!saved || !saleId || response.type !== 'success') throw new Error(t('lang_submission_confirmation_required', 'Order confirmation is required.'));
            // Keep a confirmed marker if removal fails. It must never be offered
            // as an unsent order after the server has acknowledged it.
            saved.state = 'confirmed'; saved.saleId = String(saleId);
            storage.setItem(key(scope, entry.id), JSON.stringify(saved));
            try { storage.removeItem(key(scope, entry.id)); } catch (error) { /* confirmed marker remains */ }
        }
        function reject(entry, response) {
            var outcome = response && response.data;
            if (!entry || !response || response.type !== 'error' || !outcome ||
                outcome.submission_outcome !== 'not_saved' || outcome.request_id !== entry.id) return false;
            var scope = owner();
            if (scope !== entry.owner) throw new Error(t('lang_submission_sign_in', 'Sign in before saving an order.'));
            var saved = read(scope, entry.id);
            if (!saved || saved.state !== 'pending') return false;
            // Retain the rejected payload for diagnosis; never call it a sale.
            saved.state = 'rejected'; saved.rejection = response.message;
            storage.setItem(key(scope, entry.id), JSON.stringify(saved));
            return true;
        }
        // Tab-local navigation only. Never store a second payment payload or
        // treat a link as permission to read a sale.
        var receiptKey='posnic.recovered-receipt.v1';
        function rememberReceipt(tab,entry,data) {
            tab.removeItem(receiptKey);
            if (entry.owner!==owner() || entry.operation==='hold' || entry.payload.table_number ||
                entry.payload.counter_credit || !(entry.payload.sales_total>0) || !entry.payload.counter_money) return;
            tab.setItem(receiptKey,JSON.stringify({owner:entry.owner,shift:entry.payload.register_id || '',
                id:data._id,number:data.sale_number,at:Date.now()}));
        }
        function takeReceipt(tab,shift) {
            var raw=tab.getItem(receiptKey);
            if (!raw) return;
            tab.removeItem(receiptKey);
            var link=JSON.parse(raw);
            if (!link || link.owner!==owner() || link.shift!==(shift || '') ||
                !Number.isSafeInteger(link.at) || link.at>Date.now() || Date.now()-link.at>60000 ||
                typeof link.id!=='string' || !/^[a-f0-9]{24}$/i.test(link.id) ||
                typeof link.number!=='string' || !link.number.trim() || link.number.length>128) return;
            return {_id:link.id,sales_id:link.number};
        }
        return { rememberReceipt:rememberReceipt, takeReceipt:takeReceipt, save: save, saveHold: saveHold, pending: pending, setHidden: setHidden, confirm: confirm, reject: reject };
    }
    // Local recovery pointer only. Never persist tender details or replay the collection.
    function invoicePointer(storage, scope) {
        var name = 'posnic.invoice.pending.v1:' + scope;
        function validate(saved) {
            var id = saved?.request_id;
            if (typeof id !== 'string' || id.length > 96 ||
                !/^(?:counter-\d+(-\d+){3}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(id) ||
                typeof saved.register_id !== 'string') throw new Error('Invalid invoice payment pointer');
            return saved;
        }
        function read() {
            var raw = storage.getItem(name);
            return raw === null ? null : validate(JSON.parse(raw));
        }
        return {
            read: read,
            save: function (attempt) {
                var raw = JSON.stringify(validate({ request_id: attempt.key, register_id: attempt.session }));
                if (read()) throw new Error('Invoice payment awaiting confirmation');
                storage.setItem(name, raw);
                if (storage.getItem(name) !== raw) throw new Error('Invoice payment pointer unavailable');
            },
            clear: function (attempt) {
                var saved = read();
                if (saved && saved.request_id === attempt.key && saved.register_id === attempt.session) {
                    storage.removeItem(name);
                }
            }
        };
    }
    if (typeof module === 'object' && module.exports) module.exports = { create: create, invoicePointer: invoicePointer };
    else root.PosnicOrderJournal = { create: create, invoicePointer: invoicePointer };
})(typeof window === 'undefined' ? globalThis : window);
