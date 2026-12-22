'use strict';

const { ObjectId } = require('mongodb');

// Older sample purchases only have a receipt prefix. Keep reads, writes
// and saved results on the same outlet and sample visibility rules.
async function purchaseScope({ licenseId, branchId }) {
  const license = new ObjectId(String(licenseId));
  const branch = new ObjectId(String(branchId));
  return {
    license, branch_id: branch, is_deleted: { $ne: true }, deleted: { $ne: true },
    ...await require('./demo-data').filterFor('receivings', { licenseId: license, branchId: branch }),
  };
}

async function paymentScope(context) {
  return {
    ...await purchaseScope(context),
    training: { $ne: true },
    is_training: { $ne: true },
    receiving_status: { $not: /^\s*(?:cancelled|canceled|fullreturn|draft|void|voided)\s*$/i },
    status: { $not: /^\s*(?:cancelled|canceled|draft|void|voided)\s*$/i },
  };
}

// An explicit outlet list takes precedence over the product's home branch.
// Apply the same selection to the review, the receipt and the stock update.
async function purchaseProductScope({ licenseId: license, branchId: branch }) {
  const outlets = [new ObjectId(String(branch)), String(branch)];
  return {
    license: new ObjectId(String(license)),
    ...await require('./demo-data').filterFor('items', {licenseId: license, branchId: branch}),
    $or: [
      { 'branch_access.branch_id': { $in: outlets } },
      { 'branch_access.0': { $exists: false }, branch_id: { $in: outlets } },
    ],
  };
}

module.exports = { purchaseScope, paymentScope, purchaseProductScope };
