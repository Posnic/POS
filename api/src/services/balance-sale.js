'use strict';

const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const { collection } = require('./sale-collection');
const projection = require('./balance-projection');
const savedSaleInput = require('./saved-sale-input');

function supported(sale) {
  return !sale.is_deleted && !sale.balance_collection_id && !sale.payment_correction_pending &&
    !sale.paid_bill_corrections?.length && !sale.captain_payment_plan && !sale.extension_stock_operation &&
    !sale.table_id && !sale.table_number && !sale.kitchen_required && !sale.outlet_id &&
    !sale.source_quote_id && !sale.source_invoice_id && !sale.items_return?.length &&
    !sale.tip_amount && !sale.coupon_code && !sale.loyalty_redeem_points && !sale.wallet_amount &&
    !sale.charges?.length && !sale.customer_creation_pending && String(sale.partial_check) === 'true' &&
    ObjectId.isValid(String(sale.customer_id)) && Number.isFinite(sale.payment_pending) &&
    Number.isFinite(sale.sales_total) && Number.isFinite(sale.partial_balance) &&
    Array.isArray(sale.items) && sale.items.length && sale.items.length <= 100 &&
    sale.items.every(line => !line.return && !line.modifiers?.length &&
      ObjectId.isValid(String(line.item_id)) && line.item_quantity > 0);
}

function compatibleCurrency(sale, scope) {
  const bill = require('../helpers/receipt-currency')(sale);
  const branch = require('../utils/currency').policy(scope.branchSettings);
  return bill.currencyDigits === 2 && branch.currencyDigits === 2 &&
    (!bill.currencyCode || bill.currencyCode === branch.currencyCode);
}

// Visibility only. Review and settlement still verify uniqueness, the customer
// ledger, original drawer, current tender options and the exact revision.
function canReview(sale, scope) {
  return ['Add', 'Edit'].includes(sale.sale_process) && sale.payment_status !== 'Paid' &&
    !scope.registerUnavailable && String(sale.cashregister_id || '') === (scope.register?.id || '') &&
    supported(sale) && compatibleCurrency(sale, scope) &&
    projection.outstanding(sale.sales_total, sale.partial_balance, sale.payment_pending) !== null;
}

