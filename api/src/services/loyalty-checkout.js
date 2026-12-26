'use strict';

const { ObjectId } = require('mongodb');
const LoyaltyService = require('./loyalty.service');
const { SALE_STATUS } = require('../constants');
const { scopeBranch } = require('./data-sharing');
const { withBranchScope } = require('./branch-scope');
const { calculateSaleHeader } = require('./sale-header');
const { policy } = require('../utils/currency');

// Local checkout claims serialize only sales sharing this database.
// A paired till cannot safely spend a copy of a cloud balance.
function localCounterPoints(env = process.env) {
  const { isMultiTenant } = require('../db/tenant-context');
  const { resolveMode } = require('../utils/runtime-info');
  return (
    !isMultiTenant() &&
    // Desktop also sets POSNIC_KEY for the installation. Pairing is separate.
    resolveMode(env) !== 'cloud' &&
    env.POSNIC_CLOUD !== '1' &&
    (!env.POSNIC_SYNC_PAIRED || env.POSNIC_SYNC_PAIRED === '0')
  );
}

// The caller supplies the customer already resolved under the shop's sharing
// policy. Only the issuing branch can quote a redemption on its balance.
async function quotePoints(data, context, buyer, subtotal, requested) {
  if (
    !buyer ||
    String(buyer.license) !== String(context.licenseId) ||
    String(buyer.branch_id) !== String(context.branchId) ||
    String(buyer._id) !== String(data.customer_id) ||
    (requested !== undefined && (!Number.isSafeInteger(requested) || requested < 1))
  )
    return null;
  const balance = buyer.loyalty?.points ?? 0;
  if (!Number.isSafeInteger(balance) || balance < 0) return null;
  const rules = await new LoyaltyService().getConfig(context.branchId);
  if (rules.enabled !== true || String(rules.license) !== String(context.licenseId)) return null;

  if (requested === undefined) return { balance };
  // Reveal a correction only after both customer scope and programme checks.
  if (requested > balance) return { insufficient: true, balance };

  // Derive the limit from merchandise after manual discounts and coupons.
  // A delivery fee, tip or cash rounding must never increase that limit.
  const base = { ...data, loyalty_redeem_points: 0, loyalty_redeem_value: 0 };
  const basis = calculateSaleHeader(base, subtotal, {
    ...context,
    roundOff: false,
    outletCharge: 0,
  }).salesTotalForDoc;
  if (!(basis > 0) || !Number.isFinite(basis)) return null;
  const quote = LoyaltyService.computeRedeem(requested, basis, balance, rules);
  const scale = 10 ** policy(context.branchSettings).currencyDigits;
  if (
    !quote.valid ||
    quote.points !== requested ||
    !(quote.value > 0) ||
    quote.value > basis ||
    Math.round(quote.value * scale) / scale !== quote.value ||
    (data.loyalty_expected_value !== undefined && data.loyalty_expected_value !== quote.value)
  )
    return null;
  context.pointsClaim?.terms(buyer, rules);
  return { balance, used: requested, discount: quote.value };
}

