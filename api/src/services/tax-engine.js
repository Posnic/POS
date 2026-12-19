'use strict';
/*
 * The ONE line-tax engine (TAX_INTERNATIONALIZATION_ROADMAP T1).
 *
 * This algorithm exists today in six places - sale.service.js:357-551 (the
 * canonical copy this file extracts VERBATIM), sale.model's recalc path,
 * receiving_add's partial, and three copies in the frontend's sales.js.
 * Consolidation happens one call site at a time, each behind the parity
 * tests in tests/unit/services/tax-engine.test.js: the vectors pin this
 * exact behaviour, and a swapped site must keep the full suite green.
 *
 * Preserve the six tax policies while avoiding binary drift on exact
 * minor-unit prices with whole or weighed quantities and no line discount.
 * Branches: (discount-amount|discount-percent|none) x (exclusive|inclusive),
 * plus the legacy fallback where a rate-less line carries a GST amount.
 * The one deliberate asymmetry is preserved too: the per-line stored tax
 * is rounded to receipt precision while the header sum keeps full precision - the
 * research doc documents why changing that is a per-shop opt-in (T4),
 * never a side effect of refactoring.
 */

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

/**
 * Compute one sale line's money, exactly as sale.service always has.
 *
 * @param {object} line
 * @param {number} line.itemAmount        sellingPrice * quantity
 * @param {number} line.sellingPrice      unit price as sent
 * @param {number} line.itemQuantity
 * @param {number} line.itemTax           percentage rate (0 = none)
 * @param {string} line.taxType           'exclusive' | 'inclusive' | ''
 * @param {number} line.discountAmount    per-unit discount amount
 * @param {number} line.discountPercentage
 * @param {number} [line.gstAmount]       legacy per-line GST amount fallback
 * @returns {{ total:number, tax:number, taxForItem:number, discount:number,
 *             subtotal:number, effectiveTax:number, effectiveTaxType:string }}
 */
