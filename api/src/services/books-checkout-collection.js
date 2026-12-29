'use strict';
const { randomUUID } = require('node:crypto');

// A checkout allocation is evidence of the tender entered at the counter.
// It does not confirm a bank deposit or a later settlement.
function capture(sale, input) {
  if (sale.sale_process !== 'Add' || sale.payment_status !== 'Paid' ||
      sale.partial_check || sale.payment_pending !== 0 || sale.wallet_amount !== 0 ||
      sale.tip_amount !== 0 || sale.tip_in_total || input.wallet_check === true ||
      input.wallet_check === 'true') return null;
  const request = sale.billing_transaction_id || input.idempotencyKey;
  if (typeof request !== 'string' || !request.trim() || request.length > 128) return null;
  const branch = String(sale.branch_id);
  if (!/^[a-f0-9]{24}$/.test(branch) || !Array.isArray(sale.items) || !sale.items.length ||
      !sale.items.every(line => line?.pricing?.version === 1 &&
        line.pricing.currency?.currencyCode === 'AED' && line.pricing.currency.currencyDigits === 2)) return null;
  const allocation = allocationFor(sale);
  if (!allocation || sale.sales_total !== allocation.amountMinor / 100 ||
      sale.partial_balance !== sale.sales_total) return null;
  const { method, amountMinor, cardMinor } = allocation;
  return {
    version: cardMinor ? 2 : 1, id: randomUUID(), at: new Date().toISOString(),
    branch, currency: 'AED', method, amountMinor, ...(cardMinor ? { cardMinor } : {}),
  };
}

// Only fixed till labels can cross the connector. Preserve the v1 cash wire format.
function allocationFor(sale) {
  const split = sale.multi_payment;
  if (!split || typeof split !== 'object' || Array.isArray(split)) return null;
  const keys = Object.keys(split);
  if (!keys.length || keys.length > 2 || keys.some(k => k !== 'Cash' && k !== 'Card') ||
      typeof sale.payment_mode !== 'string' ||
      sale.payment_mode.split(',').map(k => k.trim()).sort().join(',') !== keys.sort().join(',')) return null;
  let amountMinor = 0, cardMinor = 0;
  for (const key of keys) {
    const raw = split[key];
    if (!['string', 'number'].includes(typeof raw) ||
        !/^(0|[1-9][0-9]*)([.][0-9]{1,2})?$/.test(String(raw))) return null;
    const value = Number(raw), minor = Math.round(value * 100);
    if (!Number.isSafeInteger(minor) || minor <= 0 || minor / 100 !== value) return null;
    if (key === 'Card') cardMinor = minor;
    amountMinor += minor;
  }
  if (!Number.isSafeInteger(amountMinor)) return null;
  return { method: keys.length === 2 ? 'Cash, Card' : keys[0], amountMinor, cardMinor };
}
module.exports = { capture, allocationFor };
