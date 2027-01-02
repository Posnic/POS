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
async function plan(req, entry, sale, minor, currentReview, ledger = sale, reference) {
  const p = entry.sale.payment;
  if (cashOnly(p)) return null;
  const c = await require('./mobile-pos').context(req);
  if (
    c.branch.cash_register_enable !== false ||
    !refundable(p) ||
    !require('node:util').isDeepStrictEqual(entry.ack?.payment, p) ||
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
  if (
    previous.some(
      (review) =>
        review.device !== req.handsetDevice || (reference && review.refundId === reference)
    )
  )
    fail('Reconcile the original receipt and previous refunds at the till.', 409);
  const balances = reconcile(entry, sale, previous, ledger);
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

// Historical transfers can prove an existing posting, never authorize a new one.
// Require exactly the old shape or the complete current one. No partial upgrades.
function recordedTransfer(saved, expected) {
  const { paymentId, gatewayId, digital, cash } = expected;
  const { isDeepStrictEqual } = require('node:util');
  return (
    isDeepStrictEqual(saved, expected) ||
    isDeepStrictEqual(saved, { paymentId, gatewayId, digital, cash })
  );
}

function reconcile(entry, sale, previous, ledger) {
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
  const processed = [],
    allocations = [];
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
      o.providerFailed === true ||
      ['license', 'branchId', 'userId'].some((k) => !r[k] || String(r[k]) !== String(entry[k])) ||
      !t.return_id ||
      t.return_id !== returns[index]?.returnArray?.returnId ||
      seenReturns.has(t.return_id) ||
      t.return_id !== o.returnId ||
      o.review !== String(r._id) ||
      !recordedTransfer(transfer, {
        paymentId: p.reference,
        gatewayId: p.gatewayId,
        digital: o.digital,
        cash: o.cash,
        paid,
        upi,
        cashPaid,
      }) ||
      o.amount !== asMinor(t.amount) ||
      !require('./mobile-cash-recovery').recordedRefund(
        ledger,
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
    if (o.digital) {
      seenRefunds.add(r.refundId);
      processed.push({ returnId: o.returnId, reference: o.reference, digital: o.digital });
    }
    if (o.cash) allocations.push({ returnId: o.returnId, cash: o.cash });
    remaining -= o.digital;
    cashLeft -= o.cash;
  }
  if (byReview.size) refuse();
  return { paid, upi, cashPaid, remaining, cashLeft, processed, allocations };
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

// Rebuild the approved allocation from the original payment and the ledger
// immediately before this return. Never accept a detached settlement row.
async function matchesPosting(req, row, reference = row.refundId, replacementDraft = null) {
  const c = await require('./mobile-pos').context(req);
  const returns = require('./mobile-returns');
  const scope = { license: c.license, branchId: c.branchId, userId: c.userId };
  if (
    !returns.eligible(req.user, c.branch) ||
    row.device !== req.handsetDevice ||
    Object.keys(scope).some((key) => String(scope[key]) !== String(row[key])) ||
    row.outcome?.review !== String(row._id) ||
    row.outcome.digital !== row.transfer.digital ||
    row.outcome.cash !== row.transfer.cash ||
    row.outcome.amount !== row.transfer.digital + row.transfer.cash ||
    row.amount !== row.outcome.amount / 100
  )
    return false;
  const entry = await req.db.collection('mobile_sales').findOne({ ...scope, _id: row.journal });
  if (!returns.ownsPayment(req, c, entry)) return false;
  const { outcome } = row;
  if (replacementDraft) {
    // No replacement bill exists yet. Bind the reviewed draft to the original
    // handset sale before writing a second invoice or moving its stock.
    if (
      replacementDraft.exchangeFor !== entry.sale.receipt ||
      replacementDraft.sale?.currency !== entry.sale.currency ||
      replacementDraft.sale?.receipt !== 'EX-' + outcome.review ||
      !Array.isArray(replacementDraft.lines) ||
      !require('node:util').isDeepStrictEqual(
        outcome.replacement,
        require('./mobile-exchanges').describe(replacementDraft)
      )
    )
      return false;
  } else if (outcome.replacement) {
    await require('./mobile-exchanges').verifyReplacement(
      req,
      row,
      entry.sale.receipt,
      entry.sale.currency
    );
  }
  const bill = await req.db.collection('sales').findOne({
    _id: entry.serverId,
    license: c.license,
    branch_id: c.branchId,
    user_id: c.userId,
    payment_status: 'Paid',
    cashregister_id: { $exists: false },
    payment_correction_pending: { $exists: false },
    refund_reconciliation_pending: { $exists: false },
    return_refund_lock: { $exists: false },
  });
  const tx = bill?.return_refund_transactions?.at(-1);
  const detail = bill?.items_return?.at(-1)?.returnArray;
  if (
    !tx ||
    !detail ||
    !require('./mobile-cash-recovery').recordedRefund(
      bill,
      entry,
      String(row._id),
      row.outcome.amount,
      null,
      entry
    ) ||
    tx.mobile_review_id !== String(row._id) ||
    tx.return_id !== row.outcome.returnId ||
    detail.returnId !== tx.return_id ||
    tx.amount !== row.amount ||
    detail.itemsTotalAmount !== row.amount
  )
    return false;
  const before = {
    ...bill,
    return_refund_transactions: bill.return_refund_transactions.slice(0, -1),
    items_return: bill.items_return.slice(0, -1),
  };
  const expected = await plan(req, entry, before, row.outcome.amount, row._id, bill, reference);
  return !!expected && recordedTransfer(row.transfer, expected);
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
  // An unavailable or mismatched lookup cannot clear a recorded provider failure.
  const pending =
    row.outcome.status === 'review' && row.outcome.providerFailed === true
      ? row.outcome
      : { ...row.outcome, status: 'pending' };
  if (!initial) {
    const claimed = await db.updateOne(
      { ...query, $or: [{ lease: { $exists: false } }, { lease: { $lt: new Date() } }] },
      { $set: reservation }
    );
    if (!claimed.modifiedCount) return pending;
  }
  try {
    const { mayDispatch } = require('./mobile-returns');
    const authorized = async (reference) => {
      const current = await db.findOne(owned);
      return (
        current && (await mayDispatch(req, current)) && matchesPosting(req, current, reference)
      );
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
        if (!initial || !Object.hasOwn(row.transfer, 'paid') || !(await authorized()))
          return pending;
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
    if (!(await authorized(refund.id))) return pending;
    const reference = refund.id;
    if (refund.status !== 'processed') {
      const outcome =
        refund.status === 'failed'
          ? { ...pending, status: 'review', providerFailed: true }
          : pending;
      const saved = await db.updateOne(
        owned,
        { $set: { refundId: reference, outcome } },
        { writeConcern: { w: 'majority', j: true } }
      );
      return saved.matchedCount ? outcome : pending;
    }
    const outcome = { ...row.outcome, status: 'processed', reference };
    delete outcome.providerFailed;
    const saved = await db.updateOne(
      owned,
      { $set: { state: 'complete', refundId: reference, outcome, settled: new Date() } },
      { writeConcern: { w: 'majority', j: true } }
    );
    return saved.matchedCount ? outcome : pending;
  } catch {
    return pending;
  } finally {
    await db.updateOne({ _id: row._id, leaseId }, { $unset: { lease: '', leaseId: '' } });
  }
}
async function receiptHistory(req, entry, previous, pending) {
  const bill = entry.sourceBill && { ...entry.sourceBill };
  const p = entry.sale.payment;
  if (
    !bill ||
    entry.sale.currency !== 'INR' ||
    !['upi', 'split'].includes(p.method) ||
    !refundable(p) ||
    !p.gatewayId ||
    !require('node:util').isDeepStrictEqual(entry.ack?.payment, p) ||
    (!previous.length && !pending)
  )
    return null;
  const history = bill.return_refund_transactions;
  const returns = bill.items_return;
  if (!Array.isArray(history) || !Array.isArray(returns) || history.length !== returns.length)
    return null;
  // Verify the pending share against the same ledger as a new quote. A valid
  // prefix alone does not prove the next split, review identity or allocation.
  try {
    await verifyLinkedBills(req, entry, previous);
    if (!pending) return reconcile(entry, bill, previous, entry.sourceBill);
    if (pending.state === 'settling') await verifyLinkedBills(req, entry, [pending]);
    const last = history.at(-1);
    const view = pending.outcome || pending.recovery;
    if (
      !last ||
      !view ||
      !pending.transfer ||
      (view.providerFailed === true &&
        (pending.state !== 'settling' ||
          view.status !== 'review' ||
          !/^rfnd_[a-zA-Z0-9]+$/.test(pending.refundId) ||
          !view.digital)) ||
      String(pending._id) !== view.review ||
      last.mobile_review_id !== view.review ||
      last.return_id !== returns.at(-1)?.returnArray?.returnId ||
      (pending.outcome && view.returnId !== last.return_id) ||
      pending.amount !== view.amount / 100 ||
      !require('./mobile-cash-recovery').recordedRefund(
        entry.sourceBill,
        entry,
        view.review,
        view.amount,
        null,
        entry
      )
    )
      return null;
    bill.return_refund_transactions = history.slice(0, -1);
    bill.items_return = returns.slice(0, -1);
    const prefix = reconcile(entry, bill, previous, entry.sourceBill);
    const expected = allocate(p, view.amount, prefix);
    if (
      !recordedTransfer(pending.transfer, expected) ||
      view.cash !== expected.cash ||
      view.digital !== expected.digital ||
      prefix.processed.some((prior) => prior.reference === pending.refundId)
    )
      return null;
    return prefix;
  } catch (error) {
    if (error.status !== 409) throw error;
    return null;
  }
}

function paidBill(req, entry) {
  return req.db.collection('sales').findOne({
    _id: entry.serverId,
    license: entry.license,
    branch_id: entry.branchId,
    user_id: entry.userId,
    billing_transaction_id: 'mobile:' + entry._id,
    payment_status: 'Paid',
    cashregister_id: { $exists: false },
    payment_correction_pending: { $exists: false },
    refund_reconciliation_pending: { $exists: false },
    return_refund_lock: { $exists: false },
  });
}

// A replay is read-only. Validate the posted prefix through this review so
// a later pending refund cannot invalidate an earlier verified handover.
async function completedOutcome(req, entry, row) {
  const refuse = () =>
    fail('Reconcile the original receipt and previous refunds at the till.', 409);
  const payment = entry.sale?.payment;
  if (
    !payment ||
    !['upi', 'split'].includes(payment.method) ||
    !refundable(payment) ||
    !payment.gatewayId ||
    !require('node:util').isDeepStrictEqual(entry.ack?.payment, payment) ||
    entry.sale.currency !== 'INR'
  )
    refuse();
  const sale = await paidBill(req, entry);
  const proof = require('./mobile-cash-recovery').recordedRefund(
    sale,
    row,
    String(row._id),
    row.outcome?.amount,
    null,
    entry
  );
  if (!proof || proof.returnId !== row.outcome?.returnId) refuse();
  const transactions = sale.return_refund_transactions;
  const index = transactions.findIndex((t) => t?.mobile_review_id === proof.review);
  if (transactions.length !== sale.items_return.length) refuse();
  const prefix = transactions.slice(0, index + 1);
  const ids = new Set(prefix.map((t) => t?.mobile_review_id));
  const completed = await req.db
    .collection('mobile_return_reviews')
    .find({
      license: entry.license,
      branchId: entry.branchId,
      userId: entry.userId,
      device: req.handsetDevice,
      journal: entry._id,
      state: 'complete',
    })
    .toArray();
  if (
    row.refundId &&
    completed.some((r) => String(r._id) !== String(row._id) && r.refundId === row.refundId)
  )
    refuse();
  const previous = completed.filter((r) => ids.has(String(r._id)));
  const saved = previous.find((r) => String(r._id) === String(row._id));
  if (!saved || !require('node:util').isDeepStrictEqual(saved, row)) refuse();
  reconcile(
    entry,
    {
      ...sale,
      return_refund_transactions: prefix,
      items_return: sale.items_return.slice(0, index + 1),
    },
    previous,
    sale
  );
  if (!(await require('./mobile-returns').mayDispatch(req, row))) refuse();
  return saved.outcome;
}

async function verifyExchangeSource(req, row) {
  if (!row.replacement || !(await matchesPosting(req, row, row.refundId, row.replacement)))
    fail('Check the original exchange payment at the till.', 409);
}

module.exports = {
  plan,
  settle,
  settlementLease,
  refundable,
  cashOnly,
  completedOutcome,
  verifyExchangeSource,
  receiptHistory,
};
