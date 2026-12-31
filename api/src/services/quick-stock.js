'use strict';

const { ObjectId } = require('mongodb');
const inventory = require('./mobile-inventory');
const items = require('./mobile-products');
const { fail } = require('../utils/branch-access');
const { allowed } = require('../utils/mobile-pos-access');
const { withBranchScope } = require('./branch-scope');

function canSetPrice(user) {
  return ['owner', 'admin', 'super_admin'].includes(
    String(user?.usertype || user?.role).toLowerCase()
  );
}

function canCreateAtTill(user, branch) {
  return (
    (!process.env.POSNIC_SYNC_PAIRED || process.env.POSNIC_SYNC_PAIRED === '0') &&
    ![false, 'false'].includes(branch.stock_management) &&
    canSetPrice(user) &&
    allowed(user, 'item', 'read') &&
    allowed(user, 'item', 'write')
  );
}

async function access(req) {
  if (req.query?.targetBranchId || req.body?.targetBranchId) fail('Use the current branch.', 403);
  const c = await inventory.access(req);
  if ([false, 'false'].includes(c.branch.stock_management))
    fail('Enable stock management for this branch.', 403);
  if (!allowed(req.user, 'item', 'write')) fail('Item write permission required.', 403);
  return {
    c,
    scope: { shopId: c.shopId, branchId: String(c.branchId), staffId: String(c.userId) },
    prices: canSetPrice(req.user),
    quick: { ...req, quickStockDesktop: !req.handsetDevice },
  };
}

async function lookup(req) {
  const { c, scope, prices, quick } = await access(req);
  const q = String(req.query?.q || '').trim();
  if (q.length > 100) fail('Enter up to 100 characters.');
  const info = {
    scope,
    prices,
    digits: require('../utils/currency').policy(c.branch).currencyDigits,
    branch: c.branch.branch_name || scope.branchId,
  };
  if (!q) {
    if (req.query?.fromSale === '1') {
      if (req.handsetDevice || !canCreateAtTill(req.user, c.branch))
        fail('Item write permission required.', 403);
      const money = require('../utils/currency').counterPolicy(c.branch);
      info.currency = money.currencyCode;
      info.taxEnabled =
        c.branch.indian_gst === 'gst_on' ||
        (c.branch.module_tax_enable ?? c.branch.tax_checkbox ?? true);
      info.defaultTax = info.taxEnabled ? String(c.branch.default_tax || '') : '';
      info.taxInclusive = c.branch.tax_type !== 'exclusive';
    }
    const saleOptions =
      req.query?.fromSale === '1'
        ? { sale: true, categoryAfter: req.query.categoryAfter, taxAfter: req.query.taxAfter }
        : {};
    return { ...info, options: await items.options({ ...quick, query: {} }, saleOptions) };
  }
  const exact = await items.lookup({ ...quick, query: { barcode: q } });
  const page = exact.rows.length
    ? exact
    : await inventory.catalogue({ ...quick, query: { q, limit: '25' } });
  const supplierRead = allowed(req.user, 'supplier', 'read');
  const rows = await req.db
    .collection('items')
    .find(
      {
        license: c.license,
        branch_id: c.branchId,
        _id: { $in: page.rows.map((r) => new ObjectId(r.id)) },
      },
      {
        projection: {
          ...(prices ? { company_price: 1 } : {}),
          selling_price: 1,
          category_name: 1,
          barcode_id: 1,
        },
      }
    )
    .toArray();
  const details = new Map(rows.map((r) => [String(r._id), r]));
  return {
    ...info,
    exact: !!exact.rows.length,
    more: !!(page.next || page.truncated),
    rows: page.rows.map((r) => {
      const row = details.get(r.id);
      if (!row) fail('Check item assignment in this branch before receiving stock.', 409);
      return {
        ...r,
        ...(!supplierRead ? { supplierId: '', supplierName: '' } : {}),
        barcode: String(row.barcode_id || ''),
        category: row.category_name || '',
        selling: Number(row.selling_price || 0),
        ...(prices ? { cost: Number(row.company_price || 0) } : {}),
      };
    }),
  };
}

