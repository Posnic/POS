'use strict';
const { isDeepStrictEqual } = require('node:util');
const { ObjectId } = require('mongodb');
const mobile = require('./mobile-pos');
const orderLine = require('../utils/order-line');
const { allowed, fail } = mobile;

const blocked = () => fail('Check the refund at the original till before retrying.', 409);
function eligible(req, c) {
  return (
    !!req.handsetDevice &&
    req.user?.access?.sales?.write === true &&
    c.branch.cash_register_enable === false &&
    allowed(req.user, 'sales', 'read') &&
    allowed(req.user, 'sales') &&
    allowed(req.user, 'pos', 'refund') &&
    require('../utils/pos-permission.util').canPos(req.user, 'refund')
  );
}
const identity = ({ license, branchId, userId }) => ({ license, branchId, userId });
function receiptScope(c, entry) {
  return {
    _id: entry.serverId,
    license: c.license,
    branch_id: c.branchId,
    user_id: c.userId,
    billing_transaction_id: 'mobile:' + entry._id,
    payment_mode: 'Cash',
    payment_status: 'Paid',
    cashregister_id: { $exists: false },
    payment_correction_pending: { $exists: false },
    refund_reconciliation_pending: { $exists: false },
  };
}
function cashReceipt(entry) {
  return (
    entry?.state === 'complete' &&
    !Object.hasOwn(entry, 'policyReview') &&
    !Object.hasOwn(entry, 'drawer') &&
    entry.sale?.payment?.method === 'cash' &&
    !!entry.serverId
  );
}
function handsetOwns(req, c, entry) {
  return (
    cashReceipt(entry) &&
    entry._id === mobile.hash([c.license, c.branchId, req.handsetDevice, entry.sale.id].join(':'))
  );
}
// A return posting proves the refund amount, not the original cash tender.
// Compare the handset's minor units with the two stored bill amounts.
function cashPaymentMatches(entry, bill) {
  const { total, payment } = entry.sale;
  return (
    Number.isSafeInteger(total) &&
    total > 0 &&
    Number.isSafeInteger(payment.received) &&
    payment.received >= total &&
    payment.change === payment.received - total &&
    bill?.paid_amount === total / 100 &&
    bill.sales_total === total / 100 &&
    // Older phone invoices omitted both pairs. When present, verify
    // the original tender even if a different pair nets to the same total.
    ((!Object.hasOwn(bill, 'currencyCode') && !Object.hasOwn(bill, 'currencyDigits')) ||
      (bill.currencyCode === entry.sale.currency && bill.currencyDigits === 2)) &&
    ((!Object.hasOwn(bill, 'cash_received') && !Object.hasOwn(bill, 'change_due')) ||
      (bill.cash_received === payment.received / 100 &&
        bill.change_due === payment.change / 100)) &&
    (bill.multi_payment == null ||
      (Array.isArray(bill.multi_payment) && bill.multi_payment.length === 0))
  );
}
// Reconcile all postings on the same bill before acknowledging any one of
// them. A valid individual posting can still exceed the remaining cash.
function returnsFit(total, bill) {
  const transactions = bill.return_refund_transactions;
  const returns = bill.items_return;
  if (
    !Array.isArray(transactions) ||
    !Array.isArray(returns) ||
    transactions.length !== returns.length
  )
    return false;
  const details = new Map();
  for (const row of returns) {
    const detail = row?.returnArray;
    if (!detail?.returnId || details.has(detail.returnId)) return false;
    details.set(detail.returnId, detail);
  }
  let remaining = total;
  for (const tx of transactions) {
    const detail = details.get(tx?.return_id);
    if (
      !detail ||
      typeof tx.amount !== 'number' ||
      !/^[a-f0-9]{24}$/.test(String(tx.return_obj_id))
    )
      return false;
    const amount = Math.round(tx.amount * 100);
    if (
      !Number.isSafeInteger(amount) ||
      amount < 0 ||
      amount > remaining ||
      amount / 100 !== tx.amount ||
      detail.itemsTotalAmount !== tx.amount ||
      String(detail.returnObjId) !== String(tx.return_obj_id) ||
      tx.return_id !== 'RFS' + String(tx.return_obj_id)
    )
      return false;
    remaining -= amount;
    details.delete(tx.return_id);
  }
  return true;
}
function withinLimit(req, amount) {
  const cap = Number(req.user.access?.pos?.refund_max_amount ?? 0);
  return Number.isFinite(cap) && cap >= 0 && (cap === 0 || amount <= cap);
}
function permittedAmount(req, amount) {
  if (!withinLimit(req, amount)) fail('Manager approval is required at the till.', 403);
}
async function confirm(req) {
  const body = req.body || {};
  // Status recovery only. A replacement, transfer or edited selection
  // must never be interpreted as an ordinary cash refund.
  if (Object.keys(body).length !== 1) blocked();
  const { review } = body;
  if (typeof review !== 'string' || !/^[a-f0-9]{24}$/.test(review)) blocked();
  const c = await mobile.context(req);
  if (!eligible(req, c)) fail('Review this return at the till.', 403);
  return reconcile(req, c, review);
}

