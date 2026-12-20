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
  }, { projection: { name: 1, phone: 1, email: 1, address: 1, gst_number: 1, gstin: 1 } });
  if (!buyer || typeof buyer.name !== 'string' || !buyer.name.trim()) return unavailable;

  // The existing loyalty reversal is a whole-sale operation. It cannot
  // safely price a partial exchange or cancel a previously issued coupon.
  const linked = { license: branch.license, sale_id: sale._id };
  const options = { projection: { _id: 1 } };
  const [points, coupon, rules, cashback] = await Promise.all([
    db.collection('loyalty_ledger').findOne(linked, options),
    db.collection('cashback_issues').findOne(linked, options),
    db.collection('loyalty_config').findOne(branch, { projection: { enabled: 1, referral_enabled: 1 } }),
    db.collection('cashback_settings').findOne(branch, { projection: { enabled: 1 } }),
  ]);
  if (points || coupon || rules?.enabled || rules?.referral_enabled || cashback?.enabled ||
      sale.loyalty_redeem_value || sale.coupon_discount_value || sale.coupon_code)
    return { issue: 'rewards' };
  return { id: String(buyer._id), snapshot: buyerSnapshot(buyer) };
}

module.exports = { resolve };
