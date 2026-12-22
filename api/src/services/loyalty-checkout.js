'use strict';

const { ObjectId } = require('mongodb');
const { SALE_STATUS } = require('../constants');
const LoyaltyService = require('./loyalty.service');
const { withBranchScope } = require('./branch-scope');
const { scopeBranch } = require('./data-sharing');

const unavailable = 'Points unavailable. Check the customer balance or remove the points and review the total.';
const busy = 'Another sale is using these points. Check the previous sale before trying again.';
const oid = (value) => ObjectId.isValid(String(value)) ? new ObjectId(String(value)) : null;

// A preview uses the same exact-points rule as a committed redemption,
// without claiming the balance or exposing the customer's ledger.
function quotePoints(data, requested, basis, balance, cfg) {
  if (!Number.isSafeInteger(requested) || requested < 1 || !(basis > 0) || !cfg?.enabled)
    return unavailable;
  const quote = LoyaltyService.computeRedeem(requested, basis, balance, cfg);
  if (!quote.valid || quote.points !== requested || !(quote.value > 0) || quote.value > basis ||
      (data.loyalty_expected_value !== undefined && data.loyalty_expected_value !== quote.value))
    return unavailable;
  data.loyalty_redeem_points = quote.points;
  data.loyalty_redeem_value = quote.value;
}

