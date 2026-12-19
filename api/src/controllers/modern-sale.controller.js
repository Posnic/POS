'use strict';

const { ObjectId } = require('mongodb');
const BaseModel = require('../models/base.model');
const sales = require('./sales.controller');
const service = require('../services/sale.service');
const paymentMethods = require('../services/payment-methods');
const { policy } = require('../utils/currency');
const { modernSaleReview } = require('../utils/runtime-info');

// The first slice is for a designated isolated retail branch. A client setting
// cannot enable the preview or replace the signed-in branch context.
async function context(req) {
  if (!modernSaleReview(process.env) || !sales.checkPermission('sales', 'write', req.user))
    return null;
  await sales.ensureContext(req);
  const scope = await sales.buildSaleContext(req);
  const branch = scope.branchSettings;
  if (
    String(scope.branchId) !== process.env.POSNIC_MODERN_REVIEW_BRANCH ||
    String(branch?._id) !== String(scope.branchId) ||
    !scope.licenseId ||
    String(branch.license) !== String(scope.licenseId) ||
    branch.table_options ||
    branch.cash_register_enable !== false ||
    !policy(branch).currencyCode
  )
    return null;
  // Exact cash is the only tender supported by this review page.
  const methods = await paymentMethods.read(await BaseModel.getDb(), branch);
  return methods.includes('Cash') ? scope : null;
}

async function open(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope) return res.status(403).json({ message: 'Checkout preview unavailable.' });
    const branch = scope.branchSettings;
    const money = policy(branch);
    return res.json({
      user: String(scope.userId),
      branch: String(scope.branchId),
      shop: branch.branch_name,
      currency: money.currencyCode,
      digits: money.currencyDigits,
    });
  } catch (error) {
    return next(error);
  }
}

// Only accept the fields this retail page owns. Read product names and prices
// from the authorized catalog and never accept a caller-provided policy.
async function total(req, res, next) {
  try {
    res.set('Cache-Control', 'no-store');
    const scope = await context(req);
    if (!scope) return res.status(403).json({ message: 'Checkout preview unavailable.' });
    const { items, customer_id, extra_discount, extra_discount_type } = req.body || {};
    const validId = (value) => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
    if (
      !Array.isArray(items) ||
      !items.length ||
      items.length > 100 ||
      items.some(
        (item) =>
          !validId(item?.item_id) ||
          !Number.isSafeInteger(item.item_quantity) ||
          item.item_quantity < 1
      ) ||
      (customer_id !== '' && !validId(customer_id)) ||
      !Number.isFinite(extra_discount) ||
      extra_discount < 0 ||
      !['price', 'percent'].includes(extra_discount_type)
    )
      return res.status(422).json({ message: 'Check the items and discount.' });
    const db = await BaseModel.getDb();
    const license = new ObjectId(scope.licenseId);
    const branch = new ObjectId(scope.branchId);
    const ids = items.map((line) => new ObjectId(line.item_id));
    const count = await db.collection('items').countDocuments({
      _id: { $in: ids },
      license,
      'branch_access.branch_id': branch,
      del_status: { $nin: [1, '1', true] },
      available_for_sale: { $ne: false },
      item_status: 'active',
      open_price: { $ne: true },
    });
    if (count !== ids.length)
      return res.status(422).json({ message: 'An item is unavailable for this sale.' });
    if (
      customer_id &&
      !(await db.collection('customers').findOne(
        {
          _id: new ObjectId(customer_id),
          license,
          branch_id: branch,
          is_deleted: { $ne: true },
        },
        { projection: { _id: 1 } }
      ))
    )
      return res.status(422).json({ message: 'Choose a customer from this branch.' });
    const result = await service.previewSale(
      {
        items: items.map(({ item_id, item_quantity }) => ({ item_id, item_quantity })),
        customer_id,
        extra_discount,
        extra_discount_type,
      },
      scope
    );
    if (!result.status) return res.status(422).json({ message: result.message });
    const { header, items: lines } = result.data;
    return res.json({
      header: {
        salesTotalForDoc: header.salesTotalForDoc,
        salesExtraDiscount: header.salesExtraDiscount,
        roundOffForDoc: header.roundOffForDoc,
      },
      items: lines.map(({ name, quantity, total }) => ({ name, quantity, total })),
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = { open, total };
