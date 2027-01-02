'use strict';

const { createHash } = require('node:crypto');
const barcodes = require('../utils/item-barcodes');
const { activeCatalog } = require('./ask-posnic-catalog');
const demoData = require('./demo-data');

// Stable internal Code 128 labels, never represented as manufacturer GTINs.
function internalCode(id) {
  return 'P' + createHash('sha256').update(String(id)).digest('hex').slice(0, 12).toUpperCase();
}

async function prepare(db, context, scope, options = {}) {
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license }, options);
  if (!branch || branch.catalogue_apply_all_branches === true)
    return { error: 'Check catalogue sharing in Items before assigning outlet barcodes.' };
  const demo = await demoData.filter(context);
  const items = db.collection('items');
  const query = { ...scope, ...activeCatalog(), ...demo, barcode_id: { $in: [null, /^\s*$/] } };
  const cursor = items
    .find(query, {
      ...options,
      projection: {
        name: 1,
        itemid: 1,
        barcode_id: 1,
        barcodes: 1,
        branch_access: 1,
        variant_value: 1,
      },
    })
    .sort({ _id: 1 });
  const changes = [];
  let shared = 0;
  for await (const row of cursor) {
    if (barcodes.codes(row).length) continue;
    if (row.barcodes != null && !Array.isArray(row.barcodes))
      return { error: 'Review invalid alternate codes in Items before continuing.' };
    if (row.branch_access?.some((entry) => String(entry.branch_id) !== String(scope.branch_id))) {
      shared++;
      continue;
    }
    changes.push({
      id: row._id,
      name: barcodes.label(row),
      sku: row.itemid ?? null,
      code: internalCode(row._id),
      match: {
        barcode_id: row.barcode_id ?? null,
        barcodes: row.barcodes ?? null,
        branch_access: row.branch_access ?? null,
        name: row.name ?? null,
        itemid: row.itemid ?? null,
        variant_value: row.variant_value ?? null,
        ...demo,
      },
    });
    if (changes.length > 500)
      return {
        error: 'More than 500 products need barcodes. Review the catalogue in Items first.',
      };
  }
  const codes = changes.map((change) => change.code);
  if (
    codes.length &&
    (new Set(codes).size !== codes.length ||
      (await items.findOne(
        {
          license: scope.license,
          del_status: { $nin: [1, '1', true] },
          $and: [barcodes.branchScope(scope.branch_id)],
          $or: ['itemid', 'barcode_id', 'barcodes'].map((key) => ({ [key]: { $in: codes } })),
        },
        { ...options, collation: { locale: 'en', strength: 2 }, projection: { _id: 1 } }
      )))
  )
    return {
      error: 'A proposed barcode already belongs to a product. Check identifiers in Items.',
    };
  return { branch: branch.branch_name, changes, shared };
}

// Called inside the same per-shop write lock used by ordinary item saves and imports.
async function assign(db, scope, changes, options) {
  const items = db.collection('items');
  const result = await items.bulkWrite(
    changes.map(({ id, match, code }) => ({
      updateOne: {
        filter: { _id: id, ...scope, ...activeCatalog(), ...match },
        update: { $set: { barcode_id: code, updated_date: new Date() } },
      },
    })),
    options
  );
  return { saved: result.modifiedCount, ...(await verify(db, scope, changes, options)) };
}

async function verify(db, scope, changes, options) {
  const items = db.collection('items');
  const actual = await items
    .find(
      { ...scope, _id: { $in: changes.map((c) => c.id) } },
      { ...options, projection: { barcode_id: 1 } }
    )
    .toArray();
  const byId = new Map(actual.map((row) => [String(row._id), row.barcode_id]));
  const verified = changes.filter((c) => byId.get(String(c.id)) === c.code);
  const skipped = changes
    .filter((c) => byId.get(String(c.id)) !== c.code)
    .map((c) => c.sku || c.name);
  return { verified: verified.map((c) => ({ id: String(c.id), code: c.code })), skipped };
}
module.exports = { prepare, verify, assign, internalCode };
