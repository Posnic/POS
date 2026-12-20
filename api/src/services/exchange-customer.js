'use strict';

const { ObjectId } = require('mongodb');
const { buyerSnapshot } = require('./cart-quotation');

// A return can still be reviewed without permission to open the customer's
// account. Never turn an unavailable account into a walk-in replacement.
async function resolve(db, scope, sale) {
  if (!sale.customer_id) return {};
  const unavailable = { issue: 'account' };
  if (!scope.customerAccess || sale.customer_creation_pending ||
      !ObjectId.isValid(String(sale.customer_id))) return unavailable;
  const branch = { license: new ObjectId(scope.licenseId), branch_id: new ObjectId(scope.branchId) };
  const buyer = await db.collection('customers').findOne({
    ...branch, _id: new ObjectId(String(sale.customer_id)), is_deleted: { $ne: true },
  }, { projection: { loyalty: 1, name: 1, phone: 1, email: 1, address: 1, gst_number: 1, gstin: 1 } });
  if (!buyer || typeof buyer.name !== 'string' || !buyer.name.trim()) return unavailable;

  // Legacy awards without original terms cannot be repriced. Referral
  // bonuses, cashback and coupons have their own separate lifecycle.
  const linked = { license: branch.license, sale_id: sale._id };
  const options = { projection: { _id: 1 } };
  const [points, coupon, rules, cashback] = await Promise.all([
    db.collection('loyalty_ledger').findOne(linked, options),
    db.collection('cashback_issues').findOne(linked, options),
    db.collection('loyalty_config').findOne(branch),
    db.collection('cashback_settings').findOne(branch, { projection: { enabled: 1 } }),
  ]);
  const stamped = sale.loyalty_award && points && rules && buyer.loyalty;
  if (stamped && await db.collection('loyalty_ledger').findOne({
    ...linked, type: { $nin: ['earn', 'redeem', 'reverse'] },
  }, options)) return { issue: 'rewards' };
  if ((!stamped && (sale.loyalty_award || points || rules?.enabled || sale.loyalty_redeem_value)) ||
      coupon || rules?.referral_enabled || cashback?.enabled || sale.coupon_discount_value || sale.coupon_code)
    return { issue: 'rewards' };
  return { id: String(buyer._id), snapshot: buyerSnapshot(buyer),
    ...(stamped ? { rewards: { wallet: buyer.loyalty, rules } } : {}) };
}

module.exports = { resolve };
