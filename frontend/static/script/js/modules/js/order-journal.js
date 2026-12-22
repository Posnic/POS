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
            delete result.refundApproval;
            delete result.discountApproval;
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
            if (entry.version !== 1 || entry.owner !== scope || entry.id !== id ||
                entry.payload.idempotencyKey !== id || !['pending', 'confirmed', 'rejected'].includes(entry.state)) {
                throw new Error(t('lang_submission_unreadable', 'The saved order could not be read.'));
            }
            return entry;
        }
        // Only the object returned by the first save represents a new attempt.
        // A replay, including recovery after restart, may have an earlier request in flight.
        var firstAttempts = new WeakSet();
        function save(payload) {
            var scope = owner(), id = payload && payload.idempotencyKey;
            if (typeof id !== 'string' || !id.trim()) throw new Error(t('lang_submission_id_required', 'An order request ID is required.'));
            var clean = body(payload), existing = read(scope, id);
            if (existing) {
                if (JSON.stringify(canonical(existing.payload)) !== JSON.stringify(canonical(clean))) {
                    throw new Error(t('lang_submission_resolve_first', 'Resolve the previous submission before sending changes.'));
                }
                if (existing.state === 'pending' && clean.modern_stock_review === true && !existing.replayed) {
                    // A delayed first response must also see that another tab started recovery.
                    existing.replayed = true;
                    storage.setItem(key(scope, id), JSON.stringify(existing));
                }
                return existing;
            }
            var entry = { version: 1, owner: scope, id: id, state: 'pending', createdAt: Date.now(), payload: clean };
            storage.setItem(key(scope, id), JSON.stringify(entry));
            firstAttempts.add(entry);
            return entry;
        }
        function pending() {
            var scope = owner(), starts = prefix + scope + ':', entries = [];
            for (var index = 0; index < storage.length; index++) {
                var name = storage.key(index);
                if (!name || !name.startsWith(starts)) continue;
                var entry = read(scope, decodeURIComponent(name.slice(starts.length)));
                if (entry && entry.state === 'pending') entries.push(entry);
            }
            return entries.sort(function (a, b) { return a.createdAt - b.createdAt; });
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
            if (!entry || !response || response.type !== 'error' || !outcome || outcome.request_id !== entry.id) return false;
            if (outcome.code === 'stock_shortage') {
                if (outcome.submission_outcome !== 'attempt_refused' || !firstAttempts.has(entry) ||
                    entry.payload.modern_stock_review !== true) return false;
            } else if (outcome.submission_outcome !== 'not_saved') return false;
            var scope = owner();
            if (scope !== entry.owner) throw new Error(t('lang_submission_sign_in', 'Sign in before saving an order.'));
            var saved = read(scope, entry.id);
            if (!saved || saved.state !== 'pending') return false;
            if (outcome.code === 'stock_shortage' && saved.replayed) return false;
            // Retain the rejected payload for diagnosis; never call it a sale.
            saved.state = 'rejected'; saved.rejection = response.message;
            storage.setItem(key(scope, entry.id), JSON.stringify(saved));
            return true;
        }
        function matchesExchange(payload, data) {
            if (data && data.return_only === true) {
                var method = payload.exchangeReturn.method, pair = payload.exchangeSplit;
                if (method === 'Card' || method === 'Cash, Card') {
                    var review = data.terminal;
                    if (!review || !!pair !== (method === 'Cash, Card') || !!data.allocation !== !!pair ||
                        (pair && (!pair.card || data.allocation.Card !== pair.refund.Card || data.allocation.Cash !== pair.refund.Cash)) ||
                        review.refundCard !== (pair ? pair.refund.Card : payload.exchangeCredit) ||
                        review.paymentCard !== (pair ? pair.payment.Card : payload.sales_total) ||
                        review.refundCash !== (pair ? pair.refund.Cash : 0) ||
                        review.paymentCash !== (pair ? pair.payment.Cash : 0)) return false;
                } else if (data.terminal || !(method === 'Wallet' ?
                        !!payload.exchangeSplit?.wallet && !!data.allocation &&
                        data.allocation.Wallet === payload.exchangeSplit.refund.Wallet &&
                        data.allocation.Cash === payload.exchangeSplit.refund.Cash :
                        !pair && !data.allocation && (!method || method === 'Cash'))) return false;
                return !!payload.idempotencyKey && data.request_id === payload.idempotencyKey &&
                    data._id === payload.exchangeReturn.id && data.original_id === data._id && !!data.return_id &&
                    !!data.sale_number && data.sale_number === payload.originalNumber &&
                    Number.isFinite(payload.exchangeCredit) && payload.exchangeCredit > 0 && data.credit === payload.exchangeCredit;
            }
            var split = payload.exchangeSplit;
            var wallet = payload.exchangeReturn.method === 'Wallet';
            var card = split ? split.refund.Card > 0 || split.payment.Card > 0 : payload.exchangeReturn.method === 'Card';
            if (!data || !data._id || !data.return_id ||
                data.original_id !== payload.exchangeReturn.id || data.price !== payload.sales_total ||
                data.direction !== payload.direction || data.difference !== payload.difference ||
                (data.manualCard === true) !== card || ((card || split) && data.credit !== payload.exchangeCredit) ||
                !!data.split !== !!split || !!split !== (wallet || payload.exchangeReturn.method === 'Cash, Card')) return false;
            // These are stored payment keys, independent of the cashier's language.
            var amounts = wallet ? ['Cash', 'Wallet'] : ['Cash', 'Card'];
            return !split || ['refund', 'payment', 'cash', wallet ? 'wallet' : 'card'].every(function (key) {
                var fields = key === 'refund' || key === 'payment' ? amounts : ['direction', 'difference'];
                return data.split[key] && fields.every(function (field) {
                    return data.split[key][field] === split[key][field];
                });
            });
        }
        return { owns: function (entry) { return owner() === entry.owner; }, matchesExchange: matchesExchange, save: save, pending: pending, confirm: confirm, reject: reject };
    }
    if (typeof module === 'object' && module.exports) module.exports = { create: create };
    else root.PosnicOrderJournal = { create: create };
})(typeof window === 'undefined' ? globalThis : window);
