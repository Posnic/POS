'use strict';
const { ObjectId } = require('mongodb');

// Each document kind, shop, outlet and cashier has its own retry namespace.
function requestId(wall, userId, key, invoice = false) {
  if (!wall?.license || !userId || typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key))
    return null;
  const fingerprint = require('../utils/order-request-fingerprint');
  return new ObjectId(
    fingerprint({
      type: invoice ? 'classic-invoice' : 'classic-quotation',
      shop: String(wall.license),
      branch: String(wall.branch_id),
      cashier: String(userId),
      key,
    }).slice(0, 24)
  );
}

module.exports = { requestId };
