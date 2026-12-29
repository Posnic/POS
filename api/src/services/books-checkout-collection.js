'use strict';
const { randomUUID } = require('node:crypto');

// A checkout allocation is evidence of the tender entered at the counter.
// It does not confirm a bank deposit or a later settlement.
function capture(sale, input) {
  if (sale.sale_process !== 'Add' || sale.payment_status !== 'Paid' ||
      sale.partial_check || sale.payment_pending !== 0 || sale.wallet_amount !== 0 ||
      sale.tip_amount !== 0 || sale.tip_in_total || input.wallet_check === true ||
      input.wallet_check === 'true' || sale.payment_mode !== 'Cash') return null;
  const request = sale.billing_transaction_id || input.idempotencyKey;
  if (typeof request !== 'string' || !request.trim() || request.length > 128) return null;
  const branch = String(sale.branch_id);
  if (!/^[a-f0-9]{24}$/.test(branch) || !Array.isArray(sale.items) || !sale.items.length ||
      !sale.items.every(line => line?.pricing?.version === 1 &&
        line.pricing.currency?.currencyCode === 'AED' && line.pricing.currency.currencyDigits === 2)) return null;
  const split = sale.multi_payment;
  if (!split || Array.isArray(split) || Object.keys(split).length !== 1 ||
      !Object.hasOwn(split, 'Cash') || !['string', 'number'].includes(typeof split.Cash) ||
      !/^(0|[1-9][0-9]*)([.][0-9]{1,2})?$/.test(String(split.Cash))) return null;
  const amount = Number(split.Cash);
  const amountMinor = Math.round(amount * 100);
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || amountMinor / 100 !== amount ||
      sale.sales_total !== amount || sale.partial_balance !== amount) return null;
  return {
    version: 1, id: randomUUID(), at: new Date().toISOString(),
    branch, currency: 'AED', method: 'Cash', amountMinor,
  };
}
module.exports = { capture };
