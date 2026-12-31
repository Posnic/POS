'use strict';

const { postedSales } = require('./reportable-sales');

// Use the same outstanding balances and stable ordering on the dashboard
// and in the full report. Callers supply their own authorized scope.
module.exports = function outstandingCustomers(match, unit, options) {
  const history = options?.totalsOnly ? null : options;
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

  const source = [
    { $match: match },
    ...(history
      ? [
          {
            $unset: [
              'wallet_attachment.content',
              'wallet_parent_v1',
              'bill',
              'invoiceOnly',
              'receiptNumber',
            ],
          },
          { $set: { ledger: '$$ROOT' } },
        ]
      : []),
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
                options?.saleMatch || match,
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
              ...(history
                ? {
                    bill: {
                      sale_id: '$_id',
                      date: { $ifNull: ['$date', '$created_date'] },
                      receiptNumber: '$sales_id',
                      pending: '$payment_pending',
                      sale_total: {
                        $cond: [
                          {
                            $and: [
                              valid('$sales_total'),
                              { $gte: ['$sales_total', '$payment_pending'] },
                            ],
                          },
                          '$sales_total',
                          null,
                        ],
                      },
                      invoiceOnly: { $literal: true },
                    },
                  }
                : {}),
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
          branch_id: {
            $convert: { input: '$branch_id', to: 'string', onError: '$branch_id', onNull: null },
          },
          receipt: '$receiptKey',
          ...(history ? { entry: { $cond: [{ $eq: ['$receiptKey', null] }, '$_id', null] } } : {}),
          license: {
            $convert: { input: '$license', to: 'string', onError: '$license', onNull: null },
          },
          unnamed: {
            $cond: [{ $eq: [{ $ifNull: ['$customer_id', null] }, null] }, '$customer_name', null],
          },
        },
        ...(history ? { ledger: { $max: '$ledger' }, bill: { $max: '$bill' } } : {}),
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
  ];
  // Both paged history and the full export validate every linked receipt.
  const balances = {
    ...(history ? { count: { $sum: 1 } } : {}),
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
  };
  const summary = [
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
        ...balances,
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
  ];
  // The till needs even a zero-due wallet, but no ledger rows or invoice details.
  if (options?.totalsOnly)
    return [
      ...source,
      ...summary,
      {
        $project: {
          _id: 0,
          totalAmountDue: 1,
          totalPendingAmount: 1,
          dueReview: 1,
        },
      },
    ];
  // One read keeps the page, count and totals consistent when a delayed
  // ledger entry arrives. Only an authorized customer report uses this path.
  if (history) {
    const order = { $sort: { sortId: -1, 'row.sale_id': -1 } };
    const reconciled = [
      {
        $set: {
          row: {
            $cond: [
              { $and: [{ $ne: ['$bill', null] }, { $ne: ['$ledger', null] }] },
              {
                $mergeObjects: [
                  '$ledger',
                  {
                    receiptNumber: '$bill.receiptNumber',
                    sale_total: { $ifNull: ['$bill.sale_total', '$ledger.sale_total'] },
                  },
                ],
              },
              { $ifNull: ['$ledger', '$bill'] },
            ],
          },
        },
      },
      { $set: { sortId: { $ifNull: ['$row._id', '$row.sale_id'] } } },
    ];
    // Export the current data, never the count cached by an earlier page.
    // Return individual documents so the whole CSV need not fit in one BSON
    // document. Keep attachment or image data out of the export entirely.
    if (history.exportAll)
      return [
        ...source,
        ...reconciled,
        {
          $project: {
            _id: 0,
            sortId: 1,
            totalInAmount: 1,
            totalOutAmount: 1,
            totalPendingAmount: 1,
            invoicePending: 1,
            links: 1,
            walletReview: 1,
            pendingReview: 1,
            hasDebit: 1,
            'row.date': 1,
            'row.created_date': 1,
            'row.updated_date': 1,
            'row.description': 1,
            'row.sale_id': 1,
            'row.receiptNumber': 1,
            'row.type': 1,
            'row.amount': 1,
            'row.pending': 1,
            'row.sale_total': 1,
            'row.invoiceOnly': 1,
          },
        },
        { $setWindowFields: { output: balances } },
        order,
        {
          $project: {
            row: 1,
            totals: {
              count: '$count',
              totalInAmount: '$totalInAmount',
              totalOutAmount: '$totalOutAmount',
              totalPendingAmount: '$totalPendingAmount',
              totalAmountDue: { $subtract: ['$totalInAmount', '$totalOutAmount'] },
              dueReview: { $or: ['$pendingReview', '$walletReview'] },
            },
          },
        },
      ];
    return [
      ...source,
      {
        $facet: {
          totals: summary,
          rows: [
            ...reconciled,
            order,
            { $skip: history.skip },
            { $limit: history.limit },
            { $replaceWith: '$row' },
          ],
        },
      },
    ];
  }
  return [
    ...source,
    ...summary,
    {
      $match: {
        $or: [{ due: { $gt: 0 } }, { pendingReview: true }, { walletReview: true, hasDebit: true }],
      },
    },
    { $sort: { updated_date: -1, '_id.customer_id': 1, '_id.customer_name': 1 } },
  ];
};
