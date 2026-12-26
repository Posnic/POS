'use strict';

const { ObjectId } = require('mongodb');
const LoyaltyService = require('./loyalty.service');
const { calculateSaleHeader } = require('./sale-header');
const { policy } = require('../utils/currency');

// The caller supplies the customer already resolved under the shop's sharing
// policy. Only the issuing branch can quote a redemption on its balance.
async function quotePoints(data, context, buyer, subtotal, requested) {
  if (
    !buyer ||
    String(buyer.license) !== String(context.licenseId) ||
    String(buyer.branch_id) !== String(context.branchId) ||
    String(buyer._id) !== String(data.customer_id) ||
    (requested !== undefined && (!Number.isSafeInteger(requested) || requested < 1))
  )
    return null;
  const balance = buyer.loyalty?.points ?? 0;
  if (!Number.isSafeInteger(balance) || balance < 0) return null;
  const rules = await new LoyaltyService().getConfig(context.branchId);
  if (rules.enabled !== true || String(rules.license) !== String(context.licenseId)) return null;

  if (requested === undefined) return { balance };
  // Reveal a correction only after both customer scope and programme checks.
  if (requested > balance) return { insufficient: true, balance };

  // Derive the limit from merchandise after manual discounts and coupons.
  // A delivery fee, tip or cash rounding must never increase that limit.
  const base = { ...data, loyalty_redeem_points: 0, loyalty_redeem_value: 0 };
  const basis = calculateSaleHeader(base, subtotal, {
    ...context,
    roundOff: false,
    outletCharge: 0,
  }).salesTotalForDoc;
  if (!(basis > 0) || !Number.isFinite(basis)) return null;
  const quote = LoyaltyService.computeRedeem(requested, basis, balance, rules);
  const scale = 10 ** policy(context.branchSettings).currencyDigits;
  if (
    !quote.valid ||
    quote.points !== requested ||
    !(quote.value > 0) ||
    quote.value > basis ||
    Math.round(quote.value * scale) / scale !== quote.value ||
    (data.loyalty_expected_value !== undefined && data.loyalty_expected_value !== quote.value)
  )
    return null;
  return { balance, used: requested, discount: quote.value };
}

// Serialize redemptions across workers using the same checkout database.
// Only an unbound pricing attempt can expire. Losing the insert response
// must never free points that may already be attached to a saved sale.
async function claimPoints(db, context, customerId) {
  const claims = db.collection('loyalty_checkouts');
  const key = { _id: new ObjectId(customerId), license: new ObjectId(context.licenseId) };
  const token = new ObjectId();
  const branch_id = new ObjectId(context.branchId);
  const owner = { ...key, token, branch_id };
  const unbound = { sale_id: { $exists: false } };
  const now = new Date();
  try {
    await claims.updateOne(
      { ...key, ...unbound, expires: { $lte: now } },
      { $set: { token, branch_id, expires: new Date(now.getTime() + 120000) } },
      { upsert: true }
    );
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
  let bound;
  let points;
  let posted = false;
  let refused = false;
  return {
    async bind(saleId, doc) {
      if (String(doc.customer_id) !== String(key._id) || !(doc.loyalty_redeem_points > 0))
        return false;
      const change = await claims.updateOne(
        { ...owner, ...unbound },
        {
          $set: {
            sale_id: saleId,
            points: doc.loyalty_redeem_points,
            value: doc.loyalty_redeem_value,
            started: new Date(),
          },
          $unset: { expires: '' },
        }
      );
      if (change.matchedCount !== 1) return false;
      bound = saleId;
      points = doc.loyalty_redeem_points;
      return true;
    },
    confirm(saleId, result) {
      if (
        bound &&
        String(saleId) === String(bound) &&
        result?.status === true &&
        !result.data?.duplicate &&
        result.data?.points === points
      )
        posted = true;
    },
    rejectInsert() {
      refused = true;
    },
    get pending() {
      return !!bound && !posted;
    },
    async release() {
      if (bound && !posted && !refused) return;
      await claims.deleteOne({ ...owner, ...(bound ? { sale_id: bound } : unbound) });
    },
  };
}

module.exports = { quotePoints, claimPoints };
