'use strict';

const { postedSales, reportSaleValue } = require('../helpers/reportable-sales');

// A settled table ticket retains its KOT process. Keep this condition separate
// from receipt-number and tenant filters, which can each have their own $or.
function recordedSales({ includeFullyReturned = false } = {}) {
  const processes = ['Add', 'Edit', 'PartialReturn'];
  if (includeFullyReturned) processes.push('FullReturn');
  const filter = postedSales(processes);
  // Receipt operations additionally require the kitchen ticket to be finalised.
  filter.$and.push({ $or: [{ sale_process: { $ne: 'KOT' } }, { was_kot_proceeded: true }] });
  return filter;
}

const { toMinor, fromMinor } = require('../utils/currency');

// Use the same grouping key for trend and receipt summaries. The Indian
// rupee sign identifies INR. Ambiguous symbols such as $ stay separate.
function salesCurrencyGroup(expression) {
  return {
    $let: {
      vars: { label: expression },
      in: { $cond: [{ $eq: ['$$label', '₹'] }, 'INR', '$$label'] },
    },
  };
}

function recordedCode(outletCode) {
  const fallback = { $literal: outletCode };
  const legacy = { $ifNull: ['$currency_code', ''] };
  return {
    $cond: [
      { $ne: [{ $ifNull: ['$currencyCode', ''] }, ''] },
      '$currencyCode',
      { $cond: [{ $ne: [legacy, ''] }, legacy, fallback] },
    ],
  };
}

// Preserve invalid receipts through outlet, date, tender and customer filtering.
// An incomplete amount must invalidate the relevant report, never silently
// reduce its bill count or fall back to the original price after a return.
// A return can span multiple writes. Older sales use a boolean marker and
// current sales store the return ID and start time until reconciliation ends.
function pendingRefund() {
  return { $toBool: { $ifNull: ['$refund_reconciliation_pending', false] } };
}

function receiptAmountExpression() {
  const value = {
    $cond: [{ $eq: ['$sale_process', 'PartialReturn'] }, '$items_total', reportSaleValue(null)],
  };
  // Preserve the receipt through scope and payment filters. Consumers can
  // then reject an incomplete total or explicitly report partial coverage.
  return { $cond: [pendingRefund(), null, recordedDecimal(value)] };
}

function recordedDecimal(value) {
  return {
    $let: {
      vars: { value },
      in: {
        $cond: [
          { $in: [{ $type: '$$value' }, ['decimal', 'double', 'int', 'long', 'string']] },
          { $convert: { input: '$$value', to: 'decimal', onError: null, onNull: null } },
          null,
        ],
      },
    },
  };
}

function receiptValueStages() {
  return [{ $set: { receiptAmount: receiptAmountExpression() } }];
}

function invalidReceiptValue(field = '$receiptAmount') {
  return {
    $or: [{ $eq: [field, null] }, { $lt: [field, 0] }, { $gt: [field, Number.MAX_SAFE_INTEGER] }],
  };
}

function receiptError() {
  return Object.assign(
    new Error(
      'Check receipt totals and remaining balances on partial returns before running this report again.'
    ),
    { statusCode: 409 }
  );
}

function checkedAmount(decimal, currencyDigits) {
  const policy = { currencyDigits };
  if (decimal == null || !Number.isFinite(Number(decimal)) || Number(decimal) < 0)
    throw receiptError();
  try {
    const units = toMinor(decimal.toString(), policy);
    const value = fromMinor(units, policy);
    if (toMinor(value, policy) === units) return value;
  } catch {
    // The amount cannot be safely represented at the recorded precision.
  }
  throw receiptError();
}

// Receipt totals have used three field names across till versions. Coerce
// numeric strings, preserving a genuine zero and rejecting invalid BSON types.
function invoiceAmounts({ grossCollections = false } = {}) {
  // Some older returns retain only the balance and cumulative refunds.
  const legacyAmount = grossCollections
    ? {
        $cond: [
          { $in: ['$sale_process', ['PartialReturn', 'FullReturn']] },
          {
            $let: {
              vars: {
                remaining: recordedDecimal('$items_total'),
                returned: recordedDecimal('$items_return_total'),
              },
              in: {
                $cond: [
                  { $or: [invalidReceiptValue('$$remaining'), invalidReceiptValue('$$returned')] },
                  null,
                  { $add: ['$$remaining', '$$returned'] },
                ],
              },
            },
          },
          '$items_total',
        ],
      }
    : '$items_total';
  const total = { $ifNull: ['$sales_total', { $ifNull: ['$total', legacyAmount] }] };
  if (grossCollections)
    return [
      {
        $set: {
          amount: recordedDecimal(total),
          currencyCode: recordedCode(''),
          currencyDigits: { $ifNull: ['$currencyDigits', '$currency_digits'] },
        },
      },
      { $set: { invalidReceipt: invalidReceiptValue('$amount') } },
    ];
  return [
    {
      $set: { amount: total, currencyDigits: { $ifNull: ['$currencyDigits', '$currency_digits'] } },
    },
    { $match: { amount: { $type: ['double', 'int', 'long', 'decimal', 'string'] } } },
    {
      $set: {
        amount: { $convert: { input: '$amount', to: 'double', onError: null, onNull: null } },
      },
    },
    { $match: { amount: { $gte: 0, $lte: Number.MAX_VALUE } } },
  ];
}

async function receiptSessionDates(req, db) {
  const { licenseId, branchId } = req.tenantContext;
  const active = await db.collection('user_sessions').findOne(
    {
      license: licenseId,
      branch_id: branchId,
      user_id: req.user._id,
      session_id: req.sessionID || { $exists: false },
      is_active: true,
      logout_time: null,
    },
    { projection: { login_time: 1 }, sort: { login_time: -1 } }
  );
  const from = active?.login_time && new Date(active.login_time),
    now = new Date();
  return from && Number.isFinite(+from) && from <= now ? { $gte: from, $lte: now } : null;
}

// Replays identify the original transaction first. Never mask it as missing
// because a shift changed, which could turn a retry into another submission.
async function recoveryWindow(req, db, timestamps) {
  if (req.user.access?.sales?.session_filter !== true) return { allowed: true };
  const dates = await receiptSessionDates(req, db);
  const allowed =
    Boolean(dates) &&
    timestamps.length > 0 &&
    timestamps.every(
      (value) => value instanceof Date && value >= dates.$gte && value <= dates.$lte
    );
  return { allowed, dates };
}

module.exports = {
  pendingRefund,
  recordedDecimal,
  recordedCode,
  salesCurrencyGroup,
  recoveryWindow,
  recordedSales,
  invoiceAmounts,
  receiptSessionDates,
  receiptAmountExpression,
  receiptValueStages,
  invalidReceiptValue,
  receiptError,
  checkedAmount,
};
