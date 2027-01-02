'use strict';
const { randomUUID } = require('crypto');
const { ObjectId } = require('mongodb');
const digital = require('./mobile-digital-refunds');
const mobile = require('./mobile-pos');
const exchange = require('./mobile-exchanges');
const { allowed, fail } = mobile;
const orderLine = require('../utils/order-line');
const controller = require('../controllers/sales.controller');
const approvals = require('./mobile-approvals');
function needsApproval(user, amount) {
  const cap = Number(user.access?.pos?.refund_max_amount || 0);
  return approvals.required(user, 'refund') || (cap > 0 && amount > cap);
}
function eligible(user, branch) {
  return (
    user?.access?.sales?.write === true &&
    allowed(user, 'sales', 'read') &&
    allowed(user, 'sales') &&
    (approvals.required(user, 'refund') ||
      (allowed(user, 'pos', 'refund') &&
        require('../utils/pos-permission.util').canPos(user, 'refund'))) &&
    branch.cash_register_enable === false
  );
}
function mayMarkDamaged(user) {
  return allowed(user, 'item', 'read') && allowed(user, 'item', 'write');
}
// A pending review can outlive both the role and the handset assignment.
// Re-read them under the receipt lock before permitting any posting.
async function stillAuthorized(req, filter, row, approval) {
  return currentAuthority(
    req,
    filter,
    row.amount,
    approval,
    row.payload.items_return.some((line) => line.refund_condition === 'damaged')
  );
}
async function currentAuthority(req, filter, amount, approval, damaged) {
  const phone = await req.db.collection('handsets').findOne(
    {
      device_id: req.handsetDevice,
      user_id: String(filter.userId),
      branch_id: String(filter.branchId),
    },
    { projection: { revoked: 1 } }
  );
  if (!phone || phone.revoked) return false;
  const user = await req.db
    .collection('users')
    .findOne(
      { _id: filter.userId, license: filter.license, activate: true },
      { projection: { password: 0 } }
    );
  if (
    !user ||
    (String(user.branch_id) !== String(filter.branchId) &&
      !user.branch_access?.some((b) => String(b.branch_id) === String(filter.branchId))) ||
    (!approval && needsApproval(user, amount)) ||
    (damaged && !mayMarkDamaged(user))
  )
    return false;
  const current = await mobile.context(req);
  return (
    String(current.license) === String(filter.license) &&
    String(current.branchId) === String(filter.branchId) &&
    String(current.userId) === String(filter.userId) &&
    eligible(user, current.branch)
  );
}
function billAvailable(sale) {
  if (!sale || sale.payment_status !== 'Paid') return false;
  if (
    Object.hasOwn(sale, 'cashregister_id') ||
    Object.hasOwn(sale, 'payment_correction_pending') ||
    Object.hasOwn(sale, 'refund_reconciliation_pending')
  )
    return false;
  return (
    !Object.hasOwn(sale, 'return_refund_lock') ||
    (sale.return_refund_lock?.locked_at instanceof Date &&
      sale.return_refund_lock.locked_at < new Date(Date.now() - 120000))
  );
}
function ownsPayment(req, c, entry) {
  return (
    !!req.handsetDevice &&
    entry?.state === 'complete' &&
    !Object.hasOwn(entry, 'drawer') &&
    !Object.hasOwn(entry, 'policyReview') &&
    typeof entry.sale?.id === 'string' &&
    entry._id === mobile.hash([c.license, c.branchId, req.handsetDevice, entry.sale.id].join(':'))
  );
}
async function scope(req) {
  const c = await mobile.context(req);
  if (!req.handsetDevice || !eligible(req.user, c.branch))
    fail('Review this return at the till.', 403);
  return { license: c.license, branchId: c.branchId, userId: c.userId };
}
async function hasUnresolvedReturn(req, filter, journal, current) {
  return !!(await req.db.collection('mobile_return_reviews').findOne(
    {
      ...filter,
      journal,
      state: { $in: ['processing', 'settling', 'exchanging'] },
      ...(current ? { _id: { $ne: current } } : {}),
    },
    { projection: { _id: 1 } }
  ));
}
// A stale handset can submit a selection without reopening the receipt.
// Do not let a restored bill make a completed cash refund available again.
async function missingCashPosting(req, filter, journal, bill, payment) {
  if (!digital.cashOnly(payment)) return false;
  const postings = bill.return_refund_transactions ?? [];
  if (!Array.isArray(postings)) return true;
  const linked = new Map();
  for (const tx of postings) {
    if (!tx?.mobile_review_id) continue;
    if (linked.has(tx.mobile_review_id)) return true;
    linked.set(tx.mobile_review_id, tx);
  }
  const reviews = await req.db
    .collection('mobile_return_reviews')
    .find(
      { ...filter, journal, device: req.handsetDevice, state: 'complete', transfer: null },
      { projection: { 'outcome.review': 1, 'outcome.returnId': 1, 'outcome.amount': 1 } }
    )
    .limit(linked.size + 1)
    .toArray();
  return reviews.some(({ _id, outcome }) => {
    const tx = linked.get(String(_id));
    return (
      !tx ||
      outcome?.review !== String(_id) ||
      outcome.returnId !== tx.return_id ||
      !Number.isSafeInteger(outcome.amount) ||
      outcome.amount / 100 !== tx.amount
    );
  });
}
async function preview(req) {
  const filter = await scope(req);
  const { journal, selection, reason } = req.body || {};
  if (
    typeof journal !== 'string' ||
    !/^[a-f0-9]{64}$/.test(journal) ||
    typeof reason !== 'string' ||
    !reason.trim() ||
    reason.length > 160 ||
    !Array.isArray(selection) ||
    !selection.length ||
    selection.length > 500
  )
    fail('Choose items and give a reason.', 400);
  const entry = await req.db
    .collection('mobile_sales')
    .findOne({ ...filter, _id: journal, state: 'complete' });
  if (!entry) fail('Receipt unavailable.', 404);
  if (!ownsPayment(req, filter, entry)) fail('Check the payment at the original till.', 409);
  if (
    req.body.exchange !== undefined ||
    (digital.cashOnly(entry.sale.payment) && req.body.destination !== undefined)
  )
    fail('Review the original payment before refunding.', 409);
  if (
    !digital.refundable(entry.sale.payment) ||
    (!digital.cashOnly(entry.sale.payment) && req.body.destination !== 'original')
  )
    fail('Receipt unavailable.', 404);
  const sale = await req.db.collection('sales').findOne({
    _id: entry.serverId,
    license: filter.license,
    branch_id: filter.branchId,
    user_id: filter.userId,
    payment_mode: ['split', 'multiple'].includes(entry.sale.payment.method)
      ? 'Multiple'
      : entry.sale.payment.method === 'upi'
        ? 'Upi'
        : 'Cash',
    payment_status: 'Paid',
    billing_transaction_id: 'mobile:' + journal,
  });
  if (
    !billAvailable(sale) ||
    !require('./mobile-cash-recovery').consistentCashSource(entry, sale) ||
    (await missingCashPosting(req, filter, journal, sale, entry.sale.payment)) ||
    (await hasUnresolvedReturn(req, filter, journal))
  )
    fail('Check the original receipt at the till.', 409);
  if (req.body.count !== (sale.items_return || []).length)
    fail('Refresh the receipt and check previous returns.', 409);
  const quickLine = require('../utils/mobile-quick-line');
  const remaining = quickLine.identify(journal, sale.items);
  const byKey = new Map(remaining.map((line) => [orderLine.key(line), line]));
  if (byKey.size !== sale.items.length) fail('Resolve ambiguous items at the till.', 409);
  const quickKeys = new Set(
    quickLine.receiptKeys(
      journal,
      (entry.lines || entry.sale.cart.lines).filter((line) => !line.itemId),
      remaining
    )
  );
  const original = entry.lines || entry.sale.cart.lines;
  const keys = quickLine.receiptKeys(journal, original, remaining);
  const weighed = new Set();
  if (entry.sale.payment.method === 'cash') {
    for (const [i, source] of original.entries()) {
      if (source.itemId && source.quantityScale === 1000) weighed.add(keys[i]);
    }
  }
  const { validReturnQuantity } = require('./mobile-amounts');
  const lines = selection.map((input) => {
    const scale = weighed.has(input?.key) ? 1000 : 1;
    const line = byKey.get(input?.key);
    if (
      !line ||
      (!line.item_id &&
        (line.item_status !== 'instant' ||
          input.damaged ||
          !quickKeys.has(line.line_id) ||
          input.key !== line.line_id)) ||
      !validReturnQuantity(line.item_quantity, scale) ||
      !validReturnQuantity(input.quantity, scale) ||
      input.quantity > line.item_quantity ||
      typeof input.damaged !== 'boolean'
    )
      fail('Invalid return quantity or item.', 400);
    // The exchange path cannot retain fractional selection evidence yet.
    // Decline before preparing a replacement or retiring an existing cash review.
    if (
      req.body.replacement !== undefined &&
      (!Number.isSafeInteger(line.item_quantity) || !Number.isSafeInteger(input.quantity))
    )
      fail('Review weighed exchanges at the till.', 409);
    if (input.damaged && !mayMarkDamaged(req.user)) fail('Stock permission required.', 403);
    byKey.delete(input.key);
    return {
      ...line,
      item_quantity: input.quantity,
      refund_condition: input.damaged ? 'damaged' : undefined,
    };
  });
  const payload = {
    sales_id: String(sale._id),
    items_return: lines,
    expected_return_count: (sale.items_return || []).length,
    round_off_check: Number(sale.sales_round_off || 0) !== 0,
    reason: reason.trim(),
  };
  await controller.ensureContext(req);
  const result = await require('./sale.service').returnSalesOrder(payload, { preview: true });
  if (!result.status) fail(result.message, result.statusCode || 409);
  const { return_amount: amount, receipt_version: version, currencyDigits } = result.data;
  const minor = Math.round(amount * 100);
  if (
    currencyDigits !== 2 ||
    !version ||
    !Number.isSafeInteger(minor) ||
    minor <= 0 ||
    minor > entry.sale.total ||
    !require('./mobile-cash-recovery').consistentCashSource(entry, sale, minor)
  )
    fail('Review amount at the till.', 409);
  const transfer = await digital.plan(req, entry, sale, minor);
  const _id = new ObjectId();
  const replacement =
    req.body.replacement === undefined
      ? null
      : await exchange.prepare(req, entry, _id, req.body.replacement);
  // Keep only the current, short-lived review per handset and invoice.
  const drafts = req.db.collection('mobile_return_reviews');
  await drafts.createIndex(
    { expires: 1 },
    { expireAfterSeconds: 0, partialFilterExpression: { state: 'ready' } }
  );
  await drafts.deleteMany({ ...filter, device: req.handsetDevice, journal, state: 'ready' });
  await req.db.collection('mobile_return_reviews').insertOne({
    _id,
    ...filter,
    device: req.handsetDevice,
    journal,
    payload,
    ...(weighed.size ? { weighedReceipt: true } : {}),
    transfer,
    ...(replacement ? { replacement } : {}),
    amount,
    version,
    state: 'ready',
    expires: new Date(Date.now() + 5 * 60000),
  });
  return {
    ...(transfer ? { digital: transfer.digital, cash: transfer.cash } : {}),
    ...(replacement ? { replacement: exchange.describe(replacement) } : {}),
    managerRequired: needsApproval(req.user, amount),
    review: String(_id),
    journal,
    amount: minor,
    receipt: entry.sale.receipt,
    currency: entry.sale.currency,
    reason: payload.reason,
    items: lines.map((l) => ({
      returnKey: orderLine.key(l),
      name: l.item_name,
      quantity: l.item_quantity,
      ...(!l.item_id ? { quickSale: true } : {}),
      damaged: l.refund_condition === 'damaged',
    })),
  };
}
async function confirm(req, deps = {}) {
  const filter = await scope(req);
  const { review } = req.body || {};
  if (typeof review !== 'string' || !/^[a-f0-9]{24}$/.test(review))
    fail('Invalid return review.', 400);
  const identity = { ...filter, _id: new ObjectId(review), device: req.handsetDevice };
  const db = req.db.collection('mobile_return_reviews');
  const row = await db.findOne(identity);
  if (!row) fail('Return review unavailable.', 404);
  // After the replacement posts the draft is retired. A retry still has to
  // name the same receipt saved in the outcome.
  const replacementReceipt = row.replacement?.sale?.receipt ?? row.outcome?.replacement?.receipt;
  if (
    req.body.exchange !== replacementReceipt ||
    (replacementReceipt !== undefined && replacementReceipt !== 'EX-' + review)
  )
    fail('Review replacement before exchanging.', 409);
  // Recovery and replay must carry the same destination as the original review.
  if (
    req.body.replacement !== undefined ||
    req.body.destination !== (row.transfer ? 'original' : undefined)
  )
    fail('Review the original payment before refunding.', 409);
  // The newer confirmation path must not finalize an incompatible recovery
  // plan as ordinary cash, even if the receipt contains a matching amount.
  if (!row.transfer && !row.replacement && !require('./mobile-cash-recovery').cashPlanMatches(row))
    fail('Check refund history at the till before retrying.', 409);
  // A retired cash draft can be checked only against the original posting.
  // Never fall through to the new-claim path on a missing selection.
  if (
    !row.recovery &&
    ((row.payload &&
      (['processing', 'complete'].includes(row.state) || !Object.hasOwn(row, 'transfer'))) ||
      (row.state === 'complete' && !Object.hasOwn(row, 'transfer')))
  )
    return require('./mobile-cash-recovery').confirm(req);
  if (['ready', 'processing'].includes(row.state) && !/^[0-9a-f]{24}$/.test(row.payload?.sales_id))
    fail('Check refund history at the till before retrying.', 409);
  const completedCash = row.state === 'complete' && !row.transfer && !replacementReceipt;
  if (row.state === 'complete' && row.transfer) {
    const entry = await req.db.collection('mobile_sales').findOne({
      ...filter,
      _id: row.journal,
      state: 'complete',
    });
    if (!ownsPayment(req, filter, entry)) fail('Check the original payment at the till.', 409);
    if (replacementReceipt)
      await exchange.verifyReplacement(req, row, entry.sale.receipt, entry.sale.currency);
    return digital.completedOutcome(req, entry, row);
  }
  if (row.state === 'complete' && !completedCash) return row.outcome;
  if (row.state === 'processing' || completedCash) {
    // Recover only a fully reconciled ledger entry carrying this server-issued review.
    const entry = await req.db.collection('mobile_sales').findOne({
      ...filter,
      _id: row.journal,
      ...(completedCash ? {} : { serverId: new ObjectId(row.payload.sales_id) }),
      state: 'complete',
    });
    if (!ownsPayment(req, filter, entry)) fail('Check the original payment at the till.', 409);
    const sale = await req.db.collection('sales').findOne(
      {
        _id: entry.serverId,
        license: filter.license,
        branch_id: filter.branchId,
        user_id: filter.userId,
        billing_transaction_id: 'mobile:' + row.journal,
        payment_status: 'Paid',
        cashregister_id: { $exists: false },
        payment_correction_pending: { $exists: false },
        refund_reconciliation_pending: { $exists: false },
        return_refund_lock: { $exists: false },
        'return_refund_transactions.mobile_review_id': review,
      },
      {
        projection: {
          'items.item_id': 1,
          'items.item_quantity': 1,
          'items.line_id': 1,
          'items.item_status': 1,
          'items.item_name': 1,
          'items.item_price': 1,
          payment_mode: 1,
          paid_amount: 1,
          sales_total: 1,
          multi_payment: 1,
          mobile_tenders: 1,
          return_refund_transactions: 1,
          items_return: 1,
        },
      }
    );
    if (!require('./mobile-cash-recovery').consistentCashSource(entry, sale))
      fail('Check the original payment at the till.', 409);
    const posted = require('./mobile-cash-recovery').recordedRefund(
      sale,
      filter,
      review,
      Math.round(row.amount * 100),
      completedCash && !Object.hasOwn(row, 'payload') ? null : row.payload,
      entry
    );
    if (!posted) fail('Check refund history at the till before retrying.', 409);
    if (completedCash) {
      if (!require('node:util').isDeepStrictEqual(row.outcome, posted))
        fail('Check refund history at the till before retrying.', 409);
      return posted;
    }
    return finalize(req, row, deps, posted);
  }
  if (row.state === 'exchanging') return exchange.post(req, row, deps);
  if (row.state === 'settling') return digital.settle(req, row, deps);
  if (row.transfer) {
    const c = await mobile.context(req);
    if (c.config.gateway?.id !== row.transfer.gatewayId)
      fail('Review the original payment before refunding.', 409);
  }
  if (
    row.expires <= new Date() ||
    row.state !== 'ready' ||
    ['outcome', 'recovery', 'refundKey'].some((key) => Object.hasOwn(row, key))
  )
    fail('Check refund history at the till before retrying.', 409);
  if (
    row.payload.items_return.some((l) => l.refund_condition === 'damaged') &&
    !mayMarkDamaged(req.user)
  )
    fail('Stock permission required.', 403);
  // Match the original preview even if the replacement is repriced below.
  const exact = {
    ...identity,
    journal: row.journal,
    amount: row.amount,
    version: row.version,
    payload: { $eq: row.payload },
    transfer: { $eq: row.transfer ?? null },
    replacement: { $eq: row.replacement ?? null },
    outcome: { $exists: false },
  };
  const sourceAvailable = async () => {
    const entry = await req.db.collection('mobile_sales').findOne(
      {
        ...filter,
        _id: row.journal,
        serverId: new ObjectId(row.payload.sales_id),
        state: 'complete',
      },
      {
        projection: {
          serverId: 1,
          license: 1,
          branchId: 1,
          userId: 1,
          sale: 1,
          digest: 1,
          providerRequestDigest: 1,
          'ack.payment': 1,
          lines: 1,
          state: 1,
          drawer: 1,
          policyReview: 1,
        },
      }
    );
    if (!ownsPayment(req, filter, entry) || !entry.sale.payment) return false;
    // Repeat the tender check under the return lock before posting.
    const bill = await req.db.collection('sales').findOne(
      {
        _id: new ObjectId(row.payload.sales_id),
        license: filter.license,
        branch_id: filter.branchId,
        user_id: filter.userId,
        billing_transaction_id: 'mobile:' + row.journal,
        payment_status: 'Paid',
      },
      {
        projection: {
          billing_transaction_id: 1,
          payment_description: 1,
          payment_mode: 1,
          paid_amount: 1,
          sales_total: 1,
          multi_payment: 1,
          mobile_tenders: 1,
          'return_refund_transactions.mobile_review_id': 1,
          'return_refund_transactions.created_by': 1,
          'return_refund_transactions.item_count': 1,
          'return_refund_transactions.cashregister_id': 1,
          'items_return.returnArray.cashregister_id': 1,
          'items_return.returnArray.returnValue.return_id': 1,
          'return_refund_transactions.return_id': 1,
          'return_refund_transactions.return_obj_id': 1,
          'return_refund_transactions.amount': 1,
          'items_return.returnArray.returnId': 1,
          'items_return.returnArray.returnObjId': 1,
          'items_return.returnArray.itemsTotalAmount': 1,
          ...require('./mobile-cash-recovery').quantityProjection,
        },
      }
    );
    if (!bill || (await missingCashPosting(req, filter, row.journal, bill, entry.sale.payment)))
      return false;
    if (row.transfer || !digital.cashOnly(entry.sale.payment)) {
      const verified = await digital.plan(req, entry, bill, Math.round(row.amount * 100), row._id);
      if (!verified || !require('node:util').isDeepStrictEqual(verified, row.transfer))
        return false;
    }
    return require('./mobile-cash-recovery').consistentCashSource(
      entry,
      bill,
      Math.round(row.amount * 100)
    );
  };
  if (!(await sourceAvailable())) fail('Check the payment at the original till.', 409);
  if (row.replacement) {
    const { cart, snapshotVersion, total, tax } = row.replacement.sale;
    row.replacement = await exchange.prepare(
      req,
      { sale: { receipt: row.replacement.exchangeFor, currency: row.replacement.sale.currency } },
      row._id,
      { lines: cart.lines, snapshotVersion, total, tax }
    );
  }
  // Refuse conflicts before consuming approval or claiming the handset review.
  // The repository still applies its own atomic version and lock checks.
  const checkReceipt = async () => {
    if (await hasUnresolvedReturn(req, filter, row.journal))
      fail('Check the original receipt at the till.', 409);
    const bill = await req.db.collection('sales').findOne({
      _id: new ObjectId(row.payload.sales_id),
      license: filter.license,
      branch_id: filter.branchId,
      user_id: filter.userId,
      billing_transaction_id: 'mobile:' + row.journal,
      payment_status: 'Paid',
      cashregister_id: { $exists: false },
      payment_correction_pending: { $exists: false },
      refund_reconciliation_pending: { $exists: false },
      $or: [
        { return_refund_lock: { $exists: false } },
        { 'return_refund_lock.locked_at': { $lt: new Date(Date.now() - 120000) } },
      ],
    });
    if (
      !bill ||
      (bill.items_return || []).length !== row.payload.expected_return_count ||
      require('../utils/refund-version').version(bill) !== row.version
    )
      fail('Refresh the receipt and review the return again.', 409);
  };
  await checkReceipt();
  const approval = needsApproval(req.user, row.amount)
    ? await approvals.authorize(req, filter, 'refund', row.payload.sales_id, {
        review,
        amount: row.amount,
      })
    : null;
  // Persist once, in the same claim that prevents another submitter from
  // starting the return. Recovery and exchange completion reuse this key.
  if (row.transfer?.digital) row.refundKey = randomUUID();
  const recovery = {
    review,
    amount: Math.round(row.amount * 100),
    cash: row.transfer?.cash ?? Math.round(row.amount * 100),
    digital: row.transfer?.digital ?? 0,
    ...(row.replacement ? { replacement: exchange.describe(row.replacement) } : {}),
  };
  const processing = {
    ...exact,
    state: 'processing',
    expires: row.expires,
    replacement: { $eq: row.replacement ?? null },
    refundKey: row.refundKey ? { $eq: row.refundKey } : { $exists: false },
    recovery: { $eq: recovery },
  };
  let claimedHere = false;
  let postingPossible = false;
  // Use the same controller and audit path as Sales History. No handset amount or price is accepted.
  const request = Object.create(req);
  request.body = { ...row.payload, ...(approval ? { approval_token: approval.token } : {}) };
  request.mobileReviewId = review;
  request.assistExpectedRefund = row.amount;
  request.assistRefundVersion = row.version;
  request.assistRefundExpires = row.expires;
  request.verifyAssistRefund = async () => {
    // This claimant can retire a definitive refusal before the first posting.
    // A submission with an uncertain outcome must remain available for recovery.
    if (claimedHere) {
      let permitted = false;
      try {
        await scope(req);
        permitted =
          (await sourceAvailable()) &&
          !(await hasUnresolvedReturn(req, filter, row.journal, row._id)) &&
          row.expires > new Date() &&
          !!(await db.findOne(processing, { projection: { _id: 1 } })) &&
          (await stillAuthorized(req, filter, row, approval));
      } finally {
        if (!permitted && !postingPossible) {
          await db.updateOne(processing, { $set: { state: 'rejected' }, $unset: { recovery: 1 } });
        }
      }
      if (!permitted) return false;
      postingPossible = true;
      return;
    }
    await scope(req);
    if (!(await sourceAvailable())) return false;
    await checkReceipt();
    const claimed = await db.updateOne(
      {
        ...exact,
        state: 'ready',
        expires: { $eq: row.expires, $gt: new Date() },
        recovery: { $exists: false },
        refundKey: { $exists: false },
      },
      {
        $set: {
          state: 'processing',
          ...(row.refundKey ? { refundKey: row.refundKey } : {}),
          recovery,
          ...(row.replacement ? { replacement: row.replacement } : {}),
          ...(approval ? { approvedBy: approval.manager } : {}),
        },
      }
    );
    if (!claimed.modifiedCount) fail('Review already submitted.', 409);
    claimedHere = true;
  };
  const outcome = await controller.returnSales(request, {
    success: (_message, data) => ({
      returnId: data.return_id,
      amount: Math.round(data.return_amount * 100),
      review,
    }),
    error: async (message, _errors, status) => {
      // Only a definitive lock refusal before settlement can retire this claim.
      // Leave ambiguous outcomes available for ledger-based recovery.
      if (
        claimedHere &&
        !postingPossible &&
        status === 409 &&
        (message === 'This bill is unavailable for refund. Review Sales History.' ||
          message === 'This review expired. Check Sales History before retrying.')
      ) {
        await db.updateOne(processing, { $set: { state: 'rejected' }, $unset: { recovery: 1 } });
        fail('Refresh the receipt and review the return again.', 409);
      }
      fail('Check return status at the till.', 409);
    },
    status() {
      return this;
    },
    json() {
      fail('Check return status at the till.', 409);
    },
  });
  if (deps.afterReturn) await deps.afterReturn();
  return finalize(req, row, deps, outcome);
}
async function finalize(req, row, deps, outcome) {
  const db = req.db.collection('mobile_return_reviews');
  // A result may have arrived during recovery. Never overwrite it with
  // another amount, transfer or replacement.
  const existing = Object.hasOwn(row, 'outcome');
  if (
    existing &&
    (row.transfer ||
      row.replacement ||
      !require('node:util').isDeepStrictEqual(row.outcome, outcome))
  )
    fail('Check refund history at the till before retrying.', 409);
  const identity = {
    _id: row._id,
    state: 'processing',
    outcome: existing ? { $eq: row.outcome } : { $exists: false },
  };
  if (!outcome?.returnId || outcome.amount !== Math.round(row.amount * 100))
    fail('Review refund history at the till.', 409);
  if (row.replacement) {
    const saved = {
      ...outcome,
      replacement: exchange.describe(row.replacement),
      cash: row.transfer?.cash ?? outcome.amount,
      digital: row.transfer?.digital ?? 0,
      status: row.transfer?.digital ? 'pending' : 'processed',
    };
    const result = await db.updateOne(identity, {
      $set: { state: 'exchanging', outcome: saved },
      $unset: { payload: 1, recovery: 1 },
    });
    if (!result.modifiedCount) return confirm(req, deps);
    return exchange.post(req, { ...row, outcome: saved }, deps);
  }
  if (row.transfer) {
    const { cash, digital: amount } = row.transfer;
    const saved = { ...outcome, cash, digital: amount, status: amount ? 'pending' : 'processed' };
    const reservation = amount ? digital.settlementLease() : null;
    const result = await db.updateOne(identity, {
      $set: { state: amount ? 'settling' : 'complete', outcome: saved, ...reservation },
      $unset: { payload: 1, recovery: 1 },
    });
    if (!result.modifiedCount) return confirm(req, deps);
    return amount ? digital.settle(req, { ...row, outcome: saved }, deps, reservation) : saved;
  }
  const recovery = row.recovery ?? {
    review: String(row._id),
    amount: outcome.amount,
    cash: outcome.amount,
    digital: 0,
  };
  // Archived receipts without selection evidence only reconcile whole units.
  // Retain just the selected line identities, disposition and exact quantities.
  const proof = row.weighedReceipt && {
    sales_id: row.payload.sales_id,
    items_return: row.payload.items_return.map((line) =>
      Object.fromEntries(
        ['item_id', 'line_id', 'item_quantity', 'refund_condition']
          .filter((key) => Object.hasOwn(line, key))
          .map((key) => [key, line[key]])
      )
    ),
  };
  const saved = await db.updateOne(
    {
      ...identity,
      license: row.license,
      branchId: row.branchId,
      userId: row.userId,
      device: row.device,
      journal: row.journal,
      amount: row.amount,
      version: row.version,
      payload: { $eq: row.payload },
      recovery: { $eq: recovery },
      transfer: null,
      replacement: null,
    },
    proof
      ? { $set: { state: 'complete', outcome, payload: proof }, $unset: { recovery: 1 } }
      : { $set: { state: 'complete', outcome }, $unset: { payload: 1, recovery: 1 } }
  );
  if (!saved.modifiedCount) {
    const stored = await db.findOne({
      _id: row._id,
      state: 'complete',
      license: row.license,
      branchId: row.branchId,
      userId: row.userId,
      version: row.version,
      device: row.device,
      journal: row.journal,
      amount: row.amount,
      transfer: null,
      replacement: null,
    });
    if (
      !stored ||
      !require('./mobile-cash-recovery').cashPlanMatches(stored) ||
      !require('node:util').isDeepStrictEqual(stored.outcome, outcome)
    )
      fail('Check refund history at the till before retrying.', 409);
  }
  return outcome;
}
async function mayDispatch(req, row) {
  return (
    !!req.handsetDevice &&
    req.handsetDevice === row.device &&
    (await currentAuthority(req, row, row.amount, row.approvedBy, false))
  );
}
module.exports = { eligible, billAvailable, ownsPayment, mayMarkDamaged, mayDispatch, preview, confirm };
