'use strict';
const accountAuthority = require('./account-authority');
const { toObjectId } = require('./tenant-context');

function assignedBranches(user, activeBranch) {
  if (accountAuthority.companyOwnerType(String(user?.usertype || user?.role || '').toLowerCase()))
    return null;
  const ids = (Array.isArray(user?.branch_access) ? user.branch_access : [])
    .map((row) => toObjectId(row?.branch_id || row))
    .filter(Boolean);
  if (!ids.length && activeBranch?.validated && activeBranch.branchId)
    ids.push(toObjectId(activeBranch.branchId));
  return ids.filter(Boolean);
}

function includesBranch(ids, target) {
  return ids === null || ids.some((id) => String(id) === String(target));
}

function branchFilter(req) {
  const ids = assignedBranches(req.user, req.tenantContext);
  return {
    ...require('./record-scope').requestScope(req, false),
    ...(ids === null ? {} : { _id: { $in: ids } }),
  };
}

function employeeScope(ids) {
  if (ids === null) return {};
  return {
    'branch_access.branch_id': { $in: ids },
    branch_access: { $not: { $elemMatch: { branch_id: { $nin: ids } } } },
  };
}

async function companyAdministration(req) {
  const ids = assignedBranches(req.user, req.tenantContext);
  if (ids === null) return true;
  if ((req.user?.usertype || req.user?.role) !== 'admin' || !ids.length || !req.db) return false;
  const { license } = require('./record-scope').requestScope(req, false);
  return !(await req.db
    .collection('branches')
    .findOne({ license, _id: { $nin: ids } }, { projection: { _id: 1 } }));
}

function requireAssignedTargets(req, res, next) {
  const ids = assignedBranches(req.user, req.tenantContext);
  const targets = [
    req.params?.id,
    req.body?.target_branch_id,
    req.query?.target_branch_id,
    req.body?.copy_settings_from,
    req.body?.copy_items_from,
  ].filter(Boolean);
  if (!targets.every((id) => includesBranch(ids, id)))
    return res.status(403).json({ type: 'error', message: 'Branch unavailable' });
  next();
}

module.exports = {
  companyAdministration,
  branchFilter,
  assignedBranches,
  includesBranch,
  employeeScope,
  requireAssignedTargets,
};
