'use strict';
const { context, fail } = require('../../utils/branch-access');
const { toObjectId } = require('../../utils/tenant-context');
const { installationOwner } = require('../../utils/account-authority');
const units = require('../../json/currency.json').currency;

function currencyOf(branch) {
  const codes = [
    branch.currency_value?.[0]?.currency_text,
    branch.currency_code,
    branch.currency_text,
    branch.currency,
    units.find((c) => c.value === branch.currency_text)?.text,
  ].filter((v) => typeof v === 'string' && /^[A-Z]{3}$/.test(v));
  if (new Set(codes).size !== 1) fail('Check branch currency.');
  return codes[0];
}

async function authorizedScope(req, all = false) {
  const { branch, branchId, license } = await context(req);
  const currency = currencyOf(branch);
  const registrationId = branch.branch_gstin_number?.trim() || 'branch-' + String(branchId);
  let branchIds = [branchId];
  if (all) {
    if (!branch.branch_gstin_number?.trim() || process.env.POSNIC_MANAGED_PROFILE)
      fail('Use the current branch for this installation.');
    const userId = toObjectId(req.user?._id);
    if (!userId) fail('Sign in again.', 403);
    const active = {
      disabled: { $ne: true },
      activate: { $ne: false },
      isActive: { $ne: false },
      is_active: { $ne: false },
    };
    const user = await req.db
      .collection('users')
      .findOne(
        { _id: userId, license, ...active },
        { projection: { usertype: 1, branch_access: 1 } }
      );
    if (!user) fail('Access changed.', 403);
    const assigned = (user.branch_access || []).map((v) => toObjectId(v.branch_id)).filter(Boolean);
    const owner = installationOwner(req.user) && user.usertype === 'super_admin';
    const rows = await req.db
      .collection('branches')
      .find({
        license,
        ...active,
        branch_gstin_number: branch.branch_gstin_number,
        ...(!owner ? { _id: { $in: assigned } } : {}),
      })
      .sort({ _id: 1 })
      .toArray();
    if (!rows.some((r) => String(r._id) === String(branchId))) fail('Access changed.', 403);
    if (rows.some((r) => currencyOf(r) !== currency || r.time_zone !== branch.time_zone))
      fail('Different currencies or timezones require separate reports.');
    branchIds = rows.map((r) => r._id);
  }
  return {
    branch,
    branchId,
    branchIds,
    license,
    scope: {
      tenantId: String(license),
      registrationId,
      currency,
      branchIds: branchIds.map(String),
    },
  };
}
module.exports = { authorizedScope };
