const { ObjectId } = require('mongodb');

// Check the original selection as well as the repository snapshot. A
// cashier reviewing a hold did not authorize deletion of a later payment.
function deletionConflict(sales) {
  if (sales.some(sale => sale?.hold_edit_pending)) return {
    status: false, statusCode: 409, data: null,
    message: 'Finish the pending hold payment on the original till before deleting sales.',
  };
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
      license, sale_process: 'Hold', hold_cancellation: { $exists: false }, hold_edit_pending: { $exists: false },
      $or: branchMatch(branch),
    },
  };
}

// Bind confirmation to the full visible set, including rows past the first
// page. Never accept a list of sale IDs or branch ownership from a client.
async function visibleSet(db, { filter, license, branch, userId }) {
  const sales = await db.collection('sales').aggregate([
    { $match: filter },
    { $project: { _id: 1, license: 1, branch_id: 1, branch: 1, sale_process: 1, updated_date: 1 } },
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
  const { branch, license, userId } = context;
  if (typeof scope.revision !== 'string' || !/^[a-f0-9]{64}$/.test(scope.revision))
    return { changed: true };
  const { sales, revision } = await visibleSet(db, context);
  if (revision !== scope.revision) return { changed: true };
  let cleared = 0;
  for (let i = 0; i < sales.length; i += 500) {
    // A settings sync can complete between batches. Reusing the first
    // timestamp would put later inserts behind its push checkpoint.
    const now = new Date();
    const operations = sales.slice(i, i + 500).map((sale) => ({
      updateOne: {
        filter: { _id: 'parked-clear:' + String(sale._id), license, branch_id: branch, kind: 'parked_sale_clearance' },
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
    }));
    try {
      const result = await db.collection('settings').bulkWrite(operations);
      cleared += result.upsertedCount || 0;
    } catch (error) {
      // A marker from a different scope must never be overwritten. Earlier
      // writes may have committed, so the cashier must review the list again.
      if (error.code === 11000) return { changed: true };
      throw error;
    }
  }
  return { cleared };
}

function visibilityStages() {
  return [
    {
      $lookup: {
        from: 'settings',
        let: { key: { $concat: ['parked-clear:', { $toString: '$_id' }] }, tenant: '$license', outlet: { $ifNull: ['$branch_id', '$branch'] } },
        pipeline: [
          {
            $match: {
              kind: 'parked_sale_clearance',
              $expr: { $and: [{ $eq: ['$_id', '$$key'] }, { $eq: ['$license', '$$tenant'] },
                { $eq: ['$branch_id', '$$outlet'] }] },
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
