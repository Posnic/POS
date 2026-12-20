'use strict';

const { ObjectId } = require('mongodb');
const Loyalty = require('./loyalty.service');
const fingerprint = require('../utils/order-request-fingerprint');

// Price the new bill at the tier left after returning the original items.
// Only the three movements go to the cashier. The account snapshot and
// earning rules stay on the issuer and participate in the review revision.
function price({ wallet, rules, adjustment }, amount) {
  const { points: removed, restored = 0 } = adjustment;
  const retained = wallet.pointsEarned - removed;
  const { points: earned, tier } = Loyalty.computeEarn(amount, rules, retained);
  const balance = wallet.points + restored - removed + earned;
  if (![retained, earned, balance, retained + earned].every(Number.isSafeInteger) || retained < 0)
    throw new Error('Check the points balance.');
  const movements = { removed, restored, earned };
  return { movements, balance, before: wallet.points, lifetime: wallet.pointsEarned,
    redeemed: wallet.pointsRedeemed ?? null, previous: wallet.lastExchangePoints ?? null,
    tier: Loyalty.tierFor(retained + earned, rules).name,
    returnTier: Loyalty.tierFor(retained, rules).name,
    award: earned ? Loyalty.awardSnapshot(null, earned, amount, rules, tier) : null,
    adjustment };
}

function prepare(plan, customer, replacement, scope) {
  const award = plan.award && { ...plan.award, source: new ObjectId() };
  return { ...plan, award, customer: new ObjectId(customer), replacement,
    token: new ObjectId(), date: new Date(), restoreId: new ObjectId(), removeId: new ObjectId(),
    userId: scope.userId, userName: scope.userName };
}

const account = (branch, plan) => ({ ...branch, _id: plan.customer, is_deleted: { $ne: true } });
const before = plan => ({ 'loyalty.points': plan.before, 'loyalty.pointsEarned': plan.lifetime,
  'loyalty.pointsRedeemed': plan.redeemed, 'loyalty.lastExchangePoints': plan.previous });
const identity = (branch, plan) => ({ ...branch, _id: plan.customer, token: plan.token, sale_id: plan.replacement });

async function release(db, branch, plan) {
  await db.collection('loyalty_checkouts').deleteOne(identity(branch, plan));
}

// Reserve only after the shared return writer has checked the receipt and
// its local ledger again. This claim cannot be taken over by a new checkout.
async function reserve(db, sale, plan, adjustment) {
  const branch = { branch_id: sale.branch_id, license: sale.license };
  if (String(sale.customer_id) !== String(plan.customer) ||
      fingerprint(plan.adjustment) !== fingerprint(adjustment)) return false;
  const claims = db.collection('loyalty_checkouts');
  try {
    await claims.deleteOne({ _id: plan.customer, license: sale.license,
      sale_id: { $exists: false }, expires: { $lte: new Date() } });
    await claims.insertOne({ ...identity(branch, plan), exchange: true });
  } catch (error) {
    if (error.code === 11000) return false;
    throw error;
  }
  if (await db.collection('customers').findOne({ ...account(branch, plan), ...before(plan) },
    { projection: { _id: 1 } })) return true;
  await release(db, branch, plan);
  return false;
}

// After both sale writers finish, update all counters in one operation.
// A failed ledger upsert leaves the local claim and reserved row IDs intact.
async function post(db, branch, plan, original, replacement, row) {
  if (String(replacement.customer_id) !== String(plan.customer) ||
      String(replacement._id) !== String(plan.replacement) ||
      (plan.movements.earned && (String(replacement.loyalty_award?.source) !== String(plan.award.source) ||
        fingerprint(replacement.loyalty_award) !== fingerprint(plan.award)))) return false;
  return apply(db, branch, plan, original, replacement, row);
}

async function returnReady(db, branch, plan) {
  return !!await db.collection('loyalty_checkouts').findOne({ ...identity(branch, plan), exchange: true }) &&
    !!await db.collection('customers').findOne({ ...account(branch, plan), ...before(plan) }) &&
    !await db.collection('loyalty_ledger').findOne({ ...branch, sale_id: plan.replacement });
}

function postReturn(db, branch, plan, original, row) {
  const { restored, removed } = plan.movements;
  if (!plan.returnTier || row.exchange?.replacement_id !== String(plan.replacement)) return false;
  return apply(db, branch, { ...plan, tier: plan.returnTier, award: null,
    movements: { restored, removed, earned: 0 }, balance: plan.before + restored - removed }, original, null, row);
}

async function apply(db, branch, plan, original, replacement, row) {
  const { removed, restored, earned } = plan.movements;
  if (String(original.loyalty_award?.source) !== String(plan.adjustment.source) ||
      String(original.loyalty_award?.debit) !== String(plan.adjustment.debit) ||
      String(original.customer_id) !== String(plan.customer) ||
      row.points_reversed !== removed || (row.points_restored ?? 0) !== restored ||
      row.itemsTotalAmount !== plan.adjustment.amount) return false;
  const key = account(branch, plan);
  const customers = db.collection('customers');
  if (!await db.collection('loyalty_checkouts').findOne(identity(branch, plan))) return false;
  const change = await customers.updateOne({ ...key, ...before(plan) }, {
    $inc: { 'loyalty.points': restored - removed + earned, 'loyalty.pointsEarned': earned - removed,
      'loyalty.pointsRedeemed': -restored },
    $set: { 'loyalty.lastExchangePoints': plan.token, 'loyalty.lastUpdated': plan.date,
      'loyalty.tier': plan.tier, updated_date: new Date() },
  });
  if (!change.matchedCount && !await customers.findOne({ ...key, 'loyalty.lastExchangePoints': plan.token }))
    return false;
  const service = new Loyalty();
  let balance = plan.before;
  for (const [index, [entryId, points, value, sale]] of [
    [plan.restoreId, restored, plan.adjustment.value, original],
    [plan.removeId, -removed, plan.adjustment.amount, original],
    [plan.award?.source, earned, replacement?.sales_total, replacement],
  ].entries()) {
    if (!points) continue;
    balance += points;
    const returning = sale === original;
    await service._entry(db, { entryId, points, value, balanceAfter: balance,
      customerId: plan.customer, customerName: sale.customer_name, branchId: branch.branch_id,
      type: returning ? 'reverse' : 'earn', saleId: sale._id, reference: sale.sales_id,
      returnId: returning ? row.returnObjId : undefined, tierAt: plan.tier,
      currency: row.exchange.currencyCode, reason: returning ? 'Exchange return' : 'Exchange replacement',
      postedAt: new Date(plan.date.getTime() + index), ctx: { userId: plan.userId, userName: plan.userName } });
  }
  return balance === plan.balance;
}

module.exports = { price, prepare, reserve, post, returnReady, postReturn, release };
