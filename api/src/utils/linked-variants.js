'use strict';

const { createHash } = require('node:crypto');
const priceHold = require('./selling-price-hold');
const { codes } = require('./item-barcodes');

const prices = ['selling_price', 'company_price', 'mrp_price'];
const separator = ' / ';
const text = (value) =>
  String(value ?? '')
    .trim()
    .normalize('NFC');
const key = (value) => text(value).toLowerCase();
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const MAX_ROWS = 5000;

function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

function field(value, label, required = false) {
  requireValid(
    value == null || typeof value === 'string' || typeof value === 'number',
    'Invalid ' + label
  );
  const result = text(value);
  requireValid(!required || result, 'Enter ' + label);
  requireValid(
    result.length <= 200 &&
      !/[<>]/.test(result) &&
      !Array.from(result).some((c) => c.charCodeAt(0) < 32),
    'Invalid or long ' + label
  );
  return result;
}

function number(value, label, signed = false) {
  const raw = field(value, label, true);
  requireValid(
    /^-?\d{1,10}(\.\d{1,5})?$/.test(raw) && (signed || Number(raw) >= 0),
    'Check ' + label + ' (use a decimal point and up to five decimals)'
  );
  return Number(raw);
}

function attributesOf(item) {
  if (Array.isArray(item.variant_attributes) && item.variant_attributes.length) {
    return item.variant_attributes.map(({ axis, value }) => ({ axis, value }));
  }
  const axes = text(item.variant_axis).split(separator);
  const values = text(item.variant_value).split(separator);
  if (axes.length !== values.length) return [];
  return axes.map((axis, i) => ({ axis, value: values[i] }));
}

function attributes(input, schema) {
  requireValid(
    Array.isArray(input) && input.length && input.length <= 32,
    'Supply 1 to 32 attributes'
  );
  const pairs = new Map();
  for (const entry of input) {
    const axis = field(entry?.axis, 'an attribute name', true);
    const value = field(entry?.value, axis, true);
    requireValid(!pairs.has(key(axis)), 'Repeated attribute name');
    requireValid(
      !axis.includes(separator) && !value.includes(separator),
      'Use / without surrounding spaces in attributes'
    );
    pairs.set(key(axis), { axis, value });
  }
  const axes = schema || [...pairs.values()].map((p) => p.axis);
  requireValid(
    axes.length === pairs.size && axes.every((a) => pairs.has(key(a))),
    'Match the existing group attributes'
  );
  return axes.map((axis) => ({ axis, value: pairs.get(key(axis)).value }));
}

function snapshot(item) {
  return [
    String(item._id),
    item.name,
    item.itemid,
    item.barcode_id,
    item.barcodes,
    ...prices.map((k) => item[k]),
    item.selling_price_hold_until,
    item.available_quantity,
    item.track_inventory,
    String(item.variant_group_id || ''),
    item.variant_parent_name,
    item.variant_axis,
    item.variant_value,
    item.variant_attributes,
    item.branch_access,
    item.date,
    item.updated_date,
  ];
}

function exportRow(item, anchor) {
  return {
    action: 'update',
    group_sku: text(anchor.itemid),
    product: item.variant_parent_name,
    item_id: String(item._id),
    sku: text(item.itemid),
    barcode: text(item.barcode_id),
    ...Object.fromEntries(prices.map((k) => [k, item[k] ?? ''])),
    current_stock: item.available_quantity ?? 0,
    stock: '',
    attributes: attributesOf(item),
    version: digest(snapshot(item)),
  };
}

function indexItems(items) {
  const skus = new Map(),
    barcodes = new Map(),
    families = new Map();
  for (const item of items) {
    const sku = key(item.itemid);
    if (sku) skus.set(sku, skus.has(sku) ? null : item);
    for (const code of codes(item)) barcodes.set(code, barcodes.has(code) ? null : item);
    if (!item.variant_group_id) continue;
    const id = String(item.variant_group_id);
    if (!families.has(id)) families.set(id, []);
    families.get(id).push(item);
  }
  return { skus, barcodes, families };
}

