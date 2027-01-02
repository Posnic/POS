'use strict';

// Fixed POS business operations for a server-stored review. Caller supplies the
// authenticated request; branch, licence and attribution come from that request.
const { ObjectId } = require('mongodb');
const Base = require('../models/base.model');
const { activeCatalog } = require('./ask-posnic-catalog');
const ItemService = require('./item.service');
const { allowed } = require('./ai-assist-operator');

function fail(message, statusCode = 400) {
  throw Object.assign(new Error(message), { statusCode });
}
function scope(req) {
  if (!allowed(req.user, 'item', 'write')) fail('Item write permission is required.', 403);
  const { licenseId, branchId } = req.tenantContext || {};
  if (!ObjectId.isValid(licenseId) || !ObjectId.isValid(branchId))
    fail('Choose an authenticated outlet.', 403);
  return { license: new ObjectId(licenseId), branch_id: new ObjectId(branchId) };
}

function discountEligible(req) {
  if (!allowed(req.user, 'item', 'read')) fail('Item read permission is required.', 403);
  return {
    ...scope(req),
    ...activeCatalog(),
    is_deleted: { $ne: true },
    discount_amount: { $in: [null, 0, '0'] },
    discount_percentage: { $in: [null, 0, '0'] },
  };
}
async function discount(req, ids, percent) {
  const eligible = discountEligible(req);
  if (
    !Array.isArray(ids) ||
    ids.length > 10000 ||
    !ids.every((id) => id instanceof ObjectId) ||
    !Number.isFinite(percent) ||
    percent <= 0 ||
    percent > 100
  )
    fail('Invalid reviewed discount.');
  const db = await Base.getDb();
  return db.collection('items').updateMany(
    {
      ...eligible,
      _id: { $in: ids },
    },
    {
      $set: {
        discount_percentage: percent,
        discount_amount: 0,
        updated_date: new Date(),
        updated_by: req.user.username,
        updated_by_id: req.user._id,
      },
    }
  );
}
async function appendPhoto(req, row) {
  const db = await Base.getDb();
  const match = { ...scope(req), ...activeCatalog(), _id: row.item, name: row.name };
  if (Object.hasOwn(row, 'itemSku')) match.itemid = row.itemSku;
  if (!(await db.collection('items').findOne(match, { projection: { _id: 1 } })))
    fail('The item changed or is no longer available. Review the photo again.');
  const result = await new ItemService().uploadItemImages([
    {
      name: 'photo.png',
      data: row.data,
      size: Buffer.byteLength(row.data, 'base64'),
      cover: 'no',
    },
  ]);
  if (!result.status) fail(result.message);
  const update = await db.collection('items').updateOne(match, {
    $push: { multi_image: result.data[0] },
    $set: {
      updated_date: new Date(),
      updated_by: req.user.username,
      updated_by_id: req.user._id,
    },
  });
  if (!update.matchedCount) fail('The item changed during upload. Check its gallery.');
}
module.exports = { discountEligible, discount, appendPhoto };
