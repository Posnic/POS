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
  const result = await returns.review(db, scope, { id, revision, lines }, false);
  if (result.status !== 200) return result;
  const original = result.body;
  // The cashier must explicitly request the saved manual channel. A Card
  // label alone is not proof of an independently completed terminal sale.
  const card = original.manualCard === true;
  if (!original.confirm || !original.canExchange || original.wallet || original.allocation ||
      original.limits || original.unavailable || (card ? selection.method !== 'Card' :
        selection.method !== undefined && selection.method !== 'Cash')) return stale;
  const policy = money.policy(scope.branchSettings);
  const credit = original.amount;
  const price = replacement.header.salesTotalForDoc;
  const exact = value => Number.isFinite(value) && value >= 0 &&
    money.fromMinor(money.toMinor(value, policy), policy) === value;
  let difference;
  try {
    if (!exact(price) || !exact(credit)) return stale;
    difference = money.toMinor(price, policy) - money.toMinor(credit, policy);
  } catch {
    return stale;
  }
  return {
    status: 200,
    returnConfirmation: original.confirm,
    body: {
      id: original.id,
      number: original.number,
      selected: original.selected,
      ...(card ? { manualCard: true } : {}),
      credit,
      price,
      direction: difference > 0 ? 'collect' : difference < 0 ? 'refund' : 'even',
      difference: money.fromMinor(Math.abs(difference), policy),
      currencyCode: policy.currencyCode,
      currencyDigits: policy.currencyDigits,
      revision: fingerprint({
        branch: String(scope.branchId), shop: String(scope.licenseId),
        receipt: original.confirm, policy, replacement,
      }),
    },
  };
}

module.exports = { review };
