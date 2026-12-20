'use strict';

const { ObjectId } = require('mongodb');
const Money = require('../utils/currency');
const { share } = require('../helpers/refund-allocation');
const LoyaltyService = require('./loyalty.service');

// Allocate whole points cumulatively against the gross lines, like the
// original loyalty discount. Rounding each individual refund loses points.
function redemption(sale, award, history, returned, minor, policy) {
  const { debit, redeemed, value } = award;
  if (!debit || redeemed !== sale.loyalty_redeem_points || !Number.isSafeInteger(redeemed) ||
      redeemed <= 0 || value !== sale.loyalty_redeem_value || !Number.isFinite(value) || value <= 0) return false;
  const sum = lines => Array.isArray(lines) ? lines.reduce((n, line) =>
    n + (Number.isFinite(line?.total_amount) && line.total_amount >= 0 ? minor(line.total_amount) : NaN), 0) : NaN;
  const previous = history.map(row => sum(row.returnValue));
  const gross = sum(sale.items) + previous.reduce((a, b) => a + b, 0);
  const chosen = sum(returned);
  if (!Number.isSafeInteger(gross) || gross <= 0 || !Number.isSafeInteger(chosen) || chosen > sum(sale.items))
    return false;
  let used = 0;
  const portion = amount => share(redeemed, amount, gross);
  for (const [index, part] of previous.entries()) {
    if (portion(used + part) - portion(used) !== history[index].points_restored) return false;
    used += part;
  }
  const from = portion(used);
  const to = portion(used + chosen);
  const credit = share(minor(value), to, redeemed) - share(minor(value), from, redeemed);
  return { debit, restored: to - from, value: Money.fromMinor(credit, policy) };
}

// Reprice retained spend with the original earning terms and tier.
async function quote(db, sale, refund, returned = [], resumeId) {
  const award = sale.loyalty_award;
  if (!award) return null;
  const spending = !!(award.debit || sale.loyalty_redeem_points || sale.loyalty_redeem_value);
  if (!ObjectId.isValid(String(sale.customer_id)) || !sale.license || !sale.branch_id ||
      !award.source || !Number.isSafeInteger(award.points) || award.points < (spending ? 0 : 1) ||
      award.amount !== sale.sales_total || !Number.isFinite(refund) || refund < 0) return false;
  const policy = Money.snapshot(sale.money || sale);
  const minor = value => Money.toMinor(value, policy);
  const remaining = minor(award.amount) - minor(sale.items_return_total ?? 0);
  if (remaining < minor(refund)) return false;
  const rules = { enabled: true, earn_amount: award.earn_amount, earn_points: award.earn_points,
    min_spend: award.min_spend, earn_rounding: award.earn_rounding,
    tiers: [{ threshold: 0, multiplier: award.multiplier }] };
  const earned = amount => LoyaltyService.computeEarn(Money.fromMinor(amount, policy), rules).points;
  const before = earned(remaining);
  const points = before - earned(remaining - minor(refund));
  if (earned(minor(award.amount)) !== award.points || !Number.isSafeInteger(points) ||
      points < 0 || before > award.points) return false;

  const customer_id = new ObjectId(String(sale.customer_id));
  const rows = await db.collection('loyalty_ledger').find({
    sale_id: sale._id, license: sale.license, branch_id: sale.branch_id,
    type: { $in: ['earn', 'redeem', 'reverse'] },
  }).toArray();
  const history = (sale.items_return || []).map(block => block?.returnArray);
  if (history.some(row => !row || row.review_required?.includes('loyalty'))) return false;
  const credit = spending ? redemption(sale, award, history, returned, minor, policy) : {};
  if (!credit || rows.some(row => !customer_id.equals(row.customer_id))) return false;
  const earnings = rows.filter(row => row.type === 'earn');
  const debits = rows.filter(row => row.type === 'redeem');
  if (earnings.length !== Number(award.points > 0) || debits.length !== Number(spending) ||
      earnings.some(row => String(row._id) !== String(award.source) || row.points !== award.points) ||
      debits.some(row => String(row._id) !== String(award.debit) || row.points !== -award.redeemed ||
        row.value !== award.value)) return false;
  const prior = rows.filter(row => row.type === 'reverse');
  let retained = award.points;
  let outstanding = award.redeemed ?? 0;
  for (const row of history) {
    if (!row.returnObjId || !Number.isSafeInteger(row.points_reversed) || row.points_reversed < 0) return false;
    retained -= row.points_reversed;
    outstanding -= row.points_restored ?? 0;
    for (const movement of [-row.points_reversed, row.points_restored]) {
      if (!movement) continue;
      const match = prior.findIndex(entry => String(entry.return_id) === String(row.returnObjId) &&
        entry.points === movement);
      if (match < 0) return false;
      prior.splice(match, 1);
    }
  }
  const expected = [-points, credit.restored].filter(Boolean);
  if (prior.length && (!resumeId || prior.some(entry => {
    const index = expected.indexOf(entry.points);
    if (index < 0 || String(entry.return_id) !== String(resumeId)) return true;
    expected.splice(index, 1);
    return false;
  }))) return false;
  if (retained !== before || outstanding < 0) return false;
  const key = { _id: customer_id, license: sale.license };
  const filter = await require('./loyalty-reversal').accountFilter(key, sale.branch_id);
  const buyer = await db.collection('customers').findOne(filter,
    { projection: { loyalty: 1 } });
  const claim = await db.collection('loyalty_checkouts').findOne(key);
  const mine = resumeId && claim?.reversal && String(claim.return_id) === String(resumeId) &&
    String(claim.sale_id) === String(sale._id) && String(claim.branch_id) === String(sale.branch_id);
  if (claim && !mine && (claim.sale_id || !(claim.expires instanceof Date) || claim.expires > new Date())) return false;
  // Only the original local claim may repair a partial ledger. With a
  // complete ledger and no claim, just reconcile the receipt marker.
  if (prior.length && expected.length && !mine) return false;
  if (mine && (claim.reversal.earned !== points || claim.reversal.spent !== (credit.restored ?? 0) ||
      prior.some(row => !claim.reversal.entries.some(e => String(e.id) === String(row._id) &&
        e.points === row.points)))) return false;
  const applied = mine ? String(buyer?.loyalty?.lastReversal) === String(claim.token) : prior.length > 0;
  if (mine && prior.length && !applied) return false;
  if (!Number.isSafeInteger(buyer?.loyalty?.points) ||
      !Number.isSafeInteger(buyer.loyalty.pointsEarned) ||
      buyer.loyalty.pointsEarned < before - (applied ? points : 0) ||
      (spending && (!Number.isSafeInteger(buyer.loyalty.pointsRedeemed) ||
        buyer.loyalty.pointsRedeemed < outstanding - (applied ? credit.restored : 0)))) return false;
  return { ...credit, source: award.source, amount: refund, points };
}

