'use strict';
const { ObjectId } = require('mongodb');
const policy = require('../../../src/extension-access-policy');
const branchAccess = require('../utils/branch-access');
const grants = require('./extension-access');
const slots = Object.freeze({
  'sales.list': { permission: 'orders.read', module: 'sales' },
  'items.list': { collection: 'items', permission: 'products.read', module: 'items' },
  'items.detail': { collection: 'items', permission: 'products.read', module: 'items' },
  'customers.detail': {
    collection: 'customers',
    permission: 'customers.read',
    module: 'customers',
  },
  'sales.detail': { collection: 'sales', permission: 'reports.read', module: 'sales' },
  'reports.home': { permission: 'reports.read', module: 'reports' },
});
function declarations(input, hasView, accessPolicy) {
  if (input === undefined) return [];
  if (!hasView || !accessPolicy || !Array.isArray(input) || input.length > 12)
    policy.fail('extension_entity_contributions_invalid');
  const ids = new Set();
  return input.map((row) => {
    if (
      !row ||
      Object.keys(row).some((k) => !['id', 'slot', 'label'].includes(k)) ||
      !Object.hasOwn(slots, row.slot) ||
      !/^[a-z][a-z0-9-]{1,40}$/.test(row.id || '') ||
      ids.has(row.id) ||
      typeof row.label !== 'string' ||
      !row.label.trim() ||
      row.label.length > 80 ||
      Array.from(row.label).some((c) => c.charCodeAt(0) < 32) ||
      !accessPolicy.permissions.some((p) => p.id === slots[row.slot].permission)
    )
      policy.fail('extension_entity_contributions_invalid');
    ids.add(row.id);
    return Object.freeze({ id: row.id, slot: row.slot, label: row.label });
  });
}
async function context(db, scope, user, input) {
  const entry = slots[input?.slot];
  if (
    !entry ||
    !Array.isArray(input.ids) ||
    input.ids.length > 100 ||
    new Set(input.ids).size !== input.ids.length ||
    input.ids.some((id) => !/^[a-f0-9]{24}$/.test(id)) ||
    Object.keys(input).some((k) => !['slot', 'ids'].includes(k))
  )
    policy.fail('extension_entity_context_invalid');
  if (!branchAccess.allowed(user, entry.module, 'read'))
    policy.fail('extension_entity_staff_permission_required', 403);
  if (entry.collection) {
    if (!input.ids.length || (input.slot.endsWith('.detail') && input.ids.length !== 1))
      policy.fail('extension_entity_context_invalid');
    const filter = {
      license: scope.license,
      _id: { $in: input.ids.map((id) => new ObjectId(id)) },
      $or: [
        { branch_id: scope.branchId },
        ...(entry.collection === 'items' ? [{ 'branch_access.branch_id': scope.branchId }] : []),
      ],
    };
    if ((await db.collection(entry.collection).countDocuments(filter)) !== input.ids.length)
      policy.fail('extension_entity_scope_denied', 403);
  } else if (input.ids.length) policy.fail('extension_entity_context_invalid');
  return { slot: input.slot, ids: [...input.ids] };
}
async function list(db, scope, user, registry, input) {
  const checked = await context(db, scope, user, input),
    result = [];
  for (const descriptor of registry.list()) {
    const entries = (descriptor.entityContributions || []).filter((c) => c.slot === checked.slot);
    if (
      !entries.length ||
      !branchAccess.allowed(user, descriptor.permissionModule || 'extensions', 'read')
    )
      continue;
    try {
      await grants.assertCurrent(db, scope, descriptor, [slots[checked.slot].permission]);
    } catch (error) {
      if (error.status === 403) continue;
      throw error;
    }
    for (const entry of entries)
      result.push({
        ...entry,
        extensionId: descriptor.id,
        displayName: descriptor.displayName,
        packageDigest: descriptor.packageDigest,
      });
  }
  return { context: checked, contributions: result };
}
module.exports = { slots, declarations, context, list };