// Read-only. All identifiers resolve within the caller's branch snapshot.
// A new group's anchor SKU is written first so a retry can always find it.
function plan(rows, items, scope) {
  requireValid(
    Array.isArray(rows) && rows.length && rows.length <= MAX_ROWS,
    'Supply 1 to 5000 rows'
  );
  const { skus, barcodes, families } = indexItems(items);
  const seen = new Map(),
    seenCodes = new Map(),
    groups = new Map(),
    byFamily = new Map();
  const errors = [],
    operations = [];
  const error = (row, message) => errors.push({ row, message });
  function unique(map, k, row, label) {
    requireValid(!map.has(k), label + ' repeats row ' + map.get(k));
    map.set(k, row);
  }

  rows.forEach((input, i) => {
    const row = i + 2;
    try {
      const sku = field(input?.sku, 'a SKU', true);
      const anchor = key(field(input.group_sku, 'a group SKU', true));
      const action = key(field(input.action, 'an action', true));
      requireValid(
        ['create', 'append', 'update', 'link'].includes(action),
        'Use create, append, link or update'
      );
      unique(seen, key(sku), row, 'SKU');
      const code = field(input.barcode, 'barcode');
      if (code) unique(seenCodes, code, row, 'Barcode');
      const existing = skus.get(key(sku));
      const parent = skus.get(anchor);
      requireValid(existing !== null && parent !== null, 'Ambiguous SKU in this branch');
      requireValid(
        !text(input.item_id) || String(existing?._id || '') === text(input.item_id),
        'Item ID and SKU disagree'
      );
      requireValid(action !== 'update' || existing, 'Update SKU not found');
      requireValid(action !== 'append' || parent?.variant_group_id, 'Group SKU not found');
      requireValid(
        action !== 'link' || (existing && key(sku) === anchor && text(input.item_id)),
        'Link needs the saved item ID and matching group SKU'
      );
      const gid = String(parent?.variant_group_id || '');
      if (gid) {
        requireValid(
          !byFamily.has(gid) || byFamily.get(gid) === anchor,
          'Use one group SKU per family in this file'
        );
        byFamily.set(gid, anchor);
      }
      if (existing) {
        requireValid(
          existing.branch_access?.length <= 1 || !existing.branch_access,
          'Shared item needs branch review'
        );
        requireValid(
          (gid && String(existing.variant_group_id) === gid) ||
            (!existing.variant_group_id && action === 'link'),
          'SKU belongs to a different group or standalone item'
        );
      }
      if (code)
        requireValid(
          !barcodes.has(code) || (existing && barcodes.get(code) === existing),
          'Barcode already in use'
        );
      const product = field(
        input.product || parent?.variant_parent_name || parent?.name,
        'a product name',
        true
      );
      if (!groups.has(anchor)) {
        const members = gid ? families.get(gid) : [];
        const schema = gid ? attributesOf(parent).map((p) => p.axis) : null;
        const values = new Set();
        for (const member of members) {
          requireValid(
            text(member.variant_parent_name) === product &&
              key(member.variant_axis) === key(parent.variant_axis) &&
              attributesOf(member).length === schema.length &&
              schema.length &&
              !values.has(key(member.variant_value)),
            'Check product name, axes and existing combinations'
          );
          values.add(key(member.variant_value));
        }
        groups.set(anchor, {
          anchor,
          parent,
          gid,
          product,
          schema,
          values,
          first: row,
          members,
          adds: 0,
        });
      }
      const group = groups.get(anchor);
      requireValid(product === group.product, 'Different product names for one group');
      const attrs = attributes(input.attributes, group.schema);
      group.schema ||= attrs.map((p) => p.axis);
      const value = attrs.map((p) => p.value).join(separator);
      const identity = {
        variant_parent_name: product,
        variant_axis: group.schema.join(separator),
        variant_value: value,
        variant_attributes: attrs,
      };
      if (existing?.variant_group_id) {
        requireValid(key(existing.variant_value) === key(value), 'SKU and combination disagree');
      } else {
        requireValid(!group.values.has(key(value)), 'Combination already exists');
        group.values.add(key(value));
      }
      const patch = {};
      if (code && code !== text(existing?.barcode_id)) patch.barcode_id = code;
      for (const k of prices) {
        if (!text(input[k])) continue;
        const amount = number(input[k], k);
        if (!existing || amount !== Number(existing[k])) patch[k] = amount;
      }
      if (!existing)
        requireValid(patch.selling_price != null, 'Enter a selling price for new items');
      if (text(input.stock)) {
        const stock = number(input.stock, 'stock');
        if (!existing || stock !== Number(existing.available_quantity ?? 0)) {
          if (action === 'update') {
            requireValid(existing.track_inventory, 'Stock tracking is off');
            requireValid(
              number(input.current_stock, 'current stock', true) ===
                Number(existing.available_quantity ?? 0),
              'Stock changed since export'
            );
          }
          patch.available_quantity = stock;
        }
      }
      let kind = 'skip';
      if (!existing) {
        requireValid(action === 'create' || action === 'append', 'Missing item');
        kind = 'insert';
        group.adds++;
        Object.assign(patch, identity, {
          name: product + separator + value,
          sku_id: sku,
          inventory: true,
        });
      } else if (action === 'link' && !gid) {
        requireValid(!Object.keys(patch).length, 'Link cannot change prices, barcode or stock');
        kind = 'link';
        Object.assign(patch, identity);
        group.link = true;
      } else if (action === 'update' && Object.keys(patch).length) {
        requireValid(!priceHold.active(existing, patch.selling_price), priceHold.message);
        requireValid(
          !text(input.version) || input.version === digest(snapshot(existing)),
          'Item changed since export'
        );
        kind = 'update';
      } else {
        // Replaying creation never restores opening stock or resets later price edits.
        for (const k of Object.keys(patch)) delete patch[k];
      }
      if (key(sku) === anchor) group.hasAnchor = true;
      operations.push({ row, kind, anchor, sku, existing, patch, product, value });
    } catch (e) {
      error(row, e.message);
    }
  });
  for (const g of groups.values()) {
    if (!g.gid && (!g.hasAnchor || (g.parent ? !g.link || !g.adds : g.adds < 2)))
      error(
        g.first,
        'Include the group SKU and at least two combinations. Link a standalone item first.'
      );
  }
  const token = errors.length
    ? null
    : digest([
        scope,
        rows,
        [...groups.values()].map((g) => [
          g.parent && snapshot(g.parent),
          g.members.map(snapshot).sort((a, b) => a[0].localeCompare(b[0])),
        ]),
        operations.map((o) => [o.kind, o.patch]),
      ]);
  return { errors, token, operations, groups };
}

module.exports = { plan, exportRow, indexItems, attributesOf, MAX_ROWS, prices };
