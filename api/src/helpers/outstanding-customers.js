'use strict';

const { postedSales } = require('./reportable-sales');

// Use the same outstanding balances and stable ordering on the dashboard
// and in the full report. Callers supply their own authorized scope.
module.exports = function outstandingCustomers(match, unit) {
  const digits = unit?.currencyDigits ?? 2;
  // Match the recorded denomination before adding any values. A missing
  // stamp on a wallet deposit cannot be repaired from the current outlet.
  const code = { $ifNull: ['$currencyCode', '$currency_code', null] };
  const places = { $ifNull: ['$currencyDigits', '$currency_digits', null] };
  const currencyMatches = {
    $and: [
      Boolean(unit?.currencyCode),
      { $eq: [code, unit?.currencyCode || ''] },
      { $eq: [places, digits] },
      { $eq: [{ $ifNull: ['$currency_code', code] }, code] },
      { $eq: [{ $ifNull: ['$currency_digits', places] }, places] },
    ],
  };
  const valid = (amount) => ({
    $cond: [
      { $isNumber: amount },
      {
        $and: [
          { $gte: [amount, 0] },
          { $lte: [amount, Number.MAX_SAFE_INTEGER / 10 ** digits] },
          { $eq: [amount, { $round: [amount, digits] }] },
        ],
      },
      false,
    ],
  });
  const linked = { $ne: [{ $ifNull: ['$sale_id', null] }, null] };
  const pending = { $ifNull: ['$pending', 0] };
  const noUnit = {
    $eq: [
      { $ifNull: ['$currencyCode', '$currency_code', '$currencyDigits', '$currency_digits', null] },
      null,
    ],
  };
  const stamped = { $and: [{ $eq: ['$wallet_unit_v1', true] }, currencyMatches] };

  return [
    { $match: match },
    // A ledger row can have no wallet stamp when only the invoice is unpaid.
    // Never let ledger input supply a receipt balance.
    {
      $set: {
        invoicePending: { $literal: null },
        receiptKey: {
          $cond: [
            { $and: [linked, { $ne: [pending, 0] }] },
            { $convert: { input: '$sale_id', to: 'objectId', onError: null, onNull: null } },
            null,
          ],
        },
      },
    },
    {
      $set: {
        walletOK: {
          $or: [
            { $eq: [{ $ifNull: ['$amount', 0] }, 0] },
            { $and: [stamped, valid('$amount'), { $in: ['$type', ['in', 'out']] }] },
          ],
        },
        pendingOK: {
          $or: [
            { $eq: [pending, 0] },
            {
              $and: [
                valid(pending),
                {
                  $cond: [
                    linked,
                    {
                      $and: [{ $or: [noUnit, currencyMatches] }, { $ne: ['$receiptKey', null] }],
                    },
                    currencyMatches,
                  ],
                },
              ],
            },
          ],
        },
      },
    },
    // The sale can arrive before its ledger entry. Apply the same authorization
    // and customer filters on both collections, then reconcile by receipt.
    {
      $unionWith: {
        coll: 'sales',
        pipeline: [
          {
            $match: {
              $and: [
                match,
                postedSales(['Add', 'Edit', 'PartialReturn']),
                {
                  _id: { $type: 'objectId' },
                  customer_id: { $nin: [null, ''], $exists: true },
                  status: { $nin: ['cancelled', 'Cancelled', 'void', 'voided'] },
                  payment_status: /^(unpaid|pending|partial|partial[l]?y paid)$/i,
                  payment_pending: { $gt: 0 },
                },
              ],
            },
          },
          {
            $project: {
              license: 1,
              branch_id: 1,
              customer_id: 1,
              customer_name: 1,
              updated_date: 1,
              created_date: { $ifNull: ['$created_date', '$date'] },
              receiptKey: '$_id',
              walletOK: { $literal: true },
              pendingOK: { $and: [currencyMatches, valid('$payment_pending')] },
              invoicePending: '$payment_pending',
            },
          },
        ],
      },
    },
    {
      $group: {
        _id: {
          customer_id: '$customer_id',
          // Independent ledger IDs and sale IDs occupy different namespaces.
          branch_id: '$branch_id',
          receipt: '$receiptKey',
          license: '$license',
          unnamed: {
            $cond: [{ $eq: [{ $ifNull: ['$customer_id', null] }, null] }, '$customer_name', null],
          },
        },
        links: {
          $sum: {
            $cond: [
              { $and: [{ $ne: ['$receiptKey', null] }, { $eq: ['$invoicePending', null] }] },
              1,
              0,
            ],
          },
        },
        invoicePending: { $max: '$invoicePending' },
        // Sort customer groups by their last ledger change, including older
        // entries that only have a creation timestamp.
        latest: {
          $max: {
            at: { $ifNull: ['$updated_date', '$created_date', null] },
            name: { $ifNull: ['$customer_name', ''] },
          },
        },
        totalInAmount: {
          $sum: {
            $cond: [{ $and: ['$walletOK', { $eq: ['$type', 'in'] }] }, '$amount', 0],
          },
        },
        totalOutAmount: {
          $sum: {
            $cond: [{ $and: ['$walletOK', { $eq: ['$type', 'out'] }] }, '$amount', 0],
          },
        },
        totalPendingAmount: { $sum: { $cond: ['$pendingOK', pending, 0] } },
        walletReview: { $max: { $not: ['$walletOK'] } },
        pendingReview: { $max: { $not: ['$pendingOK'] } },
        hasDebit: { $max: { $and: [{ $eq: ['$type', 'out'] }, { $gt: ['$amount', 0] }] } },
      },
    },
    // A replayed receipt must not inflate sales pending or wallet use.
    // Keep the customer visible, but withhold ambiguous totals for review.
    {
      $group: {
        _id: {
          customer_id: '$_id.customer_id',
          unnamed: {
            $cond: [{ $eq: [{ $ifNull: ['$_id.customer_id', null] }, null] }, '$latest.name', null],
          },
        },
        latest: { $max: '$latest' },
        totalInAmount: { $sum: '$totalInAmount' },
        totalOutAmount: { $sum: '$totalOutAmount' },
        totalPendingAmount: { $sum: { $ifNull: ['$invoicePending', '$totalPendingAmount'] } },
        hasDebit: { $max: '$hasDebit' },
        pendingReview: {
          $max: {
            $or: [
              '$pendingReview',
              { $gt: ['$links', 1] },
              {
                $and: [{ $eq: ['$links', 1] }, { $ne: ['$invoicePending', '$totalPendingAmount'] }],
              },
            ],
          },
        },
        walletReview: {
          $max: {
            $or: [
              '$walletReview',
              {
                $and: [
                  { $gt: ['$links', 1] },
                  { $or: [{ $gt: ['$totalInAmount', 0] }, { $gt: ['$totalOutAmount', 0] }] },
                ],
              },
            ],
          },
        },
      },
    },
    {
      $addFields: {
        '_id.customer_name': '$latest.name',
        updated_date: '$latest.at',
        totalAmountDue: { $subtract: ['$totalInAmount', '$totalOutAmount'] },
        dueReview: { $or: ['$walletReview', '$pendingReview'] },
      },
    },
    {
      $addFields: {
        due: {
          $cond: [
            {
              $and: [{ $lt: ['$totalAmountDue', 0] }, { $gte: ['$totalPendingAmount', 0] }],
            },
            {
              $round: [{ $add: ['$totalPendingAmount', { $abs: '$totalAmountDue' }] }, digits],
            },
            { $round: ['$totalPendingAmount', digits] },
          ],
        },
      },
    },
    {
      $match: {
        $or: [{ due: { $gt: 0 } }, { pendingReview: true }, { walletReview: true, hasDebit: true }],
      },
    },
    { $sort: { updated_date: -1, '_id.customer_id': 1, '_id.customer_name': 1 } },
  ];
};
