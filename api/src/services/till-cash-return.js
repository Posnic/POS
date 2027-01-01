'use strict';

const { ObjectId } = require('mongodb');
const { version } = require('../utils/refund-version');
const sales = require('../controllers/sales.controller');
const service = require('./sale.service');
const { key } = require('../utils/order-line');

// A wallet receipt cannot be refunded by the cash-only command. Explain the
// original allocation only when it agrees with the stored debit and total.
// Never expose references, customer data, or a present-day wallet balance.
async function walletReview(db, sale, digits) {
  const { toMinor, fromMinor } = require('../utils/currency');
  const policy = { currencyDigits: digits };
  const split = sale.multi_payment;
  if (
    !split ||
    typeof split !== 'object' ||
    Array.isArray(split) ||
    Object.keys(split).some((method) => !['Cash', 'Wallet'].includes(method)) ||
    sale.sale_process !== 'Add' ||
    sale.payment_status !== 'Paid' ||
    sale.payment_pending ||
    sale.items_return?.length ||
    sale.return_refund_transactions?.length ||
    sale.refund_reconciliation_pending ||
    sale.return_refund_lock ||
    sale.register_review_required ||
    sale.payment_correction_pending ||
    sale.hold_edit_pending ||
    sale.del_status ||
    sale.is_deleted ||
    !['Wallet', 'Cash, Wallet', 'Wallet, Cash'].includes(sale.payment_mode)
  )
    return;
  const exact = (value) =>
    Number.isFinite(value) && value > 0 && fromMinor(toMinor(value, policy), policy) === value;
  try {
    if (!exact(sale.sales_total) || !exact(split.Wallet) || split.Wallet !== sale.wallet_amount)
      return;
    const mixed = Object.hasOwn(split, 'Cash');
    if (mixed !== (sale.payment_mode !== 'Wallet') || (mixed && !exact(split.Cash))) return;
    if (
      toMinor(split.Wallet, policy) + toMinor(mixed ? split.Cash : 0, policy) !==
      toMinor(sale.sales_total, policy)
    )
      return;
  } catch {
    return;
  }
  // Never infer the original unit from the current branch or count a second
  // sale-linked entry as independent credit. A missing stamp needs review.
  const entries = await db
    .collection('transaction')
    .find(
      { license: sale.license, branch_id: sale.branch_id, sale_id: sale._id },
      {
        projection: {
          customer_id: 1,
          type: 1,
          amount: 1,
          pending: 1,
          sale_total: 1,
          wallet_unit_v1: 1,
          currencyCode: 1,
          currencyDigits: 1,
        },
      }
    )
    .limit(2)
    .toArray();
  if (!entries.length) return { walletCheck: 'missing' };
  const [debit] = entries;
  if (
    entries.length !== 1 ||
    debit.type !== 'out' ||
    debit.amount !== split.Wallet ||
    String(debit.customer_id) !== String(sale.customer_id) ||
    debit.sale_total !== sale.sales_total ||
    debit.wallet_unit_v1 !== true ||
    debit.currencyCode !== (sale.currencyCode || sale.currency_code) ||
    debit.currencyDigits !== digits
  )
    return;
  if (debit.pending === 1) return { walletCheck: 'pending' };
  if (debit.pending !== 0) return;
  const methods = [{ method: 'Wallet', amount: split.Wallet }];
  if (split.Cash) methods.push({ method: 'Cash', amount: split.Cash });
  return { payment: { total: sale.sales_total, due: 0, methods } };
}

