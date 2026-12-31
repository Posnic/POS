// src/utils/access-resolver.js
//
// Single source of truth for a user's EFFECTIVE access matrix
// (modules → {read, write, delete} + dashboard.financials + plan.read).
//
// TODAY this is just the per-user `access` object stored on the user document,
// so this function is behaviour-identical to the previous inline
// `user.access || user._doc.access`.
//
// This is the SEAM for Phase 1 (roles / permission groups): once reusable roles
// exist, the resolution - merge the assigned role(s) `access` with any per-user
// `access_overrides` - happens HERE, so the ~150 `checkPermission` call-sites
// never change. Keeping the resolution in one place is the whole point.

/**
 * Resolve the effective access matrix for a user.
 * @param {Object} user - the request user (plain object or Mongoose-style _doc)
 * @returns {Object} the access matrix (never null)
 */
function resolveAccess(user) {
  if (!user) return {};
  // Support both plain objects and Mongoose docs, matching the prior behaviour.
  const access = user.access || (user._doc && user._doc.access);
  return access || {};
}

/**
 * Merge a role's access matrix with a user's per-user overrides.
 *
 * Phase 1 assignment model is "one role + per-user tweaks": a user's EFFECTIVE
 * access = the role's `access`, with any leaf in `access_overrides` winning.
 * This is computed at WRITE time (when the role/user changes) and stored back on
 * `user.access`, so `resolveAccess` (and the ~150 checkPermission call-sites)
 * keep reading a plain resolved object with no per-request role lookup.
 *
 * Merge is two levels deep: module → { read, write, delete, financials, ... }.
 * Leaves present in `overrides` replace those in `base`; other leaves are kept.
 *
 * @param {Object} base       the role's access matrix
 * @param {Object} overrides  the user's access_overrides (may be empty/undefined)
 * @returns {Object} the effective access matrix (new object; inputs untouched)
 */
function mergeAccess(base, overrides) {
  const b = base && typeof base === 'object' ? base : {};
  const o = overrides && typeof overrides === 'object' ? overrides : {};
  const out = {};
  const modules = new Set([...Object.keys(b), ...Object.keys(o)]);
  modules.forEach((m) => {
    const bm = b[m] && typeof b[m] === 'object' ? b[m] : {};
    const om = o[m] && typeof o[m] === 'object' ? o[m] : {};
    out[m] = { ...bm, ...om };
  });
  return out;
}

/**
 * Sanitize a POS-actions object posted from the user form into a safe
 * `access.pos` matrix: only whitelisted action keys, booleans coerced
 * strictly (true/'true' only), and the two numeric caps clamped to
 * non-negative numbers. Used for "Custom" users saved without a role, so
 * till gating never rests on an absent (fail-open) pos object.
 *
 * @param {Object} input  the untrusted `pos` object from the form
 * @returns {Object} a complete pos matrix (every action key present)
 */
function sanitizePosInput(input) {
  // Late require to avoid a hard cycle if constants ever import this util.
  const { POS_PERMISSIONS } = require('../constants/roles.constants');
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  Object.values(POS_PERMISSIONS).forEach((k) => {
    // Older forms omit purchasing stages and retain their receiving module permissions.
    if ((k === 'purchase_order_write' || k === 'purchase_receive') && !Object.hasOwn(src, k))
      return;
    out[k] = src[k] === true || src[k] === 'true';
  });
  const cap = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  out.discount_max_percent = cap(src.discount_max_percent);
  out.refund_max_amount = cap(src.refund_max_amount);
  return out;
}

// A legacy role can survive a change to usertype. It must never grant a
// second set of permissions after a demotion.
function effectiveType(user) {
  // Mongoose supplies a synthetic 'staff' default when a legacy account has
  // no usertype. Treat that like the raw Mongo document used by the scheduler.
  const type =
    typeof user?.$isDefault === 'function' && user.$isDefault('usertype')
      ? undefined
      : user?.usertype;
  return String(type || user?.role || '').toLowerCase();
}

function isShopAdmin(user) {
  return ['admin', 'owner', 'super_admin'].includes(effectiveType(user));
}

// Existing store managers can configure checkout unless explicitly restricted.
// Selling or creating customers alone never grants control over required fields.
function canConfigureCheckoutFields(user) {
  const grant = resolveAccess(user).setting?.write;
  if (grant !== undefined) return grant === true;
  return require('./account-authority').storeManagerType(effectiveType(user));
}

function moduleAccessAllowed(user, module, verb) {
  if (!user) return false;
  const acl = resolveAccess(user);
  const values = module === 'sales' ? [acl.sales?.[verb], acl.sale?.[verb]] : [acl[module]?.[verb]];
  if (values.includes(false)) return false;
  if (module === 'pos' && acl.pos_manager_approval?.includes(verb)) return false;
  return isShopAdmin(user) || values.includes(true);
}

function canChooseOrderCustomer(user) {
  return (
    moduleAccessAllowed(user, 'customer', 'read') && resolveAccess(user).customers?.read !== false
  );
}

