'use strict';

const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const Money = require('../utils/currency');
const saleRegisterReview = require('./sale-register-review');
const heldStock = require('./held-stock');
const { visibilityStages } = require('./parked-sales');

function transferable(sale, branch, register) {
  const total = sale.sales_total;
  return sale.sale_process === 'Hold' && sale.payment_status === 'Unpaid' &&
    !sale.hold_settlement_id && !sale.is_deleted &&
    (!sale.cashregister_id || String(sale.cashregister_id) === register?.id) &&
    !sale.table_id && !sale.table_number && !sale.captain_payment_plan &&
    !sale.payment_correction_pending && !sale.kitchen_required && !sale.extension_stock_operation &&
    !sale.outlet_id && !sale.source_quote_id && !sale.source_invoice_id &&
    !sale.tip_amount && !sale.wallet_amount && !sale.loyalty_redeem_points &&
    !sale.coupon_code && !sale.charges?.length && !sale.customer_creation_pending &&
    !sale.partial_balance && !sale.paid_amount && !sale.payment_mode &&
    !Object.keys(sale.multi_payment || {}).length && !sale.items_return?.length &&
    Number.isFinite(total) && total > 0 && sale.payment_pending === total &&
    Money.fromMinor(Money.toMinor(total, branch), branch) === total &&
    Array.isArray(sale.items) && sale.items.length > 0 && sale.items.length <= 100 &&
    sale.items.every(item => !item.return && !item.modifiers?.length &&
      item.item_quantity > 0 && ObjectId.isValid(String(item.item_id)));
}

