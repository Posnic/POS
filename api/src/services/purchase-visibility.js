'use strict';

const { ObjectId } = require('mongodb');

// Older sample purchases only have a receipt prefix. Keep reads, writes
// and saved results on the same outlet and sample visibility rules.
async function purchaseScope({ licenseId, branchId }) {
  const license = new ObjectId(String(licenseId));
  const branch = new ObjectId(String(branchId));
  return {
    license,
    branch_id: branch,
    is_deleted: { $ne: true },
    deleted: { $ne: true },
    ...(await require('./demo-data').filterFor('receivings', {
      licenseId: license,
      branchId: branch,
    })),
  };
}

async function paymentScope(context) {
  return {
    ...(await purchaseScope(context)),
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
    ...(await require('./demo-data').filterFor('items', { licenseId: license, branchId: branch })),
    $or: [
      { 'branch_access.branch_id': { $in: outlets } },
      { 'branch_access.0': { $exists: false }, branch_id: { $in: outlets } },
    ],
  };
}

async function reviewScopes(context) {
  const wall = {
    license: context.licenseId,
    branch_id: context.branchId,
    is_deleted: { $ne: true },
    deleted: { $ne: true },
    training: { $ne: true },
    is_training: { $ne: true },
  };
  const receipts = {
    ...wall,
    ...(await purchaseScope(context)),
    receiving_status: { $ne: 'Cancelled' },
  };
  // Missing links cannot establish a shortage or a delivery date. Project
  // only an availability flag, never the hidden receipt's identity or value.
  const incomplete = receipts.demo_pack
    ? [
        {
          $lookup: {
            from: 'receivings',
            localField: '_id',
            foreignField: 'source_po_id',
            as: 'unavailable',
            pipeline: [
              {
                $match: {
                  ...wall,
                  receiving_status: receipts.receiving_status,
                  ...require('./demo-data').seededClause('receivings'),
                },
              },
              { $limit: 1 },
              { $project: { _id: 0, missing: { $literal: true } } },
            ],
          },
        },
      ]
    : [];
  return {
    wall,
    receipts,
    incomplete,
    orders: {
      ...wall,
      ...(await require('./demo-data').filterFor('purchase_orders', context)),
      status: { $in: ['ordered', 'partial', 'closed'] },
    },
  };
}

function reviewSources(records) {
  const orders = records.filter((doc) => !doc.native).map((doc) => String(doc._id));
  const receipts = records.flatMap((doc) => doc.links.map((link) => String(link._id)));
  return orders.length + receipts.length <= 2000 ? { orders, receipts } : null;
}

module.exports = { purchaseScope, paymentScope, purchaseProductScope, reviewScopes, reviewSources };
