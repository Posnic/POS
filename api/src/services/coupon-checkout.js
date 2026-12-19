'use strict';

// Serialize final validation through recording the redemption on this API.
// A license-wide offer must have one queue across its branches. Previews do
// not enter this queue. The issuer document below coordinates independent workers.
const tails = new Map();

async function beginCouponCheckout(license, code) {
  const key = JSON.stringify([String(license), String(code).trim().toUpperCase()]);
  const previous = tails.get(key);
  let resolve;
  const current = new Promise((release) => {
    resolve = release;
  });
  tails.set(key, current);
  if (previous) await previous;
  return () => {
    if (tails.get(key) === current) tails.delete(key);
    resolve();
  };
}

const { ObjectId } = require('mongodb');
const { setTimeout: delay } = require('node:timers/promises');
const { SALE_STATUS } = require('../constants');
const oid = (id) => (ObjectId.isValid(String(id)) ? new ObjectId(String(id)) : id);

// A checkout may lose its reply between any two writes. Recover only from
// the exact local sale bound before insert, never by code, date or amount.
async function settle(db, service, coupon) {
  const pending = coupon.checkout;
  const sale = await db.collection('sales').findOne(
    {
      _id: pending.sale_id,
      branch_id: pending.branch_id,
      license: coupon.license,
      coupon_code: coupon.code,
    },
    {
      projection: {
        status: 1,
        coupon_discount_value: 1,
        coupon_discount: 1,
        customer_name: 1,
        sales_id: 1,
        updated_by: 1,
      },
    }
  );
  if (!sale) return false;
  const discount = Number(sale.coupon_discount_value ?? sale.coupon_discount);
  if (sale.status === SALE_STATUS.CANCELLED || sale.status === SALE_STATUS.REFUNDED) {
    await service.reverse(pending.sale_id);
    return true;
  }
  if (!(discount > 0) || discount !== pending.discount) return false;
  const result = await service.apply(
    coupon.code,
    {
      saleId: sale._id,
      customerId: pending.customer_id,
      customerName: pending.customer_id ? sale.customer_name : '',
      reference: sale.sales_id,
      billTotal: pending.bill_total,
      discount,
      ctx: { branchId: pending.branch_id, userId: pending.actor, userName: sale.updated_by },
    },
    coupon
  );
  return result.status === true;
}

function claimable() {
  return {
    $or: [
      { checkout: { $exists: false } },
      { 'checkout.sale_id': { $exists: false }, 'checkout.expires': { $lte: new Date() } },
    ],
  };
}

async function reserveCoupon(db, service, code, branchId) {
  const branch = oid(branchId);
  const offers = db.collection('coupons');
  // Expiry only covers checks before a sale ID is bound. A stale worker
  // cannot bind after takeover. An uncertain insert never expires by time.
  const token = new ObjectId();
  const deadline = Date.now() + 5000;
  do {
    const offer = await service.getByCode(code);
    if (!offer || !branch || (offer.branch_id && String(offer.branch_id) !== String(branch)))
      return null;
    const scope = { _id: offer._id, license: offer.license, code: offer.code };
    if (offer.checkout?.sale_id) {
      if (await settle(db, service, offer)) continue;
    } else {
      const pending = { token, branch_id: branch, expires: new Date(Date.now() + 120000) };
      const acquired = await offers.updateOne(
        {
          ...scope,
          branch_id: offer.branch_id ?? null,
          ...claimable(),
        },
        { $set: { checkout: pending } }
      );
      if (acquired.matchedCount) {
        const owner = { ...scope, 'checkout.token': token };
        let bound = false;
        return {
          async bind(doc, { customerId, userId, billTotal, discount }) {
            if (!(discount > 0)) return;
            if (
              bound ||
              String(doc.license) !== String(scope.license) ||
              String(doc.branch_id) !== String(branch) ||
              doc.coupon_code !== scope.code
            )
              throw new Error('Coupon checkout changed. Review the sale.');
            doc._id ??= new ObjectId();
            const checkout = {
              token,
              branch_id: branch,
              sale_id: oid(doc._id),
              customer_id: oid(customerId || null),
              actor: oid(userId || null),
              bill_total: billTotal,
              discount,
            };
            const result = await offers.updateOne(
              { ...owner, 'checkout.sale_id': { $exists: false } },
              { $set: { checkout } }
            );
            if (!result.matchedCount) throw new Error('Coupon checkout changed. Review the sale.');
            bound = true;
            offer.checkout = checkout;
          },
          async insertFailed(error) {
            // A rejected insert may be released. A lost acknowledgement must
            // stay bound until a worker can verify the matching sale.
            if (!bound || (error.code !== 11000 && error.name !== 'ValidationError')) return;
            if (
              await db.collection('sales').findOne({
                _id: offer.checkout.sale_id,
                license: offer.license,
                branch_id: branch,
              })
            )
              return;
            await offers.updateOne(owner, { $unset: { checkout: '' } });
          },
          get boundOffer() {
            if (!bound) throw new Error('Coupon has no bound sale.');
            return offer;
          },
          async finish() {
            if (bound && !(await settle(db, service, offer)))
              throw new Error('Coupon sale needs reconciliation.');
          },
          async release() {
            if (!bound)
              await offers.updateOne(
                { ...owner, 'checkout.sale_id': { $exists: false } },
                { $unset: { checkout: '' } }
              );
          },
        };
      }
    }
    await delay(40);
  } while (Date.now() < deadline);
  throw new Error('Coupon checkout is pending. Check the original sale before retrying.');
}

module.exports = { beginCouponCheckout, reserveCoupon, claimable };
