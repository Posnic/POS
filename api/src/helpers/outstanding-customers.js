'use strict';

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
  const noUnit = { $and: [{ $eq: [code, null] }, { $eq: [places, null] }] };
  const stamped = { $and: [{ $eq: ['$wallet_unit_v1', true] }, currencyMatches] };

  return [
    { $match: match },
    // Invoice-only debits can have no wallet stamp. Match the actual
    // receipt by its indexed ID and prove its scope before using its unit.
    {
      $set: {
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
      $lookup: {
        from: 'sales',
        localField: 'receiptKey',
        foreignField: '_id',
        as: 'verifiedReceipt',
        let: {
          buyer: '$customer_id',
          outlet: '$branch_id',
          shop: '$license',
          outstanding: pending,
        },
        pipeline: [
          {
            $match: {
              _id: { $type: 'objectId' },
              customer_id: { $ne: null },
              sale_process: { $in: ['Add', 'Edit', 'PartialReturn'] },
              payment_status: /^(unpaid|pending|partial|partial[l]?y paid)$/i,
              status: { $nin: ['cancelled', 'Cancelled', 'void', 'voided'] },
              deleted: { $ne: true },
              is_deleted: { $ne: true },
              training: { $ne: true },
              is_training: { $ne: true },
              $expr: {
                $and: [
                  { $eq: ['$customer_id', '$$buyer'] },
                  { $eq: ['$branch_id', '$$outlet'] },
                  { $eq: ['$license', '$$shop'] },
                  { $eq: ['$payment_pending', '$$outstanding'] },
                  currencyMatches,
                ],
              },
            },
          },
          { $project: { _id: 1 } },
        ],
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
                      $and: [
                        { $or: [noUnit, currencyMatches] },
                        { $eq: [{ $size: '$verifiedReceipt' }, 1] },
                      ],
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
    {
      $group: {
        _id: {
          customer_id: '$customer_id',
          // Independent ledger IDs and sale IDs occupy different namespaces.
          branch_id: '$branch_id',
          receipt: '$receiptKey',
          standalone: { $cond: [{ $eq: ['$receiptKey', null] }, '$_id', null] },
        },
        links: { $sum: 1 },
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
        totalPendingAmount: { $sum: '$totalPendingAmount' },
        hasDebit: { $max: '$hasDebit' },
        pendingReview: { $max: { $or: ['$pendingReview', { $gt: ['$links', 1] }] } },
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