// Exact lookup only. Return a small cashier view, never the customer or payment record.
module.exports = async function tillCashReturn(req, res, context) {
  const { db, license, branchId, register, operation, validId } = context;
  const input = context.selection || req.body;
  const byNumber =
    typeof input.number === 'string' &&
    input.number.length > 0 &&
    input.number.length <= 128 &&
    input.number === input.number.trim();
  if (!byNumber && !validId(input.id)) return res.sendStatus(400);
  const matches = await db
    .collection('sales')
    .find({
      license,
      branch_id: branchId,
      user_id: new ObjectId(input.expectedUser),
      ...(byNumber ? { sales_id: input.number } : { _id: new ObjectId(input.id) }),
    })
    .limit(2)
    .toArray();
  if (matches.length !== 1) return res.sendStatus(404);
  const sale = matches[0];
  if (req.user.access?.sales?.session_filter === true) {
    const { recoveryWindow } = require('./ai-assist-recorded-sales');
    if (!(await recoveryWindow(req, db, [sale.date])).allowed) return res.sendStatus(403);
  }
  if (context.selection && (operation !== 'review' || sale.customer_id || sale.wallet_amount))
    return res.sendStatus(409);
  // The till formats every amount, including read-only history, in the active
  // branch currency. Never relabel a previous currency or guess its precision.
  if (
    (sale.currencyCode || sale.currency_code) !== input.currency ||
    sale.currencyDigits !== input.digits
  )
    return res.status(409).json({ code: 'RECEIPT_CURRENCY_MISMATCH' });
  // Recheck the saved account on each visit, including the final submission.
  // Never accept a customer identity from the till or send account data back.
  let syncedCustomer = false;
  if (sale.customer_id) {
    if (!context.canFind) return res.sendStatus(403);
    const customerId = String(sale.customer_id);
    if (!validId(customerId)) return res.sendStatus(404);
    const customer = await db.collection('customers').findOne(
      {
        _id: new ObjectId(customerId),
        license,
        branch_id: branchId,
        is_deleted: { $ne: true },
      },
      { projection: { _id: 1, '_syncMeta.src': 1 } }
    );
    if (!customer) return res.sendStatus(404);
    syncedCustomer = !!customer._syncMeta?.src;
  }
  const revision = version(sale);
  const history = (sale.return_refund_transactions || []).map((row) => ({
    reference: row.return_id,
    amount: row.amount,
  }));
  const info = { id: String(sale._id), number: sale.sales_id, revision, history };
  // Device-local uncertainty can outlast a committed exchange. Compare on the
  // authorized sale only, without returning the linked receipt or its contents.
  if (input.pendingExchangeSource !== undefined) {
    const source = input.pendingExchangeSource;
    if (!validId(source)) return res.sendStatus(400);
    const independent = info.id !== source && String(sale.exchange_origin?.sale_id) !== source;
    if (operation === 'record' && !independent)
      return res.status(409).json({ code: 'EXCHANGE_UNCONFIRMED' });
    info.independentOfExchange = independent;
    if (!independent && input.checkRequest === undefined)
      return res.json({ ...info, unavailable: true });
  }
  const rows = sale.items || [];
  const prior = (sale.items_return || []).length;
  const available = new Map(rows.map((line) => [key(line), line]));
  // Points-bearing receipts still need the existing loyalty review.
  const points =
    sale.customer_id &&
    (await db
      .collection('loyalty_ledger')
      .findOne({ license, sale_id: sale._id }, { projection: { _id: 1 } }));
  const wallet =
    !points &&
    sale.customer_id &&
    sale.wallet_amount > 0 &&
    sales.canReviewCounterWallet(req.user, context.branch);
  async function verifyWalletAccess() {
    const user = await db.collection('users').findOne(
      {
        _id: sale.user_id,
        license,
        activate: true,
        is_deleted: { $ne: true },
      },
      { projection: { usertype: 1, access: 1, branch_id: 1, branch_access: 1 } }
    );
    if (
      !user ||
      !(
        String(user.branch_id) === String(branchId) ||
        user.branch_access?.some((entry) => String(entry.branch_id) === String(branchId))
      ) ||
      !sales.canReviewCounterWallet(user, context.branch) ||
      user.access?.sales?.write !== true ||
      user.access?.customer?.read === false ||
      Number(user.access?.pos?.refund_max_amount) > 0 ||
      !require('../utils/pos-permission.util').canPos(user, 'refund')
    )
      throw Object.assign(new Error('Review refund access.'), { statusCode: 403 });
  }
  const pending = sale.refund_reconciliation_pending;
  const last = sale.return_refund_transactions?.at(-1);
  const originalActor =
    wallet &&
    pending?.wallet_ready === true &&
    require('./credit-return').canResume(sale, sale.user_id) &&
    last?.return_id === pending.return_id &&
    validId(last.till_request_id) &&
    String(last.created_by) === input.expectedUser;
  const sameShift = (row) => String(row.cashregister_id || '') === String(register?._id || '');
  const earlier = (row) =>
    require('./credit-return').earlierShift(db, sale, row, register?._id, context.deviceId);
  const priorShift = originalActor && !sameShift(last) && (await earlier(last));
  const recoverable = originalActor && (sameShift(last) || priorShift);
  if (input.finishWallet !== undefined) {
    if (
      operation !== 'record' ||
      byNumber ||
      !recoverable ||
      input.finishWallet !== last.till_request_id ||
      input.revision !== revision ||
      input.lines !== undefined ||
      (input.earlierShift === true) !== priorShift ||
      (priorShift && input.walletAmount !== last.refund_allocation.Wallet)
    )
      return res.sendStatus(409);
    try {
      await verifyWalletAccess();
      const data = await require('../helpers/customer-wallet').withWalletWrite(
        license,
        sale.customer_id,
        () =>
          require('./credit-return').finishReturn(db, {
            saleId: sale._id,
            license,
            branchId,
            requestId: input.finishWallet,
            actor: sale.user_id,
            registerId: register?._id,
            ...(priorShift && { earlierDevice: context.deviceId }),
          })
      );
      await sales.auditRecoveredWalletReturn(req, info.id, data);
      return res.json({ data });
    } catch (error) {
      if (error.statusCode === 403) return res.sendStatus(403);
      if (error.status === 409 || error.code === 11000) return res.sendStatus(409);
      throw error;
    }
  }
  if (
    operation === 'review' &&
    recoverable &&
    input.lines === undefined &&
    (input.checkRequest === undefined || input.checkRequest === last.till_request_id)
  ) {
    return res.json({
      ...info,
      unavailable: true,
      wallet: true,
      walletRecovery: {
        requestId: last.till_request_id,
        reference: last.return_id,
        amount: last.amount,
        ...(priorShift && { earlierShift: true, walletAmount: last.refund_allocation.Wallet }),
      },
    });
  }
  const allocate =
    wallet &&
    !sale.return_refund_lock &&
    !sale.refund_reconciliation_pending &&
    !sale.loyalty_redeem_value &&
    !sale.loyalty_redeem_points &&
    !sale.coupon_code &&
    !sale.coupon_discount_value &&
    !sale.external_sale &&
    (await require('./credit-return').reviewReturn(db, sale));
  if (allocate) {
    info.wallet = true;
    history.forEach((entry, i) => {
      entry.allocation = sale.return_refund_transactions[i].refund_allocation;
    });
  }
  const cash =
    sale.payment_mode === 'Cash' &&
    !sale.wallet_amount &&
    sale.multi_payment?.Cash === sale.sales_total &&
    Object.keys(sale.multi_payment).length === 1;
  // Settling a parked sale writes Edit. Only allow that first refund
  // after matching the cashier, unchanged receipt and exact cash posting.
  let processMatches = sale.sale_process === (prior ? 'PartialReturn' : 'Add');
  const paidHold =
    sale.counter_hold_paid_at instanceof Date
      ? +sale.counter_hold_paid_at === +sale.updated_date
      : register && validId(sale.parked_checkout_attempt);
  if (
    !prior &&
    sale.sale_process === 'Edit' &&
    cash &&
    paidHold &&
    sale.idempotency_key &&
    !sale.parked_checkout_locks?.length &&
    String(sale.created_by_id) === input.expectedUser &&
    service.plainCashBasket(sale) &&
    context.settledCounterCash
  ) {
    const settled = await context.settledCounterCash(info.id, true);
    processMatches = !!settled && version(settled) === revision;
  }
  const eligible =
    processMatches &&
    sale.payment_status === 'Paid' &&
    (cash || allocate) &&
    !sale.payment_pending &&
    !sale.loyalty_redeem_value &&
    !sale.loyalty_redeem_points &&
    !points &&
    !(sale.customer_id && (sale.coupon_code || sale.coupon_discount_value)) &&
    !sale.refund_reconciliation_pending &&
    !(await require('./till-exchange-links').refundBlocked(db.collection('sales'), sale)) &&
    !sale.return_refund_lock &&
    !sale.payment_correction_pending &&
    !sale.register_review_required &&
    !sale.hold_edit_pending &&
    !sale.is_deleted &&
    !sale.del_status &&
    sale.sales_total > 0 &&
    history.length === prior &&
    rows.length > 0 &&
    available.size === rows.length &&
    rows.every(
      (line) => line.item_id && line.item_quantity > 0 && Number.isFinite(line.total_amount)
    );
  // Identical partial refunds are valid. A matching amount or a new history
  // entry alone does not establish that this particular request was saved.
  if (operation === 'review' && input.checkRequest !== undefined) {
    if (byNumber || !validId(input.checkRequest) || input.lines !== undefined)
      return res.sendStatus(400);
    const hits = (sale.return_refund_transactions || []).filter(
      (row) =>
        row.till_request_id === input.checkRequest && String(row.created_by) === input.expectedUser
    );
    const hit = hits.length === 1 && hits[0];
    const verified =
      hit &&
      (!sale.wallet_amount || allocate) &&
      !sale.refund_reconciliation_pending &&
      !sale.return_refund_lock &&
      !sale.register_review_required &&
      (sameShift(hit) || (allocate && (await earlier(hit)))) &&
      sale.items_return?.some((block) => block.returnArray?.returnId === hit.return_id);
    // Allow a new selection only against the same unchanged receipt. A
    // late first attempt still races under the native version/count guard.
    if (!hits.length && eligible && input.revision === revision && input.count === prior)
      return res.json({ ...info, lines: availableLines(), reviewAgain: true });
    return res.json({
      ...info,
      unavailable: true,
      ...(verified
        ? {
            recorded: {
              return_id: hit.return_id,
              return_amount: hit.amount,
              ...(allocate && { allocation: hit.refund_allocation }),
              ...(!sameShift(hit) && { earlierShift: true }),
            },
          }
        : {}),
    });
  }
  if (operation === 'review' && eligible && cash && !sale.customer_id && !sale.wallet_amount)
    info.canPreviewExchange = true;
  if (operation === 'review' && input.lines === undefined) {
    if (!eligible) {
      // Paired tills may inspect a verified receipt without gaining write authority.
      const pairedReceipt =
        !wallet &&
        !points &&
        sale.customer_id &&
        sale.wallet_amount > 0 &&
        process.env.POSNIC_SYNC_PAIRED === '1' &&
        sales.canReadCounterWalletReceipt(req.user, context.branch);
      const readOnly = syncedCustomer || sale._syncMeta?.src || pairedReceipt;
      const { payment, walletCheck } =
        wallet || pairedReceipt ? (await walletReview(db, sale, sale.currencyDigits)) || {} : {};
      return res.json({
        ...((wallet || pairedReceipt) && { walletRestricted: true }),
        ...(payment && readOnly && { walletReadOnly: true }),
        ...(walletCheck && readOnly && { walletCheck }),
        ...(payment && { payment }),
        ...info,
        unavailable: true,
        complete: !rows.length && prior > 0,
        loyaltyRestricted: !!points,
      });
    }
    return res.json({ ...info, lines: availableLines() });
  }
  function availableLines() {
    return rows.map((line) => ({
      key: key(line),
      name: line.item_name,
      ...require('../helpers/receipt-picker').savedCodes(line),
      quantity: line.item_quantity,
      ...(line.unit_conversion?.whole_units === true && { whole: true }),
      ...require('../helpers/selling-units').returnUnit(line),
      amount: line.total_amount,
    }));
  }
  if (!eligible || byNumber || input.revision !== revision || input.count !== prior)
    return res.sendStatus(409);
  if (!Array.isArray(input.lines) || !input.lines.length || input.lines.length > rows.length)
    return res.sendStatus(400);
  const selected = [];
  for (const entry of input.lines) {
    const line = available.get(entry?.key);
    const quantity = entry?.quantity;
    if (
      !line ||
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      quantity > line.item_quantity ||
      (line.unit_conversion?.whole_units === true && !Number.isSafeInteger(quantity)) ||
      Math.abs(Math.round(quantity * 1000) - quantity * 1000) > 1e-8
    )
      return res.sendStatus(400);
    available.delete(entry.key);
    selected.push({ ...line, item_quantity: quantity, refund_condition: undefined });
  }
  const payload = {
    sales_id: info.id,
    items_return: selected,
    expected_return_count: prior,
    round_off_check: Number(sale.sales_round_off || 0) !== 0,
    return_register_id: register?._id && String(register._id),
  };
  const result = await service.returnSalesOrder(payload, { preview: true });
  if (!result.status && result.data?.measurementChanged)
    return res.status(409).json({ measurementChanged: true });
  if (!result.status) return res.sendStatus(result.statusCode || 409);
  const quote = result.data;
  if (
    quote.receipt_version !== revision ||
    quote.currencyDigits !== input.digits ||
    quote.expected_return_count !== prior ||
    !(quote.return_amount > 0)
  )
    return res.sendStatus(409);
  if (operation === 'review') {
    const access = await context.currentRefundAccess(req, context, sale, input);
    if (access !== 200) return res.sendStatus(access);
  }
  if (context.selection) {
    if (!cash || allocate) return res.sendStatus(409);
    const exchangeReview = require('./till-exchange-review').review(context, info, quote);
    if (!exchangeReview) return res.sendStatus(409);
    if (context.confirmation) {
      const { confirmation, checkout } = context;
      if (
        confirmation.action !== 'confirm' ||
        context.replacement.discountPolicy?.needsApproval ||
        ['number', 'revision', 'price', 'credit', 'direction', 'difference'].some(
          (key) => exchangeReview[key] !== confirmation[key]
        )
      )
        return res.sendStatus(409);
      const result = await require('./till-cash-exchange').settle(db, {
        context: checkout,
        request: confirmation.request,
        refund: payload,
        version: revision,
        draftFingerprint: confirmation.draftFingerprint,
        draft: {
          items: req.body.items,
          customer_id: '',
          extra_discount: 0,
          extra_discount_type: 'price',
        },
        review: exchangeReview,
        pricing: context.replacement,
        authorize: async () =>
          (await context.currentRefundAccess(req, context, sale, input)) === 200,
      });
      return res.status(result.state === 'done' ? 200 : 409).json(result);
    }
    const canConfirm =
      context.canCashExchange &&
      !sale._syncMeta?.src &&
      req.body.extra_discount === 0 &&
      !context.replacement.discountPolicy?.needsApproval;
    return res.json({
      ...context.replacement,
      exchangeReview,
      ...(canConfirm
        ? { cashExchangeReference: require('../utils/order-request-fingerprint')(req.body) }
        : {}),
    });
  }
  const allocation = allocate && allocate(quote.return_amount);
  if (operation === 'review') {
    return res.json({
      ...(allocation && { allocation }),
      ...info,
      amount: quote.return_amount,
      confirm: quote.return_amount,
      requestId: new ObjectId().toHexString(),
      selected: quote.items,
    });
  }
  if (operation !== 'record' || input.confirm !== quote.return_amount || !validId(input.requestId))
    return res.sendStatus(409);
  if (allocation) {
    // The display echo can reject a stale quote, never choose a tender or account.
    if (input.allocation?.Wallet !== allocation.Wallet || input.allocation.Cash !== allocation.Cash)
      return res.sendStatus(409);
    req.tillWalletReview = allocation;
  } else if (input.allocation !== undefined) return res.sendStatus(409);
  // The native writer calls this before locking and again before posting.
  // Keep the reviewed scope because req.body becomes the native command below.
  req.verifyAssistRefund = async () => {
    const statusCode = await context.currentRefundAccess(req, context, sale, input);
    if (statusCode !== 200) throw Object.assign(new Error('Review refund access.'), { statusCode });
    if (allocation) await verifyWalletAccess();
  };
  req.tillReturnRequestId = input.requestId;
  // Retain the native permission, register, stock, audit and stale-write checks.
  req.body = payload;
  req.assistExpectedRefund = quote.return_amount;
  req.assistRefundVersion = revision;
  if (allocation)
    return require('../helpers/customer-wallet').withWalletWrite(license, sale.customer_id, () =>
      sales.returnSales(req, res)
    );
  return sales.returnSales(req, res);
};
