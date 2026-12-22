'use strict';
const { ObjectId } = require('mongodb');

// A saved sale can outlive its HTTP response or even its open shift. On
// replay inspect the original drawer only. Never add a missing entry here.
module.exports = async function saleRegisterReview(sale, branchId, licenseId, { db, heldCash } = {}) {
  if (sale.register_review_required === true) return true;
  if (!sale.cashregister_id) return false;
  if (!branchId || !licenseId || !sale._id || String(sale.branch_id) !== String(branchId) ||
      String(sale.license) !== String(licenseId)) return true;
  try {
    db ??= await require('../models/base.model').getDb();
    const id = new ObjectId(String(sale._id));
    const linked = { $filter: {
      input: { $ifNull: ['$register_sales', []] }, as: 'row',
      cond: { $in: [{ $ifNull: ['$$row.sales_id', '$$row.sale_id'] }, [id, String(id)]] },
    } };
    const shift = await db.collection('cashregister').findOne({
      _id: new ObjectId(String(sale.cashregister_id)),
      branch_id: new ObjectId(String(branchId)), license: new ObjectId(String(licenseId)),
    }, { projection: {
      links: heldCash === undefined ? { $size: linked } : { $slice: [linked, 2] },
    } });
    if (heldCash === undefined) return shift?.links !== 1;
    if (shift?.links?.length !== 1) return true;
    // A parked bill already had a zero-value row. Its ID alone cannot
    // establish that the later cash settlement reached this drawer.
    const [row] = shift.links;
    return !Number.isFinite(heldCash) || heldCash <= 0 ||
      row.register_amount !== heldCash || row.register_paymentmode !== 'Cash' ||
      row.multi_payment?.Cash !== heldCash || Object.keys(row.multi_payment).length !== 1;
  } catch {
    // A drawer read failure must not convert a committed sale into a refusal.
    return true;
  }
};
