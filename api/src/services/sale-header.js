'use strict';

const { BadRequestError } = require('../utils/appError');

const round2 = (value, decimals = 2) => {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = Math.pow(10, decimals);
  // Multiplication can turn 71.085 into 7108.499999999999. Resolve
  // positive half-unit boundaries using the decimal currency helper.
  const scaled = num * factor;
  if (
    num > 0 &&
    Number.isInteger(decimals) &&
    decimals >= 0 &&
    decimals <= 4 &&
    Number.isSafeInteger(Math.round(scaled)) &&
    Math.abs(scaled - Math.floor(scaled) - 0.5) <= Number.EPSILON * Math.max(1, scaled)
  ) {
    return require('../utils/currency').toMinor(num, { currencyDigits: decimals }) / factor;
  }
  return Math.round(scaled) / factor;
};

// Add unrounded line values in decimal before applying the receipt policy.
// For example, binary addition of 65.835 and 6.30 loses the half-paisa.
function sumSaleLines(rows, field) {
  let units = 0n,
    scale = 0;
  for (const row of rows) {
    const value = row[field];
    if (!Number.isFinite(value)) return NaN;
    if (value === 0) continue;
    const [coefficient, exponent = '0'] = String(value).split('e');
    const [whole, fraction = ''] = coefficient.split('.');
    const places = fraction.length - Number(exponent);
    if (places > scale) {
      units *= 10n ** BigInt(places - scale);
      scale = places;
    }
    units += BigInt(whole + fraction) * 10n ** BigInt(scale - places);
  }
  return Number(units + 'e-' + scale);
}

function roundSaleTotal(value, enabled, decimals = 2) {
  const amount = round2(value, decimals);
  const total = enabled === true ? Math.round(amount) : amount;
  return { total, roundOff: round2(total - amount, decimals) };
}

// For amounts in whole minor units, round the payable half up once.
// Checkout and cumulative returns must assign the same half-unit to the customer.
function percentageSplit(gross, rate, digits) {
  const factor = 10 ** digits;
  const units = Math.round(gross * factor);
  if (
    !Number.isSafeInteger(units) ||
    units < 0 ||
    !Number.isFinite(rate) ||
    rate < 0 ||
    rate > 100 ||
    Math.abs(gross - units / factor) > Number.EPSILON * Math.max(1, gross) * 4
  )
    return null;
  // Keep the full decimal rate for repeating discount targets. Round once
  // and assign the remainder to the discount on both checkout and return.
  const [decimal, exponent = '0'] = String(rate).split('e');
  const [whole, fraction = ''] = decimal.split('.');
  const denominator = 100n * 10n ** BigInt(fraction.length - Number(exponent));
  const numerator = BigInt(whole + fraction);
  const payable = Number(
    (BigInt(units) * (denominator - numerator) + denominator / 2n) / denominator
  );
  return { payable: payable / factor, discount: (units - payable) / factor };
}

