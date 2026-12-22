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

module.exports = { purchaseScope, paymentScope };
