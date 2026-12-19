'use strict';

const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const { collection } = require('./sale-collection');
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

async function reviewOrSettle(db, scope, input, settle, processSale) {
  const key = input?.idempotencyKey;
  const number = input?.sale_number;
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
    register: input.register_id || '', revision: input.revision, amount: input.sales_total });
  const success = (review = false) => ({ status: 200, body: {
    type: 'success', message: review ? 'Payment saved. Check the ledger and register before continuing.' : 'Balance paid.',
    data: { _id: id, ...(review ? { collection_review_required: true } : {}) },
  } });
  // Only the original request can confirm an interrupted collection.
  if (settle && sale.balance_collection_id === receipt) return success(true);
  const changed = () => fail(409, 'This bill changed or has been paid. Check any cash already received.', true);
  if (scope.registerUnavailable || input.register_id !== scope.register?.id ||
      String(sale.cashregister_id || '') !== (scope.register?.id || ''))
    return fail(409, 'Check this bill on the original register.', true);
  const revision = fingerprint({ snapshot: JSON.stringify(sale) });
  if (settle && (input.revision !== revision || input.sales_total !== sale.payment_pending)) return changed();
  if (sale.payment_status === 'Paid' || sale.payment_pending === 0)
    return fail(409, 'This bill is already paid. Do not collect again.', true);
  if (!supported(sale)) return fail(409, 'Review this bill in Classic before taking payment.', true);
  const due = sale.payment_pending;
  const payload = {
    ...savedSaleInput(sale, scope), sales_total: sale.sales_total, payment_mode: 'Cash',
    collect_balance: due, partial_balance: due, partial_check: 'true', multi_payment: { Cash: due },
  };
  if (!collection(sale, payload, sale.sales_total)) return changed();
  if (!settle) {
    const ledger = await db.collection('transaction').find({
      branch_id: where.branch_id, license: where.license, sale_id: sale._id,
      customer_id: new ObjectId(sale.customer_id), type: 'out',
    }).limit(2).toArray();
    if (ledger.length !== 1 || ledger[0].pending !== due)
      return fail(409, 'Check the customer balance before collecting payment.');
    return { status: 200, body: {
      id, number: sale.sales_id, revision, customer: sale.customer_name, total: sale.sales_total,
      paid: sale.partial_balance, due,
      items: sale.items.map(line => ({ name: line.item_name, quantity: line.item_quantity, unit: line.item_unit })),
    } };
  }
  const result = await processSale(payload, id, 'Edit', scope, { balanceCash: { snapshot: sale, receipt } });
  if (result.status) return success(result.data?.collection_review_required || result.data?.register_review_required);
  const after = await sales.findOne(where);
  if (!after) return fail(409, 'Payment status unknown. Check the original bill.');
  if (after.balance_collection_id === receipt) return success(true);
  return changed();
}

module.exports = { reviewOrSettle };
