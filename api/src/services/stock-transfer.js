'use strict';
const { ObjectId } = require('mongodb');
const { moduleAccessAllowed } = require('../utils/access-resolver');

function fail(message, statusCode = 409) {
  throw Object.assign(new Error(message), { statusCode });
}

async function scope(db, ctx, options) {
  const active = {
    license: ctx.license,
    isActive: { $ne: false },
    del_status: { $nin: [1, '1', true] },
    status: { $nin: ['inactive', 'suspended', 'pending', 'deleted'] },
  };
  const user = await db.collection('users').findOne({ ...active, _id: ctx.userId }, options);
  if (
    !user ||
    !['read', 'write'].every((v) => moduleAccessAllowed(user, 'item', v)) ||
    user.access?.item?.write === false
  )
    fail('Inventory access has changed.', 403);
  const ids = (user.branch_access || []).map((b) => new ObjectId(String(b.branch_id)));
  const branches = await db
    .collection('branches')
    .find({ ...active, _id: { $in: ids } }, options)
    .toArray();
  if (!branches.some((b) => b._id.equals(ctx.branch))) fail('Current branch unavailable.', 403);
  return branches;
}

module.exports = { scope };
