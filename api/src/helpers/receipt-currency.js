'use strict';

const money = require('../utils/currency');

// Some counter bills record the currency only in the server-priced lines.
// A menu or branch change today cannot establish a historical bill's units.
module.exports = function receiptCurrency(sale) {
  const saved = money.snapshot(sale);
  if (
    saved.currencyCode ||
    saved.currencySymbol ||
    !Array.isArray(sale.items) ||
    !sale.items.length
  )
    return saved;
  const digits = sale.currencyDigits ?? sale.currency_digits;
  const first = sale.items[0]?.pricing?.currency;
  if (
    !first?.currencyCode ||
    !Number.isInteger(first.currencyDigits) ||
    (digits != null && digits !== first.currencyDigits)
  )
    return saved;
  for (const item of sale.items) {
    const pricing = item?.pricing;
    if (
      pricing?.version !== 1 ||
      pricing.currency?.currencyCode !== first.currencyCode ||
      pricing.currency.currencyDigits !== first.currencyDigits
    )
      return saved;
  }
  const policy = money.snapshot(first);
  return policy.currencyCode === first.currencyCode &&
    policy.currencyDigits === first.currencyDigits
    ? policy
    : saved;
};
