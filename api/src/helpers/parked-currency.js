'use strict';

const Money = require('../utils/currency');

function parkedDenomination(sale) {
  const { currencyCode, currencyDigits } = Money.policy({
    currencyCode: sale.currencyCode || sale.currency_code,
    currencyDigits: sale.currencyDigits ?? sale.currency_digits,
  });
  const places = sale.currencyDigits ?? sale.currency_digits;
  // Preserve recorded decimal places even if a legacy sale has no code.
  return currencyCode || (Number.isInteger(places) && places >= 0 && places <= 4)
    ? { currencyCode, currencyDigits }
    : { currencyCode: '' };
}

// One decision for both direct links and already-open checkouts. Historical
// records without a code still follow the existing legacy review path.
function parkedCurrencyConflict(sale, branch) {
  if (sale?.sale_process !== 'Hold' || sale.payment_status !== 'Unpaid') return null;
  const original = parkedDenomination(sale);
  if (!original.currencyCode) return null;
  const outlet = Money.counterPolicy(branch || {});
  if (
    original.currencyCode === outlet.currencyCode &&
    original.currencyDigits === outlet.currencyDigits
  ) {
    return null;
  }
  return {
    currencyChanged: true,
    parkedCurrency: original.currencyCode,
    parkedDigits: original.currencyDigits,
    outletCurrency: outlet.currencyCode,
    outletDigits: outlet.currencyDigits,
  };
}

module.exports = { parkedDenomination, parkedCurrencyConflict };