function computeLineTax(line) {
  let itemAmount = Number(line.itemAmount) || 0;
  let sellingPrice = Number(line.sellingPrice) || 0;
  const itemQuantity = Number(line.itemQuantity) || 0;
  const itemTax = Number(line.itemTax) || 0;
  const taxType = line.taxType || '';
  const discountAmount = Number(line.discountAmount) || 0;
  const discountPercentage = Number(line.discountPercentage) || 0;
  const gstAmount = Number(line.gstAmount) || 0;
  const currencyFactor = Number(line.currencyFactor) || 100;
  // Retail gross-unit pricing is opt-in; normal exclusive pricing is unchanged.
  if (line.roundGrossUnit === true && taxType === 'exclusive' && itemTax > 0) {
    sellingPrice =
      Math.round((sellingPrice * (1 + itemTax / 100) + Number.EPSILON) * currencyFactor) /
      currencyFactor /
      (1 + itemTax / 100);
    itemAmount = sellingPrice * itemQuantity;
  }

  const roundTax = amount => Math.round((amount + Number.EPSILON) * currencyFactor) / currencyFactor;
  let total;
  let tax;
  let taxForItem;
  let discount;
  let subtotal;
  let effectiveTax = itemTax;
  let effectiveTaxType = taxType;

  if (discountAmount > 0 && itemTax > 0) {
    const itemDiscountAmountMultiple = discountAmount * itemQuantity;
    let subTotal = itemAmount - itemDiscountAmountMultiple;
    if (taxType === 'exclusive') {
      tax = (subTotal / 100) * itemTax;
      total = subTotal + tax;
      discount = itemDiscountAmountMultiple;
      subtotal = subTotal + itemDiscountAmountMultiple;
      taxForItem = roundTax(tax);
    } else {
      const tax_price = (sellingPrice * itemTax) / (100 + itemTax);
      const tax_itemprice = sellingPrice - tax_price;
      const tax_discount_multiple = tax_itemprice * itemQuantity;
      const tax_quantity_multiple = tax_discount_multiple - itemDiscountAmountMultiple;
      total = tax_quantity_multiple + (tax_quantity_multiple / 100) * itemTax;
      subTotal = tax_quantity_multiple;
      tax = (subTotal / 100) * itemTax;
      discount = itemDiscountAmountMultiple;
      subtotal = subTotal + itemDiscountAmountMultiple;
      taxForItem = roundTax(tax);
    }
  } else if (discountPercentage > 0 && itemTax > 0) {
    const itemTaxTotalCalculation = itemAmount - itemAmount * (discountPercentage / 100);
    if (taxType === 'exclusive') {
      total = itemTaxTotalCalculation + (itemTaxTotalCalculation / 100) * itemTax;
      tax = (itemTaxTotalCalculation / 100) * itemTax;
      discount = itemAmount * (discountPercentage / 100);
      subtotal = itemTaxTotalCalculation + discount;
      taxForItem = roundTax(tax);
    } else {
      total = itemTaxTotalCalculation;
      const tax_price = (sellingPrice * itemTax) / (100 + itemTax);
      const tax_itemprice = sellingPrice - tax_price;
      const tax_discount_multiple = tax_itemprice * itemQuantity;
      discount = tax_discount_multiple * (discountPercentage / 100);
      const tax_quantity_multiple = tax_discount_multiple - discount;
      tax = (tax_quantity_multiple / 100) * itemTax;
      subtotal = tax_quantity_multiple + discount;
      taxForItem = roundTax(tax);
    }
  } else if (itemTax > 0) {
    // Retain thousandths of a unit through the tax calculation. Multiplying
    // the price as a float first can turn 43.155 into 43.154999999999994.
    // Preserve custom line amounts, gross-unit pricing and finer quantities.
    const priceMinor = Math.round(sellingPrice * currencyFactor);
    const rate = Math.round(itemTax * 100);
    const scale = Number.isInteger(itemQuantity) ? 1 : 1000;
    const quantity = Math.round(itemQuantity * scale);
    const base = priceMinor * quantity;
    const exclusive = taxType === 'exclusive';
    const divisor = scale * (exclusive ? 10000 : 10000 + rate);
    const taxNumerator = base * rate;
    const gross = base * (10000 + rate);
    const denominator = currencyFactor * divisor;
    if (!line.roundGrossUnit && sellingPrice > 0 && quantity > 0 &&
        priceMinor / currencyFactor === sellingPrice && rate / 100 === itemTax &&
        quantity / scale === itemQuantity && itemAmount === sellingPrice * itemQuantity &&
        [priceMinor, rate, quantity, base, taxNumerator, denominator, gross].every(Number.isSafeInteger)) {
      tax = taxNumerator / denominator;
      total = gross / denominator;
      taxForItem = Math.round(taxNumerator / divisor) / currencyFactor;
      subtotal = exclusive ? base / (currencyFactor * scale) : (base * 10000) / denominator;
    } else if (exclusive) {
      tax = (itemAmount / 100) * itemTax;
      total = itemAmount + tax;
      taxForItem = roundTax(tax);
      subtotal = itemAmount;
    } else {
      total = itemAmount;
      const tax_price = (sellingPrice * itemTax) / (100 + itemTax);
      const tax_itemprice = sellingPrice - tax_price;
      const tax_quantity_multiple = tax_itemprice * itemQuantity;
      tax = (tax_quantity_multiple / 100) * itemTax;
      subtotal = tax_quantity_multiple;
      taxForItem = roundTax(tax);
    }
    discount = 0;
  } else if (discountAmount > 0) {
    const itemDiscountAmountMultiple = discountAmount * itemQuantity;
    total = itemAmount - itemDiscountAmountMultiple;
    tax = 0;
    discount = itemDiscountAmountMultiple;
    subtotal = itemAmount;
    taxForItem = 0;
  } else if (discountPercentage > 0) {
    const itemTaxTotalCalculation = itemAmount - itemAmount * (discountPercentage / 100);
    total = itemTaxTotalCalculation;
    if (itemTax <= 0 && gstAmount > 0) {
      // Legacy inclusive fallback: reconstruct from the sent GST amount.
      const discountFactor = discountPercentage / 100;
      const lineTotal = itemTaxTotalCalculation;
      const afterDiscountBeforeTax = lineTotal - gstAmount;
      let baseBeforeDiscount = afterDiscountBeforeTax;
      if (discountFactor < 1) {
        baseBeforeDiscount = afterDiscountBeforeTax / (1 - discountFactor);
      }
      tax = gstAmount;
      taxForItem = roundTax(gstAmount);
      discount = baseBeforeDiscount * discountFactor;
      subtotal = baseBeforeDiscount;
      if (afterDiscountBeforeTax !== 0) {
        effectiveTax = round2((gstAmount / afterDiscountBeforeTax) * 100);
      }
      effectiveTaxType = 'inclusive';
    } else {
      tax = 0;
      taxForItem = 0;
      discount = itemAmount * (discountPercentage / 100);
      subtotal = itemAmount;
    }
  } else {
    total = itemAmount;
    tax = 0;
    taxForItem = 0;
    discount = 0;
    subtotal = itemAmount;
  }

  return { total, tax, taxForItem, discount, subtotal, effectiveTax, effectiveTaxType };
}

module.exports = { computeLineTax, round2 };
