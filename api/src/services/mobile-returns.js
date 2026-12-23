'use strict';
const { ObjectId } = require('mongodb');
const digital = require('./mobile-digital-refunds');
const mobile = require('./mobile-pos');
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
    !(branch.cash_register_enable !== false && branch.register?.length)
  );
}
async function scope(req) {
  const c = await mobile.context(req);
  if (!req.handsetDevice || !eligible(req.user, c.branch))
    fail('Review this return at the till.', 403);
  return { license: c.license, branchId: c.branchId, userId: c.userId };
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
  if (
    !entry ||
    !digital.refundable(entry.sale.payment) ||
    (entry.sale.payment.method !== 'cash' && req.body.destination !== 'original')
  )
    fail('Receipt unavailable.', 404);
  const sale = await req.db.collection('sales').findOne({
    _id: entry.serverId,
    license: filter.license,
    branch_id: filter.branchId,
    user_id: filter.userId,
    payment_mode:
      entry.sale.payment.method === 'split'
        ? 'Multiple'
        : entry.sale.payment.method === 'upi'
          ? 'Upi'
          : 'Cash',
    payment_status: 'Paid',
    billing_transaction_id: 'mobile:' + journal,
  });
  if (!sale || sale.refund_reconciliation_pending || sale.return_refund_lock)
    fail('Check the original receipt at the till.', 409);
  if (req.body.count !== (sale.items_return || []).length)
    fail('Refresh the receipt and check previous returns.', 409);
  const byKey = new Map(sale.items.map((line) => [orderLine.key(line), line]));
  if (byKey.size !== sale.items.length) fail('Resolve ambiguous items at the till.', 409);
  const lines = selection.map((input) => {
    const line = byKey.get(input?.key);
    if (
      !line ||
      !line.item_id ||
      !Number.isInteger(line.item_quantity) ||
      !Number.isSafeInteger(input.quantity) ||
      input.quantity <= 0 ||
      input.quantity > line.item_quantity ||
      typeof input.damaged !== 'boolean'
    )
      fail('Invalid return quantity or item.', 400);
    if (input.damaged && !allowed(req.user, 'item')) fail('Stock permission required.', 403);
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
    minor > entry.sale.total
  )
    fail('Review amount at the till.', 409);
  const transfer = await digital.plan(req, entry, sale, minor);
  const _id = new ObjectId();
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
    transfer,
    amount,
    version,
    state: 'ready',
    expires: new Date(Date.now() + 5 * 60000),
  });
  return {
    ...(transfer ? { digital: transfer.digital, cash: transfer.cash } : {}),
    managerRequired: needsApproval(req.user, amount),
    review: String(_id),
    journal,
    amount: minor,
    receipt: entry.sale.receipt,
    currency: entry.sale.currency,
    reason: payload.reason,
    items: lines.map((l) => ({
      name: l.item_name,
      quantity: l.item_quantity,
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
  if (row.state === 'complete') return row.outcome;
  if (row.state === 'settling') return digital.settle(req, row, deps);
  if (row.transfer) {
    const c = await mobile.context(req);
    if (c.config.gateway?.id !== row.transfer.gatewayId || req.body.destination !== 'original')
      fail('Review the original payment before refunding.', 409);
  }
  if (row.expires <= new Date() || row.state !== 'ready')
    fail('Check refund history at the till before retrying.', 409);
  if (
    row.payload.items_return.some((l) => l.refund_condition === 'damaged') &&
    !allowed(req.user, 'item')
  )
    fail('Stock permission required.', 403);
  const approval = needsApproval(req.user, row.amount)
    ? await approvals.authorize(req, filter, 'refund', row.payload.sales_id, {
        review,
        amount: row.amount,
      })
    : null;
  const claimed = await db.updateOne(
    { ...identity, state: 'ready', expires: { $gt: new Date() } },
    { $set: { state: 'processing', ...(approval ? { approvedBy: approval.manager } : {}) } }
  );
  if (!claimed.modifiedCount) fail('Review already submitted.', 409);
  // Use the same controller and audit path as Sales History. No handset amount or price is accepted.
  const request = Object.create(req);
  request.body = { ...row.payload, ...(approval ? { approval_token: approval.token } : {}) };
  request.assistExpectedRefund = row.amount;
  request.assistRefundVersion = row.version;
  request.assistRefundExpires = row.expires;
  request.verifyAssistRefund = async () => {
    await scope(req);
  };
  const outcome = await controller.returnSales(request, {
    success: (_message, data) => ({
      returnId: data.return_id,
      amount: Math.round(data.return_amount * 100),
      review,
    }),
    error: () => fail('Check return status at the till.', 409),
    status() {
      return this;
    },
    json() {
      fail('Check return status at the till.', 409);
    },
  });
  if (!outcome?.returnId || outcome.amount !== Math.round(row.amount * 100))
    fail('Review refund history at the till.', 409);
  if (row.transfer) {
    const { cash, digital: amount } = row.transfer;
    const saved = { ...outcome, cash, digital: amount, status: amount ? 'pending' : 'processed' };
    await db.updateOne(identity, {
      $set: { state: amount ? 'settling' : 'complete', outcome: saved },
      $unset: { payload: 1 },
    });
    return amount ? digital.settle(req, { ...row, outcome: saved }, deps) : saved;
  }
  await db.updateOne(identity, { $set: { state: 'complete', outcome }, $unset: { payload: 1 } });
  return outcome;
}
module.exports = { eligible, preview, confirm };