async function reviewOrSettle(db, scope, input, settle, processSale) {
  const id = input?.settle_hold;
  const key = input?.idempotencyKey;
  const quantities = input?.quantities;
  const editing = quantities !== undefined;
  if (editing && (!Array.isArray(quantities) || !quantities.length || quantities.length > 100 ||
      quantities.some(q => !Number.isFinite(q) || q <= 0 || q > 100000 || Number(q.toFixed(3)) !== q) ||
      (settle && (typeof input.pricing !== 'string' || !/^[0-9a-f]{64}$/.test(input.pricing)))))
    return { status: 422, body: { message: 'Check the quantities and review this sale again.' } };
  let recovering = false;
  const fail = (status, message, release = false) => ({
    status, body: { type: 'error', message, ...(release && !recovering ? {
      data: { submission_outcome: 'not_saved', request_id: key },
    } : {}) },
  });
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id) ||
      (settle && (typeof key !== 'string' || !key.trim() || key.length > 128 ||
        typeof input.revision !== 'string' || !Number.isFinite(input.sales_total))))
    return fail(422, 'Check the held sale.');
  const where = {
    _id: new ObjectId(id), license: new ObjectId(scope.licenseId), branch_id: new ObjectId(scope.branchId),
  };
  const sales = db.collection('sales');
  const receipt = settle && fingerprint({
    ...(input.register_id ? { register: input.register_id } : {}),
    actor: String(scope.userId), request: key, sale: id, revision: input.revision, total: input.sales_total,
    ...(editing ? { quantities, pricing: input.pricing } : {}),
  });
  const success = (review = false, duplicate = false) => ({ status: 200, body: {
    type: 'success', data: {
      _id: id, sale_number: sale.sales_id, print: scope.branchSettings?.printall || false,
      ...(duplicate ? { duplicate: true } : {}),
      ...(review ? { register_review_required: true } : {}),
    },
    message: 'Sale paid.',
  } });
  const replay = async saved => {
    if (saved.hold_edit_pending) {
      try {
        const review = await require('./held-payment-completion').finish(db, scope, id, receipt);
        return success(review, true);
      } catch {
        return fail(503, 'Payment recorded. Retry the same sale to finish the stock and register updates.');
      }
    }
    try {
      await require('./held-payment-completion').release(db, saved, receipt);
    } catch {
      return fail(503, 'Payment recorded. Retry the same sale to finish synchronization.');
    }
    const wrongDrawer = String(saved.cashregister_id || '') !== String(input.register_id || '');
    const review = wrongDrawer || await saleRegisterReview(saved, scope.branchId, scope.licenseId, {
      db, heldCash: input.sales_total,
    });
    return success(review, true);
  };
  const sale = await sales.findOne(where);
  if (!sale) return fail(404, 'Held sale unavailable.');
  if (settle && sale.hold_settlement_id === receipt) return replay(sale);
  recovering = !!sale.hold_edit_pending;
  const pending = () => fail(503, 'Hold edit unconfirmed. Retry the same payment on the original till.');
  if (sale.hold_edit_pending && (!editing || !settle || sale.hold_edit_pending.receipt !== receipt))
    return pending();
  const changed = () => fail(409, 'Hold changed or already settled. Check the sale and any cash received before trying again.', true);
  if (sale.sale_process !== 'Hold' || sale.payment_status !== 'Unpaid' || sale.is_deleted) return changed();
  if (scope.registerUnavailable || input.register_id !== scope.register?.id) {
    if (recovering) return pending();
    const refusal = fail(409, 'Register changed. Check any cash already received.', true);
    refusal.body.data.code = 'register_unavailable';
    return refusal;
  }
  const visible = await sales.aggregate([{ $match: where }, ...visibilityStages(), { $project: { _id: 1 } }]).toArray();
  if (!visible.length) return changed();

  // Snapshot the issuing database document, including nested line IDs and dates.
  // The atomic save below compares the same document that was reviewed.
  const cancellation = sale.hold_cancellation;
  if (cancellation && (settle || editing || cancellation.state !== 'releasing')) return changed();
  const original = { ...sale };
  delete original.hold_edit_pending;
  if (recovering) {
    // A process stop can leave a short captain lease on the original
    // snapshot. The write path still has to acquire it after expiry.
    delete original.captain_edit_token;
    delete original.captain_edit_until;
  }
  const revision = cancellation?.revision || fingerprint({ snapshot: JSON.stringify(original) });
  // Recheck the original assignment on both review and confirmation. Never
  // transfer credit to the resuming cashier or a reused staff code.
  const team = scope.branchSettings?.sales_team_enable === true;
  const seller = sale.salesperson_credit;
  let validSeller = !seller?.id;
  if (team) {
    try {
      const current = await require('./sales-team').credit(db, scope, seller?.code || '', sale, false);
      validSeller = current.id === (seller?.id || '');
    } catch (error) {
      if (!error.status) throw error;
      validSeller = false;
    }
  }
  const attribution = team && seller?.id ? { salesperson: seller.name } : {};
  const eligible = !cancellation && validSeller && transferable(sale, scope.branchSettings, scope.register) &&
    !await db.collection('transaction').findOne({ license: where.license, sale_id: sale._id }, { projection: { _id: 1 } });
  if (!settle && !editing) {
    const policy = eligible && heldStock.trackingPolicy(sale.items);
    let trackingChanged = false;
    if (policy?.size) {
      const items = await db.collection('items').find({
        _id: { $in: [...policy.keys()].map(id => new ObjectId(id)) },
        license: where.license, 'branch_access.branch_id': where.branch_id,
      }, { projection: { track_inventory: 1 } }).toArray();
      trackingChanged = items.length !== policy.size ||
        items.some(item => policy.get(String(item._id)) !== heldStock.tracked(item));
    }
    return { status: 200, body: {
      ...(cancellation ? { cancelling: true } : {}),
      ...(scope.canCancelHold && (cancellation || (eligible && !trackingChanged)) &&
        await require('./hold-cancellation').proof(db, sale, revision, scope) ? { canCancel: true } : {}),
      id, revision, eligible: eligible && !trackingChanged, ...(trackingChanged ? { trackingChanged } : {}),
      ...attribution, number: sale.sales_id, customer: sale.customer_name, total: sale.sales_total,
      items: (sale.items || []).map(item => ({
        item_name: item.item_name, item_quantity: item.item_quantity, item_unit: item.item_unit,
        total_amount: item.total_amount, whole: item.unit_conversion?.whole_units === true,
      })),
    } };
  }
  if (!eligible || input.revision !== revision || (!editing && input.sales_total !== sale.sales_total)) return changed();
  if (editing && (quantities.length !== sale.items.length || sale.items.some((line, i) =>
    line.unit_conversion?.whole_units === true && !Number.isInteger(quantities[i]))))
    return fail(422, 'Check the quantities for each unit.', settle);

  const payload = require('./saved-sale-input')(sale, scope, quantities);
  if (!settle) {
    const quote = await processSale(payload, id, 'Edit', scope, { preview: true, heldCash: {} });
    if (['held_tracking_changed', 'held_stock_shortage'].includes(quote.data?.code)) return fail(409, quote.message);
    const amount = quote.data?.header?.salesTotalForDoc;
    if (!quote.status || !Number.isFinite(amount) || amount <= 0 ||
        quote.data.items?.length !== quantities.length)
      return fail(422, 'Unable to price these quantities. Check the sale in Classic.');
    return { status: 200, body: {
      id, revision, eligible, ...attribution, number: sale.sales_id, customer: sale.customer_name, total: amount,
      pricing: fingerprint(quote.data), quantities,
      items: quote.data.items.map((item, i) => ({
        item_name: item.name, item_quantity: item.quantity, item_unit: sale.items[i].item_unit,
        whole: sale.items[i].unit_conversion?.whole_units === true, total_amount: item.total,
      })),
    } };
  }
  const total = input.sales_total;
  Object.assign(payload, { sales_total: total, payment_mode: 'Cash', multi_payment: { Cash: total } });
  // Preserve only the fields used by the signed-in cashier's retry.
  // Never retain arbitrary client fields or approval credentials.
  const recovery = scope.deviceId && {
    actor: String(scope.userId), device: scope.deviceId,
    request: { settle_hold: id, revision, idempotencyKey: key, sales_total: total,
      sale_number: sale.sales_id, attemptedAt: sale.hold_edit_pending?.recovery?.request?.attemptedAt || Date.now(),
      ...(editing ? { quantities, pricing: input.pricing } : {}),
      ...(scope.register ? { register_id: scope.register.id } : {}),
      items: sale.items.map((line, i) => ({
        item_name: line.item_name, item_quantity: editing ? quantities[i] : line.item_quantity,
      })),
    },
  };
  const result = await processSale(payload, id, 'Edit', scope, {
    heldCash: { total, receipt, recovery, snapshot: sale, pricing: editing ? input.pricing : undefined },
  });
  if (result.status) return success(result.data?.register_review_required);
  // A competing confirmation can win after the first read. Resolve by the
  // exact actor and request identity, never by the amount alone.
  const after = await sales.findOne(where);
  if (after?.hold_settlement_id === receipt) return replay(after);
  if (after?.hold_edit_pending) return pending();
  if (!after) return fail(409, 'Payment status unknown. Check this sale.');
  if (after.sale_process !== 'Hold' || after.payment_status !== 'Unpaid') return changed();
  if (['held_tracking_changed', 'held_stock_shortage'].includes(result.data?.code))
    return { status: 409, body: { type: 'error', message: result.message,
      data: { submission_outcome: 'not_saved', request_id: key, code: result.data.code } } };
  return fail(409, 'Unable to settle this hold. Review the items and price in Classic.', true);
}

module.exports = { reviewOrSettle };
