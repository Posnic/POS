'use strict';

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

module.exports = { quotePoints };
