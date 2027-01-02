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
async function plan(req, entry, sale, minor, currentReview) {
  const p = entry.sale.payment;
  if (cashOnly(p)) return null;
  const c = await require('./mobile-pos').context(req);
  if (
    c.branch.cash_register_enable !== false ||
    !refundable(p) ||
    entry.ack?.payment?.reference !== p.reference ||
    entry.ack.payment.status !== 'verified' ||
    c.config.gateway?.id !== p.gatewayId ||
    entry.sale.currency !== 'INR'
  )
    fail('Check the original payment account at the till.', 409);
  const previous = await req.db
    .collection('mobile_return_reviews')
    .find({
      journal: entry._id,
      ...(currentReview ? { _id: { $ne: currentReview } } : {}),
      state: { $in: ['complete', 'processing', 'settling', 'exchanging'] },
    })
    .toArray();
  if (previous.some((review) => review.device !== req.handsetDevice))
    fail('Reconcile the original receipt and previous refunds at the till.', 409);
  const balances = reconcile(entry, sale, previous);
  await verifyLinkedBills(req, entry, previous);
  return allocate(p, minor, balances);
}

function allocate(p, minor, { paid, upi, cashPaid, remaining, cashLeft }) {
  if (!Number.isSafeInteger(minor) || minor <= 0 || minor > remaining + cashLeft)
    fail('Reconcile the original receipt and previous refunds at the till.', 409);
  const digital = Math.min(remaining, minor);
  return {
    paymentId: p.reference,
    gatewayId: p.gatewayId,
    digital,
    cash: minor - digital,
    paid,
    upi,
    cashPaid,
  };
}

function reconcile(entry, sale, previous) {
  const p = entry.sale.payment;
  const refuse = () =>
    fail('Reconcile the original receipt and previous refunds at the till.', 409);
  const valid = (n) => Number.isSafeInteger(n) && n >= 0;
  const asMinor = (v) => {
    if (!Number.isFinite(v) || v < 0 || Math.abs(v * 100 - Math.round(v * 100)) > 1e-6) refuse();
    const n = Math.round(v * 100);
    if (!valid(n)) refuse();
    return n;
  };
  const split = p.method === 'split';
  const paid = entry.sale.total;
  const upi = split ? p.upiAmount : paid;
  const cashPaid = split ? p.cashAmount : 0;
  if (
    !valid(paid) ||
    !valid(upi) ||
    !upi ||
    !valid(cashPaid) ||
    (split && !cashPaid) ||
    upi + cashPaid !== paid ||
    asMinor(sale.paid_amount) !== paid ||
    String(sale._id) !== String(entry.serverId) ||
    sale.billing_transaction_id !== 'mobile:' + entry._id ||
    sale.payment_description !== 'Razorpay UPI: ' + p.reference ||
    sale.payment_mode !== (split ? 'Multiple' : 'Upi') ||
    (split
      ? !sale.multi_payment ||
        Object.keys(sale.multi_payment).length !== 2 ||
        asMinor(sale.multi_payment.Cash) !== cashPaid ||
        asMinor(sale.multi_payment.Upi) !== upi
      : (sale.multi_payment != null &&
          !(Array.isArray(sale.multi_payment) && sale.multi_payment.length === 0)) ||
        p.cashAmount !== undefined ||
        p.upiAmount !== undefined)
  )
    refuse();
  const history = sale.return_refund_transactions ?? [];
  const returns = sale.items_return ?? [];
  if (!Array.isArray(history) || !Array.isArray(returns) || history.length !== returns.length)
    refuse();
  if (previous.length !== history.length) refuse();
  const byReview = new Map(previous.map((r) => [String(r._id), r]));
  const seenReturns = new Set(),
    seenRefunds = new Set();
  let remaining = upi,
    cashLeft = cashPaid;
  for (const [index, t] of history.entries()) {
    const r = byReview.get(t?.mobile_review_id);
    const o = r?.outcome,
      transfer = r?.transfer;
    if (
      !r ||
      r.journal !== entry._id ||
      r.state !== 'complete' ||
      !o ||
      !transfer ||
      o.status !== 'processed' ||
      ['license', 'branchId', 'userId'].some((k) => !r[k] || String(r[k]) !== String(entry[k])) ||
      !t.return_id ||
      t.return_id !== returns[index]?.returnArray?.returnId ||
      seenReturns.has(t.return_id) ||
      t.return_id !== o.returnId ||
      o.review !== String(r._id) ||
      transfer.paid !== paid ||
      transfer.upi !== upi ||
      transfer.cashPaid !== cashPaid ||
      transfer.paymentId !== p.reference ||
      transfer.gatewayId !== p.gatewayId ||
      o.amount !== asMinor(t.amount) ||
      !require('./mobile-cash-recovery').recordedRefund(
        sale,
        entry,
        o.review,
        o.amount,
        null,
        entry
      ) ||
      o.amount !== asMinor(r.amount) ||
      !o.amount ||
      !valid(o.cash) ||
      !valid(o.digital) ||
      o.cash + o.digital !== o.amount ||
      o.digital !== transfer.digital ||
      o.cash !== transfer.cash ||
      o.digital !== Math.min(remaining, o.amount) ||
      o.cash > cashLeft ||
      (o.digital
        ? !/^rfnd_[a-zA-Z0-9]+$/.test(r.refundId) ||
          r.refundId !== o.reference ||
          seenRefunds.has(r.refundId)
        : r.refundId || o.reference)
    )
      refuse();
    byReview.delete(t.mobile_review_id);
    seenReturns.add(t.return_id);
    if (o.digital) seenRefunds.add(r.refundId);
    remaining -= o.digital;
    cashLeft -= o.cash;
  }
  if (byReview.size) refuse();
  return { paid, upi, cashPaid, remaining, cashLeft };
}

// A later refund cannot proceed on the original sale while a linked
// replacement is disputed, even if the original provider payout was recorded.
async function verifyLinkedBills(req, entry, reviews) {
  for (const review of reviews) {
    if (!review.outcome?.replacement) continue;
    await require('./mobile-exchanges').verifyReplacement(
      req,
      review,
      entry.sale.receipt,
      entry.sale.currency
    );
  }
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