// A single customer can spend on only one checkout at a time, including
// across API workers. Nothing from this local journal travels with a customer.
function loyaltyCheckout(db, service, context, requested) {
  const license = oid(context.licenseId);
  const branch_id = oid(context.branchId);
  const claims = db.collection('loyalty_checkouts');
  const token = new ObjectId();
  let owner, customer, saleId, points, value, wallet, rules;

  return {
    async price(data, basis) {
      const id = oid(data.customer_id);
      if (!license || !branch_id || !id || !Number.isSafeInteger(requested) || requested < 1 ||
          !(basis > 0)) return unavailable;
      const scope = await scopeBranch('customers', branch_id, context);
      const eligible = withBranchScope({ _id: id, license, is_deleted: { $ne: true } }, scope);
      const customers = db.collection('customers');
      if (!await customers.findOne(eligible, { projection: { _id: 1 } })) return unavailable;
      customer = { _id: id, license, branch_id };
      const request = typeof data.idempotencyKey === 'string' ? data.idempotencyKey : null;
      const now = new Date();
      // Expiry covers only an abandoned review. Once bound, an uncertain
      // insert must be reconciled by sale ID before another spend can begin.
      try {
        await claims.updateOne(
          { _id: id, license, sale_id: { $exists: false }, expires: { $lte: now } },
          { $set: { branch_id, token, request, expires: new Date(now.getTime() + 120000) } },
          { upsert: true }
        );
      } catch (error) {
        if (error.code === 11000) {
          const existing = await claims.findOne({ _id: id, license });
          // Do not tell a till to discard its journal while another worker
          // might still be committing this same request.
          if (!existing || !request || existing.request === request) throw new Error(busy, { cause: error });
          return busy;
        }
        throw error;
      }
      owner = { ...customer, token };
      const cfg = await service.getConfig(branch_id);
      const buyer = await customers.findOne(eligible, { projection: { loyalty: 1 } });
      if (!buyer || !cfg?.enabled) return unavailable;
      const error = quotePoints(data, requested, basis, buyer.loyalty?.points, cfg);
      if (error) return error;
      wallet = buyer.loyalty;
      rules = cfg;
      points = data.loyalty_redeem_points;
      value = data.loyalty_redeem_value;
    },

    async bind(doc) {
      if (!owner || !points || String(doc.customer_id) !== String(customer._id) ||
          String(doc.license) !== String(license) || String(doc.branch_id) !== String(branch_id) ||
          doc.loyalty_redeem_points !== points || doc.loyalty_redeem_value !== value)
        throw new Error(unavailable);
      doc._id ??= new ObjectId();
      // Freeze the award at checkout. A retry must not use tomorrow's
      // conversion rate, tier rules or branch currency.
      const lifetime = Number(wallet.pointsEarned || 0);
      const amount = Number(doc.sales_total);
      const { points: earned, tier } = LoyaltyService.computeEarn(amount, rules, lifetime);
      if (!Number.isFinite(amount) || amount < 0 || !Number.isSafeInteger(earned))
        throw new Error(unavailable);
      const posting = {
        amount, earned,
        before: wallet.points,
        previous: wallet.lastRedemptionSale ?? null,
        tier: wallet.tier || '',
        nextTier: LoyaltyService.tierFor(lifetime + earned, rules).name,
        currency: rules.currency || context.currency || '',
        debit: new ObjectId(),
        credit: new ObjectId(),
        date: new Date(),
      };
      doc.loyalty_award = {
        ...LoyaltyService.awardSnapshot(posting.credit, earned, amount, rules, tier),
        debit: posting.debit, redeemed: points, value,
      };
      const bound = await claims.updateOne(
        { ...owner, sale_id: { $exists: false } },
        { $set: { sale_id: doc._id, points, value, posting }, $unset: { expires: '' } }
      );
      if (!bound.matchedCount) throw new Error(busy);
      saleId = doc._id;
    },

    async insertFailed(error) {
      if (!saleId || (error.code !== 11000 && error.name !== 'ValidationError')) return;
      if (!await db.collection('sales').findOne({ _id: saleId, license, branch_id }))
        await claims.deleteOne({ ...owner, sale_id: saleId });
    },

    async settle(sale, ctx) {
      const id = oid(sale.customer_id);
      const saved = oid(sale._id);
      if (!id || !saved || !license || !branch_id || String(sale.license) !== String(license) ||
          String(sale.branch_id) !== String(branch_id)) throw new Error(unavailable);
      const key = { _id: id, license, branch_id, sale_id: saved };
      const claim = await claims.findOne(key);
      if (!claim) return null; // A confirmed retry has no remaining work.
      const plan = claim.posting;
      if (!plan || sale.loyalty_redeem_points !== claim.points ||
          sale.loyalty_redeem_value !== claim.value || sale.sales_total !== plan.amount ||
          [SALE_STATUS.CANCELLED, SALE_STATUS.REFUNDED, SALE_STATUS.PARTIALLY_REFUNDED].includes(sale.status))
        throw new Error(unavailable);

      const customers = db.collection('customers');
      const scope = await scopeBranch('customers', branch_id, context);
      const match = withBranchScope({ _id: id, license, is_deleted: { $ne: true } }, scope);
      const afterDebit = plan.before - claim.points;
      const balance = afterDebit + plan.earned;
      // MongoDB on an offline register may be standalone. Commit all three
      // totals and the sale link together, then fill in the two ledger rows.
      // The previous link fences a delayed retry even if balances repeat.
      const change = await customers.updateOne(
        { ...match, 'loyalty.lastRedemptionSale': plan.previous, 'loyalty.points': plan.before },
        {
          $inc: {
            'loyalty.points': plan.earned - claim.points,
            'loyalty.pointsEarned': plan.earned,
            'loyalty.pointsRedeemed': claim.points,
          },
          $set: {
            'loyalty.lastRedemptionSale': saved,
            'loyalty.lastUpdated': plan.date, updated_date: new Date(),
            ...(plan.earned ? { 'loyalty.tier': plan.nextTier } : {}),
          },
        }
      );
      if (!change.matchedCount && !await customers.findOne(
        { ...match, 'loyalty.lastRedemptionSale': saved }, { projection: { _id: 1 } }
      )) throw new Error(unavailable);
      const common = {
        customerId: id, customerName: sale.customer_name, branchId: branch_id,
        currency: plan.currency, saleId: saved, reference: sale.sales_id,
        ctx: { ...ctx, userId: sale.created_by_id, userName: sale.created_by },
      };
      await service._entry(db, {
        ...common, entryId: plan.debit, postedAt: plan.date, type: 'redeem',
        points: -claim.points, value: claim.value, balanceAfter: afterDebit,
        tierAt: plan.tier, reason: 'Redeemed on sale',
      });
      if (plan.earned) await service._entry(db, {
        ...common, entryId: plan.credit, postedAt: new Date(plan.date.getTime() + 1),
        type: 'earn', points: plan.earned, value: plan.amount, balanceAfter: balance,
        tierAt: plan.nextTier, reason: 'Sale',
      });
      const done = await claims.deleteOne({ ...key, token: claim.token });
      return done.deletedCount ? { data: { points: plan.earned, balance, tier: plan.nextTier } } : null;
    },

    // A lost HTTP response may arrive after the claim was already closed.
    // Recover the receipt only, without running award or referral hooks again.
    async receipt(sale) {
      const id = oid(sale.customer_id);
      const saved = oid(sale._id);
      if (!id || !saved || !license || !branch_id || String(sale.license) !== String(license) ||
          String(sale.branch_id) !== String(branch_id) ||
          [SALE_STATUS.CANCELLED, SALE_STATUS.REFUNDED, SALE_STATUS.PARTIALLY_REFUNDED].includes(sale.status))
        return null;
      const scope = await scopeBranch('customers', branch_id, context);
      const buyer = await db.collection('customers').findOne(withBranchScope({
        _id: id, license, is_deleted: { $ne: true }, 'loyalty.lastRedemptionSale': saved,
      }, scope), { projection: { _id: 1 } });
      if (!buyer) return null;
      const rows = await db.collection('loyalty_ledger').find({
        license, branch_id, customer_id: id, sale_id: saved, type: { $in: ['redeem', 'earn'] },
      }, { projection: { type: 1, points: 1, value: 1, balance_after: 1 } }).limit(3).toArray();
      const debit = rows.find(row => row.type === 'redeem');
      const credit = rows.find(row => row.type === 'earn');
      if (!debit || debit.points !== -sale.loyalty_redeem_points ||
          debit.value !== sale.loyalty_redeem_value || rows.length !== (credit ? 2 : 1) ||
          (credit && credit.balance_after !== debit.balance_after + credit.points)) return null;
      return {
        redeemed: -debit.points, earned: credit?.points ?? 0,
        balance: credit?.balance_after ?? debit.balance_after,
      };
    },

    async release() {
      if (owner && !saleId) await claims.deleteOne({ ...owner, sale_id: { $exists: false } });
    },
  };
}

module.exports = { loyaltyCheckout, quotePoints };