// Status only. Resolve the review from the original cashier's posted transaction.
// Never dispatch a confirmation to a handler that can start a payment or a return.
async function status(req) {
  const { journal, returnId, amount } = req.body || {};
  if (
    Object.keys(req.body || {}).length !== 3 ||
    typeof journal !== 'string' ||
    !/^[a-f0-9]{64}$/.test(journal) ||
    typeof returnId !== 'string' ||
    !/^RFS[a-f0-9]{24}$/.test(returnId) ||
    !Number.isSafeInteger(amount) ||
    amount <= 0
  )
    blocked();
  const c = await mobile.context(req);
  if (!eligible(req, c)) fail('Review this return at the till.', 403);
  const entry = await req.db.collection('mobile_sales').findOne({ ...identity(c), _id: journal });
  if (!handsetOwns(req, c, entry)) blocked();
  const bill = await req.db
    .collection('sales')
    .findOne(
      { ...receiptScope(c, entry), return_refund_lock: { $exists: false } },
      { projection: { return_refund_transactions: 1 } }
    );
  const transactions = bill?.return_refund_transactions;
  if (!Array.isArray(transactions)) blocked();
  const review = transactions.find((tx) => tx?.return_id === returnId)?.mobile_review_id;
  if (typeof review !== 'string' || !/^[a-f0-9]{24}$/.test(review)) blocked();
  await reconcile(req, c, review, { journal, returnId, amount });
  return { journal, returnId, amount };
}

// Legacy cash-only reviews predate the recovery plan. If one exists,
// require an exact cash allocation before offering or acknowledging status.
function cashPlanMatches(row, entry) {
  // Older postings have neither review field. A modern review must stay
  // bound to its exact sale even when only the refund history was restored.
  if (
    (Object.hasOwn(entry, 'cashDecision') ||
      Object.hasOwn(row, 'cashReview') ||
      Object.hasOwn(row, 'digest')) &&
    (row.cashReview !== 1 ||
      typeof row.digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(row.digest) ||
      row.digest !== entry.digest)
  )
    return false;
  if (!Object.hasOwn(row, 'recovery')) return true;
  const amount = Math.round(row.amount * 100);
  return isDeepStrictEqual(row.recovery, {
    review: String(row._id),
    amount,
    cash: amount,
    digital: 0,
  });
}

