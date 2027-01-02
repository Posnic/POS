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

// Reserve the first lookup in the same write that makes settling visible.
// Otherwise a concurrent status check could consume that worker's turn.
function settlementLease() {
  return { leaseId: require('node:crypto').randomUUID(), lease: new Date(Date.now() + 60000) };
}

// Only the worker that persisted the transition to settling may submit.
// All later requests reconcile the original receipt, including legacy rows.
async function settle(req, row, deps = {}, initial) {
  const db = req.db.collection('mobile_return_reviews');
  const { paymentId, gatewayId, digital } = row.transfer;
  if (!digital) return row.outcome;
  const c = await require('./mobile-pos').context(req);
  const g = gateway(c.branch);
  if (!g || c.config.gateway?.id !== gatewayId || g.account.id !== gatewayId)
    fail('Check the original refund gateway.', 409);
  const payments = (deps.razorpay || g.client()).payments;
  const receipt = 'mobile_' + String(row._id);
  const reservation = initial || settlementLease();
  const { leaseId } = reservation;
  const query = {
    _id: row._id,
    state: 'settling',
    license: row.license,
    branchId: row.branchId,
    userId: row.userId,
    device: row.device,
    journal: row.journal,
    transfer: { $eq: row.transfer },
    outcome: { $eq: row.outcome },
    refundKey: row.refundKey ? { $eq: row.refundKey } : { $exists: false },
    refundId: row.refundId ? { $eq: row.refundId } : { $exists: false },
  };
  const owned = { ...query, leaseId, $expr: { $gt: ['$lease', '$$NOW'] } };
  const pending = { ...row.outcome, status: 'pending' };
  if (!initial) {
    const claimed = await db.updateOne(
      { ...query, $or: [{ lease: { $exists: false } }, { lease: { $lt: new Date() } }] },
      { $set: reservation }
    );
    if (!claimed.modifiedCount) return pending;
  }
  try {
    const { mayDispatch } = require('./mobile-returns');
    const authorized = async () => {
      const current = await db.findOne(owned);
      return current && mayDispatch(req, current);
    };
    if (!(await authorized())) return pending;
    let refund;
    if (row.refundId) refund = await payments.fetchRefund(paymentId, row.refundId);
    else {
      // A matching first page alone cannot prove the reference is unique.
      // Bound lookup work and never infer permission to pay from a paged list.
      const count = 100;
      let skip = 0;
      for (;;) {
        if (skip && !(await authorized())) return pending;
        const list = await payments.fetchMultipleRefund(paymentId, { count, skip });
        if (!Array.isArray(list?.items) || list.items.length > count) return pending;
        for (const item of list.items) {
          if (item?.receipt !== receipt) continue;
          if (refund) return { ...pending, status: 'review' };
          refund = item;
        }
        if (list.items.length < count) break;
        skip += count;
        if (skip >= 1000) return pending;
      }
      if (!refund) {
        if (skip) return pending;
        if (!row.refundKey) return { ...pending, status: 'review' };
        if (!initial || !(await authorized())) return pending;
        const started = await db.updateOne(
          { ...owned, submittedAt: { $exists: false } },
          { $currentDate: { submittedAt: true } },
          { writeConcern: { w: 'majority', j: true } }
        );
        if (started.modifiedCount !== 1) return pending;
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
    if (!(await authorized())) return pending;
    const reference = refund.id;
    if (refund.status !== 'processed') {
      const saved = await db.updateOne(owned, { $set: { refundId: reference } });
      if (!saved.matchedCount) return pending;
      return { ...pending, status: refund.status === 'failed' ? 'review' : 'pending' };
    }
    const outcome = { ...row.outcome, status: 'processed', reference };
    const saved = await db.updateOne(owned, {
      $set: { state: 'complete', refundId: reference, outcome, settled: new Date() },
    });
    return saved.matchedCount ? outcome : pending;
  } catch {
    return pending;
  } finally {
    await db.updateOne({ _id: row._id, leaseId }, { $unset: { lease: '', leaseId: '' } });
  }
}
module.exports = { plan, settle, settlementLease, refundable, cashOnly };
