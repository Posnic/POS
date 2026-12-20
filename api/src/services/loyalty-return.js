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
async function quote(db, sale, refund, returned = []) {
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
  if (prior.length || retained !== before || outstanding < 0) return false;
  const key = { _id: customer_id, license: sale.license };
  const filter = await require('./loyalty-reversal').accountFilter(key, sale.branch_id);
  const buyer = await db.collection('customers').findOne(filter,
    { projection: { loyalty: 1 } });
  if (!Number.isSafeInteger(buyer?.loyalty?.points) ||
      !Number.isSafeInteger(buyer.loyalty.pointsEarned) || buyer.loyalty.pointsEarned < before ||
      (spending && (!Number.isSafeInteger(buyer.loyalty.pointsRedeemed) ||
        buyer.loyalty.pointsRedeemed < outstanding))) return false;
  const claim = await db.collection('loyalty_checkouts').findOne(key);
  if (claim && (claim.sale_id || !(claim.expires instanceof Date) || claim.expires > new Date())) return false;
  return { ...credit, source: award.source, amount: refund, points };
}

async function post(db, sale, plan, returnId, ctx) {
  return require('./loyalty-reversal').reverse(db, new LoyaltyService(), {
    license: sale.license, branch_id: sale.branch_id, sale_id: sale._id,
  }, ctx, { ...plan, returnId });
}

module.exports = { quote, post };
