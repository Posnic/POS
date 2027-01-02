'use strict';

const { activeCatalog } = require('./ask-posnic-catalog');
const { label } = require('../utils/item-barcodes');
const demoData = require('./demo-data');

function words(name) {
  return (
    String(name || '')
      .normalize('NFKC')
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) || []
  ).map((word) =>
    /^[a-z]{3,}s$/.test(word) && !/(?:ss|us|is)$/.test(word) ? word.slice(0, -1) : word
  );
}

// Require an exact category phrase or a repeated pair of words unique to one category.
// Neither product names nor model answers can supply a category ID.
function pairs(name) {
  const tokens = words(name).filter(
    (w) =>
      /^\p{L}[\p{L}\p{M}]+$/u.test(w) &&
      !/^(?:pack|large|small|medium|new|box|gram|kg|ml|litre|piece|unit|size|the|of|and|with)$/.test(
        w
      )
  );
  return new Set(tokens.slice(1).map((w, i) => tokens[i] + ' ' + w));
}

async function prepare(db, context, scope, options = {}) {
  const branch = await db
    .collection('branches')
    .findOne({ _id: scope.branch_id, license: scope.license }, options);
  if (!branch || branch.catalogue_apply_all_branches === true)
    return { error: 'Check catalogue sharing in Items before assigning categories.' };
  const demo = await demoData.filter(context);
  const filter = { ...scope, ...activeCatalog(), ...demo };
  const categories = await db
    .collection('categories')
    .find(filter, {
      ...options,
      projection: { name: 1, discount_amount: 1, discount_percentage: 1 },
    })
    .sort({ _id: 1 })
    .toArray();
  const names = new Map();
  const byId = new Map();
  for (const cat of categories) {
    const key = words(cat.name).join(' ');
    if (!key) continue;
    names.set(key, names.has(key) ? null : cat);
    byId.set(String(cat._id), cat);
  }
  const peers = new Map(),
    pending = [];
  const rows = db
    .collection('items')
    .find(filter, {
      ...options,
      projection: {
        itemid: 1,
        name: 1,
        variant_value: 1,
        branch_access: 1,
        category_name: 1,
        category_id: 1,
      },
    })
    .sort({ _id: 1 });
  for await (const item of rows) {
    if (!item.category_id) {
      if (pending.length >= 500)
        return {
          error: 'More than 500 products have no category. Review the catalogue in Items first.',
        };
      pending.push(item);
      continue;
    }
    const cat = byId.get(String(item.category_id));
    if (!cat || item.branch_access?.some((b) => String(b.branch_id) !== String(scope.branch_id)))
      continue;
    for (const pair of pairs(item.name)) {
      if (!peers.has(pair)) peers.set(pair, new Map());
      const matches = peers.get(pair);
      matches.set(cat, (matches.get(cat) || 0) + 1);
    }
  }
  const changes = [],
    manual = [];
  for (const item of pending) {
    const product = { id: item._id, name: label(item), sku: item.itemid ?? null };
    const skip = (reason) => manual.push({ ...product, reason });
    if (item.branch_access?.some((b) => String(b.branch_id) !== String(scope.branch_id))) {
      skip('Shared product');
      continue;
    }
    const candidates = new Map();
    const text = ' ' + words(item.name).join(' ') + ' ';
    const previous = words(item.category_name).join(' ');
    if (previous) {
      if (!names.has(previous)) {
        skip('Check existing category name');
        continue;
      }
      candidates.set(names.get(previous), 'Existing category name');
    } else {
      for (const [phrase, cat] of names)
        if (text.includes(' ' + phrase + ' ')) candidates.set(cat, 'Category name in product');
      for (const pair of pairs(item.name)) {
        const examples = peers.get(pair);
        if (!examples) continue;
        for (const [cat, n] of examples)
          if (n >= 2 && !candidates.has(cat)) {
            candidates.set(examples.size === 1 ? cat : null, n + ' products match “' + pair + '”');
          }
      }
    }
    if (!candidates.size) {
      skip('No reliable match');
      continue;
    }
    if (
      candidates.size !== 1 ||
      candidates.has(null) ||
      names.get(words(candidates.keys().next().value.name).join(' ')) === null
    ) {
      skip('Multiple matches');
      continue;
    }
    const [[cat, reason]] = candidates;
    if (Number(cat.discount_amount ?? 0) !== 0 || Number(cat.discount_percentage ?? 0) !== 0) {
      skip('Check category discount');
      continue;
    }
    changes.push({
      ...product,
      reason,
      category: cat.name,
      categoryId: cat._id,
      match: {
        name: item.name ?? null,
        itemid: item.itemid ?? null,
        variant_value: item.variant_value ?? null,
        category_name: item.category_name ?? null,
        category_id: item.category_id ?? null,
        branch_access: item.branch_access ?? null,
        ...demo,
      },
    });
  }
  return { branch: branch.branch_name, changes, manual };
}

async function assign(db, scope, changes, options) {
  const items = db.collection('items');
  const result = await items.bulkWrite(
    changes.map((c) => ({
      updateOne: {
        filter: { _id: c.id, ...scope, ...activeCatalog(), ...c.match },
        update: {
          $set: { category_id: c.categoryId, category_name: c.category, updated_date: new Date() },
        },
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
      { ...options, projection: { category_name: 1, category_id: 1 } }
    )
    .toArray();
  const byId = new Map(actual.map((r) => [String(r._id), r]));
  const verified = [],
    skipped = [];
  for (const c of changes) {
    const item = byId.get(String(c.id));
    if (item?.category_name === c.category && String(item.category_id) === String(c.categoryId))
      verified.push({ id: String(c.id), categoryId: String(c.categoryId) });
    else skipped.push(c.sku || c.name);
  }
  return { verified, skipped };
}
module.exports = { prepare, verify, assign };
