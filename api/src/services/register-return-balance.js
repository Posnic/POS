'use strict';

// A register row carries the net tender. The original invoice retains the
// gross tender and each refund for history and payment-method reporting.
function registerReturnBalance(sale, totals, digits) {
  const factor = 10 ** digits;
  const minor = (value) => Math.round(Number(value) * factor);
  const paid = minor(sale.sales_total);
  const refunded = minor(totals.items_return_total);
  const settled = ['paid', 'completed'].includes(String(sale.payment_status).toLowerCase());
  const usePayment =
    settled &&
    sale.sales_total != null &&
    Number.isSafeInteger(paid) &&
    paid >= 0 &&
    Number.isSafeInteger(refunded) &&
    refunded >= 0;
  // Item returns refund merchandise only. Keep a tip collected on the bill
  // in the original drawer, including after the last item is returned.
  const tip =
    usePayment && sale.tip_in_total === true && sale.tip_amount > 0 ? minor(sale.tip_amount) : 0;
  const tenderTotal = paid + tip;
  if (tip && !Number.isSafeInteger(tenderTotal)) throw Error('Invalid tip-inclusive tender');
  const remainingItems =
    totals.sale_process === 'FullReturn'
      ? 0
      : usePayment
        ? Math.max(0, paid - refunded)
        : Math.max(0, minor(totals.items_total));
  const balance = remainingItems + tip;
  const result = {
    register_amount: balance / factor,
    registerItems_return_total: totals.items_return_total,
  };

  // Match the proportional method split in the sales report. Start with the
  // invoice on every return so prior rounded amounts never accumulate drift.
  const tender = sale.multi_payment;
  if (!usePayment || !tender || typeof tender !== 'object' || Array.isArray(tender)) return result;
  const parts = Object.entries(tender).map(([method, amount]) => [method, minor(amount)]);
  if (
    !parts.length ||
    tenderTotal === 0 ||
    parts.some(([, n]) => !Number.isSafeInteger(n) || n < 0) ||
    parts.reduce((sum, [, n]) => sum + n, 0) !== tenderTotal
  )
    return result;
  // Split the remaining balance against the remaining weights at each
  // step. Rounding two cumulative boundaries independently can increase a
  // middle tender by a cent when another unit is refunded.
  let weight = BigInt(tenderTotal);
  let left = BigInt(balance);
  result.multi_payment = Object.fromEntries(
    parts.map(([method, amount]) => {
      const share = weight ? (left * BigInt(amount) + weight / 2n) / weight : 0n;
      left -= share;
      weight -= BigInt(amount);
      return [method, Number(share) / factor];
    })
  );
  return result;
}

// A return reverses the difference between two cumulative register balances.
// Do not round each visit independently: the last visit owns the leftover cent.
function registerRefundAllocation(invoice, amount, digits) {
  const { toMinor, fromMinor } = require('../utils/currency');
  const policy = { currencyDigits: digits };
  const minor = (value) => toMinor(value, policy);
  const major = (units) => fromMinor(units, policy);
  const prior = minor(invoice.items_return_total);
  const current = minor(amount);
  const before = registerReturnBalance(invoice, { items_return_total: major(prior) }, digits);
  const after = registerReturnBalance(
    invoice,
    { items_return_total: major(prior + current) },
    digits
  );
  const allocation =
    before.multi_payment &&
    after.multi_payment &&
    Object.fromEntries(
      Object.entries(before.multi_payment).map(([method, value]) => [
        method,
        major(minor(value) - minor(after.multi_payment[method])),
      ])
    );
  return { before, after, allocation };
}

module.exports = { registerReturnBalance, registerRefundAllocation };
