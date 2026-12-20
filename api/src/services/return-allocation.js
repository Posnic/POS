'use strict';

const Money = require('../utils/currency');

// Amounts on the receipt stay gross. Reconstruct the remaining tender
// limits from recorded movements, independent of which till paid them.
function remaining(sale, sessionId) {
  const methods = sale.multi_payment;
  if (!methods || Object.keys(methods).length !== 2 ||
      !['Cash, Card', 'Card, Cash'].includes(sale.payment_mode) ||
      !(methods.Card > 0 && methods.Cash > 0) || sale.manual_card_amount !== methods.Card)
    return null;
  const policy = Money.snapshot(sale.money || sale);
  const minor = value => Money.toMinor(value, policy);
  const valid = value => Number.isFinite(value) && value >= 0 &&
    Money.fromMinor(minor(value), policy) === value;
  const validPair = (pair, amount) => pair && valid(pair.Cash) && valid(pair.Card) &&
    valid(amount) && minor(pair.Cash) + minor(pair.Card) === minor(amount);
  if (!validPair(methods, sale.sales_total)) return null;
  let cash = minor(methods.Cash);
  let card = minor(methods.Card);
  let total = 0;
  for (const { returnArray: entry } of sale.items_return || []) {
    const pair = entry?.refund_allocation;
    if (!validPair(pair, entry?.itemsTotalAmount)) return null;
    total += minor(entry.itemsTotalAmount);
    if (sessionId && String(entry.cashregister_id) !== sessionId) continue;
    cash -= minor(pair.Cash);
    card -= minor(pair.Card);
  }
  if (cash < 0 || card < 0 || !valid(sale.items_return_total ?? 0) ||
      total !== minor(sale.items_return_total ?? 0)) return null;
  return { cash, card, policy };
}

function allocate(limits, amount, cash) {
  if (!limits || !Number.isFinite(cash) || cash < 0 || !(amount > 0)) return null;
  const { policy } = limits;
  if (cash > amount) return null;
  const paid = Money.toMinor(cash, policy);
  const card = Money.toMinor(amount, policy) - paid;
  if (Money.fromMinor(paid, policy) !== cash || paid > limits.cash ||
      card < 0 || card > limits.card) return null;
  return { Cash: cash, Card: Money.fromMinor(card, policy) };
}

module.exports = { remaining, allocate };