// Serialize redemptions across workers using the same checkout database.
// Only an unbound pricing attempt can expire. Losing the insert response
// must never free points that may already be attached to a saved sale.
async function claimPoints(db, context, customerId) {
  const claims = db.collection('loyalty_checkouts');
  const key = { _id: new ObjectId(customerId), license: new ObjectId(context.licenseId) };
  const token = new ObjectId();
  const branch_id = new ObjectId(context.branchId);
  const owner = { ...key, token, branch_id };
  const unbound = { sale_id: { $exists: false } };
  const now = new Date();
  try {
    await claims.updateOne(
      { ...key, ...unbound, expires: { $lte: now } },
      { $set: { token, branch_id, expires: new Date(now.getTime() + 120000) } },
      { upsert: true }
    );
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
  let wallet, rules;
  let bound;
  let points;
  let posted = false;
  let refused = false;
  return {
    terms(buyer, config) {
      if (String(buyer?._id) === String(key._id) && String(buyer.license) === String(key.license)) {
        wallet = buyer.loyalty;
        rules = config;
      }
    },
    async bind(saleId, doc) {
      if (
        String(doc.customer_id) !== String(key._id) ||
        !(doc.loyalty_redeem_points > 0) ||
        !rules?.enabled ||
        !Number.isSafeInteger(wallet?.points) ||
        wallet.points < doc.loyalty_redeem_points
      )
        return false;
      // Keep the original tier, rates and ledger identities through a restart.
      const lifetime = wallet.pointsEarned ?? 0;
      const amount = doc.sales_total;
      const { points: earned } = LoyaltyService.computeEarn(amount, rules, lifetime);
      if (
        !Number.isFinite(amount) ||
        amount < 0 ||
        !Number.isSafeInteger(earned) ||
        earned < 0 ||
        !Number.isSafeInteger(lifetime)
      )
        return false;
      const posting = {
        before: wallet.points,
        previous: wallet.lastRedemptionSale ?? null,
        lifetime,
        amount,
        earned,
        tier: wallet.tier || '',
        nextTier: LoyaltyService.tierFor(lifetime + earned, rules).name,
        currency: rules.currency || context.currency || '',
        debit: new ObjectId(),
        credit: new ObjectId(),
      };
      const change = await claims.updateOne(
        { ...owner, ...unbound },
        {
          $set: {
            sale_id: saleId,
            points: doc.loyalty_redeem_points,
            value: doc.loyalty_redeem_value,
            started: new Date(),
            posting,
          },
          $unset: { expires: '' },
        }
      );
      if (change.matchedCount !== 1) return false;
      bound = saleId;
      points = doc.loyalty_redeem_points;
      return true;
    },
    confirm(saleId, result) {
      if (
        bound &&
        String(saleId) === String(bound) &&
        result?.status === true &&
        !result.data?.duplicate &&
        result.data?.points === points
      )
        posted = true;
    },
    rejectInsert() {
      refused = true;
    },
    get pending() {
      return !!bound && !posted;
    },
    async release() {
      if (bound && !posted && !refused) return;
      await claims.deleteOne({ ...owner, ...(bound ? { sale_id: bound } : unbound) });
    },
  };
}

// A sale can survive a lost response on a standalone till without Mongo
// transactions. Update the wallet and its sale marker in one document write.
// A retry can then complete missing ledger rows without moving money or stock.
async function settlePoints(db, service, sale, licenseId) {
  const license = new ObjectId(licenseId);
  if (
    !sale?.customer_id ||
    !sale.branch_id ||
    !sale._id ||
    String(sale.license) !== String(license)
  )
    throw new Error('Check points checkout scope.');
  const branch_id = new ObjectId(sale.branch_id);
  const customer = new ObjectId(sale.customer_id);
  const sale_id = new ObjectId(sale._id);
  const key = { _id: customer, license, branch_id, sale_id };
  const claims = db.collection('loyalty_checkouts');
  const claim = await claims.findOne(key);
  if (!claim) return null;
  const plan = claim.posting;
  if (
    !plan ||
    sale.loyalty_redeem_points !== claim.points ||
    sale.loyalty_redeem_value !== claim.value ||
    sale.sales_total !== plan.amount ||
    sale.is_deleted ||
    [SALE_STATUS.CANCELLED, SALE_STATUS.REFUNDED, SALE_STATUS.PARTIALLY_REFUNDED].includes(
      sale.status
    )
  )
    throw new Error('Check saved sale before applying points.');

  const customers = db.collection('customers');
  const scope = await scopeBranch('customers', branch_id, { licenseId: license });
  const match = withBranchScope({ _id: customer, license, is_deleted: { $ne: true } }, scope);
  const remaining = plan.before - claim.points;
  const balance = remaining + plan.earned;
  const change = await customers.updateOne(
    {
      ...match,
      'loyalty.lastRedemptionSale': plan.previous,
      'loyalty.points': plan.before,
      $expr: { $eq: [{ $ifNull: ['$loyalty.pointsEarned', 0] }, plan.lifetime] },
    },
    {
      $inc: {
        'loyalty.points': plan.earned - claim.points,
        'loyalty.pointsEarned': plan.earned,
        'loyalty.pointsRedeemed': claim.points,
      },
      $set: {
        'loyalty.lastRedemptionSale': sale_id,
        'loyalty.lastUpdated': claim.started,
        updated_date: new Date(),
        ...(plan.earned ? { 'loyalty.tier': plan.nextTier } : {}),
      },
    }
  );
  if (
    change.matchedCount !== 1 &&
    !(await customers.findOne(
      { ...match, 'loyalty.lastRedemptionSale': sale_id },
      { projection: { _id: 1 } }
    ))
  )
    throw new Error('Check the customer balance before applying points.');

  async function entry(entryId, type, points, value, balanceAfter, tierAt, reason) {
    try {
      await service._entry(db, {
        entryId,
        type,
        points,
        value,
        balanceAfter,
        tierAt,
        reason,
        postedAt: claim.started,
        customerId: customer,
        customerName: sale.customer_name,
        branchId: branch_id,
        currency: plan.currency,
        saleId: sale_id,
        reference: sale.sales_id,
        ctx: { userId: sale.created_by_id, userName: sale.created_by },
      });
    } catch (err) {
      if (
        err.code !== 11000 ||
        !(await db.collection('loyalty_ledger').findOne({
          _id: entryId,
          license,
          branch_id,
          sale_id,
          customer_id: customer,
          type,
          points,
          value: LoyaltyService.ledgerValue(value),
          balance_after: balanceAfter,
        }))
      )
        throw err;
    }
  }
  await entry(
    plan.debit,
    'redeem',
    -claim.points,
    claim.value,
    remaining,
    plan.tier,
    'Redeemed on sale'
  );
  if (plan.earned)
    await entry(plan.credit, 'earn', plan.earned, plan.amount, balance, plan.nextTier, 'Sale');
  await claims.deleteOne({ ...key, token: claim.token });
  return { redeemed: claim.points, earned: plan.earned, balance, tier: plan.nextTier };
}

// A lost response can leave the cashier looking at an already repaired bill.
// A missing claim alone is not evidence of a completed posting.
async function recoverPoints(db, sale, license) {
  if (
    [SALE_STATUS.CANCELLED, SALE_STATUS.REFUNDED, SALE_STATUS.PARTIALLY_REFUNDED].includes(
      sale.status
    )
  )
    return false;
  if (await settlePoints(db, new LoyaltyService(), sale, license)) return true;
  const customer = new ObjectId(sale.customer_id);
  const branch_id = new ObjectId(sale.branch_id);
  const scope = await scopeBranch('customers', branch_id, { licenseId: license });
  const marked = await db.collection('customers').findOne(
    withBranchScope(
      {
        _id: customer,
        license,
        is_deleted: { $ne: true },
        'loyalty.lastRedemptionSale': sale._id,
      },
      scope
    ),
    { projection: { _id: 1 } }
  );
  if (!marked) return false;
  return !!(await db.collection('loyalty_ledger').findOne(
    {
      customer_id: customer,
      branch_id,
      license,
      sale_id: sale._id,
      type: 'redeem',
      points: -sale.loyalty_redeem_points,
      value: sale.loyalty_redeem_value,
    },
    { projection: { _id: 1 } }
  ));
}

module.exports = { localCounterPoints, quotePoints, claimPoints, settlePoints, recoverPoints };
