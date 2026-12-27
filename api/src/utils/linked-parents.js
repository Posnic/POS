'use strict';

const { parentOf } = require('./linked-catalogue');
const { createHash } = require('node:crypto');
const clean = (v) =>
  String(v ?? '')
    .trim()
    .normalize('NFC');
const key = (v) => clean(v).toLowerCase();
function check(ok, message) {
  if (!ok) throw Error(message);
}
function identifier(v, label) {
  check(v == null || ['string', 'number'].includes(typeof v), 'Invalid ' + label);
  const s = clean(v);
  check(
    s.length <= 200 && !/[<>]/.test(s) && !Array.from(s).some((c) => c.charCodeAt(0) < 32),
    'Invalid ' + label
  );
  return s;
}
const combo = (attrs) =>
  JSON.stringify(
    (attrs || []).map((a) => [key(a.axis), key(a.value)]).sort(([a], [b]) => a.localeCompare(b))
  );
const signature = (name, category) => JSON.stringify([key(name), key(category)]);
function add(map, k, value) {
  if (k) map.set(k, map.has(k) ? null : value);
}

// A parent is non-sellable metadata. Exactly one member owns the record.
// Never use the owning member's prices, stock or barcode as parent defaults.
function resolver(rows, items, index, seed, attributesOf, retired = []) {
  const { skus, barcodes, families } = index;
  const parents = new Map(),
    owners = new Map(),
    names = new Map(),
    parentCodes = new Map();
  const reserved = new Set(),
    childCodes = new Set(),
    requestedParents = new Set(),
    requestedCodes = new Map();
  const blankNames = new Set(),
    explicitNames = new Set(),
    newGroups = new Map(),
    parentUpdates = new Set();
  const batches = new Map(),
    signatures = new Map();
  function batchSignature(source) {
    if (!signatures.has(source))
      signatures.set(
        source,
        createHash('sha256')
          .update(JSON.stringify((batches.get(source) || []).sort()))
          .digest('hex')
      );
    return signatures.get(source);
  }
  const dbCodes = new Set(Array.from(barcodes.keys(), key));
  const occupied = new Map();
  const unavailable = new Set(),
    deletedOptions = new Map(),
    blockedProducts = new Set();
  for (const item of retired) {
    const gid = String(item.variant_group_id || '');
    const parent = item.variant_catalog_parent;
    if (gid) {
      if (!deletedOptions.has(gid)) deletedOptions.set(gid, new Set());
      deletedOptions.get(gid).add(key(item.variant_value));
      blockedProducts.add(key(item.variant_parent_name));
    }
    const values = [item.itemid, item.barcode_id];
    if (parent && !item.recovered) values.push(parent.sku, parent.barcode);
    for (const value of values) if (key(value)) unavailable.add(key(value));
  }
  for (const code of unavailable) reserved.add(code);
  for (const it of items) {
    if (it.unresolvedParent) blockedProducts.add(key(it.variant_parent_name));
    const gid = String(it.variant_group_id || '');
    const sig = signature(it.variant_parent_name || it.name, it.category_name);
    if (!occupied.has(sig)) occupied.set(sig, new Set());
    occupied.get(sig).add(gid || String(it._id));
    const p = parentOf(it);
    if (!p) continue;
    add(parents, key(p.sku), it);
    add(owners, gid, it);
    add(parentCodes, key(p.barcode), it);
    if (p.generated) add(names, p.source, it);
  }
  for (const r of rows) {
    if (!r) continue;
    for (const v of [r.sku, r.item_sku, r.barcode, r.item_barcode])
      if (key(v)) reserved.add(key(v));
    if (key(r.sku)) childCodes.add(key(r.sku));
    if (key(r.barcode)) childCodes.add(key(r.barcode));
    if (key(r.item_sku)) requestedParents.add(key(r.item_sku));
    if (key(r.action) === 'create' && (Object.hasOwn(r, 'item_sku') || r.subitems)) {
      const source = signature(r.product, r.category);
      (key(r.item_sku) ? explicitNames : blankNames).add(source);
      if (!key(r.item_sku)) {
        if (!batches.has(source)) batches.set(source, []);
        batches.get(source).push(JSON.stringify([key(r.sku), r.attributes]));
      }
    }
  }
  for (const map of [skus, parents, barcodes, parentCodes])
    for (const k of map.keys()) reserved.add(key(k));
  function issue(type, row) {
    for (let i = 0; i < 100; i++) {
      const code =
        type +
        '-' +
        createHash('sha256')
          .update(JSON.stringify([seed, row, i, type]))
          .digest('hex')
          .slice(0, 20);
      if (!reserved.has(key(code))) {
        reserved.add(key(code));
        return code;
      }
    }
    throw Error('Could not allocate a unique SKU. Preview again.');
  }
  const combos = new Map();
  function combinations(gid) {
    if (combos.has(gid)) return combos.get(gid);
    const members = families.get(gid) || [];
    const m = new Map();
    for (const it of members) add(m, combo(attributesOf(it)), it);
    combos.set(gid, m);
    return m;
  }
  function resolve(r, row) {
    const action = key(r.action);
    const explicit = identifier(r.item_sku, 'Item_SKU');
    const child = identifier(r.sku, 'SubItem_SKU');
    const code = identifier(r.item_barcode, 'Item_Barcode');
    const parentName = identifier(r.parent_name, 'parent name');
    for (const value of [explicit, child, code, r.barcode])
      check(!unavailable.has(key(value)), 'Identifier reserved by a deleted item or parent');
    for (const v of [key(child), key(r.barcode)])
      if (v)
        check(
          !parents.has(v) && !requestedParents.has(v) && !parentCodes.has(v),
          'Child identifier conflicts with a parent'
        );
    const legacy =
      !explicit &&
      !code &&
      !parentName &&
      (!Object.hasOwn(r, 'item_sku') || (!r.subitems && !!clean(r.group_sku)));
    if (explicit && action === 'update')
      check(Object.hasOwn(r, 'sku'), 'Include SubItem_SKU, blank for parent-only updates');
    if (legacy) {
      const member = skus.get(key(r.group_sku));
      if (action === 'create')
        check(
          !blockedProducts.has(key(r.product)),
          'Review the deleted variant before creating this product'
        );
      const p = member && owners.has(String(member.variant_group_id));
      check(!p || action === 'append', 'Include Item_SKU for a parent-linked update');
      return { input: r };
    }
    check(['create', 'append', 'update'].includes(action), 'Choose create, append or update');
    check(explicit || action === 'create', 'Enter Item_SKU to identify the saved parent');
    const source = signature(r.product, r.category);
    if (action === 'create')
      check(
        !blankNames.has(source) || !explicitNames.has(source),
        'Do not mix blank and explicit parent SKUs for one product'
      );
    const owner = explicit ? parents.get(key(explicit)) : names.get(source);
    if (!owner && action === 'create')
      check(
        !blockedProducts.has(key(r.product)),
        'Review the deleted variant before creating this product'
      );
    check(!owner?.unresolvedParent, 'Resolve the missing or conflicting parent identity');
    check(owner !== null, 'Ambiguous parent SKU or product');
    const gid = String(owner?.variant_group_id || '');
    if (owner)
      check(
        gid &&
          parents.get(key(parentOf(owner).sku)) === owner &&
          owners.get(gid) === owner &&
          skus.get(key(owner.itemid)) === owner,
        'Resolve ambiguous saved group'
      );
    const saved = owner && parentOf(owner);
    if (owner?.recoveredParent) {
      check(
        action !== 'create',
        'First member deleted. Export surviving options and use update or append.'
      );
      check(
        child,
        'Parent details are read-only after first-member deletion. Supply a surviving SubItem_SKU.'
      );
    }
    if (!explicit) {
      check(clean(r.product), 'Enter a product for the generated parent');
      check(
        (owner && occupied.get(source)?.size === 1) || !occupied.has(source),
        'Product already exists. Supply its Item_SKU.'
      );
    }
    if (action !== 'create') check(owner, 'Parent Item_SKU not found');
    const groupKey = explicit ? 'id:' + key(explicit) : 'auto:' + source;
    let entry = newGroups.get(groupKey);
    if (!entry) {
      const sku = saved?.sku || explicit || issue('P', row);
      entry = {
        parent: saved || {
          sku,
          name: parentName || clean(r.product),
          barcode: code,
          generated: !explicit,
          source,
          batch: batchSignature(source),
        },
        anchor: owner?.itemid,
        code,
      };
      newGroups.set(groupKey, entry);
    }
    const parent = entry.parent;
    const pk = key(parent.sku);
    check(
      !skus.has(pk) && !dbCodes.has(pk) && !childCodes.has(pk) && !parentCodes.has(pk),
      'Item_SKU conflicts with another identifier'
    );
    if (code) {
      const k = key(code);
      check(
        k !== pk &&
          !requestedParents.has(k) &&
          !childCodes.has(k) &&
          !skus.has(k) &&
          !dbCodes.has(k) &&
          !parents.has(k) &&
          (!parentCodes.has(k) || parentCodes.get(k) === owner) &&
          (!requestedCodes.has(k) || requestedCodes.get(k) === pk),
        'Parent barcode already in use'
      );
      requestedCodes.set(k, pk);
    }
    if (action === 'update' && !child) {
      check(!parentUpdates.has(pk), 'Duplicate parent update');
      parentUpdates.add(pk);
      check(
        !r.attributes?.length &&
          ![
            'item_id',
            'version',
            'barcode',
            'selling_price',
            'company_price',
            'mrp_price',
            'current_stock',
            'stock',
            'unit',
            'sale_mode',
            'category',
            'group_sku',
          ].some((k) => clean(r[k])),
        'Parent only: clear child fields or supply SubItem_SKU'
      );
      const name = parentName || identifier(r.product, 'parent name');
      check(
        !parentName || !clean(r.product) || name === clean(r.product),
        'Conflicting parent names'
      );
      check(name || code, 'Enter a parent name or barcode');
      return {
        parentOp: {
          row,
          existing: owner,
          sku: parent.sku,
          product: parent.name,
          value: 'Parent',
          anchor: key(owner.itemid),
          parentOnly: true,
          patch: {
            ...(name && name !== parent.name ? { parent_name: name } : {}),
            ...(code && code !== parent.barcode ? { item_barcode: code } : {}),
          },
        },
      };
    }
    check(!code || code === parent.barcode, 'Parent barcode differs. Use a parent-only update');
    check(
      !parentName || parentName === parent.name,
      'Parent name differs. Use a parent-only update'
    );
    if (!owner) check(entry.code === code, 'Use one barcode for this parent');
    const existing = child ? skus.get(key(child)) : null;
    if (action === 'update')
      check(
        existing && String(existing.variant_group_id) === gid,
        'SubItem_SKU does not belong to Item_SKU'
      );
    if (action === 'append') check(child, 'Supply a child SKU to append');
    let sku = child;
    if (!sku) {
      const match = owner ? combinations(gid).get(combo(r.attributes)) : undefined;
      check(
        match === undefined || match?.variant_generated_sku,
        'Existing combination needs its exact child SKU'
      );
      sku = match?.itemid || issue('V', row);
    }
    if (action === 'create' && owner && !skus.has(key(sku)) && !explicit) {
      check(
        parent.batch === batchSignature(source),
        'Use the exported Item_SKU to add options to this product'
      );
    }
    if (!entry.anchor) entry.anchor = sku;
    check(
      !clean(r.group_sku) || key(r.group_sku) === key(entry.anchor),
      'Group SKU disagrees with Item_SKU'
    );
    const input = {
      ...r,
      sku,
      group_sku: entry.anchor,
      subitems: action !== 'update' && r.subitems,
    };
    if (action === 'update' && !r.attributes?.length) input.attributes = attributesOf(existing);
    return { input, parent, owner, generated: !child };
  }
  return { resolve, deletedOptions };
}
module.exports = resolver;
