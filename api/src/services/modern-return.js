'use strict';

const { ObjectId } = require('mongodb');
const fingerprint = require('../utils/order-request-fingerprint');
const { quoteReturn } = require('./sale-return-pricing');
const { key } = require('../utils/order-line');
const correction = require('../utils/correction-window');

const Money = require('../utils/currency');
const { remaining, allocate } = require('./return-allocation');
const payments = require('../helpers/sale-payment-summary');

// Only display an original payment split when the saved tenders reconcile.
// Never send payment references, provider details or customer data to lookup.
function paymentSummary(sale, policy) {
  if (sale.items_return?.length || sale.hold_edit_pending || sale.payment_correction_pending || sale.register_review_required)
    return;
  const due = sale.payment_pending ?? 0;
  const total = sale.sales_total;
  if (!Number.isFinite(total) || !Number.isFinite(due) || due < 0 || total <= 0 || due > total)
    return;
  if (due && (!/^(unpaid|partial{1,2}y? paid)$/i.test(sale.payment_status) ||
      !Number.isFinite(sale.partial_balance))) return;
  if (!due && sale.payment_status !== 'Paid') return;
  const amounts = new Map();
  try {
    const minor = value => Money.toMinor(value, policy);
    const paid = minor(total) - minor(due);
    if (due && minor(sale.partial_balance) !== paid) return;
    for (const row of payments.rows(sale)) {
      const name = ['Cash', 'Card', 'UPI', 'Wallet'].includes(row.method) ? row.method : 'Other';
      amounts.set(name, (amounts.get(name) || 0) + minor(row.amount));
    }
    if ([...amounts.values()].reduce((a, b) => a + b, 0) !== paid) return;
    return {
      total,
      due,
      methods: Array.from(amounts, ([method, value]) => ({
        method,
        amount: Money.fromMinor(value, policy),
      })),
    };
  } catch {
    return;
  }
}

function revision(sale) {
  return fingerprint({
    id: String(sale._id),
    branch: String(sale.branch_id),
    updated: String(sale.updated_date),
    registerReview: sale.register_review_required,
    wallet: sale.wallet_amount,
    customer: String(sale.customer_id),
    tip: sale.tip_amount,
    charges: sale.charges,
    tenderPlan: sale.captain_payment_plan,
    review: sale.items_return?.map(({ returnArray: row }) =>
      [row.review_required, row.refund_allocation, row.itemsTotalAmount, row.cashregister_id]),
    paidCorrections: sale.paid_bill_corrections,
    items: sale.items,
    previous: sale.items_return?.length || 0,
    process: sale.sale_process,
    paid: sale.payment_status,
    balance: sale.payment_pending,
    payments: sale.multi_payment,
    manualCard: sale.manual_card_amount,
    method: sale.payment_mode,
    corrections: sale.payment_corrections,
    register: sale.cashregister_id,
    total: sale.sales_total,
    currency: Money.snapshot(sale.money || sale),
    refunded: sale.items_return_total,
    discount: sale.sale_extra_discount,
    rounding: sale.sales_round_off,
    coupon: sale.coupon_discount_value,
    loyalty: sale.loyalty_redeem_value,
    award: sale.loyalty_award,
    deleted: sale.is_deleted,
    correction: sale.payment_correction_pending,
  });
}

