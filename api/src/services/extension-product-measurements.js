'use strict';
const { createHash } = require('node:crypto');
const { ObjectId } = require('mongodb');
const access = require('../utils/branch-access');
const parcels = require('../utils/parcel-details');
const fields = ['name', 'parcel_details', 'updated_date'];
const revision = (item) =>
  createHash('sha256')
    .update(JSON.stringify([String(item._id), ...fields.map((key) => item[key] ?? null)]))
    .digest('hex');
const result = (item) => ({
  revision: revision(item),
  metadata: { name: item.name, parcel_details: item.parcel_details ?? null },
});
async function request(req) {
  const input = req.body || {},
    write = input.action === 'save',
    scope = req.extension.scope;
  if (
    req.isApiKey ||
    !['read', 'save'].includes(input.action) ||
    Object.keys(input).some(
      (key) => !['action', 'id', 'revision', 'measurements', 'expectedName'].includes(key)
    ) ||
    !/^[a-f0-9]{24}$/.test(input.id || '')
  )
    access.fail('Invalid product measurement request.', 422);
  if (
    !req.extension.descriptor.commands?.['product.measurements']?.includes('write') ||
    !req.extension.actor.permissions.includes(write ? 'write' : 'read') ||
    !access.allowed(req.user, 'items', write ? 'write' : 'read')
  )
    access.fail('Product measurement permission required.', 403);
  const filter = {
    _id: new ObjectId(input.id),
    license: new ObjectId(String(scope.license)),
    $or: [
      { branch_id: new ObjectId(String(scope.branchId)) },
      { 'branch_access.branch_id': new ObjectId(String(scope.branchId)) },
    ],
  };
  const collection = req.db.collection('items');
  const before = await collection.findOne(filter, {
    projection: { name: 1, parcel_details: 1, updated_date: 1 },
  });
  if (!before) access.fail('Product is not available in this shop.', 404);
  if (!write) return result(before);
  if (input.expectedName !== before.name || input.revision !== revision(before))
    access.fail('Product changed. Reload before saving.', 409);
  let measurements;
  try {
    measurements = parcels.product(input.measurements);
  } catch (error) {
    access.fail(error.message, 422);
  }
  for (const key of fields)
    filter[key] = Object.hasOwn(before, key) ? { $eq: before[key] } : { $exists: false };
  const priorDate = new Date(before.updated_date || 0).getTime();
  const updated_date = new Date(
    Math.max(Date.now(), Number.isFinite(priorDate) ? priorDate + 1 : 0)
  );
  await req.db
    .collection('audit_log')
    .insertOne({
      at: new Date(),
      event: 'item.measurements.update-attempt',
      license: filter.license,
      branch_id: new ObjectId(String(scope.branchId)),
      actor_user_id: req.user._id,
      entity: 'items',
      entity_id: input.id,
      details: {
        extensionId: req.extension.descriptor.id,
        before: result(before),
        parcel_details: measurements,
      },
    });
  const changed = await collection.updateOne(filter, {
    $set: { parcel_details: measurements, updated_date },
  });
  if (changed.matchedCount !== 1) access.fail('Product changed. Reload before saving.', 409);
  // Existing item sync carries parcel_details with the updated_date checkpoint.
  // This metadata edit must not enqueue a stock movement or a payment event.
  require('../sync/nudge').nudgeSyncAgent();
  return result({ ...before, parcel_details: measurements, updated_date });
}
module.exports = { request, revision };