/** Canonical sale header calculation. Coupons and loyalty must already be validated by the controller. */
function calculateSaleHeader(data, sale_tot_amount, context) {
  const { currencyDigits } = require('../utils/currency').policy(context.branchSettings);
  const money = (value) => round2(value, currencyDigits);
  // Extra Discount & Round Off
  const extraDiscountRaw =
    data.extra_discount == null || data.extra_discount === '' ? 0 : Number(data.extra_discount);
  if (
    !Number.isFinite(extraDiscountRaw) ||
    extraDiscountRaw < 0 ||
    (data.extra_discount_type === 'percent'
      ? extraDiscountRaw > 100
      : extraDiscountRaw > sale_tot_amount)
  )
    throw new BadRequestError(
      'Additional discount must be between zero and the bill amount (or 100%).'
    );
  // Rates can recur (200 off 1200). Round currency, not the rate used to calculate it.
  const extraDiscount =
    data.extra_discount_type === 'percent'
      ? extraDiscountRaw
      : round2(extraDiscountRaw, currencyDigits);
  let itemsTotAmount = sale_tot_amount - extraDiscount;
  let salesExtraDiscount = extraDiscount;

  if (data.extra_discount_type === 'percent') {
    const split = percentageSplit(sale_tot_amount, extraDiscount, currencyDigits);
    if (split) {
      itemsTotAmount = split.payable;
      salesExtraDiscount = split.discount;
    } else {
      // Preserve extra precision from weighed items until the payable is rounded.
      itemsTotAmount = money(sale_tot_amount - sale_tot_amount * (extraDiscount / 100));
      salesExtraDiscount = money(money(sale_tot_amount) - itemsTotAmount);
    }
  }

  /*
   * Coupon discount - a code the cashier applied. Validated in the controller
   * against this branch's coupons (active, in date, within its usage limits,
   * over its minimum spend), so here it is simply a fixed amount that reduces
   * the payable total. A coupon and a loyalty redemption may both apply to one
   * bill; each is clamped so the running total can never go below zero.
   */
  const couponCode = (data.coupon_code || '').toString().trim().toUpperCase();
  const couponDiscountValue = round2(
    Math.min(Math.abs(parseFloat(data.coupon_discount_value) || 0), itemsTotAmount),
    currencyDigits
  );
  if (couponDiscountValue > 0) {
    itemsTotAmount = itemsTotAmount - couponDiscountValue;
  }

  /*
   * Loyalty redemption - a discount the cashier chose to spend points on.
   *
   * The points and the currency value were already validated in the
   * controller against this branch's loyalty rules and the customer's
   * balance, so here it is simply a fixed amount that reduces the payable
   * total, exactly like the extra discount above, and then rides the same
   * round-off and payment logic below. It is a plain number in the branch's
   * own currency, so it carries no assumption about symbol or country. Clamped
   * so a redemption can never push a bill below zero.
   */
  const requestedValue = money(Math.abs(parseFloat(data.loyalty_redeem_value) || 0));
  const remaining = money(itemsTotAmount);
  let loyaltyRedeemValue = Math.min(requestedValue, remaining);
  let loyaltyRedeemPoints = Math.max(0, parseInt(data.loyalty_redeem_points, 10) || 0);
  if (loyaltyRedeemPoints && requestedValue > remaining) {
    // Spend only whole points that fit after both preceding discounts.
    const rate = Number(data.loyalty_point_rate) || requestedValue / loyaltyRedeemPoints;
    loyaltyRedeemPoints = Math.min(loyaltyRedeemPoints, Math.floor((remaining + 1e-9) / rate));
    loyaltyRedeemValue = money(loyaltyRedeemPoints * rate);
  }
  if (!loyaltyRedeemValue) loyaltyRedeemPoints = 0;
  if (loyaltyRedeemValue > 0) {
    itemsTotAmount = itemsTotAmount - loyaltyRedeemValue;
  }

  itemsTotAmount += Number(context.outletCharge) || 0;

  // Fetch Branch Settings for Round Off
  const roundOffSetting = context.roundOff === true;

  const { total: finalSaleTotAmount, roundOff: roundOffValue } = roundSaleTotal(
    itemsTotAmount,
    roundOffSetting,
    currencyDigits
  );

  const salesTotalForDoc = money(finalSaleTotAmount);
  const roundOffForDoc = money(roundOffValue);
  const itemsTotalForDoc = salesTotalForDoc;

  return {
    beforeManualDiscountForDoc: money(sale_tot_amount),
    extraDiscount,
    salesExtraDiscount,
    couponCode,
    couponDiscountValue,
    loyaltyRedeemPoints,
    loyaltyRedeemValue,
    finalSaleTotAmount,
    salesTotalForDoc,
    roundOffForDoc,
    itemsTotalForDoc,
  };
}
module.exports = { calculateSaleHeader, round2, roundSaleTotal, sumSaleLines, percentageSplit };
