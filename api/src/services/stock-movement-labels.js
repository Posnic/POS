'use strict';

const { ObjectId } = require('mongodb');
const { allowed } = require('../utils/mobile-pos-access');
const isId = (value) => /^[a-f0-9]{24}$/i.test(String(value));

// Read-time labels only. Never rewrite the audit trail or load other staff accounts.
module.exports = async function stockMovementLabels(req, rows) {
  const user = req.user;
  if (!isId(user?._id) || !rows.length) return rows;
  const actor = user.name || user.username;
  const { licenseId, branchId } = req.tenantContext || {};
  const bills = new Map();
  const isReturn = (r) =>
    r.process === 'Return Sale' &&
    isId(r.reference) &&
    String(r.license) === String(licenseId) &&
    String(r.branch_id) === String(branchId);
  const returns = rows.filter(isReturn);
  if (
    returns.length &&
    req.db &&
    isId(licenseId) &&
    isId(branchId) &&
    allowed(user, 'sales', 'read')
  ) {
    const sales = await req.db
      .collection('sales')
      .find(
        {
          _id: { $in: returns.map((r) => new ObjectId(String(r.reference))) },
          license: new ObjectId(String(licenseId)),
          branch_id: new ObjectId(String(branchId)),
          user_id: new ObjectId(String(user._id)),
          is_deleted: { $ne: true },
        },
        { projection: { sales_id: 1 } }
      )
      .toArray();
    for (const sale of sales) {
      if (typeof sale.sales_id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(sale.sales_id))
        bills.set(String(sale._id), sale.sales_id);
    }
  }
  return rows.map((row) => {
    const r = { ...row };
    if (actor && String(r.changed_by) === String(user._id)) r.changed_by = actor;
    if (isReturn(r) && bills.has(String(r.reference))) r.reference = bills.get(String(r.reference));
    return r;
  });
};
