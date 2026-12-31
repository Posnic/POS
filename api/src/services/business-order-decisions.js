'use strict';

const { createHash } = require('node:crypto');
const { moduleAccessAllowed } = require('../utils/access-resolver');
const { channelOf, CHANNEL } = require('../utils/sales-channels');
const { applyOrderDecision } = require('./apply-order-decision');

function enabled() {
  return (
    process.env.POSNIC_BUSINESS_RECEIPTS === '1' &&
    process.env.POSNIC_BUSINESS_ORDER_DECISIONS === '1'
  );
}

function permitted(user, ctx) {
  return (
    enabled() &&
    ['overview.read', 'reporting.manage', 'items.read', 'tenders.read'].every((c) =>
      ctx.capabilities.includes(c)
    ) &&
    moduleAccessAllowed(user, 'sales', 'read') &&
    moduleAccessAllowed(user, 'sales', 'write') &&
    moduleAccessAllowed(user, 'item', 'read')
  );
}

// Compare the same fields at review, submission and the atomic sales update.
// Never treat customer edits, cancellation requests or paid orders as new tickets.
const fields = [
  'license',
  'branch_id',
  'date',
  'sales_id',
  'channel',
  'sale_method',
  'fulfilment',
  'sale_process',
  'order_state',
  'payment_status',
  'sales_total',
  'currencyCode',
  'currencyDigits',
  'items',
  'updated_date',
  'cancel_requested',
  'change_requested',
  'customer_cancelled_at',
  'deleted',
  'is_deleted',
  'training',
  'is_training',
];
const projection = Object.fromEntries(fields.map((k) => [k, 1]));
function review(sale, ctx, lines, branch) {
  if (
    !ctx.orderDecision ||
    !lines?.length ||
    lines.length !== sale.items.length ||
    sale.order_state !== 'pending' ||
    sale.sale_process !== 'KOT' ||
    sale.payment_status !== 'Unpaid' ||
    channelOf(sale) !== CHANNEL.ONLINE ||
    sale.cancel_requested ||
    sale.change_requested ||
    sale.customer_cancelled_at ||
    sale.deleted ||
    sale.is_deleted ||
    sale.training === true ||
    sale.training === 'true' ||
    sale.is_training ||
    !Number.isFinite(Number(sale.sales_total)) ||
    sale.sales_total == null ||
    Number(sale.sales_total) < 0
  )
    return null;
  const snapshot = fields.map((key) => sale[key]);
  const revision = createHash('sha256')
    .update(
      JSON.stringify([ctx.accountId, sale._id, branch.currency, branch.currencyDigits, snapshot])
    )
    .digest('hex');
  return { revision };
}

function fail(status) {
  const code = {
    400: 'invalid_request',
    403: 'access_denied',
    404: 'unavailable',
    409: 'order_changed',
  }[status];
  throw Object.assign(new Error(code), { status, code });
}
async function decide(db, access, user, id, body, authenticate) {
  if (!enabled()) fail(404);
  if (
    !body ||
    Object.keys(body).sort().join(',') !== 'branchId,decision,revision' ||
    !['accepted', 'rejected'].includes(body.decision) ||
    ![id, body.branchId].every((v) => typeof v === 'string' && /^[a-f0-9]{24}$/.test(v)) ||
    typeof body.revision !== 'string' ||
    !/^[a-f0-9]{64}$/.test(body.revision)
  )
    fail(400);
  const { readReceipts, receiptContext } = require('./business-receipts');
  const query = { branchId: body.branchId, orders: 'only', period: 'all', decisions: '1' };
  const ctx = await receiptContext(access, user, query, id);
  if (!ctx.orderDecision) fail(403);
  let reviewed;
  const detail = await readReceipts(db, ctx, query, id, (sale) => {
    reviewed = sale;
  });
  if (!reviewed || detail.decision?.revision !== body.revision) fail(409);
  const filter = { _id: { $eq: reviewed._id } };
  for (const key of fields)
    filter[key] = Object.hasOwn(reviewed, key) ? { $eq: reviewed[key] } : { $exists: false };
  const current = await authenticate();
  const live = await receiptContext(access, current.user, query, id);
  if (
    current.session.ownerRead ||
    live.accountId !== ctx.accountId ||
    live.businessId !== ctx.businessId ||
    !live.orderDecision ||
    !live.branches.some(
      (branch) =>
        branch.id === body.branchId &&
        branch.currency === detail.currency &&
        branch.currencyDigits === detail.currencyDigits
    )
  )
    fail(403);
  const result = await applyOrderDecision({
    sales: db.collection('sales'),
    filter,
    state: 'pending',
    decision: body.decision,
    actor: ctx.accountId,
    branchId: body.branchId,
    by: 'business',
  });
  if (!result.status) fail(409);
  return {
    schemaVersion: 1,
    businessId: ctx.businessId,
    branchId: body.branchId,
    id,
    state: result.data.state,
  };
}
module.exports = { enabled, permitted, projection, review, decide };