async function reviewOrSettle(db, scope, input, settle, processSale) {
  const key = input?.idempotencyKey;
  const number = input?.sale_number;
  const manual = settle && input?.multi_payment !== undefined;
  const fail = (status, message, definite = false) => ({ status, body: {
    type: 'error', message,
    ...(settle && definite ? { data: { submission_outcome: 'not_saved', request_id: key } } : {}),
  } });
  if (typeof number !== 'string' || !number.trim() || number.length > 128 ||
      (settle && (typeof key !== 'string' || !key.trim() || key.length > 128 ||
        typeof input.settle_balance !== 'string' || !/^[a-f0-9]{24}$/.test(input.settle_balance) ||
        typeof input.revision !== 'string' || !Number.isFinite(input.sales_total))))
    return fail(422, 'Check the receipt number.');
  const where = {
    branch_id: new ObjectId(scope.branchId), license: new ObjectId(scope.licenseId),
    sales_id: number.trim(), ...(settle ? { _id: new ObjectId(input.settle_balance) } : {}),
  };
  const sales = db.collection('sales');
  const matches = await sales.find(where).limit(2).toArray();
  if (matches.length !== 1 || matches[0].is_deleted)
    return fail(404, 'No unique sale found here. Check the receipt number and branch.');
  const sale = matches[0];
  const id = String(sale._id);
  const receipt = settle && fingerprint({ actor: String(scope.userId), request: key, sale: id,
    register: input.register_id || '', revision: input.revision, amount: input.sales_total,
    ...(manual ? { payments: input.multi_payment } : {}) });
  const request = settle && fingerprint({ sale: id, request: key });
  const history = Array.isArray(sale.balance_installments) ? sale.balance_installments : [];
  const prior = settle && history.find(row => row.request === request);
  const partial = settle && input.revision.startsWith('part:');
  const success = (review = false) => ({ status: 200, body: {
    type: 'success', message: review ? 'Payment saved. Check the ledger and register before continuing.' :
      partial ? 'Partial payment saved.' : 'Balance paid.',
    data: { _id: id, ...(review ? { collection_review_required: true } : {}) },
  } });
  // Only the original request can confirm an interrupted collection.
  const recover = async bill => {
    try {
      const original = { ...input, revision: input.revision.replace(/^(manual|part):/, '') };
      const saved = partial && bill.balance_installments?.find(row => row.receipt === receipt);
      if (partial && !saved) return success(true);
      // A later collection owns the current ledger. Confirm this earlier
      // receipt without ever restoring an older balance.
      if (saved && (bill.balance_collection_id || bill.balance_installments.at(-1) !== saved ||
          bill.payment_pending !== saved.remaining)) {
        const answer = success();
        answer.body.data.balance_changed = true;
        answer.body.message = 'Payment already saved. Reopen the receipt to check the latest balance.';
        return answer;
      }
      return success(!await projection.recover(db, scope, bill, original, saved?.remaining));
    } catch {
      // The payment is saved even if reconciliation is unavailable.
      return success(true);
    }
  };
  if (prior && prior.receipt !== receipt)
    return fail(409, 'This payment was already recorded. Check the original receipt.');
  if (settle && (sale.balance_collection_id === receipt || prior)) return recover(sale);
  const changed = () => fail(409, 'This bill changed or has been paid. Check any cash already received.', true);
  if (scope.registerUnavailable || input.register_id !== scope.register?.id ||
      String(sale.cashregister_id || '') !== (scope.register?.id || ''))
    return fail(409, 'Check this bill on the original register.', true);
  if (sale.payment_status === 'Paid' || sale.payment_pending === 0)
    return fail(409, 'This bill is already paid. Do not collect again.', true);
  if (!supported(sale) || !compatibleCurrency(sale, scope)) return fail(409, 'Review this bill in Classic before taking payment.', true);
  const due = projection.outstanding(sale.sales_total, sale.partial_balance, sale.payment_pending);
  if (due === null || (settle && (partial ? input.sales_total <= 0 || input.sales_total >= due ||
      Math.round(input.sales_total * 100) / 100 !== input.sales_total :
      input.sales_total !== due))) return changed();
  // Check availability only after recognizing a committed retry. A method
  // disabled since the first attempt must not prevent receipt recovery.
  const methods = scope.manualMethods || [];
  const amount = partial ? input.sales_total : due;
  const payments = manual ? input.multi_payment : { Cash: amount };
  const names = Object.keys(payments || {});
  if (manual && (!names.some(name => methods.includes(name)) ||
      names.some(name => name !== 'Cash' && !methods.includes(name))))
    return fail(409, 'Payment methods changed. Check the payments already received.', true);
  const payload = {
    ...savedSaleInput(sale, scope), sales_total: sale.sales_total, payment_mode: names.join(', '),
    // The ledger compare-and-set must still see the unmodified saved value.
    collect_balance: sale.payment_pending, partial_balance: amount, partial_check: 'true', multi_payment: payments,
  };
  if (!collection(sale, payload, sale.sales_total)) return changed();
  const rows = await projection.read(db, scope, sale);
  if (!rows || rows.ledger.pending !== sale.payment_pending || (history.length && rows.entry &&
      !require('node:util').isDeepStrictEqual(rows.entry.multi_payment, sale.multi_payment)))
    return fail(409, 'Check the customer balance and register before collecting payment.', true);
  const revision = projection.revision(sale, rows, scope);
  // Older servers only understand cash. A manual submission must never
  // match their cash-only review, including after a rollback and reload.
  const manualRevision = 'manual:' + revision;
  const partialRevision = 'part:' + revision;
  if (settle && input.revision !== (partial ? partialRevision : manual ? manualRevision : revision)) return changed();
  if (!settle) {
    return { status: 200, body: {
      id, number: sale.sales_id, revision, customer: sale.customer_name, total: sale.sales_total,
      paid: sale.partial_balance, due, partialRevision,
      ...(methods.length ? { manualMethods: methods, manualRevision } : {}),
      items: sale.items.map(line => ({ name: line.item_name, quantity: line.item_quantity, unit: line.item_unit })),
    } };
  }
  const installment = partial ? {
    request, amount, remaining: (Math.round(due * 100) - Math.round(amount * 100)) / 100, methods: payments,
  } : undefined;
  const result = await processSale(payload, id, 'Edit', scope, {
    balanceCash: { snapshot: sale, receipt, rows, installment },
  });
  if (result.status && !result.data?.collection_review_required && !result.data?.register_review_required)
    return success();
  const after = await sales.findOne(where);
  if (!after) return fail(409, 'Payment status unknown. Check the original bill.');
  if (after.balance_collection_id === receipt || after.balance_installments?.some(row => row.receipt === receipt))
    return recover(after);
  if (result.status) return success(true);
  return changed();
}

module.exports = { reviewOrSettle, canReview };
