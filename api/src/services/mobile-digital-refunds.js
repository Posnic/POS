'use strict';
const { gateway } = require('./mobile-razorpay');
const { fail } = require('../utils/branch-access');

// Only the stored, validated method kinds determine the return destination.
// A card or bank reference is not an authorization to refund it in cash.
function cashOnly(payment) {
  return (
    payment.method === 'cash' ||
    (payment.method === 'multiple' &&
      Array.isArray(payment.rows) &&
      payment.rows.length >= 2 &&
      payment.rows.every(
        (r) =>
          r?.kind === 'cash' &&
          r.methodId === 'cash' &&
          r.label === 'Cash' &&
          Number.isSafeInteger(r.applied) &&
          r.applied > 0
      ))
  );
}
function refundable(payment) {
  return (
    cashOnly(payment) ||
    (['upi', 'split'].includes(payment.method) &&
      payment.status === 'verified' &&
      /^pay_[a-zA-Z0-9]+$/.test(payment.reference))
  );
}
async function plan(req, entry, sale, minor) {
  const p = entry.sale.payment;
  if (cashOnly(p)) return null;
  const c = await require('./mobile-pos').context(req);
  if (!refundable(p) || c.config.gateway?.id !== p.gatewayId || entry.sale.currency !== 'INR')
    fail('Check the original payment account at the till.', 409);
  const history = sale.return_refund_transactions || [];
  const previous = await req.db
    .collection('mobile_return_reviews')
    .find({
      journal: entry._id,
      state: { $in: ['complete', 'processing', 'settling', 'exchanging'] },
    })
    .toArray();
  if (
    previous.some((r) => r.state !== 'complete') ||
    history.length !== previous.length ||
    history.some((t) => !previous.some((r) => r.outcome.returnId === t.return_id))
  )
    fail('Check previous refunds before starting another.', 409);
  const already = previous.reduce((sum, r) => sum + r.outcome.digital, 0);
  const remaining = (p.method === 'split' ? p.upiAmount : entry.sale.total) - already;
  if (!Number.isSafeInteger(remaining) || remaining < 0) fail('Review the payment balance.', 409);
  const digital = Math.min(remaining, minor);
  return { paymentId: p.reference, gatewayId: p.gatewayId, digital, cash: minor - digital };
}

// A recorded return survives a timeout at the payment provider. Always retry the same
// merchant receipt and look up a lost response before attempting another submission.
async function settle(req, row, deps = {}) {
  const db = req.db.collection('mobile_return_reviews');
  const { paymentId, gatewayId, digital } = row.transfer;
  if (!digital) return row.outcome;
  const c = await require('./mobile-pos').context(req);
  const g = gateway(c.branch);
  if (!g || c.config.gateway?.id !== gatewayId || g.account.id !== gatewayId)
    fail('Check the original refund gateway.', 409);
  const payments = (deps.razorpay || g.client()).payments;
  const receipt = 'mobile_' + String(row._id);
  const query = { _id: row._id, state: 'settling' };
  const pending = { ...row.outcome, status: 'pending' };
  const claimed = await db.updateOne(
    { ...query, $or: [{ lease: { $exists: false } }, { lease: { $lt: new Date() } }] },
    { $set: { lease: new Date(Date.now() + 60000) } }
  );
  if (!claimed.modifiedCount) return pending;
  try {
    let refund;
    if (row.refundId) refund = await payments.fetchRefund(paymentId, row.refundId);
    else {
      const list = await payments.fetchMultipleRefund(paymentId, { count: 100 });
      if (!Array.isArray(list?.items)) return pending;
      refund = list.items.find((i) => i.receipt === receipt);
      if (!refund) {
        if (list.items.length >= 100) return pending;
        // An older unkeyed request might already have succeeded even when
        // the provider list is empty. Reconcile it, never issue a new POST.
        if (!row.refundKey) return { ...pending, status: 'review' };
        const payload = { amount: digital, receipt, speed: 'normal' };
        refund = deps.razorpay
          ? await payments.refund(paymentId, payload)
          : await g.refund(paymentId, payload, row.refundKey);
      }
    }
    if (
      !/^rfnd_[a-zA-Z0-9]+$/.test(refund?.id) ||
      refund.payment_id !== paymentId ||
      refund.currency !== 'INR' ||
      refund.amount !== digital ||
      refund.receipt !== receipt ||
      (row.refundId && refund.id !== row.refundId)
    )
      return pending;
    const reference = refund.id;
    if (refund.status !== 'processed') {
      await db.updateOne(query, { $set: { refundId: reference } });
      return { ...pending, status: refund.status === 'failed' ? 'review' : 'pending' };
    }
    const outcome = { ...row.outcome, status: 'processed', reference };
    await db.updateOne(query, {
      $set: { state: 'complete', refundId: reference, outcome, settled: new Date() },
    });
    return outcome;
  } catch {
    return pending;
  } finally {
    await db.updateOne({ _id: row._id }, { $unset: { lease: '' } });
  }
}
module.exports = { plan, settle, refundable, cashOnly };
