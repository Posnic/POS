'use strict';
const { ObjectId } = require('mongodb');
const bcrypt = require('bcryptjs');
const { fail } = require('../utils/branch-access');
const { allowed } = require('../utils/mobile-pos-access');
const { signApproval } = require('../utils/approval-token.util');

function required(user, action) {
  return (
    Array.isArray(user.access?.pos_manager_approval) &&
    user.access.pos_manager_approval.includes(action)
  );
}
function canRequestPrice(user) {
  const actions = ['price_override', 'discount_apply'];
  return (
    allowed(user, 'sales') &&
    actions.every((a) => allowed(user, 'pos', a) || required(user, a)) &&
    (actions.some((a) => required(user, a)) || Number(user.access?.pos?.discount_max_percent) > 0)
  );
}
function managerScope(c) {
  return {
    license: c.license,
    activate: true,
    _id: { $ne: c.userId },
    manager_pin: { $type: 'string' },
    usertype: { $in: ['owner', 'admin', 'super_admin', 'manager', 'store_manager'] },
    $or: [
      { branch_id: { $in: [c.branchId, String(c.branchId)] } },
      { 'branch_access.branch_id': { $in: [c.branchId, String(c.branchId)] } },
    ],
  };
}
async function authorize(req, c, action, entity, details) {
  const { AuditService, AUDIT_EVENTS } = require('./audit.service');
  const pin = req.body?.managerPin;
  if (typeof pin !== 'string' || !/^\d{4,8}$/.test(pin)) fail('Manager PIN required.', 403);
  const rows = await req.db
    .collection('users')
    .find(managerScope(c), { projection: { username: 1, manager_pin: 1, access: 1, usertype: 1 } })
    .toArray();
  for (const row of rows) {
    if (
      required(row, action) ||
      (action === 'price_override' && required(row, 'discount_apply')) ||
      !(await bcrypt.compare(pin, row.manager_pin))
    )
      continue;
    const result = await new AuditService(undefined, req.db).record(AUDIT_EVENTS.MANAGER_APPROVAL, {
      actor_user_id: c.userId,
      actor_name: req.user.username,
      approved_by_user_id: row._id,
      approved_by_name: row.username,
      entity: 'sale',
      entity_id: entity,
      device_id: req.handsetDevice,
      reason: 'Approved mobile ' + action,
      details: { action, ...details },
    });
    if (!result.status) fail('Could not record approval.', 503);
    return {
      manager: row._id,
      token: signApproval({
        entity_id: entity,
        action,
        approved_by_user_id: String(row._id),
        cashier_user_id: String(c.userId),
      }),
    };
  }
  fail('Manager approval denied.', 403);
}
function priceDetails(cartId, line) {
  return {
    cartId,
    lineId: line.id,
    itemId: line.itemId,
    snapshot: line.snapshotVersion,
    quantity: line.quantity,
    original: line.adjustment.original,
    price: line.price,
    reason: line.adjustment.reason,
  };
}
async function approvePrice(req) {
  const mobile = require('./mobile-pos');
  const c = await mobile.context(req);
  const { cartId, line } = req.body || {};
  if (!req.handsetDevice || !canRequestPrice(req.user)) fail('Price approval unavailable.', 403);
  if (
    !line?.adjustment ||
    ![cartId, line.id, line.itemId].every(
      (v) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(v)
    ) ||
    typeof line.snapshotVersion !== 'string' ||
    !Number.isSafeInteger(line.quantity) ||
    line.quantity <= 0 ||
    !Number.isSafeInteger(line.price) ||
    line.price <= 0 ||
    typeof line.adjustment.reason !== 'string' ||
    !line.adjustment.reason.trim() ||
    line.adjustment.reason.length > 120
  )
    fail('Review price and reason.', 400);
  const scope = {
    license: c.license,
    branchId: c.branchId,
    userId: c.userId,
    device: req.handsetDevice,
  };
  const grant = await req.db
    .collection('mobile_grants')
    .findOne({ ...scope, _id: line.snapshotVersion, until: { $gt: new Date() } });
  if (!grant?.shop?.permissions?.managerPrice)
    fail('Refresh the catalogue before requesting approval.', 403);
  const hydrated = await require('./mobile-catalogue').hydrate(req.db, grant, [line.itemId]);
  const item = hydrated.items.find((i) => i.id === line.itemId);
  if (
    !item?.active ||
    item.price !== line.adjustment.original ||
    item.catalogueDiscount ||
    item.requiresConfiguration ||
    item.quantityScale === 1000
  )
    fail('Review the catalogue price.', 409);
  const details = priceDetails(cartId, line);
  const { manager } = await authorize(req, c, 'price_override', cartId, details);
  const expires = new Date(Date.now() + 300000);
  const collection = req.db.collection('mobile_price_approvals');
  await collection.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
  const record = await collection.insertOne({ ...scope, ...details, manager, expires });
  return { approval: String(record.insertedId), expires: expires.toISOString() };
}

async function checkPrices(req, c, sale) {
  const approved = new Set();
  for (const line of sale.cart.lines) {
    if (!line?.adjustment?.approval) continue;
    const approval = line.adjustment.approval;
    if (
      typeof approval !== 'string' ||
      !/^[a-f0-9]{24}$/.test(approval) ||
      approved.has(approval) ||
      !canRequestPrice(req.user)
    )
      fail('Price approval invalid.', 403);
    const row = await req.db.collection('mobile_price_approvals').findOne({
      _id: new ObjectId(approval),
      license: c.license,
      branchId: c.branchId,
      userId: c.userId,
      device: req.handsetDevice,
      expires: { $gt: new Date() },
    });
    if (
      !row ||
      !Object.entries(priceDetails(sale.id, line)).every(([k, v]) => row[k] === v) ||
      !(await req.db
        .collection('users')
        .findOne({ $and: [managerScope(c), { _id: row.manager }] }, { projection: { _id: 1 } }))
    )
      fail('Price approval expired or changed.', 403);
    approved.add(approval);
  }
  return approved;
}
module.exports = { required, canRequestPrice, authorize, approvePrice, checkPrices };
