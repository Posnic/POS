'use strict';

const { ObjectId } = require('mongodb');
const Money = require('../utils/currency');
const LoyaltyService = require('./loyalty.service');

// Reprice the retained spend with the original earning terms. Never round
// individual items into points, or substitute the customer's current tier.
async function quote(db, sale, refund) {
  const award = sale.loyalty_award;
  if (!award) return null;
  if (!ObjectId.isValid(String(sale.customer_id)) || !sale.license || !sale.branch_id || sale.loyalty_redeem_points ||
      !award.source || !Number.isSafeInteger(award.points) || award.points <= 0 ||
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
  const original = rows.filter(row => row.type === 'earn');
  if (original.length !== 1 || String(original[0]._id) !== String(award.source) ||
      original[0].points !== award.points || rows.some(row => !customer_id.equals(row.customer_id))) return false;
  const history = (sale.items_return || []).map(block => block?.returnArray);
  if (history.some(row => !row || row.review_required?.includes('loyalty'))) return false;
  const previous = history.filter(row => row.points_reversed);
  if (rows.length !== previous.length + 1 || previous.some(row => !rows.some(entry =>
    entry.type === 'reverse' && String(entry.return_id) === String(row.returnObjId) &&
    entry.points === -row.points_reversed)) || rows.reduce((sum, row) => sum + row.points, 0) !== before)
    return false;
  const key = { _id: customer_id, license: sale.license };
  const buyer = await db.collection('customers').findOne({ ...key, is_deleted: { $ne: true } },
    { projection: { loyalty: 1 } });
  if (!Number.isSafeInteger(buyer?.loyalty?.points) ||
      !Number.isSafeInteger(buyer.loyalty.pointsEarned) || buyer.loyalty.pointsEarned < before) return false;
  const claim = await db.collection('loyalty_checkouts').findOne(key);
  if (claim && (claim.sale_id || !(claim.expires instanceof Date) || claim.expires > new Date())) return false;
  return { source: award.source, amount: refund, points };
}

async function post(db, sale, plan, returnId, ctx) {
  return require('./loyalty-reversal').reverse(db, new LoyaltyService(), {
    license: sale.license, branch_id: sale.branch_id, sale_id: sale._id,
  }, ctx, { ...plan, returnId });
}

module.exports = { quote, post };
