'use strict';
const { fail } = require('../utils/branch-access');
async function options(db, c) {
  const scope = { branch_id: c.branchId, license: c.license, is_deleted: { $ne: true } };
  const groups = new Map(),
    families = new Map();
  for (const g of await db.collection('modifier_groups').find(scope).toArray()) {
    if (!Array.isArray(g.options) || !g.options.length || !g.name || g.active === false) continue;
    const choices = g.options.map((o) => ({
      name: String(o.name || ''),
      delta: Math.round(Number(o.price_delta ?? 0) * 100),
    }));
    const min = Number(g.min || 0),
      max = Number(g.max || choices.length);
    if (
      !Number.isSafeInteger(min) ||
      !Number.isSafeInteger(max) ||
      min < 0 ||
      min > max ||
      min > choices.length ||
      choices.some((o) => !o.name || !Number.isSafeInteger(o.delta))
    )
      continue;
    groups.set(String(g._id), { id: String(g._id), name: String(g.name), min, max, choices });
  }
  const rows = await db
    .collection('items')
    .find(
      { ...scope, variant_group_id: { $ne: null } },
      {
        projection: {
          variant_group_id: 1,
          variant_value: 1,
          variant_axis: 1,
          variant_parent_name: 1,
        },
      }
    )
    .sort({ _id: 1 })
    .toArray();
  for (const row of rows) {
    const key = String(row.variant_group_id);
    if (!families.has(key)) families.set(key, []);
    families.get(key).push(String(row._id));
  }
  return { groups, families };
}
function describe(row, config) {
  if (!config) return {};
  const ids = row.modifier_group_ids || [];
  const groups = Array.isArray(ids) ? ids.map((i) => config.groups.get(String(i))) : [null];
  const family = config.families.get(String(row.variant_group_id));
  return {
    ...(family?.length && row.variant_value
      ? {
          variant: {
            group: String(row.variant_group_id),
            axis: String(row.variant_axis || 'Variant'),
            value: String(row.variant_value),
            parent: String(row.variant_parent_name || ''),
            ids: family,
          },
        }
      : {}),
    ...(groups.length && groups.every(Boolean) ? { groups } : {}),
  };
}
function resolve(item, line) {
  const picks = line.picks;
  if (!item?.groups) {
    if (picks !== undefined) fail('Options do not belong to this item.', 409);
    return null;
  }
  if (line.adjustment || !Array.isArray(picks) || picks.length !== item.groups.length)
    fail('Review the item options.', 409);
  const modifiers = [];
  let price = item.price;
  item.groups.forEach((group, i) => {
    const indexes = picks[i];
    if (
      !Array.isArray(indexes) ||
      indexes.length < group.min ||
      indexes.length > group.max ||
      new Set(indexes).size !== indexes.length
    )
      fail('Check the number of options selected.', 409);
    for (const index of indexes) {
      const option = Number.isInteger(index) && group.choices[index];
      if (!option) fail('Unknown item option.', 409);
      price += option.delta;
      modifiers.push({ group: group.name, name: option.name, price_delta: option.delta / 100 });
    }
  });
  if (
    price !== line.price ||
    !Number.isSafeInteger(price) ||
    price < 0 ||
    typeof line.id !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,80}$/.test(line.id)
  )
    fail('Item option price or identity changed.', 409);
  return {
    modifiers,
    name: item.name + (modifiers.length ? ' · ' + modifiers.map((o) => o.name).join(', ') : ''),
  };
}
module.exports = { options, describe, resolve };
