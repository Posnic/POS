'use strict';

const money = require('../utils/currency');
const fingerprint = require('../utils/order-request-fingerprint');
const returns = require('./modern-return');

// The replacement is an independently priced New Sale, never a retained
// line on the old receipt. No sale, inventory or payment writes in review.
async function review(db, scope, selection, replacement) {
  const stale = { status: 409, body: { message: 'Review the return and replacement again.' } };
  if (!selection?.id || !selection.revision || !Array.isArray(selection.lines) ||
      !scope.userId || scope.registerUnavailable) return stale;
  const { id, revision, lines } = selection;
  const result = await returns.review(db, scope, { id, revision, lines, forExchange: true, cash: selection.cash }, false);
  if (result.status !== 200) return result;
  const original = result.body;
  // The cashier must explicitly request the saved manual channel. A Card
  // label alone is not proof of an independently completed terminal sale.
  const allocated = !!original.allocation;
  const method = original.wallet ? 'Wallet' : allocated ? 'Cash, Card' : original.manualCard ? 'Card' : 'Cash';
  if (!original.confirm || !original.canExchange ||
      (original.exchangeBuyer?.id || '') !== (replacement.customer_id || '') ||
      (original.wallet ? !original.walletBuyer || replacement.customer_id !== original.walletBuyer ||
        typeof selection.useWallet !== 'boolean' || selection.replacementCash !== undefined :
        selection.useWallet !== undefined) ||
      original.limits || original.unavailable || (selection.method ?? 'Cash') !== method ||
      (!allocated && (selection.cash !== undefined || selection.replacementCash !== undefined))) return stale;
  const policy = money.policy(scope.branchSettings);
  const credit = original.amount;
  const price = replacement.header.salesTotalForDoc;
  const exact = value => Number.isFinite(value) && value >= 0 &&
    money.fromMinor(money.toMinor(value, policy), policy) === value;
  let difference, split;
  try {
    if (!exact(price) || !exact(credit)) return stale;
    if (original.wallet) {
      const available = original.walletAvailable;
      const offer = require('./wallet-checkout').walletOffer({ partial_balance: true, balance: available }, price, policy);
      if (selection.useWallet && !offer) return stale;
      split = require('./exchange-split').breakdown(policy, credit, price, original.allocation,
        selection.useWallet ? offer.remaining : price);
      if (!split) return stale;
    } else if (allocated) {
      if (selection.replacementCash === undefined)
        return { status: 200, body: { id: original.id, credit, price, needsPayment: true } };
      split = require('./exchange-split').breakdown(policy, credit, price, original.allocation, selection.replacementCash);
      if (!split) return stale;
    }
    difference = money.toMinor(price, policy) - money.toMinor(credit, policy);
  } catch {
    return stale;
  }
  const rewards = result.rewards && require('./exchange-points').price(result.rewards, price);
  return {
    status: 200,
    rewards,
    returnConfirmation: original.confirm,
    customerSnapshot: result.customerSnapshot,
    body: {
      id: original.id,
      number: original.number,
      selected: original.selected,
      ...(rewards ? { points: rewards.movements } : {}),
      ...(original.exchangeBuyer ? { exchangeBuyer: original.exchangeBuyer } : {}),
      ...(original.wallet ? { walletAvailable: original.walletAvailable } : {}),
      ...(split ? { split } : {}),
      ...(original.manualCard || split?.payment.Card > 0 ? { manualCard: true } : {}),
      credit,
      price,
      direction: difference > 0 ? 'collect' : difference < 0 ? 'refund' : 'even',
      difference: money.fromMinor(Math.abs(difference), policy),
      currencyCode: policy.currencyCode,
      currencyDigits: policy.currencyDigits,
      revision: fingerprint({
        branch: String(scope.branchId), shop: String(scope.licenseId),
        rewards, receipt: original.confirm, policy, replacement, buyer: result.customerSnapshot, ...(split ? { split } : {}),
      }),
    },
  };
}

module.exports = { review };
