'use strict';

const Money = require('../utils/currency');

// Amounts on the receipt stay gross. Reconstruct the remaining tender
// limits from recorded movements, independent of which till paid them.
function remaining(sale, sessionId) {
  const wallet = sale.wallet_amount > 0;
  const method = wallet ? 'Wallet' : 'Card';
  const methods = sale.multi_payment;
  if (!methods || !(methods[method] > 0)) return null;
  const single = wallet && sale.payment_mode === 'Wallet';
  if (single ? Object.keys(methods).length !== 1 :
      Object.keys(methods).length !== 2 || !(methods.Cash > 0) ||
      ![`Cash, ${method}`, `${method}, Cash`].includes(sale.payment_mode)) return null;
  if ((wallet ? sale.wallet_amount : sale.manual_card_amount) !== methods[method]) return null;
  const policy = Money.snapshot(sale.money || sale);
  const minor = value => Money.toMinor(value, policy);
  const valid = value => Number.isFinite(value) && value >= 0 &&
    Money.fromMinor(minor(value), policy) === value;
  const validPair = (pair, amount) => pair && valid(pair.Cash) && valid(pair[method]) &&
    valid(amount) && minor(pair.Cash) + minor(pair[method]) === minor(amount);
  if (!validPair(single ? { ...methods, Cash: 0 } : methods, sale.sales_total)) return null;
  let cash = minor(methods.Cash ?? 0);
  let other = minor(methods[method]);
  let total = 0;
  for (const { returnArray: entry } of sale.items_return || []) {
    const pair = entry?.refund_allocation;
    if (!validPair(pair, entry?.itemsTotalAmount)) return null;
    total += minor(entry.itemsTotalAmount);
    if (sessionId && String(entry.cashregister_id) !== sessionId) continue;
    cash -= minor(pair.Cash);
    other -= minor(pair[method]);
  }
  if (cash < 0 || other < 0 || !valid(sale.items_return_total ?? 0) ||
      total !== minor(sale.items_return_total ?? 0)) return null;
  return { cash, other, policy, method };
}

function allocate(limits, amount, cash) {
  if (!limits || !Number.isFinite(cash) || cash < 0 || !(amount > 0)) return null;
  const { policy } = limits;
  if (cash > amount) return null;
  const paid = Money.toMinor(cash, policy);
  const other = Money.toMinor(amount, policy) - paid;
  if (Money.fromMinor(paid, policy) !== cash || paid > limits.cash ||
      other < 0 || other > limits.other) return null;
  return { Cash: cash, [limits.method]: Money.fromMinor(other, policy) };
}

module.exports = { remaining, allocate };
