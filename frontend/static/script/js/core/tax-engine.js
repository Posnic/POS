/*
 * The ONE line-tax engine - frontend port (TAX ROADMAP T1).
 *
 * A faithful mirror of api/src/services/tax-engine.js, kept honest by
 * POS/tests/tax-engine-parity.test.js, which runs the same vectors through
 * BOTH files and requires identical answers - edit one without the other
 * and CI goes red. The sales screen's three former copies and the
 * receiving screen's partial all call this instead of carrying their own
 * arithmetic.
 *
 * UMD-ish on purpose: the browser gets window.PosnicTaxEngine, the parity
 * test require()s the same file.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.PosnicTaxEngine = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    function round2(value) {
        return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
    }

    // Catalog discounts apply to the pre-tax price, including when the shelf
    // price already contains tax. Keep the rate and weighed quantity as ratios
    // until the final division. Round only the stored line tax to minor units.
    function discountedCatalogLine(price, quantity, tax, type, amount, percent, factor) {
      const unit = Math.round(price * factor);
      const weight = Math.round(quantity * 1000);
      const rate = Math.round(tax * 100);
      const fixed = Math.round(amount * factor);
      const bp = Math.round(percent * 100);
      if (![factor, unit, weight, rate, fixed, bp].every(Number.isSafeInteger) ||
          factor <= 0 || unit <= 0 || weight <= 0 || rate < 0 || fixed < 0 || bp < 0 || bp > 10000 ||
          unit / factor !== price || weight / 1000 !== quantity || rate / 100 !== tax ||
          fixed / factor !== amount || bp / 100 !== percent) return;

      const full = 10000n;
      const taxRate = BigInt(rate);
      const grossRate = full + taxRate;
      const basis = type === 'exclusive' ? full : grossRate;
      const units = BigInt(weight);
      const before = BigInt(unit) * units * full;
      // A fixed per-unit discount takes precedence over the percentage.
      const reduction = fixed ? BigInt(fixed) * units * basis * full : before * BigInt(bp);
      const net = before * full - reduction;
      if (net < 0n) return;
      const divisor = 1000n * basis * full;
      const taxMinor = net * taxRate;
      const denominator = divisor * full;
      const currency = BigInt(factor);
      const value = (n, d) => {
        const den = d * currency;
        // Cancel common factors before converting large intermediates to Number.
        let a = n, b = den;
        while (b) [a, b] = [b, a % b];
        return Number(n / a) / Number(den / a);
      };
      return {
        subtotal: value(before, 1000n * basis),
        discount: value(reduction, divisor),
        tax: value(taxMinor, denominator),
        taxForItem: Number((taxMinor + denominator / 2n) / denominator) / factor,
        total: value(net * grossRate, denominator),
        effectiveTax: tax,
        effectiveTaxType: type,
      };
    }

    function computeLineTax(line) {
        var itemAmount = Number(line.itemAmount) || 0;
        var sellingPrice = Number(line.sellingPrice) || 0;
        var itemQuantity = Number(line.itemQuantity) || 0;
        var itemTax = Number(line.itemTax) || 0;
        var taxType = line.taxType || '';
        var discountAmount = Number(line.discountAmount) || 0;
        var discountPercentage = Number(line.discountPercentage) || 0;
        var gstAmount = Number(line.gstAmount) || 0;
        var factor = Number(line.currencyFactor) || 100;
        function roundTax(amount) {
            return Math.round((amount + Number.EPSILON) * factor) / factor;
        }
        // Retail gross-unit pricing is opt-in; normal exclusive pricing is unchanged.
        if (line.roundGrossUnit === true && taxType === 'exclusive' && itemTax > 0) {
            sellingPrice = Math.round((sellingPrice * (1 + itemTax / 100) + Number.EPSILON) * factor) / factor / (1 + itemTax / 100);
            itemAmount = sellingPrice * itemQuantity;
        }

        var total = 0;
        var tax = 0;
        var taxForItem = 0;
        var discount = 0;
        var subtotal = 0;
        var effectiveTax = itemTax;
        var effectiveTaxType = taxType;

        var tax_price, tax_itemprice, tax_discount_multiple, tax_quantity_multiple;

        if ((discountAmount > 0 || discountPercentage > 0) && !line.roundGrossUnit &&
            itemAmount === sellingPrice * itemQuantity && !(gstAmount > 0 && itemTax <= 0)) {
          const priced = discountedCatalogLine(sellingPrice, itemQuantity, itemTax, taxType,
            discountAmount, discountPercentage, factor);
          if (priced) return priced;
        }

        if (discountAmount > 0 && itemTax > 0) {
            var itemDiscountAmountMultiple = discountAmount * itemQuantity;
            var subTotal = itemAmount - itemDiscountAmountMultiple;
            if (taxType === 'exclusive') {
                tax = (subTotal / 100) * itemTax;
                total = subTotal + tax;
                discount = itemDiscountAmountMultiple;
                subtotal = subTotal + itemDiscountAmountMultiple;
                taxForItem = roundTax(tax);
            } else {
                tax_price = (sellingPrice * itemTax) / (100 + itemTax);
                tax_itemprice = sellingPrice - tax_price;
                tax_discount_multiple = tax_itemprice * itemQuantity;
                tax_quantity_multiple = tax_discount_multiple - itemDiscountAmountMultiple;
                total = tax_quantity_multiple + (tax_quantity_multiple / 100) * itemTax;
                subTotal = tax_quantity_multiple;
                tax = (subTotal / 100) * itemTax;
                discount = itemDiscountAmountMultiple;
                subtotal = subTotal + itemDiscountAmountMultiple;
                taxForItem = roundTax(tax);
            }
        } else if (discountPercentage > 0 && itemTax > 0) {
            var itemTaxTotalCalculation = itemAmount - itemAmount * (discountPercentage / 100);
            if (taxType === 'exclusive') {
                total = itemTaxTotalCalculation + (itemTaxTotalCalculation / 100) * itemTax;
                tax = (itemTaxTotalCalculation / 100) * itemTax;
                discount = itemAmount * (discountPercentage / 100);
                subtotal = itemTaxTotalCalculation + discount;
                taxForItem = roundTax(tax);
            } else {
                total = itemTaxTotalCalculation;
                tax_price = (sellingPrice * itemTax) / (100 + itemTax);
                tax_itemprice = sellingPrice - tax_price;
                tax_discount_multiple = tax_itemprice * itemQuantity;
                discount = tax_discount_multiple * (discountPercentage / 100);
                tax_quantity_multiple = tax_discount_multiple - discount;
                tax = (tax_quantity_multiple / 100) * itemTax;
                subtotal = tax_quantity_multiple + discount;
                taxForItem = roundTax(tax);
            }
        } else if (itemTax > 0) {
          // Retain thousandths of a unit through the tax calculation. Multiplying
          // the price as a float first can turn 43.155 into 43.154999999999994.
          // Preserve custom line amounts, gross-unit pricing and finer quantities.
          const priceMinor = Math.round(sellingPrice * factor);
          const rate = Math.round(itemTax * 100);
          const scale = Number.isInteger(itemQuantity) ? 1 : 1000;
          const quantity = Math.round(itemQuantity * scale);
          const base = priceMinor * quantity;
          const exclusive = taxType === 'exclusive';
          const divisor = scale * (exclusive ? 10000 : 10000 + rate);
          const taxNumerator = base * rate;
          const gross = base * (10000 + rate);
          const denominator = factor * divisor;
          if (!line.roundGrossUnit && sellingPrice > 0 && quantity > 0 &&
              priceMinor / factor === sellingPrice && rate / 100 === itemTax &&
              quantity / scale === itemQuantity && itemAmount === sellingPrice * itemQuantity &&
              [priceMinor, rate, quantity, base, taxNumerator, denominator, gross].every(Number.isSafeInteger)) {
            tax = taxNumerator / denominator;
            total = gross / denominator;
            taxForItem = Math.round(taxNumerator / divisor) / factor;
            subtotal = exclusive ? base / (factor * scale) : (base * 10000) / denominator;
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
            var amtMultiple = discountAmount * itemQuantity;
            total = itemAmount - amtMultiple;
            tax = 0;
            discount = amtMultiple;
            subtotal = itemAmount;
            taxForItem = 0;
        } else if (discountPercentage > 0) {
            var afterPct = itemAmount - itemAmount * (discountPercentage / 100);
            total = afterPct;
            if (itemTax <= 0 && gstAmount > 0) {
                var discountFactor = discountPercentage / 100;
                var afterDiscountBeforeTax = afterPct - gstAmount;
                var baseBeforeDiscount = afterDiscountBeforeTax;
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

        return {
            total: total,
            tax: tax,
            taxForItem: taxForItem,
            discount: discount,
            subtotal: subtotal,
            effectiveTax: effectiveTax,
            effectiveTaxType: effectiveTaxType,
        };
    }

    return { computeLineTax: computeLineTax, round2: round2 };
});
