'use strict';

const { moduleAccessAllowed: allowed } = require('../utils/access-resolver');
const { keyFromRequest } = require('../middleware/api-key');

// The pairing is an extra constraint only. It must never select the tenant or user.
function operatorScope(req) {
  const { licenseId, branchId } = req.tenantContext || {};
  if (!licenseId || !branchId || !req.user._id) return false;
  const shopId = require('../utils/mobile-shop-id')(licenseId);
  return [shopId, branchId, req.user._id].join('.');
}

// A signed-in account can be suspended without changing its JWT version or
// soft-delete flag. Older active accounts may not have a status field yet.
function activeOperator(user) {
  return !!user && user.isActive !== false && (user.status == null || user.status === 'active');
}

// Mounted after protect, which verifies the JWT or restores the signed-in POS session.
function requireOperator(req, res, next) {
  if (!req.user || req.isApiKey || req.isScopedApiToken || keyFromRequest(req)) {
    return res.status(403).json({ type: 'error', message: 'Sign in to POS to use AI Assist.' });
  }
  if (!activeOperator(req.user)) {
    return res.status(403).json({
      type: 'error',
      code: 'ASSIST_OPERATOR_INACTIVE',
      message: 'AI Assist requires an active employee account. Contact your shop administrator.',
    });
  }
  // Authentication can succeed without an outlet (for example during
  // startup). Never dispatch Assist against an unvalidated tenant.
  const context = req.tenantContext;
  const license = req.user.license || req.user.license_id;
  if (
    context?.validated !== true ||
    !context.branchId ||
    !context.licenseId ||
    !req.user._id ||
    !license ||
    String(context.licenseId) !== String(license._id || license)
  ) {
    return res.status(403).json({
      type: 'error',
      code: 'ASSIST_OUTLET_REQUIRED',
      message: 'Select an outlet available to your account and try again.',
    });
  }
  const expected = req.headers?.['x-posnic-assist-scope'];
  if (expected !== undefined && expected !== operatorScope(req)) {
    return res.status(403).json({
      type: 'error',
      code: 'ASSIST_PAIRING_CHANGED',
      message:
        'The signed-in shop, outlet or employee has changed. Reconnect before using AI Assist.',
    });
  }
  return next();
}

module.exports = { activeOperator, requireOperator, allowed, operatorScope };
