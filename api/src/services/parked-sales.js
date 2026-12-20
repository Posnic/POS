const { ObjectId } = require('mongodb');

// Check the original selection as well as the repository snapshot. A
// cashier reviewing a hold did not authorize deletion of a later payment.
function deletionConflict(sales) {
  if (!sales.some(sale => String(sale?.sale_process).toLowerCase() === 'hold')) return null;
  return {
    status: false,
    statusCode: 409,
    data: null,
    message: 'Parked sales may have reserved stock. Review them in New Sale and exclude them from deletion.',
  };
}

// Legacy rows can lack branch_id. Never let a stale legacy value override it.
function branchMatch(branch) {
  return [{ branch_id: branch }, { branch_id: null, branch }];
}

// Clearing is a shared list action, not a financial void or hard deletion.
// Separate immutable markers avoid rewriting financial sales during offline sync.
function branchScope({ branchId, licenseId, userId }) {
  // The authenticated controller passes a BSON ObjectId for real tenants.
  // Keep its type when matching sales and writing a synced visibility marker.
  const license =
    licenseId &&
    licenseId._bsontype === 'ObjectId' &&
    typeof licenseId.toHexString === 'function' &&
    ObjectId.isValid(licenseId)
      ? new ObjectId(licenseId.toHexString())
      : typeof licenseId === 'string' && licenseId.trim()
        ? ObjectId.isValid(licenseId) && /^[a-f\d]{24}$/i.test(licenseId)
          ? new ObjectId(licenseId)
          : licenseId
        : null;
  if (!ObjectId.isValid(String(branchId || '')) || !license || !userId)
    throw new Error('A signed-in branch is required to clear parked sales.');
  const branch = new ObjectId(String(branchId));
  return {
    license, branch, userId,
    filter: {
      license, sale_process: 'Hold', hold_cancellation: { $exists: false },
      $or: branchMatch(branch),
    },
  };
}

// Bind confirmation to the full visible set, including rows past the first
// page. Never accept a list of sale IDs or branch ownership from a client.
async function visibleSet(db, { filter, license, branch, userId }) {
  const sales = await db.collection('sales').aggregate([
    { $match: filter },
    { $project: { _id: 1, license: 1, sale_process: 1, updated_date: 1 } },
    ...visibilityStages(),
    { $sort: { _id: 1 } },
  ]).toArray();
  const revision = require('../utils/order-request-fingerprint')({
    actor: String(userId), branch: String(branch), license: String(license),
    rows: sales.map(row => [String(row._id), row.updated_date instanceof Date ? row.updated_date.getTime() : String(row.updated_date || '')]),
  });
  return { sales, revision };
}

async function reviewClear(db, scope) {
  const { sales, revision } = await visibleSet(db, branchScope(scope));
  return { count: sales.length, revision };
}

async function clearAll(db, scope) {
  const context = branchScope(scope);
  const { filter, branch, license, userId } = context;
  const now = new Date();
  let sales;
  if (scope.revision !== undefined) {
    const reviewed = await visibleSet(db, context);
    if (reviewed.revision !== scope.revision) return { changed: true };
    sales = reviewed.sales;
  } else {
    // Classic has already confirmed the branch-wide action.
    sales = await db.collection('sales').find(filter).project({ _id: 1 }).toArray();
  }
  let cleared = 0;
  for (let i = 0; i < sales.length; i += 500) {
    const result = await db.collection('settings').bulkWrite(
      sales.slice(i, i + 500).map((sale) => ({
        updateOne: {
          filter: { _id: 'parked-clear:' + String(sale._id) },
          update: {
            $setOnInsert: {
              kind: 'parked_sale_clearance',
              branch_id: branch,
              license,
              parked_sale_id: sale._id,
              cleared_by: String(userId),
              created_date: now,
              updated_date: now,
            },
          },
          upsert: true,
        },
      }))
    );
    cleared += result.upsertedCount || 0;
  }
  return { cleared };
}

function visibilityStages() {
  return [
    {
      $lookup: {
        from: 'settings',
        let: { key: { $concat: ['parked-clear:', { $toString: '$_id' }] }, tenant: '$license' },
        pipeline: [
          {
            $match: {
              kind: 'parked_sale_clearance',
              $expr: { $and: [{ $eq: ['$_id', '$$key'] }, { $eq: ['$license', '$$tenant'] }] },
            },
          },
        ],
        as: '_parkedClearance',
      },
    },
    {
      $match: {
        'hold_cancellation.state': { $ne: 'complete' },
        $or: [{ 'hold_cancellation.state': 'releasing' }, { sale_process: { $ne: 'Hold' } }, { '_parkedClearance.0': { $exists: false } }],
      },
    },
    { $project: { _parkedClearance: 0 } },
  ];
}

module.exports = { deletionConflict, branchMatch, clearAll, reviewClear, visibilityStages };
