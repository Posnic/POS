'use strict';
const { ObjectId } = require('mongodb');

// A saved sale can outlive its HTTP response or even its open shift. On
// replay inspect the original drawer only. Never add a missing entry here.
module.exports = async function saleRegisterReview(sale, branchId, licenseId) {
  if (sale.register_review_required === true) return true;
  if (!sale.cashregister_id) return false;
  if (!branchId || !licenseId || !sale._id || String(sale.branch_id) !== String(branchId) ||
      String(sale.license) !== String(licenseId)) return true;
  try {
    const db = await require('../models/base.model').getDb();
    const id = new ObjectId(String(sale._id));
    const shift = await db.collection('cashregister').findOne({
      _id: new ObjectId(String(sale.cashregister_id)),
      branch_id: new ObjectId(String(branchId)), license: new ObjectId(String(licenseId)),
    }, { projection: {
      links: { $size: { $filter: {
        input: { $ifNull: ['$register_sales', []] }, as: 'row',
        cond: { $in: [{ $ifNull: ['$$row.sales_id', '$$row.sale_id'] }, [id, String(id)]] },
      } } },
    } });
    return shift?.links !== 1;
  } catch {
    // A drawer read failure must not convert a committed sale into a refusal.
    return true;
  }
};
