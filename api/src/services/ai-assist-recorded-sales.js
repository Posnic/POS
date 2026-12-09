'use strict';

// A settled table ticket retains its KOT process. Keep this condition separate
// from receipt-number and tenant filters, which can each have their own $or.
function recordedSales() {
  return {
    $and: [
      {
        $or: [
          { sale_process: { $in: ['Add', 'Edit', 'PartialReturn'] } },
          { sale_process: 'KOT', payment_status: 'Paid', was_kot_proceeded: true },
        ],
      },
    ],
  };
}

// Receipt totals have used three field names across till versions. Coerce
// numeric strings, preserving a genuine zero and rejecting invalid BSON types.
function recordedAmounts() {
  return [
    { $set: { amount: { $ifNull: ['$items_total', { $ifNull: ['$sales_total', '$total'] }] } } },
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
  const active = await db
    .collection('user_sessions')
    .findOne(
      {
        license: licenseId,
        branch_id: branchId,
        user_id: req.user._id,
        is_active: true,
        logout_time: null,
      },
      { projection: { login_time: 1 }, sort: { login_time: -1 } }
    );
  const from = active?.login_time && new Date(active.login_time),
    now = new Date();
  return from && Number.isFinite(+from) && from <= now ? { $gte: from, $lte: now } : null;
}
module.exports = { recordedSales, recordedAmounts, receiptSessionDates };