async function review(db, scope, input, record) {
  const missing = { status: 404, body: { message: 'Receipt unavailable.' } };
  const stale = {
    status: 409,
    body: { message: 'Review the receipt again before returning items.' },
  };
  const where = {
    license: new ObjectId(scope.licenseId),
    branch_id: new ObjectId(scope.branchId),
    is_deleted: { $ne: true },
    sale_process: { $in: ['Add', 'Edit', 'PartialReturn', 'FullReturn'] },
  };
  const sales = db.collection('sales');
  let sale;
  if (!record && !input?.id && !input?.lines && typeof input?.number === 'string') {
    const number = input.number.trim();
    if (!number || number.length > 128) return missing;
    const matches = await sales.find({ ...where, sales_id: number }).limit(2).toArray();
    if (matches.length !== 1) return missing;
    [sale] = matches;
  } else {
    if (typeof input?.id !== 'string' || !/^[a-f0-9]{24}$/.test(input.id)) return missing;
    sale = await sales.findOne({ ...where, _id: new ObjectId(input.id) });
  }
  if (!sale) return missing;
  // The counter formats amounts in the current branch currency. Never
  // relabel a historical amount or issue it from a different currency.
  const policy = Money.snapshot(sale.money || sale);
  const current = Money.policy(scope.branchSettings);
  // Some legacy headers have no currency. Check every saved pricing snapshot
  // before the counter displays a refund or applies it to an exchange.
  for (const line of sale.items || []) {
    const saved = line?.pricing?.currency;
    if (line?.pricing?.version !== 1 || !saved) continue;
    if ((saved.currencyCode && saved.currencyCode !== current.currencyCode) ||
        (saved.currencyDigits != null && saved.currencyDigits !== current.currencyDigits)) return stale;
  }
  if ((policy.currencyCode && current.currencyCode && policy.currencyCode !== current.currencyCode) ||
      policy.currencyDigits !== current.currencyDigits) return stale;
  const history = (sale.items_return || []).map(({ returnArray: row }) => ({
    reference: row.returnId,
    amount: row.itemsTotalAmount,
    ...(row.manual_refund_method === 'Card' ? { manualCard: true } : {}),
    ...(row.refund_allocation ? { allocation: { Cash: row.refund_allocation.Cash, ...(row.refund_allocation.Wallet !== undefined
      ? { Wallet: row.refund_allocation.Wallet } : { Card: row.refund_allocation.Card }) } } : {}),
    ...(row.points_restored && scope.customerAccess ? { restored: row.points_restored } : {}),
    ...(row.points_reversed && scope.customerAccess ? { points: row.points_reversed } : {}),
    ...(row.review_required?.includes('loyalty') ? { pointsReview: true } : {}),
    ...(row.review_required?.includes('wallet') ? { walletReview: true } : {}),
    review: !!row.review_required?.length || !!(row.exchange && !row.exchange.completed),
  }));
  const receipt = { id: String(sale._id), number: sale.sales_id, history };
  if (!record && scope.customerAccess && history.at(-1)?.pointsReview) {
    const pending = await require('./loyalty-return').recovery(db, sale);
    if (pending && pending.row.review_required.some(name => name !== 'loyalty')) receipt.otherReview = true;
    if (pending) receipt.pointsRecovery = {
      returnId: String(pending.row.returnObjId), points: pending.plan.points, restored: pending.plan.restored,
    };
  }
  if (history.length && sale.return_receipt_origin && require('./return-receipt').project(sale))
    receipt.canReprint = true;
  // Manual terminal refunds only record an action completed separately.
  // Never infer this from a Card label or dispatch a provider request.
  const tender = sale.multi_payment || {};
  const unchanged = sale.sale_process !== 'Edit' &&
    !sale.payment_corrections?.length && !sale.paid_bill_corrections?.length;
  const eligible = unchanged && !sale.wallet_amount && scope.manualMethods?.includes('Card');
  let split, wallet, walletPending;
  if (eligible || (unchanged && scope.walletAccess && sale.wallet_amount > 0 &&
      sale.payment_status === 'Paid' && sale.sale_process !== 'FullReturn' && !history.some(row => row.review))) {
    try {
      split = remaining(sale);
      if (split?.method === 'Wallet') {
        const result = await require('./wallet-return').inspect(db, sale, scope);
        walletPending = result?.pending;
        wallet = walletPending ? null : result;
        if (!wallet) split = null;
      }
    } catch {
      return stale;
    }
  }
  const manualCard = eligible &&
    sale.payment_mode === 'Card' && sale.manual_card_amount > 0 &&
    sale.manual_card_amount === sale.sales_total &&
    history.every(row => row.manualCard);
  const missingAward = sale.loyalty_award && sale.sale_process !== 'FullReturn' &&
    (!scope.customerAccess || !await require('./loyalty-return').quote(db, sale, 0));
  const method = manualCard ? 'Card' : 'Cash';
  if (
    missingAward || sale.sale_process === 'FullReturn' ||
    (sale.exchange_origin && !sale.exchange_origin.completed) || history.some((r) => r.review) ||
    sale.payment_status !== 'Paid' ||
    Number(sale.payment_pending || 0) ||
    (sale.cashregister_id && !scope.register) ||
    sale.hold_edit_pending || sale.payment_correction_pending ||
    sale.register_review_required ||
    (sale.wallet_amount > 0 && !wallet) ||
    (sale.loyalty_redeem_points > 0 && !sale.loyalty_award?.debit) ||
    sale.tip_amount > 0 ||
    sale.table_id ||
    sale.charges?.length ||
    sale.captain_payment_plan ||
    (!split && (Object.keys(tender).length !== 1 ||
      !(tender[method] > 0) ||
      Number(tender[method]) !== Number(sale.sales_total)))
  )
    return record
      ? stale
      : {
          status: 200,
          body: {
            ...receipt,
            unavailable: true,
            ...(missingAward ? { loyaltyRestricted: true } : {}),
            ...(walletPending ? { walletPending: true } : {}),
            ...(sale.wallet_amount > 0 && sale.payment_status === 'Paid' &&
              ['Wallet', 'Cash, Wallet', 'Wallet, Cash'].includes(sale.payment_mode)
              ? { walletRestricted: true } : {}),
            complete: sale.sale_process === 'FullReturn',
            payment: sale.sale_process === 'FullReturn' ? undefined : paymentSummary(sale, policy),
          },
        };
  correction.assertAllowed({
    branch: scope.branchSettings,
    record: sale,
    key: 'sales_return_days',
  });
  const version = revision(sale);
  if ((record || input.lines) && input.revision !== version) return stale;
  const lines = sale.items.map((line) => ({
    key: key(line),
    name: line.item_name,
    quantity: line.item_quantity,
    unit: line.item_unit,
    whole: !!line.unit_conversion?.whole_units,
    amount: line.total_amount,
  }));
  const body = { ...receipt, lines, revision: version, ...(manualCard ? { manualCard: true } : {}) };
  if (wallet) body.wallet = true;
  let customer;
  if ((!record || input.forExchange === true) && scope.register && (wallet || split?.method === 'Card' || manualCard || tender.Cash > 0)) {
    customer = await require('./exchange-customer').resolve(db, scope, sale);
    if (!customer.issue) body.canExchange = true;
    else if (scope.customerAccess) body.exchangeIssue = customer.issue;
  }
  if (!input.lines) return record ? stale : { status: 200, body };
  if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length > lines.length)
    return stale;
  const selection = [];
  const seen = new Set();
  for (const line of input.lines) {
    const original = sale.items.find((item) => key(item) === line?.key);
    if (
      !original ||
      seen.has(line.key) ||
      line.quantity > original.item_quantity ||
      !Number.isFinite(line.quantity) ||
      line.quantity <= 0 ||
      Math.round(line.quantity * 1000) / 1000 !== line.quantity ||
      (original.unit_conversion?.whole_units && !Number.isInteger(line.quantity))
    )
      return stale;
    seen.add(line.key);
    selection.push({ ...original, item_quantity: line.quantity });
  }
  let rewards;
  const quote = quoteReturn(sale, selection);
  if (sale.loyalty_award) {
    const plan = await require('./loyalty-return').quote(db, sale, quote.amount, quote.returned);
    if (!plan) return stale;
    if (input.forExchange && customer?.rewards) rewards = { ...customer.rewards, adjustment: plan };
    body.points = plan.points;
    if (plan.debit) body.restored = plan.restored;
  }
  let allocation;
  if (split) {
    const amount = Money.toMinor(quote.amount, policy);
    const min = Money.fromMinor(Math.max(0, amount - split.other), policy);
    const max = Money.fromMinor(Math.min(amount, split.cash), policy);
    if (min > max || amount <= 0) return stale;
    if (!record && input.cash === undefined && min !== max)
      return { status: 200, body: { ...body, amount: quote.amount, limits: { min, max } } };
    allocation = allocate(split, quote.amount, input.cash ?? (min === max ? min : undefined));
    if (!allocation) return stale;
    if (wallet && body.canExchange) {
      body.walletBuyer = String(wallet.identity.customer_id);
      body.walletAvailable = Money.fromMinor(wallet.amount + Money.toMinor(allocation.Wallet, policy), policy);
    }
    body.allocation = allocation;
    body.manualCard = allocation.Card > 0;
  }
  if (record && input.forExchange === true && !body.canExchange) return stale;
  if (input.forExchange === true && customer?.id)
    body.exchangeBuyer = { id: customer.id, name: customer.snapshot.customer_name };
  const confirm = fingerprint({
    version,
    lines: input.lines,
    actor: String(scope.userId),
    device: scope.deviceId,
    amount: quote.amount,
    rewards,
    points: body.points,
    restored: body.restored,
    method,
    allocation,
    wallet: wallet?.version,
    buyer: input.forExchange === true ? customer?.snapshot : undefined,
    register: scope.register?.id,
  });
  if (!record)
    return {
      status: 200,
      ...(rewards ? { rewards } : {}),
      ...(input.forExchange === true && customer?.id ? { customerSnapshot: customer.snapshot } : {}),
      body: {
        ...body,
        confirm,
        amount: quote.amount,
        discount: quote.discount,
        roundOff: quote.roundOff,
        selected: quote.returned.map((line) => ({
          name: line.item_name,
          quantity: line.item_quantity,
          unit: line.item_unit,
          amount: line.total_amount,
        })),
      },
    };
  if (confirm !== input.confirm || (body.manualCard && input.cardRefundConfirmed !== true)) return stale;
  return {
    command: {
      sales_id: input.id,
      items: quote.kept,
      items_return: quote.returned,
      refund_revision: version,
      ...(wallet ? { wallet_revision: wallet.version } : {}),
      ...(allocation ? { refund_allocation: allocation } : {}),
      ...(body.manualCard ? { manual_refund_method: 'Card' } : {}),
      refund_preview: quote.amount,
      refund_discount_amount: quote.discount,
      extra_discount: quote.discount,
      extra_discount_type: 'price',
      return_register_id: scope.register?.id,
      print: false,
      approval_token: input.approval_token,
    },
  };
}
module.exports = { review, revision };