async function reconcile(req, c, review, expected) {
  const filter = { ...identity(c), device: req.handsetDevice, _id: new ObjectId(review) };
  const reviews = req.db.collection('mobile_return_reviews');
  const row = await reviews.findOne(filter);
  if (
    !row ||
    row.transfer ||
    row.replacement ||
    !['processing', 'complete', 'rejected'].includes(row.state)
  )
    blocked();
  // Checking an existing posting never grants the right to create another.
  // A catalogue grant may have expired while the handset was disconnected.
  if (typeof row.journal !== 'string' || !/^[a-f0-9]{64}$/.test(row.journal)) blocked();
  const entry = await req.db
    .collection('mobile_sales')
    .findOne({ ...identity(c), _id: row.journal });
  // A completed cash review can outlive its draft. Missing is distinct
  // from a malformed selection, and never qualifies a processing claim.
  const archived = row.state === 'complete' && !Object.hasOwn(row, 'payload');
  if (
    !handsetOwns(req, c, entry) ||
    !cashPlanMatches(row, entry) ||
    (!archived && String(entry.serverId) !== row.payload?.sales_id) ||
    typeof row.amount !== 'number' ||
    Math.round(row.amount * 100) / 100 !== row.amount
  )
    blocked();
  permittedAmount(req, row.amount);
  const amount = Math.round(row.amount * 100);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > entry.sale.total) blocked();
  const sales = req.db.collection('sales');
  const scope = receiptScope(c, entry);
  // A lost reply must never run the refund again. Only reconcile against the exact posting.
  const bill = await sales.findOne({ ...scope, return_refund_lock: { $exists: false } });
  if (!cashPaymentMatches(entry, bill)) blocked();
  if (row.state === 'rejected') {
    // A closed review is not an acknowledgement. A stale receipt, a pending
    // ledger entry or a different handset must retain the ordinary warning.
    const transactions = bill.return_refund_transactions ?? [];
    if (
      expected ||
      row.cashReview !== 1 ||
      !entry.digest ||
      entry.digest !== row.digest ||
      ['transfer', 'replacement', 'recovery', 'outcome'].some((k) => Object.hasOwn(row, k)) ||
      row.version !== require('../utils/refund-version').version(bill) ||
      row.payload?.expected_return_count !== transactions.length ||
      !returnsFit(entry.sale.total, {
        ...bill,
        return_refund_transactions: transactions,
        items_return: bill.items_return ?? [],
      }) ||
      transactions.some((tx) => String(tx.mobile_review_id) === review)
    )
      blocked();
    throw Object.assign(new Error('This review is closed. Check refund history at the till.'), {
      status: 409,
      closedCashReview: review,
    });
  }
  if (!returnsFit(entry.sale.total, bill)) blocked();
  const outcome = recordedRefund(bill, c, review, amount, archived ? null : row.payload, entry);
  if (
    !outcome ||
    (Object.hasOwn(row, 'outcome') && !isDeepStrictEqual(row.outcome, outcome)) ||
    (expected &&
      (expected.journal !== row.journal ||
        expected.amount !== amount ||
        expected.returnId !== outcome.returnId))
  )
    blocked();
  const exact = {
    ...filter,
    journal: row.journal,
    amount: row.amount,
    version: row.version,
    cashReview: Object.hasOwn(row, 'cashReview') ? 1 : { $exists: false },
    digest: Object.hasOwn(row, 'digest') ? entry.digest : { $exists: false },
    recovery: Object.hasOwn(row, 'recovery') ? { $eq: row.recovery } : { $exists: false },
    payload: archived ? { $exists: false } : { $eq: row.payload },
    transfer: null,
    replacement: null,
  };
  if (row.state !== 'complete')
    await reviews.updateOne(
      {
        ...exact,
        state: 'processing',
        // A concurrent result must survive even if the review still says processing.
        outcome: Object.hasOwn(row, 'outcome') ? { $eq: row.outcome } : { $exists: false },
      },
      {
        $set: Object.hasOwn(row, 'outcome')
          ? { state: 'complete' }
          : { state: 'complete', outcome },
      }
    );
  const persisted = await reviews.findOne({ ...exact, state: 'complete' });
  if (!isDeepStrictEqual(persisted?.outcome, outcome)) blocked();
  return outcome;
}
// The original posting must explicitly record zero restock for damaged units.
function stockProof(line) {
  return line.refund_condition === 'damaged'
    ? line.restocked_quantity === 0
    : line.refund_condition == null && !Object.hasOwn(line, 'restocked_quantity');
}
// Compare persisted line identities, never array positions or display names.
// Archived completed reviews may no longer have a draft. A processing review must.
function sameSelection(expected, posted) {
  if (!Array.isArray(expected) || expected.length !== posted.length) return false;
  const keys = new Map();
  for (const line of expected) {
    if (!line) return false;
    const key = orderLine.key(line);
    if (!key || keys.has(key)) return false;
    keys.set(key, line);
  }
  for (const line of posted) {
    if (!line) return false;
    const key = orderLine.key(line);
    const selected = keys.get(key);
    if (
      !selected ||
      !stockProof(line) ||
      (selected.refund_condition ?? null) !== (line.refund_condition ?? null) ||
      orderLine.id(selected) !== orderLine.id(line) ||
      !orderLine.product(line) ||
      orderLine.product(selected) !== orderLine.product(line) ||
      !Number.isFinite(line.item_quantity) ||
      line.item_quantity <= 0 ||
      selected.item_quantity !== line.item_quantity
    )
      return false;
    keys.delete(key);
  }
  return keys.size === 0;
}
// Even with a saved draft, reconcile the original handset journal
// and require returned plus remaining units to account for each selected item.
function quantitiesMatch(entry, bill, posted, archived) {
  const basket = entry?.sale?.cart?.lines;
  const lines = entry?.lines ?? basket;
  // Pricing maps each submitted line once, in order. Enriched names and tax
  // facts may differ, but the original units and identities must still agree.
  if (
    entry?.lines != null &&
    (!Array.isArray(basket) ||
      !Array.isArray(lines) ||
      lines.length !== basket.length ||
      lines.some((line, i) => {
        const source = basket[i];
        return (
          !line ||
          !source ||
          line.id !== source.id ||
          line.itemId !== source.itemId ||
          line.quantity !== source.quantity ||
          line.price !== source.price ||
          (line.quantityScale ?? 1) !== (source.quantityScale ?? 1)
        );
      }))
  )
    return false;
  if (!Array.isArray(lines) || !Array.isArray(bill.items)) return false;
  const quick = require('../utils/mobile-quick-line');
  const groups = [
    quick.identify(entry._id, bill.items),
    ...(bill.items_return ?? []).map((row) => row?.returnArray?.returnValue),
  ];
  const keys = quick.receiptKeys(entry._id, lines, groups.flat());
  const sold = new Map(lines.map((line, index) => [keys[index], line]));
  if (sold.size !== lines.length) return false;
  const accounted = new Map();
  for (const group of groups) {
    if (!Array.isArray(group)) return false;
    for (const line of group) {
      const key = orderLine.key(line);
      const source = sold.get(key);
      if (posted === null) {
        if (!source || !key) return false;
        if (source.itemId) {
          if (orderLine.product(line) !== source.itemId) return false;
        } else if (
          line.item_id ||
          !orderLine.id(line) ||
          line.item_name !== source.name ||
          Math.round(line.item_price * 100) !== source.price
        )
          return false;
      }
      const scale = archived ? 1 : (source?.quantityScale ?? 1);
      const units = Math.round(line.item_quantity * scale);
      const sum = (accounted.get(key) || 0) + units;
      if (
        (scale !== 1 && scale !== 1000) ||
        !Number.isSafeInteger(units) ||
        units < 0 ||
        units / scale !== line.item_quantity ||
        !Number.isSafeInteger(sum)
      )
        return false;
      accounted.set(key, sum);
    }
  }
  // New cash reviews must account for the entire receipt before any posting.
  if (posted === null) {
    for (const [key, source] of sold) {
      if (
        !(source.quantity > 0) ||
        accounted.get(key) / (source.quantityScale ?? 1) !== source.quantity
      )
        return false;
    }
    return true;
  }
  for (const line of posted) {
    const key = orderLine.key(line);
    const source = sold.get(key);
    const scale = archived ? 1 : (source?.quantityScale ?? 1);
    if (
      !source ||
      !key ||
      !stockProof(line) ||
      line.item_quantity <= 0 ||
      accounted.get(key) / scale !== source.quantity
    )
      return false;
    if (source.itemId) {
      if (
        orderLine.product(line) !== source.itemId ||
        (source.modifiers || source.savings || source.details ? source.id : '') !==
          orderLine.id(line)
      )
        return false;
    } else if (
      line.item_id ||
      !orderLine.id(line) ||
      line.refund_condition === 'damaged' ||
      line.item_name !== source.name ||
      Math.round(line.item_price * 100) !== source.price
    )
      return false;
    sold.delete(key);
  }
  return true;
}
function recordedRefund(bill, c, review, amount, payload, entry) {
  const transactions = bill?.return_refund_transactions;
  if (!Array.isArray(transactions) || !Array.isArray(bill.items_return)) return null;
  const matches = transactions.filter((x) => x?.mobile_review_id === review);
  if (matches.length !== 1) return null;
  const [tx] = matches;
  const rows = bill.items_return.filter((r) => r?.returnArray?.returnId === tx.return_id);
  if (
    !/^[a-f0-9]{24}$/.test(String(tx.return_obj_id)) ||
    tx.return_id !== 'RFS' + String(tx.return_obj_id) ||
    Object.hasOwn(tx, 'cashregister_id') ||
    transactions.filter((x) => x?.return_id === tx.return_id).length !== 1 ||
    rows.length !== 1 ||
    tx.amount !== amount / 100 ||
    String(tx.created_by) !== String(c.userId)
  )
    return null;
  const detail = rows[0].returnArray;
  if (
    Object.hasOwn(detail, 'cashregister_id') ||
    String(detail.returnObjId) !== String(tx.return_obj_id) ||
    detail.itemsTotalAmount !== tx.amount ||
    !Array.isArray(detail.returnValue) ||
    !detail.returnValue.length ||
    detail.returnValue.length !== tx.item_count
  )
    return null;
  try {
    if (!detail.returnValue.every((line) => line?.return_id === tx.return_id)) return null;
    const archived = payload === null;
    if (!archived && !sameSelection(payload?.items_return, detail.returnValue)) return null;
    if (!quantitiesMatch(entry, bill, detail.returnValue, archived)) return null;
  } catch {
    // A malformed stored line ID must not break the rest of the receipt list.
    return null;
  }
  return { review, amount, returnId: String(tx.return_id) };
}