function canSeeFinancials(user) {
  if (!user) return false;
  const ownsShop = ['admin', 'super_admin'].includes(effectiveType(user));
  return ownsShop || user.access?.dashboard?.financials === true;
}

// A named customer balance needs both permissions, even in a dashboard preview.
function canSeeCustomerDues(user) {
  return canSeeFinancials(user) && canChooseOrderCustomer(user);
}

function canViewOutstandingReport(user) {
  return canSeeCustomerDues(user) && resolveAccess(user).report?.read === true;
}

function reportPermissionError(user, report) {
  const reversals = require('../services/ai-assist-reversal-review');
  if (
    reversals.supports(report) &&
    (!reversals.allowed({ user }) || user.access?.report?.read !== true)
  )
    return 'Full outlet sales, financial and report permissions are required to monitor reversals.';
  if (
    report === 'staff_signals' &&
    !require('../services/ai-assist-staff-activity').allowed({ user })
  )
    return 'Employee, sales and full outlet report permissions are required for activity reviews.';
  if (
    report === 'replenishment' &&
    (!canSeeFinancials(user) ||
      user.access?.sales?.session_filter ||
      !moduleAccessAllowed(user, 'item', 'read') ||
      !moduleAccessAllowed(user, 'receiving', 'write'))
  )
    return 'Inventory, financial and purchase order permissions are required for replenishment.';
  if (['low_stock', 'stock_expiry'].includes(report) && !moduleAccessAllowed(user, 'item', 'read'))
    return 'Inventory read permission is required for this scheduled report.';
  if (
    ['dormant_stock', 'clearance_review'].includes(report) &&
    (!canSeeFinancials(user) ||
      user.access?.report?.read !== true ||
      user.access.sales?.session_filter ||
      !moduleAccessAllowed(user, 'item', 'read') ||
      !moduleAccessAllowed(user, 'sales', 'read'))
  )
    return 'Inventory, sales and full financial report permissions are required for scheduled stock reviews.';
  if (
    report === 'stockout_alert' &&
    (!moduleAccessAllowed(user, 'branch', 'write') ||
      !moduleAccessAllowed(user, 'item', 'read') ||
      user.access?.report?.read !== true)
  )
    return 'Stock log, inventory and report permissions are required for stock alerts.';
  if (
    report === 'business_alerts' &&
    (!moduleAccessAllowed(user, 'register', 'read') ||
      !moduleAccessAllowed(user, 'receiving', 'read'))
  )
    return 'Register and receiving read access are required for business alerts.';
  if (
    [
      'business_alerts',
      'business_review',
      'business_health',
      'sales_drop',
      'branch_performance',
    ].includes(report) &&
    (!canSeeFinancials(user) ||
      user.access?.sales?.session_filter ||
      user.access?.report?.read !== true ||
      !moduleAccessAllowed(user, 'sales', 'read'))
  )
    return 'Sales and full financial report permissions are required for sales monitoring.';
  if (
    report === 'purchase_increases' &&
    (!canSeeFinancials(user) ||
      user.access?.sales?.session_filter ||
      user.access?.report?.read !== true ||
      !moduleAccessAllowed(user, 'receiving', 'read'))
  )
    return 'Receiving and full financial report permissions are required for this schedule.';
  if (
    ['customer_balances', 'payment_reminders'].includes(report) &&
    (!canSeeFinancials(user) ||
      user.access?.report?.read !== true ||
      user.access.sales?.session_filter ||
      !moduleAccessAllowed(user, 'customer', 'read') ||
      !moduleAccessAllowed(user, 'sales', 'read'))
  )
    return 'Customer, sales and full financial report permissions are required for this schedule.';
  if (
    ['product_loss', 'register_variance', 'register_outliers', 'stale_registers'].includes(report)
  ) {
    if (
      !canSeeFinancials(user) ||
      user.access?.report?.read !== true ||
      user.access.sales?.session_filter === true
    )
      return 'Full outlet financial report access is required for scheduled monitoring.';
    if (
      ['register_variance', 'register_outliers', 'stale_registers'].includes(report) &&
      user.access.register?.read === false
    )
      return 'Register read permission is required for this schedule.';
    if (
      report === 'product_loss' &&
      (!moduleAccessAllowed(user, 'item', 'read') || !moduleAccessAllowed(user, 'sales', 'read'))
    )
      return 'Item and sales read permissions are required for this schedule.';
  }
  if (['sales', 'profit'].includes(report) && !canSeeFinancials(user))
    return 'Financial access is required for this scheduled report.';
  return null;
}

module.exports = {
  effectiveType,
  isShopAdmin,
  canSeeFinancials,
  reportPermissionError,
  canConfigureCheckoutFields,
  moduleAccessAllowed,
  canChooseOrderCustomer,
  canSeeCustomerDues,
  canViewOutstandingReport,
  resolveAccess,
  mergeAccess,
  sanitizePosInput,
};
