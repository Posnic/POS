'use strict';
const { ObjectId } = require('mongodb');
const { assignedBranches, includesBranch } = require('../utils/assigned-branches');

// The session's branch is authoritative for operations. A report may select
// other assigned outlets within the same licence without changing that session.
function selectedOutlets(req, raw) {
  const ids = typeof raw === 'string' ? raw.split(',') : raw;
  const allowed = assignedBranches(req.user, req.tenantContext);
  if (
    !Array.isArray(ids) ||
    ids.some(
      (id) => typeof id !== 'string' || !ObjectId.isValid(id) || !includesBranch(allowed, id)
    )
  )
    return null;
  return [...new Set(ids)];
}

async function reportUnit(branches, branchIds, license) {
  const outlets = await branches
    .find(
      {
        _id: { $in: branchIds.map((id) => new ObjectId(id)) },
        license: license,
        is_deleted: { $ne: true },
      },
      {
        projection: {
          currency: 1,
          currencyCode: 1,
          currency_code: 1,
          currencyDigits: 1,
          currency_digits: 1,
          currencySymbol: 1,
          currency_symbol: 1,
          currency_type: 1,
          currency_text: 1,
        },
      }
    )
    .toArray();
  if (!outlets.length || outlets.length !== branchIds.length) return { status: false, data: null };
  const units = outlets.map((branch) => require('../utils/currency').policy(branch));
  const unit = units[0];
  if (
    units.length > 1 &&
    units.some(
      (u) =>
        !u.currencyCode ||
        u.currencyCode !== unit.currencyCode ||
        u.currencyDigits !== unit.currencyDigits
    )
  )
    return { status: false, unitConflict: true };
  return { status: true, unit };
}
module.exports = { selectedOutlets, reportUnit };
