'use strict';

const { ObjectId } = require('mongodb');
const LoyaltyService = require('./loyalty.service');
const { withBranchScope } = require('./branch-scope');
const { scopeBranch } = require('./data-sharing');

const unavailable = 'Points unavailable. Check the customer balance or remove the points and review the total.';
const busy = 'Another sale is using these points. Check the previous sale before trying again.';
const oid = (value) => ObjectId.isValid(String(value)) ? new ObjectId(String(value)) : null;

// A single customer can spend on only one checkout at a time, including
// across API workers. Nothing from this local journal travels with a customer.
function loyaltyCheckout(db, service, context, requested) {
  const license = oid(context.licenseId);
  const branch_id = oid(context.branchId);
  const claims = db.collection('loyalty_checkouts');
  const token = new ObjectId();
  let owner, customer, saleId, points, value;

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
      const quote = LoyaltyService.computeRedeem(requested, basis, buyer.loyalty?.points, cfg);
      if (!quote.valid || quote.points !== requested || !(quote.value > 0) || quote.value > basis ||
          (data.loyalty_expected_value !== undefined && data.loyalty_expected_value !== quote.value))
        return unavailable;
      points = data.loyalty_redeem_points = quote.points;
      value = data.loyalty_redeem_value = quote.value;
    },

    async bind(doc) {
      if (!owner || !points || String(doc.customer_id) !== String(customer._id) ||
          String(doc.license) !== String(license) || String(doc.branch_id) !== String(branch_id) ||
          doc.loyalty_redeem_points !== points || doc.loyalty_redeem_value !== value)
        throw new Error(unavailable);
      doc._id ??= new ObjectId();
      const bound = await claims.updateOne(
        { ...owner, sale_id: { $exists: false } },
        { $set: { sale_id: doc._id, points, value }, $unset: { expires: '' } }
      );
      if (!bound.matchedCount) throw new Error(busy);
      saleId = doc._id;
    },

    async insertFailed(error) {
      if (!saleId || (error.code !== 11000 && error.name !== 'ValidationError')) return;
      if (!await db.collection('sales').findOne({ _id: saleId, license, branch_id }))
        await claims.deleteOne({ ...owner, sale_id: saleId });
    },

    async posted(sale, result) {
      if (saleId && String(sale._id) === String(saleId) && result?.status === true &&
          result.data?.points === points)
        await claims.deleteOne({ ...owner, sale_id: saleId });
    },

    async release() {
      if (owner && !saleId) await claims.deleteOne({ ...owner, sale_id: { $exists: false } });
    },
  };
}

module.exports = { loyaltyCheckout };