async function post(db, sale, plan, returnId, ctx) {
  return require('./loyalty-reversal').reverse(db, new LoyaltyService(), {
    license: sale.license, branch_id: sale.branch_id, sale_id: sale._id,
  }, ctx, { ...plan, returnId });
}

// Reconstruct the pre-return spend from the saved receipt, never from
// client amounts. Only the latest, unlocked refund can have work pending.
async function recovery(db, sale) {
  const row = sale.items_return?.at(-1)?.returnArray;
  if (!sale.loyalty_award || !Array.isArray(sale.items) || sale.return_refund_lock || row?.exchange || !row?.returnObjId ||
      !Array.isArray(row.review_required) || !row.review_required.includes('loyalty') || !Array.isArray(row.returnValue) ||
      !(row.points_reversed || row.points_restored) || sale.is_deleted ||
      !['FullReturn', 'PartialReturn'].includes(sale.sale_process)) return null;
  const policy = Money.snapshot(sale.money || sale);
  const previous = sale.items_return.slice(0, -1);
  const minor = amount => Money.toMinor(amount, policy);
  const paid = previous.reduce((sum, item) => sum + minor(item.returnArray.itemsTotalAmount), 0);
  if (paid + minor(row.itemsTotalAmount) !== minor(sale.items_return_total)) return null;
  const original = { ...sale, items_return: previous, items_return_total: Money.fromMinor(paid, policy),
    items: [...sale.items, ...row.returnValue] };
  const plan = await quote(db, original, row.itemsTotalAmount, row.returnValue, row.returnObjId);
  if (!plan || plan.points !== row.points_reversed || plan.restored !== row.points_restored) return null;
  return { plan, row };
}

async function finish(db, scope, input) {
  if (!scope.customerAccess || !scope.userId || ![input?.id, input?.returnId].every(
    id => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id))) return false;
  const match = { _id: new ObjectId(input.id), branch_id: new ObjectId(scope.branchId),
    license: new ObjectId(scope.licenseId), is_deleted: { $ne: true }, return_refund_lock: { $exists: false } };
  const sales = db.collection('sales');
  const sale = await sales.findOne(match);
  const pending = sale && await recovery(db, sale);
  if (!pending || String(pending.row.returnObjId) !== input.returnId) return false;
  const { plan, row } = pending;
  if (input.points !== plan.points || input.restored !== plan.restored) return false;
  await post(db, sale, plan, row.returnObjId, scope);
  const remaining = row.review_required.filter(name => name !== 'loyalty');
  const path = 'items_return.' + (sale.items_return.length - 1) + '.returnArray.';
  const now = new Date();
  const result = await sales.updateOne({
    ...match, customer_id: sale.customer_id, loyalty_award: sale.loyalty_award,
    items_return: sale.items_return, items_return_total: sale.items_return_total,
  }, {
    $set: { updated_date: now, [path + 'points_recovery']: { user_id: scope.userId, date: now },
      ...(remaining.length ? { [path + 'review_required']: remaining } : {}) },
    ...(!remaining.length ? { $unset: { [path + 'review_required']: '' } } : {}),
  });
  return !!result.matchedCount;
}

module.exports = { quote, post, recovery, finish };
