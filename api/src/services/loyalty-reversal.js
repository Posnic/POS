'use strict';

const { ObjectId } = require('mongodb');
const { LEDGER_TYPE: type } = require('../constants/loyalty.constants');

async function accountFilter(key, branchId) {
  const { scopeBranch } = require('./data-sharing');
  const { withBranchScope } = require('./branch-scope');
  const scope = await scopeBranch('customers', branchId, { licenseId: key.license, branchId });
  return withBranchScope({ ...key, is_deleted: { $ne: true } }, scope);
}

const review = () => new Error('Review the original loyalty ledger and customer balance before continuing.');
const done = (reversed = 0) => ({ status: true, data: { reversed },
  message: reversed ? 'Loyalty reversed' : 'Nothing to reverse' });

function completed(rows, prior) {
  if (!prior.length) return false;
  // Older entries have no reservation ID. Only a complete, matching set
  // proves a previous attempt. Never guess how far a partial write got.
  if (prior.length !== rows.length || rows.some(row => !prior.some(entry =>
    String(entry.customer_id) === String(row.customer_id) && entry.points === -row.points &&
    String(entry.branch_id ?? '') === String(row.branch_id ?? '')))) throw review();
  return true;
}

async function reverse(db, service, scope, ctx, adjustment) {
  if (!scope.license || !scope.sale_id) throw review();
  const ledger = db.collection('loyalty_ledger');
  let rows = await ledger.find({ ...scope, type: { $in: [type.EARN, type.REDEEM] } }).toArray();
  if (adjustment) {
    const { returnId, source, debit, points, restored = 0, amount, value } = adjustment;
    if (!returnId || ![points, restored].every(n => Number.isSafeInteger(n) && n >= 0) ||
        !(points || restored)) throw review();
    const movements = [];
    for (const [kind, id, delta, money] of [
      [type.REDEEM, debit, -restored, value], [type.EARN, source, points, amount],
    ]) {
      if (!delta) continue;
      const originals = rows.filter(row => row.type === kind);
      if (originals.length !== 1 || !id || String(originals[0]._id) !== String(id) ||
          Math.sign(originals[0].points) !== Math.sign(delta) ||
          Math.abs(delta) > Math.abs(originals[0].points)) throw review();
      movements.push({ ...originals[0], points: delta, value: money });
    }
    rows = movements;
  }
  if (!rows.length) return done();
  const { customer_id, branch_id } = rows[0];
  if (!customer_id || new Set(rows.map(row => row.type)).size !== rows.length ||
      rows.some(row => String(row.customer_id) !== String(customer_id) ||
        String(row.branch_id) !== String(branch_id) || !Number.isSafeInteger(row.points) ||
        (row.type === type.EARN ? row.points <= 0 : row.points >= 0))) throw review();
  const key = { _id: customer_id, license: scope.license };
  const customer = await accountFilter(key, branch_id);
  const customers = db.collection('customers');
  const claims = db.collection('loyalty_checkouts');
  const part = adjustment ? { return_id: adjustment.returnId } : {};
  const identity = { ...key, sale_id: scope.sale_id, branch_id: branch_id ?? null, ...part };
  const history = () => ledger.find({ ...scope, type: type.REVERSE, ...part }).toArray();
  // Read the account before checking for a completed reversal. A concurrent
  // writer can advance the marker only while holding the same customer claim.
  const buyer = await customers.findOne(customer, { projection: { loyalty: 1 } });
  if (!buyer?.loyalty) throw review();
  let claim = await claims.findOne(identity);
  if (!claim) {
    const existing = await history();
    if (existing.length) {
      claim = await claims.findOne(identity);
      if (!claim && completed(rows, await history())) return done();
    }
  }
  if (!claim) {
    const wallet = buyer.loyalty;
    const earned = rows.find(row => row.type === type.EARN)?.points || 0;
    const spent = -(rows.find(row => row.type === type.REDEEM)?.points || 0);
    if (![wallet.points, wallet.pointsEarned ?? 0, wallet.pointsRedeemed ?? 0].every(Number.isSafeInteger) ||
        (wallet.pointsEarned ?? 0) < earned || (wallet.pointsRedeemed ?? 0) < spent) throw review();
    const config = await service.getConfig(branch_id);
    const tier = service.constructor.tierFor((wallet.pointsEarned ?? 0) - earned, config).name;
    const reversal = { earned, spent, before: wallet.points, lifetime: wallet.pointsEarned ?? null,
      redeemed: wallet.pointsRedeemed ?? null, previous: wallet.lastReversal ?? null, tier,
      entries: rows.map(row => ({ id: new ObjectId(), type: row.type, points: -row.points })),
      date: new Date(), userId: ctx.userId, userName: ctx.userName };
    claim = { ...identity, token: new ObjectId(), reversal };
    try {
      // Only unbound, expired checkouts may be reclaimed. A posting or
      // reversal with a sale ID survives restarts until it is reconciled.
      await claims.deleteOne({ ...key, sale_id: { $exists: false }, expires: { $lte: new Date() } });
      await claims.insertOne(claim);
    } catch (error) {
      if (error.code !== 11000) throw error;
      claim = await claims.findOne(identity);
      if (!claim && completed(rows, await history())) return done();
    }
  }
  if (!claim?.reversal || String(claim.return_id) !== String(adjustment?.returnId)) throw review();
  const { token, reversal: plan } = claim;
  const release = () => claims.deleteOne({ ...identity, token });
  const prior = await history();
  if (prior.some(row => !plan.entries.some(entry => String(entry.id) === String(row._id)))) {
    // A previous worker finished between our reads and insertion.
    if (completed(rows, prior)) {
      await release();
      return done();
    }
  }
  if (plan.entries.length !== rows.length || plan.entries.some(entry =>
    !rows.some(row => row.type === entry.type && row.points === -entry.points))) throw review();
  // Apply both counters and the balance in one customer write. The marker
  // allows recovery after a lost reply without reapplying either movement.
  const change = await customers.updateOne({
    ...customer, 'loyalty.lastReversal': plan.previous, 'loyalty.points': plan.before,
    'loyalty.pointsEarned': plan.lifetime, 'loyalty.pointsRedeemed': plan.redeemed,
  }, {
    $inc: { 'loyalty.points': plan.spent - plan.earned, 'loyalty.pointsEarned': -plan.earned,
      'loyalty.pointsRedeemed': -plan.spent },
    $set: { 'loyalty.lastReversal': token, 'loyalty.tier': plan.tier,
      'loyalty.lastUpdated': plan.date, updated_date: plan.date },
  });
  if (!change.matchedCount && !await customers.findOne({ ...customer, 'loyalty.lastReversal': token })) {
    if (completed(rows, await history())) return done();
    throw review();
  }
  let balance = plan.before;
  for (const [index, entry] of plan.entries.entries()) {
    const row = rows.find(item => item.type === entry.type);
    balance += entry.points;
    await service._entry(db, { entryId: entry.id, customerId: customer_id, customerName: row.customer_name,
      branchId: branch_id, type: type.REVERSE, points: entry.points, balanceAfter: balance,
      value: row.value, currency: row.currency, saleId: scope.sale_id, reference: row.reference,
      returnId: adjustment?.returnId, reason: adjustment ? 'Sale return' : 'Sale returned/voided',
      tierAt: plan.tier, postedAt: new Date(plan.date.getTime() + index),
      ctx: { userId: plan.userId, userName: plan.userName } });
  }
  const result = await release();
  return done(result.deletedCount ? rows.length : 0);
}

module.exports = { reverse, accountFilter };