// Only offer status recovery for a posted, reconciled cash return. With no
// remaining line keys the handset can check this review but cannot submit a new one.
async function offerRecovery(req, c, page, pending) {
  if (!eligible(req, c)) return;
  const candidates = page.filter(
    (row) =>
      (pending.has(row._id) && handsetOwns(req, c, row)) ||
      (!pending.has(row._id) && row.cashHistory?.length && cashReceipt(row))
  );
  if (!candidates.length) return;
  const bills = await req.db
    .collection('sales')
    .find(
      {
        $or: candidates.map((row) => receiptScope(c, row)),
        return_refund_lock: { $exists: false },
      },
      {
        projection: {
          'items.item_id': 1,
          'items.item_quantity': 1,
          'items.line_id': 1,
          'items.item_status': 1,
          'items.item_name': 1,
          'items.item_price': 1,
          items_return: 1,
          return_refund_transactions: 1,
          billing_transaction_id: 1,
          paid_amount: 1,
          sales_total: 1,
          currencyCode: 1,
          currencyDigits: 1,
          cash_received: 1,
          change_due: 1,
          multi_payment: 1,
        },
      }
    )
    .toArray();
  const linked = new Map(bills.map((bill) => [bill.billing_transaction_id, bill]));
  for (const row of candidates) {
    const claim = pending.get(row._id);
    const bill = linked.get('mobile:' + row._id);
    const posted = new Set(
      Array.isArray(bill?.return_refund_transactions)
        ? bill.return_refund_transactions.map((tx) => tx?.mobile_review_id)
        : []
    );
    const linkedReview =
      (claim && posted.has(claim.review)) ||
      row.cashHistory?.some((saved) => posted.has(String(saved._id)));
    const paid = bill && cashPaymentMatches(row, bill);
    if (bill && linkedReview && (!paid || !returnsFit(row.sale.total, bill))) {
      row.refundReviewRequired = true;
      pending.delete(row._id);
    }
    // Keep independently verified postings visible when another return is
    // disputed. A changed tender invalidates the entire receipt.
    if (!paid) continue;
    if (row.cashHistory?.length) {
      // Completed recoveries are history only. Do not grant a new return action.
      const history = [];
      const recorded = [];
      const exchanges = [];
      for (const saved of row.cashHistory) {
        // A partial restore may keep one posting but lose a later one.
        // A completed review tied to itself warrants a warning, never an amount.
        if (!posted.has(String(saved._id))) {
          if (
            saved.outcome?.review === String(saved._id) &&
            (saved.payloadType === 'missing' || saved.payload?.sales_id === String(row.serverId))
          )
            row.refundReviewRequired = true;
          continue;
        }
        const amount = Number.isFinite(saved.amount) ? Math.round(saved.amount * 100) : NaN;
        const outcome = saved.outcome;
        if (
          !Number.isSafeInteger(amount) ||
          amount <= 0 ||
          amount > row.sale.total ||
          amount / 100 !== saved.amount ||
          (saved.payloadType !== 'missing' && saved.payload?.sales_id !== String(row.serverId)) ||
          outcome?.review !== String(saved._id) ||
          outcome.amount !== amount ||
          !cashPlanMatches(saved, row)
        ) {
          row.refundReviewRequired = true;
          continue;
        }
        const proof = recordedRefund(
          bill,
          c,
          outcome.review,
          amount,
          saved.payloadType === 'missing' ? null : saved.payload,
          row
        );
        if (proof && outcome.replacement) {
          // A return used for an exchange is not a second cash handover.
          // Keep its ledger reference only after matching the replacement bill.
          try {
            await require('./mobile-exchanges').completedOutcome(
              req,
              row,
              {
                ...saved,
                ...identity(c),
              },
              proof
            );
            recorded.push(proof.returnId);
            exchanges.push({
              returnId: proof.returnId,
              amount: proof.amount,
              replacementTotal: outcome.replacement.total,
            });
          } catch (error) {
            if ((error.status ?? error.statusCode) !== 409) throw error;
            row.refundReviewRequired = true;
          }
        } else if (proof && isDeepStrictEqual(proof, outcome)) {
          recorded.push(proof.returnId);
          history.push({ returnId: proof.returnId, amount: proof.amount });
        } else {
          row.refundReviewRequired = true;
        }
      }
      if (history.length) row.recordedCash = history;
      if (exchanges.length && !row.refundReviewRequired) row.recordedExchanges = exchanges;
      if (recorded.length && (!claim || row.refundReviewRequired)) row.recordedIds = recorded;
      if (row.refundReviewRequired) {
        pending.delete(row._id);
        continue;
      }
    }
    if (row.refundReviewRequired || !claim || !withinLimit(req, claim.amount / 100)) continue;
    const proof = recordedRefund(bill, c, claim.review, claim.amount, row.cashSelection, row);
    if (
      Object.hasOwn(row, 'cashOutcome') &&
      (!proof || !isDeepStrictEqual(row.cashOutcome, proof))
    ) {
      row.refundReviewRequired = true;
      pending.delete(row._id);
      continue;
    }
    if (!proof) {
      if (posted.has(claim.review)) row.refundReviewRequired = true;
      continue;
    }
    const ids = bill.items_return.map((r) => r?.returnArray?.returnId);
    if (ids.every(Boolean)) {
      row.recoveryIds = ids.map(String);
      row.cashStatus = { returnId: proof.returnId, amount: proof.amount };
    }
  }
}
// Other tender types have their own checks. If either side records a cash
// sale, both sides must describe the same cash payment.
function splitCashMatches({ payment, total }, bill) {
  if (
    !require('./mobile-digital-refunds').cashOnly(payment) ||
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    bill.payment_mode !== 'Multiple' ||
    bill.paid_amount !== total / 100 ||
    bill.sales_total !== total / 100 ||
    !isDeepStrictEqual(bill.multi_payment, { Cash: total / 100 }) ||
    !Array.isArray(bill.mobile_tenders) ||
    bill.mobile_tenders.length !== payment.rows.length
  )
    return false;
  const seen = new Set();
  let due = total;
  for (const [i, row] of payment.rows.entries()) {
    const { id, label, received, applied, change } = row;
    if (
      typeof id !== 'string' ||
      !id ||
      seen.has(id) ||
      !Number.isSafeInteger(received) ||
      received < applied ||
      applied !== Math.min(due, received) ||
      change !== received - applied ||
      !isDeepStrictEqual(bill.mobile_tenders[i], { id, label, received, applied, change })
    )
      return false;
    seen.add(id);
    due -= applied;
  }
  return due === 0;
}
function consistentCashSource(entry, bill, requested = 0) {
  if (!bill || !entry?.sale?.payment) return false;
  const cash = entry.sale.payment.method === 'cash';
  const multiple = entry.sale.payment.method === 'multiple';
  if (!cash && !multiple) return bill.payment_mode !== 'Cash';
  if (
    (multiple
      ? !splitCashMatches(entry.sale, bill)
      : bill.payment_mode !== 'Cash' || !cashPaymentMatches(entry, bill)) ||
    !Number.isSafeInteger(requested) ||
    requested < 0 ||
    requested > entry.sale.total
  )
    return false;
  try {
    if (!quantitiesMatch(entry, bill, null, false)) return false;
  } catch {
    // Malformed receipt data must not break other results in the history list.
    return false;
  }
  // New bills may initialize only one of the arrays. Missing is equivalent
  // to empty here only if neither side contains a posting.
  const empty = (key) =>
    !Object.hasOwn(bill, key) || (Array.isArray(bill[key]) && bill[key].length === 0);
  if (empty('items_return') && empty('return_refund_transactions')) return true;
  return returnsFit(entry.sale.total - requested, bill);
}
// Use the same receipt facts for listing and the check under the refund lock.
const quantityProjection = {};
for (const prefix of ['items', 'items_return.returnArray.returnValue']) {
  for (const field of [
    'item_id',
    'line_id',
    'item_status',
    'item_name',
    'item_price',
    'item_quantity',
  ])
    quantityProjection[prefix + '.' + field] = 1;
}
module.exports = {
  quantityProjection,
  offerRecovery,
  confirm,
  status,
  recordedRefund,
  cashPlanMatches,
  consistentCashSource,
};