async function save(req) {
  const { c, scope, prices, quick } = await access(req);
  const b = req.body || {};
  if (Object.keys(scope).some((k) => scope[k] !== b.scope?.[k]))
    fail('Branch or employee changed. Reopen Quick Stock.', 409);
  const { factor, currencyDigits } = require('../utils/currency').policy(c.branch);
  if ((b.product || b.selling !== undefined) && (b.digits ?? 2) !== currencyDigits)
    fail('Currency changed. Reopen Quick Stock.', 409);
  if (b.product) {
    if (b.product.opening > 999999999) fail('Check opening stock.');
    if (!prices) fail('Ask a manager to create a priced item.', 403);
    if (!b.product.tracked || b.product.opening == null) fail('Enter opening stock.');

    if (b.fromSale === true) {
      if (req.handsetDevice || !canCreateAtTill(req.user, c.branch))
        fail('Item write permission required.', 403);
      if (
        !require('../utils/currency').matchesCounterMoney(
          { currency: b.currency, digits: b.digits },
          c.branch
        )
      )
        fail('Currency changed. Reopen Quick Stock.', 409);
      if (
        b.product.taxId &&
        c.branch.indian_gst !== 'gst_on' &&
        !(c.branch.module_tax_enable ?? c.branch.tax_checkbox ?? true)
      )
        fail('Tax settings changed. Review the product before saving.', 409);
      if (
        !Number.isFinite(b.taxRate) ||
        b.product.weighed ||
        b.product.opening < 1000 ||
        !b.product.available ||
        !b.product.price
      )
        fail('Check opening stock.');
    }
    return items.create(quick, {
      quickStockFactor: factor,
      ...(b.fromSale === true ? { reviewedTax: b.taxRate } : {}),
    });
  }
  if (!['receive', 'loss', 'damage'].includes(b.mode)) fail('Choose Add Stock or Reduce Stock.');
  const meta = {};
  if (req.handsetDevice) meta.device = String(req.handsetDevice).slice(0, 128);
  if (b.supplierId) {
    if (!allowed(req.user, 'supplier', 'read') || !/^[a-f0-9]{24}$/i.test(b.supplierId))
      fail('Check supplier access.', 403);
    const supplier = await req.db.collection('suppliers').findOne({
      ...withBranchScope({ license: c.license }, c.branchId),
      _id: new ObjectId(b.supplierId),
      is_deleted: { $ne: true },
      del_status: { $nin: [1, '1', true] },
    });
    if (!supplier) fail('Choose an available supplier.');
    meta.supplierId = String(supplier._id);
  }
  if (b.selling !== undefined) {
    if (!prices) fail('Manager permission required.', 403);
    if (
      !Number.isSafeInteger(b.selling) ||
      b.selling < 0 ||
      b.selling > 99999999999 ||
      !Number.isFinite(b.previous)
    )
      fail('Check selling price.');
    meta.selling = b.selling / factor;
    if (meta.selling === b.previous) fail('Enter a different selling price.');
    if (b.priceOnly === true) {
      if (b.quantity !== 0 || b.mode !== 'receive') fail('Save a price separately from stock.');
      meta.priceOnly = true;
    }
    meta.previous = b.previous;
  }
  if (b.priceOnly && !meta.priceOnly) fail('Enter a changed selling price.');
  const request = {
    ...quick,
    body: {
      id: b.id,
      scope,
      mode: b.mode,
      reason: b.reason,
      lines: [{ itemId: b.itemId, quantity: b.quantity }],
    },
  };
  const operation = await inventory.prepare(request, { quickStock: meta });
  return inventory.confirm({ ...request, params: { id: operation.operationId } });
}

module.exports = { lookup, save, canCreateAtTill };
